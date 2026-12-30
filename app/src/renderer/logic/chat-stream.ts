/**
 * 네이티브 대화 화면 상태(순수 함수). C-07 `ChatTranscriptItem`(저장된 완성 항목)과
 * `NormalizedChatEvent`(실시간 묶음)를 하나의 화면 항목 목록으로 접는다.
 *
 * 규칙
 * - 이미 반영한 seq 이하의 이벤트는 무시한다(재전송·중복 묶음 방지).
 * - `tool.started.input`이 전체 입력이다. `tool.delta(stream:'input')`은 진행 글자 수만 늘리고 input에 이어 붙이지 않는다.
 * - 승인 결정은 이 모듈이 만들지 않는다. 화면이 사용자 클릭에서만 `chat:approval-decide`를 보낸다(G-03).
 */

import type { SessionState } from '../../../contracts/hub-events';
import {
  nextSessionState,
  type ApprovalDecision,
  type ApprovalKind,
  type ApprovalOrigin,
  type ChatPermissionMode,
  type ChatPathAttachment,
  type ChatTranscriptItem,
  type ContextCompactedEvent,
  type FileChangeSummary,
  type NormalizedChatEvent,
  type ProtocolSlashCommand,
  type ToolKind,
  type ToolStatus,
  type TurnErrorCode,
  type TurnOrigin,
  type TurnStopReason,
  type TurnUsage,
} from '../../../contracts/protocol-engine';

/** 화면에 남겨 두는 항목 수 상한. 넘으면 오래된 것부터 버리고 [이전 대화 더 보기]로 다시 읽는다. */
export const MAX_VIEW_ITEMS = 1000;

/** TASK-194(DEC-271): 장기 세션 컨텍스트 경고 임계치(%). 이 이상이면 상단 경보 배너를 보여 준다. */
export const CONTEXT_WARN_THRESHOLD_PCT = 75;
/** TASK-194-R1(DEC-275): 긴 대화는 최근 N턴만 먼저 그리고 [이전 대화 더 보기]로 N턴씩 펼친다(구 TASK-194는 항목 수 기준이었다). */
export const CHAT_WINDOW_PAGE_SIZE = 40;

/** TASK-194(DEC-271): 컨텍스트 사용량이 75% 이상이고 사용자가 닫지 않았으면 경보 배너를 띄운다. */
export function shouldWarnContextUsage(usedPct: number | null | undefined, dismissed: boolean): boolean {
  if (dismissed) return false;
  if (typeof usedPct !== 'number' || !Number.isFinite(usedPct)) return false;
  return usedPct >= CONTEXT_WARN_THRESHOLD_PCT;
}

/** TASK-194(DEC-271): 끝에서 visibleCount개만 기본 렌더링하고, 숨겨진 앞부분 건수를 함께 돌려준다. (TASK-194-R1: 화면은 턴 단위 sliceRecentTurnItems를 쓴다) */
export function sliceRecentTurns<T>(
  items: readonly T[],
  visibleCount: number,
): { readonly visible: readonly T[]; readonly hiddenCount: number } {
  const keep = Number.isNaN(visibleCount) ? 0 : Math.max(0, Math.floor(visibleCount));
  if (items.length <= keep) return { visible: items, hiddenCount: 0 };
  return { visible: items.slice(items.length - keep), hiddenCount: items.length - keep };
}

/** TASK-194-R1(DEC-275 · REQ-1): 턴 단위 경량 렌더 결과. */
export interface ChatTurnWindow {
  /** 화면에 그릴 항목(최근 visibleTurns개 턴의 모든 항목 — 사용자 메시지·응답·도구·승인 유지). */
  readonly visible: readonly ChatViewItem[];
  /** 앞쪽에서 접힌 턴 수. */
  readonly hiddenTurnCount: number;
  /** 앞쪽에서 접힌 항목 수. */
  readonly hiddenItemCount: number;
  /** 전체 턴 수. */
  readonly totalTurnCount: number;
}

/**
 * TASK-194-R1(DEC-275): 화면 항목을 실제 대화 턴 단위로 묶는다.
 * - 같은 `turnId`의 사용자 메시지·생각·도구·승인·응답·턴 종료를 한 턴으로 유지한다(항목 수 기준으로 자르지 않는다).
 * - `turnId`가 없는 알림(`notice`)은 직전 턴에 붙이고, 맨 앞에 있으면 자기 묶음을 만든다.
 * - 입력 배열은 바꾸지 않는다.
 */
export function groupChatItemsByTurn(items: readonly ChatViewItem[]): readonly (readonly ChatViewItem[])[] {
  const groups: ChatViewItem[][] = [];
  let currentTurnId: string | null = null;
  for (const item of items) {
    const turnId = 'turnId' in item ? item.turnId : null;
    if (turnId === null) {
      if (groups.length === 0) groups.push([item]);
      else groups[groups.length - 1]!.push(item);
      continue;
    }
    if (groups.length === 0 || turnId !== currentTurnId) {
      groups.push([item]);
      currentTurnId = turnId;
    } else {
      groups[groups.length - 1]!.push(item);
    }
  }
  return groups;
}

/**
 * TASK-194-R1(DEC-275): 끝에서 visibleTurns개 턴만 남기고 앞쪽 턴을 접는다.
 * 한 턴의 모든 항목(메시지·응답·도구·승인)은 함께 남거나 함께 접힌다.
 */
export function sliceRecentTurnItems(items: readonly ChatViewItem[], visibleTurns: number): ChatTurnWindow {
  const groups = groupChatItemsByTurn(items);
  const totalTurnCount = groups.length;
  const keep = Number.isNaN(visibleTurns) ? 0 : Math.max(0, Math.floor(visibleTurns));
  if (totalTurnCount <= keep) {
    return { visible: items, hiddenTurnCount: 0, hiddenItemCount: 0, totalTurnCount };
  }
  const hiddenTurnCount = totalTurnCount - keep;
  let hiddenItemCount = 0;
  for (let i = 0; i < hiddenTurnCount; i += 1) hiddenItemCount += groups[i]!.length;
  return {
    visible: keep === 0 ? [] : items.slice(hiddenItemCount),
    hiddenTurnCount,
    hiddenItemCount,
    totalTurnCount,
  };
}

