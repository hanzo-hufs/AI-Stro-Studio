import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createAppServices } from '../../src/main/ipc/app-services';
import {
  ensureSecretEndpointGist, installCloudflaredBinary, managedCloudflaredPath, probeGhCliAuth, readGhAuthToken,
} from '../../src/main/remote-host/auto-setup';
import type { ProbeCloudflaredOptions } from '../../src/main/remote-host/prerequisites';
import { detectTailscaleIpv4 } from '../../src/main/remote-host/service';
import { classifyRemoteInvokeChannel } from '../../src/main/remote-host/rpc-policy';
import {
  isAllowedRemoteUrl, isPrivateOrLoopbackHost, resolveRemoteEndpoint,
} from '../../src/renderer/remote/endpoint-resolver';

describe.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('cloudflared 설치', () => {
  it('공식 리다이렉트를 따라 검증된 파일을 교체하고 실패 시 정상 파일을 보존한다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aistro-cloudflared-'));
    const binaryPath = managedCloudflaredPath(root);
    try {
      await mkdir(path.dirname(binaryPath), { recursive: true });
      await writeFile(binaryPath, 'old');
      // 실행 파일 헤더 검증(64바이트 이상 + Windows PE MZ/PE 서명)을 통과하는 다운로드 본문
      const binary = Buffer.alloc(128);
      binary.write('MZ', 0, 'ascii');
      binary.writeUInt32LE(64, 0x3c);
      binary.writeUInt32LE(0x4550, 64);
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.redirect('https://release-assets.githubusercontent.com/binary', 302))
        .mockResolvedValueOnce(new Response(new Uint8Array(binary)));
      const verify = vi.fn(async ({ binaryPath: staged }: ProbeCloudflaredOptions = {}) => {
        expect(staged).not.toBe(binaryPath);
        expect(await readFile(binaryPath, 'utf8')).toBe('old');
        expect(await readFile(staged!)).toEqual(binary);
        return { installed: true, version: 'cloudflared version test' };
      });
      const options = { userDataDir: root, fetchImpl, verify };
      expect(await installCloudflaredBinary(options)).toMatchObject({ ok: true, binaryPath });
      expect(fetchImpl).toHaveBeenNthCalledWith(2, 'https://release-assets.githubusercontent.com/binary',
        expect.objectContaining({ redirect: 'manual', credentials: 'omit' }));

      for (const url of ['https://evil.test/binary', 'http://objects.githubusercontent.com/binary',
        'https://127.0.0.1/binary', 'https://user@objects.githubusercontent.com/binary']) {
        fetchImpl.mockClear().mockResolvedValueOnce(Response.redirect(url, 302));
        expect(await installCloudflaredBinary(options)).toMatchObject({ ok: false });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
      }
      fetchImpl.mockResolvedValueOnce(new Response('invalid'));
      expect(await installCloudflaredBinary({ ...options, verify: async () => ({ installed: false, version: null }) }))
        .toMatchObject({ ok: false });
      expect(await readFile(binaryPath)).toEqual(binary);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

it('gh 토큰을 메인 내부에서만 사용하고 Gist 응답과 오류에서 원문을 제외한다', async () => {
  const token = 'gho_test_secret';
  const execFile: NonNullable<Parameters<typeof readGhAuthToken>[0]>['execFile'] = vi.fn(
    (file, args, options, callback) => {
      expect(file).toBe('gh');
      expect(args).toEqual(['auth', 'token', '--hostname', 'github.com']);
      expect(options).toMatchObject({ shell: false, timeout: 3000 });
      callback(null, token + '\n', '');
    },
  );
  expect(await probeGhCliAuth({ execFile })).toBe(true);
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'abc123', public: false }));
  const authorization = await readGhAuthToken({ execFile });
  expect(await ensureSecretEndpointGist({ token: authorization!, fetchImpl })).toBe('abc123');
  expect(fetchImpl).toHaveBeenCalledWith('https://api.github.com/gists', expect.objectContaining({
    method: 'POST', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer ' + token }),
  }));
  const body = JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body));
  expect(body).toMatchObject({ public: false, files: { 'aistro-endpoint.enc.json': { content: '{"pending":true}' } } });
  expect(JSON.stringify(body)).not.toContain(token);
  fetchImpl.mockResolvedValueOnce(Response.json({ id: 'abc123', public: false }));
  expect(await ensureSecretEndpointGist({ token, gistId: 'abc123', fetchImpl })).toBe('abc123');
  expect(fetchImpl).toHaveBeenNthCalledWith(2, 'https://api.github.com/gists/abc123',
    expect.objectContaining({ method: 'GET' }));
  fetchImpl.mockResolvedValueOnce(Response.json({ id: 'abc123', public: true }));
  await expect(ensureSecretEndpointGist({ token, gistId: 'abc123', fetchImpl })).rejects.toThrow(/^github-gist-setup-failed$/);
  fetchImpl.mockRejectedValueOnce(new Error(token));
  await expect(ensureSecretEndpointGist({ token, fetchImpl })).rejects.toThrow(/^github-gist-setup-failed$/);
});

function iface(address: string, internal = false) {
  return { vpn: [{ address, family: 'IPv4', internal } as NetworkInterfaceInfo] };
}

it.each(['100.64.0.1', '100.100.20.30', '100.127.255.254'])('Tailscale IPv4 허용 %s', address => {
  expect(detectTailscaleIpv4(iface(address))).toBe(address);
  expect(detectTailscaleIpv4(iface(address, true))).toBeNull();
  expect(isPrivateOrLoopbackHost(address)).toBe(true);
});

it.each(['100.63.0.1', '100.128.0.1', '8.8.8.8', '100.64.0.999'])('범위 밖 IPv4 거부 %s', address => {
  expect(detectTailscaleIpv4(iface(address))).toBeNull();
  expect(isAllowedRemoteUrl('http://' + address, { allowPrivateHttp: true })).toBe(false);
});

it('LAN 실패 다음 Tailscale을 탐색하고 도달 시 Named 요청을 생략한다', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ hostId: 'host' }));
  await expect(resolveRemoteEndpoint({
    lanUrl: 'http://192.168.1.10:1234', tailscaleUrl: 'http://100.64.0.1:1234',
    namedTunnelUrl: 'https://named.example', deviceId: 'device',
    signRequest: async () => 'signature', expectedHostId: 'host',
  }, { fetchImpl, randomNonce: () => 'nonce' })).resolves.toMatchObject({ mode: 'tailscale' });
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    'http://192.168.1.10:1234/api/v1/health', 'http://100.64.0.1:1234/api/v1/health',
  ]);
});

it('실제 앱 핸들러에서 로컬 전용 및 E-STOP 제한을 적용한다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-auto-setup-'));
  try {
    const services = await createAppServices({
      userDataDir: root, resourcesPath: root, push: vi.fn(), updater: { disabled: true },
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });
    try {
      services.handlers.send['chain:estop']({ active: true });
      for (const channel of ['remote-host:install-cloudflared', 'remote-host:auto-setup-quick-gist'] as const) {
        expect(classifyRemoteInvokeChannel(channel, {})).toBe('LOCAL_ONLY');
        await expect(services.handlers.invoke[channel]({})).resolves.toMatchObject({ ok: false, reason: 'estop' });
      }
    } finally {
      await services.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
