import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  EventRingBuffer,
  createRemoteHostServer,
  signRemoteRequest,
  type RemoteHostServer,
  type RemoteHostServerDeps,
} from '../../src/main/remote-host/index.js';

const DEVICE_A_SECRET = '0123456789abcdef0123456789abcdef';
const DEVICE_B_SECRET = 'fedcba9876543210fedcba9876543210';
const ACCESS_TOKEN = 'access-token-1';
const VALID_TOTP = '654321';

interface HttpResult {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

function plainRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

interface SignedRequestOptions {
  readonly method?: string;
  readonly path: string;
  readonly body?: string;
  readonly deviceId?: string;
  readonly secret?: string;
  readonly token?: string | null;
  readonly headers?: Record<string, string>;
  readonly nowSec?: number;
  readonly nonce?: string;
}

function signedRequest(port: number, options: SignedRequestOptions): Promise<HttpResult> {
  const method = options.method ?? 'GET';
  const body = options.body ?? '';
  const ts = options.nowSec ?? Math.floor(Date.now() / 1000);
  const nonce = options.nonce ?? randomBytes(16).toString('hex');
  const secret = options.secret ?? (options.deviceId === 'device-b' ? DEVICE_B_SECRET : DEVICE_A_SECRET);
  const signature = signRemoteRequest(secret, {
    method,
    pathWithQuery: options.path,
    timestampSec: ts,
    nonce,
    rawBody: body,
  });
  const headers: Record<string, string> = {
    'X-AIStro-Device-Id': options.deviceId ?? 'device-a',
    'X-AIStro-Timestamp': String(ts),
    'X-AIStro-Nonce': nonce,
    'X-AIStro-Signature': signature,
    ...(options.headers ?? {}),
  };
  if (options.path === '/api/v1/pair/exchange') delete headers['X-AIStro-Device-Id'];
  if (options.token !== null && options.token !== undefined) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  return plainRequest(port, method, options.path, headers, body === '' ? undefined : body);
}

interface TestServer {
  readonly handle: RemoteHostServer;
  readonly port: number;
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly send: ReturnType<typeof vi.fn>;
  readonly verifyTotp: ReturnType<typeof vi.fn>;
}

it.each(['readonly', 'standard', 'trusted'] as const)('예약 IPC 신뢰 등급 %s를 HTTP 경계에서 적용한다', async (tier) => {
  const server = await startTestServer({ resolveDeviceTrustTier: () => tier });
  const projectId = 'project-1';
  const roleKey = 'role-0';
  const invoke = (channel: string, request: unknown) => signedRequest(server.port, {
    method: 'POST',
    path: `/api/v1/ipc/invoke/${channel}`,
    token: ACCESS_TOKEN,
    body: JSON.stringify({ request }),
  });
  expect((await invoke('chat:queued-list', { projectId })).status).toBe(200);
  const mutation = await invoke('chat:queued-mutate', { projectId, roleKey, action: 'add', text: '예약' });
  expect(mutation.status).toBe(tier === 'readonly' ? 403 : 200);
  if (tier === 'readonly') expect(JSON.parse(mutation.body).code).toBe('TRUST_TIER_READONLY');
  expect((await invoke('chat:queued-sync', { projectId, roleKey, items: [] })).status).toBe(403);
  expect(server.handle.publishEvent('chat:queued-updated', { projectId, roleKey, items: [] })).not.toBeNull();
  expect(server.handle.publishEvent('chat:queued-command', { projectId, roleKey, action: 'remove' })).toBeNull();
});

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function startTestServer(overrides: Partial<RemoteHostServerDeps> = {}): Promise<TestServer> {
  const devices: Record<string, string> = { 'device-a': DEVICE_A_SECRET, 'device-b': DEVICE_B_SECRET };
  const invoke = vi.fn(async (channel: string, request: unknown) => ({ channel, request }));
  const send = vi.fn(async () => undefined);
  const verifyTotp = vi.fn(async (code: string) => code === VALID_TOTP);
  const deps: RemoteHostServerDeps = {
    hostId: 'host-test',
    version: '2.0.0',
    resolveDeviceSecret: (deviceId) => devices[deviceId],
    exchangePairing: async ({ body }) => {
      const parsed = body as { pairCode?: unknown; totpCode?: unknown };
      if (parsed.pairCode === 'PAIR-OK' && parsed.totpCode === VALID_TOTP) {
        return { deviceId: 'device-new', deviceSecret: 's'.repeat(32), accessToken: 'access-new', refreshToken: 'refresh-new' };
      }
      throw new Error('pairing rejected');
    },
    refreshAccessToken: async ({ body }) => {
      const parsed = body as { refreshToken?: unknown };
      if (parsed.refreshToken === 'refresh-1') return { accessToken: 'access-2', refreshToken: 'refresh-2' };
      return null;
    },
    verifyAccessToken: async (token) => token === ACCESS_TOKEN || token === 'access-2',
    verifyTotp,
    invoke,
    send,
    ...overrides,
  };
  const handle = createRemoteHostServer(deps);
  const address = await handle.start();
  const cleanup = async () => {
    await handle.close();
  };
  cleanups.push(cleanup);
  return { handle, port: address.port, invoke, send, verifyTotp };
}

// ---------------------------------------------------------------------------
// REQ-1: EventRingBuffer
// ---------------------------------------------------------------------------

describe('EventRingBuffer (REQ-1)', () => {
  it('기본 상한은 2,000건 / 10분이며 seq를 1부터 단조 증가시킨다', () => {
    const buffer = new EventRingBuffer();
    expect(buffer.maxEntries).toBe(2_000);
    expect(buffer.maxAgeMs).toBe(600_000);
    expect(buffer.latestSeq).toBe(0);
    expect(buffer.getAfter(0, 1_000)).toEqual({ events: [], resyncRequired: false, latestSeq: 0 });

    const first = buffer.push('chat:event', { n: 1 }, 1_000);
    const second = buffer.push('queue:changed', { n: 2 }, 2_000);
    const third = buffer.push('session:output', { n: 3 }, 3_000);
    expect([first.seq, second.seq, third.seq]).toEqual([1, 2, 3]);
    expect(first.at).toBe(new Date(1_000).toISOString());
    expect(first.channel).toBe('chat:event');
    expect(first.payload).toEqual({ n: 1 });

    const replay = buffer.getAfter(1, 3_500);
    expect(replay.resyncRequired).toBe(false);
    expect(replay.latestSeq).toBe(3);
    expect(replay.events.map((event) => event.seq)).toEqual([2, 3]);
  });

  it('afterSeq가 최신 seq와 같으면 빈 배열이고, 더 크면 재시작으로 resyncRequired:true를 반환한다', () => {
    const buffer = new EventRingBuffer();
    buffer.push('chat:event', { n: 1 }, 1_000);
    buffer.push('chat:event', { n: 2 }, 2_000);
    expect(buffer.getAfter(2, 2_500)).toEqual({ events: [], resyncRequired: false, latestSeq: 2 });
    expect(buffer.getAfter(99, 2_500)).toEqual({ events: [], resyncRequired: true, latestSeq: 2 });
  });

  it('maxEntries를 넘기면 가장 오래된 항목부터 축출하고 누락 구간은 resyncRequired:true로 표시한다', () => {
    const buffer = new EventRingBuffer({ maxEntries: 3 });
    for (let i = 1; i <= 5; i += 1) buffer.push('chat:event', { i }, i * 1_000);

    const gap = buffer.getAfter(1, 5_500);
    expect(gap).toEqual({ events: [], resyncRequired: true, latestSeq: 5 });

    const contiguous = buffer.getAfter(2, 5_500);
    expect(contiguous.resyncRequired).toBe(false);
    expect(contiguous.events.map((event) => event.seq)).toEqual([3, 4, 5]);
  });

  it('maxAgeMs가 지난 이벤트는 제거되며 오래된 afterSeq는 resyncRequired:true가 된다', () => {
    const buffer = new EventRingBuffer({ maxEntries: 100, maxAgeMs: 600_000 });
    buffer.push('chat:event', { i: 1 }, 1_000);
    buffer.push('chat:event', { i: 2 }, 2_000);
    buffer.push('chat:event', { i: 3 }, 3_000);

    // now = 603_000: seq 1(age 602s), seq 2(age 601s), seq 3(age 600s) 모두 만료
    expect(buffer.getAfter(2, 603_000)).toEqual({ events: [], resyncRequired: true, latestSeq: 3 });

    buffer.push('chat:event', { i: 4 }, 4_000);
    // now = 4_500: seq 4만 유효, afterSeq=3이면 누락 0건
    const replay = buffer.getAfter(3, 4_500);
    expect(replay).toEqual({ events: [expect.objectContaining({ seq: 4 })], resyncRequired: false, latestSeq: 4 });
    // afterSeq=2이면 seq 3이 만료되어 누락 → resync
    expect(buffer.getAfter(2, 4_500)).toEqual({ events: [], resyncRequired: true, latestSeq: 4 });
  });
});

// ---------------------------------------------------------------------------
// REQ-2: HTTP 3겹 보안 문지기·인증·RPC 디스패처
// ---------------------------------------------------------------------------

describe('원격 호스트 HTTP 서버 (REQ-2)', () => {
  it('일반 브라우저 GET / 및 서명 없는 요청은 Server 헤더 없는 빈 본문 404로 응답한다', async () => {
    const server = await startTestServer();

    const browser = await plainRequest(server.port, 'GET', '/');
    expect(browser.status).toBe(404);
    expect(browser.body).toBe('');
    expect(browser.headers.server).toBeUndefined();

    const unsignedHealth = await plainRequest(server.port, 'GET', '/api/v1/health');
    expect(unsignedHealth.status).toBe(404);
    expect(unsignedHealth.body).toBe('');
    expect(unsignedHealth.headers.server).toBeUndefined();

    const unknownDevice = await signedRequest(server.port, {
      path: '/api/v1/health', deviceId: 'device-x', secret: DEVICE_A_SECRET,
    });
    expect(unknownDevice.status).toBe(404);
    expect(unknownDevice.body).toBe('');

    const badSignature = await signedRequest(server.port, {
      path: '/api/v1/health', secret: 'wrong-secret',
    });
    expect(badSignature.status).toBe(404);
    expect(badSignature.body).toBe('');

    const staleTimestamp = await signedRequest(server.port, {
      path: '/api/v1/health', nowSec: Math.floor(Date.now() / 1000) - 300,
    });
    expect(staleTimestamp.status).toBe(404);

    const nonce = randomBytes(16).toString('hex');
    const first = await signedRequest(server.port, { path: '/api/v1/health', nonce });
    expect(first.status).toBe(200);
    const replayed = await signedRequest(server.port, { path: '/api/v1/health', nonce });
    expect(replayed.status).toBe(404);
    expect(replayed.body).toBe('');
  });

  it('Capacitor/로컬 네이티브 클라이언트 Origin의 OPTIONS 프리플라이트(PNA 포함)만 204로 허용하고 외부 Origin은 404로 차단한다', async () => {
    const server = await startTestServer();

    const allowed = await plainRequest(server.port, 'OPTIONS', '/api/v1/pair/exchange', {
      Origin: 'https://localhost',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type, x-aistro-timestamp, x-aistro-nonce, x-aistro-signature',
      'Access-Control-Request-Private-Network': 'true',
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://localhost');
    expect(allowed.headers['access-control-allow-private-network']).toBe('true');
    expect(String(allowed.headers['access-control-allow-headers'] ?? '')).toContain('X-AIStro-Timestamp');
    expect(String(allowed.headers['access-control-allow-headers'] ?? '')).toContain('X-AIStro-Signature');

    const external = await plainRequest(server.port, 'OPTIONS', '/api/v1/pair/exchange', {
      Origin: 'https://evil.example',
      'Access-Control-Request-Method': 'POST',
    });
    expect(external.status).toBe(404);
    expect(external.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('유효 HMAC + Bearer로 health 200, ALLOW 200, LOCAL_ONLY 403, 미등록 404를 반환한다', async () => {
    const server = await startTestServer();

    const health = await signedRequest(server.port, { path: '/api/v1/health', token: ACCESS_TOKEN });
    expect(health.status).toBe(200);
    const healthBody = JSON.parse(health.body) as { bootId?: unknown };
    expect(healthBody).toEqual(expect.objectContaining({ hostId: 'host-test', version: '2.0.0', estop: false, lastSeq: 0 }));
    expect(healthBody.bootId).toEqual(expect.any(String));
    expect(String(healthBody.bootId).length).toBeGreaterThan(0);

    const requestBody = JSON.stringify({ request: { sessionId: 's1', text: 'hello' } });
    const allowed = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/chat:send',
      body: requestBody,
      token: ACCESS_TOKEN,
      headers: { 'Content-Type': 'application/json' },
    });
    expect(allowed.status).toBe(200);
    expect(JSON.parse(allowed.body)).toEqual({
      ok: true,
      data: { channel: 'chat:send', request: { sessionId: 's1', text: 'hello' } },
    });
    expect(server.invoke).toHaveBeenCalledWith('chat:send', { sessionId: 's1', text: 'hello' });

    const localOnly = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/chat:pick-attachments',
      body: JSON.stringify({ request: {} }),
      token: ACCESS_TOKEN,
    });
    expect(localOnly.status).toBe(403);
    expect(JSON.parse(localOnly.body)).toEqual({ ok: false, code: 'LOCAL_ONLY_CHANNEL' });
    expect(server.invoke).not.toHaveBeenCalledWith('chat:pick-attachments', expect.anything());

    const forbidden = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/unknown:channel',
      body: JSON.stringify({ request: {} }),
      token: ACCESS_TOKEN,
    });
    expect(forbidden.status).toBe(404);
    expect(forbidden.body).toBe('');

    const missingBearer = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/chat:send',
      body: requestBody,
      token: null,
    });
    expect(missingBearer.status).toBe(401);

    const invalidBearer = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/chat:send',
      body: requestBody,
      token: 'wrong-token',
    });
    expect(invalidBearer.status).toBe(401);

    // 단독 조회 health에도 Bearer가 필요 없음을 확인(1겹 통과 시 200)
    const healthWithoutBearer = await signedRequest(server.port, { path: '/api/v1/health' });
    expect(healthWithoutBearer.status).toBe(200);
  });

  it('POST /api/v1/auth/refresh는 1겹 통과 후 refreshAccessToken 결과를 반환한다', async () => {
    const server = await startTestServer();
    const ok = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      body: JSON.stringify({ refreshToken: 'refresh-1' }),
    });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ accessToken: 'access-2', refreshToken: 'refresh-2' });

    const rejected = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      body: JSON.stringify({ refreshToken: 'nope' }),
    });
    expect(rejected.status).toBe(401);

    const unsigned = await plainRequest(server.port, 'POST', '/api/v1/auth/refresh', {}, '{}');
    expect(unsigned.status).toBe(404);
    expect(unsigned.body).toBe('');
  });

  it('헬스 체크 estop 값은 isEstop DI를 반영한다', async () => {
    const server = await startTestServer({ isEstop: () => true });
    const health = await signedRequest(server.port, { path: '/api/v1/health' });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body).estop).toBe(true);
  });

  it('requires pairing HMAC and burns only the session that reaches its attempt limit', async () => {
    const sessions = new Set(['s', 't']);
    const server = await startTestServer({
      resolvePairingSecret: id => sessions.has(id) ? DEVICE_A_SECRET : undefined,
      discardPairingSession: id => { sessions.delete(id); },
    });
    const path = '/api/v1/pair/exchange';
    const body = (id: string, pairCode: string) =>
      JSON.stringify({ pairSessionId: id, pairCode, totpCode: VALID_TOTP });
    const exchange = (id: string, pairCode: string) =>
      signedRequest(server.port, { method: 'POST', path, body: body(id, pairCode) });

    const unsigned = await plainRequest(server.port, 'POST', path, {}, body('s', 'PAIR-OK'));
    expect(unsigned).toMatchObject({ status: 404, body: '' });
    for (const status of [401, 401, 401, 401, 423]) {
      expect((await exchange('s', 'INCORRECT')).status).toBe(status);
    }
    expect((await exchange('s', 'PAIR-OK'))).toMatchObject({ status: 404, body: '' });
    expect((await exchange('t', 'PAIR-OK')).status).toBe(200);
  });

  it('locks a device after five invalid TOTP submissions', async () => {
    const server = await startTestServer();
    for (const status of [403, 403, 403, 403, 423]) {
      const result = await signedRequest(server.port, {
        method: 'POST', path: '/api/v1/ipc/send/gate:decide',
        token: ACCESS_TOKEN, body: JSON.stringify({ payload: { decision: 'send' }, totpCode: '000000' }),
      });
      expect(result.status).toBe(status);
    }
    expect(server.send).not.toHaveBeenCalled();
  });

  it('본문이 2 MiB 상한(옵션)을 초과하면 413으로 거부한다', async () => {
    const server = await startTestServer({ maxBodyBytes: 128 });
    const largeBody = JSON.stringify({ request: { text: 'x'.repeat(400) } });
    const oversize = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/chat:send',
      body: largeBody,
      token: ACCESS_TOKEN,
    });
    expect(oversize.status).toBe(413);
    expect(server.invoke).not.toHaveBeenCalled();

    const pairOversize = await plainRequest(server.port, 'POST', '/api/v1/pair/exchange', { 'Content-Type': 'application/json' }, largeBody);
    expect(pairOversize).toMatchObject({ status: 404, body: '' });
  });

  it('기본 본문 상한은 2 MiB이다', async () => {
    const handle = createRemoteHostServer({
      hostId: 'h', version: '2.0.0',
      resolveDeviceSecret: () => null,
      exchangePairing: async () => null,
      refreshAccessToken: async () => null,
      verifyAccessToken: async () => false,
      verifyTotp: async () => false,
      invoke: async () => null,
      send: async () => undefined,
    });
    expect(handle.maxBodyBytes).toBe(2 * 1024 * 1024);
  });
});

