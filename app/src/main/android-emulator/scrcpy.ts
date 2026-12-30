/**
 * TASK-521 REQ-1: scrcpy-server 60fps H.264 실시간 스트리밍·제어 엔진 및 선택 다운로드.
 * 외부 npm 의존성 0 — Node 내장 모듈만 사용하며 모든 외부 명령은 shell: false로 실행한다.
 * 사용자 클릭 UI 전용이며 AI MCP 서버에서는 절대 호출하지 않는다.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {
  CONTROL_CHAR_RE,
  assertValidAdbSerial,
  captureDeviceScreen,
  defaultCommandRunner,
} from './adb.js';
import {
  AndroidEmulatorSecurityError,
  assertNotEstop,
  type CommandRunner,
} from './types.js';

export const SCRCPY_SERVER_VERSION = '3.1';
export const SCRCPY_SERVER_FILENAME = `scrcpy-server-v${SCRCPY_SERVER_VERSION}`;
export const SCRCPY_SERVER_DOWNLOAD_URL =
  `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_SERVER_VERSION}/${SCRCPY_SERVER_FILENAME}`;
export const SCRCPY_DOWNLOAD_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

export const SCRCPY_MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024;
export const SCRCPY_MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const SCRCPY_MAX_TEXT_LENGTH = 256;

export const ANDROID_KEYCODE_HOME = 3;
export const ANDROID_KEYCODE_BACK = 4;
export const ANDROID_KEYCODE_POWER = 26;
export const ANDROID_KEYCODE_APP_SWITCH = 187;

export const SCRCPY_CONTROL_TYPE_INJECT_KEYCODE = 0;
export const SCRCPY_CONTROL_TYPE_INJECT_TEXT = 1;
export const SCRCPY_CONTROL_TYPE_INJECT_TOUCH_EVENT = 2;
export const SCRCPY_CONTROL_TYPE_INJECT_SCROLL_EVENT = 3;
export const SCRCPY_CONTROL_TYPE_ROTATE_DEVICE = 11;

const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const DEVICE_NAME_BYTES = 64;
const CODEC_META_BYTES = 12;
const FRAME_HEADER_BYTES = 12;
const MAX_VIDEO_DIMENSION = 16_384;
const DEFAULT_MAX_SIZE = 1080;
const DEFAULT_MAX_FPS = 60;
const DEFAULT_BIT_RATE = 8_000_000;
const REMOTE_SERVER_PATH = '/data/local/tmp/scrcpy-server.jar';

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|\[?fe80:|\[?fc|\[?fd)/i;

const FLAG_CONFIG = 1n << 63n;
const FLAG_KEYFRAME = 1n << 62n;
const PTS_MASK = (1n << 62n) - 1n;
const POINTER_ID_GENERIC_FINGER = -1n;

export interface ScrcpyServerStatus {
  readonly installed: boolean;
  readonly version: string;
  readonly serverPath: string | null;
  readonly fileSizeBytes: number;
}

export type ScrcpyFileDownloader = (
  url: string,
  destFile: string,
  options?: { readonly maxBytes?: number; readonly timeoutMs?: number },
) => Promise<void>;

export interface InstallScrcpyServerParams {
  readonly userDataDir: string;
  readonly downloader?: ScrcpyFileDownloader;
  readonly expectedSha256?: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
}

export type ScrcpyVideoFrameKind = 'config' | 'keyframe' | 'delta' | 'png-fallback';

export interface ScrcpyVideoFrame {
  readonly kind: ScrcpyVideoFrameKind;
  readonly ptsUs: number;
  readonly width: number;
  readonly height: number;
  readonly dataBase64: string;
}

export interface ScrcpyCodecMeta {
  readonly deviceName: string;
  readonly codecId: number;
  readonly width: number;
  readonly height: number;
}

export interface ScrcpyVideoStreamParserOptions {
  readonly onCodecMeta?: (meta: ScrcpyCodecMeta) => void;
  readonly onFrame: (frame: ScrcpyVideoFrame) => void;
  readonly expectDummyByte?: boolean;
  readonly maxFrameBytes?: number;
}

export interface ScrcpyVideoStreamParser {
  push(chunk: Buffer): void;
  reset(): void;
}

export type ScrcpyControlInput =
  | {
      readonly type: 'touch';
      readonly action: 'down' | 'move' | 'up';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: 'scroll';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly hScroll: number;
      readonly vScroll: number;
    }
  | {
      readonly type: 'keycode';
      readonly action: 'down' | 'up';
      readonly keycode: number;
      readonly metaState?: number;
    }
  | {
      readonly type: 'text';
      readonly text: string;
    }
  | {
      readonly type: 'rotate';
    };

export interface ScrcpySpawnedProcess {
  readonly pid?: number;
  readonly kill: (signal?: NodeJS.Signals | number) => boolean;
  readonly on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

export type ScrcpyProcessSpawner = (
  file: string,
  args: readonly string[],
  options?: { readonly env?: Readonly<NodeJS.ProcessEnv> },
) => ScrcpySpawnedProcess;

export type ScrcpyMirrorStatus = 'idle' | 'starting' | 'streaming' | 'fallback' | 'stopped' | 'error';

export interface ScrcpyMirrorSessionState {
  readonly status: ScrcpyMirrorStatus;
  readonly serial: string;
  readonly port?: number;
  readonly message?: string;
}

export interface ScrcpyMirrorSessionOptions {
  readonly serial: string;
  readonly adbPath: string;
  readonly serverPath: string;
  readonly maxSize?: number;
  readonly maxFps?: number;
  readonly bitRate?: number;
  readonly onFrame: (frame: ScrcpyVideoFrame) => void;
  readonly onState?: (state: ScrcpyMirrorSessionState) => void;
  readonly onCodecMeta?: (meta: ScrcpyCodecMeta) => void;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly runner?: CommandRunner;
  readonly spawner?: ScrcpyProcessSpawner;
  readonly tcpHost?: string;
  readonly tcpPort?: number;
  readonly connectTimeoutMs?: number;
  readonly connectRetries?: number;
  readonly connectRetryDelayMs?: number;
}

export interface ScrcpyMirrorSession {
  start(): Promise<{ readonly port: number; readonly scid: string }>;
  sendControl(input: ScrcpyControlInput): void;
  stop(): Promise<void>;
  isRunning(): boolean;
}

function getPathApi(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

function assertSafePathArg(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim() || CONTROL_CHAR_RE.test(value)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', `${label} 경로가 올바르지 않습니다.`);
  }
  const trimmed = value.trim();
  if (trimmed.split(/[\\/]+/).includes('..')) {
    throw new AndroidEmulatorSecurityError('invalid-argument', `${label} 경로에 상위 디렉터리("..") 이동이 포함되어 차단되었습니다.`);
  }
  return trimmed;
}

/** scrcpy-server 다운로드 URL을 매 홉 검증한다(HTTPS 전용 · 화이트리스트 · 사설망/자격 증명 차단). */
export function validateScrcpyDownloadUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'scrcpy 다운로드 URL 형식이 올바르지 않습니다.');
  }
  if (url.protocol !== 'https:') {
    throw new AndroidEmulatorSecurityError('invalid-argument', 'HTTPS가 아닌 scrcpy 다운로드 URL은 허용되지 않습니다.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new AndroidEmulatorSecurityError('invalid-argument', '자격 증명이 포함된 다운로드 URL은 허용되지 않습니다.');
  }
  if (url.port !== '' && url.port !== '443') {
    throw new AndroidEmulatorSecurityError('invalid-argument', '기본 HTTPS 포트가 아닌 다운로드 URL은 허용되지 않습니다.');
  }
  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOST_RE.test(host)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '사설망/로컬 호스트로의 다운로드는 차단되었습니다.');
  }
  if (!SCRCPY_DOWNLOAD_ALLOWED_HOSTS.has(host)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', `허용되지 않은 scrcpy 다운로드 호스트입니다: ${host}`);
  }
  return url;
}

