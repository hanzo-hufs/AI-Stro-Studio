import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAssetRegistry } from '../../../src/main/preview/asset-registry';
import { createAssetProtocolHandler, createIsolatedViewManager, type ViewLike } from '../../../src/main/preview/isolated-view';
import { decideExternalOpen } from '../../../src/main/preview/open-external';
import { createProjectService } from '../../../src/main/projects/registry';
import { JsonlTailReader, type TailFs } from '../../../src/main/transcript/tail-reader';
import { createUpdaterService } from '../../../src/main/updater/service';
import type { FetchLike } from '../../../src/main/updater/types';

// 모킹 대상 모듈용 호이스팅 상태
const mockState = vi.hoisted(() => ({
  renameError: null as NodeJS.ErrnoException | null,
  renameCalls: 0,
  unlinkCalls: [] as string[],
  readError: null as NodeJS.ErrnoException | null,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      mockState.renameCalls += 1;
      if (mockState.renameError) throw mockState.renameError;
      return actual.renameSync(from, to);
    },
    unlinkSync: (target: string) => {
      mockState.unlinkCalls.push(target);
      return actual.unlinkSync(target);
    },
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (target: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) => {
      if (mockState.readError && typeof target === 'string' && target.endsWith('mcp-toolbox.json')) {
        return Promise.reject(mockState.readError);
      }
      return actual.readFile(target, options as never);
    },
  };
});

