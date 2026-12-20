/**
 * TASK-282 · REQ-2 — v1.6.0 신규 프리뷰어 4종 (독립 props 기반 · `Q-289:1` · `DEC-457`).
 *
 * Wave 1 격리 원칙:
 * - `main/` 런타임 모듈과 `renderer/preview/parsers.ts`(병렬 TASK-279)를 import 하지 않는다.
 * - 모든 데이터는 props로만 받으며, Wave 2에서 파서 산출물을 그대로 꽂아 연결한다.
 * - DEC-33: JSX 인라인 `style=` 0건 · 클래스는 `v16-*` 접두(`styles/v16-features.css`).
 * - C-06: `.svg`는 `<img>`로만 표시하며 인라인 `<svg>` 주입·`dangerouslySetInnerHTML`을 쓰지 않는다.
 */

import { useMemo, useState } from 'react';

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
  const rawText = (isDiff ? diffTexts : codeTexts).join('\n');

  const q = query.trim().toLowerCase();
  const visibleCode = (codeLines ?? []).map((line, index) => ({ line, index })).filter(({ line, index }) => (q === '' ? true : (codeTexts[index] ?? codeLineText(line)).toLowerCase().includes(q)));
  const visibleDiff = (diffLines ?? []).map((line, index) => ({ line, index })).filter(({ line }) => (q === '' ? true : line.text.toLowerCase().includes(q)));

  const total = isDiff ? (diffLines?.length ?? 0) : (codeLines?.length ?? 0);
  const shown = isDiff ? visibleDiff.length : visibleCode.length;
  const badge = language ?? (isDiff ? 'diff' : 'text');

  const copy = () => {
    onCopy?.(rawText);
    setCopied(true);
    try {
      void navigator.clipboard?.writeText(rawText).catch(() => undefined);
    } catch {
      /* SSR·권한 거부 시 무시 */
    }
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
        <pre className="v16-code-body">
          <code>
            {isDiff
              ? visibleDiff.map(({ line, index }) => (
                  <span key={index} className={`v16-code-line v16-diff-line v16-diff-line--${line.kind}`} data-kind={line.kind}>
                    <span className="v16-line-no">{line.oldLine ?? ''}</span>
                    <span className="v16-line-no">{line.newLine ?? ''}</span>
                    <span className="v16-diff-sign">{DIFF_PREFIX[line.kind]}</span>
                    <span className="v16-code-text">{line.text}</span>
                  </span>
                ))
              : visibleCode.map(({ line, index }) => (
                  <span key={index} className="v16-code-line">
                    <span className="v16-line-no">{line.lineNumber ?? index + 1}</span>
                    <span className="v16-code-text">
                      {line.tokens.length === 0
                        ? ' '
                        : line.tokens.map((token, ti) => (
                            <span key={ti} className={`v16-tok v16-tok--${token.kind ?? 'plain'}`}>
                              {token.text}
                            </span>
                          ))}
                    </span>
                  </span>
                ))}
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

export function SpreadsheetTableView({ title, sheets }: SpreadsheetTableViewProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState | null>(null);

  if (sheets.length === 0) {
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

  const safeIndex = activeIndex >= 0 && activeIndex < sheets.length ? activeIndex : 0;
  const sheet = sheets[safeIndex]!;
  const rows = sheet.rows;
  const header = rows[0] ?? [];
  const bodyAll = rows.slice(1);
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const colIndexes = Array.from({ length: Math.max(colCount, header.length) }, (_, i) => i);

  const q = query.trim().toLowerCase();
  const filteredRaw = q === '' ? bodyAll : bodyAll.filter((row) => row.some((cell) => cellText(cell).toLowerCase().includes(q)));
  const filtered = filteredRaw.map((row, index) => ({ row, index }));
  const sorted = sort === null ? filtered : [...filtered].sort((a, b) => {
    const diff = compareCells(a.row[sort.col], b.row[sort.col]);
    return sort.dir === 'asc' ? diff : -diff;
  });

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
        <div className="v16-table-scroll">
          <table className="v16-sheet-table">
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
              {sorted.map(({ row, index }) => (
                <tr key={index}>
                  {colIndexes.map((col) => (
                    <td key={col}>{cellText(row[col])}</td>
                  ))}
                </tr>
              ))}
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
  if (block.kind === 'heading') {
    const level = Math.min(3, Math.max(1, Math.trunc(block.level ?? 1)));
    const cls = `v16-doc-heading v16-doc-heading--h${level}`;
    if (level === 1) return <h2 className={cls}>{block.text}</h2>;
    if (level === 2) return <h3 className={cls}>{block.text}</h3>;
    return <h4 className={cls}>{block.text}</h4>;
  }
  if (block.kind === 'paragraph') return <p className="v16-doc-paragraph">{block.text}</p>;
  const [head, ...rest] = block.rows;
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
  return (
    <section className="v16-viewer v16-docx-view" aria-label={title ?? 'DOCX 문서 뷰어'}>
      <header className="v16-toolbar">
        {title && <strong className="v16-viewer-title">{title}</strong>}
        <span className="v16-badge v16-badge--lang">DOCX</span>
        <span className="v16-count">{blocks.length}개 블록</span>
      </header>
      {blocks.length === 0 ? (
        <p className="v16-empty">문서에 표시할 내용이 없습니다(빈 문서이거나 읽을 수 있는 블록이 없습니다).</p>
      ) : (
        <article className="v16-doc-body">
          {blocks.map((block, index) => (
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
  /<\s*(script|iframe|object|embed|foreignObject|animate|animateTransform|set|link|meta)\b/i,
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
