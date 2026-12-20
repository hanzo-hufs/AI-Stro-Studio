import type { ReportState, SessionState } from '../../../contracts/hub-events';
import type { TurnOrigin } from '../../../contracts/protocol-engine';
import type { Tone } from './readable';
import { hasDoneEvidence, type Ledger } from './report-ledger';

export type TaskLifecyclePhase = 'working' | 'report-done-awaiting-head' | 'report-malformed' | 'idle';

export interface TaskLifecycleStatus {
  readonly phase: TaskLifecyclePhase;
  readonly taskId: string | null;
}

export interface TaskTimelineMessage {
  readonly origin: TurnOrigin;
  readonly text: string;
}

export interface TaskReportSnapshot {
  readonly state: ReportState;
  readonly observedAt: number;
}

export interface TaskLifecycleInput {
  readonly timelines: Readonly<Record<string, readonly TaskTimelineMessage[]>>;
  readonly reports: Readonly<Record<string, TaskReportSnapshot>>;
  readonly headReviewQueuedTaskIds: readonly string[];
  readonly headQueueMessages: readonly string[];
  readonly headSessionKey: string | null;
  readonly now: number;
}

export interface TaskLifecycleResult {
  readonly bySession: Readonly<Record<string, TaskLifecycleStatus>>;
  readonly startedTaskIds: readonly string[];
}

export interface TaskLifecycleChip {
  readonly label: string;
  readonly tone: Tone;
}

export const HEAD_REVIEW_WAIT_MS = 30_000;

const TASK_START_PATTERN = /(?:^|[^A-Z0-9])(TASK-\d{3}(?:-(?:R|H)\d+)?)\s+(?:진행해|시작해|수행해)(?:\s*\(우회 배정:[^\r\n)]*\))?/g;
const HEAD_REVIEW_PATTERN = /(?:^|[^A-Z0-9])(TASK-\d{3}(?:-(?:R|H)\d+)?)\s+보고\s+확인해/g;
const TASK_START_ORIGINS: ReadonlySet<TurnOrigin> = new Set(['user', 'chain']);
const VISIBLE_SESSION_STATES: ReadonlySet<SessionState> = new Set([
  'AWAITING_USER_TUI',
  'SWITCHING_MODEL',
  'PAUSED',
  'EXITED',
]);

export function taskStartIds(text: string): string[] {
  return [...text.matchAll(new RegExp(TASK_START_PATTERN.source, 'g'))].map((match) => match[1]!);
}

function headReviewIds(text: string): string[] {
  return [...text.matchAll(new RegExp(HEAD_REVIEW_PATTERN.source, 'g'))].map((match) => match[1]!);
}

function hasHeadEvidence(taskId: string, input: TaskLifecycleInput, eventEvidence: ReadonlySet<string>): boolean {
  if (eventEvidence.has(taskId)) return true;
  if (input.headQueueMessages.some((text) => headReviewIds(text).includes(taskId))) return true;
  const headMessages = input.headSessionKey === null ? [] : input.timelines[input.headSessionKey] ?? [];
  return headMessages.some((message) =>
    TASK_START_ORIGINS.has(message.origin) && headReviewIds(message.text).includes(taskId));
}

function statusFor(taskId: string, input: TaskLifecycleInput, eventEvidence: ReadonlySet<string>): TaskLifecycleStatus {
  const report = input.reports[taskId];
  if (report?.state === 'MALFORMED') return { phase: 'report-malformed', taskId };
  if (report?.state === 'COMPLETE') {
    if (hasHeadEvidence(taskId, input, eventEvidence)) return { phase: 'idle', taskId };
    if (input.now - report.observedAt >= HEAD_REVIEW_WAIT_MS) return { phase: 'report-done-awaiting-head', taskId };
  }
  return { phase: 'working', taskId };
}

/** 현재 타임라인과 허브 증거만으로 결과를 재구성하므로 같은 입력에 대해 항상 같은 결과를 낸다. */
export function deriveTaskLifecycle(input: TaskLifecycleInput): TaskLifecycleResult {
  const eventEvidence = new Set(input.headReviewQueuedTaskIds);
  const startedTaskIds = new Set<string>();
  const bySession: Record<string, TaskLifecycleStatus> = {};

  for (const [sessionKey, messages] of Object.entries(input.timelines)) {
    let latestTaskId: string | null = null;
    for (const message of messages) {
      if (!TASK_START_ORIGINS.has(message.origin)) continue;
      const taskIds = taskStartIds(message.text);
      for (const taskId of taskIds) startedTaskIds.add(taskId);
      if (taskIds.length > 0) latestTaskId = taskIds[taskIds.length - 1]!;
    }
    bySession[sessionKey] = latestTaskId === null
      ? { phase: 'idle', taskId: null }
      : statusFor(latestTaskId, input, eventEvidence);
  }

  return { bySession, startedTaskIds: [...startedTaskIds] };
}

