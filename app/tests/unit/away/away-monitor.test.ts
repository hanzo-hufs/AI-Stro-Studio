import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AwayModeSettings } from '../../../contracts/ipc-channels';
import { createAwayMonitor, type IdleState } from '../../../src/main/away/away-monitor';

const at = Date.parse('2026-12-17T10:00:00Z');
const manual = (overrides: Partial<AwayModeSettings> = {}): AwayModeSettings => ({
  active: false, source: 'manual', expiresAt: null, updatedAt: new Date(at).toISOString(), ...overrides,
});

function setup(initial = manual()) {
  let state = initial;
  let screen: IdleState = 'active';
  const lock = new Set<() => void>();
  const unlock = new Set<() => void>();
  const close = new Set<() => void>();
  const open = new Set<() => void>();
  const read = vi.fn(() => screen);
  const changes: AwayModeSettings[] = [];
  const onReturn = vi.fn();
  const monitor = createAwayMonitor({
    now: Date.now,
    power: {
      onLockScreen: fn => { lock.add(fn); return () => { lock.delete(fn); }; },
      onUnlockScreen: fn => { unlock.add(fn); return () => { unlock.delete(fn); }; },
      onLidClose: fn => { close.add(fn); return () => { close.delete(fn); }; },
      onLidOpen: fn => { open.add(fn); return () => { open.delete(fn); }; },
      getSystemIdleState: read,
    },
    schedule: (task, ms) => { const timer = setTimeout(task, ms); return () => clearTimeout(timer); },
    onReturn,
    commit: async transition => {
      // 실제 저장은 비동기이고, 결정은 현재 저장 상태를 기준으로 한다.
      await Promise.resolve();
      const next = transition(state);
      if (next) { changes.push(next); state = next; monitor.sync(next); }
    },
  });
  monitor.start(state);
  return { monitor, lock, unlock, close, open, read, changes, onReturn, state: () => state,
    sync: (next: AwayModeSettings) => { state = next; monitor.sync(next); },
    screen: (next: IdleState) => { screen = next; } };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('자리비움 감시', () => {
  it('화면 잠금에서 자동 진입하고 잠금 해제 후에도 유지하며 복귀 신호를 보낸다', async () => {
    const h = setup();
    h.lock.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state()).toEqual({ ...manual(), active: true, source: 'system-lock' });
    h.unlock.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state()).toMatchObject({ active: true, source: 'system-lock', expiresAt: null });
    expect(h.changes).toHaveLength(1);
    expect(h.onReturn).toHaveBeenCalledExactlyOnceWith(h.state());
    h.monitor.dispose();
    expect(h.lock.size + h.unlock.size + h.close.size + h.open.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('5초마다 잠금을 읽고 locked → active 전이에서 복귀 신호 한 번을 보내되 유지한다', async () => {
    const h = setup();
    h.screen('locked');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.state().active).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.read).toHaveBeenLastCalledWith(60);
    expect(h.state()).toMatchObject({ active: true, source: 'system-lock' });
    h.screen('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.state().active).toBe(true);
    h.screen('active');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.state().active).toBe(true);
    expect(h.onReturn).toHaveBeenCalledTimes(1);
  });

  it('무기한 수동 설정은 잠금·복귀·지나간 시간에도 유지한다', async () => {
    const h = setup(manual({ active: true }));
    h.lock.forEach(listener => listener());
    h.unlock.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.state()).toMatchObject({ active: true, source: 'manual', expiresAt: null });
    expect(h.changes).toEqual([]);
  });

  it('수동 종료 시각이 지나면 한 번 해제한다', async () => {
    const h = setup(manual({ active: true, expiresAt: new Date(at + 30_000).toISOString() }));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.state().active).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.state()).toMatchObject({ active: false, source: 'manual', expiresAt: null });
    expect(h.changes).toHaveLength(1);
  });

  it('자동 감지 꺼짐은 잠금 이벤트와 폴링을 모두 무시한다', async () => {
    const h = setup(manual({ autoOnScreenLock: false }));
    h.screen('locked');
    h.lock.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.state().active).toBe(false);
    expect(h.changes).toEqual([]);
  });

  it('잠금 직후 해제돼도 저장된 자동 모드를 유지하고 복귀를 알린다', async () => {
    const h = setup();
    h.lock.forEach(listener => listener());
    h.unlock.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state()).toMatchObject({ active: true, source: 'system-lock' });
    expect(h.onReturn).toHaveBeenCalledTimes(1);
  });

  it('dispose 뒤에는 뒤늦은 저장과 신호가 발생하지 않는다', async () => {
    const h = setup();
    h.lock.forEach(listener => listener());
    h.monitor.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.changes).toEqual([]);
    expect(h.lock.size + h.unlock.size + vi.getTimerCount()).toBe(0);
  });

  it('옛 설정에서도 덮개 닫힘으로 켜지고, 열림 뒤 수동으로 끌 때까지 유지한다', async () => {
    const h = setup(manual({ autoOnScreenLock: false }));
    h.close.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state()).toMatchObject({ active: true, source: 'lid-close', expiresAt: null, autoOnScreenLock: false });
    h.open.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state().active).toBe(true);
    expect(h.onReturn).toHaveBeenCalledExactlyOnceWith(h.state());
    h.sync(manual());
    expect(h.state().active).toBe(false);
  });

  it('덮개 자동 감지 비활성 또는 이미 활성화된 상태에서는 덮개 닫힘을 무시한다', async () => {
    for (const initial of [manual({ autoOnLidClose: false }), manual({ active: true }),
      manual({ active: true, source: 'system-lock' })]) {
      const h = setup(initial);
      h.close.forEach(listener => listener());
      await vi.advanceTimersByTimeAsync(0);
      expect(h.state()).toEqual(initial);
      expect(h.changes).toEqual([]);
      h.monitor.dispose();
    }
  });

  it.each(['system-lock', 'lid-close'] as const)('재시작한 자동 상태와 옛 만료값을 유지한다 (%s)', async source => {
    const h = setup(manual({ active: true, source, expiresAt: new Date(at + 100).toISOString() }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.state()).toMatchObject({ active: true, source });
    expect(h.onReturn).not.toHaveBeenCalled();
  });
});
