/**
 * TASK-687: 원격 PC 상태 점 깜빡임 · 원격 ↔ 메인 예약 메시지 동기화.
 * DOM 없이 최소 훅 하네스로 useStudio를 실행하고 원격 브리지로 나가는 호출을 기록한다.
 */
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import type { NormalizedChatEvent } from '../../contracts/protocol-engine';
import { applyChatEvents, emptyChatView } from '../../src/renderer/logic/chat-stream';

type Deps = readonly unknown[] | undefined;
interface Instance { slots: unknown[]; index: number; effects: (() => void)[] }

const h = vi.hoisted(() => ({
  current: null as null | { slots: unknown[]; index: number; effects: (() => void)[] },
  /** 하네스 실행 중 useContext가 돌려줄 값(Context 객체 → 값). */
  contexts: new Map<unknown, unknown>(),
  dirty: false,
}));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a: Deps, b: Deps) => a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const slot = <T>(create: () => T): T => {
    const instance = h.current!;
    const i = instance.index++;
    instance.slots[i] ??= create();
    return instance.slots[i] as T;
  };
  const memo = (factory: () => unknown, deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, value: undefined as unknown }));
    if (!same(s.deps, deps)) {
      s.value = factory();
      s.deps = deps;
    }
    return s.value;
  };
  const effect = (fn: () => void | (() => void), deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, cleanup: undefined as void | (() => void) }));
    if (same(s.deps, deps)) return;
    s.deps = deps;
    h.current!.effects.push(() => {
      s.cleanup?.();
      s.cleanup = fn();
    });
  };
  const R = react as unknown as Record<string, (...args: never[]) => unknown>;
  const pick = (name: string, harness: (...args: never[]) => unknown) =>
    (...args: never[]) => (h.current ? harness(...args) : R[name]!(...args));
  return {
    ...react,
    useState: pick('useState', ((initial: unknown) => {
      const s = slot(() => {
        const cell = { value: typeof initial === 'function' ? (initial as () => unknown)() : initial, set: (_: unknown): void => undefined };
        cell.set = (next: unknown) => {
          const value = typeof next === 'function' ? (next as (p: unknown) => unknown)(cell.value) : next;
          if (Object.is(value, cell.value)) return;
          cell.value = value;
          h.dirty = true;
        };
        return cell;
      });
      return [s.value, s.set];
    }) as never),
    useRef: pick('useRef', ((initial: unknown) => slot(() => ({ current: initial }))) as never),
    useMemo: pick('useMemo', memo as never),
    useCallback: pick('useCallback', ((fn: unknown, deps: Deps) => memo(() => fn, deps)) as never),
    useEffect: pick('useEffect', effect as never),
    useLayoutEffect: pick('useLayoutEffect', effect as never),
    useSyncExternalStore: pick('useSyncExternalStore', ((_: unknown, snapshot: () => unknown) => snapshot()) as never),
    useId: pick('useId', (() => 'harness-id') as never),
    useContext: pick('useContext', ((context: { _currentValue: unknown }) => (
      h.contexts.has(context) ? h.contexts.get(context) : context._currentValue
    )) as never),
  };
});

const { IpcProvider } = await import('../../src/renderer/data/bridge');
const { useStudio } = await import('../../src/renderer/data/useStudio');

function mountHooks<T>(body: () => T) {
  const instance: Instance = { slots: [], index: 0, effects: [] };
  let result!: T;
  const render = () => {
    for (let i = 0; i < 50; i += 1) {
      h.dirty = false;
      instance.index = 0;
      h.current = instance;
      try {
        result = body();
      } finally {
        h.current = null;
      }
      for (const run of instance.effects.splice(0)) run();
      if (!h.dirty) return result;
    }
    throw new Error('렌더가 안정되지 않습니다.');
  };
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
      render();
    }
    return result;
  };
  return { render, settle, get result() { return result; } };
}

/** Provider 안에서 실행하는 것처럼 컨텍스트를 채운다(IpcProvider를 한 번 실행해 Context와 값을 얻는다). */
function enterRemoteScope(ipc: unknown) {
  const provider = mountHooks(() => IpcProvider({ value: ipc as never, isRemote: true })).render() as ReactElement<{ value: unknown }>;
  h.contexts.set(provider.type, provider.props.value);
}


interface Instance { slots: unknown[]; index: number; effects: (() => void)[] }

