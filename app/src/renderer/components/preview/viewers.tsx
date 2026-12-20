/**
 * C-06 내장 뷰어 등록(12종): 렌더러가 바이트로 그리는 image(.svg 포함) · markdown · model3d · code · spreadsheet · document · diagram,
 * 그리고 Chromium 도킹 자리표시 web · pdf · video · audio · text.
 * 각 뷰어는 mount(host)에서 별도 React 루트를 만들고, dispose()에서 해제한다(여러 번 불러도 안전).
 * 도킹 5종의 실제 화면은 메인 프로세스 `WebContentsView`이며 `PreviewPane`이 직접 제어한다(<webview> 태그 미사용).
 */

import { useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { PreviewOfficeParseResponse } from '../../../../contracts/ipc-channels';
import type { PreviewKind, PreviewMountHandle, PreviewPayload, PreviewRegistry, PreviewViewer } from '../../../../contracts/preview-viewer';
import { sniffModelFormat } from '../../logic/model3d';
import { renderMermaidToSvg } from '../../preview/mermaid-svg';
import { detectCodeLanguage, parseDelimitedTable, parseUnifiedDiff, tokenizeCodeLine, type CodeTokenKind as ParsedTokenKind } from '../../preview/parsers';
import { createPreviewRegistry, isSafeImageMime, kindMatcher, previewKindLabel } from '../../preview/registry';
import { MarkdownView } from '../common/MarkdownView';
import { Model3DView } from './Model3DView';
import {
  CodeDiffView,
  DocxReaderView,
  isSafeSanitizedSvg,
  SpreadsheetTableView,
  SvgMermaidView,
  type CodeLine,
  type CodeTokenKind,
  type DiffLine,
  type DocxBlock,
  type SpreadsheetSheet,
} from './RichFileViewers';

function bytesToBase64(data: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < data.length; i += step) bin += String.fromCharCode(...data.subarray(i, i + step));
  return btoa(bin);
}

/** `.xlsx`/`.docx`는 메인이 파싱한 구조화 JSON을 이 MIME의 바이트로 감싸 C-06 payload로 전달한다(계약 타입 불변). */
export const OFFICE_JSON_MIME = 'application/x-ai-stro-office+json';

type OfficeOk = Extract<PreviewOfficeParseResponse, { readonly ok: true }>;

/** `preview:parse-office` 성공 응답 → 뷰어 payload. */
export function officePayload(result: OfficeOk): PreviewPayload {
  return { type: 'bytes', data: new TextEncoder().encode(JSON.stringify(result)), mime: OFFICE_JSON_MIME };
}

function mimeBase(mime: string): string {
  return (mime.split(';')[0] ?? '').trim().toLowerCase();
}

/** 코드·표·다이어그램은 경로 없이 바이트만 받으므로 확장자를 MIME 매개변수(`;ext=ts`)로 실어 보낸다. 이미지 계열에는 쓰지 않는다. */
export function withExtHint(payload: PreviewPayload, filePath: string): PreviewPayload {
  if (payload.type !== 'bytes') return payload;
  if (mimeBase(payload.mime).startsWith('image/')) return payload;
  const dot = filePath.lastIndexOf('.');
  const ext = dot < 0 ? '' : filePath.slice(dot + 1).toLowerCase();
  if (!/^[a-z0-9]{1,12}$/.test(ext)) return payload;
  return { ...payload, mime: `${payload.mime};ext=${ext}` };
}

function mimeExt(mime: string): string {
  const m = /;\s*ext=([a-z0-9]+)/i.exec(mime);
  return m ? (m[1] ?? '').toLowerCase() : '';
}

function decodeText(payload: PreviewPayload): string | null {
  return payload.type === 'bytes' ? new TextDecoder().decode(payload.data) : null;
}

function Unsupported({ text }: { readonly text: string }) {
  return (
    <div className="viewer">
      <div className="slot">{text}</div>
    </div>
  );
}

const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;

