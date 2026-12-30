/**
 * TASK-117 REQ-1: 마커 없는 결정 질문 감지 규칙(`needsChoiceMarker`)과 렌더러 파서(`parseUserChoice`)의 일치.
 * 가드는 렌더러 로직을 import하지 않고 자체 구현하므로, 어긋나면 이 시험이 실패한다. 입력은 문자열로만 넣는다.
 */
import { describe, expect, it } from 'vitest';
import { parseUserChoice } from '../../../src/renderer/logic/user-choice';
import { needsChoiceMarker, needsChoiceMarkerForTurn } from '../../../src/main/ipc/choice-marker-guard';

const MARK = '<!-- USER-CHOICE: ';
const valid = (extra = '') => `${MARK}{"title":"Q-9 결정","options":[{"id":"A","label":"A안","value":"A안 Q-9"},{"id":"B","label":"B안","value":"B안 Q-9"}]${extra}} -->`;
const WORDS = '논안: 무엇을 정할지\n1안: 가\n2안: 나';

describe('REQ-1 감지 규칙', () => {
  it('① 논안·1안·2안이 모두 있고 마커가 없으면 true', () => {
    expect(needsChoiceMarker(WORDS)).toBe(true);
    expect(needsChoiceMarker(`**논안** 정할 것\n- 1안(추천): 가\n- 2안: 나\n추천은 1안입니다.`)).toBe(true);
  });

  it('② 유효 마커가 한 줄에 단독으로, 코드 펜스 밖에 있으면 false', () => {
    expect(needsChoiceMarker(`${WORDS}\n\n${valid()}`)).toBe(false);
    expect(needsChoiceMarker(`${valid()}\n${WORDS}`)).toBe(false);
    expect(needsChoiceMarker(`${WORDS}\n   ${valid()}   \n끝`)).toBe(false);
    expect(needsChoiceMarker(`${WORDS}\r\n${valid()}\r\n`)).toBe(false);
  });

  it('③ 마커가 코드 펜스 안·문장 중간·깨진 JSON·선택지 없음이면 마커 없음과 같은 취급(true)', () => {
    expect(needsChoiceMarker(`${WORDS}\n\`\`\`\n${valid()}\n\`\`\``)).toBe(true);
    expect(needsChoiceMarker(`${WORDS}\n~~~\n${valid()}\n~~~`)).toBe(true);
    expect(needsChoiceMarker(`${WORDS}\n앞에 글자 ${valid()}`)).toBe(true);
    expect(needsChoiceMarker(`${WORDS}\n${valid()} 뒤에 글자`)).toBe(true);
    expect(needsChoiceMarker(`${WORDS}\n${MARK}{"title":"x","options":[ -->`)).toBe(true);
    expect(needsChoiceMarker(`${WORDS}\n${MARK}{"title":"x","options":[]} -->`)).toBe(true);
    expect(needsChoiceMarker(`${WORDS}\n${MARK}{"title":"","options":[{"id":"A","label":"a","value":"v"}]} -->`)).toBe(true);
    // 펜스가 닫힌 뒤의 마커는 유효.
    expect(needsChoiceMarker(`${WORDS}\n\`\`\`\n예시\n\`\`\`\n${valid()}`)).toBe(false);
  });

  it('의도된 이탈(지시서 ③ 문구와 다름): 선택지 1개 마커도 "마커 있음"이다 — 렌더러가 1개짜리 카드를 만들어 주기 때문이다(일치 시험의 근거)', () => {
    const oneOption = `${MARK}{"title":"Q-9","options":[{"id":"A","label":"a","value":"v"}]} -->`;
    expect(parseUserChoice(oneOption)).not.toBeNull();
    expect(needsChoiceMarker(`${WORDS}\n${oneOption}`)).toBe(false);
  });

  it('④ 1안·2안 중 하나만 있거나 문장 속 언급이면 false(마커 없어도 결정 질문이 아니다)', () => {
    expect(needsChoiceMarker('`Q-42` 1안으로 확정했습니다')).toBe(false);
    expect(needsChoiceMarker('어제 1안과 2안을 비교해 1안으로 진행했습니다')).toBe(false);
    expect(needsChoiceMarker('논안: x\n1안: 가')).toBe(false);
    expect(needsChoiceMarker('논안: x\n2안: 나')).toBe(false);
    expect(needsChoiceMarker('')).toBe(false);
    expect(needsChoiceMarker('안녕하세요')).toBe(false);
  });

  it('TASK-711: 논안 낱말이 없어도 줄 머리의 1안·2안 짝이나 Q-n 번호 선택지는 결정 질문이다', () => {
    expect(needsChoiceMarker('1안: 가\n2안: 나')).toBe(true);
    expect(needsChoiceMarker('- **1안(추천):** 가\n- **2안:** 나')).toBe(true);
    expect(needsChoiceMarker('### Q-7 어느 쪽으로 할까요?\n1. 가\n2. 나')).toBe(true);
    expect(needsChoiceMarker('Q-7 결과를 반영했습니다.\n1. 가\n2. 나')).toBe(false);
  });

  it('⑤ 빈 문자열·수 MB 문자열도 2초 이내', () => {
    const started = performance.now();
    needsChoiceMarker('');
    needsChoiceMarker(`${'가'.repeat(5_000_000)}${WORDS}`);
    needsChoiceMarker(`${'<!-- USER-CHOICE: '.repeat(200_000)}\n${WORDS}`);
    needsChoiceMarker(`${'```\n'.repeat(500_000)}${WORDS}`);
    needsChoiceMarker(`${MARK}${'{"a":['.repeat(400_000)} -->\n${WORDS}`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('턴 단위: 같은 턴의 여러 어시스턴트 항목 중 하나에 유효 마커가 있으면 false, 낱말은 합쳐서 본다', () => {
    expect(needsChoiceMarkerForTurn(['논안: x', '1안: 가\n2안: 나'])).toBe(true);
    expect(needsChoiceMarkerForTurn(['논안: x\n1안\n2안', valid()])).toBe(false);
    expect(needsChoiceMarkerForTurn([])).toBe(false);
    expect(needsChoiceMarkerForTurn(['일반 답변'])).toBe(false);
  });
});

const CASES: readonly (readonly [string, string])[] = [
  ['유효 2개', valid()],
  ['유효 앞뒤 공백', `   ${valid()}  `],
  ['논안 본문 뒤 유효', `${WORDS}\n\n${valid()}`],
  ['선택지 1개(렌더러는 카드를 만든다)', `${MARK}{"title":"t","options":[{"id":"A","label":"a","value":"v"}]} -->`],
  ['선택지 6개', `${MARK}{"title":"t","options":[${[1, 2, 3, 4, 5, 6].map((n) => `{"id":"o${n}","label":"l${n}","value":"v${n}"}`).join(',')}]} -->`],
  ['선택지 7개(렌더러 거부)', `${MARK}{"title":"t","options":[${[1, 2, 3, 4, 5, 6, 7].map((n) => `{"id":"o${n}","label":"l${n}","value":"v${n}"}`).join(',')}]} -->`],
  ['선택지 0개', `${MARK}{"title":"t","options":[]} -->`],
  ['제목 공백', `${MARK}{"title":"   ","options":[{"id":"A","label":"a","value":"v"}]} -->`],
  ['제목 숫자', `${MARK}{"title":5,"options":[{"id":"A","label":"a","value":"v"}]} -->`],
  ['id 중복', `${MARK}{"title":"t","options":[{"id":"A","label":"a","value":"v"},{"id":"A","label":"b","value":"w"}]} -->`],
  ['id 제어문자 정화 뒤 중복', `${MARK}{"title":"t","options":[{"id":"a\\u0000","label":"a","value":"v"},{"id":"a\\u0001","label":"b","value":"w"}]} -->`],
  // BiDi 제어 문자만 다른 두 id는 정화 뒤 같아져 중복이다(코드 값으로 만들어 소스에 보이지 않는 문자를 두지 않는다).
  ['id가 BiDi 문자만 달라 정화 뒤 중복', `${MARK}{"title":"t","options":[{"id":"a${String.fromCharCode(0x202e)}","label":"a","value":"v"},{"id":"a${String.fromCharCode(0x202d)}","label":"b","value":"w"}]} -->`],
  ['긴 id 길이 같음(절삭 뒤 중복)', `${MARK}{"title":"t","options":[{"id":"${'x'.repeat(90)}a","label":"a","value":"v"},{"id":"${'x'.repeat(90)}b","label":"b","value":"w"}]} -->`],
  ['label 빠짐', `${MARK}{"title":"t","options":[{"id":"A","value":"v"}]} -->`],
  ['value 빈 문자열', `${MARK}{"title":"t","options":[{"id":"A","label":"a","value":""}]} -->`],
  ['옵션이 배열', `${MARK}{"title":"t","options":[["A"]]} -->`],
  ['옵션이 null', `${MARK}{"title":"t","options":[null]} -->`],
  ['루트가 배열', `${MARK}[{"title":"t"}] -->`],
  ['루트가 null', `${MARK}null -->`],
  ['summary 문자열', valid(',"summary":"요약"')],
  ['summary 빈 문자열(렌더러 거부)', valid(',"summary":""')],
  ['summary null(렌더러 거부)', valid(',"summary":null')],
  ['summary 숫자(렌더러 거부)', valid(',"summary":5')],
  ['깨진 JSON', `${MARK}{"title": -->`],
  ['닫는 표시 없음', `${MARK}{"title":"t","options":[{"id":"A","label":"a","value":"v"}]}`],
  ['펜스 안', `\`\`\`\n${valid()}\n\`\`\``],
  ['틸드 펜스 안', `~~~\n${valid()}\n~~~`],
  ['펜스 닫힌 뒤', `\`\`\`\n예\n\`\`\`\n${valid()}`],
  ['열린 채 끝난 펜스 뒤', `\`\`\`\n예\n${valid()}`],
  ['문장 중간', `앞 ${valid()}`],
  ['끝에 글자', `${valid()} 뒤`],
  ['첫 마커가 깨져 있고 둘째는 유효(렌더러는 첫 마커만 본다)', `${MARK}{"title": -->\n${valid()}`],
  ['첫 마커가 유효, 둘째는 깨짐', `${valid()}\n${MARK}{"title": -->`],
  ['앞 글자가 있는 마커 뒤의 유효 마커', `글 ${valid()}\n${valid()}`],
  ['마커 이름 대소문자 다름', valid().replace('USER-CHOICE', 'user-choice')],
  ['콜론 앞 공백', valid().replace('USER-CHOICE:', 'USER-CHOICE :')],
  ['CRLF 줄 끝', `앞\r\n${valid()}\r\n뒤`],
  ['제목 길이 초과(정화·절삭 후에도 유효)', `${MARK}{"title":"${'가'.repeat(400)}","options":[{"id":"A","label":"a","value":"v"}]} -->`],
  ['한 줄에 마커 둘', `${valid()} ${valid()}`],
];

describe('렌더러 파서와의 일치', () => {
  it.each(CASES)('%s', (_label, text) => {
    const rendererMakesCard = parseUserChoice(text) !== null;
    // 낱말 조건과 무관하게 마커 판정만 비교한다(논안 낱말을 더해 비교).
    expect(needsChoiceMarker(`${WORDS}\n${text}`)).toBe(!rendererMakesCard);
  });

  it(`표본이 20개 이상이다(${CASES.length})`, () => { expect(CASES.length).toBeGreaterThanOrEqual(20); });

  it('렌더러가 카드를 만드는 표본과 못 만드는 표본이 모두 충분히 들어 있다(시험이 한쪽으로 치우치지 않는다)', () => {
    const made = CASES.filter(([, text]) => parseUserChoice(text) !== null).length;
    expect(made).toBeGreaterThanOrEqual(8);
    expect(CASES.length - made).toBeGreaterThanOrEqual(15);
  });
});