export type LiveToolStatus = ToolStatus | 'interrupted' | 'running';

export function formatThinkingElapsed(startedAt: string, now: number): string {
  const startedAtMs = Date.parse(startedAt);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(now) || now < startedAtMs) return '생각 중…';

  const elapsedSeconds = Math.floor((now - startedAtMs) / 1000);
  if (elapsedSeconds < 60) return `${elapsedSeconds}초 동안 생각 중`;
  return `${Math.floor(elapsedSeconds / 60)}분 ${elapsedSeconds % 60}초 동안 생각 중`;
}

export function startThinkingTicker(onTick: () => void): () => void {
  const timer = setInterval(onTick, 1000);
  return () => clearInterval(timer);
}

export type ChatViewItem =
  | {
      readonly kind: 'user';
      readonly id: string;
      readonly at: string;
      readonly turnId: string;
      readonly text: string;
      readonly origin: TurnOrigin;
      readonly attachments?: readonly { readonly kind: 'image'; readonly path: string }[];
      readonly pathAttachments?: readonly ChatPathAttachment[];
    }
  | { readonly kind: 'assistant'; readonly id: string; readonly at: string; readonly turnId: string; readonly markdown: string; readonly streaming: boolean }
  | {
      readonly kind: 'thinking';
      readonly id: string;
      readonly at: string;
      readonly turnId: string;
      readonly text: string;
      readonly summarized: boolean;
      readonly streaming: boolean;
      readonly estimatedTokens: number | null;
    }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly at: string;
      readonly turnId: string;
      readonly toolCallId: string;
      readonly toolKind: ToolKind;
      readonly name: string;
      readonly title: string;
      /** `tool.started.input` 원문(전체 입력). delta로 바뀌지 않는다. */
      readonly input: string;
      /** `tool.delta(input)`으로 받은 글자 수(진행 표시 전용). */
      readonly inputDeltaChars: number;
      readonly output: string;
      readonly status: LiveToolStatus;
      readonly exitCode: number | null;
      readonly changes: readonly FileChangeSummary[];
      readonly parentToolCallId: string | null;
      readonly subagentLabel: string | null;
    }
  | { readonly kind: 'media'; readonly id: string; readonly at: string; readonly turnId: string; readonly path: string; readonly mime: string | null }
  | {
      readonly kind: 'approval';
      readonly id: string;
      readonly at: string;
      readonly turnId: string;
      readonly approvalId: string;
      readonly approvalKind: ApprovalKind | null;
      readonly title: string;
      readonly detail: string;
      readonly toolName: string | null;
      readonly changes: readonly FileChangeSummary[];
      readonly allowed: readonly ApprovalDecision[];
      readonly gateRules: readonly string[];
      /** null이면 아직 열려 있음(사용자 결정 대기). */
      readonly outcome: ApprovalDecision | 'expired' | null;
      readonly decidedBy?: ApprovalOrigin;
    }
  | { readonly kind: 'turn-end'; readonly id: string; readonly at: string; readonly turnId: string; readonly stopReason: TurnStopReason; readonly usage: TurnUsage | null }
  | {
      readonly kind: 'notice';
      readonly id: string;
      readonly at: string;
      readonly level: 'info' | 'warning' | 'error';
      readonly text: string;
      /** 턴 오류(`turn.error`)에서 온 알림이면 그 오류 코드(예: `auth`). 예약 송신 중단 판단·같은 오류 병합에 쓴다. */
      readonly code?: TurnErrorCode;
      /** 15초 안에 같은 오류가 반복되어 한 카드로 합쳐진 횟수(2 이상일 때만 `×N` 배지). TASK-152. */
      readonly repeatCount?: number;
    };

export type ToolViewItem = Extract<ChatViewItem, { kind: 'tool' }>;
export type ApprovalViewItem = Extract<ChatViewItem, { kind: 'approval' }>;

/** TASK-227: 같은 프로젝트의 다른 Head 뷰(권한대행 슬롯 ↔ 원래 Head 슬롯)에서 사용자가 보낸 질문 번호(`Q-n`) 답. */
export interface PeerReply {
  readonly tag: string;
  readonly at: string;
}

export interface ChatView {
  /** TASK-227: 다른 Head 뷰에 도착한 질문 번호 답(파생 값 — 저장·전송하지 않는다). 있으면 같은 번호 카드를 답변됨으로 본다. */
  readonly peerReplies?: readonly PeerReply[];
  /**
   * TASK-302: [이전 대화 더 보기]/[처음까지 모두 불러오기]로 과거를 펼친 뒤에는
   * 라이브 이벤트가 `MAX_VIEW_ITEMS`로 앞부분을 다시 자르지 않는다. 미지정은 false.
   */
  readonly historyExpanded?: boolean;
  /** TASK-321(DEC-481): `commands.updated` 이벤트로 수신한 세션 동적 `/` 슬래시 명령어 목록. */
  readonly availableCommands?: readonly ProtocolSlashCommand[];
  readonly items: readonly ChatViewItem[];
  readonly hasMore: boolean;
  readonly lastSeq: number;
  /** null이면 실행 중인 대화 세션이 없음(기록만 복원). */
  readonly state: SessionState | null;
  readonly openApprovals: readonly string[];
  readonly usage: TurnUsage | null;
  readonly activeTurnId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly permissionMode: ChatPermissionMode | null;
  readonly exited: boolean;
}

export function emptyChatView(state: SessionState | null = null): ChatView {
  return { items: [], hasMore: false, lastSeq: 0, state, openApprovals: [], usage: null, activeTurnId: null, model: null, effort: null, permissionMode: null, exited: false };
}

