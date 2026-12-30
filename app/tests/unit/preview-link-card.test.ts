/**
 * 프리뷰 링크 카드 정합 회귀 테스트 (TASK-506 REQ-3)
 * - 초안/시안 링크(`featured: true`) 및 명시적 `PREVIEW` 마커(`automatic: true`) 상시 펼침
 * - 일반 산출물 링크 `<details class="preview-links-fold">` 기본 접힘 유지
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NativeChatView } from '../../src/renderer/components/session/NativeChatView';
import { emptyChatView, type ChatView } from '../../src/renderer/logic/chat-stream';
import { isDraftPreviewPath, parsePreviewLinks } from '../../src/renderer/logic/preview-links';

describe('preview-link-card — 초안 상시 펼침 & 일반 산출물 접힘 정합', () => {
  it('일반 산출물만 있을 때는 모두 preview-links-fold 내부에 접힌다', () => {
    const parsed = parsePreviewLinks('변경 파일: `README.md` 및 `docs/guide.md`');
    expect(parsed.links.every((l) => l.automatic === false && l.featured === false)).toBe(true);

    const view: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [
        {
          kind: 'assistant',
          id: 'a-1',
          at: '2026-12-21T06:00:00.000Z',
          turnId: 't-1',
          streaming: false,
          markdown: '변경 파일: `README.md` 및 `docs/guide.md`',
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: 'Gemini',
        loadingMore: false,
        onLoadMore: () => undefined,
        onDecide: () => undefined,
        onRetry: () => undefined,
        onOpenMedia: () => undefined,
        onOpenPreviewLink: () => undefined,
        selectedPreviewPath: null,
      }),
    );

    const foldIdx = html.indexOf('<details class="preview-links-fold"');
    expect(foldIdx).toBeGreaterThan(-1);
    expect(html.slice(0, foldIdx)).not.toContain('preview-link-actions');
    expect(html.slice(foldIdx)).toContain('README.md');
    expect(html.slice(foldIdx)).toContain('guide.md');
  });

  it('초안 경로만 있을 때는 fold 없이 초안 배지 카드로 바로 펼쳐진다', () => {
    expect(isDraftPreviewPath('docs/design/v2.0/mobile-app-ui-draft.html')).toBe(true);
    const view: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [
        {
          kind: 'assistant',
          id: 'a-2',
          at: '2026-12-21T06:01:00.000Z',
          turnId: 't-2',
          streaming: false,
          markdown: '시안 확인: `docs/design/v2.0/mobile-app-ui-draft.html`',
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: 'Gemini',
        loadingMore: false,
        onLoadMore: () => undefined,
        onDecide: () => undefined,
        onRetry: () => undefined,
        onOpenMedia: () => undefined,
        onOpenPreviewLink: () => undefined,
        selectedPreviewPath: null,
      }),
    );

    expect(html).not.toContain('preview-links-fold');
    expect(html).toContain('mobile-app-ui-draft.html');
    expect(html).toContain('>초안<');
    expect(html).toContain('👁 프리뷰로 열기');
  });
});
