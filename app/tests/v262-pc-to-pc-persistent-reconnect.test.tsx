/**
 * TASK-729 (DEC-681): PC↔PC 페어링은 명시적 해제 전까지 유지되고, 끊기면 바로 다시 연결한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PcToPcConnectPanel } from '../src/renderer/components/remote/PcToPcConnectPanel';
import { RemoteStatusBanner } from '../src/renderer/components/remote/RemoteStatusBanner';
import type { RemoteConnectionState } from '../src/renderer/remote/remote-bridge';
import { createDesktopRemoteSession, type RemotePairedCredentials } from '../src/renderer/remote/remote-session';

const stateStore = new Map<string, unknown>();
const refStore = new Map<string, { current: unknown }>();
let pathParts: string[] = [];
let hookIndex = 0;
let harness = false;

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!harness) return react.useState(initial);
      const key = `${pathParts.join('/')}#${hookIndex++}`;
      if (!stateStore.has(key)) {
        stateStore.set(key, typeof initial === 'function' ? (initial as () => unknown)() : initial);
      }
      const set = (value: unknown) => {
        const prev = stateStore.get(key);
        stateStore.set(key, typeof value === 'function' ? (value as (p: unknown) => unknown)(prev) : value);
      };
      return [stateStore.get(key), set];
    },
    useMemo: (factory: () => unknown, deps?: readonly unknown[]) => (harness ? factory() : react.useMemo(factory, deps ?? [])),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]) =>
      harness ? fn : react.useCallback(fn, deps ?? []),
    useRef: (initial: unknown) => {
      if (!harness) return react.useRef(initial);
      const key = `${pathParts.join('/')}#${hookIndex++}`;
      if (!refStore.has(key)) refStore.set(key, { current: initial });
      return refStore.get(key)!;
    },
    useId: () => (harness ? 'task-729-id' : react.useId()),
    useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!harness) return react.useEffect(fn, deps);
    },
    useSyncExternalStore: <T,>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T, getServerSnapshot?: () => T) =>
      (harness ? getSnapshot() : react.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)),
  };
});

interface VNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function expand(node: unknown, path: string): unknown {
  if (Array.isArray(node)) return node.map((child, index) => expand(child, `${path}/${index}`));
  if (node === null || typeof node !== 'object') return node;
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  if (!el.props) return node;
  const props: Record<string, unknown> = { ...el.props };
  if (typeof el.type === 'function') {
    const savedParts = pathParts;
    const savedIndex = hookIndex;
    pathParts = [...pathParts, `${(el.type as { name?: string }).name ?? 'fn'}:${path}`];
    hookIndex = 0;
    try {
      return expand((el.type as (next: Record<string, unknown>) => unknown)(props), path);
    } finally {
      pathParts = savedParts;
      hookIndex = savedIndex;
    }
  }
  if (props.children !== undefined) props.children = expand(props.children, path);
  return { type: el.type, props };
}

function mount(element: ReactElement) {
  stateStore.clear();
  refStore.clear();
  harness = true;
  return {
    render: () => {
      pathParts = [];
      hookIndex = 0;
      return expand(element, 'root');
    },
  };
}

function findAll(node: unknown, pred: (n: VNode) => boolean, out: VNode[] = []): VNode[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out);
    return out;
  }
  if (node === null || typeof node !== 'object') return out;
  const current = node as VNode;
  if (current.props && pred(current)) out.push(current);
  if (current.props?.children !== undefined) findAll(current.props.children, pred, out);
  return out;
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as VNode).props.children);
  return '';
}

function findButton(tree: unknown, label: string): VNode {
  const found = findAll(tree, (node) => node.type === 'button' && textOf(node).includes(label));
  if (found.length === 0) throw new Error(`button not found: ${label}`);
  return found[0]!;
}

const rendererSrc = (rel: string) => readFileSync(resolve(__dirname, '../src/renderer', rel), 'utf8');

const DISCONNECTED: RemoteConnectionState = {
  status: 'disconnected',
  endpoint: null,
  reconnectAttempt: 0,
  lastSeq: 4,
  lastError: '집 PC가 응답하지 않습니다.',
};

const RECONNECTING: RemoteConnectionState = {
  status: 'reconnecting',
  endpoint: null,
  reconnectAttempt: 2,
  lastSeq: 4,
  lastError: '자동 재연결 대기 중',
};

const CREDENTIALS: RemotePairedCredentials = {
  hostId: 'host-729',
  deviceId: 'device-729',
  deviceSecret: 'cd'.repeat(32),
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  baseUrl: 'https://host-729.example',
  lanUrl: 'http://192.168.0.29:48712',
  namedTunnelUrl: 'https://host-729.example',
  gistId: 'gist729',
};

afterEach(() => {
  harness = false;
  stateStore.clear();
  refStore.clear();
});

describe('REQ-1: 데스크톱 세션은 끊겨도 페어링을 지우지 않고 LAN 재시도를 유지한다', () => {
  it('probePreferredLan은 일시 오류 뒤에도 clear() 전까지 인증과 엔드포인트 재시도를 유지한다', async () => {
    let online = false;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      if (!online) throw new TypeError('offline');
      const url = String(input);
      if (url.includes('/api/v1/health')) return Response.json({ hostId: CREDENTIALS.hostId });
      if (url.includes('/api/v1/auth/refresh')) {
        return Response.json({ accessToken: 'access-2', refreshToken: 'refresh-2' });
      }
      throw new TypeError(url);
    });
    const onCredentialsUpdated = vi.fn();
    const session = createDesktopRemoteSession(CREDENTIALS, { fetchImpl, onCredentialsUpdated });

    expect(typeof session.auth.probePreferredLan).toBe('function');
    await expect(session.auth.probePreferredLan?.()).resolves.toBeNull();
    expect(await session.auth.getAccessToken()).toBe('access-1');
    await expect(session.auth.onAuthExpired()).resolves.toBe(false);
    expect(onCredentialsUpdated).not.toHaveBeenCalled();
    expect(await session.auth.resolveEndpoint?.()).toMatchObject({ url: CREDENTIALS.baseUrl });

    online = true;
    await expect(session.auth.probePreferredLan?.()).resolves.toMatchObject({
      mode: 'lan',
      url: CREDENTIALS.lanUrl,
    });
    expect(onCredentialsUpdated).toHaveBeenCalledWith(expect.objectContaining({
      deviceSecret: CREDENTIALS.deviceSecret,
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      lanUrl: CREDENTIALS.lanUrl,
      baseUrl: CREDENTIALS.lanUrl,
      namedTunnelUrl: CREDENTIALS.namedTunnelUrl,
      gistId: CREDENTIALS.gistId,
    }));
    await expect(session.auth.resolveEndpoint?.()).resolves.toMatchObject({
      mode: 'lan',
      url: CREDENTIALS.lanUrl,
    });
    await expect(session.auth.onAuthExpired()).resolves.toBe(true);
    expect(await session.auth.getAccessToken()).toBe('access-2');
    expect(onCredentialsUpdated).toHaveBeenLastCalledWith(expect.objectContaining({
      deviceSecret: CREDENTIALS.deviceSecret,
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      baseUrl: CREDENTIALS.lanUrl,
    }));

    session.clear();
    await expect(session.auth.probePreferredLan?.()).resolves.toBeNull();
    await expect(session.auth.getAccessToken()).rejects.toThrow('종료');
    await expect(session.auth.onAuthExpired()).resolves.toBe(false);
  });
});

describe('REQ-2: 페어링이 남은 끊김 화면에서 지금 재연결할 수 있다', () => {
  it('paired + disconnected는 유지 배지와 재연결·해제 버튼을 보여주고 클릭을 전달한다', () => {
    const onReconnect = vi.fn();
    const onDisconnect = vi.fn();
    const view = mount(createElement(PcToPcConnectPanel, {
      paired: true,
      connectionState: DISCONNECTED,
      hostLabel: '거실 데스크탑',
      onReconnect,
      onDisconnect,
    }));
    const tree = view.render();
    expect(textOf(tree)).toContain('페어링 유지됨 · 연결 끊김');
    expect(textOf(tree)).toContain('거실 데스크탑');
    expect(textOf(tree)).toContain('집 PC가 응답하지 않습니다.');
    expect(textOf(tree)).not.toContain('로컬 모드 (미연결)');
    (findButton(tree, '지금 재연결 시도').props.onClick as () => void)();
    (findButton(tree, '연결 해제 · 로컬 모드로 전환').props.onClick as () => void)();
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('reconnecting에서도 재연결 버튼을 주고, 미페어링 끊김은 기존 안내를 유지한다', () => {
    const onReconnect = vi.fn();
    const reconnecting = mount(createElement(PcToPcConnectPanel, {
      paired: true,
      connectionState: RECONNECTING,
      onReconnect,
    }));
    const reconnectingTree = reconnecting.render();
    expect(textOf(reconnectingTree)).toContain('지금 재연결 시도');
    (findButton(reconnectingTree, '지금 재연결 시도').props.onClick as () => void)();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    const unpaired = mount(createElement(PcToPcConnectPanel, { connectionState: DISCONNECTED }));
    const unpairedTree = unpaired.render();
    expect(textOf(unpairedTree)).toContain('로컬 모드 (미연결)');
    expect(textOf(unpairedTree)).toContain('1단계 빠른 연결');
    expect(textOf(unpairedTree)).not.toContain('페어링 유지됨 · 연결 끊김');
    expect(textOf(unpairedTree)).not.toContain('지금 재연결 시도');
  });

  it('RemoteStatusBanner는 끊김·재연결 중 재연결 시도를 호출한다', () => {
    const onReconnect = vi.fn();
    const onSwitchToLocal = vi.fn();
    const disconnected = RemoteStatusBanner({
      state: DISCONNECTED,
      paired: true,
      onReconnect,
      onSwitchToLocal,
    });
    expect(textOf(disconnected)).toContain('재연결 시도');
    expect(textOf(disconnected)).toContain('로컬 모드로 전환');
    (findButton(disconnected, '재연결 시도').props.onClick as () => void)();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    const reconnecting = RemoteStatusBanner({
      state: RECONNECTING,
      onReconnect,
      onSwitchToLocal,
    });
    (findButton(reconnecting, '재연결 시도').props.onClick as () => void)();
    expect(onReconnect).toHaveBeenCalledTimes(2);

    const connected = RemoteStatusBanner({
      state: {
        status: 'connected',
        endpoint: { url: 'http://192.168.0.29:48712', mode: 'lan', latencyMs: 3 },
        reconnectAttempt: 0,
        lastSeq: 1,
        lastError: null,
      },
      paired: true,
      onReconnect,
      onSwitchToLocal,
    });
    expect(textOf(connected)).not.toContain('재연결 시도');
  });
});

describe('REQ-3: App·Studio·Settings 배선과 DEC-33', () => {
  it('페어링 유지 시 PC 버튼·재연결 콜백을 넘기고, 세션 삭제는 명시적 해제에만 있다', () => {
    const app = rendererSrc('App.tsx');
    const studio = rendererSrc('components/shell/Studio.tsx');
    const settings = rendererSrc('components/views/SettingsView.tsx');
    const session = rendererSrc('remote/remote-session.ts');
    const switchBody = app.slice(app.indexOf('const switchToLocal'), app.indexOf('const submitRemotePairing'));

    expect(app).toContain("const hasPairedRemote = bootstrapMode.mode === 'remote' && Boolean(effectiveRemoteAuth);");
    expect(app).toContain('const standaloneLocal = !remoteMode && !remoteConnected && !hasPairedRemote;');
    expect(app).toContain('remotePaired={hasPairedRemote}');
    expect(app).toContain('onReconnectRemote={reconnectRemoteHost}');
    expect(app).toContain('paired={hasPairedRemote}');
    expect(app).toContain('onReconnect={reconnectRemoteHost}');
    expect(app).toContain('latestSavedSessionRef');
    expect(app).toContain('void remoteBridgeRef.current.connect().catch(() => undefined)');
    expect(app).toContain("ipc.invoke('remote-client:session-load', {})");
    expect(switchBody).toContain("ipc.invoke('remote-client:session-clear', {})");
    expect(switchBody).toContain('clearRemoteMode()');
    expect(app.split("remote-client:session-clear").length - 1).toBe(1);
    expect(app.split('clearRemoteMode()').length - 1).toBe(1);

    expect(studio).toContain('props.remotePaired === true');
    expect(studio).toContain('remotePaired={props.remotePaired}');
    expect(studio).toContain('onReconnectRemote={props.onReconnectRemote}');
    expect(settings).toContain('paired={remotePaired}');
    expect(settings).toContain('onReconnect={onReconnectRemote}');
    expect(session).toContain('probePreferredLan');
    expect(session).toContain('if (secret === null) return null');
    expect(session).toContain('probePairedLanEndpoint(currentCredentials, secret, sessionDeps)');
  });

  it('변경 화면 파일에 인라인 style=과 하드코딩 HEX가 없다', () => {
    for (const rel of [
      'App.tsx',
      'components/remote/PcToPcConnectPanel.tsx',
      'components/remote/RemoteStatusBanner.tsx',
      'components/views/SettingsView.tsx',
      'components/shell/Studio.tsx',
    ]) {
      const code = rendererSrc(rel);
      expect(code, rel).not.toMatch(/\bstyle=\{/);
      expect(code, rel).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
