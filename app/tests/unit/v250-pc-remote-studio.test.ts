/**
 * TASK-679: PC ↔ PC 원격 연결 레이아웃 복구 + 풀 4-Zone 원격 지휘실 배선.
 * DOM 없이 최소 훅 하네스로 useStudio·useGlobal·Studio·App을 실제로 실행하고, 원격 브리지로 나가는 채널을 기록한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import { REMOTE_INVOKE_LOCAL_ONLY_CHANNELS } from '../../src/main/remote-host/rpc-policy';

type Deps = readonly unknown[] | undefined;
interface Instance { slots: unknown[]; index: number; effects: (() => void)[] }

const h = vi.hoisted(() => ({
  current: null as null | { slots: unknown[]; index: number; effects: (() => void)[] },
  /** 하네스 실행 중 useContext가 돌려줄 값(Context 객체 → 값). */
  contexts: new Map<unknown, unknown>(),
  dirty: false,
}));
const remoteFactory = vi.hoisted(() => ({ create: null as null | ((options?: unknown) => unknown) }));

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

vi.mock('../../src/renderer/remote/remote-bridge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createRemoteAistroBridge: (options: unknown) => remoteFactory.create!(options),
}));
vi.mock('../../src/renderer/remote/bootstrap-mode', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadBootstrapMode: () => ({ mode: 'remote', meta: { deviceId: 'device-1', deviceName: '거실 PC', hostId: 'host-1' } }),
}));

const { IpcProvider, useIpc, useIsRemoteIpc } = await import('../../src/renderer/data/bridge');
const { useGlobal } = await import('../../src/renderer/data/useGlobal');
const { useStudio } = await import('../../src/renderer/data/useStudio');
const { Studio } = await import('../../src/renderer/components/shell/Studio');
const { ProjectRail } = await import('../../src/renderer/components/shell/ProjectRail');
const { RemoteStatusBanner } = await import('../../src/renderer/components/remote/RemoteStatusBanner');
const { PreviewPane } = await import('../../src/renderer/components/preview/PreviewPane');
const { Composer } = await import('../../src/renderer/components/session/Composer');
const { DriveBackupPanel } = await import('../../src/renderer/components/settings/DriveBackupPanel');
const { App, RemoteTotpModal } = await import('../../src/renderer/App');
const { TitleBar } = await import('../../src/renderer/components/shell/TitleBar');
const { Inspector } = await import('../../src/renderer/components/shell/Inspector');
const { SettingsView } = await import('../../src/renderer/components/views/SettingsView');
const { createDesktopRemoteSession } = await import('../../src/renderer/remote/remote-session');

/* ───────── 가짜 브리지·프로젝트·하네스 ───────── */

function mockIpc(replies: Record<string, (request: never) => unknown> = {}) {
  const calls: string[] = [];
  const sent: [string, unknown][] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  return {
    calls,
    sent,
    emit: (channel: string, payload: unknown) => { for (const fn of [...(listeners.get(channel) ?? [])]) fn(payload); },
    ipc: {
      on: (channel: string, fn: (payload: unknown) => void) => {
        const set = listeners.get(channel) ?? new Set();
        listeners.set(channel, set.add(fn));
        return () => set.delete(fn);
      },
      send: (channel: string, payload: unknown) => { calls.push(channel); sent.push([channel, payload]); },
      // 응답을 정하지 않은 채널은 끝나지 않는 요청으로 둔다(상태 변화 없음).
      invoke: (channel: string, request: never) => {
        calls.push(channel);
        const reply = replies[channel];
        return reply ? Promise.resolve(reply(request)) : new Promise(() => undefined);
      },
    } as never,
  };
}

const role = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'm', effort: 'high' } as const;
const project = (id: string, initials: string): ProjectSummary => ({
  id, name: id, initials, dirPath: `C:\\Dev\\${id}`, kitVersion: 'v2.0', orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
  roles: [role], hasHub: true, hasGit: true, lastOpenedAt: '2026-12-29T00:00:00Z',
});
const LOCAL = project('local-proj', 'LOC');
const REMOTE = project('remote-proj', 'RMT');

