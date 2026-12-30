/**
 * 5단계 프로젝트 생성 마법사(DEC-32) 순수 로직.
 * 원천: docs/design/v5/ai_stro_v5_project_wizard_demo.html 의 AI_CATALOG · analyzeTopic · buildRolesForOrg.
 * 계약: C-02 1.1.0 PersonalPlansConfig · ProjectRoleSpec · ProjectCreateRequest, C-01 HIGH_COST_RULES · SUPPORTED_EFFORTS.
 * DOM에 의존하지 않는다.
 */

import { HIGH_COST_RULES, SUPPORTED_EFFORTS, type CliId } from '../../../contracts/cli-adapter';
import type {
  ClaudePersonalPlan,
  CodexPersonalPlan,
  CopilotPersonalPlan,
  DeepSeekPersonalPlan,
  GeminiPersonalPlan,
  GrokPersonalPlan,
  OrgPresetId,
  PersonalPlansConfig,
  ProjectCreateRequest,
  ProjectRoleSpec,
  SetupModelCandidatePayload,
} from '../../../contracts/ipc-channels';

/** DEC-47: 4번째 공식 AI `copilot`(GitHub Copilot CLI ACP). `gemini`만 CLI id가 `agy`로 다르다. TASK-139: 5번째 AI `deepseek`(종량제 · Body 전용). TASK-156: 6번째 AI `grok`(Body 전용). */
export type AiKey = 'claude' | 'codex' | 'gemini' | 'copilot' | 'deepseek' | 'grok';
export const AI_KEYS: readonly AiKey[] = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'];
/** TASK-139 가정 ①·TASK-156(DEC-191): 딥시크·Grok은 Body(실무) 역할만 맡는다 — Head(지휘자) 후보에서 제외. */
export const BODY_ONLY_AI_KEYS: readonly AiKey[] = ['deepseek', 'grok'];
export const canLeadAs = (ai: AiKey, rank: ProjectRoleSpec['rank']): boolean => rank !== 'Head' || !BODY_ONLY_AI_KEYS.includes(ai);

export interface PlanOption<P extends string> {
  readonly id: P;
  readonly label: string;
  /** 상대 토큰 한도 가중치(시안 값). 비활성은 0. */
  readonly weight: number;
  readonly models: readonly string[];
}

export interface AiCatalogEntry<P extends string> {
  readonly label: string;
  readonly cli: CliId;
  readonly freeCli: boolean;
  readonly plans: readonly PlanOption<P>[];
}

export interface PlanCatalog {
  readonly claude: AiCatalogEntry<ClaudePersonalPlan>;
  readonly codex: AiCatalogEntry<CodexPersonalPlan>;
  readonly gemini: AiCatalogEntry<GeminiPersonalPlan>;
  readonly copilot: AiCatalogEntry<CopilotPersonalPlan>;
  readonly deepseek: AiCatalogEntry<DeepSeekPersonalPlan>;
  readonly grok: AiCatalogEntry<GrokPersonalPlan>;
}

const CLAUDE_TOP = ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'] as const;
const COPILOT_PRO = ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6'] as const;
const CODEX_STD = ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.2 Mini'] as const;
const CODEX_ULTRA = ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.2 Astra (Ultrafast)', 'GPT-6.2 Mini'] as const;
/** TASK-267(REQ-1 · DEC-452): Gemini 유료 요금제는 neon·carbon·helium·hydrogen 4종 전 모델 개방. */
const GEMINI_ULTRA = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'] as const;
const GEMINI_PLUS = ['gemini-4-hydrogen', 'gemini-helium', 'gemini-4-neon (제한)'] as const;
/** DEC-194 · DEC-558(Beta 2.0.0): DeepSeek 공식(`sk-`) vs Deploy.com 공급자별 모델 상수(C-01 `DEEPSEEK_MODELS`와 동일 이름). */
export const DEEPSEEK_OFFICIAL_MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
export const DEEPSEEK_DEPLOY_MODELS = ['deepseek-ai/deepseek-v4.1-flash-1214', 'zai-org/glm-5.3-flash'] as const;
export type DeepSeekProviderKind = 'official' | 'deploy';

/** `rawPlanLabel`에 `Deploy.com`이 포함되면 `'deploy'`, 공식 키·미감지 시 `'official'`을 반환한다. */
export function detectDeepSeekProviderKind(rawPlanLabel?: string | null): DeepSeekProviderKind {
  return typeof rawPlanLabel === 'string' && rawPlanLabel.toLowerCase().includes('deploy.com') ? 'deploy' : 'official';
}

