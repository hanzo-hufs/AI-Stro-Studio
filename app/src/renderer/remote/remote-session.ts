import type { ParsedPairingQrPayload, RemotePairingSubmitPayload } from '../components/remote/RemoteConnectModal';
import {
  base64ToBytes,
  buildRemoteHmacHeaders,
  generateNonceHex,
  getWebCrypto,
  sha256HexWebCrypto,
  signRemoteRequestWebCrypto,
  utf8ToBytes,
} from './crypto-web';
import type { RemoteAistroBridgeOptions, ResolveEndpointContext } from './remote-bridge';
import { readTailscaleUrl } from './bootstrap-mode';
import {
  DEFAULT_GIST_FILENAME,
  decryptGistEndpointEnvelope,
  isPrivateOrLoopbackHost,
  probeLanEndpoint,
  resolveRemoteEndpoint,
  type RemoteEndpointConfig,
  type ResolvedEndpoint,
} from './endpoint-resolver';

interface RemoteSessionDeps {
  readonly fetchImpl?: typeof fetch;
  readonly platform?: string;
  readonly nowMs?: () => number;
  readonly skipLan?: boolean;
  readonly onEndpointResolved?: (endpoint: ResolvedEndpoint) => void;
  /** 진행 중인 페어링을 밖에서 끊을 때 연결한다. `cancelActivePairing()`도 같은 시도를 끊는다. */
  readonly signal?: AbortSignal;
}

export async function pairWithRemoteHost(
  payload: RemotePairingSubmitPayload,
  deps: RemoteSessionDeps = {},
): Promise<RemotePairedCredentials> {
  if (payload.mode === 'manual') throw new Error(MANUAL_PAIRING_GUIDANCE);
  if (!payload.qrPayload) throw new Error('QR 페어링 페이로드가 비어 있습니다.');
  return requestRemotePairing({
    qr: payload.qrPayload,
    deviceName: payload.deviceName,
    totpCode: payload.totpCode,
  }, { ...deps, platform: deps.platform ?? 'remote-desktop' });
}

export type RemoteBridgeAuth = RemoteAistroBridgeOptions;

type PairedEndpointCredentials = Pick<
  RemotePairedCredentials,
  'hostId' | 'deviceId' | 'lanUrl' | 'tailscaleUrl' | 'namedTunnelUrl' | 'quickTunnelUrl' | 'gistId' | 'gistEncKey' | 'baseUrl'
>;

function withDefaultRemotePort(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' || url.port === '48712') return null;
    url.port = '48712';
    return url.origin;
  } catch {
    return null;
  }
}

