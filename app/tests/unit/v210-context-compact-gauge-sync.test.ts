import { describe, expect, it } from 'vitest';
import { applyChatEvents, emptyChatView } from '../../src/renderer/logic/chat-stream';
import { projectUsageForCli } from '../../src/renderer/logic/quota-popover';

describe('context.compacted 직후 컨텍스트 게이지·팝오버 즉시 갱신', () => {
  it('97%에서 19%로 압축되면 view.usage.contextUsed와 사이드바 contextPct가 즉시 내려간다', () => {
    const afterTurn = applyChatEvents(emptyChatView('IDLE_PROMPT'), [
      {
        seq: 1,
        sessionId: 'head',
        at: '2026-12-24T02:27:42.218Z',
        type: 'turn.completed',
        turnId: 't-1',
        stopReason: 'end_turn',
        usage: {
          inputTokens: 47_328,
          outputTokens: 15_335,
          cachedInputTokens: 1_376_235,
          thinkingTokens: 1_630,
          contextUsed: 194_746,
          contextSize: 200_000,
        },
      },
    ]);
    expect(afterTurn.usage?.contextUsed).toBe(194_746);

    const afterCompact = applyChatEvents(afterTurn, [
      {
        seq: 2,
        sessionId: 'head',
        at: '2026-12-24T02:29:07.326Z',
        type: 'context.compacted',
        trigger: 'auto',
        preTokens: 195_575,
        postTokens: 37_718,
      },
    ]);
    expect(afterCompact.usage?.contextUsed).toBe(37_718);
    expect(afterCompact.usage?.contextSize).toBe(200_000);

    const summary = projectUsageForCli(
      'claude',
      [{ key: 'head', title: 'Head', role: { cli: 'claude' } }],
      { head: afterCompact },
    );
    expect(summary.totals.contextPct).toBe(19);
    expect(summary.sessions[0]?.usage.contextPct).toBe(19);
    expect(summary.totals.inputTokens).toBe(47_328);
  });

  it('postTokens가 null이면 기존 contextUsed를 덮어쓰지 않고 유지한다', () => {
    const afterTurn = applyChatEvents(emptyChatView('IDLE_PROMPT'), [
      {
        seq: 1,
        sessionId: 'head',
        at: '2026-12-24T02:27:42.218Z',
        type: 'turn.completed',
        turnId: 't-1',
        stopReason: 'end_turn',
        usage: {
          inputTokens: 1_000,
          outputTokens: 500,
          cachedInputTokens: 0,
          thinkingTokens: null,
          contextUsed: 160_000,
          contextSize: 200_000,
        },
      },
    ]);
    const afterCompact = applyChatEvents(afterTurn, [
      {
        seq: 2,
        sessionId: 'head',
        at: '2026-12-24T02:29:07.326Z',
        type: 'context.compacted',
        trigger: 'manual',
        preTokens: 160_000,
        postTokens: null,
      },
    ]);
    expect(afterCompact.usage?.contextUsed).toBe(160_000);
  });
});
