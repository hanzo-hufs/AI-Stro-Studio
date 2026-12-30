/**
 * TASK-531 (DEC-581): Skydive형 하이브리드 2단 Computer Use 코어.
 *
 * - 1단 `fast-diff`: 바뀐 프레임만 AI에 보낸다. 조작 직전 오버레이를 띄우고, 사용자가 개입하면 즉시 멈춘다.
 * - 2단 `live-video`: 세션당 최초 1회만 사용자 컨펌을 받는다. E-STOP과 사용자 개입 차단은 항상 우선한다.
 *
 * OS 입력 감시·화면 캡처·영상 전송은 하지 않는다. 시계와 상태 조회는 주입한다.
 */
import { createHash } from 'node:crypto';
import type { ComputerUseGrantOrigin } from './control-guard';
import type { DesktopAction } from './types';

/** 기본값이자 하한이다(최대 2fps). */
export const FAST_DIFF_MIN_INTERVAL_MS = 500;
export const HUMAN_OVERRIDE_GRACE_MS = 150;
export const HUMAN_OVERRIDE_THRESHOLD_PX = 18;
export const ACTION_OVERLAY_TTL_MS = 1500;
export const ACTION_OVERLAY_BUFFER_SIZE = 32;

// ── 1단: 고속 변화 감지 ─────────────────────────────────────────────

export interface FastDiffResult {
  readonly changed: boolean;
  readonly throttled: boolean;
  /** 억제된 호출이면 마지막으로 받아들인 프레임의 해시다. */
  readonly frameHash: string;
  /** 동일 프레임이라 건너뛴 누적 횟수. 간격 억제는 세지 않는다. */
  readonly skippedCount: number;
}

export interface FastDiffCapture {
  capture(frame: Buffer | string, options?: { readonly force?: boolean }): FastDiffResult;
  reset(): void;
}

function frameBytes(frame: Buffer | string): Buffer {
  const bytes = typeof frame === 'string'
    ? Buffer.from(frame.replace(/^data:[^,]*,/, ''), 'base64')
    : frame;
  if (bytes.length === 0) throw new Error('빈 화면 프레임은 비교할 수 없습니다');
  return bytes;
}

export function createFastDiffCapture(
  options: { readonly minIntervalMs?: number; readonly now?: () => number } = {},
): FastDiffCapture {
  const now = options.now ?? Date.now;
  const minIntervalMs = Math.max(FAST_DIFF_MIN_INTERVAL_MS, options.minIntervalMs || 0);
  let last: { readonly hash: string; readonly atMs: number } | null = null;
  let skippedCount = 0;

  return {
    capture(frame, { force = false } = {}) {
      const atMs = now();
      if (last !== null && !force) {
        const elapsed = atMs - last.atMs;
        // 음수는 시계가 뒤로 간 경우다. 억제하면 캡처가 오래 멈추므로 통과시킨다.
        if (elapsed >= 0 && elapsed < minIntervalMs) {
          return { changed: false, throttled: true, frameHash: last.hash, skippedCount };
        }
      }
      const frameHash = createHash('sha256').update(frameBytes(frame)).digest('hex');
      const changed = frameHash !== last?.hash;
      if (!changed) skippedCount += 1;
      last = { hash: frameHash, atMs };
      return { changed, throttled: false, frameHash, skippedCount };
    },
    reset() {
      last = null;
      skippedCount = 0;
    },
  };
}

// ── 사용자 개입 즉시 양보 ───────────────────────────────────────────

export interface HumanOverrideEvent {
  readonly reason: 'mouse-move' | 'keyboard';
  readonly atMs: number;
  readonly deltaPx: number;
}

export type HumanOverrideCheck =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'human-override' };

export interface HumanOverrideWatcher {
  /** AI가 커서를 옮기기 직전에 목표 위치를 등록한다. */
  recordAiCursor(x: number, y: number, atMs?: number): void;
  /** 실제 커서 위치를 관측할 때마다 호출한다. */
  observeCursor(x: number, y: number, atMs?: number): void;
  /** 사용자의 실제 키 입력만 전달한다. AI가 주입한 키는 호출자가 걸러야 한다. */
  observeUserKeyInput(atMs?: number): void;
  isTriggered(): boolean;
  assertCanProceed(): HumanOverrideCheck;
  acknowledgeAndResume(): void;
}

