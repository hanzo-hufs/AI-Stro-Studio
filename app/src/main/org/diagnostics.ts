/**
 * TASK-106 REQ-4: 조직 진단 지표를 Head가 `Read`로 읽는 파일 하나로 내보낸다: `<프로젝트>/_ai_hub/00_plan/ORG_DIAGNOSTICS.json`.
 * - 내용: 부서별 활동(7일·전체), 대기(역할 키·부서별), 지시서 발행→배정 지연, 한도 소진 교체, 요금제 현재값·변경 이력(최근 20건).
 * - 메타데이터만: 이름·건수·시각·숫자만 싣고 명령·프롬프트·경로·토큰값·지시서 번호는 싣지 않는다.
 * - 갱신: 요청이 있을 때만(주기 폴링 없음), 같은 프로젝트에 최소 60초 간격(디바운스), 내용이 직전과 같으면(`generatedAt` 제외) 쓰지 않는다.
 * - 어떤 실패(읽기·집계·쓰기)도 던지지 않는다: 오류 기록 + 감사에 한 줄(실패 상태가 바뀔 때만). 쓰기는 원자적이라 실패하면 이전 파일이 그대로 남는다.
 * - 계약·IPC·설정 스키마는 건드리지 않는다.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';
import { aggregateDeptActivity, type ActivityRecordLike, type DiagnosticsWindow, type RosterRoleLike } from './activity-metrics';
import { AUDIT_TAIL_BYTES, aggregateAudit, parseAuditLines, readFileTail, type AuditEntry } from './audit-metrics';
import { createPlanHistory, sanitizePlan, sanitizeRawLabel, type PlanHistoryEntry, type PlanObservation } from './plan-history';
import type { OverloadObservationInput } from './overload-detector';

export const DIAGNOSTICS_FILE_NAME = 'ORG_DIAGNOSTICS.json';
export const DIAGNOSTICS_MIN_INTERVAL_MS = 60_000;
const SCHEMA_VERSION = 1;
const PLAN_HISTORY_IN_FILE = 20;
const MAX_ROWS = 60;
const MAX_EXISTING_BYTES = 2 * 1024 * 1024;
const ACTIVITY_KINDS = new Set(['turn.completed', 'report.complete', 'task.issued', 'approval.decided']);
const CLI_IDS = new Set(['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok']);

export interface DiagnosticsProject {
  readonly id: string;
  readonly dirPath: string;
  readonly roles: readonly RosterRoleLike[];
}

export interface DiagnosticsLimits {
  /** 감사 파일이 4 MB를 넘어 오래된 줄을 읽지 못했는가. */
  readonly auditTruncated: boolean;
  readonly activityTruncated: boolean;
  /** 손상·모양이 틀려 건너뛴 줄 수(읽은 범위 안). */
  readonly skippedAuditLines: number;
  readonly skippedActivityLines: number;
}

export interface BuildInput {
  readonly now: number;
  readonly projectId: string;
  readonly roles: readonly RosterRoleLike[];
  readonly activity: readonly ActivityRecordLike[];
  readonly audit: readonly AuditEntry[];
  readonly plans: { readonly current: readonly PlanObservation[]; readonly history: readonly PlanHistoryEntry[] };
  readonly limits: DiagnosticsLimits;
}

