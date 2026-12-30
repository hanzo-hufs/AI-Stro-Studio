/**
 * AI-Stro Beta 2.0.0 원격 클라이언트 브리지 (`RemoteAistroBridge`)
 * 근거: docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md §2.1 · §2.2 · §2.3 · §4.1 · §4.3
 * `window.aiStro` (`AiStroBridge`)와 100% 호환되는 REST + WSS 전송 계층.
 */
import type {
  AiStroIpcBridge,
  IpcEventChannel,
  IpcEventMap,
  IpcInvokeChannel,
  IpcInvokeMap,
  IpcSendChannel,
  IpcSendMap,
} from '../../../contracts/ipc-channels';
import type { AiStroBridge } from '../../shared/bridge';
import type {
  PeerActionCancelFrame,
  PeerActionRequestFrame,
  PeerActionResultFrame,
  PeerHello,
} from '../../main/remote-host/peer-registry';
import type { ClientApkTarget } from './apk-updater';
import {
  buildRemoteHmacHeaders,
  sha256HexWebCrypto,
  signRemoteRequestWebCrypto,
  type RemoteRequestSigner,
} from './crypto-web';
import {
  calibratePcClockFromEventIso,
  updatePcClockSync,
} from './pc-clock';
import type { ResolvedEndpoint } from './endpoint-resolver';

const WS_OPEN = 1;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;
const DEFAULT_PONG_TIMEOUT_MS = 10_000;
const DEFAULT_INITIAL_RECONNECT_MS = 1_000;
const DEFAULT_MAX_RECONNECT_MS = 30_000;
const DEFAULT_JITTER_MAX_MS = 500;
const MAX_MISSED_PONGS = 3;
const REPROBE_AFTER_ATTEMPTS = 3;
const DEFAULT_LAN_UNSTABLE_WINDOW_MS = 60_000;
const DEFAULT_LAN_UNSTABLE_THRESHOLD = 2;
const DEFAULT_LAN_UNSTABLE_COOLDOWN_MS = 120_000;
const DEFAULT_LAN_RECOVERY_INTERVAL_MS = 60_000;
const LAN_PROMOTE_HOLD_MS = 60_000;
const LAN_COOLDOWN_CAP_MS = 15 * 60 * 1000;
const SUSTAINED_RECONNECT_MS = 30_000;
export const MAX_RECONNECT_ATTEMPTS = 10;
/** 호스트 제어 프레임 서명의 허용 시각 오차(초). HTTP 요청 서명과 같다. */
const HOST_FRAME_TOLERANCE_SEC = 30;

export interface ResolveEndpointContext {
  /** LAN이 불안정해 쿨다운 중일 때 true — 호출부는 LAN을 건너뛰고 Cloudflare 등 폴백 경로를 선택한다. */
  readonly preferFallback?: boolean;
  readonly failedEndpoint?: ResolvedEndpoint;
}

export type RemoteConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface RemoteConnectionState {
  readonly status: RemoteConnectionStatus;
  readonly endpoint: ResolvedEndpoint | null;
  readonly lastSeq: number;
  readonly reconnectAttempt: number;
  readonly lastError: string | null;
}

export interface RemoteWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: unknown) => void): void;
  removeEventListener?(type: 'open' | 'close' | 'error' | 'message', listener: (event: unknown) => void): void;
}

export type RemoteWebSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => RemoteWebSocketLike;

export interface RemoteAistroBridgeOptions {
  readonly reconnectOnResume?: boolean;
  readonly getEndpoint: () => Promise<ResolvedEndpoint>;
  readonly resolveEndpoint?: (context?: ResolveEndpointContext) => Promise<ResolvedEndpoint>;
  /** Cloudflare 등 외부 터널 연결 중 LAN 직결이 복구되었는지 가볍게 확인하는 선택 프로브. */
  readonly probePreferredLan?: () => Promise<ResolvedEndpoint | null>;
  readonly lanUnstableWindowMs?: number;
  readonly lanUnstableThreshold?: number;
  readonly lanUnstableCooldownMs?: number;
  readonly lanRecoveryIntervalMs?: number;
  readonly deviceId: string;
  readonly deviceSecret?: Uint8Array | string;
  readonly signRequest?: RemoteRequestSigner;
  /**
   * 호스트 제어 프레임(`peer-action-*`)의 서명을 `signRequest`로 다시 계산해 대조한다.
   * 기본값은 `deviceSecret`을 넘긴 연결만 true다. 서명 콜백만 넘기는 이전 호출부는 기존처럼 받는다.
   */
  readonly verifyControlFrames?: boolean;
  readonly getAccessToken: () => Promise<string>;
  readonly onAuthExpired: () => Promise<boolean>;
  readonly onTotpPrompt: (channel: string, reason: string) => Promise<string | null>;
  readonly onResyncRequired?: (currentSeq: number) => void;
  /** 접속 직후 호스트 세대·긴급 정지 스냅샷. 알 수 없는 필드는 무시한다. */
  readonly onHostStatus?: (status: {
    readonly bootId?: string;
    readonly currentSeq: number;
    readonly estop?: boolean;
  }) => void;
  readonly onSendError?: (channel: string, error: Error) => void;
  readonly platform?: string;
  /** 에뮬레이터 영상 수신 분류. `phone`은 미러 구독 전에는 프레임을 받지 않는다. */
  readonly clientClass?: 'phone' | 'tablet' | 'desktop';
  /** 접속 직후 에뮬레이터 미러 구독 여부. */
  readonly mirrorSubscribed?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly createWebSocket?: RemoteWebSocketFactory;
  readonly wsAuthMode?: 'auto' | 'ticket' | 'headers';
  readonly maxReconnectAttempts?: number;
  readonly heartbeatIntervalMs?: number;
  readonly pongTimeoutMs?: number;
  readonly resumePingTimeoutMs?: number;
  readonly initialReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
  readonly jitterMaxMs?: number;
  readonly nowMs?: () => number;
  readonly randomNonce?: () => string;
  readonly randomUnit?: () => number;
}

type ClientUpdateTarget = ClientApkTarget | 'windows';

export interface RemoteClientApkInfo<T extends ClientUpdateTarget = ClientUpdateTarget> {
  readonly available: boolean;
  readonly target: T;
  readonly hostVersion?: string;
  readonly version?: string;
  readonly buildTimeMs?: number;
  readonly sizeBytes?: number;
  readonly sha256?: string;
  readonly filename?: string;
}

export interface RemoteClientApkTicket<T extends ClientUpdateTarget = ClientUpdateTarget> {
  readonly url: string;
  readonly target: T;
  readonly version: string;
  readonly buildTimeMs: number;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly filename: string;
}

