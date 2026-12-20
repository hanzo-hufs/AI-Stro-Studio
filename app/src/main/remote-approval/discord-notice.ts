/**
 * TASK-319 REQ-3 (DEC-407): Discord 일반 문자 알림.
 *
 * Head·Body가 답변 본문에 `<!-- DISCORD-NOTICE: 한 줄 -->` 또는 `<!-- DISCORD-NOTICE: {"title":"…","body":"…","level":"info|warn|done"} -->` 를 한 줄로 쓰면
 * 앱이 설정한 Discord 채널에 일반 문자 알림으로 보낸다(승인 카드와 별개 · 버튼 없음).
 *
 * 보안·스팸 가드
 * - 코드펜스·들여쓴 코드 블록·문장 속 마커는 읽지 않는다(예시 문구가 실제로 나가지 않게).
 * - 보내기 전에 비밀값(키·토큰·Bearer·JWT·비밀번호·개인키 …)을 `***REDACTED***`로 가린다. 보이지 않는 글자를 끼워 넣어도 가린다.
 * - 길이 상한 1,500자, 같은 내용 쿨다운 60초, 분당 5건. 멘션은 항상 끈다.
 */
import { createHash } from 'node:crypto';
import { redactSecrets as redactCommonSecrets } from '../shutdown/mask';

export type DiscordNoticeLevel = 'info' | 'warn' | 'done';

export interface DiscordNoticeDirective {
  readonly title?: string;
  readonly body: string;
  readonly level: DiscordNoticeLevel;
}

export interface DiscordNoticeMessage {
  readonly content: string;
  /** 항상 아무도 멘션하지 않는다(`@everyone`·`@here`·사용자·역할). */
  readonly allowed_mentions: { readonly parse: readonly never[] };
}

export const NOTICE_MAX_CHARS = 1_500;
export const NOTICE_COOLDOWN_MS = 60_000;
export const NOTICE_PER_MINUTE = 5;
/** 한 번에 읽는 마커 수 상한. */
const MAX_DIRECTIVES = 10;
/** 정리·마스킹 전 입력 상한(병적으로 긴 입력이 정규식을 오래 돌리지 않게). */
const MAX_INPUT_CHARS = 20_000;
const MAX_REMEMBERED = 256;
const MINUTE_MS = 60_000;
const REDACTED = '***REDACTED***';
const LEVELS: ReadonlySet<string> = new Set<DiscordNoticeLevel>(['info', 'warn', 'done']);
const ICON: Readonly<Record<DiscordNoticeLevel, string>> = { info: 'ℹ️', warn: '⚠️', done: '✅' };

/** 제어 문자(줄바꿈·탭 제외)·보이지 않는 글자·방향 제어 글자. */
const INVISIBLE = /[\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b-\x1f\x7f-\x9f]/gu;
const BEARER = /\bBearer\s+[\w.~+/=-]+/gi;
const EXTRA_PREFIXED = /(?<![A-Za-z0-9_-])(?:xai-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|(?:sk|rk|pk)_test_[A-Za-z0-9_]{8,})/g;
const KOREAN_LABEL = /(비밀번호|비번|패스워드|암호|토큰|시크릿|비밀키)([ \t]*[:=：][ \t]*)[^\s,;]+/g;
/** 영문+숫자가 섞인 40자 이상 불투명 문자열(키·해시·토큰). */
const OPAQUE = /(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_+/=-]*\d)(?=[A-Za-z0-9_+/=-]*[A-Za-z])[A-Za-z0-9_+/=-]{40,}(?![A-Za-z0-9_+/=-])/g;

/** 비밀값을 가린다. 기본 규칙은 `shutdown/mask.ts`를 재사용하고, 알림에 필요한 규칙만 더한다. 여러 번 적용해도 결과가 같다. */
export function redactSecrets(text: string): string {
  const stripped = text.replace(INVISIBLE, '').replace(BEARER, 'Bearer ' + REDACTED);
  return redactCommonSecrets(stripped)
    .replaceAll('[비밀값 마스킹]', REDACTED)
    .replace(EXTRA_PREFIXED, REDACTED)
    .replace(KOREAN_LABEL, (_match, label: string, separator: string) => label + separator + REDACTED)
    .replace(OPAQUE, REDACTED);
}

function clean(value: string): string {
  return value.slice(0, MAX_INPUT_CHARS).replace(INVISIBLE, '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').trim();
}

