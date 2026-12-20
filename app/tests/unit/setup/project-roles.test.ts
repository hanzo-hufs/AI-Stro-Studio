import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { createProjectService } from '../../../src/main/projects/registry';
import { createRoleProposalService, readRoleProposals } from '../../../src/main/projects/role-proposals';

const plans: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'pro' };
const head: ProjectRoleSpec = { rank: 'Head', dept: 'Management', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const engineering: ProjectRoleSpec = { rank: 'Body', dept: 'Engineering', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const design: ProjectRoleSpec = { rank: 'Body', dept: 'Design', cli: 'claude', model: 'claude-sonnet', effort: 'high' };
const research: ProjectRoleSpec = { rank: 'Body', dept: 'Research', cli: 'agy', model: 'gemini-pro', effort: 'medium' };

let scratch: string;
beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-roles-')); });
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

async function fixture(globalPlans = plans, newProject = true) {
  const dirPath = path.join(scratch, 'project');
  const options = { registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => globalPlans };
  const projects = createProjectService(options);
  if (!newProject) await mkdir(dirPath);
  const created = await projects.create({
    mode: newProject ? 'new' : 'open', name: 'Example', dirPath, kitVersion: '1.0.0', initGit: false,
    topic: 'Department changes', orgPreset: 'A', plans: globalPlans, roles: [head, engineering, design],
  });
  if (created.project === null) throw new Error(created.error ?? 'Project registration failed');
  const { id: projectId } = created.project;
  const planDir = path.join(dirPath, '_ai_hub', '00_plan');
  return {
    projects, projectId, dirPath, planDir, options,
    rosterPath: path.join(planDir, 'ROSTER.md'), proposalPath: path.join(planDir, 'ROLE_PROPOSALS.json'),
  };
}

function proposal(proposalId: string, role: ProjectRoleSpec = research): RoleProposalPayload {
  return { proposalId, role, proposedBy: 'head', reason: 'New workstream', status: 'pending', createdAt: '2026-12-14T00:00:00Z' };
}

describe('project role updates', () => {
  it('persists changes after a restart and updates only the roster role table', async () => {
    const { projects, projectId, rosterPath, options } = await fixture();
    const original = await readFile(rosterPath, 'utf8');
    const appendix = original.slice(original.indexOf('## 개인 요금제'));
    const roles = [head, { ...design, model: 'claude-opus' }, research];

    const result = await projects.updateRoles(projectId, roles);
    expect(result).toMatchObject({ ok: true, project: { roles } });
    expect(result.project).not.toHaveProperty('roleKeys');
    const reopened = createProjectService(options);
    const registered = await reopened.find(projectId);
    expect(registered).toMatchObject({ roles, roleKeys: ['role-0', 'role-2', expect.stringMatching(/^role-[\da-f-]{36}$/)] });
    expect((await reopened.list()).projects[0]).not.toHaveProperty('roleKeys');
    const updated = await readFile(rosterPath, 'utf8');
    expect(updated).toContain('| Research | gemini-pro + medium |');
    expect(updated).toContain('| Design | claude-opus + high |');
    expect(updated).not.toContain('Engineering');
    expect(updated.endsWith(appendix)).toBe(true);

    await reopened.updateRoles(projectId, [head, design, engineering]);
    const restored = await reopened.find(projectId);
    expect(restored?.roleKeys?.[2]).not.toBe('role-1');
    expect(restored?.roleKeys?.[2]).not.toBe(registered?.roleKeys?.[2]);
  });

  it('rejects missing or duplicate Heads, duplicate department names, and disabled effective CLIs', async () => {
    const { projects, projectId, rosterPath } = await fixture({ ...plans, gemini: 'disabled' });
    const original = await readFile(rosterPath, 'utf8');
    for (const roles of [[engineering], [head, { ...head, dept: 'Second Head' }], [head, research], [head, design, { ...research, dept: ' dESIGN ' }]]) {
      await expect(projects.updateRoles(projectId, roles)).resolves.toMatchObject({ ok: false, project: null });
    }
    expect((await projects.find(projectId))?.roles).toEqual([head, engineering, design]);
    expect(await readFile(rosterPath, 'utf8')).toBe(original);
  });

  it('uses existing ORG.md first and preserves the document outside the organization table', async () => {
    const { projects, projectId, planDir, rosterPath } = await fixture();
    const originalRoster = await readFile(rosterPath, 'utf8');
    const orgPath = path.join(planDir, 'ORG.md');
    await writeFile(orgPath, '# Custom organization\r\n\r\nOwner notes\r\n');

    await expect(projects.updateRoles(projectId, [head, research])).resolves.toMatchObject({ ok: true });
    await expect(projects.updateRoles(projectId, [head, design])).resolves.toMatchObject({ ok: true });
    const organization = await readFile(orgPath, 'utf8');
    expect(organization.startsWith('# Custom organization\r\n\r\nOwner notes\r\n')).toBe(true);
    expect(organization.match(/## 직책 × 부서 배정/g)).toHaveLength(1);
    expect(organization).toContain('| Design |');
    expect(organization).not.toContain('| Research |');
    expect(await readFile(rosterPath, 'utf8')).toBe(originalRoster);
  });

  it('can update a project without a hub and rolls back if session cleanup fails', async () => {
    const noHub = await fixture(plans, false);
    await expect(noHub.projects.updateRoles(noHub.projectId, [head, design])).resolves.toMatchObject({ ok: true });
    await expect(readFile(noHub.rosterPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await rm(noHub.dirPath, { recursive: true });
    await rm(noHub.options.registryPath);

    const { projects, projectId, rosterPath } = await fixture();
    const original = await readFile(rosterPath, 'utf8');
    const before = await projects.find(projectId);
    const cleanup = vi.fn(async () => { throw new Error('terminal busy'); });
    await expect(projects.updateRoles(projectId, [head, design], cleanup)).resolves.toMatchObject({ ok: false });
    expect(cleanup).toHaveBeenCalledWith(before, expect.objectContaining({ roleKeys: ['role-0', 'role-2'] }));
    expect(await projects.find(projectId)).toEqual(before);
    expect(await readFile(rosterPath, 'utf8')).toBe(original);
  });
});

describe('role proposals', () => {
  it('reads wrapped and array proposals and quietly handles missing, malformed, or invalid documents', async () => {
    const { dirPath, proposalPath } = await fixture();
    const valid = proposal('research');
    expect(await readRoleProposals(dirPath)).toEqual([]);
    for (const input of [{ proposals: [valid] }, [valid]]) {
      await writeFile(proposalPath, JSON.stringify(input));
      expect(await readRoleProposals(dirPath)).toEqual([valid]);
    }
    for (const input of ['{', JSON.stringify([valid, { ...valid, extra: true }]), JSON.stringify([valid, valid])]) {
      await writeFile(proposalPath, input);
      expect(await readRoleProposals(dirPath)).toEqual([]);
    }
  });

  it('watches creation and changes, only publishes pending proposals, and never accepts them', async () => {
    const { projects, projectId, dirPath, proposalPath } = await fixture();
    const service = createRoleProposalService({ projects });
    const notify = vi.fn();
    const release = service.watch(projectId, dirPath, notify);
    try {
      await vi.waitFor(() => expect(notify).toHaveBeenLastCalledWith([]));
      const proposed = proposal('research');
      const rejected = { ...proposal('other'), status: 'rejected' };
      await writeFile(proposalPath, JSON.stringify([proposed, rejected]));
      await vi.waitFor(() => expect(notify).toHaveBeenLastCalledWith([proposed]));
      await writeFile(proposalPath, '{');
      await vi.waitFor(() => expect(notify).toHaveBeenLastCalledWith([]));
      expect((await projects.find(projectId))?.roles).toEqual([head, engineering, design]);
    } finally {
      release();
    }
  });

  it('accepts with a Body override and rejects without changing roles', async () => {
    const { projects, projectId, dirPath, proposalPath } = await fixture();
    const service = createRoleProposalService({ projects });
    const proposed = proposal('research');
    const rejected = proposal('other');
    await writeFile(proposalPath, JSON.stringify({ proposals: [proposed, rejected] }));
    const overrideRole = { ...research, dept: 'Applied Research', effort: 'high' } as const;
    const roles = [head, engineering, design, overrideRole];

    await expect(service.decide({ projectId, proposalId: proposed.proposalId, decision: 'accept', overrideRole })).resolves.toMatchObject({
      ok: true, project: { roles }, proposals: [rejected],
    });
    await expect(service.decide({ projectId, proposalId: rejected.proposalId, decision: 'reject' })).resolves.toMatchObject({
      ok: true, project: { roles }, proposals: [],
    });
    expect(await readRoleProposals(dirPath)).toEqual([{ ...proposed, status: 'accepted' }, { ...rejected, status: 'rejected' }]);
    expect((await projects.find(projectId))?.roles).toEqual(roles);
  });

  it('blocks Head roles, persists only one concurrent decision, and rolls back a failed acceptance', async () => {
    const { projects, projectId, dirPath, proposalPath } = await fixture();
    const service = createRoleProposalService({ projects });
    const disallowed = proposal('head', head);
    const proposed = proposal('research');
    await writeFile(proposalPath, JSON.stringify([disallowed, proposed]));
    await expect(service.decide({ projectId, proposalId: disallowed.proposalId, decision: 'accept' })).resolves.toMatchObject({ ok: false });
    const accept = { projectId, proposalId: proposed.proposalId, decision: 'accept' } as const;
    await expect(service.decide({ ...accept, overrideRole: head })).resolves.toMatchObject({ ok: false });
    await expect(service.decide(accept, async () => { throw new Error('cleanup failed'); })).resolves.toMatchObject({ ok: false });
    expect(await readRoleProposals(dirPath)).toEqual([disallowed, proposed]);
    expect((await projects.find(projectId))?.roles).toEqual([head, engineering, design]);

    const results = await Promise.all([service.decide(accept), service.decide(accept)]);
    expect(results.map((result) => result.ok)).toEqual([true, false]);
    expect((await projects.find(projectId))?.roles).toEqual([head, engineering, design, research]);
  });

  it('does not read or modify planning files through project junctions or symlinks', async () => {
    const { projects, projectId, dirPath } = await fixture(plans, false);
    const outside = path.join(scratch, 'outside');
    const outsidePlan = path.join(outside, '00_plan');
    await mkdir(outsidePlan, { recursive: true });
    const outsideRoster = path.join(outsidePlan, 'ROSTER.md');
    const outsideProposals = path.join(outsidePlan, 'ROLE_PROPOSALS.json');
    await writeFile(outsideRoster, '# Outside roster');
    await writeFile(outsideProposals, JSON.stringify([proposal('external')]));
    await symlink(outside, path.join(dirPath, '_ai_hub'), process.platform === 'win32' ? 'junction' : 'dir');

    await expect(projects.updateRoles(projectId, [head, research])).resolves.toMatchObject({ ok: false });
    expect(await readRoleProposals(dirPath)).toEqual([]);
    expect(await readFile(outsideRoster, 'utf8')).toBe('# Outside roster');
    expect(JSON.parse(await readFile(outsideProposals, 'utf8'))).toEqual([proposal('external')]);
  });
});