export function resolveScrcpyServerPath(
  userDataDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const safeDir = assertSafePathArg(userDataDir, 'userDataDir');
  const p = getPathApi(platform);
  return p.join(safeDir, 'android-toolchain', 'scrcpy', SCRCPY_SERVER_FILENAME);
}

export function probeScrcpyServer(
  userDataDir: string,
  platform: NodeJS.Platform = process.platform,
): ScrcpyServerStatus {
  if (typeof userDataDir !== 'string' || !userDataDir.trim() || CONTROL_CHAR_RE.test(userDataDir)) {
    return { installed: false, version: SCRCPY_SERVER_VERSION, serverPath: null, fileSizeBytes: 0 };
  }
  const serverPath = resolveScrcpyServerPath(userDataDir, platform);
  if (!existsSync(serverPath)) {
    return { installed: false, version: SCRCPY_SERVER_VERSION, serverPath: null, fileSizeBytes: 0 };
  }
  try {
    const info = statSync(serverPath);
    if (!info.isFile() || info.size <= 0) {
      return { installed: false, version: SCRCPY_SERVER_VERSION, serverPath: null, fileSizeBytes: 0 };
    }
    return {
      installed: true,
      version: SCRCPY_SERVER_VERSION,
      serverPath,
      fileSizeBytes: info.size,
    };
  } catch {
    return { installed: false, version: SCRCPY_SERVER_VERSION, serverPath: null, fileSizeBytes: 0 };
  }
}

