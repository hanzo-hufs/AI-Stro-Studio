import { deferred } from '../../fixtures/deferred';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import { DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus } from '../../../src/main/protocol';

const projectId = 'swap-project';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
});

function mockDriver(cli: CliId, providerId: string, shouldFail: (req: DriverStartRequest) => boolean) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  let current: ChatEventBus;
  let listener: Parameters<ProtocolSessionDriver['onEvent']>[0] = () => undefined;
  const start = vi.fn(async (req: DriverStartRequest) => {
    current = new ChatEventBus({ sessionId: req.sessionId });
    current.on(listener);
    if (shouldFail(req)) throw new Error(`${cli} 시작 실패`);
    const result = { providerSessionId: req.resume ?? providerId, resumed: true, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    current.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });
  const sendTurn = vi.fn<ProtocolSessionDriver['sendTurn']>(async (_parts, origin) => {
    current.emit({ type: 'turn.started', turnId: 'turn', origin });
    return { accepted: true, turnId: 'turn' };
  });
  const close = vi.fn<ProtocolSessionDriver['close']>(async reason => {
    current.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
  });
  const setModel = vi.fn<ProtocolSessionDriver['setModel']>().mockResolvedValue(true);
  const driver: ProtocolSessionDriver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec: () => { throw new Error('실제 드라이버 실행 금지'); },
    start, sendTurn, close, setModel, loadHistory: async () => [],
    interrupt: async () => undefined, decideApproval: async () => true, setPermissionMode: async () => true,
    onEvent: next => { listener = next; return () => undefined; },
  };
  return {
    cli, providerId, driver, start, sendTurn, close, setModel,
    finish: () => current.emit({ type: 'turn.completed', turnId: 'turn', stopReason: 'end_turn', usage: null }),
    ask: () => current.emit({
      type: 'approval.requested', approvalId: 'question', turnId: 'turn', kind: 'question',
      title: '선택', detail: '사용자 확인', allowed: ['deny'], gateRules: [], toolCallId: null, toolName: null, changes: [],
    }),
  };
}

