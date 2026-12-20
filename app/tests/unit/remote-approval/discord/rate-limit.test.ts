/**
 * TASK-119 REQ-4(⑤): 전송 계층 속도 제한. 같은 카드의 코드 요청은 5초 간격·사용자당 분당 3회, 상호작용 전체는 분당 30회,
 * 거절·무시 감사는 사유별 분당 5줄(감사가 부풀지 않게). 시계는 주입한다.
 */
import { describe, expect, it } from 'vitest';
import { createSlidingWindow, createTransportLimits } from '../../../../src/main/remote-approval/discord/rate-limit';

const T0 = 1_800_000_000_000;

describe('슬라이딩 창', () => {
  it('최대 횟수까지 허용하고 넘으면 거부하며, 창이 지나면 오래된 것부터 풀린다(경계 포함)', () => {
    const clock = { now: T0 };
    const window = createSlidingWindow({ now: () => clock.now, max: 3, windowMs: 60_000 });
    expect([window.hit('a'), window.hit('a'), window.hit('a'), window.hit('a')]).toEqual([true, true, true, false]);
    clock.now = T0 + 59_999;
    expect(window.hit('a')).toBe(false); // 아직 첫 기록이 창 안
    clock.now = T0 + 60_000;
    expect(window.hit('a')).toBe(true); // 정확히 60초 지나면 풀림
    expect(window.hit('a')).toBe(true);
    expect(window.hit('a')).toBe(true);
    expect(window.hit('a')).toBe(false);
  });

  it('거부된 시도는 기록하지 않아 창을 늘리지 않는다', () => {
    const clock = { now: T0 };
    const window = createSlidingWindow({ now: () => clock.now, max: 1, windowMs: 1_000 });
    expect(window.hit('k')).toBe(true);
    for (let i = 0; i < 50; i += 1) { clock.now += 10; expect(window.hit('k')).toBe(false); }
    clock.now = T0 + 1_000;
    expect(window.hit('k')).toBe(true);
  });

  it('키마다 독립이고 키 개수에 상한이 있어 메모리가 끝없이 늘지 않는다', () => {
    const window = createSlidingWindow({ now: () => T0, max: 1, windowMs: 60_000, maxKeys: 8 });
    for (let i = 0; i < 100; i += 1) expect(window.hit(`user-${i}`)).toBe(true);
    expect(window.size()).toBeLessThanOrEqual(8);
  });
});

describe('전송 계층 한도', () => {
  it('상호작용 전체는 분당 30회: 30번째까지 허용, 31번째 거부, 1분 뒤 풀림', () => {
    const clock = { now: T0 };
    const limits = createTransportLimits(() => clock.now);
    for (let i = 0; i < 30; i += 1) expect(limits.interaction(), `${i + 1}번째`).toBe(true);
    expect(limits.interaction()).toBe(false);
    clock.now = T0 + 60_000;
    expect(limits.interaction()).toBe(true);
  });

  it('같은 카드의 코드 요청은 최소 5초 간격(4,999ms 거부·5,000ms 허용)', () => {
    const clock = { now: T0 };
    const limits = createTransportLimits(() => clock.now);
    expect(limits.codeRequest('u', 'card-1')).toBe(true);
    clock.now = T0 + 4_999;
    expect(limits.codeRequest('u', 'card-1')).toBe(false);
    clock.now = T0 + 5_000;
    expect(limits.codeRequest('u', 'card-1')).toBe(true);
  });

  it('사용자당 분당 3회(카드가 달라도 합산), 거부된 요청은 횟수를 쓰지 않는다', () => {
    const clock = { now: T0 };
    const limits = createTransportLimits(() => clock.now);
    expect(limits.codeRequest('u', 'c1')).toBe(true);
    clock.now += 5_000;
    expect(limits.codeRequest('u', 'c2')).toBe(true);
    clock.now += 5_000;
    expect(limits.codeRequest('u', 'c3')).toBe(true);
    clock.now += 5_000;
    expect(limits.codeRequest('u', 'c4')).toBe(false); // 분당 3회 초과
    clock.now = T0 + 59_999;
    expect(limits.codeRequest('u', 'c4')).toBe(false);
    clock.now = T0 + 60_000; // 첫 기록이 풀림
    expect(limits.codeRequest('u', 'c4')).toBe(true);
    expect(limits.codeRequest('other-user', 'c1')).toBe(true); // 다른 사용자는 영향 없음
  });

  it('카드 간격에 걸려 거부된 시도는 사용자 횟수도 쓰지 않는다', () => {
    const clock = { now: T0 };
    const limits = createTransportLimits(() => clock.now);
    expect(limits.codeRequest('u', 'c1')).toBe(true);
    for (let i = 0; i < 10; i += 1) expect(limits.codeRequest('u', 'c1')).toBe(false);
    clock.now += 5_000;
    expect(limits.codeRequest('u', 'c2')).toBe(true);
    clock.now += 5_000;
    expect(limits.codeRequest('u', 'c3')).toBe(true); // 3번째(앞의 거부 10건이 횟수를 쓰지 않았다)
  });

  it('감사 소음 제한: 같은 사유는 분당 5줄까지만 남긴다', () => {
    const clock = { now: T0 };
    const limits = createTransportLimits(() => clock.now);
    const results = Array.from({ length: 8 }, () => limits.auditNoise('not-allowed'));
    expect(results).toEqual([true, true, true, true, true, false, false, false]);
    expect(limits.auditNoise('rate-limited')).toBe(true); // 다른 사유는 따로 센다
    clock.now += 60_000;
    expect(limits.auditNoise('not-allowed')).toBe(true);
  });
});
