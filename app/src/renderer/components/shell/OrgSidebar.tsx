/**
 * Zone 2 · 부서/세션 사이드바(ai_stro_v1_full_ui_draft.html 정합):
 * 프로젝트 헤더 · 금색 [🏢 오피스 뷰 (Live)] 버튼 · 상태 점 기반 Head/Body 채널 목록 ·
 * 오케스트레이션 메뉴 · 6-AI 개별 AI 잔여 한도 막대(꺼진 AI는 문구) · [■ 긴급 정지 (E-STOP)].
 */

import { memo, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { SessionState } from '../../../../contracts/hub-events';
import type { AwayModeSettings, BlockerPingItemPayload, GlobalAppSettings, ProjectSummary, RoleFailoverStatePayload } from '../../../../contracts/ipc-channels';
import { CLI_LABEL, formatClock } from '../../data/bridge';

import type { StudioSession } from '../../data/useStudio';
import {
  AWAY_TIMER_PRESETS,
  applyAwayPreset,
  awayPresetOf,
  formatAwayStatusText,
  resolveAwayMode,
  toggleAwayMode,
  type AwayTimerPresetId,
} from '../../logic/away';
import { subSessionsOf, type ChatView } from '../../logic/chat-stream';
import { isActingStatus } from '../../logic/failover';
import { pctClass } from '../../logic/gauge';
import { formatLibraryCount } from '../../logic/library';
import { resolveAppLanguage, t, type AppLanguage } from '../../logic/i18n';
import { isApiTokenCli, isApiZombieActive, isWorking, workingCount } from '../../logic/office';
import { DEEPSEEK_TOPUP_USD, deepseekBalanceUsd, deepseekBudgetPct, deepseekLine, resolveGlobalPlans, type QuotaSnapshots } from '../../logic/quota';
import { SESSION_STATE_VIEW } from '../../logic/readable';
import { balanceRemainingPct, balanceWindowBars, elapsedSince } from '../../logic/quota-popover';
import { resolveVisibleQuotaAis, useProjectQuotaDisplayMode } from '../../logic/quota-display-pref';
import { DEFAULT_GLOBAL_SETTINGS } from '../../logic/settings';
import { AI_KEYS, PLAN_CATALOG, activeAis, aiToCli } from '../../logic/wizard';
import { IconBoard, IconGear, IconMonitor, IconSession, IconShield } from '../common/Icons';
import { QuotaPopover } from './QuotaPopover';
import { useStableHandlers } from '../../data/useStudio';
import { ContextMenu, type ContextMenuAction } from '../common/ContextMenu';
import { manualFailoverActions } from '../../logic/failover-candidates';
import type { CanRetireRoleResult, RetirePhase } from '../../logic/role-retire';
import {
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  loadPanelCollapsed,
  savePanelCollapsed,
} from '../../logic/panel-collapse';
import {
  ESTOP_ARMED_MESSAGE,
  decideEstopPress,
  isEstopArmed,
  shouldResetEstopGuard,
} from '../../logic/estop-guard';

/** `'guide'`는 TASK-293 `Studio.tsx` 타입 호환용으로 유지한다(단독 사이드바 버튼은 TASK-298에서 제거). */
export type StudioView = 'office' | 'worktree' | 'session' | 'settings' | 'approvals' | 'guide';

interface Props {
  readonly project: ProjectSummary;
  readonly sessions: readonly StudioSession[];
  readonly chats?: Readonly<Record<string, ChatView>>;
  readonly states: Readonly<Record<string, SessionState | undefined>>;
  readonly quota?: QuotaSnapshots | null;
  readonly settings?: GlobalAppSettings;
  readonly probedAt?: string | null;
  readonly probing?: boolean;
  readonly onRefreshQuota?: () => void;
  readonly activeKey: string | null;
  readonly view: StudioView;
  /** TASK-461(DEC-545): 프로젝트 설정 스코프 활성 여부. 생략 시 `view === 'settings'`. */
  readonly settingsActive?: boolean;
  readonly pendingCount: number;
  readonly previewCount: number;
  readonly estop: boolean;
  readonly dryRun: boolean;
  readonly onSession: (key: string) => void;
  readonly onView: (v: StudioView) => void;
  readonly onApprovals: () => void;
  readonly onPreview: () => void;
  readonly onEstop: (active: boolean) => void;
  /** 실무 부서 라벨 옆 [+] (DEC-45). */
  readonly onAddRole?: () => void;
  readonly proposalCount?: number;
  readonly onShowProposals?: () => void;
  /** 사용자 클릭 전용: Head [권한대행 취임](roleKey = 원래 Head 슬롯). 상태는 `roleFailovers[headKey]`(TASK-239). */
  readonly onTakeover?: () => void;
  /** Head 취임·복귀 요청 진행 중(중복 클릭 방지). */
  readonly failoverBusy?: boolean;
  readonly roleFailovers?: Readonly<Record<string, RoleFailoverStatePayload>>;
  readonly retirementEligibility?: Readonly<Record<string, CanRetireRoleResult>>;
  readonly retirementPhases?: Readonly<Record<string, RetirePhase>>;
  readonly onRetireRole?: (key: string) => void;
  readonly onManualFailover?: (key: string) => void;
  readonly onReturnOriginalRole?: (key: string) => void;
  /** TASK-160(DEC-240): 자리비움 모드 ON/OFF·타이머 변경(settings:global-update awayMode). 없으면 로컬 표시만. */
  readonly onAwayMode?: (next: AwayModeSettings) => void;
  /** TASK-203(DEC-272): 40px 아이콘 스트립으로 접힘. 생략하면 내부 상태(localStorage)로 동작한다. */
  readonly collapsed?: boolean;
  /** TASK-203: 접기/펼치기 토글. 생략하면 내부 상태를 토글한다. */
  readonly onToggleCollapsed?: () => void;
  /** TASK-537(DEC-592): 호출부(`Studio.tsx` 등) 하위 호환용으로 prop 정의만 유지한다(사이드바 주황 `막힘` 배지 미표시). */
  readonly blockerPings?: readonly BlockerPingItemPayload[];
  /** DEC-574: 새 프로젝트 초기 Set-UP 전용 화면 잠금. true이면 내비게이션을 비활성화하고 안내 배지를 표시한다(E-STOP은 예외). */
  readonly setupLocked?: boolean;
  readonly lang?: AppLanguage;
}

/** TASK-160(DEC-238): AI 잔여 한도 목록 접힘 저장 키(기본 펼침). */
export const QUOTA_COLLAPSED_STORAGE_KEY = 'aistro:quota-collapsed';

const CLI_SHORT: Readonly<Record<CliId, string>> = {
  claude: 'Cl',
  codex: 'Cx',
  agy: 'Ge',
  copilot: 'Cp',
  deepseek: 'Ds',
  grok: 'Gk',
};

function dotToneOf(state: SessionState | undefined, hasApproval: boolean): string {
  if (hasApproval || state === 'AWAITING_USER_TUI') return 'dot-warn';
  if (isWorking(state)) return 'dot-work';
  if (state === 'IDLE_PROMPT') return 'dot-ready';
  if (state === 'EXITED') return 'dot-err';
  return 'dot-idle';
}

function SessionItem({
  s,
  state,
  view,
  active,
  disabled = false,
  onClick,
  acting = false,
  dimLabel,
  statusBadge,
  titleHint,
  roleFailover,
  retirementEligibility,
  retirementPhase,
  onRetireRole,
  onManualFailover,
  onReturnOriginalRole,
}: {
  readonly s: StudioSession;
  readonly state: SessionState | undefined;
  readonly view: ChatView | undefined;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  /** 권한대행 Head 채널이다(단일 지휘실 줄 표시). */
  readonly acting?: boolean;
  /** 지정하면 부서명 대신 이 문구를 보인다(TASK-194: 대행 중 단일 `지휘실` 줄). */
  readonly dimLabel?: string;
  /** TASK-194(DEC-270): 상태 배지 문구(예: `대행 중: Gemini`). */
  readonly statusBadge?: string;
  /** TASK-194(DEC-270): 툴팁에 덧붙일 원래 Head 복구 예정 안내. */
  readonly titleHint?: string;
  readonly roleFailover?: RoleFailoverStatePayload;
  readonly retirementEligibility?: CanRetireRoleResult;
  readonly retirementPhase?: RetirePhase;
  readonly onRetireRole?: (key: string) => void;
  readonly onManualFailover?: (key: string) => void;
  readonly onReturnOriginalRole?: (key: string) => void;
}) {
  const [contextMenu, setContextMenu] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const v = state ? SESSION_STATE_VIEW[state] : { label: s.sessionId ? '연결' : '미시작', tone: 'muted' as const };
  const hasApproval = (view?.openApprovals.length ?? 0) > 0;
  const runningSubs = view ? subSessionsOf(view).filter((x) => x.running).length : 0;
  const currentCli = roleFailover?.hotSwapped ? (roleFailover.actingCli ?? s.role.cli) : s.role.cli;
  const rightTag = runningSubs > 0 ? `+${runningSubs}` : CLI_SHORT[currentCli];
  const isHead = s.role.rank === 'Head';
  const menuActions: ContextMenuAction[] = [
    { id: 'open-chat', label: '💬 채팅창 열기', onSelect: onClick },
    ...manualFailoverActions(s.key, roleFailover?.hotSwapped === true, retirementPhase !== undefined, onManualFailover, onReturnOriginalRole),
    ...(!isHead ? [{
      id: 'retire',
      label: '🗑 부서 해체(삭제)…',
      ...(retirementEligibility && !retirementEligibility.ok ? { disabledReason: retirementEligibility.reason } : {}),
      danger: true,
      onSelect: () => onRetireRole?.(s.key),
    }] : []),
  ];
  return (
    <div className="nav-channel-shell">
      <button
        type="button"
        className={`nav-item nav-channel${active ? ' active' : ''}${acting ? ' nav-acting' : ''}${dimLabel ? ' nav-dim' : ''}${acting ? ' nav-acting-single' : ''}`}
        title={`${s.title} · ${v.label}${titleHint ? ` · ${titleHint}` : ''}${roleFailover?.originalResetsAt ? ` · 원래 AI 복구 ${formatClock(roleFailover.originalResetsAt)}` : ''}`}
        aria-current={active ? 'page' : undefined}
        disabled={disabled}
        onClick={onClick}
        onContextMenu={(e) => {
          if (disabled) return;
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (disabled || !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          setContextMenu({ x: rect.left, y: rect.bottom });
        }}
      >
        <span className="nav-left">
          <span className={`status-dot ${dotToneOf(state, hasApproval)}`} aria-hidden />
          {retirementPhase && <span className="pill tone-warn retire-nav-badge">해체 중</span>}
          <span className="nav-text">{dimLabel ?? s.role.dept}</span>
          {statusBadge && <span className="pill tone-accent nav-acting-status">{statusBadge}</span>}
        </span>
        <span className={`nav-tag mono${runningSubs > 0 ? ' has-subs' : ''}`}>{rightTag}</span>
      </button>
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          label={`${s.role.dept} 부서 메뉴`}
          actions={menuActions}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

/** TASK-731(GM11): 한도 팝오버는 마우스를 올리거나 초점이 들어온 동안에만 만든다(대화 사용량 합산 비용 제거). */
function QuotaPopoverWrap({ children, ...popover }: ComponentProps<typeof QuotaPopover> & { readonly children: ReactNode }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <div
      className="quota-popover-wrap"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {children}
      {(hovered || focused) && <QuotaPopover {...popover} />}
    </div>
  );
}

/** 사이드바가 대화에서 읽는 값(승인 수·실행 중 하위 세션 수·사용량·끝난 턴 수)이 같은지 본다. */
function sidebarViewEqual(prev: ChatView | undefined, next: ChatView | undefined): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  const running = (view: ChatView) => subSessionsOf(view).filter((sub) => sub.running).length;
  const turns = (view: ChatView) => view.items.reduce((count, item) => count + (item.kind === 'turn-end' ? 1 : 0), 0);
  return prev.openApprovals.length === next.openApprovals.length
    && prev.usage === next.usage
    && turns(prev) === turns(next)
    && running(prev) === running(next);
}

/** TASK-731(GM05): 답변 글자만 늘어난 동안에는 사이드바를 다시 그리지 않는다. */
export function orgSidebarPropsEqual(prev: Props, next: Props): boolean {
  const keys = Object.keys(next) as (keyof Props)[];
  if (keys.length !== Object.keys(prev).length) return false;
  return keys.every((key) => key === 'chats'
    ? next.sessions.every((s) => sidebarViewEqual(prev.chats?.[s.key], next.chats?.[s.key]))
    : Object.is(prev[key], next[key]));
}

const MemoOrgSidebar = memo(function OrgSidebarView(props: Props) {
  const { project, sessions, chats = {}, states, quota = null, activeKey, view, pendingCount, previewCount, estop } = props;
  const settings = props.settings ?? DEFAULT_GLOBAL_SETTINGS;
  const lang = props.lang ?? resolveAppLanguage(settings.language);
  const roleFailovers = props.roleFailovers ?? {};
  // TASK-239(DEC-381): 대행 중에도 Head는 원래 슬롯 하나다. 상태는 그 슬롯의 RoleFailoverStatePayload(`hotSwapped`)만 본다.
  const heads = sessions.filter((s) => s.role.rank === 'Head');
  const headSlot = heads[0] ?? null;
  const headFailover = headSlot === null ? undefined : roleFailovers[headSlot.key];
  const actingNow = headFailover !== undefined && isActingStatus(headFailover.status);
  const actingBadge = actingNow && headFailover?.actingCli ? `대행 중: ${CLI_LABEL[headFailover.actingCli]}` : undefined;
  const bodies = sessions.filter((s) => s.role.rank === 'Body');
  const resetClock = headFailover?.originalResetsAt ? formatClock(headFailover.originalResetsAt) : '';
  const quotaPlans = resolveGlobalPlans(quota, settings);
  const active = activeAis(quotaPlans);
  // TASK-745 (`DEC-689`): 프로젝트별 AI 사용량 표시 범위 설정(기본값: 사용 중인 AI만 보기).
  const [quotaDisplayMode, , toggleQuotaDisplayMode] = useProjectQuotaDisplayMode(project.id);
  const visibleQuotaAis = resolveVisibleQuotaAis(project.roles, quotaDisplayMode, AI_KEYS);
  const visibleActiveCount = quotaDisplayMode === 'project-only' ? visibleQuotaAis.length : active.length;
  const [headMoreMenu, setHeadMoreMenu] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const setupLocked = props.setupLocked === true;
  const stateOf = (s: StudioSession) => states[s.key];
  const working = workingCount(sessions.map(stateOf));
  // TASK-160(DEC-238): AI 잔여 한도 목록(.balance-rows)만 접는다. 자리비움 스위치·긴급 정지는 접지 않는다.
  const [quotaCollapsed, setQuotaCollapsed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(QUOTA_COLLAPSED_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(QUOTA_COLLAPSED_STORAGE_KEY, quotaCollapsed ? '1' : '0');
    } catch {
      // 저장소가 막혀도 현재 접힘 상태는 유지한다.
    }
  }, [quotaCollapsed]);
  // TASK-160(DEC-240): 자리비움 모드 — 전역 설정(없으면 꺼짐 + 화면보호기 자동 감지 켜짐).
  const away = resolveAwayMode(settings.awayMode);
  const awayPreset = awayPresetOf(settings.awayMode);
  const awayStatus = formatAwayStatusText(settings.awayMode);
  const changeAway = (next: AwayModeSettings) => {
    props.onAwayMode?.(next);
  };
  const awaySub = away.active
    ? `자리비움 자율 진행 중 · ${awayStatus}`
    : `화면보호기 자동 감지 ${away.autoOnScreenLock ? '켜짐' : '꺼짐'}`;

  // TASK-203(DEC-272): 좌측 사이드바 40px 아이콘 스트립 접기/펼치기. 제어 prop이 있으면 Studio 상태를 쓰고, 없으면 내부 상태(localStorage)를 쓴다.
  const [selfCollapsed, setSelfCollapsed] = useState<boolean>(() => loadPanelCollapsed(undefined, SIDEBAR_COLLAPSED_STORAGE_KEY));
  const collapsed = props.collapsed ?? selfCollapsed;
  useEffect(() => {
    if (props.collapsed !== undefined) return;
    savePanelCollapsed(undefined, SIDEBAR_COLLAPSED_STORAGE_KEY, selfCollapsed);
  }, [selfCollapsed, props.collapsed]);
  const toggleCollapsed = () => {
    if (props.onToggleCollapsed) props.onToggleCollapsed();
    else setSelfCollapsed((v) => !v);
  };

  // TASK-212(DEC-308 · Q-219:1): 접힌 40px 스트립 E-STOP은 2초 안 두 번 눌러야 작동한다(해제는 즉시).
  // 첫 클릭 → 대기(문구·톤 변화, aria-live), 2초 안 재클릭 → 정지, 2초 경과·바깥 클릭·펼침 → 대기 해제. 타이머는 해제 시 정리.
  const [estopArmedUntil, setEstopArmedUntil] = useState<number | null>(null);
  const estopBtnRef = useRef<HTMLButtonElement | null>(null);
  const estopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearEstopTimer = () => {
    if (estopTimerRef.current !== null) {
      clearTimeout(estopTimerRef.current);
      estopTimerRef.current = null;
    }
  };
  const disarmEstop = () => {
    clearEstopTimer();
    setEstopArmedUntil(null);
  };
  useEffect(() => () => clearEstopTimer(), []);
  useEffect(() => {
    if (shouldResetEstopGuard(collapsed, estop)) disarmEstop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed, estop]);
  useEffect(() => {
    if (estopArmedUntil === null || typeof document === 'undefined') return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target !== null && estopBtnRef.current?.contains(target)) return;
      disarmEstop();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [estopArmedUntil]);
  const estopArmed = isEstopArmed(estopArmedUntil, Date.now());
  const onStripEstopClick = () => {
    const now = Date.now();
    const decision = decideEstopPress({ estop, armedUntil: estopArmedUntil, now });
    clearEstopTimer();
    if (decision.action === 'arm') {
      setEstopArmedUntil(decision.armedUntil);
      if (decision.armedUntil !== null && typeof window !== 'undefined') {
        estopTimerRef.current = setTimeout(() => {
          estopTimerRef.current = null;
          setEstopArmedUntil(null);
        }, Math.max(0, decision.armedUntil - now));
      }
      return;
    }
    setEstopArmedUntil(null);
    props.onEstop(decision.action === 'trigger');
  };

  if (collapsed) {
    const stripSessions = [...heads, ...bodies];
    return (
      <aside className="org-sidebar is-collapsed" data-theme-bg-zone="sidebar" aria-label={t(lang, 'sidebar.aria.collapsed')}>
        <div className="org-strip" role="toolbar" aria-label="접힌 사이드바 도구 모음" aria-orientation="vertical">
          <button type="button" className="org-strip-btn org-strip-expand" aria-label={t(lang, 'sidebar.expand')} title={`${t(lang, 'sidebar.expand')} (Ctrl+B)`} onClick={toggleCollapsed}>
            ›
          </button>
          <button
            type="button"
            className={`org-strip-btn${view === 'office' ? ' active' : ''}`}
            aria-label={t(lang, 'sidebar.officeShort')}
            title={`${t(lang, 'sidebar.office')} · 작업 중 ${working}명`}
            aria-current={view === 'office' ? 'page' : undefined}
            disabled={setupLocked}
            onClick={() => props.onView('office')}
          >
            <IconBoard />
          </button>
          <button
            type="button"
            className={`org-strip-btn${view === 'worktree' ? ' active' : ''}`}
            aria-label={t(lang, 'sidebar.worktree')}
            title={t(lang, 'sidebar.worktree')}
            aria-current={view === 'worktree' ? 'page' : undefined}
            disabled={setupLocked}
            onClick={() => props.onView('worktree')}
          >
            <IconSession />
          </button>
          <span className="org-strip-sep" aria-hidden />
          {stripSessions.map((s) => {
            const rf = roleFailovers[s.key];
            const cli = rf?.hotSwapped ? (rf.actingCli ?? s.role.cli) : s.role.cli;
            const activeItem = view === 'session' && s.key === activeKey;
            const hasApproval = (chats[s.key]?.openApprovals.length ?? 0) > 0;
            return (
              <button
                key={s.key}
                type="button"
                className={`org-strip-btn org-strip-session${activeItem ? ' active' : ''}`}
                aria-label={`${s.role.dept} · ${CLI_SHORT[cli]}`}
                title={`${s.role.dept} (${CLI_LABEL[cli]})`}
                aria-current={activeItem ? 'page' : undefined}
                disabled={setupLocked}
                onClick={() => props.onSession(s.key)}
              >
                <span className="org-strip-initial mono">{CLI_SHORT[cli]}</span>
                <span className={`status-dot ${dotToneOf(stateOf(s), hasApproval)}`} aria-hidden />
              </button>
            );
          })}
          <span className="org-strip-sep" aria-hidden />
          <button
            type="button"
            className="org-strip-btn org-strip-approvals"
            aria-label={`통합 컨펌함 ${pendingCount}건`}
            title={`통합 컨펌함 ${pendingCount}건`}
            disabled={setupLocked}
            onClick={props.onApprovals}
          >
            <IconShield />
            {pendingCount > 0 && <span className="org-strip-badge mono">{pendingCount}</span>}
          </button>
          <button
            type="button"
            className={`org-strip-btn${away.active ? ' active' : ''}`}
            aria-label={away.active ? '자리비움 모드 ON' : '자리비움 모드 OFF'}
            aria-pressed={away.active}
            title={away.active ? '자리비움 모드 ON' : '자리비움 모드 OFF'}
            onClick={() => changeAway(toggleAwayMode(settings.awayMode))}
          >
            🌙
          </button>
          <button
            ref={estopBtnRef}
            type="button"
            className={`org-strip-btn org-strip-estop${estop ? ' on' : ''}${estopArmed ? ' is-armed' : ''}`}
            aria-label={estop ? '긴급 정지 해제' : estopArmed ? ESTOP_ARMED_MESSAGE : '긴급 정지'}
            aria-pressed={estop}
            title={estop ? '긴급 정지 해제 (E-STOP)' : estopArmed ? `${ESTOP_ARMED_MESSAGE} (E-STOP)` : '긴급 정지 (E-STOP) — 두 번 눌러야 작동'}
            onClick={onStripEstopClick}
          >
            ■
          </button>
          {estopArmed && (
            <span className="org-strip-estop-hint" role="status" aria-live="assertive">{ESTOP_ARMED_MESSAGE}</span>
          )}
        </div>
      </aside>
    );
  }

  return (
    <aside className="org-sidebar" data-theme-bg-zone="sidebar" aria-label={t(lang, 'sidebar.aria')}>
      <div className="ws-head">
        <div className="ws-head-text">
          <span className="ws-name" title={project.dirPath}>
            {project.name}
          </span>
          <span className="ws-sub">
            프리셋 {project.orgPreset} · {project.kitVersion}
          </span>
        </div>
        {project.hasGit && <span className="ws-tag">git</span>}
        <button type="button" className="ws-collapse-btn" aria-label={t(lang, 'sidebar.collapse')} title={`${t(lang, 'sidebar.collapse')} (Ctrl+B)`} onClick={toggleCollapsed}>
          ‹
        </button>
      </div>

      <div className="nav-scroll">
        {setupLocked && (
          <div className="setup-lock-banner pill tone-accent" role="status">
            초기 Set-UP을 완료하면 모든 화면이 열립니다
          </div>
        )}
        <div className="nav-section">
          <button
            type="button"
            className={`nav-item nav-office${view === 'office' ? ' active-gold' : ''}`}
            aria-current={view === 'office' ? 'page' : undefined}
            disabled={setupLocked}
            onClick={() => props.onView('office')}
          >
            <span className="nav-left">🏢 {t(lang, 'sidebar.office')}</span>
            <span className={`office-work-pill${view === 'office' ? ' on-gold' : working > 0 ? ' active' : ''}`} aria-label={`작업 중 ${working}명`}>
              {working}명 일함
            </span>
          </button>
          {/* TASK-163(DEC-148): 오피스 뷰 바로 아래 작업 트리(트리그래프) 진입 */}
          <button
            type="button"
            className={`nav-item nav-worktree${view === 'worktree' ? ' active' : ''}`}
            aria-current={view === 'worktree' ? 'page' : undefined}
            disabled={setupLocked}
            onClick={() => props.onView('worktree')}
          >
            <span className="nav-left">🌳 {t(lang, 'sidebar.worktree')}</span>
          </button>
        </div>

        <div className="nav-section">
          <div className="nav-group-label">
            <span>{t(lang, 'sidebar.group.head')}</span>
            {headSlot !== null && (props.onTakeover || props.onManualFailover || props.onReturnOriginalRole) && (
              <span className="nav-group-tools v262-head-more-wrap">
                <button
                  type="button"
                  className="nav-add"
                  aria-label="Head 더보기 메뉴"
                  aria-haspopup="menu"
                  title="Head 더보기 (수동 권한대행 전환 등)"
                  disabled={setupLocked || props.failoverBusy}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setHeadMoreMenu({ x: rect.left, y: rect.bottom });
                  }}
                >
                  ⋯
                </button>
              </span>
            )}
          </div>
          {headMoreMenu && headSlot !== null && (
            <ContextMenu
              x={headMoreMenu.x}
              y={headMoreMenu.y}
              label="Head 더보기 메뉴"
              actions={[
                { id: 'open-head-chat', label: '💬 채팅창 열기', onSelect: () => props.onSession(headSlot.key) },
                ...(!actingNow && (props.onManualFailover || props.onTakeover)
                  ? [{
                      id: 'manual-head-failover',
                      label: '🔄 수동 권한대행 전환',
                      onSelect: () => {
                        if (props.onManualFailover) props.onManualFailover(headSlot.key);
                        else props.onTakeover?.();
                      },
                    }]
                  : []),
                ...(actingNow && props.onReturnOriginalRole
                  ? [{
                      id: 'return-head-original',
                      label: '↩ 원래 AI로 복귀',
                      onSelect: () => props.onReturnOriginalRole?.(headSlot.key),
                    }]
                  : []),
              ]}
              onClose={() => setHeadMoreMenu(null)}
            />
          )}
          {headFailover?.status === 'takeover-pending' && props.onTakeover && (
            <button type="button" className="btn btn-accent btn-sm nav-takeover" disabled={setupLocked || props.failoverBusy} onClick={props.onTakeover}>
              권한대행 시작
            </button>
          )}
          {/* TASK-239(DEC-381): 대행 중에도 Head 줄은 원래 슬롯 하나이고 `대행 중: <AI>` 배지만 붙는다. */}
          {heads.map((s) => {
            const isActing = actingNow && s.key === headSlot?.key;
            return (
              <SessionItem
                key={s.key}
                s={s}
                state={stateOf(s)}
                view={chats[s.key]}
                active={view === 'session' && s.key === activeKey}
                disabled={setupLocked}
                onClick={() => props.onSession(s.key)}
                acting={isActing}
                statusBadge={isActing ? actingBadge : undefined}
                titleHint={isActing ? `원래 AI 복구 대기${resetClock ? ` (${resetClock})` : ''}` : undefined}
                roleFailover={roleFailovers[s.key]}
                onManualFailover={props.onManualFailover ?? (props.onTakeover ? () => props.onTakeover?.() : undefined)}
                onReturnOriginalRole={props.onReturnOriginalRole}
              />
            );
          })}
          {actingNow && headSlot !== null && props.onReturnOriginalRole && (
            <button type="button" className="btn btn-sm nav-return" disabled={setupLocked || props.failoverBusy} onClick={() => props.onReturnOriginalRole?.(headSlot.key)}>
              원래 AI로 복귀
            </button>
          )}
        </div>

        <div className="nav-section">
          <div className="nav-group-label">
            <span>{t(lang, 'sidebar.group.body')}</span>
            <span className="nav-group-tools">
              {(props.proposalCount ?? 0) > 0 && (
                <button type="button" className="pill tone-warn nav-proposal" title="조직 개편 · 부서 제안 팝업 열기" aria-label={`조직 개편 제안 ${props.proposalCount}건 팝업 열기`} disabled={setupLocked} onClick={props.onShowProposals}>
                  제안 {props.proposalCount}
                </button>
              )}
              <span className="mono">{bodies.length}</span>
              {props.onAddRole && (
                <button type="button" className="nav-add" aria-label={t(lang, 'sidebar.addRole')} title={`+ ${t(lang, 'sidebar.addRole')}`} disabled={setupLocked} onClick={props.onAddRole}>
                  +
                </button>
              )}
            </span>
          </div>
          {bodies.map((s) => (
            <SessionItem
              key={s.key}
              s={s}
              state={stateOf(s)}
              view={chats[s.key]}
              active={view === 'session' && s.key === activeKey}
              disabled={setupLocked}
              onClick={() => props.onSession(s.key)}
              roleFailover={roleFailovers[s.key]}
              retirementEligibility={props.retirementEligibility?.[s.key]}
              retirementPhase={props.retirementPhases?.[s.key]}
              onRetireRole={props.onRetireRole}
              onManualFailover={props.onManualFailover}
              onReturnOriginalRole={props.onReturnOriginalRole}
            />
          ))}
        </div>

        <div className="nav-section nav-orch">
          <div className="nav-group-label">
            <span>{t(lang, 'sidebar.group.ops')}</span>
          </div>
          <button type="button" className="nav-item" disabled={setupLocked} onClick={props.onApprovals}>
            <span className="nav-left">
              <IconShield />
              {t(lang, 'sidebar.approvals')}
            </span>
            <span className={`pill ${pendingCount > 0 ? 'tone-warn' : 'tone-muted'}`}>{pendingCount}</span>
          </button>
          <button type="button" className="nav-item" onClick={props.onPreview} disabled={setupLocked || previewCount === 0}>
            <span className="nav-left">
              <IconMonitor />
              {t(lang, 'sidebar.library')}
            </span>
            <span className="pill tone-muted" title={`전체 산출물 ${previewCount}개`} aria-label={`전체 산출물 ${previewCount}개`}>
              {formatLibraryCount(previewCount)}
            </span>
          </button>
          <button
            type="button"
            className={`nav-item${(props.settingsActive ?? (view === 'settings')) ? ' active' : ''}`}
            aria-current={(props.settingsActive ?? (view === 'settings')) ? 'page' : undefined}
            disabled={setupLocked}
            onClick={() => props.onView('settings')}
          >
            <span className="nav-left">
              <IconGear />
              {t(lang, 'sidebar.settings')}
            </span>
          </button>
        </div>
      </div>

      {/* 하단 배치 순서(TASK-160 · Q-133:1 · DEC-238): ① AI 잔여 한도(접기 가능) → ② 🌙 자리비움 ON/OFF → ③ ■ 긴급 정지 */}
      <div className="conductor-dock">
        <div className="quota-balance" aria-label={t(lang, 'sidebar.quota')}>
          <div className="row-between small">
            <button
              type="button"
              className="quota-toggle-btn"
              aria-expanded={!quotaCollapsed}
              aria-controls="quota-balance-rows"
              onClick={() => setQuotaCollapsed((v) => !v)}
            >
              <span aria-hidden>{quotaCollapsed ? '▸' : '▾'}</span> {t(lang, 'sidebar.quota')}
            </button>
            <span className="row quota-balance-tools">
              <span className="mono balance-ai-tag">{visibleActiveCount}-AI · {elapsedSince(props.probedAt ?? null)}</span>
              <button
                type="button"
                className="quota-refresh"
                data-testid="quota-display-mode-toggle"
                aria-pressed={quotaDisplayMode === 'all-linked'}
                aria-label={quotaDisplayMode === 'project-only' ? '사용 중인 AI만 사용량 보기 (클릭하여 전체 보기 전환)' : '연동해 놓은 AI 한도 전부 보기 (클릭하여 사용 중만 보기 전환)'}
                title={quotaDisplayMode === 'project-only' ? '사용 중인 AI만 사용량 보기 · 클릭해 전체 보기 전환' : '연동해 놓은 AI 한도 전부 보기 · 클릭해 사용 중만 보기 전환'}
                onClick={toggleQuotaDisplayMode}
              >
                {quotaDisplayMode === 'project-only' ? '사용 중' : '전체'}
              </button>
              <button type="button" className="quota-refresh" aria-label="AI 한도 새로고침" title="AI 한도 즉시 새로고침" disabled={props.probing ?? false} onClick={props.onRefreshQuota}>
                ↻
              </button>
            </span>
          </div>
          {!quotaCollapsed && <div className="balance-rows" id="quota-balance-rows">
            {visibleQuotaAis.length === 0 && (
              <span className="small muted" data-testid="quota-empty-project-ais">이 프로젝트에 배정된 AI가 없습니다.</span>
            )}
            {visibleQuotaAis.map((k) => {
              const snapshot = quota?.[aiToCli(k)];
              if (!active.includes(k)) {
                // 꺼졌거나 설치되지 않은 AI도 행 자리는 지킨다(막대 대신 문구).
                const offText = snapshot && !snapshot.installed ? '미설치' : '사용 안 함';
                return (
                  <QuotaPopoverWrap key={k} cli={aiToCli(k)} snapshot={quota?.[aiToCli(k)]} quota={quota} settings={settings} sessions={sessions} chats={chats}>
                    <button type="button" className="balance-row off quota-trigger" title={`${PLAN_CATALOG[k].label} ${offText}`}>
                      <span className="balance-name muted">{PLAN_CATALOG[k].label}</span>
                      <span className="balance-off">{offText}</span>
                    </button>
                  </QuotaPopoverWrap>
                );
              }
              // TASK-139: 딥시크는 종량제라 막대 대신 "종량제 · 잔액 …" 한 줄(키 없음·확인 불가도 같은 줄).
              if (k === 'deepseek') {
                const line = deepseekLine(snapshot);
                const budgetPct = deepseekBudgetPct(snapshot);
                // TASK-145(DEC-219): `$30` 충전 대비 잔액이 읽히면 다른 AI와 같은 막대 + %. 금액을 모르면(Deploy.com·키 없음·감지 전) 기존 한 줄.
                if (budgetPct !== null) {
                  return (
                    <QuotaPopoverWrap key={k} cli={aiToCli(k)} snapshot={snapshot} quota={quota} settings={settings} sessions={sessions} chats={chats}>
                      <button type="button" className="balance-row quota-trigger" title={`${PLAN_CATALOG[k].label} $${(deepseekBalanceUsd(snapshot) ?? 0).toFixed(2)} / $${DEEPSEEK_TOPUP_USD} (${budgetPct}%)`}>
                        <span className="balance-name muted">{PLAN_CATALOG[k].label}</span>
                        <span className="balance-bars">
                          <span className="balance-bar-line">
                            <span className="balance-win-label muted">충전</span>
                            <span className="balance-track">
                              <span className={`fill-${k} ${pctClass(budgetPct)}`} />
                            </span>
                            <span className="balance-pct mono">{budgetPct}%</span>
                          </span>
                        </span>
                      </button>
                    </QuotaPopoverWrap>
                  );
                }
                return (
                  <QuotaPopoverWrap key={k} cli={aiToCli(k)} snapshot={snapshot} quota={quota} settings={settings} sessions={sessions} chats={chats}>
                    <button type="button" className="balance-row quota-trigger" title={`${PLAN_CATALOG[k].label} ${line}`}>
                      <span className="balance-name muted">{PLAN_CATALOG[k].label}</span>
                      <span className="balance-line mono">{line}</span>
                    </button>
                  </QuotaPopoverWrap>
                );
              }
              // 팝오버와 같은 계산(5시간·주간/월간 개별 창 + 알 수 있는 창이 없으면 요금제 비중 폴백).
              const cli = aiToCli(k);
              const livePct = balanceRemainingPct(snapshot);
              const bars = balanceWindowBars(snapshot);
              const apiZombie = isApiZombieActive(cli, snapshot, settings.apiTokenModes);
              if (apiZombie) {
                const apiMode = isApiTokenCli(cli) ? settings.apiTokenModes?.[cli] : undefined;
                const modeNote = apiMode === 'always' ? 'API 토큰 사용 중 (항상 API)' : 'API 토큰 사용 중 (한도 소진 시 자동 전환)';
                const windowNote = bars.length > 0
                  ? bars.map((b) => `${b.label} ${b.pct}%`).join(' · ')
                  : livePct !== null
                    ? `실시간 남은 한도 ${Math.round(livePct)}%`
                    : '';
                const apiTooltip = `${PLAN_CATALOG[k].label} · ${modeNote}${windowNote ? ` · ${windowNote}` : ''}`;
                return (
                  <QuotaPopoverWrap key={k} cli={cli} snapshot={snapshot} quota={quota} settings={settings} sessions={sessions} chats={chats}>
                    <button type="button" className="balance-row is-api-zombie quota-trigger" title={apiTooltip}>
                      <span className="balance-name muted">{PLAN_CATALOG[k].label}</span>
                      <span className="balance-api-row">
                        <span className="balance-track is-api-zombie">
                          <span className="fill-api-zombie pct-100" />
                        </span>
                        <span className="balance-api-pill">🧟 API 사용중</span>
                      </span>
                    </button>
                  </QuotaPopoverWrap>
                );
              }
              const hasLiveBars = snapshot?.source === 'cli-live' && bars.length > 0;
              const noQuotaText = !snapshot
                ? '감지 전'
                : !snapshot.installed
                  ? '미설치'
                  : snapshot.loggedIn === false
                    ? '로그인 필요'
                    : '한도 정보 없음';
              const tooltip = hasLiveBars
                ? `${PLAN_CATALOG[k].label} ${bars.map((b) => `${b.label} ${b.pct}%`).join(' · ')}`
                : `${PLAN_CATALOG[k].label} ${noQuotaText}`;
              return (
                <QuotaPopoverWrap key={k} cli={cli} snapshot={snapshot} quota={quota} settings={settings} sessions={sessions} chats={chats}>
                  <button type="button" className="balance-row quota-trigger" title={tooltip}>
                    <span className="balance-name muted">{PLAN_CATALOG[k].label}</span>
                    {hasLiveBars ? (
                      <span className="balance-bars">
                        {bars.map((bar) => (
                          <span className="balance-bar-line" key={bar.key}>
                            <span className="balance-win-label muted">{bar.label}</span>
                            <span className="balance-track">
                              <span className={`fill-${k} ${pctClass(bar.pct)}${bar.key === 'weekly' || bar.key === 'monthly' ? ' is-secondary' : ''}`} />
                            </span>
                            <span className="balance-pct mono">{bar.pct}%</span>
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="balance-off">{noQuotaText}</span>
                    )}
                  </button>
                </QuotaPopoverWrap>
              );
            })}
          </div>}
        </div>
        {/* TASK-160(DEC-240): 🌙 자리비움 모드 ON/OFF 스위치 — 한도 접힘과 무관하게 항상 노출(긴급 정지 바로 위) */}
        <div className={`away-row${away.active ? ' on' : ''}`}>
          <div className="away-info">
            <span className="away-title">🌙 {away.active ? t(lang, 'sidebar.away.active') : t(lang, 'sidebar.away.idle')}</span>
            <span className="away-sub">{awaySub}</span>
            {away.active && away.source === 'manual' && (
              <div className="timer-chips" role="group" aria-label="자리비움 종료 타이머">
                {AWAY_TIMER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`timer-chip${awayPreset === preset.id ? ' active' : ''}`}
                    aria-pressed={awayPreset === preset.id}
                    onClick={() => changeAway(applyAwayPreset(settings.awayMode, preset.id as AwayTimerPresetId))}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={away.active}
            aria-label={t(lang, 'sidebar.away.idle')}
            className={`away-switch${away.active ? ' on' : ''}`}
            onClick={() => changeAway(toggleAwayMode(settings.awayMode))}
          >
            {away.active ? 'ON' : 'OFF'}
          </button>
        </div>
        <button type="button" className={`btn btn-danger estop-full${estop ? ' on' : ''}`} aria-pressed={estop} onClick={() => props.onEstop(!estop)}>
          {estop ? `■ ${t(lang, 'sidebar.estop.release')}` : `■ ${t(lang, 'sidebar.estop')}`}
        </button>
      </div>
    </aside>
  );
}, orgSidebarPropsEqual);

export function OrgSidebar(props: Props) {
  return <MemoOrgSidebar {...useStableHandlers(props)} />;
}
