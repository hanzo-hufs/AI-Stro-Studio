/**
 * v1.6.0 프리뷰어 — CSV/TSV · 통합 Diff · 경량 코드 구문 토크나이저(순수 TS, DOM·npm 무관).
 * 토크나이저는 HTML을 조립하지 않고 `{kind, text}` 배열만 돌려준다(렌더 쪽이 텍스트 노드로 출력 → XSS 원천 차단).
 */

// ───────────────────────────── CSV / TSV ─────────────────────────────

export const TABLE_MAX_ROWS = 5000;
export const TABLE_MAX_COLS = 200;

export interface DelimitedTable {
  readonly rows: readonly (readonly string[])[];
  readonly delimiter: ',' | '\t';
  readonly truncated: boolean;
}

function detectDelimiter(text: string, ext: string): ',' | '\t' {
  const e = ext.trim().toLowerCase().replace(/^\./, '');
  if (e === 'tsv' || e === 'tab') return '\t';
  // 탭 우세: 따옴표 밖 첫 비어 있지 않은 줄에서 탭이 쉼표보다 많으면 TSV로 본다.
  let tabs = 0;
  let commas = 0;
  let inQuote = false;
  let seen = false;
  for (let i = 0; i < text.length && i < 20_000; i += 1) {
    const ch = text[i]!;
    if (ch === '"') inQuote = !inQuote;
    else if (!inQuote) {
      if (ch === '\n' || ch === '\r') {
        if (seen) break;
        continue;
      }
      seen = true;
      if (ch === '\t') tabs += 1;
      else if (ch === ',') commas += 1;
    }
  }
  return tabs > commas ? '\t' : ',';
}

/** RFC 4180 CSV/TSV. 완전히 빈 줄은 건너뛴다. 닫히지 않은 따옴표는 나머지를 한 필드로 취급한다. */
export function parseDelimitedTable(text: string, ext: string): DelimitedTable {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const delimiter = detectDelimiter(src, ext);
  const rows: string[][] = [];
  let truncated = false;
  let row: string[] = [];
  let field = '';
  let inQuote = false;
  let fieldStarted = false; // 따옴표만 있는 빈 필드("")도 "내용 있음"으로 취급하기 위함

  const endField = (): void => {
    if (row.length < TABLE_MAX_COLS) row.push(field);
    else truncated = true;
    field = '';
    fieldStarted = false;
  };
  const endRow = (): boolean => {
    if (row.length === 0 && !fieldStarted && field === '') return true; // 빈 줄 건너뜀
    endField();
    if (rows.length >= TABLE_MAX_ROWS) {
      truncated = true;
      return false;
    }
    rows.push(row);
    row = [];
    return true;
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (inQuote) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuote = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuote = true;
      fieldStarted = true;
    } else if (ch === delimiter) {
      endField();
      fieldStarted = true; // 구분자 뒤의 빈 필드도 행의 일부
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      if (!endRow()) return { rows, delimiter, truncated };
    } else {
      field += ch;
      fieldStarted = true;
    }
  }
  if (field !== '' || row.length > 0 || fieldStarted) {
    if (rows.length >= TABLE_MAX_ROWS) truncated = true;
    else {
      endField();
      rows.push(row);
    }
  }
  return { rows, delimiter, truncated };
}

// ───────────────────────────── Unified Diff ─────────────────────────────

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'ctx';