function ImageViewer({ payload }: { readonly payload: PreviewPayload }) {
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const src = useMemo(() => {
    if (payload.type !== 'bytes') return null;
    const base = mimeBase(payload.mime);
    return isSafeImageMime(base) ? `data:${base};base64,${bytesToBase64(payload.data)}` : null;
  }, [payload]);
  if (payload.type === 'bytes' && src === null) return <Unsupported text={`허용되지 않은 이미지 형식입니다(${payload.mime || 'MIME 없음'}).`} />;
  if (src === null) return <Unsupported text="이미지는 메인 프로세스가 읽어 준 바이트로만 표시합니다(로컬 바이트 읽기 전용)." />;
  const idx = zoom === 'fit' ? ZOOMS.indexOf(1) : ZOOMS.findIndex((z) => z >= zoom);
  const step = (d: number) => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (idx < 0 ? 3 : idx) + d))] ?? 1);
  return (
    <div className="viewer">
      <div className="viewer-tools">
        <span className="pill tone-accent">이미지</span>
        <span className="muted grow">RGBA 투명 영역은 체커보드로 보입니다</span>
        <button type="button" className="btn btn-sm" aria-label="축소" onClick={() => step(-1)}>
          −
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setZoom(zoom === 'fit' ? 1 : 'fit')}>
          {zoom === 'fit' ? '맞춤' : `${Math.round(zoom * 100)}%`}
        </button>
        <button type="button" className="btn btn-sm" aria-label="확대" onClick={() => step(1)}>
          +
        </button>
      </div>
      <div className="viewer-body checker">
        <img
          src={src}
          alt="산출물 이미지 미리보기"
          draggable={false}
          className={zoom === 'fit' ? 'zoom-fit' : `zoom-${Math.round(zoom * 100)}`}
        />
      </div>
    </div>
  );
}

function MarkdownViewer({ payload }: { readonly payload: PreviewPayload }) {
  const [showSource, setShowSource] = useState(false);
  const text = useMemo(() => (payload.type === 'bytes' ? new TextDecoder().decode(payload.data) : null), [payload]);
  if (text === null) return <Unsupported text="마크다운은 바이트로만 읽습니다." />;
  return (
    <div className="viewer">
      <div className="viewer-tools">
        <span className="pill tone-accent">Markdown</span>
        <span className="muted grow">원시 HTML은 실행하지 않고 글자로 표시합니다</span>
        <div className="seg" role="group" aria-label="마크다운 보기">
          <button type="button" className={showSource ? '' : 'active'} onClick={() => setShowSource(false)}>
            렌더링
          </button>
          <button type="button" className={showSource ? 'active' : ''} onClick={() => setShowSource(true)}>
            원본
          </button>
        </div>
      </div>
      <div className="viewer-body">{showSource ? <pre className="md-source">{text}</pre> : <MarkdownView source={text} />}</div>
    </div>
  );
}

/**
 * TASK-162: web·pdf·video·audio·text는 메인 프로세스의 Electron 내장 Chromium `WebContentsView`가 이 칸 위에 도킹해 그린다
 * (`PreviewPane`이 `preview:show-view`/`set-bounds`/`close-view`로 제어, `<webview>` 태그 미사용). 레지스트리에는 뷰어 자리표시로만 등록되고,
 * 앱 밖(데모)에서 이 뷰어가 직접 mount되면 이 안내만 보인다.
 */
function NativeSlot({ kind }: { readonly kind: PreviewKind }) {
  return (
    <div className="viewer">
      <div className="viewer-body">
        <div className="slot" data-host-slot={kind}>
          <strong>{previewKindLabel(kind)}는 앱의 내장 Chromium 뷰로 표시됩니다.</strong>
          <span className="muted">앱 밖(데모)에서는 이 칸에 붙지 않습니다. 앱에서 열면 이 영역에 바로 보입니다.</span>
        </div>
      </div>
    </div>
  );
}

/** `.svg`: `<img>` data URL로만 표시(스크립트 실행 불가). 확대/축소/초기화는 SvgMermaidView가 맡는다. */
function SvgImageViewer({ payload }: { readonly payload: PreviewPayload }) {
  const imageUrl = useMemo(() => {
    if (payload.type !== 'bytes') return null;
    const base = mimeBase(payload.mime);
    return isSafeImageMime(base) ? `data:image/svg+xml;base64,${bytesToBase64(payload.data)}` : null;
  }, [payload]);
  if (imageUrl === null) return <Unsupported text="SVG는 메인 프로세스가 읽어 준 바이트로만 표시합니다." />;
  return <SvgMermaidView kind="svg" title="SVG 이미지" imageUrl={imageUrl} />;
}

const CODE_MAX_LINES = 20_000;

const TOKEN_KIND: Readonly<Record<ParsedTokenKind, CodeTokenKind>> = {
  plain: 'plain',
  kw: 'keyword',
  key: 'keyword',
  str: 'string',
  num: 'number',
  comment: 'comment',
  op: 'punctuation',
};

