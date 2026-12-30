import { execFile } from 'node:child_process';
import {
  AndroidEmulatorSecurityError,
  assertNotEstop,
  type AndroidConnectedDevice,
  type AndroidDeviceKind,
  type CommandRunOptions,
  type CommandRunResult,
  type CommandRunner,
} from './types.js';

export const ADB_SERIAL_RE = /^[A-Za-z0-9._:-]{1,64}$/;
export const EMULATOR_SERIAL_RE = /^emulator-\d{2,6}$/;
export const ANDROID_PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
export const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
export const MAX_LOGCAT_BYTES = 128 * 1024;
export const MAX_LOGCAT_LINES = 500;
export const DEFAULT_LOGCAT_LINES = 100;
export const MAX_INPUT_COORD = 8192;
export const MAX_INPUT_TEXT_LENGTH = 256;
export const APK_INSTALL_TIMEOUT_MS = 120_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DEFAULT_MAX_BUFFER = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

export function isValidAdbSerial(serial: string): boolean {
  return typeof serial === 'string' && !serial.startsWith('-') && ADB_SERIAL_RE.test(serial);
}

export function isEmulatorSerial(serial: string): boolean {
  return typeof serial === 'string' && EMULATOR_SERIAL_RE.test(serial);
}

export function assertValidAdbSerial(serial: string): void {
  if (!isValidAdbSerial(serial)) {
    throw new AndroidEmulatorSecurityError(
      'invalid-serial',
      '유효하지 않은 adb 기기 시리얼 형식입니다.',
    );
  }
}

export function assertEmulatorSerial(serial: string): void {
  assertValidAdbSerial(serial);
  if (!isEmulatorSerial(serial)) {
    throw new AndroidEmulatorSecurityError(
      'usb-device-forbidden',
      `USB 실기기(${serial})는 에뮬레이터 전용 작업에서 제어할 수 없습니다. emulator-* 가상 기기만 허용됩니다.`,
    );
  }
}

function assertSafeExecutablePath(binPath: string, label: string): void {
  if (typeof binPath !== 'string' || !binPath.trim() || CONTROL_CHAR_RE.test(binPath)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', `${label} 실행 경로가 올바르지 않습니다.`);
  }
}

export function validateLocalApkPath(apkPath: string): string {
  if (typeof apkPath !== 'string' || !apkPath.trim() || CONTROL_CHAR_RE.test(apkPath)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'APK 경로에 제어문자나 빈 값이 포함되어 있습니다.');
  }
  const trimmed = apkPath.trim();
  if (trimmed.startsWith('-')) {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'APK 경로는 "-"로 시작할 수 없습니다.');
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.includes('..')) {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'APK 경로에 상위 디렉터리("..") 이동이 포함되어 차단되었습니다.');
  }
  if (!trimmed.toLowerCase().endsWith('.apk')) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '로컬 .apk 확장자 파일만 설치할 수 있습니다.');
  }
  return trimmed;
}

export function defaultCommandRunner(
  file: string,
  args: readonly string[],
  options: CommandRunOptions = {},
): Promise<CommandRunResult> {
  assertNotEstop(options.env ?? process.env);
  assertSafeExecutablePath(file, '명령어');

  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      [...args],
      {
        shell: false,
        encoding: 'buffer',
        windowsHide: true,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        env: options.env ? { ...options.env } : undefined,
        cwd: options.cwd,
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
          return;
        }
        const stdoutBuffer = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '');
        const stderrBuffer = Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? '');
        resolve({
          stdout: stdoutBuffer.toString('utf8'),
          stderr: stderrBuffer.toString('utf8'),
          stdoutBuffer,
        });
      },
    );

    if (options.input !== undefined) {
      child.stdin?.end(options.input);
    }
  });
}

export function parseAdbDevicesOutput(stdout: string): readonly AndroidConnectedDevice[] {
  const devices: AndroidConnectedDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) {
      continue;
    }
    const tokens = line.split(/\s+/);
    const serial = tokens[0];
    const state = tokens[1];
    if (!serial || !state || !isValidAdbSerial(serial)) {
      continue;
    }

    let model: string | undefined;
    let product: string | undefined;
    let device: string | undefined;
    for (const token of tokens.slice(2)) {
      const colonIdx = token.indexOf(':');
      if (colonIdx <= 0) continue;
      const key = token.slice(0, colonIdx);
      const val = token.slice(colonIdx + 1);
      if (!val) continue;
      if (key === 'model') model = val;
      else if (key === 'product') product = val;
      else if (key === 'device') device = val;
    }

    devices.push({
      serial,
      state,
      kind: isEmulatorSerial(serial) ? 'emulator' : 'usb-device',
      ...(model !== undefined ? { model } : {}),
      ...(product !== undefined ? { product } : {}),
      ...(device !== undefined ? { device } : {}),
    });
  }
  return devices;
}

