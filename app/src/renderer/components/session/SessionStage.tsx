/**
 * 세션 무대(C-07): 기본 면은 네이티브 대화(NativeChatView), 비상 시에만 [터미널](PTY 안전망)로 배타 전환한다.
 * 상단 우측: [대화 | 터미널] · [■ 중단] · [세션 종료/시작]. 권한 모드는 프로젝트 최상단 헤더에서 통합 제어한다(DEC-495).
 * 무대에서 보이지 않는 세션(slot 'hidden')도 화면만 숨기고 그대로 둔다(logic/stage.ts) — 터미널 출력 유실 방지.
 */

import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CliId, ModelSelection } from '../../../../contracts/cli-adapter';
import type { SessionState } from '../../../../contracts/hub-events';
import type { AiStroIpcBridge, DesignLexiconPackId, McpRoleRuntimeStatus, PersonalPlansConfig, RemoteApprovalSettings, RoleFailoverStatePayload } from '../../../../contracts/ipc-channels';
import type { ApprovalDecision, ChatPermissionMode, ProtocolSlashCommand, SessionSurface } from '../../../../contracts/protocol-engine';
import { CLI_GLYPH, CLI_LABEL } from '../../data/bridge';
import { demoRaw } from '../../data/demo';
import type { QueuedMessage, StagedAttachment, StageImageInput, StudioSession, UndoResult } from '../../data/useStudio';
import { canInterrupt, canSwitchSurface, type ChatView } from '../../logic/chat-stream';
import { addChatQuote, removeChatQuote, type ChatQuoteDraft } from '../../logic/chat-quotes';
import { needsHighCostConsent } from '../../logic/dispatch';
import { SESSION_STATE_VIEW } from '../../logic/readable';
import { resolvePermissionMode } from '../../logic/settings';
import type { StageSlot } from '../../logic/stage';
import type { RetirePhase } from '../../logic/role-retire';
import { isHighCostSelection } from '../../logic/wizard';
import { queueHoldReason, useStableHandlers } from '../../data/useStudio';
import { queueHoldNotice } from '../../logic/user-choice';
import { modelPillText } from '../../logic/model-pill';
import { formatMcpSkipReason } from '../../logic/mcp-org-intro';
import { Composer, type AppSlashCommandName, type ComposerMode } from './Composer';
import { ModelSwitcher } from './ModelSwitcher';
import { NativeChatView, usageText, type DevDiagnose } from './NativeChatView';
import { RoleFailoverBanner } from '../shell/RoleFailoverBanner';

const RawTerminal = lazy(() => import('./RawTerminal').then((m) => ({ default: m.RawTerminal })));

