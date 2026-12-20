import { useEffect, useMemo, useState } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { ApprovalDecision } from '../../../../contracts/protocol-engine';
import type { GateChoice, GateOpenedPayload, ModelSwitchStatePayload, PersonalPlansConfig, ProjectSummary, RemoteApprovalSettings, RoleFailoverStatePayload, RoleProposalPayload } from '../../../../contracts/ipc-channels';
import type { DispatchConfirmInput, DispatchConfirmResult, IssuedTask, StudioSession } from '../../data/useStudio';
import type { ChatView } from '../../logic/chat-stream';
import { sanitizeDisplayText } from '../../logic/readable';
import { collectPendingConfirmations, type ApprovalCenterFilter } from '../../logic/office-confirm-board';
import { taskWithTitle } from '../../logic/task-lifecycle';
import type { DispatchRole } from '../../logic/dispatch';
import { DispatchConfirmCard } from '../shell/DispatchConfirmCard';
import { RoleProposalCard, type DecideProposal } from '../project/RoleProposalCard';
import { CLI_LABEL } from '../../data/bridge';
import { DirectChoiceCard } from '../session/DirectChoiceCard';
import type { RoleRetirement } from '../../logic/role-retire';
import { remoteApprovalBadgeVisible } from '../../logic/remote-approval';
import type { SessionState } from '../../../../contracts/hub-events';
import { countBusySessions } from '../../logic/failover-candidates';

export type { ApprovalCenterFilter } from '../../logic/office-confirm-board';

interface Props {
  readonly initialFilter?: ApprovalCenterFilter;
  readonly remoteApproval?: RemoteApprovalSettings;
  readonly project: ProjectSummary;
  readonly sessions: readonly StudioSession[];
  readonly chats: Readonly<Record<string, ChatView>>;
  /** TASK-202(DEC-299): 세션 상태(작업 중 수 계산용). 없으면 chats의 state로 계산한다. */
  readonly states?: Readonly<Record<string, SessionState | undefined>>;
  readonly gates: readonly GateOpenedPayload[];
  readonly switches: readonly ModelSwitchStatePayload[];
  readonly issued: readonly IssuedTask[];
  /** taskId → 지시서 한 줄 요약(DEC-230). 게이트 카드의 작업 표시에 `TASK-NNN · 요약`으로 쓴다. */
  readonly taskTitles?: Readonly<Record<string, string>>;
  readonly roleProposals: readonly RoleProposalPayload[];
  readonly roleFailovers: Readonly<Record<string, RoleFailoverStatePayload>>;
  readonly retirements: readonly RoleRetirement[];
  readonly roles: readonly DispatchRole[];
  readonly plans: PersonalPlansConfig;
  readonly conditions: Readonly<Record<CliId, 'fresh' | 'tired' | 'overheated' | 'exhausted'>>;
  readonly quota: import('../../logic/quota').QuotaSnapshots | null;
  readonly allowAutoHighCost: boolean;
  readonly estop: boolean;
  readonly onEstop: (active: boolean) => void;
  readonly onDecideApproval: (key: string, approvalId: string, decision: ApprovalDecision) => void;
  readonly onSendChoice: (key: string, value: string) => void;
  readonly onDecideGate: (gateId: string, choice: GateChoice) => void;
  readonly onDecideSwitch: (switchId: string, approve: boolean) => void;
  readonly onSelectSession: (key: string) => void;
  readonly onTriggerRoleFailover: (key: string) => void;
  readonly onReturnOriginalRole: (key: string) => void;
  readonly roleFailoverBusy: Readonly<Record<string, boolean>>;
  readonly onDispatchConfirm: (input: DispatchConfirmInput) => Promise<DispatchConfirmResult>;
  readonly onDismissIssued: (taskId: string) => void;
  readonly onDecideProposal: DecideProposal;
  readonly onCancelRetirement: (retireId: string) => void;
  readonly onRetryRetirementDelete: (retireId: string) => void;
}

/** 권한대행 상태 → 한국어 라벨(영문 상태값 노출 금지). */
const FAILOVER_STATUS_LABEL: Readonly<Partial<Record<string, string>>> = {
  'takeover-pending': '취임 확인',
  acting: '대행 중',
  'return-pending': '복귀 대기',
};

export function approvalCenterCounts(props: Pick<Props, 'sessions' | 'chats' | 'gates' | 'switches' | 'issued' | 'roleProposals' | 'roleFailovers' | 'retirements'>) {
  return countPendingConfirmations(collectPendingConfirmations(props));
}

function countPendingConfirmations(pending: ReturnType<typeof collectPendingConfirmations>) {
  const { tools, choices, gates, switches, takeovers } = pending;
  const work = takeovers.length + pending.issued.length + pending.proposals.length + pending.retirements.length;
  return {
    tools: tools.length, choices: choices.length, gates: gates.length, switches: switches.length,
    takeovers: takeovers.length, work, total: tools.length + choices.length + gates.length + switches.length + work,
  };
}

