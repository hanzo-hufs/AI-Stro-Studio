import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { CliId } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import { writeFileAtomically } from '../projects/atomic-file';
import { dispatchRoleKey, dispatchTaskKey, validDispatchTarget, type createDispatchRunner, type DispatchLiveRole, type DispatchRequest, type DispatchResult } from './dispatch-confirm';
import { DEFAULT_TASK_PRIORITY, readTaskPriority, TASK_PRIORITIES, type TaskPriority } from './task-priority';

export interface DispatchQueueItem extends DispatchRequest {
  readonly cli: CliId;
  readonly stableRole: string;
  readonly allowHighCost: boolean;
  /** 사용자 클릭이 아니라 권한 정책이 배정을 허용했다. 대기 후 착수할 때 정책을 다시 판정한다. */
  readonly auto?: true;
  readonly queuedAt: number;
  readonly priority: TaskPriority;
}

export type QueuedDispatchItem = DispatchQueueItem;

interface QueueStorage {
  load(): Promise<readonly DispatchQueueItem[]>;
  save(items: readonly DispatchQueueItem[]): Promise<void>;
}

const CLI_IDS = new Set<string>(['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok']);

type StoredQueueItem = Omit<DispatchQueueItem, 'priority'> & { readonly priority?: TaskPriority };

function isQueueItem(raw: unknown): raw is StoredQueueItem {
  if (typeof raw !== 'object' || raw === null) return false;
  const item = raw as Partial<DispatchQueueItem>;
  return typeof item.projectId === 'string' && item.projectId !== '' && typeof item.taskId === 'string' && typeof item.roleKey === 'string'
    && validDispatchTarget(item.taskId, item.roleKey) && typeof item.stableRole === 'string' && item.stableRole !== ''
    && typeof item.cli === 'string' && CLI_IDS.has(item.cli) && typeof item.allowHighCost === 'boolean'
    && (item.auto === undefined || item.auto === true)
    && typeof item.queuedAt === 'number' && Number.isFinite(item.queuedAt)
    && (item.priority === undefined || item.priority === 0 || item.priority === 1 || item.priority === 2 || item.priority === 3)
    && typeof item.selection?.model === 'string' && (item.selection.effort === null || typeof item.selection.effort === 'string');
}

export function dispatchQueueStorage(userDataDir: string): QueueStorage {
  const file = path.join(userDataDir, 'dispatch-queue.json');
  return {
    async load() {
      const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '[]';
        throw error;
      });
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed) || !parsed.every(isQueueItem)) throw new Error('배정 대기열 저장 형식을 확인할 수 없습니다.');
        const keys = new Set(parsed.map(item => dispatchTaskKey(item.projectId, item.taskId)));
        if (keys.size !== parsed.length) throw new Error('저장된 배정 대기열에 중복 지시서가 있습니다.');
        return parsed.map(item => ({ ...item, priority: item.priority ?? DEFAULT_TASK_PRIORITY }));
      } catch {
        const backup = `${file}.corrupt-${Date.now()}`;
        await rename(file, backup).catch(() => undefined);
        return [];
      }
    },
    async save(items) {
      await mkdir(userDataDir, { recursive: true });
      await writeFileAtomically(file, JSON.stringify(items.map(({ projectId, taskId, roleKey, stableRole, cli, selection, allowHighCost, auto, queuedAt, priority }) => ({
        projectId, taskId, roleKey, stableRole, cli, selection: { model: selection.model, effort: selection.effort }, allowHighCost, ...(auto ? { auto } : {}), queuedAt, priority,
      }))) + '\n');
    },
  };
}

export interface QueueDeps {
  readonly storage: QueueStorage;
  readonly runner: ReturnType<typeof createDispatchRunner>;
  readonly roleState: (projectId: string, roleKey: string) => DispatchLiveRole;
  readonly isPaused: (projectId: string) => boolean;
  readonly quotaBlocked?: (cli: string) => boolean;
  /** 자동 배정 항목을 착수 직전의 권한 정책으로 다시 판정한다. 거부 사유 또는 null(허용). */
  readonly autoRejection?: (item: DispatchQueueItem) => Promise<string | null>;
  readonly notice: (item: DispatchQueueItem, level: 'info' | 'warning', text: string) => void | Promise<void>;
  readonly onError: (error: unknown) => void;
  readonly onDropped?: (item: QueuedDispatchItem, reason: string) => void;
  readonly onStall?: (event: { readonly action: 'dispatch-stalled' | 'dispatch-unstuck'; readonly projectId: string;
    readonly roleKey: string; readonly taskId: string; readonly reason: string; readonly state: SessionState | null; readonly waitMs: number }) => void;
}

