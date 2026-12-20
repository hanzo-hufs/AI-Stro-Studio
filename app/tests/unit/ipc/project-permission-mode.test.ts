/**
 * TASK-336(DEC-495 · C-02 3.6.0): `project:set-permission-mode` — 프로젝트 영속 저장 + 실행 중 전 세션 일괄 적용.
 * 세션 0개 · 프로젝트 격리 · full-access 허용(전역 4종 제한 불변) · 미존재 프로젝트 거부 · 구 `chat:set-permission-mode` 전파.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver,
} from '../../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub } from '../../../src/main/hub-watcher';
import { resolveEffectivePermissionMode } from '../../../src/main/failover/full-access-guard';
import { createAppServices, type PushFn } from '../../../src/main/ipc/app-services';
import { GLOBAL_SETTINGS_SCHEMA, INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';
import { ChatEventBus } from '../../../src/main/protocol';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));

function mockDriver(cli: CliId) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const setPermissionMode = vi.fn<ProtocolSessionDriver['setPermissionMode']>(async () => true);
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec(): never { throw new Error('테스트는 CLI 프로세스를 시작하지 않습니다.'); },
    async start(request: DriverStartRequest) {
      const bus = new ChatEventBus({ sessionId: request.sessionId });
      const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false, model: 'demo', effort: null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: request.permissionMode });
      return result;
    },
    onEvent: () => () => undefined,
    loadHistory: async () => [],
    sendTurn: async () => ({ accepted: true, turnId: 't' } as const),
    interrupt: async () => undefined,
    decideApproval: async () => true,
    setModel: async () => true,
    setPermissionMode,
    close: async () => undefined,
  } satisfies ProtocolSessionDriver;
  return { driver, setPermissionMode };
}
type Drivers = Record<string, ReturnType<typeof mockDriver>>;

const role = (rank: 'Head' | 'Body', cli: CliId): ProjectRoleSpec => ({ rank, dept: rank === 'Head' ? '기획' : '개발', cli, model: 'demo', effort: 'high' });

async function makeProject(id: string, roles: readonly ProjectRoleSpec[]): Promise<ProjectSummary> {
  const dirPath = path.join(root, id);
  await mkdir(path.join(dirPath, '_ai_hub'), { recursive: true });
  return {
    id, name: id, initials: id.slice(-1), dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' }, roles,
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
  };
}

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-proj-perm-')));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({
    close: vi.fn(async () => undefined), snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function boot(projectList: readonly ProjectSummary[], drivers: Drivers = {}) {
  vi.mocked(createProtocolDriverFactory).mockReturnValue(cli => drivers[cli]!.driver);
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify(projectList));
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push: vi.fn<PushFn>(), showNotification: vi.fn(),
    getPreviewHost: () => ({ show: vi.fn(async () => ({ ok: true as const })), setBounds: vi.fn(() => true), close: vi.fn() }),
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  const invoke = services.handlers.invoke;
  const openRoles = async (project: ProjectSummary) => {
    await invoke['project:open']({ dirPath: project.dirPath });
    const ids: string[] = [];
    for (const [index, spec] of project.roles.entries()) {
      const opened = await invoke['chat:open']({
        projectId: project.id, roleKey: `role-${index}`, cli: spec.cli, role: spec.rank, selection: null, resumeMode: 'auto', start: true,
      });
      expect(opened.sessionId).toEqual(expect.any(String));
      ids.push(opened.sessionId!);
    }
    return ids;
  };
  return { services, invoke, userDataDir, openRoles };
}

const storedMode = async (userDataDir: string, id: string) =>
  (JSON.parse(await readFile(path.join(userDataDir, 'projects.json'), 'utf8')) as { id: string; permissionMode?: string }[])
    .find(entry => entry.id === id)?.permissionMode;

describe('project:set-permission-mode (C-02 3.6.0)', () => {
  it('1) 실행 중 세션이 0개여도 영속 저장하고 ok: true를 돌려준다', async () => {
    const project = await makeProject('project-A', [role('Head', 'copilot')]);
    const { services, invoke, userDataDir } = await boot([project]);
    try {
      const result = await invoke['project:set-permission-mode']({ projectId: project.id, mode: 'plan' });
      expect(result).toMatchObject({ ok: true, updatedSessionIds: [], failedSessionIds: [], error: null });
      expect(await storedMode(userDataDir, project.id)).toBe('plan');
    } finally {
      await services.dispose?.();
    }
  });

  it('2) 프로젝트 A의 Head+Body 2세션만 일괄 변경하고 프로젝트 B 세션은 불변이다', async () => {
    const a = await makeProject('project-A', [role('Head', 'copilot'), role('Body', 'codex')]);
    const b = await makeProject('project-B', [role('Head', 'claude')]);
    const drivers: Drivers = { copilot: mockDriver('copilot'), codex: mockDriver('codex'), claude: mockDriver('claude') };
    const { services, invoke, openRoles } = await boot([a, b], drivers);
    try {
      const aIds = await openRoles(a);
      await openRoles(b);
      const result = await invoke['project:set-permission-mode']({ projectId: a.id, mode: 'accept-edits' });
      expect(result.ok).toBe(true);
      expect([...result.updatedSessionIds].sort()).toEqual([...aIds].sort());
      expect(result.failedSessionIds).toEqual([]);
      expect(drivers['copilot']!.setPermissionMode).toHaveBeenCalledWith('accept-edits');
      expect(drivers['codex']!.setPermissionMode).toHaveBeenCalledWith('accept-edits');
      expect(drivers['claude']!.setPermissionMode).not.toHaveBeenCalled();
    } finally {
      await services.dispose?.();
    }
  });

  it('3) full-access: 구 세션 경로로 전 세션 적용 · 자리비움 중 유지 · 전역 기본 설정 4종 제한 불변', async () => {
    const a = await makeProject('project-A', [role('Head', 'copilot'), role('Body', 'codex')]);
    const drivers: Drivers = { copilot: mockDriver('copilot'), codex: mockDriver('codex') };
    const { services, invoke, openRoles } = await boot([a], drivers);
    try {
      const [headId] = await openRoles(a);
      // 프로젝트 영속 저장은 registry의 4종 스키마가 막고 있다(보고서 §6 차단 항목). 세션 적용·전파는 이미 동작한다.
      expect(await invoke['chat:set-permission-mode']({ sessionId: headId!, mode: 'full-access' })).toEqual({ ok: true });
      expect(drivers['copilot']!.setPermissionMode).toHaveBeenCalledWith('full-access');
      expect(drivers['codex']!.setPermissionMode).toHaveBeenCalledWith('full-access');
      // DEC-497: 자리비움 중에도 full-access 유지. 전역 기본값 4종 제한은 불변.
      expect(resolveEffectivePermissionMode('full-access', true)).toEqual({ effective: 'full-access', awayGuarded: false });
      // 스키마: 프로젝트 요청은 5종(full-access 포함), 전역 기본값은 4종만.
      const schema = INVOKE_SCHEMAS['project:set-permission-mode'];
      expect(schema.safeParse({ projectId: a.id, mode: 'full-access' }).success).toBe(true);
      expect(schema.safeParse({ projectId: a.id, mode: 'bypass' }).success).toBe(false);
      expect(schema.safeParse({ projectId: '', mode: 'ask' }).success).toBe(false);
      expect(GLOBAL_SETTINGS_SCHEMA.safeParse({ defaultPermissionMode: 'full-access' }).success).toBe(false);
    } finally {
      await services.dispose?.();
    }
  });

  // DEC-495: registry.ts PERMISSION_MODE_SCHEMA 5종(full-access 포함) 영속 저장 및 전 세션 일괄 적용 검증.
  it('3-b) project:set-permission-mode full-access 영속 저장 + 전 세션 적용', async () => {
    const a = await makeProject('project-A', [role('Head', 'copilot'), role('Body', 'codex')]);
    const drivers: Drivers = { copilot: mockDriver('copilot'), codex: mockDriver('codex') };
    const { services, invoke, userDataDir, openRoles } = await boot([a], drivers);
    try {
      await openRoles(a);
      const result = await invoke['project:set-permission-mode']({ projectId: a.id, mode: 'full-access' });
      expect(result).toMatchObject({ ok: true, failedSessionIds: [] });
      expect(result.updatedSessionIds).toHaveLength(2);
      expect(await storedMode(userDataDir, a.id)).toBe('full-access');
    } finally {
      await services.dispose?.();
    }
  });

  it('4) 미존재 projectId는 거부하고, 구 chat:set-permission-mode도 같은 프로젝트 전 세션에 전파한다', async () => {
    const a = await makeProject('project-A', [role('Head', 'copilot'), role('Body', 'codex')]);
    const drivers: Drivers = { copilot: mockDriver('copilot'), codex: mockDriver('codex') };
    const { services, invoke, userDataDir, openRoles } = await boot([a], drivers);
    try {
      const missing = await invoke['project:set-permission-mode']({ projectId: 'no-such-project', mode: 'ask' });
      expect(missing).toMatchObject({ ok: false, project: null, updatedSessionIds: [], failedSessionIds: [] });
      expect(missing.error).toEqual(expect.any(String));

      const [headId] = await openRoles(a);
      expect(await invoke['chat:set-permission-mode']({ sessionId: headId!, mode: 'plan' })).toEqual({ ok: true });
      expect(drivers['codex']!.setPermissionMode).toHaveBeenCalledWith('plan');
      expect(await storedMode(userDataDir, a.id)).toBe('plan');
    } finally {
      await services.dispose?.();
    }
  });
});