export interface HumanOverrideWatcherOptions {
  readonly thresholdPx?: number;
  readonly graceMs?: number;
  readonly now?: () => number;
  /** 개입 1건당 한 번 호출한다. 예외는 무시한다. */
  readonly onOverride?: (event: HumanOverrideEvent) => void;
}

export function createHumanOverrideWatcher(options: HumanOverrideWatcherOptions = {}): HumanOverrideWatcher {
  const now = options.now ?? Date.now;
  const thresholdPx = options.thresholdPx ?? HUMAN_OVERRIDE_THRESHOLD_PX;
  const graceMs = options.graceMs ?? HUMAN_OVERRIDE_GRACE_MS;
  let expected: { readonly x: number; readonly y: number } | null = null;
  let aiMovedAtMs: number | null = null;
  let overrideTriggered = false;

  const trigger = (event: HumanOverrideEvent): void => {
    if (overrideTriggered) return;
    overrideTriggered = true;
    try { options.onOverride?.(event); } catch { /* 화면 신호 실패가 중단을 풀지 않는다 */ }
  };

  return {
    recordAiCursor(x, y, atMs = now()) {
      expected = { x, y };
      aiMovedAtMs = atMs;
    },
    observeCursor(x, y, atMs = now()) {
      if (expected === null) {
        expected = { x, y };
        return;
      }
      if (aiMovedAtMs !== null) {
        const elapsed = atMs - aiMovedAtMs;
        if (elapsed >= 0 && elapsed <= graceMs) return;
      }
      const deltaPx = Math.hypot(x - expected.x, y - expected.y);
      // NaN이면 비교가 거짓이 되어 중단 쪽으로 간다(fail-closed).
      if (deltaPx < thresholdPx) return;
      trigger({ reason: 'mouse-move', atMs, deltaPx });
    },
    observeUserKeyInput(atMs = now()) {
      trigger({ reason: 'keyboard', atMs, deltaPx: 0 });
    },
    isTriggered: () => overrideTriggered,
    assertCanProceed: () => (overrideTriggered ? { allowed: false, reason: 'human-override' } : { allowed: true }),
    acknowledgeAndResume() {
      overrideTriggered = false;
      // 커서는 사용자가 옮긴 곳에 있다. 옛 기준을 남기면 재개 직후 다시 멈춘다.
      expected = null;
      aiMovedAtMs = null;
    },
  };
}

// ── 조작 예정 오버레이 ──────────────────────────────────────────────

export type OverlayPreviewAction = Extract<
  DesktopAction,
  { name: 'desktop_click' | 'desktop_scroll' | 'desktop_type' | 'desktop_key' }
>;

export type SkydiveOverlayInput = Exclude<OverlayPreviewAction, { name: 'desktop_type' }> | {
  readonly name: 'desktop_type';
  readonly textLength: number;
  readonly label: string;
};

