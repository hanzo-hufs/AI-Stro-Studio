/**
 * TASK-505 REQ-2: 인앱 선택적 Android 빌드 도구 엔진(JDK 17 · Android CLI SDK · Capacitor) 탐지·설치·제거.
 * 외부 npm 의존성 0 — ZIP 해제는 Node 내장 `zlib`만 사용한다.
 * 기본 Windows 설치기에는 아무것도 동봉하지 않으며 사용자 명시 클릭 IPC에서만 다운로드한다.
 */
import { execFile } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import type {
  AndroidBuildState,
  AndroidCommandRunner,
  AndroidFileDownloader,
  AndroidProgressFn,
  AndroidToolchainPaths,
} from './types.js';
import type { AndroidToolchainStatus } from './types.js';
import {
  ANDROID_CMDLINE_TOOLS_URL,
  ANDROID_DOWNLOAD_ALLOWED_HOSTS,
  ANDROID_SDK_PACKAGES,
  ESTIMATED_DOWNLOAD_MB,
  JDK_DOWNLOAD_URL,
} from './types.js';

const PROBE_TIMEOUT_MS = 3_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const INSTALL_TIMEOUT_MS = 20 * 60_000;
const MAX_REDIRECTS = 5;
const MAX_EXTRACT_BYTES = 2 * 1024 * 1024 * 1024;
const PRIVATE_HOST_RE = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|\[?fe80:|\[?fc|\[?fd)/i;

export class AndroidBuilderSecurityError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'AndroidBuilderSecurityError';
  }
}

/** 다운로드 URL을 매 홉 검증한다(HTTPS 전용 · 화이트리스트 · 사설망/자격 증명 차단). */
export function validateAndroidDownloadUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AndroidBuilderSecurityError('invalid-url', '다운로드 URL 형식이 올바르지 않습니다.');
  }
  if (url.protocol !== 'https:') {
    throw new AndroidBuilderSecurityError('insecure-url', 'HTTPS가 아닌 다운로드 URL은 허용되지 않습니다.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new AndroidBuilderSecurityError('invalid-url', '자격 증명이 포함된 URL은 허용되지 않습니다.');
  }
  if (url.port !== '' && url.port !== '443') {
    throw new AndroidBuilderSecurityError('invalid-url', '기본 HTTPS 포트가 아닌 URL은 허용되지 않습니다.');
  }
  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOST_RE.test(host)) {
    throw new AndroidBuilderSecurityError('private-host', '사설망/로컬 호스트로의 다운로드는 차단되었습니다.');
  }
  if (!ANDROID_DOWNLOAD_ALLOWED_HOSTS.has(host)) {
    throw new AndroidBuilderSecurityError('host-not-allowed', `허용되지 않은 다운로드 호스트입니다: ${host}`);
  }
  return url;
}

/** 공식 호스트 HTTPS 다운로더(리다이렉트 매 홉 재검증). 스트리밍으로 디스크에 기록한다. */
export const defaultAndroidDownloader: AndroidFileDownloader = async (url, destFile, onProgress) => {
  let current = validateAndroidDownloadUrl(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const redirectTarget = await new Promise<string | null>((resolve, reject) => {
      const req = https.get(current, { timeout: DOWNLOAD_TIMEOUT_MS }, (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && typeof res.headers.location === 'string') {
          res.resume();
          resolve(res.headers.location);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`다운로드 실패 HTTP ${status}`));
          return;
        }
        const totalRaw = Number(res.headers['content-length']);
        const totalBytes = Number.isFinite(totalRaw) && totalRaw > 0 ? totalRaw : null;
        let received = 0;
        const out = createWriteStream(destFile, { mode: 0o600 });
        let settled = false;
        const fail = (error: Error) => {
          if (settled) return;
          settled = true;
          out.destroy();
          reject(error);
        };
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          onProgress?.(received, totalBytes);
        });
        res.on('error', fail);
        out.on('error', fail);
        res.pipe(out);
        out.on('finish', () => {
          if (settled) return;
          settled = true;
          resolve(null);
        });
      });
      req.on('timeout', () => { req.destroy(new Error('다운로드 시간 초과')); });
      req.on('error', reject);
    });
    if (redirectTarget === null) return;
    const next = new URL(redirectTarget, current).toString();
    current = validateAndroidDownloadUrl(next);
  }
  throw new AndroidBuilderSecurityError('too-many-redirects', '리다이렉트 횟수 초과로 다운로드를 중단했습니다.');
};

