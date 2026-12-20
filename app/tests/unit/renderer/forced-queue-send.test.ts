import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchQueuedNow } from '../../../src/renderer/data/useStudio';
import { emptyChatView } from '../../../src/renderer/logic/chat-stream';
import { canAutoSendQueued } from '../../../src/renderer/logic/user-choice';

function setup() {
  return {
    sessionId: 's1', state: 'IDLE_PROMPT' as const, awaitingApproval: false,
    send: vi.fn(async () => ({ accepted: true as const, turnId: 't1' })),
    interrupt: vi.fn(async () => ({ interrupted: true })),
    onSent: vi.fn(),
    onDeferred: vi.fn(),
    notify: vi.fn(),
  };
}

describe('TASK-228 예약 칩 강제 송신', () => {
  it.each(['IDLE_PROMPT', null] as const)('유휴 또는 아직 상태 없는 연결은 수락 후에만 큐에서 제거한다 (%s)', async state => {
    const t = setup();
    const run = dispatchQueuedNow({ ...t, state });
    expect(t.onSent).not.toHaveBeenCalled();
    await run;
    expect(t.send).toHaveBeenCalledExactlyOnceWith('s1');
    expect(t.onSent).toHaveBeenCalledTimes(1);
    expect(t.interrupt).not.toHaveBeenCalled();
  });

  it('선택 카드 보류와 별개로 사용자가 누른 칩을 직접 전송한다', async () => {
    const t = setup();
    const view = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [{
        kind: 'assistant' as const, id: 'a1', turnId: 't0', at: new Date(0).toISOString(), streaming: false,
        markdown: '<!-- USER-CHOICE: {"title":"결정","options":[{"id":"a","label":"A","value":"A"},{"id":"b","label":"B","value":"B"}]} -->',
      }],
    };
    expect(canAutoSendQueued(view)).toBe(false);
    await dispatchQueuedNow(t);
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.onSent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['STARTING', false, '시작'],
    ['AWAITING_USER_TUI', false, '승인'],
    ['BUSY', true, '승인'],
    ['SWITCHING_MODEL', false, '모델'],
    ['PAUSED', false, '정지'],
    ['EXITED', false, '종료'],
  ] as const)('%s에선 예약을 보존하고 안내한다', async (state, awaitingApproval, reason) => {
    const t = setup();
    await dispatchQueuedNow({ ...t, state, awaitingApproval });
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining(reason));
    expect(t.send).not.toHaveBeenCalled();
    expect(t.interrupt).not.toHaveBeenCalled();
    expect(t.onSent).not.toHaveBeenCalled();
    expect(t.onDeferred).not.toHaveBeenCalled();
  });

  it('세션이 없으면 새 예약을 만들지 않고 안내한다', async () => {
    const t = setup();
    await dispatchQueuedNow({ ...t, sessionId: undefined, state: null });
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('세션'));
    expect(t.onSent).not.toHaveBeenCalled();
    expect(t.send).not.toHaveBeenCalled();
  });

  it('작업 중에는 인터럽트가 수락될 때만 기존 메시지를 유휴 후 전송 대상으로 표시한다', async () => {
    const t = setup();
    await dispatchQueuedNow({ ...t, state: 'BUSY' });
    expect(t.interrupt).toHaveBeenCalledExactlyOnceWith('s1');
    expect(t.onDeferred).toHaveBeenCalledTimes(1);
    expect(t.send).not.toHaveBeenCalled();
    expect(t.onSent).not.toHaveBeenCalled();
  });

  it('인터럽트가 거절되면 예약을 유지하고 안내한다', async () => {
    const t = setup();
    t.interrupt.mockResolvedValueOnce({ interrupted: false });
    await dispatchQueuedNow({ ...t, state: 'BUSY' });
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('중단'));
    expect(t.onDeferred).not.toHaveBeenCalled();
    expect(t.onSent).not.toHaveBeenCalled();
  });

  it('유휴 판정 뒤 메인에서 승인 대기로 거절해도 예약을 유지한다', async () => {
    const t = setup();
    const send = vi.fn(async () => ({ accepted: false as const, reason: 'awaiting-approval' as const }));
    await dispatchQueuedNow({ ...t, send });
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('승인'));
    expect(t.onSent).not.toHaveBeenCalled();
  });

  it('전송 요청의 오류를 표시하고 원래 예약을 남긴다', async () => {
    const t = setup();
    await dispatchQueuedNow({ ...t, send: async () => { throw new Error('연결 오류'); } });
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('연결 오류'));
    expect(t.onSent).not.toHaveBeenCalled();
  });

  it('예약 칩 연결은 행 ID를 유지하고 자동 송신 보류보다 먼저 처리한다', () => {
    const source = readFileSync(resolve(__dirname, '../../../src/renderer/data/useStudio.ts'), 'utf8');
    const callback = source.slice(source.indexOf('const sendQueuedNow = useCallback'), source.indexOf('const stageImage = useCallback'));
    const effect = source.slice(source.indexOf('예약된 메시지 자동 전송'), source.indexOf('const interrupt = useCallback'));
    expect(callback).not.toMatch(/enqueueLocalMessage|steerChat|registerHoldBypass/);
    expect(callback).toContain('forcedQueueRef.current.set(scoped, { id: messageId, sessionId })');
    expect(effect).toMatch(/queuedList\.find\(item => item\.id === forced\.id\)[\s\S]*?nextAutoSendIndex/);
    expect(effect).toContain('onSent: () => settleQueuedSent(scoped, selected)');
  });
});
