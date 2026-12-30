/** TASK-531 (DEC-581): Skydive형 하이브리드 2단 Computer Use 코어. */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import * as computerUse from '../../src/main/computer-use';
import {
  createActionOverlayChannel,
  createFastDiffCapture,
  createHumanOverrideWatcher,
  createSkydiveSessionController,
  resolveInitialComputerUseMode,
  type ActionOverlayEvent,
  type ComputerUseModePolicy,
  type HumanOverrideEvent,
  type LiveVideoProvider,
  type SkydiveSessionDeps,
} from '../../src/main/computer-use/skydive-hybrid';

const frameA = Buffer.from('frame-a');
const frameB = Buffer.from('frame-b');
const sha = (value: Buffer): string => createHash('sha256').update(value).digest('hex');

describe('REQ-1 createFastDiffCapture', () => {
  it('첫 프레임은 변경으로 보고 SHA-256 해시를 돌려준다', () => {
    const capture = createFastDiffCapture({ now: () => 0 });
    expect(capture.capture(frameA)).toEqual({ changed: true, throttled: false, frameHash: sha(frameA), skippedCount: 0 });
  });

  it('동일 프레임은 건너뛰고 누적 횟수를 센다', () => {
    let now = 0;
    const capture = createFastDiffCapture({ now: () => now });
    capture.capture(frameA);
    now = 500;
    expect(capture.capture(frameA)).toEqual({ changed: false, throttled: false, frameHash: sha(frameA), skippedCount: 1 });
    now = 1000;
    expect(capture.capture(frameA).skippedCount).toBe(2);
    now = 1500;
    expect(capture.capture(frameB)).toEqual({ changed: true, throttled: false, frameHash: sha(frameB), skippedCount: 2 });
  });

  it('같은 그림이면 Buffer·base64·data URL 표현이 달라도 동일 프레임이다', () => {
    const capture = createFastDiffCapture({ now: () => 0 });
    const base64 = frameA.toString('base64');
    capture.capture(frameA);
    expect(capture.capture(base64, { force: true }).changed).toBe(false);
    expect(capture.capture(`data:image/png;base64,${base64}`, { force: true }).changed).toBe(false);
  });

  it('간격 안의 호출은 억제하고, 억제된 변경은 다음 캡처에서 놓치지 않는다', () => {
    let now = 0;
    const capture = createFastDiffCapture({ now: () => now });
    capture.capture(frameA);
    now = 499;
    expect(capture.capture(frameB)).toEqual({ changed: false, throttled: true, frameHash: sha(frameA), skippedCount: 0 });
    now = 500;
    expect(capture.capture(frameB)).toMatchObject({ changed: true, throttled: false });
  });

  it('force는 간격만 우회하고 동일 프레임 판정은 유지한다', () => {
    const capture = createFastDiffCapture({ now: () => 0 });
    capture.capture(frameA);
    expect(capture.capture(frameB, { force: true })).toMatchObject({ changed: true, throttled: false });
    expect(capture.capture(frameB, { force: true })).toMatchObject({ changed: false, throttled: false, skippedCount: 1 });
  });

  it.each([0, 100, Number.NaN])('minIntervalMs=%s이어도 2fps 상한을 지킨다', (minIntervalMs) => {
    let now = 0;
    const capture = createFastDiffCapture({ minIntervalMs, now: () => now });
    capture.capture(frameA);
    now = 499;
    expect(capture.capture(frameB).throttled).toBe(true);
  });

  it('더 긴 minIntervalMs는 그대로 적용한다', () => {
    let now = 0;
    const capture = createFastDiffCapture({ minIntervalMs: 2000, now: () => now });
    capture.capture(frameA);
    now = 1999;
    expect(capture.capture(frameB).throttled).toBe(true);
    now = 2000;
    expect(capture.capture(frameB).throttled).toBe(false);
  });

  it('시계가 뒤로 가도 캡처가 멈추지 않는다', () => {
    let now = 10_000;
    const capture = createFastDiffCapture({ now: () => now });
    capture.capture(frameA);
    now = 0;
    expect(capture.capture(frameB).throttled).toBe(false);
  });

  it('reset은 해시·카운터·간격을 초기화한다', () => {
    const capture = createFastDiffCapture({ now: () => 0 });
    capture.capture(frameA);
    capture.capture(frameA, { force: true });
    capture.reset();
    expect(capture.capture(frameA)).toEqual({ changed: true, throttled: false, frameHash: sha(frameA), skippedCount: 0 });
  });

  it.each(['', 'data:image/png;base64,', Buffer.alloc(0)])('빈 프레임은 거부한다', (frame) => {
    expect(() => createFastDiffCapture().capture(frame)).toThrow('빈 화면 프레임');
  });
});

