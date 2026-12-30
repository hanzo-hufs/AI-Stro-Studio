import { randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import http, { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type net from 'node:net';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GIST_FILENAME,
  createRemoteHostService,
  decryptGistEndpointPayload,
  encryptGistEndpointPayload,
  signRemoteRequest,
  type GistEndpointEnvelope,
  type RemoteHostService,
  type RemoteHostServiceDeps,
  type TunnelProcess,
} from '../../src/main/remote-host/index.js';

const VALID_TOTP = '654321';
const GIST_ID = 'abcdef123456';
const QUICK_URL = 'https://bright-river-4821.trycloudflare.com';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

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
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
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
  readonly deviceId: string;
  readonly secret: string;
  readonly token?: string | null;
  readonly headers?: Record<string, string>;
}

function signedRequest(port: number, options: SignedRequestOptions): Promise<HttpResult> {
  const method = options.method ?? 'GET';
  const body = options.body ?? '';
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const signature = signRemoteRequest(options.secret, {
    method,
    pathWithQuery: options.path,
    timestampSec: ts,
    nonce,
    rawBody: body,
  });
  const headers: Record<string, string> = {
    'X-AIStro-Device-Id': options.deviceId,
    'X-AIStro-Timestamp': String(ts),
    'X-AIStro-Nonce': nonce,
    'X-AIStro-Signature': signature,
    ...(options.headers ?? {}),
  };
  if (options.token !== null && options.token !== undefined) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  return plainRequest(port, method, options.path, headers, body === '' ? undefined : body);
}

class MockTunnelProcess extends EventEmitter implements TunnelProcess {
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => {
    this.emit('close', 0);
    return true;
  });
}

interface MockGistServer {
  readonly apiBaseUrl: string;
  readonly requests: Array<{ method: string; url: string; body: string }>;
  readonly storedContent: () => string;
  setFailPatch: (fail: boolean) => void;
}

