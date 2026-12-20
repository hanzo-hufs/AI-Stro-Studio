/**
 * TASK-194(DEC-271) REQ-3 + TASK-194-R1(DEC-275) REQ-1·2:
 * 장기 세션 컨텍스트 75% 경보 배너(확인된 압축 경로가 없으면 경보만) · 긴 채팅창 최근 40턴 경량 렌더(턴 단위).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import {
  CHAT_WINDOW_PAGE_SIZE,
  CONTEXT_WARN_THRESHOLD_PCT,
  emptyChatView,
  groupChatItemsByTurn,
  shouldWarnContextUsage,
  sliceRecentTurnItems,
  sliceRecentTurns,
  type ChatView,
  type ChatViewItem,
} from '../../../src/renderer/logic/chat-stream';

const noop = () => undefined;
const AT = '2026-12-18T01:00:00.000Z';

const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function viewOf(items: readonly ChatViewItem[], usage: ChatView['usage'] = null): ChatView {
  return { ...emptyChatView('IDLE_PROMPT'), items, usage };
}

function assistantItems(count: number): ChatViewItem[] {
  return Array.from({ length: count }, (_, i) => ({
    kind: 'assistant' as const,
    id: `a${i}`,
    at: AT,
    turnId: `t${i}`,
    markdown: `답변 ${i}`,
    streaming: false,
  }));
}

describe('TASK-194 REQ-3 상수가', () => {
  it('임계치 75% · 페이지 40건', () => {
    expect(CONTEXT_WARN_THRESHOLD_PCT).toBe(75);
    expect(CHAT_WINDOW_PAGE_SIZE).toBe(40);
  });
});

describe('TASK-194 REQ-3 shouldWarnContextUsage 경계', () => {
  it('74는 false, 75/80은 true, dismissed·null·undefined·NaN은 false', () => {
    expect(shouldWarnContextUsage(74, false)).toBe(false);
    expect(shouldWarnContextUsage(75, false)).toBe(true);
    expect(shouldWarnContextUsage(80, false)).toBe(true);
    expect(shouldWarnContextUsage(80, true)).toBe(false);
    expect(shouldWarnContextUsage(75, true)).toBe(false);
    expect(shouldWarnContextUsage(null, false)).toBe(false);
    expect(shouldWarnContextUsage(undefined, false)).toBe(false);
    expect(shouldWarnContextUsage(Number.NaN, false)).toBe(false);
  });
});

describe('TASK-194 REQ-3 sliceRecentTurns 경계', () => {
  const source = Array.from({ length: 100 }, (_, i) => i);

  it('0건: 모두 숨김', () => {
    const r = sliceRecentTurns(source, 0);
    expect(r.visible).toEqual([]);
    expect(r.hiddenCount).toBe(100);
  });

  it('40건: 끝에서 40건만 보이고 60건 숨김', () => {
    const r = sliceRecentTurns(source, 40);
    expect(r.visible).toHaveLength(40);
    expect(r.visible[0]).toBe(60);
    expect(r.visible[39]).toBe(99);
    expect(r.hiddenCount).toBe(60);
  });

  it('41건: 끝에서 41건만 보이고 59건 숨김', () => {
    const r = sliceRecentTurns(source, 41);
    expect(r.visible).toHaveLength(41);
    expect(r.visible[0]).toBe(59);
    expect(r.hiddenCount).toBe(59);
  });

  it('정확히 100건(전체): 숨김 0건', () => {
    const r = sliceRecentTurns(source, 100);
    expect(r.visible).toEqual(source);
    expect(r.visible).toBe(source);
    expect(r.hiddenCount).toBe(0);
  });

  it('원본은 변경하지 않는다', () => {
    const item = ['a', 'b', 'c'];
    const r = sliceRecentTurns(item, 2);
    expect(item).toEqual(['a', 'b', 'c']);
    expect(r.visible).toEqual(['b', 'c']);
    expect(r.hiddenCount).toBe(1);
  });
});

describe('TASK-194-R1 REQ-1 groupChatItemsByTurn · sliceRecentTurnItems — 턴 단위 40턴 창', () => {
  const AT2 = '2026-12-18T01:00:00.000Z';
  const turnItems = (turnId: string, extras = 0): ChatViewItem[] => {
    const base: ChatViewItem[] = [
      { kind: 'user', id: `u:${turnId}`, at: AT2, turnId, text: `질문 ${turnId}`, origin: 'user' },
      { kind: 'assistant', id: `a:${turnId}`, at: AT2, turnId, markdown: `답변 ${turnId}`, streaming: false },
      { kind: 'turn-end', id: `end:${turnId}`, at: AT2, turnId, stopReason: 'end_turn', usage: null },
    ];
    const toolItems: ChatViewItem[] = Array.from({ length: extras }, (_, i) => ({
      kind: 'tool' as const, id: `tool:${turnId}:${i}`, at: AT2, turnId, toolCallId: `tc:${turnId}:${i}`,
      toolKind: 'other' as const, name: 'run', title: '명령', input: '', inputDeltaChars: 0, output: '', status: 'completed' as const,
      exitCode: 0, changes: [], parentToolCallId: null, subagentLabel: null,
    }));
    return [...base.slice(0, 1), ...toolItems, ...base.slice(1)];
  };
  const conversation = (turns: number, extras = 0): ChatViewItem[] => Array.from({ length: turns }, (_, i) => turnItems(`t${i}`, extras)).flat();

  it('같은 turnId의 사용자 메시지·도구·응답·턴 종료를 한 턴으로 유지한다(항목 수로 자르지 않음)', () => {
    const items = conversation(3, 5); // 턴당 8항목(도구 5 포함) × 3턴 = 24항목
    const groups = groupChatItemsByTurn(items);
    expect(groups).toHaveLength(3);
    expect(groups[0]!.length).toBe(8);
    // 턴당 항목이 40개를 넘어도 1턴이면 모두 표시한다.
    const fat = turnItems('fat', 60);
    const cut = sliceRecentTurnItems(fat, 40);
    expect(cut.visible).toHaveLength(fat.length);
    expect(cut.hiddenTurnCount).toBe(0);
    expect(cut.hiddenItemCount).toBe(0);
    expect(cut.totalTurnCount).toBe(1);
  });

  it('40턴 초과 시 최근 40턴만 남기고 앞쪽 턴의 모든 항목(메시지·도구·승인 포함)을 함께 접는다', () => {
    const items = conversation(41, 2);
    const window = sliceRecentTurnItems(items, 40);
    expect(window.totalTurnCount).toBe(41);
    expect(window.hiddenTurnCount).toBe(1);
    // 첫 턴(질문 t0·도구 2·답변 t0·턴 종료) 5항목이 통째로 숨는다.
    expect(window.hiddenItemCount).toBe(5);
    expect(window.visible).toHaveLength(items.length - 5);
    expect(window.visible.some((i) => 'turnId' in i && i.turnId === 't0')).toBe(false);
    expect(window.visible.some((i) => 'turnId' in i && i.turnId === 't1')).toBe(true);
  });

  it('정확히 40턴이면 숨김 없음 · 0이면 모두 접힘 · 입력 배열 불변', () => {
    const exact = conversation(40, 1);
    const w = sliceRecentTurnItems(exact, 40);
    expect(w.visible).toBe(exact);
    expect(w.hiddenTurnCount).toBe(0);
    const zero = sliceRecentTurnItems(exact, 0);
    expect(zero.visible).toEqual([]);
    expect(zero.hiddenTurnCount).toBe(40);
    expect(exact).toHaveLength(160); // 턴당 4항목(사용자·도구 1·응답·턴 종료) × 40턴
  });

  it('turnId 없는 알림(notice)은 직전 턴에 붙고 맨 앞의 알림은 자기 묶음을 만든다(크래시 없음)', () => {
    const notice: ChatViewItem = { kind: 'notice', id: 'n1', at: AT2, level: 'info', text: '알림' };
    const leading: ChatViewItem = { kind: 'notice', id: 'n0', at: AT2, level: 'info', text: '앞 알림' };
    const items = [leading, ...turnItems('t0'), notice];
    const groups = groupChatItemsByTurn(items);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual([leading]);
    expect(groups[1]!.map((i) => i.id)).toEqual(['u:t0', 'a:t0', 'end:t0', 'n1']);
  });

  it('항목 1000개·짧은 턴 여러 개여도 턴 수 기준으로만 접는다', () => {
    const items = conversation(100, 5);
    const window = sliceRecentTurnItems(items, 40);
    expect(window.totalTurnCount).toBe(100);
    expect(window.hiddenTurnCount).toBe(60);
    expect(window.hiddenItemCount).toBe(60 * 8);
    expect(window.visible).toHaveLength(40 * 8);
  });
});

describe('TASK-194 REQ-3 + R1 REQ-1·2 NativeChatView SSR', () => {
  const render = (
    view: ChatView,
    extra: {
      readonly contextUsedPct?: number | null;
      readonly manualCompactionAvailable?: boolean;
      readonly onCompactContext?: () => void;
    } = {},
  ) =>
    renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: '지휘실 · Claude',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
        sessionKey: 's1',
        ...extra,
      }),
    );

  it('contextUsedPct=80이면 경보 배너 + 닫기 버튼이 보이고, 확인된 압축 경로가 없으면 수동 버튼은 없다', () => {
    const html = render(viewOf(assistantItems(3)), { contextUsedPct: 80, onCompactContext: noop });
    expect(html).toContain('chat-context-warn');
    expect(html).toContain('role="status"');
    expect(html).toContain('컨텍스트 사용량 80% — 대화가 길어져 한도 소모가 빨라집니다.');
    expect(html).toContain('✕');
    // TASK-194-R1 REQ-2: 확인된 어댑터 경로가 없으면 경보만 표시한다.
    expect(html).not.toContain('chat-context-compact');
    expect(html).not.toContain('요약 후 새 세션으로 이관');
    expect(html).not.toContain('컨텍스트 압축</button>');
  });

  it('manualCompactionAvailable=true + onCompactContext가 있을 때만 수동 [컨텍스트 압축] 버튼을 보여 준다', () => {
    const html = render(viewOf(assistantItems(3)), { contextUsedPct: 80, manualCompactionAvailable: true, onCompactContext: noop });
    expect(html).toContain('chat-context-compact');
    expect(html).toContain('컨텍스트 압축');
    expect(html).not.toContain('요약 후 새 세션으로 이관');
    // 경보가 필요 없는(74%) 상태면 버튼도 없다.
    const quiet = render(viewOf(assistantItems(3)), { contextUsedPct: 74, manualCompactionAvailable: true, onCompactContext: noop });
    expect(quiet).not.toContain('chat-context-compact');
  });

  it('NativeChatView는 일반 채팅 메시지로 압축 명령을 흉내 내지 않는다(슬래시 명령 전송 코드 없음)', () => {
    const src = read('components/session/NativeChatView.tsx');
    expect(src).not.toContain('/compact');
    expect(src).not.toContain('onCompactHandover');
    expect(src).toContain('manualCompactionAvailable');
  });

  it('contextUsedPct=74이면 경보 배너가 없다', () => {
    const html = render(viewOf(assistantItems(3)), { contextUsedPct: 74 });
    expect(html).not.toContain('chat-context-warn');
    expect(html).not.toContain('컨텍스트 사용량');
  });

  it('contextUsedPct 생략 시 마지막 턴 usage(contextUsed/contextSize)로 75% 이상을 판정한다', () => {
    const usage = { inputTokens: 10, outputTokens: 5, cachedInputTokens: null, thinkingTokens: 0, contextUsed: 80, contextSize: 100 };
    const html = render(viewOf(assistantItems(2), usage));
    expect(html).toContain('컨텍스트 사용량 80%');
  });

  it('턴이 40개를 넘으면 최근 40턴만 그리고 `이전 대화 더 보기` · `처음까지 모두 불러오기`를 맨 위에 둔다', () => {
    const AT2 = '2026-12-18T01:00:00.000Z';
    // 턴당 5항목(사용자·생각·도구·응답·턴 종료) × 100턴 = 500항목
    const items: ChatViewItem[] = [];
    for (let t = 0; t < 100; t += 1) {
      const turnId = `t${t}`;
      items.push({ kind: 'user', id: `u:${turnId}`, at: AT2, turnId, text: `질문 ${t}`, origin: 'user' });
      items.push({ kind: 'thinking', id: `th:${turnId}`, at: AT2, turnId, text: '생각', summarized: false, streaming: false, estimatedTokens: null });
      items.push({ kind: 'tool', id: `tool:${turnId}`, at: AT2, turnId, toolCallId: `tc:${turnId}`, toolKind: 'other', name: 'run', title: '명령', input: '', inputDeltaChars: 0, output: '', status: 'completed', exitCode: 0, changes: [], parentToolCallId: null, subagentLabel: null });
      items.push({ kind: 'assistant', id: `a:${turnId}`, at: AT2, turnId, markdown: `답변 ${t}`, streaming: false });
      items.push({ kind: 'turn-end', id: `end:${turnId}`, at: AT2, turnId, stopReason: 'end_turn', usage: null });
    }
    const html = render(viewOf(items));
    expect(html).toContain('chat-load-more');
    expect(html).toContain('이전 대화 더 보기');
    expect(html).toContain('처음까지 모두 불러오기');
    // 최근 40턴(질문 60~99)의 메시지·응답·도구가 함께 렌더된다.
    expect(html).toContain('질문 99');
    expect(html).toContain('답변 60');
    expect(html).toContain('질문 60');
    // 오래된 턴(0~59)은 렌더되지 않는다.
    expect(html).not.toContain('질문 59');
    expect(html).not.toContain('답변 0');
  });

  it('40턴 이하면 더 보기 버튼이 없다 — 턴당 항목이 많아도 턴 수 기준이다', () => {
    const AT2 = '2026-12-18T01:00:00.000Z';
    const items: ChatViewItem[] = [];
    for (let t = 0; t < 40; t += 1) {
      const turnId = `t${t}`;
      items.push({ kind: 'user', id: `u:${turnId}`, at: AT2, turnId, text: `질문 ${t}`, origin: 'user' });
      items.push({ kind: 'assistant', id: `a:${turnId}`, at: AT2, turnId, markdown: `답변 ${t}`, streaming: false });
      items.push({ kind: 'turn-end', id: `end:${turnId}`, at: AT2, turnId, stopReason: 'end_turn', usage: null });
    }
    const html = render(viewOf(items));
    expect(html).not.toContain('chat-load-more');
    expect(html).not.toContain('처음까지 모두 불러오기');
    expect(html).toContain('질문 0');
  });

  it('세션이 바뀌면 턴 경량 렌더 창을 40턴으로 리셋한다', () => {
    const src = read('components/session/NativeChatView.tsx');
    expect(src).toContain('setVisibleTurns(CHAT_WINDOW_PAGE_SIZE);');
    expect(src).toContain('setContextWarnDismissed(false);');
    expect(src).toContain('setVisibleTurns((count) => count + CHAT_WINDOW_PAGE_SIZE)');
    expect(src).toContain('sliceRecentTurnItems(view.items, visibleTurns)');
  });
});

describe('TASK-194 REQ-3 DEC-33 규칙 검증', () => {
  const HEX = /#[0-9a-fA-F]{3,8}\b/;

  it('layout.css에 HEX 컬러가 없고 신규 클래스 4종이 정의돼 있다', () => {
    const css = stripComments(read('styles/layout.css'));
    expect(css).not.toMatch(HEX);
    for (const cls of ['.chat-context-warn', '.chat-load-more', '.acting-turn-badge', '.lazy-loading']) {
      expect(css).toContain(cls);
    }
  });

  it('NativeChatView.tsx·chat-stream.ts·failover.ts에 JSX 인라인 style=이 없다', () => {
    for (const file of ['components/session/NativeChatView.tsx', 'logic/chat-stream.ts', 'logic/failover.ts']) {
      expect(read(file), file).not.toMatch(/\sstyle=\{/);
    }
  });

  it('신규 테스트 대상 CSS 추가분은 tokens.css 변수만 사용한다(HEX 0건)', () => {
    const css = stripComments(read('styles/layout.css'));
    const tail = css.slice(css.indexOf('.nav-acting-status'));
    expect(tail).not.toMatch(HEX);
    expect(tail).not.toMatch(/\brgb\(/);
    expect(tail).toContain('var(--st-warn)');
    expect(tail).toContain('var(--radius-md)');
  });
});
