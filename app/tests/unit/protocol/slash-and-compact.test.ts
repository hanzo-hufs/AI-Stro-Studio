/**
 * TASK-320 REQ-1·REQ-2: 5-AI full-access 매핑 · commands.updated 정규화 · compactContext · 채팅 캐시/75% 자동압축.
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { IpcEventMap } from '../../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type NormalizedChatEvent,
  type ProtocolSessionDriver, type ProtocolSlashCommand, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { ChatService, compactDivider } from '../../../src/main/chat/chat-service';
import { createProtocolDriverFactory } from '../../../src/main/chat/driver-factory';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus, type ChatEventInput } from '../../../src/main/protocol';
import { CodexAppServerDriver } from '../../../src/main/protocol/drivers/codex-app-server';
import { CopilotAcpDriver } from '../../../src/main/protocol/drivers/copilot-acp';
import { GrokAcpDriver } from '../../../src/main/protocol/drivers/grok-acp';
import { FakeChild, createFakeSpawn } from './core/fake-child';
import { resultSuccess } from '../../fixtures/protocol/claude/wire-samples';
import { SESSION_A, promptResult } from '../../fixtures/protocol/agy/wire-samples';
import {
  answer, createAgyHarness, emitUpdates, finishPrompt, ofType, params, requests, startAndSend, types, waitFor,
} from './agy/harness';
import { answerControl, controlRequests, createHarness, startDriver, userMessages } from './claude/harness';
import type { CreateSessionRequest, SessionInfo } from '../../../src/main/pty/session-manager';

describe('Claude: commands.updated · full-access · compactContext', () => {
  it('initialize commands를 정규화해 commands.updated를 낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    expect(ofType(h.events, 'commands.updated')[0]?.commands).toEqual([{ name: 'help', description: 'Show help' }]);
  });

  it('setPermissionMode(full-access)는 default를 보내 can_use_tool 경유 앱 full-access 가드를 유지한다', async () => {
    const h = createHarness();
    await startDriver(h);
    const changing = h.driver.setPermissionMode('full-access');
    await answerControl(h.child, 'set_permission_mode', { mode: 'default' });
    await expect(changing).resolves.toBe(true);
    expect(controlRequests(h.child, 'set_permission_mode')[0]?.request).toMatchObject({
      subtype: 'set_permission_mode', mode: 'default',
    });
  });

  it('compactContext는 /compact를 보내고 user.message·turn.started·turn.completed 없이 context.compacted를 낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    const compacting = h.driver.compactContext('keep code');
    await waitFor(() => userMessages(h.child).length === 1, 'compact stdin');
    expect(userMessages(h.child)[0]).toMatchObject({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: '/compact keep code' }] },
    });
    expect(ofType(h.events, 'user.message')).toHaveLength(0);
    expect(ofType(h.events, 'turn.started')).toHaveLength(0);
    h.child.emitLine({ type: 'system', subtype: 'compact_boundary' });
    h.child.emitLine(resultSuccess('ok', { input_tokens: 12, output_tokens: 1 }));
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(h.events, 'context.compacted')).toMatchObject([{ trigger: 'manual' }]);
    expect(ofType(h.events, 'turn.completed')).toHaveLength(0);
  });

  it('compact_boundary compact_metadata.trigger=auto를 그대로 낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    const compacting = h.driver.compactContext();
    await waitFor(() => userMessages(h.child).length === 1, 'compact stdin');
    h.child.emitLine({
      type: 'system', subtype: 'compact_boundary',
      compact_metadata: { trigger: 'auto', pre_tokens: 88 },
    });
    h.child.emitLine(resultSuccess('ok', { input_tokens: 12, output_tokens: 1 }));
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(h.events, 'context.compacted')).toMatchObject([{ trigger: 'auto', preTokens: 88 }]);
  });

  it('compactContext는 controlMs를 넘겨도 compactMs 안의 compact_boundary+result면 성공한다', async () => {
    const h = createHarness({
      timeouts: { handshakeMs: 300, controlMs: 50, compactMs: 500, closeGraceMs: 40, killWaitMs: 40 },
    });
    await startDriver(h);
    const compacting = h.driver.compactContext();
    await waitFor(() => userMessages(h.child).length === 1, 'compact stdin');
    await new Promise((resolve) => setTimeout(resolve, 80));
    h.child.emitLine({ type: 'system', subtype: 'compact_boundary' });
    h.child.emitLine(resultSuccess('ok', { input_tokens: 12, output_tokens: 1 }));
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(h.events, 'context.compacted')).toMatchObject([{ trigger: 'manual' }]);
  });

  it('compacting이 없어도 CLI compact_boundary는 context.compacted(trigger: auto)를 낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.emitLine({
      type: 'system', subtype: 'compact_boundary',
      compact_metadata: { trigger: 'auto', pre_tokens: 150_000, post_tokens: 20_000 },
    });
    expect(ofType(h.events, 'context.compacted')).toMatchObject([{
      trigger: 'auto', preTokens: 150_000, postTokens: 20_000,
    }]);
    expect(ofType(h.events, 'turn.started')).toHaveLength(0);
  });
});

describe('agy: available_commands_update · advertised compact/compress', () => {
  it('빈 명령 목록은 내지 않고, 선행 / 를 제거한 목록만 낸다', async () => {
    const h = createAgyHarness();
    await startAndSend(h, '안녕');
    emitUpdates(h.child, SESSION_A, [{ sessionUpdate: 'available_commands_update', availableCommands: [] }]);
    expect(ofType(h.events, 'commands.updated')).toHaveLength(0);
    emitUpdates(h.child, SESSION_A, [{
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: '/compress', description: '압축', input: { hint: '지시' } },
        { name: '', description: '빈 이름' },
        { name: 'compress', description: '중복' },
      ],
    }]);
    expect(ofType(h.events, 'commands.updated')[0]?.commands).toEqual([
      { name: 'compress', description: '압축', argHint: '지시' },
    ]);
  });

  it('compactContext는 광고된 compress 이름을 쓰고 완료 시 context.compacted만 낸다', async () => {
    const h = createAgyHarness();
    const first = await startAndSend(h, '안녕');
    emitUpdates(h.child, SESSION_A, [{
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'compress', description: '압축' }],
    }]);
    finishPrompt(h, first.promptId, promptResult('end_turn'));
    await waitFor(() => ofType(h.events, 'turn.completed').length === 1, '첫 턴 종료');
    const beforeUser = ofType(h.events, 'user.message').length;
    const beforeStarted = ofType(h.events, 'turn.started').length;
    const compacting = h.driver.compactContext('짧게');
    await waitFor(() => requests(h.child, 'session/prompt').length === 2, 'compact prompt');
    expect(params(requests(h.child, 'session/prompt')[1])).toEqual({
      sessionId: SESSION_A, prompt: [{ type: 'text', text: '/compress 짧게' }],
    });
    await answer(h.child, 'session/prompt', promptResult('end_turn'), 1);
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(h.events, 'user.message')).toHaveLength(beforeUser);
    expect(ofType(h.events, 'turn.started')).toHaveLength(beforeStarted);
    expect(ofType(h.events, 'context.compacted')).toHaveLength(1);
    expect(types(h.events).filter((type) => type === 'turn.completed')).toHaveLength(1);
  });
});

const REF = '00000000-0000-4000-8000-000000000001';
const KEY = { projectId: 'project-id', roleKey: 'role-0' };
const OPEN = { ...KEY, cli: 'codex' as const, role: 'Head' as const, selection: null, resumeMode: 'auto' as const, start: true };
const AT = '2026-12-14T00:00:00.000Z';

class CompactMockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;
  compactCalls = 0;
  compactImpl: () => Promise<{ ok: boolean; error?: string }> = async () => ({ ok: true });

  constructor(readonly cli: CliId) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
  }

  launchSpec(): never { throw new Error('테스트는 프로세스를 띄우지 않습니다.'); }
  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date(AT) });
    this.bus.on((event) => { for (const listen of this.listeners) listen(event); });
    const result = { providerSessionId: req.resume ?? REF, resumed: req.resume !== null, model: 'demo', effort: null };
    this.emit({ type: 'session.bound', ...result, cli: this.cli, engine: this.engine, cliVersion: null, permissionMode: req.permissionMode });
    return result;
  });
  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);
  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    const turnId = `turn-${this.compactCalls + 1}`;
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
  async compactContext(): Promise<{ readonly ok: boolean; readonly error?: string }> {
    this.compactCalls += 1;
    return this.compactImpl();
  }
  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(input: ChatEventInput): void { this.bus.emit(input); }
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
});

async function setupChat() {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-slash-compact-'));
  const store = new ChatStore(base);
  const drivers: CompactMockDriver[] = [];
  const batches: IpcEventMap['chat:event'][] = [];
  const terminals = new Map<string, SessionInfo>();
  const service = new ChatService({
    store, homeDir: base, fileExists: async () => true,
    createDriver: (cli: CliId) => {
      const driver = new CompactMockDriver(cli);
      drivers.push(driver);
      return driver;
    },
    getProject: async (projectId) => projectId === KEY.projectId ? { dirPath: base, isNew: false } : null,
    terminal: {
      create: (req: CreateSessionRequest): SessionInfo => {
        const info: SessionInfo = { ...req, id: `pty-${terminals.size + 1}`, pid: 1, state: 'IDLE_PROMPT' };
        terminals.set(info.id, info);
        return info;
      },
      kill: async () => undefined,
      get: (id) => terminals.get(id),
    },
    push: (channel, payload) => {
      if (channel === 'chat:event') batches.push(payload as IpcEventMap['chat:event']);
    },
  });
  cleanup.push(async () => {
    await service.dispose();
    await rm(base, { recursive: true, force: true });
  });
  return { service, drivers, batches };
}

describe('chat-service: 명령 캐시 · 수동 압축 · 75% 자동 압축', () => {
  it('commands.updated를 캐시하고 compactSupported를 돌려준다', async () => {
    const { service, drivers } = await setupChat();
    const { sessionId } = await service.open(OPEN);
    const commands: ProtocolSlashCommand[] = [{ name: 'compact', description: '압축' }];
    drivers[0]!.emit({ type: 'commands.updated', commands });
    expect(service.getSessionCommands(sessionId!)).toEqual({ commands, compactSupported: true });
  });

  it('진행 중 턴이면 compactSession을 거부한다', async () => {
    const { service } = await setupChat();
    const { sessionId } = await service.open(OPEN);
    await service.send(sessionId!, [{ type: 'text', text: '작업' }]);
    await expect(service.compactSession(sessionId!)).resolves.toMatchObject({ ok: false, compacted: false, error: 'busy' });
  });

  it('75% 유휴 자동 압축 실패는 경고 1회만 남기고 재시도하지 않는다', async () => {
    const { service, drivers, batches } = await setupChat();
    const { sessionId } = await service.open(OPEN);
    const driver = drivers[0]!;
    driver.compactImpl = async () => ({ ok: false, error: 'provider' });
    driver.emit({
      type: 'turn.completed', turnId: 'turn-auto-1', stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null, thinkingTokens: null, contextUsed: 75, contextSize: 100 },
    });
    await waitFor(() => {
      const notices = batches.flatMap((batch) => batch.events).filter((event) => event.type === 'session.notice');
      return driver.compactCalls === 1 && notices.some((event) => event.type === 'session.notice' && event.text.includes('자동 압축에 실패'));
    }, 'auto compact fail notice');
    const notices = batches.flatMap((batch) => batch.events).filter((event) => event.type === 'session.notice');
    expect(notices.some((event) => event.type === 'session.notice' && event.text.includes('자동 압축에 실패'))).toBe(true);
    driver.emit({
      type: 'turn.completed', turnId: 'turn-auto-2', stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null, thinkingTokens: null, contextUsed: 80, contextSize: 100 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(driver.compactCalls).toBe(1);
    expect(compactDivider(75, 80)).toBe('─── 문맥 압축 완료 (75 → 80) ───');
  });

  it('유휴 수동 압축은 구분선을 남긴다', async () => {
    const { service, drivers, batches } = await setupChat();
    const { sessionId } = await service.open(OPEN);
    drivers[0]!.compactImpl = async () => {
      drivers[0]!.emit({ type: 'context.compacted', trigger: 'manual', preTokens: 90, postTokens: 40 });
      return { ok: true };
    };
    await expect(service.compactSession(sessionId!, '짧게')).resolves.toMatchObject({ ok: true, compacted: true, postTokens: 40 });
    await waitFor(() => {
      const notices = batches.flatMap((batch) => batch.events).filter((event) => event.type === 'session.notice');
      return notices.some((event) => event.type === 'session.notice' && event.text === '─── 문맥 압축 완료 (90 → 40) ───');
    }, 'manual compact divider');
  });

  it('자동 압축 실패 경고에 timeout 사유를 넣고, context.compacted 뒤 autoCompactFailed를 푼다', async () => {
    const { service, drivers, batches } = await setupChat();
    await service.open(OPEN);
    const driver = drivers[0]!;
    driver.compactImpl = async () => ({ ok: false, error: 'timeout' });
    driver.emit({
      type: 'turn.completed', turnId: 'turn-auto-1', stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null, thinkingTokens: null, contextUsed: 75, contextSize: 100 },
    });
    await waitFor(() => {
      const notices = batches.flatMap((batch) => batch.events).filter((event) => event.type === 'session.notice');
      return driver.compactCalls === 1 && notices.some((event) => event.type === 'session.notice'
        && event.text.includes('자동 압축에 실패') && event.text.includes('응답 시간 초과'));
    }, 'auto compact timeout reason');
    driver.emit({ type: 'context.compacted', trigger: 'auto', preTokens: 75, postTokens: 20 });
    await waitFor(() => {
      const notices = batches.flatMap((batch) => batch.events).filter((event) => event.type === 'session.notice');
      return notices.some((event) => event.type === 'session.notice' && event.text === '─── 문맥 압축 완료 (75 → 20) ───');
    }, 'cli compact divider');
    driver.compactImpl = async () => ({ ok: true });
    driver.emit({
      type: 'turn.completed', turnId: 'turn-auto-2', stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null, thinkingTokens: null, contextUsed: 80, contextSize: 100 },
    });
    await waitFor(() => driver.compactCalls === 2, 'retry after compacted reset');
  });

  it('DeepSeek은 65%에서 선제 자동 압축하고 Claude는 75% 임계치를 유지한다', async () => {
    const { service, drivers } = await setupChat();
    await service.open({ ...KEY, roleKey: 'role-ds', cli: 'deepseek', role: 'Body', selection: null, resumeMode: 'auto', start: true });
    const deepseek = drivers[0]!;
    deepseek.emit({
      type: 'turn.completed', turnId: 'ds-65', stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null, thinkingTokens: null, contextUsed: 65, contextSize: 100 },
    });
    await waitFor(() => deepseek.compactCalls === 1, 'deepseek 65% auto compact');

    await service.open({ ...KEY, roleKey: 'role-claude', cli: 'claude', role: 'Body', selection: null, resumeMode: 'auto', start: true });
    const claude = drivers[1]!;
    claude.emit({
      type: 'turn.completed', turnId: 'cl-65', stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null, thinkingTokens: null, contextUsed: 65, contextSize: 100 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(claude.compactCalls).toBe(0);
    claude.emit({
      type: 'turn.completed', turnId: 'cl-75', stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: null, thinkingTokens: null, contextUsed: 75, contextSize: 100 },
    });
    await waitFor(() => claude.compactCalls === 1, 'claude 75% auto compact');
  });
});

const CODEX_THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function replyJsonRpc(child: FakeChild, jsonrpc: boolean): void {
  const seen = new Set<string>();
  const orig = child.stdin.write.bind(child.stdin);
  child.stdin.write = (chunk, callback) => {
    const ok = orig(chunk, callback);
    queueMicrotask(() => {
      for (const msg of child.sentMessages()) {
        if (msg.id === undefined) continue;
        const key = `${typeof msg.id}:${String(msg.id)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const method = typeof msg.method === 'string' ? msg.method : '';
        const envelope = (body: Record<string, unknown>) => (jsonrpc ? { jsonrpc: '2.0', ...body } : body);
        if (method === 'initialize') child.emitLine(envelope({ id: msg.id, result: { protocolVersion: 1, userAgent: 'test' } }));
        else if (method === 'windowsSandbox/readiness') child.emitLine(envelope({ id: msg.id, result: { status: 'ready' } }));
        else if (method === 'thread/start' || method === 'thread/resume') {
          child.emitLine(envelope({ id: msg.id, result: { thread: { id: CODEX_THREAD } } }));
        } else if (method === 'thread/compact/start') {
          child.emitLine(envelope({ id: msg.id, result: {} }));
          child.emitLine({ method: 'item/completed', params: { item: { type: 'contextCompaction', tokenCount: 11 } } });
        } else if (method === 'session/new' || method === 'session/load') {
          child.emitLine(envelope({ id: msg.id, result: { sessionId: 'provider-1', protocolVersion: 1 } }));
        } else if (method === 'session/prompt') {
          child.emitLine(envelope({ id: msg.id, result: { stopReason: 'end_turn' } }));
        } else if (method === 'session/set_config_option' || method === 'session/set_mode') {
          child.emitLine(envelope({ id: msg.id, result: {} }));
        } else {
          child.emitLine(envelope({ id: msg.id, result: {} }));
        }
      }
    });
    return ok;
  };
}

describe('Codex: commands.updated · full-access · compactContext', () => {
  it('session.bound 뒤에 compact 명령을 내고 thread/compact/start로 압축한다', async () => {
    const child = new FakeChild();
    replyJsonRpc(child, false);
    const driver = new CodexAppServerDriver({
      command: process.execPath,
      probeVersion: async () => 'codex-cli 0.172.0',
      platform: 'win32',
      spawn: createFakeSpawn(child).spawn,
      killTree: async () => undefined,
      timeouts: { handshakeMs: 2_000, controlMs: 2_000, closeGraceMs: 200, killWaitMs: 200 },
    });
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((event) => events.push(event));
    await driver.start({
      sessionId: 'sess-codex', role: 'Body', cwd: 'C:\\repo', selection: null, permissionMode: 'full-access', resume: null,
    });
    expect(ofType(events, 'commands.updated')[0]?.commands).toEqual([
      { name: 'compact', description: '현재 대화 문맥을 압축합니다 (Codex thread/compact/start)' },
    ]);
    const start = child.sentMessages().find((msg) => msg.method === 'thread/start');
    expect(start?.params).toMatchObject({ approvalPolicy: 'never', sandbox: 'danger-full-access' });
    await expect(driver.compactContext()).resolves.toEqual({ ok: true });
    expect(child.sentMessages().some((msg) => msg.method === 'thread/compact/start')).toBe(true);
    expect(ofType(events, 'context.compacted')).toMatchObject([{ trigger: 'manual', postTokens: 11 }]);
    expect(ofType(events, 'user.message')).toHaveLength(0);
    await driver.close('user-closed');
  });
});

describe('Copilot: available_commands_update · allow_all · compactContext', () => {
  it('명령을 정규화하고 full-access는 allow_all=on, compact는 /compact를 보낸다', async () => {
    const child = new FakeChild();
    replyJsonRpc(child, true);
    const driver = new CopilotAcpDriver({
      command: process.execPath,
      probeVersion: async () => 'GitHub Copilot CLI 1.0.128',
      platform: 'win32',
      spawn: createFakeSpawn(child).spawn,
      killTree: async () => undefined,
      timeouts: { handshakeMs: 2_000, requestMs: 2_000, loadMs: 2_000, closeGraceMs: 200, killWaitMs: 200 },
    });
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((event) => events.push(event));
    await driver.start({
      sessionId: 'sess-copilot', role: 'Body', cwd: 'C:\\repo', selection: null, permissionMode: 'ask', resume: null,
    });
    child.emitLine({
      jsonrpc: '2.0', method: 'session/update',
      params: {
        sessionId: 'provider-1',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: '/compact', description: '압축' }, { name: '', description: '빈' }],
        },
      },
    });
    expect(ofType(events, 'commands.updated')[0]?.commands).toEqual([{ name: 'compact', description: '압축' }]);
    const accepted = driver.sendTurn([{ type: 'text', text: '안녕' }], 'user');
    await waitFor(() => child.sentMessages().some((msg) => msg.method === 'session/prompt'), 'first prompt');
    await expect(accepted).resolves.toMatchObject({ accepted: true });
    await waitFor(() => ofType(events, 'turn.completed').length === 1, 'first turn done');
    await expect(driver.setPermissionMode('full-access')).resolves.toBe(true);
    await waitFor(() => child.sentMessages().some((msg) => {
      const params = msg.params as Record<string, unknown> | undefined;
      return msg.method === 'session/set_config_option' && params?.['configId'] === 'allow_all' && params?.['value'] === 'on';
    }), 'allow_all on');
    const compacting = driver.compactContext('keep');
    await waitFor(() => {
      const prompts = child.sentMessages().filter((msg) => msg.method === 'session/prompt');
      const last = prompts[prompts.length - 1]?.params as { prompt?: { text?: string }[] } | undefined;
      return last?.prompt?.[0]?.text === '/compact keep';
    }, 'compact prompt');
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(events, 'context.compacted')).toHaveLength(1);
    await driver.close('user-closed');
  });
});

describe('Grok: available_commands_update · full-access · compactContext', () => {
  it('명령을 정규화하고 /compact를 보낸 뒤 context.compacted만 낸다', async () => {
    const child = new FakeChild();
    replyJsonRpc(child, true);
    const profileDir = await mkdtemp(path.join(tmpdir(), 'aistro-grok-compact-'));
    const driver = new GrokAcpDriver({
      command: process.execPath,
      probeVersion: async () => 'grok 0.5.0',
      profileDir,
      platform: 'win32',
      spawn: createFakeSpawn(child).spawn,
      killTree: async () => undefined,
      timeouts: { handshakeMs: 2_000, requestMs: 2_000, loadMs: 2_000, closeGraceMs: 200, killWaitMs: 200 },
      startBridge: async () => ({
        url: 'http://127.0.0.1:9/pretooluse',
        port: 9,
        env: { AISTRO_GROK_BRIDGE_URL: 'http://127.0.0.1:9/pretooluse', AISTRO_GROK_BRIDGE_TOKEN: 'tok' },
        closed: false,
        close: async () => undefined,
      }),
      ensureProfile: async (dir) => ({
        profileDir: dir,
        settingsPath: path.join(dir, 'settings.json'),
        hookScriptPath: path.join(dir, 'hook.cjs'),
        hookCommand: 'node hook.cjs',
      }),
    });
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((event) => events.push(event));
    await driver.start({
      sessionId: 'sess-grok', role: 'Body', cwd: 'C:\\repo', selection: null, permissionMode: 'full-access', resume: null,
    });
    await expect(driver.setPermissionMode('full-access')).resolves.toBe(true);
    child.emitLine({
      jsonrpc: '2.0', method: 'session/update',
      params: {
        sessionId: 'provider-1',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'compact', description: '압축' }],
        },
      },
    });
    expect(ofType(events, 'commands.updated')[0]?.commands).toEqual([{ name: 'compact', description: '압축' }]);
    const accepted = driver.sendTurn([{ type: 'text', text: '안녕' }], 'user');
    await waitFor(() => child.sentMessages().some((msg) => msg.method === 'session/prompt'), 'first grok prompt');
    await expect(accepted).resolves.toMatchObject({ accepted: true });
    await waitFor(() => ofType(events, 'turn.completed').length === 1, 'grok first turn');
    const beforeUser = ofType(events, 'user.message').length;
    const compacting = driver.compactContext();
    await waitFor(() => {
      const prompts = child.sentMessages().filter((msg) => msg.method === 'session/prompt');
      const last = prompts[prompts.length - 1]?.params as { prompt?: { text?: string }[] } | undefined;
      return last?.prompt?.[0]?.text === '/compact';
    }, 'grok compact prompt');
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(events, 'user.message')).toHaveLength(beforeUser);
    expect(ofType(events, 'context.compacted')).toHaveLength(1);
    await driver.close('user-closed');
    await rm(profileDir, { recursive: true, force: true });
  });
});

describe('driver-factory: Computer Use 5-AI', () => {
  it('Codex는 앱 창 한정 MCP를 주입하고 네이티브 Computer Use를 차단한다', () => {
    const factory = createProtocolDriverFactory({
      adapters: new Map([
        ['codex', { executableName: 'codex.cmd', probeVersion: async () => ({ version: 'codex-cli 0.172.0', exitCode: 0 }) }],
        ['claude', { executableName: 'claude.exe', probeVersion: async () => ({ version: '2.1.332', exitCode: 0 }) }],
        ['agy', { executableName: 'agy.cmd', probeVersion: async () => ({ version: '1.5.30', exitCode: 0 }) }],
        ['copilot', { executableName: 'copilot.cmd', probeVersion: async () => ({ version: '1.0.128', exitCode: 0 }) }],
      ]),
      resolveExecutable: (name) => `C:\\cli\\${name}`,
      env: {},
      homeDir: 'C:\\home',
      platform: 'win32',
      resolveComputerUse: (cli) => cli === 'codex',
      computerUseMcpServer: () => ({ name: 'ai_stro_desktop', command: 'C:\\node.exe', args: ['mcp.js'] }),
    });
    const spec = factory('codex').launchSpec({
      sessionId: 's1', role: 'Body', cwd: 'C:\\repo', selection: null, permissionMode: 'ask', resume: null,
    });
    expect(spec.args).toEqual([
      'app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false',
      '-c', 'mcp_servers."ai_stro_desktop".command="C:\\\\node.exe"',
      '-c', 'mcp_servers."ai_stro_desktop".args=["mcp.js"]',
    ]);
    const source = readFileSync(path.resolve(__dirname, '../../../src/main/chat/driver-factory.ts'), 'utf8');
    expect(source).toContain("cli: 'claude' | 'codex' | 'grok' | 'agy' | 'copilot'");
    expect(source).toContain('acpMergedMcpServers');
    expect(source).toMatch(/computerUse:\s*\{\s*enabled:\s*false,\s*\.\.\.\(deepseekPrepareMcpConfig/);
    const chatSrc = readFileSync(path.resolve(__dirname, '../../../src/main/chat/chat-service.ts'), 'utf8');
    expect(chatSrc).toContain('resolveEffectivePermissionMode');
    expect(chatSrc).toContain('estopActive');
    expect(chatSrc).toContain('computerUseGuard?.onTurnFinished');
    expect(chatSrc).toContain('computerUseGuard?.releaseForSession');
    expect(chatSrc).toContain("if (effective === 'full-access') return 'full-access'");
  });
});

