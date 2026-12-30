import {
  createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual,
} from 'node:crypto';

/**
 * TASK-485 REQ-1: 원격 호스트 3겹 보안의 순수 암호화·잠금 코어.
 * 외부 npm 의존성 0개 — Node 표준 모듈 `node:crypto`만 사용한다.
 */

export type SecretKeyInput = string | Uint8Array;

function toKeyBuffer(secret: SecretKeyInput): Buffer {
  if (typeof secret === 'string') {
    if (secret.length === 0) throw new TypeError('서명 시크릿이 비어 있습니다.');
    return Buffer.from(secret, 'utf8');
  }
  if (!(secret instanceof Uint8Array) || secret.byteLength === 0) throw new TypeError('서명 시크릿이 비어 있습니다.');
  return Buffer.from(secret);
}

function bodyBytes(rawBody: string | Uint8Array | undefined): Buffer {
  if (rawBody === undefined) return Buffer.alloc(0);
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8');
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody);
  throw new TypeError('요청 본문은 문자열 또는 Uint8Array여야 합니다.');
}

/** 요청 본문 원문의 SHA-256 hex. 본문이 없으면 빈 바이트열의 해시이다. */
export function sha256Hex(rawBody: string | Uint8Array | undefined = ''): string {
  return createHash('sha256').update(bodyBytes(rawBody)).digest('hex');
}

export interface RemoteRequestSignatureInput {
  readonly method: string;
  readonly pathWithQuery: string;
  readonly timestampSec: number;
  readonly nonce: string;
  readonly rawBody?: string | Uint8Array;
}

/** 1겹 서명 대상 원문: `${METHOD}\n${PATH_WITH_QUERY}\n${TIMESTAMP}\n${NONCE}\n${SHA256_HEX(RAW_BODY)}`. */
export function buildRemoteRequestSignatureBase(input: RemoteRequestSignatureInput): string {
  if (typeof input.method !== 'string' || input.method.length === 0) throw new TypeError('HTTP 메서드가 비어 있습니다.');
  if (typeof input.pathWithQuery !== 'string' || !input.pathWithQuery.startsWith('/')) {
    throw new TypeError('요청 경로는 "/"로 시작해야 합니다.');
  }
  if (!Number.isSafeInteger(input.timestampSec) || input.timestampSec < 0) {
    throw new TypeError('타임스탬프는 0 이상의 정수(초)여야 합니다.');
  }
  if (typeof input.nonce !== 'string' || input.nonce.length === 0) throw new TypeError('Nonce가 비어 있습니다.');
  return `${input.method.toUpperCase()}\n${input.pathWithQuery}\n${input.timestampSec}\n${input.nonce}\n${sha256Hex(input.rawBody)}`;
}

/** 1겹 HMAC-SHA256 요청 서명(hex). */
export function signRemoteRequest(secret: SecretKeyInput, input: RemoteRequestSignatureInput): string {
  const key = toKeyBuffer(secret);
  return createHmac('sha256', key).update(buildRemoteRequestSignatureBase(input), 'utf8').digest('hex');
}

export const REMOTE_REQUEST_HEADERS = Object.freeze({
  deviceId: 'X-AIStro-Device-Id',
  timestamp: 'X-AIStro-Timestamp',
  nonce: 'X-AIStro-Nonce',
  signature: 'X-AIStro-Signature',
} as const);

/** 타임스탬프 허용 오차(초). */
export const REMOTE_TIMESTAMP_TOLERANCE_SEC = 30;
/** Nonce 재전송 차단 TTL(ms). */
export const NONCE_REPLAY_TTL_MS = 60_000;
/** Nonce 캐시 기본 최대 엔트리 수. */
export const NONCE_REPLAY_MAX_ENTRIES = 10_000;

const MAX_HEADER_VALUE_LENGTH = 128;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const LOWER_HEX_64 = /^[0-9a-f]{64}$/;

export interface NonceReplayGuardOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
}

/**
 * 60초 TTL Nonce 캐시. 만료 항목을 먼저 지우고, 그래도 가득 차면 가장 많이 쓴 기기의
 * 가장 오래된 Nonce를 축출한다. 한 기기의 폭주는 그 기기의 기록만 밀어내므로
 * 다른 기기의 요청과 재전송 차단은 유지된다.
 */
