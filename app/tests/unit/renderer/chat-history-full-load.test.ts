import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import type { ChatTranscriptItem, NormalizedChatEvent } from '../../../contracts/protocol-engine';
import {
  MAX_FULL_HISTORY_PAGES,
  MAX_VIEW_ITEMS,
  applyChatEvents,
  emptyChatView,
  oldestItemId,
  prependHistory,
  runFullHistoryLoad,
  type ChatView,
} from '../../../src/renderer/logic/chat-stream';

const AT = '2026-12-19T07:00:00Z';
const SESSION = 's-full-load';

function noticeItem(id: string): Extract<ChatTranscriptItem, { kind: 'notice' }> {
  return { kind: 'notice', id, at: AT, level: 'info', text: id };
}

function noticeItems(prefix: string, count: number, start = 0): Extract<ChatTranscriptItem, { kind: 'notice' }>[] {
  return Array.from({ length: count }, (_, i) => noticeItem(`${prefix}${start + i}`));
}

function liveNotice(seq: number, text: string): NormalizedChatEvent {
  return {
    sessionId: SESSION,
    seq,
    at: AT,
    type: 'session.notice',
    level: 'info',
    code: 'other',
    text,
    gateRule: null,
  };
}

function studioSrc(): string {
  return readFileSync(resolve(__dirname, '../../../src/renderer/data/useStudio.ts'), 'utf8');
}

describe('TASK-302 일반 ChatView MAX_VIEW_ITEMS 상한', () => {
  it('historyExpanded 미지정 뷰는 applyChatEvents 시 기존 1000건 상한을 유지한다', () => {
    const seeded: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: noticeItems('n', MAX_VIEW_ITEMS).map((item) => ({ ...item, kind: 'notice' as const })),
      lastSeq: 0,
    };
    expect(seeded.historyExpanded).toBeUndefined();
    const next = applyChatEvents(seeded, [liveNotice(1, 'live')]);
    expect(next.items).toHaveLength(MAX_VIEW_ITEMS);
    expect(next.items[0]?.id).toBe('n1');
    expect(next.items.some((item) => item.id === 'n0')).toBe(false);
    expect(next.items[next.items.length - 1]?.kind).toBe('notice');
    const lastItem = next.items[next.items.length - 1];
    expect(lastItem && 'text' in lastItem ? lastItem.text : '').toBe('live');
    expect(next.hasMore).toBe(true);
  });
});

describe('TASK-302 펼친 과거 기록 재절단 방지', () => {
  it('prependHistory 후 1,200건 상태에서 라이브 이벤트가 들어와도 과거 1건도 자르지 않는다', () => {
    const recent = noticeItems('r', MAX_VIEW_ITEMS);
    const older = noticeItems('o', 200);
    const base: ChatView = { ...emptyChatView('IDLE_PROMPT'), items: recent.map((item) => ({ ...item, kind: 'notice' as const })) };
    const expanded = prependHistory(base, older, false);
    expect(expanded.historyExpanded).toBe(true);
    expect(expanded.items).toHaveLength(1200);
    const originalIds = expanded.items.map((item) => item.id);

    const next = applyChatEvents(expanded, [liveNotice(1, 'keep-history')]);
    expect(next.historyExpanded).toBe(true);
    expect(next.items).toHaveLength(1201);
    expect(next.items.slice(0, 1200).map((item) => item.id)).toEqual(originalIds);
    expect(next.items.some((item) => item.id === 'o0')).toBe(true);
    expect(next.hasMore).toBe(false);
  });
});

