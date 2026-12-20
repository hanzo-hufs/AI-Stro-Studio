import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import { createAppServices } from '../../../src/main/ipc/app-services';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));

it('실제 메인 핸들러는 등록 해제 이후 승인된 휴지통 호출을 한 번만 위임한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-services-v2-')));
  const fakeHome = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  try {
    const userDataDir = path.join(root, 'profile');
    const dirPath = path.join(root, 'project');
    const registry = path.join(userDataDir, 'projects.json');
    await mkdir(userDataDir);
    await mkdir(dirPath);
    const project: ProjectSummary = {
      id: 'project-id', name: '정확한 이름', initials: 'P', dirPath, kitVersion: 'v1', orgPreset: 'A',
      plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
      roles: [{ rank: 'Head', cli: 'codex', dept: '기획', model: 'GPT-6.2 Sol', effort: 'high' }],
      hasHub: false, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
    };
    await writeFile(registry, JSON.stringify([project]));
    const trashItem = vi.fn(async (directory: string) => {
      expect(directory).toBe(dirPath);
      expect(JSON.parse(await readFile(registry, 'utf8'))).toEqual([]);
    });
    const services = await createAppServices({
      userDataDir, resourcesPath: root, trashItem, push: vi.fn(),
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '',
    });
    try {
      const invoke = services.handlers.invoke;
      const request = { projectId: project.id, mode: 'trash' } as const;
      expect(await invoke['project:delete']({ ...request, confirmName: '다른 이름' })).toMatchObject({ ok: false });
      expect(trashItem).not.toHaveBeenCalled();
      expect(await invoke['chat:open']({ projectId: project.id, roleKey: 'role-0', cli: 'codex', role: 'Head',
        selection: null, resumeMode: 'auto', start: false })).toMatchObject({ items: [], state: null, sessionId: null, error: null });
      expect(await invoke['project:delete']({ ...request, confirmName: project.name })).toEqual({ ok: true, error: null });
      expect(trashItem).toHaveBeenCalledExactlyOnceWith(dirPath);
    } finally {
      await services.dispose();
    }
  } finally {
    fakeHome.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