export interface DiffLine {
  readonly kind: DiffLineKind;
  /** add/del/ctx는 선두 표식(+/-/공백)을 뗀 본문, meta/hunk는 원문 줄 */
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

export interface ParsedDiff {
  readonly lines: readonly DiffLine[];
  readonly files: readonly string[];
  readonly additions: number;
  readonly deletions: number;
  readonly truncated: boolean;
}

export const DIFF_MAX_LINES = 20_000;

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function cleanPath(p: string): string {
  const noTime = p.split('\t')[0] ?? p;
  return noTime.replace(/^"|"$/g, '').replace(/^[ab]\//, '');
}

export function parseUnifiedDiff(text: string): ParsedDiff {
  const lines: DiffLine[] = [];
  const files: string[] = [];
  const addFile = (p: string): void => {
    if (p && p !== '/dev/null' && !files.includes(p)) files.push(p);
  };
  let additions = 0;
  let deletions = 0;
  let truncated = false;
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;

  const raw = text.split(/\r?\n/);
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
  for (const line of raw) {
    if (lines.length >= DIFF_MAX_LINES) {
      truncated = true;
      break;
    }
    const inHunk = oldLeft > 0 || newLeft > 0;
    // 헌크 본문 중에는 `--- ` 같은 줄도 삭제 줄이므로 남은 줄 수가 있을 때만 본문으로 해석한다.
    if (inHunk && line.startsWith('\\')) {
      lines.push({ kind: 'meta', text: line, oldLine: null, newLine: null });
      continue;
    }
    if (inHunk && (line[0] === '+' || line[0] === '-' || line[0] === ' ' || line === '')) {
      const body = line.slice(1);
      if (line[0] === '+') {
        lines.push({ kind: 'add', text: body, oldLine: null, newLine: newNo });
        newNo += 1;
        newLeft -= 1;
        additions += 1;
      } else if (line[0] === '-') {
        lines.push({ kind: 'del', text: body, oldLine: oldNo, newLine: null });
        oldNo += 1;
        oldLeft -= 1;
        deletions += 1;
      } else {
        lines.push({ kind: 'ctx', text: body, oldLine: oldNo, newLine: newNo });
        oldNo += 1;
        newNo += 1;
        oldLeft -= 1;
        newLeft -= 1;
      }
      continue;
    }
    const h = HUNK_RE.exec(line);
    if (h) {
      oldNo = Number(h[1]);
      oldLeft = h[2] === undefined ? 1 : Number(h[2]);
      newNo = Number(h[3]);
      newLeft = h[4] === undefined ? 1 : Number(h[4]);
      lines.push({ kind: 'hunk', text: line, oldLine: null, newLine: null });
      continue;
    }
    oldLeft = 0;
    newLeft = 0;
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line);
      if (m) addFile(m[2] ?? m[1] ?? '');
    } else if (line.startsWith('+++ ')) addFile(cleanPath(line.slice(4)));
    else if (line.startsWith('--- ') && files.length === 0) addFile(cleanPath(line.slice(4)));
    lines.push({ kind: 'meta', text: line, oldLine: null, newLine: null });
  }
  return { lines, files, additions, deletions, truncated };
}

// ───────────────────────────── 코드 구문 토크나이저 ─────────────────────────────

export type CodeLanguage =
  | 'ts' | 'js' | 'json' | 'yaml' | 'python' | 'css' | 'html' | 'sql'
  | 'powershell' | 'bash' | 'rust' | 'go' | 'xml' | 'plain';

export type CodeTokenKind = 'plain' | 'kw' | 'str' | 'num' | 'comment' | 'key' | 'op';

export interface CodeToken {
  readonly kind: CodeTokenKind;
  readonly text: string;
}

const EXT_LANG: Readonly<Record<string, CodeLanguage>> = {
  ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts',
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
  json: 'json', jsonc: 'json', json5: 'json', webmanifest: 'json',
  yaml: 'yaml', yml: 'yaml',
  py: 'python', pyw: 'python',
  css: 'css', scss: 'css', less: 'css',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html',
  sql: 'sql',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  sh: 'bash', bash: 'bash', zsh: 'bash',
  rs: 'rust',
  go: 'go',
  xml: 'xml', svg: 'xml', xaml: 'xml', csproj: 'xml', xsd: 'xml', plist: 'xml',
};

export function detectCodeLanguage(filePath: string): CodeLanguage {
  const base = filePath.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot < 0) return 'plain';
  return EXT_LANG[base.slice(dot + 1).toLowerCase()] ?? 'plain';
}

interface LangSpec {
  readonly kw: ReadonlySet<string>;
  readonly ci?: boolean;
  readonly lineComments: readonly string[];
  /** `#` 계열은 줄 시작 또는 공백 뒤에서만 주석으로 본다 */
  readonly hashComment?: boolean;
  readonly block?: readonly [string, string];
  readonly quotes: string;
  readonly keyMode?: 'json' | 'yaml' | 'css';
}

const words = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));

