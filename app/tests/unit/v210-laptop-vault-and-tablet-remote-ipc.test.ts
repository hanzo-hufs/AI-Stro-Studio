import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAppServices } from '../../src/main/ipc/app-services';
import { createScrcpyMirrorSession } from '../../src/main/android-emulator/scrcpy';
import { signRemoteRequest } from '../../src/main/remote-host/crypto-auth';
import { createRemoteClientSessionStore } from '../../src/main/remote-host/client-session-store';

it('stores only safeStorage bytes, restores a session, rejects unavailable encryption and clears the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aistro-vault-'));
  const filePath = join(dir, 'session.bin');
  const session = {
    hostId: 'host', hostName: 'Home PC', deviceId: 'laptop',
    deviceSecret: 'device-secret', accessToken: 'access-token', refreshToken: 'refresh-token', savedAt: 1,
  };
  const ciphertext = Buffer.from([0x81, 0x20, 0xf0]);
  const safeStorage = {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn(() => ciphertext),
    decryptString: vi.fn((bytes: Buffer) => {
      if (!bytes.equals(ciphertext)) throw new Error('corrupt');
      return JSON.stringify(session);
    }),
  };
  try {
    const store = createRemoteClientSessionStore({ filePath, safeStorage });
    expect(store.save(session)).toEqual({ ok: true });
    expect(safeStorage.encryptString).toHaveBeenCalledWith(JSON.stringify(session));
    expect(readFileSync(filePath)).toEqual(ciphertext);
    expect(store.load()).toEqual(session);
    safeStorage.isEncryptionAvailable.mockReturnValue(false);
    expect(store.save(session)).toEqual({ ok: false, reason: 'OS 암호화 저장소를 사용할 수 없습니다.' });
    expect(safeStorage.encryptString).toHaveBeenCalledTimes(1);
    expect(store.load()).toBeNull();
    safeStorage.isEncryptionAvailable.mockReturnValue(true);
    writeFileSync(filePath, 'corrupt');
    expect(store.load()).toBeNull();
    expect(store.clear()).toEqual({ ok: true });
    expect(existsSync(filePath)).toBe(false);
    expect(store.clear()).toEqual({ ok: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const devices = [
  { deviceId: 'standard', trustTier: 'standard', deviceSecret: 'a'.repeat(64), refresh: 'd'.repeat(64) },
  { deviceId: 'trusted', trustTier: 'trusted', deviceSecret: 'b'.repeat(64), refresh: 'e'.repeat(64) },
  { deviceId: 'readonly', trustTier: 'readonly', deviceSecret: 'c'.repeat(64), refresh: 'f'.repeat(64) },
] as const;

let port: number | null;

vi.mock('../../src/main/remote-host/index', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/main/remote-host/index')>();
  return {
    ...actual,
    createRemoteHostService: (deps: Parameters<typeof actual.createRemoteHostService>[0]) => {
      const service = actual.createRemoteHostService({ ...deps, bindHost: '127.0.0.1' });
      return {
        ...service,
        start: async () => {
          const status = await service.start();
          port = status.port;
          return status;
        },
      };
    },
    createRemoteHostSecretPersistence: (dir: string) => {
      const persistence = actual.createRemoteHostSecretPersistence(dir, {
        isAvailable: () => false, encrypt: () => { throw new Error(); }, decrypt: () => { throw new Error(); },
      });
      return {
        load: () => ({
          ...persistence.load(), enabled: true, tunnelMode: 'lan',
          devices: devices.map(({ refresh, ...device }) => ({
            ...device, deviceName: device.deviceId, platform: 'android', pairedAt: 1,
            refreshTokenHash: createHash('sha256').update(refresh).digest('hex'),
            refreshExpiresAt: Date.now() + 60_000, revokedRefreshHashes: [],
          })),
        }),
        save: vi.fn(),
      };
    },
  };
});

vi.mock('../../src/main/android-emulator/avd', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/android-emulator/avd')>(),
  probeAndroidEmulatorEnv: vi.fn(async () => ({
    sdkPath: 'sdk', adbPath: 'adb', emulatorPath: 'emulator', avdManagerPath: 'avdmanager',
    emulatorInstalled: true, avds: [], usbDebuggingGuide: [],
    devices: [{ serial: 'emulator-5554', kind: 'emulator', state: 'device' }],
  })),
}));

vi.mock('../../src/main/android-emulator/scrcpy', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/android-emulator/scrcpy')>(),
  probeScrcpyServer: () => ({ installed: true, serverPath: 'scrcpy.jar' }),
  createScrcpyMirrorSession: vi.fn(),
}));