/** DeepSeek 공급자 상태에 맞는 모델 목록만 반환한다(`'deploy'` → Deploy 2종, `'official'` → 공식 2종). */
export function modelsForDeepSeekProvider(rawPlanLabel?: string | null): readonly string[] {
  return detectDeepSeekProviderKind(rawPlanLabel) === 'deploy' ? DEEPSEEK_DEPLOY_MODELS : DEEPSEEK_OFFICIAL_MODELS;
}

/** `PLAN_CATALOG.deepseek` 기본 목록: 공식 2종 우선 배치 + 기존 카탈로그 테스트(`v15-wizard-and-model-switch.test.ts`) 호환 유지. */
const DEEPSEEK_UI_MODELS = [...DEEPSEEK_OFFICIAL_MODELS, ...DEEPSEEK_DEPLOY_MODELS] as const;
/** TASK-156: Grok Build 모델(C-01 `GROK_MODELS`와 같은 이름). */
const GROK_UI_MODELS = ['grok-4.6'] as const;

/** 개인 요금제 카탈로그(2026-12 시안 기준 표시값). 실제 CLI 모델명과의 대응은 4C에서 어댑터가 확정한다. */
export const PLAN_CATALOG: PlanCatalog = {
  claude: {
    label: 'Claude',
    cli: 'claude',
    freeCli: false,
    plans: [
      { id: 'ultra', label: 'Claude Ultra ($200/월 · 20x 한도)', weight: 220, models: CLAUDE_TOP },
      { id: 'max', label: 'Claude Max ($100/월 · 5x 한도)', weight: 95, models: CLAUDE_TOP },
      { id: 'pro', label: 'Claude Pro ($20/월 · 기본)', weight: 22, models: ['Sonnet 5.6', 'Opus 5.6', 'Haiku 5.5'] },
      { id: 'disabled', label: '비활성화 (미구독 · 무료 CLI 미지원)', weight: 0, models: [] },
    ],
  },
  codex: {
    label: 'Codex',
    cli: 'codex',
    freeCli: true,
    plans: [
      { id: 'pro_500', label: 'ChatGPT Pro ($500/월 · 최상)', weight: 320, models: CODEX_ULTRA },
      { id: 'pro_200', label: 'ChatGPT Pro ($200/월 · 대용량)', weight: 200, models: CODEX_STD },
      { id: 'pro_100', label: 'ChatGPT Pro ($100/월 · 상위)', weight: 95, models: CODEX_STD },
      { id: 'plus', label: 'ChatGPT Plus ($20/월 · 표준)', weight: 24, models: CODEX_STD },
      { id: 'go', label: 'ChatGPT Go ($8/월 · 경량 유료)', weight: 12, models: ['GPT-6.2 Mini', 'GPT-6.2 Sol (제한)'] },
      { id: 'free', label: 'ChatGPT Free ($0 · 무료 · CLI 지원)', weight: 6, models: ['GPT-6.2 Mini (무료)', 'GPT-6.2 Sol (제한)'] },
      { id: 'disabled', label: '비활성화 (사용 안 함)', weight: 0, models: [] },
    ],
  },
  gemini: {
    label: 'Gemini',
    cli: 'agy',
    freeCli: true,
    plans: [
      { id: 'ultra_20x', label: 'Google AI Ultra 20x ($199.99/월)', weight: 240, models: GEMINI_ULTRA },
      { id: 'ultra_5x', label: 'Google AI Ultra 5x ($99.99/월)', weight: 95, models: GEMINI_ULTRA },
      { id: 'pro', label: 'Google AI Pro ($19.99/월 · 5시간 갱신)', weight: 24, models: GEMINI_ULTRA },
      { id: 'plus', label: 'Google AI Plus ($4.99~9.99/월 · 경량)', weight: 12, models: GEMINI_PLUS },
      { id: 'free', label: '개인 Free ($0 · 무료 · CLI 지원)', weight: 6, models: ['gemini-4-hydrogen (무료)'] },
      { id: 'disabled', label: '비활성화 (사용 안 함)', weight: 0, models: [] },
    ],
  },
  copilot: {
    label: 'Copilot',
    cli: 'copilot',
    freeCli: true,
    plans: [
      { id: 'pro_plus', label: 'GitHub Copilot Pro+ ($39/월 · 프리미엄 1,500회)', weight: 85, models: ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6', 'claude-opus-4.6'] },
      { id: 'pro_student', label: 'GitHub Copilot Pro · 학생 무료 (프리미엄 200~300회)', weight: 28, models: COPILOT_PRO },
      { id: 'pro', label: 'GitHub Copilot Pro ($10/월 · 프리미엄 300회)', weight: 28, models: COPILOT_PRO },
      { id: 'free', label: 'GitHub Copilot Free ($0 · 무료 · CLI 지원)', weight: 6, models: ['auto', 'gpt-5-mini'] },
      { id: 'disabled', label: '비활성화 (사용 안 함)', weight: 0, models: [] },
    ],
  },
  // TASK-139(DEC-193·DEC-194): 5번째 AI. 구독이 아니라 사용한 만큼 내는 종량제이고, 키는 앱이 받지 않는다(Windows 환경 변수 DEEPSEEK_API_KEY).
  deepseek: {
    label: 'DeepSeek',
    cli: 'deepseek',
    freeCli: false,
    plans: [
      { id: 'pay-as-you-go', label: 'DeepSeek 종량제 (API 키 · 사용한 만큼 과금 · 실무 Body 전용)', weight: 8, models: DEEPSEEK_UI_MODELS },
      { id: 'disabled', label: '비활성화 (사용 안 함)', weight: 0, models: [] },
    ],
  },
  // TASK-156(DEC-191·DEC-219): 6번째 AI Grok Build. 공식 grok CLI 로그인에만 의존하고(앱은 인증 정보를 받지 않음), Body 전용이다.
  grok: {
    label: 'Grok',
    cli: 'grok',
    freeCli: false,
    plans: [
      { id: 'pro', label: 'Grok 구독 (공식 grok CLI 로그인 · 실무 Body 전용)', weight: 24, models: GROK_UI_MODELS },
      { id: 'pay-as-you-go', label: 'Grok 종량제 (사용한 만큼 과금 · 실무 Body 전용)', weight: 8, models: GROK_UI_MODELS },
      { id: 'disabled', label: '비활성화 (사용 안 함)', weight: 0, models: [] },
    ],
  },
};

/** copilot은 3-AI 시절 저장 파일에 없을 수 있어(C-02 2.2.0 `copilot?`) 새 AI는 꺼진 상태에서 시작한다. */
export const DEFAULT_PLANS: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' };

export function aiToCli(ai: AiKey): CliId {
  return PLAN_CATALOG[ai].cli;
}

export function cliToAi(cli: CliId): AiKey {
  return cli === 'agy' ? 'gemini' : cli;
}

/** 저장된 요금제 id. 3-AI 저장 데이터의 `copilot` 미지정은 'disabled'로 읽는다. */
export function planIdOf(ai: AiKey, plans: PersonalPlansConfig): string {
  return plans[ai] ?? 'disabled';
}

function planOf(ai: AiKey, plans: PersonalPlansConfig): PlanOption<string> | undefined {
  const entry: AiCatalogEntry<string> = PLAN_CATALOG[ai];
  const id = planIdOf(ai, plans);
  return entry.plans.find((p) => p.id === id);
}

export function activeAis(plans: PersonalPlansConfig): AiKey[] {
  return AI_KEYS.filter((k) => planIdOf(k, plans) !== 'disabled');
}

/** Head(지휘자)를 맡을 수 있는 활성 AI(딥시크 제외). */
export function headCapableAis(plans: PersonalPlansConfig): AiKey[] {
  return activeAis(plans).filter((k) => canLeadAs(k, 'Head'));
}

export function modelsFor(ai: AiKey, plans: PersonalPlansConfig): readonly string[] {
  return planOf(ai, plans)?.models ?? [];
}

export function effortsFor(ai: AiKey): readonly string[] {
  return SUPPORTED_EFFORTS[aiToCli(ai)];
}

// --- TASK-267(REQ-1 · DEC-423 · Q-272): 3단계 마법사 Set-UP 모델 로컬 추천 ---

/**
 * Set-UP 담당 모델 추천 응답 모양(`setup-session:recommend` IPC 응답과 동일).
 * `recommendLocalSetupModel`은 IPC 미연결(데모/SSR/실패) 폴백으로 같은 모양을 돌려준다.
 */
export interface SetupModelRecommendation {
  readonly primary: SetupModelCandidatePayload | null;
  readonly candidates: readonly SetupModelCandidatePayload[];
}

/** 사용 가능 모델의 상대 성능(메인 `setup-session/catalog.ts` `setupModelScore`와 같은 표시값). 제한·무료 표기는 감점. */
export function modelScore(model: string): number {
  const text = model.toLowerCase().replace(/^gemini-4-helium\b/, 'gemini-helium');
  const limited = /제한|무료/.test(text);
  const version = /\b(?:opus|fable|sonnet|haiku|gpt|gemini|grok|deepseek)[ -]v?(\d+)(?:[.-](\d{1,2})(?!\d))?/.exec(text);
  const major = Number(version?.[1] ?? 0);
  const minor = Number(version?.[2] ?? 0);
  // 버전 보너스는 패밀리 간 기본 점수 차이보다 작게 유지한다.
  const release = major + minor / (minor + 1);
  let score = 50;
  if (/\b(?:opus|fable)\b/.test(text)) score = 100;
  else if (/\bgpt\b/.test(text) && major >= 6) {
    score = /\bmini\b/.test(text) ? 70 : /\bastra\b/.test(text) ? 92 : 96;
  } else if (/\bgpt[ -]5\b/.test(text)) score = /\bmini\b/.test(text) ? 55 : 66;
  else if (/\bgemini\b/.test(text)) {
    if (/\bneon\b/.test(text)) score = 94;
    else if (/\bcarbon\b/.test(text)) score = 82;
    else if (/\bhelium\b/.test(text)) score = 79;
    else if (/\bhydrogen\b/.test(text)) score = 76;
    else if (/\bpro\b/.test(text)) score = 82;
    else if (/\bflash\b/.test(text)) score = 76;
  } else if (/\bsonnet\b/.test(text)) score = 88;
  else if (/\bgrok\b/.test(text)) score = 84;
  else if (/\bdeepseek-v\d+(?:\.\d+)?-pro\b/.test(text)) score = 68;
  else if (text.includes('deepseek-flash')) score = 62;
  else if (text === 'auto') score = 55;
  else if (/\b(?:haiku|luna)\b/.test(text)) score = 48;
  const bonus = release / (release + 1);
  if (/\b(?:opus|fable)\b/.test(text)) {
    score += (Number(/\bfable\b/.test(text)) + bonus) / 2;
  } else {
    score += bonus;
  }
  return limited ? Math.max(20, score - 30) : score;
}

export { modelScore as setupModelScore };

/**
 * IPC가 없는 환경(데모/SSR/`setup-session:recommend` 실패)에서도 보유 요금제만으로
 * AI별 최고 성능 모델 후보를 계산해 1순위(`primary`, `recommended: true`)를 돌려준다.
 * 추천은 표시만 하며 최종 선택은 사용자 자유다.
 */
export function recommendLocalSetupModel(plans: PersonalPlansConfig): SetupModelRecommendation {
  const found: SetupModelCandidatePayload[] = [];
  for (const ai of AI_KEYS) {
    if (planIdOf(ai, plans) === 'disabled') continue;
    const models = modelsFor(ai, plans);
    const first = models[0];
    if (first === undefined) continue;
    const plan = planIdOf(ai, plans);
    const weight = planOf(ai, plans)?.weight ?? 0;
    let best = first;
    let bestScore = modelScore(best) * 100 + weight;
    for (const model of models.slice(1)) {
      const score = modelScore(model) * 100 + weight;
      if (score > bestScore) {
        best = model;
        bestScore = score;
      }
    }
    found.push({
      cli: aiToCli(ai),
      aiKey: ai,
      label: PLAN_CATALOG[ai].label,
      model: best,
      effort: plan === 'free' || plan === 'go' ? 'medium' : 'high',
      plan,
      score: bestScore,
      recommended: false,
    });
  }
  found.sort((a, b) => b.score - a.score || a.aiKey.localeCompare(b.aiKey));
  const primary = found[0] ?? null;
  const candidates = found.map((item, index) => (index === 0 ? { ...item, recommended: true } : item));
  return { primary: primary ? { ...primary, recommended: true } : null, candidates };
}

/** 활성 AI 기준 토큰 배분(%) — 최대 잔여 반올림으로 합계 100을 보장한다. 활성 AI가 없으면 모두 0. */
export function tokenAllocation(plans: PersonalPlansConfig): Record<AiKey, number> {
  const weights = AI_KEYS.map((k) => (planIdOf(k, plans) === 'disabled' ? 0 : planOf(k, plans)?.weight ?? 0));
  const total = weights.reduce((a, b) => a + b, 0);
  const result: Record<AiKey, number> = { claude: 0, codex: 0, gemini: 0, copilot: 0, deepseek: 0, grok: 0 };
  if (total <= 0) return result;
  const exact = weights.map((w) => (w / total) * 100);
  const floors = exact.map(Math.floor);
  let rest = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    if ((weights[i] ?? 0) > 0) {
      floors[i] = (floors[i] ?? 0) + 1;
      rest -= 1;
    }
  }
  AI_KEYS.forEach((k, i) => {
    result[k] = floors[i] ?? 0;
  });
  return result;
}

