/**
 * TASK-343: Claude compactMs 분리 · compacting=null compact_boundary · 압축 중 스트림 오염 차단.
 */
import { describe, expect, it } from 'vitest';
import { resultSuccess } from '../../../fixtures/protocol/claude/wire-samples';
import { ofType } from '../agy/harness';
import { createHarness, startDriver, userMessages, waitFor } from './harness';

describe('Claude compact resilience (TASK-343)', () => {
  it('controlMs(50ms)를 넘겨도 compactMs(500ms) 안의 compact_boundary+result면 성공한다', async () => {
    const h = createHarness({
      timeouts: { handshakeMs: 300, controlMs: 50, compactMs: 500, closeGraceMs: 40, killWaitMs: 40 },
    });
    await startDriver(h);
    const compacting = h.driver.compactContext();
    await waitFor(() => userMessages(h.child).length === 1, 'compact stdin');
    await new Promise((resolve) => setTimeout(resolve, 80));
    h.child.emitLine({
      type: 'system', subtype: 'compact_boundary',
      compact_metadata: { trigger: 'manual', pre_tokens: 88, post_tokens: 12 },
    });
    h.child.emitLine(resultSuccess('ok', { input_tokens: 12, output_tokens: 1 }));
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(h.events, 'context.compacted')).toMatchObject([{
      trigger: 'manual', preTokens: 88, postTokens: 12,
    }]);
    expect(ofType(h.events, 'turn.completed')).toHaveLength(0);
  });

  it('this.compacting === null 에서 compact_boundary는 trigger:auto context.compacted를 낸다', async () => {
    const h = createHarness();
    await startDriver(h);
    h.child.emitLine({
      type: 'system', subtype: 'compact_boundary',
      compact_metadata: { trigger: 'auto', pre_tokens: 150_000, post_tokens: 20_000 },
    });
    expect(ofType(h.events, 'context.compacted')).toEqual([expect.objectContaining({
      type: 'context.compacted',
      trigger: 'auto',
      preTokens: 150_000,
      postTokens: 20_000,
    })]);
  });

  it('압축 중 assistant 텍스트·도구 요약은 채팅 스트림을 오염시키지 않고 result로 성공한다', async () => {
    const h = createHarness();
    await startDriver(h);
    const compacting = h.driver.compactContext();
    await waitFor(() => userMessages(h.child).length === 1, 'compact stdin');
    h.child.emitLine({
      type: 'assistant',
      message: { role: 'assistant', id: 'msg_compact', content: [{ type: 'text', text: 'Summarizing conversation…' }] },
    });
    h.child.emitLine({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '내부 요약' } },
    });
    h.child.emitLine({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 40 });
    h.child.emitLine({
      type: 'system', subtype: 'compact_boundary',
      compact_metadata: { trigger: 'manual', pre_tokens: 90, post_tokens: 30 },
    });
    h.child.emitLine(resultSuccess('ok', { input_tokens: 30, output_tokens: 4 }));
    await expect(compacting).resolves.toEqual({ ok: true });
    expect(ofType(h.events, 'text.delta')).toHaveLength(0);
    expect(ofType(h.events, 'thinking.delta')).toHaveLength(0);
    expect(ofType(h.events, 'tool.started')).toHaveLength(0);
    expect(ofType(h.events, 'user.message')).toHaveLength(0);
    expect(ofType(h.events, 'turn.started')).toHaveLength(0);
    expect(ofType(h.events, 'turn.completed')).toHaveLength(0);
    expect(ofType(h.events, 'context.compacted')).toMatchObject([{
      trigger: 'manual', preTokens: 90, postTokens: 30,
    }]);
  });
});