export function ApprovalCenterView(props: Props) {
  const initialFilter = props.initialFilter ?? 'all';
  const [filter, setFilter] = useState(initialFilter);
  useEffect(() => setFilter(initialFilter), [initialFilter]);
  const pending = useMemo(() => collectPendingConfirmations(props), [props]);
  const counts = countPendingConfirmations(pending);
  const { tools: openApprovals, choices, switches: pendingSwitches, retirements } = pending;
  const show = (group: ApprovalCenterFilter) => filter === 'all' || filter === group;
  const activeRoleFailovers = Object.values(props.roleFailovers).filter((state) => state.status !== 'normal');
  // TASK-202(DEC-299): Studio와 같은 규칙(isWorking: BUSY·AWAITING_USER_TUI, 상태 미확인 제외)으로 작업 중 세션 수를 센다.
  const busyStates: Readonly<Record<string, SessionState | undefined>> = props.states
    ?? Object.fromEntries(props.sessions.map((s) => [s.key, (props.chats[s.key]?.state ?? undefined) as SessionState | undefined]));
  const busyCount = countBusySessions(props.sessions, busyStates);

  return (
    <div className="page approval-center" aria-label="통합 컨펌함">
      <div className="row-between">
        <div>
          <h2 className="page-title">✅ 통합 컨펌함 <span className="pill tone-warn">{counts.total}</span></h2>
          <p className="small secondary">모든 역할의 도구 승인, 직보 선택, 민감 게이트, 권한대행·작업 배정·부서 개편/해체를 한 곳에서 처리합니다.</p>
        </div>
        <button type="button" className={`btn btn-danger btn-sm${props.estop ? ' on' : ''}`} aria-pressed={props.estop} onClick={() => props.onEstop(!props.estop)}>
          {props.estop ? '긴급 정지 해제' : '긴급 정지'}
        </button>
      </div>
      <div className="seg approval-filters" role="group" aria-label="컨펌 항목 필터">
        {([
          ['all', `전체 (${counts.total})`],
          ['tools', `도구 승인 (${counts.tools})`],
          ['choices', `직보·선택 (${counts.choices})`],
          ['gates', `게이트·모델 (${counts.gates + counts.switches})`],
          ['work', `대행·배정·부서 (${counts.work})`],
        ] as const).map(([id, label]) => (
          <button key={id} type="button" className={filter === id ? 'active' : ''} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>

      {show('tools') && openApprovals.length > 0 && (
        <section className="approval-center-section">
          <h3>도구·명령 승인</h3>
          {openApprovals.map(({ session, approval }) => (
            <article className="card warn approval-center-item" key={`${session.key}:${approval.approvalId}`}>
              <strong>{session.role.dept} · {CLI_LABEL[session.role.cli]} · {sanitizeDisplayText(approval.title, 120)}</strong>
              {props.remoteApproval && remoteApprovalBadgeVisible(props.remoteApproval, approval.approvalKind) && (
                <span className="pill tone-accent remote-approval-badge">
                  원격 승인 설정됨 · {props.remoteApproval.autoRejectMinutes}분 안에 응답이 없으면 자동 거절
                </span>
              )}
              <p className="small secondary">{sanitizeDisplayText(approval.detail, 800)}</p>
              {approval.changes.length > 0 && (
                <ul className="evidence" aria-label="변경 경로">
                  {approval.changes.map((change, index) => <li key={`${change.path}:${index}`}><code>{sanitizeDisplayText(change.path, 300)}</code></li>)}
                </ul>
              )}
              <div className="row">
                <button type="button" className="btn btn-sm btn-accent" onClick={() => props.onDecideApproval(session.key, approval.approvalId, 'allow-once')}>이번만 허용</button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => props.onDecideApproval(session.key, approval.approvalId, 'deny')}>거부</button>
                <button type="button" className="btn btn-sm" onClick={() => props.onSelectSession(session.key)}>채팅창 보기 →</button>
              </div>
            </article>
          ))}
        </section>
      )}

      {show('choices') && choices.length > 0 && (
        <section className="approval-center-section">
          <h3>직보 선택지</h3>
          {choices.map(({ session, turnId, choice }) => (
            <article className="card approval-center-item" key={`${session.key}:${turnId}`}>
              <strong>{session.role.dept} · {choice.title}</strong>
              {choice.summary && <p className="small secondary">{choice.summary}</p>}
              <DirectChoiceCard choice={choice} onSend={(value) => props.onSendChoice(session.key, value)} />
              <div className="row-wrap">
                <button type="button" className="btn btn-sm" onClick={() => props.onSelectSession(session.key)}>채팅창 보기 →</button>
              </div>
            </article>
          ))}
        </section>
      )}

      {show('gates') && (props.gates.length > 0 || pendingSwitches.length > 0) && (
        <section className="approval-center-section">
          <h3>민감 게이트 · 초고비용 승격</h3>
          {props.gates.map((gate) => (
            <article className="card warn approval-center-item" key={gate.gateId}>
              <strong>{gate.ruleId} · {sanitizeDisplayText(gate.taskId ? taskWithTitle(gate.taskId, props.taskTitles?.[gate.taskId]) : '작업 미지정', 160)}</strong>
              {gate.evidence.map((evidence, index) => <p className="small secondary" key={index}>{sanitizeDisplayText(evidence, 600)}</p>)}
              <div className="row">
                {(['send', 'hold', 'manual'] as const).map((choice) => (
                  <button key={choice} type="button" className="btn btn-sm" disabled={choice === 'send' && (gate.proposedInput === null || props.estop)} onClick={() => props.onDecideGate(gate.gateId, choice)}>
                    {choice === 'send' ? '전송 승인' : choice === 'hold' ? '보류 유지' : '직접 처리'}
                  </button>
                ))}
              </div>
            </article>
          ))}
          {pendingSwitches.map((item) => (
            <article className="card warn approval-center-item" key={item.switchId}>
              <strong>G-19 · 초고비용 모델 승격</strong>
              <p className="small secondary">{item.from.model} → {item.to.model} · 세션 {item.sessionId}</p>
              <div className="row">
                <button type="button" className="btn btn-sm btn-danger" onClick={() => props.onDecideSwitch(item.switchId, false)}>거절</button>
                <button type="button" className="btn btn-sm btn-accent" onClick={() => props.onDecideSwitch(item.switchId, true)}>승격 승인</button>
              </div>
            </article>
          ))}
        </section>
      )}

      {show('work') && (
        <section className="approval-center-section">
          <h3>권한대행 · 배정 · 부서 제안/해체</h3>
          {activeRoleFailovers.map((state) => (
            <article className="card approval-center-item" key={state.roleKey}>
              <strong>{state.scope} · {props.roles.find((role) => role.key === state.roleKey)?.dept ?? state.scope} · {FAILOVER_STATUS_LABEL[state.status] ?? '진행 중'}</strong>
              <span className="small secondary">{CLI_LABEL[state.originalCli]} → {state.actingCli ? CLI_LABEL[state.actingCli] : '후보 없음'}{state.actingModel ? ` · ${state.actingModel.model}` : ''}</span>
              {state.status === 'takeover-pending' && <button type="button" className="btn btn-sm btn-accent" disabled={props.roleFailoverBusy[state.roleKey]} onClick={() => props.onTriggerRoleFailover(state.roleKey)}>권한대행 시작</button>}
              {state.status === 'acting' && <button type="button" className="btn btn-sm" disabled={props.roleFailoverBusy[state.roleKey]} onClick={() => props.onReturnOriginalRole(state.roleKey)}>원래 AI로 복귀</button>}
            </article>
          ))}
          {retirements.map((request) => (
            <article className="card warn approval-center-item" key={`retire:${request.retireId}`}>
              <strong>{sanitizeDisplayText(request.role.dept, 80)} · {CLI_LABEL[request.role.cli]} · 부서 해체</strong>
              <p className="small secondary">
                {request.phase === 'reporting' ? 'Body 해체 보고서 작성 중' :
                  request.phase === 'fallback-pending' ? '자동 요약을 확인해야 합니다' :
                    request.phase === 'awaiting-head' ? 'Head 컨펌 대기' :
                      request.phase === 'waiting-idle' ? 'Head 승인 완료 · Body 작업 종료 대기' :
                        request.phase === 'removing' ? '승인된 부서 삭제 중' :
                          `삭제 실패: ${sanitizeDisplayText(request.error ?? '사유 미상', 300)}`}
              </p>
              <div className="row">
                {request.phase === 'failed' ? (
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => props.onRetryRetirementDelete(request.retireId)}>다시 삭제</button>
                ) : request.phase !== 'removing' ? (
                  <button type="button" className="btn btn-sm" onClick={() => props.onCancelRetirement(request.retireId)}>해체 취소</button>
                ) : null}
                <button type="button" className="btn btn-sm" onClick={() => props.onSelectSession(request.roleKey)}>채팅창 보기 →</button>
              </div>
            </article>
          ))}
          {props.issued.map((task) => (
            <DispatchConfirmCard
              key={task.taskId}
              task={task}
              roles={props.roles}
              plans={props.plans}
              conditions={props.conditions}
              quota={props.quota}
              allowAutoHighCost={props.allowAutoHighCost}
              onConfirm={props.onDispatchConfirm}
              onDismiss={() => props.onDismissIssued(task.taskId)}
            />
          ))}
          {props.roleProposals.length > 0 && (
            <RoleProposalCard proposals={props.roleProposals} roles={props.project.roles} plans={props.plans} onDecide={props.onDecideProposal} busyCount={busyCount} />
          )}
        </section>
      )}
      {counts.total === 0 && activeRoleFailovers.length === 0 && <div className="empty">기다리는 컨펌 항목이 없습니다.</div>}
    </div>
  );
}
