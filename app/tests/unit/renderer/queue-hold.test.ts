/**
 * TASK-092 (TASK-076 후속): 선택 카드에 답하기 전에는 예약 메시지가 자동으로 나가지 않는다.
 * REQ-1 답변 판정: 카드 뒤 어시스턴트 턴이 끼어도 그 뒤 첫 `origin === 'user'` 메시지를 답으로 인정(컨펌함 집계 포함).
 * REQ-2 보류 범위: 미답변 카드가 하나라도 있으면 보류(가장 최근 턴 제한 철회). REQ-3 보류 안내 문구.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { approvalCenterCounts } from '../../../src/renderer/components/views/ApprovalCenterView';
import { hasOpenSensitiveGate, queueAutoSendHold, queueHoldReason } from '../../../src/renderer/data/useStudio';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';
import {
  canAutoSendQueued, nextAutoSendIndex, pendingUserChoices, queueHoldNotice, registerHoldBypass, resetChoiceDrafts,
} from '../../../src/renderer/logic/user-choice';

const card = (title: string) => `<!-- USER-CHOICE: {"title":"${title}","options":[{"id":"a","label":"1안","value":"1안"},{"id":"b","label":"2안","value":"2안"}]} -->`;
const MARKER = card('자동 커밋 기준');
const AT = '2026-12-15T07:30:00.000Z';
const view = (items: readonly ChatViewItem[]): ChatView => ({ ...emptyChatView('IDLE_PROMPT'), items });
const assistant = (turnId: string, markdown: string): ChatViewItem => ({ kind: 'assistant', id: `a-${turnId}`, at: AT, turnId, markdown, streaming: false });
const user = (turnId: string, origin: string, text = '1안'): ChatViewItem => ({ kind: 'user', id: `u-${turnId}-${origin}`, at: AT, turnId, text, origin } as ChatViewItem);
const q = (...texts: string[]) => texts.map((text, i) => ({ id: `m${i}`, text }));

beforeEach(() => resetChoiceDrafts());

describe('REQ-1 답변 판정', () => {
  it('① 카드 → 카드 없는 어시스턴트 턴 → 사용자 답이면 답변됨', () => {
    expect(pendingUserChoices(view([assistant('t1', MARKER), assistant('t2', '자동 보안 알림'), user('t3', 'user')]))).toEqual([]);
  });

  it('② 카드 → 어시스턴트 턴(사용자 답 없음)이면 미답변', () => {
    const pending = pendingUserChoices(view([assistant('t1', MARKER), assistant('t2', '자동 보안 알림')]));
    expect(pending.map((p) => p.turnId)).toEqual(['t1']);
  });

  it('③ 카드 뒤에 chain·handover·kickoff·system 턴만 있으면 미답변', () => {
    for (const origin of ['chain', 'handover', 'kickoff', 'system']) {
      expect(pendingUserChoices(view([assistant('t1', MARKER), assistant('t2', '알림'), user('t3', origin)])), origin).toHaveLength(1);
    }
  });

  it('④ 같은 turnId의 중복 청크는 한 번만 센다', () => {
    const dup = { ...assistant('t1', MARKER), id: 'a-t1-b' };
    expect(pendingUserChoices(view([assistant('t1', MARKER), dup, assistant('t2', '알림')]))).toHaveLength(1);
  });

  it('카드 앞의 사용자 메시지는 답이 아니다', () => {
    expect(pendingUserChoices(view([user('t0', 'user', '먼저 한 말'), assistant('t1', MARKER)]))).toHaveLength(1);
  });

  it('긴 기록(수천 항목)에서도 결과가 같고 빠르다', () => {
    const filler = Array.from({ length: 3000 }, (_, i) => assistant(`f${i}`, `일반 답변 ${i}`));
    const started = Date.now();
    expect(pendingUserChoices(view([assistant('t1', MARKER), ...filler])).map((p) => p.turnId)).toEqual(['t1']);
    expect(pendingUserChoices(view([assistant('t1', MARKER), ...filler, user('u', 'user')]))).toEqual([]);
    expect(pendingUserChoices(view([user('u0', 'user'), assistant('t1', MARKER), ...filler])).map((p) => p.turnId)).toEqual(['t1']);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('실제 기록 모양: 카드 → 알림 턴 여러 개 → 사용자 답 → 이후 턴, 모두 답변됨', () => {
    const items = [assistant('t1', MARKER), assistant('t2', '알림 1'), assistant('t3', '알림 2'), user('t4', 'user'), assistant('t5', '이어서'), assistant('t6', '알림 3')];
    expect(pendingUserChoices(view(items))).toEqual([]);
  });
});

describe('REQ-1 ⑤ 통합 컨펌함 집계(approvalCenterCounts)', () => {
  const counts = (v: ChatView) => approvalCenterCounts({
    sessions: [{ key: 's1' }] as never, chats: { s1: v } as never, gates: [], switches: [], issued: [], roleProposals: [], roleFailovers: {}, retirements: [],
  });

  it('카드 → 알림 어시스턴트 턴 → 사용자 답이면 선택 카드 0건', () => {
    expect(counts(view([assistant('t1', MARKER), assistant('t2', '자동 보안 알림'), user('t3', 'user')])).choices).toBe(0);
  });

  it('카드 뒤에 사용자 발화가 전혀 없으면 1건', () => {
    expect(counts(view([assistant('t1', MARKER), assistant('t2', '자동 보안 알림')])).choices).toBe(1);
  });

  it('목록 계산(직보·선택)은 같은 판정 함수를 그대로 쓴다', () => {
    const viewSrc = readFileSync(resolve(__dirname, '../../../src/renderer/components/views/ApprovalCenterView.tsx'), 'utf8');
    const sharedSrc = readFileSync(resolve(__dirname, '../../../src/renderer/logic/office-confirm-board.ts'), 'utf8');
    expect(viewSrc).toContain('collectPendingConfirmations(props)');
    expect(sharedSrc).toMatch(/const choices = props\.sessions\.flatMap\(\(session\) => pendingUserChoices\((?:props\.chats|answerChats)\[session\.key\]\)/);
  });
});

describe('REQ-2 보류 범위', () => {
  it('① 카드 → 카드 없는 어시스턴트 턴 상태에서도 보류한다', () => {
    expect(canAutoSendQueued(view([assistant('t1', MARKER), assistant('t2', '자동 보안 알림')]))).toBe(false);
  });

  it('④ 사용자 턴 없는 어시스턴트 턴이 여러 번 끼어도 보류가 유지된다', () => {
    expect(canAutoSendQueued(view([assistant('t1', MARKER), assistant('t2', '알림 1'), assistant('t3', '알림 2'), assistant('t4', '알림 3')]))).toBe(false);
  });

  it('오래된 미답변 카드가 있어도(뒤에 새 카드가 없어도) 보류한다', () => {
    expect(canAutoSendQueued(view([assistant('t1', MARKER), assistant('t2', '다음 답변')]))).toBe(false);
  });

  it('② 보류 중에도 보류 통과 문구는 앞에서 찾아 나간다', () => {
    const v = view([assistant('t1', MARKER), assistant('t2', '알림')]);
    registerHoldBypass('2안으로 가자');
    expect(nextAutoSendIndex(v, q('예약 1', '예약 2', '2안으로 가자'))).toBe(2);
    expect(nextAutoSendIndex(v, q('예약 1', '예약 2'))).toBe(-1);
  });

  it('③ 카드에 답하면(버튼·직접 입력·일반 메시지) 다시 열려 대기열이 원래 순서(맨 앞)로 재개된다', () => {
    const answered = view([assistant('t1', MARKER), assistant('t2', '알림'), user('t3', 'user', '2안')]);
    expect(canAutoSendQueued(answered)).toBe(true);
    expect(nextAutoSendIndex(answered, q('예약 1', '예약 2'))).toBe(0);
    const typed = view([assistant('t1', MARKER), assistant('t2', '알림'), user('t3', 'user', '그냥 다른 얘기')]);
    expect(canAutoSendQueued(typed)).toBe(true);
  });

  it('카드가 둘일 때 하나라도 미답변이면 보류, 답이 나오면 둘 다 풀린다(첫 사용자 메시지가 답)', () => {
    const two = [assistant('t1', MARKER), assistant('t2', card('두 번째 안건'))];
    expect(canAutoSendQueued(view(two))).toBe(false);
    expect(canAutoSendQueued(view([...two, user('t3', 'user')]))).toBe(true);
  });

  it('카드가 없으면 보류하지 않는다', () => {
    expect(canAutoSendQueued(undefined)).toBe(true);
    expect(canAutoSendQueued(view([assistant('t1', '일반 답변'), assistant('t2', '또 일반')]))).toBe(true);
  });
});

describe('REQ-3 보류 안내', () => {
  const holding = view([assistant('t1', MARKER), assistant('t2', '알림')]);

  it('보류 중이고 예약이 있으면 건수가 든 안내 문구', () => {
    expect(queueHoldNotice(holding, q('예약 1', '예약 2'))).toBe('선택 카드에 답하면 예약 2건이 이어서 나갑니다 (지금 보내려면 칩을 눌러 강제 송신)');
  });

  it('보류가 풀리면(답함) 안내가 없다', () => {
    expect(queueHoldNotice(view([assistant('t1', MARKER), user('t2', 'user')]), q('예약 1'))).toBeNull();
  });

  it('예약이 0건이면 안내가 없다', () => {
    expect(queueHoldNotice(holding, [])).toBeNull();
  });

  it('보류를 통과하는 문구만 남았으면 안내가 없다(곧 나가는 중)', () => {
    registerHoldBypass('2안');
    expect(queueHoldNotice(holding, q('2안'))).toBeNull();
    expect(queueHoldNotice(holding, q('2안', '예약 1'))).toContain('예약 1건');
  });

  const composer = (extra: Record<string, unknown>) => renderToStaticMarkup(createElement(Composer, {
    target: '코어 구현팀', disabled: false, mode: 'busy', queued: [{ id: 'm1', text: '예약 1', attachments: [] }] as never, onSend: () => true, ...extra,
  }));

  it('서버 렌더: 안내가 있으면 role="status"로 보이고, 없으면 나오지 않는다', () => {
    const on = composer({ queueHoldNotice: '선택 카드에 답하면 예약 1건이 이어서 나갑니다 (지금 보내려면 칩을 눌러 강제 송신)' });
    expect(on).toMatch(/<[^>]*role="status"[^>]*class="[^"]*queue-hold-notice|<[^>]*class="[^"]*queue-hold-notice[^"]*"[^>]*role="status"/);
    expect(on).toContain('선택 카드에 답하면 예약 1건이 이어서 나갑니다');
    expect(on).toContain('예약된 메시지');
    expect(composer({})).not.toContain('queue-hold-notice');
  });

  it('예약 칩 동작·강제 송신 연결은 그대로고, 안내 값은 SessionStage가 계산해 넘긴다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/Composer.tsx'), 'utf8');
    expect(src).toContain('onClick={() => onSendQueuedNow?.(m.id)}');
    const stage = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/SessionStage.tsx'), 'utf8');
    expect(stage).toContain('queueHoldNotice={queueHoldNotice(view, queued) ?? (queued.length === 0 ? null : queueHoldReason({');
  });
});

// TASK-255(DEC-418): 예약 자동 전송 정책성 보류 4종 — E-STOP · 해체 잠금 · 권한대행 취임 확인 대기 · 열린 민감 게이트.
describe('TASK-255 REQ-1 정책성 보류 4종', () => {
  const idle = { state: 'IDLE_PROMPT' as const, openApprovals: 0 };
  const gate = (over: Record<string, unknown> = {}) => ({ gateId: 'g1', ruleId: 'G-01', taskId: null, sessionId: null, evidence: [], proposedInput: null, dryRun: false, ...over }) as never;

  it('조건이 없으면 사유도 보류도 없다(유휴)', () => {
    expect(queueAutoSendHold({})).toBeNull();
    expect(queueHoldReason(idle)).toBeNull();
  });

  it.each([
    ['E-STOP', { estop: true }, '긴급 정지'],
    ['해체 잠금', { retiring: true }, '해체'],
    ['권한대행 확인 대기', { takeoverPending: true }, '권한대행'],
    ['민감 게이트', { sensitiveGateOpen: true }, '민감 게이트'],
  ])('%s → 비어 있지 않은 한국어 사유, 해제되면 null', (_name, holds, word) => {
    const reason = queueHoldReason({ ...idle, ...holds });
    expect(reason).toContain(word);
    expect(reason).toMatch(/[가-힣]/);
    expect(queueAutoSendHold(holds)).toBe(reason);
    expect(queueHoldReason(idle)).toBeNull();
  });

  it('유휴가 아닌 상태보다 정책성 보류가 먼저 보인다', () => {
    expect(queueHoldReason({ state: 'BUSY', openApprovals: 1, estop: true })).toContain('긴급 정지');
    expect(queueHoldReason({ state: 'BUSY', openApprovals: 0 })).toContain('작업 중');
  });

  it('열린 민감 게이트: 이 세션·프로젝트 범위(sessionId 없음)만 막고, 다른 세션·dry-run은 막지 않는다', () => {
    expect(hasOpenSensitiveGate([], 's1')).toBe(false);
    expect(hasOpenSensitiveGate([gate({ sessionId: 's1' })], 's1')).toBe(true);
    expect(hasOpenSensitiveGate([gate({ sessionId: null })], 's1')).toBe(true);
    expect(hasOpenSensitiveGate([gate({ sessionId: 's2' })], 's1')).toBe(false);
    expect(hasOpenSensitiveGate([gate({ sessionId: 's1', dryRun: true })], 's1')).toBe(false);
    expect(hasOpenSensitiveGate([gate({ sessionId: 's2' })], null)).toBe(false);
  });

  it('자동 전송 효과가 4종을 실제로 enforce하고(칩 유지), 해체 잠금 해제 때 다시 돈다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/data/useStudio.ts'), 'utf8');
    expect(src).toMatch(/queueAutoSendHold\(\{\s*estop,\s*retiring: retirementLocks\.current\.has\(scoped\),\s*takeoverPending: roleFailovers\[s\.key\]\?\.status === 'takeover-pending',\s*sensitiveGateOpen: hasOpenSensitiveGate\(gates, sessionId\),\s*\}\) !== null\) continue;/);
    expect(src).toContain('settleQueuedSent, estop, gates, roleFailovers, retirementLockTick]);');
    expect(src).toContain('setRetirementLockTick((n) => n + 1);');
    // 보류는 강제 전송 분기 뒤·백오프 판정 앞: sendQueuedNow·forcedQueueRef 회귀 없음.
    expect(src.indexOf('queueAutoSendHold({\n        estop,')).toBeGreaterThan(src.indexOf('const forced = forcedQueueRef.current.get(scoped);'));
  });

  it('SessionStage가 확장된 입력을 queueHoldReason에 넘기고 Studio가 estop·민감 게이트를 전달한다', () => {
    const stage = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/SessionStage.tsx'), 'utf8');
    expect(stage).toContain("takeoverPending: props.roleFailover?.status === 'takeover-pending'");
    expect(stage).toContain('retiring: retirementLocked');
    expect(stage).toContain('estop: props.estopActive === true');
    expect(stage).toContain('sensitiveGateOpen: props.sensitiveGateOpen === true');
    const studio = readFileSync(resolve(__dirname, '../../../src/renderer/components/shell/Studio.tsx'), 'utf8');
    expect(studio).toContain('estopActive={data.estop}');
    expect(studio).toContain('sensitiveGateOpen={hasOpenSensitiveGate(data.gates, s.sessionId)}');
  });
});
