/**
 * v1.6.0 프리뷰어 — `.xlsx` / `.docx` 0-의존성 파서(Node `node:zlib` 전용, 메인 프로세스).
 * - 표준 ZIP(Central Directory) 직접 해제: Stored(0) + Deflate(8). 외부 npm 0개.
 * - Zip-bomb 방어: 엔트리 수·엔트리당 해제 크기·전체 합계 상한, 경로 탐색(`../`) 거부, 손상 입력은 예외 대신 오류 객체.
 * - XML은 정규식 토크나이저로 필요한 요소만 읽는다(DOM 파서·eval 없음). 엔티티는 1회 패스로 정확 디코딩.
 */
import { inflateRawSync } from 'node:zlib';

// ───────────────────────────── ZIP ─────────────────────────────

export interface ZipLimits {
  /** 엔트리당 최대 해제 크기(바이트) */
  readonly maxEntryBytes: number;
  /** 해제한 엔트리 전체 합계 상한(바이트) */
  readonly maxTotalBytes: number;
  /** 최대 엔트리 수 */
  readonly maxEntries: number;
  /** 지정하면 true를 반환한 이름만 해제한다(경로 검사는 모든 엔트리에 적용). */
  readonly want?: (name: string) => boolean;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntryBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
  maxEntries: 2000,
};

export type ZipResult =
  | { readonly ok: true; readonly entries: ReadonlyMap<string, Uint8Array> }
  | { readonly ok: false; readonly error: string };

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

export function isUnsafeZipPath(name: string): boolean {
  if (name.length === 0 || name.includes('\0')) return true;
  if (name.startsWith('/') || name.startsWith('\\') || /^[a-zA-Z]:/.test(name)) return true;
  // SEC-DS01: NTFS ADS(`:`)와 끝 점·공백(`[. ]$`)을 명시 거부한다(Windows가 지워 다른 이름으로 읽힌다).
  return name.split(/[\\/]+/).some((seg) => seg === '..' || seg.includes(':') || /[. ]$/.test(seg));
}

