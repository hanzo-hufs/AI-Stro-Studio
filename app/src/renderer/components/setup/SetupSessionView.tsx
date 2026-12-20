/**
 * TASK-265 + TASK-303 (DEC-423 · DEC-440 · DEC-443 · DEC-473 · Q-286:1):
 * 임시 Set-UP 세션 4단계 순차 가이드 UI.
 * 완전히 독립된 props 기반. 상단 1—2—3—4 진행 레일 + 좌측 단계별 가이드 + 우측 셋업 설계도.
 * DEC-33: JSX 인라인 style 속성 0건 — 모든 스타일은 setup-session.css의 `.setup-*` 규칙을 쓴다.
 * main/ 런타임 import 금지 — main/setup-session/types.ts와 1:1 호환되는 렌더러 측 순수 타입을 선언한다.
 */

import { useState, type FormEvent } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../../contracts/ipc-channels';
import { cliToAi, PLAN_CATALOG } from '../../logic/wizard';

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
}

export interface SetupViewInterviewAxes {
  readonly goal: boolean;
  readonly audience: boolean;
  readonly mvpFeatures: boolean;
  readonly stackAndConstraints: boolean;
}

export interface SetupViewInterviewState {
  readonly round: number;
  readonly clarityPct: number;
  readonly axes: SetupViewInterviewAxes;
  readonly planDraft: SetupViewPlanSummary;
  readonly revisionCount: number;
  readonly lastQuestion: string | null;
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

/** 3단계 잠금 셋업 시작 전 필수 공고 3종(main `SETUP_NOTICE_TEXT`와 같은 의미·문구). */
export const SETUP_VIEW_NOTICE_ITEMS: readonly SetupNoticeItem[] = [
  {
    key: 'grant',
    title: '권한 부여',
    body: 'Set-UP 세션에 프로젝트 협업 문서(_ai_hub/, PLAN.md, ROSTER.md) 및 부서 세션 생성 권한이 자동 부여됩니다.',
  },
  {
    key: 'lock',
    title: '진행 중 사용자 개입 불가',
    body: '셋업이 끝날 때까지 채팅 입력과 수동 조작이 잠깁니다. 이상 시 E-STOP 비상구는 언제든 사용할 수 있습니다.',
  },
  {
    key: 'estop',
    title: 'E-STOP 비상구',
    body: '이상 시 긴급 정지로 즉시 안전 중단할 수 있습니다. 이미 만든 파일은 삭제하지 않습니다.',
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
  2: '조직도 · 권한 공고',
  3: '잠금 자동 셋업',
  4: '완료 · Head 인계',
};

const STEP_DESCRIPTIONS: Readonly<Record<SetupViewStep, string>> = {
  1: '목표·대상·기능·스택을 대화로 정리하고 PLAN.md 초안을 확인합니다.',
  2: '작업 속도와 토큰 절약 단계를 고르고 조직도와 필수 공고를 확인합니다.',
  3: '공고 확인 후 잠금 자동 셋업을 실행합니다. E-STOP은 유지됩니다.',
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

/* ───────────────────────── 순수 헬퍼 ───────────────────────── */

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

/* ───────────────────────── Props ───────────────────────── */

export interface SetupSessionViewProps {
  readonly state: SetupViewState;
  /** Step 1 인터뷰 대화 로그(과거 발화 순서대로). */
  readonly transcript?: readonly SetupTranscriptTurn[];
  /** 3단계 마법사에서 선택한 Set-UP 담당 AI/모델 표시 라벨(예: `Gemini 4 Neon (추천 선택)`). */
  readonly selectedModelLabel?: string;
  readonly onSubmitAnswer?: (answer: string) => void;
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
            className={`setup-axis-chip ${ok ? 'is-done' : 'is-missing'}`}
            aria-label={`${AXIS_LABELS[axis]} ${ok ? '확인됨' : '부족'}`}
          >
            <span className="setup-axis-mark" aria-hidden="true">{ok ? '✓' : '○'}</span>
            <span>{AXIS_LABELS[axis]}</span>
          </li>
        );
      })}
    </ul>
  );
}

