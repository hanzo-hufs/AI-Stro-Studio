/**
 * 문자 상한 절단과 계정 정보 제거.
 * - 상한은 C-07 `CHAT_LIMITS`를 따른다. 넘으면 자르고 끝에 '…'를 붙인다(결과 길이는 상한을 넘지 않는다).
 * - 렌더러와 저장소에는 계정 정보(이메일·계정 ID·조직)를 보내지 않는다(C-07 보안 규칙 5).
 *   공급자 응답은 필요한 필드만 골라 쓰는 것이 원칙이고, 여기 함수들은 그 위의 방어선이다.
 */

import { CHAT_LIMITS } from '../../../../contracts/protocol-engine';

export const ELLIPSIS = '…';

/** UTF-16 문자 수 기준으로 자른다. 서로게이트 쌍의 가운데를 자르지 않는다. */
export function truncateChars(text: string, maxChars: number): string {
  if (!(maxChars > 0)) return '';
  if (text.length <= maxChars) return text;
  let end = Math.floor(maxChars) - ELLIPSIS.length;
  if (end <= 0) return ELLIPSIS;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + ELLIPSIS;
}

export function limitToolInput(text: string): string {
  return truncateChars(text, CHAT_LIMITS.toolInputChars);
}

export function limitToolOutput(text: string): string {
  return truncateChars(text, CHAT_LIMITS.toolOutputChars);
}

export function limitDiff(text: string): string {
  return truncateChars(text, CHAT_LIMITS.diffChars);
}

export function limitApprovalDetail(text: string): string {
  return truncateChars(text, CHAT_LIMITS.approvalDetailChars);
}

/** 도구 입력·출력을 화면용 문자열로 만든다. 문자열은 그대로, 그 밖은 JSON. 예외를 던지지 않는다. */
export function stringifyForDisplay(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '[표시할 수 없는 값]';
  }
}

/**
 * 반복 횟수에 상한을 둔다(RFC 5321의 로컬 부분 64자·도메인 레이블 63자).
 * 상한이 없으면 `@`가 없는 긴 영숫자 구간에서 시작 위치마다 끝까지 훑어 입력 길이의 제곱만큼 걸린다.
 */
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;

export const REDACTED_EMAIL = '[이메일 가림]';

/** 문장 속 이메일 주소를 가린다. `pkg@1.2.3` 같은 패키지 표기는 건드리지 않는다. */
export function redactEmails(text: string): string {
  if (!text.includes('@')) return text;
  return text.replace(EMAIL, REDACTED_EMAIL);
}

/** 계정·조직·기기 식별과 자격 증명에 해당하는 키(밑줄·하이픈을 지우고 소문자로 비교). */
const ACCOUNT_KEYS = new Set([
  'account',
  'accountid',
  'accountuuid',
  'accountemail',
  'accountinfo',
  'email',
  'emailaddress',
  'useremail',
  'organization',
  'organizationid',
  'organizationuuid',
  'organizationname',
  'org',
  'orgid',
  'orguuid',
  'orgname',
  'user',
  'userid',
  'useruuid',
  'installationid',
  'deviceid',
  'machineid',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'oauthtoken',
  'authtoken',
]);

function isAccountKey(key: string): boolean {
  return ACCOUNT_KEYS.has(key.replace(/[_-]/g, '').toLowerCase());
}

const MAX_STRIP_DEPTH = 32;

function strip(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return redactEmails(value);
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_STRIP_DEPTH) return null;
  if (Array.isArray(value)) return value.map((item) => strip(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (isAccountKey(key)) continue;
    // 대입(`out[key] = …`)은 `__proto__` 키에서 프로토타입을 바꾼다. 자기 속성으로만 정의한다.
    Object.defineProperty(out, key, { value: strip(child, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/**
 * JSON 값에서 계정·조직 식별 키를 깊은 곳까지 지운 복사본을 만든다. 남은 문자열 속 이메일도 가린다.
 * 원본은 바꾸지 않는다.
 *
 * `user`·`org`·`account`처럼 흔한 이름도 지우므로, 계정 정보가 섞여 오는 공급자 응답(핸드셰이크·계정 조회 등)에만 쓴다.
 * 도구 입력·출력처럼 사용자가 봐야 하는 본문에는 쓰지 않는다.
 */
export function stripAccountFields<T>(value: T): T {
  return strip(value, 0) as T;
}
