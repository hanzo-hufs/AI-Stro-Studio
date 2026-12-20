/**
 * TASK-331(DEC-491): 채팅창 문구 드래그 복수 인용 답글 + 항목별 인라인 코멘트 + 원문 점프 순수 로직.
 * - 계약·메인·IPC 변경 없이 렌더러 단독으로 인용 초안 상태 관리, 마크다운 직렬화, 전송 말풍선 파싱을 처리한다.
 */

export type ChatQuoteRole = 'ai' | 'user';

export interface ChatQuoteDraft {
  readonly id: string;
  readonly sourceItemId: string;
  readonly sourceRole: ChatQuoteRole;
  readonly excerpt: string;
  readonly comment: string;
}

export interface ChatQuoteInput {
  readonly id?: string;
  readonly sourceItemId: string;
  readonly sourceRole: ChatQuoteRole;
  readonly excerpt: string;
  readonly comment?: string;
}

export interface AddChatQuoteResult {
  readonly list: readonly ChatQuoteDraft[];
  readonly added: boolean;
  readonly capped: boolean;
  readonly duplicate: boolean;
}

export interface ParsedChatQuote {
  readonly sourceItemId: string;
  readonly sourceRole: ChatQuoteRole;
  readonly excerpt: string;
  readonly comment: string;
}

export interface ParsedQuotedMessage {
  readonly quotes: readonly ParsedChatQuote[];
  readonly body: string;
}

export const MAX_CHAT_QUOTES = 5;
export const MAX_QUOTE_EXCERPT_CHARS = 240;
export const MAX_QUOTE_COMMENT_CHARS = 400;

const QUOTE_REF_LINE_RE = /^<!--\s*QUOTE-REF:\s*([^\s|]+)\|(ai|user)\s*-->$/;
const QUOTE_COMMENT_PREFIX = '↳ 코멘트:';

function sliceCodePoints(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(0, Math.max(0, maxChars)).join('');
}

function encodeQuoteRefId(id: string): string {
  return encodeURIComponent(id);
}

