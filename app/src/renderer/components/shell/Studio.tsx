/**
 * 4-Zone 지휘실: ① 프로젝트 레일(우클릭 관리 · 하단 ⚙) ② 부서·세션 사이드바(🏢 오피스 버튼)
 * ③ 메인 무대(2D 픽셀 오피스 · 네이티브 대화 1분할/2분할 + Score Strip · 6탭 전역 설정)
 * ④ 오른쪽 인스펙터(배정 컨펌 · 봇 정보) ↔ 라이브러리. 민감 승인함은 오른쪽 서랍.
 * START.md 킥오프는 메인 프로세스가 보낸다(C-07 KICKOFF_RULE). 지휘실은 기록(origin 'kickoff')으로 전송 여부만 읽는다.
 */

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { AiStroIpcBridge, BotConditionTier, ComputerUseStatePayload, ProjectSummary, SetupDiagnoseResult, SetupToolId } from '../../../../contracts/ipc-channels';
import type { ChatPermissionMode, CustomPermissionProfile } from '../../../../contracts/protocol-engine';
import { PREVIEW_EXTENSIONS, PREVIEW_KINDS, type PreviewSource } from '../../../../contracts/preview-viewer';
import { CLI_LABEL, errorText, IpcProvider, useIpc, useIsRemoteIpc } from '../../data/bridge';
import { useGlobal } from '../../data/useGlobal';
import type { BgStatusMap } from '../../logic/bg-status';
import type { GlobalData } from '../../data/useGlobal';
import { useReportBubbles } from '../../data/useReportBubbles';
import { useActiveLedger } from '../../data/reportLedger';
import { hasOpenSensitiveGate, useStableHandlers, useStudio, type QueuedMessage, type SkydiveDecision } from '../../data/useStudio';
import { shouldShowAndroidDockButton, type AndroidDockVisibilityInput } from '../../logic/android-dock-visibility';
import { canSwitchSurface, emptyChatView, kickoffSent, type ChatView, type ChatViewItem } from '../../logic/chat-stream';
import { needsHighCostConsent, type DispatchRole } from '../../logic/dispatch';
import { aiToCli, cliToAi, type AiKey } from '../../logic/wizard';
import { conditionOf, isWorking, remainingPctOf, type OfficeZone } from '../../logic/office';
import {
  parsePreviewLinks,
  previewAutoOpenKey,
  previewReadErrorText,
  PREVIEW_AUTO_OPEN_STORAGE_KEY,
  sourceLabel,
  shouldAutoOpenPreview,
} from '../../logic/preview-links';
import { buildHeadUiSettingsPatch, describeHeadUiAction, headUiActionKey, HEAD_UI_ACTION_STORAGE_KEY, parseHeadUiAction } from '../../logic/head-ui-actions';
import { effectivePlans, type ProjectManageTabId } from '../../logic/project-manage';
import { isImportedProject } from '../../logic/project-transfer';
import { createAwayReturnSignal, formatAwayStatusText, resolveAwayMode, toggleAwayMode } from '../../logic/away';
import { buildProgressReportRequest } from '../../logic/progress-report';
import { sanitizeDisplayText, SESSION_STATE_VIEW, type Tone } from '../../logic/readable';
import type { SlotUse } from '../../logic/roles';
import { deepseekLine, resolveGlobalPlans } from '../../logic/quota';
import { formatBotTaskLine } from '../../logic/task-lifecycle';
import type { AwayScreensaverBotPopupData, AwayScreensaverBotStatusTone } from '../office/AwayScreensaverShell';
import {
  isAllowedReleaseUrl,
  resolveExperimentalDesignLexicon,
  resolveExperimentalDesignLexiconPacks,
  skydivePendingReasonText,
  defaultSettingsTab,
  GLOBAL_SETTINGS_TABS,
  PROJECT_SETTINGS_TABS,
  type SettingsScope,
  type SettingsTabId,
} from '../../logic/settings';
import { CustomPermissionModal } from '../common/CustomPermissionModal';
import { PermissionModeDropdown } from '../common/PermissionModeDropdown';
import { ZoneErrorBoundary } from '../common/ZoneErrorBoundary';
import { reconcileStage, selectStageSession, stageKey, stagePlacements, type StageSlot } from '../../logic/stage';
import type { ThemeName } from '../../logic/tokens';
import { fileSource } from '../../preview/registry';
import { RoleFailoverSwitchContext } from './RoleFailoverBanner';
import { DevModeBadge } from '../dev-mode';
import { RoleProposalCard, type DecideProposal, type RestructureApplyInput } from '../project/RoleProposalCard';
import '../../styles/v201-beta-features.css';
import '../../styles/v260-custom-theme.css';
import { useCustomThemeRuntime } from '../custom-theme/useCustomThemeRuntime';
import type { PermissionModeLike } from '../../logic/custom-theme';
import { SessionStage, resolveSessionPermissionMode } from '../session/SessionStage';
import { UpdateBanner } from './UpdateBanner';
import { ComputerUseOverlay } from '../computer-use/ComputerUseOverlay';
import { ComputerUseBanner } from './ComputerUseBanner';
import { ComputerUseGrantModal, computerUseRequestKey, shouldShowComputerUseGrantModal } from './ComputerUseGrantModal';
import type { ApprovalCenterFilter } from '../views/ApprovalCenterView';
import { buildConfirmBoardItems } from '../../logic/office-confirm-board';
import { pctClass } from '../../logic/gauge';
import { resolveAppLanguage } from '../../logic/i18n';
import { Inspector } from './Inspector';
import { OrgSidebar, type StudioView } from './OrgSidebar';
import { ProjectRail } from './ProjectRail';
import type { RemotePairingSubmitPayload } from '../remote/RemoteConnectModal';
import type { RemoteConnectionState } from '../../remote/remote-bridge';
import { ComposerMentionContext, LastUserMessageContext, type ComposerMentionContextValue } from '../session/Composer';
import { buildDeptMentionCandidates } from '../../logic/dept-mention';
import { buildMcpOrgIntroPrompt } from '../../logic/mcp-org-intro';
import type { McpDeptOption, McpToolServer } from '../settings/McpToolboxPanel';
import {
  isEditableElement,
  loadZoomLevel,
  matchGlobalShortcut,
  nextZoomLevel,
  saveZoomLevel,
  zoomClass,
  type GlobalShortcutAction,
  type ZoomLevel,
} from '../../logic/shortcuts';
import {
  INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  loadPanelCollapsed,
  matchPanelShortcut,
  savePanelCollapsed,
} from '../../logic/panel-collapse';
import {
  RIGHT_PANE_BOUNDS,
  buildRightPaneWidthCss,
  clampRightPaneWidth,
  clearRightPaneWidth,
  loadRightPaneWidth,
  saveRightPaneWidth,
  stepRightPaneWidth,
  type RightPaneMode,
} from '../../logic/pane-resize';

interface Props {
  readonly projects: readonly ProjectSummary[];
  readonly activeId: string | null;
  readonly theme: ThemeName;
  readonly diagnose: SetupDiagnoseResult | null;
  readonly global: GlobalData;
  readonly onTheme: (t: ThemeName) => void;
  readonly onSelectProject: (id: string) => void;
  readonly onCreateProject: () => void;
  readonly onOpenSetup: () => void;
  readonly onDiagnosed?: (r: SetupDiagnoseResult) => void;
  readonly onOpenProjectWizard?: (mode: 'create' | 'import') => void;
  readonly onProjectUpdated: (p: ProjectSummary) => void;
  readonly onProjectDeleted: (projectId: string) => void;
  /** 전체 화면 대화상자가 떠 있으면 true → 배경 지휘실 전체를 inert로 막는다. */
  readonly inert?: boolean;
  /** 방금 생성한 프로젝트의 초기 셋업 팝업 정보(완료 전까지 배경 블러·차단). */
  readonly pendingSetup?: { readonly projectId: string; readonly topic: string } | null;
  readonly onFinishPendingSetup?: () => void;
  /** TASK-680(DEC-656): 지금 보는 화면. 연결(페어링) 유지 여부와 별개다. */
  readonly workspaceMode?: 'local' | 'remote';
  readonly onToggleWorkspaceMode?: () => void;
  /** 원격 PC의 프로젝트. 원격 화면의 레일에만 그린다. */
  readonly remoteProjects?: readonly ProjectSummary[];
  readonly onSelectRemoteProject?: (id: string) => void;
  readonly onReorderRemoteProjects?: (orderedIds: readonly string[]) => void;
  /** 원격 지휘실의 백그라운드 현황을 타이틀바에 전달한다. */
  readonly onRemoteBgStatus?: (map: BgStatusMap) => void;
  readonly activeRemoteProject?: ProjectSummary;
  /** TASK-679: 원격 PC 브리지. 있고 원격 프로젝트를 골랐으면 그 PC의 4-Zone 지휘실을 띄운다. */
  readonly remoteIpc?: AiStroIpcBridge | null;
  readonly onRemoteProjectUpdated?: (p: ProjectSummary) => void;
  readonly onRemoteProjectDeleted?: (projectId: string) => void;
  readonly onReorderProjects?: (orderedIds: readonly string[]) => void;
  /** TASK-676(DEC-653): PC ↔ PC 원격 연결 클라이언트 상태·제어 콜백(로컬 모드에서도 항상 전달). */
  readonly remoteConnectionState?: RemoteConnectionState;
  readonly remoteHostLabel?: string | null;
  readonly remotePairingSubmitting?: boolean;
  readonly remotePairingError?: string | null;
  readonly onSubmitRemotePairing?: (payload: RemotePairingSubmitPayload) => void | Promise<void>;
  readonly onSwitchToLocal?: () => void;
  /** TASK-729: 페어링이 유지되는 동안 끊김·재연결 중에도 좌측 PC 버튼과 재연결 콜백을 남긴다. */
  readonly remotePaired?: boolean;
  readonly onReconnectRemote?: () => void | Promise<void>;
  /** UX-A21: 원격 브리지 resync-required 수신 시 재동기화 시퀀스. */
  readonly remoteResyncSeq?: number;
  /** UX-C25 · UX-G22: 첫 실행 도우미 또는 TitleBar [?]에서 요청한 초기 설정 탭. */
  readonly initialSettingsTab?: SettingsTabId | null;
  readonly onConsumeInitialSettingsTab?: () => void;
  readonly helpRequestSeq?: number;
  readonly onCancelInstall?: (tool?: SetupToolId) => void;
  readonly onOpenRemotePcConnect?: () => void;
}

/** 렌더마다 새 배열·객체를 만들지 않게 하는 빈 기본값(SessionStage memo 유지). */
const EMPTY_STAGE_VIEW = emptyChatView();
const EMPTY_QUEUED: readonly QueuedMessage[] = [];

/** 확인함·자동 프리뷰 계산이 읽는 항목: 사용자 메시지·승인·턴 종료·작성이 끝난 답변. */
const isSettledItem = (item: ChatViewItem): boolean =>
  item.kind === 'user' || item.kind === 'approval' || item.kind === 'turn-end' || (item.kind === 'assistant' && !item.streaming);

function sameSettledView(prev: ChatView, next: ChatView): boolean {
  if (prev === next) return true;
  if (prev.exited !== next.exited || (prev.state === 'EXITED') !== (next.state === 'EXITED') || prev.peerReplies !== next.peerReplies) return false;
  const before = prev.items.filter(isSettledItem);
  const after = next.items.filter(isSettledItem);
  return before.length === after.length && before.every((item, i) => item === after[i]);
}

/** TASK-731(GM05): 작성 중인 답변만 늘어났으면 이전 `chats` 참조를 유지해 확인함·자동 프리뷰 계산을 건너뛴다. */
export function keepSettledChats(prev: Readonly<Record<string, ChatView>>, next: Readonly<Record<string, ChatView>>): Readonly<Record<string, ChatView>> {
  const keys = Object.keys(next);
  return keys.length === Object.keys(prev).length
    && keys.every((key) => prev[key] !== undefined && sameSettledView(prev[key], next[key]!)) ? prev : next;
}

/** TASK-194(DEC-271 · REQ-2) · TASK-396(REQ-3): 대형 뷰·모달은 React.lazy로 지연 로드해 메인 번들을 <500 kB로 분할한다. */
const OfficeView = lazy(() => import('../office/OfficeView').then((m) => ({ default: m.OfficeView })));
const SettingsView = lazy(() => import('../views/SettingsView').then((m) => ({ default: m.SettingsView })));
const PcToPcConnectPanel = lazy(() => import('../remote/PcToPcConnectPanel').then((m) => ({ default: m.PcToPcConnectPanel })));
const PreviewPane = lazy(() => import('../preview/PreviewPane').then((m) => ({ default: m.PreviewPane })));
const AndroidEmulatorDock = lazy(() => import('../android/AndroidEmulatorDock').then((m) => ({ default: m.AndroidEmulatorDock })));
const WorkTreeView = lazy(() => import('../worktree/WorkTreeView').then((m) => ({ default: m.WorkTreeView })));
const ApprovalCenterView = lazy(() => import('../views/ApprovalCenterView').then((m) => ({ default: m.ApprovalCenterView })));
const SetupSessionView = lazy(() => import('../setup/SetupSessionView').then((m) => ({ default: m.SetupSessionView })));
const ProjectSetupModal = lazy(() => import('../setup/ProjectSetupModal').then((m) => ({ default: m.ProjectSetupModal })));
const ProjectManageModal = lazy(() => import('../project/ProjectManageModal').then((m) => ({ default: m.ProjectManageModal })));
const AddRoleModal = lazy(() => import('../project/AddRoleModal').then((m) => ({ default: m.AddRoleModal })));
const RetireRoleDialog = lazy(() => import('../project/RetireRoleDialog').then((m) => ({ default: m.RetireRoleDialog })));
const ManualFailoverModal = lazy(() => import('./ManualFailoverModal').then((m) => ({ default: m.ManualFailoverModal })));
const RoleProposalModal = lazy(() => import('../project/RoleProposalModal').then((m) => ({ default: m.RoleProposalModal })));
const ShortcutHelpModal = lazy(() => import('../common/ShortcutHelpModal').then((m) => ({ default: m.ShortcutHelpModal })));
const ShutdownModal = lazy(() => import('./ShutdownModal').then((m) => ({ default: m.ShutdownModal })));
const FullAccessConfirmModal = lazy(() => import('./FullAccessConfirmModal').then((m) => ({ default: m.FullAccessConfirmModal })));
const NetworkStatusModal = lazy(() => import('./NetworkStatusModal').then((m) => ({ default: m.NetworkStatusModal })));
const AwayScreensaverShell = lazy(() => import('../office/AwayScreensaverShell').then((m) => ({ default: m.AwayScreensaverShell })));
const BotInspector = lazy(() => import('../office/BotInspector').then((m) => ({ default: m.BotInspector })));
const ClientSetupHelperView = lazy(() => import('../setup/ClientSetupHelperView').then((m) => ({ default: m.ClientSetupHelperView })));
const ThemeStudioModal = lazy(() => import('../custom-theme/ThemeStudioModal').then((m) => ({ default: m.ThemeStudioModal })));

function readNavigatorOnlineLocal(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

function hasUnseenProposalLocal(proposals: readonly { readonly proposalId: string }[], dismissedIds: ReadonlySet<string>): boolean {
  return proposals.some((p) => !dismissedIds.has(p.proposalId));
}

function shouldShowAwayScreensaverLocal(
  awayActive: boolean,
  hasProject: boolean,
  showSetupSession: boolean,
  dismissedTemporarily: boolean,
  manualOpen = false,
): boolean {
  return awayActive && hasProject && (manualOpen || !showSetupSession) && !dismissedTemporarily;
}

/** TASK-745 (`SEC-GM11`): localStorage 키 세트(자동 프리뷰 · Head UI 액션) 최대 보관 건수(LRU). */
export const STUDIO_STORAGE_KEY_LRU_LIMIT = 500;

/** 문자열 필터와 최근 N건(기본 500건) LRU 상한을 적용해 저장된 문자열 키 집합을 읽는다. */
export function parseBoundedStringKeySet(raw: string | null, limit = STUDIO_STORAGE_KEY_LRU_LIMIT): Set<string> {
  if (raw === null || raw === '') return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const strings = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
    return new Set(strings.slice(-limit));
  } catch {
    return new Set();
  }
}

