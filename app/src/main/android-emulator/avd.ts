import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  CONTROL_CHAR_RE,
  assertEmulatorSerial,
  defaultCommandRunner,
  listAdbDevices,
} from './adb.js';
import {
  AndroidEmulatorSecurityError,
  assertNotEstop,
  type AndroidConnectedDevice,
  type AndroidEmulatorEnvStatus,
  type CommandRunner,
  type DetachedSpawnOptions,
  type DetachedSpawnResult,
  type DetachedSpawner,
} from './types.js';

export const AVD_NAME_RE = /^[A-Za-z0-9._-]{1,48}$/;
export const DEFAULT_AVD_NAME = 'AI_Stro_Pixel_API35';
export const DEFAULT_SYSTEM_IMAGE = 'system-images;android-35;google_apis;x86_64';

export const USB_DEBUGGING_GUIDE: readonly string[] = [
  '1단계: 스마트폰 [설정] → [휴대전화 정보] → [소프트웨어 정보]에서 "빌드번호"를 7번 연속 탭해 개발자 옵션을 켜세요.',
  '2단계: [설정] → [개발자 옵션]에서 "USB 디버깅"을 켜고 USB 케이블로 PC에 연결하세요.',
  '3단계: 스마트폰 화면에 뜨는 "USB 디버깅을 허용하시겠습니까?" 팝업에서 [허용]을 누르면 바로 APK를 설치할 준비가 끝납니다.',
];

export function isValidAvdName(avdName: string): boolean {
  return typeof avdName === 'string' && !avdName.startsWith('-') && AVD_NAME_RE.test(avdName);
}

export function assertValidAvdName(avdName: string): void {
  if (!isValidAvdName(avdName)) {
    throw new AndroidEmulatorSecurityError(
      'invalid-argument',
      '유효하지 않은 AVD 이름입니다. 영문·숫자·._- 조합(1~48자, "-" 시작 금지)만 허용됩니다.',
    );
  }
}

