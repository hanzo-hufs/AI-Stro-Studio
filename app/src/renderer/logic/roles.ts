/**
 * 프로젝트 생성 후 부서(Body) 추가·모델 변경·삭제와 Head 신설 제안의 순수 판단(DEC-45, C-02 2.1.0).
 * Head는 항상 정확히 1명이며 삭제할 수 없다. 수락·거절 요청은 사용자의 버튼 클릭에서만 만든다.
 * 호출부: data/roles.ts, data/useStudio.ts, components/project/(RoleFields·AddRoleModal·OrgTab·RoleProposalCard).
 */

import type { CliId } from '../../../contracts/cli-adapter';
import type { IpcInvokeMap, PersonalPlansConfig, ProjectRoleSpec, RestructureProposalKind, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { filterDynamicModelsForCli, mergeDynamicModelOptions, splitModelEffortSuffix } from './dynamic-models';
import { AI_KEYS, PLAN_CATALOG, activeAis, aiToCli, cliToAi, effortsFor, modelsFor } from './wizard';

export type RoleModelsByCli = Readonly<Partial<Record<CliId, readonly string[]>>>;
export type RoleDraft = Omit<ProjectRoleSpec, 'rank'>;

export type RolesResult = { readonly ok: true; readonly roles: readonly ProjectRoleSpec[] } | { readonly ok: false; readonly error: string };

export const DEPT_MAX_LENGTH = 40;
/** TASK-179(DEC-107 · A1): 담당 범위 · 팀 그룹 선택 입력 상한. */
export const SCOPE_MAX_LENGTH = 200;
export const GROUP_MAX_LENGTH = 60;

const BUSY_ERROR = '진행 중인 대화가 있어 바꿀 수 없습니다. 턴이 끝나고 승인 대기가 없을 때 다시 시도해 주세요.';
const TERMINAL_ERROR = '비상 터미널을 쓰는 부서가 있어 삭제할 수 없습니다. 대화 화면으로 바꾼 뒤 다시 시도해 주세요.';
const LIVE_ERROR = 'AI를 바꾸려면 먼저 이 부서의 세션을 종료해 주세요. 켜진 세션은 이전 AI를 계속 씁니다.';
const UNKNOWN_ERROR = '부서 삭제와 AI 변경은 이 프로젝트를 연 상태에서만 할 수 있습니다.';

/** 부서 자리(순번)별 세션 사용 상태. 열려 있지 않은 프로젝트는 알 수 없으므로 null을 넘긴다. */
export interface SlotUse {
  /** 턴 진행·승인 대기. */
  readonly busy: readonly number[];
  /** 대화 세션이 켜져 있음. */
  readonly live: readonly number[];
  /** 비상 터미널 면. */
  readonly terminal: readonly number[];
}

export const IDLE_SLOTS: SlotUse = { busy: [], live: [], terminal: [] };

export interface CliChoice {
  readonly cli: CliId;
  readonly label: string;
  /** 요금제가 '비활성화'면 false. */
  readonly enabled: boolean;
}

export function cliChoices(plans: PersonalPlansConfig): CliChoice[] {
  const active = activeAis(plans);
  return AI_KEYS.map((ai) => ({ cli: aiToCli(ai), label: PLAN_CATALOG[ai].label, enabled: active.includes(ai) }));
}

/**
 * 요금제의 모델 목록. 이미 쓰고 있는 모델(current)은 목록에 없어도 유지한다.
 * TASK-612: agy는 추론 접미사를 뗀 모델명만 돌려준다. 결합 ID였던 current의 모델명은 맨 앞에 둔다
 * (선택값이 옵션에 없으면 `<select>`가 첫 옵션을 보여 주므로, 다른 모델이 보이지 않게 한다).
 */
export function modelChoices(cli: CliId, plans: PersonalPlansConfig, current?: string, dynamicModelsByCli?: RoleModelsByCli): string[] {
  const list = [...modelsFor(cliToAi(cli), plans)];
  const live = activeAis(plans).includes(cliToAi(cli)) ? dynamicModelsByCli?.[cli] : undefined;
  const normalized = cli === 'agy' && current ? splitModelEffortSuffix(current).model : current;
  const lifted = normalized !== current ? normalized : undefined;
  const kept = lifted === undefined ? current : undefined;
  if (live?.some((model) => model.trim() !== '')) {
    const options = filterDynamicModelsForCli(cli, live);
    return [...mergeDynamicModelOptions(kept === undefined ? list : [...list, kept], options, lifted)];
  }
  const base = kept && !list.includes(kept) ? [kept, ...list] : list;
  return lifted === undefined ? base : [...mergeDynamicModelOptions(base, [], lifted)];
}

export function effortChoices(cli: CliId): readonly string[] {
  return effortsFor(cliToAi(cli));
}

export function withCli(draft: RoleDraft, cli: CliId, plans: PersonalPlansConfig, dynamicModelsByCli?: RoleModelsByCli): RoleDraft {
  const efforts = effortChoices(cli);
  const effort = efforts.includes(draft.effort) ? draft.effort : efforts.includes('medium') ? 'medium' : (efforts[0] ?? '');
  // TASK-179(DEC-107 · A1): 담당 범위(scope)·팀 그룹(group)은 CLI 변경에서도 보존한다.
  return {
    dept: draft.dept,
    cli,
    model: modelChoices(cli, plans, undefined, dynamicModelsByCli)[0] ?? '',
    effort,
    ...(draft.scope === undefined ? {} : { scope: draft.scope }),
    ...(draft.group === undefined ? {} : { group: draft.group }),
  };
}

export function defaultDraft(plans: PersonalPlansConfig, dynamicModelsByCli?: RoleModelsByCli): RoleDraft {
  const cli = cliChoices(plans).find((c) => c.enabled)?.cli ?? 'claude';
  return withCli({ dept: '', cli, model: '', effort: 'medium' }, cli, plans, dynamicModelsByCli);
}

/** 오류 문구를 돌려주고, 문제가 없으면 null. selfIndex는 수정 중인 자리(자기 이름·모델은 허용). */
export function validateRole(draft: RoleDraft, roles: readonly ProjectRoleSpec[], plans: PersonalPlansConfig, selfIndex: number | null = null, dynamicModelsByCli?: RoleModelsByCli): string | null {
  const dept = draft.dept.trim();
  if (dept === '') return '부서 이름을 입력해 주세요.';
  if (dept.length > DEPT_MAX_LENGTH) return `부서 이름은 ${DEPT_MAX_LENGTH}자까지 입력할 수 있습니다.`;
  if (roles.some((r, i) => i !== selfIndex && r.dept.trim().toLowerCase() === dept.toLowerCase())) return `'${dept}' 부서가 이미 있습니다.`;
  const choice = cliChoices(plans).find((c) => c.cli === draft.cli);
  if (!choice?.enabled) return `요금제가 꺼져 있어 선택할 수 없습니다 (${choice?.label ?? draft.cli}).`;
  const self = selfIndex === null ? undefined : roles[selfIndex];
  const keeps = self !== undefined && self.cli === draft.cli && self.model === draft.model;
  // TASK-612: 조직 개편 제안 등에 남은 agy 결합 ID는 모델명이 목록에 있으면 이전처럼 받는다.
  const listed = draft.cli === 'agy' ? splitModelEffortSuffix(draft.model).model : draft.model;
  if (!keeps && !modelChoices(draft.cli, plans, undefined, dynamicModelsByCli).includes(listed)) return '요금제에서 쓸 수 있는 모델을 골라 주세요.';
  if (!effortChoices(draft.cli).includes(draft.effort)) return '이 CLI가 지원하는 추론 수준을 골라 주세요.';
  return null;
}

const toSpec = (draft: RoleDraft, rank: ProjectRoleSpec['rank']): ProjectRoleSpec => {
  const scope = typeof draft.scope === 'string' ? draft.scope.trim() : '';
  const group = typeof draft.group === 'string' ? draft.group.trim() : '';
  return {
    rank,
    dept: draft.dept.trim(),
    cli: draft.cli,
    model: draft.model,
    effort: draft.effort,
    // TASK-179(DEC-107 · A1): 선택 입력 — 비어 있으면 속성을 만들지 않는다(기존 역할 모양 100% 호환).
    ...(scope === '' ? {} : { scope: scope.slice(0, SCOPE_MAX_LENGTH) }),
    ...(group === '' ? {} : { group: group.slice(0, GROUP_MAX_LENGTH) }),
  };
};

/** 새 부서는 항상 Body이며 맨 뒤에 붙인다(기존 자리의 세션 순번이 밀리지 않는다). */
export function addRole(roles: readonly ProjectRoleSpec[], draft: RoleDraft, plans: PersonalPlansConfig, dynamicModelsByCli?: RoleModelsByCli): RolesResult {
  const error = validateRole(draft, roles, plans, null, dynamicModelsByCli);
  return error === null ? { ok: true, roles: [...roles, toSpec(draft, 'Body')] } : { ok: false, error };
}

export function updateRole(
  roles: readonly ProjectRoleSpec[],
  index: number,
  draft: RoleDraft,
  plans: PersonalPlansConfig,
  use: SlotUse | null = IDLE_SLOTS,
  dynamicModelsByCli?: RoleModelsByCli,
): RolesResult {
  const current = roles[index];
  if (!current) return { ok: false, error: '부서를 찾을 수 없습니다.' };
  if (current.rank === 'Head') return { ok: false, error: 'Head 모델은 Head 대화창 입력칸 아래의 Head 모델에서 바꿉니다.' };
  const error = validateRole(draft, roles, plans, index, dynamicModelsByCli);
  if (error !== null) return { ok: false, error };
  const next = roles.map((r, i) => (i === index ? toSpec(draft, r.rank) : r));
  const changed = roles.flatMap((role, i) => role.rank !== next[i]?.rank || role.cli !== next[i]?.cli ? [i] : []);
  if (changed.length > 0) {
    if (use === null) return { ok: false, error: UNKNOWN_ERROR };
    if (changed.some((i) => use.busy.includes(i))) return { ok: false, error: BUSY_ERROR };
    if (changed.some((i) => use.live.includes(i) || use.terminal.includes(i))) return { ok: false, error: LIVE_ERROR };
  }
  return { ok: true, roles: next };
}

/** TASK-179(DEC-260): 다중 선택 Body 부서에 적용할 AI/모델/추론 수준. */
export interface BatchRoleTarget {
  readonly cli: CliId;
  readonly model: string;
  readonly effort: string;
}

/**
 * TASK-179(DEC-260): 다중 선택된 Body 부서들의 AI/모델/추론 수준을 한 번에 바꾼다(순수 함수).
 * - Head 자리·없는 자리가 하나라도 섞이면 거부한다(Head는 변경 불가).
 * - 선택이 비면 거부한다.
 * - AI(CLI)가 바뀌는 자리는 기존 안전 규칙(열린 프로젝트 확인 · 진행 중 차단 · 켜진 세션/터미널 차단)을 그대로 적용한다.
 * - 같은 AI에서 모델·추론만 바꾸는 것은 켜진 세션이 있어도 허용한다.
 * - 부서 이름·담당 범위(scope)·팀 그룹(group)은 보존한다.
 */
export function batchUpdateRoles(
  roles: readonly ProjectRoleSpec[],
  indices: readonly number[],
  target: BatchRoleTarget,
  plans: PersonalPlansConfig,
  use: SlotUse | null = IDLE_SLOTS,
  dynamicModelsByCli?: RoleModelsByCli,
): RolesResult {
  const unique = [...new Set(indices)].sort((a, b) => a - b);
  if (unique.length === 0) return { ok: false, error: '일괄 변경할 부서를 선택해 주세요.' };
  for (const index of unique) {
    const role = roles[index];
    if (!role) return { ok: false, error: '부서를 찾을 수 없습니다.' };
    if (role.rank === 'Head') return { ok: false, error: 'Head는 일괄 변경할 수 없습니다.' };
  }
  const choice = cliChoices(plans).find((c) => c.cli === target.cli);
  if (!choice?.enabled) return { ok: false, error: `요금제가 꺼져 있어 선택할 수 없습니다 (${choice?.label ?? target.cli}).` };
  if (!modelChoices(target.cli, plans, undefined, dynamicModelsByCli).includes(target.model)) return { ok: false, error: '요금제에서 쓸 수 있는 모델을 골라 주세요.' };
  if (!effortChoices(target.cli).includes(target.effort)) return { ok: false, error: '이 CLI가 지원하는 추론 수준을 골라 주세요.' };

  const selected = new Set(unique);
  const aiChanged = unique.filter((index) => roles[index]?.cli !== target.cli);
  if (aiChanged.length > 0) {
    if (use === null) return { ok: false, error: UNKNOWN_ERROR };
    if (aiChanged.some((i) => use.busy.includes(i))) return { ok: false, error: BUSY_ERROR };
    if (aiChanged.some((i) => use.live.includes(i) || use.terminal.includes(i))) return { ok: false, error: LIVE_ERROR };
  }
  const next = roles.map((role, index) => (selected.has(index) ? { ...role, cli: target.cli, model: target.model, effort: target.effort } : role));
  return { ok: true, roles: next };
}

export function removeRole(roles: readonly ProjectRoleSpec[], index: number, use: SlotUse | null = IDLE_SLOTS): RolesResult {
  const current = roles[index];
  if (!current) return { ok: false, error: '부서를 찾을 수 없습니다.' };
  if (current.rank === 'Head') return { ok: false, error: 'Head(경영 / PM)는 삭제할 수 없습니다.' };
  if (use === null) return { ok: false, error: UNKNOWN_ERROR };
  // 삭제한 자리 뒤의 부서는 순번이 당겨지므로, 그 자리들까지 대화가 멈춰 있고 터미널이 없어야 한다.
  if (use.busy.some((i) => i >= index)) return { ok: false, error: BUSY_ERROR };
  if (use.terminal.some((i) => i >= index)) return { ok: false, error: TERMINAL_ERROR };
  return { ok: true, roles: roles.filter((_, i) => i !== index) };
}

/** 세션 순번(role-N)이 가리키는 부서가 달라진 자리. 모델·추론 변경은 같은 세션이므로 제외한다. */
export function roleSlotChanges(prev: readonly ProjectRoleSpec[], next: readonly ProjectRoleSpec[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < Math.max(prev.length, next.length); i += 1) {
    const a = prev[i];
    const b = next[i];
    if (!a || !b || a.rank !== b.rank || a.dept !== b.dept || a.cli !== b.cli) out.push(i);
  }
  return out;
}

/** 메인의 저장 키 규칙과 같은 이름 변경은 슬롯 교체가 아니다. 그 밖은 기존 roleSlotChanges를 그대로 사용한다. */
export function roleSlotReplacements(prev: readonly ProjectRoleSpec[], next: readonly ProjectRoleSpec[]): number[] {
  if (prev.length !== next.length) return roleSlotChanges(prev, next);

  const changed = prev.flatMap((role, index) => {
    const nextRole = next[index];
    if (!nextRole) return [index];
    if (role.rank === nextRole.rank && role.dept.trim().toLowerCase() === nextRole.dept.trim().toLowerCase() && role.cli === nextRole.cli) return [];
    return [index];
  });
  if (changed.length === 0) return [];
  if (changed.length !== 1) return roleSlotChanges(prev, next);

  const index = changed[0];
  if (index === undefined) return roleSlotChanges(prev, next);
  const before = prev[index];
  const after = next[index];
  if (!before || !after) return roleSlotChanges(prev, next);
  if (before.rank !== 'Body' || after.rank !== 'Body' || before.cli !== after.cli) return roleSlotChanges(prev, next);

  const oldName = before.dept.trim().toLowerCase();
  const newName = after.dept.trim().toLowerCase();
  if (oldName === newName) return roleSlotChanges(prev, next);
  if (prev.some((role, i) => i !== index && role.dept.trim().toLowerCase() === newName)) return roleSlotChanges(prev, next);
  if (next.some((role, i) => i !== index && role.dept.trim().toLowerCase() === oldName)) return roleSlotChanges(prev, next);
  return [];
}

export function pendingProposals(proposals: readonly RoleProposalPayload[]): RoleProposalPayload[] {
  return proposals.filter((p) => p.status === 'pending');
}

/** 결정 결과를 반영한 제안 목록. 실패하면 그사이 바뀐 현재 목록을 그대로 둔다. */
export function afterDecision<T>(current: T, result: { readonly ok: boolean; readonly proposals: T }): T {
  return result.ok ? result.proposals : current;
}

/** TASK-179(DEC-107 · Q-25 · Q-53:1): 제안 결정에 함께 보낼 선택 값 — 불가역 확인 · 사항별 피드백. */
export interface ProposalDecisionOptions {
  readonly irreversibleAck?: boolean;
  readonly feedback?: string;
}

/**
 * 수락할 때 화면에 보이는 값을 overrideRole(Body 고정)로 함께 보낸다.
 * 조직 개편 제안이면 irreversibleAck(불가역 확인 체크)와 feedback(사항별 피드백)을 함께 보낸다.
 */
export function decideRequest(
  projectId: string,
  proposal: RoleProposalPayload,
  decision: 'accept' | 'reject',
  edited?: RoleDraft,
  options?: ProposalDecisionOptions,
): IpcInvokeMap['project:role-proposal-decide']['request'] {
  const base: IpcInvokeMap['project:role-proposal-decide']['request'] = { projectId, proposalId: proposal.proposalId, decision };
  const feedback = typeof options?.feedback === 'string' ? options.feedback.trim() : '';
  return {
    ...base,
    ...(decision === 'accept' && edited ? { overrideRole: toSpec(edited, 'Body') } : {}),
    ...(options?.irreversibleAck === true ? { irreversibleAck: true } : {}),
    ...(feedback === '' ? {} : { feedback }),
  };
}

// --- TASK-179(DEC-107 · DEC-260): 조직 개편 제안 종류 ---

/** 개편 제안 종류 → 화면 태그 문구. */
export const RESTRUCTURE_KIND_LABEL: Readonly<Record<RestructureProposalKind, string>> = {
  create: '부서 신설',
  split: '세션 분리',
  'add-same': '같은 역할 추가',
  merge: '부서 통폐합',
  reassign: '재배치',
};

/** 기존 단건 부서 신설(create 또는 생략)이 아니면 조직 개편 제안이다. */
export function isRestructureProposal(proposal: Pick<RoleProposalPayload, 'kind'>): boolean {
  return proposal.kind !== undefined && proposal.kind !== 'create';
}

/** 개편 카드 상단 태그: `조직 개편 제안 · 세션 분리` 등. */
export function restructureKindTag(kind: RestructureProposalKind | undefined): string {
  return `조직 개편 제안 · ${RESTRUCTURE_KIND_LABEL[kind ?? 'split']}`;
}
