/**
 * TASK-234: 종료 때 Body 스냅샷의 빈 작업 ID를 배정 기록으로 보완한다.
 * 우선순위: 세션 스냅샷 → 허브 대기열 → dispatch-ledger → auto-dispatch 감사. 닫힌 작업은 건너뛴다.
 */
import { taskIdPattern } from '../hub-watcher/markdown';

export type TaskIdSource = 'session' | 'queue' | 'dispatch-ledger' | 'audit' | 'unknown';

export interface ResumeEvidenceRow {
  readonly taskId: string;
  readonly ai?: string;
  readonly roleKey?: string;
  readonly at?: string;
}

export interface ResumeEvidence {
  readonly ledger: readonly ResumeEvidenceRow[];
  readonly auditAccepted: readonly ResumeEvidenceRow[];
  readonly queued: readonly ResumeEvidenceRow[];
  readonly closed: ReadonlySet<string>;
}

export interface ResolvedTaskId {
  readonly taskId: string | null;
  readonly source: TaskIdSource;
  readonly reason: string;
}

export const EMPTY_RESUME_EVIDENCE: ResumeEvidence = { ledger: [], auditAccepted: [], queued: [], closed: new Set() };

export function validResumeTaskId(id: string | null | undefined): id is string {
  return id !== null && id !== undefined && taskIdPattern.test(id);
}

/** 세션 CLI(`agy`)와 허브 AI(`gemini`)를 같은 담당으로 본다. */
export function normalizeResumeAi(value: string): string {
  const ai = value.trim().toLowerCase();
  if (ai === 'agy' || ai === 'gemini') return 'gemini';
  return ai;
}

function open(id: string, closed: ReadonlySet<string>): boolean {
  return validResumeTaskId(id) && !closed.has(id);
}

function latest(rows: readonly ResumeEvidenceRow[], closed: ReadonlySet<string>): ResumeEvidenceRow | undefined {
  let best: ResumeEvidenceRow | undefined;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (!open(row.taskId, closed)) continue;
    const at = row.at === undefined ? 0 : Date.parse(row.at);
    const stamp = Number.isFinite(at) ? at : 0;
    if (best === undefined || stamp >= bestAt) {
      best = row;
      bestAt = stamp;
    }
  }
  return best;
}

export function resolveInterruptedTaskId(input: {
  readonly sessionTaskId: string | null;
  readonly ai: string;
  readonly roleKey?: string;
  readonly evidence: ResumeEvidence;
}): ResolvedTaskId {
  const { evidence } = input;
  if (validResumeTaskId(input.sessionTaskId) && open(input.sessionTaskId, evidence.closed)) {
    return { taskId: input.sessionTaskId, source: 'session', reason: 'session' };
  }
  const roleKey = input.roleKey;
  if (roleKey) {
    const queued = latest(evidence.queued.filter(row => row.roleKey === roleKey), evidence.closed);
    if (queued) return { taskId: queued.taskId, source: 'queue', reason: 'queue' };
  }
  const ai = normalizeResumeAi(input.ai);
  const ledger = latest(evidence.ledger.filter(row => row.ai !== undefined && normalizeResumeAi(row.ai) === ai), evidence.closed);
  if (ledger) return { taskId: ledger.taskId, source: 'dispatch-ledger', reason: 'dispatch-ledger' };
  const audit = latest(evidence.auditAccepted, evidence.closed);
  if (audit) return { taskId: audit.taskId, source: 'audit', reason: 'audit' };
  if (input.sessionTaskId && !validResumeTaskId(input.sessionTaskId)) {
    return { taskId: null, source: 'unknown', reason: 'invalid-session-id' };
  }
  return { taskId: null, source: 'unknown', reason: evidence.ledger.length + evidence.auditAccepted.length + evidence.queued.length === 0 ? 'no-evidence' : 'all-closed' };
}