const TS_KW = 'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface is keyof let namespace new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield true false null undefined';
const SPECS: Readonly<Record<Exclude<CodeLanguage, 'plain'>, LangSpec>> = {
  ts: { kw: words(`${TS_KW} string number boolean any unknown never object symbol bigint`), lineComments: ['//'], block: ['/*', '*/'], quotes: '\'"`' },
  js: { kw: words(TS_KW), lineComments: ['//'], block: ['/*', '*/'], quotes: '\'"`' },
  json: { kw: words('true false null'), lineComments: [], quotes: '"', keyMode: 'json' },
  yaml: { kw: words('true false null yes no on off'), lineComments: [], hashComment: true, quotes: '\'"', keyMode: 'yaml' },
  python: { kw: words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda None nonlocal not or pass raise return self try while with yield True False'), lineComments: [], hashComment: true, quotes: '\'"' },
  css: { kw: words('important inherit initial unset auto none'), lineComments: [], block: ['/*', '*/'], quotes: '\'"', keyMode: 'css' },
  html: { kw: words(''), lineComments: [], block: ['<!--', '-->'], quotes: '\'"' },
  xml: { kw: words(''), lineComments: [], block: ['<!--', '-->'], quotes: '\'"' },
  sql: { kw: words('select from where and or not insert into values update set delete create table alter drop index view join left right inner outer full on group by order having limit offset as distinct union all null is in like between exists case when then else end primary key foreign references default unique constraint begin commit rollback'), ci: true, lineComments: ['--'], block: ['/*', '*/'], quotes: '\'"' },
  powershell: { kw: words('begin break catch class continue data do dynamicparam else elseif end exit filter finally for foreach from function if in param process return switch throw trap try until using var while workflow'), ci: true, lineComments: [], hashComment: true, block: ['<#', '#>'], quotes: '\'"' },
  bash: { kw: words('if then else elif fi for while until do done case esac in function select time return exit export local readonly unset echo cd source alias'), lineComments: [], hashComment: true, quotes: '\'"' },
  rust: { kw: words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'), lineComments: ['//'], block: ['/*', '*/'], quotes: '"' },
  go: { kw: words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil'), lineComments: ['//'], block: ['/*', '*/'], quotes: '"`' },
};

const OP_CHARS = '+-*/%=<>!&|^~?:;,.()[]{}@\\';
const MAX_TOKENIZE_CHARS = 10_000;

const isIdentStart = (c: string): boolean => /[A-Za-z_$\u0080-￿]/.test(c);
const isIdentPart = (c: string): boolean => /[A-Za-z0-9_$\u0080-￿]/.test(c);

function pushToken(out: { kind: CodeTokenKind; text: string }[], kind: CodeTokenKind, text: string): void {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) last.text += text;
  else out.push({ kind, text });
}

function scanString(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const c = line[i]!;
    if (c === '\\') i += 2;
    else if (c === quote) return i + 1;
    else i += 1;
  }
  return line.length;
}

function nextNonSpace(line: string, from: number): string {
  let i = from;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
  return line[i] ?? '';
}

function tokenizeMarkup(line: string, spec: LangSpec): CodeToken[] {
  const out: { kind: CodeTokenKind; text: string }[] = [];
  let i = 0;
  while (i < line.length) {
    if (spec.block && line.startsWith(spec.block[0], i)) {
      const end = line.indexOf(spec.block[1], i + spec.block[0].length);
      const stop = end < 0 ? line.length : end + spec.block[1].length;
      pushToken(out, 'comment', line.slice(i, stop));
      i = stop;
      continue;
    }
    if (line[i] === '<' && /[A-Za-z/!?]/.test(line[i + 1] ?? '')) {
      let j = i + 1;
      if (line[j] === '/' || line[j] === '!' || line[j] === '?') j += 1;
      pushToken(out, 'op', line.slice(i, j));
      const nameStart = j;
      while (j < line.length && /[\w:.-]/.test(line[j]!)) j += 1;
      pushToken(out, 'kw', line.slice(nameStart, j));
      // 태그 내부: 속성/값/닫힘
      while (j < line.length && line[j] !== '>') {
        const c = line[j]!;
        if (c === '"' || c === '\'') {
          const stop = scanString(line, j, c);
          pushToken(out, 'str', line.slice(j, stop));
          j = stop;
        } else if (/[\w:.-]/.test(c)) {
          const s = j;
          while (j < line.length && /[\w:.-]/.test(line[j]!)) j += 1;
          pushToken(out, 'key', line.slice(s, j));
        } else if (c === '=' || c === '/' || c === '?') {
          pushToken(out, 'op', c);
          j += 1;
        } else {
          pushToken(out, 'plain', c);
          j += 1;
        }
      }
      if (j < line.length) {
        pushToken(out, 'op', '>');
        j += 1;
      }
      i = j;
      continue;
    }
    pushToken(out, 'plain', line[i]!);
    i += 1;
  }
  return out;
}

