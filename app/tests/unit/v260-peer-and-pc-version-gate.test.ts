import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveHostAppVersion, resolveLatestClientApk } from '../../src/main/remote-host/client-apk-update.js';
import { REMOTE_REQUEST_HEADERS, signRemoteRequest } from '../../src/main/remote-host/crypto-auth.js';
import type { PeerHello } from '../../src/main/remote-host/peer-registry.js';
import { createRemoteHostServer } from '../../src/main/remote-host/server.js';
import { createRemoteAistroBridge, type RemoteAistroBridge } from '../../src/renderer/remote/remote-bridge';

const DEVICE_ID = 'peer-pc';
const OTHER_DEVICE_ID = 'other-pc';
const DEVICE_SECRET = 'ab'.repeat(32);
const OTHER_SECRET = 'cd'.repeat(32);
const ACCESS_TOKEN = 'peer-test-bearer';
const HOST_VERSION = '99.10.0';
const INSTALLER = `AI-Stro-Setup-${HOST_VERSION}.exe`;
const HELLO: PeerHello = {
  hostname: 'windows-peer', platform: 'win32', appVersion: HOST_VERSION, allowLevel: 'full-with-approval',
  adbAvailable: true, adbDevices: [{ serial: 'usb-123', state: 'device', model: 'Pixel' }],
};

