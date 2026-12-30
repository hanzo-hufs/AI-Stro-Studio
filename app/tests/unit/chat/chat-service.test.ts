import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { IpcEventMap } from '../../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type IpcV2ChatInvokeMap,
  type NormalizedChatEvent, type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus, agyBrainDir, type ChatEventInput } from '../../../src/main/protocol';
import type { CreateSessionRequest, SessionInfo } from '../../../src/main/pty/session-manager';

const REF = '00000000-0000-4000-8000-000000000001';
const NEXT_REF = '00000000-0000-4000-8000-000000000002';
const KEY = { projectId: 'project-id', roleKey: 'role-0' };
const OPEN = { ...KEY, cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true } as const;
const AT = '2026-12-14T00:00:00.000Z';
const TEXT = [{ type: 'text', text: '사용자 메시지' }] as const;

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;

  constructor(readonly cli: CliId) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
  }

  launchSpec(): never { throw new Error('테스트는 프로세스를 띄우지 않습니다.'); }

  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? REF, resumed: req.resume !== null, model: req.selection?.model ?? 'demo', effort: req.selection?.effort ?? null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });

  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    const turnId = 'turn-1';
    this.emit({ type: 'user.message', turnId, origin, text: parts.map((part) => part.type === 'text' ? part.text : '').join(' '), attachments: [] });
    this.emit({ type: 'turn.started', turnId, origin });
    return { accepted: true, turnId } as const;
  });
  readonly interrupt = vi.fn<ProtocolSessionDriver['interrupt']>(async () => undefined);
  readonly decideApproval = vi.fn<ProtocolSessionDriver['decideApproval']>(async () => true);
  readonly setModel = vi.fn<ProtocolSessionDriver['setModel']>(async () => true);
  readonly setPermissionMode = vi.fn<ProtocolSessionDriver['setPermissionMode']>(async () => true);
  readonly close = vi.fn<ProtocolSessionDriver['close']>(async (reason) => {
    this.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
  });

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(input: ChatEventInput): void { this.bus.emit(input); }

  ask(approvalId = 'approve-1'): void {
    this.emit({ type: 'approval.requested', approvalId, turnId: 'turn-1', kind: 'command', title: '비밀 제목',
      detail: '비밀 본문', allowed: ['allow-once', 'deny'], toolCallId: null, toolName: null, changes: [], gateRules: ['G-03'] });
  }

  finish(): void {
    this.emit({ type: 'turn.completed', turnId: 'turn-1', stopReason: 'end_turn', usage: null });
  }
}

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
});

async function setup(isNew = false) {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-chat-service-'));
  const store = new ChatStore(base);
  const drivers: MockDriver[] = [];
  const records: Readonly<Record<string, unknown>>[] = [];
  const batches: IpcEventMap['chat:event'][] = [];
  const surfaces: IpcEventMap['chat:surface-state'][] = [];
  const terminals = new Map<string, SessionInfo>();
  const createDriver = vi.fn((cli: CliId) => {
    const driver = new MockDriver(cli);
    drivers.push(driver);
    return driver;
  });
  const create = vi.fn((req: CreateSessionRequest): SessionInfo => {
    const info: SessionInfo = { ...req, id: `pty-${terminals.size + 1}`, pid: 123, state: 'IDLE_PROMPT' };
    terminals.set(info.id, info);
    return info;
  });
  const kill = vi.fn(async (id: string) => {
    const info = terminals.get(id);
    if (info !== undefined) terminals.set(id, { ...info, state: 'EXITED' });
  });
  const service = new ChatService({
    store, createDriver, homeDir: base, fileExists: async () => true,
    getProject: async (projectId) => projectId === KEY.projectId ? { dirPath: base, isNew } : null,
    terminal: { create, kill, get: (id) => terminals.get(id) },
    push: (channel, payload) => {
      if (channel === 'chat:event') batches.push(payload as IpcEventMap['chat:event']);
      if (channel === 'chat:surface-state') surfaces.push(payload as IpcEventMap['chat:surface-state']);
    },
    audit: (record) => records.push(record),
  });
  cleanup.push(async () => {
    await service.dispose();
    await rm(base, { recursive: true, force: true });
  });
  return { store, service, base, drivers, createDriver, create, kill, terminals, records, batches, surfaces };
}

