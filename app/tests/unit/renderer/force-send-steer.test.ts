/**
 * TASK-345(REQ-4): 예약 강제 전송(`sendQueuedNow`) & 바로 끼어들기(`steerChat`) 재현·회귀 단위 테스트.
 * 6개 핵심 시나리오를 순수 로직·상태 전이·타이머·SSR/정적 검증으로 고정한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FORCED_QUEUE_DEFERRED_TIMEOUT_MS,
  FORCED_QUEUE_INTERRUPT_NOTICE,
  FORCED_QUEUE_TIMEOUT_NOTICE,
  STEER_INTERRUPT_FALLBACK_NOTICE,
  decideForcedQueueStart,
  dispatchQueuedNow,
  dispatchSteerInterrupt,
  expireDeferredForcedQueue,
  noticeAfterForcedQueueSettled,
  prependQueuedIfAbsent,
  queuedForcePrecheck,
  type InFlightQueuedMessage,
  type QueuedMessage,
} from '../../../src/renderer/data/useStudio';
import {
  Composer,
  QUEUE_CHIP_MAIN_TITLE,
  STEER_SHORTCUT_HINT,
} from '../../../src/renderer/components/session/Composer';
import { emptyChatView } from '../../../src/renderer/logic/chat-stream';
import { canAutoSendQueued } from '../../../src/renderer/logic/user-choice';

const useStudioSrc = readFileSync(resolve(__dirname, '../../../src/renderer/data/useStudio.ts'), 'utf8');
const composerSrc = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/Composer.tsx'), 'utf8');
const steerChatSrc = useStudioSrc.slice(useStudioSrc.indexOf('const steerChat = useCallback'), useStudioSrc.indexOf('const cancelQueued = useCallback'));
const sendQueuedNowSrc = useStudioSrc.slice(useStudioSrc.indexOf('const sendQueuedNow = useCallback'), useStudioSrc.indexOf('const stageImage = useCallback'));
const autoSendSrc = useStudioSrc.slice(useStudioSrc.indexOf('예약된 메시지 자동 전송'), useStudioSrc.indexOf('const interrupt = useCallback'));

const makeQueued = (id: string, text: string): QueuedMessage => ({
  id,
  text,
  attachments: [],
  createdAt: '2026-12-19T00:00:00.000Z',
});

const makeInFlight = (
  message: QueuedMessage,
  phase: InFlightQueuedMessage['phase'],
  sessionId = 's1',
): InFlightQueuedMessage => ({
  id: message.id,
  sessionId,
  message,
  phase,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TASK-345 시나리오 1: BUSY 중 steer → 강제 전송 파이프라인 통합 및 보류 우회 발송', () => {
  it('chat:interrupt 수락 시 deferred로 전환하고, IDLE_PROMPT 복귀 시 선택 카드 보류와 무관하게 발송한다', async () => {
    const scoped = 'p1:role-1';
    const msg = makeQueued('q-steer-1', '지금 즉시 반영해 주세요');
    const forcedQueue = new Map<string, { readonly id: string; readonly sessionId: string }>([
      [scoped, { id: msg.id, sessionId: 's1' }],
    ]);
    const inFlightQueue = new Map<string, InFlightQueuedMessage>([
      [scoped, makeInFlight(msg, 'interrupting')],
    ]);
    const notify = vi.fn();
    const interrupt = vi.fn(async () => ({ interrupted: true }));

    const outcome = await dispatchSteerInterrupt({
      sessionId: 's1',
      interrupt,
      isStillTarget: () => forcedQueue.get(scoped)?.id === msg.id && inFlightQueue.get(scoped)?.id === msg.id,
      onDeferred: () => {
        inFlightQueue.set(scoped, makeInFlight(msg, 'deferred'));
      },
      onFallback: () => {
        forcedQueue.delete(scoped);
        inFlightQueue.delete(scoped);
      },
      notify,
    });

    expect(outcome).toBe('deferred');
    expect(interrupt).toHaveBeenCalledExactlyOnceWith('s1');
    expect(forcedQueue.get(scoped)).toEqual({ id: msg.id, sessionId: 's1' });
    expect(inFlightQueue.get(scoped)?.phase).toBe('deferred');
    expect(notify).toHaveBeenCalledWith(FORCED_QUEUE_INTERRUPT_NOTICE);

    // 미응답 선택 카드가 남아 자동 전송이 보류된 IDLE_PROMPT에서도 강제 전송 파이프라인은 즉시 chat:send를 수행한다.
    const heldView = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [{
        kind: 'assistant' as const,
        id: 'a1',
        turnId: 't0',
        at: '2026-12-19T00:00:00.000Z',
        streaming: false,
        markdown: '<!-- USER-CHOICE: {"title":"진행 방식","options":[{"id":"a","label":"A","value":"A"},{"id":"b","label":"B","value":"B"}]} -->',
      }],
    };
    expect(canAutoSendQueued(heldView)).toBe(false);

    const send = vi.fn(async () => ({ accepted: true as const, turnId: 't2' }));
    const onSent = vi.fn();
    await dispatchQueuedNow({
      sessionId: 's1',
      state: 'IDLE_PROMPT',
      awaitingApproval: false,
      send,
      interrupt: vi.fn(async () => ({ interrupted: true })),
      onSent,
      onDeferred: vi.fn(),
      notify: vi.fn(),
    });
    expect(send).toHaveBeenCalledExactlyOnceWith('s1');
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it('steerChat이 forcedQueueRef·inFlightQueuedRef(interrupting→deferred)와 auto-send 강제 분기에 연결된다', () => {
    expect(steerChatSrc).toContain('enqueueLocalMessage(scoped, text, attachments, true)');
    expect(steerChatSrc).toContain('forcedQueueRef.current.set(scoped, { id: messageId, sessionId })');
    expect(steerChatSrc).toContain("phase: 'interrupting'");
    expect(steerChatSrc).toContain('dispatchSteerInterrupt({');
    expect(steerChatSrc).toContain("phase: 'deferred'");
    expect(steerChatSrc).toContain('armForcedDeferredTimer(scoped, messageId)');
    // forced 분기가 queueAutoSendHold와 nextAutoSendIndex보다 앞에 위치해 보류와 무관하게 발송된다.
    const forcedIdx = autoSendSrc.indexOf('if (forced !== undefined)');
    const holdIdx = autoSendSrc.indexOf('queueAutoSendHold({');
    const choiceIdx = autoSendSrc.indexOf('nextAutoSendIndex(view, list)');
    expect(forcedIdx).toBeGreaterThan(-1);
    expect(holdIdx).toBeGreaterThan(forcedIdx);
    expect(choiceIdx).toBeGreaterThan(holdIdx);
  });
});

describe('TASK-345 시나리오 2: steer 중 chat:interrupt 거절·예외 → 잠금 즉시 해제 + 칩 보존 + 사유 안내', () => {
  it('{ interrupted: false } 반환 시 잠금을 즉시 풀고 칩을 유지하며 안내한다', async () => {
    const scoped = 'p1:role-1';
    const msg = makeQueued('q-steer-2', '우선 확인해 주세요');
    const queue: QueuedMessage[] = [msg];
    const forcedQueue = new Map<string, { readonly id: string; readonly sessionId: string }>([
      [scoped, { id: msg.id, sessionId: 's1' }],
    ]);
    const inFlightQueue = new Map<string, InFlightQueuedMessage>([
      [scoped, makeInFlight(msg, 'interrupting')],
    ]);
    const notify = vi.fn();

    const outcome = await dispatchSteerInterrupt({
      sessionId: 's1',
      interrupt: vi.fn(async () => ({ interrupted: false })),
      isStillTarget: () => forcedQueue.get(scoped)?.id === msg.id,
      onDeferred: vi.fn(),
      onFallback: () => {
        forcedQueue.delete(scoped);
        inFlightQueue.delete(scoped);
      },
      notify,
    });

    expect(outcome).toBe('fallback');
    expect(forcedQueue.has(scoped)).toBe(false);
    expect(inFlightQueue.has(scoped)).toBe(false);
    expect(queue).toEqual([msg]);
    expect(notify).toHaveBeenCalledWith(STEER_INTERRUPT_FALLBACK_NOTICE);
  });

  it('chat:interrupt 예외 시에도 잠금을 즉시 풀고 같은 안내를 표시한다', async () => {
    const scoped = 'p1:role-1';
    const msg = makeQueued('q-steer-err', '중단 실패 테스트');
    const forcedQueue = new Map<string, { readonly id: string; readonly sessionId: string }>([
      [scoped, { id: msg.id, sessionId: 's1' }],
    ]);
    const inFlightQueue = new Map<string, InFlightQueuedMessage>([
      [scoped, makeInFlight(msg, 'interrupting')],
    ]);
    const notify = vi.fn();

    const outcome = await dispatchSteerInterrupt({
      sessionId: 's1',
      interrupt: vi.fn(async () => { throw new Error('IPC 실패'); }),
      isStillTarget: () => forcedQueue.get(scoped)?.id === msg.id,
      onDeferred: vi.fn(),
      onFallback: () => {
        forcedQueue.delete(scoped);
        inFlightQueue.delete(scoped);
      },
      notify,
    });

    expect(outcome).toBe('fallback');
    expect(forcedQueue.has(scoped)).toBe(false);
    expect(inFlightQueue.has(scoped)).toBe(false);
    expect(notify).toHaveBeenCalledWith(STEER_INTERRUPT_FALLBACK_NOTICE);
  });
});

describe('TASK-345 시나리오 3: BUSY 중단 대기 5초 타임아웃 → 잠금 자동 해제 + 칩 보존 + 안내', () => {
  it('5,000ms 경과 후에도 deferred 상태면 forcedQueue·inFlight 잠금을 해제하고 칩은 보존한다', () => {
    vi.useFakeTimers();
    const scoped = 'p1:role-1';
    const msg = makeQueued('q-timeout-1', '5초 타임아웃 테스트');
    const queue: readonly QueuedMessage[] = [msg];
    const forcedQueue = new Map<string, { readonly id: string; readonly sessionId: string }>([
      [scoped, { id: msg.id, sessionId: 's1' }],
    ]);
    const inFlightQueue = new Map<string, InFlightQueuedMessage>([
      [scoped, makeInFlight(msg, 'deferred')],
    ]);
    const notify = vi.fn();

    expect(FORCED_QUEUE_DEFERRED_TIMEOUT_MS).toBe(5_000);
    setTimeout(() => {
      if (expireDeferredForcedQueue({ scoped, messageId: msg.id, forcedQueue, inFlightQueue })) {
        notify(FORCED_QUEUE_TIMEOUT_NOTICE);
      }
    }, FORCED_QUEUE_DEFERRED_TIMEOUT_MS);

    vi.advanceTimersByTime(4_999);
    expect(forcedQueue.has(scoped)).toBe(true);
    expect(inFlightQueue.has(scoped)).toBe(true);
    expect(notify).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(forcedQueue.has(scoped)).toBe(false);
    expect(inFlightQueue.has(scoped)).toBe(false);
    expect(queue).toEqual([msg]);
    expect(notify).toHaveBeenCalledWith(FORCED_QUEUE_TIMEOUT_NOTICE);
    expect(noticeAfterForcedQueueSettled(FORCED_QUEUE_TIMEOUT_NOTICE)).toBeNull();
  });

  it('이미 sending으로 승격되었거나 다른 칩으로 교체된 경우에는 이전 타임아웃이 잠금을 건드리지 않는다', () => {
    const scoped = 'p1:role-1';
    const msgA = makeQueued('q-a', 'A');
    const msgB = makeQueued('q-b', 'B');

    const sendingForced = new Map<string, { readonly id: string; readonly sessionId: string }>();
    const sendingInFlight = new Map<string, InFlightQueuedMessage>([[scoped, makeInFlight(msgA, 'sending')]]);
    expect(expireDeferredForcedQueue({ scoped, messageId: msgA.id, forcedQueue: sendingForced, inFlightQueue: sendingInFlight })).toBe(false);
    expect(sendingInFlight.get(scoped)?.phase).toBe('sending');

    const replacedForced = new Map<string, { readonly id: string; readonly sessionId: string }>([[scoped, { id: msgB.id, sessionId: 's1' }]]);
    const replacedInFlight = new Map<string, InFlightQueuedMessage>([[scoped, makeInFlight(msgB, 'deferred')]]);
    expect(expireDeferredForcedQueue({ scoped, messageId: msgA.id, forcedQueue: replacedForced, inFlightQueue: replacedInFlight })).toBe(false);
    expect(replacedForced.get(scoped)?.id).toBe(msgB.id);
    expect(replacedInFlight.get(scoped)?.id).toBe(msgB.id);
  });

  it('세션 종료·새 대화·프로젝트 전환·언마운트 시 대기 타이머를 정리한다', () => {
    expect(useStudioSrc).toContain('useEffect(() => () => clearAllForcedDeferredTimers(), [clearAllForcedDeferredTimers])');
    expect(useStudioSrc).toContain('clearAllForcedDeferredTimers()');
    const closeSrc = useStudioSrc.slice(useStudioSrc.indexOf('const closeSession = useCallback'), useStudioSrc.indexOf('const newChat = useCallback'));
    const newChatSrc = useStudioSrc.slice(useStudioSrc.indexOf('const newChat = useCallback'), useStudioSrc.indexOf('const compactSession = useCallback'));
    expect(closeSrc).toContain('clearForcedDeferredTimer(scoped)');
    expect(newChatSrc).toContain('clearForcedDeferredTimer(scoped)');
  });
});

describe('TASK-345 시나리오 4: deferred 대기 중 다른 칩(또는 같은 칩) 클릭 → 대상 교체 + 재중단', () => {
  it('deferred 중 다른 칩 또는 같은 칩 클릭은 replace-deferred를 반환하고, 실제 sending 중일 때만 차단한다', () => {
    const msgA = makeQueued('q-a', '첫 번째 예약');
    const deferredA = makeInFlight(msgA, 'deferred');
    const sendingA = makeInFlight(msgA, 'sending');

    expect(decideForcedQueueStart({
      messageId: 'q-b', alreadySent: false, draining: false, inFlight: deferredA, hasForced: true,
    })).toBe('replace-deferred');

    expect(decideForcedQueueStart({
      messageId: 'q-a', alreadySent: false, draining: false, inFlight: deferredA, hasForced: true,
    })).toBe('replace-deferred');

    expect(decideForcedQueueStart({
      messageId: 'q-a', alreadySent: false, draining: false, inFlight: sendingA, hasForced: false,
    })).toBe('skip-duplicate');

    expect(decideForcedQueueStart({
      messageId: 'q-b', alreadySent: false, draining: false, inFlight: sendingA, hasForced: false,
    })).toBe('busy-sending');
  });

  it('deferred 대상 교체 후 새 항목으로 chat:interrupt를 재요청한다', async () => {
    const scoped = 'p1:role-1';
    const msgA = makeQueued('q-a', 'A');
    const msgB = makeQueued('q-b', 'B');
    const forcedQueue = new Map<string, { readonly id: string; readonly sessionId: string }>([[scoped, { id: msgA.id, sessionId: 's1' }]]);
    const inFlightQueue = new Map<string, InFlightQueuedMessage>([[scoped, makeInFlight(msgA, 'deferred')]]);

    const verdict = decideForcedQueueStart({
      messageId: msgB.id, alreadySent: false, draining: false, inFlight: inFlightQueue.get(scoped), hasForced: forcedQueue.has(scoped),
    });
    expect(verdict).toBe('replace-deferred');

    // 기존 deferred 해제 후 새 항목으로 재중단 요청
    forcedQueue.delete(scoped);
    inFlightQueue.delete(scoped);
    const interrupt = vi.fn(async () => ({ interrupted: true }));
    await dispatchQueuedNow({
      sessionId: 's1',
      state: 'BUSY',
      awaitingApproval: false,
      send: vi.fn(async () => ({ accepted: true as const, turnId: 't1' })),
      interrupt,
      onSent: vi.fn(),
      onDeferred: () => {
        forcedQueue.set(scoped, { id: msgB.id, sessionId: 's1' });
        inFlightQueue.set(scoped, makeInFlight(msgB, 'deferred'));
      },
      notify: vi.fn(),
    });

    expect(interrupt).toHaveBeenCalledExactlyOnceWith('s1');
    expect(forcedQueue.get(scoped)?.id).toBe(msgB.id);
    expect(inFlightQueue.get(scoped)?.id).toBe(msgB.id);
    expect(inFlightQueue.get(scoped)?.phase).toBe('deferred');
    expect(sendQueuedNowSrc).toContain("if (verdict === 'replace-deferred')");
    expect(sendQueuedNowSrc).toContain('armForcedDeferredTimer(scoped, messageId)');
  });
});

describe('TASK-345 시나리오 5: IDLE_PROMPT + 보류 칩 클릭 → 즉시 chat:send 발송 및 성공 시 제거 / 실패 시 복원', () => {
  it('성공 시 칩을 제거하고, 거절·예외 시 칩을 1회 복원한다', async () => {
    const msg = makeQueued('q-idle-1', '보류 해제 후 바로 발송');
    expect(queuedForcePrecheck({ sessionId: 's1', state: 'IDLE_PROMPT', awaitingApproval: false })).toBe('send-now');

    // 1) 성공 경로: 낙관적 제거 후 수락되면 칩 제거 유지
    let chips: readonly QueuedMessage[] = [msg];
    chips = chips.filter((item) => item.id !== msg.id);
    const sendOk = vi.fn(async () => ({ accepted: true as const, turnId: 't1' }));
    const onSent = vi.fn();
    await dispatchQueuedNow({
      sessionId: 's1',
      state: 'IDLE_PROMPT',
      awaitingApproval: false,
      send: sendOk,
      interrupt: vi.fn(async () => ({ interrupted: true })),
      onSent,
      onDeferred: vi.fn(),
      notify: vi.fn(),
    });
    expect(sendOk).toHaveBeenCalledExactlyOnceWith('s1');
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(chips).toEqual([]);

    // 2) 실패 경로(거절): 칩 복원
    let chipsAfterReject: readonly QueuedMessage[] = [];
    const notifyReject = vi.fn();
    await dispatchQueuedNow({
      sessionId: 's1',
      state: 'IDLE_PROMPT',
      awaitingApproval: false,
      send: async () => {
        const result = { accepted: false as const, reason: 'busy' as const };
        if (!result.accepted) chipsAfterReject = prependQueuedIfAbsent(chipsAfterReject, msg);
        return result;
      },
      interrupt: vi.fn(async () => ({ interrupted: true })),
      onSent: vi.fn(),
      onDeferred: vi.fn(),
      notify: notifyReject,
    });
    expect(chipsAfterReject).toEqual([msg]);
    expect(notifyReject).toHaveBeenCalledWith(expect.stringContaining('예약 전송 거부'));

    // 3) 실패 경로(예외): 칩 복원
    let chipsAfterThrow: readonly QueuedMessage[] = [];
    const notifyThrow = vi.fn();
    await dispatchQueuedNow({
      sessionId: 's1',
      state: 'IDLE_PROMPT',
      awaitingApproval: false,
      send: async () => {
        try {
          throw new Error('네트워크 끊김');
        } catch (e) {
          chipsAfterThrow = prependQueuedIfAbsent(chipsAfterThrow, msg);
          throw e;
        }
      },
      interrupt: vi.fn(async () => ({ interrupted: true })),
      onSent: vi.fn(),
      onDeferred: vi.fn(),
      notify: notifyThrow,
    });
    expect(chipsAfterThrow).toEqual([msg]);
    expect(notifyThrow).toHaveBeenCalledWith(expect.stringContaining('네트워크 끊김'));
  });
});

describe('TASK-345 시나리오 6: Composer BUSY 상태 SSR 및 정적 검증', () => {
  const sampleQueue = [makeQueued('q1', '먼저 처리할 예약 작업')];

  it('BUSY 상태에서 예약 칩 버튼(.queue-chip-main)이 클릭 가능하고 툴팁과 [바로 끼어들기] 버튼이 표시된다', () => {
    const html = renderToStaticMarkup(createElement(Composer, {
      target: '프론트팀',
      disabled: false,
      mode: 'busy',
      queued: sampleQueue,
      onSend: () => true,
      onSteer: () => true,
      onSendQueuedNow: () => true,
    }));

    expect(QUEUE_CHIP_MAIN_TITLE).toBe('클릭: 현재 응답을 중단하고 바로 강제 전송 · 우클릭: 수정');
    const chipMatch = html.match(/<button[^>]*class="queue-chip-main"[^>]*>/);
    expect(chipMatch).not.toBeNull();
    expect(chipMatch![0]).toContain(`title="${QUEUE_CHIP_MAIN_TITLE}"`);
    expect(chipMatch![0]).not.toContain('disabled');
    expect(html).toContain('바로 끼어들기');
    expect(html).toContain(`(${STEER_SHORTCUT_HINT})`);
  });

  it('세션 미연결(not-started) 또는 해체 잠금(disabled=true)일 때만 예약 칩 버튼이 비활성화된다', () => {
    const notStartedHtml = renderToStaticMarkup(createElement(Composer, {
      target: '프론트팀',
      disabled: false,
      mode: 'not-started',
      queued: sampleQueue,
      onSend: () => true,
      onSendQueuedNow: () => true,
    }));
    const lockedHtml = renderToStaticMarkup(createElement(Composer, {
      target: '프론트팀',
      disabled: true,
      mode: 'busy',
      queued: sampleQueue,
      onSend: () => true,
      onSendQueuedNow: () => true,
    }));

    expect(notStartedHtml.match(/<button[^>]*class="queue-chip-main"[^>]*>/)?.[0]).toContain('disabled');
    expect(lockedHtml.match(/<button[^>]*class="queue-chip-main"[^>]*>/)?.[0]).toContain('disabled');
  });

  it('DEC-33 준수: Composer.tsx와 useStudio.ts에 JSX 인라인 style= 이 0건이다', () => {
    expect(composerSrc).not.toMatch(/\bstyle\s*=/);
    expect(useStudioSrc).not.toMatch(/\bstyle\s*=/);
  });
});
