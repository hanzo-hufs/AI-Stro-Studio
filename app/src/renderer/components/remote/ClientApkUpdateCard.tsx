import { useCallback, useEffect, useRef, useState } from 'react';
import {
  APK_INSTALL_CONFIRM_HINT_MS,
  compareSemver,
  downloadAndInstallClientApk,
  formatApkBuildTime,
  formatApkSize,
  isApkUpdateAvailable,
  mapApkNativeInstallMessage,
  type ApkDownloadProgress,
  type ClientApkDownloadTicket,
  type ClientApkTarget,
  type ClientApkUpdateInfo,
} from '../../remote/apk-updater';
import '../../styles/v22-remote-pc-settings.css';

export interface ClientApkUpdateCardProps {
  readonly target: ClientApkTarget;
  readonly currentVersion: string;
  readonly connected: boolean;
  readonly routeLabel?: string;
  readonly checkUpdate: () => Promise<ClientApkUpdateInfo | null>;
  readonly requestTicket: () => Promise<ClientApkDownloadTicket | null>;
}

type CardFeedbackKind = 'idle' | 'busy' | 'ok' | 'warn' | 'err';

interface CardFeedback {
  readonly kind: CardFeedbackKind;
  readonly text: string;
}

function normalizeVersionTag(version?: string): string {
  if (!version) return '-';
  const trimmed = version.trim();
  if (!trimmed) return '-';
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed : `v${trimmed}`;
}

function feedbackClassName(kind: CardFeedbackKind): string {
  if (kind === 'ok') return 'rpc-apk-feedback is-ok';
  if (kind === 'warn') return 'rpc-apk-feedback is-warn';
  if (kind === 'err') return 'rpc-apk-feedback is-err';
  if (kind === 'busy') return 'rpc-apk-feedback is-busy';
  return 'rpc-apk-feedback';
}