export interface SessionStageHandlers {
  readonly onSend: (key: string, text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onSteer?: (key: string, text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onCancelQueued?: (key: string, messageId: string) => void;
  readonly onReorderQueued?: (key: string, fromIndex: number, toIndex: number) => void;
  readonly onEditQueuedText?: (key: string, messageId: string, text: string, attachments?: readonly StagedAttachment[]) => boolean;
  readonly onSetEditingQueued?: (key: string, messageId: string | null) => void;
  readonly onStageImage?: (input: StageImageInput) => Promise<{ readonly ok: boolean; readonly path: string | null; readonly error: string | null }>;
  readonly onUndo?: (key: string, revertFiles: boolean, targetTurnId?: string) => Promise<UndoResult>;
  readonly onSendQueuedNow?: (key: string, messageId: string) => boolean;
  readonly onSendChoice?: (key: string, value: string) => boolean;
  /** allowHighCost: 시작 배너의 G-19 동의 체크를 사용자가 직접 켠 경우에만 true. */
  readonly onStart: (key: string, allowHighCost: boolean) => void;
  readonly onInterrupt: (key: string) => void;
  /** TASK-231: 중단을 접수해 턴이 끝나기를 기다리는 중이면 true(버튼에 `중단 중…` 표시, 중복 클릭 방지). */
  readonly interrupting?: boolean;
  /** chat:close — 턴 진행 중이 아닐 때 사용자 클릭으로만. */
  readonly onClose: (key: string) => void;
  readonly onNewChat: (key: string) => void;
  /** TASK-321(REQ-1 · DEC-319): 같은 세션 수동 문맥 압축(`chat:compact`). */
  readonly onCompactContext?: (key: string, instructions?: string) => void | Promise<boolean | void>;
  /** @deprecated DEC-495: 프로젝트 최상단 헤더로 통합되어 하위 호환용 선택 prop으로만 유지한다. */
  readonly onPermissionMode?: (key: string, mode: ChatPermissionMode) => void;
  readonly onSwitchSurface: (key: string, to: SessionSurface) => void;
  readonly onDecide: (key: string, approvalId: string, decision: ApprovalDecision) => void;
  readonly onLoadMore: (key: string) => void;
  readonly onLoadAllHistory?: (key: string) => void;
  readonly onModelSwitch: (key: string, to: ModelSelection) => Promise<boolean | null>;
  readonly onOpenMedia: (path: string) => void;
  readonly onOpenPreviewLink?: (key: string, path: string) => void;
}

interface Props extends SessionStageHandlers {
  readonly devModeEnabled?: boolean;
  readonly onDevDiagnose?: DevDiagnose;
  readonly onDevExceptionApplied?: () => Promise<void>;
  readonly projectId?: string;
  readonly projectName: string;
  readonly session: StudioSession;
  readonly view: ChatView;
  readonly surface: SessionSurface;
  readonly terminalId: string | null;
  readonly state: SessionState | undefined;
  readonly loadingMore: boolean;
  readonly queued?: readonly QueuedMessage[];
  readonly plans: PersonalPlansConfig;
  readonly ipc: AiStroIpcBridge | null;
  readonly theme: string;
  readonly selectedPreviewPath: string | null;
  readonly demo: boolean;
  readonly controls?: ReactNode;
  readonly roleFailover?: RoleFailoverStatePayload;
  readonly roleFailoverBusy?: boolean;
  readonly onTriggerRoleFailover?: (roleKey: string) => void;
  readonly onReturnOriginalRole?: (roleKey: string) => void;
  readonly retirementPhase?: RetirePhase;
  /** 이 프로젝트에 저장된 권한 모드(`ProjectSummary.permissionMode`). 세션이 아직 값을 알리지 않았을 때 표시값으로 쓴다. */
  readonly projectPermissionMode?: ChatPermissionMode | null;
  /** 전역 기본 권한 모드(`GlobalAppSettings.defaultPermissionMode`). */
  readonly defaultPermissionMode?: ChatPermissionMode | null;
  /** 전역 오피스 애니메이션 설정. 채팅 점 애니메이션에도 전달한다. */
  readonly animationsEnabled?: boolean;
  readonly autoListFormat?: boolean;
  readonly designLexiconEnabled?: boolean;
  readonly designLexiconPacks?: readonly DesignLexiconPackId[];
  /** 무대에서의 자리. 'hidden'이면 화면에서만 숨기고 터미널·보기 상태는 유지한다. 기본 'first'. */
  readonly slot?: StageSlot;
  readonly remoteApproval?: RemoteApprovalSettings;
  readonly deepResearchMode?: boolean;
  /** TASK-255(DEC-418): E-STOP 활성 · 이 세션/프로젝트에 열린 민감 게이트 — 예약 보류 안내에만 쓴다(값이 없으면 보류 사유로 보이지 않는다). */
  readonly estopActive?: boolean;
  readonly sensitiveGateOpen?: boolean;
  /** TASK-321(REQ-1 · DEC-481): 현재 세션의 CLI 동적 `/` 슬래시 명령어 목록. */
  readonly slashCommands?: readonly ProtocolSlashCommand[];
  /** TASK-321(REQ-1 · DEC-319): 세션 수동 문맥 압축(`chat:compact`) 지원 여부. */
  readonly compactSupported?: boolean;
  /** TASK-321(REQ-3 · DEC-478): 자리비움 모드 활성 여부(`full-access` 배지 자동 전환). */
  readonly awayActive?: boolean;
  /** TASK-321(REQ-3 · DEC-478): 사용자가 `'full-access'` 선택 시 2단계 위험 고지 모달 오픈 요청. */
  readonly onRequestFullAccess?: (key: string, label: string) => void;
  /** DEC-503(Q-325: 1안): 작업 중인 Body 세션에 강제전송(steer) 중간보고 요청. */
  readonly onRequestProgressReport?: () => void;
  /** TASK-360(DEC-505): 공급자별 동적 감지 모델 ID 목록(생략 시 정적 목록만 사용). */
  readonly dynamicModelsByCli?: Readonly<Partial<Record<CliId, readonly string[]>>>;
  /** TASK-484(DEC-558): DeepSeek 공식 vs Deploy.com 공급자 판별용 스냅샷 `rawPlanLabel`. */
  readonly deepseekRawPlanLabel?: string | null;
  /** TASK-396(DEC-519): 이 부서에 실제 연결된 MCP 및 건너뜀 사유 실시간 스냅샷. */
  readonly mcpRoleStatus?: McpRoleRuntimeStatus;
  /** TASK-396(DEC-523): 이 AI 세션에 Computer Use가 활성화되어 있는지 여부. */
  readonly computerUseEnabled?: boolean;
  /** TASK-396(DEC-523): 이 세션에 현재 1회 화면 제어 허가가 부여되어 있는지 여부. */
  readonly computerUseGranted?: boolean;
  /** @deprecated TASK-422: 사전 허가 버튼은 전 화면 중앙 팝업(`ComputerUseGrantModal`)으로 이동. 하위 호환용 선택 prop. */
  readonly onGrantComputerUse?: () => void;
  /** TASK-396(DEC-523): 세션 헤더 허가 회수(`[✓ 화면 제어 허가됨 · 회수]`) 클릭 콜백. */
  readonly onRevokeComputerUse?: () => void;
}

/** TASK-321(REQ-3 · DEC-478): 프로젝트/세션 권한 전용 `'full-access'` 항목(전역 기본값에는 노출하지 않는다). */
export const SESSION_FULL_ACCESS_OPTION = {
  id: 'full-access' as const,
  label: '전체 권한 (위험)',
  hint: '모든 명령·파일·Git 작업을 확인 없이 자동 실행합니다. E-STOP과 자리비움 보호만 유지됩니다.',
};

/** 권한 표시값 해석(`'full-access'` 포함 — `settings.ts` 전역 4종 목록과 충돌 없이 동작). */
export function resolveSessionPermissionMode(
  sessionMode: ChatPermissionMode | null | undefined,
  projectMode: ChatPermissionMode | null | undefined,
  globalMode: ChatPermissionMode | null | undefined,
) {
  if (sessionMode === 'full-access') return { mode: 'full-access' as const, source: 'session' as const };
  if (sessionMode == null && projectMode === 'full-access') return { mode: 'full-access' as const, source: 'project' as const };
  return resolvePermissionMode(sessionMode, projectMode, globalMode);
}

const NO_QUOTES: readonly ChatQuoteDraft[] = [];
const SLOT_CLASS: Readonly<Record<StageSlot, string>> = { first: ' slot-1', second: ' slot-2', hidden: ' hidden' };

/* TASK-248(DEC-412): 상단 `[■ 중단]` 우측 세션 종료/시작 토글의 순수 판단·타이머 상수(테스트용). */
export const SESSION_END_CONFIRM_MS = 4_000;
export const SESSION_CLOSE_PENDING_MS = 3_000;
export const SESSION_END_TITLE = '이 부서의 AI 세션을 종료합니다 (대화 기록은 유지)';
export const SESSION_END_CONFIRM_TITLE = '작업 중입니다. 한 번 더 누르면 세션을 즉시 종료합니다';
export const SESSION_START_CONSENT_TITLE = '아래 고급 모델 동의 체크 후 시작할 수 있습니다';

/** 버튼 클릭이 지금 처리해야 할 동작. `close`=유휴 즉시 종료, `arm`=작업 중 확인 대기, `confirm`=확인 후 종료, `start`=세션 시작. */
export type SessionPowerAction = 'close' | 'arm' | 'confirm' | 'start' | 'none';

export function decideSessionPowerClick(input: {
  readonly started: boolean;
  /** interruptible || STARTING || BUSY || AWAITING_USER_TUI */
  readonly busyLike: boolean;
  readonly endConfirm: boolean;
  /** 종료 요청 후 `종료 중…` 대기 상태. */
  readonly closing: boolean;
  /** 공통 비활성 조건(해체 잠금·터미널·시작 불가·IPC 없음·종료 중). */
  readonly blocked: boolean;
  readonly startBlocked: boolean;
}): SessionPowerAction {
  if (input.blocked) return 'none';
  if (!input.started) return input.startBlocked ? 'none' : 'start';
  if (input.closing) return 'none';
  if (!input.busyLike) return 'close';
  return input.endConfirm ? 'confirm' : 'arm';
}

/**
 * TASK-731(GM05): 숨긴 대화 무대는 스트리밍 중에도 다시 그리지 않는다. 다시 보이면 slot이 달라져 최신 값으로 그린다.
 * - 터미널 면은 건너뛰지 않는다. 대화 면이라도 터미널 연결(terminalId·ipc·theme)이나 세션이 바뀌면 다시 그린다.
 * - 메모리 정리로 기록이 비면 다시 그려 이전 기록 참조를 놓는다.
 */
export function sessionStagePropsEqual(prev: Props, next: Props): boolean {
  if (
    prev.slot === 'hidden' && next.slot === 'hidden'
    && prev.surface === 'chat' && next.surface === 'chat'
    && prev.session.key === next.session.key && prev.session.sessionId === next.session.sessionId
    && prev.terminalId === next.terminalId && prev.ipc === next.ipc && prev.theme === next.theme
    && (next.view.items.length > 0 || prev.view.items.length === 0)
  ) return true;
  const keys = Object.keys(next) as (keyof Props)[];
  return keys.length === Object.keys(prev).length && keys.every((key) => Object.is(prev[key], next[key]));
}

const MemoSessionStage = memo(function SessionStageView(props: Props) {
  const { projectName, session, view, surface, terminalId, state, loadingMore, queued = [], plans, ipc, theme, demo, controls, slot = 'first' } = props;
  const { role, sessionId, key } = session;
  const retirementLocked = props.retirementPhase !== undefined && !['done', 'rejected', 'cancelled'].includes(props.retirementPhase);
  const activeCli = props.roleFailover?.hotSwapped ? (props.roleFailover.actingCli ?? role.cli) : role.cli;
  const aiName = CLI_LABEL[activeCli];
  const model = props.roleFailover?.hotSwapped ? (view.model ?? props.roleFailover.actingModel?.model ?? role.model) : (view.model ?? role.model);
  const effort = props.roleFailover?.hotSwapped ? (view.effort ?? props.roleFailover.actingModel?.effort ?? role.effort) : (view.effort ?? role.effort);
  const highCost = isHighCostSelection(activeCli, model, effort ?? '');
  const acting = props.roleFailover?.hotSwapped === true;
  const stateView = state ? SESSION_STATE_VIEW[state] : null;
  const started = sessionId !== null && !view.exited;
  const exited = sessionId !== null && (view.exited || view.state === 'EXITED');
  const switchable = canSwitchSurface(view);
  const interruptible = started && canInterrupt(view);
  const interrupting = props.interrupting === true;
  const onTerminal = surface === 'terminal';
  // 조직도 모델이 G-19 조합이면 시작 전에 사용자의 동의 체크를 받는다(렌더러가 스스로 동의하지 않음).
  const startNeedsConsent = needsHighCostConsent(role.cli, role.model, role.effort);
  const [startConsent, setStartConsent] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const [modelPillHovered, setModelPillHovered] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState<{ readonly nonce: number; readonly text: string } | null>(null);
  const acknowledgeRestoredDraft = useCallback(() => setRestoredDraft(null), []);
  const [quotesByKey, setQuotesByKey] = useState<Readonly<Record<string, readonly ChatQuoteDraft[]>>>({});
  const quotes = quotesByKey[key] ?? NO_QUOTES;
  const addQuote = (draft: Omit<ChatQuoteDraft, 'id' | 'comment'>) => {
    setQuotesByKey((prev) => {
      const current = prev[key] ?? [];
      const result = addChatQuote(current, draft);
      if (!result.added) return prev;
      return { ...prev, [key]: result.list };
    });
  };
  const removeQuote = (id: string) => {
    setQuotesByKey((prev) => {
      const current = prev[key] ?? [];
      const next = removeChatQuote(current, id);
      if (next === current) return prev;
      return { ...prev, [key]: next };
    });
  };
  const updateQuoteComment = (id: string, comment: string) => {
    setQuotesByKey((prev) => {
      const current = prev[key] ?? [];
      return { ...prev, [key]: current.map((quote) => quote.id === id ? { ...quote, comment } : quote) };
    });
  };
  const clearQuotes = () => {
    setQuotesByKey((prev) => {
      if ((prev[key]?.length ?? 0) === 0) return prev;
      return { ...prev, [key]: [] };
    });
  };
  const startBlocked = retirementLocked || ipc === null || (startNeedsConsent && !startConsent);
  const start = () => {
    props.onStart(key, startNeedsConsent && startConsent);
    setStartConsent(false);
  };
  // TASK-248(DEC-412): 세션 종료/시작 토글 상태 — 작업 중 2단계 확인(4초 자동 복귀·blur 복귀), 종료 요청 후 3초 `종료 중…` 대기.
  const [endConfirm, setEndConfirm] = useState(false);
  const [closing, setClosing] = useState(false);
  const endConfirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearEndConfirmTimer = () => {
    if (endConfirmTimer.current !== null) {
      clearTimeout(endConfirmTimer.current);
      endConfirmTimer.current = null;
    }
  };
  const clearClosingTimer = () => {
    if (closingTimer.current !== null) {
      clearTimeout(closingTimer.current);
      closingTimer.current = null;
    }
  };
  const disarmEndConfirm = () => {
    clearEndConfirmTimer();
    setEndConfirm(false);
  };
  useEffect(() => () => {
    if (endConfirmTimer.current !== null) clearTimeout(endConfirmTimer.current);
    if (closingTimer.current !== null) clearTimeout(closingTimer.current);
  }, []);
  // 미시작/종료로 바뀌면 `종료 중…`·확인 상태를 해제한다.
  useEffect(() => {
    if (!started) {
      clearClosingTimer();
      setClosing(false);
      disarmEndConfirm();
    }
  }, [started]);
  const busyLike = interruptible || view.state === 'STARTING' || view.state === 'BUSY' || view.state === 'AWAITING_USER_TUI';
  const powerBlocked = retirementLocked || onTerminal || (!started && startBlocked) || (started && (ipc === null || closing));
  const onSessionPowerClick = () => {
    const action = decideSessionPowerClick({ started, busyLike, endConfirm, closing, blocked: powerBlocked, startBlocked });
    if (action === 'none') return;
    if (action === 'start') {
      start();
      return;
    }
    if (action === 'close' || action === 'confirm') {
      disarmEndConfirm();
      clearClosingTimer();
      setClosing(true);
      closingTimer.current = setTimeout(() => {
        closingTimer.current = null;
        setClosing(false);
      }, SESSION_CLOSE_PENDING_MS);
      props.onClose(key);
      return;
    }
    if (action === 'arm') {
      clearEndConfirmTimer();
      setEndConfirm(true);
      endConfirmTimer.current = setTimeout(() => {
        endConfirmTimer.current = null;
        setEndConfirm(false);
      }, SESSION_END_CONFIRM_MS);
    }
  };
  const powerTitle = !started
    ? (startNeedsConsent && !startConsent ? SESSION_START_CONSENT_TITLE : undefined)
    : endConfirm ? SESSION_END_CONFIRM_TITLE : SESSION_END_TITLE;
  const consentBox = startNeedsConsent && (
    <label className="row small">
      <input type="checkbox" checked={startConsent} onChange={(e) => setStartConsent(e.target.checked)} />
      <span>토큰 소모가 큰 고급 모델 조합({role.model} + {role.effort}) 실행에 동의합니다.</span>
    </label>
  );

  // P0-0: 미시작/BUSY/승인대기 상태에서도 입력을 허용한다(미시작 시 자동 시작, BUSY 시 예약 전송).
  const composerMode: ComposerMode = exited
    ? 'exited'
    : !started
      ? 'not-started'
      : view.state === 'AWAITING_USER_TUI'
        ? 'awaiting-approval'
        : view.state === 'BUSY' || view.state === 'STARTING'
          ? 'busy'
          : 'idle';

  const send = (text: string, attachments?: readonly StagedAttachment[]): boolean => {
    if (exited) return false;
    return props.onSend(key, text, attachments);
  };

  const steer = (text: string, attachments?: readonly StagedAttachment[]): boolean => {
    if (exited || !props.onSteer) return false;
    return props.onSteer(key, text, attachments);
  };

  const runSlashCommand = (name: AppSlashCommandName, args: string): boolean => {
    if (name === 'new') {
      props.onNewChat(key);
      return true;
    }
    if (name === 'stop') {
      if (interruptible && !interrupting) props.onInterrupt(key);
      return true;
    }
    if (name === 'compact') {
      if (!props.onCompactContext) return false;
      void props.onCompactContext(key, args !== '' ? args : undefined);
      return true;
    }
    return false;
  };

  const runUndo = async (revertFiles: boolean, targetTurnId?: string): Promise<UndoResult> => {
    if (!props.onUndo || undoBusy) return { ok: false, restoredText: null, revertedFiles: [], error: '되돌리기를 사용할 수 없습니다.' };
    setUndoBusy(true);
    try {
      const res = await props.onUndo(key, revertFiles, targetTurnId);
      if (res.ok && res.restoredText !== null) {
        setRestoredDraft((prev) => ({ nonce: (prev?.nonce ?? 0) + 1, text: res.restoredText! }));
      }
      return res;
    } finally {
      setUndoBusy(false);
    }
  };

  // 스트리밍 중 이미 끝난 말풍선(`ChatItemCard` memo)이 다시 그려지지 않게 대화 콜백을 고정한다.
  const chatHandlers = useStableHandlers({
    onDecide: (approvalId: string, decision: ApprovalDecision) => props.onDecide(key, approvalId, decision),
    onOpenPreviewLink: (path: string) => props.onOpenPreviewLink?.(key, path),
    onSendFeedback: role.rank === 'Head' ? (text: string, attachments?: readonly StagedAttachment[]) => send(text, attachments) : undefined,
    onUndoTurn: retirementLocked ? undefined : (turnId: string, revertFiles: boolean) => runUndo(revertFiles, turnId),
    onSendChoice: (value: string) => { props.onSendChoice?.(key, value); },
    onAddQuote: exited || retirementLocked ? undefined : addQuote,
    onRequestModel: (to: ModelSelection) => props.onModelSwitch(key, to),
  });
  const dynamicModels = props.dynamicModelsByCli?.[activeCli];
  const composerFooterLeft = useMemo(() => (
    <>
      <span className="muted">{role.rank} 모델</span>
      <ModelSwitcher cli={activeCli} model={model} effort={effort} plans={plans} disabled={!started} dynamicModels={dynamicModels} deepseekRawPlanLabel={activeCli === 'deepseek' ? props.deepseekRawPlanLabel : undefined} onRequest={chatHandlers.onRequestModel} />
    </>
  ), [role.rank, activeCli, model, effort, plans, started, dynamicModels, props.deepseekRawPlanLabel, chatHandlers.onRequestModel]);

  return (
    <section className={`session${SLOT_CLASS[slot]}`} aria-label={`${session.title} 세션`}>
      <div className="stage-topbar">
        <div className="stage-id">
          <span className="ai-glyph" aria-hidden>
            {CLI_GLYPH[activeCli]}
          </span>
          <span className="stage-title">{session.title}</span>
          <span className="stage-sub">
            [ {projectName} : {aiName} / {role.rank} ]
          </span>
          <span
            className={`model-pill-wrap${highCost ? ' warn' : ''}`}
            tabIndex={0}
            onMouseEnter={() => setModelPillHovered(true)}
            onMouseLeave={() => setModelPillHovered(false)}
            onFocus={() => setModelPillHovered(true)}
            onBlur={() => setModelPillHovered(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setModelPillHovered(false);
            }}
          >
            <span
              className={`model-pill${highCost ? ' warn' : ''}`}
              aria-label={modelPillText({ fromSession: Boolean(view.model), model, effort, highCost })}
            >
              ● {view.model ? '적용' : '기본'} · {model}
              {effort ? ` + ${effort}` : ''}
            </span>
            {modelPillHovered && (
              <span className="model-pill-popup" role="tooltip">
                <span>{view.model ? '세션이 알린 모델' : '조직도 기본 모델'}</span>
                <strong>● {view.model ? '적용' : '기본'} · {model}{effort ? ` + ${effort}` : ''}</strong>
                {highCost && <span className="model-pill-warning">고비용 모델 경고</span>}
              </span>
            )}
          </span>
          {acting && <span className="pill tone-accent acting-session-chip" aria-label={`권한대행 중, ${aiName}`}>대행 · {aiName}</span>}
          {stateView && <span className={`pill tone-${stateView.tone}`}>{stateView.label}</span>}
          {view.usage && <span className="usage-badge">{usageText(view.usage)}</span>}
          {props.mcpRoleStatus && (props.mcpRoleStatus.active.length > 0 || props.mcpRoleStatus.skipped.length > 0) && (
            <span className="v18-mcp-role-badges" aria-label="부서 MCP 연결 상태">
              {props.mcpRoleStatus.active.map((serverId) => (
                <span key={`on-${serverId}`} className="v18-mcp-role-badge v18-mcp-role-badge--active">
                  MCP: {serverId}
                </span>
              ))}
              {props.mcpRoleStatus.skipped.map((entry) => (
                <span
                  key={`skip-${entry.serverId}`}
                  className="v18-mcp-role-badge v18-mcp-role-badge--skipped"
                  title={`${entry.serverId} — ${formatMcpSkipReason(entry.reason, entry.envKeys)}`}
                >
                  {entry.serverId}: {formatMcpSkipReason(entry.reason, entry.envKeys)}
                </span>
              ))}
            </span>
          )}
        </div>
        <div className="chat-controls">
          {props.computerUseEnabled && props.computerUseGranted && !onTerminal && (
            <button
              type="button"
              className="btn btn-sm v18-cu-pregrant-btn is-granted"
              aria-label="화면 제어 허가 회수"
              disabled={retirementLocked || !props.onRevokeComputerUse}
              onClick={props.onRevokeComputerUse}
            >
              ✓ 화면 제어 허가됨 · 회수
            </button>
          )}
          <div className="seg" role="group" aria-label="실행 면 전환">
            <button
              type="button"
              className={onTerminal ? '' : 'active'}
              aria-pressed={!onTerminal}
              disabled={retirementLocked || !onTerminal || !switchable}
              title={switchable ? undefined : '턴 진행·승인 대기 중에는 전환할 수 없습니다'}
              onClick={() => props.onSwitchSurface(key, 'chat')}
            >
              대화
            </button>
            <button
              type="button"
              className={onTerminal ? 'active' : ''}
              aria-pressed={onTerminal}
              disabled={retirementLocked || onTerminal || !switchable || (!demo && sessionId === null)}
              title={switchable ? '비상 터미널(PTY 안전망)' : '턴 진행·승인 대기 중에는 전환할 수 없습니다'}
              onClick={() => props.onSwitchSurface(key, 'terminal')}
            >
              터미널
            </button>
          </div>
          {retirementLocked && (
            <div className="retire-session-status" role="status">
              {props.retirementPhase === 'reporting' ? '📝 해체 보고서 작성 중 — 입력과 추가 전송이 잠겼습니다.' :
                props.retirementPhase === 'removing' ? '🗑 Head 승인에 따라 부서를 해체하고 있습니다.' :
                  props.retirementPhase === 'failed' ? '⚠ 부서 삭제에 실패했습니다. 통합 컨펌함에서 다시 시도할 수 있습니다.' :
                    props.retirementPhase === 'fallback-pending' ? '⚠ 자동 요약을 확인한 뒤 진행 여부를 선택해 주세요.' :
                      '⏳ Head 컨펌 대기 중 — 입력과 추가 전송이 잠겼습니다.'}
            </div>
          )}
          {role.rank === 'Body' && interruptible && !retirementLocked && !onTerminal && props.onRequestProgressReport && (
            <button
              type="button"
              className="btn btn-sm btn-progress-checkin"
              aria-label="중간보고 요청"
              title="현재 작업을 잠시 멈추지 않고 강제전송으로 진행 상황 중간보고를 요청합니다"
              onClick={props.onRequestProgressReport}
            >
              중간보고
            </button>
          )}
          <button type="button" className="btn btn-sm btn-danger" disabled={retirementLocked || onTerminal || !interruptible || interrupting} onClick={() => props.onInterrupt(key)} aria-busy={interrupting}>
            {interrupting ? '■ 중단 중…' : '■ 응답 중단'}
          </button>
          {/* TASK-248(DEC-412): [■ 중단] 바로 오른쪽 세션 종료 ↔ ▶ 세션 시작 토글. 기존 base.css 버튼 클래스만 재사용한다. */}
          <button
            type="button"
            className={!started ? 'btn btn-sm btn-accent' : endConfirm ? 'btn btn-sm btn-danger on' : 'btn btn-sm'}
            disabled={powerBlocked}
            title={powerTitle}
            aria-busy={started && closing ? true : undefined}
            onBlur={endConfirm ? disarmEndConfirm : undefined}
            onClick={onSessionPowerClick}
          >
            {!started ? '▶ 세션 시작' : closing ? '종료 중…' : endConfirm ? '정말 종료?' : '세션 종료'}
          </button>
          {controls}
        </div>
      </div>

      {/* TASK-239(DEC-381): Head·Body 모두 같은 RoleFailoverBanner(역할 슬롯 상태 하나)를 쓴다. */}
      {props.roleFailover && (
        <RoleFailoverBanner
          state={props.roleFailover}
          busy={props.roleFailoverBusy ?? false}
          onTakeover={() => props.onTriggerRoleFailover?.(key)}
          onReturn={() => props.onReturnOriginalRole?.(key)}
        />
      )}
      {props.roleFailover?.hotSwapped && (
        <div className="failover-chat-divider" role="separator">
          대행 중 · {CLI_LABEL[activeCli]}가 같은 {role.rank} 채널에서 이어서 응답합니다.
        </div>
      )}
      {exited && !onTerminal && (
        <div className="retry-banner" role="alert">
          <span>
            <strong>세션이 종료되었습니다.</strong> 기록은 그대로 남아 있습니다. 이어서 작업하려면 다시 시작하세요.
          </span>
          {consentBox}
          <button type="button" className="btn btn-accent btn-sm" disabled={startBlocked} onClick={start}>
            세션 다시 시작
          </button>
        </div>
      )}
      {sessionId === null && !onTerminal && startNeedsConsent && (
        <div className="alert alert-info" role="status" data-testid="session-high-cost-start-notice">
          <span className="alert-badge">안내</span>
          <div className="row-between">
            <div className="stack stack-tight">
              <span>고급 모델 조합을 사용하려면 사전 동의가 필요합니다.</span>
              {consentBox}
            </div>
            <button type="button" className="btn btn-accent btn-sm" disabled={startBlocked} onClick={start}>
              세션 시작 ({aiName} · {role.model} + {role.effort})
            </button>
          </div>
        </div>
      )}

      {!onTerminal && (
        <NativeChatView
          view={view}
          sessionKey={key}
          aiName={`${role.dept} · ${aiName}`}
          roleDept={role.dept}
          roleRank={role.rank}
          roleScope={role.scope}
          onQuickPrompt={(prompt) => { send(prompt); }}
          remoteApproval={props.remoteApproval}
          deepResearchMode={props.deepResearchMode}
          loadingMore={loadingMore}
          projectId={props.projectId}
          onLoadMore={() => props.onLoadMore(key)}
          onLoadAllHistory={props.onLoadAllHistory ? () => props.onLoadAllHistory?.(key) : undefined}
          onDecide={chatHandlers.onDecide}
          onRetry={(t) => send(t)}
          onOpenMedia={props.onOpenMedia}
          onOpenPreviewLink={chatHandlers.onOpenPreviewLink}
          selectedPreviewPath={props.selectedPreviewPath}
          onSendFeedback={chatHandlers.onSendFeedback}
          onStageFeedbackImage={role.rank === 'Head' ? props.onStageImage : undefined}
          onUndoTurn={chatHandlers.onUndoTurn}
          onSendChoice={chatHandlers.onSendChoice}
          choicesDisabled={retirementLocked}
          animationsEnabled={props.animationsEnabled}
          manualCompactionAvailable={props.compactSupported === true}
          onCompactContext={props.onCompactContext ? () => void props.onCompactContext!(key) : undefined}
          onAddQuote={chatHandlers.onAddQuote}
          onOpenTerminal={switchable && (demo || sessionId !== null) ? () => props.onSwitchSurface(key, 'terminal') : undefined}
          visible={slot !== 'hidden'}
          isHead={role.rank === 'Head'}
          devModeEnabled={props.devModeEnabled}
          onDevDiagnose={props.onDevDiagnose}
          onDevExceptionApplied={props.onDevExceptionApplied}
        />
      )}
      {/* 비상 터미널은 전환된 동안만 연결한다. 숨겨진 자리에서는 "안 보임"으로 알려 다시 나타날 때 크기·초점을 새로 잡는다. */}
      {(onTerminal || terminalId !== null) && (
        <Suspense fallback={<div className="lazy-loading small muted">터미널 불러오는 중…</div>}>
          <RawTerminal
            sessionId={terminalId}
            ipc={ipc}
            visible={onTerminal && slot !== 'hidden'}
            theme={theme}
            demoText={demo ? demoRaw(`${projectName} : ${aiName} / ${role.rank}`) : undefined}
          />
        </Suspense>
      )}

      {!onTerminal && (
        <Composer
          target={session.title}
          editingScope={key}
          draftKey={JSON.stringify([props.projectId ?? null, key])}
          autoListFormat={props.autoListFormat}
          designLexiconEnabled={props.designLexiconEnabled}
          designLexiconPacks={props.designLexiconPacks}
          reducedMotion={props.animationsEnabled === false}
          disabled={exited || retirementLocked}
          mode={composerMode}
          queued={queued}
          queueHoldNotice={queueHoldNotice(view, queued) ?? (queued.length === 0 ? null : queueHoldReason({
            state: view.state ?? state,
            openApprovals: view.openApprovals.length,
            estop: props.estopActive === true,
            retiring: retirementLocked,
            takeoverPending: props.roleFailover?.status === 'takeover-pending',
            sensitiveGateOpen: props.sensitiveGateOpen === true,
          }))}
          restoredDraft={restoredDraft}
          onDraftRestored={acknowledgeRestoredDraft}
          onSend={send}
          onSteer={props.onSteer ? steer : undefined}
          onCancelQueued={props.onCancelQueued ? (id) => props.onCancelQueued!(key, id) : undefined}
          onReorderQueued={props.onReorderQueued ? (fromIndex, toIndex) => props.onReorderQueued!(key, fromIndex, toIndex) : undefined}
          onEditQueuedText={props.onEditQueuedText ? (id, text, attachments) => props.onEditQueuedText!(key, id, text, attachments) : undefined}
          onSetEditingQueued={props.onSetEditingQueued ? (id) => props.onSetEditingQueued!(key, id) : undefined}
          onSendQueuedNow={props.onSendQueuedNow ? (id) => props.onSendQueuedNow!(key, id) : undefined}
          onStageImage={props.onStageImage}
          slashCommands={props.slashCommands}
          compactAvailable={props.compactSupported === true}
          onRunSlashCommand={runSlashCommand}
          quotes={quotes}
          onRemoveQuote={removeQuote}
          onUpdateQuoteComment={updateQuoteComment}
          onClearQuotes={clearQuotes}
          footerLeft={composerFooterLeft}
        />
      )}
    </section>
  );
}, sessionStagePropsEqual);

export function SessionStage(props: Props) {
  return <MemoSessionStage {...useStableHandlers(props)} />;
}
