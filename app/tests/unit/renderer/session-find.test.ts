import { describe, expect, it } from 'vitest';
import { findSessionMatches, nextSessionFindIndex } from '../../../src/renderer/logic/session-find';

describe('세션 대화 검색 순수 로직', () => {
  it('한글·대소문자를 구분하지 않고 정규식 기호를 문자 그대로 찾는다', () => {
    const matches = findSessionMatches('한글', [
      { id: 'u1', kind: 'user', text: '한글 한글 테스트' },
      { id: 'a1', kind: 'assistant', text: '다른 본문' },
    ]);
    expect(matches).toHaveLength(2);
    expect(matches.map((match) => match.start)).toEqual([0, 3]);

    expect(findSessionMatches('a+b', [{ id: 'a1', kind: 'assistant', text: 'A+B a+b' }])).toHaveLength(2);
  });

  it('빈 검색어와 결과 없음은 매치를 만들지 않는다', () => {
    expect(findSessionMatches('', [{ id: 'u1', kind: 'user', text: '본문' }])).toEqual([]);
    expect(findSessionMatches('없음', [{ id: 'u1', kind: 'user', text: '본문' }])).toEqual([]);
  });

  it('반복 일치를 비중복으로 세고 이전·다음 순환을 계산한다', () => {
    const matches = findSessionMatches('aa', [{ id: 'u1', kind: 'user', text: 'aaa aa' }]);
    expect(matches).toHaveLength(2);
    expect(nextSessionFindIndex(-1, 2, 1)).toBe(0);
    expect(nextSessionFindIndex(-1, 2, -1)).toBe(1);
    expect(nextSessionFindIndex(1, 2, 1)).toBe(0);
    expect(nextSessionFindIndex(0, 2, -1)).toBe(1);
    expect(nextSessionFindIndex(-1, 0, 1)).toBe(-1);
  });

  it('사용자와 AI 본문만 문서 항목으로 넣는다', () => {
    const matches = findSessionMatches('검색', [
      { id: 'u1', kind: 'user', text: '검색 사용자' },
      { id: 'a1', kind: 'assistant', text: '검색 답변' },
    ]);
    expect(matches.map((match) => `${match.itemKind}:${match.occurrence}`)).toEqual(['user:0', 'assistant:0']);
  });
});
