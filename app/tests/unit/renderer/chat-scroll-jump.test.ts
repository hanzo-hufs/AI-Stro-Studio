/**
 * TASK-326(v1.7.0): 채팅창 카카오톡식 스마트 자동 스크롤 & 과거 열람 중 `↓ 새 메시지` 플로팅 점프 팝업.
 * - REQ-1: `isAtChatBottom` 경계값, 최신 vs 과거 새 메시지 상태 전이, 과거 기록 prepend 비트리거, 세션 전환 초기화, 플로팅 팝업 SSR 렌더.
 * - REQ-2: `DEC-33` 정적 검사(`v17-ui.css` HEX 0건 · TSX 인라인 `style=` 0건).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CHAT_BOTTOM_THRESHOLD_PX,
  ChatNewMessagePopup,
  NEW_MESSAGE_PREVIEW_MAX_CHARS,
  NativeChatView,
  createChatScrollJumpState,
  formatChatMessagePreview,
  isAtChatBottom,
  markChatJumpedToBottom,
  reconcileChatScrollItems,
  reconcileChatScrollPosition,
} from '../../../src/renderer/components/session/NativeChatView';
import {
  emptyChatView,
  prependHistory,
  type ChatView,
  type ChatViewItem,
} from '../../../src/renderer/logic/chat-stream';

const noop = () => undefined;
const AT = '2026-12-19T11:00:00.000Z';
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

function userItem(id: string, text: string, turnId = id): ChatViewItem {
  return { kind: 'user', id, at: AT, turnId, text, origin: 'user' };
}

function assistantItem(id: string, markdown: string, streaming = false, turnId = id): ChatViewItem {
  return { kind: 'assistant', id, at: AT, turnId, markdown, streaming };
}

function toolItem(id: string, title: string, output = '', status: 'running' | 'completed' = 'completed', turnId = id): ChatViewItem {
  return {
    kind: 'tool',
    id,
    at: AT,
    turnId,
    toolCallId: id,
    toolKind: 'other',
    name: 'run',
    title,
    input: '',
    inputDeltaChars: 0,
    output,
    status,
    exitCode: status === 'completed' ? 0 : null,
    changes: [],
    parentToolCallId: null,
    subagentLabel: null,
  };
}

function turnEndItem(turnId: string): ChatViewItem {
  return { kind: 'turn-end', id: `end:${turnId}`, at: AT, turnId, stopReason: 'end_turn', usage: null };
}

describe('TASK-326 REQ-1 isAtChatBottom 경계값', () => {
  it('기본 임계 거리 48px에서 0·48은 true, 49는 false를 반환한다', () => {
    expect(CHAT_BOTTOM_THRESHOLD_PX).toBe(48);
    expect(isAtChatBottom({ scrollTop: 500, clientHeight: 500, scrollHeight: 1000 })).toBe(true);
    expect(isAtChatBottom({ scrollTop: 452, clientHeight: 500, scrollHeight: 1000 })).toBe(true);
    expect(isAtChatBottom({ scrollTop: 451, clientHeight: 500, scrollHeight: 1000 })).toBe(false);
    expect(isAtChatBottom({ scrollTop: 0, clientHeight: 600, scrollHeight: 400 })).toBe(true);
    expect(isAtChatBottom({ scrollTop: 530, clientHeight: 500, scrollHeight: 1000 })).toBe(true);
  });

  it('커스텀 thresholdPx와 비유한(NaN/Infinity) 입력을 안전하게 처리한다', () => {
    expect(isAtChatBottom({ scrollTop: 500, clientHeight: 500, scrollHeight: 1000 }, 0)).toBe(true);
    expect(isAtChatBottom({ scrollTop: 499, clientHeight: 500, scrollHeight: 1000 }, 0)).toBe(false);
    expect(isAtChatBottom({ scrollTop: 400, clientHeight: 500, scrollHeight: 1000 }, 100)).toBe(true);
    expect(isAtChatBottom({ scrollTop: Number.NaN, clientHeight: 500, scrollHeight: 1000 })).toBe(false);
    expect(isAtChatBottom({ scrollTop: 0, clientHeight: 500, scrollHeight: Number.POSITIVE_INFINITY })).toBe(false);
  });
});

describe('TASK-326 REQ-1 formatChatMessagePreview 36자 말줄임', () => {
  it('36자 이하는 원문 유지, 37자 이상은 36자 이내로 말줄임표(…)를 붙인다', () => {
    expect(NEW_MESSAGE_PREVIEW_MAX_CHARS).toBe(36);
    const exact36 = '가'.repeat(36);
    expect(formatChatMessagePreview(assistantItem('a1', exact36))).toBe(exact36);

    const long50 = '가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하';
    const truncated = formatChatMessagePreview(assistantItem('a2', long50));
    expect(truncated).not.toBeNull();
    expect(Array.from(truncated!).length).toBeLessThanOrEqual(36);
    expect(truncated!.endsWith('…')).toBe(true);
  });

  it('여러 줄·마크다운 기호·HTML 주석을 1줄 미리보기로 정리하고 turn-end·thinking은 null을 반환한다', () => {
    const md = '## 완료 보고\n<!-- USER-CHOICE: {"title":"x"} -->\n**테스트**가 모두 통과했습니다.';
    expect(formatChatMessagePreview(assistantItem('a3', md))).toBe('완료 보고 테스트가 모두 통과했습니다.');
    expect(formatChatMessagePreview(toolItem('t1', 'vitest 실행'))).toBe('vitest 실행');
    expect(formatChatMessagePreview(turnEndItem('t1'))).toBeNull();
    expect(formatChatMessagePreview({ kind: 'thinking', id: 'th1', at: AT, turnId: 't1', text: '내부 추론 과정입니다', streaming: true, summarized: false, estimatedTokens: null })).toBeNull();
  });

  it('과거 열람 중(atBottom=false)에는 thinking 델타만으로 새 메시지 팝업을 띄우지 않는다', () => {
    const base = [userItem('u1', '안녕'), assistantItem('a1', '이전 답변')];
    let state = createChatScrollJumpState(base);
    state = reconcileChatScrollPosition(state, { scrollTop: 0, clientHeight: 400, scrollHeight: 1200 });
    const withThinking = [...base, { kind: 'thinking' as const, id: 'th2', at: AT, turnId: 't2', text: '생각 과정 텍스트', streaming: true, summarized: false, estimatedTokens: null }];
    const step = reconcileChatScrollItems(state, withThinking);
    expect(step.state.unreadCount).toBe(0);
    expect(step.state.preview).toBeNull();
  });
});

describe('TASK-326 REQ-1 최신 vs 과거 열람 상태 전이 · prepend 비트리거 · 초기화', () => {
  it('최신 메시지 열람 중(atBottom=true)에는 새 메시지·스트리밍 델타마다 자동 스크롤을 요청하고 팝업은 띄우지 않는다', () => {
    const initial = [userItem('u1', '안녕')];
    let state = createChatScrollJumpState(initial);

    const step1 = reconcileChatScrollItems(state, [...initial, assistantItem('a1', '응답 시작', true)]);
    expect(step1.shouldAutoScroll).toBe(true);
    expect(step1.state.atBottom).toBe(true);
    expect(step1.state.unreadCount).toBe(0);
    expect(step1.state.preview).toBeNull();

    const step2 = reconcileChatScrollItems(step1.state, [...initial, assistantItem('a1', '응답 시작 — 델타 추가', true)]);
    expect(step2.shouldAutoScroll).toBe(true);
    expect(step2.state.unreadCount).toBe(0);

    const step3 = reconcileChatScrollItems(step2.state, [...initial, assistantItem('a1', '응답 시작 — 델타 추가', false), toolItem('tl1', '테스트 실행', 'ok')]);
    expect(step3.shouldAutoScroll).toBe(true);
    expect(step3.state.unreadCount).toBe(0);
  });

  it('과거 채팅 열람 중(atBottom=false)에는 자동 스크롤을 금지하고 새 메시지 카운트·미리보기를 누적한다', () => {
    const base = [userItem('u1', '질문 1'), assistantItem('a1', '답변 1')];
    let state = createChatScrollJumpState(base);

    // 사용자가 위로 스크롤(바닥에서 240px 떨어짐)
    state = reconcileChatScrollPosition(state, { scrollTop: 260, clientHeight: 500, scrollHeight: 1000 });
    expect(state.atBottom).toBe(false);
    expect(state.unreadCount).toBe(0);

    // 1) 어시스턴트 스트리밍 시작
    const r1 = reconcileChatScrollItems(state, [...base, assistantItem('a2', '새 응답 첫 줄', true)]);
    expect(r1.shouldAutoScroll).toBe(false);
    expect(r1.state.atBottom).toBe(false);
    expect(r1.state.unreadCount).toBe(1);
    expect(r1.state.preview).toBe('새 응답 첫 줄');

    // 2) 같은 어시스턴트 항목의 스트리밍 델타는 카운트를 중복 증가시키지 않고 미리보기만 갱신한다
    const r2 = reconcileChatScrollItems(r1.state, [...base, assistantItem('a2', '새 응답 첫 줄 이어서 작성됨', true)]);
    expect(r2.shouldAutoScroll).toBe(false);
    expect(r2.state.unreadCount).toBe(1);
    expect(r2.state.preview).toBe('새 응답 첫 줄 이어서 작성됨');

    // 3) turn-end는 메시지 건수를 부풀리지 않는다
    const r3 = reconcileChatScrollItems(r2.state, [...base, assistantItem('a2', '새 응답 첫 줄 이어서 작성됨', false), turnEndItem('a2')]);
    expect(r3.shouldAutoScroll).toBe(false);
    expect(r3.state.unreadCount).toBe(1);

    // 4) 새 도구 결과 + 인계 메시지 도착 → 3건 누적
    const r4 = reconcileChatScrollItems(r3.state, [
      ...base,
      assistantItem('a2', '새 응답 첫 줄 이어서 작성됨', false),
      turnEndItem('a2'),
      toolItem('tl2', '빌드 확인', '0 errors'),
      { kind: 'user', id: 'u2', at: AT, turnId: 'u2', text: '후속 질문', origin: 'handover' },
    ]);
    expect(r4.shouldAutoScroll).toBe(false);
    expect(r4.state.unreadCount).toBe(3);
    expect(r4.state.preview).toBe('후속 질문');

    // 5) 팝업 클릭 시 하단 복원 + 팝업 즉시 닫힘
    const jumped = markChatJumpedToBottom(r4.state);
    expect(jumped.atBottom).toBe(true);
    expect(jumped.unreadCount).toBe(0);
    expect(jumped.preview).toBeNull();
  });

  it('과거 열람 중 기존 마지막 항목에 스트리밍 델타가 도착해도 팝업을 띄우고 강제 스크롤은 하지 않는다', () => {
    const base = [assistantItem('a1', '작성 중', true)];
    let state = createChatScrollJumpState(base);
    state = reconcileChatScrollPosition(state, { scrollTop: 100, clientHeight: 500, scrollHeight: 1000 });

    const r1 = reconcileChatScrollItems(state, [assistantItem('a1', '작성 중 — 새 토큰 도착', true)]);
    expect(r1.shouldAutoScroll).toBe(false);
    expect(r1.state.unreadCount).toBe(1);
    expect(r1.state.preview).toBe('작성 중 — 새 토큰 도착');
  });

  it('사용자가 직접 스크롤해 바닥(<= 48px)에 도달하면 팝업이 자동으로 닫힌다', () => {
    const base = [userItem('u1', '질문')];
    let state = createChatScrollJumpState(base);
    state = reconcileChatScrollPosition(state, { scrollTop: 100, clientHeight: 500, scrollHeight: 1000 });
    state = reconcileChatScrollItems(state, [...base, assistantItem('a1', '새 답변')]).state;
    expect(state.unreadCount).toBe(1);

    // 아직 49px 남음 → 팝업 유지
    state = reconcileChatScrollPosition(state, { scrollTop: 451, clientHeight: 500, scrollHeight: 1000 });
    expect(state.atBottom).toBe(false);
    expect(state.unreadCount).toBe(1);

    // 정확히 48px 도달 → 자동 닫힘
    state = reconcileChatScrollPosition(state, { scrollTop: 452, clientHeight: 500, scrollHeight: 1000 });
    expect(state.atBottom).toBe(true);
    expect(state.unreadCount).toBe(0);
    expect(state.preview).toBeNull();
  });

  it('과거 기록 불러오기(prependHistory) 때는 새 메시지 팝업을 오탐 띄우지 않는다', () => {
    const baseView: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      hasMore: true,
      items: [userItem('u10', '최근 질문'), assistantItem('a10', '최근 답변')],
    };
    let state = createChatScrollJumpState(baseView.items);
    // 과거 기록 버튼을 누르기 위해 맨 위로 스크롤
    state = reconcileChatScrollPosition(state, { scrollTop: 0, clientHeight: 500, scrollHeight: 1200 });
    expect(state.atBottom).toBe(false);

    const prepended = prependHistory(
      baseView,
      [
        { kind: 'user', id: 'u1', at: AT, turnId: 't1', text: '오래된 질문', origin: 'user' },
        { kind: 'assistant', id: 'a1', at: AT, turnId: 't1', markdown: '오래된 답변' },
      ],
      false,
    );
    const afterPrepend = reconcileChatScrollItems(state, prepended.items);
    expect(afterPrepend.shouldAutoScroll).toBe(false);
    expect(afterPrepend.state.unreadCount).toBe(0);
    expect(afterPrepend.state.preview).toBeNull();

    // prepend와 동시에 끝에 진짜 새 메시지 1건이 붙으면 1건만 집계한다
    const withOneNew = reconcileChatScrollItems(state, [...prepended.items, assistantItem('a11', '진짜 새 답변')]);
    expect(withOneNew.shouldAutoScroll).toBe(false);
    expect(withOneNew.state.unreadCount).toBe(1);
    expect(withOneNew.state.preview).toBe('진짜 새 답변');
  });

  it('세션 전환 시 createChatScrollJumpState로 누적 카운트·팝업을 초기화하고 NativeChatView도 sessionKey 변경에서 초기화한다', () => {
    const sessionA = [userItem('a-u1', '세션 A')];
    let state = createChatScrollJumpState(sessionA);
    state = reconcileChatScrollPosition(state, { scrollTop: 0, clientHeight: 400, scrollHeight: 1000 });
    state = reconcileChatScrollItems(state, [...sessionA, assistantItem('a-r1', '세션 A 새 메시지')]).state;
    expect(state.unreadCount).toBe(1);

    const sessionB = createChatScrollJumpState([userItem('b-u1', '세션 B 기존 기록')]);
    expect(sessionB.atBottom).toBe(true);
    expect(sessionB.unreadCount).toBe(0);
    expect(sessionB.preview).toBeNull();

    const src = readRenderer('components/session/NativeChatView.tsx');
    expect(src).toContain('prevSessionKeyRef.current !== sessionKey');
    expect(src).toContain('setNewMsgPopup({ count: 0, preview: null });');
  });
});

describe('TASK-326 REQ-2 플로팅 `↓ 새 메시지` 팝업 SSR 렌더', () => {
  it('ChatNewMessagePopup은 count > 0일 때 ↓ 새 메시지·건수·미리보기·접근성 속성을 렌더하고 0이면 비운다', () => {
    const openHtml = renderToStaticMarkup(
      createElement(ChatNewMessagePopup, {
        count: 3,
        preview: '방금 도착한 응답 미리보기',
        onJump: noop,
      }),
    );
    expect(openHtml).toContain('v17-chat-new-msg-popup');
    expect(openHtml).toContain('↓ 새 메시지');
    expect(openHtml).toContain('>3<');
    expect(openHtml).toContain('방금 도착한 응답 미리보기');
    expect(openHtml).toContain('type="button"');
    expect(openHtml).toContain('data-session-find-ignore="true"');
    expect(openHtml).toContain('aria-label="새 메시지 3건: 방금 도착한 응답 미리보기 — 맨 아래로 이동"');

    const closedHtml = renderToStaticMarkup(
      createElement(ChatNewMessagePopup, { count: 0, preview: null, onJump: noop }),
    );
    expect(closedHtml).toBe('');
  });

  it('NativeChatView 초기 SSR 렌더(최신 하단 고정)에는 `↓ 새 메시지` 팝업을 띄우지 않는다', () => {
    const view: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [userItem('u1', '안녕'), assistantItem('a1', '안녕하세요')],
    };
    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: 'Gemini',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
        sessionKey: 's-initial',
      }),
    );
    expect(html).toContain('안녕하세요');
    expect(html).not.toContain('v17-chat-new-msg-popup');
    expect(html).not.toContain('↓ 새 메시지');
  });
});

describe('TASK-326 DEC-33 정적 검사 (HEX=0 · JSX 인라인 style=0)', () => {
  it('v17-ui.css에 HEX 색상 리터럴이 0건이고 중앙 플로팅 새 메시지 팝업 스타일이 토큰만 사용한다', () => {
    const css = stripComments(readRenderer('styles/v17-ui.css'));
    expect(css).not.toMatch(HEX);
    expect(css).toContain('.v17-chat-new-msg-popup');
    expect(css).toContain('.v17-chat-new-msg-lead');
    expect(css).toContain('.v17-chat-new-msg-count');
    expect(css).toContain('.v17-chat-new-msg-preview');
    expect(css).toMatch(/\.v17-chat-new-msg-popup\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*12px;[^}]*align-self:\s*center;/);
    expect(css).toContain('var(--accent)');
    expect(css).toContain('var(--bg-elevated)');
    expect(css).toContain('var(--radius-pill)');
  });

  it('NativeChatView.tsx에 JSX 인라인 style= 속성이 0건이다', () => {
    const tsx = stripComments(readRenderer('components/session/NativeChatView.tsx'));
    expect(tsx).not.toMatch(/\sstyle=\{/);
  });
});

describe('TASK-363 초기·재마운트·전환·비동기 로드 최하단 스크롤 회귀', () => {
  it('1) 이미 채워진 상태로 최초 마운트·재마운트 시 INITIAL_SESSION_KEY 센티넬과 useIsomorphicLayoutEffect로 맨 아래 스냅 및 rAF 보정을 보장한다', () => {
    const src = readRenderer('components/session/NativeChatView.tsx');
    expect(src).toContain("const INITIAL_SESSION_KEY = Symbol('initial-session');");
    expect(src).toContain('const useIsomorphicLayoutEffect = typeof window !== \'undefined\' ? useLayoutEffect : useEffect;');
    expect(src).toContain('useRef<string | undefined | typeof INITIAL_SESSION_KEY>(INITIAL_SESSION_KEY)');
    expect(src).toContain('useIsomorphicLayoutEffect(() => {');
    expect(src).toContain('const isInitialOrSwitch = prevSessionKeyRef.current !== sessionKey;');
    expect(src).toContain('scrollToBottomSettled');
    expect(src).toContain('showJumpRef.current = false;');
    expect(src).toContain('setShowJump(false);');
    expect(src).toContain('requestAnimationFrame');
    expect(src).toContain('cancelAnimationFrame');
    expect(src).toContain('if (el) startBottomSettle(el);');

    const populated: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [userItem('u1', '이전 질문'), assistantItem('a1', '최신 답변')],
    };
    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view: populated,
        aiName: 'Gemini',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
        sessionKey: 's-remount',
      }),
    );
    expect(html).toContain('최신 답변');
    expect(html).not.toContain('v17-chat-new-msg-popup');
  });

  it('2) sessionKey 전환 시 이전 세션의 스크롤·팝업 상태를 초기화하고 새 세션 맨 아래로 즉시 이동한다', () => {
    const src = readRenderer('components/session/NativeChatView.tsx');
    expect(src).toContain('prevSessionKeyRef.current = sessionKey;');
    expect(src).toContain('scrollStateRef.current = createChatScrollJumpState(view.items);');
    expect(src).toContain('setNewMsgPopup({ count: 0, preview: null });');

    const sessionA = createChatScrollJumpState([userItem('a1', '세션 A 질문')]);
    const scrolledUpA = reconcileChatScrollPosition(sessionA, { scrollTop: 0, clientHeight: 400, scrollHeight: 1200 });
    const withUnreadA = reconcileChatScrollItems(scrolledUpA, [userItem('a1', '세션 A 질문'), assistantItem('a2', '세션 A 새 답변')]).state;
    expect(withUnreadA.atBottom).toBe(false);
    expect(withUnreadA.unreadCount).toBe(1);

    const sessionB = createChatScrollJumpState([userItem('b1', '세션 B 질문'), assistantItem('b2', '세션 B 최신 답변')]);
    expect(sessionB.atBottom).toBe(true);
    expect(sessionB.unreadCount).toBe(0);
    expect(sessionB.preview).toBeNull();
  });

  it('3) 빈 상태(items: [])로 마운트된 뒤 초기 기록이 도착하면 pinned(atBottom=true)일 때 맨 아래로 스냅한다', () => {
    const src = readRenderer('components/session/NativeChatView.tsx');
    expect(src).toContain('const isInitialLoadFromEmpty = scrollStateRef.current.lastLength === 0 && view.items.length > 0;');
    expect(src).toContain('if (visible && (isInitialOrSwitch || isInitialLoadFromEmpty || !wasVisible)) {');

    const emptyState = createChatScrollJumpState([]);
    expect(emptyState.lastLength).toBe(0);
    expect(emptyState.atBottom).toBe(true);

    const arrived = reconcileChatScrollItems(emptyState, [userItem('u1', '첫 질문'), assistantItem('a1', '첫 답변')]);
    expect(arrived.shouldAutoScroll).toBe(true);
    expect(arrived.state.atBottom).toBe(true);
    expect(arrived.state.unreadCount).toBe(0);

    // 과거 열람 중 들어온 응답은 강제로 끌어내리지 않는다.
    const unpinnedEmpty = { ...emptyState, atBottom: false };
    const arrivedUnpinned = reconcileChatScrollItems(unpinnedEmpty, [assistantItem('a1', '첫 답변')]);
    expect(arrivedUnpinned.shouldAutoScroll).toBe(false);
    expect(arrivedUnpinned.state.atBottom).toBe(false);
  });

  it('4) 사용자가 위로 스크롤해 과거 대화를 읽는 중 새 메시지가 오면 자동 스크롤하지 않고 ↓ 새 메시지 팝업을 유지한다', () => {
    const initial = [userItem('u1', '질문 1'), assistantItem('a1', '답변 1')];
    let state = createChatScrollJumpState(initial);
    state = reconcileChatScrollPosition(state, { scrollTop: 120, clientHeight: 400, scrollHeight: 1200 });
    expect(state.atBottom).toBe(false);

    const next = reconcileChatScrollItems(state, [...initial, assistantItem('a2', '실시간 새 답변')]);
    expect(next.shouldAutoScroll).toBe(false);
    expect(next.state.atBottom).toBe(false);
    expect(next.state.unreadCount).toBe(1);
    expect(next.state.preview).toBe('실시간 새 답변');
  });
});
