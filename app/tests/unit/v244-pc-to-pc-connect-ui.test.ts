/**
 * TASK-676 (DEC-653 · Q-448: 3안): PC ↔ PC 원격 연결 독립 탭 분리 · 1클릭 코드 연결 · 좌측 레일 바로가기 · 방화벽 안내 회귀 TDD.
 * - REQ-1: PcToPcConnectPanel.tsx + v244-pc-connect.css (1단계 코드 연결 · 실시간 검증 · 고급 수동 입력 · 연결 해제 · 호스트 설정 이동 · DEC-33)
 * - REQ-2: 전역 11탭(remote-pc) · ProjectRail [다른 PC 연결] 바로가기 · SettingsView/Studio/App 실배선
 * - REQ-3: RemoteHostPanel [PC 연결 코드 복사 (노트북용)] 강조 · 복사 안내 · Windows 방화벽 TCP 48712 1줄 명령 복사
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PcToPcConnectPanel } from '../../src/renderer/components/remote/PcToPcConnectPanel';
import { RemoteHostPanel } from '../../src/renderer/components/settings/RemoteHostPanel';
import { ProjectRail } from '../../src/renderer/components/shell/ProjectRail';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_PROJECTS, DEMO_QUOTA } from '../../src/renderer/data/demo';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import {
  DEFAULT_GLOBAL_SETTINGS,
  GLOBAL_SETTINGS_TABS,
  isTabAllowedInScope,
  type SettingsTabId,
} from '../../src/renderer/logic/settings';
import type { RemoteConnectionState } from '../../src/renderer/remote/remote-bridge';

/* ───────── 경량 React 훅 하네스(기존 UI TDD와 동일 패턴) ───────── */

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
    useId: () => (harness ? 'pc-test-id' : react.useId()),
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
  if (Array.isArray(node)) return node.map((child, idx) => expand(child, `${path}/${idx}`));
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
      return expand((el.type as (p: Record<string, unknown>) => unknown)(props), path);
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
  const render = () => {
    pathParts = [];
    hookIndex = 0;
    return expand(element, 'root');
  };
  return { render };
}

function findAll(node: unknown, pred: (n: VNode) => boolean, out: VNode[] = []): VNode[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out);
    return out;
  }
  if (node === null || typeof node !== 'object') return out;
  const n = node as VNode;
  if (n.props && pred(n)) out.push(n);
  if (n.props && n.props.children !== undefined) findAll(n.props.children, pred, out);
  return out;
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as VNode).props.children);
  }
  return '';
}

function findButton(tree: unknown, labelPart: string): VNode {
  const found = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(labelPart));
  if (found.length === 0) throw new Error(`button not found: ${labelPart}`);
  return found[0]!;
}

const VALID_QR_PAYLOAD_V2 = JSON.stringify({
  v: 2,
  s: 'pair-sess-244',
  c: 'AB12CD',
  k: 'secret-key-244-value',
  l: 'http://192.168.0.15:48712',
});

const CONNECTED_STATE: RemoteConnectionState = {
  status: 'connected',
  endpoint: { url: 'http://192.168.0.15:48712', mode: 'lan', latencyMs: 12 },
  reconnectAttempt: 0,
  lastSeq: 5,
  lastError: null,
};

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

function makeGlobalData(): GlobalData {
  return {
    settings: DEFAULT_GLOBAL_SETTINGS,
    quota: DEMO_QUOTA,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings: () => Promise.resolve(null),
    setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null,
    startShutdown: () => Promise.resolve(false),
    cancelShutdown: () => Promise.resolve(false),
    probe: () => Promise.resolve(true),
  };
}

afterEach(() => {
  harness = false;
  stateStore.clear();
  refStore.clear();
});