/** 공식 GitHub Releases 화이트리스트 HTTPS 다운로더(리다이렉트 매 홉 재검증 · 최대 2MB 상한). */
export const defaultScrcpyDownloader: ScrcpyFileDownloader = async (url, destFile, options) => {
  const maxBytes = options?.maxBytes ?? SCRCPY_MAX_DOWNLOAD_BYTES;
  const timeoutMs = options?.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  let current = validateScrcpyDownloadUrl(url);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const redirectTarget = await new Promise<string | null>((resolve, reject) => {
      const req = https.get(current, { timeout: timeoutMs }, (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && typeof res.headers.location === 'string') {
          res.resume();
          resolve(res.headers.location);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`scrcpy-server 다운로드 실패 HTTP ${status}`));
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.destroy();
          reject(new AndroidEmulatorSecurityError('invalid-argument', `다운로드 크기가 상한(${maxBytes} bytes)을 초과했습니다.`));
          return;
        }
        let received = 0;
        const out = createWriteStream(destFile, { mode: 0o600 });
        let settled = false;
        const fail = (error: Error) => {
          if (settled) return;
          settled = true;
          res.destroy();
          out.destroy();
          reject(error);
        };
        res.on('data', (chunk: Buffer) => {
          received += chunk.byteLength;
          if (received > maxBytes) {
            fail(new AndroidEmulatorSecurityError('invalid-argument', `다운로드 크기가 상한(${maxBytes} bytes)을 초과했습니다.`));
          }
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
      req.on('timeout', () => { req.destroy(new Error('scrcpy-server 다운로드 시간 초과')); });
      req.on('error', reject);
    });
    if (redirectTarget === null) return;
    const next = new URL(redirectTarget, current).toString();
    current = validateScrcpyDownloadUrl(next);
  }
  throw new AndroidEmulatorSecurityError('invalid-argument', '리다이렉트 횟수 초과로 다운로드를 중단했습니다.');
};

export async function installScrcpyServer(params: InstallScrcpyServerParams): Promise<ScrcpyServerStatus> {
  const env = params.env ?? process.env;
  assertNotEstop(env);

  const platform = params.platform ?? process.platform;
  const serverPath = resolveScrcpyServerPath(params.userDataDir, platform);
  const p = getPathApi(platform);
  const targetDir = p.dirname(serverPath);
  const validatedUrl = validateScrcpyDownloadUrl(SCRCPY_SERVER_DOWNLOAD_URL).toString();
  const downloader = params.downloader ?? defaultScrcpyDownloader;

  mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const tmpFile = `${serverPath}.${randomUUID()}.tmp`;

  try {
    await downloader(validatedUrl, tmpFile, { maxBytes: SCRCPY_MAX_DOWNLOAD_BYTES, timeoutMs: DOWNLOAD_TIMEOUT_MS });
    const stat = statSync(tmpFile);
    if (!stat.isFile() || stat.size <= 0 || stat.size > SCRCPY_MAX_DOWNLOAD_BYTES) {
      throw new AndroidEmulatorSecurityError(
        'invalid-argument',
        `다운로드된 scrcpy-server 크기가 허용 범위(1~${SCRCPY_MAX_DOWNLOAD_BYTES} bytes)를 벗어났습니다.`,
      );
    }
    if (params.expectedSha256) {
      const actualSha256 = createHash('sha256').update(readFileSync(tmpFile)).digest('hex');
      if (actualSha256.toLowerCase() !== params.expectedSha256.trim().toLowerCase()) {
        throw new AndroidEmulatorSecurityError('invalid-argument', 'scrcpy-server SHA-256 무결성 검증에 실패했습니다.');
      }
    }
    rmSync(serverPath, { force: true });
    renameSync(tmpFile, serverPath);
  } catch (error) {
    rmSync(tmpFile, { force: true });
    throw error;
  }

  return probeScrcpyServer(params.userDataDir, platform);
}

