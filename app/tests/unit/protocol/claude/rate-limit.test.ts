import { describe, expect, it, vi } from 'vitest';
import { parseClaudeRateLimitEvent } from '../../../../src/main/protocol/drivers/claude-stream-json';
import { createHarness, ofType, startDriver } from './harness';

const EARLY_RESET = '2026-12-14T05:00:00.000Z';
const LATE_RESET = '2026-12-18T01:00:00.000Z';

function event(info: unknown) {
  return { type: 'rate_limit_event', rate_limit_info: info, uuid: 'fixture-uuid', session_id: 'fixture-session' };
}

describe('Claude 실시간 한도 메시지', () => {
  it('공통 창에서 소수·정수 사용률 및 에포크 초·ISO 재설정 시각을 정규화한다', () => {
    const message = event({
      status: 'allowed', rateLimitType: 'five_hour', overageStatus: 'rejected',
      orgId: 'fixture-org', email: 'fixture@example.test',
      unifiedWindows: {
        five_hour: { utilization: 0.23, resetsAt: Date.parse(EARLY_RESET) / 1000 },
        seven_day: { utilization: 38, resetsAt: '2026-12-18T10:00:00+09:00' },
      },
    });
    expect(parseClaudeRateLimitEvent(message)).toEqual({
      fiveHour: { remainingPct: 77, resetsAt: EARLY_RESET },
      weekly: { remainingPct: 62, resetsAt: LATE_RESET },
    });
  });

  it('제한된 창의 0%와 다른 창의 재설정 시각을 독립적으로 전달한다', () => {
    expect(parseClaudeRateLimitEvent(event({
      status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse(EARLY_RESET),
      five_hour: { utilization: 53 },
      seven_day: { resetsAt: LATE_RESET },
    }))).toEqual({
      fiveHour: { remainingPct: 0, resetsAt: EARLY_RESET },
      weekly: { resetsAt: LATE_RESET },
    });
    expect(parseClaudeRateLimitEvent(event({ rateLimitType: 'seven_day', utilization: 1 })))
      .toEqual({ weekly: { remainingPct: 0 } });
  });

  it.each([
    null, {}, { type: 'system' }, event(null), event([]),
    event({ rateLimitType: 'five_hour', resetsAt: 'invalid', utilization: -0.1 }),
    event({ rateLimitType: 'five_hour', resetsAt: 1e30, utilization: '40' }),
    event({ rateLimitType: 'seven_day', utilization: 40.2 }),
    event({ rateLimitType: 'seven_day', utilization: 101 }),
    event({ status: 'rejected', rateLimitType: 'seven_day_opus', utilization: 1 }),
    event({ status: 'rejected', rateLimitType: 'overage', overageStatus: 'rejected' }),
  ])('지원 창의 유효한 수치와 시각이 없는 메시지를 무시한다 (%j)', message => {
    expect(parseClaudeRateLimitEvent(message)).toBeNull();
  });

  it('같은 상태의 새 수치도 콜백에 전달하고 G-16 알림은 기존대로 중복 제거한다', async () => {
    const onRateLimit = vi.fn();
    const harness = createHarness({ onRateLimit });
    await startDriver(harness);
    harness.child.emitLine(event({ rateLimitType: 'five_hour', status: 'allowed_warning', utilization: 0.8 }));
    harness.child.emitLine(event({ rateLimitType: 'five_hour', status: 'allowed_warning', utilization: 0.9 }));
    harness.child.emitLine(event({ rateLimitType: 'five_hour', utilization: 'invalid' }));
    expect(onRateLimit.mock.calls).toEqual([
      [{ fiveHour: { remainingPct: 20 } }],
      [{ fiveHour: { remainingPct: 10 } }],
    ]);
    expect(ofType(harness.events, 'session.notice')).toHaveLength(1);
    harness.child.exit(0);
  });
});
