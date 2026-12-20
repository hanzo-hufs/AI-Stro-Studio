/**
 * TASK-252(DEC-419 · DEC-420 · DEC-429): 예약 칩 강제 전송 시 칩 잔류·안내 잔류·중복 전송 회귀.
 * 순수 헬퍼 + dispatchQueuedNow + useStudio.ts 배선 고정(훅 렌더 없이 불변식 검증).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { NormalizedChatEvent } from '../../../contracts/protocol-engine';
import {
  FORCED_QUEUE_INTERRUPT_NOTICE,
  SENT_QUEUED_ID_LIMIT,
  deliveredQueuedText,
  dispatchQueuedNow,
  noticeAfterForcedQueueSettled,
  prependQueuedIfAbsent,
  queuedForcePrecheck,
  rememberSentQueuedId,
  type InFlightQueuedMessage,
  type QueuedMessage,
} from '../../../src/renderer/data/useStudio';

const source = readFileSync(resolve(__dirname, '../../../src/renderer/data/useStudio.ts'), 'utf8');
const sendQueuedNowSrc = source.slice(source.indexOf('const sendQueuedNow = useCallback'), source.indexOf('const stageImage = useCallback'));
const autoSendSrc = source.slice(source.indexOf('예약된 메시지 자동 전송'), source.indexOf('const interrupt = useCallback'));
const applyEventsSrc = source.slice(source.indexOf('const applyEvents = useCallback'), source.indexOf('const bindSession = useCallback'));
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const queued = (id: string, text: string): QueuedMessage => ({
  id, text, attachments: [], createdAt: '2026-12-19T00:00:00.000Z',
});

const inflightOf = (message: QueuedMessage, phase: InFlightQueuedMessage['phase'] = 'sending'): InFlightQueuedMessage => ({
  id: message.id, sessionId: 's1', message, phase,
});

const userEvent = (text: string, origin: 'user' | 'chain' = 'user'): NormalizedChatEvent => ({
  type: 'user.message', sessionId: 's1', seq: 1, at: '2026-12-19T00:00:00.000Z',
  turnId: 't1', text, origin, attachments: [],
});

function dispatchSetup() {
  return {
    sessionId: 's1', state: 'BUSY' as 'BUSY' | 'IDLE_PROMPT', awaitingApproval: false,
    send: vi.fn(async () => ({ accepted: true as const, turnId: 't1' })),
    interrupt: vi.fn(async () => ({ interrupted: true })),
    onSent: vi.fn(),
    onDeferred: vi.fn(),
    notify: vi.fn(),
  };
}

describe('TASK-252 REQ-3.1 BUSY 강제 전송 → 안내·칩 정리', () => {
  it('interrupt 수락 시 강제 전송 대기를 표시하고 전송 호출은 아직 하지 않는다', async () => {
    const t = dispatchSetup();
    await dispatchQueuedNow(t);
    expect(t.interrupt).toHaveBeenCalledExactlyOnceWith('s1');
    expect(t.onDeferred).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith(FORCED_QUEUE_INTERRUPT_NOTICE);
    expect(t.send).not.toHaveBeenCalled();
    expect(t.onSent).not.toHaveBeenCalled();
  });

  it('전송 완료 시 강제 전송 안내만 지우고 다른 안내는 유지한다', () => {
    expect(noticeAfterForcedQueueSettled(FORCED_QUEUE_INTERRUPT_NOTICE)).toBeNull();
    expect(noticeAfterForcedQueueSettled('연결 오류')).toBe('연결 오류');
    expect(noticeAfterForcedQueueSettled(null)).toBeNull();
  });

  it('IDLE_PROMPT 전송 직전 칩을 낙관 제거하고 수락 시에만 settleQueuedSent 한다', () => {
    expect(autoSendSrc).toContain("inFlightQueuedRef.current.set(scoped, { id: selected.id, sessionId, message: selected, phase: 'sending' })");
    expect(autoSendSrc).toContain('dropQueuedChip(scoped, selected.id)');
    expect(autoSendSrc).toContain('onSent: () => settleQueuedSent(scoped, selected)');
    expect(sendQueuedNowSrc).toContain('dropQueuedChip(scoped, messageId)');
    expect(sendQueuedNowSrc).toContain('settleQueuedSent(scoped, message)');
  });
});

describe('TASK-252 REQ-3.2 동일 messageId 중복 전송 0건', () => {
  it('강제 전송과 자동 전송이 같은 id를 두 번 보내지 못하게 가드를 둔다', () => {
    expect(sendQueuedNowSrc).toContain('sentQueuedIdsRef.current.has(messageId)');
    expect(sendQueuedNowSrc).toContain('inFlightQueuedRef.current.get(scoped)?.id === messageId');
    expect(sendQueuedNowSrc).toContain('drainingQueueRef.current.has(scoped)');
    expect(autoSendSrc).toContain('sentQueuedIdsRef.current.has(forced.id)');
    expect(autoSendSrc).toContain('drainingQueueRef.current.has(scoped) || inFlightQueuedRef.current.has(scoped)');
    expect(autoSendSrc).toContain('sentQueuedIdsRef.current.has(head.id)');
  });

  it('이미 기억된 id는 다시 보내도 집합 크기가 늘지 않는다', () => {
    const sent = new Set<string>();
    rememberSentQueuedId(sent, 'm1');
    rememberSentQueuedId(sent, 'm1');
    expect([...sent]).toEqual(['m1']);
  });
});

describe('TASK-252 REQ-3.3 user.message 도착 시 칩·안내 제거', () => {
  it('전송 중 예약과 같은 본문의 user.origin 메시지가 도착하면 전달로 본다', () => {
    const message = queued('m1', '예약 본문');
    expect(deliveredQueuedText(inflightOf(message), [userEvent('예약 본문')])).toBe(true);
    expect(deliveredQueuedText(inflightOf(message), [userEvent('  예약 본문  ')])).toBe(true);
    expect(deliveredQueuedText(inflightOf(message), [userEvent('예약 본문', 'chain')])).toBe(false);
    expect(deliveredQueuedText(inflightOf(message), [userEvent('다른 본문')])).toBe(false);
    expect(deliveredQueuedText(undefined, [userEvent('예약 본문')])).toBe(false);
  });

  it('applyEvents는 전달 확인 뒤 칩을 지우고 강제 전송 안내만 정리한다', () => {
    expect(applyEventsSrc).toContain("e.type === 'user.message' && e.origin === 'user'");
    expect(applyEventsSrc).toContain('deliveredQueuedText(inflight, events)');
    expect(applyEventsSrc).toContain('rememberSentQueuedId(sentQueuedIdsRef.current, id)');
    expect(applyEventsSrc).toContain('noticeAfterForcedQueueSettled(current)');
  });
});

describe('TASK-252 REQ-3.4 실패 시에만 칩 1회 복구', () => {
  it('같은 id는 목록에 두 번 넣지 않고 맨 앞으로만 되돌린다', () => {
    const a = queued('a', 'A');
    const b = queued('b', 'B');
    expect(prependQueuedIfAbsent([], a)).toEqual([a]);
    expect(prependQueuedIfAbsent([b], a)).toEqual([a, b]);
    expect(prependQueuedIfAbsent([a, b], a)).toEqual([a, b]);
  });

  it('chat:send 거절·예외에서만 restoreQueuedChip 하고, 이미 도착한 id는 되살리지 않는다', async () => {
    const t = dispatchSetup();
    t.state = 'IDLE_PROMPT';
    const send = vi.fn(async () => ({ accepted: false as const, reason: 'awaiting-approval' as const }));
    await dispatchQueuedNow({ ...t, send });
    expect(t.onSent).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('승인'));
    expect(sendQueuedNowSrc).toContain('if (!result.accepted) restoreQueuedChip(scoped, message)');
    expect(sendQueuedNowSrc).toContain('restoreQueuedChip(scoped, message)');
    expect(source).toContain('if (sentQueuedIdsRef.current.has(message.id)) return');
    expect(source).toContain('prependQueuedIfAbsent');
  });
});

describe('TASK-252 REQ-3.5 queuedForcePrecheck 상태 분류', () => {
  it.each([
    ['EXITED', false, 'notify-only'],
    ['AWAITING_USER_TUI', false, 'notify-only'],
    ['STARTING', false, 'notify-only'],
    ['SWITCHING_MODEL', false, 'notify-only'],
    ['PAUSED', false, 'notify-only'],
    ['BUSY', false, 'interrupt'],
    ['IDLE_PROMPT', false, 'send-now'],
  ] as const)('%s awaiting=%s → %s', (state, awaitingApproval, expected) => {
    expect(queuedForcePrecheck({ sessionId: 's1', state, awaitingApproval })).toBe(expected);
  });

  it('세션 없음·승인 대기는 전송하지 않는다', () => {
    expect(queuedForcePrecheck({ sessionId: undefined, state: 'IDLE_PROMPT', awaitingApproval: false })).toBe('notify-only');
    expect(queuedForcePrecheck({ sessionId: null, state: 'BUSY', awaitingApproval: false })).toBe('notify-only');
    expect(queuedForcePrecheck({ sessionId: 's1', state: 'BUSY', awaitingApproval: true })).toBe('notify-only');
    expect(queuedForcePrecheck({ sessionId: 's1', state: 'IDLE_PROMPT', awaitingApproval: true })).toBe('notify-only');
  });
});

describe('TASK-252 REQ-3.6 rememberSentQueuedId 상한', () => {
  it('SENT_QUEUED_ID_LIMIT 기본값은 200이다', () => {
    expect(SENT_QUEUED_ID_LIMIT).toBe(200);
  });

  it('상한을 넘으면 오래된 id부터 제거한다', () => {
    const sent = new Set<string>();
    rememberSentQueuedId(sent, 'old', 2);
    rememberSentQueuedId(sent, 'mid', 2);
    rememberSentQueuedId(sent, 'new', 2);
    expect(sent.size).toBe(2);
    expect(sent.has('old')).toBe(false);
    expect(sent.has('mid')).toBe(true);
    expect(sent.has('new')).toBe(true);
  });
});

describe('TASK-252 취소·전환 정리 배선', () => {
  it('cancelQueued와 프로젝트 전환에서 강제 전송 안내·추적을 지운다', () => {
    expect(source).toContain('const cancelQueued = useCallback');
    expect(source).toMatch(/const cancelQueued = useCallback[\s\S]*noticeAfterForcedQueueSettled/);
    expect(source).toContain('forcedQueueRef.current.clear()');
    expect(source).toContain('inFlightQueuedRef.current.clear()');
    expect(source).toContain('drainingQueueRef.current.clear()');
    expect(source).toContain('sentQueuedIdsRef.current.clear()');
  });

  it('수정 파일에 JSX style= 과 CSS HEX가 없다', () => {
    expect(source).not.toMatch(/\bstyle\s*=/);
    expect(source).not.toMatch(HEX);
  });
});