// ---------------------------------------------------------------------------
// REQ-2: 3겹 TOTP·E-STOP
// ---------------------------------------------------------------------------

describe('원격 호스트 TOTP·E-STOP (REQ-2)', () => {
  it('TOTP_REQUIRED 채널은 누락 403 TOTP_REQUIRED, 오류 403 TOTP_INVALID, 유효 200으로 처리한다', async () => {
    const server = await startTestServer();
    const body = JSON.stringify({ request: { projectId: 'p1' } });

    const missing = await signedRequest(server.port, {
      method: 'POST', path: '/api/v1/ipc/invoke/project:delete', body, token: ACCESS_TOKEN,
    });
    expect(missing.status).toBe(403);
    expect(JSON.parse(missing.body)).toEqual({ ok: false, code: 'TOTP_REQUIRED' });

    const wrongHeader = await signedRequest(server.port, {
      method: 'POST', path: '/api/v1/ipc/invoke/project:delete', body, token: ACCESS_TOKEN,
      headers: { 'X-AIStro-Totp': '000000' },
    });
    expect(wrongHeader.status).toBe(403);
    expect(JSON.parse(wrongHeader.body)).toEqual({ ok: false, code: 'TOTP_INVALID' });

    const wrongBody = await signedRequest(server.port, {
      method: 'POST', path: '/api/v1/ipc/invoke/project:delete', token: ACCESS_TOKEN,
      body: JSON.stringify({ request: { projectId: 'p1' }, totpCode: '111111' }),
    });
    expect(wrongBody.status).toBe(403);
    expect(JSON.parse(wrongBody.body)).toEqual({ ok: false, code: 'TOTP_INVALID' });

    const validHeader = await signedRequest(server.port, {
      method: 'POST', path: '/api/v1/ipc/invoke/project:delete', body, token: ACCESS_TOKEN,
      headers: { 'X-AIStro-Totp': VALID_TOTP },
    });
    expect(validHeader.status).toBe(200);
    expect(JSON.parse(validHeader.body)).toEqual({
      ok: true,
      data: { channel: 'project:delete', request: { projectId: 'p1' } },
    });

    const validBody = await signedRequest(server.port, {
      method: 'POST', path: '/api/v1/ipc/invoke/project:delete', token: ACCESS_TOKEN,
      body: JSON.stringify({ request: { projectId: 'p2' }, totpCode: VALID_TOTP }),
    });
    expect(validBody.status).toBe(200);
    expect(server.verifyTotp).toHaveBeenCalledWith(VALID_TOTP);
  });

  it('동적 정책(settings:global-update 안전 필드)은 TOTP 없이 ALLOW된다', async () => {
    const server = await startTestServer();
    const safe = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/settings:global-update',
      body: JSON.stringify({ request: { patch: { awayMode: true } } }),
      token: ACCESS_TOKEN,
    });
    expect(safe.status).toBe(200);
    expect(JSON.parse(safe.body).ok).toBe(true);
  });

  it('chain:estop은 TOTP 없이 즉시 204로 실행한다', async () => {
    const server = await startTestServer();
    const estop = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/send/chain:estop',
      body: JSON.stringify({ payload: { source: 'remote' } }),
      token: ACCESS_TOKEN,
    });
    expect(estop.status).toBe(204);
    expect(estop.body).toBe('');
    expect(server.send).toHaveBeenCalledWith('chain:estop', { source: 'remote' });

    const gateSend = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/send/gate:decide',
      body: JSON.stringify({ payload: { decision: 'send' } }),
      token: ACCESS_TOKEN,
    });
    expect(gateSend.status).toBe(403);
    expect(JSON.parse(gateSend.body)).toEqual({ ok: false, code: 'TOTP_REQUIRED' });

    const gateHold = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/send/gate:decide',
      body: JSON.stringify({ payload: { decision: 'hold' } }),
      token: ACCESS_TOKEN,
    });
    expect(gateHold.status).toBe(204);
    expect(server.send).toHaveBeenCalledWith('gate:decide', { decision: 'hold' });

    const forbiddenSend = await signedRequest(server.port, {
      method: 'POST',
      path: '/api/v1/ipc/send/not-a-channel',
      body: JSON.stringify({ payload: {} }),
      token: ACCESS_TOKEN,
    });
    expect(forbiddenSend.status).toBe(404);
    expect(forbiddenSend.body).toBe('');
  });
});