export class NonceReplayGuard {
  readonly ttlMs: number;
  readonly maxEntries: number;
  /** 기기 ID → (Nonce → 만료 시각). */
  private readonly seen = new Map<string, Map<string, number>>();

  constructor(options: NonceReplayGuardOptions = {}) {
    const ttlMs = options.ttlMs ?? NONCE_REPLAY_TTL_MS;
    const maxEntries = options.maxEntries ?? NONCE_REPLAY_MAX_ENTRIES;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new RangeError('Nonce TTL은 양수여야 합니다.');
    if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new RangeError('Nonce 최대 엔트리 수는 1 이상의 정수여야 합니다.');
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get size(): number {
    let total = 0;
    for (const nonces of this.seen.values()) total += nonces.size;
    return total;
  }

  /** TTL 내 이미 기록된 Nonce인지 검사한다(기록하지 않음). */
  isReplay(nonce: string, nowMs: number = Date.now(), deviceId = ''): boolean {
    this.prune(nowMs);
    return this.seen.get(deviceId)?.has(nonce) ?? false;
  }

  /** 처음 본 Nonce면 기록하고 true, 재전송이면 false를 돌려준다. */
  record(nonce: string, nowMs: number = Date.now(), deviceId = ''): boolean {
    this.prune(nowMs);
    if (this.seen.get(deviceId)?.has(nonce)) return false;
    if (this.size >= this.maxEntries) this.evictFromLargest();
    const nonces = this.seen.get(deviceId) ?? new Map<string, number>();
    nonces.set(nonce, nowMs + this.ttlMs);
    this.seen.set(deviceId, nonces);
    return true;
  }

  checkAndRecord(nonce: string, nowMs: number = Date.now(), deviceId = ''): boolean {
    return this.record(nonce, nowMs, deviceId);
  }

  clear(): void {
    this.seen.clear();
  }

  private evictFromLargest(): void {
    let largest: Map<string, number> | undefined;
    for (const nonces of this.seen.values()) {
      if (!largest || nonces.size > largest.size) largest = nonces;
    }
    const oldest = largest?.keys().next();
    if (oldest && !oldest.done) largest?.delete(oldest.value);
  }

  private prune(nowMs: number): void {
    for (const [deviceId, nonces] of this.seen) {
      for (const [nonce, expiresAtMs] of nonces) {
        if (expiresAtMs > nowMs) break;
        nonces.delete(nonce);
      }
      if (nonces.size === 0) this.seen.delete(deviceId);
    }
  }
}

export type RemoteVerificationFailureReason =
  | 'missing-header'
  | 'invalid-header'
  | 'unknown-device'
  | 'timestamp-out-of-window'
  | 'nonce-replayed'
  | 'signature-mismatch';

export type RemoteVerificationResult =
  | {
    readonly ok: true;
    readonly deviceId: string;
    readonly timestampSec: number;
    readonly nonce: string;
  }
  | {
    readonly ok: false;
    readonly reason: RemoteVerificationFailureReason;
  };

export type HeaderValue = string | readonly string[] | undefined;

export interface VerifyRemoteRequestInput {
  readonly headers: Readonly<Record<string, HeaderValue>>;
  readonly method: string;
  readonly pathWithQuery: string;
  readonly rawBody?: string | Uint8Array;
  /** 초 단위 현재 시각. 생략 시 `Math.floor(Date.now() / 1000)`. */
  readonly nowSec?: number;
  /** 등록 기기 ID로 1겹 시크릿을 조회한다. 미등록이면 null/undefined. */
  readonly resolveDeviceSecret: (deviceId: string) => SecretKeyInput | null | undefined;
  /** 생략 시 Nonce 재전송 차단을 수행하지 않는다(64비트 난수 Nonce). */
  readonly replayGuard?: NonceReplayGuard;
  readonly pairingSessionId?: string;
}

function readHeader(headers: Readonly<Record<string, HeaderValue>>, name: string): string | null {
  if (typeof headers !== 'object' || headers === null) return null;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'string') return value[0];
    return '';
  }
  return null;
}

function isValidHeaderToken(value: string): boolean {
  return value.length > 0 && value.length <= MAX_HEADER_VALUE_LENGTH && !CONTROL_CHARS.test(value);
}

