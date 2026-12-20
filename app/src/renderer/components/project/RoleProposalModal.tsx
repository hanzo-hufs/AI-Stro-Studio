/**
 * TASK-309(DEC-477 · Q-300): 조직 개편·부서 신설 제안을 중앙 팝업으로 보여 사용자가 놓치지 않게 한다.
 * 본문은 기존 RoleProposalCard(inModal)를 그대로 쓴다. 자동 수락은 없다.
 * 닫기([나중에 결정] · Esc · 배경 클릭)는 개편 실행 중(phase === 'running')에는 막는다.
 */

import { useEffect } from 'react';
import type { PersonalPlansConfig, ProjectRoleSpec, RestructureStatePayload, RoleProposalPayload } from '../../../../contracts/ipc-channels';
import { isRestructureProposal } from '../../logic/roles';
import { RoleProposalCard, type DecideProposal, type RestructureApplyInput } from './RoleProposalCard';

interface Props {
  readonly proposals: readonly RoleProposalPayload[];
  readonly roles: readonly ProjectRoleSpec[];
  readonly plans: PersonalPlansConfig;
  readonly onDecide: DecideProposal;
  readonly onRestructure?: (input: RestructureApplyInput) => Promise<string | null>;
  readonly restructureState?: RestructureStatePayload | null;
  readonly busyCount?: number;
  /** [나중에 결정] · Esc · 배경 클릭. 호출 측이 현재 제안 ID를 "내림" 목록에 넣는다. */
  readonly onClose: () => void;
}

export const PROPOSAL_MODAL_HINT = "지금 승인하기 어렵다면 팝업을 내려 두세요. 우측 인스펙터와 좌측 '제안 N' 버튼에서 언제든 다시 열 수 있습니다.";

/** 현재 제안 중 사용자가 아직 팝업으로 내리지 않은 새 proposalId가 1건 이상인가(Q-300:1안). */
export function hasUnseenProposal(proposals: readonly Pick<RoleProposalPayload, 'proposalId'>[], dismissedIds: ReadonlySet<string>): boolean {
  return proposals.some((p) => !dismissedIds.has(p.proposalId));
}

export function RoleProposalModal({ proposals, roles, plans, onDecide, onRestructure, restructureState = null, busyCount = 0, onClose }: Props) {
  const closeBlocked = restructureState?.phase === 'running';

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || closeBlocked) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeBlocked, onClose]);

  if (proposals.length === 0) return null;
  const onlyCreate = proposals.every((p) => !isRestructureProposal(p));
  const title = onlyCreate ? '부서 신설 제안 확인' : '조직 개편 제안 확인';

  return (
    <div
      className="setup-backdrop org-proposal-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !closeBlocked) onClose();
      }}
    >
      <section className="panel org-proposal-modal" role="dialog" aria-modal="true" aria-label="조직 개편 · 부서 제안 확인">
        <div className="panel-head">
          <strong>{title}</strong>
          <span className="pill tone-warn">{proposals.length}</span>
          <button type="button" className="btn btn-sm org-proposal-modal-close" disabled={closeBlocked} onClick={onClose}>
            나중에 결정 ×
          </button>
        </div>
        <div className="panel-body org-proposal-modal-body">
          <RoleProposalCard
            proposals={proposals}
            roles={roles}
            plans={plans}
            onDecide={onDecide}
            onRestructure={onRestructure}
            restructureState={restructureState}
            busyCount={busyCount}
            inModal
          />
        </div>
        <p className="small secondary org-proposal-modal-hint">{PROPOSAL_MODAL_HINT}</p>
      </section>
    </div>
  );
}
