import { deferred } from '../../fixtures/deferred';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import type { PersistedRoleFailover } from '../../../src/main/failover/state-store';
import { RoleFailoverService } from '../../../src/main/failover';
import { createHeadFailoverStateStore } from '../../../src/main/failover/state-store';
import { createAppServices, type AppServices } from '../../../src/main/ipc/app-services';

const { beforeHeadWrite } = vi.hoisted(() => ({ beforeHeadWrite: vi.fn<() => Promise<void>>() }));

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/failover', async importOriginal => {
  const real = await importOriginal<typeof import('../../../src/main/failover')>();
  return {
    ...real,
    createHeadFailoverStateStore: (options: Parameters<typeof real.createHeadFailoverStateStore>[0]) => {
      const store = real.createHeadFailoverStateStore(options);
      return {
        ...store,
        async setRoleFailover(...args: Parameters<typeof store.setRoleFailover>) {
          await beforeHeadWrite();
          return store.setRoleFailover(...args);
        },
      };
    },
  };
});

let root: string | undefined;
let services: AppServices | undefined;
let disposal: Promise<void> | undefined;
afterEach(async () => {
  try {
    await (disposal ?? services?.dispose());
  } finally {
    vi.restoreAllMocks();
    beforeHeadWrite.mockReset();
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 4 });
    root = undefined;
    services = undefined;
    disposal = undefined;
  }
});

async function setup(withProject = false) {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-failover-dispose-')));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  const userDataDir = path.join(root, 'profile');
  const dirPath = path.join(root, 'project');
  await mkdir(userDataDir);
  await mkdir(dirPath);
  const project: ProjectSummary = {
    id: 'fixture-project', name: 'Fixture', initials: 'F', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [{ rank: 'Head', cli: 'claude', dept: '기획', model: 'Sonnet 5.5', effort: 'high' }],
    hasHub: false, hasGit: false, lastOpenedAt: '2026-12-16T00:00:00.000Z',
  };
  const store = createHeadFailoverStateStore({ userDataDir });
  if (withProject) {
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
    const state: PersistedRoleFailover = {
      scope: 'Head', roleKey: 'role-0', originalCli: 'claude', status: 'acting',
      actingCli: 'codex', actingProviderSessionKey: 'head-acting:codex', actingSessionId: 'fixture-session',
      actingModel: { model: 'GPT-6.2 Sol', effort: 'medium' }, originalModel: null, hotSwapped: true,
      reason: null, originalResetsAt: null, startedAt: null, updatedAt: '2026-12-16T00:00:00Z',
    };
    await store.setRoleFailover(project.id, 'role-0', state);
  }
  services = await createAppServices({
    userDataDir, resourcesPath: root, push: vi.fn(), trashItem: async () => {},
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => {}, openPath: async () => '',
  });
  const restartMarker = async () => JSON.parse(await readFile(path.join(userDataDir, 'restart-state.json'), 'utf8'));
  return { services, project, store, restartMarker };
}

it('대기 중인 권한대행 복귀 저장이 디스크에 반영될 때까지 종료를 기다린다', async () => {
  const t = await setup(true);
  const flush = vi.spyOn(RoleFailoverService.prototype, 'flush');
  const gate = deferred<void>();
  beforeHeadWrite.mockReturnValueOnce(gate.promise);
  try {
    const result = await t.services.handlers.invoke['role:failover-return']({ projectId: t.project.id, roleKey: 'role-0' });
    expect(result, result.error ?? undefined).toMatchObject({ ok: true, state: { status: 'normal' } });
    expect(beforeHeadWrite).toHaveBeenCalledTimes(1);
    disposal = t.services.dispose();
    await vi.waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
    expect((await t.restartMarker()).clean).toBe(false);
    expect((await t.store.getRoleFailovers(t.project.id))['role-0']?.status).toBe('acting');
  } finally {
    gate.resolve();
  }
  await disposal;
  expect((await t.store.getRoleFailovers(t.project.id))['role-0']).toBeUndefined();
  expect((await t.restartMarker()).clean).toBe(true);
});

it('권한대행 저장 마무리 예외를 기록한 뒤에도 정상 종료를 표시한다', async () => {
  const t = await setup();
  vi.spyOn(RoleFailoverService.prototype, 'flush').mockRejectedValueOnce(new Error('fixture flush error'));
  disposal = t.services.dispose();
  await disposal;
  expect((await t.restartMarker()).clean).toBe(true);
  await vi.waitFor(async () => {
    const log = await readFile(t.services.errorLogPath, 'utf8');
    expect(log.trim().split('\n').map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
      scope: 'failover.flush', message: 'fixture flush error',
    }));
  });
});
