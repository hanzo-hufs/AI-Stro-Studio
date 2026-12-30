/**
 * Head가 낸 부서 제안 컨펌 카드(DEC-45) · 조직 개편 카드(DEC-107 · TASK-179 DEC-260).
 * 자동 수락은 없다: 사용자가 누른 버튼만 결정을 보낸다.
 * - 단건 부서 신설(!kind || kind === 'create'): 기존 카드 100% 유지(이름·AI·모델·추론 수준 편집 후 수락/거절).
 * - 조직 개편(split·add-same·merge·reassign): 전·후 조직도 비교 · 근거 지표 3칸 · 기대 효과/대가·위험/되돌릴 수 없는 부분(details open) ·
 *   신중 확인 체크박스(체크 전까지 [예약하고 승인]·[지금 적용] 비활성) · 사항별 피드백 · 예약/지금 적용/거절.
 */

import { useState } from 'react';
import type { PersonalPlansConfig, ProjectRoleSpec, RestructureStatePayload, RoleProposalPayload } from '../../../../contracts/ipc-channels';
import { isRestructureProposal, restructureKindTag, validateRole, type ProposalDecisionOptions, type RoleDraft } from '../../logic/roles';
import { pctClass } from '../../logic/gauge';
import { sanitizeDisplayText } from '../../logic/readable';
import { RoleFields } from './RoleFields';

export type DecideProposal = (proposalId: string, decision: 'accept' | 'reject', edited?: RoleDraft, options?: ProposalDecisionOptions) => Promise<string | null>;

export interface RestructureApplyInput {
  readonly action: 'schedule' | 'apply-now' | 'cancel';
  readonly proposalId?: string;
  readonly roles?: readonly ProjectRoleSpec[];
  readonly irreversibleAck?: boolean;
  readonly feedback?: string;
}

interface Props {
  readonly proposals: readonly RoleProposalPayload[];
  readonly roles: readonly ProjectRoleSpec[];
  readonly plans: PersonalPlansConfig;
  readonly onDecide: DecideProposal;
  /** TASK-179(DEC-107 · DEC-260): 사용자 클릭 전용 조직 개편 예약·즉시 실행·취소. */
  readonly onRestructure?: (input: RestructureApplyInput) => Promise<string | null>;
  /** TASK-179: 승인 이후 상태 줄(예약됨·실행 중·완료·실패). */
  readonly restructureState?: RestructureStatePayload | null;
  /** TASK-193(DEC-271): 현재 진행 중인 작업 수. 1 이상이면 [지금 적용]에 인라인 2차 확인을 둔다(미지정=0, 기존 동작). */
  readonly busyCount?: number;
  /** TASK-309: 인스펙터에서 중앙 팝업을 다시 연다. inModal이 아닐 때만 [팝업으로 크게 보기]를 표시한다. */
  readonly onOpenModal?: () => void;
  /** TASK-309: RoleProposalModal 본문 렌더링 중임(팝업 재호출 버튼 숨김). */
  readonly inModal?: boolean;
}

const CONFIRM_TEXT = '위 내용을 모두 읽었고, 되돌릴 수 없는 부분을 이해했습니다.';

/** busyCount 정규화: 유한한 0 이상의 정수만 인정한다(미지정·NaN·음수는 0). */
export function normalizeBusyCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** [지금 적용] 클릭 처리: 진행 중 작업이 있으면 2차 확인을 거치고, 없으면 바로 적용한다. */
export function applyNowStep(busyCount: number | undefined): 'confirm' | 'apply' {
  return normalizeBusyCount(busyCount) > 0 ? 'confirm' : 'apply';
}