export interface RemoteAistroBridge extends AiStroBridge {
  readonly ipc: AiStroIpcBridge;
  completeVoiceBrainstorm(input: { mode: 'conversational' | 'organize'; prompt: string }): Promise<{ text: string; provider: string }>;
  createPreviewUrl?(path: string): Promise<string | null>;
  checkClientApkUpdate?<T extends ClientUpdateTarget>(target: T): Promise<RemoteClientApkInfo<T> | null>;
  requestClientApkTicket?<T extends ClientUpdateTarget>(target: T): Promise<RemoteClientApkTicket<T> | null>;
  sendPeerHello(payload: PeerHello): boolean;
  sendPeerHeartbeat(payload?: Partial<PeerHello>): boolean;
  sendPeerActionResult(payload: Omit<PeerActionResultFrame, 'type'>): boolean;
  onPeerActionRequest(listener: (frame: PeerActionRequestFrame) => void): () => void;
  onPeerActionCancel(listener: (frame: PeerActionCancelFrame) => void): () => void;
  readonly getPathForFile: (file: unknown) => string;
  connect(): Promise<void>;
  disconnect(): void;
  getConnectionState(): RemoteConnectionState;
  onConnectionStateChange(listener: (state: RemoteConnectionState) => void): () => void;
}

interface RemoteRpcErrorBody {
  readonly ok?: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly message?: string;
}

interface RemoteWsEventFrame {
  readonly type?: string;
  readonly seq?: number;
  readonly channel?: string;
  readonly payload?: unknown;
  readonly currentSeq?: number;
  readonly bootId?: unknown;
  readonly estop?: unknown;
  readonly ts?: number;
  readonly serverTimeMs?: number;
  readonly serverTzOffsetMin?: number;
}

/**
 * `sig`를 포함한 제어 프레임이 이 기기의 호스트가 보낸 것이면 true.
 * 서명 영역과 원문은 메인 `crypto-auth.ts`의 `signHostControlFrame`과 같아야 한다.
 */
async function verifyHostControlFrame(
  signer: RemoteRequestSigner,
  frame: Readonly<Record<string, unknown>>,
  nowMs: number,
): Promise<boolean> {
  const { sig, ...signed } = frame;
  const { ts, requestId } = signed;
  if (typeof sig !== 'string' || typeof requestId !== 'string' || requestId.length === 0
    || typeof ts !== 'number' || !Number.isSafeInteger(ts)
    || Math.abs(Math.floor(nowMs / 1000) - ts) > HOST_FRAME_TOLERANCE_SEC) return false;
  try {
    const expected = await signer(
      'HOST-FRAME', '/ws/v1/events', ts, requestId, await sha256HexWebCrypto(JSON.stringify(signed)),
    );
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i += 1) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  } catch {
    return false;
  }
}

function resolveSigner(options: RemoteAistroBridgeOptions): RemoteRequestSigner {
  if (options.signRequest) return options.signRequest;
  if (options.deviceSecret !== undefined) {
    const secret = options.deviceSecret;
    return (method, pathWithQuery, timestampSec, nonce, bodySha256Hex) =>
      signRemoteRequestWebCrypto(secret, method, pathWithQuery, timestampSec, nonce, bodySha256Hex);
  }
  throw new Error('RemoteAistroBridge 생성에는 signRequest 또는 deviceSecret이 필요합니다.');
}

function toWebSocketBaseUrl(httpUrl: string): string {
  const trimmed = httpUrl.trim().replace(/\/+$/, '');
  if (trimmed.startsWith('https://')) return `wss://${trimmed.slice('https://'.length)}`;
  if (trimmed.startsWith('http://')) return `ws://${trimmed.slice('http://'.length)}`;
  return trimmed;
}

function parseJsonSafe<T>(raw: string, reviver?: (key: string, value: unknown) => unknown): T | null {
  if (raw.trim().length === 0) return null;
  try {
    return JSON.parse(raw, reviver) as T;
  } catch {
    return null;
  }
}

function reviveRemoteBinary(_key: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Object.keys(value).length !== 1) return value;
  const encoded = (value as { __aistroBytesB64?: unknown }).__aistroBytesB64;
  if (typeof encoded !== 'string') return value;
  try {
    return Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  } catch {
    return value;
  }
}

function extractMessageData(event: unknown): string | null {
  if (typeof event === 'string') return event;
  if (typeof event === 'object' && event !== null && 'data' in event) {
    const data = (event as { data?: unknown }).data;
    if (typeof data === 'string') return data;
  }
  return null;
}

function defaultWebSocketFactory(url: string): RemoteWebSocketLike {
  const WsCtor = globalThis.WebSocket;
  if (typeof WsCtor !== 'function') {
    throw new Error('WebSocket 구현체를 사용할 수 없는 환경입니다.');
  }
  return new WsCtor(url) as unknown as RemoteWebSocketLike;
}

function isWsAuthRejection(event: unknown): boolean {
  if (typeof event !== 'object' || event === null) return false;
  const { status, statusCode, code } = event as { status?: unknown; statusCode?: unknown; code?: unknown };
  return status === 401 || statusCode === 401 || code === 4401;
}