// --- 3단계 주제 분석 ---

const CREATIVE_RE = /3d|이미지|디자인|포스터|영상|브랜드|쇼케이스|nanobanana|홍보|일러스트|카드뉴스|콘텐츠/g;
const IT_RE = /웹앱|앱|api|백엔드|프론트|db|데이터베이스|서버|자동화|대시보드|코드|exe|cli|electron|플랫폼/g;

export interface TopicAnalysis {
  readonly recommended: Exclude<OrgPresetId, 'D'>;
  readonly itHits: readonly string[];
  readonly creativeHits: readonly string[];
  /** 추천 근거 키워드(중복 제거, 등장 순서). */
  readonly keywords: readonly string[];
  readonly tags: readonly string[];
  readonly reason: string;
}

function unique(list: readonly string[]): string[] {
  return [...new Set(list)];
}

export const ORG_NAMES: Readonly<Record<OrgPresetId, string>> = {
  A: 'A안 · 표준 5부서',
  B: 'B안 · IT 제품팀',
  C: 'C안 · 크리에이티브',
  D: 'D안 · 커스텀 조직도',
};

export function analyzeTopic(topic: string): TopicAnalysis {
  const text = topic.toLowerCase();
  const creativeHits = text.match(CREATIVE_RE) ?? [];
  const itHits = text.match(IT_RE) ?? [];
  if (creativeHits.length > itHits.length && creativeHits.length > 0) {
    const keywords = unique(creativeHits);
    return {
      recommended: 'C',
      itHits,
      creativeHits,
      keywords,
      tags: ['비주얼/3D 중심', 'NanoBanana 활용', '프리뷰 검증'],
      reason: `시각·미디어 산출물 키워드(${keywords.slice(0, 3).join(', ')}) 비중이 높아 ${ORG_NAMES.C} 조직도를 추천합니다.`,
    };
  }
  if (itHits.length > 0) {
    const keywords = unique(itHits);
    return {
      recommended: 'B',
      itHits,
      creativeHits,
      keywords,
      tags: ['SW 아키텍처', 'TDD/보안 집중', '병렬 구현'],
      reason: `소프트웨어 구현·검증 키워드(${keywords.slice(0, 3).join(', ')}) 비중이 높아 ${ORG_NAMES.B} 조직도를 추천합니다.`,
    };
  }
  return {
    recommended: 'A',
    itHits,
    creativeHits,
    keywords: [],
    tags: ['복합 프로젝트', '균형 편성'],
    reason: `기획·개발·디자인·운영이 고르게 필요한 복합 프로젝트로 판단되어 ${ORG_NAMES.A}를 추천합니다.`,
  };
}