const TURN_ERROR_TEXT: Readonly<Record<TurnErrorCode, string>> = {
  quota: '사용량 한도에 도달했습니다(G-16)',
  auth: '로그인이 만료되었거나 필요합니다(G-16)',
  'model-unavailable': '선택한 모델을 지금 쓸 수 없습니다',
  'context-overflow': '대화 문맥 창이 가득 찼습니다',
  network: '네트워크 오류가 발생했습니다',
  protocol: '알 수 없는 프로토콜 응답입니다(G-17)',
  provider: '공급자 측 오류가 발생했습니다',
  unknown: '알 수 없는 오류가 발생했습니다',
};

export function turnErrorText(code: TurnErrorCode): string {
  return TURN_ERROR_TEXT[code];
}

const EXIT_TEXT: Readonly<Record<string, string>> = {
  'user-closed': '사용자가 닫음',
  'new-chat': '새 대화 시작',
  'model-switch': '모델 전환',
  'surface-switch': '터미널 전환',
  'failover-return': '원래 Head 복귀',
  'app-quit': '앱 종료',
  crash: '비정상 종료',
};

function cap(items: readonly ChatViewItem[], hasMore: boolean, historyExpanded?: boolean): { items: readonly ChatViewItem[]; hasMore: boolean } {
  if (historyExpanded === true || items.length <= MAX_VIEW_ITEMS) return { items, hasMore };
  return { items: items.slice(items.length - MAX_VIEW_ITEMS), hasMore: true };
}

function fromTranscript(item: ChatTranscriptItem): ChatViewItem {
  switch (item.kind) {
    case 'assistant':
      return { ...item, streaming: false };
    case 'thinking':
      return { ...item, streaming: false, estimatedTokens: null };
    case 'tool':
      return { ...item, toolCallId: item.id, inputDeltaChars: 0, parentToolCallId: null, subagentLabel: null };
    case 'approval':
      return { ...item, approvalId: item.id, detail: '', toolName: null, changes: [], allowed: [], gateRules: [] };
    default:
      return item;
  }
}

function lastUsage(items: readonly ChatViewItem[]): TurnUsage | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i];
    if (it?.kind === 'turn-end' && it.usage) return it.usage;
  }
  return null;
}

export function chatViewFromTranscript(items: readonly ChatTranscriptItem[], hasMore: boolean, state: SessionState | null): ChatView {
  const capped = cap(items.map(fromTranscript), hasMore);
  return { ...emptyChatView(state), items: capped.items, hasMore: capped.hasMore, usage: lastUsage(capped.items) };
}

/** [이전 대화 더 보기]로 읽은 오래된 항목을 앞에 붙인다. 같은 id는 한 번만 둔다. */
export function prependHistory(view: ChatView, older: readonly ChatTranscriptItem[], hasMore: boolean): ChatView {
  const have = new Set(view.items.map((i) => i.id));
  const add = older.filter((i) => !have.has(i.id)).map(fromTranscript);
  return { ...view, items: [...add, ...view.items], hasMore, historyExpanded: true };
}

/** [처음까지 모두 불러오기]가 한 번에 요청할 수 있는 최대 페이지 수. 넘으면 루프를 멈추고 안내한다. */
export const MAX_FULL_HISTORY_PAGES = 200;

export type FullHistoryStopReason = 'complete' | 'empty-page' | 'stale-cursor' | 'page-limit';

export interface HistoryPageResult {
  readonly items: readonly ChatTranscriptItem[];
  readonly hasMore: boolean;
}

/**
 * TASK-302: `hasMore === false`가 될 때까지 과거 페이지를 순차 적재한다.
 * 빈 페이지·동일 `beforeItemId` 반복·페이지 상한에서 즉시 멈춘다(무한 루프 차단).
 */
export async function runFullHistoryLoad(input: {
  readonly initialHasMore: boolean;
  readonly initialBeforeItemId: string | null;
  readonly fetchPage: (beforeItemId: string | null) => Promise<HistoryPageResult>;
  readonly applyPage: (page: HistoryPageResult) => string | null;
  readonly isCancelled?: () => boolean;
  readonly maxPages?: number;
}): Promise<FullHistoryStopReason> {
  if (!input.initialHasMore) return 'complete';
  const maxPages = input.maxPages ?? MAX_FULL_HISTORY_PAGES;
  let beforeItemId = input.initialBeforeItemId;
  let previousBefore: string | null | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    if (input.isCancelled?.()) return 'complete';
    if (previousBefore !== undefined && beforeItemId === previousBefore) return 'stale-cursor';
    previousBefore = beforeItemId;
    const result = await input.fetchPage(beforeItemId);
    if (result.items.length === 0) return 'empty-page';
    const nextOldest = input.applyPage(result);
    if (!result.hasMore) return 'complete';
    if (nextOldest === beforeItemId) return 'stale-cursor';
    beforeItemId = nextOldest;
  }
  return 'page-limit';
}

export function oldestItemId(view: ChatView): string | null {
  return view.items[0]?.id ?? null;
}

function indexWhere(items: readonly ChatViewItem[], pred: (i: ChatViewItem) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i];
    if (it && pred(it)) return i;
  }
  return -1;
}

/** 턴(또는 turnId null이면 전체)을 끝낸다: 스트리밍 종료, 실행 중 도구는 interrupted, 열린 승인은 expired. */
function finalizeTurn(items: ChatViewItem[], turnId: string | null): void {
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (!it || (turnId !== null && 'turnId' in it && it.turnId !== turnId)) continue;
    if (it.kind === 'assistant' && it.streaming) items[i] = { ...it, streaming: false };
    else if (it.kind === 'thinking' && it.streaming) items[i] = { ...it, streaming: false };
    else if (it.kind === 'tool' && it.status === 'running') items[i] = { ...it, status: 'interrupted' };
    else if (it.kind === 'approval' && it.outcome === null) items[i] = { ...it, outcome: 'expired' };
  }
}

