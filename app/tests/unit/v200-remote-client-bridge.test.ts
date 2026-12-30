/**
 * TASK-488 (DEC-558 Beta 2.0.0 Phase 2 클라이언트) 회귀 TDD:
 * 1. WebCrypto AES-256-GCM Secret Gist 복호화 성공 & 태그 변조/만료 차단.
 * 2. 3단 엔드포인트 폴백 (LAN → Named Tunnel → Secret Gist 복호화 Quick Tunnel).
 * 3. `createRemoteAistroBridge`: HMAC 헤더, 401 Refresh 재시도, 403 TOTP_REQUIRED 재시도,
 *    `ipc.send` WS/HTTP 폴백, `ipc.on` 이벤트 수신, `afterSeq` 재연결, `resync-required`.
 * 4. `RemoteConnectModal` · `RemoteStatusBanner` SSR 렌더 & DEC-33 정적 가드.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteConnectModal, parsePairingQrPayload, validateManualHostUrl } from '../../src/renderer/components/remote/RemoteConnectModal';
import { RemoteStatusBanner } from '../../src/renderer/components/remote/RemoteStatusBanner';
import {
  MAX_RECONNECT_ATTEMPTS,
  createRemoteAistroBridge,
  decryptGistEndpointEnvelope,
  resolveRemoteEndpoint,
  sha256HexWebCrypto,
  signRemoteRequestWebCrypto,
  type GistEndpointEnvelope,
  type RemoteWebSocketLike,
  type ResolvedEndpoint,
} from '../../src/renderer/remote';

const TEST_DEVICE_ID = 'device-laptop-001';
const TEST_DEVICE_SECRET = 'super-secret-device-key-32-bytes!!';

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

async function encryptEnvelopeForTest(
  payload: Record<string, unknown>,
  keyBytes: Uint8Array,
  meta: { hostId?: string; updatedAt?: string } = {},
): Promise<GistEndpointEnvelope> {
  const hostId = meta.hostId ?? 'a1b2c3d4e5f60708';
  const updatedAt = meta.updatedAt ?? '2026-12-21T04:30:00.000Z';
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new Uint8Array(keyBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const additionalData = new TextEncoder().encode(`aistro-gist-v1\nAES-256-GCM\n${hostId}\n${updatedAt}`);
  const encrypted = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, tagLength: 128, additionalData },
      key,
      plaintext,
    ),
  );
  const ciphertext = encrypted.slice(0, encrypted.length - 16);
  const tag = encrypted.slice(encrypted.length - 16);
  return {
    v: 1,
    alg: 'AES-256-GCM',
    hostId,
    updatedAt,
    iv: bytesToBase64(iv),
    tag: bytesToBase64(tag),
    ciphertext: bytesToBase64(ciphertext),
  };
}

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

class FakeWebSocket implements RemoteWebSocketLike {
  readyState = 0;
  readonly sentFrames: string[] = [];
  readonly closedArgs: Array<{ code?: number; reason?: string }> = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(
    public readonly url: string,
    public readonly headers: Readonly<Record<string, string>>,
  ) {}

  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  send(data: string): void {
    this.sentFrames.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedArgs.push({ code, reason });
    this.emit('close', { code, reason });
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  triggerMessage(frame: unknown): void {
    this.emit('message', { data: JSON.stringify(frame) });
  }

  triggerClose(event: unknown = {}): void {
    this.readyState = 3;
    this.emit('close', event);
  }

  private emit(type: string, event: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      fn(event);
    }
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TASK-488 REQ-1 — WebCrypto AES-256-GCM Secret Gist 복호화', () => {
  it('유효한 AES-256-GCM 봉투를 정상 복호화하고 스키마를 반환한다', async () => {
    const keyBytes = new Uint8Array(32).fill(7);
    const envelope = await encryptEnvelopeForTest(
      {
        quickTunnelUrl: 'https://bright-river-4821.trycloudflare.com/',
        namedTunnelUrl: null,
        lanUrl: 'https://192.168.0.24:48712',
        lanCertSha256: 'AA:BB:CC',
        issuedAt: '2026-12-21T04:00:00.000Z',
        expiresAt: '2026-12-22T04:00:00.000Z',
      },
      keyBytes,
    );

    const decrypted = await decryptGistEndpointEnvelope(envelope, keyBytes, {
      nowMs: Date.parse('2026-12-21T05:00:00.000Z'),
    });
    expect(decrypted.quickTunnelUrl).toBe('https://bright-river-4821.trycloudflare.com');
    expect(decrypted.lanUrl).toBe('https://192.168.0.24:48712');
    expect(decrypted.namedTunnelUrl).toBeNull();
  });

  it('인증 태그(16바이트) 1비트라도 변조되면 즉시 예외를 던져 차단한다', async () => {
    const keyBytes = new Uint8Array(32).fill(9);
    const envelope = await encryptEnvelopeForTest(
      {
        quickTunnelUrl: 'https://valid-tunnel.trycloudflare.com',
        namedTunnelUrl: null,
        lanUrl: null,
        issuedAt: '2026-12-21T04:00:00.000Z',
        expiresAt: '2026-12-22T04:00:00.000Z',
      },
      keyBytes,
    );

    const tamperedTag = Buffer.from(envelope.tag, 'base64');
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0x01;
    const tamperedEnvelope: GistEndpointEnvelope = {
      ...envelope,
      tag: tamperedTag.toString('base64'),
    };

    await expect(
      decryptGistEndpointEnvelope(tamperedEnvelope, keyBytes, {
        nowMs: Date.parse('2026-12-21T05:00:00.000Z'),
      }),
    ).rejects.toThrow(/복호화/);
  });

  it('만료된 페이로드와 잘못된 키 길이를 거부한다', async () => {
    const keyBytes = new Uint8Array(32).fill(3);
    const envelope = await encryptEnvelopeForTest(
      {
        quickTunnelUrl: 'https://expired-tunnel.trycloudflare.com',
        namedTunnelUrl: null,
        lanUrl: null,
        issuedAt: '2026-12-20T04:00:00.000Z',
        expiresAt: '2026-12-21T04:00:00.000Z',
      },
      keyBytes,
    );

    await expect(
      decryptGistEndpointEnvelope(envelope, keyBytes, {
        nowMs: Date.parse('2026-12-21T05:00:00.000Z'),
      }),
    ).rejects.toThrow(/만료/);

    await expect(decryptGistEndpointEnvelope(envelope, new Uint8Array(16))).rejects.toThrow(/32바이트/);
  });
});

describe('TASK-488 REQ-1 — 3단 엔드포인트 자동 탐색기 폴백', () => {
  it('1순위 LAN 직결 성공 시 즉시 LAN 엔드포인트와 HMAC 헤더를 반환한다', async () => {
    const seenRequests: Array<{ url: string; headers: Headers }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      seenRequests.push({ url, headers: new Headers(init?.headers) });
      return makeJsonResponse(200, { hostId: 'host-1', version: '2.0.0', estop: false, lastSeq: 10 });
    };

    const resolved = await resolveRemoteEndpoint(
      {
        lanUrl: 'https://192.168.0.24:48712',
        namedTunnelUrl: 'https://aistro.example.com',
        deviceId: TEST_DEVICE_ID,
        deviceSecret: TEST_DEVICE_SECRET,
      },
      { fetchImpl, nowMs: () => 1_700_000_000_000, randomNonce: () => 'abcdef0123456789abcdef0123456789' },
    );

    expect(resolved.mode).toBe('lan');
    expect(resolved.url).toBe('https://192.168.0.24:48712');
    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]?.url).toBe('https://192.168.0.24:48712/api/v1/health');
    expect(seenRequests[0]?.headers.get('X-AIStro-Device-Id')).toBe(TEST_DEVICE_ID);
    expect(seenRequests[0]?.headers.get('X-AIStro-Nonce')).toBe('abcdef0123456789abcdef0123456789');
    expect(seenRequests[0]?.headers.get('X-AIStro-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('1순위 LAN 실패 시 2순위 Named Tunnel로 폴백한다', async () => {
    const calledUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.startsWith('https://192.168.0.24:48712')) {
        throw new Error('LAN unreachable');
      }
      return makeJsonResponse(200, { hostId: 'host-1', version: '2.0.0', estop: false, lastSeq: 12 });
    };

    const resolved = await resolveRemoteEndpoint(
      {
        lanUrl: 'https://192.168.0.24:48712',
        namedTunnelUrl: 'https://aistro.example.com',
        deviceId: TEST_DEVICE_ID,
        deviceSecret: TEST_DEVICE_SECRET,
      },
      { fetchImpl },
    );

    expect(resolved.mode).toBe('named-tunnel');
    expect(resolved.url).toBe('https://aistro.example.com');
    expect(calledUrls).toEqual([
      'https://192.168.0.24:48712/api/v1/health',
      'https://aistro.example.com/api/v1/health',
    ]);
  });

  it('LAN·Named 모두 실패하면 Secret Gist 복호화 후 3순위 Quick Tunnel로 연결한다', async () => {
    const keyBytes = new Uint8Array(32).fill(42);
    const envelope = await encryptEnvelopeForTest(
      {
        quickTunnelUrl: 'https://fresh-cloud-9921.trycloudflare.com',
        namedTunnelUrl: null,
        lanUrl: 'https://192.168.0.24:48712',
        issuedAt: '2026-12-21T04:00:00.000Z',
        expiresAt: '2026-12-22T04:00:00.000Z',
      },
      keyBytes,
    );

    const calledUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.startsWith('https://192.168.0.24:48712') || url.startsWith('https://aistro.example.com')) {
        return new Response('', { status: 404 });
      }
      if (url === 'https://api.github.com/gists/gist-abc-123') {
        return makeJsonResponse(200, {
          files: {
            'aistro-endpoint.enc.json': { content: JSON.stringify(envelope) },
          },
        });
      }
      if (url === 'https://fresh-cloud-9921.trycloudflare.com/api/v1/health') {
        return makeJsonResponse(200, { hostId: 'host-1', version: '2.0.0', estop: false, lastSeq: 55 });
      }
      return new Response('', { status: 404 });
    };

    const resolved = await resolveRemoteEndpoint(
      {
        lanUrl: 'https://192.168.0.24:48712',
        namedTunnelUrl: 'https://aistro.example.com',
        gistId: 'gist-abc-123',
        gistReadToken: 'ghp_test_token',
        gistEncKey: keyBytes,
        deviceId: TEST_DEVICE_ID,
        deviceSecret: TEST_DEVICE_SECRET,
      },
      { fetchImpl, nowMs: () => Date.parse('2026-12-21T05:00:00.000Z') },
    );

    expect(resolved.mode).toBe('quick-tunnel');
    expect(resolved.url).toBe('https://fresh-cloud-9921.trycloudflare.com');
    expect(calledUrls).toEqual([
      'https://192.168.0.24:48712/api/v1/health',
      'https://aistro.example.com/api/v1/health',
      'https://api.github.com/gists/gist-abc-123',
      'https://fresh-cloud-9921.trycloudflare.com/api/v1/health',
    ]);
  });

  it('V2-FE-04/05: 임의 gistRawUrl 호스트 차단(토큰 무전송), redirect:error/credentials:omit 강제, hostId 불일치 및 비사설망 HTTP 차단', async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      fetchCalls.push({ url, init });
      return makeJsonResponse(200, { hostId: 'wrong-host', version: '2.0.0', estop: false, lastSeq: 1 });
    };

    // 1. 임의 gistRawUrl에는 fetch 자체를 보내지 않아 gistReadToken이 절대 유출되지 않는다.
    await expect(
      resolveRemoteEndpoint(
        {
          gistRawUrl: 'https://attacker.example/steal-token.json',
          gistReadToken: 'ghp_secret_must_never_leak',
          gistEncKey: new Uint8Array(32).fill(1),
          deviceId: TEST_DEVICE_ID,
          deviceSecret: TEST_DEVICE_SECRET,
        },
        { fetchImpl },
      ),
    ).rejects.toThrow(/허용되지 않은 Secret Gist 호스트/);
    expect(fetchCalls).toHaveLength(0);

    // 2. 비사설망 http:// URL 차단
    await expect(
      resolveRemoteEndpoint(
        {
          namedTunnelUrl: 'http://public.example.com',
          deviceId: TEST_DEVICE_ID,
          deviceSecret: TEST_DEVICE_SECRET,
        },
        { fetchImpl },
      ),
    ).rejects.toThrow(/안전 정책/);
    expect(fetchCalls).toHaveLength(0);

    // 3. expectedHostId 불일치 차단 + redirect: 'error', credentials: 'omit' 확인
    await expect(
      resolveRemoteEndpoint(
        {
          expectedHostId: 'expected-host-01',
          lanUrl: 'https://192.168.0.24:48712',
          deviceId: TEST_DEVICE_ID,
          deviceSecret: TEST_DEVICE_SECRET,
        },
        { fetchImpl },
      ),
    ).rejects.toThrow(/hostId/);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.init?.redirect).toBe('error');
    expect(fetchCalls[0]?.init?.credentials).toBe('omit');
  });
});

describe('TASK-488 REQ-2 — RemoteAistroBridge RPC · 보안 재시도 · WS 스트림', () => {
  const fixedEndpoint: ResolvedEndpoint = {
    url: 'https://192.168.0.24:48712',
    mode: 'lan',
    latencyMs: 6,
  };

  it('invoke: 1겹 HMAC 서명 4개 헤더를 포함하고 WebCrypto 서명 규격과 정확히 일치한다', async () => {
    let capturedHeaders: Headers | null = null;
    let capturedBody = '';
    const fixedNow = 1_766_290_000_000;
    const fixedNonce = '00112233445566778899aabbccddeeff';

    const fetchImpl: typeof fetch = async (_input, init) => {
      capturedHeaders = new Headers(init?.headers);
      capturedBody = String(init?.body ?? '');
      return makeJsonResponse(200, { ok: true, data: { items: [] } });
    };

    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => fixedEndpoint,
      deviceId: TEST_DEVICE_ID,
      deviceSecret: TEST_DEVICE_SECRET,
      getAccessToken: async () => 'token-v1',
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      fetchImpl,
      nowMs: () => fixedNow,
      randomNonce: () => fixedNonce,
    });

    expect(bridge.versions.electron).toBe('remote-bridge');
    expect(bridge.getPathForFile({})).toBe('');

    const result = await bridge.ipc.invoke('queue:list', {});
    expect(result).toEqual({ items: [] });

    expect(capturedHeaders).not.toBeNull();
    const h = capturedHeaders as unknown as Headers;
    expect(h.get('X-AIStro-Device-Id')).toBe(TEST_DEVICE_ID);
    expect(h.get('X-AIStro-Timestamp')).toBe(String(Math.floor(fixedNow / 1000)));
    expect(h.get('X-AIStro-Nonce')).toBe(fixedNonce);
    expect(h.get('Authorization')).toBe('Bearer token-v1');

    const expectedBodyHash = await sha256HexWebCrypto(capturedBody);
    const expectedSig = await signRemoteRequestWebCrypto(
      TEST_DEVICE_SECRET,
      'POST',
      '/api/v1/ipc/invoke/queue%3Alist',
      Math.floor(fixedNow / 1000),
      fixedNonce,
      expectedBodyHash,
    );
    expect(h.get('X-AIStro-Signature')).toBe(expectedSig);
  });

  it('invoke: 401 응답 시 onAuthExpired로 토큰을 갱신하고 1회 재시도한다', async () => {
    let currentToken = 'expired-token';
    const seenAuthHeaders: string[] = [];
    let onAuthExpiredCalls = 0;

    const fetchImpl: typeof fetch = async (_input, init) => {
      const auth = new Headers(init?.headers).get('Authorization') ?? '';
      seenAuthHeaders.push(auth);
      if (auth === 'Bearer expired-token') {
        return makeJsonResponse(401, { ok: false, code: 'TOKEN_EXPIRED' });
      }
      return makeJsonResponse(200, { ok: true, data: { active: false } });
    };

    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => fixedEndpoint,
      deviceId: TEST_DEVICE_ID,
      deviceSecret: TEST_DEVICE_SECRET,
      getAccessToken: async () => currentToken,
      onAuthExpired: async () => {
        onAuthExpiredCalls += 1;
        currentToken = 'fresh-token';
        return true;
      },
      onTotpPrompt: async () => null,
      fetchImpl,
    });

    const res = await bridge.ipc.invoke('remote-approval:totp-status', {});
    expect(res).toEqual({ active: false });
    expect(onAuthExpiredCalls).toBe(1);
    expect(seenAuthHeaders).toEqual(['Bearer expired-token', 'Bearer fresh-token']);
  });

  it('invoke: 403 TOTP_REQUIRED 시 onTotpPrompt로 6자리 코드를 받아 X-AIStro-Totp 헤더와 1회 재시도한다', async () => {
    const seenTotpHeaders: Array<string | null> = [];
    const promptArgs: Array<{ channel: string; reason: string }> = [];

    const fetchImpl: typeof fetch = async (_input, init) => {
      const totp = new Headers(init?.headers).get('X-AIStro-Totp');
      seenTotpHeaders.push(totp);
      if (!totp) {
        return makeJsonResponse(403, {
          ok: false,
          code: 'TOTP_REQUIRED',
          reason: '프로젝트 삭제에는 Google OTP 재확인이 필요합니다.',
        });
      }
      return makeJsonResponse(200, { ok: true, data: { ok: true } });
    };

    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => fixedEndpoint,
      deviceId: TEST_DEVICE_ID,
      deviceSecret: TEST_DEVICE_SECRET,
      getAccessToken: async () => 'valid-token',
      onAuthExpired: async () => false,
      onTotpPrompt: async (channel, reason) => {
        promptArgs.push({ channel, reason });
        return '654321';
      },
      fetchImpl,
    });

    await bridge.ipc.invoke('project:delete', { projectId: 'p-1', mode: 'unlist', confirmName: 'demo' });
    expect(promptArgs).toEqual([
      { channel: 'project:delete', reason: '프로젝트 삭제에는 Google OTP 재확인이 필요합니다.' },
    ]);
    expect(seenTotpHeaders).toEqual([null, '654321']);
  });

  it('ipc.on / ipc.send / afterSeq 재연결 / resync-required / disconnect 동작을 검증한다', async () => {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];
    const httpSends: string[] = [];
    const resyncCalls: number[] = [];
    let resolveFirstSend: (() => void) | null = null;
    const firstSendDone = new Promise<void>((resolve) => {
      resolveFirstSend = resolve;
    });
    const socketWaiters: Array<() => void> = [];
    const nextSocketCreated = () =>
      new Promise<void>((resolve) => {
        socketWaiters.push(resolve);
      });

    const fetchImpl: typeof fetch = async (input) => {
      httpSends.push(String(input));
      resolveFirstSend?.();
      return new Response(null, { status: 204 });
    };

    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => fixedEndpoint,
      deviceId: TEST_DEVICE_ID,
      deviceSecret: TEST_DEVICE_SECRET,
      getAccessToken: async () => 'valid-token',
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      onResyncRequired: (currentSeq) => resyncCalls.push(currentSeq),
      fetchImpl,
      createWebSocket: (url, headers) => {
        const ws = new FakeWebSocket(url, headers);
        sockets.push(ws);
        socketWaiters.shift()?.();
        return ws;
      },
      initialReconnectDelayMs: 1_000,
      jitterMaxMs: 0,
    });

    // WS 미연결 상태에서 ipc.send -> HTTP 폴백
    bridge.ipc.send('chain:estop', { active: true });
    await firstSendDone;
    expect(httpSends).toEqual(['https://192.168.0.24:48712/api/v1/ipc/send/chain%3Aestop']);

    // ipc.on 구독 -> 첫 WS 연결(afterSeq=0)
    const firstSocketPromise = nextSocketCreated();
    const receivedEstop: Array<{ active: boolean }> = [];
    const off = bridge.ipc.on('chain:estop-state', (payload) => receivedEstop.push(payload));
    await firstSocketPromise;

    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('wss://192.168.0.24:48712/ws/v1/events?afterSeq=0');
    expect(sockets[0]?.headers['X-AIStro-Device-Id']).toBe(TEST_DEVICE_ID);
    expect(sockets[0]?.headers.Authorization).toBe('Bearer valid-token');

    sockets[0]?.triggerOpen();
    expect(bridge.getConnectionState().status).toBe('connected');

    // WS 연결 중에도 ipc.send는 V2-FE-03에 따라 유실 방지를 위해 서명된 HTTP POST로 전송된다.
    const secondSendDone = new Promise<void>((resolve) => {
      resolveFirstSend = resolve;
    });
    bridge.ipc.send('chain:estop', { active: false });
    await secondSendDone;
    expect(httpSends).toEqual([
      'https://192.168.0.24:48712/api/v1/ipc/send/chain%3Aestop',
      'https://192.168.0.24:48712/api/v1/ipc/send/chain%3Aestop',
    ]);
    expect(sockets[0]?.sentFrames).toHaveLength(0);

    // 이벤트 수신 -> seq=42 갱신
    sockets[0]?.triggerMessage({ seq: 42, channel: 'chain:estop-state', payload: { active: true } });
    expect(receivedEstop).toEqual([{ active: true }]);
    expect(bridge.getConnectionState().lastSeq).toBe(42);

    // 소켓 끊김 -> 1s 후 afterSeq=42로 재연결
    const secondSocketPromise = nextSocketCreated();
    sockets[0]?.triggerClose();
    expect(bridge.getConnectionState().status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1_000);
    await secondSocketPromise;

    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.url).toBe('wss://192.168.0.24:48712/ws/v1/events?afterSeq=42');
    sockets[1]?.triggerOpen();

    // resync-required 수신 확인
    sockets[1]?.triggerMessage({ type: 'resync-required', currentSeq: 999 });
    expect(resyncCalls).toEqual([999]);
    expect(bridge.getConnectionState().lastSeq).toBe(999);

    off();
    bridge.disconnect();
    expect(bridge.getConnectionState().status).toBe('disconnected');
  });

  it('V2-FE-02: wsAuthMode ticket 모드에서 POST /api/v1/ws-ticket 발급 후 ticket 쿼리로 WS 연결한다', async () => {
    const sockets: FakeWebSocket[] = [];
    const ticketCalls: Array<{ url: string; init?: RequestInit }> = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      ticketCalls.push({ url, init });
      if (url.endsWith('/api/v1/ws-ticket')) {
        return makeJsonResponse(200, { ok: true, data: { ticket: 'one-time-ws-ticket-xyz' } });
      }
      return makeJsonResponse(404, { ok: false });
    };

    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => fixedEndpoint,
      deviceId: TEST_DEVICE_ID,
      deviceSecret: TEST_DEVICE_SECRET,
      getAccessToken: async () => 'bearer-token-ticket',
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      fetchImpl,
      wsAuthMode: 'ticket',
      createWebSocket: (url, headers) => {
        const ws = new FakeWebSocket(url, headers);
        sockets.push(ws);
        return ws;
      },
    });

    await bridge.connect();
    expect(ticketCalls).toHaveLength(1);
    expect(ticketCalls[0]?.url).toBe('https://192.168.0.24:48712/api/v1/ws-ticket');
    expect(ticketCalls[0]?.init?.redirect).toBe('error');
    expect(ticketCalls[0]?.init?.credentials).toBe('omit');
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe(
      'wss://192.168.0.24:48712/ws/v1/events?ticket=one-time-ws-ticket-xyz&afterSeq=0',
    );
    expect(sockets[0]?.headers).toEqual({});
    bridge.disconnect();
  });

  it('V2-FE-06: WS 핸드셰이크 401에서만 인증을 1회 갱신하고 재연결 상한을 적용한다', async () => {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];
    const socketWaiters: Array<() => void> = [];
    const nextSocketCreated = () =>
      new Promise<void>((resolve) => {
        socketWaiters.push(resolve);
      });
    let authExpiredCalls = 0;

    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => fixedEndpoint,
      deviceId: TEST_DEVICE_ID,
      deviceSecret: TEST_DEVICE_SECRET,
      getAccessToken: async () => 'expired-ws-token',
      onAuthExpired: async () => {
        authExpiredCalls += 1;
        return false;
      },
      onTotpPrompt: async () => null,
      fetchImpl: async () => makeJsonResponse(200, { ok: true }),
      createWebSocket: (url, headers) => {
        const ws = new FakeWebSocket(url, headers);
        sockets.push(ws);
        socketWaiters.shift()?.();
        return ws;
      },
      initialReconnectDelayMs: 100,
      maxReconnectDelayMs: 100,
      jitterMaxMs: 0,
      maxReconnectAttempts: 2,
    });

    expect(MAX_RECONNECT_ATTEMPTS).toBe(10);
    await bridge.connect();
    expect(sockets).toHaveLength(1);

    // 상태를 알 수 없는 연결 실패는 인증 갱신 없이 재연결한다.
    sockets[0]?.triggerClose({ code: 1006 });
    await Promise.resolve();
    await Promise.resolve();
    expect(authExpiredCalls).toBe(0);
    expect(bridge.getConnectionState().status).toBe('reconnecting');
    expect(bridge.getConnectionState().reconnectAttempt).toBe(1);

    // 어댑터가 보고한 HTTP 401에서 인증을 한 번 갱신한다.
    const secondReady = nextSocketCreated();
    await vi.advanceTimersByTimeAsync(100);
    await secondReady;
    expect(sockets).toHaveLength(2);
    sockets[1]?.triggerClose({ statusCode: 401 });
    await vi.advanceTimersByTimeAsync(0);
    expect(authExpiredCalls).toBe(1);
    expect(bridge.getConnectionState().status).toBe('reconnecting');
    expect(bridge.getConnectionState().reconnectAttempt).toBe(2);

    // 3차 재시도 실패 -> 상한(2회) 초과로 disconnected 종료 + 무한 루프 차단
    const thirdReady = nextSocketCreated();
    await vi.advanceTimersByTimeAsync(100);
    await thirdReady;
    expect(sockets).toHaveLength(3);
    sockets[2]?.triggerClose({ statusCode: 401 });
    expect(bridge.getConnectionState().status).toBe('disconnected');
    expect(bridge.getConnectionState().lastError).toContain('최대 재연결 시도');
    expect(authExpiredCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(3);
  });
});

describe('TASK-488 REQ-3 — RemoteConnectModal · RemoteStatusBanner SSR & DEC-33 정적 가드', () => {
  it('RemoteConnectModal: QR/수동 모드, 오류 메시지, 로컬 전환 버튼을 정상 SSR 렌더한다', () => {
    const qrHtml = renderToStaticMarkup(
      createElement(RemoteConnectModal, {
        initialMode: 'qr',
        errorMessage: '페어링 세션이 만료되었습니다.',
        onSubmit: () => undefined,
        onSwitchToLocal: () => undefined,
      }),
    );
    expect(qrHtml).toContain('원격 접속 모드 — 메인 PC 연결');
    expect(qrHtml).toContain('QR 페이로드 붙여넣기');
    expect(qrHtml).toContain('Google OTP 입력 (OTP 활성화 시 필요)');
    expect(qrHtml).toContain('페어링 세션이 만료되었습니다.');
    expect(qrHtml).toContain('로컬 메인 PC 모드로 돌아가기');

    const manualHtml = renderToStaticMarkup(
      createElement(RemoteConnectModal, {
        initialMode: 'manual',
        initialHostUrl: 'https://192.168.0.24:48712',
        onSubmit: () => undefined,
        onSwitchToLocal: () => undefined,
      }),
    );
    expect(manualHtml).toContain('QR 페이로드 붙여넣기');
    expect(manualHtml).toContain('복사한 QR 내용');
    expect(manualHtml).not.toContain('6자리 코드 수동 입력');
    expect(manualHtml).not.toContain('pairSecret');

    const parsed = parsePairingQrPayload(
      JSON.stringify({
        v: 1,
        hostId: 'host-1',
        pairSessionId: 'sess-1',
        pairCode: 'A1B2C3',
        pairSecret: 'secret-1',
        lanUrl: 'https://192.168.0.24:48712',
      }),
    );
    expect(parsed?.pairCode).toBe('A1B2C3');
    expect(parsePairingQrPayload('not-json')).toBeNull();

    // V2-FE-10: 악성 QR URL/자격증명/gistId/gistEncKey 차단
    const baseQr = {
      v: 1,
      hostId: 'host-1',
      pairSessionId: 'sess-1',
      pairCode: 'A1B2C3',
      pairSecret: 'secret-1',
    };
    expect(parsePairingQrPayload(JSON.stringify({ ...baseQr, quickTunnelUrl: 'http://attacker.example' }))).toBeNull();
    expect(parsePairingQrPayload(JSON.stringify({ ...baseQr, lanUrl: 'https://public.example.com' }))).toBeNull();
    expect(parsePairingQrPayload(JSON.stringify({ ...baseQr, lanUrl: 'javascript:alert(1)' }))).toBeNull();
    expect(
      parsePairingQrPayload(JSON.stringify({ ...baseQr, quickTunnelUrl: 'https://user:pass@example.com' })),
    ).toBeNull();
    expect(parsePairingQrPayload(JSON.stringify({ ...baseQr, gistId: '../bad/path' }))).toBeNull();
    expect(parsePairingQrPayload(JSON.stringify({ ...baseQr, gistEncKey: 'not-32-bytes' }))).toBeNull();

    const validKeyB64 = Buffer.from(new Uint8Array(32).fill(5)).toString('base64');
    expect(
      parsePairingQrPayload(
        JSON.stringify({
          ...baseQr,
          lanUrl: 'http://192.168.0.24:48712',
          quickTunnelUrl: 'https://safe.trycloudflare.com',
          gistId: 'gist_valid-01',
          gistEncKey: validKeyB64,
        }),
      )?.gistEncKey,
    ).toBe(validKeyB64);

    // 수동 호스트 URL 검증
    expect(validateManualHostUrl('https://studio.example.com')).toBe(true);
    expect(validateManualHostUrl('http://192.168.0.24:48712')).toBe(true);
    expect(validateManualHostUrl('http://public.example.com')).toBe(false);
    expect(validateManualHostUrl('https://admin:pw@studio.example.com')).toBe(false);
  });

  it('RemoteStatusBanner: LAN 직결 · Cloudflare 터널 · 재연결 중 상태와 버튼을 정상 SSR 렌더한다', () => {
    const lanHtml = renderToStaticMarkup(
      createElement(RemoteStatusBanner, {
        state: {
          status: 'connected',
          endpoint: { url: 'https://192.168.0.24:48712', mode: 'lan', latencyMs: 4 },
          lastSeq: 10,
          reconnectAttempt: 0,
          lastError: null,
        },
        onSwitchToLocal: () => undefined,
        onEstop: () => undefined,
      }),
    );
    expect(lanHtml).toContain('LAN 직결 (4ms)');
    expect(lanHtml).toContain('로컬 모드로 전환');
    expect(lanHtml).toContain('E-STOP');

    const tunnelHtml = renderToStaticMarkup(
      createElement(RemoteStatusBanner, {
        state: {
          status: 'connected',
          endpoint: { url: 'https://demo.trycloudflare.com', mode: 'quick-tunnel', latencyMs: 48 },
          lastSeq: 20,
          reconnectAttempt: 0,
          lastError: null,
        },
        onSwitchToLocal: () => undefined,
        onEstop: () => undefined,
      }),
    );
    expect(tunnelHtml).toContain('Cloudflare 터널 (48ms)');

    const reconnectingHtml = renderToStaticMarkup(
      createElement(RemoteStatusBanner, {
        state: {
          status: 'reconnecting',
          endpoint: null,
          lastSeq: 20,
          reconnectAttempt: 2,
          lastError: '네트워크 지연',
        },
        onSwitchToLocal: () => undefined,
        onEstop: () => undefined,
      }),
    );
    expect(reconnectingHtml).toContain('재연결 중…');
  });

  it('DEC-33 정적 가드: RemoteConnectModal.tsx와 RemoteStatusBanner.tsx에 인라인 style=과 문자열 이벤트 핸들러가 0건이다', () => {
    const modalSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/components/remote/RemoteConnectModal.tsx'),
      'utf8',
    );
    const bannerSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/components/remote/RemoteStatusBanner.tsx'),
      'utf8',
    );
    for (const src of [modalSrc, bannerSrc]) {
      expect(src).not.toMatch(/\sstyle=\{/);
      expect(src).not.toMatch(/\sstyle="/);
      expect(src).not.toMatch(/\son[a-z]+="/i);
    }
  });
});

describe('TASK-522 REQ-2 — RemoteConnectModal hideLocalModeButton 옵션', () => {
  it('hideLocalModeButton 미지정(기본값 false)이면 로컬 메인 PC 모드로 돌아가기 버튼이 노출된다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteConnectModal, {
        onSubmit: () => undefined,
        onSwitchToLocal: () => undefined,
      }),
    );
    expect(html).toContain('로컬 메인 PC 모드로 돌아가기');

    const explicitFalseHtml = renderToStaticMarkup(
      createElement(RemoteConnectModal, {
        hideLocalModeButton: false,
        onSubmit: () => undefined,
        onSwitchToLocal: () => undefined,
      }),
    );
    expect(explicitFalseHtml).toContain('로컬 메인 PC 모드로 돌아가기');
  });

  it('hideLocalModeButton: true이면 로컬 메인 PC 모드로 돌아가기 버튼이 숨겨지고 페어링 버튼은 유지된다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteConnectModal, {
        hideLocalModeButton: true,
        onSubmit: () => undefined,
        onSwitchToLocal: () => undefined,
      }),
    );
    expect(html).not.toContain('로컬 메인 PC 모드로 돌아가기');
    expect(html).not.toContain('remote-connect-btn-secondary');
    expect(html).toContain('페어링 및 원격 연결');
  });
});
