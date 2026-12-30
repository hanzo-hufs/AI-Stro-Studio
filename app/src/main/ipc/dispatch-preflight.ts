import path from 'node:path';
import { evaluatePreflight, type watchHub } from '../hub-watcher';
import { AI_TO_CLI, type TaskIssuedEvent } from './auto-dispatch';
import { findTaskFile } from './dispatch-confirm';

/** DEC-74: D1 검증 결과를 P-4에 전달한다. 호출마다 최신 STATUS 스냅샷을 읽는다. */
export async function preflightWithContracts(
  runtime: { readonly project: { readonly dirPath: string }; readonly watcher: Pick<ReturnType<typeof watchHub>, 'snapshot' | 'checkContracts'> },
  event: TaskIssuedEvent,
  locateTask: typeof findTaskFile = findTaskFile,
): Promise<boolean> {
  const snapshot = runtime.watcher.snapshot();
  const task = snapshot?.tasks.find(entry => entry.event.taskId === event.taskId && entry.event.ai === event.ai);
  if (snapshot === undefined || task === undefined || snapshot.status === undefined) return false;
  const supersededBy = snapshot.tasks.find(entry => entry.supersedes === event.taskId)?.event.taskId ?? null;
  let contracts: Awaited<ReturnType<typeof runtime.watcher.checkContracts>> | undefined;
  if (task.event.dep === 'D1' && task.event.contracts.length > 0) {
    const located = await locateTask(runtime.project.dirPath, AI_TO_CLI[event.ai], event.taskId).catch(() => null);
    if (located === null) return false;
    contracts = await runtime.watcher.checkContracts(path.join(runtime.project.dirPath, located.relativePath)).catch(() => undefined);
  }
  return evaluatePreflight({ task, status: snapshot.status, supersededBy, ...(contracts !== undefined ? { contracts } : {}) }).eligible;
}

export function schedulePreflightRetry(attempt: number, reasons: readonly string[], retry: (attempt: number) => void): void {
  if (attempt < 3 && reasons.length === 1 && reasons[0] === 'preflight') {
    const timer = setTimeout(() => retry(attempt + 1), 5_000 * 3 ** attempt);
    timer.unref();
  }
}
