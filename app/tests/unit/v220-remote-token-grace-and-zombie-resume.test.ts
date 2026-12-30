import { afterEach, expect, it, vi } from 'vitest';
import { DeviceStore, type StoredDevice } from '../../src/main/remote-host/device-store';
import { createMobileRemoteConnection } from '../../src/renderer/mobile/mobile-entry';
import { createRemoteAistroBridge, type RemoteAistroBridgeOptions } from '../../src/renderer/remote/remote-bridge';

const endpoint = { url: 'https://host.example', mode: 'quick-tunnel' as const, latencyMs: 0 };

function createBridge(options: Partial<RemoteAistroBridgeOptions> = {}) {
  const onAuthExpired = vi.fn(async () => false);
  const bridge = createRemoteAistroBridge({
    getEndpoint: async () => endpoint,
    deviceId: 'device',
    signRequest: async () => 'signature',
    getAccessToken: async () => 'access',
    onAuthExpired,
    onTotpPrompt: async () => null,
    wsAuthMode: 'ticket',
    ...options,
  });
  return { bridge, onAuthExpired };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('갱신 응답을 유실한 토큰은 재시도할 수 있고 최신 토큰 사용 후에는 재사용을 차단한다', async () => {
  let snapshot: StoredDevice[] = [];
  const options = {
    verifyTotp: () => true,
    persistence: {
      load: () => snapshot,
      save: (devices: StoredDevice[]) => { snapshot = devices; },
    },
  };
  let store = new DeviceStore(options);
  const r1 = await store.exchangePairing({ ...store.createPairingSession(), deviceName: '휴대전화', platform: 'android' });
  if (!r1.ok) throw new Error('페어링 실패');
  const r2 = store.refreshAccessToken(r1.deviceId, r1.refreshToken);
  if (!r2.ok) throw new Error('첫 갱신 실패');
  store = new DeviceStore(options);
  const r3 = store.refreshAccessToken(r1.deviceId, r1.refreshToken);
  if (!r3.ok) throw new Error('응답 유실 후 재시도 실패');
  expect(r3.refreshToken).not.toBe(r2.refreshToken);
  expect(store.getDeviceSecret(r1.deviceId)).toBe(r1.deviceSecret);
  expect(store.refreshAccessToken(r1.deviceId, r3.refreshToken).ok).toBe(true);
  expect(store.refreshAccessToken(r1.deviceId, r1.refreshToken)).toEqual({ ok: false, compromised: true });
  expect(store.getDeviceSecret(r1.deviceId)).toBeUndefined();
});

it('액세스 토큰은 60분 경계에 만료되고 유예 토큰은 원래 30일 만료 시각을 유지한다', async () => {
  let now = 0;
  const store = new DeviceStore({ verifyTotp: () => true, now: () => now });
  const issued = await store.exchangePairing({
    ...store.createPairingSession(), deviceName: '휴대전화', platform: 'android',
  });
  if (!issued.ok) throw new Error('페어링 실패');
  now = 60 * 60_000 - 1;
  expect(store.verifyAccessToken(issued.deviceId, issued.accessToken)).toBe(true);
  now += 1;
  expect(store.verifyAccessToken(issued.deviceId, issued.accessToken)).toBe(false);
  expect(store.refreshAccessToken(issued.deviceId, issued.refreshToken).ok).toBe(true);
  now = 30 * 86_400_000;
  expect(store.refreshAccessToken(issued.deviceId, issued.refreshToken)).toEqual({ ok: false });
  expect(store.getDeviceSecret(issued.deviceId)).toBe(issued.deviceSecret);
});

it('WS 티켓 요청의 네트워크 오류는 인증 갱신을 시작하지 않는다', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
  const { bridge, onAuthExpired } = createBridge({ fetchImpl });
  try {
    await bridge.connect();
    expect(onAuthExpired).not.toHaveBeenCalled();
    expect(bridge.getConnectionState()).toMatchObject({ status: 'reconnecting', lastError: 'Failed to fetch' });
  } finally {
    bridge.disconnect();
  }
});

