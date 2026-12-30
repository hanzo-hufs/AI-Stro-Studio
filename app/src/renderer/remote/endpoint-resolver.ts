/**
 * AI-Stro Beta 2.0.0 3단 엔드포인트 자동 탐색기 & WebCrypto Secret Gist 복호화
 * 근거: docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md §3.1 · §3.3 · §4.1
 */
import {
  base64ToBytes,
  buildRemoteHmacHeaders,
  getWebCrypto,
  signRemoteRequestWebCrypto,
  toArrayBufferBytes,
  utf8ToBytes,
  type RemoteRequestSigner,
} from './crypto-web';

const textDecoder = new TextDecoder();
const MAX_META_STRING_LENGTH = 128;
const MAX_URL_LENGTH = 2048;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const GIST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const DEFAULT_GIST_FILENAME = 'aistro-endpoint.enc.json';
export const DEFAULT_LAN_TIMEOUT_MS = 1_200;
export const DEFAULT_NAMED_TUNNEL_TIMEOUT_MS = 3_000;
export const DEFAULT_QUICK_TUNNEL_TIMEOUT_MS = 3_000;
export const DEFAULT_GIST_FETCH_TIMEOUT_MS = 5_000;

export type RemoteEndpointMode = 'lan' | 'tailscale' | 'named-tunnel' | 'quick-tunnel';

export interface GistEndpointEnvelope {
  readonly v: 1;
  readonly alg: 'AES-256-GCM';
  readonly hostId: string;
  readonly updatedAt: string;
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

export interface DecryptedGistEndpointPayload {
  readonly quickTunnelUrl: string;
  readonly namedTunnelUrl: string | null;
  readonly lanUrl: string | null;
  readonly lanCertSha256?: string | null;
  readonly hostPublicKeyEd25519?: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface RemoteHealthPayload {
  readonly hostId?: string;
  readonly version?: string;
  readonly estop?: boolean;
  readonly lastSeq?: number;
}

export interface ResolvedEndpoint {
  readonly url: string;
  readonly mode: RemoteEndpointMode;
  readonly latencyMs: number;
  readonly health?: RemoteHealthPayload;
}

export interface DecryptEnvelopeOptions {
  readonly nowMs?: number;
  readonly expectedHostId?: string;
}

export interface RemoteEndpointConfig {
  readonly expectedHostId?: string | null;
  readonly expectedGistHostId?: string | null;
  readonly lanUrl?: string | null;
  readonly tailscaleUrl?: string | null;
  readonly namedTunnelUrl?: string | null;
  readonly quickTunnelUrl?: string | null;
  /** LAN이 불안정해 일시 쿨다운 중일 때 LAN 시도를 건너뛰고 Cloudflare 등 폴백 경로를 우선 사용한다. */
  readonly skipLan?: boolean;
  readonly gistId?: string | null;
  readonly gistRawUrl?: string | null;
  readonly gistReadToken?: string | null;
  readonly gistEncKey?: Uint8Array | null;
  readonly gistFilename?: string;
  readonly deviceId: string;
  readonly deviceSecret?: Uint8Array | string;
  readonly signRequest?: RemoteRequestSigner;
  readonly lanTimeoutMs?: number;
  readonly namedTimeoutMs?: number;
  readonly quickTimeoutMs?: number;
  readonly gistTimeoutMs?: number;
}

export interface ResolveEndpointDeps {
  readonly fetchImpl?: typeof fetch;
  readonly nowMs?: () => number;
  readonly randomNonce?: () => string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidMetaString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_META_STRING_LENGTH &&
    !CONTROL_CHARS.test(value)
  );
}

/** 루프백 또는 RFC1918 사설망 호스트 여부를 판별한다. */
export function isTailscaleCgnatIpv4(hostname: string): boolean {
  const match = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  return match !== null && Number(match[1]) >= 64 && Number(match[1]) <= 127
    && Number(match[2]) <= 255 && Number(match[3]) <= 255;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === 'localhost' || normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  if (!ipv4Match) return false;
  const octets = [Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3]), Number(ipv4Match[4])];
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = octets;
  if (a === 127 || a === 10 || isTailscaleCgnatIpv4(normalized)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  return false;
}

