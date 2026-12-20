/**
 * TASK-266 REQ-3: `project:create` mode=open + 빈 roles / ROSTER 없음이면 setupPending.
 * TASK-268 REQ-2: mode=new + 빈 roles 도 폴더만 만들고 setupPending.
 */
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { createProjectService } from '../../../src/main/projects/registry';

const plans: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'pro' };
const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };

let scratch: string;
beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'aistro-setup-pending-')); });
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

describe('setupPending 등록', () => {
  it('기존 폴더를 빈 역할로 열면 setupPending: true 이고, 역할 갱신 후 false가 된다', async () => {
    const dirPath = path.join(scratch, 'opened');
    await mkdir(dirPath);
    const projects = createProjectService({ registryPath: path.join(scratch, 'projects.json'), globalPlans: async () => plans });
    const created = await projects.create({
      mode: 'open', name: '대기', dirPath, kitVersion: '1.0.0', initGit: false,
      topic: '', orgPreset: 'A', plans, roles: [],
    });
    expect(created.ok, created.error ?? '').toBe(true);
    expect(created.project).toMatchObject({ setupPending: true, roles: [] });

    const updated = await projects.updateRoles(created.project!.id, [head]);
    expect(updated.ok, updated.error ?? '').toBe(true);
    expect(updated.project?.setupPending).toBe(false);
    expect(updated.project?.roles).toHaveLength(1);
  });

  it('ROSTER.md가 없는 기존 허브 폴더를 역할과 함께 열어도 setupPending이다', async () => {
    const dirPath = path.join(scratch, 'hub-no-roster');
    await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
    await writeFile(path.join(dirPath, '_ai_hub', '00_plan', 'STATUS.md'), '| 작업 ID |\n');
    const projects = createProjectService({ registryPath: path.join(scratch, 'projects.json'), globalPlans: async () => plans });
    const created = await projects.create({
      mode: 'open', name: '허브', dirPath, kitVersion: '1.0.0', initGit: false,
      topic: '주제', orgPreset: 'A', plans, roles: [head],
    });
    expect(created.ok, created.error ?? '').toBe(true);
    expect(created.project?.setupPending).toBe(true);
  });

  it('new 모드 빈 역할은 폴더만 만들고 ROSTER.md 없이 setupPending: true이다', async () => {
    const dirPath = path.join(scratch, 'wizard-new');
    const initGit = vi.fn(async (cwd: string) => { await mkdir(path.join(cwd, '.git')); });
    const projects = createProjectService({
      registryPath: path.join(scratch, 'projects.json'), globalPlans: async () => plans, initGit,
    });
    const created = await projects.create({
      mode: 'new', name: '대기신규', dirPath, kitVersion: '1.0.0', initGit: false,
      topic: '', orgPreset: 'A', plans, roles: [],
    });
    expect(created.ok, created.error ?? '').toBe(true);
    expect(created.project).toMatchObject({ setupPending: true, roles: [] });
    expect((await stat(dirPath)).isDirectory()).toBe(true);
    await expect(stat(path.join(dirPath, '_ai_hub'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(dirPath, '_ai_hub', '00_plan', 'ROSTER.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(initGit).not.toHaveBeenCalled();

    const updated = await projects.updateRoles(created.project!.id, [head]);
    expect(updated.ok, updated.error ?? '').toBe(true);
    expect(updated.project?.setupPending).toBe(false);
    expect(updated.project?.roles).toHaveLength(1);
  });

  it('new 모드 빈 역할 + initGit 은 Git만 초기화하고 허브 문서는 쓰지 않는다', async () => {
    const dirPath = path.join(scratch, 'wizard-git');
    const initGit = vi.fn(async (cwd: string) => { await mkdir(path.join(cwd, '.git')); });
    const projects = createProjectService({
      registryPath: path.join(scratch, 'projects.json'), globalPlans: async () => plans, initGit,
    });
    const created = await projects.create({
      mode: 'new', name: '대기깃', dirPath, kitVersion: '1.0.0', initGit: true,
      topic: '', orgPreset: 'A', plans, roles: [],
    });
    expect(created.ok, created.error ?? '').toBe(true);
    expect(created.project).toMatchObject({ setupPending: true, hasGit: true, hasHub: false });
    expect(initGit).toHaveBeenCalledTimes(1);
    await expect(stat(path.join(dirPath, '_ai_hub', '00_plan', 'ROSTER.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('new 모드 5단계 생성은 setupPending 없이 하위 호환된다', async () => {
    const dirPath = path.join(scratch, 'fresh');
    const projects = createProjectService({ registryPath: path.join(scratch, 'projects.json'), globalPlans: async () => plans });
    const created = await projects.create({
      mode: 'new', name: '새프로젝트', dirPath, kitVersion: '1.0.0', initGit: false,
      topic: '주제', orgPreset: 'A', plans, roles: [head],
    });
    expect(created.ok, created.error ?? '').toBe(true);
    expect(created.project?.setupPending).toBeUndefined();
    expect(created.project?.roles).toEqual([head]);
  });
});
