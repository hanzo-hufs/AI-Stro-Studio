import { lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubWatchOptions } from '../../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';
import { createLocalBuildWatcher, createUpdaterService, isAiStroSelfProject } from '../../src/main/updater';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/updater', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/main/updater')>();
  return { ...actual, createLocalBuildWatcher: vi.fn(actual.createLocalBuildWatcher) };
});
vi.mock('../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/hub-watcher')>(),
  watchHub: vi.fn((_options: HubWatchOptions) => ({
    close: async () => undefined, checkContracts: async () => undefined,
    snapshot: () => ({ archiveClosedRows: [], tasks: [] }),
  })),
}));
vi.mock('../../src/main/protocol/quota-probe', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/protocol/quota-probe')>(),
  probeAllCliQuotas: async () => ({}),
}));

let root: string;
let releaseDir: string;
let watcher: ReturnType<typeof createLocalBuildWatcher> | undefined;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'aistro-local-build-'));
  releaseDir = path.join(root, 'app', 'release');
  mkdirSync(releaseDir, { recursive: true });
});

afterEach(() => {
  watcher?.stop();
  watcher = undefined;
  rmSync(root, { recursive: true, force: true });
});

function writeProject(name = 'ai-stro-app', version?: string): void {
  writeFileSync(path.join(root, 'app', 'package.json'), JSON.stringify(version ? { name, version } : { name }));
}

function writeBuild(version: string, contents = 'installer'): string {
  const file = path.join(releaseDir, `AI-Stro-Setup-${version}.exe`);
  writeFileSync(file, contents);
  return file;
}

function watch(appStartedAtMs = Date.now() - 5_000) {
  const onBuildReady = vi.fn();
  const localWatcher = createLocalBuildWatcher({
    workspaceRoot: root, currentVersion: '2.3.0', appStartedAtMs,
    pollIntervalMs: 15, settleMs: 100, onBuildReady,
  });
  watcher = localWatcher;
  return { localWatcher, onBuildReady };
}

describe('로컬 빌드 감시', () => {
  it('패키지 이름을 확인하고 매니페스트 부재와 파싱 오류를 거부한다', async () => {
    expect(await isAiStroSelfProject(root)).toBe(false);
    writeProject('another-app');
    expect(await isAiStroSelfProject(root)).toBe(false);
    writeFileSync(path.join(root, 'app', 'package.json'), '{');
    expect(await isAiStroSelfProject(root)).toBe(false);
    writeProject();
    expect(await isAiStroSelfProject(root)).toBe(true);
  });

  it('다른 프로젝트에서는 감시를 시작하지 않는다', async () => {
    writeProject('another-app');
    writeBuild('2.4.0');
    const { localWatcher, onBuildReady } = watch();
    expect(await localWatcher.start()).toEqual({ active: false });
    expect(localWatcher.active).toBe(false);
    expect(onBuildReady).not.toHaveBeenCalled();
  });

  it('크기가 변하는 빌드를 보류하고 안정화된 최신 빌드를 한 번만 알린다', async () => {
    writeProject();
    writeBuild('2.9.0');
    const filePath = writeBuild('2.10.0', 'a');
    const { localWatcher, onBuildReady } = watch();
    expect(await localWatcher.start()).toEqual({ active: true });
    await delay(30);
    writeBuild('2.10.0', 'ab');
    await delay(30);
    writeBuild('2.10.0', 'abc');
    await delay(60);
    expect(onBuildReady).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(onBuildReady).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ version: '2.10.0', filePath, sizeBytes: 3 }),
    ));
    await delay(130);
    expect(onBuildReady).toHaveBeenCalledTimes(1);
    localWatcher.stop();
    writeBuild('2.11.0');
    await delay(130);
    expect(localWatcher.active).toBe(false);
    expect(onBuildReady).toHaveBeenCalledTimes(1);
  });

  it('실행 전 동일 버전을 무시하고 동일 버전 재빌드와 상위 버전을 알린다', async () => {
    writeProject();
    const startedAt = Date.now();
    const filePath = writeBuild('2.3.0');
    const oldTime = new Date(startedAt - 10_000);
    utimesSync(filePath, oldTime, oldTime);
    const { localWatcher, onBuildReady } = watch(startedAt);
    await localWatcher.start();
    await delay(150);
    expect(onBuildReady).not.toHaveBeenCalled();
    writeBuild('2.3.0', 'rebuilt');
    await vi.waitFor(() => expect(onBuildReady).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ version: '2.3.0', filePath }),
    ));
    const newer = writeBuild('2.4.0');
    await vi.waitFor(() => expect(onBuildReady).toHaveBeenNthCalledWith(
      2, expect.objectContaining({ version: '2.4.0', filePath: newer }),
    ));
  });

  it('현재 package.json 버전보다 높은 구버전 잔여 설치 파일(예: 5.0.0)을 무시한다', async () => {
    writeProject('ai-stro-app', '2.3.0');
    writeBuild('5.0.0');
    const { localWatcher, onBuildReady } = watch();
    await localWatcher.start();
    await delay(150);
    expect(onBuildReady).not.toHaveBeenCalled();
    writeProject('ai-stro-app', '2.3.1');
    const valid = writeBuild('2.3.1');
    await vi.waitFor(() => expect(onBuildReady).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ version: '2.3.1', filePath: valid }),
    ));
  });
});