export interface AllowedRemoteUrlOptions {
  /** 루프백/사설망 호스트에 한해 http: 허용 여부 (기본 false). */
  readonly allowPrivateHttp?: boolean;
  /** 루프백/사설망 호스트만 허용 여부 (기본 false). */
  readonly privateOnly?: boolean;
}

/** 원격 엔드포인트 URL의 스킴·자격증명·호스트 안전성을 검증한다. */
export function isAllowedRemoteUrl(value: string, options?: AllowedRemoteUrlOptions): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH || CONTROL_CHARS.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username !== '' || parsed.password !== '') return false;
    const isPrivate = isPrivateOrLoopbackHost(parsed.hostname);
    if (options?.privateOnly && !isPrivate) return false;
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:') return Boolean(options?.allowPrivateHttp) && isPrivate;
    return false;
  } catch {
    return false;
  }
}

function isAllowedGistUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH || CONTROL_CHARS.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
      return false;
    }
    if (parsed.hostname === 'gist.githubusercontent.com') return true;
    if (parsed.hostname === 'api.github.com' && parsed.pathname.startsWith('/gists/')) return true;
    return false;
  } catch {
    return false;
  }
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function assertEnvelopeShape(raw: unknown): asserts raw is GistEndpointEnvelope {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Gist 엔드포인트 봉투가 객체 형식이 아닙니다.');
  }
  const record = raw as Record<string, unknown>;
  if (record.v !== 1) {
    throw new Error(`지원하지 않는 Gist 엔드포인트 스키마 버전입니다: ${String(record.v)}`);
  }
  if (record.alg !== 'AES-256-GCM') {
    throw new Error(`지원하지 않는 암호화 알고리즘입니다: ${String(record.alg)}`);
  }
  if (!isValidMetaString(record.hostId) || !isValidMetaString(record.updatedAt)) {
    throw new Error('Gist 엔드포인트 봉투의 hostId 또는 updatedAt이 유효하지 않습니다.');
  }
  if (!isNonEmptyString(record.iv) || !isNonEmptyString(record.tag) || !isNonEmptyString(record.ciphertext)) {
    throw new Error('Gist 엔드포인트 봉투에 iv/tag/ciphertext가 누락되었습니다.');
  }
}

function parseDecryptedPayload(raw: unknown, nowMs: number): DecryptedGistEndpointPayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('복호화된 Gist 페이로드가 객체가 아닙니다.');
  }
  const record = raw as Record<string, unknown>;
  if (!isNonEmptyString(record.quickTunnelUrl) || !isAllowedRemoteUrl(record.quickTunnelUrl, { allowPrivateHttp: false })) {
    throw new Error('복호화된 Gist 페이로드의 quickTunnelUrl이 유효한 HTTPS URL이 아닙니다.');
  }
  const namedTunnelUrl = record.namedTunnelUrl ?? null;
  if (namedTunnelUrl !== null && (!isNonEmptyString(namedTunnelUrl) || !isAllowedRemoteUrl(namedTunnelUrl, { allowPrivateHttp: false }))) {
    throw new Error('복호화된 Gist 페이로드의 namedTunnelUrl이 유효하지 않습니다.');
  }
  const lanUrl = record.lanUrl ?? null;
  if (lanUrl !== null && (!isNonEmptyString(lanUrl) || !isAllowedRemoteUrl(lanUrl, { allowPrivateHttp: true }))) {
    throw new Error('복호화된 Gist 페이로드의 lanUrl이 유효하지 않습니다.');
  }
  if (!isNonEmptyString(record.issuedAt) || !isNonEmptyString(record.expiresAt)) {
    throw new Error('복호화된 Gist 페이로드에 issuedAt 또는 expiresAt이 누락되었습니다.');
  }
  const issuedMs = Date.parse(record.issuedAt);
  const expiresMs = Date.parse(record.expiresAt);
  if (Number.isNaN(issuedMs) || Number.isNaN(expiresMs)) {
    throw new Error('복호화된 Gist 페이로드의 날짜 형식이 올바르지 않습니다.');
  }
  if (expiresMs <= nowMs) {
    throw new Error('Gist 엔드포인트 페이로드가 만료되었습니다.');
  }
  return {
    quickTunnelUrl: normalizeBaseUrl(record.quickTunnelUrl),
    namedTunnelUrl: namedTunnelUrl === null ? null : normalizeBaseUrl(namedTunnelUrl),
    lanUrl: lanUrl === null ? null : normalizeBaseUrl(lanUrl),
    lanCertSha256: typeof record.lanCertSha256 === 'string' ? record.lanCertSha256 : null,
    hostPublicKeyEd25519: typeof record.hostPublicKeyEd25519 === 'string' ? record.hostPublicKeyEd25519 : undefined,
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
  };
}