// ── H.264 비디오 스트림 프레이머 ───────────────────────────────────────────────────────

/**
 * scrcpy v3 raw H.264 비디오 스트림 파서.
 * 순서: [옵션 1B dummy] → 64B deviceName → 12B codecMeta(codecId, width, height) →
 * 반복 [12B header(uint64 BE ptsAndFlags, uint32 BE payloadSize) + payload].
 */
export function createScrcpyVideoStreamParser(options: ScrcpyVideoStreamParserOptions): ScrcpyVideoStreamParser {
  const expectDummyByte = options.expectDummyByte ?? true;
  const maxFrameBytes = options.maxFrameBytes ?? SCRCPY_MAX_FRAME_BYTES;

  type ParserStage = 'dummy' | 'device-meta' | 'codec-meta' | 'frame-header' | 'frame-payload';
  let stage: ParserStage = expectDummyByte ? 'dummy' : 'device-meta';
  let buffer: Buffer = Buffer.alloc(0);
  let deviceName = '';
  let width = 0;
  let height = 0;
  let pendingPtsUs = 0;
  let pendingKind: ScrcpyVideoFrameKind = 'delta';
  let pendingSize = 0;

  function consume(bytes: number): Buffer {
    const slice = buffer.subarray(0, bytes);
    buffer = buffer.subarray(bytes);
    return slice;
  }

  function reset(): void {
    stage = expectDummyByte ? 'dummy' : 'device-meta';
    buffer = Buffer.alloc(0);
    deviceName = '';
    width = 0;
    height = 0;
    pendingPtsUs = 0;
    pendingKind = 'delta';
    pendingSize = 0;
  }

  function push(chunk: Buffer): void {
    if (chunk.byteLength === 0) return;
    buffer = buffer.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk]);

    while (true) {
      if (stage === 'dummy') {
        if (buffer.byteLength < 1) return;
        consume(1);
        stage = 'device-meta';
      } else if (stage === 'device-meta') {
        if (buffer.byteLength < DEVICE_NAME_BYTES) return;
        const raw = consume(DEVICE_NAME_BYTES);
        const nullIdx = raw.indexOf(0);
        deviceName = (nullIdx >= 0 ? raw.subarray(0, nullIdx) : raw).toString('utf8').trim();
        stage = 'codec-meta';
      } else if (stage === 'codec-meta') {
        if (buffer.byteLength < CODEC_META_BYTES) return;
        const raw = consume(CODEC_META_BYTES);
        const codecId = raw.readUInt32BE(0);
        width = raw.readUInt32BE(4);
        height = raw.readUInt32BE(8);
        if (width === 0 || height === 0 || width > MAX_VIDEO_DIMENSION || height > MAX_VIDEO_DIMENSION) {
          reset();
          throw new Error(`비정상 비디오 해상도(${width}x${height})가 수신되어 스트림을 중단했습니다.`);
        }
        options.onCodecMeta?.({ deviceName, codecId, width, height });
        stage = 'frame-header';
      } else if (stage === 'frame-header') {
        if (buffer.byteLength < FRAME_HEADER_BYTES) return;
        const raw = consume(FRAME_HEADER_BYTES);
        const ptsAndFlags = raw.readBigUInt64BE(0);
        const payloadSize = raw.readUInt32BE(8);
        if (payloadSize === 0 || payloadSize > maxFrameBytes) {
          reset();
          throw new Error(`비정상 비디오 프레임 크기(${payloadSize} bytes, 상한 ${maxFrameBytes})가 수신되었습니다.`);
        }
        const isConfig = (ptsAndFlags & FLAG_CONFIG) !== 0n;
        const isKeyframe = (ptsAndFlags & FLAG_KEYFRAME) !== 0n;
        pendingPtsUs = Number(ptsAndFlags & PTS_MASK);
        pendingKind = isConfig ? 'config' : isKeyframe ? 'keyframe' : 'delta';
        pendingSize = payloadSize;
        stage = 'frame-payload';
      } else {
        if (buffer.byteLength < pendingSize) return;
        const payload = consume(pendingSize);
        const frame: ScrcpyVideoFrame = {
          kind: pendingKind,
          ptsUs: pendingPtsUs,
          width,
          height,
          dataBase64: payload.toString('base64'),
        };
        stage = 'frame-header';
        options.onFrame(frame);
      }
    }
  }

  return { push, reset };
}

