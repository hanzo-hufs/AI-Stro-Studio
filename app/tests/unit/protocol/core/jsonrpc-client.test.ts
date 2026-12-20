import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  JSONRPC_ERROR,
  JsonRpcClient,
  JsonRpcError,
  type JsonRpcFlavor,
  type JsonRpcInboundRequest,
  type JsonRpcNotification,
} from '../../../../src/main/protocol/core/jsonrpc-client';

function setup(flavor: JsonRpcFlavor, extra: { firstId?: number; defaultTimeoutMs?: number; sendResult?: () => boolean } = {}) {
  const sent: Record<string, unknown>[] = [];
  const requests: JsonRpcInboundRequest[] = [];
  const notifications: JsonRpcNotification[] = [];
  const protocolErrors: string[] = [];
  const client = new JsonRpcClient({
    flavor,
    send: (line) => {
      if (extra.sendResult && !extra.sendResult()) return false;
      expect(line.endsWith('\n')).toBe(true);
      sent.push(JSON.parse(line) as Record<string, unknown>);
      return true;
    },
    onRequest: (request) => requests.push(request),
    onNotification: (notification) => notifications.push(notification),
    onProtocolError: (error) => protocolErrors.push(error.kind),
    ...(extra.firstId === undefined ? {} : { firstId: extra.firstId }),
    ...(extra.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: extra.defaultTimeoutMs }),
  });
  return { client, sent, requests, notifications, protocolErrors };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('JSON-RPC 2.0 (agy acp)', () => {
  it('요청에 "jsonrpc":"2.0"과 숫자 id를 넣고 응답으로 결과를 돌려준다', async () => {
    const { client, sent } = setup('jsonrpc-2.0');
    const pending = client.request('initialize', { protocolVersion: 1 });
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }]);
    client.handleMessage({ jsonrpc: '2.0', id: 1, result: { ok: true } });
    await expect(pending).resolves.toEqual({ ok: true });
    expect(client.pendingCount).toBe(0);
  });

  it('알림에는 id가 없다', () => {
    const { client, sent } = setup('jsonrpc-2.0');
    expect(client.notify('session/cancel', { sessionId: 's1' })).toBe(true);
    expect(sent).toEqual([{ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } }]);
  });

  it('서버가 보낸 요청의 문자열 id "1"을 문자열 그대로 응답에 돌려준다', () => {
    const { client, sent, requests } = setup('jsonrpc-2.0');
    client.handleMessage({ jsonrpc: '2.0', id: '1', method: 'session/request_permission', params: { sessionId: 's1' } });
    expect(requests).toEqual([{ id: '1', method: 'session/request_permission', params: { sessionId: 's1' } }]);
    expect(client.respond('1', { outcome: { outcome: 'selected', optionId: 'allow' } })).toBe(true);
    expect(sent).toEqual([{ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }]);
    expect(typeof sent[0]?.['id']).toBe('string');
  });

  it('오류 응답은 JsonRpcError(kind: remote)로 거절한다', async () => {
    const { client } = setup('jsonrpc-2.0');
    const pending = client.request('session/resume', { sessionId: 'missing' });
    client.handleMessage({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'no rollout found', data: { hint: 'x' } } });
    await expect(pending).rejects.toMatchObject({ name: 'JsonRpcError', kind: 'remote', code: -32600, message: 'no rollout found' });
  });

  it('알림을 onNotification으로 넘긴다', () => {
    const { client, notifications } = setup('jsonrpc-2.0');
    client.handleMessage({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call' } } });
    expect(notifications).toEqual([{ method: 'session/update', params: { update: { sessionUpdate: 'tool_call' } } }]);
  });
});

describe('jsonrpc-lite (codex app-server)', () => {
  it('보내는 메시지에 jsonrpc 필드를 넣지 않는다', () => {
    const { client, sent } = setup('jsonrpc-lite');
    void client.request('thread/start', { cwd: 'C:\\work' }).catch(() => undefined);
    client.notify('initialized');
    expect(sent[0]).toEqual({ id: 1, method: 'thread/start', params: { cwd: 'C:\\work' } });
    expect(sent[1]).toEqual({ method: 'initialized' });
    expect('jsonrpc' in (sent[0] ?? {})).toBe(false);
    client.close();
  });

  it('서버가 보낸 요청의 숫자 id 0을 숫자 0 그대로 보존한다', () => {
    const { client, sent, requests } = setup('jsonrpc-lite');
    client.handleMessage({ id: 0, method: 'item/commandExecution/requestApproval', params: { itemId: 'i1' } });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.id).toBe(0);
    expect(client.openInboundCount).toBe(1);
    expect(client.respond(0, { decision: 'accept' })).toBe(true);
    expect(sent).toEqual([{ id: 0, result: { decision: 'accept' } }]);
    expect(sent[0]?.['id']).toBe(0);
    expect(client.openInboundCount).toBe(0);
  });

  it('보낸 요청의 id가 0이어도 응답을 찾는다', async () => {
    const { client, sent } = setup('jsonrpc-lite', { firstId: 0 });
    const pending = client.request('initialize', {});
    expect(sent[0]?.['id']).toBe(0);
    client.handleMessage({ id: 0, result: { userAgent: 'codex' } });
    await expect(pending).resolves.toEqual({ userAgent: 'codex' });
  });

  it('숫자 0과 문자열 "0"을 다른 id로 다룬다', () => {
    const { client, requests } = setup('jsonrpc-lite');
    client.handleMessage({ id: 0, method: 'a' });
    client.handleMessage({ id: '0', method: 'b' });
    expect(requests.map((r) => r.id)).toEqual([0, '0']);
    expect(client.respond('0', null)).toBe(true);
    expect(client.openInboundCount).toBe(1);
    expect(client.respond(0, null)).toBe(true);
  });

  it('보낸 요청의 표와 받은 요청의 표가 섞이지 않는다', async () => {
    const { client, requests } = setup('jsonrpc-lite');
    const pending = client.request('turn/start', {});
    client.handleMessage({ id: 1, method: 'item/fileChange/requestApproval', params: {} });
    expect(requests).toHaveLength(1);
    expect(client.pendingCount).toBe(1);
    client.handleMessage({ id: 1, result: { turn: { id: 't1' } } });
    await expect(pending).resolves.toEqual({ turn: { id: 't1' } });
    expect(client.openInboundCount).toBe(1);
  });
});