/**
 * WebCrypto AES-256-GCM(12B IV · 16B Tag · 서버 동일 AAD)으로 Secret Gist 엔드포인트 봉투를 복호화하고
 * 스키마·버전·hostId·만료 시각을 검증한다. 태그나 메타데이터가 변조되면 예외를 던진다.
 */
export async function decryptGistEndpointEnvelope(
  envelope: unknown,
  keyBytes: Uint8Array,
  options?: DecryptEnvelopeOptions,
): Promise<DecryptedGistEndpointPayload> {
  assertEnvelopeShape(envelope);
  if (isNonEmptyString(options?.expectedHostId) && envelope.hostId !== options.expectedHostId.trim()) {
    throw new Error('Gist 엔드포인트 봉투의 hostId가 기대 호스트와 일치하지 않습니다.');
  }
  if (!(keyBytes instanceof Uint8Array) || keyBytes.byteLength !== 32) {
    throw new Error('AES-256-GCM 복호화 키는 정확히 32바이트여야 합니다.');
  }
  const iv = base64ToBytes(envelope.iv);
  const tag = base64ToBytes(envelope.tag);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  if (iv.byteLength !== 12) {
    throw new Error(`AES-256-GCM IV는 12바이트여야 합니다(실제 ${iv.byteLength}바이트).`);
  }
  if (tag.byteLength !== 16) {
    throw new Error(`AES-256-GCM 인증 태그는 16바이트여야 합니다(실제 ${tag.byteLength}바이트).`);
  }

  // WebCrypto AES-GCM은 ciphertext 뒤에 16바이트 인증 태그가 이어진 버퍼를 입력으로 받는다.
  const combined = new Uint8Array(new ArrayBuffer(ciphertext.byteLength + tag.byteLength));
  combined.set(ciphertext, 0);
  combined.set(tag, ciphertext.byteLength);

  const aad = utf8ToBytes(`aistro-gist-v1\nAES-256-GCM\n${envelope.hostId}\n${envelope.updatedAt}`);

  const cryptoObj = getWebCrypto();
  const key = await cryptoObj.subtle.importKey(
    'raw',
    toArrayBufferBytes(keyBytes),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );

  let plainBuffer: ArrayBuffer;
  try {
    plainBuffer = await cryptoObj.subtle.decrypt(
      { name: 'AES-GCM', iv, tagLength: 128, additionalData: aad },
      key,
      combined,
    );
  } catch {
    throw new Error('Gist 엔드포인트 복호화에 실패했습니다(인증 태그 변조 또는 키 불일치).');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(plainBuffer));
  } catch {
    throw new Error('복호화된 Gist 페이로드가 유효한 JSON이 아닙니다.');
  }
  return parseDecryptedPayload(parsed, options?.nowMs ?? Date.now());
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`요청 타임아웃 (${timeoutMs}ms)`)), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      redirect: 'error',
      credentials: 'omit',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function resolveSigner(config: RemoteEndpointConfig): RemoteRequestSigner {
  if (config.signRequest) return config.signRequest;
  if (config.deviceSecret !== undefined) {
    const secret = config.deviceSecret;
    return (method, pathWithQuery, timestampSec, nonce, bodySha256Hex) =>
      signRemoteRequestWebCrypto(secret, method, pathWithQuery, timestampSec, nonce, bodySha256Hex);
  }
  throw new Error('1겹 HMAC 서명을 위해 signRequest 또는 deviceSecret이 필요합니다.');
}

