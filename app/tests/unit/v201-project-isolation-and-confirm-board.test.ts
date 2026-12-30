/**
 * TASK-527 REQ-1: 프로젝트별 상태 격리 · 오피스 컨펌 보드 유령 숫자 차단.
 * useStudio를 최소 훅 하네스로 실제 실행해 프로젝트 전환 시 게이트·스위치·지시서 제목이 넘어가지 않는지 확인한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GateOpenedPayload, ModelSwitchStatePayload, ProjectSummary } from '../../contracts/ipc-channels';
import { emptyChatView, type ApprovalViewItem, type ChatView } from '../../src/renderer/logic/chat-stream';

type Deps = readonly unknown[] | undefined;
const h = vi.hoisted(() => ({ slots: [] as unknown[], index: 0, dirty: false, effects: [] as (() => void)[] }));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a: Deps, b: Deps) => a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const slot = <T extends object>(create: () => T): T => {
    const i = h.index++;
    h.slots[i] ??= create();
    return h.slots[i] as T;
  };
  const useMemo = (factory: () => unknown, deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, value: undefined as unknown }));
    if (!same(s.deps, deps)) {
      s.value = factory();
      s.deps = deps;
    }
    return s.value;
  };
  const useEffect = (fn: () => void | (() => void), deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, cleanup: undefined as void | (() => void) }));
    if (same(s.deps, deps)) return;
    s.deps = deps;
    h.effects.push(() => {
      s.cleanup?.();
      s.cleanup = fn();
    });
  };
  return {
    ...react,
    useState: (initial: unknown) => {
      const s = slot(() => {
        const cell = { value: typeof initial === 'function' ? (initial as () => unknown)() : initial, set: (_: unknown) => undefined as void };
        cell.set = (next: unknown) => {
          const value = typeof next === 'function' ? (next as (p: unknown) => unknown)(cell.value) : next;
          if (Object.is(value, cell.value)) return;
          cell.value = value;
          h.dirty = true;
        };
        return cell;
      });
      return [s.value, s.set];
    },
    useRef: (initial: unknown) => slot(() => ({ current: initial })),
    useMemo,
    useCallback: (fn: unknown, deps: Deps) => useMemo(() => fn, deps),
    useEffect,
    useLayoutEffect: useEffect,
  };
});

const { applySwitchState, sessionOwnership, useStudio } = await import('../../src/renderer/data/useStudio');
const { buildConfirmBoardItems, collectPendingConfirmations } = await import('../../src/renderer/logic/office-confirm-board');

const role = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'm', effort: 'high' } as const;
const project = (id: string): ProjectSummary => ({
  id, name: id, initials: id, dirPath: `C:\\Dev\\${id}`, kitVersion: 'v2.0', orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
  roles: [role], hasHub: true, hasGit: true, lastOpenedAt: '2026-12-23T00:00:00Z',
});
const A = project('proj-a');
const B = project('proj-b');
const sessionOf = (projectId: string) => `s-${projectId}`;

const gate = (gateId: string, sessionId: string | null): GateOpenedPayload =>
  ({ gateId, ruleId: 'G-01', taskId: null, sessionId, evidence: [], proposedInput: null, dryRun: false });
const modelSwitch = (switchId: string, sessionId: string, status: ModelSwitchStatePayload['status'] = 'awaiting-approval'): ModelSwitchStatePayload =>
  ({ switchId, sessionId, from: { model: 'm', effort: null }, to: { model: 'm2', effort: null }, status, highCostUpgrade: true, detail: null });

/** useStudio를 실행하는 가짜 앱: 프로젝트를 바꾸고, 메인 푸시를 보내고, 안정될 때까지 다시 그린다. */
function mountStudio(
  openChat: (projectId: string) => Promise<string> = (id) => Promise.resolve(sessionOf(id)),
  setupReply: (projectId: string) => Promise<unknown> = () => Promise.reject(new Error('미사용')),
) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const ipc = {
    on: (channel: string, fn: (payload: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(fn));
      return () => set.delete(fn);
    },
    send: () => undefined,
    invoke: async (channel: string, request: { projectId?: string }) => {
      if (channel === 'setup-session:action') return setupReply(request.projectId!);
      if (channel === 'chat:open') return { sessionId: await openChat(request.projectId!), items: [], hasMore: false, state: 'IDLE_PROMPT', error: null };
      if (channel === 'project:open') return { ok: true };
      if (channel === 'chain:policy-get') return { policyJson: '{}' };
      if (channel === 'queue:list') return { items: [] };
      if (channel === 'preview:list') return { entries: [] };
      if (channel === 'role:failover-state') return { roles: [] };
      throw new Error(`테스트에서 쓰지 않는 채널: ${channel}`);
    },
  };
  vi.stubGlobal('aiStro', { ipc });
  let current: ProjectSummary | null = null;
  let data!: ReturnType<typeof useStudio>;
  const noop = () => undefined;
  const render = () => {
    for (let i = 0; i < 50; i += 1) {
      h.dirty = false;
      h.index = 0;
      data = useStudio(current, noop);
      for (const effect of h.effects.splice(0)) effect();
      if (!h.dirty) return;
    }
    throw new Error('렌더가 안정되지 않습니다.');
  };
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
      render();
    }
  };
  return {
    get data() { return data; },
    settle,
    open: async (next: ProjectSummary | null) => {
      current = next;
      render();
      await settle();
    },
    /** 전환 직후(비동기 응답이 오기 전) 화면. */
    openSync: (next: ProjectSummary | null) => {
      current = next;
      render();
    },
    push: (channel: string, payload: unknown) => {
      for (const fn of [...(listeners.get(channel) ?? [])]) fn(payload);
      render();
    },
  };
}