async function startMockGistServer(): Promise<MockGistServer> {
  const requests: Array<{ method: string; url: string; body: string }> = [];
  let files: Record<string, { content: string }> = {};
  let failPatch = false;
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const method = request.method ?? 'GET';
    requests.push({ method, url: request.url ?? '', body });
    response.setHeader('Content-Type', 'application/json');
    if (method === 'PATCH') {
      if (failPatch) {
        response.writeHead(500).end(JSON.stringify({ message: 'boom' }));
        return;
      }
      files = (JSON.parse(body) as { files: Record<string, { content: string }> }).files;
      response.end(JSON.stringify({ id: GIST_ID, public: false, files }));
      return;
    }
    if (method === 'GET' && request.url === `/gists/${GIST_ID}`) {
      response.end(JSON.stringify({ id: GIST_ID, public: false, files }));
      return;
    }
    response.writeHead(404).end(JSON.stringify({ message: 'not found' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Mock Gist 서버 시작 실패');
  return {
    apiBaseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    storedContent: () => files[GIST_FILENAME]?.content ?? '',
    setFailPatch: (value: boolean) => {
      failPatch = value;
    },
  };
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) {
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
    this.closedPromise = new Promise<void>((resolve) => {
      this.resolveClosed = resolve;
    });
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
      const payload = Buffer.from(this.acc.subarray(offset, offset + length));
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

  waitForFrame(predicate: (frame: Record<string, unknown>) => boolean, timeoutMs = 2_000): Promise<Record<string, unknown>> {
    const index = this.frames.findIndex((frame) => predicate(frame));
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
      this.waiters.push({ predicate, resolve, timer });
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

function connectWs(
  port: number,
  path: string,
  options: { readonly deviceId: string; readonly secret: string; readonly token: string },
): Promise<{ upgraded: true; client: TestWsClient } | { upgraded: false; status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const ts = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString('hex');
    const headers: Record<string, string> = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      'Sec-WebSocket-Version': '13',
      'X-AIStro-Device-Id': options.deviceId,
      'X-AIStro-Timestamp': String(ts),
      'X-AIStro-Nonce': nonce,
      'X-AIStro-Signature': signRemoteRequest(options.secret, {
        method: 'GET',
        pathWithQuery: path,
        timestampSec: ts,
        nonce,
      }),
      Authorization: `Bearer ${options.token}`,
    };
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path, headers });
    req.on('upgrade', (res, socket, head) => {
      socket.on('error', () => undefined);
      const client = new TestWsClient(socket as net.Socket, head);
      cleanups.push(() => client.close());
      resolve({ upgraded: true, client });
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({ upgraded: false, status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (check()) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('조건 대기 시간 초과'));
        return;
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

interface ServiceFixture {
  readonly service: RemoteHostService;
  readonly tunnel: MockTunnelProcess;
  readonly gist: MockGistServer;
  readonly encKey: Uint8Array;
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly send: ReturnType<typeof vi.fn>;
  readonly onStatusChanged: ReturnType<typeof vi.fn>;
  readonly start: () => Promise<number>;
}

async function createFixture(overrides: Partial<RemoteHostServiceDeps> = {}): Promise<ServiceFixture> {
  const gist = await startMockGistServer();
  const tunnel = new MockTunnelProcess();
  const encKey = randomBytes(32);
  const invoke = vi.fn(async (channel: string, request: unknown) => ({ channel, request }));
  const send = vi.fn(async () => undefined);
  const onStatusChanged = vi.fn();
  const deps: RemoteHostServiceDeps = {
    hostId: 'host-e2e-001',
    version: '2.0.0',
    verifyTotp: (code) => code === VALID_TOTP,
    invoke,
    send,
    tunnelConfig: {
      mode: 'quick',
      cloudflaredPath: 'cloudflared',
      spawnProcess: () => tunnel,
    },
    gistConfig: {
      token: 'gist-token',
      gistId: GIST_ID,
      encKey32: encKey,
      apiBaseUrl: gist.apiBaseUrl,
    },
    lanUrl: 'https://192.168.0.24:48712',
    port: 0,
    bindHost: '127.0.0.1',
    onStatusChanged,
    ...overrides,
  };
  const service = createRemoteHostService(deps);
  cleanups.push(async () => {
    await service.stop();
  });
  return {
    service,
    tunnel,
    gist,
    encKey,
    invoke,
    send,
    onStatusChanged,
    start: async () => {
      const status = await service.start();
      if (status.port === null) throw new Error('서비스 포트 없음');
      return status.port;
    },
  };
}

describe('RemoteHostService 풀 사이클 루프백 E2E', () => {
  it('터널 URL→암호화 Gist 갱신→페어링→RPC→WS→기기 폐기→종료를 관통한다', async () => {
    const fixture = await createFixture();
    const { service, tunnel, gist, encKey, invoke } = fixture;

    // 1. start(): HTTP/WS 서버 기동 후 Quick Tunnel 프로세스 시작
    const port = await fixture.start();
    expect(port).toBeGreaterThan(0);
    expect(service.getStatus()).toMatchObject({
      running: true,
      port,
      quickTunnelUrl: null,
      namedTunnelUrl: null,
      lanUrl: 'https://192.168.0.24:48712',
      deviceCount: 0,
      lastGistSyncAt: null,
      lastError: null,
    });

    // Quick Tunnel URL 수신 → 암호화 Secret Gist 자동 PATCH
    tunnel.stderr.write(`INF |  ${QUICK_URL}  |\n`);
    await waitFor(() => service.getStatus().lastGistSyncAt !== null);
    expect(service.getStatus().quickTunnelUrl).toBe(QUICK_URL);

    const patches = gist.requests.filter((request) => request.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0]?.url).toBe(`/gists/${GIST_ID}`);
    expect(patches[0]?.body).not.toContain('trycloudflare.com');
    expect(patches[0]?.body).not.toContain('192.168.0.24');
    const content = gist.storedContent();
    expect(content).not.toContain('trycloudflare.com');
    const envelope = JSON.parse(content) as GistEndpointEnvelope;
    const decrypted = decryptGistEndpointPayload(encKey, envelope);
    expect(decrypted.quickTunnelUrl).toBe(QUICK_URL);
    expect(decrypted.lanUrl).toBe('https://192.168.0.24:48712');
    expect(decrypted.namedTunnelUrl).toBeNull();
    expect(typeof decrypted.hostPublicKeyEd25519).toBe('string');
    expect(decrypted.hostPublicKeyEd25519.length).toBeGreaterThan(0);

    // 2. beginPairing() → QR 페이로드 → 실제 HTTP POST /api/v1/pair/exchange
    const offer = service.beginPairing();
    expect(offer.pairCode).toMatch(/^\d{6}$/);
    expect(offer.expiresAt).toBeGreaterThan(Date.now());
    const qr = JSON.parse(offer.qrPayload) as Record<string, unknown>;
    expect(qr).toMatchObject({
      v: 2,
      s: offer.pairSessionId,
      c: offer.pairCode,
      l: 'https://192.168.0.24:48712',
      q: QUICK_URL,
    });
    expect(typeof qr.k).toBe('string');

    const exchangeBody = JSON.stringify({
      pairSessionId: offer.pairSessionId,
      pairCode: offer.pairCode,
      totpCode: VALID_TOTP,
      deviceName: '테스트 랩탑',
      platform: 'win32',
    });
    const exchange = await signedRequest(port, {
      method: 'POST', path: '/api/v1/pair/exchange',
      deviceId: offer.pairSessionId, secret: String(qr.k), body: exchangeBody,
    });
    expect(exchange.status).toBe(200);
    const issued = JSON.parse(exchange.body) as {
      deviceId: string;
      deviceSecret: string;
      accessToken: string;
      refreshToken: string;
      hostId?: string;
      gistId?: string | null;
      gistHostId?: string | null;
      gistEncKey?: string | null;
    };
    expect(issued.hostId).toBe('host-e2e-001');
    expect(issued.gistId).toBe(GIST_ID);
    expect(issued.gistHostId).toBe(envelope.hostId);
    expect(issued.gistEncKey).toBe(Buffer.from(encKey).toString('base64'));
    expect(issued.deviceId).toBeTruthy();
    expect(issued.deviceSecret).toMatch(/^[a-f0-9]{64}$/);
    expect(issued.accessToken).toMatch(/^[a-f0-9]{64}$/);
    expect(issued.refreshToken).toMatch(/^[a-f0-9]{64}$/);
    expect(service.listDevices()).toEqual([
      expect.objectContaining({ deviceId: issued.deviceId, deviceName: '테스트 랩탑', platform: 'win32' }),
    ]);
    expect(JSON.stringify(service.listDevices())).not.toContain(issued.deviceSecret);
    expect(service.getStatus().deviceCount).toBe(1);

    // 3. 1겹 HMAC + 2겹 Bearer IPC 호출 + TOTP_REQUIRED 채널 차단/허용
    const listResult = await signedRequest(port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/project:list',
      body: JSON.stringify({ request: { id: 'req-1' } }),
      deviceId: issued.deviceId,
      secret: issued.deviceSecret,
      token: issued.accessToken,
    });
    expect(listResult.status).toBe(200);
    expect(JSON.parse(listResult.body)).toEqual({
      ok: true,
      data: { channel: 'project:list', request: { id: 'req-1' } },
    });
    expect(invoke).toHaveBeenCalledWith('project:list', { id: 'req-1' });

    // 신규 기기는 기본 trusted(DEC-610); standard로 하향 시 TOTP_REQUIRED 채널을 차단·OTP 허용 검증
    expect(service.setDeviceTrustTier(issued.deviceId, 'standard')?.trustTier).toBe('standard');
    const totpDenied = await signedRequest(port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/project:delete',
      body: JSON.stringify({ request: { projectId: 'p-1' } }),
      deviceId: issued.deviceId,
      secret: issued.deviceSecret,
      token: issued.accessToken,
    });
    expect(totpDenied.status).toBe(403);
    expect(JSON.parse(totpDenied.body)).toEqual({ ok: false, code: 'TOTP_REQUIRED' });

    const totpAllowed = await signedRequest(port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/project:delete',
      body: JSON.stringify({ request: { projectId: 'p-1' }, totpCode: VALID_TOTP }),
      deviceId: issued.deviceId,
      secret: issued.deviceSecret,
      token: issued.accessToken,
    });
    expect(totpAllowed.status).toBe(200);
    expect(invoke).toHaveBeenCalledWith('project:delete', { projectId: 'p-1' });

    // 4. 실제 WS 연결 → publishEvent 수신 + remote-approval:challenge 차단
    const wsPath = '/ws/v1/events?afterSeq=0';
    const connected = await connectWs(port, wsPath, {
      deviceId: issued.deviceId,
      secret: issued.deviceSecret,
      token: issued.accessToken,
    });
    expect(connected.upgraded).toBe(true);
    if (!connected.upgraded) return;
    const client = connected.client;

    const published = service.publishEvent('chat:event', { message: 'hello' });
    expect(published).toMatchObject({ seq: 1, channel: 'chat:event', payload: { message: 'hello' } });
    const frame = await client.waitForFrame((candidate) => candidate.seq === 1);
    expect(frame).toMatchObject({ seq: 1, channel: 'chat:event', payload: { message: 'hello' } });
    expect(typeof frame.at).toBe('string');

    const blocked = service.publishEvent('remote-approval:challenge', { code: '123456' });
    expect(blocked).toBeNull();
    await client.expectNoFrame((candidate) => candidate.channel === 'remote-approval:challenge');

    // 5. revokeDevice() → 활성 WS 소켓 즉시 종료 + 같은 키의 후속 요청 빈 404
    service.revokeDevice(issued.deviceId);
    expect(service.listDevices()).toEqual([]);
    expect(service.getStatus().deviceCount).toBe(0);
    await client.closedPromise;
    expect(client.receivedCloseFrame).toBe(true);

    const afterRevoke = await signedRequest(port, {
      method: 'POST',
      path: '/api/v1/ipc/invoke/project:list',
      body: JSON.stringify({ request: {} }),
      deviceId: issued.deviceId,
      secret: issued.deviceSecret,
      token: issued.accessToken,
    });
    expect(afterRevoke.status).toBe(404);
    expect(afterRevoke.body).toBe('');
    expect(afterRevoke.headers.server).toBeUndefined();

    // 6. stop() → 터널 프로세스 종료 + 서버 정리
    await service.stop();
    expect(tunnel.kill).toHaveBeenCalledWith('SIGKILL');
    expect(service.getStatus()).toMatchObject({ running: false, port: null });
    await expect(plainRequest(port, 'GET', '/api/v1/health')).rejects.toThrow();
  }, 15_000);

  it('Gist 갱신 실패 시 서버를 유지하고 lastError만 기록한다', async () => {
    const fixture = await createFixture();
    const { service, tunnel, gist } = fixture;
    await fixture.start();
    gist.setFailPatch(true);
    tunnel.stderr.write(`INF |  ${QUICK_URL}  |\n`);
    await waitFor(() => service.getStatus().lastError !== null);
    const status = service.getStatus();
    expect(status.running).toBe(true);
    expect(status.quickTunnelUrl).toBe(QUICK_URL);
    expect(status.lastGistSyncAt).toBeNull();
    expect(status.lastError).toBeTruthy();
    // 실패 후에도 서버가 응답한다
    const health = await plainRequest(status.port as number, 'GET', '/api/v1/health');
    expect(health.status).toBe(404);
    expect(health.body).toBe('');
  }, 10_000);

  it('gistConfig 없이도 페어링 QR을 만들고 named 모드 터널을 정리한다', async () => {
    const tunnel = new MockTunnelProcess();
    const service = createRemoteHostService({
      hostId: 'host-named-001',
      verifyTotp: () => true,
      invoke: () => null,
      send: () => undefined,
      tunnelConfig: {
        mode: 'named',
        cloudflaredPath: 'cloudflared',
        namedTunnelToken: 'named-token',
        namedTunnelUrl: 'https://remote.example.com',
        spawnProcess: () => tunnel,
      },
      port: 0,
      bindHost: '127.0.0.1',
    });
    cleanups.push(async () => {
      await service.stop();
    });
    const status = await service.start();
    expect(status.namedTunnelUrl).toBe('https://remote.example.com');
    const offer = service.beginPairing();
    const qr = JSON.parse(offer.qrPayload) as Record<string, unknown>;
    expect(qr.v).toBe(2);
    expect(qr.gistId).toBeUndefined();
    expect(qr.gistEncKey).toBeUndefined();
    expect(qr.n).toBe('https://remote.example.com');
    expect(qr.q).toBeUndefined();
    await service.stop();
    expect(tunnel.kill).toHaveBeenCalledWith('SIGKILL');
    expect(service.getStatus().running).toBe(false);
  });

  it('index.ts가 서비스와 기존 공개 심볼을 함께 re-export한다', async () => {
    const mod = await import('../../src/main/remote-host/index.js');
    expect(typeof mod.createRemoteHostService).toBe('function');
    expect(typeof mod.DeviceStore).toBe('function');
    expect(typeof mod.CloudflareTunnelManager).toBe('function');
    expect(typeof mod.GistDirectory).toBe('function');
    expect(typeof mod.encryptGistEndpointPayload).toBe('function');
    expect(mod.GIST_FILENAME).toBe('aistro-endpoint.enc.json');
    // 암호화 왕복 점검(모듈 re-export 정합 확인)
    const key = randomBytes(32);
    const envelope = encryptGistEndpointPayload(key, {
      hostId: '0123456789abcdef',
      updatedAt: '2026-12-21T04:30:00.000Z',
      payload: {
        quickTunnelUrl: QUICK_URL,
        namedTunnelUrl: null,
        lanUrl: null,
        lanCertSha256: null,
        hostPublicKeyEd25519: 'cHVibGljLWtleQ==',
        issuedAt: '2026-12-21T04:30:00.000Z',
        expiresAt: '2026-12-22T04:30:00.000Z',
      },
    });
    expect(decryptGistEndpointPayload(key, envelope).quickTunnelUrl).toBe(QUICK_URL);
  });
});
