/**
 * REQ-2·3: Set-UP 4단계 상태 머신. 전이 규칙은 지시서 원문을 그대로 코드로 옮긴다.
 */
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { z } from 'zod';
import { PERSONAL_PLANS_SCHEMA, PROJECT_ROLE_SCHEMA } from '../ipc/schemas';
import { executeApply, pendingApplySteps, type RunApplyInput, type RunApplyResult } from './apply';
import {
  SETUP_INTERVIEW_MAX_ROUNDS, applyInterviewText, applyPlanFeedback, clarityFromAxes,
  detectResolvedDecisionIds, emptyAxes, emptyPlanSummary, formatReadablePlanSummary,
  INTERVIEW_INPUT_EXAMPLE, isInterviewHelpRequest, nextInterviewQuestion, reachedPlanReview, selectNextDecisionNode,
} from './interview';
import {
  buildOrgForEfficiencyStage, recommendEfficiencyStage, tradeoffsNoteFor, validateCustomRoles,
} from './org';
import type {
  SetupActionResult, SetupAttachmentSummary, SetupEfficiencyStage, SetupInterviewDepth,
  SetupInterviewState, SetupOrgMode, SetupOrgState, SetupPhase, SetupPlanSummary,
  SetupSessionState, SetupStep,
} from './types';
import { SETUP_APPLY_STEP_IDS, SETUP_CLARITY_THRESHOLD } from './types';

export interface CreateSetupSessionInput {
  readonly projectName: string;
  readonly plans: PersonalPlansConfig;
  readonly topic?: string;
  readonly attachments?: readonly SetupAttachmentSummary[];
  readonly depth?: SetupInterviewDepth;
}

const snapshotText = z.string();
const snapshotStrings = z.array(snapshotText);
const snapshotCounter = z.number().int().nonnegative();
const snapshotStage = z.literal([1, 2, 3, 4, 5]);
const setupSnapshotSchema = z.object({
  version: z.literal(1),
  interviewTexts: snapshotStrings,
  manualResolvedIds: snapshotStrings,
  state: z.object({
    step: z.literal([1, 2, 3, 4]),
    phase: z.enum(['interviewing', 'plan-review', 'org-design', 'notice-pending', 'applying', 'completed', 'aborted', 'error']),
    locked: z.boolean(),
    active: z.boolean(),
    retired: z.boolean(),
    projectName: snapshotText,
    plans: PERSONAL_PLANS_SCHEMA,
    interview: z.object({
      round: snapshotCounter,
      clarityPct: z.number().min(0).max(100),
      axes: z.object({ goal: z.boolean(), audience: z.boolean(), mvpFeatures: z.boolean(), stackAndConstraints: z.boolean() }),
      planDraft: z.object({
        topic: snapshotText, goal: snapshotText, audience: snapshotText, mvpFeatures: snapshotStrings,
        stackAndConstraints: snapshotText, outOfScope: snapshotText,
        referenceFiles: z.array(z.string().regex(/^docs\/references\/[^/\\]+$/).refine(file => !file.includes('..'))).optional(),
      }),
      revisionCount: snapshotCounter,
      lastQuestion: snapshotText.nullable(),
      depth: z.enum(['quick', 'deep']).optional(),
      maxRounds: snapshotCounter.optional(),
      currentNode: z.object({
        id: snapshotText, question: snapshotText, recommendedOptionId: snapshotText,
        branch: z.enum(['goal', 'core-flow', 'user-scenario', 'data-state', 'edge-failure', 'scope-cut', 'ux-polish']),
        options: z.array(z.object({ id: snapshotText, label: snapshotText, value: snapshotText, recommended: z.boolean().optional() })),
      }).nullable().optional(),
      resolvedDecisionIds: snapshotStrings.optional(),
      canFinishEarly: z.boolean().optional(),
    }),
    org: z.object({
      mode: z.enum(['recommended', 'single-ai-split', 'single-ai-merged', 'custom']),
      tradeoffsNote: snapshotText,
      roles: z.array(PROJECT_ROLE_SCHEMA).max(30),
      noticeAcknowledged: z.boolean(),
      efficiencyStage: snapshotStage.optional(),
      recommendedEfficiencyStage: snapshotStage.optional(),
      recommendedEfficiencyReason: snapshotText.optional(),
    }),
    applySteps: z.array(z.object({ id: z.enum(SETUP_APPLY_STEP_IDS), status: z.enum(['pending', 'running', 'done', 'aborted']) })),
    handoverPrompt: snapshotText,
    lastError: snapshotText.nullable(),
  }),
});

