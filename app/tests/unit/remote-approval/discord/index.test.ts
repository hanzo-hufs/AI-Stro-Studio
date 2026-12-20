/**
 * TASK-119 REQ-2·REQ-5·보안 1: 디스코드 원격 승인 조립(토큰 취급·연결 시작/중지·끝에서 끝까지 흐름·앱 연결 줄).
 * 토큰이 없으면 연결 시도조차 하지 않고, 있어도 설정이 꺼져 있으면 연결하지 않는다. 실제 디스코드에는 접속하지 않는다.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../../contracts/protocol-engine';
import type { RemoteApprovalStatusPayload } from '../../../../contracts/ipc-channels';
import { buildChildEnv } from '../../../../src/main/pty/env';
import { consumeRemoteApprovalToken, createRemoteApprovalService, type RemoteApprovalSettings } from '../../../../src/main/remote-approval';
import { DISCORD_TOKEN_ENV, createDiscordRemote, takeDiscordBotToken } from '../../../../src/main/remote-approval/discord';
import type { FetchLike } from '../../../../src/main/remote-approval/discord/rest';

const TOKEN = 'MTIzNDU2Nzg5MDEyMzQ1Njc4OQ.GabcDE.abcdefghijklmnopqrstuvwxyz0123456789';
const OWNER = '111122223333444455';
/** 컨펌 채널 ID(시험용 가짜 값, 설정값으로만 다룬다). */
const CHANNEL = '555566667777888899';
const T0 = 1_800_000_000_000;
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };

describe('토큰 취급(보안 1)', () => {
  it('환경 변수 이름은 AISTRO_DISCORD_BOT_TOKEN', () => { expect(DISCORD_TOKEN_ENV).toBe('AISTRO_DISCORD_BOT_TOKEN'); });

  it('토큰을 한 번 읽고 환경에서 지운다(자식 프로세스가 물려받지 못하게)', () => {
    const env: Record<string, string | undefined> = { [DISCORD_TOKEN_ENV]: `  ${TOKEN}\n`, PATH: 'C:\\Windows', Path: undefined };
    expect(takeDiscordBotToken(env)).toBe(TOKEN);
    expect(env[DISCORD_TOKEN_ENV]).toBeUndefined();
    expect(Object.keys(env)).not.toContain(DISCORD_TOKEN_ENV);
    expect(takeDiscordBotToken(env)).toBeNull();
    const child = buildChildEnv(env, [], 'win32');
    expect(JSON.stringify(child)).not.toContain(TOKEN);
    expect(Object.keys(child)).not.toContain(DISCORD_TOKEN_ENV);
  });

  it('없거나 모양이 이상하면 null(그래도 환경에서는 지운다)', () => {
    expect(takeDiscordBotToken({})).toBeNull();
    for (const bad of ['', '   ', 'short', 'has space inside the token value 1234567890', `"${TOKEN}"`, 'x'.repeat(500), 'tok\nen'.repeat(10)]) {
      const env: Record<string, string | undefined> = { [DISCORD_TOKEN_ENV]: bad };
      expect(takeDiscordBotToken(env), bad.slice(0, 20)).toBeNull();
      expect(env[DISCORD_TOKEN_ENV]).toBeUndefined();
    }
  });

  it('윈도우처럼 대소문자를 가리지 않는 환경 객체에서도 지운다', () => {
    const store = new Map<string, string>([[DISCORD_TOKEN_ENV, TOKEN]]);
    const env = new Proxy({} as Record<string, string | undefined>, {
      get: (_t, key) => (typeof key === 'string' ? store.get(key.toUpperCase()) : undefined),
      deleteProperty: (_t, key) => { if (typeof key === 'string') store.delete(key.toUpperCase()); return true; },
      has: (_t, key) => typeof key === 'string' && store.has(key.toUpperCase()),
      ownKeys: () => [...store.keys()],
      getOwnPropertyDescriptor: (_t, key) => (typeof key === 'string' && store.has(key.toUpperCase()) ? { value: store.get(key.toUpperCase()), enumerable: true, configurable: true } : undefined),
    });
    expect(takeDiscordBotToken(env)).toBe(TOKEN);
    expect(store.size).toBe(0);
  });
});