/** 진행 중 작업이 있을 때 [지금 적용] 아래에 뜨는 인라인 2차 확인 영역. */
export function ApplyNowConfirm({ busyCount, disabled, onConfirm, onCancel }: {
  readonly busyCount: number;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <div className="org-apply-confirm" role="alertdialog" aria-label="지금 적용 확인">
      <p className="org-apply-confirm-text">진행 중인 작업 {busyCount}건의 세션이 즉시 종료됩니다. 정말 지금 적용할까요?</p>
      <div className="org-apply-confirm-actions">
        <button type="button" className="btn btn-sm" disabled={disabled} onClick={onConfirm}>
          예, 지금 적용
        </button>
        <button type="button" className="btn btn-sm" disabled={disabled} onClick={onCancel}>
          취소
        </button>
      </div>
    </div>
  );
}

function roleKey(r: ProjectRoleSpec): string {
  return `${r.rank}\u0000${r.dept}\u0000${r.cli}`;
}

/** TASK-186(TASK-184 HIGH-1): 제안 당시 beforeRoles와 살아있는 roles의 구성 비교 키(rank·dept·cli·model·effort·scope·group). */
function roleConfigSignature(roles: readonly ProjectRoleSpec[]): string {
  return roles
    .map((r) => [r.rank, r.dept.trim(), r.cli, r.model.trim(), r.effort.trim(), (r.scope ?? '').trim(), (r.group ?? '').trim()].join('\u0001'))
    .join('\u0002');
}

/** 제안 이후 조직도가 바뀌었는가 — proposal.beforeRoles가 있고 살아있는 roles와 구성이 다르면 true. */
export function isRestructureRoleDrift(proposal: Pick<RoleProposalPayload, 'beforeRoles'>, liveRoles: readonly ProjectRoleSpec[]): boolean {
  if (!proposal.beforeRoles || proposal.beforeRoles.length === 0) return false;
  // 살아있는 roles가 비어 있으면(호출부 미제공) 표시는 beforeRoles 폴백이므로 드리프트로 보지 않는다.
  if (liveRoles.length === 0) return false;
  return roleConfigSignature(proposal.beforeRoles) !== roleConfigSignature(liveRoles);
}

function RestructureStatusLine({ state, onCancel, busy }: { readonly state: RestructureStatePayload; readonly onCancel?: () => void; readonly busy: boolean }) {
  if (state.phase === 'idle') return null;
  if (state.phase === 'scheduled') {
    return (
      <div className="org-status-line is-scheduled" role="status">
        <span className="org-status-dot" aria-hidden />
        <strong>예약됨</strong>
        <span className="org-status-text">{sanitizeDisplayText(state.summary || '예약된 개편이 대기 중입니다.', 200)}</span>
        {onCancel && (
          <button type="button" className="btn btn-sm org-status-action" disabled={busy} onClick={onCancel}>
            예약 취소
          </button>
        )}
      </div>
    );
  }
  if (state.phase === 'running') {
    const current = state.step?.current ?? 0;
    const total = state.step?.total ?? 0;
    return (
      <div className="org-status-line is-running" role="status" aria-label="조직 개편 진행 중">
        <span className="org-status-dot is-running" aria-hidden />
        <strong>실행 중</strong>
        <span className="org-status-text">{sanitizeDisplayText(state.step?.label || state.summary || '조직 개편을 실행하고 있습니다.', 200)}</span>
        {total > 0 && (
          <>
            <span className="org-status-bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.max(0, Math.min(total, current))}>
              <span className={`org-status-bar-fill ${pctClass(total > 0 ? (current / total) * 100 : 0)}`} />
            </span>
            <span className="org-status-step mono">{current}/{total}단계</span>
          </>
        )}
      </div>
    );
  }
  if (state.phase === 'completed') {
    return (
      <div className="org-status-line is-completed" role="status">
        <span className="org-status-dot is-done" aria-hidden />
        <strong>완료</strong>
        <span className="org-status-text">{sanitizeDisplayText(state.summary || '조직 개편을 마쳤습니다.', 200)}</span>
      </div>
    );
  }
  return (
    <div className="org-status-line is-failed" role="alert">
      <span className="org-status-dot is-err" aria-hidden />
      <strong>실패</strong>
      <span className="org-status-text">{sanitizeDisplayText(state.error || state.summary || '조직 개편 실행에 실패했습니다.', 300)}</span>
    </div>
  );
}

