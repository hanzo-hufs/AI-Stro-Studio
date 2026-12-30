/**
 * 안전한 마크다운 파서 → 순수 데이터 AST.
 * - 원시 HTML은 요소로 해석하지 않고 글자(text)로만 남긴다(HTML 노드 유형 자체가 없음).
 * - 링크는 http(s) · mailto · #앵커만 허용, 나머지(javascript:, data:, file:, //프로토콜 상대 등)는 글자로 남긴다.
 * - 이미지 문법은 원격 로드를 막기 위해 대체 텍스트로만 남긴다.
 * 렌더러(MarkdownView.tsx)는 이 AST를 React 요소로만 그리며 innerHTML을 쓰지 않는다.
 */

export type MdInline =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'code'; readonly text: string }
  | { readonly type: 'strong'; readonly children: readonly MdInline[] }
  | { readonly type: 'em'; readonly children: readonly MdInline[] }
  | { readonly type: 'link'; readonly href: string; readonly children: readonly MdInline[] };

export type MdBlock =
  | { readonly type: 'heading'; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly children: readonly MdInline[] }
  | { readonly type: 'paragraph'; readonly children: readonly MdInline[] }
  | { readonly type: 'code'; readonly lang: string; readonly text: string }
  | { readonly type: 'list'; readonly ordered: boolean; readonly start?: number; readonly items: readonly (readonly MdInline[])[] }
  | { readonly type: 'blockquote'; readonly children: readonly MdBlock[] }
  | { readonly type: 'hr' }
  | { readonly type: 'table'; readonly header: readonly (readonly MdInline[])[]; readonly rows: readonly (readonly (readonly MdInline[])[])[] };

const MAX_DEPTH = 8;
/** 전체 입력 상한(문자). 넘으면 잘라 내고 생략 안내를 붙인다(악성·폭주 AI 출력으로 렌더러가 멈추지 않도록). */
export const MARKDOWN_MAX_CHARS = 1_000_000;
/** 한 줄 상한(문자). 넘는 줄은 블록·인라인 해석 없이 글자 그대로 단락으로 둔다. */
export const MARKDOWN_MAX_LINE = 10_000;

export function sanitizeHref(raw: string): string | null {
  // 제어 문자·공백을 제거한 뒤 스킴을 판정(java\tscript: 같은 우회 차단)
  // eslint-disable-next-line no-control-regex
  const compact = raw.replace(/[\u0000- \u007f-\u009f]/g, '');
  if (compact === '') return null;
  if (compact.startsWith('#')) return raw.trim();
  if (compact.startsWith('//')) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (!scheme) return null;
  const name = (scheme[1] ?? '').toLowerCase();
  if (name === 'http' || name === 'https' || name === 'mailto') return raw.trim();
  return null;
}

function pushText(out: MdInline[], text: string): void {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') out[out.length - 1] = { type: 'text', text: last.text + text };
  else out.push({ type: 'text', text });
}

/**
 * 구분자별 "i 이후 첫 위치" 표를 필요할 때 한 번만 O(n)으로 만든다.
 * 닫히지 않은 구분자가 대량 반복돼도 매번 끝까지 indexOf로 훑는 O(n²)을 피한다.
 */
function createNextFinder(src: string): (delim: string, from: number) => number {
  const tables = new Map<string, Int32Array>();
  return (delim, from) => {
    if (from >= src.length) return -1;
    let table = tables.get(delim);
    if (!table) {
      table = new Int32Array(src.length + 1);
      let next = -1;
      table[src.length] = -1;
      for (let p = src.length - 1; p >= 0; p -= 1) {
        if (src.startsWith(delim, p)) next = p;
        table[p] = next;
      }
      tables.set(delim, table);
    }
    return table[from] ?? -1;
  };
}