function setup(over: { token?: string | null; settings?: Partial<RemoteApprovalSettings> | null; fetchScript?: (url: string, init: { method: string; body?: string }) => { status: number; body?: unknown } | Error } = {}) {
  const clock = { now: T0 };
  const timers: { at: number; fn: () => void; cancelled: boolean }[] = [];
  const fetched: { url: string; method: string; body: string | undefined; headers: Record<string, string> }[] = [];
  const sockets: FakeWs[] = [];
  const errors: { scope: string; message: string }[] = [];
  const audits: Record<string, unknown>[] = [];
  const status: RemoteApprovalStatusPayload[] = [];
  const settings = { enabled: true, allowedUserIds: [OWNER], autoRejectMinutes: 30, channelId: CHANNEL, ...over.settings } as { -readonly [K in keyof RemoteApprovalSettings]: RemoteApprovalSettings[K] };
  const settingsFn = () => (over.settings === null ? undefined : settings);
  const schedule = (fn: () => void, ms: number) => { const timer = { at: clock.now + ms, fn, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; };
  const decided: string[] = [];
  const service = createRemoteApprovalService({
    settings: settingsFn, now: () => clock.now, schedule,
    decide: async (sessionId, approvalId, decision, token) => { decided.push(decision); return consumeRemoteApprovalToken(token, { sessionId, approvalId, decision }); },
    challenge: (payload) => { remote.noteChallenge(payload); },
    audit: () => undefined,
  });
  const fetch: FetchLike = async (url, init) => {
    fetched.push({ url, method: init.method, body: init.body, headers: { ...init.headers } });
    const scripted = over.fetchScript?.(url, init);
    if (scripted instanceof Error) throw scripted;
    const step = scripted ?? defaultReply(url);
    const text = step.body === undefined ? '' : JSON.stringify(step.body);
    return { status: step.status, ok: step.status < 300, headers: { get: () => null }, text: async () => text };
  };
  const remote = createDiscordRemote({
    token: over.token === undefined ? TOKEN : over.token,
    core: service,
    settings: settingsFn,
    audit: (record) => { audits.push({ ...record }); },
    onStatus: (payload) => { status.push(payload); },
    onError: (scope, error) => { errors.push({ scope, message: error instanceof Error ? error.message : String(error) }); },
    fetch,
    createWebSocket: (url) => { const ws = new FakeWs(url); sockets.push(ws); return ws; },
    setTimer: schedule,
    sleep: async () => undefined,
    now: () => clock.now,
    random: () => 1,
  });
  return { remote, service, fetched, sockets, errors, audits, settings, decided, clock, timers, status };
}

function defaultReply(url: string): { status: number; body?: unknown } {
  if (url.endsWith('/gateway/bot')) return { status: 200, body: { url: 'wss://gateway.discord.gg' } };
  if (url.endsWith('/users/@me/channels')) return { status: 500, body: { message: 'DM 열기는 더는 쓰지 않는다(TASK-134)' } };
  if (/\/channels\/555566667777888899\/messages$/.test(url)) return { status: 200, body: { id: 'MSG-1', channel_id: CHANNEL } };
  return { status: 204 };
}

class FakeWs {
  readonly sent: Record<string, unknown>[] = [];
  closedWith: number | null = null;
  private readonly listeners = new Map<string, ((event: { readonly data?: unknown; readonly code?: unknown }) => void)[]>();
  constructor(readonly url: string) {}
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close(code?: number): void { this.closedWith = code ?? 1000; }
  addEventListener(type: string, fn: (event: { readonly data?: unknown; readonly code?: unknown }) => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  frame(payload: Record<string, unknown>): void { for (const fn of this.listeners.get('message') ?? []) fn({ data: JSON.stringify(payload) }); }
  serverClose(code: number): void { for (const fn of this.listeners.get('close') ?? []) fn({ code }); }
}

describe('토큰이 없으면 연결 시도조차 하지 않는다', () => {
  it('sync·카드 보내기·알림 전달 모두 아무것도 하지 않고(네트워크·웹소켓·타이머 0) 오류도 내지 않는다', async () => {
    const h = setup({ token: null });
    expect(h.remote.active).toBe(false);
    h.remote.sync();
    expect(await h.remote.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발' })).toBe('inactive');
    h.remote.noteResolved('s1', 'card-1', 'user-click');
    h.remote.noteTurnEnded('s1');
    h.remote.noteSessionEnded('s1');
    h.remote.dispose();
    await flush();
    expect(h.fetched).toHaveLength(0);
    expect(h.sockets).toHaveLength(0);
    expect(h.timers).toHaveLength(0);
    expect(h.errors).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.remote.gatewayState()).toBe('disabled');
  });
});

describe('설정에 따라 연결하고 끊는다', () => {
  it('연결·재연결·중지 및 치명 상태를 토큰 원문 없이 알린다', async () => {
    const h = setup();
    const socket = await connectReady(h);
    socket.serverClose(1006);
    h.settings.enabled = false;
    h.remote.sync();
    expect(h.status.map(item => item.state)).toEqual(['connecting', 'connected', 'reconnecting', 'disabled']);
    expect(h.status.every(item => item.channelId === CHANNEL && item.hasToken)).toBe(true);
    expect(JSON.stringify(h.status)).not.toContain(TOKEN);
    const fatal = setup();
    (await connectReady(fatal)).serverClose(4004);
    expect(fatal.status.at(-1)?.state).toBe('fatal');
  });

  it('토큰이 있어도 설정이 꺼져 있거나 허용 계정이 없으면 연결하지 않는다', async () => {
    for (const settings of [{ enabled: false }, { allowedUserIds: [] as string[] }, null] as const) {
      const h = setup({ settings });
      h.remote.sync();
      await flush();
      expect(h.fetched, JSON.stringify(settings)).toHaveLength(0);
      expect(h.sockets).toHaveLength(0);
    }
  });

  it('켜져 있으면 게이트웨이 주소를 조회해 연결하고, 끄면 정상 코드로 닫는다. 동기화를 반복해도 연결은 하나', async () => {
    const h = setup();
    h.remote.sync();
    h.remote.sync();
    await flush();
    expect(h.fetched.filter((call) => call.url.endsWith('/gateway/bot'))).toHaveLength(1);
    expect(h.fetched[0]!.headers['Authorization']).toBe(`Bot ${TOKEN}`);
    expect(h.sockets).toHaveLength(1);
    h.settings.enabled = false;
    h.remote.sync();
    expect(h.sockets[0]!.closedWith).toBe(1000);
    expect(h.remote.gatewayState()).toBe('stopped');
    h.settings.enabled = true;
    h.remote.sync();
    await flush();
    expect(h.sockets).toHaveLength(2);
  });

  it('dispose하면 연결을 닫고 모든 타이머를 취소한다', async () => {
    const h = setup();
    h.remote.sync();
    await flush();
    h.sockets[0]!.frame({ op: 10, d: { heartbeat_interval: 40_000 } });
    expect(h.timers.some((timer) => !timer.cancelled)).toBe(true);
    h.remote.dispose();
    expect(h.sockets[0]!.closedWith).toBe(1000);
    expect(h.timers.every((timer) => timer.cancelled)).toBe(true);
  });
});

describe('끝에서 끝까지(가짜 게이트웨이 + 진짜 코어)', () => {
  it('카드 → DM → 거절 버튼 클릭(게이트웨이 INTERACTION_CREATE) → 코어 결정 → 메시지 갱신', async () => {
    const h = setup();
    h.remote.sync();
    await flush();
    const ws = h.sockets[0]!;
    ws.frame({ op: 10, d: { heartbeat_interval: 40_000 } });
    ws.frame({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess', resume_gateway_url: 'wss://gateway.discord.gg', user: { id: 'BOT' }, application: { id: 'APP-1' } } });
    expect(ws.sent[0]!['op']).toBe(2);
    expect(await h.remote.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발' })).toBe('sent');
    const sent = h.fetched.find((call) => /\/channels\/555566667777888899\/messages$/.test(call.url))!;
    const buttons = (JSON.parse(sent.body!) as { components: { components: { custom_id: string }[] }[] }).components[0]!.components;
    ws.frame({ op: 0, s: 2, t: 'INTERACTION_CREATE', d: {
      id: 'ix-1', application_id: 'APP-1', type: 3, token: 'itok', guild_id: '123123123123123123', member: { user: { id: OWNER } }, channel_id: CHANNEL, message: { id: 'MSG-1' },
      data: { custom_id: buttons[1]!.custom_id, component_type: 2 } } });
    await flush();
    expect(h.decided).toEqual(['deny']);
    const callback = h.fetched.find((call) => call.url.endsWith('/interactions/ix-1/itok/callback'))!;
    expect(JSON.parse(callback.body!)).toMatchObject({ type: 7 });
    expect(callback.headers['Authorization']).toBeUndefined();
  });

  it('컨펌 채널 ID가 없으면 연결은 해도 카드를 아무 데도 보내지 않고 코어도 열지 않는다(DM 폴백 없음, 앱 화면 카드는 그대로)', async () => {
    const h = setup({ settings: { channelId: undefined } });
    const open = vi.spyOn(h.service, 'open');
    h.remote.sync();
    await flush();
    const ws = h.sockets[0]!;
    ws.frame({ op: 10, d: { heartbeat_interval: 40_000 } });
    ws.frame({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess', resume_gateway_url: 'wss://gateway.discord.gg', user: { id: 'BOT' }, application: { id: 'APP-1' } } });
    expect(await h.remote.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발' })).toBe('disabled');
    expect(open).not.toHaveBeenCalled();
    expect(h.fetched.some((call) => /\/messages$/.test(call.url) || call.url.endsWith('/users/@me/channels'))).toBe(false);
  });

  it('게이트웨이가 아직 준비되지 않았으면 카드를 보내지 않고 코어도 열지 않는다(눌러도 받을 수 없는 버튼을 만들지 않는다)', async () => {
    const h = setup();
    const open = vi.spyOn(h.service, 'open');
    h.remote.sync();
    await flush();
    const result = await h.remote.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발' });
    expect(result).toBe('disconnected');
    expect(open).not.toHaveBeenCalled();
    expect(h.fetched.some((call) => /\/messages$/.test(call.url) || call.url.endsWith('/users/@me/channels'))).toBe(false);
    h.settings.enabled = false;
    expect(await h.remote.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발' })).toBe('disabled');
  });

  it('다른 앱의 상호작용은 코어에 닿지 않는다(READY의 앱 ID와 대조)', async () => {
    const h = setup();
    h.remote.sync();
    await flush();
    const ws = h.sockets[0]!;
    ws.frame({ op: 10, d: { heartbeat_interval: 40_000 } });
    ws.frame({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess', resume_gateway_url: 'wss://gateway.discord.gg', user: { id: 'BOT' }, application: { id: 'APP-1' } } });
    await h.remote.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발' });
    const sent = h.fetched.find((call) => /\/channels\/555566667777888899\/messages$/.test(call.url))!;
    const button = (JSON.parse(sent.body!) as { components: { components: { custom_id: string }[] }[] }).components[0]!.components[1]!;
    ws.frame({ op: 0, s: 2, t: 'INTERACTION_CREATE', d: {
      id: 'ix-2', application_id: 'APP-OTHER', type: 3, token: 'itok', guild_id: '123123123123123123', member: { user: { id: OWNER } }, channel_id: CHANNEL, message: { id: 'MSG-1' }, data: { custom_id: button.custom_id } } });
    await flush();
    expect(h.decided).toEqual([]);
  });
});

async function connectReady(h: ReturnType<typeof setup>): Promise<FakeWs> {
  h.remote.sync();
  await flush();
  const ws = h.sockets[0]!;
  ws.frame({ op: 10, d: { heartbeat_interval: 40_000 } });
  ws.frame({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess', resume_gateway_url: 'wss://gateway.discord.gg', user: { id: 'BOT' }, application: { id: 'APP-1' } } });
  return ws;
}
const offerInput = (detail = 'npm test') => ({ sessionId: 's1', event: cmdEvent(detail), actualReasons: ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발' });
const sentMessage = (h: ReturnType<typeof setup>): { content: string } => JSON.parse(h.fetched.find((call) => /\/channels\/555566667777888899\/messages$/.test(call.url))!.body!) as { content: string };
const turnStarted = () => ({ type: 'turn.started', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 'turn-1', origin: 'user' }) as never;
const webFetch = (type: 'tool.started' | 'tool.completed') => (type === 'tool.started'
  ? { type, sessionId: 's1', seq: 2, at: '2026-12-16T00:00:00.000Z', turnId: 'turn-1', toolCallId: 'c1', name: 'WebFetch', kind: 'fetch', paths: [] }
  : { type, sessionId: 's1', seq: 3, at: '2026-12-16T00:00:00.000Z', turnId: 'turn-1', toolCallId: 'c1', status: 'completed', output: 'page' }) as never;

describe('웹 결과가 들어온 턴은 코드가 필요하다(채팅 서비스의 오염 정보가 비공개라 같은 규칙으로 따로 추적)', () => {
  it('이벤트를 본 적 없는 세션은 알 수 없으므로 치명(코드 필요)으로 본다', async () => {
    const h = setup();
    await connectReady(h);
    expect(await h.remote.offerApproval(offerInput())).toBe('sent');
    expect(sentMessage(h).content).toContain('치명');
  });

  it('턴이 시작된 뒤 웹 도구가 없었으면 일반 카드, 웹 도구 결과가 들어온 뒤에는 치명 카드', async () => {
    const clean = setup();
    await connectReady(clean);
    clean.remote.observeEvent('s1', turnStarted(), () => 'claude');
    expect(await clean.remote.offerApproval(offerInput())).toBe('sent');
    expect(sentMessage(clean).content).toContain('일반');

    const tainted = setup();
    await connectReady(tainted);
    tainted.remote.observeEvent('s1', turnStarted(), () => 'claude');
    tainted.remote.observeEvent('s1', webFetch('tool.started'), () => 'claude');
    tainted.remote.observeEvent('s1', webFetch('tool.completed'), () => 'claude');
    expect(await tainted.remote.offerApproval(offerInput())).toBe('sent');
    expect(sentMessage(tainted).content).toContain('치명');
    expect(sentMessage(tainted).content).toContain('PC 화면에서 코드');
  });

  it('호출자가 오염 여부를 직접 주면 그 값을 쓴다', async () => {
    const h = setup();
    await connectReady(h);
    expect(await h.remote.offerApproval({ ...offerInput(), webTainted: false })).toBe('sent');
    expect(sentMessage(h).content).toContain('일반');
  });

  it('세션이 끝나면 추적을 지운다(그 뒤에는 알 수 없는 세션이라 치명으로 본다)', async () => {
    const h = setup();
    await connectReady(h);
    h.remote.observeEvent('s1', turnStarted(), () => 'claude');
    h.remote.observeEvent('s1', { type: 'session.exited', sessionId: 's1', seq: 9, at: '2026-12-16T00:00:00.000Z', reason: 'user', exitCode: 0, signal: null } as never, () => 'claude');
    expect(await h.remote.offerApproval(offerInput())).toBe('sent');
    expect(sentMessage(h).content).toContain('치명');
  });

  it('카드가 뜬 순간의 오염 여부를 쓴다: 그 뒤 턴이 끝나 추적이 지워져도 같다(보내기까지 비동기 틈이 있어도)', async () => {
    const h = setup();
    await connectReady(h);
    h.remote.observeEvent('s1', turnStarted(), () => 'claude');
    h.remote.observeEvent('s1', webFetch('tool.started'), () => 'claude');
    h.remote.observeEvent('s1', webFetch('tool.completed'), () => 'claude');
    h.remote.observeEvent('s1', { type: 'approval.requested', sessionId: 's1', seq: 4, at: '2026-12-16T00:00:00.000Z', turnId: 'turn-1', approvalId: 'card-1' } as never, () => 'claude');
    h.remote.observeEvent('s1', { type: 'turn.completed', sessionId: 's1', seq: 5, at: '2026-12-16T00:00:00.000Z', turnId: 'turn-1', stopReason: 'end_turn', usage: null } as never, () => 'claude');
    expect(await h.remote.offerApproval(offerInput())).toBe('sent');
    expect(sentMessage(h).content).toContain('치명');
  });

  it('추적 함수(cliOf)는 관련 있는 이벤트에서만 불린다', async () => {
    const h = setup();
    const cliOf = vi.fn(() => 'claude');
    h.remote.observeEvent('s1', { type: 'text.delta', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 't', messageId: 'm', delta: 'x' } as never, cliOf);
    expect(cliOf).not.toHaveBeenCalled();
    h.remote.observeEvent('s1', turnStarted(), cliOf);
    expect(cliOf).toHaveBeenCalledTimes(1);
  });
});

describe('연결이 끊기면 대기 요청을 닫는다(앱 카드가 자동 거절되지 않게)', () => {
  it('게이트웨이가 치명 종료되면 DM을 안내문으로 고치고 코어 요청을 닫는다', async () => {
    const h = setup();
    const ws = await connectReady(h);
    h.remote.observeEvent('s1', turnStarted(), () => 'claude');
    await h.remote.offerApproval(offerInput());
    expect(h.service.size()).toBe(1);
    ws.serverClose(4004);
    await flush();
    expect(h.service.size()).toBe(0);
    const edit = h.fetched.find((call) => call.method === 'PATCH')!;
    expect(JSON.parse(edit.body!).content).toContain('연결이 끊겨');
    expect(JSON.parse(edit.body!).components).toEqual([]);
  });

  it('설정을 꺼서 연결을 멈추면(중지)에도 같은 정리를 한다', async () => {
    const h = setup();
    await connectReady(h);
    h.remote.observeEvent('s1', turnStarted(), () => 'claude');
    await h.remote.offerApproval(offerInput());
    h.settings.enabled = false;
    h.remote.sync();
    await flush();
    expect(h.service.size()).toBe(0);
    expect(h.fetched.some((call) => call.method === 'PATCH')).toBe(true);
  });

  it('치명 종료는 설정을 다시 저장할 때(retryFatal)만 다시 시작한다. dispose 뒤에는 어떤 시작도 하지 않는다', async () => {
    const h = setup();
    const ws = await connectReady(h);
    ws.serverClose(4014); // 허용되지 않은 인텐트(봇 설정을 고치면 풀린다)
    await flush();
    expect(h.remote.gatewayState()).toBe('fatal');
    h.remote.sync();
    await flush();
    expect(h.sockets).toHaveLength(1);
    h.remote.sync({ retryFatal: true });
    await flush();
    expect(h.sockets).toHaveLength(2);
    h.remote.dispose();
    h.remote.sync({ retryFatal: true });
    await flush();
    expect(h.sockets).toHaveLength(2);
    expect(await h.remote.offerApproval(offerInput())).toBe('disabled');
  });

  it('재연결이 2분을 넘게 이어지면 닫고, 그 전에 다시 준비되면 닫지 않는다', async () => {
    const run = async (recoverBefore: boolean): Promise<number> => {
      const h = setup();
      const ws = await connectReady(h);
      h.remote.observeEvent('s1', turnStarted(), () => 'claude');
      await h.remote.offerApproval(offerInput());
      ws.serverClose(1006);
      await flush();
      if (recoverBefore) {
        h.clock.now += 1_000;
        for (const timer of h.timers) if (!timer.cancelled && timer.at <= h.clock.now) { timer.cancelled = true; timer.fn(); }
        await flush();
        const next = h.sockets[1]!;
        next.frame({ op: 10, d: { heartbeat_interval: 40_000 } });
        next.frame({ op: 0, s: 2, t: 'RESUMED', d: {} });
      }
      h.clock.now += 121_000;
      for (const timer of [...h.timers]) if (!timer.cancelled && timer.at <= h.clock.now && timer.at - 121_000 >= 0) { timer.cancelled = true; timer.fn(); }
      await flush();
      return h.service.size();
    };
    expect(await run(false)).toBe(0);
    expect(await run(true)).toBe(1);
  });

  it('재연결 중(일시 끊김)에는 닫지 않는다 — 재개되면 버튼이 다시 동작한다', async () => {
    const h = setup();
    const ws = await connectReady(h);
    h.remote.observeEvent('s1', turnStarted(), () => 'claude');
    await h.remote.offerApproval(offerInput());
    ws.serverClose(1006);
    await flush();
    expect(h.remote.gatewayState()).toBe('reconnecting');
    expect(h.service.size()).toBe(1);
  });
});

describe('토큰 비노출·오류 처리', () => {
  it('연결 실패 오류 문구에 토큰이 들어 있어도 보고에는 가려서 남고, 첫 실패만 보고한다', async () => {
    const h = setup();
    const sockets = h.sockets;
    const remote = createDiscordRemote({
      token: TOKEN, core: h.service, settings: () => h.settings, audit: () => undefined,
      onError: (scope, error) => { h.errors.push({ scope, message: error instanceof Error ? error.message : String(error) }); },
      fetch: async () => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify({ url: 'wss://gateway.discord.gg' }) }),
      createWebSocket: () => { throw new Error(`cannot open socket with ${TOKEN}`); },
      setTimer: (fn, ms) => { h.timers.push({ at: h.clock.now + ms, fn, cancelled: false }); return () => undefined; },
      sleep: async () => undefined, now: () => h.clock.now, random: () => 1,
    });
    remote.sync();
    await flush();
    expect(sockets).toHaveLength(0);
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]!.scope).toBe('remote.discord.connect');
    expect(h.errors[0]!.message).not.toContain(TOKEN);
    expect(h.errors[0]!.message).toContain('[token]');
  });

  it('연결 실패 보고는 첫 번째와 10번째마다만 남긴다(PC가 오프라인일 때 오류 기록이 부풀지 않게)', async () => {
    const h = setup();
    const remote = createDiscordRemote({
      token: TOKEN, core: h.service, settings: () => h.settings, audit: () => undefined,
      onError: (scope, error) => { h.errors.push({ scope, message: error instanceof Error ? error.message : String(error) }); },
      fetch: async () => ({ status: 503, ok: false, headers: { get: () => null }, text: async () => '' }),
      createWebSocket: () => { throw new Error('unused'); },
      setTimer: (fn, ms) => { const timer = { at: h.clock.now + ms, fn, cancelled: false }; h.timers.push(timer); return () => { timer.cancelled = true; }; },
      sleep: async () => undefined, now: () => h.clock.now, random: () => 1,
    });
    remote.sync();
    await flush();
    for (let i = 0; i < 12; i += 1) {
      const next = h.timers.filter((timer) => !timer.cancelled).at(-1);
      if (next === undefined) break;
      next.cancelled = true;
      next.fn();
      await flush();
    }
    expect(h.errors.map((entry) => entry.scope)).toEqual(['remote.discord.connect', 'remote.discord.connect']); // 1번째와 10번째
  });

  it('주소 조회가 401(토큰 거부)이면 다시 시도하지 않고 fatal로 멈추며 감사에 gateway-fatal을 남긴다', async () => {
    const h = setup({ fetchScript: (url) => (url.endsWith('/gateway/bot') ? { status: 401, body: { code: 0, message: '401: Unauthorized' } } : { status: 204 }) });
    h.remote.sync();
    await flush();
    expect(h.remote.gatewayState()).toBe('fatal');
    expect(h.audits.map((record) => record['reason'])).toEqual(['gateway-fatal']);
    expect(h.fetched.filter((call) => call.url.endsWith('/gateway/bot'))).toHaveLength(1);
    expect(h.timers.filter((timer) => !timer.cancelled)).toHaveLength(0);
    expect(JSON.stringify(h.errors)).not.toContain(TOKEN);
  });

  it('네트워크 오류 문구에 토큰이 들어 있어도 오류 보고·감사·검사 출력에는 없다', async () => {
    const h = setup({ fetchScript: () => new Error(`socket hang up Authorization: Bot ${TOKEN}`) });
    h.remote.sync();
    await flush();
    await vi.waitFor(() => { expect(h.timers.length).toBeGreaterThan(0); });
    const dump = JSON.stringify({ errors: h.errors, audits: h.audits }) + inspect(h.remote, { showHidden: true, depth: 6 });
    expect(dump).not.toContain(TOKEN);
    expect(JSON.stringify(h.remote)).not.toContain(TOKEN);
  });

  it('게이트웨이가 치명 종료(4004: 토큰 거부)되면 다시 시도하지 않고 감사에 gateway-fatal만 남긴다', async () => {
    const h = setup();
    h.remote.sync();
    await flush();
    h.sockets[0]!.frame({ op: 10, d: { heartbeat_interval: 40_000 } });
    h.sockets[0]!.serverClose(4004);
    await flush();
    expect(h.remote.gatewayState()).toBe('fatal');
    expect(h.audits).toEqual([{ kind: 'chat', at: new Date(T0).toISOString(), action: 'remote-transport', reason: 'gateway-fatal' }]);
    expect(h.sockets).toHaveLength(1);
    h.remote.sync(); // 설정이 그대로여도 치명 상태에서 폭주하지 않는다
    await flush();
    expect(h.sockets).toHaveLength(1);
  });
});

describe('앱 연결 줄(app-services)과 소스 경계', () => {
  const root = path.resolve(__dirname, '../../../../src/main');
  const appServices = readFileSync(path.join(root, 'ipc/app-services.ts'), 'utf8');

  it('토큰은 자식 환경을 만들기 전에 읽고 지운다', () => {
    const take = appServices.indexOf('takeDiscordBotToken(process.env)');
    const build = appServices.indexOf('buildChildEnv(process.env');
    expect(take).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(take);
  });

  it('카드 전달·해결·턴 종료·세션 종료·동기화·정리 연결이 모두 있다', () => {
    for (const call of ['discord.offerApproval(', 'discord.noteResolved(', 'discord.noteTurnEnded(', 'discord.noteSessionEnded(', 'discord.noteChallenge(', 'discord.sync()', 'discord.dispose()']) {
      expect(appServices, call).toContain(call);
    }
  });

  it('카드 전달은 날것의 사유 없이 `actualReasons`만 넘기고 `reasons:`를 직접 만들지 않는다', () => {
    const offer = appServices.slice(appServices.indexOf('discord.offerApproval('));
    expect(offer.slice(0, 600)).toContain('actualReasons');
    expect(offer.slice(0, 600)).not.toMatch(/\breasons:/);
  });

  it('환경 변수 이름 문자열은 디스코드 모듈 한 곳에만 있고, 디스코드 모듈에는 console·process.env 직접 읽기가 index 밖에 없다', () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        const text = readFileSync(full, 'utf8');
        const rel = path.relative(root, full).replace(/\\/g, '/');
        if (text.includes('AISTRO_DISCORD_BOT_TOKEN') && rel !== 'remote-approval/discord/index.ts') offenders.push(`env-name:${rel}`);
        if (rel.startsWith('remote-approval/discord/')) {
          if (/\bconsole\./.test(text)) offenders.push(`console:${rel}`);
          if (/process\.env/.test(text) && rel !== 'remote-approval/discord/index.ts') offenders.push(`process.env:${rel}`);
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});

function cmdEvent(detail: string): ApprovalRequestedEvent {
  return {
    type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 'turn-1', approvalId: 'card-1', toolCallId: null, toolName: 'Bash',
    kind: 'command', title: detail, detail, changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
  };
}
