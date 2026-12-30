/**
 * 앱 전역 설정(DEC-44 · TASK-258 DEC-443 Q-285:1 · TASK-298): 좌측 세로 목차 2단 레이아웃 + 8개 카테고리.
 * ① AI 요금제·API ② 배정·권한대행 ③ 보안·승인·조작 ④ 원격 승인·자리비움
 * ⑤ 화면·오피스·알림 ⑥ 시스템·CLI·업데이트 ⑦ 활동 기록 ⑧ 사용 가이드.
 * 저장은 settings:global-update(부분 변경)·chain:policy-update만 쓴다. 계정 정보(이메일·계정 ID)는 다루지 않는다.
 */

import { lazy, startTransition, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { copyTextToClipboard } from '../../logic/clipboard';
import type { ChatPermissionMode, CustomPermissionProfile } from '../../../../contracts/protocol-engine';
import type { ComputerUseSkydivePolicy, ComputerUseStatePayload, DesignLexiconPackId, DeveloperModeSettings, GlobalAppSettings, HeadFailoverSettings, ManagedPluginDto, McpConnectionTestResult, McpToolboxViewPayload, OfficeSeasonMode, OfficeTimeMode, PersonalPlansConfig, QuotaWindowPayload, RemoteHostStatusPayload, SetupDiagnoseResult, SetupToolId } from '../../../../contracts/ipc-channels';
import { DesignLexiconPackPicker } from '../design-lexicon/DesignLexiconPackPicker';
import { DESIGN_LEXICON_PACK_META } from '../../logic/design-lexicon/pack-registry';
import { CustomPermissionModal } from '../common/CustomPermissionModal';
import { PermissionModeDropdown } from '../common/PermissionModeDropdown';
import { buildPresetCustomProfile } from '../../logic/custom-permission-ui';
import { SkydiveModeControl } from '../computer-use/SkydiveModeControl';
import { DeveloperModePanel } from '../dev-mode';
import { DRIVE_BACKUP_DEFAULTS, DriveBackupPanel } from '../settings/DriveBackupPanel';
import { LocalAiPanel } from '../settings/LocalAiPanel';
import { PluginManagerPanel, type DiscoveredPcPluginItem, type ManagedPluginItem } from '../settings/PluginManagerPanel';
import { RemoteHostPanel, type ActivePairingSession, type PairedRemoteDevice, type RemoteHostConfig, type RemoteHostSecretInput, type RemoteHostStatus, type RemoteTunnelMode } from '../settings/RemoteHostPanel';
import { PcToPcConnectPanel } from '../remote/PcToPcConnectPanel';
import type { RemotePairingSubmitPayload } from '../remote/RemoteConnectModal';
import type { RemoteConnectionState } from '../../remote/remote-bridge';
import { AndroidDevToolsCard } from '../settings/AndroidDevToolsCard';
import { CLI_LABEL, formatClock, formatTime, getRemoteTotp, useIpc, useIsRemoteIpc } from '../../data/bridge';
import type { GlobalData } from '../../data/useGlobal';
import type { ProjectPermissionModeOptions, SkydiveDecision } from '../../data/useStudio';
import { HANDOVER_TURNS_RANGE, TAKEOVER_MODE_OPTIONS, clampHandoverTurns, moveCandidatePriority, resolveFailoverSettings } from '../../logic/failover';
import { DEFAULT_BODY_PRIORITY } from '../../logic/failover';
import { resolveAwayMode } from '../../logic/away';
import { pctClass } from '../../logic/gauge';
import { TIME_MODE_OPTIONS, conditionTier } from '../../logic/office';
import { resolveAppLanguage, t, type UiStringKey } from '../../logic/i18n';
import { seasonOptions } from '../../logic/office-season';
import type { PolicySummary } from '../../logic/policy';
import { deepseekLine, effectivePlan, overrideOf, planLabel,quotaStatus, quotaWindows, resetDate, windowName, withOverride } from '../../logic/quota';
import { QUOTA_DISPLAY_MODE_OPTIONS, useProjectQuotaDisplayMode } from '../../logic/quota-display-pref';
import { API_TOKEN_CLIS, API_TOKEN_MODE_LABEL, APP_VERSION, COMPUTER_USE_CLIS, GLOBAL_SETTINGS_TABS, PERMISSION_MODE_OPTIONS, PROJECT_SETTINGS_TABS, SESSION_PERMISSION_MODE_OPTIONS, TERMINAL_FONT_RANGE, clampFontSize, defaultSettingsTab, isAllowedReleaseUrl, isTabAllowedInScope, normalizeThresholds, permissionModeLabel, resolveApiTokenModes, resolveClaudeCodeMode, resolveComputerUse, resolveExperimentalDesignLexicon, resolveExperimentalDesignLexiconPacks, skydivePendingReasonText, resolvePermissionMode, resolveSafetyClassifierEnabled, type ComputerUseCliId, type SettingsScope, type SettingsTabDef, type SettingsTabId } from '../../logic/settings';
import type { ApiTokenCliId, ApiTokenMode, DeviceTrustTier } from '../../../../contracts/ipc-channels';
import { formatTotpEnrollmentKey } from '../../logic/remote-approval';
import { buildQrSvgSafe } from '../../logic/qr-svg';
import type { ThemeName } from '../../logic/tokens';
import { AI_KEYS, PLAN_CATALOG, aiToCli, type AiKey } from '../../logic/wizard';
import { UpdateSettingsCard, type AppUpdateViewState } from '../shell/UpdateBanner';
import { MCP_PRESET_SEEDS, McpToolboxPanel, type McpDeptOption, type McpToolServer } from '../settings/McpToolboxPanel';
import { ActivityView } from './ActivityView';
import { ClientSetupHelperView } from '../setup/ClientSetupHelperView';
import {
  resolveEffectiveTheme,
  type CustomThemeEnabledTiers,
  type PermissionModeLike,
} from '../../logic/custom-theme';
import {
  applyCustomThemePack,
  openThemeStudioModal,
  resetAllCustomThemesNow,
  setCustomThemeEnabled,
  undoCustomThemeChange,
  useCustomThemeStore,
} from '../custom-theme/useCustomThemeRuntime';

const GuideView = lazy(() => import('./GuideView').then(({ GuideView }) => ({ default: GuideView })));

/** TASK-287 · TASK-396: IPC 미연결(데모·SSR) 환경에서 쓰는 MCP 도구함 기본 시드(공식 9종, 전원 기본 OFF). */
function fallbackMcpServers(): McpToolServer[] {
  return MCP_PRESET_SEEDS.map((seed) => ({
    id: seed.id,
    name: seed.name,
    description: seed.description,
    preset: true,
    enabled: false,
    envVar: seed.envVar,
    externalWrite: seed.externalWrite,
    local: seed.local,
    free: seed.free,
    useCases: seed.useCases,
    providedTools: seed.providedTools,
    envSetupHint: seed.envSetupHint,
    boundRoleKeys: [],
  }));
}

/** TASK-287 · TASK-396: 메인 `mcp-toolbox:state` 페이로드(비밀 0바이트·envPresent boolean)를 패널 표시 형태로 변환한다. */
export function mcpServersFromView(state: McpToolboxViewPayload, projectId: string): { servers: McpToolServer[]; bindings: Readonly<Record<string, readonly string[]>> } {
  const bindings = state?.roleBindings?.[projectId] ?? {};
  const rawServers = Array.isArray(state?.servers) ? state.servers : [];
  const servers: McpToolServer[] = rawServers.map((server) => {
    const boundRoleKeys = Object.entries(bindings)
      .filter(([, ids]) => Array.isArray(ids) && ids.includes(server.id))
      .map(([roleKey]) => roleKey);
    const firstEnv = server.requiredEnv?.[0];
    return {
      id: server.id,
      name: server.title,
      description: server.description,
      preset: server.preset,
      enabled: server.enabled === true,
      envVar: firstEnv,
      envDetected: firstEnv === undefined ? undefined : server.envPresent?.[firstEnv] === true,
      externalWrite: server.hasWriteTools,
      boundRoleKeys,
      command: server.command,
      args: server.args,
      local: server.local,
      free: server.free,
      useCases: server.useCases,
      providedTools: server.providedTools,
      envSetupHint: server.envSetupHint,
    };
  });
  return { servers, bindings };
}

/** TASK-269: 메인 상태가 아직 없을 때(단독·로딩) 현재 버전 기반 idle 기본 상태. */
function idleUpdateState(): AppUpdateViewState {
  return {
    status: 'idle',
    reason: null,
    message: '',
    currentVersion: APP_VERSION || '',
    latestVersion: null,
    releaseUrl: null,
    releaseNotes: null,
    progressPct: 0,
    transferredBytes: 0,
    totalBytes: 0,
    checksumProvided: false,
    checksumVerified: false,
    checkedAt: null,
  };
}

interface Props {
  readonly policy: PolicySummary | null;
  readonly diagnose: SetupDiagnoseResult | null;
  readonly theme: ThemeName;
  readonly global: GlobalData;
  readonly projectId: string;
  /** TASK-461(DEC-545 · Q-359): 'global'(좌하단 톱니바퀴 · 전역 7탭만) vs 'project'(프로젝트 사이드바 · 프로젝트 6탭 + 전역 7탭). */
  readonly scope?: SettingsScope;
  readonly projectName?: string;
  readonly projectPath?: string;
  readonly projectPermissionMode?: ChatPermissionMode | null;
  readonly projectCustomPermissionProfile?: CustomPermissionProfile | null;
  readonly projectAllowHighCostAutoDispatch?: boolean;
  readonly onSelectProjectPermissionMode?: (mode: ChatPermissionMode) => void;
  readonly onSaveProjectPermission?: (mode: ChatPermissionMode, options?: ProjectPermissionModeOptions) => void;
  readonly onRequestEditCustomPermission?: () => void;
  readonly onRequestProjectFullAccess?: () => void;
  readonly onCancelInstall?: (tool?: SetupToolId) => void;
  readonly onOpenRemotePcConnect?: () => void;
  readonly onTheme: (t: ThemeName) => void;
  readonly onPolicy: (patch: { readonly dryRun?: boolean; readonly a2OptIn?: boolean }) => void;
  readonly onOpenSetup: () => void;
  readonly onDiagnosed?: (r: SetupDiagnoseResult) => void;
  readonly onOpenProjectWizard?: (mode: 'create' | 'import') => void;
  /** 테스트·딥링크용 초기 목차(기본값: global='quota', project='project-general'). */
  readonly initialTab?: SettingsTabId;
  /** TASK-680: 지금 보고 있는 설정 탭을 지휘실에 알린다. */
  readonly onActiveTabChange?: (tab: SettingsTabId) => void;
  /** TASK-287: MCP 도구함 부서 바인딩 후보(Studio가 활성 프로젝트 역할에서 전달). 생략 시 바인딩 목록 없음. */
  readonly departments?: readonly McpDeptOption[];
  /** TASK-356(DEC-502): 미연결 MCP 카드의 `[조직 개편으로 도입하기]` 클릭 시 Head 채팅으로 논의 프롬프트를 전달한다. */
  readonly onRequestMcpOrgIntro?: (server: McpToolServer) => void;
  /** TASK-503: 플러그인 `[Head에게 설치 요청]` 클릭 시 Head 채팅으로 설치 요청 프롬프트를 전달한다. */
  readonly onRequestPluginHeadInstall?: (prompt: string) => void;
  /** TASK-544(DEC-581): Computer Use 실시간 상태와 Skydive 컨펌(사용자 클릭 전용). 생략하면 대기 상태로 표시한다. */
  readonly computerUseState?: ComputerUseStatePayload;
  readonly skydiveBusy?: boolean;
  readonly onSkydiveConfirm?: (decision: SkydiveDecision) => void;
  /** TASK-676(DEC-653): 다른 PC 연결(PC ↔ PC) 독립 탭 상태·콜백. */
  readonly remoteConnectionState?: RemoteConnectionState;
  readonly remoteHostLabel?: string | null;
  readonly remoteProjectCount?: number;
  readonly remotePairingSubmitting?: boolean;
  readonly remotePairingError?: string | null;
  readonly onSubmitRemotePairing?: (payload: RemotePairingSubmitPayload) => void | Promise<void>;
  readonly onSwitchToLocal?: () => void;
  /** TASK-729: 명시적 해제 전까지 페어링이 남아 있으면 true. */
  readonly remotePaired?: boolean;
  readonly onReconnectRemote?: () => void | Promise<void>;
}

const TOOL_NAME: Readonly<Record<string, string>> = { git: 'Git', node: 'Node.js', claude: 'Claude Code', codex: 'Codex', agy: 'Gemini (agy)', copilot: 'GitHub Copilot CLI' };

/** TASK-322(DEC-312 2단계): Computer Use 5-AI 토글 라벨·설명. 기본 전원 꺼짐이며 다음 세션 시작부터 적용된다. */
const COMPUTER_USE_LABEL: Readonly<Record<ComputerUseCliId, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok',
  agy: 'Gemini(agy)',
  copilot: 'Copilot',
};
const COMPUTER_USE_DESC: Readonly<Record<ComputerUseCliId, string>> = {
  claude: '--chrome 브라우저 + AI-Stro 내장 로컬 Windows 데스크톱 MCP(스크린샷·창 조회·클릭·입력·스크롤).',
  codex: '공식 Windows 네이티브 computer_use 기능(-c features.computer_use=true). 주의: 앱 창 한정 제한 없이 전체 화면을 제어할 수 있으므로 꼭 필요할 때만 켜세요.',
  grok: 'Grok ACP 세션에 AI-Stro 앱 창 한정 데스크톱 MCP 서버를 연결합니다.',
  agy: 'Gemini(agy) ACP 세션에 AI-Stro 앱 창 한정 데스크톱 MCP 서버를 연결합니다.',
  copilot: 'Copilot ACP 세션에 AI-Stro 앱 창 한정 데스크톱 MCP 서버를 연결합니다.',
};