export async function listAdbDevices(
  adbPath: string,
  runner: CommandRunner = defaultCommandRunner,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): Promise<readonly AndroidConnectedDevice[]> {
  assertNotEstop(env);
  assertSafeExecutablePath(adbPath, 'adb');
  const result = await runner(adbPath, ['devices', '-l'], { timeoutMs: 15_000, env });
  return parseAdbDevicesOutput(result.stdout);
}

export interface InstallApkParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly apkPath: string;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export interface InstallApkResult {
  readonly ok: true;
  readonly serial: string;
  readonly kind: AndroidDeviceKind;
  readonly output: string;
}

export async function installApkToDevice(params: InstallApkParams): Promise<InstallApkResult> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  assertSafeExecutablePath(params.adbPath, 'adb');
  assertValidAdbSerial(params.serial);
  const safeApkPath = validateLocalApkPath(params.apkPath);

  const runner = params.runner ?? defaultCommandRunner;
  const result = await runner(
    params.adbPath,
    ['-s', params.serial, 'install', '-r', safeApkPath],
    { timeoutMs: APK_INSTALL_TIMEOUT_MS, env },
  );
  const output = result.stdout.trim();
  if (/Failure\b/i.test(output) && !/Success\b/i.test(output)) {
    throw new Error(`APK 설치에 실패했습니다: ${output}`);
  }
  return {
    ok: true,
    serial: params.serial,
    kind: isEmulatorSerial(params.serial) ? 'emulator' : 'usb-device',
    output,
  };
}

export interface LaunchAndroidAppParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly packageName: string;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export async function launchAndroidApp(params: LaunchAndroidAppParams): Promise<{ readonly ok: true; readonly output: string }> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  assertSafeExecutablePath(params.adbPath, 'adb');
  assertValidAdbSerial(params.serial);
  if (typeof params.packageName !== 'string' || !ANDROID_PACKAGE_RE.test(params.packageName)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '유효하지 않은 Android 패키지명입니다.');
  }

  const runner = params.runner ?? defaultCommandRunner;
  const result = await runner(
    params.adbPath,
    ['-s', params.serial, 'shell', 'monkey', '-p', params.packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
    { timeoutMs: 30_000, env },
  );
  return { ok: true, output: result.stdout.trim() };
}

export interface CaptureDeviceScreenParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export interface CaptureDeviceScreenResult {
  readonly mimeType: 'image/png';
  readonly base64: string;
  readonly bytes: number;
}

export async function captureDeviceScreen(params: CaptureDeviceScreenParams): Promise<CaptureDeviceScreenResult> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  assertSafeExecutablePath(params.adbPath, 'adb');
  assertValidAdbSerial(params.serial);

  const runner = params.runner ?? defaultCommandRunner;
  const result = await runner(
    params.adbPath,
    ['-s', params.serial, 'exec-out', 'screencap', '-p'],
    { timeoutMs: 30_000, maxBuffer: MAX_SCREENSHOT_BYTES, env },
  );
  const buf = result.stdoutBuffer;
  if (buf.byteLength > MAX_SCREENSHOT_BYTES) {
    throw new Error(`스크린샷 크기가 상한(${MAX_SCREENSHOT_BYTES} bytes)을 초과했습니다.`);
  }
  if (buf.byteLength < PNG_SIGNATURE.byteLength || !buf.subarray(0, PNG_SIGNATURE.byteLength).equals(PNG_SIGNATURE)) {
    throw new Error('유효한 PNG 스크린샷 데이터가 아닙니다.');
  }
  return {
    mimeType: 'image/png',
    base64: buf.toString('base64'),
    bytes: buf.byteLength,
  };
}

