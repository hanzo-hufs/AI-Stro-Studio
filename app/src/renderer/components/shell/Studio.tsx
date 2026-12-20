/**
 * 4-Zone 지휘실: ① 프로젝트 레일(우클릭 관리 · 하단 ⚙) ② 부서·세션 사이드바(🏢 오피스 버튼)
 * ③ 메인 무대(2D 픽셀 오피스 · 네이티브 대화 1분할/2분할 + Score Strip · 6탭 전역 설정)
 * ④ 오른쪽 인스펙터(배정 컨펌 · 봇 정보) ↔ 라이브러리. 민감 승인함은 오른쪽 서랍.
 * START.md 킥오프는 메인 프로세스가 보낸다(C-07 KICKOFF_RULE). 지휘실은 기록(origin 'kickoff')으로 전송 여부만 읽는다.
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { BotConditionTier, ProjectSummary, SetupDiagnoseResult } from '../../../../contracts/ipc-channels';
import type { ChatPermissionMode } from '../../../../contracts/protocol-engine';
import { PREVIEW_EXTENSIONS, PREVIEW_KINDS, type PreviewSource } from '../../../../contracts/preview-viewer';
import { errorText, getIpc } from '../../data/bridge';
import type { GlobalData } from '../../data/useGlobal';
import { useReportBubbles } from '../../data/useReportBubbles';
import { useActiveLedger } from '../../data/reportLedger';
import { hasOpenSensitiveGate, useStudio } from '../../data/useStudio';
import { canSwitchSurface, emptyChatView, kickoffSent } from '../../logic/chat-stream';
import { needsHighCostConsent, type DispatchRole } from '../../logic/dispatch';
import { aiToCli, type AiKey } from '../../logic/wizard';
import { conditionOf, isWorking, type OfficeZone } from '../../logic/office';
import {
  claimAutoPreview,
  parsePreviewAutoOpenKeys,
  parsePreviewLinks,
  previewAutoOpenKey,
  previewReadErrorText,
  PREVIEW_AUTO_OPEN_STORAGE_KEY,
  sourceLabel,
  serializePreviewAutoOpenKeys,
  shouldAutoOpenPreview,
} from '../../logic/preview-links';
import { effectivePlans, type ProjectManageTabId } from '../../logic/project-manage';
import { createAwayReturnSignal, formatAwayStatusText, resolveAwayMode, toggleAwayMode } from '../../logic/away';
import { buildProgressReportRequest } from '../../logic/progress-report';
import { sanitizeDisplayText } from '../../logic/readable';
import type { SlotUse } from '../../logic/roles';
import { resolveGlobalPlans } from '../../logic/quota';
import { remoteApprovalTargetText } from '../../logic/remote-approval';
import { isAllowedReleaseUrl, SESSION_PERMISSION_MODE_OPTIONS, type SettingsScope, type SettingsTabId } from '../../logic/settings';
import { reconcileStage, selectStageSession, stageKey, stagePlacements, type StageSlot } from '../../logic/stage';
import type { ThemeName } from '../../logic/tokens';
import { fileSource } from '../../preview/registry';
import { RoleFailoverSwitchContext } from './RoleFailoverBanner';
import { DevModeBadge } from '../dev-mode';
import { RoleProposalCard, type DecideProposal, type RestructureApplyInput } from '../project/RoleProposalCard';
import { SessionStage, resolveSessionPermissionMode } from '../session/SessionStage';
import { UpdateBanner } from './UpdateBanner';
import { ComputerUseBanner } from './ComputerUseBanner';
import { ComputerUseGrantModal, computerUseRequestKey, shouldShowComputerUseGrantModal } from './ComputerUseGrantModal';
import type { ApprovalCenterFilter } from '../views/ApprovalCenterView';
import { buildConfirmBoardItems } from '../../logic/office-confirm-board';
import { pctClass } from '../../logic/gauge';
import { resolveAppLanguage } from '../../logic/i18n';
import { Inspector } from './Inspector';
import { OrgSidebar, type StudioView } from './OrgSidebar';
import { ProjectRail } from './ProjectRail';
import { RemoteApprovalChallengeCard } from '../remote-approval/RemoteApprovalChallengeCard';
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

interface Props {
  readonly projects: readonly ProjectSummary[];
  readonly activeId: string;
  readonly theme: ThemeName;
  readonly diagnose: SetupDiagnoseResult | null;
  readonly global: GlobalData;
  readonly onTheme: (t: ThemeName) => void;
  readonly onSelectProject: (id: string) => void;
  readonly onCreateProject: () => void;
  readonly onOpenSetup: () => void;
  readonly onProjectUpdated: (p: ProjectSummary) => void;
  readonly onProjectDeleted: (projectId: string) => void;
  /** 전체 화면 대화상자가 떠 있으면 true → 배경 지휘실 전체를 inert로 막는다. */
  readonly inert?: boolean;
  /** 방금 생성한 프로젝트의 초기 셋업 팝업 정보(완료 전까지 배경 블러·차단). */
  readonly pendingSetup?: { readonly projectId: string; readonly topic: string } | null;
  readonly onFinishPendingSetup?: () => void;
}

