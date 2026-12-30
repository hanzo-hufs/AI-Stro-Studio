/**
 * TASK-261: 임시 Set-UP 세션 4단계 백엔드 오케스트레이터 (`DEC-423` · `DEC-440` · `DEC-443`).
 * Wave 2에서 IPC·렌더러가 이 배럴만 연결하면 된다.
 */
export { needsSetupSession, SETUP_ROSTER_RELATIVE } from './detect';
export { recommendSetupModel, isCliReadyForSetup } from './recommend';
export {
  SETUP_AI_KEYS, AI_TO_CLI, CLI_TO_AI, CLI_LABEL, BODY_ONLY_AI, activeSetupAis, headCapableAis,
  planIdOf, modelsForPlan, setupModelScore, type SetupAiKey,
} from './catalog';
export {
  SETUP_INTERVIEW_DEPTH_LABELS, SETUP_INTERVIEW_MAX_ROUNDS, detectResolvedDecisionIds, selectNextDecisionNode,
  formatReadablePlanSummary, nextInterviewQuestion, clarityFromAxes, INTERVIEW_QUESTIONS,
  detectAxesFromText, applyPlanFeedback, emptyPlanSummary, emptyAxes, reachedPlanReview,
} from './interview';
export {
  recommendOrgRoles, tradeoffsNoteFor, validateCustomRoles, SINGLE_AI_TRADEOFFS, formatRosterBrief,
  availableAiCount, planTokenCapacity, recommendEfficiencyStage, buildOrgForEfficiencyStage,
  type PlanTokenCapacity,
} from './org';
export {
  executeApply, buildHeadHandoverGreeting, pendingApplySteps, assertInsideWorkspace,
  type RunApplyInput, type RunApplyResult,
} from './apply';
export { SetupSession, createSetupSession, type CreateSetupSessionInput } from './session';
export {
  SETUP_CLARITY_THRESHOLD, SETUP_APPLY_STEP_IDS, SETUP_NOTICE_TEXT,
  type SetupSessionState, type SetupStep, type SetupPhase, type SetupOrgMode, type SetupEfficiencyStage,
  type SetupPlanSummary,
  type SetupInterviewDepth, type SetupDecisionBranch, type SetupDecisionOption, type SetupDecisionNode,
  type SetupInterviewAxes, type SetupInterviewState, type SetupOrgState, type SetupApplyStep,
  type SetupApplyStepId, type SetupModelCandidate, type SetupModelRecommendation, type SetupActionResult,
} from './types';
