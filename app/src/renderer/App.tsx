/**
 * 앱 진입 흐름.
 * - IPC 연결(Phase 4C 배선): setup:diagnose → (미충족) 첫 실행 설정 → project:list → (없음) 5단계 마법사 → 4-Zone 지휘실.
 * - IPC 미연결(단독 실행·스모크): 합성 데모 프로젝트로 지휘실을 바로 띄운다(데모 배너 표시).
 */

import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { AiStroIpcBridge, PeerAgentActionKind, PeerAgentAllowLevel, ProjectSummary, RemoteClientSavedSessionDto, SetupDiagnoseResult, SetupToolId } from '../../contracts/ipc-channels';
import type { RemoteRailProject } from './components/shell/ProjectRail';
import { PeerActionConfirmModal, type PeerActionConfirmRequest } from './components/remote/PeerActionConfirmModal';
import { RemoteConnectModal, type RemotePairingSubmitPayload } from './components/remote/RemoteConnectModal';
import { RemoteStatusBanner } from './components/remote/RemoteStatusBanner';
import { TitleBar } from './components/shell/TitleBar';
import { clearRemoteMode, loadBootstrapMode, saveBootstrapMode, type BootstrapModeState } from './remote/bootstrap-mode';
import { createRemoteAistroBridge, type RemoteAistroBridge, type RemoteAistroBridgeOptions, type RemoteConnectionState } from './remote/remote-bridge';
import { createDesktopRemoteSession, normalizeBaseUrl, pairWithRemoteHost, type RemoteBridgeAuth } from './remote/remote-session';
import { base64ToBytes } from './remote/crypto-web';
import {
  evaluatePcVersionGate,
  formatVersionTag,
  publishPcVersionGateUiState,
  rewritePeerDownloadUrlToConnectedBase,
  subscribeLocalPeerConfigChanged,
  type PcVersionGateResult,
} from './logic/peer-client-helpers';
import { APP_VERSION, type SettingsTabId } from './logic/settings';
import { classifyPeerActionRisk } from '../main/remote-host/peer-policy';

const Studio = lazy(() => import('./components/shell/Studio').then((m) => ({ default: m.Studio })));
const ClientSetupHelperView = lazy(() => import('./components/setup/ClientSetupHelperView').then((m) => ({ default: m.ClientSetupHelperView })));
const FirstRunSetup = lazy(() => import('./components/setup/FirstRunSetup').then((m) => ({ default: m.FirstRunSetup })));
const ProjectWizard = lazy(() => import('./components/wizard/ProjectWizard').then((m) => ({ default: m.ProjectWizard })));
const APP_LAZY_FALLBACK = <div className="lazy-loading small muted">화면 불러오는 중…</div>;
import { errorText, getIpc } from './data/bridge';
import { DEMO_DIAGNOSE, DEMO_PROJECTS } from './data/demo';
import { useGlobal } from './data/useGlobal';
import { resolveAppLanguage } from './logic/i18n';
import { applyProjectOrder, loadProjectOrder, saveProjectOrder } from './logic/project-order';
import { THEME_NAMES, type ThemeName } from './logic/tokens';
import type { BgStatusMap } from './logic/bg-status';
import './styles/work-tree.css';
import './styles/v201-beta-features.css';
import './styles/v20-remote-mobile.css';

type Phase = 'boot' | 'helper' | 'setup' | 'wizard' | 'studio' | 'error';

const THEME_KEY = 'aistro.theme';
const PEER_HEARTBEAT_INTERVAL_MS = 30_000;
const HIDDEN_PEER_HEARTBEAT_INTERVAL_MS = 120_000;
const DISCONNECTED: RemoteConnectionState = {
  status: 'disconnected',
  endpoint: null,
  reconnectAttempt: 0,
  lastSeq: 0,
  lastError: null,
};

interface PendingPeerActionItem {
  readonly request: PeerActionConfirmRequest;
  readonly normalizedPayload?: Readonly<Record<string, unknown>>;
}

function normalizePeerActionPayload(
  action: string,
  payload: unknown,
  connectedBaseUrl: string | null | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const record = payload as Record<string, unknown>;
  if (action === 'peer:adb-install-apk' && typeof record.downloadUrl === 'string') {
    const rewritten = rewritePeerDownloadUrlToConnectedBase(record.downloadUrl, connectedBaseUrl);
    if (rewritten !== record.downloadUrl) {
      return { ...record, downloadUrl: rewritten };
    }
  }
  return record;
}

/** 호스트가 보낸 등급은 더 엄격할 때만 따른다. 낮춰 보내도 이 PC에서 판정한 등급 아래로는 내려가지 않는다. */
function localPeerRiskTier(action: string, payload: unknown, claimed: PeerActionConfirmRequest['riskTier']): PeerActionConfirmRequest['riskTier'] {
  const tiers = ['R0', 'R1', 'R2', 'R3'] as const;
  // 알 수 없는 등급은 indexOf가 -1이라 이 PC의 판정이 그대로 쓰인다.
  return tiers[Math.max(tiers.indexOf(classifyPeerActionRisk(action, payload)), tiers.indexOf(claimed))]!;
}

