import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';
import { registerIpcHandlers, type InvokeHandlers, type SendHandlers } from '../../src/main/ipc/guard';
import { GistDirectory, type EndpointEnvelope } from '../../src/main/remote-host/gist-directory';
import { classifyRemoteInvokeChannel, isRemoteEventAllowed } from '../../src/main/remote-host/rpc-policy';
import { createRemoteHostSecretPersistence } from '../../src/main/remote-host/secret-persistence';

afterEach(() => vi.unstubAllGlobals());

it('restores the host identity and secrets from an encrypted snapshot after restart', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aistro-remote-host-'));
  const key = randomBytes(32);
  const adapter = {
    isAvailable: () => true,
    encrypt: (text: string) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decrypt: (data: Buffer) => {
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
  try {
    const store = createRemoteHostSecretPersistence(dir, adapter);
    const snapshot = {
      ...store.load(), enabled: true, namedTunnelToken: 'mock-named-tunnel', githubToken: 'mock-github-token',
      devices: [{
        deviceId: 'd1', deviceName: 'Phone', platform: 'ios', pairedAt: 123, trustTier: 'standard' as const,
        deviceSecret: 'mock-device-secret', refreshTokenHash: 'mock-refresh-hash',
        refreshExpiresAt: 1000, revokedRefreshHashes: [],
      }],
    };
    store.save(snapshot);
    const restarted = createRemoteHostSecretPersistence(dir, adapter);
    expect(restarted.load()).toEqual(snapshot);
    const metadata = readFileSync(path.join(dir, 'remote-host', 'state.json'));
    expect(JSON.parse(metadata.toString('utf8'))).toMatchObject({
      hostId: snapshot.hostId, devices: [{ deviceId: 'd1', deviceName: 'Phone', platform: 'ios', pairedAt: 123, trustTier: 'standard' }],
    });
    const encrypted = readFileSync(path.join(dir, 'remote-host', 'secrets.bin'));
    for (const secret of [snapshot.gistEncKeyBase64, snapshot.namedTunnelToken, snapshot.githubToken,
      snapshot.devices[0]!.deviceSecret, snapshot.devices[0]!.refreshTokenHash]) {
      expect(metadata.includes(secret)).toBe(false);
      expect(encrypted.includes(secret)).toBe(false);
    }
    const unavailable = createRemoteHostSecretPersistence(dir, { ...adapter, isAvailable: () => false });
    expect(() => unavailable.load()).toThrow();
    expect(() => unavailable.save(snapshot)).toThrow();
    expect(restarted.load()).toEqual(snapshot);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('rejects a public Gist before sending a PATCH', async () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ public: true }));
  vi.stubGlobal('fetch', fetchMock);
  const envelope: EndpointEnvelope = {
    v: 1, alg: 'AES-256-GCM', hostId: '0123456789abcdef', updatedAt: '2026-12-21T00:00:00Z',
    iv: Buffer.alloc(12).toString('base64'), ciphertext: Buffer.from('test').toString('base64'),
    tag: Buffer.alloc(16).toString('base64'),
  };
  await expect(new GistDirectory({ token: 'mock-token' }).updateSecretGist('abc', envelope)).rejects.toThrow('Secret Gist');
  expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['GET']);
});

const local = [
  'remote-host:install-cloudflared', 'remote-host:auto-setup-quick-gist',
  'remote-host:status', 'remote-host:config-update', 'remote-host:pair-begin', 'remote-host:devices-list',
  'remote-host:device-revoke', 'plugins:scan-pc', 'remote-host:device-trust-set',
  'android-builder:status', 'android-builder:install-toolchain', 'android-builder:remove-toolchain', 'android-builder:build-apk',
  'android-emulator:status',
  'android-emulator:install',
  'android-emulator:start',
  'android-emulator:stop',
  'android-emulator:install-apk',
  'android-emulator:scrcpy-status',
  'android-emulator:scrcpy-install',
  'android-emulator:scrcpy-start',
  'android-emulator:scrcpy-stop',
  'android-emulator:scrcpy-input',
  'android-emulator:apk-inspect',
];
const totp = ['plugins:import-pc', 'plugins:install', 'plugins:toggle', 'plugins:move-scope', 'plugins:remove'];

