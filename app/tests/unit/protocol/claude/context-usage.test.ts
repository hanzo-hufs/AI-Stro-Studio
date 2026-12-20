import { describe, expect, it } from 'vitest';
import { SESSION_ID, resultSuccess } from '../../../fixtures/protocol/claude/wire-samples';
import {
  CLAUDE_DEFAULT_CONTEXT_SIZE,
  DEEPSEEK_DEFAULT_CONTEXT_SIZE,
} from '../../../../src/main/protocol/drivers/claude-stream-json';
import { createHarness, ofType, startAndSend } from './harness';

const USAGE = {
  input_tokens: 80,
  cache_creation_input_tokens: 10,
  cache_read_input_tokens: 20,
  output_tokens: 5,
  output_tokens_details: { thinking_tokens: 0 },
};

function resultWith(extra: Record<string, unknown>, usage: Record<string, unknown> = USAGE) {
  return { ...resultSuccess('OK', usage, SESSION_ID), ...extra };
}

describe('REQ-3 contextSize / contextUsed (DEC-431)', () => {
  it('Claude 폴백은 200_000이다', () => {
    expect(CLAUDE_DEFAULT_CONTEXT_SIZE).toBe(200_000);
    expect(DEEPSEEK_DEFAULT_CONTEXT_SIZE).toBe(128_000);
  });

  it('CLI contextWindow가 있으면 그 값을 쓰고 Claude 기본값은 쓰지 않는다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    h.child.emitLine({
      type: 'stream_event',
      event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: USAGE },
      session_id: SESSION_ID,
      parent_tool_use_id: null,
    });
    h.child.emitLine(resultWith({ contextWindow: 400_000 }));
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({
      turnId,
      usage: { contextSize: 400_000, contextUsed: 110, inputTokens: 90, cachedInputTokens: 20 },
    });
  });

  it('result.modelUsage.context_window도 CLI 보고값으로 쓴다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(resultWith({ modelUsage: { context_window: 180_000 } }));
    expect(ofType(h.events, 'turn.completed')[0]?.usage?.contextSize).toBe(180_000);
  });

  it('CLI 값이 없으면 Claude 200_000으로 폴백한다', async () => {
    const h = createHarness();
    await startAndSend(h);
    h.child.emitLine(resultWith({}));
    expect(ofType(h.events, 'turn.completed')[0]?.usage?.contextSize).toBe(CLAUDE_DEFAULT_CONTEXT_SIZE);
  });

  it('prepareLaunch가 있으면 DeepSeek 128_000으로 폴백한다', async () => {
    const h = createHarness({ prepareLaunch: async () => ({ env: {}, dispose: async () => undefined }) });
    await startAndSend(h);
    h.child.emitLine(resultWith({}));
    expect(ofType(h.events, 'turn.completed')[0]?.usage?.contextSize).toBe(DEEPSEEK_DEFAULT_CONTEXT_SIZE);
  });

  it('contextUsed가 0이어도 결과 usage 입력 합이 양수면 그 합을 쓴다', async () => {
    const h = createHarness();
    const turnId = await startAndSend(h);
    h.child.emitLine({
      type: 'stream_event',
      event: {
        type: 'message_start',
        message: { id: 'msg_zero', usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } },
      },
      session_id: SESSION_ID,
      parent_tool_use_id: null,
    });
    h.child.emitLine(resultSuccess('OK', {
      input_tokens: 80, cache_creation_input_tokens: 10, cache_read_input_tokens: 20, output_tokens: 5,
    }, SESSION_ID));
    expect(ofType(h.events, 'turn.completed')[0]).toMatchObject({
      turnId,
      usage: { contextUsed: 110, contextSize: CLAUDE_DEFAULT_CONTEXT_SIZE, inputTokens: 90, cachedInputTokens: 20 },
    });
  });
});
