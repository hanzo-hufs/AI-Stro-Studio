import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import { DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices } from '../../../src/main/ipc/app-services';
import { createDispatchRunner, type DispatchRequest } from '../../../src/main/ipc/dispatch-confirm';
import { ChatEventBus } from '../../../src/main/protocol';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async original => ({ ...await original<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn() }));
vi.mock('../../../src/main/hub-watcher', async original => ({ ...await original<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn() }));
vi.mock('../../../src/main/protocol/quota-probe', async original => {
  const snapshot = (cli: CliId): CliQuotaSnapshot => ({ cli, detectedAt: new Date().toISOString(), detectedPlan: null,
    rawPlanLabel: null, installed: false, loggedIn: null, weekly: null, fiveHour: null, condition: 'fresh', source: 'unavailable', error: null });
  return { ...await original<typeof import('../../../src/main/protocol/quota-probe')>(), probeAllCliQuotas: async () => ({
    claude: snapshot('claude'), codex: snapshot('codex'), agy: snapshot('agy'), copilot: snapshot('copilot'),
  }) };
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

const request: DispatchRequest = { projectId: 'p1', roleKey: 'role-1', taskId: 'TASK-061', selection: { model: 'Sonnet 5.5', effort: 'high' } };

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-dispatch-r2-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const dirPath = path.join(root, 'workspace');
  const hubDir = path.join(dirPath, '_ai_hub', 'claude');
  await mkdir(path.join(hubDir, 'tasks'), { recursive: true });
  await writeFile(path.join(hubDir, 'tasks', `${request.taskId}.md`), '# 테스트 지시서');
  const project: ProjectSummary = {
    id: request.projectId, name: 'DEMO', initials: 'D', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [{ rank: 'Head', dept: '지휘실', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
      { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' }],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-15T00:00:00.000Z',
  };
  return { root, hubDir, project };
}

function mockBodyDriver() {
  const cli = 'claude';
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
  let bus: ChatEventBus;
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec(): never { throw new Error('테스트는 CLI를 실행하지 않습니다.'); },
    async start(input: DriverStartRequest) {
      bus = new ChatEventBus({ sessionId: input.sessionId });
      bus.on(event => { for (const listener of listeners) listener(event); });
      const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false,
        model: input.selection?.model ?? 'claude-sonnet-5-5', effort: input.selection?.effort ?? 'high' };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: input.permissionMode });
      return result;
    },
    onEvent(listener: Parameters<ProtocolSessionDriver['onEvent']>[0]) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadHistory: async () => [],
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>(async (_parts, origin) => {
      bus.emit({ type: 'turn.started', turnId: 't1', origin });
      return { accepted: true, turnId: 't1' };
    }),
    setModel: vi.fn<ProtocolSessionDriver['setModel']>(async () => true),
    setPermissionMode: async () => true,
    decideApproval: async () => true,
    interrupt: async () => undefined,
    close: vi.fn<ProtocolSessionDriver['close']>(async reason => {
      bus.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
    }),
  } satisfies ProtocolSessionDriver;
  return { driver, finish: () => bus.emit({ type: 'turn.completed', turnId: 't1', stopReason: 'end_turn', usage: null }),
    exit: () => bus.emit({ type: 'session.exited', reason: 'crash', exitCode: 1, signal: null }) };
}

async function appHarness() {
  const { root, hubDir, project } = await fixture();
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockReturnValue({ close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined });
  const drivers: ReturnType<typeof mockBodyDriver>[] = [];
  let failDriver = false;
  vi.mocked(createProtocolDriverFactory).mockReturnValue(() => {
    if (failDriver) {
      failDriver = false;
      throw new Error('새 드라이버를 생성할 수 없습니다.');
    }
    const next = mockBodyDriver();
    drivers.push(next);
    return next.driver;
  });
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
  const services = await createAppServices({ userDataDir, resourcesPath: root, push: vi.fn(),
    pickDirectory: async () => ({ canceled: true, dirPath: null }), openExternalUrl: async () => undefined,
    openPath: async () => '', trashItem: async () => undefined });
  cleanups.push(() => services.dispose());
  const invoke = services.handlers.invoke;
  expect(await invoke['project:open']({ dirPath: project.dirPath })).toMatchObject({ ok: true });
  return { invoke, drivers, hubDir, failNextDriver: () => { failDriver = true; } };
}

