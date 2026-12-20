/**
 * 부서 저장·제안 결정·조직 개편 적용 IPC 호출(DEC-45 · TASK-179 DEC-107). 사용자 클릭 처리에서만 부른다(C-02 보안 규칙 2).
 * ipc가 null이면 데모 모드: 메모리의 프로젝트만 바꿔 돌려준다.
 */

import type { AiStroIpcBridge, IpcInvokeMap, ProjectRoleSpec, ProjectSummary, RestructureStatePayload, RoleProposalPayload } from '../../../contracts/ipc-channels';
import { decideRequest, pendingProposals, type ProposalDecisionOptions, type RoleDraft } from '../logic/roles';
import { errorText } from './bridge';

export interface RolesSaveResult {
  readonly ok: boolean;
  readonly project: ProjectSummary | null;
  readonly error: string | null;
}

export interface ProposalDecisionResult extends RolesSaveResult {
  /** 결정 뒤에도 남아 있어야 하는 pending 제안. 실패하면 그대로다. */
  readonly proposals: readonly RoleProposalPayload[];
}

export interface RestructureApplyResult {
  readonly ok: boolean;
  readonly state: RestructureStatePayload | null;
  readonly project: ProjectSummary | null;
  readonly error: string | null;
}

export async function saveRoles(ipc: AiStroIpcBridge | null, project: ProjectSummary, roles: readonly ProjectRoleSpec[]): Promise<RolesSaveResult> {
  if (ipc === null) return { ok: true, project: { ...project, roles }, error: null };
  try {
    const r = await ipc.invoke('project:roles-update', { projectId: project.id, roles });
    return { ok: r.ok, project: r.ok ? r.project : null, error: r.ok ? null : (r.error ?? '저장 거부') };
  } catch (e) {
    return { ok: false, project: null, error: errorText(e) };
  }
}

export async function decideProposal(
  ipc: AiStroIpcBridge | null,
  project: ProjectSummary,
  proposals: readonly RoleProposalPayload[],
  proposalId: string,
  decision: 'accept' | 'reject',
  edited?: RoleDraft,
  options?: ProposalDecisionOptions,
): Promise<ProposalDecisionResult> {
  const target = proposals.find((p) => p.proposalId === proposalId);
  if (!target) return { ok: false, project: null, proposals, error: '제안을 찾을 수 없습니다.' };
  const request = decideRequest(project.id, target, decision, edited, options);
  const rest = proposals.filter((p) => p.proposalId !== proposalId);
  if (ipc === null) {
    const added = decision === 'accept'
      ? { ...project, roles: request.overrideRole ? [...project.roles, request.overrideRole] : [...project.roles, { ...target.role, rank: 'Body' as const }] }
      : null;
    return { ok: true, project: added, proposals: rest, error: null };
  }
  try {
    const r = await ipc.invoke('project:role-proposal-decide', request);
    if (!r.ok) return { ok: false, project: null, proposals, error: r.error ?? '결정 거부' };
    return { ok: true, project: r.project, proposals: pendingProposals(r.proposals).filter((p) => p.proposalId !== proposalId), error: null };
  } catch (e) {
    return { ok: false, project: null, proposals, error: errorText(e) };
  }
}

/**
 * TASK-179(DEC-107 · DEC-260): 조직 개편 예약(`schedule`) · 지금 적용(`apply-now`) · 예약 취소(`cancel`).
 * 사용자의 명시적 버튼 클릭에서만 호출한다(C-02 보안 규칙 2 — 자동 호출 금지).
 */
export async function applyRestructure(
  ipc: AiStroIpcBridge | null,
  request: IpcInvokeMap['project:restructure-apply']['request'],
): Promise<RestructureApplyResult> {
  if (ipc === null) {
    const phase: RestructureStatePayload['phase'] = request.action === 'cancel'
      ? 'idle'
      : request.action === 'schedule' ? 'scheduled' : 'completed';
    return {
      ok: true,
      state: {
        projectId: request.projectId,
        phase,
        proposalId: request.proposalId ?? null,
        summary: phase === 'scheduled' ? '예약됨' : phase === 'completed' ? '개편 완료' : '',
        frozen: false,
        updatedAt: new Date().toISOString(),
        error: null,
      },
      project: null,
      error: null,
    };
  }
  try {
    const r = await ipc.invoke('project:restructure-apply', request);
    return { ok: r.ok, state: r.state ?? null, project: r.project, error: r.ok ? null : (r.error ?? '조직 개편 요청 거부') };
  } catch (e) {
    return { ok: false, state: null, project: null, error: errorText(e) };
  }
}