export async function resolvePairedEndpoint(
  credentials: PairedEndpointCredentials,
  deviceSecret: string,
  deps: RemoteSessionDeps = {},
): Promise<ResolvedEndpoint> {
  const skipLan = deps.skipLan === true;
  const config: RemoteEndpointConfig = {
    expectedHostId: credentials.hostId,
    expectedGistHostId: (await sha256HexWebCrypto(credentials.hostId)).slice(0, 16),
    lanUrl: credentials.lanUrl ?? null,
    tailscaleUrl: credentials.tailscaleUrl ?? null,
    namedTunnelUrl: credentials.namedTunnelUrl ?? null,
    quickTunnelUrl: credentials.quickTunnelUrl ?? null,
    skipLan,
    gistId: credentials.gistId ?? null,
    gistEncKey: credentials.gistEncKey ?? null,
    deviceId: credentials.deviceId,
    deviceSecret,
  };
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const probeDeps: RemoteSessionDeps = {
    ...deps,
    fetchImpl: (input, init) => fetchImpl(input, { ...init, cache: 'no-store' }),
  };
  let endpoint: ResolvedEndpoint | undefined;
  try {
    endpoint = await resolveRemoteEndpoint(config, probeDeps);
  } catch (error) {
    const { baseUrl, lanUrl, tailscaleUrl, namedTunnelUrl, quickTunnelUrl } = credentials;
    const fixedLanUrl = skipLan ? null : withDefaultRemotePort(lanUrl);
    const fixedTailscaleUrl = withDefaultRemotePort(tailscaleUrl);
    if (fixedLanUrl || fixedTailscaleUrl) {
      // 이전 버전에서 저장한 임시 포트는 호스트 ID를 확인한 뒤 고정 포트로 전환한다.
      try {
        endpoint = await resolveRemoteEndpoint({
          ...config,
          lanUrl: fixedLanUrl, tailscaleUrl: fixedTailscaleUrl,
          namedTunnelUrl: null, quickTunnelUrl: null, gistId: null,
        }, probeDeps);
      } catch {
        // 페어링 교환에 성공한 주소를 사용하는 기존 폴백을 유지한다.
      }
    }
    if (!endpoint) {
      const normalizedLan = normalizeBaseUrl(lanUrl ?? '');
      const fallbackUrl = (skipLan && baseUrl && normalizeBaseUrl(baseUrl) === normalizedLan)
        ? (namedTunnelUrl ?? quickTunnelUrl ?? baseUrl)
        : baseUrl;
      if (!fallbackUrl) throw error;
      const normalizedFallback = normalizeBaseUrl(fallbackUrl);
      const mode = normalizedFallback === normalizedLan ? 'lan'
        : normalizedFallback === normalizeBaseUrl(tailscaleUrl ?? '') ? 'tailscale'
        : normalizedFallback === normalizeBaseUrl(namedTunnelUrl ?? '') ? 'named-tunnel' : 'quick-tunnel';
      return { url: fallbackUrl, mode, latencyMs: 0 };
    }
  }
  deps.onEndpointResolved?.(endpoint);
  return endpoint;
}

/**
 * Cloudflare 등 외부 터널 연결 중에 집 LAN 직결이 다시 가능한지 가볍게 1회 점검한다.
 * LAN이 정상 응답하면 `onEndpointResolved`로 통지하고 LAN 엔드포인트를 반환한다.
 */
export async function probePairedLanEndpoint(
  credentials: PairedEndpointCredentials,
  deviceSecret: string,
  deps: RemoteSessionDeps = {},
): Promise<ResolvedEndpoint | null> {
  if (!credentials.lanUrl) return null;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const probeDeps: RemoteSessionDeps = {
    ...deps,
    fetchImpl: (input, init) => fetchImpl(input, { ...init, cache: 'no-store' }),
  };
  const expectedGistHostId = (await sha256HexWebCrypto(credentials.hostId)).slice(0, 16);
  const candidates = [credentials.lanUrl, withDefaultRemotePort(credentials.lanUrl)]
    .filter((u): u is string => typeof u === 'string' && u.trim().length > 0);
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = normalizeBaseUrl(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const resolved = await probeLanEndpoint({
      lanUrl: normalized,
      expectedHostId: credentials.hostId,
      expectedGistHostId,
      deviceId: credentials.deviceId,
      deviceSecret,
    }, probeDeps);
    if (resolved) {
      deps.onEndpointResolved?.(resolved);
      return resolved;
    }
  }
  return null;
}