it('enforces authenticated lease ownership, streams to local IPC, and stops remote control on E-STOP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aistro-mirror-'));
  const push = vi.fn();
  const stop = vi.fn(async () => {});
  const sendControl = vi.fn();
  vi.mocked(createScrcpyMirrorSession).mockImplementation(({ onFrame }) => ({
    start: async () => {
      onFrame({ kind: 'config', width: 640, height: 480, ptsUs: 0, dataBase64: 'YQ==' });
      onFrame({ kind: 'keyframe', width: 640, height: 480, ptsUs: 0, dataBase64: 'Yg==' });
      return { port: 1234, scid: '00000001' };
    },
    stop, sendControl, isRunning: () => true,
  }));
  const services = await createAppServices({
    userDataDir: root, resourcesPath: root, push, updater: { disabled: true },
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  try {
    const { invoke } = services.handlers;
    expect(await invoke['remote-host:status']({})).toMatchObject({ running: true });
    expect(port).toBeTypeOf('number');

    async function post(device: typeof devices[number], path: string, body: unknown, token?: string) {
      const rawBody = JSON.stringify(body);
      const timestampSec = Math.floor(Date.now() / 1000);
      const nonce = randomUUID();
      const signature = signRemoteRequest(device.deviceSecret, {
        method: 'POST', pathWithQuery: path, timestampSec, nonce, rawBody,
      });
      return fetch('http://127.0.0.1:' + port + path, {
        method: 'POST', body: rawBody,
        headers: {
          'Content-Type': 'application/json', 'X-AIStro-Device-Id': device.deviceId,
          'X-AIStro-Timestamp': String(timestampSec), 'X-AIStro-Nonce': nonce, 'X-AIStro-Signature': signature,
          ...(token && { Authorization: 'Bearer ' + token }),
        },
      });
    }

    async function client(device: typeof devices[number]) {
      const refreshed = await post(device, '/api/v1/auth/refresh', { refreshToken: device.refresh });
      expect(refreshed.status).toBe(200);
      const { accessToken } = await refreshed.json();
      return {
        invoke: (channel: string, request: unknown) => post(device, '/api/v1/ipc/invoke/' + channel, { request }, accessToken),
        estop: () => post(device, '/api/v1/ipc/send/chain:estop', { payload: { active: true } }, accessToken),
      };
    }
    const [standard, trusted, readonly] = await Promise.all([client(devices[0]), client(devices[1]), client(devices[2])]);
    const lease = 'remote-host:commander-lease';
    const mirror = 'remote-host:emulator-mirror';
    const input = { action: 'input', input: { type: 'rotate' } };
    expect((await readonly.invoke(lease, { action: 'acquire' })).status).toBe(403);
    expect((await readonly.invoke(mirror, input)).status).toBe(403);
    expect((await standard.invoke(lease, { action: 'host-reclaim' })).status).toBe(403);
    for (const action of ['load', 'save', 'clear']) {
      expect((await trusted.invoke('remote-client:session-' + action, {})).status).toBe(403);
    }
    expect(await (await standard.invoke(lease, { action: 'acquire' })).json())
      .toMatchObject({ data: { ok: true, mode: 'exclusive', holderDeviceId: 'standard', holderLabel: 'standard' } });
    expect((await trusted.invoke(lease, { action: 'release' })).status).toBe(423);
    expect((await trusted.invoke(mirror, { action: 'start' })).status).toBe(423);
    expect(await (await standard.invoke(lease, { action: 'release' })).json())
      .toMatchObject({ data: { ok: true, mode: 'shared' } });
    expect(await (await trusted.invoke(lease, { action: 'acquire' })).json())
      .toMatchObject({ data: { ok: true, holderDeviceId: 'trusted' } });
    expect(await invoke[lease]({ action: 'host-reclaim' })).toMatchObject({ ok: true, mode: 'shared' });
    expect(await (await readonly.invoke(mirror, { action: 'status' })).json())
      .toMatchObject({ data: { running: false, mode: 'idle' } });
    expect(await (await trusted.invoke(mirror, { action: 'start' })).json())
      .toMatchObject({ data: { running: true, mode: 'scrcpy', serial: 'emulator-5554' } });
    expect(push).toHaveBeenCalledWith('remote-host:emulator-frame', expect.objectContaining({
      serial: 'emulator-5554', format: 'h264', isConfig: true, dataBase64: 'YQ==',
    }));
    expect(push).toHaveBeenCalledWith('remote-host:emulator-frame', expect.objectContaining({
      format: 'h264', isKeyFrame: true, dataBase64: 'Yg==',
    }));
    expect(await (await trusted.invoke(mirror, input)).json()).toMatchObject({ data: { ok: true } });
    expect(sendControl).toHaveBeenCalledWith({ type: 'rotate' });
    expect(await (await trusted.invoke(mirror, { action: 'stop' })).json())
      .toMatchObject({ data: { ok: true, running: false } });
    expect(stop).toHaveBeenCalledTimes(1);
    expect((await trusted.invoke(lease, { action: 'acquire' })).status).toBe(200);
    expect((await trusted.invoke(mirror, { action: 'start' })).status).toBe(200);
    expect((await readonly.estop()).status).toBe(204);
    expect(stop).toHaveBeenCalledTimes(2);
    expect((await trusted.invoke(mirror, { action: 'start' })).status).toBe(403);
    expect((await trusted.invoke(mirror, input)).status).toBe(403);
    expect(await (await readonly.invoke(mirror, { action: 'status' })).json())
      .toMatchObject({ data: { running: false, mode: 'idle', serial: null } });

    services.handlers.send['chain:estop']({ active: false });
    expect(await (await trusted.invoke(mirror, { action: 'start' })).json())
      .toMatchObject({ data: { running: true } });
    await services.dispose();
    expect(stop).toHaveBeenCalledTimes(3);
  } finally {
    await services.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
