import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The standalone Node CLI has no TypeScript declaration.
import { applyAndroidNativePatches } from '../../scripts/apply-android-native-patches.mjs';
import { createNativeSecureCredentialStore } from '../../src/renderer/remote/secure-credential-store';

afterEach(() => vi.unstubAllGlobals());

describe('Android 네이티브 패치', () => {
  it.each(['mobile', 'tablet'])('%s 동기화 직후 네이티브 패치를 실행한다', (target) => {
    const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
    expect(manifest.version).toBe('2.6.1');
    expect(manifest.scripts['cap:sync']).toBe('cap sync android && node ../scripts/apply-android-native-patches.mjs');
  });

  it('두 앱에 멱등 적용하고 생성되지 않은 Android 프로젝트는 건너뛴다', () => {
    const appRoot = mkdtempSync(join(tmpdir(), 'aistro-vault-'));
    try {
      expect(applyAndroidNativePatches({ appRoot })).toEqual([
        { target: 'mobile', skipped: true }, { target: 'tablet', skipped: true },
      ]);
      const fixtures = [
        ['mobile', 'studio.aistro.mobile', 'public class MainActivity extends BridgeActivity {}'],
        ['tablet', 'com.aistro.tablet', `public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle state) {
        registerPlugin(OtherPlugin.class);
        super.onCreate(state);
    }
}`],
      ] as const;
      const paths = fixtures.map(([target, packageName, activity]) => {
        const main = join(appRoot, target, 'android', 'app', 'src', 'main');
        const java = join(main, 'java', ...packageName.split('.'));
        mkdirSync(java, { recursive: true });
        const manifest = join(main, 'AndroidManifest.xml');
        const activityPath = join(java, 'MainActivity.java');
        writeFileSync(activityPath, `package ${packageName};\nimport com.getcapacitor.BridgeActivity;\n${activity}\n`);
        const camera = target === 'tablet' ? '<uses-permission android:name="android.permission.CAMERA" />' : '';
        writeFileSync(manifest, `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:allowBackup='true' android:usesCleartextTraffic="false">
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>
    ${camera}
</manifest>\n`);
        return [join(java, 'SecureVaultPlugin.java'), activityPath, manifest] as const;
      });
      expect(applyAndroidNativePatches({ appRoot })).toEqual([
        { target: 'mobile', skipped: false }, { target: 'tablet', skipped: false },
      ]);
      const readPatched = () => paths.map(([vault, activity, manifest]) => ({
        vault: readFileSync(vault, 'utf8'),
        activity: readFileSync(activity, 'utf8'),
        manifest: readFileSync(manifest, 'utf8'),
      }));
      const first = readPatched();
      applyAndroidNativePatches({ appRoot });
      expect(readPatched()).toEqual(first);
      for (const { vault, activity, manifest } of first) {
        expect(vault).toContain('AndroidKeyStore');
        expect(vault).toContain('AES/GCM/NoPadding');
        expect(vault).not.toMatch(/\bLog\.|android\.util\.Log/);
        expect(activity).toMatch(/registerPlugin\(SecureVaultPlugin\.class\);\s+super\.onCreate\(/);
        expect(activity.match(/SecureVaultPlugin\.class/g)).toHaveLength(1);
        expect(manifest).toContain('android:usesCleartextTraffic="true"');
        expect(manifest).toContain('android:allowBackup="false"');
        expect(manifest.match(/android\.permission\.CAMERA/g)).toHaveLength(1);
      }
      expect(first[1]?.activity).toContain('registerPlugin(OtherPlugin.class);');
    } finally {
      rmSync(appRoot, { recursive: true, force: true });
    }
  });
});

const credentials = {
  hostId: 'host', deviceId: 'device', deviceSecret: 'secret', accessToken: 'access', refreshToken: 'refresh',
  baseUrl: 'http://127.0.0.1:8631', gistEncKey: Uint8Array.from({ length: 32 }, (_, index) => index),
};

describe('네이티브 자격 증명 브리지', () => {
  it('Capacitor 플러그인으로 저장, 복원, 삭제하고 손상된 결과를 거른다', async () => {
    let value: string | null = null;
    const plugin = {
      save: vi.fn(async (options: { value: string }) => { value = options.value; }),
      load: vi.fn(async () => ({ value })),
      clear: vi.fn(async () => { value = null; }),
    };
    vi.stubGlobal('Capacitor', { Plugins: { SecureVault: plugin } });
    const store = createNativeSecureCredentialStore();
    expect(store.isAvailable()).toBe(true);
    await expect(store.save(credentials)).resolves.toBe(true);
    expect(plugin.save).toHaveBeenCalledWith({ key: 'remote_session_v1', value: expect.any(String) });
    await expect(store.load()).resolves.toEqual(credentials);
    expect(plugin.load).toHaveBeenCalledWith({ key: 'remote_session_v1' });
    await store.clear();
    expect(plugin.clear).toHaveBeenCalledWith({ key: 'remote_session_v1' });
    await expect(store.load()).resolves.toBeNull();
    for (const invalid of ['{', '{"hostId":"host"}', JSON.stringify({ ...credentials, gistEncKey: [256] })]) {
      value = invalid;
      await expect(store.load()).resolves.toBeNull();
    }
    plugin.load.mockRejectedValueOnce(new Error('잠금'));
    await expect(store.load()).resolves.toBeNull();
  });

  it('웹에서는 localStorage에 접근하지 않는다', async () => {
    const localStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('Capacitor', undefined);
    vi.stubGlobal('localStorage', localStorage);
    const store = createNativeSecureCredentialStore();
    expect(store.isAvailable()).toBe(false);
    await expect(store.save(credentials)).resolves.toBe(false);
    await expect(store.load()).resolves.toBeNull();
    await store.clear();
    for (const method of Object.values(localStorage)) expect(method).not.toHaveBeenCalled();
  });
});

it('데스크톱 부팅과 페어링, 로컬 전환에 세션 IPC를 연결한다', () => {
  const app = readFileSync('src/renderer/App.tsx', 'utf8');
  const restore = app.slice(app.indexOf('startupSession.current ??='), app.indexOf('let remoteBridge'));
  const logout = app.slice(app.indexOf('const switchToLocal'), app.indexOf('const submitRemotePairing'));
  const pairing = app.slice(app.indexOf('const submitRemotePairing'), app.indexOf('const remoteTabs'));
  expect(restore).toContain("ipc.invoke('remote-client:session-load', {})");
  expect(restore).toContain('revision !== pairingRevision.current');
  expect(restore).toContain("saveBootstrapMode('remote'");
  expect(restore).toContain('createDesktopRemoteSession(');
  expect(restore).toContain('setPairedRemoteAuth(restored.auth)');
  expect(restore).toContain('onCredentialsUpdated:');
  expect(restore).toContain('saveRemoteSession({ ...session, accessToken, refreshToken, savedAt: Date.now() })');
  expect(pairing).toContain('onCredentialsUpdated:');
  expect(pairing).toContain('saveRemoteSession({ ...storedSession, accessToken, refreshToken, savedAt: Date.now() })');
  expect(app).toContain("ipc.invoke('remote-client:session-save', { session: storedSession })");
  expect(logout).toContain("ipc.invoke('remote-client:session-clear', {})");
  expect(app).not.toMatch(/\bstyle\s*=/);
});

describe('Android build.gradle 버전 동기화 (TASK-565 REQ-3)', () => {
  it.each(['mobile', 'tablet'] as const)(
    '%s build.gradle의 versionCode/versionName을 package.json 버전에 맞춰 멱등 갱신한다',
    (target) => {
      const packageName = target === 'mobile' ? 'studio.aistro.mobile' : 'com.aistro.tablet';
      const appRoot = mkdtempSync(join(tmpdir(), 'aistro-gradle-'));
      try {
        const androidRoot = join(appRoot, target, 'android');
        const main = join(androidRoot, 'app', 'src', 'main');
        const java = join(main, 'java', ...packageName.split('.'));
        mkdirSync(java, { recursive: true });
        mkdirSync(join(androidRoot, 'app'), { recursive: true });
        writeFileSync(join(appRoot, target, 'package.json'), JSON.stringify({ version: '2.2.1' }));
        writeFileSync(join(java, 'MainActivity.java'), `package ${packageName};\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n`);
        writeFileSync(join(main, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:allowBackup="true">
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>
</manifest>\n`);
        writeFileSync(join(androidRoot, 'app', 'build.gradle'), `android {\n    defaultConfig {\n        versionCode 1\n        versionName "1.0"\n    }\n}\n`);
        applyAndroidNativePatches({ appRoot, targets: [target] });
        const gradle = readFileSync(join(androidRoot, 'app', 'build.gradle'), 'utf8');
        expect(gradle).toContain('versionCode 20201');
        expect(gradle).toContain('versionName "2.2.1"');
        applyAndroidNativePatches({ appRoot, targets: [target] });
        expect(readFileSync(join(androidRoot, 'app', 'build.gradle'), 'utf8')).toBe(gradle);
      } finally {
        rmSync(appRoot, { recursive: true, force: true });
      }
    },
  );

  it('SemVer 형식이 아니면 build.gradle을 수정하지 않는다', () => {
    const packageName = 'studio.aistro.mobile';
    const appRoot = mkdtempSync(join(tmpdir(), 'aistro-gradle-'));
    try {
      const androidRoot = join(appRoot, 'mobile', 'android');
      const main = join(androidRoot, 'app', 'src', 'main');
      const java = join(main, 'java', ...packageName.split('.'));
      mkdirSync(java, { recursive: true });
      mkdirSync(join(androidRoot, 'app'), { recursive: true });
      writeFileSync(join(appRoot, 'mobile', 'package.json'), JSON.stringify({ version: 'invalid' }));
      writeFileSync(join(java, 'MainActivity.java'), `package ${packageName};\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n`);
      writeFileSync(join(main, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:allowBackup="true">
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>
</manifest>\n`);
      const original = `android {\n    defaultConfig {\n        versionCode 1\n        versionName "1.0"\n    }\n}\n`;
      writeFileSync(join(androidRoot, 'app', 'build.gradle'), original);
      applyAndroidNativePatches({ appRoot, targets: ['mobile'] });
      expect(readFileSync(join(androidRoot, 'app', 'build.gradle'), 'utf8')).toBe(original);
    } finally {
      rmSync(appRoot, { recursive: true, force: true });
    }
  });
});
