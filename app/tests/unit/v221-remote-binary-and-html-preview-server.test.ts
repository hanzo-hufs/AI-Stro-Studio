// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRemoteHostServer } from '../../src/main/remote-host/server';
import { createRemoteAistroBridge } from '../../src/renderer/remote/remote-bridge';

const html = '<style>body{color:blue}</style><img src="logo_01.png"><script>void 0</script>';
const png = Uint8Array.of(137, 80, 78, 71, 0, 255);
const bytes = Uint8Array.from({ length: 4096 }, (_, index) => index % 256);
const buffer = Buffer.from([99, 0, 255, 99]).subarray(1, 3);
const secret = '42'.repeat(32);

describe('remote binary RPC and HTML preview', () => {
  let directory: string;
  let root: string;
  let activeRoot: string | undefined;
  let baseUrl: string;
  let server: ReturnType<typeof createRemoteHostServer>;
  let authorization = 'access';
  let rawResponse = '';

  function bridge(unsupported = false) {
    return createRemoteAistroBridge({
      getEndpoint: async () => ({ url: baseUrl, mode: 'lan', latencyMs: 0 }),
      deviceId: 'reader',
      deviceSecret: secret,
      getAccessToken: async () => authorization,
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      fetchImpl: async (url, init) => {
        if (unsupported) return new Response(null, { status: 404 });
        const response = await fetch(url, init);
        rawResponse = await response.clone().text();
        return response;
      },
    });
  }

  beforeEach(async () => {
    authorization = 'access';
    directory = await mkdtemp(path.join(tmpdir(), 'aistro-preview-'));
    root = path.join(directory, 'workspace');
    activeRoot = root;
    await mkdir(path.join(root, 'drafts'), { recursive: true });
    await Promise.all([
      writeFile(path.join(root, 'drafts', 'draft.htm'), html),
      writeFile(path.join(root, 'drafts', 'logo_01.png'), png),
      writeFile(path.join(root, 'drafts', '.env'), 'private'),
      writeFile(path.join(root, 'drafts', 'secret.html'), 'private'),
      writeFile(path.join(root, 'secret.txt'), 'private'),
      writeFile(path.join(directory, 'outside.html'), html),
    ]);
    const deps = {
      hostId: 'host',
      getPreviewRoot: () => activeRoot,
      resolveDeviceSecret: (deviceId: string) => deviceId === 'reader' ? secret : undefined,
      resolveDeviceTrustTier: () => 'readonly' as const,
      verifyAccessToken: (token: string) => token === 'access',
      verifyTotp: () => false,
      exchangePairing: () => null,
      refreshAccessToken: () => null,
      invoke: () => ({
        ok: true, kind: 'image', mime: 'image/png', data: bytes,
        extra: [buffer, { 0: 17 }],
      }),
      send: () => undefined,
    };
    server = createRemoteHostServer(deps);
    const address = await server.start();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('uses Base64 for Uint8Array and sliced Buffer while preserving legacy maps', async () => {
    const result = await bridge().ipc.invoke('preview:read', { path: 'drafts/logo_01.png' });
    expect(rawResponse.includes('"__aistroBytesB64"')).toBe(true);
    expect(rawResponse.length).toBeLessThan(JSON.stringify(bytes).length / 7);
    expect(result).toMatchObject({ data: bytes, extra: [Uint8Array.of(0, 255), { 0: 17 }] });
  });

  it('serves original HTML and relative PNG bytes to a readonly device', async () => {
    const url = await bridge().createPreviewUrl!('drafts/draft.htm');
    expect(url).toMatch(new RegExp(`^${baseUrl}/api/v1/preview/[0-9a-f]{64}/$`));
    const page = await fetch(url!);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const csp = page.headers.get('content-security-policy') ?? '';
    const httpsUrl = url!.replace(/^http:/, 'https:');
    expect(csp).toContain(`script-src 'unsafe-inline' ${url} ${httpsUrl}`);
    expect(csp).toContain(`img-src ${url} ${httpsUrl} data: blob:;`);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain("'self'");
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toBe(html);
    const asset = await fetch(new URL('logo_01.png', url!), { headers: { Origin: 'null' } });
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toBe('image/png');
    expect(asset.headers.get('access-control-allow-origin')).toBe('null');
    expect(new Uint8Array(await asset.arrayBuffer())).toEqual(png);
  });

  it('evicts the least recently used ticket and rejects tickets after a project switch', async () => {
    const client = bridge();
    const first = (await client.createPreviewUrl!('drafts/draft.htm'))!;
    const second = (await client.createPreviewUrl!('drafts/draft.htm'))!;
    for (let index = 0; index < 62; index += 1) {
      expect(await client.createPreviewUrl!('drafts/draft.htm')).not.toBeNull();
    }
    expect((await fetch(first)).status).toBe(200);
    expect(await client.createPreviewUrl!('drafts/draft.htm')).not.toBeNull();
    expect((await fetch(second)).status).toBe(404);
    expect((await fetch(first)).status).toBe(200);
    activeRoot = directory;
    expect((await fetch(first)).status).toBe(404);
  });

  it('rejects disallowed paths and missing, expired or revoked tickets', async () => {
    const client = bridge();
    expect(await client.createPreviewUrl!(path.join(directory, 'outside.html'))).toBeNull();
    expect(await client.createPreviewUrl!('drafts/secret.html')).toBeNull();
    const url = (await client.createPreviewUrl!('drafts/draft.htm'))!;
    expect([403, 404]).toContain((await fetch(url + '..%2fsecret.txt')).status);
    expect([403, 404]).toContain((await fetch(url + '.env')).status);
    expect((await fetch(`${baseUrl}/api/v1/preview/${'a'.repeat(64)}/`)).status).toBe(404);
    server.disconnectDevice('reader');
    expect((await fetch(url)).status).toBe(404);
    const expiring = (await client.createPreviewUrl!('drafts/draft.htm'))!;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_001);
    expect((await fetch(expiring)).status).toBe(404);
  });

  it('requires signed headers and Bearer authentication and falls back on 404', async () => {
    const unsigned = await fetch(baseUrl + '/api/v1/preview-ticket', {
      method: 'POST', body: JSON.stringify({ path: 'drafts/draft.htm' }),
      headers: { Authorization: 'Bearer access' },
    });
    expect(unsigned.status).toBe(404);
    authorization = 'invalid';
    expect(await bridge().createPreviewUrl!('drafts/draft.htm')).toBeNull();
    expect(JSON.parse(rawResponse)).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(await bridge(true).createPreviewUrl!('drafts/draft.htm')).toBeNull();
  });
});
