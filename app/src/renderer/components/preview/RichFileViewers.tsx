/**
 * TASK-282 · REQ-2 — v1.6.0 신규 프리뷰어 4종 (독립 props 기반 · `Q-289:1` · `DEC-457`).
 *
 * Wave 1 격리 원칙:
 * - `main/` 런타임 모듈과 `renderer/preview/parsers.ts`(병렬 TASK-279)를 import 하지 않는다.
 * - 모든 데이터는 props로만 받으며, Wave 2에서 파서 산출물을 그대로 꽂아 연결한다.
 * - DEC-33: JSX 인라인 `style=` 0건 · 클래스는 `v16-*` 접두(`styles/v16-features.css`).
 * - C-06: `.svg`는 `<img>`로만 표시하며 인라인 `<svg>` 주입·`dangerouslySetInnerHTML`을 쓰지 않는다.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { copyTextToClipboard } from '../../logic/clipboard';

/* ───────────────────────── 0. 긴 목록 윈도잉 (TASK-731 · GM14) ───────────────────────── */

/** 이 줄 수까지는 전부 그린다. */
export const ROW_WINDOW_MIN = 200;
const ROW_OVERSCAN = 20;
/** 스크롤할 때 이 줄 수 단위로만 범위를 바꿔 다시 그리는 횟수를 줄인다. */
const ROW_CHUNK = 10;
/** `.v16-code-body`·`.v16-table-scroll`의 최대 높이. 아직 크기를 잴 수 없을 때의 기본값이다. */
const DEFAULT_VIEWPORT_PX = 480;

/** 화면에 보이는 줄 + 상하 여유분의 범위 `[start, end)`. */
export function rowWindow(count: number, rowHeight: number, scrollTop: number, viewportHeight: number): { readonly start: number; readonly end: number } {
  if (count <= ROW_WINDOW_MIN) return { start: 0, end: count };
  const visible = Math.ceil(viewportHeight / rowHeight);
  const first = Math.min(Math.max(0, Math.floor(scrollTop / rowHeight)), Math.max(0, count - visible));
  return {
    start: Math.floor(Math.max(0, first - ROW_OVERSCAN) / ROW_CHUNK) * ROW_CHUNK,
    end: Math.min(count, Math.ceil((first + visible + ROW_OVERSCAN) / ROW_CHUNK) * ROW_CHUNK),
  };
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * 줄 높이가 같은 긴 목록에서 보이는 줄만 그리게 한다. 안 그린 구간의 높이는 위·아래 여백 요소가 대신한다.
 * 여백은 JSX `style=` 없이 DOM으로 넣는다(DEC-33 · CSP `style-src-attr 'none'`).
 * 줄 높이는 처음 그려진 줄에서 한 번만 잰다(줄마다 다시 재면 범위가 진동할 수 있다).
 * `resetKey`가 바뀌면 스크롤 요소가 새로 만들어진 것으로 보고 다시 맞춘다.
 */
function useRowWindow<S extends HTMLElement, P extends HTMLElement>(count: number, estimatedRowHeight: number, rowSelector: string, resetKey = 0) {
  const scrollRef = useRef<S | null>(null);
  const topRef = useRef<P | null>(null);
  const bottomRef = useRef<P | null>(null);
  const frameRef = useRef<number | null>(null);
  const measuredRef = useRef(false);
  const [rowHeight, setRowHeight] = useState(estimatedRowHeight);
  const [range, setRange] = useState(() => rowWindow(count, estimatedRowHeight, 0, DEFAULT_VIEWPORT_PX));
  const windowed = count > ROW_WINDOW_MIN;
  const end = windowed ? Math.min(range.end, count) : count;
  const start = windowed ? Math.min(range.start, end) : 0;

  const sync = () => {
    const el = scrollRef.current;
    if (!el || !windowed) return;
    let next = rowWindow(count, rowHeight, el.scrollTop, el.clientHeight || DEFAULT_VIEWPORT_PX);
    // 드래그로 고르는 동안에는 이미 그린 줄을 지우지 않는다. 지우면 선택과 복사가 끊긴다.
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) {
      next = { start: Math.min(start, next.start), end: Math.max(end, next.end) };
    }
    if (next.start !== start || next.end !== end) setRange(next);
  };
  const syncRef = useRef(sync);
  syncRef.current = sync;

  useIsomorphicLayoutEffect(() => {
    if (!windowed) return;
    topRef.current?.style.setProperty('height', `${start * rowHeight}px`);
    bottomRef.current?.style.setProperty('height', `${(count - end) * rowHeight}px`);
    const rows = measuredRef.current ? undefined : scrollRef.current?.querySelectorAll<HTMLElement>(rowSelector);
    if (rows && rows.length > 1) {
      const measured = (rows[rows.length - 1]!.offsetTop - rows[0]!.offsetTop) / (rows.length - 1);
      if (measured > 0) {
        measuredRef.current = true;
        if (measured !== rowHeight) {
          setRowHeight(measured);
          return;
        }
      }
    }
    syncRef.current();
  }, [windowed, start, end, count, rowHeight, rowSelector, resetKey]);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  const onScroll = () => {
    if (!windowed) return;
    frameRef.current ??= requestAnimationFrame(() => {
      frameRef.current = null;
      syncRef.current();
    });
  };
  return { scrollRef, topRef, bottomRef, onScroll, windowed, start, end };
}

