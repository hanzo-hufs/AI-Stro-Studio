/**
 * TASK-288 REQ-2: Body→Head 초경량 막힘 핑 파서·중계기.
 * 타 Body로 보내는 API는 두지 않는다(Head 유휴 인박스 중계 전용, DEC-12).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { BlockerPingItemPayload } from '../../../contracts/ipc-channels';
import { redactSecrets } from '../shutdown/mask';

export const BLOCKER_PING_TASK_ID = /^TASK-\d{3}(?:-(?:R|H)\d+)?$/;
const FIELD_MAX = 240;
const DEFAULT_COOLDOWN_MS = 60_000;
/** TASK-290 AUD-10: 프로젝트당 핑 보관 상한. 오래된 해결 항목부터 정리한다. */
export const MAX_PINGS_PER_PROJECT = 200;
const CONTROL_AND_BIDI = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const MARKER = /<!--\s*BLOCKED:\s*(\{[\s\S]*?\})\s*-->/g;

export interface ExtractedBlockerPing {
  readonly taskId: string;
  readonly reason: string;
  readonly need: string;
}

export interface BlockerPingRelayDeps {
  readonly cooldownMs?: number;
  readonly now?: () => number;
  readonly newId?: () => string;
}

export interface IngestBlockerPingInput {
  readonly projectId: string;
  readonly roleKey: string;
  readonly dept: string;
  readonly text: string;
}

function stripFencedAndInline(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      kept.push('');
      continue;
    }
    if (fenced) {
      kept.push('');
      continue;
    }
    kept.push(line.replace(/`[^`]*`/g, ' '));
  }
  return kept.join('\n');
}

function sanitizeField(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = redactSecrets(value.replace(CONTROL_AND_BIDI, '')).trim();
  if (cleaned.length < 1 || cleaned.length > max) return null;
  return cleaned;
}

function reasonHashOf(reason: string): string {
  return createHash('sha256').update(reason, 'utf8').digest('hex').slice(0, 16);
}

function duplicateKey(projectId: string, roleKey: string, taskId: string, reasonHash: string): string {
  return `${projectId}\0${roleKey}\0${taskId}\0${reasonHash}`;
}

function cooldownKey(projectId: string, roleKey: string): string {
  return `${projectId}\0${roleKey}`;
}

export function extractBlockerPings(text: string): readonly ExtractedBlockerPing[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const visible = stripFencedAndInline(text).replace(CONTROL_AND_BIDI, '');
  const out: ExtractedBlockerPing[] = [];
  const seen = new Set<string>();
  for (const match of visible.matchAll(MARKER)) {
    const raw = match[1];
    if (raw === undefined) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const taskId = typeof record.taskId === 'string' ? record.taskId.replace(CONTROL_AND_BIDI, '').trim() : '';
    if (!BLOCKER_PING_TASK_ID.test(taskId)) continue;
    const reason = sanitizeField(record.reason, FIELD_MAX);
    const need = sanitizeField(record.need, FIELD_MAX);
    if (reason === null || need === null) continue;
    const key = `${taskId}\0${reason}\0${need}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ taskId, reason, need });
  }
  return out;
}

export interface BlockerPingRelay {
  ingest(input: IngestBlockerPingInput): readonly BlockerPingItemPayload[];
  resolveForRole(projectId: string, roleKey: string): readonly BlockerPingItemPayload[];
  resolveForTask(projectId: string, taskId: string): boolean;
  list(projectId: string): readonly BlockerPingItemPayload[];
  clearProject(projectId: string): void;
}

export function createBlockerPingRelay(deps: BlockerPingRelayDeps = {}): BlockerPingRelay {
  const cooldownMs = deps.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const items: BlockerPingItemPayload[] = [];
  const duplicates = new Set<string>();
  const lastAccepted = new Map<string, number>();

  const listFor = (projectId: string): BlockerPingItemPayload[] => items.filter(item => item.projectId === projectId);

  const pruneProject = (projectId: string): void => {
    let overflow = listFor(projectId).length - MAX_PINGS_PER_PROJECT;
    if (overflow <= 0) return;
    for (let i = 0; i < items.length && overflow > 0; i += 1) {
      const item = items[i];
      if (item === undefined || item.projectId !== projectId || !item.resolved) continue;
      items.splice(i, 1);
      i -= 1;
      overflow -= 1;
    }
  };

  return {
    ingest(input) {
      const extracted = extractBlockerPings(input.text);
      if (extracted.length === 0) return [];
      const accepted: BlockerPingItemPayload[] = [];
      const at = now();
      const cool = cooldownKey(input.projectId, input.roleKey);
      for (const ping of extracted) {
        const reasonHash = reasonHashOf(ping.reason);
        const dup = duplicateKey(input.projectId, input.roleKey, ping.taskId, reasonHash);
        if (duplicates.has(dup)) continue;
        const prev = lastAccepted.get(cool);
        if (prev !== undefined && at - prev < cooldownMs) continue;
        const item: BlockerPingItemPayload = {
          id: newId(),
          projectId: input.projectId,
          roleKey: input.roleKey,
          dept: input.dept,
          taskId: ping.taskId,
          reason: ping.reason,
          need: ping.need,
          createdAt: new Date(at).toISOString(),
          resolved: false,
        };
        items.push(item);
        duplicates.add(dup);
        lastAccepted.set(cool, at);
        accepted.push(item);
      }
      pruneProject(input.projectId);
      return accepted;
    },
    resolveForRole(projectId, roleKey) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item === undefined || item.projectId !== projectId || item.roleKey !== roleKey || item.resolved) continue;
        items[i] = { ...item, resolved: true };
        duplicates.delete(duplicateKey(item.projectId, item.roleKey, item.taskId, reasonHashOf(item.reason)));
      }
      pruneProject(projectId);
      return listFor(projectId);
    },
    resolveForTask(projectId, taskId) {
      let changed = false;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item === undefined || item.projectId !== projectId || item.taskId !== taskId || item.resolved) continue;
        items[i] = { ...item, resolved: true };
        duplicates.delete(duplicateKey(item.projectId, item.roleKey, item.taskId, reasonHashOf(item.reason)));
        changed = true;
      }
      if (changed) pruneProject(projectId);
      return changed;
    },
    list(projectId) {
      return listFor(projectId);
    },
    clearProject(projectId) {
      const prefix = `${projectId}\0`;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i]?.projectId === projectId) items.splice(i, 1);
      }
      for (const key of duplicates) if (key.startsWith(prefix)) duplicates.delete(key);
      for (const key of lastAccepted.keys()) if (key.startsWith(prefix)) lastAccepted.delete(key);
    },
  };
}
