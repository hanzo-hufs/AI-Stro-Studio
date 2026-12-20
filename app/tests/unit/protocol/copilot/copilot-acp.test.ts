import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedChatEvent, TurnUsage } from '../../../../contracts/protocol-engine';
import type { SpawnLike } from '../../../../src/main/protocol/core/process-runner';
import { ProtocolDriverError } from '../../../../src/main/protocol/core/errors';
import { COPILOT_SUPPORTED_VERSIONS, CopilotAcpDriver, diffUsageFromBaseline } from '../../../../src/main/protocol/drivers/copilot-acp';
import { createDispatchRunner } from '../../../../src/main/ipc/dispatch-confirm';

interface JsonMsg {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

class FakeAcpChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 42424;
  readonly received: JsonMsg[] = [];
  private buffer = '';

  constructor(private readonly onMessage: (msg: JsonMsg, send: (payload: JsonMsg) => void) => void) {
    super();
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line !== '') {
          const parsed = JSON.parse(line) as JsonMsg;
          this.received.push(parsed);
          this.onMessage(parsed, (payload) => {
            this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
          });
        }
        idx = this.buffer.indexOf('\n');
      }
    });
    this.stdin.on('end', () => {
      this.emit('exit', 0, null);
    });
  }

  kill(): boolean {
    this.emit('exit', 0, null);
    return true;
  }
}

const activeDrivers: CopilotAcpDriver[] = [];

function createTestDriver(
  handler: (msg: JsonMsg, send: (payload: JsonMsg) => void) => void,
  version = 'GitHub Copilot CLI 1.0.125',
) {
  let child: FakeAcpChild | null = null;
  const spawn: SpawnLike = (() => {
    child = new FakeAcpChild(handler);
    return child;
  }) as unknown as SpawnLike;

  const driver = new CopilotAcpDriver({
    command: 'C:\\npm\\copilot.cmd',
    probeVersion: async () => version,
    platform: 'win32',
    comSpec: 'C:\\Windows\\System32\\cmd.exe',
    spawn,
    killTree: async () => undefined,
    timeouts: { handshakeMs: 2_000, requestMs: 2_000, loadMs: 2_000, closeGraceMs: 200, killWaitMs: 200 },
  });
  activeDrivers.push(driver);
  return { driver, getChild: () => child };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const drv of activeDrivers.splice(0)) {
    await drv.close('user-closed').catch(() => undefined);
  }
});

