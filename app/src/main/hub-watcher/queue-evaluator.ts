import type { ContractCheck } from './contract-verifier';
import type { StatusBoard } from './plan-parser';
import type { ParsedTask } from './task-parser';
import type { DependencyGrade } from '../../../contracts/hub-events';

export interface PreflightInput {
  readonly task: ParsedTask;
  readonly status: StatusBoard;
  readonly supersededBy?: string | null;
  readonly revisionChanged?: boolean;
  readonly snapshotUnavailable?: boolean;
  readonly contracts?: readonly ContractCheck[];
}
type Preflight = { readonly eligible: true; readonly rule: null } |
  { readonly eligible: false; readonly rule: 'P-1' | 'P-2' | 'P-3' | 'P-4' | 'P-5' };

export function evaluatePreflight(input: PreflightInput): Preflight {
  const { task, status } = input;
  const matching = status.rows.filter((row) => row.id === task.event.taskId);
  if (input.revisionChanged || input.snapshotUnavailable || status.rev === null || matching.length !== 1) {
    return { eligible: false, rule: 'P-5' };
  }
  const row = matching[0]!;
  if (row.state !== '발행됨') return { eligible: false, rule: 'P-1' };
  if (input.supersededBy) return { eligible: false, rule: 'P-2' };
  if (row.ai !== task.event.ai) return { eligible: false, rule: 'P-5' };
  if (task.event.size === 'L' || (task.event.dep === 'D2' && !task.predecessors.length)
      || task.predecessors.some((id) => {
        const rows = status.rows.filter((candidate) => candidate.id === id);
        return rows.length !== 1 || rows[0]?.state !== '검수완료';
      })) return { eligible: false, rule: 'P-3' };
  if (task.event.dep === 'D1' && (!task.contractRefsValid || task.event.contracts.some((ref) => {
    const covered = input.contracts?.filter(({ event }) =>
      event.path === ref.path && event.version === ref.version && (!ref.id || event.id === ref.id));
    return covered?.length !== 1 || !covered[0]?.ok || covered[0].event.sha256 !== ref.sha256.toLowerCase();
  }))) return { eligible: false, rule: 'P-4' };
  return { eligible: true, rule: null };
}

export function checkpoint(input: PreflightInput) {
  const decision = evaluatePreflight(input);
  return { ...decision, action: decision.eligible ? 'continue' : 'finish_partial' } as const;
}

export function resumePolicy(input: { readonly finalized: boolean; readonly contractChanged: boolean }) {
  return input.finalized || input.contractChanged ? 'replace' : 'resume';
}

export function affectedTasks(
  sources: readonly string[],
  tasks: readonly { readonly id: string; readonly predecessors: readonly string[] }[],
  active: readonly string[],
) {
  const children = new Map<string, string[]>();
  for (const task of tasks) for (const id of task.predecessors) {
    const list = children.get(id);
    if (list) list.push(task.id);
    else children.set(id, [task.id]);
  }
  const holds = new Set(sources);
  for (const id of holds) for (const child of children.get(id) ?? []) holds.add(child);
  return { held: [...holds], awaitingCheckpoint: [...new Set(active.filter((id) => holds.has(id)))] };
}

export interface QueueInput {
  readonly bodyActive: number;
  readonly dependency: DependencyGrade;
  readonly contractFixed: boolean;
  readonly received: readonly string[];
  readonly diskFinalized: readonly string[];
  readonly closed: readonly string[];
  readonly busy: boolean;
  readonly exceptionEligible: boolean;
  readonly exceptionUsed: boolean;
}

export function evaluateQueue(input: QueueInput) {
  const closed = new Set(input.closed);
  const pending = new Set([...input.received, ...input.diskFinalized].filter((id) => !closed.has(id)));
  const atBodyCap = input.bodyActive >= 2;
  const atReviewCap = pending.size >= 3;
  const invalidSlot = input.bodyActive > 0 && (input.dependency === 'D2' || (input.dependency === 'D1' && !input.contractFixed));
  const canUseException = input.exceptionEligible && !input.exceptionUsed && input.bodyActive <= 2 && pending.size <= 3;
  const usesException = !invalidSlot && (atBodyCap || atReviewCap) && canUseException;
  const issueRule = invalidSlot ? 'Q-2' : usesException ? null : atBodyCap ? 'Q-1' : atReviewCap ? 'Q-3' : null;
  return { pendingReviews: pending.size, canIssue: issueRule === null, issueRule, usesException,
    canStart: !input.busy, startRule: input.busy ? 'Q-4' : null };
}