describe('REQ-1: PcToPcConnectPanel 1단계 코드 연결 · 검증 · 고급 수동 입력 · 연결 해제', () => {
  it('로컬 모드(미연결)에서 3단계 안내 · 기본 기기명 · 접힘식 고급 입력 · 호스트 설정 이동을 렌더링한다', () => {
    const html = renderToStaticMarkup(createElement(PcToPcConnectPanel, { onOpenHostSettings: noop }));
    expect(html).toContain('로컬 모드 (미연결)');
    expect(html).toContain('[PC 연결 코드 복사]');
    expect(html).toContain('value="내 보조 PC"');
    expect(html).toContain('바로 연결');
    expect(html).toContain('고급: 주소 · 페어링 코드 직접 입력');
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(html).toContain('원격 호스트 설정으로 이동');
  });

  it('유효한 연결 코드를 붙여넣으면 준비 완료 배지가 뜨고 [바로 연결] 제출 시 onConnect(mode="qr")를 호출한다', () => {
    const onConnect = vi.fn();
    const { render } = mount(createElement(PcToPcConnectPanel, { onConnect, initialDeviceName: '거실 노트북' }));
    let tree = render();

    const textarea = findAll(tree, (n) => n.type === 'textarea')[0]!;
    (textarea.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: VALID_QR_PAYLOAD_V2 } });
    tree = render();

    expect(findAll(tree, (n) => n.props['data-testid'] === 'pc-connect-code-valid')).toHaveLength(1);
    expect(textOf(tree)).toContain('준비 완료');
    expect(textOf(tree)).toContain('집 Wi-Fi(LAN)');

    const quickForm = findAll(tree, (n) => n.type === 'form')[0]!;
    (quickForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: noop });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect).toHaveBeenCalledWith({
      mode: 'qr',
      deviceName: '거실 노트북',
      totpCode: '',
      qrPayload: {
        v: 2,
        pairSessionId: 'pair-sess-244',
        pairCode: 'AB12CD',
        pairSecret: 'secret-key-244-value',
        lanUrl: 'http://192.168.0.15:48712',
      },
    });
  });

  it('깨진 연결 코드를 붙여넣으면 실시간 경고가 뜨고 [바로 연결] 제출을 차단한다', () => {
    const onConnect = vi.fn();
    const { render } = mount(createElement(PcToPcConnectPanel, { onConnect }));
    let tree = render();

    const textarea = findAll(tree, (n) => n.type === 'textarea')[0]!;
    (textarea.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'not-a-valid-json-code' } });
    tree = render();

    expect(findAll(tree, (n) => n.props['data-testid'] === 'pc-connect-code-invalid')).toHaveLength(1);

    const quickForm = findAll(tree, (n) => n.type === 'form')[0]!;
    (quickForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: noop });
    tree = render();

    expect(onConnect).not.toHaveBeenCalled();
    expect(findAll(tree, (n) => n.props['data-testid'] === 'pc-connect-error')).toHaveLength(1);
    expect(textOf(tree)).toContain('올바른 PC 연결 코드가 아닙니다');
  });

  it('선택 Google OTP 6자리 입력 시 함께 전달하고 6자리 미만이면 제출을 차단한다', () => {
    const onConnect = vi.fn();
    const { render } = mount(createElement(PcToPcConnectPanel, { onConnect }));
    let tree = render();

    const textarea = findAll(tree, (n) => n.type === 'textarea')[0]!;
    (textarea.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: VALID_QR_PAYLOAD_V2 } });
    const otpInput = findAll(tree, (n) => n.type === 'input' && n.props.inputMode === 'numeric')[0]!;
    (otpInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '123' } });
    tree = render();

    let quickForm = findAll(tree, (n) => n.type === 'form')[0]!;
    (quickForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: noop });
    tree = render();
    expect(onConnect).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain('6자리 숫자');

    const otpInput2 = findAll(tree, (n) => n.type === 'input' && n.props.inputMode === 'numeric')[0]!;
    (otpInput2.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '654321' } });
    tree = render();
    quickForm = findAll(tree, (n) => n.type === 'form')[0]!;
    (quickForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: noop });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect.mock.calls[0]?.[0]).toMatchObject({ mode: 'qr', totpCode: '654321' });
  });

  it('고급 수동 입력에서 사설 LAN 주소와 6자리 코드를 제출하면 onConnect(mode="manual")를 호출한다', () => {
    const onConnect = vi.fn();
    const { render } = mount(createElement(PcToPcConnectPanel, { onConnect }));
    let tree = render();

    const urlInput = findAll(tree, (n) => n.type === 'input' && n.props.type === 'url')[0]!;
    const codeInput = findAll(tree, (n) => n.type === 'input' && n.props.className === 'input pc-connect-code-input')[0]!;
    (urlInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'http://192.168.0.24:48712' } });
    (codeInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'a1b2c3' } });
    tree = render();

    const manualForm = findAll(tree, (n) => n.type === 'form')[1]!;
    (manualForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: noop });

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect).toHaveBeenCalledWith({
      mode: 'manual',
      deviceName: '내 보조 PC',
      totpCode: '',
      hostUrl: 'http://192.168.0.24:48712',
      pairCode: 'A1B2C3',
    });
  });

  it('고급 수동 입력에서 공인 HTTP 주소나 6자리 미만 코드는 검증 경고 후 차단한다', () => {
    const onConnect = vi.fn();
    const { render } = mount(createElement(PcToPcConnectPanel, { onConnect }));
    let tree = render();

    const urlInput = findAll(tree, (n) => n.type === 'input' && n.props.type === 'url')[0]!;
    (urlInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'http://public.example.com:48712' } });
    tree = render();

    const manualForm = findAll(tree, (n) => n.type === 'form')[1]!;
    (manualForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: noop });
    tree = render();

    expect(onConnect).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain('호스트 주소 형식이 올바르지 않습니다');
  });

  it('연결됨 상태에서 호스트 이름·원격 프로젝트 수를 보여주고 [연결 해제 · 로컬 모드로 전환] 클릭 시 onDisconnect를 호출한다', () => {
    const onDisconnect = vi.fn();
    const onOpenHostSettings = vi.fn();
    const { render } = mount(
      createElement(PcToPcConnectPanel, {
        connectionState: CONNECTED_STATE,
        hostLabel: '집 데스크톱 PC',
        remoteProjectCount: 3,
        onDisconnect,
        onOpenHostSettings,
      }),
    );
    const tree = render();
    const txt = textOf(tree);

    expect(txt).toContain('연결됨 · LAN 직결 (12ms)');
    expect(txt).toContain('집 데스크톱 PC');
    expect(txt).toContain('3개');

    const disconnectBtn = findButton(tree, '연결 해제 · 로컬 모드로 전환');
    (disconnectBtn.props.onClick as () => void)();
    expect(onDisconnect).toHaveBeenCalledTimes(1);

    const hostBtn = findButton(tree, '원격 호스트 설정으로 이동');
    (hostBtn.props.onClick as () => void)();
    expect(onOpenHostSettings).toHaveBeenCalledTimes(1);
  });

  it('DEC-33: PcToPcConnectPanel · ProjectRail · RemoteHostPanel에 인라인 style= 0건, v244-pc-connect.css에 하드코딩 HEX 0건', () => {
    for (const rel of [
      'components/remote/PcToPcConnectPanel.tsx',
      'components/shell/ProjectRail.tsx',
      'components/settings/RemoteHostPanel.tsx',
    ]) {
      expect(src(rel), rel).not.toMatch(/\bstyle=\{/);
    }
    const css = src('styles/v244-pc-connect.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
    expect(css).toContain('var(--accent)');
    expect(css).toContain('var(--bg-terminal)');
  });
});

