/**
 * TASK-286 (Q-289:1 · DEC-427 · C-06 1.2.0 · C-02 3.3.0): Wave 2 렌더러 프리뷰어 통합 배선 단위 테스트.
 * - createBuiltinRegistry 12종: code(.ts/.diff) · spreadsheet(.csv/.xlsx) · document(.docx) · diagram(.mmd) · image(.svg)가 실제 RichFileViewers 마크업으로 렌더된다
 * - 인라인 <svg>·dangerouslySetInnerHTML 0건(다이어그램은 base64 <img>)
 * - model3d.ts: 최소 GLB가 삼각형 메시로 연결, 지원 외 입력은 크래시 없이 안내
 * - preview-links.ts: 신규 확장자 링크 · PREVIEW 마커 인식
 * - DEC-33 정적 가드: 수정 TSX에 style= 0건 · HEX 색 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewPayload } from '../../../contracts/preview-viewer';
import { fileSource } from '../../../src/renderer/preview/registry';

const rendered: { current: ReactNode } = { current: null };

vi.mock('react-dom/client', () => ({
  createRoot: () => ({
    render: (node: ReactNode) => {
      rendered.current = node;
    },
    unmount: () => undefined,
  }),
}));

const enc = new TextEncoder();

/** 레지스트리 뷰어를 mount해 렌더된 React 요소를 정적 마크업으로 바꾼다(node 환경이라 createRoot는 위에서 가로챈다). */
async function mountMarkup(path: string, payload: PreviewPayload): Promise<string> {
  const { createBuiltinRegistry } = await import('../../../src/renderer/components/preview/viewers');
  const source = fileSource(path, 1024, null);
  if (!source) throw new Error(`no source for ${path}`);
  const viewer = createBuiltinRegistry().resolve(source);
  if (!viewer) throw new Error(`no viewer for ${path}`);
  rendered.current = null;
  const host = { appendChild: () => undefined } as unknown as HTMLElement;
  viewer.mount(host, payload, { theme: 'nocturne' });
  return renderToStaticMarkup(rendered.current as ReactNode);
}

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({ className: '', remove: () => undefined }) });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function bytes(text: string, mime: string, path: string): Promise<PreviewPayload> {
  const { withExtHint } = await import('../../../src/renderer/components/preview/viewers');
  return withExtHint({ type: 'bytes', data: enc.encode(text), mime }, path);
}

