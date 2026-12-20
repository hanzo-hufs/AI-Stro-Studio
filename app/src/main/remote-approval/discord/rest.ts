/**
 * TASK-119 REQ-1: 디스코드 REST 클라이언트(새 의존성 없음 — Node 내장 `fetch`).
 * 확인한 공식 사실: 기준 주소 `https://discord.com/api/v10`, 인증 `Authorization: Bot <token>`, `User-Agent: DiscordBot ($url, $versionNumber)`,
 * 429 본문 `retry_after`(초)·`Retry-After` 헤더, 상호작용 응답 `POST /interactions/{id}/{token}/callback`(봇 인증 헤더 없이 토큰이 경로에 있음),
 * 잘못된 요청(401·403·429)이 1만 번/10분을 넘으면 차단된다고 하므로, 이 클라이언트는 401을 한 번 받으면 이후 인증 호출을 서버에 보내지 않는다(래치).
 * 오류 메시지는 상태·디스코드 오류 코드·경로 이름만 담는다(본문 문장·토큰·상호작용 토큰은 싣지 않는다).
 * 메시지 보내기(POST)는 네트워크 오류·타임아웃·5xx에서 다시 보내지 않는다(응답만 잃고 DM은 갔을 때 같은 카드가 두 번 가는 것을 막는다). 429는 만들어지지 않은 것이므로 다시 보낸다.
 */

export interface FetchInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal: AbortSignal;
}

export interface FetchResponseLike {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponseLike>;

export class DiscordRestError extends Error {
  readonly status: number;
  readonly discordCode: number | null;
  readonly kind: 'http' | 'network' | 'timeout' | 'invalid';
  constructor(message: string, status: number, discordCode: number | null = null, kind: 'http' | 'network' | 'timeout' | 'invalid' = 'http') {
    super(message);
    this.name = 'DiscordRestError';
    this.status = status;
    this.discordCode = discordCode;
    this.kind = kind;
  }
}

export interface RestOptions {
  readonly token: string;
  readonly fetch: FetchLike;
  readonly sleep: (ms: number) => Promise<void>;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly userAgent?: string;
}

export interface CallOptions {
  readonly maxRetries?: number;
  readonly timeoutMs?: number;
}

export interface MessageBody { readonly content?: string; readonly components?: readonly unknown[]; readonly allowed_mentions?: unknown }
export interface InteractionResponse { readonly type: number; readonly data?: unknown }

export interface DiscordRest {
  getGatewayUrl(): Promise<string>;
  openDm(userId: string): Promise<{ readonly id: string }>;
  createMessage(channelId: string, body: MessageBody): Promise<{ readonly id: string; readonly channelId: string }>;
  editMessage(channelId: string, messageId: string, body: MessageBody): Promise<void>;
  respondInteraction(interactionId: string, interactionToken: string, response: InteractionResponse, options?: CallOptions): Promise<void>;
}

const DEFAULT_BASE = 'https://discord.com/api/v10';
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 30_000;
const MAX_BACKOFF_MS = 5_000;
const SAFE_SEGMENT = /^[A-Za-z0-9_.-]{1,2048}$/;
const DOTS_ONLY = /^\.+$/;

/** 문자열에서 토큰 값을 가린다(방어: 하위 계층 오류 문구에 토큰이 들어 있을 때). */
export function maskSecrets(text: string, token: string): string {
  let out = text;
  if (token.length > 0) out = out.split(token).join('[token]');
  return out.replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}/g, '[token]');
}

function segment(value: string, what: string): string {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value) || DOTS_ONLY.test(value)) throw new DiscordRestError(`invalid ${what}`, 0, null, 'invalid');
  return value;
}

