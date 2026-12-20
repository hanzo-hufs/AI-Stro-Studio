/**
 * TASK-319 REQ-2 (DEC-335 · DEC-409): Computer Use 1-AI 락 · 작업당 1회 허가 · 제어 상태 발행.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ComputerUseGrantState, ComputerUseHolder, ComputerUseStatePayload } from '../../../contracts/ipc-channels';
import { createComputerUseControlGuard } from '../../../src/main/computer-use';

const holder = (sessionId: string, over: Partial<ComputerUseHolder> = {}): ComputerUseHolder => ({
  sessionId, projectId: 'p1', roleKey: 'B-01', dept: '프론트', cli: 'claude', acquiredAt: '2026-12-19T00:00:00.000Z', ...over,
});
const grant = (sessionId: string, over: Partial<ComputerUseGrantState> = {}): ComputerUseGrantState => ({
  sessionId, projectId: 'p1', roleKey: 'B-01', dept: '프론트', cli: 'claude', taskId: 'TASK-1', grantedAt: '2026-12-19T00:00:01.000Z', ...over,
});

function make(estop = false) {
  const state = { estop };
  const states: ComputerUseStatePayload[] = [];
  const guard = createComputerUseControlGuard({ isEstopActive: () => state.estop, onStateChange: (s) => { states.push(s); } });
  return { guard, state, states };
}

describe('1-AI 배타 락 (DEC-409 ②)', () => {
  it('처음에는 비어 있다', () => {
    expect(make().guard.getState()).toEqual({ active: false, holder: null, grant: null });
  });

  it('첫 세션이 락을 얻는다', () => {
    const { guard } = make();
    expect(guard.tryAcquireLock(holder('s1'))).toMatchObject({ acquired: true });
    expect(guard.getState()).toEqual({ active: true, holder: holder('s1'), grant: null });
  });

  it('다른 세션은 거부되고 보유자 정보를 돌려받는다', () => {
    const { guard } = make();
    guard.tryAcquireLock(holder('s1'));
    const result = guard.tryAcquireLock(holder('s2', { cli: 'codex' }));
    expect(result).toEqual({ acquired: false, reason: 'locked-by-other', holder: holder('s1') });
    expect(guard.getState().holder?.sessionId).toBe('s1');
  });

  it('같은 세션의 재진입은 허용하고 lastTool만 갱신한다(acquiredAt 유지)', () => {
    const { guard } = make();
    guard.tryAcquireLock(holder('s1'));
    const result = guard.tryAcquireLock(holder('s1', { acquiredAt: '2030-01-01T00:00:00.000Z', lastTool: 'desktop_click' }));
    expect(result).toMatchObject({ acquired: true });
    expect(guard.getState().holder).toEqual(holder('s1', { lastTool: 'desktop_click' }));
  });

  it('E-STOP이 켜져 있으면 락을 주지 않는다', () => {
    const { guard } = make(true);
    expect(guard.tryAcquireLock(holder('s1'))).toEqual({ acquired: false, reason: 'estop-active' });
    expect(guard.getState().active).toBe(false);
  });

  it('호출자가 넘긴 객체를 나중에 바꿔도 내부 상태는 변하지 않는다', () => {
    const { guard } = make();
    const mutable = { ...holder('s1') } as { -readonly [K in keyof ComputerUseHolder]: ComputerUseHolder[K] };
    guard.tryAcquireLock(mutable);
    mutable.sessionId = 'hijack';
    expect(guard.getState().holder?.sessionId).toBe('s1');
    const snapshot = guard.getState() as { holder: { sessionId: string } };
    try { snapshot.holder.sessionId = 'hijack2'; } catch { /* frozen */ }
    expect(guard.getState().holder?.sessionId).toBe('s1');
  });

  it('세션 ID가 비었거나 문자열이 아니면 거부한다', () => {
    const { guard } = make();
    expect(guard.tryAcquireLock(holder(''))).toMatchObject({ acquired: false, reason: 'invalid-holder' });
    expect(guard.tryAcquireLock({ ...holder('x'), sessionId: 5 as unknown as string })).toMatchObject({ acquired: false, reason: 'invalid-holder' });
    expect(guard.tryAcquireLock(null as unknown as ComputerUseHolder)).toMatchObject({ acquired: false, reason: 'invalid-holder' });
    expect(guard.getState().active).toBe(false);
  });

  it('isEstopActive가 예외를 던지면 E-STOP으로 본다(fail-safe)', () => {
    const guard = createComputerUseControlGuard({ isEstopActive: () => { throw new Error('boom'); }, onStateChange: () => undefined });
    expect(guard.tryAcquireLock(holder('s1'))).toEqual({ acquired: false, reason: 'estop-active' });
    expect(guard.grantOnce(grant('s1'), 'user-click')).toMatchObject({ granted: false, reason: 'estop-active' });
  });
});

