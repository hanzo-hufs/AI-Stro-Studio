/**
 * TASK-263 REQ-2 (Q-284:1 · DEC-442): GitHub Releases 자동 업데이트 UI — 앱 상단 `UpdateBanner` + 설정창 `UpdateSettingsCard`.
 * 상태 모델은 main/updater/types.ts 의 UpdateState 와 1:1 호환되는 독립 타입이다(main 런타임 import 금지).
 * DEC-33: 인라인 style 0건 · HEX 0건. 진행 바는 네이티브 `<progress>` 를 쓴다(스타일은 styles/v15-panels.css).
 */
import { useState } from 'react';

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'unsupported'
  | 'error';

export type AppUpdateReason =
  | 'up-to-date'
  | 'offline'
  | 'no-release'
  | 'private-repo'
  | 'rate-limit'
  | 'http-error'
  | 'bad-response'
  | 'no-installer'
  | 'unsafe-url'
  | 'platform'
  | 'too-large'
  | 'checksum-mismatch'
  | 'checksum-missing'
  | 'download-failed'
  | 'not-ready'
  | 'shutdown-aborted'
  | 'spawn-failed'
  | 'file-missing';

export interface AppUpdateViewState {
  readonly status: AppUpdateStatus;
  readonly reason: AppUpdateReason | null;
  readonly message: string;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly releaseUrl: string | null;
  readonly releaseNotes: string | null;
  readonly progressPct: number;
  readonly transferredBytes: number;
  readonly totalBytes: number;
  readonly checksumProvided: boolean;
  readonly checksumVerified: boolean;
  readonly checkedAt: string | null;
}

const STATUS_LABEL: Record<AppUpdateStatus, string> = {
  idle: '대기 중',
  checking: '확인 중',
  available: '새 버전 있음',
  'not-available': '최신 버전',
  downloading: '다운로드 중',
  downloaded: '설치 준비 완료',
  unsupported: '지원되지 않음',
  error: '확인 실패',
};

export function updateStatusLabel(status: AppUpdateStatus): string {
  return STATUS_LABEL[status] ?? STATUS_LABEL.idle;
}

