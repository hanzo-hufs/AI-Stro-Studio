/**
 * TASK-234: 종료 때 쓰는 배정 증거(ledger·감사·대기열)를 동기 읽기. 실패해도 빈 증거로 넘어간다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DISPATCH_LEDGER_FILE } from '../ipc/dispatch-ledger';
import { taskIdPattern } from '../hub-watcher/markdown';
import { EMPTY_RESUME_EVIDENCE, type ResumeEvidence, type ResumeEvidenceRow } from './resolve-task';

const AIS = new Set(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok']);

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function objects(raw: string): Record<string, unknown>[] {
  return raw.split('\n').flatMap(line => {
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === 'object' && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
    } catch { return []; }
  });
}

function ledgerRows(raw: string | null, projectId: string): ResumeEvidenceRow[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const rows = (parsed as { entries?: unknown })['entries'];
    if (!Array.isArray(rows)) return [];
    const out: ResumeEvidenceRow[] = [];
    for (const row of rows) {
      if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
      const item = row as Record<string, unknown>;
      if (item['projectId'] !== projectId) continue;
      if (typeof item['ai'] !== 'string' || !AIS.has(item['ai'])) continue;
      if (typeof item['taskId'] !== 'string' || !taskIdPattern.test(item['taskId'])) continue;
      out.push({
        taskId: item['taskId'],
        ai: item['ai'],
        ...(typeof item['at'] === 'string' ? { at: item['at'] } : {}),
      });
    }
    return out;
  } catch { return []; }
}

function auditRows(raw: string | null, projectId: string): ResumeEvidenceRow[] {
  if (raw === null) return [];
  const out: ResumeEvidenceRow[] = [];
  for (const row of objects(raw)) {
    if (row['kind'] !== 'dispatch' || row['action'] !== 'auto-dispatch' || row['projectId'] !== projectId) continue;
    if (row['ok'] !== true || row['reasons'] === 'queued') continue;
    if (typeof row['taskId'] !== 'string' || !taskIdPattern.test(row['taskId'])) continue;
    out.push({
      taskId: row['taskId'],
      ...(typeof row['at'] === 'string' ? { at: row['at'] } : {}),
    });
  }
  return out;
}

function queueRows(raw: string | null, projectId: string): ResumeEvidenceRow[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ResumeEvidenceRow[] = [];
    for (const row of parsed) {
      if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
      const item = row as Record<string, unknown>;
      if (item['projectId'] !== projectId) continue;
      if (typeof item['taskId'] !== 'string' || !taskIdPattern.test(item['taskId'])) continue;
      out.push({
        taskId: item['taskId'],
        ...(typeof item['roleKey'] === 'string' ? { roleKey: item['roleKey'] } : {}),
        ...(typeof item['cli'] === 'string' ? { ai: item['cli'] } : {}),
        ...(typeof item['queuedAt'] === 'number' ? { at: new Date(item['queuedAt']).toISOString() } : {}),
      });
    }
    return out;
  } catch { return []; }
}

export function loadResumeEvidenceSync(input: {
  readonly userDataDir: string;
  readonly projectId: string;
  readonly closed?: ReadonlySet<string>;
}): ResumeEvidence {
  try {
    const ledger = ledgerRows(readText(path.join(input.userDataDir, DISPATCH_LEDGER_FILE)), input.projectId);
    const auditAccepted = auditRows(readText(path.join(input.userDataDir, 'audit.jsonl')), input.projectId);
    const queued = queueRows(readText(path.join(input.userDataDir, 'dispatch-queue.json')), input.projectId);
    return { ledger, auditAccepted, queued, closed: input.closed ?? new Set() };
  } catch {
    return { ...EMPTY_RESUME_EVIDENCE, closed: input.closed ?? new Set() };
  }
}