describe('REQ-2: 전역 12탭(remote-pc) 분리 · 좌측 ProjectRail 바로가기 · SettingsView/Studio/App 실배선', () => {
  it('GLOBAL_SETTINGS_TABS가 12탭이며 remote-host 바로 다음에 remote-pc(다른 PC 연결)가 배치된다', () => {
    expect(GLOBAL_SETTINGS_TABS).toHaveLength(12);
    const hostIdx = GLOBAL_SETTINGS_TABS.findIndex((t) => t.id === 'remote-host');
    expect(hostIdx).toBeGreaterThan(-1);
    expect(GLOBAL_SETTINGS_TABS[hostIdx + 1]).toEqual({
      id: 'remote-pc',
      label: '다른 PC 연결 (PC ↔ PC)',
      hint: '노트북·보조 PC에서 집 메인 PC 접속 · 연결 해제',
    });
    expect(isTabAllowedInScope('remote-pc', 'global')).toBe(true);
    expect(isTabAllowedInScope('remote-pc', 'project')).toBe(true);
  });

  it('ProjectRail 하단 `PC` 버튼은 ⚙ 바로 위에 조건부로만 뜨고, 클릭하면 화면 모드를 전환한다', () => {
    const onToggleWorkspaceMode = vi.fn();
    const base = {
      projects: DEMO_PROJECTS,
      activeId: DEMO_PROJECTS[0]!.id,
      pendingCount: 0,
      onSelect: noop,
      onCreate: noop,
      onManage: noop,
      onSettings: noop,
      onToggleWorkspaceMode,
    };
    expect(renderToStaticMarkup(createElement(ProjectRail, base))).not.toContain('proj-remote-pc');

    const html = renderToStaticMarkup(createElement(ProjectRail, { ...base, showRemoteModeToggle: true, remoteConnected: true }));
    const pcIdx = html.indexOf('proj-remote-pc');
    expect(pcIdx).toBeGreaterThan(-1);
    expect(html.indexOf('proj-gear')).toBeGreaterThan(pcIdx);
    expect(html).toContain('proj-remote-pc-dot');
    expect(html).toContain('title="원격 모드로 전환"');

    const { render } = mount(createElement(ProjectRail, { ...base, showRemoteModeToggle: true, workspaceMode: 'remote' }));
    const pcBtn = findAll(render(), (n) => n.type === 'button' && String(n.props.className ?? '').includes('proj-remote-pc'))[0]!;
    expect(pcBtn.props.title).toBe('로컬 모드로 전환');
    expect(String(pcBtn.props.className)).toContain('active');
    (pcBtn.props.onClick as () => void)();
    expect(onToggleWorkspaceMode).toHaveBeenCalledTimes(1);
  });

  it('SettingsView remote-pc 탭에서 PcToPcConnectPanel을 렌더하고 [원격 호스트 설정으로 이동] 클릭 시 remote-host 탭으로 전환한다', () => {
    const onSubmitRemotePairing = vi.fn();
    const onSwitchToLocal = vi.fn();
    const { render } = mount(
      createElement(SettingsView, {
        policy: null,
        diagnose: DEMO_DIAGNOSE,
        theme: 'nocturne',
        global: makeGlobalData(),
        projectId: 'demo',
        initialTab: 'remote-pc' as SettingsTabId,
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
        remoteConnectionState: CONNECTED_STATE,
        remoteHostLabel: '집 메인 PC',
        remoteProjectCount: 2,
        onSubmitRemotePairing,
        onSwitchToLocal,
      }),
    );
    let tree = render();

    expect(findAll(tree, (n) => n.props['data-testid'] === 'pc-to-pc-connect-panel')).toHaveLength(1);
    expect(textOf(tree)).toContain('집 메인 PC');

    const disconnectBtn = findButton(tree, '연결 해제 · 로컬 모드로 전환');
    (disconnectBtn.props.onClick as () => void)();
    expect(onSwitchToLocal).toHaveBeenCalledTimes(1);

    const openHostBtn = findButton(tree, '원격 호스트 설정으로 이동');
    (openHostBtn.props.onClick as () => void)();
    tree = render();

    expect(findAll(tree, (n) => n.props['data-testid'] === 'pc-to-pc-connect-panel')).toHaveLength(0);
    expect(textOf(tree)).toContain('원격 호스트 (메인 PC)');
  });

  it('App.tsx와 Studio.tsx가 로컬 모드에서도 원격 클라이언트 props와 화면 모드 전환을 실배선한다', () => {
    const appSrc = src('App.tsx');
    expect(appSrc).toContain('remoteConnectionState={remoteConnectionState}');
    expect(appSrc).toContain('onSubmitRemotePairing={submitRemotePairing}');
    expect(appSrc).toContain('onSwitchToLocal={switchToLocal}');

    const studioSrc = src('components/shell/Studio.tsx');
    expect(studioSrc).toContain('onToggleWorkspaceMode={props.onToggleWorkspaceMode}');
    expect(studioSrc).toContain('remoteConnected={props.remoteConnectionState?.status === \'connected\'}');
    expect(studioSrc).toContain('onSubmitRemotePairing={props.onSubmitRemotePairing}');
    expect(studioSrc).toContain('onSwitchToLocal={props.onSwitchToLocal}');
  });
});