function fail(reason: RemoteVerificationFailureReason): { ok: false; reason: RemoteVerificationFailureReason } {
  return { ok: false, reason };
}

/**
 * 1겹 요청 검증. ① 필수 헤더 존재 ② 타임스탬프 오차 ≤ 30초 ③ Nonce 재전송 차단 ④ `timingSafeEqual` 서명 일치.
 * 서명이 일치한 경우에만 Nonce를 기록하므로 위조 요청이 Nonce 캐시를 오염시킬 수 없다.
 */
export function readRemoteAuthHeaders(
  headers: Readonly<Record<string, HeaderValue>>,
  nowSec = Math.floor(Date.now() / 1000),
  pairingSessionId?: string,
  pairing = pairingSessionId !== undefined,
) {
  const deviceId = pairing ? (pairingSessionId ?? '-') : readHeader(headers, REMOTE_REQUEST_HEADERS.deviceId);
  const timestampRaw = readHeader(headers, REMOTE_REQUEST_HEADERS.timestamp);
  const nonce = readHeader(headers, REMOTE_REQUEST_HEADERS.nonce);
  const signature = readHeader(headers, REMOTE_REQUEST_HEADERS.signature);
  if (deviceId === null || timestampRaw === null || nonce === null || signature === null) return fail('missing-header');
  if (!isValidHeaderToken(deviceId) || !isValidHeaderToken(nonce)) return fail('invalid-header');
  if (!/^\d{1,12}$/.test(timestampRaw)) return fail('invalid-header');
  const timestampSec = Number(timestampRaw);
  if (!Number.isSafeInteger(timestampSec)) return fail('invalid-header');

  if (!Number.isFinite(nowSec)) return fail('timestamp-out-of-window');
  if (Math.abs(nowSec - timestampSec) > REMOTE_TIMESTAMP_TOLERANCE_SEC) return fail('timestamp-out-of-window');

  const normalizedSignature = signature.trim().toLowerCase();
  if (!isValidHeaderToken(signature) || !LOWER_HEX_64.test(normalizedSignature)) return fail('signature-mismatch');

  return { ok: true as const, deviceId, timestampSec, nonce, normalizedSignature, nowSec };
}

const UNKNOWN_DEVICE_KEY = Buffer.alloc(32);

export function verifyRemoteRequest(input: VerifyRemoteRequestInput): RemoteVerificationResult {
  const auth = readRemoteAuthHeaders(input.headers, input.nowSec, input.pairingSessionId);
  if (!auth.ok) return auth;
  const { deviceId, timestampSec, nonce, normalizedSignature, nowSec } = auth;
  const secret = input.resolveDeviceSecret(deviceId);
  const known = secret !== null && secret !== undefined
    && (typeof secret === 'string' ? secret.length > 0 : secret.byteLength > 0);

  const nowMs = nowSec * 1000;

  const expectedHex = signRemoteRequest(known ? secret : UNKNOWN_DEVICE_KEY, {
    method: input.method,
    pathWithQuery: input.pathWithQuery,
    timestampSec,
    nonce,
    ...(input.rawBody === undefined ? {} : { rawBody: input.rawBody }),
  });
  const expected = Buffer.from(expectedHex, 'utf8');
  const provided = Buffer.from(normalizedSignature, 'utf8');
  const matches = timingSafeEqual(expected, provided);
  if (!known) return fail('unknown-device');
  if (input.replayGuard?.isReplay(nonce, nowMs, deviceId)) return fail('nonce-replayed');
  if (!matches) return fail('signature-mismatch');
  if (input.replayGuard && !input.replayGuard.record(nonce, nowMs, deviceId)) return fail('nonce-replayed');
  return { ok: true, deviceId, timestampSec, nonce };
}

// ---------------------------------------------------------------------------
// LAN 평문 구간 보호: 호스트→클라이언트 제어 프레임 서명 · 페어링 응답 암호화 (TASK-743)
// ---------------------------------------------------------------------------

/** HTTP 요청 서명과 겹치지 않는 서명 영역. `remote-bridge.ts`의 검증 값과 같아야 한다. */
const HOST_FRAME_METHOD = 'HOST-FRAME';
const HOST_FRAME_PATH = '/ws/v1/events';

