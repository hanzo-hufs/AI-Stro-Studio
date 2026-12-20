import type { AwayModeSettings } from '../../../contracts/ipc-channels';

export type IdleState = 'active' | 'idle' | 'locked' | 'unknown';

export interface AwayPowerMonitor {
  onLockScreen(listener: () => void): () => void;
  onUnlockScreen(listener: () => void): () => void;
  onLidClose?(listener: () => void): () => void;
  onLidOpen?(listener: () => void): () => void;
  getSystemIdleState(thresholdSeconds: number): IdleState;
}

export type AwayTransition = (current: AwayModeSettings | undefined) => AwayModeSettings | undefined;

export function createAwayMonitor(deps: {
  readonly now: () => number;
  readonly power?: AwayPowerMonitor;
  readonly schedule: (task: () => void, delayMs: number) => () => void;
  readonly commit: (transition: AwayTransition) => Promise<void>;
  readonly onError?: (error: unknown) => void;
  readonly onReturn?: (settings: AwayModeSettings) => void;
}) {
  let state: AwayModeSettings | undefined;
  let locked: boolean | undefined;
  let disposed = false;
  let activation = Promise.resolve();
  let cancelPoll: (() => void) | undefined;
  let cancelExpiry: (() => void) | undefined;
  const unsubscribe: (() => void)[] = [];

  const stamp = () => new Date(deps.now()).toISOString();
  const run = (transition: AwayTransition) => {
    if (disposed) return;
    void deps.commit(current => disposed ? undefined : transition(current)).catch(error => deps.onError?.(error));
  };

  function activate(source: 'system-lock' | 'lid-close'): void {
    const option = source === 'system-lock' ? 'autoOnScreenLock' : 'autoOnLidClose';
    activation = activation.then(() => deps.commit(current => {
      if (disposed || current?.active || current?.[option] === false) return undefined;
      return { ...current, active: true, source, expiresAt: null, updatedAt: stamp() };
    })).catch(error => deps.onError?.(error));
  }

  function signalReturn(): void {
    void activation.then(() => {
      if (!disposed && state?.active && state.source !== 'manual') deps.onReturn?.(state);
    }).catch(error => deps.onError?.(error));
  }

  function setLocked(value: boolean, explicit = false): void {
    if (locked === value) return;
    const wasLocked = locked === true;
    locked = value;
    if (value) activate('system-lock');
    else if (wasLocked || explicit) signalReturn();
  }

  function poll(): void {
    if (disposed || !deps.power) return;
    let idleState: IdleState = 'unknown';
    try { idleState = deps.power.getSystemIdleState(60); } catch (error) { deps.onError?.(error); }
    if (idleState === 'locked') setLocked(true);
    else if (idleState === 'active' && locked === true) setLocked(false);
    if (!disposed) cancelPoll = deps.schedule(poll, 5_000);
  }

  function sync(next: AwayModeSettings | undefined): void {
    if (disposed) return;
    state = next;
    cancelExpiry?.();
    cancelExpiry = undefined;
    if (next?.active !== true || next.source !== 'manual' || next.expiresAt === null) return;
    const deadline = Date.parse(next.expiresAt);
    if (!Number.isFinite(deadline)) return;
    cancelExpiry = deps.schedule(() => {
      if (deps.now() < deadline) { sync(state); return; }
      run(current => {
        if (current?.active !== true || current.source !== 'manual' || current.expiresAt !== next.expiresAt || current.updatedAt !== next.updatedAt) return undefined;
        return { ...current, active: false, expiresAt: null, updatedAt: stamp() };
      });
    }, Math.min(2_147_483_647, Math.max(0, deadline - deps.now())));
  }

  return {
    start(initial: AwayModeSettings | undefined): void {
      sync(initial);
      if (!deps.power || disposed || unsubscribe.length > 0) return;
      unsubscribe.push(deps.power.onLockScreen(() => setLocked(true)), deps.power.onUnlockScreen(() => setLocked(false, true)));
      const close = deps.power.onLidClose?.(() => activate('lid-close'));
      const open = deps.power.onLidOpen?.(signalReturn);
      if (close !== undefined) unsubscribe.push(close);
      if (open !== undefined) unsubscribe.push(open);
      poll();
    },
    sync,
    dispose(): void {
      disposed = true;
      cancelPoll?.();
      cancelExpiry?.();
      for (const off of unsubscribe.splice(0)) {
        try { off(); } catch (error) { deps.onError?.(error); }
      }
    },
  };
}