type Submission = DispatchResult | { readonly outcome: 'queued'; readonly response: DispatchResult['response'] };
const rejected = (error: string): DispatchResult => ({ outcome: 'rejected', response: { ok: false, sessionId: null, error } });
const STORAGE_ERROR = '배정 대기열을 저장할 수 없습니다.';
const SAVE_DEBOUNCE_MS = 100;
const STALL_MS = 120_000;
const STALL_SCAN_MS = 30_000;
const STALL_REPEAT_MS = 300_000;
const sameRole = (item: DispatchQueueItem, projectId: string, roleKey: string) => item.projectId === projectId && item.roleKey === roleKey;
const compare = (a: DispatchQueueItem, b: DispatchQueueItem) => a.priority - b.priority || a.queuedAt - b.queuedAt;

function insert(items: readonly DispatchQueueItem[], item: DispatchQueueItem): readonly DispatchQueueItem[] {
  const at = items.findIndex(entry => sameRole(entry, item.projectId, item.roleKey) && compare(entry, item) > 0);
  return at === -1 ? [...items, item] : [...items.slice(0, at), item, ...items.slice(at)];
}

function sortRoles(items: readonly DispatchQueueItem[]): readonly DispatchQueueItem[] {
  const groups = new Map<string, DispatchQueueItem[]>();
  for (const item of items) {
    const key = dispatchRoleKey(item.projectId, item.roleKey);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  // 역할 간 위치는 그대로 두고, 각 역할의 정렬된 항목만 다시 채운다.
  for (const group of groups.values()) group.sort(compare).reverse();
  return items.map(item => groups.get(dispatchRoleKey(item.projectId, item.roleKey))!.pop()!);
}

export function createDispatchQueue(deps: QueueDeps) {
  const active = new Map<string, DispatchQueueItem>();
  const idleSignals = new Set<string>();
  const closedProjects = new Set<string>();
  const executions = new Set<Promise<Submission>>();
  const lastStall = new Map<DispatchQueueItem, number>();
  let disposed = false;
  let entries: readonly DispatchQueueItem[] = [];
  let storageReady = false;
  let lastQueuedAt = 0;
  let pendingSave: readonly DispatchQueueItem[] | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let saveInFlight: Promise<void> = Promise.resolve();
  let tail = deps.storage.load().then(items => {
    entries = sortRoles(items);
    for (const item of items) lastQueuedAt = Math.max(lastQueuedAt, item.queuedAt);
    storageReady = true;
  }).catch(deps.onError);

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  function flushSave(): Promise<void> {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (pendingSave === null) return saveInFlight;
    const run = async (): Promise<void> => {
      while (pendingSave !== null) {
        const next = pendingSave;
        pendingSave = null;
        await deps.storage.save(next);
      }
    };
    const nextFlight = saveInFlight.then(run, run);
    saveInFlight = nextFlight.then(() => undefined, () => undefined);
    return nextFlight;
  }

  async function save(next: readonly DispatchQueueItem[]): Promise<void> {
    entries = next;
    pendingSave = next;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void flushSave().catch(deps.onError);
    }, SAVE_DEBOUNCE_MS);
    saveTimer.unref?.();
  }

  async function remove(item: DispatchQueueItem): Promise<void> {
    if (entries.includes(item)) await save(entries.filter(entry => entry !== item));
  }

  function isQuotaBlocked(cli: string | undefined): boolean {
    if (cli === undefined || deps.quotaBlocked === undefined) return false;
    try {
      return deps.quotaBlocked(cli) === true;
    } catch {
      return false;
    }
  }

  function blockedBy(projectId: string, roleKey: string, role = deps.roleState(projectId, roleKey), cli?: CliId): string | null {
    if (closedProjects.has(projectId)) return 'closed';
    if (disposed || deps.isPaused(projectId)) return 'paused';
    if (active.has(dispatchRoleKey(projectId, roleKey)) || deps.runner.rolePending(projectId, roleKey)) return 'role-pending';
    if (role.acting && role.actingCli === undefined) return 'acting';
    if (role.approvalCount) return `approvals:${role.approvalCount}`;
    if (role.sending) return 'sending';
    if (cli !== undefined && isQuotaBlocked(cli)) return `quota:${cli}`;
    return role.ready ? null : `not-ready:${role.state ?? 'unknown'}`;
  }

  function recordStall(item: DispatchQueueItem, action: 'dispatch-stalled' | 'dispatch-unstuck', reason: string, state: SessionState | null, now: number): void {
    deps.onStall?.({ action, projectId: item.projectId, roleKey: item.roleKey, taskId: item.taskId, reason, state, waitMs: now - item.queuedAt });
  }

  function scanStalls(): void {
    if (disposed || !storageReady || entries.length === 0) {
      if (entries.length === 0 && lastStall.size > 0) lastStall.clear();
      return;
    }
    void serialize(async () => {
      if (disposed || !storageReady || entries.length === 0) return;
      const queued = new Set(entries);
      for (const item of lastStall.keys()) if (!queued.has(item)) lastStall.delete(item);
      const now = Date.now();
      const rolesToRecover = new Set<string>();
      for (const item of entries) {
        const roleKey = dispatchRoleKey(item.projectId, item.roleKey);
        if (now - item.queuedAt < STALL_MS || active.get(roleKey) === item) continue;
        const role = deps.roleState(item.projectId, item.roleKey);
        const blocker = blockedBy(item.projectId, item.roleKey, role, item.cli);
        const last = lastStall.get(item);
        if (last === undefined || now - last >= STALL_REPEAT_MS) {
          recordStall(item, 'dispatch-stalled', blocker ?? 'idle-without-signal', role.state ?? null, now);
          lastStall.set(item, now);
        }
        if (blocker === null && (role.state === 'IDLE_PROMPT' || role.sessionId === null) && !rolesToRecover.has(roleKey)) {
          rolesToRecover.add(roleKey);
          onIdle(item.projectId, item.roleKey, true);
        }
      }
    }).catch(deps.onError);
  }

  const watchdog = deps.onStall === undefined ? undefined : setInterval(scanStalls, STALL_SCAN_MS);
  watchdog?.unref();

  async function notify(item: DispatchQueueItem, level: 'info' | 'warning', text: string): Promise<void> {
    try { await deps.notice(item, level, text); } catch (error) { deps.onError(error); }
  }

  async function queued(item: DispatchQueueItem): Promise<Submission> {
    const waiting = entries.filter(entry => sameRole(entry, item.projectId, item.roleKey)
      && (entry === item || entry !== active.get(dispatchRoleKey(item.projectId, item.roleKey))));
    const position = waiting.indexOf(item) + 1;
    const overtaken = waiting.length - position;
    const detail = overtaken > 0 ? ` 기존 대기 ${overtaken}건보다 먼저 착수됩니다` : '';
    await notify(item, 'info', `📥 ${item.taskId} 배정 대기열 ${position}번째로 추가됨 (우선순위 ${TASK_PRIORITIES[item.priority]})${detail}`);
    return { outcome: 'queued', response: { ok: true, sessionId: deps.roleState(item.projectId, item.roleKey).sessionId, error: null } };
  }

  /** 정책을 읽지 못하면 착수하지 않는다. */
  async function autoRejection(item: DispatchQueueItem): Promise<string | null> {
    if (item.auto !== true || deps.autoRejection === undefined) return null;
    try { return await deps.autoRejection(item); }
    catch (error) {
      deps.onError(error);
      return '프로젝트 권한 정책을 확인하지 못했습니다.';
    }
  }

  async function execute(item: DispatchQueueItem, deferred: boolean): Promise<Submission> {
    const key = dispatchRoleKey(item.projectId, item.roleKey);
    let result: Submission = rejected(STORAGE_ERROR);
    let parked = false;
    let storageFailed = false;
    try {
      if (closedProjects.has(item.projectId)) return rejected('프로젝트를 닫았습니다.');
      const paused = disposed || deps.isPaused(item.projectId);
      const denied = deferred && !paused ? await autoRejection(item) : null;
      const attempted = paused
        ? { ...rejected('배정을 보류했습니다.'), outcome: 'stopped' as const }
        : denied !== null ? rejected(denied) : await deps.runner.run(item, item.cli, item.stableRole, () => serialize(async () => {
          if (disposed || closedProjects.has(item.projectId) || deps.isPaused(item.projectId)) return false;
          // 모델 적용까지는 대기열에 남긴다. 외부 전송 직전에만 영속 항목을 소비한다.
          await remove(item);
          return true;
        }), () => deps.roleState(item.projectId, item.roleKey));
      result = attempted;
      if (attempted.outcome === 'busy' || attempted.outcome === 'stopped') {
        parked = await serialize(async () => {
          if (closedProjects.has(item.projectId)) return false;
          if (!entries.includes(item)) await save(insert(entries, item));
          if (!deferred) result = await queued(item);
          return true;
        });
      } else {
        await serialize(() => remove(item));
        if (!result.response.ok && deferred) {
          await notify(item, 'warning', `⚠ ${item.taskId} 배정 대기열 처리 실패 — ${result.response.error ?? '착수하지 못했습니다.'}`);
        }
        if (attempted.outcome === 'rejected' || attempted.outcome === 'timeout') {
          deps.onDropped?.(item, attempted.outcome);
        }
      }
      return result;
    } catch (error) {
      storageFailed = true;
      deps.onError(error);
      if (deferred) await notify(item, 'warning', `⚠ ${item.taskId} 배정 대기열 처리 실패 — ${STORAGE_ERROR}`);
      return rejected(STORAGE_ERROR);
    } finally {
      active.delete(key);
      const becameIdle = idleSignals.delete(key);
      // 착수에 성공했다면 다음 IDLE 신호가 와야 다음 항목을 꺼낸다.
      if (!storageFailed && (becameIdle || (!parked && result.outcome !== 'ok'))) onIdle(item.projectId, item.roleKey);
    }
  }

  function start(item: DispatchQueueItem, deferred: boolean): Promise<Submission> {
    const execution = execute(item, deferred);
    executions.add(execution);
    void execution.then(() => executions.delete(execution), () => executions.delete(execution));
    return execution;
  }

  function onIdle(projectId: string, roleKey: string, recovering = false): void {
    if (disposed) return;
    const key = dispatchRoleKey(projectId, roleKey);
    if (active.has(key)) {
      idleSignals.add(key);
      return;
    }
    void serialize(async () => {
      if (!storageReady) return null;
      const item = entries.find(entry => sameRole(entry, projectId, roleKey));
      if (item === undefined) return null;
      const role = deps.roleState(projectId, roleKey);
      if (blockedBy(projectId, roleKey, role, item.cli) !== null) return null;
      active.set(key, item);
      if (recovering) recordStall(item, 'dispatch-unstuck', 'idle-without-signal', role.state ?? null, Date.now());
      return item;
    }).then(item => item === null ? undefined : start(item, true)).catch(deps.onError);
  }

  function resume(projectId?: string): void {
    void serialize(async () => {
      const roles = new Map(entries.filter(item => projectId === undefined || item.projectId === projectId)
        .map(item => [dispatchRoleKey(item.projectId, item.roleKey), item]));
      for (const item of roles.values()) onIdle(item.projectId, item.roleKey);
    }).catch(deps.onError);
  }

  return {
    async submit(request: DispatchRequest, expectedCli?: CliId, auto = false): Promise<Submission> {
      try {
        const choice = await serialize(async () => {
          if (closedProjects.has(request.projectId)) return { result: rejected('프로젝트를 닫았습니다.') } as const;
          if (disposed) return { result: rejected('배정 대기열을 종료했습니다.') } as const;
          const taskKey = dispatchTaskKey(request.projectId, request.taskId);
          const matches = (item: DispatchQueueItem) => dispatchTaskKey(item.projectId, item.taskId) === taskKey;
          const duplicate = deps.runner.taskError(request);
          if (duplicate !== null) return { result: rejected(duplicate) } as const;
          if (entries.some(matches)) return { result: rejected('이미 배정 대기열에 있는 지시서입니다.') } as const;
          if ([...active.values()].some(matches)) return { result: rejected('이 지시서의 배정이 진행 중입니다.') } as const;
          if (!storageReady) return { result: rejected(STORAGE_ERROR) } as const;
          const validated = await deps.runner.validate(request, expectedCli, undefined, () => deps.roleState(request.projectId, request.roleKey));
          if ('error' in validated) return { result: rejected(validated.error) } as const;

          const priority = await readTaskPriority(validated.taskFilePath);
          lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1);
          const item: DispatchQueueItem = { projectId: request.projectId, roleKey: request.roleKey, taskId: request.taskId,
            cli: validated.cli, stableRole: validated.stableRole, selection: validated.selection,
            allowHighCost: request.allowHighCost === true, ...(auto ? { auto } : {}), queuedAt: lastQueuedAt, priority };
          const key = dispatchRoleKey(item.projectId, item.roleKey);
          const older = entries.filter(entry => sameRole(entry, item.projectId, item.roleKey));
          if (older.length === 0 && blockedBy(item.projectId, item.roleKey, undefined, item.cli) === null) {
            active.set(key, item);
            return { item } as const;
          }
          await save(insert(entries, item));
          if (blockedBy(item.projectId, item.roleKey, undefined, item.cli) === null) onIdle(item.projectId, item.roleKey);
          return { result: await queued(item) } as const;
        });
        return choice.item === undefined ? choice.result : start(choice.item, false);
      } catch (error) {
        deps.onError(error);
        return rejected(STORAGE_ERROR);
      }
    },
    onIdle,
    resume,
    flushSave,
    dispose(): void {
      disposed = true;
      clearInterval(watchdog);
      lastStall.clear();
      void flushSave().catch(deps.onError);
    },
    async close(): Promise<void> {
      disposed = true;
      clearInterval(watchdog);
      lastStall.clear();
      await flushSave();
    },
    async restore(projectId: string, roleKeys?: readonly string[]): Promise<void> {
      await serialize(async () => {
        closedProjects.delete(projectId);
        if (!storageReady) return;
        const next: DispatchQueueItem[] = [];
        const removed: { item: DispatchQueueItem; reason: string }[] = [];
        let changed = false;
        for (const item of entries) {
          if (item.projectId !== projectId || active.get(dispatchRoleKey(item.projectId, item.roleKey)) === item) { next.push(item); continue; }
          const index = roleKeys?.indexOf(item.stableRole);
          const newKey = index === undefined || index < 0 ? item.roleKey : `role-${index}`;
          const mapped = newKey === item.roleKey ? item : { ...item, roleKey: newKey };
          const check = await deps.runner.validate(mapped, undefined, item.stableRole, () => deps.roleState(mapped.projectId, mapped.roleKey))
            .catch(error => { deps.onError(error); return null; });
          if (check !== null && 'error' in check) removed.push({ item: mapped, reason: check.error });
          else {
            const resolved = check !== null && !('error' in check) && check.cli !== mapped.cli
              ? { ...mapped, cli: check.cli } : mapped;
            next.push(resolved);
            changed ||= resolved.roleKey !== item.roleKey || resolved.cli !== item.cli;
          }
        }
        if (changed || removed.length > 0) {
          await save(sortRoles(next));
          await flushSave();
        }
        for (const { item, reason } of removed) {
          await notify(item, 'warning', `⚠ ${item.taskId} 배정 대기열에서 제거됨 — ${reason}`);
          deps.onDropped?.(item, 'rejected');
        }
      }).catch(deps.onError);
      resume(projectId);
    },
    async closeProject(projectId: string): Promise<void> {
      closedProjects.add(projectId);
      await serialize(async () => {
        const removed = entries.filter(item => item.projectId === projectId);
        if (removed.length > 0) {
          await save(entries.filter(item => item.projectId !== projectId));
          await flushSave();
        }
        for (const item of removed) {
          await notify(item, 'warning', `⚠ ${item.taskId} 배정 대기열에서 제거됨 — 프로젝트를 닫았습니다.`);
          deps.onDropped?.(item, 'closeProject');
        }
      }).catch(deps.onError);
    },
    async flush(): Promise<void> {
      let last: Promise<void>;
      do {
        last = tail;
        await last;
        await Promise.allSettled([...executions]);
      } while (last !== tail || executions.size > 0);
      await flushSave();
    },
  };
}