function blankTool(e: { readonly toolCallId: string; readonly turnId: string; readonly at: string }): ToolViewItem {
  return {
    kind: 'tool',
    id: `tool:${e.toolCallId}`,
    at: e.at,
    turnId: e.turnId,
    toolCallId: e.toolCallId,
    toolKind: 'other',
    name: '',
    title: '',
    input: '',
    inputDeltaChars: 0,
    output: '',
    status: 'running',
    exitCode: null,
    changes: [],
    parentToolCallId: null,
    subagentLabel: null,
  };
}

function upsertTool(items: ChatViewItem[], e: { readonly toolCallId: string; readonly turnId: string; readonly at: string }, update: (t: ToolViewItem) => ToolViewItem): void {
  const idx = indexWhere(items, (i) => i.kind === 'tool' && i.toolCallId === e.toolCallId);
  if (idx < 0) items.push(update(blankTool(e)));
  else items[idx] = update(items[idx] as ToolViewItem);
}

/** 같은 오류 카드를 새로 쌓지 않고 `(×N)`으로 합치는 시간 창(TASK-152). 불안정한 네트워크에서 같은 오류가 1초에 여러 번 올라와도 한 장만 남는다. */
export const ERROR_MERGE_WINDOW_MS = 15_000;

type ErrorNoticeItem = Extract<ChatViewItem, { kind: 'notice' }>;

/**
 * 오류 알림을 추가한다. 바로 앞 항목이 같은 오류(같은 코드·같은 문구)이고 발생 시각 차이가 15초 이내면
 * 새 카드를 만들지 않고 앞 카드의 `repeatCount`(기본 1 → 2, 3…)와 `at`만 갱신한다.
 */
function pushErrorNotice(items: ChatViewItem[], next: ErrorNoticeItem): void {
  const last = items[items.length - 1];
  if (last !== undefined && last.kind === 'notice' && last.level === 'error' && last.text === next.text && last.code === next.code) {
    const gap = Date.parse(next.at) - Date.parse(last.at);
    if (Number.isFinite(gap) && gap >= 0 && gap <= ERROR_MERGE_WINDOW_MS) {
      items[items.length - 1] = { ...last, at: next.at, repeatCount: (last.repeatCount ?? 1) + 1 };
      return;
    }
  }
  items.push(next);
}

/** 대화 맨 끝 항목이 턴 오류 알림이면 그 코드(없으면 null). 예약 자동 송신을 멈출지 정하는 데 쓴다. */
export function latestErrorCode(view: Pick<ChatView, 'items'> | undefined | null): TurnErrorCode | null {
  const last = view?.items[view.items.length - 1];
  return last !== undefined && last.kind === 'notice' && last.level === 'error' && last.code !== undefined ? last.code : null;
}

/** TASK-687: 턴이 진행 중일 때만 오는 이벤트. */
const TURN_PROGRESS_EVENTS: ReadonlySet<NormalizedChatEvent['type']> = new Set(['thinking.delta', 'text.delta', 'tool.started', 'tool.delta', 'tool.completed']);