const studioReplies = {
  'project:open': () => ({ ok: true }),
  'chat:open': () => ({ sessionId: 's-1', items: [], hasMore: false, state: 'BUSY', error: null }),
  'chat:queued-sync': () => ({ ok: true }),
  'app:shutdown-start': () => ({ ok: true, started: true }),
  'app:shutdown-cancel': () => ({ ok: true }),
  'app:update-download': () => ({ state: null }),
  'app:update-install': () => ({ ok: false, state: null }),
  'computer-use:skydive-confirm': () => ({ ok: false, reason: 'no-session', state: null }),
};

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

interface El { readonly type: unknown; readonly props: Record<string, unknown> }
function findAll(node: unknown, pred: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out);
    return out;
  }
  if (node === null || typeof node !== 'object' || !('props' in node)) return out;
  const el = node as El;
  if (pred(el)) out.push(el);
  findAll(el.props.children, pred, out);
  return out;
}
const textOf = (node: unknown): string => (
  typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(textOf).join('')
      : node && typeof node === 'object' && 'props' in node ? textOf((node as El).props.children) : ''
);
const one = (tree: unknown, type: unknown) => {
  const found = findAll(tree, (el) => el.type === type);
  expect(found).toHaveLength(1);
  return found[0]!;
};
const localOnly = (calls: readonly string[]) => calls.filter((c) => REMOTE_INVOKE_LOCAL_ONLY_CHANNELS.has(c));

beforeEach(() => {
  h.contexts.clear();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('addEventListener', () => undefined);
  vi.stubGlobal('removeEventListener', () => undefined);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  vi.stubGlobal('document', {
    hasFocus: () => true,
    visibilityState: 'visible',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    documentElement: { classList: { toggle: () => undefined } },
  });
});
afterEach(() => {
  h.current = null;
  vi.unstubAllGlobals();
});

/* ───────── 1. 레이아웃 CSS ───────── */

const read = (path: string) => readFileSync(resolve(__dirname, '../../src/renderer', path), 'utf8').replace(/\r\n/g, '\n');
const rule = (css: string, selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join('\n');
};

describe('REQ-1 원격 연결 때 레이아웃이 무너지지 않는다', () => {
  it('.app-shell은 flex 세로 배치이고 본문이 남은 높이를 모두 쓴다', () => {
    const base = read('styles/base.css');
    expect(rule(base, '.app-shell')).toContain('display: flex;');
    expect(rule(base, '.app-shell')).toContain('flex-direction: column;');
    expect(rule(base, '.app-shell')).not.toContain('grid-template-rows');
    expect(rule(base, '.app-content')).toContain('flex: 1 1 0;');
    expect(rule(base, '.app-content')).toContain('min-height: 0;');
    expect(rule(base, '.app-shell > :not(.app-content)')).toContain('flex: 0 0 auto;');
  });

  it('원격 배너·알림은 자기 높이만 쓰고, 원격 화면의 영역을 숨기던 규칙은 없다', () => {
    expect(rule(read('styles/v20-remote-mobile.css'), '.remote-status-banner')).toContain('flex: 0 0 auto;');
    const beta = read('styles/v201-beta-features.css');
    expect(beta).not.toContain('.v201-remote-overlap');
    expect(rule(read('styles/v20-remote-mobile.css'), '.v250-remote-send-error')).toContain('flex: 0 0 auto;');
    expect(beta).not.toContain(':not(.proj-rail, .v201-remote-project)');
  });
});

/* ───────── 2. 브리지 컨텍스트 ───────── */

describe('REQ-2 IpcProvider · useIpc · useIsRemoteIpc', () => {
  const local = mockIpc().ipc;
  const remote = mockIpc().ipc;
  const seen: { ipc: unknown; isRemote: boolean }[] = [];
  function Probe() {
    seen.push({ ipc: useIpc(), isRemote: useIsRemoteIpc() });
    return null;
  }

  it('Provider 밖에서는 로컬 브리지, 안에서는 원격 브리지를 쓴다', () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('aiStro', { ipc: local });
    seen.length = 0;
    renderToStaticMarkup(createElement(Probe));
    renderToStaticMarkup(createElement(IpcProvider, { value: remote, isRemote: true }, createElement(Probe)));
    expect(seen).toEqual([{ ipc: local, isRemote: false }, { ipc: remote, isRemote: true }]);
  });
});