async function probeHealth(
  baseUrl: string,
  mode: RemoteEndpointMode,
  timeoutMs: number,
  config: RemoteEndpointConfig,
  signer: RemoteRequestSigner,
  fetchImpl: typeof fetch,
  nowMs: () => number,
  randomNonce?: () => string,
): Promise<ResolvedEndpoint> {
  const allowPrivateHttp = mode === 'lan' || mode === 'tailscale';
  if (!isAllowedRemoteUrl(baseUrl, { allowPrivateHttp })) {
    throw new Error(`${mode} 엔드포인트 URL이 안전 정책(비사설망 HTTPS 필수)을 위반했습니다.`);
  }
  const normalizedUrl = normalizeBaseUrl(baseUrl);
  if (mode === 'tailscale' && !isTailscaleCgnatIpv4(new URL(normalizedUrl).hostname)) {
    throw new Error('Tailscale 주소 범위를 벗어났습니다.');
  }
  const healthPath = '/api/v1/health';
  const hmacHeaders = await buildRemoteHmacHeaders({
    deviceId: config.deviceId,
    method: 'GET',
    pathWithQuery: healthPath,
    rawBody: '',
    signRequest: signer,
    nowMs,
    randomNonce,
  });

  const startedAt = nowMs();
  const response = await fetchWithTimeout(
    fetchImpl,
    `${normalizedUrl}${healthPath}`,
    {
      method: 'GET',
      headers: {
        ...hmacHeaders,
        Accept: 'application/json',
      },
    },
    timeoutMs,
  );
  if (!response.ok) {
    throw new Error(`${mode} 헬스 체크 실패: HTTP ${response.status}`);
  }
  let health: RemoteHealthPayload | undefined;
  try {
    const json = (await response.json()) as unknown;
    if (typeof json === 'object' && json !== null) {
      health = json as RemoteHealthPayload;
    }
  } catch {
    health = undefined;
  }
  const expectedHostIds = [config.expectedHostId, config.expectedGistHostId]
    .filter(isNonEmptyString);
  if (expectedHostIds.length > 0) {
    if (typeof health?.hostId !== 'string' || !expectedHostIds.includes(health.hostId)) {
      const expected = expectedHostIds.join(' / ');
      throw new Error(`${mode} 헬스 체크 hostId가 기대 호스트(${expected})와 일치하지 않습니다.`);
    }
  }
  const latencyMs = Math.max(0, Math.round(nowMs() - startedAt));
  return { url: normalizedUrl, mode, latencyMs, health };
}

async function fetchGistEnvelope(
  config: RemoteEndpointConfig,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const timeoutMs = config.gistTimeoutMs ?? DEFAULT_GIST_FETCH_TIMEOUT_MS;
  const filename = config.gistFilename ?? DEFAULT_GIST_FILENAME;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };

  if (isNonEmptyString(config.gistRawUrl)) {
    const rawUrl = config.gistRawUrl.trim();
    if (!isAllowedGistUrl(rawUrl)) {
      throw new Error('허용되지 않은 Secret Gist 호스트입니다(gist.githubusercontent.com 또는 api.github.com/gists/만 허용).');
    }
    if (isNonEmptyString(config.gistReadToken)) {
      headers.Authorization = `Bearer ${config.gistReadToken.trim()}`;
    }
    const response = await fetchWithTimeout(fetchImpl, rawUrl, { method: 'GET', headers }, timeoutMs);
    if (!response.ok) {
      throw new Error(`Secret Gist raw 조회 실패: HTTP ${response.status}`);
    }
    return response.json();
  }

  if (!isNonEmptyString(config.gistId)) {
    throw new Error('Secret Gist 조회를 위한 gistId 또는 gistRawUrl이 없습니다.');
  }
  const trimmedGistId = config.gistId.trim();
  if (!GIST_ID_PATTERN.test(trimmedGistId)) {
    throw new Error('유효하지 않은 Secret Gist ID 형식입니다.');
  }
  if (isNonEmptyString(config.gistReadToken)) {
    headers.Authorization = `Bearer ${config.gistReadToken.trim()}`;
  }

  const apiUrl = `https://api.github.com/gists/${encodeURIComponent(trimmedGistId)}`;
  const response = await fetchWithTimeout(fetchImpl, apiUrl, { method: 'GET', headers }, timeoutMs);
  if (!response.ok) {
    throw new Error(`GitHub Secret Gist API 조회 실패: HTTP ${response.status}`);
  }
  const gistBody = (await response.json()) as {
    readonly files?: Readonly<Record<string, { readonly content?: string }>>;
  };
  const fileEntry = gistBody?.files?.[filename];
  if (!fileEntry || !isNonEmptyString(fileEntry.content)) {
    throw new Error(`Secret Gist에서 ${filename} 파일을 찾을 수 없습니다.`);
  }
  return JSON.parse(fileEntry.content);
}