describe('서버 요청에 대한 응답', () => {
  it('respondError는 code와 message를 담아 보낸다', () => {
    const { client, sent } = setup('jsonrpc-2.0');
    client.handleMessage({ jsonrpc: '2.0', id: 'x9', method: 'fs/read_text_file', params: {} });
    expect(client.respondError('x9', JSONRPC_ERROR.methodNotFound, 'Method not found')).toBe(true);
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 'x9', error: { code: -32601, message: 'Method not found' } }]);
  });

  it('같은 요청에는 한 번만 응답한다', () => {
    const { client, sent } = setup('jsonrpc-lite');
    client.handleMessage({ id: 5, method: 'm' });
    expect(client.respond(5, 'first')).toBe(true);
    expect(client.respond(5, 'second')).toBe(false);
    expect(client.respondError(5, -32000, 'late')).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('받은 적 없는 id에는 응답하지 않는다', () => {
    const { client, sent } = setup('jsonrpc-lite');
    expect(client.respond(77, {})).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('타임아웃과 종료', () => {
  it('제한 시간이 지나면 kind: timeout으로 거절하고 표에서 지운다', async () => {
    const { client } = setup('jsonrpc-2.0');
    const pending = client.request('initialize', {}, 5_000);
    const assertion = expect(pending).rejects.toMatchObject({ kind: 'timeout' });
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
    expect(client.pendingCount).toBe(0);
  });

  it('제한 시간 0은 기한 없음이다(긴 턴 요청)', async () => {
    const { client } = setup('jsonrpc-2.0');
    const pending = client.request('session/prompt', {}, 0);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(client.pendingCount).toBe(1);
    client.handleMessage({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } });
    await expect(pending).resolves.toEqual({ stopReason: 'end_turn' });
  });

  it('타임아웃 뒤에 늦게 온 응답은 오류 없이 버리고 프로토콜 오류로만 센다', async () => {
    const { client, protocolErrors } = setup('jsonrpc-2.0');
    const pending = client.request('slow', {}, 100);
    const assertion = expect(pending).rejects.toBeInstanceOf(JsonRpcError);
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(() => client.handleMessage({ jsonrpc: '2.0', id: 1, result: {} })).not.toThrow();
    expect(protocolErrors).toEqual(['unknown-response-id']);
  });

  it('close()는 대기 중인 요청을 모두 kind: closed로 거절하고 타이머를 남기지 않는다', async () => {
    const { client } = setup('jsonrpc-lite');
    const a = client.request('a', {}, 10_000);
    const b = client.request('b', {}, 0);
    const assertA = expect(a).rejects.toMatchObject({ kind: 'closed' });
    const assertB = expect(b).rejects.toMatchObject({ kind: 'closed' });
    client.close('process exited');
    await assertA;
    await assertB;
    expect(client.pendingCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('close() 뒤의 request는 바로 거절하고 notify·respond는 false다', async () => {
    const { client, sent } = setup('jsonrpc-lite');
    client.handleMessage({ id: 3, method: 'm' });
    client.close();
    await expect(client.request('late', {})).rejects.toMatchObject({ kind: 'closed' });
    expect(client.notify('late')).toBe(false);
    expect(client.respond(3, {})).toBe(false);
    expect(sent).toEqual([]);
  });

  it('보내기에 실패하면 요청을 kind: closed로 거절한다', async () => {
    const { client } = setup('jsonrpc-2.0', { sendResult: () => false });
    await expect(client.request('initialize', {})).rejects.toMatchObject({ kind: 'closed' });
    expect(client.pendingCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('잘못된 메시지', () => {
  it('객체가 아니거나 형식이 맞지 않으면 예외 없이 프로토콜 오류로 알린다', () => {
    const { client, protocolErrors, requests, notifications } = setup('jsonrpc-2.0');
    for (const bad of [null, 42, 'text', [], {}, { id: 1 }, { method: 7 }, { id: {}, method: 'm' }]) {
      expect(() => client.handleMessage(bad)).not.toThrow();
    }
    expect(requests).toEqual([]);
    expect(notifications).toEqual([]);
    expect(protocolErrors.length).toBe(8);
  });

  it('id가 null인 method 메시지는 알림으로 다룬다', () => {
    const { client, notifications, requests } = setup('jsonrpc-2.0');
    client.handleMessage({ jsonrpc: '2.0', id: null, method: 'ping' });
    expect(requests).toEqual([]);
    expect(notifications).toEqual([{ method: 'ping', params: undefined }]);
  });

  it('처리기가 예외를 던져도 클라이언트는 멈추지 않는다', () => {
    const errors: string[] = [];
    const client = new JsonRpcClient({
      flavor: 'jsonrpc-2.0',
      send: () => true,
      onNotification: () => {
        throw new Error('handler failed');
      },
      onProtocolError: (error) => errors.push(error.kind),
    });
    expect(() => client.handleMessage({ jsonrpc: '2.0', method: 'x' })).not.toThrow();
    expect(errors).toEqual(['handler-failed']);
  });
});
