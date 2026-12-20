import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NativeChatView, isPreviewLinkOpen, splitPreviewLinkPath } from '../../../src/renderer/components/session/NativeChatView';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';

const AT = '2026-12-15T00:00:00.000Z';

function chatView(items: readonly ChatViewItem[]): ChatView {
  return { ...emptyChatView('IDLE_PROMPT'), items };
}

function render(items: readonly ChatViewItem[], selectedPreviewPath: string | null = null): string {
  return renderToStaticMarkup(createElement(NativeChatView, {
    view: chatView(items),
    aiName: 'Head',
    loadingMore: false,
    onLoadMore: () => undefined,
    onDecide: () => undefined,
    onRetry: () => undefined,
    onOpenMedia: () => undefined,
    onOpenPreviewLink: () => undefined,
    selectedPreviewPath,
  }));
}

function assistant(markdown: string): ChatViewItem {
  return { kind: 'assistant', id: 'a1', at: AT, turnId: 't1', markdown, streaming: false };
}

describe('preview-link card', () => {
  it('경로를 파일 이름·폴더로 나누고 구분자와 대소문자를 정규화해 열린 상태를 판정한다', () => {
    expect(splitPreviewLinkPath('docs\\nested\\draft-A.html')).toEqual({ fileName: 'draft-A.html', folder: 'docs\\nested' });
    expect(splitPreviewLinkPath('draft-A.html')).toEqual({ fileName: 'draft-A.html', folder: '' });
    expect(isPreviewLinkOpen('docs/draft-A.html', 'DOCS\\draft-A.HTML')).toBe(true);
    expect(isPreviewLinkOpen('docs/draft-A.html', 'docs/other.html')).toBe(false);
    expect(isPreviewLinkOpen('docs/draft-A.html', null)).toBe(false);
  });

  it('산출물을 파일명·폴더·종류 pill이 있는 카드와 강조 버튼으로 렌더링한다', () => {
    const html = render([assistant('초안입니다.\n\n<!-- PREVIEW: docs/nested/draft-A.html -->')]);
    expect(html).toContain('class="preview-link-item"');
    expect(html).toContain('title="docs/nested/draft-A.html"');
    expect(html).toContain('<strong class="preview-link-name">draft-A.html</strong>');
    expect(html).toContain('class="preview-link-path small secondary"');
    expect(html).toContain('docs/nested');
    expect(html).toContain('PREVIEW');
    expect(html).not.toContain('preview-links-fold');
    expect(html).toContain('class="btn btn-accent" aria-label="프리뷰로 열기: draft-A.html"');
    expect(html).toContain('👁 프리뷰로 열기');
    expect(html).not.toContain('btn-sm');
  });

  it('이미 열린 링크는 비활성 표시로 바꾸고 링크가 없는 메시지는 그대로 둔다', () => {
    const opened = render([assistant('<!-- PREVIEW: docs/draft-A.html -->')], 'DOCS\\draft-A.HTML');
    expect(opened).toContain('✓ 프리뷰에 열려 있음');
    expect(opened).toContain('aria-label="프리뷰에 열려 있음: draft-A.html"');
    expect(opened).toMatch(/<button[^>]*class="btn btn-ghost preview-link-open"[^>]*disabled/);
    expect(opened).not.toContain('👁 프리뷰로 열기');

    const plain = render([assistant('산출물 링크가 없는 메시지')]);
    expect(plain).not.toContain('preview-link-actions');
    expect(plain).not.toContain('프리뷰로 열기');
  });

  // TASK-162: Chromium 도킹 종류(video·audio·text)와 html·pdf도 같은 카드·버튼으로 열린다.
  it.each([
    ['media/demo.mp4', 'demo.mp4'],
    ['media/voice.mp3', 'voice.mp3'],
    ['data/result.json', 'result.json'],
    ['notes/memo.txt', 'memo.txt'],
    ['out/index.html', 'index.html'],
    ['out/spec.pdf', 'spec.pdf'],
  ])('%s 산출물도 파일명·강조 버튼이 있는 카드로 보인다', (path, fileName) => {
    const html = render([assistant(`결과입니다.\n\n<!-- PREVIEW: ${path} -->`)]);
    expect(html).toContain('class="preview-link-item"');
    expect(html).toContain(`<strong class="preview-link-name">${fileName}</strong>`);
    expect(html).toContain(`aria-label="프리뷰로 열기: ${fileName}"`);
    expect(html).toContain('👁 프리뷰로 열기');
  });

  it('본문 경로(주석 없음)로 감지한 도킹 종류 산출물은 `산출물` 표시로 보인다', () => {
    const html = render([assistant('녹음은 media/voice.mp3 에 있습니다.')]);
    expect(html).toContain('class="preview-link-item"');
    expect(html).toContain('>산출물</span>');
    expect(html).not.toContain('>PREVIEW</span>');
    expect(html).toMatch(/<details class="preview-links-fold" data-session-find-ignore="true">/);
    expect(html).toMatch(/<summary class="preview-links-fold-summary">📎 산출물·참고 파일 1건 /);
    expect(html.match(/<details class="preview-links-fold"[^>]*>[\s\S]*?<\/details>/)?.[0])
      .toContain('<strong class="preview-link-name">voice.mp3</strong>');
  });

  it('한 메시지에 섞인 PREVIEW는 바로 표시하고 일반 산출물만 접는다', () => {
    const html = render([assistant('결과는 media/voice.mp3 및 notes/memo.txt 입니다.\n\n<!-- PREVIEW: docs/draft.html -->')], 'media/voice.mp3');
    const fold = html.match(/<details class="preview-links-fold"[^>]*>[\s\S]*?<\/details>/)?.[0];
    expect(fold).toBeDefined();
    expect(fold).toContain('📎 산출물·참고 파일 2건');
    expect(fold).toContain('<strong class="preview-link-name">voice.mp3</strong>');
    expect(fold).toContain('<strong class="preview-link-name">memo.txt</strong>');
    expect(fold).toContain('aria-label="프리뷰에 열려 있음: voice.mp3" disabled');
    expect(fold).not.toContain('>PREVIEW</span>');
    const outside = html.replace(fold ?? '', '');
    expect(outside).toContain('<strong class="preview-link-name">draft.html</strong>');
    expect(outside).toContain('>PREVIEW</span>');
    expect(outside).not.toContain('>산출물</span>');
  });

  it('생성 미디어도 기존 동작에 강조 버튼 스타일을 적용한다', () => {
    const media: ChatViewItem = { kind: 'media', id: 'm1', at: AT, turnId: 't1', path: 'image.png', mime: 'image/png' };
    const html = render([media]);
    expect(html).toContain('프리뷰에서 열기');
    expect(html).toContain('class="btn btn-accent"');
    expect(html).not.toContain('btn-sm');
  });

  it('새 스타일은 preview-link 전용 클래스와 디자인 토큰만 사용한다', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    const rules = css.split('\n').filter((line) => line.startsWith('.preview-link-'));
    expect(rules.length).toBeGreaterThanOrEqual(6);
    for (const rule of rules) expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(rules.find((rule) => rule.startsWith('.preview-link-item'))).toMatch(/border-left:.*var\(--accent\)/);
    expect(rules.find((rule) => rule.startsWith('.preview-link-path'))).toMatch(/text-overflow:\s*ellipsis/);
  });
});