/* ───────── 3. 원격에서 로컬 전용 채널을 부르지 않는다 ───────── */

async function runHooks(remoteScope: boolean) {
  const local = mockIpc(studioReplies);
  const remote = mockIpc(studioReplies);
  vi.stubGlobal('aiStro', { ipc: local.ipc });
  if (remoteScope) enterRemoteScope(remote.ipc);
  const noop = () => undefined;
  const app = mountHooks(() => ({ global: useGlobal(), studio: useStudio(REMOTE, noop) }));
  app.render();
  await app.settle();
  // 일하는 중인 세션에 보내면 예약 큐에 쌓인다(로컬에서는 chat:queued-sync 발생).
  app.result.studio.sendChat(app.result.studio.sessions[0]!.key, '예약할 말');
  await app.settle();
  await app.result.global.startShutdown();
  await app.result.global.cancelShutdown();
  await app.result.global.downloadUpdate!();
  await app.result.global.installUpdate!();
  void app.result.studio.confirmSkydive('confirm-live');
  await app.settle();
  return { local, remote };
}

describe('REQ-2 원격 범위의 훅은 원격 브리지만 쓰고 LOCAL_ONLY를 부르지 않는다', () => {
  it('대조군: 로컬에서는 예약 동기화·안전 종료·업데이트·화면 확인 채널이 실제로 나간다', async () => {
    const { local } = await runHooks(false);
    expect(localOnly(local.calls)).toEqual(expect.arrayContaining([
      'chat:queued-sync', 'app:shutdown-start', 'app:shutdown-cancel', 'app:update-download', 'app:update-install', 'computer-use:skydive-confirm',
    ]));
  });

  it('원격에서는 같은 동작이 LOCAL_ONLY 0건이고 로컬 브리지는 한 번도 안 쓴다', async () => {
    const { local, remote } = await runHooks(true);
    expect(localOnly(remote.calls)).toEqual([]);
    expect(remote.calls).toEqual(expect.arrayContaining(['settings:global-read', 'quota:probe', 'project:open', 'chat:open']));
    expect(local.calls).toEqual([]);
  });

  it('라이브러리는 preview:read만 쓰고 외부에서 열기를 끈다', async () => {
    const remote = mockIpc({ 'preview:read': () => ({ ok: true, data: new TextEncoder().encode('<h1>hi</h1>'), mime: 'text/html' }) });
    enterRemoteScope(remote.ipc);
    const source = { type: 'file', path: 'C:\\Dev\\remote-proj\\index.html', kind: 'web', sizeBytes: 11, mime: null } as const;
    const noop = () => undefined;
    const pane = mountHooks(() => PreviewPane({ entries: [], newPreviewPaths: new Set(), selected: source, ipc: remote.ipc, theme: 'nocturne', onSelect: noop, onClose: noop })).render() as unknown as El;
    const viewer = mountHooks(() => (pane.type as (p: unknown) => unknown)(pane.props));
    viewer.render();
    const tree = await viewer.settle();
    expect(remote.calls).toEqual(['preview:read']);
    const external = findAll(tree, (el) => el.type === 'button' && textOf(el) === '외부에서 열기')[0]!;
    expect(external.props.disabled).toBe(true);
    expect(textOf(findAll(tree, (el) => el.type === 'pre'))).toContain('<h1>hi</h1>');
  });

  it('입력창은 파일·폴더 선택 대신 안내를, 드라이브 백업은 폴더 선택 잠금을 보인다', () => {
    const remote = mockIpc().ipc;
    vi.unstubAllGlobals();
    const inRemote = (child: ReactElement) => renderToStaticMarkup(createElement(IpcProvider, { value: remote, isRemote: true }, child));
    const composer = inRemote(createElement(Composer, { target: 'Head', disabled: false } as never));
    expect(composer).not.toContain('attach-trigger');
    expect(composer).toContain('원격 연결 중에는 파일·폴더 첨부를 쓸 수 없습니다');
    const backup = inRemote(createElement(DriveBackupPanel, { activeProjectId: 'remote-proj', save: async () => null }));
    expect(backup).toMatch(/disabled="">폴더 찾아보기/);
  });
});