/** TASK-690: PC ↔ PC 버전 불일치 시 원격 Studio 진입을 차단하고 원클릭 업데이트를 제공하는 게이트 화면. */
export function PcVersionGateScreen({
  gate,
  localVersion,
  hostVersion,
  checking,
  checkError,
  updateBusy,
  updateMessage,
  updateError,
  onInstallUpdate,
  onRecheck,
  onSwitchToLocal,
}: {
  readonly gate: PcVersionGateResult;
  readonly localVersion: string;
  readonly hostVersion: string;
  readonly checking: boolean;
  readonly checkError: string | null;
  readonly updateBusy: boolean;
  readonly updateMessage: string | null;
  readonly updateError: string | null;
  readonly onInstallUpdate: () => void;
  readonly onRecheck: () => void;
  readonly onSwitchToLocal: () => void;
}) {
  const hostTag = formatVersionTag(hostVersion);
  const localTag = formatVersionTag(localVersion);

  return (
    <div className="pc-version-gate-shell" data-testid="pc-version-gate-screen">
      <section className="card pc-version-gate-card" role="alert" aria-label="PC 원격 연결 버전 일치 게이트">
        <div className="ins-head">
          <span>PC ↔ PC 버전 일치 확인</span>
          <span className={`pill ${gate.status === 'checking' ? 'tone-warn' : 'tone-err'}`}>
            {gate.status === 'checking' ? '확인 중' : '버전 불일치'}
          </span>
        </div>

        {gate.status === 'host-newer' ? (
          <>
            <h2 className="pc-version-gate-title">메인 PC와 버전이 달라 원격 제어할 수 없습니다</h2>
            <p className="pc-version-gate-desc">
              메인 PC({hostTag})와 버전이 다릅니다(현재 {localTag}). 버전이 일치할 때만 원격 연결을 허용합니다.
            </p>
            <div className="pc-version-gate-meta">
              <div className="pc-connect-meta-row">
                <span className="small muted">메인 PC 버전</span>
                <strong>{hostTag}</strong>
              </div>
              <div className="pc-connect-meta-row">
                <span className="small muted">현재 PC 버전</span>
                <strong>{localTag}</strong>
              </div>
            </div>
            {!gate.canOneClickUpdate && (
              <p className="small muted">
                메인 PC에 Windows 설치 파일이 준비되지 않았습니다. 메인 PC와 같은 버전({hostTag})으로 업데이트한 뒤 다시 시도해 주세요.
              </p>
            )}
          </>
        ) : gate.status === 'host-older' ? (
          <>
            <h2 className="pc-version-gate-title">메인 PC를 먼저 업데이트해 주세요</h2>
            <p className="pc-version-gate-desc">
              메인 PC({hostTag})가 현재 PC({localTag})보다 구버전입니다. 메인 PC를 먼저 최신 버전으로 업데이트해 주세요.
            </p>
            <div className="pc-version-gate-meta">
              <div className="pc-connect-meta-row">
                <span className="small muted">메인 PC 버전</span>
                <strong>{hostTag}</strong>
              </div>
              <div className="pc-connect-meta-row">
                <span className="small muted">현재 PC 버전</span>
                <strong>{localTag}</strong>
              </div>
            </div>
          </>
        ) : (
          <>
            <h2 className="pc-version-gate-title">메인 PC 버전 일치 여부를 확인하는 중입니다</h2>
            <p className="pc-version-gate-desc">
              {checkError ?? '메인 PC와 현재 PC의 버전을 대조하고 있습니다…'}
            </p>
          </>
        )}

        {updateMessage && (
          <p className="small" role="status" data-testid="pc-version-gate-update-message">
            {updateMessage}
          </p>
        )}
        {updateError && (
          <p className="small pc-connect-inline-error" role="alert" data-testid="pc-version-gate-update-error">
            {updateError}
          </p>
        )}

        <div className="pc-version-gate-actions">
          {gate.status === 'host-newer' && gate.canOneClickUpdate && (
            <button
              type="button"
              className="btn btn-accent"
              disabled={updateBusy}
              onClick={onInstallUpdate}
              data-testid="pc-version-gate-update-btn"
            >
              {updateBusy ? '업데이트 내려받는 중…' : `메인 PC에서 ${hostTag} 내려받아 업데이트`}
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={checking || updateBusy}
            onClick={onRecheck}
          >
            {checking ? '확인 중…' : '다시 확인'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={onSwitchToLocal}
          >
            로컬 모드로 돌아가기
          </button>
        </div>
      </section>
    </div>
  );
}

export type RemoteProjectTabItem = RemoteRailProject;

export function mapRemoteProjectsForRail(
  projects: readonly Pick<ProjectSummary, 'id' | 'name' | 'initials'>[],
  hostName?: string,
  activeId?: string | null,
): readonly RemoteProjectTabItem[] {
  return projects.map(({ id, name, initials }) => ({
    id, name, initials, hostName, active: id === activeId,
  }));
}

export function findOverlappingRemoteProject(
  activeLocalProject: Pick<ProjectSummary, 'name'> | null | undefined,
  remoteProjects: readonly RemoteProjectTabItem[],
): RemoteProjectTabItem | undefined {
  return remoteProjects.find((project) => project.name === activeLocalProject?.name);
}
function initialTheme(): ThemeName {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved && (THEME_NAMES as readonly string[]).includes(saved)) return saved as ThemeName;
  } catch {
    // 저장소 접근 불가 시 기본 테마
  }
  return 'nocturne';
}

export interface RemoteTotpRequest {
  readonly id: number;
  readonly reason: string;
  readonly resolve: (code: string | null) => void;
}

/** TASK-680: 원격 PC가 TOTP를 요구할 때 뜨는 6자리 입력 모달. */
export function RemoteTotpModal({ reason, onDone }: { readonly reason: string; readonly onDone: (code: string | null) => void }) {
  const [code, setCode] = useState('');
  const valid = /^\d{6}$/.test(code);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) onDone(code);
  };
  return (
    <div className="remote-connect-backdrop">
      <form
        className="remote-connect-modal v250-totp-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="remote-totp-title"
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          // 지휘실의 Esc(응답 중지)로 새지 않게 한다.
          event.stopPropagation();
          onDone(null);
        }}
      >
        <h2 id="remote-totp-title" className="remote-connect-title">Google OTP 확인</h2>
        <p className="remote-connect-subtitle">원격 PC가 추가 인증을 요청했습니다: {reason}</p>
        <label className="remote-connect-field">
          <span>6자리 코드</span>
          <input
            className="input v250-totp-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
          />
        </label>
        <div className="v250-totp-actions">
          <button type="button" className="btn" onClick={() => onDone(null)}>취소</button>
          <button type="submit" className="btn btn-accent" disabled={!valid}>확인</button>
        </div>
      </form>
    </div>
  );
}

/** TASK-735(DEC-685): 조직 개편이 끝났을 때만 `reload`를 부른다. 같은 완료(프로젝트·시각)를 다시 받으면 건너뛴다. */
function onRestructureCompleted(ipc: AiStroIpcBridge, reload: () => void): () => void {
  const seen = new Map<string, string>();
  return ipc.on('project:restructure-state', ({ phase, projectId, updatedAt }) => {
    if (phase !== 'completed' || seen.get(projectId) === updatedAt) return;
    seen.set(projectId, updatedAt);
    reload();
  });
}

interface AppProps {
  /** 인증 세션을 소유한 데스크톱 진입점에서 메모리로 전달한다. */
  readonly remoteAuth?: RemoteBridgeAuth;
  readonly remoteSession?: RemoteAistroBridgeOptions;
}