// ---------------------------------------------------------------------------
// REQ-2: 경량 RFC 6455 WebSocket
// ---------------------------------------------------------------------------

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | length]);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  const masked = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) {
    masked[i] = (payload[i] as number) ^ (mask[i % 4] as number);
  }
  return Buffer.concat([header, mask, masked]);
}

class TestWsClient {
  private readonly socket: net.Socket;
  private acc: Buffer = Buffer.alloc(0);
  private readonly frames: Array<Record<string, unknown>> = [];
  private readonly waiters: Array<{
    readonly predicate: (frame: Record<string, unknown>) => boolean;
    readonly resolve: (frame: Record<string, unknown>) => void;
    readonly timer: NodeJS.Timeout;
  }> = [];
  private closed = false;
  readonly closedPromise: Promise<void>;
  private resolveClosed!: () => void;
  receivedCloseFrame = false;

  constructor(socket: net.Socket, head?: Buffer) {
    this.socket = socket;
    this.closedPromise = new Promise<void>((resolve) => { this.resolveClosed = resolve; });
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('close', () => this.markClosed());
    socket.on('error', () => this.markClosed());
    socket.on('end', () => this.markClosed());
    if (head && head.length > 0) this.onData(head);
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.resolveClosed();
  }

  private onData(chunk: Buffer): void {
    this.acc = Buffer.concat([this.acc, chunk]);
    for (;;) {
      if (this.acc.length < 2) return;
      const b0 = this.acc[0] as number;
      const b1 = this.acc[1] as number;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.acc.length < 4) return;
        length = this.acc.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.acc.length < 10) return;
        length = Number(this.acc.readBigUInt64BE(2));
        offset = 10;
      }
      let maskKey: Buffer | null = null;
      if (masked) {
        if (this.acc.length < offset + 4) return;
        maskKey = this.acc.subarray(offset, offset + 4);
        offset += 4;
      }
      if (this.acc.length < offset + length) return;
      let payload = Buffer.from(this.acc.subarray(offset, offset + length));
      if (maskKey) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] = (payload[i] as number) ^ (maskKey[i % 4] as number);
        }
      }
      this.acc = Buffer.from(this.acc.subarray(offset + length));
      if (opcode === 0x1) {
        const frame = JSON.parse(payload.toString('utf8')) as Record<string, unknown>;
        const index = this.waiters.findIndex((waiter) => waiter.predicate(frame));
        if (index >= 0) {
          const waiter = this.waiters.splice(index, 1)[0];
          if (waiter) {
            clearTimeout(waiter.timer);
            waiter.resolve(frame);
          }
        } else {
          this.frames.push(frame);
        }
      } else if (opcode === 0x8) {
        this.receivedCloseFrame = true;
        this.socket.end();
        this.markClosed();
      }
    }
  }

  sendJson(value: Record<string, unknown>): void {
    this.socket.write(encodeWsFrame(0x1, Buffer.from(JSON.stringify(value), 'utf8')));
  }

  sendUnmaskedPing(): void {
    this.socket.write(Buffer.from([0x89, 0x00]));
  }

  waitForFrame(predicate: (frame: Record<string, unknown>) => boolean | undefined, timeoutMs = 2_000): Promise<Record<string, unknown>> {
    const index = this.frames.findIndex((frame) => Boolean(predicate(frame)));
    if (index >= 0) {
      const [frame] = this.frames.splice(index, 1);
      return Promise.resolve(frame as Record<string, unknown>);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((waiter) => waiter.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error('WebSocket 프레임 대기 시간 초과'));
      }, timeoutMs);
      this.waiters.push({ predicate: (frame) => Boolean(predicate(frame)), resolve, timer });
    });
  }

  async expectNoFrame(predicate: (frame: Record<string, unknown>) => boolean, waitMs = 150): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    expect(this.frames.some((frame) => predicate(frame))).toBe(false);
  }

  close(): void {
    this.socket.destroy();
    this.markClosed();
  }
}

