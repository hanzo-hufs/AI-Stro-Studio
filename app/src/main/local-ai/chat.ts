import {
  LOCAL_AI_RESPONSE_LIMIT_MESSAGE, MAX_RESPONSE_BYTES, MAX_SSE_LINE_BYTES, readLocalAiResponseBytes,
  requestLocalAi, type LocalAiEndpoint, type LocalAiRequestOptions,
} from './provider.js';

export const MAX_TOOL_CALLS = 64;

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ChatTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
  };
}

interface ToolFragment {
  index?: number;
  id?: string;
  function?: Partial<ToolCall['function']>;
}

interface Reply {
  content?: string | null;
  tool_calls?: ToolFragment[];
}

interface Completion {
  choices?: { delta?: Reply; message?: Reply }[];
  error?: unknown;
}

async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) throw new Error(LOCAL_AI_RESPONSE_LIMIT_MESSAGE);
      }
      buffer += decoder.decode(value, { stream: !done });
      if (Buffer.byteLength(buffer, 'utf8') > MAX_SSE_LINE_BYTES) throw new Error('로컬 AI 스트림 줄 길이 상한을 초과했습니다.');
      if (done) buffer += '\n\n';
      let end = buffer.indexOf('\n');
      while (end >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (Buffer.byteLength(line, 'utf8') > MAX_SSE_LINE_BYTES) throw new Error('로컬 AI 스트림 줄 길이 상한을 초과했습니다.');
        if (!line && data.length) {
          yield data.join('\n');
          data = [];
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''));
        }
        end = buffer.indexOf('\n');
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function completeChat(
  endpoint: LocalAiEndpoint, model: string, messages: ChatMessage[], options: LocalAiRequestOptions,
  tools?: ChatTool[], onDelta?: (text: string) => void,
): Promise<ChatMessage> {
  const response = await requestLocalAi(endpoint, '/v1/chat/completions', options, {
    model, messages, stream: true, ...(tools ? { tools } : {}),
  });
  let content = '';
  let received = false;
  const calls = new Map<number, ToolCall>();
  const append = (reply?: Reply) => {
    if (!reply) return;
    received = true;
    if (typeof reply.content === 'string' && reply.content) {
      content += reply.content;
      onDelta?.(reply.content);
    }
    for (const [position, fragment] of (reply.tool_calls ?? []).entries()) {
      const index = fragment.index ?? position;
      if (!calls.has(index) && calls.size >= MAX_TOOL_CALLS) throw new Error('로컬 AI 도구 호출 상한을 초과했습니다.');
      const call = calls.get(index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
      call.id += fragment.id ?? '';
      call.function.name += fragment.function?.name ?? '';
      call.function.arguments += fragment.function?.arguments ?? '';
      calls.set(index, call);
    }
  };
  try {
    if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
      for await (const data of events(response.body)) {
        if (data === '[DONE]') break;
        const packet: Completion = JSON.parse(data);
        if (packet.error) throw new Error();
        append(packet.choices?.[0]?.delta);
      }
    } else {
      const raw = await readLocalAiResponseBytes(response);
      const packet = JSON.parse(new TextDecoder().decode(raw)) as Completion;
      if (packet.error) throw new Error();
      append(packet.choices?.[0]?.message);
    }
    options.signal?.throwIfAborted();
    if (!received) throw new Error();
    const toolCalls = [...calls].sort(([a], [b]) => a - b).map(([, call]) => call);
    if (toolCalls.some(call => !call.id || !call.function.name)) throw new Error();
    return { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
  } catch {
    options.signal?.throwIfAborted();
    throw new Error('로컬 AI 응답 처리에 실패했습니다.');
  }
}
