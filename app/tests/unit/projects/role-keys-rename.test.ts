/**
 * TASK-104 REQ-1·REQ-2 + TASK-308 REQ-1: Body 이름 변경·다중 변경·부서 추가 시 저장 키(`roleKeys`)를 이어받는다.
 * 대상: app/src/main/projects/registry.ts `updateRoles` → `assignRoleKeys`(공개하지 않고 `updateRoles`/`find`로 검증).
 * 기존 시험(tests/unit/setup/project-roles.test.ts)은 수정하지 않는다.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { createProjectService } from '../../../src/main/projects/registry';

const plans: PersonalPlansConfig = {
  claude: 'pro', codex: 'plus', gemini: 'pro', copilot: 'pro', deepseek: 'pay-as-you-go', grok: 'pro',
};
const head: ProjectRoleSpec = { rank: 'Head', dept: 'Management', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const engineering: ProjectRoleSpec = { rank: 'Body', dept: 'Engineering', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const design: ProjectRoleSpec = { rank: 'Body', dept: 'Design', cli: 'claude', model: 'claude-sonnet', effort: 'high' };
const research: ProjectRoleSpec = { rank: 'Body', dept: 'Research', cli: 'agy', model: 'gemini-pro', effort: 'medium' };
const copilotBody: ProjectRoleSpec = { rank: 'Body', dept: 'Support', cli: 'copilot', model: 'gpt-5.4', effort: 'medium' };
const deepseekBody: ProjectRoleSpec = { rank: 'Body', dept: 'Audit', cli: 'deepseek', model: 'deepseek-chat', effort: 'medium' };
const grokBody: ProjectRoleSpec = { rank: 'Body', dept: 'Security', cli: 'grok', model: 'grok-4.6', effort: 'medium' };
const UUID_KEY = /^role-[\da-f-]{36}$/;

let scratch: string;
beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-role-keys-')); });
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

async function fixture(initial: readonly ProjectRoleSpec[] = [head, engineering, design]) {
  const dirPath = path.join(scratch, 'project');
  const options = { registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => plans };
  const projects = createProjectService(options);
  const created = await projects.create({
    mode: 'new', name: 'Example', dirPath, kitVersion: '1.0.0', initGit: false,
    topic: 'Department rename', orgPreset: 'A', plans, roles: [...initial],
  });
  if (created.project === null) throw new Error(created.error ?? 'Project registration failed');
  const projectId = created.project.id;
  return {
    projects, projectId, options,
    keys: async (service = projects) => (await service.find(projectId))?.roleKeys,
    update: async (roles: readonly ProjectRoleSpec[]) => {
      const result = await projects.updateRoles(projectId, roles);
      expect(result.ok, result.error ?? '').toBe(true);
      return (await projects.find(projectId))?.roleKeys;
    },
  };
}

const rename = (role: ProjectRoleSpec, dept: string): ProjectRoleSpec => ({ ...role, dept });

describe('REQ-2 이름만 바뀐 Body는 저장 키를 이어받는다', () => {
  it('첫 저장에서의 이름 변경: 순번 키(`role-N`)를 유지한다', async () => {
    const t = await fixture();
    expect(await t.update([head, rename(engineering, 'Platform'), design])).toEqual(['role-0', 'role-1', 'role-2']);
  });

  it('무작위 키를 가진 Body의 이름 변경도 같은 키를 유지하고 다시 열어도 같다', async () => {
    const t = await fixture();
    const added = await t.update([head, engineering, design, research]);
    const randomKey = added?.[3];
    expect(randomKey).toMatch(UUID_KEY);
    const renamed = await t.update([head, engineering, design, rename(research, 'Labs')]);
    expect(renamed).toEqual([added![0], added![1], added![2], randomKey]);
    expect(await t.keys(createProjectService(t.options))).toEqual(renamed);
    expect((await t.update([head, engineering, design, rename(research, 'Labs II')]))?.[3]).toBe(randomKey);
  });

  it('model·effort가 함께 바뀌어도 이름만 바뀐 한 자리면 키를 유지한다', async () => {
    const t = await fixture();
    expect(await t.update([head, engineering, { ...rename(design, 'Visual'), model: 'claude-opus', effort: 'low' }])).toEqual(['role-0', 'role-1', 'role-2']);
  });

  it('afterSave에는 이어받은 키가 전달된다', async () => {
    const t = await fixture();
    const after = vi.fn(async () => undefined);
    await t.projects.updateRoles(t.projectId, [head, rename(engineering, 'Platform'), design], after);
    expect(after).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ roleKeys: ['role-0', 'role-1', 'role-2'] }));
  });

  it('Head 이름 변경은 원래도 키가 유지된다(대상 아님)', async () => {
    const t = await fixture();
    expect(await t.update([rename(head, 'Command'), engineering, design])).toEqual(['role-0', 'role-1', 'role-2']);
  });

  it('공백·대소문자만 달라진 이름은 원래 같은 정체성이라 키를 유지한다(기존 규칙)', async () => {
    const t = await fixture();
    expect(await t.update([head, rename(engineering, '  engineering '), design])).toEqual(['role-0', 'role-1', 'role-2']);
  });
});

describe('REQ-2 그 밖의 모양', () => {
  it('추가: 기존 키 유지 + 새 무작위 키', async () => {
    const t = await fixture();
    const keys = await t.update([head, engineering, design, research]);
    expect(keys?.slice(0, 3)).toEqual(['role-0', 'role-1', 'role-2']);
    expect(keys?.[3]).toMatch(UUID_KEY);
  });

  it('삭제: 남은 역할의 키는 그대로', async () => {
    const t = await fixture();
    expect(await t.update([head, design])).toEqual(['role-0', 'role-2']);
  });

  it('길이가 같아도 두 자리가 동시에 이름만 바뀌면 둘 다 키를 유지한다', async () => {
    const t = await fixture();
    expect(await t.update([head, rename(engineering, 'Platform'), rename(design, 'Visual')])).toEqual(['role-0', 'role-1', 'role-2']);
  });

  it('이름 변경 + 다른 자리의 부서 교체: 이름 변경은 유지하고 새 부서만 새 키', async () => {
    const t = await fixture();
    const keys = await t.update([head, rename(engineering, 'Platform'), research]);
    expect(keys?.[0]).toBe('role-0');
    expect(keys?.[1]).toBe('role-1');
    expect(keys?.[2]).toMatch(UUID_KEY);
  });

  it('순서 변경: 키가 이름을 따라 이동한다', async () => {
    const t = await fixture();
    expect(await t.update([head, design, engineering])).toEqual(['role-0', 'role-2', 'role-1']);
  });

  it('이름 교환(서로의 이름을 맞바꿈)은 정체성 규칙이 처리한다', async () => {
    const t = await fixture([head, engineering, { ...design, cli: 'codex' }]);
    const keys = await t.update([head, { ...engineering, dept: 'Design' }, { ...design, cli: 'codex', dept: 'Engineering' }]);
    expect(keys).toEqual(['role-0', 'role-2', 'role-1']);
  });

  it('CLI가 바뀐 채 이름도 바뀌면 이름 변경이 아니다 → 새 키', async () => {
    const t = await fixture();
    const keys = await t.update([head, { ...engineering, dept: 'Platform', cli: 'claude' }, design]);
    expect(keys?.[0]).toBe('role-0');
    expect(keys?.[1]).toMatch(UUID_KEY);
    expect(keys?.[2]).toBe('role-2');
  });

  it('같은 이름으로 CLI만 바뀌면 AI 교체이므로 새 키', async () => {
    const t = await fixture();
    const keys = await t.update([head, { ...engineering, cli: 'claude' }, design]);
    expect(keys?.[0]).toBe('role-0');
    expect(keys?.[1]).toMatch(UUID_KEY);
    expect(keys?.[2]).toBe('role-2');
  });

  it('두 자리가 달라진 경우: 이전 목록에 있던 부서는 그 키를 이어받고 새 부서만 새 키(기존 규칙)', async () => {
    const t = await fixture();
    const keys = await t.update([head, design, research]);
    expect(keys?.[1]).toBe('role-2');
    expect(keys?.[2]).toMatch(UUID_KEY);
  });

  it('모든 경우에 저장 키는 유일하다', async () => {
    const t = await fixture();
    for (const roles of [
      [head, rename(engineering, 'A'), design], [head, rename(engineering, 'A'), rename(design, 'B')], [head, design, engineering, research],
      [head, rename(design, 'C'), engineering],
    ]) {
      const keys = await t.update(roles);
      expect(new Set(keys).size).toBe(roles.length);
    }
  });
});

describe('TASK-308 다중 이름 변경 + 부서 추가 + AI 교체', () => {
  it('6→7 추가와 다중 이름 변경을 동시에 해도 기존 키는 무손실이다', async () => {
    const t = await fixture([head, engineering, design, research, copilotBody, deepseekBody]);
    const keys = await t.update([
      head, rename(engineering, 'Platform'), rename(design, 'Visual'), research, copilotBody, deepseekBody, grokBody,
    ]);
    expect(keys?.slice(0, 6)).toEqual(['role-0', 'role-1', 'role-2', 'role-3', 'role-4', 'role-5']);
    expect(keys?.[6]).toMatch(UUID_KEY);
    expect(new Set(keys).size).toBe(7);
  });

  it('AI 교체 자리는 이전 키를 승계하지 않고 나머지 자리는 유지한다', async () => {
    const t = await fixture();
    const keys = await t.update([head, { ...engineering, cli: 'agy' }, design]);
    expect(keys?.[0]).toBe('role-0');
    expect(keys?.[1]).toMatch(UUID_KEY);
    expect(keys?.[2]).toBe('role-2');
  });
});
