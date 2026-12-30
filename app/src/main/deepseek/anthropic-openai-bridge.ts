import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { publishDeepSeekTelemetry, type DeepSeekTelemetryEvent } from './deadlock-telemetry';
import { secureEndpoint, wireArray, wireObject } from './provider';

const MAX_REQUEST = 8 * 1024 * 1024;
const MAX_EVENT = 4 * 1024 * 1024;

class BridgeError extends Error {
  constructor(readonly status: number, readonly kind: string, message: string) {
    super(message);
  }
}

const upstreamProtocolError = () => new BridgeError(502, 'api_error', '공급자 응답을 해석할 수 없습니다.');
const requiredString = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') throw new Error('필수 문자열이 없습니다.');
  return value;
};

function textContent(content: unknown): string {
  if (typeof content === 'string') return content;
  return wireArray(content).map(value => {
    const item = wireObject(value);
    if (item.type !== 'text' || typeof item.text !== 'string') throw new Error('텍스트 블록이 필요합니다.');
    return item.text;
  }).join('\n');
}

export function toChatCompletion(raw: unknown, modelOverride?: string) {
  const input = wireObject(raw);
  const messages: Record<string, unknown>[] = [];
  if (input.system !== undefined) messages.push({ role: 'system', content: textContent(input.system) });
  for (const value of wireArray(input.messages)) {
    const { role, content } = wireObject(value);
    if (role === 'system') {
      messages.push({ role: 'system', content: textContent(content) });
      continue;
    }
    if (role !== 'user' && role !== 'assistant') throw new Error('지원하지 않는 역할입니다.');
    if (typeof content === 'string') {
      messages.push({ role, content });
      continue;
    }
    const texts: string[] = [];
    const calls: unknown[] = [];
    const results: Record<string, unknown>[] = [];
    for (const value of wireArray(content)) {
      const block = wireObject(value);
      if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
      else if (block.type === 'tool_use' && role === 'assistant') {
        calls.push({ id: requiredString(block.id), type: 'function', function: {
          name: requiredString(block.name), arguments: JSON.stringify(wireObject(block.input)),
        } });
      } else if (block.type === 'tool_result' && role === 'user') {
        const text = block.content === undefined ? '' : textContent(block.content);
        results.push({ role: 'tool', tool_call_id: requiredString(block.tool_use_id), content: block.is_error === true ? `Error: ${text}` : text });
      } else if (role !== 'assistant' || (block.type !== 'thinking' && block.type !== 'redacted_thinking')) {
        throw new Error('지원하지 않는 메시지 블록입니다.');
      }
    }
    messages.push(...results);
    if (texts.length > 0 || calls.length > 0 || results.length === 0) {
      messages.push({ role, content: texts.length ? texts.join('\n') : calls.length ? null : '',
        ...(calls.length ? { tool_calls: calls } : {}) });
    }
  }
  const tools = input.tools === undefined ? [] : wireArray(input.tools).map(value => {
    const tool = wireObject(value);
    return { type: 'function', function: { name: requiredString(tool.name),
      ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
      parameters: wireObject(tool.input_schema),
    } };
  });
  const options: Record<string, unknown> = {};
  if (input.tool_choice !== undefined) {
    const choice = wireObject(input.tool_choice);
    switch (choice.type) {
      case 'auto': options.tool_choice = 'auto'; break;
      case 'any': options.tool_choice = 'required'; break;
      case 'none': options.tool_choice = 'none'; break;
      case 'tool': options.tool_choice = { type: 'function', function: { name: requiredString(choice.name) } }; break;
      default: throw new Error('지원하지 않는 도구 선택입니다.');
    }
    if (choice.disable_parallel_tool_use === true) options.parallel_tool_calls = false;
  }
  if (typeof input.max_tokens !== 'number' || !Number.isSafeInteger(input.max_tokens) || input.max_tokens <= 0) throw new Error('max_tokens 값이 필요합니다.');
  const stream = input.stream === true;
  return {
    model: modelOverride ?? requiredString(input.model), messages, max_tokens: input.max_tokens, stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(tools.length ? { tools, ...options } : {}),
    ...(input.stop_sequences === undefined ? {} : { stop: input.stop_sequences }),
    ...(typeof input.temperature === 'number' ? { temperature: input.temperature } : {}),
    ...(typeof input.top_p === 'number' ? { top_p: input.top_p } : {}),
  };
}

