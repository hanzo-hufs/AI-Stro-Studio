import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRoleSpec, ProjectSummary } from '../contracts/ipc-channels';
import { createAdapterRegistry } from '../src/main/adapters';
import { ChatStore } from '../src/main/chat-store/store';
import { createMcpToolboxStore } from '../src/main/mcp-toolbox/store';
import { createProjectService } from '../src/main/projects/registry';
import { createRestructureService, type RestructureDeps } from '../src/main/projects/restructure';
import { PtySessionManager } from '../src/main/pty/session-manager';
import { installCloudflaredBinary, managedCloudflaredPath } from '../src/main/remote-host/auto-setup';
import { MAX_CLOUDFLARED_BINARY_BYTES, probeCloudflaredBinary, type CloudflaredProbeResult } from '../src/main/remote-host/prerequisites';
import { createLocalBuildWatcher } from '../src/main/updater/local-build-watcher';
import { CWD, makeDeps } from './unit/adapters/fake-deps';
import { createFakeSpawn } from './unit/pty/fake-pty';

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

const role: ProjectRoleSpec = { rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const chatKey = { projectId: 'project', roleKey: 'role-0', cli: 'claude' } as const;
const registryName = 'registry.json';
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'aistro-sec-storage-'));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

function project(): ProjectSummary {
  return {
    id: 'project', name: 'Example', initials: 'EX', dirPath: root,
    kitVersion: '1.0.0', orgPreset: 'A', plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [role], hasHub: false, hasGit: false, lastOpenedAt: '2026-12-30T00:00:00.000Z',
  };
}

describe('저장소 복구', () => {
  it('레지스트리 저장 직전 정본을 백업하고 스키마 손상 시 복원한다', async () => {
    const registry = path.join(root, registryName);
    const original = JSON.stringify([project()]);
    await fs.writeFile(registry, original);
    const service = createProjectService({ registryPath: registry });
    expect((await service.updatePermissionMode('project', 'plan')).ok).toBe(true);
    expect(await fs.readFile(registry + '.bak', 'utf8')).toBe(original);
    const broken = JSON.stringify([{ id: 'project' }]);
    await fs.writeFile(registry, broken);
    expect((await service.list()).projects).toEqual([project()]);
    expect(await fs.readFile(registry, 'utf8')).toBe(original);
    const preserved = (await fs.readdir(root)).find((file) => file.startsWith(registryName + '.corrupt-'));
    expect(await fs.readFile(path.join(root, preserved!), 'utf8')).toBe(broken);
  });

  it('양쪽 레지스트리 모두 손상되면 명시적으로 실패하고 정본을 보존한다', async () => {
    const registry = path.join(root, registryName);
    await fs.writeFile(registry, '{');
    await fs.writeFile(registry + '.bak', '{}');
    await expect(createProjectService({ registryPath: registry }).list()).rejects.toThrow('레지스트리를 복구하지 못했습니다');
    expect(await fs.readFile(registry, 'utf8')).toBe('{');
    expect(await fs.readFile(registry + '.bak', 'utf8')).toBe('{}');
  });

  it('대화 인덱스의 직전 정본을 검증해 복구하고 JSONL을 보존한다', async () => {
    const store = new ChatStore(root);
    const chatDir = path.join(root, 'chat');
    const index = path.join(chatDir, 'index.json');
    const before = await store.upsertSession({ ...chatKey, model: 'before' });
    const original = await fs.readFile(index, 'utf8');
    await store.upsertSession({ ...chatKey, model: 'after' });
    await fs.writeFile(path.join(chatDir, before.historyFile), 'history\n');
    expect(await fs.readFile(index + '.bak', 'utf8')).toBe(original);
    await fs.writeFile(index, '{');
    expect(await store.listByProject(chatKey.projectId)).toEqual([before]);
    expect(JSON.parse(await fs.readFile(index, 'utf8'))).toEqual(JSON.parse(original));
    const preserved = (await fs.readdir(chatDir)).find((file) => file.startsWith('index.corrupt-'));
    expect(await fs.readFile(path.join(chatDir, preserved!), 'utf8')).toBe('{');
    expect(await fs.readFile(path.join(chatDir, before.historyFile), 'utf8')).toBe('history\n');
  });

  it.each(['missing', 'invalid'])('대화 인덱스의 정상 백업이 없으면 기록을 보존한다 (%s)', async (backup) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = new ChatStore(root);
    const chatDir = path.join(root, 'chat');
    const index = path.join(chatDir, 'index.json');
    const session = await store.upsertSession(chatKey);
    const history = path.join(chatDir, session.historyFile);
    const rotated = history.replace(/\.jsonl$/, '.1.jsonl');
    await fs.writeFile(history, 'current\n');
    await fs.writeFile(rotated, 'rotated\n');
    await fs.writeFile(index, '{');
    if (backup === 'invalid') {
      await fs.writeFile(index + '.bak', JSON.stringify({
        schemaVersion: 1, sessions: [{ ...session, historyFile: 'h-0000000000000000.jsonl' }],
      }));
    }
    expect(await store.listByProject(chatKey.projectId)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('복구 가능한'), 2);
    expect(await fs.readFile(history, 'utf8')).toBe('current\n');
    expect(await fs.readFile(rotated, 'utf8')).toBe('rotated\n');
  });

  it('도구함 백업에 실패하면 손상 원본을 그대로 남기고 오류를 반환한다', async () => {
    const onError = vi.fn();
    const store = createMcpToolboxStore({ userDataDir: root, onError });
    const raw = Buffer.from([0xff, 0xfe, 0x7b]);
    await fs.writeFile(store.filePath, raw);
    vi.mocked(fs.writeFile).mockRejectedValueOnce(Object.assign(new Error('backup denied'), { code: 'EACCES' }));
    await expect(store.readState()).rejects.toThrow('손상된 도구함 설정을 백업하지 못했습니다');
    expect(await fs.readFile(store.filePath)).toEqual(raw);
    expect(store.lastRecovery()).toBeNull();
    expect(onError).toHaveBeenCalledWith('mcp-toolbox.backup', expect.any(Error));
    await store.readState();
    expect(await fs.readFile(store.lastRecovery()!.backupFile!)).toEqual(raw);
  });
});

