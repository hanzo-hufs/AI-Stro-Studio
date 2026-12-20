import { describe, expect, it } from 'vitest';
import { parseUserChoice, pendingUserChoices } from '../../../src/renderer/logic/user-choice';

const option = { id: 'A', label: '문서 열기', value: '문서를 열어 주세요.' };
const choice = { title: '다음 작업 선택', options: [option] };

function marker(input: unknown = choice): string {
  return `<!-- USER-CHOICE: ${JSON.stringify(input)} -->`;
}

describe('사용자 선택 카드의 입력 검증', () => {
  it.each([
    ['빈 메시지', ''],
    ['일반 문장', '문서를 확인해 주세요.'],
    ['잘못된 JSON', '<!-- USER-CHOICE: { -->'],
    ['JSON null', marker(null)],
    ['JSON 배열', marker([])],
    ['제목 누락', marker({ options: [option] })],
    ['공백 제목', marker({ ...choice, title: ' ' })],
    ['옵션 없음', marker({ ...choice, options: [] })],
    ['옵션 일곱 개', marker({ ...choice, options: Array.from({ length: 7 }, (_, i) => ({ ...option, id: String(i) })) })],
    ['중복 옵션 ID', marker({ ...choice, options: [option, option] })],
    ['객체 옵션 값', marker({ ...choice, options: [{ ...option, value: { text: option.value } }] })],
    ['숫자 요약', marker({ ...choice, summary: 1 })],
    ['백틱 펜스 예제', ['```md', marker(), '```'].join('\n')],
    ['물결표 펜스 예제', ['~~~md', marker(), '~~~'].join('\n')],
    ['닫히지 않은 예제 펜스', ['```md', marker()].join('\n')],
    ['같은 줄 앞 문장', `예제 ${marker()}`],
    ['같은 줄 뒤 문장', `${marker()} 예제`],
  ])('%s 입력에 카드를 만들지 않는다', (_label, markdown) => {
    expect(parseUserChoice(markdown)).toBeNull();
  });

  it('정상 카드와 앞뒤 본문을 반환한다', () => {
    expect(parseUserChoice(`안내\n${marker()}\n참고`)).toEqual({
      choice: { ...choice, summary: null },
      markdown: '안내\n참고',
    });
  });

  it('제목의 제어 문자를 대체 문자로 표시한다', () => {
    expect(parseUserChoice(marker({ ...choice, title: '다음\u0000작업' }))?.choice.title).toBe('다음�작업');
  });

  it('대화가 없으면 대기 중인 선택 카드도 없다', () => {
    expect(pendingUserChoices()).toEqual([]);
  });
});
