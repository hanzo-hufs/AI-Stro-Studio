/**
 * TASK-178 REQ-1(DEC-107 · A1): 역할 `scope`/`group` 보존, 개편 제안 확장 필드(strict 검증·하위 호환), 개편 제안 수락의 불가역 확인, 피드백 기록.
 * 대상: app/src/main/projects/{registry,role-proposals}.ts. 실제 파일(임시 폴더)과 실제 프로젝트 서비스를 쓴다.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { cleanFeedback, createRoleProposalService, isRestructureProposal, readRoleProposals } from '../../../src/main/projects/role-proposals';
import { createProjectService } from '../../../src/main/projects/registry';

const plans: PersonalPlansConfig = { claude: 'pro', codex: 'plus', gemini: 'pro' };
const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const engineering: ProjectRoleSpec = { rank: 'Body', dept: '코어 개발팀', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium', scope: '메인 프로세스', group: '개발' };
const design: ProjectRoleSpec = { rank: 'Body', dept: '디자인팀', cli: 'claude', model: 'claude-sonnet', effort: 'high' };
const ui: ProjectRoleSpec = { rank: 'Body', dept: 'UI 개발팀', cli: 'claude', model: 'claude-sonnet', effort: 'high', scope: '렌더러', group: '개발' };
const backend: ProjectRoleSpec = { rank: 'Body', dept: '백엔드 개발팀', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium', scope: '메인 프로세스', group: '개발' };

let scratch: string;
beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-restructure-')); });
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

const NOW = '2026-12-18T09:00:00+09:00';
const create = (over: Partial<RoleProposalPayload> = {}): RoleProposalPayload => ({
  proposalId: 'p-create', proposedBy: 'head', reason: '디자인 전담이 필요', role: design, status: 'pending', createdAt: NOW, ...over,
});
const split = (over: Partial<RoleProposalPayload> = {}): RoleProposalPayload => ({
  proposalId: 'p-split', proposedBy: 'head', reason: '개발팀이 너무 커서 분리', role: ui, status: 'pending', createdAt: NOW,
  kind: 'split', title: '개발팀을 UI·백엔드로 분리',
  beforeRoles: [head, { ...engineering }], afterRoles: [head, ui, backend],
  metrics: [{ label: '토큰 점유', value: '91%', tone: 'warn' }, { label: '동시 작업', value: '4건' }],
  effects: ['UI와 백엔드 작업이 서로 기다리지 않습니다.'], tradeoffs: ['세션이 하나 늘어 토큰이 더 듭니다.'],
  irreversibleNote: '부서 이름이 바뀌면 이전 대화 기록과 연결이 끊깁니다.', ...over,
});

async function fixture(proposals: unknown = [create(), split()], shape: 'array' | 'object' = 'array') {
  const dirPath = path.join(scratch, 'project');
  const projects = createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => plans });
  const created = await projects.create({ mode: 'new', name: 'Example', dirPath, kitVersion: '1.0.0', initGit: false, topic: '개편', orgPreset: 'A', plans, roles: [head, engineering] });
  if (created.project === null) throw new Error(created.error ?? 'Project registration failed');
  const projectId = created.project.id;
  const file = path.join(dirPath, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(shape === 'array' ? proposals : { proposals }, null, 2), 'utf8');
  const snapshots: { projectId: string; roles: readonly ProjectRoleSpec[]; proposalId: string }[] = [];
  const beforeRestructure = vi.fn(async (id: string, roles: readonly ProjectRoleSpec[], proposalId: string) => { snapshots.push({ projectId: id, roles, proposalId }); });
  const onError = vi.fn();
  const service = createRoleProposalService({ projects, onError, beforeRestructure });
  return { projects, projectId, dirPath, file, service, snapshots, beforeRestructure, onError, stored: async () => JSON.parse(await readFile(file, 'utf8')) as unknown };
}

describe('역할 scope/group 보존(registry)', () => {
  it('scope·group이 있는 역할을 만들고 저장·다시 읽어도 손실 없이 돌아온다', async () => {
    const t = await fixture();
    const found = await t.projects.find(t.projectId);
    expect(found?.roles[1]).toEqual(engineering);
    const reread = await createProjectService({ registryPath: path.join(scratch, 'state', 'projects.json'), globalPlans: async () => plans }).find(t.projectId);
    expect(reread?.roles).toEqual([head, engineering]);
  });

  it('updateRoles로 scope·group을 바꾸거나 더해도 보존되고, 없는 역할은 예전 모양 그대로다', async () => {
    const t = await fixture();
    const result = await t.projects.updateRoles(t.projectId, [head, { ...engineering, scope: '바뀐 범위' }, design]);
    expect(result.ok, result.error ?? '').toBe(true);
    const roles = (await t.projects.find(t.projectId))?.roles;
    expect(roles?.[1]?.scope).toBe('바뀐 범위');
    expect(roles?.[1]?.group).toBe('개발');
    expect(roles?.[2]).toEqual(design);
    expect(Object.keys(roles?.[2] ?? {})).not.toContain('scope');
  });

  it('ROSTER.md 갱신은 scope·group이 있어도 같은 열 구성(예전 포맷)으로 만든다', async () => {
    const withScope = await fixture();
    const roster = await readFile(path.join(withScope.dirPath, '_ai_hub', '00_plan', 'ROSTER.md'), 'utf8');
    expect(roster).toContain('코어 개발팀');
    const lines = roster.split('\n');
    const columns = (line: string) => line.split('|').filter((cell) => cell.trim() !== '').length;
    const header = lines.find((line) => line.includes('발령 번호')) ?? '';
    const row = lines.find((line) => line.includes('코어 개발팀') && line.includes('|')) ?? '';
    expect(row).not.toContain('메인 프로세스'); // 표 열은 늘리지 않는다
    expect(columns(header)).toBeGreaterThanOrEqual(6);
    expect(columns(row)).toBe(columns(header)); // scope·group 값이 새 열로 끼어들지 않는다
  });
});

describe('제안 읽기: 확장 필드 strict 검증 · 하위 호환', () => {
  it('기존 필드만 있는 제안(배열·{proposals} 두 모양)은 그대로 읽힌다', async () => {
    for (const shape of ['array', 'object'] as const) {
      const t = await fixture([create()], shape);
      const proposals = await readRoleProposals(t.dirPath);
      expect(proposals).toHaveLength(1);
      expect(proposals[0]).toMatchObject({ proposalId: 'p-create', status: 'pending' });
      expect(isRestructureProposal(proposals[0]!)).toBe(false);
      await rm(path.join(scratch, 'project'), { recursive: true, force: true });
      await rm(path.join(scratch, 'state'), { recursive: true, force: true });
    }
  });

  it('개편 제안의 모든 확장 필드를 읽는다(kind·title·beforeRoles·afterRoles·metrics·effects·tradeoffs·irreversibleNote·feedback)', async () => {
    const t = await fixture([split({ feedback: '이전 의견' })]);
    const [proposal] = await readRoleProposals(t.dirPath);
    expect(proposal).toMatchObject({ kind: 'split', title: '개발팀을 UI·백엔드로 분리', feedback: '이전 의견' });
    expect(proposal?.afterRoles?.map((role) => role.dept)).toEqual(['지휘실', 'UI 개발팀', '백엔드 개발팀']);
    expect(proposal?.afterRoles?.[1]).toMatchObject({ scope: '렌더러', group: '개발' });
    expect(proposal?.metrics?.[0]).toEqual({ label: '토큰 점유', value: '91%', tone: 'warn' });
    expect(proposal?.effects).toHaveLength(1);
    expect(proposal?.tradeoffs).toHaveLength(1);
    expect(proposal?.irreversibleNote).toContain('연결이 끊깁니다');
    expect(isRestructureProposal(proposal!)).toBe(true);
  });

  it.each([
    ['모르는 필드', { unknownField: 1 }],
    ['알 수 없는 종류', { kind: 'explode' }],
    ['지표 톤 오류', { metrics: [{ label: 'a', value: 'b', tone: 'bad' }] }],
    ['지표에 모르는 필드', { metrics: [{ label: 'a', value: 'b', extra: 1 }] }],
    ['효과 목록 13개', { effects: Array.from({ length: 13 }, () => 'x') }],
    ['제어 문자', { effects: ['a\u0000b'] }],
    ['afterRoles 역할 오류', { afterRoles: [{ rank: 'Body', dept: 'x' }] }],
    ['제목 너무 김', { title: 'x'.repeat(241) }],
    ['불가역 안내 너무 김', { irreversibleNote: 'x'.repeat(1001) }],
  ])('%s → 문서 전체를 거부한다(빈 목록)', async (_name, patch) => {
    const t = await fixture([split(patch as Partial<RoleProposalPayload>)]);
    expect(await readRoleProposals(t.dirPath)).toEqual([]);
  });

  it('같은 proposalId가 둘이면 문서를 거부한다', async () => {
    const t = await fixture([create(), create()]);
    expect(await readRoleProposals(t.dirPath)).toEqual([]);
  });
});

describe('개편 제안 수락: 불가역 확인(Q-25)', () => {
  it('irreversibleAck가 없거나 false면 거부하고 아무것도 바꾸지 않는다', async () => {
    const t = await fixture();
    for (const request of [{}, { irreversibleAck: false }]) {
      const result = await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'accept', ...request });
      expect(result.ok).toBe(false);
      expect(result.error).toContain('불가역');
      expect(result.proposals.map((item) => item.proposalId)).toContain('p-split'); // 여전히 보류 중
    }
    expect((await t.projects.find(t.projectId))?.roles).toEqual([head, engineering]);
    expect(t.beforeRestructure).not.toHaveBeenCalled();
    expect(((await t.stored()) as RoleProposalPayload[]).find((item) => item.proposalId === 'p-split')?.status).toBe('pending');
  });

  it('irreversibleAck가 true면 afterRoles로 역할을 바꾸고 제안을 accepted로 기록하며, 적용 직전 스냅샷 훅을 부른다', async () => {
    const t = await fixture();
    const result = await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'accept', irreversibleAck: true, feedback: '좋습니다' });
    expect(result.ok, result.error ?? '').toBe(true);
    expect(result.project?.roles.map((role) => role.dept)).toEqual(['지휘실', 'UI 개발팀', '백엔드 개발팀']);
    expect(t.snapshots).toEqual([{ projectId: t.projectId, roles: [head, engineering], proposalId: 'p-split' }]);
    const stored = (await t.stored()) as RoleProposalPayload[];
    expect(stored.find((item) => item.proposalId === 'p-split')).toMatchObject({ status: 'accepted', feedback: '좋습니다' });
    expect(stored.find((item) => item.proposalId === 'p-create')?.status).toBe('pending'); // 다른 제안은 그대로
    expect(result.proposals.map((item) => item.proposalId)).toEqual(['p-create']);
  });

  it('afterRoles가 없거나 Head가 0명이면 수락할 수 없다(역할은 그대로)', async () => {
    const noAfter = await fixture([split({ afterRoles: undefined })]);
    expect((await noAfter.service.decide({ projectId: noAfter.projectId, proposalId: 'p-split', decision: 'accept', irreversibleAck: true })).ok).toBe(false);
    expect((await noAfter.projects.find(noAfter.projectId))?.roles).toEqual([head, engineering]);
  });

  it('스냅샷 훅이 던지면 수락을 중단하고 역할·제안을 바꾸지 않는다', async () => {
    const t = await fixture();
    t.beforeRestructure.mockRejectedValueOnce(new Error('디스크 가득'));
    const result = await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'accept', irreversibleAck: true });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('기록하지 못해');
    expect((await t.projects.find(t.projectId))?.roles).toEqual([head, engineering]);
    expect(((await t.stored()) as RoleProposalPayload[]).find((item) => item.proposalId === 'p-split')?.status).toBe('pending');
    expect(t.onError).toHaveBeenCalled();
  });

  it('개편 엔진이 대상 역할을 정해 넘기고 스냅샷을 이미 남겼으면 그 역할로 적용하고 훅은 부르지 않는다', async () => {
    const t = await fixture();
    const target = [head, { ...ui, dept: '화면팀' }];
    const result = await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'accept', irreversibleAck: true }, undefined, { rolesOverride: target, snapshotDone: true });
    expect(result.ok, result.error ?? '').toBe(true);
    expect(result.project?.roles.map((role) => role.dept)).toEqual(['지휘실', '화면팀']);
    expect(t.beforeRestructure).not.toHaveBeenCalled();
  });

  it('단건 신설(kind 생략·create)은 예전 그대로 불가역 확인 없이 수락된다', async () => {
    const t = await fixture([create(), create({ proposalId: 'p-explicit', kind: 'create', role: { ...design, dept: '리서치팀' } })]);
    const first = await t.service.decide({ projectId: t.projectId, proposalId: 'p-create', decision: 'accept' });
    expect(first.ok, first.error ?? '').toBe(true);
    expect(first.project?.roles.map((role) => role.dept)).toEqual(['지휘실', '코어 개발팀', '디자인팀']);
    const second = await t.service.decide({ projectId: t.projectId, proposalId: 'p-explicit', decision: 'accept' });
    expect(second.ok, second.error ?? '').toBe(true);
    expect(t.beforeRestructure).not.toHaveBeenCalled();
  });
});

describe('거절·피드백', () => {
  it('개편 제안은 불가역 확인 없이도 거절할 수 있고, 피드백은 기록에 남으며 역할은 그대로다', async () => {
    const t = await fixture();
    const result = await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'reject', feedback: '지금은 이릅니다' });
    expect(result.ok).toBe(true);
    expect(((await t.stored()) as RoleProposalPayload[]).find((item) => item.proposalId === 'p-split')).toMatchObject({ status: 'rejected', feedback: '지금은 이릅니다' });
    expect((await t.projects.find(t.projectId))?.roles).toEqual([head, engineering]);
  });

  it('피드백이 없으면 기존 기록(이미 있던 feedback)을 건드리지 않는다', async () => {
    const t = await fixture([split({ feedback: '이전 의견' })]);
    await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'reject' });
    expect(((await t.stored()) as RoleProposalPayload[])[0]).toMatchObject({ status: 'rejected', feedback: '이전 의견' });
  });

  it('피드백은 제어 문자를 지우고 앞뒤 공백을 떼고 1,000자로 줄여 저장한다', async () => {
    const t = await fixture();
    await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'reject', feedback: `  메모\u0000\u0007끝${'x'.repeat(2_000)}  ` });
    const stored = ((await t.stored()) as RoleProposalPayload[])[1];
    expect(stored?.feedback?.startsWith('메모끝x')).toBe(true);
    expect(stored?.feedback?.length).toBe(1_000);
    expect(stored?.feedback).not.toMatch(/[\u0000-\u0008]/);
  });

  it('cleanFeedback: 비었거나 문자열이 아니면 undefined', () => {
    expect(cleanFeedback(undefined)).toBeUndefined();
    expect(cleanFeedback('   ')).toBeUndefined();
    expect(cleanFeedback('\u0000\u0001')).toBeUndefined();
    expect(cleanFeedback(42)).toBeUndefined();
    expect(cleanFeedback(' 의견 ')).toBe('의견');
  });

  it('보류 중이 아닌 제안·없는 프로젝트는 거부한다', async () => {
    const t = await fixture();
    await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'reject' });
    expect((await t.service.decide({ projectId: t.projectId, proposalId: 'p-split', decision: 'accept', irreversibleAck: true })).ok).toBe(false);
    expect((await t.service.decide({ projectId: 'nope', proposalId: 'p-split', decision: 'reject' })).ok).toBe(false);
  });
});
