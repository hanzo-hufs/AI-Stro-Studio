import { setTimeout as delay } from 'node:timers/promises';
import type { NormalizedChatEvent } from '../../../contracts/protocol-engine';
import {
  CONSERVATIVE_EXPECTED_DURATION_MS, formatWatcherReportForHead, inspectSuspectedDeadlock,
} from './deadlock-ai-watcher';
import type { DeepSeekTelemetryEvent } from './deadlock-telemetry';

interface WatchedTurn {
  readonly projectId: string;
  readonly sessionId: string;
  readonly taskId: string;
  readonly size?: 'S' | 'M' | 'L';
}

interface PendingTurn {
  readonly turn: WatchedTurn;
  readonly turnId: string;
  readonly abort: AbortController;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly telemetry: DeepSeekTelemetryEvent[];
  readonly startedAt: number;
  textUpdates: number;
  interrupted?: boolean;
}

export function createDeepSeekTurnMonitor(deps: {
  watch: typeof inspectSuspectedDeadlock;
  watcherOptions: () => Parameters<typeof inspectSuspectedDeadlock>[1];
  isActive: (turn: WatchedTurn) => boolean;
  interrupt: (sessionId: string) => Promise<boolean>;
  brief: (turn: WatchedTurn, text: string) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const turns = new Map<string, PendingTurn>();
  let stopGeneration = 0;

  function end(sessionId: string): void {
    const pending = turns.get(sessionId);
    if (pending === undefined) return;
    turns.delete(sessionId);
    clearTimeout(pending.timer);
    pending.abort.abort();
  }

  async function check(pending: PendingTurn, expectedDurationMs: number): Promise<void> {
    const { turn, abort, telemetry } = pending;
    if (abort.signal.aborted || !deps.isActive(turn)) return;
    const generation = stopGeneration;
    try {
      const result = await deps.watch({
        taskId: turn.taskId, targetCli: 'deepseek', expectedDurationMs,
        elapsedMs: Date.now() - pending.startedAt, recentTelemetry: telemetry.slice(),
        recentTranscriptSummary: `현재 턴의 응답 텍스트 갱신 ${pending.textUpdates}회`,
        workspaceDirtySummary: '작업 트리 상태 미수집',
      }, { ...deps.watcherOptions(), signal: abort.signal });
      if (abort.signal.aborted || !deps.isActive(turn)) return;
      let action = '';
      if (result.verdict === 'deadlocked') {
        let interrupted = false;
        try {
          if (await deps.interrupt(turn.sessionId)) {
            await delay(5_000, undefined, { signal: abort.signal, ref: false }).catch(() => undefined);
            interrupted = pending.interrupted === true;
          }
        } catch (error) {
          deps.onError(error);
        }
        action = interrupted
          ? '\n턴 중단 완료. 타 부서 이관을 권고합니다.'
          : '\n중단 여부를 확인한 뒤 타 부서 이관을 검토해 주세요.';
      }
      if (generation === stopGeneration && deps.isActive(turn)) {
        await deps.brief(turn, formatWatcherReportForHead(result) + action);
      }
    } catch (error) {
      if (!abort.signal.aborted) deps.onError(error);
    }
  }

  return {
    start(turn: WatchedTurn, turnId: string): void {
      if (!deps.isActive(turn) || turns.get(turn.sessionId)?.turnId === turnId) return;
      end(turn.sessionId);
      const expectedDurationMs = turn.size === undefined ? 15 * 60_000 : CONSERVATIVE_EXPECTED_DURATION_MS[turn.size];
      const startedAt = Date.now();
      const abort = new AbortController();
      const timer = setTimeout(() => void check(pending, expectedDurationMs), expectedDurationMs);
      timer.unref?.();
      const pending: PendingTurn = { turn, turnId, abort, timer, startedAt, telemetry: [{ type: 'turn.start' }], textUpdates: 0 };
      turns.set(turn.sessionId, pending);
    },
    observe(sessionId: string, event: NormalizedChatEvent): void {
      const pending = turns.get(sessionId);
      if (pending === undefined) return;
      if (event.type === 'session.exited' || event.type === 'turn.completed' || event.type === 'turn.error') {
        if ('turnId' in event && event.turnId !== null && event.turnId !== pending.turnId) return;
        pending.interrupted = event.type === 'turn.completed' && event.stopReason === 'interrupted';
        end(sessionId);
        return;
      }
      if (!('turnId' in event) || event.turnId !== pending.turnId) return;
      if (event.type === 'text.delta') pending.textUpdates += 1;
      if (event.type === 'tool.started' || event.type === 'tool.completed') {
        pending.telemetry.push({
          type: event.type === 'tool.started' ? 'tool.call' : 'tool.done',
          reason: event.type === 'tool.started' ? event.kind : event.status,
          elapsedMs: Math.max(0, Date.now() - pending.startedAt),
        });
        if (pending.telemetry.length > 60) pending.telemetry.shift();
      }
    },
    end,
    closeProject(projectId: string): void {
      for (const [sessionId, pending] of turns) if (pending.turn.projectId === projectId) end(sessionId);
    },
    stop(): void {
      stopGeneration += 1;
      for (const sessionId of turns.keys()) end(sessionId);
    },
  };
}
