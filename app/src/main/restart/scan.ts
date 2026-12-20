import type { AiId, ReportState, SessionState } from '../../../contracts/hub-events';
import { taskIdPattern } from '../hub-watcher/markdown';

export const RESTART_ITEM_TYPES = ['interruptedTurn', 'unfinishedReport', 'unassignedTask', 'parserRejected',
  'stalledQueue', 'revDrift', 'contextLost'] as const;
type ItemType = (typeof RESTART_ITEM_TYPES)[number];
const SESSION_STATES = ['STARTING', 'IDLE_PROMPT', 'BUSY', 'AWAITING_USER_TUI', 'SWITCHING_MODEL', 'PAUSED', 'EXITED'] as const;

type UnassignedReason = 'initial-scan-skipped' | 'preflight-exhausted' | 'preflight-unconfirmed' | 'rejected' | 'no-attempt';
type ItemStatus = UnassignedReason | SessionState | 'transcript-unconfirmed' | 'missing-complete-marker'
  | 'delivered-no-progress' | 'READ_FAILED' | 'session-unknown' | 'REV_DRIFT:STATUS' | 'REV_DRIFT:CONTRACTS' | 'not-resumed';
/** 전달 직후 재시작과 전달 후 끊김을 가르는 간격. 정체 배정(stalledQueue)과 같다. */
export const RECENT_DELIVERY_MS = 120_000;

export interface RestartItem {
  readonly type: ItemType;
  readonly status: ItemStatus;
  readonly taskId?: string;
  readonly role?: string;
}

export interface RestartTask { readonly id: string; readonly ai: AiId; readonly parsed: boolean; readonly role?: string }
export interface RestartSessionEvidence {
  readonly role: string;
  readonly lastInput?: { readonly taskId?: string; readonly ended: boolean };
  readonly dispatchedTasks: readonly string[];
  readonly resumed?: boolean;
}
export interface RestartDispatchEvidence {
  readonly taskId: string;
  readonly status: 'accepted' | 'skip' | 'preflight' | 'rejected';
  readonly at?: number;
}
export interface RestartScanInput {
  readonly statusRows: readonly { readonly id: string; readonly state: string }[];
  readonly tasks: readonly RestartTask[];
  readonly reports: ReadonlyMap<string, ReportState>;
  readonly dispatch: readonly RestartDispatchEvidence[];
  readonly sessions: readonly RestartSessionEvidence[];
  readonly queued: readonly { readonly taskId: string; readonly role: string; readonly queuedAt: number; readonly state: SessionState | null }[];
  readonly drift: ReadonlySet<'STATUS' | 'CONTRACTS'>;
  readonly now: number;
}

function validTask(id: string | undefined): id is string { return id !== undefined && taskIdPattern.test(id); }
function validRole(role: string | undefined): role is string { return role !== undefined && /^role-(?:0|[1-9]\d{0,3})$/.test(role); }

function latestAcceptedAt(dispatch: readonly RestartDispatchEvidence[], id: string): number | undefined {
  let latest: number | undefined;
  for (const row of dispatch) {
    if (row.status !== 'accepted' || row.taskId !== id || typeof row.at !== 'number' || !Number.isFinite(row.at)) continue;
    if (latest === undefined || row.at > latest) latest = row.at;
  }
  return latest;
}

function unassignedReason(attempts: readonly RestartDispatchEvidence[]): UnassignedReason {
  const effective = attempts.filter(attempt => attempt.status !== 'skip');
  const latest = effective.at(-1);
  if (latest?.status === 'preflight') {
    const lastFour = effective.slice(-4);
    return lastFour.length === 4 && lastFour.every(attempt => attempt.status === 'preflight') ? 'preflight-exhausted' : 'preflight-unconfirmed';
  }
  if (latest?.status === 'rejected') return 'rejected';
  return attempts.some(attempt => attempt.status === 'skip') ? 'initial-scan-skipped' : 'no-attempt';
}

