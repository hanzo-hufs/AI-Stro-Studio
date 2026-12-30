/**
 * TASK-265 + TASK-303 (DEC-423 · DEC-440 · DEC-443 · DEC-473 · Q-286:1):
 * 임시 Set-UP 세션 4단계 순차 가이드 UI.
 * 완전히 독립된 props 기반. 상단 1—2—3—4 진행 레일 + 좌측 단계별 가이드 + 우측 셋업 설계도.
 * DEC-33: JSX 인라인 style 속성 0건 — 모든 스타일은 setup-session.css의 `.setup-*` 규칙을 쓴다.
 * main/ 런타임 import 금지 — main/setup-session/types.ts와 1:1 호환되는 렌더러 측 순수 타입을 선언한다.
 */

import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { PersonalPlansConfig, ProjectRoleSpec, SetupAttachmentInputDto } from '../../../../contracts/ipc-channels';
import { droppedAttachmentPath } from '../../data/bridge';
import { describeAttachment } from '../../logic/attachments';
import { filterDynamicModelsForCli, formatRendererModelDisplayName, mergeDynamicModelOptions, splitModelEffortSuffix } from '../../logic/dynamic-models';
import { createImeGuard } from '../../logic/ime';
import { cliToAi, PLAN_CATALOG } from '../../logic/wizard';
import { applyAutoListContinuation } from '../session/Composer';
import { SetupEnvPreflightCard, detectProjectEnvNeeds } from './SetupEnvPreflightCard';

/* ───────────────────────── 렌더러 측 순수 타입 (main/setup-session/types.ts 1:1 호환) ───────────────────────── */

export type SetupViewStep = 1 | 2 | 3 | 4;

export type SetupViewPhase =
  | 'interviewing'
  | 'plan-review'
  | 'org-design'
  | 'notice-pending'
  | 'applying'
  | 'completed'
  | 'aborted'
  | 'error';

export type SetupViewOrgMode = 'recommended' | 'single-ai-split' | 'single-ai-merged' | 'custom';

export type SetupViewApplyStepId =
  | 'hub-structure'
  | 'plan-doc'
  | 'roster-and-rules'
  | 'bind-sessions'
  | 'archive-and-retire';

export type SetupViewApplyStepStatus = 'pending' | 'running' | 'done' | 'aborted';

export interface SetupViewApplyStep {
  readonly id: SetupViewApplyStepId;
  readonly status: SetupViewApplyStepStatus;
}

export interface SetupViewPlanSummary {
  readonly topic: string;
  readonly goal: string;
  readonly audience: string;
  readonly mvpFeatures: readonly string[];
  readonly stackAndConstraints: string;
  readonly outOfScope: string;
  /** 첨부한 참조 자료의 프로젝트 상대 경로(`docs/references/…`). */
  readonly referenceFiles?: readonly string[];
}

export interface SetupViewInterviewAxes {
  readonly goal: boolean;
  readonly audience: boolean;
  readonly mvpFeatures: boolean;
  readonly stackAndConstraints: boolean;
}

export type SetupViewInterviewDepth = 'quick' | 'deep';

export interface SetupViewDecisionOption {
  readonly id: string;
  readonly label: string;
  /** main 선택지에는 설명이 없을 수 있어 생략을 허용한다. */
  readonly description?: string;
  readonly value: string;
  readonly recommended?: boolean;
}

export interface SetupViewDecisionNode {
  readonly id: string;
  readonly branch: string;
  readonly question: string;
  readonly options: readonly SetupViewDecisionOption[];
  readonly roundHint?: string;
}

export interface SetupViewInterviewState {
  readonly round: number;
  readonly clarityPct: number;
  readonly axes: SetupViewInterviewAxes;
  readonly planDraft: SetupViewPlanSummary;
  readonly revisionCount: number;
  readonly lastQuestion: string | null;
  /** 인터뷰 깊이. 생략하면 `quick`이다. */
  readonly depth?: SetupViewInterviewDepth;
  readonly maxRounds?: number;
  readonly currentNode?: SetupViewDecisionNode | null;
  readonly resolvedDecisionIds?: readonly string[];
  readonly canFinishEarly?: boolean;
}

export type SetupViewEfficiencyStage = 1 | 2 | 3 | 4 | 5;

export interface SetupViewOrgState {
  readonly mode: SetupViewOrgMode;
  readonly tradeoffsNote: string;
  readonly roles: readonly ProjectRoleSpec[];
  readonly noticeAcknowledged: boolean;
  readonly efficiencyStage?: SetupViewEfficiencyStage;
  readonly recommendedEfficiencyStage?: SetupViewEfficiencyStage;
  readonly recommendedEfficiencyReason?: string;
}

export interface SetupViewState {
  readonly step: SetupViewStep;
  readonly phase: SetupViewPhase;
  readonly locked: boolean;
  readonly active: boolean;
  readonly retired: boolean;
  readonly projectName: string;
  readonly plans: PersonalPlansConfig;
  readonly interview: SetupViewInterviewState;
  readonly org: SetupViewOrgState;
  readonly applySteps: readonly SetupViewApplyStep[];
  readonly handoverPrompt: string;
  readonly lastError: string | null;
}

export interface SetupTranscriptTurn {
  readonly role: 'ai' | 'user';
  readonly text: string;
  /** 말풍선 머리말(예: `Set-UP 가이드 · Gemini 4 Neon`). 생략 시 기본 라벨. */
  readonly meta?: string;
}

/** 지시서 확정 이해도 임계치(main/setup-session/types.ts `SETUP_CLARITY_THRESHOLD`와 동일 값). */
export const SETUP_VIEW_CLARITY_THRESHOLD = 80;

export const SETUP_VIEW_APPLY_STEP_IDS: readonly SetupViewApplyStepId[] = [
  'hub-structure',
  'plan-doc',
  'roster-and-rules',
  'bind-sessions',
  'archive-and-retire',
] as const;

export const SETUP_VIEW_ORG_MODES: readonly { readonly id: SetupViewOrgMode; readonly label: string }[] = [
  { id: 'recommended', label: '추천 구성' },
  { id: 'single-ai-split', label: '단일 AI 멀티세션 분할' },
  { id: 'single-ai-merged', label: '단일 세션 통합' },
  { id: 'custom', label: '완전 커스텀' },
];

export interface SetupNoticeItem {
  readonly key: 'grant' | 'lock' | 'estop';
  readonly title: string;
  readonly body: string;
}

/** 3단계 자동 셋업 시작 전 필수 안내 3종(안심되는 일상 한국어). */
export const SETUP_VIEW_NOTICE_ITEMS: readonly SetupNoticeItem[] = [
  {
    key: 'grant',
    title: '협업 문서 자동 준비',
    body: 'Set-UP 세션이 프로젝트 협업 문서(_ai_hub/, PLAN.md, ROSTER.md)와 부서 세션을 자동으로 준비합니다.',
  },
  {
    key: 'lock',
    title: '자동 준비 중 잠시 대기',
    body: '파일과 부서를 준비하는 동안 채팅 입력이 잠시 대기 상태가 됩니다. 보통 몇 초 안에 끝나며, 필요 시 언제든 중단할 수 있습니다.',
  },
  {
    key: 'estop',
    title: '언제든 안전 중단 가능',
    body: '이상 시 E-STOP(긴급 정지)으로 즉시 안전하게 멈출 수 있습니다. 이미 만든 파일은 삭제하지 않습니다.',
  },
];

export interface SetupPlannedFile {
  readonly path: string;
  readonly stepId: SetupViewApplyStepId;
}

/** 우측 설계도에 표시하는 생성 예정 파일 5종. */
export const SETUP_PLANNED_FILES: readonly SetupPlannedFile[] = [
  { path: '_ai_hub/00_plan/STATUS.md', stepId: 'hub-structure' },
  { path: '_ai_hub/00_plan/PLAN.md', stepId: 'plan-doc' },
  { path: '_ai_hub/00_plan/ROSTER.md', stepId: 'roster-and-rules' },
  { path: '_ai_hub/00_plan/CONTRACTS.md', stepId: 'hub-structure' },
  { path: '_ai_hub/00_plan/SETUP_TRANSCRIPT.md', stepId: 'archive-and-retire' },
];

const CLI_LABEL: Readonly<Record<CliId, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Gemini',
  copilot: 'Copilot',
  deepseek: 'DeepSeek',
  grok: 'Grok',
};

const STEP_LABELS: Readonly<Record<SetupViewStep, string>> = {
  1: '기획 파악',
  2: '조직도 · 시작 안내',
  3: '자동 셋업 실행',
  4: '완료 · Head 인계',
};

const STEP_DESCRIPTIONS: Readonly<Record<SetupViewStep, string>> = {
  1: '무엇(What)을 만들지 — 목표와 핵심 기능 — 만 정하면 PLAN.md 초안을 확인할 수 있습니다.',
  2: '작업 속도와 토큰 절약 단계를 고르고 조직도와 시작 안내를 확인합니다.',
  3: '안내 확인 후 협업 문서와 부서를 자동으로 준비합니다. E-STOP으로 언제든 안전하게 멈출 수 있습니다.',
  4: 'Set-UP 세션을 퇴장하고 대화를 보관한 뒤 공식 Head로 인계합니다.',
};

export const SETUP_EMPTY_VALUE = '아직 없음';

export interface SetupEfficiencyStageMeta {
  readonly stage: SetupViewEfficiencyStage;
  readonly label: string;
  readonly summary: string;
  readonly speed: string;
  readonly tokens: string;
}