describe('ChatService', () => {
  it('CLI 없이 즉시 복원하고 이전 페이지를 조회한다', async () => {
    const { store, service, createDriver } = await setup();
    await store.upsertSession({ ...KEY, cli: 'codex', providerSessionId: REF });
    await Promise.all(Array.from({ length: 202 }, (_, i) => store.appendItem(KEY.projectId, KEY.roleKey, {
      kind: 'user', id: `item-${i}`, turnId: `turn-${i}`, at: AT, origin: 'user', text: `message-${i}`,
    })));
    vi.useFakeTimers();
    const restored = await service.open({ ...OPEN, start: false });
    expect(restored).toMatchObject({ sessionId: null, state: null, hasMore: true, error: null });
    expect(restored.items).toHaveLength(200);
    expect(restored.items[0]?.id).toBe('item-2');
    expect(createDriver).not.toHaveBeenCalled();
    const before = await service.history({ ...KEY, beforeItemId: 'item-2', limit: 2 });
    expect(before.items.map((item) => item.id)).toEqual(['item-0', 'item-1']);
  }, 15_000);

  it('파일에 기록한 공급자 ID로 재개하고 동시 open 요청에는 드라이버 한 개를 사용한다', async () => {
    const { store, service, drivers, createDriver } = await setup(true);
    await store.upsertSession({ ...KEY, cli: 'codex', providerSessionId: REF });
    const [first, second] = await Promise.all([service.open(OPEN), service.open(OPEN)]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ resumed: true, state: 'IDLE_PROMPT', error: null });
    expect(createDriver).toHaveBeenCalledTimes(1);
    expect(drivers[0]?.start).toHaveBeenCalledWith(expect.objectContaining({ resume: REF }));
    expect(drivers[0]?.sendTurn).not.toHaveBeenCalled();
  });

  it('정규화 이벤트를 16ms로 묶고 턴 종료 시 즉시 푸시하며 완성 항목을 저장한다', async () => {
    const { service, drivers, batches } = await setup();
    vi.useFakeTimers();
    const opened = await service.open(OPEN);
    const driver = drivers[0]!;
    driver.emit({ type: 'text.delta', turnId: 'turn-1', messageId: 'message', delta: '첫 ' });
    driver.emit({ type: 'text.delta', turnId: 'turn-1', messageId: 'message', delta: '프레임' });
    await vi.advanceTimersByTimeAsync(15);
    expect(batches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(batches).toMatchObject([{ sessionId: opened.sessionId, events: [
      { seq: 1, type: 'session.bound' },
      { seq: 3, type: 'text.delta', turnId: 'turn-1', messageId: 'message', delta: '첫 프레임' },
    ] }]);

    driver.emit({ type: 'text.delta', turnId: 'turn-1', messageId: 'message', delta: ' 완료' });
    driver.finish();
    expect(batches[1]?.events.map((event) => event.seq)).toEqual([4, 5]);
    vi.useRealTimers();
    await service.close(opened.sessionId!);
    const stored = await service.history({ ...KEY, beforeItemId: null, limit: 200 });
    expect(stored.items).toMatchObject([{ kind: 'assistant', markdown: '첫 프레임 완료' }, { kind: 'turn-end' }]);
  });

  it('렌더러 입력 출처를 user로 고정하고 메인 내부 입력만 chain으로 보낸다', async () => {
    const { service, drivers } = await setup();
    const { sessionId } = await service.open(OPEN);
    const driver = drivers[0]!;
    await expect(service.send(sessionId!, TEXT)).resolves.toMatchObject({ accepted: true });
    expect(driver.sendTurn).toHaveBeenLastCalledWith([
      { type: 'text', text: expect.stringContaining('사용자와의 대화가 최우선') }, ...TEXT,
    ], 'user');
    await expect(service.sendInternal(sessionId!, TEXT, 'chain')).resolves.toEqual({ accepted: false, reason: 'busy' });
    driver.finish();
    await expect(service.sendInternal(sessionId!, TEXT, 'chain')).resolves.toMatchObject({ accepted: true });
    expect(driver.sendTurn).toHaveBeenLastCalledWith(TEXT, 'chain');
  });

  it('작업 중과 승인 대기를 막고, 각 프로세스 종료가 끝난 뒤 동일 대화로 전환한다', async () => {
    const { service, drivers, createDriver, create, kill, surfaces, terminals } = await setup();
    const { sessionId } = await service.open(OPEN);
    const driver = drivers[0]!;
    await service.send(sessionId!, TEXT);
    const toTerminal = { ...KEY, to: 'terminal' } as const;
    const toChat = { ...KEY, to: 'chat' } as const;
    await expect(service.switchSurface(toTerminal)).resolves.toMatchObject({ ok: false, reason: 'busy' });
    driver.ask();
    await expect(service.switchSurface(toTerminal)).resolves.toMatchObject({ ok: false, reason: 'awaiting-approval' });
    driver.finish();
    expect(create).not.toHaveBeenCalled();

    const originalClose = driver.close.getMockImplementation()!;
    let finishClose!: () => void;
    const closing = new Promise<void>((resolve) => { finishClose = resolve; });
    driver.close.mockImplementationOnce(async (reason) => { await closing; await originalClose(reason); });
    const switching = service.switchSurface(toTerminal);
    await vi.waitFor(() => expect(driver.close).toHaveBeenCalledWith('surface-switch'));
    expect(create).not.toHaveBeenCalled();
    finishClose();
    const terminal = await switching;
    expect(terminal).toMatchObject({ ok: true, reason: null });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ sessionRef: REF, resume: true }));
    expect(surfaces.at(-1)).toEqual({ ...KEY, surface: 'terminal', sessionId: terminal.sessionId, state: 'IDLE_PROMPT' });
    await expect(service.open(OPEN)).resolves.toMatchObject({ sessionId: null, error: expect.any(String) });

    const info = terminals.get(terminal.sessionId!)!;
    terminals.set(info.id, { ...info, state: 'BUSY' });
    await expect(service.switchSurface(toChat)).resolves.toMatchObject({ ok: false, reason: 'busy' });
    terminals.set(info.id, { ...info, state: 'AWAITING_USER_TUI' });
    await expect(service.switchSurface(toChat)).resolves.toMatchObject({ ok: false, reason: 'awaiting-approval' });
    terminals.set(info.id, { ...info, state: 'IDLE_PROMPT', sessionRef: NEXT_REF });

    const originalKill = kill.getMockImplementation()!;
    let finishKill!: () => void;
    const killing = new Promise<void>((resolve) => { finishKill = resolve; });
    kill.mockImplementationOnce(async (id) => { await killing; await originalKill(id); });
    const returning = service.switchSurface(toChat);
    await vi.waitFor(() => expect(kill).toHaveBeenCalledWith(info.id));
    expect(createDriver).toHaveBeenCalledTimes(1);
    finishKill();
    await expect(returning).resolves.toMatchObject({ ok: true, reason: null });
    expect(drivers[1]?.start).toHaveBeenCalledWith(expect.objectContaining({ resume: NEXT_REF }));
    expect(surfaces.at(-1)).toMatchObject({ ...KEY, surface: 'chat', state: 'IDLE_PROMPT' });
  });

  it('G-03은 클릭만 승인하고 감사 로그에는 식별자와 결정만 담는다', async () => {
    const { service, drivers, records, batches } = await setup();
    const { sessionId } = await service.open(OPEN);
    const driver = drivers[0]!;
    // DEC-60 이후 기본 권한은 proactive(비크리티컬 자동 허용)다. 이 테스트는 클릭 전용 결정을 보므로 매번 묻기로 둔다.
    expect((await service.setPermissionMode(sessionId!, 'ask')).ok).toBe(true);
    driver.ask();
    expect(batches.at(-1)?.events.at(-1)?.type).toBe('approval.requested');
    await expect(Reflect.apply(service.decideApproval, service, [sessionId, 'approve-1', 'allow-once', 'chain'])).resolves.toBe(false);
    expect(driver.decideApproval).not.toHaveBeenCalled();
    await expect(service.decideApproval(sessionId!, 'approve-1', 'allow-once', 'user-click')).resolves.toBe(true);
    expect(driver.decideApproval).toHaveBeenCalledExactlyOnceWith('approve-1', 'allow-once', 'user-click');
    expect(records.at(-1)).toEqual({ kind: 'chat', at: expect.any(String), gateId: 'G-03', action: 'approval-decide',
      sessionId, approvalId: 'approve-1', decision: 'allow-once', ok: true, route: 'user', decidedBy: 'user-click' });
    expect(JSON.stringify(records)).not.toContain('비밀');
  });

  it('PTY 종료에 실패하면 채팅으로 전환하거나 채팅을 직접 시작할 수 없다', async () => {
    const { service, drivers, base, kill, terminals } = await setup();
    const { sessionId } = await service.createTerminal(KEY.projectId, { ...OPEN, cwd: base });
    kill.mockImplementationOnce(async (id) => {
      const terminal = terminals.get(id)!;
      service.onTerminalKillFailure(id);
      terminals.set(id, { ...terminal, state: 'EXITED' });
    });
    await expect(service.switchSurface({ ...KEY, to: 'chat' })).resolves.toEqual({ ok: false, sessionId: null, reason: 'failed' });
    expect(kill).toHaveBeenCalledWith(sessionId);
    await expect(service.open(OPEN)).resolves.toMatchObject({ sessionId: null, error: expect.stringContaining('종료') });
    expect(drivers).toHaveLength(0);
  });

  it('같은 모델은 그대로 쓰고 승인 없는 Astra 승격은 드라이버에 전달하지 않는다', async () => {
    const { service, drivers } = await setup();
    const { sessionId } = await service.open(OPEN);
    const driver = drivers[0]!;
    await expect(service.setModel(sessionId!, { model: 'demo', effort: null }, 'not-high-cost')).resolves.toBe(true);
    const astra = { model: 'gpt-6.2-astra', effort: 'high' };
    await expect(service.setModel(sessionId!, astra, 'not-high-cost')).rejects.toThrow('G-19');
    expect(driver.setModel).not.toHaveBeenCalled();
    await expect(service.setModel(sessionId!, astra, 'user-click')).resolves.toBe(true);
    expect(driver.setModel).toHaveBeenCalledExactlyOnceWith(astra, 'user-click');
  });

  it('Claude의 재시작이 필요한 모델 변경은 앱 세션 ID와 이벤트 순서를 유지한다', async () => {
    const { service, drivers, batches } = await setup();
    const { sessionId } = await service.open({ ...OPEN, cli: 'claude' });
    const driver = drivers[0]!;
    await service.send(sessionId!, TEXT);
    driver.finish();
    driver.setModel.mockResolvedValueOnce(false);
    const next = { model: 'demo', effort: 'high' };
    await expect(service.setModel(sessionId!, next, 'not-high-cost')).resolves.toBe(true);
    expect(driver.close).toHaveBeenCalledWith('model-switch');
    expect(drivers[1]?.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId, resume: REF, selection: next }));
    await expect(service.sendInternal(sessionId!, TEXT, 'chain')).resolves.toMatchObject({ accepted: true });
    drivers[1]?.finish();
    const events = batches.flatMap((batch) => batch.events);
    expect(events.every((event) => event.sessionId === sessionId)).toBe(true);
    expect(events.filter((event) => event.type === 'session.exited')).toHaveLength(0);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 6, 7, 8, 9]);
  });

  it('신규 프로젝트 Head의 첫 IDLE에서 킥오프를 보내고 새 대화에서도 다시 보내지 않는다', async () => {
    const { store, service, drivers } = await setup(true);
    const opened = await service.open(OPEN);
    expect(drivers[0]?.sendTurn).toHaveBeenCalledExactlyOnceWith([
      { type: 'text', text: expect.stringContaining('사용자와의 대화가 최우선') },
      { type: 'text', text: expect.stringContaining('START.md') },
    ], 'kickoff');
    await expect(store.getSession(KEY.projectId, KEY.roleKey)).resolves.toMatchObject({ kickoffSent: true });
    const next = await service.newChat(KEY);
    expect(next).toMatchObject({ sessionId: expect.any(String), error: null });
    expect(next.sessionId).not.toBe(opened.sessionId);
    expect(drivers[0]?.close).toHaveBeenCalledWith('new-chat');
    expect(drivers[1]?.start).toHaveBeenCalledWith(expect.objectContaining({ resume: null }));
    expect(drivers[1]?.sendTurn).not.toHaveBeenCalled();
    await expect(service.history({ ...KEY, beforeItemId: null, limit: 200 })).resolves.toEqual({ items: [], hasMore: false });
    await expect(store.getSession(KEY.projectId, KEY.roleKey)).resolves.toMatchObject({ kickoffSent: true });
  });

  it('agy가 바인딩한 대화 하위만 해당 프로젝트 프리뷰 루트에 등록한다', async () => {
    const { service, base } = await setup();
    const open: IpcV2ChatInvokeMap['chat:open']['request'] = { ...OPEN, cli: 'agy' };
    const brainRoot = agyBrainDir(base, REF, process.platform);
    await mkdir(brainRoot, { recursive: true });
    await service.open(open);
    expect(service.previewRoots(KEY.projectId)).toEqual([brainRoot]);
    expect(service.previewRoots('other-project')).toEqual([]);
    await service.closeProject(KEY.projectId);
    expect(service.previewRoots(KEY.projectId)).toEqual([]);
  });
});
