import { createHash, randomBytes } from 'node:crypto';
import { open, realpath, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { IpcInvokeMap } from '../../../contracts/ipc-channels';
import { INVOKE_SCHEMAS } from '../ipc/schemas.js';
import { readPreviewFile, readPreviewStaticAsset, resolvePreviewPath } from '../preview/safe-path.js';

import {
  isClientUpdateTarget,
  resolveHostAppVersion,
  resolveLatestClientApk,
  type ClientApkTarget,
  type ClientUpdateTarget,
  type ResolvedClientApk,
} from './client-apk-update.js';
import { createPeerAgentRegistry, parsePeerHello, type PeerAgentRegistry, type PeerHello } from './peer-registry.js';

import {
  BruteForceLockout,
  encryptPairingResponse,
  NonceReplayGuard,
  PAIR_RESPONSE_ENC,
  readRemoteAuthHeaders,
  sha256Hex,
  signHostControlFrame,
  verifyRemoteRequest,
  type HeaderValue,
  type SecretKeyInput,
} from './crypto-auth.js';
import {
  EventRingBuffer,
  type RemoteEventRecord,
} from './event-ring-buffer.js';
import {
  classifyRemoteInvokeChannel,
  classifyRemoteSendChannel,
  isRemoteEventAllowed,
  isRemoteReadonlyChannel,
  normalizeDeviceTrustTier,
  type DeviceTrustTier,
} from './rpc-policy.js';
import {
  createAtomicApprovalGate,
  createCommanderLease,
  createIdempotencyWindow,
  ESTOP_CHANNEL,
  type ApprovalActor,
  type AtomicApprovalGate,
  type CommanderHolder,
  type CommanderLease,
  type CommanderLeaseState,
  type IdempotencyWindow,
  type IdempotentResponse,
} from './traffic-control.js';
import {
  isVoiceBrainstormRequest,
  VoiceBrainstormError,
  type VoiceBrainstormCompletion,
} from './voice-brainstorm-runner.js';

/**
 * TASK-489 REQ-2: 외부 npm 의존성 0개의 원격 호스트 HTTP/WS RPC 서버.
 * 정본: `docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md` §1~4.
 * 기기 저장소·페어링 교환·토큰 검증·IPC 실행은 모두 DI로 주입받는다.
 */

export const DEFAULT_REMOTE_HOST_BIND = '127.0.0.1';
export const DEFAULT_REMOTE_HOST_VERSION = '2.0.0';
export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;


const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PAIR_EXCHANGE_PATH = '/api/v1/pair/exchange';
const AUTH_REFRESH_PATH = '/api/v1/auth/refresh';
const HEALTH_PATH = '/api/v1/health';
const IPC_INVOKE_PREFIX = '/api/v1/ipc/invoke/';
const IPC_SEND_PREFIX = '/api/v1/ipc/send/';
const MAX_WS_CONNECTIONS = 16;
const MAX_WS_TEXT_BYTES = 64 * 1024;
const WS_TICKET_TTL_MS = 30_000;
const MAX_WS_TICKETS = 256;
const WS_TICKET_PATH = '/api/v1/ws-ticket';
const PREVIEW_TICKET_PATH = '/api/v1/preview-ticket';
const PREVIEW_PREFIX = '/api/v1/preview/';
const PREVIEW_TICKET_TTL_MS = 600_000;
const MAX_PREVIEW_TICKETS = 64;
const CLIENT_UPDATE_CHECK_PATH = '/api/v1/client-update/check';
const VOICE_BRAINSTORM_COMPLETE_PATH = '/api/v1/voice-brainstorm/complete';
const CLIENT_UPDATE_TICKET_PATH = '/api/v1/client-update/ticket';
const CLIENT_UPDATE_APK_PREFIX = '/api/v1/client-update/apk/';
const CLIENT_UPDATE_TICKET_TTL_MS = 300_000;
const MAX_CLIENT_UPDATE_TICKETS = 32;
const PREVIEW_HOST_HEADER_RE = /^[A-Za-z0-9.:\[\]-]+$/;
const PREVIEW_SECRET_SEGMENT = /^\.|^(?:id_rsa|id_ed25519)|(?:^|[._-])(?:secret|secrets|token|tokens|credential|credentials|service[-_]?account)(?:[._-]|$)|\.(?:env|pem|key|p12|pfx)$/i;

/** 하위 자원은 이 티켓 경로에서만 읽는다. 호스트 전체를 뜻하는 `'self'`는 쓰지 않는다. */
export function buildPreviewCsp(hostHeader: string | undefined, ticket: string): string {
  const host = typeof hostHeader === 'string' && PREVIEW_HOST_HEADER_RE.test(hostHeader.trim())
    ? hostHeader.trim()
    : '';
  const ticketSources = host
    ? ` http://${host}${PREVIEW_PREFIX}${ticket}/ https://${host}${PREVIEW_PREFIX}${ticket}/`
    : '';
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${ticketSources}`,
    `style-src 'unsafe-inline'${ticketSources}`,
    `img-src${ticketSources} data: blob:`,
    `font-src${ticketSources} data:`,
    `media-src${ticketSources} data: blob:`,
    "connect-src 'none'",
    "form-action 'none'",
    `base-uri${ticketSources || " 'none'"}`,
    'sandbox allow-scripts',
  ].join('; ');
}

interface PreviewTicket {
  readonly root: string;
  readonly realRoot: string;
  readonly resolvedPath: string;
  readonly deviceId: string;
  readonly expiresAt: number;
}

interface ClientUpdateTicket {
  readonly deviceId: string;
  readonly target: ClientUpdateTarget;
  readonly filePath: string;
  readonly filename: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly buildTimeMs: number;
  readonly expiresAt: number;
}
const WS_EVENTS_PATH = '/ws/v1/events';
const TOTP_HEADER = 'x-aistro-totp';
const PAIR_LOCKOUT_KEY_PREFIX = 'pair:';
/** AI-Stro 네이티브 클라이언트(Android/Tablet Capacitor WebView · Electron 렌더러) Origin만 CORS 허용(외부 웹사이트 차단 유지). */
const ALLOWED_CLIENT_ORIGIN_RE = /^(?:https?:\/\/localhost(?::\d{1,5})?|https?:\/\/127\.0\.0\.1(?::\d{1,5})?|capacitor:\/\/localhost)$/i;
const CORS_ALLOW_HEADERS =
  'Authorization, Content-Type, Accept, X-AIStro-Device-Id, X-AIStro-Timestamp, X-AIStro-Nonce, X-AIStro-Signature, X-AIStro-Totp, X-AIStro-Client-Request-Id, X-AIStro-Host-Id';

function applyClientCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (origin === '' || !ALLOWED_CLIENT_ORIGIN_RE.test(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Date, X-AIStro-Server-Time, X-AIStro-Server-Tz-Offset, X-AIStro-Apk-Sha256',
  );
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  return true;
}

export interface PairingExchangeResult {
  readonly deviceId?: string;
  readonly deviceSecret?: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly [key: string]: unknown;
}

export interface TokenRefreshResult {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly [key: string]: unknown;
}

export interface RemoteHostServerDeps {
  readonly hostId: string;
  readonly getPreviewRoot?: () => string | undefined;
  readonly resolveClientApk?: (target: ClientApkTarget) => Promise<ResolvedClientApk | null>;
  readonly version?: string;
  readonly hostVersion?: string;
  readonly peerRegistry?: PeerAgentRegistry;
  /** 미등록 기기이면 null/undefined를 반환한다. */
  readonly resolveDeviceSecret: (deviceId: string) => SecretKeyInput | null | undefined;
  /** TASK-505 REQ-1: 기기 신뢰 등급. 미지정/미등록이면 안전 기본값 `'standard'`로 처리한다. */
  readonly resolveDeviceTrustTier?: (deviceId: string) => DeviceTrustTier | undefined;
  readonly resolveDeviceName?: (deviceId: string) => string | undefined;
  /** 실패 시 예외를 던지거나 null을 반환한다. */
  readonly resolvePairingSecret?: (pairSessionId: string) => SecretKeyInput | null | undefined;
  readonly discardPairingSession?: (pairSessionId: string) => void;
  /** Return false only for a registered approval that does not require TOTP. */
  readonly resolveApprovalRequiresTotp?: (approvalId: string) => boolean;
  readonly exchangePairing: (input: {
    readonly body: unknown;
    readonly remoteAddress: string;
  }) => Promise<PairingExchangeResult | null> | PairingExchangeResult | null;
  /** 실패 시 null을 반환한다. */
  readonly refreshAccessToken: (input: {
    readonly body: unknown;
    readonly deviceId: string;
    readonly remoteAddress: string;
  }) => Promise<TokenRefreshResult | null> | TokenRefreshResult | null;
  readonly verifyAccessToken: (token: string, deviceId: string) => Promise<boolean> | boolean;
  readonly verifyTotp: (code: string) => Promise<boolean> | boolean;
  readonly invoke: (channel: string, request: unknown) => Promise<unknown> | unknown;
  readonly send: (channel: string, payload: unknown) => Promise<void> | void;
  readonly approvalGate?: AtomicApprovalGate;
  readonly idempotencyWindow?: IdempotencyWindow;
  readonly commanderLease?: CommanderLease;
  readonly isEstop?: () => boolean;
  readonly runVoiceBrainstormCompletion?: VoiceBrainstormCompletion;
  readonly ringBuffer?: EventRingBuffer;
  readonly lockout?: BruteForceLockout;
  readonly nonceGuard?: NonceReplayGuard;
  readonly bindHost?: string;
  readonly port?: number;
  readonly maxBodyBytes?: number;
  /** 기본 8 MiB. 초과 시 요청을 413으로 거부한다. */
  readonly maxWsBufferedBytes?: number;
  /** 서버 RFC 6455 Ping 주기(ms). 기본 25_000. 0 이하면 Ping을 보내지 않는다. */
  readonly wsPingIntervalMs?: number;
}

export interface RemoteHostAddress {
  readonly host: string;
  readonly port: number;
}

export interface RemoteHostServer {
  readonly maxBodyBytes: number;
  readonly ringBuffer: EventRingBuffer;
  readonly lockout: BruteForceLockout;
  start(): Promise<RemoteHostAddress>;
  close(): Promise<void>;
  getPeerRegistry(): PeerAgentRegistry;
  /** 호스트 앱이 피어에게 넘길 단기 APK 다운로드 티켓. APK가 없거나 기기를 쓸 수 없으면 null. */
  issueClientUpdateTicket(deviceId: string, target: ClientApkTarget): Promise<ClientUpdateTicketGrant | null>;
  publishEvent(channel: string, payload: unknown): RemoteEventRecord | null;
  disconnectDevice(deviceId: string): number;
}

export interface ClientUpdateTicketGrant {
  readonly ticket: string;
  readonly urlPath: string;
  readonly target: ClientUpdateTarget;
  readonly version: string;
  readonly buildTimeMs: number;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly filename: string;
}

type RemoteClientClass = 'phone' | 'tablet' | 'desktop' | 'unknown';

interface ActiveWsSocket {
  readonly socket: Duplex;
  readonly deviceId: string;
  chunks: Buffer[];
  bufferedBytes: number;
  handlingSend: boolean;
  fragmentedText?: { chunks: Buffer[]; bytes: number };
  peerHello?: PeerHello;
  clientClass: RemoteClientClass;
  mirrorSubscribed: boolean;
  closed: boolean;
}

const TEXT_DELTA_BATCH_MS = 90;
/** 배치 창 안에서도 누적 본문이 이 크기에 닿으면 바로 내보낸다. */
const TEXT_DELTA_BATCH_MAX_BYTES = 512 * 1024;
const REPLAY_CHUNK_SIZE = 100;

function readClientClass(value: string | null): RemoteClientClass {
  return value === 'phone' || value === 'tablet' || value === 'desktop' ? value : 'unknown';
}

/** 미구독 휴대폰에는 에뮬레이터 영상을 보내지 않는다. 분류가 없는 소켓은 기존 방송과 같다. */
function acceptsEmulatorFrame(client: ActiveWsSocket): boolean {
  if (client.mirrorSubscribed) return true;
  if (client.clientClass === 'phone') return false;
  return true;
}

function isPureTextDelta(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const events = (payload as { events?: unknown }).events;
  if (!Array.isArray(events) || events.length === 0) return false;
  return events.every((event) => Boolean(event) && typeof event === 'object'
    && (event as { type?: unknown }).type === 'text.delta');
}

function safeJsonParse(raw: string): unknown {
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function parseBearer(headers: http.IncomingHttpHeaders): string | null {
  const raw = headers.authorization;
  if (typeof raw !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match ? (match[1] as string) : null;
}

function parseTotp(body: unknown, headers: http.IncomingHttpHeaders): string | null {
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    const value = (body as Record<string, unknown>).totpCode;
    if (typeof value === 'string' && value.length > 0) return value;
  }
  const rawHeader = headers[TOTP_HEADER];
  if (typeof rawHeader === 'string' && rawHeader.trim().length > 0) return rawHeader.trim();
  if (Array.isArray(rawHeader) && typeof rawHeader[0] === 'string' && rawHeader[0].trim().length > 0) {
    return rawHeader[0].trim();
  }
  return null;
}

function readRequestBody(req: http.IncomingMessage, limitBytes: number): Promise<Buffer | 'too-large'> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (value: Buffer | 'too-large') => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limitBytes) {
      req.resume();
      finish('too-large');
      return;
    }
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > limitBytes) {
        chunks.length = 0;
        req.resume();
        finish('too-large');
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

function writeEmpty(res: http.ServerResponse, status: number): void {
  res.writeHead(status, { 'Content-Length': '0' });
  res.end();
}

function encodeJson(payload: unknown): string {
  return JSON.stringify(payload, function (this: Record<string, unknown>, key, value: unknown) {
    // Buffer.toJSON runs before the replacer, so inspect the original property.
    const original = this[key];
    if (!(original instanceof Uint8Array)) return value;
    return {
      __aistroBytesB64: Buffer.from(original.buffer, original.byteOffset, original.byteLength).toString('base64'),
    };
  });
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
  writeJsonText(res, status, encodeJson(payload));
}

function writeJsonText(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(text, 'utf8')),
  });
  res.end(text);
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

type TrafficRejection =
  | { status: 409; code: 'DUPLICATE_REQUEST' }
  | { status: 409; code: 'ALREADY_RESOLVED'; alreadyResolvedBy: ApprovalActor; resolvedAt: number }
  | { status: 423; code: 'EXCLUSIVE_COMMANDER_ACTIVE'; holder: CommanderHolder };

type SendResult = TrafficRejection | { status: number; code: string; legacy: true };

function trafficError({ status, code, ...details }: TrafficRejection) {
  return { ok: false, error: code, ...details };
}

const approvalFields: ReadonlyMap<string, string> = new Map([
  ['chat:approval-decide', 'approvalId'],
  ['gate:decide', 'gateId'],
  ['model:switch-decide', 'switchId'],
]);

export function commanderLeaseResponse(
  state: CommanderLeaseState,
  ok = true,
  reason?: string,
): IpcInvokeMap['remote-host:commander-lease']['response'] {
  return {
    ok, mode: state.mode, expiresAt: state.expiresAt,
    holderDeviceId: state.holder?.deviceId ?? null,
    holderLabel: state.holder ? state.holder.deviceName ?? state.holder.deviceId : null,
    ...(reason === undefined ? {} : { reason }),
  };
}

export function createRemoteHostServer(deps: RemoteHostServerDeps): RemoteHostServer {
  const approvalGate = deps.approvalGate ?? createAtomicApprovalGate();
  const idempotencyWindow = deps.idempotencyWindow ?? createIdempotencyWindow();
  const commanderLease = deps.commanderLease ?? createCommanderLease();

  function checkCommander(deviceId: string, channel: string): TrafficRejection | undefined {
    const write = commanderLease.authorizeWrite({ deviceId, channel });
    return write.allowed ? undefined : { status: 423, code: write.code, holder: write.holder };
  }

  function resolveApproval(deviceId: string, channel: string, payload: unknown): TrafficRejection | undefined {
    const field = approvalFields.get(channel);
    const approvalId = field === undefined ? undefined : (payload as Record<string, unknown> | null | undefined)?.[field];
    if (typeof approvalId !== 'string' || approvalId.length === 0) return undefined;
    const result = approvalGate.resolve(channel + ':' + approvalId, { deviceId });
    return result.accepted ? undefined : {
      status: 409, code: 'ALREADY_RESOLVED',
      alreadyResolvedBy: result.alreadyResolvedBy, resolvedAt: result.resolvedAt,
    };
  }

  /**
   * 같은 요청 ID를 다시 받으면 실행하지 않고 첫 응답(성공·오류)을 그대로 돌려준다.
   * 첫 응답을 보관하지 못한 경우 `repeatable`(순수 조회)만 다시 실행하고, 나머지는 409로 거부한다.
   */
  async function runOnce(
    input: {
      readonly deviceId: string;
      readonly route: string;
      readonly record: Record<string, unknown>;
      readonly headers: http.IncomingHttpHeaders;
      readonly payload: unknown;
      readonly repeatable: boolean;
    },
    run: () => Promise<IdempotentResponse>,
  ): Promise<IdempotentResponse | TrafficRejection> {
    const fields = input.payload as Record<string, unknown> | null | undefined;
    const requestId = [input.record.clientRequestId, fields?.clientRequestId, input.headers['x-aistro-client-request-id']]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
    if (requestId === undefined) return run();
    const fingerprint = sha256Hex(`${input.route}\n${JSON.stringify(input.payload)}`);
    const claim = idempotencyWindow.claim(input.deviceId, requestId, fingerprint);
    if (claim.kind === 'first') {
      let response: IdempotentResponse | null = null;
      try {
        response = await run();
        return response;
      } finally {
        claim.settle(response);
      }
    }
    if (claim.kind === 'replay') {
      const cached = await claim.response;
      if (cached) return cached;
      if (input.repeatable) return run();
    }
    return { status: 409, code: 'DUPLICATE_REQUEST' };
  }
  const version = deps.version ?? DEFAULT_REMOTE_HOST_VERSION;
  const maxBodyBytes = deps.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxWsBufferedBytes = deps.maxWsBufferedBytes ?? 8 * 1024 * 1024;
  const bindHost = deps.bindHost ?? DEFAULT_REMOTE_HOST_BIND;
  const port = deps.port ?? 0;
  const ringBuffer = deps.ringBuffer ?? new EventRingBuffer();
  const lockout = deps.lockout ?? new BruteForceLockout();
  const nonceGuard = deps.nonceGuard ?? new NonceReplayGuard();
  const sockets = new Set<ActiveWsSocket>();
  const wsTextDecoder = new TextDecoder('utf-8', { fatal: true });
  const requestedPingMs = deps.wsPingIntervalMs;
  const wsPingIntervalMs = typeof requestedPingMs === 'number' && Number.isFinite(requestedPingMs)
    ? requestedPingMs
    : 25_000;
  let wsPingTimer: ReturnType<typeof setInterval> | null = null;
  const pendingUpgrades = new Set<Duplex>();
  const tickets = new Map<string, { deviceId: string; expiresAt: number }>();
  const previewTickets = new Map<string, PreviewTicket>();
  const clientUpdateTickets = new Map<string, ClientUpdateTicket>();
  const hostVersion = resolveHostAppVersion({ hostVersion: deps.hostVersion });
  let runningHostVersion = '0.0.0';
  const resolveClientUpdate = (target: ClientUpdateTarget): Promise<ResolvedClientApk<ClientUpdateTarget> | null> =>
    target !== 'windows' && deps.resolveClientApk
      ? deps.resolveClientApk(target)
      : resolveLatestClientApk(target, { workspaceRoot: deps.getPreviewRoot?.() });
  const peerRegistry = deps.peerRegistry ?? createPeerAgentRegistry();
  const peerSockets = new Map<string, ActiveWsSocket>();
  let peerEstopActive = false;
  const pairingInProgress = new Set<string>();
  const pairLockout = new BruteForceLockout();
  const totpInProgress = new Set<string>();

  const sendFrame = (client: ActiveWsSocket, opcode: number, payload: Buffer): void => {
    if (client.closed || client.socket.destroyed) return;
    if (client.socket.writableLength + payload.length > maxWsBufferedBytes) {
      closeClient(client, false);
      return;
    }
    try {
      client.socket.write(encodeWsFrame(opcode, payload));
    } catch {
      closeClient(client, false);
    }
  };

  const sendJsonFrame = (client: ActiveWsSocket, value: unknown): void => {
    sendFrame(client, 0x1, Buffer.from(JSON.stringify(value), 'utf8'));
  };

  const broadcastJson = (value: unknown, targets: readonly ActiveWsSocket[]): void => {
    if (targets.length === 0) return;
    const frame = encodeWsFrame(0x1, Buffer.from(JSON.stringify(value), 'utf8'));
    for (const client of targets) {
      if (client.closed || client.socket.destroyed) continue;
      if (client.socket.writableLength + frame.length > maxWsBufferedBytes) {
        closeClient(client, false);
        continue;
      }
      try {
        client.socket.write(frame);
      } catch {
        closeClient(client, false);
      }
    }
  };

  if (wsPingIntervalMs > 0) {
    const emptyPing = Buffer.alloc(0);
    wsPingTimer = setInterval(() => {
      for (const client of sockets) sendFrame(client, 0x9, emptyPing);
    }, wsPingIntervalMs);
    wsPingTimer.unref();
  }

  const closeClient = (client: ActiveWsSocket, graceful: boolean): void => {
    if (client.closed) return;
    client.closed = true;
    sockets.delete(client);
    if (peerSockets.get(client.deviceId) === client) {
      peerSockets.delete(client.deviceId);
      peerRegistry.removePeer(client.deviceId);
    }
    if (graceful && !client.socket.destroyed) {
      try {
        client.socket.write(encodeWsFrame(0x8, Buffer.from([0x03, 0xe8])));
      } catch {
        // 이미 닫힌 소켓은 무시한다.
      }
    }
    client.socket.end();
    client.socket.destroy();
  };

  const verifyGate = (
    req: http.IncomingMessage,
    method: string,
    pathWithQuery: string,
    rawBody: Buffer,
  ): { readonly ok: true; readonly deviceId: string } | { readonly ok: false } => {
    const result = verifyRemoteRequest({
      headers: req.headers as Readonly<Record<string, HeaderValue>>,
      method,
      pathWithQuery,
      rawBody,
      resolveDeviceSecret: deps.resolveDeviceSecret,
      replayGuard: nonceGuard,
    });
    if (!result.ok) return { ok: false };
    return { ok: true, deviceId: result.deviceId };
  };

  const requireSecondLayer = async (req: http.IncomingMessage, deviceId: string): Promise<boolean> => {
    const token = parseBearer(req.headers);
    try {
      if (token !== null && await deps.verifyAccessToken(token, deviceId)) return !lockout.isLocked(deviceId);
    } catch {
      // Treat verifier errors as failed authentication.
    }
    lockout.recordFailure(deviceId);
    return false;
  };

  const issuePreviewTicket = async (res: http.ServerResponse, deviceId: string, raw: Buffer): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const body = safeJsonParse(raw.toString('utf8')) as { path?: unknown } | null | undefined;
    const requested = body?.path;
    const root = deps.getPreviewRoot?.();
    if (!root || typeof requested !== 'string') {
      writeEmpty(res, 404);
      return;
    }

    const realRoot = await realpath(root).catch(() => undefined);
    const target = await resolvePreviewPath([root], requested);
    if (!realRoot || !target.ok || target.kind !== 'web') {
      writeEmpty(res, 404);
      return;
    }
    const requestedRelative = path.isAbsolute(requested) ? path.relative(root, requested) : requested;
    const resolvedRelative = path.relative(realRoot, target.resolved);
    if ([requestedRelative, resolvedRelative].some((relative) =>
      relative.split(/[\\/]/).some((part) => PREVIEW_SECRET_SEGMENT.test(part)))) {
      writeEmpty(res, 403);
      return;
    }
    const info = await stat(target.resolved).catch(() => undefined);
    if (!info?.isFile() || deps.getPreviewRoot?.() !== root || !deps.resolveDeviceSecret(deviceId)) {
      writeEmpty(res, 404);
      return;
    }
    const now = Date.now();
    for (const [ticket, entry] of previewTickets) {
      if (entry.expiresAt <= now) previewTickets.delete(ticket);
    }
    if (previewTickets.size >= MAX_PREVIEW_TICKETS) {
      previewTickets.delete(previewTickets.keys().next().value!);
    }
    const ticket = randomBytes(32).toString('hex');
    previewTickets.set(ticket, { root, realRoot, resolvedPath: target.resolved, deviceId, expiresAt: now + PREVIEW_TICKET_TTL_MS });
    writeJson(res, 200, { ok: true, ticket, urlPath: PREVIEW_PREFIX + ticket + '/' });
  };

  const servePreview = async (req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> => {
    const match = /^([0-9a-f]{64})\/(.*)$/.exec(pathname.slice(PREVIEW_PREFIX.length));
    const ticket = match?.[1];
    const entry = ticket === undefined ? undefined : previewTickets.get(ticket);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!ticket || !entry) {
      writeEmpty(res, 404);
      return;
    }
    const isCurrent = () => previewTickets.get(ticket) === entry && entry.expiresAt > Date.now()
      && deps.getPreviewRoot?.() === entry.root && Boolean(deps.resolveDeviceSecret(entry.deviceId));
    if (!isCurrent()) {
      previewTickets.delete(ticket);
      writeEmpty(res, 404);
      return;
    }
    const relative = match?.[2] ?? '';
    const isHtml = relative === '' || relative === 'index.html';
    const validateWorkspaceEntry = async () => {
      const currentRoot = await realpath(entry.root).catch(() => undefined);
      if (currentRoot !== entry.realRoot) return false;
      const resolved = await resolvePreviewPath([entry.realRoot], entry.resolvedPath);
      return resolved.ok && resolved.resolved === entry.resolvedPath && resolved.kind === 'web';
    };
    const result = isHtml
      ? (await validateWorkspaceEntry() ? await readPreviewFile([entry.realRoot], entry.resolvedPath) : null)
      : await readPreviewStaticAsset(entry.resolvedPath, relative, validateWorkspaceEntry);
    if (!result?.ok || !isCurrent()) {
      writeEmpty(res, result && !result.ok && result.reason === 'not-allowed' ? 403 : 404);
      return;
    }
    previewTickets.delete(ticket);
    previewTickets.set(ticket, entry);
    const maxAge = Math.min(300, Math.max(0, Math.floor((entry.expiresAt - Date.now()) / 1000)));
    if (!isHtml) {
      res.setHeader('Vary', 'Origin');
      // Sandboxed documents use an opaque origin for font and module requests.
      if (req.headers.origin === 'null') res.setHeader('Access-Control-Allow-Origin', 'null');
    }
    res.writeHead(200, {
      'Content-Type': isHtml ? 'text/html; charset=utf-8' : result.mime,
      'Content-Length': result.data.byteLength,
      'Cache-Control': isHtml ? 'no-store' : `private, max-age=${maxAge}`,
      'Content-Security-Policy': isHtml ? buildPreviewCsp(req.headers.host, ticket) : "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(result.data);
  };

  const parseClientApkTarget = (raw: Buffer): ClientUpdateTarget | null => {
    const body = safeJsonParse(raw.toString('utf8'));
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
    const target = (body as { target?: unknown }).target;
    return isClientUpdateTarget(target) ? target : null;
  };

  const handleClientUpdateCheck = async (res: http.ServerResponse, target: ClientUpdateTarget | null): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const versionFields = { hostVersion: await hostVersion };
    if (target === null) {
      writeJson(res, 400, { ok: false, code: 'INVALID_TARGET', ...versionFields });
      return;
    }
    let resolved: ResolvedClientApk<ClientUpdateTarget> | null;
    try {
      resolved = await resolveClientUpdate(target);
    } catch {
      writeJson(res, 500, { ok: false, code: 'APK_RESOLVE_FAILED', ...versionFields });
      return;
    }
    if (!resolved) {
      writeJson(res, 200, { ok: true, available: false, target, ...versionFields });
      return;
    }
    writeJson(res, 200, {
      ok: true,
      available: true,
      target: resolved.target,
      version: resolved.version,
      buildTimeMs: resolved.buildTimeMs,
      sizeBytes: resolved.sizeBytes,
      sha256: resolved.sha256,
      filename: resolved.filename,
      ...versionFields,
    });
  };

  const createClientUpdateTicket = async (
    deviceId: string,
    target: ClientUpdateTarget,
  ): Promise<ClientUpdateTicketGrant | 'resolve-failed' | 'not-found' | 'device-rejected'> => {
    let resolved: ResolvedClientApk<ClientUpdateTarget> | null;
    try {
      resolved = await resolveClientUpdate(target);
    } catch {
      return 'resolve-failed';
    }
    if (!resolved) return 'not-found';
    if (!deps.resolveDeviceSecret(deviceId) || lockout.isLocked(deviceId)) return 'device-rejected';
    const now = Date.now();
    for (const [existingTicket, entry] of clientUpdateTickets) {
      if (entry.expiresAt <= now) clientUpdateTickets.delete(existingTicket);
    }
    while (clientUpdateTickets.size >= MAX_CLIENT_UPDATE_TICKETS) {
      const oldest = clientUpdateTickets.keys().next().value;
      if (oldest === undefined) break;
      clientUpdateTickets.delete(oldest);
    }
    const ticket = randomBytes(32).toString('hex');
    const safeFilename = resolved.target === 'windows' ? resolved.filename
      : resolved.filename.replace(/[^A-Za-z0-9._-]/g, '_') || 'ai-stro-update.apk';
    clientUpdateTickets.set(ticket, {
      deviceId,
      target: resolved.target,
      filePath: resolved.filePath,
      filename: safeFilename,
      sha256: resolved.sha256,
      sizeBytes: resolved.sizeBytes,
      buildTimeMs: resolved.buildTimeMs,
      expiresAt: now + CLIENT_UPDATE_TICKET_TTL_MS,
    });
    return {
      ticket,
      urlPath: CLIENT_UPDATE_APK_PREFIX + ticket,
      target: resolved.target,
      version: resolved.version,
      buildTimeMs: resolved.buildTimeMs,
      sizeBytes: resolved.sizeBytes,
      sha256: resolved.sha256,
      filename: safeFilename,
    };
  };

  const handleClientUpdateTicket = async (
    res: http.ServerResponse,
    deviceId: string,
    raw: Buffer,
  ): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const target = parseClientApkTarget(raw);
    if (target === null) {
      writeJson(res, 400, { ok: false, code: 'INVALID_TARGET' });
      return;
    }
    const grant = await createClientUpdateTicket(deviceId, target);
    if (grant === 'resolve-failed') writeJson(res, 500, { ok: false, code: 'APK_RESOLVE_FAILED' });
    else if (grant === 'not-found') writeJson(res, 404, { ok: false, code: 'APK_NOT_FOUND' });
    else if (grant === 'device-rejected') writeEmpty(res, 404);
    else writeJson(res, 200, { ok: true, ...grant });
  };

  const serveClientUpdateApk = async (res: http.ServerResponse, pathname: string): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const ticket = pathname.slice(CLIENT_UPDATE_APK_PREFIX.length);
    if (!/^[0-9a-f]{64}$/.test(ticket)) {
      writeEmpty(res, 404);
      return;
    }
    const entry = clientUpdateTickets.get(ticket);
    const isValidEntry = () => Boolean(
      entry
      && clientUpdateTickets.get(ticket) === entry
      && entry.expiresAt > Date.now()
      && deps.resolveDeviceSecret(entry.deviceId)
      && !lockout.isLocked(entry.deviceId),
    );
    if (!entry || !isValidEntry()) {
      clientUpdateTickets.delete(ticket);
      writeEmpty(res, 404);
      return;
    }
    const file = await open(entry.filePath, 'r').catch(() => undefined);
    const info = await file?.stat().catch(() => undefined);
    const windows = entry.target === 'windows';
    if (!file || !info?.isFile() || !isValidEntry()
      || (windows && (info.size !== entry.sizeBytes || Math.floor(info.mtimeMs) !== entry.buildTimeMs))) {
      await file?.close();
      if (!isValidEntry()) clientUpdateTickets.delete(ticket);
      writeEmpty(res, 404);
      return;
    }
    if (windows) clientUpdateTickets.delete(ticket);
    if (res.destroyed) {
      await file.close();
      return;
    }

    await new Promise<void>((resolve) => {
      const stream = file.createReadStream();
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      stream.on('error', () => {
        stream.destroy();
        if (!res.headersSent) {
          writeEmpty(res, 404);
        } else if (!res.writableEnded) {
          res.destroy();
        }
        finish();
      });
      res.on('close', () => {
        stream.destroy();
        finish();
      });
      res.on('finish', finish);
      res.writeHead(200, {
        'Content-Type': windows ? 'application/octet-stream' : 'application/vnd.android.package-archive',
        'Content-Length': String(info.size),
        'Content-Disposition': `attachment; filename="${entry.filename}"`,
        'X-AIStro-Apk-Sha256': entry.sha256,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      stream.pipe(res);
    });
  };

  const handlePairExchange = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    remoteAddress: string,
    rawBody: Buffer,
  ): Promise<void> => {
    const body = safeJsonParse(rawBody.toString('utf8'));
    const pairSessionId = (body as { pairSessionId?: unknown } | null)?.pairSessionId;
    if (typeof pairSessionId !== 'string') {
      writeEmpty(res, 404);
      return;
    }
    const pairVerified = verifyRemoteRequest({
      headers: req.headers,
      method: 'POST',
      pathWithQuery: PAIR_EXCHANGE_PATH,
      rawBody,
      pairingSessionId: pairSessionId,
      resolveDeviceSecret: (id) => deps.resolvePairingSecret?.(id),
      replayGuard: nonceGuard,
    });
    if (!pairVerified.ok) {
      if (pairVerified.reason === 'timestamp-out-of-window') {
        writeJson(res, 401, { ok: false, code: 'TIMESTAMP_SKEW' });
        return;
      }
      writeEmpty(res, 404);
      return;
    }

    const lockKey = PAIR_LOCKOUT_KEY_PREFIX + pairSessionId;
    if (pairLockout.isLocked(lockKey)) {
      writeJson(res, 423, { ok: false, code: 'LOCKED' });
      return;
    }
    if (pairingInProgress.has(pairSessionId)) {
      writeJson(res, 429, { ok: false, code: 'PAIRING_BUSY' });
      return;
    }
    pairingInProgress.add(pairSessionId);
    // 교환이 성공하면 세션이 소각되므로 응답 암호화에 쓸 시크릿을 먼저 읽는다.
    const pairSecret = (body as { enc?: unknown }).enc === PAIR_RESPONSE_ENC
      ? deps.resolvePairingSecret?.(pairSessionId)
      : undefined;
    let outcome: PairingExchangeResult | null;
    try {
      outcome = await deps.exchangePairing({ body, remoteAddress });
    } catch {
      outcome = null;
    } finally {
      pairingInProgress.delete(pairSessionId);
    }
    if (outcome === null || typeof outcome !== 'object' || typeof outcome.accessToken !== 'string') {
      const { locked } = pairLockout.recordFailure(lockKey);
      if (locked) deps.discardPairingSession?.(pairSessionId);
      writeJson(res, locked ? 423 : 401, { ok: false, code: locked ? 'LOCKED' : 'PAIRING_FAILED' });
      return;
    }
    pairLockout.reset(lockKey);
    writeJson(res, 200, pairSecret ? encryptPairingResponse(pairSecret, pairSessionId, outcome) : outcome);
  };

  const handleAuthRefresh = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    deviceId: string,
    remoteAddress: string,
    rawBody: Buffer,
  ): Promise<void> => {
    const body = safeJsonParse(rawBody.toString('utf8'));
    let outcome: TokenRefreshResult | null;
    try {
      outcome = await deps.refreshAccessToken({ body, deviceId, remoteAddress });
    } catch {
      outcome = null;
    }
    if (outcome === null || typeof outcome !== 'object' || typeof outcome.accessToken !== 'string') {
      const { locked } = lockout.recordFailure(deviceId);
      writeJson(res, locked ? 423 : 401, { ok: false, code: locked ? 'LOCKED' : 'REFRESH_REJECTED' });
      return;
    }
    writeJson(res, 200, outcome);
  };

  const resolveTrustTier = (deviceId: string): DeviceTrustTier => {
    if (!deps.resolveDeviceTrustTier) return 'standard';
    try {
      return normalizeDeviceTrustTier(deps.resolveDeviceTrustTier(deviceId));
    } catch {
      return 'standard';
    }
  };

  const handleVoiceBrainstormCompletion = async (
    res: http.ServerResponse, deviceId: string, raw: Buffer,
  ): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const tier = deps.resolveDeviceTrustTier ? deps.resolveDeviceTrustTier(deviceId) : 'standard';
      if (tier !== 'standard' && tier !== 'trusted') {
        writeJson(res, 403, { ok: false, code: 'TRUST_TIER_READONLY', message: '이 기기에는 음성 브레인스토밍 실행 권한이 없습니다.' });
        return;
      }
      if (deps.isEstop?.()) throw new VoiceBrainstormError(423);
      const input = safeJsonParse(raw.toString('utf8'));
      if (!isVoiceBrainstormRequest(input)) throw new VoiceBrainstormError(400);
      if (!deps.runVoiceBrainstormCompletion) {
        writeJson(res, 503, { ok: false, message: 'PC에서 음성 브레인스토밍을 사용할 수 없습니다.' });
        return;
      }
      const { text, provider } = await deps.runVoiceBrainstormCompletion(input);
      if (deps.isEstop?.()) throw new VoiceBrainstormError(423);
      writeJson(res, 200, { ok: true, text, provider });
    } catch (error) {
      const status = error instanceof VoiceBrainstormError ? error.status : 502;
      writeJson(res, status, { ok: false, message: new VoiceBrainstormError(status).message });
    }
  };

  const resolveTotp = async (
    body: unknown,
    headers: http.IncomingHttpHeaders,
    deviceId: string,
  ): Promise<'ok' | 'TOTP_REQUIRED' | 'TOTP_INVALID' | 'LOCKED'> => {
    if (lockout.isLocked(deviceId)) return 'LOCKED';
    const code = parseTotp(body, headers);
    if (code === null) return 'TOTP_REQUIRED';
    if (totpInProgress.has(deviceId)) return 'TOTP_INVALID';
    totpInProgress.add(deviceId);
    let valid = false;
    try {
      valid = Boolean(await deps.verifyTotp(code));
    } catch {
      valid = false;
    } finally {
      totpInProgress.delete(deviceId);
    }
    if (lockout.isLocked(deviceId)) return 'LOCKED';
    if (valid) return 'ok';
    return lockout.recordFailure(deviceId).locked ? 'LOCKED' : 'TOTP_INVALID';
  };

  const handleInvoke = async (
    res: http.ServerResponse,
    deviceId: string,
    channel: string,
    rawBody: Buffer,
    headers: http.IncomingHttpHeaders,
  ): Promise<void> => {
    const body = safeJsonParse(rawBody.toString('utf8'));
    if (body === undefined || typeof body !== 'object' || body === null || Array.isArray(body)) {
      writeJson(res, 400, { ok: false, code: 'INVALID_BODY' });
      return;
    }
    const record = body as Record<string, unknown>;
    let request = record.request;
    let readonlyAction = isRemoteReadonlyChannel(channel);
    if (channel === 'remote-host:commander-lease' || channel === 'remote-host:emulator-mirror') {
      const parsed = INVOKE_SCHEMAS[channel].safeParse(request);
      if (!parsed.success) {
        writeJson(res, 400, { ok: false, code: 'INVALID_BODY' });
        return;
      }
      request = parsed.data;
      const { action } = parsed.data;
      if (action === 'host-reclaim') {
        writeJson(res, 403, { ok: false, code: 'LOCAL_ONLY_ACTION' });
        return;
      }
      readonlyAction = action === 'get' || action === 'status';
    }
    // 세션 시작 없는 `chat:open`(start:false)은 라이브 세션 ID·상태만 읽는 순수 조회다.
    if (channel === 'chat:open' && (request as { start?: unknown } | null)?.start === false) {
      readonlyAction = true;
    }
    const policy = classifyRemoteInvokeChannel(channel, request);
    if (policy === 'FORBIDDEN') {
      writeEmpty(res, 404);
      return;
    }
    if (policy === 'LOCAL_ONLY') {
      writeJson(res, 403, { ok: false, code: 'LOCAL_ONLY_CHANNEL' });
      return;
    }
    const trustTier = resolveTrustTier(deviceId);
    if (trustTier === 'readonly') {
      // 관제 전용 기기: 읽기 전용 조회 채널만 허용하고 쓰기·전송·승인·변경은 신뢰 등급과 무관하게 차단한다.
      if (policy !== 'ALLOW' || !readonlyAction) {
        writeJson(res, 403, { ok: false, code: 'TRUST_TIER_READONLY' });
        return;
      }
    } else if (policy === 'TOTP_REQUIRED' && trustTier !== 'trusted') {
      // 신뢰 기기(trusted)는 TOTP_REQUIRED 채널도 X-AIStro-Totp 없이 1탭 즉시 허용한다.
      const totp = await resolveTotp(record, headers, deviceId);
      if (totp !== 'ok') {
        writeJson(res, totp === 'LOCKED' ? 423 : 403, { ok: false, code: totp });
        return;
      }
    }
    if (channel === 'remote-host:emulator-mirror' && deps.isEstop?.()) {
      const action = (request as IpcInvokeMap['remote-host:emulator-mirror']['request']).action;
      if (action === 'start' || action === 'input') {
        writeJson(res, 403, { ok: false, code: 'ESTOP_ACTIVE' });
        return;
      }
    }
    const rejection = readonlyAction ? undefined : checkCommander(deviceId, channel);
    const response = rejection ?? await runOnce(
      { deviceId, route: `invoke:${channel}`, record, headers, payload: request, repeatable: readonlyAction },
      async () => {
        try {
          const data = channel === 'remote-host:commander-lease'
            ? applyCommanderLease(deviceId, request as IpcInvokeMap['remote-host:commander-lease']['request'])
            : await deps.invoke(channel, request);
          return { status: 200, body: encodeJson({ ok: true, data }) };
        } catch {
          return { status: 500, body: encodeJson({ ok: false, code: 'INVOKE_FAILED' }) };
        }
      },
    );
    if ('code' in response) writeJson(res, response.status, trafficError(response));
    else writeJsonText(res, response.status, response.body);
  };

  const applyCommanderLease = (
    deviceId: string,
    { action, ttlMs }: IpcInvokeMap['remote-host:commander-lease']['request'],
  ): IpcInvokeMap['remote-host:commander-lease']['response'] => {
    if (action === 'acquire') {
      const deviceName = deps.resolveDeviceName?.(deviceId) ?? deviceId;
      const result = commanderLease.acquireExclusive({ deviceId, deviceName }, ttlMs);
      return commanderLeaseResponse(commanderLease.getState(), result.ok, result.ok ? undefined : result.code);
    }
    if (action === 'release') {
      const result = commanderLease.release(deviceId);
      return commanderLeaseResponse(result.state, result.released, result.released ? undefined : 'LEASE_NOT_HELD');
    }
    return commanderLeaseResponse(commanderLease.getState());
  };

  const executeSend = async (
    deviceId: string,
    channel: string,
    record: Record<string, unknown>,
    headers: http.IncomingHttpHeaders,
  ): Promise<SendResult> => {
    if (lockout.isLocked(deviceId)) return { legacy: true, status: 423, code: 'LOCKED' };
    const payload = record.payload;
    const approvalId = (payload as { approvalId?: unknown } | null)?.approvalId;
    let approvalRequiresTotp = true;
    if (channel === 'chat:approval-decide' && typeof approvalId === 'string' && approvalId.length > 0) {
      try {
        approvalRequiresTotp = deps.resolveApprovalRequiresTotp?.(approvalId) !== false;
      } catch {
        // The server requires TOTP when the approval lookup fails.
      }
    }
    const policy = classifyRemoteSendChannel(channel, payload, { approvalRequiresTotp });
    if (policy === 'FORBIDDEN') return { legacy: true, status: 404, code: 'FORBIDDEN' };
    if (policy === 'LOCAL_ONLY') return { legacy: true, status: 403, code: 'LOCAL_ONLY_CHANNEL' };
    const trustTier = resolveTrustTier(deviceId);
    if (trustTier === 'readonly') {
      // 관제 전용 기기: E-STOP 발동 외의 모든 전송은 차단한다. 해제(`active: false`)도 거부한다.
      if (channel !== ESTOP_CHANNEL) return { legacy: true, status: 403, code: 'TRUST_TIER_READONLY' };
      if (policy !== 'ALLOW') return { legacy: true, status: 403, code: 'FORBIDDEN' };
    } else if (policy === 'TOTP_REQUIRED' && trustTier !== 'trusted') {
      const code = await resolveTotp(record, headers, deviceId);
      if (code !== 'ok') return { legacy: true, status: code === 'LOCKED' ? 423 : 403, code };
    }
    if (!deps.resolveDeviceSecret(deviceId)) return { legacy: true, status: 404, code: 'FORBIDDEN' };
    const run = async (): Promise<SendResult> => {
      const rejection = resolveApproval(deviceId, channel, payload);
      if (rejection !== undefined) return rejection;
      try {
        await deps.send(channel, payload);
        if (channel === ESTOP_CHANNEL && deps.isEstop?.()) peerRegistry.cancelAllPending('E-STOP');
        return { legacy: true, status: 204, code: 'OK' };
      } catch {
        return { legacy: true, status: 500, code: 'SEND_FAILED' };
      }
    };
    // E-STOP은 단독 제어·멱등 창과 무관하게 매번 실행한다.
    if (channel === ESTOP_CHANNEL) return run();
    const rejection = checkCommander(deviceId, channel);
    if (rejection !== undefined) return rejection;
    const response = await runOnce(
      { deviceId, route: `send:${channel}`, record, headers, payload, repeatable: false },
      async () => {
        const result = await run();
        return { status: result.status, body: JSON.stringify(result) };
      },
    );
    return 'code' in response ? response : JSON.parse(response.body) as SendResult;
  };

  const handleHttpRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const pathWithQuery = req.url ?? '/';
    const pathname = pathWithQuery.split('?', 1)[0]!;
    const remoteAddress = req.socket.remoteAddress ?? 'unknown';
    const completeVoiceBrainstorm = method === 'POST' && pathWithQuery === VOICE_BRAINSTORM_COMPLETE_PATH;

    const corsAllowed = applyClientCorsHeaders(req, res);
    res.setHeader('X-AIStro-Server-Time', String(Date.now()));
    res.setHeader('X-AIStro-Server-Tz-Offset', String(new Date().getTimezoneOffset()));
    if (method === 'GET' && pathname.startsWith(PREVIEW_PREFIX)) {
      await servePreview(req, res, pathname);
      return;
    }
    if (method === 'GET' && pathname.startsWith(CLIENT_UPDATE_APK_PREFIX)) {
      await serveClientUpdateApk(res, pathname);
      return;
    }
    if (method === 'OPTIONS') {
      if (corsAllowed && pathWithQuery.startsWith('/api/v1/')) {
        writeEmpty(res, 204);
      } else {
        res.setHeader('Connection', 'close');
        writeEmpty(res, 404);
      }
      return;
    }

    const pairing = method === 'POST' && pathWithQuery === PAIR_EXCHANGE_PATH;
    const auth = readRemoteAuthHeaders(req.headers, undefined, undefined, pairing);
    if (!auth.ok) {
      res.setHeader('Connection', 'close');
      // 페어링만 시계 오차를 401로 돌려 준다. 그 외 경로는 기존처럼 빈 404다.
      if (pairing && auth.reason === 'timestamp-out-of-window') {
        writeJson(res, 401, { ok: false, code: 'TIMESTAMP_SKEW' });
        return;
      }
      if (completeVoiceBrainstorm) writeJson(res, 401, { ok: false, code: 'UNAUTHORIZED' });
      else writeEmpty(res, 404);
      return;
    }
    if (!pairing && !deps.resolveDeviceSecret(auth.deviceId)) {
      res.setHeader('Connection', 'close');
      writeEmpty(res, 404);
      return;
    }

    if (pairing) {
      const raw = await readRequestBody(req, maxBodyBytes);
      if (raw === 'too-large') {
        writeEmpty(res, 404);
        return;
      }
      await handlePairExchange(req, res, remoteAddress, raw);
      return;
    }

    const raw = await readRequestBody(req, maxBodyBytes);
    if (raw === 'too-large') {
      writeEmpty(res, 413);
      return;
    }

    const gate = verifyGate(req, method, pathWithQuery, raw);
    if (!gate.ok) {
      if (completeVoiceBrainstorm) writeJson(res, 401, { ok: false, code: 'UNAUTHORIZED' });
      else writeEmpty(res, 404);
      return;
    }

    if (method === 'GET' && pathWithQuery === HEALTH_PATH) {
      writeJson(res, 200, {
        hostId: deps.hostId,
        version,
        estop: Boolean(deps.isEstop?.() ?? false),
        lastSeq: ringBuffer.latestSeq,
        bootId: ringBuffer.bootId,
        ...(deps.resolveDeviceTrustTier ? { trustTier: resolveTrustTier(gate.deviceId) } : {}),
      });
      return;
    }

    if (lockout.isLocked(gate.deviceId)) {
      writeJson(res, 423, { ok: false, code: 'LOCKED' });
      return;
    }

    if (method === 'POST' && pathWithQuery === AUTH_REFRESH_PATH) {
      await handleAuthRefresh(req, res, gate.deviceId, remoteAddress, raw);
      return;
    }

    const invoke = pathname.startsWith(IPC_INVOKE_PREFIX);
    const send = pathname.startsWith(IPC_SEND_PREFIX);
    const issueTicket = pathWithQuery === WS_TICKET_PATH;
    const issuePreview = pathWithQuery === PREVIEW_TICKET_PATH;
    const checkClientUpdate = (method === 'GET' && pathname === CLIENT_UPDATE_CHECK_PATH)
      || (method === 'POST' && pathWithQuery === CLIENT_UPDATE_CHECK_PATH);
    const issueClientUpdate = pathWithQuery === CLIENT_UPDATE_TICKET_PATH;
    if (checkClientUpdate || (method === 'POST' && (invoke || send || issueTicket || issuePreview || issueClientUpdate || completeVoiceBrainstorm))) {
      if (!(await requireSecondLayer(req, gate.deviceId))) {
        const locked = lockout.isLocked(gate.deviceId);
        writeJson(res, locked ? 423 : 401, { ok: false, code: locked ? 'LOCKED' : 'UNAUTHORIZED' });
        return;
      }
      if (completeVoiceBrainstorm) {
        await handleVoiceBrainstormCompletion(res, gate.deviceId, raw);
        return;
      }
      if (checkClientUpdate) {
        const queryTarget = new URLSearchParams(pathWithQuery.slice(pathname.length)).get('target');
        const target = method === 'POST' ? parseClientApkTarget(raw) : isClientUpdateTarget(queryTarget) ? queryTarget : null;
        await handleClientUpdateCheck(res, target);
        return;
      }
      if (issueClientUpdate) {
        await handleClientUpdateTicket(res, gate.deviceId, raw);
        return;
      }
      if (issuePreview) {
        await issuePreviewTicket(res, gate.deviceId, raw);
        return;
      }
      if (issueTicket) {
        const now = Date.now();
        for (const [ticket, entry] of tickets) {
          if (entry.expiresAt > now) break;
          tickets.delete(ticket);
        }
        if (tickets.size >= MAX_WS_TICKETS) {
          writeJson(res, 429, { ok: false, code: 'WS_TICKET_LIMIT' });
          return;
        }
        const ticket = randomBytes(32).toString('base64url');
        tickets.set(ticket, { deviceId: gate.deviceId, expiresAt: now + WS_TICKET_TTL_MS });
        res.setHeader('Cache-Control', 'no-store');
        writeJson(res, 200, { ticket });
        return;
      }
      if (invoke) {
        const channel = decodeURIComponent(pathname.slice(IPC_INVOKE_PREFIX.length));
        await handleInvoke(res, gate.deviceId, channel, raw, req.headers);
        return;
      }
      const channel = decodeURIComponent(pathname.slice(IPC_SEND_PREFIX.length));
      const body = safeJsonParse(raw.toString('utf8'));
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        writeJson(res, 400, { ok: false, code: 'INVALID_BODY' });
        return;
      }
      const result = await executeSend(gate.deviceId, channel, body as Record<string, unknown>, req.headers);
      if (result.status === 204 || result.status === 404) writeEmpty(res, result.status);
      else writeJson(res, result.status, 'legacy' in result ? { ok: false, code: result.code } : trafficError(result));
      return;
    }

    writeEmpty(res, 404);
  };

  const handleWsUpgrade = async (
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    const reject = () => {
      try {
        socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      } catch {
        // 무시
      }
      socket.destroy();
    };

    const pathWithQuery = req.url ?? '/';
    const queryIndex = pathWithQuery.indexOf('?');
    const pathname = queryIndex >= 0 ? pathWithQuery.slice(0, queryIndex) : pathWithQuery;
    if (pathname !== WS_EVENTS_PATH) {
      reject();
      return;
    }
    const upgradeHeader = typeof req.headers.upgrade === 'string' ? req.headers.upgrade.toLowerCase() : '';
    const key = req.headers['sec-websocket-key'];
    if (upgradeHeader !== 'websocket' || typeof key !== 'string' || key.length === 0) {
      reject();
      return;
    }

    const query = new URLSearchParams(queryIndex >= 0 ? pathWithQuery.slice(queryIndex + 1) : '');
    const ticket = query.get('ticket');
    let deviceId: string;
    if (ticket !== null) {
      const entry = tickets.get(ticket);
      tickets.delete(ticket);
      if (!entry || entry.expiresAt <= Date.now() || !deps.resolveDeviceSecret(entry.deviceId)
        || lockout.isLocked(entry.deviceId)) {
        reject();
        return;
      }
      deviceId = entry.deviceId;
    } else {
      const gate = verifyGate(req, 'GET', pathWithQuery, Buffer.alloc(0));
      if (!gate.ok || lockout.isLocked(gate.deviceId) || !(await requireSecondLayer(req, gate.deviceId))
        || !deps.resolveDeviceSecret(gate.deviceId)) {
        reject();
        return;
      }
      deviceId = gate.deviceId;
    }
    if (socket.destroyed) return;
    const afterSeqRaw = query.get('afterSeq');
    const afterSeq = afterSeqRaw !== null && afterSeqRaw !== '' && Number.isFinite(Number(afterSeqRaw))
      ? Number(afterSeqRaw)
      : 0;

    const accept = createHash('sha1').update(`${key}${WS_GUID}`, 'utf8').digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const tunable = socket as Duplex & {
      setTimeout?(ms: number): void;
      setNoDelay?(noDelay?: boolean): void;
      setKeepAlive?(enable?: boolean, initialDelay?: number): void;
    };
    tunable.setTimeout?.(0);
    tunable.setNoDelay?.(true);
    tunable.setKeepAlive?.(true, 15_000);

    const client: ActiveWsSocket = {
      socket, deviceId, chunks: head.length ? [head] : [], bufferedBytes: head.length,
      closed: false, handlingSend: false,
      clientClass: readClientClass(query.get('client')),
      mirrorSubscribed: query.get('mirror') === '1',
    };
    sockets.add(client);
    socket.on('close', () => closeClient(client, false));
    socket.on('error', () => closeClient(client, false));
    socket.on('data', (chunk: Buffer) => {
      client.chunks.push(chunk);
      client.bufferedBytes += chunk.length;
      processWsBuffer(client);
    });

    const replay = ringBuffer.getAfter(afterSeq);
    const estopActive = Boolean(deps.isEstop?.() ?? false);
    sendJsonFrame(client, {
      type: 'host-status',
      bootId: ringBuffer.bootId,
      currentSeq: replay.latestSeq,
      estop: estopActive,
    });
    if (replay.resyncRequired) {
      sendJsonFrame(client, {
        type: 'resync-required',
        currentSeq: replay.latestSeq,
        bootId: ringBuffer.bootId,
      });
    } else {
      const replayEvents = replay.events.filter((event) => event.channel !== 'remote-host:emulator-frame');
      let replayIndex = 0;
      const sendReplayChunk = (): void => {
        if (client.closed) return;
        const end = Math.min(replayIndex + REPLAY_CHUNK_SIZE, replayEvents.length);
        for (; replayIndex < end; replayIndex += 1) {
          const event = replayEvents[replayIndex]!;
          sendJsonFrame(client, { seq: event.seq, channel: event.channel, at: event.at, payload: event.payload });
        }
        if (replayIndex < replayEvents.length) setImmediate(sendReplayChunk);
      };
      sendReplayChunk();
    }
    processWsBuffer(client);
    if (!client.closed && !client.handlingSend) socket.resume();
  };

  const processWsBuffer = (client: ActiveWsSocket): void => {
    if (client.bufferedBytes > maxWsBufferedBytes) {
      closeClient(client, false);
      return;
    }
    // The longest masked frame header is 14 bytes.
    const header = Buffer.allocUnsafe(14);
    while (!client.closed && !client.handlingSend && client.bufferedBytes >= 2) {
      let copied = 0;
      for (const chunk of client.chunks) {
        copied += chunk.copy(header, copied, 0, Math.min(header.length - copied, chunk.length));
        if (copied === header.length) break;
      }
      const b0 = header[0]!;
      const b1 = header[1]!;
      const opcode = b0 & 0x0f;
      const fin = (b0 & 0x80) !== 0;
      const control = opcode >= 0x8;
      const marker = b1 & 0x7f;
      if (!(b1 & 0x80) || (b0 & 0x70) !== 0 || (control && (!fin || marker > 125))
        || ![0x0, 0x1, 0x8, 0x9, 0xa].includes(opcode)
        || (!control && (opcode === 0x0) !== (client.fragmentedText !== undefined))) {
        closeClient(client, false);
        return;
      }
      const maskOffset = marker === 127 ? 10 : marker === 126 ? 4 : 2;
      const headerBytes = maskOffset + 4;
      if (copied < headerBytes) return;
      const length = marker === 127 ? Number(header.readBigUInt64BE(2))
        : marker === 126 ? header.readUInt16BE(2) : marker;
      const messageBytes = length + (opcode === 0x0 ? client.fragmentedText!.bytes : 0);
      if (messageBytes > MAX_WS_TEXT_BYTES || (opcode === 0x8 && length === 1)
        || (marker === 127 && length < 65_536) || (marker === 126 && length < 126)) {
        closeClient(client, false);
        return;
      }
      const frameBytes = headerBytes + length;
      if (client.bufferedBytes < frameBytes) return;
      const payload = Buffer.allocUnsafe(length);
      let consumed = 0;
      let chunksRead = 0;
      for (const chunk of client.chunks) {
        const take = Math.min(frameBytes - consumed, chunk.length);
        const start = Math.max(0, headerBytes - consumed);
        if (start < take) chunk.copy(payload, consumed + start - headerBytes, start, take);
        consumed += take;
        if (take === chunk.length) chunksRead += 1;
        else client.chunks[chunksRead] = chunk.subarray(take);
        if (consumed === frameBytes) break;
      }
      if (chunksRead > 0) client.chunks.splice(0, chunksRead);
      client.bufferedBytes -= frameBytes;
      for (let i = 0; i < length; i += 1) payload[i] = payload[i]! ^ header[maskOffset + (i % 4)]!;
      if (control || (opcode === 0x1 && fin)) {
        handleWsFrame(client, opcode, payload);
        continue;
      }
      const text = client.fragmentedText ?? { chunks: [], bytes: 0 };
      if (payload.length) text.chunks.push(payload);
      text.bytes = messageBytes;
      if (fin) {
        client.fragmentedText = undefined;
        handleWsFrame(client, 0x1, Buffer.concat(text.chunks, text.bytes));
      } else {
        client.fragmentedText = text;
      }
    }
  };

  const handleWsFrame = (client: ActiveWsSocket, opcode: number, payload: Buffer): void => {
    if (opcode === 0x8) {
      closeClient(client, true);
      return;
    }
    if (opcode === 0x9) {
      sendFrame(client, 0xa, payload);
      return;
    }
    if (opcode === 0xa) return;
    if (opcode !== 0x1) return;
    let parsed: unknown;
    try {
      parsed = safeJsonParse(wsTextDecoder.decode(payload));
    } catch {
      closeClient(client, false);
      return;
    }
    if (parsed === undefined || typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    const message = parsed as Record<string, unknown>;
    if (message.type === 'client-hello' || message.type === 'mirror-subscribe') {
      if (message.type === 'client-hello') {
        const kind = message.clientClass;
        if (kind === 'phone' || kind === 'tablet' || kind === 'desktop') client.clientClass = kind;
        if (typeof message.mirror === 'boolean') client.mirrorSubscribed = message.mirror;
      } else {
        client.mirrorSubscribed = message.enabled === true;
      }
      return;
    }
    if (message.type === 'peer-hello' || message.type === 'peer-heartbeat' || message.type === 'peer-action-result') {
      if (!deps.resolveDeviceSecret(client.deviceId) || lockout.isLocked(client.deviceId)) {
        closeClient(client, false);
        return;
      }
      const owner = peerSockets.get(client.deviceId);
      if (message.type === 'peer-action-result') {
        if (owner === client && typeof message.requestId === 'string' && typeof message.ok === 'boolean') {
          peerRegistry.handleActionResult(client.deviceId, {
            type: message.type, requestId: message.requestId, ok: message.ok, result: message.result,
            ...(typeof message.code === 'string' ? { code: message.code } : {}),
            ...(typeof message.reason === 'string' ? { reason: message.reason } : {}),
          });
        }
        return;
      }
      if (message.type === 'peer-heartbeat' && owner !== client) return;
      const hello = parsePeerHello(message.type === 'peer-heartbeat' ? { ...client.peerHello, ...message } : message);
      if (!hello) return;
      if (owner && owner !== client) closeClient(owner, false);
      peerSockets.set(client.deviceId, client);
      client.peerHello = hello;
      peerRegistry.upsertPeer(client.deviceId, hello, (frame) => {
        if (client.closed || client.socket.destroyed || peerSockets.get(client.deviceId) !== client) return 'PEER_DISCONNECTED';
        const secret = deps.resolveDeviceSecret(client.deviceId);
        if (!secret || lockout.isLocked(client.deviceId)) {
          closeClient(client, false);
          return 'PEER_DISCONNECTED';
        }
        if (frame.type === 'peer-action-request') {
          if (peerEstopActive || deps.isEstop?.()) return 'PEER_ESTOP';
          if (runningHostVersion === '0.0.0' || client.peerHello?.appVersion !== runningHostVersion) return 'PEER_VERSION_MISMATCH';
        }
        sendJsonFrame(client, signHostControlFrame(secret, frame));
        if (client.closed) return 'PEER_DISCONNECTED';
      });
      return;
    }
    if (message.type === 'ping') {
      sendJsonFrame(client, {
        type: 'pong',
        ts: message.ts ?? null,
        serverTimeMs: Date.now(),
        serverTzOffsetMin: new Date().getTimezoneOffset(),
      });
      return;
    }
    if (message.type !== 'send' || typeof message.channel !== 'string'
      || (typeof message.id !== 'string' && typeof message.id !== 'number')) return;
    const { id, channel } = message;
    client.handlingSend = true;
    client.socket.pause();
    void executeSend(client.deviceId, channel, message, {}).then(result => {
      sendJsonFrame(client, {
        type: 'send-result', id, ok: result.status === 204, code: result.code,
        ...('legacy' in result ? {} : { ...trafficError(result), status: result.status }),
      });
      client.handlingSend = false;
      processWsBuffer(client);
      if (!client.closed && !client.handlingSend) client.socket.resume();
    }).catch(() => closeClient(client, false));
  };

  const server = http.createServer({ connectionsCheckingInterval: 1000 }, (req, res) => {
    void handleHttpRequest(req, res).catch(() => {
      if (!res.headersSent) writeEmpty(res, 404);
      else res.end();
    });
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  server.on('upgrade', (req, socket, head) => {
    const duplex = socket as Duplex;
    duplex.on('error', () => undefined);
    if (sockets.size + pendingUpgrades.size >= MAX_WS_CONNECTIONS) {
      duplex.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    duplex.pause();
    pendingUpgrades.add(duplex);
    const timer = setTimeout(() => duplex.destroy(), server.headersTimeout);
    const release = () => {
      clearTimeout(timer);
      pendingUpgrades.delete(duplex);
    };
    duplex.once('close', release);
    void handleWsUpgrade(req, duplex, head).catch(() => {
      try {
        duplex.destroy();
      } catch {
        // 무시
      }
    }).finally(() => {
      duplex.off('close', release);
      release();
    });
  });

  let deltaTimer: ReturnType<typeof setTimeout> | null = null;
  const deltaBuckets = new Map<string, { sessionId: string; events: Record<string, unknown>[] }>();
  let flushingDeltas = false;
  let deltaBytes = 0;

  const enqueueTextDelta = (payload: unknown): void => {
    const source = payload as { sessionId?: unknown; events?: unknown[] };
    const sessionId = typeof source.sessionId === 'string' ? source.sessionId : '';
    let bucket = deltaBuckets.get(sessionId);
    if (!bucket) {
      bucket = { sessionId, events: [] };
      deltaBuckets.set(sessionId, bucket);
    }
    for (const raw of source.events ?? []) {
      if (!raw || typeof raw !== 'object') continue;
      const event = { ...(raw as Record<string, unknown>) };
      if (typeof event.delta === 'string') deltaBytes += Buffer.byteLength(event.delta, 'utf8');
      const last = bucket.events[bucket.events.length - 1];
      if (last && last.messageId === event.messageId && last.turnId === event.turnId
        && typeof last.delta === 'string' && typeof event.delta === 'string') {
        last.delta += event.delta;
        if (typeof event.at === 'string') last.at = event.at;
        if (typeof event.seq === 'number') last.seq = event.seq;
      } else {
        bucket.events.push(event);
      }
    }
  };

  const emitLive = (channel: string, payload: unknown): RemoteEventRecord | null => {
    if (channel === 'chain:estop-state' && payload && typeof payload === 'object' && 'active' in payload
      && typeof (payload as { active?: unknown }).active === 'boolean') {
      peerEstopActive = (payload as { active: boolean }).active;
      if (peerEstopActive) peerRegistry.cancelAllPending('E-STOP');
    }
    const liveVideo = channel === 'remote-host:emulator-frame';
    if (liveVideo && deps.isEstop?.()) return null;
    const targets: ActiveWsSocket[] = [];
    for (const client of [...sockets]) {
      if (!deps.resolveDeviceSecret(client.deviceId) || lockout.isLocked(client.deviceId)) {
        closeClient(client, false);
        continue;
      }
      if (liveVideo && !acceptsEmulatorFrame(client)) continue;
      targets.push(client);
    }
    if (liveVideo && targets.length === 0) return null;
    const record = ringBuffer.push(channel, liveVideo ? null : payload);
    // 링에 남기지 못한 초대형 이벤트는 본문 대신 전체 재동기화를 알린다.
    broadcastJson(record.resyncRequired
      ? { type: 'resync-required', currentSeq: record.seq, bootId: ringBuffer.bootId }
      : { seq: record.seq, channel: record.channel, at: record.at, payload }, targets);
    return record;
  };

  const flushTextDeltas = (): void => {
    if (deltaTimer !== null) {
      clearTimeout(deltaTimer);
      deltaTimer = null;
    }
    if (flushingDeltas || deltaBuckets.size === 0) return;
    flushingDeltas = true;
    const pending = [...deltaBuckets.values()];
    deltaBuckets.clear();
    deltaBytes = 0;
    try {
      for (const bucket of pending) {
        if (bucket.events.length === 0) continue;
        emitLive('chat:event', bucket.sessionId
          ? { sessionId: bucket.sessionId, events: bucket.events }
          : { events: bucket.events });
      }
    } finally {
      flushingDeltas = false;
    }
  };

  let listening = false;

  function listen(requestedPort: number): Promise<RemoteHostAddress> {
    return new Promise((resolve, reject) => {
      server.listen(requestedPort, bindHost);
      server.once('error', onError);
      server.once('listening', onListening);

      function onError(error: Error): void {
        server.off('listening', onListening);
        reject(error);
      }

      function onListening(): void {
        server.off('error', onError);
        listening = true;
        const address = server.address();
        resolve(address && typeof address !== 'string'
          ? { host: address.address, port: address.port }
          : { host: bindHost, port: requestedPort });
      }
    });
  }

  return {
    maxBodyBytes,
    ringBuffer,
    lockout,
    getPeerRegistry: () => peerRegistry,
    async issueClientUpdateTicket(deviceId, target) {
      const grant = await createClientUpdateTicket(deviceId, target);
      return typeof grant === 'string' ? null : grant;
    },
    async start(): Promise<RemoteHostAddress> {
      runningHostVersion = await hostVersion;
      try {
        return await listen(port);
      } catch (error) {
        if (port <= 0 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
        return listen(0);
      }
    },
    close(): Promise<void> {
      flushTextDeltas();
      if (wsPingTimer !== null) {
        clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      tickets.clear();
      previewTickets.clear();
      clientUpdateTickets.clear();
      for (const socket of pendingUpgrades) socket.destroy();
      for (const client of Array.from(sockets)) closeClient(client, false);
      if (!listening) {
        return Promise.resolve();
      }
      listening = false;
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
    publishEvent(channel: string, payload: unknown): RemoteEventRecord | null {
      if (!isRemoteEventAllowed(channel)) return null;
      if (channel === 'chat:event' && isPureTextDelta(payload)) {
        enqueueTextDelta(payload);
        if (deltaBytes >= TEXT_DELTA_BATCH_MAX_BYTES) {
          flushTextDeltas();
        } else if (deltaTimer === null) {
          deltaTimer = setTimeout(() => flushTextDeltas(), TEXT_DELTA_BATCH_MS);
          deltaTimer.unref?.();
        }
        return null;
      }
      flushTextDeltas();
      return emitLive(channel, payload);
    },
    disconnectDevice(deviceId: string): number {
      let count = 0;
      for (const client of Array.from(sockets)) {
        if (client.deviceId !== deviceId) continue;
        count += 1;
        closeClient(client, true);
      }
      for (const [ticket, entry] of tickets) {
        if (entry.deviceId === deviceId) tickets.delete(ticket);
      }
      for (const [ticket, entry] of previewTickets) {
        if (entry.deviceId === deviceId) previewTickets.delete(ticket);
      }
      for (const [ticket, entry] of clientUpdateTickets) {
        if (entry.deviceId === deviceId) clientUpdateTickets.delete(ticket);
      }
      lockout.reset(deviceId);
      return count;
    },
  };
}