function looksLikeDiff(text: string): boolean {
  return /^(diff --git |--- .+\n\+\+\+ |@@ -\d)/m.test(text.slice(0, 8192));
}

/** `.ts/.py/...` 코드는 줄번호·구문 하이라이트·검색, `.diff/.patch`는 Diff 모드. */
function CodeViewer({ payload }: { readonly payload: PreviewPayload }) {
  const view = useMemo(() => {
    const text = decodeText(payload);
    if (text === null || payload.type !== 'bytes') return null;
    const ext = mimeExt(payload.mime);
    const base = mimeBase(payload.mime);
    const diffMode = ext === 'diff' || ext === 'patch' || base.includes('diff') || (ext === '' && looksLikeDiff(text));
    if (diffMode) {
      const parsed = parseUnifiedDiff(text);
      const diffLines: DiffLine[] = parsed.lines.map((l) => ({ kind: l.kind, text: l.text, oldLine: l.oldLine ?? undefined, newLine: l.newLine ?? undefined }));
      const title = `${parsed.files.length > 0 ? parsed.files.join(', ') : 'Diff'} (+${parsed.additions} −${parsed.deletions}${parsed.truncated ? ' · 일부만 표시' : ''})`;
      return { diffLines, title, language: 'diff', codeLines: undefined };
    }
    const language = detectCodeLanguage(`file.${ext}`);
    const raw = text.split(/\r?\n/);
    if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
    const clipped = raw.length > CODE_MAX_LINES;
    const codeLines: CodeLine[] = raw.slice(0, CODE_MAX_LINES).map((line) => ({
      tokens: tokenizeCodeLine(line, language).map((t) => ({ text: t.text, kind: TOKEN_KIND[t.kind] })),
    }));
    return { codeLines, title: clipped ? `앞 ${CODE_MAX_LINES.toLocaleString('ko-KR')}줄만 표시` : undefined, language, diffLines: undefined };
  }, [payload]);
  if (view === null) return <Unsupported text="코드는 바이트로만 읽습니다." />;
  return view.diffLines !== undefined ? (
    <CodeDiffView kind="diff" language={view.language} title={view.title} diffLines={view.diffLines} />
  ) : (
    <CodeDiffView kind="code" language={view.language} title={view.title} codeLines={view.codeLines} />
  );
}

interface OfficeJson {
  readonly kind?: unknown;
  readonly sheets?: unknown;
  readonly blocks?: unknown;
}

function parseOfficePayload(payload: PreviewPayload): OfficeJson | null {
  if (payload.type !== 'bytes' || mimeBase(payload.mime) !== OFFICE_JSON_MIME) return null;
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(payload.data));
    return typeof json === 'object' && json !== null ? (json as OfficeJson) : null;
  } catch {
    return null;
  }
}

function SpreadsheetViewer({ payload }: { readonly payload: PreviewPayload }) {
  const sheets = useMemo((): SpreadsheetSheet[] | null => {
    const office = parseOfficePayload(payload);
    if (office !== null) {
      if (office.kind !== 'xlsx' || !Array.isArray(office.sheets)) return null;
      return (office.sheets as SpreadsheetSheet[]).filter((s) => typeof s === 'object' && s !== null && Array.isArray(s.rows));
    }
    const text = decodeText(payload);
    if (text === null || payload.type !== 'bytes') return null;
    const table = parseDelimitedTable(text, mimeExt(payload.mime));
    return [{ name: table.delimiter === '\t' ? 'TSV' : 'CSV', rows: table.rows, truncated: table.truncated }];
  }, [payload]);
  if (sheets === null) return <Unsupported text="표를 읽지 못했습니다. 이 파일은 외부 앱에서 열어 주세요." />;
  return <SpreadsheetTableView title="표·시트" sheets={sheets} />;
}

function DocumentViewer({ payload }: { readonly payload: PreviewPayload }) {
  const blocks = useMemo((): DocxBlock[] | null => {
    const office = parseOfficePayload(payload);
    if (office === null || office.kind !== 'docx' || !Array.isArray(office.blocks)) return null;
    return office.blocks as DocxBlock[];
  }, [payload]);
  if (blocks === null) return <Unsupported text="문서를 읽지 못했습니다. 이 파일은 외부 앱에서 열어 주세요." />;
  return <DocxReaderView title="DOCX 문서" blocks={blocks} />;
}

