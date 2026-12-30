import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CHAT_TURN_MINIMAP_MIN_TURNS,
  ChatTurnMinimap,
  buildChatTurnMinimapEntries,
} from '../../src/renderer/components/session/ChatTurnMinimap';
import { NativeChatView } from '../../src/renderer/components/session/NativeChatView';
import { Composer } from '../../src/renderer/components/session/Composer';
import {
  applyQueuedMessageEdit,
  type QueuedMessage,
  type StagedAttachment,
} from '../../src/renderer/data/useStudio';
import { emptyChatView, type ChatViewItem } from '../../src/renderer/logic/chat-stream';

const source = (path: string) => readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8');

function makeUser(id: string, turnId: string, text: string, at: string, origin: 'user' | 'kickoff' | 'chain' | 'handover' = 'user'): ChatViewItem {
  return { kind: 'user', id, at, turnId, text, origin };
}

function makeAssistant(id: string, turnId: string, markdown: string, at: string): ChatViewItem {
  return { kind: 'assistant', id, at, turnId, markdown, streaming: false };
}

describe('REQ-1: 채팅창 좌측 대화 턴 도트 미니맵 네비게이터', () => {
  it('사용자 턴만 수집하고 앱 자동 발화(kickoff·chain·handover)는 제외하며 제목·AI 요약·N/Total·시각을 매핑한다', () => {
    const items: ChatViewItem[] = [
      makeUser('u-kick', 't0', 'START.md 킥오프 프롬프트', '2026-12-21T01:00:00Z', 'kickoff'),
      makeAssistant('a-kick', 't0', '킥오프 완료', '2026-12-21T01:00:10Z'),
      makeUser('u-1', 't1', '첫 번째 질문 제목\n둘째 줄 상세 설명', '2026-12-21T01:01:00Z', 'user'),
      makeAssistant('a-1', 't1', '## 첫 번째 응답\n핵심 요약 내용입니다. <!-- hidden -->', '2026-12-21T01:01:20Z'),
      makeUser('u-chain', 't1c', '자동 체이닝 지시', '2026-12-21T01:02:00Z', 'chain'),
      makeUser('u-2', 't2', '두 번째 질문입니다', '2026-12-21T01:03:00Z', 'user'),
      makeAssistant('a-2', 't2', '두 번째 AI 답변 본문', '2026-12-21T01:03:15Z'),
      makeUser('u-handover', 't2h', '# 권한대행 인계 브리핑', '2026-12-21T01:04:00Z', 'handover'),
      makeUser('u-3', 't3', '세 번째 질문 (아직 응답 없음)', '2026-12-21T01:05:00Z', 'user'),
    ];

    const entries = buildChatTurnMinimapEntries(items);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      id: 'u-1',
      index: 1,
      total: 3,
      userTitle: '첫 번째 질문 제목',
      ts: '2026-12-21T01:01:00Z',
    });
    expect(entries[0]!.assistantPreview).toContain('첫 번째 응답');
    expect(entries[0]!.assistantPreview).not.toContain('hidden');
    expect(entries[1]).toMatchObject({
      id: 'u-2',
      index: 2,
      total: 3,
      userTitle: '두 번째 질문입니다',
      assistantPreview: '두 번째 AI 답변 본문',
      ts: '2026-12-21T01:03:00Z',
    });
    expect(entries[2]).toMatchObject({
      id: 'u-3',
      index: 3,
      total: 3,
      userTitle: '세 번째 질문 (아직 응답 없음)',
      assistantPreview: '',
      ts: '2026-12-21T01:05:00Z',
    });
  });

  it('사용자 턴이 3개 미만이면 ChatTurnMinimap과 NativeChatView 모두 미니맵을 렌더하지 않는다', () => {
    const twoTurns: ChatViewItem[] = [
      makeUser('u-1', 't1', '질문 1', '2026-12-21T01:01:00Z'),
      makeAssistant('a-1', 't1', '답변 1', '2026-12-21T01:01:05Z'),
      makeUser('u-2', 't2', '질문 2', '2026-12-21T01:02:00Z'),
    ];
    const entries = buildChatTurnMinimapEntries(twoTurns);
    expect(entries.length).toBeLessThan(CHAT_TURN_MINIMAP_MIN_TURNS);

    const minimapHtml = renderToStaticMarkup(createElement(ChatTurnMinimap, {
      entries,
      activeId: 'u-2',
      onJump: () => undefined,
    }));
    expect(minimapHtml).toBe('');

    const noop = () => undefined;
    const chatHtml = renderToStaticMarkup(createElement(NativeChatView, {
      view: { ...emptyChatView('IDLE_PROMPT'), items: twoTurns },
      aiName: 'Gemini',
      loadingMore: false,
      onLoadMore: noop,
      onDecide: noop,
      onRetry: noop,
      onOpenMedia: noop,
    }));
    expect(chatHtml).not.toContain('chat-turn-minimap');
  });

  it('사용자 턴이 3개 이상이면 NativeChatView 좌측에 .chat-turn-minimap과 data-turn-jump-id를 렌더하고 DEC-33을 준수한다', () => {
    const threeTurns: ChatViewItem[] = [
      makeUser('u-1', 't1', '질문 1', '2026-12-21T01:01:00Z'),
      makeAssistant('a-1', 't1', '답변 1', '2026-12-21T01:01:10Z'),
      makeUser('u-2', 't2', '질문 2', '2026-12-21T01:02:00Z'),
      makeAssistant('a-2', 't2', '답변 2', '2026-12-21T01:02:10Z'),
      makeUser('u-3', 't3', '질문 3', '2026-12-21T01:03:00Z'),
      makeAssistant('a-3', 't3', '답변 3', '2026-12-21T01:03:10Z'),
    ];
    const noop = () => undefined;
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view: { ...emptyChatView('IDLE_PROMPT'), items: threeTurns },
      aiName: 'Gemini',
      loadingMore: false,
      onLoadMore: noop,
      onDecide: noop,
      onRetry: noop,
      onOpenMedia: noop,
    }));

    expect(html).toContain('class="chat-stream-shell has-minimap"');
    expect(html).toContain('class="chat-turn-minimap"');
    expect(html).toContain('aria-label="대화 턴 탐색"');
    expect(html).toContain('chat-turn-minimap-dot is-active');
    expect(html).toContain('data-turn-jump-id="u-1"');
    expect(html).toContain('data-turn-jump-id="u-2"');
    expect(html).toContain('data-turn-jump-id="u-3"');

    // DEC-33 검증: JSX 인라인 style 0건 · chat-extras.css HEX 0건
    expect(source('components/session/ChatTurnMinimap.tsx')).not.toMatch(/\sstyle\s*=/);
    expect(source('components/session/NativeChatView.tsx')).not.toMatch(/\sstyle\s*=/);
    const css = source('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).toContain('.chat-turn-minimap');
    expect(css).toContain('.chat-turn-minimap-popover');
    expect(css).toContain('max-width: 640px');
  });
});