function mockIpc(replies: Record<string, (request: never) => unknown>) {
  const calls: [string, Record<string, unknown>][] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  return {
    calls,
    of: (channel: string) => calls.filter(([c]) => c === channel).map(([, r]) => r),
    emit: (channel: string, payload: unknown) => { for (const fn of [...(listeners.get(channel) ?? [])]) fn(payload); },
    ipc: {
      on: (channel: string, fn: (payload: unknown) => void) => {
        const set = listeners.get(channel) ?? new Set();
        listeners.set(channel, set.add(fn));
        return () => set.delete(fn);
      },
      send: () => undefined,
      invoke: (channel: string, request: never) => {
        calls.push([channel, request]);
        const reply = replies[channel];
        return reply ? Promise.resolve(reply(request)) : new Promise(() => undefined);
      },
    } as never,
  };
}

const PROJECT: ProjectSummary = {
  id: 'p', name: 'p', initials: 'P', dirPath: 'C:\\Dev\\p', kitVersion: 'v2.0', orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
  roles: [{ rank: 'Head', dept: '지휘실', cli: 'codex', model: 'm', effort: 'high' }],
  hasHub: true, hasGit: true, lastOpenedAt: '2026-12-29T00:00:00Z',
};

const AT = (second: number) => `2026-12-29T00:00:${String(second).padStart(2, '0')}.000Z`;
const ev = (seq: number, second: number, body: Record<string, unknown>) =>
  ({ sessionId: 's-1', seq, at: AT(second), turnId: 't-1', ...body }) as unknown as NormalizedChatEvent;
const delta = (seq: number, second: number) => ev(seq, second, { type: 'text.delta', messageId: 'm-1', delta: '가' });
const surface = (state: string, sessionId = 's-1') => ({ projectId: 'p', roleKey: 'role-0', surface: 'chat', sessionId, state });

const opened = (state: string | null, items: unknown[] = []) => () => ({ sessionId: 's-1', items, hasMore: false, state, error: null });
const hostItem = (id: string, text: string, attachmentCount?: number) =>
  ({ id, text, createdAt: AT(1), ...(attachmentCount === undefined ? {} : { attachmentCount }) });

async function mountStudio(isRemote: boolean, replies: Record<string, (request: never) => unknown> = {}, beforeSettle?: (mock: ReturnType<typeof mockIpc>) => void) {
  const mock = mockIpc({
    'project:open': () => ({ ok: true }),
    'chat:open': opened('BUSY'),
    'chat:send': () => ({ accepted: true }),
    'chat:queued-sync': () => ({ ok: true }),
    'chat:queued-mutate': () => ({ ok: true }),
    'chat:queued-list': () => ({ projectId: 'p', byRole: {} }),
    ...replies,
  });
  if (isRemote) {
    const provider = mountHooks(() => IpcProvider({ value: mock.ipc, isRemote: true })).render() as ReactElement<{ value: unknown }>;
    h.contexts.set(provider.type, provider.props.value);
  } else {
    vi.stubGlobal('aiStro', { ipc: mock.ipc });
  }
  const view = mountHooks(() => useStudio(PROJECT));
  view.render();
  beforeSettle?.(mock);
  await view.settle();
  const studio = () => view.result;
  const push = async (channel: string, payload: unknown) => {
    mock.emit(channel, payload);
    view.render();
    await view.settle();
  };
  return { mock, view, studio, push, state: () => studio().chats['role-0']?.state, queued: () => studio().queuedMessages['role-0'] ?? [] };
}

beforeEach(() => {
  h.contexts.clear();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('addEventListener', () => undefined);
  vi.stubGlobal('removeEventListener', () => undefined);
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
});
afterEach(() => {
  h.current = null;
  vi.unstubAllGlobals();
});

describe('REQ-1 applyChatEvents: 진행 이벤트는 작업 중 상태다', () => {
  const progress = [
    { type: 'text.delta', messageId: 'm', delta: 'a' },
    { type: 'thinking.delta', messageId: 'm', delta: 'a', summarized: false, estimatedTokens: null },
    { type: 'tool.started', toolCallId: 'c', kind: 'other', name: 'n', title: 't', input: '', parentToolCallId: null, subagentLabel: null },
    { type: 'tool.delta', toolCallId: 'c', stream: 'output', delta: 'a' },
    { type: 'tool.completed', toolCallId: 'c', status: 'succeeded', output: '', exitCode: 0, changes: [] },
  ];
  it.each(progress)('$type: STARTING · IDLE_PROMPT · null → BUSY', (body) => {
    for (const from of ['STARTING', 'IDLE_PROMPT', null] as const) {
      expect(applyChatEvents(emptyChatView(from), [ev(1, 1, body)]).state).toBe('BUSY');
    }
  });

  it('EXITED와 승인 대기는 유지한다', () => {
    expect(applyChatEvents(emptyChatView('EXITED'), [delta(1, 1)]).state).toBe('EXITED');
    const waiting = { ...emptyChatView('AWAITING_USER_TUI'), openApprovals: ['a'] };
    expect(applyChatEvents(waiting, [delta(1, 1)]).state).toBe('AWAITING_USER_TUI');
  });

  it('끝난 턴의 뒤늦은 도구 결과는 BUSY로 되돌리지 않는다', () => {
    const done = applyChatEvents(emptyChatView('BUSY'), [ev(1, 1, { type: 'turn.completed', stopReason: 'completed', usage: null })]);
    expect(applyChatEvents(done, [ev(2, 2, progress[4]!)]).state).toBe('IDLE_PROMPT');
  });
});