function updater(shutdown?: () => void) {
  const order: string[] = [];
  const spawn = vi.fn(() => {
    order.push('spawn');
    return { unref: vi.fn() };
  });
  const service = createUpdaterService({
    currentVersion: '2.3.0', userDataDir: root, platform: 'win32', spawn,
    runSafeShutdown: async () => {
      order.push('shutdown');
      shutdown?.();
    },
    onInstallerLaunched: () => { order.push('launched'); },
  });
  return { service, spawn, order };
}

describe('로컬 빌드 스테이징', () => {
  it('원본을 복사하고 사용자가 설치를 요청한 뒤 안전 종료를 거쳐 한 번 실행한다', async () => {
    const filePath = writeBuild('2.3.0');
    const cachedPath = path.join(root, 'updates', path.basename(filePath));
    mkdirSync(path.dirname(cachedPath));
    writeFileSync(cachedPath, 'previous installer');
    const { service, spawn, order } = updater();
    expect(await service.stageLocalBuildUpdate({ version: 'v2.3.0', filePath })).toMatchObject({
      status: 'downloaded', latestVersion: '2.3.0', checksumProvided: true, checksumVerified: true,
      progressPct: 100, transferredBytes: 9, totalBytes: 9,
    });
    expect(readFileSync(cachedPath, 'utf8')).toBe('installer');
    expect(readdirSync(path.dirname(cachedPath))).toEqual([path.basename(cachedPath)]);
    expect(order).toEqual([]);
    expect(await service.installUpdate()).toMatchObject({ ok: true });
    expect(await service.installUpdate()).toMatchObject({ ok: false });
    expect(spawn).toHaveBeenCalledExactlyOnceWith(cachedPath, [], { detached: true, stdio: 'ignore', shell: false });
    expect(order).toEqual(['shutdown', 'spawn', 'launched']);
  });

  it('잘못된 파일명, 버전 불일치, 심볼릭 링크를 거부한다', async () => {
    const { service, spawn } = updater();
    const wrongName = path.join(releaseDir, 'setup.exe');
    writeFileSync(wrongName, 'installer');
    const link = path.join(releaseDir, 'AI-Stro-Setup-2.4.0.exe');
    if (process.platform === 'win32') {
      symlinkSync(path.dirname(wrongName), link, 'junction');
    } else {
      symlinkSync(wrongName, link, 'file');
    }
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    for (const filePath of [wrongName, writeBuild('2.5.0'), link]) {
      expect(await service.stageLocalBuildUpdate({ version: '2.4.0', filePath })).toMatchObject({
        status: 'error', checksumVerified: false,
      });
      expect(await service.installUpdate()).toMatchObject({ ok: false });
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it('안전 종료 중 스테이징 사본이 변경되면 실행을 차단한다', async () => {
    const filePath = writeBuild('2.4.0');
    const cachedPath = path.join(root, 'updates', path.basename(filePath));
    const { service, spawn } = updater(() => writeFileSync(cachedPath, 'tampering'));
    await service.stageLocalBuildUpdate({ version: '2.4.0', filePath });
    expect(await service.installUpdate()).toMatchObject({ ok: false, reason: 'checksum-mismatch' });
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('app-services 로컬 빌드 감시 배선', () => {
  async function setup(enableBackground: boolean) {
    vi.mocked(createLocalBuildWatcher).mockClear();
    const stops: ReturnType<typeof vi.fn>[] = [];
    const projects = ['project-A', 'project-B'].map(id => {
      const dirPath = path.join(realpathSync(root), id);
      mkdirSync(path.join(dirPath, '_ai_hub'), { recursive: true });
      return {
        id, name: id, initials: id.slice(-1), dirPath, kitVersion: 'v1', orgPreset: 'A',
        plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
        roles: [{ rank: 'Head', cli: 'codex', dept: '기획', model: 'demo', effort: 'high' }],
        hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
      };
    });
    const userDataDir = path.join(root, 'profile');
    mkdirSync(userDataDir);
    writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects));
    vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
    const actual = vi.mocked(createLocalBuildWatcher).getMockImplementation()!;
    vi.mocked(createLocalBuildWatcher).mockImplementation(() => {
      const stop = vi.fn();
      stops.push(stop);
      return { active: false, start: async () => { throw new Error('start-failed'); }, stop };
    });
    const push = vi.fn<PushFn>();
    const services = await createAppServices({
      userDataDir, resourcesPath: root, push,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
      updater: {
        currentVersion: '2.3.0', enableBackground, platform: 'win32', token: null,
        fetch: async () => { throw new Error('offline'); },
      },
    });
    const open = async (index: number) => expect(
      await services.handlers.invoke['project:open']({ dirPath: projects[index]!.dirPath }),
    ).toMatchObject({ ok: true });
    const cleanup = async () => {
      await services.dispose();
      vi.mocked(createLocalBuildWatcher).mockImplementation(actual);
      vi.restoreAllMocks();
    };
    return { services, projects, stops, push, open, cleanup };
  }

  it('열기에서 시작하고 전환·닫기·종료에서 정지하며 빌드를 스테이징한다', async () => {
    const { services, projects, stops, push, open, cleanup } = await setup(true);
    try {
      await open(0); // start() 실패에도 열기는 성공한다.
      await open(0); // 같은 프로젝트 재열기는 감시자를 다시 만들지 않는다.
      expect(createLocalBuildWatcher).toHaveBeenCalledTimes(1);
      expect(createLocalBuildWatcher).toHaveBeenLastCalledWith(expect.objectContaining({
        workspaceRoot: projects[0]!.dirPath, currentVersion: '2.3.0',
      }));
      await open(1);
      expect(stops[0]).toHaveBeenCalledTimes(1);

      const { onBuildReady } = vi.mocked(createLocalBuildWatcher).mock.lastCall![0];
      const filePath = writeBuild('2.4.0');
      await onBuildReady({ version: '2.4.0', filePath, sizeBytes: 9, mtimeMs: Date.now() });
      expect(push).toHaveBeenCalledWith('app:update-changed', expect.objectContaining({ status: 'downloaded' }));

      expect(await services.handlers.invoke['project:delete']({ projectId: projects[1]!.id, mode: 'unlist', confirmName: projects[1]!.name }))
        .toMatchObject({ ok: true });
      expect(stops[1]).toHaveBeenCalledTimes(1);

      await open(0);
      await services.dispose();
      expect(stops[2]).toHaveBeenCalledTimes(1);
    } finally {
      await cleanup();
    }
  });

  it('백그라운드 기능이 꺼져 있으면 감시자를 만들지 않는다', async () => {
    const { open, cleanup } = await setup(false);
    try {
      await open(0);
      expect(createLocalBuildWatcher).not.toHaveBeenCalled();
    } finally {
      await cleanup();
    }
  });
});