/* ───────── 4. 원격 지휘실 마운트 · 레일 전환 · E-STOP ───────── */

function studioProps(over: Record<string, unknown>) {
  const noop = () => undefined;
  return {
    projects: [LOCAL], activeId: LOCAL.id, theme: 'nocturne', diagnose: null,
    global: mountHooks(() => useGlobal()).render(),
    onTheme: noop, onSelectProject: vi.fn(), onCreateProject: noop, onOpenSetup: vi.fn(),
    onProjectUpdated: noop, onProjectDeleted: noop, onSelectRemoteProject: vi.fn(),
    workspaceMode: 'remote', onToggleWorkspaceMode: vi.fn(),
    remoteConnectionState: { status: 'connected', endpoint: null, reconnectAttempt: 0, lastSeq: 0, lastError: null },
    remoteProjects: [REMOTE],
    ...over,
  };
}

const connectedState = { status: 'connected', endpoint: null, reconnectAttempt: 0, lastSeq: 0, lastError: null };

/** Studio → (Provider →) 지휘실 셸 → LocalStudio 순서로 들어가 실제 화면 트리를 만든다. */
async function mountLocalStudio(element: El) {
  const view = mountHooks(() => (element.type as (p: unknown) => unknown)(element.props));
  view.render();
  await view.settle();
  return view;
}