/** 고정폭 글꼴에서 차지하는 칸 수(한글·한자 등 전각은 2칸, 탭은 8칸). */
function columnsOf(text: string): number {
  let columns = 0;
  for (const ch of text) columns += ch === '\t' ? 8 : ch > '\u1100' ? 2 : 1;
  return columns;
}

/* ───────────────────────── 1. CodeDiffView ───────────────────────── */

export type CodeTokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'punctuation';

export interface CodeToken {
  readonly text: string;
  readonly kind?: CodeTokenKind;
}

/** 코드 토큰 줄 1건. `lineNumber` 생략 시 1부터 순서대로 매긴다. */
export interface CodeLine {
  readonly tokens: readonly CodeToken[];
  readonly lineNumber?: number;
}

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'ctx';

/** 통합 Diff 줄 1건(`parsers.ts`의 DiffLine과 동일 형태의 독립 선언). */
export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldLine?: number;
  readonly newLine?: number;
}

export interface CodeDiffViewProps {
  /** 'code'(기본) 또는 'diff'. `diffLines`가 주어지면 자동으로 diff로 본다. */
  readonly kind?: 'code' | 'diff';
  readonly language?: string;
  readonly title?: string;
  readonly codeLines?: readonly CodeLine[];
  readonly diffLines?: readonly DiffLine[];
  readonly onCopy?: (text: string) => void;
}

const DIFF_PREFIX: Readonly<Record<DiffLineKind, string>> = { meta: '≡', hunk: '@', add: '+', del: '-', ctx: ' ' };

function codeLineText(line: CodeLine): string {
  return line.tokens.map((t) => t.text).join('');
}