describe('배정 실행 결과와 세션 수명', () => {
  it('즉시 전송 예외는 확인 대기로 분류하지 않고 다음 배정을 허용한다', async () => {
    const { project } = await fixture();
    const onRoleAvailable = vi.fn();
    const sendInternal = vi.fn<Parameters<typeof createDispatchRunner>[0]['sendInternal']>()
      .mockRejectedValueOnce(new Error('전송 시작 실패'))
      .mockResolvedValue({ accepted: true, turnId: 't1' });
    const runner = createDispatchRunner({ getProject: async () => project, isHighCost: () => false,
      open: async () => ({ state: 'IDLE_PROMPT', items: [], hasMore: false, resumed: false, error: null, sessionId: 's1' }),
      setModel: async () => true, sendInternal, onRoleAvailable });

    expect(await runner.run(request)).toMatchObject({ outcome: 'rejected', response: { ok: false, error: '지시서를 배정하지 못했습니다.' } });
    expect(runner.taskError(request)).toBeNull();
    expect(runner.rolePending(request.projectId, request.roleKey)).toBe(false);
    expect(onRoleAvailable).toHaveBeenCalledExactlyOnceWith(request.projectId, request.roleKey);
    expect(await runner.run(request)).toMatchObject({ outcome: 'ok' });
  });

  it('실행 중에는 중복을 거절하고 세션 종료 뒤 미완료 지시서를 다시 배정한다', async () => {
    const { invoke, drivers } = await appHarness();
    const first = await invoke['task:dispatch-confirm'](request);
    expect(first).toMatchObject({ ok: true, sessionId: expect.any(String) });
    expect(await invoke['task:dispatch-confirm'](request)).toMatchObject({ ok: false, error: '이미 착수된 지시서입니다.' });
    expect(drivers[0]?.driver.sendTurn).toHaveBeenCalledTimes(1);

    drivers[0]!.exit();
    const next = await invoke['task:dispatch-confirm'](request);
    expect(next).toMatchObject({ ok: true, sessionId: expect.any(String) });
    expect(next.sessionId).not.toBe(first.sessionId);
    expect(drivers[1]?.driver.sendTurn).toHaveBeenCalledTimes(1);
  });

  it('실제 종료 뒤에도 완료 보고서가 있는 지시서는 다시 배정하지 않는다', async () => {
    const { invoke, drivers, hubDir } = await appHarness();
    expect(await invoke['task:dispatch-confirm'](request)).toMatchObject({ ok: true });
    await mkdir(path.join(hubDir, 'reports'));
    await writeFile(path.join(hubDir, 'reports', `${request.taskId}_report.md`), `<!-- REPORT-COMPLETE: ${request.taskId} -->\n`);
    drivers[0]!.exit();
    expect(await invoke['task:dispatch-confirm'](request)).toMatchObject({ ok: false, error: '이미 완료된 지시서입니다.' });
    expect(drivers).toHaveLength(1);
  });

  it('턴 종료로 유휴가 되어도 기록은 유지하고 같은 세션 ID의 드라이버 교체 때 해제한다', async () => {
    const { invoke, drivers } = await appHarness();
    const first = await invoke['task:dispatch-confirm'](request);
    expect(first).toMatchObject({ ok: true, sessionId: expect.any(String) });
    drivers[0]!.finish();
    expect(await invoke['task:dispatch-confirm'](request)).toMatchObject({ ok: false, error: '이미 착수된 지시서입니다.' });

    drivers[0]!.driver.setModel.mockResolvedValueOnce(false);
    await invoke['model:switch-request']({ sessionId: first.sessionId!, to: { model: 'Sonnet 5.5', effort: 'medium' } });
    expect(drivers).toHaveLength(2);
    expect(drivers[0]?.driver.close).toHaveBeenCalledWith('model-switch');
    expect(await invoke['task:dispatch-confirm'](request)).toMatchObject({ ok: true, sessionId: first.sessionId });
    expect(drivers[1]?.driver.sendTurn).toHaveBeenCalledTimes(1);
  });

  it('교체 전 드라이버에서 온 늦은 수락은 새 드라이버의 착수 기록으로 등록하지 않는다', async () => {
    const { project } = await fixture();
    let accept!: () => void;
    const sendInternal = vi.fn<Parameters<typeof createDispatchRunner>[0]['sendInternal']>(() => new Promise(resolve => {
      accept = () => resolve({ accepted: true, turnId: 'old-turn' });
    }));
    const runner = createDispatchRunner({ getProject: async () => project, isHighCost: () => false,
      open: async () => ({ state: 'IDLE_PROMPT', items: [], hasMore: false, resumed: false, error: null, sessionId: 's1' }),
      setModel: async () => true, sendInternal });
    runner.onSessionState(request.projectId, request.roleKey, 's1', 'STARTING');
    const running = runner.run(request);
    await vi.waitFor(() => expect(sendInternal).toHaveBeenCalledTimes(1));
    runner.onSessionState(request.projectId, request.roleKey, 's1', 'STARTING');
    accept();

    await running;
    expect(runner.taskError(request)).toBeNull();
    expect(runner.rolePending(request.projectId, request.roleKey)).toBe(false);
  });

  it('교체 시 구 드라이버가 끝나고 새 드라이버 시작이 실패해도 미완료 지시서를 다시 배정한다', async () => {
    const { invoke, drivers, failNextDriver } = await appHarness();
    const first = await invoke['task:dispatch-confirm'](request);
    expect(first).toMatchObject({ ok: true, sessionId: expect.any(String) });
    drivers[0]!.finish();
    drivers[0]!.driver.setModel.mockResolvedValueOnce(false);
    failNextDriver();
    await invoke['model:switch-request']({ sessionId: first.sessionId!, to: { model: 'Sonnet 5.5', effort: 'medium' } });
    expect(drivers).toHaveLength(1);
    expect(drivers[0]?.driver.close).toHaveBeenCalledWith('model-switch');
    const next = await invoke['task:dispatch-confirm'](request);
    expect(next).toMatchObject({ ok: true, sessionId: expect.any(String) });
    expect(next.sessionId).not.toBe(first.sessionId);
  });
});