describe('REQ-1 원격 useStudio: 상태 점이 회색으로 되돌아가지 않는다', () => {
  it('chat:open 전에 쌓인 과거 리플레이는 버리고 호스트 상태를 쓴다', async () => {
    const items = [{ kind: 'turn-end', id: 'x', at: AT(10), turnId: 't-0', stopReason: 'completed', usage: null }];
    const t = await mountStudio(true, { 'chat:open': opened('IDLE_PROMPT', items) }, (mock) => {
      mock.emit('chat:event', { sessionId: 's-1', events: [delta(1, 5), ev(2, 10, { type: 'turn.started' })] });
    });
    expect(t.state()).toBe('IDLE_PROMPT');
    expect(t.studio().chats['role-0']!.items.map((i) => i.id)).toEqual(['x']);
  });

  it('복원 기록 뒤에 온 이벤트는 반영한다', async () => {
    const items = [{ kind: 'user', id: 'u', at: AT(10), turnId: 't-1', text: '질문', origin: 'user' }];
    const t = await mountStudio(true, { 'chat:open': opened('IDLE_PROMPT', items) }, (mock) => {
      mock.emit('chat:event', { sessionId: 's-1', events: [delta(1, 11)] });
    });
    expect(t.state()).toBe('BUSY');
  });

  it.each(['IDLE_PROMPT', 'BUSY', 'AWAITING_USER_TUI', 'SWITCHING_MODEL'])('%s 뒤의 늦은 STARTING은 무시한다', async (state) => {
    const t = await mountStudio(true, { 'chat:open': opened(state) });
    await t.push('chat:surface-state', surface('STARTING'));
    expect(t.state()).toBe(state);
  });

  it('새 sessionId의 STARTING은 허용한다', async () => {
    const t = await mountStudio(true);
    await t.push('chat:surface-state', surface('STARTING', 's-2'));
    expect(t.state()).toBe('STARTING');
  });

  it.each([null, 'STARTING'])('리플레이로 살아난 세션을 chat:open의 %s가 회색으로 만들지 않는다', async (state) => {
    const t = await mountStudio(true, { 'chat:open': opened(state) }, (mock) => {
      mock.emit('chat:surface-state', surface('IDLE_PROMPT'));
    });
    expect(t.state()).toBe('IDLE_PROMPT');
  });

  it('리플레이 기록이 먼저 적용돼도 호스트 상태가 권위다', async () => {
    const t = await mountStudio(true, { 'chat:open': opened('BUSY') }, (mock) => {
      mock.emit('chat:surface-state', surface('IDLE_PROMPT'));
      mock.emit('chat:event', { sessionId: 's-1', events: [ev(1, 1, { type: 'turn.completed', stopReason: 'completed', usage: null })] });
    });
    expect(t.state()).toBe('BUSY');
  });
});