describe('REQ-1 createHumanOverrideWatcher', () => {
  const setup = () => {
    const events: HumanOverrideEvent[] = [];
    return { events, watcher: createHumanOverrideWatcher({ onOverride: (event) => events.push(event) }) };
  };

  it('유예 창 밖에서 18px 이상 움직이면 즉시 중단한다', () => {
    const { events, watcher } = setup();
    watcher.recordAiCursor(100, 100, 1000);
    watcher.observeCursor(118, 100, 1151);
    expect(watcher.isTriggered()).toBe(true);
    expect(watcher.assertCanProceed()).toEqual({ allowed: false, reason: 'human-override' });
    expect(events).toEqual([{ reason: 'mouse-move', atMs: 1151, deltaPx: 18 }]);
  });

  it('18px 미만의 떨림은 무시한다', () => {
    const { watcher } = setup();
    watcher.recordAiCursor(100, 100, 1000);
    watcher.observeCursor(117, 100, 2000);
    expect(watcher.assertCanProceed()).toEqual({ allowed: true });
  });

  it('유예 창 안의 AI 커서 자체 이동은 오탐하지 않는다', () => {
    const { events, watcher } = setup();
    watcher.recordAiCursor(500, 500, 1000);
    watcher.observeCursor(10, 10, 1010);
    watcher.observeCursor(300, 300, 1150);
    watcher.observeCursor(500, 500, 1300);
    expect(watcher.isTriggered()).toBe(false);
    expect(events).toEqual([]);
  });

  it('유예 창 안에서 시작한 사용자 이동도 창이 끝나면 잡는다', () => {
    const { watcher } = setup();
    watcher.recordAiCursor(500, 500, 1000);
    watcher.observeCursor(600, 500, 1100);
    expect(watcher.isTriggered()).toBe(false);
    watcher.observeCursor(600, 500, 1200);
    expect(watcher.isTriggered()).toBe(true);
  });

  it('AI 커서 등록 전에는 첫 관측 위치를 기준으로 누적 이동을 잡는다', () => {
    const { watcher } = setup();
    watcher.observeCursor(0, 0, 0);
    watcher.observeCursor(10, 0, 100);
    expect(watcher.isTriggered()).toBe(false);
    watcher.observeCursor(20, 0, 200);
    expect(watcher.isTriggered()).toBe(true);
  });

  it('키보드 입력은 유예 창 안이라도 즉시 중단한다', () => {
    const { events, watcher } = setup();
    watcher.recordAiCursor(0, 0, 1000);
    watcher.observeUserKeyInput(1001);
    expect(watcher.assertCanProceed()).toEqual({ allowed: false, reason: 'human-override' });
    expect(events).toEqual([{ reason: 'keyboard', atMs: 1001, deltaPx: 0 }]);
  });

  it('콜백은 재개 전까지 1회만 부르고, 새 AI 커서 등록으로 풀리지 않는다', () => {
    const { events, watcher } = setup();
    watcher.observeUserKeyInput(1);
    watcher.observeUserKeyInput(2);
    watcher.recordAiCursor(0, 0, 3);
    watcher.observeCursor(900, 900, 1000);
    expect(events).toHaveLength(1);
    expect(watcher.isTriggered()).toBe(true);
  });

  it('재개하면 사용자가 옮긴 위치를 새 기준으로 삼고 다시 감시한다', () => {
    const { events, watcher } = setup();
    watcher.recordAiCursor(0, 0, 0);
    watcher.observeCursor(500, 0, 1000);
    watcher.acknowledgeAndResume();
    expect(watcher.assertCanProceed()).toEqual({ allowed: true });
    watcher.observeCursor(500, 0, 1100);
    expect(watcher.isTriggered()).toBe(false);
    watcher.observeCursor(550, 0, 1200);
    expect(watcher.isTriggered()).toBe(true);
    expect(events).toHaveLength(2);
  });

  it('읽을 수 없는 좌표와 콜백 예외에도 중단 상태를 유지한다', () => {
    const watcher = createHumanOverrideWatcher({ onOverride: () => { throw new Error('ui'); } });
    watcher.recordAiCursor(0, 0, 0);
    expect(() => watcher.observeCursor(Number.NaN, 0, 1000)).not.toThrow();
    expect(watcher.isTriggered()).toBe(true);
  });

  it('임계값·유예 창을 바꿀 수 있고 시각을 생략하면 주입 시계를 쓴다', () => {
    let now = 0;
    const watcher = createHumanOverrideWatcher({ thresholdPx: 5, graceMs: 10, now: () => now });
    watcher.recordAiCursor(0, 0);
    now = 11;
    watcher.observeCursor(3, 4);
    expect(watcher.isTriggered()).toBe(true);
  });
});

