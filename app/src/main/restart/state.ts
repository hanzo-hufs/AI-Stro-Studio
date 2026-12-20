import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';

export const RESTART_CLASSIFICATIONS = ['first-run', 'clean', 'unclean', 'corrupt'] as const;
export type RestartClassification = (typeof RESTART_CLASSIFICATIONS)[number];
export interface RestartDetection {
  readonly classification: RestartClassification;
  readonly downtimeMs: number | null;
}

const HEARTBEAT_MS = 30_000;
interface Marker { readonly startedAt: number; readonly lastAliveAt: number; readonly clean: boolean }

export function classifyRestart(raw: string | null, now: number): RestartDetection {
  if (raw === null) return { classification: 'first-run', downtimeMs: null };
  try {
    const marker = JSON.parse(raw) as Partial<Marker> | null;
    if (marker && typeof marker.startedAt === 'number' && Number.isSafeInteger(marker.startedAt) && marker.startedAt >= 0
      && typeof marker.lastAliveAt === 'number' && Number.isSafeInteger(marker.lastAliveAt) && marker.lastAliveAt >= marker.startedAt
      && typeof marker.clean === 'boolean') {
      return { classification: marker.clean ? 'clean' : 'unclean', downtimeMs: Math.max(0, now - marker.lastAliveAt) };
    }
  } catch { /* 손상 표식은 종료 형태를 추정할 수 없다. */ }
  return { classification: 'corrupt', downtimeMs: null };
}

export async function openRestartState(userDataDir: string, now: () => number = Date.now,
  write: typeof writeFileAtomically = writeFileAtomically) {
  const startedAt = now();
  const file = path.join(userDataDir, 'restart-state.json');
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? null : '');
  const detection = classifyRestart(raw, startedAt);
  let lastAliveAt = startedAt;
  let pending = Promise.resolve();
  let closed = false;
  let writing = false;
  function mark(clean: boolean): Promise<void> {
    lastAliveAt = Math.max(lastAliveAt, now());
    const marker: Marker = { startedAt, lastAliveAt, clean };
    writing = true;
    pending = pending.then(async () => {
      await mkdir(userDataDir, { recursive: true });
      await write(file, `${JSON.stringify(marker)}\n`);
    }).catch(() => undefined).finally(() => { writing = false; });
    return pending;
  }
  await mark(false);
  const timer = setInterval(() => { if (!closed && !writing) void mark(false); }, HEARTBEAT_MS);
  timer.unref();
  return {
    startedAt, detection,
    close(): Promise<void> {
      if (closed) return pending;
      closed = true;
      clearInterval(timer);
      // 이전 쓰기 뒤에만 정상 종료를 표시해 생존 타이머가 종료 상태를 덮어쓰지 않는다.
      return mark(true);
    },
  };
}
