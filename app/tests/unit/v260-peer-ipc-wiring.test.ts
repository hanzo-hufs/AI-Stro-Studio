/**
 * TASK-689 · TASK-689-R1: 피어 제어 IPC 배선 · 로컬 실행기 · Windows 업데이터 · 비활성 프로젝트 예약 보호 ·
 * Secret Gist `gh` 토큰 자동 갱신.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import { watchHub } from '../../src/main/hub-watcher';
import { createAppServices, createLocalPeerAgent, installWindowsUpdate, type PushFn } from '../../src/main/ipc/app-services';
import { createRemoteHostServer, type RemoteHostServer } from '../../src/main/remote-host/server';
import { createRemoteHostService, type RemoteHostService, type RemoteHostServiceDeps } from '../../src/main/remote-host/service';
import { createPeerExecutor, type PeerExecFileImpl, type PeerSpawnImpl } from '../../src/main/remote-client/peer-executor';
import { ensureSecretEndpointGist, readGhAuthToken } from '../../src/main/remote-host/auto-setup';
import { createPeerAgentRegistry, type PeerAgentRegistry, type PeerActionRequestFrame } from '../../src/main/remote-host/peer-registry';
import { probeCloudflaredBinary } from '../../src/main/remote-host/prerequisites';
import { classifyRemoteInvokeChannel, isRemoteEventAllowed, REMOTE_EVENT_BLOCKED_CHANNELS } from '../../src/main/remote-host/rpc-policy';
import { createRemoteHostSecretPersistence } from '../../src/main/remote-host/secret-persistence';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { createExecutableResolver } from '../../src/main/pty/resolve';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../src/main/remote-host/server', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/main/remote-host/server')>();
  return { ...original, createRemoteHostServer: vi.fn(original.createRemoteHostServer) };
});
vi.mock('../../src/main/remote-host/service', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/main/remote-host/service')>();
  return { ...original, createRemoteHostService: vi.fn(original.createRemoteHostService) };
});
vi.mock('../../src/main/remote-host/auto-setup', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/main/remote-host/auto-setup')>();
  return {
    ...original,
    readGhAuthToken: vi.fn(original.readGhAuthToken),
    ensureSecretEndpointGist: vi.fn(original.ensureSecretEndpointGist),
  };
});
vi.mock('../../src/main/remote-host/prerequisites', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/main/remote-host/prerequisites')>();
  return { ...original, probeCloudflaredBinary: vi.fn(original.probeCloudflaredBinary) };
});
vi.mock('../../src/main/pty/resolve', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/main/pty/resolve')>();
  return { ...original, createExecutableResolver: vi.fn(original.createExecutableResolver) };
});
vi.mock('electron', () => ({
  app: { getVersion: () => '2.6.0' },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
    getSelectedStorageBackend: () => 'gnome_libsecret',
  },
  screen: {},
}));

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-peer-wiring-')));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({
    close: vi.fn(async () => undefined), snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined,
  }));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(createRemoteHostService).mockReset();
  vi.mocked(readGhAuthToken).mockReset();
  vi.mocked(ensureSecretEndpointGist).mockReset();
  vi.mocked(probeCloudflaredBinary).mockReset();
  vi.mocked(createExecutableResolver).mockReset();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe('로컬 피어 에이전트', () => {
  const agent = (isEstopActive = () => false) => createLocalPeerAgent({
    userDataDir: path.join(root, 'profile'), appVersion: '2.6.0', isEstopActive,
    executor: { adbPathResolver: async () => null, hostnameImpl: () => 'aux-pc' },
  });

  it('허용 단계는 기본 off이고 저장 값은 다시 만든 에이전트에도 남는다', async () => {
    expect(await agent().status()).toMatchObject({ hostname: 'aux-pc', appVersion: '2.6.0', allowLevel: 'off', adbDevices: [] });
    expect(await agent().setAllowLevel('device-patch')).toEqual({ ok: true, allowLevel: 'device-patch' });
    expect((await agent().status()).allowLevel).toBe('device-patch');
    expect(await agent().setAllowLevel('root')).toMatchObject({ ok: false, allowLevel: 'device-patch' });
  });

  it('깨진 설정 파일은 off로 읽는다', async () => {
    await mkdir(path.join(root, 'profile'), { recursive: true });
    await writeFile(path.join(root, 'profile', 'peer-agent-config.json'), '{', 'utf8');
    expect((await agent().status()).allowLevel).toBe('off');
  });

  it('허용 단계·승인·E-STOP에 따라 실행하거나 거부한다', async () => {
    expect(await agent().exec({ action: 'peer:list-staging' })).toMatchObject({ ok: false });
    await agent().setAllowLevel('device-patch');
    expect(await agent().exec({ action: 'peer:list-staging' })).toEqual({ ok: true, data: [] });
    expect(await agent().exec({ action: 'peer:exec-shell', payload: { command: 'echo 1' }, approved: true })).toMatchObject({ ok: false });
    await agent().setAllowLevel('full-with-approval');
    // payload 안의 approved로는 승인을 만들 수 없다.
    expect(await agent().exec({ action: 'peer:exec-shell', payload: { command: 'echo 1', approved: true } }))
      .toEqual({ ok: false, error: '셸 실행이 차단되었습니다: not-approved' });
    expect(await agent(() => true).exec({ action: 'peer:list-staging' })).toEqual({ ok: false, error: 'E-STOP 발동 중' });
    expect(await agent().exec({ action: 'peer:adb-launch-app', approved: true }))
      .toEqual({ ok: false, error: '유효하지 않은 adb 기기 시리얼입니다.' });
  });
});

describe('Windows 설치판 업데이터', () => {
  const body = Buffer.from('fake-installer');
  const sha256 = createHash('sha256').update(body).digest('hex');
  const request = { url: 'http://192.168.0.2:48712/update', sha256, filename: 'AI-Stro-Setup-2.6.0.exe' };
  const fetchImpl = vi.fn(async () => new Response(body)) as unknown as typeof fetch;

  it('SHA-256이 일치하면 저장하고 실행한다', async () => {
    const launch = vi.fn();
    const result = await installWindowsUpdate(request, { fetchImpl, launchWindowsInstaller: launch, tmpDir: root });
    const filePath = path.join(root, 'aistro-updates', request.filename);
    expect(result).toEqual({ ok: true, filePath, launched: true });
    expect(launch).toHaveBeenCalledWith(filePath);
    expect(await readFile(filePath)).toEqual(body);
  });

  it('SHA-256이 다르면 실행하지 않고 임시 파일을 지운다', async () => {
    const launch = vi.fn();
    const result = await installWindowsUpdate({ ...request, sha256: '0'.repeat(64) }, { fetchImpl, launchWindowsInstaller: launch, tmpDir: root });
    expect(result).toEqual({ ok: false, error: '설치 파일 무결성(SHA-256) 검증에 실패했습니다.' });
    expect(launch).not.toHaveBeenCalled();
    expect(await readdir(path.join(root, 'aistro-updates'))).toEqual([]);
  });

  it.each([
    { filename: '..\\AI-Stro-Setup-2.6.0.exe' }, { filename: 'AI-Stro-Setup-../x.exe' }, { filename: 'other.exe' },
    { url: 'file:///C:/x.exe' }, { sha256: 'abc' },
  ])('잘못된 요청 %o는 내려받기 전에 거부한다', async patch => {
    const download = vi.fn();
    const launch = vi.fn();
    const result = await installWindowsUpdate({ ...request, ...patch }, {
      fetchImpl: download as unknown as typeof fetch, launchWindowsInstaller: launch, tmpDir: root,
    });
    expect(result.ok).toBe(false);
    expect(download).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });
});

describe('원격 호스트 서비스 피어 API', () => {
  it('피어 목록·변경 구독·액션 발송을 서버 레지스트리에 연결하고 재시작 뒤에도 구독을 유지한다', async () => {
    const service = createRemoteHostService({
      hostId: 'host', hostVersion: '2.6.0', bindHost: '127.0.0.1', port: 0,
      verifyTotp: () => false, invoke: () => undefined, send: () => undefined,
    });
    const listener = vi.fn();
    service.onPeersChanged(listener);
    const dispatch = {
      deviceId: 'device-1', action: 'peer:status', projectPermissionMode: 'ask', estopActive: false,
    } as const;
    expect(service.listPeers()).toEqual([]);
    expect(await service.dispatchPeerAction(dispatch)).toMatchObject({ ok: false, code: 'PEER_DISCONNECTED' });
    for (let run = 0; run < 2; run += 1) {
      await service.start();
      try {
        expect(vi.mocked(createRemoteHostServer).mock.lastCall?.[0].hostVersion).toBe('2.6.0');
        const server = vi.mocked(createRemoteHostServer).mock.results.at(-1)!.value as RemoteHostServer;
        server.getPeerRegistry().upsertPeer('device-1', {
          hostname: 'aux-pc', platform: 'win32', appVersion: '2.6.0', allowLevel: 'off', adbAvailable: false, adbDevices: [],
        }, () => undefined);
        expect(service.listPeers()).toMatchObject([{ deviceId: 'device-1' }]);
        expect(listener).toHaveBeenLastCalledWith([expect.objectContaining({ deviceId: 'device-1' })]);
        expect(await service.dispatchPeerAction(dispatch)).toMatchObject({ ok: false, decision: 'deny' });
      } finally {
        await service.stop();
      }
    }
  });
});

describe('chat:queued-mutate 비활성 프로젝트 보호', () => {
  it('메인 PC에 열린 프로젝트만 예약 명령을 전달한다', async () => {
    const dirPath = path.join(root, 'project-A');
    await mkdir(path.join(dirPath, '_ai_hub'), { recursive: true });
    const project: ProjectSummary = {
      id: 'project-A', name: 'project-A', initials: 'A', dirPath, kitVersion: 'v1', orgPreset: 'A',
      plans: { claude: 'pro', codex: 'plus', gemini: 'pro' }, roles: [{ rank: 'Head', dept: '기획', cli: 'claude', model: 'demo', effort: 'high' }],
      hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
    };
    const userDataDir = path.join(root, 'profile');
    await mkdir(userDataDir);
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
    const push = vi.fn<PushFn>();
    const services = await createAppServices({
      userDataDir, resourcesPath: root, push,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });
    try {
      const { invoke } = services.handlers;
      const command = { projectId: project.id, roleKey: 'role-0', action: 'add', text: '예약' } as const;
      const rejected = {
        ok: false, error: '메인 PC가 현재 다른 프로젝트를 표시 중입니다. 메인 PC에서 같은 프로젝트를 연 뒤 다시 시도해 주세요.',
      };
      expect(await invoke['chat:queued-mutate'](command)).toEqual(rejected);
      expect(await invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
      expect(await invoke['chat:queued-mutate']({ ...command, projectId: 'project-B' })).toEqual(rejected);
      expect(push.mock.calls.some(([channel]) => channel === 'chat:queued-command')).toBe(false);
      expect(await invoke['chat:queued-mutate'](command)).toEqual({ ok: true });
      expect(push).toHaveBeenLastCalledWith('chat:queued-command', command);
    } finally {
      await services.dispose();
    }
  });
});

const createServices = (userDataDir: string, extra: Partial<Parameters<typeof createAppServices>[0]> = {}) => createAppServices({
  userDataDir, resourcesPath: root, push: vi.fn<PushFn>(), updater: { disabled: true },
  pickDirectory: async () => ({ canceled: true, dirPath: null }),
  openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  ...extra,
});

const persistence = (userDataDir: string) => createRemoteHostSecretPersistence(userDataDir, {
  isAvailable: () => true, encrypt: value => Buffer.from(value), decrypt: value => value.toString(),
});

function enableRemoteHost(userDataDir: string, patch: { githubToken?: string; gistId?: string } = {}): void {
  const store = persistence(userDataDir);
  store.save({ ...store.load(), enabled: true, ...patch });
}

function fakeHost(registry: PeerAgentRegistry = createPeerAgentRegistry()) {
  const issueApkDownloadUrlForPeer = vi.fn<RemoteHostService['issueApkDownloadUrlForPeer']>(async () => ({
    downloadUrl: 'http://192.168.0.2:48712/apk/t', expectedSha256: 'a'.repeat(64), filename: 'AI-Stro-Mobile.apk', version: '2.6.0',
  }));
  const host = {
    start: async () => undefined, stop: async () => undefined, publishEvent: () => null, getStatus: () => ({
      running: true, port: 48712, quickTunnelUrl: null, namedTunnelUrl: null, lanUrl: null, tailscaleUrl: null,
      deviceCount: 0, lastGistSyncAt: null, lastError: null,
    }),
    listPeers: () => registry.listPeers(),
    onPeersChanged: (listener: Parameters<PeerAgentRegistry['onChange']>[0]) => registry.onChange(listener),
    dispatchPeerAction: (input: Parameters<PeerAgentRegistry['dispatchAction']>[0]) => registry.dispatchAction(input),
    issueApkDownloadUrlForPeer,
  };
  vi.mocked(createRemoteHostService).mockImplementation(() => host as unknown as RemoteHostService);
  return { registry, issueApkDownloadUrlForPeer };
}

const NEW_INVOKE = [
  'peer-agent:list', 'peer-agent:dispatch', 'peer-agent:local-status', 'peer-agent:local-config',
  'peer-agent:local-exec', 'remote-client:install-windows-update',
] as const;

describe('신규 7채널 원격 정책', () => {
  it('invoke 6채널은 신뢰 등급과 무관하게 LOCAL_ONLY이고 이벤트는 차단한다', () => {
    for (const channel of NEW_INVOKE) expect(classifyRemoteInvokeChannel(channel, {})).toBe('LOCAL_ONLY');
    expect(REMOTE_EVENT_BLOCKED_CHANNELS.has('peer-agent:changed')).toBe(true);
    expect(isRemoteEventAllowed('peer-agent:changed')).toBe(false);
  });

  it('요청 스키마는 알 수 없는 액션·허용 단계·추가 키를 거부한다', () => {
    const dispatch = { deviceId: 'd', projectId: 'p', action: 'peer:status' };
    expect(INVOKE_SCHEMAS['peer-agent:dispatch'].safeParse(dispatch).success).toBe(true);
    expect(INVOKE_SCHEMAS['peer-agent:dispatch'].safeParse({ ...dispatch, action: 'peer:format' }).success).toBe(false);
    expect(INVOKE_SCHEMAS['peer-agent:dispatch'].safeParse({ ...dispatch, projectPermissionMode: 'full-access' }).success).toBe(false);
    expect(INVOKE_SCHEMAS['peer-agent:local-config'].safeParse({ allowLevel: 'root' }).success).toBe(false);
  });
});

describe('peer-agent:dispatch 배선', () => {
  it('프로젝트 권한 모드로 판정을 나누고 apkTarget 티켓을 주입하며 목록 변경을 푸시한다', async () => {
    const userDataDir = path.join(root, 'profile');
    const modes = { full: 'full-access', ask: 'ask', inherit: undefined } as const;
    const projects: ProjectSummary[] = [];
    for (const [id, permissionMode] of Object.entries(modes)) {
      const dirPath = path.join(root, id);
      await mkdir(path.join(dirPath, '_ai_hub'), { recursive: true });
      projects.push({
        id, name: id, initials: 'P', dirPath, kitVersion: 'v1', orgPreset: 'A',
        plans: { claude: 'pro', codex: 'plus', gemini: 'pro' }, roles: [{ rank: 'Head', dept: '기획', cli: 'claude', model: 'demo', effort: 'high' }],
        hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z', ...(permissionMode ? { permissionMode } : {}),
      });
    }
    await mkdir(userDataDir);
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify(projects));
    enableRemoteHost(userDataDir);
    const { registry, issueApkDownloadUrlForPeer } = fakeHost();
    const push = vi.fn<PushFn>();
    const services = await createServices(userDataDir, { push });
    try {
      const { invoke, send } = services.handlers;
      await invoke['settings:global-update']({ patch: { defaultPermissionMode: 'plan' } });
      const frames: PeerActionRequestFrame[] = [];
      registry.upsertPeer('device-1', {
        hostname: 'aux-pc', platform: 'win32', appVersion: '2.6.0', allowLevel: 'device-patch', adbAvailable: true, adbDevices: [],
      }, frame => {
        if (frame.type !== 'peer-action-request') return;
        frames.push(frame);
        queueMicrotask(() => registry.handleActionResult('device-1', { type: 'peer-action-result', requestId: frame.requestId, ok: true, result: 'done' }));
      });
      expect(push).toHaveBeenCalledWith('peer-agent:changed', { peers: [expect.objectContaining({ deviceId: 'device-1' })] });
      expect((await invoke['peer-agent:list']({})).peers).toMatchObject([{ deviceId: 'device-1' }]);

      const install = { deviceId: 'device-1', action: 'peer:adb-install-apk', apkTarget: 'mobile' } as const;
      expect(await invoke['peer-agent:dispatch']({ ...install, projectId: 'full', payload: { serial: 'emulator-5554' } }))
        .toEqual({ ok: true, decision: 'allow', riskTier: 'R1', result: 'done' });
      expect(issueApkDownloadUrlForPeer).toHaveBeenLastCalledWith('device-1', 'mobile');
      expect(frames.at(-1)?.payload).toEqual({
        serial: 'emulator-5554', downloadUrl: 'http://192.168.0.2:48712/apk/t',
        expectedSha256: 'a'.repeat(64), filename: 'AI-Stro-Mobile.apk',
      });
      expect(await invoke['peer-agent:dispatch']({ ...install, projectId: 'ask' }))
        .toMatchObject({ ok: false, decision: 'require-approval' });
      expect(await invoke['peer-agent:dispatch']({ ...install, projectId: 'ask', approved: true }))
        .toMatchObject({ ok: true, decision: 'require-approval' });
      // 권한 모드가 없는 프로젝트와 없는 프로젝트는 전역 기본값(plan)을 따른다.
      for (const projectId of ['inherit', 'missing']) {
        expect(await invoke['peer-agent:dispatch']({ ...install, projectId })).toMatchObject({ ok: false, decision: 'deny' });
      }

      issueApkDownloadUrlForPeer.mockResolvedValueOnce(null);
      expect(await invoke['peer-agent:dispatch']({ ...install, projectId: 'full' })).toMatchObject({ ok: false });

      const issued = issueApkDownloadUrlForPeer.mock.calls.length;
      send['chain:estop']({ active: true });
      expect(await invoke['peer-agent:dispatch']({ ...install, projectId: 'full' })).toMatchObject({ ok: false, decision: 'deny' });
      expect(issueApkDownloadUrlForPeer).toHaveBeenCalledTimes(issued);
      expect(frames).toHaveLength(2);
    } finally {
      await services.dispose();
    }
  }, 30_000);
});

describe('peer:adb-launch-app과 실행 중 중단', () => {
  const adbAgent = (execFileImpl: PeerExecFileImpl) => createLocalPeerAgent({
    userDataDir: path.join(root, 'profile'), appVersion: '2.6.0', isEstopActive: () => false,
    executor: { adbPathResolver: async () => 'adb', execFileImpl },
  });
  const launch = { action: 'peer:adb-launch-app', payload: { serial: 'emulator-5554', packageId: 'com.example.app' } };

  it('검증한 serial·package로 adb를 실행하고 앱이 없으면 실패로 돌려준다', async () => {
    let output = '';
    const execFileImpl = vi.fn<PeerExecFileImpl>((_file, _args, _options, callback) => { callback(null, output, ''); return {}; });
    const agent = adbAgent(execFileImpl);
    await agent.setAllowLevel('device-patch');
    expect(await agent.exec(launch)).toMatchObject({ ok: true });
    expect(execFileImpl.mock.lastCall?.[1]).toEqual(
      ['-s', 'emulator-5554', 'shell', 'monkey', '-p', 'com.example.app', '-c', 'android.intent.category.LAUNCHER', '1'],
    );
    output = '** No activities found to run, monkey aborted.';
    expect(await agent.exec(launch)).toEqual({ ok: false, error: '앱 실행에 실패했습니다.' });
    const calls = execFileImpl.mock.calls.length;
    expect(await agent.exec({ ...launch, payload: { serial: 'emulator-5554', packageId: 'a; rm -rf /' } })).toMatchObject({ ok: false });
    expect(execFileImpl).toHaveBeenCalledTimes(calls);
  });

  it('abortAll은 실행 중인 adb 호출의 신호를 중단한다', async () => {
    let signal: AbortSignal | undefined;
    const agent = adbAgent((_file, args, options, callback) => {
      if (args[0] === 'version') callback(null, '', '');
      else {
        signal = options.signal;
        signal?.addEventListener('abort', () => callback(new Error('aborted'), '', ''));
      }
      return {};
    });
    await agent.setAllowLevel('device-patch');
    const pending = agent.exec(launch);
    await vi.waitFor(() => expect(signal).toBeDefined());
    agent.abortAll();
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual({ ok: false, error: 'E-STOP 또는 앱 종료로 작업을 중단했습니다.' });
  });

  it.each(['estop', 'dispose'] as const)('IPC로 실행 중인 셸을 %s 시 프로세스 트리까지 중단한다', async trigger => {
    const child = Object.assign(new EventEmitter(), {
      pid: 4242, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(() => true),
    });
    const spawnImpl = vi.fn(() => child) as unknown as PeerSpawnImpl;
    const killTreeImpl = vi.fn(async () => undefined);
    const services = await createServices(path.join(root, 'profile'), {
      peerExecutor: { adbPathResolver: async () => null, spawnImpl, killTreeImpl },
    });
    try {
      const { invoke, send } = services.handlers;
      expect(await invoke['peer-agent:local-config']({ allowLevel: 'full-with-approval' })).toMatchObject({ ok: true });
      expect(await invoke['peer-agent:local-status']({})).toMatchObject({ allowLevel: 'full-with-approval', appVersion: '2.6.0' });
      const pending = invoke['peer-agent:local-exec']({ requestId: 'r1', action: 'peer:exec-shell', payload: { command: 'wait' }, approved: true });
      await vi.waitFor(() => expect(spawnImpl).toHaveBeenCalled());
      if (trigger === 'estop') send['chain:estop']({ active: true });
      else void services.dispose();
      expect(await pending).toEqual({ ok: false, error: 'E-STOP 또는 앱 종료로 작업을 중단했습니다.' });
      expect(killTreeImpl).toHaveBeenCalledWith(4242);
      expect(child.kill).toHaveBeenCalled();
    } finally {
      await services.dispose();
    }
  });

  it.runIf(process.platform === 'win32')('Windows에서 중단하면 cmd.exe의 자식 프로세스도 종료한다', async () => {
    await writeFile(path.join(root, 'spin.js'), "require('fs').writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000);");
    const executor = createPeerExecutor({ stagingRoot: path.join(root, 'staging'), getClientAllowLevel: () => 'full-with-approval' });
    const controller = new AbortController();
    const pending = executor.executePeerShellCommand({ command: 'node spin.js', cwd: root, approved: true }, { signal: controller.signal });
    let pid = 0;
    try {
      await vi.waitFor(async () => {
        pid = Number(await readFile(path.join(root, 'pid.txt'), 'utf8'));
        expect(pid).toBeGreaterThan(0);
      }, { timeout: 10_000 });
      controller.abort();
      expect(await pending).toMatchObject({ ok: false, aborted: true });
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5_000 });
    } finally {
      controller.abort();
      try { if (pid) process.kill(pid); } catch { /* 이미 종료됨 */ }
    }
  }, 30_000);
});

