import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatView } from '../../../src/renderer/logic/chat-stream';
import { emptyChatView } from '../../../src/renderer/logic/chat-stream';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { clampQuotaPct, quotaUsageStage, projectUsageForCli, resetCountdown, tokenUsageRatios } from '../../../src/renderer/logic/quota-popover';
import { parseUserChoice, pendingUserChoices } from '../../../src/renderer/logic/user-choice';
import { approvalCenterCounts } from '../../../src/renderer/components/views/ApprovalCenterView';

const noop = () => undefined;

function assistantView(markdown: string): ChatView {
  return {
    ...emptyChatView('IDLE_PROMPT'),
    items: [{ kind: 'assistant', id: 'a1', at: '2026-01-01T00:00:00.000Z', turnId: 't1', markdown, streaming: false }],
  };
}

describe('v1.1 user choices', () => {
  const marker = '<!-- USER-CHOICE: {"title":"배포 방식","summary":"선택해 주세요","options":[{"id":"now","label":"지금","value":"지금 배포"},{"id":"later","label":"나중","value":"배포 보류"}]} -->';

  it('strict JSON을 파싱하고 마커를 제거하며 응답 전 선택을 컨펌 대기로 집계한다', () => {
    const parsed = parseUserChoice(`결정이 필요합니다.\n${marker}`);
    expect(parsed?.choice.options).toHaveLength(2);
    expect(parsed?.markdown).toBe('결정이 필요합니다.');
    expect(pendingUserChoices(assistantView(marker))).toHaveLength(1);
  });

  it('잘못된 JSON·중복 id·6개 초과·코드 예제는 선택 카드로 해석하지 않는다', () => {
    expect(parseUserChoice('<!-- USER-CHOICE: {bad} -->')).toBeNull();
    expect(parseUserChoice('<!-- USER-CHOICE: {"title":"x","options":[{"id":"a","label":"A","value":"1"},{"id":"a","label":"B","value":"2"}]} -->')).toBeNull();
    const options = Array.from({ length: 7 }, (_, i) => `{"id":"${i}","label":"${i}","value":"${i}"}`).join(',');
    expect(parseUserChoice(`<!-- USER-CHOICE: {"title":"x","options":[${options}]} -->`)).toBeNull();
    expect(parseUserChoice(`\`\`\`md\n${marker}\n\`\`\``)).toBeNull();
  });

  it('사용자 메시지별 Undo와 선택 버튼을 대화에 렌더링한다', () => {
    const view: ChatView = {
      ...assistantView(marker),
      items: [
        { kind: 'user', id: 'u1', at: '2026-01-01T00:00:00.000Z', turnId: 't1', text: '요청', origin: 'user' },
        { kind: 'assistant', id: 'a1', at: '2026-01-01T00:00:01.000Z', turnId: 't1', markdown: marker, streaming: false },
      ],
    };
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view, aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
      onUndoTurn: async () => ({ ok: true, restoredText: '요청', revertedFiles: [], error: null }),
      onSendChoice: noop,
    }));
    expect(html).toContain('여기로 되돌리기');
    expect(html).toContain('지금');
    expect(html).not.toContain('USER-CHOICE');
  });
});

describe('v1.1 quota and approval summaries', () => {
  it('사용량 퍼센트를 안전하게 보정하고 경고 단계를 계산한다', () => {
    expect(clampQuotaPct(-5)).toBe(0);
    expect(clampQuotaPct(Number.NaN)).toBe(0);
    expect(clampQuotaPct(140)).toBe(100);
    expect(quotaUsageStage(79)).toBe('normal');
    expect(quotaUsageStage(80)).toBe('warn');
    expect(quotaUsageStage(95)).toBe('danger');
  });

  it('토큰 비율을 합계 100으로 보정하고 빈/극단 경계를 처리한다', () => {
    expect(tokenUsageRatios(0, 0, 0)).toEqual([0, 0, 0]);
    expect(tokenUsageRatios(1, 1, 1).reduce((sum, value) => sum + value, 0)).toBe(100);
    expect(tokenUsageRatios(100, 0, 0)).toEqual([100, 0, 0]);
  });
  it('초기화 남은 시간을 안전하게 포맷한다', () => {
    const now = Date.parse('2026-01-01T00:00:00.000Z');
    expect(resetCountdown('2026-01-01T01:10:00.000Z', now)).toBe('1시간 10분 후');
    expect(resetCountdown('2025-12-31T23:59:00.000Z', now)).toBe('곧 초기화');
    expect(resetCountdown('not-a-date', now)).toBe('초기화 시각 미정');
  });

  it('프로젝트 내 AI별 입력·출력·생각 토큰과 가장 높은 문맥 점유를 합산한다', () => {
    const view: ChatView = {
      ...emptyChatView(),
      items: [{
        kind: 'turn-end',
        id: 'e1',
        at: '2026-01-01T00:00:00.000Z',
        turnId: 't1',
        stopReason: 'end_turn',
        usage: { inputTokens: 120, outputTokens: 45, thinkingTokens: 20, cachedInputTokens: null, contextUsed: 50, contextSize: 200 },
      }],
    };
    const summary = projectUsageForCli('claude', [
      { key: 'role-0', title: 'Head', role: { cli: 'claude' } },
      { key: 'role-1', title: 'QA', role: { cli: 'codex' } },
    ], { 'role-0': view });
    expect(summary.totals).toEqual({ inputTokens: 120, outputTokens: 45, thinkingTokens: 20, contextPct: 25 });
    expect(summary.sessions).toHaveLength(1);
  });

  it('전체 컨펌 수에 직보 선택지를 포함한다', () => {
    const choiceView = assistantView('<!-- USER-CHOICE: {"title":"선택","options":[{"id":"a","label":"A","value":"a"}]} -->');
    const counts = approvalCenterCounts({
      sessions: [{ key: 'role-0', title: 'Head', role: { rank: 'Head', dept: 'Head', cli: 'claude', model: 'M', effort: 'medium' }, sessionId: null }],
      chats: { 'role-0': choiceView },
      gates: [],
      switches: [],
      issued: [],
      roleProposals: [],
      roleFailovers: {},
      retirements: [],
    });
    expect(counts.choices).toBe(1);
    expect(counts.total).toBe(1);
  });
});

describe('v1.1 confirm board', () => {
  it('대기 항목 건수를 원목 녹색 칠판 SVG 큰 분필 숫자·상단 포스트잇(최대 3장)과 키보드 접근 가능한 버튼으로 그린다', () => {
    const role = { rank: 'Head' as const, dept: 'Head', cli: 'claude' as const, model: 'M', effort: 'medium' };
    const confirmBoardItems = Array.from({ length: 9 }, (_, i) => ({
      id: `approval:role-0:a${i}`,
      kind: 'approval' as const,
      filter: 'tools' as const,
      tagLabel: '승인',
      summary: `Head · 요청 ${i + 1}`,
      createdAtMs: null,
      stale: false,
    }));
    const html = renderToStaticMarkup(createElement(OfficeView, {
      sessions: [{ key: 'role-0', title: 'Head', role, sessionId: null }],
      chats: {}, states: {}, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne',
      selectedKey: null, confirmBoardItems, onSelect: noop, onOpenApprovals: vi.fn(),
    }));
    expect(html).toContain('class="svg-confirm-board"');
    expect(html).toContain('📋 컨펌 보드 (9)');
    expect(html).toContain('class="svg-board-num has-pending">9</text>');
    expect((html.match(/class="svg-postit /g) ?? []).length).toBe(3);
    expect(html).toContain('컨펌함 열기 (9건)');
  });
});
