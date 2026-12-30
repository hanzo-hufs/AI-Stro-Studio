/**
 * DEC-45 REQ-5: 부서 추가·모델 변경·삭제 검증과 Head 신설 제안 수락/거절(logic/roles.ts, data/roles.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, PersonalPlansConfig, ProjectRoleSpec, ProjectSummary, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { decideProposal, saveRoles } from '../../../src/renderer/data/roles';
import {
  IDLE_SLOTS,
  addRole,
  afterDecision,
  cliChoices,
  decideRequest,
  defaultDraft,
  pendingProposals,
  removeRole,
  roleSlotReplacements,
  roleSlotChanges,
  updateRole,
  withCli,
  type RoleDraft,
} from '../../../src/renderer/logic/roles';

const PLANS: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'disabled' };
const HEAD: ProjectRoleSpec = { rank: 'Head', dept: '기획·총괄', cli: 'claude', model: 'Opus 5.5', effort: 'high' };
const DEV: ProjectRoleSpec = { rank: 'Body', dept: '개발', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' };
const QA: ProjectRoleSpec = { rank: 'Body', dept: 'QA', cli: 'claude', model: 'Sonnet 5.6', effort: 'medium' };
const ROLES = [HEAD, DEV, QA];
const draft = (patch: Partial<RoleDraft> = {}): RoleDraft => ({ dept: '디자인', cli: 'claude', model: 'Sonnet 5.6', effort: 'medium', ...patch });
const errorOf = (r: { ok: boolean; error?: string }) => (r.ok ? '' : (r.error ?? ''));

const proposal = (patch: Partial<RoleProposalPayload> = {}): RoleProposalPayload => ({
  proposalId: 'p1',
  proposedBy: 'head',
  reason: '지표 분석 담당이 필요합니다.',
  role: { rank: 'Body', dept: '데이터 분석', cli: 'claude', model: 'Sonnet 5.6', effort: 'medium' },
  status: 'pending',
  createdAt: '2026-12-14T10:00:00+09:00',
  ...patch,
});

const project = { id: 'p', name: 'demo', roles: ROLES, plans: PLANS } as unknown as ProjectSummary;

describe('① 부서 추가 검증', () => {
  it('Body로 맨 뒤에 추가하고 이름 공백을 정리한다', () => {
    const r = addRole(ROLES, draft({ dept: '  디자인  ' }), PLANS);
    expect(r.ok && r.roles).toEqual([...ROLES, { rank: 'Body', dept: '디자인', cli: 'claude', model: 'Sonnet 5.6', effort: 'medium' }]);
  });

  it('빈 이름·중복 이름(대소문자 무시)은 막는다', () => {
    expect(errorOf(addRole(ROLES, draft({ dept: '   ' }), PLANS))).toContain('이름');
    expect(errorOf(addRole(ROLES, draft({ dept: 'qa' }), PLANS))).toContain('이미');
  });

  it('요금제가 비활성인 CLI는 선택할 수 없다', () => {
    expect(cliChoices(PLANS).map((c) => [c.cli, c.enabled])).toEqual([
      ['claude', true],
      ['codex', true],
      ['agy', false],
      ['copilot', false],
      ['deepseek', false],
      ['grok', false],
    ]);
    expect(errorOf(addRole(ROLES, draft({ cli: 'agy', model: 'gemini-4-neon' }), PLANS))).toContain('요금제가 꺼져 있어 선택할 수 없습니다');
    expect(errorOf(addRole(ROLES, draft({ cli: 'copilot', model: 'auto', effort: 'medium' }), PLANS))).toContain('요금제가 꺼져 있어 선택할 수 없습니다');
  });

  it('copilot 요금제가 켜지면 copilot 모델·추론 수준으로 부서를 추가할 수 있다', () => {
    const on: PersonalPlansConfig = { ...PLANS, copilot: 'pro_student' };
    expect(cliChoices(on).find((c) => c.cli === 'copilot')?.enabled).toBe(true);
    const next = withCli(draft(), 'copilot', on);
    expect(next.model).toBe('auto');
    expect(addRole(ROLES, { ...next, effort: 'medium' }, on).ok).toBe(true);
    expect(errorOf(addRole(ROLES, { ...next, model: 'claude-opus-4.6' }, on))).toContain('모델');
  });

  it('요금제에 없는 모델·지원하지 않는 추론 수준은 막는다', () => {
    expect(errorOf(addRole(ROLES, draft({ model: 'Imaginary 9' }), PLANS))).toContain('모델');
    expect(errorOf(addRole(ROLES, draft({ effort: 'warp' }), PLANS))).toContain('추론');
  });

  it('CLI를 바꾸면 그 CLI의 모델·추론 수준으로 맞춘다', () => {
    const next = withCli(draft(), 'codex', PLANS);
    expect(addRole(ROLES, next, PLANS).ok).toBe(true);
    expect(defaultDraft(PLANS).cli).toBe('claude');
  });
});

describe('② Head 삭제 차단 · 모델 변경', () => {
  it('Head는 삭제할 수 없고 Body만 삭제된다(Head 1명 유지)', () => {
    expect(errorOf(removeRole(ROLES, 0))).toContain('Head');
    const r = removeRole(ROLES, 1);
    expect(r.ok && r.roles.map((x) => x.dept)).toEqual(['기획·총괄', 'QA']);
  });

  it('밀리는 자리에 진행 중인 대화가 있으면 삭제를 막는다', () => {
    expect(errorOf(removeRole(ROLES, 1, { ...IDLE_SLOTS, busy: [2] }))).toContain('진행 중');
    expect(removeRole(ROLES, 2, { ...IDLE_SLOTS, busy: [1] }).ok).toBe(true);
  });

  it('지우거나 밀리는 자리가 비상 터미널이면 삭제를 막는다(터미널을 잃지 않게)', () => {
    expect(errorOf(removeRole(ROLES, 1, { ...IDLE_SLOTS, terminal: [2] }))).toContain('터미널');
    expect(errorOf(removeRole(ROLES, 2, { ...IDLE_SLOTS, terminal: [2] }))).toContain('터미널');
    expect(removeRole(ROLES, 2, { ...IDLE_SLOTS, terminal: [1] }).ok).toBe(true);
  });

  it('켜진 세션이 있는 부서는 AI를 바꿀 수 없고(이전 AI로 전송되는 것을 막음) 모델은 바꿀 수 있다', () => {
    const toCodex = { dept: 'QA', cli: 'codex' as const, model: 'GPT-6.2 Sol', effort: 'medium' };
    const sameAi = { dept: 'QA', cli: 'claude' as const, model: 'Opus 5.6', effort: 'high' };
    expect(errorOf(updateRole(ROLES, 2, toCodex, PLANS, { ...IDLE_SLOTS, live: [2] }))).toContain('세션을 종료');
    expect(errorOf(updateRole(ROLES, 2, toCodex, PLANS, { ...IDLE_SLOTS, terminal: [2] }))).toContain('세션을 종료');
    expect(updateRole(ROLES, 2, sameAi, PLANS, { ...IDLE_SLOTS, live: [2] }).ok).toBe(true);
    expect(updateRole(ROLES, 2, toCodex, PLANS, { ...IDLE_SLOTS, live: [1] }).ok).toBe(true);
  });

  it('열려 있지 않은 프로젝트(세션 상태를 모름)에서는 삭제·AI 변경을 막고 추가·모델 변경은 허용한다', () => {
    const toCodex = { dept: 'QA', cli: 'codex' as const, model: 'GPT-6.2 Sol', effort: 'medium' };
    expect(errorOf(removeRole(ROLES, 2, null))).toContain('연 상태');
    expect(errorOf(updateRole(ROLES, 2, toCodex, PLANS, null))).toContain('연 상태');
    expect(updateRole(ROLES, 2, { ...toCodex, cli: 'claude', model: 'Opus 5.6' }, PLANS, null).ok).toBe(true);
  });

  it('Body의 모델은 바꿀 수 있고 Head는 이 화면에서 바꾸지 않는다', () => {
    const r = updateRole(ROLES, 2, { dept: 'QA', cli: 'claude', model: 'Opus 5.6', effort: 'high' }, PLANS);
    expect(r.ok && r.roles[2]).toEqual({ rank: 'Body', dept: 'QA', cli: 'claude', model: 'Opus 5.6', effort: 'high' });
    expect(updateRole(ROLES, 0, draft(), PLANS).ok).toBe(false);
  });

  it('CLI를 바꾸는 자리에 진행 중인 대화가 있으면 막는다', () => {
    const toCodex = { dept: 'QA', cli: 'codex' as const, model: 'GPT-6.2 Sol', effort: 'medium' };
    expect(errorOf(updateRole(ROLES, 2, toCodex, PLANS, { ...IDLE_SLOTS, busy: [2] }))).toContain('진행 중');
  });

  it('바뀐 자리(세션을 다시 열어야 하는 순번)만 알려준다', () => {
    expect(roleSlotChanges(ROLES, [...ROLES, draftRole('디자인')])).toEqual([3]);
    expect(roleSlotChanges(ROLES, [HEAD, QA])).toEqual([1, 2]);
    expect(roleSlotChanges(ROLES, [HEAD, { ...DEV, model: 'GPT-6.2 Astra' }, QA])).toEqual([]);
  });

  it('이름만 바뀐 단일 Body 자리는 새 렌더러 슬롯 교체 판정에서 제외한다', () => {
    const renamed = ROLES.map((role, i) => i === 1 ? { ...role, dept: '코어 개발팀' } : role);
    expect(roleSlotReplacements(ROLES, renamed)).toEqual([]);
  });

  it('이름 교체 판정은 추가·삭제·CLI·rank·이름 겹침·두 자리 변경에는 기존 결과를 사용한다', () => {
    expect(roleSlotReplacements(ROLES, [...ROLES, draftRole('디자인')])).toEqual(roleSlotChanges(ROLES, [...ROLES, draftRole('디자인')]));
    expect(roleSlotReplacements(ROLES, [HEAD, QA])).toEqual(roleSlotChanges(ROLES, [HEAD, QA]));
    const cliChanged = ROLES.map((role, i) => i === 1 ? { ...role, dept: '코어 개발팀', cli: 'claude' as const } : role);
    expect(roleSlotReplacements(ROLES, cliChanged)).toEqual(roleSlotChanges(ROLES, cliChanged));
    const swapped = [HEAD, { ...DEV, dept: 'QA' }, { ...QA, dept: '개발' }];
    expect(roleSlotReplacements(ROLES, swapped)).toEqual(roleSlotChanges(ROLES, swapped));
  });

  it('Body 이름은 정상 변경하고 중복·빈 값·길이를 기존 검사로 막는다', () => {
    const renamed = updateRole(ROLES, 1, { dept: '코어 개발팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' }, PLANS);
    expect(renamed.ok && renamed.roles[1]?.dept).toBe('코어 개발팀');
    expect(errorOf(updateRole(ROLES, 1, { dept: '   ', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' }, PLANS))).toContain('이름');
    expect(errorOf(updateRole(ROLES, 1, { dept: 'qa', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' }, PLANS))).toContain('이미');
    expect(errorOf(updateRole(ROLES, 1, { dept: '가'.repeat(41), cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' }, PLANS))).toContain('40자');
  });

  it('자기 이름 유지와 이름만 변경은 켜진 세션을 막지 않는다', () => {
    expect(updateRole(ROLES, 1, { dept: '개발', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' }, PLANS, { ...IDLE_SLOTS, live: [1] }).ok).toBe(true);
    expect(updateRole(ROLES, 1, { dept: '코어 개발팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' }, PLANS, { ...IDLE_SLOTS, live: [1], busy: [1] }).ok).toBe(true);
  });
});

function draftRole(dept: string): ProjectRoleSpec {
  return { rank: 'Body', ...draft({ dept }) };
}

describe('③ 제안 수락/거절 상태 전이', () => {
  it('pending만 남긴다', () => {
    expect(pendingProposals([proposal(), proposal({ proposalId: 'p2', status: 'accepted' })]).map((p) => p.proposalId)).toEqual(['p1']);
  });

  it('수정한 내용은 수락할 때만 overrideRole(Body 고정)로 보낸다', () => {
    const edited = draft({ dept: '분석', model: 'Opus 5.5' });
    expect(decideRequest('p', proposal(), 'accept')).toEqual({ projectId: 'p', proposalId: 'p1', decision: 'accept' });
    expect(decideRequest('p', proposal(), 'accept', edited)).toEqual({ projectId: 'p', proposalId: 'p1', decision: 'accept', overrideRole: { rank: 'Body', ...edited } });
    expect(decideRequest('p', proposal(), 'reject', edited)).toEqual({ projectId: 'p', proposalId: 'p1', decision: 'reject' });
  });

  it('수락: 메인 응답의 프로젝트와 남은 제안을 돌려준다', async () => {
    const updated = { ...project, roles: [...ROLES, proposal().role] };
    const invoke = vi.fn().mockResolvedValue({ ok: true, project: updated, proposals: [proposal({ status: 'accepted' })], error: null });
    const r = await decideProposal({ invoke } as unknown as AiStroIpcBridge, project, [proposal()], 'p1', 'accept');
    expect(invoke).toHaveBeenCalledWith('project:role-proposal-decide', { projectId: 'p', proposalId: 'p1', decision: 'accept' });
    expect(r).toEqual({ ok: true, project: updated, proposals: [], error: null });
  });

  it('거부 응답·예외면 제안을 그대로 남기고 사유를 알린다', async () => {
    const invoke = vi.fn().mockResolvedValueOnce({ ok: false, project: null, proposals: [], error: '이미 있는 부서' }).mockRejectedValueOnce(new Error('연결 끊김'));
    const ipc = { invoke } as unknown as AiStroIpcBridge;
    expect(await decideProposal(ipc, project, [proposal()], 'p1', 'accept')).toEqual({ ok: false, project: null, proposals: [proposal()], error: '이미 있는 부서' });
    const failed = await decideProposal(ipc, project, [proposal()], 'p1', 'reject');
    expect([failed.ok, failed.proposals.length, failed.error]).toEqual([false, 1, '연결 끊김']);
  });

  it('데모 모드: 수락은 부서를 추가하고 거절은 제안만 지운다', async () => {
    const accepted = await decideProposal(null, project, [proposal()], 'p1', 'accept');
    expect(accepted.project?.roles.map((r) => r.dept)).toEqual(['기획·총괄', '개발', 'QA', '데이터 분석']);
    expect(accepted.proposals).toEqual([]);
    const rejected = await decideProposal(null, project, [proposal()], 'p1', 'reject');
    expect([rejected.project, rejected.proposals]).toEqual([null, []]);
  });

  it('실패한 결정은 제안 목록을 되돌려 쓰지 않는다(이미 처리한 제안이 다시 나타나지 않게)', () => {
    const current = [proposal({ proposalId: 'p2' })];
    expect(afterDecision(current, { ok: false, proposals: [proposal(), ...current] })).toBe(current);
    expect(afterDecision(current, { ok: true, proposals: [] })).toEqual([]);
  });

  it('없는 제안은 아무것도 보내지 않는다', async () => {
    const invoke = vi.fn();
    const r = await decideProposal({ invoke } as unknown as AiStroIpcBridge, project, [], 'nope', 'accept');
    expect(r.ok).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('부서 저장은 project:roles-update 하나만 보낸다', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, project, error: null });
    await saveRoles({ invoke } as unknown as AiStroIpcBridge, project, ROLES);
    expect(invoke.mock.calls).toEqual([['project:roles-update', { projectId: 'p', roles: ROLES }]]);
    expect((await saveRoles(null, project, [HEAD])).project?.roles).toEqual([HEAD]);
  });
});

describe('④ 자동 수락 금지(정적 검사)', () => {
  const root = resolve(__dirname, '../../../src/renderer');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));

  it('결정 채널은 data/roles.ts에서만 호출한다', () => {
    const users = files(root).filter((f) => /\.tsx?$/.test(f) && readFileSync(f, 'utf8').includes("'project:role-proposal-decide'"));
    expect(users.map((f) => f.slice(root.length + 1).replace(/\\/g, '/')).filter((f) => !f.startsWith('logic/'))).toEqual(['data/roles.ts']);
  });

  it('제안 카드의 수락·거절은 버튼 클릭에서만 부른다', () => {
    const card = readFileSync(join(root, 'components/project/RoleProposalCard.tsx'), 'utf8');
    expect(card).not.toContain('useEffect');
    expect(card.match(/onClick=\{\(\) => void decide\('(accept|reject)'\)\}/g)).toHaveLength(2);
  });

  it('수락은 화면에 보이는 값을 그대로 보낸다(그사이 파일이 바뀌어도 본 적 없는 값이 적용되지 않게)', () => {
    const card = readFileSync(join(root, 'components/project/RoleProposalCard.tsx'), 'utf8');
    expect(card).toContain("decision === 'accept' ? draft : undefined");
  });

  it('부서 수정 화면은 이름을 잠그고(대화 기록이 끊기지 않게) 모델·추론만 바꾼다', () => {
    const tab = readFileSync(join(root, 'components/project/OrgTab.tsx'), 'utf8');
    expect(tab).toContain('nameLocked');
  });

  it('기존 부서 편집은 Body 이름을 입력 가능하고 Head만 잠그며 안내를 편집 중에만 보여준다', () => {
    const tab = readFileSync(join(root, 'components/project/OrgTab.tsx'), 'utf8');
    expect(tab).toContain('nameLocked={false}');
    expect(tab).toContain('이름을 바꿔도 이 부서의 세션·대화 기록은 그대로 유지됩니다.');
    expect(tab).toContain('담당 부서는 이 이름과 정확히 같아야 배정됩니다.');
  });

  it('AI 초안이 바뀌면 경고를 보이고 기존 안내를 숨긴다', () => {
    const tab = readFileSync(join(root, 'components/project/OrgTab.tsx'), 'utf8');
    expect(tab).toContain('editing.draft.cli === role.cli');
    expect(tab).toContain('AI를 바꾸면 이 부서의 대화 기록이 이어지지 않습니다.');
  });

  it('useStudio 효과는 새 슬롯 교체 판정만 사용한다', () => {
    const studio = readFileSync(join(root, 'data/useStudio.ts'), 'utf8');
    expect(studio).toContain('roleSlotReplacements(before, current.roles)');
  });
});
