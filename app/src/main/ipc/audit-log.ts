import { appendFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { APPROVAL_SWITCH_REASONS, REVIEW_FALLBACKS } from '../chat/approval-review';
import { APPROVAL_TRIAGE_REASONS } from '../failover/approval-triage';
import { RESTART_CLASSIFICATIONS } from '../restart/state';
import { RESTART_ITEM_TYPES } from '../restart/scan';

/**
 * 감사 로그(userData/audit.jsonl). 메타데이터만 남긴다 — 대화 본문·입력 문자열·트리거 문구는 0바이트.
 * 종류별 허용 키 목록에 없는 필드는 모두 버린다(필드 추가로 본문이 새어 나가는 일을 막는 기본 거부).
 */
const ALLOWED_KEYS = {
  chain: ['kind', 'at', 'gateId', 'ruleId', 'choice', 'taskId', 'planRev'],
  session: ['kind', 'at', 'action', 'sessionId', 'cli', 'role', 'state'],
  setup: ['kind', 'at', 'action', 'tool', 'ok'],
  project: ['kind', 'at', 'action', 'projectId', 'ok'],
  preview: ['kind', 'at', 'action', 'ok', 'reason'],
  chat: ['kind', 'at', 'action', 'gateId', 'sessionId', 'approvalId', 'decision', 'ok', 'cli', 'role', 'resumed', 'reason', 'exitCode',
    // TASK-042: 메타데이터만(본문 키 없음) — 자동 컨펌 대응 추적 · 권한 영속 · Undo · 권한대행 전환.
    'projectId', 'approvalKind', 'mode', 'persisted', 'revertFiles', 'revertedCount', 'turns', 'from', 'rank',
    // TASK-117(DEC-135, 임시 장치): 선택 카드 마커 누락 알림을 보냈는지(`reason`은 sent·already-reminded·dropped·send-failed). 본문은 없다.
    'reminded'],
  /** DEC-52 자동 배정 판정·실행(사유 코드만). TASK-205: 시작 스캔 요약의 `count`. */
  dispatch: ['kind', 'at', 'action', 'projectId', 'taskId', 'ok', 'reasons', 'count'],
} as const;

type AuditKind = keyof typeof ALLOWED_KEYS;
export type AuditRecord = Readonly<Record<string, string | number | boolean | null>>;

const MAX_STRING = 200;
const AUDIT_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
const APPROVAL_AUDIT_ACTIONS = new Set(['approval-requested', 'proactive-auto-approve', 'approval-delegated',
  'approval-head-decided', 'approval-delegate-escalated']);
const APPROVAL_AUDIT_REASONS = new Set([...APPROVAL_TRIAGE_REASONS, ...REVIEW_FALLBACKS, 'auto-approve-failed']);
const APPROVAL_FIELDS = {
  route: ['auto', 'delegate', 'user'], approvalKind: ['command', 'file-change', 'permissions', 'tool', 'question', 'unknown'],
  cli: ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'], rank: ['Head', 'Body'], role: ['Head', 'Body'],
  mode: ['ask', 'accept-edits', 'proactive', 'plan', 'full-access', 'custom'], gateId: ['G-03'], decision: ['allow', 'deny'],
  decidedBy: ['head-delegate', 'user-click', 'proactive-policy', 'remote-approval', 'full-access', 'custom-permission'],
} as const;

// TASK-118(DEC-133·DEC-139): 원격 승인 감사. 카드·계정 ID는 서비스가 해시한 값만 받고, 코드·본문·원문 ID가 들어올 자리가 없다.
const REMOTE_AUDIT_EVENTS = ['requested', 'approved', 'denied', 'timeout', 'code-failed', 'locked', 'superseded-by-click', 'session-ended', 'turn-ended', 'failed'] as const;
const REMOTE_AUDIT_METHODS = ['button', 'button+code'] as const;
const REMOTE_AUDIT_REASONS = ['remote-timeout', 'code-expired', 'code-wrong', 'code-locked', 'delivery-failed'] as const;
const REMOTE_AUDIT_HASH = /^sha256:[0-9a-f]{16}$/;

function remoteApprovalAudit(source: Record<string, unknown>): AuditRecord | null {
  const { at, event, approvalId, userId, method, reason } = source;
  if (typeof event !== 'string' || !REMOTE_AUDIT_EVENTS.some(allowed => allowed === event)) return null;
  if (typeof approvalId !== 'string' || !REMOTE_AUDIT_HASH.test(approvalId)) return null;
  if (typeof method !== 'string' || !REMOTE_AUDIT_METHODS.some(allowed => allowed === method)) return null;
  const out: Record<string, string> = { kind: 'remote-approval', event, approvalId, method };
  if (typeof at === 'string' && AUDIT_TIMESTAMP.test(at)) out['at'] = at;
  if (typeof userId === 'string' && REMOTE_AUDIT_HASH.test(userId)) out['userId'] = userId;
  if (typeof reason === 'string' && REMOTE_AUDIT_REASONS.some(allowed => allowed === reason)) out['reason'] = reason;
  return out;
}

function safeAuditId(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1_024) return undefined;
  if (/^(?:\d{1,20}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value)) return value;
  // 공급자 식별자는 형식이 보장되지 않는다. 동일 요청은 연결하되 공급자 문자열은 기록하지 않는다.
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function approvalAudit(source: Record<string, unknown>, action: string): AuditRecord {
  const result: Record<string, string | number | boolean | null> = { kind: 'chat', action };
  const { at, ok, reason, reasons, delayMs } = source;
  if (typeof at === 'string' && AUDIT_TIMESTAMP.test(at)) result['at'] = at;
  for (const key of ['sessionId', 'projectId', 'approvalId'] as const) {
    const id = safeAuditId(source[key]);
    if (id !== undefined) result[key] = id;
  }
  for (const [key, values] of Object.entries(APPROVAL_FIELDS)) {
    const value = source[key];
    if (typeof value === 'string' && values.some(allowed => allowed === value)) result[key] = value;
  }
  if (source['approvalKind'] !== undefined && result['approvalKind'] === undefined) result['approvalKind'] = 'unknown';
  if (typeof ok === 'boolean') result['ok'] = ok;
  if (typeof reason === 'string' && APPROVAL_AUDIT_REASONS.has(reason)) result['reason'] = reason;
  if (typeof reasons === 'string' && reasons.length <= 1_024) {
    result['reasons'] = [...new Set(reasons.split(',').filter(code => APPROVAL_AUDIT_REASONS.has(code)))].join(',');
  }
  if (typeof delayMs === 'number' && Number.isSafeInteger(delayMs) && delayMs >= 0) result['delayMs'] = delayMs;
  return result;
}

function scalar(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= MAX_STRING);
}

