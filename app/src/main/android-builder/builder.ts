/**
 * TASK-505 REQ-2: 인앱 Android `.apk` 빌드 오케스트레이터.
 * ① 도구 준비 확인 → ② vite 모바일 웹 빌드 → ③ Capacitor sync → ④ Gradle assembleDebug → ⑤ APK 복사·SHA-256.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { androidToolchainPaths, probeAndroidToolchain, readAndroidBuildState, writeAndroidBuildState, defaultAndroidRunner } from './toolchain.js';
import type { AndroidCommandRunner, AndroidProgressFn, AndroidToolchainStatus } from './types.js';

const BUILD_TIMEOUT_MS = 30 * 60_000;

export interface BuildAndroidApkOptions {
  readonly appRoot: string;
  readonly userDataDir: string;
  readonly version: string;
  readonly onProgress?: AndroidProgressFn;
  readonly runner?: AndroidCommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (targetPath: string) => boolean;
}

export interface BuildAndroidApkResult {
  readonly ok: boolean;
  readonly apkPath?: string;
  readonly sha256?: string;
  readonly sizeBytes?: number;
  readonly error?: string;
  readonly status?: AndroidToolchainStatus;
}

function report(onProgress: AndroidProgressFn | undefined, phase: import('./types.js').AndroidBuildPhase, percent: number, message: string): void {
  try {
    onProgress?.({ phase, percent: Math.max(0, Math.min(100, Math.round(percent))), message });
  } catch { /* 진행 콜백 예외 무시 */ }
}

function sanitizeVersion(version: string): string {
  const trimmed = version.trim();
  const safe = trimmed.replace(/[^0-9A-Za-z._-]/g, '');
  return safe.length > 0 && safe !== '.' && safe !== '..' ? safe : '0.0.0';
}

export async function buildAndroidApk(options: BuildAndroidApkOptions): Promise<BuildAndroidApkResult> {
  const platform = options.platform ?? process.platform;
  const runner = options.runner ?? defaultAndroidRunner;
  const exists = options.exists ?? existsSync;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const paths = androidToolchainPaths(options.userDataDir, platform);
  const env = options.env ?? process.env;
  const { onProgress } = options;

  const status = await probeAndroidToolchain({
    appRoot: options.appRoot, userDataDir: options.userDataDir,
    env, platform, exists, runner,
  });
  if (!status.readyToBuild) {
    const error = 'Android 빌드 도구가 준비되지 않았습니다. 먼저 JDK 17 · Android SDK · Capacitor를 설치해 주세요.';
    report(onProgress, 'failed', 0, error);
    return { ok: false, error, status };
  }
  const appRoot = path.resolve(options.appRoot);
  const mobileDir = p.join(appRoot, 'mobile');
  const buildEnv: NodeJS.ProcessEnv = {
    ...env,
    JAVA_HOME: status.jdkPath ?? paths.jdkDir,
    ANDROID_HOME: status.sdkPath ?? paths.sdkDir,
    ANDROID_SDK_ROOT: status.sdkPath ?? paths.sdkDir,
  };

  try {
    // ② 모바일 웹 번들(dist/mobile) 빌드
    report(onProgress, 'building-web', 10, '모바일 웹 번들을 빌드하는 중입니다.');
    const viteBin = p.join(appRoot, 'node_modules', 'vite', 'bin', 'vite.js');
    await runner(process.execPath, [viteBin, 'build', '--config', 'vite.mobile.config.ts'], {
      cwd: appRoot, env: buildEnv, timeoutMs: BUILD_TIMEOUT_MS,
    });

    // ③ Capacitor android 프로젝트 동기화(미존재 시 add android 자동 수행)
    report(onProgress, 'syncing-capacitor', 45, 'Capacitor Android 프로젝트를 동기화하는 중입니다.');
    const androidDir = p.join(mobileDir, 'android');
    const capCli = p.join(mobileDir, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor.js');
    const capCommand = exists(capCli) ? process.execPath : (platform === 'win32' ? 'npx.cmd' : 'npx');
    const capPrefixArgs = exists(capCli) ? [capCli] : ['cap'];
    const hasAndroid = exists(androidDir);
    if (!hasAndroid) {
      await runner(capCommand, [...capPrefixArgs, 'add', 'android'], {
        cwd: mobileDir, env: buildEnv, timeoutMs: BUILD_TIMEOUT_MS,
      });
    }
    await runner(capCommand, [...capPrefixArgs, 'sync', 'android'], {
      cwd: mobileDir, env: buildEnv, timeoutMs: BUILD_TIMEOUT_MS,
    });

    // ④ Gradle 디버그 APK 빌드(shell: false · 격리 주입 JDK/ANDROID_HOME)
    report(onProgress, 'building-apk', 70, 'Android APK를 빌드하는 중입니다.');
    const gradlew = p.join(androidDir, platform === 'win32' ? 'gradlew.bat' : 'gradlew');
    if (!exists(gradlew)) {
      throw new Error('gradlew 실행 파일을 찾지 못했습니다.');
    }
    await runner(gradlew, ['assembleDebug'], {
      cwd: androidDir, env: buildEnv, timeoutMs: BUILD_TIMEOUT_MS,
    });

    // ⑤ 산출 APK 복사 + SHA-256 + 크기 계산
    report(onProgress, 'building-apk', 95, '빌드된 APK를 release/mobile 폴더로 복사하는 중입니다.');
    const builtApk = p.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
    if (!exists(builtApk) && !existsSync(builtApk)) {
      throw new Error('Gradle 빌드 결과 app-debug.apk를 찾지 못했습니다.');
    }
    const releaseDir = p.join(appRoot, 'release', 'mobile');
    mkdirSync(releaseDir, { recursive: true });
    const apkPath = p.join(releaseDir, `AI-Stro-Mobile-${sanitizeVersion(options.version)}.apk`);
    rmSync(apkPath, { force: true });
    copyFileSync(builtApk, apkPath);
    const bytes = readFileSync(apkPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sizeBytes = bytes.length;
    writeAndroidBuildState(paths, {
      lastApkPath: apkPath,
      lastBuiltAt: new Date().toISOString(),
      lastError: null,
    });
    report(onProgress, 'done', 100, 'Android APK 빌드가 완료되었습니다.');
    return { ok: true, apkPath, sha256, sizeBytes, status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeAndroidBuildState(paths, { ...readAndroidBuildState(paths), lastError: message });
    report(onProgress, 'failed', 0, message);
    return { ok: false, error: message, status: { ...status, lastError: message } };
  }
}
