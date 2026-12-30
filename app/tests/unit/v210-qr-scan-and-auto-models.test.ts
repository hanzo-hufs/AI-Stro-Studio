/**
 * TASK-534 (DEC-587): 최신 모델 자동 갱신(수동 버튼 제거) · PC 페어링 QR SVG(v11~20) · 카메라 QR 스캐너.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  QR_SCAN_INTERVAL_MS,
  RemoteConnectModal,
  startQrCameraScan,
  type QrCameraScanEnv,
} from '../../src/renderer/components/remote/RemoteConnectModal';
import { ModelSwitcher } from '../../src/renderer/components/session/ModelSwitcher';
import { RemoteHostPanel } from '../../src/renderer/components/settings/RemoteHostPanel';
import {
  AUTO_MODEL_REFRESH_COOLDOWN_MS,
  AUTO_MODEL_REFRESH_INTERVAL_MS,
  startAutoModelRefresh,
} from '../../src/renderer/data/useStudio';
import { QR_QUIET_ZONE, encodeQrSvg } from '../../src/renderer/logic/qr-svg';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');

/** 메인 `remote-host/service.ts` beginPairing()과 같은 필드 구성의 페이로드를 지정한 바이트 수로 만든다. */
function pairingPayload(bytes: number): string {
  const make = (host: string) => JSON.stringify({
    v: 1, hostId: 'host-01', pairSessionId: 'a1b2c3d4-0000', pairCode: 'A1B2C3',
    pairSecret: 'S'.repeat(43), gistHostId: 'g'.repeat(16), gistId: null, gistEncKey: null,
    lanUrl: 'http://192.168.0.24:48712', quickTunnelUrl: `https://${host}.trycloudflare.com`, namedTunnelUrl: null,
  });
  return make('q'.repeat(bytes - make('').length));
}