/** 타임라인에서 가장 마지막으로 시작된 지시서(`TASK-XXX 진행해`, 사용자·체인 입력만). 없으면 null. */
export function latestStartedTaskId(messages: readonly TaskTimelineMessage[]): string | null {
  let latest: string | null = null;
  for (const message of messages) {
    if (!TASK_START_ORIGINS.has(message.origin)) continue;
    const ids = taskStartIds(message.text);
    if (ids.length > 0) latest = ids[ids.length - 1]!;
  }
  return latest;
}

/**
 * 대화 항목에서 마지막 지시서 시작 메시지만 뒤에서부터 찾아 돌려준다(없으면 빈 배열).
 * 스트리밍 중에는 항목이 계속 늘어나므로 전체 사용자 메시지에 정규식을 돌리지 않고, 마지막 시작 메시지를 찾는 즉시 멈춘다.
 */
export function lastTaskStartMessages(items: readonly { readonly kind: string; readonly origin?: TurnOrigin; readonly text?: string }[]): TaskTimelineMessage[] {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item?.kind !== 'user' || item.origin === undefined || item.text === undefined) continue;
    if (!TASK_START_ORIGINS.has(item.origin)) continue;
    if (taskStartIds(item.text).length > 0) return [{ origin: item.origin, text: item.text }];
  }
  return [];
}

export interface BodyDoneInput {
  readonly bodies: readonly { readonly key: string }[];
  readonly timelines: Readonly<Record<string, readonly TaskTimelineMessage[]>>;
  readonly sessionStates: Readonly<Record<string, SessionState | undefined>>;
  readonly ledger: Ledger;
}

export interface BodyDone {
  readonly taskId: string;
}

/** 지금 일하고 있다고 볼 세션 상태. 이 상태가 아니면(유휴 · 아직 시작 전 · 종료) 쉬는 중이다. */
const WORKING_SESSION_STATES: ReadonlySet<SessionState> = new Set(['BUSY', 'STARTING', 'AWAITING_USER_TUI', 'SWITCHING_MODEL', 'PAUSED']);

/**
 * 오피스의 지속 `완료` 배지(TASK-063): Body가 쉬고 있고, 그 Body가 **마지막으로 받은 지시서**의 보고가 끝났으면 그 작업 번호.
 * - 앱 재시작 직후에는 세션이 아직 없어 상태가 비어 있지만(일하는 중이 아님) 저장된 대화에서 마지막 지시서를 읽어 다시 계산한다.
 * - 새 지시서가 배정되면 그 지시서가 마지막이 되므로(보고 미완료) 이전 배지는 저절로 사라진다.
 */
export function deriveBodyDone(input: BodyDoneInput): Readonly<Record<string, BodyDone>> {
  const out: Record<string, BodyDone> = {};
  for (const { key } of input.bodies) {
    const state = input.sessionStates[key];
    if (state !== undefined && WORKING_SESSION_STATES.has(state)) continue;
    const taskId = latestStartedTaskId(input.timelines[key] ?? []);
    if (taskId === null || !hasDoneEvidence(input.ledger[taskId])) continue;
    out[key] = { taskId };
  }
  return out;
}

/**
 * 작업 번호 + 한 줄 요약을 `TASK-NNN · 요약` 형태로 합친다(TASK-152 · DEC-230). 요약이 없거나 비어 있으면 `TASK-NNN`만(빈 구분자 `· ` 노출 금지).
 */
export function taskWithTitle(taskId: string, title: string | null | undefined): string {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  return trimmed === '' ? taskId : `${taskId} · ${trimmed}`;
}

/**
 * 봇 클릭 인스펙터의 작업 한 줄: 처리 중이면 `TASK-NNN · 요약 처리 중`, 보고 완료 대기·형식 오류·최근 완료도 상태에 맞는 라벨로 만든다.
 * 작업이 없으면 null.
 */
export function formatBotTaskLine(status: TaskLifecycleStatus | undefined, title: string | null | undefined): string | null {
  if (!status || status.taskId === null) return null;
  const head = taskWithTitle(status.taskId, title);
  switch (status.phase) {
    case 'working': return `${head} 처리 중`;
    case 'report-done-awaiting-head': return `${head} 보고 완료 · Head 전달 대기`;
    case 'report-malformed': return `${head} 보고서 형식 확인 필요`;
    case 'idle': return `최근 완료: ${head}`;
  }
}

export function taskLifecycleChip(
  status: TaskLifecycleStatus | undefined,
  sessionState: SessionState | undefined,
  fallback: { readonly label: string; readonly tone: Tone } | null,
): TaskLifecycleChip | null {
  if (!status || status.phase === 'idle' || status.taskId === null) return null;
  if (status.phase === 'report-done-awaiting-head') return { label: '보고 완료 · Head 전달 대기', tone: 'warn' };
  if (status.phase === 'report-malformed') return { label: '보고서 형식 오류', tone: 'warn' };
  if (sessionState && VISIBLE_SESSION_STATES.has(sessionState)) {
    return { label: `${status.taskId} · ${fallback?.label ?? '상태 확인 중'}`, tone: fallback?.tone ?? 'muted' };
  }
  return { label: `작업 중 · ${status.taskId}`, tone: 'run' };
}
