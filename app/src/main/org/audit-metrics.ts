/**
 * TASK-106 REQ-2: 감사 기록(`userData/audit.jsonl`)의 대기·한도 소진 교체 집계.
 * - 파일은 끝에서 최대 `maxBytes`만 읽는다(오래된 줄은 버림). 손상 줄·알 수 없는 모양은 건너뛰고 건수만 센다(던지지 않는다).
 * - 읽는 쪽(`readFileTail`)과 해석·집계(`parseAuditLines`·`aggregateAudit`)를 나눠 시험에서 실제 감사 파일을 건드리지 않게 한다.
 * - 감사 기록은 메타데이터만이라 그대로 집계하되, 출력에는 이유를 안전한 글자로만 남긴다(명령·경로·토큰 문자열을 싣지 않는다).
 */
import { open } from 'node:fs/promises';
import { compareText, sanitizeDeptName, windowStart, type ActivityRecordLike, type DiagnosticsWindow, type RosterRoleLike } from './activity-metrics';
import { looksSensitive } from './plan-history';

export const AUDIT_TAIL_BYTES = 4 * 1024 * 1024;

export interface TailRead {
  readonly text: string;
  /** 파일이 상한보다 커서 앞부분(오래된 줄)을 버렸는가. */
  readonly truncated: boolean;
  /** 디스크에서 실제로 읽은 바이트 수. */
  readonly bytesRead: number;
}