export function CodeDiffView(props: CodeDiffViewProps) {
  const { language, title, codeLines, diffLines, onCopy } = props;
  const isDiff = diffLines !== undefined || props.kind === 'diff';
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);

  const codeTexts = useMemo(() => (codeLines ?? []).map(codeLineText), [codeLines]);
  const diffTexts = useMemo(() => (diffLines ?? []).map((l) => l.text), [diffLines]);
  const texts = isDiff ? diffTexts : codeTexts;
  const rawText = useMemo(() => texts.join('\n'), [texts]);

  const q = query.trim().toLowerCase();
  // 검색어가 있으면 원문 줄 번호(index)를 유지한 채 일치하는 줄만 남긴다.
  const visibleIndexes = useMemo(
    () => texts.flatMap((text, index) => (q === '' || text.toLowerCase().includes(q) ? [index] : [])),
    [texts, q],
  );
  const rows = useRowWindow<HTMLPreElement, HTMLSpanElement>(visibleIndexes.length, 20, '.v16-code-line');
  // 그리지 않은 줄까지 포함한 가장 긴 줄의 폭을 유지해 가로 스크롤 위치가 튀지 않게 한다.
  const maxColumns = useMemo(() => (rows.windowed ? texts.reduce((max, text) => Math.max(max, text.length > max / 2 ? columnsOf(text) : 0), 0) : 0), [rows.windowed, texts]);
  useIsomorphicLayoutEffect(() => {
    rows.bottomRef.current?.style.setProperty('display', 'block');
    rows.bottomRef.current?.style.setProperty('min-height', '1px');
    rows.bottomRef.current?.style.setProperty('width', `calc(${maxColumns}ch + 120px)`);
    rows.topRef.current?.style.setProperty('display', 'block');
  }, [rows.windowed, visibleIndexes.length === 0, maxColumns]);

  const total = isDiff ? (diffLines?.length ?? 0) : (codeLines?.length ?? 0);
  const shown = visibleIndexes.length;
  const badge = language ?? (isDiff ? 'diff' : 'text');

  const copy = async () => {
    onCopy?.(rawText);
    setCopied(await copyTextToClipboard(rawText));
  };

  return (
    <section className="v16-viewer v16-code-view" aria-label={title ?? '코드·Diff 뷰어'}>
      <header className="v16-toolbar">
        {title && <strong className="v16-viewer-title">{title}</strong>}
        <span className="v16-badge v16-badge--lang">{badge}</span>
        <span className="v16-toolbar-spacer" />
        <input
          type="search"
          className="v16-search"
          placeholder="줄 검색"
          aria-label="코드·Diff 줄 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="v16-count" data-shown={shown} data-total={total}>
          {shown} / {total}줄
        </span>
        <button type="button" className="v16-btn" onClick={copy} disabled={total === 0}>
          {copied ? '복사됨' : '복사'}
        </button>
      </header>

      {total === 0 ? (
        <p className="v16-empty">표시할 코드나 Diff가 없습니다.</p>
      ) : shown === 0 ? (
        <p className="v16-empty">검색어와 일치하는 줄이 없습니다.</p>
      ) : (
        <pre className="v16-code-body" ref={rows.scrollRef} onScroll={rows.onScroll}>
          <code>
            {rows.windowed && <span ref={rows.topRef} aria-hidden="true" />}
            {visibleIndexes.slice(rows.start, rows.end).map((index) => {
              if (isDiff) {
                const line = diffLines![index]!;
                return (
                  <span key={index} className={`v16-code-line v16-diff-line v16-diff-line--${line.kind}`} data-kind={line.kind}>
                    <span className="v16-line-no">{line.oldLine ?? ''}</span>
                    <span className="v16-line-no">{line.newLine ?? ''}</span>
                    <span className="v16-diff-sign">{DIFF_PREFIX[line.kind]}</span>
                    <span className="v16-code-text">{line.text}</span>
                  </span>
                );
              }
              const line = codeLines![index]!;
              return (
                <span key={index} className="v16-code-line">
                  <span className="v16-line-no">{line.lineNumber ?? index + 1}</span>
                  <span className="v16-code-text">
                    {line.tokens.length === 0
                      ? ' '
                      : line.tokens.map((token, ti) => (
                          <span key={ti} className={`v16-tok v16-tok--${token.kind ?? 'plain'}`}>
                            {token.text}
                          </span>
                        ))}
                  </span>
                </span>
              );
            })}
            {rows.windowed && <span ref={rows.bottomRef} aria-hidden="true" />}
          </code>
        </pre>
      )}
    </section>
  );
}

/* ───────────────────────── 2. SpreadsheetTableView ───────────────────────── */

