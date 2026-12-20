import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTotpStore } from '../../../src/main/remote-approval';
import { buildOtpAuthUri, decodeBase32, encodeBase32, generateTotp, verifyTotp } from '../../../src/main/remote-approval/totp';

const VECTOR_SECRET = Buffer.from('12345678901234567890', 'ascii');

describe('RFC 6238 SHA-1 · RFC 4648', () => {
  it.each([[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']])(
    '%i초에서 표준 8자리 벡터의 마지막 6자리와 일치한다', (seconds, expected) => {
      expect(generateTotp(VECTOR_SECRET, seconds * 1000)).toBe(expected);
    },
  );

  it('Base32와 Authenticator URI를 만들며 비정규 키를 거부한다', () => {
    expect(encodeBase32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(decodeBase32('mzxw6ytboi======')).toEqual(Buffer.from('foobar'));
    expect(() => decodeBase32('MZ======')).toThrow('잘못된 Base32 키');
    const secret = encodeBase32(VECTOR_SECRET);
    expect(buildOtpAuthUri(secret, '원격 승인')).toBe(`otpauth://totp/AI-Stro:%EC%9B%90%EA%B2%A9%20%EC%8A%B9%EC%9D%B8?secret=${secret}&issuer=AI-Stro&algorithm=SHA1&digits=6&period=30`);
  });

  it('±1 스텝만 허용하고 같거나 이전에 사용한 스텝을 거부한다', () => {
    const nowMs = 1_800_000_000_000;
    const opts = { nowMs, window: 1, lastAcceptedStep: null } as const;
    const step = nowMs / 30_000;
    for (const shift of [-2, -1, 0, 1, 2]) {
      const code = generateTotp(VECTOR_SECRET, nowMs + shift * 30_000);
      expect(verifyTotp(VECTOR_SECRET, ' ' + code + ' ', opts)).toEqual(Math.abs(shift) <= 1 ? { step: step + shift } : null);
      expect(verifyTotp(VECTOR_SECRET, code, { ...opts, lastAcceptedStep: step + shift })).toBeNull();
    }
    expect(verifyTotp(VECTOR_SECRET, '１２３４５６', opts)).toBeNull();
  });
});

function withStore(run: (context: {
  store: ReturnType<typeof createTotpStore>;
  reopen: () => ReturnType<typeof createTotpStore>;
  filePath: string;
  advance: (ms: number) => void;
  unavailable: () => void;
  failWrite: () => void;
}) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'aistro-totp-'));
  const filePath = join(dir, 'remote-totp.bin');
  let clock = 1_800_000_000_000;
  let available = true;
  let writeFails = false;
  const key = randomBytes(32);
  const encryption = {
    isAvailable: () => available,
    encrypt: (text: string) => {
      if (writeFails) throw new Error('암호화 실패');
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), bytes]);
    },
    decrypt: (bytes: Buffer) => {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
  const reopen = () => createTotpStore({ filePath, now: () => clock, encryption });
  const store = reopen();
  try {
    run({ store, reopen, filePath, advance: (ms) => { clock += ms; }, unavailable: () => { available = false; }, failWrite: () => { writeFails = true; } });
  } finally {
    store.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('OTP 암호화 저장소', () => {
  it('등록 전 저장하지 않고 시크릿과 사용 스텝을 암호화하며 재시작 뒤에도 재사용을 거부한다', () => {
    withStore(({ store, reopen, filePath, advance }) => {
      const { secretBase32 } = store.begin();
      const secret = decodeBase32(secretBase32!);
      expect(secret).toHaveLength(20);
      expect(existsSync(filePath)).toBe(false);
      expect(store.confirm('0000000').ok).toBe(false);
      const t0 = 1_800_000_000_000;
      const verificationCode = generateTotp(secret, t0);
      expect(store.confirm(verificationCode).ok).toBe(true);
      expect(readFileSync(filePath).includes(secretBase32!)).toBe(false);
      expect(store.status().enrolled).toBe(true);
      // DEC-540 / TASK-453: 초기 등록 직후 30초 창 첫 원격 승인 검증은 허용하되, 승인 후 동일 스텝 재사용은 차단한다.
      expect(store.verify(verificationCode)).toBe('accepted');
      expect(store.verify(verificationCode)).toBe('wrong');
      advance(30_000);
      const next = generateTotp(secret, t0 + 30_000);
      expect(store.verify(next)).toBe('accepted');
      expect(reopen().verify(next)).toBe('wrong');
      expect(store.reset()).toEqual({ ok: true });
      expect(existsSync(filePath)).toBe(false);
      expect(reopen().status().enrolled).toBe(false);
    });
  });

  it('암호화 미지원 또는 만료 시 등록을 저장하지 않는다', () => {
    withStore(({ store, filePath, advance, unavailable }) => {
      const secret = decodeBase32(store.begin().secretBase32!);
      advance(300_000);
      expect(store.confirm(generateTotp(secret, 1_800_000_300_000)).ok).toBe(false);
      const pending = decodeBase32(store.begin().secretBase32!);
      unavailable();
      expect(store.confirm(generateTotp(pending, 1_800_000_300_000)).ok).toBe(false);
      expect(store.begin()).toMatchObject({ ok: false, secretBase32: null, otpAuthUri: null });
      expect(store.verify('123456')).toBe('unavailable');
      expect(store.status()).toEqual({ enrolled: false, encryptionAvailable: false });
      expect(existsSync(filePath)).toBe(false);
    });
  });

  it('사용 스텝을 저장하지 못하면 유효한 OTP도 승인하지 않는다', () => {
    withStore(({ store, advance, failWrite }) => {
      const secret = decodeBase32(store.begin().secretBase32!);
      expect(store.confirm(generateTotp(secret, 1_800_000_000_000)).ok).toBe(true);
      advance(30_000);
      failWrite();
      expect(store.verify(generateTotp(secret, 1_800_000_030_000))).toBe('unavailable');
    });
  });
});
