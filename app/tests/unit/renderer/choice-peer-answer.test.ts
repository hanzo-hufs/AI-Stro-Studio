/**
 * TASK-227(DEC-337): 답한 선택 카드가 다른 Head 뷰(권한대행 슬롯 ↔ 원래 Head 슬롯)에 남는 결함.
 * REQ-1 재현: 사용자 답이 한쪽 뷰에만 도착하면 다른 쪽 뷰는 같은 카드를 미답변으로 본다.
 * REQ-3 방어: 같은 질문 번호(Q-n)에 대한 사용자 답이 어느 Head 뷰에든 카드 뒤에 있으면 답변됨.
 * REQ-4 회귀: 새 카드·앱이 시작한 턴·번호 없는 카드의 기존 판정은 그대로.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { approvalCenterCounts } from '../../../src/renderer/components/views/ApprovalCenterView';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';
import { buildConfirmBoardItems } from '../../../src/renderer/logic/office-confirm-board';
import {
  canAutoSendQueued, nextAutoSendIndex, pendingUserChoices, queueHoldNotice, resetChoiceDrafts, withPeerReplies,
} from '../../../src/renderer/logic/user-choice';

const card = (title: string) => `<!-- USER-CHOICE: {"title":"${title}","options":[{"id":"a","label":"1안","value":"1안"},{"id":"b","label":"2안","value":"2안"}]} -->`;
const T = (minute: number) => `2026-12-18T08:${String(minute).padStart(2, '0')}:00.000Z`;
const view = (items: readonly ChatViewItem[], extra: Partial<ChatView> = {}): ChatView => ({ ...emptyChatView('IDLE_PROMPT'), items, ...extra });
const assistant = (turnId: string, markdown: string, minute: number): ChatViewItem => ({ kind: 'assistant', id: `a-${turnId}`, at: T(minute), turnId, markdown, streaming: false });
const user = (turnId: string, origin: string, text: string, minute: number): ChatViewItem => ({ kind: 'user', id: `u-${turnId}-${origin}`, at: T(minute), turnId, text, origin } as ChatViewItem);

const Q231 = card('Q-231 다음 단계');
const head = { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'm', effort: '' } as const;
const acting = { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'm', effort: '' } as const;
const body = { rank: 'Body', dept: 'QA', cli: 'codex', model: 'm', effort: '' } as const;
const sessions: StudioSession[] = [
  { key: 'role-0', title: '지휘실', sessionId: 's0', role: head },
  { key: 'role-1', title: 'QA', sessionId: 's1', role: body },
  { key: 'acting:claude', title: '[대행] 지휘실', sessionId: 's2', role: acting },
];

beforeEach(() => resetChoiceDrafts());

describe('REQ-1 재현: 답이 한쪽 Head 뷰에만 도착', () => {
  // 원래 Head 슬롯(role-0)은 답을 받았고, 대행 슬롯은 같은 카드를 갖고 있으나 답은 없다.
  const original = view([assistant('t1', Q231, 39), user('u1', 'user', 'Q-231 1안', 40)]);
  const actingView = view([assistant('c1', Q231, 39)]);

  it('보정 전 뷰끼리는 서로의 답을 모른다(실패 재현의 기준선)', () => {
    expect(pendingUserChoices(original)).toEqual([]);
    expect(pendingUserChoices(actingView)).toHaveLength(1);
  });

  it('withPeerReplies가 대행 슬롯 카드를 답변됨으로 만든다', () => {
    const chats = withPeerReplies({ 'role-0': original, 'acting:claude': actingView, 'role-1': view([]) }, ['role-0', 'acting:claude']);
    expect(pendingUserChoices(chats['acting:claude'])).toEqual([]);
    expect(canAutoSendQueued(chats['acting:claude'])).toBe(true);
    expect(nextAutoSendIndex(chats['acting:claude'], [{ text: '예약' }])).toBe(0);
    expect(queueHoldNotice(chats['acting:claude'], [{ text: '예약' }])).toBeNull();
  });

  it('반대 방향(대행 슬롯이 답을 받음)도 원래 Head 슬롯 카드를 닫는다', () => {
    const answeredActing = view([assistant('c1', Q231, 39), user('u2', 'user', 'Q-231: 1안', 41)]);
    const unansweredOriginal = view([assistant('t1', Q231, 39)]);
    const chats = withPeerReplies({ 'role-0': unansweredOriginal, 'acting:claude': answeredActing }, ['role-0', 'acting:claude']);
    expect(pendingUserChoices(chats['role-0'])).toEqual([]);
  });

  it('컨펌함 집계(승인 센터·오피스 컨펌보드)에서도 한 건도 남지 않는다', () => {
    const input = {
      sessions, chats: { 'role-0': original, 'role-1': view([]), 'acting:claude': actingView },
      gates: [], switches: [], issued: [], roleProposals: [], roleFailovers: {}, retirements: [],
    };
    expect(approvalCenterCounts(input).choices).toBe(0);
    expect(buildConfirmBoardItems(input, Date.parse(T(50))).filter((item) => item.kind === 'choice')).toEqual([]);
  });
});

describe('REQ-3 방어 장치', () => {
  it('peerReplies의 같은 질문 번호 답이 카드보다 뒤면 답변됨, 앞이면 미답변', () => {
    const cardView = (peer: { tag: string; at: string }) => view([assistant('t1', Q231, 39)], { peerReplies: [peer] });
    expect(pendingUserChoices(cardView({ tag: 'Q-231', at: T(40) }))).toEqual([]);
    expect(pendingUserChoices(cardView({ tag: 'Q-231', at: T(39) }))).toEqual([]);
    expect(pendingUserChoices(cardView({ tag: 'Q-231', at: T(38) }))).toHaveLength(1);
    expect(pendingUserChoices(cardView({ tag: 'Q-232', at: T(45) }))).toHaveLength(1);
    expect(pendingUserChoices(cardView({ tag: 'Q-231', at: 'not-a-date' }))).toHaveLength(1);
  });

  it('질문 번호가 없는 카드는 다른 뷰의 답으로 닫히지 않는다(기존 판정 유지)', () => {
    const plain = view([assistant('t1', card('번호 없는 질문'), 39)], { peerReplies: [{ tag: 'Q-231', at: T(45) }] });
    expect(pendingUserChoices(plain)).toHaveLength(1);
  });

  it('같은 질문 번호 카드가 여러 개면 가장 최근 것만 미답변 후보다', () => {
    const twice = view([assistant('t1', Q231, 30), assistant('t2', '메모', 31), assistant('t3', Q231, 39)]);
    expect(pendingUserChoices(twice).map((p) => p.turnId)).toEqual(['t3']);
    const answeredLater = view([assistant('t1', Q231, 30), assistant('t3', Q231, 39), user('u1', 'user', 'Q-231 1안', 40)]);
    expect(pendingUserChoices(answeredLater)).toEqual([]);
  });

  it('다른 뷰의 답 해석: 사용자(origin user)가 보낸 같은 번호 메시지만 센다', () => {
    const originalNonUser = view([assistant('t1', Q231, 39), user('x1', 'chain', 'Q-231 확인 요청', 41), user('x2', 'handover', 'Q-231 인계', 42)]);
    const actingView = view([assistant('c1', Q231, 39)]);
    const chats = withPeerReplies({ 'role-0': originalNonUser, 'acting:claude': actingView }, ['role-0', 'acting:claude']);
    expect(pendingUserChoices(chats['acting:claude'])).toHaveLength(1);
    expect(pendingUserChoices(chats['role-0'])).toHaveLength(1);
  });

  it('Body 뷰의 답은 Head 카드를 닫지 않고, Body 뷰는 바뀌지 않는다', () => {
    const bodyView = view([user('b1', 'user', 'Q-231 1안', 45)]);
    const headView = view([assistant('t1', Q231, 39)]);
    const chats = withPeerReplies({ 'role-0': headView, 'role-1': bodyView }, ['role-0']);
    expect(pendingUserChoices(chats['role-0'])).toHaveLength(1);
    expect(chats['role-1']).toBe(bodyView);
  });

  it('보정할 답이 없으면 같은 뷰 객체를 그대로 돌려준다(불필요한 재렌더 방지)', () => {
    const a = view([assistant('t1', Q231, 39)]);
    const b = view([assistant('c1', Q231, 39)]);
    const chats = withPeerReplies({ 'role-0': a, 'acting:claude': b }, ['role-0', 'acting:claude']);
    expect(chats['role-0']).toBe(a);
    expect(chats['acting:claude']).toBe(b);
  });
});

describe('REQ-4 회귀 방지', () => {
  it('답하지 않은 새 카드는 계속 남는다(이전 질문의 답은 새 질문을 닫지 않는다)', () => {
    const oldAnswer = view([assistant('t1', Q231, 30), user('u1', 'user', 'Q-231 1안', 31)]);
    const newCard = view([assistant('c1', card('Q-232 다음 질문'), 35)]);
    const chats = withPeerReplies({ 'role-0': oldAnswer, 'acting:claude': newCard }, ['role-0', 'acting:claude']);
    expect(pendingUserChoices(chats['acting:claude']).map((p) => p.turnId)).toEqual(['c1']);
    // 같은 번호를 다시 올린 새 카드(답보다 뒤)도 미답변으로 남는다.
    const reasked = view([assistant('c2', Q231, 36)]);
    const again = withPeerReplies({ 'role-0': oldAnswer, 'acting:claude': reasked }, ['role-0', 'acting:claude']);
    expect(pendingUserChoices(again['acting:claude'])).toHaveLength(1);
  });

  it('앱이 시작시킨 턴(chain·handover·kickoff·system)은 같은 뷰에서도 답이 아니다(TASK-092 유지)', () => {
    for (const origin of ['chain', 'handover', 'kickoff', 'system']) {
      expect(pendingUserChoices(view([assistant('t1', Q231, 39), user('u1', origin, 'Q-231 1안', 40)])), origin).toHaveLength(1);
    }
  });

  it('번호 없는 카드의 기존 판정(카드 뒤 첫 사용자 메시지)은 그대로다', () => {
    expect(pendingUserChoices(view([assistant('t1', card('번호 없음'), 39), user('u1', 'user', '1안', 40)]))).toEqual([]);
    expect(pendingUserChoices(view([assistant('t1', card('번호 없음'), 39)]))).toHaveLength(1);
  });
});
