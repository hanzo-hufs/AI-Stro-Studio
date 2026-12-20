import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { buildOtpAuthUri, decodeBase32, encodeBase32, generateTotpSecret, verifyTotp } from './totp';

export interface TotpEncryption {
  isAvailable(): boolean;
  encrypt(plaintext: string): Buffer;
  decrypt(ciphertext: Buffer): string;
}

const ENROLLMENT_MS = 5 * 60_000;

interface Enrollment {
  readonly secret: Uint8Array;
  readonly expiresAt: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function createTotpStore(options: {
  readonly filePath: string;
  readonly encryption: TotpEncryption;
  readonly now: () => number;
}) {
  const { encryption, filePath, now } = options;
  let pending: Enrollment | null = null;

  const available = () => {
    try { return encryption.isAvailable(); } catch { return false; }
  };

  const clearPending = () => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.secret.fill(0);
    pending = null;
  };

  const read = (): { secret: Buffer; lastAcceptedStep: number } | null => {
    if (!available()) return null;
    try {
      const record = JSON.parse(encryption.decrypt(readFileSync(filePath)));
      if (typeof record?.secret !== 'string' || !Number.isSafeInteger(record.lastAcceptedStep) || record.lastAcceptedStep < 0) return null;
      const secret = decodeBase32(record.secret);
      return secret.length === 20 ? { secret, lastAcceptedStep: record.lastAcceptedStep } : null;
    } catch { return null; }
  };

  // 승인 응답 전 암호문을 원자적으로 교체해 재시작 뒤에도 이전 스텝을 거부한다.
  // Windows 파일 잠금(EPERM/EEXIST/EBUSY)은 최대 3회 재시도 후 안전 덮어쓰기로 폴백한다.
  const persist = (secret: Uint8Array, lastAcceptedStep: number): boolean => {
    if (!available()) return false;
    let temp: string | undefined;
    try {
      const ciphertext = encryption.encrypt(JSON.stringify({ secret: encodeBase32(secret), lastAcceptedStep }));
      temp = `${filePath}.${randomBytes(8).toString('hex')}.tmp`;
      writeFileSync(temp, ciphertext, { flag: 'wx', mode: 0o600, flush: true });
      let lastError: unknown;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          renameSync(temp, filePath);
          return true;
        } catch (error) {
          lastError = error;
          const code = (error as NodeJS.ErrnoException | null)?.code;
          if (code !== 'EPERM' && code !== 'EEXIST' && code !== 'EBUSY') throw error;
        }
      }
      const fallbackCode = (lastError as NodeJS.ErrnoException | null)?.code;
      if (fallbackCode === 'EPERM' || fallbackCode === 'EEXIST' || fallbackCode === 'EBUSY') {
        writeFileSync(filePath, ciphertext, { mode: 0o600, flush: true });
        return true;
      }
      throw lastError;
    } catch {
      return false;
    } finally {
      if (temp !== undefined) {
        try { rmSync(temp, { force: true }); } catch { /* 암호문만 담겨 있다. */ }
      }
    }
  };

  return {
    status() {
      const enrolled = read();
      enrolled?.secret.fill(0);
      return { enrolled: enrolled !== null, encryptionAvailable: available() };
    },
    begin() {
      clearPending();
      if (!available()) return { ok: false, secretBase32: null, otpAuthUri: null, error: '이 장치에서 OTP 암호화 저장을 사용할 수 없습니다.' };
      const secret = generateTotpSecret();
      const secretBase32 = encodeBase32(secret);
      const timer = setTimeout(clearPending, ENROLLMENT_MS);
      timer.unref();
      pending = { secret, expiresAt: now() + ENROLLMENT_MS, timer };
      return { ok: true, secretBase32, otpAuthUri: buildOtpAuthUri(secretBase32, '원격 승인'), error: null };
    },
    confirm(code: string) {
      if (!pending || now() >= pending.expiresAt) {
        clearPending();
        return { ok: false, error: '등록 시간이 지났습니다. 새 키를 발급하세요.' };
      }
      if (!available()) {
        clearPending();
        return { ok: false, error: '이 장치에서 OTP 암호화 저장을 사용할 수 없습니다.' };
      }
      const checked = verifyTotp(pending.secret, code, { nowMs: now(), window: 1, lastAcceptedStep: null });
      if (!checked) return { ok: false, error: 'Google OTP의 6자리 숫자를 다시 확인하세요.' };
      // 등록 직후 같은 30초 창에서 첫 원격 컨펌 테스트를 통과하도록 직전 스텝으로 초기화한다(실제 verify 성공 후에는 checked.step으로 재사용 차단).
      if (!persist(pending.secret, Math.max(0, checked.step - 1))) return { ok: false, error: 'OTP를 암호화해 저장하지 못했습니다.' };
      clearPending();
      return { ok: true, error: null };
    },
    verify(code: string): 'accepted' | 'wrong' | 'unavailable' {
      const enrolled = read();
      if (!enrolled) return 'unavailable';
      try {
        const checked = verifyTotp(enrolled.secret, code, { nowMs: now(), window: 1, lastAcceptedStep: enrolled.lastAcceptedStep });
        if (!checked) return 'wrong';
        return persist(enrolled.secret, checked.step) ? 'accepted' : 'unavailable';
      } finally {
        enrolled.secret.fill(0);
      }
    },
    reset() {
      clearPending();
      try { rmSync(filePath, { force: true }); return { ok: true }; } catch { return { ok: false }; }
    },
    dispose: clearPending,
  };
}
