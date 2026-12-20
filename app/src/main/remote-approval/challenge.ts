/**
 * TASK-118 REQ-1: 일회용 확인 코드(영문 대문자+숫자 6자, 헷갈리는 `0 O 1 I` 제외) 생성·검증.
 *
 * - 난수는 `crypto.randomInt`(주입 가능)이고, 알파벳 크기(32)가 2의 거듭제곱이라 편향이 없다.
 * - 저장소에는 코드 원문이 아니라 솔트 해시(sha256)만 둔다. 비교는 항상 같은 길이(32바이트)의 값끼리 `timingSafeEqual`로 한다.
 * - 코드 원문은 `issue()`의 반환값 한 곳에만 나타나고 로그·오류·객체에는 남기지 않는다.
 * - 카드마다 유효 5분 · 틀린 입력 3회 잠금. 재발급해도 틀린 횟수는 이어진다(재발급으로 시도를 되살릴 수 없다).
 */
import { createHash, randomBytes, randomInt as cryptoRandomInt, timingSafeEqual } from 'node:crypto';

/** 영문 대문자 24자(I·O 제외) + 숫자 8자(0·1 제외) = 32자. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;
export const CODE_VALID_MS = 5 * 60_000;
export const CODE_MAX_WRONG = 3;
/** 동시에 보관하는 카드 수 상한(넘으면 오래된 카드부터 버린다). */
const MAX_ENTRIES = 256;
/** 입력은 이 길이까지만 해시한다(병적으로 긴 입력으로 일을 늘리지 못하게). */
const MAX_INPUT_CHARS = 64;

export type RandomInt = (max: number) => number;

/** 코드 한 개를 만든다. 난수원이 범위를 벗어난 값을 주면 거부한다(오류 메시지에는 값을 싣지 않는다). */
export function generateCode(randomInt: RandomInt = (max) => cryptoRandomInt(max)): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    const pick = randomInt(CODE_ALPHABET.length);
    if (!Number.isInteger(pick) || pick < 0 || pick >= CODE_ALPHABET.length) throw new Error('confirmation code: random source out of range');
    code += CODE_ALPHABET[pick];
  }
  return code;
}

export interface IssuedCode {
  readonly code: string;
  readonly expiresAt: number;
  readonly attemptsLeft: number;
}

export type VerifyResult = 'ok' | 'wrong' | 'locked' | 'expired' | 'used' | 'none';

export interface VerifyOutcome {
  readonly result: VerifyResult;
  readonly attemptsLeft: number;
}

export interface ChallengeStoreDeps {
  readonly now: () => number;
  readonly randomInt?: RandomInt;
}

export interface ChallengeStore {
  issue(approvalId: string): IssuedCode | null;
  verify(approvalId: string, input: unknown): VerifyOutcome;
  revoke(approvalId: string): void;
  size(): number;
}

interface Entry {
  readonly salt: Buffer;
  readonly hash: Buffer;
  readonly expiresAt: number;
  wrong: number;
  used: boolean;
}

function digest(salt: Buffer, text: string): Buffer {
  return createHash('sha256').update(salt).update(text, 'utf8').digest();
}

/** 앞뒤 공백을 떼고, 영문·숫자뿐일 때만 대문자로 맞춘다(유니코드 대소문자 변환으로 다른 글자가 같아지는 일이 없다). */
function normalize(input: unknown): string {
  if (typeof input !== 'string') return '';
  const text = input.trim().slice(0, MAX_INPUT_CHARS);
  return /^[A-Za-z0-9]+$/.test(text) ? text.toUpperCase() : text;
}

export function createChallengeStore(deps: ChallengeStoreDeps): ChallengeStore {
  const entries = new Map<string, Entry>();

  return {
    issue(approvalId) {
      const previous = entries.get(approvalId);
      if (previous !== undefined && previous.wrong >= CODE_MAX_WRONG) return null;
      const code = generateCode(deps.randomInt);
      const salt = randomBytes(16);
      const expiresAt = deps.now() + CODE_VALID_MS;
      const wrong = previous?.wrong ?? 0;
      entries.delete(approvalId);
      entries.set(approvalId, { salt, hash: digest(salt, code), expiresAt, wrong, used: false });
      while (entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        entries.delete(oldest.value);
      }
      return { code, expiresAt, attemptsLeft: CODE_MAX_WRONG - wrong };
    },

    verify(approvalId, input) {
      const entry = entries.get(approvalId);
      if (entry === undefined) return { result: 'none', attemptsLeft: 0 };
      if (entry.wrong >= CODE_MAX_WRONG) return { result: 'locked', attemptsLeft: 0 };
      if (entry.used) return { result: 'used', attemptsLeft: 0 };
      if (deps.now() >= entry.expiresAt) return { result: 'expired', attemptsLeft: CODE_MAX_WRONG - entry.wrong };
      const matches = timingSafeEqual(digest(entry.salt, normalize(input)), entry.hash);
      if (matches) {
        entry.used = true;
        return { result: 'ok', attemptsLeft: CODE_MAX_WRONG - entry.wrong };
      }
      entry.wrong += 1;
      if (entry.wrong >= CODE_MAX_WRONG) return { result: 'locked', attemptsLeft: 0 };
      return { result: 'wrong', attemptsLeft: CODE_MAX_WRONG - entry.wrong };
    },

    revoke(approvalId) { entries.delete(approvalId); },
    size() { return entries.size; },
  };
}