function decodeQuoteRefId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function nextQuoteId(list: readonly ChatQuoteDraft[]): string {
  let maxSeq = 0;
  for (const item of list) {
    const match = /^quote-(\d+)$/.exec(item.id);
    if (match) {
      const n = Number.parseInt(match[1]!, 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return `quote-${maxSeq + 1}`;
}

/** 앞뒤 공백 정리, 연속 공백·줄바꿈 압축, MAX_QUOTE_EXCERPT_CHARS 초과 시 말줄임(…). 빈 문자열은 '' 반환. */
export function normalizeQuoteExcerpt(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed === '') return '';
  const chars = Array.from(collapsed);
  if (chars.length <= MAX_QUOTE_EXCERPT_CHARS) return collapsed;
  return `${chars.slice(0, Math.max(1, MAX_QUOTE_EXCERPT_CHARS - 1)).join('').trimEnd()}…`;
}

/** 항목별 1줄 코멘트 정리: 줄바꿈을 공백으로 바꾸고 MAX_QUOTE_COMMENT_CHARS 이내로 제한한다(입력 중 공백은 유지). */
export function normalizeQuoteComment(raw: string): string {
  const singleLine = raw.replace(/[\r\n]+/g, ' ');
  return sliceCodePoints(singleLine, MAX_QUOTE_COMMENT_CHARS);
}

/** 인용 초안 추가: 빈 excerpt·sourceItemId 무시, (sourceItemId, excerpt) 중복 방지, MAX_CHAT_QUOTES 초과 시 capped=true. */
export function addChatQuote(
  list: readonly ChatQuoteDraft[],
  draft: ChatQuoteInput,
): AddChatQuoteResult {
  const sourceItemId = draft.sourceItemId.trim();
  const excerpt = normalizeQuoteExcerpt(draft.excerpt);
  if (sourceItemId === '' || excerpt === '') {
    return { list, added: false, capped: false, duplicate: false };
  }
  if (list.some((item) => item.sourceItemId === sourceItemId && item.excerpt === excerpt)) {
    return { list, added: false, capped: false, duplicate: true };
  }
  if (list.length >= MAX_CHAT_QUOTES) {
    return { list, added: false, capped: true, duplicate: false };
  }
  const id = draft.id && draft.id.trim() !== '' ? draft.id.trim() : nextQuoteId(list);
  const comment = draft.comment !== undefined ? normalizeQuoteComment(draft.comment) : '';
  const nextItem: ChatQuoteDraft = {
    id,
    sourceItemId,
    sourceRole: draft.sourceRole,
    excerpt,
    comment,
  };
  return {
    list: [...list, nextItem],
    added: true,
    capped: false,
    duplicate: false,
  };
}

export function removeChatQuote(
  list: readonly ChatQuoteDraft[],
  id: string,
): readonly ChatQuoteDraft[] {
  const next = list.filter((item) => item.id !== id);
  return next.length === list.length ? list : next;
}

export function updateChatQuoteComment(
  list: readonly ChatQuoteDraft[],
  id: string,
  comment: string,
): readonly ChatQuoteDraft[] {
  const normalized = normalizeQuoteComment(comment);
  let changed = false;
  const next = list.map((item) => {
    if (item.id !== id || item.comment === normalized) return item;
    changed = true;
    return { ...item, comment: normalized };
  });
  return changed ? next : list;
}

/** 인용 카드 묶음 + 본문을 AI 문맥 이해 및 원문 점프 복원이 가능한 마크다운 문자열로 직렬화한다. */
export function formatQuotedMessage(
  quotes: readonly ChatQuoteDraft[],
  body: string,
): string {
  const blocks: string[] = [];
  for (const quote of quotes) {
    const sourceItemId = quote.sourceItemId.trim();
    const excerpt = normalizeQuoteExcerpt(quote.excerpt);
    if (sourceItemId === '' || excerpt === '') continue;
    const comment = normalizeQuoteComment(quote.comment).trim();
    const lines = [
      `<!-- QUOTE-REF: ${encodeQuoteRefId(sourceItemId)}|${quote.sourceRole} -->`,
      `> ${excerpt}`,
    ];
    if (comment !== '') {
      lines.push(`${QUOTE_COMMENT_PREFIX} ${comment}`);
    }
    blocks.push(lines.join('\n'));
  }
  if (blocks.length === 0) return body;
  const trimmedBody = body.trim();
  if (trimmedBody === '') return blocks.join('\n\n');
  return `${blocks.join('\n\n')}\n\n${trimmedBody}`;
}

/** 전송된 사용자 말풍선 텍스트에서 인용 카드 목록과 순수 본문을 분리한다. 일반 메시지는 무변형 반환한다. */
export function parseQuotedMessage(text: string): ParsedQuotedMessage {
  if (!text.includes('QUOTE-REF:')) {
    return { quotes: [], body: text };
  }
  const lines = text.split(/\r?\n/);
  let cursor = 0;
  while (cursor < lines.length && lines[cursor]!.trim() === '') {
    cursor += 1;
  }
  if (cursor >= lines.length || !QUOTE_REF_LINE_RE.test(lines[cursor]!.trim())) {
    return { quotes: [], body: text };
  }

  const quotes: ParsedChatQuote[] = [];
  while (cursor < lines.length && quotes.length < MAX_CHAT_QUOTES) {
    const headerMatch = QUOTE_REF_LINE_RE.exec(lines[cursor]!.trim());
    if (!headerMatch) break;
    const excerptLine = lines[cursor + 1];
    if (excerptLine === undefined || !excerptLine.startsWith('>')) break;
    const excerpt = excerptLine.slice(1).trim();
    if (excerpt === '') break;

    let nextCursor = cursor + 2;
    let comment = '';
    const maybeComment = lines[nextCursor];
    if (maybeComment !== undefined && maybeComment.startsWith(QUOTE_COMMENT_PREFIX)) {
      comment = maybeComment.slice(QUOTE_COMMENT_PREFIX.length).trim();
      nextCursor += 1;
    }

    quotes.push({
      sourceItemId: decodeQuoteRefId(headerMatch[1]!),
      sourceRole: headerMatch[2] as ChatQuoteRole,
      excerpt,
      comment,
    });

    cursor = nextCursor;
    while (cursor < lines.length && lines[cursor]!.trim() === '') {
      cursor += 1;
    }
  }

  if (quotes.length === 0) {
    return { quotes: [], body: text };
  }
  return {
    quotes,
    body: lines.slice(cursor).join('\n'),
  };
}