/** 이벤트 묶음을 반영한 새 화면 상태. 입력 view는 바꾸지 않는다. */
export function applyChatEvents(view: ChatView, events: readonly NormalizedChatEvent[]): ChatView {
  let next: ChatView = view;
  const items: ChatViewItem[] = [...view.items];
  let open = [...view.openApprovals];
  let changed = false;

  for (let i = 0; i < events.length; i += 1) {
    const e = events[i]!;
    if (e.seq <= next.lastSeq) continue;
    changed = true;
    let lastEvent: NormalizedChatEvent = e;
    let patch: Partial<ChatView> = { lastSeq: e.seq };
    switch (e.type) {
      case 'session.bound':
        patch = { ...patch, model: e.model, effort: e.effort, permissionMode: e.permissionMode, exited: false };
        break;
      case 'user.message':
        if (indexWhere(items, (it) => it.id === `u:${e.turnId}`) < 0) {
          items.push({
            kind: 'user',
            id: `u:${e.turnId}`,
            at: e.at,
            turnId: e.turnId,
            text: e.text,
            origin: e.origin,
            ...(e.attachments.length > 0 ? { attachments: e.attachments } : {}),
            ...(e.pathAttachments?.length ? { pathAttachments: e.pathAttachments } : {}),
          });
        }
        break;
      case 'turn.started':
        patch = { ...patch, activeTurnId: e.turnId };
        break;
      case 'text.delta': {
        const chunks = [e.delta];
        let maxSeq = e.seq;
        while (i + 1 < events.length) {
          const peek = events[i + 1]!;
          if (peek.seq <= maxSeq) { i += 1; continue; }
          if (peek.type !== 'text.delta' || peek.turnId !== e.turnId || peek.messageId !== e.messageId) break;
          chunks.push(peek.delta);
          maxSeq = peek.seq;
          lastEvent = peek;
          i += 1;
        }
        patch = { lastSeq: maxSeq };
        const merged = chunks.length === 1 ? chunks[0]! : chunks.join('');
        const id = `a:${e.messageId}`;
        const idx = indexWhere(items, (it) => it.id === id);
        if (idx < 0) items.push({ kind: 'assistant', id, at: e.at, turnId: e.turnId, markdown: merged, streaming: true });
        else {
          const cur = items[idx] as Extract<ChatViewItem, { kind: 'assistant' }>;
          items[idx] = { ...cur, markdown: cur.markdown + merged, streaming: true };
        }
        break;
      }
      case 'thinking.delta': {
        const chunks = [e.delta];
        let maxSeq = e.seq;
        let summarized = e.summarized;
        let estimatedTokens = e.estimatedTokens;
        while (i + 1 < events.length) {
          const peek = events[i + 1]!;
          if (peek.seq <= maxSeq) { i += 1; continue; }
          if (peek.type !== 'thinking.delta' || peek.turnId !== e.turnId || peek.messageId !== e.messageId) break;
          chunks.push(peek.delta);
          maxSeq = peek.seq;
          summarized = peek.summarized;
          if (peek.estimatedTokens !== null) estimatedTokens = peek.estimatedTokens;
          lastEvent = peek;
          i += 1;
        }
        patch = { lastSeq: maxSeq };
        const merged = chunks.length === 1 ? chunks[0]! : chunks.join('');
        const id = `t:${e.messageId}`;
        const idx = indexWhere(items, (it) => it.id === id);
        if (idx < 0) items.push({ kind: 'thinking', id, at: e.at, turnId: e.turnId, text: merged, summarized, streaming: true, estimatedTokens });
        else {
          const cur = items[idx] as Extract<ChatViewItem, { kind: 'thinking' }>;
          items[idx] = { ...cur, text: cur.text + merged, summarized, estimatedTokens: estimatedTokens ?? cur.estimatedTokens };
        }
        break;
      }
      case 'tool.started':
        upsertTool(items, e, (t) => ({ ...t, toolKind: e.kind, name: e.name, title: e.title, input: e.input, parentToolCallId: e.parentToolCallId, subagentLabel: e.subagentLabel }));
        break;
      case 'tool.delta': {
        const idx = indexWhere(items, (it) => it.kind === 'tool' && it.toolCallId === e.toolCallId);
        if (idx < 0) break;
        const t = items[idx] as ToolViewItem;
        // 입력 조각은 진행 표시용: tool.started.input(전체 입력)에 절대 이어 붙이지 않는다.
        items[idx] = e.stream === 'input' ? { ...t, inputDeltaChars: t.inputDeltaChars + e.delta.length } : { ...t, output: t.output + e.delta };
        break;
      }
      case 'tool.completed':
        upsertTool(items, e, (t) => ({ ...t, status: e.status, output: e.output, exitCode: e.exitCode, changes: e.changes }));
        break;
      case 'media.generated':
        if (indexWhere(items, (it) => it.id === `m:${e.mediaId}`) < 0) items.push({ kind: 'media', id: `m:${e.mediaId}`, at: e.at, turnId: e.turnId, path: e.path, mime: e.mime });
        break;
      case 'approval.requested': {
        // DEC-215: 인플레이스 핫스왑·드라이버 재시작 뒤 JSON-RPC 요청 번호("1".."77")가 재사용될 때
        // 이전 턴의 완료된 승인 기록에 덮어쓰며 카드가 접힌 묶음 속에 숨고 AWAITING_USER_TUI만 남는 팬텀 데드락을 막는다.
        let approvalIndex = indexWhere(items, (it) => it.kind === 'approval' && it.approvalId === e.approvalId && it.turnId === e.turnId);
        if (approvalIndex < 0) {
          items.push({
            kind: 'approval',
            id: `ap:${e.turnId}:${e.approvalId}`,
            at: e.at,
            turnId: e.turnId,
            approvalId: e.approvalId,
            approvalKind: e.kind,
            title: e.title,
            detail: e.detail,
            toolName: e.toolName,
            changes: e.changes,
            allowed: e.allowed,
            gateRules: e.gateRules,
            outcome: null,
          });
          approvalIndex = items.length - 1;
        } else {
          const existing = items[approvalIndex] as ApprovalViewItem;
          items[approvalIndex] = {
            ...existing,
            turnId: e.turnId,
            approvalKind: e.kind,
            title: e.title,
            detail: e.detail,
            toolName: e.toolName,
            changes: e.changes,
            allowed: e.allowed,
            gateRules: e.gateRules,
          };
        }
        if (!open.includes(e.approvalId) && (items[approvalIndex] as ApprovalViewItem).outcome === null) {
          open = [...open, e.approvalId];
        }
        break;
      }
      case 'approval.resolved': {
        let idx = indexWhere(items, (it) => it.kind === 'approval' && it.approvalId === e.approvalId && it.turnId === e.turnId);
        if (idx < 0) idx = indexWhere(items, (it) => it.kind === 'approval' && it.approvalId === e.approvalId && it.outcome === null);
        if (idx >= 0) {
          items[idx] = { ...(items[idx] as ApprovalViewItem), outcome: e.outcome, ...(e.decidedBy !== undefined ? { decidedBy: e.decidedBy } : {}) };
        } else if (
          e.decidedBy === 'head-delegate'
          && (e.outcome === 'allow-once' || e.outcome === 'allow-session' || e.outcome === 'deny')
        ) {
          items.push({
            kind: 'approval',
            id: `ap:${e.turnId}:${e.approvalId}`,
            at: e.at,
            turnId: e.turnId,
            approvalId: e.approvalId,
            approvalKind: null,
            title: '',
            detail: '',
            toolName: null,
            changes: [],
            allowed: [],
            gateRules: [],
            outcome: e.outcome,
            decidedBy: e.decidedBy,
          });
        }
        open = open.filter((id) => id !== e.approvalId);
        break;
      }
      case 'turn.completed':
        finalizeTurn(items, e.turnId);
        items.push({ kind: 'turn-end', id: `end:${e.turnId}`, at: e.at, turnId: e.turnId, stopReason: e.stopReason, usage: e.usage });
        open = [];
        patch = { ...patch, activeTurnId: null, ...(e.usage ? { usage: e.usage } : {}) };
        break;
      case 'turn.error':
        if (e.turnId !== null) finalizeTurn(items, e.turnId);
        pushErrorNotice(items, { kind: 'notice', id: `n:${e.seq}`, at: e.at, level: 'error', text: `${turnErrorText(e.code)}${e.message ? ` — ${e.message}` : ''}`, code: e.code });
        if (e.turnId !== null) {
          open = [];
          patch = { ...patch, activeTurnId: null };
        }
        break;
      case 'usage.updated':
        patch = { ...patch, usage: e.usage };
        break;
      case 'session.notice':
        if (e.level === 'error') pushErrorNotice(items, { kind: 'notice', id: `n:${e.seq}`, at: e.at, level: 'error', text: e.text });
        else items.push({ kind: 'notice', id: `n:${e.seq}`, at: e.at, level: e.level, text: e.text });
        break;
      case 'commands.updated':
        patch = { ...patch, availableCommands: e.commands };
        break;
      case 'context.compacted': {
        items.push({ kind: 'notice', id: `n:${e.seq}`, at: e.at, level: 'info', text: formatContextCompactedNotice(e) });
        const currentUsage = patch.usage ?? next.usage;
        if (e.postTokens !== null && currentUsage !== null) {
          patch = { ...patch, usage: { ...currentUsage, contextUsed: e.postTokens } };
        }
        break;
      }
      case 'session.exited':
        finalizeTurn(items, null);
        items.push({ kind: 'notice', id: `n:${e.seq}`, at: e.at, level: e.reason === 'crash' ? 'error' : 'info', text: `세션이 종료되었습니다(${EXIT_TEXT[e.reason] ?? e.reason})` });
        open = [];
        patch = { ...patch, activeTurnId: null, exited: true };
        break;
    }
    let state = nextSessionState(next.state ?? 'STARTING', lastEvent, open.length);
    // TASK-687: 턴 진행 이벤트를 받았으면 작업 중이다(`turn.started`를 놓친 중간 진입에도 상태 점이 흔들리지 않는다).
    if (TURN_PROGRESS_EVENTS.has(e.type) && open.length === 0 && (state === 'STARTING' || state === 'IDLE_PROMPT')
      // 이미 끝난 턴의 뒤늦은 결과는 작업 중으로 되돌리지 않는다.
      && indexWhere(items, (it) => it.kind === 'turn-end' && 'turnId' in e && it.turnId === e.turnId) < 0) state = 'BUSY';
    next = { ...next, ...patch, state, openApprovals: open };
  }

  if (!changed) return view;
  const capped = cap(items, next.hasMore, next.historyExpanded);
  return { ...next, items: capped.items, hasMore: capped.hasMore, openApprovals: open };
}