/** `generatedAt`을 뺀 진단 본문(내용 비교용). 키 순서는 파일과 같다. */
export function buildDiagnosticsBody(input: BuildInput) {
  const windows = {} as Record<DiagnosticsWindow, unknown>;
  for (const window of ['7d', 'all'] as const) {
    const options = { now: input.now, window, projectId: input.projectId, roles: input.roles };
    const activity = aggregateDeptActivity(input.activity, options);
    const audit = aggregateAudit(input.audit, input.activity, options);
    windows[window] = {
      totals: activity.totals,
      depts: activity.depts.slice(0, MAX_ROWS),
      head: activity.head,
      waits: { ...audit.waits, byRole: audit.waits.byRole.slice(0, MAX_ROWS) },
      quotaSwaps: { ...audit.quotaSwaps, groups: audit.quotaSwaps.groups.slice(0, MAX_ROWS) },
    };
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    projectId: input.projectId,
    windows,
    plans: {
      current: input.plans.current.map((entry) => ({ cli: entry.cli, plan: sanitizePlan(entry.plan), source: entry.source, rawLabel: sanitizeRawLabel(entry.rawLabel) })),
      history: input.plans.history.slice(-PLAN_HISTORY_IN_FILE),
    },
    limits: input.limits,
  };
}

/**
 * 파일 모양: `schemaVersion`·`generatedAt`·`projectId`·`windows`·`plans`·`limits`. 본문(`generatedAt` 제외)과 같은 순서로 키를 만든다
 * (내용 비교는 본문 JSON과 디스크 파일에서 `generatedAt`을 뺀 JSON을 견준다). `generatedAt`은 **내용이 바뀐 마지막 시각**이다(같은 내용이면 다시 쓰지 않으므로).
 */
export function composeDiagnosticsFile(body: ReturnType<typeof buildDiagnosticsBody>, at: number) {
  const { schemaVersion, projectId, windows, plans, limits } = body;
  return { schemaVersion, generatedAt: new Date(at).toISOString(), projectId, windows, plans, limits };
}

function parseActivity(content: string): { readonly records: ActivityRecordLike[]; readonly skipped: number } {
  const records: ActivityRecordLike[] = [];
  let skipped = 0;
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let value: unknown;
    try { value = JSON.parse(trimmed); } catch { skipped += 1; continue; }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) { skipped += 1; continue; }
    const record = value as Record<string, unknown>;
    const { at, projectId, cli, dept, kind, taskId, inputTokens, outputTokens, cachedInputTokens } = record;
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof projectId !== 'string' || typeof dept !== 'string'
      || typeof cli !== 'string' || !CLI_IDS.has(cli) || typeof kind !== 'string' || !ACTIVITY_KINDS.has(kind)
      || (taskId !== null && typeof taskId !== 'string')) { skipped += 1; continue; }
    const cached = typeof cachedInputTokens === 'number' && Number.isSafeInteger(cachedInputTokens) && cachedInputTokens > 0
      ? cachedInputTokens : undefined;
    records.push({
      at, projectId, cli: cli as ActivityRecordLike['cli'], dept, kind: kind as ActivityRecordLike['kind'], taskId,
      inputTokens: typeof inputTokens === 'number' ? inputTokens : 0, outputTokens: typeof outputTokens === 'number' ? outputTokens : 0,
      ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    });
  }
  return { records, skipped };
}

export interface OrgDiagnosticsDeps {
  readonly userDataDir: string;
  readonly getProject: (projectId: string) => Promise<DiagnosticsProject | null>;
  /** 유효 요금제와 CLI가 알린 원문 라벨(AI별). 던져도 진단은 요금제 없이 계속된다. */
  readonly plans: () => Promise<readonly PlanObservation[]>;
  readonly now?: () => number;
  readonly onError?: (scope: string, error: unknown) => void;
  readonly audit?: (record: Readonly<Record<string, string | number | boolean | null>>) => void;
  readonly minIntervalMs?: number;
  /**
   * TASK-259: 진단 스냅샷이 만들어질 때 과부하 관측 등 후속 처리에 넘긴다.
   * 없으면 기존과 100% 동일하다. 던져도 진단 쓰기는 계속된다.
   */
  readonly onSnapshot?: (snapshot: OverloadObservationInput) => void | Promise<void>;
}

interface ProjectState {
  lastAttemptAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  running: Promise<void> | null;
  dirty: boolean;
  /** 직전 내보내기가 실패했는가(같은 실패를 60초마다 감사에 쌓지 않으려고: 처음 실패와 회복 뒤 재실패만 남긴다). */
  failing: boolean;
}

