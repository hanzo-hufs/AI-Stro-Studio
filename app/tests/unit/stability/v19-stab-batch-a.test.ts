import { EventEmitter } from 'node:events';
import http from 'node:http';
import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { AiStroCliAdapter } from '../../../src/main/adapters/types';
import { createDesktopMcpServer, runDesktopMcpStdio } from '../../../src/main/computer-use/mcp-server';
import { startAnthropicOpenAiBridge } from '../../../src/main/deepseek/anthropic-openai-bridge';
import { ProcessRunner, type ChildLike, type SpawnLike } from '../../../src/main/protocol/core/process-runner';
import { createAgyAcpDriver } from '../../../src/main/protocol/drivers/agy-acp';
import { CodexAppServerDriver } from '../../../src/main/protocol/drivers/codex-app-server';
import { CopilotAcpDriver } from '../../../src/main/protocol/drivers/copilot-acp';
import { GrokAcpDriver } from '../../../src/main/protocol/drivers/grok-acp';
import { probeGrokQuota } from '../../../src/main/protocol/quota-probe';
import { PtySessionManager } from '../../../src/main/pty/session-manager';
import type { PtyProcessLike, PtySpawn } from '../../../src/main/pty/types';
import type { NormalizedChatEvent } from '../../../contracts/protocol-engine';

class FakeChild extends EventEmitter implements ChildLike {
  readonly pid: number;
  readonly written: string[] = [];
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly stdin: {
    write(chunk: string, cb?: (err?: Error | null) => void): boolean;
    end(): void;
    on(event: 'error', listener: (err: Error) => void): unknown;
    destroyed: boolean;
  };
  killed = false;
  private readonly onWrite?: (line: string) => void;

  constructor(pid: number, onWrite?: (line: string) => void) {
    super();
    this.pid = pid;
    this.onWrite = onWrite;
    const stdinEmitter = new EventEmitter();
    this.stdin = {
      destroyed: false,
      write: (chunk: string, cb?: (err?: Error | null) => void) => {
        this.written.push(chunk);
        cb?.(null);
        for (const line of chunk.split('\n')) {
          if (line.trim() !== '') this.onWrite?.(line);
        }
        return true;
      },
      end: () => {
        this.stdin.destroyed = true;
      },
      on: (event, listener) => stdinEmitter.on(event, listener),
    };
  }

