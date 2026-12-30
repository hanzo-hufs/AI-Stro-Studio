import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createRemoteHostService } from '../../src/main/remote-host/service';
import { encryptGistEndpointPayload, sha256Hex } from '../../src/main/remote-host/crypto-auth';
import { createRemoteAistroBridge } from '../../src/renderer/remote/remote-bridge';
import { createDesktopRemoteSession } from '../../src/renderer/remote/remote-session';
import { DEFAULT_GIST_FILENAME, type ResolvedEndpoint } from '../../src/renderer/remote/endpoint-resolver';

const oldEndpoint: ResolvedEndpoint = {
  url: 'https://old-host.trycloudflare.com', mode: 'quick-tunnel', latencyMs: 0,
};
const newEndpoint: ResolvedEndpoint = { ...oldEndpoint, url: 'https://new-host.trycloudflare.com' };
const request = { projectId: 'project' };
const tree = { ok: true, nodes: [] };

function createBridge(fetchImpl: typeof fetch, resolveEndpoint = vi.fn(async () => newEndpoint)) {
  const onAuthExpired = vi.fn(async () => false);
  const bridge = createRemoteAistroBridge({
    getEndpoint: async () => oldEndpoint,
    resolveEndpoint,
    deviceId: 'device',
    signRequest: async () => 'signature',
    getAccessToken: async () => 'access-token',
    onAuthExpired,
    onTotpPrompt: async () => null,
    fetchImpl,
  });
  return { bridge, onAuthExpired, resolveEndpoint };
}

it('점유 중인 포트 대신 빈 포트에 기동하고 실제 LAN 포트를 게시한다', async () => {
  const occupied = createServer();
  const listening = once(occupied, 'listening');
  occupied.listen(0, '127.0.0.1');
  await listening;
  const address = occupied.address();
  if (!address || typeof address === 'string') throw new Error('TCP 주소가 필요합니다.');
  const service = createRemoteHostService({
    hostId: 'host',
    verifyTotp: () => false,
    invoke: () => undefined,
    send: () => undefined,
    bindHost: '127.0.0.1',
    port: address.port,
  });

  try {
    await service.start();
    const status = service.getStatus();
    expect(status.running).toBe(true);
    expect(status.port).toBeGreaterThan(0);
    expect(status.port).not.toBe(address.port);
    expect(new URL(status.lanUrl!).port).toBe(String(status.port));
  } finally {
    await service.stop();
    await new Promise<void>((resolve) => occupied.close(() => resolve()));
  }
});

it('앱의 공통 호스트 기동 경로가 모든 모드에 같은 LAN 바인딩과 포트를 전달한다', () => {
  const source = readFileSync(new URL('../../src/main/ipc/app-services.ts', import.meta.url), 'utf8');
  const startup = source.split('async function startRemoteHost(')[1]?.split('tunnelConfig:')[0];
  expect(startup).toMatch(/port: 48712,/);
  expect(startup).toMatch(/bindHost: '0\.0\.0\.0',/);
});

it('동시에 실패한 두 요청은 탐색을 공유하고 각 요청을 한 번만 다시 보낸다', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    if (String(url).startsWith(oldEndpoint.url)) throw new TypeError('Failed to fetch');
    return Response.json({ ok: true, data: tree });
  });
  const { bridge, resolveEndpoint } = createBridge(fetchImpl);
  const invoke = () => bridge.ipc.invoke('hub:work-tree', request);
  expect(await Promise.all([invoke(), invoke()])).toEqual([tree, tree]);
  expect(resolveEndpoint).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).origin).sort())
    .toEqual([newEndpoint.url, newEndpoint.url, oldEndpoint.url, oldEndpoint.url]);
  expect(bridge.getConnectionState().endpoint).toEqual(newEndpoint);
});

it('재탐색 후에도 실패하면 세 번째 전송 없이 오류를 반환한다', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
  const { bridge, resolveEndpoint } = createBridge(fetchImpl);
  await expect(bridge.ipc.invoke('hub:work-tree', request)).rejects.toThrow('Failed to fetch');
  expect(resolveEndpoint).toHaveBeenCalledTimes(1);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('401은 기존 인증 갱신 경로로 처리한다', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
  const { bridge, onAuthExpired, resolveEndpoint } = createBridge(fetchImpl);
  await expect(bridge.ipc.invoke('hub:work-tree', request)).rejects.toThrow();
  expect(onAuthExpired).toHaveBeenCalledTimes(1);
  expect(resolveEndpoint).not.toHaveBeenCalled();
});

it('AbortError와 HTTP 503은 엔드포인트 재탐색을 시작하지 않는다', async () => {
  const error = new DOMException('Load failed', 'AbortError');
  const fetchImpl = vi.fn<typeof fetch>()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const { bridge, resolveEndpoint } = createBridge(fetchImpl);
  await expect(bridge.ipc.invoke('hub:work-tree', request)).rejects.toBe(error);
  await expect(bridge.ipc.invoke('hub:work-tree', request)).rejects.toThrow('HTTP_503');
  expect(resolveEndpoint).not.toHaveBeenCalled();
});

