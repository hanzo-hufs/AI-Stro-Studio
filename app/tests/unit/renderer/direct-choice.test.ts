/**
 * TASK-076 (DEC-88): 결정 선택 카드 개선 — 직접 입력 칸(제3안) · 선택 대기 중 예약 자동 송신 보류 · 입력 초안 보존.
 * 순수 로직(user-choice.ts)은 단위로, 컴포넌트는 서버 렌더 마크업과 소스 구조로 검증한다(렌더러 테스트는 DOM 없이 node 환경).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectChoiceCard } from '../../../src/renderer/components/session/DirectChoiceCard';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';
import {
  DIRECT_INPUT_MAX, canAutoSendQueued, choiceDraftKey, clearChoiceDraft, consumeHoldBypass, createChoiceSubmission, extractQuestionTag,
  formatDirectChoiceReply, getChoiceDraft, nextAutoSendIndex, normalizeDirectInput, parseUserChoice, registerHoldBypass, resetChoiceDrafts, setChoiceDraft, type UserChoice,
} from '../../../src/renderer/logic/user-choice';

const MARKER = '<!-- USER-CHOICE: {"title":"배포 방식","summary":"선택해 주세요","options":[{"id":"now","label":"지금","value":"지금 배포"},{"id":"later","label":"나중","value":"배포 보류"}]} -->';
const CHOICE: UserChoice = parseUserChoice(MARKER)!.choice;
const AT = '2026-01-01T00:00:00.000Z';

function view(items: readonly ChatViewItem[], state: ChatView['state'] = 'IDLE_PROMPT'): ChatView {
  return { ...emptyChatView(state), items };
}
const assistant = (turnId: string, markdown: string): ChatViewItem => ({ kind: 'assistant', id: `a-${turnId}`, at: AT, turnId, markdown, streaming: false });
const user = (turnId: string, origin: string, text = '답'): ChatViewItem => ({ kind: 'user', id: `u-${turnId}-${origin}`, at: AT, turnId, text, origin } as ChatViewItem);

beforeEach(() => resetChoiceDrafts());

describe('REQ-4 직접 입력 정규화', () => {
  it('앞뒤 공백을 지우고 빈 값·공백뿐인 값은 거부한다', () => {
    expect(normalizeDirectInput('  제3안: 다음 주에 하자  ')).toBe('제3안: 다음 주에 하자');
    expect(normalizeDirectInput('')).toBeNull();
    expect(normalizeDirectInput('   \n\t ')).toBeNull();
  });

  it('줄바꿈은 안쪽에 있으면 보존하고 너무 길면 거부한다', () => {
    expect(normalizeDirectInput('첫 줄\n둘째 줄')).toBe('첫 줄\n둘째 줄');
    expect(normalizeDirectInput('가'.repeat(DIRECT_INPUT_MAX))).not.toBeNull();
    expect(normalizeDirectInput('가'.repeat(DIRECT_INPUT_MAX + 1))).toBeNull();
  });
});

describe('REQ-2 선택 대기 중 예약 자동 송신 보류 판정', () => {
  it('답하지 않은 선택 카드가 있으면 보류한다', () => {
    expect(canAutoSendQueued(view([assistant('t1', MARKER)]))).toBe(false);
  });

  it('사용자가 답한 뒤에는 재개한다(원래 순서 그대로 맨 앞부터 송신 가능)', () => {
    expect(canAutoSendQueued(view([assistant('t1', MARKER), user('t1', 'user')]))).toBe(true);
  });

  it('선택 카드가 없거나 대화가 없으면 보류하지 않는다', () => {
    expect(canAutoSendQueued(undefined)).toBe(true);
    expect(canAutoSendQueued(view([]))).toBe(true);
    expect(canAutoSendQueued(view([assistant('t1', '일반 답변')]))).toBe(true);
  });

  it('체인 메시지는 선택에 대한 사용자의 답이 아니므로 보류가 이어진다', () => {
    expect(canAutoSendQueued(view([assistant('t1', MARKER), user('t1', 'chain')]))).toBe(false);
  });

  // TASK-092: "가장 최근 턴의 카드만 보류"를 철회했다. 뒤에 어시스턴트 턴이 이어져도 답하지 않은 카드가 있으면 보류한다.
  // 오래된 카드가 대기열을 영구히 막지 않는 이유는 사용자가 말만 걸어도 답으로 인정돼 풀리고, 강제 송신·끼어들기가 항상 가능하기 때문이다.
  it('뒤에 새 턴이 이어져도 미답변 카드가 하나라도 있으면 보류하고, 사용자가 말을 걸면 풀린다', () => {
    expect(canAutoSendQueued(view([assistant('t1', MARKER), assistant('t2', '다음 답변')]))).toBe(false);
    expect(canAutoSendQueued(view([assistant('t1', MARKER), assistant('t2', MARKER.replace('배포 방식', '새 안건'))]))).toBe(false);
    expect(canAutoSendQueued(view([assistant('t1', MARKER), assistant('t2', '다음 답변'), user('t3', 'user')]))).toBe(true);
  });

  it('코드 예제 속 마커는 선택 카드가 아니므로 보류하지 않는다', () => {
    const fenced = `\`\`\`md\n${MARKER}\n\`\`\``;
    expect(canAutoSendQueued(view([assistant('t1', fenced)]))).toBe(true);
  });
});

describe('REQ-2 교착 방지: 선택 카드의 답이 예약 대기열에 쌓인 경우', () => {
  const pending = view([assistant('t1', MARKER)]);
  const q = (...texts: string[]) => texts.map((text, i) => ({ id: `m${i}`, text }));

  it('보류 중이 아니면 맨 앞(0번)을, 대기열이 비면 -1을 돌려준다', () => {
    expect(nextAutoSendIndex(view([]), q('a', 'b'))).toBe(0);
    expect(nextAutoSendIndex(view([]), [])).toBe(-1);
  });

  it('보류 중이고 선택 답이 아닌 예약만 있으면 아무것도 보내지 않는다(대기열은 그대로)', () => {
    expect(nextAutoSendIndex(pending, q('예약 1', '예약 2'))).toBe(-1);
  });

  it('선택 답으로 등록된 문구는 앞의 예약 문구를 건너뛰고 먼저 나간다(교착 방지)', () => {
    registerHoldBypass('제3안으로 가자');
    expect(nextAutoSendIndex(pending, q('예약 1', '예약 2', ' 제3안으로 가자 '))).toBe(2);
  });

  it('바로 끼어들기로 등록된 문구는 선택 대기 중에도 나간다(steer가 보류에 막히지 않음)', () => {
    registerHoldBypass('지금 이것부터 해줘');
    expect(nextAutoSendIndex(pending, q('예약 1', '지금 이것부터 해줘'))).toBe(1);
  });

  it('보낸 뒤 소비하면 같은 문구가 다시 예약돼도 보류가 적용된다', () => {
    registerHoldBypass('지금 배포');
    expect(consumeHoldBypass('지금 배포')).toBe(true);
    expect(consumeHoldBypass('지금 배포')).toBe(false);
    expect(nextAutoSendIndex(pending, q('지금 배포'))).toBe(-1);
  });

  it('카드 전송(버튼·직접 입력)은 보낸 값을 선택 답으로 등록한다', () => {
    const submit = createChoiceSubmission(() => undefined);
    submit.sendDirect(' 제3안 ');
    expect(nextAutoSendIndex(pending, q('예약', '제3안'))).toBe(1);
  });
});

describe('REQ-1 전송이 실제로 거부되면(해체 잠금·세션 종료 등) 잠그지 않고 다시 시도할 수 있다', () => {
  it('전송 함수가 false를 돌려주면 전송하지 않은 것으로 되돌리고 보류 통과 등록도 지운다', () => {
    let accept = false;
    const onSend = vi.fn(() => accept);
    const submit = createChoiceSubmission(onSend);
    expect(submit.sendDirect('제3안')).toBe(false);
    expect(submit.sent()).toBeNull();
    expect(nextAutoSendIndex(view([assistant('t1', MARKER)]), [{ text: '제3안' }])).toBe(-1);
    accept = true;
    expect(submit.sendDirect('제3안')).toBe(true);
    expect(submit.sent()).toBe('direct');
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('반환값이 없는 전송 함수(void)는 성공으로 본다', () => {
    const submit = createChoiceSubmission(() => undefined);
    expect(submit.sendOption(CHOICE.options[0]!)).toBe(true);
  });
});

describe('REQ-1 선택 전송(버튼·직접 입력)은 정확히 1회만, 한쪽을 쓰면 다른 쪽도 잠긴다', () => {
  it('버튼 선택 뒤에는 직접 입력도 다른 버튼도 전송되지 않는다', () => {
    const onSend = vi.fn();
    const submit = createChoiceSubmission(onSend);
    expect(submit.sendOption(CHOICE.options[0]!)).toBe(true);
    expect(submit.sendOption(CHOICE.options[1]!)).toBe(false);
    expect(submit.sendOption(CHOICE.options[0]!)).toBe(false);
    expect(submit.sendDirect('제3안')).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('지금 배포');
    expect(submit.sent()).toBe('option:now');
  });

  it('직접 입력 뒤에는 버튼도 다시 직접 입력도 전송되지 않고, 전송값은 정규화된다', () => {
    const onSend = vi.fn();
    const submit = createChoiceSubmission(onSend);
    expect(submit.sendDirect('  제3안으로 가자 ')).toBe(true);
    expect(submit.sendDirect('또')).toBe(false);
    expect(submit.sendOption(CHOICE.options[0]!)).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('제3안으로 가자');
    expect(submit.sent()).toBe('direct');
  });

  it('빈 직접 입력은 전송하지 않고 잠그지도 않는다(이후 버튼 선택 가능)', () => {
    const onSend = vi.fn();
    const submit = createChoiceSubmission(onSend);
    expect(submit.sendDirect('   ')).toBe(false);
    expect(submit.sent()).toBeNull();
    expect(submit.sendOption(CHOICE.options[1]!)).toBe(true);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('배포 보류');
  });
});

describe('REQ-3 선택 카드 초안 보존', () => {
  it('같은 선택 카드는 어느 화면에서 그려도 같은 초안 키를 쓰고, 다른 선택 카드는 다른 키를 쓴다', () => {
    const again = parseUserChoice(`앞 문장\n${MARKER}`)!.choice;
    expect(choiceDraftKey(again)).toBe(choiceDraftKey(CHOICE));
    const other = parseUserChoice(MARKER.replace('배포 방식', '다른 안건'))!.choice;
    expect(choiceDraftKey(other)).not.toBe(choiceDraftKey(CHOICE));
  });

  it('초안은 저장·조회·삭제되고 카드가 다시 만들어져도(다른 화면 전환 등) 남는다', () => {
    const key = choiceDraftKey(CHOICE);
    expect(getChoiceDraft(key)).toBe('');
    setChoiceDraft(key, '쓰던 제3안');
    expect(getChoiceDraft(key)).toBe('쓰던 제3안');
    clearChoiceDraft(key);
    expect(getChoiceDraft(key)).toBe('');
    setChoiceDraft(key, '쓰던 제3안');
    setChoiceDraft(key, '');
    expect(getChoiceDraft(key)).toBe('');
  });

  it('저장된 초안이 많아져도 오래된 것부터 버려 무한히 늘지 않는다', () => {
    for (let i = 0; i < 80; i += 1) setChoiceDraft(`k${i}`, `초안 ${i}`);
    expect(getChoiceDraft('k0')).toBe('');
    expect(getChoiceDraft('k79')).toBe('초안 79');
  });

  it('카드를 다시 그리면 저장된 초안이 입력 칸에 그대로 들어 있고 전송 버튼이 켜져 있다', () => {
    setChoiceDraft(choiceDraftKey(CHOICE), '쓰던 제3안');
    const html = renderToStaticMarkup(createElement(DirectChoiceCard, { choice: CHOICE, onSend: () => undefined }));
    expect(html).toContain('쓰던 제3안');
    expect(html).not.toMatch(/<button[^>]*aria-label="직접 입력 전송"[^>]*disabled/);
  });
});

describe('REQ-1·5 카드 마크업', () => {
  const html = (props: { disabled?: boolean } = {}) => renderToStaticMarkup(createElement(DirectChoiceCard, { choice: CHOICE, onSend: () => undefined, ...props }));

  it('선택지 버튼 다음에 접근 가능한 `기타 (직접 입력)` 칸과 전송 버튼이 있다', () => {
    const markup = html();
    expect(markup).toContain('지금');
    expect(markup).toContain('나중');
    expect(markup).toMatch(/<textarea[^>]*aria-label="기타 \(직접 입력\)"/);
    expect(markup).toMatch(/<label[^>]*for="([^"]+)"[^>]*>기타 \(직접 입력\)<\/label>/);
    expect(markup).toMatch(/<button[^>]*aria-label="직접 입력 전송"/);
  });

  it('`제3안` 표현을 쓰지 않고 `기타` 안내를 보여 준다', () => {
    const markup = html();
    expect(markup).not.toContain('제3안');
    expect(markup).toContain('기타');
    expect(markup).toContain('위 선택지에 없는 안건이나 의견을 입력하세요');
  });

  it('빈 입력이면 전송 버튼이 비활성이다', () => {
    expect(html()).toMatch(/<button[^>]*aria-label="직접 입력 전송"[^>]*disabled=""/);
  });

  it('선택 불가(disabled) 상태면 입력 칸도 비활성이다', () => {
    expect(html({ disabled: true })).toMatch(/<textarea[^>]*disabled=""/);
  });

  it('입력 칸 길이 상한을 둔다', () => {
    expect(html()).toContain(`maxLength="${DIRECT_INPUT_MAX}"`);
  });
});

describe('TASK-080 REQ-1·2·4 선택지 세로 목록과 기타 입력 칸 배치', () => {
  const choiceOf = (labels: readonly string[]): UserChoice => ({
    title: '안건', summary: null, options: labels.map((label, i) => ({ id: `o${i}`, label, value: `값${i}` })),
  });
  const markupOf = (choice: UserChoice) => renderToStaticMarkup(createElement(DirectChoiceCard, { choice, onSend: () => undefined }));
  const group = (markup: string) => markup.match(/<div[^>]*role="group"[^>]*aria-label="선택지"[^>]*>([\s\S]*?)<\/div>/);

  it('선택지는 role="group"(aria-label "선택지") 세로 목록 컨테이너 안에 있고 가로 줄바꿈(row-wrap)이 아니다', () => {
    const markup = markupOf(choiceOf(['가', '나']));
    expect(group(markup)).not.toBeNull();
    expect(markup).toContain('direct-choice-options');
    expect(markup).not.toContain('row-wrap');
  });

  it.each([2, 5, 6])('옵션 %i개가 모두 버튼으로 마커 순서대로 그려진다', (count) => {
    const labels = Array.from({ length: count }, (_, i) => `안${i + 1}-라벨`);
    const inner = group(markupOf(choiceOf(labels)))?.[1] ?? '';
    const found = [...inner.matchAll(/<button[^>]*class="[^"]*direct-choice-option[^"]*"[^>]*>(.*?)<\/button>/g)].map((m) => m[1]);
    expect(found).toEqual(labels);
  });

  it('긴 라벨도 한 버튼에 전문이 그대로 들어간다(잘라 내지 않음)', () => {
    const long = '아주 긴 선택지 설명 '.repeat(20).trim();
    expect(markupOf(choiceOf([long, '짧음']))).toContain(long);
  });

  it('Tab 순서: 선택지 버튼들 → 기타 입력 칸 → 전송 버튼', () => {
    const markup = markupOf(choiceOf(['가', '나', '다']));
    const last = markup.lastIndexOf('direct-choice-option"');
    const textarea = markup.indexOf('<textarea');
    const send = markup.indexOf('aria-label="직접 입력 전송"');
    expect(last).toBeGreaterThan(-1);
    expect(textarea).toBeGreaterThan(last);
    expect(send).toBeGreaterThan(textarea);
  });

  it('CSS: 선택지 버튼은 전체 폭·왼쪽 정렬·줄바꿈을 허용하고 토큰만 쓴다', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    const rules = css.split('\n').filter((line) => line.startsWith('.direct-choice-'));
    const option = rules.find((rule) => rule.startsWith('.direct-choice-option '));
    expect(option).toMatch(/width:\s*100%/);
    expect(option).toMatch(/text-align:\s*left/);
    expect(option).toMatch(/white-space:\s*normal/);
    const list = rules.find((rule) => rule.startsWith('.direct-choice-options '));
    expect(list).toMatch(/flex-direction:\s*column/);
    for (const rule of rules) expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });
});

describe('이미 답한 선택 카드는 대화창에서 잠긴다', () => {
  const noop = () => undefined;
  const render = (items: readonly ChatViewItem[]) => renderToStaticMarkup(createElement(NativeChatView, {
    view: view(items), aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop, onSendChoice: noop,
  }));
  const optionButton = /<button[^>]*>지금<\/button>/;

  it('답하지 않은 카드는 버튼이 켜져 있다', () => {
    const html = render([assistant('t1', MARKER)]);
    expect(html.match(optionButton)?.[0]).toBeDefined();
    expect(html.match(optionButton)?.[0]).not.toContain('disabled');
  });

  it('사용자가 답한 뒤의 카드는 버튼과 직접 입력이 잠긴다(화면 전환·재마운트 뒤에도 이중 답변 방지)', () => {
    const html = render([assistant('t1', MARKER), user('t1', 'user')]);
    expect(html.match(optionButton)?.[0]).toContain('disabled');
    expect(html).toMatch(/<textarea[^>]*disabled=""/);
  });
});

describe('REQ-2·3 구조 확인(DOM 없는 환경의 한계를 보완)', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

  it('예약 자동 송신 효과는 보류 판정을 쓰고, 강제 송신(sendQueuedNow)은 쓰지 않는다', () => {
    const src = read('data/useStudio.ts');
    const effect = src.slice(src.indexOf('예약된 메시지 자동 전송'), src.indexOf('const interrupt = useCallback'));
    expect(effect).toContain('nextAutoSendIndex(view, list)');
    const forced = src.slice(src.indexOf('const sendQueuedNow = useCallback'), src.indexOf('const stageImage = useCallback'));
    expect(forced).not.toContain('canAutoSendQueued');
    // 바로 끼어들기(steer)는 대기열을 거치므로 보류 통과로 등록한다.
    const steer = src.slice(src.indexOf('const steerChat = useCallback'), src.indexOf('const cancelQueued = useCallback'));
    expect(steer).toContain('registerHoldBypass(text)');
    // 보류 통과 표시는 전송이 끝난 뒤에만 지우고, 대기열로 되돌아가는 거부(busy 등)에서는 지우지 않는다.
    const requeue = effect.slice(effect.indexOf('다시 대기열로 돌아가므로'), effect.indexOf('consumeHoldBypass(head.text);'));
    expect(requeue).toContain('return;');
  });

  it('선택 카드는 작성창(Composer) 상태를 건드리지 않는다', () => {
    const card = read('components/session/DirectChoiceCard.tsx');
    expect(card).not.toMatch(/^import .*Composer/m);
    expect(card).not.toContain('setText');
    expect(card).not.toContain('restoredDraft');
  });

  it('카드의 직접 입력은 IME 조합 중 Enter를 전송하지 않는 기존 가드를 재사용한다', () => {
    const card = read('components/session/DirectChoiceCard.tsx');
    expect(card).toContain('createImeGuard');
    expect(card).toContain('shouldSubmit');
  });
});

describe('DEC-233: 기타(직접 입력) 전송 시 질문 번호(Q-n:) 자동 접두', () => {
  const qChoice: UserChoice = {
    title: 'Q-103 실행 로드맵 선택',
    summary: null,
    options: [
      { id: '1', label: '1안', value: 'Q-103 1안' },
      { id: '2', label: '2안', value: 'Q-103 2안' },
    ],
  };

  it('제목이나 선택지 값에서 Q-번호를 추출하고 기타 입력 앞에 Q-n: 를 붙인다', () => {
    expect(extractQuestionTag(qChoice)).toBe('Q-103');
    expect(formatDirectChoiceReply(qChoice, '둘 다 합쳐서 진행하자')).toBe('Q-103: 둘 다 합쳐서 진행하자');
    const optOnly: UserChoice = { title: '방식 선택', summary: null, options: [{ id: '1', label: '1안', value: 'Q132 1안' }] };
    expect(extractQuestionTag(optOnly)).toBe('Q-132');
    expect(formatDirectChoiceReply(optOnly, '이걸로 확정')).toBe('Q-132: 이걸로 확정');
  });

  it('사용자가 이미 같은 질문 번호를 적었거나 질문 번호 없는 카드면 원문을 유지한다', () => {
    expect(formatDirectChoiceReply(qChoice, 'Q103: 내가 직접 적음')).toBe('Q103: 내가 직접 적음');
    expect(formatDirectChoiceReply(qChoice, 'Q-103 이걸로 갈게')).toBe('Q-103 이걸로 갈게');
    expect(formatDirectChoiceReply(CHOICE, '그냥 의견')).toBe('그냥 의견');
  });

  it('createChoiceSubmission(onSend, () => choice)가 접두가 붙은 문구를 전송하고 보류 통과에 등록한다', () => {
    const sent: string[] = [];
    const sub = createChoiceSubmission((v) => { sent.push(v); return true; }, () => qChoice);
    expect(sub.sendDirect('색감 조금만 밝게')).toBe(true);
    expect(sent).toEqual(['Q-103: 색감 조금만 밝게']);
    expect(consumeHoldBypass('Q-103: 색감 조금만 밝게')).toBe(true);
  });
});
