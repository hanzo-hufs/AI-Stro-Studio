/**
 * TASK-743 (DEC-690 묶음 B-1): 원격 RPC 인가 · 토큰 회전 · Nonce · 멱등 응답 · 링 버퍼 · 바인딩 ·
 * LAN 제어 프레임 서명 · 페어링 응답 암호화 · 프리뷰 CSP 회귀 검증.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { NetworkInterfaceInfo } from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NonceReplayGuard,
  encryptPairingResponse,
  signHostControlFrame,
  signRemoteRequest,
  verifyRemoteRequest,
} from '../src/main/remote-host/crypto-auth';
import { DeviceStore, type StoredDevice } from '../src/main/remote-host/device-store';
import { EventRingBuffer } from '../src/main/remote-host/event-ring-buffer';
import {
  classifyRemoteInvokeChannel,
  classifyRemoteSendChannel,
  type DeviceTrustTier,
} from '../src/main/remote-host/rpc-policy';
import { buildPreviewCsp, createRemoteHostServer, type RemoteHostServerDeps } from '../src/main/remote-host/server';
import { createRemoteHostService, type RemoteHostServiceDeps } from '../src/main/remote-host/service';
import { createIdempotencyWindow } from '../src/main/remote-host/traffic-control';
import type { TunnelProcess } from '../src/main/remote-host/tunnel-manager';
import { createRemoteAistroBridge, type RemoteAistroBridgeOptions } from '../src/renderer/remote/remote-bridge';
import { createDesktopRemoteSession, requestRemotePairing } from '../src/renderer/remote/remote-session';

const { interfaces } = vi.hoisted(() => ({ interfaces: { current: undefined as unknown } }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, networkInterfaces: () => interfaces.current ?? actual.networkInterfaces() };
});

const SECRET = 'ab'.repeat(32);
const ACCESS = 'access-token';
const TOTP = '123456';
const OVERLAP_MS = 5 * 60 * 1000;
const MIB = 1024 * 1024;

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
  vi.useRealTimers();
  vi.restoreAllMocks();
  interfaces.current = undefined;
});

async function startServer(overrides: Partial<RemoteHostServerDeps> = {}, tier: DeviceTrustTier = 'trusted') {
  const send = vi.fn();
  const invoke = vi.fn(async (_channel: string, _request: unknown): Promise<unknown> => ({ ran: true }));
  const server = createRemoteHostServer({
    hostId: 'host-743', hostVersion: '9.9.9', port: 0, wsPingIntervalMs: 0, send, invoke,
    resolveDeviceSecret: () => SECRET,
    resolveDeviceTrustTier: () => tier,
    verifyAccessToken: (token) => token === ACCESS,
    verifyTotp: (code) => code === TOTP,
    exchangePairing: () => null,
    refreshAccessToken: () => null,
    ...overrides,
  });
  const { port } = await server.start();
  cleanups.push(() => server.close());
  const origin = `http://127.0.0.1:${port}`;
  const post = async (route: string, data: object, deviceId = 'dev') => {
    const rawBody = JSON.stringify(data);
    const nonce = randomUUID();
    const timestampSec = Math.floor(Date.now() / 1000);
    const response = await fetch(origin + route, {
      method: 'POST', body: rawBody,
      headers: {
        Authorization: `Bearer ${ACCESS}`, 'X-AIStro-Device-Id': deviceId,
        'X-AIStro-Timestamp': String(timestampSec), 'X-AIStro-Nonce': nonce,
        'X-AIStro-Signature': signRemoteRequest(SECRET, { method: 'POST', pathWithQuery: route, timestampSec, nonce, rawBody }),
      },
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : null };
  };
  return { server, send, invoke, origin, post };
}

const estop = (active: boolean, extra: object = {}) => ({ payload: { active }, ...extra });
const ESTOP_ROUTE = '/api/v1/ipc/send/chain:estop';

describe('REQ-1 원격 RPC 인가', () => {
  it('E-STOP 발동은 ALLOW, 해제만 TOTP_REQUIRED로 분류한다', () => {
    expect(classifyRemoteSendChannel('chain:estop', { active: true })).toBe('ALLOW');
    expect(classifyRemoteSendChannel('chain:estop', { active: false })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteSendChannel('session:input', { sessionId: 's', data: 'x' })).toBe('TOTP_REQUIRED');
    for (const channel of ['session:create', 'project:rules-write', 'chain:policy-update']) {
      expect(classifyRemoteInvokeChannel(channel, {})).toBe('TOTP_REQUIRED');
    }
    expect(classifyRemoteInvokeChannel('session:kill', {})).toBe('ALLOW');
    expect(classifyRemoteInvokeChannel('chain:policy-get', {})).toBe('ALLOW');
  });

  it('readonly는 E-STOP을 발동할 수 있지만 TOTP가 있어도 해제할 수 없다', async () => {
    const { post, send } = await startServer({}, 'readonly');
    expect((await post(ESTOP_ROUTE, estop(true))).status).toBe(204);
    expect(await post(ESTOP_ROUTE, estop(false))).toEqual({ status: 403, body: { ok: false, code: 'FORBIDDEN' } });
    expect((await post(ESTOP_ROUTE, estop(false, { totpCode: TOTP }))).status).toBe(403);
    expect(send.mock.calls).toEqual([['chain:estop', { active: true }]]);
  });

  it('standard는 TOTP로만, trusted는 바로 E-STOP을 해제한다', async () => {
    const standard = await startServer({}, 'standard');
    expect((await standard.post(ESTOP_ROUTE, estop(true))).status).toBe(204);
    expect(await standard.post(ESTOP_ROUTE, estop(false))).toEqual({ status: 403, body: { ok: false, code: 'TOTP_REQUIRED' } });
    expect((await standard.post(ESTOP_ROUTE, estop(false, { totpCode: TOTP }))).status).toBe(204);
    const trusted = await startServer({}, 'trusted');
    expect((await trusted.post(ESTOP_ROUTE, estop(false))).status).toBe(204);
  });

  it('고위험 채널은 standard·readonly의 무-TOTP 호출을 막고 trusted는 통과시킨다', async () => {
    const routes: Array<[string, object]> = [
      ['/api/v1/ipc/invoke/session:create', { request: {} }],
      ['/api/v1/ipc/invoke/project:rules-write', { request: {} }],
      ['/api/v1/ipc/invoke/chain:policy-update', { request: {} }],
      ['/api/v1/ipc/send/session:input', { payload: { sessionId: 's', data: 'x', source: 'user' } }],
    ];
    const standard = await startServer({}, 'standard');
    const readonly = await startServer({}, 'readonly');
    const trusted = await startServer({}, 'trusted');
    for (const [route, body] of routes) {
      expect(await standard.post(route, body)).toMatchObject({ status: 403, body: { code: 'TOTP_REQUIRED' } });
      expect(await readonly.post(route, { ...body, totpCode: TOTP })).toMatchObject({ status: 403, body: { code: 'TRUST_TIER_READONLY' } });
      expect([200, 204]).toContain((await trusted.post(route, body)).status);
    }
    expect(standard.invoke).not.toHaveBeenCalled();
    expect(standard.send).not.toHaveBeenCalled();
    expect(readonly.invoke).not.toHaveBeenCalled();
    expect((await standard.post(routes[0]![0], { request: {}, totpCode: TOTP })).status).toBe(200);
  });
});

describe('REQ-1 리프레시 토큰 회전', () => {
  async function paired() {
    let now = 1_000_000;
    let snapshot: StoredDevice[] = [];
    const options = {
      verifyTotp: () => true, now: () => now,
      persistence: { load: () => structuredClone(snapshot), save: (next: StoredDevice[]) => { snapshot = structuredClone(next); } },
    };
    const store = new DeviceStore(options);
    const issued = await store.exchangePairing({ ...store.createPairingSession(), deviceName: '노트북', platform: 'win32' });
    if (!issued.ok) throw new Error('페어링 실패');
    const rotate = (token: string, target = store) => target.refreshAccessToken(issued.deviceId, token);
    const mustRotate = (token: string) => {
      const next = rotate(token);
      if (!next.ok) throw new Error('갱신 실패');
      return next.refreshToken;
    };
    return {
      store, issued, rotate, mustRotate,
      advance: (ms: number) => { now += ms; },
      reopenWith: (patch: (device: StoredDevice) => void) => {
        snapshot.forEach(patch);
        return new DeviceStore(options);
      },
    };
  }

  it('직전 토큰은 5분 직전까지만 받는다', async () => {
    const early = await paired();
    early.mustRotate(early.issued.refreshToken);
    early.advance(OVERLAP_MS - 1);
    expect(early.rotate(early.issued.refreshToken).ok).toBe(true);
    // 재시도로 겹침 시간이 늘어나지 않는다.
    early.advance(1);
    expect(early.rotate(early.issued.refreshToken)).toEqual({ ok: false });
  });

  it('이전 저장본의 30일 겹침도 마지막 회전에서 5분으로 줄인다', async () => {
    const { issued, mustRotate, advance, reopenWith, rotate } = await paired();
    mustRotate(issued.refreshToken);
    const legacy = reopenWith((device) => { delete device.previousRefreshOverlapUntil; });
    advance(OVERLAP_MS);
    expect(rotate(issued.refreshToken, legacy)).toEqual({ ok: false });
  });

  it('현재 토큰으로 회전하면 직전 토큰 재사용이 기기를 폐기한다', async () => {
    const { store, issued, rotate, mustRotate } = await paired();
    const second = mustRotate(issued.refreshToken);
    mustRotate(second);
    expect(rotate(issued.refreshToken)).toEqual({ ok: false, compromised: true });
    expect(store.getDeviceSecret(issued.deviceId)).toBeUndefined();
  });

  it('직전 토큰으로 회전하면 밀려난 현재 토큰 재사용이 기기를 폐기한다', async () => {
    const { store, issued, rotate, mustRotate } = await paired();
    const displaced = mustRotate(issued.refreshToken);
    mustRotate(issued.refreshToken);
    expect(rotate(displaced)).toEqual({ ok: false, compromised: true });
    expect(store.getDeviceSecret(issued.deviceId)).toBeUndefined();
  });
});

describe('REQ-1 Nonce 캐시', () => {
  it('가득 차면 만료 항목을 먼저 지우고, 폭주한 기기의 오래된 항목만 축출한다', () => {
    const guard = new NonceReplayGuard({ maxEntries: 4, ttlMs: 100 });
    guard.record('old', 0, 'quiet');
    guard.record('quiet-1', 50, 'quiet');
    for (let i = 0; i < 3; i += 1) guard.record(`flood-${i}`, 100, 'flood');
    // 'old'는 만료로 빠졌으므로 축출 없이 4건이다.
    expect(guard.isReplay('flood-0', 100, 'flood')).toBe(true);
    for (let i = 3; i < 50; i += 1) expect(guard.record(`flood-${i}`, 100, 'flood')).toBe(true);
    expect(guard.size).toBe(4);
    expect(guard.isReplay('quiet-1', 100, 'quiet')).toBe(true);
    expect(guard.record('quiet-2', 100, 'quiet')).toBe(true);
    expect(guard.record('quiet-2', 100, 'quiet')).toBe(false);
  });

  it('한 기기가 캐시를 채워도 다른 기기의 정상 요청은 통과하고 재전송은 막힌다', () => {
    const replayGuard = new NonceReplayGuard({ maxEntries: 3 });
    const verify = (deviceId: string, nonce: string) => {
      const input = { method: 'POST', pathWithQuery: '/x', timestampSec: 1_000, nonce, rawBody: '' };
      return verifyRemoteRequest({
        headers: {
          'X-AIStro-Device-Id': deviceId, 'X-AIStro-Timestamp': '1000', 'X-AIStro-Nonce': nonce,
          'X-AIStro-Signature': signRemoteRequest(SECRET, input),
        },
        method: 'POST', pathWithQuery: '/x', rawBody: '', nowSec: 1_000, resolveDeviceSecret: () => SECRET, replayGuard,
      });
    };
    for (let i = 0; i < 20; i += 1) expect(verify('flood', `f${i}`).ok).toBe(true);
    expect(verify('normal', 'n1').ok).toBe(true);
    expect(verify('flood', 'f20').ok).toBe(true);
    expect(verify('normal', 'n1')).toEqual({ ok: false, reason: 'nonce-replayed' });
  });
});

describe('REQ-1 멱등 응답 캐시', () => {
  const ROUTE = '/api/v1/ipc/invoke/chat:send';
  const message = (text: string) => ({ request: { sessionId: 's', text }, clientRequestId: 'req-1' });

  it('같은 ID 재전송에 첫 성공 응답을 그대로 돌려주고 다시 실행하지 않는다', async () => {
    const { post, invoke } = await startServer();
    invoke.mockResolvedValueOnce({ n: 1 }).mockResolvedValue({ n: 2 });
    const first = await post(ROUTE, message('a'));
    expect(first).toEqual({ status: 200, body: { ok: true, data: { n: 1 } } });
    expect(await post(ROUTE, message('a'))).toEqual(first);
    expect(invoke).toHaveBeenCalledTimes(1);
    // 다른 기기의 같은 ID는 별개 요청이다.
    expect((await post(ROUTE, message('a'), 'other')).body).toEqual({ ok: true, data: { n: 2 } });
  });

  it('첫 오류 응답과 처리 중인 요청도 한 번만 실행한다', async () => {
    const { post, invoke } = await startServer();
    let fail!: (error: Error) => void;
    invoke.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const both = [post(ROUTE, message('a')), post(ROUTE, message('a'))];
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
    fail(new Error('실행 실패'));
    for (const response of await Promise.all(both)) {
      expect(response).toEqual({ status: 500, body: { ok: false, code: 'INVOKE_FAILED' } });
    }
    expect((await post(ROUTE, message('a'))).status).toBe(500);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('같은 ID를 다른 내용이나 채널에 쓰면 409로 거부한다', async () => {
    const { post, invoke, send } = await startServer();
    await post(ROUTE, message('a'));
    expect((await post(ROUTE, message('b'))).status).toBe(409);
    expect((await post('/api/v1/ipc/send/session:ack', { payload: {}, clientRequestId: 'req-1' })).status).toBe(409);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('send 재전송도 첫 결과를 돌려주고 E-STOP은 매번 실행한다', async () => {
    const { post, send } = await startServer();
    const approve = { payload: { switchId: 'sw', approve: true }, clientRequestId: 'req-2' };
    expect((await post('/api/v1/ipc/send/model:switch-decide', approve)).status).toBe(204);
    expect((await post('/api/v1/ipc/send/model:switch-decide', approve)).status).toBe(204);
    expect(send).toHaveBeenCalledTimes(1);
    await post(ESTOP_ROUTE, estop(true, { clientRequestId: 'req-3' }));
    await post(ESTOP_ROUTE, estop(true, { clientRequestId: 'req-3' }));
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('보관 상한을 넘은 응답은 버리고, 순수 조회만 다시 실행한다', async () => {
    const window = createIdempotencyWindow({ maxResponseBytes: 10 });
    const claim = window.claim('d', 'r', 'f');
    if (claim.kind !== 'first') throw new Error('첫 요청이어야 한다');
    claim.settle({ status: 200, body: 'x'.repeat(11) });
    const replay = window.claim('d', 'r', 'f');
    expect(replay.kind === 'replay' && await replay.response).toBeNull();

    const { post, invoke } = await startServer({ idempotencyWindow: createIdempotencyWindow({ maxResponseBytes: 0 }) });
    const history = { request: { sessionId: 's' }, clientRequestId: 'h' };
    expect((await post('/api/v1/ipc/invoke/chat:history', history)).status).toBe(200);
    expect((await post('/api/v1/ipc/invoke/chat:history', history)).status).toBe(200);
    expect(invoke).toHaveBeenCalledTimes(2);
    await post(ROUTE, message('a'));
    expect((await post(ROUTE, message('a'))).status).toBe(409);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('브리지는 409에 새 요청 ID로 다시 보내지 않는다', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ok: false, code: 'DUPLICATE_REQUEST' }, { status: 409 }));
    const { bridge } = createBridge({ fetchImpl, deviceSecret: SECRET });
    await expect(bridge.ipc.invoke('chat:history', { sessionId: 's' } as never)).rejects.toThrow('DUPLICATE_REQUEST');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('REQ-1 링 버퍼와 델타 상한', () => {
  it('단일 이벤트가 16MiB를 넘으면 보관하지 않고 재동기화로 표시한다', () => {
    const ring = new EventRingBuffer();
    ring.push('queue:changed', { n: 1 });
    const huge = ring.push('chat:event', { text: 'x'.repeat(16 * MIB) });
    expect(huge).toMatchObject({ seq: 2, resyncRequired: true });
    expect(ring.size).toBe(0);
    expect(ring.byteSize).toBe(0);
    expect(ring.getAfter(1)).toEqual({ events: [], resyncRequired: true, latestSeq: 2 });
    const next = ring.push('queue:changed', { n: 3 });
    expect(next.resyncRequired).toBeUndefined();
    expect(ring.getAfter(2).events.map((event) => event.seq)).toEqual([3]);
    expect(ring.getAfter(1).resyncRequired).toBe(true);
  });

  it('초대형 이벤트는 연결을 끊는 대신 연결된 클라이언트에 재동기화를 알린다', async () => {
    const { server, origin } = await startServer();
    const onResyncRequired = vi.fn();
    const { bridge } = createBridge({ url: origin, deviceSecret: SECRET, onResyncRequired });
    await connect(bridge);
    server.publishEvent('chat:event', { message: 'x'.repeat(16 * MIB) });
    await vi.waitFor(() => expect(onResyncRequired).toHaveBeenCalledWith(1));
    expect(bridge.getConnectionState()).toMatchObject({ status: 'connected', lastSeq: 1 });
  });

  it('델타 누적이 512KiB에 닿으면 90ms를 기다리지 않고 내보낸다', async () => {
    const { server } = await startServer();
    vi.useFakeTimers();
    const delta = (text: string) => ({ sessionId: 's', events: [{ type: 'text.delta', messageId: 'm', turnId: 't', delta: text }] });
    server.publishEvent('chat:event', delta('a'.repeat(300 * 1024)));
    expect(server.ringBuffer.latestSeq).toBe(0);
    server.publishEvent('chat:event', delta('b'.repeat(212 * 1024)));
    expect(server.ringBuffer.latestSeq).toBe(1);
    // 카운터가 초기화되어 다음 작은 델타는 다시 배치된다.
    server.publishEvent('chat:event', delta('c'));
    expect(server.ringBuffer.latestSeq).toBe(1);
    await vi.advanceTimersByTimeAsync(90);
    expect(server.ringBuffer.latestSeq).toBe(2);
  });
});

describe('REQ-1 바인드 주소', () => {
  class FakeTunnel extends EventEmitter implements TunnelProcess {
    stdout = new PassThrough();
    stderr = new PassThrough();
    kill = () => true;
  }
  const nic = (address: string): NetworkInterfaceInfo[] => [{
    address, family: 'IPv4', internal: false, mac: 'aa:bb:cc:dd:ee:ff', netmask: '255.255.255.0', cidr: null,
  }];

  async function boundHost(overrides: Partial<RemoteHostServiceDeps>) {
    interfaces.current = { Ethernet: nic('192.168.0.9'), Tailscale: nic('100.64.0.5') };
    const http = await import('node:http');
    const listen = vi.spyOn(http.Server.prototype, 'listen');
    const service = createRemoteHostService({
      hostId: 'host-743', port: 0, verifyTotp: () => false, invoke: () => undefined, send: () => undefined, ...overrides,
    });
    cleanups.push(() => service.stop());
    const status = await service.start();
    return { host: listen.mock.calls[0]![1] as unknown, status };
  }
  const spawnProcess = () => new FakeTunnel();

  it.each(['quick', 'named'] as const)('%s 터널은 Tailscale이 있어도 루프백에만 묶고 LAN 주소를 알리지 않는다', async (mode) => {
    const { host, status } = await boundHost({ tunnelConfig: { mode, namedTunnelToken: 'token', spawnProcess } });
    expect(host).toBe('127.0.0.1');
    expect(status).toMatchObject({ running: true, lanUrl: null, tailscaleUrl: null });
  });

  it('LAN 모드와 호출부가 명시한 바인드 주소는 유지한다', async () => {
    const lan = await boundHost({ tunnelConfig: { mode: 'none' } });
    expect(lan.host).toBe('0.0.0.0');
    expect(lan.status.lanUrl).toContain('192.168.0.9');
    vi.restoreAllMocks();
    const explicit = await boundHost({ bindHost: '0.0.0.0', tunnelConfig: { mode: 'quick', spawnProcess } });
    expect(explicit.host).toBe('0.0.0.0');
    expect(explicit.status.tailscaleUrl).toContain('100.64.0.5');
  });
});

function createBridge(options: Partial<RemoteAistroBridgeOptions> & { readonly url?: string } = {}) {
  const { url = 'http://192.168.0.24:48712', ...rest } = options;
  const bridge = createRemoteAistroBridge({
    getEndpoint: async () => ({ url, mode: 'lan', latencyMs: 1 }),
    deviceId: 'dev',
    getAccessToken: async () => ACCESS,
    onAuthExpired: async () => false,
    onTotpPrompt: async () => null,
    wsAuthMode: 'ticket',
    maxReconnectAttempts: 0,
    ...rest,
  });
  cleanups.push(() => bridge.disconnect());
  return { bridge };
}

async function connect(bridge: ReturnType<typeof createBridge>['bridge']) {
  await bridge.connect();
  await vi.waitFor(() => expect(bridge.getConnectionState().status).toBe('connected'));
}

describe('REQ-2 LAN 제어 프레임 서명', () => {
  const request = (requestId: string = randomUUID()) => ({
    type: 'peer-action-request' as const, requestId, action: 'peer:exec-shell', riskTier: 'R1' as const,
    payload: { command: 'whoami', 10: 'b', 2: 'a' }, approved: true,
  });

  async function fakeHost(options: Partial<RemoteAistroBridgeOptions>) {
    const socket = Object.assign(new EventTarget(), { readyState: 1, send: vi.fn(), close: vi.fn() });
    const { bridge } = createBridge({
      ...options, createWebSocket: () => socket, fetchImpl: async () => Response.json({ ticket: 't' }),
    });
    const seen: string[] = [];
    bridge.onPeerActionRequest((frame) => seen.push(`request:${frame.requestId}`));
    bridge.onPeerActionCancel((frame) => seen.push(`cancel:${frame.requestId}`));
    await bridge.connect();
    socket.dispatchEvent(new Event('open'));
    const deliver = (frame: object) => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
    /** 앞선 프레임의 비동기 검증이 끝났음을 정상 프레임 도착으로 확인한다. */
    const settle = async () => {
      const id = randomUUID();
      deliver(signHostControlFrame(SECRET, { type: 'peer-action-cancel', requestId: id }));
      await vi.waitFor(() => expect(seen.at(-1)).toBe(`cancel:${id}`));
      seen.pop();
    };
    return { deliver, settle, seen };
  }

  /** `App.tsx`가 브리지에 넘기는 값과 같다. `deviceSecret`은 노출되지 않는다. */
  const desktopAuth = (): Partial<RemoteAistroBridgeOptions> => {
    const { signRequest, verifyControlFrames } = createDesktopRemoteSession({
      hostId: 'h', deviceId: 'dev', deviceSecret: SECRET, accessToken: ACCESS, refreshToken: 'r', baseUrl: 'http://x',
    }).auth;
    return { signRequest, verifyControlFrames };
  };

  it.each([
    ['deviceSecret', (): Partial<RemoteAistroBridgeOptions> => ({ deviceSecret: SECRET })],
    ['데스크톱 세션', desktopAuth],
  ])('%s 연결은 미서명·변조·시각 초과·재전송 프레임을 버린다', async (_name, options) => {
    const { deliver, settle, seen } = await fakeHost(options());
    const good = signHostControlFrame(SECRET, request('good'));
    deliver(request('unsigned'));
    deliver({ type: 'peer-action-cancel', requestId: 'unsigned-cancel' });
    deliver({ ...good, payload: { command: 'format c:' } });
    deliver({ ...good, riskTier: 'R0' });
    deliver({ ...good, ts: good.ts + 1 });
    deliver({ ...good, requestId: 'renamed' });
    deliver(signHostControlFrame('cd'.repeat(32), request('other-device')));
    deliver(signHostControlFrame(SECRET, request('stale'), Date.now() - 32_000));
    deliver(signHostControlFrame(SECRET, request('future'), Date.now() + 32_000));
    await settle();
    expect(seen).toEqual([]);
    deliver(good);
    deliver(good);
    deliver(signHostControlFrame(SECRET, { type: 'peer-action-cancel', requestId: 'good' }));
    await settle();
    expect(seen).toEqual(['request:good', 'cancel:good']);
  });

  it('서명 콜백만 넘기는 이전 호출부는 기존처럼 받는다', async () => {
    const { deliver, seen } = await fakeHost({ signRequest: async () => 'sig' });
    deliver(request('legacy'));
    expect(seen).toEqual(['request:legacy']);
  });

  it('실제 호스트가 보낸 요청과 취소는 서명되어 브리지까지 도달한다', async () => {
    const { server, origin } = await startServer();
    const { bridge } = createBridge({ url: origin, deviceSecret: SECRET });
    const cancelled = vi.fn();
    bridge.onPeerActionCancel(cancelled);
    bridge.onPeerActionRequest((frame) => {
      if (frame.action === 'peer:adb-devices') bridge.sendPeerActionResult({ requestId: frame.requestId, ok: true, result: frame.payload });
    });
    await connect(bridge);
    bridge.sendPeerHello({
      hostname: 'pc', platform: 'win32', appVersion: '9.9.9', allowLevel: 'full-with-approval', adbAvailable: false, adbDevices: [],
    });
    const registry = server.getPeerRegistry();
    await vi.waitFor(() => expect(registry.listPeers()).toHaveLength(1));
    const dispatch = { deviceId: 'dev', estopActive: false, projectPermissionMode: 'ask' };
    await expect(registry.dispatchAction({ ...dispatch, action: 'peer:adb-devices', payload: { 한글: [1.5, null] } }))
      .resolves.toMatchObject({ ok: true, result: { 한글: [1.5, null] } });
    const pending = registry.dispatchAction({ ...dispatch, action: 'peer:adb-install-apk', approved: true });
    registry.cancelAllPending('E-STOP');
    await expect(pending).resolves.toMatchObject({ code: 'PEER_CANCELLED' });
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  });
});

