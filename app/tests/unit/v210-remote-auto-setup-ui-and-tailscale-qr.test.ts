import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RemoteHostPanel, runRemoteHostSetup } from '../../src/renderer/components/settings/RemoteHostPanel';
import { parsePairingQrPayload } from '../../src/renderer/components/remote/RemoteConnectModal';
import { createMobileRemoteConnection } from '../../src/renderer/mobile/mobile-entry';
import { sanitizeRemoteProfileMeta } from '../../src/renderer/remote/bootstrap-mode';
import { createDesktopRemoteSession, requestRemotePairing } from '../../src/renderer/remote/remote-session';

const tailscaleUrl = 'http://100.64.10.11:48712';
const lanUrl = 'http://192.168.0.10:48712';
const qr = {
  v: 1 as const, hostId: 'host', pairSessionId: 'session', pairCode: '123456',
  pairSecret: '11'.repeat(32), lanUrl,
};

describe('TASK-545 원격 호스트 UI 및 Tailscale', () => {
  it('자동 설정, 설치 및 감지 상태를 표시한다', () => {
    const html = renderToStaticMarkup(createElement(RemoteHostPanel, {
      config: { enabled: false, tunnelMode: 'lan-only' },
      status: {
        running: false, tailscaleUrl,
        prerequisites: {
          totpEnrolled: false, encryptionAvailable: true, cloudflaredInstalled: false,
          cloudflaredVersion: null, hasGithubToken: false,
          namedTunnelDomainSet: false, hasNamedTunnelToken: false,
          readyForMode: { lan: false, quick: false, named: false },
          missingByMode: { lan: [], quick: [], named: [] },
        },
      },
    }));
    expect(html).toContain('⚡ Quick+Gist 자동 설치·연동');
    expect(html).toContain('cloudflared만 자동 설치');
    expect(html).toContain('Tailscale 감지됨');
    expect(html).toContain(tailscaleUrl);
    expect(html).not.toMatch(/\sstyle=/);
    const css = readFileSync('src/renderer/styles/v20-remote-mobile.css', 'utf8');
    expect(css).not.toMatch(/#[\da-f]{3,8}\b/i);
  });

  it('기존 QR 형식을 파싱한다', () => {
    expect(parsePairingQrPayload(JSON.stringify(qr))).toMatchObject(qr);
  });

  for (const fields of [{ tailscaleUrl }, { endpoints: { tailscaleUrl } }]) {
    it(`QR 파서의 Tailscale 주소 보존 (${JSON.stringify(fields)})`, () => {
      expect(parsePairingQrPayload(JSON.stringify({ ...qr, ...fields }))).toMatchObject({ tailscaleUrl });
    });
  }

  it('콜백이 없으면 각 IPC를 호출하고 콜백이 있으면 우선 사용한다', async () => {
    const invoke = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
    vi.stubGlobal('aiStro', { ipc: { invoke } });
    try {
      await expect(runRemoteHostSetup('quick-gist')).resolves.toBe(true);
      await expect(runRemoteHostSetup('cloudflared')).resolves.toBe(false);
      expect(invoke.mock.calls).toEqual([
        ['remote-host:auto-setup-quick-gist', { installCloudflared: true }],
        ['remote-host:install-cloudflared', {}],
      ]);
      const callback = vi.fn().mockResolvedValue({ ok: true });
      await expect(runRemoteHostSetup('quick-gist', callback)).resolves.toBe(true);
      expect(callback).toHaveBeenCalledOnce();
      expect(invoke).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('프로필에 Tailscale 비밀 없는 주소만 보존한다', () => {
    const profile = { hostId: 'host', deviceId: 'device', deviceName: '노트북' };
    expect(sanitizeRemoteProfileMeta({ ...profile, tailscaleUrl })).toEqual({ ...profile, tailscaleUrl });
    expect(sanitizeRemoteProfileMeta({ ...profile, tailscaleUrl: 'https://example.com' })).toEqual(profile);
  });

  it.each([{ tailscaleUrl }, { endpoints: { tailscaleUrl } }])('LAN 실패 후 모바일·태블릿 공용 연결 및 노트북 연결에 Tailscale을 사용한다 (%j)', async (fields) => {
    const hostId = createHash('sha256').update(qr.hostId).digest('hex').slice(0, 16);
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith(lanUrl)) throw new TypeError('연결 실패');
      if (String(input).endsWith('/pair/exchange')) {
        return Response.json({
          deviceId: 'device', deviceSecret: '22'.repeat(32), accessToken: 'access', refreshToken: 'refresh',
        });
      }
      if (String(input).endsWith('/health')) return Response.json({ hostId });
      return Response.json({ ok: true, data: { items: [] } });
    });
    const credentials = await requestRemotePairing({
      qr: { ...qr, ...fields }, deviceName: '테스트 기기', totpCode: '123456',
    }, { fetchImpl });
    expect(credentials).toMatchObject({ tailscaleUrl, baseUrl: tailscaleUrl });
    const session = createDesktopRemoteSession(credentials, { fetchImpl });
    await expect(session.auth.getEndpoint()).resolves.toMatchObject({ mode: 'tailscale', url: tailscaleUrl, health: { hostId } });
    const mobile = createMobileRemoteConnection(credentials, { fetchImpl });
    await expect(mobile.bridge.ipc.invoke('queue:list', {})).resolves.toEqual({ items: [] });
    expect(fetchImpl).toHaveBeenCalledWith(`${tailscaleUrl}/api/v1/ipc/invoke/queue%3Alist`, expect.any(Object));
  });
});