export function createDesktopRemoteSession(
  initialCredentials: RemotePairedCredentials,
  deps: RemoteSessionDeps & {
    readonly onCredentialsUpdated?: (next: RemotePairedCredentials) => void;
    /** 호스트가 TOTP를 요구할 때 6자리 코드를 받는다. `null`은 취소. */
    readonly onTotpPrompt?: RemoteBridgeAuth['onTotpPrompt'];
    readonly onSendError?: RemoteBridgeAuth['onSendError'];
  } = {},
) {
  let secret: string | null = initialCredentials.deviceSecret;
  let tokens: { accessToken: string; refreshToken: string } | null = {
    accessToken: initialCredentials.accessToken,
    refreshToken: initialCredentials.refreshToken,
  };
  let currentCredentials: RemotePairedCredentials = { ...initialCredentials };
  let refresh: Promise<boolean> | null = null;
  const clearedError = () => new Error('원격 인증 세션이 종료되었습니다.');
  const publishCredentials = () => {
    if (secret === null || tokens === null) return;
    currentCredentials = {
      ...currentCredentials,
      deviceSecret: secret,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
    deps.onCredentialsUpdated?.(currentCredentials);
  };
  const sessionDeps: RemoteSessionDeps = {
    fetchImpl: deps.fetchImpl,
    platform: deps.platform,
    nowMs: deps.nowMs,
    skipLan: deps.skipLan,
    signal: deps.signal,
    onEndpointResolved: (resolved) => {
      const lanUrl = resolved.mode === 'lan' ? resolved.url : currentCredentials.lanUrl;
      const tailscaleUrl = resolved.mode === 'tailscale' ? resolved.url : currentCredentials.tailscaleUrl;
      const namedTunnelUrl = resolved.mode === 'named-tunnel' ? resolved.url : currentCredentials.namedTunnelUrl;
      const quickTunnelUrl = resolved.mode === 'quick-tunnel' ? resolved.url : currentCredentials.quickTunnelUrl;
      const unchanged = resolved.url === currentCredentials.baseUrl
        && lanUrl === currentCredentials.lanUrl
        && tailscaleUrl === currentCredentials.tailscaleUrl
        && namedTunnelUrl === currentCredentials.namedTunnelUrl
        && quickTunnelUrl === currentCredentials.quickTunnelUrl;
      if (!unchanged && secret !== null && tokens !== null) {
        currentCredentials = {
          ...currentCredentials,
          baseUrl: resolved.url,
          ...(lanUrl !== undefined ? { lanUrl } : {}),
          ...(tailscaleUrl !== undefined ? { tailscaleUrl } : {}),
          ...(namedTunnelUrl !== undefined ? { namedTunnelUrl } : {}),
          ...(quickTunnelUrl !== undefined ? { quickTunnelUrl } : {}),
        };
        publishCredentials();
      }
      deps.onEndpointResolved?.(resolved);
    },
  };
  const resolveEndpoint = async (_context?: ResolveEndpointContext) => {
    if (secret === null) throw clearedError();
    return resolvePairedEndpoint(currentCredentials, secret, sessionDeps);
  };
  const probePreferredLan = async () => {
    if (secret === null) return null;
    return probePairedLanEndpoint(currentCredentials, secret, sessionDeps);
  };

  const auth: RemoteBridgeAuth = {
    deviceId: currentCredentials.deviceId,
    getEndpoint: () => resolveEndpoint(),
    resolveEndpoint,
    probePreferredLan,
    signRequest: async (method, path, timestamp, nonce, hash) => {
      if (secret === null) throw clearedError();
      return signRemoteRequestWebCrypto(secret, method, path, timestamp, nonce, hash);
    },
    verifyControlFrames: true,
    getAccessToken: async () => {
      if (tokens === null) throw clearedError();
      return tokens.accessToken;
    },
    onAuthExpired: () => {
      if (secret === null || tokens === null) return Promise.resolve(false);
      if (!refresh) {
        const refreshed = { ...tokens };
        refresh = refreshPairedTokens({ ...currentCredentials, deviceSecret: secret }, refreshed, sessionDeps)
          .then((ok) => {
            if (!ok || secret === null || tokens === null) return false;
            tokens = refreshed;
            publishCredentials();
            return true;
          })
          .finally(() => { refresh = null; });
      }
      return refresh;
    },
    onTotpPrompt: deps.onTotpPrompt ?? (async () => null),
    ...(deps.onSendError ? { onSendError: deps.onSendError } : {}),
    platform: deps.platform ?? 'remote-desktop',
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.nowMs ? { nowMs: deps.nowMs } : {}),
  };

  return {
    auth,
    clear() {
      secret = null;
      tokens = null;
    },
  };
}

