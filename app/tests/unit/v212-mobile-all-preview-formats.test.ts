/**
 * TASK-580 — 모바일 APK 경량 전 형식 올인원 프리뷰어 회귀 TDD
 * 1. MobilePreviewViewer SSR: html / image / markdown / docx / xlsx / pdf / audio / code / loading / error / unsupported / 크게 보기 모달
 * 2. MobileChatMessageList: `<!-- PREVIEW: ... -->` 마커 -> `👁 프리뷰로 열기` 버튼 렌더
 * 3. app/mobile/index.html CSP (`frame-src`, `media-src`) 및 보안 경계 유지
 * 4. DEC-33 인라인 style= 0건 및 v20-remote-mobile.css 신규 영역 하드코딩 HEX 0건
 * 5. mobile-entry.tsx의 tablet-preview 헬퍼 + MobilePreviewViewer 실연결 확인
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MobilePreviewViewer,
  type MobilePreviewPayload,
} from '../../src/renderer/components/mobile/MobilePreviewViewer';
import { MobileChatMessageList } from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import {
  classifyTabletPreviewSupport,
  parseDelimitedTable,
} from '../../src/renderer/tablet/tablet-preview';

const APP_ROOT = resolve(__dirname, '../..');

function readApp(relPath: string): string {
  return readFileSync(resolve(APP_ROOT, relPath), 'utf8');
}

function renderViewer(payload: MobilePreviewPayload, initialModalOpen = false): string {
  return renderToStaticMarkup(
    createElement(MobilePreviewViewer, {
      payload,
      selectedPath: 'docs/sample.html',
      initialModalOpen,
    }),
  );
}

describe('TASK-580 REQ-2 — MobilePreviewViewer 경량 전 형식 SSR 및 전체 화면 모달', () => {
  it('html 페이로드는 srcDoc 폴백에서 sandbox="" iframe, 티켓 URL에서 sandbox="allow-scripts" iframe으로 렌더한다', () => {
    const html = renderViewer({
      kind: 'html',
      title: 'logo-gallery.html',
      srcDoc: '<!doctype html><html><body><h1>로고 시안</h1></body></html>',
    });
    expect(html).toContain('<iframe');
    expect(html).toContain('sandbox=""');
    expect(html).not.toContain('sandbox="allow-scripts"');
    expect(html).toContain('srcDoc=');
    expect(html).toContain('logo-gallery.html');
    expect(html).toContain('⛶ 크게 보기');
    expect(html).not.toMatch(/\sstyle="/i);

    const ticket = renderViewer({
      kind: 'html',
      title: 'ticket.html',
      url: 'http://127.0.0.1/api/v1/preview/ticket/',
    });
    expect(ticket).toContain('sandbox="allow-scripts"');
    expect(ticket).toContain('src="http://127.0.0.1/api/v1/preview/ticket/"');
  });

  it('image · markdown · code 페이로드를 각 전용 리치 뷰어로 렌더한다', () => {
    const imgHtml = renderViewer({
      kind: 'image',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      title: 'hero.png',
    });
    expect(imgHtml).toContain('<img');
    expect(imgHtml).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(imgHtml).toContain('mobile-preview-image');

    const mdHtml = renderViewer({
      kind: 'markdown',
      content: '# 보고서 제목\n\n**핵심 요약** 문장입니다.',
      title: 'README.md',
    });
    expect(mdHtml).toContain('<h1>보고서 제목</h1>');
    expect(mdHtml).toContain('<strong>핵심 요약</strong>');

    const codeHtml = renderViewer({
      kind: 'code',
      content: 'export const answer = 42;',
      path: 'src/index.ts',
    });
    expect(codeHtml).toContain('mobile-preview-code');
    expect(codeHtml).toContain('export const answer = 42;');
    expect(codeHtml).toContain('index.ts');
  });

  it('docx(제목·문단·표)와 xlsx/csv 표 페이로드를 구조화 HTML로 렌더한다', () => {
    const docxHtml = renderViewer({
      kind: 'docx',
      title: 'spec.docx',
      blocks: [
        { kind: 'heading', level: 2, text: '1. 개요' },
        { kind: 'paragraph', text: '모바일 프리뷰 스펙입니다.' },
        { kind: 'table', rows: [['항목', '상태'], ['HTML', '지원']] },
      ],
    });
    expect(docxHtml).toContain('1. 개요');
    expect(docxHtml).toContain('모바일 프리뷰 스펙입니다.');
    expect(docxHtml).toContain('mobile-preview-xlsx-table');
    expect(docxHtml).toContain('<td>HTML</td>');

    const rows = parseDelimitedTable('이름,점수\nAlice,98\nBob,95', ',');
    const xlsxHtml = renderViewer({
      kind: 'xlsx',
      title: 'scores.csv',
      sheets: [{ name: 'scores.csv', rows, truncated: true }],
    });
    expect(xlsxHtml).toContain('scores.csv');
    expect(xlsxHtml).toContain('<td>Alice</td>');
    expect(xlsxHtml).toContain('<td>98</td>');
    expect(xlsxHtml).toContain('일부 행이 생략되었습니다.');
  });

  it('pdf · audio · unsupported · loading · error 상태와 크게 보기 모달을 정확히 렌더한다', () => {
    const pdfHtml = renderViewer({
      kind: 'pdf',
      title: 'guide.pdf',
      blobUrl: 'blob:https://app.local/pdf-1',
    });
    expect(pdfHtml).toContain('<iframe');
    expect(pdfHtml).toContain('blob:https://app.local/pdf-1');

    const audioHtml = renderViewer({
      kind: 'audio',
      title: 'voice.mp3',
      blobUrl: 'blob:https://app.local/audio-1',
    });
    expect(audioHtml).toContain('<audio');
    expect(audioHtml).toContain('controls=""');
    expect(audioHtml).toContain('blob:https://app.local/audio-1');

    const heavyCheck = classifyTabletPreviewSupport({
      type: 'file',
      path: 'demo.mp4',
      kind: 'video',
      sizeBytes: 1024,
      mime: 'video/mp4',
    });
    expect(heavyCheck.supported).toBe(false);
    const unsupportedHtml = renderViewer({
      kind: 'unsupported',
      message: heavyCheck.supported ? '' : heavyCheck.message,
    });
    expect(unsupportedHtml).toContain('mobile-preview-unsupported');
    expect(unsupportedHtml).toContain('동영상');
    expect(unsupportedHtml).not.toContain('⛶ 크게 보기');

    const loadingHtml = renderViewer({ kind: 'loading' });
    expect(loadingHtml).toContain('불러오는 중…');

    const errorHtml = renderViewer({ kind: 'error', message: '파일을 읽지 못했습니다.' });
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain('파일을 읽지 못했습니다.');

    const modalHtml = renderViewer(
      { kind: 'html', title: 'gallery.html', srcDoc: '<p>hi</p>' },
      true,
    );
    expect(modalHtml).toContain('mobile-preview-modal');
    expect(modalHtml).toContain('role="dialog"');
    expect(modalHtml).toContain('닫기');
  });

  it('MobileChatMessageList가 <!-- PREVIEW: ... --> 마커를 👁 프리뷰로 열기 버튼으로 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileChatMessageList, {
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            text: '로고 시안을 완성했습니다.',
            rawText: '로고 시안을 완성했습니다.\n<!-- PREVIEW: docs/design/logo-gallery.html -->',
          },
        ],
      }),
    );
    expect(html).toContain('👁 프리뷰로 열기: logo-gallery.html');
    expect(html).toContain('mobile-preview-link-btn');
    expect(html).not.toContain('<!-- PREVIEW:');
  });
});

describe('TASK-580 REQ-1/REQ-3 — CSP 보안 경계 · DEC-33 0위반 · 토큰 전용 CSS · 실배선 검증', () => {
  it('app/mobile/index.html CSP에 frame-src와 media-src가 추가되고 기존 보안 경계가 유지된다', () => {
    const html = readApp('mobile/index.html');
    expect(html).toContain("frame-src 'self' blob: https: http:;");
    expect(html).toContain("media-src 'self' blob: data:;");
    expect(html).toContain("style-src-attr 'none'");
    expect(html).toContain("object-src 'none'");
    expect(html).toContain("base-uri 'none'");
    expect(html).toContain("form-action 'none'");
  });

  it('MobilePreviewViewer.tsx는 인라인 style= 0건 · dangerouslySetInnerHTML 0건이다 (DEC-33)', () => {
    const src = readApp('src/renderer/components/mobile/MobilePreviewViewer.tsx');
    expect(src).not.toMatch(/\sstyle=\{/);
    expect(src).not.toMatch(/\sstyle="/);
    expect(src).not.toMatch(/\son[a-z]+="/i);
    expect(src).not.toContain('dangerouslySetInnerHTML');
  });

  it('v20-remote-mobile.css 신규 MobilePreviewViewer 영역에 하드코딩 HEX 색상이 0건이다', () => {
    const css = readApp('src/renderer/styles/v20-remote-mobile.css');
    const marker = '/* ===== 8. MobilePreviewViewer';
    const startIdx = css.indexOf(marker);
    expect(startIdx).toBeGreaterThan(-1);
    const previewCss = css.slice(startIdx);
    expect(previewCss).toContain('.mobile-preview-modal');
    expect(previewCss).toContain('var(--bg-shell)');
    expect(previewCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('mobile-entry.tsx가 tablet-preview 헬퍼 3종과 MobilePreviewViewer를 실연결한다', () => {
    const src = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(src).toContain("from '../tablet/tablet-preview'");
    expect(src).toContain('classifyTabletPreviewSupport');
    expect(src).toContain('inlineLocalHtmlAssets');
    expect(src).toContain('parseDelimitedTable');
    expect(src).toContain("from '../components/mobile/MobilePreviewViewer'");
    expect(src).toContain('<MobilePreviewViewer');
    expect(src).toContain("setActiveTab('preview')");
    expect(src).toContain('URL.revokeObjectURL');
  });
});