describe('REQ-2 페어링 응답 암호화', () => {
  async function startHost() {
    const service = createRemoteHostService({
      hostId: 'host-743', port: 0, bindHost: '127.0.0.1', verifyTotp: () => false,
      invoke: () => undefined, send: () => undefined, tunnelConfig: { mode: 'none' },
      gistConfig: { gistId: 'gist1', encKey32: randomBytes(32) },
    });
    cleanups.push(() => service.stop());
    const { port } = await service.start();
    const qr = JSON.parse(service.beginPairing().qrPayload) as { s: string; c: string; k: string };
    return { service, url: `http://127.0.0.1:${port}`, qr: { pairSessionId: qr.s, pairCode: qr.c, pairSecret: qr.k } };
  }

  it('새 클라이언트는 암호화 응답으로 페어링하고 회선에 비밀값이 드러나지 않는다', async () => {
    const { url, qr, service } = await startHost();
    let wire = '';
    const paired = await requestRemotePairing({
      qr: { ...qr, lanUrl: url } as never, deviceName: '노트북', totpCode: '', clientId: 'client-id-743',
    }, {
      fetchImpl: async (input, init) => {
        const response = await fetch(input, init);
        wire = await response.clone().text();
        return response;
      },
    });
    expect(service.listDevices()).toMatchObject([{ deviceId: paired.deviceId }]);
    expect(paired.deviceSecret).toMatch(/^[a-f0-9]{64}$/);
    expect(paired).toMatchObject({ hostId: 'host-743', trustTier: 'trusted', gistId: 'gist1' });
    expect(Object.keys(JSON.parse(wire)).sort()).toEqual(['ciphertext', 'enc', 'iv']);
    for (const secret of [paired.deviceSecret, paired.accessToken, paired.refreshToken]) expect(wire).not.toContain(secret);
  });

  it('암호화를 알리지 않은 이전 클라이언트에는 평문으로 응답한다', async () => {
    const { url, qr } = await startHost();
    const path = '/api/v1/pair/exchange';
    const rawBody = JSON.stringify({ pairSessionId: qr.pairSessionId, pairCode: qr.pairCode, deviceName: '구형', platform: 'android' });
    const timestampSec = Math.floor(Date.now() / 1000);
    const nonce = randomUUID();
    const response = await fetch(url + path, {
      method: 'POST', body: rawBody,
      headers: {
        'X-AIStro-Timestamp': String(timestampSec), 'X-AIStro-Nonce': nonce,
        'X-AIStro-Signature': signRemoteRequest(qr.pairSecret, { method: 'POST', pathWithQuery: path, timestampSec, nonce, rawBody }),
      },
    });
    expect(await response.json()).toMatchObject({ deviceSecret: expect.any(String), accessToken: expect.any(String) });
  });

  it('변조되었거나 다른 세션·키의 암호문은 거부하고, 이전 호스트의 평문은 받는다', async () => {
    const issued = { deviceId: 'd', deviceSecret: SECRET, accessToken: 'a', refreshToken: 'r' };
    const pair = (body: unknown) => requestRemotePairing({
      qr: { pairSessionId: 'sid', pairCode: '000000', pairSecret: SECRET, lanUrl: 'http://192.168.0.2:1' } as never,
      deviceName: 'pc', totpCode: '', clientId: 'client-id-743',
    }, { fetchImpl: async () => Response.json(body) });
    await expect(pair(encryptPairingResponse(SECRET, 'sid', issued))).resolves.toMatchObject(issued);
    await expect(pair(issued)).resolves.toMatchObject(issued);
    const sealed = encryptPairingResponse(SECRET, 'sid', issued);
    const bytes = Buffer.from(sealed.ciphertext, 'base64');
    bytes[0] = bytes[0]! ^ 1;
    for (const bad of [
      { ...sealed, ciphertext: bytes.toString('base64') },
      { ...sealed, enc: 'none' },
      encryptPairingResponse(SECRET, 'other-session', issued),
      encryptPairingResponse('cd'.repeat(32), 'sid', issued),
    ]) await expect(pair(bad)).rejects.toThrow('페어링 응답을 확인하지 못했습니다');
  });
});

describe('REQ-2 원격 프리뷰 CSP', () => {
  it("'self' 없이 티켓 경로만 허용한다", () => {
    const csp = buildPreviewCsp('192.168.0.9:48712', 'abc');
    const source = 'http://192.168.0.9:48712/api/v1/preview/abc/ https://192.168.0.9:48712/api/v1/preview/abc/';
    expect(csp).not.toContain("'self'");
    for (const directive of [
      `script-src 'unsafe-inline' ${source}`, `style-src 'unsafe-inline' ${source}`, `img-src ${source} data: blob:`,
      `font-src ${source} data:`, `media-src ${source} data: blob:`, `base-uri ${source}`,
    ]) expect(csp.split('; ')).toContain(directive);
  });

  it('호스트 헤더를 믿을 수 없으면 외부 경로를 열지 않는다', () => {
    for (const host of [undefined, "evil.test; script-src *"]) {
      const csp = buildPreviewCsp(host, 'abc');
      expect(csp).not.toMatch(/'self'|https?:|\*/);
      expect(csp.split('; ')).toContain("base-uri 'none'");
      expect(csp.split('; ')).toContain('img-src data: blob:');
    }
  });
});