export function App({ remoteAuth, remoteSession }: AppProps = {}) {
  const ipc = getIpc();
  const global = useGlobal();
  const [theme, setTheme] = useState<ThemeName>(initialTheme);
  const [phase, setPhase] = useState<Phase>(ipc ? 'boot' : 'studio');
  const [diagnose, setDiagnose] = useState<SetupDiagnoseResult | null>(ipc ? null : DEMO_DIAGNOSE);
  const [initialOrder] = useState(loadProjectOrder);
  const projectOrder = useRef(initialOrder);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>(() => ipc ? [] : applyProjectOrder(DEMO_PROJECTS, initialOrder));
  const [activeId, setActiveId] = useState<string | null>(() => projects[0]?.id ?? null);
  const [overlay, setOverlay] = useState<'none' | 'setup' | 'wizard'>('none');
  const [wizardInitialMode, setWizardInitialMode] = useState<'new' | 'import'>('new');
  const [pendingSetup, setPendingSetup] = useState<{ readonly projectId: string; readonly topic: string } | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootstrapMode, setBootstrapMode] = useState<BootstrapModeState>(() => loadBootstrapMode());
  const [pairedRemoteAuth, setPairedRemoteAuth] = useState<RemoteBridgeAuth | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [pairingSubmitting, setPairingSubmitting] = useState(false);
  const pairedSession = useRef<ReturnType<typeof createDesktopRemoteSession> | null>(null);
  const startupSession = useRef<Promise<{ session: RemoteClientSavedSessionDto | null }> | null>(null);
  const latestSavedSessionRef = useRef<RemoteClientSavedSessionDto | null>(null);
  const [remoteRestoreTick, setRemoteRestoreTick] = useState(0);
  const sessionWrite = useRef(Promise.resolve());
  const saveRemoteSession = useCallback((storedSession: RemoteClientSavedSessionDto) => {
    if (!ipc) return;
    sessionWrite.current = sessionWrite.current
      .then(async () => { await ipc.invoke('remote-client:session-save', { session: storedSession }); })
      .catch(() => undefined);
  }, [ipc]);
  const pairingRevision = useRef(0);
  // TASK-680(DEC-656): 화면 모드는 연결(페어링) 상태와 따로 둔다. 이 PC에 IPC가 없는 원격 클라이언트는 원격 화면으로 시작한다.
  const [workspaceMode, setWorkspaceMode] = useState<'local' | 'remote'>(() => (!ipc && bootstrapMode.mode === 'remote' ? 'remote' : 'local'));
  // TASK-680: 원격 TOTP 요청은 도착 순서대로 하나씩 묻는다(코드 하나를 두 요청에 재사용하지 않는다).
  const [totpQueue, setTotpQueue] = useState<readonly RemoteTotpRequest[]>([]);
  const totpPending = useRef<readonly RemoteTotpRequest[]>([]);
  const totpSeq = useRef(0);
  const [remoteSendError, setRemoteSendError] = useState<string | null>(null);
  const updateTotpQueue = useCallback((next: readonly RemoteTotpRequest[]) => {
    totpPending.current = next;
    setTotpQueue(next);
  }, []);
  const onTotpPrompt = useCallback((_channel: string, reason: string) => new Promise<string | null>((resolve) => {
    updateTotpQueue([...totpPending.current, { id: ++totpSeq.current, reason, resolve }]);
  }), [updateTotpQueue]);
  const answerTotp = (code: string | null) => {
    const [head, ...rest] = totpPending.current;
    updateTotpQueue(rest);
    head?.resolve(code);
  };
  const cancelTotp = useCallback(() => {
    const pending = totpPending.current;
    if (pending.length === 0) return;
    updateTotpQueue([]);
    for (const request of pending) request.resolve(null);
  }, [updateTotpQueue]);
  const onSendError = useCallback((_channel: string, error: Error) => {
    setRemoteSendError(error.message);
  }, []);
  useEffect(() => () => {
    pairingRevision.current++;
    pairedSession.current?.clear();
    pairedSession.current = null;
    cancelTotp();
  }, [cancelTotp]);

  const [remoteConnectionState, setRemoteConnectionState] = useState(DISCONNECTED);
  const [remoteProjects, setRemoteProjects] = useState<readonly ProjectSummary[]>([]);
  const [activeRemoteId, setActiveRemoteId] = useState<string | null>(null);
  const [remoteResyncSeq, setRemoteResyncSeq] = useState(0);
  const [pendingSettingsTab, setPendingSettingsTab] = useState<SettingsTabId | null>(null);
  const [helpRequestSeq, setHelpRequestSeq] = useState(0);
  // TASK-679: 원격 지휘실·E-STOP이 쓰는 원격 브리지와 원격 PC의 E-STOP 상태.
  const [remoteIpc, setRemoteIpc] = useState<AiStroIpcBridge | null>(null);
  const [remoteEstop, setRemoteEstop] = useState(false);
  const [remoteBgStatusMap, setRemoteBgStatusMap] = useState<BgStatusMap>({});
  // TASK-690: PC ↔ PC 버전 일치 게이트 · 원클릭 Windows 업데이터 · 클라이언트 피어 확인 모달 상태.
  const remoteBridgeRef = useRef<RemoteAistroBridge | null>(null);
  const [localAppVersion, setLocalAppVersion] = useState<string>(APP_VERSION);
  const [versionGateActive, setVersionGateActive] = useState(false);
  const [hostVersion, setHostVersion] = useState<string>('');
  const [hostUpdateAvailable, setHostUpdateAvailable] = useState(false);
  const [versionChecking, setVersionChecking] = useState(false);
  const [versionCheckError, setVersionCheckError] = useState<string | null>(null);
  const [windowsUpdateBusy, setWindowsUpdateBusy] = useState(false);
  const [windowsUpdateMessage, setWindowsUpdateMessage] = useState<string | null>(null);
  const [windowsUpdateError, setWindowsUpdateError] = useState<string | null>(null);
  const [peerConfirmQueue, setPeerConfirmQueue] = useState<readonly PendingPeerActionItem[]>([]);
  const [peerConfirmBusy, setPeerConfirmBusy] = useState(false);
  const autoEnteredRemote = useRef(false);
  const remoteMeta = bootstrapMode.meta;
  const effectiveRemoteAuth = [pairedRemoteAuth, remoteAuth, remoteSession].find(
    (auth) => auth && auth.deviceId === remoteMeta?.deviceId,
  );
  const versionGate = useMemo(
    () => evaluatePcVersionGate(localAppVersion, hostVersion, hostUpdateAvailable),
    [localAppVersion, hostVersion, hostUpdateAvailable],
  );

  const recheckRemoteHostVersion = useCallback(async () => {
    const bridge = remoteBridgeRef.current;
    if (!bridge || typeof bridge.checkClientApkUpdate !== 'function') return;
    setVersionChecking(true);
    setVersionCheckError(null);
    try {
      const info = await bridge.checkClientApkUpdate('windows');
      if (remoteBridgeRef.current !== bridge) return;
      if (!info || !info.hostVersion) {
        setHostVersion('');
        setHostUpdateAvailable(false);
        setVersionCheckError('메인 PC 버전 정보를 확인할 수 없습니다. 잠시 후 [다시 확인]을 눌러 주세요.');
        return;
      }
      setHostVersion(info.hostVersion);
      setHostUpdateAvailable(Boolean(info.available));
    } catch (error) {
      if (remoteBridgeRef.current !== bridge) return;
      setHostVersion('');
      setHostUpdateAvailable(false);
      setVersionCheckError(errorText(error));
    } finally {
      if (remoteBridgeRef.current === bridge) setVersionChecking(false);
    }
  }, []);

  const installWindowsUpdateFromHost = useCallback(async () => {
    const bridge = remoteBridgeRef.current;
    if (!bridge || typeof bridge.requestClientApkTicket !== 'function') {
      setWindowsUpdateError('메인 PC에 업데이트 티켓을 요청할 수 없습니다.');
      return;
    }
    if (!ipc) {
      setWindowsUpdateError('데스크톱 앱 환경에서만 Windows 설치판 업데이트를 실행할 수 있습니다.');
      return;
    }
    setWindowsUpdateBusy(true);
    setWindowsUpdateError(null);
    setWindowsUpdateMessage('메인 PC에서 Windows 설치 파일 정보를 요청하는 중입니다…');
    try {
      const ticket = await bridge.requestClientApkTicket('windows');
      if (!ticket) {
        setWindowsUpdateMessage(null);
        setWindowsUpdateError('메인 PC에 Windows 설치 파일이 준비되지 않았습니다.');
        return;
      }
      const connectedBaseUrl = bridge.getConnectionState?.()?.endpoint?.url;
      const downloadUrl = rewritePeerDownloadUrlToConnectedBase(ticket.url, connectedBaseUrl);
      setWindowsUpdateMessage(`AI-Stro ${formatVersionTag(ticket.version)} 설치 파일을 내려받아 검증하는 중입니다…`);
      const result = await ipc.invoke('remote-client:install-windows-update', {
        url: downloadUrl,
        sha256: ticket.sha256,
        filename: ticket.filename,
        version: ticket.version,
      });
      if (!result.ok) {
        setWindowsUpdateMessage(null);
        setWindowsUpdateError(result.error ?? 'Windows 업데이트 설치에 실패했습니다.');
        return;
      }
      setWindowsUpdateMessage(
        result.launched
          ? `AI-Stro ${formatVersionTag(ticket.version)} 설치 프로그램을 실행했습니다. 업데이트 완료 후 앱을 다시 실행해 주세요.`
          : `설치 파일(${ticket.filename})을 내려받았습니다.`,
      );
    } catch (error) {
      setWindowsUpdateMessage(null);
      setWindowsUpdateError(errorText(error));
    } finally {
      setWindowsUpdateBusy(false);
    }
  }, [ipc]);

  const handlePeerActionDecision = useCallback(async (approve: boolean) => {
    const current = peerConfirmQueue[0];
    const bridge = remoteBridgeRef.current;
    if (!current) return;
    if (!approve) {
      bridge?.sendPeerActionResult?.({
        requestId: current.request.requestId,
        ok: false,
        code: 'PEER_USER_REJECTED',
        reason: '클라이언트 PC 사용자가 요청을 거절했습니다.',
      });
      setPeerConfirmQueue((prev) => prev.filter((item) => item.request.requestId !== current.request.requestId));
      return;
    }
    if (!ipc) {
      bridge?.sendPeerActionResult?.({
        requestId: current.request.requestId,
        ok: false,
        code: 'PEER_LOCAL_IPC_UNAVAILABLE',
        reason: '로컬 IPC를 사용할 수 없어 작업을 실행하지 못했습니다.',
      });
      setPeerConfirmQueue((prev) => prev.filter((item) => item.request.requestId !== current.request.requestId));
      return;
    }
    setPeerConfirmBusy(true);
    try {
      const execResult = await ipc.invoke('peer-agent:local-exec', {
        requestId: current.request.requestId,
        action: current.request.action as PeerAgentActionKind,
        ...(current.normalizedPayload ? { payload: current.normalizedPayload } : {}),
        approved: true,
      });
      bridge?.sendPeerActionResult?.({
        requestId: current.request.requestId,
        ok: execResult.ok,
        ...(execResult.ok
          ? { result: execResult.data }
          : { code: 'PEER_EXEC_FAILED', reason: execResult.error ?? '원격 작업 실행에 실패했습니다.' }),
      });
    } catch (error) {
      bridge?.sendPeerActionResult?.({
        requestId: current.request.requestId,
        ok: false,
        code: 'PEER_EXEC_FAILED',
        reason: errorText(error),
      });
    } finally {
      setPeerConfirmBusy(false);
      setPeerConfirmQueue((prev) => prev.filter((item) => item.request.requestId !== current.request.requestId));
    }
  }, [ipc, peerConfirmQueue]);
  useEffect(() => {
    if (!ipc || pairedRemoteAuth || remoteAuth || remoteSession) return;
    const revision = pairingRevision.current;
    let cancelled = false;
    startupSession.current ??= ipc.invoke('remote-client:session-load', {});
    void startupSession.current.then(({ session: loadedSession }) => {
      if (!loadedSession || cancelled || revision !== pairingRevision.current || pairedSession.current) return;
      const { hostId, deviceId, hostName, lanUrl, tailscaleUrl, namedTunnelUrl, gistId } = loadedSession;
      const gistEncKey = loadedSession.gistEncKeyBase64 ? base64ToBytes(loadedSession.gistEncKeyBase64) : undefined;
      const mode = saveBootstrapMode('remote', {
        hostId, deviceId, lanUrl, tailscaleUrl, namedTunnelUrl, gistId,
        deviceName: remoteMeta?.deviceId === deviceId ? remoteMeta.deviceName : hostName,
      });
      if (mode.mode !== 'remote') return;
      latestSavedSessionRef.current = loadedSession;
      const restored = createDesktopRemoteSession({
        ...loadedSession,
        baseUrl: namedTunnelUrl ?? lanUrl ?? tailscaleUrl ?? '',
        gistEncKey,
      }, {
        onCredentialsUpdated: ({ accessToken, refreshToken, lanUrl: nextLanUrl, tailscaleUrl: nextTailscaleUrl, namedTunnelUrl: nextNamedTunnelUrl, gistId: nextGistId }) => {
          const session = {
            ...(latestSavedSessionRef.current ?? loadedSession),
            ...(nextLanUrl !== undefined ? { lanUrl: nextLanUrl } : {}),
            ...(typeof nextTailscaleUrl === 'string' ? { tailscaleUrl: nextTailscaleUrl } : {}),
            ...(nextNamedTunnelUrl !== undefined ? { namedTunnelUrl: nextNamedTunnelUrl } : {}),
            ...(nextGistId !== undefined ? { gistId: nextGistId } : {}),
          };
          latestSavedSessionRef.current = { ...session, accessToken, refreshToken, savedAt: Date.now() };
          saveRemoteSession({ ...session, accessToken, refreshToken, savedAt: Date.now() });
        },
        onTotpPrompt,
        onSendError,
      });
      pairedSession.current = restored;
      setPairedRemoteAuth(restored.auth);
      setBootstrapMode(mode);
      setPairingOpen(false);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [ipc, pairedRemoteAuth, remoteAuth, remoteSession, remoteMeta, saveRemoteSession, onTotpPrompt, onSendError, remoteRestoreTick]);

  useEffect(() => {
    if (bootstrapMode.mode !== 'remote' || !effectiveRemoteAuth) return;
    let disposed = false;
    let remoteBridge: RemoteAistroBridge;
    const handleResyncRequired = (currentSeq: number) => {
      effectiveRemoteAuth.onResyncRequired?.(currentSeq);
      if (disposed || remoteBridgeRef.current !== remoteBridge) return;
      if (typeof remoteBridge.checkClientApkUpdate === 'function') {
        void recheckRemoteHostVersion();
      }
      sendPeerHelloNow();
      void remoteBridge.ipc.invoke('project:list', {}).then(({ projects: list }) => {
        if (!disposed && remoteBridgeRef.current === remoteBridge) {
          setRemoteProjects(applyProjectOrder(list, projectOrder.current));
        }
      }).catch(() => undefined);
      setRemoteResyncSeq((seq) => seq + 1);
    };
    try {
      remoteBridge = createRemoteAistroBridge({
        ...effectiveRemoteAuth,
        onResyncRequired: handleResyncRequired,
      });
    } catch {
      return;
    }
    remoteBridgeRef.current = remoteBridge;
    setRemoteIpc(remoteBridge.ipc);
    const hasVersionCheck = typeof remoteBridge.checkClientApkUpdate === 'function';
    setVersionGateActive(hasVersionCheck);
    setHostVersion('');
    setHostUpdateAvailable(false);
    setVersionCheckError(null);
    setWindowsUpdateMessage(null);
    setWindowsUpdateError(null);

    const unsubscribeEstop = remoteBridge.ipc.on('chain:estop-state', ({ active }) => setRemoteEstop(active));
    const unsubscribeRestructure = onRestructureCompleted(remoteBridge.ipc, () => {
      void remoteBridge.ipc.invoke('project:list', {}).then(({ projects: list }) => {
        if (!disposed && remoteBridgeRef.current === remoteBridge) setRemoteProjects(applyProjectOrder(list, projectOrder.current));
      }).catch(() => undefined);
    });

    let peerHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let peerAllowLevel: PeerAgentAllowLevel = 'off';
    let peerStatusRevision = 0;
    const clearPeerHeartbeat = () => {
      if (peerHeartbeatTimer !== null) {
        clearInterval(peerHeartbeatTimer);
        peerHeartbeatTimer = null;
      }
    };

    const sendPeerHelloNow = () => {
      if (!ipc || disposed || typeof remoteBridge.sendPeerHello !== 'function') return;
      const currentRevision = ++peerStatusRevision;
      void ipc.invoke('peer-agent:local-status', {}).then((status) => {
        if (disposed || remoteBridgeRef.current !== remoteBridge || currentRevision !== peerStatusRevision) return;
        peerAllowLevel = status.allowLevel;
        if (typeof status.appVersion === 'string' && status.appVersion.trim().length > 0) {
          setLocalAppVersion(status.appVersion.trim());
        }
        remoteBridge.sendPeerHello({
          hostname: status.hostname,
          platform: status.platform,
          appVersion: status.appVersion,
          allowLevel: status.allowLevel,
          adbAvailable: status.adbAvailable,
          adbDevices: status.adbDevices,
        });
      }).catch(() => undefined);
    };

    const startPeerHeartbeat = () => {
      clearPeerHeartbeat();
      if (ipc && typeof remoteBridge.sendPeerHello === 'function') {
        const interval = document.visibilityState === 'hidden'
          ? HIDDEN_PEER_HEARTBEAT_INTERVAL_MS
          : PEER_HEARTBEAT_INTERVAL_MS;
        peerHeartbeatTimer = setInterval(sendPeerHelloNow, interval);
      }
    };
    const onPeerVisibilityChange = () => {
      if (peerHeartbeatTimer === null) return;
      if (document.visibilityState === 'visible') sendPeerHelloNow();
      startPeerHeartbeat();
    };
    document.addEventListener('visibilitychange', onPeerVisibilityChange);

    const unsubscribePeerConfig = subscribeLocalPeerConfigChanged(() => {
      peerAllowLevel = 'off';
      peerStatusRevision++;
      if (remoteBridge.getConnectionState?.()?.status === 'connected') {
        sendPeerHelloNow();
      }
    });

    const unsubscribePeerRequest = remoteBridge.onPeerActionRequest?.((received) => {
      if (disposed || remoteBridgeRef.current !== remoteBridge) return;
      const connectedBaseUrl = remoteBridge.getConnectionState?.()?.endpoint?.url;
      const normalizedPayload = normalizePeerActionPayload(received.action, received.payload, connectedBaseUrl);
      const frame = { ...received, riskTier: localPeerRiskTier(received.action, received.payload, received.riskTier) };
      if (frame.riskTier === 'R3' || (frame.riskTier === 'R2' && peerAllowLevel !== 'full-auto')) {
        setPeerConfirmQueue((prev) => [
          ...prev.filter((item) => item.request.requestId !== frame.requestId),
          { request: frame, normalizedPayload },
        ]);
        return;
      }
      if (!ipc) {
        remoteBridge.sendPeerActionResult?.({
          requestId: frame.requestId,
          ok: false,
          code: 'PEER_LOCAL_IPC_UNAVAILABLE',
          reason: '로컬 IPC를 사용할 수 없어 작업을 실행하지 못했습니다.',
        });
        return;
      }
      void ipc.invoke('peer-agent:local-exec', {
        requestId: frame.requestId,
        action: frame.action as PeerAgentActionKind,
        ...(normalizedPayload ? { payload: normalizedPayload } : {}),
        approved: false,
      }).then((execResult) => {
        if (disposed || remoteBridgeRef.current !== remoteBridge) return;
        remoteBridge.sendPeerActionResult?.({
          requestId: frame.requestId,
          ok: execResult.ok,
          ...(execResult.ok
            ? { result: execResult.data }
            : { code: 'PEER_EXEC_FAILED', reason: execResult.error ?? '원격 작업 실행에 실패했습니다.' }),
        });
      }).catch((error: unknown) => {
        if (disposed || remoteBridgeRef.current !== remoteBridge) return;
        remoteBridge.sendPeerActionResult?.({
          requestId: frame.requestId,
          ok: false,
          code: 'PEER_EXEC_FAILED',
          reason: errorText(error),
        });
      });
    });

    const unsubscribePeerCancel = remoteBridge.onPeerActionCancel?.(({ requestId }) => {
      setPeerConfirmQueue((prev) => prev.filter((item) => item.request.requestId !== requestId));
      // 이미 실행 중이면 자식 프로세스까지 끊는다. 계약에 없는 로컬 전용 액션이라 형 변환이 필요하다.
      void ipc?.invoke('peer-agent:local-exec', {
        requestId, action: 'peer:cancel' as string as PeerAgentActionKind,
      }).catch(() => undefined);
    });

    let lastStatus: RemoteConnectionState['status'] | null = null;
    let revision = 0;
    const unsubscribe = remoteBridge.onConnectionStateChange((state) => {
      setRemoteConnectionState(state);
      if (state.status === lastStatus) return;
      lastStatus = state.status;
      const requestRevision = ++revision;
      // 재연결 중에는 보던 원격 지휘실을 그대로 둔다(끊김이 확정될 때만 비운다).
      if (state.status !== 'connected') {
        clearPeerHeartbeat();
        peerStatusRevision++;
        if (state.status === 'reconnecting') return;
        setRemoteProjects([]);
        setActiveRemoteId(null);
        setHostVersion('');
        setHostUpdateAvailable(false);
        return;
      }
      if (hasVersionCheck) {
        void recheckRemoteHostVersion();
      }
      sendPeerHelloNow();
      startPeerHeartbeat();
      void remoteBridge.ipc.invoke('project:list', {}).then(({ projects: list }) => {
        if (requestRevision === revision) setRemoteProjects(applyProjectOrder(list, projectOrder.current));
      }).catch(() => undefined); // 재연결 직후 조회가 실패하면 이전 목록을 유지한다(끊기면 위에서 비운다).
    });
    void remoteBridge.connect().catch(() => undefined);
    return () => {
      disposed = true;
      revision++;
      document.removeEventListener('visibilitychange', onPeerVisibilityChange);
      clearPeerHeartbeat();
      unsubscribe();
      unsubscribeEstop();
      unsubscribeRestructure();
      unsubscribePeerConfig();
      unsubscribePeerRequest?.();
      unsubscribePeerCancel?.();
      remoteBridge.disconnect();
      if (remoteBridgeRef.current === remoteBridge) remoteBridgeRef.current = null;
      setRemoteIpc(null);
      setRemoteEstop(false);
      setRemoteConnectionState(DISCONNECTED);
      setRemoteProjects([]);
      setActiveRemoteId(null);
      setRemoteBgStatusMap({});
      setRemoteSendError(null);
      setVersionGateActive(false);
      setHostVersion('');
      setHostUpdateAvailable(false);
      setVersionChecking(false);
      setVersionCheckError(null);
      setWindowsUpdateBusy(false);
      setWindowsUpdateMessage(null);
      setWindowsUpdateError(null);
      setPeerConfirmQueue([]);
      setPeerConfirmBusy(false);
      publishPcVersionGateUiState(null);
      cancelTotp();
    };
  }, [bootstrapMode.mode, effectiveRemoteAuth, cancelTotp, ipc, recheckRemoteHostVersion]);

  useEffect(() => {
    if (!versionGateActive || remoteConnectionState.status !== 'connected') {
      publishPcVersionGateUiState(null);
      return;
    }
    publishPcVersionGateUiState({
      active: true,
      gate: versionGate,
      localVersion: localAppVersion,
      hostVersion,
      checking: versionChecking,
      checkError: versionCheckError,
      updateBusy: windowsUpdateBusy,
      updateMessage: windowsUpdateMessage,
      updateError: windowsUpdateError,
      onInstallUpdate: installWindowsUpdateFromHost,
      onRecheck: recheckRemoteHostVersion,
    });
  }, [
    versionGateActive,
    remoteConnectionState.status,
    versionGate,
    localAppVersion,
    hostVersion,
    versionChecking,
    versionCheckError,
    windowsUpdateBusy,
    windowsUpdateMessage,
    windowsUpdateError,
    installWindowsUpdateFromHost,
    recheckRemoteHostVersion,
  ]);

  // 원격 화면에서는 항상 원격 프로젝트 하나를 고른 상태로 둔다(전환·페어링 직후·선택한 프로젝트 삭제 뒤).
  useEffect(() => {
    const first = remoteProjects[0];
    if (workspaceMode !== 'remote' || activeRemoteId !== null || !first) return;
    setActiveRemoteId(first.id);
  }, [workspaceMode, activeRemoteId, remoteProjects]);

  // TASK-679: 이 PC에 프로젝트가 없으면 연결이 성립됐을 때 한 번만 원격 화면으로 들어간다. 이후 로컬 전환은 유지한다.
  useEffect(() => {
    if (autoEnteredRemote.current || phase === 'boot' || projects.length > 0 || remoteProjects.length === 0) return;
    autoEnteredRemote.current = true;
    setWorkspaceMode('remote');
  }, [phase, projects.length, remoteProjects]);

  /** 화면만 로컬로 바꾼다. 페어링·저장 세션·원격 브리지는 그대로 둔다. */
  const enterLocalMode = () => {
    setWorkspaceMode('local');
    setPairingOpen(false);
    setRemoteSendError(null);
    cancelTotp();
  };

  const enterRemoteMode = () => setWorkspaceMode('remote');

  // 지시서의 `disconnectRemoteHost`: 실제 연결 해제. 설정 → 다른 PC 연결의 [연결 해제]에서만 부른다.
  const switchToLocal = () => {
    pairingRevision.current++;
    startupSession.current = Promise.resolve({ session: null });
    latestSavedSessionRef.current = null;
    pairedSession.current?.clear();
    pairedSession.current = null;
    setPairedRemoteAuth(null);
    setWorkspaceMode('local');
    setRemoteSendError(null);
    cancelTotp();
    autoEnteredRemote.current = false;
    setPairingOpen(false);
    setPairingError(null);
    setPairingSubmitting(false);
    if (ipc) {
      sessionWrite.current = sessionWrite.current
        .then(async () => { await ipc.invoke('remote-client:session-clear', {}); })
        .catch(() => undefined);
    }
    setBootstrapMode(clearRemoteMode());
  };

  const submitRemotePairing = async (payload: RemotePairingSubmitPayload) => {
    if (pairingSubmitting) return;
    const revision = ++pairingRevision.current;
    setPairingSubmitting(true);
    setPairingError(null);
    try {
      const credentials = await pairWithRemoteHost(payload);
      if (revision !== pairingRevision.current) return;
      const { gistEncKey, tailscaleUrl, baseUrl, lanUrl, namedTunnelUrl, ...fields } = credentials;
      const isLan = baseUrl === normalizeBaseUrl(lanUrl ?? '');
      const isTailscale = baseUrl === tailscaleUrl;
      // UX-A33: LAN 연결 시에도 호스트가 전달한 namedTunnelUrl을 지우지 않고 보존한다.
      const preservedNamedTunnelUrl = namedTunnelUrl ?? (isLan || isTailscale ? undefined : baseUrl);
      const nextMode = saveBootstrapMode('remote', {
        hostId: credentials.hostId,
        deviceId: credentials.deviceId,
        deviceName: payload.deviceName,
        lanUrl: credentials.lanUrl,
        tailscaleUrl: credentials.tailscaleUrl,
        namedTunnelUrl: preservedNamedTunnelUrl,
        gistId: credentials.gistId,
      });
      if (nextMode.mode !== 'remote') throw new Error('원격 호스트 정보를 저장할 수 없습니다.');
      const storedSession: RemoteClientSavedSessionDto = {
        hostId: fields.hostId,
        deviceId: fields.deviceId,
        deviceSecret: fields.deviceSecret,
        accessToken: fields.accessToken,
        refreshToken: fields.refreshToken,
        trustTier: fields.trustTier,
        gistId: fields.gistId,
        hostName: payload.deviceName,
        lanUrl: isLan ? baseUrl : lanUrl,
        tailscaleUrl: tailscaleUrl ?? undefined,
        namedTunnelUrl: preservedNamedTunnelUrl,
        gistEncKeyBase64: gistEncKey && btoa(String.fromCharCode(...gistEncKey)),
        savedAt: Date.now(),
      };
      const initialStored = storedSession;
      latestSavedSessionRef.current = storedSession;
      const session = createDesktopRemoteSession(credentials, {
        onCredentialsUpdated: ({ accessToken, refreshToken, lanUrl: nextLanUrl, tailscaleUrl: nextTailscaleUrl, namedTunnelUrl: nextNamedTunnelUrl, gistId: nextGistId }) => {
          const storedSession = {
            ...(latestSavedSessionRef.current ?? initialStored),
            ...(nextLanUrl !== undefined ? { lanUrl: nextLanUrl } : {}),
            ...(typeof nextTailscaleUrl === 'string' ? { tailscaleUrl: nextTailscaleUrl } : {}),
            ...(nextNamedTunnelUrl !== undefined ? { namedTunnelUrl: nextNamedTunnelUrl } : {}),
            ...(nextGistId !== undefined ? { gistId: nextGistId } : {}),
          };
          latestSavedSessionRef.current = { ...storedSession, accessToken, refreshToken, savedAt: Date.now() };
          saveRemoteSession({ ...storedSession, accessToken, refreshToken, savedAt: Date.now() });
        },
        onTotpPrompt,
        onSendError,
      });
      pairedSession.current?.clear();
      pairedSession.current = session;
      saveRemoteSession(storedSession);
      setPairedRemoteAuth(session.auth);
      setBootstrapMode(nextMode);
      setPairingOpen(false);
      setActiveRemoteId(null);
      setWorkspaceMode('remote');
    } catch (error) {
      if (revision === pairingRevision.current) setPairingError(errorText(error));
    } finally {
      if (revision === pairingRevision.current) setPairingSubmitting(false);
    }
  };

  const reconnectRemoteHost = useCallback(() => {
    if (remoteBridgeRef.current) {
      void remoteBridgeRef.current.connect().catch(() => undefined);
      return;
    }
    if (!ipc) return;
    const hasSavedSession = latestSavedSessionRef.current !== null
      || bootstrapMode.mode === 'remote'
      || startupSession.current !== null;
    if (!hasSavedSession) return;
    startupSession.current = ipc.invoke('remote-client:session-load', {});
    if (!pairedRemoteAuth && !remoteAuth && !remoteSession) {
      setRemoteRestoreTick((tick) => tick + 1);
    }
  }, [ipc, pairedRemoteAuth, remoteAuth, remoteSession, bootstrapMode.mode]);

  const remoteMode = workspaceMode === 'remote';
  const remoteConnected = remoteConnectionState.status === 'connected';
  const hasPairedRemote = bootstrapMode.mode === 'remote' && Boolean(effectiveRemoteAuth);
  const versionGateBlocked = remoteMode && remoteConnected && versionGateActive && !versionGate.allowed;
  const anyRemoteModalOpen = totpQueue.length > 0 || peerConfirmQueue.length > 0;
  // 페어링이 없는 평소 로컬 화면만 첫 실행 화면(도우미·마법사)을 쓴다. 페어링이 유지되면 끊겨 있어도 `PC` 버튼이 있는 지휘실을 유지한다.
  const standaloneLocal = !remoteMode && !remoteConnected && !hasPairedRemote;
  const activeLocalProject = projects.find((project) => project.id === activeId);
  const activeRemoteProject = remoteMode ? remoteProjects.find((project) => project.id === activeRemoteId) : undefined;
  const remoteBanner = remoteMode ? (
    <RemoteStatusBanner
      state={remoteConnectionState}
      hostLabel={remoteMeta?.deviceName ?? remoteMeta?.hostId}
      paired={hasPairedRemote}
      onReconnect={reconnectRemoteHost}
      onSwitchToLocal={enterLocalMode}
      estopActive={remoteEstop}
      onEstop={remoteIpc && remoteConnected
        ? () => {
          // 원격 PC 전체에 거는 비상 정지라 프로젝트를 가리지 않는다.
          remoteIpc.send('chain:estop', { active: !remoteEstop });
        }
        : undefined}
      estopSlot={!effectiveRemoteAuth ? (
        <button type="button" className="btn" onClick={() => setPairingOpen(true)}>
          원격 호스트 연결
        </button>
      ) : undefined}
    />
  ) : null;

  const firstRunPcPluginProps = ipc
    ? {
        onScanPcPlugins: async () => {
          const res = await ipc.invoke('plugins:scan-pc', {});
          return res.candidates.map((c) => ({
            candidateId: c.candidateId,
            name: c.name,
            description: c.description,
            sourceCli: c.sourceCli,
            entryKind: c.entryKind,
            alreadyImported: c.alreadyImported,
          }));
        },
        onImportPcPlugins: async (candidateIds: readonly string[]) => {
          const res = await ipc.invoke('plugins:import-pc', { candidateIds, scope: 'global' });
          return {
            imported: res.imported.length,
            message: res.ok
              ? `플러그인 ${res.imported.length}개를 AI-Stro 전역 관리 플러그인으로 등록했습니다.`
              : (res.error ?? '플러그인 불러오기에 실패했습니다.'),
          };
        },
      }
    : {};

  useEffect(() => {
    if (!ipc) return;
    setTheme((current) => current === global.settings.theme ? current : global.settings.theme);
  }, [ipc, global.settings.theme]);

  // 레이아웃 효과로 먼저 적용: 자식(터미널)의 일반 효과가 새 테마 CSS 변수를 읽도록.
  useLayoutEffect(() => {
    const root = document.documentElement;
    for (const t of THEME_NAMES) root.classList.toggle(`theme-${t}`, t === theme);
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // 무시
    }
  }, [theme]);

  const loadProjects = useCallback(async () => {
    if (!ipc) return;
    const list = await ipc.invoke('project:list', {});
    const ordered = applyProjectOrder(list.projects, projectOrder.current);
    setProjects(ordered);
    const first = ordered[0];
    if (first) {
      setActiveId(first.id);
      setPhase('studio');
    } else {
      setPhase('helper');
    }
  }, [ipc]);

  // UX-C25: 첫 실행 진단은 비차단으로 실행한다 — project:list로 화면을 먼저 띄우고, 진단 실패 시에도 설정 도우미 진입을 허용한다.
  useEffect(() => {
    if (!ipc) return;
    let alive = true;
    void loadProjects().catch((e: unknown) => {
      if (!alive) return;
      setBootError(errorText(e));
      setPhase('helper');
    });
    void ipc.invoke('setup:diagnose', {})
      .then((r) => {
        if (alive) setDiagnose(r);
      })
      .catch(() => {
        // 진단 실패 시에도 화면 진입 및 설정 도우미 사용을 차단하지 않는다.
      });
    return () => {
      alive = false;
    };
  }, [ipc, loadProjects]);

  // DEC-685: 개편이 끝나면 화면·선택은 그대로 두고 역할 편성만 새로 읽는다(원격은 위 연결 효과가 맡는다).
  useEffect(() => {
    if (!ipc) return;
    return onRestructureCompleted(ipc, () => {
      void ipc.invoke('project:list', {})
        .then((list) => setProjects(applyProjectOrder(list.projects, projectOrder.current)))
        .catch(() => undefined);
    });
  }, [ipc]);

  const handleCancelInstall = useCallback((tool?: SetupToolId) => {
    if (!ipc) return;
    void ipc.invoke('setup:cancel-install', tool ? { tool } : {}).catch(() => undefined);
  }, [ipc]);

  const handleOpenRemotePcConnect = useCallback(() => {
    setPairingError(null);
    setPairingOpen(true);
  }, []);

  const handleOpenHelp = useCallback(() => {
    setPendingSettingsTab('guide');
    setPhase('studio');
    setHelpRequestSeq((n) => n + 1);
  }, []);

  const handleNavigateSettingsFromHelper = useCallback((tab: SettingsTabId) => {
    if (tab === 'remote-pc') {
      handleOpenRemotePcConnect();
      return;
    }
    setPendingSettingsTab(tab);
    setPhase('studio');
  }, [handleOpenRemotePcConnect]);

  const wizardCliProps = useMemo(() => ({
    existingProjectNames: projects.map((p) => p.name),
    ...(ipc ? {
      onInstallCli: async (tool: SetupToolId) => {
        await ipc.invoke('setup:install-cli', { tool });
      },
      onLoginCli: async (tool: 'claude' | 'codex' | 'agy' | 'copilot' | 'grok') => {
        await ipc.invoke('setup:login-cli', { tool });
      },
    } : {}),
  }), [ipc, projects]);

  // UX-C17: 체크리스트 [시작하기] 클릭 시 프로젝트 0개면 바로 프로젝트 마법사로 이동한다.
  const handleEnterFromFirstRunSetup = useCallback(() => {
    if (!ipc) {
      setPhase('studio');
      return;
    }
    void ipc.invoke('project:list', {})
      .then((list) => {
        const ordered = applyProjectOrder(list.projects, projectOrder.current);
        setProjects(ordered);
        const first = ordered[0];
        if (first) {
          setActiveId(first.id);
          setPhase('studio');
        } else {
          setWizardInitialMode('new');
          setPhase('wizard');
        }
      })
      .catch((e: unknown) => {
        setBootError(errorText(e));
        setPhase('error');
      });
  }, [ipc]);

  const onCreated = (p: ProjectSummary, topic = '') => {
    const order = projectOrder.current;
    setProjects((prev) => {
      const remaining = prev.filter((x) => x.id !== p.id);
      return applyProjectOrder(remaining.some((x) => order.includes(x.id)) ? [...remaining, p] : [p, ...remaining], order);
    });
    setWorkspaceMode('local');
    setActiveId(p.id);
    setOverlay('none');
    setPendingSetup({ projectId: p.id, topic });
    setPhase('studio');
    void global.refreshSettings?.();
  };

  const onDiagnosed = useCallback((r: SetupDiagnoseResult) => setDiagnose(r), []);

  // 마법사 2단계 4사 자동 감지(DEC-47): 감지 결과 · 전역 폴백 요금제 · [요금제 다시 감지 ↻](quota:probe force).
  const wizardQuotaProps = {
    quota: global.quota,
    fallbackPlans: global.settings.fallbackPlans,
    planOverrides: global.settings.planOverrides,
    quotaBusy: global.probing,
    onRefreshQuota: async () => {
      if (!(await global.probe(true))) throw new Error('요금제·한도 감지 호출이 실패했습니다.');
    },
  };

  const onProjectUpdated = useCallback((p: ProjectSummary) => setProjects((prev) => prev.map((x) => (x.id === p.id ? p : x))), []);
  const onRemoteProjectUpdated = useCallback((p: ProjectSummary) => setRemoteProjects((prev) => prev.map((x) => (x.id === p.id ? p : x))), []);
  const onRemoteProjectDeleted = useCallback((projectId: string) => {
    setRemoteProjects((prev) => prev.filter((x) => x.id !== projectId));
    setActiveRemoteId((current) => (current === projectId ? null : current));
  }, []);

  const titleBarProjectName = remoteMode
    ? (activeRemoteProject?.name ?? '원격 PC')
    : (activeLocalProject?.name ?? '새 프로젝트');
  const lang = resolveAppLanguage(global.settings.language);
  const onSelectProject = (id: string) => {
    setActiveId(id);
    global.refreshBgStatus();
  };

  const onProjectDeleted = useCallback(
    (projectId: string) => {
      const rest = applyProjectOrder(projects.filter((p) => p.id !== projectId), projectOrder.current);
      setProjects(rest);
      if (pendingSetup?.projectId === projectId) setPendingSetup(null);
      if (activeId === projectId) {
        const next = rest[0]?.id ?? null;
        setActiveId(next);
        if (next === null) setPhase('helper');
      }
    },
    [projects, activeId, pendingSetup],
  );

  // 로컬·원격 순서를 한 목록에 함께 저장한다. 한쪽을 옮겨도 다른 쪽 순서는 남는다.
  const saveOrder = (orderedIds: readonly string[]) => {
    projectOrder.current = [...orderedIds, ...projectOrder.current.filter((id) => !orderedIds.includes(id))];
    saveProjectOrder(projectOrder.current);
  };
  const handleReorderProjects = (orderedIds: readonly string[]) => {
    saveOrder(orderedIds);
    setProjects((current) => applyProjectOrder(current, orderedIds));
  };
  const handleReorderRemoteProjects = (orderedIds: readonly string[]) => {
    saveOrder(orderedIds);
    setRemoteProjects((current) => applyProjectOrder(current, orderedIds));
  };
  if (pairingOpen && !effectiveRemoteAuth) {
    return (
      <RemoteConnectModal
        initialDeviceName={remoteMeta?.deviceName}
        submitting={pairingSubmitting}
        errorMessage={pairingError}
        onSubmit={submitRemotePairing}
        onSwitchToLocal={() => {
          // 진행 중인 페어링 결과는 버린다. 저장된 세션은 지우지 않는다.
          pairingRevision.current++;
          setPairingSubmitting(false);
          setPairingError(null);
          enterLocalMode();
        }}
      />
    );
  }

  if (phase === 'boot' && !remoteMode) {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} onOpenHelp={handleOpenHelp} />
        <div className="app-content"><div className="fullscreen">
          <div className="empty">환경 진단 중…</div>
        </div></div>
      </div>
    );
  }

  if (phase === 'error' && standaloneLocal) {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} onOpenHelp={handleOpenHelp} />
        <div className="app-content"><div className="fullscreen">
          <div className="panel">
            <div className="panel-body">
              <div className="alert alert-err" role="alert">
                <span className="alert-badge">오류</span>
                <span>앱 초기화에 실패했습니다: {bootError}</span>
              </div>
              <div className="row">
                <button type="button" className="btn btn-accent" onClick={() => setPhase('helper')}>
                  설정 도우미 열기
                </button>
                <button type="button" className="btn" onClick={() => window.location.reload()}>
                  다시 시도
                </button>
              </div>
            </div>
          </div>
        </div></div>
      </div>
    );
  }

  if (phase === 'helper' && standaloneLocal) {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} onOpenHelp={handleOpenHelp} />
        <div className="app-content">
          <Suspense fallback={APP_LAZY_FALLBACK}>
            <ClientSetupHelperView
              initialDiagnose={diagnose}
              onDiagnosed={onDiagnosed}
              isFirstRun
              onOpenProjectWizard={(mode) => {
                setWizardInitialMode(mode === 'import' ? 'import' : 'new');
                setPhase('wizard');
              }}
              onOpenLegacySetup={() => setPhase('setup')}
              onOpenRemotePcConnect={handleOpenRemotePcConnect}
              onCancelInstall={handleCancelInstall}
              onNavigateSettingsTab={handleNavigateSettingsFromHelper}
            />
          </Suspense>
        </div>
      </div>
    );
  }

  if (phase === 'setup' && standaloneLocal) {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} onOpenHelp={handleOpenHelp} />
        <div className="app-content">
          <Suspense fallback={APP_LAZY_FALLBACK}>
            <FirstRunSetup
              initial={diagnose}
              onDiagnosed={onDiagnosed}
              onEnter={handleEnterFromFirstRunSetup}
              onCancel={projects.length === 0 ? () => setPhase('helper') : undefined}
              onOpenRemotePcConnect={handleOpenRemotePcConnect}
              onCancelInstall={handleCancelInstall}
              {...firstRunPcPluginProps}
            />
          </Suspense>
        </div>
      </div>
    );
  }

  if ((phase === 'wizard' || (activeId === null && phase !== 'studio')) && standaloneLocal) {
    return (
      <div className="app-shell">
        <TitleBar projectName={titleBarProjectName} lang={lang} onOpenHelp={handleOpenHelp} />
        <div className="app-content">
          <Suspense fallback={APP_LAZY_FALLBACK}>
            <ProjectWizard
              {...wizardQuotaProps}
              {...wizardCliProps}
              initialMode={wizardInitialMode}
              defaultProjectsDir={global.settings.defaultProjectsDir}
              onCancel={projects.length > 0 && activeId !== null ? () => setPhase('studio') : () => setPhase('helper')}
              cancelLabel={projects.length === 0 ? '← 도우미로 돌아가기' : '닫기'}
              onCreated={onCreated}
            />
          </Suspense>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="app-shell" inert={anyRemoteModalOpen}>
        <TitleBar
          projectName={titleBarProjectName}
          lang={lang}
          bgStatusMap={remoteMode ? remoteBgStatusMap : global.bgStatusMap}
          projects={remoteMode ? remoteProjects : projects}
          activeId={remoteMode ? activeRemoteId : activeId}
          onSelectProject={remoteMode ? setActiveRemoteId : onSelectProject}
          onOpenHelp={handleOpenHelp}
        />
        {remoteBanner}
        {remoteSendError !== null && (
          <div className="alert alert-err v250-remote-send-error" role="alert">
            <span className="alert-badge">전송 실패</span>
            <span>원격 PC로 보내지 못했습니다. 권한과 OTP 코드를 확인해 주세요. ({remoteSendError})</span>
            <button type="button" className="btn btn-sm" onClick={() => setRemoteSendError(null)}>닫기</button>
          </div>
        )}
        <div className="app-content">
          {versionGateBlocked ? (
            <PcVersionGateScreen
              gate={versionGate}
              localVersion={localAppVersion}
              hostVersion={hostVersion}
              checking={versionChecking}
              checkError={versionCheckError}
              updateBusy={windowsUpdateBusy}
              updateMessage={windowsUpdateMessage}
              updateError={windowsUpdateError}
              onInstallUpdate={() => void installWindowsUpdateFromHost()}
              onRecheck={() => void recheckRemoteHostVersion()}
              onSwitchToLocal={enterLocalMode}
            />
          ) : (
          <Suspense fallback={APP_LAZY_FALLBACK}>
          <Studio
            projects={projects}
            activeId={activeId}
            theme={theme}
            diagnose={diagnose}
            global={global}
            onProjectUpdated={onProjectUpdated}
            onProjectDeleted={onProjectDeleted}
            onTheme={setTheme}
            onSelectProject={onSelectProject}
            onReorderProjects={handleReorderProjects}
            workspaceMode={workspaceMode}
            onToggleWorkspaceMode={remoteMode ? enterLocalMode : enterRemoteMode}
            remoteProjects={remoteProjects}
            activeRemoteProject={activeRemoteProject}
            onReorderRemoteProjects={handleReorderRemoteProjects}
            onRemoteBgStatus={setRemoteBgStatusMap}
            onSelectRemoteProject={setActiveRemoteId}
            remoteIpc={remoteIpc}
            onRemoteProjectUpdated={onRemoteProjectUpdated}
            onRemoteProjectDeleted={onRemoteProjectDeleted}
            remoteConnectionState={remoteConnectionState}
            remoteHostLabel={remoteMeta?.deviceName ?? remoteMeta?.hostId ?? null}
            remotePairingSubmitting={pairingSubmitting}
            remotePairingError={pairingError}
            onSubmitRemotePairing={submitRemotePairing}
            onSwitchToLocal={switchToLocal}
            remotePaired={hasPairedRemote}
            onReconnectRemote={reconnectRemoteHost}
            onCreateProject={() => {
              setWizardInitialMode('new');
              setOverlay('wizard');
            }}
            onOpenSetup={() => setOverlay('setup')}
            onDiagnosed={onDiagnosed}
            onOpenProjectWizard={(mode) => {
              setWizardInitialMode(mode === 'import' ? 'import' : 'new');
              setOverlay('wizard');
            }}
            inert={overlay !== 'none' || anyRemoteModalOpen}
            pendingSetup={pendingSetup}
            onFinishPendingSetup={() => setPendingSetup(null)}
            remoteResyncSeq={remoteResyncSeq}
            initialSettingsTab={pendingSettingsTab}
            onConsumeInitialSettingsTab={() => setPendingSettingsTab(null)}
            helpRequestSeq={helpRequestSeq}
            onCancelInstall={handleCancelInstall}
            onOpenRemotePcConnect={handleOpenRemotePcConnect}
          />
          </Suspense>
          )}
        </div>
      </div>
      <Suspense fallback={null}>
        {overlay === 'wizard' && (
          <ProjectWizard
            {...wizardQuotaProps}
            {...wizardCliProps}
            initialMode={wizardInitialMode}
            defaultProjectsDir={global.settings.defaultProjectsDir}
            onCancel={() => setOverlay('none')}
            onCreated={onCreated}
          />
        )}
        {overlay === 'setup' && <FirstRunSetup initial={diagnose} onDiagnosed={onDiagnosed} onEnter={() => setOverlay('none')} onCancel={() => setOverlay('none')} onOpenRemotePcConnect={handleOpenRemotePcConnect} onCancelInstall={handleCancelInstall} {...firstRunPcPluginProps} />}
      </Suspense>
      {totpQueue[0] && <RemoteTotpModal key={totpQueue[0].id} reason={totpQueue[0].reason} onDone={answerTotp} />}
      {peerConfirmQueue[0] && (
        <PeerActionConfirmModal
          key={peerConfirmQueue[0].request.requestId}
          request={peerConfirmQueue[0].request}
          hostLabel={remoteMeta?.deviceName ?? remoteMeta?.hostId ?? null}
          busy={peerConfirmBusy}
          onApprove={() => void handlePeerActionDecision(true)}
          onReject={() => void handlePeerActionDecision(false)}
        />
      )}
    </>
  );
}
