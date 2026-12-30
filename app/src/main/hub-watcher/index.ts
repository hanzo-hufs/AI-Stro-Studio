import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { watch } from 'chokidar';
import { HUB_TIMING, type AiId, type HubEvent } from '../../../contracts/hub-events';
import { verifyWorkspaceContract, type ContractCheck } from './contract-verifier';
import { detectDeliverables } from './deliverable-detector';
import { archiveClosureUpdate, CLOSED_TASK_STATUSES, droppedRowsDetail, newlyIssuedRows, parseContracts, parseRoster, parseStatus, statusChanges, type StatusBoard } from './plan-parser';
import { parseReport } from './report-parser';
import { readStable, readStableHashed, systemClock, type HubClock } from './stable-read';
import { formatTaskRejectionDetail, parseTask, parseTaskResult } from './task-parser';
import { readWorkspaceFile, workspaceFile, workspaceRelativePath } from './workspace-path';

export type { HubClock } from './stable-read';
export { verifyContract, verifyWorkspaceContract } from './contract-verifier';
export { evaluatePreflight, evaluateQueue, checkpoint, affectedTasks, resumePolicy } from './queue-evaluator';

const planPaths = {
  '_ai_hub/00_plan/STATUS.md': 'status',
  '_ai_hub/00_plan/STATUS_ARCHIVE.md': 'statusArchive',
  '_ai_hub/00_plan/CONTRACTS.md': 'contracts',
  '_ai_hub/00_plan/ROSTER.md': 'roster',
} as const;
type PlanPath = keyof typeof planPaths;
const area = /^(?:_ai_hub\/(?:00_plan|(?:claude|codex|gemini|copilot|deepseek|grok)\/(?:tasks|reports)))\//;
const directory = /^_ai_hub(?:\/(?:00_plan|(?:claude|codex|gemini|copilot|deepseek|grok)(?:\/(?:tasks|reports))?))?$/;
const taskFile = /^_ai_hub\/(claude|codex|gemini|copilot|deepseek|grok)\/tasks\/(TASK-\d{3,}(?:-(?:R|H)\d+)?)\.md$/;
const reportFile = /^_ai_hub\/(claude|codex|gemini|copilot|deepseek|grok)\/reports\/(TASK-\d{3,}(?:-(?:R|H)\d+)?)_report\.md$/;
const conflictFile = /^(?:STATUS(?:_ARCHIVE)?|CONTRACTS|ROSTER|TASK-\d{3,}(?:-(?:R|H)\d+)?(?:_report)?)(?:-[^/]+| \(\d+\))\.md$/i;
/** 프로젝트를 열 때 한꺼번에 읽는 파일 수의 상한. */
const INITIAL_SCAN_CONCURRENCY = 8;
const isPlan = (key: string): key is PlanPath => Object.hasOwn(planPaths, key);
/** win32 실경로는 대소문자가 흔들리므로 허브 상대경로 비교만 무시한다. */
export function sameHubRelativePath(left: string, right: string): boolean {
  const a = left.replace(/\\/g, '/');
  const b = right.replace(/\\/g, '/');
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
/** STATUS.md에서 아직 열린 작업. 종결(`CLOSED_TASK_STATUSES`)과 반대. */
export const OPEN_TASK_STATUSES: ReadonlySet<string> = new Set(['발행됨', '보완필요', '보고수신']);
const isConflict = (key: string) => area.test(key) && !taskFile.test(key) && !reportFile.test(key)
  && conflictFile.test(key.split('/').at(-1) ?? '');

export interface HubWatchOptions {
  readonly root: string;
  readonly onEvent: (event: HubEvent) => void;
  readonly onStatusBatch?: (events: readonly HubEvent[]) => void;
  readonly clock?: HubClock;
  readonly read?: (relative: string) => Promise<Uint8Array>;
}

interface Observation {
  token?: symbol;
  hash?: string;
  finalHash?: string;
  quarantined?: boolean;
  unknown?: boolean;
  cancelStale?: () => void;
  planRev?: number;
  settling?: boolean;
}

/** 동시에 최대 `max`개만 실행하고 나머지는 들어온 순서대로 기다린다. */
function createLimiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (run: () => Promise<void>): Promise<void> => {
    if (running < max) running += 1;
    else await new Promise<void>((resolve) => { waiting.push(resolve); });
    try {
      await run();
    } finally {
      // 기다리는 작업이 있으면 자리를 그대로 넘긴다.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

function reportIdentity(match: RegExpExecArray) {
  return { ai: match[1] as AiId, taskId: match[2]! };
}

export function createHubObserver(options: HubWatchOptions) {
  const clock = options.clock ?? systemClock;
  const root = path.resolve(options.root);
  const read = options.read ?? (async (relative) => {
    const file = await workspaceFile(root, relative);
    const canonicalRoot = await realpath(root);
    const resolvedRelative = path.relative(canonicalRoot, file.resolved).replace(/\\/g, '/');
    if (!sameHubRelativePath(resolvedRelative, file.name)) {
      throw new Error('Hub file resolves to an alternate path');
    }
    return readWorkspaceFile(file);
  });
  const observations = new Map<string, Observation>();
  const tasks = new Map<string, NonNullable<ReturnType<typeof parseTask>>>();
  let plans: { status?: ReturnType<typeof parseStatus>; contracts?: ReturnType<typeof parseContracts>;
    roster?: ReturnType<typeof parseRoster>; statusArchive?: ReturnType<typeof parseStatus> } = {};
  let archiveClosed = new Set<string>();
  let closed = false;
  /** TASK-259: 상태표보다 먼저 읽힌 지시서 형식 오류. 종결이 확인되면 버리고, 열린/미등록이면 경고한다. */
  const pendingTaskReadFailed = new Map<string, { key: string; detail: string }>();
  /** 초기 스캔에서 읽지 않은 종결 지시서(경로 → 작업 ID). 상태표에서 다시 열리면 그때 읽는다. */
  const skippedClosedTasks = new Map<string, string>();
  /** 마지막으로 알린 현황판 누락 행 문구(같은 누락을 저장할 때마다 다시 알리지 않는다). */
  let reportedDropped: string | null = null;

  function relative(filename: string) {
    return workspaceRelativePath(path.isAbsolute(filename) ? path.relative(root, filename) : filename);
  }

  function warning(code: 'READ_FAILED' | 'CONFLICT_COPY' | 'REV_DRIFT', key: string, detail: string) {
    if (!closed) options.onEvent({ type: 'hub.warning', code, path: key, detail });
  }

  function invalidatePlan(key: string) {
    if (isPlan(key)) delete plans[planPaths[key]];
    if (taskFile.test(key)) tasks.delete(key);
  }

  function taskLifecycle(taskId: string): 'closed' | 'open' | 'unregistered' | 'unknown' {
    const statusRow = plans.status?.rows.find((row) => row.id === taskId);
    const archiveRow = plans.statusArchive?.rows.find((row) => row.id === taskId);
    const row = statusRow ?? archiveRow;
    if (row) return CLOSED_TASK_STATUSES.has(row.state) ? 'closed' : 'open';
    if (plans.status !== undefined) return 'unregistered';
    return 'unknown';
  }

  function warnTaskReadFailed(key: string, detail: string): void {
    warning('READ_FAILED', key, detail);
  }

  function emitOrDeferTaskReadFailed(taskId: string, key: string, detail: string): void {
    const lifecycle = taskLifecycle(taskId);
    if (lifecycle === 'closed') {
      pendingTaskReadFailed.delete(taskId);
      return;
    }
    if (lifecycle === 'open' || lifecycle === 'unregistered') {
      pendingTaskReadFailed.delete(taskId);
      warnTaskReadFailed(key, detail);
      return;
    }
    pendingTaskReadFailed.set(taskId, { key, detail });
  }

  function flushPendingTaskReadFailed(includeUnknown = false): void {
    for (const [taskId, pending] of [...pendingTaskReadFailed]) {
      const lifecycle = taskLifecycle(taskId);
      if (lifecycle === 'unknown' && !includeUnknown) continue;
      pendingTaskReadFailed.delete(taskId);
      if (lifecycle !== 'closed') warnTaskReadFailed(pending.key, pending.detail);
    }
  }

  /** 다시 열린 작업의 지시서를 상태 변경보다 먼저 읽는다(처음부터 읽어 둔 것과 같은 순서). */
  async function readReopenedTasks(board: StatusBoard): Promise<void> {
    if (skippedClosedTasks.size === 0) return;
    const open = new Set(board.rows.filter((row) => !CLOSED_TASK_STATUSES.has(row.state)).map((row) => row.id));
    await Promise.all([...skippedClosedTasks].filter(([, taskId]) => open.has(taskId)).map(([taskKey]) => refresh(taskKey, true)));
  }

  function publishStatusChanges(key: string, changes: readonly HubEvent[]): void {
    if (changes.length === 0) return;
    try {
      if (options.onStatusBatch) options.onStatusBatch(changes);
      else changes.forEach(options.onEvent);
    } catch (error) {
      warning('READ_FAILED', key, error instanceof Error ? error.message : '상태 변경 콜백 처리 중 오류가 발생했습니다.');
    }
  }

  function publishArchiveClosure() {
    const activeIds = new Set(plans.status?.rows.map((row) => row.id));
    const closedRows = (plans.statusArchive?.rows ?? [])
      .filter((row) => !activeIds.has(row.id) && CLOSED_TASK_STATUSES.has(row.state));
    const ids = new Set(closedRows.map((row) => row.id));
    if (ids.size === archiveClosed.size && [...ids].every((id) => archiveClosed.has(id))) return;
    archiveClosed = ids;
    options.onEvent(archiveClosureUpdate(ids, new Map(closedRows.map((row) => [row.id, row.state]))));
  }

  async function refresh(filename: string, allowMissing = false, skipClosedTask = false): Promise<void> {
    const key = relative(filename);
    if (!key || closed) return;
    if (isConflict(key)) {
      warning('CONFLICT_COPY', key, '동기화 충돌 사본을 제외했습니다.');
      return;
    }
    const task = taskFile.exec(key);
    const report = reportFile.exec(key);
    if (!task && !report && !isPlan(key)) return;
    if (skipClosedTask && task && taskLifecycle(task[2]!) === 'closed') {
      skippedClosedTasks.set(key, task[2]!);
      return;
    }

    let record = observations.get(key);
    if (!record) {
      record = {};
      observations.set(key, record);
    }
    const current = Symbol();
    record.token = current;
    record.settling = true;
    const pendingRecord = record;
    const active = () => !closed && pendingRecord.token === current;
    const emitReport = (state: 'SETTLING' | 'UNKNOWN') => {
      if (report && active()) options.onEvent({ type: 'report.state', ...reportIdentity(report), state });
    };

    let hash: string;
    let text: string;
    try {
      const stable = await readStableHashed(() => read(key), clock, active);
      if (!active()) return;
      hash = stable.hash;
      if (record.hash === hash && !record.unknown) {
        record.settling = false;
        return;
      }
      text = new TextDecoder('utf-8', { fatal: true }).decode(stable.bytes);
    } catch (error) {
      if (!active()) return;
      if (allowMissing && (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        observations.delete(key);
        return;
      }
      record.cancelStale?.();
      record.unknown = true;
      record.settling = false;
      if (record.finalHash) record.quarantined = true;
      if (key !== '_ai_hub/00_plan/STATUS_ARCHIVE.md') invalidatePlan(key);
      if (key === '_ai_hub/00_plan/STATUS.md') publishArchiveClosure();
      warning('READ_FAILED', key, error instanceof Error ? error.message : '파일을 안정적으로 읽지 못했습니다.');
      emitReport('UNKNOWN');
      return;
    }

    const priorHash = record.hash;
    function acceptSnapshot(state: Observation) {
      state.hash = hash;
      state.unknown = false;
      state.settling = false;
      state.cancelStale?.();
      state.cancelStale = undefined;
    }
    if (report) {
      if (record.quarantined || (record.finalHash && record.finalHash !== hash)) {
        const firstQuarantine = !record.quarantined;
        acceptSnapshot(record);
        if (firstQuarantine) emitReport('SETTLING');
        record.quarantined = true;
        if (firstQuarantine) emitReport('UNKNOWN');
        warning('REV_DRIFT', key, '완결된 보고서가 변경되어 재검토가 필요합니다.');
        return;
      }
      const { ai, taskId } = reportIdentity(report);
      const parsed = parseReport(text, ai, taskId, clock.now());
      // 준비 중 새 변경을 관찰하면 이전 스냅샷은 발행하지 않는다.
      const artifacts = await detectDeliverables(root, parsed, () => clock.now());
      if (!active()) return;
      acceptSnapshot(record);
      emitReport('SETTLING');
      if (parsed.event.state === 'COMPLETE') record.finalHash = hash;
      options.onEvent(parsed.event);
      for (const event of artifacts) if (active()) options.onEvent(event);
      if (parsed.event.state === 'IN_PROGRESS' && parsed.event.heartbeatAt && !closed) {
        const untilStale = Date.parse(parsed.event.heartbeatAt) + HUB_TIMING.heartbeatStaleMs - clock.now();
        record.cancelStale = clock.schedule(() => {
          if (!closed && record.hash === hash && !record.unknown) options.onEvent({ ...parsed.event, state: 'STALE' });
        }, Math.max(0, untilStale));
      }
      return;
    }

    acceptSnapshot(record);
    if (task) {
      skippedClosedTasks.delete(key);
      const { ai, taskId } = reportIdentity(task);
      const result = parseTaskResult(text, ai, taskId);
      if (result.task && result.task.contractRefsValid) {
        tasks.set(key, result.task);
        pendingTaskReadFailed.delete(taskId);
        options.onEvent(result.task.event);
      } else {
        tasks.delete(key);
        // TASK-198: 어느 지시서의 어떤 필드가 왜 거부됐는지 경고 detail에 담는다(기존 문구의 의미는 유지).
        // TASK-259: 이미 종결된 옛 지시서의 형식 경고는 재시작 토스트로 올리지 않는다.
        const detail = result.rejection === null
          ? '지시서 필수 필드 또는 계약 참조를 확인할 수 없습니다.'
          : formatTaskRejectionDetail(key, result.rejection);
        emitOrDeferTaskReadFailed(taskId, key, detail);
      }
      return;
    }

    if (key === '_ai_hub/00_plan/STATUS_ARCHIVE.md') {
      plans.statusArchive = parseStatus(text);
      publishArchiveClosure();
      flushPendingTaskReadFailed();
    } else if (key === '_ai_hub/00_plan/ROSTER.md') {
      plans.roster = parseRoster(text);
    } else if (key === '_ai_hub/00_plan/STATUS.md' || key === '_ai_hub/00_plan/CONTRACTS.md') {
      const update = key.endsWith('/STATUS.md') ? parseStatus(text) : parseContracts(text);
      const dropped = 'rows' in update ? droppedRowsDetail(update) : null;
      const duplicateIds = 'rows' in update
        ? new Set(update.rows.map((row) => row.id)).size !== update.rows.length
        : new Set(update.entries.map((entry) => entry.id)).size !== update.entries.length;
      if (update.rev === null || duplicateIds || (record.planRev !== undefined && (
        update.rev < record.planRev || (update.rev === record.planRev && priorHash !== undefined && priorHash !== hash)
      ))) {
        const sameRevStatusEdit = key === '_ai_hub/00_plan/STATUS.md' && 'rows' in update && !duplicateIds
          && record.planRev !== undefined && update.rev === record.planRev
          && priorHash !== undefined && priorHash !== hash;
        if (sameRevStatusEdit) {
          const issued = newlyIssuedRows(plans.status, update);
          if (issued.length > 0) {
            await readReopenedTasks(update);
            if (closed || record.hash !== hash || record.unknown) return;
          }
          plans.status = update;
          publishStatusChanges(key, issued);
        } else {
          invalidatePlan(key);
          if (update.rev === null && 'rows' in update && !duplicateIds) plans.status = update;
        }
        warning('REV_DRIFT', key, '계획 문서의 리비전을 확인할 수 없거나 변경과 리비전이 일치하지 않습니다.' + (dropped === null ? '' : ` ${dropped}`));
        reportedDropped = dropped;
      } else {
        if ('rows' in update && skippedClosedTasks.size > 0) {
          await readReopenedTasks(update);
          // 읽는 동안 더 새 상태표를 받았으면 그쪽이 이전 상태표와 비교해 알린다.
          if (closed || record.hash !== hash || record.unknown) return;
        }
        record.planRev = update.rev;
        if ('rows' in update) {
          const changes = statusChanges(plans.status?.rev === null ? undefined : plans.status, update);
          plans.status = update;
          publishStatusChanges(key, changes);
          if (dropped !== null && dropped !== reportedDropped) warning('READ_FAILED', key, dropped);
          reportedDropped = dropped;
        } else plans.contracts = update;
      }
      if (key === '_ai_hub/00_plan/STATUS.md') {
        publishArchiveClosure();
        flushPendingTaskReadFailed();
      }
    }
  }

  async function checkContracts(filename: string): Promise<readonly ContractCheck[] | undefined> {
    const key = relative(filename);
    const task = key && tasks.get(key);
    const registry = plans.contracts;
    if (!key || !task || !task.contractRefsValid || !registry || !plans.status || plans.status.rev === null || closed) return;
    const witnesses = [key, '_ai_hub/00_plan/CONTRACTS.md', '_ai_hub/00_plan/STATUS.md']
      .map((file) => ({ file, state: observations.get(file), token: observations.get(file)?.token }));
    const unchanged = () => !closed && witnesses.every(({ file, state, token }) =>
      !!state && !state.settling && !state.unknown && observations.get(file) === state && state.token === token);
    if (!unchanged()) return;

    try {
      const checks: ContractCheck[] = [];
      for (const ref of task.event.contracts) {
        const entries = registry.entries.filter((entry) =>
          workspaceRelativePath(entry.path) === workspaceRelativePath(ref.path) && (!ref.id || entry.id === ref.id));
        if (entries.length !== 1) {
          warning('REV_DRIFT', key, '계약 등록부에 일치하는 정본 행이 하나여야 합니다.');
          return;
        }
        checks.push(await verifyWorkspaceContract(root, ref, entries[0],
          (_filename, file) => readStable(() => readWorkspaceFile(file), clock, unchanged)));
      }
      if (!unchanged()) return;
      for (const witness of witnesses) {
        const latest = await readStableHashed(() => read(witness.file), clock, unchanged);
        if (latest.hash !== witness.state?.hash) {
          warning('REV_DRIFT', witness.file, '계약을 읽는 동안 스냅샷이 변경되었습니다.');
          return;
        }
      }
      if (!unchanged()) return;
      for (const check of checks) options.onEvent(check.event);
      return checks;
    } catch (error) {
      if (unchanged()) warning('READ_FAILED', key, error instanceof Error ? error.message : '계약 읽기 실패');
    }
  }

  function remove(filename: string): void {
    const key = relative(filename);
    if (!key || closed) return;
    const previous = observations.get(key);
    if (previous) {
      previous.token = undefined;
      previous.cancelStale?.();
      previous.hash = undefined;
      if (previous.finalHash) previous.quarantined = true;
      else observations.delete(key);
    }
    invalidatePlan(key);
    skippedClosedTasks.delete(key);
    if (key === '_ai_hub/00_plan/STATUS.md' || key === '_ai_hub/00_plan/STATUS_ARCHIVE.md') {
      publishArchiveClosure();
      flushPendingTaskReadFailed();
    }
    const removedTask = taskFile.exec(key);
    if (removedTask) pendingTaskReadFailed.delete(removedTask[2]!);
    const report = reportFile.exec(key);
    if (report) options.onEvent({ type: 'report.state', ...reportIdentity(report), state: 'ABSENT' });
  }

  function close() {
    closed = true;
    for (const state of observations.values()) state.cancelStale?.();
    observations.clear();
    tasks.clear();
    pendingTaskReadFailed.clear();
    skippedClosedTasks.clear();
    plans = {};
  }

  /** TASK-244: 아카이브에만 있고 닫힌 상태인 행(활성 `STATUS.md`에 같은 ID가 있으면 제외) — 재시작 점검의 상태표 보강용 읽기 전용 값. */
  function archiveClosedRows() {
    const activeIds = new Set(plans.status?.rows.map((row) => row.id));
    return (plans.statusArchive?.rows ?? [])
      .filter((row) => !activeIds.has(row.id) && CLOSED_TASK_STATUSES.has(row.state))
      .map((row) => ({ id: row.id, state: row.state }));
  }

  function snapshot() {
    const { statusArchive: _archive, ...activePlans } = plans;
    return { ...activePlans, archiveClosedRows: archiveClosedRows(), tasks: [...tasks.values()] };
  }

  return { refresh, remove, close, checkContracts, snapshot, flushPendingTaskReadFailed };
}

export function watchHub(options: HubWatchOptions): Pick<ReturnType<typeof createHubObserver>, 'snapshot' | 'checkContracts'> & {
  close(): Promise<void>;
  isInitialScanning?: () => boolean;
} {
  const root = path.resolve(options.root);
  const observer = createHubObserver({ ...options, root });
  const watcher = watch(path.join(root, '_ai_hub'), {
    awaitWriteFinish: { stabilityThreshold: HUB_TIMING.settleMs, pollInterval: 50 },
    followSymlinks: false,
    ignoreInitial: false,
    ignored(filename) {
      const key = path.relative(root, filename).replace(/\\/g, '/');
      return !!key && !(directory.test(key) || taskFile.test(key) || reportFile.test(key) || isPlan(key) || isConflict(key));
    },
  });
  let closed = false;
  let ready = false;
  let plansLoaded = false;
  let pendingInitialAdds = 0;
  const limitInitialScan = createLimiter(INITIAL_SCAN_CONCURRENCY);
  /** 차례를 기다리는 초기 파일. 읽기 전에 삭제되면 빼서 없는 파일의 읽기 오류를 내지 않는다. */
  const queuedInitialAdds = new Set<string>();
  const reportError = (error: unknown) => {
    if (!closed) options.onEvent({ type: 'hub.warning', code: 'READ_FAILED', path: '_ai_hub', detail: String(error) });
  };
  const flushInitialWarnings = () => {
    if (!closed && plansLoaded && ready && pendingInitialAdds === 0) observer.flushPendingTaskReadFailed(true);
  };
  const initialPlans = (async () => {
    // 활성 현황판을 먼저 적용해 아카이브에 남은 동일 ID의 종결 상태를 덮어쓴다. CONTRACTS.md도 함께 올려 시작 직후 D1 P-4를 막지 않는다.
    for (const key of ['_ai_hub/00_plan/STATUS.md', '_ai_hub/00_plan/STATUS_ARCHIVE.md', '_ai_hub/00_plan/CONTRACTS.md']) {
      if (closed) return;
      try {
        await lstat(path.join(root, key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') continue;
      }
      await observer.refresh(key, true);
    }
  })().catch(reportError).finally(() => { plansLoaded = true; flushInitialWarnings(); });
  const onFile = (filename: string) => {
    if (!closed) void initialPlans.then(() => observer.refresh(filename)).catch(reportError);
  };
  const onInitialFile = (filename: string) => {
    if (closed) return;
    pendingInitialAdds++;
    queuedInitialAdds.add(filename);
    void initialPlans.then(() => limitInitialScan(async () => {
      if (queuedInitialAdds.delete(filename)) await observer.refresh(filename, false, true);
    })).catch(reportError).finally(() => {
      pendingInitialAdds--;
      flushInitialWarnings();
    });
  };
  watcher.on('add', filename => (ready ? onFile : onInitialFile)(filename))
    .on('ready', () => { ready = true; flushInitialWarnings(); })
    .on('change', filename => onFile(filename))
    .on('unlink', filename => { queuedInitialAdds.delete(filename); void initialPlans.then(() => observer.remove(filename)).catch(reportError); })
    .on('error', reportError);
  return {
    snapshot: observer.snapshot,
    checkContracts: observer.checkContracts,
    isInitialScanning: () => !closed && (!plansLoaded || !ready || pendingInitialAdds > 0),
    async close() { closed = true; observer.close(); await watcher.close(); },
  };
}
