import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { RoleFailoverService, type RoleFailoverStore } from '../../../src/main/failover/role-failover-service';
import { createHeadFailoverStateStore, type PersistedRoleFailover } from '../../../src/main/failover/state-store';

const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** v1 디스크 JSON 원문(마이그레이션 입력). */
function v1HeadJson(projectId: string) {
  return {
    projectId, status: 'acting', originalHeadCli: 'claude', originalHeadRoleKey: 'role-0',
    actingCli: 'codex', actingRoleKey: 'head-acting:codex', actingSessionId: 'fixture-session',
    actingModel: { model: 'fixture-model', effort: null }, activeHeadRoleKey: 'head-acting:codex',
    reason: null, originalResetsAt: null, startedAt: null, updatedAt: '2026-12-16T00:00:00Z',
  };
}

function persistedHead(projectId = 'keep'): PersistedRoleFailover {
  return {
    scope: 'Head',
    roleKey: 'role-0',
    originalCli: 'claude',
    status: 'acting',
    actingCli: 'codex',
    actingModel: { model: 'fixture-model', effort: null },
    actingSessionId: 'fixture-session',
    actingProviderSessionKey: 'head-acting:codex',
    originalModel: null,
    hotSwapped: true,
    reason: null,
    originalResetsAt: null,
    startedAt: null,
    updatedAt: '2026-12-16T00:00:00Z',
  };
}

async function fixture() {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'task109-state-'));
  dirs.push(dir);
  const main = path.join(dir, 'head-failover.json');
  const prev = path.join(dir, 'head-failover.prev.json');
  const store = createHeadFailoverStateStore({ userDataDir: dir });
  return { dir, main, prev, store };
}

const roleOf = async (store: ReturnType<typeof createHeadFailoverStateStore>, projectId: string, roleKey = 'role-0') =>
  (await store.getRoleFailovers(projectId))[roleKey] ?? null;

it('TASK-107 지적 1: 한 프로젝트의 스키마 오류에도 다른 프로젝트를 보존한다', async () => {
  const t = await fixture();
  const keep = v1HeadJson('keep');
  await writeFile(t.main, JSON.stringify({ schemaVersion: 1, projects: {
    keep: { head: keep, bodyFailovers: {} }, invalid: { head: { updatedAt: 42 }, bodyFailovers: {} },
  } }));
  expect(await roleOf(t.store, 'keep')).toEqual(persistedHead());
  expect(await roleOf(t.store, 'invalid')).toBeNull();
});

it('손상된 직전 세대를 건너뛰고 누락된 Head 옆의 정상 Body만 구제한다', async () => {
  const t = await fixture();
  const body = {
    originalRoleKey: 'role-1', originalCli: 'claude', status: 'acting', actingCli: 'codex',
    actingRoleKey: 'body-acting:role-1:codex', actingSessionId: 'fixture', actingModel: { model: 'fixture', effort: null },
    reason: null, updatedAt: '2026-12-16T00:00:00Z',
  };
  await writeFile(t.prev, '{"schemaVersion":1');
  await writeFile(t.main, JSON.stringify({ schemaVersion: 1, projects: {
    keep: { bodyFailovers: { 'role-1': body, 'role-2': { ...body, updatedAt: 42 } } },
  } }));
  expect(await t.store.getRoleFailovers('keep')).toEqual({
    'role-1': {
      scope: 'Body', roleKey: 'role-1', originalCli: 'claude', status: 'acting', actingCli: 'codex',
      actingModel: { model: 'fixture', effort: null }, actingSessionId: 'fixture',
      actingProviderSessionKey: 'body-acting:role-1:codex', originalModel: null, hotSwapped: true,
      reason: null, originalResetsAt: null, startedAt: null, updatedAt: '2026-12-16T00:00:00Z',
    },
  });
  expect(t.store.lastRecovery()).toMatchObject({ mode: 'salvaged', projects: 1 });
  expect(await readFile(t.prev, 'utf8')).toBe('{"schemaVersion":1');
});

