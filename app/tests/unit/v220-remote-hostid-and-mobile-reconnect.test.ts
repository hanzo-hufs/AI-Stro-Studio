import { encryptGistEndpointPayload } from '../../src/main/remote-host/crypto-auth';
import { afterEach, expect, it, vi } from 'vitest';
import { createMobileRemoteConnection, reloadOnMobileConnected } from '../../src/renderer/mobile/mobile-entry';
import { DEFAULT_GIST_FILENAME } from '../../src/renderer/remote/endpoint-resolver';
import { createRemoteAistroBridge, type RemoteConnectionState } from '../../src/renderer/remote/remote-bridge';
import { resolvePairedEndpoint } from '../../src/renderer/remote/remote-session';

const hostId = '1baf0d8f-281a-4543-b566-e6274d5375e5';
const gistHostId = 'de0d7ab43ef6ea3f';
const now = Date.parse('2026-12-26T00:00:00Z');
const quickUrl = 'https://new-host.trycloudflare.com';
const credentials = {
  hostId, deviceId: 'device', deviceSecret: 'secret', accessToken: 'access', refreshToken: 'refresh',
  baseUrl: 'https://old-host.trycloudflare.com', lanUrl: 'http://192.168.0.24:61623',
  gistId: 'test-gist', gistEncKey: Buffer.alloc(32, 1),
};

function fakeNetwork(healthHostId: string | null = hostId, envelopeHostId = gistHostId) {
  const updatedAt = new Date(now).toISOString();
  const envelope = encryptGistEndpointPayload(credentials.gistEncKey, {
    hostId: gistHostId,
    updatedAt,
    payload: {
      quickTunnelUrl: quickUrl, namedTunnelUrl: null, lanUrl: null, lanCertSha256: null,
      hostPublicKeyEd25519: 'test-key', issuedAt: updatedAt, expiresAt: new Date(now + 60_000).toISOString(),
    },
  });
  return vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.github.com') {
      return Response.json({ files: { [DEFAULT_GIST_FILENAME]: {
        content: JSON.stringify({ ...envelope, hostId: envelopeHostId }),
      } } });
    }
    if (url.origin !== quickUrl) throw new DOMException('LAN timeout', 'TimeoutError');
    if (url.pathname === '/api/v1/health') return Response.json(healthHostId === null ? {} : { hostId: healthHostId });
    return Response.json({ ok: true, data: { projects: [] } });
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('Gist의 해시와 health의 원본 UUID를 각각 검증한다', async () => {
  const endpoint = await resolvePairedEndpoint(credentials, credentials.deviceSecret, {
    fetchImpl: fakeNetwork(), nowMs: () => now,
  });
  expect(endpoint).toMatchObject({ url: quickUrl, mode: 'quick-tunnel', health: { hostId } });
});

it.each([
  ['다른 호스트', '2baf0d8f-281a-4543-b566-e6274d5375e5', gistHostId, true],
  ['누락된 호스트', null, gistHostId, true],
  ['변조된 Gist', hostId, '0000000000000000', false],
])('%s 응답을 새 주소로 채택하지 않는다', async (_label, healthId, envelopeId, probesQuick) => {
  const fetchImpl = fakeNetwork(healthId, envelopeId);
  await expect(resolvePairedEndpoint(credentials, credentials.deviceSecret, { fetchImpl, nowMs: () => now }))
    .resolves.toEqual({ url: credentials.baseUrl, mode: 'quick-tunnel', latencyMs: 0 });
  expect(fetchImpl.mock.calls.some(([url]) => String(url).startsWith(quickUrl))).toBe(probesQuick);
});

it('LAN 시간 초과 후 검증된 Quick Tunnel을 최신 자격 증명과 함께 저장한다', async () => {
  const onCredentialsUpdated = vi.fn();
  const { bridge } = createMobileRemoteConnection(credentials, {
    onCredentialsUpdated, fetchImpl: fakeNetwork(), nowMs: () => now,
  });
  await expect(bridge.ipc.invoke('project:list', {})).resolves.toEqual({ projects: [] });
  expect(onCredentialsUpdated).toHaveBeenCalledExactlyOnceWith({ ...credentials, baseUrl: quickUrl });
});

it('기존 LAN 포트가 닫히면 UUID를 검증한 고정 포트를 저장한다', async () => {
  const fixedUrl = 'http://192.168.0.24:48712';
  const saved = {
    hostId, deviceId: credentials.deviceId, deviceSecret: credentials.deviceSecret,
    accessToken: credentials.accessToken, refreshToken: credentials.refreshToken,
    baseUrl: credentials.lanUrl, lanUrl: credentials.lanUrl,
  };
  const onCredentialsUpdated = vi.fn();
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.origin !== fixedUrl) throw new TypeError('Failed to fetch');
    return url.pathname === '/api/v1/health'
      ? Response.json({ hostId })
      : Response.json({ ok: true, data: { projects: [] } });
  });
  const { bridge } = createMobileRemoteConnection(saved, { fetchImpl, onCredentialsUpdated });
  await expect(bridge.ipc.invoke('project:list', {})).resolves.toEqual({ projects: [] });
  expect(onCredentialsUpdated).toHaveBeenCalledExactlyOnceWith({ ...saved, baseUrl: fixedUrl, lanUrl: fixedUrl });
});

