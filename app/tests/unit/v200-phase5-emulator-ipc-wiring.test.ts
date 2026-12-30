import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { installApkToDevice, launchAndroidApp } from '../../src/main/android-emulator/adb';
import { probeAndroidEmulatorEnv } from '../../src/main/android-emulator/avd';
import { createAppServices } from '../../src/main/ipc/app-services';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { classifyRemoteInvokeChannel } from '../../src/main/remote-host/rpc-policy';

const status = {
  sdkPath: 'sdk', adbPath: 'adb', emulatorPath: 'emulator', avdManagerPath: 'avdmanager',
  emulatorInstalled: true, avds: [], devices: [], usbDebuggingGuide: ['USB 디버깅을 활성화하세요.'],
};

vi.mock('../../src/main/android-emulator/avd', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/android-emulator/avd')>(),
  probeAndroidEmulatorEnv: vi.fn(async () => status),
  installAndroidEmulator: vi.fn(),
  startAndroidAvd: vi.fn(),
  stopAndroidEmulator: vi.fn(),
}));
vi.mock('../../src/main/android-emulator/adb', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/android-emulator/adb')>(),
  installApkToDevice: vi.fn(),
  launchAndroidApp: vi.fn(),
}));

it.each([
  ['android-emulator:status', {}, { sdkPath: 'sdk' }],
  ['android-emulator:install', { avdName: 'test_avd' }, { avdName: 'invalid name' }],
  ['android-emulator:start', {}, { avdName: 'a'.repeat(49) }],
  ['android-emulator:stop', { serial: 'emulator-5554' }, { serial: 'usb-device' }],
  ['android-emulator:install-apk', { serial: 'device-1', apkPath: 'app.apk', launchPackage: 'com.example' },
    { serial: 'device-1', apkPath: '../app.apk' }],
] as const)('%s는 로컬 요청만 받아 입력을 엄격히 검사한다', (channel, valid, invalid) => {
  expect(classifyRemoteInvokeChannel(channel, valid)).toBe('LOCAL_ONLY');
  const schema = INVOKE_SCHEMAS[channel];
  expect(schema.safeParse(valid).success).toBe(true);
  expect(schema.safeParse(invalid).success).toBe(false);
  expect(schema.safeParse({ ...valid, extra: true }).success).toBe(false);
});

it('상태를 반환하고 APK 설치와 실행을 연결하며 비상 정지 중 기기 명령을 차단한다', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aistro-emulator-ipc-'));
  const services = await createAppServices({
    userDataDir: root, resourcesPath: root, push: vi.fn(), updater: { disabled: true },
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  try {
    const { invoke, send } = services.handlers;
    expect(await invoke['android-emulator:status']({})).toEqual({ status });
    expect(probeAndroidEmulatorEnv).toHaveBeenCalledWith({ userDataDir: root });

    const apk = { serial: 'device-1', apkPath: 'app.apk', launchPackage: 'com.example' };
    vi.mocked(installApkToDevice).mockResolvedValueOnce({
      ok: true, output: 'Success', serial: apk.serial, kind: 'usb-device',
    });
    vi.mocked(launchAndroidApp).mockResolvedValueOnce({ ok: true, output: '' });
    expect(await invoke['android-emulator:install-apk'](apk)).toEqual({ ok: true, output: 'Success', launched: true });
    expect(installApkToDevice).toHaveBeenCalledWith({ adbPath: 'adb', serial: apk.serial, apkPath: apk.apkPath });
    expect(launchAndroidApp).toHaveBeenCalledWith({ adbPath: 'adb', serial: apk.serial, packageName: apk.launchPackage });

    await send['chain:estop']({ active: true });
    const denied = { ok: false, error: expect.stringContaining('비상 정지') };
    expect(await invoke['android-emulator:install']({})).toMatchObject(denied);
    expect(await invoke['android-emulator:start']({})).toEqual(denied);
    expect(await invoke['android-emulator:stop']({ serial: 'emulator-5554' })).toEqual(denied);
    expect(await invoke['android-emulator:install-apk'](apk)).toEqual(denied);
    expect(installApkToDevice).toHaveBeenCalledTimes(1);
  } finally {
    await services.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