function getPathApi(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

function resolveSdkBinaryPaths(sdkRoot: string, platform: NodeJS.Platform, exists: (p: string) => boolean) {
  const p = getPathApi(platform);
  const exe = platform === 'win32' ? '.exe' : '';
  const bat = platform === 'win32' ? '.bat' : '';

  const adbCandidate = p.join(sdkRoot, 'platform-tools', `adb${exe}`);
  const emulatorCandidate = p.join(sdkRoot, 'emulator', `emulator${exe}`);
  const avdCandidates = [
    p.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', `avdmanager${bat}`),
    p.join(sdkRoot, 'cmdline-tools', 'bin', `avdmanager${bat}`),
    p.join(sdkRoot, 'tools', 'bin', `avdmanager${bat}`),
  ];
  const sdkManagerCandidates = [
    p.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', `sdkmanager${bat}`),
    p.join(sdkRoot, 'cmdline-tools', 'bin', `sdkmanager${bat}`),
    p.join(sdkRoot, 'tools', 'bin', `sdkmanager${bat}`),
  ];

  const adbPath = exists(adbCandidate) ? adbCandidate : null;
  const emulatorPath = exists(emulatorCandidate) ? emulatorCandidate : null;
  const avdManagerPath = avdCandidates.find(c => exists(c)) ?? null;
  const sdkManagerPath = sdkManagerCandidates.find(c => exists(c)) ?? null;

  return { adbPath, emulatorPath, avdManagerPath, sdkManagerPath };
}

export interface ProbeAndroidEmulatorEnvParams {
  readonly userDataDir: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
  readonly runner?: CommandRunner;
  readonly exists?: (targetPath: string) => boolean;
}

export async function probeAndroidEmulatorEnv(
  params: ProbeAndroidEmulatorEnvParams,
): Promise<AndroidEmulatorEnvStatus> {
  const env = params.env ?? process.env;
  const platform = params.platform ?? process.platform;
  const runner = params.runner ?? defaultCommandRunner;
  const exists = params.exists ?? existsSync;
  const p = getPathApi(platform);

  const candidates: string[] = [];
  if (params.userDataDir?.trim()) {
    candidates.push(p.join(params.userDataDir.trim(), 'android-toolchain', 'sdk'));
  }
  if (env.ANDROID_HOME?.trim()) {
    candidates.push(env.ANDROID_HOME.trim());
  }
  if (env.ANDROID_SDK_ROOT?.trim()) {
    candidates.push(env.ANDROID_SDK_ROOT.trim());
  }
  if (platform === 'win32' && env.LOCALAPPDATA?.trim()) {
    candidates.push(p.join(env.LOCALAPPDATA.trim(), 'Android', 'Sdk'));
  } else if (platform === 'darwin' && env.HOME?.trim()) {
    candidates.push(p.join(env.HOME.trim(), 'Library', 'Android', 'sdk'));
  } else if (platform !== 'win32' && env.HOME?.trim()) {
    candidates.push(p.join(env.HOME.trim(), 'Android', 'Sdk'));
  }

  let sdkPath: string | null = null;
  let adbPath: string | null = null;
  let emulatorPath: string | null = null;
  let avdManagerPath: string | null = null;

  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = platform === 'win32' ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);

    const bins = resolveSdkBinaryPaths(candidate, platform, exists);
    const hasAnyBin = Boolean(bins.adbPath || bins.emulatorPath || bins.avdManagerPath || bins.sdkManagerPath);
    if (hasAnyBin || exists(candidate)) {
      if (sdkPath === null) sdkPath = candidate;
      if (adbPath === null && bins.adbPath) adbPath = bins.adbPath;
      if (emulatorPath === null && bins.emulatorPath) emulatorPath = bins.emulatorPath;
      if (avdManagerPath === null && bins.avdManagerPath) avdManagerPath = bins.avdManagerPath;
      if (adbPath && emulatorPath && avdManagerPath) break;
    }
  }

  let avds: readonly string[] = [];
  if (emulatorPath) {
    try {
      const avdResult = await runner(emulatorPath, ['-list-avds'], { timeoutMs: 15_000, env });
      avds = avdResult.stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0 && isValidAvdName(line));
    } catch {
      avds = [];
    }
  }

  let devices: readonly AndroidConnectedDevice[] = [];
  if (adbPath) {
    try {
      devices = await listAdbDevices(adbPath, runner, env);
    } catch {
      devices = [];
    }
  }

  return {
    sdkPath,
    adbPath,
    emulatorPath,
    avdManagerPath,
    emulatorInstalled: emulatorPath !== null,
    avds,
    devices,
    usbDebuggingGuide: USB_DEBUGGING_GUIDE,
  };
}

export interface InstallAndroidEmulatorProgress {
  readonly step: 'licenses' | 'install' | 'avd' | 'done';
  readonly message: string;
}