describe('REQ-1 viewers.tsx — 4종 신규 뷰어 + .svg', () => {
  it('.ts 코드는 줄번호·구문 토큰이 있는 CodeDiffView로 렌더된다', async () => {
    const html = await mountMarkup('a.ts', await bytes('const x = 1; // note\n', 'text/plain', 'a.ts'));
    expect(html).toContain('v16-code-view');
    expect(html).toContain('v16-tok--keyword');
    expect(html).toContain('v16-tok--number');
    expect(html).toContain('v16-tok--comment');
    expect(html).not.toContain('준비 중');
  });

  it('.diff는 Diff 모드(추가/삭제 줄·파일 요약)로 렌더된다', async () => {
    const diff = ['--- a/x.txt', '+++ b/x.txt', '@@ -1,2 +1,2 @@', ' same', '-old', '+new', ''].join('\n');
    const html = await mountMarkup('a.diff', await bytes(diff, 'text/x-diff', 'a.diff'));
    expect(html).toContain('v16-diff-line--add');
    expect(html).toContain('v16-diff-line--del');
    expect(html).toContain('x.txt');
  });

  it('.csv/.tsv는 SpreadsheetTableView 표로 렌더된다', async () => {
    const csv = await mountMarkup('a.csv', await bytes('이름,점수\n철수,90\n영희,85\n', 'text/csv', 'a.csv'));
    expect(csv).toContain('v16-sheet-view');
    expect(csv).toContain('철수');
    const tsv = await mountMarkup('a.tsv', await bytes('a\tb\n1\t2\n', 'text/tab-separated-values', 'a.tsv'));
    expect(tsv).toContain('v16-sheet-table');
  });

  it('.xlsx/.docx는 preview:parse-office 결과(JSON payload)로 시트 탭·문서 블록을 렌더한다', async () => {
    const { officePayload } = await import('../../../src/renderer/components/preview/viewers');
    const xlsx = await mountMarkup(
      'b.xlsx',
      officePayload({ ok: true, kind: 'xlsx', totalSheets: 2, sheets: [{ name: '매출', rows: [['월', '금액'], ['1월', '100']], truncated: false }, { name: '비용', rows: [['항목'], ['임대']], truncated: false }] }),
    );
    expect(xlsx).toContain('매출');
    expect(xlsx).toContain('비용');
    expect(xlsx).toContain('v16-sheet-tab');
    const docx = await mountMarkup(
      'c.docx',
      officePayload({ ok: true, kind: 'docx', truncated: false, blocks: [{ kind: 'heading', level: 1, text: '제목' }, { kind: 'paragraph', text: '본문입니다' }, { kind: 'table', rows: [['가', '나'], ['1', '2']] }] }),
    );
    expect(docx).toContain('v16-docx-view');
    expect(docx).toContain('제목');
    expect(docx).toContain('v16-doc-table');
  });

  it('xlsx 자리에 docx 결과가 오는 등 형식이 어긋나면 크래시 없이 안내만 보인다', async () => {
    const { officePayload } = await import('../../../src/renderer/components/preview/viewers');
    const html = await mountMarkup('b.xlsx', officePayload({ ok: true, kind: 'docx', truncated: false, blocks: [] }));
    expect(html).toContain('표를 읽지 못했습니다');
  });

  it('.mmd는 kind="mmd"로 Mermaid 배지·원문 보기 토글·정화 SVG <img>로 표시한다(인라인 <svg>·dangerouslySetInnerHTML 0건)', async () => {
    const html = await mountMarkup('d.mmd', await bytes('graph TD\n  A[시작] --> B[끝]\n', 'text/plain', 'd.mmd'));
    expect(html).toContain('v16-mermaid-view');
    expect(html).toContain('>Mermaid</span>');
    expect(html).toContain('>원문 보기</button>');
    expect(html).toContain('data:image/svg+xml;charset=utf-8,');
    expect(html).toContain('<img');
    expect(html).not.toMatch(/<svg[\s>]/i);
    expect(html).not.toContain('dangerouslySetInnerHTML');
  });

  it('미지원 Mermaid 구문은 원문 폴백을 보여 준다', async () => {
    const html = await mountMarkup('d.mmd', await bytes('gantt\n  title x\n', 'text/plain', 'd.mmd'));
    expect(html).toContain('v16-mermaid-fallback');
    expect(html).toContain('gantt');
    expect(html).not.toMatch(/<svg[\s>]/i);
  });

  it('.svg(image/svg+xml)는 확대/축소 도구가 있는 <img> 전용 뷰어로 표시한다', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>';
    const html = await mountMarkup('e.svg', { type: 'bytes', data: enc.encode(svg), mime: 'image/svg+xml' });
    expect(html).toContain('v16-svg-view');
    expect(html).toContain('data:image/svg+xml;base64,');
    expect(html).toContain('aria-label="확대"');
    expect(html).not.toMatch(/<svg[\s>]/i);
    expect(html).not.toContain('<script');
  });

  it('PNG는 기존 ImageViewer 경계를 그대로 쓰고 내부 Phase 4C 문구는 없다', async () => {
    const html = await mountMarkup('f.png', { type: 'bytes', data: new Uint8Array([137, 80, 78, 71]), mime: 'image/png' });
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('체커보드');
    const viewersSrc = readFileSync(resolve(__dirname, '../../../src/renderer/components/preview/viewers.tsx'), 'utf8');
    expect(viewersSrc).not.toContain('Phase 4C');
    expect(viewersSrc).toContain('(로컬 바이트 읽기 전용)');
    const paneSrc = readFileSync(resolve(__dirname, '../../../src/renderer/components/preview/PreviewPane.tsx'), 'utf8');
    expect(paneSrc).toContain('aria-label="라이브러리 닫기"');
    expect(paneSrc).not.toContain('aria-label="프리뷰 닫기"');
  });
});

// ───────────────────────── REQ-2: GLB → model3d.ts ─────────────────────────

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

function f32(values: readonly number[]): Buffer {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => b.writeFloatLE(v, i * 4));
  return b;
}