/** Step 2 v5 슬라이더 5단계. 비율 숫자(4:0 등)를 쓰지 않는다. */
export const SETUP_EFFICIENCY_STAGE_META: readonly SetupEfficiencyStageMeta[] = [
  { stage: 1, label: '최고 속도', summary: '여유 요금제는 최대 세션으로 나눠 작업을 동시에 진행합니다.', speed: '매우 빠름', tokens: '많이 사용' },
  { stage: 2, label: '속도 우선', summary: '분할은 최대 2세션까지, 속도는 살리되 토큰은 조금 아낍니다.', speed: '빠름', tokens: '여유 사용' },
  { stage: 3, label: '균형', summary: '활성 AI마다 1세션으로 속도와 토큰을 맞춥니다.', speed: '보통', tokens: '표준' },
  { stage: 4, label: '효율 우선', summary: '핵심 역할만 남겨 토큰과 한도를 아낍니다.', speed: '절약', tokens: '절약' },
  { stage: 5, label: '최대 절약', summary: 'Head 중심으로 통합해 토큰을 최소로 씁니다.', speed: '최소', tokens: '최소' },
];

const APPLY_STEP_LABELS: Readonly<Record<SetupViewApplyStepId, string>> = {
  'hub-structure': '_ai_hub/ 표준 허브 구조 및 템플릿 생성',
  'plan-doc': 'PLAN.md 기획 정본 저장',
  'roster-and-rules': 'ROSTER.md · 역할별 지침 문서 생성',
  'bind-sessions': '부서 세션 등록 및 공식 Head 초기 바인딩',
  'archive-and-retire': 'Set-UP 대화 아카이브(SETUP_TRANSCRIPT.md) 및 세션 퇴장',
};

const APPLY_STATUS_LABELS: Readonly<Record<SetupViewApplyStepStatus, string>> = {
  pending: '대기',
  running: '진행 중',
  done: '완료',
  aborted: '중단됨',
};

const AXIS_ORDER: readonly (keyof SetupViewInterviewAxes)[] = [
  'goal',
  'audience',
  'mvpFeatures',
  'stackAndConstraints',
];

const AXIS_LABELS: Readonly<Record<keyof SetupViewInterviewAxes, string>> = {
  goal: '목표',
  audience: '대상 사용자',
  mvpFeatures: '핵심 MVP 기능',
  stackAndConstraints: '기술 스택 · 제약',
};

/** 꼭 필요한 축: "무엇(What)" — 목표와 핵심 기능. 나머지 축은 적지 않아도 된다(DEC-574). */
const REQUIRED_AXES: readonly (keyof SetupViewInterviewAxes)[] = ['goal', 'mvpFeatures'];

/** 답변 입력 상한(메인 IPC 스키마와 같은 값). */
export const SETUP_ANSWER_MAX_LENGTH = 64_000;
/** 첨부 상한(메인 `setup-session/attachments.ts`와 같은 값). */
export const SETUP_ATTACHMENT_LIMITS = { count: 10, fileBytes: 20 * 1024 * 1024, totalBytes: 50 * 1024 * 1024 } as const;
const SETUP_DRAFT_STORAGE_PREFIX = 'aistro:setup-draft:v1:';

/* ───────────────────────── 순수 헬퍼 ───────────────────────── */

/** 아직 채워지지 않은 필수 축("무엇")의 라벨 목록. */
export function missingRequiredAxisLabels(axes: SetupViewInterviewAxes): string[] {
  return REQUIRED_AXES.filter((axis) => !axes[axis]).map((axis) => AXIS_LABELS[axis]);
}

/** 새 파일을 기존 첨부에 더한다. 상한을 넘는 파일은 빼고 이유를 돌려준다. */
export function mergeSetupFiles<T extends { readonly name: string; readonly size: number }>(
  current: readonly T[],
  added: readonly T[],
): { readonly files: readonly T[]; readonly error: string | null } {
  const files = [...current];
  let total = files.reduce((sum, file) => sum + file.size, 0);
  const errors = new Set<string>();
  for (const file of added) {
    if (files.length >= SETUP_ATTACHMENT_LIMITS.count) errors.add(`파일은 최대 ${SETUP_ATTACHMENT_LIMITS.count}개까지 첨부할 수 있습니다.`);
    else if (file.size > SETUP_ATTACHMENT_LIMITS.fileBytes) errors.add(`파일 하나는 20MB까지 첨부할 수 있습니다: ${describeAttachment({ kind: 'file', name: file.name }).name}`);
    else if (total + file.size > SETUP_ATTACHMENT_LIMITS.totalBytes) errors.add('첨부 파일은 모두 합쳐 50MB까지 보낼 수 있습니다.');
    else {
      files.push(file);
      total += file.size;
    }
  }
  return { files, error: errors.size > 0 ? [...errors].join(' ') : null };
}

/** 원본 경로를 알면 경로로, 모르면(붙여넣은 이미지 등) 본문 Base64로 보낸다. */
export async function toSetupAttachment(file: File, resolvePath: (file: File) => string | null = droppedAttachmentPath): Promise<SetupAttachmentInputDto> {
  const mimeType = file.type === '' ? {} : { mimeType: file.type };
  const sourcePath = resolvePath(file);
  if (sourcePath !== null) return { name: file.name, sourcePath, ...mimeType };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { name: file.name, bytesBase64: btoa(binary), ...mimeType };
}

function readSetupDraft(key: string): string {
  try {
    return (globalThis.window?.sessionStorage.getItem(SETUP_DRAFT_STORAGE_PREFIX + key) ?? '').slice(0, SETUP_ANSWER_MAX_LENGTH);
  } catch {
    return ''; // 저장소를 쓸 수 없으면 초안 없이 시작한다.
  }
}

function writeSetupDraft(key: string, text: string): void {
  try {
    if (text === '') globalThis.window?.sessionStorage.removeItem(SETUP_DRAFT_STORAGE_PREFIX + key);
    else globalThis.window?.sessionStorage.setItem(SETUP_DRAFT_STORAGE_PREFIX + key, text);
  } catch {
    // 저장소를 쓸 수 없어도 입력은 계속할 수 있다.
  }
}

/** 4단계 스텝퍼의 짧은 단계 이름. */
export function setupStepLabel(step: SetupViewStep): string {
  return STEP_LABELS[step];
}

/** 5개 자동 셋업 세부 단계 이름. */
export function applyStepLabel(id: SetupViewApplyStepId): string {
  return APPLY_STEP_LABELS[id];
}

/** 세부 단계 상태 표시 라벨. */
export function applyStepStatusLabel(status: SetupViewApplyStepStatus): string {
  return APPLY_STATUS_LABELS[status];
}

/**
 * `[잠금 자동 셋업 시작]` 활성 조건 — 공고를 확인(noticeAcknowledged)했고 역할이 1개 이상 있어야 한다.
 */

export function efficiencyStageOf(org: Pick<SetupViewOrgState, 'efficiencyStage' | 'recommendedEfficiencyStage'>): SetupViewEfficiencyStage {
  return org.efficiencyStage ?? org.recommendedEfficiencyStage ?? 3;
}

export function efficiencyRangeValue(stage: SetupViewEfficiencyStage): number {
  return stage - 1;
}

export function efficiencyStageFromRange(value: number): SetupViewEfficiencyStage {
  const n = Math.round(value) + 1;
  if (n <= 1) return 1;
  if (n >= 5) return 5;
  return n as SetupViewEfficiencyStage;
}

export function efficiencyStageMeta(stage: SetupViewEfficiencyStage): SetupEfficiencyStageMeta {
  return SETUP_EFFICIENCY_STAGE_META[stage - 1]!;
}
export function canStartSetupApply(
  org: Pick<SetupViewOrgState, 'noticeAcknowledged' | 'roles'>,
): boolean {
  return org.noticeAcknowledged && org.roles.length > 0;
}

/** Step 1 4축 중 아직 채워지지 않은 축의 한국어 라벨 목록. */
export function missingAxisLabels(axes: SetupViewInterviewAxes): string[] {
  return AXIS_ORDER.filter((axis) => !axes[axis]).map((axis) => AXIS_LABELS[axis]);
}

/** 요약 카드 컨펌 가능 여부 — plan-review이고 이해도 80% 이상이며 잠금 상태가 아닐 때만. */
export function canConfirmPlan(
  state: Pick<SetupViewState, 'phase' | 'locked' | 'interview'>,
): boolean {
  return state.phase === 'plan-review'
    && !state.locked
    && state.interview.clarityPct >= SETUP_VIEW_CLARITY_THRESHOLD;
}

/** 세부 단계 ID의 현재 상태를 상태 배열에서 찾고, 없으면 pending으로 간주한다. */
export function applyStepStatusOf(
  steps: readonly SetupViewApplyStep[],
  id: SetupViewApplyStepId,
): SetupViewApplyStepStatus {
  return steps.find((step) => step.id === id)?.status ?? 'pending';
}

/** 생성 예정 파일의 상태(소유 세부 단계 상태를 그대로 따른다). */
export function plannedFileStatusLabel(
  file: SetupPlannedFile,
  steps: readonly SetupViewApplyStep[],
): string {
  const status = applyStepStatusOf(steps, file.stepId);
  if (status === 'running') return '생성 중';
  if (status === 'done') return '생성됨';
  if (status === 'aborted') return '중단됨';
  return '예정';
}

type StepVisualState = 'done' | 'active' | 'locked-active' | 'pending' | 'aborted';

function stepVisualState(step: SetupViewStep, state: SetupViewState): StepVisualState {
  if (step < state.step) return 'done';
  if (step > state.step) return 'pending';
  if (state.phase === 'aborted') return 'aborted';
  if ((state.phase === 'applying' || state.locked) && step === 3) return 'locked-active';
  return 'active';
}