function normalizeLimits(limits: ZipLimits): ZipLimits {
  const finitePositive = (value: number, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(Math.min(value, Number.MAX_SAFE_INTEGER)) : fallback;
  return {
    maxEntryBytes: finitePositive(limits.maxEntryBytes, DEFAULT_ZIP_LIMITS.maxEntryBytes),
    maxTotalBytes: finitePositive(limits.maxTotalBytes, DEFAULT_ZIP_LIMITS.maxTotalBytes),
    maxEntries: finitePositive(limits.maxEntries, DEFAULT_ZIP_LIMITS.maxEntries),
    ...(limits.want === undefined ? {} : { want: limits.want }),
  };
}

export function readZipEntries(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipResult {
  try {
    if (!(bytes instanceof Uint8Array)) return fail('ZIP 형식이 아닙니다(바이트 배열 아님)');
    return readZipEntriesUnsafe(bytes, normalizeLimits(limits));
  } catch (e) {
    // inflate 실패·범위 초과 등 모든 손상 경로는 명시 오류로 환원(크래시 금지).
    const msg = e instanceof Error ? e.message : String(e);
    return fail(`ZIP 해제 실패: ${msg.slice(0, 120)}`);
  }
}

function readZipEntriesUnsafe(bytes: Uint8Array, limits: ZipLimits): ZipResult {
  const len = bytes.byteLength;
  if (len < 22) return fail('ZIP 형식이 아닙니다(너무 짧음)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);

  let eocd = -1;
  const lowest = Math.max(0, len - 22 - 0xffff);
  for (let i = len - 22; i >= lowest; i -= 1) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return fail('ZIP 형식이 아닙니다(끝 디렉터리 서명 없음)');

  const total = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return fail('ZIP64는 지원하지 않습니다');
  if (total > limits.maxEntries) return fail(`엔트리 수 상한(${limits.maxEntries}) 초과`);
  if (cdOffset + cdSize > len) return fail('ZIP 중앙 디렉터리 범위가 파일 크기를 벗어났습니다');

  const entries = new Map<string, Uint8Array>();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pos = cdOffset;
  let sum = 0;
  for (let n = 0; n < total; n += 1) {
    if (pos + 46 > len || view.getUint32(pos, true) !== SIG_CEN) return fail('ZIP 중앙 디렉터리 항목이 손상되었습니다');
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const csize = view.getUint32(pos + 20, true);
    const usize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    if (pos + 46 + nameLen > len) return fail('ZIP 항목 이름이 파일 범위를 벗어났습니다');
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    if (pos + 46 + nameLen + extraLen + commentLen > len) return fail('ZIP 중앙 디렉터리 항목이 파일 범위를 벗어났습니다');
    pos += 46 + nameLen + extraLen + commentLen;

    if (isUnsafeZipPath(name)) return fail(`위험한 경로의 엔트리를 거부했습니다: ${name.slice(0, 60)}`);
    if (name.endsWith('/')) continue; // 디렉터리
    if (limits.want && !limits.want(name)) continue;
    if (flags & 1) return fail('암호화된 ZIP 엔트리는 지원하지 않습니다');
    if (csize === 0xffffffff || usize === 0xffffffff) return fail('ZIP64는 지원하지 않습니다');
    if (usize > limits.maxEntryBytes) return fail(`엔트리 해제 크기 상한(${limits.maxEntryBytes}B) 초과: ${name.slice(0, 60)}`);
    if (sum + usize > limits.maxTotalBytes) return fail(`전체 해제 크기 상한(${limits.maxTotalBytes}B) 초과`);

    if (localOffset + 30 > len || view.getUint32(localOffset, true) !== SIG_LOC) return fail('ZIP 로컬 헤더가 손상되었습니다');
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (dataStart + csize > len) return fail('ZIP 엔트리 데이터가 파일 범위를 벗어났습니다');
    const raw = bytes.subarray(dataStart, dataStart + csize);

    let out: Uint8Array;
    if (method === 0) {
      if (csize !== usize) return fail('Stored 엔트리의 크기가 일치하지 않습니다');
      out = raw;
    } else if (method === 8) {
      const inflated = inflateRawSync(raw, { maxOutputLength: Math.max(1, limits.maxEntryBytes) });
      if (inflated.byteLength !== usize) return fail('Deflate 엔트리의 해제 크기가 선언과 다릅니다');
      // 슬라이스 뷰 대신 정확한 크기로 복사해 해제 버퍼 풀(여분 메모리)이 결과에 붙어 남지 않게 한다.
      out = new Uint8Array(inflated);
    } else {
      return fail(`지원하지 않는 압축 방식(${method})`);
    }
    sum += out.byteLength;
    if (sum > limits.maxTotalBytes) return fail(`전체 해제 크기 상한(${limits.maxTotalBytes}B) 초과`);
    entries.set(name, out);
  }
  return { ok: true, entries };
}

// ───────────────────────────── XML 보조 ─────────────────────────────

const utf8 = new TextDecoder('utf-8', { fatal: false });

function entryText(entries: ReadonlyMap<string, Uint8Array>, name: string): string | null {
  const b = entries.get(name);
  if (!b) return null;
  const text = utf8.decode(b);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** XML 엔티티를 1회 패스로 디코딩(`&amp;lt;` → `&lt;`, 이중 디코딩 없음). */
export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, g: string) => {
    switch (g) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return '\'';
      default: {
        const hex = g[1] === 'x';
        const digits = g.slice(hex ? 2 : 1);
        // SEC-DS04: 숫자 엔티티 자릿수 상한(10진 7자리·16진 6자리)을 넘으면 해석하지 않는다.
        if (digits.length > (hex ? 6 : 7)) return '�';
        const cp = hex ? Number.parseInt(digits, 16) : Number.parseInt(digits, 10);
        if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0) return '�';
        return String.fromCodePoint(cp);
      }
    }
  });
}