export const PAIR_EXCHANGE_PATH = '/api/v1/pair/exchange';
export const AUTH_REFRESH_PATH = '/api/v1/auth/refresh';
export const REMOTE_CLIENT_ID_STORAGE_KEY = 'aistro:remote-client-instance-id';

export function getOrCreateRemoteClientId(storage?: Pick<Storage, 'getItem' | 'setItem'>): string {
  const generateId = () => globalThis.crypto?.randomUUID?.() ?? generateNonceHex();
  let generated: string | undefined;
  try {
    const target = storage ?? globalThis.localStorage;
    const existing = target?.getItem(REMOTE_CLIENT_ID_STORAGE_KEY);
    if (existing && /^[^\s\p{White_Space}\p{Cc}]{8,128}$/u.test(existing)) return existing;
    generated = generateId();
    target?.setItem(REMOTE_CLIENT_ID_STORAGE_KEY, generated);
  } catch {
    // 저장소 접근이 차단되면 이번 연결에 쓸 임시 ID를 반환한다.
  }
  return generated ?? generateId();
}

export const MANUAL_PAIRING_GUIDANCE =
  '6자리 코드 수동 입력은 페어링 세션 ID와 서명 키(pairSecret)가 없어 호스트가 요청을 검증할 수 없습니다. ' +
  '메인 PC의 [설정 → 원격 호스트 · 모바일]에 표시된 QR 코드를 [카메라로 QR 코드 스캔]하거나 [QR 데이터 복사]해 붙여넣어 주세요.';

export interface RemotePairedCredentials {
  readonly hostId: string;
  readonly deviceId: string;
  readonly deviceSecret: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly trustTier?: 'readonly' | 'standard' | 'trusted';
  readonly lanUrl?: string;
  readonly tailscaleUrl?: string | null;
  readonly quickTunnelUrl?: string;
  readonly namedTunnelUrl?: string;
  readonly gistId?: string;
  readonly gistEncKey?: Uint8Array;
  /** 페어링 교환이 성공한 호스트 기준 URL(엔드포인트 탐색 폴백용). */
  readonly baseUrl: string;
}

function isTrustTier(value: unknown): value is NonNullable<RemotePairedCredentials['trustTier']> {
  return value === 'readonly' || value === 'standard' || value === 'trusted';
}

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

type PairingQrWithEndpoints = ParsedPairingQrPayload & {
  readonly tailscaleUrl?: string | null;
  readonly endpoints?: { readonly tailscaleUrl?: string | null };
};

function uniqueCandidateUrls(qr: ParsedPairingQrPayload, tailscaleUrl: string | null): string[] {
  const urls: string[] = [];
  for (const candidate of [qr.usbUrl, qr.lanUrl, tailscaleUrl, qr.namedTunnelUrl, qr.quickTunnelUrl]) {
    if (typeof candidate !== 'string') continue;
    const normalized = normalizeBaseUrl(candidate);
    if (normalized.length > 0 && !urls.includes(normalized)) {
      urls.push(normalized);
    }
  }
  return urls;
}

async function buildPairingHeaders(
  pairSecret: string,
  rawBody: string,
  deps: { readonly nowMs?: () => number },
): Promise<Record<string, string>> {
  const timestampSec = Math.floor((deps.nowMs ? deps.nowMs() : Date.now()) / 1000);
  const nonce = generateNonceHex(16);
  const bodyHash = await sha256HexWebCrypto(rawBody);
  const signature = await signRemoteRequestWebCrypto(
    pairSecret,
    'POST',
    PAIR_EXCHANGE_PATH,
    timestampSec,
    nonce,
    bodyHash,
  );
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-AIStro-Timestamp': String(timestampSec),
    'X-AIStro-Nonce': nonce,
    'X-AIStro-Signature': signature,
  };
}

/** 메인 `crypto-auth.ts`의 `encryptPairingResponse`와 같은 값이어야 한다. */
const PAIR_RESPONSE_ENC = 'aes-256-gcm';
const PAIR_RESPONSE_INFO = 'aistro-pair-response-v1';