// ── scrcpy v3 제어 패킷 바이너리 인코더 ────────────────────────────────────────────────

function assertPositiveUInt16(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 65_535) {
    throw new AndroidEmulatorSecurityError('invalid-argument', `${label}은(는) 1~65535 범위의 숫자여야 합니다.`);
  }
  return Math.round(value);
}

function clampCoord(value: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', `${label} 좌표는 유한한 숫자여야 합니다.`);
  }
  return Math.min(Math.max(Math.round(value), 0), max);
}

function encodeFixedPointI16(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AndroidEmulatorSecurityError('invalid-argument', '스크롤 값은 유한한 숫자여야 합니다.');
  }
  const clamped = Math.min(Math.max(value, -1), 1);
  return Math.max(-0x8000, Math.min(0x7fff, Math.round(clamped * 0x7fff)));
}

/** scrcpy v3 제어 메시지를 Big-Endian 바이너리 버퍼로 인코딩한다. */
export function encodeScrcpyControlMessage(input: ScrcpyControlInput): Buffer {
  switch (input.type) {
    case 'keycode': {
      if (typeof input.keycode !== 'number' || !Number.isSafeInteger(input.keycode) || input.keycode < 0 || input.keycode > 1000) {
        throw new AndroidEmulatorSecurityError('invalid-argument', 'Android keycode는 0~1000 범위의 정수여야 합니다.');
      }
      const metaState = input.metaState ?? 0;
      if (!Number.isSafeInteger(metaState) || metaState < 0) {
        throw new AndroidEmulatorSecurityError('invalid-argument', 'metaState는 0 이상의 정수여야 합니다.');
      }
      const buf = Buffer.alloc(14);
      buf.writeUInt8(SCRCPY_CONTROL_TYPE_INJECT_KEYCODE, 0);
      buf.writeUInt8(input.action === 'down' ? 0 : 1, 1);
      buf.writeUInt32BE(input.keycode, 2);
      buf.writeUInt32BE(0, 6);
      buf.writeUInt32BE(metaState >>> 0, 10);
      return buf;
    }

    case 'text': {
      if (typeof input.text !== 'string') {
        throw new AndroidEmulatorSecurityError('invalid-argument', '입력 텍스트는 문자열이어야 합니다.');
      }
      const sanitized = input.text.replace(/[\x00-\x1f\x7f]/g, '').slice(0, SCRCPY_MAX_TEXT_LENGTH);
      if (sanitized.length === 0) {
        throw new AndroidEmulatorSecurityError('invalid-argument', '제어문자 제거 후 전송할 텍스트가 비어 있습니다.');
      }
      const textBuf = Buffer.from(sanitized, 'utf8');
      const buf = Buffer.alloc(5 + textBuf.byteLength);
      buf.writeUInt8(SCRCPY_CONTROL_TYPE_INJECT_TEXT, 0);
      buf.writeUInt32BE(textBuf.byteLength, 1);
      textBuf.copy(buf, 5);
      return buf;
    }

    case 'touch': {
      const width = assertPositiveUInt16(input.width, 'width');
      const height = assertPositiveUInt16(input.height, 'height');
      const x = clampCoord(input.x, width, 'x');
      const y = clampCoord(input.y, height, 'y');
      const actionByte = input.action === 'down' ? 0 : input.action === 'up' ? 1 : 2;
      const pressure = input.action === 'up' ? 0 : 0xffff;
      const buttons = input.action === 'up' ? 0 : 1;

      const buf = Buffer.alloc(32);
      buf.writeUInt8(SCRCPY_CONTROL_TYPE_INJECT_TOUCH_EVENT, 0);
      buf.writeUInt8(actionByte, 1);
      buf.writeBigInt64BE(POINTER_ID_GENERIC_FINGER, 2);
      buf.writeInt32BE(x, 10);
      buf.writeInt32BE(y, 14);
      buf.writeUInt16BE(width, 18);
      buf.writeUInt16BE(height, 20);
      buf.writeUInt16BE(pressure, 22);
      buf.writeUInt32BE(actionByte === 0 || actionByte === 1 ? 1 : 0, 24);
      buf.writeUInt32BE(buttons, 28);
      return buf;
    }

    case 'scroll': {
      const width = assertPositiveUInt16(input.width, 'width');
      const height = assertPositiveUInt16(input.height, 'height');
      const x = clampCoord(input.x, width, 'x');
      const y = clampCoord(input.y, height, 'y');
      const hScroll = encodeFixedPointI16(input.hScroll);
      const vScroll = encodeFixedPointI16(input.vScroll);

      const buf = Buffer.alloc(21);
      buf.writeUInt8(SCRCPY_CONTROL_TYPE_INJECT_SCROLL_EVENT, 0);
      buf.writeInt32BE(x, 1);
      buf.writeInt32BE(y, 5);
      buf.writeUInt16BE(width, 9);
      buf.writeUInt16BE(height, 11);
      buf.writeInt16BE(hScroll, 13);
      buf.writeInt16BE(vScroll, 15);
      buf.writeUInt32BE(0, 17);
      return buf;
    }

    case 'rotate': {
      return Buffer.from([SCRCPY_CONTROL_TYPE_ROTATE_DEVICE]);
    }
  }
}