it('enforces the three remote invoke policy tiers and allows the status event', () => {
  for (const channel of local) expect(classifyRemoteInvokeChannel(channel, {})).toBe('LOCAL_ONLY');
  for (const channel of totp) expect(classifyRemoteInvokeChannel(channel, {})).toBe('TOTP_REQUIRED');
  expect(classifyRemoteInvokeChannel('plugins:list', {})).toBe('ALLOW');
  expect(isRemoteEventAllowed('remote-host:changed')).toBe(true);
  expect(isRemoteEventAllowed('android-emulator:scrcpy-frame')).toBe(false);
});

describe('guarded host and plugin invokes', () => {
  it.each([
    ['remote-host:install-cloudflared', {}, { binaryPath: 'untrusted' }],
    ['remote-host:auto-setup-quick-gist', { installCloudflared: false }, { installCloudflared: 'yes' }],
    ['remote-host:status', {}, { raw: true }],
    ['remote-host:config-update', { tunnelMode: 'quick' }, { tunnelMode: 'invalid' }],
    ['remote-host:pair-begin', {}, { pairCode: '123456' }],
    ['remote-host:devices-list', {}, { includeSecrets: true }],
    ['remote-host:device-revoke', { deviceId: 'd1' }, { deviceId: '' }],
    ['remote-host:device-trust-set', { deviceId: 'd1', trustTier: 'trusted' }, { deviceId: 'd1', trustTier: 'admin' }],
    ['android-builder:status', {}, { extra: true }],
    ['android-builder:install-toolchain', {}, { extra: true }],
    ['android-builder:remove-toolchain', {}, { extra: true }],
    ['android-builder:build-apk', {}, { extra: true }],
    ['plugins:list', { scope: 'project', projectId: 'registered' }, { scope: 'project' }],
    ['plugins:scan-pc', {}, { homeDir: 'untrusted' }],
    ['plugins:import-pc', { scope: 'global', candidateIds: ['c1'] }, { scope: 'global', sourcePath: 'untrusted' }],
    ['plugins:install', { scope: 'global', source: 'owner/repo' }, { scope: 'global', source: '' }],
    ['plugins:toggle', { scope: 'global', pluginId: 'p1', enabled: true }, { scope: 'global', pluginId: 'p1', enabled: 'true' }],
    ['plugins:move-scope', { fromScope: 'global', toScope: 'project', pluginId: 'p1', projectId: 'registered' }, { fromScope: 'global', toScope: 'global', pluginId: 'p1', projectId: 'registered' }],
    ['plugins:remove', { scope: 'global', pluginId: 'p1' }, { scope: 'project', pluginId: 'p1', projectPath: 'untrusted' }],
  ])('%s validates before dispatch', async (channel, valid, invalid) => {
    const handles = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const handler = vi.fn(async (_request: unknown) => ({ ok: true }));
    registerIpcHandlers({ handle: (name, listener) => { handles.set(name, listener); }, on: vi.fn() }, {
      isTrusted: () => true,
      handlers: { invoke: { [channel]: handler } as unknown as InvokeHandlers, send: {} as SendHandlers },
    });
    const invoke = handles.get(channel)!;
    await expect(invoke({}, invalid)).rejects.toThrow();
    await expect(invoke({}, valid)).resolves.toEqual({ ok: true });
    expect(handler).toHaveBeenCalledExactlyOnceWith(valid);
  });
});

it('wires the real app handlers with the host off by default and registered project boundaries', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aistro-phase4c-services-'));
  const services = await createAppServices({
    userDataDir: root, resourcesPath: root, push: vi.fn<PushFn>(), updater: { disabled: true },
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  try {
    const { invoke } = services.handlers;
    await expect(invoke['remote-host:status']({})).resolves.toMatchObject({ enabled: false, running: false });
    await expect(invoke['remote-host:pair-begin']({})).resolves.toEqual({ ok: false, error: 'remote-host-not-running' });
    await expect(invoke['plugins:list']({ scope: 'global' })).resolves.toEqual({ plugins: [] });
    await expect(invoke['plugins:list']({ scope: 'project', projectId: 'missing' })).rejects.toThrow();
    await expect(invoke['plugins:import-pc']({ scope: 'project', projectId: 'missing', candidateIds: ['fake'] }))
      .resolves.toMatchObject({ ok: false, imported: [], skipped: 1 });
  } finally {
    await services.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