export function pendingApprovals(view: ChatView): ApprovalViewItem[] {
  return view.items.filter((i): i is ApprovalViewItem => i.kind === 'approval' && i.outcome === null);
}

/** 턴 진행 중·승인 대기 중에는 [대화 | 터미널] 전환을 막는다(C-07 `chat:surface-switch`). */
export function canSwitchSurface(view: ChatView): boolean {
  if (view.openApprovals.length > 0) return false;
  return view.state !== 'BUSY' && view.state !== 'AWAITING_USER_TUI' && view.state !== 'SWITCHING_MODEL';
}

export function canInterrupt(view: ChatView): boolean {
  return view.state === 'BUSY' || view.state === 'AWAITING_USER_TUI';
}

/** START.md 킥오프(메인 프로세스가 origin 'kickoff'로 보냄)가 기록에 있으면 true. */
export function kickoffSent(view: ChatView): boolean {
  return view.items.some((i) => i.kind === 'user' && i.origin === 'kickoff');
}

export interface SubSession {
  readonly id: string;
  readonly label: string;
  readonly running: boolean;
  readonly at: string;
}

/** 서브에이전트 도구 호출 = 하위 세션. 실행 중을 먼저, 그다음 최근 순. */
export function subSessionsOf(view: ChatView): SubSession[] {
  const subs: SubSession[] = [];
  for (const it of view.items) {
    if (it.kind !== 'tool' || it.toolKind !== 'subagent') continue;
    subs.push({ id: it.toolCallId, label: it.subagentLabel ?? (it.title || it.name || '하위 세션'), running: it.status === 'running', at: it.at });
  }
  return subs.reverse().sort((a, b) => Number(b.running) - Number(a.running));
}

/** 접힘 묶음에 들어가는 항목: 도구·생각 + 이미 결정이 끝난 승인 기록(DEC-51). */
export type ActivityItem = Extract<ChatViewItem, { kind: 'tool' | 'thinking' | 'approval' }>;

export interface ActivityGroupEntry {
  readonly kind: 'activity-group';
  readonly id: string;
  readonly items: readonly ActivityItem[];
  readonly summary: string;
  readonly liveText: string | null;
  readonly running: boolean;
  readonly hasError: boolean;
}

export type ChatRenderEntry =
  | { readonly kind: 'item'; readonly item: ChatViewItem }
  | ActivityGroupEntry;

function buildActivityGroup(items: readonly ActivityItem[]): ActivityGroupEntry {
  const toolCounts = new Map<string, number>();
  let thinkingCount = 0;
  let approvalCount = 0;
  let running = false;
  let hasError = false;
  let liveText: string | null = null;

  for (const item of items) {
    if (item.kind === 'approval') {
      approvalCount += 1;
    } else if (item.kind === 'thinking') {
      thinkingCount += 1;
      if (item.streaming) {
        running = true;
        liveText = '생각 중…';
      }
    } else {
      const label = item.subagentLabel ? `하위 세션(${item.subagentLabel})` : item.name || item.toolKind || 'tool';
      toolCounts.set(label, (toolCounts.get(label) ?? 0) + 1);
      if (item.status === 'running') {
        running = true;
        const detail = item.title ? `: ${item.title}` : '';
        liveText = `${label}${detail}`;
      } else if (item.status === 'failed') {
        hasError = true;
      }
    }
  }

  const parts: string[] = [];
  const sortedTools = [...toolCounts.entries()].sort((a, b) => b[1] - a[1]);
  const top = sortedTools.slice(0, 3);
  for (const [name, count] of top) parts.push(`${name} ${count}건`);
  const restCount = sortedTools.slice(3).reduce((acc, [, c]) => acc + c, 0);
  if (restCount > 0) parts.push(`외 ${restCount}건`);
  if (thinkingCount > 0) parts.push(thinkingCount === 1 ? '생각 과정' : `생각 과정 ${thinkingCount}건`);
  if (approvalCount > 0) parts.push(`승인 ${approvalCount}건`);

  const detailText = parts.length > 0 ? ` (${parts.join(' · ')})` : '';
  const summary = `작업 과정 ${items.length}단계${detailText}`;
  return {
    kind: 'activity-group',
    id: `grp:${items[0]!.id}`,
    items,
    summary,
    liveText,
    running,
    hasError,
  };
}