/** 제어 프레임에 `ts`(초)와 `sig`를 붙인다. 서명 대상은 `sig`를 뺀 프레임 JSON 원문 전체다. */
export function signHostControlFrame<T extends { readonly type: string; readonly requestId: string }>(
  secret: SecretKeyInput,
  frame: T,
  nowMs: number = Date.now(),
): T & { readonly ts: number; readonly sig: string } {
  const ts = Math.floor(nowMs / 1000);
  const signed = { ...frame, ts };
  const sig = signRemoteRequest(secret, {
    method: HOST_FRAME_METHOD, pathWithQuery: HOST_FRAME_PATH, timestampSec: ts,
    nonce: frame.requestId, rawBody: JSON.stringify(signed),
  });
  return { ...signed, sig };
}

export const PAIR_RESPONSE_ENC = 'aes-256-gcm' as const;
const PAIR_RESPONSE_INFO = 'aistro-pair-response-v1';

export interface EncryptedPairingResponse {
  readonly enc: typeof PAIR_RESPONSE_ENC;
  readonly iv: string;
  /** 암호문 뒤에 16바이트 GCM 태그를 붙인 값(WebCrypto 형식). */
  readonly ciphertext: string;
}

/** 페어링 응답 전체를 `pairSecret`에서 HKDF-SHA256으로 파생한 키로 암호화한다. 세션 ID는 salt와 AAD로 묶는다. */
export function encryptPairingResponse(
  pairSecret: SecretKeyInput,
  pairSessionId: string,
  payload: unknown,
): EncryptedPairingResponse {
  const key = Buffer.from(hkdfSync('sha256', toKeyBuffer(pairSecret), pairSessionId, PAIR_RESPONSE_INFO, 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv(PAIR_RESPONSE_ENC, key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(`${PAIR_RESPONSE_INFO}\n${pairSessionId}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { enc: PAIR_RESPONSE_ENC, iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64') };
}

// ---------------------------------------------------------------------------
// GitHub Secret Gist AES-256-GCM 주소록 암복호화 (프로토콜 설계서 §3.3)
// ---------------------------------------------------------------------------

export const GIST_ENDPOINT_VERSION = 1 as const;
export const GIST_ENDPOINT_ALGORITHM = 'AES-256-GCM' as const;
/** `node:crypto`가 받는 소문자 알고리즘 식별자. 봉투에는 `GIST_ENDPOINT_ALGORITHM`을 기록한다. */
const NODE_AES_256_GCM = 'aes-256-gcm' as const;
const GIST_KEY_BYTES = 32;
const GIST_IV_BYTES = 12;
const GIST_TAG_BYTES = 16;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** 복호화된 `ciphertext` 내부 평문 JSON 스키마. */
export interface GistEndpointPlaintext {
  readonly quickTunnelUrl: string;
  readonly namedTunnelUrl: string | null;
  readonly lanUrl: string | null;
  readonly lanCertSha256: string | null;
  readonly hostPublicKeyEd25519: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

/** Secret Gist `aistro-endpoint.enc.json` 암호문 봉투 스키마. */
export interface GistEndpointEnvelope {
  readonly v: typeof GIST_ENDPOINT_VERSION;
  readonly alg: typeof GIST_ENDPOINT_ALGORITHM;
  readonly hostId: string;
  readonly updatedAt: string;
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

export interface EncryptGistPayloadInput {
  readonly hostId: string;
  readonly updatedAt: string;
  readonly payload: GistEndpointPlaintext;
}

function assertAesKey(key: Uint8Array): Buffer {
  if (!(key instanceof Uint8Array) || key.byteLength !== GIST_KEY_BYTES) {
    throw new TypeError('AES-256-GCM 대칭키는 32바이트 Buffer여야 합니다.');
  }
  return Buffer.from(key);
}

function assertMetaString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_HEADER_VALUE_LENGTH || CONTROL_CHARS.test(value)) {
    throw new TypeError(`${label} 값이 올바르지 않습니다.`);
  }
  return value;
}

function buildGistAad(hostId: string, updatedAt: string): Buffer {
  return Buffer.from(`aistro-gist-v${GIST_ENDPOINT_VERSION}\n${GIST_ENDPOINT_ALGORITHM}\n${hostId}\n${updatedAt}`, 'utf8');
}

function decodeBase64Field(value: unknown, field: string): Buffer {
  if (typeof value !== 'string' || value.length === 0 || !BASE64_PATTERN.test(value)) {
    throw new Error(`Gist 주소록 ${field} 필드가 유효한 base64가 아닙니다.`);
  }
  return Buffer.from(value, 'base64');
}

/** 공개키·호스트 재료의 SHA-256 첫 16 hex를 `hostId`로 만든다. */
export function deriveGistHostId(material: string | Uint8Array): string {
  if (typeof material === 'string' && material.length === 0) throw new TypeError('hostId 재료가 비어 있습니다.');
  if (material instanceof Uint8Array && material.byteLength === 0) throw new TypeError('hostId 재료가 비어 있습니다.');
  return createHash('sha256').update(typeof material === 'string' ? Buffer.from(material, 'utf8') : Buffer.from(material)).digest('hex').slice(0, 16);
}

/**
 * 평문 주소록을 AES-256-GCM으로 암호화한다. 매 호출마다 12바이트 랜덤 IV를 새로 생성한다.
 * 봉투 메타데이터(`hostId`·`updatedAt`)는 AAD로 묶어 변조 시 복호화가 실패한다.
 */
export function encryptGistEndpointPayload(key: Uint8Array, input: EncryptGistPayloadInput): GistEndpointEnvelope {
  const keyBuffer = assertAesKey(key);
  const hostId = assertMetaString(input.hostId, 'hostId');
  const updatedAt = assertMetaString(input.updatedAt, 'updatedAt');
  if (typeof input.payload !== 'object' || input.payload === null || Array.isArray(input.payload)) {
    throw new TypeError('암호화할 주소록 평문은 JSON 객체여야 합니다.');
  }
  const plaintext = Buffer.from(JSON.stringify(input.payload), 'utf8');
  const iv = randomBytes(GIST_IV_BYTES);
  const cipher = createCipheriv(NODE_AES_256_GCM, keyBuffer, iv, { authTagLength: GIST_TAG_BYTES });
  cipher.setAAD(buildGistAad(hostId, updatedAt));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Object.freeze({
    v: GIST_ENDPOINT_VERSION,
    alg: GIST_ENDPOINT_ALGORITHM,
    hostId,
    updatedAt,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  });
}

/**
 * Secret Gist 봉투를 복호화해 평문 주소록 JSON을 돌려준다.
 * `v`/`alg`/`hostId`/`updatedAt`/`iv`/`tag`/`ciphertext` 중 하나라도 변조되면 예외를 던진다.
 */
export function decryptGistEndpointPayload(key: Uint8Array, envelope: GistEndpointEnvelope, expectedHostId?: string): GistEndpointPlaintext {
  const keyBuffer = assertAesKey(key);
  if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) {
    throw new TypeError('Gist 주소록 봉투가 객체가 아닙니다.');
  }
  if (envelope.v !== GIST_ENDPOINT_VERSION) throw new Error('지원하지 않는 Gist 주소록 버전입니다.');
  if (envelope.alg !== GIST_ENDPOINT_ALGORITHM) throw new Error('지원하지 않는 Gist 주소록 알고리즘입니다.');
  const hostId = assertMetaString(envelope.hostId, 'hostId');
  if (expectedHostId !== undefined && hostId !== expectedHostId) throw new Error('Gist host ID mismatch');
  const updatedAt = assertMetaString(envelope.updatedAt, 'updatedAt');
  const iv = decodeBase64Field(envelope.iv, 'iv');
  if (iv.byteLength !== GIST_IV_BYTES) throw new Error('Gist 주소록 iv는 12바이트여야 합니다.');
  const tag = decodeBase64Field(envelope.tag, 'tag');
  if (tag.byteLength !== GIST_TAG_BYTES) throw new Error('Gist 주소록 tag는 16바이트여야 합니다.');
  const ciphertext = decodeBase64Field(envelope.ciphertext, 'ciphertext');
  if (ciphertext.byteLength === 0) throw new Error('Gist 주소록 ciphertext가 비어 있습니다.');

  let plaintext: Buffer;
  try {
    const decipher = createDecipheriv(NODE_AES_256_GCM, keyBuffer, iv, { authTagLength: GIST_TAG_BYTES });
    decipher.setAAD(buildGistAad(hostId, updatedAt));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    throw new Error('Gist 주소록 복호화에 실패했습니다(변조되었거나 키가 일치하지 않습니다).', { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.toString('utf8'));
  } catch (error) {
    throw new Error('Gist 주소록 평문이 유효한 JSON이 아닙니다.', { cause: error });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Gist 주소록 평문이 JSON 객체가 아닙니다.');
  }
  return parsed as GistEndpointPlaintext;
}

// ---------------------------------------------------------------------------
// 브루트포스 잠금 (프로토콜 설계서 §4.2-4)
// ---------------------------------------------------------------------------

export const DEFAULT_LOCKOUT_MAX_FAILURES = 5;
export const DEFAULT_LOCKOUT_DURATION_MS = 900_000;
export const DEFAULT_LOCKOUT_MAX_KEYS = 4_096;

export interface BruteForceLockoutOptions {
  readonly maxFailures?: number;
  readonly lockoutMs?: number;
  readonly maxKeys?: number;
}

export interface BruteForceFailureState {
  readonly failures: number;
  readonly locked: boolean;
  readonly lockedUntilMs: number | null;
  readonly remainingAttempts: number;
}

interface LockoutEntry {
  readonly failures: number;
  readonly lockedUntilMs: number | null;
}

/**
 * IP 또는 deviceId 기준 연속 실패 잠금. 기본 5회 연속 실패 시 15분(`900_000ms`) 잠금.
 * 잠금이 만료되면 실패 카운트는 0으로 초기화된다. 키 수 상한(기본 4,096)으로 메모리 폭주를 막는다.
 */
export class BruteForceLockout {
  readonly maxFailures: number;
  readonly lockoutMs: number;
  readonly maxKeys: number;
  private readonly entries = new Map<string, LockoutEntry>();

  constructor(options: BruteForceLockoutOptions = {}) {
    const maxFailures = options.maxFailures ?? DEFAULT_LOCKOUT_MAX_FAILURES;
    const lockoutMs = options.lockoutMs ?? DEFAULT_LOCKOUT_DURATION_MS;
    const maxKeys = options.maxKeys ?? DEFAULT_LOCKOUT_MAX_KEYS;
    if (!Number.isInteger(maxFailures) || maxFailures < 1) throw new RangeError('maxFailures는 1 이상의 정수여야 합니다.');
    if (!Number.isFinite(lockoutMs) || lockoutMs <= 0) throw new RangeError('lockoutMs는 양수여야 합니다.');
    if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new RangeError('maxKeys는 1 이상의 정수여야 합니다.');
    this.maxFailures = maxFailures;
    this.lockoutMs = lockoutMs;
    this.maxKeys = maxKeys;
  }

  get size(): number {
    return this.entries.size;
  }

  /** 잠금 중이면 true. 잠금이 막 만료된 키는 제거해 다음 실패부터 1회로 다시 센다. */
  isLocked(key: string, nowMs: number = Date.now()): boolean {
    const entry = this.entries.get(key);
    if (!entry || entry.lockedUntilMs === null) return false;
    if (nowMs < entry.lockedUntilMs) return true;
    this.entries.delete(key);
    return false;
  }

  /** 실패 1회를 기록하고 갱신된 잠금 상태를 돌려준다. 잠금 중에는 잠금 시각을 연장하지 않는다. */
  recordFailure(key: string, nowMs: number = Date.now()): BruteForceFailureState {
    if (this.isLocked(key, nowMs)) {
      const locked = this.entries.get(key) as LockoutEntry;
      return { failures: this.maxFailures, locked: true, lockedUntilMs: locked.lockedUntilMs, remainingAttempts: 0 };
    }
    const current = this.entries.get(key);
    const failures = (current?.failures ?? 0) + 1;
    const lockedUntilMs = failures >= this.maxFailures ? nowMs + this.lockoutMs : null;
    this.entries.delete(key);
    while (this.entries.size >= this.maxKeys) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    this.entries.set(key, { failures, lockedUntilMs });
    return {
      failures,
      locked: lockedUntilMs !== null,
      lockedUntilMs,
      remainingAttempts: lockedUntilMs !== null ? 0 : Math.max(0, this.maxFailures - failures),
    };
  }

  /** 성공·기기 폐기 시 실패 카운트와 잠금을 지운다. */
  reset(key: string): void {
    this.entries.delete(key);
  }
}
