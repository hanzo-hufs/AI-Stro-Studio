import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startAnthropicOpenAiBridge } from '../../../src/main/deepseek';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const json = (value: unknown) => JSON.stringify(value);
const events = (text: string) => text.split('\n\n').flatMap(frame => {
  const line = frame.split('\n').find(value => value.startsWith('data: '));
  return line ? [JSON.parse(line.slice(6))] : [];
});

async function fixture(listener: RequestListener, timeoutMs?: number) {
  const upstream = createServer(listener);
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  cleanup.push(() => new Promise(resolve => { upstream.close(() => resolve()); upstream.closeAllConnections(); }));
  const bound = upstream.address();
  if (!bound || typeof bound === 'string') throw new Error('test bind failed');
  const bridge = await startAnthropicOpenAiBridge({ baseUrl: `http://127.0.0.1:${bound.port}/api/v1`, apiKey: 'unit-test', timeoutMs });
  cleanup.push(bridge.close);
  const post = (body: unknown, auth: Record<string, string> = { 'x-api-key': bridge.localSecret }) =>
    fetch(bridge.baseUrl + '/v1/messages', { method: 'POST', body: json(body), headers: auth });
  return { ...bridge, post };
}

const request = { model: 'test-model', max_tokens: 32, messages: [{ role: 'user', content: '안녕' }] };