// --- 4단계 조직도 · 모델 편집 ---

export interface WizardRole extends ProjectRoleSpec {
  readonly id: string;
}

export type IdGen = () => string;

let fallbackCounter = 0;
export const defaultIdGen: IdGen = () => `role-${Date.now().toString(36)}-${(fallbackCounter += 1)}`;

function pickPreferred(order: readonly AiKey[], plans: PersonalPlansConfig, rank: ProjectRoleSpec['rank'] = 'Body'): AiKey | null {
  const active = activeAis(plans).filter((k) => canLeadAs(k, rank));
  return order.find((k) => active.includes(k)) ?? active[0] ?? null;
}

function defaultEffort(ai: AiKey, plans: PersonalPlansConfig, wantHigh: boolean): string {
  if (planIdOf(ai, plans) === 'free') return 'medium';
  return wantHigh ? 'high' : 'medium';
}

function makeRole(id: string, rank: ProjectRoleSpec['rank'], dept: string, ai: AiKey, plans: PersonalPlansConfig, wantHigh: boolean): WizardRole {
  return { id, rank, dept, cli: aiToCli(ai), model: modelsFor(ai, plans)[0] ?? '', effort: defaultEffort(ai, plans, wantHigh) };
}

type Template = readonly (readonly [ProjectRoleSpec['rank'], string, readonly AiKey[], boolean])[];