/** 한 줄을 토큰으로 분해한다. 토큰 text를 이어 붙이면 입력 줄과 정확히 같다(무손실). */
export function tokenizeCodeLine(line: string, lang: CodeLanguage): readonly CodeToken[] {
  if (line === '') return [];
  if (lang === 'plain') return [{ kind: 'plain', text: line }];
  const head = line.length > MAX_TOKENIZE_CHARS ? line.slice(0, MAX_TOKENIZE_CHARS) : line;
  const tail = line.length > MAX_TOKENIZE_CHARS ? line.slice(MAX_TOKENIZE_CHARS) : '';
  const spec = SPECS[lang];
  const out: { kind: CodeTokenKind; text: string }[] = [];
  if (lang === 'html' || lang === 'xml') {
    for (const t of tokenizeMarkup(head, spec)) pushToken(out, t.kind, t.text);
    pushToken(out, 'plain', tail);
    return out;
  }

  let i = 0;
  while (i < head.length) {
    const c = head[i]!;
    const startsBlock = spec.block !== undefined && head.startsWith(spec.block[0], i);
    // 주석
    const isLine = spec.lineComments.some((m) => head.startsWith(m, i));
    const isHash = spec.hashComment === true && c === '#' && !startsBlock && (i === 0 || /\s/.test(head[i - 1]!));
    if (isLine || isHash) {
      pushToken(out, 'comment', head.slice(i));
      break;
    }
    if (startsBlock && spec.block) {
      const end = head.indexOf(spec.block[1], i + spec.block[0].length);
      const stop = end < 0 ? head.length : end + spec.block[1].length;
      pushToken(out, 'comment', head.slice(i, stop));
      i = stop;
      continue;
    }
    // 문자열
    if (spec.quotes.includes(c)) {
      const stop = scanString(head, i, c);
      const isKey = (spec.keyMode === 'json' || spec.keyMode === 'yaml') && nextNonSpace(head, stop) === ':';
      pushToken(out, isKey ? 'key' : 'str', head.slice(i, stop));
      i = stop;
      continue;
    }
    // 숫자(단어 시작에서만; 식별자 안의 숫자는 식별자 스캔이 소비)
    if (/[0-9]/.test(c)) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?[A-Za-z%]*)/.exec(head.slice(i, i + 64));
      const len = Math.max(1, m ? m[0].length : 1);
      pushToken(out, 'num', head.slice(i, i + len));
      i += len;
      continue;
    }
    // 식별자 / 키워드 / 키
    if (isIdentStart(c) || (spec.keyMode === 'css' && c === '-' && isIdentStart(head[i + 1] ?? ''))) {
      let j = i + 1;
      const hyphenOk = spec.keyMode === 'css' || spec.keyMode === 'yaml';
      while (j < head.length && (isIdentPart(head[j]!) || (hyphenOk && head[j] === '-') || (spec.keyMode === 'yaml' && (head[j] === '.' || head[j] === '/')))) j += 1;
      const word = head.slice(i, j);
      let kind: CodeTokenKind = 'plain';
      if (spec.keyMode === 'yaml' && head[j] === ':' && (head[j + 1] === undefined || head[j + 1] === ' ')) kind = 'key';
      else if (spec.keyMode === 'css' && /^\s*:(?!:)(?:\s|$)/.test(head.slice(j, j + 8))) kind = 'key';
      else if (spec.kw.has(spec.ci ? word.toLowerCase() : word)) kind = 'kw';
      pushToken(out, kind, word);
      i = j;
      continue;
    }
    if (OP_CHARS.includes(c)) {
      pushToken(out, 'op', c);
      i += 1;
      continue;
    }
    pushToken(out, 'plain', c);
    i += 1;
  }
  pushToken(out, 'plain', tail);
  return out;
}
