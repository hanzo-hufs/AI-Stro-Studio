import { createHash } from 'node:crypto';
import { readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { CHAT_STORE_LIMITS } from '../../../contracts/protocol-engine';
import { hasCompleteMarker, type AiId, type HubEvent, type ReportState } from '../../../contracts/hub-events';
import { indexSchema, sessionSchema } from '../chat-store/validation';
import { parseTask } from '../hub-watcher/task-parser';
import { parseReport } from '../hub-watcher/report-parser';
import { inside, workspaceFile } from '../hub-watcher/workspace-path';
import type { RestartDispatchEvidence, RestartScanInput, RestartSessionEvidence, RestartTask } from './scan';

const AIS = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const;
const TASK_FILE = /^(TASK-\d{3}(?:-(?:R|H)\d+)?)\.md$/;
const REPORT_FILE = /^(TASK-\d{3}(?:-(?:R|H)\d+)?)_report\.md$/;
const KICKOFF = /^(TASK-\d{3}(?:-(?:R|H)\d+)?) 진행해(?: \(우회 배정: 지시서 경로 _ai_hub\/(?:claude|codex|gemini|copilot|deepseek|grok)\/tasks\/\1\.md\))?\s*$/;
const DOCUMENT_LIMIT = 2 * 1024 * 1024;

function objects(raw: string): Record<string, unknown>[] {
  return raw.split('\n').flatMap(line => {
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === 'object' && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
    } catch { return []; }
  });
}

async function readScoped(root: string, relative: string, maxBytes = DOCUMENT_LIMIT): Promise<string | null> {
  try {
    const file = await workspaceFile(root, relative);
    if (file.sizeBytes > maxBytes) return null;
    return await readFile(file.resolved, 'utf8');
  } catch { return null; }
}

async function namesIn(root: string, directory: string): Promise<string[]> {
  try {
    const resolved = await realpath(path.join(root, directory));
    if (!inside(root, resolved)) return [];
    return (await readdir(resolved, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name);
  } catch { return []; }
}

/** TASK-205: 시작 스캔 건너뜀 ID 전체(감사 줄의 앞 10개를 넘는 분). 재시작 점검 분류를 유지한다. */
export const INITIAL_SCAN_SKIPS_FILE = 'dispatch-initial-scan.json';
export const INITIAL_SCAN_SKIP_AUDIT_LIMIT = 10;

function validTaskId(id: string): boolean {
  return TASK_FILE.test(`${id}.md`);
}

function skipIdsFromReasons(taskId: unknown, reasons: unknown): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    if (!validTaskId(value) || seen.has(value)) return;
    seen.add(value);
    ids.push(value);
  };
  if (typeof taskId === 'string') push(taskId);
  if (typeof reasons === 'string') {
    for (const part of reasons.split(',')) push(part.trim());
  }
  return ids;
}

export function skipIdsFromSidecar(raw: string | null, projectId: string): string[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const rows = (parsed as { byProject?: unknown })['byProject'];
    if (rows === null || typeof rows !== 'object' || Array.isArray(rows)) return [];
    const list = (rows as Record<string, unknown>)[projectId];
    if (!Array.isArray(list)) return [];
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      if (typeof item !== 'string' || !validTaskId(item) || seen.has(item)) continue;
      seen.add(item);
      ids.push(item);
    }
    return ids;
  } catch { return []; }
}

function optionalDispatchAt(row: Record<string, unknown>): number | undefined {
  const at = row['at'];
  if (typeof at !== 'string') return undefined;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : undefined;
}

function withDispatchAt(row: Record<string, unknown>, evidence: RestartDispatchEvidence): RestartDispatchEvidence {
  const at = optionalDispatchAt(row);
  return at === undefined ? evidence : { ...evidence, at };
}

function pickDispatch(raw: string, projectId: string): RestartDispatchEvidence[] {
  return objects(raw).flatMap((row): RestartDispatchEvidence[] => {
    const { kind, action, taskId, ok, reasons } = row;
    if (kind !== 'dispatch' || row['projectId'] !== projectId) return [];
    if (action === 'skip-initial-scan') {
      return skipIdsFromReasons(taskId, reasons).map(id => ({ taskId: id, status: 'skip' as const }));
    }
    if (typeof taskId !== 'string' || !validTaskId(taskId)) return [];
    if (action === 'auto-dispatch-skip' && reasons === 'preflight') return [{ taskId, status: 'preflight' }];
    if (action === 'auto-dispatch' && ok === true && reasons !== 'queued') {
      return [withDispatchAt(row, { taskId, status: 'accepted' })];
    }
    if (action === 'auto-dispatch' && ok === false && reasons === 'rejected') return [{ taskId, status: 'rejected' }];
    return [];
  });
}

function readTranscript(raw: string, startedAt: number): Pick<RestartSessionEvidence, 'lastInput' | 'dispatchedTasks'> {
  const dispatchedTasks = new Set<string>();
  let lastTurn: string | undefined;
  let lastInput: RestartSessionEvidence['lastInput'];
  for (const row of objects(raw)) {
    const at = typeof row['at'] === 'string' ? Date.parse(row['at']) : NaN;
    const { kind, turnId, origin, text } = row;
    if (!Number.isFinite(at) || at >= startedAt || typeof turnId !== 'string') continue;
    // 이전 실행의 승인 레코드에는 아무 경로도 연결하지 않는다. 공급자가 승인 ID를 이미 폐기했을 수 있다.
    if (kind === 'user' && typeof text === 'string') {
      const taskId = origin === 'chain' || origin === 'user' ? KICKOFF.exec(text)?.[1] : undefined;
      if (taskId !== undefined) dispatchedTasks.add(taskId);
      lastTurn = turnId;
      lastInput = { ended: false, ...(taskId === undefined ? {} : { taskId }) };
    } else if (kind === 'turn-end' && turnId === lastTurn && lastInput) lastInput = { ...lastInput, ended: true };
  }
  return { lastInput, dispatchedTasks: [...dispatchedTasks] };
}