/** 암호화된 페어링 응답을 연다. 암호화를 모르는 이전 호스트의 평문 응답은 그대로 돌려준다. */
async function openPairingResponse(
  issued: Record<string, unknown>,
  pairSecret: string,
  pairSessionId: string,
): Promise<Record<string, unknown>> {
  if (issued.enc === undefined) return issued;
  try {
    if (issued.enc !== PAIR_RESPONSE_ENC) throw new Error('unsupported');
    const { subtle } = getWebCrypto();
    const material = await subtle.importKey('raw', utf8ToBytes(pairSecret), 'HKDF', false, ['deriveKey']);
    const key = await subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: utf8ToBytes(pairSessionId), info: utf8ToBytes(PAIR_RESPONSE_INFO) },
      material, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
    );
    const plain = await subtle.decrypt({
      name: 'AES-GCM',
      iv: base64ToBytes(String(issued.iv)),
      additionalData: utf8ToBytes(`${PAIR_RESPONSE_INFO}\n${pairSessionId}`),
    }, key, base64ToBytes(String(issued.ciphertext)));
    return JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
  } catch {
    throw new Error('페어링 응답을 확인하지 못했습니다. 메인 PC에서 새 QR 코드를 만들어 다시 시도해 주세요.');
  }
}

const PAIR_LAN_TIMEOUT_MS = 4_000;
const PAIR_TUNNEL_TIMEOUT_MS = 8_000;
const PAIR_CLOCK_SKEW_MESSAGE = '집 PC와 이 기기의 시계가 맞지 않습니다. 양쪽 기기의 날짜와 시간을 자동 설정으로 맞춘 뒤 다시 시도해 주세요.';
const PAIR_NETWORK_MESSAGE = '집 PC에 닿지 못했습니다. 같은 Wi-Fi에 연결되어 있는지, 또는 외부망 주소가 살아 있는지 확인해 주세요.';
const PAIR_CANCEL_MESSAGE = '페어링을 취소했습니다.';

let activePairingAbort: AbortController | null = null;

/** 지금 진행 중인 페어링 HTTP 시도를 끊는다. 데스크톱 호출부도 이 함수만으로 취소할 수 있다. */
export function cancelActivePairing(): void {
  activePairingAbort?.abort();
}

function pairingTimeoutMs(baseUrl: string): number {
  try {
    if (isPrivateOrLoopbackHost(new URL(baseUrl).hostname)) return PAIR_LAN_TIMEOUT_MS;
  } catch {
    // 주소가 아니면 터널 제한 시간을 쓴다.
  }
  return PAIR_TUNNEL_TIMEOUT_MS;
}

function pairingErrorMessage(status: number, code: string | undefined): string {
  if (code === 'TIMESTAMP_SKEW') return PAIR_CLOCK_SKEW_MESSAGE;
  if (status === 423 || code === 'LOCKED') {
    return '페어링이 일시적으로 잠겼습니다. 15분 뒤 다시 시도해 주세요.';
  }
  if (status === 429 || code === 'PAIRING_BUSY') {
    return '페어링 요청이 이미 진행 중입니다. 잠시 뒤 다시 시도해 주세요.';
  }
  if (status === 401 || code === 'PAIRING_FAILED') {
    return '페어링 코드 또는 Google OTP가 올바르지 않습니다. 메인 PC의 최신 페어링 세션으로 다시 시도해 주세요.';
  }
  if (status === 404) {
    return '호스트가 페어링 요청을 검증하지 못했습니다. 페어링 세션이 만료되었거나 QR 페이로드가 다른 호스트의 것입니다.';
  }
  return `페어링 교환에 실패했습니다 (HTTP ${status}${code ? ` ${code}` : ''}).`;
}

function isUserAbort(error: unknown, parent: AbortSignal): boolean {
  return parent.aborted || (error instanceof Error && error.name === 'AbortError' && parent.aborted);
}

