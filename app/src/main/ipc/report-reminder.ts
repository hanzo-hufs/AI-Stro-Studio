import type { SessionState } from '../../../contracts/hub-events';
import type { TurnOrigin } from '../../../contracts/protocol-engine';

export const REPORT_REMINDER_IDLE_MS = 10 * 60_000;
const TASK_TRIGGER = /^(TASK-\d{3}(?:-(?:R|H)\d+)?)\s+(?:진행해|시작해|수행해)$/;

interface PendingReport {
  readonly projectId: string;
  readonly taskId: string;
  timer?: ReturnType<typeof setTimeout>;
}

export function createReportReminder(deps: {
  readonly isStopped: () => boolean;
  readonly isIdle: (sessionId: string) => boolean;
  readonly isComplete: (projectId: string, taskId: string) => boolean;
  readonly send: (sessionId: string, text: string) => void;
}) {
  const pending = new Map<string, PendingReport>();
  const reminded = new Map<string, Set<string>>();

  function cancel(sessionId: string): void {
    clearTimeout(pending.get(sessionId)?.timer);
    pending.delete(sessionId);
  }

  return {
    onInput(projectId: string, sessionId: string, text: string, origin: TurnOrigin): void {
      const taskId = TASK_TRIGGER.exec(text.trim())?.[1];
      if (origin === 'user' || taskId !== undefined) cancel(sessionId);
      if (taskId !== undefined && !reminded.get(projectId)?.has(taskId) && !deps.isComplete(projectId, taskId)) {
        pending.set(sessionId, { projectId, taskId });
      }
    },
    onState(sessionId: string, state: SessionState): void {
      const work = pending.get(sessionId);
      if (work === undefined) return;
      clearTimeout(work.timer);
      if (state === 'EXITED') cancel(sessionId);
      if (state !== 'IDLE_PROMPT') return;
      work.timer = setTimeout(() => {
        cancel(sessionId);
        if (deps.isStopped() || !deps.isIdle(sessionId) || deps.isComplete(work.projectId, work.taskId)) return;
        const sent = reminded.get(work.projectId) ?? new Set<string>();
        if (sent.has(work.taskId)) return;
        sent.add(work.taskId);
        reminded.set(work.projectId, sent);
        deps.send(sessionId, `${work.taskId} 보고서 작성을 마무리해 주세요. 완료 마커까지 기록되어야 Head에게 전달됩니다.`);
      }, REPORT_REMINDER_IDLE_MS);
      work.timer.unref();
    },
    complete(projectId: string, taskId: string): void {
      for (const [id, work] of pending) if (work.projectId === projectId && work.taskId === taskId) cancel(id);
    },
    forgetProject(projectId: string): void {
      for (const [id, work] of pending) if (work.projectId === projectId) cancel(id);
      reminded.delete(projectId);
    },
    clearProject(projectId: string): void {
      for (const [id, work] of pending) if (work.projectId === projectId) cancel(id);
      reminded.delete(projectId);
    },
    dispose(): void {
      for (const id of pending.keys()) cancel(id);
      reminded.clear();
    },
  };
}