async function setup(rank: 'Head' | 'Body' = 'Head') {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-chat-acting-swap-'));
  const store = new ChatStore(root);
  const drivers: ReturnType<typeof mockDriver>[] = [];
  const records: Readonly<Record<string, unknown>>[] = [];
  const fail = new Map<CliId, (req: DriverStartRequest) => boolean>();
  const service = new ChatService({
    store, homeDir: root, fileExists: async () => true,
    getProject: async () => ({ dirPath: root, isNew: false, roles: [{ rank, dept: rank, cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' }] }),
    createDriver: cli => {
      const providerId = `00000000-0000-4000-8000-${String(drivers.length + 1).padStart(12, '0')}`;
      const mock = mockDriver(cli, providerId, request => fail.get(cli)?.(request) === true);
      drivers.push(mock);
      return mock.driver;
    },
    terminal: { create: () => { throw new Error('비상 터미널 미사용'); }, kill: async () => undefined, get: () => undefined },
    audit: record => records.push(record), push: () => undefined,
  });
  cleanup.push(async () => {
    try { await service.dispose(); } finally { await rm(root, { recursive: true, force: true }); }
  });
  const open = await service.open({ projectId, roleKey: 'role-0', cli: 'codex', role: rank, selection: null, resumeMode: 'auto', start: true });
  expect(open.error).toBeNull();
  const swap = (cli: CliId, handoverBrief = '') => service.swapDriverInPlace(projectId, 'role-0', {
    cli, selection: null, actingSessionKey: `${rank}-acting:${cli}`, handoverBrief, replaceActing: true,
  });
  return { service, store, drivers, records, swap, fail, sessionId: open.sessionId! };
}

describe('TASK-210-R1 대행 드라이버 교체 경계', () => {
  it.each(['Head', 'Body'] as const)('%s 교체가 같은 앱 세션과 원래 AI 복귀 ID를 보존한다', async rank => {
    const t = await setup(rank);
    const original = t.drivers[0]!;
    expect((await t.swap('claude')).ok).toBe(true);
    const previous = t.drivers[1]!;
    expect(await t.swap('agy', '새 대행 인계')).toMatchObject({ ok: true, sessionId: t.sessionId });
    const acting = t.drivers[2]!;
    expect(previous.close).toHaveBeenCalledExactlyOnceWith('model-switch');
    expect(acting.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId: t.sessionId, resume: null }));
    expect(acting.sendTurn).toHaveBeenCalledWith([
      ...(rank === 'Head' ? [{ type: 'text', text: expect.stringContaining('현재 Head 권한대행이다') }] : []),
      { type: 'text', text: '새 대행 인계' },
    ], 'handover');
    expect(t.records).toContainEqual(expect.objectContaining({ action: 'failover-swap', from: 'claude', cli: 'agy', reason: '대행 간 전환' }));
    const history = (await t.store.readPage(projectId, 'role-0', null, 100)).items;
    expect(history).toContainEqual(expect.objectContaining({ kind: 'notice', text: expect.stringContaining('대행 간 전환') }));
    expect(await t.store.getSession(projectId, 'role-0')).toMatchObject({ cli: 'codex', providerSessionId: original.providerId });

    acting.finish();
    expect(await t.service.restoreOriginalDriverInPlace(projectId, 'role-0', { returnBrief: '복귀 인계' }))
      .toMatchObject({ status: 'returned', sessionId: t.sessionId });
    expect(t.drivers.at(-1)?.start).toHaveBeenCalledWith(expect.objectContaining({ resume: original.providerId, sessionId: t.sessionId }));
  });

  it.each([false, true])('새 드라이버 시작 실패 후 직전 대행을 복구한다 (기존 대화 재개 실패: %s)', async resumeFails => {
    const t = await setup();
    await t.swap('claude');
    const previous = t.drivers[1]!;
    t.fail.set('agy', () => true);
    if (resumeFails) t.fail.set('claude', req => req.resume !== null);
    expect(await t.swap('agy')).toMatchObject({ ok: false, error: 'agy 시작 실패' });
    expect(t.drivers[3]?.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId: t.sessionId, resume: previous.providerId }));
    if (resumeFails) expect(t.drivers[4]?.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId: t.sessionId, resume: null }));
    expect(t.service.roleRuntime(projectId, 'role-0')).toMatchObject({ cli: 'claude', originalCli: 'codex', sessionId: t.sessionId });
    expect(await t.store.getSession(projectId, 'role-0')).toMatchObject({ cli: 'codex', providerSessionId: t.drivers[0]!.providerId });
  });

  it('최초 대행 시작 실패는 기존처럼 원래 AI를 복구한다', async () => {
    const t = await setup();
    t.fail.set('claude', () => true);
    expect(await t.swap('claude')).toMatchObject({ ok: false, error: 'claude 시작 실패' });
    expect(t.service.roleRuntime(projectId, 'role-0')).toMatchObject({ cli: 'codex', originalCli: null, sessionId: t.sessionId });
  });

  it.each(['turn', 'approval'] as const)('%s 중에는 기존 드라이버를 멈추지 않고 예약 신호를 준다', async blocked => {
    const t = await setup();
    await t.swap('claude', blocked === 'turn' ? '응답 시작' : '');
    const previous = t.drivers[1]!;
    if (blocked === 'approval') previous.ask();
    expect(await t.swap('agy')).toMatchObject({ ok: false, pending: true, sessionId: t.sessionId });
    expect(previous.close).not.toHaveBeenCalled();
    expect(t.drivers).toHaveLength(2);
  });

  it('모델 변경이 프로젝트 큐를 사용 중이어도 먼저 예약으로 응답한다', async () => {
    const t = await setup();
    await t.swap('claude');
    const previous = t.drivers[1]!;
    const gate = deferred<boolean>();
    previous.setModel.mockReturnValueOnce(gate.promise);
    const changing = t.service.setModel(t.sessionId, { model: 'Sonnet 5.5', effort: 'low' }, 'user-click');
    try {
      await vi.waitFor(() => expect(previous.setModel).toHaveBeenCalledTimes(1));
      expect(await t.swap('agy')).toMatchObject({ ok: false, pending: true, sessionId: t.sessionId });
      expect(previous.close).not.toHaveBeenCalled();
    } finally {
      gate.resolve(true);
      await changing;
    }
  });
});