describe('REQ-2 원격 useStudio: 예약은 메인 PC가 소유한다', () => {
  const listed = { 'chat:queued-list': () => ({ projectId: 'p', byRole: { 'role-0': [hostItem('h1', '첫 예약', 2)] } }) };

  it('초기 목록을 싣고 chat:queued-updated를 반영한다', async () => {
    const t = await mountStudio(true, listed);
    expect(t.mock.of('chat:queued-list')).toEqual([{ projectId: 'p' }]);
    expect(t.queued()).toMatchObject([{ id: 'h1', text: '첫 예약' }]);
    expect(t.queued()[0]!.attachments).toHaveLength(2);
    await t.push('chat:queued-updated', { projectId: 'other', roleKey: 'role-0', items: [] });
    expect(t.queued()).toHaveLength(1);
    await t.push('chat:queued-updated', { projectId: 'p', roleKey: 'role-0', items: [hostItem('h2', '새 예약')] });
    expect(t.queued().map((m) => m.id)).toEqual(['h2']);
  });

  it('늦은 목록 응답이 푸시를 덮지 않는다', async () => {
    let resolve!: (value: unknown) => void;
    const t = await mountStudio(true, { 'chat:queued-list': () => new Promise((r) => { resolve = r; }) });
    await t.push('chat:queued-updated', { projectId: 'p', roleKey: 'role-0', items: [hostItem('h2', '새 예약')] });
    resolve({ projectId: 'p', byRole: { 'role-0': [hostItem('h1', '옛 예약')] } });
    await t.view.settle();
    expect(t.queued().map((m) => m.id)).toEqual(['h2']);
  });

  it('추가·수정·삭제·지금 보내기·강제 전송이 chat:queued-mutate로 나간다', async () => {
    const t = await mountStudio(true, listed);
    const base = { projectId: 'p', roleKey: 'role-0' };
    expect(t.studio().sendChat('role-0', '추가', [{ id: 'i', name: 'a.png', path: 'C:\\a.png' }])).toBe(true);
    expect(t.studio().editQueuedText('role-0', 'h1', '고침')).toBe(true);
    t.studio().cancelQueued('role-0', 'h1');
    expect(t.studio().sendQueuedNow('role-0', 'h1')).toBe(true);
    expect(t.studio().steerChat('role-0', '끼어들기')).toBe(true);
    await t.view.settle();
    expect(t.mock.of('chat:queued-mutate')).toEqual([
      { ...base, action: 'add', text: '추가', attachments: [{ kind: 'file', path: 'C:\\a.png', name: 'a.png' }] },
      { ...base, action: 'edit', itemId: 'h1', text: '고침' },
      { ...base, action: 'remove', itemId: 'h1' },
      { ...base, action: 'send-now', itemId: 'h1' },
      { ...base, action: 'force-send', text: '끼어들기' },
    ]);
    // 화면 목록은 호스트 푸시로만 바뀐다.
    expect(t.queued().map((m) => m.text)).toEqual(['첫 예약']);
    expect(t.mock.of('chat:interrupt')).toEqual([]);
    expect(t.mock.of('chat:send')).toEqual([]);
    expect(t.mock.of('chat:queued-sync')).toEqual([]);
  });

  it('유휴가 돼도 원격은 예약을 직접 보내지 않는다', async () => {
    const t = await mountStudio(true, listed);
    await t.push('chat:surface-state', surface('IDLE_PROMPT'));
    expect(t.state()).toBe('IDLE_PROMPT');
    expect(t.queued()).toHaveLength(1);
    expect(t.mock.of('chat:send')).toEqual([]);
  });

  it('거절 응답은 notice로 알린다', async () => {
    const t = await mountStudio(true, { 'chat:queued-mutate': () => ({ ok: false, error: 'ESTOP_ACTIVE' }) });
    t.studio().sendChat('role-0', '추가');
    await t.view.settle();
    expect(t.studio().notice).toContain('긴급 정지');
  });

  it('순서 바꾸기는 안내만 한다', async () => {
    const t = await mountStudio(true, listed);
    t.studio().reorderQueued('role-0', 0, 1);
    await t.view.settle();
    expect(t.studio().notice).toContain('메인 PC');
    expect(t.mock.of('chat:queued-mutate')).toEqual([]);
  });
});

describe('REQ-2 로컬 useStudio 회귀', () => {
  it('바쁜 세션의 예약은 화면 대기열 + chat:queued-sync, 유휴가 되면 자동 전송한다', async () => {
    const t = await mountStudio(false);
    t.studio().sendChat('role-0', '로컬 예약');
    t.view.render();
    await t.view.settle();
    expect(t.queued().map((m) => m.text)).toEqual(['로컬 예약']);
    expect(t.mock.of('chat:queued-sync').at(-1)).toMatchObject({ roleKey: 'role-0', items: [{ text: '로컬 예약' }] });
    await t.push('chat:surface-state', surface('IDLE_PROMPT'));
    expect(t.mock.of('chat:send')).toHaveLength(1);
    expect(t.mock.of('chat:queued-list')).toEqual([]);
    expect(t.mock.of('chat:queued-mutate')).toEqual([]);
  });

  it('chat:queued-command를 그대로 처리한다', async () => {
    const t = await mountStudio(false);
    await t.push('chat:queued-command', { projectId: 'p', roleKey: 'role-0', action: 'add', text: '모바일 예약' });
    expect(t.queued().map((m) => m.text)).toEqual(['모바일 예약']);
  });
});
