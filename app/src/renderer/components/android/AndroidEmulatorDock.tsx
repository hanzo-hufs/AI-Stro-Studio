/**
 * TASK-527(REQ-2): 우측 도킹 Android 에뮬레이터 · USB 실기기 미러링 뷰어.
 * - scrcpy H.264(Annex B) 스트림을 WebCodecs `VideoDecoder`로 풀어 `<canvas>`에 그린다.
 * - PNG 폴백 프레임이 오거나 `VideoDecoder`가 없으면 `<img>`로 바꾼다.
 * - 설치·시작·입력은 모두 사용자 조작에서만 메인에 요청한다.
 * - DEC-33: 인라인 스타일 0건 · HEX 0건(스타일은 `styles/v201-beta-features.css`).
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import type {
  AiStroIpcBridge,
  AndroidConnectedDeviceDto,
  AndroidEmulatorStatusDto,
  ScrcpyMirrorControlInputDto,
  ScrcpyMirrorFrameEventDto,
  ScrcpyServerStatusDto,
} from '../../../../contracts/ipc-channels';
import { errorText } from '../../data/bridge';
import { sanitizeDisplayText } from '../../logic/readable';
import { deviceLabel } from '../preview/ApkPreviewView';

interface Props {
  readonly ipc: AiStroIpcBridge | null;
  /** 설치·재설치 대상 APK. 없으면 재설치 버튼을 끈다. */
  readonly apkPath?: string | null;
  /** 값이 바뀔 때마다 `apkPath`를 한 번 설치하고 실행한다(프리뷰의 [바로 실행]). 0이면 자동 설치하지 않는다. */
  readonly launchSeq?: number;
  /** E-STOP 활성. 메인이 미러링을 끊으므로 화면도 정지 상태로 바꾼다. */
  readonly estop?: boolean;
  readonly onClose: () => void;
}

export const ANDROID_KEYCODES = { back: 4, home: 3, recents: 187 } as const;
const BOOT_POLL_MS = 3_000;
const BOOT_WAIT_MS = 180_000;

/**
 * 시작·정지 요청을 순서대로 보낸다. 정지가 끝나기 전에 시작하면 메인이 `scrcpy-session-exists`로 거부하므로,
 * 도킹을 닫았다가 바로 다시 열어도 순서가 지켜지도록 컴포넌트 밖에 둔다.
 */
let mirrorQueue: Promise<unknown> = Promise.resolve();

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Annex B 설정 프레임의 SPS(NAL 7)에서 WebCodecs 코덱 문자열(`avc1.PPCCLL`)을 만든다. SPS가 없으면 null. */
export function avcCodecFromConfig(config: Uint8Array): string | null {
  for (let i = 0; i + 6 < config.length; i += 1) {
    if (config[i] !== 0 || config[i + 1] !== 0 || config[i + 2] !== 1 || (config[i + 3]! & 0x1f) !== 7) continue;
    const profile = [config[i + 4]!, config[i + 5]!, config[i + 6]!].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `avc1.${profile}`;
  }
  return null;
}

/** 화면 위 좌표를 정규화(0..1)한 뒤 기기 해상도의 정수 좌표로 바꾼다. */
export function toDevicePoint(
  client: { readonly x: number; readonly y: number },
  rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  screen: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || screen.width <= 0 || screen.height <= 0) return null;
  const unit = (value: number) => Math.min(1, Math.max(0, value));
  return {
    x: Math.round(unit((client.x - rect.left) / rect.width) * (screen.width - 1)),
    y: Math.round(unit((client.y - rect.top) / rect.height) * (screen.height - 1)),
  };
}

/** 브라우저 휠 이동량을 scrcpy 스크롤 범위(-1..1)로 바꾼다. 아래로 굴리면 음수다. */
export function wheelToScroll(delta: number): number {
  return delta === 0 ? 0 : Math.min(1, Math.max(-1, -delta / 100));
}

export function readyDevices(status: AndroidEmulatorStatusDto | null): readonly AndroidConnectedDeviceDto[] {
  return (status?.devices ?? []).filter((d) => d.state === 'device');
}

type Mirror = 'idle' | 'starting' | 'scrcpy' | 'png';

const MIRROR_LABEL: Readonly<Record<Mirror, string>> = {
  idle: '연결 안 됨',
  starting: '연결 중',
  scrcpy: '실시간 · 최대 60fps',
  png: '보기 전용 · 저속',
};