export function ClientApkUpdateCard({
  target,
  currentVersion,
  connected,
  routeLabel,
  checkUpdate,
  requestTicket,
}: ClientApkUpdateCardProps) {
  const checkUpdateRef = useRef(checkUpdate);
  checkUpdateRef.current = checkUpdate;
  const requestTicketRef = useRef(requestTicket);
  requestTicketRef.current = requestTicket;
  const mountedRef = useRef(true);

  const [info, setInfo] = useState<ClientApkUpdateInfo | null>(null);
  const [checkedOnce, setCheckedOnce] = useState(false);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmSlow, setConfirmSlow] = useState(false);
  const [progress, setProgress] = useState<ApkDownloadProgress | null>(null);
  const [feedback, setFeedback] = useState<CardFeedback>({ kind: 'idle', text: '' });
  const installGeneration = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runCheck = useCallback(async () => {
    if (!connected) return;
    setChecking(true);
    setFeedback({ kind: 'busy', text: '최신 APK 정보를 확인하는 중…' });
    try {
      const next = await checkUpdateRef.current();
      if (!mountedRef.current) return;
      setInfo(next);
      setCheckedOnce(true);
      setFeedback({ kind: 'idle', text: '' });
    } catch {
      if (!mountedRef.current) return;
      setCheckedOnce(true);
      setFeedback({ kind: 'err', text: 'APK 업데이트 정보를 확인하지 못했습니다.' });
    } finally {
      if (mountedRef.current) {
        setChecking(false);
      }
    }
  }, [connected]);

  useEffect(() => {
    if (connected) {
      void runCheck();
    }
  }, [connected, runCheck]);

  /** 집 PC APK가 지금 앱보다 새롭지 않으면 설치를 막는다. 버전을 비교할 수 없으면 최신으로 보지 않는다. */
  const upToDate = Boolean(info?.available && info.version && !isApkUpdateAvailable(currentVersion, info.version));

  useEffect(() => {
    if (!confirming) {
      setConfirmSlow(false);
      return;
    }
    const timer = setTimeout(() => setConfirmSlow(true), APK_INSTALL_CONFIRM_HINT_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const handleCancelInstall = useCallback(() => {
    installGeneration.current += 1;
    setDownloading(false);
    setConfirming(false);
    setFeedback({
      kind: 'warn',
      text: '업데이트를 취소했습니다. 시스템 설치 창이 열려 있으면 닫아 주세요.',
    });
  }, []);

  const handleInstall = useCallback(async (retry = false) => {
    if (!connected || !info?.available || upToDate || checking) return;
    if (downloading && !retry) return;
    const generation = installGeneration.current + 1;
    installGeneration.current = generation;
    const stillCurrent = () => mountedRef.current && installGeneration.current === generation;
    setDownloading(true);
    setConfirming(false);
    setProgress({ loaded: 0, total: info.sizeBytes ?? 0, percent: 0 });
    setFeedback({ kind: 'idle', text: '' });

    try {
      const ticket = await requestTicketRef.current();
      if (!stillCurrent()) return;
      if (!ticket) {
        setFeedback({ kind: 'err', text: '다운로드 티켓을 발급받지 못했습니다.' });
        return;
      }

      const outcome = await downloadAndInstallClientApk(ticket, (nextProgress) => {
        if (!stillCurrent()) return;
        setProgress(nextProgress);
      }, () => {
        if (stillCurrent()) setConfirming(true);
      });
      if (!stillCurrent()) return;

      if (outcome.status === 'cancelled' || outcome.status === 'permission-required') {
        setFeedback({ kind: 'warn', text: outcome.message });
      } else if (outcome.status === 'installed') {
        setFeedback({ kind: 'ok', text: outcome.message ?? '설치가 완료되었습니다.' });
      } else if (outcome.status === 'browser-download-started') {
        setFeedback({ kind: 'ok', text: '브라우저에서 APK 다운로드를 시작했습니다.' });
      } else {
        setFeedback({ kind: 'ok', text: 'Android 설치 절차를 시작했습니다.' });
      }
    } catch (error) {
      if (!stillCurrent()) return;
      const nativeMessage = error && typeof error === 'object' && 'message' in error ? error.message : null;
      const message = typeof nativeMessage === 'string' && nativeMessage.trim()
        ? nativeMessage : 'APK 다운로드 또는 설치에 실패했습니다.';
      setFeedback({ kind: 'err', text: mapApkNativeInstallMessage(message) });
    } finally {
      if (stillCurrent()) {
        setDownloading(false);
        setConfirming(false);
      }
    }
  }, [checking, connected, downloading, info, upToDate]);

  const targetLabel = target === 'tablet' ? '태블릿' : '모바일';
  const versionDiff = info?.available && info.version ? (compareSemver(info.version, currentVersion) ?? 0) : 0;
  const routeDisplay = routeLabel && routeLabel.trim().length > 0
    ? routeLabel
    : (connected ? '연결됨' : '연결 안 됨');

  return (
    <section className="rpc-settings-section rpc-apk-card" aria-label={`${targetLabel} 앱 무선 업데이트`}>
      <div className="rpc-apk-header">
        <div className="rpc-apk-heading">
          <h3 className="rpc-settings-section-title">앱 무선 업데이트</h3>
          <span className="rpc-apk-current-ver">
            {targetLabel} · 현재 {normalizeVersionTag(currentVersion)}
          </span>
        </div>
        <button
          type="button"
          className="rpc-settings-refresh"
          disabled={!connected || checking || downloading}
          onClick={() => void runCheck()}
        >
          🔄 확인
        </button>
      </div>

      {!connected ? (
        <p className="rpc-settings-notice">
          집 PC에 연결되면 최신 APK를 확인하고 무선으로 설치할 수 있습니다.
        </p>
      ) : null}

      {connected && checkedOnce && (!info || !info.available) && !checking ? (
        <p className="rpc-settings-notice">
          집 PC에 설치 가능한 최신 {targetLabel} APK가 없습니다.
        </p>
      ) : null}

      {connected && upToDate && !checking ? (
        <p className="rpc-apk-feedback is-ok" role="status">최신 버전입니다</p>
      ) : null}

      <dl className="rpc-apk-meta">
        <div className="rpc-apk-meta-row">
          <dt className="rpc-apk-meta-label">집 PC 최신 APK</dt>
          <dd className="rpc-apk-meta-value">
            {info?.available ? normalizeVersionTag(info.version) : '-'}
            {versionDiff > 0 ? <span className="rpc-apk-badge is-new">새 버전</span> : null}
          </dd>
        </div>
        <div className="rpc-apk-meta-row">
          <dt className="rpc-apk-meta-label">빌드 시각</dt>
          <dd className="rpc-apk-meta-value">{info?.available ? formatApkBuildTime(info.buildTimeMs) : '-'}</dd>
        </div>
        <div className="rpc-apk-meta-row">
          <dt className="rpc-apk-meta-label">파일 용량</dt>
          <dd className="rpc-apk-meta-value">{info?.available ? formatApkSize(info.sizeBytes) : '-'}</dd>
        </div>
        <div className="rpc-apk-meta-row">
          <dt className="rpc-apk-meta-label">연결 경로</dt>
          <dd className="rpc-apk-meta-value">{routeDisplay}</dd>
        </div>
      </dl>

      {downloading && progress ? (
        <div className="rpc-apk-progress" role="status" aria-live="polite">
          <progress
            className="rpc-apk-progress-bar"
            max={100}
            value={progress.percent}
            aria-label="APK 다운로드 진행률"
          />
          <span className="rpc-apk-progress-text">
            {confirming
              ? '설치 확인 창이 열렸습니다. 화면에서 [업데이트]를 눌러 주세요…'
              : progress.percent === 100
                ? '다운로드 완료 · 설치 확인 창을 여는 중…'
                : `다운로드 중… ${progress.percent}%`}
          </span>
          {confirming && confirmSlow ? (
            <span className="rpc-apk-progress-text">
              설치 창이 보이지 않나요?{' '}
              <button type="button" className="rpc-settings-refresh" onClick={() => void handleInstall(true)}>
                다시 시도
              </button>
            </span>
          ) : null}
        </div>
      ) : null}

      {(downloading || confirming) ? (
        <button type="button" className="rpc-apk-install-btn" onClick={handleCancelInstall}>
          취소
        </button>
      ) : null}

      {!downloading && feedback.text ? (
        <p className={feedbackClassName(feedback.kind)} role="status" aria-live="polite">
          {feedback.text}
        </p>
      ) : null}

      <button
        type="button"
        className="rpc-apk-install-btn"
        disabled={!connected || !info?.available || upToDate || checking || downloading}
        onClick={() => void handleInstall(false)}
      >
        {confirming ? '설치 확인 대기 중…' : downloading
          ? '업데이트 준비 중…'
          : '📲 무선 업데이트 다운로드 · 설치'}
      </button>
    </section>
  );
}
