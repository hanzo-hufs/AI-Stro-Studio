import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PreviewEntry } from '../../contracts/ipc-channels';
import { MobilePreviewViewer } from '../../src/renderer/components/mobile/MobilePreviewViewer';
import { TabletShell } from '../../src/renderer/tablet/TabletShell';
import {
  formatDisambiguatedPreviewLabels,
  isDevSourceHtml,
  toPreviewBytes,
} from '../../src/renderer/tablet/tablet-preview';

function makeEntry(path: string, kind: 'web' | 'pdf' = 'web'): PreviewEntry {
  return {
    source: { type: 'file', path, kind, sizeBytes: 1024, mime: kind === 'web' ? 'text/html' : 'application/pdf' },
    sourceTaskId: null,
    detectedAt: '',
  };
}

describe('v2.2.1 모바일·태블릿 고속 HTML 프리뷰 URL·파일명 구분·개발 소스 판별', () => {
  it('중복 index.html에는 상위 폴더명을 붙여 구분하고 유일 파일명은 짧게 유지한다', () => {
    const entries = [
      makeEntry('docs/design/v2.1/logo-drafts/index.html', 'web'),
      makeEntry('app/src/renderer/index.html', 'web'),
      makeEntry('docs/report.pdf', 'pdf'),
    ];
    const labels = formatDisambiguatedPreviewLabels(entries);
    expect(labels.get('docs/design/v2.1/logo-drafts/index.html')).toBe('logo-drafts/index.html');
    expect(labels.get('app/src/renderer/index.html')).toBe('renderer/index.html');
    expect(labels.get('docs/report.pdf')).toBe('report.pdf');
  });

  it('Vite/TypeScript 개발 소스 진입 HTML만 감지하고 일반 시안 HTML은 통과시킨다', () => {
    expect(isDevSourceHtml('<script type="module" src="/main.tsx"></script>')).toBe(true);
    expect(isDevSourceHtml('<script src="./src/app.ts" type="module"></script>')).toBe(true);
    expect(isDevSourceHtml('<style>body{}</style><img src="./logo_01.png"><script>console.log(1)</script>')).toBe(false);
  });

  it('toPreviewBytes는 Uint8Array를 복사 없이 반환하고 레거시 숫자 맵도 호환한다', () => {
    const direct = new Uint8Array([1, 2, 3]);
    expect(toPreviewBytes(direct)).toBe(direct);
    expect(Array.from(toPreviewBytes({ 0: 9, 1: 8 }))).toEqual([9, 8]);
  });

  it('MobilePreviewViewer는 티켓 URL이 있으면 src iframe을, 없으면 srcDoc iframe을 사용하고 중복 파일명을 구분한다', () => {
    const previews = [
      makeEntry('docs/design/v2.1/logo-drafts/index.html', 'web'),
      makeEntry('app/src/renderer/index.html', 'web'),
    ];
    const urlHtml = renderToStaticMarkup(
      createElement(MobilePreviewViewer, {
        previews,
        payload: { kind: 'html', title: 'index.html', url: 'http://192.168.0.5:48712/api/v1/preview/abcd/' },
      }),
    );
    expect(urlHtml).toContain('logo-drafts/index.html');
    expect(urlHtml).toContain('renderer/index.html');
    expect(urlHtml).toContain('src="http://192.168.0.5:48712/api/v1/preview/abcd/"');
    expect(urlHtml).toContain('sandbox="allow-scripts"');
    expect(urlHtml).not.toMatch(/srcdoc=/i);

    const fallbackHtml = renderToStaticMarkup(
      createElement(MobilePreviewViewer, {
        previews,
        payload: { kind: 'html', title: 'fallback.html', srcDoc: '<h1>fallback</h1>' },
      }),
    );
    expect(fallbackHtml).toContain('srcDoc="&lt;h1&gt;fallback&lt;/h1&gt;"');
    expect(fallbackHtml).not.toContain('src="http://');
  });

  it('TabletShell은 티켓 URL HTML 프리뷰를 src iframe으로 렌더링하고 중복 파일명을 구분한다', () => {
    const previews = [
      makeEntry('docs/design/v2.1/logo-drafts/index.html', 'web'),
      makeEntry('app/src/renderer/index.html', 'web'),
    ];
    const html = renderToStaticMarkup(
      createElement(TabletShell, {
        theme: 'nocturne',
        trust: 'trusted',
        connected: true,
        connectionLabel: '집 PC 연결됨',
        initialDock: 'preview',
        previews,
        previewPayload: { kind: 'html', title: 'index.html', url: 'http://192.168.0.5:48712/api/v1/preview/abcd/' },
        onTheme: () => undefined,
        onProject: () => undefined,
        onChat: async () => undefined,
        onInterrupt: async () => undefined,
        onApproval: () => undefined,
        onEstop: () => undefined,
        onPreview: () => undefined,
        onEmulator: () => undefined,
        onDisconnect: () => undefined,
      }),
    );
    expect(html).toContain('logo-drafts/index.html');
    expect(html).toContain('renderer/index.html');
    expect(html).toContain('src="http://192.168.0.5:48712/api/v1/preview/abcd/"');
    expect(html).toContain('sandbox="allow-scripts"');
  });
});