/** 키를 최근 사용(LRU 말미)으로 기록하고 상한(기본 500건)을 초과한 가장 오래된 항목을 제거한다. */
export function recordBoundedStringKey(seen: Set<string>, key: string, limit = STUDIO_STORAGE_KEY_LRU_LIMIT): boolean {
  if (seen.has(key)) {
    // LRU 순서 갱신
    seen.delete(key);
    seen.add(key);
    return false;
  }
  seen.add(key);
  while (seen.size > limit) {
    const oldest = seen.values().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
  return true;
}

/** 키 집합을 최근 N건(기본 500건)으로 절단해 JSON 문자열로 직렬화한다. */
export function serializeBoundedStringKeySet(seen: ReadonlySet<string>, limit = STUDIO_STORAGE_KEY_LRU_LIMIT): string {
  return JSON.stringify([...seen].slice(-limit));
}

/** TASK-194-R1(DEC-275): 표시 헬퍼는 `logic/preview-links.ts`를 쓴다(PreviewPane 정적 참조 0). */
const LAZY_FALLBACK = <div className="lazy-loading small muted">화면 불러오는 중…</div>;

/** TASK-679: 원격 화면의 Set-UP 설치 버튼이 이 PC에 설치하지 않도록 거절한다. */
function rejectRemoteInstall(): Promise<never> {
  return Promise.reject(new Error('개발 도구 설치는 메인 PC에서 해 주세요.'));
}
const REMOTE_SETUP_INSTALLS = {
  onInstallAndroidSdk: rejectRemoteInstall,
  onInstallAndroidEmulator: rejectRemoteInstall,
  onWarmupMcp: rejectRemoteInstall,
};

/** DEC-73: 0은 "상한 없음"(C-04 `queueCapPerBody` 기본값). 1 이상이면 Cap n/상한으로 표시한다. */
const QUEUE_CAP = 0;
const CLIS: readonly CliId[] = ['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok'];

const STUDIO_VIEW_LABEL: Readonly<Record<StudioView, string>> = {
  office: '오피스',
  session: '채팅',
  worktree: '작업 트리',
  approvals: '통합 컨펌함',
  settings: '환경설정',
  guide: '사용 가이드',
};

export interface ProjectHeaderBarProps {
  readonly projectName: string;
  readonly viewLabel?: string;
  readonly onOpenDeveloperMode?: () => void;
  readonly deepResearchMode?: boolean;
  readonly effectiveProjectPermissionMode: ChatPermissionMode | null | undefined;
  readonly defaultPermissionMode: ChatPermissionMode | null | undefined;
  readonly customPermissionProfile?: CustomPermissionProfile | null;
  readonly hasFullAccess: boolean;
  readonly awayActive: boolean;
  readonly disabled?: boolean;
  /** TASK-527: 우측 Android 화면 도킹 열림 상태와 토글. 콜백이 없으면 버튼을 그리지 않는다. */
  readonly emulatorDockOpen?: boolean;
  readonly onToggleEmulatorDock?: () => void;
  /** TASK-693: 실험실 AI 커스텀 테마 빠른 열기 및 긴급 기본 복구 버튼. */
  readonly customThemeEnabled?: boolean;
  readonly customThemeActive?: boolean;
  readonly onOpenThemeStudio?: () => void;
  readonly onEmergencyResetTheme?: () => void;
  readonly onSelectMode: (mode: ChatPermissionMode) => void;
  readonly onRequestEditCustom?: () => void;
  readonly onRequestFullAccess: () => void;
  readonly onDowngradeToProactive: () => void;
}

/**
 * TASK-337(DEC-495 · Q-320: 1안) · TASK-720(DEC-675): 프로젝트 최상단 헤더 바 — 어느 화면에서나
 * 프로젝트 전체 권한을 `PermissionModeDropdown`(인라인 `⚙` 포함)으로 제어한다.
 */
export function ProjectHeaderBar({
  projectName,
  viewLabel,
  onOpenDeveloperMode,
  deepResearchMode = false,
  effectiveProjectPermissionMode,
  defaultPermissionMode,
  customPermissionProfile = null,
  hasFullAccess,
  awayActive,
  disabled = false,
  emulatorDockOpen = false,
  onToggleEmulatorDock,
  customThemeEnabled = false,
  customThemeActive = false,
  onOpenThemeStudio,
  onEmergencyResetTheme,
  onSelectMode,
  onRequestEditCustom,
  onRequestFullAccess,
  onDowngradeToProactive,
}: ProjectHeaderBarProps) {
  const permission = resolveSessionPermissionMode(null, effectiveProjectPermissionMode, defaultPermissionMode);
  const permissionTitle =
    permission.source === 'project'
      ? '이 프로젝트의 모든 AI 세션에 유지됨'
      : permission.source === 'global'
        ? '전역 기본 권한 적용 중'
        : undefined;

  return (
    <header className="v18-project-header" aria-label="프로젝트 상단 헤더">
      <div className="v18-project-header-id">
        <strong className="v18-project-header-name">{projectName}</strong>
        {viewLabel && <span className="v18-project-header-view">{viewLabel}</span>}
        {onOpenDeveloperMode && <DevModeBadge enabled onClick={onOpenDeveloperMode} />}
        {deepResearchMode && (
          <span
            className="deep-research-badge"
            role="status"
            title="딥리서치 자료조사 모드 활성 중 · 5단계 원문 교차 검증 프로토콜 적용"
          >
            🔍 딥리서치 ON
          </span>
        )}
      </div>

      <div className="v18-project-header-perm">
        {customThemeEnabled && customThemeActive && onEmergencyResetTheme && (
          <button
            id="aistro-theme-emergency-reset"
            type="button"
            className="btn btn-sm"
            data-essential-ui="theme-emergency-reset"
            data-theme-safety-guard="true"
            title="커스텀 테마를 즉시 해제하고 기본 테마로 복구합니다 (Ctrl+Shift+Alt+R)"
            onClick={onEmergencyResetTheme}
          >
            기본 테마 복구
          </button>
        )}
        {customThemeEnabled && onOpenThemeStudio && (
          <button
            type="button"
            className="btn btn-sm cth-header-trigger"
            data-testid="studio-open-theme-studio"
            title="AI 커스텀 테마 스튜디오 열기"
            onClick={onOpenThemeStudio}
          >
            🎨 테마
          </button>
        )}
        {onToggleEmulatorDock && (
          <button type="button" className="btn btn-sm" aria-pressed={emulatorDockOpen} title="오른쪽에 Android 에뮬레이터·USB 폰 화면을 엽니다" onClick={onToggleEmulatorDock}>
            📱 Android 화면
          </button>
        )}
        {hasFullAccess && (
          <>
            <span
              className="v17-fa-badge v17-fa-badge--danger"
              role="status"
              title={awayActive ? '자리비움 중에도 전체 권한이 유지됩니다. 필요하면 [안전 심사로 내리기]로 복귀하세요.' : undefined}
            >
              {awayActive ? '⚠ 전체 권한 · 자리비움 유지' : '⚠ 전체 권한'}
            </span>
            <button
              type="button"
              className="btn btn-sm v18-fa-downgrade-btn"
              disabled={disabled}
              title="클릭하면 이 프로젝트 전체를 즉시 AI 안전 심사로 복귀합니다"
              onClick={onDowngradeToProactive}
            >
              안전 심사로 내리기
            </button>
          </>
        )}
        <span className="v18-proj-perm-label" id="project-permission-mode-label" title={permissionTitle}>
          프로젝트 권한
        </span>
        <PermissionModeDropdown
          mode={permission.mode}
          customProfile={customPermissionProfile}
          onSelectMode={(nextMode) => {
            if (disabled) return;
            if (nextMode === 'full-access' && permission.mode !== 'full-access') {
              onRequestFullAccess();
              return;
            }
            onSelectMode(nextMode);
          }}
          onRequestEditCustom={() => {
            if (!disabled) onRequestEditCustom?.();
          }}
        />
      </div>
    </header>
  );
}
interface AutoPreviewCandidate {
  readonly sessionKey: string;
  readonly turnId: string;
  readonly path: string;
}

function kindOfPath(path: string): PreviewSource['kind'] | null {
  const lower = path.toLowerCase();
  return PREVIEW_KINDS.find((k) => PREVIEW_EXTENSIONS[k].some((ext) => lower.endsWith(ext))) ?? null;
}

/** TASK-544(DEC-581): 설정창을 열지 않아도 라이브 확인·개입 후 재개를 누를 수 있는 스튜디오 상단 배너. */
export function SkydiveAttentionBanner({ state, estop, busy, onConfirm }: {
  readonly state: ComputerUseStatePayload;
  readonly estop: boolean;
  readonly busy: boolean;
  readonly onConfirm: (decision: SkydiveDecision) => void;
}) {
  const skydive = state.skydive;
  if (!skydive || estop || skydive.mode === 'stopped') return null;
  if (skydive.humanOverridden) {
    return (
      <div className="v21-skydive-banner" role="alert">
        <strong>사용자 조작을 감지해 AI 제어를 일시정지했습니다</strong>
        <div className="v21-skydive-actions">
          <button type="button" className="btn btn-accent btn-sm" disabled={busy} onClick={() => onConfirm('resume-after-override')}>
            AI 제어 다시 이어가기
          </button>
        </div>
      </div>
    );
  }
  if (skydive.mode !== 'awaiting-initial-confirm') return null;
  const reason = skydivePendingReasonText(skydive.pendingReason);
  return (
    <div className="v21-skydive-banner" role="alert">
      <strong>라이브 모드를 시작할까요?</strong>
      <p>이 세션에서는 한 번만 확인하며, 마우스를 움직이거나 E-STOP을 누르면 즉시 중단됩니다.</p>
      {reason !== null ? <p className="v21-skydive-note">요청 이유: {reason}</p> : null}
      <div className="v21-skydive-actions">
        <button type="button" className="btn btn-accent btn-sm" disabled={busy} onClick={() => onConfirm('confirm-live')}>
          라이브 모드로 진행 (세션 1회 확인)
        </button>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onConfirm('fallback-diff')}>
          절약형 Diff로 유지
        </button>
      </div>
    </div>
  );
}