import { roleMcpConfigHash, writeMergedClaudeMcpConfig, MCP_CONFIGS_DIR_NAME } from '../../../src/main/mcp-toolbox/claude-config';
import { createMcpToolboxStore } from '../../../src/main/mcp-toolbox/store';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  mockState.renameError = null;
  mockState.renameCalls = 0;
  mockState.unlinkCalls = [];
  mockState.readError = null;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('TASK-388 — 영역 C 안정화 배치 회귀 테스트', () => {
  describe('CRASH-C04 / C12 — isolated-view 파괴 방어 및 프로토콜 500 응답', () => {
    it('파괴된 WebContentsView의 setBounds는 예외 없이 false를 반환하고 close는 removeChildView 예외에도 자산 해제를 보장한다', async () => {
      let destroyed = false;
      const closeFn = vi.fn();
      const setBoundsFn = vi.fn(() => {
        throw new Error('view already destroyed');
      });
      const fakeView: ViewLike = {
        webContents: {
          setWindowOpenHandler: () => undefined,
          on: () => undefined,
          loadURL: async () => undefined,
          close: closeFn,
          isDestroyed: () => destroyed,
        },
        setBounds: setBoundsFn,
      };
      const assets = createAssetRegistry();
      const removeChildView = vi.fn(() => {
        throw new Error('host already destroyed');
      });
      const manager = createIsolatedViewManager({
        createView: () => ({ ...fakeView, setBounds: vi.fn() }),
        host: {
          addChildView: () => undefined,
          removeChildView,
        },
        assets,
        resolveFile: async (filePath) => ({ ok: true, resolved: filePath, kind: 'image' }),
      });

      const shown = await manager.show(
        { type: 'file', path: 'shot.png' },
        { x: 0, y: 0, width: 100, height: 100 },
      );
      expect(shown).toEqual({ ok: true });

      // webContents가 파괴된 상태에서는 setBounds를 호출하지 않고 false를 돌려준다.
      destroyed = true;
      expect(manager.setBounds({ x: 1, y: 1, width: 50, height: 50 })).toBe(false);

      // removeChildView가 던져도 close가 예외 없이 끝나야 한다.
      expect(() => manager.close()).not.toThrow();
      expect(removeChildView).toHaveBeenCalledTimes(1);
    });

    it('프로토콜 핸들러 내부 readAsset 예외 시 unhandled rejection 대신 500 Response를 반환한다', async () => {
      const assets = createAssetRegistry();
      const { url } = assets.register('boom.png', 'image');
      const handler = createAssetProtocolHandler({
        assets,
        readAsset: async () => {
          throw new Error('disk exploded');
        },
      });
      const response = await handler(new Request(url));
      expect(response.status).toBe(500);
    });

    it('decideExternalOpen은 .ps1(kind: code) 외부 열기를 거부한다', async () => {
      const root = await makeTempDir('aistro-c04-ext-');
      const scriptPath = path.join(root, 'run.ps1');
      await writeFile(scriptPath, 'Write-Host hi');
      const decision = await decideExternalOpen([root], 'run.ps1');
      expect(decision).toEqual({ type: 'deny', reason: 'unsupported' });
    });
  });

  describe('CRASH-C05 / C09 — Windows 잠금 시 기존 파일 보존', () => {
    it('claude-config.ts writeFileAtomicSync는 EPERM 재시도 실패 시 기존 목적지 파일을 삭제하지 않는다', async () => {
      const userDataDir = await makeTempDir('aistro-c05-');
      const configDir = path.join(userDataDir, MCP_CONFIGS_DIR_NAME);
      await mkdir(configDir, { recursive: true });
      const dest = path.join(configDir, `role-${roleMcpConfigHash('proj-1', 'role-1')}.json`);
      const original = '{"mcpServers":{"existing":true}}\n';
      await writeFile(dest, original, 'utf8');

      mockState.renameError = Object.assign(new Error('EPERM locked'), { code: 'EPERM' });

      expect(() =>
        writeMergedClaudeMcpConfig({
          userDataDir,
          estop: false,
          projectId: 'proj-1',
          roleKey: 'role-1',
          computerUse: true,
          desktopMcpEntry: {
            execPath: process.execPath,
            entryScriptPath: dest,
            estopFilePath: dest,
          },
          state: { version: 1, enabled: {}, customServers: [], roleBindings: {} },
          env: {},
        }),
      ).toThrow(/EPERM/);

      // 기존 목적지 파일은 절대 unlink되지 않아야 하며 내용이 유지되어야 한다.
      expect(mockState.unlinkCalls).not.toContain(dest);
      expect(mockState.renameCalls).toBe(4); // 최초 1회 + 백오프 재시도 3회
      expect(await readFile(dest, 'utf8')).toBe(original);
    });

    it('mcp-toolbox/store.ts는 EBUSY 일시 잠금 시 빈 기본값으로 폴백/덮어쓰기하지 않고 예외를 전파한다', async () => {
      const userDataDir = await makeTempDir('aistro-c09-');
      const filePath = path.join(userDataDir, 'mcp-toolbox.json');
      const original = JSON.stringify({
        version: 1,
        enabled: { filesystem: true },
        customServers: [],
        roleBindings: {},
      });
      await writeFile(filePath, original, 'utf8');

      const onError = vi.fn();
      const store = createMcpToolboxStore({ userDataDir, onError });
      mockState.readError = Object.assign(new Error('EBUSY locked'), { code: 'EBUSY' });

      await expect(store.readState()).rejects.toThrow(/EBUSY/);
      expect(onError).toHaveBeenCalledWith('mcp-toolbox.read', expect.any(Error));
      mockState.readError = null;
      expect(await readFile(filePath, 'utf8')).toBe(original);
    });
  });

  describe('CRASH-C08 — registry.ts gemini-4-helium 정규화', () => {
    it('프로젝트 로드 시 역할 model === gemini-4-helium을 gemini-helium으로 정규화한다', async () => {
      const dir = await makeTempDir('aistro-c08-');
      const registryPath = path.join(dir, 'projects.json');
      const legacy = [
        {
          id: 'p1',
          name: '테스트',
          initials: '테',
          dirPath: dir,
          kitVersion: '2.1',
          plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' },
          orgPreset: 'A',
          roles: [
            { rank: 'Head', dept: '기획', cli: 'agy', model: 'gemini-4-helium', effort: 'medium' },
          ],
          hasHub: true,
          hasGit: true,
          lastOpenedAt: '2026-12-20T00:00:00.000Z',
        },
      ];
      await writeFile(registryPath, JSON.stringify(legacy, null, 2), 'utf8');

      const service = createProjectService({ registryPath });
      const listed = await service.listRegistered();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.roles[0]?.model).toBe('gemini-helium');

      const found = await service.find('p1');
      expect(found?.roles[0]?.model).toBe('gemini-helium');
    });
  });

  describe('CRASH-C11 — tail-reader.ts 중복 poll 단일 실행 직렬화', () => {
    it('동시 poll() 호출은 하나의 in-flight Promise를 공유하고 파일을 한 번만 읽는다', async () => {
      let readCount = 0;
      let releaseRead!: () => void;
      const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });

      const fakeFs: TailFs = {
        async size() { return 6; },
        async read() {
          readCount += 1;
          await readGate;
          return new TextEncoder().encode('hello\n');
        },
      };

      const reader = new JsonlTailReader('session.jsonl', fakeFs);
      const first = reader.poll();
      const second = reader.poll();
      expect(first).toBe(second);

      releaseRead();
      const [r1, r2] = await Promise.all([first, second]);
      expect(readCount).toBe(1);
      expect(r1.lines).toEqual(['hello']);
      expect(r2.lines).toEqual(['hello']);
    });
  });

  describe('CRASH-C13 — updater error 상태 재다운로드 허용', () => {
    it('첫 다운로드가 실패(error)해도 release가 유지되면 check 재호출 없이 downloadUpdate 재시도를 허용한다', async () => {
      const userDataDir = await makeTempDir('aistro-c13-');
      let assetAttempt = 0;
      const payload = new Uint8Array([1, 2, 3, 4, 5]);
      const fakeFetch: FetchLike = async (url) => {
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              tag_name: 'v9.9.9',
              html_url: 'https://github.com/example/ai-stro/releases/tag/v9.9.9',
              body: 'release notes',
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: 'AI-Stro-Setup-9.9.9.exe',
                  size: payload.byteLength,
                  browser_download_url: 'https://github.com/example/ai-stro/releases/download/v9.9.9/AI-Stro-Setup-9.9.9.exe',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        assetAttempt += 1;
        if (assetAttempt === 1) {
          return new Response('temporary outage', { status: 503 });
        }
        return new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) },
        });
      };

      const updater = createUpdaterService({
        currentVersion: '1.0.0',
        userDataDir,
        platform: 'win32',
        repo: 'example/ai-stro',
        token: null,
        fetch: fakeFetch,
        runSafeShutdown: async () => true,
      });

      const checked = await updater.checkForUpdates();
      expect(checked.status).toBe('available');

      const failed = await updater.downloadUpdate();
      expect(failed.status).toBe('error');

      const retried = await updater.downloadUpdate();
      expect(retried.status).toBe('downloaded');
      expect(assetAttempt).toBe(2);
      updater.dispose();
    });
  });
});