describe('REQ-1 createActionOverlayChannel', () => {
  it('클릭 예정 위치를 구독자에게 보내고 구독 해지를 지원한다', () => {
    const channel = createActionOverlayChannel({ now: () => 1000 });
    const seen: ActionOverlayEvent[] = [];
    const unsubscribe = channel.subscribe((event) => seen.push(event));
    const event = channel.emitActionPreview({ name: 'desktop_click', x: 10, y: 20, button: 'left', doubleClick: false }, 700);
    expect(event).toMatchObject({ kind: 'click', x: 10, y: 20, createdAtMs: 1000, expiresAtMs: 1700 });
    expect(seen).toEqual([event]);
    unsubscribe();
    channel.emitActionPreview({ name: 'desktop_key', key: 'Enter' });
    expect(seen).toHaveLength(1);
  });

  it('스크롤은 좌표를, 키는 키 이름을 담는다', () => {
    const channel = createActionOverlayChannel();
    expect(channel.emitActionPreview({ name: 'desktop_scroll', x: 1, y: 2, deltaY: -120 })).toMatchObject({ kind: 'scroll', x: 1, y: 2 });
    const key = channel.emitActionPreview({ name: 'desktop_key', key: 'Ctrl+V' });
    expect(key).toMatchObject({ kind: 'key', label: '키 입력 (Ctrl+V)' });
    expect(key).not.toHaveProperty('x');
  });

  it('텍스트 입력은 원문 없이 글자 수만 담는다', () => {
    const channel = createActionOverlayChannel();
    const seen: ActionOverlayEvent[] = [];
    channel.subscribe((event) => seen.push(event));
    const secret = 'hunter2-비밀🔑';
    const event = channel.emitActionPreview({ name: 'desktop_type', text: secret });
    expect(event).toMatchObject({ kind: 'type', label: '텍스트 입력 (11자)' });
    const published = JSON.stringify([event, seen, channel.getRecent()]);
    expect(published).not.toContain('hunter2');
    expect(published).not.toContain('비밀');
  });

  it('최근 32건만 보관하고 id는 겹치지 않는다', () => {
    const channel = createActionOverlayChannel();
    const events = Array.from({ length: 40 }, () => channel.emitActionPreview({ name: 'desktop_key', key: 'Tab' }));
    expect(channel.getRecent()).toEqual(events.slice(-32));
    expect(new Set(events.map(({ id }) => id)).size).toBe(40);
  });

  it('구독자 하나가 실패해도 나머지는 받는다', () => {
    const channel = createActionOverlayChannel();
    const ok = vi.fn();
    channel.subscribe(() => { throw new Error('ui'); });
    channel.subscribe(ok);
    channel.emitActionPreview({ name: 'desktop_key', key: 'Tab' });
    expect(ok).toHaveBeenCalledTimes(1);
  });
});

describe('REQ-2 resolveInitialComputerUseMode', () => {
  const G: LiveVideoProvider = 'gemini-live-proactive';
  const O: LiveVideoProvider = 'openai-realtime';
  const fast = (reason: string) => ({ mode: 'fast-diff', reason, requiresInitialConfirm: false });
  const live = (provider: LiveVideoProvider, reason: string) => ({ mode: 'live-video', provider, reason, requiresInitialConfirm: true });

  it.each<[ComputerUseModePolicy, boolean, LiveVideoProvider | null, object]>([
    ['diff-only', false, null, fast('policy-diff-only')],
    ['diff-only', true, null, fast('policy-diff-only')],
    ['diff-only', false, G, fast('policy-diff-only')],
    ['diff-only', true, G, fast('policy-diff-only')],
    ['diff-only', false, O, fast('policy-diff-only')],
    ['diff-only', true, O, fast('policy-diff-only')],
    ['auto-hybrid', false, O, fast('auto-hybrid-default')],
    ['always-live', false, O, live(O, 'policy-always-live')],
    ['always-live', true, G, live(G, 'policy-always-live')],
    ['always-live', false, G, live(G, 'policy-always-live')],
    ['always-live', true, O, live(O, 'policy-always-live')],
    ['always-live', false, null, fast('live-provider-unavailable')],
    ['always-live', true, null, fast('live-provider-unavailable')],
    ['auto-hybrid', true, G, live(G, 'head-requested-live')],
    ['auto-hybrid', true, O, live(O, 'head-requested-live')],
    ['auto-hybrid', true, null, fast('live-provider-unavailable')],
    ['auto-hybrid', false, G, fast('auto-hybrid-default')],
    ['auto-hybrid', false, null, fast('auto-hybrid-default')],
  ])('%s · Head 라이브=%s · 공급자=%s', (userPolicy, headRequestedLive, liveProvider, expected) => {
    expect(resolveInitialComputerUseMode({ userPolicy, headRequestedLive, liveProvider })).toEqual(expected);
  });
});

