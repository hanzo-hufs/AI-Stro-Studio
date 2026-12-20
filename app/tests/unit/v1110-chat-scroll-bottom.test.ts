import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canTrackChatScroll,
  createChatScrollJumpState,
  reconcileChatScrollItems,
  reconcileChatScrollPosition,
  scrollToBottomSettled,
} from '../../src/renderer/components/session/NativeChatView';
import type { ChatViewItem } from '../../src/renderer/logic/chat-stream';

const source = readFileSync(new URL('../../src/renderer/components/session/NativeChatView.tsx', import.meta.url), 'utf8');

function createScrollFixture() {
  let nextId = 0;
  let scrollTop = 0;
  const element = {
    clientHeight: 400,
    scrollHeight: 1200,
    get scrollTop() { return scrollTop; },
    set scrollTop(value: number) { scrollTop = Math.min(value, this.scrollHeight - this.clientHeight); },
  };
  const frames = new Map<number, FrameRequestCallback>();
  const scheduler = {
    requestAnimationFrame(callback: FrameRequestCallback) {
      frames.set(++nextId, callback);
      return nextId;
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id);
    },
  };
  return {
    element,
    scheduler,
    frames,
    advanceFrame() {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback(0));
    },
  };
}

describe('TASK-460 채팅 하단 정착', () => {
  it('숨김 상태에서 로드된 기록은 표시 전환 시 즉시 하단으로 이동한다', () => {
    expect(source).toContain('const wasVisible = prevVisibleRef.current');
    expect(source).toContain('prevVisibleRef.current = visible');
    expect(source).toContain('visible && (isInitialOrSwitch || isInitialLoadFromEmpty || !wasVisible)');
    expect(source).toContain('[view.items, live, sessionKey, visible, startBottomSettle, syncJumpButton]');
    const { element, scheduler } = createScrollFixture();
    scrollToBottomSettled(element, scheduler, () => {}, () => {});
    expect(element.scrollTop).toBe(element.scrollHeight - element.clientHeight);
  });

  it('숨겨진 대화와 레이아웃 크기가 0인 대화의 스크롤 이벤트를 건너뛴다', () => {
    expect(canTrackChatScroll(false, { clientHeight: 400, scrollHeight: 1200 })).toBe(false);
    expect(canTrackChatScroll(true, { clientHeight: 0, scrollHeight: 0 })).toBe(false);
    expect(canTrackChatScroll(true, { clientHeight: 400, scrollHeight: 1200 })).toBe(true);
    expect(source).toContain('if (!el || !canTrackChatScroll(visible, el)) return');
  });

  it('두 프레임에 걸쳐 늘어나는 높이를 따라가고 정착을 종료한다', () => {
    const { element, scheduler, advanceFrame, frames } = createScrollFixture();
    const positions: number[] = [];
    scrollToBottomSettled(element, scheduler, () => positions.push(element.scrollTop), () => {});
    element.scrollHeight = 1500;
    advanceFrame();
    element.scrollHeight = 1800;
    advanceFrame();
    expect(positions).toEqual([800, 1100, 1400]);
    expect(frames.size).toBe(0);
  });

  it('위로 이동하면 정착을 취소하고 이후 메시지를 팝업에 표시한다', () => {
    const { element, scheduler, advanceFrame } = createScrollFixture();
    const settle = scrollToBottomSettled(element, scheduler, () => {}, () => {});
    element.scrollHeight += 300;
    expect(settle.movedUp()).toBe(false);
    element.scrollTop = 200;
    expect(settle.movedUp()).toBe(true);
    settle.cancel();
    advanceFrame();
    expect(element.scrollTop).toBe(200);

    const first: ChatViewItem = { kind: 'user', id: 'first', at: '2026-12-20T00:00:00Z', turnId: 'first', text: '이전 메시지', origin: 'user' };
    const latest: ChatViewItem = { kind: 'assistant', id: 'latest', turnId: 'latest', at: first.at, markdown: '새 메시지', streaming: true };
    const readingHistory = reconcileChatScrollPosition(createChatScrollJumpState([first]), element);
    expect(readingHistory.atBottom).toBe(false);
    const next = reconcileChatScrollItems(readingHistory, [first, latest]);
    expect(next.shouldAutoScroll).toBe(false);
    expect(next.state).toMatchObject({ unreadCount: 1, preview: '새 메시지' });
    expect(source).toContain('if (!settle.movedUp()) return');
    expect(source).toContain('settle.cancel()');
    expect(source).toContain('<ChatNewMessagePopup count={newMsgPopup.count}');
  });
});