it('직전 세대와 복구할 때 다른 프로젝트의 새 기록과 정상 복귀를 유지한다', async () => {
  const t = await fixture();
  const keep = v1HeadJson('keep');
  await t.store.setRoleFailover('old', 'role-0', persistedHead('old'));
  await t.store.setRoleFailover('keep', 'role-0', persistedHead());
  await writeFile(t.main, JSON.stringify({ schemaVersion: 1, projects: {
    old: { head: null, bodyFailovers: {} },
    keep: { head: keep, bodyFailovers: {} },
    invalid: { head: { updatedAt: 42 }, bodyFailovers: {} },
  } }));
  expect(await roleOf(t.store, 'keep')).toEqual(persistedHead());
  expect(await roleOf(t.store, 'old')).toBeNull();
  expect(t.store.lastRecovery()).toMatchObject({ mode: 'previous', projects: 2 });
});

it('본 파일이 없어도 직전 세대가 있으면 복구하고 손상 파일 이름을 만들지 않는다', async () => {
  const t = await fixture();
  await t.store.setRoleFailover('keep', 'role-0', persistedHead());
  await t.store.setRoleFailover('other', 'role-0', persistedHead('other'));
  await rm(t.main);
  expect(await roleOf(t.store, 'keep')).toEqual(persistedHead());
  expect(t.store.lastRecovery()).toMatchObject({ mode: 'previous', backupFile: null, projects: 1 });
  expect((await readdir(t.dir)).sort()).toEqual(['head-failover.json', 'head-failover.prev.json']);
});

it('TASK-107 지적 1: 부분 쓰기에서 직전 정상 상태로 복원하고 한 번만 표시한다', async () => {
  const t = await fixture();
  await t.store.setRoleFailover('keep', 'role-0', persistedHead());
  await t.store.setRoleFailover('other', 'role-0', persistedHead('other'));
  const previous = await readFile(t.prev, 'utf8');
  await writeFile(t.main, '{"schemaVersion":1');
  const snapshots = await Promise.all([t.store.load(), t.store.load()]);
  expect(snapshots[0]).toEqual(snapshots[1]);
  expect(snapshots[0]?.projects.keep?.roleFailovers['role-0']).toEqual(persistedHead());
  const backupFiles = (await readdir(t.dir)).filter(file => file.startsWith('head-failover.corrupt-'));
  expect(backupFiles).toHaveLength(1);
  expect(await readFile(path.join(t.dir, backupFiles[0]!), 'utf8')).toBe('{"schemaVersion":1');
  expect(await readFile(t.prev, 'utf8')).toBe(previous);
  expect(t.store.lastRecovery()).toEqual({
    mode: 'previous', projects: 1, backupFile: backupFiles[0], at: expect.any(String),
  });
});

it('이전 파일 저장이 실패해도 정상 본 파일을 저장하고 제한된 정보를 제공한다', async () => {
  const t = await fixture();
  await t.store.setRoleFailover('keep', 'role-0', persistedHead());
  await mkdir(t.prev);
  await t.store.setRoleFailover('keep', 'role-0', null);
  expect(await roleOf(t.store, 'keep')).toBeNull();
  expect(t.store.lastBackupFailure()).toEqual({ at: expect.any(String) });
});

it.skipIf(process.platform === 'win32')('본 파일과 직전 세대는 소유자만 접근할 수 있다', async () => {
  const t = await fixture();
  await t.store.setRoleFailover('keep', 'role-0', persistedHead());
  await t.store.setRoleFailover('keep', 'role-0', null);
  for (const file of [t.main, t.prev]) expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await stat(t.dir)).mode & 0o777).toBe(0o700);
});

function serviceFor(store: RoleFailoverStore) {
  const onError = vi.fn();
  const pushRole = vi.fn();
  const restoreDriver = vi.fn(async (): Promise<{ status: 'returned' | 'pending'; sessionId: null; error: null }> =>
    ({ status: 'returned', sessionId: null, error: null }));
  const service = new RoleFailoverService({
    chat: {
      roleRuntime: () => null, recentItems: async () => [],
      swapDriverInPlace: async () => ({ ok: true, sessionId: 'fixture', error: null }),
      restoreOriginalDriverInPlace: restoreDriver,
    },
    getProject: async id => ({
      id, name: 'fixture', dirPath: os.tmpdir(), plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
      roles: [{ rank: 'Head', dept: 'fixture', cli: 'claude', model: 'claude-sonnet-5-5', effort: 'high' }],
    }),
    settings: async () => ({}), quota: () => null, isStopped: () => false, openProjects: () => [],
    pushRole, appendLog: async () => {}, buildReturn: async () => '', onError, store,
  });
  const restore = () => service.restoreInfo('keep', 'role-0', { rank: 'Head', cli: 'claude' });
  const returnRole = () => service.returnRole({ projectId: 'keep', roleKey: 'role-0' });
  return { service, onError, pushRole, restoreDriver, restore, returnRole };
}