/** `name="value"` / `name='value'` 속성 맵(이름은 접두사 포함 원형, 값은 엔티티 디코딩됨). */
function parseAttrs(src: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /(?<![\w:.-])([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.set(m[1] ?? '', decodeXmlEntities(m[2] ?? m[3] ?? ''));
  return out;
}

function attrBySuffix(attrs: ReadonlyMap<string, string>, local: string): string | undefined {
  const direct = attrs.get(local);
  if (direct !== undefined) return direct;
  for (const [k, v] of attrs) if (k.endsWith(`:${local}`)) return v;
  return undefined;
}

/** 지정 태그(접두사 포함 이름)의 최상위 요소 `[속성문자열, 내부 XML]` 목록. 같은 태그 중첩은 깊이 추적. */
function topLevel(xml: string, tags: readonly string[]): { tag: string; attrs: string; inner: string }[] {
  const out: { tag: string; attrs: string; inner: string }[] = [];
  const alt = tags.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`<(\\/?)(${alt})(?=[\\s>/])([^<>]{0,8192}?)(\\/?)>`, 'g');
  let depth = 0;
  let start = -1;
  let startTag = '';
  let startAttrs = '';
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const closing = m[1] === '/';
    const selfClosing = m[4] === '/';
    if (!closing) {
      if (selfClosing) {
        if (depth === 0) out.push({ tag: m[2] ?? '', attrs: m[3] ?? '', inner: '' });
        continue;
      }
      if (depth === 0) {
        start = re.lastIndex;
        startTag = m[2] ?? '';
        startAttrs = m[3] ?? '';
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0) out.push({ tag: startTag, attrs: startAttrs, inner: xml.slice(start, m.index) });
    }
  }
  return out;
}

// ───────────────────────────── XLSX ─────────────────────────────

export const XLSX_MAX_SHEETS = 50;
export const XLSX_MAX_ROWS = 5000;
export const XLSX_MAX_COLS = 200;
const XLSX_MAX_CELLS = 200_000;
const XLSX_MAX_TEXT = 10_000_000;

export interface XlsxSheet {
  readonly name: string;
  readonly rows: readonly (readonly string[])[];
  readonly truncated: boolean;
}

export type XlsxParseResult =
  | { readonly ok: true; readonly sheets: readonly XlsxSheet[]; readonly totalSheets: number }
  | { readonly ok: false; readonly error: string };