describe('remote-client:install-windows-update IPC', () => {
  it('SHA-256이 같을 때만 실행하고 경로탈출 파일명과 E-STOP을 차단한다', async () => {
    const body = Buffer.from('fake-installer');
    const launch = vi.fn();
    const fetchImpl = vi.fn(async () => new Response(body));
    const services = await createServices(path.join(root, 'profile'), {
      windowsUpdate: { fetchImpl: fetchImpl as unknown as typeof fetch, launchWindowsInstaller: launch, tmpDir: root },
    });
    try {
      const install = services.handlers.invoke['remote-client:install-windows-update'];
      const request = {
        url: 'http://192.168.0.2:48712/update', sha256: createHash('sha256').update(body).digest('hex'),
        filename: 'AI-Stro-Setup-2.6.0.exe', version: '2.6.0',
      };
      expect(await install(request)).toMatchObject({ ok: true, launched: true });
      expect(await install({ ...request, sha256: '0'.repeat(64) })).toMatchObject({ ok: false });
      expect(await install({ ...request, filename: '..\\AI-Stro-Setup-2.6.0.exe' })).toMatchObject({ ok: false });
      expect(launch).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      // 내려받는 도중 E-STOP이 켜지면 검증을 통과해도 실행하지 않는다.
      fetchImpl.mockImplementationOnce(async () => {
        services.handlers.send['chain:estop']({ active: true });
        return new Response(body);
      });
      expect(await install(request)).toMatchObject({ ok: false, launched: false });
      expect(await install(request)).toEqual({ ok: false, error: '비상 정지 중에는 설치 파일을 실행할 수 없습니다.' });
      expect(launch).toHaveBeenCalledTimes(1);
    } finally {
      await services.dispose();
    }
  });
});

