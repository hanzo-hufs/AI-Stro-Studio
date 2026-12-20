/**
 * 코드 리뷰(ECC code-reviewer) 지적을 회귀 테스트로 고정한다.
 * - 긴 입력에서 정규식이 메인 프로세스를 붙잡지 않는다
 * - 처리기가 실패해도 받은 요청이 미응답으로 남지 않는다
 * - stdout/stderr 오류 이벤트로 죽지 않는다
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import { classifyTurnError } from '../../../../src/main/protocol/core/errors';
import { ChatEventBus } from '../../../../src/main/protocol/core/event-bus';
import { classifyToolRisk } from '../../../../src/main/protocol/core/gate-patterns';
import { JSONRPC_ERROR, JsonRpcClient } from '../../../../src/main/protocol/core/jsonrpc-client';
import { ProcessRunner } from '../../../../src/main/protocol/core/process-runner';
import { REDACTED_EMAIL, redactEmails, stripAccountFields } from '../../../../src/main/protocol/core/truncate';
import { FakeChild, createFakeSpawn, errno } from './fake-child';

/** 한 번의 동기 호출에 허용하는 시간(ms). 고치기 전에는 초 단위가 걸리던 입력이다. */
const FAST_MS = 500;

function elapsed(run: () => void): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('긴 입력에서의 처리 시간', () => {
  it('이메일 가림: @가 없는 긴 영숫자 구간에서 느려지지 않는다', () => {
    const long = 'a'.repeat(30_000);
    let out = '';
    expect(elapsed(() => (out = redactEmails(long)))).toBeLessThan(FAST_MS);
    expect(out).toBe(long);
  });

  it('이메일 가림: 긴 구간 끝에 붙은 이메일도 가린다', () => {
    const text = `${'a'.repeat(30_000)} someone@example.com 끝`;
    let out = '';
    expect(elapsed(() => (out = redactEmails(text)))).toBeLessThan(FAST_MS);
    expect(out).not.toContain('example.com');
    expect(out.endsWith(`${REDACTED_EMAIL} 끝`)).toBe(true);
  });

  it('게이트 분류: 시작 단어가 수천 번 반복돼도 느려지지 않는다', () => {
    const command = 'git '.repeat(8_000);
    expect(elapsed(() => classifyToolRisk({ kind: 'execute', command, paths: [] }))).toBeLessThan(FAST_MS);
    const removal = 'ri '.repeat(10_000);
    expect(elapsed(() => classifyToolRisk({ kind: 'execute', command: removal, paths: [] }))).toBeLessThan(FAST_MS);
    const fetch = 'curl '.repeat(6_000);
    expect(elapsed(() => classifyToolRisk({ kind: 'execute', command: fetch, paths: [] }))).toBeLessThan(FAST_MS);
  });

  it('게이트 분류: 검사 상한을 넘는 입력은 다 보지 못했으므로 고위험(G-08)으로 표시한다', () => {
    const padded = `${'x'.repeat(40_000)}\nrm -rf /`;
    expect(classifyToolRisk({ kind: 'execute', command: padded, paths: [] })).toContain('G-08');
    expect(classifyToolRisk({ kind: 'mcp', text: 'y'.repeat(40_000), paths: [] })).toEqual(['G-08']);
    expect(classifyToolRisk({ kind: 'edit', paths: [`C:\\${'d'.repeat(5_000)}\\a.ts`] })).toEqual(['G-08']);
  });

  it('게이트 분류: 상한 안의 평범한 긴 명령은 표시하지 않는다', () => {
    expect(classifyToolRisk({ kind: 'execute', command: `echo ${'z'.repeat(20_000)}`, paths: [] })).toEqual([]);
  });

  it('오류 분류: 같은 단어가 수천 번 반복된 본문에서 느려지지 않는다', () => {
    const text = 'model '.repeat(5_000);
    expect(elapsed(() => classifyTurnError(text))).toBeLessThan(FAST_MS);
  });
});

describe('오류 분류의 과포함 방지', () => {
  it.each([
    ['Could not open the dialog in settings'],
    ['see the catalog in docs'],
    ['SyntaxError at line 512 of main.ts'],
    ['processed 401 files and 429 lines'],
    ['exit code 1 after 503 ms'],
  ])('%s → unknown', (text) => {
    expect(classifyTurnError(text)).toEqual({ code: 'unknown', retryable: false, gateRule: null });
  });

  it.each([
    ['Please log in again', 'auth'],
    ['HTTP 401', 'auth'],
    ['API Error: 403 permission_error', 'auth'],
    ['status code 429', 'quota'],
    ['API Error: 503', 'provider'],
    ['HTTP 502 Bad Gateway', 'provider'],
  ])('%s → %s', (text, code) => {
    expect(classifyTurnError(text).code).toBe(code);
  });
});