// ── scrcpy 미러링 세션 매니저 ──────────────────────────────────────────────────────────

function defaultScrcpySpawner(
  file: string,
  args: readonly string[],
  options?: { readonly env?: Readonly<NodeJS.ProcessEnv> },
): ScrcpySpawnedProcess {
  assertNotEstop(options?.env ?? process.env);
  const child = spawn(file, [...args], {
    shell: false,
    windowsHide: true,
    stdio: 'ignore',
    env: options?.env ? { ...options.env } : undefined,
  });
  return {
    pid: child.pid,
    kill: signal => child.kill(signal),
    on: (event, listener) => child.on(event, listener),
  };
}

function findFreeLocalPort(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('로컬 빈 포트를 할당하지 못했습니다.')));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function connectTcpSocket(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`scrcpy TCP 연결 시간 초과(${host}:${port})`));
    }, timeoutMs);

    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.setNoDelay(true);
      resolve(socket);
    });
    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  });
}

function connectVideoSocketOnce(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<{ readonly socket: net.Socket; readonly initialChunk: Buffer }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`scrcpy 비디오 핸드셰이크 시간 초과(${host}:${port})`));
    }, timeoutMs);

    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    const onClose = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new Error('scrcpy 서버가 아직 대기 중입니다(더미 바이트 수신 전 EOF).'));
    };
    const onData = (chunk: Buffer) => {
      if (settled || chunk.byteLength === 0) return;
      settled = true;
      clearTimeout(timer);
      socket.pause();
      socket.off('error', onError);
      socket.off('close', onClose);
      socket.off('end', onClose);
      resolve({ socket, initialChunk: chunk });
    };

    socket.once('connect', () => {
      socket.setNoDelay(true);
    });
    socket.once('data', onData);
    socket.once('error', onError);
    socket.once('end', onClose);
    socket.once('close', onClose);
  });
}

async function connectVideoSocketWithRetry(
  host: string,
  port: number,
  retries: number,
  retryDelayMs: number,
  timeoutMs: number,
  isCancelled: () => boolean,
): Promise<{ readonly socket: net.Socket; readonly initialChunk: Buffer }> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (isCancelled()) {
      throw new Error('scrcpy 세션이 연결 도중 중단되었습니다.');
    }
    try {
      return await connectVideoSocketOnce(host, port, timeoutMs);
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await delay(retryDelayMs);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('scrcpy 비디오 소켓 연결에 실패했습니다.');
}

async function connectTcpWithRetry(
  host: string,
  port: number,
  retries: number,
  retryDelayMs: number,
  timeoutMs: number,
  isCancelled: () => boolean,
): Promise<net.Socket> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (isCancelled()) {
      throw new Error('scrcpy 세션이 연결 도중 중단되었습니다.');
    }
    try {
      return await connectTcpSocket(host, port, timeoutMs);
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await delay(retryDelayMs);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('scrcpy TCP 연결에 실패했습니다.');
}

