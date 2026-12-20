/**
 * TASK-234: Head `RESUME-TASKS` 마커를 기존 배정 경로용 작업 목록으로 바꾼다.
 * 실제 `dispatchQueue.submit`은 호출부가 맡고, 여기서는 허용 목록·닫힘·중복만 걸러 감사한다.
 */
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { selectBodyIndex } from '../ipc/auto-dispatch';
import { normalizeSelection } from '../ipc/model-ids';
import type { ResumeTarget } from '../restart/resume-targets';
import { evaluateResumeMarker, type ResumeMarkerSource } from './resume-marker';

export interface ResumeDispatchJob {
  readonly projectId: string;
  readonly taskId: string;
  readonly roleKey: string;
  readonly cli: CliId;
  readonly selection: ModelSelection;
}

export interface ResumeAuditRow {
  readonly action: 'resume-dispatch' | 'resume-rejected';
  readonly projectId: string;
  readonly taskId: string;
  readonly ok: boolean;
  readonly reasons: string;
}

const CLIS = new Set<string>(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);

export function resumeCliId(ai: string): CliId | null {
  const value = ai.trim().toLowerCase();
  if (value === 'gemini') return 'agy';
  return CLIS.has(value) ? value as CliId : null;
}

export function planResumeBody(input: {
  readonly ai: string;
  readonly dept: string;
  readonly roles: readonly ProjectRoleSpec[];
}): { readonly roleKey: string; readonly cli: CliId; readonly selection: ModelSelection } | { readonly error: string } {
  const cli = resumeCliId(input.ai);
  if (cli === null) return { error: 'unknown-ai' };
  const { index } = selectBodyIndex(input.roles, cli, input.dept);
  const role = index < 0 ? undefined : input.roles[index];
  if (role === undefined) return { error: 'no-body-role' };
  try {
    const selection = normalizeSelection(cli, { model: role.model, effort: role.effort === '' ? null : role.effort });
    if (selection === null) return { error: 'model-unresolved' };
    return { roleKey: `role-${index}`, cli, selection };
  } catch {
    return { error: 'model-unresolved' };
  }
}

function markerSource(rank: string): ResumeMarkerSource {
  return rank === 'Head' ? 'head-assistant' : 'body-assistant';
}

/** 허용 목록에 있는 작업만 1회 배정 대상으로 모은다. 거부 줄은 즉시 감사한다. */
export function collectResumeDispatchJobs(input: {
  readonly rank: string;
  readonly projectId: string;
  readonly text: string;
  readonly allowed: ReadonlyMap<string, ResumeTarget>;
  readonly already: Set<string>;
  readonly closed: ReadonlySet<string>;
  readonly roles: readonly ProjectRoleSpec[];
  readonly audit: (row: ResumeAuditRow) => void;
}): readonly ResumeDispatchJob[] {
  const decisions = evaluateResumeMarker({
    source: markerSource(input.rank),
    text: input.text,
    allowed: new Set(input.allowed.keys()),
    already: input.already,
    closed: input.closed,
  });
  const jobs: ResumeDispatchJob[] = [];
  for (const decision of decisions) {
    const reject = (reasons: string): void => {
      input.audit({ action: 'resume-rejected', projectId: input.projectId, taskId: decision.taskId, ok: false, reasons });
    };
    if (!decision.ok) {
      reject(decision.reason);
      continue;
    }
    input.already.add(decision.taskId);
    const target = input.allowed.get(decision.taskId);
    if (target === undefined) {
      reject('not-in-list');
      continue;
    }
    const plan = planResumeBody({ ai: target.ai, dept: target.dept, roles: input.roles });
    if ('error' in plan) {
      reject(plan.error);
      continue;
    }
    jobs.push({ projectId: input.projectId, taskId: decision.taskId, roleKey: plan.roleKey, cli: plan.cli, selection: plan.selection });
  }
  return jobs;
}

/** TASK-324: Body가 STARTING/BUSY일 때 3초·8초 뒤 최대 2회 재시도. */
export const RESUME_RETRY_DELAYS_MS = [3_000, 8_000] as const;

export function isResumeBusyOutcome(outcome: string): boolean {
  return outcome === 'busy';
}

export interface ResumeSubmitAttempt {
  readonly ok: boolean;
  readonly outcome: string;
}

/** 제출이 거절·예외이면 `already`에서 빼고, busy면 지연 후 재시도한다. */
export async function runResumeDispatchSubmissions(input: {
  readonly jobs: readonly ResumeDispatchJob[];
  readonly already: Set<string>;
  readonly submit: (job: ResumeDispatchJob) => Promise<ResumeSubmitAttempt>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly delays?: readonly number[];
  readonly onAttempt: (job: ResumeDispatchJob, attempt: ResumeSubmitAttempt) => void;
  readonly onFinalFailure: (job: ResumeDispatchJob, outcome: string) => void;
}): Promise<void> {
  const delays = input.delays ?? RESUME_RETRY_DELAYS_MS;
  const maxAttempts = delays.length + 1;
  for (const job of input.jobs) {
    let lastOutcome = 'submit-failed';
    let succeeded = false;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const result = await input.submit(job);
        input.onAttempt(job, result);
        lastOutcome = result.outcome;
        if (result.ok) {
          succeeded = true;
          break;
        }
        if (!isResumeBusyOutcome(result.outcome) || attempt === maxAttempts - 1) break;
        await input.sleep(delays[attempt]!);
      } catch {
        lastOutcome = 'submit-failed';
        input.onAttempt(job, { ok: false, outcome: 'submit-failed' });
        break;
      }
    }
    if (!succeeded) {
      input.already.delete(job.taskId);
      input.onFinalFailure(job, lastOutcome);
    }
  }
}
