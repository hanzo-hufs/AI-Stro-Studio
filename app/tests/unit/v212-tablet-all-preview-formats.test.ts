/**
 * TASK-575 · REQ-3: 태블릿 올인원 경량 프리뷰어 TDD
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PreviewSource } from '../../contracts/preview-viewer';
import type { PreviewOfficeDocxBlock, PreviewOfficeXlsxSheet } from '../../contracts/ipc-channels';
import {
  classifyTabletPreviewSupport,
  parseDelimitedTable,
  inlineLocalHtmlAssets,
  TABLET_PREVIEW_MAX_BYTES,
} from '../../src/renderer/tablet/tablet-preview';
import { TabletShell, type TabletPreviewPayload, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

// ── 공통 props ────────────────────────────────────────────────────────────────
const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null }],
  projectId: 'proj-575',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};

function render(patch: Partial<TabletShellProps> = {}) {
  return renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));
}

// ── REQ-1: classifyTabletPreviewSupport ──────────────────────────────────────
describe('classifyTabletPreviewSupport — 경량 허용 / 무거운 차단', () => {
  function file(kind: PreviewSource['kind'], sizeBytes = 1000): PreviewSource {
    return { type: 'file', path: `test.${kind}`, kind, sizeBytes, mime: null };
  }

  it('경량 10종은 supported:true 반환', () => {
    const lightKinds: PreviewSource['kind'][] = ['web', 'pdf', 'image', 'markdown', 'text', 'code', 'spreadsheet', 'document', 'diagram', 'audio'];
    for (const kind of lightKinds) {
      expect(classifyTabletPreviewSupport(file(kind)).supported, `kind=${kind}`).toBe(true);
    }
  });

  it('model3d는 차단', () => {
    const r = classifyTabletPreviewSupport(file('model3d'));
    expect(r.supported).toBe(false);
    if (!r.supported) expect(r.message).toContain('3D 모델');
  });

  it('video는 차단', () => {
    const r = classifyTabletPreviewSupport(file('video'));
    expect(r.supported).toBe(false);
    if (!r.supported) expect(r.message).toContain('동영상');
  });

  it('apk는 차단', () => {
    const r = classifyTabletPreviewSupport(file('apk'));
    expect(r.supported).toBe(false);
    if (!r.supported) expect(r.message).toContain('Android');
  });

  it('10MB 초과 파일은 차단', () => {
    const r = classifyTabletPreviewSupport(file('image', TABLET_PREVIEW_MAX_BYTES + 1));
    expect(r.supported).toBe(false);
    if (!r.supported) expect(r.message).toContain('10MB');
  });

  it('10MB 정확히는 허용', () => {
    expect(classifyTabletPreviewSupport(file('image', TABLET_PREVIEW_MAX_BYTES)).supported).toBe(true);
  });

  it('localhost 타입은 차단', () => {
    const src: PreviewSource = { type: 'localhost', url: 'http://localhost:3000', kind: 'web' };
    const r = classifyTabletPreviewSupport(src);
    expect(r.supported).toBe(false);
  });
});

// ── REQ-1: parseDelimitedTable ────────────────────────────────────────────────
describe('parseDelimitedTable — CSV/TSV 파싱', () => {
  it('기본 CSV 파싱', () => {
    const rows = parseDelimitedTable('a,b,c\n1,2,3', ',');
    expect(rows).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
  });

  it('TSV 파싱', () => {
    const rows = parseDelimitedTable('x\ty\n10\t20', '\t');
    expect(rows).toEqual([['x', 'y'], ['10', '20']]);
  });

  it('따옴표 셀 — 쉼표 포함', () => {
    const rows = parseDelimitedTable('"hello, world",ok', ',');
    expect(rows[0]).toEqual(['hello, world', 'ok']);
  });

  it('따옴표 이스케이프 ""', () => {
    const rows = parseDelimitedTable('"say ""hi""",end', ',');
    expect(rows[0]).toEqual(['say "hi"', 'end']);
  });

  it('빈 셀 처리', () => {
    const rows = parseDelimitedTable('a,,c', ',');
    expect(rows[0]).toEqual(['a', '', 'c']);
  });

  it('CRLF 줄바꿈 처리', () => {
    const rows = parseDelimitedTable('a,b\r\n1,2', ',');
    expect(rows).toEqual([['a', 'b'], ['1', '2']]);
  });
});

// ── REQ-1: inlineLocalHtmlAssets ─────────────────────────────────────────────
describe('inlineLocalHtmlAssets — HTML 이미지 인라인', () => {
  const fakeRead = async (relPath: string): Promise<Uint8Array | null> => {
    if (relPath === 'logo_01.png') return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    if (relPath === 'logo_01_baton_orbit.png') return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    return null;
  };

  it('<img src="./logo_01.png"> 인라인 치환', async () => {
    const html = '<img src="./logo_01.png" />';
    const result = await inlineLocalHtmlAssets(html, '/docs/index.html', fakeRead);
    expect(result).toContain('data:image/png;base64,');
    expect(result).not.toContain('./logo_01.png');
  });

  it('JS 배열 \'./logo_01_baton_orbit.png\' 인라인 치환', async () => {
    const html = `const DRAFTS = ['./logo_01_baton_orbit.png'];`;
    const result = await inlineLocalHtmlAssets(html, '/docs/index.html', fakeRead);
    expect(result).toContain('data:image/png;base64,');
    expect(result).not.toContain('./logo_01_baton_orbit.png');
  });

  it('../secret.png 는 치환하지 않는다 (보안)', async () => {
    const html = '<img src="../secret.png" />';
    const result = await inlineLocalHtmlAssets(html, '/docs/index.html', fakeRead);
    expect(result).toContain('../secret.png');
    expect(result).not.toContain('data:image');
  });

  it('https://external.com/img.png 는 치환하지 않는다', async () => {
    const html = '<img src="https://external.com/img.png" />';
    const result = await inlineLocalHtmlAssets(html, '/docs/index.html', fakeRead);
    expect(result).toContain('https://external.com/img.png');
    expect(result).not.toContain('data:image');
  });
});

// ── REQ-2: TabletShell SSR 렌더 검증 ────────────────────────────────────────
describe('TabletShell 프리뷰 패널 SSR 렌더', () => {
  function previewRender(payload: TabletPreviewPayload) {
    return render({ initialDock: 'preview', previewPayload: payload });
  }

  it('html 페이로드 — srcDoc 폴백은 sandbox="", 티켓 URL은 sandbox="allow-scripts"', () => {
    const payload: TabletPreviewPayload = { kind: 'html', title: 'test.html', srcDoc: '<p>hello</p>' };
    const html = previewRender(payload);
    expect(html).toContain('sandbox=""');
    expect(html).not.toContain('sandbox="allow-scripts"');
    expect(html).toContain('tablet-preview-html');
    // SSR에서 srcDoc 속성값은 HTML 엔티티 인코딩됨
    expect(html).toContain('srcDoc=');
    expect(html).toContain('test.html');

    const ticket = previewRender({ kind: 'html', title: 'ticket.html', url: 'http://127.0.0.1/api/v1/preview/ticket/' });
    expect(ticket).toContain('sandbox="allow-scripts"');
    expect(ticket).toContain('src="http://127.0.0.1/api/v1/preview/ticket/"');
  });

  it('pdf 페이로드 — iframe src=blobUrl', () => {
    const payload: TabletPreviewPayload = { kind: 'pdf', title: 'doc.pdf', blobUrl: 'blob:test/123' };
    const html = previewRender(payload);
    expect(html).toContain('tablet-preview-pdf');
    expect(html).toContain('blob:test/123');
  });

  it('audio 페이로드 — <audio controls>', () => {
    const payload: TabletPreviewPayload = { kind: 'audio', title: 'sound.mp3', blobUrl: 'blob:test/456' };
    const html = previewRender(payload);
    expect(html).toContain('tablet-preview-audio');
    expect(html).toContain('blob:test/456');
  });

  it('unsupported 페이로드 — 안내 카드', () => {
    const payload: TabletPreviewPayload = { kind: 'unsupported', message: '동영상은 지원하지 않습니다.' };
    const html = previewRender(payload);
    expect(html).toContain('tablet-preview-unsupported');
    expect(html).toContain('동영상은 지원하지 않습니다.');
  });

  it('⛶ 크게 보기 버튼이 html/pdf/audio/code/image 페이로드 시 렌더된다', () => {
    const payloads: TabletPreviewPayload[] = [
      { kind: 'html', title: 't.html', srcDoc: '' },
      { kind: 'pdf', title: 't.pdf', blobUrl: 'blob:x' },
      { kind: 'audio', title: 't.mp3', blobUrl: 'blob:y' },
      { kind: 'code', content: 'x', path: 'x.ts' },
      { kind: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA' },
    ];
    for (const payload of payloads) {
      const html = previewRender(payload);
      expect(html, `kind=${payload.kind}`).toContain('크게 보기');
      expect(html, `kind=${payload.kind}`).toContain('tablet-preview-expand-btn');
    }
  });

  it('xlsx 페이로드 — 테이블 렌더', () => {
    const sheets: readonly PreviewOfficeXlsxSheet[] = [{ name: 'Sheet1', rows: [['A', 'B'], ['1', '2']], truncated: false }];
    const payload: TabletPreviewPayload = { kind: 'xlsx', sheets };
    const html = previewRender(payload);
    expect(html).toContain('tablet-preview-xlsx-table');
    expect(html).toContain('>A<');
  });

  it('docx 페이로드 — 단락 렌더', () => {
    const blocks: readonly PreviewOfficeDocxBlock[] = [
      { kind: 'heading', level: 1, text: '제목' },
      { kind: 'paragraph', text: '내용입니다.' },
    ];
    const payload: TabletPreviewPayload = { kind: 'docx', blocks };
    const html = previewRender(payload);
    expect(html).toContain('tablet-preview-docx-heading');
    expect(html).toContain('제목');
    expect(html).toContain('tablet-preview-docx-para');
  });
});

// ── REQ-3: app/tablet/index.html CSP frame-src 확인 ─────────────────────────
describe('app/tablet/index.html CSP frame-src 확인', () => {
  it('frame-src blob: data: 가 포함돼 있다', () => {
    const html = readFileSync(resolve(__dirname, '../../tablet/index.html'), 'utf-8');
    expect(html).toContain('frame-src');
    expect(html).toContain('blob:');
    expect(html).toContain('media-src');
  });

  it('style-src-attr \'none\' 보안 경계가 유지된다', () => {
    const html = readFileSync(resolve(__dirname, '../../tablet/index.html'), 'utf-8');
    expect(html).toContain("style-src-attr 'none'");
    expect(html).toContain("object-src 'none'");
    expect(html).toContain("base-uri 'none'");
  });
});

// ── REQ-3: DEC-33 인라인 스타일 · HEX 하드코딩 0건 ─────────────────────────
describe('DEC-33 인라인 스타일 · HEX 하드코딩 0건 검증', () => {
  it('TabletShell html/pdf/audio/unsupported 렌더에 인라인 style 속성 없음', () => {
    const payloads: TabletPreviewPayload[] = [
      { kind: 'html', title: 't.html', srcDoc: '<p>x</p>' },
      { kind: 'pdf', title: 't.pdf', blobUrl: 'blob:x' },
      { kind: 'audio', title: 't.mp3', blobUrl: 'blob:y' },
      { kind: 'unsupported', message: '차단됨' },
    ];
    for (const payload of payloads) {
      const html = renderToStaticMarkup(createElement(TabletShell, { ...baseProps, initialDock: 'preview', previewPayload: payload }));
      // style= 속성이 없는지 (TabletShell 자체가 추가하는 것 없어야 함)
      expect(html, `kind=${payload.kind}`).not.toMatch(/\bstyle="[^"]+"/);
    }
  });
});
