import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../shutdown/mask';

export interface DeepSeekTelemetryEvent {
  type: 'turn.start' | 'turn.end' | 'tool.call' | 'tool.done' | 'bridge.request' |
    'bridge.stream.gap' | 'bridge.args.repaired' | 'bridge.error' | 'session.exit' | 'watcher.verdict';
  sessionId?: string;
  turnId?: string;
  requestId?: string;
  toolName?: string;
  inputHash?: string;
  pendingTools?: readonly string[];
  reason?: string;
  elapsedMs?: number;
  consecutiveReadOnlyTools?: number;
  consecutiveDuplicateTools?: number;
  status?: number;
  gapMs?: number;
  repairs?: number;
  exitCode?: number | null;
}

export function redactDeepSeekDiagnostics(value: string): string {
  return redactSecrets(value).replace(/\bOLN[A-Za-z0-9_-]+/gi, '[비밀값 마스킹]');
}

function safeLabel(value: string | undefined): string | undefined {
  return value === undefined ? undefined : redactDeepSeekDiagnostics(value).slice(0, 160);
}

export function publishDeepSeekTelemetry(
  callback: ((event: DeepSeekTelemetryEvent) => void) | undefined,
  event: DeepSeekTelemetryEvent,
): void {
  try { callback?.(event); } catch { /* 진단 실패는 실행에 영향을 주지 않는다. */ }
}

export function createDeepSeekTelemetryStore({ dir, maxBytes = 2 * 1024 * 1024 }: { dir: string; maxBytes?: number }) {
  const current = path.join(dir, 'telemetry.jsonl');
  const previous = path.join(dir, 'telemetry.prev.jsonl');
  const record = (event: DeepSeekTelemetryEvent): void => {
    try {
      const line = JSON.stringify({
        at: new Date().toISOString(), type: event.type,
        sessionId: safeLabel(event.sessionId), turnId: safeLabel(event.turnId), requestId: safeLabel(event.requestId),
        toolName: safeLabel(event.toolName), inputHash: /^[a-f0-9]{64}$/.test(event.inputHash ?? '') ? event.inputHash : undefined,
        pendingTools: event.pendingTools?.slice(0, 60).map(safeLabel), reason: safeLabel(event.reason),
        elapsedMs: event.elapsedMs, consecutiveReadOnlyTools: event.consecutiveReadOnlyTools,
        consecutiveDuplicateTools: event.consecutiveDuplicateTools, status: event.status,
        gapMs: event.gapMs, repairs: event.repairs, exitCode: event.exitCode,
      }) + '\n';
      const bytes = Buffer.byteLength(line);
      if (bytes > maxBytes) return;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if ((statSync(current, { throwIfNoEntry: false })?.size ?? 0) + bytes > maxBytes) {
        rmSync(previous, { force: true });
        renameSync(current, previous);
      }
      appendFileSync(current, line, { mode: 0o600 });
    } catch { /* 진단 실패는 실행에 영향을 주지 않는다. */ }
  };
  const readRecentEvents = (limit = 60): (DeepSeekTelemetryEvent & { at: string })[] => {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    const read = (file: string) => {
      try {
        if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > maxBytes) return [];
        return readFileSync(file, 'utf8').split('\n').flatMap(line => {
          if (!line) return [];
          try { return [JSON.parse(line)]; } catch { return []; }
        });
      } catch { return []; }
    };
    const recent = read(current);
    return (recent.length < limit ? [...read(previous), ...recent] : recent).slice(-limit);
  };
  return { record, readRecentEvents };
}
