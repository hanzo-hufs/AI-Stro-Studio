/**
 * TASK-119 REQ-1: 디스코드 REST 클라이언트. 가짜 fetch로 요청 모양을 고정하고 429·5xx 재시도(백오프·Retry-After)·타임아웃·토큰 비노출을 확인한다.
 * 실제 디스코드에는 접속하지 않는다.
 */
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { DiscordRestError, createDiscordRest, type FetchLike } from '../../../../src/main/remote-approval/discord/rest';

const TOKEN = 'MTIzNDU2Nzg5MDEyMzQ1Njc4OQ.GabcDE.abcdefghijklmnopqrstuvwxyz0123456789';

interface Call { readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: string | undefined }
type Scripted = { readonly status: number; readonly body?: unknown; readonly headers?: Record<string, string> } | Error | 'hang';

function setup(script: readonly Scripted[], over: { maxRetries?: number; timeoutMs?: number } = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let index = 0;
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, method: init.method, headers: { ...init.headers }, body: init.body });
    const step = script[Math.min(index, script.length - 1)]!;
    index += 1;
    if (step === 'hang') return new Promise((_resolve, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
    if (step instanceof Error) return Promise.reject(step);
    const text = step.body === undefined ? '' : JSON.stringify(step.body);
    const headers = new Map(Object.entries(step.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return Promise.resolve({ status: step.status, ok: step.status >= 200 && step.status < 300, headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null }, text: async () => text });
  };
  const rest = createDiscordRest({ token: TOKEN, fetch, sleep: async (ms) => { sleeps.push(ms); }, ...over });
  return { rest, calls, sleeps };
}

describe('REQ-1 요청 모양', () => {
  it('게이트웨이 주소 조회: GET /gateway/bot, 봇 인증·User-Agent, wss 주소만 받는다', async () => {
    const { rest, calls } = setup([{ status: 200, body: { url: 'wss://gateway.discord.gg', shards: 1 } }]);
    await expect(rest.getGatewayUrl()).resolves.toBe('wss://gateway.discord.gg');
    expect(calls[0]).toMatchObject({ url: 'https://discord.com/api/v10/gateway/bot', method: 'GET' });
    expect(calls[0]!.headers['Authorization']).toBe(`Bot ${TOKEN}`);
    expect(calls[0]!.headers['User-Agent']).toMatch(/^DiscordBot \(/);
    const insecure = setup([{ status: 200, body: { url: 'ws://gateway.discord.gg' } }]);
    await expect(insecure.rest.getGatewayUrl()).rejects.toBeInstanceOf(DiscordRestError);
    const missing = setup([{ status: 200, body: {} }]);
    await expect(missing.rest.getGatewayUrl()).rejects.toBeInstanceOf(DiscordRestError);
  });

  it('DM 열기: POST /users/@me/channels {recipient_id}', async () => {
    const { rest, calls } = setup([{ status: 200, body: { id: '555', type: 1 } }]);
    await expect(rest.openDm('123')).resolves.toEqual({ id: '555' });
    expect(calls[0]).toMatchObject({ url: 'https://discord.com/api/v10/users/@me/channels', method: 'POST' });
    expect(JSON.parse(calls[0]!.body!)).toEqual({ recipient_id: '123' });
    expect(calls[0]!.headers['Content-Type']).toBe('application/json');
  });

  it('메시지 보내기·수정: POST /channels/{id}/messages · PATCH /channels/{id}/messages/{id}', async () => {
    const { rest, calls } = setup([{ status: 200, body: { id: 'm1', channel_id: 'c1' } }, { status: 200, body: { id: 'm1' } }]);
    await expect(rest.createMessage('c1', { content: '안녕' })).resolves.toEqual({ id: 'm1', channelId: 'c1' });
    await rest.editMessage('c1', 'm1', { content: '수정', components: [] });
    expect(calls[0]).toMatchObject({ url: 'https://discord.com/api/v10/channels/c1/messages', method: 'POST' });
    expect(calls[1]).toMatchObject({ url: 'https://discord.com/api/v10/channels/c1/messages/m1', method: 'PATCH' });
    expect(JSON.parse(calls[1]!.body!)).toEqual({ content: '수정', components: [] });
  });

  it('상호작용 응답: POST /interactions/{id}/{token}/callback, 봇 인증 헤더 없음, 204 성공', async () => {
    const { rest, calls } = setup([{ status: 204 }]);
    await rest.respondInteraction('i-1', 'itoken-1', { type: 7, data: { content: 'x' } });
    expect(calls[0]).toMatchObject({ url: 'https://discord.com/api/v10/interactions/i-1/itoken-1/callback', method: 'POST' });
    expect(calls[0]!.headers['Authorization']).toBeUndefined();
    expect(JSON.parse(calls[0]!.body!)).toEqual({ type: 7, data: { content: 'x' } });
  });

  it('ID가 경로를 바꾸지 못한다(슬래시·점·공백이 든 값은 거부)', async () => {
    const { rest, calls } = setup([{ status: 200, body: { id: '1' } }]);
    await expect(rest.createMessage('../users/@me', { content: 'x' })).rejects.toBeInstanceOf(DiscordRestError);
    await expect(rest.editMessage('c1', 'm/1', { content: 'x' })).rejects.toBeInstanceOf(DiscordRestError);
    await expect(rest.respondInteraction('i 1', 'tok', { type: 6 })).rejects.toBeInstanceOf(DiscordRestError);
    await expect(rest.respondInteraction('i1', 'to/k', { type: 6 })).rejects.toBeInstanceOf(DiscordRestError);
    expect(calls).toHaveLength(0);
  });
});

describe('REQ-1 재시도', () => {
  it('429: 본문 retry_after(초)만큼 기다렸다가 다시 보낸다', async () => {
    const { rest, calls, sleeps } = setup([{ status: 429, body: { retry_after: 1.5, global: false } }, { status: 200, body: { id: 'm' } }]);
    await rest.createMessage('c1', { content: 'x' });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1_500]);
  });

  it('429: Retry-After 헤더가 더 길면 그쪽을 따르고, 너무 길면 30초로 제한한다', async () => {
    const { rest, sleeps } = setup([{ status: 429, body: { retry_after: 0.5 }, headers: { 'Retry-After': '4' } }, { status: 429, body: { retry_after: 600 } }, { status: 200, body: { id: 'm' } }]);
    await rest.createMessage('c1', { content: 'x' });
    expect(sleeps).toEqual([4_000, 30_000]);
  });

  it('429가 계속되면 재시도 횟수(3회)까지만 하고 오류로 끝낸다', async () => {
    const { rest, calls } = setup([{ status: 429, body: { retry_after: 0.1 } }]);
    await expect(rest.createMessage('c1', { content: 'x' })).rejects.toMatchObject({ status: 429 });
    expect(calls).toHaveLength(4);
  });

  it('5xx: 0.5초·1초 백오프로 다시 시도하고 성공하면 끝낸다(다시 보내도 되는 호출)', async () => {
    const { rest, calls, sleeps } = setup([{ status: 502 }, { status: 503 }, { status: 200, body: { id: '9' } }]);
    await expect(rest.openDm('1')).resolves.toEqual({ id: '9' });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([500, 1_000]);
  });

  it('메시지 보내기는 5xx·네트워크 오류·타임아웃에서 다시 보내지 않는다(같은 카드가 DM으로 두 번 가지 않게). 429는 다시 보낸다', async () => {
    const serverError = setup([{ status: 502 }, { status: 200, body: { id: 'm', channel_id: 'c1' } }]);
    await expect(serverError.rest.createMessage('c1', { content: 'x' })).rejects.toMatchObject({ status: 502 });
    expect(serverError.calls).toHaveLength(1);
    const network = setup([new Error('ECONNRESET'), { status: 200, body: { id: 'm' } }]);
    await expect(network.rest.createMessage('c1', { content: 'x' })).rejects.toMatchObject({ status: 0, kind: 'network' });
    expect(network.calls).toHaveLength(1);
    const hung = setup(['hang', { status: 200, body: { id: 'm' } }], { timeoutMs: 15 });
    await expect(hung.rest.createMessage('c1', { content: 'x' })).rejects.toMatchObject({ status: 0, kind: 'timeout' });
    expect(hung.calls).toHaveLength(1);
    const limited = setup([{ status: 429, body: { retry_after: 0.2 } }, { status: 200, body: { id: 'm', channel_id: 'c1' } }]);
    await expect(limited.rest.createMessage('c1', { content: 'x' })).resolves.toEqual({ id: 'm', channelId: 'c1' });
    expect(limited.calls).toHaveLength(2);
  });

  it('응답 본문을 읽다 멈춰도 시간 제한으로 끊는다', async () => {
    const calls: number[] = [];
    const rest = createDiscordRest({
      token: TOKEN, sleep: async () => undefined, timeoutMs: 15, maxRetries: 0,
      fetch: async () => { calls.push(1); return { status: 200, ok: true, headers: { get: () => null }, text: () => new Promise<string>(() => undefined) }; },
    });
    await expect(rest.getGatewayUrl()).rejects.toMatchObject({ status: 0, kind: 'timeout' });
    expect(calls).toHaveLength(1);
  });

  it('게이트웨이 주소는 디스코드 도메인(*.discord.gg)의 wss만 받는다', async () => {
    for (const bad of ['wss://evil.example.com', 'wss://discord.gg.evil.com', 'wss://127.0.0.1', 'wss://localhost:8080', 'wss://x.discord.gg.evil.com']) {
      const { rest } = setup([{ status: 200, body: { url: bad } }]);
      await expect(rest.getGatewayUrl(), bad).rejects.toBeInstanceOf(DiscordRestError);
    }
    const ok = setup([{ status: 200, body: { url: 'wss://gateway-us-east1-b.discord.gg/' } }]);
    await expect(ok.rest.getGatewayUrl()).resolves.toBe('wss://gateway-us-east1-b.discord.gg');
  });

  it('5xx가 계속되면 재시도 상한 뒤 오류', async () => {
    const { rest, calls } = setup([{ status: 500 }]);
    await expect(rest.openDm('1')).rejects.toMatchObject({ status: 500 });
    expect(calls).toHaveLength(4);
  });

  it('네트워크 오류도 재시도하고, 끝까지 실패하면 status 0 오류', async () => {
    const { rest, calls } = setup([new Error('ECONNRESET'), { status: 200, body: { id: '9' } }]);
    await expect(rest.openDm('1')).resolves.toEqual({ id: '9' });
    expect(calls).toHaveLength(2);
    const dead = setup([new Error('ECONNRESET')]);
    await expect(dead.rest.openDm('1')).rejects.toMatchObject({ status: 0 });
  });

  it('타임아웃: 응답이 없으면 중단하고(재시도 포함) status 0 오류', async () => {
    const { rest, calls } = setup(['hang'], { timeoutMs: 15, maxRetries: 1 });
    await expect(rest.getGatewayUrl()).rejects.toMatchObject({ status: 0, kind: 'timeout' });
    expect(calls).toHaveLength(2);
  });

  it('상호작용 응답은 호출별 재시도 횟수를 줄일 수 있다(3초 마감 때문에)', async () => {
    const { rest, calls } = setup([{ status: 500 }, { status: 204 }]);
    await expect(rest.respondInteraction('i1', 'tok', { type: 6 }, { maxRetries: 0 })).rejects.toMatchObject({ status: 500 });
    expect(calls).toHaveLength(1);
  });

  it('400대 오류(429 제외)는 재시도하지 않고 디스코드 오류 코드만 담는다(본문 문장은 싣지 않는다)', async () => {
    const { rest, calls } = setup([{ status: 400, body: { code: 50035, message: 'Invalid Form Body: secret-looking text' } }]);
    const error = await rest.createMessage('c1', { content: 'x' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DiscordRestError);
    expect(error).toMatchObject({ status: 400, discordCode: 50035 });
    expect(String((error as Error).message)).not.toContain('secret-looking');
    expect(calls).toHaveLength(1);
    const missingUser = setup([{ status: 403, body: { code: 50007, message: 'Cannot send messages to this user' } }]);
    await expect(missingUser.rest.createMessage('c1', { content: 'x' })).rejects.toMatchObject({ status: 403, discordCode: 50007 });
  });

  it('401을 받으면 이후 호출은 서버에 보내지 않고 바로 거부한다(잘못된 요청 한도 보호)', async () => {
    const { rest, calls } = setup([{ status: 401, body: { code: 0, message: '401: Unauthorized' } }]);
    await expect(rest.openDm('1')).rejects.toMatchObject({ status: 401 });
    await expect(rest.openDm('1')).rejects.toMatchObject({ status: 401 });
    await expect(rest.createMessage('c1', { content: 'x' })).rejects.toMatchObject({ status: 401 });
    expect(calls).toHaveLength(1);
  });
});

describe('REQ-1 토큰 비노출', () => {
  it('오류 메시지·JSON·검사 출력 어디에도 토큰이 없다(네트워크 오류 문구에 토큰이 들어 있어도 가린다)', async () => {
    const leaky = new Error(`connect failed for Authorization: Bot ${TOKEN}`);
    const { rest } = setup([leaky]);
    const error = (await rest.openDm('1').catch((e: unknown) => e)) as Error;
    expect(String(error.message)).not.toContain(TOKEN);
    expect(JSON.stringify(error)).not.toContain(TOKEN);
    expect(inspect(error, { depth: 6 })).not.toContain(TOKEN);
    expect(inspect(rest, { showHidden: true, depth: 6 })).not.toContain(TOKEN);
    expect(JSON.stringify(rest)).not.toContain(TOKEN);
  });
});
