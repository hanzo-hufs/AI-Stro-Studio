import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type NormalizedChatEvent,
  type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService, independentTaskDivider } from '../../../src/main/chat/chat-service';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';

const AT = '2026-12-19T00:00:00.000Z';
const PID = 'project-id';

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  readonly providerRef: string;
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;
  private turn = 0;
  current = '';

  constructor(readonly cli: CliId, ref: string) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
    this.providerRef = ref;
  }

  launchSpec(): never { throw new Error('테스트는 프로세스를 띄우지 않습니다.'); }
  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? this.providerRef, resumed: req.resume !== null, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });
  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    this.turn += 1;
    this.current = `${this.cli}-t${this.turn}`;
    this.emit({ type: 'user.message', turnId: this.current, origin, text: parts.map((part) => part.type === 'text' ? part.text : '').join(' '), attachments: [] });
    this.emit({ type: 'turn.started', turnId: this.current, origin });
    this.emit({ type: 'turn.completed', turnId: this.current, stopReason: 'end_turn', usage: null });
    return { accepted: true, turnId: this.current } as const;
  });
  readonly interrupt = vi.fn(async () => undefined);
  readonly decideApproval = vi.fn(async () => true);
  readonly setModel = vi.fn(async () => true);
  readonly setPermissionMode = vi.fn(async () => true);
  readonly close = vi.fn(async (reason) => { this.emit({ type: 'session.exited', reason, exitCode: 0, signal: null }); });
  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(input: ChatEventInput): void { this.bus.emit(input); }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose().catch(() => undefined);
});

async function setup() {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-independent-session-'));
  cleanup.push(() => rm(base, { recursive: true, force: true }));
  const store = new ChatStore(base);
  const drivers: MockDriver[] = [];
  let seq = 0;
  const service = new ChatService({
    store, homeDir: base, fileExists: async () => true, now: () => new Date(AT),
    createDriver: (cli) => {
      seq += 1;
      const driver = new MockDriver(cli, `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`);
      drivers.push(driver);
      return driver;
    },
    getProject: async (id) => id === PID ? {
      dirPath: base, isNew: false,
      roles: [
        { rank: 'Head', dept: '기획', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
        { rank: 'Body', dept: '구현', cli: 'claude', model: 'sonnet', effort: 'high' },
      ],
    } : null,
    terminal: { create: () => { throw new Error('no terminal'); }, kill: async () => undefined, get: () => undefined },
    push: () => undefined,
  });
  cleanup.push(() => service.dispose());
  const openBody = () => service.open({
    projectId: PID, roleKey: 'role-1', cli: 'claude', role: 'Body', selection: null, resumeMode: 'auto', start: true,
  });
  const history = () => store.readPage(PID, 'role-1', null, 200);
  return { store, service, drivers, openBody, history };
}

describe('prepareIndependentTaskSession', () => {
  it('최초 빈 슬롯이면 구분선 없이 아무 것도 하지 않는다', async () => {
    const t = await setup();
    expect(await t.service.prepareIndependentTaskSession(PID, 'role-1', 'TASK-253')).toEqual({ error: null });
    expect(t.drivers).toHaveLength(0);
    expect((await t.history()).items).toEqual([]);
  });

  it('독립 작업이면 providerSessionId를 지우고 resume:null로 새 CLI를 열며 UI 기록과 구분선을 남긴다', async () => {
    const t = await setup();
    const opened = await t.openBody();
    expect(opened.error).toBeNull();
    const first = t.drivers[0]!;
    const sessionId = t.service.roleRuntime(PID, 'role-1')!.sessionId!;
    expect((await t.service.send(sessionId, [{ type: 'text', text: '이전 작업 질문' }])).accepted).toBe(true);
    await vi.waitFor(async () => {
      expect((await t.store.getSession(PID, 'role-1'))?.providerSessionId).toBe(first.providerRef);
    });

    expect(await t.service.prepareIndependentTaskSession(PID, 'role-1', 'TASK-253')).toEqual({ error: null });
    const second = t.drivers.at(-1)!;
    expect(second).not.toBe(first);
    expect(second.start).toHaveBeenCalledWith(expect.objectContaining({ resume: null }));
    // Claude는 첫 턴 전까지 resumable이 아니라 저장소 providerSessionId가 null로 남는다(리셋 확인).
    expect((await t.store.getSession(PID, 'role-1'))?.providerSessionId).toBeNull();
    const items = (await t.history()).items;
    expect(items.some((item) => item.kind === 'user' && 'text' in item && item.text === '이전 작업 질문')).toBe(true);
    expect(items.some((item) => item.kind === 'notice' && 'text' in item && item.text === independentTaskDivider('TASK-253'))).toBe(true);
  });

  it('같은 독립 작업 ID를 살아 있는 세션에 다시 준비하면 CLI를 다시 열지 않는다', async () => {
    const t = await setup();
    await t.openBody();
    const sessionId = t.service.roleRuntime(PID, 'role-1')!.sessionId!;
    expect((await t.service.send(sessionId, [{ type: 'text', text: '이전 작업 질문' }])).accepted).toBe(true);
    expect(await t.service.prepareIndependentTaskSession(PID, 'role-1', 'TASK-253')).toEqual({ error: null });
    const afterFirst = t.drivers.length;
    expect(afterFirst).toBeGreaterThan(1);
    expect(await t.service.prepareIndependentTaskSession(PID, 'role-1', 'TASK-253')).toEqual({ error: null });
    expect(t.drivers).toHaveLength(afterFirst);
  });

  it('-R1 작업 ID는 세션을 건드리지 않는다', async () => {
    const t = await setup();
    await t.openBody();
    const first = t.drivers[0]!;
    const before = (await t.store.getSession(PID, 'role-1'))?.providerSessionId;
    expect(await t.service.prepareIndependentTaskSession(PID, 'role-1', 'TASK-253-R1')).toEqual({ error: null });
    expect(t.drivers).toHaveLength(1);
    expect(first.start).toHaveBeenCalledTimes(1);
    expect((await t.store.getSession(PID, 'role-1'))?.providerSessionId).toBe(before);
  });

  it('대행 중 슬롯은 바인딩을 유지한 채 대행 드라이버만 새로 연다', async () => {
    const t = await setup();
    await t.openBody();
    const swap = await t.service.swapDriverInPlace(PID, 'role-1', {
      cli: 'codex',
      selection: { model: 'gpt-6.2-sol', effort: 'medium' },
      actingSessionKey: 'body-acting:role-1:codex',
      handoverBrief: '',
    });
    expect(swap.ok, swap.error ?? '').toBe(true);
    expect(t.service.roleRuntime(PID, 'role-1')).toMatchObject({ actingSessionKey: 'body-acting:role-1:codex', cli: 'codex' });
    expect(await t.service.prepareIndependentTaskSession(PID, 'role-1', 'TASK-253')).toEqual({ error: null });
    expect(t.service.roleRuntime(PID, 'role-1')).toMatchObject({ actingSessionKey: 'body-acting:role-1:codex', cli: 'codex' });
    expect(t.drivers.at(-1)!.start).toHaveBeenCalledWith(expect.objectContaining({ resume: null }));
    expect((await t.history()).items.some((item) => item.kind === 'notice' && 'text' in item && item.text === independentTaskDivider('TASK-253'))).toBe(true);
  });
});
