// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isClientApkTarget,
  resolveLatestClientApk,
} from '../../src/main/remote-host/client-apk-update';
import {
  REMOTE_REQUEST_HEADERS,
  signRemoteRequest,
} from '../../src/main/remote-host/crypto-auth';
import { createRemoteHostServer } from '../../src/main/remote-host/server';
import { downloadAndInstallClientApk } from '../../src/renderer/remote/apk-updater';

const DEVICE_ID = 'readonly-mobile-01';
const DEVICE_SECRET = 'ab'.repeat(32);
const ACCESS_TOKEN = 'valid-jwt-access-token';

describe('Android client APK install results', () => {
  const ticket = {
    url: 'http://localhost/update.apk', target: 'mobile' as const, version: '2.2.1',
    buildTimeMs: 0, sizeBytes: 10, sha256: 'a'.repeat(64), filename: 'update.apk',
  };
  const signatureError = {
    message: '앱 서명이 기존 설치본과 달라 덮어쓸 수 없습니다(빌드 PC 변경 등). 기존 AI-Stro 앱을 삭제한 뒤 새 버전을 설치해 주세요.',
  };

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['mobile', 'studio/aistro/mobile'],
    ['tablet', 'com/aistro/tablet'],
  ])('%s waits for the final status after launching the confirmation activity', (target, packagePath) => {
    const source = fs.readFileSync(path.resolve(
      __dirname, '../../', target, 'android/app/src/main/java', packagePath, 'ApkUpdaterPlugin.java',
    ), 'utf8');
    const pending = source.split('if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {')[1]
      ?.split('if (status == PackageInstaller.STATUS_SUCCESS)')[0] ?? '';
    expect(pending).toContain('openFromActivity(confirmIntent, "Android 설치 확인 창", error -> {');
    expect(pending).toMatch(/if \(error != null\) \{\s*finish\(error\);\s*return;/);
    expect(pending.match(/\bfinish\(/g)).toHaveLength(2);
    expect(pending).not.toMatch(/finishSuccess|sender\.cancel|unregisterReceiver/);
    expect(pending).toContain('handler.removeCallbacks(timeout)');
    expect(pending).toContain('handler.postDelayed(timeout, USER_CONFIRM_TIMEOUT_MS)');
    expect(pending).toContain('notifyListeners("installStatus",');
    expect(source).toContain('USER_CONFIRM_TIMEOUT_MS = 120000');
    expect(source).toMatch(/STATUS_SUCCESS\) \{\s*finishSuccess\("installed"/);
    expect(source).toMatch(/STATUS_FAILURE_ABORTED\) \{[\s\S]*?EXTRA_STATUS_MESSAGE[\s\S]*?finishSuccess\("cancelled"/);
    expect(source).toContain('STATUS_FAILURE_CONFLICT');
    expect(source).toContain('STATUS_FAILURE_INCOMPATIBLE');
    expect(source).toContain('INSTALL_FAILED_UPDATE_INCOMPATIBLE');
    expect(source).toContain('SIGNATURES');
    expect(source).toContain(signatureError.message);
    expect(source).toContain('STATUS_FAILURE_STORAGE');
    expect(source).toContain('설치 확인 응답 시간이 초과되었습니다.');
  });

  it.each([
    { status: 'installed', message: '설치가 완료되었습니다.' },
    { status: 'installed' },
    { status: 'cancelled', message: '업데이트 설치가 취소되었습니다.' },
    { status: 'installer-launched' },
    { status: 'permission-required', message: '설치 권한을 허용해 주세요.' },
  ])('returns the native outcome $status and removes the status listener', async (outcome) => {
    const remove = vi.fn();
    const onStage = vi.fn();
    let emitStatus: (event: { stage: string }) => void = () => undefined;
    const addListener = vi.fn(async (_event: string, listener: (event: { stage: string }) => void) => {
      emitStatus = listener;
      return { remove };
    });
    vi.stubGlobal('window', { Capacitor: { Plugins: { ApkUpdater: {
      addListener,
      downloadAndInstall: async () => {
        emitStatus({ stage: 'unrecognized' });
        emitStatus({ stage: 'confirming' });
        expect(remove).not.toHaveBeenCalled();
        return outcome;
      },
    } } } });

    await expect(downloadAndInstallClientApk(ticket, undefined, onStage)).resolves.toEqual(outcome);
    expect(addListener).toHaveBeenCalledWith('installStatus', expect.any(Function));
    expect(onStage).toHaveBeenCalledExactlyOnceWith('confirming');
    expect(remove).toHaveBeenCalledOnce();
  });

  it('preserves the signature error and removes both listeners even when removal fails', async () => {
    const removeProgress = vi.fn().mockRejectedValue(new Error('cleanup failed'));
    const removeStatus = vi.fn();
    vi.stubGlobal('window', { Capacitor: { Plugins: { ApkUpdater: {
      addListener: (event: string) => ({ remove: event === 'downloadProgress' ? removeProgress : removeStatus }),
      downloadAndInstall: vi.fn().mockRejectedValue(signatureError),
    } } } });

    await expect(downloadAndInstallClientApk(ticket, vi.fn(), vi.fn())).rejects.toBe(signatureError);
    expect(removeProgress).toHaveBeenCalledOnce();
    expect(removeStatus).toHaveBeenCalledOnce();
  });

  it('cleans up the status listener if progress registration fails before install', async () => {
    const remove = vi.fn();
    const error = new Error('listener unavailable');
    const downloadAndInstall = vi.fn();
    vi.stubGlobal('window', { Capacitor: { Plugins: { ApkUpdater: {
      addListener: vi.fn().mockResolvedValueOnce({ remove }).mockRejectedValueOnce(error),
      downloadAndInstall,
    } } } });

    await expect(downloadAndInstallClientApk(ticket, vi.fn(), vi.fn())).rejects.toBe(error);
    expect(downloadAndInstall).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('shows confirmation, cancellation and native errors in the update card', () => {
    const source = fs.readFileSync(new URL(
      '../../src/renderer/components/remote/ClientApkUpdateCard.tsx', import.meta.url,
    ), 'utf8');
    expect(source).toMatch(/confirming\s*\?\s*'설치 확인 창이 열렸습니다\. 화면에서 \[업데이트\]를 눌러 주세요…'/);
    expect(source).toMatch(/outcome\.status === 'cancelled'[^\n]*\n\s*setFeedback\(\{ kind: 'warn', text: outcome\.message/);
    expect(source).toMatch(/outcome\.status === 'installed'[^\n]*\n\s*setFeedback\(\{ kind: 'ok'/);
    expect(source).toContain('setFeedback({ kind: \'err\', text: mapApkNativeInstallMessage(message) })');
    expect(source).toMatch(/finally \{\s*if \(stillCurrent\(\)\) \{\s*setDownloading\(false\);\s*setConfirming\(false\);/);
    expect(source).not.toMatch(/\bstyle\s*=|#[\da-f]{3,8}\b/i);
  });
});

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function buildSignedHeaders(
  method: string,
  pathWithQuery: string,
  rawBody: string,
  options?: { readonly bearer?: string | null; readonly deviceId?: string; readonly secret?: string },
): Record<string, string> {
  const timestampSec = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const signature = signRemoteRequest(options?.secret ?? DEVICE_SECRET, {
    method,
    pathWithQuery,
    timestampSec,
    nonce,
    rawBody,
  });
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    [REMOTE_REQUEST_HEADERS.deviceId]: options?.deviceId ?? DEVICE_ID,
    [REMOTE_REQUEST_HEADERS.timestamp]: String(timestampSec),
    [REMOTE_REQUEST_HEADERS.nonce]: nonce,
    [REMOTE_REQUEST_HEADERS.signature]: signature,
  };
  const bearer = options?.bearer === undefined ? ACCESS_TOKEN : options.bearer;
  if (bearer !== null) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return headers;
}

describe('resolveLatestClientApk', () => {
  let appRoot: string;

  beforeEach(async () => {
    appRoot = await mkdtemp(path.join(tmpdir(), 'aistro-apk-resolve-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(appRoot, { recursive: true, force: true });
  });

  it('validates target values strictly', () => {
    expect(isClientApkTarget('mobile')).toBe(true);
    expect(isClientApkTarget('tablet')).toBe(true);
    expect(isClientApkTarget('desktop')).toBe(false);
    expect(isClientApkTarget('')).toBe(false);
    expect(isClientApkTarget(null)).toBe(false);
    expect(isClientApkTarget(undefined)).toBe(false);
  });

  it('picks the APK with the latest mtimeMs and caches SHA-256 by filePath + mtimeMs + size', async () => {
    const releaseDir = path.join(appRoot, 'release');
    const releaseBuildDir = path.join(appRoot, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'release');
    const debugBuildDir = path.join(appRoot, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug');
    await Promise.all([
      mkdir(releaseDir, { recursive: true }),
      mkdir(releaseBuildDir, { recursive: true }),
      mkdir(debugBuildDir, { recursive: true }),
    ]);

    const releaseApk = path.join(releaseDir, 'AI-Stro-Mobile-2.2.1.apk');
    const gradleReleaseApk = path.join(releaseBuildDir, 'app-release.apk');
    const gradleDebugApk = path.join(debugBuildDir, 'app-debug.apk');

    const releaseBytes = Buffer.from('PK\x03\x04release-2.2.1-apk-content');
    const gradleReleaseBytes = Buffer.from('PK\x03\x04gradle-release-apk-content');
    const gradleDebugBytes = Buffer.from('PK\x03\x04gradle-debug-apk-content-newest');

    await writeFile(releaseApk, releaseBytes);
    await writeFile(gradleReleaseApk, gradleReleaseBytes);
    await writeFile(gradleDebugApk, gradleDebugBytes);
    await writeFile(path.join(appRoot, 'mobile', 'package.json'), JSON.stringify({ version: '2.2.9' }));

    // 1) release/AI-Stro-Mobile-2.2.1.apk is newest
    await utimes(gradleReleaseApk, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    await utimes(gradleDebugApk, new Date(1_700_000_010_000), new Date(1_700_000_010_000));
    await utimes(releaseApk, new Date(1_700_000_020_000), new Date(1_700_000_020_000));

    const streamSpy = vi.spyOn(fs, 'createReadStream');

    const first = await resolveLatestClientApk('mobile', { appRoot });
    expect(first).not.toBeNull();
    expect(first).toMatchObject({
      target: 'mobile',
      version: '2.2.1',
      sizeBytes: releaseBytes.byteLength,
      sha256: sha256(releaseBytes),
      filename: 'AI-Stro-Mobile-2.2.1.apk',
      filePath: releaseApk,
    });
    expect(streamSpy).toHaveBeenCalledTimes(1);

    // Repeat query with unchanged file -> hits SHA-256 in-memory cache without re-reading stream
    const cached = await resolveLatestClientApk('mobile', { appRoot });
    expect(cached).toEqual(first);
    expect(streamSpy).toHaveBeenCalledTimes(1);

    // 2) debug APK becomes newest -> version falls back to mobile/package.json (2.2.9)
    await utimes(gradleDebugApk, new Date(1_700_000_050_000), new Date(1_700_000_050_000));
    const newest = await resolveLatestClientApk('mobile', { appRoot });
    expect(newest).toMatchObject({
      target: 'mobile',
      version: '2.2.9',
      sizeBytes: gradleDebugBytes.byteLength,
      sha256: sha256(gradleDebugBytes),
      filename: 'AI-Stro-Mobile-2.2.9.apk',
      filePath: gradleDebugApk,
    });
    expect(streamSpy).toHaveBeenCalledTimes(2);

    // 3) tablet has no APK -> null
    expect(await resolveLatestClientApk('tablet', { appRoot })).toBeNull();
  });

  it('falls back to version 0.0.0 when filename and package.json lack a version', async () => {
    const debugDir = path.join(appRoot, 'tablet', 'android', 'app', 'build', 'outputs', 'apk', 'debug');
    await mkdir(debugDir, { recursive: true });
    const apkPath = path.join(debugDir, 'app-debug.apk');
    const bytes = Buffer.from('PK\x03\x04tablet-debug');
    await writeFile(apkPath, bytes);

    const resolved = await resolveLatestClientApk('tablet', { appRoot });
    expect(resolved).toMatchObject({
      target: 'tablet',
      version: '0.0.0',
      filename: 'AI-Stro-Tablet-0.0.0.apk',
      sizeBytes: bytes.byteLength,
      sha256: sha256(bytes),
    });
  });

  it('resolves bundled APKs from resourcesPath/client-apks when release/ does not exist', async () => {
    const resourcesPath = await mkdtemp(path.join(tmpdir(), 'aistro-apk-resources-'));
    try {
      const bundledDir = path.join(resourcesPath, 'client-apks');
      await mkdir(bundledDir, { recursive: true });
      const mobileApk = path.join(bundledDir, 'AI-Stro-Mobile-2.3.0.apk');
      const tabletApk = path.join(bundledDir, 'AI-Stro-Tablet-2.3.0.apk');
      const mobileBytes = Buffer.from('PK\x03\x04bundled-mobile-2.3.0');
      const tabletBytes = Buffer.from('PK\x03\x04bundled-tablet-2.3.0');
      await Promise.all([
        writeFile(mobileApk, mobileBytes),
        writeFile(tabletApk, tabletBytes),
      ]);

      const resolvedMobile = await resolveLatestClientApk('mobile', { appRoot, resourcesPath });
      expect(resolvedMobile).toMatchObject({
        target: 'mobile',
        version: '2.3.0',
        filename: 'AI-Stro-Mobile-2.3.0.apk',
        sizeBytes: mobileBytes.byteLength,
        sha256: sha256(mobileBytes),
        filePath: mobileApk,
      });

      const resolvedTablet = await resolveLatestClientApk('tablet', { appRoot, resourcesPath });
      expect(resolvedTablet).toMatchObject({
        target: 'tablet',
        version: '2.3.0',
        filename: 'AI-Stro-Tablet-2.3.0.apk',
        sizeBytes: tabletBytes.byteLength,
        sha256: sha256(tabletBytes),
        filePath: tabletApk,
      });
    } finally {
      await rm(resourcesPath, { recursive: true, force: true });
    }
  });

  it('prefers higher SemVer over newer mtimeMs, and breaks equal SemVer ties by mtimeMs', async () => {
    const resourcesPath = await mkdtemp(path.join(tmpdir(), 'aistro-apk-semver-'));
    try {
      const bundledDir = path.join(resourcesPath, 'client-apks');
      const releaseDir = path.join(appRoot, 'release');
      await Promise.all([
        mkdir(bundledDir, { recursive: true }),
        mkdir(releaseDir, { recursive: true }),
      ]);

      const bundled230 = path.join(bundledDir, 'AI-Stro-Mobile-2.3.0.apk');
      const release221 = path.join(releaseDir, 'AI-Stro-Mobile-2.2.1.apk');
      const bundled230Bytes = Buffer.from('PK\x03\x04bundled-2.3.0');
      const release221Bytes = Buffer.from('PK\x03\x04release-2.2.1-newer-mtime');
      await Promise.all([
        writeFile(bundled230, bundled230Bytes),
        writeFile(release221, release221Bytes),
      ]);

      // 2.2.1 has a newer mtime than bundled 2.3.0 -> 2.3.0 must still win by SemVer
      await utimes(bundled230, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
      await utimes(release221, new Date(1_700_000_100_000), new Date(1_700_000_100_000));

      const higherVersion = await resolveLatestClientApk('mobile', { appRoot, resourcesPath });
      expect(higherVersion).toMatchObject({
        version: '2.3.0',
        filePath: bundled230,
        sha256: sha256(bundled230Bytes),
      });

      // Same SemVer 2.3.0 in release/ with newer mtime -> release/ 2.3.0 wins by mtimeMs
      const release230 = path.join(releaseDir, 'AI-Stro-Mobile-2.3.0.apk');
      const release230Bytes = Buffer.from('PK\x03\x04release-2.3.0-rebuilt');
      await writeFile(release230, release230Bytes);
      await utimes(release230, new Date(1_700_000_200_000), new Date(1_700_000_200_000));

      const newerSameVersion = await resolveLatestClientApk('mobile', { appRoot, resourcesPath });
      expect(newerSameVersion).toMatchObject({
        version: '2.3.0',
        filePath: release230,
        sha256: sha256(release230Bytes),
      });
    } finally {
      await rm(resourcesPath, { recursive: true, force: true });
    }
  });
});

describe('resolveLatestClientApk with a development workspaceRoot', () => {
  let resourcesPath: string;
  let appRoot: string;
  let workspaceRoot: string;
  let bundledApk: string;
  const bundledBytes = Buffer.from('PK\x03\x04bundled-mobile-2.3.0');

  beforeEach(async () => {
    [resourcesPath, appRoot, workspaceRoot] = await Promise.all([
      mkdtemp(path.join(tmpdir(), 'aistro-apk-installed-res-')),
      mkdtemp(path.join(tmpdir(), 'aistro-apk-installed-app-')),
      mkdtemp(path.join(tmpdir(), 'aistro-apk-workspace-')),
    ]);
    const bundledDir = path.join(resourcesPath, 'client-apks');
    await mkdir(bundledDir, { recursive: true });
    bundledApk = path.join(bundledDir, 'AI-Stro-Mobile-2.3.0.apk');
    await writeFile(bundledApk, bundledBytes);
    await utimes(bundledApk, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
  });

  afterEach(async () => {
    await Promise.all([resourcesPath, appRoot, workspaceRoot].map(
      (dir) => rm(dir, { recursive: true, force: true }),
    ));
  });

  it('prefers a newer same-SemVer APK in workspaceRoot/app/release over the bundled one', async () => {
    const releaseDir = path.join(workspaceRoot, 'app', 'release');
    await mkdir(releaseDir, { recursive: true });
    const workspaceApk = path.join(releaseDir, 'AI-Stro-Mobile-2.3.0.apk');
    const bytes = Buffer.from('PK\x03\x04workspace-mobile-2.3.0');
    await writeFile(workspaceApk, bytes);
    await utimes(workspaceApk, new Date(1_700_000_300_000), new Date(1_700_000_300_000));

    const resolved = await resolveLatestClientApk('mobile', { appRoot, resourcesPath, workspaceRoot });
    expect(resolved).toMatchObject({ version: '2.3.0', filePath: workspaceApk, sha256: sha256(bytes) });
  });

  it('keeps the bundled APK when the workspace has no APK', async () => {
    const resolved = await resolveLatestClientApk('mobile', { appRoot, resourcesPath, workspaceRoot });
    expect(resolved).toMatchObject({ version: '2.3.0', filePath: bundledApk, sha256: sha256(bundledBytes) });
  });

  it('reads the version of a workspace Gradle output from workspaceRoot/app/<target>/package.json', async () => {
    const debugDir = path.join(
      workspaceRoot, 'app', 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug',
    );
    await mkdir(debugDir, { recursive: true });
    await mkdir(path.join(appRoot, 'mobile'), { recursive: true });
    await writeFile(path.join(appRoot, 'mobile', 'package.json'), JSON.stringify({ version: '2.3.0' }));
    await writeFile(
      path.join(workspaceRoot, 'app', 'mobile', 'package.json'),
      JSON.stringify({ version: '2.3.1' }),
    );
    const debugApk = path.join(debugDir, 'app-debug.apk');
    await writeFile(debugApk, Buffer.from('PK\x03\x04workspace-debug'));

    const resolved = await resolveLatestClientApk('mobile', { appRoot, resourcesPath, workspaceRoot });
    expect(resolved).toMatchObject({ version: '2.3.1', filePath: debugApk });
  });

  it('serves the workspace APK from /check through the default server resolver', async () => {
    const releaseDir = path.join(workspaceRoot, 'app', 'release');
    await mkdir(releaseDir, { recursive: true });
    const workspaceApk = path.join(releaseDir, 'AI-Stro-Mobile-99.0.0.apk');
    const bytes = Buffer.from('PK\x03\x04workspace-mobile-99.0.0');
    await writeFile(workspaceApk, bytes);
    // The default resolver also scans this repository, so the fixture must be the newest file.
    const future = new Date(Date.now() + 86_400_000);
    await utimes(workspaceApk, future, future);

    const server = createRemoteHostServer({
      hostId: 'host-apk-workspace',
      resolveDeviceSecret: (deviceId) => (deviceId === DEVICE_ID ? DEVICE_SECRET : undefined),
      resolveDeviceTrustTier: () => 'readonly',
      verifyAccessToken: (token) => token === ACCESS_TOKEN,
      verifyTotp: () => false,
      exchangePairing: () => null,
      refreshAccessToken: () => null,
      invoke: () => ({ ok: true }),
      send: () => undefined,
      getPreviewRoot: () => workspaceRoot,
    });
    try {
      const addr = await server.start();
      const body = JSON.stringify({ target: 'mobile' });
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/client-update/check`, {
        method: 'POST',
        headers: buildSignedHeaders('POST', '/api/v1/client-update/check', body),
        body,
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        available: true,
        version: '99.0.0',
        sha256: sha256(bytes),
      });
    } finally {
      await server.close();
    }
  });
});

interface StageClientApksResult {
  readonly destDir: string;
  readonly results: ReadonlyArray<{
    readonly target: 'mobile' | 'tablet';
    readonly staged: boolean;
    readonly version?: string;
    readonly filename?: string;
    readonly sourcePath?: string;
    readonly destPath?: string;
    readonly pruned: readonly string[];
  }>;
}

describe('stageClientApks', () => {
  let appRoot: string;

  beforeEach(async () => {
    appRoot = await mkdtemp(path.join(tmpdir(), 'aistro-stage-apks-'));
  });

  afterEach(async () => {
    await rm(appRoot, { recursive: true, force: true });
  });

  it('stages latest mobile/tablet APKs, prunes stale target APKs, and preserves .gitkeep', async () => {
    const releaseDir = path.join(appRoot, 'release');
    const destDir = path.join(appRoot, 'resources', 'client-apks');
    await Promise.all([
      mkdir(releaseDir, { recursive: true }),
      mkdir(destDir, { recursive: true }),
    ]);

    // Pre-existing .gitkeep and stale APKs in resources/client-apks
    await writeFile(path.join(destDir, '.gitkeep'), '');
    await writeFile(path.join(destDir, 'AI-Stro-Mobile-2.1.0.apk'), Buffer.from('stale-mobile'));
    await writeFile(path.join(destDir, 'AI-Stro-Tablet-2.1.0.apk'), Buffer.from('stale-tablet'));

    // Release candidates: multiple versions for mobile, single version for tablet
    const mobileOld = path.join(releaseDir, 'AI-Stro-Mobile-2.2.1.apk');
    const mobileNew = path.join(releaseDir, 'AI-Stro-Mobile-2.3.0.apk');
    const tabletNew = path.join(releaseDir, 'AI-Stro-Tablet-2.3.0.apk');
    await Promise.all([
      writeFile(mobileOld, Buffer.from('PK\x03\x04mobile-2.2.1')),
      writeFile(mobileNew, Buffer.from('PK\x03\x04mobile-2.3.0')),
      writeFile(tabletNew, Buffer.from('PK\x03\x04tablet-2.3.0')),
    ]);
    await utimes(mobileOld, new Date(1_700_000_050_000), new Date(1_700_000_050_000));
    await utimes(mobileNew, new Date(1_700_000_010_000), new Date(1_700_000_010_000));

    const scriptUrl = pathToFileURL(path.resolve(__dirname, '../../scripts/stage-client-apks.mjs')).href;
    const mod = await import(scriptUrl) as {
      stageClientApks: (opts?: { appRoot?: string; targets?: string[] }) => Promise<StageClientApksResult>;
    };

    const output = await mod.stageClientApks({ appRoot });
    expect(output.destDir).toBe(destDir);
    expect(output.results).toHaveLength(2);
    expect(output.results[0]).toMatchObject({
      target: 'mobile',
      staged: true,
      version: '2.3.0',
      filename: 'AI-Stro-Mobile-2.3.0.apk',
      pruned: ['AI-Stro-Mobile-2.1.0.apk'],
    });
    expect(output.results[1]).toMatchObject({
      target: 'tablet',
      staged: true,
      version: '2.3.0',
      filename: 'AI-Stro-Tablet-2.3.0.apk',
      pruned: ['AI-Stro-Tablet-2.1.0.apk'],
    });

    const destFiles = (await readdir(destDir)).sort();
    expect(destFiles).toEqual([
      '.gitkeep',
      'AI-Stro-Mobile-2.3.0.apk',
      'AI-Stro-Tablet-2.3.0.apk',
    ]);

    // Missing APK target returns staged: false without throwing
    const emptyRoot = await mkdtemp(path.join(tmpdir(), 'aistro-stage-empty-'));
    try {
      const emptyResult = await mod.stageClientApks({ appRoot: emptyRoot, targets: ['mobile'] });
      expect(emptyResult.results).toEqual([{ target: 'mobile', staged: false, pruned: [] }]);
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  });
});

describe('remote-host client APK update endpoints', () => {
  let appRoot: string;
  let apkBytes: Buffer;
  let apkSha256: string;
  let server: ReturnType<typeof createRemoteHostServer>;
  let baseUrl: string;
  let deviceActive: boolean;

  beforeEach(async () => {
    deviceActive = true;
    appRoot = await mkdtemp(path.join(tmpdir(), 'aistro-apk-server-'));
    const releaseDir = path.join(appRoot, 'release');
    await mkdir(releaseDir, { recursive: true });
    apkBytes = Buffer.concat([
      Buffer.from('PK\x03\x04'),
      randomBytes(64 * 1024 + 137),
    ]);
    apkSha256 = sha256(apkBytes);
    await writeFile(path.join(releaseDir, 'AI-Stro-Mobile-2.2.1.apk'), apkBytes);

    server = createRemoteHostServer({
      hostId: 'host-apk-test',
      resolveDeviceSecret: (deviceId) => (deviceActive && deviceId === DEVICE_ID ? DEVICE_SECRET : undefined),
      resolveDeviceTrustTier: () => 'readonly',
      verifyAccessToken: (token) => token === ACCESS_TOKEN,
      verifyTotp: () => false,
      exchangePairing: () => null,
      refreshAccessToken: () => null,
      invoke: () => ({ ok: true }),
      send: () => undefined,
      resolveClientApk: (target) => resolveLatestClientApk(target, { appRoot }),
    });
    const addr = await server.start();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server?.close();
    await rm(appRoot, { recursive: true, force: true });
  });

  it('allows readonly device to check, issue a ticket, and stream the APK with matching SHA-256', async () => {
    const checkBody = JSON.stringify({ target: 'mobile' });
    const checkRes = await fetch(`${baseUrl}/api/v1/client-update/check`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/check', checkBody),
      body: checkBody,
    });
    expect(checkRes.status).toBe(200);
    const checkJson = await checkRes.json() as Record<string, unknown>;
    expect(checkJson).toMatchObject({
      ok: true,
      available: true,
      target: 'mobile',
      version: '2.2.1',
      sizeBytes: apkBytes.byteLength,
      sha256: apkSha256,
      filename: 'AI-Stro-Mobile-2.2.1.apk',
    });
    expect(typeof checkJson.buildTimeMs).toBe('number');
    expect(checkJson.filePath).toBeUndefined();

    // Missing target returns available: false
    const tabletCheckBody = JSON.stringify({ target: 'tablet' });
    const tabletCheckRes = await fetch(`${baseUrl}/api/v1/client-update/check`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/check', tabletCheckBody),
      body: tabletCheckBody,
    });
    expect(tabletCheckRes.status).toBe(200);
    expect(await tabletCheckRes.json()).toEqual({
      ok: true,
      available: false,
      target: 'tablet',
      hostVersion: expect.any(String),
    });

    // Issue ticket
    const ticketBody = JSON.stringify({ target: 'mobile' });
    const ticketRes = await fetch(`${baseUrl}/api/v1/client-update/ticket`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/ticket', ticketBody),
      body: ticketBody,
    });
    expect(ticketRes.status).toBe(200);
    const ticketJson = await ticketRes.json() as {
      ok: boolean;
      ticket: string;
      urlPath: string;
      target: string;
      version: string;
      buildTimeMs: number;
      sizeBytes: number;
      sha256: string;
      filename: string;
    };
    expect(ticketJson.ok).toBe(true);
    expect(ticketJson.ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(ticketJson.urlPath).toBe(`/api/v1/client-update/apk/${ticketJson.ticket}`);
    expect(ticketJson.sha256).toBe(apkSha256);
    expect(ticketJson.filename).toBe('AI-Stro-Mobile-2.2.1.apk');

    // Download APK via ticket URL
    const downloadRes = await fetch(`${baseUrl}${ticketJson.urlPath}`);
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(downloadRes.headers.get('content-length')).toBe(String(apkBytes.byteLength));
    expect(downloadRes.headers.get('content-disposition')).toBe('attachment; filename="AI-Stro-Mobile-2.2.1.apk"');
    expect(downloadRes.headers.get('x-aistro-apk-sha256')).toBe(apkSha256);
    expect(downloadRes.headers.get('cache-control')).toBe('no-store');
    expect(downloadRes.headers.get('x-content-type-options')).toBe('nosniff');

    const downloaded = Buffer.from(await downloadRes.arrayBuffer());
    expect(downloaded.byteLength).toBe(apkBytes.byteLength);
    expect(sha256(downloaded)).toBe(apkSha256);
    expect(downloaded.equals(apkBytes)).toBe(true);
  });

  it('returns 400 for invalid target and 404 APK_NOT_FOUND when ticket target is unavailable', async () => {
    for (const endpoint of ['/api/v1/client-update/check', '/api/v1/client-update/ticket']) {
      const invalidBody = JSON.stringify({ target: 'desktop' });
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: buildSignedHeaders('POST', endpoint, invalidBody),
        body: invalidBody,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false });
    }

    const missingBody = JSON.stringify({ target: 'tablet' });
    const missingRes = await fetch(`${baseUrl}/api/v1/client-update/ticket`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/ticket', missingBody),
      body: missingBody,
    });
    expect(missingRes.status).toBe(404);
    expect(await missingRes.json()).toEqual({ ok: false, code: 'APK_NOT_FOUND' });
  });

  it('rejects unsigned/unauthenticated requests and invalid, expired, revoked, or locked tickets with 404', async () => {
    // Missing HMAC signature -> 404
    const unsignedRes = await fetch(`${baseUrl}/api/v1/client-update/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ACCESS_TOKEN}` },
      body: JSON.stringify({ target: 'mobile' }),
    });
    expect(unsignedRes.status).toBe(404);

    // Invalid Bearer -> 401
    const body = JSON.stringify({ target: 'mobile' });
    const badBearerRes = await fetch(`${baseUrl}/api/v1/client-update/check`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/check', body, { bearer: 'wrong-token' }),
      body,
    });
    expect(badBearerRes.status).toBe(401);

    // Non-existent / malformed ticket -> 404
    expect((await fetch(`${baseUrl}/api/v1/client-update/apk/${'f'.repeat(64)}`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/v1/client-update/apk/not-hex`)).status).toBe(404);

    // Issue ticket then expire after 5 minutes (300_000ms)
    const ticketRes = await fetch(`${baseUrl}/api/v1/client-update/ticket`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/ticket', body),
      body,
    });
    const { urlPath } = await ticketRes.json() as { urlPath: string };
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_001);
    expect((await fetch(`${baseUrl}${urlPath}`)).status).toBe(404);
    nowSpy.mockRestore();

    // Revoked / disconnected device invalidates ticket
    const ticketRes2 = await fetch(`${baseUrl}/api/v1/client-update/ticket`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/ticket', body),
      body,
    });
    const { urlPath: urlPath2 } = await ticketRes2.json() as { urlPath: string };
    server.disconnectDevice(DEVICE_ID);
    expect((await fetch(`${baseUrl}${urlPath2}`)).status).toBe(404);

    // Device secret removed -> 404
    const ticketRes3 = await fetch(`${baseUrl}/api/v1/client-update/ticket`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/ticket', body),
      body,
    });
    const { urlPath: urlPath3 } = await ticketRes3.json() as { urlPath: string };
    deviceActive = false;
    expect((await fetch(`${baseUrl}${urlPath3}`)).status).toBe(404);
    deviceActive = true;

    // Device locked -> 404
    const ticketRes4 = await fetch(`${baseUrl}/api/v1/client-update/ticket`, {
      method: 'POST',
      headers: buildSignedHeaders('POST', '/api/v1/client-update/ticket', body),
      body,
    });
    const { urlPath: urlPath4 } = await ticketRes4.json() as { urlPath: string };
    for (let i = 0; i < 10; i += 1) {
      server.lockout.recordFailure(DEVICE_ID);
    }
    expect(server.lockout.isLocked(DEVICE_ID)).toBe(true);
    expect((await fetch(`${baseUrl}${urlPath4}`)).status).toBe(404);
  });

  it('caps active client-update tickets at 32 by evicting the oldest entry', async () => {
    const body = JSON.stringify({ target: 'mobile' });
    const urls: string[] = [];
    for (let i = 0; i < 33; i += 1) {
      const res = await fetch(`${baseUrl}/api/v1/client-update/ticket`, {
        method: 'POST',
        headers: buildSignedHeaders('POST', '/api/v1/client-update/ticket', body),
        body,
      });
      expect(res.status).toBe(200);
      const json = await res.json() as { urlPath: string };
      urls.push(json.urlPath);
    }
    // 1st ticket was evicted, 2nd and 33rd remain valid
    expect((await fetch(`${baseUrl}${urls[0]}`)).status).toBe(404);
    expect((await fetch(`${baseUrl}${urls[1]}`)).status).toBe(200);
    expect((await fetch(`${baseUrl}${urls[32]}`)).status).toBe(200);
  });
});