it('페어링 세션이 갱신된 Gist를 조회하여 작업 트리를 복구한다', async () => {
  const hostId = 'test-host';
  const healthHostId = sha256Hex(hostId).slice(0, 16);
  const gistEncKey = Buffer.alloc(32, 1);
  const now = Date.parse('2026-12-25T12:00:00Z');
  let active = oldEndpoint;
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.href === 'https://api.github.com/gists/test-gist') {
      expect(init?.cache).toBe('no-store');
      const envelope = encryptGistEndpointPayload(gistEncKey, {
        hostId: healthHostId,
        updatedAt: new Date(now).toISOString(),
        payload: {
          quickTunnelUrl: active.url,
          namedTunnelUrl: null,
          lanUrl: null,
          lanCertSha256: null,
          hostPublicKeyEd25519: 'test-public-key',
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 60_000).toISOString(),
        },
      });
      return Response.json({ files: { [DEFAULT_GIST_FILENAME]: { content: JSON.stringify(envelope) } } });
    }
    if (url.origin !== active.url) throw new TypeError('Failed to fetch');
    if (url.pathname === '/api/v1/health') return Response.json({ hostId: healthHostId });
    expect(url.pathname).toBe('/api/v1/ipc/invoke/hub%3Awork-tree');
    return Response.json({ ok: true, data: tree });
  });
  const session = createDesktopRemoteSession({
    hostId, deviceId: 'device', deviceSecret: 'test-secret',
    accessToken: 'access', refreshToken: 'refresh',
    baseUrl: oldEndpoint.url, gistId: 'test-gist', gistEncKey,
  }, { fetchImpl, nowMs: () => now });
  const bridge = createRemoteAistroBridge(session.auth);

  expect(await bridge.ipc.invoke('hub:work-tree', request)).toEqual(tree);
  active = newEndpoint;
  expect(await bridge.ipc.invoke('hub:work-tree', request)).toEqual(tree);
  expect(bridge.getConnectionState().endpoint).toMatchObject({ url: newEndpoint.url, mode: 'quick-tunnel' });
  expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('api.github.com/gists'))).toHaveLength(2);
});

it('기존 모바일 방식의 탐색 콜백을 다시 호출하고 WS 연결에도 새 주소를 사용한다', async () => {
  const getEndpoint = vi.fn<() => Promise<ResolvedEndpoint>>()
    .mockResolvedValueOnce(oldEndpoint)
    .mockResolvedValue(newEndpoint);
  const fetchImpl = vi.fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(Response.json({ ok: true, data: tree }))
    .mockResolvedValueOnce(Response.json({ ticket: 'ticket' }));
  const createWebSocket = vi.fn(() => ({
    readyState: 0, send: vi.fn(), close: vi.fn(), addEventListener: vi.fn(),
  }));
  const bridge = createRemoteAistroBridge({
    getEndpoint,
    deviceId: 'device',
    signRequest: async () => 'signature',
    getAccessToken: async () => 'token',
    onAuthExpired: async () => false,
    onTotpPrompt: async () => null,
    wsAuthMode: 'ticket',
    fetchImpl,
    createWebSocket,
  });

  try {
    expect(await bridge.ipc.invoke('hub:work-tree', request)).toEqual(tree);
    await bridge.connect();
    expect(getEndpoint).toHaveBeenCalledTimes(3);
    expect(fetchImpl).toHaveBeenLastCalledWith(`${newEndpoint.url}/api/v1/ws-ticket`, expect.anything());
    expect(createWebSocket).toHaveBeenCalledWith(
      'wss://new-host.trycloudflare.com/ws/v1/events?ticket=ticket&afterSeq=0', {},
    );
  } finally {
    bridge.disconnect();
  }
});

it('이전 LAN 임시 포트로 페어링한 세션이 호스트 확인 후 고정 포트로 전환한다', async () => {
  const hostId = 'lan-host';
  const oldLanUrl = 'http://192.168.0.24:56766';
  const newLanUrl = 'http://192.168.0.24:48712';
  let activeUrl = oldLanUrl;
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.origin !== activeUrl) throw new TypeError('Failed to fetch');
    if (url.pathname === '/api/v1/health') return Response.json({ hostId: sha256Hex(hostId).slice(0, 16) });
    return Response.json({ ok: true, data: tree });
  });
  const session = createDesktopRemoteSession({
    hostId, deviceId: 'device', deviceSecret: 'test-secret',
    accessToken: 'access', refreshToken: 'refresh',
    baseUrl: oldLanUrl, lanUrl: oldLanUrl,
  }, { fetchImpl });
  const bridge = createRemoteAistroBridge(session.auth);

  expect(await bridge.ipc.invoke('hub:work-tree', request)).toEqual(tree);
  activeUrl = newLanUrl;
  expect(await bridge.ipc.invoke('hub:work-tree', request)).toEqual(tree);
  expect(bridge.getConnectionState().endpoint).toMatchObject({ url: newLanUrl, mode: 'lan' });
});