it('재시도 한도 도달 후 수동 재개가 캐시를 비우고 즉시 새 주소에 연결한다', async () => {
  vi.useFakeTimers();
  const socket = new EventTarget();
  const createWebSocket = vi.fn(() => Object.assign(socket, { readyState: 0, close: vi.fn(), send: vi.fn() }));
  const oldEndpoint = { url: credentials.baseUrl, mode: 'quick-tunnel' as const, latencyMs: 0 };
  const getEndpoint = vi.fn(async () => oldEndpoint);
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
  const bridge = createRemoteAistroBridge({
    getEndpoint, fetchImpl, createWebSocket, deviceId: 'device', signRequest: async () => 'signature',
    getAccessToken: async () => 'access', onAuthExpired: async () => false, onTotpPrompt: async () => null,
    wsAuthMode: 'ticket', maxReconnectAttempts: 1, initialReconnectDelayMs: 10, randomUnit: () => 0,
  });
  try {
    await bridge.connect();
    await vi.waitFor(() => {
      expect(bridge.getConnectionState()).toMatchObject({ status: 'disconnected', reconnectAttempt: 1 });
    });
    getEndpoint.mockResolvedValue({ ...oldEndpoint, url: quickUrl });
    fetchImpl.mockImplementation(async (input) => {
      if (String(input).startsWith(quickUrl)) return Response.json({ ticket: 'ticket' });
      throw new TypeError('Failed to fetch');
    });
    await bridge.connect();
    expect(bridge.getConnectionState()).toMatchObject({ status: 'connecting', reconnectAttempt: 0 });
    expect(createWebSocket).toHaveBeenCalledWith(expect.stringContaining(new URL(quickUrl).host), {});
    socket.dispatchEvent(new Event('open'));
    expect(bridge.getConnectionState().status).toBe('connected');
  } finally {
    bridge.disconnect();
  }
});

it('온라인 및 화면 복귀 시 공용 모바일 브리지가 연결을 재개한다', async () => {
  const browserWindow = new EventTarget();
  const browserDocument = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  vi.stubGlobal('window', browserWindow);
  vi.stubGlobal('document', browserDocument);
  const sockets: TestSocket[] = [];
  class TestSocket extends EventTarget {
    readyState = 0;
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
    open() {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    }
    send() {}
    constructor() {
      super();
      sockets.push(this);
    }
  }
  vi.stubGlobal('WebSocket', TestSocket);
  const fetchImpl = fakeNetwork();
  const { bridge } = createMobileRemoteConnection(credentials, {
    nowMs: () => now,
    fetchImpl: async (input, init) => String(input).endsWith('/api/v1/ws-ticket')
      ? Response.json({ ticket: 'ticket' })
      : fetchImpl(input, init),
  });
  try {
    await bridge.connect();
    sockets[0]?.open();
    browserWindow.dispatchEvent(new Event('online'));
    expect(sockets).toHaveLength(1);
    sockets[0]?.close();
    browserDocument.dispatchEvent(new Event('visibilitychange'));
    expect(bridge.getConnectionState().reconnectAttempt).toBe(1);
    browserWindow.dispatchEvent(new Event('online'));
    expect(bridge.getConnectionState().reconnectAttempt).toBe(0);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]?.open();
    sockets[1]?.close();
    browserDocument.visibilityState = 'visible';
    browserDocument.dispatchEvent(new Event('visibilitychange'));
    expect(bridge.getConnectionState().reconnectAttempt).toBe(0);
    await vi.waitFor(() => expect(sockets).toHaveLength(3));
  } finally {
    bridge.disconnect();
  }
  browserWindow.dispatchEvent(new Event('online'));
  browserDocument.dispatchEvent(new Event('visibilitychange'));
  expect(bridge.getConnectionState().status).toBe('disconnected');
});

it('연결이 끊겼다가 복구되면 진행 중인 조회를 기다린 뒤 목록을 다시 읽는다', async () => {
  let status: RemoteConnectionState['status'] = 'disconnected';
  let emit: (state: RemoteConnectionState) => void = () => {};
  const getConnectionState = () => ({ status, endpoint: null, reconnectAttempt: 0, lastError: null, lastSeq: 0 });
  const unsubscribe = vi.fn();
  let finish = () => {};
  const loadProjects = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const stop = reloadOnMobileConnected({
    getConnectionState,
    onConnectionStateChange: (listener) => {
      emit = listener;
      return unsubscribe;
    },
  }, loadProjects);

  status = 'connected';
  emit(getConnectionState());
  emit(getConnectionState());
  status = 'reconnecting';
  emit(getConnectionState());
  status = 'connected';
  emit(getConnectionState());
  expect(loadProjects).toHaveBeenCalledTimes(1);
  finish();
  await Promise.resolve();
  expect(loadProjects).toHaveBeenCalledTimes(2);
  stop();
  finish();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