async function readPairingCode(response: Response): Promise<string | undefined> {
  try {
    const parsed = (await response.json()) as { readonly code?: unknown };
    return typeof parsed?.code === 'string' ? parsed.code : undefined;
  } catch {
    return undefined;
  }
}

async function loadGistFallbackUrls(
  qr: PairingQrWithEndpoints,
  fetchImpl: typeof fetch,
  parent: AbortSignal,
  nowMs?: () => number,
): Promise<string[]> {
  const gistId = qr.gistId?.trim() ?? '';
  if (!gistId || !qr.gistEncKey || !/^[A-Za-z0-9_-]{1,64}$/.test(gistId)) return [];
  let key: Uint8Array;
  try {
    key = base64ToBytes(qr.gistEncKey);
  } catch {
    return [];
  }
  if (key.byteLength !== 32) return [];
  const attempt = new AbortController();
  const timer = setTimeout(() => attempt.abort(), PAIR_TUNNEL_TIMEOUT_MS);
  const onAbort = () => attempt.abort();
  if (parent.aborted) attempt.abort();
  else parent.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetchImpl(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json' },
      redirect: 'error',
      credentials: 'omit',
      signal: attempt.signal,
    });
    if (!response.ok) return [];
    const body = (await response.json()) as { readonly files?: Readonly<Record<string, { readonly content?: string }>> };
    const content = body.files?.[DEFAULT_GIST_FILENAME]?.content;
    if (typeof content !== 'string' || content.trim().length === 0) return [];
    const decrypted = await decryptGistEndpointEnvelope(JSON.parse(content), key, {
      ...(qr.hostId ? { expectedHostId: qr.hostId } : {}),
      ...(nowMs ? { nowMs: nowMs() } : {}),
    });
    return [decrypted.lanUrl, decrypted.namedTunnelUrl, decrypted.quickTunnelUrl]
      .filter((url): url is string => typeof url === 'string' && url.trim().length > 0)
      .map((url) => normalizeBaseUrl(url));
  } catch (error) {
    if (isUserAbort(error, parent)) throw new Error(PAIR_CANCEL_MESSAGE);
    return [];
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', onAbort);
  }
}

/**
 * QR 페어링 페이로드로 `POST /api/v1/pair/exchange`를 호출한다.
 * 1겹 HMAC 서명은 `pairSecret`으로 계산하며 페어링 요청에는 `X-AIStro-Device-Id` 헤더를 보내지 않는다.
 * 각 주소는 따로 제한 시간을 갖고, 한 주소의 네트워크 실패가 다음 주소와 Gist 폴백을 막지 않는다.
 */