it('TASK-107 지적 1: 빈 복구는 첫 조회와 대행 기록 부재를 각각 한 번만 보고한다', async () => {
  const t = await fixture();
  await writeFile(t.main, '{"schemaVersion":1');
  const s = serviceFor(t.store);
  expect(await s.restore()).toBeNull();
  expect(await s.restore()).toBeNull();
  expect(s.onError.mock.calls.map(([scope]) => scope)).toEqual(['failover.store-recovered', 'failover.store-recovery-empty']);
  const report = JSON.stringify(s.onError.mock.calls);
  expect(report).toContain('head-failover.corrupt-');
  expect(report).not.toContain(t.dir);
  expect(report).not.toMatch(/fixture-session|fixture-model/);
});

function persistedFixture(failures: number) {
  let disk: PersistedRoleFailover | null = persistedHead();
  const write = vi.fn(async (_projectId: string, _roleKey: string, state: PersistedRoleFailover | null) => {
    if (failures-- > 0) throw new Error('fixture I/O error');
    disk = state;
  });
  const store = {
    getRoleFailovers: async () => (disk ? { [disk.roleKey]: disk } : {}),
    setRoleFailover: write,
  };
  return { store, write, ...serviceFor(store) };
}

it.each([1, 2])('TASK-107 지적 2: %i회 쓰기 실패 뒤 재시도하고 새 서비스에서도 복귀가 유지된다', async failures => {
  vi.useFakeTimers();
  const t = persistedFixture(failures);
  expect((await t.returnRole()).ok).toBe(true);
  expect(t.pushRole).toHaveBeenCalledWith(expect.objectContaining({ status: 'normal' }));
  await vi.advanceTimersByTimeAsync(failures === 1 ? 500 : 2500);
  expect(t.write).toHaveBeenCalledTimes(failures + 1);
  expect(await serviceFor(t.store).restore()).toBeNull();
});

it('TASK-107 지적 2: 한도 소진 뒤 한 번 보고하고 flush로 저장한다', async () => {
  vi.useFakeTimers();
  const t = persistedFixture(4);
  expect((await t.returnRole()).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(7500);
  expect(t.write).toHaveBeenCalledTimes(4);
  expect(t.onError.mock.calls).toEqual([['failover.persist-failed', expect.objectContaining({ attempts: 4 })]]);
  await t.service.flush();
  expect(await serviceFor(t.store).restore()).toBeNull();
});

it('새 복귀 상태가 게시되면 이전 재시도를 취소하고 최신 상태만 남긴다', async () => {
  vi.useFakeTimers();
  const t = persistedFixture(1);
  t.restoreDriver.mockResolvedValueOnce({ status: 'pending', sessionId: null, error: null });
  expect((await t.returnRole()).state?.status).toBe('return-pending');
  expect((await t.returnRole()).state?.status).toBe('normal');
  await vi.advanceTimersByTimeAsync(8_000);
  expect(t.write.mock.calls.map(([, , state]) => state?.status ?? null)).toEqual(['return-pending', null]);
  expect(await serviceFor(t.store).restore()).toBeNull();
});

it('flush는 쓰기 대기 중 새로 게시된 복귀의 실패도 즉시 재시도한다', async () => {
  vi.useFakeTimers();
  const t = persistedFixture(1);
  let reject!: (error: Error) => void;
  t.write.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  t.restoreDriver.mockResolvedValueOnce({ status: 'pending', sessionId: null, error: null });
  await t.returnRole();
  const flushed = t.service.flush();
  await t.returnRole();
  expect(t.write).toHaveBeenCalledTimes(1);
  reject(new Error('fixture I/O error'));
  await flushed;
  expect(t.write.mock.calls.map(([, , state]) => state?.status ?? null)).toEqual(['return-pending', null, null]);
  expect(await serviceFor(t.store).restore()).toBeNull();
});
