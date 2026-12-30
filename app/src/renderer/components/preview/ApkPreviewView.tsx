/**
 * TASK-527(REQ-2): `.apk` 전용 프리뷰 카드.
 * - 정보는 메인의 `android-emulator:apk-inspect`가 읽는다(렌더러는 APK 바이트를 받지 않는다).
 * - 설치·실행은 사용자 클릭에서만 요청한다.
 * - DEC-33: 인라인 스타일 0건 · HEX 0건(스타일은 `styles/v201-beta-features.css`).
 */
import { useEffect, useState } from 'react';
import type { AiStroIpcBridge, AndroidConnectedDeviceDto, ApkInspectResultDto } from '../../../../contracts/ipc-channels';
import { errorText } from '../../data/bridge';
import { formatAttachmentSize } from '../../logic/attachments';
import { sanitizeDisplayText } from '../../logic/readable';

interface Props {
  readonly ipc: AiStroIpcBridge | null;
  readonly apkPath: string;
  readonly onLaunchInEmulatorDock?: (apkPath: string) => void;
  /** 조회 결과 초기값(SSR·테스트용). 생략하면 메인에서 읽는다. */
  readonly initialInfo?: ApkInspectResultDto | null;
}

type InstallState = { readonly tone: 'ok' | 'err' | 'busy'; readonly text: string } | null;

/** SHA-256을 앞 8자 … 뒤 8자로 줄인다. */
export function shortSha256(sha256: string): string {
  return sha256.length <= 20 ? sha256 : `${sha256.slice(0, 8)}…${sha256.slice(-8)}`;
}

/** USB로 연결되고 디버깅이 허용된(`device` 상태) 실기기만 고른다. */
export function readyUsbDevices(devices: readonly AndroidConnectedDeviceDto[]): readonly AndroidConnectedDeviceDto[] {
  return devices.filter((d) => d.kind === 'usb-device' && d.state === 'device');
}

export function deviceLabel(device: AndroidConnectedDeviceDto): string {
  const name = device.model?.replaceAll('_', ' ') || (device.kind === 'emulator' ? '에뮬레이터' : 'USB 기기');
  return `${name} (${device.serial})`;
}

