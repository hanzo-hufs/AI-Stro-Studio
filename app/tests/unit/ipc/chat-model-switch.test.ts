/**
 * TASK-268 REQ-1 / DEC-452: 유휴 수동 모델 전환은 초고비용이어도 awaiting-approval 없이 즉시 적용.
 */
import { describe, expect, it, vi } from 'vitest';
import { createChatModelSwitch } from '../../../src/main/ipc/chat-model-switch';

function switcher(over: {
  state?: string;
  highCost?: boolean;
  setModel?: ReturnType<typeof vi.fn<Parameters<typeof createChatModelSwitch>[0]['setModel']>>;
} = {}) {
  const setModel = over.setModel ?? vi.fn(async () => true);
  const push = vi.fn();
  const models = createChatModelSwitch({
    context: () => ({ cli: 'codex', selection: { model: 'gpt-6.2-sol', effort: 'high' }, state: over.state ?? 'IDLE_PROMPT' }),
    isHighCostUpgrade: () => over.highCost !== false,
    setModel, push,
  });
  return { models, setModel, push };
}

const to = { model: 'gpt-6.2-astra', effort: 'medium' };

describe('DEC-452 수동 모델 전환', () => {
  it('유휴 초고비용 클릭은 awaiting-approval 없이 즉시 user-click으로 전환한다', async () => {
    const { models, setModel, push } = switcher({ highCost: true });
    const result = await models.request('chat-1', to);
    expect(result.highCostUpgrade).toBe(true);
    expect(setModel).toHaveBeenCalledExactlyOnceWith('chat-1', to, 'user-click');
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ status: 'resumed', highCostUpgrade: true }));
    expect(push.mock.calls.some((call) => call[0]?.status === 'awaiting-approval')).toBe(false);
    expect(await models.decide(result.switchId, true)).toBe(false);
  });

  it('유휴 일반 전환은 not-high-cost 승인으로 적용한다', async () => {
    const { models, setModel, push } = switcher({ highCost: false });
    const result = await models.request('chat-1', { model: 'gpt-6.2-mini', effort: 'medium' });
    expect(result.highCostUpgrade).toBe(false);
    expect(setModel).toHaveBeenCalledExactlyOnceWith('chat-1', { model: 'gpt-6.2-mini', effort: 'medium' }, 'not-high-cost');
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ status: 'resumed', highCostUpgrade: false }));
  });

  it('비유휴 상태는 전환하지 않고 failed를 푸시한다', async () => {
    const { models, setModel, push } = switcher({ state: 'BUSY', highCost: true });
    const result = await models.request('chat-1', to);
    expect(result.highCostUpgrade).toBe(true);
    expect(setModel).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      detail: '대화가 유휴 상태일 때 모델을 전환할 수 있습니다.',
    }));
  });

  it('setModel 실패면 resumed가 아니라 failed다', async () => {
    const { models, setModel, push } = switcher({ setModel: vi.fn(async () => false) });
    await models.request('chat-1', to);
    expect(setModel).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(expect.objectContaining({
      status: 'failed',
      detail: '모델을 전환하지 못했습니다.',
    }));
  });
});