describe('계정 정보 제거의 프로토타입 안전', () => {
  it('__proto__ 키가 든 입력으로 결과 객체의 프로토타입이 바뀌지 않는다', () => {
    const input = JSON.parse('{"__proto__":{"polluted":true},"keep":1,"email":"a@b.co"}') as Record<string, unknown>;
    const out = stripAccountFields(input);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect((out as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(out['keep']).toBe(1);
    expect(Object.hasOwn(out, 'email')).toBe(false);
  });
});

describe('이벤트 버스의 재진입', () => {
  it('청취자가 전달 도중 다시 emit해도 모든 청취자가 seq 순서대로 받는다', () => {
    const bus = new ChatEventBus({ sessionId: 's1', now: () => new Date('2026-12-14T00:00:00.000Z') });
    const first: number[] = [];
    const second: number[] = [];
    bus.on((event: NormalizedChatEvent) => {
      first.push(event.seq);
      if (event.seq === 1) bus.emit({ type: 'turn.started', turnId: 't1', origin: 'user' });
    });
    bus.on((event: NormalizedChatEvent) => second.push(event.seq));
    const emitted = bus.emit({ type: 'turn.started', turnId: 't0', origin: 'user' });
    expect(emitted.seq).toBe(1);
    expect(first).toEqual([1, 2]);
    expect(second).toEqual([1, 2]);
  });
});

describe('JSON-RPC: 받은 요청이 미응답으로 남지 않는다', () => {
  function collect(onRequest?: () => void) {
    const sent: Record<string, unknown>[] = [];
    const errors: string[] = [];
    const client = new JsonRpcClient({
      flavor: 'jsonrpc-lite',
      send: (line) => {
        sent.push(JSON.parse(line) as Record<string, unknown>);
      },
      ...(onRequest ? { onRequest } : {}),
      onProtocolError: (error) => errors.push(error.kind),
    });
    return { client, sent, errors };
  }

  it('요청 처리기가 예외를 던지면 내부 오류로 응답한다(허용 응답이 아니다)', () => {
    const { client, sent, errors } = collect(() => {
      throw new Error('boom');
    });
    client.handleMessage({ id: 0, method: 'item/commandExecution/requestApproval', params: {} });
    expect(errors).toEqual(['handler-failed']);
    expect(sent).toEqual([{ id: 0, error: { code: JSONRPC_ERROR.internalError, message: 'Internal error' } }]);
    expect(client.openInboundCount).toBe(0);
  });

  it('요청 처리기가 이미 응답한 뒤 예외를 던지면 다시 응답하지 않는다', () => {
    const sent: Record<string, unknown>[] = [];
    const client: JsonRpcClient = new JsonRpcClient({
      flavor: 'jsonrpc-lite',
      send: (line) => {
        sent.push(JSON.parse(line) as Record<string, unknown>);
      },
      onRequest: (request) => {
        client.respond(request.id, { decision: 'decline' });
        throw new Error('after respond');
      },
    });
    client.handleMessage({ id: 7, method: 'x', params: {} });
    expect(sent).toEqual([{ id: 7, result: { decision: 'decline' } }]);
  });

  it('요청 처리기가 없으면 모르는 메서드로 응답한다', () => {
    const { client, sent } = collect();
    client.handleMessage({ id: '1', method: 'session/request_permission', params: {} });
    expect(sent).toEqual([{ id: '1', error: { code: JSONRPC_ERROR.methodNotFound, message: 'Method not found' } }]);
    expect(client.openInboundCount).toBe(0);
  });

  it('타이머 한계를 넘는 제한 시간은 즉시 만료되지 않는다', async () => {
    vi.useFakeTimers();
    const { client } = collect();
    let settled = false;
    const pending = client.request('session/prompt', {}, 2 ** 31 + 1_000).then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    client.close();
    await pending;
    expect(settled).toBe(true);
  });
});

describe('프로세스 실행기: 스트림 오류', () => {
  function setup() {
    const child = new FakeChild();
    const fake = createFakeSpawn(child);
    const writeErrors: string[] = [];
    const runner = new ProcessRunner({
      command: 'C:\\tools\\claude.exe',
      args: [],
      cwd: 'C:\\work',
      env: {},
      platform: 'win32',
      spawn: fake.spawn,
      killTree: async () => undefined,
      onStdout: () => undefined,
      onWriteError: (code) => writeErrors.push(code),
    });
    runner.start();
    return { runner, child, writeErrors };
  }

  it('stdout·stderr의 error 이벤트로 예외가 새지 않는다', () => {
    const { runner, child } = setup();
    expect(() => child.stdout.emit('error', errno('EIO'))).not.toThrow();
    expect(() => child.stderr.emit('error', errno('EPIPE'))).not.toThrow();
    expect(runner.running).toBe(true);
  });

  it('stdin이 닫히는 오류 뒤에는 stdinWritable이 false다(프로세스는 살아 있을 수 있다)', () => {
    const { runner, child, writeErrors } = setup();
    expect(runner.stdinWritable).toBe(true);
    child.stdin.emit('error', errno('EAGAIN'));
    expect(runner.stdinWritable).toBe(true);
    child.stdin.emit('error', errno('EPIPE'));
    expect(writeErrors).toEqual(['EAGAIN', 'EPIPE']);
    expect(runner.stdinWritable).toBe(false);
    expect(runner.running).toBe(true);
  });
});