describe('REQ-1 최신 모델 자동 갱신', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function setup() {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const refresh = vi.fn();
    const stop = startAutoModelRefresh(refresh, win as unknown as Window, doc as unknown as Document);
    return { win, doc, refresh, stop };
  }

  it('포커스·다시 보임은 5분 쿨다운을 공유한다', () => {
    const { win, doc, refresh, stop } = setup();
    win.dispatchEvent(new Event('focus'));
    expect(refresh).not.toHaveBeenCalled(); // 부팅 조회 직후
    vi.advanceTimersByTime(AUTO_MODEL_REFRESH_COOLDOWN_MS);
    win.dispatchEvent(new Event('focus'));
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('15분 주기로 갱신하고, 숨김이면 건너뛰며, 정리 뒤에는 부르지 않는다', () => {
    const { win, doc, refresh, stop } = setup();
    vi.advanceTimersByTime(AUTO_MODEL_REFRESH_INTERVAL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'hidden';
    vi.advanceTimersByTime(AUTO_MODEL_REFRESH_INTERVAL_MS);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(AUTO_MODEL_REFRESH_INTERVAL_MS * 2);
    win.dispatchEvent(new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('useStudio는 강제 재조회로 연결하고 실패 시 기존 목록을 지우지 않는다', () => {
    const text = src('data/useStudio.ts').replace(/\r\n/g, '\n');
    expect(text).toContain('startAutoModelRefresh(() => void refreshModelCatalog(true), window, document)');
    const from = text.indexOf('const refreshModelCatalog = useCallback');
    const body = text.slice(from, text.indexOf('}, [ipc]);', from));
    expect(body).toContain('({ ...prev, ...mapped })');
    expect(body).not.toContain('setDynamicModelsByCli({})');
  });

  it('ModelSwitcher에 수동 새로고침 버튼이 없고 전달 배선도 남아 있지 않다', () => {
    const html = renderToStaticMarkup(createElement(ModelSwitcher, {
      cli: 'claude', model: 'Opus 5.6', effort: 'high', disabled: false, onRequest: async () => true,
      plans: { claude: 'max-5x', gpt: 'plus', gemini: 'pro' } as never,
    }));
    expect(html).toContain('모델 전환');
    expect(html).not.toContain('최신 모델');
    for (const file of ['components/session/ModelSwitcher.tsx', 'components/session/SessionStage.tsx', 'components/office/BotInspector.tsx', 'components/shell/Studio.tsx']) {
      expect(src(file), file).not.toContain('onRefreshModels');
    }
  });
});

describe('REQ-2 PC 페어링 QR SVG', () => {
  it('350~600바이트 페어링 JSON을 Version 11~20으로 인코딩한다', () => {
    for (const bytes of [350, 400, 450, 500, 550, 600]) {
      const text = pairingPayload(bytes);
      expect(new TextEncoder().encode(text)).toHaveLength(bytes);
      const qr = encodeQrSvg(text);
      expect(qr.version).toBeGreaterThanOrEqual(11);
      expect(qr.version).toBeLessThanOrEqual(20);
      expect(qr.modules).toBe(17 + 4 * qr.version);
      const total = qr.modules + QR_QUIET_ZONE * 2;
      expect(qr.viewBox).toBe(`0 0 ${total} ${total}`);
      const coords = [...qr.path.matchAll(/M(\d+) (\d+)h/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
      expect(Math.min(...coords)).toBe(QR_QUIET_ZONE);
      expect(Math.max(...coords)).toBe(QR_QUIET_ZONE + qr.modules - 1);
    }
  });

  const renderPanel = (qrPayload: string) => renderToStaticMarkup(createElement(RemoteHostPanel, {
    config: { enabled: true, tunnelMode: 'quick-gist' },
    status: { running: true },
    pairingSession: { pairSessionId: 's1', pairCode: 'A1B2C3', expiresAt: '2026-12-23T03:00:00Z', qrPayload },
    onCancelPairing: () => undefined,
  }));

  it('실제 QR svg를 맨 위에 그리고 원본 JSON은 접힌 details 안에만 둔다', () => {
    const payload = pairingPayload(450);
    const html = renderPanel(payload);
    const region = html.slice(html.indexOf('aria-label="활성 페어링 세션"'));
    expect(region).toContain(`d="${encodeQrSvg(payload).path}"`);
    expect(region.indexOf('remote-pairing-qr-box')).toBeLessThan(region.indexOf('A1B2C3'));
    expect(region).toContain('[QR 코드 스캔]으로 이 화면을 찍어 주세요');
    expect(region).toContain('QR 데이터 복사');
    expect(region).toContain('페어링 취소');
    expect(region).toMatch(/<details class="small"><summary>텍스트 페이로드 보기 \(수동 입력용\)<\/summary><textarea/);
    expect(region.match(/<textarea/g)).toHaveLength(1);
  });

  it('용량을 넘는 페이로드는 QR 대신 복사 안내를 보여 준다', () => {
    const html = renderPanel('x'.repeat(667));
    expect(html).not.toContain('remote-pairing-qr-box');
    expect(html).toContain('QR 코드를 만들지 못했습니다');
  });
});

describe('REQ-3 카메라 QR 스캐너', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function fakeCamera() {
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const video = { readyState: 4, srcObject: null } as unknown as HTMLVideoElement;
    const detect = vi.fn(async (): Promise<readonly { rawValue: string }[]> => []);
    const getUserMedia = vi.fn(async (_constraints?: MediaStreamConstraints) => stream);
    class Detector { static getSupportedFormats = async () => ['qr_code']; detect = detect; }
    const env = { mediaDevices: { getUserMedia }, Detector } satisfies QrCameraScanEnv;
    const onDetected = vi.fn((_text: string) => true);
    const onError = vi.fn((_message: string) => undefined);
    const start = (override: QrCameraScanEnv = env) => startQrCameraScan({ getVideo: () => video, onDetected, onError }, override);
    return { track, stream, video, detect, getUserMedia, env, onDetected, onError, start };
  }
  const flush = () => vi.advanceTimersByTimeAsync(0);

  it('후면 카메라를 열고, 인식하면 트랙을 끄고 멈춘다', async () => {
    const cam = fakeCamera();
    cam.start();
    await flush();
    expect(cam.getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    expect(cam.video.srcObject).toBe(cam.stream);
    cam.detect.mockResolvedValue([{ rawValue: 'payload' }]);
    await vi.advanceTimersByTimeAsync(QR_SCAN_INTERVAL_MS);
    expect(cam.onDetected).toHaveBeenCalledTimes(1);
    expect(cam.onDetected).toHaveBeenCalledWith('payload');
    expect(cam.track.stop).toHaveBeenCalledTimes(1);
    expect(cam.video.srcObject).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(cam.onError).not.toHaveBeenCalled();
  });

  it('다른 QR이면 계속 찾고, 중지하면 트랙과 타이머를 해제한다', async () => {
    const cam = fakeCamera();
    cam.onDetected.mockReturnValue(false);
    cam.detect.mockResolvedValue([{ rawValue: 'https://example.com' }]);
    const stop = cam.start();
    await flush();
    await vi.advanceTimersByTimeAsync(QR_SCAN_INTERVAL_MS);
    expect(cam.onDetected).toHaveBeenCalledTimes(2);
    expect(cam.track.stop).not.toHaveBeenCalled();
    stop();
    expect(cam.track.stop).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('권한 창이 떠 있는 동안 닫으면 늦게 받은 스트림도 해제한다', async () => {
    const cam = fakeCamera();
    let grant: (stream: MediaStream) => void = () => undefined;
    cam.getUserMedia.mockReturnValue(new Promise<MediaStream>((done) => { grant = done; }));
    const stop = cam.start();
    await flush();
    stop();
    grant(cam.stream);
    await flush();
    expect(cam.track.stop).toHaveBeenCalledTimes(1);
    expect(cam.video.srcObject).toBeNull();
    expect(cam.detect).not.toHaveBeenCalled();
  });

  it.each([
    ['NotAllowedError', '권한이 거부'],
    ['NotFoundError', '카메라가 없습니다'],
    ['NotReadableError', '사용 중'],
  ])('%s는 한국어 안내와 붙여넣기 폴백으로 끝난다', async (name, expected) => {
    const cam = fakeCamera();
    cam.getUserMedia.mockRejectedValue(Object.assign(new Error('x'), { name }));
    cam.start();
    await flush();
    expect(cam.onError).toHaveBeenCalledTimes(1);
    expect(cam.onError.mock.calls[0]![0]).toContain(expected);
    expect(cam.onError.mock.calls[0]![0]).toContain('붙여넣어');
  });

  it('BarcodeDetector가 없거나 QR을 지원하지 않으면 카메라를 켜지 않는다', async () => {
    const cam = fakeCamera();
    cam.start({ mediaDevices: cam.env.mediaDevices });
    class NoQr { static getSupportedFormats = async () => []; detect = cam.detect; }
    cam.start({ mediaDevices: cam.env.mediaDevices, Detector: NoQr });
    await flush();
    expect(cam.getUserMedia).not.toHaveBeenCalled();
    expect(cam.onError).toHaveBeenCalledTimes(2);
    expect(cam.onError.mock.calls[0]![0]).toContain('지원하지 않습니다');
  });

  it('DEC-588: BarcodeDetector가 없어도 오프라인 jsQR 폴백 감지기가 있으면 카메라를 열어 QR을 인식한다', async () => {
    const cam = fakeCamera();
    const fallbackDetect = vi.fn(async () => [{ rawValue: 'jsqr-payload' }]);
    cam.start({
      mediaDevices: cam.env.mediaDevices,
      createFallbackDetector: () => ({ detect: fallbackDetect }),
    });
    await flush();
    expect(cam.getUserMedia).toHaveBeenCalledTimes(1);
    expect(cam.onDetected).toHaveBeenCalledWith('jsqr-payload');
    expect(cam.track.stop).toHaveBeenCalledTimes(1);
  });

  it('인식이 계속 실패하거나 카메라가 분리되면 트랙을 끄고 안내한다', async () => {
    const failing = fakeCamera();
    failing.detect.mockRejectedValue(new Error('service unavailable'));
    failing.start();
    await vi.advanceTimersByTimeAsync(QR_SCAN_INTERVAL_MS * 30);
    expect(failing.track.stop).toHaveBeenCalledTimes(1);
    expect(failing.onError).toHaveBeenCalledTimes(1);

    const unplugged = fakeCamera();
    unplugged.start();
    await flush();
    unplugged.track.dispatchEvent(new Event('ended'));
    expect(unplugged.track.stop).toHaveBeenCalledTimes(1);
    expect(unplugged.onError.mock.calls[0]![0]).toContain('중단');
  });

  it('모달은 스캔 버튼을 입력 탭보다 먼저 보여 주고 언마운트 시 스캔을 정리한다', () => {
    const html = renderToStaticMarkup(createElement(RemoteConnectModal, { onSubmit: () => undefined, onSwitchToLocal: () => undefined }));
    expect(html).toContain('📷 카메라로 QR 코드 스캔');
    expect(html.indexOf('카메라로 QR 코드 스캔')).toBeLessThan(html.indexOf('role="tablist"'));
    expect(html).not.toContain('<video');
    expect(src('components/remote/RemoteConnectModal.tsx')).toContain('useEffect(() => stopScan, [stopScan]);');
  });

  it('DEC-33: 인라인 style 0건 · CSS HEX 0건', () => {
    for (const file of ['components/remote/RemoteConnectModal.tsx', 'components/settings/RemoteHostPanel.tsx', 'components/session/ModelSwitcher.tsx']) {
      expect(src(file), file).not.toMatch(/\sstyle=[{"]/);
    }
    expect(src('styles/v20-remote-mobile.css')).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
