/**
 * REQ-2·3: Set-UP 4단계 상태 머신. 전이 규칙은 지시서 원문을 그대로 코드로 옮긴다.
 */
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { executeApply, pendingApplySteps, type RunApplyInput, type RunApplyResult } from './apply';
import {
  applyAnswerToPlan, applyPlanFeedback, clarityFromAxes, detectAxesFromText, emptyAxes, emptyPlanSummary,
  formatReadablePlanSummary, nextInterviewQuestion, reachedPlanReview,
} from './interview';
import {
  buildOrgForEfficiencyStage, recommendEfficiencyStage, tradeoffsNoteFor, validateCustomRoles,
} from './org';
import type {
  SetupActionResult, SetupEfficiencyStage, SetupOrgMode, SetupOrgState, SetupPhase, SetupSessionState, SetupStep,
} from './types';
import { SETUP_CLARITY_THRESHOLD } from './types';

export interface CreateSetupSessionInput {
  readonly projectName: string;
  readonly plans: PersonalPlansConfig;
  readonly topic?: string;
}

function snapshot(state: SetupSessionState): SetupSessionState {
  return {
    ...state,
    interview: {
      ...state.interview,
      axes: { ...state.interview.axes },
      planDraft: { ...state.interview.planDraft, mvpFeatures: [...state.interview.planDraft.mvpFeatures] },
    },
    org: { ...state.org, roles: [...state.org.roles] },
    applySteps: state.applySteps.map((step) => ({ ...step })),
    plans: { ...state.plans },
  };
}

function fail(state: SetupSessionState, reason: string): SetupActionResult {
  return { ok: false, reason, state: snapshot(state) };
}

function ok(state: SetupSessionState): SetupActionResult {
  return { ok: true, state: snapshot(state) };
}

function lockedOf(step: SetupStep, phase: SetupPhase): boolean {
  return step === 3 && phase === 'applying';
}

function withLock(state: SetupSessionState): SetupSessionState {
  return { ...state, locked: lockedOf(state.step, state.phase) };
}

export class SetupSession {
  private state: SetupSessionState;
  private applying = false;
  private abortRequested = false;

  constructor(input: CreateSetupSessionInput) {
    const topic = input.topic?.trim() ?? '';
    const axes = topic === '' ? emptyAxes() : detectAxesFromText(topic, emptyAxes());
    const planDraft = topic === '' ? emptyPlanSummary() : applyAnswerToPlan(emptyPlanSummary(topic), topic, emptyAxes());
    const clarityPct = clarityFromAxes(axes);
    const reviewing = reachedPlanReview(clarityPct);
    this.state = withLock({
      step: 1,
      phase: reviewing ? 'plan-review' : 'interviewing',
      locked: false,
      active: true,
      retired: false,
      projectName: input.projectName,
      plans: { ...input.plans },
      interview: {
        round: topic === '' ? 0 : 1,
        clarityPct,
        axes,
        planDraft,
        revisionCount: 0,
        lastQuestion: reviewing ? null : nextInterviewQuestion(axes),
      },
      org: {
        mode: 'recommended',
        tradeoffsNote: tradeoffsNoteFor(input.plans, 'recommended'),
        roles: [],
        noticeAcknowledged: false,
      },
      applySteps: pendingApplySteps(),
      handoverPrompt: '',
      lastError: null,
    });
  }

  getState(): SetupSessionState {
    return snapshot(this.state);
  }

  private orgForStage(
    stage: SetupEfficiencyStage,
    mode: SetupOrgMode,
    rec: { readonly stage: SetupEfficiencyStage; readonly reason: string },
  ): SetupOrgState {
    const built = buildOrgForEfficiencyStage(this.state.plans, stage, this.state.interview.planDraft);
    return {
      mode,
      tradeoffsNote: built.tradeoffsNote,
      roles: built.roles,
      noticeAcknowledged: false,
      efficiencyStage: stage,
      recommendedEfficiencyStage: rec.stage,
      recommendedEfficiencyReason: rec.reason,
    };
  }

  private guardMutable(action: string): string | null {
    if (this.state.locked) return `자동 셋업 잠금 중에는 ${action}을(를) 할 수 없습니다. 중단은 E-STOP만 가능합니다.`;
    if (this.state.phase === 'completed' || this.state.retired) return '이미 완료된 Set-UP 세션입니다.';
    if (this.state.phase === 'aborted') return '중단된 Set-UP 세션입니다. 재입장 후 이어서 진행하세요.';
    return null;
  }

  recordInterviewAnswer(text: string): SetupActionResult {
    const blocked = this.guardMutable('인터뷰 답변');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 1 || (this.state.phase !== 'interviewing' && this.state.phase !== 'plan-review')) {
      return fail(this.state, '기획 파악 단계가 아닙니다.');
    }
    const raw = text.replace(/\s+/g, ' ').trim();
    if (raw === '') return fail(this.state, '빈 답변은 반영하지 않습니다.');