function WindowGauge({ label, w, settings }: { readonly label: string; readonly w: QuotaWindowPayload | null; readonly settings: GlobalAppSettings }) {
  if (!w || typeof w.remainingPct !== 'number' || !Number.isFinite(w.remainingPct)) {
    return <span className="small muted">한도 정보 없음</span>;
  }
  const tier = conditionTier(w.remainingPct, { tiredMaxPct: settings.quotaTiredMaxPct, overheatedMaxPct: settings.quotaOverheatedMaxPct });
  return (
    <div className="quota-cell">
      <span className="small">
        {label} 남음 {Math.round(w.remainingPct)}%{w.resetsAt ? ` · ${w.windowLabel === 'monthly' ? `${resetDate(w.resetsAt)} 초기화` : formatClock(w.resetsAt)}` : ''}
      </span>
      <div className={`gauge tone-${tier}`} role="img" aria-label={`${label} 남은 한도 ${Math.round(w.remainingPct)}%`}>
        <span className={pctClass(w.remainingPct)} />
      </div>
    </div>
  );
}

export function RemoteTotpSettings({ initialPending = null }: {
  /** 테스트·SSR용 초기 발급 상태(실제 화면은 begin 응답으로 채운다). */
  readonly initialPending?: { readonly key: string; readonly uri: string } | null;
}) {
  const id = useId();
  const [status, setStatus] = useState({ enrolled: false, encryptionAvailable: false });
  const [pending, setPending] = useState<{ readonly key: string; readonly uri: string } | null>(initialPending);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let ignore = false;
    const api = getRemoteTotp();
    void api?.status().then((next) => { if (!ignore) setStatus(next); }).catch(() => {
      if (!ignore) setMessage('OTP 등록 상태를 읽지 못했습니다.');
    });
    return () => { ignore = true; };
  }, []);

  useEffect(() => {
    if (!pending) return;
    const timeout = setTimeout(() => {
      setPending(null);
      setCode('');
      setMessage('등록 시간이 지났습니다. 새 키를 발급하세요.');
    }, 5 * 60_000);
    return () => clearTimeout(timeout);
  }, [pending]);

  const run = async (action: 'begin' | 'confirm' | 'reset') => {
    const api = getRemoteTotp();
    if (!api || busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (action === 'begin') {
        setPending(null);
        setCode('');
        const result = await api.begin();
        if (result.ok && result.secretBase32 && result.otpAuthUri) {
          setPending({ key: result.secretBase32, uri: result.otpAuthUri });
        } else {
          setMessage(result.error ?? '등록 키를 만들지 못했습니다.');
        }
      } else if (action === 'confirm') {
        const result = await api.confirm(code);
        setCode('');
        if (!result.ok) {
          setMessage(result.error ?? 'OTP 등록에 실패했습니다.');
          return;
        }
        setPending(null);
        setStatus(await api.status());
        setMessage('Google OTP를 등록했습니다.');
      } else {
        const result = await api.reset();
        if (!result.ok) {
          setMessage('OTP 초기화에 실패했습니다.');
          return;
        }
        setPending(null);
        setCode('');
        setStatus(await api.status());
        setMessage('Google OTP 등록을 초기화했습니다.');
      }
    } catch {
      setMessage('OTP 요청을 처리하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  // TASK-167(DEC-249): 100% 오프라인 QR 코드(otpauth:// URI) — 외부 패키지·네트워크 없이 생성.
  const qr = pending ? buildQrSvgSafe(pending.uri) : null;

  const copy = async () => {
    if (!pending) return;
    const copied = await copyTextToClipboard(pending.key);
    setMessage(copied
      ? '등록 키를 복사했습니다.'
      : '복사할 수 없습니다. 화면의 키를 직접 입력하세요.');
  };

  return (
    <div className="remote-approval-otp">
      {status.enrolled ? (
        <div className="ins-row">
          <span>Google OTP 등록됨</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run('reset')}>초기화</button>
        </div>
      ) : (
        <div className="ins-row">
          <span className="small muted">{status.encryptionAvailable ? '원격 접속에 사용할 Google OTP를 등록할 수 있습니다.' : '이 장치에서 OTP 암호화 저장을 사용할 수 없습니다.'}</span>
          <button type="button" className="btn btn-sm" disabled={busy || !status.encryptionAvailable} onClick={() => void run('begin')}>
            {pending ? '새 등록 키 발급' : 'Google OTP 등록'}
          </button>
        </div>
      )}
      {pending && (
        <div className="remote-approval-otp">
          {qr !== null && (
            <div className="otp-qr-box">
              <svg
                className="otp-qr-svg"
                role="img"
                aria-label="Google OTP 등록 QR 코드"
                viewBox={qr.viewBox}
                shapeRendering="crispEdges"
              >
                <rect className="otp-qr-bg" x={0} y={0} width={qr.modules + 8} height={qr.modules + 8} />
                <path className="otp-qr-fg" d={qr.path} />
              </svg>
            </div>
          )}
          <p className="small muted">Google OTP 앱에서 <strong>+</strong> → <strong>QR 코드 스캔</strong>으로 아래 QR 코드를 스캔하세요. (키 유효 5분 · 인증 후 1시간 동안 재입력 없이 유효)</p>
          <div className="ins-row">
            <code>{formatTotpEnrollmentKey(pending.key)}</code>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void copy()}>복사</button>
          </div>
          <code className="remote-approval-otp-uri" data-uri={pending.uri}>{pending.uri}</code>
          <div className="ins-row">
            <label htmlFor={`${id}-code`}>Google OTP 6자리 숫자</label>
            <input id={`${id}-code`} className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              disabled={busy} value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ''))} />
            <button type="button" className="btn btn-sm" disabled={busy || code.length !== 6} onClick={() => void run('confirm')}>등록 완료</button>
          </div>
        </div>
      )}
      {message && <p className="small" role="status">{message}</p>}
    </div>
  );
}