function colIndex(ref: string): number {
  const m = /^([A-Za-z]+)/.exec(ref);
  if (!m) return -1;
  let n = 0;
  for (const ch of (m[1] ?? '').toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function textRuns(xml: string): string {
  let out = '';
  for (const run of topLevel(xml, ['t', 'rPh'])) {
    if (run.tag === 't') out += decodeXmlEntities(run.inner);
    if (out.length > 100_000) throw new Error('셀 문자열 길이 상한 초과');
  }
  return out;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  let total = 0;
  return topLevel(xml, ['si']).map(({ inner }) => {
    const value = textRuns(inner);
    total += value.length;
    if (total > XLSX_MAX_TEXT) throw new Error('공유 문자열 총길이 상한 초과');
    return value;
  });
}

function parseSheetXml(xml: string, shared: readonly string[],
  budget: { cells: number; text: number },
): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let truncated = false;
  let nextRow = 0;
  for (const row of topLevel(xml, ['row'])) {
    const rAttr = Number.parseInt(parseAttrs(row.attrs).get('r') ?? '', 10);
    const rowIdx = Number.isFinite(rAttr) && rAttr > 0 ? rAttr - 1 : nextRow;
    nextRow = rowIdx + 1;
    if (rowIdx >= XLSX_MAX_ROWS) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    let nextCol = 0;
    for (const cell of topLevel(row.inner, ['c'])) {
      const attrs = parseAttrs(cell.attrs);
      const body = cell.inner;
      const ci = colIndex(attrs.get('r') ?? '');
      const col = ci >= 0 ? ci : nextCol;
      nextCol = col + 1;
      if (col >= XLSX_MAX_COLS) {
        truncated = true;
        continue;
      }
      const t = attrs.get('t') ?? 'n';
      const v = topLevel(body, ['v'])[0];
      let value = '';
      if (t === 'inlineStr') {
        value = textRuns(body);
      } else if (v) {
        const raw = decodeXmlEntities(v.inner);
        if (t === 's') value = shared[Number.parseInt(raw, 10)] ?? '';
        else if (t === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else value = raw;
      }
      budget.cells -= Math.max(1, col + 1 - cells.length);
      budget.text -= value.length;
      if (budget.cells < 0 || budget.text < 0) throw new Error('시트 반환량 상한 초과');
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    while (rows.length < rowIdx) rows.push([]);
    rows[rowIdx] = cells;
  }
  return { rows, truncated };
}

function resolveTarget(target: string): string {
  const parts = (target.startsWith('/') ? target : 'xl/' + target).split('/');
  const stack: string[] = [];
  for (const p of parts) {
    if (p === '..') stack.pop();
    else if (p !== '.' && p !== '') stack.push(p);
  }
  return stack.join('/');
}

export function parseXlsxBuffer(bytes: Uint8Array): XlsxParseResult {
  try {
    const zip = readZipEntries(bytes, {
      ...DEFAULT_ZIP_LIMITS,
      want: (n) => (n.startsWith('xl/') && n.endsWith('.xml')) || n.endsWith('.rels'),
    });
    if (!zip.ok) return zip;
    const wbXml = entryText(zip.entries, 'xl/workbook.xml');
    if (!wbXml) return fail('xl/workbook.xml이 없어 .xlsx로 읽을 수 없습니다');

    const rels = new Map<string, string>();
    const relXml = entryText(zip.entries, 'xl/_rels/workbook.xml.rels');
    if (relXml) {
      const re = /<Relationship\b([^<>]{0,8192}?)\/?>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(relXml)) !== null) {
        const a = parseAttrs(m[1] ?? '');
        const id = a.get('Id');
        const target = a.get('Target');
        if (id && target) rels.set(id, resolveTarget(target));
      }
    }

    const declared: { name: string; path: string | null }[] = [];
    const sheetRe = /<sheet\b([^<>]{0,8192}?)\/?>/g;
    let sm: RegExpExecArray | null;
    let ordinal = 0;
    const targets = new Set<string>();
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      ordinal += 1;
      const a = parseAttrs(sm[1] ?? '');
      const rid = attrBySuffix(a, 'id');
      const path = (rid ? rels.get(rid) : undefined) ?? (zip.entries.has(`xl/worksheets/sheet${ordinal}.xml`) ? `xl/worksheets/sheet${ordinal}.xml` : null);
      if (path !== null) {
        if (targets.has(path)) return fail('동일한 시트 파일을 중복 참조합니다');
        targets.add(path);
      }
      declared.push({ name: a.get('name') ?? `Sheet${ordinal}`, path });
    }
    if (declared.length === 0) return fail('워크북에 시트가 없습니다');

    const shared = parseSharedStrings(entryText(zip.entries, 'xl/sharedStrings.xml'));
    const sheets: XlsxSheet[] = [];
    const budget = { cells: XLSX_MAX_CELLS, text: XLSX_MAX_TEXT };
    for (const d of declared.slice(0, XLSX_MAX_SHEETS)) {
      const xml = d.path ? entryText(zip.entries, d.path) : null;
      if (xml === null) {
        sheets.push({ name: d.name, rows: [], truncated: false });
        continue;
      }
      const parsed = parseSheetXml(xml, shared, budget);
      sheets.push({ name: d.name, rows: parsed.rows, truncated: parsed.truncated });
    }
    return { ok: true, sheets, totalSheets: declared.length };
  } catch {
    return fail("문서 XML을 읽을 수 없거나 처리 상한을 초과했습니다");
  }
}

// ───────────────────────────── DOCX ─────────────────────────────