const tokens = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
function usageOf(raw: unknown) {
  const value = raw == null ? {} : wireObject(raw);
  return { input_tokens: tokens(value.prompt_tokens), output_tokens: tokens(value.completion_tokens) };
}

function stopReason(reason: unknown, hasTools: boolean): string {
  if (reason === 'length') return 'max_tokens';
  if (reason === 'content_filter') return 'refusal';
  return hasTools || reason === 'tool_calls' || reason === 'function_call' ? 'tool_use' : 'end_turn';
}

function messageHeader(data: Record<string, unknown>, model: string, id: string) {
  return {
    id: typeof data.id === 'string' ? data.id : id, type: 'message', role: 'assistant',
    model: typeof data.model === 'string' ? data.model : model, stop_sequence: null,
  };
}

export function parseBridgeToolArgs(raw: string, onRepair?: () => void): Record<string, unknown> {
  try {
    return wireObject(JSON.parse(raw));
  } catch (error) {
    const input = raw.trim();
    if (!input.startsWith('{')) throw error;
    let first: Record<string, unknown> | undefined;
    let start = 0;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < input.length; i += 1) {
      const char = input[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
      } else if (depth === 0) {
        if (char === ' ' || char === '\t' || char === '\r' || char === '\n') continue;
        if (char !== '{') throw error;
        start = i;
        depth = 1;
      } else if (char === '"') {
        inString = true;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          const parsed = wireObject(JSON.parse(input.slice(start, i + 1)));
          first ??= parsed;
        }
      }
    }
    if (depth !== 0 || first === undefined) throw error;
    onRepair?.();
    return first;
  }
}

function toolBlock(call: Record<string, unknown>, onRepair?: () => void) {
  const fn = wireObject(call.function);
  const rawArgs = typeof fn.arguments === 'string' && fn.arguments.trim() !== '' ? fn.arguments : '{}';
  return {
    type: 'tool_use', id: requiredString(call.id), name: requiredString(fn.name),
    input: parseBridgeToolArgs(rawArgs, onRepair),
  };
}

function toAnthropicMessage(raw: unknown, model: string, id: string, onRepair?: () => void) {
  const data = wireObject(raw);
  const choice = wireObject(wireArray(data.choices)[0]);
  const message = wireObject(choice.message);
  const calls = message.tool_calls === undefined ? [] : wireArray(message.tool_calls).map(value => toolBlock(wireObject(value), onRepair));
  const text = typeof message.content === 'string' ? message.content : '';
  return { ...messageHeader(data, model, id), content: [...(text ? [{ type: 'text', text }] : []), ...calls],
    stop_reason: stopReason(choice.finish_reason, calls.length > 0), usage: usageOf(data.usage) };
}

export function estimateAnthropicInputTokens(raw: unknown): number {
  const input = wireObject(raw);
  let totalChars = 0;
  if (input.system !== undefined) totalChars += JSON.stringify(input.system).length;
  if (input.messages !== undefined) totalChars += JSON.stringify(input.messages).length;
  if (input.tools !== undefined) totalChars += JSON.stringify(input.tools).length;
  return Math.max(1, Math.ceil(totalChars / 3));
}