/** `shell: false` 기본 명령 실행기. */
export const defaultAndroidRunner: AndroidCommandRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const child = execFile(
      file,
      [...args],
      {
        cwd: options?.cwd,
        env: options?.env ? { ...options.env } : undefined,
        timeout: options?.timeoutMs ?? PROBE_TIMEOUT_MS,
        windowsHide: true,
        shell: false,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        settled = true;
        if (error) {
          const enriched = Object.assign(new Error(error.message), { stdout, stderr, code: (error as NodeJS.ErrnoException).code });
          reject(enriched);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
    if (options?.input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.input);
    }
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });

function platformPath(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

export function androidToolchainPaths(userDataDir: string, platform: NodeJS.Platform = process.platform): AndroidToolchainPaths {
  const p = platformPath(platform);
  const root = p.join(userDataDir, 'android-toolchain');
  return {
    root,
    jdkDir: p.join(root, 'jdk'),
    sdkDir: p.join(root, 'sdk'),
    stateFile: p.join(root, 'state.json'),
    downloadsDir: p.join(root, 'downloads'),
  };
}

export function readAndroidBuildState(paths: AndroidToolchainPaths): AndroidBuildState {
  try {
    const raw = JSON.parse(readFileSync(paths.stateFile, 'utf8')) as Partial<AndroidBuildState>;
    return {
      lastApkPath: typeof raw.lastApkPath === 'string' ? raw.lastApkPath : null,
      lastBuiltAt: typeof raw.lastBuiltAt === 'string' ? raw.lastBuiltAt : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    };
  } catch {
    return { lastApkPath: null, lastBuiltAt: null, lastError: null };
  }
}

export function writeAndroidBuildState(paths: AndroidToolchainPaths, state: AndroidBuildState): void {
  mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  const tmp = `${paths.stateFile}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    // Windows에서 기존 파일이 있으면 rename이 실패하므로 제거 후 교체한다.
    rmSync(paths.stateFile, { force: true });
    renameSync(tmp, paths.stateFile);
  } catch {
    writeFileSync(paths.stateFile, JSON.stringify(state), { mode: 0o600 });
    rmSync(tmp, { force: true });
  }
}

function parseJavaVersion(output: string): string | null {
  const match = /version\s+"([^"]+)"/i.exec(output) ?? /\b(\d+(?:\.\d+)+)\b/.exec(output);
  return match ? (match[1] as string) : null;
}

async function probeJavaVersion(
  javaBinary: string,
  runner: AndroidCommandRunner,
  env: Readonly<NodeJS.ProcessEnv>,
): Promise<string | null> {
  try {
    const result = await runner(javaBinary, ['-version'], { timeoutMs: PROBE_TIMEOUT_MS, env });
    return parseJavaVersion(`${result.stderr}\n${result.stdout}`);
  } catch (error) {
    const enriched = error as { stderr?: string; stdout?: string };
    return parseJavaVersion(`${enriched.stderr ?? ''}\n${enriched.stdout ?? ''}`);
  }
}

function findSdkRoots(userDataDir: string, env: Readonly<NodeJS.ProcessEnv>, platform: NodeJS.Platform, exists: (p: string) => boolean): string[] {
  const p = platformPath(platform);
  const candidates: string[] = [];
  if (userDataDir.trim()) candidates.push(p.join(userDataDir.trim(), 'android-toolchain', 'sdk'));
  if (env.ANDROID_HOME?.trim()) candidates.push(env.ANDROID_HOME.trim());
  if (env.ANDROID_SDK_ROOT?.trim()) candidates.push(env.ANDROID_SDK_ROOT.trim());
  if (platform === 'win32' && env.LOCALAPPDATA?.trim()) candidates.push(p.join(env.LOCALAPPDATA.trim(), 'Android', 'Sdk'));
  return candidates.filter((candidate, index) => candidates.indexOf(candidate) === index && exists(candidate));
}

function sdkHasRequiredPackages(sdkRoot: string, platform: NodeJS.Platform, exists: (p: string) => boolean): boolean {
  const p = platformPath(platform);
  const exe = platform === 'win32' ? '.bat' : '';
  const sdkManager = [
    p.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', `sdkmanager${exe}`),
    p.join(sdkRoot, 'cmdline-tools', 'bin', `sdkmanager${exe}`),
  ].some(exists);
  const platformTools = exists(p.join(sdkRoot, 'platform-tools'));
  const platform35 = exists(p.join(sdkRoot, 'platforms', 'android-35'));
  const buildTools35 = exists(p.join(sdkRoot, 'build-tools', '35.0.0'));
  return sdkManager && platformTools && platform35 && buildTools35;
}

export interface ProbeAndroidToolchainOptions {
  readonly appRoot: string;
  readonly userDataDir: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (targetPath: string) => boolean;
  readonly runner?: AndroidCommandRunner;
}

/** REQ-2: JDK 17·Android SDK·Capacitor 존재 여부를 shell: false 3초 타임아웃으로 안전 탐지한다. */
export async function probeAndroidToolchain(options: ProbeAndroidToolchainOptions): Promise<AndroidToolchainStatus> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const runner = options.runner ?? defaultAndroidRunner;
  const p = platformPath(platform);
  const paths = androidToolchainPaths(options.userDataDir, platform);
  const javaExe = platform === 'win32' ? 'java.exe' : 'java';

  let jdkPath: string | null = null;
  let jdkVersion: string | null = null;
  const localJava = p.join(paths.jdkDir, 'bin', javaExe);
  if (exists(localJava)) {
    jdkVersion = await probeJavaVersion(localJava, runner, env);
    if (jdkVersion !== null || exists(paths.jdkDir)) jdkPath = paths.jdkDir;
  }
  if (jdkVersion === null && env.JAVA_HOME?.trim()) {
    const homeJava = p.join(env.JAVA_HOME.trim(), 'bin', javaExe);
    if (exists(homeJava)) {
      const version = await probeJavaVersion(homeJava, runner, env);
      if (version !== null) {
        jdkVersion = version;
        jdkPath = env.JAVA_HOME.trim();
      }
    }
  }
  if (jdkVersion === null) {
    const version = await probeJavaVersion(javaExe, runner, env);
    if (version !== null) {
      jdkVersion = version;
      jdkPath = env.JAVA_HOME?.trim() || null;
    }
  }
  const jdkInstalled = jdkVersion !== null && jdkPath !== null;

  const sdkRoots = findSdkRoots(options.userDataDir, env, platform, exists);
  const sdkPath = sdkRoots.find(root => sdkHasRequiredPackages(root, platform, exists))
    ?? sdkRoots.find(root => exists(p.join(root, 'platform-tools')) || exists(p.join(root, 'cmdline-tools')))
    ?? null;
  const sdkInstalled = sdkPath !== null && sdkHasRequiredPackages(sdkPath, platform, exists);

  const capacitorReady = exists(p.join(options.appRoot, 'mobile', 'node_modules', '@capacitor', 'android'));
  const state = readAndroidBuildState(paths);
  return {
    jdkInstalled,
    jdkVersion,
    jdkPath: jdkInstalled ? jdkPath : null,
    sdkInstalled,
    sdkPath,
    capacitorReady,
    readyToBuild: jdkInstalled && sdkInstalled && capacitorReady,
    estimatedDownloadMb: ESTIMATED_DOWNLOAD_MB,
    lastApkPath: state.lastApkPath,
    lastBuiltAt: state.lastBuiltAt,
    lastError: state.lastError,
  };
}

// ── Zip-Slip 안전 ZIP 해제 ─────────────────────────────────────────────────────────────

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
  readonly externalAttributes: number;
}

function readZipEntries(zip: Buffer): ZipEntry[] {
  // EOCD(End of Central Directory) 시그니처 0x06054b50를 뒤에서 찾는다.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new AndroidBuilderSecurityError('invalid-zip', 'ZIP 중앙 디렉터리를 찾지 못했습니다.');
  const entryCount = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== 0x02014b50) {
      throw new AndroidBuilderSecurityError('invalid-zip', 'ZIP 중앙 디렉터리 항목이 손상되었습니다.');
    }
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const uncompressedSize = zip.readUInt32LE(offset + 24);
    const nameLen = zip.readUInt16LE(offset + 28);
    const extraLen = zip.readUInt16LE(offset + 30);
    const commentLen = zip.readUInt16LE(offset + 32);
    const externalAttributes = zip.readUInt32LE(offset + 38);
    const localHeaderOffset = zip.readUInt32LE(offset + 42);
    const name = zip.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset, externalAttributes });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** 항목 이름이 대상 디렉터리 밖으로 탈출(Zip-Slip)·심볼릭 링크인지 검사한다. */
export function assertSafeZipEntryName(entryName: string, externalAttributes = 0): string {
  const unixMode = (externalAttributes >>> 16) & 0o170000;
  if (unixMode === 0o120000) {
    throw new AndroidBuilderSecurityError('zip-symlink', `ZIP 기호 링크 항목이 차단되었습니다: ${entryName}`);
  }
  const normalized = entryName.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.includes('\0')) {
    throw new AndroidBuilderSecurityError('zip-slip', `ZIP 절대 경로 항목이 차단되었습니다: ${entryName}`);
  }
  const segments = normalized.split('/');
  if (segments.some(segment => segment === '..')) {
    throw new AndroidBuilderSecurityError('zip-slip', `ZIP 상위 경로 이동("..") 항목이 차단되었습니다: ${entryName}`);
  }
  return segments.filter(segment => segment !== '' && segment !== '.').join('/');
}

/** ZIP을 destDir 하위로만 해제한다. `stripTopLevel`이 true면 단일 최상위 폴더를 벗겨낸다. */
export function extractZipSafely(zip: Buffer, destDir: string, options?: { readonly stripTopLevel?: boolean }): void {
  const entries = readZipEntries(zip);
  const root = path.resolve(destDir);
  const normalized = entries.map(entry => ({ entry, safeName: assertSafeZipEntryName(entry.name, entry.externalAttributes) }));
  let stripPrefix = '';
  if (options?.stripTopLevel) {
    const tops = new Set(normalized.map(item => item.safeName.split('/')[0]).filter(Boolean));
    if (tops.size === 1) stripPrefix = `${[...tops][0]}/`;
  }
  let totalWritten = 0;
  for (const { entry, safeName } of normalized) {
    if (!safeName) continue;
    const isDirectory = entry.name.replaceAll('\\', '/').endsWith('/');
    const relative = stripPrefix && safeName.startsWith(stripPrefix) ? safeName.slice(stripPrefix.length) : safeName;
    if (!relative) continue;
    const target = path.resolve(root, relative);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new AndroidBuilderSecurityError('zip-slip', `ZIP 대상 경로가 추출 폴더 밖입니다: ${entry.name}`);
    }
    if (isDirectory) {
      mkdirSync(target, { recursive: true });
      continue;
    }
    const local = entry.localHeaderOffset;
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) {
      throw new AndroidBuilderSecurityError('invalid-zip', `ZIP 로컬 헤더가 손상되었습니다: ${entry.name}`);
    }
    const nameLen = zip.readUInt16LE(local + 26);
    const extraLen = zip.readUInt16LE(local + 28);
    const dataStart = local + 30 + nameLen + extraLen;
    const data = zip.subarray(dataStart, dataStart + entry.compressedSize);
    let content: Buffer;
    if (entry.method === 0) content = Buffer.from(data);
    else if (entry.method === 8) content = inflateRawSync(data);
    else throw new AndroidBuilderSecurityError('unsupported-zip', `지원하지 않는 ZIP 압축 방식입니다(${entry.method}): ${entry.name}`);
    totalWritten += content.length;
    if (totalWritten > MAX_EXTRACT_BYTES) {
      throw new AndroidBuilderSecurityError('zip-too-large', 'ZIP 해제 크기가 상한을 초과했습니다.');
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, { mode: 0o700 });
  }
}

// ── 설치·제거 ─────────────────────────────────────────────────────────────────────────

export interface InstallAndroidToolchainOptions {
  readonly appRoot: string;
  readonly userDataDir: string;
  readonly onProgress?: AndroidProgressFn;
  readonly downloader?: AndroidFileDownloader;
  readonly runner?: AndroidCommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (targetPath: string) => boolean;
}

function progress(onProgress: AndroidProgressFn | undefined, phase: import('./types.js').AndroidBuildPhase, percent: number, message: string): void {
  try {
    onProgress?.({ phase, percent: Math.max(0, Math.min(100, Math.round(percent))), message });
  } catch { /* 진행 콜백 예외가 설치를 중단하지 않게 한다 */ }
}

/**
 * REQ-2: 사용자 명시 클릭에서만 호출된다. Temurin JDK 17 ZIP + Google commandlinetools ZIP을
 * 공식 HTTPS 화이트리스트로 내려받아 Zip-Slip 안전 해제 후 sdkmanager · mobile npm까지 실행한다.
 */
export async function installAndroidToolchain(options: InstallAndroidToolchainOptions): Promise<AndroidToolchainStatus> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const runner = options.runner ?? defaultAndroidRunner;
  const downloader = options.downloader ?? defaultAndroidDownloader;
  const p = platformPath(platform);
  const paths = androidToolchainPaths(options.userDataDir, platform);
  const { onProgress } = options;

  mkdirSync(paths.downloadsDir, { recursive: true, mode: 0o700 });
  try {
    // ① JDK 17 ZIP 다운로드·해제
    progress(onProgress, 'downloading-jdk', 5, 'Eclipse Temurin JDK 17을 내려받는 중입니다.');
    const jdkUrl = validateAndroidDownloadUrl(JDK_DOWNLOAD_URL).toString();
    const jdkZip = p.join(paths.downloadsDir, 'jdk17.zip');
    await downloader(jdkUrl, jdkZip, (received, total) => {
      const ratio = total && total > 0 ? received / total : 0;
      progress(onProgress, 'downloading-jdk', 5 + ratio * 20, 'Eclipse Temurin JDK 17을 내려받는 중입니다.');
    });
    progress(onProgress, 'extracting-jdk', 27, 'JDK 17 압축을 안전하게 해제하는 중입니다.');
    rmSync(paths.jdkDir, { recursive: true, force: true });
    mkdirSync(paths.jdkDir, { recursive: true, mode: 0o700 });
    extractZipSafely(readFileSync(jdkZip), paths.jdkDir, { stripTopLevel: true });
    rmSync(jdkZip, { force: true });

    // ② Android commandlinetools ZIP 다운로드·해제
    progress(onProgress, 'downloading-sdk', 35, 'Android 명령줄 도구를 내려받는 중입니다.');
    const sdkUrl = validateAndroidDownloadUrl(ANDROID_CMDLINE_TOOLS_URL).toString();
    const sdkZip = p.join(paths.downloadsDir, 'cmdline-tools.zip');
    await downloader(sdkUrl, sdkZip, (received, total) => {
      const ratio = total && total > 0 ? received / total : 0;
      progress(onProgress, 'downloading-sdk', 35 + ratio * 10, 'Android 명령줄 도구를 내려받는 중입니다.');
    });
    const cmdlineLatest = p.join(paths.sdkDir, 'cmdline-tools', 'latest');
    rmSync(cmdlineLatest, { recursive: true, force: true });
    mkdirSync(cmdlineLatest, { recursive: true, mode: 0o700 });
    extractZipSafely(readFileSync(sdkZip), cmdlineLatest, { stripTopLevel: true });
    rmSync(sdkZip, { force: true });

    // ③ sdkmanager 패키지 설치(라이선스 동의 stdin, shell: false)
    progress(onProgress, 'installing-sdk-packages', 50, 'Android SDK 패키지를 설치하는 중입니다.');
    const sdkmanager = p.join(cmdlineLatest, 'bin', platform === 'win32' ? 'sdkmanager.bat' : 'sdkmanager');
    const childEnv: NodeJS.ProcessEnv = {
      ...env,
      JAVA_HOME: paths.jdkDir,
      ANDROID_HOME: paths.sdkDir,
      ANDROID_SDK_ROOT: paths.sdkDir,
    };
    await runner(sdkmanager, [`--sdk_root=${paths.sdkDir}`, '--licenses'], {
      timeoutMs: INSTALL_TIMEOUT_MS,
      env: childEnv,
      input: `${Array.from({ length: 40 }, () => 'y').join('\n')}\n`,
    });
    await runner(sdkmanager, [`--sdk_root=${paths.sdkDir}`, '--install', ...ANDROID_SDK_PACKAGES], {
      timeoutMs: INSTALL_TIMEOUT_MS,
      env: childEnv,
      input: `${Array.from({ length: 40 }, () => 'y').join('\n')}\n`,
    });

    // ④ app/mobile 독립 의존성 설치(데스크톱 app/node_modules 무영향)
    progress(onProgress, 'installing-capacitor', 80, '모바일 프로젝트 의존성을 설치하는 중입니다.');
    const mobileDir = p.join(options.appRoot, 'mobile');
    const npmCommand = platform === 'win32' ? 'npm.cmd' : 'npm';
    await runner(npmCommand, ['install'], {
      cwd: mobileDir,
      timeoutMs: INSTALL_TIMEOUT_MS,
      env: { ...env, JAVA_HOME: paths.jdkDir, ANDROID_HOME: paths.sdkDir },
    });

    const status = await probeAndroidToolchain({
      appRoot: options.appRoot, userDataDir: options.userDataDir,
      env: childEnv, platform, exists, runner,
    });
    const success = status.jdkInstalled && status.sdkInstalled && status.capacitorReady;
    progress(onProgress, success ? 'done' : 'failed', success ? 100 : 90,
      success ? 'Android 빌드 도구 설치가 완료되었습니다.' : '설치 후 일부 도구가 감지되지 않았습니다.');
    return status;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeAndroidBuildState(paths, { ...readAndroidBuildState(paths), lastError: message });
    progress(onProgress, 'failed', 0, message);
    throw error;
  }
}

export interface RemoveAndroidToolchainOptions {
  readonly appRoot?: string;
  readonly userDataDir: string;
  readonly platform?: NodeJS.Platform;
  readonly onProgress?: AndroidProgressFn;
}

/**
 * REQ-2: `<userDataDir>/android-toolchain/`만 안전 삭제한다.
 * 경로 경계를 검증해 시스템 SDK·외부 경로는 절대 삭제하지 않는다.
 */
export function removeAndroidToolchain(options: RemoveAndroidToolchainOptions): AndroidToolchainStatus {
  const platform = options.platform ?? process.platform;
  const paths = androidToolchainPaths(options.userDataDir, platform);
  const expectedRoot = path.resolve(options.userDataDir, 'android-toolchain');
  const target = path.resolve(paths.root);
  progress(options.onProgress, 'removing', 10, 'AI-Stro가 설치한 Android 빌드 도구를 제거하는 중입니다.');
  if (target !== expectedRoot || !target.endsWith(`${path.sep}android-toolchain`) || path.basename(target) !== 'android-toolchain') {
    throw new AndroidBuilderSecurityError('path-boundary', '도구 제거 경로가 허용 경계를 벗어났습니다.');
  }
  if (target === path.resolve(options.userDataDir) || target.length < path.resolve(options.userDataDir).length + 15) {
    throw new AndroidBuilderSecurityError('path-boundary', '도구 제거 경로 검증에 실패했습니다.');
  }
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  progress(options.onProgress, 'idle', 100, 'AI-Stro Android 빌드 도구가 제거되었습니다.');
  return {
    jdkInstalled: false,
    jdkVersion: null,
    jdkPath: null,
    sdkInstalled: false,
    sdkPath: null,
    capacitorReady: options.appRoot ? existsSync(path.resolve(options.appRoot, 'mobile', 'node_modules', '@capacitor', 'android')) : false,
    readyToBuild: false,
    estimatedDownloadMb: ESTIMATED_DOWNLOAD_MB,
    lastApkPath: null,
    lastBuiltAt: null,
    lastError: null,
  };
}

/** 디렉터리 존재 여부를 포함한 단순 목록(진단용, 테스트 미사용 시 빈 배열). */
export function listToolchainRoots(paths: AndroidToolchainPaths): string[] {
  try {
    return readdirSync(paths.root).map(name => path.join(paths.root, name));
  } catch {
    return [];
  }
}

export function toolchainDirSizeBytes(dir: string): number {
  try {
    const info = statSync(dir);
    if (!info.isDirectory()) return info.size;
    return readdirSync(dir).reduce((sum, name) => sum + toolchainDirSizeBytes(path.join(dir, name)), 0);
  } catch {
    return 0;
  }
}