async function pendingPrompt(cancelReply = true, startTurn = true) {
  let stream!: (msg: JsonMsg) => void;
  let promptId: JsonMsg['id'];
  const t = createTestDriver((msg, send) => {
    if (msg.method === 'session/prompt') { promptId = msg.id; stream = send; }
    else if (msg.method === 'session/cancel' && cancelReply) send({ id: promptId, result: { stopReason: 'cancelled' } });
    else if (msg.method !== undefined && msg.id !== undefined) send({ id: msg.id, result: { protocolVersion: 1, sessionId: 'provider-1' } });
  });
  const events: NormalizedChatEvent[] = [];
  t.driver.onEvent(event => events.push(event));
  await t.driver.start({ sessionId: 'session', role: 'Body', cwd: 'C:\\repo', selection: null, permissionMode: 'ask', resume: null });
  const accepted = vi.fn();
  if (startTurn) void t.driver.sendTurn([{ type: 'text', text: '합성 테스트' }], 'chain').then(accepted);
  await vi.advanceTimersByTimeAsync(0);
  const permission = (id: number) => stream({ id, method: 'session/request_permission', params: { sessionId: 'provider-1', toolCall: { kind: 'read' }, options: [] } });
  return { ...t, events, accepted, permission,
    activity: () => stream({ method: 'session/update', params: { sessionId: 'provider-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '진행 중' } } } }),
    complete: () => stream({ id: promptId, result: { stopReason: 'end_turn' } }),
  };
}

describe('TASK-068 Copilot 착수와 취소', () => {
  it('실제 배정기가 가짜 ACP의 긴 턴을 checking 없이 착수로 기록한다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aistro-copilot-dispatch-'));
    try {
      const tasks = path.join(root, '_ai_hub', 'copilot', 'tasks');
      await mkdir(tasks, { recursive: true });
      await writeFile(path.join(tasks, 'TASK-068.md'), '# 합성 지시서');
      vi.useFakeTimers();
      const t = await pendingPrompt(true, false);
      const runner = createDispatchRunner({
        getProject: async () => ({ id: 'p1', name: 'Fixture', initials: 'FIX', kitVersion: '1.0.0', orgPreset: 'B', plans: { claude: 'max', codex: 'plus', gemini: 'pro' }, hasHub: true, hasGit: false, lastOpenedAt: '', dirPath: root, roles: [{ rank: 'Body', dept: '합성', cli: 'copilot', model: 'gpt-5-mini', effort: 'low' }] }),
        isHighCost: () => false,
        open: async () => ({ sessionId: 'session', resumed: false, state: 'IDLE_PROMPT', items: [], hasMore: false, error: null }),
        setModel: async () => true,
        sendInternal: (_id, parts, origin) => t.driver.sendTurn(parts, origin),
      });
      const request = { projectId: 'p1', roleKey: 'role-0', taskId: 'TASK-068', selection: { model: 'gpt-5-mini', effort: 'low' } };
      await expect(runner.run(request, 'copilot')).resolves.toMatchObject({ outcome: 'ok', response: { ok: true } });
      await vi.advanceTimersByTimeAsync(30_001);
      expect(runner.rolePending('p1', 'role-0')).toBe(false);
      expect(runner.taskError(request)).toBe('이미 착수된 지시서입니다.');
      for (let elapsed = 0; elapsed < 40; elapsed += 5) {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        t.activity();
      }
      expect(t.events.filter(event => event.type === 'turn.error' || event.type === 'turn.completed')).toHaveLength(0);
      t.complete();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.events.filter(event => event.type === 'turn.completed')).toHaveLength(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('착수는 즉시 반환하고 활동이 있는 40분 턴은 계속 진행한다', async () => {
    vi.useFakeTimers();
    const t = await pendingPrompt();
    expect(t.accepted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accepted: true }));
    for (let elapsed = 0; elapsed < 40; elapsed += 5) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      t.activity();
    }
    expect(t.events.filter(event => event.type === 'turn.error')).toEqual([]);
    expect(t.accepted).toHaveBeenCalledWith(expect.objectContaining({ accepted: true }));
    t.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.events.filter(event => event.type === 'turn.completed')).toHaveLength(1);
  });

  it('무활동 포기 시 한 번 취소하고 대기 중·이후 승인 RPC에 모두 응답한다', async () => {
    vi.useFakeTimers();
    const t = await pendingPrompt();
    const orphanAudit = vi.fn();
    t.driver.setOrphanApprovalAudit(orphanAudit);
    t.permission(700);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    t.permission(701);
    const messages = t.getChild()!.received;
    expect(messages.filter(message => message.method === 'session/cancel')).toHaveLength(1);
    for (const id of [700, 701]) expect(messages.filter(message => message.id === id)).toEqual([
      expect.objectContaining({ result: { outcome: { outcome: 'cancelled' } } }),
    ]);
    expect(t.events.filter(event => event.type === 'approval.requested')).toHaveLength(1);
    expect(t.events.filter(event => event.type === 'approval.resolved')).toMatchObject([{ outcome: 'expired' }]);
    expect(t.events.filter(event => event.type === 'turn.error')).toHaveLength(1);
    expect(orphanAudit).toHaveBeenCalledExactlyOnceWith('session', 'no-turn');
  });

  it('승인 대기 중 수동 중단이 겹쳐도 취소 알림은 한 번만 보낸다', async () => {
    vi.useFakeTimers();
    const t = await pendingPrompt();
    t.permission(702);
    await Promise.all([t.driver.interrupt(), t.driver.interrupt()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.getChild()!.received.filter(message => message.method === 'session/cancel')).toHaveLength(1);
    expect(t.events.filter(event => event.type === 'turn.completed')).toMatchObject([{ stopReason: 'interrupted' }]);
  });

  it('계속 활동해도 90분에서 중단하며 종료 응답이 없으면 연결을 폐기한다', async () => {
    vi.useFakeTimers();
    const t = await pendingPrompt(false);
    for (let elapsed = 5; elapsed < 90; elapsed += 5) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      t.activity();
    }
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(t.getChild()!.received.filter(message => message.method === 'session/cancel')).toHaveLength(1);
    expect(t.events.filter(event => event.type === 'turn.error')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(t.driver.sendTurn([{ type: 'text', text: '다음' }], 'chain')).resolves.toEqual({ accepted: false, reason: 'exited' });
    // 가짜 자식은 stdin이 닫힐 때 exit만 보낸다. stdout 소진 신호에 해당하는 close를 따로 재현한다.
    t.getChild()!.emit('close', 0, null);
    expect(t.events.filter(event => event.type === 'turn.error')).toMatchObject([{ message: expect.stringContaining('90분') }]);
    expect(t.events.filter(event => event.type === 'session.exited')).toHaveLength(1);
  });
});