async function* eventData(body: NonNullable<Response['body']>, onGap?: (gapMs: number) => void): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lines: string[] = [];
  let size = 0;
  let gapTimer: ReturnType<typeof setTimeout> | undefined;
  let lastFrameAt = Date.now();
  let gapReported = false;
  try {
    while (true) {
      if (onGap && !gapReported) {
        const reportGap = () => {
          gapReported = true;
          onGap(Date.now() - lastFrameAt);
        };
        const remaining = 30_000 - (Date.now() - lastFrameAt);
        if (remaining <= 0) reportGap();
        else {
          gapTimer = setTimeout(reportGap, remaining);
          gapTimer.unref();
        }
      }
      const chunk = await reader.read();
      clearTimeout(gapTimer);
      buffer += chunk.done ? decoder.decode() + '\n\n' : decoder.decode(chunk.value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line === '') {
          const event = lines.join('\n');
          lines = [];
          size = 0;
          if (event !== '') {
            yield event;
            lastFrameAt = Date.now();
            gapReported = false;
          }
        } else if (line.startsWith('data:')) {
          size += line.length;
          if (size > MAX_EVENT) throw upstreamProtocolError();
          lines.push(line.slice(5).replace(/^ /, ''));
        }
        newline = buffer.indexOf('\n');
      }
      if (buffer.length + size > MAX_EVENT) throw upstreamProtocolError();
      if (chunk.done) return;
    }
  } finally {
    clearTimeout(gapTimer);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

interface ToolFragments {
  id: string;
  name: string;
  args: string[];
}

async function relayStream(
  upstream: Response,
  res: ServerResponse,
  signal: AbortSignal,
  model: string,
  id: string,
  onActivity?: () => void,
  onRepair?: () => void,
  onGap?: (gapMs: number) => void,
) {
  if (!upstream.body || !upstream.headers.get('content-type')?.includes('text/event-stream')) throw upstreamProtocolError();
  const emit = async (type: string, payload: Record<string, unknown> = {}) => {
    signal.throwIfAborted();
    if (!res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)) await once(res, 'drain', { signal });
  };
  let started = false;
  let index = 0;
  let block: 'thinking' | 'text' | undefined;
  const stopBlock = async () => {
    if (block === undefined) return;
    await emit('content_block_stop', { index });
    index += 1;
    block = undefined;
  };
  const emitText = async (type: 'thinking' | 'text', value: string) => {
    if (block !== type) {
      await stopBlock();
      await emit('content_block_start', { index, content_block: { type, [type]: '' } });
      block = type;
    }
    await emit('content_block_delta', { index, delta: { type: `${type}_delta`, [type]: value } });
  };
  let finish: string | undefined;
  let usage = usageOf(null);
  let argumentSize = 0;
  const tools = new Map<number, ToolFragments>();
  for await (const frame of eventData(upstream.body, onGap)) {
    if (frame === '[DONE]') break;
    const data = wireObject(JSON.parse(frame));
    if (data.error != null) throw upstreamProtocolError();
    if (data.usage != null) usage = usageOf(data.usage);
    const choiceValue = data.choices == null ? undefined : wireArray(data.choices)[0];
    if (choiceValue === undefined) continue;
    const choice = wireObject(choiceValue);
    const delta = wireObject(choice.delta ?? {});
    const reasoning = typeof delta.reasoning_content === 'string' && delta.reasoning_content !== ''
      ? delta.reasoning_content : delta.reasoning;
    const thinking = typeof reasoning === 'string' ? reasoning : '';
    const text = typeof delta.content === 'string' ? delta.content : '';
    const calls = delta.tool_calls === undefined ? [] : wireArray(delta.tool_calls);
    const reason = typeof choice.finish_reason === 'string' ? choice.finish_reason : '';
    if (!thinking && !text && calls.length === 0 && !reason) continue;
    onActivity?.();
    if (!started) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      await emit('message_start', { message: { ...messageHeader(data, model, id), content: [], stop_reason: null, usage } });
      started = true;
    }
    if (thinking) await emitText('thinking', thinking);
    if (text) await emitText('text', text);
    for (const value of calls) {
      const call = wireObject(value);
      const index = call.index;
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= 128) throw upstreamProtocolError();
      const entry = tools.get(index) ?? { id: '', name: '', args: [] };
      const fn = wireObject(call.function ?? {});
      if (typeof call.id === 'string') entry.id = call.id;
      if (typeof fn.name === 'string') entry.name += fn.name;
      if (typeof fn.arguments === 'string' && fn.arguments !== '') {
        argumentSize += fn.arguments.length;
        if (argumentSize > MAX_EVENT) throw upstreamProtocolError();
        entry.args.push(fn.arguments);
      }
      tools.set(index, entry);
    }
    if (reason) finish = reason;
  }
  if (!started || finish === undefined) throw upstreamProtocolError();
  await stopBlock();
  // OpenAI may interleave multiple parallel calls. Emit complete Anthropic blocks in index order.
  for (const [, tool] of [...tools].sort(([a], [b]) => a - b)) {
    const rawArgs = tool.args.join('').trim() || '{}';
    const partial_json = JSON.stringify(parseBridgeToolArgs(rawArgs, onRepair));
    await emit('content_block_start', { index, content_block: { type: 'tool_use', id: requiredString(tool.id), name: requiredString(tool.name), input: {} } });
    await emit('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json } });
    await emit('content_block_stop', { index });
    index += 1;
  }
  await emit('message_delta', { delta: { stop_reason: stopReason(finish, tools.size > 0), stop_sequence: null }, usage });
  await emit('message_stop');
  res.end();
}

