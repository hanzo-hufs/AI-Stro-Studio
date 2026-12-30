/**
 * 🏢 2D 픽셀 오피스(DEC-39 · DEC-43):
 * Canvas 배경 위에 16:10 SVG를 겹치고, OfficeScene의 방·모니터·봇 좌표를 공유한다.
 * 인라인 style 없이 SVG transform과 CSS 클래스만 사용한다(DEC-33 CSP 준수). 로컬 AI 표시는 없다(DEC-42).
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { SessionState } from '../../../../contracts/hub-events';
import type { ApiTokenCliId, BotConditionTier, GlobalAppSettings, OfficeSeasonMode, OfficeTimeMode, QueueItem, RoleFailoverStatePayload } from '../../../../contracts/ipc-channels';
import type { ReturnBubble, StudioSession } from '../../data/useStudio';
import { CLI_LABEL, useIpc } from '../../data/bridge';
import { subSessionsOf, type ChatView } from '../../logic/chat-stream';
import { ACTING_BADGE_TEXT, RETURN_BUBBLE_TEXT } from '../../logic/failover';
import {
  CONDITION_LABEL,
  FLOOR_LABELS,
  ZONE_LABEL,
  assignFloors,
  boostLevelOf,
  conditionBadge,
  conditionOf,
  conditionRemainingPctOf,
  countOpenTasksByAi,
  deepseekBadge,
  formatResetLabel,
  isApiTokenCli,
  isApiZombieActive,
  isWorking,
  officeLayout,
  remainingPctOf,
  resetsAtOf,
  restKindOf,
  subSessionSplit,
  timeOfDay,
  zoneOf,
  type OfficeZone,
  type RestKind,
} from '../../logic/office';
import { cliToAi } from '../../logic/wizard';
import { retargetBubbles, type ReportBubble } from '../../logic/office-bubbles';
import { deriveBodyDone, lastTaskStartMessages, latestStartedTaskId, taskWithTitle, type TaskTimelineMessage } from '../../logic/task-lifecycle';
import { useActiveLedger } from '../../data/reportLedger';
import { BOT_SIZE, computeOfficeScene, confirmBoardRect, monitorFxClasses, monitorRect, resolveOfficeOrientation, workingMonitorDesks, zoneLabelRects, type OfficeOrientation } from '../../logic/office-scene';
import type { ApprovalCenterFilter, ConfirmBoardItem } from '../../logic/office-confirm-board';
import { resolveSeason, seasonOptions } from '../../logic/office-season';
import { resolveAppLanguage, t } from '../../logic/i18n';
import { resolveOfficeLabelVisibility } from '../../logic/settings';
import { shouldAnimateOffice, usePageVisible } from '../../logic/visibility';
import type { QuotaSnapshots } from '../../logic/quota';
import { OfficeCanvas } from './OfficeCanvas';
import { formatProjectSignName } from './season-art';
import { MiniBot, PixelBot } from './PixelBot';
import { ContextMenu, type ContextMenuAction } from '../common/ContextMenu';
import { manualFailoverActions } from '../../logic/failover-candidates';
import {
  DISMISSED_DONE_BADGES_KEY,
  addDismissedDoneBadge,
  isDismissedDoneBadge,
  parseDismissedDoneBadges,
  type DismissedDoneBadge,
} from '../../logic/dismissed-done-badges';
import type { CanRetireRoleResult, RetirePhase } from '../../logic/role-retire';

interface Props {
  readonly sessions: readonly StudioSession[];
  readonly chats: Readonly<Record<string, ChatView>>;
  readonly states: Readonly<Record<string, SessionState | undefined>>;
  /** TASK-158(DEC-233): AI별 누적 작업 수(대기열 + 미완료 장부) 산정용. 없으면 빈 대기열로 본다. */
  readonly queue?: readonly QueueItem[];
  readonly quota: QuotaSnapshots | null;
  readonly settings: GlobalAppSettings;
  readonly theme: string;
  readonly selectedKey: string | null;
  readonly estop?: boolean;
  readonly dryRun?: boolean;
  /** 방금 완료 보고를 낸 봇(12초, DEC-48 B-3). */
  readonly reportBubbles?: readonly ReportBubble[];
  /** 원대복귀 직후 12초간 원래 Head 봇 머리 위 `복귀 완료!` 말풍선(DEC-50 · DEC-51). */
  readonly returnBubble?: ReturnBubble | null;
  readonly roleFailovers?: Readonly<Record<string, RoleFailoverStatePayload>>;
  readonly confirmBoardItems?: readonly ConfirmBoardItem[];
  /** taskId → 지시서 한 줄 요약(DEC-230). 봇 툴팁·완료 배지 툴팁에 `TASK-NNN · 요약`으로 쓴다. */
  readonly taskTitles?: Readonly<Record<string, string>>;
  readonly remoteApprovalEnabled?: boolean;
  readonly retirements?: Readonly<Record<string, RetirePhase>>;
  readonly retirementEligibility?: Readonly<Record<string, CanRetireRoleResult>>;
  readonly onSelect: (key: string) => void;
  readonly onOpenChat?: (key: string) => void;
  readonly onRetireRole?: (key: string) => void;
  readonly onManualFailover?: (key: string) => void;
  readonly onReturnOriginalRole?: (key: string) => void;
  readonly onOpenApprovals?: (filter: ApprovalCenterFilter) => void;
  /** 선택된 봇의 오피스 구역 변경 알림. */
  readonly onSelectedZoneChange?: (key: string | null, zone: OfficeZone | undefined) => void;
  /**
   * TASK-207(DEC-276 · Q-166): 오피스 뷰가 화면에 보이는가(다른 뷰가 열려 있으면 false).
   * false이거나 창이 숨김(document.visibilityState === 'hidden')인 동안 오피스 애니메이션과 시계 갱신만 멈춘다.
   * 사용자 설정(`settings.officeAnimation`)은 바꾸지 않는다. 생략하면 true(보임).
   */
  readonly officeVisible?: boolean;
  /** TASK-221(DEC-324 · Q-229): 이름표 숨김 체크박스 변경을 전역 설정에 저장한다(settings:global-update). 없으면 화면에만 반영. */
  readonly onUpdateSettings?: (patch: Partial<GlobalAppSettings>) => void;
  /** C3 루프탑 좌상단 간판. 비어 있으면 `AI-STRO HQ`. */
  readonly projectName?: string;
  /** TASK-341: 구독형 3-AI 환경변수 API 키 감지 여부(Claude는 Extra Usage 지원으로 미감지 시에도 허용). */
  readonly apiKeysDetected?: Readonly<Partial<Record<ApiTokenCliId, boolean>>>;
  /** DEC-644: 세로/가로 레이아웃 전환 모드(기본 'auto' — 컨테이너 비율 ResizeObserver 자동 전환). */
  readonly orientation?: 'auto' | OfficeOrientation;
}

