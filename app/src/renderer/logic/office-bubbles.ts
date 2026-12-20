/**
 * DEC-48(B-3) 2D 오피스 완료 말풍선: 어느 봇 위에 띄울지와 12초 수명(시각 기반 순수 함수).
 */

import type { CliId } from '../../../contracts/cli-adapter';

export const REPORT_BUBBLE_TTL_MS = 12_000;
const SEEN_LIMIT = 200;

/**
 * 프로젝트를 열거나 앱을 켠 직후, 허브 워처가 이미 끝난 보고서를 다시 읽어 `report.state`로 재생하는 시간(메인의 초기 스캔 창과 같다).
 * 이 안에서 처음 알게 된 작업의 완료는 "방금 끝남"이 아니라 재생이라 말풍선을 만들지 않는다(지속 `완료` 배지는 따로 계산).
 */
export const INITIAL_REPLAY_WINDOW_MS = 10_000;

/**
 * 완료 신호가 재생(초기 스캔)인지. 구독을 시작하기 *전부터* 알고 있던 작업의 완료는 진짜 이벤트다.
 * 재생은 `SETTLING`을 먼저 내보내므로 "직전 상태가 있었는가"가 아니라 "구독 전에 알았는가"로 가린다.
 */
export function isReplayedReport(input: { readonly priorFirstSeenAt: number | null; readonly subscribedAt: number; readonly now: number }): boolean {
  if (input.now - input.subscribedAt > INITIAL_REPLAY_WINDOW_MS) return false;
  return input.priorFirstSeenAt === null || input.priorFirstSeenAt >= input.subscribedAt;
}

/** Body별로 마지막에 받은 지시서(타임라인에서 읽음). 같은 CLI Body가 여럿일 때 말풍선 주인을 정한다. */
export interface BubbleOwnerHint {
  readonly key: string;
  readonly latestTaskId: string | null;
}

/**
 * `hub:event`에는 부서가 없어 같은 CLI의 첫 Body로 가는 말풍선을, 그 작업을 실제로 받은 Body로 옮긴다.
 * 주인을 알 수 없으면(타임라인에 없음) 그대로 둔다.
 */
export function retargetBubbles(bubbles: readonly ReportBubble[], owners: readonly BubbleOwnerHint[]): readonly ReportBubble[] {
  let changed = false;
  const next = bubbles.map((bubble) => {
    if (bubble.taskId === null) return bubble;
    const owner = owners.find((o) => o.latestTaskId === bubble.taskId);
    if (owner === undefined || owner.key === bubble.botKey) return bubble;
    changed = true;
    return { ...bubble, botKey: owner.key };
  });
  return changed ? next : bubbles;
}

export interface BubbleTarget {
  readonly key: string;
  readonly rank: 'Head' | 'Body';
  readonly cli: CliId;
  readonly dept: string;
}

/** 완료 보고 신호. hub:event에는 부서가 없어 `dept`가 null이다. */
export interface ReportSignal {
  readonly cli: CliId;
  readonly dept: string | null;
  readonly taskId: string | null;
}

export interface ReportBubble {
  readonly key: string;
  readonly botKey: string;
  readonly taskId: string | null;
  readonly expiresAt: number;
}

export interface BubbleState {
  readonly bubbles: readonly ReportBubble[];
  /** 이미 띄운 보고서(`cli:taskId`). 감시기가 같은 보고서를 다시 읽어도 되살리지 않는다. */
  readonly seen: readonly string[];
}

export const EMPTY_BUBBLES: BubbleState = { bubbles: [], seen: [] };

export function targetBotKey(signal: ReportSignal, targets: readonly BubbleTarget[]): string | null {
  const sameCli = targets.filter((t) => t.cli === signal.cli);
  const exact = sameCli.find((t) => t.dept === signal.dept);
  return (exact ?? sameCli.find((t) => t.rank === 'Body') ?? sameCli[0])?.key ?? null;
}

export function receiveReport(state: BubbleState, signal: ReportSignal, targets: readonly BubbleTarget[], now: number): BubbleState {
  const botKey = targetBotKey(signal, targets);
  // 아직 세션이 없으면 기록하지 않아, 다음 신호에서 다시 시도할 수 있다.
  if (botKey === null) return state;
  const key = `${signal.cli}:${signal.taskId ?? botKey}`;
  const live = state.bubbles.find((b) => b.key === key && b.expiresAt > now);
  if (live) {
    // 부서를 아는 신호가 뒤에 오면 정확한 봇으로 옮긴다(남은 시간은 그대로).
    if (signal.dept === null || live.botKey === botKey) return state;
    return { ...state, bubbles: state.bubbles.map((b) => (b === live ? { ...b, botKey } : b)) };
  }
  if (signal.taskId !== null && state.seen.includes(key)) return state;
  const bubble: ReportBubble = { key, botKey, taskId: signal.taskId, expiresAt: now + REPORT_BUBBLE_TTL_MS };
  return {
    bubbles: [...state.bubbles.filter((b) => b.botKey !== botKey && b.expiresAt > now), bubble],
    seen: signal.taskId === null ? state.seen : [...state.seen, key].slice(-SEEN_LIMIT),
  };
}

export type ProjectBubbles = Readonly<Record<string, BubbleState>>;

/** 프로젝트별로 따로 기록한다: 작업 번호가 같아도 섞이지 않고, 전환해도 `seen`이 남는다. */
export function receiveForProject(all: ProjectBubbles, projectId: string, signal: ReportSignal, targets: readonly BubbleTarget[], now: number): ProjectBubbles {
  const current = all[projectId] ?? EMPTY_BUBBLES;
  const next = receiveReport(current, signal, targets, now);
  return next === current ? all : { ...all, [projectId]: next };
}

/** 지난 말풍선을 지운다. 바뀐 것이 없으면 같은 객체를 돌려준다. */
export function expireBubbles(state: BubbleState, now: number): BubbleState {
  const bubbles = state.bubbles.filter((b) => b.expiresAt > now);
  return bubbles.length === state.bubbles.length ? state : { ...state, bubbles };
}

export function nextExpiry(state: BubbleState): number | null {
  return state.bubbles.length === 0 ? null : Math.min(...state.bubbles.map((b) => b.expiresAt));
}