export function sanitizeAuditRecord(input: unknown): AuditRecord | null {
  if (typeof input !== 'object' || input === null) return null;
  const source = input as Record<string, unknown>;
  const kind = source['kind'];
  if (kind === 'restart') {
    const { action, at, classification, downtimeMs } = source;
    if (action !== 'restart-detected' && action !== 'restart-scan' && action !== 'restart-check-sent') return null;
    const out: Record<string, string | number | null> = { kind, action };
    if (typeof at === 'string' && AUDIT_TIMESTAMP.test(at)) out['at'] = at;
    if (action === 'restart-detected') {
      if (typeof classification !== 'string' || !RESTART_CLASSIFICATIONS.some(value => value === classification)) return null;
      out['classification'] = classification;
      if (downtimeMs === null || (typeof downtimeMs === 'number' && Number.isSafeInteger(downtimeMs) && downtimeMs >= 0)) out['downtimeMs'] = downtimeMs;
    } else for (const key of action === 'restart-scan' ? ['itemCount', ...RESTART_ITEM_TYPES] : ['itemCount']) {
      const count = source[key];
      if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) out[key] = count;
    }
    return out;
  }
  if (kind === 'remote-approval') return remoteApprovalAudit(source);
  if (typeof kind !== 'string' || !Object.hasOwn(ALLOWED_KEYS, kind)) return null;
  const action = source['action'];
  if (kind === 'chat' && typeof action === 'string' && APPROVAL_AUDIT_ACTIONS.has(action)) return approvalAudit(source, action);
  if (kind === 'chat' && action === 'approval-delegation-setting') {
    const setting: Record<string, string | boolean> = { kind, action };
    const { at, reason, enabled } = source;
    if (typeof at === 'string' && AUDIT_TIMESTAMP.test(at)) setting['at'] = at;
    if (typeof enabled === 'boolean') setting['enabled'] = enabled;
    if (typeof reason === 'string' && APPROVAL_SWITCH_REASONS.some(allowed => allowed === reason)) setting['reason'] = reason;
    return setting;
  }
  const out: Record<string, string | number | boolean | null> = {};
  for (const key of ALLOWED_KEYS[kind as AuditKind]) {
    const value = source[key];
    if (value !== undefined && scalar(value)) out[key] = value;
  }
  if (kind === 'chat' && action === 'approval-decide') {
    const id = safeAuditId(source['approvalId']);
    if (id === undefined) delete out['approvalId'];
    else out['approvalId'] = id;
    if (source['route'] === 'user') out['route'] = 'user';
    if (source['ok'] === true && (source['decidedBy'] === 'user-click' || source['decidedBy'] === 'remote-approval' || source['decidedBy'] === 'full-access' || source['decidedBy'] === 'custom-permission')) out['decidedBy'] = source['decidedBy'];
  }
  return out;
}

