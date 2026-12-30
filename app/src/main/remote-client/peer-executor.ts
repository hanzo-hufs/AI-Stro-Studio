/**
 * TASK-686 (DEC-663 · Q-449: 3안): 원격 클라이언트 PC 로컬 실행기.
 * adb 탐지 · 티켓 APK 다운로드/SHA-256/`adb install -r` · 스테이징 파일 수신 · 승인 기반 셸.
 * 실제 기기 없이 단위 테스트할 수 있도록 실행·네트워크·경로 의존성을 주입한다.
 */
import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createWriteStream, lstatSync } from 'node:fs';
import { mkdir, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isValidAdbSerial } from '../android-emulator/adb.js';
import { childEnv } from '../chat/code-block-runner.js';
import { inside } from '../hub-watcher/workspace-path.js';
import { createDefaultTreeKiller } from '../protocol/core/process-runner.js';
import { redactSecrets } from '../shutdown/mask.js';
import {
  canAutoExecutePeerShell,
  DEFAULT_PEER_ALLOW_LEVEL,
  normalizePeerAllowLevel,
  type PeerAllowLevel,
} from '../remote-host/peer-policy.js';

export const DEFAULT_SHELL_TIMEOUT_MS = 60_000;
export const MAX_SHELL_TIMEOUT_MS = 300_000;
export const SHELL_OUTPUT_CAP_BYTES = 64 * 1024;
export const DEFAULT_MAX_STAGED_FILE_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_APK_BYTES = 256 * 1024 * 1024;
export const APK_INSTALL_TIMEOUT_MS = 120_000;
export const SAFE_APK_FILENAME_RE = /^[A-Za-z0-9._-]{1,180}\.apk$/i;
export const SAFE_PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_.]*$/;
export const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
export const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export const SIGNATURE_MISMATCH_GUIDE =
  '이미 설치된 앱과 서명이 달라 덮어쓸 수 없습니다. 기기에서 기존 앱을 삭제한 뒤 다시 설치하세요.';

const ADB_SERIAL_RE = /^[A-Za-z0-9._:-]{1,64}$/;

export interface PeerAdbDevice {
  readonly serial: string;
  readonly state: string;
  readonly model?: string;
  readonly device?: string;
  readonly transportId?: string;
}

export interface PeerStatus {
  readonly online: true;
  readonly hostname: string;
  readonly platform: string;
  readonly osRelease: string;
  readonly adbAvailable: boolean;
  readonly adbPath: string | null;
  readonly clientAllowLevel: PeerAllowLevel;
}

export interface PeerStagedFile {
  readonly relativeName: string;
  readonly bytes: number;
}

export type PeerFetchResponse = {
  readonly ok: boolean;
  readonly status: number;
  readonly body?: PeerReadableBody | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
};

export type PeerReadableBody = {
  getReader?: () => {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel?: () => Promise<void> | void;
  };
};

export type PeerFetchImpl = (url: string, init?: { signal?: AbortSignal }) => Promise<PeerFetchResponse>;

export type PeerExecFileResult = {
  readonly error: Error | null;
  readonly stdout: string;
  readonly stderr: string;
};

export type PeerExecFileImpl = (
  file: string,
  args: readonly string[],
  options: {
    readonly timeout?: number;
    readonly maxBuffer?: number;
    readonly signal?: AbortSignal;
    readonly windowsHide?: boolean;
    readonly encoding?: BufferEncoding;
    readonly cwd?: string;
  },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => { readonly kill?: (signal?: NodeJS.Signals) => boolean; readonly pid?: number };

export type PeerSpawnImpl = (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly stdio: ['pipe', 'pipe', 'pipe'];
    readonly shell: false;
    readonly windowsHide: true;
  },
) => PeerChildProcess;