describe('REQ-2: 메시지 수정 시 이미지 추가·삭제 지원', () => {
  const img1: StagedAttachment = {
    id: 'img-1',
    name: 'screen-1.png',
    path: '/tmp/screen-1.png',
    previewUrl: 'data:image/png;base64,AAAA',
  };
  const img2: StagedAttachment = {
    id: 'img-2',
    name: 'screen-2.png',
    path: '/tmp/screen-2.png',
    previewUrl: 'data:image/png;base64,BBBB',
  };

  it('일반 텍스트 메시지에 이미지를 추가 저장할 수 있다', () => {
    const queue: readonly QueuedMessage[] = [
      { id: 'q1', text: '기존 텍스트', attachments: [], createdAt: '2026-12-21T01:00:00Z' },
    ];
    const next = applyQueuedMessageEdit(queue, 'q1', '수정 텍스트', [img1]);
    expect(next).not.toBeNull();
    expect(next![0]).toMatchObject({ id: 'q1', text: '수정 텍스트', attachments: [img1] });
  });

  it('이미지 첨부 메시지에서 기존 이미지를 삭제하고 새 이미지를 추가하며, 텍스트가 비어도 이미지가 남으면 저장 허용한다', () => {
    const queue: readonly QueuedMessage[] = [
      { id: 'q2', text: '첨부 있는 메시지', attachments: [img1], createdAt: '2026-12-21T01:00:00Z' },
    ];
    // 기존 img1 삭제 + img2 추가 + 텍스트 비움 → 저장 허용
    const replaced = applyQueuedMessageEdit(queue, 'q2', '   ', [img2]);
    expect(replaced).not.toBeNull();
    expect(replaced![0]).toMatchObject({ id: 'q2', text: '', attachments: [img2] });

    // attachments 생략 시 기존 첨부 보존(하위 호환)
    const preserved = applyQueuedMessageEdit(queue, 'q2', '텍스트만 수정');
    expect(preserved).not.toBeNull();
    expect(preserved![0]).toMatchObject({ id: 'q2', text: '텍스트만 수정', attachments: [img1] });
  });

  it('텍스트와 이미지가 모두 비면 저장을 거부(null)한다', () => {
    const queue: readonly QueuedMessage[] = [
      { id: 'q3', text: '삭제 예정', attachments: [img1], createdAt: '2026-12-21T01:00:00Z' },
    ];
    expect(applyQueuedMessageEdit(queue, 'q3', '   ', [])).toBeNull();
  });

  it('Composer 수정 폼에 기존 이미지 썸네일·삭제[×] 버튼·[🖼️ 이미지 추가] 버튼이 렌더되고 DEC-33을 준수한다', () => {
    const queue: readonly QueuedMessage[] = [
      { id: 'q-img', text: '이미지 포함 예약', attachments: [img1], createdAt: '2026-12-21T01:00:00Z' },
    ];
    const html = renderToStaticMarkup(createElement(Composer, {
      target: 'Head',
      disabled: false,
      mode: 'busy',
      queued: queue,
      initialEditingQueuedId: 'q-img',
      onSend: () => true,
      onEditQueuedText: () => true,
      onStageImage: async () => ({ ok: true, path: '/tmp/new.png', error: null }),
    }));

    expect(html).toContain('class="queue-edit-attachments"');
    expect(html).toContain('screen-1.png');
    expect(html).toContain('aria-label="screen-1.png 첨부 제거"');
    expect(html).toContain('accept="image/*"');
    expect(html).toContain('🖼️ 이미지 추가');

    // 일반 텍스트 메시지 수정에서도 이미지 추가 버튼 표시
    const textOnlyQueue: readonly QueuedMessage[] = [
      { id: 'q-txt', text: '일반 텍스트 예약', attachments: [], createdAt: '2026-12-21T01:00:00Z' },
    ];
    const textHtml = renderToStaticMarkup(createElement(Composer, {
      target: 'Head',
      disabled: false,
      mode: 'busy',
      queued: textOnlyQueue,
      initialEditingQueuedId: 'q-txt',
      onSend: () => true,
      onEditQueuedText: () => true,
      onStageImage: async () => ({ ok: true, path: '/tmp/new.png', error: null }),
    }));
    expect(textHtml).toContain('🖼️ 이미지 추가');
    expect(textHtml).not.toContain('class="queue-edit-attachments"');

    // DEC-33 검증: Composer.tsx JSX 인라인 style 0건
    expect(source('components/session/Composer.tsx')).not.toMatch(/\sstyle\s*=/);
  });
});