/** 파일 끝에서 최대 `maxBytes`를 읽는다. 없는 파일은 null, 그 밖의 읽기 오류는 던진다(호출 쪽이 실패로 처리). */
export async function readFileTail(file: string, maxBytes: number): Promise<TailRead | null> {
  let handle;
  try {
    handle = await open(file, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    // Windows는 폴더도 `open`이 되고 크기가 0이라 빈 파일처럼 보인다 → 일반 파일이 아니면 실패로 처리한다.
    if (!info.isFile()) throw new Error('감사 기록 경로가 일반 파일이 아닙니다.');
    const { size } = info;
    if (size === 0) return { text: '', truncated: false, bytesRead: 0 };
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await handle.read(buffer, offset, length - offset, start + offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    let text = buffer.subarray(0, offset).toString('utf8');
    if (start > 0) {
      // 앞쪽은 줄 중간에서 잘렸을 수 있다(한글 바이트 경계 포함): 첫 줄바꿈까지 버린다.
      const newline = text.indexOf('\n');
      text = newline < 0 ? '' : text.slice(newline + 1);
    }
    return { text, truncated: start > 0, bytesRead: offset };
  } finally {
    await handle.close();
  }
}

export interface AuditEntry {
  readonly kind: 'dispatch' | 'chat';
  readonly action: string;
  readonly atMs: number;
  readonly taskId: string | null;
  readonly ok: boolean | null;
  readonly reasons: string | null;
  readonly cli: string | null;
  readonly rank: string | null;
  readonly reason: string | null;
  /** `dispatch-stalled`의 `reasons`(JSON 문자열)를 검증해 푼 값. */
  readonly stall: { readonly roleKey: string; readonly reason: string; readonly waitMs: number } | null;
}

const ROLE_KEY = /^role-[a-z0-9-]{1,40}$/;
const SAFE_REASON = /^[A-Za-z0-9:_.-]{1,60}$/;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function parseStall(reasons: string | null): AuditEntry['stall'] {
  if (reasons === null || reasons.length > 2_000) return null;
  let value: unknown;
  try { value = JSON.parse(reasons); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { roleKey, reason, waitMs } = value as Record<string, unknown>;
  if (typeof roleKey !== 'string' || !ROLE_KEY.test(roleKey)) return null;
  if (typeof waitMs !== 'number' || !Number.isFinite(waitMs) || waitMs < 0 || waitMs > 365 * 24 * 3_600_000) return null;
  return { roleKey, reason: typeof reason === 'string' ? reason : '', waitMs };
}

/** 줄 단위로 해석한다. 이 프로젝트의 대기(`dispatch-stalled`)·배정(`auto-dispatch`)·교체(`failover-swap`)만 남기고, 손상·모양이 틀린 줄은 건수만 센다. */
export function parseAuditLines(content: string, projectId: string): { readonly entries: AuditEntry[]; readonly skipped: number } {
  const entries: AuditEntry[] = [];
  let skipped = 0;
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let value: unknown;
    try { value = JSON.parse(trimmed); } catch { skipped += 1; continue; }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) { skipped += 1; continue; }
    const record = value as Record<string, unknown>;
    const kind = record['kind'];
    const action = record['action'];
    // 집계에 쓰는 동작이 아닌 줄(`chain`·`restart`·`session`… 또는 다른 `chat`·`dispatch` 동작, `action`이 없는 줄)은 조용히 무시한다.
    // 건너뜀은 쓰는 동작인데 `at`이 없거나 틀린 줄만 센다(읽은 범위의 데이터 품질 지표).
    const relevant = (kind === 'dispatch' && (action === 'dispatch-stalled' || action === 'auto-dispatch')) || (kind === 'chat' && action === 'failover-swap');
    if (!relevant || typeof action !== 'string') continue;
    const atMs = typeof record['at'] === 'string' ? Date.parse(record['at']) : Number.NaN;
    if (!Number.isFinite(atMs)) { skipped += 1; continue; }
    if (record['projectId'] !== projectId) continue;
    const reasons = text(record['reasons']);
    const stall = action === 'dispatch-stalled' ? parseStall(reasons) : null;
    if (action === 'dispatch-stalled' && stall === null) { skipped += 1; continue; }
    entries.push({
      kind: kind as 'dispatch' | 'chat', action, atMs, taskId: text(record['taskId']), ok: typeof record['ok'] === 'boolean' ? record['ok'] : null,
      reasons, cli: text(record['cli']), rank: text(record['rank']), reason: text(record['reason']), stall,
    });
  }
  return { entries, skipped };
}

export interface RoleWait {
  readonly roleKey: string;
  /** 현재 명단에서 `role-N`이 가리키는 부서 이름. 범위 밖이면 null(연결 불가를 추측하지 않는다). */
  readonly dept: string | null;
  readonly stalls: number;
  readonly maxWaitMs: number;
  readonly avgWaitMs: number;
  readonly byReason: Readonly<Record<string, number>>;
}

export interface DispatchLatency {
  readonly count: number;
  readonly avgMs: number | null;
  readonly medianMs: number | null;
  readonly maxMs: number | null;
  /** 지연을 잰 것 중 큐에 들어간 채 기록된(`queued`) 건수 — 이 경우 지연은 큐 적재 시각까지다. */
  readonly queued: number;
  /** 지시서 발행(활동)은 있는데 자동 배정 성공 줄(감사)이 없는 지시서 수. */
  readonly issuedWithoutDispatch: number;
  /** 자동 배정 성공 줄은 있는데 짝이 되는 발행 기록이 없거나(또는 시각이 거꾸로인) 건수. */
  readonly dispatchWithoutIssue: number;
}

export interface QuotaSwapGroup {
  readonly cli: string;
  readonly rank: string;
  readonly reason: string;
  readonly count: number;
  readonly failed: number;
}

export interface AuditAggregate {
  readonly waits: { readonly totalStalls: number; readonly byRole: readonly RoleWait[]; readonly dispatchLatency: DispatchLatency };
  readonly quotaSwaps: { readonly total: number; readonly failed: number; readonly groups: readonly QuotaSwapGroup[] };
}

export interface AuditAggregateOptions {
  readonly now: number;
  readonly window: DiagnosticsWindow;
  readonly projectId: string;
  readonly roles: readonly RosterRoleLike[];
}

/** 이유 코드는 짧은 조각 6개 이하(`restart-restore-failed`·`not-ready:BUSY`)만 싣는다: 토큰·문장을 구분자로 쪼개 숨긴 값은 `other`. */
const reasonShapeOk = (value: string): boolean => { const pieces = value.split(/[:_.-]/); return pieces.length <= 6 && pieces.every((piece) => piece.length <= 16); };
const safeReason = (value: string | null, fallback: string): string => (value === null || value === '' ? fallback : SAFE_REASON.test(value) && reasonShapeOk(value) && !looksSensitive(value) ? value : 'other');
/** 역할 하나에서 따로 세는 이유 종류의 상한(변조된 감사 파일로 출력이 커지지 않게). 넘치면 `other`로 묶는다. */
const MAX_REASON_KINDS = 10;
const safeCli = (value: string | null): string => (value === 'claude' || value === 'codex' || value === 'agy' || value === 'copilot' || value === 'deepseek' || value === 'grok' ? value : 'other');
const safeRank = (value: string | null): string => (value === 'Head' || value === 'Body' ? value : 'other');

function median(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

export function aggregateAudit(entries: readonly AuditEntry[], activity: readonly ActivityRecordLike[], options: AuditAggregateOptions): AuditAggregate {
  const start = windowStart(options.now, options.window);
  const inWindow = (atMs: number) => start === null || atMs >= start;

  // ① 대기: 역할 키별. 앱은 같은 대기 항목을 주기적으로 다시 기록하고 줄마다 누적 `waitMs`를 담으므로,
  // 같은 (역할 키, 지시서)는 **한 번의 대기**로 세고 가장 긴 `waitMs`(와 그 줄의 이유)를 쓴다. 지시서 번호가 없는 줄은 줄마다 따로 센다.
  const episodes = new Map<string, { roleKey: string; waitMs: number; reason: string }>();
  let anonymous = 0;
  for (const entry of entries) {
    if (entry.stall === null || entry.action !== 'dispatch-stalled' || !inWindow(entry.atMs)) continue;
    const key = entry.taskId === null ? `#${(anonymous += 1)}` : `${entry.stall.roleKey}|${entry.taskId}`;
    const prior = episodes.get(key);
    if (prior === undefined || entry.stall.waitMs > prior.waitMs) episodes.set(key, { roleKey: entry.stall.roleKey, waitMs: entry.stall.waitMs, reason: safeReason(entry.stall.reason, 'other') });
  }
  const waits = new Map<string, { stalls: number; max: number; sum: number; byReason: Map<string, number> }>();
  for (const episode of episodes.values()) {
    const row = waits.get(episode.roleKey) ?? { stalls: 0, max: 0, sum: 0, byReason: new Map<string, number>() };
    row.stalls += 1;
    row.max = Math.max(row.max, episode.waitMs);
    row.sum += episode.waitMs;
    const reason = row.byReason.has(episode.reason) || row.byReason.size < MAX_REASON_KINDS ? episode.reason : 'other';
    row.byReason.set(reason, (row.byReason.get(reason) ?? 0) + 1);
    waits.set(episode.roleKey, row);
  }
  const totalStalls = episodes.size;
  const byRole: RoleWait[] = [...waits.entries()].map(([roleKey, row]) => {
    const index = /^role-(\d+)$/.exec(roleKey)?.[1];
    const role = index === undefined ? undefined : options.roles[Number(index)];
    return {
      roleKey, dept: role === undefined ? null : sanitizeDeptName(role.dept), stalls: row.stalls, maxWaitMs: row.max, avgWaitMs: Math.round(row.sum / row.stalls),
      byReason: Object.fromEntries([...row.byReason.entries()].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]))),
    };
  }).sort((a, b) => b.stalls - a.stalls || compareText(a.roleKey, b.roleKey));

  // ② 지시서 발행 → 자동 배정 지연(같은 taskId).
  const issuedAt = new Map<string, number>();
  for (const record of activity) {
    if (record.kind !== 'task.issued' || record.projectId !== options.projectId || record.taskId === null) continue;
    const at = Date.parse(record.at);
    if (!Number.isFinite(at)) continue;
    const prior = issuedAt.get(record.taskId);
    if (prior === undefined || at < prior) issuedAt.set(record.taskId, at);
  }
  // 가장 이른 배정 성공 줄을 먼저 정하고(중복 줄이 창 경계에 걸쳐도) 그 줄이 창 안일 때만 센다: 창 안의 중복을 발행 시각과 짝지어 지연을 부풀리지 않는다.
  const earliest = new Map<string, AuditEntry>();
  const everAccepted = new Set<string>();
  for (const entry of entries) {
    if (entry.action !== 'auto-dispatch' || entry.ok !== true || entry.taskId === null) continue;
    everAccepted.add(entry.taskId);
    const prior = earliest.get(entry.taskId);
    if (prior === undefined || entry.atMs < prior.atMs) earliest.set(entry.taskId, entry);
  }
  const accepted = new Map([...earliest].filter(([, entry]) => inWindow(entry.atMs)));
  const delays: number[] = [];
  let queued = 0;
  let dispatchWithoutIssue = 0;
  for (const [taskId, entry] of accepted) {
    const issued = issuedAt.get(taskId);
    if (issued === undefined || entry.atMs < issued) { dispatchWithoutIssue += 1; continue; }
    delays.push(entry.atMs - issued);
    if (entry.reasons === 'queued') queued += 1;
  }
  delays.sort((a, b) => a - b);
  let issuedWithoutDispatch = 0;
  for (const [taskId, at] of issuedAt) if (inWindow(at) && !everAccepted.has(taskId)) issuedWithoutDispatch += 1;
  const sum = delays.reduce((total, value) => total + value, 0);

  // ③ 한도 소진 교체(`failover-swap`): AI·역할 등급·이유별.
  const groups = new Map<string, { cli: string; rank: string; reason: string; count: number; failed: number }>();
  let total = 0;
  let failed = 0;
  for (const entry of entries) {
    if (entry.kind !== 'chat' || entry.action !== 'failover-swap' || !inWindow(entry.atMs)) continue;
    const cli = safeCli(entry.cli);
    const rank = safeRank(entry.rank);
    const reason = safeReason(entry.reason, 'unspecified');
    const key = `${cli}|${rank}|${reason}`;
    const group = groups.get(key) ?? { cli, rank, reason, count: 0, failed: 0 };
    group.count += 1;
    total += 1;
    if (entry.ok === false) { group.failed += 1; failed += 1; }
    groups.set(key, group);
  }

  return {
    waits: {
      totalStalls, byRole,
      dispatchLatency: {
        count: delays.length, avgMs: delays.length === 0 ? null : Math.round(sum / delays.length), medianMs: median(delays), maxMs: delays.length === 0 ? null : delays[delays.length - 1]!,
        queued, issuedWithoutDispatch, dispatchWithoutIssue,
      },
    },
    quotaSwaps: { total, failed, groups: [...groups.values()].sort((a, b) => b.count - a.count || compareText(a.cli, b.cli) || compareText(a.rank, b.rank) || compareText(a.reason, b.reason)) },
  };
}