const windowsKey = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);

/** `_ai_hub/00_plan`이 프로젝트 안의 실제 폴더일 때만 그 경로를 돌려준다(`QUOTA_STATE.json` 쓰기와 같은 검증). 없으면 null. */
async function hubPlanDir(root: string): Promise<string | null> {
  const expected = path.join(await realpath(root), '_ai_hub', '00_plan');
  const resolved = await realpath(path.join(root, '_ai_hub', '00_plan')).catch(() => null);
  if (resolved === null || windowsKey(resolved) !== windowsKey(expected) || !(await stat(resolved)).isDirectory()) return null;
  return resolved;
}

async function existingComparable(file: string): Promise<string | null> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_EXISTING_BYTES) return null;
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    delete parsed['generatedAt'];
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}

export function createOrgDiagnostics(deps: OrgDiagnosticsDeps) {
  const now = deps.now ?? Date.now;
  const minInterval = deps.minIntervalMs ?? DIAGNOSTICS_MIN_INTERVAL_MS;
  const onError = (scope: string, error: unknown) => { try { deps.onError?.(scope, error); } catch { /* 오류 보고가 앱 흐름을 막지 않는다 */ } };
  const planHistory = createPlanHistory({ file: path.join(deps.userDataDir, 'plan-history.json'), now, onError });
  const states = new Map<string, ProjectState>();
  const inflight = new Set<Promise<void>>();
  let chain: Promise<void> = Promise.resolve();
  let disposed = false;

  const stateOf = (projectId: string): ProjectState => {
    const existing = states.get(projectId);
    if (existing !== undefined) return existing;
    const created: ProjectState = { lastAttemptAt: null, timer: null, running: null, dirty: false, failing: false };
    states.set(projectId, created);
    return created;
  };

  async function exportOnce(projectId: string, state: ProjectState): Promise<void> {
    if (disposed) return;
    try {
      const project = await deps.getProject(projectId);
      if (project === null) return;
      const dir = await hubPlanDir(project.dirPath).catch(() => null);
      if (dir === null) return; // 허브가 없는 프로젝트는 조용히 건너뛴다.

      // 요금제 읽기가 실패했을 때만 현재 요금제를 비운다. 이력 읽기·쓰기가 실패해도 읽은 현재 요금제는 파일에 남긴다.
      let current: readonly PlanObservation[] = [];
      try { current = await deps.plans(); } catch (error) { onError('org.diagnostics.plans', error); }
      // 이력 기록(observe)이 실패해도 이미 있는 이력(recent)은 읽어 싣는다: 두 단계를 따로 감싼다.
      if (current.length > 0) {
        try { await planHistory.observe(current); } catch (error) { onError('org.diagnostics.plans.history', error); }
      }
      let history: readonly PlanHistoryEntry[] = [];
      try { history = await planHistory.recent(PLAN_HISTORY_IN_FILE); } catch (error) { onError('org.diagnostics.plans.history', error); }

      const activityRead = await readFileTail(path.join(deps.userDataDir, 'activity', 'events.jsonl'), AUDIT_TAIL_BYTES);
      const auditRead = await readFileTail(path.join(deps.userDataDir, 'audit.jsonl'), AUDIT_TAIL_BYTES);
      const activity = parseActivity(activityRead?.text ?? '');
      const audit = parseAuditLines(auditRead?.text ?? '', projectId);

      const at = now();
      const input: BuildInput = {
        now: at, projectId, roles: project.roles, activity: activity.records, audit: audit.entries, plans: { current, history },
        limits: { auditTruncated: auditRead?.truncated ?? false, activityTruncated: activityRead?.truncated ?? false, skippedAuditLines: audit.skipped, skippedActivityLines: activity.skipped },
      };
      const body = buildDiagnosticsBody(input);
      try {
        await Promise.resolve(deps.onSnapshot?.({
          at, projectId, roles: project.roles,
          window7d: body.windows['7d'] as OverloadObservationInput['window7d'],
        }));
      } catch (error) { onError('org.diagnostics.overload', error); }
      const comparable = JSON.stringify(body);
      const file = path.join(dir, DIAGNOSTICS_FILE_NAME);
      // 메모리가 아니라 디스크의 현재 파일과 견준다: 파일이 지워졌거나 조작됐으면(또는 다른 도구가 되돌렸으면) 같은 내용이어도 되살린다.
      if (await existingComparable(file) !== comparable) {
        // 집계하는 동안 허브 폴더가 다른 곳을 가리키도록 바뀌지 않았는지 쓰기 직전에 한 번 더 본다.
        if (await hubPlanDir(project.dirPath).catch(() => null) !== dir) return;
        await writeFileAtomically(file, `${JSON.stringify(composeDiagnosticsFile(body, at), null, 2)}\n`);
      }
      state.failing = false;
    } catch (error) {
      onError('org.diagnostics.export', error);
      if (!state.failing) {
        try {
          deps.audit?.({ kind: 'project', at: new Date(now()).toISOString(), action: 'org-diagnostics-failed', projectId, ok: false });
        } catch { /* 감사 기록 실패도 앱 흐름을 막지 않는다 */ }
      }
      state.failing = true;
    }
  }

  function start(projectId: string): void {
    const state = stateOf(projectId);
    if (disposed || state.running !== null) return;
    state.dirty = false;
    state.lastAttemptAt = now();
    // 프로젝트가 여럿이어도 한 줄로 처리한다(같은 큰 감사·활동 파일을 동시에 여러 번 읽지 않는다). `exportOnce`는 던지지 않는다.
    const job = chain.then(() => exportOnce(projectId, state));
    chain = job.catch(() => undefined);
    const running = job.finally(() => {
      state.running = null;
      inflight.delete(running);
      if (state.dirty && !disposed) schedule(projectId);
    });
    state.running = running;
    inflight.add(running);
  }

  function schedule(projectId: string): void {
    const state = stateOf(projectId);
    if (disposed || state.running !== null || state.timer !== null) return;
    // 시계가 거꾸로 가도 대기는 간격을 넘지 않는다.
    const wait = state.lastAttemptAt === null ? 0 : Math.min(minInterval, Math.max(0, state.lastAttemptAt + minInterval - now()));
    if (wait === 0) { start(projectId); return; }
    const timer = setTimeout(() => { state.timer = null; start(projectId); }, wait);
    (timer as { unref?: () => void }).unref?.();
    state.timer = timer;
  }

  return {
    /** 내보내기를 요청한다(실제 쓰기는 디바운스·동일 내용 생략 뒤). 던지지 않는다. */
    request(projectId: string): void {
      if (disposed) return;
      stateOf(projectId).dirty = true;
      schedule(projectId);
    },

    /** 요금제를 관찰해 이력을 갱신한다. 변경이 있었으면 true. 실패하면 false(오류만 기록). */
    async observePlans(): Promise<boolean> {
      try {
        return await planHistory.observe(await deps.plans());
      } catch (error) {
        onError('org.diagnostics.plans', error);
        return false;
      }
    },

    /** 진행 중인 내보내기가 끝날 때까지 기다린다(대기 중인 타이머는 기다리지 않는다). 던지지 않는다. */
    async idle(): Promise<void> {
      while (inflight.size > 0) await Promise.allSettled([...inflight]);
    },

    /** 타이머를 정리하고 진행 중인 쓰기를 마친 뒤 이후 요청을 무시한다. */
    async dispose(): Promise<void> {
      disposed = true;
      for (const state of states.values()) {
        if (state.timer !== null) clearTimeout(state.timer);
        state.timer = null;
      }
      while (inflight.size > 0) await Promise.allSettled([...inflight]);
    },
  };
}
