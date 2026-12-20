import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FeedbackCard } from '../../../src/renderer/components/session/FeedbackCard';
import { composeFeedbackText, isFeedbackAlreadySent, parseFeedbackMarker } from '../../../src/renderer/logic/feedback-marker';

describe('FEEDBACK 표시 파서', () => {
  it('정상 마커를 카드 정보로 파싱하고 본문에서 숨긴다', () => {
    const parsed = parseFeedbackMarker('초안입니다\n<!-- FEEDBACK: {"title":"정책 초안","summary":"항목별 의견"} -->\n아래 본문');
    expect(parsed?.feedback).toEqual({ title: '정책 초안', summary: '항목별 의견' });
    expect(parsed?.markdown).toBe('초안입니다\n\n아래 본문');
  });

  it('첫 표시만 사용하고 추가 표시는 숨긴다', () => {
    const parsed = parseFeedbackMarker('<!-- FEEDBACK: {"title":"첫째"} -->\n<!-- FEEDBACK: {"title":"둘째"} -->');
    expect(parsed?.feedback.title).toBe('첫째');
    expect(parsed?.markdown).toBe('');
  });

  it('형식 오류·빈 title·과도한 제목은 카드를 만들지 않는다', () => {
    expect(parseFeedbackMarker('<!-- FEEDBACK: nope -->')).toBeNull();
    expect(parseFeedbackMarker('<!-- FEEDBACK: {"title":""} -->')).toBeNull();
    expect(parseFeedbackMarker(`<!-- FEEDBACK: {"title":"${'x'.repeat(161)}"} -->`)).toBeNull();
  });

  it('펜스 안의 예시는 카드로 해석하지 않는다', () => {
    expect(parseFeedbackMarker('```html\n<!-- FEEDBACK: {"title":"예시"} -->\n```')).toBeNull();
  });
});

describe('피드백 전송됨 판정', () => {
  const marker = (title: string) => ({ kind: 'assistant', markdown: `<!-- FEEDBACK: {"title":"${title}"} -->` });
  const user = (text: string) => ({ kind: 'user', text });

  it('뒤따르는 같은 title 사용자 메시지로 전송됨을 판정한다', () => {
    const items = [marker('초안'), user('[초안 피드백: 초안]\n사항 1: 의견')];
    expect(isFeedbackAlreadySent(items, 0, '초안')).toBe(true);
  });

  it('다른 title이나 맨 끝 카드에는 전송됨을 적용하지 않는다', () => {
    expect(isFeedbackAlreadySent([marker('초안'), user('[초안 피드백: 다른 초안]\n사항 1: 의견')], 0, '초안')).toBe(false);
    expect(isFeedbackAlreadySent([marker('초안')], 0, '초안')).toBe(false);
  });

  it('어시스턴트 턴이 끼어도 카드 뒤 사용자 답을 찾고 같은 title 카드 구간만 판정한다', () => {
    const items = [
      marker('초안'),
      { kind: 'assistant', markdown: '진행 알림' },
      user('[초안 피드백: 초안]\n사항 1: 의견'),
    ];
    expect(isFeedbackAlreadySent(items, 0, '초안')).toBe(true);

    const repeated = [
      marker('초안'),
      user('[초안 피드백: 초안]\n사항 1: 첫 답'),
      marker('초안'),
      marker('다른 초안'),
    ];
    expect(isFeedbackAlreadySent(repeated, 0, '초안')).toBe(true);
    expect(isFeedbackAlreadySent(repeated, 2, '초안')).toBe(false);
  });
});

describe('피드백 문구 조립', () => {
  it('빈 칸을 건너뛰고 화면 번호를 유지한다', () => {
    expect(composeFeedbackText('초안', [
      { number: 1, text: '첫 의견', imageCount: 0 },
      { number: 2, text: '   ', imageCount: 0 },
      { number: 3, text: '세 번째', imageCount: 0 },
    ])).toBe('[초안 피드백: 초안]\n사항 1: 첫 의견\n사항 3: 세 번째');
  });

  it('이미지 표기와 아무 내용 없음을 처리한다', () => {
    expect(composeFeedbackText('초안', [
      { number: 2, text: '문구', imageCount: 1 },
    ])).toBe('[초안 피드백: 초안]\n사항 2 (이미지 1): 문구');
    expect(composeFeedbackText('초안', [
      { number: 1, text: '', imageCount: 0 },
    ])).toBe('');
  });

  it('이미지 번호는 카드 전체의 flatMap 순서로 이어 붙인다', () => {
    expect(composeFeedbackText('초안', [
      { number: 1, text: '첫 의견', imageCount: 2 },
      { number: 2, text: '', imageCount: 1 },
      { number: 3, text: '이미지 없음', imageCount: 0 },
    ])).toBe('[초안 피드백: 초안]\n사항 1 (이미지 1, 2): 첫 의견\n사항 2 (이미지 3)\n사항 3: 이미지 없음');
  });

  it('특수문자와 긴 글을 안전하게 유지한다', () => {
    const text = 'A <tag> & "문구"\n두 번째 줄';
    expect(composeFeedbackText('특수 <초안>', [
      { number: 1, text, imageCount: 0 },
    ])).toBe('[초안 피드백: 특수 <초안>]\n사항 1: A <tag> & "문구"\n두 번째 줄');
  });
});

describe('피드백 카드 마크업', () => {
  it('카드는 어시스턴트 분기에서만 렌더링한다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/NativeChatView.tsx'), 'utf8');
    expect(src).toMatch(/case 'assistant':[\s\S]*FeedbackCard/);
  });
  it('서버 렌더에서 첫 칸과 추가·전송 버튼이 보인다', () => {
    const markup = renderToStaticMarkup(createElement(FeedbackCard, {
      feedback: { title: '정책 초안', summary: '항목별 의견' },
      draftKey: 'test-feedback',
      onSend: () => true,
      onStageImage: async () => ({ ok: true, path: '/tmp/a.png', error: null }),
    }));
    expect(markup).toContain('초안 피드백: 정책 초안');
    expect(markup).toContain('사항 1');
    expect(markup).toContain('+ 사항 추가');
    expect(markup).toContain('피드백 보내기');
    expect(markup).toContain('aria-label="피드백 사항 추가"');
  });

  it('이미 전송된 카드는 처음부터 접힌 상태로 렌더링한다', () => {
    const markup = renderToStaticMarkup(createElement(FeedbackCard, {
      feedback: { title: '정책 초안', summary: '항목별 의견' },
      draftKey: 'sent-feedback',
      alreadySent: true,
      onSend: () => true,
      onStageImage: async () => ({ ok: true, path: '/tmp/a.png', error: null }),
    }));
    expect(markup).toContain('✓ 피드백 전송됨');
    expect(markup).not.toContain('피드백 보내기');
  });
});
