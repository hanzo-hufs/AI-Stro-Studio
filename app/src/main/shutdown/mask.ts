/**
 * TASK-095 · TASK-380 (`SEC-202`): 비밀 마스킹 단일 출처.
 * `failover/brief-builder.ts`의 `redactHandoverText`도 이 함수를 재사용해 패턴 드리프트를 방지한다.
 * 모든 정규식은 입력 길이에 선형이다(앞뒤 길이 상한을 둔다).
 */

const MASK = '[비밀값 마스킹]';

const SECRET = /(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|ya29\.[A-Za-z0-9._-]{20,}|whsec_[A-Za-z0-9]{16,}|xox[abposr]-[A-Za-z0-9-]+|(?:sk|rk|pk)_live_[A-Za-z0-9_]+|(?:AKIA|ASIA)[A-Z0-9]{16}\b|AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])|mfa\.[A-Za-z0-9_-]{60,}|[MN][A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}|https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+)/g;
const BEARER = /\b(Bearer|Basic|Bot|Token)(\s+)[A-Za-z0-9._~+/-:]+=*/gi;
const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+/g;
const URL_USERINFO = /(\b[a-z][a-z\d+.-]{0,31}:\/\/)[^\s:/?#@"'<>]{1,512}(?::[^\s/?#@"'<>]{1,2048})?(@(?=[a-z\d[]))/gi;
const EMAIL = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}\b/gi;
const MOBILE_PHONE = /(?<![A-Za-z0-9])01[016789]-?\d{3,4}-?\d{4}(?![A-Za-z0-9])/g;
const PRIVATE_KEY_MARKER = /-----(BEGIN|END) ((?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?)-----/g;
// 키 이름: 앞뒤로 이름 문자를 최대 64자까지 허용(`DB_PASSWORD`·`api_key_prod`). 값: 이스케이프 따옴표 문자열 또는 공백·구분자 전까지.
const SECRET_KEY_CORE = '(?:password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret|authorization|cookie|otp|totp)';
const SECRET_ASSIGNMENT = new RegExp(
  String.raw`(?<![\w.-])([\w.-]{0,64}${SECRET_KEY_CORE}[\w.-]{0,64}\\?["']?[ \t]{0,64}[:=][ \t]{0,64})(?:"((?:\\[^\r\n]|[^"\\\r\n]){0,4096})"|'((?:\\[^\r\n]|[^'\\\r\n]){0,4096})'|\\"([^"\r\n]{0,4096})\\?"|([^\s"',;()[\]{}<>\`]{1,4096}))`,
  'gi',
);
const CALL_SUFFIX = /[ \t]*\(/y;
const AUTH_SCHEME_RE = /^(?:Bearer|Basic|Bot|Token)$/i;

function redactPrivateKeys(text: string): string {
  const parts: string[] = [];
  let type: string | undefined;
  let cursor = 0;
  for (const marker of text.matchAll(PRIVATE_KEY_MARKER)) {
    if (marker[1] === 'BEGIN' && type === undefined) {
      parts.push(text.slice(cursor, marker.index), MASK);
      type = marker[2];
    } else if (marker[1] === 'END' && marker[2] === type) {
      cursor = marker.index + marker[0].length;
      type = undefined;
    }
  }
  if (parts.length === 0) return text;
  if (type === undefined) parts.push(text.slice(cursor));
  return parts.join('');
}

export function redactSecrets(value: string): string {
  const text = redactPrivateKeys(value).replace(BEARER, (_m, scheme: string, sep: string) => `${scheme}${sep}${MASK}`);
  return text
    .replace(
      SECRET_ASSIGNMENT,
      (
        match,
        prefix: string,
        dq: string | undefined,
        sq: string | undefined,
        edq: string | undefined,
        bare: string | undefined,
        offset: number,
      ) => {
        if (dq !== undefined) return dq === '' ? match : `${prefix}"${MASK}"`;
        if (sq !== undefined) return sq === '' ? match : `${prefix}'${MASK}'`;
        if (edq !== undefined) return edq === '' ? match : `${prefix}\\"${MASK}\\"`;
        if (bare !== undefined) {
          if (AUTH_SCHEME_RE.test(bare) && text.slice(offset + match.length).startsWith(` ${MASK}`)) {
            return match;
          }
          CALL_SUFFIX.lastIndex = offset + match.length;
          if (/^[\w.$]+$/.test(bare) && CALL_SUFFIX.test(text)) return match;
        }
        return `${prefix}${MASK}`;
      },
    )
    .replace(URL_USERINFO, (_m, scheme: string, at: string) => `${scheme}${MASK}${at}`)
    .replace(JWT, MASK)
    .replace(SECRET, MASK)
    .replace(EMAIL, '[이메일 마스킹]')
    .replace(MOBILE_PHONE, '[전화번호 마스킹]');
}