describe('TASK-680 REQ-1 — 원격 화면은 원격 프로젝트만 로컬과 같은 4-Zone으로 띄운다', () => {
  it('원격 지휘실: 레일은 원격 프로젝트만 같은 카드로 그리고, ⚙은 로컬 화면의 설정을 연다', async () => {
    const local = mockIpc(studioReplies);
    const remote = mockIpc(studioReplies);
    vi.stubGlobal('aiStro', { ipc: local.ipc });
    const onReorderRemoteProjects = vi.fn();
    const props = studioProps({ activeRemoteProject: REMOTE, remoteIpc: remote.ipc, onReorderRemoteProjects });
    local.calls.length = 0;

    let studioInput: Record<string, unknown> = props;
    const studio = mountHooks(() => Studio(studioInput as never) as unknown as El);
    const provider = studio.render();
    expect(provider.type).toBe(IpcProvider);
    expect(provider.props).toMatchObject({ value: remote.ipc, isRemote: true });

    const shell = provider.props.children as El;
    enterRemoteScope(remote.ipc);
    const shellHooks = mountHooks(() => (shell.type as (p: unknown) => unknown)(shell.props) as El);
    const localStudio = shellHooks.render();
    expect(localStudio.props).toMatchObject({ activeId: REMOTE.id, projects: [REMOTE], pendingSetup: null });

    const tree = (await mountLocalStudio(localStudio)).result;
    const rail = one(tree, ProjectRail);
    expect(rail.props).toMatchObject({
      projects: [REMOTE], activeId: REMOTE.id, workspaceMode: 'remote', showRemoteModeToggle: true,
      onReorderProjects: onReorderRemoteProjects, settingsActive: false,
    });
    expect(rail.props.remoteProjects).toBeUndefined();
    const railHtml = renderToStaticMarkup(createElement(ProjectRail, rail.props as never));
    expect(railHtml).toContain('proj-btn active');
    expect(railHtml).not.toContain('v201-rail-remote');
    expect(findAll(tree, (el) => el.type === 'main')).toHaveLength(1);
    expect(localOnly(remote.calls)).toEqual([]);
    expect(remote.calls).toContain('project:open');
    expect(local.calls).toEqual([]);

    (rail.props.onSettings as () => void)();
    expect(props.onToggleWorkspaceMode).toHaveBeenCalledTimes(1);

    // App이 로컬 화면으로 바꾸면 로컬 지휘실이 설정을 열고 우측에는 도움말 세션이 붙는다.
    h.contexts.clear();
    studioInput = { ...props, workspaceMode: 'local', activeRemoteProject: undefined };
    const next = studio.render();
    expect(next.props.localRequest).toEqual({ kind: 'settings' });
    const localView = await mountLocalStudio(next);
    let localTree = localView.result;
    expect(one(localTree, ProjectRail).props).toMatchObject({ projects: [LOCAL], activeId: LOCAL.id, workspaceMode: 'local' });

    const settingsView = () => findAll(localTree, (el) => el.props.onActiveTabChange !== undefined)[0]!;
    const sidebar = () => findAll(localTree, (el) => el.props.variant === 'sidebar');
    const mainEl = () => findAll(localTree, (el) => el.type === 'main')[0]!;
    const resizers = () => findAll(localTree, (el) => el.props.mode !== undefined && el.props.onPointerDown !== undefined);
    expect(sidebar()).toHaveLength(1);
    expect(sidebar()[0]!.props.activeSettingsTabLabel).toBe('AI 요금제 · API');
    expect(findAll(localTree, (el) => el.type === Inspector)).toHaveLength(0);
    // TASK-685: 환경설정 우측 도움말 사이드바는 .with-helper 반폭(50%)과 독립 'helper' 리사이저를 사용한다.
    expect(String(mainEl().props.className)).toContain('with-helper');
    expect(String(mainEl().props.className)).toContain('has-resizer');
    expect(resizers()).toHaveLength(1);
    expect(resizers()[0]!.props.mode).toBe('helper');
    expect(resizers()[0]!.props.width).toBeNull();

    // 키보드 리사이즈 및 더블클릭 초기화가 helper 모드에 독립 저장·복원된다.
    (resizers()[0]!.props.onKeyDown as (e: { key: string; preventDefault: () => void }) => void)({ key: 'ArrowLeft', preventDefault: () => undefined });
    localTree = localView.render();
    expect(resizers()[0]!.props.width).toBe(536);
    expect(localStorage.getItem('aistro:studio:helper-width')).toBe('536');
    expect(localStorage.getItem('aistro:studio:inspector-width')).toBeNull();
    (resizers()[0]!.props.onDoubleClick as () => void)();
    localTree = localView.render();
    expect(resizers()[0]!.props.width).toBeNull();
    expect(localStorage.getItem('aistro:studio:helper-width')).toBeNull();

    (settingsView().props.onActiveTabChange as (tab: string) => void)('helper');
    localTree = localView.render();
    expect(sidebar()).toHaveLength(0);
    expect(findAll(localTree, (el) => el.type === Inspector)).toHaveLength(0);
    expect(String(mainEl().props.className)).toContain('full-wide');
    expect(String(mainEl().props.className)).not.toContain('with-helper');

    (settingsView().props.onActiveTabChange as (tab: string) => void)('security');
    localTree = localView.render();
    expect(String(mainEl().props.className)).toContain('with-helper');
    (sidebar()[0]!.props.onNavigateSettingsTab as (tab: string) => void)('remote-pc');
    localTree = localView.render();
    expect(settingsView().props.initialTab).toBe('remote-pc');
  });

  it('미연결 로컬 화면에는 PC 버튼이 없고, 원격 브리지 준비 전 원격 화면은 로컬 프로젝트를 섞지 않는다', async () => {
    vi.stubGlobal('aiStro', { ipc: mockIpc(studioReplies).ipc });
    const idle = studioProps({ workspaceMode: 'local', remoteConnectionState: { ...connectedState, status: 'disconnected' } });
    const idleStudio = mountHooks(() => Studio(idle as never) as unknown as El).render();
    const idleTree = (await mountLocalStudio(idleStudio)).result;
    const idleRail = one(idleTree, ProjectRail);
    expect(idleRail.props).toMatchObject({ projects: [LOCAL], showRemoteModeToggle: false });
    expect(renderToStaticMarkup(createElement(ProjectRail, idleRail.props as never))).not.toContain('proj-remote-pc');

    const waiting = studioProps({ activeRemoteProject: REMOTE, remoteIpc: null });
    const element = mountHooks(() => Studio(waiting as never) as unknown as El).render();
    const view = mountHooks(() => (element.type as (p: unknown) => unknown)(element.props)).render();
    expect(one(view, ProjectRail).props).toMatchObject({ projects: [REMOTE], showRemoteModeToggle: true });
    expect(findAll(view, (el) => el.type === 'main')).toHaveLength(0);
  });
});

