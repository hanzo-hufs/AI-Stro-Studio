import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import { DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { planAutoDispatch } from '../../../src/main/ipc/auto-dispatch';
import { createDispatchRunner } from '../../../src/main/ipc/dispatch-confirm';
import { createDispatchQueue, dispatchQueueStorage } from '../../../src/main/ipc/dispatch-queue';
import { ChatEventBus } from '../../../src/main/protocol';

const projectId = 'project-1';
const roleKey = 'role-0';
const model = { model: 'gemini-4-neon', effort: 'medium' };
const request = (taskId: string) => ({ projectId, roleKey, taskId, selection: model });
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function fakeDriver(cli: CliId) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const providerSessionId = randomUUID();
  const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
  let bus: ChatEventBus;
  let turnId = '';
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec: () => { throw new Error('no process'); },
    start: async (req: DriverStartRequest) => {
      bus = new ChatEventBus({ sessionId: req.sessionId });
      bus.on(event => { for (const listen of listeners) listen(event); });
      const result = { providerSessionId, resumed: false, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: req.permissionMode });
      return result;
    },
    onEvent: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    loadHistory: async () => [],
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>(async (parts, origin) => {
      turnId = randomUUID();
      bus.emit({ type: 'user.message', turnId, origin, text: parts.map(part => part.type === 'text' ? part.text : '').join(' '), attachments: [] });
      bus.emit({ type: 'turn.started', turnId, origin });
      return { accepted: true, turnId };
    }),
    close: async reason => { bus.emit({ type: 'session.exited', reason, exitCode: 0, signal: null }); },
    interrupt: async () => undefined,
    decideApproval: async () => true,
    setModel: vi.fn<ProtocolSessionDriver['setModel']>(async () => true),
    setPermissionMode: async () => true,
  } satisfies ProtocolSessionDriver;
  return { driver, finish: () => bus.emit({ type: 'turn.completed', turnId, stopReason: 'end_turn', usage: null }) };
}

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-dispatch-acting-'));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const tasks = path.join(root, '_ai_hub', 'claude', 'tasks');
  await mkdir(tasks, { recursive: true });
  for (const id of ['TASK-132', 'TASK-133']) await writeFile(path.join(tasks, id + '.md'), '# 작업');
  const project: ProjectSummary & { roleKeys: readonly string[] } = {
    id: projectId, dirPath: root, name: 'test', initials: 'T', kitVersion: 'v1', orgPreset: 'B',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro' }, hasHub: true, hasGit: false, lastOpenedAt: '2026-12-17',
    roleKeys: ['stable-body'], roles: [{ rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' }],
  };
  const drivers = new Map<CliId, ReturnType<typeof fakeDriver>>();
  let queue: ReturnType<typeof createDispatchQueue>;
  const notice = vi.fn(async () => undefined);
  const chat = new ChatService({
    store: new ChatStore(root), homeDir: root, fileExists: async () => true,
    getProject: async () => ({ ...project, isNew: false }),
    createDriver: cli => { const driver = fakeDriver(cli); drivers.set(cli, driver); return driver.driver; },
    terminal: { create: () => { throw new Error('no terminal'); }, kill: async () => undefined, get: () => undefined },
    push: () => undefined,
    onDispatchReady: identity => queue.onIdle(identity.projectId, identity.roleKey),
  });
  cleanup.push(() => chat.dispose());
  const runner = createDispatchRunner({
    getProject: async () => project, open: req => chat.open(req), isHighCost: () => false,
    setModel: (...args) => chat.setModel(...args), sendInternal: (...args) => chat.sendInternal(...args),
  });
  queue = createDispatchQueue({
    runner, storage: dispatchQueueStorage(root), roleState: (...args) => chat.dispatchRoleState(...args),
    isPaused: () => false, onError: error => { throw error; }, notice,
  });
  cleanup.push(async () => { await queue.flushSave(); queue.dispose(); });
  const swap = await chat.swapDriverInPlace(projectId, roleKey, { cli: 'agy', selection: model, actingSessionKey: 'acting-1', handoverBrief: '' });
  expect(swap.ok).toBe(true);
  expect(chat.dispatchRoleState(projectId, roleKey)).toMatchObject({ acting: true, actingCli: 'agy', ready: true, sessionId: swap.sessionId });
  return { project, queue, chat, notice, drivers, acting: drivers.get('agy')! };
}

describe('대행 Body 배정 전달', () => {
  it('자동 배정과 수동 컨펌을 실제 대행 드라이버로 전송한다', async () => {
    const { project, queue, acting } = await setup();
    const plan = planAutoDispatch({
      event: { type: 'task.issued', ai: 'claude', taskId: 'TASK-132', dep: 'D0', size: 'M', recommendedModel: null, contracts: [] },
      autoDispatch: true, stopped: false, preflightEligible: true, roles: project.roles,
      actingCli: () => 'agy', actingSelection: () => model, canComplete: cli => cli === 'agy', isHighCost: () => false,
    }).plan;
    expect(plan?.cli).toBe('agy');
    expect((await queue.submit({ ...request('TASK-132'), selection: plan!.selection }, plan!.cli)).outcome).toBe('ok');
    expect(acting.driver.sendTurn).toHaveBeenCalledWith([{
      type: 'text', text: 'TASK-132 진행해 (우회 배정: 지시서 경로 _ai_hub/claude/tasks/TASK-132.md)',
    }], 'chain');
    acting.finish();
    expect((await queue.submit(request('TASK-133'))).outcome).toBe('ok');
    expect(acting.driver.sendTurn).toHaveBeenCalledTimes(2);
  });

  it('대행 드라이버의 모델 전환 중에는 배정을 보류하고 중복 없이 유휴 상태에서 전송한다', async () => {
    const { queue, chat, acting } = await setup();
    let release!: (ok: boolean) => void;
    acting.driver.setModel.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const session = chat.dispatchRoleState(projectId, roleKey).sessionId!;
    const switching = chat.setModel(session, { ...model, effort: 'high' }, 'not-high-cost');
    try {
      await vi.waitFor(() => expect(acting.driver.setModel).toHaveBeenCalledTimes(1));
      expect(chat.dispatchRoleState(projectId, roleKey)).toMatchObject({ ready: false, sending: true });
      expect((await queue.submit(request('TASK-132'), 'agy')).outcome).toBe('queued');
      expect((await queue.submit(request('TASK-132'), 'agy')).outcome).toBe('rejected');
      expect(acting.driver.sendTurn).not.toHaveBeenCalled();
    } finally {
      release?.(true);
      await switching;
    }
    await vi.waitFor(() => expect(acting.driver.sendTurn).toHaveBeenCalledTimes(1));
  });

  it('원대복귀 전환 중 대기한 대행 배정을 복귀한 다른 CLI에 보내지 않는다', async () => {
    const { queue, chat, acting, drivers, notice } = await setup();
    const close = acting.driver.close;
    let release!: () => void;
    vi.spyOn(acting.driver, 'close').mockImplementationOnce(async reason => {
      await new Promise<void>(resolve => { release = resolve; });
      await close(reason);
    });
    const restoring = chat.restoreOriginalDriverInPlace(projectId, roleKey, { returnBrief: '' });
    try {
      await vi.waitFor(() => expect(acting.driver.close).toHaveBeenCalledTimes(1));
      expect(chat.dispatchRoleState(projectId, roleKey)).toMatchObject({ ready: false, sending: true });
      expect((await queue.submit(request('TASK-132'), 'agy')).outcome).toBe('queued');
    } finally {
      release?.();
      await restoring;
    }
    expect(chat.dispatchRoleState(projectId, roleKey)).toMatchObject({ acting: false, ready: true });
    queue.onIdle(projectId, roleKey);
    await vi.waitFor(() => expect(notice).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'TASK-132' }), 'warning', expect.any(String)));
    expect(acting.driver.sendTurn).not.toHaveBeenCalled();
    expect(drivers.get('claude')?.driver.sendTurn).not.toHaveBeenCalled();
  });

  it('등록 CLI도 대행 CLI도 아닌 요청을 거절한다', async () => {
    const { queue, acting } = await setup();
    expect((await queue.submit(request('TASK-132'), 'codex')).outcome).toBe('rejected');
    expect(acting.driver.sendTurn).not.toHaveBeenCalled();
  });
});
