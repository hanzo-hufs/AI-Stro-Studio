/**
 * TASK-266 REQ-3: 프로젝트별 임시 Set-UP 세션 인스턴스와 IPC 핸들러.
 * `app-services.ts`가 비대해지지 않도록 상태 머신 왕복·푸시만 여기서 모은다.
 */
import { lstat, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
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
import { ingestSetupAttachments } from '../setup-session/attachments';
import { writeFileAtomically } from '../projects/atomic-file';

/** 진행 중 Set-UP 세션의 임시 저장 파일(프로젝트 폴더 바로 아래). 완료·중단하면 지운다. */
export const SETUP_SNAPSHOT_FILE = '.aistro-setup-session.json';
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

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
  /** 임시 저장·복원 실패 기록. 저장에 실패해도 메모리의 셋업은 계속된다. */
  onError?(error: unknown): void;
}

export function toSetupSessionPayload(projectId: string, state: SetupSessionState): SetupSessionStatePayload {
  const { depth, maxRounds, currentNode, resolvedDecisionIds, canFinishEarly } = state.interview;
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
      ...(depth === undefined ? {} : { depth }),
      ...(maxRounds === undefined ? {} : { maxRounds }),
      ...(currentNode === undefined ? {} : {
        currentNode: currentNode === null ? null : {
          ...currentNode,
          options: currentNode.options.map(option => ({ ...option })),
        },
      }),
      ...(resolvedDecisionIds === undefined ? {} : { resolvedDecisionIds: [...resolvedDecisionIds] }),
      ...(canFinishEarly === undefined ? {} : { canFinishEarly }),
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
        ...(state.interview.planDraft.referenceFiles === undefined ? {} : {
          referenceFiles: [...state.interview.planDraft.referenceFiles],
        }),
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
  const preparingAttachments = new Set<string>();
  const snapshotFiles = new Map<string, string>();
  const snapshotWrites = new Map<string, Promise<void>>();

  /** 프로젝트별로 순서대로 저장한다. null이면 파일을 지운다. */
  function saveSnapshot(projectId: string, content: string | null): void {
    const file = snapshotFiles.get(projectId);
    if (file === undefined) return;
    const write = (snapshotWrites.get(projectId) ?? Promise.resolve())
      .then(() => content === null ? unlink(file) : writeFileAtomically(file, content))
      .catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') deps.onError?.(error); });
    snapshotWrites.set(projectId, write);
    void write.then(() => { if (snapshotWrites.get(projectId) === write) snapshotWrites.delete(projectId); });
  }

  /** 메모리의 세션을 돌려주고, 없으면(앱 재시작) 임시 파일에서 되살린다. */
  async function sessionOf(projectId: string): Promise<SetupSession | undefined> {
    const existing = sessions.get(projectId);
    if (existing !== undefined) return existing;
    await snapshotWrites.get(projectId);
    const project = await deps.findProject(projectId);
    if (project === null) return undefined;
    const file = path.join(project.dirPath, SETUP_SNAPSHOT_FILE);
    let restored: SetupSession | null = null;
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > MAX_SNAPSHOT_BYTES) return sessions.get(projectId);
      restored = SetupSession.restoreSnapshot(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') deps.onError?.(error);
    }
    // 읽는 동안 새로 시작한 세션이 있으면 그 세션이 우선이다.
    if (restored === null || sessions.has(projectId)) return sessions.get(projectId);
    const { active, retired, phase, projectName } = restored.getState();
    if (!active || retired || phase === 'aborted' || phase === 'completed' || projectName !== project.name) return undefined;
    snapshotFiles.set(projectId, file);
    sessions.set(projectId, restored);
    return restored;
  }

  function payloadOf(projectId: string, session: SetupSession): SetupSessionStatePayload {
    return toSetupSessionPayload(projectId, session.getState());
  }

  function emit(projectId: string, session: SetupSession): SetupSessionStatePayload {
    const payload = payloadOf(projectId, session);
    if (sessions.get(projectId) === session) {
      const finished = payload.phase === 'completed' || payload.phase === 'aborted' || payload.retired;
      saveSnapshot(projectId, finished ? null : session.exportSnapshot());
    }
    deps.pushChanged(payload);
    return payload;
  }

  async function recommend(plans?: PersonalPlansConfig): Promise<RecommendResponse> {
    const resolved = plans ?? await deps.globalPlans();
    const diagnose = await deps.diagnose().catch(() => undefined);
    return recommendSetupModel(resolved, diagnose);
  }

  async function stateOf(projectId: string): Promise<StateResponse> {
    const session = await sessionOf(projectId);
    return { state: session === undefined ? null : payloadOf(projectId, session) };
  }

  async function start(project: ProjectSummary & { readonly dirPath: string }, next: Extract<Action, { type: 'start' }>): Promise<ActionResponse> {
    const { topic, attachments } = next;
    const existing = await sessionOf(project.id);
    if (existing !== undefined) {
      const current = existing.getState();
      if (current.active && !current.retired && current.phase !== 'aborted' && current.phase !== 'completed') {
        return { ok: true, state: payloadOf(project.id, existing) };
      }
    }
    const references = attachments?.length
      ? await ingestSetupAttachments({ projectDir: project.dirPath, files: attachments })
      : [];
    if (deps.isStopped()) return fail(null, '비상 정지 중입니다.');
    const session = createSetupSession({
      attachments: references,
      projectName: project.name,
      plans: project.plans,
      ...(topic === undefined ? {} : { topic }),
    });
    snapshotFiles.set(project.id, path.join(project.dirPath, SETUP_SNAPSHOT_FILE));
    sessions.set(project.id, session);
    return { ok: true, state: emit(project.id, session) };
  }

  async function applyAction(projectId: string, action: Extract<Action, { type: 'apply' }>): Promise<ActionResponse> {
    const session = await sessionOf(projectId);
    if (session === undefined) return fail(null, '진행 중인 Set-UP 세션이 없습니다.');
    if (applyingProjects.has(projectId)) {
      return fail(payloadOf(projectId, session), '자동 셋업이 이미 진행 중입니다.');
    }
    if (session.getState().phase === 'error') {
      const recovered = session.retry();
      return fail(emit(projectId, session), recovered.ok
        ? '이전 셋업 오류를 정리했습니다. 조직도와 공고를 다시 확인한 뒤 시작하세요.' : recovered.reason);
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
        ...(result.skippedRootFiles === undefined ? {} : { skippedRootFiles: result.skippedRootFiles }),
        project: next === null ? null : next,
      };
    } finally {
      applyingProjects.delete(projectId);
    }
  }

  /** 임시 저장까지 끝난 뒤 응답한다. */
  async function persisted(projectId: string, response: Promise<ActionResponse>): Promise<ActionResponse> {
    const result = await response;
    await snapshotWrites.get(projectId);
    return result;
  }

  async function action(request: ActionRequest): Promise<ActionResponse> {
    const { projectId, action: next } = request;
    if (next.type !== 'abort' && preparingAttachments.has(projectId)) {
      return fail((await stateOf(projectId)).state, '참조 파일을 처리하고 있습니다.');
    }
    if (!('attachments' in next) || !next.attachments?.length) return persisted(projectId, performAction(request));
    preparingAttachments.add(projectId);
    try {
      return await persisted(projectId, performAction(request));
    } finally {
      preparingAttachments.delete(projectId);
    }
  }

  async function performAction(request: ActionRequest): Promise<ActionResponse> {
    const { projectId, action: next } = request;
    if (next.type === 'start') {
      const project = await deps.findProject(projectId);
      if (project === null) return fail(null, '프로젝트를 찾을 수 없습니다.');
      try {
        return await start(project, next);
      } catch (error) {
        return fail((await stateOf(projectId)).state, error instanceof Error ? error.message : String(error));
      }
    }

    const session = await sessionOf(projectId);
    if (session === undefined) return fail(null, '진행 중인 Set-UP 세션이 없습니다.');

    if ((next.type === 'set-depth' || next.type === 'finish-early') && deps.isStopped()) {
      return fail(payloadOf(projectId, session), '비상 정지 중입니다.');
    }
    if (next.type === 'apply') return applyAction(projectId, next);

    let references: Awaited<ReturnType<typeof ingestSetupAttachments>> = [];
    if ((next.type === 'answer' || next.type === 'revise-plan') && next.attachments?.length) {
      const { phase, active } = session.getState();
      if (!active || deps.isStopped() || (phase !== 'plan-review' && (next.type !== 'answer' || phase !== 'interviewing'))) {
        return fail(payloadOf(projectId, session), '현재 단계에서는 참조 파일을 추가할 수 없습니다.');
      }
      try {
        const project = await deps.findProject(projectId);
        if (project === null || sessions.get(projectId) !== session || deps.isStopped()) {
          return fail(null, '진행 중인 Set-UP 세션이 없습니다.');
        }
        references = await ingestSetupAttachments({ projectDir: project.dirPath, files: next.attachments });
        if (sessions.get(projectId) !== session || deps.isStopped()) {
          return fail((await stateOf(projectId)).state, '진행 중인 Set-UP 세션이 없습니다.');
        }
      } catch (error) {
        return fail(payloadOf(projectId, session), error instanceof Error ? error.message : String(error));
      }
    }

    // 오류 뒤 조직도·공고 단계의 조작은 조직도 검토로 되돌린 다음 적용한다.
    if (session.getState().phase === 'error' && (next.type === 'set-org-mode' || next.type === 'set-efficiency-stage'
      || next.type === 'set-custom-roles' || next.type === 'ack-notice')) session.retry();
    const result = (() => {
      switch (next.type) {
        case 'answer': return session.recordInterviewAnswer(next.text, references);
        case 'revise-plan': return session.revisePlan(next.feedback, references);
        case 'set-depth': return session.setInterviewDepth(next.depth);
        case 'finish-early': return session.finishInterviewEarly();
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
      saveSnapshot(projectId, null);
      snapshotFiles.delete(projectId);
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