  pushStdout(obj: unknown): void {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(obj)}\n`, 'utf8'));
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

describe('v1.9 안정화 배치 A (TASK-391)', () => {
  it('CRASH-A01: agy session/prompt 응답 중단 시 유휴 타임아웃으로 BUSY를 탈출한다', async () => {
    let promptCount = 0;
    const child = new FakeChild(4101, (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string };
      if (msg.method === 'initialize') {
        child.pushStdout({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      } else if (msg.method === 'session/new') {
        child.pushStdout({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId: '11111111-1111-4111-8111-111111111111', modes: { currentModeId: 'default' } },
        });
      } else if (msg.method === 'session/set_mode') {
        child.pushStdout({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'session/prompt') {
        promptCount += 1;
        // 첫 번째 턴은 의도적으로 무응답(hang) 유지, 두 번째 턴은 정상 완료
        if (promptCount === 2) {
          child.pushStdout({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
        }
      }
    });

    const driver = createAgyAcpDriver({
      command: 'agy',
      probeVersion: async () => '1.5.30',
      platform: 'linux',
      spawn: (() => child) as SpawnLike,
      isNetworkOnline: () => true,
      timeouts: { promptIdleMs: 40, cancelGraceMs: 40, closeGraceMs: 30, killWaitMs: 30 },
    });

    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    await driver.start({
      role: 'Body',
      sessionId: 'agy-a01',
      cwd: '/work',
      permissionMode: 'ask',
      selection: null,
      resume: null,
    });

    const first = await driver.sendTurn([{ type: 'text', text: 'hang test' }], 'user');
    expect(first.accepted).toBe(true);

    // 유휴 + 취소 유예가 지날 때까지 대기
    await new Promise((r) => setTimeout(r, 150));

    // session/cancel 전송 및 turn.error 발행 확인
    expect(child.written.some((w) => w.includes('session/cancel'))).toBe(true);
    expect(events.some((e) => e.type === 'turn.error' && first.accepted && e.turnId === first.turnId)).toBe(true);

    // 영구 BUSY 탈출 → 두 번째 턴 정상 수락
    const second = await driver.sendTurn([{ type: 'text', text: 'next turn' }], 'user');
    expect(second.accepted).toBe(true);

    await driver.close('user-closed');
  });

  it('CRASH-A02 + A04: codex turn/completed 미수신 시 유휴 감시로 BUSY 탈출하고 시작 슬롯 중복을 차단한다', async () => {
    const pendingStart: { resolve?: () => void } = {};
    let turnSeq = 0;
    const child = new FakeChild(4102, (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string };
      if (msg.method === 'initialize') {
        child.pushStdout({ id: msg.id, result: { userAgent: 'codex-cli/0.172.0' } });
      } else if (msg.method === 'thread/start') {
        child.pushStdout({ id: msg.id, result: { thread: { id: '22222222-2222-4222-8222-222222222222' } } });
      } else if (msg.method === 'turn/start') {
        turnSeq += 1;
        const tid = `turn-${turnSeq}`;
        if (turnSeq === 1) {
          pendingStart.resolve = () => child.pushStdout({ id: msg.id, result: { turn: { id: tid } } });
        } else {
          child.pushStdout({ id: msg.id, result: { turn: { id: tid } } });
        }
      } else if (msg.method === 'turn/interrupt') {
        child.pushStdout({ id: msg.id, result: {} });
        // 의도적으로 turn/completed 미발송
      }
    });

    const driver = new CodexAppServerDriver({
      command: 'codex',
      probeVersion: async () => '0.172.0',
      platform: 'linux',
      spawn: (() => child) as SpawnLike,
      timeouts: { turnIdleMs: 40, interruptGraceMs: 40, closeGraceMs: 30, killWaitMs: 30 },
    });

    const events: NormalizedChatEvent[] = [];
    driver.onEvent((e) => events.push(e));

    await driver.start({
      role: 'Body',
      sessionId: 'codex-a02',
      cwd: '/work',
      permissionMode: 'ask',
      selection: null,
      resume: null,
    });

    const p1 = driver.sendTurn([{ type: 'text', text: 'first' }], 'user');
    // turn/start 응답 전 중복 전송은 즉시 busy 거절 (CRASH-A04)
    const dup = await driver.sendTurn([{ type: 'text', text: 'duplicate' }], 'user');
    expect(dup).toEqual({ accepted: false, reason: 'busy' });

    pendingStart.resolve?.();
    const res1 = await p1;
    expect(res1.accepted).toBe(true);

    // turn/completed 미수신 → 유휴 + 중단 유예 만료 후 정리
    await new Promise((r) => setTimeout(r, 150));
    expect(events.some((e) => e.type === 'turn.error' && e.turnId === 'turn-1')).toBe(true);

    // 영구 BUSY 탈출 → 새 턴 수락
    const res2 = await driver.sendTurn([{ type: 'text', text: 'second' }], 'user');
    expect(res2.accepted).toBe(true);

    await driver.close('user-closed');
  });

  it('CRASH-A03 + A06: PTY 지연 resize 임의 예외를 전파하지 않고 중복 kill 시 단일 종료 Promise를 공유한다', async () => {
    const warnings: { code: string; detail: string }[] = [];
    let killCalls = 0;
    let killTreeCalls = 0;

    const fakePty: PtyProcessLike = {
      pid: 9901,
      write: () => undefined,
      resize: () => {
        throw new Error('EPIPE: arbitrary native ConPTY failure');
      },
      pause: () => undefined,
      resume: () => undefined,
      kill: () => {
        killCalls += 1;
      },
      onData: () => ({ dispose: () => undefined }),
      onExit: () => ({ dispose: () => undefined }),
    };

    const adapter = {
      launch: () => ({
        command: 'mock-cli',
        args: [],
        cwd: '/work',
        env: {},
        pty: { name: 'xterm', cols: 80, rows: 24 },
      }),
      launchResumed: () => {
        throw new Error('unused');
      },
      detection: { idlePrompt: [], userTuiRequired: [], quotaOrAuth: [] },
      modelSwitch: {
        isHighCostUpgrade: () => false,
        modelArgs: () => [],
      },
    } as unknown as AiStroCliAdapter;

    const mgr = new PtySessionManager({
      spawn: (() => fakePty) as unknown as PtySpawn,
      killTree: async () => {
        killTreeCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
      },
      adapters: new Map([['claude', adapter]]),
      resizeDebounceMs: 15,
      killGraceMs: 25,
      events: {
        onWarning: (w) => warnings.push({ code: w.code, detail: w.detail }),
      },
    });

    const session = mgr.create({
      cli: 'claude',
      role: 'Body',
      cwd: '/work',
      selection: null,
      sessionRef: null,
    });

    // 지연 resize에서 임의 예외가 발생해도 이벤트 루프로 전파되지 않고 경고로만 기록
    mgr.resize(session.id, 100, 30);
    await new Promise((r) => setTimeout(r, 40));
    expect(warnings.some((w) => w.code === 'RESIZE_FAILED')).toBe(true);

    // kill과 disposeAll 동시 호출 시 kill / killTree 중복 실행 방지 (CRASH-A06)
    await Promise.all([mgr.kill(session.id), mgr.disposeAll()]);
    expect(killCalls).toBe(1);
    expect(killTreeCalls).toBe(1);
  });

  it('CRASH-A13: ProcessRunner killTree가 동기 예외를 던져도 최종 강제 종료 타이머가 동작한다', async () => {
    const child = new FakeChild(4113);
    const runner = new ProcessRunner({
      onStdout: () => undefined,
      command: 'mock',
      args: [],
      cwd: '/work',
      env: {},
      platform: 'linux',
      spawn: (() => child) as SpawnLike,
      killTree: () => {
        throw new Error('sync killTree failure');
      },
      closeGraceMs: 20,
      killWaitMs: 30,
    });

    runner.start();
    const exit = await runner.close();
    expect(exit.forced).toBe(true);
    expect(child.killed).toBe(true);
  });

  it('CRASH-A07: Grok start() 도중 close()가 호출되면 늦게 열린 브리지를 게시 전 즉시 회수한다', async () => {
    let bridgeClosed = false;
    let releaseBridge!: () => void;
    const bridgeReady = new Promise<void>((r) => { releaseBridge = r; });

    const driver = new GrokAcpDriver({
      command: 'grok',
      profileDir: '/tmp/grok-test',
      platform: 'linux',
      probeVersion: async () => '1.0.0',
      startBridge: async () => {
        await bridgeReady;
        return {
          url: 'http://127.0.0.1:1',
          token: 'tok',
          port: 1, env: { AISTRO_GROK_BRIDGE_TOKEN: 'tok', AISTRO_GROK_BRIDGE_URL: 'http://127.0.0.1:1' }, get closed() { return bridgeClosed; },
          close: async () => { bridgeClosed = true; },
        };
      },
      ensureProfile: async () => ({ profileDir: '/tmp/grok-test', settingsPath: '/tmp/grok-test/settings.json', hookScriptPath: '/tmp/grok-test/hook.js', hookCommand: 'node /tmp/grok-test/hook.js' }),
      spawn: (() => {
        throw new Error('spawn should not be called after close');
      }) as SpawnLike,
    });

    const startPromise = driver.start({
      role: 'Body',
      sessionId: 'grok-a07',
      cwd: '/work',
      permissionMode: 'ask',
      selection: null,
      resume: null,
    });

    // startBridge 대기 중 close() 호출
    await new Promise((r) => setTimeout(r, 15));
    await driver.close('user-closed');
    releaseBridge();

    await expect(startPromise).rejects.toThrow();
    expect(bridgeClosed).toBe(true);
  });

  it('CRASH-A08: Computer Use MCP stdout 스트림 오류 시 미처리 예외 없이 안전 종료한다', async () => {
    const input = new PassThrough();
    const output = new Writable({
      write(_chunk, _enc, cb) {
        const err = Object.assign(new Error('EPIPE'), { code: 'EPIPE' });
        queueMicrotask(() => {
          output.emit('error', err);
          cb(err);
        });
      },
    });

    const server = createDesktopMcpServer({
      backend: {
        screenshot: async () => 'iVBORw0KGgo=',
        listWindows: async () => [],
        click: async () => undefined,
        type: async () => undefined,
        key: async () => undefined,
        scroll: async () => undefined,
      },
      isEstopActive: () => false,
    });

    const runPromise = runDesktopMcpStdio(input, output, server);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);

    await expect(runPromise).resolves.toBeUndefined();
    expect(input.destroyed).toBe(true);
  });

  it('CRASH-A10: DeepSeek 브리지는 본문 업로드 중 멈춘 소켓을 기한 내 취소하고 정리한다', async () => {
    const bridge = await startAnthropicOpenAiBridge({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      timeoutMs: 60,
      maxTotalMs: 200,
    });

    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          `${bridge.baseUrl}/v1/messages/count_tokens`,
          {
            method: 'POST',
            headers: {
              'x-api-key': bridge.localSecret,
              'content-type': 'application/json',
              'transfer-encoding': 'chunked',
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          },
        );
        req.on('error', () => resolve(504));
        // 본문 일부만 보내고 끝내지 않음 (업로드 정지)
        req.write('{"model":"deepseek-chat"');
        setTimeout(() => reject(new Error('request did not time out')), 1000);
      });
      expect(status).toBe(504);
    } finally {
      await bridge.close();
    }
  });

  it('CRASH-A11: Copilot setModel 실패 시 기존 적용 모델 상태를 덮어쓰지 않는다', async () => {
    const child = new FakeChild(4111, (line) => {
      const msg = JSON.parse(line) as { id?: number; method?: string; params?: { configId?: string; value?: string } };
      if (msg.method === 'initialize') {
        child.pushStdout({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
      } else if (msg.method === 'session/new') {
        child.pushStdout({ jsonrpc: '2.0', id: msg.id, result: { sessionId: '33333333-3333-4333-8333-333333333333' } });
      } else if (msg.method === 'session/set_config_option') {
        if (msg.params?.configId === 'model' && msg.params?.value === 'bad-model') {
          child.pushStdout({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'invalid model' } });
        } else {
          child.pushStdout({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
      } else if (msg.method === 'session/prompt') {
        child.pushStdout({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }
    });

    const driver = new CopilotAcpDriver({
      command: 'copilot',
      platform: 'linux',
      probeVersion: async () => '1.0.0',
      spawn: (() => child) as SpawnLike,
      timeouts: { closeGraceMs: 30, killWaitMs: 30 },
    });

    const boundModels: (string | null)[] = [];
    driver.onEvent((e) => {
      if (e.type === 'session.bound') boundModels.push(e.model);
    });

    await driver.start({
      role: 'Body',
      sessionId: 'copilot-a11',
      cwd: '/work',
      permissionMode: 'ask',
      selection: { model: 'gpt-5-mini', effort: null },
      resume: null,
    });
    // 첫 입력으로 session/new 생성
    await driver.sendTurn([{ type: 'text', text: 'hi' }], 'user');
    await new Promise((r) => setTimeout(r, 30));

    const ok = await driver.setModel({ model: 'bad-model', effort: null }, 'user-click');
    expect(ok).toBe(false);
    expect(boundModels).not.toContain('bad-model');

    await driver.close('user-closed');
  });

  it('quota-probe: probeGrokQuota 실행 환경에서 타 AI API 키를 제거한다', async () => {
    let receivedEnv: Readonly<Record<string, string>> = {};
    await probeGrokQuota({
      command: 'grok',
      platform: 'linux',
      baseEnv: {
        PATH: '/usr/bin',
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        OPENAI_API_KEY: 'sk-openai-secret',
        GEMINI_API_KEY: 'gm-secret',
        GITHUB_TOKEN: 'ghp-secret',
        DEEPSEEK_API_KEY: 'ds-secret',
        XAI_API_KEY: 'xai-secret',
      },
      exec: async (_cmd, _args, _timeout, env) => {
        receivedEnv = env;
        return { stdout: '{}', stderr: '', exitCode: 0 };
      },
    });

    expect(receivedEnv['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(receivedEnv['OPENAI_API_KEY']).toBeUndefined();
    expect(receivedEnv['GEMINI_API_KEY']).toBeUndefined();
    expect(receivedEnv['GITHUB_TOKEN']).toBeUndefined();
    expect(receivedEnv['DEEPSEEK_API_KEY']).toBeUndefined();
    expect(receivedEnv['XAI_API_KEY']).toBeUndefined();
  });
});