/** 바이트 → `42.5 MB` 형식(1024 단위). 음수·NaN·무한대는 `0 B`. */
export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return i === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[i]}`;
}

/**
 * 상단 배너 노출 판정. available/downloading/downloaded/error를 노출한다(KE07: 오류 시 배너 유지 + 재시도).
 * `나중에`/`닫기`로 닫은 동일 버전은 available/error에서만 숨긴다(downloading/downloaded로 바뀌면 다시 노출).
 */
export function shouldShowUpdateBanner(state: AppUpdateViewState | null | undefined, dismissedVersion?: string | null): boolean {
  if (!state) return false;
  if (state.status === 'downloading' || state.status === 'downloaded') return true;
  if (state.status === 'available') return !(dismissedVersion && state.latestVersion === dismissedVersion);
  if (state.status === 'error') {
    const dismissKey = state.latestVersion ?? `error:${state.reason ?? 'unknown'}`;
    return !(dismissedVersion && dismissKey === dismissedVersion);
  }
  return false;
}

function clampPct(pct: number): number {
  return Number.isFinite(pct) ? Math.min(100, Math.max(0, Math.round(pct))) : 0;
}

function bytesText(state: AppUpdateViewState): string {
  return state.totalBytes > 0
    ? `${formatUpdateBytes(state.transferredBytes)} / ${formatUpdateBytes(state.totalBytes)}`
    : formatUpdateBytes(state.transferredBytes);
}

const SAFE_CLOSE_NOTICE = '진행 중인 AI 작업을 안전하게 정리한 뒤 설치를 시작합니다';

function ChecksumBadge({ verified }: { readonly verified: boolean }) {
  return (
    <span className={`v15-badge ${verified ? 'v15-badge--ok' : 'v15-badge--warn'}`}>
      {verified ? '무결성 확인됨' : '검증 필요'}
    </span>
  );
}

export interface UpdateBannerProps {
  readonly state: AppUpdateViewState | null | undefined;
  readonly installing?: boolean;
  /** 이미 `나중에`로 닫은 버전(서버 렌더·테스트·상위 보존용 초기값). */
  readonly initialDismissedVersion?: string | null;
  readonly onDownload?: () => void;
  readonly onInstall?: () => void;
  readonly onDismiss?: (version: string | null) => void;
  readonly onOpenReleaseUrl?: (url: string) => void;
}

export function UpdateBanner(props: UpdateBannerProps) {
  const { state, installing, onDownload, onInstall, onDismiss, onOpenReleaseUrl } = props;
  const [dismissed, setDismissed] = useState<string | null>(props.initialDismissedVersion ?? null);
  if (!state || !shouldShowUpdateBanner(state, dismissed)) return null;
  const ver = state.latestVersion ?? '';
  const pct = clampPct(state.progressPct);
  const notes =
    state.releaseUrl && onOpenReleaseUrl ? (
      <button type="button" className="v15-btn v15-btn--ghost" onClick={() => onOpenReleaseUrl(state.releaseUrl as string)}>
        릴리스 노트 보기
      </button>
    ) : null;

  return (
    <div
      className={`v15-update-banner v15-update-banner--${state.status}`}
      role={state.status === 'error' ? 'alert' : 'status'}
      aria-live={state.status === 'error' ? 'assertive' : 'polite'}
    >
      {state.status === 'available' ? (
        <>
          <div className="v15-update-text">
            <strong>새 버전 v{ver} 출시</strong>
            <span className="v15-update-sub">현재 v{state.currentVersion} → v{ver}</span>
          </div>
          <div className="v15-update-actions">
            <button type="button" className="v15-btn v15-btn--primary" onClick={onDownload} disabled={!onDownload}>
              다운로드
            </button>
            {notes}
            <button
              type="button"
              className="v15-btn v15-btn--ghost"
              onClick={() => {
                setDismissed(state.latestVersion);
                onDismiss?.(state.latestVersion);
              }}
            >
              나중에
            </button>
          </div>
        </>
      ) : null}
      {state.status === 'downloading' ? (
        <div className="v15-update-text">
          <strong>v{ver} 다운로드 중 ({pct}%)</strong>
          <progress className="v15-progress" value={pct} max={100} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} />
          <span className="v15-update-sub">{bytesText(state)}</span>
        </div>
      ) : null}
      {state.status === 'downloaded' ? (
        <>
          <div className="v15-update-text">
            <strong>v{ver} 설치 준비 완료</strong>
            <span className="v15-update-sub">
              <ChecksumBadge verified={state.checksumVerified} /> {SAFE_CLOSE_NOTICE}
            </span>
          </div>
          <div className="v15-update-actions">
            <button type="button" className="v15-btn v15-btn--primary" onClick={onInstall} disabled={Boolean(installing) || !onInstall}>
              {installing ? '설치 준비 중…' : '재시작해 설치'}
            </button>
          </div>
        </>
      ) : null}
      {state.status === 'error' ? (
        <>
          <div className="v15-update-text">
            <strong>업데이트를 완료하지 못했습니다</strong>
            <span className="v15-update-sub">
              {(state.reason && FRIENDLY_REASON[state.reason]) || state.message || '업데이트 설치 또는 다운로드 중 오류가 발생했습니다.'}
            </span>
          </div>
          <div className="v15-update-actions">
            <button type="button" className="v15-btn v15-btn--primary" onClick={onDownload} disabled={!onDownload}>
              다시 받기
            </button>
            {notes}
            <button
              type="button"
              className="v15-btn v15-btn--ghost"
              onClick={() => {
                const dismissKey = state.latestVersion ?? `error:${state.reason ?? 'unknown'}`;
                setDismissed(dismissKey);
                onDismiss?.(state.latestVersion);
              }}
            >
              닫기
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

const FRIENDLY_REASON: Partial<Record<AppUpdateReason, string>> = {
  'private-repo': '아직 공개되지 않은 저장소라 업데이트를 확인할 수 없습니다. 문제가 아니며, 공개 후 자동으로 확인됩니다.',
  offline: '인터넷에 연결할 수 없어 업데이트를 확인하지 못했습니다. 연결한 뒤 다시 확인해 주세요.',
  'rate-limit': '잠시 확인 요청이 몰렸습니다. 조금 뒤 다시 확인해 주세요.',
  'no-release': '아직 게시된 릴리스가 없습니다.',
  platform: '이 운영체제에서는 자동 설치가 지원되지 않습니다.',
  'spawn-failed': '설치 프로그램을 실행하지 못했습니다. 파일을 다시 내려받아 시도해 주세요.',
  'shutdown-aborted': '안전 종료가 취소되어 설치를 중단했습니다. 작업이 끝난 뒤 다시 시도해 주세요.',
  'checksum-mismatch': '내려받은 설치 파일의 무결성 검증에 실패했습니다. 안전을 위해 다시 받아 주세요.',
  'checksum-missing': '설치 파일 검증 정보를 찾지 못했습니다. 잠시 후 다시 받아 주세요.',
  'download-failed': '설치 파일을 내려받지 못했습니다. 네트워크 연결을 확인한 뒤 다시 받아 주세요.',
  'file-missing': '내려받은 설치 파일을 찾을 수 없습니다. 다시 받아 주세요.',
};

function formatChecked(iso: string | null): string {
  return iso ? iso.replace('T', ' ').slice(0, 16) : '아직 확인 전';
}

export interface UpdateSettingsCardProps {
  readonly state: AppUpdateViewState | null | undefined;
  readonly installing?: boolean;
  readonly onCheck?: () => void;
  readonly onDownload?: () => void;
  readonly onInstall?: () => void;
  readonly onOpenReleaseUrl?: (url: string) => void;
}

export function UpdateSettingsCard(props: UpdateSettingsCardProps) {
  const { state, installing, onCheck, onDownload, onInstall, onOpenReleaseUrl } = props;
  if (!state) {
    return (
      <section className="v15-update-card" aria-label="업데이트">
        <h3 className="v15-update-card-title">업데이트</h3>
        <p className="v15-empty">업데이트 정보를 불러오는 중입니다…</p>
      </section>
    );
  }
  const busy = state.status === 'checking' || state.status === 'downloading';
  const retry =
    state.status === 'unsupported' ||
    state.status === 'error' ||
    state.reason === 'private-repo' ||
    state.reason === 'offline';
  const hint = state.reason ? FRIENDLY_REASON[state.reason] : undefined;
  const pct = clampPct(state.progressPct);
  const releaseUrl = state.releaseUrl;

  return (
    <section className="v15-update-card" aria-label="업데이트" data-status={state.status}>
      <div className="v15-update-card-head">
        <h3 className="v15-update-card-title">업데이트</h3>
        <span className={`v15-badge v15-badge--upd-${state.status}`}>{updateStatusLabel(state.status)}</span>
      </div>
      <p className="v15-update-msg">{state.message}</p>
      {hint && hint !== state.message ? <p className="v15-update-hint">{hint}</p> : null}
      <dl className="v15-dl">
        <dt>현재 버전</dt>
        <dd>v{state.currentVersion}</dd>
        {state.latestVersion ? (
          <>
            <dt>최신 버전</dt>
            <dd>v{state.latestVersion}</dd>
          </>
        ) : null}
        <dt>마지막 확인</dt>
        <dd>{formatChecked(state.checkedAt)}</dd>
      </dl>
      {state.status === 'downloading' ? (
        <div className="v15-update-text">
          <progress className="v15-progress" value={pct} max={100} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} />
          <span className="v15-update-sub">{pct}% · {bytesText(state)}</span>
        </div>
      ) : null}
      {state.status === 'downloaded' ? (
        <p className="v15-update-sub">
          <ChecksumBadge verified={state.checksumVerified} /> {SAFE_CLOSE_NOTICE}
        </p>
      ) : null}
      <div className="v15-update-actions">
        <button type="button" className="v15-btn" onClick={onCheck} disabled={busy || !onCheck}>
          {retry ? '다시 확인' : '지금 업데이트 확인'}
        </button>
        {state.status === 'available' ? (
          <button type="button" className="v15-btn v15-btn--primary" onClick={onDownload} disabled={!onDownload}>
            다운로드
          </button>
        ) : null}
        {state.status === 'downloaded' ? (
          <button type="button" className="v15-btn v15-btn--primary" onClick={onInstall} disabled={Boolean(installing) || !onInstall}>
            {installing ? '설치 준비 중…' : '재시작해 설치'}
          </button>
        ) : null}
        {releaseUrl && onOpenReleaseUrl ? (
          <button type="button" className="v15-btn v15-btn--ghost" onClick={() => onOpenReleaseUrl(releaseUrl)}>
            릴리스 노트 보기
          </button>
        ) : null}
      </div>
    </section>
  );
}