export interface ActionOverlayEvent {
  readonly id: string;
  readonly kind: 'click' | 'scroll' | 'type' | 'key';
  readonly x?: number;
  readonly y?: number;
  readonly label: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export interface ActionOverlayChannel {
  emitActionPreview(action: OverlayPreviewAction | SkydiveOverlayInput, ttlMs?: number): ActionOverlayEvent;
  subscribe(listener: (event: ActionOverlayEvent) => void): () => void;
  /** 오래된 순서로 최대 32건. */
  getRecent(): readonly ActionOverlayEvent[];
  clear(): void;
}

const BUTTON_LABEL = { left: '왼쪽', right: '오른쪽', middle: '가운데' } as const;

function describeAction(action: OverlayPreviewAction | SkydiveOverlayInput): Pick<ActionOverlayEvent, 'kind' | 'x' | 'y' | 'label'> {
  switch (action.name) {
    case 'desktop_click':
      return {
        kind: 'click', x: action.x, y: action.y,
        label: `${BUTTON_LABEL[action.button]} ${action.doubleClick ? '더블클릭' : '클릭'}`,
      };
    case 'desktop_scroll':
      return { kind: 'scroll', x: action.x, y: action.y, label: '스크롤' };
    case 'desktop_type':
      // 비밀번호일 수 있으므로 원문을 이벤트에 넣지 않는다.
      return { kind: 'type', label: `텍스트 입력 (${'textLength' in action ? action.textLength : Array.from(action.text).length}자)` };
    case 'desktop_key':
      return { kind: 'key', label: `키 입력 (${action.key})` };
  }
}

export function createActionOverlayChannel(options: { readonly now?: () => number } = {}): ActionOverlayChannel {
  const now = options.now ?? Date.now;
  const listeners = new Set<(event: ActionOverlayEvent) => void>();
  let recent: readonly ActionOverlayEvent[] = [];
  let sequence = 0;

  return {
    emitActionPreview(action, ttlMs = ACTION_OVERLAY_TTL_MS) {
      const createdAtMs = now();
      sequence += 1;
      const event: ActionOverlayEvent = Object.freeze({
        id: `overlay-${sequence}`, ...describeAction(action), createdAtMs, expiresAtMs: createdAtMs + ttlMs,
      });
      recent = [...recent, event].slice(-ACTION_OVERLAY_BUFFER_SIZE);
      for (const listener of listeners) {
        try { listener(event); } catch { /* 구독자 하나의 실패가 나머지를 막지 않는다 */ }
      }
      return event;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getRecent: () => recent,
    clear() { recent = []; },
  };
}

// ── 2단: 모드 결정 ──────────────────────────────────────────────────

export type ComputerUseModePolicy = 'diff-only' | 'auto-hybrid' | 'always-live';
export type ComputerUseActiveMode = 'fast-diff' | 'live-video';
export type LiveVideoProvider = 'gemini-live-proactive' | 'openai-realtime';

export function resolveLiveComputerUseProvider(env: NodeJS.ProcessEnv): LiveVideoProvider | null {
  if ((env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim()) && env.AISTRO_GEMINI_LIVE_MODEL?.trim()) {
    return 'gemini-live-proactive';
  }
  if (env.OPENAI_API_KEY?.trim() && env.AISTRO_OPENAI_REALTIME_MODEL?.trim()) return 'openai-realtime';
  return null;
}

export interface ComputerUseModeRequest {
  readonly userPolicy: ComputerUseModePolicy;
  readonly headRequestedLive: boolean;
  readonly liveProvider: LiveVideoProvider | null;
}

export type ComputerUseModeDecision =
  | {
    readonly mode: 'fast-diff';
    readonly reason: 'policy-diff-only' | 'live-provider-unavailable' | 'auto-hybrid-default';
    readonly requiresInitialConfirm: false;
  }
  | {
    readonly mode: 'live-video';
    readonly provider: LiveVideoProvider;
    readonly reason: 'policy-always-live' | 'head-requested-live';
    readonly requiresInitialConfirm: true;
  };

export function resolveInitialComputerUseMode(request: ComputerUseModeRequest): ComputerUseModeDecision {
  const { userPolicy, headRequestedLive, liveProvider } = request;
  if (userPolicy === 'diff-only') {
    return { mode: 'fast-diff', reason: 'policy-diff-only', requiresInitialConfirm: false };
  }
  if (userPolicy !== 'always-live' && !headRequestedLive) {
    return { mode: 'fast-diff', reason: 'auto-hybrid-default', requiresInitialConfirm: false };
  }
  if (liveProvider === null) {
    return { mode: 'fast-diff', reason: 'live-provider-unavailable', requiresInitialConfirm: false };
  }
  return {
    mode: 'live-video',
    provider: liveProvider,
    reason: userPolicy === 'always-live' ? 'policy-always-live' : 'head-requested-live',
    requiresInitialConfirm: true,
  };
}

// ── 2단: 최초 1회 컨펌 세션 ─────────────────────────────────────────

export type SkydiveSessionStatus = 'active-fast-diff' | 'awaiting-initial-confirm' | 'active-live' | 'stopped';

export interface SkydiveSessionState {
  readonly status: SkydiveSessionStatus;
  readonly mode: ComputerUseActiveMode;
  readonly provider: LiveVideoProvider | null;
  readonly initialDecision: ComputerUseModeDecision;
}

export type SkydiveActionCheck =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'estop' | 'human-override' | 'stopped' | 'awaiting-initial-confirm' };

export type SkydiveTransitionResult =
  | { readonly ok: true }
  | {
    readonly ok: false;
    readonly reason: 'invalid-origin' | 'stopped' | 'estop' | 'not-awaiting-confirm' | 'policy-diff-only' | 'live-provider-unavailable';
  };

export interface SkydiveSessionDeps extends ComputerUseModeRequest {
  /** 예외가 나면 E-STOP으로 본다. */
  readonly isEstopActive: () => boolean;
  /** 예외가 나면 사용자 개입으로 본다. */
  readonly humanOverride: Pick<HumanOverrideWatcher, 'isTriggered'>;
}

export interface SkydiveSessionController {
  getState(): SkydiveSessionState;
  needsConfirm(): boolean;
  confirmLiveOnce(origin: ComputerUseGrantOrigin): SkydiveTransitionResult;
  switchMode(mode: ComputerUseActiveMode, origin: ComputerUseGrantOrigin): SkydiveTransitionResult;
  /** 모든 조작 직전에 호출한다. */
  canExecuteAction(): SkydiveActionCheck;
  /** 세션을 끝낸다. 되돌릴 수 없으며 새 세션은 다시 컨펌을 받는다. */
  stop(): void;
}

export function createSkydiveSessionController(deps: SkydiveSessionDeps): SkydiveSessionController {
  const { userPolicy, liveProvider } = deps;
  const initialDecision = resolveInitialComputerUseMode(deps);
  let mode: ComputerUseActiveMode = initialDecision.mode;
  let liveConfirmed = false;
  let stopped = false;

  const estopActive = (): boolean => {
    try { return deps.isEstopActive() === true; } catch { return true; }
  };
  const humanOverrideActive = (): boolean => {
    try { return deps.humanOverride.isTriggered(); } catch { return true; }
  };
  const isUserOrigin = (origin: unknown): boolean => origin === 'user-click' || origin === 'remote-totp';
  const needsConfirm = (): boolean => !stopped && mode === 'live-video' && !liveConfirmed;
  const status = (): SkydiveSessionStatus => {
    if (stopped) return 'stopped';
    if (mode === 'fast-diff') return 'active-fast-diff';
    return liveConfirmed ? 'active-live' : 'awaiting-initial-confirm';
  };

  return {
    getState: () => ({
      status: status(), mode, provider: mode === 'live-video' ? liveProvider : null, initialDecision,
    }),
    needsConfirm,
    confirmLiveOnce(origin) {
      if (!isUserOrigin(origin)) return { ok: false, reason: 'invalid-origin' };
      if (stopped) return { ok: false, reason: 'stopped' };
      if (estopActive()) return { ok: false, reason: 'estop' };
      if (!needsConfirm()) return { ok: false, reason: 'not-awaiting-confirm' };
      liveConfirmed = true;
      return { ok: true };
    },
    switchMode(nextMode, origin) {
      if (!isUserOrigin(origin)) return { ok: false, reason: 'invalid-origin' };
      if (stopped) return { ok: false, reason: 'stopped' };
      if (nextMode === 'live-video') {
        if (userPolicy === 'diff-only') return { ok: false, reason: 'policy-diff-only' };
        if (liveProvider === null) return { ok: false, reason: 'live-provider-unavailable' };
        if (estopActive()) return { ok: false, reason: 'estop' };
      }
      mode = nextMode;
      return { ok: true };
    },
    canExecuteAction() {
      if (estopActive()) return { allowed: false, reason: 'estop' };
      if (humanOverrideActive()) return { allowed: false, reason: 'human-override' };
      if (stopped) return { allowed: false, reason: 'stopped' };
      if (needsConfirm()) return { allowed: false, reason: 'awaiting-initial-confirm' };
      return { allowed: true };
    },
    stop() {
      stopped = true;
    },
  };
}
