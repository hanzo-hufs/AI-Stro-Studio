/**
 * TASK-435(DEC-533): 클라이언트 경량화·성능 최적화 배치 A 회귀 테스트.
 * - REQ-1: NativeChatView O(1) 맵 · <ThinkingTimer> 리프 분리 + 가시성 게이트 · MarkdownView/완료 카드 React.memo · 완료 턴 레이아웃 격리
 * - REQ-2: WorkTreeView 이중 load() 통합 · requestSeqRef 레이스 가드 · areMeasuredEdgesEqual · 1-RAF 병합 · 첫 열 노드만 순회
 * - REQ-3: OfficeView bots/layout useMemo 안정화 · 정적 모드/.svg-zone-tag.alert 애니메이션 가드
 * - DEC-33: 인라인 style= 0건 · 신규 CSS HEX 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownView } from '../../src/renderer/components/common/MarkdownView';
import { NativeChatView, ThinkingTimer } from '../../src/renderer/components/session/NativeChatView';
import { areMeasuredEdgesEqual, WorkTreeView } from '../../src/renderer/components/worktree/WorkTreeView';
import { OfficeView } from '../../src/renderer/components/office/OfficeView';
import { DEMO_QUOTA } from '../../src/renderer/data/demo';
import { CHAT_WINDOW_PAGE_SIZE, emptyChatView, type ChatView, type ChatViewItem } from '../../src/renderer/logic/chat-stream';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';
import { DEMO_WORK_TREE } from '../../src/renderer/logic/work-tree';

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState) };
});

const noop = () => undefined;
const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');
const HEX_LITERAL = /#[0-9a-fA-F]{3,8}\b/g;

describe('TASK-441 회귀', () => {
  it('접힌 이전 턴과 중복 ID가 있어도 피드백을 전송한 카드만 완료로 표시한다', () => {
    const at = '2026-12-20T09:00:00.000Z';
    const history = Array.from({ length: CHAT_WINDOW_PAGE_SIZE }, (_, index): ChatViewItem => ({
      kind: 'user', id: `u-${index}`, turnId: `t-${index}`, at, origin: 'user', text: `이전 질문 ${index}`,
    }));
    const sentCard = {
      kind: 'assistant', id: 'duplicate', turnId: 't-sent', at, streaming: false,
      markdown: '첫 초안\n<!-- FEEDBACK: {"title":"초안"} -->',
    } as const;
    const view: ChatView = {
      ...emptyChatView(),
      items: [
        ...history,
        sentCard,
        { kind: 'user', id: 'u-sent', turnId: 't-feedback', at, origin: 'user', text: '[초안 피드백: 초안]\n사항 1: 의견' },
        { ...sentCard, turnId: 't-unsent', markdown: '둘째 초안\n<!-- FEEDBACK: {"title":"초안"} -->' },
      ],
    };
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view, aiName: 'Gemini', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
      onSendFeedback: () => true,
      onStageFeedbackImage: async () => ({ ok: true, path: null, error: null }),
    }));
    expect(html).not.toContain('data-item-id="u-0"');
    expect(html).toContain('첫 초안');
    expect(html).toContain('둘째 초안');
    expect(html.match(/feedback-card-sent/g) ?? []).toHaveLength(1);
    expect(html.indexOf('피드백 전송됨')).toBeLessThan(html.indexOf('둘째 초안'));
  });

  it('프로젝트 전환과 조회 실패에서 이전 목록을 숨기고 동일 프로젝트 실패에서는 목록을 유지한다', () => {
    const render = (projectId: string, requestProjectId: string, data: typeof DEMO_WORK_TREE | null, loading: boolean, error: string | null) => {
      // SSR에서 이전 조회가 남아 있는 렌더 시점의 상태를 주입한다.
      vi.mocked(useState).mockImplementationOnce(() => [{
        projectId: requestProjectId,
        data,
        loading,
        error,
      }, noop]);
      return renderToStaticMarkup(createElement(WorkTreeView, { projectId, demo: false }));
    };

    const switching = render('B', 'A', DEMO_WORK_TREE, false, 'A 조회 실패');
    expect(switching).toContain('class="wt-loading"');
    expect(switching).not.toContain('A 조회 실패');
    expect(switching).not.toContain('data-node-id=');

    const pending = render('B', 'B', null, true, null);
    expect(pending).toContain('class="wt-loading"');
    expect(pending).not.toContain('data-node-id=');

    const failed = render('B', 'B', null, false, 'B 조회 실패');
    expect(failed).toContain('class="wt-error-state"');
    expect(failed).toContain('B 조회 실패');
    expect(failed).not.toContain('data-node-id=');

    const refreshFailed = render('A', 'A', DEMO_WORK_TREE, false, 'A 새로고침 실패');
    expect(refreshFailed).toContain('data-node-id=');
    expect(refreshFailed).toContain('A 새로고침 실패');
    expect(refreshFailed).not.toContain('class="wt-error-state"');
  });
});

describe('TASK-435 REQ-1: 채팅 스트리밍·숨김 세션 CPU·장기 DOM 비용 절감', () => {
  it('NativeChatView.tsx: 전체 이력의 객체 참조 인덱스, ThinkingTimer 분리 및 가시성 제어', () => {
    const chat = readRenderer('components/session/NativeChatView.tsx');
    expect(chat).not.toContain('visible.indexOf(');
    expect(chat).toContain('const itemIndexByReference = useMemo(');
    expect(chat).toContain('itemIndexByReference.get(item)');
    expect(chat).toContain('export function ThinkingTimer(');
    expect(chat).toContain('const pageVisible = usePageVisible();');
    expect(chat).toContain('const active = visible && pageVisible;');
    expect(chat).toContain('if (!active) return;');
    expect(chat).toContain('startThinkingTicker(() => setNow(Date.now()))');
    // 루트 NativeChatView 본문에서 1초 타이머(thinkingActive) 제거 확인
    expect(chat).not.toContain('const thinkingActive =');
  });

  it('SessionStage.tsx: <NativeChatView>에 visible={slot !== \'hidden\'} prop을 전달한다', () => {
    const stage = readRenderer('components/session/SessionStage.tsx');
    expect(stage).toMatch(/<NativeChatView[\s\S]*?visible=\{slot !== 'hidden'\}/);
  });

  it('MarkdownView 및 NativeChatView 완료 카드가 React.memo로 격리되어 있다', () => {
    const md = readRenderer('components/common/MarkdownView.tsx');
    expect(md).toContain('export const MarkdownView = memo(function MarkdownView(');
    expect((MarkdownView as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));

    const chat = readRenderer('components/session/NativeChatView.tsx');
    expect(chat).toContain('const ToolCard = memo(function ToolCard(');
    expect(chat).toContain('const ApprovalCard = memo(function ApprovalCard(');
    expect(chat).toContain('const ApprovalReviewFold = memo(function ApprovalReviewFold(');
    expect(chat).toContain('const ActivityGroupCard = memo(function ActivityGroupCard(');
    expect(chat).toContain('const ChatItemCard = memo(function ChatItemCard(');
  });

  it('chat-extras.css에서 완료 턴을 레이아웃 격리하고 HEX를 사용하지 않는다', () => {
    const css = readRenderer('styles/chat-extras.css');
    // 화면 밖 완료 턴의 임시 높이가 실제 높이로 바뀔 때 상향 스크롤이 튀는 회귀를 막는다.
    const settledRule = css.match(/\.stream > \.is-settled-turn\s*\{([^}]+)\}/)?.[1];
    expect(settledRule).toContain('contain: layout style paint;');
    expect(settledRule).not.toMatch(/content-visibility|contain-intrinsic-size/);
    expect(css.match(HEX_LITERAL) ?? []).toHaveLength(0);
  });

  it('SSR: 과거 완료 턴에는 is-settled-turn이 붙고 마지막 스트리밍 턴·열린 승인에는 붙지 않는다', () => {
    const view: ChatView = {
      ...emptyChatView('BUSY'),
      items: [
        { kind: 'user', id: 'u-1', turnId: 't-1', at: '2026-12-20T09:00:00.000Z', origin: 'user', text: '이전 질문' },
        { kind: 'assistant', id: 'a-1', turnId: 't-1', at: '2026-12-20T09:00:05.000Z', markdown: '이전 완료 답변', streaming: false },
        {
          kind: 'approval',
          id: 'ap-1',
          turnId: 't-2',
          at: '2026-12-20T09:00:10.000Z',
          approvalId: 'appr-1',
          approvalKind: 'tool',
          toolName: 'bash',
          title: '승인 대기',
          detail: 'ls',
          changes: [],
          allowed: ['allow-once', 'deny'],
          gateRules: [],
          outcome: null,
        },
        { kind: 'assistant', id: 'a-2', turnId: 't-2', at: '2026-12-20T09:00:12.000Z', markdown: '작성 중...', streaming: true },
      ],
    };
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view,
      aiName: 'Gemini',
      loadingMore: false,
      onLoadMore: noop,
      onDecide: noop,
      onRetry: noop,
      onOpenMedia: noop,
    }));
    expect(html).toContain('turn user is-settled-turn');
    expect(html).toContain('turn ai is-settled-turn');
    expect(html).not.toContain('approval-card is-settled-turn');
    expect(html).toContain('ai-body streaming');
    const timerHtml = renderToStaticMarkup(createElement(ThinkingTimer, {
      startedAt: '2026-12-20T09:00:00.000Z',
      visible: false,
      animationsEnabled: true,
      announce: true,
    }));
    expect(timerHtml).toContain('thinking-progress');
  });
});

describe('TASK-435 REQ-2: 작업 트리 중복 조회 제거 · 레이스 가드 · 연결선 RAF 병합', () => {
  it('WorkTreeView.tsx: 이중 load() effect가 1개로 통합되고 requestSeqRef 레이스 가드·1-RAF 병합이 적용된다', () => {
    const src = readRenderer('components/worktree/WorkTreeView.tsx');
    const loadEffectMatches = src.match(/void load\(\);/g) ?? [];
    expect(loadEffectMatches).toHaveLength(1); // 단일 useEffect (이중 effect 통합 완료)
    expect(src).toContain('const requestSeqRef = useRef(0);');
    expect(src).toContain('const seq = requestSeqRef.current + 1;');
    expect(src).toContain('if (requestSeqRef.current !== seq) return;');
    expect(src).toContain('areMeasuredEdgesEqual(prev, nextEdges)');
    expect(src).toContain('const measureRafRef = useRef<number | null>(null);');
    expect(src).toContain('if (measureRafRef.current !== null) return;');
    expect(src).toContain('window.cancelAnimationFrame(measureRafRef.current);');
    // T×V 전체 cards 순회 대신 첫 열 노드만 조회
    expect(src).not.toContain('const firstIds = new Set(');
    expect(src).toContain("firstColumn.querySelectorAll<HTMLElement>('[data-node-id]').forEach((el) => {");
  });

  it('areMeasuredEdgesEqual: 동일한 좌표 배열이면 true, 변경 시 false 반환', () => {
    const a = [{ id: 't1->n1', kind: 'topic' as const, from: 't1', to: 'n1', d: 'M 0 0 C 1 0, 1 1, 2 1' }];
    const b = [{ id: 't1->n1', kind: 'topic' as const, from: 't1', to: 'n1', d: 'M 0 0 C 1 0, 1 1, 2 1' }];
    const c = [{ id: 't1->n1', kind: 'topic' as const, from: 't1', to: 'n1', d: 'M 0 0 C 1 0, 1 2, 2 2' }];
    expect(areMeasuredEdgesEqual(a, a)).toBe(true);
    expect(areMeasuredEdgesEqual(a, b)).toBe(true);
    expect(areMeasuredEdgesEqual(a, c)).toBe(false);
    expect(areMeasuredEdgesEqual(a, [])).toBe(false);
  });
});

describe('TASK-435 REQ-3: 2D 오피스 장면 참조 안정화 & 정적 애니메이션 가드', () => {
  it('OfficeView.tsx: layout · onFloor · bots가 useMemo로 안정화되고 정적 모드에 is-static 클래스가 부여된다', () => {
    const office = readRenderer('components/office/OfficeView.tsx');
    expect(office).toContain('const layout = useMemo(() => officeLayout(activeSessions.length), [activeSessions.length]);');
    expect(office).toContain('const onFloor = useMemo(() =>');
    expect(office).toContain('const bots = useMemo(() => onFloor.map(');
    expect(office).toContain("animated ? '' : ' is-static'");

    const head = { key: 'role-0', title: 'Head', sessionId: 's-0', role: { rank: 'Head' as const, dept: '지휘실', cli: 'codex' as const, model: 'm', effort: 'high' as const } };
    const staticHtml = renderToStaticMarkup(createElement(OfficeView, {
      sessions: [head],
      chats: {},
      states: { 'role-0': 'BUSY' },
      quota: DEMO_QUOTA,
      settings: { ...DEFAULT_GLOBAL_SETTINGS, officeAnimation: 'static' },
      theme: 'nocturne',
      selectedKey: null,
      onSelect: noop,
      officeVisible: true,
    }));
    expect(staticHtml).toContain('office tier-');
    expect(staticHtml).toContain(' is-static');
  });

  it('office.css: .svg-zone-tag.alert가 정적 모드와 prefers-reduced-motion에서 animation: none 처리되고 HEX가 0건이다', () => {
    const css = readRenderer('styles/office.css');
    expect(css).toContain('.office.is-static .svg-zone-tag.alert');
    expect(css).toContain('.office.anim-static .svg-zone-tag.alert');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.svg-zone-tag\.alert\s*\{\s*animation:\s*none;/);
    expect(css.match(HEX_LITERAL) ?? []).toHaveLength(0);
  });
});