export function parseInline(src: string, depth = 0): MdInline[] {
  const out: MdInline[] = [];
  if (depth > MAX_DEPTH) {
    pushText(out, src);
    return out;
  }
  const nextOf = createNextFinder(src);
  let i = 0;
  while (i < src.length) {
    const ch = src[i];

    if (ch === '\\' && i + 1 < src.length && /[\\`*_[\]()#!>|-]/.test(src[i + 1] ?? '')) {
      pushText(out, src[i + 1] ?? '');
      i += 2;
      continue;
    }

    if (ch === '`') {
      const end = nextOf('`', i + 1);
      if (end > i + 1) {
        out.push({ type: 'code', text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (src.startsWith('**', i) || src.startsWith('__', i)) {
      const delim = src.slice(i, i + 2);
      const end = nextOf(delim, i + 2);
      if (end > i + 2) {
        out.push({ type: 'strong', children: parseInline(src.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    if ((ch === '*' || ch === '_') && src[i + 1] !== ' ') {
      const end = nextOf(ch, i + 1);
      if (end > i + 1) {
        out.push({ type: 'em', children: parseInline(src.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }

    const isImage = ch === '!' && src[i + 1] === '[';
    if (ch === '[' || isImage) {
      const open = isImage ? i + 1 : i;
      const closeBracket = nextOf(']', open + 1);
      if (closeBracket > open && src[closeBracket + 1] === '(') {
        const closeParen = nextOf(')', closeBracket + 2);
        if (closeParen > closeBracket) {
          const label = src.slice(open + 1, closeBracket);
          const target = src.slice(closeBracket + 2, closeParen).trim().split(/\s+/)[0] ?? '';
          if (isImage) {
            pushText(out, label === '' ? '[이미지]' : `[이미지: ${label}]`);
          } else {
            const href = sanitizeHref(target);
            const children = parseInline(label, depth + 1);
            if (href !== null) out.push({ type: 'link', href, children });
            else for (const c of children) c.type === 'text' ? pushText(out, c.text) : out.push(c);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    pushText(out, ch ?? '');
    i += 1;
  }
  return out;
}

// 아래 정규식은 모두 trimEnd()한 줄에만 적용한다(끝 공백 + 인접 \s* 조합의 제곱 역추적 방지).
const FENCE_RE = /^\s{0,3}(```+|~~~+)\s*([\w+-]*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*)$/;
const HR_RE = /^\s{0,3}([-*_])(?:[ \t]*\1){2,}$/;
const UL_RE = /^\s{0,3}[-*+]\s+(.*)$/;
const OL_RE = /^\s{0,3}\d{1,9}[.)]\s+(.*)$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP_RE = /^\|?[ \t]*:?-{3,}:?(?:[ \t]*\|[ \t]*:?-{3,}:?)*[ \t]*\|?$/;

function isTableSep(line: string | undefined): boolean {
  return line !== undefined && line.length <= MARKDOWN_MAX_LINE && TABLE_SEP_RE.test(line.trim());
}

/** 제목 끝의 닫는 # 열과 공백을 정규식 역추적 없이 제거한다. */
function stripClosingHashes(text: string): string {
  const t = text.trimEnd();
  let end = t.length;
  while (end > 0 && t[end - 1] === '#') end -= 1;
  if (end === t.length) return t;
  return end === 0 || /\s/.test(t[end - 1] ?? '') ? t.slice(0, end).trimEnd() : t;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isBlockStart(raw: string, next: string | undefined): boolean {
  if (raw.length > MARKDOWN_MAX_LINE) return true;
  const line = raw.trimEnd();
  return (
    line === '' ||
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    QUOTE_RE.test(line) ||
    (line.includes('|') && isTableSep(next))
  );
}

function parseLines(lines: readonly string[], depth: number): MdBlock[] {
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i] ?? '';
    if (raw.trim() === '') {
      i += 1;
      continue;
    }
    if (raw.length > MARKDOWN_MAX_LINE) {
      blocks.push({ type: 'paragraph', children: [{ type: 'text', text: raw }] });
      i += 1;
      continue;
    }
    const line = raw.trimEnd();

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1] ?? '```';
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith(marker)) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      blocks.push({ type: 'code', lang: fence[2] ?? '', text: body.join('\n') });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(6, Math.max(1, (heading[1] ?? '#').length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, children: parseInline(stripClosingHashes(heading[2] ?? '')) });
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i] ?? '')) {
        inner.push(QUOTE_RE.exec(lines[i] ?? '')?.[1] ?? '');
        i += 1;
      }
      blocks.push({ type: 'blockquote', children: depth < MAX_DEPTH ? parseLines(inner, depth + 1) : [{ type: 'paragraph', children: [{ type: 'text', text: inner.join('\n') }] }] });
      continue;
    }

    const ordered = OL_RE.test(line);
    if (ordered || UL_RE.test(line)) {
      const re = ordered ? OL_RE : UL_RE;
      const startNum = ordered ? Number(/^\s*(\d+)\.\s+/.exec(line)?.[1] ?? '1') : undefined;
      const start = startNum !== undefined && Number.isFinite(startNum) && startNum !== 1 ? startNum : undefined;
      const items: MdInline[][] = [];
      while (i < lines.length && re.test(lines[i] ?? '')) {
        items.push(parseInline(re.exec(lines[i] ?? '')?.[1] ?? ''));
        i += 1;
      }
      blocks.push(start !== undefined ? { type: 'list', ordered, start, items } : { type: 'list', ordered, items });
      continue;
    }

    const next = lines[i + 1];
    if (line.includes('|') && isTableSep(next)) {
      const header = splitRow(line).map((c) => parseInline(c));
      const rows: MdInline[][][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim() !== '') {
        rows.push(splitRow(lines[i] ?? '').map((c) => parseInline(c)));
        i += 1;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    const para: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && !isBlockStart(lines[i] ?? '', lines[i + 1])) {
      para.push((lines[i] ?? '').trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(para.join('\n')) });
  }
  return blocks;
}

export function parseMarkdown(source: string): MdBlock[] {
  let text = source;
  let omitted = 0;
  if (text.length > MARKDOWN_MAX_CHARS) {
    omitted = text.length - MARKDOWN_MAX_CHARS;
    text = text.slice(0, MARKDOWN_MAX_CHARS);
  }
  const blocks = parseLines(text.replace(/\r\n?/g, '\n').split('\n'), 0);
  if (omitted > 0) blocks.push({ type: 'paragraph', children: [{ type: 'text', text: `… (크기 상한으로 ${omitted.toLocaleString('ko-KR')}자 생략)` }] });
  return blocks;
}