    const axes = detectAxesFromText(raw, this.state.interview.axes);
    const planDraft = applyAnswerToPlan(this.state.interview.planDraft, raw, this.state.interview.axes);
    const clarityPct = clarityFromAxes(axes);
    const reviewing = reachedPlanReview(clarityPct);
    this.state = withLock({
      ...this.state,
      step: 1,
      phase: reviewing ? 'plan-review' : 'interviewing',
      interview: {
        round: this.state.interview.round + 1,
        clarityPct,
        axes,
        planDraft,
        revisionCount: this.state.interview.revisionCount,
        lastQuestion: reviewing ? null : nextInterviewQuestion(axes),
      },
    });
    return ok(this.state);
  }

  nextInterviewQuestion(): string | null {
    if (this.state.phase !== 'interviewing') return null;
    return this.state.interview.lastQuestion ?? nextInterviewQuestion(this.state.interview.axes);
  }

  readablePlanSummary(): string {
    return formatReadablePlanSummary(this.state.interview.planDraft);
  }

  revisePlan(feedback: string): SetupActionResult {
    const blocked = this.guardMutable('기획 수정');
    if (blocked) return fail(this.state, blocked);
    if (this.state.phase !== 'plan-review') {
      return fail(this.state, '요약 카드 검토 단계에서만 피드백을 반영합니다.');
    }
    const raw = feedback.replace(/\s+/g, ' ').trim();
    if (raw === '') return fail(this.state, '빈 피드백은 반영하지 않습니다.');
    this.state = withLock({
      ...this.state,
      step: 1,
      phase: 'plan-review',
      interview: {
        ...this.state.interview,
        planDraft: applyPlanFeedback(this.state.interview.planDraft, raw),
        revisionCount: this.state.interview.revisionCount + 1,
      },
    });
    return ok(this.state);
  }

  confirmPlan(): SetupActionResult {
    const blocked = this.guardMutable('기획 확정');
    if (blocked) return fail(this.state, blocked);
    if (this.state.interview.clarityPct < SETUP_CLARITY_THRESHOLD || this.state.phase !== 'plan-review') {
      return fail(this.state, `이해도 ${this.state.interview.clarityPct}% — ${SETUP_CLARITY_THRESHOLD}% 이상이고 요약 카드를 확인한 뒤에만 확정할 수 있습니다.`);
    }
    const rec = recommendEfficiencyStage(this.state.plans, this.state.interview.planDraft);
    this.state = withLock({
      ...this.state,
      step: 2,
      phase: 'org-design',
      org: this.orgForStage(rec.stage, 'recommended', rec),
    });
    return ok(this.state);
  }

  /** 이해도 < 80% 또는 요약 미컨펌이면 거부. 컨펌과 같은 전이만 허용. */
  advanceToOrg(): SetupActionResult {
    if (this.state.interview.clarityPct < SETUP_CLARITY_THRESHOLD || this.state.phase === 'interviewing') {
      const missing = this.nextInterviewQuestion();
      return fail(this.state, `이해도 ${this.state.interview.clarityPct}%로 조직도 단계에 갈 수 없습니다.${missing ? ` 다음 질문: ${missing}` : ''}`);
    }
    return this.confirmPlan();
  }

  setOrgMode(mode: SetupOrgMode): SetupActionResult {
    const blocked = this.guardMutable('조직도 변경');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 2) return fail(this.state, '조직도 구성 단계가 아닙니다.');
    if (mode === 'custom') {
      this.state = withLock({
        ...this.state,
        phase: 'org-design',
        org: {
          ...this.state.org,
          mode,
          tradeoffsNote: tradeoffsNoteFor(this.state.plans, mode),
          noticeAcknowledged: false,
        },
      });
      return ok(this.state);
    }
    const rec = recommendEfficiencyStage(this.state.plans, this.state.interview.planDraft);
    const stage: SetupEfficiencyStage = mode === 'single-ai-split' ? 1 : mode === 'single-ai-merged' ? 5 : rec.stage;
    const org = this.orgForStage(stage, mode, rec);
    if (org.roles.length === 0) return fail(this.state, '사용 가능한 Head 역할 AI가 없어 이 편성을 만들 수 없습니다.');
    this.state = withLock({
      ...this.state,
      phase: 'org-design',
      org,
    });
    return ok(this.state);
  }

  setEfficiencyStage(stage: SetupEfficiencyStage): SetupActionResult {
    const blocked = this.guardMutable('효율 단계 변경');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 2) return fail(this.state, '조직도 구성 단계가 아닙니다.');
    if (this.state.phase !== 'org-design' && this.state.phase !== 'notice-pending') {
      return fail(this.state, '조직도 구성 단계가 아닙니다.');
    }
    const rec = recommendEfficiencyStage(this.state.plans, this.state.interview.planDraft);
    const org = this.orgForStage(stage, 'recommended', rec);
    if (org.roles.length === 0) return fail(this.state, '사용 가능한 Head 역할 AI가 없어 이 편성을 만들 수 없습니다.');
    this.state = withLock({
      ...this.state,
      phase: 'org-design',
      org,
    });
    return ok(this.state);
  }

  setCustomRoles(roles: readonly ProjectRoleSpec[]): SetupActionResult {
    const blocked = this.guardMutable('커스텀 역할');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 2) return fail(this.state, '조직도 구성 단계가 아닙니다.');
    const invalid = validateCustomRoles(roles, this.state.plans);
    if (invalid) return fail(this.state, invalid);
    this.state = withLock({
      ...this.state,
      phase: 'org-design',
      org: {
        mode: 'custom',
        tradeoffsNote: tradeoffsNoteFor(this.state.plans, 'custom'),
        roles: roles.map((role) => ({ ...role })),
        noticeAcknowledged: false,
      },
    });
    return ok(this.state);
  }

  acknowledgeNotice(): SetupActionResult {
    const blocked = this.guardMutable('공고 확인');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 2) return fail(this.state, '조직도 구성 단계에서만 공고를 확인할 수 있습니다.');
    if (this.state.org.roles.length === 0) return fail(this.state, '역할을 정한 뒤에 공고를 확인하세요.');
    const invalid = validateCustomRoles(this.state.org.roles, this.state.plans);
    if (invalid) return fail(this.state, invalid);
    this.state = withLock({
      ...this.state,
      phase: 'notice-pending',
      org: { ...this.state.org, noticeAcknowledged: true },
    });
    return ok(this.state);
  }

  startApply(): SetupActionResult {
    const blocked = this.guardMutable('자동 셋업 시작');
    if (blocked) return fail(this.state, blocked);
    if (!this.state.org.noticeAcknowledged) {
      return fail(this.state, '권한 부여·개입 불가·E-STOP 공고를 확인하기 전에는 자동 셋업을 시작할 수 없습니다.');
    }
    if (this.state.org.roles.length === 0) return fail(this.state, '역할이 비어 있습니다.');
    this.state = withLock({
      ...this.state,
      step: 3,
      phase: 'applying',
      locked: true,
    });
    return ok(this.state);
  }

  async runApply(input: Omit<RunApplyInput, 'projectName'> & { readonly projectName?: string }): Promise<RunApplyResult> {
    if (!this.state.org.noticeAcknowledged) {
      const refused = this.startApply();
      return { state: refused.state, greeting: '', written: [], skippedExisting: [] };
    }
    if (this.state.phase !== 'applying') {
      const started = this.startApply();
      if (!started.ok) return { state: started.state, greeting: '', written: [], skippedExisting: [] };
    }
    if (this.applying) {
      return {
        state: { ...snapshot(this.state), lastError: '자동 셋업이 이미 진행 중입니다.' },
        greeting: '',
        written: [],
        skippedExisting: [],
      };
    }
    this.applying = true;
    try {
      const isStopped = () => input.isStopped() || this.abortRequested;
      const result = await executeApply(this.state, {
        dirPath: input.dirPath,
        projectName: input.projectName ?? this.state.projectName,
        isStopped,
        createSessions: input.createSessions,
        transcript: input.transcript,
      });
      if (isStopped() && (result.state.phase === 'completed' || result.state.retired)) {
        const aborted = withLock({
          ...result.state,
          step: 3,
          phase: 'aborted',
          locked: false,
          active: true,
          retired: false,
          handoverPrompt: '',
        });
        this.state = aborted;
        return { ...result, state: snapshot(this.state), greeting: '' };
      }
      this.state = result.state;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state = withLock({
        ...this.state,
        step: 3,
        phase: 'error',
        locked: false,
        lastError: message,
      });
      return { state: snapshot(this.state), greeting: '', written: [], skippedExisting: [] };
    } finally {
      this.applying = false;
    }
  }

  abortFromEmergencyStop(): SetupActionResult {
    if (this.state.phase === 'completed' || this.state.retired) {
      return fail(this.state, '이미 완료된 세션은 중단할 수 없습니다.');
    }
    this.abortRequested = true;
    this.state = withLock({
      ...this.state,
      phase: 'aborted',
      locked: false,
      active: true,
      retired: false,
      applySteps: this.state.applySteps.map((step) => (
        step.status === 'running' || step.status === 'pending' ? { ...step, status: 'aborted' } : step
      )),
    });
    return ok(this.state);
  }
}

export function createSetupSession(input: CreateSetupSessionInput): SetupSession {
  return new SetupSession(input);
}