export interface PeerChildProcess {
  readonly pid?: number;
  readonly stdout: { on(event: 'data' | 'error', listener: (chunk: Buffer | Error) => void): unknown };
  readonly stderr: { on(event: 'data' | 'error', listener: (chunk: Buffer | Error) => void): unknown };
  readonly stdin: { end(): void; on?(event: 'error', listener: (error: Error) => void): unknown };
  on(event: 'close' | 'error' | 'exit', listener: (...args: unknown[]) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface PeerExecutorDeps {
  readonly stagingRoot: string;
  readonly execFileImpl?: PeerExecFileImpl;
  readonly fetchImpl?: PeerFetchImpl;
  readonly spawnImpl?: PeerSpawnImpl;
  /** 셸 중단 시 자식 프로세스까지 종료한다. `spawnImpl`을 주입하면 함께 주입해야 동작한다. */
  readonly killTreeImpl?: (pid: number) => Promise<void>;
  readonly adbPathResolver?: () => Promise<string | null>;
  readonly getClientAllowLevel?: () => PeerAllowLevel | string;
  readonly hostnameImpl?: () => string;
  readonly platformImpl?: () => NodeJS.Platform;
  readonly osReleaseImpl?: () => string;
  readonly tmpDir?: string;
  readonly maxStagedFileBytes?: number;
  readonly maxApkBytes?: number;
}

export type InstallApkFromTicketInput = {
  readonly downloadUrl: string;
  readonly expectedSha256: string;
  readonly filename: string;
  readonly serial?: string;
  readonly launchPackage?: string;
};

export type InstallApkFromTicketResult =
  | { readonly ok: true; readonly output: string; readonly serial?: string; readonly launched: boolean }
  | { readonly ok: false; readonly reason: string; readonly code: InstallApkFailureCode };

export type InstallApkFailureCode =
  | 'invalid-url'
  | 'invalid-sha256'
  | 'invalid-filename'
  | 'invalid-serial'
  | 'invalid-package'
  | 'adb-unavailable'
  | 'sha256-mismatch'
  | 'signature-mismatch'
  | 'aborted'
  | 'too-large'
  | 'download-failed'
  | 'install-failed';

export type LaunchAppResult =
  | { readonly ok: true; readonly serial: string; readonly packageId: string }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly code: 'invalid-serial' | 'invalid-package' | 'adb-unavailable' | 'aborted' | 'launch-failed';
    };

export type ReceiveStagedFileInput = {
  readonly relativeName: string;
  readonly contentBase64: string;
  readonly expectedSha256?: string;
};

export type ReceiveStagedFileResult =
  | { readonly ok: true; readonly relativeName: string; readonly bytes: number; readonly sha256: string }
  | { readonly ok: false; readonly reason: string; readonly code: StagedFileFailureCode };

export type StagedFileFailureCode =
  | 'path-escape'
  | 'too-large'
  | 'invalid-base64'
  | 'sha256-mismatch'
  | 'symlink'
  | 'write-failed';

export type ExecutePeerShellInput = {
  readonly command: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly approved?: boolean;
};

export type ExecutePeerShellResult =
  | {
      readonly ok: boolean;
      readonly blocked?: false;
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly truncated: boolean;
      readonly timedOut: boolean;
      readonly aborted: boolean;
    }
  | { readonly ok: false; readonly blocked: true; readonly reason: 'not-allowed' | 'not-approved' | 'empty-command' };

export interface PeerExecutor {
  collectPeerStatus(): Promise<PeerStatus>;
  listConnectedAdbDevices(): Promise<readonly PeerAdbDevice[]>;
  installApkFromTicket(
    input: InstallApkFromTicketInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<InstallApkFromTicketResult>;
  launchApp(serial: string, packageId: string, signal?: AbortSignal): Promise<LaunchAppResult>;
  receiveStagedFile(input: ReceiveStagedFileInput): Promise<ReceiveStagedFileResult>;
  listStagedFiles(): Promise<readonly PeerStagedFile[]>;
  executePeerShellCommand(
    input: ExecutePeerShellInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ExecutePeerShellResult>;
}

function failInstall(code: InstallApkFailureCode, reason: string): InstallApkFromTicketResult {
  return { ok: false, code, reason };
}

function failStage(code: StagedFileFailureCode, reason: string): ReceiveStagedFileResult {
  return { ok: false, code, reason };
}

export function isHttpOrHttpsUrl(value: string): boolean {
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

export function isSafeApkFilename(value: unknown): value is string {
  return typeof value === 'string'
    && !value.includes('..')
    && !/[\\/]/.test(value)
    && !value.includes(':')
    && SAFE_APK_FILENAME_RE.test(value);
}

export function isSafePackageName(value: unknown): value is string {
  return typeof value === 'string' && SAFE_PACKAGE_NAME_RE.test(value) && !CONTROL_CHAR_RE.test(value);
}

export function parsePeerAdbDevicesOutput(stdout: string): readonly PeerAdbDevice[] {
  const devices: PeerAdbDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const tokens = line.split(/\s+/);
    const serial = tokens[0];
    const state = tokens[1];
    if (!serial || !state || !ADB_SERIAL_RE.test(serial) || serial.startsWith('-')) continue;
    let model: string | undefined;
    let device: string | undefined;
    let transportId: string | undefined;
    for (const token of tokens.slice(2)) {
      const colonIdx = token.indexOf(':');
      if (colonIdx <= 0) continue;
      const key = token.slice(0, colonIdx);
      const val = token.slice(colonIdx + 1);
      if (!val) continue;
      if (key === 'model') model = val;
      else if (key === 'device') device = val;
      else if (key === 'transport_id') transportId = val;
    }
    devices.push({
      serial,
      state,
      ...(model !== undefined ? { model } : {}),
      ...(device !== undefined ? { device } : {}),
      ...(transportId !== undefined ? { transportId } : {}),
    });
  }
  return devices;
}

export function isSafeRelativeName(relativeName: unknown): relativeName is string {
  if (typeof relativeName !== 'string' || relativeName.length === 0 || relativeName.length > 240) return false;
  if (CONTROL_CHAR_RE.test(relativeName) || relativeName.includes('\0') || relativeName.includes(':')) return false;
  if (path.isAbsolute(relativeName) || /^[A-Za-z]:/.test(relativeName) || /^[\\/]{2}/.test(relativeName)) return false;
  const parts = relativeName.split(/[\\/]/);
  if (parts.length === 0 || parts.some((part) => part === '' || part === '.' || part === '..' || /[. ]$/.test(part))) {
    return false;
  }
  return true;
}

export function resolveStagedPath(stagingRoot: string, relativeName: string): string | null {
  if (!isSafeRelativeName(relativeName)) return null;
  const root = path.resolve(stagingRoot);
  const resolved = path.resolve(root, relativeName);
  if (!inside(root, resolved)) return null;
  return resolved;
}

function sha256HexMatches(actualHex: string, expectedHex: string): boolean {
  const actual = Buffer.from(actualHex.toLowerCase(), 'hex');
  const expected = Buffer.from(expectedHex.toLowerCase(), 'hex');
  return actual.length === 32 && expected.length === 32 && timingSafeEqual(actual, expected);
}

function combinedOutput(stdout: string, stderr: string, error: Error | null): string {
  const extra = error?.message ?? '';
  return `${stdout}\n${stderr}\n${extra}`;
}

function looksLikeSignatureMismatch(text: string): boolean {
  return /INSTALL_FAILED_UPDATE_INCOMPATIBLE/i.test(text) || /UPDATE_INCOMPATIBLE/i.test(text);
}

const defaultExecFile: PeerExecFileImpl = (file, args, options, callback) => {
  const child = nodeExecFile(
    file,
    [...args],
    {
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: options.timeout,
      maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      signal: options.signal,
      cwd: options.cwd,
    },
    (error, stdout, stderr) => {
      callback(error, typeof stdout === 'string' ? stdout : String(stdout ?? ''), typeof stderr === 'string' ? stderr : String(stderr ?? ''));
    },
  );
  return child;
};

const defaultSpawn: PeerSpawnImpl = (command, args, options) =>
  nodeSpawn(command, [...args], options) as unknown as PeerChildProcess;

function runExecFile(
  impl: PeerExecFileImpl,
  file: string,
  args: readonly string[],
  options: Parameters<PeerExecFileImpl>[2],
): Promise<PeerExecFileResult> {
  return new Promise((resolve) => {
    try {
      impl(file, args, options, (error, stdout, stderr) => {
        resolve({ error, stdout: stdout ?? '', stderr: stderr ?? '' });
      });
    } catch (error) {
      resolve({ error: error instanceof Error ? error : new Error(String(error)), stdout: '', stderr: '' });
    }
  });
}

async function consumeBody(
  response: PeerFetchResponse,
  onChunk: (chunk: Buffer) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    throw abortError;
  }
  const reader = response.body?.getReader?.();
  if (reader) {
    try {
      for (;;) {
        if (signal?.aborted) {
          await reader.cancel?.();
          const abortError = new Error('aborted');
          abortError.name = 'AbortError';
          throw abortError;
        }
        const { done, value } = await reader.read();
        if (done) return;
        if (value) onChunk(Buffer.from(value));
      }
    } finally {
      try {
        await reader.cancel?.();
      } catch {
        // 본문 소비가 끝난 뒤의 cancel 실패는 무시한다.
      }
    }
  }
  if (typeof response.arrayBuffer === 'function') {
    const bytes = Buffer.from(await response.arrayBuffer());
    onChunk(bytes);
    return;
  }
  throw new Error('empty-body');
}

function writeStreamToFile(filePath: string, hash: { update(chunk: Buffer): void }, maxBytes: number): {
  write(chunk: Buffer): void;
  close(): Promise<void>;
  destroy(): Promise<void>;
  bytesWritten(): number;
} {
  const stream = createWriteStream(filePath);
  let bytes = 0;
  let tooLarge = false;
  return {
    write(chunk: Buffer): void {
      if (tooLarge) return;
      if (bytes + chunk.length > maxBytes) {
        tooLarge = true;
        throw Object.assign(new Error('too-large'), { code: 'too-large' });
      }
      hash.update(chunk);
      bytes += chunk.length;
      stream.write(chunk);
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        stream.end(() => resolve());
        stream.on('error', reject);
      });
    },
    destroy(): Promise<void> {
      return new Promise((resolve) => {
        stream.destroy();
        stream.once('close', () => resolve());
        setTimeout(resolve, 50).unref?.();
      });
    },
    bytesWritten: () => bytes,
  };
}