describe('REQ-2 createSkydiveSessionController', () => {
  const setup = (overrides: Partial<SkydiveSessionDeps> = {}) => {
    const flags = { estop: false };
    const humanOverride = createHumanOverrideWatcher();
    const session = createSkydiveSessionController({
      userPolicy: 'auto-hybrid', headRequestedLive: true, liveProvider: 'gemini-live-proactive',
      isEstopActive: () => flags.estop, humanOverride, ...overrides,
    });
    return { flags, humanOverride, session };
  };

  it('라이브로 시작하면 최초 1회 컨펌 전까지 조작을 막는다', () => {
    const { session } = setup();
    expect(session.getState()).toMatchObject({ status: 'awaiting-initial-confirm', mode: 'live-video', provider: 'gemini-live-proactive' });
    expect(session.needsConfirm()).toBe(true);
    expect(session.canExecuteAction()).toEqual({ allowed: false, reason: 'awaiting-initial-confirm' });
  });

  it.each(['user-click', 'remote-totp'] as const)('%s 컨펌 1회 뒤에는 모드를 오가도 다시 묻지 않는다', (origin) => {
    const { session } = setup();
    expect(session.confirmLiveOnce(origin)).toEqual({ ok: true });
    expect(session.getState().status).toBe('active-live');
    expect(session.canExecuteAction()).toEqual({ allowed: true });
    session.switchMode('fast-diff', 'user-click');
    expect(session.getState()).toMatchObject({ status: 'active-fast-diff', mode: 'fast-diff', provider: null });
    expect(session.switchMode('live-video', 'user-click')).toEqual({ ok: true });
    expect(session.getState().status).toBe('active-live');
    expect(session.needsConfirm()).toBe(false);
  });

  it('사용자가 아닌 출처의 컨펌·전환은 거부한다', () => {
    const { session } = setup();
    expect(session.confirmLiveOnce('ai' as never)).toEqual({ ok: false, reason: 'invalid-origin' });
    expect(session.switchMode('fast-diff', 'ai' as never)).toEqual({ ok: false, reason: 'invalid-origin' });
    expect(session.needsConfirm()).toBe(true);
  });

  it('1단으로 시작하면 컨펌 없이 조작하고, 라이브로 전환할 때 1회 컨펌한다', () => {
    const { session } = setup({ headRequestedLive: false });
    expect(session.needsConfirm()).toBe(false);
    expect(session.canExecuteAction()).toEqual({ allowed: true });
    expect(session.confirmLiveOnce('user-click')).toEqual({ ok: false, reason: 'not-awaiting-confirm' });
    expect(session.switchMode('live-video', 'user-click')).toEqual({ ok: true });
    expect(session.needsConfirm()).toBe(true);
    expect(session.canExecuteAction()).toEqual({ allowed: false, reason: 'awaiting-initial-confirm' });
    session.confirmLiveOnce('user-click');
    expect(session.canExecuteAction()).toEqual({ allowed: true });
  });

  it('컨펌 대기 중 1단으로 물러나면 승인으로 치지 않는다', () => {
    const { session } = setup();
    session.switchMode('fast-diff', 'user-click');
    expect(session.canExecuteAction()).toEqual({ allowed: true });
    session.switchMode('live-video', 'user-click');
    expect(session.needsConfirm()).toBe(true);
  });

  it('diff-only 정책·공급자 없음이면 라이브 전환을 거부하고 1단을 유지한다', () => {
    const diffOnly = setup({ userPolicy: 'diff-only' }).session;
    expect(diffOnly.switchMode('live-video', 'user-click')).toEqual({ ok: false, reason: 'policy-diff-only' });
    expect(diffOnly.getState().mode).toBe('fast-diff');
    const noProvider = setup({ liveProvider: null }).session;
    expect(noProvider.switchMode('live-video', 'user-click')).toEqual({ ok: false, reason: 'live-provider-unavailable' });
    expect(noProvider.getState().mode).toBe('fast-diff');
  });

  it.each([true, false])('E-STOP은 어떤 모드에서도 즉시 차단한다 (라이브=%s)', (headRequestedLive) => {
    const { flags, session } = setup({ headRequestedLive });
    if (headRequestedLive) session.confirmLiveOnce('user-click');
    expect(session.canExecuteAction()).toEqual({ allowed: true });
    flags.estop = true;
    expect(session.canExecuteAction()).toEqual({ allowed: false, reason: 'estop' });
  });

  it('E-STOP 중에는 라이브 컨펌·진입을 받지 않는다', () => {
    const { flags, session } = setup();
    flags.estop = true;
    expect(session.confirmLiveOnce('user-click')).toEqual({ ok: false, reason: 'estop' });
    expect(session.switchMode('fast-diff', 'user-click')).toEqual({ ok: true });
    expect(session.switchMode('live-video', 'user-click')).toEqual({ ok: false, reason: 'estop' });
  });

  it('E-STOP 상태를 읽지 못하면 차단한다', () => {
    const { session } = setup({ headRequestedLive: false, isEstopActive: () => { throw new Error('io'); } });
    expect(session.canExecuteAction()).toEqual({ allowed: false, reason: 'estop' });
  });

  it('사용자 개입 상태를 읽지 못하면 차단한다', () => {
    const { session } = setup({ headRequestedLive: false, humanOverride: { isTriggered: () => { throw new Error('hook'); } } });
    expect(session.canExecuteAction()).toEqual({ allowed: false, reason: 'human-override' });
  });

  it.each([true, false])('마우스 개입은 즉시 차단하고 재개 뒤 재컨펌을 요구하지 않는다 (라이브=%s)', (headRequestedLive) => {
    const { humanOverride, session } = setup({ headRequestedLive });
    if (headRequestedLive) session.confirmLiveOnce('user-click');
    humanOverride.recordAiCursor(0, 0, 0);
    humanOverride.observeCursor(100, 0, 1000);
    expect(session.canExecuteAction()).toEqual({ allowed: false, reason: 'human-override' });
    humanOverride.acknowledgeAndResume();
    expect(session.canExecuteAction()).toEqual({ allowed: true });
    expect(session.needsConfirm()).toBe(false);
  });

  it('stop 뒤에는 조작·컨펌·전환을 모두 거부한다', () => {
    const { session } = setup();
    session.confirmLiveOnce('user-click');
    session.stop();
    expect(session.getState().status).toBe('stopped');
    expect(session.needsConfirm()).toBe(false);
    expect(session.canExecuteAction()).toEqual({ allowed: false, reason: 'stopped' });
    expect(session.confirmLiveOnce('user-click')).toEqual({ ok: false, reason: 'stopped' });
    expect(session.switchMode('fast-diff', 'user-click')).toEqual({ ok: false, reason: 'stopped' });
  });
});

describe('REQ-2 index.ts re-export', () => {
  it('새 공개 함수를 내보내고 기존 export를 보존한다', () => {
    expect(computerUse).toMatchObject({
      createActionOverlayChannel, createFastDiffCapture, createHumanOverrideWatcher,
      createSkydiveSessionController, resolveInitialComputerUseMode,
    });
    for (const name of [
      'createDesktopMcpServer', 'runDesktopMcpStdio', 'createWinDesktopBackend', 'createGuardedDesktopBackend',
      'computerUseLeaseDenial', 'createComputerUseControlGuard', 'parseComputerUseLease', 'readComputerUseLeaseSync',
      'DesktopPolicyError', 'POLICY_REASON', 'allowedWindows', 'isAllowedWindow', 'isElectronDevExecutable', 'isInstalledAppExecutable',
      'isComputerUseEstopActive', 'setComputerUseEstopFile', 'writeClaudeDesktopMcpConfig',
      'DESKTOP_SERVER_NAME', 'ESTOP_ENV', 'LEASE_ENV', 'LEASE_HELD_MESSAGE', 'LEASE_NOT_GRANTED_MESSAGE', 'LEASE_SESSION_ENV',
    ]) expect(computerUse).toHaveProperty(name);
  });
});