const ORG_TEMPLATES: Readonly<Record<OrgPresetId, Template>> = {
  A: [
    ['Head', '지휘실 (기획/검수)', ['gemini', 'claude', 'codex', 'copilot'], true],
    ['Body', '개발·디자인팀', ['claude', 'codex', 'gemini', 'copilot'], true],
    ['Body', 'QA·운영검증팀', ['codex', 'claude', 'gemini', 'copilot'], false],
  ],
  B: [
    ['Head', 'PM·아키텍처 지휘실', ['gemini', 'claude', 'codex', 'copilot'], true],
    ['Body', '코어 구현팀 (ECC)', ['claude', 'codex', 'gemini', 'copilot'], true],
    ['Body', '보안·테스트 QA팀', ['codex', 'claude', 'gemini', 'copilot'], true],
  ],
  C: [
    ['Head', '크리에이티브 디렉터', ['claude', 'gemini', 'codex', 'copilot'], true],
    ['Body', '비주얼·이미지팀', ['gemini', 'claude', 'codex', 'copilot'], true],
    ['Body', '퍼블리싱·3D검증팀', ['codex', 'claude', 'gemini', 'copilot'], false],
  ],
  D: [
    ['Head', '나의 지휘실', ['gemini', 'claude', 'codex', 'copilot'], true],
    ['Body', '커스텀 실무팀 1', ['claude', 'codex', 'gemini', 'copilot'], true],
  ],
};