/**
 * LAN 직결 후보만 가볍게 1회 헬스 체크한다(Cloudflare 연결 중 LAN 복구 감지·승격용).
 * LAN 주소가 없거나 응답 실패·호스트 불일치 시 null을 반환한다.
 */
export async function probeLanEndpoint(
  config: Pick<RemoteEndpointConfig, 'lanUrl' | 'expectedHostId' | 'expectedGistHostId' | 'deviceId' | 'deviceSecret' | 'signRequest' | 'lanTimeoutMs'>,
  deps?: ResolveEndpointDeps,
): Promise<ResolvedEndpoint | null> {
  if (!isNonEmptyString(config.lanUrl)) return null;
  const fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const nowMs = deps?.nowMs ?? (() => Date.now());
  try {
    const signer = resolveSigner(config);
    return await probeHealth(
      config.lanUrl,
      'lan',
      config.lanTimeoutMs ?? DEFAULT_LAN_TIMEOUT_MS,
      config,
      signer,
      fetchImpl,
      nowMs,
      deps?.randomNonce,
    );
  } catch {
    return null;
  }
}

/**
 * 4단 엔드포인트 자동 탐색기 (LAN 최우선 → 불가/불안정 시 Cloudflare 자동 폴백):
 * 1. LAN 직결 (`1,200ms` 타임아웃 · `skipLan`이면 건너뜀)
 * 2. Tailscale (설정 시) / Cloudflare Named Tunnel (`3,000ms` 타임아웃)
 * 3. GitHub Secret Gist 복호화 → 최신 LAN(미시도·`!skipLan` 시 최우선) → 최신 Named → Quick Tunnel
 * 4. 저장된 Cloudflare Quick Tunnel (`quickTunnelUrl` 직접 폴백)
 */
