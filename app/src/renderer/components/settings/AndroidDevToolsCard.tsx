/**
 * AI-Stro Beta 2.0.0 인앱 Android 빌드 도구 · 에뮬레이터 · USB 실기기 APK 설치 카드 (`DEC-562` · `DEC-566` · `DEC-33` 0위반)
 *
 * - `android-builder:*` 및 `android-emulator:*` IPC(`getIpc()`)와 연동하며 데모 모드(IPC null)에서도 안전 렌더된다.
 * - 인라인 스타일 · 문자열 이벤트 핸들러 · 하드코딩 HEX 색상 0건.
 */
import { useEffect, useId, useState } from 'react';
import type {
  AndroidBuildProgressPayload,
  AndroidConnectedDeviceDto,
  AndroidEmulatorStatusDto,
  AndroidToolchainStatus,
} from '../../../../contracts/ipc-channels';
import { getIpc } from '../../data/bridge';
import { USB_DEBUGGING_GUIDE_STEPS } from '../setup/SetupEnvPreflightCard';

export interface AndroidDevToolsCardProps {
  /** 테스트·SSR용 초기 툴체인 상태(생략 시 IPC에서 자동 조회). */
  readonly initialToolchain?: AndroidToolchainStatus | null;
  /** 테스트·SSR용 초기 에뮬레이터/기기 상태(생략 시 IPC에서 자동 조회). */
  readonly initialEmulatorStatus?: AndroidEmulatorStatusDto | null;
  /** 테스트·SSR용 초기 USB 연결 가이드 열림 여부. */
  readonly initialShowUsbGuide?: boolean;
  /** TASK-538(DEC-594): 상단 바 버튼 항상 표시 설정값과 변경 콜백. */
  readonly showAndroidDockButton?: boolean;
  readonly onToggleAndroidDockButton?: (next: boolean) => void;
}

const DEFAULT_TOOLCHAIN_STATUS: AndroidToolchainStatus = {
  jdkInstalled: false,
  jdkVersion: null,
  jdkPath: null,
  sdkInstalled: false,
  sdkPath: null,
  capacitorReady: false,
  readyToBuild: false,
  estimatedDownloadMb: 450,
  lastApkPath: null,
  lastBuiltAt: null,
  lastError: null,
};

const DEFAULT_EMULATOR_STATUS: AndroidEmulatorStatusDto = {
  sdkPath: null,
  adbPath: null,
  emulatorPath: null,
  avdManagerPath: null,
  emulatorInstalled: false,
  avds: [],
  devices: [],
  usbDebuggingGuide: USB_DEBUGGING_GUIDE_STEPS,
};

function deviceKindLabel(kind: AndroidConnectedDeviceDto['kind']): string {
  return kind === 'emulator' ? '가상 에뮬레이터' : 'USB 실기기';
}

function deviceDisplayLabel(device: AndroidConnectedDeviceDto): string {
  const modelPart = device.model ? ` · ${device.model}` : '';
  return `${deviceKindLabel(device.kind)} · ${device.serial}${modelPart}`;
}

