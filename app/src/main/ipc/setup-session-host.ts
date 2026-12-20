/**
 * TASK-266 REQ-3: 프로젝트별 임시 Set-UP 세션 인스턴스와 IPC 핸들러.
 * `app-services.ts`가 비대해지지 않도록 상태 머신 왕복·푸시만 여기서 모은다.
 */
import type {
  IpcInvokeMap,
  PersonalPlansConfig,
  ProjectRoleSpec,
  ProjectSummary,
  SetupDiagnoseResult,
  SetupSessionStatePayload,
} from '../../../contracts/ipc-channels';
import {
  createSetupSession,
  needsSetupSession,
  recommendSetupModel,
  SetupSession,
  type SetupSessionState,
} from '../setup-session';

type RecommendResponse = IpcInvokeMap['setup-session:recommend']['response'];
type StateResponse = IpcInvokeMap['setup-session:state']['response'];
type ActionRequest = IpcInvokeMap['setup-session:action']['request'];
type ActionResponse = IpcInvokeMap['setup-session:action']['response'];
type Action = ActionRequest['action'];

export interface SetupSessionHostDeps {
  findProject(projectId: string): Promise<(ProjectSummary & { readonly dirPath: string }) | null>;
  globalPlans(): Promise<PersonalPlansConfig>;
  diagnose(): Promise<SetupDiagnoseResult | undefined>;
  pushChanged(state: SetupSessionStatePayload): void;
  isStopped(): boolean;
  bindRoles(projectId: string, roles: readonly ProjectRoleSpec[]): Promise<{
    readonly ok: boolean;
    readonly project: ProjectSummary | null;
    readonly error: string | null;
  }>;
}

export function toSetupSessionPayload(projectId: string, state: SetupSessionState): SetupSessionStatePayload {
  return {
    projectId,
    step: state.step,
    phase: state.phase,
    locked: state.locked,
    active: state.active,
    retired: state.retired,
    projectName: state.projectName,
    plans: state.plans,
    interview: {
      round: state.interview.round,
      clarityPct: state.interview.clarityPct,
      axes: { ...state.interview.axes },
      planDraft: {
        topic: state.interview.planDraft.topic,
        goal: state.interview.planDraft.goal,
        audience: state.interview.planDraft.audience,
        mvpFeatures: [...state.interview.planDraft.mvpFeatures],
        stackAndConstraints: state.interview.planDraft.stackAndConstraints,
        outOfScope: state.interview.planDraft.outOfScope,
      },
      revisionCount: state.interview.revisionCount,
      lastQuestion: state.interview.lastQuestion,
    },
    org: {
      mode: state.org.mode,
      tradeoffsNote: state.org.tradeoffsNote,
      roles: [...state.org.roles],
      noticeAcknowledged: state.org.noticeAcknowledged,
      ...(state.org.efficiencyStage === undefined ? {} : { efficiencyStage: state.org.efficiencyStage }),
      ...(state.org.recommendedEfficiencyStage === undefined
        ? {}
        : { recommendedEfficiencyStage: state.org.recommendedEfficiencyStage }),
      ...(state.org.recommendedEfficiencyReason === undefined
        ? {}
        : { recommendedEfficiencyReason: state.org.recommendedEfficiencyReason }),
    },
    applySteps: state.applySteps.map((step) => ({ id: step.id, status: step.status })),
    handoverPrompt: state.handoverPrompt,
    lastError: state.lastError,
  };
}

function fail(state: SetupSessionStatePayload | null, reason: string): ActionResponse {
  return { ok: false, reason, state };
}

