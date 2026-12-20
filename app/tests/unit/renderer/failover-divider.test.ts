/**
 * TASK-241 REQ-2: AI 교체·복귀 notice를 구분선으로 그리고, 실패 경고는 기존 띠로 둔다.
 * chat-service.ts 라벨 문자열과 렌더러 접두를 같은 시험에서 대조한다(chat-service는 읽기 전용).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import {
  FAILOVER_DIVIDER_PREFIXES,
  emptyChatView,
  failoverDividerLabel,
  isFailoverDividerNotice,
  type ChatView,
  type ChatViewItem,
} from '../../../src/renderer/logic/chat-stream';

const AT = '2026-12-18T15:00:00.000Z';
const noop = () => undefined;
const chatService = readFileSync(resolve(__dirname, '../../../src/main/chat/chat-service.ts'), 'utf8');

function renderItems(items: ChatView['items']): string {
  const view: ChatView = { ...emptyChatView('IDLE_PROMPT'), items };
  return renderToStaticMarkup(createElement(NativeChatView, {
    view, aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
  }));
}

function notice(id: string, text: string, level: Extract<ChatViewItem, { kind: 'notice' }>['level'] = 'info'): ChatViewItem {
  return { kind: 'notice', id, at: AT, level, text };
}

describe('isFailoverDividerNotice', () => {
  it('4종 교체·복귀 접두만 구분선으로 인정한다', () => {
    expect(isFailoverDividerNotice('🔄 권한대행 전환: Claude → Gemini (Opus 5.5 + high)')).toBe(true);
    expect(isFailoverDividerNotice('🔄 대행 간 전환: Gemini → Codex (GPT-6.2 Sol)')).toBe(true);
    expect(isFailoverDividerNotice('✅ 원래 AI 복귀: Claude')).toBe(true);
    expect(isFailoverDividerNotice('🔄 재시작 뒤 권한대행 복원: Claude → Gemini')).toBe(true);
    expect(isFailoverDividerNotice('⚠️ 원대복귀 실패: Gemini 권한대행 유지')).toBe(false);
    expect(isFailoverDividerNotice('⚠️ 재시작 뒤 권한대행 복원 실패: 대행 상태는 유지됩니다.')).toBe(false);
    expect(isFailoverDividerNotice('⚠️ 권한대행 전환 실패: 원래 AI(Claude) 유지')).toBe(false);
    expect(isFailoverDividerNotice('세션이 종료되었습니다')).toBe(false);
  });

  it('chat-service.ts 의 라벨 조각과 렌더러 접두가 같다', () => {
    expect(FAILOVER_DIVIDER_PREFIXES).toEqual([
      '🔄 권한대행 전환',
      '🔄 대행 간 전환',
      '✅ 원래 AI 복귀',
      '🔄 재시작 뒤 권한대행 복원',
    ]);
    expect(chatService).toContain("'권한대행 전환'");
    expect(chatService).toContain("'대행 간 전환'");
    expect(chatService).toContain('✅ 원래 AI 복귀');
    expect(chatService).toContain('🔄 재시작 뒤 권한대행 복원');
    expect(chatService).toContain('⚠️ 원대복귀 실패');
    expect(chatService).toContain('⚠️ 재시작 뒤 권한대행 복원 실패');
  });
});

describe('NativeChatView 구분선 렌더', () => {
  it('4종 문구는 failover-divider + 원문 라벨이고 data-session-find-target 이 있다', () => {
    const labels = [
      '🔄 권한대행 전환: Claude → Gemini',
      '🔄 대행 간 전환: Gemini → Codex',
      '✅ 원래 AI 복귀: Claude',
      '🔄 재시작 뒤 권한대행 복원: Claude → Gemini',
    ];
    const html = renderItems(labels.map((text, i) => notice(`n${i}`, text)));
    expect((html.match(/class="failover-divider"/g) ?? []).length).toBe(4);
    expect(html).not.toContain('sys-ribbon');
    for (const [i, text] of labels.entries()) {
      expect(html).toContain(failoverDividerLabel(text));
      expect(html).toContain(`data-session-find-target="n${i}"`);
    }
  });

  it('실패·일반 경고 notice는 기존 sys-ribbon 이다', () => {
    const html = renderItems([
      notice('w1', '⚠️ 원대복귀 실패: Gemini 권한대행 유지', 'warning'),
      notice('w2', '⚠️ 재시작 뒤 권한대행 복원 실패: 대행 상태는 유지됩니다.', 'warning'),
      notice('e1', '세션이 종료되었습니다(crash)', 'error'),
    ]);
    expect(html).not.toContain('failover-divider');
    expect((html.match(/class="sys-ribbon /g) ?? []).length).toBe(3);
    expect(html).toContain('⚠️ 원대복귀 실패');
  });

  it('NativeChatView에 actingCli 배지가 없다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/NativeChatView.tsx'), 'utf8');
    expect(src).not.toContain('acting-turn-badge');
    expect(src).not.toContain('대행 중:');
  });
});
