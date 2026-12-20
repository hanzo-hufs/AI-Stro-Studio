/**
 * TASK-234: 종료 때 중단된 Body 작업 목록. `RESTART_FORCED.json`과 같은 폴더의 JSON.
 * 손상·부재는 null. 쓰기는 오케스트레이터가 맡기고, 실패해도 종료를 막지 않는다.
 */
import { taskIdPattern } from '../hub-watcher/markdown';
import type { BodySuspendRecord, ShutdownKind } from './types';
import type { TaskIdSource } from './resolve-task';

export const RESUME_SIDECAR_KIND = 'resume-targets' as const;
export const RESUME_SIDECAR_VERSION = 1 as const;

export interface ResumeSidecarItem {
  readonly taskId: string | null;
  readonly ai: string;
  readonly dept: string;
  readonly position: string;
  readonly source: TaskIdSource;
  readonly reason: string;
  readonly result: string;
}

export interface ResumeSidecar {
  readonly kind: typeof RESUME_SIDECAR_KIND;
  readonly version: typeof RESUME_SIDECAR_VERSION;
  readonly runId: string;
  readonly writtenAt: string;
  readonly shutdownKind: ShutdownKind;
  readonly items: readonly ResumeSidecarItem[];
}

const SOURCES: ReadonlySet<string> = new Set(['session', 'queue', 'dispatch-ledger', 'audit', 'unknown']);
const KINDS: ReadonlySet<string> = new Set(['normal', 'cancelled', 'forced']);

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function itemFromUnknown(value: unknown): ResumeSidecarItem | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const taskRaw = row['taskId'];
  const taskId = typeof taskRaw === 'string' && taskIdPattern.test(taskRaw) ? taskRaw : null;
  const source = SOURCES.has(text(row['source'])) ? text(row['source']) as TaskIdSource : 'unknown';
  const ai = text(row['ai']).trim();
  const dept = text(row['dept']).trim();
  if (ai === '' || dept === '') return null;
  return {
    taskId,
    ai,
    dept,
    position: text(row['position'], '알 수 없음') || '알 수 없음',
    source,
    reason: text(row['reason']) || source,
    result: text(row['result'], 'suspended') || 'suspended',
  };
}

export function parseResumeSidecar(raw: string | null): ResumeSidecar | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    if (row['kind'] !== RESUME_SIDECAR_KIND || row['version'] !== RESUME_SIDECAR_VERSION) return null;
    if (typeof row['runId'] !== 'string' || typeof row['writtenAt'] !== 'string') return null;
    const shutdownKind = row['shutdownKind'];
    if (typeof shutdownKind !== 'string' || !KINDS.has(shutdownKind)) return null;
    const list = row['items'];
    if (!Array.isArray(list)) return null;
    const items: ResumeSidecarItem[] = [];
    for (const entry of list) {
      const item = itemFromUnknown(entry);
      if (item === null) return null;
      items.push(item);
    }
    return { kind: RESUME_SIDECAR_KIND, version: RESUME_SIDECAR_VERSION, runId: row['runId'], writtenAt: row['writtenAt'],
      shutdownKind: shutdownKind as ShutdownKind, items };
  } catch {
    return null;
  }
}

export function serializeResumeSidecar(sidecar: ResumeSidecar): string {
  return `${JSON.stringify(sidecar)}\n`;
}

export function sidecarFromBodies(input: {
  readonly runId: string;
  readonly writtenAt: string;
  readonly shutdownKind: ShutdownKind;
  readonly bodies: readonly BodySuspendRecord[];
}): ResumeSidecar {
  return {
    kind: RESUME_SIDECAR_KIND,
    version: RESUME_SIDECAR_VERSION,
    runId: input.runId,
    writtenAt: input.writtenAt,
    shutdownKind: input.shutdownKind,
    items: input.bodies.filter(body => body.result !== 'idle').map(body => ({
      taskId: body.taskId,
      ai: body.ai,
      dept: body.dept,
      position: body.position,
      source: body.source ?? (body.taskId ? 'session' : 'unknown'),
      reason: body.reason ?? (body.source ?? (body.taskId ? 'session' : 'unknown')),
      result: body.result,
    })),
  };
}
