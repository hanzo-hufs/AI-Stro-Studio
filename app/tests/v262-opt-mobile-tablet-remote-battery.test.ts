/**
 * TASK-733: 원격 1회 직렬화 · 전화 에뮬레이터 차단 · text.delta 배치 · 16MiB 링 ·
 * 숨김/셀룰러 LAN 생략 · 태블릿 lazy · 작업 중만 애니메이션 · 유한 WakeLock.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EventRingBuffer,
  createRemoteHostServer,
  signRemoteRequest,
  type RemoteHostServer,
  type RemoteHostServerDeps,
} from '../src/main/remote-host/index';
import { measureEventBytes } from '../src/main/remote-host/event-ring-buffer';
import {
  createRemoteAistroBridge,
  type RemoteWebSocketLike,
} from '../src/renderer/remote/remote-bridge';
import type { ResolvedEndpoint } from '../src/renderer/remote/endpoint-resolver';

const DEVICE_SECRET = '0123456789abcdef0123456789abcdef';
const ACCESS_TOKEN = 'access-token-1';
const CF_EP: ResolvedEndpoint = { url: 'https://live-tunnel.trycloudflare.com', mode: 'quick-tunnel', latencyMs: 80 };
const LAN_EP: ResolvedEndpoint = { url: 'http://192.168.0.24:48712', mode: 'lan', latencyMs: 4 };
const APP = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(APP, path), 'utf8');

type MutableMockSocket = EventTarget & {
  readyState: number;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function startServer(overrides: Partial<RemoteHostServerDeps> = {}): Promise<{ handle: RemoteHostServer; port: number }> {
  const deps: RemoteHostServerDeps = {
    hostId: 'host-test',
    version: '2.0.0',
    resolveDeviceSecret: (deviceId) => (deviceId === 'device-a' ? DEVICE_SECRET : undefined),
    exchangePairing: async () => { throw new Error('unused'); },
    refreshAccessToken: async () => null,
    verifyAccessToken: async (token) => token === ACCESS_TOKEN,
    verifyTotp: async () => false,
    invoke: async (channel, request) => ({ channel, request }),
    send: async () => undefined,
    wsPingIntervalMs: 0,
    ...overrides,
  };
  const handle = createRemoteHostServer(deps);
  return handle.start().then((address) => {
    cleanups.push(() => handle.close());
    return { handle, port: address.port };
  });
}

function signedPost(port: number, path: string, body = ''): Promise<{ status: number; body: string }> {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const signature = signRemoteRequest(DEVICE_SECRET, { method: 'POST', pathWithQuery: path, timestampSec: ts, nonce, rawBody: body });
  return new Promise((resolvePromise, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path,
      headers: {
        'X-AIStro-Device-Id': 'device-a',
        'X-AIStro-Timestamp': String(ts),
        'X-AIStro-Nonce': nonce,
        'X-AIStro-Signature': signature,
        Authorization: `Bearer ${ACCESS_TOKEN}`,
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function encodeClientFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const mask = randomBytes(4);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) masked[i] = (payload[i] as number) ^ (mask[i % 4] as number);
  const header = Buffer.alloc(payload.length < 126 ? 2 : 4);
  header[0] = 0x81;
  if (payload.length < 126) header[1] = 0x80 | payload.length;
  else {
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  return Buffer.concat([header, mask, masked]);
}

class FrameClient {
  readonly frames: Array<Record<string, unknown>> = [];
  private acc = Buffer.alloc(0);
  constructor(private readonly socket: net.Socket, head?: Buffer) {
    socket.on('data', (chunk: Buffer) => this.push(chunk));
    if (head && head.length > 0) this.push(head);
  }
  private push(chunk: Buffer): void {
    this.acc = Buffer.concat([this.acc, chunk]);
    for (;;) {
      if (this.acc.length < 2) return;
      const lengthByte = (this.acc[1] as number) & 0x7f;
      let offset = 2;
      let length = lengthByte;
      if (lengthByte === 126) {
        if (this.acc.length < 4) return;
        length = this.acc.readUInt16BE(2);
        offset = 4;
      } else if (lengthByte === 127) {
        if (this.acc.length < 10) return;
        length = Number(this.acc.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.acc.length < offset + length) return;
      const opcode = (this.acc[0] as number) & 0x0f;
      const payload = this.acc.subarray(offset, offset + length);
      this.acc = Buffer.from(this.acc.subarray(offset + length));
      if (opcode === 0x1) this.frames.push(JSON.parse(payload.toString('utf8')) as Record<string, unknown>);
    }
  }
  send(value: Record<string, unknown>): void {
    this.socket.write(encodeClientFrame(JSON.stringify(value)));
  }
  close(): void {
    this.socket.destroy();
  }
}

async function openSocket(port: number, query = ''): Promise<FrameClient> {
  const ticket = await signedPost(port, '/api/v1/ws-ticket', '{}');
  expect(ticket.status).toBe(200);
  const path = `/ws/v1/events?ticket=${JSON.parse(ticket.body).ticket}${query}`;
  return new Promise((resolvePromise, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'GET', path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('upgrade', (_res, socket, head) => {
      const client = new FrameClient(socket, head);
      cleanups.push(() => client.close());
      resolvePromise(client);
    });
    req.on('error', reject);
    req.end();
  });
}

const deltaPayload = (text: string, seq: number) => ({
  sessionId: 's1',
  events: [{ type: 'text.delta', messageId: 'm', turnId: 't', delta: text, at: 't', seq }],
});

describe('원격 링 · 방송 · 배치', () => {
  it('링 기본 상한은 16MiB이고 초과하면 가장 오래된 항목을 버린다', () => {
    const defaults = new EventRingBuffer();
    expect(defaults.maxBytes).toBe(16 * 1024 * 1024);
    const buffer = new EventRingBuffer({ maxBytes: 80 });
    buffer.push('chat:event', { text: 'a'.repeat(30) });
    const newest = buffer.push('chat:event', { text: 'b'.repeat(30) });
    expect(buffer.size).toBe(1);
    expect(buffer.getAfter(0).resyncRequired).toBe(true);
    expect(buffer.getAfter(newest.seq - 1).events.map((event) => event.seq)).toEqual([newest.seq]);
    expect(buffer.byteSize).toBe(measureEventBytes('chat:event', { text: 'b'.repeat(30) }));
  });

  it('방송 프레임은 한 번만 직렬화하고 구독하지 않은 전화에는 에뮬레이터 프레임을 보내지 않는다', async () => {
    const server = await startServer();
    const phone = await openSocket(server.port, '&client=phone');
    const tablet = await openSocket(server.port, '&client=tablet');
    const mirror = await openSocket(server.port, '&client=phone&mirror=1');
    const stringify = vi.spyOn(JSON, 'stringify');
    const before = stringify.mock.calls.length;
    const published = server.handle.publishEvent('queue:changed', { n: 1 });
    const frames = stringify.mock.calls.slice(before).filter((call) => {
      const value = call[0] as { seq?: unknown; channel?: string } | null;
      return value !== null && typeof value === 'object' && typeof value.seq === 'number' && value.channel === 'queue:changed';
    });
    expect(frames).toHaveLength(1);
    expect(published?.seq).toBe(1);
    await vi.waitFor(() => {
      expect(tablet.frames.some((frame) => frame.channel === 'queue:changed')).toBe(true);
      expect(phone.frames.some((frame) => frame.channel === 'queue:changed')).toBe(true);
    });
    const beforeVideo = server.handle.ringBuffer.latestSeq;
    const blocked = server.handle.publishEvent('remote-host:emulator-frame', { format: 'jpeg' });
    expect(blocked).not.toBeNull();
    await vi.waitFor(() => {
      expect(tablet.frames.some((frame) => frame.channel === 'remote-host:emulator-frame')).toBe(true);
      expect(mirror.frames.some((frame) => frame.channel === 'remote-host:emulator-frame')).toBe(true);
    });
    expect(phone.frames.some((frame) => frame.channel === 'remote-host:emulator-frame')).toBe(false);
    expect(server.handle.ringBuffer.latestSeq).toBeGreaterThan(beforeVideo);
  });

  it('전화만 연결된 에뮬레이터 프레임은 링에 넣지 않고, client-hello로 구독을 바꾼다', async () => {
    const server = await startServer();
    const phone = await openSocket(server.port, '&client=phone');
    const before = server.handle.ringBuffer.latestSeq;
    expect(server.handle.publishEvent('remote-host:emulator-frame', { format: 'jpeg' })).toBeNull();
    expect(server.handle.ringBuffer.latestSeq).toBe(before);
    expect(phone.frames.some((frame) => frame.channel === 'remote-host:emulator-frame')).toBe(false);

    const plain = await openSocket(server.port);
    expect(server.handle.publishEvent('remote-host:emulator-frame', { format: 'png' })).not.toBeNull();
    await vi.waitFor(() => expect(plain.frames.some((frame) => frame.channel === 'remote-host:emulator-frame')).toBe(true));
    plain.send({ type: 'client-hello', clientClass: 'phone' });
    await new Promise((done) => setImmediate(done));
    const afterHello = plain.frames.length;
    expect(server.handle.publishEvent('remote-host:emulator-frame', { format: 'png' })).toBeNull();
    await new Promise((done) => setImmediate(done));
    expect(plain.frames.length).toBe(afterHello);
    plain.send({ type: 'mirror-subscribe', enabled: true });
    await new Promise((done) => setImmediate(done));
    expect(server.handle.publishEvent('remote-host:emulator-frame', { format: 'jpeg' })).not.toBeNull();
    await vi.waitFor(() => expect(plain.frames.filter((frame) => frame.channel === 'remote-host:emulator-frame').length).toBeGreaterThan(1));
  });

  it('순수 text.delta는 약 90ms에 합치고 승인·E-STOP은 그 전에 바로 나간다', async () => {
    vi.useFakeTimers();
    const server = await startServer();
    expect(server.handle.publishEvent('chat:event', deltaPayload('안', 1))).toBeNull();
    expect(server.handle.publishEvent('chat:event', deltaPayload('녕', 2))).toBeNull();
    expect(server.handle.ringBuffer.latestSeq).toBe(0);
    await vi.advanceTimersByTimeAsync(89);
    expect(server.handle.ringBuffer.latestSeq).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.handle.ringBuffer.getAfter(0).events[0]?.payload).toMatchObject({
      sessionId: 's1',
      events: [{ type: 'text.delta', delta: '안녕', seq: 2 }],
    });
    expect(server.handle.publishEvent('chat:event', { message: 'hello' })?.seq).toBe(2);
    expect(server.handle.publishEvent('chat:event', deltaPayload('!', 3))).toBeNull();
    const approval = server.handle.publishEvent('chat:event', {
      sessionId: 's1',
      events: [{ type: 'approval.requested', approvalId: 'a1' }],
    });
    const estop = server.handle.publishEvent('chain:estop-state', { active: true });
    expect(approval?.seq).toBe(4);
    expect(estop?.seq).toBe(5);
    expect(server.handle.ringBuffer.getAfter(2).events.map((event) => event.channel)).toEqual([
      'chat:event', 'chat:event', 'chain:estop-state',
    ]);
    const flushed = server.handle.ringBuffer.getAfter(2).events[0]?.payload as { events: Array<{ delta?: string }> };
    expect(flushed.events[0]?.delta).toBe('!');
  });

  it('101건이 넘는 재접속 재생은 setImmediate로 나눈다', async () => {
    const server = await startServer();
    for (let i = 0; i < 101; i += 1) server.handle.publishEvent('queue:changed', { n: i });
    let replayHits = 0;
    const countReplay = () => {
      const original = global.setImmediate;
      return vi.spyOn(global, 'setImmediate').mockImplementation(((callback: (...args: unknown[]) => void, ...args: unknown[]) => {
        if (typeof callback === 'function' && callback.name === 'sendReplayChunk') replayHits += 1;
        return original(callback as never, ...args as never[]);
      }) as typeof setImmediate);
    };
    const spy = countReplay();
    const client = await openSocket(server.port);
    await vi.waitFor(() => {
      expect(client.frames.filter((frame) => frame.channel === 'queue:changed')).toHaveLength(101);
    });
    expect(replayHits).toBeGreaterThan(0);
    spy.mockRestore();

    const small = await startServer();
    small.handle.publishEvent('queue:changed', { n: 1 });
    small.handle.publishEvent('queue:changed', { n: 2 });
    replayHits = 0;
    const spySmall = countReplay();
    const smallClient = await openSocket(small.port);
    await vi.waitFor(() => expect(smallClient.frames.filter((frame) => frame.channel === 'queue:changed')).toHaveLength(2));
    expect(replayHits).toBe(0);
    spySmall.mockRestore();
  });
});

describe('remote-bridge 멱등 키 · LAN 탐사 생략', () => {
  function bridgeAuth(extra: Partial<Parameters<typeof createRemoteAistroBridge>[0]> = {}) {
    return {
      deviceId: 'dev-1',
      signRequest: async () => 'sig',
      getAccessToken: async () => 'tok',
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      fetchImpl: (async () => Response.json({ ok: true, data: { ok: true } })) as typeof fetch,
      getEndpoint: async () => CF_EP,
      wsAuthMode: 'ticket' as const,
      initialReconnectDelayMs: 10,
      maxReconnectDelayMs: 10,
      jitterMaxMs: 0,
      randomUnit: () => 0,
      ...extra,
    };
  }

  it('chat:open은 clientRequestId를 보내고 409 DUPLICATE_REQUEST이면 새 키로 재전송하지 않고 실패한다', async () => {
    const bodies: string[] = [];
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      bodies.push(String(init?.body ?? ''));
      calls += 1;
      if (calls === 1) return new Response(JSON.stringify({ ok: false, code: 'DUPLICATE_REQUEST' }), { status: 409 });
      return Response.json({ ok: true, data: { sessionId: 's' } });
    });
    const bridge = createRemoteAistroBridge(bridgeAuth({ fetchImpl }));
    await expect(bridge.ipc.invoke('chat:open', {
      projectId: 'p',
      roleKey: 'role-0',
      cli: 'claude',
      role: 'Body',
      selection: null,
      resumeMode: 'auto',
      start: false,
    })).rejects.toThrow('chat:open: DUPLICATE_REQUEST');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const first = JSON.parse(bodies[0] ?? '{}') as { clientRequestId?: string; request?: unknown };
    expect(first.clientRequestId).toEqual(expect.any(String));
    expect(first.request).toMatchObject({ projectId: 'p' });
    await bridge.ipc.invoke('queue:list', {});
    const queued = JSON.parse(bodies.at(-1) ?? '{}') as { clientRequestId?: string };
    expect(queued.clientRequestId).toBeUndefined();
  });

  it('숨김 또는 셀룰러이면 LAN 승격 프로브를 건너뛰고, 보이는 Wi-Fi에서는 프로브한다', async () => {
    vi.useFakeTimers();
    const probe = vi.fn(async () => LAN_EP);
    const document = Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState });
    vi.stubGlobal('document', document);
    vi.stubGlobal('navigator', { connection: { type: 'wifi' } });
    const sockets: MutableMockSocket[] = [];
    const bridge = createRemoteAistroBridge(bridgeAuth({
      probePreferredLan: probe,
      lanRecoveryIntervalMs: 60_000,
      fetchImpl: (async () => Response.json({ ticket: 'ws-ticket' })) as typeof fetch,
      createWebSocket: () => {
        const socket = Object.assign(new EventTarget(), {
          readyState: 0,
          send: vi.fn(),
          close: vi.fn(),
        });
        sockets.push(socket);
        return socket;
      },
    }));
    await bridge.connect();
    sockets[0]!.readyState = 1;
    sockets[0]!.dispatchEvent(new Event('open'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).not.toHaveBeenCalled();
    document.visibilityState = 'visible';
    (navigator as unknown as { connection: { type: string } }).connection.type = 'cellular';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).not.toHaveBeenCalled();
    (navigator as unknown as { connection: { type: string } }).connection.type = 'wifi';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalled();
    bridge.disconnect();
  });
});

describe('태블릿 · 모바일 · WakeLock 소스', () => {
  it('TabletShell은 입력 분리·한 번 순회·lazy이고 tablet-entry는 useStudio를 정적 import하지 않는다', () => {
    const shell = read('src/renderer/tablet/TabletShell.tsx');
    const entry = read('src/renderer/tablet/tablet-entry.tsx');
    expect(shell).toContain('function TabletComposerPane');
    expect(shell).toContain('mapPreviousUserTexts');
    expect(shell).toContain('memo(function TabletChatTurn');
    expect(shell).toContain("lazy(() => import('../components/office/OfficeView')");
    expect(shell).toContain("lazy(() => import('../components/worktree/WorkTreeView')");
    expect(shell).not.toContain('list.slice(0, messageIndex).reverse().find');
    expect(entry).toContain("lazy(() => import('../components/wizard/ProjectWizard')");
    expect(entry).not.toContain("from '../data/useStudio'");
    expect(entry).toContain("clientClass: 'tablet'");
    expect(entry).toContain('requestAnimationFrame');
    expect(entry).toContain("document.visibilityState === 'hidden'");
  });

  it('MobileOfficeView는 작업 중일 때만 PixelBot을 움직이고 WakeLock은 10분 타임아웃이다', () => {
    const office = read('src/renderer/components/mobile/MobileOfficeView.tsx');
    expect(office).toContain('animated={status === \'running\'}');
    expect(office).not.toContain('animated={true}');
    const sheet = read('src/renderer/components/mobile/MobileDeptChatSheet.tsx');
    expect(sheet).toContain('useMemo(() => normalizeRenderableMessages');
    expect(sheet).toContain('memo(function MobileChatMessageCard');
    const patch = read('scripts/apply-android-native-patches.mjs');
    expect(patch).toContain('10 * 60 * 1000L');
    expect(patch).toContain('wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS)');
    expect(patch).not.toMatch(/wakeLock\.acquire\(\s*\)/);
    for (const java of [
      'mobile/android/app/src/main/java/studio/aistro/mobile/BackgroundKeepAliveService.java',
      'tablet/android/app/src/main/java/com/aistro/tablet/BackgroundKeepAliveService.java',
    ]) {
      const source = read(java);
      expect(source, java).toContain('10 * 60 * 1000L');
      expect(source, java).toContain('wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS)');
      expect(source, java).not.toMatch(/wakeLock\.acquire\(\s*\)/);
      expect(source, java).toContain('FOREGROUND_SERVICE_TYPE_DATA_SYNC');
    }
  });
});