export function ApkPreviewView({ ipc, apkPath, onLaunchInEmulatorDock, initialInfo = null }: Props) {
  const [info, setInfo] = useState<ApkInspectResultDto | null>(initialInfo);
  const [error, setError] = useState<string | null>(null);
  const [usbDevices, setUsbDevices] = useState<readonly AndroidConnectedDeviceDto[]>([]);
  const [serial, setSerial] = useState('');
  const [install, setInstall] = useState<InstallState>(null);

  useEffect(() => {
    if (ipc === null) return;
    let alive = true;
    setInfo(null);
    setError(null);
    setInstall(null);
    ipc
      .invoke('android-emulator:apk-inspect', { apkPath })
      .then((r) => {
        if (!alive) return;
        if (r.ok && r.info) setInfo(r.info);
        else setError(r.error ?? 'APK 정보를 읽지 못했습니다.');
      })
      .catch((e: unknown) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [ipc, apkPath]);

  const refreshDevices = async (): Promise<readonly AndroidConnectedDeviceDto[]> => {
    if (ipc === null) return [];
    const { status } = await ipc.invoke('android-emulator:status', {});
    const usb = readyUsbDevices(status.devices);
    setUsbDevices(usb);
    setSerial((prev) => (usb.some((d) => d.serial === prev) ? prev : (usb[0]?.serial ?? '')));
    return usb;
  };

  useEffect(() => {
    void refreshDevices().catch(() => undefined); // 자동 감지 실패는 설치 버튼을 누를 때 다시 확인해 알린다.
  }, [ipc]);

  const installToUsb = async () => {
    if (ipc === null) return;
    setInstall({ tone: 'busy', text: '설치하는 중입니다…' });
    try {
      const usb = await refreshDevices();
      const target = usb.find((d) => d.serial === serial) ?? (serial === '' && usb.length === 1 ? usb[0] : undefined);
      if (target === undefined) {
        setInstall({
          tone: 'err',
          text: usb.length === 0
            ? 'USB로 연결된 폰이 없습니다. 케이블을 연결하고 폰에서 USB 디버깅을 허용해 주세요.'
            : '설치할 폰을 고른 뒤 다시 눌러 주세요.',
        });
        return;
      }
      const r = await ipc.invoke('android-emulator:install-apk', {
        serial: target.serial,
        apkPath,
        ...(info?.packageName ? { launchPackage: info.packageName } : {}),
      });
      setInstall(r.ok
        ? { tone: 'ok', text: `${deviceLabel(target)}에 설치했습니다${r.launched ? ' · 앱을 실행했습니다' : ''}.` }
        : { tone: 'err', text: `설치 실패: ${sanitizeDisplayText(r.error ?? '사유 미상', 300)}` });
    } catch (e) {
      setInstall({ tone: 'err', text: `설치 실패: ${sanitizeDisplayText(errorText(e), 300)}` });
    }
  };

  const intact = info !== null && info.hasManifest && info.hasDex;
  const version = info === null ? '' : [info.versionName, info.versionCode ? `(${info.versionCode})` : null].filter(Boolean).join(' ');

  return (
    <div className="v201-apk" role="region" aria-label="APK 미리보기">
      {ipc === null && info === null ? (
        <p className="muted" role="status">데모 모드에서는 APK 정보를 읽을 수 없습니다.</p>
      ) : error !== null ? (
        <p className="v201-msg is-err" role="alert">APK 정보를 읽지 못했습니다: {sanitizeDisplayText(error, 300)}</p>
      ) : info === null ? (
        <p className="muted" role="status">APK 정보를 읽는 중…</p>
      ) : (
        <section className="v201-apk-card">
          <header className="v201-apk-head">
            <strong className="v201-apk-title">{sanitizeDisplayText(info.appLabel ?? info.fileName, 120)}</strong>
            <span className={`pill ${intact ? 'tone-success' : 'tone-danger'}`}>{intact ? '✓ 무결성(구조) 정상' : '⚠ 구성 요소 누락'}</span>
            {info.hasCapacitorWeb && <span className="pill tone-progress">Capacitor 웹앱</span>}
          </header>
          <dl className="v201-apk-kv">
            <dt>패키지명</dt>
            <dd className="mono">{info.packageName ?? '확인 불가'}</dd>
            <dt>버전</dt>
            <dd>{version || '확인 불가'}</dd>
            <dt>용량</dt>
            <dd>{formatAttachmentSize(info.fileSizeBytes)}</dd>
            <dt>SHA-256</dt>
            <dd className="mono" title={info.sha256}>{shortSha256(info.sha256)}</dd>
            <dt>Android SDK</dt>
            <dd>최소 {info.minSdkVersion ?? '?'} · 대상 {info.targetSdkVersion ?? '?'}</dd>
          </dl>
          {!info.aapt2Used && (
            <p className="small muted">Android 빌드 도구(aapt2)가 없어 패키지명·버전이 비어 있을 수 있습니다.</p>
          )}
        </section>
      )}

      <div className="v201-actions">
        <button
          type="button"
          className="btn btn-accent"
          disabled={ipc === null || onLaunchInEmulatorDock === undefined}
          onClick={() => onLaunchInEmulatorDock?.(apkPath)}
        >
          ▶ 사이드바 에뮬레이터로 바로 실행
        </button>
        <button type="button" className="btn" disabled={ipc === null || install?.tone === 'busy'} onClick={() => void installToUsb()}>
          📲 USB 폰에 바로 설치
        </button>
      </div>
      {usbDevices.length > 1 && (
        <label className="v201-field">
          <span>설치할 폰</span>
          <select className="select" value={serial} onChange={(e) => setSerial(e.target.value)}>
            {usbDevices.map((d) => <option key={d.serial} value={d.serial}>{deviceLabel(d)}</option>)}
          </select>
        </label>
      )}
      {install !== null && <p className={`v201-msg is-${install.tone}`} role={install.tone === 'err' ? 'alert' : 'status'}>{install.text}</p>}
    </div>
  );
}