export function AndroidEmulatorDock({ ipc, apkPath = null, launchSeq = 0, estop = false, onClose }: Props) {
  const [status, setStatus] = useState<AndroidEmulatorStatusDto | null>(null);
  const [scrcpy, setScrcpy] = useState<ScrcpyServerStatusDto | null>(null);
  const [serial, setSerial] = useState<string | null>(null);
  const [mirror, setMirror] = useState<Mirror>('idle');
  const [pngSrc, setPngSrc] = useState<string | null>(null);
  const [message, setMessage] = useState<{ readonly tone: 'ok' | 'err' | 'busy'; readonly text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [booting, setBooting] = useState(false);
  /** 같은 기기로 미러링을 다시 시작할 때 올린다(scrcpy 설치 직후·[다시 연결]). */
  const [epoch, setEpoch] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const screenRef = useRef({ width: 0, height: 0 });
  const touching = useRef(false);
  const launchedSeq = useRef(0);

  const fail = useCallback((prefix: string, reason: unknown) => {
    const text = typeof reason === 'string' ? reason : errorText(reason);
    setMessage({ tone: 'err', text: `${prefix}: ${sanitizeDisplayText(text, 300)}` });
  }, []);

  const refresh = useCallback(async () => {
    if (ipc === null) return;
    const [device, server] = await Promise.all([
      ipc.invoke('android-emulator:status', {}),
      ipc.invoke('android-emulator:scrcpy-status', {}),
    ]);
    setStatus(device.status);
    setScrcpy(server.status);
    const ready = readyDevices(device.status);
    const emulator = ready.find((d) => d.kind === 'emulator');
    setSerial((prev) => (ready.some((d) => d.serial === prev) ? prev : ((emulator ?? ready[0])?.serial ?? null)));
    if (emulator !== undefined) setBooting(false);
  }, [ipc]);

  useEffect(() => {
    void refresh().catch((e: unknown) => fail('기기 확인 실패', e));
  }, [refresh, fail]);

  // 에뮬레이터를 켠 뒤 부팅이 끝나 기기가 잡힐 때까지만 다시 조회한다(최대 3분).
  useEffect(() => {
    if (!booting) return;
    const poll = window.setInterval(() => void refresh().catch(() => undefined), BOOT_POLL_MS);
    const limit = window.setTimeout(() => {
      setBooting(false);
      setMessage({ tone: 'err', text: '에뮬레이터가 아직 준비되지 않았습니다. 부팅이 끝나면 [다시 연결]을 눌러 주세요.' });
    }, BOOT_WAIT_MS);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(limit);
    };
  }, [booting, refresh]);

  // 미러링: 구독 → 시작 → (기기 변경·닫기·E-STOP) 정지.
  useEffect(() => {
    if (ipc === null || serial === null || estop) {
      setMirror('idle');
      return;
    }
    let alive = true;
    let decoder: VideoDecoder | null = null;
    let config: Uint8Array<ArrayBuffer> | null = null;
    let waitingKey = true;
    let pending: VideoFrame | null = null;
    let raf = 0;
    screenRef.current = { width: 0, height: 0 };
    setPngSrc(null);
    setMirror('starting');

    const draw = () => {
      raf = 0;
      const frame = pending;
      pending = null;
      if (frame === null) return;
      const canvas = canvasRef.current;
      if (canvas !== null) {
        const { displayWidth: width, displayHeight: height } = frame;
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        // 회전해도 스트림 헤더 크기는 그대로일 수 있어, 실제로 디코딩된 크기를 터치 좌표 기준으로 쓴다.
        screenRef.current = { width, height };
        canvas.getContext('2d')?.drawImage(frame, 0, 0);
      }
      frame.close();
    };
    const closeDecoder = () => {
      if (decoder !== null && decoder.state !== 'closed') decoder.close();
      decoder = null;
    };
    const openDecoder = (): VideoDecoder | null => {
      const codec = config === null ? null : avcCodecFromConfig(config);
      closeDecoder();
      waitingKey = true;
      if (codec === null) return null;
      const next = new VideoDecoder({
        output: (frame) => {
          if (!alive) {
            frame.close();
            return;
          }
          pending?.close(); // 화면 주사율보다 빨리 온 프레임은 최신 것만 그린다.
          pending = frame;
          if (raf === 0) raf = requestAnimationFrame(draw);
        },
        error: (e) => {
          if (!alive) return;
          waitingKey = true;
          fail('화면 디코딩 오류', `${e.message} — [다시 연결]을 눌러 주세요.`);
        },
      });
      next.configure({ codec, optimizeForLatency: true });
      decoder = next;
      return next;
    };

    const onFrame = (frame: ScrcpyMirrorFrameEventDto) => {
      if (!alive || frame.serial !== serial) return;
      if (frame.kind === 'png-fallback') {
        screenRef.current = { width: frame.width, height: frame.height };
        setPngSrc(`data:image/png;base64,${frame.dataBase64}`);
        setMirror('png');
        return;
      }
      if (typeof VideoDecoder === 'undefined') {
        setMirror('png');
        setMessage({ tone: 'err', text: '이 환경은 H.264 실시간 디코딩을 지원하지 않아 화면을 표시할 수 없습니다.' });
        return;
      }
      try {
        const data = base64ToBytes(frame.dataBase64);
        if (frame.kind === 'config') {
          config = data;
          openDecoder();
          return;
        }
        const key = frame.kind === 'keyframe';
        if (waitingKey && !key) return;
        const active = decoder !== null && decoder.state === 'configured' ? decoder : openDecoder();
        if (active === null) return;
        let chunk = data;
        if (key && config !== null) {
          // Annex B 키프레임은 SPS/PPS가 앞에 있어야 독립적으로 풀린다.
          chunk = new Uint8Array(config.length + data.length);
          chunk.set(config);
          chunk.set(data, config.length);
        }
        active.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: frame.ptsUs, data: chunk }));
        waitingKey = false;
      } catch (e) {
        waitingKey = true;
        fail('화면 디코딩 오류', e);
      }
    };
    const off = ipc.on('android-emulator:scrcpy-frame', onFrame);

    mirrorQueue = mirrorQueue.then(async () => {
      if (!alive) return;
      try {
        const r = await ipc.invoke('android-emulator:scrcpy-start', { serial, maxFps: 60 });
        if (!alive) return;
        if (r.ok) setMirror(r.mode === 'scrcpy' ? 'scrcpy' : 'png');
        else {
          setMirror('idle');
          fail('화면 연결 실패', r.error ?? '사유 미상');
        }
      } catch (e) {
        if (!alive) return;
        setMirror('idle');
        fail('화면 연결 실패', e);
      }
    });

    return () => {
      alive = false;
      off();
      if (raf !== 0) cancelAnimationFrame(raf);
      pending?.close();
      pending = null;
      closeDecoder();
      touching.current = false;
      // 진행 중인 시작이 있으면 곧바로 취소되도록 정지를 먼저 보내고, 다음 시작은 둘 다 끝난 뒤로 미룬다.
      const stop = ipc.invoke('android-emulator:scrcpy-stop', { serial }).catch(() => undefined);
      mirrorQueue = Promise.all([mirrorQueue, stop]);
    };
  }, [ipc, serial, estop, epoch, fail]);

  const send = (input: ScrcpyMirrorControlInputDto) => {
    if (ipc === null || serial === null || mirror !== 'scrcpy') return;
    void ipc
      .invoke('android-emulator:scrcpy-input', { serial, input })
      .then((r) => {
        if (!r.ok) fail('입력 전달 실패', r.error ?? '사유 미상');
      })
      .catch((e: unknown) => fail('입력 전달 실패', e));
  };

  const pointAt = (e: { readonly clientX: number; readonly clientY: number; readonly currentTarget: Element }) =>
    toDevicePoint({ x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect(), screenRef.current);

  const touch = (action: 'down' | 'move' | 'up', e: PointerEvent<HTMLCanvasElement>) => {
    const point = pointAt(e);
    if (point !== null) send({ type: 'touch', action, ...point, ...screenRef.current });
  };
  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    touching.current = true;
    touch('down', e);
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (touching.current) touch('move', e);
  };
  const onPointerEnd = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!touching.current) return;
    touching.current = false;
    touch('up', e);
  };
  const onWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    const point = pointAt(e);
    if (point !== null) send({ type: 'scroll', ...point, ...screenRef.current, hScroll: wheelToScroll(e.deltaX), vScroll: wheelToScroll(e.deltaY) });
  };
  const press = (keycode: number) => {
    send({ type: 'keycode', action: 'down', keycode });
    send({ type: 'keycode', action: 'up', keycode });
  };

  const installApk = useCallback(async () => {
    if (ipc === null || serial === null || apkPath === null) return;
    setBusy(true);
    setMessage({ tone: 'busy', text: 'APK를 설치하는 중입니다…' });
    try {
      const inspected = await ipc.invoke('android-emulator:apk-inspect', { apkPath });
      const packageName = inspected.info?.packageName;
      const r = await ipc.invoke('android-emulator:install-apk', { serial, apkPath, ...(packageName ? { launchPackage: packageName } : {}) });
      if (r.ok) setMessage({ tone: 'ok', text: r.launched ? 'APK를 설치하고 실행했습니다.' : 'APK를 설치했습니다. 기기에서 앱을 열어 주세요.' });
      else fail('APK 설치·실행 실패', r.error ?? '사유 미상');
    } catch (e) {
      fail('APK 설치·실행 실패', e);
    } finally {
      setBusy(false);
    }
  }, [ipc, serial, apkPath, fail]);

  // 프리뷰의 [에뮬레이터로 바로 실행]: 에뮬레이터가 준비되면 요청 번호마다 한 번만 설치·실행한다.
  // 버튼 이름이 에뮬레이터이므로 USB 폰에는 자동 설치하지 않는다(폰은 [APK 재설치] 클릭으로만).
  useEffect(() => {
    if (launchSeq === 0 || launchedSeq.current === launchSeq || status === null || apkPath === null || estop || booting) return;
    const emulator = readyDevices(status).find((d) => d.kind === 'emulator');
    if (emulator === undefined) {
      setMessage({ tone: 'busy', text: '켜진 에뮬레이터가 없습니다. 에뮬레이터를 켜면 자동으로 설치·실행합니다. 연결된 폰에 설치하려면 [APK 재설치]를 눌러 주세요.' });
      return;
    }
    if (serial !== emulator.serial) {
      setSerial(emulator.serial);
      return;
    }
    launchedSeq.current = launchSeq;
    void installApk();
  }, [launchSeq, serial, status, booting, apkPath, estop, installApk]);

  const installScrcpy = async () => {
    if (ipc === null) return;
    setBusy(true);
    setMessage({ tone: 'busy', text: 'scrcpy 서버를 내려받는 중입니다…' });
    try {
      const r = await ipc.invoke('android-emulator:scrcpy-install', {});
      setScrcpy(r.status);
      if (r.ok) {
        setMessage({ tone: 'ok', text: 'scrcpy를 설치했습니다. 실시간 화면으로 다시 연결합니다.' });
        setEpoch((n) => n + 1);
      } else fail('scrcpy 설치 실패', r.error ?? '사유 미상');
    } catch (e) {
      fail('scrcpy 설치 실패', e);
    } finally {
      setBusy(false);
    }
  };

  /** 에뮬레이터를 자체 창(네이티브 렌더링)으로 켠다. 부팅이 끝나면 이 도킹에도 미러링된다. */
  const startEmulator = async () => {
    if (ipc === null) return;
    const avdName = status?.avds[0];
    setMessage({ tone: 'busy', text: '에뮬레이터를 켜는 중입니다. 부팅에 시간이 걸릴 수 있습니다…' });
    try {
      const r = await ipc.invoke('android-emulator:start', avdName === undefined ? {} : { avdName });
      if (r.ok) setBooting(true);
      else fail('에뮬레이터 시작 실패', r.error ?? '사유 미상');
    } catch (e) {
      fail('에뮬레이터 시작 실패', e);
    }
  };

  const devices = readyDevices(status);
  const unauthorized = (status?.devices ?? []).filter((d) => d.kind === 'usb-device' && d.state === 'unauthorized');
  const selected = devices.find((d) => d.serial === serial);
  const emulatorRunning = (status?.devices ?? []).some((d) => d.kind === 'emulator');
  const canStart = ipc !== null && !estop && status !== null && status.emulatorInstalled && status.avds.length > 0 && !emulatorRunning && !booting;
  const controllable = mirror === 'scrcpy';
  const nativeTitle = emulatorRunning
    ? '에뮬레이터가 이미 자체 창으로 실행 중입니다'
    : canStart
      ? '에뮬레이터를 별도 창으로 켭니다'
      : '설치된 에뮬레이터가 있을 때만 별도 창으로 열 수 있습니다';

  return (
    <aside className="preview-pane v201-dock" aria-label="Android 에뮬레이터">
      <div className="preview-bar">
        <strong className="grow">📱 Android 화면</strong>
        <span className={`pill ${controllable ? 'tone-success' : 'tone-neutral'}`}>{MIRROR_LABEL[mirror]}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Android 화면 닫기">✕</button>
      </div>

      <div className="v201-dock-tools">
        <select
          className="select v201-dock-device"
          aria-label="미러링할 기기"
          value={serial ?? ''}
          disabled={devices.length === 0}
          onChange={(e) => setSerial(e.target.value)}
        >
          {devices.length === 0 && <option value="">연결된 기기 없음</option>}
          {devices.map((d) => <option key={d.serial} value={d.serial}>{deviceLabel(d)}</option>)}
        </select>
        <button
          type="button"
          className="btn btn-sm"
          disabled={ipc === null || estop}
          onClick={() => {
            setMessage(null);
            setEpoch((n) => n + 1);
            void refresh().catch((e: unknown) => fail('기기 확인 실패', e));
          }}
        >
          다시 연결
        </button>
        {scrcpy?.installed !== true && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={ipc === null || busy || estop}
            title="실시간 화면과 터치 조작에 필요한 작은 서버 파일을 내려받습니다"
            onClick={() => void installScrcpy()}
          >
            scrcpy 선택 설치
          </button>
        )}
        <button type="button" className="btn btn-sm" disabled={!canStart} title={nativeTitle} onClick={() => void startEmulator()}>
          ↗ 60fps 네이티브 창
        </button>
      </div>

      {message !== null && <p className={`v201-msg is-${message.tone}`} role={message.tone === 'err' ? 'alert' : 'status'}>{message.text}</p>}

      <div className="v201-dock-stage">
        {ipc === null ? (
          <p className="muted">데모 모드에서는 기기 화면을 연결하지 않습니다.</p>
        ) : estop ? (
          <p className="muted" role="status">긴급 정지(E-STOP) 중이라 화면 연결을 멈췄습니다.</p>
        ) : selected === undefined ? (
          <div className="v201-dock-empty">
            <p>{booting ? '에뮬레이터 부팅을 기다리는 중입니다…' : '연결된 Android 기기가 없습니다.'}</p>
            {unauthorized.length > 0 && <p className="small muted">폰 화면에서 USB 디버깅 허용을 눌러 주세요: {unauthorized.map(deviceLabel).join(', ')}</p>}
            {canStart && <button type="button" className="btn btn-accent" onClick={() => void startEmulator()}>에뮬레이터 켜기</button>}
          </div>
        ) : mirror === 'png' ? (
          pngSrc === null
            ? <p className="muted">화면을 기다리는 중…</p>
            : <img className="v201-dock-screen" src={pngSrc} alt={`${deviceLabel(selected)} 화면`} draggable={false} />
        ) : (
          <canvas
            ref={canvasRef}
            className="v201-dock-screen is-live"
            aria-label={`${deviceLabel(selected)} 실시간 화면`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onWheel={onWheel}
          />
        )}
      </div>

      <div className="v201-dock-keys" role="toolbar" aria-label="기기 버튼">
        <button type="button" className="btn btn-sm" disabled={!controllable} onClick={() => press(ANDROID_KEYCODES.back)}>◀ 뒤로</button>
        <button type="button" className="btn btn-sm" disabled={!controllable} onClick={() => press(ANDROID_KEYCODES.home)}>● 홈</button>
        <button type="button" className="btn btn-sm" disabled={!controllable} onClick={() => press(ANDROID_KEYCODES.recents)}>■ 최근 앱</button>
        <button type="button" className="btn btn-sm" disabled={!controllable} onClick={() => send({ type: 'rotate' })}>↻ 회전</button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={ipc === null || serial === null || apkPath === null || busy || estop}
          title={apkPath === null ? 'APK 미리보기에서 [바로 실행]을 누르면 재설치할 수 있습니다' : apkPath}
          onClick={() => void installApk()}
        >
          📦 APK 재설치
        </button>
      </div>
    </aside>
  );
}
