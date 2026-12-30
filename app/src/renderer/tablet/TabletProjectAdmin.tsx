/**
 * TASK-642 REQ-1: 태블릿에서 PC의 `ProjectWizard` · `SetupSessionView` · `OrgTab` · `RoleProposalCard`를
 * 원격 브리지로 그대로 쓰기 위한 배선. 화면 자체는 PC 컴포넌트이고, 여기는 오버레이와 IPC 연결만 둔다.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  AiStroIpcBridge, PersonalPlansConfig, ProjectSummary, RestructureStatePayload, RoleProposalPayload,
  SetupSessionActionRequest, SetupSessionStatePayload,
} from '../../../contracts/ipc-channels';
import { OrgTab } from '../components/project/OrgTab';
import { RoleProposalCard, type DecideProposal, type RestructureApplyInput } from '../components/project/RoleProposalCard';
import { SetupSessionView, type SetupTranscriptTurn } from '../components/setup/SetupSessionView';
import { applyRestructure, decideProposal } from '../data/roles';
import { errorText } from '../logic/error-text';
import type { RoleModelsByCli, SlotUse } from '../logic/roles';
import { registerAndroidBackHandler } from '../remote/android-back';
import '../styles/layout.css';
import '../styles/chat-extras.css';
import '../styles/org-restructure.css';
import '../styles/setup-session.css';
import '../styles/v18-mcp-org.css';
import '../styles/v201-beta-features.css';

/** 최근에 연 프로젝트의 상위 폴더를 집 PC 기본 프로젝트 폴더로 본다. 없으면 `undefined`(마법사 기본값). */
export function resolveRemoteBaseDir(projects: readonly ProjectSummary[]): string | undefined {
  const latest = [...projects].sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0];
  const parent = latest?.dirPath.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
  return parent && parent !== latest?.dirPath ? parent : undefined;
}

/** PC `Studio`와 같은 Set-UP 화면 표시 조건. */
export function isSetupSessionVisible(project: ProjectSummary | undefined, state: SetupSessionStatePayload | null): boolean {
  if (!project) return false;
  if (project.setupPending === true) return true;
  return state !== null && state.projectId === project.id
    && (state.active || state.phase === 'completed' || state.phase === 'aborted' || state.phase === 'error');
}

export interface TabletSetupSession {
  readonly state: SetupSessionStatePayload | null;
  readonly transcript: readonly SetupTranscriptTurn[];
  readonly run: (action: SetupSessionActionRequest) => Promise<boolean>;
  readonly dismiss: () => void;
}

/** PC `useStudio`의 Set-UP 세션 흐름(상태 조회 → 없으면 시작 → 푸시 구독 → 액션)을 원격 브리지로 수행한다. */
export function useTabletSetupSession({ ipc, project, online, readOnly, notify, onProjectUpdated }: {
  readonly ipc: AiStroIpcBridge;
  readonly project: ProjectSummary | undefined;
  readonly online: boolean;
  readonly readOnly: boolean;
  readonly notify: (message: string) => void;
  readonly onProjectUpdated: (project: ProjectSummary) => void;
}): TabletSetupSession {
  const [state, setState] = useState<SetupSessionStatePayload | null>(null);
  const [transcript, setTranscript] = useState<readonly SetupTranscriptTurn[]>([]);
  const projectId = project?.id;
  const setupPending = project?.setupPending === true;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const transcriptRef = useRef(transcript);
  transcriptRef.current = transcript;

  useEffect(() => {
    setState(null);
    setTranscript([]);
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    return ipc.on('setup-session:changed', (next) => {
      if (next.projectId === projectId) setState(next);
    });
  }, [ipc, projectId]);

  useEffect(() => {
    if (!projectId || !setupPending || !online) return;
    let alive = true;
    void (async () => {
      try {
        const current = await ipc.invoke('setup-session:state', { projectId });
        if (!alive) return;
        if (current.state !== null) {
          setState(current.state);
          return;
        }
        if (readOnly) return;
        const started = await ipc.invoke('setup-session:action', { projectId, action: { type: 'start' } });
        if (!alive) return;
        if (started.state !== null) setState(started.state);
        else if (!started.ok && started.reason) notify(started.reason);
      } catch (error) {
        if (alive) notify(`Set-UP 세션을 시작하지 못했습니다: ${errorText(error)}`);
      }
    })();
    return () => { alive = false; };
  }, [ipc, projectId, setupPending, online, readOnly]);

  const run = useCallback(async (action: SetupSessionActionRequest): Promise<boolean> => {
    if (!projectId || readOnly) return false;
    const spoken = action.type === 'answer' ? action.text : action.type === 'revise-plan' ? action.feedback : null;
    const userTurn: SetupTranscriptTurn | null = spoken === null ? null : { role: 'user', text: spoken.trim() };
    const dropUserTurn = () => setTranscript((prev) => prev.filter((turn) => turn !== userTurn));
    const previousQuestion = state?.interview.lastQuestion ?? null;
    const request: SetupSessionActionRequest = action.type === 'apply'
      ? { type: 'apply', transcript: transcriptRef.current.map((t) => `${t.role === 'user' ? '사용자' : 'AI'}: ${t.text}`).join('\n') }
      : action;
    if (userTurn) setTranscript((prev) => [...prev, userTurn]);
    try {
      const reply = await ipc.invoke('setup-session:action', { projectId, action: request });
      const stillOpen = projectIdRef.current === projectId;
      if (stillOpen && reply.state !== null) {
        setState(reply.state);
        const question = reply.state.interview.lastQuestion;
        if (userTurn && question && question !== previousQuestion) {
          setTranscript((prev) => [...prev, { role: 'ai', text: question }]);
        }
      }
      if (action.type === 'apply' && reply.ok && reply.project) onProjectUpdated(reply.project);
      if (!reply.ok) {
        if (stillOpen && reply.reason) notify(reply.reason);
        dropUserTurn();
      }
      return reply.ok;
    } catch (error) {
      if (projectIdRef.current === projectId) notify(`Set-UP 요청 실패: ${errorText(error)}`);
      dropUserTurn();
      return false;
    }
  }, [ipc, projectId, readOnly, state, notify, onProjectUpdated]);

  const dismiss = useCallback(() => setState(null), []);

  return { state, transcript, run, dismiss };
}