export interface RestartCollectOptions {
  readonly root: string;
  readonly userDataDir: string;
  readonly projectId: string;
  readonly startedAt: number;
  readonly now: number;
  readonly roles: readonly { readonly storageKey: string; readonly role: string; readonly resumed?: boolean; readonly taskOwner?: AiId }[];
  readonly statusRows: RestartScanInput['statusRows'];
  readonly warnings: readonly Pick<Extract<HubEvent, { type: 'hub.warning' }>, 'code' | 'path'>[];
  readonly issued: readonly { readonly taskId: string; readonly ai: AiId }[];
  readonly queued: RestartScanInput['queued'];
}

export async function collectRestartScan(options: RestartCollectOptions): Promise<RestartScanInput> {
  const { userDataDir, projectId, now, startedAt } = options;
  const root = await realpath(options.root);
  const [audit, indexFile, skipSidecar, plans] = await Promise.all([
    readScoped(userDataDir, 'audit.jsonl', 5 * 1024 * 1024),
    readScoped(userDataDir, 'chat/index.json'),
    readScoped(userDataDir, INITIAL_SCAN_SKIPS_FILE),
    Promise.all(AIS.map(async ai => ({ ai, files: await namesIn(root, `_ai_hub/${ai}/tasks`),
      reports: await namesIn(root, `_ai_hub/${ai}/reports`) }))),
  ]);
  const rejected = new Set(options.warnings.filter(row => row.code === 'READ_FAILED').map(row => row.path.replace(/\\/g, '/')));
  const issued = new Set(options.issued.map(task => `${task.ai}:${task.taskId}`));
  const drift = new Set<'STATUS' | 'CONTRACTS'>();
  for (const row of options.warnings) {
    if (row.code !== 'REV_DRIFT') continue;
    const match = /^_ai_hub\/00_plan\/(STATUS|CONTRACTS)\.md$/.exec(row.path.replace(/\\/g, '/'));
    if (match) drift.add(match[1] as 'STATUS' | 'CONTRACTS');
  }
  const tasks: RestartTask[] = [];
  const reports = new Map<string, ReportState>();
  // 파일마다 읽기용이고, 여러 큰 저장소 파일을 한 번에 열지 않는다.
  for (const group of plans) {
    for (const file of group.files) {
      const id = TASK_FILE.exec(file)?.[1];
      if (id === undefined) continue;
      const relative = `_ai_hub/${group.ai}/tasks/${file}`;
      const raw = await readScoped(root, relative);
      const parsed = raw === null ? null : parseTask(raw, group.ai, id);
      const slots = options.roles.filter(slot => slot.taskOwner === group.ai);
      tasks.push({ id, ai: group.ai, role: slots.length === 1 ? slots[0]?.role : undefined,
        parsed: parsed?.contractRefsValid === true && (!rejected.has(relative) || issued.has(`${group.ai}:${id}`)) });
    }
    for (const file of group.reports) {
      const id = REPORT_FILE.exec(file)?.[1];
      if (id === undefined || reports.get(id) === 'COMPLETE') continue;
      const raw = await readScoped(root, `_ai_hub/${group.ai}/reports/${file}`);
      // 재시작 점검에서는 헤더 파싱 오류와 파일 끝의 실제 완료 마커를 구분한다.
      const report = raw === null ? 'UNKNOWN' : hasCompleteMarker(raw, id) ? 'COMPLETE' : parseReport(raw, group.ai, id, now).event.state;
      if (!reports.has(id) || report === 'COMPLETE') reports.set(id, report);
    }
  }
  // ChatStore의 조회는 손상 인덱스를 복구하며 디스크에 쓸 수 있어 검사에서는 검증 스키마만 재사용한다.
  let index: unknown;
  try { index = indexFile === null ? null : JSON.parse(indexFile); } catch { index = null; }
  const validated = indexSchema.safeParse(index);
  const sessions: RestartSessionEvidence[] = [];
  for (const slot of options.roles) {
    const hash = createHash('sha256').update(JSON.stringify([projectId, slot.storageKey])).digest('hex').slice(0, 16);
    const name = `h-${hash}.jsonl`;
    const stored = validated.success && validated.data.sessions.some(value => {
      const candidate = sessionSchema.safeParse(value);
      return candidate.success && candidate.data.projectId === projectId && candidate.data.roleKey === slot.storageKey && candidate.data.historyFile === name;
    });
    if (!stored && slot.resumed === undefined) continue;
    const past = stored ? await readScoped(userDataDir, `chat/h-${hash}.1.jsonl`, CHAT_STORE_LIMITS.historyFileBytes) : null;
    const latest = stored ? await readScoped(userDataDir, `chat/${name}`, CHAT_STORE_LIMITS.historyFileBytes) : null;
    sessions.push({ role: slot.role, resumed: slot.resumed, ...readTranscript(`${past ?? ''}\n${latest ?? ''}`, startedAt) });
  }
  const dispatch = pickDispatch(audit ?? '', projectId);
  const knownSkip = new Set(dispatch.filter(row => row.status === 'skip').map(row => row.taskId));
  for (const id of skipIdsFromSidecar(skipSidecar, projectId)) {
    if (knownSkip.has(id)) continue;
    knownSkip.add(id);
    dispatch.push({ taskId: id, status: 'skip' });
  }
  return { statusRows: options.statusRows, tasks, reports, dispatch, sessions,
    queued: options.queued, drift, now };
}
