/**
 * TASK-261 (`DEC-423` · `DEC-440` · `DEC-443`): 임시 Set-UP 세션 4단계 상태 타입.
 * 계약·IPC 배선은 Wave 2. 이 모듈은 순수 상태 머신 + 파일 생성만 담당한다.
 */
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';

export const SETUP_CLARITY_THRESHOLD = 80;

export type SetupStep = 1 | 2 | 3 | 4;

export type SetupPhase =
  | 'interviewing'
  | 'plan-review'
  | 'org-design'
  | 'notice-pending'
  | 'applying'
  | 'completed'
  | 'aborted'
  | 'error';

export type SetupOrgMode = 'recommended' | 'single-ai-split' | 'single-ai-merged' | 'custom';

/** 3.4.0 (DEC-473): Set-UP 2단계 속도↔토큰 효율 1~5단계. */
export type SetupEfficiencyStage = 1 | 2 | 3 | 4 | 5;

/** Beta 2.1.0 (DEC-584): Set-UP 1단계 인터뷰 깊이 모드. */
export type SetupInterviewDepth = 'quick' | 'deep';

export type SetupDecisionBranch =
  | 'goal'
  | 'core-flow'
  | 'user-scenario'
  | 'data-state'
  | 'edge-failure'
  | 'scope-cut'
  | 'ux-polish';

export interface SetupDecisionOption {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly recommended?: boolean;
}

export interface SetupDecisionNode {
  readonly id: string;
  readonly branch: SetupDecisionBranch;
  readonly question: string;
  readonly options: readonly SetupDecisionOption[];
  readonly recommendedOptionId: string;
}

export type SetupApplyStepId =
  | 'hub-structure'
  | 'plan-doc'
  | 'roster-and-rules'
  | 'bind-sessions'
  | 'archive-and-retire';

export type SetupApplyStepStatus = 'pending' | 'running' | 'done' | 'aborted';

export interface SetupApplyStep {
  readonly id: SetupApplyStepId;
  readonly status: SetupApplyStepStatus;
}

export const SETUP_APPLY_STEP_IDS: readonly SetupApplyStepId[] = [
  'hub-structure', 'plan-doc', 'roster-and-rules', 'bind-sessions', 'archive-and-retire',
] as const;

export interface SetupInterviewAxes {
  readonly goal: boolean;
  readonly audience: boolean;
  readonly mvpFeatures: boolean;
  readonly stackAndConstraints: boolean;
}

/** DEC-443 가독성 요약 카드 5칸. */
export interface SetupPlanSummary {
  readonly topic: string;
  readonly goal: string;
  readonly audience: string;
  readonly mvpFeatures: readonly string[];
  readonly stackAndConstraints: string;
  readonly outOfScope: string;
  readonly referenceFiles?: readonly string[];
}

export interface SetupAttachmentSummary {
  readonly relativePath: string;
  readonly size: number;
  readonly kind: 'text' | 'document' | 'image' | 'binary';
  readonly extractedText: string;
}

export interface SetupInterviewState {
  readonly round: number;
  readonly clarityPct: number;
  readonly axes: SetupInterviewAxes;
  readonly planDraft: SetupPlanSummary;
  readonly revisionCount: number;
  readonly lastQuestion: string | null;
  readonly depth?: SetupInterviewDepth;
  readonly maxRounds?: number;
  readonly currentNode?: SetupDecisionNode | null;
  readonly resolvedDecisionIds?: readonly string[];
  readonly canFinishEarly?: boolean;
}

export interface SetupOrgState {
  readonly mode: SetupOrgMode;
  readonly tradeoffsNote: string;
  readonly roles: readonly ProjectRoleSpec[];
  readonly noticeAcknowledged: boolean;
  /** 3.4.0 (DEC-473): 현재 선택된 1~5단계(생략 시 기존 mode 기반 해석). */
  readonly efficiencyStage?: SetupEfficiencyStage;
  /** 3.4.0 (DEC-473): 1단계 기획 윤곽 + 보유 요금제 토큰 여유량 기반 자동 추천 단계. */
  readonly recommendedEfficiencyStage?: SetupEfficiencyStage;
  /** 3.4.0 (DEC-473): 자동 추천 단계 산출 근거 한 줄. */
  readonly recommendedEfficiencyReason?: string;
}

export interface SetupSessionState {
  readonly step: SetupStep;
  readonly phase: SetupPhase;
  /** `step === 3 && phase === 'applying'` 일 때만 true — 사용자 입력 잠금. */
  readonly locked: boolean;
  readonly active: boolean;
  readonly retired: boolean;
  readonly projectName: string;
  readonly plans: PersonalPlansConfig;
  readonly interview: SetupInterviewState;
  readonly org: SetupOrgState;
  readonly applySteps: readonly SetupApplyStep[];
  readonly handoverPrompt: string;
  readonly lastError: string | null;
}

export interface SetupModelCandidate {
  readonly cli: CliId;
  readonly aiKey: 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok';
  readonly label: string;
  readonly model: string;
  readonly effort: string;
  readonly plan: string;
  readonly score: number;
  readonly recommended: boolean;
}

export interface SetupModelRecommendation {
  readonly primary: SetupModelCandidate | null;
  readonly candidates: readonly SetupModelCandidate[];
}

export type SetupActionResult =
  | { readonly ok: true; readonly state: SetupSessionState }
  | { readonly ok: false; readonly reason: string; readonly state: SetupSessionState };

export const SETUP_NOTICE_TEXT = [
  '권한 부여: Set-UP 세션에 프로젝트 협업 문서(_ai_hub/, PLAN.md, ROSTER.md) 및 부서 세션 생성 권한이 자동 부여됩니다.',
  '개입 불가: 셋업이 끝날 때까지 채팅 입력과 수동 조작이 잠깁니다.',
  'E-STOP 비상구: 이상 시 긴급 정지로 즉시 안전 중단할 수 있습니다. 이미 만든 파일은 삭제하지 않습니다.',
].join('\n');