/** PC UI를 태블릿 화면 위에 띄우는 공용 오버레이. `onClose`가 없으면 닫을 수 없다(뒤로가기도 무시). */
export function TabletPcOverlay({ label, onClose, bare = false, children }: {
  readonly label: string;
  readonly onClose?: () => void;
  /** PC 컴포넌트가 자체 제목·닫기 버튼을 가진 경우 상단 바를 생략한다. */
  readonly bare?: boolean;
  readonly children: ReactNode;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => registerAndroidBackHandler(() => {
    closeRef.current?.();
    return true;
  }), []);
  return (
    <div className="tablet-pc-overlay" role="region" aria-label={label}>
      {!bare && (
        <div className="tablet-pc-overlay-bar">
          <strong>{label}</strong>
          {onClose && <button type="button" className="btn" onClick={onClose}>닫기</button>}
        </div>
      )}
      {bare ? children : <div className="tablet-pc-overlay-body">{children}</div>}
    </div>
  );
}

export function TabletSetupOverlay({ session, projectId, dynamicModelsByCli, readOnly, notice, onClose, onEnterHead }: {
  readonly session: TabletSetupSession;
  readonly projectId: string;
  readonly dynamicModelsByCli?: RoleModelsByCli;
  readonly readOnly: boolean;
  readonly notice?: string;
  readonly onClose: () => void;
  readonly onEnterHead: () => void;
}) {
  const { state, run } = session;
  // DEC-574: 자동 적용 중에는 화면을 벗어날 수 없다.
  const locked = state?.locked === true || state?.phase === 'applying';
  return (
    <TabletPcOverlay label="프로젝트 Set-UP" onClose={locked ? undefined : onClose}>
      {notice && <p className="small muted" role="status">{notice}</p>}
      {readOnly && <p className="small muted" role="status">열람 전용 기기입니다. Set-UP은 진행할 수 없습니다.</p>}
      {state === null ? (
        <p className="v15-empty" role="status">Set-UP 세션을 준비하는 중입니다…</p>
      ) : (
        <fieldset className="tablet-pc-fieldset" disabled={readOnly}>
          <SetupSessionView
            state={state}
            transcript={session.transcript}
            draftKey={projectId}
            dynamicModelsByCli={dynamicModelsByCli}
            attachmentsDisabled
            onSubmitAnswer={(text) => run({ type: 'answer', text: text === '' ? ' ' : text })}
            onChangeInterviewDepth={(depth) => void run({ type: 'set-depth', depth })}
            onFinishInterviewEarly={() => void run({ type: 'finish-early' })}
            onRevisePlan={(feedback) => void run({ type: 'revise-plan', feedback })}
            onConfirmPlan={() => void run({ type: 'confirm-plan' })}
            onSelectOrgMode={(mode) => void run({ type: 'set-org-mode', mode })}
            onSelectEfficiencyStage={(stage) => void run({ type: 'set-efficiency-stage', stage })}
            onUpdateCustomRoles={(roles) => void run({ type: 'set-custom-roles', roles })}
            onAcknowledgeNotice={() => void run({ type: 'ack-notice' })}
            onStartApply={() => void run({ type: 'apply' })}
            onEmergencyStop={() => void run({ type: 'abort' })}
            onEnterHead={onEnterHead}
            onRetry={() => void run({ type: 'start' })}
          />
        </fieldset>
      )}
    </TabletPcOverlay>
  );
}