/** TASK-194(DEC-271 · REQ-2) · TASK-396(REQ-3): 대형 뷰·모달은 React.lazy로 지연 로드해 메인 번들을 <500 kB로 분할한다. */
const OfficeView = lazy(() => import('../office/OfficeView').then((m) => ({ default: m.OfficeView })));
const SettingsView = lazy(() => import('../views/SettingsView').then((m) => ({ default: m.SettingsView })));
const PreviewPane = lazy(() => import('../preview/PreviewPane').then((m) => ({ default: m.PreviewPane })));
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

/** TASK-194-R1(DEC-275): 표시 헬퍼는 `logic/preview-links.ts`를 쓴다(PreviewPane 정적 참조 0). */
const LAZY_FALLBACK = <div className="lazy-loading small muted">화면 불러오는 중…</div>;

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
  readonly hasFullAccess: boolean;
  readonly awayActive: boolean;
  readonly disabled?: boolean;
  readonly onSelectMode: (mode: ChatPermissionMode) => void;
  readonly onRequestFullAccess: () => void;
  readonly onDowngradeToProactive: () => void;
}

/**
 * TASK-337(DEC-495 · Q-320: 1안): 프로젝트 최상단 헤더 바 — 어느 화면(오피스·채팅·작업 트리 등)에서나
 * 프로젝트 전체 권한을 단일 드롭다운으로 제어하고 전체 권한 경고·즉시 복귀 버튼을 제공한다.
 */
