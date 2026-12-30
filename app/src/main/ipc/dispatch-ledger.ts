/**
 * TASK-205 (DEC-296): 자동 배정이 성공적으로 접수된 사실만 사용자 데이터 폴더에 남긴다.
 * 활동 기록(activity-store)의 중복·쓰기 실패와 배정 판단을 분리한다.
 * 키는 (projectId, ai, taskId). 손상·읽기 실패는 배정을 막지 않는다(누락이 중복보다 해롭다).
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AiId } from '../../../contracts/hub-events';
import { writeFileAtomically } from '../projects/atomic-file';

export const DISPATCH_LEDGER_FILE = 'dispatch-ledger.json';
export const DISPATCH_LEDGER_VERSION = 1 as const;

const AIS: ReadonlySet<string> = new Set(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok']);
const OUTCOMES: ReadonlySet<string> = new Set(['ok', 'queued']);

export type DispatchLedgerOutcome = 'ok' | 'queued';
export type DispatchLedgerLookup = 'hit' | 'miss' | 'unreadable';

export interface DispatchLedgerEntry {
  readonly projectId: string;
  readonly ai: AiId;
  readonly taskId: string;
  readonly at: string;
  readonly outcome: DispatchLedgerOutcome;
}

export function dispatchLedgerPath(userDataDir: string): string {
  return path.join(userDataDir, DISPATCH_LEDGER_FILE);
}

export function dispatchLedgerKey(projectId: string, ai: string, taskId: string): string {
  return `${projectId}\0${ai}\0${taskId}`;
}

function isEntry(value: unknown): value is DispatchLedgerEntry {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row['projectId'] === 'string' && row['projectId'] !== ''
    && typeof row['ai'] === 'string' && AIS.has(row['ai'])
    && typeof row['taskId'] === 'string' && row['taskId'] !== ''
    && typeof row['at'] === 'string'
    && typeof row['outcome'] === 'string' && OUTCOMES.has(row['outcome']);
}

function parseLedger(raw: string): Map<string, DispatchLedgerEntry> | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const rows = (parsed as { entries?: unknown })['entries'];
  if (!Array.isArray(rows)) return null;
  const map = new Map<string, DispatchLedgerEntry>();
  for (const row of rows) {
    if (!isEntry(row)) continue;
    map.set(dispatchLedgerKey(row.projectId, row.ai, row.taskId), {
      projectId: row.projectId, ai: row.ai, taskId: row.taskId, at: row.at, outcome: row.outcome,
    });
  }
  return map;
}

export function createDispatchLedger(options: {
  readonly userDataDir: string;
  readonly onUnreadable?: (error: unknown) => void;
}) {
  const file = dispatchLedgerPath(options.userDataDir);
  let chain: Promise<void> = Promise.resolve();
  let cache: Map<string, DispatchLedgerEntry> | null | undefined;
  let unreadableLogged = false;

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = chain.then(work, work);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function load(): Promise<Map<string, DispatchLedgerEntry> | null> {
    if (cache !== undefined) return cache;
    try {
      const raw = await readFile(file, 'utf8');
      const parsed = parseLedger(raw);
      if (parsed === null) {
        cache = null;
        if (!unreadableLogged) {
          unreadableLogged = true;
          options.onUnreadable?.(new Error('dispatch-ledger-unreadable'));
        }
        return null;
      }
      cache = parsed;
      return cache;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        cache = new Map();
        return cache;
      }
      cache = null;
      if (!unreadableLogged) {
        unreadableLogged = true;
        options.onUnreadable?.(error);
      }
      return null;
    }
  }

  async function persist(map: Map<string, DispatchLedgerEntry>): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    const entries = [...map.values()];
    await writeFileAtomically(file, `${JSON.stringify({ version: DISPATCH_LEDGER_VERSION, entries })}\n`);
    cache = map;
    unreadableLogged = false;
  }

  return {
    lookup(projectId: string, ai: AiId, taskId: string): Promise<DispatchLedgerLookup> {
      return serialize(async () => {
        const map = await load();
        if (map === null) return 'unreadable';
        return map.has(dispatchLedgerKey(projectId, ai, taskId)) ? 'hit' : 'miss';
      });
    },

    record(entry: DispatchLedgerEntry): Promise<void> {
      return serialize(async () => {
        const map = (await load()) ?? new Map();
        map.set(dispatchLedgerKey(entry.projectId, entry.ai, entry.taskId), entry);
        await persist(map);
      });
    },

    remove(projectId: string, ai: AiId, taskId: string): Promise<boolean> {
      return serialize(async () => {
        const map = await load();
        if (map === null) return false;
        const key = dispatchLedgerKey(projectId, ai, taskId);
        if (!map.has(key)) return false;
        map.delete(key);
        await persist(map);
        return true;
      });
    },
  };
}

export type DispatchLedger = ReturnType<typeof createDispatchLedger>;