/**
 * 연속된 도구 호출(`tool`)·사고 과정(`thinking`)·결정이 끝난 승인 기록을 1줄 접힘 그룹으로 묶는다(P1-5 · DEC-51).
 * 아직 결정되지 않은 승인 요청(`outcome === null`)은 절대 접지 않고 묶음 밖 독립 카드로 둔다 — 사용자가 바로 눌러야 한다(G-03).
 * 답변·사용자 메시지 등 대화 본문 항목도 그대로 유지한다.
 */
export function groupChatItems(items: readonly ChatViewItem[]): readonly ChatRenderEntry[] {
  const out: ChatRenderEntry[] = [];
  let buffer: ActivityItem[] = [];
  const flush = () => {
    if (buffer.length === 0) return;
    out.push(buildActivityGroup(buffer));
    buffer = [];
  };
  for (const item of items) {
    if (item.kind === 'tool' || item.kind === 'thinking' || (item.kind === 'approval' && item.outcome !== null)) {
      buffer.push(item);
    } else {
      flush();
      out.push({ kind: 'item', item });
    }
  }
  flush();
  return out;
}

/** 직전 사용자 턴 정보(Undo 되돌리기 버튼 활성화 및 변경 파일 안내용). */
export function lastUserTurnInfo(view: ChatView): { readonly turnId: string; readonly text: string; readonly changedFiles: number } | null {
  for (let i = view.items.length - 1; i >= 0; i -= 1) {
    const it = view.items[i];
    if (it?.kind === 'user' && it.origin === 'user') {
      const files = new Set<string>();
      for (let j = i + 1; j < view.items.length; j += 1) {
        const sub = view.items[j];
        if (sub?.kind === 'tool') {
          for (const c of sub.changes) files.add(c.path);
        }
      }
      return { turnId: it.turnId, text: it.text, changedFiles: files.size };
    }
  }
  return null;
}

/** 인계 브리핑(`origin: 'handover'` 사용자 턴) 접힘 요약용 정보(TASK-079). */
export interface HandoverSummary {
  /** 브리핑 제목(`# … 브리핑` 우선, 없으면 첫 `# ` 제목, 제목이 없으면 null). 80자를 넘으면 잘라 `…`를 붙인다. */
  readonly title: string | null;
  /** 끝의 빈 줄을 뺀 줄 수. */
  readonly lines: number;
  /** 브리핑 상한 때문에 절삭됐다는 표시줄이 마지막 줄에 있는가. */
  readonly truncated: boolean;
}

/** TASK-175 · TASK-241: 인계 브리핑 상한 표시. 메인 `BRIEF_MAX_KIB`와 같은 숫자여야 한다(시험이 어긋남을 잡는다). */
export const HANDOVER_BRIEF_LIMIT_KIB = 40;
export const HANDOVER_BRIEF_LIMIT_LABEL = `${HANDOVER_BRIEF_LIMIT_KIB} KiB`;
/** 현재 상한의 절삭 표시줄. */
export const HANDOVER_TRUNCATED_MARK = `[인계 브리핑은 ${HANDOVER_BRIEF_LIMIT_LABEL} 상한에 따라 절삭됨]`;

/** chat-service.ts 가 넣는 AI 교체·복귀 알림 접두(읽기 전용 대조). 실패 경고(`⚠️`)는 포함하지 않는다. */
export const FAILOVER_DIVIDER_PREFIXES = [
  '🔄 권한대행 전환',
  '🔄 대행 간 전환',
  '✅ 원래 AI 복귀',
  '🔄 재시작 뒤 권한대행 복원',
] as const;

export function isFailoverDividerNotice(text: string): boolean {
  return FAILOVER_DIVIDER_PREFIXES.some((prefix) => text.startsWith(prefix));
}

/** TASK-321(DEC-319): `context.compacted` 보조 이벤트를 기존 `notice` 구분선으로 포맷·식별한다. */
export const COMPACT_DIVIDER_PREFIX = '🗜 문맥 압축 완료' as const;

export function formatContextCompactedNotice(
  event: Pick<ContextCompactedEvent, 'trigger' | 'preTokens' | 'postTokens' | 'detail'>,
): string {
  const triggerLabel = event.trigger === 'manual' ? '수동' : '자동';
  let tokenPart = '';
  if (event.preTokens !== null && event.postTokens !== null) {
    tokenPart = ` · ${event.preTokens.toLocaleString('en-US')} → ${event.postTokens.toLocaleString('en-US')} 토큰`;
  } else if (event.postTokens !== null) {
    tokenPart = ` · 압축 후 ${event.postTokens.toLocaleString('en-US')} 토큰`;
  } else if (event.preTokens !== null) {
    tokenPart = ` · 압축 전 ${event.preTokens.toLocaleString('en-US')} 토큰`;
  }
  const detailText = event.detail && event.detail.trim() !== '' ? ` · ${event.detail.trim()}` : '';
  return `${COMPACT_DIVIDER_PREFIX}(${triggerLabel})${tokenPart}${detailText}`;
}

export function isCompactedDividerNotice(text: string): boolean {
  return text.startsWith(COMPACT_DIVIDER_PREFIX);
}