export function buildRolesForOrg(org: OrgPresetId, plans: PersonalPlansConfig, idGen: IdGen = defaultIdGen): WizardRole[] {
  const out: WizardRole[] = [];
  for (const [rank, dept, order, wantHigh] of ORG_TEMPLATES[org]) {
    const ai = pickPreferred(order, plans, rank);
    if (ai === null) return [];
    out.push(makeRole(idGen(), rank, dept, ai, plans, wantHigh));
  }
  // P0-4: Copilot이 활성 상태이고 프리셋 A/B/C의 기본 3역할에 아직 Copilot이 없으면 4번째 보조 역할로 자동 편성한다.
  if (org !== 'D' && planIdOf('copilot', plans) !== 'disabled' && !out.some((r) => r.cli === 'copilot')) {
    out.push({
      id: idGen(),
      rank: 'Body',
      dept: '테스트·문서 보조팀',
      cli: 'copilot',
      model: modelsFor('copilot', plans)[0] ?? 'auto',
      effort: 'medium',
    });
  }
  // TASK-139: 딥시크가 켜져 있으면 값싼 실무 Body 한 팀을 더한다(Head는 맡을 수 없다). 기본 모델 `deepseek-flash`, 추론 `medium`.
  if (org !== 'D' && planIdOf('deepseek', plans) !== 'disabled' && !out.some((r) => r.cli === 'deepseek')) {
    out.push({
      id: idGen(),
      rank: 'Body',
      dept: '코드 보조팀 (DeepSeek)',
      cli: 'deepseek',
      model: modelsFor('deepseek', plans)[0] ?? 'deepseek-flash',
      effort: 'medium',
    });
  }
  // TASK-156: Grok이 켜져 있으면 실무 Body 한 팀을 더한다(Head는 맡을 수 없다). 기본 모델 `grok-4.6`, 추론 `medium`.
  if (org !== 'D' && planIdOf('grok', plans) !== 'disabled' && !out.some((r) => r.cli === 'grok')) {
    out.push({
      id: idGen(),
      rank: 'Body',
      dept: '실무 지원팀 (Grok)',
      cli: 'grok',
      model: modelsFor('grok', plans)[0] ?? 'grok-4.6',
      effort: 'medium',
    });
  }
  return out;
}

export function addRole(roles: readonly WizardRole[], plans: PersonalPlansConfig, idGen: IdGen = defaultIdGen): WizardRole[] {
  const rank = roles.some((r) => r.rank === 'Head') ? 'Body' : 'Head';
  const ai = pickPreferred(['claude', 'codex', 'gemini', 'copilot'], plans, rank);
  if (ai === null) return [...roles];
  return [...roles, makeRole(idGen(), rank, `커스텀 실무팀 ${roles.length}`, ai, plans, true)];
}