beforeEach(() => {
  h.slots.length = 0;
  h.effects.length = 0;
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('addEventListener', () => undefined);
  vi.stubGlobal('removeEventListener', () => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('REQ-1 useStudio 프로젝트 격리', () => {
  it('프로젝트를 바꾸는 즉시 이전 프로젝트의 게이트·스위치·지시서 제목이 사라진다', async () => {
    const app = mountStudio();
    await app.open(A);
    app.push('gate:opened', gate('g-a', sessionOf('proj-a')));
    app.push('model:switch-state', modelSwitch('sw-a', sessionOf('proj-a')));
    app.push('hub:event', { type: 'task.issued', taskId: 'TASK-901', title: 'A의 지시서', ai: 'codex', recommendedModel: null, size: null });
    expect(app.data.gates.map((g) => g.gateId)).toEqual(['g-a']);
    expect(app.data.switches.map((s) => s.switchId)).toEqual(['sw-a']);
    expect(app.data.taskTitles['TASK-901']).toBe('A의 지시서');

    app.openSync(B);
    expect(app.data.gates).toEqual([]);
    expect(app.data.switches).toEqual([]);
    expect(app.data.taskTitles['TASK-901']).toBeUndefined();
  });

  it('프로젝트가 null이 되면 게이트와 스위치가 남지 않는다', async () => {
    const app = mountStudio();
    await app.open(A);
    app.push('gate:opened', gate('g-a', null));
    app.push('model:switch-state', modelSwitch('sw-a', sessionOf('proj-a')));
    app.openSync(null);
    expect(app.data.gates).toEqual([]);
    expect(app.data.switches).toEqual([]);
  });

  it('다른 프로젝트 세션의 스위치와 게이트는 현재 프로젝트에 들어오지 않는다', async () => {
    const app = mountStudio();
    await app.open(A);
    await app.open(B);
    app.push('model:switch-state', modelSwitch('sw-a', sessionOf('proj-a')));
    app.push('gate:opened', gate('g-a', sessionOf('proj-a')));
    app.push('model:switch-state', modelSwitch('sw-b', sessionOf('proj-b')));
    app.push('gate:opened', gate('g-b', sessionOf('proj-b')));
    expect(app.data.switches.map((s) => s.switchId)).toEqual(['sw-b']);
    expect(app.data.gates.map((g) => g.gateId)).toEqual(['g-b']);
  });

  it('세션이 묶이기 전에 온 스위치는 보류했다가 현재 프로젝트에 묶이면 표시한다', async () => {
    let release: (id: string) => void = () => undefined;
    const app = mountStudio(() => new Promise((r) => { release = r; }));
    await app.open(A);
    app.push('model:switch-state', modelSwitch('sw-early', 's-late'));
    app.push('model:switch-state', modelSwitch('sw-foreign', 's-unknown'));
    expect(app.data.switches).toEqual([]);
    release('s-late');
    await app.settle();
    expect(app.data.switches.map((s) => s.switchId)).toEqual(['sw-early']);
  });

  it('Set-UP 응답이 프로젝트 전환 뒤에 오면 새 프로젝트 화면에 섞이지 않는다', async () => {
    let reply: (value: unknown) => void = () => undefined;
    const app = mountStudio(undefined, () => new Promise((r) => { reply = r; }));
    await app.open(A);
    const pending = app.data.runSetupAction({ type: 'answer', text: 'A의 답변' });
    await app.open(B);
    reply({ ok: true, state: { projectId: 'proj-a', interview: { lastQuestion: 'A의 질문' } } });
    expect(await pending).toBe(true);
    await app.settle();
    expect(app.data.setupSession).toBeNull();
    expect(app.data.setupTranscript).toEqual([]);
  });

  it('표시 중인 전환은 세션 ID가 바뀌어도 종결 상태를 받는다', () => {
    const shown = [modelSwitch('sw', 's-old')];
    expect(applySwitchState(shown, modelSwitch('sw', 's-new', 'resumed'), 'unknown')[0]?.status).toBe('resumed');
    expect(applySwitchState(shown, modelSwitch('other', 's-new'), 'unknown')).toBe(shown);
  });

  it('sessionOwnership은 프로젝트 ID 앞부분이 같아도 구분한다', () => {
    const map = new Map([['s1', 'proj-a:role-0'], ['s2', 'proj-a2:role-0']]);
    expect(sessionOwnership('s1', 'proj-a', map)).toBe('own');
    expect(sessionOwnership('s2', 'proj-a', map)).toBe('other');
    expect(sessionOwnership('s3', 'proj-a', map)).toBe('unknown');
    expect(sessionOwnership('s3', 'proj-a', map, { 'proj-b:role-0': 's3' })).toBe('other');
  });
});

describe('REQ-1 오피스 컨펌 보드 유령 숫자', () => {
  const approval: ApprovalViewItem = {
    kind: 'approval', id: 'a', approvalId: 'a', title: '확인', at: '2026-12-23T00:00:00Z', turnId: 't', approvalKind: null,
    detail: '', toolName: null, changes: [], allowed: [], gateRules: [], outcome: null,
  };
  const sources = (sessionId: string | null, view: Partial<ChatView> = {}, switches: readonly ModelSwitchStatePayload[] = []) => ({
    sessions: [{ key: 'role-0', title: '지휘실', role, sessionId }],
    chats: { 'role-0': { ...emptyChatView('IDLE_PROMPT'), items: [approval], ...view } },
    gates: [], switches, issued: [], roleProposals: [], roleFailovers: {}, retirements: [],
  });

  it('살아 있는 세션(데모 세션 포함)의 미결 승인은 센다', () => {
    expect(collectPendingConfirmations(sources('s1')).tools).toHaveLength(1);
    expect(collectPendingConfirmations(sources('demo-0')).tools).toHaveLength(1);
  });

  it.each([
    ['연결되지 않은 세션', null, {}],
    ['exited 세션', 's1', { exited: true }],
    ['EXITED 상태 세션', 's1', { state: 'EXITED' as const }],
  ])('%s의 과거 미결 승인은 세지 않는다', (_name, sessionId, view) => {
    expect(collectPendingConfirmations(sources(sessionId, view)).tools).toEqual([]);
    expect(buildConfirmBoardItems(sources(sessionId, view), Date.now())).toEqual([]);
  });

  it('묶인 세션이 있으면 다른 세션의 스위치는 세지 않고, 하나도 없으면 기존처럼 센다', () => {
    const switches = [modelSwitch('own', 's1'), modelSwitch('foreign', 's9'), modelSwitch('done', 's1', 'resumed')];
    expect(collectPendingConfirmations(sources('s1', {}, switches)).switches.map((s) => s.switchId)).toEqual(['own']);
    expect(collectPendingConfirmations(sources(null, {}, switches)).switches.map((s) => s.switchId)).toEqual(['own', 'foreign']);
  });
});