describe('issueApkDownloadUrlForPeer', () => {
  it('등록 기기에만 실제로 내려받을 수 있는 티켓 주소를 만든다', async () => {
    const body = Buffer.from('fake-apk');
    const filePath = path.join(root, 'AI-Stro-Mobile-2.6.0.apk');
    await writeFile(filePath, body);
    const sha256 = createHash('sha256').update(body).digest('hex');
    let available = true;
    const service = createRemoteHostService({
      hostId: 'host', bindHost: '127.0.0.1', port: 0, lanUrl: 'http://lan.test:48712',
      verifyTotp: () => false, invoke: () => undefined, send: () => undefined,
      resolveClientApk: async () => available ? {
        target: 'mobile', version: '2.6.0', buildTimeMs: 1, sizeBytes: body.length, sha256, filename: path.basename(filePath), filePath,
      } : null,
      devicePersistence: {
        load: () => [{
          deviceId: 'device-1', deviceName: 'aux', platform: 'windows', pairedAt: 1, trustTier: 'trusted',
          deviceSecret: 'ab'.repeat(32), refreshTokenHash: 'cd'.repeat(32), refreshExpiresAt: Date.now() + 60_000, revokedRefreshHashes: [],
        }],
        save: () => undefined,
      },
    });
    expect(await service.issueApkDownloadUrlForPeer('device-1', 'mobile')).toBeNull();
    const status = await service.start();
    try {
      const issued = await service.issueApkDownloadUrlForPeer('device-1', 'mobile');
      expect(issued).toEqual({
        downloadUrl: expect.stringMatching(/^http:\/\/lan\.test:48712\/api\/v1\/client-update\/apk\/[0-9a-f]{64}$/),
        expectedSha256: sha256, filename: 'AI-Stro-Mobile-2.6.0.apk', version: '2.6.0',
      });
      const response = await fetch(issued!.downloadUrl.replace('lan.test:48712', `127.0.0.1:${status.port}`));
      expect(Buffer.from(await response.arrayBuffer())).toEqual(body);
      expect(await service.issueApkDownloadUrlForPeer('unknown', 'mobile')).toBeNull();
      available = false;
      expect(await service.issueApkDownloadUrlForPeer('device-1', 'mobile')).toBeNull();
    } finally {
      await service.stop();
    }
  });
});

