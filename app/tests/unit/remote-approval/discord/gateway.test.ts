/**
 * TASK-119 REQ-2: 디스코드 게이트웨이(v10) 클라이언트. 가짜 웹소켓·가짜 타이머로 IDENTIFY·하트비트·RESUME·재연결·치명 종료 코드를 확인한다.
 * 실제 디스코드에는 접속하지 않는다.
 */
import { describe, expect, it, vi } from 'vitest';
import { createDiscordGateway, type WsLike } from '../../../../src/main/remote-approval/discord/gateway';

const TOKEN = 'MTIzNDU2Nzg5MDEyMzQ1Njc4OQ.GabcDE.abcdefghijklmnopqrstuvwxyz0123456789';
type Listener = (event: { readonly data?: unknown; readonly code?: unknown }) => void;

class FakeWs implements WsLike {
  readonly sent: Record<string, unknown>[] = [];
  closed: { code: number | undefined } | null = null;
  private readonly listeners = new Map<string, Listener[]>();
  constructor(readonly url: string) {}
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close(code?: number): void { this.closed = { code }; }
  addEventListener(type: string, fn: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  emit(type: string, event: { readonly data?: unknown; readonly code?: unknown } = {}): void { for (const fn of this.listeners.get(type) ?? []) fn(event); }
  frame(payload: Record<string, unknown>): void { this.emit('message', { data: JSON.stringify(payload) }); }
  serverClose(code: number): void { this.emit('close', { code }); }
}

interface Timer { readonly at: number; readonly fn: () => void; cancelled: boolean }

function setup(over: { random?: number; urls?: string[]; onInteraction?: (payload: unknown) => void; intents?: number } = {}) {
  const clock = { now: 0 };
  const timers: Timer[] = [];
  const sockets: FakeWs[] = [];
  const states: string[] = [];
  const interactions: unknown[] = [];
  const connectErrors: { error: unknown; consecutive: number }[] = [];
  const urls = [...(over.urls ?? ['wss://gateway.discord.gg'])];
  const getUrl = vi.fn(async () => urls[0]!);
  const gateway = createDiscordGateway({
    token: TOKEN,
    getUrl,
    createWebSocket: (url) => { const ws = new FakeWs(url); sockets.push(ws); return ws; },
    setTimer: (fn, ms) => { const timer: Timer = { at: clock.now + ms, fn, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; },
    random: () => over.random ?? 1,
    onInteraction: over.onInteraction ?? ((payload) => { interactions.push(payload); }),
    onState: (state) => { states.push(state); },
    onConnectError: (error, consecutive) => { connectErrors.push({ error, consecutive }); },
    ...(over.intents === undefined ? {} : { intents: over.intents }),
  });
  const advance = async (ms: number): Promise<void> => {
    clock.now += ms;
    for (const timer of [...timers].sort((a, b) => a.at - b.at)) if (!timer.cancelled && timer.at <= clock.now) { timer.cancelled = true; timer.fn(); }
    await flush();
  };
  const live = () => timers.filter((timer) => !timer.cancelled).length;
  return { gateway, getUrl, sockets, states, interactions, advance, live, clock, connectErrors };
}
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const hello = (ws: FakeWs, interval = 40_000): void => ws.frame({ op: 10, d: { heartbeat_interval: interval } });
const ready = (ws: FakeWs, over: Record<string, unknown> = {}): void => ws.frame({ op: 0, s: 1, t: 'READY', d: {
  session_id: 'sess-1', resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg', user: { id: 'BOT' }, application: { id: 'APP' }, ...over } });

async function connect(over: Parameters<typeof setup>[0] = {}) {
  const env = setup(over);
  env.gateway.start();
  await flush();
  return env;
}

describe('REQ-2 연결과 IDENTIFY', () => {
  it('주소를 조회한 뒤 v10·json으로 연결하고, 처음에는 연결 중 상태이다', async () => {
    const { sockets, states, getUrl } = await connect();
    expect(getUrl).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
    expect(states[0]).toBe('connecting');
  });

  it('Hello를 받으면 IDENTIFY를 보낸다(특권 인텐트 없음 — 기본 0)', async () => {
    const { sockets } = await connect();
    hello(sockets[0]!);
    expect(sockets[0]!.sent).toHaveLength(1);
    const identify = sockets[0]!.sent[0]!;
    expect(identify['op']).toBe(2);
    const d = identify['d'] as Record<string, unknown>;
    expect(d['token']).toBe(TOKEN);
    expect(d['intents']).toBe(0);
    expect(Object.keys(d['properties'] as object).sort()).toEqual(['browser', 'device', 'os']);
  });

  it('인텐트는 주입할 수 있다(DM 인텐트 4096) 하지만 특권 인텐트(1<<1, 1<<8, 1<<15)는 거부한다', async () => {
    const dm = await connect({ intents: 4096 });
    hello(dm.sockets[0]!);
    expect((dm.sockets[0]!.sent[0]!['d'] as Record<string, unknown>)['intents']).toBe(4096);
    for (const privileged of [1 << 1, 1 << 8, 1 << 15, (1 << 12) | (1 << 15)]) {
      expect(() => setup({ intents: privileged }), `${privileged}`).toThrow();
    }
  });

  it('READY: 세션을 저장하고 준비 상태가 되며 앱 ID·봇 ID를 알려 준다', async () => {
    const { sockets, gateway, states } = await connect();
    hello(sockets[0]!);
    ready(sockets[0]!);
    expect(gateway.state()).toBe('ready');
    expect(states).toContain('ready');
    expect(gateway.applicationId()).toBe('APP');
    expect(gateway.botUserId()).toBe('BOT');
  });
});

describe('REQ-2 하트비트', () => {
  it('첫 하트비트는 간격×난수 뒤, 이후 간격마다. d는 마지막 순서 번호(없으면 null)', async () => {
    const { sockets, advance } = await connect({ random: 0.5 });
    hello(sockets[0]!, 40_000);
    await advance(19_999);
    expect(sockets[0]!.sent.filter((frame) => frame['op'] === 1)).toHaveLength(0);
    await advance(1);
    expect(sockets[0]!.sent.filter((frame) => frame['op'] === 1)).toEqual([{ op: 1, d: null }]);
    sockets[0]!.frame({ op: 11 });
    ready(sockets[0]!); // s=1
    await advance(40_000);
    expect(sockets[0]!.sent.filter((frame) => frame['op'] === 1).at(-1)).toEqual({ op: 1, d: 1 });
  });

  it('서버가 하트비트를 요청(op 1)하면 즉시 보낸다', async () => {
    const { sockets } = await connect();
    hello(sockets[0]!);
    sockets[0]!.frame({ op: 1 });
    expect(sockets[0]!.sent.filter((frame) => frame['op'] === 1)).toHaveLength(1);
  });

  it('확인(ACK)이 없으면 연결을 끊고(1000·1001 아님) 같은 세션으로 재개한다', async () => {
    const { sockets, advance } = await connect({ random: 1 });
    hello(sockets[0]!, 10_000);
    ready(sockets[0]!);
    await advance(10_000); // 첫 하트비트
    await advance(10_000); // ACK 없이 다음 차례 → 좀비 연결
    expect(sockets[0]!.closed?.code).toBe(4000);
    await advance(1_000); // 재연결 대기(첫 시도 1초)
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.url).toBe('wss://gateway-us-east1-b.discord.gg/?v=10&encoding=json'); // resume_gateway_url
    hello(sockets[1]!);
    expect(sockets[1]!.sent[0]).toEqual({ op: 6, d: { token: TOKEN, session_id: 'sess-1', seq: 1 } });
  });

  it('ACK를 받으면 연결을 유지한다', async () => {
    const { sockets, advance } = await connect({ random: 1 });
    hello(sockets[0]!, 10_000);
    ready(sockets[0]!);
    for (let i = 0; i < 5; i += 1) { await advance(10_000); sockets[0]!.frame({ op: 11 }); }
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closed).toBeNull();
  });
});

describe('REQ-2 재연결·재개·무효 세션', () => {
  it('op 7(Reconnect) → 끊고 재개', async () => {
    const { sockets, advance } = await connect();
    hello(sockets[0]!);
    ready(sockets[0]!);
    sockets[0]!.frame({ op: 7, d: null });
    expect(sockets[0]!.closed?.code).toBe(4000);
    await advance(1_000);
    hello(sockets[1]!);
    expect(sockets[1]!.sent[0]!['op']).toBe(6);
  });

  it('op 9 d=true → 재개, d=false → 세션을 버리고 새로 IDENTIFY', async () => {
    const resumable = await connect();
    hello(resumable.sockets[0]!);
    ready(resumable.sockets[0]!);
    resumable.sockets[0]!.frame({ op: 9, d: true });
    await resumable.advance(5_000);
    hello(resumable.sockets[1]!);
    expect(resumable.sockets[1]!.sent[0]!['op']).toBe(6);

    const fresh = await connect();
    hello(fresh.sockets[0]!);
    ready(fresh.sockets[0]!);
    fresh.sockets[0]!.frame({ op: 9, d: false });
    await fresh.advance(5_000);
    hello(fresh.sockets[1]!);
    expect(fresh.sockets[1]!.sent[0]!['op']).toBe(2);
  });

  it('세션 없이 끊기면 IDENTIFY로, RESUMED를 받으면 준비 상태로 돌아간다', async () => {
    const { sockets, advance, gateway } = await connect();
    hello(sockets[0]!);
    sockets[0]!.serverClose(1006); // READY 전에 끊김
    await advance(1_000);
    hello(sockets[1]!);
    expect(sockets[1]!.sent[0]!['op']).toBe(2);
    ready(sockets[1]!);
    sockets[1]!.serverClose(4000);
    await advance(1_000);
    hello(sockets[2]!);
    expect(sockets[2]!.sent[0]!['op']).toBe(6);
    sockets[2]!.frame({ op: 0, s: 2, t: 'RESUMED', d: {} });
    expect(gateway.state()).toBe('ready');
  });

  it('치명 종료 코드(4004·4010·4011·4012·4013·4014)는 다시 연결하지 않고 fatal 상태가 된다', async () => {
    for (const code of [4004, 4010, 4011, 4012, 4013, 4014]) {
      const { sockets, gateway, advance, states, live } = await connect();
      hello(sockets[0]!);
      sockets[0]!.serverClose(code);
      await advance(120_000);
      expect(sockets, `${code}`).toHaveLength(1);
      expect(gateway.state()).toBe('fatal');
      expect(states.at(-1)).toBe('fatal');
      expect(live()).toBe(0);
    }
  });

  it('재개할 수 있는 코드(4000·4001·4002·4003·4005·4007·4008·4009)는 다시 연결한다', async () => {
    for (const code of [4000, 4001, 4002, 4003, 4005, 4007, 4008, 4009]) {
      const { sockets, advance } = await connect();
      hello(sockets[0]!);
      sockets[0]!.serverClose(code);
      await advance(1_000);
      expect(sockets, `${code}`).toHaveLength(2);
    }
  });

  it('재연결 폭주 방지: 연속 실패마다 대기가 1·2·4·8초…로 늘고 60초에서 멈춘다', async () => {
    const { sockets, advance } = await connect({ random: 1 });
    const waits = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000];
    for (const [index, wait] of waits.entries()) {
      sockets[index]!.serverClose(1006);
      await advance(wait - 1);
      expect(sockets, `${wait}ms 전`).toHaveLength(index + 1);
      await advance(1);
      expect(sockets, `${wait}ms 뒤`).toHaveLength(index + 2);
    }
  });

  it('난수가 낮으면 대기가 절반까지 줄지만 0이 되지는 않는다(지터)', async () => {
    const { sockets, advance } = await connect({ random: 0 });
    sockets[0]!.serverClose(1006);
    await advance(499);
    expect(sockets).toHaveLength(1);
    await advance(1);
    expect(sockets).toHaveLength(2);
  });

  it('준비 상태가 되면 대기 시간이 처음으로 돌아간다', async () => {
    const { sockets, advance } = await connect({ random: 1 });
    sockets[0]!.serverClose(1006);
    await advance(1_000);
    sockets[1]!.serverClose(1006);
    await advance(2_000);
    hello(sockets[2]!);
    ready(sockets[2]!);
    sockets[2]!.serverClose(1006);
    await advance(999);
    expect(sockets).toHaveLength(3);
    await advance(1);
    expect(sockets).toHaveLength(4);
  });

  it('Hello가 오지 않으면 연결을 끊고 다시 시도한다', async () => {
    const { sockets, advance } = await connect({ random: 1 });
    await advance(20_000);
    expect(sockets[0]!.closed).not.toBeNull();
    await advance(1_000);
    expect(sockets).toHaveLength(2);
  });

  it('주소 조회가 실패하면 같은 백오프로 다시 시도한다', async () => {
    const env = setup({ random: 1 });
    env.getUrl.mockRejectedValueOnce(new Error('network'));
    env.gateway.start();
    await flush();
    expect(env.sockets).toHaveLength(0);
    expect(env.gateway.state()).toBe('reconnecting');
    await env.advance(1_000);
    expect(env.sockets).toHaveLength(1);
  });

  it('주소 조회가 토큰 거부(401)이면 다시 시도하지 않고 fatal로 멈춘다(잘못된 토큰으로 서버를 계속 두드리지 않는다)', async () => {
    const env = setup();
    env.getUrl.mockRejectedValue(Object.assign(new Error('unauthorized'), { status: 401 }));
    env.gateway.start();
    await flush();
    await env.advance(300_000);
    expect(env.getUrl).toHaveBeenCalledTimes(1);
    expect(env.gateway.state()).toBe('fatal');
    expect(env.states.at(-1)).toBe('fatal');
    expect(env.live()).toBe(0);
    expect(env.connectErrors).toHaveLength(1);
  });

  it('403은 일시 차단일 수 있어 치명으로 보지 않고 백오프로 다시 시도한다', async () => {
    const env = setup({ random: 1 });
    env.getUrl.mockRejectedValueOnce(Object.assign(new Error('blocked'), { status: 403 }));
    env.gateway.start();
    await flush();
    expect(env.gateway.state()).toBe('reconnecting');
    await env.advance(1_000);
    expect(env.sockets).toHaveLength(1);
  });

  it('주소 조회가 stop() 뒤에 늦게 실패해도 다시 연결하지 않고 오류도 알리지 않는다', async () => {
    const env = setup();
    let fail!: (error: Error) => void;
    env.getUrl.mockImplementationOnce(() => new Promise<string>((_resolve, reject) => { fail = reject; }));
    env.gateway.start();
    env.gateway.stop();
    fail(new Error('late'));
    await flush();
    await env.advance(300_000);
    expect(env.sockets).toHaveLength(0);
    expect(env.connectErrors).toHaveLength(0);
    expect(env.gateway.state()).toBe('stopped');
  });

  it('Hello가 되풀이돼도 하트비트 타이머가 겹치지 않는다', async () => {
    const { sockets, advance } = await connect({ random: 1 });
    hello(sockets[0]!, 10_000);
    hello(sockets[0]!, 10_000);
    await advance(10_000);
    expect(sockets[0]!.sent.filter((frame) => frame['op'] === 1)).toHaveLength(1);
  });

  it('연결을 못 만들 때마다 연속 실패 횟수와 함께 알린다(조회 실패·웹소켓 생성 실패), 성공하면 다시 센다', async () => {
    const env = setup({ random: 1 });
    env.getUrl.mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new Error('network'));
    env.gateway.start();
    await flush();
    await env.advance(1_000);
    await env.advance(2_000);
    expect(env.connectErrors.map((entry) => entry.consecutive)).toEqual([1, 2]);
    expect(env.sockets).toHaveLength(1);
    const broken = setup({ random: 1 });
    const gatewayWithBadSocket = createDiscordGateway({
      token: TOKEN, getUrl: async () => 'wss://gateway.discord.gg', createWebSocket: () => { throw new Error('ws unavailable'); },
      setTimer: () => () => undefined, random: () => 1, onInteraction: () => undefined, onConnectError: (error, consecutive) => { broken.connectErrors.push({ error, consecutive }); },
    });
    gatewayWithBadSocket.start();
    await flush();
    expect(broken.connectErrors).toHaveLength(1);
    expect(gatewayWithBadSocket.state()).toBe('reconnecting');
  });

  it('4007·4009로 끊기면 세션을 버리고 새로 IDENTIFY한다(같은 RESUME을 되풀이하지 않는다)', async () => {
    for (const code of [4007, 4009]) {
      const { sockets, advance } = await connect();
      hello(sockets[0]!);
      ready(sockets[0]!);
      sockets[0]!.serverClose(code);
      await advance(1_000);
      hello(sockets[1]!);
      expect(sockets[1]!.sent[0]!['op'], `${code}`).toBe(2);
    }
  });

  it('잘못된 resume_gateway_url(디스코드 wss가 아님)은 쓰지 않고 처음 주소로 재개한다', async () => {
    const { sockets, advance } = await connect();
    hello(sockets[0]!);
    ready(sockets[0]!, { resume_gateway_url: 'wss://evil.example.com' });
    sockets[0]!.serverClose(4000);
    await advance(1_000);
    expect(sockets[1]!.url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');
  });
});

describe('REQ-2 이벤트 전달·입력 방어', () => {
  it('INTERACTION_CREATE를 그대로 전달하고, 처리기가 던져도 연결은 유지된다', async () => {
    const seen: unknown[] = [];
    const { sockets, gateway } = await connect({ onInteraction: (payload) => { seen.push(payload); throw new Error('handler bug'); } });
    hello(sockets[0]!);
    ready(sockets[0]!);
    sockets[0]!.frame({ op: 0, s: 2, t: 'INTERACTION_CREATE', d: { id: 'i-1', type: 3 } });
    sockets[0]!.frame({ op: 0, s: 3, t: 'INTERACTION_CREATE', d: { id: 'i-2', type: 3 } });
    expect(seen).toEqual([{ id: 'i-1', type: 3 }, { id: 'i-2', type: 3 }]);
    expect(gateway.state()).toBe('ready');
  });

  it('깨진 JSON·배열·너무 큰 프레임·binary는 무시한다', async () => {
    const { sockets, interactions, gateway } = await connect();
    hello(sockets[0]!);
    ready(sockets[0]!);
    sockets[0]!.emit('message', { data: '{not json' });
    sockets[0]!.emit('message', { data: '[1,2,3]' });
    sockets[0]!.emit('message', { data: 'x'.repeat(2_000_000) });
    sockets[0]!.emit('message', { data: new Uint8Array([1, 2, 3]) });
    sockets[0]!.frame({ op: 0, t: 'INTERACTION_CREATE', d: 'not-an-object' });
    expect(interactions).toEqual([]);
    expect(gateway.state()).toBe('ready');
  });

  it('이전 연결의 늦은 종료 이벤트는 새 연결을 건드리지 않는다', async () => {
    const { sockets, advance, gateway } = await connect();
    hello(sockets[0]!);
    sockets[0]!.serverClose(1006);
    await advance(1_000);
    hello(sockets[1]!);
    ready(sockets[1]!);
    sockets[0]!.serverClose(1006); // 낡은 소켓
    await advance(120_000);
    expect(sockets).toHaveLength(2);
    expect(gateway.state()).toBe('ready');
  });
});

describe('REQ-2 종료', () => {
  it('stop(): 정상 코드 1000으로 닫고 모든 타이머를 취소하며 다시 연결하지 않는다', async () => {
    const { sockets, gateway, advance, live, states } = await connect();
    hello(sockets[0]!);
    ready(sockets[0]!);
    gateway.stop();
    expect(sockets[0]!.closed?.code).toBe(1000);
    expect(live()).toBe(0);
    sockets[0]!.serverClose(1000);
    await advance(300_000);
    expect(sockets).toHaveLength(1);
    expect(gateway.state()).toBe('stopped');
    expect(states.at(-1)).toBe('stopped');
  });

  it('stop() 뒤 start()로 다시 시작할 수 있고, start()를 두 번 불러도 연결은 하나', async () => {
    const env = await connect();
    env.gateway.start();
    await flush();
    expect(env.sockets).toHaveLength(1);
    env.gateway.stop();
    env.gateway.start();
    await flush();
    expect(env.sockets).toHaveLength(2);
  });

  it('주소 조회 중에 stop()하면 연결하지 않는다', async () => {
    const env = setup();
    env.gateway.start();
    env.gateway.stop();
    await flush();
    expect(env.sockets).toHaveLength(0);
  });
});