async function safeUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // 이미 없거나 잠긴 임시 파일. 설치 결과를 바꾸지 않는다.
  }
}

function capBuffer(chunks: Buffer[], maxBytes: number): { text: string; truncated: boolean } {
  const joined = Buffer.concat(chunks);
  if (joined.length <= maxBytes) return { text: joined.toString('utf8'), truncated: false };
  return { text: joined.subarray(0, maxBytes).toString('utf8'), truncated: true };
}

function decodeBase64(contentBase64: string): Buffer | null {
  if (typeof contentBase64 !== 'string') return null;
  if (contentBase64.length === 0) return Buffer.alloc(0);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(contentBase64) || contentBase64.length % 4 !== 0) return null;
  const decoded = Buffer.from(contentBase64, 'base64');
  if (decoded.toString('base64') !== contentBase64) return null;
  return decoded;
}

function existingIsSymlink(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

export function createPeerExecutor(deps: PeerExecutorDeps): PeerExecutor {
  const execFileImpl = deps.execFileImpl ?? defaultExecFile;
  const fetchImpl: PeerFetchImpl = deps.fetchImpl
    ?? ((url, init) => fetch(url, init) as Promise<PeerFetchResponse>);
  const spawnImpl = deps.spawnImpl ?? defaultSpawn;
  // 가짜 spawn의 PID를 실제 taskkill에 넘기지 않는다.
  const killTree = deps.killTreeImpl ?? (deps.spawnImpl ? undefined : createDefaultTreeKiller(process.platform));
  const stagingRoot = path.resolve(deps.stagingRoot);
  const tmpDir = deps.tmpDir ?? os.tmpdir();
  const maxStagedFileBytes = deps.maxStagedFileBytes ?? DEFAULT_MAX_STAGED_FILE_BYTES;
  const maxApkBytes = deps.maxApkBytes ?? DEFAULT_MAX_APK_BYTES;
  const platform = deps.platformImpl ?? (() => process.platform);

  function clientAllowLevel(): PeerAllowLevel {
    return normalizePeerAllowLevel(deps.getClientAllowLevel?.() ?? DEFAULT_PEER_ALLOW_LEVEL);
  }

  async function resolveAdbPath(): Promise<string | null> {
    if (deps.adbPathResolver) return deps.adbPathResolver();
    const envPath = process.env.AISTRO_ANDROID_ADB_PATH?.trim();
    return envPath && envPath.length > 0 ? envPath : 'adb';
  }

  async function probeAdb(adbPath: string | null): Promise<boolean> {
    if (!adbPath) return false;
    const result = await runExecFile(execFileImpl, adbPath, ['version'], { timeout: 8_000, windowsHide: true, encoding: 'utf8' });
    return result.error === null;
  }

  async function collectPeerStatus(): Promise<PeerStatus> {
    let hostname = 'unknown';
    try {
      hostname = deps.hostnameImpl?.() ?? os.hostname();
    } catch {
      hostname = 'unknown';
    }
    const adbPath = await resolveAdbPath();
    const adbAvailable = await probeAdb(adbPath);
    return {
      online: true,
      hostname,
      platform: platform(),
      osRelease: deps.osReleaseImpl?.() ?? os.release(),
      adbAvailable,
      adbPath: adbAvailable ? adbPath : null,
      clientAllowLevel: clientAllowLevel(),
    };
  }

  async function listConnectedAdbDevices(): Promise<readonly PeerAdbDevice[]> {
    const adbPath = await resolveAdbPath();
    if (!adbPath) return [];
    const result = await runExecFile(execFileImpl, adbPath, ['devices', '-l'], { timeout: 15_000, windowsHide: true, encoding: 'utf8' });
    if (result.error) return [];
    return parsePeerAdbDevicesOutput(result.stdout);
  }

  async function runLaunch(adbPath: string, serial: string | undefined, packageId: string, signal?: AbortSignal): Promise<boolean> {
    const result = await runExecFile(execFileImpl, adbPath, [
      ...(serial ? ['-s', serial] : []),
      'shell', 'monkey', '-p', packageId, '-c', 'android.intent.category.LAUNCHER', '1',
    ], { timeout: 30_000, signal, windowsHide: true, encoding: 'utf8' });
    return result.error === null && !/No activities found|monkey aborted/i.test(`${result.stdout}\n${result.stderr}`);
  }

  async function launchApp(serial: string, packageId: string, signal?: AbortSignal): Promise<LaunchAppResult> {
    const fail = (code: Extract<LaunchAppResult, { ok: false }>['code'], reason: string): LaunchAppResult => ({ ok: false, code, reason });
    if (signal?.aborted) return fail('aborted', '앱 실행이 중단되었습니다.');
    if (!isValidAdbSerial(serial)) return fail('invalid-serial', '유효하지 않은 adb 기기 시리얼입니다.');
    if (!isSafePackageName(packageId)) return fail('invalid-package', '유효하지 않은 Android 패키지명입니다.');
    const adbPath = await resolveAdbPath();
    if (!adbPath || !await probeAdb(adbPath)) return fail('adb-unavailable', 'adb를 실행할 수 없습니다.');
    const launched = await runLaunch(adbPath, serial, packageId, signal);
    if (signal?.aborted) return fail('aborted', '앱 실행이 중단되었습니다.');
    return launched ? { ok: true, serial, packageId } : fail('launch-failed', '앱 실행에 실패했습니다.');
  }

  async function installApkFromTicket(
    input: InstallApkFromTicketInput,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<InstallApkFromTicketResult> {
    const signal = options.signal;
    if (signal?.aborted) return failInstall('aborted', '다운로드가 중단되었습니다.');
    if (!isHttpOrHttpsUrl(input.downloadUrl)) return failInstall('invalid-url', 'http(s) 다운로드 URL만 허용됩니다.');
    if (!isSha256Hex(input.expectedSha256)) return failInstall('invalid-sha256', 'SHA-256은 64자 16진수여야 합니다.');
    if (!isSafeApkFilename(input.filename)) return failInstall('invalid-filename', '안전한 .apk 파일명만 허용됩니다.');
    if (input.serial !== undefined && !isValidAdbSerial(input.serial)) {
      return failInstall('invalid-serial', '유효하지 않은 adb 기기 시리얼입니다.');
    }
    if (input.launchPackage !== undefined && !isSafePackageName(input.launchPackage)) {
      return failInstall('invalid-package', '유효하지 않은 Android 패키지명입니다.');
    }
    const adbPath = await resolveAdbPath();
    if (!adbPath) return failInstall('adb-unavailable', 'adb를 찾을 수 없습니다.');
    const adbOk = await probeAdb(adbPath);
    if (!adbOk) return failInstall('adb-unavailable', 'adb를 실행할 수 없습니다.');

    const tempPath = path.join(tmpDir, `aistro-peer-${randomBytes(8).toString('hex')}.apk`);
    const hash = createHash('sha256');
    const writer = writeStreamToFile(tempPath, hash, maxApkBytes);
    try {
      const response = await fetchImpl(input.downloadUrl, { signal });
      if (!response.ok) return failInstall('download-failed', `APK 다운로드가 실패했습니다 (HTTP ${response.status}).`);
      await consumeBody(response, (chunk) => writer.write(chunk), signal);
      await writer.close();
      const digest = hash.digest('hex');
      if (!sha256HexMatches(digest, input.expectedSha256)) {
        return failInstall('sha256-mismatch', '다운로드한 APK의 SHA-256 무결성 검증에 실패했습니다. 임시 파일을 삭제했습니다.');
      }
      const installArgs = input.serial
        ? ['-s', input.serial, 'install', '-r', tempPath]
        : ['install', '-r', tempPath];
      const installed = await runExecFile(execFileImpl, adbPath, installArgs, {
        timeout: APK_INSTALL_TIMEOUT_MS,
        signal,
        windowsHide: true,
        encoding: 'utf8',
      });
      const output = combinedOutput(installed.stdout, installed.stderr, installed.error);
      if (signal?.aborted) return failInstall('aborted', '설치가 중단되었습니다.');
      if (looksLikeSignatureMismatch(output)) {
        return failInstall('signature-mismatch', SIGNATURE_MISMATCH_GUIDE);
      }
      if (installed.error || /Failure\b/i.test(output)) {
        return failInstall('install-failed', 'APK 설치에 실패했습니다.');
      }
      const launched = input.launchPackage
        ? await runLaunch(adbPath, input.serial, input.launchPackage, signal)
        : false;
      return {
        ok: true,
        output: installed.stdout.trim(),
        ...(input.serial !== undefined ? { serial: input.serial } : {}),
        launched,
      };
    } catch (error) {
      const code = (error as { code?: string; name?: string } | null)?.code
        ?? (error as { name?: string } | null)?.name;
      if (code === 'too-large') return failInstall('too-large', 'APK 크기가 상한을 초과했습니다.');
      if (code === 'AbortError' || signal?.aborted) return failInstall('aborted', '다운로드가 중단되었습니다.');
      return failInstall('download-failed', 'APK 다운로드에 실패했습니다.');
    } finally {
      await writer.destroy();
      await safeUnlink(tempPath);
    }
  }

  /** 폴더(없으면 가장 가까운 기존 상위 폴더)의 실제 경로가 스테이징 폴더 안인지 확인한다. 중간 폴더의 링크·정션도 잡는다. */
  async function staysInStaging(dir: string): Promise<boolean> {
    let current = dir;
    while (current === stagingRoot || inside(stagingRoot, current)) {
      try {
        const [realRoot, real] = await Promise.all([realpath(stagingRoot), realpath(current)]);
        return real === realRoot || inside(realRoot, real);
      } catch (error) {
        // 아직 없는 폴더만 상위로 올라간다. 끊긴 링크·권한 오류는 거부한다.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || existingIsSymlink(current)) return false;
        current = path.dirname(current);
      }
    }
    return true;
  }

  async function receiveStagedFile(input: ReceiveStagedFileInput): Promise<ReceiveStagedFileResult> {
    const resolved = resolveStagedPath(stagingRoot, input.relativeName);
    if (resolved === null) {
      return failStage('path-escape', '스테이징 폴더 바깥으로 나가는 경로는 허용되지 않습니다.');
    }
    if (existingIsSymlink(stagingRoot) || existingIsSymlink(resolved) || !await staysInStaging(path.dirname(resolved))) {
      return failStage('symlink', '심볼릭 링크를 통한 경로 탈출은 허용되지 않습니다.');
    }
    const decoded = decodeBase64(input.contentBase64);
    if (decoded === null) return failStage('invalid-base64', 'Base64 내용이 올바르지 않습니다.');
    if (decoded.length > maxStagedFileBytes) {
      return failStage('too-large', `스테이징 파일 크기가 상한(${maxStagedFileBytes} bytes)을 초과합니다.`);
    }
    const digest = createHash('sha256').update(decoded).digest('hex');
    if (input.expectedSha256 !== undefined) {
      if (!isSha256Hex(input.expectedSha256) || !sha256HexMatches(digest, input.expectedSha256)) {
        return failStage('sha256-mismatch', '스테이징 파일 SHA-256 무결성 검증에 실패했습니다.');
      }
    }
    try {
      await mkdir(path.dirname(resolved), { recursive: true });
      if (existingIsSymlink(resolved) || !await staysInStaging(path.dirname(resolved))) {
        return failStage('symlink', '심볼릭 링크를 통한 경로 탈출은 허용되지 않습니다.');
      }
      await writeFile(resolved, decoded);
    } catch {
      return failStage('write-failed', '스테이징 파일을 저장하지 못했습니다.');
    }
    return { ok: true, relativeName: input.relativeName.replace(/\\/g, '/'), bytes: decoded.length, sha256: digest };
  }

  async function listStagedFiles(): Promise<readonly PeerStagedFile[]> {
    const files: PeerStagedFile[] = [];
    async function walk(dir: string, prefix: string): Promise<void> {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' });
      } catch {
        return;
      }
      for (const entry of entries) {
        const name = String(entry.name);
        const rel = prefix ? `${prefix}/${name}` : name;
        const full = path.join(dir, name);
        if (!inside(stagingRoot, full) && full !== stagingRoot) continue;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          await walk(full, rel);
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const info = lstatSync(full);
          if (info.isSymbolicLink() || !info.isFile()) continue;
          files.push({ relativeName: rel, bytes: info.size });
        } catch {
          continue;
        }
      }
    }
    await walk(stagingRoot, '');
    return files;
  }

  async function executePeerShellCommand(
    input: ExecutePeerShellInput,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ExecutePeerShellResult> {
    const allowLevel = clientAllowLevel();
    if (allowLevel !== 'full-with-approval' && allowLevel !== 'full-auto') {
      return { ok: false, blocked: true, reason: 'not-allowed' };
    }
    if (input.approved !== true && !(allowLevel === 'full-auto' && canAutoExecutePeerShell(input.command, input.cwd))) {
      return { ok: false, blocked: true, reason: 'not-approved' };
    }
    if (typeof input.command !== 'string' || input.command.trim() === '' || CONTROL_CHAR_RE.test(input.command)) {
      return { ok: false, blocked: true, reason: 'empty-command' };
    }
    if (options.signal?.aborted) {
      return { ok: false, exitCode: null, stdout: '', stderr: '', truncated: false, timedOut: false, aborted: true };
    }
    const requestedTimeout = input.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
    const timeoutMs = Math.min(Math.max(Number.isFinite(requestedTimeout) ? requestedTimeout : DEFAULT_SHELL_TIMEOUT_MS, 1), MAX_SHELL_TIMEOUT_MS);
    const plat = platform();
    const command = plat === 'win32' ? (process.env.ComSpec?.trim() || 'cmd.exe') : '/bin/sh';
    const args = plat === 'win32' ? ['/d', '/s', '/c', input.command] : ['-c', input.command];
    const cwd = typeof input.cwd === 'string' && input.cwd.trim() !== '' && !CONTROL_CHAR_RE.test(input.cwd)
      ? input.cwd
      : undefined;

    let child: PeerChildProcess;
    try {
      child = spawnImpl(command, args, {
        cwd,
        env: childEnv(process.env, plat),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
    } catch {
      return {
        ok: false,
        exitCode: null,
        stdout: '',
        stderr: 'spawn-failed',
        truncated: false,
        timedOut: false,
        aborted: false,
      };
    }

    return await new Promise<ExecutePeerShellResult>((resolve) => {
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let truncated = false;
      let timedOut = false;
      let aborted = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const take = (chunk: Buffer | Error, target: Buffer[], used: { n: number }): void => {
        if (!Buffer.isBuffer(chunk)) return;
        const remaining = SHELL_OUTPUT_CAP_BYTES - used.n;
        if (remaining <= 0) {
          truncated = true;
          return;
        }
        if (chunk.length > remaining) {
          target.push(chunk.subarray(0, remaining));
          used.n += remaining;
          truncated = true;
          return;
        }
        target.push(chunk);
        used.n += chunk.length;
      };

      const stdoutUsed = { n: 0 };
      const stderrUsed = { n: 0 };

      const finish = (exitCode: number | null): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        const stdout = capBuffer(stdoutChunks, SHELL_OUTPUT_CAP_BYTES);
        const stderr = capBuffer(stderrChunks, SHELL_OUTPUT_CAP_BYTES);
        resolve({
          ok: !timedOut && !aborted && exitCode === 0,
          exitCode,
          stdout: redactSecrets(stdout.text),
          stderr: redactSecrets(stderr.text),
          truncated: truncated || stdout.truncated || stderr.truncated,
          timedOut,
          aborted: aborted && !timedOut,
        });
      };

      const killChild = (): void => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 이미 종료됨.
        }
      };

      // Windows의 child.kill은 cmd.exe만 끝낸다. 부모가 살아 있을 때 트리를 먼저 종료한다.
      const stopChild = (): void => {
        const done = (): void => {
          killChild();
          setTimeout(() => finish(null), 50).unref?.();
        };
        if (killTree && child.pid !== undefined) void killTree(child.pid).then(done, done);
        else done();
      };

      const onAbort = (): void => {
        aborted = true;
        stopChild();
      };

      const onTimeout = (): void => {
        timedOut = true;
        stopChild();
      };

      timer = setTimeout(onTimeout, timeoutMs);
      timer.unref?.();
      if (options.signal) {
        if (options.signal.aborted) {
          onAbort();
        } else {
          options.signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      child.stdout.on('data', (chunk) => take(chunk as Buffer, stdoutChunks, stdoutUsed));
      child.stderr.on('data', (chunk) => take(chunk as Buffer, stderrChunks, stderrUsed));
      child.stdout.on('error', () => undefined);
      child.stderr.on('error', () => undefined);
      child.stdin.on?.('error', () => undefined);
      try {
        child.stdin.end();
      } catch {
        // stdin이 이미 닫힘.
      }
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(typeof code === 'number' ? code : null));
      child.on('exit', (code) => {
        if (typeof code === 'number') finish(code);
      });
    });
  }

  return {
    collectPeerStatus,
    listConnectedAdbDevices,
    installApkFromTicket,
    launchApp,
    receiveStagedFile,
    listStagedFiles,
    executePeerShellCommand,
  };
}
