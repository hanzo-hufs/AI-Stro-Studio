/**
 * TASK-331(DEC-491): 채팅창 문구 드래그 복수 인용 답글 + 항목별 인라인 코멘트 + 원문 점프 테스트.
 * - REQ-1: chat-quotes.ts 순수 로직(정규화, 중복 방지, 최대 5건 상한, 코멘트 수정/삭제, 직렬화↔파싱 왕복, 빈 본문+코멘트).
 * - REQ-2/3: NativeChatView · Composer · SessionStage SSR 렌더링(QUOTE-REF 비노출, 복수 인용 트레이, 하위 호환).
 * - DEC-33: v18-quotes.css HEX 0건, 수정 TSX 파일 인라인 style 속성 0건.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import {
  MAX_CHAT_QUOTES,
  MAX_QUOTE_COMMENT_CHARS,
  MAX_QUOTE_EXCERPT_CHARS,
  addChatQuote,
  formatQuotedMessage,
  normalizeQuoteExcerpt,
  parseQuotedMessage,
  removeChatQuote,
  updateChatQuoteComment,
  type ChatQuoteDraft,
} from '../../../src/renderer/logic/chat-quotes';
import { emptyChatView, type ChatView } from '../../../src/renderer/logic/chat-stream';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { SessionStage } from '../../../src/renderer/components/session/SessionStage';

const noop = () => undefined;
const noopBool = () => true;
const noopAsync = async () => null;
const AT = '2026-12-19T12:00:00.000Z';
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const SAMPLE_PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'pro_student',
};

describe('REQ-1: chat-quotes 순수 상태·직렬화·파서 모듈', () => {
  it('normalizeQuoteExcerpt는 앞뒤 공백 정리, 줄바꿈/연속 공백 압축, 240자 초과 말줄임을 처리한다', () => {
    expect(MAX_QUOTE_EXCERPT_CHARS).toBe(240);
    expect(normalizeQuoteExcerpt('   \n\t  ')).toBe('');
    expect(normalizeQuoteExcerpt('  첫 줄\n\n  둘째   줄\t셋째  ')).toBe('첫 줄 둘째 줄 셋째');

    const exact = '가'.repeat(MAX_QUOTE_EXCERPT_CHARS);
    expect(normalizeQuoteExcerpt(exact)).toBe(exact);

    const over = '나'.repeat(MAX_QUOTE_EXCERPT_CHARS + 25);
    const truncated = normalizeQuoteExcerpt(over);
    expect(Array.from(truncated).length).toBe(MAX_QUOTE_EXCERPT_CHARS);
    expect(truncated.endsWith('…')).toBe(true);
  });

  it('addChatQuote는 빈 발췌 무시, 동일 (sourceItemId, excerpt) 중복 방지, 최대 5건 상한을 지킨다', () => {
    expect(MAX_CHAT_QUOTES).toBe(5);
    let list: readonly ChatQuoteDraft[] = [];

    const empty = addChatQuote(list, { sourceItemId: 'a1', sourceRole: 'ai', excerpt: '   ' });
    expect(empty.added).toBe(false);
    expect(empty.capped).toBe(false);
    expect(empty.list).toBe(list);

    const first = addChatQuote(list, { sourceItemId: 'a1', sourceRole: 'ai', excerpt: '  핵심  문구\n입니다  ' });
    expect(first.added).toBe(true);
    expect(first.capped).toBe(false);
    expect(first.list).toHaveLength(1);
    expect(first.list[0]?.excerpt).toBe('핵심 문구 입니다');
    list = first.list;

    const dup = addChatQuote(list, { sourceItemId: 'a1', sourceRole: 'ai', excerpt: '핵심 문구 입니다' });
    expect(dup.added).toBe(false);
    expect(dup.duplicate).toBe(true);
    expect(dup.capped).toBe(false);
    expect(dup.list).toBe(list);

    // 같은 텍스트라도 원문 메시지 ID가 다르면 허용한다
    const diffSource = addChatQuote(list, { sourceItemId: 'u2', sourceRole: 'user', excerpt: '핵심 문구 입니다' });
    expect(diffSource.added).toBe(true);
    list = diffSource.list;

    for (let i = 3; i <= MAX_CHAT_QUOTES; i += 1) {
      const res = addChatQuote(list, { sourceItemId: `a${i}`, sourceRole: 'ai', excerpt: `문구 ${i}` });
      expect(res.added).toBe(true);
      list = res.list;
    }
    expect(list).toHaveLength(MAX_CHAT_QUOTES);

    const sixth = addChatQuote(list, { sourceItemId: 'a6', sourceRole: 'ai', excerpt: '여섯 번째 문구' });
    expect(sixth.added).toBe(false);
    expect(sixth.capped).toBe(true);
    expect(sixth.list).toBe(list);
  });

  it('removeChatQuote와 updateChatQuoteComment는 대상 항목만 안전하게 갱신하고 400자 상한을 적용한다', () => {
    let list = addChatQuote([], { sourceItemId: 'a1', sourceRole: 'ai', excerpt: '첫 문구' }).list;
    list = addChatQuote(list, { sourceItemId: 'u1', sourceRole: 'user', excerpt: '둘째 문구' }).list;
    const firstId = list[0]!.id;
    const secondId = list[1]!.id;

    const updated = updateChatQuoteComment(list, firstId, '이 부분 수정\n부탁합니다 ');
    expect(updated[0]?.comment).toBe('이 부분 수정 부탁합니다 ');
    expect(updated[1]?.comment).toBe('');

    const longComment = '다'.repeat(MAX_QUOTE_COMMENT_CHARS + 50);
    const clamped = updateChatQuoteComment(updated, secondId, longComment);
    expect(Array.from(clamped[1]!.comment).length).toBe(MAX_QUOTE_COMMENT_CHARS);

    const removed = removeChatQuote(clamped, firstId);
    expect(removed).toHaveLength(1);
    expect(removed[0]?.id).toBe(secondId);

    // 삭제 후 새 항목 추가 시 ID 충돌이 없어야 한다
    const addedAfterRemove = addChatQuote(removed, { sourceItemId: 'a3', sourceRole: 'ai', excerpt: '셋째 문구' }).list;
    expect(new Set(addedAfterRemove.map((q) => q.id)).size).toBe(2);
  });

  it('formatQuotedMessage ↔ parseQuotedMessage는 복수 인용·코멘트·다중 줄 본문·특수 ID를 손실 없이 왕복한다', () => {
    const quotes: readonly ChatQuoteDraft[] = [
      { id: 'quote-1', sourceItemId: 'turn:1|ai>msg', sourceRole: 'ai', excerpt: '성능 병목이 발생합니다', comment: '캐싱을 적용해 주세요' },
      { id: 'quote-2', sourceItemId: 'u-2', sourceRole: 'user', excerpt: '기존 요구사항 확인', comment: '' },
    ];
    const body = '↳ 코멘트: 본문 첫 줄에도 이 문자열이 들어갈 수 있습니다.\n\n둘째 단락입니다.';

    const serialized = formatQuotedMessage(quotes, body);
    expect(serialized).toContain('<!-- QUOTE-REF:');
    expect(serialized).toContain('> 성능 병목이 발생합니다');
    expect(serialized).toContain('↳ 코멘트: 캐싱을 적용해 주세요');

    const parsed = parseQuotedMessage(serialized);
    expect(parsed.quotes).toEqual([
      { sourceItemId: 'turn:1|ai>msg', sourceRole: 'ai', excerpt: '성능 병목이 발생합니다', comment: '캐싱을 적용해 주세요' },
      { sourceItemId: 'u-2', sourceRole: 'user', excerpt: '기존 요구사항 확인', comment: '' },
    ]);
    expect(parsed.body).toBe(body);
  });

  it('빈 본문 + 코멘트(또는 인용만) 직렬화 및 일반 메시지 무변형 파싱을 보장한다', () => {
    const quoteOnly = formatQuotedMessage(
      [{ id: 'q1', sourceItemId: 'a1', sourceRole: 'ai', excerpt: '이 문구 확인', comment: '설명 부탁해요' }],
      '   ',
    );
    expect(quoteOnly.trim().length).toBeGreaterThan(0);
    expect(parseQuotedMessage(quoteOnly)).toEqual({
      quotes: [{ sourceItemId: 'a1', sourceRole: 'ai', excerpt: '이 문구 확인', comment: '설명 부탁해요' }],
      body: '',
    });

    const quoteWithoutComment = formatQuotedMessage(
      [{ id: 'q2', sourceItemId: 'a2', sourceRole: 'ai', excerpt: '단독 인용 문구', comment: '' }],
      '',
    );
    expect(parseQuotedMessage(quoteWithoutComment)).toEqual({
      quotes: [{ sourceItemId: 'a2', sourceRole: 'ai', excerpt: '단독 인용 문구', comment: '' }],
      body: '',
    });

    const plain = '일반 사용자 메시지입니다.\n> 일반 인용문 포함';
    expect(formatQuotedMessage([], plain)).toBe(plain);
    expect(parseQuotedMessage(plain)).toEqual({ quotes: [], body: plain });
  });

  it('parseQuotedMessage는 6개 이상 반복 QUOTE-REF 입력 시 MAX_CHAT_QUOTES(5개)로 절단하고 초과분은 body에 보존한다', () => {
    const blocks = Array.from({ length: MAX_CHAT_QUOTES + 2 }, (_, i) => [
      `<!-- QUOTE-REF: a${i + 1}|ai -->`,
      `> 반복 인용 ${i + 1}`,
      `↳ 코멘트: 메모 ${i + 1}`,
    ].join('\n'));
    const input = `${blocks.join('\n\n')}\n\n마지막 본문`;

    const parsed = parseQuotedMessage(input);
    expect(parsed.quotes).toHaveLength(MAX_CHAT_QUOTES);
    expect(parsed.quotes[0]?.sourceItemId).toBe('a1');
    expect(parsed.quotes[MAX_CHAT_QUOTES - 1]?.sourceItemId).toBe(`a${MAX_CHAT_QUOTES}`);
    expect(parsed.body).toContain(`<!-- QUOTE-REF: a${MAX_CHAT_QUOTES + 1}|ai -->`);
    expect(parsed.body).toContain(`> 반복 인용 ${MAX_CHAT_QUOTES + 1}`);
    expect(parsed.body).toContain(`<!-- QUOTE-REF: a${MAX_CHAT_QUOTES + 2}|ai -->`);
    expect(parsed.body).toContain('마지막 본문');
  });
});

describe('REQ-2 · REQ-3: NativeChatView · Composer · SessionStage SSR 렌더링', () => {
  it('NativeChatView는 data-item-id/data-quote-role를 부여하고 인용 카드를 렌더하며 QUOTE-REF 마커를 노출하지 않는다', () => {
    const serialized = formatQuotedMessage(
      [
        { id: 'q1', sourceItemId: 'ai-1', sourceRole: 'ai', excerpt: '원문 AI 답변 일부', comment: '여기를 더 자세히 설명해 줘' },
        { id: 'q2', sourceItemId: 'u-1', sourceRole: 'user', excerpt: '내가 먼저 보낸 질문', comment: '' },
      ],
      '전체 추가 질문입니다.',
    );

    const view: ChatView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [
        { kind: 'user', id: 'u-1', at: AT, turnId: 't1', text: '내가 먼저 보낸 질문', origin: 'user' },
        { kind: 'assistant', id: 'ai-1', at: AT, turnId: 't1', markdown: '원문 AI 답변 일부입니다.', streaming: false },
        { kind: 'user', id: 'u-2', at: AT, turnId: 't2', text: serialized, origin: 'user' },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: '프론트엔드팀 · Gemini',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
        sessionKey: 'role-1',
      }),
    );

    expect(html).toContain('data-item-id="u-1"');
    expect(html).toContain('data-quote-role="user"');
    expect(html).toContain('data-item-id="ai-1"');
    expect(html).toContain('data-quote-role="ai"');
    expect(html).toContain('chat-quote-card is-ai');
    expect(html).toContain('chat-quote-card is-user');
    expect(html).toContain('원문 AI 답변 일부');
    expect(html).toContain('↳ 여기를 더 자세히 설명해 줘');
    expect(html).toContain('전체 추가 질문입니다.');
    expect(html).not.toContain('QUOTE-REF');
  });

  it('Composer는 복수 인용 트레이·코멘트 입력란·최대 5건 안내를 렌더하고 본문 없이 코멘트만 있어도 전송 버튼을 활성화한다', () => {
    const quotes: readonly ChatQuoteDraft[] = [
      { id: 'q1', sourceItemId: 'ai-1', sourceRole: 'ai', excerpt: 'AI 응답 발췌', comment: '이 부분 검토 요청' },
      { id: 'q2', sourceItemId: 'u-1', sourceRole: 'user', excerpt: '내 메시지 발췌', comment: '' },
    ];

    const withCommentHtml = renderToStaticMarkup(
      createElement(Composer, {
        target: '지휘실 · Gemini',
        disabled: false,
        onSend: noopBool,
        quotes,
        onRemoveQuote: noop,
        onUpdateQuoteComment: noop,
        onClearQuotes: noop,
      }),
    );

    expect(withCommentHtml).toContain('composer-quotes');
    expect(withCommentHtml).toContain('AI 답변');
    expect(withCommentHtml).toContain('내 메시지');
    expect(withCommentHtml).toContain('AI 응답 발췌');
    expect(withCommentHtml).toContain('placeholder="이 부분에 덧붙일 코멘트 (선택)"');
    expect(withCommentHtml).toContain('>이 부분 검토 요청</textarea>');
    expect(withCommentHtml.indexOf('composer-quotes')).toBeLessThan(withCommentHtml.indexOf('<textarea'));
    expect(withCommentHtml).toMatch(/class="btn btn-accent" type="button">전송<\/button>/);

    // 본문과 코멘트가 모두 비어 있으면 전송 버튼은 비활성 유지
    const noCommentHtml = renderToStaticMarkup(
      createElement(Composer, {
        target: '지휘실 · Gemini',
        disabled: false,
        onSend: noopBool,
        quotes: [{ id: 'q1', sourceItemId: 'ai-1', sourceRole: 'ai', excerpt: 'AI 응답 발췌', comment: '' }],
      }),
    );
    expect(noCommentHtml).toMatch(/class="btn btn-accent" type="button" disabled="">전송<\/button>/);

    // 최대 5건 도달 시 안내 문구 표시
    const fiveQuotes: ChatQuoteDraft[] = Array.from({ length: MAX_CHAT_QUOTES }, (_, i) => ({
      id: `q-${i + 1}`,
      sourceItemId: `ai-${i + 1}`,
      sourceRole: 'ai',
      excerpt: `발췌 ${i + 1}`,
      comment: '',
    }));
    const cappedHtml = renderToStaticMarkup(
      createElement(Composer, {
        target: '지휘실 · Gemini',
        disabled: false,
        onSend: noopBool,
        quotes: fiveQuotes,
      }),
    );
    expect(cappedHtml).toContain('composer-quotes-limit');
    expect(cappedHtml).toContain('5/5');

    // 기존 props 미전달 시 하위 호환(인용 트레이 미렌더)
    const legacyHtml = renderToStaticMarkup(
      createElement(Composer, {
        target: '지휘실 · Gemini',
        disabled: false,
        onSend: noopBool,
      }),
    );
    expect(legacyHtml).not.toContain('composer-quotes');
  });

  it('SessionStage는 Head·Body 무대 모두에서 인용 배선과 함께 정상 SSR 렌더된다', () => {
    const stageHtml = renderToStaticMarkup(
      createElement(SessionStage, {
        projectId: 'p1',
        projectName: 'AI-Stro',
        session: {
          key: 'role-2',
          title: 'UI팀 · Gemini',
          role: { rank: 'Body', dept: 'UI팀', cli: 'agy', model: 'gemini-4-helium', effort: 'medium' },
          sessionId: 'sess-2',
        },
        view: {
          ...emptyChatView('IDLE_PROMPT'),
          items: [{ kind: 'assistant', id: 'a-1', at: AT, turnId: 't1', markdown: '안녕하세요', streaming: false }],
        },
        surface: 'chat',
        terminalId: null,
        state: 'IDLE_PROMPT',
        loadingMore: false,
        plans: SAMPLE_PLANS,
        ipc: null,
        theme: 'nocturne',
        selectedPreviewPath: null,
        demo: true,
        onSend: noopBool,
        onStart: noop,
        onInterrupt: noop,
        onClose: noop,
        onNewChat: noop,
        onPermissionMode: noop,
        onSwitchSurface: noop,
        onDecide: noop,
        onLoadMore: noop,
        onModelSwitch: noopAsync,
        onOpenMedia: noop,
      }),
    );
    expect(stageHtml).toContain('data-item-id="a-1"');
    expect(stageHtml).toContain('data-quote-role="ai"');

    const stageSrc = readRenderer('components/session/SessionStage.tsx');
    expect(stageSrc).toContain('onAddQuote=');
    expect(stageSrc).toContain('quotes={quotes}');
    expect(stageSrc).toContain('onRemoveQuote={removeQuote}');
    expect(stageSrc).toContain('onUpdateQuoteComment={updateQuoteComment}');
    expect(stageSrc).toContain('onClearQuotes={clearQuotes}');
  });
});

describe('REQ-4 · DEC-33 정적 검사 (HEX=0 · 수정 TSX 인라인 속성 0건)', () => {
  it('v18-quotes.css와 index.css에 HEX 색상 리터럴이 0건이고 tokens.css 변수만 사용한다', () => {
    const css = stripComments(readRenderer('styles/v18-quotes.css'));
    expect(css).not.toMatch(HEX);
    expect(css).toContain('.chat-quote-fab-bar');
    expect(css).toContain('.chat-quote-card');
    expect(css).toContain('.is-quote-jump-target');
    expect(css).toContain('.composer-quotes');
    expect(css).toContain('var(--accent)');
    expect(css).toContain('var(--bg-elevated)');

    const indexCss = stripComments(readRenderer('styles/index.css'));
    expect(indexCss).toContain("@import './v18-quotes.css';");
    expect(indexCss).not.toMatch(HEX);
  });

  it('수정된 TSX 파일에 인라인 스타일 속성 및 리터럴 표기가 0건이다', () => {
    const files = [
      'components/session/NativeChatView.tsx',
      'components/session/Composer.tsx',
      'components/session/SessionStage.tsx',
    ];
    for (const file of files) {
      const source = readRenderer(file);
      expect(source, file).not.toMatch(/\bstyle=/);
    }
  });
});