it('WS 티켓의 HTTP 401은 재연결 중에도 인증을 한 번만 갱신한다', async () => {
  const onAuthExpired = vi.fn(async () => true);
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));
  const { bridge } = createBridge({
    fetchImpl, onAuthExpired, initialReconnectDelayMs: 10, jitterMaxMs: 0,
  });
  try {
    await bridge.connect();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThan(2));
    expect(onAuthExpired).toHaveBeenCalledOnce();
  } finally {
    bridge.disconnect();
  }
});

it.each(['무응답', '정상 응답', '전송 실패'])('화면 복귀 직후 소켓을 검사한다 (%s)', async (scenario) => {
  vi.useFakeTimers();
  const browser = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', document);
  const ws = Object.assign(new EventTarget(), { readyState: 1, send: vi.fn(), close: vi.fn() });
  const nextSocket = Object.assign(new EventTarget(), { readyState: 1, send: vi.fn(), close: vi.fn() });
  const createWebSocket = vi.fn(() => nextSocket).mockReturnValueOnce(ws);
  const getEndpoint = vi.fn(async () => endpoint);
  const { bridge } = createBridge({
    getEndpoint, createWebSocket, reconnectOnResume: true, resumePingTimeoutMs: 50,
    fetchImpl: async () => Response.json({ ticket: 'ticket' }),
  });
  ws.send.mockImplementation((data: string) => {
    if (scenario === '전송 실패') throw new Error('전송 실패');
    if (scenario === '정상 응답') {
      const { ts } = JSON.parse(data);
      ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong', ts }) }));
    }
  });
  try {
    await bridge.connect();
    ws.dispatchEvent(new Event('open'));
    document.dispatchEvent(new Event('visibilitychange'));
    if (scenario === '무응답') browser.dispatchEvent(new Event('online'));
    expect(ws.send).toHaveBeenCalledTimes(1);
    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('"type":"ping"'));
    if (scenario === '무응답') {
      ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'pong', ts: 0 }) }));
      await vi.advanceTimersByTimeAsync(49);
      expect(ws.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
    if (scenario === '정상 응답') {
      await vi.advanceTimersByTimeAsync(50);
      expect(ws.close).not.toHaveBeenCalled();
      expect(bridge.getConnectionState().status).toBe('connected');
      expect(getEndpoint).toHaveBeenCalledTimes(1);
    } else {
      expect(ws.close).toHaveBeenCalledExactlyOnceWith(4002, 'resume-liveness-failed');
      await vi.waitFor(() => expect(createWebSocket).toHaveBeenCalledTimes(2));
      expect(getEndpoint).toHaveBeenCalledTimes(2);
      nextSocket.dispatchEvent(new Event('open'));
      ws.dispatchEvent(new Event('close'));
      expect(bridge.getConnectionState().status).toBe('connected');
    }
  } finally {
    bridge.disconnect();
  }
});

it('갱신한 토큰의 저장이 완료된 뒤 인증 요청을 재시도한다', async () => {
  let finishSave!: () => void;
  const save = new Promise<void>((resolve) => { finishSave = resolve; });
  const onCredentialsUpdated = vi.fn(() => save);
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/v1/auth/refresh') return Response.json({ accessToken: 'next-access', refreshToken: 'next-refresh' });
    if (path === '/api/v1/ipc/invoke/project%3Alist') {
      return new Headers(init?.headers).get('Authorization') === 'Bearer next-access'
        ? Response.json({ ok: true, data: { projects: [] } })
        : new Response(null, { status: 401 });
    }
    return Response.json({ hostId: 'host' });
  });
  const { bridge } = createMobileRemoteConnection({
    hostId: 'host', deviceId: 'device', deviceSecret: 'secret',
    baseUrl: endpoint.url, accessToken: 'access', refreshToken: 'refresh',
  }, { fetchImpl, onCredentialsUpdated });
  let completed = false;
  const result = bridge.ipc.invoke('project:list', {}).then((value) => {
    completed = true;
    return value;
  });
  try {
    await vi.waitFor(() => expect(onCredentialsUpdated).toHaveBeenCalledOnce());
    expect(onCredentialsUpdated).toHaveBeenCalledWith(expect.objectContaining({ refreshToken: 'next-refresh' }));
    expect(completed).toBe(false);
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('/ipc/invoke/'))).toHaveLength(1);
  } finally {
    finishSave();
    await result;
    bridge.disconnect();
  }
  await expect(result).resolves.toEqual({ projects: [] });
});