export function redactLogcatSecrets(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(
      /\b(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|token)\s*([:=])\s*(?!Bearer\s+\[REDACTED\])(['"]?)[^\s'",;}{)\]]{6,}\3/gi,
      '$1$2[REDACTED]',
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
      '[REDACTED]',
    );
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  return buf.subarray(0, maxBytes).toString('utf8');
}

export interface ReadDeviceLogcatParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly lines?: number;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export async function readDeviceLogcat(params: ReadDeviceLogcatParams): Promise<string> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  assertSafeExecutablePath(params.adbPath, 'adb');
  assertValidAdbSerial(params.serial);

  const rawLines = params.lines ?? DEFAULT_LOGCAT_LINES;
  if (typeof rawLines !== 'number' || !Number.isFinite(rawLines)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'logcat 줄 수는 유효한 숫자여야 합니다.');
  }
  const cappedLines = Math.min(Math.max(Math.trunc(rawLines), 1), MAX_LOGCAT_LINES);

  const runner = params.runner ?? defaultCommandRunner;
  const result = await runner(
    params.adbPath,
    ['-s', params.serial, 'logcat', '-d', '-t', String(cappedLines)],
    { timeoutMs: 20_000, maxBuffer: MAX_LOGCAT_BYTES * 2, env },
  );
  return truncateUtf8Bytes(redactLogcatSecrets(result.stdout), MAX_LOGCAT_BYTES);
}

export interface InputEmulatorTapParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly x: number;
  readonly y: number;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export async function inputEmulatorTap(params: InputEmulatorTapParams): Promise<void> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  assertSafeExecutablePath(params.adbPath, 'adb');
  assertEmulatorSerial(params.serial);

  if (
    typeof params.x !== 'number'
    || typeof params.y !== 'number'
    || !Number.isSafeInteger(params.x)
    || !Number.isSafeInteger(params.y)
    || params.x < 0
    || params.y < 0
    || params.x > MAX_INPUT_COORD
    || params.y > MAX_INPUT_COORD
  ) {
    throw new AndroidEmulatorSecurityError(
      'invalid-argument',
      `탭 좌표(x, y)는 0~${MAX_INPUT_COORD} 범위의 정수여야 합니다.`,
    );
  }

  const runner = params.runner ?? defaultCommandRunner;
  await runner(
    params.adbPath,
    ['-s', params.serial, 'shell', 'input', 'tap', String(params.x), String(params.y)],
    { timeoutMs: 15_000, env },
  );
}

function encodeAdbShellInputText(text: string): string {
  // adb shell input text는 원격 Android sh를 거치므로 공백은 %s, 쉘 메타문자는 이스케이프한다.
  return text.replace(/([\\'"`$&|;<>*?()[\]{}!#])/g, '\\$1').replace(/ /g, '%s');
}

export interface InputEmulatorTextParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly text: string;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export async function inputEmulatorText(params: InputEmulatorTextParams): Promise<void> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  assertSafeExecutablePath(params.adbPath, 'adb');
  assertEmulatorSerial(params.serial);

  if (
    typeof params.text !== 'string'
    || params.text.length === 0
    || params.text.length > MAX_INPUT_TEXT_LENGTH
    || CONTROL_CHAR_RE.test(params.text)
  ) {
    throw new AndroidEmulatorSecurityError(
      'invalid-argument',
      `입력 텍스트는 제어문자 없는 1~${MAX_INPUT_TEXT_LENGTH}자 문자열이어야 합니다.`,
    );
  }

  const runner = params.runner ?? defaultCommandRunner;
  await runner(
    params.adbPath,
    ['-s', params.serial, 'shell', 'input', 'text', encodeAdbShellInputText(params.text)],
    { timeoutMs: 15_000, env },
  );
}

export interface DumpEmulatorUiHierarchyParams {
  readonly adbPath: string;
  readonly serial: string;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export async function dumpEmulatorUiHierarchy(params: DumpEmulatorUiHierarchyParams): Promise<string> {
  const env = params.env ?? process.env;
  assertNotEstop(env);
  assertSafeExecutablePath(params.adbPath, 'adb');
  assertEmulatorSerial(params.serial);

  const runner = params.runner ?? defaultCommandRunner;
  const result = await runner(
    params.adbPath,
    ['-s', params.serial, 'exec-out', 'uiautomator', 'dump', '/dev/tty'],
    { timeoutMs: 20_000, maxBuffer: 2 * 1024 * 1024, env },
  );
  const raw = result.stdout.trim();
  const xmlEndIdx = raw.lastIndexOf('</hierarchy>');
  if (xmlEndIdx !== -1) {
    const xmlStartIdx = raw.indexOf('<?xml');
    const start = xmlStartIdx !== -1 ? xmlStartIdx : raw.indexOf('<hierarchy');
    return raw.slice(start >= 0 ? start : 0, xmlEndIdx + '</hierarchy>'.length);
  }
  return raw;
}
