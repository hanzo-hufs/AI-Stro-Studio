/**
 * TASK-042-R1 REQ-4 (DEC-60): 기본 권한 proactive를 드라이버가 공급자 모드로 실제 적용하는지(시작 직후 session.bound.permissionMode).
 * - Claude: set_permission_mode → default (DEC-64 H1: 공급자 편집 자동 허용을 켜지 않음)
 * - agy: session/set_mode → default (DEC-64 H1)
 * - Copilot: 에이전트 모드 + allow_all=off(요청은 앱 정책이 판정)
 * Codex 드라이버는 실제 프로세스(금지 경로의 mock)가 필요해 여기서 다루지 않는다(보고서 §6).
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedChatEvent } from '../../../contracts/protocol-engine';
import type { SpawnLike } from '../../../src/main/protocol/core/process-runner';
import { CopilotAcpDriver } from '../../../src/main/protocol/drivers/copilot-acp';
import { createAgyHarness, params, requests, sendTurn as sendAgyTurn, startAgy, startRequest as agyStartRequest } from '../protocol/agy/harness';
import { controlRequests, createHarness, ofType, startDriver, startRequest } from '../protocol/claude/harness';

describe('DEC-60 proactive 공급자 모드 적용', () => {
  it('Claude: proactive로 시작해도 공급자 편집 자동 허용(acceptEdits)은 켜지 않고 default — 모든 요청이 앱 정책을 거친다(DEC-64 H1)', async () => {
    const h = createHarness();
    await startDriver(h, startRequest({ permissionMode: 'proactive' }));
    const modes = controlRequests(h.child, 'set_permission_mode').map((r) => (r.request as { mode?: string }).mode);
    expect(modes).not.toContain('acceptEdits');
    expect(modes.every((mode) => mode === 'default')).toBe(true);
    expect(ofType(h.events, 'session.bound')[0]?.permissionMode).toBe('proactive');
    await h.driver.close('user-closed').catch(() => undefined);
  });

  it('agy: proactive로 시작하면 session.bound는 proactive, 공급자 모드는 accept-edits가 아닌 default(DEC-64 H1)', async () => {
    const h = createAgyHarness();
    await startAgy(h, agyStartRequest({ permissionMode: 'proactive' }));
    expect(ofType(h.events, 'session.bound')[0]?.permissionMode).toBe('proactive');
    await sendAgyTurn(h);
    const modeIds = requests(h.child, 'session/set_mode').map((request) => (params(request) as { modeId?: string }).modeId);
    expect(modeIds).not.toContain('accept-edits');
    expect(modeIds.every((modeId) => modeId === 'default')).toBe(true);
    await h.driver.close('user-closed').catch(() => undefined);
  });
});

interface JsonMsg { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown }

class FakeAcpChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 4242;
  readonly received: JsonMsg[] = [];
  private buffer = '';
  constructor(onMessage: (msg: JsonMsg, send: (payload: JsonMsg) => void) => void) {
    super();
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line !== '') {
          const msg = JSON.parse(line) as JsonMsg;
          this.received.push(msg);
          onMessage(msg, (payload) => this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`));
        }
        idx = this.buffer.indexOf('\n');
      }
    });
    this.stdin.on('end', () => this.emit('exit', 0, null));
  }
  kill(): boolean {
    this.emit('exit', 0, null);
    return true;
  }
}

const drivers: CopilotAcpDriver[] = [];
afterEach(async () => {
  for (const d of drivers.splice(0)) await d.close('user-closed').catch(() => undefined);
});

describe('DEC-60 Copilot', () => {
  it('Copilot: proactive로 시작하면 session.bound는 proactive, 세션 설정은 에이전트 모드 + allow_all=off', async () => {
    let child: FakeAcpChild | null = null;
    const spawn = (() => {
      child = new FakeAcpChild((msg, send) => {
        if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        else if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 'cp-sess-1', models: { currentModelId: 'gpt-5-mini' } } });
        else if (msg.method === 'session/set_config_option' || msg.method === 'session/set_mode') send({ id: msg.id, result: {} });
        else if (msg.method === 'session/prompt') send({ id: msg.id, result: { stopReason: 'end_turn' } });
      });
      return child;
    }) as unknown as SpawnLike;
    const driver = new CopilotAcpDriver({
      command: 'C:\\npm\\copilot.cmd', probeVersion: async () => 'GitHub Copilot CLI 1.0.125', platform: 'win32',
      comSpec: 'C:\\Windows\\System32\\cmd.exe', spawn, killTree: async () => undefined,
      timeouts: { handshakeMs: 2_000, requestMs: 2_000, loadMs: 2_000, closeGraceMs: 200, killWaitMs: 200 },
    });
    drivers.push(driver);
    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));
    await driver.start({ sessionId: 's-cp', role: 'Body', cwd: 'C:\\work\\proj', selection: null, permissionMode: 'proactive', resume: null });
    expect(events.find((e) => e.type === 'session.bound')).toMatchObject({ permissionMode: 'proactive' });
    expect((await driver.sendTurn([{ type: 'text', text: '시작' }], 'user')).accepted).toBe(true);
    const received = (child as FakeAcpChild | null)?.received ?? [];
    await new Promise((resolve) => setTimeout(resolve, 50));
    const options = received.filter((m) => m.method === 'session/set_config_option').map((m) => [m.params?.['configId'], m.params?.['value']]);
    expect(options).toContainEqual(['mode', 'https://agentclientprotocol.com/protocol/session-modes#agent']);
    expect(options).toContainEqual(['allow_all', 'off']);
  });
});