function stepStatusText(step: SetupViewStep, state: SetupViewState): string {
  const visual = stepVisualState(step, state);
  if (visual === 'done') return '완료';
  if (visual === 'pending') return '대기';
  if (visual === 'aborted') return state.phase === 'error' ? '오류' : '중단됨';
  if (visual === 'locked-active') return '잠금 실행 중';
  if (step === 4) return '완료';
  return '진행 중';
}

export const SETUP_EFFORT_OPTIONS = ['low', 'medium', 'high', 'xhigh'] as const;
const ALL_SETUP_CLIS: readonly CliId[] = ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'];

export function canCliLeadAsHead(cli: CliId): boolean {
  return cli !== 'deepseek' && cli !== 'grok';
}

export function activeSetupClis(plans: PersonalPlansConfig, currentCli: CliId): readonly CliId[] {
  const active = ALL_SETUP_CLIS.filter((cli) => {
    const plan = plans[cliToAi(cli)];
    return typeof plan === 'string' && plan.trim() !== '' && plan !== 'disabled';
  });
  if (!active.includes(currentCli)) return [currentCli, ...active];
  return active;
}

export function modelsForSetupCli(
  cli: CliId,
  plans: PersonalPlansConfig,
  currentModel: string,
  dynamicModels?: readonly string[],
): readonly string[] {
  const ai = cliToAi(cli);
  const catalog = PLAN_CATALOG[ai];
  const planId = plans[ai];
  const matchedPlan = catalog.plans.find((p) => p.id === planId) ?? catalog.plans.find((p) => p.models.length > 0);
  const baseModels = matchedPlan?.models ?? [];
  const filteredDynamic = filterDynamicModelsForCli(cli, dynamicModels ?? []);
  const normalizedCurrent = cli === 'agy' ? splitModelEffortSuffix(currentModel).model : currentModel;
  return mergeDynamicModelOptions(baseModels, filteredDynamic, normalizedCurrent);
}

/** 부서 직접 편집에서 특정 역할 필드를 갱신한다(Head 전환 시 기존 Head 자동 Body 전환 · AI 변경 시 모델 자동 정합). */
export function applySetupRoleEdit(
  roles: readonly ProjectRoleSpec[],
  index: number,
  patch: Partial<ProjectRoleSpec>,
  plans: PersonalPlansConfig,
  dynamicModelsByCli?: Readonly<Partial<Record<CliId, readonly string[]>>>,
): readonly ProjectRoleSpec[] {
  const target = roles[index];
  if (!target) return roles;
  const nextCli = patch.cli ?? target.cli;
  const nextRank = patch.rank ?? target.rank;
  if (nextRank === 'Head' && !canCliLeadAsHead(nextCli)) return roles;

  let nextModel = patch.model ?? target.model;
  if (patch.cli !== undefined && patch.cli !== target.cli && patch.model === undefined) {
    nextModel = modelsForSetupCli(nextCli, plans, '', dynamicModelsByCli?.[nextCli])[0] ?? 'auto';
  }

  return roles.map((role, i) => {
    if (i === index) {
      return {
        ...role,
        ...patch,
        cli: nextCli,
        rank: nextRank,
        model: nextModel,
      };
    }
    if (patch.rank === 'Head' && role.rank === 'Head') {
      return { ...role, rank: 'Body' };
    }
    return role;
  });
}

export function validateSetupCustomRolesDraft(roles: readonly ProjectRoleSpec[]): string | null {
  if (roles.length === 0) return '역할이 비어 있습니다. Head를 최소 1명 지정하세요.';
  const heads = roles.filter((r) => r.rank === 'Head');
  if (heads.length !== 1) return '지휘실(Head)은 정확히 1명이어야 합니다.';
  if (!canCliLeadAsHead(heads[0]!.cli)) return `${CLI_LABEL[heads[0]!.cli]}는 Body 전용이라 Head를 맡을 수 없습니다.`;
  const seen = new Set<string>();
  for (const role of roles) {
    const dept = role.dept.trim();
    if (dept === '' || role.model.trim() === '' || role.effort.trim() === '') {
      return '부서 이름·모델·추론 수준은 비울 수 없습니다.';
    }
    if (seen.has(dept)) return `부서 이름이 중복됩니다 (${dept}). 서로 다른 이름을 입력해 주세요.`;
    seen.add(dept);
  }
  return null;
}

/* ───────────────────────── Props ───────────────────────── */

export interface SetupSessionViewProps {
  /** 원격 기기: 첨부 RPC가 PC 전용이라 첨부 UI를 숨긴다. */
  readonly attachmentsDisabled?: boolean;
  readonly state: SetupViewState;
  /** Step 1 인터뷰 대화 로그(과거 발화 순서대로). */
  readonly transcript?: readonly SetupTranscriptTurn[];
  /** 3단계 마법사에서 선택한 Set-UP 담당 AI/모델 표시 라벨(예: `Gemini 4 Neon (추천 선택)`). */
  readonly selectedModelLabel?: string;
  /** 실시간 CLI 모델 카탈로그(부서 직접 편집 드롭다운 최신 모델 표시용). */
  readonly dynamicModelsByCli?: Readonly<Partial<Record<CliId, readonly string[]>>>;
  /** 답변 전송. `false`를 돌려주면(메인 거부·실패) 입력과 첨부를 지우지 않는다. */
  readonly onSubmitAnswer?: (answer: string, attachments?: readonly SetupAttachmentInputDto[]) => void | boolean | Promise<void | boolean>;
  /** 초안 임시저장 구분 값(프로젝트 ID). 생략하면 프로젝트 이름을 쓴다. */
  readonly draftKey?: string;
  readonly onChangeInterviewDepth?: (depth: SetupViewInterviewDepth) => void;
  readonly onFinishInterviewEarly?: () => void;
  readonly onRevisePlan?: (feedback: string) => void;
  readonly onConfirmPlan?: () => void;
  readonly onSelectOrgMode?: (mode: SetupViewOrgMode) => void;
  readonly onSelectEfficiencyStage?: (stage: SetupViewEfficiencyStage) => void;
  readonly onUpdateCustomRoles?: (roles: readonly ProjectRoleSpec[]) => void;
  readonly onAcknowledgeNotice?: () => void;
  readonly onStartApply?: () => void;
  readonly onEmergencyStop?: () => void;
  readonly onEnterHead?: () => void;
  readonly onRetry?: () => void;
  /** 상단 비상구 선택 콜백: 나중에 이어서 하기 / 취소. */
  readonly onDeferSetup?: () => void;
  readonly onCancelSetup?: () => void;
  /** 2단계(조직도) → 1단계(기획) 복귀 콜백. */
  readonly onBackToPlanning?: () => void;
  /** 오류 화면 → 2단계(조직도) 복귀 콜백. */
  readonly onBackToOrgDesign?: () => void;
  /** 요약 카드 항목별 직접 수정 콜백(미전달 시 onRevisePlan으로 전달). */
  readonly onUpdatePlanDraft?: (patch: Partial<SetupViewPlanSummary>) => void;
  /** DEC-568: Set-UP 통합 사전 환경 준비 카드 연동용 선택 props. */
  readonly recommendedMcpIds?: readonly string[];
  readonly workspaceHints?: readonly string[];
  readonly envPresent?: Readonly<Record<string, boolean>>;
  readonly onInstallAndroidSdk?: () => void | Promise<void>;
  readonly onInstallAndroidEmulator?: () => void | Promise<void>;
  readonly onWarmupMcp?: (
    mcpIds: readonly string[],
  ) => void | Promise<Readonly<Record<string, boolean>> | void>;
}

/* ───────────────────────── 내부 하위 뷰 ───────────────────────── */

function ClarityProgress({ clarityPct }: { readonly clarityPct: number }) {
  const clamped = Math.max(0, Math.min(100, clarityPct));
  return (
    <div className="setup-clarity">
      <div className="setup-bp-head">
        <span>현재 기획 이해도</span>
        <span className="setup-clarity-value">{clamped}%</span>
      </div>
      <progress className="setup-clarity-bar" value={clamped} max={100} aria-label="기획 이해도" />
    </div>
  );
}

