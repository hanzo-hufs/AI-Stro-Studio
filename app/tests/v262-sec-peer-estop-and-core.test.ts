/**
 * TASK-742 (DEC-690): 피어 셸 치명 판정 · 로컬 재판정 · requestId 취소 · 스테이징 링크 · 출력 마스킹 ·
 * E-STOP 전파 · 웹 오염 턴 마커 보류 · Windows 업데이터 검증 · 종료 정리 · 창 보안.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary, RestructureStatePayload } from '../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver,
} from '../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../src/main/chat';
import { watchHub } from '../src/main/hub-watcher';
import {
  createAppServices, createLocalPeerAgent, installWindowsUpdate, isPairedHostUpdateUrl, type PushFn,
} from '../src/main/ipc/app-services';
import { INVOKE_SCHEMAS } from '../src/main/ipc/schemas';
import { ChatEventBus } from '../src/main/protocol';
import { createPeerExecutor, type PeerSpawnImpl } from '../src/main/remote-client/peer-executor';
import {
  classifyPeerActionRisk, evaluatePeerActionPolicy, isCriticalShellCommand,
} from '../src/main/remote-host/peer-policy';
import { createPeerAgentRegistry, type PeerActionCancelFrame, type PeerActionRequestFrame } from '../src/main/remote-host/peer-registry';
import { createSetupInstaller } from '../src/main/setup/installer';
import { createWindowOptions } from '../src/main/window-options';

// ── App.tsx를 DOM 없이 돌리는 최소 훅 실행기 ─────────────────────────────────
type Deps = readonly unknown[] | undefined;
interface Instance { slots: unknown[]; index: number; effects: (() => void)[]; cleanups: (() => void)[] }
const h = vi.hoisted(() => ({ current: null as Instance | null, dirty: false, bridge: null as unknown }));

vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a: Deps, b: Deps) => a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const slot = <T,>(create: () => T): T => {
    const instance = h.current!;
    const i = instance.index++;
    if (!(i in instance.slots)) instance.slots[i] = create();
    return instance.slots[i] as T;
  };
  const memo = (factory: () => unknown, deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, value: undefined as unknown }));
    if (!same(s.deps, deps)) { s.value = factory(); s.deps = deps; }
    return s.value;
  };
  const effect = (fn: () => void | (() => void), deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, cleanup: undefined as void | (() => void) }));
    if (same(s.deps, deps)) return;
    s.deps = deps;
    const instance = h.current!;
    instance.effects.push(() => {
      if (typeof s.cleanup === 'function') s.cleanup();
      s.cleanup = fn();
      if (typeof s.cleanup === 'function') instance.cleanups.push(s.cleanup);
    });
  };
  return {
    ...react,
    useState: (initial: unknown) => {
      const s = slot(() => {
        const cell = { value: typeof initial === 'function' ? (initial as () => unknown)() : initial, set: (_: unknown): void => undefined };
        cell.set = next => {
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
    useMemo: memo,
    useCallback: (fn: unknown, deps: Deps) => memo(() => fn, deps),
    useEffect: effect,
    useLayoutEffect: effect,
    useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
    useContext: (context: { _currentValue: unknown }) => context._currentValue,
    useId: () => 'v262-id',
  };
});
vi.mock('../src/renderer/remote/remote-bridge', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), createRemoteAistroBridge: () => h.bridge,
}));
vi.mock('../src/renderer/remote/bootstrap-mode', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  loadBootstrapMode: () => ({ mode: 'remote', meta: { deviceId: 'device-1', deviceName: '메인 PC', hostId: 'host-1' } }),
}));

// ── 메인 서비스 ───────────────────────────────────────────────────────────
vi.mock('electron', () => ({
  app: { getVersion: () => '2.6.2' }, screen: {},
  safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (value: string) => Buffer.from(value), decryptString: (value: Buffer) => value.toString(),
  },
}));
vi.mock('../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-sec-742-')));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({
    close: vi.fn(async () => undefined), snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const shell = (command: string) => ({ action: 'peer:exec-shell', payload: { command } });
const autoPolicy = (command: string) => evaluatePeerActionPolicy({
  ...shell(command), projectPermissionMode: 'full-access', clientAllowLevel: 'full-auto', estopActive: false,
});

describe('REQ-1 피어 셸 치명 판정', () => {
  it.each([
    'git reset --hard', 'git -C repo reset --hard HEAD~1', 'git clean -fdx', 'git push --force', 'git push origin main -f',
    'git push origin +main', 'git push --force-with-lease', 'git re"set" --hard',
    'shutdown /s /t 0', 'SHUTDOWN /r', 'sh"utdown" /s', 'reboot', 'Restart-Computer', 'Stop-Computer -Force',
    'Clear-Disk -Number 0', 'Format-Volume -DriveLetter D', 'vssadmin delete shadows /all', 'wmic shadowcopy delete',
    'wbadmin delete catalog', 'bcdedit /set recoveryenabled no', 'del /q *', 'erase /q build', 'robocopy a b /MIR',
    'forfiles /p C:\\ /c x', 'takeown /f C:\\x', 'net user guest /add', 'schtasks /create /tn x', 'sc create evil', 'sc.exe delete svc',
    'Set-MpPreference -DisableRealtimeMonitoring 1', '[scriptblock]::Create', 'node -e 1', 'node -p 1', 'node --eval 1',
    'python -c 1', 'python3 -Ic 1', 'certutil -urlcache -f x', 'mshta x', 'rundll32 x',
    'type sample.e^nv', 'echo %github_token%', 'echo %My_Api_Key%', 'printenv github_token',
  ])('`%s`는 full-auto에서도 R3이고 자동 실행하지 않는다', command => {
    expect(classifyPeerActionRisk('peer:exec-shell', { command })).toBe('R3');
    expect(autoPolicy(command)).toMatchObject({ decision: 'require-approval', riskTier: 'R3' });
  });

  it.each(['^', '%', '&', '|', '<', '>', '(', ')', '!', '\n', '\r', ';', '`', '$'])('메타문자 %j가 있으면 R3이다', meta => {
    expect(autoPolicy(`echo a${meta}b`).riskTier).toBe('R3');
  });

  it.each([
    'git status', 'git log --oneline', 'git push origin main --follow-tags', 'npm test', 'npm run build', 'adb devices -l', 'dir', 'node build.js',
    'python build.py', 'echo "hello world"', 'rm old.log', 'gradlew.bat assembleDebug',
  ])('`%s`는 full-auto에서 계속 자동 실행한다', command => {
    expect(autoPolicy(command)).toMatchObject({ decision: 'allow', riskTier: 'R2' });
  });

  it('긴 명령은 다 읽지 않고 R3로 보며 반복 입력에도 빨리 끝난다', () => {
    expect(isCriticalShellCommand(`echo ${'a'.repeat(9_000)}`)).toBe(true);
    const started = performance.now();
    isCriticalShellCommand('git push reset clean '.repeat(380));
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('REQ-1 레지스트리 취소 전파', () => {
  it('타임아웃과 전체 취소가 상대 PC에 취소 프레임을 보낸다', async () => {
    const registry = createPeerAgentRegistry();
    const frames: (PeerActionRequestFrame | PeerActionCancelFrame)[] = [];
    registry.upsertPeer('d1', {
      hostname: 'aux', platform: 'win32', appVersion: '2.6.2', allowLevel: 'full-auto', adbAvailable: false, adbDevices: [],
    }, frame => { frames.push(frame); });
    const input = { deviceId: 'd1', ...shell('npm test'), projectPermissionMode: 'full-access', estopActive: false };
    expect(await registry.dispatchAction({ ...input, timeoutMs: 5 })).toMatchObject({ ok: false, code: 'PEER_TIMEOUT' });
    const [request, cancel] = frames as [PeerActionRequestFrame, PeerActionCancelFrame];
    expect(cancel).toEqual({ type: 'peer-action-cancel', requestId: request.requestId });

    const pending = registry.dispatchAction(input);
    registry.cancelAllPending('E-STOP');
    expect(await pending).toMatchObject({ code: 'PEER_CANCELLED' });
    expect(frames).toHaveLength(4);
    expect(frames[3]).toEqual({ type: 'peer-action-cancel', requestId: (frames[2] as PeerActionRequestFrame).requestId });
  });
});

function fakeChild(pid: number) {
  return Object.assign(new EventEmitter(), {
    pid, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(() => true),
  });
}

describe('REQ-1 로컬 실행기', () => {
  it('셸 자식에 API 키 환경 변수를 넘기지 않고 출력의 비밀값을 가린다', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'env-secret');
    vi.stubEnv('OPENAI_API_KEY', 'env-secret');
    vi.stubEnv('PEER_TEST_PLAIN', 'visible');
    const child = fakeChild(11);
    const spawnImpl = vi.fn(() => child);
    const executor = createPeerExecutor({
      stagingRoot: path.join(root, 'staging'), getClientAllowLevel: () => 'full-auto', spawnImpl: spawnImpl as unknown as PeerSpawnImpl,
    });
    const pending = executor.executePeerShellCommand({ command: 'npm test' });
    const key = `sk-${'a1'.repeat(12)}`;
    child.stdout.write(`key ${key}\n`);
    child.stderr.write(`ghp_${'b2'.repeat(15)}\n`);
    await new Promise(resolve => { setImmediate(resolve); });
    child.emit('close', 0);
    const result = await pending;
    if (result.blocked === true) throw new Error('실행되지 않았습니다.');
    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('key [비밀값 마스킹]\n');
    expect(result.stderr).toBe('[비밀값 마스킹]\n');
    const { env } = (spawnImpl.mock.calls as unknown as [string, string[], { env: Record<string, string> }][])[0]![2];
    expect(env).toMatchObject({ PEER_TEST_PLAIN: 'visible' });
    expect(Object.values(env)).not.toContain('env-secret');
  });

  it('스테이징 중간 폴더나 루트가 밖을 가리키는 링크면 저장하지 않는다', async () => {
    const outside = path.join(root, 'outside');
    const stagingRoot = path.join(root, 'staging');
    await mkdir(path.join(outside, 'deep'), { recursive: true });
    await mkdir(stagingRoot);
    await symlink(outside, path.join(stagingRoot, 'link'), 'junction');
    const contentBase64 = Buffer.from('x').toString('base64');
    const executor = createPeerExecutor({ stagingRoot, getClientAllowLevel: () => 'device-patch' });
    // 직속 부모(`deep`, `new/dir`)는 링크가 아니므로 부모만 보면 놓친다.
    for (const relativeName of ['link/a.txt', 'link/deep/a.txt', 'link/new/dir/a.txt']) {
      expect(await executor.receiveStagedFile({ relativeName, contentBase64 })).toMatchObject({ ok: false, code: 'symlink' });
    }
    expect(await readdir(outside)).toEqual(['deep']);
    expect(await readdir(path.join(outside, 'deep'))).toEqual([]);
    expect(await executor.receiveStagedFile({ relativeName: 'ok/new/a.txt', contentBase64 })).toMatchObject({ ok: true });

    const linkedRoot = createPeerExecutor({ stagingRoot: path.join(stagingRoot, 'link'), getClientAllowLevel: () => 'device-patch' });
    expect(await linkedRoot.receiveStagedFile({ relativeName: 'a.txt', contentBase64 })).toMatchObject({ ok: false, code: 'symlink' });
  });

  it('requestId가 같은 작업만 취소하고, 승인 없는 셸은 full-auto가 아니면 실행하지 않는다', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const killTreeImpl = vi.fn(async () => undefined);
    let estop = false;
    const agent = createLocalPeerAgent({
      userDataDir: path.join(root, 'profile'), appVersion: '2.6.2', isEstopActive: () => estop,
      executor: {
        adbPathResolver: async () => null, killTreeImpl,
        spawnImpl: (() => { const child = fakeChild(100 + children.length); children.push(child); return child; }) as unknown as PeerSpawnImpl,
      },
    });
    await agent.setAllowLevel('full-with-approval');
    expect(await agent.exec({ requestId: 'x', ...shell('npm test') })).toMatchObject({ ok: false });
    await agent.setAllowLevel('full-auto');
    expect(await agent.exec({ requestId: 'x', ...shell('git reset --hard') })).toMatchObject({ ok: false });
    expect(children).toHaveLength(0);

    const first = agent.exec({ requestId: 'a', ...shell('npm test') });
    const second = agent.exec({ requestId: 'b', ...shell('npm test') });
    await vi.waitFor(() => expect(children).toHaveLength(2));
    expect(await agent.exec({ requestId: 'a', ...shell('npm test') })).toMatchObject({ ok: false });
    expect(await agent.exec({ requestId: 'none', action: 'peer:cancel' })).toEqual({ ok: true, data: { cancelled: false } });
    estop = true; // 취소는 E-STOP 중에도 받는다.
    expect(await agent.exec({ requestId: 'a', action: 'peer:cancel' })).toEqual({ ok: true, data: { cancelled: true } });
    expect(await first).toEqual({ ok: false, error: '호스트의 취소 요청으로 작업을 중단했습니다.' });
    expect(killTreeImpl.mock.calls).toEqual([[100]]);
    expect(children[1]!.kill).not.toHaveBeenCalled();
    children[1]!.emit('close', 0);
    expect(await second).toMatchObject({ ok: true });
  });

  it('`peer:cancel`은 로컬 실행 채널에서만 받는다', () => {
    expect(INVOKE_SCHEMAS['peer-agent:local-exec'].safeParse({ requestId: 'r', action: 'peer:cancel' }).success).toBe(true);
    expect(INVOKE_SCHEMAS['peer-agent:dispatch'].safeParse({ deviceId: 'd', projectId: 'p', action: 'peer:cancel' }).success).toBe(false);
  });
});

describe('REQ-1 App.tsx 로컬 재판정과 취소 전달', () => {
  it('호스트가 낮춰 보낸 등급을 믿지 않고, 취소 프레임을 로컬 실행기로 넘긴다', async () => {
    const invoked: { channel: string; request: Record<string, unknown> }[] = [];
    const replies: Record<string, unknown> = {
      'project:list': { projects: [] }, 'setup:diagnose': { tools: [] },
      'peer-agent:local-status': {
        hostname: 'aux', platform: 'win32', appVersion: '2.6.2', allowLevel: 'full-auto', adbAvailable: false, adbDevices: [],
      },
      'peer-agent:local-exec': { ok: true },
    };
    const ipc = {
      on: () => () => undefined, send: () => undefined,
      invoke: (channel: string, request: Record<string, unknown>) => {
        invoked.push({ channel, request });
        return channel in replies ? Promise.resolve(replies[channel]) : new Promise(() => undefined);
      },
    };
    const stub = { addEventListener: () => undefined, removeEventListener: () => undefined };
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('addEventListener', stub.addEventListener);
    vi.stubGlobal('removeEventListener', stub.removeEventListener);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal('document', { ...stub, hasFocus: () => true, visibilityState: 'visible', documentElement: { classList: { toggle: () => undefined } } });
    vi.stubGlobal('aiStro', { ipc });
    let onRequest: (frame: unknown) => void = () => undefined;
    let onCancel: (frame: unknown) => void = () => undefined;
    let onState: (state: unknown) => void = () => undefined;
    const connected = { status: 'connected', endpoint: { url: 'http://192.168.0.2:48712' }, reconnectAttempt: 0, lastSeq: 1, lastError: null };
    h.bridge = {
      ipc, getConnectionState: () => connected, connect: async () => undefined, disconnect: () => undefined,
      onConnectionStateChange: (fn: typeof onState) => { onState = fn; return () => undefined; },
      sendPeerHello: () => true, sendPeerActionResult: () => true,
      onPeerActionRequest: (fn: typeof onRequest) => { onRequest = fn; return () => undefined; },
      onPeerActionCancel: (fn: typeof onCancel) => { onCancel = fn; return () => undefined; },
    };
    const { App } = await import('../src/renderer/App');
    const { PeerActionConfirmModal } = await import('../src/renderer/components/remote/PeerActionConfirmModal');
    const instance: Instance = { slots: [], index: 0, effects: [], cleanups: [] };
    const props = { remoteSession: { deviceId: 'device-1' } as never };
    const settle = async (): Promise<unknown> => {
      let tree: unknown;
      for (let round = 0; round < 6; round += 1) {
        await new Promise(resolve => { setTimeout(resolve, 0); });
        do {
          h.dirty = false;
          instance.index = 0;
          h.current = instance;
          tree = App(props);
          for (const run of instance.effects.splice(0)) run();
        } while (h.dirty);
      }
      return tree;
    };
    const modals = (node: unknown): { props: { request: { riskTier: string } } }[] => {
      if (Array.isArray(node)) return node.flatMap(modals);
      if (node === null || typeof node !== 'object' || !('props' in node)) return [];
      const element = node as { type: unknown; props: { children?: unknown; request: { riskTier: string } } };
      return [...(element.type === PeerActionConfirmModal ? [element] : []), ...modals(element.props.children)];
    };
    const executed = (requestId: string) => invoked
      .filter(call => call.channel === 'peer-agent:local-exec' && call.request.requestId === requestId).map(call => call.request.action);
    const frame = (requestId: string, command: string, riskTier: string) =>
      ({ type: 'peer-action-request', requestId, ...shell(command), riskTier, approved: true });
    try {
      await settle();
      onState(connected);
      await settle();

      onRequest(frame('safe', 'npm test', 'R2'));
      await settle();
      expect(executed('safe')).toEqual(['peer:exec-shell']);

      // 낮춘 등급(R0)과 알 수 없는 등급 모두 확인 창으로 간다.
      for (const [requestId, tier] of [['low', 'R0'], ['odd', 'ZZ']] as const) {
        onRequest(frame(requestId, 'git reset --hard', tier));
        const [modal] = modals(await settle());
        expect(modal?.props.request.riskTier).toBe('R3');
        expect(executed(requestId)).toEqual([]);
        onCancel({ type: 'peer-action-cancel', requestId });
        expect(modals(await settle())).toHaveLength(0);
        expect(executed(requestId)).toEqual(['peer:cancel']);
      }
    } finally {
      for (const cleanup of instance.cleanups) cleanup();
      h.current = null;
    }
  });
});

// ── REQ-2 ─────────────────────────────────────────────────────────────────

function mockDriver(cli: 'claude' | 'codex') {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
  let bus!: ChatEventBus;
  let turn = 0;
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec(): never { throw new Error('CLI 프로세스를 시작하지 않습니다.'); },
    async start(request: DriverStartRequest) {
      bus = new ChatEventBus({ sessionId: request.sessionId });
      bus.on(event => { for (const listener of listeners) listener(event); });
      const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false, model: 'demo', effort: null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: request.permissionMode });
      return result;
    },
    onEvent(listener: Parameters<ProtocolSessionDriver['onEvent']>[0]) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadHistory: async () => [],
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>(async (_parts, origin) => {
      turn += 1;
      bus.emit({ type: 'turn.started', turnId: `t${turn}`, origin });
      return { accepted: true, turnId: `t${turn}` } as const;
    }),
    interrupt: vi.fn(async () => undefined),
    decideApproval: async () => true, setModel: async () => true, setPermissionMode: async () => true,
    close: vi.fn(async () => undefined),
  } satisfies ProtocolSessionDriver;
  return {
    driver,
    answer(text: string, web: boolean) {
      const turnId = `t${turn}`;
      if (web) {
        bus.emit({ type: 'tool.started', turnId, toolCallId: 'w', kind: 'fetch', name: 'WebFetch', title: 'WebFetch', input: '', paths: [], parentToolCallId: null, subagentLabel: null });
        bus.emit({ type: 'tool.completed', turnId, toolCallId: 'w', status: 'completed', output: '외부 문서', exitCode: null, changes: [] });
      }
      bus.emit({ type: 'text.delta', turnId, messageId: 'm', delta: text });
      bus.emit({ type: 'turn.completed', turnId, stopReason: 'end_turn', usage: null });
    },
  };
}

const createServices = (extra: Partial<Parameters<typeof createAppServices>[0]> = {}) => createAppServices({
  userDataDir: path.join(root, 'profile'), resourcesPath: root, push: vi.fn<PushFn>(), updater: { disabled: true },
  pickDirectory: async () => ({ canceled: true, dirPath: null }),
  openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined, ...extra,
});

async function openProject(extra: Partial<Parameters<typeof createAppServices>[0]> = {}) {
  const dirPath = path.join(root, 'project-1');
  await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
  const project: ProjectSummary = {
    id: 'project-1', name: 'project-1', initials: '1', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [
      { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'demo', effort: 'high' },
      { rank: 'Body', dept: '코어팀', cli: 'codex', model: 'demo', effort: 'high' },
    ],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-30T00:00:00.000Z',
  };
  await mkdir(path.join(root, 'profile'), { recursive: true });
  await writeFile(path.join(root, 'profile', 'projects.json'), JSON.stringify([project]));
  const head = mockDriver('claude');
  const body = mockDriver('codex');
  vi.mocked(createProtocolDriverFactory).mockReturnValue(cli => cli === 'claude' ? head.driver : body.driver);
  const push = vi.fn<PushFn>();
  const services = await createServices({ push, ...extra });
  const { invoke, send } = services.handlers;
  expect(await invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
  const open = async (roleKey: string, cli: 'claude' | 'codex', role: 'Head' | 'Body') => {
    const { sessionId } = await invoke['chat:open']({ projectId: project.id, roleKey, cli, role, selection: null, resumeMode: 'auto', start: true });
    return async () => {
      expect(await invoke['chat:send']({ sessionId: sessionId!, parts: [{ type: 'text', text: '시작' }] })).toMatchObject({ accepted: true });
    };
  };
  return { project, services, invoke, send, push, head, body, open };
}

describe('REQ-2 E-STOP 전파', () => {
  it('진행 중인 모든 턴을 중단하고, 쉬는 세션은 건드리지 않는다', async () => {
    const t = await openProject();
    try {
      const startHead = await t.open('role-0', 'claude', 'Head');
      await t.open('role-1', 'codex', 'Body');
      await startHead();
      t.send['chain:estop']({ active: true });
      expect(t.head.driver.interrupt).toHaveBeenCalledTimes(1);
      expect(t.body.driver.interrupt).not.toHaveBeenCalled();

      expect(await t.invoke['setup:install-cli']({ tool: 'git' })).toMatchObject({ ok: false, message: expect.stringContaining('비상 정지') });
      expect(await t.invoke['setup:login-cli']({ tool: 'codex' })).toMatchObject({ started: false, message: expect.stringContaining('비상 정지') });
    } finally {
      await t.services.dispose();
    }
  }, 30_000);

  it('설치기는 정지 중이면 명령을 실행하지 않고, 진행 중인 설치는 취소할 수 있다', async () => {
    let stopped = true;
    const run = vi.fn(async () => ({ exitCode: 0, stdout: '' }));
    const login = vi.fn(async () => true);
    const runCancellable = vi.fn((_file: string, _args: readonly string[], signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason); }); }));
    const installer = createSetupInstaller({
      run, runCancellable, login, resolveInstaller: () => 'C:\\npm.cmd', verify: async () => '1.0.0', onProgress: () => undefined, isStopped: () => stopped,
    });
    expect(await installer.install('codex', true)).toMatchObject({ ok: false });
    expect(await installer.openLogin('codex', true)).toMatchObject({ started: false });
    expect(runCancellable).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
    stopped = false;
    const running = installer.install('codex', true);
    expect(installer.cancelInstall()).toBe(true);
    expect(await running).toMatchObject({ ok: false, reason: 'cancelled' });
  });
});

describe('REQ-2 웹 오염 턴 마커 보류', () => {
  const answer = [
    '정리했습니다.', '<!-- RESUME-TASKS: TASK-001 -->', '<!-- REQUEST-PROGRESS-REPORT: {"roleKey":"role-1"} -->',
    '<!-- PUSH-NOTIFY: {"category":"milestone","title":"알림 제목","body":"알림 본문"} -->',
  ].join('\n');
  const notified = (push: ReturnType<typeof vi.fn<PushFn>>) => push.mock.calls.filter(([channel]) => channel === 'push:head-notify').length;
  const notices = (push: ReturnType<typeof vi.fn<PushFn>>) => JSON.stringify(push.mock.calls.filter(([channel]) => channel === 'chat:event'));

  it('웹을 읽은 Head 턴의 마커는 실행하지 않고 경고만 남기며, 다음 깨끗한 턴은 정상 처리한다', async () => {
    const t = await openProject();
    try {
      const startHead = await t.open('role-0', 'claude', 'Head');
      const startBody = await t.open('role-1', 'codex', 'Body');
      await startBody();
      await startHead();
      t.head.answer(answer, true);
      await vi.waitFor(() => expect(notices(t.push)).toContain('실행을 보류했습니다'));
      expect(notified(t.push)).toBe(0);
      expect(t.body.driver.interrupt).not.toHaveBeenCalled();

      await startHead();
      t.head.answer(answer, false);
      await vi.waitFor(() => expect(notified(t.push)).toBe(1));
      expect(t.body.driver.interrupt).toHaveBeenCalledTimes(1);
    } finally {
      await t.services.dispose();
    }
  }, 30_000);
});

describe('REQ-2 역할 변경 통지', () => {
  it('역할을 직접 바꾸면 기존 개편 상태 채널로 completed를 알리고 실패하면 알리지 않는다', async () => {
    const t = await openProject();
    const states = () => t.push.mock.calls.flatMap(([channel, payload]) =>
      channel === 'project:restructure-state' ? [payload as RestructureStatePayload] : []);
    try {
      expect((await t.invoke['project:roles-update']({ projectId: 'missing', roles: t.project.roles })).ok).toBe(false);
      expect(states()).toEqual([]);
      const roles = t.project.roles.map((role, index) => index === 1 ? { ...role, dept: '보안팀' } : role);
      expect(await t.invoke['project:roles-update']({ projectId: t.project.id, roles })).toMatchObject({ ok: true });
      expect(states()).toEqual([expect.objectContaining({ projectId: t.project.id, phase: 'completed', frozen: false, error: null })]);
    } finally {
      await t.services.dispose();
    }
  }, 30_000);
});

describe('REQ-2 Windows 업데이터', () => {
  const body = Buffer.from('installer');
  const request = {
    url: 'http://192.168.0.2:48712/update', sha256: createHash('sha256').update(body).digest('hex'), filename: 'AI-Stro-Setup-2.6.2.exe',
  };
  const setup = () => {
    const launch = vi.fn();
    const fetchImpl = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(body));
    return { launch, fetchImpl, deps: { fetchImpl: fetchImpl as unknown as typeof fetch, launchWindowsInstaller: launch, updatesDir: path.join(root, 'updates') } };
  };

  it('전용 폴더에 저장하고 리다이렉트는 따라가지 않는다', async () => {
    const { launch, fetchImpl, deps } = setup();
    expect(await installWindowsUpdate(request, deps)).toMatchObject({ ok: true, filePath: path.join(root, 'updates', request.filename) });
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
    fetchImpl.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://evil.example/x.exe' } }));
    expect(await installWindowsUpdate(request, deps)).toMatchObject({ ok: false });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('업데이트 폴더가 링크면 내려받지 않는다', async () => {
    const { launch, fetchImpl, deps } = setup();
    await mkdir(path.join(root, 'elsewhere'));
    await symlink(path.join(root, 'elsewhere'), deps.updatesDir, 'junction');
    expect(await installWindowsUpdate(request, deps)).toMatchObject({ ok: false, error: '업데이트 폴더에 링크가 있어 중단했습니다.' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(await readdir(path.join(root, 'elsewhere'))).toEqual([]);
  });

  it('검증 뒤 파일이 바뀌거나 안전 종료가 취소되면 실행하지 않는다', async () => {
    const { launch, deps } = setup();
    const swapped = await installWindowsUpdate(request, {
      ...deps, beforeLaunch: async () => { await writeFile(path.join(deps.updatesDir, request.filename), 'evil'); return null; },
    });
    expect(swapped).toMatchObject({ ok: false, launched: false });
    expect(await installWindowsUpdate(request, { ...deps, beforeLaunch: async () => '취소됨' })).toMatchObject({ ok: false, launched: false, error: '취소됨' });
    expect(launch).not.toHaveBeenCalled();
  });

  it('페어링된 호스트 주소만 허용한다', () => {
    const paired = { lanUrl: 'http://192.168.0.2:48712', namedTunnelUrl: 'https://pc.example.com/' };
    expect(isPairedHostUpdateUrl('http://192.168.0.2:48712/a', paired)).toBe(true);
    expect(isPairedHostUpdateUrl('https://pc.example.com/a', paired)).toBe(true);
    for (const url of [
      'http://192.168.0.2:9999/a', 'http://192.168.0.3:48712/a', 'http://pc.example.com/a', 'https://pc.example.com.evil.test/a',
      'https://u:p@pc.example.com/a', 'https://any.trycloudflare.com/a', 'not a url',
    ]) expect(isPairedHostUpdateUrl(url, paired), url).toBe(false);
    // Quick 터널 주소는 저장되지 않으므로 Gist로 연결한 세션에서만 허용한다.
    expect(isPairedHostUpdateUrl('https://any.trycloudflare.com/a', { ...paired, gistId: 'g' })).toBe(true);
    expect(isPairedHostUpdateUrl('https://any.trycloudflare.com.evil.test/a', { ...paired, gistId: 'g' })).toBe(false);
    // 저장된 페어링이 없으면 사설망·Tailscale 주소만 허용한다.
    expect(isPairedHostUpdateUrl('http://100.64.1.2:48712/a', null)).toBe(true);
    expect(isPairedHostUpdateUrl('https://evil.example/a', null)).toBe(false);
    expect(isPairedHostUpdateUrl('http://10.evil.example/a', null)).toBe(false);
  });

  it('IPC는 외부 주소를 거부하고, 안전 종료를 마친 뒤 설치기를 띄우고 앱을 끈다', async () => {
    const { launch, fetchImpl } = setup();
    const order: string[] = [];
    launch.mockImplementation(() => { order.push('launch'); });
    const push = vi.fn<PushFn>((channel, payload) => {
      if (channel === 'app:shutdown-progress' && (payload as { flow: string }).flow === 'finished') order.push('shutdown');
    });
    const services = await createServices({
      push, updater: { disabled: true, onInstallerLaunched: () => { order.push('quit'); } },
      windowsUpdate: { fetchImpl: fetchImpl as unknown as typeof fetch, launchWindowsInstaller: launch },
    });
    try {
      const install = services.handlers.invoke['remote-client:install-windows-update'];
      expect(await install({ ...request, version: '2.6.2', url: 'https://evil.example/x' })).toMatchObject({ ok: false });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(await install({ ...request, version: '2.6.2' })).toMatchObject({ ok: true, launched: true });
      expect(order).toEqual(['shutdown', 'launch', 'quit']);
      expect(await readFile(path.join(root, 'profile', 'updates', request.filename))).toEqual(body);
    } finally {
      await services.dispose();
    }
  }, 30_000);
});

describe('REQ-2 창 보안과 치명 예외', () => {
  it('webview를 끄고, 카메라는 주 창 메인 프레임에만, 탐색·리다이렉트·webview 부착은 막고, 반복되는 치명 예외는 정리 후 종료한다', async () => {
    expect(createWindowOptions('preload.js').webPreferences).toMatchObject({ webviewTag: false, sandbox: true });

    const contents = Object.assign(new EventEmitter(), {
      id: 1, isDestroyed: () => false, setWindowOpenHandler: vi.fn(),
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
    });
    class FakeWindow extends EventEmitter {
      readonly webContents = contents;
      readonly contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
      isDestroyed() { return false; }
      loadFile() { return Promise.resolve(); }
      show() { /* 표시하지 않는다 */ }
    }
    const app = Object.assign(new EventEmitter(), {
      isPackaged: true, requestSingleInstanceLock: () => true, whenReady: async () => undefined, quit: vi.fn(), exit: vi.fn(),
      setAppUserModelId: vi.fn(), getPath: () => root, getAppPath: () => root, getVersion: () => '2.6.2',
    });
    const dispose = vi.fn(async () => undefined);
    vi.resetModules();
    vi.doMock('electron', () => ({
      app, BrowserWindow: FakeWindow, WebContentsView: class {}, dialog: {}, ipcMain: { handle: vi.fn(), on: vi.fn() },
      Menu: { setApplicationMenu: vi.fn() }, powerMonitor: new EventEmitter(), protocol: { registerSchemesAsPrivileged: vi.fn() }, shell: {},
      session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), protocol: { handle: vi.fn() }, webRequest: { onBeforeRequest: vi.fn() }, on: vi.fn() }) },
    }));
    vi.doMock('../src/main/away/windows-lid', () => ({ createWindowsLidMonitor: () => null }));
    vi.doMock('../src/main/preview/isolated-view', () => ({
      PREVIEW_PARTITION: 'p', configureIsolatedSession: vi.fn(), createIsolatedViewManager: () => ({ disposeAll: vi.fn(), allowedOrigins: () => [] }),
    }));
    vi.doMock('../src/main/ipc/app-services', () => ({
      createAppServices: async () => ({
        handlers: { invoke: {}, send: {} }, readGlobalTheme: async () => 'nocturne', previewRoots: () => [], recordError: vi.fn(), dispose,
      }),
    }));
    vi.doMock('../src/main/ipc/guard', () => ({
      createAppUrlMatcher: () => () => true, isTrustedIpcSender: () => true, registerIpcHandlers: vi.fn(), senderFactsFromEvent: () => null,
    }));
    const events = ['uncaughtException', 'unhandledRejection'] as const;
    const before = events.map(name => process.listeners(name as 'uncaughtException'));
    const added = (index: number) => process.listeners(events[index] as 'uncaughtException').filter(fn => !before[index]!.includes(fn));
    try {
      await import('../src/main/index');
      await vi.waitFor(() => expect(contents.listenerCount('will-redirect')).toBe(1));
      for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
        const event = { preventDefault: vi.fn() };
        contents.emit(name, event);
        expect(event.preventDefault, name).toHaveBeenCalledTimes(1);
      }

      const requestHandler = contents.session.setPermissionRequestHandler.mock.calls[0]![0] as
        (sender: unknown, permission: string, callback: (ok: boolean) => void, details: unknown) => void;
      const checkHandler = contents.session.setPermissionCheckHandler.mock.calls[0]![0] as
        (sender: unknown, permission: string, origin: string, details: unknown) => boolean;
      const ask = (sender: unknown, isMainFrame: boolean) => {
        let allowed: boolean | undefined;
        requestHandler(sender, 'media', ok => { allowed = ok; }, { isMainFrame, mediaTypes: ['video'] });
        return [allowed, checkHandler(sender, 'media', '', { isMainFrame, mediaType: 'video' })];
      };
      expect(ask(contents, true)).toEqual([true, true]);
      expect(ask(contents, false)).toEqual([false, false]);
      expect(ask({}, true)).toEqual([false, false]);

      const onFatal = added(0)[0] as (error: Error) => void;
      for (let i = 0; i < 4; i += 1) onFatal(new Error('일시 오류'));
      expect(dispose).not.toHaveBeenCalled();
      onFatal(new Error('다섯 번째'));
      onFatal(new Error('여섯 번째'));
      await vi.waitFor(() => expect(app.exit).toHaveBeenCalledExactlyOnceWith(1));
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      events.forEach((name, index) => { for (const fn of added(index)) process.removeListener(name, fn); });
      for (const id of ['electron', '../src/main/away/windows-lid', '../src/main/preview/isolated-view', '../src/main/ipc/app-services', '../src/main/ipc/guard']) vi.doUnmock(id);
      vi.resetModules();
    }
  });
});