/** `.mmd`: 오프라인 렌더러가 만든 정화 SVG를 `<img>` data URL로만 표시한다(인라인 SVG·innerHTML 금지). 미지원이면 원문 폴백. */
function DiagramViewer({ payload }: { readonly payload: PreviewPayload }) {
  const view = useMemo(() => {
    const source = decodeText(payload);
    if (source === null) return null;
    const result = renderMermaidToSvg(source);
    if (result.ok && isSafeSanitizedSvg(result.svg)) return { source, sanitizedSvg: result.svg, reason: null };
    return { source, sanitizedSvg: null, reason: result.ok ? '안전하지 않은 SVG가 만들어져 표시하지 않았습니다' : result.reason };
  }, [payload]);
  if (view === null) return <Unsupported text="다이어그램은 바이트로만 읽습니다." />;
  return (
    <SvgMermaidView
      kind="mmd"
      title="Mermaid 다이어그램"
      source={view.source}
      sanitizedSvg={view.sanitizedSvg}
      unsupportedReason={view.reason}
    />
  );
}

function Model3DViewer({ payload }: { readonly payload: PreviewPayload }) {
  if (payload.type !== 'bytes') return <Unsupported text="3D 모델은 바이트로만 읽습니다." />;
  const format = sniffModelFormat(payload.data, payload.mime);
  if (format === null) return <Unsupported text="3D 형식을 판별하지 못했습니다(.glb/.gltf/.obj/.stl)." />;
  return <Model3DView data={payload.data} format={format} />;
}

function reactViewer(id: string, kind: PreviewKind, displayName: string, render: (p: PreviewPayload) => ReactNode): PreviewViewer<HTMLElement> {
  return {
    id,
    kind,
    displayName,
    priority: 10,
    matches: kindMatcher(kind),
    mount(host, payload): PreviewMountHandle {
      // 같은 host에 곧바로 다시 mount돼도 루트가 겹치지 않도록 mount마다 새 자식 요소에 루트를 만든다.
      const container = document.createElement('div');
      container.className = 'viewer-root';
      host.appendChild(container);
      const root = createRoot(container);
      root.render(render(payload));
      let disposed = false;
      return {
        dispose() {
          if (disposed) return;
          disposed = true;
          // 다른 루트의 커밋 중 동기 unmount 경고를 피하려고 한 틱 미룬 뒤 자식 요소를 제거한다.
          queueMicrotask(() => {
            root.unmount();
            container.remove();
          });
        },
        reload(next) {
          if (!disposed) root.render(render(next));
        },
      };
    },
  };
}

export function createBuiltinRegistry(): PreviewRegistry<HTMLElement> {
  const reg = createPreviewRegistry<HTMLElement>();
  reg.register(
    reactViewer('builtin-image', 'image', '이미지(체커보드·확대)', (p) =>
      p.type === 'bytes' && mimeBase(p.mime) === 'image/svg+xml' ? <SvgImageViewer payload={p} /> : <ImageViewer payload={p} />,
    ),
  );
  reg.register(reactViewer('builtin-markdown', 'markdown', '마크다운(안전 렌더)', (p) => <MarkdownViewer payload={p} />));
  reg.register(reactViewer('builtin-pdf-slot', 'pdf', 'PDF(Chromium 도킹)', () => <NativeSlot kind="pdf" />));
  reg.register(reactViewer('builtin-web-slot', 'web', 'WEB(Chromium 도킹)', () => <NativeSlot kind="web" />));
  reg.register(reactViewer('builtin-model3d', 'model3d', '3D(WebGL 경량)', (p) => <Model3DViewer payload={p} />));
  reg.register(reactViewer('builtin-video-slot', 'video', '동영상(Chromium 도킹)', () => <NativeSlot kind="video" />));
  reg.register(reactViewer('builtin-audio-slot', 'audio', '오디오(Chromium 도킹)', () => <NativeSlot kind="audio" />));
  reg.register(reactViewer('builtin-text-slot', 'text', '텍스트(Chromium 도킹)', () => <NativeSlot kind="text" />));
  reg.register(reactViewer('builtin-code', 'code', '코드·Diff', (p) => <CodeViewer payload={p} />));
  reg.register(reactViewer('builtin-spreadsheet', 'spreadsheet', '표·시트(CSV/XLSX)', (p) => <SpreadsheetViewer payload={p} />));
  reg.register(reactViewer('builtin-document', 'document', '문서(DOCX)', (p) => <DocumentViewer payload={p} />));
  reg.register(reactViewer('builtin-diagram', 'diagram', '다이어그램(Mermaid)', (p) => <DiagramViewer payload={p} />));
  return reg;
}