/** 구분선에 그릴 문구. 원문 라벨을 가로줄로 감싼다. */
export function failoverDividerLabel(text: string): string {
  const trimmed = text.trim();
  return trimmed === '' ? '──' : `── ${trimmed} ──`;
}
/** 옛 기록 호환: 이전 상한(정수 KiB, 예: 24)으로 저장된 절삭 표시줄도 절삭으로 인식한다. */
const HANDOVER_TRUNCATED_PATTERN = /\[인계 브리핑은 \d+ KiB 상한에 따라 절삭됨\]/;
const HANDOVER_TITLE_MAX = 80;

/**
 * 인계 브리핑 전문에서 접힌 한 줄 요약(제목·줄 수·절삭 여부)을 뽑는다. 표시 전용이며 전문은 바꾸지 않는다.
 * Head 브리핑은 고정 규칙 원문(`# HEAD_RULES …`)으로 시작하므로 `브리핑`으로 끝나는 제목을 먼저 찾는다.
 */
export function summarizeHandover(text: string): HandoverSummary {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop();
  const headings = lines.filter((line) => line.startsWith('# ')).map((line) => line.slice(2).trim()).filter((title) => title !== '');
  const picked = headings.find((title) => title.endsWith('브리핑')) ?? headings[0] ?? null;
  const title = picked === null ? null : picked.length > HANDOVER_TITLE_MAX ? `${picked.slice(0, HANDOVER_TITLE_MAX)}…` : picked;
  // 절삭 표시줄은 항상 마지막 줄이다. 대화 안에 들어 있는 이전 브리핑의 표시줄을 이 브리핑의 절삭으로 오인하지 않는다.
  return { title, lines: lines.length, truncated: HANDOVER_TRUNCATED_PATTERN.test(lines[lines.length - 1] ?? '') };
}

/* ---------------------------------------------------------------------------
 * TASK-238(DEC-376 · REQ-3): 앱이 보낸 사용자 턴 접기 — 종류 라벨·줄 수 요약(표시 전용, AI 문구는 그대로)
 * ------------------------------------------------------------------------- */

/** 접기 대상 origin — `user`(사람이 친 입력)만 접지 않는다. 새 TurnOrigin 값은 추가하지 않는다(계약 불변). */
export const APP_FOLDED_ORIGINS = ['handover', 'chain', 'kickoff', 'approval-review'] as const;
export type AppFoldedOrigin = (typeof APP_FOLDED_ORIGINS)[number];

export function isAppFoldedOrigin(origin: TurnOrigin | string | null | undefined): origin is AppFoldedOrigin {
  return origin === 'handover' || origin === 'chain' || origin === 'kickoff' || origin === 'approval-review';
}

const PROGRESS_REPORT_REQ_TASK_RE = /^\[중간보고 요청\]\s*(?:\(([A-Za-z0-9_-]{1,40})\)\s*)?/;

/** 앱 버튼으로 생성된 `[중간보고 요청]` 시스템 프롬프트(마커 포함) 여부. 일반 사용자 대화는 건드리지 않는다. */
export function isFoldedProgressReportRequest(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith('[중간보고 요청]') && trimmed.includes('<!-- PROGRESS-REPORT:');
}

/** 사용자 턴을 기본 접힘 카드로 그릴지 판정한다(앱 발 origin 또는 중간보고 요청 프롬프트). */
export function shouldFoldAppTurn(origin: TurnOrigin | string | null | undefined, text: string): boolean {
  return isAppFoldedOrigin(origin) || isFoldedProgressReportRequest(text);
}

/** 앱이 보낸 한 턴의 접힘 요약: 종류 라벨과 줄 수(끝의 빈 줄 제외). */
export interface AppTurnSummary {
  readonly kindLabel: string;
  readonly lines: number;
}

const APP_TASK_START_PATTERN = /^TASK-\d{3}(?:-(?:R|H)\d+)?\s+(?:진행해|시작해|수행해)/;
const APP_TASK_REVIEW_PATTERN = /^TASK-\d{3}(?:-(?:R|H)\d+)?\s+보고 확인해/;

/**
 * 문구 패턴으로 앱 메시지 종류 라벨을 고른다. 못 알아보면 origin 기본 라벨로 폴백한다.
 * (chain → `자동 안내`, kickoff → `작업 시작`, approval-review → `승인 검토`, handover → `권한대행 인계`)
 */
export function appTurnKindLabel(origin: TurnOrigin, text: string): string {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('[중간보고 요청]')) {
    const taskId = PROGRESS_REPORT_REQ_TASK_RE.exec(trimmed)?.[1];
    return taskId ? `중간보고 요청 (${taskId})` : '중간보고 요청';
  }
  if (trimmed.startsWith('[중간보고 수신]')) return '중간보고 수신';
  if (trimmed.startsWith('[자리비움 모드 ON]')) return '자리비움 안내';
  if (trimmed.startsWith('[자리비움 모드 OFF]')) return '복귀 안내';
  if (APP_TASK_START_PATTERN.test(trimmed)) return '자동 배정';
  if (APP_TASK_REVIEW_PATTERN.test(trimmed)) return '보고 검토 요청';
  if (trimmed.startsWith('APPROVAL-REVIEW')) return '승인 검토';
  if (/보고서 작성을 마무리해 주세요/.test(trimmed)) return '보고서 마무리 알림';
  if (origin === 'handover') return '권한대행 인계';
  if (origin === 'kickoff') return '작업 시작';
  if (origin === 'approval-review') return '승인 검토';
  return '자동 안내';
}

/** 앱 발 사용자 턴의 접힘 한 줄(종류 라벨·줄 수). 표시 전용이며 본문은 바꾸지 않는다. */
export function summarizeAppTurn(origin: TurnOrigin, text: string): AppTurnSummary {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop();
  return { kindLabel: appTurnKindLabel(origin, text), lines: lines.length };
}