/** App을 원격 브리지 가짜와 함께 띄운다. `remoteSession`이 없으면 저장 세션 복원 경로를 탄다. */
function mountApp(localProjects: readonly ProjectSummary[], external: boolean) {
  const saved = {
    hostId: 'host-1', deviceId: 'device-1', deviceSecret: '22'.repeat(32), accessToken: 'a', refreshToken: 'r',
    hostName: '거실 PC', lanUrl: 'http://192.168.0.2:48712', savedAt: 1,
  };
  const local = mockIpc({
    'setup:diagnose': () => ({ tools: [] }),
    'project:list': () => ({ projects: localProjects }),
    'remote-client:session-load': () => ({ session: saved }),
    'remote-client:session-clear': () => ({ ok: true }),
  });
  const remote = mockIpc({ 'project:list': () => ({ projects: [REMOTE] }) });
  vi.stubGlobal('aiStro', { ipc: local.ipc });
  const bridge = {
    listener: (_: unknown): void => undefined,
    options: undefined as undefined | {
      onTotpPrompt: (channel: string, reason: string) => Promise<string | null>;
      onSendError?: (channel: string, error: Error) => void;
    },
    disconnect: vi.fn(),
  };
  remoteFactory.create = (options) => {
    bridge.options = options as never;
    return {
      ipc: remote.ipc,
      onConnectionStateChange: (fn: (state: unknown) => void) => { bridge.listener = fn; return () => undefined; },
      connect: async () => undefined,
      disconnect: bridge.disconnect,
    };
  };
  const props = external ? { remoteSession: { deviceId: 'device-1' } as never } : {};
  const app = mountHooks(() => App(props) as unknown);
  return { app, local, remote, bridge };
}

const studioOf = (tree: unknown) => findAll(tree, (el) => el.props.onToggleWorkspaceMode !== undefined)[0]!;

describe('TASK-680 REQ-1 — App 화면 모드와 연결 유지', () => {
  it('로컬 화면이 기본이고, 전환해도 세션을 지우지 않으며, 연결 해제만 세션을 지운다', async () => {
    const { app, local, bridge } = mountApp([LOCAL], true);
    app.render();
    await app.settle();
    bridge.listener(connectedState);
    let tree = await app.settle();
    const banners = () => findAll(tree, (el) => el.type === RemoteStatusBanner);

    expect(studioOf(tree).props).toMatchObject({ workspaceMode: 'local', activeRemoteProject: undefined });
    expect(banners()).toHaveLength(0);
    expect(one(tree, TitleBar).props).toMatchObject({ projects: [LOCAL], activeId: LOCAL.id });

    (studioOf(tree).props.onToggleWorkspaceMode as () => void)();
    tree = await app.settle();
    expect(studioOf(tree).props).toMatchObject({ workspaceMode: 'remote', activeRemoteProject: REMOTE });
    expect(banners()).toHaveLength(1);
    expect(one(tree, TitleBar).props).toMatchObject({ projects: [REMOTE], activeId: REMOTE.id, projectName: REMOTE.name });

    (banners()[0]!.props.onSwitchToLocal as () => void)();
    tree = await app.settle();
    expect(studioOf(tree).props.workspaceMode).toBe('local');
    expect(banners()).toHaveLength(0);
    expect(local.calls).not.toContain('remote-client:session-clear');
    expect(bridge.disconnect).not.toHaveBeenCalled();

    (studioOf(tree).props.onSwitchToLocal as () => void)();
    tree = await app.settle();
    expect(local.calls).toContain('remote-client:session-clear');
    expect(bridge.disconnect).toHaveBeenCalled();
    expect(studioOf(tree).props).toMatchObject({ workspaceMode: 'local', remoteProjects: [] });
  });

  it('로컬 0개면 원격 화면으로 한 번만 들어가고, 배너 E-STOP이 원격 PC로 나간다', async () => {
    const { app, local, remote, bridge } = mountApp([], true);
    app.render();
    await app.settle();
    bridge.listener(connectedState);
    let tree = await app.settle();

    expect(studioOf(tree).props).toMatchObject({ workspaceMode: 'remote', remoteIpc: remote.ipc, activeRemoteProject: REMOTE });
    const banner = () => one(tree, RemoteStatusBanner);
    (banner().props.onEstop as () => void)();
    expect(remote.sent).toEqual([['chain:estop', { active: true }]]);
    remote.emit('chain:estop-state', { active: true });
    tree = app.render();
    expect(banner().props.estopActive).toBe(true);
    (banner().props.onEstop as () => void)();
    expect(remote.sent.at(-1)).toEqual(['chain:estop', { active: false }]);
    expect(local.calls).not.toContain('chain:estop');

    (studioOf(tree).props.onToggleWorkspaceMode as () => void)();
    tree = await app.settle();
    expect(studioOf(tree).props.workspaceMode).toBe('local');
  });
});