describe('REQ-3: RemoteHostPanel 1클릭 PC 연결 코드 복사 강조 · Windows 방화벽 TCP 48712 안내', () => {
  const pairingSession = {
    pairSessionId: 'pair-host-244',
    pairCode: 'XY98ZW',
    expiresAt: '2026-12-29T04:00:00Z',
    qrPayload: VALID_QR_PAYLOAD_V2,
  };

  it('[PC 연결 코드 복사 (노트북용)] 강조 버튼을 클릭하면 페이로드를 복사하고 다른 PC 연결 안내를 표시한다', async () => {
    const onCopyPayload = vi.fn().mockResolvedValue(undefined);
    const { render } = mount(
      createElement(RemoteHostPanel, {
        config: { enabled: true, tunnelMode: 'lan-only', port: 48712 },
        status: { running: true, port: 48712 },
        pairingSession,
        onCopyPayload,
      }),
    );
    let tree = render();
    const copyBtn = findButton(tree, 'PC 연결 코드 복사 (노트북용)');
    expect(String(copyBtn.props.className)).toContain('btn-accent');

    await (copyBtn.props.onClick as () => Promise<void>)();
    tree = render();

    expect(onCopyPayload).toHaveBeenCalledWith(VALID_QR_PAYLOAD_V2);
    expect(textOf(tree)).toContain('PC 연결 코드를 복사했습니다. 다른 PC의 `다른 PC 연결 (PC ↔ PC)` 화면에 붙여 넣어 바로 연결하세요.');
  });

  it('Windows 방화벽 1회 허용 안내와 TCP 포트 명령 줄·복사 버튼이 정상 동작한다', async () => {
    const onCopyFirewallCommand = vi.fn().mockResolvedValue(undefined);
    const { render } = mount(
      createElement(RemoteHostPanel, {
        config: { enabled: true, tunnelMode: 'lan-only', port: 49100 },
        status: { running: true, port: 49100 },
        onCopyFirewallCommand,
      }),
    );
    let tree = render();

    const expectedCmd =
      'New-NetFirewallRule -DisplayName "AI-Stro Remote Host (TCP 49100)" -Direction Inbound -Protocol TCP -LocalPort 49100 -Action Allow -Profile Private';
    const cmdEl = findAll(tree, (n) => n.props['data-testid'] === 'remote-host-firewall-cmd')[0]!;
    expect(textOf(cmdEl)).toBe(expectedCmd);
    expect(textOf(tree)).toContain('집 Wi-Fi 연결이 안 될 때 (Windows 방화벽 1회 허용)');

    const fwCopyBtn = findButton(tree, '방화벽 허용 명령 복사');
    await (fwCopyBtn.props.onClick as () => Promise<void>)();
    tree = render();

    expect(onCopyFirewallCommand).toHaveBeenCalledWith(expectedCmd);
    expect(textOf(tree)).toContain('방화벽 허용 명령을 복사했습니다');
  });
});
