import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BREAKER_KILL_GRACE_MS,
  DEFAULT_DEEPSEEK_INACTIVITY_MS,
  DEFAULT_DEEPSEEK_MAX_TURN_MS,
  DEFAULT_DEEPSEEK_TOOL_INACTIVITY_MS,
} from '../../src/main/protocol/drivers/claude-stream-json';
import { createHarness, ofType, startDriver, startRequest } from './protocol/claude/harness';

function deepSeekPrepareLaunch() {
  return async () => ({
    env: { ANTHROPIC_MODEL: 'deepseek-flash' },
    model: 'deepseek-flash',
    dispose: async () => undefined,
  });
}

type Child = ReturnType<typeof createHarness>['child'];

function toolUse(child: Child, id: string): void {
  child.emitLine({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { id: `msg_${id}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `echo ${id}` } }] },
  });
}

function toolResult(child: Child, id: string): void {
  child.emitLine({
    type: 'user',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  });
}

const MIN = 60_000;
const TIMEOUTS = { handshakeMs: 300, controlMs: 200, closeGraceMs: 40, killWaitMs: 40 } as const;

async function startFake(timeouts: Record<string, number>) {
  const h = createHarness({ prepareLaunch: deepSeekPrepareLaunch(), timeouts: { ...TIMEOUTS, ...timeouts } });
  await startDriver(h, startRequest({ selection: { model: 'deepseek-flash', effort: null } }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  await h.driver.sendTurn([{ type: 'text', text: '작업' }], 'user');
  return h;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TASK-601: DeepSeek 도구 실행 중 무활동 워치독 동적 완화', () => {
  it('REQ-3-5: 기본 상수가 설계값과 일치한다', () => {
    expect(DEFAULT_DEEPSEEK_TOOL_INACTIVITY_MS).toBe(8 * MIN);
    expect(DEFAULT_DEEPSEEK_INACTIVITY_MS).toBe(3 * MIN);
    expect(DEFAULT_BREAKER_KILL_GRACE_MS).toBe(8_000);
  });

  it('REQ-3-1: 도구 실행 중에는 3분이 지나도 취소되지 않고 8분에 만료된다', async () => {
    const h = await startFake({ inactivityMs: DEFAULT_DEEPSEEK_INACTIVITY_MS, toolInactivityMs: DEFAULT_DEEPSEEK_TOOL_INACTIVITY_MS });
    toolUse(h.child, 'tu-1');
    await vi.advanceTimersByTimeAsync(3 * MIN + 4_000);
    expect(ofType(h.events, 'turn.error')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(ofType(h.events, 'turn.error')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(MIN);
    const errors = ofType(h.events, 'turn.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('도구 실행이 8분');
  });

  it('REQ-3-2: 도구가 tool_result로 끝난 뒤 AI 응답이 없으면 3분에 취소된다', async () => {
    const h = await startFake({ inactivityMs: DEFAULT_DEEPSEEK_INACTIVITY_MS, toolInactivityMs: DEFAULT_DEEPSEEK_TOOL_INACTIVITY_MS });
    toolUse(h.child, 'tu-1');
    await vi.advanceTimersByTimeAsync(3 * MIN + 4_000);
    toolResult(h.child, 'tu-1');
    await vi.advanceTimersByTimeAsync(3 * MIN - 1_000);
    expect(ofType(h.events, 'turn.error')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    const errors = ofType(h.events, 'turn.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('3분 동안 활동하지 않아');
  });

  it('REQ-3-3: 도구 없이 AI 응답만 기다리면 3분에 취소된다', async () => {
    const h = await startFake({ inactivityMs: DEFAULT_DEEPSEEK_INACTIVITY_MS });
    await vi.advanceTimersByTimeAsync(3 * MIN - 1_000);
    expect(ofType(h.events, 'turn.error')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    const errors = ofType(h.events, 'turn.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('3분 동안 활동하지 않아');
  });

  it('REQ-3-4: 명시한 toolInactivityMs 초과 시 도구 실행 중에도 종료된다', async () => {
    const h = await startFake({ inactivityMs: 1_000, toolInactivityMs: 5_000 });
    toolUse(h.child, 'tu-1');
    await vi.advanceTimersByTimeAsync(4_900);
    expect(ofType(h.events, 'turn.error')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);
  });

  it('REQ-3-4: 도구 실행 중에도 maxTurnMs(15분) 초과 시 브레이커로 종료된다', async () => {
    const h = await startFake({ maxTurnMs: DEFAULT_DEEPSEEK_MAX_TURN_MS });
    toolUse(h.child, 'tu-1');
    // 7분마다 활동 신호를 줘 무활동 한도를 피하면 15분 상한이 걸린다.
    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(5 * MIN);
      h.child.emitLine({ type: 'system', subtype: 'status' });
    }
    await vi.advanceTimersByTimeAsync(2_000);
    const errors = ofType(h.events, 'turn.error');
    expect(DEFAULT_DEEPSEEK_MAX_TURN_MS).toBe(15 * MIN);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('stall-breaker');
  });

  it('명시한 inactivityMs만 있으면 도구 실행 중에도 그 값을 유지한다(기존 호환)', async () => {
    const h = await startFake({ inactivityMs: 5_000 });
    toolUse(h.child, 'tu-1');
    await vi.advanceTimersByTimeAsync(5_100);
    expect(ofType(h.events, 'turn.error')).toHaveLength(1);
  });
});