export function AndroidDevToolsCard({
  initialToolchain = null,
  initialEmulatorStatus = null,
  initialShowUsbGuide = false,
  showAndroidDockButton = false,
  onToggleAndroidDockButton,
}: AndroidDevToolsCardProps) {
  const id = useId();
  const [toolchain, setToolchain] = useState<AndroidToolchainStatus>(
    initialToolchain ?? DEFAULT_TOOLCHAIN_STATUS,
  );
  const [emulatorStatus, setEmulatorStatus] = useState<AndroidEmulatorStatusDto>(
    initialEmulatorStatus ?? DEFAULT_EMULATOR_STATUS,
  );
  const [progress, setProgress] = useState<AndroidBuildProgressPayload | null>(null);
  const [selectedSerial, setSelectedSerial] = useState<string>(
    () => initialEmulatorStatus?.devices[0]?.serial ?? '',
  );
  const [apkPath, setApkPath] = useState<string>(
    () => initialToolchain?.lastApkPath ?? '',
  );
  const [showUsbGuide, setShowUsbGuide] = useState<boolean>(initialShowUsbGuide);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');

  const applyEmulatorStatus = (next: AndroidEmulatorStatusDto) => {
    setEmulatorStatus(next);
    setSelectedSerial((prev) => {
      if (prev && next.devices.some((d) => d.serial === prev)) return prev;
      return next.devices[0]?.serial ?? '';
    });
  };

  const applyToolchainStatus = (next: AndroidToolchainStatus) => {
    setToolchain(next);
    if (next.lastApkPath) {
      setApkPath((prev) => (prev.trim() === '' ? next.lastApkPath! : prev));
    }
  };

  useEffect(() => {
    const ipc = getIpc();
    if (ipc === null) return;
    let alive = true;

    void ipc
      .invoke('android-builder:status', {})
      .then((next) => {
        if (alive && next) applyToolchainStatus(next);
      })
      .catch(() => undefined);

    void ipc
      .invoke('android-emulator:status', {})
      .then((res) => {
        if (alive && res?.status) applyEmulatorStatus(res.status);
      })
      .catch(() => undefined);

    const offProgress = ipc.on('android-builder:progress', (payload) => {
      if (alive) setProgress(payload);
    });

    return () => {
      alive = false;
      offProgress();
    };
  }, []);

  const refreshDevices = async () => {
    const ipc = getIpc();
    if (ipc === null) {
      setStatusMessage('데모 모드에서는 Android 기기를 감지할 수 없습니다.');
      return;
    }
    setBusyAction('refresh-devices');
    setErrorMessage('');
    try {
      const res = await ipc.invoke('android-emulator:status', {});
      if (res?.status) {
        applyEmulatorStatus(res.status);
        setStatusMessage(`연결된 Android 기기 ${res.status.devices.length}대를 감지했습니다.`);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '기기 감지에 실패했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallToolchain = async () => {
    const ipc = getIpc();
    if (ipc === null) {
      setStatusMessage('데모 모드에서는 Android 빌드 도구를 설치할 수 없습니다.');
      return;
    }
    setBusyAction('install-toolchain');
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await ipc.invoke('android-builder:install-toolchain', {});
      if (res.status) applyToolchainStatus(res.status);
      if (res.ok) {
        setStatusMessage('Android 빌드 도구 설치를 완료했습니다.');
      } else {
        setErrorMessage(res.error ?? 'Android 빌드 도구 설치에 실패했습니다.');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Android 빌드 도구 설치 중 오류가 발생했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveToolchain = async () => {
    const ipc = getIpc();
    if (ipc === null) {
      setStatusMessage('데모 모드에서는 Android 빌드 도구를 제거할 수 없습니다.');
      return;
    }
    setBusyAction('remove-toolchain');
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await ipc.invoke('android-builder:remove-toolchain', {});
      if (res.status) applyToolchainStatus(res.status);
      if (res.ok) {
        setStatusMessage('Android 빌드 도구를 제거했습니다.');
      } else {
        setErrorMessage(res.error ?? 'Android 빌드 도구 제거에 실패했습니다.');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Android 빌드 도구 제거 중 오류가 발생했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleBuildApk = async () => {
    const ipc = getIpc();
    if (ipc === null) {
      setStatusMessage('데모 모드에서는 Android .apk를 빌드할 수 없습니다.');
      return;
    }
    setBusyAction('build-apk');
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await ipc.invoke('android-builder:build-apk', {});
      if (res.ok && res.apkPath) {
        setApkPath(res.apkPath);
        setToolchain((prev) => ({
          ...prev,
          lastApkPath: res.apkPath ?? prev.lastApkPath,
          lastBuiltAt: new Date().toISOString(),
          lastError: null,
        }));
        setStatusMessage(`Android .apk 빌드를 완료했습니다: ${res.apkPath}`);
      } else {
        setErrorMessage(res.error ?? 'Android .apk 빌드에 실패했습니다.');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Android .apk 빌드 중 오류가 발생했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallEmulator = async () => {
    const ipc = getIpc();
    if (ipc === null) {
      setStatusMessage('데모 모드에서는 에뮬레이터를 설치할 수 없습니다.');
      return;
    }
    setBusyAction('install-emulator');
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await ipc.invoke('android-emulator:install', {});
      if (res.status) applyEmulatorStatus(res.status);
      if (res.ok) {
        setStatusMessage(`Android 에뮬레이터(${res.avdName ?? '기본 AVD'}) 설치를 완료했습니다.`);
      } else {
        setErrorMessage(res.error ?? 'Android 에뮬레이터 설치에 실패했습니다.');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Android 에뮬레이터 설치 중 오류가 발생했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartEmulator = async () => {
    const ipc = getIpc();
    if (ipc === null) {
      setStatusMessage('데모 모드에서는 에뮬레이터를 실행할 수 없습니다.');
      return;
    }
    setBusyAction('start-emulator');
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await ipc.invoke('android-emulator:start', {});
      if (res.ok) {
        setStatusMessage(`에뮬레이터(${res.avdName ?? '기본 AVD'})를 시작했습니다.`);
        await refreshDevices();
      } else {
        setErrorMessage(res.error ?? '에뮬레이터 실행에 실패했습니다.');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '에뮬레이터 실행 중 오류가 발생했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopEmulator = async (serial: string) => {
    const ipc = getIpc();
    if (ipc === null || !serial) return;
    setBusyAction('stop-emulator');
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await ipc.invoke('android-emulator:stop', { serial });
      if (res.ok) {
        setStatusMessage(`에뮬레이터(${serial})를 종료했습니다.`);
        await refreshDevices();
      } else {
        setErrorMessage(res.error ?? '에뮬레이터 종료에 실패했습니다.');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '에뮬레이터 종료 중 오류가 발생했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallApk = async () => {
    const ipc = getIpc();
    if (ipc === null) {
      setStatusMessage('데모 모드에서는 APK를 설치할 수 없습니다.');
      return;
    }
    const targetSerial = selectedSerial.trim();
    const targetApk = apkPath.trim();
    if (!targetSerial) {
      setErrorMessage('설치할 대상 기기(에뮬레이터 또는 USB 실기기)를 선택해 주세요.');
      return;
    }
    if (!targetApk) {
      setErrorMessage('설치할 .apk 파일 경로를 입력하거나 먼저 빌드해 주세요.');
      return;
    }
    setBusyAction('install-apk');
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await ipc.invoke('android-emulator:install-apk', {
        serial: targetSerial,
        apkPath: targetApk,
      });
      if (res.ok) {
        setStatusMessage(`기기(${targetSerial})에 APK 설치를 완료했습니다.`);
      } else {
        setErrorMessage(res.error ?? 'APK 설치에 실패했습니다.');
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'APK 설치 중 오류가 발생했습니다.');
    } finally {
      setBusyAction(null);
    }
  };

  const runningEmulator = emulatorStatus.devices.find((d) => d.kind === 'emulator') ?? null;
  const usbGuideSteps =
    emulatorStatus.usbDebuggingGuide.length > 0
      ? emulatorStatus.usbDebuggingGuide
      : USB_DEBUGGING_GUIDE_STEPS;
  const downloadMb = toolchain.estimatedDownloadMb > 0 ? toolchain.estimatedDownloadMb : 450;

  return (
    <section
      className="card android-dev-tools-card"
      aria-label="Android 빌드 도구 및 에뮬레이터"
      data-testid="android-dev-tools-card"
    >
      <div className="ins-head">
        <span>Android 빌드 도구 · 에뮬레이터 &amp; USB 실기기</span>
        <span className={`pill ${toolchain.readyToBuild ? 'tone-done' : 'tone-muted'}`}>
          {toolchain.readyToBuild ? '빌드 준비됨' : '선택 설치 필요'}
        </span>
      </div>

      <p className="small secondary">
        기본 설치기 용량을 늘리지 않고 필요할 때만 JDK 17 · Android SDK · 에뮬레이터를 선택 설치하고, USB 실기기나 에뮬레이터에 바로 .apk를 설치합니다.
      </p>

      <label className="toggle-row">
        <span>
          상단 바에 [📱 Android 화면] 버튼 항상 표시
          <small>꺼 두어도 현재 프로젝트가 Android 앱 개발 목적이거나 해당 프로젝트에서 APK 패키징 이력·Android 파일이 감지되면 버튼이 자동으로 나타납니다.</small>
        </span>
        <input
          type="checkbox"
          className="check"
          checked={showAndroidDockButton}
          disabled={onToggleAndroidDockButton === undefined}
          onChange={(e) => onToggleAndroidDockButton?.(e.target.checked)}
        />
      </label>

      {/* 1. 빌드 도구 영역 */}
      <div className="ins-list" aria-label="Android 빌드 도구 상태">
        <div className="ins-head">
          <span>빌드 도구 상태</span>
        </div>
        <div className="row small">
          <span className={`pill ${toolchain.jdkInstalled ? 'tone-done' : 'tone-muted'}`}>
            JDK 17 {toolchain.jdkInstalled ? (toolchain.jdkVersion ? `(${toolchain.jdkVersion})` : '준비됨') : '미설치'}
          </span>
          <span className={`pill ${toolchain.sdkInstalled ? 'tone-done' : 'tone-muted'}`}>
            Android SDK {toolchain.sdkInstalled ? '준비됨' : '미설치'}
          </span>
          <span className={`pill ${toolchain.capacitorReady ? 'tone-done' : 'tone-muted'}`}>
            Capacitor {toolchain.capacitorReady ? '준비됨' : '미설치'}
          </span>
        </div>

        {progress && progress.phase !== 'idle' && (
          <div className="ins-row" role="status" aria-label="Android 빌드 진행률">
            <span className="small">
              {progress.message} ({Math.round(progress.percent)}%)
            </span>
            <progress value={Math.max(0, Math.min(100, progress.percent))} max={100} />
          </div>
        )}

        <div className="row">
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={busyAction !== null}
            onClick={() => void handleInstallToolchain()}
          >
            {busyAction === 'install-toolchain'
              ? '설치 중…'
              : `📱 빌드 도구 선택 설치 (~${downloadMb}MB)`}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null || (!toolchain.jdkInstalled && !toolchain.sdkInstalled)}
            onClick={() => void handleRemoveToolchain()}
          >
            {busyAction === 'remove-toolchain' ? '제거 중…' : '도구 제거'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={busyAction !== null || !toolchain.readyToBuild}
            onClick={() => void handleBuildApk()}
          >
            {busyAction === 'build-apk' ? '빌드 중…' : '🚀 Android .apk 빌드'}
          </button>
        </div>

        {toolchain.lastApkPath && (
          <div className="ins-row">
            <span className="small muted">최근 빌드 APK: </span>
            <code className="small">{toolchain.lastApkPath}</code>
          </div>
        )}
      </div>

      {/* 2. 에뮬레이터 & USB 실기기 영역 */}
      <div className="ins-list" aria-label="에뮬레이터 및 USB 실기기 목록">
        <div className="ins-head">
          <span>에뮬레이터 &amp; USB 실기기 ({emulatorStatus.devices.length}대 감지)</span>
          <span className={`pill ${emulatorStatus.emulatorInstalled ? 'tone-done' : 'tone-muted'}`}>
            에뮬레이터 {emulatorStatus.emulatorInstalled ? '설치됨' : '미설치'}
          </span>
        </div>

        <div className="row">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null}
            onClick={() => void refreshDevices()}
          >
            {busyAction === 'refresh-devices' ? '감지 중…' : '🔄 기기 다시 감지'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleInstallEmulator()}
          >
            {busyAction === 'install-emulator' ? '설치 중…' : '📲 에뮬레이터 선택 설치'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null || !emulatorStatus.emulatorInstalled}
            onClick={() => void handleStartEmulator()}
          >
            {busyAction === 'start-emulator' ? '실행 중…' : '▶ 에뮬레이터 실행'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null || !runningEmulator}
            onClick={() => {
              if (runningEmulator) void handleStopEmulator(runningEmulator.serial);
            }}
          >
            ⏹ 종료
          </button>
        </div>

        {emulatorStatus.devices.length === 0 ? (
          <p className="small muted">
            감지된 Android 기기가 없습니다. 에뮬레이터를 실행하거나 USB 케이블로 휴대전화를 연결한 뒤 &quot;기기 다시 감지&quot;를 눌러 주세요.
          </p>
        ) : (
          <ul className="ins-list">
            {emulatorStatus.devices.map((device) => (
              <li key={device.serial} className="ins-row">
                <div className="row small">
                  <span className={`pill ${device.kind === 'usb-device' ? 'tone-done' : 'tone-accent'}`}>
                    {deviceKindLabel(device.kind)}
                  </span>
                  <strong>{device.serial}</strong>
                  {device.model && <span className="small muted">{device.model}</span>}
                  <span className="pill tone-muted">{device.state}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 3. APK 바로 설치 & USB 연결 가이드 */}
      <div className="ins-list" aria-label="APK 바로 설치 및 USB 연결 가이드">
        <div className="ins-head">
          <span>APK 바로 설치</span>
        </div>

        <div className="ins-row">
          <label className="small" htmlFor={`${id}-device-select`}>
            대상 기기
          </label>
          <select
            id={`${id}-device-select`}
            className="select"
            aria-label="설치 대상 Android 기기"
            value={selectedSerial}
            disabled={busyAction !== null || emulatorStatus.devices.length === 0}
            onChange={(e) => setSelectedSerial(e.target.value)}
          >
            {emulatorStatus.devices.length === 0 ? (
              <option value="">감지된 기기 없음</option>
            ) : (
              emulatorStatus.devices.map((device) => (
                <option key={device.serial} value={device.serial}>
                  {deviceDisplayLabel(device)}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="ins-row">
          <label className="small" htmlFor={`${id}-apk-path`}>
            APK 파일 경로
          </label>
          <input
            id={`${id}-apk-path`}
            type="text"
            className="input"
            aria-label="설치할 APK 경로"
            value={apkPath}
            disabled={busyAction !== null}
            placeholder="빌드된 .apk 경로 (자동 채움)"
            onChange={(e) => setApkPath(e.target.value)}
          />
        </div>

        <div className="row">
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={busyAction !== null || selectedSerial.trim() === '' || apkPath.trim() === ''}
            onClick={() => void handleInstallApk()}
          >
            {busyAction === 'install-apk' ? '설치 중…' : '📲 내 폰/에뮬레이터에 APK 바로 설치'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-expanded={showUsbGuide}
            onClick={() => setShowUsbGuide((prev) => !prev)}
          >
            ❓ USB 연결 가이드
          </button>
        </div>

        {showUsbGuide && (
          <div className="card stack" role="region" aria-label="USB 연결 가이드" data-testid="android-usb-guide">
            <strong className="small">USB 디버깅 4단계 연결 가이드</strong>
            <ol className="ins-list">
              {usbGuideSteps.map((step) => (
                <li key={step} className="small secondary">
                  {step}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      {statusMessage !== '' && (
        <p className="small muted" role="status">
          {statusMessage}
        </p>
      )}
      {errorMessage !== '' && (
        <div className="remote-connect-error" role="alert">
          {errorMessage}
        </div>
      )}
    </section>
  );
}