function minimalGlb(): Uint8Array {
  const bin = f32([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
  };
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = Buffer.concat([jsonBytes, Buffer.alloc((4 - (jsonBytes.length % 4)) % 4, 0x20)]);
  const body = Buffer.concat([u32(jsonPad.length), u32(0x4e4f534a), jsonPad, u32(bin.length), u32(0x004e4942), bin]);
  return new Uint8Array(Buffer.concat([u32(0x46546c67), u32(2), u32(12 + body.length), body]));
}

describe('REQ-2 model3d.ts — GLB/GLTF 2.0 기하 연결', () => {
  it('최소 유효 .glb가 삼각형 메시(triangleCount>0, 법선 포함)로 디코딩된다', async () => {
    const { decodeModel } = await import('../../../src/renderer/logic/model3d');
    const decoded = decodeModel('glb', minimalGlb());
    expect(decoded.mesh).not.toBeNull();
    expect(decoded.mesh!.triangleCount).toBe(1);
    expect(decoded.mesh!.normals?.length).toBe(9);
    expect(decoded.failure).toBeUndefined();
    expect(decoded.meta).toContain('삼각형 1개');
  });

  it('.gltf(내장 base64 버퍼)도 같은 경로로 디코딩된다', async () => {
    const { decodeModel } = await import('../../../src/renderer/logic/model3d');
    const bin = f32([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const gltf = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString('base64')}` }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    };
    const decoded = decodeModel('gltf', enc.encode(JSON.stringify(gltf)));
    expect(decoded.mesh?.triangleCount).toBe(1);
  });

  it('지원 외 입력(외부 .bin 참조 · 손상 · 버전 1.x)은 예외 없이 안내(failure)만 돌려준다', async () => {
    const { decodeModel } = await import('../../../src/renderer/logic/model3d');
    const external = decodeModel(
      'gltf',
      enc.encode(JSON.stringify({ asset: { version: '2.0' }, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], buffers: [{ byteLength: 36, uri: 'scene.bin' }], bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }] })),
    );
    expect(external.mesh).toBeNull();
    expect(external.failure).toContain('외부에서 열기');
    const broken = decodeModel('glb', new Uint8Array(24));
    expect(broken.mesh).toBeNull();
    expect(broken.failure).toContain('외부에서 열기');
    const v1 = decodeModel('gltf', enc.encode(JSON.stringify({ asset: { version: '1.0' } })));
    expect(v1.mesh).toBeNull();
    expect(v1.failure).toBeDefined();
  });

  it('Model3DView(서버 렌더)는 실패 시 안내를 보이고 Phase 4C 문구는 더 이상 없다', async () => {
    const { createElement } = await import('react');
    const { Model3DView } = await import('../../../src/renderer/components/preview/Model3DView');
    const bad = renderToStaticMarkup(createElement(Model3DView, { data: new Uint8Array(24), format: 'glb' }));
    expect(bad).toContain('외부에서 열기');
    expect(bad).not.toContain('Phase 4C');
    expect(bad).not.toContain('와이어프레임');
  });
});

// ───────────────────────── REQ-3: preview-links.ts ─────────────────────────

describe('REQ-3 preview-links.ts — 12종 확장자 링크 인식', () => {
  it.each([
    ['out/report.xlsx', 'spreadsheet'],
    ['out/spec.docx', 'document'],
    ['docs/flow.mmd', 'diagram'],
    ['docs/arch.mermaid', 'diagram'],
    ['changes/fix.diff', 'code'],
    ['changes/fix.patch', 'code'],
    ['src/app.ts', 'code'],
    ['src/App.tsx', 'code'],
    ['tools/run.py', 'code'],
    ['data/rows.csv', 'spreadsheet'],
    ['data/rows.tsv', 'spreadsheet'],
    ['model/part.glb', 'model3d'],
    ['img/logo.svg', 'image'],
  ] as const)('%s → %s 링크', async (path, kind) => {
    const { parsePreviewLinks } = await import('../../../src/renderer/logic/preview-links');
    const body = parsePreviewLinks(`산출물은 \`${path}\` 입니다.`);
    expect(body.links.find((l) => l.path === path)?.kind).toBe(kind);
    const marker = parsePreviewLinks(`<!-- PREVIEW: ${path} -->\n완료`);
    expect(marker.links[0]).toMatchObject({ path, kind, automatic: true });
    expect(marker.markdown).not.toContain('PREVIEW:');
  });

  it('마크다운 링크 대상도 인식하고, 위험 경로는 계속 거부한다', async () => {
    const { parsePreviewLinks } = await import('../../../src/renderer/logic/preview-links');
    const links = parsePreviewLinks('보고서 `out/a.xlsx` 와 [다이어그램](docs/b.mmd)').links.map((l) => l.path);
    expect(links).toEqual(expect.arrayContaining(['out/a.xlsx', 'docs/b.mmd']));
    expect(parsePreviewLinks('`../secret.xlsx` `/etc/a.ts` `C:evil.diff`').links).toHaveLength(0);
  });
});

// ───────────────────────── REQ-4: DEC-33 정적 가드 ─────────────────────────

describe('DEC-33 정적 가드 — 수정 TSX', () => {
  const root = resolve(__dirname, '../../../src/renderer');
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const files = ['components/preview/viewers.tsx', 'components/preview/Model3DView.tsx', 'components/preview/PreviewPane.tsx'];

  it.each(files)('%s: 인라인 style= 0건 · HEX 색 0건 · innerHTML 주입 0건', (rel) => {
    const code = strip(readFileSync(resolve(root, rel), 'utf8'));
    expect(code).not.toMatch(/\bstyle\s*=/);
    expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(code).not.toContain('dangerouslySetInnerHTML');
    expect(code).not.toMatch(/<svg[\s>]/);
  });
});