export function scanRestart(input: RestartScanInput): RestartItem[] {
  const byKey = new Map<string, RestartItem>();
  function add(type: ItemType, status: ItemStatus, taskId?: string, role?: string): void {
    const item = { type, status, ...(validTask(taskId) ? { taskId } : {}), ...(validRole(role) ? { role } : {}) };
    byKey.set(JSON.stringify(item), item);
  }
  const state = new Map(input.statusRows.map(row => [row.id, row.state]));
  const closed = new Set(['검수완료', '취소됨', '대체됨']);
  const isClosed = (id: string) => {
    const status = state.get(id) ?? '';
    const report = input.reports.get(id) ?? 'ABSENT';
    return closed.has(status) || report === 'COMPLETE'
      || ((status === '보고수신' || status === '보완필요') && report !== 'ABSENT');
  };
  const accepted = new Set(input.dispatch.filter(row => row.status === 'accepted').map(row => row.taskId));
  const delivered = new Map<string, string>();
  for (const session of input.sessions) {
    if (!validRole(session.role)) continue;
    if (session.lastInput && !session.lastInput.ended && (session.lastInput.taskId === undefined || !isClosed(session.lastInput.taskId))) {
      add('interruptedTurn', 'transcript-unconfirmed', session.lastInput.taskId, session.role);
    }
    if (session.resumed === false) add('contextLost', 'not-resumed', undefined, session.role);
    for (const id of session.dispatchedTasks) if (validTask(id)) delivered.set(id, session.role);
  }
  const queuedTasks = new Set(input.queued.map(item => item.taskId));
  const taskIds = new Set(input.tasks.map(item => item.id));
  for (const item of input.queued) {
    if (validTask(item.taskId) && !isClosed(item.taskId) && validRole(item.role) && Number.isFinite(item.queuedAt) && input.now - item.queuedAt >= 120_000) {
      add('stalledQueue', item.state && SESSION_STATES.some(state => state === item.state) ? item.state : 'session-unknown', item.taskId, item.role);
    }
  }
  for (const task of input.tasks) {
    if (!validTask(task.id) || isClosed(task.id)) continue;
    if (!task.parsed) { add('parserRejected', 'READ_FAILED', task.id, task.role); continue; }
    const report = input.reports.get(task.id) ?? 'ABSENT';
    if (accepted.has(task.id) || delivered.has(task.id)) {
      const board = state.get(task.id) ?? '';
      if (report !== 'ABSENT' || ['진행중', '진행 중', '착수'].includes(board)) {
        add('unfinishedReport', 'missing-complete-marker', task.id, delivered.get(task.id) ?? task.role);
      } else if (board === '발행됨' && !queuedTasks.has(task.id)) {
        const acceptedAt = latestAcceptedAt(input.dispatch, task.id);
        if (acceptedAt === undefined || input.now - acceptedAt >= RECENT_DELIVERY_MS) {
          add('unfinishedReport', 'delivered-no-progress', task.id, delivered.get(task.id) ?? task.role);
        }
      }
    } else if (state.get(task.id) === '발행됨' && report === 'ABSENT' && !queuedTasks.has(task.id)) {
      add('unassignedTask', unassignedReason(input.dispatch.filter(row => row.taskId === task.id)), task.id, task.role);
    }
  }
  for (const row of input.statusRows) if (validTask(row.id) && row.state === '발행됨' && !taskIds.has(row.id)
    && !input.reports.has(row.id) && !queuedTasks.has(row.id) && !accepted.has(row.id) && !delivered.has(row.id)) {
    add('unassignedTask', unassignedReason(input.dispatch.filter(attempt => attempt.taskId === row.id)), row.id);
  }
  for (const doc of ['STATUS', 'CONTRACTS'] as const) if (input.drift.has(doc)) add('revDrift', `REV_DRIFT:${doc}`);
  return [...byKey.values()].sort((a, b) => a.type.localeCompare(b.type) || (a.taskId ?? '').localeCompare(b.taskId ?? '')
    || (a.role ?? '').localeCompare(b.role ?? '') || a.status.localeCompare(b.status));
}