export function createRemoteAistroBridge(options: RemoteAistroBridgeOptions): RemoteAistroBridge {
  const signer = resolveSigner(options);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch 구현체를 사용할 수 없습니다.');
  }
  const wsFactory: RemoteWebSocketFactory = options.createWebSocket ?? ((url) => defaultWebSocketFactory(url));
  const useTicketAuth =
    options.wsAuthMode === 'ticket' || (options.wsAuthMode !== 'headers' && options.createWebSocket === undefined);
  const reconnectUnlimited = options.maxReconnectAttempts === undefined;
  const maxReconnectAttempts = options.maxReconnectAttempts ?? MAX_RECONNECT_ATTEMPTS;
  const watchNetworkResume = options.reconnectOnResume === true || reconnectUnlimited;
  const nowMs = options.nowMs ?? (() => Date.now());
  const verifyControlFrames = options.verifyControlFrames ?? options.deviceSecret !== undefined;
  const randomUnit = options.randomUnit ?? (() => Math.random());
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const pongTimeoutMs = options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
  const resumePingTimeoutMs = options.resumePingTimeoutMs ?? 7_000;
  const initialReconnectDelayMs = options.initialReconnectDelayMs ?? DEFAULT_INITIAL_RECONNECT_MS;
  const maxReconnectDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_MS;
  const jitterMaxMs = options.jitterMaxMs ?? DEFAULT_JITTER_MAX_MS;
  const lanUnstableWindowMs = options.lanUnstableWindowMs ?? DEFAULT_LAN_UNSTABLE_WINDOW_MS;
  const lanUnstableThreshold = options.lanUnstableThreshold ?? DEFAULT_LAN_UNSTABLE_THRESHOLD;
  const lanUnstableCooldownMs = options.lanUnstableCooldownMs ?? DEFAULT_LAN_UNSTABLE_COOLDOWN_MS;
  const lanRecoveryIntervalMs = options.lanRecoveryIntervalMs ?? DEFAULT_LAN_RECOVERY_INTERVAL_MS;

  const eventListeners = new Map<string, Set<(payload: unknown) => void>>();
  const stateListeners = new Set<(state: RemoteConnectionState) => void>();
  const peerActionListeners = new Set<(frame: PeerActionRequestFrame) => void>();
  const peerCancelListeners = new Set<(frame: PeerActionCancelFrame) => void>();

  let cachedEndpoint: ResolvedEndpoint | null = null;
  let endpointInFlight: Promise<ResolvedEndpoint> | null = null;
  let socket: RemoteWebSocketLike | null = null;
  let manuallyDisconnected = false;
  let connectingWs = false;
  let wsAuthRefreshTried = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  let resumeProbe: { ts: number; timer: ReturnType<typeof setTimeout> } | null = null;
  let lastPingTs = -Infinity;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let lanRecoveryTimer: ReturnType<typeof setInterval> | null = null;
  let lanRecoveryInFlight = false;
  let lanFailureTimestamps: number[] = [];
  let lanCooldownUntilMs = 0;
  let lanCooldownStrikes = 0;
  let lastLanUnstableAtMs = 0;
  let missedPongs = 0;
  let controlFrameChain: Promise<void> = Promise.resolve();
  /** 이미 처리한 제어 프레임 → 기억을 지울 시각(초). 허용 시각 안의 재전송을 막는다. */
  const seenControlFrames = new Map<string, number>();

  let connectionState: RemoteConnectionState = {
    status: 'disconnected',
    endpoint: null,
    lastSeq: 0,
    reconnectAttempt: 0,
    lastError: null,
  };

  function updateState(patch: Partial<RemoteConnectionState>): void {
    connectionState = { ...connectionState, ...patch };
    for (const listener of stateListeners) {
      listener(connectionState);
    }
  }

  /** 이미 본 bootId가 바뀌거나 resync-required면 lastSeq를 호스트 순번으로 되돌리고 재동기화를 알린다. */
  let seenBootId: string | null = null;
  function applyHostGeneration(bootId: string | undefined, currentSeq: number, force: boolean): void {
    const nextBoot = bootId !== undefined && bootId.trim().length > 0 ? bootId : undefined;
    const bootChanged = nextBoot !== undefined && seenBootId !== null && seenBootId !== nextBoot;
    if (nextBoot !== undefined) seenBootId = nextBoot;
    if (!force && !bootChanged) return;
    updateState({ lastSeq: currentSeq });
    options.onResyncRequired?.(currentSeq);
  }

  function readHostSeq(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : connectionState.lastSeq;
  }

  function isLanInCooldown(): boolean {
    return nowMs() < lanCooldownUntilMs;
  }

  function clearLanCooldown(): void {
    lanCooldownUntilMs = 0;
    lanFailureTimestamps = [];
    lanCooldownStrikes = 0;
    lastLanUnstableAtMs = 0;
  }

  function lanCooldownMsForStrike(strike: number): number {
    const numerator = strike <= 1 ? 2 : strike === 2 ? 5 : 15;
    return Math.min(LAN_COOLDOWN_CAP_MS, Math.round((lanUnstableCooldownMs * numerator) / 2));
  }

  function lanPromoteHeld(): boolean {
    return lastLanUnstableAtMs > 0 && nowMs() - lastLanUnstableAtMs < LAN_PROMOTE_HOLD_MS;
  }

  function recordLanInstability(): boolean {
    const now = nowMs();
    lastLanUnstableAtMs = now;
    lanFailureTimestamps = lanFailureTimestamps.filter((ts) => now - ts <= lanUnstableWindowMs);
    lanFailureTimestamps.push(now);
    if (lanFailureTimestamps.length >= lanUnstableThreshold) {
      lanCooldownStrikes += 1;
      lanCooldownUntilMs = now + lanCooldownMsForStrike(lanCooldownStrikes);
      lanFailureTimestamps = [];
      return true;
    }
    return false;
  }

  function clearLanRecoveryTimer(): void {
    if (lanRecoveryTimer !== null) {
      clearInterval(lanRecoveryTimer);
      lanRecoveryTimer = null;
    }
  }

  function lanProbeSuppressed(): boolean {
    if (globalThis.document?.visibilityState === 'hidden') return true;
    const connection = (globalThis.navigator as { connection?: { type?: string } } | undefined)?.connection;
    return connection?.type === 'cellular';
  }

  async function tryPromoteToLan(): Promise<void> {
    if (lanProbeSuppressed()) return;
    if (!options.probePreferredLan || manuallyDisconnected || lanRecoveryInFlight || connectingWs) return;
    if (connectionState.status !== 'connected') return;
    if (!cachedEndpoint || cachedEndpoint.mode === 'lan') return;
    if (isLanInCooldown() || lanPromoteHeld()) return;
    lanRecoveryInFlight = true;
    const activeSocket = socket;
    try {
      const lanEndpoint = await options.probePreferredLan();
      if (!lanEndpoint || lanEndpoint.mode !== 'lan') return;
      if (manuallyDisconnected || connectionState.status !== 'connected' || socket !== activeSocket) return;
      const latestEndpoint = cachedEndpoint as ResolvedEndpoint | null;
      if (latestEndpoint?.mode === 'lan') return;
      if (isLanInCooldown() || lanPromoteHeld()) return;
      const promoted = { ...lanEndpoint };
      try {
        await requestWsTicket(promoted);
      } catch {
        return;
      }
      if (manuallyDisconnected || connectionState.status !== 'connected' || socket !== activeSocket) return;
      if ((cachedEndpoint as ResolvedEndpoint | null)?.mode === 'lan') return;
      cachedEndpoint = promoted;
      updateState({ endpoint: promoted });
      const prevSocket = socket;
      if (prevSocket) {
        socket = null;
        clearHeartbeat();
        clearLanRecoveryTimer();
        try {
          prevSocket.close(1000, 'promote-to-lan');
        } catch {
          // 이미 닫힌 소켓은 무시한다.
        }
        void openEventStream();
      }
    } catch {
      // LAN 복구 프로브 실패는 현재 Cloudflare 연결에 영향을 주지 않는다.
    } finally {
      lanRecoveryInFlight = false;
    }
  }

  function startLanRecoveryMonitor(): void {
    clearLanRecoveryTimer();
    if (!options.probePreferredLan || lanRecoveryIntervalMs <= 0) return;
    if (!cachedEndpoint || cachedEndpoint.mode === 'lan') return;
    lanRecoveryTimer = setInterval(() => {
      // 티켓 발급 await가 프로브 다음 턴으로 밀리면 승격 close가 늦어진다.
      // 0ms 타이머를 최대 8번 이어서 그 close를 같은 회복 주기 안에서 끝낸다.
      let settled = false;
      void tryPromoteToLan().finally(() => {
        settled = true;
      });
      let left = 8;
      const pump = () => {
        if (settled || left <= 0) return;
        left -= 1;
        setTimeout(pump, 0);
      };
      setTimeout(pump, 0);
    }, lanRecoveryIntervalMs);
  }

  async function ensureEndpoint(failedEndpoint?: ResolvedEndpoint): Promise<ResolvedEndpoint> {
    if (endpointInFlight !== null) return endpointInFlight;
    if (cachedEndpoint !== null && cachedEndpoint !== failedEndpoint) return cachedEndpoint;
    if (failedEndpoint?.mode === 'lan') {
      recordLanInstability();
    }
    const preferFallback = isLanInCooldown();
    const resolve = (failedEndpoint || preferFallback) && options.resolveEndpoint
      ? () => options.resolveEndpoint!({ preferFallback, ...(failedEndpoint ? { failedEndpoint } : {}) })
      : options.getEndpoint;
    endpointInFlight = Promise.resolve()
      .then(resolve)
      .then((resolved) => {
        const endpoint = { ...resolved };
        cachedEndpoint = endpoint;
        updateState({ endpoint });
        return endpoint;
      })
      .finally(() => {
        endpointInFlight = null;
      });
    return endpointInFlight;
  }

  async function signedFetch(
    endpoint: ResolvedEndpoint,
    method: 'POST',
    pathWithQuery: string,
    rawBody: string,
    totpCode?: string,
    recovery?: { retried: boolean },
  ): Promise<Response> {
    const accessToken = await options.getAccessToken();
    const hmacHeaders = await buildRemoteHmacHeaders({
      deviceId: options.deviceId,
      method,
      pathWithQuery,
      rawBody,
      signRequest: signer,
      nowMs,
      randomNonce: options.randomNonce,
    });
    const headers: Record<string, string> = {
      ...hmacHeaders,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    };
    if (totpCode) {
      headers['X-AIStro-Totp'] = totpCode;
    }
    try {
      const reqStart = nowMs();
      const response = await fetchImpl(`${endpoint.url}${pathWithQuery}`, {
        method,
        headers,
        body: rawBody,
        redirect: 'error',
        credentials: 'omit',
      });
      const midpoint = Math.round((reqStart + nowMs()) / 2);
      const rawServerTime = response.headers?.get?.('x-aistro-server-time');
      const rawServerTz = response.headers?.get?.('x-aistro-server-tz-offset');
      const rawDate = response.headers?.get?.('date');
      const parsedServerMs = rawServerTime ? Number(rawServerTime) : (rawDate ? Date.parse(rawDate) : Number.NaN);
      const parsedServerTz = rawServerTz !== null && rawServerTz !== undefined && rawServerTz !== '' ? Number(rawServerTz) : undefined;
      if (Number.isFinite(parsedServerMs) || (parsedServerTz !== undefined && Number.isFinite(parsedServerTz))) {
        updatePcClockSync({
          serverTimeMs: Number.isFinite(parsedServerMs) ? parsedServerMs : undefined,
          serverTzOffsetMin: parsedServerTz !== undefined && Number.isFinite(parsedServerTz) ? parsedServerTz : undefined,
          clientNowMs: midpoint,
        });
      }
      return response;
    } catch (error) {
      const networkFailure = error instanceof Error && error.name !== 'AbortError' && (
        error instanceof TypeError || error.name === 'NetworkError'
        || /failed to fetch|network\s*error|load failed/i.test(error.message)
      );
      if (!recovery || recovery.retried || !networkFailure) throw error;
      recovery.retried = true;
      const refreshedEndpoint = await ensureEndpoint(endpoint);
      return signedFetch(refreshedEndpoint, method, pathWithQuery, rawBody, totpCode);
    }
  }

  async function requestWsTicket(endpoint: ResolvedEndpoint): Promise<string> {
    const response = await signedFetch(endpoint, 'POST', '/api/v1/ws-ticket', '{}');
    if (response.status === 401 && !wsAuthRefreshTried) {
      wsAuthRefreshTried = true;
      const refreshed = await options.onAuthExpired();
      if (refreshed) {
        return requestWsTicket(endpoint);
      }
      throw new Error('WS 티켓 발급 인증이 만료되었습니다.');
    }
    const text = await response.text();
    const parsed = parseJsonSafe<RemoteRpcErrorBody & { readonly ticket?: string; readonly data?: { readonly ticket?: string } }>(text);
    if (!response.ok) {
      throw new Error(`WS 티켓 발급 실패: HTTP ${response.status}${parsed?.code ? ` (${parsed.code})` : ''}`);
    }
    const ticket = parsed?.data?.ticket ?? parsed?.ticket;
    if (typeof ticket !== 'string' || ticket.trim().length === 0) {
      throw new Error('WS 티켓 응답에 ticket 값이 없습니다.');
    }
    return ticket.trim();
  }

  function newClientRequestId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `cid-${nowMs().toString(16)}-${Math.random().toString(16).slice(2)}`;
  }

  async function invokeInternal(
    channel: string,
    request: unknown,
    authRetried: boolean,
    totpRetried: boolean,
    totpCode?: string,
    recovery = { retried: false },
    clientRequestId?: string,
  ): Promise<unknown> {
    const path = `/api/v1/ipc/invoke/${encodeURIComponent(channel)}`;
    const requestId = clientRequestId ?? (
      channel === 'chat:open' || channel === 'chat:history' ? newClientRequestId() : undefined
    );
    const bodyObj = {
      ...(requestId ? { clientRequestId: requestId } : {}),
      ...(totpCode ? { request, totpCode } : { request }),
    };
    const rawBody = JSON.stringify(bodyObj);
    const response = await signedFetch(await ensureEndpoint(), 'POST', path, rawBody, totpCode, recovery);

    if (response.status === 401 && !authRetried) {
      const refreshed = await options.onAuthExpired();
      if (refreshed) {
        return invokeInternal(channel, request, true, totpRetried, totpCode, recovery, requestId);
      }
      throw new Error(`원격 인증이 만료되어 ${channel} 호출에 실패했습니다.`);
    }

    const responseText = await response.text();
    const parsed = parseJsonSafe<RemoteRpcErrorBody & { readonly data?: unknown }>(responseText, reviveRemoteBinary);

    if (response.status === 403 && parsed?.code === 'TOTP_REQUIRED' && !totpRetried) {
      const reason = parsed.reason ?? parsed.message ?? channel;
      const code = await options.onTotpPrompt(channel, reason);
      if (!code || code.trim().length === 0) {
        throw new Error(`TOTP 재확인이 취소되어 ${channel} 호출을 중단했습니다.`);
      }
      return invokeInternal(channel, request, authRetried, true, code.trim(), recovery, requestId);
    }

    // 409는 이미 처리된 요청이다. 새 요청 ID로 다시 보내면 중복 실행되므로 그대로 실패시킨다.
    if (!response.ok) {
      const code = parsed?.code ?? `HTTP_${response.status}`;
      const detail = parsed?.message ?? parsed?.reason ?? response.statusText;
      throw new Error(`원격 IPC 호출 실패 (${channel}: ${code}${detail ? ` - ${detail}` : ''})`);
    }

    if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
      if (parsed.ok === false) {
        throw new Error(`원격 IPC 오류 (${channel}: ${parsed.code ?? 'UNKNOWN'})`);
      }
      return parsed.data;
    }
    return parsed;
  }

  async function sendOverHttp(
    channel: string,
    payload: unknown,
    authRetried = false,
    totpRetried = false,
    totpCode?: string,
  ): Promise<void> {
    const path = `/api/v1/ipc/send/${encodeURIComponent(channel)}`;
    const bodyObj = totpCode ? { payload, totpCode } : { payload };
    const rawBody = JSON.stringify(bodyObj);
    const response = await signedFetch(await ensureEndpoint(), 'POST', path, rawBody, totpCode);
    if (response.status === 401 && !authRetried) {
      const refreshed = await options.onAuthExpired();
      if (refreshed) {
        return sendOverHttp(channel, payload, true, totpRetried, totpCode);
      }
    }
    if (response.status === 403 && !totpRetried) {
      const responseText = await response.text();
      const parsed = parseJsonSafe<RemoteRpcErrorBody>(responseText);
      if (parsed?.code === 'TOTP_REQUIRED') {
        const reason = parsed.reason ?? parsed.message ?? channel;
        const code = await options.onTotpPrompt(channel, reason);
        if (!code || code.trim().length === 0) {
          throw new Error(`TOTP 재확인이 취소되어 ${channel} 전송을 중단했습니다.`);
        }
        return sendOverHttp(channel, payload, authRetried, true, code.trim());
      }
      throw new Error(`원격 IPC send 실패 (${channel}: HTTP 403)`);
    }
    if (!response.ok && response.status !== 204) {
      throw new Error(`원격 IPC send 실패 (${channel}: HTTP ${response.status})`);
    }
  }

  function markTransportAlive(frame: RemoteWsEventFrame): void {
    missedPongs = 0;
    if (pongTimer !== null) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
    if (frame.type !== 'pong') clearResumeProbe();
  }

  function clearResumeProbe(): void {
    if (resumeProbe === null) return;
    clearTimeout(resumeProbe.timer);
    resumeProbe = null;
  }

  function clearHeartbeat(): void {
    clearResumeProbe();
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (pongTimer !== null) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
    missedPongs = 0;
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function startHeartbeat(activeSocket: RemoteWebSocketLike): void {
    clearHeartbeat();
    heartbeatTimer = setInterval(() => {
      if (socket !== activeSocket || activeSocket.readyState !== WS_OPEN || resumeProbe !== null) return;
      try {
        lastPingTs = Math.max(nowMs(), lastPingTs + 1);
        activeSocket.send(JSON.stringify({ type: 'ping', ts: lastPingTs }));
      } catch {
        activeSocket.close(4000, 'ping-send-failed');
        return;
      }
      if (pongTimer !== null) clearTimeout(pongTimer);
      pongTimer = setTimeout(() => {
        if (socket !== activeSocket) return;
        missedPongs += 1;
        if (missedPongs >= MAX_MISSED_PONGS) {
          clearHeartbeat();
          activeSocket.close(4001, 'heartbeat-timeout');
        }
      }, pongTimeoutMs);
    }, heartbeatIntervalMs);
  }

  function scheduleReconnect(reason: string): void {
    if (manuallyDisconnected) return;
    clearHeartbeat();
    clearLanRecoveryTimer();
    clearReconnectTimer();
    const nextAttempt = connectionState.reconnectAttempt + 1;
    if (!reconnectUnlimited && nextAttempt > maxReconnectAttempts) {
      updateState({
        status: 'disconnected',
        lastError: `${reason} (최대 재연결 시도 ${maxReconnectAttempts}회 초과)`,
      });
      return;
    }
    // LAN 연결이 끊기거나 불안정하면 3회 대기 없이 즉시 재탐색해 Cloudflare로 폴백한다.
    if (cachedEndpoint?.mode === 'lan') {
      recordLanInstability();
      cachedEndpoint = null;
    } else if (nextAttempt >= REPROBE_AFTER_ATTEMPTS && nextAttempt % REPROBE_AFTER_ATTEMPTS === 0) {
      cachedEndpoint = null;
    }
    const expDelay = Math.min(maxReconnectDelayMs, initialReconnectDelayMs * Math.pow(2, nextAttempt - 1));
    const jitter = Math.floor(Math.max(0, Math.min(1, randomUnit())) * jitterMaxMs);
    const delayMs = reconnectUnlimited && nextAttempt > MAX_RECONNECT_ATTEMPTS
      ? SUSTAINED_RECONNECT_MS + jitter
      : expDelay + jitter;
    updateState({
      status: 'reconnecting',
      reconnectAttempt: nextAttempt,
      lastError: reason,
    });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void openEventStream();
    }, delayMs);
  }

  function dispatchControlFrame(frame: PeerActionRequestFrame | PeerActionCancelFrame): void {
    if (frame.type === 'peer-action-request') {
      for (const listener of peerActionListeners) listener(frame);
    } else {
      for (const listener of peerCancelListeners) listener(frame);
    }
  }

  /** 서명이 맞는 프레임만 받은 순서대로 넘긴다. 미서명·변조·시각 초과·재전송은 조용히 버린다. */
  function receiveControlFrame(
    raw: Readonly<Record<string, unknown>>,
    frame: PeerActionRequestFrame | PeerActionCancelFrame,
  ): void {
    if (!verifyControlFrames) {
      dispatchControlFrame(frame);
      return;
    }
    const source = socket;
    controlFrameChain = controlFrameChain.then(async () => {
      if (!(await verifyHostControlFrame(signer, raw, nowMs())) || socket !== source) return;
      const nowSec = Math.floor(nowMs() / 1000);
      for (const [key, expiresAt] of seenControlFrames) {
        if (expiresAt < nowSec) seenControlFrames.delete(key);
      }
      const key = `${frame.type}:${frame.requestId}`;
      if (seenControlFrames.has(key)) return;
      seenControlFrames.set(key, nowSec + 2 * HOST_FRAME_TOLERANCE_SEC);
      dispatchControlFrame(frame);
    }).catch(() => undefined);
  }

  function handleWsMessage(rawEvent: unknown): void {
    const text = extractMessageData(rawEvent);
    if (text === null) return;
    const frame = parseJsonSafe<RemoteWsEventFrame & {
      readonly requestId?: unknown;
      readonly action?: unknown;
      readonly riskTier?: unknown;
      readonly approved?: unknown;
    }>(text);
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return;
    markTransportAlive(frame);

    if (frame.type === 'peer-action-request') {
      const { type, requestId, action, riskTier, payload, approved } = frame;
      if (typeof requestId !== 'string' || typeof action !== 'string' || typeof approved !== 'boolean'
        || (riskTier !== 'R0' && riskTier !== 'R1' && riskTier !== 'R2' && riskTier !== 'R3')) return;
      receiveControlFrame({ ...frame }, { type, requestId, action, riskTier, payload, approved });
      return;
    }

    if (frame.type === 'peer-action-cancel') {
      const { type, requestId } = frame;
      if (typeof requestId !== 'string') return;
      receiveControlFrame({ ...frame }, { type, requestId });
      return;
    }

    if (frame.type === 'pong') {
      if (typeof frame.serverTimeMs === 'number' || typeof frame.serverTzOffsetMin === 'number') {
        updatePcClockSync({
          serverTimeMs: frame.serverTimeMs,
          serverTzOffsetMin: frame.serverTzOffsetMin,
          clientNowMs: nowMs(),
        });
      }
      if (resumeProbe !== null && frame.ts === resumeProbe.ts) clearResumeProbe();
      return;
    }

    if (frame.type === 'host-status') {
      const currentSeq = readHostSeq(frame.currentSeq);
      const bootId = typeof frame.bootId === 'string' ? frame.bootId : undefined;
      const estop = typeof frame.estop === 'boolean' ? frame.estop : undefined;
      options.onHostStatus?.({
        currentSeq,
        ...(bootId !== undefined ? { bootId } : {}),
        ...(estop !== undefined ? { estop } : {}),
      });
      applyHostGeneration(bootId, currentSeq, false);
      return;
    }

    if (frame.type === 'resync-required') {
      const currentSeq = readHostSeq(frame.currentSeq);
      const bootId = typeof frame.bootId === 'string' ? frame.bootId : undefined;
      applyHostGeneration(bootId, currentSeq, true);
      return;
    }

    if (typeof frame.channel === 'string') {
      // REMOTE_HOST_PROTOCOL_SPEC §1.4: PC 화면 전용 확인 코드는 원격에서 이중 방어로 무시한다.
      if (frame.channel === 'remote-approval:challenge') return;
      if (typeof frame.seq === 'number' && frame.seq > connectionState.lastSeq) {
        updateState({ lastSeq: frame.seq });
      }
      if (frame.channel === 'chat:event' && frame.payload && typeof frame.payload === 'object') {
        const events = (frame.payload as { readonly events?: readonly unknown[] }).events;
        if (Array.isArray(events)) {
          for (let idx = events.length - 1; idx >= 0; idx -= 1) {
            const ev = events[idx];
            if (ev && typeof ev === 'object' && typeof (ev as { readonly at?: unknown }).at === 'string') {
              calibratePcClockFromEventIso((ev as { readonly at: string }).at, nowMs());
              break;
            }
          }
        }
      }
      const listeners = eventListeners.get(frame.channel);
      if (!listeners || listeners.size === 0) return;
      for (const listener of listeners) {
        listener(frame.payload);
      }
    }
  }

  function sendPeerFrame(type: 'peer-hello' | 'peer-heartbeat' | 'peer-action-result', payload: object): boolean {
    if (!socket || socket.readyState !== WS_OPEN) return false;
    try {
      socket.send(JSON.stringify({ ...payload, type }));
      return true;
    } catch {
      return false;
    }
  }

  async function openEventStream(): Promise<void> {
    if (manuallyDisconnected || connectingWs) return;
    if (socket && socket.readyState === WS_OPEN) return;

    connectingWs = true;
    if (connectionState.status === 'disconnected') {
      updateState({ status: 'connecting', lastError: null });
    }

    let openingHeadersSocket = false;
    try {
      const endpoint = await ensureEndpoint();
      let wsUrl: string;
      let wsHeaders: Record<string, string> = {};

      if (useTicketAuth) {
        const ticket = await requestWsTicket(endpoint);
        wsUrl = `${toWebSocketBaseUrl(endpoint.url)}/ws/v1/events?ticket=${encodeURIComponent(ticket)}&afterSeq=${connectionState.lastSeq}`;
      } else {
        const accessToken = await options.getAccessToken();
        const wsPathWithQuery = `/ws/v1/events?afterSeq=${connectionState.lastSeq}`;
        const hmacHeaders = await buildRemoteHmacHeaders({
          deviceId: options.deviceId,
          method: 'GET',
          pathWithQuery: wsPathWithQuery,
          rawBody: '',
          signRequest: signer,
          nowMs,
          randomNonce: options.randomNonce,
        });
        wsHeaders = {
          ...hmacHeaders,
          Authorization: `Bearer ${accessToken}`,
        };
        wsUrl = `${toWebSocketBaseUrl(endpoint.url)}${wsPathWithQuery}`;
      }

      if (manuallyDisconnected) return;
      if (cachedEndpoint && cachedEndpoint.url !== endpoint.url) {
        connectingWs = false;
        void openEventStream();
        return;
      }
      openingHeadersSocket = !useTicketAuth;
      const ws = wsFactory(wsUrl, wsHeaders);
      openingHeadersSocket = false;
      socket = ws;
      let wsOpened = false;

      ws.addEventListener('open', () => {
        if (socket !== ws) return;
        wsOpened = true;
        wsAuthRefreshTried = false;
        connectingWs = false;
        if (options.clientClass) {
          try {
            ws.send(JSON.stringify({
              type: 'client-hello',
              clientClass: options.clientClass,
              mirror: options.mirrorSubscribed === true,
            }));
          } catch {
            // 분류 알림 실패는 이벤트 수신을 막지 않는다.
          }
        }
        startHeartbeat(ws);
        updateState({
          status: 'connected',
          reconnectAttempt: 0,
          lastError: null,
        });
        startLanRecoveryMonitor();
      });

      ws.addEventListener('message', (event) => {
        if (socket !== ws) return;
        handleWsMessage(event);
      });

      ws.addEventListener('error', () => {
        if (socket !== ws) return;
        updateState({ lastError: 'WebSocket 전송 오류' });
      });

      ws.addEventListener('close', (event) => {
        if (socket !== ws) return;
        socket = null;
        connectingWs = false;
        clearHeartbeat();
        if (manuallyDisconnected) {
          updateState({ status: 'disconnected', reconnectAttempt: 0 });
          return;
        }
        if (!wsOpened && !wsAuthRefreshTried && isWsAuthRejection(event)) {
          wsAuthRefreshTried = true;
          void Promise.resolve(options.onAuthExpired())
            .catch(() => false)
            .then((refreshed) => {
              if (manuallyDisconnected || connectingWs || socket) return;
              if (refreshed) {
                void openEventStream();
                return;
              }
              scheduleReconnect('WebSocket 인증 또는 핸드셰이크가 거부되었습니다.');
            });
          return;
        }
        scheduleReconnect('WebSocket 연결이 종료되었습니다.');
      });
    } catch (error) {
      connectingWs = false;
      const message = error instanceof Error ? error.message : String(error);
      if (openingHeadersSocket && !wsAuthRefreshTried && isWsAuthRejection(error)) {
        wsAuthRefreshTried = true;
        const refreshed = await Promise.resolve(options.onAuthExpired()).catch(() => false);
        if (manuallyDisconnected || connectingWs || socket) return;
        if (refreshed) {
          void openEventStream();
          return;
        }
      }
      scheduleReconnect(message);
    }
  }

  const ipc: AiStroIpcBridge = {
    invoke<C extends IpcInvokeChannel>(
      channel: C,
      request: IpcInvokeMap[C]['request'],
    ): Promise<IpcInvokeMap[C]['response']> {
      return invokeInternal(channel, request, false, false) as Promise<IpcInvokeMap[C]['response']>;
    },

    send<C extends IpcSendChannel>(channel: C, payload: IpcSendMap[C]): void {
      // V2-FE-03: 승인·E-STOP 등 전송 유실을 0으로 만들기 위해 서명된 HTTP POST /api/v1/ipc/send/:channel을 기본 경로로 사용한다.
      // 계약 페이로드에 없는 OTP는 런타임 추가 필드에서 들어 올려 헤더·본문으로만 보낸다.
      let body: unknown = payload;
      let totpCode: string | undefined;
      if (payload && typeof payload === 'object' && 'totpCode' in payload) {
        const raw = (payload as { totpCode?: unknown }).totpCode;
        if (typeof raw === 'string' && raw.trim().length > 0) {
          totpCode = raw.trim();
          const rest = { ...(payload as object) } as { totpCode?: unknown };
          delete rest.totpCode;
          body = rest;
        }
      }
      void sendOverHttp(channel, body, false, false, totpCode).catch((error) => {
        const err = error instanceof Error ? error : new Error(String(error));
        options.onSendError?.(channel, err);
      });
    },

    on<C extends IpcEventChannel>(channel: C, listener: (payload: IpcEventMap[C]) => void): () => void {
      let set = eventListeners.get(channel);
      if (!set) {
        set = new Set();
        eventListeners.set(channel, set);
      }
      const typedListener = listener as (payload: unknown) => void;
      set.add(typedListener);

      if (!manuallyDisconnected && socket === null && !connectingWs && reconnectTimer === null) {
        void openEventStream();
      }

      return () => {
        const current = eventListeners.get(channel);
        if (!current) return;
        current.delete(typedListener);
        if (current.size === 0) {
          eventListeners.delete(channel);
        }
      };
    },
  };

  const userAgent =
    typeof globalThis.navigator !== 'undefined' && typeof globalThis.navigator.userAgent === 'string'
      ? globalThis.navigator.userAgent
      : 'remote';

  async function connect(): Promise<void> {
    if (watchNetworkResume) {
      globalThis.window?.addEventListener('online', handleNetworkOnline);
      globalThis.document?.addEventListener('visibilitychange', reconnectWhenVisible);
    }
    clearLanCooldown();
    if (connectingWs || socket?.readyState === WS_OPEN) return;
    manuallyDisconnected = false;
    wsAuthRefreshTried = false;
    clearReconnectTimer();
    if (connectionState.status === 'disconnected' || connectionState.status === 'reconnecting') {
      cachedEndpoint = null;
      updateState({ reconnectAttempt: 0 });
    }
    await openEventStream();
  }

  function handleNetworkOnline(): void {
    // 네트워크가 바뀌면(예: 5G → 집 Wi-Fi) LAN 쿨다운을 해제하고 LAN 복귀 또는 재연결을 즉시 평가한다.
    clearLanCooldown();
    if (connectionState.status === 'connected' && cachedEndpoint && cachedEndpoint.mode !== 'lan') {
      void tryPromoteToLan();
    }
    reconnectIfNeeded();
  }

  function reconnectIfNeeded(): void {
    if (connectionState.status !== 'connected') {
      void connect().catch(() => undefined);
      return;
    }
    if (cachedEndpoint && cachedEndpoint.mode !== 'lan' && !isLanInCooldown()) {
      void tryPromoteToLan();
    }
    const activeSocket = socket;
    if (activeSocket === null || resumeProbe !== null) return;

    const reconnect = () => {
      if (socket !== activeSocket) return;
      socket = null;
      clearHeartbeat();
      clearLanRecoveryTimer();
      if (cachedEndpoint?.mode === 'lan') {
        recordLanInstability();
      }
      cachedEndpoint = null;
      try {
        activeSocket.close(4002, 'resume-liveness-failed');
      } catch {
        // 이미 닫힌 소켓이어도 재연결을 계속한다.
      }
      updateState({ status: 'reconnecting', lastError: 'resume-liveness-failed' });
      if (!manuallyDisconnected) void openEventStream();
    };

    // 절전 중 중단된 하트비트 타이머 대신 복귀 시점에 새 프로브를 시작한다.
    startHeartbeat(activeSocket);
    lastPingTs = Math.max(nowMs(), lastPingTs + 1);
    resumeProbe = { ts: lastPingTs, timer: setTimeout(reconnect, resumePingTimeoutMs) };
    try {
      activeSocket.send(JSON.stringify({ type: 'ping', ts: lastPingTs }));
    } catch {
      reconnect();
    }
  }

  function reconnectWhenVisible(): void {
    if (globalThis.document?.visibilityState === 'visible') reconnectIfNeeded();
  }

  return {
    versions: {
      electron: 'remote-bridge',
      chrome: userAgent,
      node: 'remote',
    },
    platform: options.platform ?? 'remote-desktop',
    getPathForFile: () => '',
    ipc: Object.freeze(ipc),

    async createPreviewUrl(path): Promise<string | null> {
      try {
        const endpoint = await ensureEndpoint();
        const rawBody = JSON.stringify({ path });
        const request = () => signedFetch(endpoint, 'POST', '/api/v1/preview-ticket', rawBody);
        let response = await request();
        if (response.status === 401 && await options.onAuthExpired()) response = await request();
        if (!response.ok) return null;
        const result = parseJsonSafe<{ ok?: boolean; ticket?: string; urlPath?: string }>(await response.text());
        if (result?.ok !== true || typeof result.ticket !== 'string' || !/^[0-9a-f]{64}$/.test(result.ticket)) return null;
        const urlPath = `/api/v1/preview/${result.ticket}/`;
        return result.urlPath === urlPath ? endpoint.url + urlPath : null;
      } catch {
        return null;
      }
    },

    async completeVoiceBrainstorm(input) {
      let response: Response;
      let result: { ok?: boolean; text?: unknown; provider?: unknown } | null;
      try {
        const endpoint = await ensureEndpoint();
        const body = JSON.stringify(input);
        const request = () => signedFetch(endpoint, 'POST', '/api/v1/voice-brainstorm/complete', body);
        response = await request();
        if (response.status === 401 && await options.onAuthExpired()) response = await request();
        result = parseJsonSafe(await response.text());
      } catch {
        throw new Error('PC에서 음성 브레인스토밍 응답을 받지 못했습니다.');
      }
      if (!response.ok) {
        switch (response.status) {
          case 400: throw new Error('음성 브레인스토밍 요청이 올바르지 않습니다.');
          case 401: throw new Error('기기 인증이 만료되었습니다. PC에 다시 연결해 주세요.');
          case 403: throw new Error('이 기기에는 음성 브레인스토밍 실행 권한이 없습니다.');
          case 423: throw new Error('긴급 정지 또는 기기 잠금 상태입니다.');
          case 429: throw new Error('음성 브레인스토밍이 진행 중입니다. 잠시 후 다시 시도해 주세요.');
          case 503: throw new Error('PC에서 음성 브레인스토밍을 사용할 수 없습니다.');
          default: throw new Error('PC에서 음성 브레인스토밍 응답을 받지 못했습니다.');
        }
      }
      if (result?.ok !== true || typeof result.text !== 'string' || !result.text.trim()
        || (result.provider !== 'claude' && result.provider !== 'codex')) {
        throw new Error('PC의 음성 브레인스토밍 응답 형식이 올바르지 않습니다.');
      }
      return { text: result.text, provider: result.provider };
    },

    async checkClientApkUpdate<T extends ClientUpdateTarget>(target: T): Promise<RemoteClientApkInfo<T> | null> {
      try {
        const endpoint = await ensureEndpoint();
        const rawBody = JSON.stringify({ target });
        const request = () => signedFetch(endpoint, 'POST', '/api/v1/client-update/check', rawBody);
        let response = await request();
        if (response.status === 401 && await options.onAuthExpired()) response = await request();
        if (!response.ok) return null;
        const parsed = parseJsonSafe<RemoteClientApkInfo & { readonly ok?: boolean }>(await response.text());
        if (!parsed || parsed.ok !== true || typeof parsed.available !== 'boolean') return null;
        return {
          available: parsed.available,
          target,
          ...(typeof parsed.hostVersion === 'string' ? { hostVersion: parsed.hostVersion } : {}),
          ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
          ...(typeof parsed.buildTimeMs === 'number' ? { buildTimeMs: parsed.buildTimeMs } : {}),
          ...(typeof parsed.sizeBytes === 'number' ? { sizeBytes: parsed.sizeBytes } : {}),
          ...(typeof parsed.sha256 === 'string' ? { sha256: parsed.sha256 } : {}),
          ...(typeof parsed.filename === 'string' ? { filename: parsed.filename } : {}),
        };
      } catch {
        return null;
      }
    },

    async requestClientApkTicket<T extends ClientUpdateTarget>(target: T): Promise<RemoteClientApkTicket<T> | null> {
      try {
        const endpoint = await ensureEndpoint();
        const rawBody = JSON.stringify({ target });
        const request = () => signedFetch(endpoint, 'POST', '/api/v1/client-update/ticket', rawBody);
        let response = await request();
        if (response.status === 401 && await options.onAuthExpired()) response = await request();
        if (!response.ok) return null;
        const parsed = parseJsonSafe<{
          readonly ok?: boolean;
          readonly ticket?: string;
          readonly urlPath?: string;
          readonly version?: string;
          readonly buildTimeMs?: number;
          readonly sizeBytes?: number;
          readonly sha256?: string;
          readonly filename?: string;
        }>(await response.text());
        if (
          parsed?.ok !== true
          || typeof parsed.ticket !== 'string'
          || !/^[0-9a-f]{64}$/.test(parsed.ticket)
          || typeof parsed.sha256 !== 'string'
          || typeof parsed.filename !== 'string'
          || typeof parsed.version !== 'string'
        ) {
          return null;
        }
        const expectedPath = `/api/v1/client-update/apk/${parsed.ticket}`;
        if (parsed.urlPath !== expectedPath) return null;
        return {
          url: endpoint.url + expectedPath,
          target,
          version: parsed.version,
          buildTimeMs: typeof parsed.buildTimeMs === 'number' ? parsed.buildTimeMs : 0,
          sizeBytes: typeof parsed.sizeBytes === 'number' ? parsed.sizeBytes : 0,
          sha256: parsed.sha256,
          filename: parsed.filename,
        };
      } catch {
        return null;
      }
    },

    sendPeerHello: (payload) => sendPeerFrame('peer-hello', payload),
    sendPeerHeartbeat: (payload) => sendPeerFrame('peer-heartbeat', payload ?? {}),
    sendPeerActionResult: (payload) => sendPeerFrame('peer-action-result', payload),
    onPeerActionRequest(listener) {
      peerActionListeners.add(listener);
      return () => { peerActionListeners.delete(listener); };
    },
    onPeerActionCancel(listener) {
      peerCancelListeners.add(listener);
      return () => { peerCancelListeners.delete(listener); };
    },
    connect,

    disconnect(): void {
      if (watchNetworkResume) {
        globalThis.window?.removeEventListener('online', handleNetworkOnline);
        globalThis.document?.removeEventListener('visibilitychange', reconnectWhenVisible);
      }
      manuallyDisconnected = true;
      connectingWs = false;
      clearReconnectTimer();
      clearLanRecoveryTimer();
      clearHeartbeat();
      if (socket) {
        const active = socket;
        socket = null;
        try {
          active.close(1000, 'client-disconnect');
        } catch {
          // 이미 닫힌 소켓은 무시한다.
        }
      }
      updateState({ status: 'disconnected', reconnectAttempt: 0 });
    },

    getConnectionState(): RemoteConnectionState {
      return connectionState;
    },

    onConnectionStateChange(listener: (state: RemoteConnectionState) => void): () => void {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
  };
}
