import { createServer, request } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { handleRemotePreviewAsset, handleRemoteUpload } from '../../src/main/remote-host/preview-proxy';
import { createMobilePushRouter, redactPushText } from '../../src/renderer/mobile/push-notifications';

const limit = 20 * 1024 * 1024;
let root: string;
let stagingDir: string;
let origin: string;
const server = createServer((req, res) => {
  if (req.method === 'POST') void handleRemoteUpload(req, res, { stagingDir });
  else void handleRemotePreviewAsset(req, res, { resolveProjectRoot: (id) => id === 'test' ? root : undefined });
});

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'aistro-preview-'));
  stagingDir = path.join(root, 'staging');
  await writeFile(path.join(root, 'example.txt'), '0123456789abcdef');
  await writeFile(path.join(root, '.env'), 'fixture');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
  origin = 'http://127.0.0.1:' + address.port;
});

afterAll(async () => {
  if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (root) await rm(root, { recursive: true, force: true });
});

function preview(relPath: string, range?: string) {
  const query = new URLSearchParams({ projectId: 'test', relPath });
  return fetch(origin + '/api/v1/preview/asset?' + query, { headers: range ? { Range: range } : {} });
}

function upload(name: string, body: BodyInit, type = 'application/octet-stream') {
  return fetch(origin + '/api/v1/upload', {
    method: 'POST', headers: { 'X-AIStro-Filename': name, 'Content-Type': type }, body,
  });
}

describe('remote preview', () => {
  it('serves a file with sandboxed, non-cacheable headers', async () => {
    const response = await preview('example.txt');
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; sandbox",
    );
    expect(await response.text()).toBe('0123456789abcdef');
  });

  it('streams the requested byte interval', async () => {
    const response = await preview('example.txt', 'bytes=0-9');
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes 0-9/16');
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(await response.text()).toBe('0123456789');
  });

  it('rejects an unsatisfiable range', async () => {
    const response = await preview('example.txt', 'bytes=20-30');
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */16');
  });

  it.each(['../example.txt', '.env', 'secrets/notes.txt', 'certificate.pem'])('denies %s', async (name) => {
    expect((await preview(name)).status).toBe(403);
  });
});

describe('remote upload', () => {
  it.each([
    ['picture.png', 'image/png', false],
    ['notes.txt', 'text/plain; charset=utf-8', true],
  ] as const)('stages %s with its actual byte count', async (name, mimeType, json) => {
    const bytes = json ? Buffer.from('notes') : Buffer.from([137, 80, 78, 71]);
    const response = json
      ? await upload(name, JSON.stringify({ base64: bytes.toString('base64') }), 'application/json')
      : await upload(name, new Uint8Array(bytes));
    expect(response.status).toBe(200);
    const result = await response.json() as { stagedPath: string; sizeBytes: number; mimeType: string };
    expect(result).toMatchObject({ sizeBytes: bytes.length, mimeType });
    expect(path.dirname(result.stagedPath)).toBe(stagingDir);
    expect(path.basename(result.stagedPath)).toMatch(new RegExp('^[a-f0-9-]{36}-' + name.replace('.', '\\.') + '$'));
    expect(await readFile(result.stagedPath)).toEqual(bytes);
  });

  it.each(['.env', 'sample.exe', 'sample.lnk', 'sample.svg', '../evil.txt'])('rejects %s', async (name) => {
    expect((await upload(name, 'fixture')).status).toBe(403);
  });

  it('enforces the separate JSON upload limit', async () => {
    const base64 = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
    expect((await upload('large.txt', JSON.stringify({ base64 }), 'application/json')).status).toBe(413);
  });

  it('rejects a known oversized upload', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(origin + '/api/v1/upload', {
        method: 'POST',
        headers: { 'X-AIStro-Filename': 'large.txt', 'Content-Length': limit + 1 },
      }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(413);
  });

  it('rejects an oversized chunked upload and discards partial data', async () => {
    const response = await fetch(origin + '/api/v1/upload', {
      method: 'POST', headers: { 'X-AIStro-Filename': 'chunked.txt' }, duplex: 'half',
      body: new Blob([new Uint8Array(limit + 1)]).stream(),
    } as RequestInit & { duplex: 'half' });
    expect(response.status).toBe(413);
    expect((await readdir(stagingDir)).some((name) => name.endsWith('chunked.txt'))).toBe(false);
  });
});

describe('mobile push router', () => {
  it('routes urgent approvals and routine events through native channels', async () => {
    const schedule = vi.fn(async () => {});
    const createChannel = vi.fn(async () => {});
    const router = createMobilePushRouter({ localNotifications: { schedule, createChannel } });
    for (const channel of ['gate:opened', 'chat:event', 'head:review-queued', 'chat:blocker-ping-changed', 'chain:estop-state']) {
      await router.handleEvent({ channel, payload: { events: [{ type: 'approval.requested' }] } });
    }
    expect(schedule).toHaveBeenCalledTimes(5);
    expect(schedule).toHaveBeenNthCalledWith(2, { notifications: [expect.objectContaining({ channelId: 'aistro_urgent' })] });
    expect(schedule).toHaveBeenNthCalledWith(3, { notifications: [expect.objectContaining({ channelId: 'aistro_updates' })] });
    expect(createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'aistro_urgent', importance: 5 }));
  });

  it('uses web notifications, suppresses duplicates, and ignores text deltas', async () => {
    let now = 0;
    const showWebNotification = vi.fn();
    const router = createMobilePushRouter({ now: () => now, showWebNotification });
    const event = { channel: 'gate:opened', seq: 42 };
    await router.handleEvent(event);
    now = 14_999;
    await router.handleEvent(event);
    await router.handleEvent({ channel: 'chat:event', payload: { events: [{ type: 'text.delta' }] } });
    expect(showWebNotification).toHaveBeenCalledTimes(1);
    now = 15_000;
    await router.handleEvent(event);
    expect(showWebNotification).toHaveBeenCalledTimes(2);
  });

  it('masks credential patterns and keeps raw payloads out of notifications', async () => {
    const secret = 'sk-examplefixture123456789';
    const jwt = 'eyJheader.examplePayload.exampleSignature';
    expect(redactPushText('API_KEY=' + secret + ' JWT ' + jwt)).toContain('[마스킹]');
    expect(redactPushText('API_KEY=' + secret + ' JWT ' + jwt)).not.toMatch(/examplefixture|examplePayload/);
    const showWebNotification = vi.fn();
    await createMobilePushRouter({ showWebNotification }).handleEvent({ channel: 'gate:opened', payload: { text: secret } });
    expect(JSON.stringify(showWebNotification.mock.calls)).not.toContain(secret);
  });
});