export function SettingsView({
  policy,
  diagnose,
  theme,
  global,
  projectId,
  scope = 'global',
  projectName,
  projectPath,
  projectPermissionMode,
  projectCustomPermissionProfile = null,
  projectAllowHighCostAutoDispatch,
  onSelectProjectPermissionMode,
  onSaveProjectPermission,
  onRequestEditCustomPermission,
  onRequestProjectFullAccess,
  onCancelInstall,
  onOpenRemotePcConnect,
  onTheme,
  onPolicy,
  onOpenSetup,
  onDiagnosed,
  onOpenProjectWizard,
  initialTab,
  onActiveTabChange,
  departments = [],
  onRequestMcpOrgIntro,
  onRequestPluginHeadInstall,
  computerUseState,
  skydiveBusy = false,
  onSkydiveConfirm,
  remoteConnectionState,
  remoteHostLabel,
  remoteProjectCount,
  remotePairingSubmitting,
  remotePairingError,
  onSubmitRemotePairing,
  onSwitchToLocal,
  remotePaired = false,
  onReconnectRemote,
}: Props) {
  const id = useId();
  const ipc = useIpc();
  // TASK-679: 원격 화면에서는 메인 PC 전용 탭·카드를 안내 문구로 바꾸고 로컬 전용 채널을 부르지 않는다.
  const isRemote = useIsRemoteIpc();
  const { settings, quota } = global;
  // DEC-570: 프로젝트가 열려 있으면(projectId 존재) 진입 경로(scope)와 무관하게 통합 2그룹 설정 화면을 표시한다.
  const hasProject = typeof projectId === 'string' && projectId.trim().length > 0;
  const effectiveScope: SettingsScope = hasProject ? 'project' : scope;
  const resolvedInitialTab = initialTab && isTabAllowedInScope(initialTab, effectiveScope) ? initialTab : defaultSettingsTab(effectiveScope);
  const [tab, setTab] = useState<SettingsTabId>(resolvedInitialTab);
  const selectTab = (nextTab: SettingsTabId) => startTransition(() => setTab(nextTab));
  const [localCustomPermModalOpen, setLocalCustomPermModalOpen] = useState(false);
  const navTabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});
  useEffect(() => {
    if (initialTab && isTabAllowedInScope(initialTab, effectiveScope)) {
      setTab(initialTab);
    }
  }, [initialTab, effectiveScope]);
  useEffect(() => {
    onActiveTabChange?.(tab);
  }, [tab, onActiveTabChange]);
  const resetDeveloperModeValue = useRef<DeveloperModeSettings | null>(null);
  const [message, setMessage] = useState<{ readonly tone: 'ok' | 'err'; readonly text: string } | null>(null);
  const [tired, setTired] = useState(String(settings.quotaTiredMaxPct));
  const [overheated, setOverheated] = useState(String(settings.quotaOverheatedMaxPct));
  const [fontSize, setFontSize] = useState(String(settings.terminalFontSize));
  const [projectsDir, setProjectsDir] = useState(settings.defaultProjectsDir);
  const failover = resolveFailoverSettings(settings.headFailover);
  const bodyPriority = failover.bodyPriority ?? DEFAULT_BODY_PRIORITY;
  const away = resolveAwayMode(settings.awayMode);
  const [handoverTurns, setHandoverTurns] = useState(String(failover.handoverRecentTurns));
  const [quotaPollInterval, setQuotaPollInterval] = useState(String(settings.quotaPollIntervalSec ?? 180));
  const defaultPermission = resolvePermissionMode(settings.defaultPermissionMode, null, null).mode;
  // TASK-276(C-02 3.2.0 · DEC-463 · Q-290:2): 2단계 AI 안전 분류기 토글 — 생략 시 기본 ON.
  const safetyClassifierEnabled = resolveSafetyClassifierEnabled(settings.safetyClassifierEnabled);
  // TASK-182(DEC-261 · Q-145:1): API 토큰 사용 3단계 안전 모드(구독 3종: Claude · Codex · Grok). 키 값은 다루지 않는다(감지 여부 boolean만).
  const apiTokenModes = resolveApiTokenModes(settings.apiTokenModes);
  const saveApiTokenMode = (cli: ApiTokenCliId, mode: ApiTokenMode) => {
    void save({ apiTokenModes: { ...apiTokenModes, [cli]: mode } }, 'API 토큰 사용 설정을 저장했습니다.');
  };
  // TASK-186(DEC-264 · Q-147:2): Computer Use(화면·마우스·키보드 제어) 고위험 토글 — 기본 꺼짐, 다음 세션 시작부터 적용.
  const computerUse = resolveComputerUse(settings.computerUse);
  const saveComputerUse = (cli: ComputerUseCliId, checked: boolean) => {
    void save({ computerUse: { ...computerUse, [cli]: checked } }, `${COMPUTER_USE_LABEL[cli]} Computer Use를 ${checked ? '켰습니다' : '껐습니다'}. 다음 세션 시작부터 적용됩니다.`);
  };
  const skydive = computerUseState?.skydive;
  const saveSkydivePolicy = (skydivePolicy: ComputerUseSkydivePolicy) => {
    void save({ computerUse: { ...computerUse, skydivePolicy } }, '화면 확인 방식을 저장했습니다. 다음 화면 제어부터 적용됩니다.');
  };
  // TASK-287(C-02 3.3.0 · DEC-457): Claude Code 실험 Code Mode — 기본 OFF, Claude에만 적용(DeepSeek 등 타 AI에는 미적용).
  const claudeCodeMode = resolveClaudeCodeMode(settings);
  const saveClaudeCodeMode = (checked: boolean) => {
    void save({ claudeCodeMode: checked }, `Claude Code Mode를 ${checked ? '켰습니다' : '껐습니다'}. ${checked ? '다음 Claude 세션 시작부터 적용됩니다.' : 'Claude 도구 호출 토큰 절감 실험이 꺼집니다.'}`);
  };
  // TASK-661(DEC-646): 드라이브 백업은 실험실 기능(기본 OFF). 토글은 저장된 모드·폴더 설정을 두고 enabled만 바꾼다.
  const driveBackupEnabled = settings.driveBackup?.enabled === true;
  const saveDriveBackupEnabled = (enabled: boolean) => {
    void save(
      { driveBackup: { ...(settings.driveBackup ?? DRIVE_BACKUP_DEFAULTS), enabled } },
      `대용량 파일 드라이브 백업을 ${enabled ? '켰습니다' : '껐습니다'}.`,
    );
  };
  // C-02 3.21.0: 실험실 디자인·전문 용어 실시간 도우미(기본 OFF · 9팩 모듈형)
  const designLexiconEnabled = resolveExperimentalDesignLexicon(settings);
  const designLexiconPacks = resolveExperimentalDesignLexiconPacks(settings);
  const saveDesignLexiconEnabled = (checked: boolean) => {
    void save(
      { experimentalDesignLexicon: checked },
      `디자인·전문 용어 실시간 도우미를 ${checked ? '켰습니다' : '껐습니다'}.`,
    );
  };
  const saveDesignLexiconPacks = (nextPacks: readonly DesignLexiconPackId[]) => {
    void save(
      { experimentalDesignLexiconPacks: nextPacks },
      `용어 도우미 활성 분야를 ${nextPacks.length}개 팩으로 저장했습니다.`,
    );
  };
  // TASK-287(REQ-1 · DEC-424 · DEC-457): 부서별 외부 MCP 도구함 — mcp-toolbox:* 5채널 실연결(비밀 0바이트·기본 전원 OFF).
  const [mcpServers, setMcpServers] = useState<readonly McpToolServer[]>(() => fallbackMcpServers());
  const [mcpBindings, setMcpBindings] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const applyMcpPayload = (payload: McpToolboxViewPayload) => {
    const converted = mcpServersFromView(payload, projectId);
    setMcpServers(converted.servers);
    setMcpBindings(converted.bindings);
  };
  useEffect(() => {
    if (ipc === null) {
      setMcpServers(fallbackMcpServers());
      setMcpBindings({});
      return;
    }
    let alive = true;
    void ipc
      .invoke('mcp-toolbox:state', { projectId })
      .then((r) => {
        if (alive) applyMcpPayload(r.state);
      })
      .catch(() => {
        if (alive) setMcpNotice('MCP 도구함 상태를 불러오지 못해 기본 목록(전원 꺼짐)으로 표시합니다.');
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  const runMcpMutation = async (
    run: () => Promise<{ readonly ok: boolean; readonly state: McpToolboxViewPayload; readonly error: string | null }>,
    okText: string,
  ) => {
    try {
      const r = await run();
      applyMcpPayload(r.state);
      setMcpNotice(r.ok ? okText : (r.error ?? 'MCP 도구함 설정을 바꾸지 못했습니다.'));
    } catch {
      setMcpNotice('MCP 도구함 설정 요청을 처리하지 못했습니다.');
    }
  };
  const onMcpToggle = (id: string, enabled: boolean) => {
    if (ipc === null) {
      setMcpServers((prev) => prev.map((s) => (s.id === id ? { ...s, enabled } : s)));
      return;
    }
    void runMcpMutation(() => ipc.invoke('mcp-toolbox:set-enabled', { serverId: id, enabled }), `${id} 서버를 ${enabled ? '켰습니다' : '껐습니다'}.`);
  };
  const onMcpBindingChange = (id: string, roleKey: string, bound: boolean) => {
    const current = new Set(mcpBindings[roleKey] ?? []);
    if (bound) current.add(id);
    else current.delete(id);
    const serverIds = [...current];
    setMcpBindings((prev) => ({ ...prev, [roleKey]: serverIds }));
    if (ipc === null) return;
    void runMcpMutation(() => ipc.invoke('mcp-toolbox:set-role-bindings', { projectId, roleKey, serverIds }), '부서 MCP 바인딩을 저장했습니다.');
  };
  const onMcpAddCustom = (input: { readonly id: string; readonly name: string; readonly command: string; readonly args: string }) => {
    const args = input.args.trim().length === 0 ? [] : input.args.trim().split(/\s+/);
    if (ipc === null) return;
    void runMcpMutation(
      () => ipc.invoke('mcp-toolbox:add-custom', { id: input.id, command: input.command, args }),
      `커스텀 MCP ${input.name} 서버를 추가했습니다(기본 꺼짐).`,
    );
  };
  const onMcpRemoveCustom = (id: string) => {
    if (ipc === null) {
      setMcpServers((prev) => prev.filter((s) => s.id !== id));
      return;
    }
    void runMcpMutation(() => ipc.invoke('mcp-toolbox:remove-custom', { id }), '커스텀 MCP 서버를 삭제했습니다.');
  };
  const onMcpTestConnection = async (serverId: string): Promise<McpConnectionTestResult> => {
    if (ipc === null) {
      return { ok: false, serverId, toolCount: 0, tools: [], latencyMs: 0, error: '데모 모드에서는 연결 테스트를 실행할 수 없습니다.' };
    }
    return ipc.invoke('mcp-toolbox:test-connection', { serverId });
  };

  // TASK-503 (DEC-560 · C-02 3.12.0): 원격 호스트 상태 조회 + remote-host:changed 실구독.
  const [remoteHostPayload, setRemoteHostPayload] = useState<RemoteHostStatusPayload | null>(null);
  const [remotePairing, setRemotePairing] = useState<ActivePairingSession | null>(null);
  const refreshRemoteHostStatus = async () => {
    if (ipc === null || isRemote) return;
    const next = await ipc.invoke('remote-host:status', {});
    setRemoteHostPayload(next);
  };
  useEffect(() => {
    if (ipc === null || isRemote) return;
    let alive = true;
    void ipc.invoke('remote-host:status', {}).then((next) => {
      if (alive) setRemoteHostPayload(next);
    }).catch(() => undefined);
    const off = ipc.on('remote-host:changed', (next) => {
      if (alive) setRemoteHostPayload(next);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const toUiTunnelMode = (mode: RemoteHostStatusPayload['tunnelMode']): RemoteTunnelMode =>
    mode === 'quick' ? 'quick-gist' : mode === 'named' ? 'named-tunnel' : 'lan-only';
  const toIpcTunnelMode = (mode: RemoteTunnelMode): RemoteHostStatusPayload['tunnelMode'] =>
    mode === 'quick-gist' ? 'quick' : mode === 'named-tunnel' ? 'named' : 'lan';

  const remoteHostConfig: RemoteHostConfig = {
    enabled: remoteHostPayload?.enabled ?? false,
    tunnelMode: remoteHostPayload ? toUiTunnelMode(remoteHostPayload.tunnelMode) : 'lan-only',
    namedTunnelDomain: remoteHostPayload?.namedTunnelDomain ?? '',
    namedTunnelTokenConfigured: remoteHostPayload?.hasNamedTunnelToken ?? false,
    githubTokenConfigured: remoteHostPayload?.hasGithubToken ?? false,
    gistId: remoteHostPayload?.gistId ?? '',
  };
  const remoteHostStatusUi: RemoteHostStatus = {
    running: remoteHostPayload?.running ?? false,
    lanUrl: remoteHostPayload?.lanUrl ?? null,
    publicUrl: remoteHostPayload?.quickTunnelUrl ?? null,
    gistSyncedAt: remoteHostPayload?.gistLastSyncAt ?? null,
    gistError: remoteHostPayload?.lastError ?? null,
    prerequisites: remoteHostPayload?.prerequisites,
  };
  const remoteHostDevices: readonly PairedRemoteDevice[] = (remoteHostPayload?.devices ?? []).map((d) => ({
    deviceId: d.deviceId,
    deviceName: d.deviceName,
    platform: d.platform,
    createdAt: new Date(d.pairedAt).toISOString(),
    trustTier: d.trustTier,
  }));

  const handleSaveRemoteHostConfig = async (
    next: RemoteHostConfig,
    secretInput?: RemoteHostSecretInput,
  ): Promise<string | null> => {
    if (ipc === null) return '데모 모드에서는 원격 호스트 설정을 저장할 수 없습니다.';
    const res = await ipc.invoke('remote-host:config-update', {
      enabled: next.enabled,
      tunnelMode: toIpcTunnelMode(next.tunnelMode),
      namedTunnelDomain: next.namedTunnelDomain ?? '',
      gistId: next.gistId ?? '',
      ...(secretInput?.namedTunnelToken ? { namedTunnelToken: secretInput.namedTunnelToken } : {}),
      ...(secretInput?.githubToken ? { githubToken: secretInput.githubToken } : {}),
    });
    setRemoteHostPayload(res.status);
    return res.ok ? null : (res.error ?? '원격 호스트 설정을 저장하지 못했습니다.');
  };

  const handleStartRemotePairing = async (): Promise<ActivePairingSession | null> => {
    if (ipc === null) {
      throw new Error('데모 모드에서는 새 기기 페어링을 시작할 수 없습니다.');
    }
    const res = await ipc.invoke('remote-host:pair-begin', {});
    if (!res.ok || !res.pairSessionId || !res.pairingCode || !res.expiresAt || !res.qrPayloadJson) {
      if (res.error === 'remote-host-not-running') {
        throw new Error('원격 호스트가 실행 중이 아닙니다. 먼저 원격 호스트를 켜고 저장해 주세요.');
      }
      if (res.error === 'remote-host-endpoint-unavailable') {
        throw new Error('원격 접속 주소(LAN/터널)를 아직 준비 중입니다. 잠시 후 다시 시도해 주세요.');
      }
      throw new Error(res.error ?? '새 기기 페어링 세션을 시작하지 못했습니다.');
    }
    const created: ActivePairingSession = {
      pairSessionId: res.pairSessionId,
      pairCode: res.pairingCode,
      expiresAt: res.expiresAt,
      qrPayload: res.qrPayloadJson,
    };
    setRemotePairing(created);
    return created;
  };

  const handleRevokeRemoteDevice = async (deviceId: string): Promise<string | null> => {
    if (ipc === null) return '데모 모드에서는 원격 기기를 폐기할 수 없습니다.';
    const res = await ipc.invoke('remote-host:device-revoke', { deviceId });
    if (res.ok) await refreshRemoteHostStatus();
    return res.ok ? null : (res.error ?? '원격 기기 폐기에 실패했습니다.');
  };

  const handleSetDeviceTrustTier = async (
    deviceId: string,
    trustTier: DeviceTrustTier,
  ): Promise<string | null> => {
    if (ipc === null) return '데모 모드에서는 기기 신뢰 등급을 변경할 수 없습니다.';
    const res = await ipc.invoke('remote-host:device-trust-set', { deviceId, trustTier });
    if (res.ok) await refreshRemoteHostStatus();
    return res.ok ? null : (res.error ?? '기기 신뢰 등급을 변경하지 못했습니다.');
  };

  // TASK-745 (`DEC-689`): 프로젝트별 AI 사용량(잔여 한도) 표시 범위 설정 — OrgSidebar와 즉시 양방향 동기화.
  const [projectQuotaDisplayMode, setProjectQuotaDisplayMode] = useProjectQuotaDisplayMode(projectId);

  // TASK-503 (C-02 3.12.0): 전역·프로젝트 플러그인 관리 IPC 실연결.
  const [managedPlugins, setManagedPlugins] = useState<readonly ManagedPluginItem[]>([]);
  const mapPluginDto = (dto: ManagedPluginDto): ManagedPluginItem => ({
    id: dto.id,
    name: dto.name,
    description: dto.description,
    version: dto.version,
    scope: dto.scope,
    origin: dto.origin,
    sourceRef: dto.sourceKind,
    targetClis: dto.targetClis,
    enabled: dto.enabled,
    entryKind: dto.entryKind,
    fileCount: dto.fileCount,
    totalBytes: dto.totalBytes,
  });
  const refreshManagedPlugins = async () => {
    if (ipc === null) return;
    const res = await ipc.invoke('plugins:list', projectId ? { projectId } : { scope: 'global' });
    setManagedPlugins(res.plugins.map(mapPluginDto));
  };
  useEffect(() => {
    if (ipc === null) return;
    let alive = true;
    void ipc.invoke('plugins:list', projectId ? { projectId } : { scope: 'global' }).then((res) => {
      if (alive) setManagedPlugins(res.plugins.map(mapPluginDto));
    }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [projectId]);

  const handleScanPcPlugins = async (): Promise<readonly DiscoveredPcPluginItem[]> => {
    if (ipc === null) return [];
    if (isRemote) {
      setMessage({ tone: 'err', text: 'PC 플러그인 검색은 메인 PC에서만 할 수 있습니다.' });
      return [];
    }
    const res = await ipc.invoke('plugins:scan-pc', {});
    return res.candidates.map((c) => ({
      candidateId: c.candidateId,
      name: c.name,
      description: c.description,
      sourceCli: c.sourceCli,
      sourcePath: '',
      entryKind: c.entryKind,
      alreadyImported: c.alreadyImported,
      fileCount: c.fileCount,
      totalBytes: c.totalBytes,
    }));
  };
  const handleImportPcPlugins = async (input: { readonly candidateIds: readonly string[]; readonly scope: 'global' | 'project' }) => {
    if (ipc === null) return { imported: 0, message: '데모 모드에서는 PC 플러그인을 불러올 수 없습니다.' };
    const res = await ipc.invoke('plugins:import-pc', {
      candidateIds: input.candidateIds,
      scope: input.scope,
      ...(input.scope === 'project' ? { projectId } : {}),
    });
    await refreshManagedPlugins();
    return {
      imported: res.imported.length,
      message: res.ok ? undefined : (res.error ?? 'PC 플러그인 불러오기에 실패했습니다.'),
    };
  };
  const handleInstallPlugin = async (input: { readonly source: string; readonly scope: 'global' | 'project' }) => {
    if (ipc === null) return '데모 모드에서는 플러그인을 설치할 수 없습니다.';
    const res = await ipc.invoke('plugins:install', {
      source: input.source,
      scope: input.scope,
      ...(input.scope === 'project' ? { projectId } : {}),
    });
    await refreshManagedPlugins();
    return res.ok ? null : (res.error ?? '플러그인 설치에 실패했습니다.');
  };
  const handleTogglePlugin = async (input: { readonly pluginId: string; readonly scope: 'global' | 'project'; readonly enabled: boolean }) => {
    if (ipc === null) return '데모 모드에서는 플러그인 상태를 변경할 수 없습니다.';
    const res = await ipc.invoke('plugins:toggle', {
      pluginId: input.pluginId,
      scope: input.scope,
      enabled: input.enabled,
      ...(input.scope === 'project' ? { projectId } : {}),
    });
    await refreshManagedPlugins();
    return res.ok ? null : (res.error ?? '플러그인 활성 상태 변경에 실패했습니다.');
  };
  const handleMovePluginScope = async (input: { readonly pluginId: string; readonly fromScope: 'global' | 'project'; readonly toScope: 'global' | 'project' }) => {
    if (ipc === null) return '데모 모드에서는 플러그인 범위를 이동할 수 없습니다.';
    const res = await ipc.invoke('plugins:move-scope', {
      pluginId: input.pluginId,
      fromScope: input.fromScope,
      toScope: input.toScope,
      projectId,
    });
    await refreshManagedPlugins();
    return res.ok ? null : (res.error ?? '플러그인 범위 이동에 실패했습니다.');
  };
  const handleRemovePlugin = async (input: { readonly pluginId: string; readonly scope: 'global' | 'project' }) => {
    if (ipc === null) return '데모 모드에서는 플러그인을 삭제할 수 없습니다.';
    const res = await ipc.invoke('plugins:remove', {
      pluginId: input.pluginId,
      scope: input.scope,
      ...(input.scope === 'project' ? { projectId } : {}),
    });
    await refreshManagedPlugins();
    return res.ok ? null : (res.error ?? '플러그인 삭제에 실패했습니다.');
  };
  const handleRequestPluginHeadInstall = async (input: { readonly source: string; readonly scope: 'global' | 'project' }): Promise<string | null> => {
    const scopeLabel = input.scope === 'project' ? '이 프로젝트' : '전역';
    const prompt = `다음 플러그인을 ${scopeLabel} 범위로 설치하고 검토해 주세요: ${input.source}`;
    if (onRequestPluginHeadInstall) {
      onRequestPluginHeadInstall(prompt);
      return null;
    }
    return `Head 채팅에서 "${input.source}" 플러그인(${scopeLabel}) 설치를 요청해 주세요.`;
  };

  useEffect(() => {
    setTired(String(settings.quotaTiredMaxPct));
    setOverheated(String(settings.quotaOverheatedMaxPct));
    setFontSize(String(settings.terminalFontSize));
    setProjectsDir(settings.defaultProjectsDir);
    setHandoverTurns(String(resolveFailoverSettings(settings.headFailover).handoverRecentTurns));
    setQuotaPollInterval(String(settings.quotaPollIntervalSec ?? 180));
  }, [settings]);

  /** Head 권한대행 설정은 항상 완전한 객체로 저장한다(C-02 `HeadFailoverSettings`는 부분 객체가 아니다). */
  const saveFailover = (patch: Partial<HeadFailoverSettings>, okText = 'Head 권한대행 설정을 저장했습니다.') =>
    save({ headFailover: { ...failover, ...patch } }, okText);

  const save = async (patch: Partial<GlobalAppSettings>, okText = '저장했습니다.') => {
    const err = await global.updateSettings(patch);
    setMessage(err === null ? { tone: 'ok', text: okText } : { tone: 'err', text: err });
  };

  const saveThresholds = () => {
    const r = normalizeThresholds(Number(tired), Number(overheated));
    if (!r.ok) {
      setMessage({ tone: 'err', text: r.error });
      return;
    }
    void save({ quotaTiredMaxPct: r.quotaTiredMaxPct, quotaOverheatedMaxPct: r.quotaOverheatedMaxPct }, '컨디션 경계를 저장했습니다.');
  };

  // TASK-147(DEC-217): AI당 드롭다운 1개 — 요금제를 고르면 수동 보정과 폴백을 함께 갱신해 감지 여부와 무관하게 즉시 전역 정본이 된다.
  // `자동 감지 따름`('')은 수동 보정만 지워 실시간 감지값(감지 불가 시 폴백)을 따른다.
  const setPlan = (ai: AiKey, planId: string) => {
    if (planId === '') {
      void save({ planOverrides: withOverride(settings.planOverrides, ai, null) }, '자동 감지를 따릅니다.');
      return;
    }
    const fallbackPlans = { ...settings.fallbackPlans, [ai]: planId } as PersonalPlansConfig;
    void save({ planOverrides: withOverride(settings.planOverrides, ai, planId), fallbackPlans }, '요금제를 저장했습니다. 모든 프로젝트에 적용됩니다.');
  };

  const chooseTheme = (t: ThemeName) => {
    onTheme(t);
    void save({ theme: t }, '테마를 저장했습니다.');
  };

  const lang = resolveAppLanguage(settings.language);
  const developerModeEnabled = settings.developerMode?.enabled === true;
  const visibleTabs: readonly SettingsTabDef[] = effectiveScope === 'project'
    ? [...PROJECT_SETTINGS_TABS, ...GLOBAL_SETTINGS_TABS]
    : GLOBAL_SETTINGS_TABS;
  const handleNavKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const ids = visibleTabs.map((item) => item.id);
    const focusedIndex = ids.findIndex((tabId) => navTabRefs.current[tabId] === event.target);
    const currentIndex = focusedIndex >= 0 ? focusedIndex : ids.indexOf(tab);
    if (currentIndex < 0) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % ids.length;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + ids.length) % ids.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = ids.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextId = ids[nextIndex]!;
    selectTab(nextId);
    navTabRefs.current[nextId]?.focus();
  };
  const renderNavButton = (tDef: SettingsTabDef) => {
    const labelKey = `settings.tab.${tDef.id}.label` as UiStringKey;
    const hintKey = `settings.tab.${tDef.id}.hint` as UiStringKey;
    const rawLabel = t(lang, labelKey);
    const rawHint = t(lang, hintKey);
    const labelText = rawLabel && rawLabel !== labelKey ? rawLabel : tDef.label;
    const hintText = rawHint && rawHint !== hintKey ? rawHint : tDef.hint;
    return (
      <button
        key={tDef.id}
        ref={(el) => { navTabRefs.current[tDef.id] = el; }}
        type="button"
        role="tab"
        id={`${id}-tab-${tDef.id}`}
        aria-selected={tab === tDef.id}
        aria-controls={`${id}-panel-${tDef.id}`}
        tabIndex={tab === tDef.id ? 0 : -1}
        className={`settings-nav-item${tab === tDef.id ? ' active' : ''}`}
        onClick={() => selectTab(tDef.id)}
      >
        <span className="settings-nav-label">{labelText}</span>
        <span className="settings-nav-hint">{hintText}</span>
      </button>
    );
  };

  const pageTitle = effectiveScope === 'project'
    ? `${t(lang, 'settings.title.project')}${projectName ? ` · ${projectName}` : ''}`
    : t(lang, 'settings.title.global');

  const effectiveProjectPermission = projectPermissionMode ?? defaultPermission;
  const highCostAutoDispatchOn =
    effectiveProjectPermission === 'full-access'
      ? projectAllowHighCostAutoDispatch !== false
      : effectiveProjectPermission === 'custom'
        ? projectCustomPermissionProfile?.grants?.['ai-high-cost-dispatch'] === true
        : projectAllowHighCostAutoDispatch === true;
  const commitProjectPermission = (mode: ChatPermissionMode, options?: ProjectPermissionModeOptions) => {
    if (onSaveProjectPermission) {
      onSaveProjectPermission(mode, options);
      return;
    }
    onSelectProjectPermissionMode?.(mode);
  };
  const openCustomPermissionEditor = () => {
    if (onRequestEditCustomPermission) onRequestEditCustomPermission();
    else setLocalCustomPermModalOpen(true);
  };
  const handleToggleHighCostAutoDispatch = (checked: boolean) => {
    if (effectiveProjectPermission === 'custom') {
      const base = projectCustomPermissionProfile ?? buildPresetCustomProfile('ask');
      const nextProfile: CustomPermissionProfile = {
        ...base,
        grants: { ...base.grants, 'ai-high-cost-dispatch': checked },
      };
      commitProjectPermission('custom', {
        customPermissionProfile: nextProfile,
        allowHighCostAutoDispatch: checked,
      });
      return;
    }
    commitProjectPermission(effectiveProjectPermission, { allowHighCostAutoDispatch: checked });
  };
  // TASK-693 · TASK-720: 실험실 AI 커스텀 테마 스튜디오(기본 OFF · custom의 ai-global-theme 그랜트 반영).
  const customThemeStore = useCustomThemeStore();
  const customThemeEnabled = customThemeStore.state.enabled;
  const themePermissionMode: PermissionModeLike =
    effectiveProjectPermission === 'full-access' ||
    (effectiveProjectPermission === 'custom' && projectCustomPermissionProfile?.grants?.['ai-global-theme'] === true)
      ? 'full-access'
      : effectiveProjectPermission === 'proactive' ||
          effectiveProjectPermission === 'plan' ||
          effectiveProjectPermission === 'ask'
        ? effectiveProjectPermission
        : 'ask';
  const activeCustomTheme = resolveEffectiveTheme(customThemeStore.state, projectId, themePermissionMode);
  const totalLexiconTerms = DESIGN_LEXICON_PACK_META.reduce((sum, pack) => sum + pack.termCount, 0);
  const toggleCustomThemeTier = (tier: keyof CustomThemeEnabledTiers, enabled: boolean) => {
    if (!activeCustomTheme) {
      setMessage({ tone: 'ok', text: '먼저 스튜디오에서 테마를 적용하면 단계별 스위치를 즉시 전환할 수 있습니다.' });
      return;
    }
    applyCustomThemePack(
      {
        ...activeCustomTheme,
        enabledTiers: { ...activeCustomTheme.enabledTiers, [tier]: enabled },
        updatedAt: new Date().toISOString(),
      },
      themePermissionMode,
    );
    setMessage({ tone: 'ok', text: `커스텀 테마 단계 설정을 변경했습니다.` });
  };

  const devModePanelSharedProps = {
    value: settings.developerMode ?? { enabled: false, policyExceptions: [], cliOverrides: {} },
    projectId,
    onChange: (developerMode: DeveloperModeSettings) => {
      if (developerMode === resetDeveloperModeValue.current) {
        resetDeveloperModeValue.current = null;
        return;
      }
      void save({ developerMode });
    },
    onResetDefaults: async () => {
      if (!ipc) throw new Error('앱 IPC 연결을 확인해 주세요.');
      const result = await ipc.invoke('dev-mode:reset-defaults', {});
      if (!result.ok || !result.settings.developerMode) {
        throw new Error(result.error ?? '안전 기본값 복구에 실패했습니다.');
      }
      await global.refreshSettings?.();
      // 패널의 후속 onChange에서 이미 저장된 값을 다시 쓰지 않는다.
      resetDeveloperModeValue.current = result.settings.developerMode;
      return result.settings.developerMode;
    },
    onApplyException: async (request: {
      readonly projectId: string;
      readonly kind: 'command-prefix' | 'path-prefix';
      readonly pattern: string;
      readonly reason: string;
    }) => {
      if (!ipc) return { ok: false, error: '앱 IPC 연결을 확인해 주세요.' };
      const result = await ipc.invoke('dev-mode:apply-exception', request);
      if (result.ok) await global.refreshSettings?.();
      return { ok: result.ok, error: result.error };
    },
  };

  return (
    <div className="page settings-page" data-settings-scope={effectiveScope}>
      <h2 className="page-title">{pageTitle}</h2>
      <div className="settings-layout">
        <nav
          className="settings-nav"
          role="tablist"
          aria-label={t(lang, 'settings.nav.aria')}
          aria-orientation="vertical"
          onKeyDown={handleNavKeyDown}
        >
          {effectiveScope === 'project' && (
            <>
              <div className="settings-nav-group-label" data-settings-group="project">{t(lang, 'settings.group.project')}</div>
              {PROJECT_SETTINGS_TABS.map(renderNavButton)}
              <div className="settings-nav-sep" role="separator" />
              <div className="settings-nav-group-label" data-settings-group="global">{t(lang, 'settings.group.global')}</div>
            </>
          )}
          {GLOBAL_SETTINGS_TABS.map(renderNavButton)}
        </nav>
        <section
          className="settings-main"
          role="tabpanel"
          id={`${id}-panel-${tab}`}
          aria-labelledby={`${id}-tab-${tab}`}
          tabIndex={-1}
        >
      {message && (
        <div className={`alert ${message.tone === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
          <span>{message.text}</span>
        </div>
      )}
      {global.error && (
        <div className="alert alert-warn" role="status">
          <span>{global.error}</span>
        </div>
      )}

      {tab === 'helper' && !isRemote && (
        <ClientSetupHelperView
          initialDiagnose={diagnose}
          onDiagnosed={onDiagnosed}
          onNavigateSettingsTab={(nextTab) => {
            if (isTabAllowedInScope(nextTab, effectiveScope)) selectTab(nextTab);
          }}
          onOpenProjectWizard={onOpenProjectWizard}
          onOpenLegacySetup={onOpenSetup}
          onCancelInstall={onCancelInstall}
          onOpenRemotePcConnect={onOpenRemotePcConnect}
        />
      )}

      {tab === 'quota' && (
        <div className="card">
          <div className="ins-head">
            <span>AI 요금제 · 실시간 한도 자동 감지{global.probedAt ? ` · ${formatTime(global.probedAt)}` : ''}</span>
            <button type="button" className="btn btn-sm" disabled={global.probing} onClick={() => void global.probe(true)}>
              {global.probing ? '감지 중…' : '요금제·한도 다시 감지 ↻'}
            </button>
          </div>
          <table className="table quota-table">
            <thead>
              <tr>
                <th>AI</th>
                <th>요금제</th>
                <th>상태</th>
                <th>5시간</th>
                <th>주간 · 월간</th>
                <th>요금제 설정</th>
              </tr>
            </thead>
            <tbody>
              {AI_KEYS.map((ai) => {
                const p = quota?.[aiToCli(ai)];
                const manual = overrideOf(ai, settings.planOverrides);
                const plan = effectivePlan(ai, quota, settings);
                const st = quotaStatus(p);
                const windows = p && p.source !== 'unavailable' && p.loggedIn !== false ? quotaWindows(p) : [];
                // copilot은 월간 창 한 개가 정상이지만, 다른 라벨로 오더라도 있는 창을 그대로 보여 준다(BotInspector와 동일하게).
                const monthly = windows.find((w) => w.windowLabel === 'monthly') ?? (ai === 'copilot' ? windows[0] : undefined);
                const entry: { readonly label: string; readonly plans: readonly { readonly id: string; readonly label: string }[] } = PLAN_CATALOG[ai];
                return (
                  <tr key={ai}>
                    <td>{entry.label}</td>
                    <td className="plan-name">
                      <span className="pill tone-accent">{planLabel(ai, plan.planId)}</span>
                      {plan.source === 'override' && <span className="pill tone-warn">수동 보정</span>}
                      {plan.source === 'fallback' && ai !== 'deepseek' && ai !== 'grok' && <span className="pill tone-muted">폴백 적용</span>}
                      {ai === 'grok' && <div className="small muted">Head 권한대행·Body 실무 · 공식 grok CLI 로그인</div>}
                    </td>
                    <td>
                      <span className={`pill pill-status tone-${st.tone}`}>{st.label}</span>
                    </td>
                    {ai === 'deepseek' ? (
                      // TASK-139: 딥시크는 종량제라 5시간·주간 막대가 없다 — 잔액 한 줄 + 외부 전송 안내(키 값은 어디에도 없다).
                      <td colSpan={2}>
                        <span className="small mono">{deepseekLine(p)}</span>
                        <div className="small muted">코드와 대화가 DeepSeek 서버로 전송됩니다.</div>
                      </td>
                    ) : monthly !== undefined || ai === 'copilot' ? (
                      // 월간 한도(copilot)는 5시간 창이 없어 두 칸을 합쳐 쓴다. 어느 필드에 담겨 와도 라벨로 찾는다.
                      <td colSpan={2}>
                        <WindowGauge label={monthly === undefined || monthly.windowLabel === 'monthly' ? '월간 프리미엄 한도' : `${windowName(monthly.windowLabel)} 한도`} w={monthly ?? null} settings={settings} />
                      </td>
                    ) : (
                      <>
                        <td>
                          <WindowGauge label="5시간" w={windows.find((w) => w.windowLabel === '5h') ?? null} settings={settings} />
                        </td>
                        <td>
                          <WindowGauge label="주간" w={windows.find((w) => w.windowLabel === 'weekly') ?? null} settings={settings} />
                        </td>
                      </>
                    )}
                    <td className="plan-cell">
                      <label className="sr-only" htmlFor={`${id}-plan-${ai}`}>
                        {entry.label} 요금제 설정
                      </label>
                      {ai === 'deepseek' || ai === 'grok' ? (
                        // 종량제·Grok은 자동으로 켜지 않는다 — `자동 감지 따름` 없이 현재 적용값(종량제/비활성화)만 고른다.
                        <select id={`${id}-plan-${ai}`} className="select" value={plan.planId} onChange={(e) => setPlan(ai, e.target.value)}>
                          {entry.plans.map((pl) => (
                            <option key={pl.id} value={pl.id}>
                              {pl.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <select id={`${id}-plan-${ai}`} className="select" value={manual ?? ''} onChange={(e) => setPlan(ai, e.target.value)}>
                          <option value="">자동 감지 따름</option>
                          {entry.plans.map((pl) => (
                            <option key={pl.id} value={pl.id}>
                              {pl.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'quota' && (
        <div className="card api-token-settings">
          <div className="ins-head">
            <span>API 토큰 사용 (선택 · 구독 우선 보호)</span>
          </div>
          <p className="small secondary">
            구독과 별도로 환경변수 API 키(ANTHROPIC_API_KEY · OPENAI_API_KEY · XAI_API_KEY)를 쓸 수 있습니다. 기본은 모두 꺼짐(구독 전용)이며, 켜도 실수 과금을 막기 위해 &quot;구독 소진 시에만 자동 전환&quot;을 권장합니다. 키 값은 앱이 보관·표시하지 않고 환경변수 감지 여부만 보여 줍니다.
          </p>
          {API_TOKEN_CLIS.map((cli) => {
            const mode = apiTokenModes[cli];
            const enabled = mode !== 'off';
            const detected = diagnose?.apiKeysDetected?.[cli];
            const envName = cli === 'claude' ? 'ANTHROPIC_API_KEY' : cli === 'codex' ? 'OPENAI_API_KEY' : 'XAI_API_KEY';
            const label = cli === 'claude' ? 'Claude' : cli === 'codex' ? 'Codex' : 'Grok';
            return (
              <div className="api-token-row" key={cli}>
                <div className="api-token-row-head">
                  <label className="row small api-token-check">
                    <input
                      type="checkbox"
                      className="check"
                      aria-label={`${label} API 토큰 사용`}
                      checked={enabled}
                      onChange={(e) => saveApiTokenMode(cli, e.target.checked ? 'on-exhausted' : 'off')}
                    />
                    <strong>{label}</strong> <span className="mono small muted">{envName}</span>
                  </label>
                  <span className={`pill ${detected === true ? 'tone-done' : 'tone-muted'} api-token-key-badge`} data-api-token-key={cli}>
                    {detected === true ? '키 감지됨' : '키 없음'}
                  </span>
                </div>
                {enabled && (
                  <div className="api-token-modes" role="radiogroup" aria-label={`${label} API 토큰 전환 조건`}>
                    {(['on-exhausted', 'always'] as const).map((m) => (
                      <label className="row small api-token-mode" key={m}>
                        <input
                          type="radio"
                          name={`api-token-mode-${cli}`}
                          checked={mode === m}
                          onChange={() => saveApiTokenMode(cli, m)}
                        />
                        <span>{API_TOKEN_MODE_LABEL[m]}</span>
                      </label>
                    ))}
                  </div>
                )}
                {cli === 'claude' && (
                  <>
                    <p className="small muted">Claude MAX 포함 추가 사용량(Extra Usage)은 별도 API 키 없이 기존 로그인으로 자동 연동됩니다.</p>
                    <p className="small muted">참고: Claude Max 무료 프로모션 크레딧은 CLI 미적용 — 별도 Console 유료 잔액이 사용됩니다. 끄면 실수 API 과금을 100% 차단합니다.</p>
                  </>
                )}
              </div>
            );
          })}
          <p className="small muted">DeepSeek는 100% 종량제(별도 API 키 · DEEPSEEK_API_KEY)이고, Gemini·Copilot은 구독 전용이라 이 설정 대상이 아닙니다.</p>
        </div>
      )}

      {tab === 'security' && (
        <DeveloperModePanel
          key={projectId}
          section="global"
          {...devModePanelSharedProps}
        />
      )}

      {tab === 'security' && (
        <div className="card computer-use-settings">
          <div className="ins-head">
            <span>Computer Use (화면 · 마우스 · 키보드 제어)</span>
            <span className="pill tone-warn computer-use-risk-badge">고위험</span>
          </div>
          <p className="small secondary">
            AI가 이 PC의 화면을 보고 마우스·키보드를 직접 조작할 수 있게 합니다. 기본은 꺼짐이며, 켜기 전에 아래 안전 안내를 꼭 확인하세요.
          </p>
          {COMPUTER_USE_CLIS.map((cli) => (
            <label className="toggle-row computer-use-row" key={cli}>
              <span>
                <strong>{COMPUTER_USE_LABEL[cli]} Computer Use</strong>
                <small>{COMPUTER_USE_DESC[cli]}</small>
              </span>
              <input
                type="checkbox"
                className="check"
                aria-label={`${COMPUTER_USE_LABEL[cli]} Computer Use 활성화`}
                checked={computerUse[cli]}
                onChange={(e) => saveComputerUse(cli, e.target.checked)}
              />
            </label>
          ))}
          <SkydiveModeControl
            policy={computerUse.skydivePolicy ?? 'auto-hybrid'}
            mode={skydive?.mode ?? 'stopped'}
            liveConfirmed={skydive?.liveConfirmed === true}
            humanOverridden={skydive?.humanOverridden === true}
            pendingReason={skydivePendingReasonText(skydive?.pendingReason)}
            disabled={skydiveBusy}
            onChangePolicy={saveSkydivePolicy}
            onConfirmLive={() => onSkydiveConfirm?.('confirm-live')}
            onFallbackDiff={() => onSkydiveConfirm?.('fallback-diff')}
            onResumeAfterOverride={() => onSkydiveConfirm?.('resume-after-override')}
          />
          <p className="small muted computer-use-safety">
            동시에 1개 AI만 화면 제어 가능(1-AI 락) · 앱 창 한정 · E-STOP 즉시 중단
          </p>
          <p className="small muted computer-use-safety">
            기본 꺼짐 · 변경 사항은 다음 세션 시작부터 적용됩니다 · E-STOP(긴급 정지)으로 모든 화면 제어를 즉시 차단하며, 데스크톱 조작 도구는 매번 사용자 승인을 거칩니다.
          </p>
        </div>
      )}

      {tab === 'dispatch' && (
        <div className="card">
          <div className="ins-head">
            <span>자동 배정 · 한도 갱신</span>
          </div>
          <label className="toggle-row">
            <span>
              비크리티컬 작업 자동 배정
              <small>권장 모델을 자동으로 보정해 배정합니다. 중요 작업은 컨펌을 유지합니다.</small>
            </span>
            <input type="checkbox" className="check" checked={settings.autoDispatch ?? true} onChange={(e) => void save({ autoDispatch: e.target.checked })} />
          </label>
          <label className="toggle-row">
            <span>
              🔍 딥리서치 자료조사 모드
              <small>Head 응답에 5단계 원문 교차 검증 프로토콜을 적용합니다(토큰 사용량이 증가할 수 있습니다). 꺼두어도 채팅에 &apos;딥리서치로 조사해줘&apos;라고 입력하면 해당 턴 1회만 적용됩니다.</small>
            </span>
            <input
              type="checkbox"
              className="check"
              checked={settings.deepResearchMode === true}
              onChange={(e) => void save({ deepResearchMode: e.target.checked }, e.target.checked ? '딥리서치 자료조사 모드를 켰습니다.' : '딥리서치 자료조사 모드를 껐습니다.')}
            />
          </label>
          <div className="ins-row">
            <label htmlFor={`${id}-quota-poll`}>한도 자동 갱신 주기(초)</label>
            <input
              id={`${id}-quota-poll`}
              className="input input-num"
              type="number"
              min={30}
              max={3600}
              value={quotaPollInterval}
              onChange={(e) => setQuotaPollInterval(e.target.value)}
              onBlur={() => {
                const value = Number(quotaPollInterval);
                const next = Number.isFinite(value) ? Math.min(3600, Math.max(30, Math.round(value))) : 180;
                setQuotaPollInterval(String(next));
                if (next !== (settings.quotaPollIntervalSec ?? 180)) void save({ quotaPollIntervalSec: next }, '한도 자동 갱신 주기를 저장했습니다.');
              }}
            />
          </div>
        </div>
      )}

      {tab === 'dispatch' && (
        <div className="card">
          <div className="ins-head">
            <span>모델 추천 · 배분 정책</span>
          </div>
          <p className="small secondary">배정 추천 순서: 1순위 AI 적성(지시서 담당 AI) → 2순위 잔여 한도(고열·방전이면 예비 AI로 우회).</p>
          <div className="ins-row">
            <label htmlFor={`${id}-tired`}>피곤 경계(남은 한도 % 이하)</label>
            <input id={`${id}-tired`} className="input input-num" type="number" min={2} max={99} value={tired} onChange={(e) => setTired(e.target.value)} />
          </div>
          <div className="ins-row">
            <label htmlFor={`${id}-hot`}>고열 경계(남은 한도 % 이하)</label>
            <input id={`${id}-hot`} className="input input-num" type="number" min={1} max={98} value={overheated} onChange={(e) => setOverheated(e.target.value)} />
          </div>
          <button type="button" className="btn btn-sm" onClick={saveThresholds}>
            경계 저장
          </button>
          <label className="toggle-row">
            <span>
              초고비용 모델 자동 추천 허용
              <small>끄면(권장) Opus·xhigh 이상·Codex Astra는 배정 카드에서 자동 추천하지 않습니다. 실행은 항상 G-19 수동 승인.</small>
            </span>
            <input type="checkbox" className="check" checked={settings.allowAutoRecommendHighCost} onChange={(e) => void save({ allowAutoRecommendHighCost: e.target.checked })} />
          </label>
        </div>
      )}

      {tab === 'security' && (
        <div className="card">
          <div className="ins-head">
            <span>기본 편집 권한 모드</span>
          </div>
          <p className="small secondary">새 프로젝트와 권한을 따로 정하지 않은 프로젝트가 처음 쓰는 값입니다. 프로젝트 안에서 한 번 바꾸면 그 프로젝트에 계속 유지됩니다.</p>
          <div className="ins-row">
            <label htmlFor={`${id}-perm`}>기본 편집 권한 모드</label>
            <select
              id={`${id}-perm`}
              className="select select-narrow"
              value={defaultPermission}
              onChange={(e) => void save({ defaultPermissionMode: e.target.value as ChatPermissionMode }, '기본 편집 권한 모드를 저장했습니다.')}
            >
              {PERMISSION_MODE_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <small className="muted">{PERMISSION_MODE_OPTIONS.find((o) => o.id === defaultPermission)?.hint}</small>
        </div>
      )}

      {tab === 'security' && (
        <div className="card" data-testid="safety-classifier-card">
          <div className="ins-head">
            <span>2단계 AI 안전 분류기 (클로드 auto 방식)</span>
            <span className={`pill ${safetyClassifierEnabled ? 'tone-done' : 'tone-muted'}`}>
              {safetyClassifierEnabled ? '켜짐 · 기본값' : '꺼짐'}
            </span>
          </div>
          <label className="toggle-row">
            <span>
              모호한 로컬 명령을 경량 AI 안전 분류기가 자동 판별해 승인 (기본 ON)
            </span>
            <input
              type="checkbox"
              className="check"
              aria-label="2단계 AI 안전 분류기 활성화"
              checked={safetyClassifierEnabled}
              onChange={(e) => void save({ safetyClassifierEnabled: e.target.checked }, e.target.checked ? '2단계 AI 안전 분류기를 켰습니다.' : '2단계 AI 안전 분류기를 껐습니다.')}
            />
          </label>
          <p className="small secondary">
            1단계 0토큰 규칙에서 판정이 애매한 로컬 명령·도구를 보유 요금제의 가장 빠른 경량 AI가 맥락 판별해 불필요한 팝업을 줄입니다.
          </p>
          <p className="small muted">
            원격 git push·외부 업로드·대량 삭제·비밀 파일·OS 보안 설정·웹 오염 쓰기 등 치명 위험 작업은 분류기와 무관하게 항상 사용자 카드로 확인하며, 오프라인·오류 시에도 안전하게 사용자 카드로 넘어갑니다.
          </p>
        </div>
      )}

      {tab === 'dispatch' && (
        <div className="card">
          <div className="ins-head">
            <span>Head · Body 권한대행 &amp; 자동 복귀</span>
            <span className={`pill ${failover.enabled ? 'tone-run' : 'tone-muted'}`}>{failover.enabled ? '켜짐' : '꺼짐'}</span>
          </div>
          <p className="small secondary">원래 Head의 한도가 소진되면 다른 AI가 별도 세션으로 Head 역할을 임시 대행하고, 한도가 복구되면 자동으로 원래 Head로 돌아갑니다. 기존 부서(Body) 세션은 건드리지 않습니다.</p>
          <label className="toggle-row">
            <span>
              Head 권한대행 사용
              <small>끄면 한도가 소진되어도 권한대행 제안을 만들지 않습니다.</small>
            </span>
            <input type="checkbox" className="check" checked={failover.enabled} onChange={(e) => void saveFailover({ enabled: e.target.checked })} />
          </label>
          <div className="ins-row">
            <span>취임 방식</span>
            <div className="seg" role="group" aria-label="취임 방식">
              {TAKEOVER_MODE_OPTIONS.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className={failover.takeoverMode === o.id ? 'active' : ''}
                  aria-pressed={failover.takeoverMode === o.id}
                  title={o.hint}
                  onClick={() => void saveFailover({ takeoverMode: o.id })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <small className="muted">{TAKEOVER_MODE_OPTIONS.find((o) => o.id === failover.takeoverMode)?.hint}</small>
          <label className="toggle-row">
            <span>
              원래 Head 복구 시 자동 원대복귀
              <small>진행 중인 턴이 끝난 직후 원래 Head로 돌아갑니다. 끄면 [원래 AI로 복귀]를 직접 눌러야 합니다.</small>
            </span>
            <input type="checkbox" className="check" checked={failover.autoReturnOnRecovery} onChange={(e) => void saveFailover({ autoReturnOnRecovery: e.target.checked })} />
          </label>
          <div className="priority-columns mt-14">
            <div>
              <div className="ins-head">
                <span>Head 권한대행 우선순위 (6종)</span>
              </div>
              <ol className="failover-priority" aria-label="Head 권한대행 후보 우선순위">
                {failover.candidatePriority.map((cli, i) => (
                  <li key={cli} className="row-between">
                    <span>
                      {i + 1}. {CLI_LABEL[cli]}
                    </span>
                    <span className="row">
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        aria-label={`${CLI_LABEL[cli]} Head 우선순위 올리기`}
                        disabled={i === 0}
                        onClick={() => void saveFailover({ candidatePriority: moveCandidatePriority(failover.candidatePriority, cli, 'up') }, 'Head 후보 우선순위를 저장했습니다.')}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        aria-label={`${CLI_LABEL[cli]} Head 우선순위 내리기`}
                        disabled={i === failover.candidatePriority.length - 1}
                        onClick={() => void saveFailover({ candidatePriority: moveCandidatePriority(failover.candidatePriority, cli, 'down') }, 'Head 후보 우선순위를 저장했습니다.')}
                      >
                        ↓
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            <div>
              <div className="ins-head">
                <span>Body 권한대행 우선순위 (6종)</span>
              </div>
              <ol className="failover-priority" aria-label="Body 권한대행 후보 우선순위">
                {bodyPriority.map((cli, i) => (
                  <li key={cli} className="row-between">
                    <span>
                      {i + 1}. {CLI_LABEL[cli]}
                    </span>
                    <span className="row">
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        aria-label={`${CLI_LABEL[cli]} Body 우선순위 올리기`}
                        disabled={i === 0}
                        onClick={() => void saveFailover({ bodyPriority: moveCandidatePriority(bodyPriority, cli, 'up') }, 'Body 후보 우선순위를 저장했습니다.')}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        aria-label={`${CLI_LABEL[cli]} Body 우선순위 내리기`}
                        disabled={i === bodyPriority.length - 1}
                        onClick={() => void saveFailover({ bodyPriority: moveCandidatePriority(bodyPriority, cli, 'down') }, 'Body 후보 우선순위를 저장했습니다.')}
                      >
                        ↓
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <div className="ins-row mt-14">
            <label htmlFor={`${id}-turns`}>
              인계 최근 턴 수({HANDOVER_TURNS_RANGE.min}~{HANDOVER_TURNS_RANGE.max})
            </label>
            <input
              id={`${id}-turns`}
              className="input input-num"
              type="number"
              min={HANDOVER_TURNS_RANGE.min}
              max={HANDOVER_TURNS_RANGE.max}
              value={handoverTurns}
              onChange={(e) => setHandoverTurns(e.target.value)}
              onBlur={() => {
                const v = clampHandoverTurns(Number(handoverTurns));
                setHandoverTurns(String(v));
                if (v !== failover.handoverRecentTurns) void saveFailover({ handoverRecentTurns: v }, '인계 최근 턴 수를 저장했습니다.');
              }}
            />
          </div>
        </div>
      )}

      {tab === 'display' && (
        <div className="settings-grid">
          <div className="card">
            <div className="ins-head">
              <span>{t(lang, 'settings.language.title')}</span>
            </div>
            <div className="ins-row">
              <label htmlFor={`${id}-language`}>{t(lang, 'settings.language.label')}</label>
              <select
                id={`${id}-language`}
                className="select select-narrow"
                value={lang}
                onChange={(e) => void save({ language: resolveAppLanguage(e.target.value) })}
              >
                <option value="ko">{t(lang, 'settings.language.ko')}</option>
                <option value="en">{t(lang, 'settings.language.en')}</option>
              </select>
            </div>
            <p className="small muted">{t(lang, 'settings.language.hint')}</p>
            <div className="ins-head mt-14">
              <span>{t(lang, 'settings.display.section')}</span>
            </div>
            <label className="ins-row">
              <span>{t(lang, 'settings.display.autoListFormat')}</span>
              <input
                type="checkbox"
                checked={settings.autoListFormat !== false}
                aria-describedby={`${id}-auto-list-hint`}
                onChange={(e) => void save({ autoListFormat: e.target.checked })}
              />
            </label>
            <p id={`${id}-auto-list-hint`} className="small muted">{t(lang, 'settings.display.autoListFormatHint')}</p>
            <div className="seg" role="group" aria-label="테마">
              <button type="button" className={theme === 'nocturne' ? 'active' : ''} aria-pressed={theme === 'nocturne'} onClick={() => chooseTheme('nocturne')}>
                Nocturne Ink (다크)
              </button>
              <button type="button" className={theme === 'paper' ? 'active' : ''} aria-pressed={theme === 'paper'} onClick={() => chooseTheme('paper')}>
                Atelier Paper (라이트)
              </button>
            </div>
            <div className="ins-head mt-14">
              <span>시작 화면</span>
            </div>
            <div className="seg" role="group" aria-label="시작 화면">
              <button type="button" className={settings.defaultStartView === 'office' ? 'active' : ''} aria-pressed={settings.defaultStartView === 'office'} onClick={() => void save({ defaultStartView: 'office' })}>
                2D 오피스
              </button>
              <button type="button" className={settings.defaultStartView === 'chat' ? 'active' : ''} aria-pressed={settings.defaultStartView === 'chat'} onClick={() => void save({ defaultStartView: 'chat' })}>
                채팅
              </button>
            </div>
            <div className="ins-head mt-14">
              <span>비상 터미널 글꼴</span>
            </div>
            <div className="ins-row">
              <label htmlFor={`${id}-font`}>
                비상 터미널 글자 크기({TERMINAL_FONT_RANGE.min}~{TERMINAL_FONT_RANGE.max})
              </label>
              <input
                id={`${id}-font`}
                className="input input-num"
                type="number"
                min={TERMINAL_FONT_RANGE.min}
                max={TERMINAL_FONT_RANGE.max}
                value={fontSize}
                onChange={(e) => setFontSize(e.target.value)}
                onBlur={() => {
                  const v = clampFontSize(Number(fontSize));
                  setFontSize(String(v));
                  if (v !== settings.terminalFontSize) void save({ terminalFontSize: v });
                }}
              />
            </div>
          </div>
          <div className="card">
            <div className="ins-head">
              <span>{t(lang, 'settings.display.office')}</span>
            </div>
            <div className="ins-row">
              <label htmlFor={`${id}-time`}>기본 시간대</label>
              <select id={`${id}-time`} className="select select-narrow" value={settings.officeTimeMode} onChange={(e) => void save({ officeTimeMode: e.target.value as OfficeTimeMode })}>
                {TIME_MODE_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="ins-row">
              <label htmlFor={`${id}-season`}>{t(lang, 'settings.display.seasonLabel')}</label>
              <select id={`${id}-season`} className="select select-narrow" value={settings.officeSeasonMode ?? 'auto'} onChange={(e) => void save({ officeSeasonMode: e.target.value as OfficeSeasonMode })}>
                {seasonOptions(new Date(), lang).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            {/* TASK-221(DEC-324 · Q-229): 이름표 숨김 체크박스 2종(기본 꺼짐 = 표시). 켜면 즉시 반영·전역 설정 저장. */}
            <div className="office-label-settings" role="group" aria-label="오피스 이름표 표시">
              <label className="toggle-row">
                <span>캐릭터 이름표 숨기기<small>캐릭터 아래 이름 글귀만 숨깁니다. 상태·한도 표시와 말풍선은 그대로 보입니다.</small></span>
                <input
                  type="checkbox"
                  className="check"
                  checked={settings.officeHideBotNames === true}
                  onChange={(e) => void save({ officeHideBotNames: e.target.checked })}
                />
              </label>
              <label className="toggle-row">
                <span>호실 이름표 숨기기<small>3F 지휘실·2F/1F 개발팀·보건실·야외 묘지·컨펌 보드 이름표만 숨깁니다. 컨펌 보드 숫자는 그대로 보입니다.</small></span>
                <input
                  type="checkbox"
                  className="check"
                  checked={settings.officeHideRoomNames === true}
                  onChange={(e) => void save({ officeHideRoomNames: e.target.checked })}
                />
              </label>
            </div>
            <div className="ins-row">
              <span>봇 애니메이션</span>
              <div className="seg" role="group" aria-label="봇 애니메이션">
                <button type="button" className={settings.officeAnimation === '2fps' ? 'active' : ''} aria-pressed={settings.officeAnimation === '2fps'} onClick={() => void save({ officeAnimation: '2fps' })}>
                  2fps
                </button>
                <button type="button" className={settings.officeAnimation === 'static' ? 'active' : ''} aria-pressed={settings.officeAnimation === 'static'} onClick={() => void save({ officeAnimation: 'static' })}>
                  정지
                </button>
              </div>
            </div>
            <div className="ins-head mt-14">
              <span>알림</span>
            </div>
            <p className="small secondary">켠 항목은 Windows 알림으로 표시됩니다. Windows 설정 &gt; 시스템 &gt; 알림에서 AI-Stro 알림이 꺼져 있으면 나타나지 않습니다.</p>
            <label className="toggle-row">
              <span>승인 대기 알림(승인 요청이 오면)</span>
              <input type="checkbox" className="check" checked={settings.notifications.onApproval} onChange={(e) => void save({ notifications: { ...settings.notifications, onApproval: e.target.checked } })} />
            </label>
            <label className="toggle-row">
              <span>보고서 완료 알림(완료 보고서가 오면)</span>
              <input
                type="checkbox"
                className="check"
                checked={settings.notifications.onReportComplete}
                onChange={(e) => void save({ notifications: { ...settings.notifications, onReportComplete: e.target.checked } })}
              />
            </label>
            <label className="toggle-row">
              <span>한도 경보 알림(피곤·고열·방전이 되면)</span>
              <input type="checkbox" className="check" checked={settings.notifications.onQuotaAlert} onChange={(e) => void save({ notifications: { ...settings.notifications, onQuotaAlert: e.target.checked } })} />
            </label>
          </div>
        </div>
      )}

      {tab === 'away' && (
        <div className="card away-mode-settings">
          <div className="ins-head">
            <span>자리비움 모드</span>
            <span className={`pill ${away.active ? 'tone-warn' : 'tone-muted'}`}>{away.active ? '자리비움 중' : '꺼짐'}</span>
          </div>
          <p className="small secondary">화면 잠금·덮개 닫힘 같은 자리비움을 자동으로 감지해 모드를 켭니다. 돌아오면 자리비움 모드를 직접 해제할 수 있습니다.</p>
          <label className="toggle-row">
            <span>
              화면보호기·잠금 시 자동 자리비움 전환
              <small>Windows 화면보호기나 잠금 화면이 켜지면 자리비움 모드를 자동으로 켭니다. 돌아오면 자리비움 모드를 직접 해제할 수 있습니다.</small>
            </span>
            <input
              type="checkbox"
              className="check"
              checked={away.autoOnScreenLock}
              onChange={(e) => void save({ awayMode: { ...away, autoOnScreenLock: e.target.checked, updatedAt: new Date().toISOString() } }, '자리비움 자동 전환 설정을 저장했습니다.')}
            />
          </label>
          <label className="toggle-row">
            <span>
              덮개를 닫으면 자리비움 자동 켜기
              <small>노트북 덮개를 닫으면 자리비움 모드를 자동으로 켭니다.</small>
            </span>
            <input
              type="checkbox"
              className="check"
              checked={away.autoOnLidClose}
              onChange={(e) => void save({ awayMode: { ...away, autoOnLidClose: e.target.checked, updatedAt: new Date().toISOString() } }, '덮개 자동 자리비움 설정을 저장했습니다.')}
            />
          </label>
        </div>
      )}

      {effectiveScope === 'project' && tab === 'project-general' && (
        <>
          <div className="card" data-testid="project-general-summary">
            <div className="ins-head">
              <span>이 프로젝트 정보</span>
              <span className="pill tone-muted mono">{projectId}</span>
            </div>
            <div className="ins-row">
              <span>프로젝트 이름</span>
              <strong>{projectName ?? projectId}</strong>
            </div>
            {projectPath && (
              <div className="ins-row">
                <span>워크스페이스 경로</span>
                <code className="small mono">{projectPath}</code>
              </div>
            )}
          </div>
          <div className="card" data-testid="project-quota-display-card">
            <div className="ins-head">
              <span>AI 사용량 표시 범위</span>
              <span className="pill tone-accent">
                {projectQuotaDisplayMode === 'project-only' ? '사용 중인 AI만' : '연동 AI 전부'}
              </span>
            </div>
            <p className="small secondary">
              좌측 사이드바 하단 AI 잔여 한도 목록에 표시할 AI 범위를 이 프로젝트별로 선택합니다. 사이드바 우측 토글 버튼과 즉시 동기화됩니다.
            </p>
            <div role="radiogroup" aria-label="프로젝트 AI 사용량 표시 범위">
              {QUOTA_DISPLAY_MODE_OPTIONS.map((opt) => (
                <label className="toggle-row" key={opt.id}>
                  <span>
                    <strong>{opt.label}</strong>
                    <small>{opt.hint}</small>
                  </span>
                  <input
                    type="radio"
                    name={`${id}-project-quota-display`}
                    value={opt.id}
                    checked={projectQuotaDisplayMode === opt.id}
                    onChange={() => {
                      setProjectQuotaDisplayMode(opt.id);
                      setMessage({ tone: 'ok', text: `이 프로젝트의 AI 사용량 표시 범위를 "${opt.label}"로 변경했습니다.` });
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
          <div className="card" data-testid="project-permission-card">
            <div className="ins-head">
              <span>이 프로젝트 편집 권한 모드</span>
              <span className={`pill ${effectiveProjectPermission === 'full-access' ? 'tone-warn' : 'tone-accent'}`}>
                {permissionModeLabel(effectiveProjectPermission, projectCustomPermissionProfile?.name)}
              </span>
            </div>
            <p className="small secondary">
              이 프로젝트의 모든 부서 세션에 적용되는 편집 권한 모드입니다. 상단 헤더 권한 드롭다운과 동일하게 즉시 반영됩니다.
            </p>
            {onSelectProjectPermissionMode || onSaveProjectPermission ? (
              <div className="ins-row">
                <span>프로젝트 편집 권한</span>
                <div className="v262-proj-perm-controls">
                  <PermissionModeDropdown
                    mode={effectiveProjectPermission}
                    customProfile={projectCustomPermissionProfile}
                    onSelectMode={(next) => {
                      if (next === 'full-access' && effectiveProjectPermission !== 'full-access') {
                        if (onRequestProjectFullAccess) onRequestProjectFullAccess();
                        else commitProjectPermission(next);
                        return;
                      }
                      commitProjectPermission(next);
                    }}
                    onRequestEditCustom={openCustomPermissionEditor}
                  />
                </div>
              </div>
            ) : (
              <p className="small muted">현재 적용 모드: {permissionModeLabel(effectiveProjectPermission, projectCustomPermissionProfile?.name)}</p>
            )}
            <small className="muted">
              {SESSION_PERMISSION_MODE_OPTIONS.find((o) => o.id === effectiveProjectPermission)?.hint}
            </small>
            {(onSelectProjectPermissionMode || onSaveProjectPermission) && (
              <div className="v262-highcost-row" data-testid="high-cost-auto-dispatch-control">
                <label className="toggle-row">
                  <span>
                    <span className="v262-highcost-head">
                      <strong>고비용 모델 지시서 자동 전달</strong>
                      {highCostAutoDispatchOn && <span className="pill tone-warn">자동 전달 ON</span>}
                    </span>
                    <small>
                      {effectiveProjectPermission === 'full-access'
                        ? '전체 권한 모드에서는 고비용 모델 지시서를 별도 확인 없이 자동 전달합니다. 원하면 이 스위치로 차단할 수 있습니다.'
                        : effectiveProjectPermission === 'custom'
                          ? '사용자지정 권한의 [고비용 모델 지시서 자동 전달] 항목과 연동됩니다.'
                          : '기본은 확인 후 전달합니다. 켜면 이 프로젝트에서 고비용 모델 지시서도 바로 전달합니다(긴급 정지·API 종량 경고는 유지).'}
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    className="check"
                    aria-label="고비용 모델 지시서 자동 전달"
                    checked={highCostAutoDispatchOn}
                    onChange={(e) => handleToggleHighCostAutoDispatch(e.target.checked)}
                  />
                </label>
              </div>
            )}
          </div>
          <div className="card">
            <div className="ins-head">
              <span>자동 작업 전달</span>
              <span className={`pill ${policy?.dryRun === false ? 'tone-warn' : 'tone-run'}`}>
                {policy?.dryRun === false ? '자동 전달 활성' : '시뮬레이션 모드 (안전)'}
              </span>
            </div>
            {policy === null ? (
              <div className="small muted">정책을 읽지 못했습니다. 안전을 위해 시뮬레이션 모드(안전) 상태로 유지합니다.</div>
            ) : (
              <>
                {policy.dryRun && (
                  <div className="v262-dryrun-banner" role="status" data-testid="dryrun-warning-banner">
                    <span className="small">
                      현재 <strong>시뮬레이션 모드(안전)</strong>가 켜져 있어 AI 간 자동 전달이 기록만 되고 실제로는 입력되지 않습니다.
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-accent"
                      onClick={() => onPolicy({ dryRun: false })}
                    >
                      시뮬레이션 모드 끄고 자동 전달 켜기
                    </button>
                  </div>
                )}
                <label className="toggle-row">
                  <span>
                    시뮬레이션 모드 (보낼 문구만 기록 · 실행 안 함){developerModeEnabled ? ' · DRY-RUN' : ''}
                    <small>끄면 보고서 확인 요청과 지시서 전달이 실제로 자동 입력됩니다. 첫 실행 기본값은 켜짐입니다.</small>
                  </span>
                  <input type="checkbox" className="check" checked={policy.dryRun} onChange={(e) => onPolicy({ dryRun: e.target.checked })} />
                </label>
                <label className="toggle-row">
                  <span>
                    새 지시서 자동 전달 (선택){developerModeEnabled ? ' · A-2' : ''}
                    <small>기획자(Head)가 새 지시서를 발행하면 담당 AI에게 &quot;진행해&quot;를 자동으로 입력합니다. 중요한 확인 질문이 나오면 사용자에게 직접 확인받습니다.</small>
                  </span>
                  <input type="checkbox" className="check" checked={policy.a2} onChange={(e) => onPolicy({ a2OptIn: e.target.checked })} />
                </label>
                <div className="toggle-row">
                  <span>
                    보고서 확인 자동 요청{developerModeEnabled ? ' · A-1' : ''}
                    <small>실무 AI가 완료 보고서를 내면 기획자(Head)에게 확인을 자동 요청합니다. 기본으로 켜져 있습니다.</small>
                  </span>
                  <span className={`pill ${policy.a1 ? 'tone-done' : 'tone-muted'}`}>{policy.a1 ? '켜짐' : '꺼짐'}</span>
                </div>
              </>
            )}
          </div>
        </>
      )}


      {tab === 'security' && (
        <div className="card">
          <div className="ins-head">
            <span>{developerModeEnabled ? '민감 게이트 G-01~G-19' : '자동 안전 보호 규칙'}</span>
            <span>🔒 = 설정에서 끌 수 없음</span>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{developerModeEnabled ? '규칙 코드' : '번호'}</th>
                <th scope="col">보호 내용</th>
                <th scope="col">상태</th>
              </tr>
            </thead>
            <tbody>
              {(policy?.gates ?? []).map((g, index) => (
                <tr key={g.id}>
                  <td className="mono small">{developerModeEnabled ? g.id : `#${index + 1}`}</td>
                  <td className="small">{g.label}</td>
                  <td>
                    <label className="row small">
                      <input type="checkbox" className="check" checked={g.enabled} disabled aria-label={`${developerModeEnabled ? g.id : g.label} ${g.enabled ? '켜짐' : '꺼짐'}`} />
                      {g.locked ? <span className="lock">🔒 잠금</span> : <span className="lock">정책 파일에서 편집</span>}
                    </label>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {effectiveScope === 'project' && tab === 'project-mcp' && (
        // TASK-287(REQ-1 · DEC-424 · DEC-457): 부서별 외부 MCP 도구함(전원 기본 OFF · API 키 입력란 0건 · OS env boolean 배지만).
        <div className="card mcp-toolbox-settings" data-testid="mcp-toolbox-settings">
          {mcpNotice !== null && (
            <div className="v16-notice v16-notice--warn" role="status">
              {mcpNotice}
            </div>
          )}
          <McpToolboxPanel
            servers={mcpServers}
            departments={departments}
            onToggle={onMcpToggle}
            onBindingChange={onMcpBindingChange}
            onAddCustom={onMcpAddCustom}
            onRemoveCustom={onMcpRemoveCustom}
            onRequestOrgIntro={onRequestMcpOrgIntro}
            onTestConnection={onMcpTestConnection}
          />
        </div>
      )}

      {effectiveScope === 'project' && tab === 'project-plugins' && (
        <PluginManagerPanel
          key="project-plugins"
          plugins={managedPlugins.filter((item) => item.scope === 'project')}
          activeProjectPath={projectPath ?? null}
          activeProjectName={projectName ?? null}
          onScanPcPlugins={handleScanPcPlugins}
          onImportPcPlugins={handleImportPcPlugins}
          onInstallPlugin={handleInstallPlugin}
          onRequestHeadInstall={handleRequestPluginHeadInstall}
          onTogglePlugin={handleTogglePlugin}
          onMoveScope={handleMovePluginScope}
          onRemovePlugin={handleRemovePlugin}
        />
      )}

      {effectiveScope === 'project' && tab === 'project-dev' && (
        <DeveloperModePanel
          key={projectId}
          section="project"
          onOpenGlobalSecurity={() => selectTab('security')}
          {...devModePanelSharedProps}
        />
      )}

      {tab === 'system' && (
        <>
          <div className="card">
            <div className="ins-head">
              <span>공식 CLI · MinGit 진단</span>
              {!isRemote && <button type="button" className="link-btn" onClick={onOpenSetup}>
                첫 실행 진단 다시 열기
              </button>}
            </div>
            {isRemote ? (
              <div className="small muted">CLI·MinGit 진단은 메인 PC에서 확인해 주세요.</div>
            ) : diagnose === null ? (
              <div className="small muted">진단 결과가 없습니다.</div>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>도구</th>
                    <th>버전</th>
                    <th>상태</th>
                    <th>로그인</th>
                  </tr>
                </thead>
                <tbody>
                  {diagnose.tools.map((t) => (
                    <tr key={t.id}>
                      <td>{TOOL_NAME[t.id] ?? t.id}</td>
                      <td className="mono small">{t.version ?? '—'}</td>
                      <td>
                        <span className={`pill ${t.installed ? 'tone-done' : 'tone-muted'}`}>{t.installed ? (t.bundled ? '내장' : '설치됨') : '미설치'}</span>
                      </td>
                      <td className="small">{t.loggedIn === null ? '—' : t.loggedIn ? '로그인됨' : '로그인 필요'}</td>
                    </tr>
                  ))}
                  {diagnose.deepseek && (
                    <tr data-testid="deepseek-diagnose-row">
                      <td>DeepSeek (API 키)</td>
                      <td className="mono small">—</td>
                      <td>
                        <span className={`pill ${diagnose.deepseek.claudeInstalled ? 'tone-done' : 'tone-muted'}`}>{diagnose.deepseek.claudeInstalled ? 'Claude Code 있음' : 'Claude Code 필요'}</span>
                      </td>
                      <td className="small">{diagnose.deepseek.keyDetected ? '키 감지됨' : '키 없음'}</td>
                    </tr>
                  )}
                  {diagnose.grok && (
                    <tr data-testid="grok-diagnose-row">
                      <td>Grok Build (선택 · Head 대행·Body)</td>
                      <td className="mono small">{diagnose.grok.version ?? '—'}</td>
                      <td>
                        <span className={`pill ${diagnose.grok.installed ? 'tone-done' : 'tone-muted'}`}>{diagnose.grok.installed ? '설치됨' : '미설치'}</span>
                      </td>
                      <td className="small">공식 grok CLI에서 로그인</td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
          <div className="card">
            <div className="ins-head">
              <span>기본 저장 폴더</span>
            </div>
            <label className="label" htmlFor={`${id}-dir`}>
              새 프로젝트 기본 폴더
            </label>
            <div className="row">
              <input id={`${id}-dir`} className="input grow" value={projectsDir} onChange={(e) => setProjectsDir(e.target.value)} />
              <button
                type="button"
                className="btn btn-sm"
                disabled={projectsDir.trim() === '' || projectsDir === settings.defaultProjectsDir}
                onClick={() => void save({ defaultProjectsDir: projectsDir.trim() })}
              >
                저장
              </button>
            </div>
          </div>
          {!isRemote && <UpdateSettingsCard
            state={global.updateState ?? idleUpdateState()}
            installing={global.updateInstalling}
            onCheck={() => void global.checkForUpdates?.()}
            onDownload={() => void global.downloadUpdate?.()}
            onInstall={() => void global.installUpdate?.()}
            onOpenReleaseUrl={(url) => {
              if (!isAllowedReleaseUrl(url)) return;
              window.open(url, '_blank', 'noopener,noreferrer');
            }}
          />}
          <LocalAiPanel
            settings={settings.localAi}
            onSave={(localAi) => global.updateSettings({ localAi })}
          />
        </>
      )}
      {isRemote && (tab === 'helper' || tab === 'remote-host' || tab === 'remote-pc') && (
        <div className="card" role="status">
          <p className="small secondary">이 항목은 메인 PC에서 설정해 주세요. 이 PC의 설정은 왼쪽 레일의 ⚙ 버튼에서 열 수 있습니다.</p>
        </div>
      )}
      {tab === 'remote-host' && !isRemote && (
        <>
          <RemoteHostPanel
            config={remoteHostConfig}
            status={remoteHostStatusUi}
            projectId={projectId}
            pairingSession={remotePairing}
            devices={remoteHostDevices}
            onSaveConfig={handleSaveRemoteHostConfig}
            onRefreshStatus={refreshRemoteHostStatus}
            onStartPairing={handleStartRemotePairing}
            onCancelPairing={() => setRemotePairing(null)}
            onRevokeDevice={handleRevokeRemoteDevice}
            onSetDeviceTrustTier={handleSetDeviceTrustTier}
          />
          <RemoteTotpSettings />
          <AndroidDevToolsCard
            showAndroidDockButton={settings.showAndroidDockButton === true}
            onToggleAndroidDockButton={(next) => void save({ showAndroidDockButton: next })}
          />
        </>
      )}
      {tab === 'remote-pc' && !isRemote && (
        <PcToPcConnectPanel
          connectionState={remoteConnectionState}
          hostLabel={remoteHostLabel}
          remoteProjectCount={remoteProjectCount}
          submitting={remotePairingSubmitting}
          errorMessage={remotePairingError}
          onConnect={onSubmitRemotePairing}
          onDisconnect={onSwitchToLocal}
          paired={remotePaired}
          onReconnect={onReconnectRemote}
          onOpenHostSettings={() => selectTab('remote-host')}
        />
      )}
      {tab === 'plugins' && (
        <PluginManagerPanel
          key="global-plugins"
          plugins={managedPlugins.filter((item) => item.scope === 'global')}
          activeProjectPath={projectPath ?? null}
          activeProjectName={projectName ?? null}
          onScanPcPlugins={handleScanPcPlugins}
          onImportPcPlugins={handleImportPcPlugins}
          onInstallPlugin={handleInstallPlugin}
          onRequestHeadInstall={handleRequestPluginHeadInstall}
          onTogglePlugin={handleTogglePlugin}
          onMoveScope={handleMovePluginScope}
          onRemovePlugin={handleRemovePlugin}
        />
      )}
      {tab === 'labs' && (
        <>
          <div className="card" data-testid="labs-intro-banner">
            <p className="small secondary">
              실험 단계 기능들을 한곳에 모아 두었습니다. 충분히 검증되어 정식 기능으로 승격되면 각 정규 설정 목차로 이동합니다.
            </p>
          </div>
          {/* TASK-693(DEC-666): 실험실 — AI 커스텀 테마 스튜디오 (기본 OFF · 1/2/3안 단계별 스위치 · 즉시 복구) */}
          <div className="card" data-testid="custom-theme-lab-card">
            <div className="ins-head">
              <span>🧪 실험실 · AI 커스텀 테마 스튜디오 (기본 OFF)</span>
              <span className={`pill ${customThemeEnabled ? 'tone-done' : 'tone-muted'}`}>
                {customThemeEnabled ? (activeCustomTheme ? `켜짐 · ${activeCustomTheme.name}` : '켜짐') : '꺼짐'}
              </span>
            </div>
            <p className="small secondary">
              느낌 한 줄 또는 6구역 단계별 편집으로 색상·고급 CSS·레이아웃 배치를 커스텀합니다. 시스템 기능과 필수 구성 13종은 항상 유지됩니다.
            </p>
            <label className="toggle-row">
              <span>
                AI 커스텀 테마 스튜디오 켜기 (실험 기능 — 기본 꺼짐)
                <small>켜면 스튜디오 상단과 이 카드에서 테마 팝업을 열 수 있으며, Ctrl+Shift+Alt+R로 언제든 기본 테마로 즉시 복구할 수 있습니다.</small>
              </span>
              <input
                type="checkbox"
                className="check"
                aria-label="AI 커스텀 테마 스튜디오 활성화"
                aria-expanded={customThemeEnabled}
                checked={customThemeEnabled}
                onChange={(e) => {
                  const nextEnabled = e.target.checked;
                  setCustomThemeEnabled(nextEnabled);
                  setMessage({ tone: 'ok', text: `AI 커스텀 테마 스튜디오를 ${nextEnabled ? '켰습니다' : '껐습니다'}.` });
                }}
              />
            </label>
            {customThemeEnabled && (
              <div className="cth-lab-controls" data-testid="custom-theme-lab-controls">
                <div className="cth-lab-summary">
                  <span className="small secondary">
                    {activeCustomTheme
                      ? `적용 중: ${activeCustomTheme.name} (${activeCustomTheme.scope === 'global' ? '전체 클라이언트' : '현재 프로젝트 전용'})`
                      : '적용된 커스텀 테마 없음 (기본 테마 유지 중)'}
                  </span>
                  <div className="cth-lab-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-accent"
                      onClick={() => openThemeStudioModal()}
                    >
                      🎨 커스텀 테마 스튜디오 열기
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={customThemeStore.state.history.length === 0}
                      onClick={() => {
                        const result = undoCustomThemeChange();
                        setMessage({
                          tone: result.ok ? 'ok' : 'err',
                          text: result.ok ? '커스텀 테마를 이전 단계로 되돌렸습니다.' : result.error,
                        });
                      }}
                    >
                      1단계 되돌리기
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        resetAllCustomThemesNow();
                        setMessage({ tone: 'ok', text: '기본 테마로 즉시 복구했습니다.' });
                      }}
                    >
                      기본 테마로 즉시 복구
                    </button>
                  </div>
                </div>
                {!activeCustomTheme && (
                  <p className="small muted">스튜디오에서 테마를 먼저 적용하면 아래 단계별 스위치를 켤 수 있습니다.</p>
                )}
                <div className="cth-lab-tiers" role="group" aria-label="커스텀 테마 단계별 스위치">
                  <label className="cth-tier-check">
                    <input
                      type="checkbox"
                      className="check"
                      aria-label="색상 · 글꼴 테마 단계"
                      disabled={!activeCustomTheme}
                      checked={activeCustomTheme ? activeCustomTheme.enabledTiers.tokens : false}
                      onChange={(e) => toggleCustomThemeTier('tokens', e.target.checked)}
                    />
                    <span>색상 · 글꼴 테마</span>
                  </label>
                  <label className="cth-tier-check">
                    <input
                      type="checkbox"
                      className="check"
                      aria-label="고급 스타일(CSS) 단계"
                      disabled={!activeCustomTheme}
                      checked={activeCustomTheme ? activeCustomTheme.enabledTiers.customCss : false}
                      onChange={(e) => toggleCustomThemeTier('customCss', e.target.checked)}
                    />
                    <span>고급 스타일 (CSS)</span>
                  </label>
                  <label className="cth-tier-check">
                    <input
                      type="checkbox"
                      className="check"
                      aria-label="화면 배치 단계"
                      disabled={!activeCustomTheme}
                      checked={activeCustomTheme ? activeCustomTheme.enabledTiers.layout : false}
                      onChange={(e) => toggleCustomThemeTier('layout', e.target.checked)}
                    />
                    <span>화면 배치</span>
                  </label>
                </div>
              </div>
            )}
          </div>
          {/* C-02 3.21.0: 실험실 — 디자인·전문 용어 실시간 도우미 (기본 OFF · 9팩 아코디언) */}
          <div className="card" data-testid="design-lexicon-lab-card">
            <div className="ins-head">
              <span>🧪 실험실 · 디자인·전문 용어 실시간 도우미 (기본 OFF)</span>
              <span className={`pill ${designLexiconEnabled ? 'tone-done' : 'tone-muted'}`}>
                {designLexiconEnabled ? `켜짐 · ${designLexiconPacks.length}/${DESIGN_LEXICON_PACK_META.length}팩` : '꺼짐'}
              </span>
            </div>
            <p className="small secondary">
              채팅 입력 중 &apos;로딩&apos;·&apos;팝업&apos;·&apos;차트&apos; 같은 단어를 감지해 시각 예시와 정확한 전문 용어를 추천합니다. AI 토큰을 쓰지 않고 켠 분야만 기기 안에서 불러옵니다.
            </p>
            <label className="toggle-row">
              <span>
                디자인·전문 용어 실시간 도우미 켜기 (실험 기능 — 기본 꺼짐)
                <small>켜면 아래에서 사용할 분야 팩(최대 {DESIGN_LEXICON_PACK_META.length}팩 · {totalLexiconTerms}종)을 선택할 수 있으며 PC·태블릿·모바일에서 동기화됩니다.</small>
              </span>
              <input
                type="checkbox"
                className="check"
                aria-label="디자인·전문 용어 실시간 도우미 활성화"
                aria-expanded={designLexiconEnabled}
                aria-controls="pc-dlx-pack-accordion"
                checked={designLexiconEnabled}
                onChange={(e) => saveDesignLexiconEnabled(e.target.checked)}
              />
            </label>
            <DesignLexiconPackPicker
              id="pc-dlx-pack-accordion"
              open={designLexiconEnabled}
              selectedPacks={designLexiconPacks}
              variant="desktop"
              onChange={saveDesignLexiconPacks}
            />
          </div>
          {/* TASK-661(DEC-646): 실험실 — 대용량 파일 드라이브 백업 (기본 OFF · 켜면 상세 패널 펼침) */}
          <div className="card" data-testid="drive-backup-lab-card">
            <div className="ins-head">
              <span>🧪 실험실 · 대용량 파일 드라이브 백업 (기본 OFF)</span>
              <span className={`pill ${driveBackupEnabled ? 'tone-done' : 'tone-muted'}`}>{driveBackupEnabled ? '켜짐' : '꺼짐'}</span>
            </div>
            <p className="small secondary">
              프로젝트의 큰 파일을 PC 드라이브 폴더나 Google Drive로 백업·복원합니다. 꺼도 저장한 폴더·최소 크기·토큰 설정은 그대로 남습니다.
            </p>
            <label className="toggle-row">
              <span>대용량 파일 드라이브 백업 켜기 (실험 기능 — 기본 꺼짐)</span>
              <input
                type="checkbox"
                className="check"
                aria-label="대용량 파일 드라이브 백업 활성화"
                aria-expanded={driveBackupEnabled}
                checked={driveBackupEnabled}
                onChange={(e) => saveDriveBackupEnabled(e.target.checked)}
              />
            </label>
            {driveBackupEnabled && (
              <DriveBackupPanel embedded key={projectId} activeProjectId={projectId} settings={settings.driveBackup}
                save={driveBackup => global.updateSettings({ driveBackup })} />
            )}
          </div>
          {/* TASK-287(REQ-1 · DEC-457 · Q-290:2): Claude Code 실험 Code Mode 토글 — 기본 OFF, Claude에만 적용. */}
          <div className="card" data-testid="claude-code-mode-toggle">
            <div className="ins-head">
              <span>🧪 실험실 · Claude Code Mode (기본 OFF)</span>
              <span className={`pill ${claudeCodeMode ? 'tone-done' : 'tone-muted'}`}>{claudeCodeMode ? '켜짐' : '꺼짐'}</span>
            </div>
            <p className="small secondary">
              Claude 도구 호출 토큰을 아끼는 실험 기능입니다. 기본은 꺼짐이며, 켜도 다음에 새로 시작하는 Claude 세션부터 적용됩니다. DeepSeek·Gemini·Codex 등 다른 AI에는 적용되지 않습니다.
            </p>
            <label className="toggle-row">
              <span>
                Claude Code Mode 켜기 (실험 기능 — 기본 꺼짐)
                <small>켜면 Claude 자식 프로세스에 실험 플래그(CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1)를 넘깁니다. 문제가 생기면 다시 끄면 됩니다.</small>
              </span>
              <input
                type="checkbox"
                className="check"
                aria-label="Claude Code Mode 활성화"
                checked={claudeCodeMode}
                onChange={(e) => saveClaudeCodeMode(e.target.checked)}
              />
            </label>
          </div>
        </>
      )}
      {effectiveScope === 'project' && tab === 'project-activity' && <ActivityView key={projectId} projectId={projectId} />}
      <Suspense key={tab} fallback={<p className="small muted" role="status">사용 가이드를 불러오는 중입니다.</p>}>
        {tab === 'guide' && <GuideView embedded />}
      </Suspense>
        </section>
      </div>
      {localCustomPermModalOpen && (
        <CustomPermissionModal
          profile={projectCustomPermissionProfile}
          onCancel={() => setLocalCustomPermModalOpen(false)}
          onSave={(profile) => {
            setLocalCustomPermModalOpen(false);
            commitProjectPermission('custom', {
              customPermissionProfile: profile,
              allowHighCostAutoDispatch: profile.grants['ai-high-cost-dispatch'] === true,
            });
          }}
        />
      )}
    </div>
  );
}