export interface TabletOrgPanelProps {
  readonly ipc: AiStroIpcBridge;
  readonly project: ProjectSummary;
  readonly plans: PersonalPlansConfig;
  readonly dynamicModelsByCli?: RoleModelsByCli;
  readonly slotUse: SlotUse;
  readonly busyCount: number;
  readonly readOnly: boolean;
  readonly proposals: readonly RoleProposalPayload[];
  readonly restructureState: RestructureStatePayload | null;
  readonly onProposals: (projectId: string, proposals: readonly RoleProposalPayload[]) => void;
  readonly onRestructureState: (state: RestructureStatePayload) => void;
  readonly onProjectUpdated: (project: ProjectSummary) => void;
  readonly onClose: () => void;
}

export function TabletOrgPanel(props: TabletOrgPanelProps) {
  const { ipc, project, plans, readOnly, proposals, restructureState } = props;
  const [status, setStatus] = useState<{ readonly tone: 'ok' | 'err'; readonly text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const frozen = restructureState?.frozen === true;

  const run = async (fn: () => Promise<string | null>, okText: string) => {
    setSaving(true);
    setStatus(null);
    try {
      const error = await fn();
      setStatus(error === null ? { tone: 'ok', text: okText } : { tone: 'err', text: error });
    } catch (error) {
      setStatus({ tone: 'err', text: errorText(error) });
    } finally {
      setSaving(false);
    }
  };

  const onDecide: DecideProposal = async (proposalId, decision, edited, options) => {
    const result = await decideProposal(ipc, project, proposals, proposalId, decision, edited, options);
    props.onProposals(project.id, result.proposals);
    if (result.ok && result.project) props.onProjectUpdated(result.project);
    return result.ok ? null : (result.error ?? '결정 거부');
  };

  const onRestructure = async (input: RestructureApplyInput): Promise<string | null> => {
    const result = await applyRestructure(ipc, { ...input, projectId: project.id });
    if (result.state !== null) props.onRestructureState(result.state);
    if (result.ok && result.project) props.onProjectUpdated(result.project);
    return result.ok ? null : (result.error ?? '조직 개편 요청 거부');
  };

  // 제안은 집 PC가 프로젝트를 열 때만 푸시한다. 집 PC의 활성 프로젝트가 바뀌므로 사용자가 누를 때만 요청한다.
  const loadProposals = () => run(async () => {
    const reply = await ipc.invoke('project:open', { dirPath: project.dirPath });
    return reply.ok ? null : (reply.error ?? '프로젝트 열기 실패');
  }, '집 PC에 이 프로젝트의 개편 제안을 요청했습니다. 대기 중인 제안이 있으면 아래에 표시됩니다.');

  return (
    <TabletPcOverlay label={`조직 · 부서 — ${project.name}`} onClose={props.onClose}>
      {readOnly && <p className="small muted" role="status">열람 전용 기기입니다. 조직은 바꿀 수 없습니다.</p>}
      {frozen && <p className="small muted" role="status">조직 개편을 실행하고 있습니다. 끝나면 다시 편집할 수 있습니다.</p>}
      {status && (
        <div className={`alert ${status.tone === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
          <span>{status.text}</span>
        </div>
      )}
      <fieldset className="tablet-pc-fieldset" disabled={readOnly || frozen}>
        <div className="card">
          <p className="small muted">개편 제안이 보이지 않으면 불러오세요. 집 PC 화면의 활성 프로젝트가 이 프로젝트로 바뀝니다.</p>
          <button type="button" className="btn btn-sm" disabled={saving} onClick={() => void loadProposals()}>
            집 PC에서 개편 제안 불러오기
          </button>
        </div>
        <RoleProposalCard proposals={proposals} roles={project.roles} plans={plans} onDecide={onDecide}
          onRestructure={onRestructure} restructureState={restructureState} busyCount={props.busyCount} inModal />
        <OrgTab ipc={ipc} project={project} plans={plans} dynamicModelsByCli={props.dynamicModelsByCli}
          slotUse={props.slotUse} saving={saving} run={run} onUpdated={props.onProjectUpdated} />
        <p className="small muted">부서 해체는 집 PC에서 진행해 주세요.</p>
      </fieldset>
    </TabletPcOverlay>
  );
}
