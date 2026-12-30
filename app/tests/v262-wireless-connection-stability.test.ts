/**
 * TASK-722: 이중 NAT·WebView 절전에서 무선 WebSocket이 스스로 끊기지 않는지 검증한다.
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRemoteHostServer,
  signRemoteRequest,
} from '../src/main/remote-host/index';
import {
  MAX_RECONNECT_ATTEMPTS,
  createRemoteAistroBridge,
  type RemoteWebSocketLike,
} from '../src/renderer/remote/remote-bridge';
import type { ResolvedEndpoint } from '../src/renderer/remote/endpoint-resolver';

const DEVICE_SECRET = '0123456789abcdef0123456789abcdef';
const ACCESS_TOKEN = 'access-token-1';
const LAN_URL = 'http://192.168.0.24:48712';
const CF_URL = 'https://live-tunnel.trycloudflare.com';
const LAN_EP: ResolvedEndpoint = { url: LAN_URL, mode: 'lan', latencyMs: 4 };
const CF_EP: ResolvedEndpoint = { url: CF_URL, mode: 'quick-tunnel', latencyMs: 80 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ticketFetch(): typeof fetch {
  return async () => Response.json({ ticket: 'ws-ticket' });
}

type FakeSocket = ReturnType<typeof makeSocket>;

function makeSocket() {
  const socket = Object.assign(new EventTarget(), {
    readyState: 0,
    send: vi.fn<RemoteWebSocketLike['send']>(),
    close: vi.fn<RemoteWebSocketLike['close']>(),
  });
  return socket satisfies RemoteWebSocketLike;
}

function emitData(socket: EventTarget, payload: unknown): void {
  socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) }));
}

type BridgeOptions = Parameters<typeof createRemoteAistroBridge>[0];

function bridgeAuth(extra: Pick<BridgeOptions, 'getEndpoint'> & Partial<BridgeOptions>): BridgeOptions {
  return {
    deviceId: 'dev-1',
    signRequest: async () => 'sig',
    getAccessToken: async () => 'tok',
    onAuthExpired: async () => false,
    onTotpPrompt: async () => null,
    fetchImpl: ticketFetch(),
    wsAuthMode: 'ticket' as const,
    initialReconnectDelayMs: 10,
    maxReconnectDelayMs: 10,
    jitterMaxMs: 0,
    randomUnit: () => 0,
    ...extra,
  };
}

describe('server.ts WebSocket KeepAlive', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) await cleanup();
    }
  });

  it('업그레이드 직후 TCP 옵션을 걸고 RFC 6455 Ping을 보내며 close에서 타이머를 지운다', async () => {
    const setTimeoutSpy = vi.spyOn(net.Socket.prototype, 'setTimeout');
    const setNoDelaySpy = vi.spyOn(net.Socket.prototype, 'setNoDelay');
    const setKeepAliveSpy = vi.spyOn(net.Socket.prototype, 'setKeepAlive');
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

    const handle = createRemoteHostServer({
      hostId: 'host-722',
      version: '2.0.0',
      resolveDeviceSecret: () => DEVICE_SECRET,
      exchangePairing: async () => null,
      refreshAccessToken: async () => null,
      verifyAccessToken: async (token) => token === ACCESS_TOKEN,
      verifyTotp: async () => false,
      invoke: async () => null,
      send: async () => undefined,
      wsPingIntervalMs: 40,
    });
    const address = await handle.start();
    const chunks: Buffer[] = [];
    const socket = await upgrade(address.port, chunks);
    cleanups.push(async () => {
      socket.destroy();
      await handle.close();
    });

    expect(setTimeoutSpy).toHaveBeenCalledWith(0);
    expect(setNoDelaySpy).toHaveBeenCalledWith(true);
    expect(setKeepAliveSpy).toHaveBeenCalledWith(true, 15_000);

    const pingIndex = setIntervalSpy.mock.calls.findIndex((call) => call[1] === 40);
    expect(pingIndex).toBeGreaterThanOrEqual(0);
    const pingTimer = setIntervalSpy.mock.results[pingIndex]?.value;
    await waitFor(() => parseFrames(Buffer.concat(chunks)).some((frame) => frame.opcode === 0x9 && frame.payload.length === 0));

    socket.write(maskFrame(0xa, Buffer.alloc(0)));
    socket.write(maskFrame(0x1, Buffer.from(JSON.stringify({ type: 'ping', ts: 7 }), 'utf8')));
    await waitFor(() => parseFrames(Buffer.concat(chunks)).some((frame) => {
      if (frame.opcode !== 0x1) return false;
      const parsed = JSON.parse(frame.payload.toString('utf8')) as { type?: string; ts?: number };
      return parsed.type === 'pong' && parsed.ts === 7;
    }));
    expect(socket.destroyed).toBe(false);

    const pingsBeforeClose = parseFrames(Buffer.concat(chunks)).filter((frame) => frame.opcode === 0x9).length;
    await handle.close();
    expect(clearIntervalSpy).toHaveBeenCalledWith(pingTimer);
    await delay(120);
    expect(parseFrames(Buffer.concat(chunks)).filter((frame) => frame.opcode === 0x9)).toHaveLength(pingsBeforeClose);
  });
});

describe('remote-bridge.ts 무선 하트비트와 자동 복구', () => {
  it('chat:event가 오면 하트비트 오탐으로 4001을 보내지 않는다', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const bridge = createRemoteAistroBridge(bridgeAuth({
      getEndpoint: async () => CF_EP,
      createWebSocket: () => {
        const socket = makeSocket();
        sockets.push(socket);
        return socket;
      },
      heartbeatIntervalMs: 100,
      pongTimeoutMs: 40,
    }));
    await bridge.connect();
    const socket = sockets[0]!;
    socket.readyState = 1;
    socket.dispatchEvent(new Event('open'));

    for (let i = 0; i < 8; i += 1) {
      await vi.advanceTimersByTimeAsync(100);
      emitData(socket, { channel: 'chat:event', seq: i + 1, payload: { events: [] } });
    }
    expect(socket.close).not.toHaveBeenCalledWith(4001, 'heartbeat-timeout');
    expect(bridge.getConnectionState().status).toBe('connected');
    bridge.disconnect();
  });

  it('pong이 없는 하트비트는 3회 실패 뒤에만 4001로 끊는다', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    const bridge = createRemoteAistroBridge(bridgeAuth({
      getEndpoint: async () => CF_EP,
      createWebSocket: () => {
        const socket = makeSocket();
        sockets.push(socket);
        return socket;
      },
      heartbeatIntervalMs: 100,
      pongTimeoutMs: 40,
    }));
    await bridge.connect();
    const socket = sockets[0]!;
    socket.readyState = 1;
    socket.dispatchEvent(new Event('open'));

    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(40);
    expect(socket.close).not.toHaveBeenCalledWith(4001, 'heartbeat-timeout');
    await vi.advanceTimersByTimeAsync(60);
    await vi.advanceTimersByTimeAsync(40);
    expect(socket.close).not.toHaveBeenCalledWith(4001, 'heartbeat-timeout');
    await vi.advanceTimersByTimeAsync(60);
    await vi.advanceTimersByTimeAsync(40);
    expect(socket.close).toHaveBeenCalledWith(4001, 'heartbeat-timeout');
    bridge.disconnect();
  });

  it('화면 복귀 프로브 중 chat:event는 4002를 막는다', async () => {
    vi.useFakeTimers();
    const browser = new EventTarget();
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', browser);
    vi.stubGlobal('document', document);
    const socket = makeSocket();
    const bridge = createRemoteAistroBridge(bridgeAuth({
      getEndpoint: async () => CF_EP,
      createWebSocket: () => socket,
      reconnectOnResume: true,
      resumePingTimeoutMs: 50,
      heartbeatIntervalMs: 60_000,
    }));
    await bridge.connect();
    socket.readyState = 1;
    socket.dispatchEvent(new Event('open'));
    document.dispatchEvent(new Event('visibilitychange'));
    emitData(socket, { channel: 'chat:event', seq: 1, payload: { events: [] } });
    await vi.advanceTimersByTimeAsync(50);
    expect(socket.close).not.toHaveBeenCalledWith(4002, 'resume-liveness-failed');
    expect(bridge.getConnectionState().status).toBe('connected');
    bridge.disconnect();
  });

  it('LAN 쿨다운은 120초, 300초, 900초로 늘고 online에서 1회차로 초기화된다', async () => {
    vi.useFakeTimers();
    let clock = 5_000_000;
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }));
    const harness = lanHarness(() => clock, {
      reconnectOnResume: true,
      maxReconnectAttempts: 80,
      lanUnstableCooldownMs: 120_000,
    });
    const { bridge, closeOnce, mode } = harness;
    await bridge.connect();
    harness.openFirst();

    const firstStrikeAt = clock;
    await closeOnce();
    expect(mode()).toBe('quick-tunnel');
    clock = firstStrikeAt + 119_000;
    await harness.resolveFresh();
    expect(mode()).toBe('quick-tunnel');
    clock = firstStrikeAt + 121_000;
    await harness.resolveFresh();
    expect(mode()).toBe('lan');

    const secondStrikeAt = clock;
    await closeOnce();
    expect(mode()).toBe('quick-tunnel');
    clock = secondStrikeAt + 299_000;
    await harness.resolveFresh();
    expect(mode()).toBe('quick-tunnel');
    clock = secondStrikeAt + 301_000;
    await harness.resolveFresh();
    expect(mode()).toBe('lan');

    const thirdStrikeAt = clock;
    await closeOnce();
    expect(mode()).toBe('quick-tunnel');
    clock = thirdStrikeAt + 899_000;
    await harness.resolveFresh();
    expect(mode()).toBe('quick-tunnel');
    clock = thirdStrikeAt + 901_000;
    await harness.resolveFresh();
    expect(mode()).toBe('lan');

    await closeOnce();
    expect(mode()).toBe('quick-tunnel');
    browser.dispatchEvent(new Event('online'));
    await harness.resolveFresh();
    expect(mode()).toBe('lan');
    const resetAt = clock;
    await closeOnce();
    expect(mode()).toBe('quick-tunnel');
    clock = resetAt + 119_000;
    await harness.resolveFresh();
    expect(mode()).toBe('quick-tunnel');
    clock = resetAt + 121_000;
    await harness.resolveFresh();
    expect(mode()).toBe('lan');
    bridge.disconnect();
  });

  it('쿨다운은 15분을 넘지 않는다', async () => {
    vi.useFakeTimers();
    let clock = 9_000_000;
    const harness = lanHarness(() => clock, {
      maxReconnectAttempts: 20,
      lanUnstableCooldownMs: 20 * 60 * 1000,
    });
    await harness.bridge.connect();
    harness.openFirst();
    const strikeAt = clock;
    await harness.closeOnce();
    expect(harness.mode()).toBe('quick-tunnel');
    clock = strikeAt + 15 * 60 * 1000 - 1_000;
    await harness.resolveFresh();
    expect(harness.mode()).toBe('quick-tunnel');
    clock = strikeAt + 15 * 60 * 1000 + 1_000;
    await harness.resolveFresh();
    expect(harness.mode()).toBe('lan');
    harness.bridge.disconnect();
  });

  it('최근 LAN 불안정이 있으면 승격을 보류하고, 티켓 실패 시 Cloudflare 소켓을 유지한다', async () => {
    vi.useFakeTimers();
    let clock = 2_000_000;
    const sockets: FakeSocket[] = [];
    let lanTicketFails = false;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      if (lanTicketFails && String(input).startsWith(LAN_URL)) return new Response('no', { status: 503 });
      return Response.json({ ticket: 'ws-ticket' });
    });
    const probe = vi.fn(async () => LAN_EP);
    const bridge = createRemoteAistroBridge(bridgeAuth({
      getEndpoint: async () => LAN_EP,
      resolveEndpoint: async (ctx?: { readonly preferFallback?: boolean }) =>
        ctx?.preferFallback ? CF_EP : LAN_EP,
      probePreferredLan: probe,
      lanRecoveryIntervalMs: 1_000,
      lanUnstableThreshold: 1,
      lanUnstableCooldownMs: 1_000,
      fetchImpl,
      createWebSocket: () => {
        const socket = makeSocket();
        sockets.push(socket);
        return socket;
      },
      nowMs: () => clock,
    }));

    await bridge.connect();
    sockets[0]!.readyState = 1;
    sockets[0]!.dispatchEvent(new Event('open'));
    const unstableAt = clock;
    sockets[0]!.dispatchEvent(new Event('close'));
    await vi.advanceTimersByTimeAsync(30);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.readyState = 1;
    sockets[1]!.dispatchEvent(new Event('open'));
    expect(bridge.getConnectionState().endpoint?.mode).toBe('quick-tunnel');

    clock = unstableAt + 5_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(probe).not.toHaveBeenCalled();
    expect(sockets[1]!.close).not.toHaveBeenCalled();

    clock = unstableAt + 61_000;
    lanTicketFails = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(probe).toHaveBeenCalled());
    await vi.waitFor(() => expect(fetchImpl.mock.calls.some(([url]) => String(url).startsWith(LAN_URL))).toBe(true));
    expect(sockets[1]!.close).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(2);
    expect(bridge.getConnectionState().status).toBe('connected');
    expect(bridge.getConnectionState().endpoint?.url).toBe(CF_URL);

    lanTicketFails = false;
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(sockets[1]!.close).toHaveBeenCalledWith(1000, 'promote-to-lan'));
    await vi.waitFor(() => expect(sockets).toHaveLength(3));
    expect(bridge.getConnectionState().endpoint?.mode).toBe('lan');
    bridge.disconnect();
  });

  it('기본 모드에서는 10회를 넘어도 30초 간격으로 재연결하고 화면 복귀·online에서 바로 다시 시도한다', async () => {
    vi.useFakeTimers();
    const browser = new EventTarget();
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', browser);
    vi.stubGlobal('document', document);

    const sustained = await openSustainedBridge();
    const held = sustained.sockets.length;
    await vi.advanceTimersByTimeAsync(29_000);
    expect(sustained.sockets).toHaveLength(held);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(sustained.sockets).toHaveLength(held + 1));
    sustained.bridge.disconnect();

    const visible = await openSustainedBridge();
    const beforeVisible = visible.sockets.length;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(visible.sockets).toHaveLength(beforeVisible + 1));
    expect(visible.bridge.getConnectionState().status).not.toBe('disconnected');
    visible.bridge.disconnect();

    const online = await openSustainedBridge();
    const beforeOnline = online.sockets.length;
    browser.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(online.sockets).toHaveLength(beforeOnline + 1));
    expect(online.bridge.getConnectionState().status).not.toBe('disconnected');
    online.bridge.disconnect();
  });
});

function lanHarness(
  nowMs: () => number,
  extra: Partial<Parameters<typeof createRemoteAistroBridge>[0]>,
) {
  const sockets: FakeSocket[] = [];
  const getEndpoint = vi.fn(async () => LAN_EP);
  const resolveEndpoint = vi.fn(async (ctx?: { readonly preferFallback?: boolean }) =>
    ctx?.preferFallback ? CF_EP : LAN_EP);
  const bridge = createRemoteAistroBridge(bridgeAuth({
    getEndpoint,
    resolveEndpoint,
    createWebSocket: () => {
      const socket = makeSocket();
      sockets.push(socket);
      return socket;
    },
    lanUnstableThreshold: 1,
    nowMs,
    ...extra,
  }));
  const mode = () => bridge.getConnectionState().endpoint?.mode;
  const closeOnce = async (): Promise<void> => {
    const before = sockets.length;
    sockets[before - 1]!.dispatchEvent(new Event('close'));
    await vi.advanceTimersByTimeAsync(40);
    await vi.waitFor(() => expect(sockets).toHaveLength(before + 1));
  };
  const resolveFresh = async (): Promise<void> => {
    const gets = getEndpoint.mock.calls.length;
    const resolves = resolveEndpoint.mock.calls.length;
    for (let i = 0; i < 4; i += 1) {
      await closeOnce();
      if (getEndpoint.mock.calls.length > gets || resolveEndpoint.mock.calls.length > resolves) return;
    }
    throw new Error(`endpoint was not re-resolved (${mode() ?? 'none'}, attempt ${bridge.getConnectionState().reconnectAttempt})`);
  };
  return {
    bridge,
    mode,
    closeOnce,
    resolveFresh,
    openFirst(): void {
      sockets[0]!.readyState = 1;
      sockets[0]!.dispatchEvent(new Event('open'));
    },
  };
}

async function openSustainedBridge(): Promise<{ bridge: ReturnType<typeof createRemoteAistroBridge>; sockets: FakeSocket[] }> {
  const sockets: FakeSocket[] = [];
  const bridge = createRemoteAistroBridge(bridgeAuth({
    getEndpoint: async () => CF_EP,
    createWebSocket: () => {
      const socket = makeSocket();
      sockets.push(socket);
      return socket;
    },
  }));
  await bridge.connect();
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  while (bridge.getConnectionState().reconnectAttempt <= MAX_RECONNECT_ATTEMPTS) {
    const before = sockets.length;
    sockets[before - 1]!.dispatchEvent(new Event('close'));
    if (bridge.getConnectionState().reconnectAttempt > MAX_RECONNECT_ATTEMPTS) break;
    await vi.advanceTimersByTimeAsync(20);
    await vi.waitFor(() => expect(sockets).toHaveLength(before + 1));
  }
  expect(bridge.getConnectionState().status).toBe('reconnecting');
  expect(bridge.getConnectionState().reconnectAttempt).toBeGreaterThan(MAX_RECONNECT_ATTEMPTS);
  return { bridge, sockets };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 1_000) throw new Error('조건 대기 시간 초과');
    await delay(10);
  }
}

function upgrade(port: number, chunks: Buffer[]): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const path = '/ws/v1/events?afterSeq=0';
    const nonce = randomBytes(16).toString('hex');
    const timestampSec = Math.floor(Date.now() / 1000);
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'GET',
      path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
        'X-AIStro-Device-Id': 'device-a',
        'X-AIStro-Timestamp': String(timestampSec),
        'X-AIStro-Nonce': nonce,
        'X-AIStro-Signature': signRemoteRequest(DEVICE_SECRET, { method: 'GET', pathWithQuery: path, timestampSec, nonce }),
        Authorization: `Bearer ${ACCESS_TOKEN}`,
      },
    });
    req.on('upgrade', (_res, socket, head) => {
      socket.on('error', () => undefined);
      if (head.length > 0) chunks.push(head);
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      resolve(socket);
    });
    req.on('response', (res) => {
      const body: Buffer[] = [];
      res.on('data', (chunk: Buffer) => body.push(chunk));
      res.on('end', () => reject(new Error(`upgrade failed ${res.statusCode} ${Buffer.concat(body).toString('utf8')}`)));
    });
    req.on('error', reject);
    req.end();
  });
}

function maskFrame(opcode: number, payload: Buffer): Buffer {
  const mask = Buffer.from([9, 8, 7, 6]);
  const header = Buffer.alloc(6);
  header[0] = 0x80 | opcode;
  header[1] = 0x80 | payload.length;
  mask.copy(header, 2);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i]! ^ mask[i % 4]!;
  return Buffer.concat([header, masked]);
}

function parseFrames(buffer: Buffer): Array<{ opcode: number; payload: Buffer }> {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const b0 = buffer[offset]!;
    const b1 = buffer[offset + 1]!;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let length = b1 & 0x7f;
    let header = 2;
    if (length === 126) {
      if (buffer.length - offset < 4) break;
      length = buffer.readUInt16BE(offset + 2);
      header = 4;
    } else if (length === 127) {
      if (buffer.length - offset < 10) break;
      length = Number(buffer.readBigUInt64BE(offset + 2));
      header = 10;
    }
    const maskLen = masked ? 4 : 0;
    if (buffer.length - offset < header + maskLen + length) break;
    const payload = Buffer.from(buffer.subarray(offset + header + maskLen, offset + header + maskLen + length));
    if (masked) {
      const mask = buffer.subarray(offset + header, offset + header + 4);
      for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
    }
    frames.push({ opcode, payload });
    offset += header + maskLen + length;
  }
  return frames;
}