export const DOCX_MAX_BLOCKS = 5000;
export const DOCX_MAX_TABLE_ROWS = 2000;
export const DOCX_MAX_TABLE_COLS = 100;

export type DocxBlock =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'table'; readonly rows: readonly (readonly string[])[] };

export type DocxParseResult =
  | { readonly ok: true; readonly blocks: readonly DocxBlock[]; readonly truncated: boolean }
  | { readonly ok: false; readonly error: string };

function paragraphText(inner: string): string {
  let out = '';
  for (const run of topLevel(inner, ['w:t', 'w:tab', 'w:br', 'w:cr', 'w:noBreakHyphen'])) {
    if (run.tag === 'w:t') out += decodeXmlEntities(run.inner);
    else if (run.tag === 'w:tab') out += '\t';
    else if (run.tag === 'w:noBreakHyphen') out += '-';
    else out += '\n';
  }
  return out;
}

function headingLevel(styleId: string): 1 | 2 | 3 | 4 | 5 | 6 | null {
  if (/^title$/i.test(styleId)) return 1;
  const m = /^heading\s*([1-6])$/i.exec(styleId);
  return m ? (Number(m[1]) as 1 | 2 | 3 | 4 | 5 | 6) : null;
}

/** 표 셀 안의 문단(중첩 표 포함)을 줄바꿈으로 이은 평문. */
function cellText(inner: string, depth = 0): string {
  if (depth >= 16) throw new Error("표 중첩 깊이 상한 초과");
  const parts = topLevel(inner, ['w:p', 'w:tbl']).map((el) => (el.tag === 'w:p' ? paragraphText(el.inner) : cellText(el.inner, depth + 1)));
  return parts.filter((p) => p.length > 0).join('\n');
}

export function parseDocxBuffer(bytes: Uint8Array): DocxParseResult {
  try {
    const zip = readZipEntries(bytes, { ...DEFAULT_ZIP_LIMITS, want: (n) => n === 'word/document.xml' });
    if (!zip.ok) return zip;
    const xml = entryText(zip.entries, 'word/document.xml');
    if (!xml) return fail('word/document.xml이 없어 .docx로 읽을 수 없습니다');

    const blocks: DocxBlock[] = [];
    let truncated = false;
    for (const el of topLevel(xml, ['w:p', 'w:tbl'])) {
      if (blocks.length >= DOCX_MAX_BLOCKS) {
        truncated = true;
        break;
      }
      if (el.tag === 'w:tbl') {
        const rows: string[][] = [];
        for (const tr of topLevel(el.inner, ['w:tr'])) {
          if (rows.length >= DOCX_MAX_TABLE_ROWS) {
            truncated = true;
            break;
          }
          const cells = topLevel(tr.inner, ['w:tc']).map((tc) => cellText(tc.inner));
          if (cells.length > DOCX_MAX_TABLE_COLS) {
            truncated = true;
            cells.length = DOCX_MAX_TABLE_COLS;
          }
          rows.push(cells);
        }
        blocks.push({ kind: 'table', rows });
        continue;
      }
      const text = paragraphText(el.inner);
      if (text.trim().length === 0) continue;
      const style = /<w:pStyle\b[^<>]{0,8192}?w:val\s*=\s*"([^"]*)"/.exec(el.inner);
      const level = style ? headingLevel(decodeXmlEntities(style[1] ?? '')) : null;
      if (level) {
        blocks.push({ kind: 'heading', level, text });
        continue;
      }
      const numPr = topLevel(el.inner, ['w:numPr'])[0];
      const numId = numPr ? /<w:numId\b[^<>]{0,8192}?w:val\s*=\s*"(\d+)"/.exec(numPr.inner) : null;
      const isList = numId !== null && numId[1] !== '0';
      blocks.push({ kind: 'paragraph', text: isList ? `• ${text}` : text });
    }
    return { ok: true, blocks, truncated };
  } catch {
    return fail("문서 XML을 읽을 수 없거나 처리 상한을 초과했습니다");
  }
}
