/**
 * TASK-690 (`DEC-663` · `DEC-664` Wave 2-B UI 통합) 단위/회귀 테스트:
 * 1. peer-client-helpers: compareSemver · evaluatePcVersionGate · rewritePeerDownloadUrlToConnectedBase
 * 2. PeerActionConfirmModal: R2/R3 배지·명령 요약·[1회 허용]/[거절]/Esc
 * 3. PcToPcConnectPanel: 허용 단계 변경(peer-agent:local-config)·로컬 USB 기기 표시·버전 불일치 안내
 * 4. RemoteHostPanel: 온라인 피어 목록(peer-agent:list/changed)·allowLevel off 차단·device-patch 원격 패치(timeoutMs 180000)·require-approval 재승인
 * 5. App.tsx: 버전 불일치 시 원격 Studio 차단 + 원클릭 Windows 업데이터 + 피어 에이전트(sendPeerHello · R1 즉시 실행/URL 재매핑 · R3 모달 승인/거절)
 * 6. DEC-33: 변경 TSX 인라인 style= 0건, v244-pc-connect.css 하드코딩 HEX 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerAgentSummaryDto, ProjectSummary } from '../../contracts/ipc-channels';

type Deps = readonly unknown[] | undefined;
interface Instance {
  slots: unknown[];
  index: number;
  effects: (() => void)[];
  cleanups: (() => void)[];
}

const h = vi.hoisted(() => ({
  current: null as Instance | null,
  contexts: new Map<unknown, unknown>(),
  dirty: false,
}));
const remoteFactory = vi.hoisted(() => ({ create: null as null | ((options?: unknown) => unknown) }));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a: Deps, b: Deps) =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const slot = <T,>(create: () => T): T => {
    const instance = h.current!;
    const i = instance.index++;
    if (!(i in instance.slots)) instance.slots[i] = create();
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
    const inst = h.current!;
    inst.effects.push(() => {
      if (typeof s.cleanup === 'function') s.cleanup();
      s.cleanup = fn();
      if (typeof s.cleanup === 'function') inst.cleanups.push(s.cleanup);
    });
  };
  const R = react as unknown as Record<string, (...args: never[]) => unknown>;
  const pick = (name: string, harnessFn: (...args: never[]) => unknown) =>
    (...args: never[]) => (h.current ? harnessFn(...args) : R[name]!(...args));
  return {
    ...react,
    useState: pick('useState', ((initial: unknown) => {
      const s = slot(() => {
        const cell = {
          value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
          set: (_: unknown): void => undefined,
        };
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
    useId: pick('useId', (() => 'v260-id') as never),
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
  loadBootstrapMode: () => ({
    mode: 'remote',
    meta: { deviceId: 'device-1', deviceName: '집 메인 PC', hostId: 'host-1' },
  }),
}));

const {
  compareSemver,
  evaluatePcVersionGate,
  publishPcVersionGateUiState,
  rewritePeerDownloadUrlToConnectedBase,
} = await import('../../src/renderer/logic/peer-client-helpers');
const { PeerActionConfirmModal } = await import('../../src/renderer/components/remote/PeerActionConfirmModal');
const { PcToPcConnectPanel } = await import('../../src/renderer/components/remote/PcToPcConnectPanel');
const { RemoteHostPanel } = await import('../../src/renderer/components/settings/RemoteHostPanel');
const { App, PcVersionGateScreen } = await import('../../src/renderer/App');

interface El {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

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

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as El).props.children);
  return '';
}

function findButton(tree: unknown, labelPart: string): El {
  const found = findAll(tree, (el) => el.type === 'button' && textOf(el).includes(labelPart));
  if (found.length === 0) throw new Error(`button not found: ${labelPart}`);
  return found[0]!;
}

const activeCleanups: (() => void)[] = [];

function mountHooks<T>(body: () => T) {
  const instance: Instance = { slots: [], index: 0, effects: [], cleanups: [] };
  let result!: T;
  const render = () => {
    for (let i = 0; i < 40; i += 1) {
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
  const unmount = () => {
    for (const fn of instance.cleanups.splice(0)) fn();
  };
  activeCleanups.push(unmount);
  return { render, settle, unmount, get result() { return result; } };
}

function mockIpc(replies: Record<string, (request: unknown) => unknown> = {}) {
  const invoked: { channel: string; request: unknown }[] = [];
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  return {
    invoked,
    emit: (channel: string, payload: unknown) => {
      for (const fn of [...(listeners.get(channel) ?? [])]) fn(payload);
    },
    ipc: {
      on: (channel: string, fn: (payload: unknown) => void) => {
        const set = listeners.get(channel) ?? new Set();
        listeners.set(channel, set.add(fn));
        return () => set.delete(fn);
      },
      send: vi.fn(),
      invoke: (channel: string, request: unknown) => {
        invoked.push({ channel, request });
        const reply = replies[channel];
        return reply ? Promise.resolve(reply(request)) : new Promise(() => undefined);
      },
    } as never,
  };
}

const SAMPLE_PROJECT: ProjectSummary = {
  id: 'proj-main',
  name: '메인 프로젝트',
  initials: 'MP',
  dirPath: 'D:\\Projects\\proj-main',
  kitVersion: 'v2.6',
  orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
  roles: [{ rank: 'Head', dept: '지휘실', cli: 'codex', model: 'm', effort: 'high' }],
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-29T00:00:00Z',
};

beforeEach(() => {
  publishPcVersionGateUiState(null);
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
  for (const fn of activeCleanups.splice(0)) fn();
  publishPcVersionGateUiState(null);
  h.current = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('REQ-1: peer-client-helpers 순수 유틸', () => {
  it('compareSemver는 v 접두·공백·major/minor/patch를 정확히 비교한다', () => {
    expect(compareSemver('2.6.0', 'v2.6.0')).toBe(0);
    expect(compareSemver('  v2.6.1 ', '2.6.2')).toBe(-1);
    expect(compareSemver('2.10.0', '2.9.9')).toBe(1);
    expect(compareSemver('3.0.0', '2.99.99')).toBe(1);
    expect(compareSemver('2.6.0-rc.1', '2.6.0')).toBe(-1);
  });

  it('evaluatePcVersionGate는 checking · matched · host-newer · host-older를 정확히 판정한다', () => {
    expect(evaluatePcVersionGate('', '2.6.0', true)).toEqual({ status: 'checking', allowed: false });
    expect(evaluatePcVersionGate('2.6.0', null, true)).toEqual({ status: 'checking', allowed: false });
    expect(evaluatePcVersionGate('2.6.0', 'v2.6.0', true)).toEqual({ status: 'matched', allowed: true });
    expect(evaluatePcVersionGate('2.5.0', '2.6.0', true)).toEqual({
      status: 'host-newer',
      allowed: false,
      canOneClickUpdate: true,
    });
    expect(evaluatePcVersionGate('2.5.0', '2.6.0', false)).toEqual({
      status: 'host-newer',
      allowed: false,
      canOneClickUpdate: false,
    });
    expect(evaluatePcVersionGate('2.7.0', '2.6.0', true)).toEqual({
      status: 'host-older',
      allowed: false,
      canOneClickUpdate: false,
    });
  });

  it('rewritePeerDownloadUrlToConnectedBase는 클라이언트 업데이트 경로만 실제 연결 오리진으로 재매핑하고 비정상 경로는 보호한다', () => {
    expect(
      rewritePeerDownloadUrlToConnectedBase(
        'http://192.168.0.15:48712/api/v1/client-update/download?ticket=abc123&target=mobile',
        'https://demo-tunnel.trycloudflare.com',
      ),
    ).toBe('https://demo-tunnel.trycloudflare.com/api/v1/client-update/download?ticket=abc123&target=mobile');

    expect(
      rewritePeerDownloadUrlToConnectedBase(
        'http://192.168.0.15:48712/api/v1/client-update/apk/0123456789abcdef',
        'https://aistro.example.com/subpath',
      ),
    ).toBe('https://aistro.example.com/api/v1/client-update/apk/0123456789abcdef');

    // 다른 경로·비유효 프로토콜·깨진 URL은 원본 유지
    const otherPath = 'http://192.168.0.15:48712/api/v1/other?ticket=1';
    expect(rewritePeerDownloadUrlToConnectedBase(otherPath, 'https://aistro.example.com')).toBe(otherPath);
    const badProto = 'file:///C:/Windows/System32/cmd.exe';
    expect(rewritePeerDownloadUrlToConnectedBase(badProto, 'https://aistro.example.com')).toBe(badProto);
    expect(
      rewritePeerDownloadUrlToConnectedBase(
        'http://192.168.0.15:48712/api/v1/client-update/download?ticket=abc',
        'javascript:alert(1)',
      ),
    ).toBe('http://192.168.0.15:48712/api/v1/client-update/download?ticket=abc');
  });
});

describe('REQ-2: PeerActionConfirmModal · PcToPcConnectPanel 피어 허용 UI', () => {
  it('PeerActionConfirmModal은 R2/R3 배지·명령 전문을 표시하고 허용/거절/Esc 콜백을 호출한다', () => {
    const onApprove = vi.fn();
    const onReject = vi.fn();
    const r3Tree = PeerActionConfirmModal({
      request: {
        requestId: 'req-r3',
        action: 'peer:exec-shell',
        riskTier: 'R3',
        payload: { command: 'adb devices -l', cwd: 'C:\\Dev' },
        approved: false,
      },
      hostLabel: '집 메인 PC',
      onApprove,
      onReject,
    });
    expect(textOf(findAll(r3Tree, (el) => el.props['data-testid'] === 'peer-confirm-risk-badge')[0]!)).toBe('고위험');
    expect(textOf(r3Tree)).toContain('셸 명령 실행');
    expect(textOf(r3Tree)).toContain('adb devices -l');
    expect(textOf(r3Tree)).toContain('집 메인 PC');

    (findButton(r3Tree, '1회 허용').props.onClick as () => void)();
    expect(onApprove).toHaveBeenCalledTimes(1);
    (findButton(r3Tree, '거절').props.onClick as () => void)();
    expect(onReject).toHaveBeenCalledTimes(1);

    const dialog = findAll(r3Tree, (el) => el.props.role === 'dialog')[0]!;
    const stopPropagation = vi.fn();
    (dialog.props.onKeyDown as (e: { key: string; stopPropagation: () => void }) => void)({
      key: 'Escape',
      stopPropagation,
    });
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onReject).toHaveBeenCalledTimes(2);

    const r2Tree = PeerActionConfirmModal({
      request: {
        requestId: 'req-r2',
        action: 'peer:transfer-file',
        riskTier: 'R2',
        payload: { filename: 'release.zip', targetPath: 'staging/release.zip' },
        approved: false,
      },
      onApprove,
      onReject,
    });
    expect(textOf(findAll(r2Tree, (el) => el.props['data-testid'] === 'peer-confirm-risk-badge')[0]!)).toBe('주의');
    expect(textOf(r2Tree)).toContain('파일 전달');
    expect(textOf(r2Tree)).toContain('release.zip');
  });

  it('PcToPcConnectPanel은 로컬 USB 기기를 표시하고 허용 단계 변경 시 peer-agent:local-config를 호출한다', async () => {
    const local = mockIpc({
      'peer-agent:local-status': () => ({
        hostname: 'AUX-LAPTOP',
        platform: 'win32',
        appVersion: '2.5.0',
        allowLevel: 'off',
        adbAvailable: true,
        adbDevices: [{ serial: 'R5CT12345', state: 'device', model: 'Galaxy S24' }],
      }),
      'peer-agent:local-config': (req) => ({
        ok: true,
        allowLevel: (req as { allowLevel: string }).allowLevel,
      }),
    });
    vi.stubGlobal('aiStro', { ipc: local.ipc });

    const onInstallWindowsUpdate = vi.fn();
    const view = mountHooks(() =>
      PcToPcConnectPanel({
        connectionState: {
          status: 'connected',
          endpoint: { url: 'http://192.168.0.15:48712', mode: 'lan', latencyMs: 5 },
          reconnectAttempt: 0,
          lastSeq: 1,
          lastError: null,
        },
        hostLabel: '집 메인 PC',
        remoteProjectCount: 1,
        versionGateState: {
          active: true,
          gate: { status: 'host-newer', allowed: false, canOneClickUpdate: true },
          localVersion: '2.5.0',
          hostVersion: '2.6.0',
          checking: false,
          checkError: null,
          updateBusy: false,
          updateMessage: null,
          updateError: null,
        },
        onInstallWindowsUpdate,
      }),
    );
    view.render();
    let tree = await view.settle();

    expect(textOf(tree)).toContain('Galaxy S24');
    expect(textOf(tree)).toContain('R5CT12345');
    expect(textOf(tree)).toContain('AUX-LAPTOP');
    expect(textOf(tree)).toContain('메인 PC에서 v2.6.0 내려받아 업데이트');

    // 원클릭 업데이트 버튼 클릭 확인
    (findButton(tree, '메인 PC에서 v2.6.0 내려받아 업데이트').props.onClick as () => void)();
    expect(onInstallWindowsUpdate).toHaveBeenCalledTimes(1);

    // 허용 단계 'device-patch' 선택 시 IPC 호출 확인
    const patchRadio = findAll(tree, (el) => el.type === 'input' && el.props.type === 'radio' && el.props.value === 'device-patch')[0]!;
    await (patchRadio.props.onChange as () => Promise<void>)();
    tree = await view.settle();

    expect(local.invoked.some((c) => c.channel === 'peer-agent:local-config' && (c.request as { allowLevel: string }).allowLevel === 'device-patch')).toBe(true);
    expect(textOf(tree)).toContain('원격 제어 허용 단계를 저장했습니다.');
  });
});

describe('REQ-3: RemoteHostPanel 온라인 피어 PC 및 원격 APK 패치 UI', () => {
  const peerOff: PeerAgentSummaryDto = {
    deviceId: 'peer-off',
    hostname: 'OFFICE-NOTEBOOK',
    platform: 'win32',
    appVersion: '2.6.0',
    allowLevel: 'off',
    adbAvailable: true,
    adbDevices: [{ serial: 'USB-OFF-1', state: 'device', model: 'Pixel 8' }],
    lastSeenAt: 1000,
  };

  const peerPatch: PeerAgentSummaryDto = {
    deviceId: 'peer-patch',
    hostname: 'WORK-LAPTOP',
    platform: 'win32',
    appVersion: '2.6.0',
    allowLevel: 'device-patch',
    adbAvailable: true,
    adbDevices: [{ serial: 'USB-PATCH-1', state: 'device', model: 'Galaxy Tab S9' }],
    lastSeenAt: 2000,
  };

  it('allowLevel off 피어는 패치 버튼을 비활성화하고 안내를 보이며, device-patch 피어는 모바일 APK 원격 패치(timeoutMs 180000)를 발송한다', async () => {
    let dispatchCount = 0;
    const host = mockIpc({
      'peer-agent:list': () => ({ peers: [peerOff] }),
      'peer-agent:dispatch': (req) => {
        dispatchCount += 1;
        const payload = req as { approved?: boolean };
        if (dispatchCount === 1 && !payload.approved) {
          return { ok: false, decision: 'require-approval', riskTier: 'R1' };
        }
        return { ok: true, decision: 'allow', riskTier: 'R1', result: 'installed' };
      },
    });
    vi.stubGlobal('aiStro', { ipc: host.ipc });

    const view = mountHooks(() =>
      RemoteHostPanel({
        config: { enabled: true, tunnelMode: 'lan-only', port: 48712 },
        status: { running: true, port: 48712 },
        projectId: 'proj-alpha',
      }),
    );
    view.render();
    let tree = await view.settle();

    // peerOff 렌더링: 안내 표시 + 패치 버튼 비활성화
    expect(textOf(tree)).toContain('OFFICE-NOTEBOOK');
    expect(textOf(tree)).toContain("보조 PC의 [다른 PC 연결] 설정에서 '휴대폰 APK 패치 허용'을 켜 주세요");
    const offCard = findAll(tree, (el) => el.props['data-testid'] === 'remote-peer-card-peer-off')[0]!;
    const offPatchBtn = findButton(offCard, '모바일 APK 원격 패치');
    expect(offPatchBtn.props.disabled).toBe(true);

    // peer-agent:changed 이벤트로 peerPatch 추가
    host.emit('peer-agent:changed', { peers: [peerOff, peerPatch] });
    tree = await view.settle();

    const patchCard = findAll(tree, (el) => el.props['data-testid'] === 'remote-peer-card-peer-patch')[0]!;
    expect(textOf(patchCard)).toContain('WORK-LAPTOP');
    expect(textOf(patchCard)).toContain('Galaxy Tab S9');
    const mobilePatchBtn = findButton(patchCard, '모바일 APK 원격 패치');
    expect(mobilePatchBtn.props.disabled).toBe(false);

    // 1차 클릭 → require-approval 응답 및 [승인 후 다시 실행] 표시
    await (mobilePatchBtn.props.onClick as () => Promise<void>)();
    tree = await view.settle();

    const firstDispatch = host.invoked.find((c) => c.channel === 'peer-agent:dispatch');
    expect(firstDispatch?.request).toEqual({
      deviceId: 'peer-patch',
      projectId: 'proj-alpha',
      action: 'peer:adb-install-apk',
      apkTarget: 'mobile',
      payload: { serial: 'USB-PATCH-1' },
      timeoutMs: 180_000,
    });
    expect(textOf(tree)).toContain('현재 프로젝트 권한 모드에서는 승인이 필요합니다.');

    // [승인 후 다시 실행] 클릭 → approved: true로 재전송 및 완료 메시지
    const approveBtn = findButton(tree, '승인 후 다시 실행');
    await (approveBtn.props.onClick as () => Promise<void>)();
    tree = await view.settle();

    const dispatches = host.invoked.filter((c) => c.channel === 'peer-agent:dispatch');
    expect(dispatches).toHaveLength(2);
    expect(dispatches[1]?.request).toMatchObject({
      deviceId: 'peer-patch',
      action: 'peer:adb-install-apk',
      apkTarget: 'mobile',
      approved: true,
      timeoutMs: 180_000,
    });
    expect(textOf(tree)).toContain('모바일 APK 원격 패치를 완료했습니다.');
  });
});

describe('REQ-2 & REQ-4: App.tsx 버전 불일치 게이트 · 원클릭 업데이터 · 클라이언트 피어 라이프사이클', () => {
  it('호스트 버전이 더 높으면 원격 Studio를 차단하고 원클릭 Windows 업데이트를 호출하며, 피어 액션(R1 재매핑 · R3 모달 승인)을 처리한다', async () => {
    const local = mockIpc({
      'setup:diagnose': () => ({ tools: [] }),
      'project:list': () => ({ projects: [] }),
      'peer-agent:local-status': () => ({
        hostname: 'SUB-PC',
        platform: 'win32',
        appVersion: '2.5.0',
        allowLevel: 'full-with-approval',
        adbAvailable: true,
        adbDevices: [{ serial: 'USB-999', state: 'device', model: 'Pixel 9' }],
      }),
      'peer-agent:local-exec': (req) => ({ ok: true, data: { echoed: req } }),
      'remote-client:install-windows-update': () => ({ ok: true, filePath: 'C:\\tmp\\AI-Stro-Setup-2.6.0.exe', launched: true }),
    });
    const remote = mockIpc({ 'project:list': () => ({ projects: [SAMPLE_PROJECT] }) });
    vi.stubGlobal('aiStro', { ipc: local.ipc });

    let stateListener: ((state: unknown) => void) | null = null;
    let peerActionListener: ((frame: unknown) => void) | null = null;
    const sendPeerHello = vi.fn(() => true);
    const sendPeerActionResult = vi.fn(() => true);
    const checkClientApkUpdate = vi.fn(async () => ({
      available: true,
      target: 'windows' as const,
      hostVersion: '2.6.0',
      version: '2.6.0',
      filename: 'AI-Stro-Setup-2.6.0.exe',
      sha256: 'a'.repeat(64),
    }));
    const requestClientApkTicket = vi.fn(async () => ({
      url: 'http://192.168.0.15:48712/api/v1/client-update/apk/' + 'b'.repeat(64),
      target: 'windows' as const,
      version: '2.6.0',
      buildTimeMs: 1,
      sizeBytes: 1234,
      sha256: 'a'.repeat(64),
      filename: 'AI-Stro-Setup-2.6.0.exe',
    }));

    const connectedTunnelState = {
      status: 'connected',
      endpoint: { url: 'https://host-demo.trycloudflare.com', mode: 'quick-tunnel', latencyMs: 42 },
      reconnectAttempt: 0,
      lastSeq: 1,
      lastError: null,
    };

    remoteFactory.create = () => ({
      ipc: remote.ipc,
      getConnectionState: () => connectedTunnelState,
      onConnectionStateChange: (fn: (state: unknown) => void) => { stateListener = fn; return () => undefined; },
      connect: async () => undefined,
      disconnect: vi.fn(),
      checkClientApkUpdate,
      requestClientApkTicket,
      sendPeerHello,
      sendPeerHeartbeat: vi.fn(() => true),
      sendPeerActionResult,
      onPeerActionRequest: (fn: (frame: unknown) => void) => { peerActionListener = fn; return () => undefined; },
      onPeerActionCancel: () => () => undefined,
    });

    const appProps = { remoteSession: { deviceId: 'device-1' } as never };
    const app = mountHooks(() => App(appProps) as unknown);
    app.render();
    await app.settle();

    stateListener!(connectedTunnelState);
    let tree = await app.settle();

    // 1. 버전 불일치 → 원격 Studio 대신 PcVersionGateScreen 노출
    const gateScreens = findAll(tree, (el) => el.type === PcVersionGateScreen);
    expect(gateScreens).toHaveLength(1);
    expect(findAll(tree, (el) => el.props.onToggleWorkspaceMode !== undefined)).toHaveLength(0);
    expect(sendPeerHello).toHaveBeenCalledWith(expect.objectContaining({
      hostname: 'SUB-PC',
      appVersion: '2.5.0',
      allowLevel: 'full-with-approval',
    }));

    // 2. 원클릭 Windows 업데이트 실행 검증
    await (gateScreens[0]!.props.onInstallUpdate as () => Promise<void>)();
    tree = await app.settle();
    expect(requestClientApkTicket).toHaveBeenCalledWith('windows');
    const installCall = local.invoked.find((c) => c.channel === 'remote-client:install-windows-update');
    expect(installCall?.request).toEqual({
      url: 'https://host-demo.trycloudflare.com/api/v1/client-update/apk/' + 'b'.repeat(64),
      sha256: 'a'.repeat(64),
      filename: 'AI-Stro-Setup-2.6.0.exe',
      version: '2.6.0',
    });

    // 3. R1 peer:adb-install-apk 수신 → 외부망 오리진 재매핑 후 즉시 local-exec 및 결과 회신
    peerActionListener!({
      type: 'peer-action-request',
      requestId: 'req-apk-1',
      action: 'peer:adb-install-apk',
      riskTier: 'R1',
      approved: true,
      payload: {
        serial: 'USB-999',
        downloadUrl: 'http://192.168.0.15:48712/api/v1/client-update/apk/deadbeef',
        expectedSha256: 'c'.repeat(64),
      },
    });
    await app.settle();
    const apkExec = local.invoked.find((c) => c.channel === 'peer-agent:local-exec' && (c.request as { requestId: string }).requestId === 'req-apk-1');
    expect(apkExec?.request).toMatchObject({
      requestId: 'req-apk-1',
      action: 'peer:adb-install-apk',
      payload: {
        serial: 'USB-999',
        downloadUrl: 'https://host-demo.trycloudflare.com/api/v1/client-update/apk/deadbeef',
        expectedSha256: 'c'.repeat(64),
      },
    });
    expect(sendPeerActionResult).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'req-apk-1', ok: true }));

    // 4. R3 peer:exec-shell 수신 → 즉시 실행하지 않고 PeerActionConfirmModal 노출, [거절] 시 거절 회신
    peerActionListener!({
      type: 'peer-action-request',
      requestId: 'req-shell-1',
      action: 'peer:exec-shell',
      riskTier: 'R3',
      approved: false,
      payload: { command: 'whoami' },
    });
    tree = await app.settle();
    expect(local.invoked.some((c) => c.channel === 'peer-agent:local-exec' && (c.request as { requestId: string }).requestId === 'req-shell-1')).toBe(false);
    const modal = findAll(tree, (el) => el.type === PeerActionConfirmModal)[0]!;
    expect(modal).toBeDefined();
    await (modal.props.onReject as () => Promise<void>)();
    tree = await app.settle();
    expect(sendPeerActionResult).toHaveBeenCalledWith({
      requestId: 'req-shell-1',
      ok: false,
      code: 'PEER_USER_REJECTED',
      reason: '클라이언트 PC 사용자가 요청을 거절했습니다.',
    });
    expect(findAll(tree, (el) => el.type === PeerActionConfirmModal)).toHaveLength(0);

    // 5. R2 peer:transfer-file 수신 → 모달 [1회 허용] 시 approved: true로 local-exec 실행 후 결과 회신
    peerActionListener!({
      type: 'peer-action-request',
      requestId: 'req-r2-1',
      action: 'peer:transfer-file',
      riskTier: 'R2',
      approved: false,
      payload: { filename: 'sample.txt' },
    });
    tree = await app.settle();
    const r2Modal = findAll(tree, (el) => el.type === PeerActionConfirmModal)[0]!;
    expect(r2Modal).toBeDefined();
    await (r2Modal.props.onApprove as () => Promise<void>)();
    tree = await app.settle();
    expect(local.invoked.some((c) => c.channel === 'peer-agent:local-exec' && (c.request as { requestId: string; approved?: boolean }).requestId === 'req-r2-1' && (c.request as { approved?: boolean }).approved === true)).toBe(true);
    expect(sendPeerActionResult).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'req-r2-1', ok: true }));
    expect(findAll(tree, (el) => el.type === PeerActionConfirmModal)).toHaveLength(0);
  });

  it('호스트 버전이 현재 PC보다 낮으면(host-older) 메인 PC 우선 업데이트 안내를 표시한다', () => {
    const screen = PcVersionGateScreen({
      gate: { status: 'host-older', allowed: false, canOneClickUpdate: false },
      localVersion: '2.7.0',
      hostVersion: '2.6.0',
      checking: false,
      checkError: null,
      updateBusy: false,
      updateMessage: null,
      updateError: null,
      onInstallUpdate: vi.fn(),
      onRecheck: vi.fn(),
      onSwitchToLocal: vi.fn(),
    });
    const txt = textOf(screen);
    expect(txt).toContain('메인 PC(v2.6.0)가 현재 PC(v2.7.0)보다 구버전입니다');
    expect(txt).toContain('메인 PC를 먼저 최신 버전으로 업데이트해 주세요');
    expect(findAll(screen, (el) => el.props['data-testid'] === 'pc-version-gate-update-btn')).toHaveLength(0);
  });
});

describe('DEC-33: 변경 파일 인라인 style= 0건 · 하드코딩 HEX 0건', () => {
  const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');

  it('변경 TSX 파일에 인라인 style=과 문자열 이벤트 핸들러가 없다', () => {
    for (const rel of [
      'App.tsx',
      'components/remote/PcToPcConnectPanel.tsx',
      'components/remote/PeerActionConfirmModal.tsx',
      'components/settings/RemoteHostPanel.tsx',
      'components/views/SettingsView.tsx',
    ]) {
      const code = readRenderer(rel);
      expect(code, rel).not.toMatch(/\bstyle=\{/);
      expect(code, rel).not.toMatch(/\bon[A-Z][A-Za-z]+="/);
    }
  });

  it('v244-pc-connect.css에 하드코딩 HEX 색상이 없다', () => {
    const css = readRenderer('styles/v244-pc-connect.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