describe('TASK-680 REQ-2 — 원격 OTP 모달과 전송 실패 안내', () => {
  it('createDesktopRemoteSession은 콜백을 auth에 넘기고, 없으면 기존처럼 취소한다', async () => {
    const credentials = { hostId: 'h', deviceId: 'd', deviceSecret: 's', accessToken: 'a', refreshToken: 'r', baseUrl: 'http://127.0.0.1:1' };
    const plain = createDesktopRemoteSession(credentials).auth;
    await expect(plain.onTotpPrompt('c', 'r')).resolves.toBeNull();
    expect(plain.onSendError).toBeUndefined();
    const onTotpPrompt = vi.fn(async () => '123456');
    const onSendError = vi.fn();
    const wired = createDesktopRemoteSession(credentials, { onTotpPrompt, onSendError }).auth;
    await expect(wired.onTotpPrompt('c', 'r')).resolves.toBe('123456');
    expect(wired.onSendError).toBe(onSendError);
  });

  it('복원한 세션의 OTP 요청은 순서대로 모달에 뜨고, 로컬 전환은 남은 요청을 취소한다', async () => {
    const { app, bridge } = mountApp([LOCAL], false);
    app.render();
    await app.settle();
    bridge.listener(connectedState);
    let tree = await app.settle();
    (studioOf(tree).props.onToggleWorkspaceMode as () => void)();
    tree = await app.settle();

    const first = bridge.options!.onTotpPrompt('chat:send', '승인 허용');
    const second = bridge.options!.onTotpPrompt('chat:send', '권한 변경');
    const third = bridge.options!.onTotpPrompt('chat:send', '게이트 전송');
    tree = app.render();
    expect(one(tree, RemoteTotpModal).props.reason).toBe('승인 허용');
    expect(studioOf(tree).props.inert).toBe(true);
    (one(tree, RemoteTotpModal).props.onDone as (code: string | null) => void)('123456');
    await expect(first).resolves.toBe('123456');
    tree = app.render();
    expect(one(tree, RemoteTotpModal).props.reason).toBe('권한 변경');
    (studioOf(tree).props.onToggleWorkspaceMode as () => void)();
    await expect(second).resolves.toBeNull();
    await expect(third).resolves.toBeNull();
    tree = app.render();
    expect(findAll(tree, (el) => el.type === RemoteTotpModal)).toHaveLength(0);
  });

  it('모달은 6자리일 때만 확인을 보내고 Esc는 취소하며 전파를 막는다', () => {
    const onDone = vi.fn();
    const modal = mountHooks(() => RemoteTotpModal({ reason: '승인 허용', onDone }) as unknown as El);
    let tree = modal.render();
    const form = () => findAll(tree, (el) => el.type === 'form')[0]!;
    const submit = () => (form().props.onSubmit as (e: unknown) => void)({ preventDefault: () => undefined });
    const type = (value: string) => {
      (findAll(tree, (el) => el.type === 'input')[0]!.props.onChange as (e: unknown) => void)({ target: { value } });
      tree = modal.render();
    };
    type('12ab3');
    submit();
    expect(onDone).not.toHaveBeenCalled();
    type('123456');
    submit();
    expect(onDone).toHaveBeenLastCalledWith('123456');
    const stopPropagation = vi.fn();
    (form().props.onKeyDown as (e: unknown) => void)({ key: 'Escape', stopPropagation });
    expect(stopPropagation).toHaveBeenCalled();
    expect(onDone).toHaveBeenLastCalledWith(null);
  });

  it('전송 실패는 닫을 수 있는 alert로 사유를 보인다', async () => {
    const { app, bridge } = mountApp([LOCAL], false);
    app.render();
    await app.settle();
    bridge.listener(connectedState);
    let tree = await app.settle();
    (studioOf(tree).props.onToggleWorkspaceMode as () => void)();
    tree = await app.settle();
    bridge.options!.onSendError!('chain:estop', new Error('원격 IPC send 실패 (HTTP 403)'));
    tree = app.render();
    const alerts = () => findAll(tree, (el) => el.props.role === 'alert');
    expect(alerts()).toHaveLength(1);
    expect(textOf(alerts()[0])).toContain('HTTP 403');
    (findAll(alerts()[0], (el) => el.type === 'button')[0]!.props.onClick as () => void)();
    tree = app.render();
    expect(alerts()).toHaveLength(0);
  });
});