describe('CopilotAcpDriver (C-07 + GitHub Copilot CLI ACP)', () => {
  it('launchSpec은 --acp --stdio를 포함하고 버전 범위 밖 CLI는 G-17로 거부한다', async () => {
    const { driver } = createTestDriver(() => undefined, '0.5.0');
    const spec = driver.launchSpec({
      sessionId: 's-1',
      role: 'Body',
      cwd: 'C:\\work\\proj',
      selection: null,
      permissionMode: 'ask',
      resume: null,
    });
    expect(spec.engine).toBe('copilot-acp');
    expect(spec.args).toContain('--acp');
    expect(spec.args).toContain('--stdio');
    expect(driver.supportedVersions).toBe(COPILOT_SUPPORTED_VERSIONS);

    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));
    await expect(
      driver.start({
        sessionId: 's-1',
        role: 'Body',
        cwd: 'C:\\work\\proj',
        selection: null,
        permissionMode: 'ask',
        resume: null,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_UNSUPPORTED', gateRule: 'G-17' });
    expect(events.some((e) => e.type === 'turn.error' && e.gateRule === 'G-17')).toBe(true);
  });

  it('초기 핸드셰이크 → 첫 턴 지연 session/new → 생각/텍스트/도구/승인(G-03) → 완료 흐름을 정규화한다', async () => {
    let promptReqId: number | string | null = null;
    const { driver, getChild } = createTestDriver((msg, send) => {
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.method === 'session/new') {
        send({ id: msg.id, result: { sessionId: 'cp-sess-001', models: { currentModelId: 'gpt-5-mini' } } });
      } else if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {
        send({ id: msg.id, result: {} });
      } else if (msg.method === 'session/prompt') {
        promptReqId = msg.id ?? null;
        send({
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '생각 중' } } },
        });
        send({
          method: 'session/update',
          params: { update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: '파일 읽기', kind: 'read', rawInput: { path: 'a.ts' } } },
        });
        send({
          id: 901,
          method: 'session/request_permission',
          params: {
            toolCall: { toolCallId: 'tc-1', title: '파일 수정 승인', kind: 'edit', rawInput: { path: 'a.ts' } },
            options: [
              { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
              { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' },
            ],
          },
        });
      } else if (msg.id === 901 && msg.result !== undefined) {
        send({
          method: 'session/update',
          params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] } },
        });
        send({
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '완료했습니다.' } } },
        });
        if (promptReqId !== null) {
          send({ id: promptReqId, result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 30 } } });
        }
      }
    });

    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    const started = await driver.start({
      sessionId: 's-2',
      role: 'Body',
      cwd: 'C:\\work\\proj',
      selection: { model: 'auto', effort: null },
      permissionMode: 'ask',
      resume: null,
    });
    expect(started.providerSessionId).toBeNull();

    const turnPromise = driver.sendTurn([{ type: 'text', text: '안녕 코파일럿' }], 'user');
    await new Promise((r) => setTimeout(r, 40));

    // G-03: 사용자 클릭 전에는 승인 응답 0건
    const child = getChild()!;
    expect(child.received.some((m) => m.id === 901)).toBe(false);
    const approvalReq = events.find((e) => e.type === 'approval.requested');
    expect(approvalReq).toBeDefined();

    if (approvalReq && approvalReq.type === 'approval.requested') {
      const ok = await driver.decideApproval(approvalReq.approvalId, 'allow-once', 'user-click');
      expect(ok).toBe(true);
    }

    const turnResult = await turnPromise;
    expect(turnResult.accepted).toBe(true);
    await new Promise((r) => setTimeout(r, 30));

    expect(events.some((e) => e.type === 'thinking.delta' && e.delta === '생각 중')).toBe(true);
    expect(events.some((e) => e.type === 'tool.started' && e.toolCallId === 'tc-1')).toBe(true);
    expect(events.some((e) => e.type === 'tool.completed' && e.toolCallId === 'tc-1' && e.status === 'completed')).toBe(true);
    expect(events.some((e) => e.type === 'text.delta' && e.delta === '완료했습니다.')).toBe(true);
    expect(events.some((e) => e.type === 'turn.completed' && e.stopReason === 'end_turn' && e.usage?.inputTokens === 120)).toBe(true);
  });

  it('G-19 초고비용 모델 승격(opus/fable/astra)은 user-click 승인 없이 차단하고, session/load 재생 기록을 loadHistory로 반환한다', async () => {
    const resumeUuid = '11111111-2222-4333-8444-555555555555';
    const { driver } = createTestDriver((msg, send) => {
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.method === 'session/load') {
        send({
          method: 'session/update',
          params: { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '이전 질문' } } },
        });
        send({
          method: 'session/update',
          params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '이전 답변' } } },
        });
        send({ id: msg.id, result: { sessionId: resumeUuid } });
      } else if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {
        send({ id: msg.id, result: {} });
      }
    });

    const started = await driver.start({
      sessionId: 's-3',
      role: 'Body',
      cwd: 'C:\\work\\proj',
      selection: { model: 'auto', effort: null },
      permissionMode: 'plan',
      resume: resumeUuid,
    });
    expect(started.resumed).toBe(true);
    expect(started.providerSessionId).toBe(resumeUuid);

    const history = await driver.loadHistory();
    expect(history.some((e) => e.type === 'user.message' && e.text === '이전 질문')).toBe(true);
    expect(history.some((e) => e.type === 'text.delta' && e.delta === '이전 답변')).toBe(true);

    await expect(driver.setModel({ model: 'claude-opus-4.6', effort: null }, 'not-high-cost')).rejects.toThrow(ProtocolDriverError);
    await expect(driver.setModel({ model: 'claude-opus-4.6', effort: null }, 'user-click')).resolves.toBe(true);
    await expect(driver.setPermissionMode('accept-edits')).resolves.toBe(true);
  });
});