function parseJson(text: string): Record<string, unknown> | null {
  if (text.length === 0 || text.length > 1_000_000) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createDiscordRest(options: RestOptions): DiscordRest {
  const { token } = options;
  const base = options.baseUrl ?? DEFAULT_BASE;
  const userAgent = options.userAgent ?? 'DiscordBot (https://aistro.invalid, 1.0)';
  let authFailed = false;

  /** `repeatable`이 false이면(메시지 보내기 등) 네트워크 오류·타임아웃·5xx는 재시도하지 않는다. */
  async function request(method: string, route: string, path: string, body: unknown, auth: boolean, call: CallOptions = {}, repeatable = true): Promise<Record<string, unknown> | null> {
    if (auth && authFailed) throw new DiscordRestError(`${method} ${route}: unauthorized (blocked after 401)`, 401);
    const retries = call.maxRetries ?? options.maxRetries ?? DEFAULT_RETRIES;
    const timeoutMs = call.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const headers: Record<string, string> = { 'User-Agent': userAgent };
    if (auth) headers['Authorization'] = `Bot ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const payload = body === undefined ? undefined : JSON.stringify(body);

    for (let attempt = 0; ; attempt += 1) {
      const last = attempt >= retries;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: FetchResponseLike;
      let text = '';
      try {
        // 시간 제한은 본문을 다 읽을 때까지 유지한다(헤더만 보내고 멈추는 서버에 매달리지 않게).
        const aborted = new Promise<never>((_resolve, reject) => { controller.signal.addEventListener('abort', () => { reject(new Error('aborted')); }); });
        void aborted.catch(() => undefined);
        response = await Promise.race([options.fetch(`${base}${path}`, { method, headers, ...(payload === undefined ? {} : { body: payload }), signal: controller.signal }), aborted]);
        try { text = await Promise.race([response.text(), aborted]); } catch { if (controller.signal.aborted) throw new Error('aborted'); text = ''; }
      } catch {
        clearTimeout(timer);
        const timedOut = controller.signal.aborted;
        if (last || !repeatable) throw new DiscordRestError(`${method} ${route}: ${timedOut ? 'timeout' : 'network error'}`, 0, null, timedOut ? 'timeout' : 'network');
        await options.sleep(Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt));
        continue;
      }
      clearTimeout(timer);
      const json = parseJson(text);
      const { status } = response;
      if (status >= 200 && status < 300) return json;
      const discordCode = typeof json?.['code'] === 'number' ? (json['code']) : null;
      if (status === 401 && auth) authFailed = true;
      if (status === 429) {
        if (last) throw new DiscordRestError(`${method} ${route}: rate limited (429)`, 429, discordCode);
        const body429 = typeof json?.['retry_after'] === 'number' ? json['retry_after'] * 1000 : 0;
        const header = Number(response.headers.get('Retry-After'));
        const headerMs = Number.isFinite(header) && header > 0 ? header * 1000 : 0;
        await options.sleep(Math.min(MAX_RETRY_WAIT_MS, Math.max(body429, headerMs, 100)));
        continue;
      }
      if (status >= 500 && !last && repeatable) { await options.sleep(Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt)); continue; }
      throw new DiscordRestError(`${method} ${route}: HTTP ${status}${discordCode === null ? '' : ` (code ${discordCode})`}`, status, discordCode);
    }
  }

  const rest: DiscordRest = {
    async getGatewayUrl() {
      const json = await request('GET', '/gateway/bot', '/gateway/bot', undefined, true);
      const url = json?.['url'];
      if (typeof url !== 'string' || !/^wss:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.discord\.gg\/?$/.test(url)) throw new DiscordRestError('GET /gateway/bot: invalid gateway url', 0, null, 'invalid');
      return url.replace(/\/$/, '');
    },
    async openDm(userId) {
      const json = await request('POST', '/users/@me/channels', '/users/@me/channels', { recipient_id: segment(userId, 'user id') }, true);
      const id = json?.['id'];
      if (typeof id !== 'string' || !SAFE_SEGMENT.test(id)) throw new DiscordRestError('POST /users/@me/channels: invalid response', 0, null, 'invalid');
      return { id };
    },
    async createMessage(channelId, body) {
      const channel = segment(channelId, 'channel id');
      const json = await request('POST', '/channels/{id}/messages', `/channels/${channel}/messages`, body, true, {}, false);
      const id = json?.['id'];
      if (typeof id !== 'string' || !SAFE_SEGMENT.test(id)) throw new DiscordRestError('POST /channels/{id}/messages: invalid response', 0, null, 'invalid');
      return { id, channelId: typeof json?.['channel_id'] === 'string' ? json['channel_id'] : channel };
    },
    async editMessage(channelId, messageId, body) {
      await request('PATCH', '/channels/{id}/messages/{id}', `/channels/${segment(channelId, 'channel id')}/messages/${segment(messageId, 'message id')}`, body, true);
    },
    async respondInteraction(interactionId, interactionToken, response, call) {
      await request('POST', '/interactions/{id}/{token}/callback', `/interactions/${segment(interactionId, 'interaction id')}/${segment(interactionToken, 'interaction token')}/callback`, response, false, call);
    },
  };
  // 클로저에만 토큰을 두고 열거 가능한 속성에는 두지 않는다(검사·직렬화로 새지 않게).
  return Object.freeze(rest);
}