interface UpgradeSuccess {
  readonly upgraded: true;
  readonly status: number;
  readonly client: TestWsClient;
}

interface UpgradeFailure {
  readonly upgraded: false;
  readonly status: number;
  readonly body: string;
  readonly headers: http.IncomingHttpHeaders;
}

function connectWs(
  port: number,
  path: string,
  options: { readonly signed?: boolean; readonly token?: string | null; readonly deviceId?: string } = {},
): Promise<UpgradeSuccess | UpgradeFailure> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      'Sec-WebSocket-Version': '13',
    };
    if (options.signed !== false) {
      const ts = Math.floor(Date.now() / 1000);
      const nonce = randomBytes(16).toString('hex');
      const deviceId = options.deviceId ?? 'device-a';
      const secret = deviceId === 'device-b' ? DEVICE_B_SECRET : DEVICE_A_SECRET;
      headers['X-AIStro-Device-Id'] = deviceId;
      headers['X-AIStro-Timestamp'] = String(ts);
      headers['X-AIStro-Nonce'] = nonce;
      headers['X-AIStro-Signature'] = signRemoteRequest(secret, {
        method: 'GET',
        pathWithQuery: path,
        timestampSec: ts,
        nonce,
      });
    }
    if (options.token !== null && options.token !== undefined) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path, headers });
    req.on('upgrade', (res, socket, head) => {
      socket.on('error', () => undefined);
      const client = new TestWsClient(socket, head);
      cleanups.push(() => client.close());
      resolve({ upgraded: true, status: res.statusCode ?? 0, client });
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          upgraded: false,
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          headers: res.headers,
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('원격 호스트 WebSocket (REQ-2)', () => {
  it('accepts one ticket upgrade and applies RPC policy to sends', async () => {
    const server = await startTestServer();
    const issued = await signedRequest(server.port, { method: 'POST', path: '/api/v1/ws-ticket', token: ACCESS_TOKEN });
    expect(issued.status).toBe(200);
    const path = '/ws/v1/events?ticket=' + JSON.parse(issued.body).ticket;
    const connection = await connectWs(server.port, path, { signed: false });
    expect(connection.upgraded).toBe(true);
    if (!connection.upgraded) throw new Error('Expected upgrade');

    expect(await connectWs(server.port, path, { signed: false })).toMatchObject({ status: 404, body: '' });
    connection.client.sendJson({ type: 'send', id: 1, channel: 'gate:decide', payload: { decision: 'send' } });
    expect(await connection.client.waitForFrame(frame => frame.id === 1))
      .toMatchObject({ type: 'send-result', ok: false, code: 'TOTP_REQUIRED' });
    expect(server.send).not.toHaveBeenCalled();

    connection.client.sendJson({ type: 'send', id: 2, channel: 'gate:decide', payload: { decision: 'hold' } });
    expect(await connection.client.waitForFrame(frame => frame.id === 2))
      .toMatchObject({ type: 'send-result', ok: true, code: 'OK' });
    expect(server.send).toHaveBeenCalledOnce();

    connection.client.sendUnmaskedPing();
    await connection.client.closedPromise;
  });

  it('1겹 HMAC과 2겹 Bearer를 통과하지 못한 업그레이드는 빈 404로 종료한다', async () => {
    const server = await startTestServer();
    const unsigned = await connectWs(server.port, '/ws/v1/events?afterSeq=0', { signed: false, token: ACCESS_TOKEN });
    expect(unsigned.upgraded).toBe(false);
    if (!unsigned.upgraded) {
      expect(unsigned.status).toBe(404);
      expect(unsigned.body).toBe('');
      expect(unsigned.headers.server).toBeUndefined();
    }
    const noToken = await connectWs(server.port, '/ws/v1/events?afterSeq=0', { token: null });
    expect(noToken.upgraded).toBe(false);
    if (!noToken.upgraded) {
      expect(noToken.status).toBe(404);
      expect(noToken.body).toBe('');
    }
  });

  it('에뮬레이터 프레임은 연결된 소켓에만 전송하고 비상 정지 중에는 차단한다', async () => {
    const ringBuffer = new EventRingBuffer();
    let stopped = false;
    const server = await startTestServer({ ringBuffer, isEstop: () => stopped });
    const connected = await connectWs(server.port, '/ws/v1/events?afterSeq=0', { token: ACCESS_TOKEN });
    if (!connected.upgraded) throw new Error('WebSocket upgrade failed');
    const channel = 'remote-host:emulator-frame';
    const payload = { serial: 'emulator-5554', format: 'png', width: 640, height: 480, dataBase64: 'eA==', at: 1 };
    server.handle.publishEvent(channel, payload);
    expect(await connected.client.waitForFrame(frame => frame.channel === channel)).toMatchObject({ channel, payload });
    expect(ringBuffer.getAfter(0).events).toMatchObject([{ channel, payload: null }]);
    stopped = true;
    expect(server.handle.publishEvent(channel, payload)).toBeNull();

    const reconnected = await connectWs(server.port, '/ws/v1/events?afterSeq=0', { token: ACCESS_TOKEN });
    if (!reconnected.upgraded) throw new Error('WebSocket upgrade failed');
    await reconnected.client.expectNoFrame(frame => frame.channel === channel);
  });

  it('publishEvent 수신, remote-approval:challenge 차단, ping→pong, disconnectDevice 즉시 종료를 수행한다', async () => {
    const server = await startTestServer();
    const connected = await connectWs(server.port, '/ws/v1/events?afterSeq=0', { token: ACCESS_TOKEN });
    expect(connected.upgraded).toBe(true);
    if (!connected.upgraded) return;
    const clientA = connected.client;

    const published = server.handle.publishEvent('chat:event', { message: 'hello' });
    expect(published).toMatchObject({ seq: 1, channel: 'chat:event', payload: { message: 'hello' } });
    const frame = await clientA.waitForFrame((f) => f.seq === 1);
    expect(frame).toMatchObject({ seq: 1, channel: 'chat:event', payload: { message: 'hello' } });
    expect(typeof frame.at).toBe('string');

    const blocked = server.handle.publishEvent('remote-approval:challenge', { code: '123456' });
    expect(blocked).toBeNull();
    await clientA.expectNoFrame((f) => f.channel === 'remote-approval:challenge');
    await clientA.expectNoFrame((f) => f.seq === 2);

    clientA.sendJson({ type: 'ping', ts: 12345 });
    const pong = await clientA.waitForFrame((f) => f.type === 'pong');
    expect(pong).toMatchObject({ type: 'pong', ts: 12345 });

    const connectedB = await connectWs(server.port, '/ws/v1/events?afterSeq=1', { token: ACCESS_TOKEN, deviceId: 'device-b' });
    expect(connectedB.upgraded).toBe(true);
    if (!connectedB.upgraded) return;
    const clientB = connectedB.client;

    server.handle.publishEvent('queue:changed', { count: 2 });
    const frameB = await clientB.waitForFrame((f) => f.seq === 2);
    expect(frameB).toMatchObject({ seq: 2, channel: 'queue:changed', payload: { count: 2 } });
    await clientA.waitForFrame((f) => f.seq === 2);

    const disconnected = server.handle.disconnectDevice('device-a');
    expect(disconnected).toBe(1);
    await Promise.race([
      clientA.closedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('disconnectDevice 후 소켓이 닫히지 않음')), 1_000)),
    ]);
    expect(clientA.receivedCloseFrame).toBe(true);

    // device-b 소켓은 유지되며 새 이벤트를 계속 수신한다
    server.handle.publishEvent('queue:changed', { count: 3 });
    const frameB2 = await clientB.waitForFrame((f) => f.seq === 3);
    expect(frameB2).toMatchObject({ seq: 3, payload: { count: 3 } });
  });

  it('afterSeq 누락 이벤트를 재전송하고 버퍼 범위를 벗어나면 resync-required를 보낸다', async () => {
    const server = await startTestServer({ ringBuffer: new EventRingBuffer({ maxEntries: 3, maxAgeMs: 600_000 }) });
    for (let i = 1; i <= 5; i += 1) {
      server.handle.publishEvent('chat:event', { i });
    }

    const stale = await connectWs(server.port, '/ws/v1/events?afterSeq=0', { token: ACCESS_TOKEN });
    expect(stale.upgraded).toBe(true);
    if (!stale.upgraded) return;
    const resync = await stale.client.waitForFrame((f) => f.type === 'resync-required');
    expect(resync).toEqual(expect.objectContaining({ type: 'resync-required', currentSeq: 5 }));
    expect(resync.bootId).toEqual(expect.any(String));
    await stale.client.expectNoFrame((f) => typeof f.seq === 'number');

    const replay = await connectWs(server.port, '/ws/v1/events?afterSeq=3', { token: ACCESS_TOKEN });
    expect(replay.upgraded).toBe(true);
    if (!replay.upgraded) return;
    expect((await replay.client.waitForFrame((f) => f.seq === 4)).payload).toEqual({ i: 4 });
    expect((await replay.client.waitForFrame((f) => f.seq === 5)).payload).toEqual({ i: 5 });

    server.handle.publishEvent('chat:event', { i: 6 });
    expect(await replay.client.waitForFrame((f) => f.seq === 6)).toMatchObject({ seq: 6, payload: { i: 6 } });
  });

  it('GET /api/v1/health의 lastSeq는 버퍼의 최신 seq를 반영한다', async () => {
    const server = await startTestServer();
    server.handle.publishEvent('chat:event', { n: 1 });
    server.handle.publishEvent('session:state', { n: 2 });
    const health = await signedRequest(server.port, { path: '/api/v1/health', token: ACCESS_TOKEN });
    expect(JSON.parse(health.body).lastSeq).toBe(2);
  });
});