function withReferences(plan: SetupPlanSummary, attachments: readonly SetupAttachmentSummary[]): SetupPlanSummary {
  if (attachments.length === 0) return plan;
  return { ...plan, referenceFiles: [...new Set([
    ...(plan.referenceFiles ?? []),
    ...attachments.map(({ relativePath }) => relativePath)
      .filter((relativePath) => /^docs\/references\/[^/\\]+$/.test(relativePath) && !relativePath.includes('..')),
  ])] };
}

function collectInterview(planDraft: SetupPlanSummary, axes: SetupSessionState['interview']['axes'],
  text: string, attachments: readonly SetupAttachmentSummary[]) {
  const prose = [text, ...attachments.map(({ extractedText }) => extractedText)]
    .map((part) => part.trim()).filter(Boolean);
  for (const part of prose) {
    const result = applyInterviewText(planDraft, part, axes);
    planDraft = result.plan;
    axes = result.axes;
  }
  return { planDraft: withReferences(planDraft, attachments), axes };
}

function snapshot(state: SetupSessionState): SetupSessionState {
  return {
    ...state,
    interview: {
      ...state.interview,
      axes: { ...state.interview.axes },
      planDraft: {
        ...state.interview.planDraft,
        mvpFeatures: [...state.interview.planDraft.mvpFeatures],
        ...(state.interview.planDraft.referenceFiles
          ? { referenceFiles: [...state.interview.planDraft.referenceFiles] } : {}),
      },
      ...(state.interview.currentNode !== undefined
        ? {
            currentNode: state.interview.currentNode
              ? {
                  ...state.interview.currentNode,
                  options: state.interview.currentNode.options.map((option) => ({ ...option })),
                }
              : null,
          }
        : {}),
      ...(state.interview.resolvedDecisionIds
        ? { resolvedDecisionIds: [...state.interview.resolvedDecisionIds] } : {}),
    },
  org: { ...state.org, roles: state.org.roles.map(role => ({ ...role })) },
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
  private interviewTexts: string[] = [];
  private manualResolvedIds: string[] = [];

  constructor(input: CreateSetupSessionInput) {
    const topic = input.topic?.trim() ?? '';
    const attachments = input.attachments ?? [];
    const depth: SetupInterviewDepth = input.depth ?? 'quick';
    this.appendInterviewTexts(topic, attachments);
    const { axes, planDraft } = collectInterview(emptyPlanSummary(), emptyAxes(), topic, attachments);
    const round = isInterviewHelpRequest(topic) && attachments.length === 0 ? 0 : 1;
    const { phase, interview } = this.buildInterviewProgress({
      depth,
      round,
      axes,
      planDraft,
      revisionCount: 0,
      stayInPlanReview: false,
    });
    this.state = withLock({
      step: 1,
      phase,
      locked: false,
      active: true,
      retired: false,
      projectName: input.projectName,
      plans: { ...input.plans },
      interview: topic !== '' && round === 0 ? { ...interview, lastQuestion: INTERVIEW_INPUT_EXAMPLE } : interview,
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

  private appendInterviewTexts(text: string, attachments: readonly SetupAttachmentSummary[]): void {
    const trimmed = text.trim();
    if (!isInterviewHelpRequest(trimmed)) this.interviewTexts.push(trimmed);
    for (const attachment of attachments) {
      const extracted = attachment.extractedText.trim();
      if (extracted !== '') this.interviewTexts.push(extracted);
    }
  }

  private buildInterviewProgress(input: {
    readonly depth: SetupInterviewDepth;
    readonly round: number;
    readonly axes: SetupInterviewState['axes'];
    readonly planDraft: SetupPlanSummary;
    readonly revisionCount: number;
    readonly stayInPlanReview: boolean;
  }): { readonly phase: 'interviewing' | 'plan-review'; readonly interview: SetupInterviewState } {
    const clarityPct = clarityFromAxes(input.axes);
    const maxRounds = SETUP_INTERVIEW_MAX_ROUNDS[input.depth];
    const canFinishEarly = input.axes.goal && input.axes.mvpFeatures;
    const resolvedDecisionIds = detectResolvedDecisionIds(
      input.planDraft, input.axes, this.manualResolvedIds, this.interviewTexts,
    );
    const nextNode = selectNextDecisionNode(
      input.planDraft, input.axes, input.depth, resolvedDecisionIds, this.interviewTexts,
    );
    const reviewing = input.stayInPlanReview
      || (input.depth === 'quick'
        ? reachedPlanReview(clarityPct)
        : reachedPlanReview(clarityPct) && (nextNode === null || input.round >= maxRounds));
    const currentNode = reviewing ? null : nextNode;
    return {
      phase: reviewing ? 'plan-review' : 'interviewing',
      interview: {
        round: input.round,
        clarityPct,
        axes: input.axes,
        planDraft: input.planDraft,
        revisionCount: input.revisionCount,
        lastQuestion: reviewing ? null : (currentNode?.question ?? nextInterviewQuestion(input.axes)),
        depth: input.depth,
        maxRounds,
        currentNode,
        resolvedDecisionIds,
        canFinishEarly,
      },
    };
  }

  getState(): SetupSessionState {
    return snapshot(this.state);
  }

  exportSnapshot(): string {
    return JSON.stringify({ version: 1, state: this.state, interviewTexts: this.interviewTexts, manualResolvedIds: this.manualResolvedIds });
  }

  static restoreSnapshot(serialized: string): SetupSession | null {
    if (serialized.length > 16 * 1024 * 1024) return null;
    try {
      const parsed = setupSnapshotSchema.safeParse(JSON.parse(serialized));
      if (!parsed.success) return null;
      const { state, interviewTexts, manualResolvedIds } = parsed.data;
      const phaseStep = { interviewing: 1, 'plan-review': 1, 'org-design': 2, 'notice-pending': 2, applying: 3, error: 3, completed: 4 } as const;
      if (state.phase !== 'aborted' && state.step !== phaseStep[state.phase]) return null;
      if (state.applySteps.length !== SETUP_APPLY_STEP_IDS.length
        || state.applySteps.some((step, index) => step.id !== SETUP_APPLY_STEP_IDS[index])) return null;
      const session = new SetupSession({ projectName: state.projectName, plans: state.plans });
      session.state = withLock(state as SetupSessionState);
      session.interviewTexts = interviewTexts;
      session.manualResolvedIds = manualResolvedIds;
      if (state.phase === 'applying' || state.phase === 'notice-pending') session.returnToOrgReview();
      return session;
    } catch {
      return null;
    }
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

  setInterviewDepth(depth: SetupInterviewDepth): SetupActionResult {
    const blocked = this.guardMutable('인터뷰 깊이 변경');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 1 || this.state.phase !== 'interviewing') {
      return fail(this.state, '기획 인터뷰 진행 중에만 인터뷰 깊이를 변경할 수 있습니다.');
    }
    const { phase, interview } = this.buildInterviewProgress({
      depth,
      round: this.state.interview.round,
      axes: this.state.interview.axes,
      planDraft: this.state.interview.planDraft,
      revisionCount: this.state.interview.revisionCount,
      stayInPlanReview: false,
    });
    this.state = withLock({
      ...this.state,
      step: 1,
      phase,
      interview,
    });
    return ok(this.state);
  }

  finishInterviewEarly(): SetupActionResult {
    const blocked = this.guardMutable('인터뷰 조기 완료');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 1 || this.state.phase !== 'interviewing') {
      return fail(this.state, '기획 인터뷰 진행 중에만 조기 완료할 수 있습니다.');
    }
    const canFinishEarly = this.state.interview.axes.goal && this.state.interview.axes.mvpFeatures;
    if (!canFinishEarly) {
      return fail(this.state, '필수 기획 축(목표와 핵심 기능)이 채워져야 인터뷰를 조기 완료할 수 있습니다.');
    }
    this.state = withLock({
      ...this.state,
      step: 1,
      phase: 'plan-review',
      interview: {
        ...this.state.interview,
        clarityPct: Math.max(this.state.interview.clarityPct, SETUP_CLARITY_THRESHOLD),
        currentNode: null,
        lastQuestion: null,
        canFinishEarly: true,
      },
    });
    return ok(this.state);
  }

  recordInterviewAnswer(text: string, attachments: readonly SetupAttachmentSummary[] = []): SetupActionResult {
    const blocked = this.guardMutable('인터뷰 답변');
    if (blocked) return fail(this.state, blocked);
    if (this.state.step !== 1 || (this.state.phase !== 'interviewing' && this.state.phase !== 'plan-review')) {
      return fail(this.state, '기획 파악 단계가 아닙니다.');
    }
    const trimmed = text.trim();
    if (trimmed === '' && attachments.length === 0) return fail(this.state, '빈 답변은 반영하지 않습니다.');
    if (attachments.length === 0 && isInterviewHelpRequest(trimmed)) {
      this.state = { ...this.state, interview: { ...this.state.interview, lastQuestion: INTERVIEW_INPUT_EXAMPLE } };
      return ok(this.state);
    }

    const activeNode = this.state.interview.currentNode ?? null;
    const matchedOption = activeNode?.options.find((option) => option.id === trimmed || option.label === trimmed);
    const effectiveText = matchedOption ? matchedOption.value : text;

    this.appendInterviewTexts(effectiveText, attachments);
    const { planDraft, axes } = collectInterview(this.state.interview.planDraft, this.state.interview.axes, effectiveText, attachments);
    if (activeNode) {
      const canResolveActive = activeNode.branch === 'goal'
        ? axes.goal
        : activeNode.branch === 'core-flow'
          ? axes.mvpFeatures
          : true;
      if (canResolveActive && !this.manualResolvedIds.includes(activeNode.id)) {
        this.manualResolvedIds.push(activeNode.id);
      }
    }

    const depth: SetupInterviewDepth = this.state.interview.depth ?? 'quick';
    const { phase, interview } = this.buildInterviewProgress({
      depth,
      round: this.state.interview.round + 1,
      axes,
      planDraft,
      revisionCount: this.state.interview.revisionCount,
      stayInPlanReview: this.state.phase === 'plan-review',
    });
    this.state = withLock({
      ...this.state,
      step: 1,
      phase,
      interview,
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

  revisePlan(feedback: string, attachments: readonly SetupAttachmentSummary[] = []): SetupActionResult {
    const blocked = this.guardMutable('기획 수정');
    if (blocked) return fail(this.state, blocked);
    if (this.state.phase !== 'plan-review') {
      return fail(this.state, '요약 카드 검토 단계에서만 피드백을 반영합니다.');
    }
    const raw = feedback.trim();
    if (raw === '' && attachments.length === 0) return fail(this.state, '빈 피드백은 반영하지 않습니다.');
    const revised = applyPlanFeedback(this.state.interview.planDraft, raw);
    const { planDraft, axes } = collectInterview(revised, this.state.interview.axes, '', attachments);
    this.state = withLock({
      ...this.state,
      step: 1,
      phase: 'plan-review',
      interview: {
        ...this.state.interview,
        planDraft,
        axes,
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
    if (this.state.phase === 'error') return this.returnToOrgReview();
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

  /** 실패한 셋업은 기존 조직도를 다시 검토하고 공고를 확인한 뒤 적용한다. */
  retry(): SetupActionResult {
    if (this.state.phase !== 'error' || this.applying || this.state.retired) {
      return fail(this.state, '재시도할 수 있는 오류 상태가 아닙니다.');
    }
    return this.returnToOrgReview();
  }

  private returnToOrgReview(): SetupActionResult {
    this.abortRequested = false;
    this.state = withLock({
      ...this.state, step: 2, phase: 'org-design', active: true, retired: false,
      org: { ...this.state.org, noticeAcknowledged: false },
      applySteps: pendingApplySteps(), handoverPrompt: '', lastError: null,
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
      if (!started.ok || started.state.phase !== 'applying') return { state: started.state, greeting: '', written: [], skippedExisting: [] };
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