function RestructureCard({ proposal, roles, plans, onDecide, onRestructure, restructureState, busyCount }: {
  readonly proposal: RoleProposalPayload;
  readonly roles: readonly ProjectRoleSpec[];
  readonly plans: PersonalPlansConfig;
  readonly onDecide: DecideProposal;
  readonly onRestructure?: Props['onRestructure'];
  readonly restructureState?: RestructureStatePayload | null;
  readonly busyCount?: number;
}) {
  const busyN = normalizeBusyCount(busyCount);
  const isScheduled =
    restructureState?.phase === 'scheduled' &&
    (!restructureState.proposalId || restructureState.proposalId === proposal.proposalId);
  const scheduledSig = isScheduled ? `${proposal.proposalId}:${restructureState.updatedAt ?? ''}` : null;
  const [revealed, setRevealed] = useState(false);
  const [prevScheduledSig, setPrevScheduledSig] = useState<string | null>(scheduledSig);
  if (prevScheduledSig !== scheduledSig) {
    setPrevScheduledSig(scheduledSig);
    if (revealed) setRevealed(false);
  }
  const [confirmingNow, setConfirmingNow] = useState(false);
  const [ack, setAck] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentNote, setSentNote] = useState<string | null>(null);

  // TASK-186(TASK-184 HIGH-1): "현재" 열은 살아있는 roles를 표시한다(비어 있으면 proposal.beforeRoles 폴백).
  // 제안 당시 beforeRoles와 살아있는 roles가 다르면 드리프트 경고를 띄운다.
  const before = roles.length > 0 ? roles : (proposal.beforeRoles ?? []);
  const after = proposal.afterRoles ?? [];
  const drifted = isRestructureRoleDrift(proposal, roles);
  const beforeKeys = new Set(before.map(roleKey));
  const afterKeys = new Set(after.map(roleKey));
  const metrics = (proposal.metrics ?? []).slice(0, 3);
  const mcpServerIds = (proposal.mcpServerIds ?? [])
    .map((id) => sanitizeDisplayText(id, 80).trim())
    .filter((id) => id !== '');
  const tag = restructureKindTag(proposal.kind);
  const title = proposal.title?.trim() || `${proposal.role.dept} 조직 개편`;
  const feedbackText = feedback.trim();

  const runAction = async (action: 'schedule' | 'apply-now') => {
    if (!ack || busy) return;
    setConfirmingNow(false);
    setBusy(true);
    setError(null);
    // 사용자 클릭에서만: 개편 엔진(onRestructure)이 있으면 project:restructure-apply 한 번으로
    // 스냅샷·동결/예약·제안 accepted 기록을 원자적으로 처리한다(onDecide를 먼저 부르면 이미 accepted 되어 예약·적용이 거부됨).
    const failure = onRestructure
      ? await onRestructure({
          action,
          proposalId: proposal.proposalId,
          ...(proposal.afterRoles && proposal.afterRoles.length > 0 ? { roles: proposal.afterRoles } : {}),
          irreversibleAck: true,
          ...(feedbackText === '' ? {} : { feedback: feedbackText }),
        })
      : await onDecide(proposal.proposalId, 'accept', undefined, { irreversibleAck: true, ...(feedbackText === '' ? {} : { feedback: feedbackText }) });
    if (failure !== null) {
      setBusy(false);
      setError(failure);
      return;
    }
    setBusy(false);
    setSentNote(action === 'schedule' ? '예약하고 승인했습니다.' : '지금 적용했습니다.');
  };

  // TASK-193(DEC-271): 진행 중 작업이 있으면 [지금 적용]은 즉시 호출하지 않고 2차 확인을 먼저 연다.
  const requestApplyNow = () => {
    if (!ack || busy) return;
    if (applyNowStep(busyN) === 'confirm') {
      setConfirmingNow(true);
      return;
    }
    void runAction('apply-now');
  };

  const reject = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const failure = await onDecide(proposal.proposalId, 'reject', undefined, feedbackText === '' ? undefined : { feedback: feedbackText });
    setBusy(false);
    setError(failure);
  };

  const cancelSchedule = async () => {
    if (busy || !onRestructure) return;
    setBusy(true);
    setError(null);
    const failure = await onRestructure({ action: 'cancel', proposalId: proposal.proposalId });
    setBusy(false);
    setError(failure);
  };

  const blurred = isScheduled && !revealed;
  const scheduledSummaryText = isScheduled
    ? sanitizeDisplayText(restructureState.summary || '예약된 개편이 대기 중입니다.', 200)
    : '';

  return (
    <div
      className={`card proposal-card org-restructure-card${blurred ? ' is-scheduled-blurred' : ''}`}
      data-proposal-kind={proposal.kind}
      data-scheduled-blurred={blurred ? 'true' : 'false'}
    >
      {isScheduled && revealed && (
        <div className="org-scheduled-reveal-bar" data-testid="org-scheduled-reveal-bar">
          <span className="small secondary">예약 대기 중인 제안서를 열람하고 있습니다.</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => setRevealed(false)}
          >
            예약 안내로 접기
          </button>
        </div>
      )}

      <div
        className={`org-restructure-body${blurred ? ' is-blurred' : ''}`}
        aria-hidden={blurred ? true : undefined}
        inert={blurred}
        data-testid="org-restructure-body"
      >
        <div className="org-tag">{tag}</div>
        {drifted && (
          <p className="org-drift-warning small" role="alert">
            제안 이후 조직도가 변경되었습니다 — 최신 구성으로 개편안을 다시 제안받으세요.
          </p>
        )}
        <h3 className="org-title">{sanitizeDisplayText(title, 160)}</h3>
        <p className="small secondary org-reason">{sanitizeDisplayText(proposal.reason, 600)}</p>

        {(before.length > 0 || after.length > 0) && (
          <div className="org-ba" aria-label="전·후 조직도 비교">
            <div className="org-ba-col org-ba-before">
              <strong className="org-ba-head">현재</strong>
              {before.map((r, i) => (
                <div key={`${roleKey(r)}:${i}`} className={`org-ba-row${afterKeys.has(roleKey(r)) ? '' : ' is-gone'}`}>
                  {r.dept} · {r.cli}
                </div>
              ))}
            </div>
            <div className="org-ba-arrow" aria-hidden>→</div>
            <div className="org-ba-col org-ba-after">
              <strong className="org-ba-head">개편 후</strong>
              {after.map((r, i) => (
                <div key={`${roleKey(r)}:${i}`} className={`org-ba-row${beforeKeys.has(roleKey(r)) ? '' : ' is-new'}`}>
                  {r.dept} · {r.cli}{beforeKeys.has(roleKey(r)) ? '' : ' (신설)'}
                </div>
              ))}
            </div>
          </div>
        )}

        {mcpServerIds.length > 0 && (
          <div className="v18-mcp-section" aria-label="연결 예정 MCP">
            <div className="v18-mcp-section-head">
              <strong className="small">연결 예정 MCP</strong>
              <span className="v18-mcp-section-count">{mcpServerIds.length}</span>
            </div>
            <div className="v18-mcp-dept-badges">
              {mcpServerIds.map((serverId, i) => (
                <span key={`${serverId}:${i}`} className="pill">
                  {serverId}
                </span>
              ))}
            </div>
            <p className="small secondary">승인 시 해당 MCP가 전역 설정에서 활성화됩니다.</p>
          </div>
        )}

        {metrics.length > 0 && (
          <div className="org-metrics" aria-label="근거 지표">
            {metrics.map((m, i) => (
              <div className={`org-metric${m.tone && m.tone !== 'neutral' ? ` tone-${m.tone}` : ''}`} key={i}>
                <b>{sanitizeDisplayText(m.value, 60)}</b>
                <span>{sanitizeDisplayText(m.label, 120)}</span>
              </div>
            ))}
          </div>
        )}

        <details className="org-details" open>
          <summary>기대 효과</summary>
          <ul>
            {(proposal.effects && proposal.effects.length > 0 ? proposal.effects : ['기대 효과가 아직 작성되지 않았습니다.']).map((line, i) => (
              <li key={i}>{sanitizeDisplayText(line, 400)}</li>
            ))}
          </ul>
        </details>
        <details className="org-details" open>
          <summary>대가·위험</summary>
          <ul>
            {(proposal.tradeoffs && proposal.tradeoffs.length > 0 ? proposal.tradeoffs : ['대가·위험이 아직 작성되지 않았습니다.']).map((line, i) => (
              <li key={i}>{sanitizeDisplayText(line, 400)}</li>
            ))}
          </ul>
        </details>
        <details className="org-details org-irrev" open>
          <summary>되돌릴 수 없는 부분 · 신중히 결정하세요</summary>
          <ul>
            <li>{sanitizeDisplayText(proposal.irreversibleNote?.trim() || '조직 개편은 되돌리기 기능이 없습니다. 되돌리려면 반대 개편안을 다시 요청해야 합니다.', 500)}</li>
          </ul>
        </details>

        <label className="org-confirm">
          <input type="checkbox" checked={ack} disabled={busy} onChange={(e) => {
            setAck(e.target.checked);
            // 신중 확인을 해제하면 열려 있던 [지금 적용] 2차 확인도 닫는다(오래된 확인 상태 방지).
            if (!e.target.checked) setConfirmingNow(false);
          }} />
          <span>{CONFIRM_TEXT}</span>
        </label>

        {feedbackOpen && (
          <div className="org-feedback">
            <label className="label" htmlFor={`feedback-${proposal.proposalId}`}>사항별 피드백</label>
            <textarea
              id={`feedback-${proposal.proposalId}`}
              className="textarea org-feedback-input"
              rows={3}
              maxLength={1000}
              value={feedback}
              disabled={busy}
              placeholder="예: UI 팀 이름을 '화면 개발팀'으로 하고 싶어요."
              onChange={(e) => setFeedback(e.target.value)}
            />
          </div>
        )}

        {(error ?? sentNote) !== null && (
          <p className={`small ${error !== null ? 'proposal-error' : 'secondary'}`} role={error !== null ? 'alert' : 'status'}>
            {error ?? sentNote}
          </p>
        )}

        {busyN > 0 && (
          <p className="org-busy-note small" role="status">
            현재 진행 중인 작업 {busyN}건이 있습니다 — 안전한 [예약하고 승인]을 권장합니다.
          </p>
        )}

        <div className="org-actions">
          <button type="button" className="btn btn-sm" disabled={busy} aria-expanded={feedbackOpen} onClick={() => setFeedbackOpen((v) => !v)}>
            사항별 피드백
          </button>
          <button type="button" className="btn btn-accent btn-sm" disabled={busy || !ack} onClick={() => void runAction('schedule')}>
            예약하고 승인
          </button>
          <button type="button" className={busyN > 0 ? 'btn btn-sm' : 'btn btn-accent btn-sm'} disabled={busy || !ack} onClick={requestApplyNow}>
            지금 적용
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void reject()}>
            거절
          </button>
        </div>

        {busyN > 0 && confirmingNow && ack && (
          <ApplyNowConfirm busyCount={busyN} disabled={busy || !ack} onConfirm={() => void runAction('apply-now')} onCancel={() => setConfirmingNow(false)} />
        )}

        {restructureState && restructureState.phase !== 'idle' && (
          <RestructureStatusLine state={restructureState} busy={busy} onCancel={onRestructure && restructureState.phase === 'scheduled' ? () => void cancelSchedule() : undefined} />
        )}
      </div>

      {blurred && (
        <div
          className="org-scheduled-overlay"
          role="region"
          aria-label="예약 중인 조직 개편 안내"
          data-testid="org-scheduled-overlay"
        >
          <div className="org-scheduled-overlay-card">
            <span className="pill tone-warn org-scheduled-overlay-badge">예약 대기 중</span>
            <p className="org-scheduled-overlay-title">
              예약 중인 작업입니다. 정정 사항이나 취소를 원하시나요?
            </p>
            <p className="small secondary org-scheduled-overlay-summary">
              {scheduledSummaryText}
            </p>
            {error !== null && (
              <p className="small proposal-error" role="alert">
                {error}
              </p>
            )}
            <div className="org-scheduled-overlay-actions">
              <button
                type="button"
                className="btn btn-accent btn-sm"
                disabled={busy}
                onClick={() => setRevealed(true)}
              >
                원래 제안서 보기
              </button>
              {onRestructure && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => void cancelSchedule()}
                >
                  예약 취소
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ProposalItem({ proposal, roles, plans, onDecide }: Omit<Props, 'proposals'> & { readonly proposal: RoleProposalPayload }) {
  const { dept, cli, model, effort, scope, group } = proposal.role;
  const [draft, setDraft] = useState<RoleDraft>({
    dept, cli, model, effort,
    ...(scope === undefined ? {} : { scope }),
    ...(group === undefined ? {} : { group }),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = validateRole(draft, roles, plans);

  const decide = async (decision: 'accept' | 'reject') => {
    setBusy(true);
    setError(null);
    const failure = await onDecide(proposal.proposalId, decision, decision === 'accept' ? draft : undefined);
    setBusy(false);
    setError(failure);
  };

  return (
    <div className="card proposal-card">
      <p className="small secondary">{proposal.reason}</p>
      <RoleFields draft={draft} plans={plans} currentModel={draft.cli === cli ? model : undefined} disabled={busy} onChange={setDraft} />
      {(error ?? invalid) && (
        <p className="small proposal-error" role="alert">
          {error ?? invalid}
        </p>
      )}
      <div className="row">
        <button type="button" className="btn btn-accent btn-sm" disabled={busy || invalid !== null} onClick={() => void decide('accept')}>
          부서 신설 수락
        </button>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void decide('reject')}>
          거절
        </button>
      </div>
    </div>
  );
}

export function RoleProposalCard({ proposals, roles, plans, onDecide, onRestructure, restructureState = null, busyCount = 0, onOpenModal, inModal = false }: Props) {
  if (proposals.length === 0) return null;
  const restructureMixed = proposals.some((p) => p.kind !== undefined && p.kind !== 'create');
  return (
    <section aria-label={restructureMixed ? '부서 신설 · 조직 개편 제안' : '새 부서 신설 제안'}>
      <div className="ins-head">
        <span>{restructureMixed ? '부서 신설 · 조직 개편 제안 (Head)' : '새 부서 신설 제안 (Head)'}</span>
        <span className="pill tone-warn">{proposals.length}</span>
        {!inModal && onOpenModal && (
          <button type="button" className="btn btn-sm org-proposal-open" onClick={onOpenModal}>
            팝업으로 크게 보기
          </button>
        )}
      </div>
      <div className="ins-list">
        {proposals.map((p) => (
          isRestructureProposal(p)
            ? <RestructureCard key={p.proposalId} proposal={p} roles={roles} plans={plans} onDecide={onDecide} onRestructure={onRestructure} restructureState={restructureState} busyCount={busyCount} />
            : <ProposalItem key={p.proposalId} proposal={p} roles={roles} plans={plans} onDecide={onDecide} />
        ))}
      </div>
    </section>
  );
}