describe('Windows 클라이언트 업데이트 및 인증된 피어 WebSocket', () => {
  let workspace: string;
  let server: ReturnType<typeof createRemoteHostServer>;
  let baseUrl: string;
  let estopActive: boolean;
  const clients: RemoteAistroBridge[] = [];

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'aistro-peer-test-'));
    estopActive = false;
    server = createRemoteHostServer({
      hostId: 'pc-test-host', hostVersion: HOST_VERSION, bindHost: '127.0.0.1', port: 0,
      getPreviewRoot: () => workspace,
      resolveDeviceSecret: (id) => id === DEVICE_ID ? DEVICE_SECRET : id === OTHER_DEVICE_ID ? OTHER_SECRET : undefined,
      verifyAccessToken: (token) => token === ACCESS_TOKEN,
      verifyTotp: () => false,
      exchangePairing: () => null,
      refreshAccessToken: () => null,
      invoke: () => null,
      send: () => undefined,
      isEstop: () => estopActive,
    });
    const address = await server.start();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const client of clients.splice(0)) client.disconnect();
    await server.close();
    await rm(workspace, { recursive: true, force: true });
  });

  function createClient(deviceId = DEVICE_ID) {
    const sockets: WebSocket[] = [];
    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => ({ url: baseUrl, mode: 'lan', latencyMs: 1 }),
      deviceId, deviceSecret: deviceId === DEVICE_ID ? DEVICE_SECRET : OTHER_SECRET,
      getAccessToken: async () => ACCESS_TOKEN,
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      wsAuthMode: 'ticket',
      maxReconnectAttempts: 0,
      createWebSocket: (url) => {
        const ws = new WebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    clients.push(bridge);
    return { bridge, sockets };
  }

  async function connect(bridge: RemoteAistroBridge) {
    await bridge.connect();
    await vi.waitFor(() => expect(bridge.getConnectionState().status).toBe('connected'));
  }

  it('SemVer 우선순위와 동일 순위 파일의 mtime을 적용한다', async () => {
    const appRoot = path.join(workspace, 'installed');
    const installedRelease = path.join(appRoot, 'release');
    const workspaceRelease = path.join(workspace, 'app', 'release');
    await mkdir(installedRelease, { recursive: true });
    await mkdir(workspaceRelease, { recursive: true });
    const options = { appRoot, workspaceRoot: workspace };
    await expect(resolveLatestClientApk('windows', options)).resolves.toBeNull();
    await writeFile(path.join(appRoot, 'package.json'), JSON.stringify({ version: '2.10.0' }));
    await expect(resolveHostAppVersion({ appRoot })).resolves.toBe('2.10.0');
    await expect(resolveHostAppVersion({ appRoot, hostVersion: 'v3.0' })).resolves.toBe('2.10.0');
    await writeFile(path.join(installedRelease, 'AI-Stro-Setup-2.9.0.exe'), 'older');
    await writeFile(path.join(installedRelease, 'AI-Stro-Setup-2.10.0-rc.2.exe'), 'rc2');
    const older = path.join(installedRelease, 'AI-Stro-Setup-2.10.0-rc.10.exe');
    const newer = path.join(workspaceRelease, 'AI-Stro-Setup-2.10.0-rc.10+new.exe');
    await writeFile(older, 'rc10');
    await writeFile(newer, 'rc10 build');
    await utimes(older, 1, 1);
    await utimes(newer, 2, 2);
    await writeFile(path.join(workspaceRelease, 'AI-Stro-Setup-200.01.0.exe'), 'invalid');
    await expect(resolveLatestClientApk('windows', options)).resolves.toMatchObject({ filePath: newer });
    const stable = path.join(workspaceRelease, 'AI-Stro-Setup-2.10.0.exe');
    await writeFile(stable, 'stable');
    await utimes(stable, 1, 1);
    await expect(resolveLatestClientApk('windows', options)).resolves.toMatchObject({ filePath: stable, version: '2.10.0' });
  });

  it('서명된 GET과 브리지 업데이트 조회를 지원하고 Windows 티켓을 한 번만 사용한다', async () => {
    const release = path.join(workspace, 'app', 'release');
    await mkdir(release, { recursive: true });
    const bytes = Buffer.from('Windows 설치판 검증용 바이트');
    await writeFile(path.join(release, INSTALLER), bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const { bridge } = createClient();
    const route = '/api/v1/client-update/check?target=windows';
    const timestampSec = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString('hex');
    const response = await fetch(`${baseUrl}${route}`, { headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      [REMOTE_REQUEST_HEADERS.deviceId]: DEVICE_ID,
      [REMOTE_REQUEST_HEADERS.timestamp]: String(timestampSec),
      [REMOTE_REQUEST_HEADERS.nonce]: nonce,
      [REMOTE_REQUEST_HEADERS.signature]: signRemoteRequest(DEVICE_SECRET, {
        method: 'GET', pathWithQuery: route, timestampSec, nonce, rawBody: '',
      }),
    } });
    expect(response.status).toBe(200);
    const metadata = { available: true, target: 'windows', hostVersion: HOST_VERSION, version: HOST_VERSION, filename: INSTALLER, sha256 };
    expect(await response.json()).toMatchObject(metadata);
    await expect(bridge.checkClientApkUpdate!('windows')).resolves.toMatchObject(metadata);
    const ticket = await bridge.requestClientApkTicket!('windows');
    expect(ticket).toMatchObject({ target: 'windows', filename: INSTALLER, sha256, sizeBytes: bytes.length });
    expect(ticket?.url).toMatch(/\/api\/v1\/client-update\/apk\/[0-9a-f]{64}$/);
    const downloads = await Promise.all([fetch(ticket!.url), fetch(ticket!.url)]);
    expect(downloads.map((item) => item.status).sort()).toEqual([200, 404]);
    const download = downloads.find((item) => item.ok)!;
    expect(download.headers.get('content-type')).toBe('application/octet-stream');
    expect(download.headers.get('content-disposition')).toBe(`attachment; filename="${INSTALLER}"`);
    expect(download.headers.get('x-aistro-apk-sha256')).toBe(sha256);
    const downloaded = Buffer.from(await download.arrayBuffer());
    expect(downloaded).toEqual(bytes);
    expect(createHash('sha256').update(downloaded).digest('hex')).toBe(sha256);

    const expiring = await bridge.requestClientApkTicket!('windows');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_001);
    expect((await fetch(expiring!.url)).status).toBe(404);
  });

  it('인증 ID로 등록하고 정책 승인과 같은 소켓의 결과만 매칭한다', async () => {
    const { bridge, sockets } = createClient();
    const other = createClient(OTHER_DEVICE_ID);
    const registry = server.getPeerRegistry();
    const changes = vi.fn();
    const unsubscribe = registry.onChange(changes);
    expect(bridge.sendPeerHello(HELLO)).toBe(false);
    expect(bridge.sendPeerActionResult({ requestId: 'closed', ok: true })).toBe(false);
    const onRequest = vi.fn();
    bridge.onPeerActionRequest(onRequest);
    await connect(bridge);
    await connect(other.bridge);
    const brokenSend = vi.spyOn(sockets[0]!, 'send').mockImplementationOnce(() => { throw new Error('전송 실패'); });
    expect(bridge.sendPeerHello(HELLO)).toBe(false);
    brokenSend.mockRestore();
    sockets[0]!.send(JSON.stringify({ ...HELLO, type: 'peer-hello', deviceId: OTHER_DEVICE_ID }));
    await vi.waitFor(() => expect(registry.listPeers()).toEqual([
      { ...HELLO, deviceId: DEVICE_ID, lastSeenAt: expect.any(Number) },
    ]));
    expect(changes).toHaveBeenCalled();
    unsubscribe();
    expect(other.bridge.sendPeerHello(HELLO)).toBe(true);
    await vi.waitFor(() => expect(registry.listPeers()).toHaveLength(2));

    const dispatch = { deviceId: DEVICE_ID, estopActive: false };
    await expect(registry.dispatchAction({ ...dispatch, projectPermissionMode: 'plan', action: 'peer:adb-install-apk', approved: true }))
      .resolves.toMatchObject({ ok: false, decision: 'deny', riskTier: 'R1' });
    await expect(registry.dispatchAction({ ...dispatch, projectPermissionMode: 'ask', action: 'peer:adb-install-apk' }))
      .resolves.toMatchObject({ ok: false, decision: 'require-approval', riskTier: 'R1' });
    await expect(registry.dispatchAction({ ...dispatch, projectPermissionMode: 'proactive', action: 'peer:exec-shell', payload: { command: 'echo test' } }))
      .resolves.toMatchObject({ ok: false, decision: 'require-approval', riskTier: 'R2' });
    const r3 = { ...dispatch, projectPermissionMode: 'full-access', action: 'peer:exec-shell', payload: { command: 'diskpart' } };
    await expect(registry.dispatchAction(r3)).resolves.toMatchObject({ ok: false, decision: 'require-approval', riskTier: 'R3' });
    expect(onRequest).not.toHaveBeenCalled();

    const r0 = registry.dispatchAction({ ...dispatch, projectPermissionMode: 'ask', action: 'peer:adb-devices' });
    await vi.waitFor(() => expect(onRequest).toHaveBeenCalledTimes(1));
    const requestId = onRequest.mock.calls[0]![0].requestId as string;
    other.sockets[0]!.send(JSON.stringify({ type: 'peer-action-result', deviceId: DEVICE_ID, requestId, ok: true, result: 'wrong peer' }));
    expect(other.bridge.sendPeerHeartbeat({ hostname: 'heartbeat-received' })).toBe(true);
    await vi.waitFor(() => expect(registry.listPeers()).toContainEqual(expect.objectContaining({
      deviceId: OTHER_DEVICE_ID, hostname: 'heartbeat-received',
    })));
    expect(bridge.sendPeerActionResult({ requestId, ok: true, result: HELLO.adbDevices })).toBe(true);
    await expect(r0).resolves.toMatchObject({ ok: true, riskTier: 'R0', result: HELLO.adbDevices });

    // 테스트 수신기는 결과만 회신한다. 명령과 APK는 실제로 실행하지 않는다.
    bridge.onPeerActionRequest((frame) => bridge.sendPeerActionResult({ requestId: frame.requestId, ok: true, result: frame.approved }));
    await expect(registry.dispatchAction({ ...dispatch, projectPermissionMode: 'proactive', action: 'peer:adb-install-apk' }))
      .resolves.toMatchObject({ ok: true, decision: 'allow', riskTier: 'R1', result: false });
    await expect(registry.dispatchAction({ ...r3, approved: true }))
      .resolves.toMatchObject({ ok: true, decision: 'require-approval', riskTier: 'R3', result: true });
  });

  it('버전 불일치, 타임아웃, E-STOP, 동일 ID 재연결 및 소켓 종료를 정리한다', async () => {
    const first = createClient();
    const replacement = createClient();
    const registry = server.getPeerRegistry();
    const request = vi.fn();
    const cancel = vi.fn();
    const stopRequests = first.bridge.onPeerActionRequest(request);
    first.bridge.onPeerActionCancel(cancel);
    await connect(first.bridge);
    expect(first.bridge.sendPeerHeartbeat(HELLO)).toBe(true);
    expect(first.bridge.sendPeerHello({ ...HELLO, appVersion: '1.0.0' })).toBe(true);
    await vi.waitFor(() => expect(registry.listPeers()[0]?.appVersion).toBe('1.0.0'));
    const dispatch = { deviceId: DEVICE_ID, estopActive: false, projectPermissionMode: 'ask', action: 'peer:adb-devices' };
    await expect(registry.dispatchAction(dispatch)).resolves.toMatchObject({ ok: false, code: 'PEER_VERSION_MISMATCH' });
    expect(request).not.toHaveBeenCalled();
    expect(first.bridge.sendPeerHeartbeat({ appVersion: HOST_VERSION })).toBe(true);
    await vi.waitFor(() => expect(registry.listPeers()[0]?.appVersion).toBe(HOST_VERSION));

    await expect(registry.dispatchAction({ ...dispatch, timeoutMs: 30 })).resolves.toMatchObject({ ok: false, code: 'PEER_TIMEOUT' });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const timedOutId = request.mock.calls[0]![0].requestId as string;
    expect(registry.handleActionResult(DEVICE_ID, { type: 'peer-action-result', requestId: timedOutId, ok: true })).toBe(false);

    const pending = registry.dispatchAction(dispatch);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const pendingId = request.mock.calls[1]![0].requestId as string;
    estopActive = true;
    server.publishEvent('chain:estop-state', { active: true });
    await expect(pending).resolves.toMatchObject({ ok: false, code: 'PEER_CANCELLED', reason: 'E-STOP' });
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith({ type: 'peer-action-cancel', requestId: pendingId }));
    expect(registry.handleActionResult(DEVICE_ID, { type: 'peer-action-result', requestId: pendingId, ok: true })).toBe(false);
    await expect(registry.dispatchAction(dispatch)).resolves.toMatchObject({ ok: false, code: 'PEER_ESTOP' });
    estopActive = false;
    server.publishEvent('chain:estop-state', { active: false });

    await connect(replacement.bridge);
    const oldPending = registry.dispatchAction(dispatch);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(replacement.bridge.sendPeerHello({ ...HELLO, hostname: 'replacement' })).toBe(true);
    await expect(oldPending).resolves.toMatchObject({ ok: false, code: 'PEER_DISCONNECTED' });
    first.bridge.disconnect();
    stopRequests();
    await vi.waitFor(() => expect(registry.listPeers()).toContainEqual(expect.objectContaining({ hostname: 'replacement' })));

    const replacementRequest = vi.fn();
    replacement.bridge.onPeerActionRequest(replacementRequest);
    const closing = registry.dispatchAction(dispatch);
    await vi.waitFor(() => expect(replacementRequest).toHaveBeenCalledOnce());
    replacement.bridge.disconnect();
    await expect(closing).resolves.toMatchObject({ ok: false, code: 'PEER_DISCONNECTED' });
    expect(registry.listPeers()).toEqual([]);
  });
});