describe('Secret Gist 토큰 자동 갱신', () => {
  /** `accepted` 토큰만 받는 GitHub. 시도한 토큰을 순서대로 남긴다. */
  function fakeGithub(accepted: () => string) {
    const patched: string[] = [];
    const attempts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const token = (init.headers as Record<string, string>).Authorization!.slice('Bearer '.length);
      if (init.method === 'GET') attempts.push(token);
      if (token !== accepted()) return new Response(null, { status: 401 });
      if (init.method === 'PATCH') patched.push(token);
      return Response.json({ public: false });
    }));
    return { patched, attempts };
  }

  const startService = async (gist: Pick<NonNullable<RemoteHostServiceDeps['gistConfig']>, 'token' | 'resolveToken'>) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
    const service = createRemoteHostService({
      hostId: 'host', bindHost: '127.0.0.1', port: 0, verifyTotp: () => false, invoke: () => undefined, send: () => undefined,
      tunnelConfig: { mode: 'quick', spawnProcess: () => child },
      gistConfig: { gistId: 'abc123', encKey32: new Uint8Array(32), ...gist },
    });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await service.start();
    child.stdout.write('https://fake-host.trycloudflare.com\n');
    return service;
  };

  it('만료된 저장 토큰 대신 최신 토큰을 쓰고 6시간마다 갱신하며 stop에서 타이머를 지운다', async () => {
    let current = 'gho_new';
    const github = fakeGithub(() => current);
    const service = await startService({ token: 'gho_expired', resolveToken: async () => current });
    try {
      await vi.waitFor(() => expect(github.patched).toEqual(['gho_new']));
      current = 'gho_next';
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 - 1_000);
      expect(github.patched).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(github.patched).toEqual(['gho_new', 'gho_next']));
    } finally {
      await service.stop();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('401이면 토큰을 다시 조회해 한 번 재시도하고, 다음 성공이 lastError를 지운다', async () => {
    let accepted = 'gho_new';
    const tokens = ['gho_stale', 'gho_new'];
    const github = fakeGithub(() => accepted);
    const resolveToken = vi.fn(async () => tokens.shift() ?? 'gho_new');
    const service = await startService({ token: 'gho_expired', resolveToken });
    try {
      await vi.waitFor(() => expect(service.getStatus().lastGistSyncAt).not.toBeNull());
      expect(github.attempts).toEqual(['gho_stale', 'gho_new']);
      expect(service.getStatus().lastError).toBeNull();

      accepted = 'gho_other';
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
      await vi.waitFor(() => expect(service.getStatus().lastError).toBe('remote-host-gist-sync-failed'));
      // 토큰이 그대로면 재시도하지 않는다.
      expect(github.attempts).toEqual(['gho_stale', 'gho_new', 'gho_new']);

      accepted = 'gho_new';
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
      await vi.waitFor(() => expect(service.getStatus().lastError).toBeNull());
    } finally {
      await service.stop();
    }
  });

  describe('app-services 토큰 선택', () => {
    const userDataDir = () => path.join(root, 'profile');
    const saved = () => persistence(userDataDir()).load().githubToken;
    beforeEach(async () => {
      await mkdir(userDataDir());
      vi.mocked(createExecutableResolver).mockReturnValue(name => name.startsWith('gh') ? 'C:/fake/gh.exe' : null);
      vi.mocked(probeCloudflaredBinary).mockResolvedValue({ installed: true, version: 'test' });
      vi.mocked(readGhAuthToken).mockResolvedValue('gho_new');
      vi.mocked(ensureSecretEndpointGist).mockResolvedValue('abc123');
      fakeHost();
    });

    it.each([
      { stored: 'gho_old', cli: 'gho_new', used: 'gho_new', after: 'gho_new' },
      { stored: '', cli: 'gho_new', used: 'gho_new', after: 'gho_new' },
      { stored: 'ghp_manual', cli: 'gho_new', used: 'ghp_manual', after: 'ghp_manual' },
      { stored: 'gho_old', cli: null, used: 'gho_old', after: 'gho_old' },
    ])('resolveToken: 저장 $stored · gh $cli → $used', async ({ stored, cli, used, after }) => {
      enableRemoteHost(userDataDir(), { githubToken: stored, gistId: 'abc123' });
      vi.mocked(readGhAuthToken).mockResolvedValue(cli);
      const services = await createServices(userDataDir());
      try {
        const resolveToken = vi.mocked(createRemoteHostService).mock.lastCall?.[0].gistConfig?.resolveToken;
        expect(await resolveToken?.()).toBe(used);
        expect(saved()).toBe(after);
      } finally {
        await services.dispose();
      }
    });

    const autoSetup = async (stored: string) => {
      enableRemoteHost(userDataDir(), { githubToken: stored, gistId: 'abc123' });
      const services = await createServices(userDataDir());
      try {
        return await services.handlers.invoke['remote-host:auto-setup-quick-gist']({});
      } finally {
        await services.dispose();
      }
    };
    const usedTokens = () => vi.mocked(ensureSecretEndpointGist).mock.calls.map(([options]) => options.token);

    it('auto-setup은 만료형 저장 토큰보다 최신 gh 토큰을 먼저 쓴다', async () => {
      expect(await autoSetup('gho_old')).toMatchObject({ ok: true });
      expect(usedTokens()).toEqual(['gho_new']);
      expect(saved()).toBe('gho_new');
    });

    it('auto-setup은 수동 PAT가 실패하면 gh 토큰으로 한 번 더 시도한다', async () => {
      vi.mocked(ensureSecretEndpointGist).mockRejectedValueOnce(new Error('github-gist-setup-failed'));
      expect(await autoSetup('ghp_manual')).toMatchObject({ ok: true });
      expect(usedTokens()).toEqual(['ghp_manual', 'gho_new']);
      expect(saved()).toBe('gho_new');
    });

    it('auto-setup은 폴백할 토큰이 없으면 실패를 그대로 알린다', async () => {
      vi.mocked(ensureSecretEndpointGist).mockRejectedValue(new Error('github-gist-setup-failed'));
      expect(await autoSetup('gho_old')).toMatchObject({ ok: false, reason: 'github-gist-setup-failed' });
      expect(usedTokens()).toEqual(['gho_new']);
    });
  });
});