export const AUDIT_ROTATE_BYTES = 3 * 1024 * 1024;
export const AUDIT_MAX_ARCHIVES = 5;

export interface AuditLogOptions {
  readonly filePath: string;
  /** 현재 파일 크기가 이 값 이상이면 로테이션한다(기본 3 MiB). */
  readonly maxBytes?: number;
  /** 로테이션 백업을 몇 개까지 남길지(기본 5). */
  readonly maxArchives?: number;
  readonly now?: () => Date;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatAuditStamp(date: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

async function pathExists(file: string): Promise<boolean> {
  return stat(file).then((info) => info.isFile(), () => false);
}

export function createAuditLog(options: AuditLogOptions) {
  const maxBytes = options.maxBytes ?? AUDIT_ROTATE_BYTES;
  const maxArchives = options.maxArchives ?? AUDIT_MAX_ARCHIVES;
  const now = options.now ?? (() => new Date());
  const dir = path.dirname(options.filePath);
  const fileName = path.basename(options.filePath);
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  const archiveName = new RegExp(`^${escapeRegex(stem)}\\.(\\d{8}-\\d{6})(?:-(\\d+))?${escapeRegex(ext)}$`);
  let seq = 0;
  let chain: Promise<void> = Promise.resolve();

  function parseArchive(name: string): { readonly stamp: string; readonly seq: number } | null {
    const match = archiveName.exec(name);
    return match === null ? null : { stamp: match[1]!, seq: match[2] === undefined ? 0 : Number(match[2]) };
  }

  async function uniqueArchivePath(): Promise<string | null> {
    const stamp = formatAuditStamp(now());
    for (const name of await readdir(dir)) {
      const archive = parseArchive(name);
      if (archive?.stamp === stamp && Number.isSafeInteger(archive.seq)) {
        seq = Math.max(seq, archive.seq);
      }
    }
    for (let attempt = 0; attempt < 10_000; attempt += 1) {
      if (seq >= Number.MAX_SAFE_INTEGER) return null;
      seq += 1;
      const dest = path.join(dir, `${stem}.${stamp}-${String(seq).padStart(6, '0')}${ext}`);
      if (!(await pathExists(dest))) return dest;
    }
    return null;
  }

  async function pruneArchives(): Promise<void> {
    const archives = (await readdir(dir)).flatMap((name) => {
      const parsed = parseArchive(name);
      return parsed === null ? [] : [{ name, stamp: parsed.stamp, seq: parsed.seq }];
    });
    archives.sort((left, right) => (left.stamp < right.stamp ? 1 : left.stamp > right.stamp ? -1 : right.seq - left.seq));
    for (const extra of archives.slice(maxArchives)) {
      await unlink(path.join(dir, extra.name)).catch(() => undefined);
    }
  }

  async function rotateIfNeeded(): Promise<void> {
    const size = await stat(options.filePath).then((info) => info.size, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 0;
      throw error;
    });
    if (size < maxBytes) return;
    try {
      const dest = await uniqueArchivePath();
      if (dest === null) return;
      await rename(options.filePath, dest);
    } catch { /* 로테이션 실패는 쓰기를 막지 않는다 */ }
    try { await pruneArchives(); } catch { /* 오래된 백업 삭제 실패도 쓰기를 막지 않는다 */ }
  }

  async function append(record: AuditRecord): Promise<void> {
    await mkdir(dir, { recursive: true });
    try { await rotateIfNeeded(); } catch { /* stat/로테이션 오류여도 덧붙인다 */ }
    await appendFile(options.filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  return {
    /** 순서를 지키며 덧붙인다. 실패해도 앱 흐름을 막지 않는다. */
    write(input: unknown): Promise<void> {
      const record = sanitizeAuditRecord(input);
      if (record === null) return chain;
      chain = chain.then(() => append(record)).catch(() => undefined);
      return chain;
    },
  };
}