export interface RightPaneResizerProps {
  readonly mode: RightPaneMode;
  readonly width: number | null;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onDoubleClick: () => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

/** TASK-567: 가운데 스테이지와 우측 패널 경계면 드래그 리사이즈 핸들(인라인 style 0건). */
export function RightPaneResizer({ mode, width, onPointerDown, onDoubleClick, onKeyDown }: RightPaneResizerProps) {
  const bounds = RIGHT_PANE_BOUNDS[mode];
  const valueNow = Math.round(width ?? bounds.defaultWidth);
  return (
    <div
      className="pane-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="우측 패널 너비 조절"
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={valueNow}
      tabIndex={0}
      title="드래그해 너비 조절 · 더블클릭으로 초기화"
      data-pane-mode={mode}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
    />
  );
}

/** TASK-679: 원격 화면에서 ⚙을 누르면 로컬 화면으로 바꾸고 이 PC의 설정을 연다. */
export interface LocalStudioRequest {
  readonly kind: 'settings';
  readonly tab?: SettingsTabId;
}

interface LocalStudioProps extends Props {
  /** 원격 PC의 지휘실일 때만 있다. */
  readonly onOpenLocalSettings?: () => void;
  readonly localRequest?: LocalStudioRequest | null;
  readonly onLocalRequestHandled?: () => void;
}

export function Studio(props: Props) {
  const [localRequest, setLocalRequest] = useState<LocalStudioRequest | null>(null);
  const clearLocalRequest = useCallback(() => setLocalRequest(null), []);
  const openLocalSettings = () => {
    setLocalRequest({ kind: 'settings' });
    props.onToggleWorkspaceMode?.();
  };
  const remoteMode = props.workspaceMode === 'remote';
  const { activeRemoteProject, remoteIpc } = props;
  if (remoteMode && activeRemoteProject && remoteIpc) {
    return (
      <IpcProvider value={remoteIpc} isRemote>
        <RemoteStudioShell key={activeRemoteProject.id} {...props} activeRemoteProject={activeRemoteProject} onOpenLocalSettings={openLocalSettings} />
      </IpcProvider>
    );
  }
  if (!remoteMode && props.activeId !== null) {
    return <LocalStudio {...props} localRequest={localRequest} onLocalRequestHandled={clearLocalRequest} />;
  }
  return <RemoteOnlyStudio {...props} onOpenLocalSettings={openLocalSettings} localRequest={localRequest} onLocalRequestHandled={clearLocalRequest} />;
}

/** 콜백이 없을 때 쓰는 고정 참조(useStudio 효과가 렌더마다 다시 돌지 않게 한다). */
function ignoreRemoteProjectChange(): void {}

/** 원격 PC의 프로젝트를 로컬과 같은 지휘실로 띄운다. 설정·한도는 원격 PC 값이고 테마만 이 PC 것이다. */
function RemoteStudioShell(props: LocalStudioProps & { readonly activeRemoteProject: ProjectSummary }) {
  const remoteGlobal = useGlobal();
  const project = props.activeRemoteProject;
  const { onRemoteBgStatus } = props;
  useEffect(() => {
    onRemoteBgStatus?.(remoteGlobal.bgStatusMap);
  }, [onRemoteBgStatus, remoteGlobal.bgStatusMap]);
  return (
    <LocalStudio
      {...props}
      projects={props.remoteProjects?.length ? props.remoteProjects : [project]}
      activeId={project.id}
      global={remoteGlobal}
      pendingSetup={null}
      onSelectProject={props.onSelectRemoteProject ?? ignoreRemoteProjectChange}
      onReorderProjects={props.onReorderRemoteProjects}
      onProjectUpdated={props.onRemoteProjectUpdated ?? ignoreRemoteProjectChange}
      onProjectDeleted={props.onRemoteProjectDeleted ?? ignoreRemoteProjectChange}
    />
  );
}

/** 원격 연결 대기·원격 프로젝트 없음·로컬 프로젝트 0개일 때의 레일 + 안내 화면 (UX-G01). */
function RemoteOnlyStudio(props: LocalStudioProps) {
  const { localRequest, onLocalRequestHandled, initialSettingsTab, onConsumeInitialSettingsTab, helpRequestSeq } = props;
  const remoteMode = props.workspaceMode === 'remote';
  const connected = props.remoteConnectionState?.status === 'connected';
  const [globalSettingsOpen, setGlobalSettingsOpen] = useState(
    () => localRequest?.kind === 'settings' || Boolean(initialSettingsTab),
  );
  const [globalSettingsTab, setGlobalSettingsTab] = useState<SettingsTabId>(
    () => initialSettingsTab ?? localRequest?.tab ?? 'quota',
  );
  const [globalSettingsSeq, setGlobalSettingsSeq] = useState(0);
  const prevHelpSeqRef = useRef(helpRequestSeq ?? 0);

  useEffect(() => {
    if (!localRequest || remoteMode || props.projects.length > 0) return;
    setGlobalSettingsTab(localRequest.tab ?? 'quota');
    setGlobalSettingsOpen(true);
    setGlobalSettingsSeq((s) => s + 1);
    onLocalRequestHandled?.();
  }, [localRequest, onLocalRequestHandled, props.projects.length, remoteMode]);

  useEffect(() => {
    if (!initialSettingsTab) return;
    setGlobalSettingsTab(initialSettingsTab);
    setGlobalSettingsOpen(true);
    setGlobalSettingsSeq((s) => s + 1);
    onConsumeInitialSettingsTab?.();
  }, [initialSettingsTab, onConsumeInitialSettingsTab]);

  useEffect(() => {
    const seq = helpRequestSeq ?? 0;
    if (seq === prevHelpSeqRef.current) return;
    prevHelpSeqRef.current = seq;
    setGlobalSettingsTab('guide');
    setGlobalSettingsOpen(true);
    setGlobalSettingsSeq((s) => s + 1);
  }, [helpRequestSeq]);

  const openGlobalSettings = (tab: SettingsTabId = 'quota') => {
    setGlobalSettingsTab(tab);
    setGlobalSettingsOpen(true);
    setGlobalSettingsSeq((s) => s + 1);
  };

  return (
    <div className="studio-shell v201-remote-workspace" inert={props.inert}>
      <ProjectRail
        projects={remoteMode ? (props.remoteProjects ?? []) : props.projects}
        activeId={null}
        pendingCount={0}
        bgStatusMap={remoteMode ? {} : props.global.bgStatusMap}
        lang={resolveAppLanguage(props.global.settings.language)}
        onSelect={(id) => {
          setGlobalSettingsOpen(false);
          if (remoteMode) props.onSelectRemoteProject?.(id);
          else props.onSelectProject(id);
        }}
        onCreate={props.onCreateProject}
        onManage={() => undefined}
        onReorderProjects={remoteMode ? props.onReorderRemoteProjects : props.onReorderProjects}
        onSettings={() => {
          if (props.projects.length === 0) {
            setGlobalSettingsTab('quota');
            setGlobalSettingsSeq((s) => s + 1);
            setGlobalSettingsOpen((prev) => !prev);
          } else if (remoteMode) {
            props.onOpenLocalSettings?.();
          } else {
            openGlobalSettings('quota');
          }
        }}
        settingsActive={globalSettingsOpen}
        showRemoteModeToggle={connected || remoteMode || props.remotePaired === true}
        workspaceMode={props.workspaceMode}
        onToggleWorkspaceMode={() => {
          setGlobalSettingsOpen(false);
          props.onToggleWorkspaceMode?.();
        }}
        remoteConnected={connected}
      />
      {globalSettingsOpen ? (
        <main className="inset-canvas full-wide">
          <div className="stage-main">
            <Suspense fallback={LAZY_FALLBACK}>
              <SettingsView
                key={`global:${globalSettingsSeq}`}
                scope="global"
                initialTab={globalSettingsTab}
                policy={null}
                diagnose={props.diagnose}
                theme={props.theme}
                global={props.global}
                projectId=""
                onTheme={props.onTheme}
                onPolicy={() => undefined}
                onOpenSetup={props.onOpenSetup}
                onDiagnosed={props.onDiagnosed}
                onOpenProjectWizard={props.onOpenProjectWizard ?? (() => props.onCreateProject())}
                onCancelInstall={props.onCancelInstall}
                onOpenRemotePcConnect={props.onOpenRemotePcConnect}
                remoteConnectionState={props.remoteConnectionState}
                remoteHostLabel={props.remoteHostLabel}
                remoteProjectCount={props.remoteProjects?.length ?? 0}
                remotePairingSubmitting={props.remotePairingSubmitting}
                remotePairingError={props.remotePairingError}
                onSubmitRemotePairing={props.onSubmitRemotePairing}
                onSwitchToLocal={props.onSwitchToLocal}
                remotePaired={props.remotePaired}
                onReconnectRemote={props.onReconnectRemote}
              />
            </Suspense>
          </div>
        </main>
      ) : (
        <RemoteProjectPanel
          remoteMode={remoteMode}
          connected={connected}
          project={props.activeRemoteProject}
          onCreateNew={() => (props.onOpenProjectWizard ? props.onOpenProjectWizard('create') : props.onCreateProject())}
          onImportFolder={() => (props.onOpenProjectWizard ? props.onOpenProjectWizard('import') : props.onCreateProject())}
          onOpenHelper={() => openGlobalSettings('helper')}
        />
      )}
    </div>
  );
}

function RemoteProjectPanel({
  remoteMode,
  connected,
  project,
  onCreateNew,
  onImportFolder,
  onOpenHelper,
}: {
  readonly remoteMode: boolean;
  readonly connected: boolean;
  readonly project?: ProjectSummary;
  readonly onCreateNew?: () => void;
  readonly onImportFolder?: () => void;
  readonly onOpenHelper?: () => void;
}) {
  if (!remoteMode && !project) {
    return (
      <section className="v201-remote-project v262-empty-studio" aria-label="이 PC의 프로젝트">
        <h2>아직 열린 프로젝트가 없습니다</h2>
        <p className="small secondary">새 프로젝트를 만들거나 기존 폴더를 불러와 바로 AI 팀과 협업을 시작해 보세요.</p>
        <div className="v262-empty-cta-row">
          <button type="button" className="btn btn-accent" onClick={onCreateNew}>
            + 새 프로젝트 만들기
          </button>
          <button type="button" className="btn" onClick={onImportFolder}>
            기존 폴더 불러오기
          </button>
          <button type="button" className="btn btn-ghost" onClick={onOpenHelper}>
            설정 도우미 열기
          </button>
        </div>
      </section>
    );
  }
  const emptyText = connected
    ? '원격 PC에 열 수 있는 프로젝트가 없습니다.'
    : '원격 PC에 연결되어 있지 않습니다. 위 배너의 상태를 확인해 주세요.';
  return (
    <section className="v201-remote-project" aria-label={remoteMode ? '원격 프로젝트' : '이 PC의 프로젝트'}>
      {project ? (
        <>
          <h2>{project.name}</h2>
          <p>{project.dirPath}</p>
          <p role="status">원격 PC에 연결하는 중입니다…</p>
        </>
      ) : <p>{emptyText}</p>}
    </section>
  );
}

function LocalStudio(props: LocalStudioProps) {
  const { projects, activeId, theme, diagnose, global, onTheme, onSelectProject, onCreateProject, onOpenSetup, inert = false, pendingSetup = null, onFinishPendingSetup } = props;
  const project = projects.find((p) => p.id === activeId) ?? null;
  const activeProjectIdRef = useRef(project?.id ?? null);
  activeProjectIdRef.current = project?.id ?? null;
  // TASK-693 · TASK-720: 실험실 AI 커스텀 테마 런타임 적용기(custom 모드의 ai-global-theme 그랜트 반영).
  const initialPermission = resolveSessionPermissionMode(null, project?.permissionMode ?? null, global.settings.defaultPermissionMode ?? null);
  const runtimePermissionMode: PermissionModeLike =
    initialPermission.mode === 'full-access' ||
    (initialPermission.mode === 'custom' && project?.customPermissionProfile?.grants?.['ai-global-theme'] === true)
      ? 'full-access'
      : initialPermission.mode === 'proactive' ||
          initialPermission.mode === 'plan' ||
          initialPermission.mode === 'ask'
        ? initialPermission.mode
        : 'ask';
  const customTheme = useCustomThemeRuntime({
    projectId: project?.id,
    permissionMode: runtimePermissionMode,
  });
  // TASK-207(DEC-276 · Q-167): 화면에 보이는 세션(주·보조 무대)을 복원 순서·최근에 본 세션으로 알린다.
  const visibleStageRef = useRef<readonly string[]>([]);
  const data = useStudio(project, props.onProjectUpdated, visibleStageRef, props.remoteResyncSeq ?? 0);
  // DEC-574 · UX-C09: 새 프로젝트 최초 생성 직후(setupPending === true)에는 Set-UP 전용 화면으로 잠그되, [나중에 이어서 하기] 선택 시 일시 해제한다.
  const setupLocked = project !== null && !data.demo && project.setupPending === true && !data.setupDeferred;
  const [customPermissionModalOpen, setCustomPermissionModalOpen] = useState(false);
  const ipc = useIpc();
  const isRemote = useIsRemoteIpc();
  const { onOpenLocalSettings, localRequest = null, onLocalRequestHandled } = props;
  const remoteStudio = onOpenLocalSettings !== undefined;
  const startView: StudioView = global.settings.defaultStartView === 'office' ? 'office' : 'session';
  const [view, setView] = useState<StudioView>(startView);
  const [settingsScope, setSettingsScope] = useState<SettingsScope>('global');
  const [settingsTarget, setSettingsTarget] = useState<{ readonly seq: number; readonly tab?: SettingsTabId }>({ seq: 0 });
  // TASK-680(DEC-657): 설정 화면에서 지금 보는 탭. 우측 도움말 사이드바의 표시 여부·배지에 쓴다.
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('quota');
  const openSettings = useCallback((scope: SettingsScope, tab?: SettingsTabId) => {
    if (setupLocked) return;
    setPreview(null);
    // DEC-570: 프로젝트가 열려 있으면 어느 진입 경로로 들어가든 동일한 통합 설정 화면(scope='project')으로 도착한다.
    const resolvedScope: SettingsScope = project?.id ? 'project' : scope;
    setSettingsScope(resolvedScope);
    setSettingsTarget((prev) => ({ seq: prev.seq + 1, tab }));
    setSettingsTab(tab ?? defaultSettingsTab(resolvedScope));
    setView('settings');
  }, [project?.id, setupLocked]);
  useEffect(() => {
    if (view === 'guide') openSettings(project?.id ? 'project' : 'global', 'guide');
  }, [view, openSettings, project?.id]);
  const [approvalFilter, setApprovalFilter] = useState<ApprovalCenterFilter>('all');
  // TASK-155(DEC-141): 단축키 안내 모달 열림 상태 · 화면 글자 배율(클래스로만 적용, 인라인 style 0건).
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  // TASK-309(DEC-477 · Q-300): 조직 개편 제안 중앙 팝업 — 내린(나중에 결정) proposalId는 다시 자동으로 띄우지 않는다.
  const [proposalModalOpen, setProposalModalOpen] = useState(false);
  const [dismissedProposalIds, setDismissedProposalIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [dismissedRibbonKey, setDismissedRibbonKey] = useState<string | null>(null);
  const [zoom, setZoom] = useState<ZoomLevel>(() => loadZoomLevel());
  useEffect(() => {
    saveZoomLevel(zoom);
  }, [zoom]);
  const away = resolveAwayMode(global.settings.awayMode);
  const [awayScreensaverDismissed, setAwayScreensaverDismissed] = useState(false);
  const [awayScreensaverManualOpen, setAwayScreensaverManualOpen] = useState(false);
  const prevAwayActiveRef = useRef(away.active);
  useEffect(() => {
    if (!prevAwayActiveRef.current && away.active) {
      setAwayScreensaverDismissed(false);
      setAwayScreensaverManualOpen(false);
    } else if (prevAwayActiveRef.current && !away.active) {
      setAwayScreensaverManualOpen(false);
    }
    prevAwayActiveRef.current = away.active;
  }, [away.active]);
  const [awayApprovalOpen, setAwayApprovalOpen] = useState(false);
  const [awayBotKey, setAwayBotKey] = useState<string | null>(null);
  const [showAwayReturn, setShowAwayReturn] = useState(false);
  useEffect(() => {
    if (ipc === null) return;
    const signal = createAwayReturnSignal();
    const off = ipc.on('away:changed', next => {
      signal.observe(next);
      if (!next.active || next.source === 'manual') setShowAwayReturn(false);
    });
    const onInput = (event: Event) => {
      if (event.isTrusted && document.hasFocus() && signal.take()) setShowAwayReturn(true);
    };
    window.addEventListener('pointerdown', onInput, true);
    window.addEventListener('keydown', onInput, true);
    return () => {
      off();
      window.removeEventListener('pointerdown', onInput, true);
      window.removeEventListener('keydown', onInput, true);
    };
  }, [ipc]);
  const openApprovals = (filter: ApprovalCenterFilter = 'all') => {
    if (setupLocked) return;
    setPreview(null);
    setApprovalFilter(filter);
    setView('approvals');
  };
  const [primary, setPrimary] = useState<string | null>(null);
  const [secondary, setSecondary] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewSource | null>(null);
  // TASK-527: 우측 Android 화면 도킹. 열려 있는 동안 프리뷰 대신 보이고, 닫으면 이전 프리뷰로 돌아간다.
  // seq는 [바로 실행] 요청 번호다. 닫을 때 0으로 되돌려, 다시 열기만 해도 APK가 또 설치되는 일을 막는다.
  const [emulatorDock, setEmulatorDock] = useState<{ readonly open: boolean; readonly apkPath: string | null; readonly seq: number }>({ open: false, apkPath: null, seq: 0 });
  const closeEmulatorDock = useCallback(() => setEmulatorDock((prev) => (prev.open ? { ...prev, open: false, seq: 0 } : prev)), []);
  // TASK-086: 라이브러리 버튼으로 열었을 때만 목록 화면을 먼저 보인다. 항목 지정(채팅 PREVIEW·산출물 클릭)은 곧바로 미리보기.
  const [libraryList, setLibraryList] = useState(false);
  useEffect(() => {
    if (preview === null) setLibraryList(false);
  }, [preview]);
  const [newPreviewPaths, setNewPreviewPaths] = useState<ReadonlySet<string>>(() => new Set<string>());
  const autoPreviewReservationRef = useRef<string | null>(null);
  const [botKey, setBotKey] = useState<string | null>(null);
  const [selectedBotZone, setSelectedBotZone] = useState<{ readonly key: string; readonly zone: OfficeZone } | null>(null);
  const [botDismissed, setBotDismissed] = useState(false);
  const handleSelectedZoneChange = useCallback((key: string | null, zone: OfficeZone | undefined) => {
    setSelectedBotZone((prev) => {
      if (!key || !zone) return prev === null ? prev : null;
      if (prev && prev.key === key && prev.zone === zone) return prev;
      return { key, zone };
    });
  }, []);
  // TASK-656: 이식(목록 숨김) 뒤에도 결과를 보여 주도록 snapshot을 잡는다. 마지막 프로젝트는 지휘실이 사라지므로 닫을 때 정리한다.
  const [manage, setManage] = useState<{ readonly id: string; readonly tab: ProjectManageTabId; readonly snapshot?: ProjectSummary; readonly removeOnClose?: boolean } | null>(null);
  const unlistedRef = useRef<(projectId: string) => void>(() => undefined);
  const [addingRole, setAddingRole] = useState(false);
  const [retireDialogKey, setRetireDialogKey] = useState<string | null>(null);
  const [manualFailoverKey, setManualFailoverKey] = useState<string | null>(null);
  // TASK-321(REQ-3 · DEC-478) · TASK-337(DEC-495): 프로젝트 `'full-access'` 선택 시 2단계 위험 고지 동의 모달 대상.
  const [fullAccessPending, setFullAccessPending] = useState<{ readonly label: string } | null>(null);
  // TASK-325(REQ-1·2): 인터넷 연결 끊김 중앙 팝업 열림 상태(`anyModalOpen`·`inert` 동기화).
  const [networkModalOpen, setNetworkModalOpen] = useState<boolean>(() => !readNavigatorOnlineLocal());
  // TASK-422(REQ-3): Computer Use 전 화면 중앙 허가 요청 팝업 — 거절한 동일 요청 키는 반복 표시하지 않는다.
  const [dismissedCuReqKey, setDismissedCuReqKey] = useState<string | null>(null);
  // TASK-202(DEC-287): 대행 중 [다른 AI로 전환]으로 연 모달인지(제출 시 원대복귀 후 새 AI로 취임).
  const [manualSwitchMode, setManualSwitchMode] = useState(false);
  // TASK-203(DEC-272): 좌측 사이드바·우측 인스펙터 40px 아이콘 스트립 접기 상태(localStorage 보존, Ctrl+B / Ctrl+Shift+B).
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => loadPanelCollapsed(undefined, SIDEBAR_COLLAPSED_STORAGE_KEY));
  // TASK-203(DEC-272) · UX-G05: 우측 인스펙터 접힘/서랍 토글(<=1100px 창에서 서랍으로 자동 접힘·펼침 지원).
  const [inspectorCollapsed, setInspectorCollapsed] = useState<boolean>(() => {
    const saved = loadPanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY);
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 1100px)').matches) {
      return true;
    }
    return saved;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 1100px)');
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setInspectorCollapsed(true);
    };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  // TASK-567 · TASK-685: 우측 사이드바(인스펙터 · 프리뷰/Android 화면 · 설정 도우미) 드래그 리사이즈 너비 및 드래그 상태.
  const [inspectorWidth, setInspectorWidth] = useState<number | null>(() => loadRightPaneWidth('inspector'));
  const [previewWidth, setPreviewWidth] = useState<number | null>(() => loadRightPaneWidth('preview'));
  const [helperWidth, setHelperWidth] = useState<number | null>(() => loadRightPaneWidth('helper'));
  const [isResizingRightPane, setIsResizingRightPane] = useState(false);
  const insetCanvasRef = useRef<HTMLElement | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const paneWidthCss = useMemo(
    () => buildRightPaneWidthCss({ inspector: inspectorWidth, preview: previewWidth, helper: helperWidth }),
    [inspectorWidth, previewWidth, helperWidth],
  );
  useEffect(() => () => {
    resizeCleanupRef.current?.();
  }, []);
  useEffect(() => {
    savePanelCollapsed(undefined, SIDEBAR_COLLAPSED_STORAGE_KEY, sidebarCollapsed);
  }, [sidebarCollapsed]);
  useEffect(() => {
    savePanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY, inspectorCollapsed);
  }, [inspectorCollapsed]);
  const autoStartedRef = useRef<string | null>(null);
  const closeAddRole = useCallback(() => setAddingRole(false), []);

  // TASK-239(DEC-381): 권한대행 중에도 지휘 슬롯은 원래 Head 슬롯 하나다(같은 슬롯에서 대행 AI가 응답한다).
  const headSession = data.sessions.find((s) => s.role.rank === 'Head') ?? data.sessions[0] ?? null;
  const headState = headSession ? data.states[headSession.key] : undefined;
  const headStartError = headSession ? (data.startErrors[headSession.key] ?? null) : null;
  const headView = headSession ? data.chats[headSession.key] : undefined;
  // TASK-226(DEC-336 · REQ-5): 아이디어 메모 `Head에게 보내기` 가능 여부 — 활성 Head(대행 중이면 대행 Head)가 시작되어 있고 오류·종료가 아닐 때만 보낼 수 있다.
  const memoHeadTarget = useMemo(
    () => ({
      hasHead: headSession !== null,
      started: headSession !== null && headSession.sessionId !== null,
      exited: headState === 'EXITED' || headView?.exited === true,
      startError: headStartError,
    }),
    [headSession, headState, headView?.exited, headStartError],
  );
  // TASK-269(DEC-423 · DEC-440): 임시 Set-UP 4단계 세션이 있으면 구형 셋업 팝업 대신 메인 무대에 SetupSessionView를 표시한다.
  const showSetupSession =
    project !== null &&
    !data.demo &&
    (project.setupPending === true ||
      (data.setupSession !== null &&
        data.setupSession.projectId === project.id &&
        (data.setupSession.active || data.setupSession.phase === 'completed' || data.setupSession.phase === 'aborted' || data.setupSession.phase === 'error')));
  // DEC-574: setupLocked === true인 동안은 view와 무관하게 항상 SetupSessionView만 렌더링한다.
  const setupStageActive = setupLocked || (showSetupSession && view === 'session');
  const prevSetupEntryRef = useRef<string | null>(null);
  useEffect(() => {
    const entryKey = showSetupSession && project !== null ? project.id : null;
    if (entryKey !== null && prevSetupEntryRef.current !== entryKey) {
      setView('session');
    }
    prevSetupEntryRef.current = entryKey;
  }, [showSetupSession, project?.id]);
  // TASK-656: 불러온 프로젝트는 생성 콜백을 거쳐도 초기 Set-UP 팝업·Head 자동 기동을 하지 않는다.
  const showSetupModal = project !== null && pendingSetup !== null && pendingSetup.projectId === project.id && !data.demo && !project.setupPending && !showSetupSession && !isImportedProject(project.id);
  // G-19 초고비용 Head는 자동 기동하지 않는다: 셋업 팝업의 동의 체크 + 클릭으로만 시작(렌더러가 스스로 동의하지 않음).
  const headHighCost = headSession !== null && needsHighCostConsent(headSession.role.cli, headSession.role.model, headSession.role.effort);

  // 방금 생성한 프로젝트의 초기 셋업 팝업이 뜨면 Head 대화 세션을 자동으로 1회 기동한다(킥오프는 메인이 보냄).
  useEffect(() => {
    if (!showSetupModal || project === null || headSession === null || headSession.sessionId !== null || headHighCost) return;
    if (autoStartedRef.current === project.id) return;
    autoStartedRef.current = project.id;
    void data.startSession(headSession.key);
  }, [showSetupModal, project, headSession, headHighCost, data]);

  // 프로젝트가 바뀌면 무대 초기화: Head를 기본 세션으로, 시작 화면은 전역 설정(오피스/채팅)
  useEffect(() => {
    const keys = data.sessions.map((s) => s.key);
    const head = data.sessions.find((s) => s.role.rank === 'Head')?.key ?? keys[0] ?? null;
    setPrimary(head);
    setSecondary(keys.find((k) => k !== head) ?? null);
    autoPreviewReservationRef.current = null;
    setPreview(null);
    setEmulatorDock({ open: false, apkPath: null, seq: 0 });
    setNewPreviewPaths(new Set<string>());
    setBotKey(null);
    setSelectedBotZone(null);
    setBotDismissed(false);
    setView(startView);
    setApprovalFilter('all');
    setAddingRole(false);
    setRetireDialogKey(null);
    setManualFailoverKey(null);
    setManualSwitchMode(false);
    setFullAccessPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // TASK-679: 원격 화면에서 누른 ⚙을 이어서 연다(위 무대 초기화 뒤에 실행돼야 한다).
  useEffect(() => {
    if (localRequest === null) return;
    openSettings(project?.id ? 'project' : 'global', localRequest.tab ?? 'quota');
    onLocalRequestHandled?.();
  }, [localRequest, onLocalRequestHandled, openSettings, project?.id]);

  // UX-C25 · UX-G22: 첫 실행 도우미 또는 TitleBar [?]에서 요청한 설정/가이드 탭 열기.
  const { initialSettingsTab, onConsumeInitialSettingsTab, helpRequestSeq } = props;
  const prevHelpSeqRef = useRef(helpRequestSeq ?? 0);
  useEffect(() => {
    if (!initialSettingsTab) return;
    openSettings(project?.id ? 'project' : 'global', initialSettingsTab);
    onConsumeInitialSettingsTab?.();
  }, [initialSettingsTab, onConsumeInitialSettingsTab, openSettings, project?.id]);
  useEffect(() => {
    const seq = helpRequestSeq ?? 0;
    if (seq === prevHelpSeqRef.current) return;
    prevHelpSeqRef.current = seq;
    openSettings(project?.id ? 'project' : 'global', 'guide');
  }, [helpRequestSeq, openSettings, project?.id]);

  // 부서를 삭제해 고른 자리가 없어지면 Head와 남은 세션으로 다시 채운다.
  useEffect(() => {
    const keys = data.sessions.map((s) => s.key);
    const head = data.sessions.find((s) => s.role.rank === 'Head')?.key ?? null;
    const next = reconcileStage({ primary, secondary }, keys, head);
    if (next.primary !== primary) setPrimary(next.primary);
    if (next.secondary !== secondary) setSecondary(next.secondary);
    setBotKey((k) => (k !== null && !keys.includes(k) ? null : k));
    // 부서 목록이 바뀔 때만 맞춘다(사용자가 자리를 고를 때는 selectStageSession이 맡는다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.sessions]);

  const tiredMaxPct = global.settings.quotaTiredMaxPct;
  const overheatedMaxPct = global.settings.quotaOverheatedMaxPct;
  const conditions = useMemo(() => {
    const out = {} as Record<CliId, BotConditionTier>;
    for (const cli of CLIS) out[cli] = conditionOf(global.quota?.[cli], { tiredMaxPct, overheatedMaxPct });
    return out;
  }, [global.quota, tiredMaxPct, overheatedMaxPct]);
  // 메인은 role-N 슬롯만 받는다. 대행 중인 슬롯은 대행 AI·모델이 함께 실린다.
  const dispatchRoles = useMemo<DispatchRole[]>(
    () => data.sessions.map((s) => {
      const state = data.roleFailovers[s.key];
      return {
        key: s.key, rank: s.role.rank, cli: s.role.cli, dept: s.role.dept,
        ...(state?.hotSwapped && state.actingCli ? { actingCli: state.actingCli, actingModel: state.actingModel } : {}),
      };
    }),
    [data.sessions, data.roleFailovers],
  );

  // 라이브러리 부서 분류용: 지시서 번호 → 담당 AI(화면이 이미 가진 배정 컨펌·대기열 정보).
  const taskAi = useMemo(() => {
    const out: Record<string, AiKey> = {};
    for (const t of data.issued) out[t.taskId] = t.ai;
    for (const q of data.queue) out[q.taskId] = q.ai;
    return out;
  }, [data.issued, data.queue]);

  const reportBubbles = useReportBubbles(project?.id ?? '', dispatchRoles);
  // TASK-287(REQ-2 · Q-291:1): Head 입력창 `@부서명` 자동완성 후보 — 활성 프로젝트 부서 전체(roleKey = 세션 슬롯 키).
  const mentionTargets = useMemo(
    () =>
      data.sessions.map((s) => ({
        roleKey: s.key,
        dept: s.role.dept,
        cli: s.role.cli,
        rank: s.role.rank,
        aliases: buildDeptMentionCandidates([{ roleKey: s.key, dept: s.role.dept, cli: s.role.cli, rank: s.role.rank }])[0]?.aliases ?? [s.role.dept],
      })),
    [data.sessions],
  );
  // TASK-287(REQ-1): 전역 설정 MCP 도구함의 부서 바인딩 후보(Head·Body 슬롯 순).
  const mcpDepartments = useMemo<readonly McpDeptOption[]>(
    () => data.sessions.map((s) => ({ roleKey: s.key, dept: s.role.dept })),
    [data.sessions],
  );
  // TASK-287(REQ-2): Head 창 1줄 멘션 참조 알림(중복 Head 답변 0 · 사용자 이동/닫기 가능).
  const [mentionNotice, setMentionNotice] = useState<{ readonly dept: string; readonly roleKey: string; readonly queued: boolean } | null>(null);
  const sendMentionRef = useRef(data.sendMention);
  sendMentionRef.current = data.sendMention;
  // Head(rank === 'Head') 슬롯에서만 `@부서명` 직접 라우팅을 연다(Body 창은 기존 onSend 그대로).
  const composerMention = useMemo<ComposerMentionContextValue>(
    () => ({
      mentionTargets,
      onSendMention: (targetRoleKey, text, dept) => {
        void sendMentionRef.current(targetRoleKey, text).then((r) => {
          if (r.ok) {
            setMentionNotice({ dept: r.targetDept ?? dept, roleKey: targetRoleKey, queued: r.queued });
          } else {
            setMentionNotice(null);
          }
        });
      },
    }),
    [mentionTargets],
  );
  useEffect(() => {
    setMentionNotice(null);
  }, [activeId]);
  // TASK-243(REQ-1·REQ-3): Head 세션 인스펙터의 `보고서 대기열` — 허브 이벤트로 누적된 보고서 장부(보고수신 상태)를 읽어 넘긴다.
  const reportLedger = useActiveLedger();
  const settledChatsRef = useRef(data.chats);
  settledChatsRef.current = keepSettledChats(settledChatsRef.current, data.chats);
  const settledChats = settledChatsRef.current;
  const confirmBoardItems = useMemo(() => buildConfirmBoardItems({
    sessions: data.sessions,
    chats: settledChats,
    gates: data.gates,
    switches: data.switches,
    issued: data.issued,
    roleProposals: data.roleProposals,
    roleFailovers: data.roleFailovers,
    retirements: data.retirements,
    taskTitles: data.taskTitles,
  }, Date.now()), [data.sessions, settledChats, data.gates, data.switches, data.issued, data.roleProposals, data.roleFailovers, data.retirements, data.taskTitles]);
  const pendingCount = confirmBoardItems.length;
  const retirementPhases = useMemo(
    () => Object.fromEntries(data.retirements.filter((request) => !['done', 'rejected', 'cancelled'].includes(request.phase)).map((request) => [request.roleKey, request.phase])),
    [data.retirements],
  );
  const fallbackRetirement = data.retirements.find((request) => request.phase === 'fallback-pending') ?? null;
  const visibleKeys = useMemo(() => [primary].filter((k): k is string => k !== null), [primary]);
  visibleStageRef.current = visibleKeys;
  // TASK-207(DEC-276 · DEC-277 · Q-167·168·170): 주·보조 무대에 열린 세션(visibleKeys)을 최근에 본 세션으로 알린다(정리 제외 + 복원 순서).
  const markSessionsViewed = data.markSessionsViewed;
  useEffect(() => {
    markSessionsViewed(visibleKeys);
  }, [markSessionsViewed, visibleKeys.join('|')]);
  // Android 화면을 보는 중에는 새 시안이 자동으로 자리를 빼앗지 않도록 프리뷰가 열린 것과 같게 본다.
  const emulatorDockVisible = emulatorDock.open && !setupStageActive;
  // Set-UP 화면에 가려진 도킹은 완전히 닫는다(다시 나타날 때 APK가 또 설치되지 않게).
  useEffect(() => {
    if (setupStageActive) closeEmulatorDock();
  }, [setupStageActive, closeEmulatorDock]);
  // TASK-538(DEC-594): Android가 필요한 사용자에게만 상단 버튼을 보인다. 조회 실패는 무시하고 이전 값(기본: 이력 없음)을 유지한다.
  const [androidSignals, setAndroidSignals] = useState<Pick<AndroidDockVisibilityInput, 'toolchain' | 'emulatorStatus' | 'scrcpyInstalled'>>({});
  const refreshAndroidSignals = useCallback(() => {
    if (ipc === null || data.demo || isRemote) return; // Android 도구·에뮬레이터는 메인 PC 전용.
    void ipc.invoke('android-builder:status', {}).then((toolchain) => setAndroidSignals((prev) => ({ ...prev, toolchain }))).catch(() => undefined);
    void ipc.invoke('android-emulator:status', {}).then(({ status }) => setAndroidSignals((prev) => ({ ...prev, emulatorStatus: status }))).catch(() => undefined);
    void ipc.invoke('android-emulator:scrcpy-status', {}).then(({ status }) => setAndroidSignals((prev) => ({ ...prev, scrcpyInstalled: status.installed }))).catch(() => undefined);
  }, [ipc, data.demo, isRemote]);
  // 설정 화면·도킹에서 도구를 설치·제거할 수 있으므로, 프로젝트 진입 때와 그 화면을 벗어날 때 다시 조회한다.
  const androidToolsOpen = view === 'settings' || emulatorDock.open;
  useEffect(() => {
    if (project !== null && !androidToolsOpen) refreshAndroidSignals();
  }, [project?.id, androidToolsOpen, refreshAndroidSignals]);
  useEffect(() => {
    if (ipc === null) return;
    return ipc.on('android-builder:progress', ({ phase }) => {
      if (phase === 'done') refreshAndroidSignals();
    });
  }, [ipc, refreshAndroidSignals]);
  const setupTopic = data.setupSession?.projectId === project?.id ? data.setupSession?.interview.planDraft.topic : undefined;
  const androidDockWanted = useMemo(() => shouldShowAndroidDockButton({
    ...androidSignals,
    manualEnabled: global.settings.showAndroidDockButton === true,
    dockOpen: emulatorDock.open,
    hasApkPreview: preview?.kind === 'apk',
    project: project && { ...project, topic: setupTopic },
    fileHints: data.previews.map((entry) => sourceLabel(entry.source)),
  }), [androidSignals, global.settings.showAndroidDockButton, emulatorDock.open, preview, project, setupTopic, data.previews]);
  const showAndroidDockButton = androidDockWanted && !isRemote;
  const rightPaneTaken = preview !== null || emulatorDockVisible;
  const previewScreenRef = useRef({ view, visibleKeys, rightPaneTaken });
  previewScreenRef.current = { view, visibleKeys, rightPaneTaken };
  const processedAutoPreviewKeysRef = useRef<Set<string> | null>(null);
  const pendingPreviewReadsRef = useRef(new Set<string>());
  const pendingManualPreviewPathsRef = useRef(new Set<string>());
  const autoPreviewClaimRef = useRef<string | null>(null);
  const autoPreviewCandidates = useMemo<readonly AutoPreviewCandidate[]>(() => {
    const candidates: AutoPreviewCandidate[] = [];
    const candidateKeys = new Set<string>();
    for (const session of data.sessions) {
      const chat = settledChats[session.key];
      if (!chat) continue;
      const completedTurns = new Set(chat.items.filter((item) => item.kind === 'turn-end').map((item) => item.turnId));
      for (const item of chat.items) {
        if (item.kind !== 'assistant' || item.streaming || !completedTurns.has(item.turnId)) continue;
        for (const link of parsePreviewLinks(item.markdown).links) {
          if (!link.automatic) continue;
          const key = previewAutoOpenKey(project?.id ?? '', session.key, item.turnId, link.path);
          if (candidateKeys.has(key)) continue;
          candidateKeys.add(key);
          candidates.push({ sessionKey: session.key, turnId: item.turnId, path: link.path });
        }
      }
    }
    return candidates;
  }, [settledChats, data.sessions, project?.id]);

  const loadProcessedAutoPreviewKeys = useCallback((): Set<string> => {
    if (processedAutoPreviewKeysRef.current !== null) return processedAutoPreviewKeysRef.current;
    try {
      // TASK-745 (`SEC-GM11`): 비문자열 오염 필터링 + 최근 500건 LRU 상한 적용.
      const raw = window.localStorage.getItem(PREVIEW_AUTO_OPEN_STORAGE_KEY);
      const bounded = parseBoundedStringKeySet(raw);
      // 기존 parsePreviewAutoOpenKeys 계약 호환(유효 배열이 아니어도 크래시 대신 정제 결과 사용).
      processedAutoPreviewKeysRef.current = bounded;
    } catch (error) {
      data.setNotice(`자동 프리뷰 중복 방지 기록을 읽지 못했습니다: ${sanitizeDisplayText(errorText(error), 300)}`);
      processedAutoPreviewKeysRef.current = new Set();
    }
    return processedAutoPreviewKeysRef.current;
  }, [data.setNotice]);

  const markAutoPreviewProcessed = useCallback((key: string): boolean => {
    const seen = loadProcessedAutoPreviewKeys();
    if (!recordBoundedStringKey(seen, key)) return false;
    try {
      window.localStorage.setItem(PREVIEW_AUTO_OPEN_STORAGE_KEY, serializeBoundedStringKeySet(seen));
    } catch (error) {
      data.setNotice(`자동 프리뷰 중복 방지 기록을 저장하지 못했습니다: ${sanitizeDisplayText(errorText(error), 300)}`);
    }
    return true;
  }, [data.setNotice, loadProcessedAutoPreviewKeys]);

  const openConversationPreview = useCallback(async (path: string, automatic?: { readonly sessionKey: string; readonly key: string }) => {
    const source = fileSource(path, 0, null);
    if (!source || source.type !== 'file') {
      data.setNotice('지원하지 않는 산출물 형식이라 프리뷰를 열 수 없습니다.');
      return;
    }
    const sourceKey = sourceLabel(source);
    const requestProjectId = activeProjectIdRef.current;
    const requestKey = JSON.stringify([requestProjectId, sourceKey]);
    if (pendingPreviewReadsRef.current.has(requestKey)) return;
    pendingPreviewReadsRef.current.add(requestKey);
    const manual = automatic === undefined;
    if (manual) pendingManualPreviewPathsRef.current.add(requestKey);
    let claimedAutoSlot = false;
    if (automatic) {
      const current = previewScreenRef.current;
      if (
        autoPreviewClaimRef.current === null &&
        autoPreviewReservationRef.current === null &&
        shouldAutoOpenPreview(automatic.sessionKey, current.view, current.visibleKeys, current.rightPaneTaken, pendingManualPreviewPathsRef.current.size > 0)
      ) {
        autoPreviewClaimRef.current = automatic.key;
        claimedAutoSlot = true;
      }
    }

    try {
      if (ipc === null) {
        data.setNotice('데모 모드에서는 대화에 나온 파일을 실제 프리뷰로 읽을 수 없습니다.');
        return;
      }
      // APK는 최대 512MB라 바이트를 읽지 않는다. 경로·형식 검사는 APK 미리보기의 `apk-inspect`가 한다.
      const result = source.kind === 'apk' ? { ok: true as const } : await ipc.invoke('preview:read', { path: source.path });
      if (activeProjectIdRef.current !== requestProjectId) return;
      if (!result.ok) {
        data.setNotice(`프리뷰를 열지 못했습니다: ${previewReadErrorText(result.reason)}`);
        return;
      }

      data.addConversationPreview(source);
      const current = previewScreenRef.current;
      const shouldOpen =
        manual ||
        (automatic !== undefined &&
          claimedAutoSlot &&
          autoPreviewClaimRef.current === automatic.key &&
          autoPreviewReservationRef.current === null &&
          shouldAutoOpenPreview(automatic.sessionKey, current.view, current.visibleKeys, current.rightPaneTaken, pendingManualPreviewPathsRef.current.size > 0));
      if (shouldOpen) {
        autoPreviewReservationRef.current = automatic?.key ?? null;
        setNewPreviewPaths((previous) => {
          if (!previous.has(sourceKey)) return previous;
          const next = new Set(previous);
          next.delete(sourceKey);
          return next;
        });
        closeEmulatorDock();
        setLibraryList(false);
        setPreview(source);
      } else if (automatic) {
        setNewPreviewPaths((previous) => new Set(previous).add(sourceKey));
        data.setNotice('새 시안이 산출물 목록에 추가되었습니다.');
      }
    } catch (error) {
      if (activeProjectIdRef.current === requestProjectId) {
        data.setNotice(`프리뷰를 열지 못했습니다: ${sanitizeDisplayText(errorText(error), 300)}`);
      }
    } finally {
      pendingPreviewReadsRef.current.delete(requestKey);
      if (manual) pendingManualPreviewPathsRef.current.delete(requestKey);
      if (claimedAutoSlot && automatic && autoPreviewClaimRef.current === automatic.key) autoPreviewClaimRef.current = null;
    }
  }, [data.addConversationPreview, data.setNotice, ipc]);

  useEffect(() => {
    if (project === null || autoPreviewCandidates.length === 0) return;
    let active = true;
    void (async () => {
      for (const candidate of autoPreviewCandidates) {
        if (!active) return;
        const key = previewAutoOpenKey(project.id, candidate.sessionKey, candidate.turnId, candidate.path);
        if (!markAutoPreviewProcessed(key)) continue;
        await openConversationPreview(candidate.path, { sessionKey: candidate.sessionKey, key });
      }
    })();
    return () => {
      active = false;
    };
  }, [autoPreviewCandidates, markAutoPreviewProcessed, openConversationPreview, project?.id]);

  // DEC-608 · TASK-745 (`SEC-GM11`): Head UI 편의 액션 감지 — 문자열 필터 + 최근 500건 LRU 상한 적용.
  const headUiActionSeenRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    // 프로젝트 전환 시 모든 기존 Head 턴을 seen으로 선등록해 히스토리 재생을 차단한다.
    const seenFromStorage = (() => {
      try {
        return parseBoundedStringKeySet(window.localStorage.getItem(HEAD_UI_ACTION_STORAGE_KEY));
      } catch {
        return new Set<string>();
      }
    })();
    headUiActionSeenRef.current = seenFromStorage;
    if (headSession === null) return;
    const chat = data.chats[headSession.key];
    if (!chat) return;
    for (const item of chat.items) {
      if (item.kind !== 'assistant') continue;
      recordBoundedStringKey(headUiActionSeenRef.current, headUiActionKey(item.turnId));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Head 완료 턴에서 UI-ACTION 마커를 감지해 실시간 적용한다(Body 세션 절대 제외).
  useEffect(() => {
    if (headSession === null) return;
    const chat = data.chats[headSession.key];
    if (!chat) return;
    const completedTurns = new Set(chat.items.filter((item) => item.kind === 'turn-end').map((item) => item.turnId));
    for (const item of chat.items) {
      if (item.kind !== 'assistant' || item.streaming || !completedTurns.has(item.turnId)) continue;
      const key = headUiActionKey(item.turnId);
      if (headUiActionSeenRef.current.has(key)) continue;
      const action = parseHeadUiAction(item.markdown);
      if (action === null) {
        recordBoundedStringKey(headUiActionSeenRef.current, key);
        continue;
      }
      recordBoundedStringKey(headUiActionSeenRef.current, key);
      try {
        window.localStorage.setItem(HEAD_UI_ACTION_STORAGE_KEY, serializeBoundedStringKeySet(headUiActionSeenRef.current));
      } catch {
        // localStorage 저장 실패는 무시
      }
      const resolvedPatch = buildHeadUiSettingsPatch(action, global.settings);
      const hasPatch = Object.keys(resolvedPatch).length > 0;
      if (!hasPatch && action.openAndroidDock === undefined) continue;
      if (hasPatch) {
        void global.updateSettings(resolvedPatch).then((err) => {
          if (err) data.setNotice(`편의 설정 저장 오류: ${err}`);
        });
      }
      if (action.openAndroidDock !== undefined) {
        const nextOpen = action.openAndroidDock;
        setEmulatorDock((prev) => ({ ...prev, open: nextOpen, seq: nextOpen ? prev.seq : 0 }));
      }
      const settingsPatch = { ...action.settingsPatch };
      if (resolvedPatch.quotaTiredMaxPct === undefined) delete settingsPatch.quotaTiredMaxPct;
      if (resolvedPatch.quotaOverheatedMaxPct === undefined) delete settingsPatch.quotaOverheatedMaxPct;
      data.setNotice(describeHeadUiAction({ ...action, settingsPatch }));
    }
  }, [data.chats, headSession, global, data.setNotice]);

  const selectPreview = useCallback((source: PreviewSource) => {
    autoPreviewReservationRef.current = null;
    const key = sourceLabel(source);
    setNewPreviewPaths((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
    closeEmulatorDock();
    setLibraryList(false);
    setPreview(source);
  }, [closeEmulatorDock]);
  const closePreview = useCallback(() => {
    autoPreviewReservationRef.current = null;
    setPreview(null);
  }, []);
  const onPreviewReadFailure = useCallback((source: PreviewSource, message: string) => {
    if (source.type === 'file') data.removeConversationPreview(source.path);
    data.setNotice(`프리뷰를 열지 못했습니다: ${sanitizeDisplayText(message, 300)}`);
  }, [data.removeConversationPreview, data.setNotice]);
  const placements = useMemo(() => stagePlacements(data.sessions, view === 'session' ? visibleKeys : []), [data.sessions, view, visibleKeys]);
  const primarySession = data.sessions.find((s) => s.key === primary) ?? null;
  const effectiveBotKey =
    view !== 'office'
      ? null
      : botKey ?? (!botDismissed ? (data.sessions.find((s) => isWorking(data.states[s.key]))?.key ?? data.sessions[0]?.key ?? null) : null);
  const botSession = effectiveBotKey !== null ? (data.sessions.find((s) => s.key === effectiveBotKey) ?? null) : null;

  const selectSession = (key: string) => {
    if (setupLocked) return;
    setView('session');
    const next = selectStageSession({ primary, secondary }, 1, key);
    setPrimary(next.primary);
    setSecondary(next.secondary);
  };

  const requestRetirement = (key: string) => {
    const eligibility = data.retirementEligibility[key];
    if (!eligibility?.ok) {
      data.setNotice(eligibility?.reason ?? '현재 프로젝트의 해체 상태를 확인할 수 없습니다.');
      return;
    }
    setManage(null);
    setRetireDialogKey(key);
  };

  const startRetirement = () => {
    if (!retireDialogKey) return;
    const session = data.sessions.find((item) => item.key === retireDialogKey);
    if (!session) {
      data.setNotice('해체할 부서를 찾을 수 없습니다.');
      setRetireDialogKey(null);
      return;
    }
    if (data.startRoleRetirement(retireDialogKey, conditions[session.role.cli] === 'exhausted')) setRetireDialogKey(null);
  };

  const openMedia = (path: string) => {
    const known = data.previews.find((p) => p.source.type === 'file' && p.source.path === path);
    if (known) {
      selectPreview(known.source);
      return;
    }
    const kind = kindOfPath(path);
    if (kind === null) {
      data.setNotice(`미리 볼 수 없는 형식입니다: ${path}`);
      return;
    }
    selectPreview({ type: 'file', path, kind, sizeBytes: 0, mime: null });
  };

  if (project === null) return null;

  // TASK-147(DEC-217): 요금제 정본은 전역 설정 1곳 — 수동 보정 > 실시간 자동 감지 > 폴백(설정 표와 같은 계산). 프로젝트별 갈래는 없다.
  const globalPlans = resolveGlobalPlans(global.quota, global.settings);
  // 계산값은 렌더마다 새 객체이므로 입력이 같으면 참조를 유지한다(SessionStage·Inspector memo).
  const plans = useMemo(() => effectivePlans(project, globalPlans).plans, [project, global.quota, global.settings]);
  // TASK-202(DEC-273) · TASK-239(DEC-381): Head도 Body처럼 ManualFailoverModal로 AI·모델·추론을 고른다. 대행 여부는 슬롯의 RoleFailoverStatePayload 하나로 본다.
  const manualTarget = data.sessions.find(session => session.key === manualFailoverKey);
  const manualState = manualTarget ? data.roleFailovers[manualTarget.key] : undefined;
  const manualActing = manualState?.hotSwapped === true;
  const manualCurrentCli: CliId | null = manualTarget === undefined || manualTarget === null
    ? null
    : manualState?.hotSwapped === true && manualState.actingCli !== null
      ? manualState.actingCli
      : manualTarget.role.cli;
  const openManualFailover = useCallback((key: string) => {
    setManualSwitchMode(false);
    setManualFailoverKey(key);
  }, []);
  // TASK-202(DEC-287): 권한대행 알림 바의 [다른 AI로 전환] → 같은 ManualFailoverModal을 전환 모드로 연다.
  const openManualSwitch = useCallback((roleKey: string) => {
    setManualSwitchMode(true);
    setManualFailoverKey(roleKey);
  }, []);
  const manageProject = manage ? (projects.find((p) => p.id === manage.id) ?? manage.snapshot ?? null) : null;
  unlistedRef.current = (projectId) => {
    const target = projects.find((p) => p.id === projectId);
    if (target === undefined) return;
    if (projects.length === 1) {
      setManage((cur) => (cur ? { ...cur, removeOnClose: true } : cur));
      return;
    }
    setManage((cur) => (cur ? { ...cur, snapshot: target } : cur));
    props.onProjectDeleted(projectId);
  };
  const slotsWhere = (test: (s: (typeof data.sessions)[number]) => boolean) => data.sessions.flatMap((s, i) => (test(s) ? [i] : []));
  const slotUse: SlotUse = {
    busy: slotsWhere((s) => {
      const chat = data.chats[s.key];
      return chat !== undefined && !canSwitchSurface(chat);
    }),
    // 데모의 세션 ID는 가짜이므로 켜진 세션으로 보지 않는다.
    live: slotsWhere((s) => !data.demo && s.sessionId !== null && data.chats[s.key]?.exited !== true && data.chats[s.key]?.state !== 'EXITED'),
    terminal: slotsWhere((s) => data.surfaces[s.key] === 'terminal'),
  };
  const decideProposal: DecideProposal = async (proposalId, decision, edited, options) => {
    const r = await data.decideRoleProposal(proposalId, decision, edited, options);
    if (r.ok && r.project) props.onProjectUpdated(r.project);
    return r.ok ? null : (r.error ?? '결정 거부');
  };
  // TASK-179(DEC-107 · DEC-260): 조직 개편 예약·지금 적용·예약 취소 — 카드의 버튼 클릭에서만 호출된다(자동 호출 없음).
  const onRestructure = async (input: RestructureApplyInput): Promise<string | null> => {
    const r = await data.applyRestructure(input);
    if (r.ok && r.project) props.onProjectUpdated(r.project);
    return r.ok ? null : (r.error ?? '조직 개편 요청 거부');
  };
  // TASK-194-R1(DEC-275 · REQ-4): 조직 개편 카드의 진행 중 작업 수(busyCount)를 실제 세션 작업 상태에 연결한다.
  // 데이터가 아직 없는 상태(세션 시작 전·기본값)는 BUSY로 키우지 않고, 상태가 확인된 작업 중 세션만 센다.
  const busyCount = data.sessions.filter((s) => {
    const state = data.states[s.key];
    return state !== undefined && isWorking(state);
  }).length;
  // TASK-309: 프로젝트 전환 시 팝업·내림 목록 초기화 → 새 제안 도착 시 자동 팝업 → 제안이 모두 사라지면 자동 닫기.
  useEffect(() => {
    setProposalModalOpen(false);
    setDismissedProposalIds(new Set<string>());
  }, [project.id]);
  useEffect(() => {
    if (data.roleProposals.length === 0) {
      setProposalModalOpen(false);
      return;
    }
    if (hasUnseenProposalLocal(data.roleProposals, dismissedProposalIds)) setProposalModalOpen(true);
  }, [data.roleProposals, dismissedProposalIds]);
  const closeProposalModal = useCallback(() => {
    setDismissedProposalIds((prev) => new Set([...prev, ...data.roleProposals.map((p) => p.proposalId)]));
    setProposalModalOpen(false);
  }, [data.roleProposals]);
  const openProposalModal = useCallback(() => setProposalModalOpen(true), []);
  const proposalHandlers = useStableHandlers({ onDecide: decideProposal, onRestructure });
  // proposalHandlers의 콜백은 고정 참조라 의존 목록에 넣지 않는다.
  const proposalCard = useMemo(() =>
    data.roleProposals.length > 0 ? <RoleProposalCard key={project.id} proposals={data.roleProposals} roles={project.roles} plans={plans} {...proposalHandlers} restructureState={data.restructureState} busyCount={busyCount} onOpenModal={openProposalModal} /> : undefined,
  [data.roleProposals, project.id, project.roles, plans, data.restructureState, busyCount, openProposalModal]);
  // TASK-179(DEC-107 · Q-32) · UX-G24: 개편 실행 중 동결 오버레이 — 열릴 때 포커스 이동, 닫힐 때 직전 포커스 복원.
  const restructureFrozen = data.restructureState?.frozen === true;
  const restructureRunning = data.restructureState?.phase === 'running';
  const orgFreezeModalRef = useRef<HTMLElement | null>(null);
  const orgFreezePrevFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (restructureFrozen) {
      orgFreezePrevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      orgFreezeModalRef.current?.focus();
    } else if (orgFreezePrevFocusRef.current) {
      const target = orgFreezePrevFocusRef.current;
      orgFreezePrevFocusRef.current = null;
      if (target.isConnected) target.focus();
    }
  }, [restructureFrozen]);
  // TASK-182(Q-27:2 · DEC-95): 안전 종료 프로토콜 진행 중 — 동결 모달과 PreviewPane suspended를 함께 건다.
  const shutdownOpen = global.shutdownProgress?.flow === 'running';

  const dispatchHandlers = useStableHandlers({
    onConfirm: data.dispatchConfirm,
    onDismiss: data.dismissIssued,
    onLoginCli: ipc
      ? (cli: CliId) => {
          if (cli === 'deepseek') {
            openSettings(project.id ? 'project' : 'global', 'quota');
            return;
          }
          void ipc.invoke('setup:login-cli', { tool: cli }).catch((e: unknown) => {
            data.setNotice(`로그인 창 열기 실패: ${errorText(e)}`);
          });
        }
      : undefined,
    onAddDepartment: () => {
      if (!setupLocked) setAddingRole(true);
    },
  });
  const dispatchContext = useMemo(() => ({
    issued: data.issued,
    roles: dispatchRoles,
    plans,
    conditions,
    allowAutoHighCost: global.settings.allowAutoRecommendHighCost,
    quota: global.quota,
    taskTitles: data.taskTitles,
    ...dispatchHandlers,
  }), [data.issued, dispatchRoles, plans, conditions, global.settings.allowAutoRecommendHighCost, global.quota, data.taskTitles, dispatchHandlers.onLoginCli]);
  const designLexiconPacks = useMemo(() => resolveExperimentalDesignLexiconPacks(global.settings), [global.settings]);

  // TASK-167(TASK-162 §6①): 모달이 하나라도 열려 있으면 PreviewPane의 네이티브 WebContentsView를 잠시 내린다(모달 위를 가리지 않게).
  const retireDialogOpen = retireDialogKey !== null && Boolean(project.roles[Number(retireDialogKey.replace(/^role-/, ''))]);
  const manualFailoverOpen = manualTarget !== undefined && retirementPhases[manualTarget.key] === undefined;
  const fullAccessModalOpen = fullAccessPending !== null;
  const cuReqKey = computerUseRequestKey(data.computerUseState);
  useEffect(() => {
    if (!data.computerUseState.active || data.computerUseState.grant !== null || cuReqKey === null) {
      if (dismissedCuReqKey !== null) setDismissedCuReqKey(null);
    } else if (dismissedCuReqKey !== null && dismissedCuReqKey !== cuReqKey) {
      setDismissedCuReqKey(null);
    }
  }, [data.computerUseState.active, data.computerUseState.grant, cuReqKey, dismissedCuReqKey]);
  const cuGrantModalOpen = shouldShowComputerUseGrantModal(data.computerUseState, data.estop, dismissedCuReqKey);
  const cuGrantTargetRoleKey = (() => {
    const holder = data.computerUseState.holder;
    if (!holder) return null;
    if (holder.roleKey) return holder.roleKey;
    return data.sessions.find((s) => s.sessionId === holder.sessionId)?.key ?? null;
  })();
  const anyModalOpen = showSetupModal || networkModalOpen || fullAccessModalOpen || customPermissionModalOpen || cuGrantModalOpen || customTheme.modalOpen || addingRole || (manageProject !== null && manage !== null) || manualFailoverOpen || retireDialogOpen || fallbackRetirement !== null || shortcutHelpOpen || restructureFrozen || shutdownOpen || proposalModalOpen;
  // TASK-155(DEC-141) · TASK-325(REQ-2): 전역 단축키 1단계. 모달이 열려 있으면 Esc가 AI 응답 중지로 새지 않도록 `shortcutHelpOpen || anyModalOpen`을 반영한다.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modalOpen = shortcutHelpOpen || anyModalOpen;
      const action = matchGlobalShortcut(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          isComposing: event.isComposing,
          keyCode: event.keyCode,
        },
        { targetInInput: isEditableElement(event.target), modalOpen: shortcutHelpOpen || anyModalOpen },
      );
      if (action === null || action === 'find') return;
      if (modalOpen && action !== 'close-modal') return;
      const run = (handler: () => void) => {
        event.preventDefault();
        handler();
      };
      const handle = (resolved: Exclude<GlobalShortcutAction, 'find'>) => {
        switch (resolved) {
          case 'close-modal':
            if (shortcutHelpOpen) run(() => setShortcutHelpOpen(false));
            return;
          case 'toggle-help':
            run(() => setShortcutHelpOpen((open) => !open));
            return;
          case 'focus-composer': {
            const visible = document.querySelector<HTMLTextAreaElement>('.stage-split:not(.hidden) textarea[data-composer-input="true"]');
            const target = visible ?? document.querySelector<HTMLTextAreaElement>('textarea[data-composer-input="true"]');
            if (target === null || target.disabled) return;
            run(() => {
              target.focus();
              const end = target.value.length;
              target.setSelectionRange(end, end);
            });
            return;
          }
          case 'stop-response': {
            const chat = primary ? data.chats[primary] : undefined;
            if (!primary || chat?.state !== 'BUSY') return;
            run(() => data.interrupt(primary));
            return;
          }
          case 'open-settings':
            if (setupLocked) return;
            run(() => openSettings(project?.id ? 'project' : 'global'));
            return;
          case 'zoom-in':
            run(() => setZoom((current) => nextZoomLevel(current, 1)));
            return;
          case 'zoom-out':
            run(() => setZoom((current) => nextZoomLevel(current, -1)));
            return;
          case 'zoom-reset':
            run(() => setZoom(100));
            return;
        }
      };
      handle(action);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcutHelpOpen, anyModalOpen, primary, data.chats, data.interrupt, setupLocked, openSettings, project?.id]);
  // TASK-321(REQ-3 · DEC-478) · TASK-337(DEC-495): 프로젝트 단위 권한 해석 및 `'full-access'` 활성 판별.
  const effectiveProjectPermissionMode = project.permissionMode ?? null;
  const projectPermission = resolveSessionPermissionMode(null, effectiveProjectPermissionMode, global.settings.defaultPermissionMode ?? null);
  const hasFullAccess =
    projectPermission.mode === 'full-access' ||
    data.sessions.some((s) => data.chats[s.key]?.permissionMode === 'full-access');
  const inspectorAvailable = !(rightPaneTaken || view === 'worktree' || view === 'guide' || botSession !== null || (view === 'settings' && (settingsTab === 'helper' || settingsTab === 'guide')));
  // TASK-203(DEC-272): 패널 접기 단축키 — Ctrl+B(좌측) · Ctrl+Shift+B(우측). 입력창·모달·IME 조합 중에는 가로채지 않는다.
  useEffect(() => {
    const onPanelKeyDown = (event: KeyboardEvent) => {
      const panelTarget = matchPanelShortcut(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          isComposing: event.isComposing,
          keyCode: event.keyCode,
        },
        { targetInInput: isEditableElement(event.target), modalOpen: shortcutHelpOpen || anyModalOpen },
      );
      if (panelTarget === null) return;
      if (panelTarget === 'sidebar') {
        event.preventDefault();
        setSidebarCollapsed((v) => !v);
        return;
      }
      if (inspectorAvailable) {
        event.preventDefault();
        setInspectorCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onPanelKeyDown);
    return () => window.removeEventListener('keydown', onPanelKeyDown);
  }, [shortcutHelpOpen, anyModalOpen, inspectorAvailable]);

  const screensaverActive = shouldShowAwayScreensaverLocal(away.active, Boolean(project), showSetupSession, awayScreensaverDismissed, awayScreensaverManualOpen);
  useEffect(() => {
    if (!screensaverActive) setAwayApprovalOpen(false);
  }, [screensaverActive]);
  useEffect(() => {
    if (!screensaverActive || awayApprovalOpen) setAwayBotKey(null);
  }, [screensaverActive, awayApprovalOpen]);

  const awayBotPopup = useMemo<AwayScreensaverBotPopupData | null>(() => {
    if (!screensaverActive || awayBotKey === null) return null;
    const target = data.sessions.find((s) => s.key === awayBotKey);
    if (!target) return null;
    const viewForBot = data.chats[target.key];
    const st = data.states[target.key];
    const stateView = st ? SESSION_STATE_VIEW[st] : null;
    const mapTone = (tone: Tone | undefined): AwayScreensaverBotStatusTone => {
      if (tone === 'run' || tone === 'accent') return 'work';
      if (tone === 'done') return 'ready';
      if (tone === 'warn') return 'warn';
      if (tone === 'err') return 'err';
      return 'muted';
    };
    const failover = data.roleFailovers[target.key];
    const activeCli = failover?.hotSwapped && failover.actingCli ? failover.actingCli : target.role.cli;
    const actingLabel = failover?.hotSwapped && failover.actingCli ? `대행 중: ${CLI_LABEL[failover.actingCli]}` : null;
    const baseModel = viewForBot?.model ?? (failover?.hotSwapped && failover.actingModel ? failover.actingModel.model : target.role.model);
    const effort = viewForBot?.effort ?? (failover?.hotSwapped && failover.actingModel ? failover.actingModel.effort : target.role.effort);
    const modelLabel = effort ? `${baseModel} + ${effort}` : baseModel;
    const lifecycle = data.taskLifecycle[target.key];
    let taskSummary: string | null = formatBotTaskLine(lifecycle, lifecycle?.taskId ? data.taskTitles[lifecycle.taskId] : undefined);
    if (taskSummary === null) {
      const ai = cliToAi(target.role.cli);
      const queuedTask = data.queue.find((q) => q.ai === ai);
      if (queuedTask) {
        const title = data.taskTitles[queuedTask.taskId];
        taskSummary = title ? `${queuedTask.taskId} · ${title}` : queuedTask.taskId;
      }
    }
    if (taskSummary === null && viewForBot) {
      for (let i = viewForBot.items.length - 1; i >= 0; i -= 1) {
        const item = viewForBot.items[i];
        if (item?.kind === 'user' && item.origin !== 'handover') {
          const trimmed = item.text.trim();
          if (trimmed.length > 0) {
            taskSummary = trimmed.length > 72 ? `${trimmed.slice(0, 72)}…` : trimmed;
            break;
          }
        }
      }
    }
    const botQuota = global.quota?.[activeCli];
    let quotaSummary: string | null = null;
    if (activeCli === 'deepseek') {
      quotaSummary = botQuota ? deepseekLine(botQuota) : null;
    } else {
      const rem = remainingPctOf(botQuota);
      quotaSummary = rem !== null ? `${Math.round(rem)}%` : null;
    }
    return {
      key: target.key,
      dept: target.role.dept,
      rankLabel: target.role.rank,
      cliLabel: CLI_LABEL[target.role.cli],
      modelLabel,
      statusLabel: stateView ? stateView.label : (target.sessionId ? '대기' : '미시작'),
      statusTone: mapTone(stateView?.tone),
      taskSummary,
      quotaSummary,
      actingLabel,
    };
  }, [screensaverActive, awayBotKey, data.sessions, data.chats, data.states, data.roleFailovers, data.taskLifecycle, data.taskTitles, data.queue, global.quota]);
  const previewSuspended = anyModalOpen || screensaverActive || Boolean(inert) || setupStageActive;

  const rightPane = preview ? (
    <Suspense fallback={LAZY_FALLBACK}>
      <PreviewPane
        entries={data.previews}
        newPreviewPaths={newPreviewPaths}
        selected={preview}
        ipc={ipc}
        theme={theme}
        listMode={libraryList}
        suspended={previewSuspended}
        roles={dispatchRoles}
        taskAi={taskAi}
        onShowList={() => setLibraryList(true)}
        onSelect={selectPreview}
        onReadFailure={onPreviewReadFailure}
        onClose={closePreview}
        onLaunchInEmulatorDock={(apkPath) => setEmulatorDock((prev) => ({ open: true, apkPath, seq: prev.seq + 1 }))}
      />
    </Suspense>
  ) : view === 'worktree' ? (
    // TASK-172(DEC-254): 작업 트리 화면에서는 우측 세션 관제 인스펙터를 숨겨 풀와이드(가로 100%)로 캔버스를 점유한다.
    null
  ) : view === 'guide' ? (
    // TASK-262(DEC-444): 사용 가이드 화면도 인스펙터를 숨겨 쾌적한 읽기 폭(가로 100%)을 확보한다.
    null
  ) : view === 'settings' ? (
    // TASK-680(DEC-657) · UX-G06: 설정 화면 우측 도움말 사이드바(50% 반폭 유지) — 도우미(`helper`)·사용 가이드(`guide`) 탭에서는 자동 숨김.
    settingsTab === 'helper' || settingsTab === 'guide' ? null : (
      <Suspense fallback={LAZY_FALLBACK}>
        <ClientSetupHelperView
          variant="sidebar"
          activeSettingsTabLabel={[...GLOBAL_SETTINGS_TABS, ...PROJECT_SETTINGS_TABS].find((tab) => tab.id === settingsTab)?.label}
          collapsed={inspectorCollapsed}
          onToggleCollapsed={() => setInspectorCollapsed((v) => !v)}
          initialDiagnose={diagnose}
          onDiagnosed={props.onDiagnosed}
          onNavigateSettingsTab={(tab) => openSettings(settingsScope, tab)}
          onOpenProjectWizard={props.onOpenProjectWizard ?? (() => onCreateProject())}
          onOpenLegacySetup={onOpenSetup}
          onCancelInstall={props.onCancelInstall}
          onOpenRemotePcConnect={props.onOpenRemotePcConnect}
        />
      </Suspense>
    )
  ) : botSession ? (
    <Suspense fallback={LAZY_FALLBACK}>
      <BotInspector
        session={botSession}
        view={data.chats[botSession.key]}
        state={data.states[botSession.key]}
        quota={global.quota?.[botSession.role.cli]}
        zone={view === 'office' && selectedBotZone?.key === botSession.key ? selectedBotZone.zone : undefined}
        settings={global.settings}
        plans={plans}
        dynamicModelsByCli={data.dynamicModelsByCli}
        dispatch={dispatchContext}
        taskStatus={data.taskLifecycle[botSession.key]}
        gates={data.gates}
        switches={data.switches}
        onDecideApproval={data.decideApproval}
        onOpenApprovals={() => openApprovals()}
        proposalSlot={proposalCard}
        onOpenChat={selectSession}
        onModelSwitch={data.requestModelSwitch}
        onClose={() => {
          setBotDismissed(true);
          setBotKey(null);
        }}
      />
    </Suspense>
  ) : (
    <Inspector
      proposalSlot={proposalCard}
      session={primarySession}
      queue={data.queue}
      queueCap={QUEUE_CAP}
      contracts={data.contracts}
      gates={data.gates}
      switches={data.switches}
      previews={data.previews}
      newPreviewPaths={newPreviewPaths}
      dispatch={dispatchContext}
      taskTitles={data.taskTitles}
      onApprovals={() => openApprovals()}
      onPreview={selectPreview}
      onOpenOffice={view !== 'office' && !setupLocked ? () => setView('office') : undefined}
      memoScope={project.id}
      collapsed={inspectorCollapsed}
      onToggleCollapsed={() => setInspectorCollapsed((v) => !v)}
      headTarget={memoHeadTarget}
      onSendMemoToHead={(text) => (headSession ? data.sendChat(headSession.key, text) : false)}
      reportLedger={reportLedger}
      mcpRoleStatus={primarySession ? data.mcpRoleStatuses[primarySession.key] : undefined}
      developerMode={global.settings.developerMode?.enabled === true}
    />
  );

  const dockedPane = emulatorDockVisible ? (
    <Suspense fallback={LAZY_FALLBACK}>
      <AndroidEmulatorDock
        ipc={ipc}
        apkPath={emulatorDock.apkPath}
        launchSeq={emulatorDock.seq}
        estop={data.estop}
        onClose={closeEmulatorDock}
      />
    </Suspense>
  ) : rightPane;

  const settingsHelperSidebarActive = !rightPaneTaken && view === 'settings' && settingsTab !== 'helper' && settingsTab !== 'guide';
  const activeRightPaneMode: RightPaneMode = rightPaneTaken ? 'preview' : settingsHelperSidebarActive ? 'helper' : 'inspector';
  const showRightPaneResizer = dockedPane !== null && !(inspectorCollapsed && inspectorAvailable);
  const widthForMode = (mode: RightPaneMode): number | null =>
    mode === 'preview' ? previewWidth : mode === 'helper' ? helperWidth : inspectorWidth;
  const setWidthForMode = (mode: RightPaneMode, width: number | null) => {
    if (mode === 'preview') setPreviewWidth(width);
    else if (mode === 'helper') setHelperWidth(width);
    else setInspectorWidth(width);
  };
  const handleResizerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeCleanupRef.current?.();
    const mode = activeRightPaneMode;
    const savedWidth = widthForMode(mode);
    const measuredPaneWidth = event.currentTarget.nextElementSibling?.getBoundingClientRect().width;
    const startWidth =
      savedWidth ??
      (measuredPaneWidth !== undefined && Number.isFinite(measuredPaneWidth) && measuredPaneWidth > 0
        ? measuredPaneWidth
        : RIGHT_PANE_BOUNDS[mode].defaultWidth);
    const startX = event.clientX;
    const initialContainerWidth = insetCanvasRef.current?.getBoundingClientRect().width ?? 0;
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      target.setPointerCapture?.(pointerId);
    } catch {
      // 포인터 캡처 미지원 환경 무시
    }
    let latestWidth = clampRightPaneWidth(startWidth, mode, initialContainerWidth > 0 ? initialContainerWidth : undefined);
    setIsResizingRightPane(true);
    // TASK-731(GM05): 끄는 동안에는 CSS 변수 하나만 프레임당 한 번 바꾸고, React 상태는 손을 뗄 때 한 번만 확정한다.
    const canvas = insetCanvasRef.current;
    const modeWidthVar = mode === 'preview' ? '--right-pane-preview-width' : mode === 'helper' ? '--right-pane-helper-width' : '--right-pane-width';
    canvas?.style.setProperty('--aistro-right-pane-w', `${latestWidth}px`);
    canvas?.style.setProperty(modeWidthVar, 'var(--aistro-right-pane-w)');
    let latestX: number | null = null;
    let frame: number | null = null;
    const applyDragWidth = () => {
      frame = null;
      if (latestX === null) return;
      const liveContainerWidth = canvas?.getBoundingClientRect().width ?? initialContainerWidth;
      latestWidth = clampRightPaneWidth(
        startWidth + (startX - latestX),
        mode,
        liveContainerWidth > 0 ? liveContainerWidth : undefined,
      );
      canvas?.style.setProperty('--aistro-right-pane-w', `${latestWidth}px`);
    };
    const onPointerMove = (moveEvent: PointerEvent) => {
      latestX = moveEvent.clientX;
      frame ??= window.requestAnimationFrame(applyDragWidth);
    };
    const cleanup = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      canvas?.style.removeProperty(modeWidthVar);
      canvas?.style.removeProperty('--aistro-right-pane-w');
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      try {
        if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture?.(pointerId);
      } catch {
        // 무시
      }
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
    };
    const onPointerEnd = () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        applyDragWidth();
      }
      cleanup();
      setIsResizingRightPane(false);
      if (latestX !== null) setWidthForMode(mode, latestWidth);
      saveRightPaneWidth(mode, latestWidth);
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
  };
  const handleResizerDoubleClick = () => {
    clearRightPaneWidth(activeRightPaneMode);
    setWidthForMode(activeRightPaneMode, null);
  };
  const handleResizerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const mode = activeRightPaneMode;
    const currentWidth = widthForMode(mode) ?? RIGHT_PANE_BOUNDS[mode].defaultWidth;
    const containerWidth = insetCanvasRef.current?.getBoundingClientRect().width;
    const next = stepRightPaneWidth(
      currentWidth,
      event.key,
      mode,
      containerWidth !== undefined && containerWidth > 0 ? containerWidth : undefined,
    );
    if (next === undefined) return;
    event.preventDefault();
    if (next === null) {
      clearRightPaneWidth(mode);
      setWidthForMode(mode, null);
      return;
    }
    setWidthForMode(mode, next);
    saveRightPaneWidth(mode, next);
  };


  const computerUseBannerNode = data.computerUseState.grant !== null ? (
    <ComputerUseBanner
      state={data.computerUseState}
      onRevokeGrant={() => void data.revokeComputerUseGrant()}
      onEmergencyStop={() => data.setEstop(true)}
    />
  ) : null;

  const renderApprovalCenterNode = (onSelectSession: (key: string) => void) => (
    <Suspense fallback={LAZY_FALLBACK}>
      <ApprovalCenterView
        initialFilter={approvalFilter}
        project={project}
        sessions={data.sessions}
        chats={data.chats}
        states={data.states}
        gates={data.gates}
        switches={data.switches}
        issued={data.issued}
        taskTitles={data.taskTitles}
        roleProposals={data.roleProposals}
        roleFailovers={data.roleFailovers}
        retirements={data.retirements}
        roles={dispatchRoles}
        plans={plans}
        conditions={conditions}
        quota={global.quota}
        allowAutoHighCost={global.settings.allowAutoRecommendHighCost}
        estop={data.estop}
        onEstop={data.setEstop}
        onDecideApproval={data.decideApproval}
        onSendChoice={(key, value) => { data.sendChat(key, value); }}
        onDecideGate={data.decideGate}
        onDecideSwitch={data.decideSwitch}
        onSelectSession={onSelectSession}
        onTriggerRoleFailover={(key) => void data.triggerRoleFailover(key)}
        onReturnOriginalRole={(key) => void data.returnOriginalRole(key)}
        roleFailoverBusy={data.roleFailoverBusy}
        onDispatchConfirm={data.dispatchConfirm}
        onDismissIssued={data.dismissIssued}
        onDecideProposal={decideProposal}
        onCancelRetirement={(retireId) => data.cancelRoleRetirement(retireId)}
        onRetryRetirementDelete={(retireId) => data.retryRoleRetirementDelete(retireId)}
      />
    </Suspense>
  );

  const renderOfficeViewNode = (officeVisible: boolean, isScreensaver = false) => (
    <Suspense fallback={LAZY_FALLBACK}>
      <OfficeView
        officeVisible={officeVisible}
        projectName={project.name}
        apiKeysDetected={diagnose?.apiKeysDetected}
        reportBubbles={reportBubbles}
        sessions={data.sessions}
        chats={data.chats}
        states={data.states}
        quota={global.quota}
        settings={global.settings}
        theme={theme}
        selectedKey={effectiveBotKey}
        estop={data.estop}
        dryRun={data.policy?.dryRun !== false}
        returnBubble={data.returnBubble}
        roleFailovers={data.roleFailovers}
        retirements={retirementPhases}
        retirementEligibility={data.retirementEligibility}
        confirmBoardItems={confirmBoardItems}
        queue={data.queue}
        taskTitles={data.taskTitles}
        onOpenApprovals={isScreensaver ? () => setAwayApprovalOpen(true) : openApprovals}
        onOpenChat={(k) => {
          setAwayScreensaverDismissed(true);
          setAwayScreensaverManualOpen(false);
          selectSession(k);
        }}
        onRetireRole={requestRetirement}
        onManualFailover={openManualFailover}
        onReturnOriginalRole={key => void data.returnOriginalRole(key)}
        onSelectedZoneChange={handleSelectedZoneChange}
        onSelect={(k) => {
          if (isScreensaver) {
            setAwayBotKey(k);
            return;
          }
          closePreview();
          setBotDismissed(false);
          setBotKey(k);
        }}
      />
    </Suspense>
  );

  const renderSessionStageNode = (key: string, slot: StageSlot, visible = true) => {
    const s = data.sessions.find((x) => x.key === key);
    if (!s) return null;
    const chatForKey = data.chats[key];
    // TASK-239(DEC-381): 대행 중에도 Head 대화는 원래 슬롯 하나의 타임라인이다(두 세션 기록을 합치지 않는다).
    const stageView = chatForKey ?? EMPTY_STAGE_VIEW;
    let lastUserText: string | null = null;
    for (let i = stageView.items.length - 1; i >= 0; i -= 1) {
      const item = stageView.items[i];
      if (item && item.kind === 'user' && item.origin === 'user') {
        lastUserText = item.text;
        break;
      }
    }
    return (
      <ComposerMentionContext.Provider key={`${stageKey(project.id, key, s.role)}:mention`} value={s.role.rank === 'Head' ? composerMention : null}>
      <LastUserMessageContext.Provider value={lastUserText}>
      <SessionStage
        devModeEnabled={global.settings.developerMode?.enabled === true}
        onDevExceptionApplied={global.refreshSettings}
        onDevDiagnose={headSession?.role.rank === 'Head' ? (approval) => {
          const id = JSON.stringify(project.id);
          const prompt = [
            '[개발자 모드 안전 진단 요청]',
            `승인 종류: ${approval.approvalKind}. 적용된 게이트: ${approval.gateRules.join(', ') || '없음'}.`,
            '이 프로젝트의 승인 또는 차단 원인을 진단하고 불변 안전 규칙을 지켜 주세요.',
            '안전한 예외가 필요한 경우에만 아래 형식으로 제안해 주세요.',
            `<!-- DEV-EXCEPTION-PROPOSAL: {"projectId":${id},"kind":"command-prefix","pattern":"<명령 접두사>","reason":"<사유>"} -->`,
          ].join('\n');
          if (data.sendChat(headSession.key, prompt)) selectSession(headSession.key);
        } : undefined}
        deepResearchMode={global.settings.deepResearchMode === true}
        slot={visible ? slot : 'hidden'}
        projectId={project.id}
        projectName={project.name}
        session={s}
        view={stageView}
        surface={data.surfaces[key] ?? 'chat'}
        terminalId={data.terminalIds[key] ?? null}
        state={data.states[key]}
        loadingMore={data.loadingMore[key] ?? false}
        queued={data.queuedMessages[key] ?? EMPTY_QUEUED}
        plans={plans}
        dynamicModelsByCli={data.dynamicModelsByCli}
        deepseekRawPlanLabel={global.quota?.deepseek?.rawPlanLabel}
        ipc={ipc}
        theme={theme}
        selectedPreviewPath={!libraryList && preview?.type === 'file' ? preview.path : null}
        demo={data.demo}
        onSend={data.sendChat}
        onSteer={data.steerChat}
        onCancelQueued={data.cancelQueued}
        onReorderQueued={data.reorderQueued}
        onEditQueuedText={data.editQueuedText}
        onSetEditingQueued={data.setEditingQueued}
        onSendQueuedNow={data.sendQueuedNow}
        onStageImage={data.stageImage}
        onUndo={data.undoLastTurn}
        onSendChoice={(k, value) => data.sendChat(k, value)}
        onStart={(k, allowHighCost) => void data.startSession(k, allowHighCost)}
        onInterrupt={data.interrupt}
        interrupting={data.interrupting[key] === true}
        onRequestProgressReport={
          s.role.rank === 'Body'
            ? () => {
                const activeTaskId = data.taskLifecycle[key]?.taskId ?? null;
                data.steerChat(key, buildProgressReportRequest(activeTaskId));
              }
            : undefined
        }
        onClose={(k) => void data.closeSession(k)}
        onNewChat={(k) => void data.newChat(k)}
        onCompactContext={(k, instructions) => void data.compactSession(k, instructions)}
        slashCommands={data.slashCommands[key]}
        compactSupported={data.compactSupported[key] === true}
        awayActive={away.active}
        onSwitchSurface={(k, to) => void data.switchSurface(k, to)}
        onDecide={data.decideApproval}
        onLoadMore={(k) => void data.loadMore(k)}
        onLoadAllHistory={(k) => void data.loadAllHistory(k)}
        onModelSwitch={data.requestModelSwitch}
        onOpenMedia={openMedia}
        onOpenPreviewLink={(k, path) => void openConversationPreview(path)}
        roleFailover={data.roleFailovers[key]}
        roleFailoverBusy={data.roleFailoverBusy[key] ?? false}
        onTriggerRoleFailover={(roleKey) => void data.triggerRoleFailover(roleKey)}
        onReturnOriginalRole={(roleKey) => void data.returnOriginalRole(roleKey)}
        retirementPhase={retirementPhases[key]}
        estopActive={data.estop}
        sensitiveGateOpen={hasOpenSensitiveGate(data.gates, s.sessionId)}
        projectPermissionMode={project.permissionMode ?? null}
        defaultPermissionMode={global.settings.defaultPermissionMode ?? null}
        animationsEnabled={global.settings.officeAnimation !== 'static'}
        autoListFormat={global.settings.autoListFormat !== false}
        designLexiconEnabled={resolveExperimentalDesignLexicon(global.settings)}
        designLexiconPacks={designLexiconPacks}
        mcpRoleStatus={data.mcpRoleStatuses[key]}
        computerUseEnabled={(() => {
          const activeCli = data.roleFailovers[key]?.hotSwapped ? (data.roleFailovers[key]?.actingCli ?? s.role.cli) : s.role.cli;
          const cu = global.settings.computerUse;
          if (!cu) return false;
          if (activeCli === 'claude' || activeCli === 'codex' || activeCli === 'grok' || activeCli === 'agy' || activeCli === 'copilot') {
            return cu[activeCli] === true;
          }
          return false;
        })()}
        computerUseGranted={
          data.computerUseState.grant !== null &&
          data.computerUseState.grant.projectId === project.id &&
          (s.sessionId !== null
            ? data.computerUseState.grant.sessionId === s.sessionId
            : data.computerUseState.grant.roleKey === key)
        }
        onGrantComputerUse={() => void data.grantComputerUse(key)}
        onRevokeComputerUse={() => void data.revokeComputerUseGrant()}
      />
      </LastUserMessageContext.Provider>
      </ComposerMentionContext.Provider>
    );
  };

  const appLang = resolveAppLanguage(global.settings.language);
  return (
    <RoleFailoverSwitchContext.Provider value={openManualSwitch}>
      <div className={`studio-shell ${zoomClass(zoom)}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`} inert={inert || showSetupModal || networkModalOpen || fullAccessModalOpen || customPermissionModalOpen || cuGrantModalOpen || customTheme.modalOpen || manage !== null || addingRole || retireDialogKey !== null || fallbackRetirement !== null || shortcutHelpOpen || restructureFrozen || shutdownOpen}>
        <div className="cth-essential-slot" data-essential-ui="project-rail" data-theme-safety-guard="true">
        <ProjectRail
          projects={projects}
          activeId={activeId}
          pendingCount={pendingCount}
          settingsActive={!remoteStudio && view === 'settings' && GLOBAL_SETTINGS_TABS.some((t) => t.id === settingsTab)}
          bgStatusMap={global.bgStatusMap}
          lang={appLang}
          onSelect={onSelectProject}
          onCreate={onCreateProject}
          onManage={(id, tab) => setManage({ id, tab })}
          onSettings={onOpenLocalSettings ?? (() => openSettings(project?.id ? 'project' : 'global', 'quota'))}
          showRemoteModeToggle={props.workspaceMode === 'remote' || props.remoteConnectionState?.status === 'connected' || props.remotePaired === true}
          workspaceMode={props.workspaceMode}
          onToggleWorkspaceMode={props.onToggleWorkspaceMode}
          remoteConnected={props.remoteConnectionState?.status === 'connected'}
          onReorderProjects={props.onReorderProjects}
        />
        </div>
        <div className="cth-essential-slot" data-essential-ui="dept-sidebar estop-control settings-entry" data-theme-safety-guard="true">
        <OrgSidebar
          project={project}
          sessions={data.sessions}
          chats={data.chats}
          states={data.states}
          quota={global.quota}
          settings={global.settings}
          lang={appLang}
          probedAt={global.probedAt}
          probing={global.probing}
          onRefreshQuota={() => void global.probe(true)}
          activeKey={primary}
          view={view}
          settingsActive={view === 'settings' && settingsScope === 'project'}
          pendingCount={pendingCount}
          previewCount={data.previews.length}
          estop={data.estop}
          dryRun={data.policy?.dryRun !== false}
          setupLocked={setupLocked}
          onSession={selectSession}
          onView={(v) => {
            if (setupLocked) return;
            if (v === 'office') setBotDismissed(false);
            if (v !== 'session') setPreview(null);
            if (v === 'approvals') openApprovals();
            else if (v === 'settings') openSettings('project', 'project-general');
            else setView(v);
          }}
          onApprovals={() => openApprovals()}
          onPreview={() => {
            if (setupLocked) return;
            const first = data.previews[0];
            if (first) {
              // 목록으로 여는 것이라 `새 시안` 표시는 지우지 않는다(항목을 고를 때 지워진다).
              autoPreviewReservationRef.current = null;
              closeEmulatorDock();
              setPreview(first.source);
              setLibraryList(true);
            }
          }}
          onEstop={data.setEstop}
          onAddRole={() => {
            if (!setupLocked) setAddingRole(true);
          }}
          proposalCount={data.roleProposals.length}
          onShowProposals={openProposalModal}
          onTakeover={() => void data.triggerHeadFailover(headSession === null ? undefined : (data.roleFailovers[headSession.key]?.actingCli ?? undefined))}
          failoverBusy={data.failoverBusy}
          roleFailovers={data.roleFailovers}
          retirementEligibility={data.retirementEligibility}
          retirementPhases={retirementPhases}
          onRetireRole={requestRetirement}
          onManualFailover={openManualFailover}
          onReturnOriginalRole={key => void data.returnOriginalRole(key)}
          onAwayMode={(next) => void global.setAwayMode(next)}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={() => setSidebarCollapsed((v) => !v)}
          blockerPings={data.blockerPings}
        />
        </div>

        {paneWidthCss !== '' && <style data-aistro-pane-width="">{paneWidthCss}</style>}
        <main
          ref={insetCanvasRef}
          className={`inset-canvas${rightPaneTaken ? ' with-preview' : ''}${settingsHelperSidebarActive ? ' with-helper' : ''}${dockedPane === null ? ' full-wide' : ''}${inspectorCollapsed && inspectorAvailable ? ' inspector-collapsed' : ''}${showRightPaneResizer ? ' has-resizer' : ''}${isResizingRightPane ? ' is-resizing' : ''}`}
          data-theme-bg-zone="stage"
        >
          <div className="stage-main">
            {!screensaverActive && computerUseBannerNode}
            {!screensaverActive && (
              <SkydiveAttentionBanner
                state={data.computerUseState}
                estop={data.estop}
                busy={data.skydiveBusy}
                onConfirm={(decision) => void data.confirmSkydive(decision)}
              />
            )}
            <ProjectHeaderBar
              projectName={project.name}
              viewLabel={view === 'settings' ? (settingsScope === 'project' ? '프로젝트 설정' : '전역 설정') : STUDIO_VIEW_LABEL[view]}
              onOpenDeveloperMode={global.settings.developerMode?.enabled === true ? () => {
                openSettings('project', 'project-dev');
              } : undefined}
              deepResearchMode={global.settings.deepResearchMode === true}
              effectiveProjectPermissionMode={effectiveProjectPermissionMode}
              defaultPermissionMode={global.settings.defaultPermissionMode ?? null}
              customPermissionProfile={project.customPermissionProfile ?? null}
              hasFullAccess={hasFullAccess}
              awayActive={away.active}
              disabled={restructureFrozen}
              emulatorDockOpen={emulatorDockVisible}
              onToggleEmulatorDock={setupStageActive || !showAndroidDockButton ? undefined : emulatorDockVisible ? closeEmulatorDock : () => setEmulatorDock((prev) => ({ ...prev, open: true }))}
              customThemeEnabled={customTheme.state.enabled}
              customThemeActive={customTheme.activeTheme !== null}
              onOpenThemeStudio={customTheme.openModal}
              onEmergencyResetTheme={customTheme.resetAll}
              onSelectMode={(mode) => void data.setProjectPermissionMode(mode)}
              onRequestEditCustom={() => setCustomPermissionModalOpen(true)}
              onRequestFullAccess={() => setFullAccessPending({ label: project.name })}
              onDowngradeToProactive={() => void data.setProjectPermissionMode('proactive')}
            />
            {!isRemote && (
              <UpdateBanner
                state={global.updateState}
                installing={global.updateInstalling}
                onDownload={() => void global.downloadUpdate?.()}
                onInstall={() => void global.installUpdate?.()}
                onOpenReleaseUrl={(url) => {
                  if (!isAllowedReleaseUrl(url)) return;
                  window.open(url, '_blank', 'noopener,noreferrer');
                }}
              />
            )}
            {showAwayReturn && away.active && away.source !== 'manual' && (
              <div className="away-banner" role="status">
                <span>자리비움 모드가 자동으로 켜졌습니다. 돌아오셨나요?</span>
                <div className="away-banner-left">
                  <button type="button" className="btn btn-accent btn-sm" onClick={() => void global.setAwayMode(toggleAwayMode(global.settings.awayMode))}>
                    자리비움 해제
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setShowAwayReturn(false)}>계속 유지</button>
                </div>
              </div>
            )}
            {/* TASK-160(DEC-240): 자리비움 ON일 때 앱 최상단 상태 띠(정본 sidebar-away-dock-v1.html) */}
            {away.active && (
              <div className="away-banner" role="status" aria-label="자리비움 모드 상태">
                <div className="away-banner-left">
                  <span className="away-pill">🌙 자리비움 모드 ON</span>
                  <span className="away-banner-status">
                    비치명 자율 진행 · 질문 복귀 시 일괄 처리 · {formatAwayStatusText(global.settings.awayMode)}
                  </span>
                </div>
                <div className="away-banner-left">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setAwayScreensaverDismissed(false);
                      setAwayScreensaverManualOpen(true);
                    }}
                  >
                    화면보호기 보기
                  </button>
                  <button type="button" className="btn btn-accent btn-sm btn-return-away" onClick={() => void global.setAwayMode(toggleAwayMode(global.settings.awayMode))}>
                    복귀하기 (OFF)
                  </button>
                </div>
              </div>
            )}
            {/* TASK-179(DEC-107 · DEC-260) · v1.6.1: 조직 개편 상태 줄(예약됨·실행 중·완료·실패) — 완료/실패는 닫기 버튼 제공 */}
            {(() => {
              const rs = data.restructureState;
              if (!rs || rs.phase === 'idle') return null;
              const dismissible = rs.phase === 'completed' || rs.phase === 'failed';
              const ribbonKey = `${project.id}:${rs.phase}:${rs.updatedAt}`;
              if (dismissible && dismissedRibbonKey === ribbonKey) return null;
              return (
                <div className={`org-ribbon org-ribbon-${rs.phase}`} role="status" aria-label="조직 개편 상태">
                  <strong>{rs.phase === 'scheduled' ? '예약됨' : rs.phase === 'running' ? '실행 중' : rs.phase === 'completed' ? '완료' : '실패'}</strong>
                  <span>{sanitizeDisplayText(rs.error ?? rs.summary, 240)}</span>
                  {rs.step && (
                    <span className="mono small">
                      {rs.step.current}/{rs.step.total}단계 · {sanitizeDisplayText(rs.step.label, 120)}
                    </span>
                  )}
                  {restructureRunning && rs.proposalId && (
                    <span className="mono small">동결 중</span>
                  )}
                  {dismissible && (
                    <button
                      type="button"
                      className="link-btn org-ribbon-close"
                      aria-label="조직 개편 알림 닫기"
                      onClick={() => setDismissedRibbonKey(ribbonKey)}
                    >
                      닫기 ×
                    </button>
                  )}
                </div>
              );
            })()}
            {data.demo && <div className="demo-banner">데모 모드 — 앱 IPC 미연결(단독/스모크 실행). 모든 데이터는 합성 예시입니다.</div>}
            {data.notice && (
              <div className="demo-banner row-between" role="status">
                <span>{data.notice}</span>
                <button type="button" className="link-btn" onClick={data.clearNotice}>
                  닫기
                </button>
              </div>
            )}
            {showSetupSession && !setupStageActive && (
              <div className="setup-resume-bar" role="status" aria-label="Set-UP 세션 진행 중 안내">
                <span>Set-UP 세션 진행 중입니다.</span>
                <button
                  type="button"
                  className="btn btn-accent btn-sm"
                  onClick={() => {
                    data.resumeSetupSession();
                    setView('session');
                  }}
                >
                  Set-UP으로 돌아가기
                </button>
              </div>
            )}
            {setupStageActive && (
              data.setupSession !== null ? (
                <Suspense fallback={LAZY_FALLBACK}>
                  <SetupSessionView
                    state={data.setupSession}
                    transcript={data.setupTranscript}
                    draftKey={project.id}
                    dynamicModelsByCli={data.dynamicModelsByCli}
                    onSubmitAnswer={(text, attachments) => data.runSetupAction({
                      type: 'answer',
                      text: text === '' ? ' ' : text, // 첨부만 보낼 때: 스키마는 1자 이상을 요구하고 메인은 공백을 빈 답변으로 본다.
                      ...(attachments ? { attachments } : {}),
                    })}
                    onChangeInterviewDepth={(depth) => void data.runSetupAction({ type: 'set-depth', depth })}
                    onFinishInterviewEarly={() => void data.runSetupAction({ type: 'finish-early' })}
                    onRevisePlan={(feedback) => void data.runSetupAction({ type: 'revise-plan', feedback })}
                    onConfirmPlan={() => void data.runSetupAction({ type: 'confirm-plan' })}
                    onSelectOrgMode={(mode) => void data.runSetupAction({ type: 'set-org-mode', mode })}
                    onSelectEfficiencyStage={(stage) => void data.runSetupAction({ type: 'set-efficiency-stage', stage })}
                    onUpdateCustomRoles={(roles) => void data.runSetupAction({ type: 'set-custom-roles', roles })}
                    onAcknowledgeNotice={() => void data.runSetupAction({ type: 'ack-notice' })}
                    onStartApply={() => void data.runSetupAction({ type: 'apply' })}
                    onEmergencyStop={() => void data.runSetupAction({ type: 'abort' })}
                    onDeferSetup={data.deferSetupSession}
                    onCancelSetup={() => {
                      void data.cancelSetupSession().then(() => {
                        onFinishPendingSetup?.();
                      });
                    }}
                    onBackToPlanning={() => void data.backSetupToPlanning()}
                    onBackToOrgDesign={() => void data.backSetupToOrgDesign()}
                    onEnterHead={() => {
                      data.dismissSetupSession();
                      onFinishPendingSetup?.();
                      if (headSession) selectSession(headSession.key);
                      else setView('session');
                    }}
                    onRetry={() => void data.backSetupToOrgDesign()}
                    attachmentsDisabled={isRemote}
                    {...(isRemote ? REMOTE_SETUP_INSTALLS : {})}
                  />
                </Suspense>
              ) : (
                <p className="v15-empty" role="status">Set-UP 세션을 준비하는 중입니다…</p>
              )
            )}
            <ZoneErrorBoundary zoneName="중앙 작업 무대" resetKey={`${project.id}:${view}:${primarySession?.key ?? ''}`}>
            {!setupStageActive && (<>
            {view === 'office' && !screensaverActive && renderOfficeViewNode(true)}
            {view === 'worktree' && (
              <Suspense fallback={LAZY_FALLBACK}>
                <WorkTreeView
                  projectId={project.id}
                  demo={data.demo}
                  onOpenHeadChat={headSession ? () => selectSession(headSession.key) : undefined}
                  onOpenAiChat={(ai) => {
                    if (ai === null) return;
                    const cli = aiToCli(ai);
                    const target = data.sessions.find((s) => s.role.cli === cli)
                      ?? data.sessions.find((s) => s.role.rank === 'Head');
                    if (target) selectSession(target.key);
                  }}
                  onOpenPreview={(path) => void openConversationPreview(path)}
                />
              </Suspense>
            )}
            {view === 'approvals' && renderApprovalCenterNode(selectSession)}
            {view === 'settings' && (
              <Suspense fallback={LAZY_FALLBACK}>
                <SettingsView
                  key={`${settingsScope}:${settingsTarget.seq}`}
                  scope={settingsScope}
                  initialTab={settingsTarget.tab}
                  policy={data.policy}
                  diagnose={diagnose}
                  theme={theme}
                  global={global}
                  projectId={project.id}
                  projectName={project.name}
                  projectPath={project.dirPath}
                  projectPermissionMode={effectiveProjectPermissionMode}
                  projectCustomPermissionProfile={project.customPermissionProfile ?? null}
                  projectAllowHighCostAutoDispatch={project.allowHighCostAutoDispatch}
                  onSelectProjectPermissionMode={(mode) => void data.setProjectPermissionMode(mode)}
                  onSaveProjectPermission={(mode, opts) => void data.setProjectPermissionMode(mode, opts)}
                  onRequestEditCustomPermission={() => setCustomPermissionModalOpen(true)}
                  onRequestProjectFullAccess={() => setFullAccessPending({ label: project.name })}
                  onTheme={onTheme}
                  onActiveTabChange={setSettingsTab}
                  onPolicy={(p) => void data.updatePolicy(p)}
                  onOpenSetup={onOpenSetup}
                  onDiagnosed={props.onDiagnosed}
                  onOpenProjectWizard={props.onOpenProjectWizard ?? (() => onCreateProject())}
                  onCancelInstall={props.onCancelInstall}
                  onOpenRemotePcConnect={props.onOpenRemotePcConnect}
                  departments={mcpDepartments}
                  computerUseState={data.computerUseState}
                  skydiveBusy={data.skydiveBusy}
                  onSkydiveConfirm={(decision) => void data.confirmSkydive(decision)}
                  remoteConnectionState={props.remoteConnectionState}
                  remoteHostLabel={props.remoteHostLabel}
                  remoteProjectCount={props.remoteProjects?.length ?? 0}
                  remotePairingSubmitting={props.remotePairingSubmitting}
                  remotePairingError={props.remotePairingError}
                  onSubmitRemotePairing={props.onSubmitRemotePairing}
                  onSwitchToLocal={props.onSwitchToLocal}
                  remotePaired={props.remotePaired}
                  onReconnectRemote={props.onReconnectRemote}
                  onRequestMcpOrgIntro={(server: McpToolServer) => {
                    if (!headSession) {
                      data.setNotice('현재 활성 Head 세션이 없어 조직 개편 논의를 시작할 수 없습니다.');
                      return;
                    }
                    const prompt = buildMcpOrgIntroPrompt(server);
                    data.sendChat(headSession.key, prompt);
                    selectSession(headSession.key);
                  }}
                />
              </Suspense>
            )}
            </>)}
            {/* TASK-287(REQ-2 · Q-291:1): Head 창 1줄 @부서명 참조 알림 — Head 답변은 만들지 않고 해당 부서로만 전달됐음을 알린다. */}
            {mentionNotice !== null && (
              <div className="v16-mention-notice demo-banner row-between" role="status" aria-live="polite">
                <span>
                  @{mentionNotice.dept}에게 전달됨({mentionNotice.queued ? '예약' : '즉시'}) — Head 답변 없이 해당 부서로 바로 보냈습니다.
                </span>
                <span className="row">
                  <button
                    type="button"
                    className="v16-btn v16-btn--ghost"
                    onClick={() => {
                      selectSession(mentionNotice.roleKey);
                      setMentionNotice(null);
                    }}
                  >
                    이동 ↗
                  </button>
                  <button type="button" className="v16-btn v16-btn--ghost" aria-label="멘션 알림 닫기" onClick={() => setMentionNotice(null)}>
                    닫기
                  </button>
                </span>
              </div>
            )}
            {/* 세션 무대는 다른 화면(오피스·설정)에서도 숨긴 채 유지한다: 비상 터미널이 다시 만들어지면 이전 출력을 잃는다. */}
            <div className={`stage-split${view === 'session' && !showSetupSession ? '' : ' hidden'}`}>
              {visibleKeys.length === 0 && <div className="empty">이 프로젝트에는 세션이 없습니다.</div>}
              {placements.map(({ key, slot }) => {
                if (screensaverActive && headSession !== null && key === headSession.key) return null;
                return renderSessionStageNode(key, slot);
              })}
            </div>
            </ZoneErrorBoundary>
          </div>
          {showRightPaneResizer && (
            <RightPaneResizer
              mode={activeRightPaneMode}
              width={widthForMode(activeRightPaneMode)}
              onPointerDown={handleResizerPointerDown}
              onDoubleClick={handleResizerDoubleClick}
              onKeyDown={handleResizerKeyDown}
            />
          )}
          {dockedPane !== null && (
            <ZoneErrorBoundary
              zoneName={activeRightPaneMode === 'preview' ? '프리뷰 패널' : '인스펙터 패널'}
              resetKey={`${project.id}:${activeRightPaneMode}:${preview ? sourceLabel(preview) : ''}:${botKey ?? ''}`}
            >
              {dockedPane}
            </ZoneErrorBoundary>
          )}
        </main>

      </div>
      {screensaverActive && (
        <Suspense fallback={null}>
          <AwayScreensaverShell
            projectName={project.name}
            awayStartedAt={away.updatedAt || null}
            busyCount={busyCount}
            totalCount={data.sessions.length}
            estop={data.estop}
            officeContent={renderOfficeViewNode(true, true)}
            approvalModalOpen={awayApprovalOpen}
            approvalCount={pendingCount}
            approvalContent={renderApprovalCenterNode((k) => {
              setAwayApprovalOpen(false);
              setAwayScreensaverDismissed(true);
              setAwayScreensaverManualOpen(false);
              selectSession(k);
            })}
            onCloseApprovalModal={() => setAwayApprovalOpen(false)}
            botPopup={awayBotPopup}
            onCloseBotPopup={() => setAwayBotKey(null)}
            onOpenBotChat={(k) => {
              setAwayBotKey(null);
              setAwayScreensaverDismissed(true);
              setAwayScreensaverManualOpen(false);
              selectSession(k);
            }}
            renderHeadChat={(visible) => headSession ? renderSessionStageNode(headSession.key, 'first', visible) : null}
            headLabel={headSession ? headSession.role.dept : '지휘실 (Head)'}
            headStatusLabel={headState !== undefined && isWorking(headState) ? '응답 중' : '대기 중'}
            headThinking={headState !== undefined && isWorking(headState)}
            headUnreadCount={headView?.openApprovals.length ?? 0}
            modalOpen={shortcutHelpOpen || anyModalOpen}
            onTemporaryExit={() => {
              setAwayScreensaverDismissed(true);
              setAwayScreensaverManualOpen(false);
            }}
            onExitAway={() => void global.setAwayMode(toggleAwayMode(global.settings.awayMode))}
            onToggleEstop={data.setEstop}
          />
        </Suspense>
      )}
      <Suspense fallback={null}>
      {showSetupModal && (
        <ProjectSetupModal
          project={project}
          topic={pendingSetup.topic}
          headState={headState}
          startError={headStartError}
          kickoff={headView && kickoffSent(headView) ? 'sent' : 'waiting'}
          onReadyEnter={() => onFinishPendingSetup?.()}
          onSkip={() => {
            setView('session');
            onFinishPendingSetup?.();
          }}
          onOpenTerminal={() => {
            // 네이티브 대화에서는 승인·종료 사유가 Head 대화창에 있다. Head 대화로 이동한다.
            if (headSession) selectSession(headSession.key);
            onFinishPendingSetup?.();
          }}
          onRestartHead={() => {
            if (headSession === null) return;
            if (headHighCost) {
              // 초고비용 Head 재시작은 대화창 시작 배너의 동의 체크를 거친다.
              selectSession(headSession.key);
              onFinishPendingSetup?.();
              return;
            }
            void data.startSession(headSession.key);
          }}
          highCostStart={
            headSession !== null && headHighCost && headSession.sessionId === null
              ? { label: `${headSession.role.model} + ${headSession.role.effort}`, onStart: () => void data.startSession(headSession.key, true) }
              : null
          }
        />
      )}
      {addingRole && <AddRoleModal dynamicModelsByCli={data.dynamicModelsByCli} project={project} plans={plans} onClose={closeAddRole} onUpdated={props.onProjectUpdated} />}
      {manageProject && manage && (
        <ProjectManageModal
          dynamicModelsByCli={data.dynamicModelsByCli}
          project={manageProject}
          slotUse={manageProject.id === project.id ? slotUse : null}
          initialTab={manage.tab}
          globalPlans={globalPlans}
          onOpenGlobalSettings={() => { setManage(null); openSettings(project?.id ? 'project' : 'global'); }}
          onClose={() => {
            if (manage.removeOnClose) props.onProjectDeleted(manage.id);
            setManage(null);
          }}
          onUnlisted={(id) => unlistedRef.current(id)}
          onUpdated={props.onProjectUpdated}
          onDeleted={(id) => {
            setManage(null);
            props.onProjectDeleted(id);
          }}
          retirementEligibility={manageProject.id === project.id ? data.retirementEligibility : undefined}
          onRetireRole={manageProject.id === project.id ? requestRetirement : undefined}
        />
      )}
      {manualTarget && retirementPhases[manualTarget.key] === undefined && (
        <ManualFailoverModal
          key={`${project.id}:${manualTarget.key}:${manualSwitchMode ? 'switch' : 'takeover'}`}
          dept={manualTarget.role.dept}
          originalCli={manualTarget.role.cli}
          rank={manualTarget.role.rank}
          currentCli={manualCurrentCli ?? manualTarget.role.cli}
          acting={manualActing}
          switchMode={manualSwitchMode}
          state={data.states[manualTarget.key]}
          awaitingApproval={(data.chats[manualTarget.key]?.openApprovals.length ?? 0) > 0}
          pending={data.roleFailoverBusy[manualTarget.key] ?? (manualTarget.role.rank === 'Head' ? data.failoverBusy : false)}
          plans={plans}
          quota={global.quota}
          onClose={() => {
            if (activeProjectIdRef.current === project.id) {
              setManualFailoverKey(key => key === manualTarget.key ? null : key);
              setManualSwitchMode(false);
            }
          }}
          onConfirm={async (candidateCli, selection, allowHighCost) => {
            if (ipc === null) return { ok: false, error: '앱 연결을 확인할 수 없습니다.' };
            // TASK-202(DEC-287): 다른 AI로 전환 = 활성 대행을 먼저 원래 AI로 되돌린 뒤 선택한 AI로 다시 취임한다.
            if (manualSwitchMode && manualActing) {
              const back = await ipc.invoke('role:failover-return', { projectId: project.id, roleKey: manualTarget.key });
              if (!back.ok) return { ok: false, error: back.error ?? '원래 AI로 되돌리지 못해 다른 AI로 전환하지 못했습니다.' };
            }
            return ipc.invoke('role:failover-trigger', { projectId: project.id, roleKey: manualTarget.key, candidateCli, selection, allowHighCost });
          }}
        />
      )}
      {retireDialogKey && project.roles[Number(retireDialogKey.replace(/^role-/, ''))] && (
        <RetireRoleDialog
          mode="confirm"
          role={project.roles[Number(retireDialogKey.replace(/^role-/, ''))]!}
          onStart={startRetirement}
          onCancel={() => setRetireDialogKey(null)}
        />
      )}
      {fallbackRetirement && (
        <RetireRoleDialog
          mode="fallback"
          role={fallbackRetirement.role}
          summary={fallbackRetirement.report ?? ''}
          reason={fallbackRetirement.fallbackReason ?? '응답을 받을 수 없음'}
          onContinue={() => data.continueRetirementWithFallback(fallbackRetirement.retireId)}
          onCancel={() => data.cancelRoleRetirement(fallbackRetirement.retireId)}
        />
      )}
      {shortcutHelpOpen && <ShortcutHelpModal onClose={() => setShortcutHelpOpen(false)} />}
      {customPermissionModalOpen && (
        <div className="cth-essential-slot" data-essential-ui="approval-modal" data-theme-safety-guard="true">
          <CustomPermissionModal
            profile={project.customPermissionProfile ?? null}
            onCancel={() => setCustomPermissionModalOpen(false)}
            onSave={(profile) => {
              setCustomPermissionModalOpen(false);
              void data.setProjectPermissionMode('custom', {
                customPermissionProfile: profile,
                allowHighCostAutoDispatch: profile.grants['ai-high-cost-dispatch'] === true,
              });
            }}
          />
        </div>
      )}
      {fullAccessPending !== null && (
        <div className="cth-essential-slot" data-essential-ui="approval-modal" data-theme-safety-guard="true">
        <FullAccessConfirmModal
          targetLabel={fullAccessPending.label}
          onCancel={() => setFullAccessPending(null)}
          onConfirm={() => {
            setFullAccessPending(null);
            void data.setProjectPermissionMode('full-access');
          }}
        />
        </div>
      )}
      {customTheme.modalOpen && (
        <ThemeStudioModal
          open={customTheme.modalOpen}
          permissionMode={runtimePermissionMode}
          projectId={project.id}
          projectName={project.name}
          onClose={customTheme.closeModal}
          onSendToHead={(prompt) => {
            if (!headSession) {
              data.setNotice('현재 활성 Head 세션이 없어 테마 제작 요청을 보낼 수 없습니다.');
              return false;
            }
            const ok = data.sendChat(headSession.key, prompt);
            if (ok) {
              customTheme.closeModal();
              selectSession(headSession.key);
            }
            return ok;
          }}
        />
      )}
      {shutdownOpen && global.shutdownProgress && (
        <ShutdownModal
          progress={global.shutdownProgress}
          onCancel={() => void global.cancelShutdown()}
          onForce={() => void global.startShutdown(true)}
        />
      )}
      {/* TASK-309(DEC-477): 조직 개편·부서 제안 중앙 팝업 */}
      {proposalModalOpen && data.roleProposals.length > 0 && (
        <RoleProposalModal
          proposals={data.roleProposals}
          roles={project.roles}
          plans={plans}
          onDecide={decideProposal}
          onRestructure={onRestructure}
          restructureState={data.restructureState}
          busyCount={busyCount}
          onClose={closeProposalModal}
        />
      )}
      </Suspense>
      {/* TASK-179(DEC-107 · Q-32) · UX-G24: 조직 개편 실행 중 동결 오버레이 — 열릴 때 포커스 이동, 닫힐 때 복원 */}
      {restructureFrozen && data.restructureState && (
        <div className="setup-backdrop org-freeze-backdrop" role="presentation">
          <section
            ref={orgFreezeModalRef}
            tabIndex={-1}
            className="panel org-freeze-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="org-freeze-title"
          >
            <div className="panel-head">
              <strong id="org-freeze-title">조직 개편 실행 중 — 입력 동결</strong>
              <span className="pill tone-warn">동결</span>
            </div>
            <div className="panel-body">
              <p className="small secondary">
                조직 개편이 끝날 때까지 입력과 조작이 잠깁니다. 끝나면 자동으로 풀립니다.
              </p>
              <p>{sanitizeDisplayText(data.restructureState.summary || '조직 개편을 실행하고 있습니다.', 300)}</p>
              {data.restructureState.step && (
                <div className="org-freeze-step" role="status" aria-label="조직 개편 진행 단계">
                  <span className="mono">
                    {data.restructureState.step.current}/{data.restructureState.step.total}단계
                  </span>
                  <span>{sanitizeDisplayText(data.restructureState.step.label, 160)}</span>
                  <div className="org-status-bar" role="progressbar" aria-valuemin={0} aria-valuemax={data.restructureState.step.total} aria-valuenow={data.restructureState.step.current}>
                    <span className={`org-status-bar-fill ${pctClass(data.restructureState.step.total > 0 ? (data.restructureState.step.current / data.restructureState.step.total) * 100 : 0)}`} />
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
      {/* TASK-325(REQ-1·2): 인터넷 연결 끊김 중앙 팝업 · 닫기 후 오프라인 배지 · 온라인 복구 알림 */}
      <Suspense fallback={null}>
        <NetworkStatusModal onModalOpenChange={setNetworkModalOpen} />
      </Suspense>
      {/* TASK-544(DEC-581): AI 조작 예정 HUD — 보여 줄 이벤트가 없으면 DOM에 나타나지 않는다. */}
      <ComputerUseOverlay events={data.computerUseOverlayEvents} />
      {/* TASK-422(REQ-3): 어떤 화면(자리비움 화면보호기 포함)에 있든 최상위로 뜨는 Computer Use 1회 허가 요청 팝업 */}
      {cuGrantModalOpen && (
        <div className="cth-essential-slot" data-essential-ui="approval-modal" data-theme-safety-guard="true">
        <ComputerUseGrantModal
          state={data.computerUseState}
          estopActive={data.estop}
          onGrant={() => {
            if (cuGrantTargetRoleKey) void data.grantComputerUse(cuGrantTargetRoleKey);
          }}
          onDismiss={() => {
            setDismissedCuReqKey(cuReqKey);
            void data.revokeComputerUseGrant();
          }}
          onEmergencyStop={() => data.setEstop(true)}
        />
        </div>
      )}
    </RoleFailoverSwitchContext.Provider>
  );
}