describe('작업당 1회 허가 (DEC-409 ③)', () => {
  it('user-click만 허가를 만든다', () => {
    const { guard } = make();
    expect(guard.grantOnce(grant('s1'), 'user-click')).toEqual({ granted: true });
    expect(guard.getState().grant).toEqual(grant('s1'));
  });

  it.each(['proactive-policy', 'head-delegate', 'remote-approval', 'full-access', '', 'USER-CLICK', undefined, null, 1])('origin %j는 거부한다', (origin) => {
    const { guard } = make();
    expect(guard.grantOnce(grant('s1'), origin as never)).toEqual({ granted: false, reason: 'origin-not-user-click' });
    expect(guard.getState().grant).toBeNull();
    expect(guard.canSkipPerToolConfirm('s1')).toBe(false);
  });

  it('E-STOP이 켜져 있으면 거부한다', () => {
    const { guard } = make(true);
    expect(guard.grantOnce(grant('s1'), 'user-click')).toEqual({ granted: false, reason: 'estop-active' });
  });

  it('다른 세션의 기존 허가는 새 허가가 대체한다', () => {
    const { guard } = make();
    guard.grantOnce(grant('s1'), 'user-click');
    guard.grantOnce(grant('s2'), 'user-click');
    expect(guard.getState().grant?.sessionId).toBe('s2');
    expect(guard.canSkipPerToolConfirm('s1')).toBe(false);
  });

  it('세션 ID가 잘못된 허가는 거부한다', () => {
    const { guard } = make();
    expect(guard.grantOnce(grant(''), 'user-click')).toEqual({ granted: false, reason: 'invalid-grant' });
    expect(guard.grantOnce(undefined as never, 'user-click')).toEqual({ granted: false, reason: 'invalid-grant' });
  });

  it('revokeGrant()는 허가만 회수하고 락은 남긴다', () => {
    const { guard } = make();
    guard.tryAcquireLock(holder('s1'));
    guard.grantOnce(grant('s1'), 'user-click');
    expect(guard.revokeGrant()).toBe(true);
    expect(guard.getState()).toEqual({ active: true, holder: holder('s1'), grant: null });
    expect(guard.revokeGrant()).toBe(false);
  });

  it('revokeGrant(sessionId)는 그 세션의 허가만 회수한다', () => {
    const { guard } = make();
    guard.grantOnce(grant('s1'), 'user-click');
    expect(guard.revokeGrant('s2')).toBe(false);
    expect(guard.getState().grant?.sessionId).toBe('s1');
    expect(guard.revokeGrant('s1')).toBe(true);
    expect(guard.getState().grant).toBeNull();
  });
});

describe('canSkipPerToolConfirm', () => {
  it('허가 없음 → false', () => {
    const { guard } = make();
    guard.tryAcquireLock(holder('s1'));
    expect(guard.canSkipPerToolConfirm('s1')).toBe(false);
  });

  it('락 보유 세션의 유효한 허가 → true', () => {
    const { guard } = make();
    guard.tryAcquireLock(holder('s1'));
    guard.grantOnce(grant('s1'), 'user-click');
    expect(guard.canSkipPerToolConfirm('s1')).toBe(true);
  });

  it('락이 비어 있어도 허가가 있으면 true(락은 도구 실행 때 얻는다)', () => {
    const { guard } = make();
    guard.grantOnce(grant('s1'), 'user-click');
    expect(guard.canSkipPerToolConfirm('s1')).toBe(true);
  });

  it('다른 세션이 락을 쥐고 있으면 허가가 있어도 false(1-AI 락 충돌)', () => {
    const { guard } = make();
    guard.tryAcquireLock(holder('s1'));
    guard.grantOnce(grant('s2'), 'user-click');
    expect(guard.canSkipPerToolConfirm('s2')).toBe(false);
    guard.releaseForSession('s1');
    expect(guard.canSkipPerToolConfirm('s2')).toBe(true);
  });

  it('허가를 받지 않은 세션은 false', () => {
    const { guard } = make();
    guard.grantOnce(grant('s1'), 'user-click');
    expect(guard.canSkipPerToolConfirm('s2')).toBe(false);
    expect(guard.canSkipPerToolConfirm('')).toBe(false);
    expect(guard.canSkipPerToolConfirm(undefined as never)).toBe(false);
  });

  it('조회 시점에 E-STOP이 켜져 있으면 false이고 락·허가를 즉시 비운다', () => {
    const { guard, state } = make();
    guard.tryAcquireLock(holder('s1'));
    guard.grantOnce(grant('s1'), 'user-click');
    state.estop = true;
    expect(guard.canSkipPerToolConfirm('s1')).toBe(false);
    state.estop = false; // 꺼져도 되살아나지 않는다
    expect(guard.getState()).toEqual({ active: false, holder: null, grant: null });
    expect(guard.canSkipPerToolConfirm('s1')).toBe(false);
  });
});