export function removeRole(roles: readonly WizardRole[], id: string): WizardRole[] {
  if (roles.length <= 1) return [...roles];
  const next = roles.filter((r) => r.id !== id);
  const first = next[0];
  if (first && !next.some((r) => r.rank === 'Head')) {
    // TASK-160(TASK-156 §6 #3): Head가 사라졌을 때 첫 역할이 Body 전용 AI(deepseek·grok)면
    // canLeadAs를 만족하는 첫 역할을 Head로 승격한다. 만족하는 역할이 없으면 기존처럼 next[0]을 Head로 둔다.
    const promotable = next.find((r) => canLeadAs(cliToAi(r.cli), 'Head'));
    const target = promotable ?? first;
    const index = next.indexOf(target);
    next[index] = { ...target, rank: 'Head' };
  }
  return next;
}

export function setRoleRank(roles: readonly WizardRole[], id: string, rank: ProjectRoleSpec['rank']): WizardRole[] {
  // 딥시크는 Head가 될 수 없다(Body 전용) — 요청을 무시하고 그대로 둔다.
  const target = roles.find((r) => r.id === id);
  if (target !== undefined && !canLeadAs(cliToAi(target.cli), rank)) return [...roles];
  return roles.map((r) => {
    if (r.id === id) return { ...r, rank };
    if (rank === 'Head' && r.rank === 'Head') return { ...r, rank: 'Body' };
    return r;
  });
}

export function changeRoleAi(roles: readonly WizardRole[], id: string, ai: AiKey, plans: PersonalPlansConfig): WizardRole[] {
  return roles.map((r) => (r.id === id && canLeadAs(ai, r.rank) ? makeRole(r.id, r.rank, r.dept, ai, plans, r.rank === 'Head') : r));
}

export function updateRole(roles: readonly WizardRole[], id: string, patch: Partial<Pick<WizardRole, 'dept' | 'model' | 'effort'>>): WizardRole[] {
  return roles.map((r) => (r.id === id ? { ...r, ...patch } : r));
}

/** 요금제 변경 뒤: 비활성 AI 행은 첫 활성 AI로, 허용 밖 모델은 요금제 첫 모델로 맞춘다. */
export function sanitizeRoles(roles: readonly WizardRole[], plans: PersonalPlansConfig): WizardRole[] {
  const active = activeAis(plans);
  const fallback = active[0];
  if (fallback === undefined) return [...roles];
  const headFallback = active.find((k) => canLeadAs(k, 'Head'));
  return roles.map((r) => {
    const ai = cliToAi(r.cli);
    if (!active.includes(ai) || !canLeadAs(ai, r.rank)) {
      const substitute = r.rank === 'Head' ? headFallback : fallback;
      return substitute === undefined ? r : makeRole(r.id, r.rank, r.dept, substitute, plans, true);
    }
    const models = modelsFor(ai, plans);
    const efforts = effortsFor(ai);
    return {
      ...r,
      model: models.includes(r.model) ? r.model : models[0] ?? '',
      effort: efforts.includes(r.effort) ? r.effort : defaultEffort(ai, plans, true),
    };
  });
}

export function validateRoles(roles: readonly WizardRole[]): string[] {
  const errors: string[] = [];
  if (roles.length === 0) errors.push('세션을 1개 이상 구성해야 합니다.');
  const heads = roles.filter((r) => r.rank === 'Head').length;
  if (roles.length > 0 && heads !== 1) errors.push(`Head는 정확히 1개여야 합니다(현재 ${heads}개).`);
  // Body 전용 AI가 Head일 때: 딥시크는 기존 문구 그대로, Grok(TASK-156)은 자기 이름으로 안내한다.
  const bodyOnlyHeads = roles.filter((r) => r.rank === 'Head' && !canLeadAs(cliToAi(r.cli), 'Head')).map((r) => cliToAi(r.cli));
  if (bodyOnlyHeads.includes('deepseek')) errors.push('딥시크는 Head(지휘자)를 맡을 수 없습니다. 실무 Body로 바꿔 주세요.');
  if (bodyOnlyHeads.includes('grok')) errors.push('Grok은 Head(지휘자)를 맡을 수 없습니다. 실무 Body로 바꿔 주세요.');
  if (roles.some((r) => r.dept.trim() === '')) errors.push('비어 있는 부서 이름이 있습니다.');
  if (roles.some((r) => r.model === '')) errors.push('모델이 선택되지 않은 세션이 있습니다.');
  return errors;
}