const usageSnap = (input: number, output = 0, cached: number | null = null): TurnUsage => ({
  inputTokens: input, outputTokens: output, cachedInputTokens: cached, thinkingTokens: null, contextUsed: input, contextSize: 128_000,
});

describe('TASK-177 Copilot 턴 usage 차분', () => {
  it('순수 헬퍼: 단조 증가는 델타, 감소는 현재 스냅샷, 기준 없음은 현재 값', () => {
    expect(diffUsageFromBaseline(usageSnap(1_200_000, 25, 150), usageSnap(1_000_000, 10, 100))).toMatchObject({
      inputTokens: 200_000, outputTokens: 15, cachedInputTokens: 50, contextUsed: 1_200_000,
    });
    expect(diffUsageFromBaseline(usageSnap(50_000, 3, 10), usageSnap(1_000_000, 10, 100))).toMatchObject({
      inputTokens: 50_000, outputTokens: 3, cachedInputTokens: 10,
    });
    expect(diffUsageFromBaseline(usageSnap(120, 30), null)).toMatchObject({ inputTokens: 120, outputTokens: 30 });
  });

  it('세션 누적 1_000_000 → 1_200_000이면 두 번째 턴은 200_000만, 감소하면 현재 값을 그대로 둔다', async () => {
    let promptCount = 0;
    const { driver } = createTestDriver((msg, send) => {
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1 } });
      else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'sess-usage' } });
      else if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') send({ id: msg.id, result: {} });
      else if (msg.method === 'session/prompt') {
        promptCount += 1;
        const usage = promptCount === 1 ? { inputTokens: 1_000_000, outputTokens: 10 }
          : promptCount === 2 ? { inputTokens: 1_200_000, outputTokens: 25 }
            : { inputTokens: 50_000, outputTokens: 3 };
        send({ id: msg.id, result: { stopReason: 'end_turn', usage } });
      }
    });
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));
    await driver.start({ sessionId: 's-usage', role: 'Body', cwd: 'C:\\work\\proj', selection: null, permissionMode: 'ask', resume: null });

    const waitCompleted = async (index: number) => {
      for (let i = 0; i < 80; i += 1) {
        const hits = events.filter((e): e is Extract<NormalizedChatEvent, { type: 'turn.completed' }> => e.type === 'turn.completed');
        if (hits[index]) return hits[index];
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`turn.completed #${index} timeout`);
    };

    expect((await driver.sendTurn([{ type: 'text', text: 'one' }], 'user')).accepted).toBe(true);
    expect((await waitCompleted(0)).usage).toMatchObject({ inputTokens: 1_000_000, outputTokens: 10 });
    expect((await driver.sendTurn([{ type: 'text', text: 'two' }], 'user')).accepted).toBe(true);
    expect((await waitCompleted(1)).usage).toMatchObject({ inputTokens: 200_000, outputTokens: 15 });
    expect((await driver.sendTurn([{ type: 'text', text: 'reset' }], 'user')).accepted).toBe(true);
    expect((await waitCompleted(2)).usage).toMatchObject({ inputTokens: 50_000, outputTokens: 3 });
  });
});