export interface InstallAndroidEmulatorParams {
  readonly sdkPath: string;
  readonly avdName?: string;
  readonly onProgress?: (progress: InstallAndroidEmulatorProgress) => void;
  readonly runner?: CommandRunner;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (targetPath: string) => boolean;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export interface InstallAndroidEmulatorResult {
  readonly sdkPath: string;
  readonly avdName: string;
  readonly systemImage: string;
}

export async function installAndroidEmulator(
  params: InstallAndroidEmulatorParams,
): Promise<InstallAndroidEmulatorResult> {
  const env = params.env ?? process.env;
  assertNotEstop(env);

  if (typeof params.sdkPath !== 'string' || !params.sdkPath.trim() || CONTROL_CHAR_RE.test(params.sdkPath)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '유효하지 않은 Android SDK 경로입니다.');
  }
  const sdkPath = params.sdkPath.trim();
  if (sdkPath.split(/[\\/]+/).includes('..')) {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'SDK 경로에 상위 디렉터리("..") 이동이 포함되어 차단되었습니다.');
  }

  const avdName = params.avdName ?? DEFAULT_AVD_NAME;
  assertValidAvdName(avdName);

  const platform = params.platform ?? process.platform;
  const exists = params.exists ?? existsSync;
  const runner = params.runner ?? defaultCommandRunner;
  const { sdkManagerPath, avdManagerPath } = resolveSdkBinaryPaths(sdkPath, platform, exists);

  if (!sdkManagerPath || !avdManagerPath) {
    throw new Error('Android SDK command-line tools(sdkmanager/avdmanager)를 찾을 수 없습니다.');
  }

  const sdkEnv: NodeJS.ProcessEnv = {
    ...env,
    ANDROID_HOME: sdkPath,
    ANDROID_SDK_ROOT: sdkPath,
  };

  params.onProgress?.({ step: 'licenses', message: 'Android SDK 라이선스에 동의하는 중...' });
  await runner(sdkManagerPath, ['--licenses', `--sdk_root=${sdkPath}`], {
    timeoutMs: 120_000,
    input: 'y\n'.repeat(20),
    env: sdkEnv,
  });

  params.onProgress?.({ step: 'install', message: 'Android 에뮬레이터와 시스템 이미지를 설치하는 중...' });
  await runner(sdkManagerPath, [`--sdk_root=${sdkPath}`, 'emulator', DEFAULT_SYSTEM_IMAGE], {
    timeoutMs: 600_000,
    input: 'y\n'.repeat(10),
    env: sdkEnv,
  });

  params.onProgress?.({ step: 'avd', message: `가상 기기(${avdName})를 생성하는 중...` });
  await runner(
    avdManagerPath,
    ['create', 'avd', '--force', '-n', avdName, '-k', DEFAULT_SYSTEM_IMAGE, '-d', 'pixel_7'],
    {
      timeoutMs: 120_000,
      input: 'no\n',
      env: sdkEnv,
    },
  );

  params.onProgress?.({ step: 'done', message: `가상 기기(${avdName}) 설치가 완료되었습니다.` });
  return {
    sdkPath,
    avdName,
    systemImage: DEFAULT_SYSTEM_IMAGE,
  };
}

export function defaultDetachedSpawner(
  file: string,
  args: readonly string[],
  options: DetachedSpawnOptions = {},
): DetachedSpawnResult {
  assertNotEstop(options.env ?? process.env);
  if (typeof file !== 'string' || !file.trim() || CONTROL_CHAR_RE.test(file)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '실행 파일 경로가 올바르지 않습니다.');
  }
  const child = spawn(file, [...args], {
    shell: false,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env: options.env ? { ...options.env } : undefined,
    cwd: options.cwd,
  });
  child.unref();
  return { pid: child.pid };
}

export interface StartAndroidAvdParams {
  readonly emulatorPath: string;
  readonly avdName: string;
  readonly headless?: boolean;
  readonly spawner?: DetachedSpawner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export interface StartAndroidAvdResult {
  readonly avdName: string;
  readonly pid?: number;
  readonly headless: boolean;
}

export function startAndroidAvd(params: StartAndroidAvdParams): StartAndroidAvdResult {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  if (typeof params.emulatorPath !== 'string' || !params.emulatorPath.trim() || CONTROL_CHAR_RE.test(params.emulatorPath)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'emulator 실행 파일 경로가 올바르지 않습니다.');
  }
  assertValidAvdName(params.avdName);

  const args = ['-avd', params.avdName, '-no-snapshot-load'];
  if (params.headless) {
    args.push('-no-window', '-no-audio');
  }

  const spawner = params.spawner ?? defaultDetachedSpawner;
  const spawned = spawner(params.emulatorPath.trim(), args, { env });
  return {
    avdName: params.avdName,
    pid: spawned.pid,
    headless: Boolean(params.headless),
  };
}

export interface StopAndroidEmulatorParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export async function stopAndroidEmulator(
  params: StopAndroidEmulatorParams,
): Promise<{ readonly ok: true; readonly serial: string }> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  if (typeof params.adbPath !== 'string' || !params.adbPath.trim() || CONTROL_CHAR_RE.test(params.adbPath)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'adb 실행 파일 경로가 올바르지 않습니다.');
  }
  assertEmulatorSerial(params.serial);

  const runner = params.runner ?? defaultCommandRunner;
  await runner(params.adbPath.trim(), ['-s', params.serial, 'emu', 'kill'], {
    timeoutMs: 15_000,
    env,
  });
  return { ok: true, serial: params.serial };
}
