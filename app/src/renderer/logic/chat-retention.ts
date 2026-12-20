/**
 * TASK-207(DEC-276 · DEC-277 · Q-167 · Q-168 · Q-170): 대화 기록 로딩 순서와 메모리 유지·정리 규칙(순수 함수).
 * - 화면에 보이는 세션의 대화 기록을 먼저 불러온다(orderSessionsForRestore).
 * - 최근에 본 세션은 제한된 개수(기본 8개)까지 메모리에 유지하고, 화면 밖에서 가장 오래 보지 않은 세션부터 정리한다(selectChatKeysToEvict).
 * - 실행 중·승인 대기·예약 메시지가 있는 세션, 현재 화면(주·보조 무대)에 열린 세션, 권한대행 세션은 정리하지 않는다.
 * - 이 모듈은 "메모리에서 어떤 세션 대화를 내릴지"만 계산한다. 저장소의 원본 기록은 지우지 않는다.
 */

import type { SessionState } from '../../../contracts/hub-events';
import type { ChatView } from './chat-stream';

/** 최근에 본 대화 기록을 메모리에 유지하는 세션 수 상한(기본 8개). */
export const CHAT_RETENTION_LIMIT = 8;

/** 정리 대상에서 제외하는 "실행 중" 세션 상태(작업 중·시작 중·승인 대기·모델 전환 중). */
export const ACTIVE_CHAT_STATES: readonly SessionState[] = ['STARTING', 'BUSY', 'AWAITING_USER_TUI', 'SWITCHING_MODEL'];

export function isActiveChatState(state: SessionState | null | undefined): boolean {
  return state !== null && state !== undefined && ACTIVE_CHAT_STATES.includes(state);
}

export interface ChatRetentionCandidate {
  /** 세션 슬롯 키(role-N). */
  readonly key: string;
  /** 지금 메모리(chats)에 대화 기록이 있는가. */
  readonly inMemory: boolean;
  /** 마지막으로 화면에 보았던 시각(ms). 아직 안 보았으면 0. */
  readonly lastViewedAt: number;
  readonly state: SessionState | null | undefined;
  readonly hasOpenApproval: boolean;
  readonly hasQueuedMessage: boolean;
}

export interface ChatRetentionOptions {
  /** 유지 상한(기본 CHAT_RETENTION_LIMIT = 8). 0 이상 정수로 내림. */
  readonly limit?: number;
  /** 현재 화면(주·보조 무대)에 열린 세션 키 — 정리 제외. */
  readonly visibleKeys?: readonly string[];
  /** 권한대행 세션 키(격리 대행 슬롯 등) — 정리 제외. */
  readonly actingKeys?: readonly string[];
}

/** 정리(제외) 사유 판정: 하나라도 해당하면 메모리에서 내리지 않는다. */
export function retentionExclusionReason(
  candidate: ChatRetentionCandidate,
  options: Pick<ChatRetentionOptions, 'visibleKeys' | 'actingKeys'> = {},
): string | null {
  const visible = options.visibleKeys ?? [];
  const acting = options.actingKeys ?? [];
  if (visible.includes(candidate.key)) return 'visible';
  if (acting.includes(candidate.key)) return 'acting';
  if (isActiveChatState(candidate.state)) return 'active';
  if (candidate.hasOpenApproval) return 'approval';
  if (candidate.hasQueuedMessage) return 'queued';
  return null;
}

/**
 * 메모리에서 정리할(내릴) 세션 키 목록.
 * - 제외 대상(화면에 열림·권한대행·실행 중·승인 대기·예약 메시지)은 절대 넣지 않는다(보호 세션).
 * - 메모리에 남는 대화 기록 수는 보호 세션을 포함해 최대 limit개(기본 8개)다.
 *   따라서 정리 가능한 세션 중 최근에 본 순으로 (limit - 보호 세션 수)개까지 남기고,
 *   나머지는 가장 오래 보지 않은 것부터 정리 대상으로 돌려준다.
 * - 반환 순서: 가장 오래 보지 않은 순(오래된 시각 오름차순, 같으면 키 오름차순으로 결정적).
 */
export function selectChatKeysToEvict(
  candidates: readonly ChatRetentionCandidate[],
  options: ChatRetentionOptions = {},
): readonly string[] {
  const rawLimit = options.limit ?? CHAT_RETENTION_LIMIT;
  const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.floor(rawLimit)) : CHAT_RETENTION_LIMIT;
  const seen = new Set<string>();
  let protectedCount = 0;
  const evictable: ChatRetentionCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate.inMemory || seen.has(candidate.key)) continue;
    seen.add(candidate.key);
    if (retentionExclusionReason(candidate, options) !== null) {
      protectedCount += 1;
      continue;
    }
    evictable.push(candidate);
  }
  const allowedEvictable = Math.max(0, limit - protectedCount);
  if (evictable.length <= allowedEvictable) return [];
  // 오래 안 본 순: lastViewedAt 오름차순, 같으면 키 오름차순(결정적).
  const oldestFirst = [...evictable].sort((a, b) => {
    const ta = Number.isFinite(a.lastViewedAt) ? a.lastViewedAt : 0;
    const tb = Number.isFinite(b.lastViewedAt) ? b.lastViewedAt : 0;
    return ta - tb || a.key.localeCompare(b.key);
  });
  return oldestFirst.slice(0, evictable.length - allowedEvictable).map((c) => c.key);
}

/**
 * 저장된 대화 기록을 복원할 때의 조회 순서: 화면에 보이는 세션(visibleKeys 순서)을 먼저,
 * 그다음 나머지 세션을 원래 순서대로 둔다. 입력 배열은 바꾸지 않는다.
 */
export function orderSessionsForRestore<T extends { readonly key: string }>(
  sessions: readonly T[],
  visibleKeys: readonly string[],
): readonly T[] {
  if (visibleKeys.length === 0) return [...sessions];
  const byKey = new Map(sessions.map((s) => [s.key, s] as const));
  const first: T[] = [];
  const taken = new Set<string>();
  for (const key of visibleKeys) {
    if (taken.has(key)) continue;
    const session = byKey.get(key);
    if (session === undefined) continue;
    taken.add(key);
    first.push(session);
  }
  const rest = sessions.filter((s) => !taken.has(s.key));
  return [...first, ...rest];
}


/**
 * TASK-207(DEC-276 · DEC-277 · Q-168·170): 메모리에서 정리할 때 남기는 가벼운 대화 껍데기.
 * - 항목(`items`, 최대 1000건의 본문·도구 출력)과 이전 기록 플래그(`hasMore`)만 비운다.
 * - 세션 상태(`state`)·모델·권한 모드·종료 여부는 남겨 사이드바 상태 점·작업 중 수 계산 같은 상태 추적이 끊기지 않게 한다.
 * - 저장소의 원본 기록은 건드리지 않는다. 다시 열면 `chat:open`(start:false)으로 복원한다.
 */
export function trimChatView(view: ChatView): ChatView {
  return {
    items: [],
    hasMore: false,
    lastSeq: view.lastSeq,
    state: view.state,
    openApprovals: [],
    usage: view.usage,
    activeTurnId: null,
    model: view.model,
    effort: view.effort,
    permissionMode: view.permissionMode,
    exited: view.exited,
  };
}