interface BotInfo {
  readonly s: StudioSession;
  readonly tier: BotConditionTier;
  readonly restKind: RestKind;
  readonly resetsAt: string | null;
  readonly badge: string;
  readonly working: boolean;
  readonly awaiting: boolean;
  readonly active: boolean;
  readonly zone: OfficeZone;
  readonly runningSubs: number;
  readonly selectable: boolean;
  readonly standby: boolean;
  readonly apiZombie: boolean;
}

const TOD_LABEL = { day: '낮', sunset: '노을', night: '야간' } as const;
const MONITOR_CODE_LINES = [
  { x: 2, y: 1, w: 10, color: 'green' },
  { x: 2, y: 3, w: 14, color: 'yellow' },
  { x: 4, y: 5, w: 9, color: 'blue' },
  { x: 4, y: 7, w: 12, color: 'white' },
  { x: 2, y: 9, w: 7, color: 'green' },
  { x: 2, y: 11, w: 16, color: 'blue' },
  { x: 4, y: 13, w: 11, color: 'yellow' },
  { x: 2, y: 15, w: 13, color: 'white' },
  { x: 2, y: 17, w: 10, color: 'green' },
  { x: 2, y: 19, w: 14, color: 'yellow' },
  { x: 4, y: 21, w: 9, color: 'blue' },
  { x: 4, y: 23, w: 12, color: 'white' },
] as const;

/** 이름표 폭(6.6px 기준 ASCII ≈4.4, 한글 ≈6.5)에 맞춰 부서명 앞부분만 남긴다. */
function measureNameTextWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) <= 0x7f ? 4.4 : 6.5;
  return w;
}

function fitDept(dept: string, maxW: number): string {
  const head = dept.split('·')[0]?.trim() ?? dept;
  const budget = Math.max(14, maxW - 8);
  if (measureNameTextWidth(head) <= budget) return head;
  let out = '';
  for (const ch of head) {
    if (measureNameTextWidth(`${out}${ch}…`) > budget) break;
    out += ch;
  }
  return out.length > 0 ? `${out}…` : `${head.slice(0, 1)}…`;
}

/** 루프탑 간판 배경 폭. ASCII ≈4.4, 비-ASCII/한글 ≈6.8, 패딩 18, 최소 54, 최대 148. */
function projectSignWidth(name: string): number {
  let w = 0;
  for (const ch of name) {
    w += ch.charCodeAt(0) <= 0x7f ? 4.4 : 6.8;
  }
  return Math.min(148, Math.max(54, Math.ceil(w + 18)));
}

export function botInfo(
  s: StudioSession,
  view: ChatView | undefined,
  state: SessionState | undefined,
  quota: QuotaSnapshots | null,
  settings: GlobalAppSettings,
  standby = false,
  apiKeyDetected?: boolean,
): BotInfo {
  const q = quota?.[s.role.cli];
  const thresholds = { tiredMaxPct: settings.quotaTiredMaxPct, overheatedMaxPct: settings.quotaOverheatedMaxPct };
  const restKind = restKindOf(q);
  const tier = conditionOf(q, thresholds);
  const resetsAt = resetsAtOf(q);
  const awaiting = (view?.openApprovals.length ?? 0) > 0 || state === 'AWAITING_USER_TUI';
  const runningSubs = view ? subSessionsOf(view).filter((x) => x.running).length : 0;
  const working = isWorking(state);
  const apiZombie = isApiZombieActive(s.role.cli, q, settings.apiTokenModes, apiKeyDetected);
  const badgePct = conditionRemainingPctOf(q) ?? remainingPctOf(q);
  const zone = zoneOf(s.role.rank, tier, awaiting, restKind, apiZombie);
  return {
    s,
    tier,
    restKind,
    resetsAt,
    badge: apiZombie ? '🧟 API' : s.role.cli === 'deepseek' ? deepseekBadge(tier) : conditionBadge(tier, badgePct, resetsAt),
    working,
    awaiting,
    active: !standby && s.sessionId !== null && state !== 'EXITED',
    zone,
    runningSubs,
    selectable: !standby,
    standby,
    apiZombie,
  };
}

/** 머리 위 픽셀 말풍선. 애니메이션을 끄면 정지 상태로 보인다. */
/**
 * 책상 위 지속 `✅ TASK-XXX 완료` 배지(TASK-063). 12초 말풍선과 달리 Body가 쉬는 동안 계속 보이고, 새 지시서가 시작되면 사라진다.
 * 색만으로 전달하지 않도록 글자와 `aria-label`을 함께 둔다. 애니메이션이 없어 "애니메이션 끔"·동작 줄이기와 충돌하지 않는다.
 */
const NO_TASK_TITLES: Readonly<Record<string, string>> = {};

function DoneBadge({ cx, y, maxWidth, taskId, taskTitle, botKey, onDismiss }: { readonly cx: number; readonly y: number; readonly maxWidth: number; readonly taskId: string; readonly taskTitle?: string; readonly botKey: string; readonly onDismiss: (botKey: string, taskId: string) => void }) {
  const label = `${taskId} 완료`;
  // 툴팁·낭독 라벨에는 한 줄 요약(DEC-230)을 함께 담는다(배지 글자는 폭이 좁아 작업 번호만).
  const fullLabel = `${taskWithTitle(taskId, taskTitle)} 완료`;
  const preferredWidth = Math.min(76, 26 + taskId.length * 3.3);
  const width = Math.min(maxWidth, preferredWidth);
  return (
    <g transform={`translate(${cx - width / 2}, ${y})`} className="svg-done-badge" role="img" aria-label={fullLabel}>
      <title>{fullLabel}</title>
      <rect x={0} y={0} width={width} height={10} rx={2} className="svg-done-badge-bg" />
      <text x={(width - 8) / 2} y={7.3} textAnchor="middle" className="svg-done-badge-text" textLength={width < preferredWidth ? width - 13 : undefined} lengthAdjust="spacingAndGlyphs">
        {`✅ ${label}`}
      </text>
      <g
        className="svg-done-badge-close"
        role="button"
        aria-label="완료 배지 닫기"
        tabIndex={0}
        onClick={(event) => {
          event.stopPropagation();
          onDismiss(botKey, taskId);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
            event.stopPropagation();
            onDismiss(botKey, taskId);
          }
        }}
      >
        <rect x={width - 9} y={1} width={8} height={8} rx={2} className="svg-done-badge-close-bg" />
        <text x={width - 5} y={7.2} textAnchor="middle" className="svg-done-badge-close-text">✕</text>
      </g>
    </g>
  );
}