export async function resolveRemoteEndpoint(
  config: RemoteEndpointConfig,
  deps?: ResolveEndpointDeps,
): Promise<ResolvedEndpoint> {
  const fetchImpl = deps?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch 구현체를 사용할 수 없습니다.');
  }
  const nowMs = deps?.nowMs ?? (() => Date.now());
  const signer = resolveSigner(config);
  const failures: string[] = [];
  const skipLan = config.skipLan === true;
  const triedUrls = new Set<string>();

  // 1순위: LAN 직결 (가능한 환경에서는 최우선 사용)
  if (!skipLan && isNonEmptyString(config.lanUrl)) {
    const normalizedLan = normalizeBaseUrl(config.lanUrl);
    triedUrls.add(normalizedLan);
    try {
      return await probeHealth(
        normalizedLan,
        'lan',
        config.lanTimeoutMs ?? DEFAULT_LAN_TIMEOUT_MS,
        config,
        signer,
        fetchImpl,
        nowMs,
        deps?.randomNonce,
      );
    } catch (error) {
      failures.push(`LAN(${error instanceof Error ? error.message : String(error)})`);
    }
  }

  // 2순위: Tailscale (설정된 경우) 및 Cloudflare Named Tunnel
  if (isNonEmptyString(config.tailscaleUrl)) {
    const normalizedTs = normalizeBaseUrl(config.tailscaleUrl);
    triedUrls.add(normalizedTs);
    try {
      return await probeHealth(normalizedTs, 'tailscale',
        config.lanTimeoutMs ?? DEFAULT_LAN_TIMEOUT_MS, config, signer, fetchImpl, nowMs, deps?.randomNonce);
    } catch (error) {
      failures.push('Tailscale(' + (error instanceof Error ? error.message : String(error)) + ')');
    }
  }

  if (isNonEmptyString(config.namedTunnelUrl)) {
    const normalizedNamed = normalizeBaseUrl(config.namedTunnelUrl);
    triedUrls.add(normalizedNamed);
    try {
      return await probeHealth(
        normalizedNamed,
        'named-tunnel',
        config.namedTimeoutMs ?? DEFAULT_NAMED_TUNNEL_TIMEOUT_MS,
        config,
        signer,
        fetchImpl,
        nowMs,
        deps?.randomNonce,
      );
    } catch (error) {
      failures.push(`NamedTunnel(${error instanceof Error ? error.message : String(error)})`);
    }
  }

  // 3순위: GitHub Secret Gist 복호화 → 최신 LAN(변경 시 우선) → 최신 Named → Cloudflare Quick Tunnel
  if (config.gistEncKey && (isNonEmptyString(config.gistId) || isNonEmptyString(config.gistRawUrl))) {
    try {
      const rawEnvelope = await fetchGistEnvelope(config, fetchImpl);
      const gistExpectedHostId = config.expectedGistHostId ?? config.expectedHostId;
      const decrypted = await decryptGistEndpointEnvelope(rawEnvelope, config.gistEncKey, {
        nowMs: nowMs(),
        ...(isNonEmptyString(gistExpectedHostId) ? { expectedHostId: gistExpectedHostId } : {}),
      });
      if (!skipLan && isNonEmptyString(decrypted.lanUrl) && !triedUrls.has(decrypted.lanUrl)) {
        triedUrls.add(decrypted.lanUrl);
        try {
          return await probeHealth(
            decrypted.lanUrl,
            'lan',
            config.lanTimeoutMs ?? DEFAULT_LAN_TIMEOUT_MS,
            config,
            signer,
            fetchImpl,
            nowMs,
            deps?.randomNonce,
          );
        } catch (error) {
          failures.push(`GistLAN(${error instanceof Error ? error.message : String(error)})`);
        }
      }
      if (isNonEmptyString(decrypted.namedTunnelUrl) && !triedUrls.has(decrypted.namedTunnelUrl)) {
        triedUrls.add(decrypted.namedTunnelUrl);
        try {
          return await probeHealth(
            decrypted.namedTunnelUrl,
            'named-tunnel',
            config.namedTimeoutMs ?? DEFAULT_NAMED_TUNNEL_TIMEOUT_MS,
            config,
            signer,
            fetchImpl,
            nowMs,
            deps?.randomNonce,
          );
        } catch (error) {
          failures.push(`GistNamedTunnel(${error instanceof Error ? error.message : String(error)})`);
        }
      }
      triedUrls.add(decrypted.quickTunnelUrl);
      return await probeHealth(
        decrypted.quickTunnelUrl,
        'quick-tunnel',
        config.quickTimeoutMs ?? DEFAULT_QUICK_TUNNEL_TIMEOUT_MS,
        config,
        signer,
        fetchImpl,
        nowMs,
        deps?.randomNonce,
      );
    } catch (error) {
      failures.push(`QuickTunnel(${error instanceof Error ? error.message : String(error)})`);
    }
  }

  // 4순위: 저장된 Cloudflare Quick Tunnel 직접 폴백 (Gist 미설정·일시 장애 시에도 Cloudflare 즉시 연결)
  if (isNonEmptyString(config.quickTunnelUrl)) {
    const normalizedQuick = normalizeBaseUrl(config.quickTunnelUrl);
    if (!triedUrls.has(normalizedQuick)) {
      triedUrls.add(normalizedQuick);
      try {
        return await probeHealth(
          normalizedQuick,
          'quick-tunnel',
          config.quickTimeoutMs ?? DEFAULT_QUICK_TUNNEL_TIMEOUT_MS,
          config,
          signer,
          fetchImpl,
          nowMs,
          deps?.randomNonce,
        );
      } catch (error) {
        failures.push(`SavedQuickTunnel(${error instanceof Error ? error.message : String(error)})`);
      }
    }
  }

  const detail = failures.length > 0 ? failures.join(' / ') : '설정된 원격 엔드포인트가 없습니다.';
  throw new Error(`원격 호스트 엔드포인트 탐색에 실패했습니다: ${detail}`);
}
