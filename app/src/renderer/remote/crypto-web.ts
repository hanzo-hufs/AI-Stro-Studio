/**
 * AI-Stro Beta 2.0.0 원격 클라이언트 WebCrypto 유틸리티
 * 근거: docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md §3.3 · §4.1
 * 외부 npm 의존성 없이 브라우저/Node 공통 WebCrypto(`globalThis.crypto.subtle`)만 사용한다.
 */

const textEncoder = new TextEncoder();

export interface RemoteHmacHeaders {
  readonly 'X-AIStro-Device-Id': string;
  readonly 'X-AIStro-Timestamp': string;
  readonly 'X-AIStro-Nonce': string;
  readonly 'X-AIStro-Signature': string;
}

export type RemoteRequestSigner = (
  method: string,
  pathWithQuery: string,
  timestampSec: number,
  nonce: string,
  bodySha256Hex: string,
) => Promise<string>;

export function getWebCrypto(): Crypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle) {
    throw new Error('WebCrypto API(crypto.subtle)를 사용할 수 없는 환경입니다.');
  }
  return cryptoObj;
}

/** Uint8Array를 ArrayBuffer 기반 복사본으로 정규화해 엄격한 BufferSource 타입을 만족시킨다. */
export function toArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export function utf8ToBytes(value: string): Uint8Array<ArrayBuffer> {
  return toArrayBufferBytes(textEncoder.encode(value));
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

export function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const normalized = encoded.trim();
  if (normalized.length === 0 || normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new Error('유효하지 않은 Base64 문자열입니다.');
  }
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(normalized);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const BufferCtor = (globalThis as { Buffer?: { from(input: string, encoding: string): Uint8Array } }).Buffer;
  if (BufferCtor) {
    return toArrayBufferBytes(BufferCtor.from(normalized, 'base64'));
  }
  throw new Error('Base64 디코더를 사용할 수 없는 환경입니다.');
}

export function generateNonceHex(byteLength = 16): string {
  const buf = new Uint8Array(byteLength);
  getWebCrypto().getRandomValues(buf);
  return bytesToHex(buf);
}

export async function sha256HexWebCrypto(rawBody: string | Uint8Array): Promise<string> {
  const data = typeof rawBody === 'string' ? utf8ToBytes(rawBody) : toArrayBufferBytes(rawBody);
  const digest = await getWebCrypto().subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

const LOWER_HEX_64 = /^[0-9a-f]{64}$/;

export function buildHmacSigningPayload(
  method: string,
  pathWithQuery: string,
  timestampSec: number,
  nonce: string,
  bodySha256Hex: string,
): string {
  if (typeof method !== 'string' || method.trim().length === 0 || /\s/.test(method)) {
    throw new TypeError('HTTP 메서드가 비어 있거나 공백을 포함합니다.');
  }
  if (typeof pathWithQuery !== 'string' || !pathWithQuery.startsWith('/')) {
    throw new TypeError('요청 경로는 "/"로 시작해야 합니다.');
  }
  if (!Number.isSafeInteger(timestampSec) || timestampSec < 0) {
    throw new TypeError('타임스탬프는 0 이상의 정수(초)여야 합니다.');
  }
  if (typeof nonce !== 'string' || nonce.length === 0) {
    throw new TypeError('Nonce가 비어 있습니다.');
  }
  if (typeof bodySha256Hex !== 'string' || !LOWER_HEX_64.test(bodySha256Hex)) {
    throw new TypeError('bodySha256Hex는 64자리 소문자 hex 문자열이어야 합니다.');
  }
  return `${method.toUpperCase()}\n${pathWithQuery}\n${timestampSec}\n${nonce}\n${bodySha256Hex}`;
}

/**
 * 1겹 HMAC-SHA256 서명 문자열(hex)을 생성한다.
 * 규격: `HMAC-SHA256(deviceSecret, "${METHOD}\n${PATH_WITH_QUERY}\n${TIMESTAMP}\n${NONCE}\n${SHA256_HEX(RAW_BODY)}")`
 */
export async function signRemoteRequestWebCrypto(
  deviceSecret: Uint8Array | string,
  method: string,
  pathWithQuery: string,
  timestampSec: number,
  nonce: string,
  bodySha256Hex: string,
): Promise<string> {
  const secretBytes = typeof deviceSecret === 'string' ? utf8ToBytes(deviceSecret) : toArrayBufferBytes(deviceSecret);
  if (secretBytes.byteLength === 0) {
    throw new Error('deviceSecret이 비어 있습니다.');
  }
  const cryptoObj = getWebCrypto();
  const key = await cryptoObj.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const payload = buildHmacSigningPayload(method, pathWithQuery, timestampSec, nonce, bodySha256Hex);
  const sigBuffer = await cryptoObj.subtle.sign('HMAC', key, utf8ToBytes(payload));
  return bytesToHex(new Uint8Array(sigBuffer));
}

export interface BuildHmacHeadersParams {
  readonly deviceId: string;
  readonly method: string;
  readonly pathWithQuery: string;
  readonly rawBody?: string | Uint8Array;
  readonly signRequest: RemoteRequestSigner;
  readonly nowMs?: () => number;
  readonly randomNonce?: () => string;
}

export async function buildRemoteHmacHeaders(params: BuildHmacHeadersParams): Promise<RemoteHmacHeaders> {
  const timestampSec = Math.floor((params.nowMs ? params.nowMs() : Date.now()) / 1000);
  const nonce = params.randomNonce ? params.randomNonce() : generateNonceHex(16);
  const bodySha256Hex = await sha256HexWebCrypto(params.rawBody ?? '');
  const signature = await params.signRequest(
    params.method.toUpperCase(),
    params.pathWithQuery,
    timestampSec,
    nonce,
    bodySha256Hex,
  );
  return {
    'X-AIStro-Device-Id': params.deviceId,
    'X-AIStro-Timestamp': String(timestampSec),
    'X-AIStro-Nonce': nonce,
    'X-AIStro-Signature': signature,
  };
}