export async function requestRemotePairing(
  input: {
    readonly qr: PairingQrWithEndpoints;
    readonly deviceName: string;
    readonly totpCode: string;
    readonly clientId?: string;
  },
  deps: RemoteSessionDeps = {},
): Promise<RemotePairedCredentials> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('네트워크(fetch) 기능을 사용할 수 없습니다.');
  }
  const userAbort = new AbortController();
  activePairingAbort = userAbort;
  const onExternalAbort = () => userAbort.abort();
  if (deps.signal) {
    if (deps.signal.aborted) userAbort.abort();
    else deps.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const throwIfCancelled = () => {
    if (userAbort.signal.aborted) throw new Error(PAIR_CANCEL_MESSAGE);
  };

  try {
    throwIfCancelled();
    const tailscaleUrl = readTailscaleUrl(input.qr);
    const candidates = uniqueCandidateUrls(input.qr, tailscaleUrl);
    if (candidates.length === 0 && !(input.qr.gistId && input.qr.gistEncKey)) {
      throw new Error('QR 페이로드에 연결 가능한 호스트 주소가 없습니다.');
    }
    const rawBody = JSON.stringify({
      pairSessionId: input.qr.pairSessionId,
      pairCode: input.qr.pairCode,
      totpCode: input.totpCode,
      deviceName: input.deviceName,
      platform: deps.platform ?? 'android',
      clientId: input.clientId ?? getOrCreateRemoteClientId(),
      enc: PAIR_RESPONSE_ENC,
    });

    const attemptUrl = async (baseUrl: string): Promise<RemotePairedCredentials | 'skip'> => {
      throwIfCancelled();
      const headers = await buildPairingHeaders(input.qr.pairSecret, rawBody, deps);
      throwIfCancelled();
      const attempt = new AbortController();
      const timer = setTimeout(() => attempt.abort(), pairingTimeoutMs(baseUrl));
      const onUser = () => attempt.abort();
      if (userAbort.signal.aborted) attempt.abort();
      else userAbort.signal.addEventListener('abort', onUser, { once: true });
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}${PAIR_EXCHANGE_PATH}`, {
          method: 'POST',
          headers,
          body: rawBody,
          redirect: 'error',
          credentials: 'omit',
          signal: attempt.signal,
        });
      } catch (error) {
        if (isUserAbort(error, userAbort.signal)) throw new Error(PAIR_CANCEL_MESSAGE);
        return 'skip';
      } finally {
        clearTimeout(timer);
        userAbort.signal.removeEventListener('abort', onUser);
      }

      if (!response.ok) {
        const code = await readPairingCode(response);
        if (code === 'TIMESTAMP_SKEW') throw new Error(PAIR_CLOCK_SKEW_MESSAGE);
        if (response.status === 401 || response.status === 423 || response.status === 429) {
          throw new Error(pairingErrorMessage(response.status, code));
        }
        return 'skip';
      }

      const issued = await openPairingResponse(
        (await response.json()) as Record<string, unknown>, input.qr.pairSecret, input.qr.pairSessionId,
      );
      const deviceId = typeof issued.deviceId === 'string' ? issued.deviceId : '';
      const deviceSecret = typeof issued.deviceSecret === 'string' ? issued.deviceSecret : '';
      const accessToken = typeof issued.accessToken === 'string' ? issued.accessToken : '';
      const refreshToken = typeof issued.refreshToken === 'string' ? issued.refreshToken : '';
      const trustTier = isTrustTier(issued.trustTier) ? issued.trustTier : undefined;
      if (!deviceId || !deviceSecret || !accessToken || !refreshToken) {
        throw new Error('페어링 응답에 기기 자격 증명이 누락되었습니다.');
      }
      const issuedHostId = typeof issued.hostId === 'string' ? issued.hostId : '';
      const finalHostId = issuedHostId || (input.qr.hostId ?? '');
      const issuedEndpoints = issued.endpoints as { readonly lanUrl?: unknown; readonly tailscaleUrl?: unknown; readonly namedTunnelUrl?: unknown; readonly quickTunnelUrl?: unknown } | null | undefined;
      const finalLanUrl = typeof issuedEndpoints?.lanUrl === 'string' ? issuedEndpoints.lanUrl : input.qr.lanUrl;
      const finalTailscaleUrl = typeof issuedEndpoints?.tailscaleUrl === 'string' ? issuedEndpoints.tailscaleUrl : tailscaleUrl;
      const finalNamedTunnelUrl = typeof issuedEndpoints?.namedTunnelUrl === 'string' ? issuedEndpoints.namedTunnelUrl : (input.qr.namedTunnelUrl ?? undefined);
      const finalQuickTunnelUrl = typeof issuedEndpoints?.quickTunnelUrl === 'string' ? issuedEndpoints.quickTunnelUrl : input.qr.quickTunnelUrl;
      const issuedGistId = typeof issued.gistId === 'string' ? issued.gistId : undefined;
      const finalGistId = issuedGistId !== undefined ? issuedGistId : input.qr.gistId;
      let finalGistEncKey: Uint8Array | undefined;
      if (typeof issued.gistEncKey === 'string') {
        try {
          const bytes = base64ToBytes(issued.gistEncKey);
          if (bytes.byteLength === 32) finalGistEncKey = bytes;
        } catch { /* skip */ }
      } else if (input.qr.gistEncKey !== undefined) {
        try { finalGistEncKey = base64ToBytes(input.qr.gistEncKey); } catch { /* skip */ }
      }
      return {
        hostId: finalHostId,
        deviceId,
        deviceSecret,
        accessToken,
        refreshToken,
        baseUrl,
        ...(trustTier !== undefined ? { trustTier } : {}),
        ...(finalLanUrl !== undefined ? { lanUrl: finalLanUrl } : {}),
        ...(finalTailscaleUrl !== null && finalTailscaleUrl !== undefined ? { tailscaleUrl: finalTailscaleUrl } : {}),
        ...(finalQuickTunnelUrl !== undefined ? { quickTunnelUrl: finalQuickTunnelUrl } : {}),
        ...(finalNamedTunnelUrl !== undefined ? { namedTunnelUrl: finalNamedTunnelUrl } : {}),
        ...(finalGistId !== undefined ? { gistId: finalGistId } : {}),
        ...(finalGistEncKey !== undefined ? { gistEncKey: finalGistEncKey } : {}),
      };
    };

    const tried = new Set<string>();
    const runCandidates = async (urls: readonly string[]): Promise<RemotePairedCredentials | null> => {
      for (const baseUrl of urls) {
        if (tried.has(baseUrl)) continue;
        tried.add(baseUrl);
        const outcome = await attemptUrl(baseUrl);
        if (outcome !== 'skip') return outcome;
      }
      return null;
    };

    const direct = await runCandidates(candidates);
    if (direct) return direct;
    throwIfCancelled();
    const gistUrls = await loadGistFallbackUrls(input.qr, fetchImpl, userAbort.signal, deps.nowMs);
    const fromGist = await runCandidates(gistUrls);
    if (fromGist) return fromGist;
    throw new Error(PAIR_NETWORK_MESSAGE);
  } finally {
    if (activePairingAbort === userAbort) activePairingAbort = null;
    deps.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function refreshPairedTokens(
  credentials: PairedEndpointCredentials & Pick<RemotePairedCredentials, 'deviceSecret'>,
  tokens: { accessToken: string; refreshToken: string },
  deps: RemoteSessionDeps,
): Promise<boolean> {
  try {
    const endpoint = await resolvePairedEndpoint(credentials, credentials.deviceSecret, deps);
    return refreshRemoteTokens({ ...credentials, baseUrl: endpoint.url }, tokens, deps);
  } catch {
    return false;
  }
}

export async function refreshRemoteTokens(
  credentials: Pick<RemotePairedCredentials, 'baseUrl' | 'deviceId' | 'deviceSecret'>,
  tokens: { accessToken: string; refreshToken: string },
  deps: RemoteSessionDeps,
): Promise<boolean> {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return false;
  const rawBody = JSON.stringify({ refreshToken: tokens.refreshToken });
  try {
    const hmacHeaders = await buildRemoteHmacHeaders({
      deviceId: credentials.deviceId,
      method: 'POST',
      pathWithQuery: AUTH_REFRESH_PATH,
      rawBody,
      signRequest: (method, pathWithQuery, timestampSec, nonce, bodySha256Hex) =>
        signRemoteRequestWebCrypto(credentials.deviceSecret, method, pathWithQuery, timestampSec, nonce, bodySha256Hex),
      ...(deps.nowMs ? { nowMs: deps.nowMs } : {}),
    });
    const response = await fetchImpl(`${credentials.baseUrl}${AUTH_REFRESH_PATH}`, {
      method: 'POST',
      headers: { ...hmacHeaders, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: rawBody,
      redirect: 'error',
      credentials: 'omit',
    });
    if (!response.ok) return false;
    const refreshed = (await response.json()) as { readonly accessToken?: unknown; readonly refreshToken?: unknown };
    if (typeof refreshed.accessToken !== 'string' || typeof refreshed.refreshToken !== 'string') return false;
    tokens.accessToken = refreshed.accessToken;
    tokens.refreshToken = refreshed.refreshToken;
    return true;
  } catch {
    return false;
  }
}

