import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';

const reply: ChatViewItem = {
  kind: 'assistant', id: 'reply-1', turnId: 'turn-1', at: '2026-12-17T12:00:00Z',
  markdown: '응답 본문', streaming: true,
};
const noop = () => undefined;
const render = (state: ChatView['state'], items: readonly ChatViewItem[] = [], animationsEnabled = true, exited = false) =>
  renderToStaticMarkup(createElement(NativeChatView, {
    view: { ...emptyChatView(state), items, exited }, aiName: 'Codex', loadingMore: false,
    onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop, animationsEnabled,
  }));

describe('세션 하단 응답 표시', () => {
  it.each([
    ['STARTING', '세션 시작 중'],
    ['BUSY', 'Codex 응답 준비 중'],
  ] as const)('빈 대화에서 %s 상태를 표시한다', (state, label) => {
    const html = render(state);
    expect(html).toContain('class="chat-live-indicator" role="status" aria-live="polite"');
    expect(html).toContain(label);
    expect(html).toContain('<span class="chat-live-dots" aria-hidden="true"><span></span><span></span><span></span></span>');
    expect(html).not.toContain('data-session-find-target');
  });

  it('응답 스트리밍 중에는 본문 아래에 작성 상태를 한 번 표시한다', () => {
    const html = render('BUSY', [reply]);
    const statusAt = html.indexOf('<div class="chat-live-indicator"');
    expect(statusAt).toBeGreaterThan(html.indexOf('응답 본문'));
    expect(html.slice(statusAt)).toContain('Codex 답변 작성 중');
    expect(html.slice(statusAt)).not.toContain('data-session-find-target');
    expect(html).toContain('class="ai-body streaming" data-session-find-target="reply-1"');
    expect(html.match(/chat-live-indicator/g)).toHaveLength(1);
  });

  it.each(['IDLE_PROMPT', 'AWAITING_USER_TUI', 'EXITED'] as const)('%s에서는 상태 줄을 렌더링하지 않는다', (state) => {
    expect(render(state, [reply])).not.toContain('chat-live-indicator');
    expect(render(state)).not.toContain('chat-live-indicator');
  });

  it('BUSY 상태가 남아 있어도 종료된 세션에는 상태 줄을 표시하지 않는다', () => {
    expect(render('BUSY', [reply], true, true)).not.toContain('chat-live-indicator');
  });

  it('애니메이션을 끄면 상태 문구와 점을 정적으로 표시한다', () => {
    const html = render('BUSY', [], false);
    expect(html).toContain('class="chat-live-indicator is-static"');
    expect(html).toContain('Codex 응답 준비 중');
    expect(html).toContain('class="chat-live-dots"');
  });
});
