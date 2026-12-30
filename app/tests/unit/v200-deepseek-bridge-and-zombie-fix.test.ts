import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseBridgeToolArgs, startAnthropicOpenAiBridge } from '../../src/main/deepseek/anthropic-openai-bridge';
import { CLAUDE_CANCEL_MESSAGE } from '../../src/main/protocol/drivers/claude-stream-json';
import { controlRequests, controlResponses, createHarness, ofType, startDriver, startRequest } from './protocol/claude/harness';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function postStream(listener: RequestListener, timeoutMs = 2_000) {
  const upstream = createServer(listener);
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  cleanup.push(() => new Promise(resolve => {
    upstream.close(() => resolve());
    upstream.closeAllConnections();
  }));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('테스트 서버 주소를 확인할 수 없습니다.');
  const bridge = await startAnthropicOpenAiBridge({
    baseUrl: `http://127.0.0.1:${address.port}`, apiKey: 'unit-test', timeoutMs, maxTotalMs: 4_000,
  });
  cleanup.push(bridge.close);
  return fetch(`${bridge.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': bridge.localSecret },
    body: JSON.stringify({ model: 'test', max_tokens: 32, stream: true, messages: [{ role: 'user', content: '테스트' }] }),
  });
}

const frame = (delta: object, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`;

function events(stream: string) {
  return stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
}

describe('DeepSeek 브리지', () => {
  it('이스케이프와 중첩 객체가 있는 연속 JSON을 복구하고 손상된 입력을 거부한다', () => {
    const first = { command: 'echo "}" \\', nested: { items: [{ value: 1 }] } };
    expect(parseBridgeToolArgs(JSON.stringify(first))).toEqual(first);
    expect(parseBridgeToolArgs(`${JSON.stringify(first)} {} {}`)).toEqual(first);
    for (const invalid of ['[]', 'null', '{"a":', '{}{', '{}garbage', 'prefix{}']) {
      expect(() => parseBridgeToolArgs(invalid)).toThrow();
    }
  });

  it('업스트림 종료 전에 사고 델타를 보내고 도구 JSON을 한 번만 정규화해 전송한다', async () => {
    let finish: (() => void) | undefined;
    const response = await postStream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(frame({ reasoning_content: '검토 중' }));
      finish = () => {
        res.write(frame({ content: '완료' }));
        res.write(frame({ tool_calls: [{ index: 0, id: 'call-1', function: { name: 'Bash', arguments: '{"command":"ls"}' } }] }));
        res.write(frame({ tool_calls: [{ index: 0, function: { arguments: '{"command":"ls"}' } }] }));
        res.end(frame({}, 'tool_calls') + 'data: [DONE]\n\n');
      };
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let stream = '';
    while (!stream.includes('"thinking_delta"')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      stream += decoder.decode(chunk.value, { stream: true });
    }
    expect(events(stream)).toContainEqual({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '검토 중' } });
    finish?.();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      stream += decoder.decode(chunk.value, { stream: true });
    }
    const result = events(stream + decoder.decode());
    expect(result.filter(event => event.type === 'content_block_start').map(event => [event.index, event.content_block.type]))
      .toEqual([[0, 'thinking'], [1, 'text'], [2, 'tool_use']]);
    expect(result.filter(event => event.type === 'content_block_stop').map(event => event.index)).toEqual([0, 1, 2]);
    expect(result.filter(event => event.delta?.type === 'input_json_delta')).toEqual([
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' } },
    ]);
    expect(result.at(-1)?.type).toBe('message_stop');
  });

  it.each([': ping\n\n', frame({})])('빈 SSE 프레임만 오면 504로 종료한다 (%j)', async ping => {
    let sent = 0;
    const response = await postStream((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(ping);
      const timer = setInterval(() => {
        sent += 1;
        res.write(ping);
      }, 15);
      res.once('close', () => clearInterval(timer));
    }, 150);
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ type: 'error' });
    expect(sent).toBeGreaterThan(1);
    expect(sent).toBeLessThan(100);
  });
});

async function startDeepSeek(limits: { inactivityMs?: number; maxTurnMs?: number } = {}) {
  const h = createHarness({
    prepareLaunch: async () => ({ env: {}, model: 'deepseek-flash', dispose: async () => undefined }),
    timeouts: { handshakeMs: 300, controlMs: 500, closeGraceMs: 5, killWaitMs: 5, breakerKillGraceMs: 80, ...limits },
  });
  cleanup.push(() => h.driver.close('user-closed'));
  await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
  expect((await h.driver.sendTurn([{ type: 'text', text: '시작' }], 'user')).accepted).toBe(true);
  return h;
}

describe('DeepSeek 중단 처리', () => {
  it.each([{ inactivityMs: 25 }, { maxTurnMs: 25 }])('무응답 프로세스와 뒤늦은 자율 턴을 차단한다 (%j)', async limits => {
    const h = await startDeepSeek(limits);
    await vi.waitFor(() => expect(ofType(h.events, 'turn.error')).toHaveLength(1));
    expect(controlRequests(h.child, 'interrupt')).toHaveLength(1);
    h.child.emitLine({ type: 'assistant', message: { content: [{ type: 'text', text: '뒤늦은 출력' }] } });
    expect((await h.driver.sendTurn([{ type: 'text', text: '재시도' }], 'user')).accepted).toBe(false);
    await vi.waitFor(() => expect(h.killed).toHaveLength(1), { timeout: 300 });
    h.child.emitLine({ type: 'assistant', message: { content: [{ type: 'text', text: '종료 후 출력' }] } });
    expect(ofType(h.events, 'turn.started').map(event => event.origin)).toEqual(['user']);
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);
  });

  it('브레이커 중단에 오류 응답이 오면 세션을 종료한다', async () => {
    const h = await startDeepSeek({ maxTurnMs: 25 });
    await vi.waitFor(() => expect(controlRequests(h.child, 'interrupt')).toHaveLength(1));
    const interrupt = controlRequests(h.child, 'interrupt')[0]!;
    h.child.emitLine({
      type: 'control_response',
      response: { subtype: 'error', request_id: interrupt.request_id, error: '테스트 중단 실패' },
    });
    await vi.waitFor(() => expect(ofType(h.events, 'session.exited')).toEqual([
      expect.objectContaining({ reason: 'crash' }),
    ]), { timeout: 300 });
    expect(h.killed).toHaveLength(1);
  });

  it('중단 요청 뒤 도착한 승인 요청을 카드 없이 즉시 거부한다', async () => {
    const h = await startDeepSeek();
    const interruption = h.driver.interrupt();
    h.child.emitLine({
      type: 'control_request', request_id: 'late-approval',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } },
    });
    expect(controlResponses(h.child)).toContainEqual({
      request_id: 'late-approval', subtype: 'success', response: { behavior: 'deny', message: CLAUDE_CANCEL_MESSAGE },
    });
    expect(ofType(h.events, 'approval.requested')).toHaveLength(0);
    await h.driver.close('user-closed');
    await interruption;
  });
});