/** C-01 HIGH_COST_RULES: effort가 기준 이상이거나 모델 이름이 지정 문자열을 포함하면 초고비용(G-19). */
export function isHighCostSelection(cli: CliId, model: string, effort: string): boolean {
  const rule = HIGH_COST_RULES[cli];
  const lowerModel = model.toLowerCase();
  if (rule.modelNameIncludes.some((s) => lowerModel.includes(s.toLowerCase()))) return true;
  const efforts = SUPPORTED_EFFORTS[cli];
  const idx = efforts.indexOf(effort);
  if (rule.effortAtOrAbove === null) return false;
  const threshold = efforts.indexOf(rule.effortAtOrAbove);
  return idx >= 0 && threshold >= 0 && idx >= threshold;
}

// --- 1단계 위치 · 이동 조건 · 5단계 요청 ---

export type CloudProvider = 'onedrive' | 'dropbox' | 'google-drive' | 'icloud';

export function detectCloudPath(dirPath: string): CloudProvider | null {
  const segments = dirPath.split(/[\\/]+/).map((s) => s.toLowerCase());
  if (segments.some((s) => s === 'onedrive' || s.startsWith('onedrive - '))) return 'onedrive';
  if (segments.some((s) => s === 'dropbox' || s.startsWith('dropbox ('))) return 'dropbox';
  if (segments.some((s) => s === 'my drive' || s === 'google drive' || s === '내 드라이브')) return 'google-drive';
  if (segments.some((s) => s === 'iclouddrive' || s === 'icloud drive')) return 'icloud';
  return null;
}

export interface WizardGateState {
  readonly name: string;
  readonly dirPath: string;
  readonly plans: PersonalPlansConfig;
  readonly topic: string;
  readonly roles: readonly WizardRole[];
}

export function canAdvance(step: number, state: WizardGateState): boolean {
  switch (step) {
    case 1:
      return state.name.trim() !== '' && state.dirPath.trim() !== '';
    case 2:
      return headCapableAis(state.plans).length > 0; // 딥시크만 켜진 상태로는 Head를 정할 수 없다
    case 3:
      return true;
    case 4:
      return validateRoles(state.roles).length === 0;
    default:
      return canAdvance(1, state) && canAdvance(2, state) && canAdvance(4, state);
  }
}

export interface CreateInput extends Omit<ProjectCreateRequest, 'roles'> {
  readonly roles: readonly (WizardRole | ProjectRoleSpec)[];
}

export function buildCreateRequest(input: CreateInput): ProjectCreateRequest {
  return {
    mode: input.mode,
    name: input.name.trim(),
    dirPath: input.dirPath.trim(),
    initGit: input.initGit,
    kitVersion: input.kitVersion,
    plans: input.plans,
    topic: input.topic.trim(),
    orgPreset: input.orgPreset,
    roles: input.roles.map(({ rank, dept, cli, model, effort }) => ({ rank, dept: dept.trim(), cli, model, effort })),
    ...(input.setupModel === undefined ? {} : { setupModel: input.setupModel }),
  };
}

// --- TASK-267(REQ-2 · DEC-423): 3단계 마법사 단계 이동 조건 ---

export interface SetupWizardGateState {
  readonly name: string;
  readonly dirPath: string;
  readonly plans: PersonalPlansConfig;
  readonly setupModel: { readonly cli: CliId; readonly model: string; readonly effort: string } | null;
}

/** 3단계 마법사: 1=작업 폴더 경로, 2=Head 가능 AI 1개 이상, 3=제목 + Set-UP 모델 선택 완료. */
export function canAdvanceSetupStep(step: number, state: SetupWizardGateState): boolean {
  switch (step) {
    case 1:
      return state.dirPath.trim() !== '';
    case 2:
      return headCapableAis(state.plans).length > 0;
    case 3:
      return state.name.trim() !== '' && state.setupModel !== null && state.setupModel.model.trim() !== '' && state.setupModel.effort.trim() !== '';
    default:
      return canAdvanceSetupStep(1, state) && canAdvanceSetupStep(2, state) && canAdvanceSetupStep(3, state);
  }
}