export function ProjectHeaderBar({
  projectName,
  viewLabel,
  onOpenDeveloperMode,
  deepResearchMode = false,
  effectiveProjectPermissionMode,
  defaultPermissionMode,
  hasFullAccess,
  awayActive,
  disabled = false,
  onSelectMode,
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
        <label className="v18-proj-perm-label" htmlFor="project-permission-mode">
          프로젝트 권한
        </label>
        <select
          id="project-permission-mode"
          className={`select v18-proj-perm-select${permission.mode === 'full-access' ? ' v18-proj-perm-select--danger' : ''}`}
          aria-label="프로젝트 권한"
          value={permission.mode}
          disabled={disabled}
          title={permissionTitle}
          onChange={(event) => {
            const nextMode = event.target.value as ChatPermissionMode;
            if (nextMode === 'full-access' && permission.mode !== 'full-access') {
              onRequestFullAccess();
              return;
            }
            onSelectMode(nextMode);
          }}
        >
          {SESSION_PERMISSION_MODE_OPTIONS.map((option) => (
            <option key={option.id} value={option.id} title={option.hint}>
              {option.label}
            </option>
          ))}
        </select>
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

export function Studio(props: Props) {
  const { projects, activeId, theme, diagnose, global, onTheme, onSelectProject, onCreateProject, onOpenSetup, inert = false, pendingSetup = null, onFinishPendingSetup } = props;
  const project = projects.find((p) => p.id === activeId) ?? null;
  const activeProjectIdRef = useRef(project?.id ?? null);
  activeProjectIdRef.current = project?.id ?? null;
  // TASK-207(DEC-276 · Q-167): 화면에 보이는 세션(주·보조 무대)을 복원 순서·최근에 본 세션으로 알린다.
  const visibleStageRef = useRef<readonly string[]>([]);
  const data = useStudio(project, props.onProjectUpdated, visibleStageRef);
  const ipc = getIpc();
  const startView: StudioView = global.settings.defaultStartView === 'office' ? 'office' : 'session';
  const [view, setView] = useState<StudioView>(startView);
  const [settingsScope, setSettingsScope] = useState<SettingsScope>('global');
  const [settingsTarget, setSettingsTarget] = useState<{ readonly seq: number; readonly tab?: SettingsTabId }>({ seq: 0 });
  const openSettings = useCallback((scope: SettingsScope, tab?: SettingsTabId) => {
    setPreview(null);
    setSettingsScope(scope);
    setSettingsTarget((prev) => ({ seq: prev.seq + 1, tab }));
    setView('settings');
  }, []);
  useEffect(() => {
    if (view === 'guide') openSettings('global', 'guide');
  }, [view, openSettings]);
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
    setPreview(null);
    setApprovalFilter(filter);
    setView('approvals');
  };
  const [primary, setPrimary] = useState<string | null>(null);
  const [secondary, setSecondary] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewSource | null>(null);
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
  const [manage, setManage] = useState<{ readonly id: string; readonly tab: ProjectManageTabId } | null>(null);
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
  const [inspectorCollapsed, setInspectorCollapsed] = useState<boolean>(() => loadPanelCollapsed(undefined, INSPECTOR_PANEL_COLLAPSED_STORAGE_KEY));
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
    [headSession, headState, headView, headStartError],
  );
  // TASK-269(DEC-423 · DEC-440): 임시 Set-UP 4단계 세션이 있으면 구형 셋업 팝업 대신 메인 무대에 SetupSessionView를 표시한다.
  const showSetupSession =
    project !== null &&
    !data.demo &&
    (project.setupPending === true ||
      (data.setupSession !== null &&
        data.setupSession.projectId === project.id &&
        (data.setupSession.active || data.setupSession.phase === 'completed' || data.setupSession.phase === 'aborted' || data.setupSession.phase === 'error')));
  // TASK-418(REQ-2): Set-UP 진행 중에도 좌측 메뉴(오피스·설정·작업 트리·컨펌함)로 이동할 수 있게 view === 'session'일 때만 Set-UP 화면을 점유한다.
  const setupStageActive = showSetupSession && view === 'session';
  const prevSetupEntryRef = useRef<string | null>(null);
  useEffect(() => {
    const entryKey = showSetupSession && project !== null ? project.id : null;
    if (entryKey !== null && prevSetupEntryRef.current !== entryKey) {
      setView('session');
    }
    prevSetupEntryRef.current = entryKey;
  }, [showSetupSession, project?.id]);
  const showSetupModal = project !== null && pendingSetup !== null && pendingSetup.projectId === project.id && !data.demo && !project.setupPending && !showSetupSession;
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
  const confirmBoardItems = useMemo(() => buildConfirmBoardItems({
    sessions: data.sessions,
    chats: data.chats,
    gates: data.gates,
    switches: data.switches,
    issued: data.issued,
    roleProposals: data.roleProposals,
    roleFailovers: data.roleFailovers,
    retirements: data.retirements,
    taskTitles: data.taskTitles,
  }, Date.now()), [data.sessions, data.chats, data.gates, data.switches, data.issued, data.roleProposals, data.roleFailovers, data.retirements, data.taskTitles]);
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
  const previewScreenRef = useRef({ view, visibleKeys, preview });
  previewScreenRef.current = { view, visibleKeys, preview };
  const processedAutoPreviewKeysRef = useRef<Set<string> | null>(null);
  const pendingPreviewReadsRef = useRef(new Set<string>());
  const pendingManualPreviewPathsRef = useRef(new Set<string>());
  const autoPreviewClaimRef = useRef<string | null>(null);
  const autoPreviewCandidates = useMemo<readonly AutoPreviewCandidate[]>(() => {
    const candidates: AutoPreviewCandidate[] = [];
    const candidateKeys = new Set<string>();
    for (const session of data.sessions) {
      const chat = data.chats[session.key];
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
  }, [data.chats, data.sessions, project?.id]);

  const loadProcessedAutoPreviewKeys = useCallback((): Set<string> => {
    if (processedAutoPreviewKeysRef.current !== null) return processedAutoPreviewKeysRef.current;
    try {
      processedAutoPreviewKeysRef.current = parsePreviewAutoOpenKeys(window.localStorage.getItem(PREVIEW_AUTO_OPEN_STORAGE_KEY));
    } catch (error) {
      data.setNotice(`자동 프리뷰 중복 방지 기록을 읽지 못했습니다: ${sanitizeDisplayText(errorText(error), 300)}`);
      processedAutoPreviewKeysRef.current = new Set();
    }
    return processedAutoPreviewKeysRef.current;
  }, [data.setNotice]);

  const markAutoPreviewProcessed = useCallback((key: string): boolean => {
    const seen = loadProcessedAutoPreviewKeys();
    if (!claimAutoPreview(seen, key)) return false;
    try {
      window.localStorage.setItem(PREVIEW_AUTO_OPEN_STORAGE_KEY, serializePreviewAutoOpenKeys(seen));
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
        shouldAutoOpenPreview(automatic.sessionKey, current.view, current.visibleKeys, current.preview !== null, pendingManualPreviewPathsRef.current.size > 0)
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
      const result = await ipc.invoke('preview:read', { path: source.path });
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
          shouldAutoOpenPreview(automatic.sessionKey, current.view, current.visibleKeys, current.preview !== null, pendingManualPreviewPathsRef.current.size > 0));
      if (shouldOpen) {
        autoPreviewReservationRef.current = automatic?.key ?? null;
        setNewPreviewPaths((previous) => {
          if (!previous.has(sourceKey)) return previous;
          const next = new Set(previous);
          next.delete(sourceKey);
          return next;
        });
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

  const selectPreview = useCallback((source: PreviewSource) => {
    autoPreviewReservationRef.current = null;
    const key = sourceLabel(source);
    setNewPreviewPaths((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
    setLibraryList(false);
    setPreview(source);
  }, []);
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
  const plans = effectivePlans(project, globalPlans).plans;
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
  const manageProject = manage ? (projects.find((p) => p.id === manage.id) ?? null) : null;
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
  const proposalCard =
    data.roleProposals.length > 0 ? <RoleProposalCard key={project.id} proposals={data.roleProposals} roles={project.roles} plans={plans} onDecide={decideProposal} onRestructure={onRestructure} restructureState={data.restructureState} busyCount={busyCount} onOpenModal={openProposalModal} /> : undefined;
  // TASK-179(DEC-107 · Q-32): 개편 실행 중 동결 — 입력·조작을 막는 오버레이 모달. 상태 줄은 대화(무대) 상단에도 표시한다.
  const restructureFrozen = data.restructureState?.frozen === true;
  const restructureRunning = data.restructureState?.phase === 'running';
  // TASK-182(Q-27:2 · DEC-95): 안전 종료 프로토콜 진행 중 — 동결 모달과 PreviewPane suspended를 함께 건다.
  const shutdownOpen = global.shutdownProgress?.flow === 'running';

  const dispatchContext = {
    issued: data.issued,
    roles: dispatchRoles,
    plans,
    conditions,
    allowAutoHighCost: global.settings.allowAutoRecommendHighCost,
    quota: global.quota,
    onConfirm: data.dispatchConfirm,
    onDismiss: data.dismissIssued,
    taskTitles: data.taskTitles,
  };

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
  const anyModalOpen = showSetupModal || networkModalOpen || fullAccessModalOpen || cuGrantModalOpen || addingRole || (manageProject !== null && manage !== null) || manualFailoverOpen || retireDialogOpen || fallbackRetirement !== null || shortcutHelpOpen || restructureFrozen || shutdownOpen || proposalModalOpen;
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
            run(() => openSettings('global', 'quota'));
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
  }, [shortcutHelpOpen, anyModalOpen, primary, data.chats, data.interrupt]);
  // TASK-321(REQ-3 · DEC-478) · TASK-337(DEC-495): 프로젝트 단위 권한 해석 및 `'full-access'` 활성 판별.
  const effectiveProjectPermissionMode = project.permissionMode ?? null;
  const projectPermission = resolveSessionPermissionMode(null, effectiveProjectPermissionMode, global.settings.defaultPermissionMode ?? null);
  const hasFullAccess =
    projectPermission.mode === 'full-access' ||
    data.sessions.some((s) => data.chats[s.key]?.permissionMode === 'full-access');
  const inspectorAvailable = preview !== null || view === 'worktree' || view === 'guide' || botSession !== null ? false : true;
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
      />
    </Suspense>
  ) : view === 'worktree' ? (
    // TASK-172(DEC-254): 작업 트리 화면에서는 우측 세션 관제 인스펙터를 숨겨 풀와이드(가로 100%)로 캔버스를 점유한다.
    null
  ) : view === 'guide' ? (
    // TASK-262(DEC-444): 사용 가이드 화면도 인스펙터를 숨겨 쾌적한 읽기 폭(가로 100%)을 확보한다.
    null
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
      onOpenOffice={view !== 'office' ? () => setView('office') : undefined}
      memoScope={project.id}
      collapsed={inspectorCollapsed}
      onToggleCollapsed={() => setInspectorCollapsed((v) => !v)}
      headTarget={memoHeadTarget}
      onSendMemoToHead={(text) => (headSession ? data.sendChat(headSession.key, text) : false)}
      reportLedger={reportLedger}
      mcpRoleStatus={primarySession ? data.mcpRoleStatuses[primarySession.key] : undefined}
    />
  );

  const remoteApprovalTargetTextFor = useCallback((approvalId: string) => {
    const targets = data.sessions.flatMap((session) => {
      const items = data.chats[session.key]?.items ?? [];
      return items.flatMap((item) => item.kind === 'approval' && item.outcome === null
        ? [{ approvalId: item.approvalId, department: session.role.dept, title: item.title }]
        : []);
    });
    return remoteApprovalTargetText(targets, approvalId);
  }, [data.sessions, data.chats]);

  const computerUseBannerNode = data.computerUseState.grant !== null ? (
    <ComputerUseBanner
      state={data.computerUseState}
      onRevokeGrant={() => void data.revokeComputerUseGrant()}
      onEmergencyStop={() => data.setEstop(true)}
    />
  ) : null;

  const renderOfficeViewNode = (officeVisible: boolean) => (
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
        remoteApprovalEnabled={global.settings.remoteApproval?.enabled === true}
        onOpenApprovals={openApprovals}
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
    const stageView = chatForKey ?? emptyChatView();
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
        remoteApproval={global.settings.remoteApproval}
        slot={visible ? slot : 'hidden'}
        projectId={project.id}
        projectName={project.name}
        session={s}
        view={stageView}
        surface={data.surfaces[key] ?? 'chat'}
        terminalId={data.terminalIds[key] ?? null}
        state={data.states[key]}
        loadingMore={data.loadingMore[key] ?? false}
        queued={data.queuedMessages[key] ?? []}
        plans={plans}
        dynamicModelsByCli={data.dynamicModelsByCli}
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
      <div className={`studio-shell ${zoomClass(zoom)}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`} inert={inert || showSetupModal || networkModalOpen || fullAccessModalOpen || cuGrantModalOpen || manage !== null || addingRole || retireDialogKey !== null || fallbackRetirement !== null || shortcutHelpOpen || restructureFrozen || shutdownOpen}>
        <ProjectRail
          projects={projects}
          activeId={activeId}
          pendingCount={pendingCount}
          settingsActive={view === 'settings' && settingsScope === 'global'}
          bgStatusMap={global.bgStatusMap}
          lang={appLang}
          onSelect={onSelectProject}
          onCreate={onCreateProject}
          onManage={(id, tab) => setManage({ id, tab })}
          onSettings={() => openSettings('global', 'quota')}
        />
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
          onSession={selectSession}
          onView={(v) => {
            if (v === 'office') setBotDismissed(false);
            if (v !== 'session') setPreview(null);
            if (v === 'approvals') openApprovals();
            else if (v === 'settings') openSettings('project', 'project-general');
            else setView(v);
          }}
          onApprovals={() => openApprovals()}
          onPreview={() => {
            const first = data.previews[0];
            if (first) {
              // 목록으로 여는 것이라 `새 시안` 표시는 지우지 않는다(항목을 고를 때 지워진다).
              autoPreviewReservationRef.current = null;
              setPreview(first.source);
              setLibraryList(true);
            }
          }}
          onEstop={data.setEstop}
          onAddRole={() => setAddingRole(true)}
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

        <main className={`inset-canvas${preview ? ' with-preview' : ''}${rightPane === null ? ' full-wide' : ''}${inspectorCollapsed && inspectorAvailable ? ' inspector-collapsed' : ''}`}>
          <RemoteApprovalChallengeCard targetText={remoteApprovalTargetTextFor} />
          <div className="stage-main">
            {!screensaverActive && computerUseBannerNode}
            <ProjectHeaderBar
              projectName={project.name}
              viewLabel={view === 'settings' ? (settingsScope === 'project' ? '프로젝트 설정' : '전역 설정') : STUDIO_VIEW_LABEL[view]}
              onOpenDeveloperMode={global.settings.developerMode?.enabled === true ? () => {
                openSettings('project', 'project-dev');
              } : undefined}
              deepResearchMode={global.settings.deepResearchMode === true}
              effectiveProjectPermissionMode={effectiveProjectPermissionMode}
              defaultPermissionMode={global.settings.defaultPermissionMode ?? null}
              hasFullAccess={hasFullAccess}
              awayActive={away.active}
              disabled={restructureFrozen}
              onSelectMode={(mode) => void data.setProjectPermissionMode(mode)}
              onRequestFullAccess={() => setFullAccessPending({ label: project.name })}
              onDowngradeToProactive={() => void data.setProjectPermissionMode('proactive')}
            />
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
                  {global.settings.remoteApproval?.enabled === true && (
                    <span className="discord-dot"><i aria-hidden />디스코드 #컨펌함 알림 활성</span>
                  )}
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
                  onClick={() => setView('session')}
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
                    onSubmitAnswer={(text) => void data.runSetupAction({ type: 'answer', text })}
                    onRevisePlan={(feedback) => void data.runSetupAction({ type: 'revise-plan', feedback })}
                    onConfirmPlan={() => void data.runSetupAction({ type: 'confirm-plan' })}
                    onSelectOrgMode={(mode) => void data.runSetupAction({ type: 'set-org-mode', mode })}
                    onSelectEfficiencyStage={(stage) => void data.runSetupAction({ type: 'set-efficiency-stage', stage })}
                    onUpdateCustomRoles={(roles) => void data.runSetupAction({ type: 'set-custom-roles', roles })}
                    onAcknowledgeNotice={() => void data.runSetupAction({ type: 'ack-notice' })}
                    onStartApply={() => void data.runSetupAction({ type: 'apply' })}
                    onEmergencyStop={() => void data.runSetupAction({ type: 'abort' })}
                    onEnterHead={() => {
                      data.dismissSetupSession();
                      onFinishPendingSetup?.();
                      if (headSession) selectSession(headSession.key);
                      else setView('session');
                    }}
                    onRetry={() => void data.runSetupAction({ type: 'start' })}
                  />
                </Suspense>
              ) : (
                <p className="v15-empty" role="status">Set-UP 세션을 준비하는 중입니다…</p>
              )
            )}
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
            {view === 'approvals' && (
              <Suspense fallback={LAZY_FALLBACK}>
                <ApprovalCenterView
                  initialFilter={approvalFilter}
                  remoteApproval={global.settings.remoteApproval}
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
                  onSelectSession={selectSession}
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
            )}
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
                  onSelectProjectPermissionMode={(mode) => void data.setProjectPermissionMode(mode)}
                  onRequestProjectFullAccess={() => setFullAccessPending({ label: project.name })}
                  remoteApprovalStatus={data.remoteApprovalStatus}
                  onTheme={onTheme}
                  onPolicy={(p) => void data.updatePolicy(p)}
                  onOpenSetup={onOpenSetup}
                  departments={mcpDepartments}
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
          </div>
          {rightPane}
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
            officeContent={renderOfficeViewNode(true)}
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
      {addingRole && <AddRoleModal project={project} plans={plans} onClose={closeAddRole} onUpdated={props.onProjectUpdated} />}
      {manageProject && manage && (
        <ProjectManageModal
          project={manageProject}
          slotUse={manageProject.id === project.id ? slotUse : null}
          initialTab={manage.tab}
          globalPlans={globalPlans}
          onOpenGlobalSettings={() => { setManage(null); openSettings('global', 'quota'); }}
          onClose={() => setManage(null)}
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
      {fullAccessPending !== null && (
        <FullAccessConfirmModal
          targetLabel={fullAccessPending.label}
          onCancel={() => setFullAccessPending(null)}
          onConfirm={() => {
            setFullAccessPending(null);
            void data.setProjectPermissionMode('full-access');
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
      {/* TASK-179(DEC-107 · Q-32): 조직 개편 실행 중 동결 오버레이 — 닫기 버튼 없음(진행이 끝나면 사라진다) */}
      {restructureFrozen && data.restructureState && (
        <div className="setup-backdrop org-freeze-backdrop" role="presentation">
          <section className="panel org-freeze-modal" role="dialog" aria-modal="true" aria-labelledby="org-freeze-title">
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
      {/* TASK-422(REQ-3): 어떤 화면(자리비움 화면보호기 포함)에 있든 최상위로 뜨는 Computer Use 1회 허가 요청 팝업 */}
      {cuGrantModalOpen && (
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
      )}
    </RoleFailoverSwitchContext.Provider>
  );
}