describe('TASK-680 REQ-3 — 설정 도우미 블록은 하나다', () => {
  it('SettingsView 소스와 렌더 결과에 helper 화면이 1개뿐이다', () => {
    expect(read('components/views/SettingsView.tsx').match(/tab === 'helper' && !isRemote/g)).toHaveLength(1);
    vi.unstubAllGlobals();
    const global = mountHooks(() => useGlobal()).render();
    const noop = () => undefined;
    const html = renderToStaticMarkup(createElement(SettingsView, {
      policy: null, diagnose: null, theme: 'nocturne', global, projectId: '', initialTab: 'helper',
      onTheme: noop, onPolicy: noop, onOpenSetup: noop,
    } as never));
    expect(html.match(/data-testid="client-setup-helper-view"/g)).toHaveLength(1);
  });
});

/* ───────── 5. DEC-33 ───────── */

describe('DEC-33 — 수정 파일에 인라인 style·새 HEX 색상이 없다', () => {
  it('TSX에 style= 속성이 없다', () => {
    for (const file of [
      'App.tsx', 'components/shell/Studio.tsx', 'components/views/SettingsView.tsx', 'components/preview/PreviewPane.tsx',
      'components/session/Composer.tsx', 'components/settings/DriveBackupPanel.tsx', 'components/project/ProjectManageModal.tsx',
      'components/shell/ProjectRail.tsx', 'components/setup/ClientSetupHelperView.tsx',
    ]) {
      expect(read(file), file).not.toMatch(/\sstyle=\{/);
    }
  });

  it('이번에 고친 CSS 규칙에 HEX 색상이 없다', () => {
    const rules = [
      rule(read('styles/base.css'), '.app-shell'),
      rule(read('styles/base.css'), '.app-content'),
      rule(read('styles/v20-remote-mobile.css'), '.remote-status-banner'),
      rule(read('styles/v20-remote-mobile.css'), '.v250-totp-modal'),
      rule(read('styles/v20-remote-mobile.css'), '.v250-totp-input'),
      rule(read('styles/v20-remote-mobile.css'), '.v250-remote-send-error'),
      rule(read('styles/v244-setup-helper.css'), '.inspector.helper-sidebar'),
      rule(read('styles/v244-setup-helper.css'), '.helper-shell.is-sidebar .helper-quick-chips'),
      rule(read('styles/layout.css'), '.inset-canvas.with-helper'),
      rule(read('styles/layout.css'), '.inset-canvas.with-helper.has-resizer'),
      rule(read('styles/v201-beta-features.css'), '.studio-shell.v201-remote-workspace'),
      rule(read('styles/v201-beta-features.css'), '.v201-remote-project'),
    ];
    for (const body of rules) {
      expect(body).not.toBe('');
      expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