/** 문자열(본문 한 덩어리) 또는 지시문을 정리한다. 제목·본문이 모두 비거나 형식이 틀리면 null. */
export function normalizeDiscordNotice(input: unknown): DiscordNoticeDirective | null {
  if (typeof input === 'string') {
    const body = clean(input);
    return body === '' ? null : { body, level: 'info' };
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  if ((raw.title !== undefined && typeof raw.title !== 'string') || (raw.body !== undefined && typeof raw.body !== 'string')) return null;
  const title = typeof raw.title === 'string' ? clean(raw.title).replace(/\s+/g, ' ') : '';
  const body = typeof raw.body === 'string' ? clean(raw.body) : '';
  if (title === '' && body === '') return null;
  const level = typeof raw.level === 'string' && LEVELS.has(raw.level) ? (raw.level as DiscordNoticeLevel) : 'info';
  return { ...(title === '' ? {} : { title }), body, level };
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const MARKER = /^<!--\s*DISCORD-NOTICE:\s*([\s\S]*?)\s*-->$/;

/** 답변 본문에서 코드펜스 바깥의 `DISCORD-NOTICE` 마커를 읽는다(최대 10개). */
export function extractDiscordNotices(text: string): readonly DiscordNoticeDirective[] {
  if (typeof text !== 'string') return [];
  const found: DiscordNoticeDirective[] = [];
  let fence: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const token = FENCE.exec(line);
    if (token) {
      if (fence === undefined) fence = token[1];
      else if (fence[0] === token[1]![0] && token[1]!.length >= fence.length && !token[2]?.trim()) fence = undefined;
      continue;
    }
    if (fence !== undefined || /^(?: {4}|\t)/.test(line)) continue;
    const payload = MARKER.exec(line.trim())?.[1];
    if (payload === undefined || payload === '' || payload.includes('-->')) continue;
    let value: unknown = payload;
    if (payload.startsWith('{') || payload.startsWith('[')) {
      try { value = JSON.parse(payload); } catch { continue; }
    }
    const notice = normalizeDiscordNotice(value);
    if (notice === null) continue;
    found.push(notice);
    if (found.length >= MAX_DIRECTIVES) break;
  }
  return found;
}

const MARKDOWN_LINK = /\[([^\]\r\n]{1,200})\]\(\s*(?:https?:\/\/|www\.|javascript:|data:|mailto:)[^\s)]{0,2048}\s*\)/gi;
const RAW_URL = /\b(?:https?:\/\/|www\.)[^\s<>()]+/gi;

/** SEC-105: 마크다운 링크는 라벨만 남기고 원시 URL은 제거해 디스코드 피싱 링크 노출을 차단한다. */
export function stripDiscordNoticeLinks(text: string): string {
  return text
    .replace(MARKDOWN_LINK, '$1')
    .replace(RAW_URL, '[링크 제거됨]');
}

/** 지시문을 Discord 메시지로 만든다. 비밀을 가리고 링크를 정제한 뒤 1,500자로 자른다. 보낼 내용이 없으면 null. */
export function buildDiscordNoticeMessage(input: unknown): DiscordNoticeMessage | null {
  const notice = normalizeDiscordNotice(input);
  if (notice === null) return null;
  const title = notice.title === undefined ? '' : stripDiscordNoticeLinks(redactSecrets(notice.title));
  const body = stripDiscordNoticeLinks(redactSecrets(notice.body));
  const text = title === '' ? body : body === '' ? `**${title}**` : `**${title}**\n${body}`;
  let content = `${ICON[notice.level]} ${text}`;
  if (content.length > NOTICE_MAX_CHARS) {
    content = content.slice(0, NOTICE_MAX_CHARS - 1).replace(/[\ud800-\udbff]$/, '') + '…';
  }
  return { content, allowed_mentions: { parse: [] } };
}

export type DiscordNoticeVerdict = 'ok' | 'duplicate' | 'rate-limited';

export interface DiscordNoticeLimiter {
  /** 보내도 되면 기록하고 `ok`. 거부된 시도는 기록하지 않아 쿨다운·횟수를 늘리지 않는다. */
  check(content: string): DiscordNoticeVerdict;
  size(): number;
}

export function createDiscordNoticeLimiter(options: {
  readonly now: () => number;
  readonly cooldownMs?: number;
  readonly perMinute?: number;
}): DiscordNoticeLimiter {
  const cooldownMs = Number.isFinite(options.cooldownMs) && (options.cooldownMs as number) > 0 ? (options.cooldownMs as number) : NOTICE_COOLDOWN_MS;
  const perMinute = Number.isInteger(options.perMinute) && (options.perMinute as number) >= 1 ? (options.perMinute as number) : NOTICE_PER_MINUTE;
  const recent = new Map<string, number>();
  let sent: number[] = [];
  return {
    check(content) {
      const now = options.now();
      const key = createHash('sha256').update(content, 'utf8').digest('hex');
      for (const [hash, at] of recent) if (now - at >= cooldownMs) recent.delete(hash);
      if (recent.has(key)) return 'duplicate';
      sent = sent.filter((at) => now - at < MINUTE_MS);
      if (sent.length >= perMinute) return 'rate-limited';
      sent.push(now);
      recent.set(key, now);
      while (recent.size > MAX_REMEMBERED) {
        const oldest = recent.keys().next();
        if (oldest.done === true) break;
        recent.delete(oldest.value);
      }
      return 'ok';
    },
    size: () => recent.size,
  };
}
