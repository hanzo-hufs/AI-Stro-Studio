import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
// @ts-expect-error The standalone Node CLI has no TypeScript declaration.
import { applyAndroidNativePatches } from '../../scripts/apply-android-native-patches.mjs';
import { downloadAndInstallClientApk } from '../../src/renderer/remote/apk-updater';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['mobile', 'studio.aistro.mobile', 'androidx.core.content.FileProvider', 'androidx.core.content.FileProvider'],
  ['tablet', 'com.aistro.tablet', '.AistroApkFileProvider', '.AistroApkFileProvider'],
])('%s provider를 복구하고 최종 결과를 기다리는 설치 코드를 재생성한다', (target, packageName, defaultClass, updaterClass) => {
  const appRoot = mkdtempSync(join(tmpdir(), 'aistro-apk-patch-'));
  try {
    const main = join(appRoot, target, 'android', 'app', 'src', 'main');
    const java = join(main, 'java', ...packageName.split('.'));
    const manifest = join(main, 'AndroidManifest.xml');
    const pluginPath = join(java, 'ApkUpdaterPlugin.java');
    mkdirSync(java, { recursive: true });
    writeFileSync(join(java, 'MainActivity.java'), `package ${packageName};
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {}
`);
    writeFileSync(manifest, `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <activity android:name=".MainActivity" android:exported="true"></activity>
        <provider android:name="${defaultClass}" android:authorities="\${applicationId}.fileprovider"></provider>
        <provider android:authorities='\${applicationId}.aistro.fileprovider' android:name='${updaterClass}'></provider>
    </application>
</manifest>
`);
    const patch = () => applyAndroidNativePatches({ appRoot, targets: [target] });
    patch();
    const patched = readFileSync(manifest, 'utf8');
    expect(patched.match(/<provider\b[^>]*>/g)).toEqual([
      '<provider android:name="androidx.core.content.FileProvider" android:authorities="${applicationId}.fileprovider">',
      '<provider android:authorities=\'${applicationId}.aistro.fileprovider\' android:name=".AistroApkFileProvider">',
    ]);
    const generatedPlugin = readFileSync(pluginPath);
    patch();
    expect(readFileSync(manifest, 'utf8')).toBe(patched);
    expect(readFileSync(pluginPath)).toEqual(generatedPlugin);

    const plugin = generatedPlugin.toString('utf8');
    for (const fragment of [
      'PackageInstaller.Session', 'SessionParams.MODE_FULL_INSTALL', 'setAppPackageName',
      'openWrite("base.apk"', 'session.fsync(out)', 'STATUS_PENDING_USER_ACTION',
      'RECEIVER_NOT_EXPORTED', 'runOnUiThread', 'getActivity()', 'session.abandon()',
      'updatesDir.listFiles', 'handler.removeCallbacks', 'unregisterReceiver', 'emitProgress(0',
      'emitProgress(loaded, loaded, 100)', 'activity.startActivity(intent)',
    ]) expect(plugin).toContain(fragment);
    expect(plugin).not.toMatch(/context\.startActivity|Intent\.ACTION_VIEW/);

    const pending = plugin.split('if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {')[1]
      ?.split('if (status == PackageInstaller.STATUS_SUCCESS)')[0] ?? '';
    expect(pending).toMatch(/if \(error != null\) \{\s*finish\(error\);\s*return;/);
    expect(pending.match(/\bfinish\(/g)).toHaveLength(2);
    expect(pending).not.toMatch(/this::finish|finish\(null\)|finishSuccess\(|cleanup\(|sender\.cancel\(|unregisterReceiver\(/);
    expect(pending).toContain('handler.removeCallbacks(timeout)');
    expect(pending).toContain('handler.postDelayed(timeout, USER_CONFIRM_TIMEOUT_MS)');
    expect(pending).toContain('event.put("stage", "confirming")');
    expect(pending).toContain('notifyListeners("installStatus", event)');
    expect(plugin).toContain('USER_CONFIRM_TIMEOUT_MS = 120000');
    expect(plugin).toMatch(/STATUS_SUCCESS\) \{\s*finishSuccess\("installed", "설치가 완료되었습니다\."\)/);
    expect(plugin).toMatch(/STATUS_FAILURE_ABORTED\) \{[\s\S]*?EXTRA_STATUS_MESSAGE[\s\S]*?finishSuccess\("cancelled"/);
    expect(plugin).toContain('STATUS_FAILURE_CONFLICT');
    expect(plugin).toContain('STATUS_FAILURE_INCOMPATIBLE');
    expect(plugin).toContain('details.contains("UPDATE_INCOMPATIBLE")');
    expect(plugin).toContain('details.contains("SIGNATURES")');
    expect(plugin).toContain('앱 서명이 기존 설치본과 달라 덮어쓸 수 없습니다');
    expect(plugin).toContain('STATUS_FAILURE_STORAGE');
    expect(plugin).toContain('기기 저장 공간이 부족해 설치할 수 없습니다');
    expect(plugin).toContain('설치 확인 응답 시간이 초과되었습니다.');
    expect(plugin).toMatch(/private boolean cleanup\([\s\S]*?sender\.cancel\(\)/);
  } finally {
    rmSync(appRoot, { recursive: true, force: true });
  }
});

const ticket = {
  url: 'http://localhost/update.apk', target: 'mobile' as const, version: '2.4.2',
  buildTimeMs: 0, sizeBytes: 10, sha256: 'a'.repeat(64), filename: 'update.apk',
};

it('진행률 전달 후 네이티브 오류 메시지를 보존하고 리스너를 해제한다', async () => {
  const error = { message: 'APK 설치 준비에 실패했습니다.' };
  const remove = vi.fn();
  const onProgress = vi.fn();
  vi.stubGlobal('window', { Capacitor: { Plugins: { ApkUpdater: {
    addListener: (_event: string, listener: (progress: unknown) => void) => {
      listener({ loaded: 10, total: 10, percent: 100 });
      return { remove };
    },
    downloadAndInstall: async () => { throw error; },
  } } } });
  await expect(downloadAndInstallClientApk(ticket, onProgress)).rejects.toEqual(error);
  expect(onProgress).toHaveBeenCalledWith({ loaded: 10, total: 10, percent: 100 });
  expect(remove).toHaveBeenCalledOnce();
});

it('설치 확인 창 준비 단계와 네이티브 메시지를 카드에 표시한다', () => {
  const source = readFileSync(new URL('../../src/renderer/components/remote/ClientApkUpdateCard.tsx', import.meta.url), 'utf8');
  expect(source).toContain('다운로드 완료 · 설치 확인 창을 여는 중…');
  expect(source).toContain('progress.percent === 100');
  expect(source).toContain('text: outcome.message');
  expect(source).toContain("'message' in error");
});

it('설치 창 실행이 확인되지 않은 네이티브 응답을 오류로 처리한다', async () => {
  vi.stubGlobal('window', { Capacitor: { Plugins: { ApkUpdater: {
    downloadAndInstall: async () => ({ message: '설치 확인 창을 열지 못했습니다.' }),
  } } } });
  await expect(downloadAndInstallClientApk(ticket)).rejects.toThrow('설치 확인 창을 열지 못했습니다.');
});