function generateScid(): string {
  const num = randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  return num.toString(16).padStart(8, '0');
}

export function createScrcpyMirrorSession(options: ScrcpyMirrorSessionOptions): ScrcpyMirrorSession {
  const env = options.env ?? process.env;
  assertNotEstop(env);
  assertValidAdbSerial(options.serial);
  const safeAdbPath = assertSafePathArg(options.adbPath, 'adb');
  const safeServerPath = assertSafePathArg(options.serverPath, 'scrcpy-server');

  const runner = options.runner ?? defaultCommandRunner;
  const spawner = options.spawner ?? defaultScrcpySpawner;
  const tcpHost = options.tcpHost ?? '127.0.0.1';
  const maxSize = Math.min(Math.max(Math.round(options.maxSize ?? DEFAULT_MAX_SIZE), 240), 4096);
  const maxFps = Math.min(Math.max(Math.round(options.maxFps ?? DEFAULT_MAX_FPS), 1), 120);
  const bitRate = Math.min(Math.max(Math.round(options.bitRate ?? DEFAULT_BIT_RATE), 500_000), 32_000_000);
  const connectTimeoutMs = options.connectTimeoutMs ?? 5_000;
  const connectRetries = options.connectRetries ?? 25;
  const connectRetryDelayMs = options.connectRetryDelayMs ?? 150;

  let videoSocket: net.Socket | null = null;
  let controlSocket: net.Socket | null = null;
  let serverProcess: ScrcpySpawnedProcess | null = null;
  let forwardedPort: number | null = null;
  let running = false;
  let stopped = false;

  async function cleanup(emitStoppedState: boolean): Promise<void> {
    running = false;
    stopped = true;

    const vs = videoSocket;
    const cs = controlSocket;
    const proc = serverProcess;
    const port = forwardedPort;
    videoSocket = null;
    controlSocket = null;
    serverProcess = null;
    forwardedPort = null;

    if (vs && !vs.destroyed) vs.destroy();
    if (cs && !cs.destroyed) cs.destroy();
    if (proc) {
      try { proc.kill('SIGTERM'); } catch { /* 이미 종료됨 */ }
    }
    if (port !== null) {
      try {
        await runner(safeAdbPath, ['-s', options.serial, 'forward', '--remove', `tcp:${port}`], {
          timeoutMs: 5_000,
          env,
        });
      } catch { /* 포워드 제거 실패는 무시 */ }
    }
    if (emitStoppedState) {
      options.onState?.({ status: 'stopped', serial: options.serial });
    }
  }

  return {
    async start(): Promise<{ readonly port: number; readonly scid: string }> {
      assertNotEstop(env);
      if (running) {
        throw new Error('scrcpy 미러링 세션이 이미 실행 중입니다.');
      }
      stopped = false;
      options.onState?.({ status: 'starting', serial: options.serial });

      const scid = generateScid();
      try {
        await runner(safeAdbPath, ['-s', options.serial, 'push', safeServerPath, REMOTE_SERVER_PATH], {
          timeoutMs: 20_000,
          env,
        });

        const port = options.tcpPort ?? await findFreeLocalPort(tcpHost);
        await runner(
          safeAdbPath,
          ['-s', options.serial, 'forward', `tcp:${port}`, `localabstract:scrcpy_${scid}`],
          { timeoutMs: 10_000, env },
        );
        forwardedPort = port;

        serverProcess = spawner(
          safeAdbPath,
          [
            '-s', options.serial, 'shell',
            `CLASSPATH=${REMOTE_SERVER_PATH}`,
            'app_process', '/', 'com.genymobile.scrcpy.Server',
            SCRCPY_SERVER_VERSION,
            `scid=${scid}`,
            'log_level=error',
            'audio=false',
            'video_codec=h264',
            `max_size=${maxSize}`,
            `max_fps=${maxFps}`,
            `video_bit_rate=${bitRate}`,
            'tunnel_forward=true',
            'send_device_meta=true',
            'send_frame_meta=true',
            'send_codec_meta=true',
          ],
          { env },
        );

        const parser = createScrcpyVideoStreamParser({
          onCodecMeta: options.onCodecMeta,
          onFrame: options.onFrame,
          expectDummyByte: true,
        });

        const { socket: connectedVideoSocket, initialChunk } = await connectVideoSocketWithRetry(
          tcpHost,
          port,
          connectRetries,
          connectRetryDelayMs,
          connectTimeoutMs,
          () => stopped,
        );
        videoSocket = connectedVideoSocket;
        videoSocket.on('data', (chunk: Buffer) => {
          if (stopped) return;
          try {
            assertNotEstop(env);
            parser.push(chunk);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            options.onState?.({ status: 'error', serial: options.serial, port, message });
            void cleanup(false);
          }
        });
        videoSocket.on('error', (error) => {
          if (stopped) return;
          options.onState?.({ status: 'error', serial: options.serial, port, message: error.message });
          void cleanup(false);
        });
        videoSocket.on('close', () => {
          if (!stopped && running) {
            void cleanup(true);
          }
        });
        parser.push(initialChunk);
        videoSocket.resume();

        controlSocket = await connectTcpWithRetry(
          tcpHost,
          port,
          connectRetries,
          connectRetryDelayMs,
          connectTimeoutMs,
          () => stopped,
        );
        controlSocket.on('error', (error) => {
          if (stopped) return;
          options.onState?.({ status: 'error', serial: options.serial, port, message: error.message });
        });

        running = true;
        options.onState?.({ status: 'streaming', serial: options.serial, port });
        return { port, scid };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        options.onState?.({ status: 'error', serial: options.serial, message });
        await cleanup(false);
        throw error;
      }
    },

    sendControl(input: ScrcpyControlInput): void {
      assertNotEstop(env);
      if (!running || !controlSocket || controlSocket.destroyed) {
        throw new Error('scrcpy 제어 소켓이 연결되어 있지 않습니다.');
      }
      const packet = encodeScrcpyControlMessage(input);
      controlSocket.write(packet);
    },

    async stop(): Promise<void> {
      await cleanup(true);
    },

    isRunning(): boolean {
      return running;
    },
  };
}

