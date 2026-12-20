import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ChatTranscriptItem, NormalizedChatEvent } from '../../../contracts/protocol-engine';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { applyChatEvents, chatViewFromTranscript, emptyChatView, groupChatItems, type ApprovalViewItem, type ChatRenderEntry, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';
import { groupApprovalReviewItems, headApprovalResultLine } from '../../../src/renderer/logic/approval-review-fold';

const AT = '2026-12-15T00:00:00.000Z';

function review(id: string, turnId: string, origin: 'approval-review' | 'user' = 'approval-review'): ChatViewItem {
  return { kind: 'user', id, at: AT, turnId, text: `검토 요청 ${id}`, origin };
}

function answer(id: string, turnId: string): ChatViewItem {
  return { kind: 'assistant', id, at: AT, turnId, markdown: `검토 응답 ${id}\n\n<!-- APPROVAL-DECISION: a1 allow|deny|escalate | 테스트 -->`, streaming: false };
}

function itemEntry(item: ChatViewItem): ChatRenderEntry {
  return { kind: 'item', item };
}

function approval(decidedBy: ApprovalViewItem['decidedBy'], outcome: ApprovalViewItem['outcome'], title = '명령 실행'): ApprovalViewItem {
  return {
    kind: 'approval',
    id: 'ap:a1',
    at: AT,
    turnId: 't1',
    approvalId: 'a1',
    approvalKind: 'tool',
    title,
    detail: '',
    toolName: null,
    changes: [],
    allowed: [],
    gateRules: [],
    outcome,
    ...(decidedBy ? { decidedBy } : {}),
  };
}

function render(items: readonly ChatViewItem[]): string {
  return renderToStaticMarkup(createElement(NativeChatView, {
    view: { ...emptyChatView('IDLE_PROMPT'), items },
    aiName: 'Head',
    loadingMore: false,
    onLoadMore: () => undefined,
    onDecide: () => undefined,
    onRetry: () => undefined,
    onOpenMedia: () => undefined,
  }));
}

describe('approval review fold', () => {
  it('연속된 검토 턴은 하나로 접고, 일반 턴과 옛 표식 없는 기록에서 분리한다', () => {
    const consecutive = groupApprovalReviewItems(groupChatItems([
      review('u1', 't1'), answer('a1', 't1'),
      review('u2', 't2'), answer('a2', 't2'),
      review('u3', 't3'), answer('a3', 't3'),
    ]));
    expect(consecutive).toHaveLength(1);
    expect(consecutive[0]).toMatchObject({ kind: 'approval-review-fold', count: 3 });
    expect(consecutive[0]?.kind === 'approval-review-fold' && consecutive[0].items).toHaveLength(6);

    const separated = groupApprovalReviewItems(groupChatItems([
      review('u1', 't1'), answer('a1', 't1'),
      review('ordinary', 't2', 'user'),
      review('legacy', 't3', 'user'), answer('legacy-answer', 't3'),
      review('u2', 't4'), answer('a2', 't4'),
    ]));
    expect(separated.filter((entry) => entry.kind === 'approval-review-fold')).toHaveLength(2);
    expect(separated.some((entry) => entry.kind === 'item' && entry.item.kind === 'user' && entry.item.id === 'legacy')).toBe(true);
    expect(separated.some((entry) => entry.kind === 'item' && entry.item.kind === 'assistant' && entry.item.id === 'legacy-answer')).toBe(true);
    expect(groupApprovalReviewItems([])).toEqual([]);
  });

  it('검토 요청이 다른 활동 항목과 떨어져 있어도 같은 turnId 응답을 접는다', () => {
    const items: ChatViewItem[] = [
      review('u1', 't1'),
      { kind: 'thinking', id: 'th1', at: AT, turnId: 't1', text: '중간 처리', summarized: false, streaming: false, estimatedTokens: null },
      answer('a1', 't1'),
    ];
    const entries = groupApprovalReviewItems(groupChatItems(items));
    expect(entries[0]).toMatchObject({ kind: 'approval-review-fold', count: 1 });
    expect(entries.some((entry) => entry.kind === 'activity-group')).toBe(true);
    expect(entries.some((entry) => entry.kind === 'item' && entry.item.kind === 'assistant' && entry.item.id === 'a1')).toBe(false);
  });

  it('위임 승인 결과만 한 줄로 표시하고 다른 주체·미확정 결과는 기존 카드로 남긴다', () => {
    expect(headApprovalResultLine(approval('head-delegate', 'allow-once'))).toBe('Head 승인 · 명령 실행 · 허용');
    expect(headApprovalResultLine(approval('head-delegate', 'allow-session'))).toBe('Head 승인 · 명령 실행 · 허용');
    expect(headApprovalResultLine(approval('head-delegate', 'deny'))).toBe('Head 승인 · 명령 실행 · 거부');
    expect(headApprovalResultLine(approval('head-delegate', 'allow-once', ''))).toBe('Head 승인 · 허용');
    expect(headApprovalResultLine(approval('head-delegate', null))).toBeNull();
    expect(headApprovalResultLine(approval('head-delegate', 'expired'))).toBeNull();
    expect(headApprovalResultLine(approval('user-click', 'allow-once'))).toBeNull();
    expect(headApprovalResultLine(approval('proactive-policy', 'deny'))).toBeNull();
    expect(headApprovalResultLine(approval(undefined, 'deny'))).toBeNull();

    const longTitle = '가'.repeat(140);
    const result = headApprovalResultLine(approval('head-delegate', 'deny', longTitle)) ?? '';
    expect(result).toContain(`${'가'.repeat(120)}…`);
    expect(result).not.toContain('가'.repeat(121));

    for (const unchanged of [
      approval('user-click', 'allow-once'),
      approval('proactive-policy', 'deny'),
      approval(undefined, 'deny'),
      approval('head-delegate', null),
    ]) {
      const html = render([unchanged]);
      expect(html).toContain('approval-card');
      expect(html).not.toContain('Head 승인 ·');
    }
  });

  it('요청 없이 도착한 위임 해결을 보존하고 저장 기록의 decidedBy도 복원한다', () => {
    const event: NormalizedChatEvent = {
      sessionId: 's1',
      seq: 1,
      at: AT,
      type: 'approval.resolved',
      turnId: 't1',
      approvalId: 'a1',
      outcome: 'allow-once',
      decidedBy: 'head-delegate',
    };
    const live = applyChatEvents(emptyChatView('BUSY'), [event]);
    expect(live.items).toContainEqual(expect.objectContaining({
      kind: 'approval',
      approvalId: 'a1',
      outcome: 'allow-once',
      decidedBy: 'head-delegate',
      title: '',
    }));

    const requested: NormalizedChatEvent = {
      sessionId: 's1',
      seq: 1,
      at: AT,
      type: 'approval.requested',
      turnId: 't1',
      approvalId: 'requested-a1',
      toolCallId: 'tool-1',
      kind: 'command',
      title: '요청 승인',
      detail: '실행',
      toolName: 'Shell',
      changes: [],
      allowed: ['allow-once', 'deny'],
      gateRules: ['G-03'],
    };
    const resolved: NormalizedChatEvent = { ...event, seq: 2, approvalId: 'requested-a1' };
    const requestedThenResolved = applyChatEvents(emptyChatView('BUSY'), [requested, resolved]);
    expect(requestedThenResolved.items).toContainEqual(expect.objectContaining({
      kind: 'approval',
      approvalId: 'requested-a1',
      title: '요청 승인',
      outcome: 'allow-once',
      decidedBy: 'head-delegate',
    }));

    const undecided: NormalizedChatEvent = {
      sessionId: 's1',
      seq: 1,
      at: AT,
      type: 'approval.resolved',
      turnId: 't1',
      approvalId: 'legacy-a1',
      outcome: 'deny',
    };
    expect(applyChatEvents(emptyChatView('BUSY'), [undecided]).items).toHaveLength(0);

    const transcript: ChatTranscriptItem[] = [{
      kind: 'approval',
      id: 'saved-a1',
      at: AT,
      turnId: 't1',
      approvalKind: 'tool',
      title: '저장 승인',
      outcome: 'deny',
      decidedBy: 'head-delegate',
    }];
    expect(chatViewFromTranscript(transcript, false, null).items[0]).toMatchObject({ kind: 'approval', decidedBy: 'head-delegate' });
  });

  it('서버 렌더링은 접근 가능한 기본 접힘과 결과 한 줄을 카드 없이 출력한다', () => {
    const html = render([review('u1', 't1'), answer('a1', 't1'), approval('head-delegate', 'deny')]);
    expect(html).toMatch(/<details class="approval-review-fold"/);
    expect(html).toContain('<summary class="approval-review-summary">승인 검토 1건 처리');
    expect(html).not.toMatch(/<details[^>]*approval-review-fold[^>]*open/);
    expect(html).toContain('Head 승인 · 명령 실행 · 거부');
    expect(html).not.toContain('approval-card');
    expect(html).not.toContain('APPROVAL-DECISION');
  });

  it('새 스타일은 전용 클래스와 디자인 토큰만 사용한다', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    const rules = css.split('\n').filter((line) => line.startsWith('.approval-review-'));
    expect(rules.length).toBeGreaterThanOrEqual(5);
    for (const rule of rules) {
      expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
    expect(rules.find((rule) => rule.startsWith('.approval-review-fold'))).toBeDefined();
  });
});