function AxisChips({ axes }: { readonly axes: SetupViewInterviewAxes }) {
  return (
    <ul className="setup-axis-list" aria-label="기획 파악 4축 체크">
      {AXIS_ORDER.map((axis) => {
        const ok = axes[axis];
        return (
          <li
            key={axis}
            className={`setup-axis-chip ${ok ? 'is-done' : 'is-missing'}${!ok && !REQUIRED_AXES.includes(axis) ? ' is-optional' : ''}`}
            aria-label={`${AXIS_LABELS[axis]} ${ok ? '확인됨' : '부족'}`}
          >
            <span className="setup-axis-mark" aria-hidden="true">{ok ? '✓' : '○'}</span>
            <span>{AXIS_LABELS[axis]}</span>
            {!ok && !REQUIRED_AXES.includes(axis) ? <span className="setup-axis-optional">(선택)</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

function RoleCard({
  role,
  editable = false,
  locked = false,
  plans,
  dynamicModelsByCli,
  onChange,
  onCommit,
  onRemove,
}: {
  readonly role: ProjectRoleSpec;
  readonly editable?: boolean;
  readonly locked?: boolean;
  readonly plans?: PersonalPlansConfig;
  readonly dynamicModelsByCli?: Readonly<Partial<Record<CliId, readonly string[]>>>;
  readonly onChange?: (patch: Partial<ProjectRoleSpec>, commitImmediately: boolean) => void;
  readonly onCommit?: () => void;
  readonly onRemove?: () => void;
}) {
  const isHead = role.rank === 'Head';
  if (editable && plans && onChange) {
    const cliOptions = activeSetupClis(plans, role.cli).filter((cli) => !isHead || canCliLeadAsHead(cli));
    const modelOptions = modelsForSetupCli(role.cli, plans, role.model, dynamicModelsByCli?.[role.cli]);
    const effortOptions: readonly string[] = SETUP_EFFORT_OPTIONS.includes(role.effort as (typeof SETUP_EFFORT_OPTIONS)[number])
      ? SETUP_EFFORT_OPTIONS
      : [role.effort, ...SETUP_EFFORT_OPTIONS];
    const headCapable = canCliLeadAsHead(role.cli);

    return (
      <div className={`setup-role-card is-editing ${isHead ? 'head' : 'body'}`}>
        <div className="setup-role-edit-row">
          <input
            type="text"
            className="input setup-role-input"
            aria-label="부서 이름"
            value={role.dept}
            disabled={locked}
            placeholder="부서 이름"
            onChange={(event) => onChange({ dept: event.target.value }, false)}
            onBlur={() => onCommit?.()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onCommit?.();
              }
            }}
          />
          <select
            className="select setup-role-select setup-role-rank"
            aria-label="직책"
            value={role.rank}
            disabled={locked || isHead || !headCapable}
            title={isHead ? '다른 부서를 Head로 지정하면 이 부서가 Body로 바뀝니다' : (!headCapable ? `${CLI_LABEL[role.cli]}는 Body 전용입니다` : '직책 선택')}
            onChange={(event) => onChange({ rank: event.target.value as ProjectRoleSpec['rank'] }, true)}
          >
            <option value="Head" disabled={!headCapable}>Head</option>
            <option value="Body">Body</option>
          </select>
          {onRemove ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm setup-role-remove"
              disabled={locked || isHead}
              title={isHead ? '지휘실(Head)은 최소 1명 유지해야 합니다' : '부서 삭제'}
              onClick={onRemove}
            >
              삭제
            </button>
          ) : null}
        </div>
        <div className="setup-role-edit-grid">
          <select
            className="select setup-role-select"
            aria-label="담당 AI"
            value={role.cli}
            disabled={locked}
            onChange={(event) => onChange({ cli: event.target.value as CliId }, true)}
          >
            {cliOptions.map((cli) => (
              <option key={cli} value={cli}>{CLI_LABEL[cli]}</option>
            ))}
          </select>
          <select
            className="select setup-role-select"
            aria-label="모델"
            value={role.model}
            disabled={locked}
            onChange={(event) => onChange({ model: event.target.value }, true)}
          >
            {modelOptions.map((model) => (
              <option key={model} value={model}>{formatRendererModelDisplayName(model)}</option>
            ))}
          </select>
          <select
            className="select setup-role-select"
            aria-label="추론 수준"
            value={role.effort}
            disabled={locked}
            onChange={(event) => onChange({ effort: event.target.value }, true)}
          >
            {effortOptions.map((effort) => (
              <option key={effort} value={effort}>{effort}</option>
            ))}
          </select>
        </div>
        <input
          type="text"
          className="input setup-role-input setup-role-scope-input"
          aria-label="담당 범위"
          value={role.scope ?? ''}
          disabled={locked}
          placeholder="담당 범위 (선택 · 예: 백엔드·API·테스트)"
          onChange={(event) => onChange({ scope: event.target.value }, false)}
          onBlur={() => onCommit?.()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              onCommit?.();
            }
          }}
        />
      </div>
    );
  }

  const modelLine = [CLI_LABEL[role.cli], formatRendererModelDisplayName(role.model), role.effort].filter((part) => part.trim() !== '').join(' · ');
  return (
    <div className={`setup-role-card ${isHead ? 'head' : 'body'}`}>
      <div className="setup-role-main">
        <div className="setup-role-title">
          <strong>{role.dept}</strong>
          <span className={`setup-badge ${isHead ? 'accent' : 'info'}`}>{isHead ? 'Head' : 'Body'}</span>
        </div>
        <span className="setup-role-model">{modelLine}</span>
        {role.scope ? <span className="setup-role-scope">담당 범위: {role.scope}</span> : null}
      </div>
      {onRemove ? (
        <button type="button" className="btn btn-ghost btn-sm setup-role-remove" onClick={onRemove}>
          삭제
        </button>
      ) : null}
    </div>
  );
}

function TranscriptLog({ turns }: { readonly turns: readonly SetupTranscriptTurn[] }) {
  if (turns.length === 0) {
    return <p className="setup-muted setup-transcript-empty">아직 기록된 대화가 없습니다. 아래 입력창에 답변을 보내 인터뷰를 시작하세요.</p>;
  }
  return (
    <div className="setup-transcript" aria-label="Set-UP 기획 파악 대화 로그">
      {turns.map((turn, index) => (
        <div key={`${turn.role}-${index}`} className={`setup-msg ${turn.role}`}>
          <div className="setup-msg-meta">
            <span>{turn.meta ?? (turn.role === 'ai' ? 'Set-UP 가이드' : '사용자')}</span>
            <span>{turn.role === 'ai' ? 'STEP 01' : '답변'}</span>
          </div>
          <div className="setup-msg-text">{turn.text}</div>
        </div>
      ))}
    </div>
  );
}

const INTERVIEW_DEPTHS: readonly { readonly id: SetupViewInterviewDepth; readonly label: string; readonly summary: string }[] = [
  { id: 'quick', label: '빠른 다듬기', summary: '2~3회 · 핵심만 빠르게' },
  { id: 'deep', label: '심층 기획 인터뷰', summary: '6~8회 · 빈틈없이 꼼꼼하게' },
];

export function SetupInterviewDepthToggle({ depth, disabled, onChange }: {
  readonly depth: SetupViewInterviewDepth;
  readonly disabled: boolean;
  readonly onChange?: (depth: SetupViewInterviewDepth) => void;
}) {
  return (
    <div className="setup-depth" role="group" aria-label="인터뷰 깊이">
      {INTERVIEW_DEPTHS.map((item) => (
        <button
          key={item.id}
          type="button"
          className="setup-depth-btn"
          aria-pressed={item.id === depth}
          disabled={disabled || onChange === undefined}
          onClick={() => {
            if (item.id !== depth) onChange?.(item.id);
          }}
        >
          <strong>{item.label}</strong>
          <span className="setup-depth-summary">{item.summary}</span>
        </button>
      ))}
    </div>
  );
}

export function SetupDecisionCard({ node, disabled, onSelect }: {
  readonly node: SetupViewDecisionNode;
  readonly disabled: boolean;
  readonly onSelect: (value: string) => void;
}) {
  return (
    <ul className="setup-decision-list" aria-label="추천 답변 선택지">
      {node.options.map((option) => (
        <li key={option.id}>
          <button type="button" className="setup-decision-option" disabled={disabled} onClick={() => onSelect(option.value)}>
            <span className="setup-decision-title">
              <strong>{option.label}</strong>
              {option.recommended === true ? <span className="setup-badge accent setup-decision-rec">추천</span> : null}
            </span>
            {option.description ? <span className="setup-decision-desc">{option.description}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

function AnswerComposer({
  draftKey,
  onSubmitAnswer,
  attachmentsDisabled = false,
}: {
  readonly attachmentsDisabled?: boolean;
  readonly draftKey: string;
  readonly onSubmitAnswer: SetupSessionViewProps['onSubmitAnswer'];
}) {
  const [text, setText] = useState(() => readSetupDraft(draftKey));
  const [files, setFiles] = useState<readonly File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const mounted = useRef(true);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const guard = useMemo(() => createImeGuard(), []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const update = (next: string) => {
    setText(next);
    writeSetupDraft(draftKey, next);
  };
  const addFiles = (added: readonly File[]) => {
    if (attachmentsDisabled || added.length === 0 || sendingRef.current) return;
    const merged = mergeSetupFiles(files, added);
    setFiles(merged.files);
    setError(merged.error);
  };

  const submit = async () => {
    const answer = text.trim();
    if ((answer === '' && files.length === 0) || !onSubmitAnswer || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      const attachments = await Promise.all(files.map((file) => toSetupAttachment(file)));
      const accepted = attachments.length > 0 ? await onSubmitAnswer(answer, attachments) : await onSubmitAnswer(answer);
      if (accepted === false) {
        if (mounted.current) setError('답변을 보내지 못했습니다. 입력한 내용과 첨부는 그대로 두었습니다.');
        return;
      }
      writeSetupDraft(draftKey, ''); // 답변 뒤 다음 단계로 넘어가 이 입력창이 사라졌어도 초안은 지운다.
      if (!mounted.current) return;
      setText('');
      setFiles([]);
    } catch {
      if (mounted.current) setError('첨부 파일을 읽지 못했습니다. 파일을 다시 첨부해 주세요.');
    } finally {
      sendingRef.current = false;
      if (mounted.current) setSending(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const key = { key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode };
    if (guard.shouldSubmit(key)) {
      e.preventDefault();
      void submit();
      return;
    }
    if (e.key !== 'Enter' || !e.shiftKey || !guard.shouldSubmit({ ...key, shiftKey: false })) return;
    const field = e.currentTarget;
    const list = applyAutoListContinuation(field.value, field.selectionStart, field.selectionEnd);
    if (list === null || list.nextText.length > SETUP_ANSWER_MAX_LENGTH) return;
    e.preventDefault();
    update(list.nextText);
    requestAnimationFrame(() => {
      if (fieldRef.current === field && field.value === list.nextText) field.setSelectionRange(list.nextCursor, list.nextCursor);
    });
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const images = [...(e.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) return;
    e.preventDefault();
    addFiles(images);
  };
  const onDragOver = (e: DragEvent<HTMLFormElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    setDragOver(true);
  };
  const onDrop = (e: DragEvent<HTMLFormElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    setDragOver(false);
    addFiles([...e.dataTransfer.files]);
  };

  return (
    <form
      className={`setup-composer v201-setup-composer${dragOver ? ' is-drag-over' : ''}`}
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        void submit();
      }}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <label className="setup-sr-only" htmlFor="setup-answer-input">인터뷰 답변 입력</label>
      <textarea
        ref={fieldRef}
        id="setup-answer-input"
        className="textarea setup-composer-input v201-setup-answer"
        rows={4}
        maxLength={SETUP_ANSWER_MAX_LENGTH}
        value={text}
        readOnly={sending}
        onChange={(e) => update(e.target.value)}
        onKeyDown={onKeyDown}
        onCompositionStart={() => guard.compositionStart()}
        onCompositionEnd={() => guard.compositionEnd()}
        onPaste={onPaste}
        placeholder="무엇을 만들고 싶은지, 꼭 필요한 기능이 무엇인지 자유롭게 적어 주세요. 긴 기획서를 그대로 붙여넣어도 됩니다."
      />
      {files.length > 0 ? (
        <ul className="v201-setup-files" aria-label="첨부 파일 목록">
          {files.map((file, index) => {
            const view = describeAttachment({ kind: 'file', name: file.name, sizeBytes: file.size });
            return (
              <li key={`${file.name}-${index}`} className="v201-setup-file">
                <span aria-hidden="true">{view.icon}</span>
                <span className="v201-setup-file-name" title={view.name}>{view.name}</span>
                <span className="muted">{view.size}</span>
                <button
                  type="button"
                  className="link-btn"
                  aria-label={`${view.name} 첨부 제거`}
                  disabled={sending}
                  onClick={() => setFiles((prev) => prev.filter((item) => item !== file))}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {error !== null ? <p className="v201-msg is-err" role="alert">{error}</p> : null}
      <div className="v201-setup-composer-bar">
        <input
          ref={pickerRef}
          type="file"
          className="setup-sr-only"
          accept="*/*"
          multiple
          tabIndex={-1}
          aria-label="첨부할 파일 선택"
          onChange={(e) => {
            addFiles([...(e.target.files ?? [])]);
            e.target.value = ''; // 같은 파일을 다시 고를 수 있게 비운다.
          }}
        />
        {!attachmentsDisabled && (
          <button type="button" className="btn btn-sm" disabled={sending} onClick={() => pickerRef.current?.click()}>📎 파일 첨부</button>
        )}
        <span className="setup-muted setup-hint">
          {attachmentsDisabled
            ? '파일 첨부는 집 PC에서만 할 수 있습니다 · Shift+Enter 줄바꿈'
            : '파일을 끌어다 놓거나 Ctrl+V로 이미지를 붙여넣을 수 있습니다 · Shift+Enter 줄바꿈'}
        </span>
        <span className="v201-setup-count">
          {text.length.toLocaleString('ko-KR')} / {SETUP_ANSWER_MAX_LENGTH.toLocaleString('ko-KR')}자
        </span>
        <button type="submit" className="btn btn-accent" disabled={sending}>답변 보내기</button>
      </div>
    </form>
  );
}

type EditablePlanField = 'goal' | 'audience' | 'mvpFeatures' | 'stackAndConstraints' | 'outOfScope';

function PlanSummaryCard({
  plan,
  revisionCount,
  locked = false,
  onSaveField,
}: {
  readonly plan: SetupViewPlanSummary;
  readonly revisionCount: number;
  readonly locked?: boolean;
  readonly onSaveField?: (field: EditablePlanField, label: string, rawValue: string) => void;
}) {
  const [editingField, setEditingField] = useState<EditablePlanField | null>(null);
  const [fieldDraft, setFieldDraft] = useState('');
  const dash = (value: string): string => (value.trim() === '' ? SETUP_EMPTY_VALUE : value);

  const beginEdit = (field: EditablePlanField, initialValue: string) => {
    setEditingField(field);
    setFieldDraft(initialValue);
  };

  const commitEdit = (field: EditablePlanField, label: string) => {
    onSaveField?.(field, label, fieldDraft);
    setEditingField(null);
    setFieldDraft('');
  };

  const renderEditableCell = (
    field: EditablePlanField,
    label: string,
    display: ReactNode,
    initialValue: string,
    wide = false,
  ) => (
    <div className={`setup-plan-cell${wide ? ' setup-plan-cell-wide' : ''}`}>
      <div className="row-between">
        <h3>{label}</h3>
        {onSaveField && !locked && editingField !== field && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label={`${label} 직접 수정`}
            onClick={() => beginEdit(field, initialValue)}
          >
            직접 수정
          </button>
        )}
      </div>
      {editingField === field ? (
        <div className="stack stack-tight">
          <textarea
            className="textarea"
            rows={wide ? 3 : 2}
            aria-label={`${label} 편집`}
            value={fieldDraft}
            onChange={(e) => setFieldDraft(e.target.value)}
          />
          <div className="row">
            <button type="button" className="btn btn-sm btn-accent" onClick={() => commitEdit(field, label)}>
              저장
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditingField(null)}>
              취소
            </button>
          </div>
        </div>
      ) : (
        display
      )}
    </div>
  );

  return (
    <section className="setup-plan-card" aria-label="이해한 기획 요약 카드">
      <header className="setup-plan-card-head">
        <div>
          <h2 className="setup-plan-card-title">이해한 기획 요약 카드</h2>
          <p className="setup-plan-card-topic">주제: {dash(plan.topic)}</p>
        </div>
        <span className="setup-badge accent">수정 {revisionCount}차</span>
      </header>
      <div className="setup-plan-grid">
        {renderEditableCell('goal', '목표', <p>{dash(plan.goal)}</p>, plan.goal)}
        {renderEditableCell('audience', '대상 사용자', <p>{dash(plan.audience)}</p>, plan.audience)}
        {renderEditableCell(
          'mvpFeatures',
          '핵심 MVP 기능',
          plan.mvpFeatures.length > 0 ? (
            <ul className="setup-plan-features">
              {plan.mvpFeatures.map((feature, index) => (
                <li key={`${feature}-${index}`}>{feature}</li>
              ))}
            </ul>
          ) : (
            <p>{dash('')}</p>
          ),
          plan.mvpFeatures.join('\n'),
          true,
        )}
        {renderEditableCell('stackAndConstraints', '기술 스택 · 제약', <p>{dash(plan.stackAndConstraints)}</p>, plan.stackAndConstraints)}
        {renderEditableCell('outOfScope', '제외 범위', <p>{dash(plan.outOfScope)}</p>, plan.outOfScope)}
      </div>
    </section>
  );
}

function ApplyChecklist({ steps }: { readonly steps: readonly SetupViewApplyStep[] }) {
  return (
    <ol className="setup-progress-list" aria-label="자동 셋업 5단계 진행 목록">
      {SETUP_VIEW_APPLY_STEP_IDS.map((id, index) => {
        const status = applyStepStatusOf(steps, id);
        return (
          <li key={id} className={`setup-prog-item is-${status}`} data-apply-step={id}>
            <span className="setup-prog-step-no">{index + 1}.</span>
            <span className="setup-prog-label">{applyStepLabel(id)}</span>
            <span className={`setup-badge setup-prog-status ${status === 'done' ? 'done' : status === 'running' ? 'accent' : status === 'aborted' ? 'danger' : ''}`}>
              {applyStepStatusLabel(status)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function EfficiencyStageSlider({
  org,
  locked,
  onSelectEfficiencyStage,
  onSelectOrgMode,
}: {
  readonly org: SetupViewOrgState;
  readonly locked: boolean;
  readonly onSelectEfficiencyStage?: (stage: SetupViewEfficiencyStage) => void;
  readonly onSelectOrgMode?: (mode: SetupViewOrgMode) => void;
}) {
  const stage = efficiencyStageOf(org);
  const meta = efficiencyStageMeta(stage);
  const recommended = org.recommendedEfficiencyStage;
  const custom = org.mode === 'custom';
  const sessionLabel = org.roles.length > 0 ? `${org.roles.length}개` : SETUP_EMPTY_VALUE;
  return (
    <section className="setup-eff" aria-label="작업 속도와 토큰 절약">
      <div className="setup-eff-ends">
        <span>작업 속도</span>
        <span>토큰 절약</span>
      </div>
      <div className="setup-eff-slider">
        <input
          type="range"
          className="setup-eff-range"
          min={0}
          max={4}
          step={1}
          value={efficiencyRangeValue(stage)}
          aria-valuemin={0}
          aria-valuemax={4}
          aria-valuenow={efficiencyRangeValue(stage)}
          aria-valuetext={`${stage}단계 ${meta.label}`}
          aria-label="작업 속도와 토큰 절약"
          disabled={locked || onSelectEfficiencyStage === undefined}
          onChange={(event) => onSelectEfficiencyStage?.(efficiencyStageFromRange(Number(event.target.value)))}
        />
      </div>
      <div className="setup-eff-ticks">
        {SETUP_EFFICIENCY_STAGE_META.map((item, index) => {
          const active = item.stage === stage;
          return (
            <button
              key={item.stage}
              type="button"
              className={`setup-eff-tick${active ? ' is-active' : ''}`}
              data-i={index}
              data-stage={item.stage}
              aria-pressed={active}
              disabled={locked || onSelectEfficiencyStage === undefined}
              onClick={() => onSelectEfficiencyStage?.(item.stage)}
            >
              <span className="setup-eff-tick-label">{item.stage} {item.label}</span>
              {recommended === item.stage ? <span className="setup-eff-rec">추천</span> : null}
            </button>
          );
        })}
      </div>
      <div className="setup-eff-readout">
        <div className="setup-eff-now">
          <strong>{stage}단계 · {meta.label}</strong>
          <p>{meta.summary}</p>
        </div>
        {recommended !== undefined ? (
          <div className="setup-eff-reason">
            <p>{org.recommendedEfficiencyReason?.trim() || `${recommended}단계를 추천합니다.`}</p>
            {stage !== recommended && onSelectEfficiencyStage ? (
              <button
                type="button"
                className="btn btn-sm"
                disabled={locked}
                onClick={() => onSelectEfficiencyStage(recommended)}
              >
                추천으로 되돌리기
              </button>
            ) : null}
          </div>
        ) : null}
        <dl className="setup-eff-metrics">
          <div>
            <dt>예상 속도</dt>
            <dd>{meta.speed}</dd>
          </div>
          <div>
            <dt>토큰·한도</dt>
            <dd>{meta.tokens}</dd>
          </div>
          <div>
            <dt>편성 세션</dt>
            <dd>{sessionLabel}</dd>
          </div>
        </dl>
        <button
          type="button"
          className={`btn setup-custom-toggle${custom ? ' is-active' : ''}`}
          aria-pressed={custom}
          disabled={locked || onSelectOrgMode === undefined}
          onClick={() => onSelectOrgMode?.(custom ? 'recommended' : 'custom')}
        >
          부서 직접 편집
        </button>
      </div>
    </section>
  );
}

/* ───────────────────────── 메인 컴포넌트 ───────────────────────── */

export function createCustomRole(roles: readonly ProjectRoleSpec[]): ProjectRoleSpec {
  const cli: CliId = roles[0]?.cli ?? 'claude';
  const model = roles.find((role) => role.cli === cli && role.model.trim() !== '')?.model
    ?? PLAN_CATALOG[cliToAi(cli)].plans[0]?.models[0]
    ?? 'auto';
  const departments = new Set(roles.map((role) => role.dept.trim()));
  let number = roles.length + 1;
  while (departments.has(`커스텀 역할 ${number}`)) number += 1;
  return { rank: 'Body', dept: `커스텀 역할 ${number}`, cli, model, effort: 'medium' };
}

export function SetupSessionView(props: SetupSessionViewProps) {
  const {
    state,
    transcript = [],
    selectedModelLabel,
    dynamicModelsByCli,
    onSubmitAnswer,
    draftKey,
    onChangeInterviewDepth,
    onFinishInterviewEarly,
    onRevisePlan,
    onConfirmPlan,
    onSelectOrgMode,
    onSelectEfficiencyStage,
    onUpdateCustomRoles,
    onAcknowledgeNotice,
    onStartApply,
    onEmergencyStop,
    onEnterHead,
    onRetry,
    onDeferSetup,
    onCancelSetup,
    onBackToPlanning,
    onBackToOrgDesign,
    onUpdatePlanDraft,
    recommendedMcpIds,
    workspaceHints,
    envPresent,
    onInstallAndroidSdk,
    onInstallAndroidEmulator,
    onWarmupMcp,
  } = props;

  const [feedback, setFeedback] = useState('');
  const [errorCopied, setErrorCopied] = useState(false);
  const { interview, org } = state;
  const [draftRoles, setDraftRoles] = useState<readonly ProjectRoleSpec[]>(() => org.roles);
  const [customRoleError, setCustomRoleError] = useState<string | null>(null);
  const draftRolesRef = useRef<readonly ProjectRoleSpec[]>(org.roles);
  useEffect(() => {
    draftRolesRef.current = org.roles;
    setDraftRoles(org.roles);
    setCustomRoleError(null);
  }, [org.roles, org.mode]);
  const envNeeds = detectProjectEnvNeeds({
    topic: interview.planDraft.topic,
    summary: [
      interview.planDraft.goal,
      interview.planDraft.stackAndConstraints,
      ...interview.planDraft.mvpFeatures,
    ].join(' '),
    mcpIds: recommendedMcpIds,
    workspaceHints,
  });
  const decisionNode = state.step === 1 ? interview.currentNode : null;
  const locked = state.locked || state.phase === 'applying';
  const startAllowed = canStartSetupApply(org) && !locked;
  const confirmAllowed = canConfirmPlan(state);

  /* 선택지 클릭과 직접 입력이 겹쳐 답변이 두 번 가지 않게 한 번에 하나만 보낸다. */
  const answeringRef = useRef(false);
  const [answering, setAnswering] = useState(false);
  const [optionError, setOptionError] = useState<string | null>(null);
  const submitAnswer: SetupSessionViewProps['onSubmitAnswer'] = onSubmitAnswer && (async (answer, attachments) => {
    if (answeringRef.current) return false;
    answeringRef.current = true;
    setAnswering(true);
    setOptionError(null);
    try {
      return await (attachments ? onSubmitAnswer(answer, attachments) : onSubmitAnswer(answer));
    } finally {
      answeringRef.current = false;
      setAnswering(false);
    }
  });
  const selectOption = async (value: string) => {
    let accepted: void | boolean = false;
    try {
      accepted = await submitAnswer?.(value);
    } catch {
      // 아래에서 실패로 안내한다.
    }
    if (accepted === false) setOptionError('답변을 보내지 못했습니다. 다시 선택해 주세요.');
  };

  const submitFeedback = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = feedback.trim();
    if (text === '' || !onRevisePlan) return;
    onRevisePlan(text);
    setFeedback('');
  };

  const commitDraftRoles = (nextRoles: readonly ProjectRoleSpec[]) => {
    if (!onUpdateCustomRoles) return;
    const normalized = nextRoles.map((role) => {
      const { scope: rawScope, ...rest } = role;
      const trimmedScope = rawScope?.trim() ?? '';
      return {
        ...rest,
        dept: role.dept.trim(),
        model: role.model.trim(),
        effort: role.effort.trim(),
        ...(trimmedScope !== '' ? { scope: trimmedScope } : {}),
      };
    });
    const error = validateSetupCustomRolesDraft(normalized);
    if (error !== null) {
      setCustomRoleError(error);
      return;
    }
    setCustomRoleError(null);
    onUpdateCustomRoles(normalized);
  };

  const editCustomRole = (index: number, patch: Partial<ProjectRoleSpec>, commitImmediately: boolean) => {
    const next = applySetupRoleEdit(draftRolesRef.current, index, patch, state.plans, dynamicModelsByCli);
    draftRolesRef.current = next;
    setDraftRoles(next);
    if (commitImmediately) {
      commitDraftRoles(next);
    } else {
      const error = validateSetupCustomRolesDraft(next);
      setCustomRoleError(error);
    }
  };

  const addCustomRole = () => {
    if (!onUpdateCustomRoles) return;
    const next = [...draftRolesRef.current, createCustomRole(draftRolesRef.current)];
    draftRolesRef.current = next;
    setDraftRoles(next);
    commitDraftRoles(next);
  };

  const removeCustomRole = (index: number) => {
    if (!onUpdateCustomRoles) return;
    const next = draftRolesRef.current.filter((_, i) => i !== index);
    draftRolesRef.current = next;
    setDraftRoles(next);
    commitDraftRoles(next);
  };

  const handleSavePlanField = (field: EditablePlanField, label: string, rawValue: string) => {
    const trimmed = rawValue.trim();
    if (onUpdatePlanDraft) {
      if (field === 'mvpFeatures') {
        const items = trimmed
          .split(/\r?\n|,/)
          .map((item) => item.trim())
          .filter((item) => item !== '');
        onUpdatePlanDraft({ mvpFeatures: items });
      } else {
        onUpdatePlanDraft({ [field]: trimmed });
      }
      return;
    }
    if (onRevisePlan && trimmed !== '') {
      onRevisePlan(`${label} 수정: ${trimmed}`);
    }
  };

  const copyLastError = async () => {
    const text = state.lastError && state.lastError.trim() !== ''
      ? state.lastError
      : '알 수 없는 오류가 발생했습니다.';
    try {
      await globalThis.navigator?.clipboard?.writeText?.(text);
      setErrorCopied(true);
      window.setTimeout(() => setErrorCopied(false), 1800);
    } catch {
      setErrorCopied(false);
    }
  };

  /* 좌측 가이드 팬 헤더 */
  const guidePaneTitle = (() => {
    switch (state.phase) {
      case 'interviewing':
      case 'plan-review':
        return '1단계 · 기획 파악';
      case 'org-design':
      case 'notice-pending':
        return '2단계 · 조직도 · 시작 안내';
      case 'applying':
        return '3단계 · 자동 셋업 실행 로그';
      case 'completed':
        return '4단계 · Set-UP 퇴장 및 지휘실(Head) 자동 인계';
      case 'aborted':
        return 'E-STOP 안전 중단';
      case 'error':
        return '셋업 오류 안내';
    }
  })();

  const guidePanePill = (() => {
    switch (state.phase) {
      case 'interviewing':
        return { text: '인터뷰 진행 중', cls: 'info' };
      case 'plan-review':
        return { text: '요약 카드 확인 중', cls: 'accent' };
      case 'org-design':
        return { text: '조직도 설계 중', cls: 'accent' };
      case 'notice-pending':
        return { text: '안내 확인 완료', cls: 'accent' };
      case 'applying':
        return { text: '자동 준비 진행 중', cls: 'warn' };
      case 'completed':
        return { text: 'Head 인계 완료', cls: 'done' };
      case 'aborted':
        return { text: '중단됨', cls: 'danger' };
      case 'error':
        return { text: '오류', cls: 'danger' };
    }
  })();

  const showLockBanner = state.phase === 'applying' || state.locked;

  return (
    <div className="setup-view">
      {/* 상단 Set-UP 세션 헤더 — 카드 테두리·단계 배지 없음 */}
      <header className="setup-header">
        <div className="row-between">
          <div>
            <h1 className="setup-project-name">{state.projectName}</h1>
            <p className="setup-header-sub">
              {selectedModelLabel && selectedModelLabel.trim() !== ''
                ? `Set-UP 세션 · ${selectedModelLabel.trim()}`
                : 'Set-UP 세션'}
            </p>
          </div>
          {!locked && (onDeferSetup || onCancelSetup) && (
            <div className="row">
              {onDeferSetup && (
                <button type="button" className="btn btn-sm" onClick={onDeferSetup}>
                  나중에 이어서 하기
                </button>
              )}
              {onCancelSetup && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={onCancelSetup}>
                  취소
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* 4단계 수평 진행 레일 */}
      <ol className="setup-stepper" aria-label="Set-UP 진행 단계">
        {([1, 2, 3, 4] as const).map((step) => {
          const visual = stepVisualState(step, state);
          const isCurrent = step === state.step;
          return (
            <li
              key={step}
              className={`setup-step-rail is-${visual}`}
              data-step={step}
              aria-current={isCurrent ? 'step' : undefined}
              aria-label={`${step} ${setupStepLabel(step)} ${stepStatusText(step, state)}`}
            >
              <span className="setup-step-num">{step}</span>
              {step < 4 ? <span className="setup-step-conn" aria-hidden="true">—</span> : null}
            </li>
          );
        })}
      </ol>

      {/* Step 3 자동 준비 안내 배너 */}
      {showLockBanner ? (
        <div className="setup-lock-banner" role="alert">
          <div className="setup-lock-text">
            <strong>자동 셋업 진행 중 — 잠시만 기다려 주세요</strong>
            <span>협업 문서(_ai_hub/ · PLAN.md · ROSTER.md)와 부서 세션을 자동으로 준비하고 있습니다. 필요하면 E-STOP으로 즉시 안전 중단할 수 있습니다.</span>
          </div>
        </div>
      ) : null}

      {/* 2단 레이아웃: 좌측 가이드 / 우측 실시간 셋업 설계도 */}
      <div className="setup-grid">
        <section className="setup-pane setup-guide-pane" aria-label="Set-UP 단계별 가이드">
          <div className="setup-pane-head">
            <div className="setup-pane-titles">
              <span>{guidePaneTitle}</span>
              <p className="setup-pane-sub">{STEP_DESCRIPTIONS[state.step]}</p>
            </div>
            <span className={`setup-badge ${guidePanePill.cls}`}>{guidePanePill.text}</span>
          </div>
          <div className="setup-pane-body">

            {/* ── Step 1: interviewing ── */}
            {state.phase === 'interviewing' ? (
              <>
                {state.step === 1 ? (
                  <SetupInterviewDepthToggle depth={interview.depth ?? 'quick'} disabled={answering} onChange={onChangeInterviewDepth} />
                ) : null}
                <TranscriptLog turns={transcript} />
                <div className="setup-question-box" aria-label="AI의 다음 인터뷰 질문">
                  <div className="setup-question-label">
                    다음 질문 · 라운드 {interview.round}{interview.maxRounds !== undefined ? ` / 최대 ${interview.maxRounds}` : ''}
                  </div>
                  <p className="setup-question-text">
                    {decisionNode?.question ?? interview.lastQuestion ?? '다음 질문을 준비하고 있습니다.'}
                  </p>
                  {decisionNode?.roundHint ? <p className="setup-muted setup-hint">{decisionNode.roundHint}</p> : null}
                  {decisionNode ? (
                    <SetupDecisionCard
                      node={decisionNode}
                      disabled={answering || onSubmitAnswer === undefined}
                      onSelect={(value) => void selectOption(value)}
                    />
                  ) : null}
                  {optionError !== null ? <p className="setup-role-error" role="alert">{optionError}</p> : null}
                </div>
                {state.step === 1 && interview.canFinishEarly === true && onFinishInterviewEarly ? (
                  <div className="setup-finish-early">
                    <span>목표와 핵심 기능이 정리되었습니다. 지금 검토 화면으로 넘어갈 수 있습니다.</span>
                    <button type="button" className="btn btn-accent" disabled={answering} onClick={() => onFinishInterviewEarly()}>
                      기획 정리 바로 마치기
                    </button>
                  </div>
                ) : null}
                {missingRequiredAxisLabels(interview.axes).length > 0 ? (
                  <div className="setup-missing-axes" aria-label="부족한 기획 항목">
                    <span className="setup-missing-title">아직 부족한 항목:</span>
                    {missingRequiredAxisLabels(interview.axes).map((label) => (
                      <span key={label} className="setup-badge warn">{label}</span>
                    ))}
                  </div>
                ) : null}
                <AnswerComposer key={draftKey ?? state.projectName} draftKey={draftKey ?? state.projectName} onSubmitAnswer={submitAnswer}
                  attachmentsDisabled={props.attachmentsDisabled} />
                <p className="setup-muted setup-hint">
                  무엇(What) — 목표와 핵심 기능 — 만 알려 주시면 이해도가 {SETUP_VIEW_CLARITY_THRESHOLD}% 이상이 되어 요약 카드가 열립니다. 대상 사용자·기술 스택은 적지 않아도 됩니다.
                </p>
              </>
            ) : null}

            {/* ── Step 1: plan-review ── */}
            {state.phase === 'plan-review' ? (
              <>
                <TranscriptLog turns={transcript} />
                <PlanSummaryCard
                  plan={interview.planDraft}
                  revisionCount={interview.revisionCount}
                  locked={locked}
                  onSaveField={onUpdatePlanDraft || onRevisePlan ? handleSavePlanField : undefined}
                />
                <form className="setup-feedback-form" onSubmit={submitFeedback}>
                  <label className="setup-field-label" htmlFor="setup-feedback-input">
                    요약에서 고칠 부분을 알려주세요 (수정하면 다시 요약합니다)
                  </label>
                  <textarea
                    id="setup-feedback-input"
                    className="textarea setup-feedback-input"
                    value={feedback}
                    onChange={(event) => setFeedback(event.target.value)}
                    placeholder="예: 알림 기능은 이번 범위에서 빼고, 대상 사용자는 팀 내부로 한정해 주세요."
                    rows={3}
                  />
                  <div className="setup-action-row">
                    <button type="submit" className="btn" disabled={locked}>수정 요청</button>
                    <button
                      type="button"
                      className="btn btn-accent"
                      disabled={!confirmAllowed}
                      onClick={onConfirmPlan}
                    >
                      이대로 확정 · 2단계로
                    </button>
                  </div>
                  {!confirmAllowed ? (
                    <p className="setup-muted setup-hint">
                      이해도 {interview.clarityPct}% — {SETUP_VIEW_CLARITY_THRESHOLD}% 이상일 때만 확정할 수 있습니다.
                    </p>
                  ) : null}
                </form>
              </>
            ) : null}

            {/* ── Step 2: org-design / notice-pending ── */}
            {state.phase === 'org-design' || state.phase === 'notice-pending' ? (
              <>
                <EfficiencyStageSlider
                  org={org}
                  locked={locked}
                  onSelectEfficiencyStage={onSelectEfficiencyStage}
                  onSelectOrgMode={onSelectOrgMode}
                />

                {org.tradeoffsNote.trim() !== '' ? (
                  <div className="setup-tradeoffs" aria-label="조직 구성 장단점 안내">
                    <div className="setup-tradeoffs-title">구성별 장단점 안내</div>
                    <ul className="setup-tradeoffs-list">
                      {org.tradeoffsNote.split('\n').map((line, index) => (
                        line.trim() === '' ? null : <li key={index}>{line}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="setup-role-section">
                  <div className="setup-section-label">
                    현재 편성된 역할 ({(org.mode === 'custom' ? draftRoles : org.roles).length}개)
                    {org.mode === 'custom' ? ' · 직접 편집 중' : ''}
                  </div>
                  {(org.mode === 'custom' ? draftRoles : org.roles).length > 0 ? (
                    <div className="setup-role-list">
                      {(org.mode === 'custom' ? draftRoles : org.roles).map((role, index) => (
                        <RoleCard
                          key={org.mode === 'custom' ? `custom-role-${index}` : `${role.rank}-${role.dept}-${index}`}
                          role={role}
                          editable={org.mode === 'custom' && onUpdateCustomRoles !== undefined}
                          locked={locked}
                          plans={state.plans}
                          dynamicModelsByCli={dynamicModelsByCli}
                          onChange={org.mode === 'custom' && onUpdateCustomRoles ? (patch, immediate) => editCustomRole(index, patch, immediate) : undefined}
                          onCommit={org.mode === 'custom' && onUpdateCustomRoles ? () => commitDraftRoles(draftRolesRef.current) : undefined}
                          onRemove={org.mode === 'custom' && onUpdateCustomRoles ? () => removeCustomRole(index) : undefined}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="setup-muted">{SETUP_EMPTY_VALUE}</p>
                  )}
                  {customRoleError !== null ? (
                    <p className="setup-role-error" role="alert">{customRoleError}</p>
                  ) : null}
                  {org.mode === 'custom' && onUpdateCustomRoles ? (
                    <button type="button" className="btn btn-sm setup-role-add" disabled={locked} onClick={addCustomRole}>
                      + 커스텀 역할 추가
                    </button>
                  ) : null}
                </div>

                <section className="setup-notice-card" aria-label="3단계 자동 셋업 시작 전 안내">
                  <strong className="setup-notice-title">3단계 자동 셋업 시작 전 안내</strong>
                  <ul className="setup-notice-list">
                    {SETUP_VIEW_NOTICE_ITEMS.map((item) => (
                      <li key={item.key}>
                        <strong>{item.title}:</strong> {item.body}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className={`btn setup-ack-btn${org.noticeAcknowledged ? ' is-ack' : ''}`}
                    aria-pressed={org.noticeAcknowledged}
                    disabled={org.noticeAcknowledged || locked}
                    onClick={onAcknowledgeNotice}
                  >
                    {org.noticeAcknowledged
                      ? '✓ 시작 안내 확인 완료'
                      : '위 안내를 확인했습니다'}
                  </button>
                </section>

                <div className="setup-start-row">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={locked || onBackToPlanning === undefined}
                    onClick={onBackToPlanning}
                  >
                    ← 1단계 기획으로 돌아가기
                  </button>
                  <button
                    type="button"
                    className="btn btn-accent setup-start-btn"
                    disabled={!startAllowed}
                    onClick={onStartApply}
                  >
                    자동 셋업 시작
                  </button>
                  {!startAllowed ? (
                    <span className="setup-muted setup-hint">
                      안내를 확인하고 역할을 편성해야 자동 셋업을 시작할 수 있습니다.
                    </span>
                  ) : null}
                </div>
              </>
            ) : null}

            {/* ── Step 3: applying ── */}
            {state.phase === 'applying' ? (
              <>
                <div className="setup-msg ai">
                  <div className="setup-msg-meta">
                    <span>Set-UP 자동 실행 엔진</span>
                    <span>STEP 03 · 잠금 모드</span>
                  </div>
                  <div className="setup-msg-text">
                    공고 확인이 완료되어 <strong>{state.projectName}</strong> 프로젝트의 협업 백엔드와 세션을 순서대로 구성하고 있습니다.
                  </div>
                </div>
                <ApplyChecklist steps={state.applySteps} />
                <div className="setup-locked-composer">
                  <label className="setup-sr-only" htmlFor="setup-locked-input">자동 셋업 중 입력 잠김</label>
                  <input
                    id="setup-locked-input"
                    className="input setup-composer-input"
                    type="text"
                    disabled
                    placeholder="자동 셋업 진행 중에는 입력할 수 없습니다 (중단은 E-STOP 사용)"
                  />
                  <button type="button" className="btn" disabled>전송</button>
                </div>
              </>
            ) : null}

            {/* ── Step 4: completed ── */}
            {state.phase === 'completed' ? (
              <>
                <section className="setup-handover-hero" aria-label="Set-UP 세션 퇴장 완료">
                  <h2>Set-UP 세션 퇴장 완료</h2>
                  <p>
                    <strong>{state.projectName}</strong> 프로젝트 셋업이 모두 끝났습니다.
                    {state.retired ? ' 임시 Set-UP 세션은 안전하게 퇴장했고, 전체 대화는 ' : ' 전체 대화는 '}
                    <code className="setup-file-path">_ai_hub/00_plan/SETUP_TRANSCRIPT.md</code>에 보관되었습니다.
                  </p>
                </section>
                <section className="setup-handover-card" aria-label="공식 Head 첫 인사 인계 카드">
                  <div className="setup-handover-card-head">공식 Head 첫 인사 인계</div>
                  <pre className="setup-handover-prompt">
                    {state.handoverPrompt.trim() === '' ? '공식 Head 인계 인사가 준비되었습니다.' : state.handoverPrompt}
                  </pre>
                </section>
                <div className="setup-action-row">
                  <button type="button" className="btn btn-accent setup-enter-head" onClick={onEnterHead}>
                    공식 지휘실(Head)로 입장
                  </button>
                </div>
              </>
            ) : null}

            {/* ── 예외: aborted ── */}
            {state.phase === 'aborted' ? (
              <>
                <section className="setup-aborted-banner" role="status">
                  <h2>E-STOP으로 안전 중단됨 (이미 생성된 파일은 보존)</h2>
                  <p>자동 셋업이 즉시 멈췄습니다. 이미 만들어 둔 파일은 삭제하지 않았습니다.</p>
                </section>
                <div className="setup-section-label">중단 시점의 세부 단계 상태</div>
                <ApplyChecklist steps={state.applySteps} />
                <div className="setup-action-row">
                  <button
                    type="button"
                    className="btn btn-accent"
                    disabled={onRetry === undefined}
                    onClick={onRetry}
                  >
                    재시도 / 돌아가기
                  </button>
                </div>
              </>
            ) : null}

            {/* ── 예외: error ── */}
            {state.phase === 'error' ? (
              <>
                <section className="setup-error-banner" role="alert">
                  <h2>셋업 중 오류가 발생했습니다</h2>
                  <p className="setup-error-message selectable">
                    {state.lastError && state.lastError.trim() !== ''
                      ? state.lastError
                      : '알 수 없는 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'}
                  </p>
                  <p className="setup-muted setup-hint">
                    문제가 계속되면 2단계로 돌아가 구성을 확인하거나 오류 내용을 복사해 점검해 주세요. 이미 만든 파일은 그대로 남아 있습니다.
                  </p>
                </section>
                <div className="setup-action-row">
                  <button
                    type="button"
                    className="btn"
                    disabled={onBackToOrgDesign === undefined && onRetry === undefined}
                    onClick={onBackToOrgDesign ?? onRetry}
                  >
                    2단계로 돌아가기
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void copyLastError()}
                  >
                    {errorCopied ? '복사됨' : '오류 내용 복사'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-accent"
                    disabled={onRetry === undefined}
                    onClick={onRetry}
                  >
                    다시 시도
                  </button>
                </div>
              </>
            ) : null}
          </div>

          {/* Step 3 하단 고정 E-STOP 비상구 (잠금 중에도 항상 활성) */}
          {state.phase === 'applying' ? (
            <div className="setup-estop-bar">
              <span className="setup-estop-note">긴급 상황 시 즉시 안전 중단 — 생성된 파일은 보존됩니다.</span>
              <button
                type="button"
                className="btn btn-danger setup-estop-btn"
                onClick={onEmergencyStop}
              >
                E-STOP 긴급 중단
              </button>
            </div>
          ) : null}
        </section>

        {/* 우측: 실시간 셋업 설계도 */}
        <aside className="setup-pane setup-blueprint-pane" aria-label="실시간 셋업 설계도">
          <div className="setup-pane-head">
            <span>셋업 설계도</span>
          </div>
          <div className="setup-pane-body">
            <section className="setup-bp-section">
              <ClarityProgress clarityPct={interview.clarityPct} />
              <AxisChips axes={interview.axes} />
            </section>

            <section className="setup-bp-section">
              <div className="setup-bp-head">
                <span>기획 요약 미리보기</span>
                <span className="setup-badge">{interview.planDraft.topic.trim() === '' ? '작성 중' : '초안'}</span>
              </div>
              <dl className="setup-bp-kv">
                <dt>목표</dt>
                <dd>{interview.planDraft.goal.trim() === '' ? SETUP_EMPTY_VALUE : interview.planDraft.goal}</dd>
                <dt>대상 사용자</dt>
                <dd>{interview.planDraft.audience.trim() === '' ? SETUP_EMPTY_VALUE : interview.planDraft.audience}</dd>
                <dt>핵심 MVP</dt>
                <dd>
                  {interview.planDraft.mvpFeatures.length > 0
                    ? interview.planDraft.mvpFeatures.join(' · ')
                    : SETUP_EMPTY_VALUE}
                </dd>
                <dt>스택 · 제약</dt>
                <dd>{interview.planDraft.stackAndConstraints.trim() === '' ? SETUP_EMPTY_VALUE : interview.planDraft.stackAndConstraints}</dd>
                <dt>제외 범위</dt>
                <dd>{interview.planDraft.outOfScope.trim() === '' ? SETUP_EMPTY_VALUE : interview.planDraft.outOfScope}</dd>
              </dl>
              {interview.planDraft.referenceFiles && interview.planDraft.referenceFiles.length > 0 ? (
                <div className="v201-setup-refs">
                  <strong>📎 참조 자료 (docs/references/)</strong>
                  <ul>
                    {interview.planDraft.referenceFiles.map((path) => (
                      <li key={path}><code className="setup-file-path">{path.replace(/^docs\/references\//, '')}</code></li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>

            <section className="setup-bp-section">
              <div className="setup-bp-head">
                <span>선택된 조직도 역할</span>
                <span className="setup-badge">{org.roles.length}개 역할</span>
              </div>
              {org.roles.length > 0 ? (
                <div className="setup-role-list setup-bp-roles">
                  {org.roles.map((role, index) => (
                    <RoleCard key={`bp-${role.rank}-${role.dept}-${index}`} role={role} />
                  ))}
                </div>
              ) : (
                <p className="setup-muted">{SETUP_EMPTY_VALUE}</p>
              )}
            </section>

            <section className="setup-bp-section">
              <div className="setup-bp-head">
                <span>{state.phase === 'completed' ? '생성된 파일 5종' : '생성 예정 파일 5종'}</span>
                <span className="setup-badge">{state.phase === 'completed' ? '완료' : '예정'}</span>
              </div>
              <ul className="setup-files-list" aria-label={state.phase === 'completed' ? '생성된 파일 5종 상태' : '생성 예정 파일 5종 상태'}>
                {SETUP_PLANNED_FILES.map((file) => {
                  const statusLabel = plannedFileStatusLabel(file, state.applySteps);
                  const stepStatus = applyStepStatusOf(state.applySteps, file.stepId);
                  return (
                    <li key={file.path} className={`setup-file-item is-${stepStatus}`}>
                      <code className="setup-file-path">{file.path}</code>
                      <span className="setup-file-status">{statusLabel}</span>
                    </li>
                  );
                })}
              </ul>
            </section>

            {envNeeds.items.length > 0 && state.phase !== 'applying' ? (
              <SetupEnvPreflightCard
                needs={envNeeds}
                envPresent={envPresent}
                onInstallAndroidSdk={onInstallAndroidSdk}
                onInstallAndroidEmulator={onInstallAndroidEmulator}
                onWarmupMcp={onWarmupMcp}
              />
            ) : null}
          </div>
        </aside>
      </div>
    </div>
  );
}