describe('동결과 종료 상태', () => {
  it.each(['timeout', 'throw'])('개편 실패 뒤 동결을 해제하고 후속 실행을 허용한다 (%s)', async (failure) => {
    const before = project();
    let executionSignal: AbortSignal | undefined;
    const execute = vi.fn<RestructureDeps['execute']>()
      .mockImplementationOnce(async (_job, _before, signal) => {
        executionSignal = signal;
        if (failure === 'throw') throw new Error('execution error');
        return new Promise(() => {});
      })
      .mockResolvedValueOnce({ ok: true, project: before, error: null });
    const onThaw = vi.fn();
    const service = createRestructureService({
      userDataDir: root, execute, executeTimeoutMs: 20, onThaw,
      findProject: async () => before, readProposals: async () => [], hasBusySession: () => false, push: vi.fn(),
    });
    const request = { projectId: before.id, action: 'apply-now', roles: [role], irreversibleAck: true } as const;
    const failed = await service.apply(request);
    expect(failed).toMatchObject({ ok: false, state: { phase: 'failed', frozen: false } });
    if (failure === 'timeout') expect(failed.error).toContain('초과');
    expect(executionSignal?.aborted).toBe(failure === 'timeout');
    expect(service.isAnyFrozen()).toBe(false);
    expect(onThaw).toHaveBeenCalledExactlyOnceWith(before.id);
    expect(await service.apply(request)).toMatchObject({ ok: true, state: { phase: 'completed' } });
  });

  it('트리 종료 실패는 EXITED를 발행하지 않으며 다음 종료 요청으로 재시도한다', async () => {
    vi.useFakeTimers();
    const fake = createFakeSpawn();
    fake.setExitOnKill(false);
    const killTree = vi.fn(async (_pid: number) => {}).mockRejectedValueOnce(new Error('denied'));
    const onWarning = vi.fn();
    const onExit = vi.fn();
    const mgr = new PtySessionManager({
      spawn: fake.spawn, killTree, killGraceMs: 10,
      adapters: createAdapterRegistry(makeDeps()), events: { onWarning, onExit },
    });
    const { id } = mgr.create({ cli: 'claude', role: 'Body', cwd: CWD, selection: null, sessionRef: null });
    const first = mgr.kill(id);
    const concurrent = mgr.kill(id);
    const failures = Promise.allSettled([first, concurrent]);
    await vi.advanceTimersByTimeAsync(10);
    expect(await failures).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
    expect(killTree).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledWith(expect.objectContaining({ code: 'KILL_TREE_FAILED' }));
    expect(onExit).not.toHaveBeenCalled();
    expect(mgr.get(id)?.state).not.toBe('EXITED');
    expect(mgr.getTerminationStatus(id)).toEqual({ attempts: 1, failed: true });
    expect(mgr.input(id, 'input', 'user')).toBe(false);
    const retry = mgr.kill(id);
    await vi.advanceTimersByTimeAsync(10);
    await retry;
    expect(killTree).toHaveBeenCalledTimes(2);
    expect(mgr.getTerminationStatus(id)).toEqual({ attempts: 2, failed: false });
    expect(mgr.get(id)?.state).toBe('EXITED');
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe('공급망 검사', () => {
  it('패키지에서는 명시적으로 허용해야 로컬 빌드 감시를 시작한다', async () => {
    await fs.mkdir(path.join(root, 'app'));
    await fs.writeFile(path.join(root, 'app', 'package.json'), JSON.stringify({ name: 'ai-stro-app' }));
    const options = { workspaceRoot: root, currentVersion: '1.0.0', onBuildReady: vi.fn() };
    const packaged = createLocalBuildWatcher({ ...options, isPackaged: true });
    const dev = createLocalBuildWatcher(options);
    try {
      vi.stubEnv('AI_STRO_ALLOW_LOCAL_BUILD_WATCHER', '');
      expect(await packaged.start()).toEqual({ active: false });
      expect(await dev.start()).toEqual({ active: true });
      vi.stubEnv('AI_STRO_ALLOW_LOCAL_BUILD_WATCHER', '1');
      expect(await packaged.start()).toEqual({ active: true });
    } finally {
      packaged.stop();
      dev.stop();
    }
  });

  it('손상된 관리 바이너리를 버전 탐지에서 실행하지 않는다', async () => {
    const managedBinaryPath = path.join(root, 'cloudflared');
    await fs.writeFile(managedBinaryPath, 'invalid');
    const execFile = vi.fn();
    expect(await probeCloudflaredBinary({ execFile, managedBinaryPath })).toEqual({ installed: false, version: null });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('최대 크기를 넘은 관리 바이너리를 버전 탐지에서 실행하지 않는다', async () => {
    const managedBinaryPath = path.join(root, 'cloudflared');
    await fs.writeFile(managedBinaryPath, '');
    await fs.truncate(managedBinaryPath, MAX_CLOUDFLARED_BINARY_BYTES + 1);
    const execFile = vi.fn();
    expect(await probeCloudflaredBinary({ execFile, managedBinaryPath })).toEqual({ installed: false, version: null });
    expect(execFile).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('다운로드 헤더·크기·SHA-256 검증 뒤에만 실행하고 임시 파일을 정리한다', async () => {
    const binaryPath = managedCloudflaredPath(root);
    const directory = path.dirname(binaryPath);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(binaryPath, 'previous');
    const binary = Buffer.alloc(128);
    binary.write('MZ', 0, 'ascii');
    binary.writeUInt32LE(64, 0x3c);
    binary.writeUInt32LE(0x4550, 64);
    const digest = createHash('sha256').update(binary).digest('hex');
    const verify = vi.fn(async (): Promise<CloudflaredProbeResult> => ({ installed: true, version: 'test' }));
    const install = (body: Uint8Array<ArrayBuffer>, expectedSha256?: string) => installCloudflaredBinary({
      userDataDir: root, fetchImpl: async () => new Response(body), verify,
      ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
    });
    for (const bytes of [new Uint8Array(5), new Uint8Array(128)]) {
      expect(await install(bytes)).toMatchObject({ ok: false, detail: 'cloudflared-integrity-check-failed' });
      expect(await fs.readdir(directory)).toEqual([path.basename(binaryPath)]);
    }
    expect(await install(Uint8Array.from(binary), '0'.repeat(64))).toMatchObject({ ok: false, detail: 'cloudflared-integrity-check-failed' });
    expect(await fs.readdir(directory)).toEqual([path.basename(binaryPath)]);
    expect(await fs.readFile(binaryPath, 'utf8')).toBe('previous');
    expect(verify).not.toHaveBeenCalled();
    verify.mockResolvedValueOnce({ installed: false, version: null });
    expect(await install(Uint8Array.from(binary))).toMatchObject({ ok: false, detail: 'cloudflared-verification-failed' });
    expect(await fs.readFile(binaryPath, 'utf8')).toBe('previous');
    expect(await fs.readdir(directory)).toEqual([path.basename(binaryPath)]);
    expect(await install(Uint8Array.from(binary), digest.toUpperCase())).toMatchObject({ ok: true, binaryPath });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(await fs.readFile(binaryPath)).toEqual(binary);
    expect(await fs.readdir(directory)).toEqual([path.basename(binaryPath)]);
  });

  it('배포 경로에서 비밀 파일명·테스트·소스맵이 섞이면 검사에 실패한다', async () => {
    const script = fileURLToPath(new URL('../scripts/verify-public-hygiene.mjs', import.meta.url));
    const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    await fs.writeFile(path.join(root, 'index.js'), 'void 0;');
    expect(run('--check-release-dir', root).status).toBe(0);
    for (const name of ['.env.production', 'main.test.js', 'main.js.map']) {
      await fs.writeFile(path.join(root, name), '');
    }
    const result = run('--check-release-dir', root);
    expect(result.status).toBe(1);
    for (const code of ['RELEASE-SECRET-FILE', 'RELEASE-TEST', 'RELEASE-SOURCEMAP']) {
      expect(result.stderr).toContain(code);
    }
    expect(run('--check-release-dir').status).toBe(1);
  });
});