function RoleCard({
  role,
  onRemove,
}: {
  readonly role: ProjectRoleSpec;
  readonly onRemove?: () => void;
}) {
  const isHead = role.rank === 'Head';
  const modelLine = [CLI_LABEL[role.cli], role.model, role.effort].filter((part) => part.trim() !== '').join(' · ');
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

function PlanSummaryCard({
  plan,
  revisionCount,
}: {
  readonly plan: SetupViewPlanSummary;
  readonly revisionCount: number;
}) {
  const dash = (value: string): string => (value.trim() === '' ? SETUP_EMPTY_VALUE : value);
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
        <div className="setup-plan-cell">
          <h3>목표</h3>
          <p>{dash(plan.goal)}</p>
        </div>
        <div className="setup-plan-cell">
          <h3>대상 사용자</h3>
          <p>{dash(plan.audience)}</p>
        </div>
        <div className="setup-plan-cell setup-plan-cell-wide">
          <h3>핵심 MVP 기능</h3>
          {plan.mvpFeatures.length > 0 ? (
            <ul className="setup-plan-features">
              {plan.mvpFeatures.map((feature, index) => (
                <li key={`${feature}-${index}`}>{feature}</li>
              ))}
            </ul>
          ) : (
            <p>{dash('')}</p>
          )}
        </div>
        <div className="setup-plan-cell">
          <h3>기술 스택 · 제약</h3>
          <p>{dash(plan.stackAndConstraints)}</p>
        </div>
        <div className="setup-plan-cell">
          <h3>제외 범위</h3>
          <p>{dash(plan.outOfScope)}</p>
        </div>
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
    onSubmitAnswer,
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
  } = props;

  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState('');

  const { interview, org } = state;
  const locked = state.locked || state.phase === 'applying';
  const startAllowed = canStartSetupApply(org) && !locked;
  const confirmAllowed = canConfirmPlan(state);

  const submitAnswer = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = answer.trim();
    if (text === '' || !onSubmitAnswer) return;
    onSubmitAnswer(text);
    setAnswer('');
  };

  const submitFeedback = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = feedback.trim();
    if (text === '' || !onRevisePlan) return;
    onRevisePlan(text);
    setFeedback('');
  };

  const addCustomRole = () => {
    if (!onUpdateCustomRoles) return;
    onUpdateCustomRoles([...org.roles, createCustomRole(org.roles)]);
  };

  const removeCustomRole = (index: number) => {
    if (!onUpdateCustomRoles) return;
    onUpdateCustomRoles(org.roles.filter((_, i) => i !== index));
  };

  /* 좌측 가이드 팬 헤더 */
  const guidePaneTitle = (() => {
    switch (state.phase) {
      case 'interviewing':
      case 'plan-review':
        return '1단계 · 기획 파악';
      case 'org-design':
      case 'notice-pending':
        return '2단계 · 조직도 · 권한 공고';
      case 'applying':
        return '3단계 · 자동 셋업 실행 로그 (읽기 전용)';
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
        return { text: '공고 확인 완료', cls: 'accent' };
      case 'applying':
        return { text: '사용자 개입 잠김', cls: 'warn' };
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
        <h1 className="setup-project-name">{state.projectName}</h1>
        <p className="setup-header-sub">
          {selectedModelLabel && selectedModelLabel.trim() !== ''
            ? `Set-UP 세션 · ${selectedModelLabel.trim()}`
            : 'Set-UP 세션'}
        </p>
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

      {/* Step 3 잠금 배너 */}
      {showLockBanner ? (
        <div className="setup-lock-banner" role="alert">
          <div className="setup-lock-text">
            <strong>자동 셋업 진행 중 — 사용자 입력이 잠겨 있습니다</strong>
            <span>Set-UP 세션이 프로젝트 협업 문서(_ai_hub/ · PLAN.md · ROSTER.md)와 부서 세션을 생성 중입니다. 이상 시 E-STOP으로 즉시 안전 중단할 수 있습니다.</span>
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
                <TranscriptLog turns={transcript} />
                <div className="setup-question-box" aria-label="AI의 다음 인터뷰 질문">
                  <div className="setup-question-label">다음 질문 · 라운드 {interview.round}</div>
                  <p className="setup-question-text">
                    {interview.lastQuestion ?? '다음 질문을 준비하고 있습니다.'}
                  </p>
                </div>
                {missingAxisLabels(interview.axes).length > 0 ? (
                  <div className="setup-missing-axes" aria-label="부족한 기획 항목">
                    <span className="setup-missing-title">아직 부족한 항목:</span>
                    {missingAxisLabels(interview.axes).map((label) => (
                      <span key={label} className="setup-badge warn">{label}</span>
                    ))}
                  </div>
                ) : null}
                <form className="setup-composer" onSubmit={submitAnswer}>
                  <label className="setup-sr-only" htmlFor="setup-answer-input">인터뷰 답변 입력</label>
                  <input
                    id="setup-answer-input"
                    className="input setup-composer-input"
                    type="text"
                    value={answer}
                    onChange={(event) => setAnswer(event.target.value)}
                    placeholder="예: 모바일 웹 대시보드이고 백엔드는 Supabase로 가고 싶어요..."
                  />
                  <button type="submit" className="btn btn-accent">답변 보내기</button>
                </form>
                <p className="setup-muted setup-hint">
                  핵심 기능·대상 사용자·기술 스택이 정리되어 이해도가 {SETUP_VIEW_CLARITY_THRESHOLD}% 이상이 되면 요약 카드가 열립니다.
                </p>
              </>
            ) : null}

            {/* ── Step 1: plan-review ── */}
            {state.phase === 'plan-review' ? (
              <>
                <TranscriptLog turns={transcript} />
                <PlanSummaryCard plan={interview.planDraft} revisionCount={interview.revisionCount} />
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
                    현재 편성된 역할 ({org.roles.length}개)
                  </div>
                  {org.roles.length > 0 ? (
                    <div className="setup-role-list">
                      {org.roles.map((role, index) => (
                        <RoleCard
                          key={`${role.rank}-${role.dept}-${index}`}
                          role={role}
                          onRemove={org.mode === 'custom' && onUpdateCustomRoles ? () => removeCustomRole(index) : undefined}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="setup-muted">{SETUP_EMPTY_VALUE}</p>
                  )}
                  {org.mode === 'custom' && onUpdateCustomRoles ? (
                    <button type="button" className="btn btn-sm setup-role-add" disabled={locked} onClick={addCustomRole}>
                      + 커스텀 역할 추가
                    </button>
                  ) : null}
                </div>

                <section className="setup-notice-card" aria-label="3단계 자동 셋업 시작 전 필수 공고">
                  <strong className="setup-notice-title">3단계 자동 셋업 시작 전 필수 공고</strong>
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
                      ? '✓ 필수 공고 확인 완료'
                      : '위 권한 부여 및 개입 불가 사항 확인'}
                  </button>
                </section>

                <div className="setup-start-row">
                  <button
                    type="button"
                    className="btn btn-accent setup-start-btn"
                    disabled={!startAllowed}
                    onClick={onStartApply}
                  >
                    잠금 자동 셋업 시작
                  </button>
                  {!startAllowed ? (
                    <span className="setup-muted setup-hint">
                      공고를 확인하고 역할을 편성해야 자동 셋업을 시작할 수 있습니다.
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
                  <p className="setup-error-message">
                    {state.lastError && state.lastError.trim() !== ''
                      ? state.lastError
                      : '알 수 없는 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'}
                  </p>
                  <p className="setup-muted setup-hint">
                    문제가 계속되면 앱을 다시 시작한 뒤 Set-UP을 이어서 진행해 주세요. 이미 만든 파일은 그대로 남아 있습니다.
                  </p>
                </section>
                <div className="setup-action-row">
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
          </div>
        </aside>
      </div>
    </div>
  );
}