describe('TASK-302 끝까지 불러오기 페이지 루프', () => {
  it('3페이지를 순차 적재한 뒤 hasMore: false에서 완료한다', async () => {
    const pages = [
      { items: noticeItems('p0-', 2), hasMore: true },
      { items: noticeItems('p1-', 2), hasMore: true },
      { items: noticeItems('p2-', 1), hasMore: false },
    ];
    const fetched: Array<string | null> = [];
    const applied: string[][] = [];
    const reason = await runFullHistoryLoad({
      initialHasMore: true,
      initialBeforeItemId: 'cursor-0',
      fetchPage: async (beforeItemId) => {
        fetched.push(beforeItemId);
        return pages[fetched.length - 1]!;
      },
      applyPage: (page) => {
        applied.push(page.items.map((item) => item.id));
        return page.items[0]?.id ?? null;
      },
    });
    expect(reason).toBe('complete');
    expect(fetched).toEqual(['cursor-0', 'p0-0', 'p1-0']);
    expect(applied).toEqual([['p0-0', 'p0-1'], ['p1-0', 'p1-1'], ['p2-0']]);
  });

  it('beforeItemId가 직전 페이지와 같으면 무한 루프를 차단한다', async () => {
    let calls = 0;
    const reason = await runFullHistoryLoad({
      initialHasMore: true,
      initialBeforeItemId: 'stuck',
      fetchPage: async () => {
        calls += 1;
        return { items: [noticeItem('stuck')], hasMore: true };
      },
      applyPage: (page) => page.items[0]?.id ?? null,
    });
    expect(reason).toBe('stale-cursor');
    expect(calls).toBe(1);
  });

  it('빈 페이지가 오면 즉시 중단한다', async () => {
    const reason = await runFullHistoryLoad({
      initialHasMore: true,
      initialBeforeItemId: 'oldest',
      fetchPage: async () => ({ items: [], hasMore: true }),
      applyPage: () => {
        throw new Error('빈 페이지는 반영하지 않는다');
      },
    });
    expect(reason).toBe('empty-page');
  });

  it(`MAX_FULL_HISTORY_PAGES(${MAX_FULL_HISTORY_PAGES})를 넘기면 page-limit으로 종료한다`, async () => {
    let calls = 0;
    const reason = await runFullHistoryLoad({
      initialHasMore: true,
      initialBeforeItemId: 'start',
      fetchPage: async () => {
        calls += 1;
        return { items: [noticeItem(`page-${calls}`)], hasMore: true };
      },
      applyPage: (page) => page.items[0]?.id ?? null,
    });
    expect(reason).toBe('page-limit');
    expect(calls).toBe(MAX_FULL_HISTORY_PAGES);
    expect(MAX_FULL_HISTORY_PAGES).toBe(200);
  });
});

describe('TASK-303 대화기록 끝까지 불러오기 UI', () => {
  const noop = () => undefined;
  const AT = '2026-12-19T07:00:00Z';

  it('hasMore이면 이전 대화 더 보기와 처음까지 모두 불러오기가 함께 보인다', () => {
    const view: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [
        { kind: 'user', id: 'u1', at: AT, turnId: 't1', text: '안녕', origin: 'user' },
        { kind: 'assistant', id: 'a1', at: AT, turnId: 't1', markdown: '안녕하세요', streaming: false },
      ],
      hasMore: true,
    };
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view, aiName: 'Claude', loadingMore: false, onLoadMore: noop, onLoadAllHistory: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
    }));
    expect(html).toContain('이전 대화 더 보기');
    expect(html).toContain('처음까지 모두 불러오기');
    expect(html).toContain('chat-load-all');
    expect(html).not.toContain('▶ 실행');
  });

  it('NativeChatView는 visibleTurns 확장과 loadAllHistory 호출을 연결한다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/NativeChatView.tsx'), 'utf8');
    expect(src).toContain('onLoadAllHistory');
    expect(src).toContain('setVisibleTurns(Number.MAX_SAFE_INTEGER)');
    expect(src).toContain('setVisibleTurns((count) => count + CHAT_WINDOW_PAGE_SIZE)');
    expect(src).toContain('처음까지 모두 불러오기');
    const studio = studioSrc();
    expect(studio).toContain('loadAllHistory(key: string): Promise<void>');
    const stage = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/SessionStage.tsx'), 'utf8');
    expect(stage).toContain('onLoadAllHistory');
    expect(stage).toContain('projectId');
  });
});

describe('TASK-302 useStudio loadAllHistory 배선', () => {
  it('StudioData에 loadAllHistory를 노출하고 페이지 가드·IPC를 연결한다', () => {
    const src = studioSrc();
    expect(src).toContain('loadAllHistory(key: string): Promise<void>');
    expect(src).toContain('loadAllHistory,');
    expect(src).toContain("ipc.invoke('chat:history'");
    expect(src).toContain('CHAT_STORE_LIMITS.pageItems');
    expect(src).toContain('runFullHistoryLoad');
    expect(src).toContain('loadingHistoryRef');
    expect(src).toContain("reason === 'page-limit'");
    expect(src).toContain('200페이지까지만');
    expect(src).toContain('projectRef.current?.id !== startedProjectId');
    expect(src).toContain('loadingMore');
  });
});