export type SpreadsheetCell = string | number | boolean | null | undefined;

export interface SpreadsheetSheet {
  readonly name: string;
  readonly rows: readonly (readonly SpreadsheetCell[])[];
  readonly truncated?: boolean;
}

export interface SpreadsheetTableViewProps {
  readonly title?: string;
  readonly sheets: readonly SpreadsheetSheet[];
}

function cellText(cell: SpreadsheetCell): string {
  return cell === null || cell === undefined ? '' : String(cell);
}

function compareCells(a: SpreadsheetCell, b: SpreadsheetCell): number {
  const as = cellText(a).trim();
  const bs = cellText(b).trim();
  if (as !== '' && bs !== '') {
    const an = Number(as);
    const bn = Number(bs);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
  }
  return as.localeCompare(bs, 'ko');
}

interface SortState {
  readonly col: number;
  readonly dir: 'asc' | 'desc';
}

const NO_ROWS: SpreadsheetSheet['rows'] = [];

export function SpreadsheetTableView({ title, sheets }: SpreadsheetTableViewProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState | null>(null);

  const safeIndex = activeIndex >= 0 && activeIndex < sheets.length ? activeIndex : 0;
  const sheet = sheets[safeIndex];
  // TASK-745 (`SEC-GM10`): 시트 rows 및 내부 각 행에 Array.isArray 가드를 적용해 손상된 페이로드 크래시를 차단한다.
  const rawRows = Array.isArray(sheet?.rows) ? sheet.rows : NO_ROWS;
  const rows = useMemo(
    () => rawRows.filter((row): row is readonly SpreadsheetCell[] => Array.isArray(row)),
    [rawRows],
  );
  const header = rows[0] ?? [];
  const colCount = useMemo(() => rows.reduce((max, r) => Math.max(max, r.length), 0), [rows]);
  const colIndexes = Array.from({ length: Math.max(colCount, header.length) }, (_, i) => i);

  const q = query.trim().toLowerCase();
  const sorted = useMemo(() => {
    const body = rows.slice(1);
    const filtered = (q === '' ? body : body.filter((row) => row.some((cell) => cellText(cell).toLowerCase().includes(q)))).map((row, index) => ({ row, index }));
    return sort === null ? filtered : filtered.sort((a, b) => {
      const diff = compareCells(a.row[sort.col], b.row[sort.col]);
      return sort.dir === 'asc' ? diff : -diff;
    });
  }, [rows, q, sort]);
  const view = useRowWindow<HTMLDivElement, HTMLTableCellElement>(sorted.length, 29, 'tbody tr[data-row]', safeIndex);
  // 보이는 행이 바뀌어도 열 폭이 줄었다 늘었다 하지 않게, 지금까지의 최대 폭을 머리글에 남긴다.
  useIsomorphicLayoutEffect(() => {
    if (!view.windowed) return;
    const cells = view.scrollRef.current?.querySelectorAll<HTMLElement>('thead th') ?? [];
    const widths = Array.from(cells, (cell) => cell.offsetWidth);
    cells.forEach((cell, i) => cell.style.setProperty('min-width', `${widths[i]}px`));
    for (const spacer of [view.topRef.current, view.bottomRef.current]) {
      spacer?.style.setProperty('padding', '0');
      spacer?.style.setProperty('border', '0');
    }
  }, [view.windowed, view.start, view.end, rows, safeIndex]);

  if (sheet === undefined) {
    return (
      <section className="v16-viewer v16-sheet-view" aria-label={title ?? '표 뷰어'}>
        {title && (
          <header className="v16-toolbar">
            <strong className="v16-viewer-title">{title}</strong>
          </header>
        )}
        <p className="v16-empty">표시할 시트가 없습니다.</p>
      </section>
    );
  }

  const selectSheet = (index: number) => {
    setActiveIndex(index);
    setSort(null);
    setQuery('');
  };

  const toggleSort = (col: number) => {
    setSort((prev) => (prev !== null && prev.col === col ? { col, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: 'asc' }));
  };

  return (
    <section className="v16-viewer v16-sheet-view" aria-label={title ?? '표 뷰어'}>
      <header className="v16-toolbar">
        {title && <strong className="v16-viewer-title">{title}</strong>}
        <span className="v16-count" data-rows={rows.length} data-cols={colCount}>
          {rows.length}행 × {colCount}열
        </span>
        <span className="v16-toolbar-spacer" />
        <input
          type="search"
          className="v16-search"
          placeholder="행 검색"
          aria-label="시트 행 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </header>

      <div className="v16-sheet-tabs" role="tablist" aria-label="시트 탭">
        {sheets.map((s, index) => (
          <button
            key={`${s.name}-${index}`}
            type="button"
            role="tab"
            aria-selected={index === safeIndex}
            className={`v16-sheet-tab${index === safeIndex ? ' is-active' : ''}`}
            onClick={() => selectSheet(index)}
          >
            {s.name}
          </button>
        ))}
      </div>

      {sheet.truncated && <p className="v16-notice v16-notice--warn">이 시트는 일부 행이 잘려 표시됩니다(전체 행이 아닙니다).</p>}

      {rows.length === 0 ? (
        <p className="v16-empty">이 시트는 비어 있습니다.</p>
      ) : sorted.length === 0 ? (
        <p className="v16-empty">검색어와 일치하는 행이 없습니다.</p>
      ) : (
        <div key={safeIndex} className="v16-table-scroll" ref={view.scrollRef} onScroll={view.onScroll}>
          <table className="v16-sheet-table" aria-rowcount={view.windowed ? sorted.length + 1 : undefined}>
            <thead>
              <tr>
                {colIndexes.map((col) => {
                  const active = sort !== null && sort.col === col;
                  const arrow = active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕';
                  return (
                    <th key={col} scope="col" aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      <button type="button" className="v16-sheet-sort" data-col={col} onClick={() => toggleSort(col)}>
                        <span className="v16-sheet-head-text">{cellText(header[col]) || `열 ${col + 1}`}</span>
                        <span className="v16-sort-arrow">{arrow}</span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {view.windowed && <tr aria-hidden="true"><td ref={view.topRef} colSpan={colIndexes.length} /></tr>}
              {sorted.slice(view.start, view.end).map(({ row, index }, i) => (
                <tr key={index} data-row="" aria-rowindex={view.windowed ? view.start + i + 2 : undefined}>
                  {colIndexes.map((col) => (
                    <td key={col}>{cellText(row[col])}</td>
                  ))}
                </tr>
              ))}
              {view.windowed && <tr aria-hidden="true"><td ref={view.bottomRef} colSpan={colIndexes.length} /></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ───────────────────────── 3. DocxReaderView ───────────────────────── */

export type DocxBlock =
  | { readonly kind: 'heading'; readonly text: string; readonly level?: number }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'table'; readonly rows: readonly (readonly SpreadsheetCell[])[] };

export interface DocxReaderViewProps {
  readonly title?: string;
  readonly blocks: readonly DocxBlock[];
}

function DocxBlockView({ block }: { readonly block: DocxBlock }) {
  if (!block || typeof block !== 'object') return null;
  if (block.kind === 'heading') {
    if (typeof block.text !== 'string') return null;
    const rawLevel = typeof block.level === 'number' && Number.isFinite(block.level) ? block.level : 1;
    const level = Math.min(3, Math.max(1, Math.trunc(rawLevel)));
    const cls = `v16-doc-heading v16-doc-heading--h${level}`;
    if (level === 1) return <h2 className={cls}>{block.text}</h2>;
    if (level === 2) return <h3 className={cls}>{block.text}</h3>;
    return <h4 className={cls}>{block.text}</h4>;
  }
  if (block.kind === 'paragraph') {
    if (typeof block.text !== 'string') return null;
    return <p className="v16-doc-paragraph">{block.text}</p>;
  }
  if (block.kind !== 'table' || !Array.isArray(block.rows)) return null;
  const safeRows = block.rows.filter((row): row is readonly SpreadsheetCell[] => Array.isArray(row));
  if (safeRows.length === 0) return null;
  const [head, ...rest] = safeRows;
  return (
    <div className="v16-doc-table-wrap">
      <table className="v16-doc-table">
        {head && (
          <thead>
            <tr>
              {head.map((cell, ci) => (
                <th key={ci} scope="col">
                  {cellText(cell)}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rest.map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => (
                <td key={ci}>{cellText(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DocxReaderView({ title, blocks }: DocxReaderViewProps) {
  const safeBlocks = useMemo(
    () => (Array.isArray(blocks) ? blocks.filter((b): b is DocxBlock => {
      if (typeof b !== 'object' || b === null) return false;
      if (b.kind === 'heading' || b.kind === 'paragraph') return typeof b.text === 'string';
      if (b.kind === 'table') return Array.isArray(b.rows);
      return false;
    }) : []),
    [blocks],
  );
  return (
    <section className="v16-viewer v16-docx-view" aria-label={title ?? 'DOCX 문서 뷰어'}>
      <header className="v16-toolbar">
        {title && <strong className="v16-viewer-title">{title}</strong>}
        <span className="v16-badge v16-badge--lang">DOCX</span>
        <span className="v16-count">{safeBlocks.length}개 블록</span>
      </header>
      {safeBlocks.length === 0 ? (
        <p className="v16-empty">문서에 표시할 내용이 없습니다(빈 문서이거나 읽을 수 있는 블록이 없습니다).</p>
      ) : (
        <article className="v16-doc-body">
          {safeBlocks.map((block, index) => (
            <DocxBlockView key={index} block={block} />
          ))}
        </article>
      )}
    </section>
  );
}

/* ───────────────────────── 4. SvgMermaidView ───────────────────────── */

export interface SvgMermaidViewProps {
  readonly kind: 'svg' | 'mmd';
  readonly title?: string;
  /** `.svg` 전용: 이미 안전하게 만들어진 표시용 URL(data:image/svg+xml 등). */
  readonly imageUrl?: string;
  /** `.mmd` 전용: 원문 소스. */
  readonly source?: string;
  /** `.mmd` 전용: 파서(TASK-279)가 정화한 SVG 문자열. 없거나 안전하지 않으면 폴백. */
  readonly sanitizedSvg?: string | null;
  /** `.mmd` 전용: 미지원 구문 사유(있으면 폴백 안내에 표시). */
  readonly unsupportedReason?: string | null;
}

/** 50%~300% 확대/축소 단계(인라인 style 없이 `v16-zoom-<백분율>` 클래스로 적용). */
export const SVG_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;

const UNSAFE_SVG = [
  /<\s*(?:[a-z0-9_-]+:)?(script|iframe|object|embed|foreignObject|use|animate|animateTransform|set|link|meta)\b/i,
  /<!(?:ENTITY|DOCTYPE)\b/i,
  /javascript:/i,
  /\son[a-z]+\s*=/i,
];

/** 정화된 SVG 문자열이 `<img>` data URL로 표시해도 안전한지 보수적으로 재확인한다. */
export function isSafeSanitizedSvg(svg: string): boolean {
  const trimmed = svg.trim();
  if (!trimmed.toLowerCase().startsWith('<svg')) return false;
  return !UNSAFE_SVG.some((re) => re.test(trimmed));
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function SvgMermaidView(props: SvgMermaidViewProps) {
  const { kind, title, imageUrl, source, sanitizedSvg, unsupportedReason } = props;
  const [zoomIndex, setZoomIndex] = useState<number>(SVG_ZOOM_STEPS.indexOf(1));
  const [showSource, setShowSource] = useState(false);

  const clampIndex = (i: number) => Math.min(SVG_ZOOM_STEPS.length - 1, Math.max(0, i));
  const zoom = SVG_ZOOM_STEPS[clampIndex(zoomIndex)] ?? 1;
  const zoomPct = Math.round(zoom * 100);

  const safeMermaidSvg = kind === 'mmd' && typeof sanitizedSvg === 'string' && isSafeSanitizedSvg(sanitizedSvg) ? sanitizedSvg : null;

  const renderZoomTools = () => (
    <div className="v16-zoom-tools" role="group" aria-label="확대 축소">
      <button type="button" className="v16-btn" aria-label="축소" onClick={() => setZoomIndex((i) => clampIndex(i - 1))} disabled={zoomIndex <= 0}>
        −
      </button>
      <span className="v16-zoom-value" data-zoom={zoomPct}>
        {zoomPct}%
      </span>
      <button
        type="button"
        className="v16-btn"
        aria-label="확대"
        onClick={() => setZoomIndex((i) => clampIndex(i + 1))}
        disabled={zoomIndex >= SVG_ZOOM_STEPS.length - 1}
      >
        +
      </button>
      <button type="button" className="v16-btn v16-btn--ghost" onClick={() => setZoomIndex(SVG_ZOOM_STEPS.indexOf(1))}>
        100%
      </button>
    </div>
  );

  if (kind === 'svg') {
    return (
      <section className="v16-viewer v16-svg-view" aria-label={title ?? 'SVG 뷰어'}>
        <header className="v16-toolbar">
          {title && <strong className="v16-viewer-title">{title}</strong>}
          <span className="v16-badge v16-badge--lang">SVG</span>
          <span className="v16-toolbar-spacer" />
          {renderZoomTools()}
        </header>
        {imageUrl ? (
          <div className="v16-svg-stage">
            <img src={imageUrl} alt={title || 'SVG 이미지'} className={`v16-svg-img v16-zoom-${zoomPct}`} draggable={false} />
          </div>
        ) : (
          <p className="v16-empty">표시할 SVG 이미지가 없습니다.</p>
        )}
      </section>
    );
  }

  const mermaidSrc = safeMermaidSvg ? svgToDataUrl(safeMermaidSvg) : null;
  return (
    <section className="v16-viewer v16-mermaid-view" aria-label={title ?? 'Mermaid 다이어그램 뷰어'}>
      <header className="v16-toolbar">
        {title && <strong className="v16-viewer-title">{title}</strong>}
        <span className="v16-badge v16-badge--lang">Mermaid</span>
        <span className="v16-toolbar-spacer" />
        {mermaidSrc && renderZoomTools()}
        <button type="button" className="v16-btn v16-btn--ghost" aria-pressed={showSource} onClick={() => setShowSource((v) => !v)}>
          {showSource ? '다이어그램 보기' : '원문 보기'}
        </button>
      </header>

      {showSource || mermaidSrc === null ? (
        <div className="v16-mermaid-fallback" data-fallback={mermaidSrc === null ? 'true' : 'false'}>
          {mermaidSrc === null && (
            <p className="v16-notice v16-notice--warn">
              {unsupportedReason
                ? `지원하지 않는 Mermaid 구문이 포함되어 다이어그램으로 표시할 수 없습니다(${unsupportedReason}). 원문을 확인하세요.`
                : '이 Mermaid 다이어그램은 아직 다이어그램으로 표시할 수 없습니다. 원문을 확인하세요.'}
            </p>
          )}
          <pre className="v16-mmd-source">{source ?? ''}</pre>
        </div>
      ) : (
        <div className="v16-svg-stage">
          <img src={mermaidSrc} alt={title || 'Mermaid 다이어그램'} className={`v16-svg-img v16-zoom-${zoomPct}`} draggable={false} />
        </div>
      )}
    </section>
  );
}