// ── adb screencap 폴백 루프 ────────────────────────────────────────────────────────────

export interface ScreencapFallbackLoopOptions {
  readonly serial: string;
  readonly adbPath: string;
  readonly intervalMs?: number;
  readonly onFrame: (frame: ScrcpyVideoFrame) => void;
  readonly onError?: (error: Error) => void;
  readonly runner?: CommandRunner;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
}

export interface ScreencapFallbackLoopHandle {
  stop(): void;
  isRunning(): boolean;
}

function readPngDimensions(base64: string): { width: number; height: number } {
  const buf = Buffer.from(base64, 'base64');
  // PNG IHDR 청크: 8B 시그니처 + 4B 길이 + 4B 'IHDR' + 4B width + 4B height
  if (buf.byteLength >= 24 && buf.subarray(12, 16).toString('ascii') === 'IHDR') {
    return {
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }
  return { width: 0, height: 0 };
}

/** scrcpy 연결 실패 시 모든 Android 기기에서 동작하는 adb screencap 폴백 루프. */
export function startScreencapFallbackLoop(
  options: ScreencapFallbackLoopOptions,
): ScreencapFallbackLoopHandle {
  const env = options.env ?? process.env;
  assertNotEstop(env);
  assertValidAdbSerial(options.serial);
  const safeAdbPath = assertSafePathArg(options.adbPath, 'adb');
  const intervalMs = Math.max(100, Math.round(options.intervalMs ?? 500));

  let active = true;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function tick(): Promise<void> {
    if (!active) return;
    try {
      assertNotEstop(env);
      const shot = await captureDeviceScreen({
        adbPath: safeAdbPath,
        serial: options.serial,
        runner: options.runner,
        env,
      });
      if (!active) return;
      const { width, height } = readPngDimensions(shot.base64);
      options.onFrame({
        kind: 'png-fallback',
        ptsUs: Date.now() * 1000,
        width,
        height,
        dataBase64: shot.base64,
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      options.onError?.(err);
      if (err instanceof AndroidEmulatorSecurityError && err.code === 'estop') {
        active = false;
        return;
      }
    }
    if (active) {
      timer = setTimeout(() => { void tick(); }, intervalMs);
    }
  }

  void tick();

  return {
    stop(): void {
      active = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    isRunning(): boolean {
      return active;
    },
  };
}