describe('로컬 Anthropic 브리지', () => {
  it('잘못된 시크릿은 401을 반환하고 업스트림에 전달하지 않는다', async () => {
    const upstream = vi.fn();
    const bridge = await fixture(upstream);
    const response = await bridge.post(request, { 'x-api-key': 'bad' });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ type: 'error', error: { type: 'authentication_error' } });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('SSE 분할과 UTF-8, 마지막 usage 및 종료 사유를 보존한다', async () => {
    const bridge = await fixture((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const wire = Buffer.from([
        { choices: [{ delta: { content: '한글' }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'length' }] },
        { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
      ].map(x => `data: ${json(x)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n');
      const split = wire.indexOf(Buffer.from('한')) + 1;
      res.write(wire.subarray(0, split));
      res.end(wire.subarray(split));
    });
    const response = await bridge.post({ ...request, stream: true }, { Authorization: `Bearer ${bridge.localSecret}` });
    const result = events(await response.text());
    expect(result.map(event => event.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    expect(result[2]?.delta).toEqual({ type: 'text_delta', text: '한글' });
    expect(result[4]).toMatchObject({ delta: { stop_reason: 'max_tokens' }, usage: { input_tokens: 7, output_tokens: 3 } });
  });

  it('tool_calls를 Anthropic 도구 블록으로 바꾸고 다음 요청의 도구 결과를 전달한다', async () => {
    const sent: unknown[] = [];
    const bridge = await fixture((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        sent.push({ path: req.url, ...JSON.parse(Buffer.concat(chunks).toString()) });
        res.setHeader('Content-Type', 'application/json');
        res.end(json({ choices: sent.length === 1 ? [{ message: { tool_calls: [
          { id: 'call_1', function: { name: 'lookup', arguments: '{"q":"x"}' } },
        ] }, finish_reason: 'tool_calls' }] : [{ message: { content: '완료' }, finish_reason: 'stop' }] }));
      });
    });
    const tools = [{ name: 'lookup', description: 'lookup', input_schema: { type: 'object' } }];
    const system = [{ type: 'text', text: '규칙' }];
    const first = await (await bridge.post({ ...request, tools, system })).json() as { content: unknown[] };
    expect(first).toMatchObject({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'call_1', name: 'lookup', input: { q: 'x' } }] });
    const second = await (await bridge.post({ ...request, tools, system, messages: [
      ...request.messages, { role: 'assistant', content: first.content },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: '결과' }] }] },
    ] })).json();
    expect(second).toMatchObject({ stop_reason: 'end_turn', content: [{ type: 'text', text: '완료' }] });
    expect(sent[0]).toMatchObject({ path: '/api/v1/chat/completions', tools: [{ type: 'function', function: { name: 'lookup' } }] });
    expect(sent[1]).toMatchObject({ messages: [{ role: 'system', content: '규칙' }, { role: 'user' },
      { role: 'assistant', tool_calls: [{ id: 'call_1', function: { arguments: '{"q":"x"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: '결과' }] });
  });

  it('교차 도구 델타를 순서가 맞는 별도 블록으로 전송한다', async () => {
    const bridge = await fixture((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const call = (index: number, args: string, id?: string) => ({ index, ...(id ? { id } : {}), function: { ...(id ? { name: 'lookup' } : {}), arguments: args } });
      for (const delta of [[call(0, '{"q":', 'a'), call(1, '{"q":', 'b')], [call(1, '"B"}'), call(0, '"A"}')]]) {
        res.write(`data: ${json({ choices: [{ delta: { tool_calls: delta }, finish_reason: null }] })}\n\n`);
      }
      res.end(`data: ${json({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
    });
    const result = events(await (await bridge.post({ ...request, stream: true })).text());
    expect(result.filter(e => e.type === 'content_block_start').map(e => e.content_block.id)).toEqual(['a', 'b']);
    expect(result.filter(e => e.type === 'content_block_delta').map(e => [e.index, e.delta.partial_json]))
      .toEqual([[0, '{"q":'], [0, '"A"}'], [1, '{"q":'], [1, '"B"}']]);
    expect(result.at(-2)?.delta.stop_reason).toBe('tool_use');
  });

  it.each([429, 503])('상위 오류 %i를 중계하되 상위 본문을 노출하지 않는다', async status => {
    const bridge = await fixture((_req, res) => { res.writeHead(status); res.end('private response'); });
    const response = await bridge.post(request);
    expect(response.status).toBe(status);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ type: 'error' });
    expect(body).not.toContain('private response');
  });

  it('시간 초과 시 504를 반환하고 브리지를 반복해서 닫을 수 있다', async () => {
    const bridge = await fixture(() => undefined, 100);
    expect((await bridge.post(request)).status).toBe(504);
    await Promise.all([bridge.close(), bridge.close()]);
  });

  it('스트림 청크가 주기적으로 오면 총 시간이 timeoutMs를 넘겨도 504 없이 완료된다', async () => {
    const bridge = await fixture((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frames = [
        `data: ${json({ choices: [{ delta: { content: '가' }, finish_reason: null }] })}\n\n`,
        `data: ${json({ choices: [{ delta: { content: '나' }, finish_reason: null }] })}\n\n`,
        `data: ${json({ choices: [{ delta: { content: '다' }, finish_reason: null }] })}\n\n`,
        `data: ${json({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      ];
      let index = 0;
      const sendNext = () => {
        if (res.writableEnded || res.destroyed) return;
        res.write(frames[index]!);
        index += 1;
        if (index < frames.length) setTimeout(sendNext, 45);
        else res.end();
      };
      setTimeout(sendNext, 45);
    }, 100);
    const response = await bridge.post({ ...request, stream: true });
    expect(response.status).toBe(200);
    const result = events(await response.text());
    expect(result.filter(e => e.type === 'content_block_delta').map(e => e.delta.text).join('')).toBe('가나다');
    expect(result.at(-1)?.type).toBe('message_stop');
  });

  it('POST /v1/messages/count_tokens는 인증 시 200과 input_tokens를, 미인증 시 401을 반환한다', async () => {
    const upstream = vi.fn();
    const bridge = await fixture(upstream);
    const unauth = await fetch(bridge.baseUrl + '/v1/messages/count_tokens', {
      method: 'POST',
      headers: { 'x-api-key': 'bad' },
      body: json(request),
    });
    expect(unauth.status).toBe(401);
    const ok = await fetch(bridge.baseUrl + '/v1/messages/count_tokens', {
      method: 'POST',
      headers: { 'x-api-key': bridge.localSecret },
      body: json({
        system: '짧은 시스템 지침',
        messages: [{ role: 'user', content: '안녕하세요 테스트 메시지입니다' }],
        tools: [{ name: 'read_file', input_schema: { type: 'object' } }],
      }),
    });
    expect(ok.status).toBe(200);
    const body = await ok.json() as { input_tokens: number };
    expect(typeof body.input_tokens).toBe('number');
    expect(body.input_tokens).toBeGreaterThan(0);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('쿼리 문자열(?beta=true)이 붙은 /v1/messages와 messages[] 안의 system 역할을 수락한다', async () => {
    const sent: unknown[] = [];
    const bridge = await fixture((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        sent.push(JSON.parse(Buffer.concat(chunks).toString()));
        res.setHeader('Content-Type', 'application/json');
        res.end(json({ choices: [{ message: { content: '응답 완료' }, finish_reason: 'stop' }] }));
      });
    });
    const response = await fetch(bridge.baseUrl + '/v1/messages?beta=true', {
      method: 'POST',
      headers: { 'x-api-key': bridge.localSecret },
      body: json({
        model: 'deepseek-ai/deepseek-v4.1-flash-1214',
        max_tokens: 64,
        messages: [
          { role: 'user', content: [{ type: 'text', text: '안녕' }] },
          { role: 'system', content: [{ type: 'text', text: '정체성 지침' }] },
        ],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ content: [{ type: 'text', text: '응답 완료' }] });
    expect(sent[0]).toMatchObject({
      messages: [
        { role: 'user', content: '안녕' },
        { role: 'system', content: '정체성 지침' },
      ],
    });
  });

  it('브리지를 닫으면 진행 중이던 공급자 연결도 정리된다', async () => {
    let started!: () => void;
    let cancelled!: () => void;
    const received = new Promise<void>(resolve => { started = resolve; });
    const upstreamClosed = new Promise<void>(resolve => { cancelled = resolve; });
    const bridge = await fixture((_req, res) => {
      res.once('close', cancelled);
      started();
    });
    const pending = bridge.post(request).catch(() => null);
    await received;
    await bridge.close();
    expect(await pending).toBeNull();
    await upstreamClosed;
  });
});