describe('자동 회수 (DEC-409)', () => {
  const armed = () => {
    const h = make();
    h.guard.tryAcquireLock(holder('s1'));
    h.guard.grantOnce(grant('s1'), 'user-click');
    h.states.length = 0;
    return h;
  };

  it('releaseForSession: 그 세션의 락과 허가를 모두 즉시 비운다', () => {
    const { guard } = armed();
    guard.releaseForSession('s1');
    expect(guard.getState()).toEqual({ active: false, holder: null, grant: null });
    expect(guard.canSkipPerToolConfirm('s1')).toBe(false);
  });

  it('onTurnFinished: 작업이 끝나면 락과 허가를 모두 비운다', () => {
    const { guard } = armed();
    guard.onTurnFinished('s1');
    expect(guard.getState()).toEqual({ active: false, holder: null, grant: null });
  });

  it('onEstopActivated: 누구의 락·허가든 모두 비운다', () => {
    const { guard } = armed();
    guard.onEstopActivated();
    expect(guard.getState()).toEqual({ active: false, holder: null, grant: null });
  });

  it('다른 세션의 종료는 내 락과 허가에 영향을 주지 않는다', () => {
    const { guard } = armed();
    guard.releaseForSession('s2');
    guard.onTurnFinished('s2');
    expect(guard.getState()).toEqual({ active: true, holder: holder('s1'), grant: grant('s1') });
  });

  it('락은 다른 세션이 쥐고 있어도 허가 주인 세션이 끝나면 허가는 비워진다', () => {
    const { guard } = make();
    guard.tryAcquireLock(holder('s1'));
    guard.grantOnce(grant('s2'), 'user-click');
    guard.onTurnFinished('s2');
    expect(guard.getState()).toEqual({ active: true, holder: holder('s1'), grant: null });
  });

  it('회수 후 같은 세션이 다시 쓰려면 새 user-click 허가가 필요하다', () => {
    const { guard } = armed();
    guard.onTurnFinished('s1');
    expect(guard.tryAcquireLock(holder('s1'))).toMatchObject({ acquired: true });
    expect(guard.canSkipPerToolConfirm('s1')).toBe(false);
  });

  it('빈 문자열·비문자열 세션 ID로 부르면 아무것도 비우지 않는다', () => {
    const { guard } = armed();
    guard.releaseForSession('');
    guard.onTurnFinished(undefined as never);
    expect(guard.getState().active).toBe(true);
    expect(guard.getState().grant).not.toBeNull();
  });
});

describe('상태 변경 콜백 (DEC-335 배너)', () => {
  it('변화가 있을 때마다 새 상태를 한 번씩 발행한다', () => {
    const { guard, states } = make();
    guard.tryAcquireLock(holder('s1'));
    guard.grantOnce(grant('s1'), 'user-click');
    guard.releaseForSession('s1');
    expect(states).toEqual([
      { active: true, holder: holder('s1'), grant: null },
      { active: true, holder: holder('s1'), grant: grant('s1') },
      { active: false, holder: null, grant: null },
    ]);
  });

  it('빈 상태에서 회수·종료 호출은 발행하지 않는다', () => {
    const { guard, states } = make();
    guard.revokeGrant();
    guard.releaseForSession('s1');
    guard.onTurnFinished('s1');
    guard.onEstopActivated();
    expect(states).toEqual([]);
  });

  it('거부된 요청(다른 세션 락·잘못된 origin)과 남의 허가 회수는 발행하지 않는다', () => {
    const { guard, states } = make();
    guard.tryAcquireLock(holder('s1'));
    guard.grantOnce(grant('s1'), 'user-click');
    states.length = 0;
    guard.tryAcquireLock(holder('s2'));
    guard.grantOnce(grant('s2'), 'proactive-policy' as never);
    guard.revokeGrant('nobody');
    expect(states).toEqual([]);
  });

  it('재진입으로 lastTool이 바뀌면 발행하고, 같으면 발행하지 않는다', () => {
    const { guard, states } = make();
    guard.tryAcquireLock(holder('s1'));
    states.length = 0;
    guard.tryAcquireLock(holder('s1', { lastTool: 'desktop_click' }));
    expect(states).toHaveLength(1);
    expect(states[0]?.holder?.lastTool).toBe('desktop_click');
    guard.tryAcquireLock(holder('s1', { lastTool: 'desktop_click' }));
    expect(states).toHaveLength(1);
  });

  it('콜백이 예외를 던져도 가드 상태는 정상이다', () => {
    const onStateChange = vi.fn(() => { throw new Error('renderer gone'); });
    const guard = createComputerUseControlGuard({ isEstopActive: () => false, onStateChange });
    expect(() => guard.tryAcquireLock(holder('s1'))).not.toThrow();
    expect(onStateChange).toHaveBeenCalledTimes(1);
    expect(guard.getState().holder?.sessionId).toBe('s1');
  });

  it('발행된 상태 객체를 바꿔도 내부 상태는 안전하다', () => {
    const { guard, states } = make();
    guard.tryAcquireLock(holder('s1'));
    try { (states[0] as { active: boolean }).active = false; } catch { /* frozen */ }
    expect(guard.getState().active).toBe(true);
  });

  it('onStateChange를 생략해도 동작한다', () => {
    const guard = createComputerUseControlGuard({ isEstopActive: () => false });
    expect(guard.tryAcquireLock(holder('s1'))).toMatchObject({ acquired: true });
  });
});