function SpeechBubble({ kind, cx, y, width, maxWidth, text, animated }: { readonly kind: 'approval' | 'done' | 'retire'; readonly cx: number; readonly y: number; readonly width: number; readonly maxWidth: number; readonly text: string; readonly animated: boolean }) {
  const bubbleW = Math.min(width, maxWidth);
  return (
    <g transform={`translate(${cx - bubbleW / 2}, ${y})`} className={`svg-bubble svg-bubble-${kind}${animated ? ' is-animated' : ''}`}>
      <rect x={0} y={0} width={bubbleW} height={10} rx={2} className="svg-bubble-bg" />
      <path d={`M ${bubbleW / 2 - 2.5} 10 h 5 l -2.5 2.5 z`} className="svg-bubble-bg" />
      <text x={bubbleW / 2} y={7.3} textAnchor="middle" className="svg-bubble-text" textLength={bubbleW < width ? bubbleW - 4 : undefined} lengthAdjust="spacingAndGlyphs">
        {text}
      </text>
    </g>
  );
}

export function OfficeView({
  sessions,
  chats,
  states,
  queue = [],
  quota,
  settings,
  theme,
  selectedKey,
  estop = false,
  dryRun = true,
  reportBubbles = [],
  returnBubble = null,
  roleFailovers = {},
  confirmBoardItems = [],
  taskTitles = NO_TASK_TITLES,
  remoteApprovalEnabled = false,
  retirements = {},
  retirementEligibility = {},
  onSelect,
  onOpenChat,
  onRetireRole,
  onManualFailover,
  onReturnOriginalRole,
  onOpenApprovals,
  onSelectedZoneChange,
  officeVisible = true,
  onUpdateSettings,
  projectName,
  apiKeysDetected,
  orientation = 'auto',
}: Props) {
  const ipc = useIpc();
  const timeId = useId();
  const seasonId = useId();
  const themeId = useId();
  const monitorId = useId();
  const [timeMode, setTimeMode] = useState<OfficeTimeMode>(settings.officeTimeMode);
  const [seasonMode, setSeasonMode] = useState<OfficeSeasonMode>(settings.officeSeasonMode ?? 'auto');
  // TASK-221(DEC-324 · Q-229): 이름표 숨김 2종 — 기본 꺼짐(표시). 켜면 즉시 반영·설정 저장.
  const [hideBotNames, setHideBotNames] = useState<boolean>(settings.officeHideBotNames === true);
  const [hideRoomNames, setHideRoomNames] = useState<boolean>(settings.officeHideRoomNames === true);
  // TASK-182(Q-146:3 · 3안): 캔버스 위 드롭다운을 완전히 제거하고, 상단 .office-bar 우측 끝 🎨 아이콘 팝오버로 옮긴다.
  const [themePopOpen, setThemePopOpen] = useState(false);
  const themeWrapRef = useRef<HTMLDivElement | null>(null);
  const themeBtnRef = useRef<HTMLButtonElement | null>(null);
  const floorTabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const [autoOrientation, setAutoOrientation] = useState<OfficeOrientation>('landscape');
  const [now, setNow] = useState(() => new Date());
  const [floor, setFloor] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ readonly key: string; readonly x: number; readonly y: number } | null>(null);
  const [dismissedDoneBadges, setDismissedDoneBadges] = useState<readonly DismissedDoneBadge[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      return parseDismissedDoneBadges(window.localStorage.getItem(DISMISSED_DONE_BADGES_KEY));
    } catch {
      return [];
    }
  });
  // TASK-207(DEC-276 · Q-165·166): 창이 숨김이거나 오피스가 화면에 없으면 오피스 애니메이션·표시용 시계 갱신만 멈춘다(설정 값은 그대로).
  // displayActive = 화면 표시용 주기 작업 허용 여부(창 보임 && 오피스 보임). animated = 사용자 설정까지 포함한 애니메이션 실행 여부.
  const pageVisible = usePageVisible();
  const displayActive = officeVisible && pageVisible;
  const animated = shouldAnimateOffice(settings.officeAnimation, officeVisible, pageVisible);

  const hasTimedConfirm = confirmBoardItems.some((item) => item.createdAtMs !== null);

  useEffect(() => setTimeMode(settings.officeTimeMode), [settings.officeTimeMode]);
  useEffect(() => setSeasonMode(settings.officeSeasonMode ?? 'auto'), [settings.officeSeasonMode]);
  // 체크박스 변경: 화면에는 즉시 반영하고 전역 설정에 저장한다(settings:global-update). 부모 콜백이 없으면 직접 저장한다.
  const persistSettings = (patch: Partial<GlobalAppSettings>) => {
    if (onUpdateSettings) {
      onUpdateSettings(patch);
      return;
    }
    if (ipc === null) return;
    void ipc.invoke('settings:global-update', { patch }).catch(() => undefined);
  };
  const toggleHideBotNames = (checked: boolean) => {
    setHideBotNames(checked);
    persistSettings({ officeHideBotNames: checked });
  };
  const toggleHideRoomNames = (checked: boolean) => {
    setHideRoomNames(checked);
    persistSettings({ officeHideRoomNames: checked });
  };
  // 계약 필드(settings)가 바뀌면 화면 상태도 맞춘다(설정 화면에서 바꾼 값을 오피스에 돌아왔을 때 반영).
  useEffect(() => {
    const resolved = resolveOfficeLabelVisibility(settings);
    setHideBotNames(resolved.botNames);
    setHideRoomNames(resolved.roomNames);
  }, [settings.officeHideBotNames, settings.officeHideRoomNames]);
  // 🎨 팝오버: 바깥 클릭 또는 Esc로 닫고, 닫힐 때 트리거 버튼으로 포커스를 복원한다.
  useEffect(() => {
    if (!themePopOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const wrap = themeWrapRef.current;
      if (wrap && !wrap.contains(event.target as Node)) setThemePopOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setThemePopOpen(false);
        themeBtnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [themePopOpen]);
  useEffect(() => {
    if (!hasTimedConfirm && timeMode !== 'auto' && seasonMode !== 'auto') return;
    // TASK-207(DEC-276 · Q-165): 창이 숨김이거나 오피스가 안 보이는 동안에는 표시용 시계 갱신을 멈춘다.
    if (!displayActive) return;
    setNow(new Date());
    const t = window.setInterval(() => setNow(new Date()), 60 * 1000);
    return () => window.clearInterval(t);
  }, [hasTimedConfirm, timeMode, seasonMode, displayActive]);
  useEffect(() => {
    // 다시 보이면 한 번에 최신 시각으로 맞춘다.
    if (displayActive) setNow(new Date());
  }, [displayActive]);

  // DEC-644: .office-stage-wrap 크기 변화에 따라 가로↔세로 B안 자동 전환(히스테리시스 적용 · ResizeObserver 미지원 환경 안전 폴백).
  useEffect(() => {
    if (orientation !== 'auto') return;
    const el = stageWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setAutoOrientation(resolveOfficeOrientation(rect.width, rect.height));
    }
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      setAutoOrientation((prev) => {
        const next = resolveOfficeOrientation(box.width, box.height, prev);
        return next === prev ? prev : next;
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [orientation]);

  // TASK-239(DEC-381): 세션 목록에는 임시 대행 슬롯이 없다(Head도 원래 슬롯 하나). 대행이 시작·종료돼도 층 구성은 그대로다.
  const activeSessions = sessions;
  const layout = useMemo(() => officeLayout(activeSessions.length), [activeSessions.length]);
  const floors = useMemo(() => assignFloors(activeSessions.map((s) => ({ rank: s.role.rank, s }))), [activeSessions]);
  const safeFloor = Math.min(floor, Math.max(0, floors.length - 1));
  const onFloor = useMemo(() => (floors[safeFloor] ?? []).flatMap((x) => {
    const s = x.s;
    const state = roleFailovers[s.key];
    if (!state?.hotSwapped || !state.actingCli) return [{ session: s, standby: false }];
    const actingSession: StudioSession = {
      ...s,
      title: `[대행 · ${CLI_LABEL[state.actingCli]}] ${s.title}`,
      role: { ...s.role, cli: state.actingCli, model: state.actingModel?.model ?? s.role.model, effort: state.actingModel?.effort ?? s.role.effort },
    };
    // Head는 같은 슬롯 한 명으로만 보인다(대행 AI 표시만 바뀜). Body는 기존대로 원래 봇(대기)과 대행 봇을 함께 보인다.
    if (s.role.rank === 'Head') return [{ session: actingSession, standby: false }];
    const originalSession: StudioSession = { ...s, key: `${s.key}:original`, title: `원래 ${s.title}`, sessionId: null };
    return [{ session: originalSession, standby: true }, { session: actingSession, standby: false }];
  }), [floors, safeFloor, roleFailovers]);
  // TASK-435(DEC-533): layout · bots 참조를 useMemo로 안정화해 scene 메모이제이션 무력화를 방지한다.
  const bots = useMemo(() => onFloor.map(({ session, standby }) =>
    botInfo(
      session,
      chats[session.key],
      states[session.key],
      quota,
      settings,
      standby,
      isApiTokenCli(session.role.cli) ? apiKeysDetected?.[session.role.cli] : undefined,
    ),
  ), [onFloor, chats, states, quota, settings, apiKeysDetected]);

  const selectedBotZone = selectedKey !== null ? bots.find((b) => b.s.key === selectedKey)?.zone : undefined;
  useEffect(() => {
    onSelectedZoneChange?.(selectedKey, selectedBotZone);
  }, [onSelectedZoneChange, selectedKey, selectedBotZone]);

  // TASK-063: 지속 `완료` 배지 — 각 Body가 마지막으로 받은 지시서(대화 타임라인)와 보고서 장부로 매번 다시 계산한다(앱 재시작 뒤에도 같은 결과).
  const ledger = useActiveLedger();
  // TASK-158(DEC-233): AI별 누적 오픈 Task 수(대기열 + 미완료 장부). 작업 중 비방전 봇이 2건 이상이면 불꽃 부스트를 점화한다.
  const openTasksByAi = useMemo(() => countOpenTasksByAi({ queue, ledger }), [queue, ledger]);
  const bodyKeys = sessions.filter((s) => s.role.rank === 'Body').map((s) => s.key).join('\u0000');
  const timelines = useMemo(() => {
    const out: Record<string, readonly TaskTimelineMessage[]> = {};
    for (const key of bodyKeys === '' ? [] : bodyKeys.split('\u0000')) {
      // 마지막 지시서 시작 메시지만 필요하다(스트리밍마다 전체 메시지에 정규식을 돌리지 않는다).
      out[key] = lastTaskStartMessages(chats[key]?.items ?? []);
    }
    return out;
  }, [bodyKeys, chats]);
  const doneByKey = useMemo(
    () => deriveBodyDone({ bodies: Object.keys(timelines).map((key) => ({ key })), timelines, sessionStates: states, ledger }),
    [timelines, states, ledger],
  );
  const dismissDoneBadge = (botKey: string, taskId: string) => {
    const next = addDismissedDoneBadge(dismissedDoneBadges, botKey, taskId);
    setDismissedDoneBadges(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(DISMISSED_DONE_BADGES_KEY, JSON.stringify(next));
      } catch {
        // 저장소 장애가 있어도 현재 화면 닫기 상태는 유지한다.
      }
    }
  };
  // 부서 정보가 없는 hub:event 말풍선은 같은 CLI의 첫 Body로 가므로, 그 지시서를 실제로 받은 Body 쪽으로 옮긴다.
  const bubbles = useMemo(
    () => retargetBubbles(reportBubbles, Object.entries(timelines).map(([key, messages]) => ({ key, latestTaskId: latestStartedTaskId(messages) }))),
    [reportBubbles, timelines],
  );
  const lang = resolveAppLanguage(settings.language);
  const realTod = timeOfDay(now.getHours(), 'auto');
  const tod = timeOfDay(now.getHours(), timeMode);
  const season = resolveSeason(now, seasonMode, lang);
  const availableSeasonOptions = seasonOptions(now, lang);
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const resolvedOrientation: OfficeOrientation = orientation === 'auto' ? autoOrientation : orientation;

  const scene = useMemo(
    () =>
      computeOfficeScene(
        layout.tier,
        bots.map((b) => ({
          key: b.s.key,
          zone: b.zone,
          deskZone: b.s.role.rank === 'Head' ? 'war-room' : 'island',
          working: b.working,
          active: b.active,
        })),
        resolvedOrientation,
      ),
    [layout.tier, bots, resolvedOrientation],
  );

  const isAtelier = scene.layoutKind === 'atelier';
  const isPortrait = scene.layoutKind === 'portrait';
  const tags = zoneLabelRects(scene);
  const signName = formatProjectSignName(projectName);
  const signW = projectSignWidth(signName);
  const signX = scene.building.x + 6;
  const signY = scene.building.y - 16;
  const pendingConfirmCount = confirmBoardItems.length;
  const openLabel = pendingConfirmCount ? `컨펌함 열기 (${pendingConfirmCount}건)` : '컨펌함 열기';
  const boardTitle = `${openLabel}${remoteApprovalEnabled ? ' · 원격 승인 켜짐' : ''}`;
  const board = confirmBoardRect(scene.confirmBoard);
  const boardCenterX = board.x + board.w / 2;
  const boardNumY = isPortrait
    ? board.y + 27
    : board.y + Math.min(isAtelier ? 17 : 18, Math.round(board.h * (isAtelier ? 0.5 : 0.42)));
  const boardSubY = boardNumY + (isPortrait ? 10 : isAtelier ? 8 : 11);
  const boardHintY = board.y + board.h - (isPortrait ? 4 : isAtelier ? 2.5 : 6);
  const openBoard = () => onOpenApprovals?.('all');

  const tierDesc =
    isPortrait
      ? `${layout.label} · 세로 브리지`
      : isAtelier
        ? `${layout.label} · 아틀리에 (1~4명)`
        : layout.tier === 'open-tech'
          ? `${layout.label} (5~8명)`
          : safeFloor === 0
            ? '3층 사옥 · 본관 (지휘실 · 개발팀)'
            : '3층 사옥 · 별관 (추가 개발팀)';

  const onBotKeyDown = (e: KeyboardEvent<SVGGElement>, key: string, allowContextMenu: boolean) => {
    if (allowContextMenu && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      setContextMenu({ key, x: rect.left, y: rect.bottom });
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(key);
    }
  };

  const headSession = useMemo(() => sessions.find((s) => s.role.rank === 'Head') ?? null, [sessions]);
  const totalConversationTurns = useMemo(
    () =>
      sessions.reduce(
        (sum, s) =>
          sum + (chats[s.key]?.items.filter((item) => item.kind === 'user' || item.kind === 'assistant').length ?? 0),
        0,
      ),
    [sessions, chats],
  );
  const showFirstChatCta = headSession !== null && totalConversationTurns === 0;

  const zoneTagEntries = isPortrait
    ? ([
        ['warRoom', '지휘실', 'tag-head', 30],
        ['office1F', '실무 사무실', 'tag-atelier', 40],
        ['clinic', '보건실', '', 30],
        ['grave', '충전 정원', '', 32],
      ] as const)
    : isAtelier
      ? ([
          ['warRoom', '지휘실', 'tag-head', 30],
          ['office1F', '아틀리에 스튜디오', 'tag-atelier', 56],
          ['clinic', '보건 코너', '', 32],
          ['grave', '충전 정원', '', 32],
        ] as const)
      : ([
          ['warRoom', '3F 지휘실', 'tag-head', tags.warRoom.w],
          ['office2F', '2F 개발 1팀', '', tags.office2F.w],
          ['office1F', '1F 개발 2팀', '', tags.office1F.w],
          ['clinic', '3F 보건실', '', tags.clinic.w],
          ['grave', '충전 정원', '', tags.grave.w],
        ] as const);

  const handleFloorTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = FLOOR_LABELS.length;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (safeFloor + 1) % count;
    else if (event.key === 'ArrowLeft') nextIndex = (safeFloor - 1 + count) % count;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = count - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    setFloor(nextIndex);
    floorTabRefs.current[nextIndex]?.focus();
  };

  return (
    <div className={`office tier-${layout.tier} layout-${scene.layoutKind}${animated ? '' : ' is-static'}`} aria-label={t(lang, 'office.aria')}>
      <div className="office-bar">
        <div className="row">
          <strong className="office-heading">🏢 {t(lang, 'office.heading')}</strong>
          <span className="office-tier-pill">{tierDesc}</span>
        </div>
        <div className="row">
          {layout.floors === 2 ? (
            <div className="seg floor-tabs" role="tablist" aria-label="사옥 구역" onKeyDown={handleFloorTabKeyDown}>
              {FLOOR_LABELS.map((label, i) => (
                <button
                  key={label}
                  ref={(el) => { floorTabRefs.current[i] = el; }}
                  type="button"
                  role="tab"
                  tabIndex={safeFloor === i ? 0 : -1}
                  aria-selected={safeFloor === i}
                  className={safeFloor === i ? 'active' : ''}
                  onClick={() => setFloor(i)}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <span className="small muted mono">저전력 2fps</span>
          )}
          {/* TASK-182(Q-146:3 · 3안): 상단 바 우측 끝 조용한 🎨 아이콘 + 클릭 팝오버(표시·분위기) */}
          <div className={`office-theme-wrap${themePopOpen ? ' open' : ''}`} ref={themeWrapRef}>
            <button
              ref={themeBtnRef}
              type="button"
              className={`office-theme-btn${themePopOpen ? ' open' : ''}`}
              aria-label={t(lang, 'office.themeBtn')}
              title={t(lang, 'office.themeBtn')}
              aria-haspopup="dialog"
              aria-expanded={themePopOpen}
              onClick={() => setThemePopOpen((v) => !v)}
            >
              🎨
            </button>
            {themePopOpen && (
              <div className="office-theme-popover" role="dialog" aria-label={t(lang, 'office.themeBtn')}>
                <div className="office-theme-pop-title">
                  <span>{t(lang, 'office.themeBtn')}</span>
                  <span className="small muted">{availableSeasonOptions.find((o) => o.value === seasonMode)?.label ?? ''} · {TOD_LABEL[tod]}</span>
                </div>
                <div className="office-theme-field">
                  <label htmlFor={seasonId}>{t(lang, 'office.seasonLabel')}</label>
                  <select
                    id={seasonId}
                    className="office-time-select"
                    aria-label="오피스 시즌 선택"
                    value={seasonMode}
                    onChange={(e) => setSeasonMode(e.target.value as OfficeSeasonMode)}
                  >
                    {availableSeasonOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="office-theme-field">
                  <label htmlFor={timeId}>{t(lang, 'office.timeLabel')}</label>
                  <select
                    id={timeId}
                    className="office-time-select"
                    aria-label="오피스 시간대 선택"
                    value={timeMode}
                    onChange={(e) => setTimeMode(e.target.value as OfficeTimeMode)}
                  >
                    <option value="auto">↻ 자동 ({hhmm} {TOD_LABEL[realTod]})</option>
                    <option value="day">☀ 낮</option>
                    <option value="sunset">🌇 노을</option>
                    <option value="night">🌙 야간</option>
                  </select>
                </div>
                <p className="small muted">시즌·시간대는 현재 화면에만 임시 적용됩니다(기본값은 전역 설정).</p>
                {/* TASK-221(DEC-324 · Q-229): 이름표 숨김 체크박스 2종(즉시 반영·설정 저장). */}
                <div className="office-theme-field office-theme-checks" role="group" aria-label="오피스 이름표 표시">
                  <label className="office-theme-check" htmlFor={`${themeId}-hide-bot-names`}>
                    <input
                      id={`${themeId}-hide-bot-names`}
                      type="checkbox"
                      className="check"
                      checked={hideBotNames}
                      onChange={(e) => toggleHideBotNames(e.target.checked)}
                    />
                    <span>캐릭터 이름표 숨기기</span>
                  </label>
                  <label className="office-theme-check" htmlFor={`${themeId}-hide-room-names`}>
                    <input
                      id={`${themeId}-hide-room-names`}
                      type="checkbox"
                      className="check"
                      checked={hideRoomNames}
                      onChange={(e) => toggleHideRoomNames(e.target.checked)}
                    />
                    <span>호실 이름표 숨기기</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {showFirstChatCta && headSession && (
        <div className="v262-office-first-chat-banner" role="region" aria-label="첫 대화 시작 안내">
          <span className="small">아직 대화가 시작되지 않았습니다. 기획자(Head)에게 만들고 싶은 내용을 편하게 말해 보세요.</span>
          <button
            type="button"
            className="btn btn-sm btn-accent"
            onClick={() => (onOpenChat ? onOpenChat(headSession.key) : onSelect(headSession.key))}
          >
            💬 Head(기획자)와 첫 대화 시작하기
          </button>
        </div>
      )}

      <div className="office-stage-wrap" ref={stageWrapRef} data-theme-bg-zone="office">
        <div className={`office-floor time-${tod}${isPortrait ? ' is-portrait' : ''}`}>
          <OfficeCanvas scene={scene} timeOfDay={tod} theme={theme} season={season} animated={animated} />

          <svg
            className="office-svg-overlay"
            viewBox={`${scene.viewport.x} ${scene.viewport.y} ${scene.viewport.w} ${scene.viewport.h}`}
            preserveAspectRatio="xMidYMid meet"
            aria-label="오피스 AI 배치도"
          >
            <g className="svg-project-sign" aria-label={signName} transform={`translate(${signX}, ${signY})`}>
              <rect width={signW} height={13} rx={1.5} className="svg-project-sign-bg" />
              <rect width={signW} height={2} className="svg-project-sign-accent" />
              <rect x={3} y={5} width={3} height={3} className="svg-project-sign-accent" />
              <text x={9} y={10} className="svg-project-sign-text">{signName}</text>
            </g>

            {zoneTagEntries.map(([room, label, colorClass, width]) => {
              const tag = tags[room];
              return (
                <g key={room} transform={`translate(${tag.x}, ${tag.y})`} className="svg-zone-tag">
                  {!hideRoomNames && (
                    <>
                      <rect width={width} height={tag.h} rx={1.5} className="svg-tag-bg" />
                      <text x={2.5} y={5.3} className={`svg-tag-text ${colorClass}`}>{label}</text>
                    </>
                  )}
                </g>
              );
            })}

            {/* 컨펌보드(TASK-150 · Q-123:2): 원목 스탠딩 녹색 칠판(캔버스) 위의 클릭 가능한 SVG 그룹 — 방 어디를 눌러도 통합 컨펌함이 열린다. */}
            <g
              className="svg-confirm-board"
              role="button"
              tabIndex={0}
              aria-label={openLabel}
              onClick={openBoard}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openBoard();
                }
              }}
            >
              <title>{boardTitle}</title>
              <rect className="svg-confirm-hit" x={scene.confirmBoard.x} y={scene.confirmBoard.y} width={scene.confirmBoard.w} height={scene.confirmBoard.h} rx={3} />
              <g transform={`translate(${tags.confirmBoard.x}, ${tags.confirmBoard.y})`} className="svg-zone-tag">
                {!hideRoomNames && (
                  <>
                    <rect width={tags.confirmBoard.w} height={tags.confirmBoard.h} rx={1.5} className="svg-tag-bg" />
                    <text x={2.5} y={5.3} className="svg-tag-text">{pendingConfirmCount > 0 ? `📋 컨펌 보드 (${pendingConfirmCount})` : '📋 컨펌 보드'}</text>
                  </>
                )}
              </g>
              {Array.from({ length: Math.min(3, pendingConfirmCount) }, (_, i) => {
                const postW = isPortrait ? 9 : 11;
                const postH = isPortrait ? 7.5 : 9;
                const postX = isPortrait ? board.x + 4 + i * 12 : board.x + 7 + i * 15;
                const postY = isPortrait ? board.y + 3.5 : board.y + 4;
                const pinX = isPortrait ? 3.5 : 4;
                return (
                  <g key={i} className={`svg-postit postit-${i}`} transform={`translate(${postX}, ${postY})`}>
                    <rect className="svg-postit-paper" width={postW} height={postH} />
                    <rect className="svg-postit-pin" x={pinX} y={1} width={2} height={2} />
                  </g>
                );
              })}
              <text x={boardCenterX} y={boardNumY} className={`svg-board-num${isPortrait ? ' compact' : ''}${pendingConfirmCount > 0 ? ' has-pending' : ''}`}>{pendingConfirmCount}</text>
              <text x={boardCenterX} y={boardSubY} className="svg-board-sub">{pendingConfirmCount > 0 ? '대기 중인 컨펌' : '대기 없음'}</text>
              <text x={boardCenterX} y={boardHintY} className="svg-board-hint">클릭하여 열기</text>
            </g>

            {workingMonitorDesks(scene.desks).map((desk, index) => {
              const botKey = desk.botKey;
              if (botKey === null) return null;
              const monitor = monitorRect(desk);
              const clipId = `office-monitor-clip-${monitorId}-${index}`;
              return (
                <g key={botKey} transform={`translate(${monitor.x + 1}, ${monitor.y + 1})`} aria-hidden="true">
                  <defs>
                    <clipPath id={clipId}>
                      <rect x={0} y={0} width={monitor.w - 2} height={monitor.h - 2} />
                    </clipPath>
                  </defs>
                  {/* 클립은 움직이지 않는 바깥 <g>에 둔다. 애니메이션(translateY)이 걸린 요소에 같이 걸면 클립 창도 따라 올라가 줄이 모니터 밖으로 삐져나온다. */}
                  <g clipPath={`url(#${clipId})`}>
                    <g className={`office-monitor-fx-scroll ${monitorFxClasses(botKey, animated)}`}>
                      {MONITOR_CODE_LINES.map((line, lineIndex) => (
                        <rect key={lineIndex} x={line.x} y={line.y} width={line.w} height={1} className={`office-monitor-line ${line.color}`} />
                      ))}
                    </g>
                  </g>
                </g>
              );
            })}

            {/* AI 픽셀 봇 + 2+N 미니봇 + 이름표 + 컨디션 배지 */}
            {bots.map((b) => {
              const p = scene.placements[b.s.key];
              if (!p) return null;
              const isSel = selectedKey === b.s.key;
              const atDesk = p.zone === 'war-room' || p.zone === 'island';
              const split = atDesk ? subSessionSplit(b.runningSubs) : { shown: 0, extra: 0 };
              const done = bubbles.find((x) => x.botKey === b.s.key);
              const candidateDoneBadge = doneByKey[b.s.key];
              const doneBadge = candidateDoneBadge && !isDismissedDoneBadge(dismissedDoneBadges, b.s.key, candidateDoneBadge.taskId)
                ? candidateDoneBadge
                : undefined;
              const isActing = roleFailovers[b.s.key]?.hotSwapped === true;
              // 12초 창이 지났으면(타이머가 지워졌어도) 띄우지 않는다.
              const returned = returnBubble !== null && returnBubble.roleKey === b.s.key && returnBubble.until > Date.now();
              const retirePhase = retirements[b.s.key];
              const retireLabel = retirePhase === 'reporting' ? '해체 보고 작성 중' : retirePhase === 'awaiting-head' || retirePhase === 'waiting-idle' ? 'Head 컨펌 대기' : retirePhase === 'fallback-pending' ? '자동 요약 확인 필요' : retirePhase === 'removing' ? '해체 중' : retirePhase === 'failed' ? '해체 실패' : '';
              // 화면 낭독기는 라벨만 읽으므로 말풍선 상태도 담는다.
              const bubbleState = retireLabel ? ` · ${retireLabel}` : b.awaiting ? ' · 승인 대기' : returned ? ' · 복귀 완료' : done ? ' · 완료 보고' : doneBadge ? ` · ${taskWithTitle(doneBadge.taskId, taskTitles[doneBadge.taskId])} 완료` : '';
              // TASK-152(DEC-230): 일하는 중인 Body의 마지막 지시서에 한 줄 요약이 있으면 툴팁·낭독 라벨에 `TASK-NNN · 요약 처리 중`을 덧붙인다(요약이 없으면 기존 라벨 그대로).
              const workingTaskId = b.working ? latestStartedTaskId(timelines[b.s.key] ?? []) : null;
              const workingTitle = workingTaskId === null ? undefined : taskTitles[workingTaskId];
              const taskNote = workingTaskId !== null && workingTitle !== undefined ? ` · ${taskWithTitle(workingTaskId, workingTitle)} 처리 중` : '';
              const zoneLabel = ZONE_LABEL[b.zone];
              const resetText = b.tier === 'exhausted' ? formatResetLabel(b.resetsAt, b.restKind) : null;
              const resetInfo = resetText ? ` · 복구 예정 ${resetText}` : '';
              const label = `${b.s.title} · ${zoneLabel} · ${CONDITION_LABEL[b.tier]}${resetInfo}${b.apiZombie ? ' · API 토큰 사용 중' : ''}${b.working ? ' · 작업 중' : ''}${taskNote}${isActing ? ' · 권한대행 중' : ''}${bubbleState}`;
              const deptText = fitDept(b.s.role.dept, p.plateMaxW);
              const plateW = Math.min(p.plateMaxW, Math.max(32, Math.ceil(measureNameTextWidth(deptText) + 10)));
              const badgeW = Math.min(36, p.plateMaxW);
              const centerX = p.size / 2;
              const badgeShift = isActing || b.standby ? 9 : 0; // [대행]/[대기] 배지가 봇 위로 올라가므로 말풍선도 그만큼 올린다
              const bubbleY = (atDesk ? -13 - 13 / p.scale : -13) - badgeShift;
              const bubblePosition = { cx: centerX, y: bubbleY, maxWidth: p.plateMaxW };

              return (
                <g
                  key={b.s.key}
                  transform={`translate(${p.x}, ${p.y}) scale(${p.scale})`}
                  className={`svg-bot-seat${isSel ? ' selected' : ''}`}
                  role={b.selectable ? 'button' : undefined}
                  tabIndex={b.selectable ? 0 : -1}
                  aria-pressed={isSel}
                  aria-label={label}
                  onClick={() => b.selectable && onSelect(b.s.key)}
                  onDoubleClick={() => b.selectable && onOpenChat?.(b.s.key)}
                  onKeyDown={(e) => b.selectable && onBotKeyDown(e, b.s.key, !b.standby)}
                  onContextMenu={(e) => {
                    if (b.standby) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setContextMenu({ key: b.s.key, x: e.clientX, y: e.clientY });
                  }}
                >
                  <title>{label}</title>

                  {/* 선택 금색 테두리 */}
                  <rect
                    className="svg-bot-ring"
                    x={-4}
                    y={-3}
                    width={p.size + 8}
                    height={p.size + (b.badge ? 25 : 15)}
                    rx={3}
                  />

                  {/* 하위 세션 미니봇(최대 2마리 좌우 대칭) + 초과 +N 배지 */}
                  {split.shown >= 1 && (
                    <MiniBot cli={b.s.role.cli} running animated={animated} label="하위 세션 1" x={-BOT_SIZE.mini} y={p.size - BOT_SIZE.mini} width={BOT_SIZE.mini} height={BOT_SIZE.mini} />
                  )}
                  {split.shown >= 2 && (
                    <MiniBot cli={b.s.role.cli} running animated={animated} label="하위 세션 2" x={p.size} y={p.size - BOT_SIZE.mini} width={BOT_SIZE.mini} height={BOT_SIZE.mini} />
                  )}
                  {split.extra > 0 && (
                    <g transform={`translate(${p.size}, -2)`}>
                      <rect x={0} y={0} width={13} height={8} rx={4} className="svg-plus-bg" />
                      <text x={6.5} y={5.9} textAnchor="middle" className="svg-plus-text">
                        +{split.extra}
                      </text>
                    </g>
                  )}

                  {/* 메인 픽셀 봇 (DEC-43 · DEC-100 · TASK-131 6상태) — TASK-158(DEC-233) 부스트 건수 · TASK-315(DEC-479·480) API 좀비 전달 */}
                  <PixelBot
                    cli={b.s.role.cli}
                    tier={b.tier}
                    restKind={b.restKind}
                    working={b.working}
                    animated={animated}
                    boostCount={openTasksByAi[cliToAi(b.s.role.cli)] ?? 0}
                    apiZombie={b.apiZombie}
                    label={label}
                    x={0}
                    y={0}
                    width={p.size}
                    height={p.size}
                  />

                  {/* 권한대행 Head 금색/보라 [대행] 배지(DEC-50) — 봇 머리를 가리지 않게 봇 위(y<0)에 둔다 */}
                  {(isActing || b.standby) && (
                    <g transform={`translate(${centerX - 8}, -9.5)`} className="svg-acting-badge">
                      <rect x={0} y={0} width={16} height={8} rx={2} className="svg-acting-bg" />
                      <text x={8} y={5.9} textAnchor="middle" className="svg-acting-text">
                        {b.standby ? '대기' : ACTING_BADGE_TEXT}
                      </text>
                    </g>
                  )}

                  {/* 이름표 — TASK-221(DEC-324 · Q-229): 숨김을 켜면 이름 글귀(이름표)만 숨긴다. 상태 배지·말풍선·접근성 라벨은 유지. */}
                  {!hideBotNames && (
                    <>
                      <rect x={centerX - plateW / 2} y={p.size + 1} width={plateW} height={11} rx={2.4} className="svg-name-bg" />
                      <text x={centerX} y={p.size + 8.7} textAnchor="middle" className="svg-name-text">
                        {deptText}
                      </text>
                    </>
                  )}

                  {/* 피곤/고열/방전 컨디션 배지 및 API 좀비 배지 */}
                  {b.badge !== '' && (
                    <g transform={`translate(${centerX - badgeW / 2}, ${p.size + 13})`}>
                      <rect x={0} y={0} width={badgeW} height={9} rx={2} className={`svg-cond-bg tier-${b.tier}${b.apiZombie ? ' is-api-zombie' : ''}`} />
                      <text x={badgeW / 2} y={6.6} textAnchor="middle" className={`svg-cond-text tier-${b.tier}${b.apiZombie ? ' is-api-zombie' : ''}`}>
                        {b.badge}
                      </text>
                    </g>
                  )}

                  {/* 말풍선(DEC-48)은 모니터 위에 두고 승인 대기를 완료 보고보다 먼저 표시한다. */}
                  {b.awaiting ? (
                    <SpeechBubble kind="approval" {...bubblePosition} width={30} text="💬 승인?" animated={animated} />
                  ) : retirePhase ? (
                    <SpeechBubble
                      kind="retire"
                      {...bubblePosition}
                      width={48}
                      text={retirePhase === 'reporting' ? '📝 해체 보고' : retirePhase === 'removing' ? '🗑 해체 중' : retirePhase === 'failed' ? '⚠ 삭제 실패' : retirePhase === 'fallback-pending' ? '⚠ 요약 확인' : '⏳ Head 컨펌'}
                      animated={animated}
                    />
                  ) : returned ? (
                    <SpeechBubble key={`return:${returnBubble?.until ?? 0}`} kind="done" {...bubblePosition} width={46} text={`✅ ${RETURN_BUBBLE_TEXT}`} animated={animated} />
                  ) : done ? (
                    <SpeechBubble key={`${done.key}:${done.expiresAt}`} kind="done" {...bubblePosition} width={42} text="✅ 완료! 🎉" animated={animated} />
                  ) : (
                    // 말풍선(방금 끝남 12초)이 없을 때만 지속 배지를 같은 자리에 둔다.
                    doneBadge && <DoneBadge {...bubblePosition} taskId={doneBadge.taskId} taskTitle={taskTitles[doneBadge.taskId]} botKey={b.s.key} onDismiss={dismissDoneBadge} />
                  )}
                </g>
              );
            })}
          </svg>

        </div>
      </div>

      <div className="office-foot">
        <span className="muted small">AI 클릭: 우측 상세 · 더블클릭: 채팅 열기 · 우클릭: 부서 메뉴 · 컨펌 보드 클릭: 통합 컨펌함</span>
        <span className={`small mono ${estop ? 'foot-err' : 'foot-ok'}`}>
          {estop ? '■ 긴급 정지 활성' : dryRun ? '● 자동 전달: 시뮬레이션 모드(안전)' : '● 자동 전달: 활성'}
        </span>
      </div>
      {contextMenu && (() => {
        const key = contextMenu.key;
        const targetSession = sessions.find((s) => s.key === key);
        const isHeadTarget = targetSession?.role.rank === 'Head';
        const eligibility = retirementEligibility[key];
        const actions: ContextMenuAction[] = [
          { id: 'open-chat', label: '💬 채팅창 열기', onSelect: () => onOpenChat?.(key) },
          ...manualFailoverActions(key, roleFailovers[key]?.hotSwapped === true, retirements[key] !== undefined, onManualFailover, onReturnOriginalRole),
          ...(!isHeadTarget ? [{
            id: 'retire',
            label: '🗑 부서 해체(삭제)…',
            ...(eligibility && !eligibility.ok ? { disabledReason: eligibility.reason } : {}),
            danger: true,
            onSelect: () => onRetireRole?.(key),
          }] : []),
        ];
        return <ContextMenu x={contextMenu.x} y={contextMenu.y} label="부서 메뉴" actions={actions} onClose={() => setContextMenu(null)} />;
      })()}
    </div>
  );
}