function matchesSecret(value: string | undefined, secret: Buffer): boolean {
  if (value === undefined) return false;
  const bytes = Buffer.from(value);
  return bytes.length === secret.length && timingSafeEqual(bytes, secret);
}

async function requestBody(req: IncomingMessage, signal?: AbortSignal) {
  const abortError = () => (signal?.reason instanceof BridgeError
    ? signal.reason
    : new BridgeError(504, 'api_error', '요청 본문 수신 시간이 초과됐습니다.'));
  if (signal?.aborted) throw abortError();
  const onAbort = () => {
    if (!req.destroyed) req.destroy(abortError());
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (signal?.aborted) throw abortError();
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_REQUEST) throw new BridgeError(413, 'request_too_large', '요청 본문이 너무 큽니다.');
      chunks.push(bytes);
    }
    if (signal?.aborted) throw abortError();
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

function sendError(res: ServerResponse, error: BridgeError) {
  if (res.destroyed || res.writableEnded) return;
  const body = { type: 'error', error: { type: error.kind, message: error.message } };
  if (res.headersSent) res.end(`event: error\ndata: ${JSON.stringify(body)}\n\n`);
  else {
    res.writeHead(error.status, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
    res.end(JSON.stringify(body));
  }
}

function statusError(status: number): BridgeError {
  const types: Record<number, string> = { 400: 'invalid_request_error', 401: 'authentication_error',
    403: 'permission_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error' };
  return new BridgeError(status >= 400 && status <= 599 ? status : 502, types[status] ?? 'api_error', `공급자 요청 실패 (HTTP ${status}).`);
}

export async function startAnthropicOpenAiBridge(options: {
  readonly baseUrl: string; readonly apiKey: string; readonly model?: string; readonly timeoutMs?: number; readonly maxTotalMs?: number;
  readonly onTelemetry?: (event: DeepSeekTelemetryEvent) => void;
}) {
  const endpoint = secureEndpoint(`${options.baseUrl.replace(/\/+$/, '')}/chat/completions`);
  const localSecret = randomBytes(32).toString('base64url');
  const secret = Buffer.from(localSecret);
  const active = new Set<AbortController>();
  const idleMs = options.timeoutMs ?? 120_000;
  const maxTotalMs = options.maxTotalMs ?? Math.max(idleMs * 5, 600_000);
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const key = req.headers['x-api-key'];
    const bearer = req.headers.authorization;
    if (!matchesSecret(typeof key === 'string' ? key : undefined, secret)
        && !matchesSecret(bearer?.match(/^Bearer (.+)$/i)?.[1], secret)) {
      sendError(res, new BridgeError(401, 'authentication_error', '로컬 브리지 인증에 실패했습니다.'));
      return;
    }
    let pathname = '';
    try { pathname = new URL(req.url ?? '', 'http://127.0.0.1').pathname; } catch { pathname = ''; }
    if (req.method !== 'POST' || (pathname !== '/v1/messages' && pathname !== '/v1/messages/count_tokens')) {
      sendError(res, new BridgeError(404, 'not_found_error', '지원하지 않는 경로입니다.'));
      return;
    }

    if (pathname === '/v1/messages/count_tokens') {
      const controller = new AbortController();
      active.add(controller);
      const countTimer = setTimeout(
        () => controller.abort(new BridgeError(504, 'api_error', '요청 본문 수신 시간이 초과됐습니다.')),
        idleMs,
      );
      const closed = () => controller.abort();
      res.once('close', closed);
      try {
        let inputTokens: number;
        try { inputTokens = estimateAnthropicInputTokens(await requestBody(req, controller.signal)); }
        catch (error) { throw error instanceof BridgeError ? error : new BridgeError(400, 'invalid_request_error', '올바르지 않은 count_tokens 요청입니다.'); }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ input_tokens: inputTokens }));
      } catch (error) {
        const abort = controller.signal.reason;
        sendError(res, abort instanceof BridgeError ? abort : error instanceof BridgeError ? error : upstreamProtocolError());
      } finally {
        controller.abort();
        res.off('close', closed);
        clearTimeout(countTimer);
        active.delete(controller);
      }
      return;
    }

    const controller = new AbortController();
    active.add(controller);
    const timeoutError = () => new BridgeError(504, 'api_error', '공급자 응답 시간이 초과됐습니다.');
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const resetIdle = () => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(timeoutError()), idleMs);
    };
    resetIdle();
    const maxTimer = setTimeout(() => controller.abort(timeoutError()), maxTotalMs);
    const closed = () => controller.abort();
    res.once('close', closed);
    const requestId = randomUUID();
    const report = (event: DeepSeekTelemetryEvent) => publishDeepSeekTelemetry(options.onTelemetry, { ...event, requestId });
    let requestStarted: number | undefined;
    let repairs = 0;
    const onRepair = () => report({ type: 'bridge.args.repaired', repairs: ++repairs });
    try {
      let body: ReturnType<typeof toChatCompletion>;
      try { body = toChatCompletion(await requestBody(req, controller.signal), options.model); }
      catch (error) { throw error instanceof BridgeError ? error : new BridgeError(400, 'invalid_request_error', '지원하지 않거나 올바르지 않은 Messages 요청입니다.'); }
      requestStarted = Date.now();
      report({ type: 'bridge.request', reason: 'start' });
      const upstream = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      report({ type: 'bridge.request', status: upstream.status, elapsedMs: Date.now() - requestStarted });
      if (!upstream.ok) {
        void upstream.body?.cancel().catch(() => undefined);
        throw statusError(upstream.status);
      }
      const id = `msg_${randomUUID()}`;
      if (body.stream) await relayStream(upstream, res, controller.signal, body.model, id, resetIdle, onRepair,
        options.onTelemetry ? gapMs => report({ type: 'bridge.stream.gap', gapMs }) : undefined);
      else {
        const result = toAnthropicMessage(await upstream.json(), body.model, id, onRepair);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
      }
    } catch (error) {
      const abort = controller.signal.reason;
      const failure = abort instanceof BridgeError ? abort : error instanceof BridgeError ? error : upstreamProtocolError();
      report({ type: 'bridge.error', status: failure.status, reason: failure.kind,
        elapsedMs: requestStarted === undefined ? undefined : Date.now() - requestStarted });
      sendError(res, failure);
    } finally {
      controller.abort();
      res.off('close', closed);
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      active.delete(controller);
    }
  };
  const server = createServer((req, res) => { void handle(req, res); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('로컬 브리지 주소를 찾을 수 없습니다.');
  let closing: Promise<void> | undefined;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    localSecret,
    close: () => closing ??= new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      for (const controller of active) controller.abort();
      server.closeAllConnections();
    }),
  };
}
