import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_MS = 30_000;

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) result += ALPHABET[(value << (5 - bits)) & 31];
  return result;
}

export function decodeBase32(input: string): Buffer {
  const normalized = input.toUpperCase();
  const text = normalized.replace(/=+$/, '');
  const padding = normalized.length - text.length;
  if (!/^[A-Z2-7]*$/.test(text) || (padding > 0 && (normalized.length % 8 !== 0 || padding !== (8 - text.length % 8) % 8))) {
    throw new Error('잘못된 Base32 키');
  }
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of text) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
    }
  }
  const decoded = Buffer.from(bytes);
  if (encodeBase32(decoded) !== text) throw new Error('잘못된 Base32 키');
  return decoded;
}

export const generateTotpSecret = (): Buffer => randomBytes(20);

export function buildOtpAuthUri(secretBase32: string, accountLabel: string): string {
  const secret = encodeBase32(decodeBase32(secretBase32));
  return `otpauth://totp/AI-Stro:${encodeURIComponent(accountLabel)}?secret=${secret}&issuer=AI-Stro&algorithm=SHA1&digits=6&period=30`;
}

export function generateTotp(secret: Uint8Array, timestampMs: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(timestampMs / TOTP_PERIOD_MS)));
  const hash = createHmac('sha1', secret).update(counter).digest();
  const offset = hash[hash.length - 1]! & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export function verifyTotp(secret: Uint8Array, code: string, options: {
  readonly nowMs: number;
  readonly window: 1;
  readonly lastAcceptedStep: number | null;
}): { readonly step: number } | null {
  const normalized = code.trim();
  if (!/^[0-9]{6}$/.test(normalized) || !Number.isSafeInteger(options.nowMs) || options.nowMs < 0) return null;
  const supplied = Buffer.from(normalized);
  const current = Math.floor(options.nowMs / TOTP_PERIOD_MS);
  let accepted: number | null = null;
  for (let delta = -options.window; delta <= options.window; delta++) {
    const step = current + delta;
    if (step < 0) continue;
    const expected = Buffer.from(generateTotp(secret, step * TOTP_PERIOD_MS));
    if (timingSafeEqual(expected, supplied) && step > (options.lastAcceptedStep ?? -1)) accepted = step;
  }
  return accepted === null ? null : { step: accepted };
}
