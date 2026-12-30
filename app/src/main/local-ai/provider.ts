import { isIP } from 'node:net';

/** V2-BE-04: 로컬 AI 응답 본문·SSE 줄 크기 상한. */
export const MAX_SSE_LINE_BYTES = 256 * 1024;
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const LOCAL_AI_RESPONSE_LIMIT_MESSAGE = '로컬 AI 응답 크기 상한을 초과했습니다.';

export interface LocalAiEndpoint {
  kind: 'ollama' | 'lmstudio' | 'openai-compatible';
  url: string;
  apiKey?: string;
}

export interface LocalAiRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LocalAiModel {
  id: string;
  size?: number;
  details?: unknown;
}

export interface LocalAiProbeResult {
  kind: LocalAiEndpoint['kind'];
  reachable: boolean;
  models: LocalAiModel[];
  error?: string;
}

export function validateLocalAiEndpoint(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('로컬 AI URL 형식이 올바르지 않습니다.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || /[?#]/.test(url.href)
    || url.username || url.password || /^[a-z]+:\/\/[^/]*@/i.test(rawUrl.trim())) {
    throw new Error('로컬 AI URL에 허용되지 않는 구성 요소가 있습니다.');
  }
  const host = url.hostname;
  const [first, second = 0] = host.split('.').map(Number);
  const privateIp = isIP(host) === 4 && (
    first === 10 || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
  );
  if (!privateIp && !['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
    throw new Error('로컬 AI 주소는 루프백 또는 RFC1918 사설 IP여야 합니다.');
  }
  return url;
}

export async function requestLocalAi(
  endpoint: LocalAiEndpoint, path: string, options: LocalAiRequestOptions, body?: unknown,
): Promise<Response> {
  const url = validateLocalAiEndpoint(endpoint.url);
  // Resolve localhost without consulting DNS or the hosts file.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  url.pathname = url.pathname.replace(/\/$/, '') + path;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 3000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const headers = new Headers();
  let response: Response;
  try {
    if (endpoint.apiKey) headers.set('Authorization', 'Bearer ' + endpoint.apiKey);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal,
    });
  } catch {
    signal.throwIfAborted();
    throw new Error('로컬 AI HTTP 요청이 실패했습니다.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('로컬 AI 서버 HTTP 상태 ' + response.status);
  }
  return response;
}

/** 응답 스트림을 바이트 상한 안에서만 읽는다(초과 시 reader.cancel() 후 예외). */
export async function readLocalAiResponseBytes(
  response: Response, maxBytes: number = MAX_RESPONSE_BYTES,
): Promise<Uint8Array> {
  const body = response.body;
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error(LOCAL_AI_RESPONSE_LIMIT_MESSAGE);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function listLocalAiModels(
  endpoint: LocalAiEndpoint, options: LocalAiRequestOptions = {},
): Promise<LocalAiProbeResult> {
  try {
    const ollama = endpoint.kind === 'ollama';
    const response = await requestLocalAi(endpoint, ollama ? '/api/tags' : '/v1/models', options);
    const raw = await readLocalAiResponseBytes(response);
    const payload = JSON.parse(new TextDecoder().decode(raw)) as { models?: unknown; data?: unknown };
    const entries = ollama ? payload.models : payload.data;
    if (!Array.isArray(entries)) throw new Error('모델 목록 형식 오류');
    const models: LocalAiModel[] = [];
    for (const item of entries) {
      const id: unknown = ollama ? item?.name : item?.id;
      if (typeof id !== 'string' || !id) continue;
      models.push(ollama ? {
        id, ...(typeof item.size === 'number' ? { size: item.size } : {}),
        ...(item.details === undefined ? {} : { details: item.details }),
      } : { id });
    }
    return { kind: endpoint.kind, reachable: true, models };
  } catch {
    return { kind: endpoint.kind, reachable: false, models: [], error: '로컬 AI 모델 목록을 가져오지 못했습니다.' };
  }
}

export function probeLocalAiServers(options: LocalAiRequestOptions & {
  endpoints?: readonly LocalAiEndpoint[];
} = {}): Promise<LocalAiProbeResult[]> {
  const endpoints = options.endpoints ?? [
    { kind: 'ollama', url: 'http://127.0.0.1:11434' },
    { kind: 'lmstudio', url: 'http://127.0.0.1:1234' },
  ];
  return Promise.all(endpoints.map(endpoint => listLocalAiModels(endpoint, options)));
}
