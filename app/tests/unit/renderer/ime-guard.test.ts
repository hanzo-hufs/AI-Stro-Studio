import { describe, expect, it } from 'vitest';
import { buildUserInput, createImeGuard } from '../../../src/renderer/logic/ime';

const enter = { key: 'Enter', shiftKey: false };

describe('한글 IME 안전 입력 가드', () => {
  it('조합 중이 아니면 Enter는 전송', () => {
    expect(createImeGuard().shouldSubmit(enter)).toBe(true);
  });

  it('compositionstart~compositionend 사이 Enter는 전송하지 않는다(중복 전송 방지)', () => {
    const g = createImeGuard();
    g.compositionStart();
    expect(g.isComposing()).toBe(true);
    expect(g.shouldSubmit(enter)).toBe(false);
    g.compositionEnd();
    expect(g.isComposing()).toBe(false);
    expect(g.shouldSubmit(enter)).toBe(true);
  });

  it('이벤트 자체가 isComposing이거나 keyCode 229(IME 처리 중)면 전송하지 않는다', () => {
    const g = createImeGuard();
    expect(g.shouldSubmit({ ...enter, isComposing: true })).toBe(false);
    expect(g.shouldSubmit({ ...enter, keyCode: 229 })).toBe(false);
  });

  it('Shift+Enter는 줄바꿈, 다른 키는 전송 아님', () => {
    const g = createImeGuard();
    expect(g.shouldSubmit({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(g.shouldSubmit({ key: 'a', shiftKey: false })).toBe(false);
  });

  it('전송 페이로드는 항상 source "user"이고 끝에 CR을 붙인다', () => {
    const p = buildUserInput('s-1', '보고 확인해');
    expect(p).toEqual({ sessionId: 's-1', data: '보고 확인해\r', source: 'user' });
  });

  it('빈 문자열·공백만 있으면 보내지 않는다', () => {
    expect(buildUserInput('s-1', '')).toBeNull();
    expect(buildUserInput('s-1', '  \n ')).toBeNull();
  });
});