export function createSetupSessionHost(deps: SetupSessionHostDeps) {
  const sessions = new Map<string, SetupSession>();
  const applyingProjects = new Set<string>();

  function payloadOf(projectId: string, session: SetupSession): SetupSessionStatePayload {
    return toSetupSessionPayload(projectId, session.getState());
  }

  function emit(projectId: string, session: SetupSession): SetupSessionStatePayload {
    const payload = payloadOf(projectId, session);
    deps.pushChanged(payload);
    return payload;
  }

  async function recommend(plans?: PersonalPlansConfig): Promise<RecommendResponse> {
    const resolved = plans ?? await deps.globalPlans();
    const diagnose = await deps.diagnose().catch(() => undefined);
    return recommendSetupModel(resolved, diagnose);
  }

  async function stateOf(projectId: string): Promise<StateResponse> {
    const session = sessions.get(projectId);
    if (session !== undefined) return { state: payloadOf(projectId, session) };
    return { state: null };
  }

  async function start(project: ProjectSummary & { readonly dirPath: string }, topic?: string): Promise<ActionResponse> {
    const existing = sessions.get(project.id);
    if (existing !== undefined) {
      const current = existing.getState();
      if (current.active && !current.retired && current.phase !== 'aborted' && current.phase !== 'completed') {
        return { ok: true, state: payloadOf(project.id, existing) };
      }
    }
    const session = createSetupSession({
      projectName: project.name,
      plans: project.plans,
      ...(topic === undefined ? {} : { topic }),
    });
    sessions.set(project.id, session);
    return { ok: true, state: emit(project.id, session) };
  }

  async function applyAction(projectId: string, action: Extract<Action, { type: 'apply' }>): Promise<ActionResponse> {
    const session = sessions.get(projectId);
    if (session === undefined) return fail(null, '진행 중인 Set-UP 세션이 없습니다.');
    if (applyingProjects.has(projectId)) {
      return fail(payloadOf(projectId, session), '자동 셋업이 이미 진행 중입니다.');
    }
    applyingProjects.add(projectId);
    try {
      const project = await deps.findProject(projectId);
      if (project === null) return fail(payloadOf(projectId, session), '프로젝트를 찾을 수 없습니다.');
      const result = await session.runApply({
        dirPath: project.dirPath,
        isStopped: () => deps.isStopped(),
        createSessions: async (roles) => {
          const bound = await deps.bindRoles(projectId, roles);
          if (!bound.ok) throw new Error(bound.error ?? '역할을 프로젝트에 반영하지 못했습니다.');
        },
        transcript: action.transcript ?? '',
      });
      const state = emit(projectId, session);
      if (result.state.phase !== 'completed') {
        return fail(state, result.state.lastError ?? '자동 셋업을 완료하지 못했습니다.');
      }
      const next = await deps.findProject(projectId);
      return {
        ok: true,
        state,
        greeting: result.greeting,
        project: next === null ? null : next,
      };
    } finally {
      applyingProjects.delete(projectId);
    }
  }

  async function action(request: ActionRequest): Promise<ActionResponse> {
    const { projectId, action: next } = request;
    if (next.type === 'start') {
      const project = await deps.findProject(projectId);
      if (project === null) return fail(null, '프로젝트를 찾을 수 없습니다.');
      return start(project, next.topic);
    }

    const session = sessions.get(projectId);
    if (session === undefined) return fail(null, '진행 중인 Set-UP 세션이 없습니다.');

    if (next.type === 'apply') return applyAction(projectId, next);

    const result = (() => {
      switch (next.type) {
        case 'answer': return session.recordInterviewAnswer(next.text);
        case 'revise-plan': return session.revisePlan(next.feedback);
        case 'confirm-plan': return session.confirmPlan();
        case 'set-org-mode': return session.setOrgMode(next.mode);
        case 'set-efficiency-stage': return session.setEfficiencyStage(next.stage);
        case 'set-custom-roles': return session.setCustomRoles(next.roles);
        case 'ack-notice': return session.acknowledgeNotice();
        case 'abort': return session.abortFromEmergencyStop();
      }
    })();
    const state = emit(projectId, session);
    return result.ok ? { ok: true, state } : fail(state, result.reason);
  }

  return {
    recommend,
    state: stateOf,
    action,
    remove(projectId: string): void {
      const session = sessions.get(projectId);
      if (session !== undefined) {
        const current = session.getState();
        if (current.active && !current.retired && current.phase !== 'completed') {
          session.abortFromEmergencyStop();
        }
        sessions.delete(projectId);
      }
      applyingProjects.delete(projectId);
    },
    abortAll(): void {
      for (const [projectId, session] of sessions) {
        const current = session.getState();
        if (!current.active || current.retired || current.phase === 'completed') continue;
        session.abortFromEmergencyStop();
        emit(projectId, session);
      }
    },
    dispose(): void {
      applyingProjects.clear();
      sessions.clear();
    },
  };
}

export { needsSetupSession };
export type SetupSessionHost = ReturnType<typeof createSetupSessionHost>;
