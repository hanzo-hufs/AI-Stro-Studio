/**
 * REQ-2 Step 2: 요금제 맞춤 조직도 · 단일 AI 분할/통합 장단점 · 커스텀 역할 (`DEC-423`).
 */
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import {
  AI_TO_CLI, BODY_ONLY_AI, CLI_LABEL, CLI_TO_AI, activeSetupAis, canLeadAsHead, defaultEffortFor, headCapableAis,
  isPlanActive, modelsForPlan, planIdOf, type SetupAiKey,
} from './catalog';
import type { SetupEfficiencyStage, SetupOrgMode, SetupPlanSummary } from './types';
import { formatVendorStrengthsBrief, scoreRoleAssignmentByVendorGuideline } from './vendor-guidelines';

const HEAD_PREF: readonly SetupAiKey[] = ['gemini', 'claude', 'codex', 'copilot'];
const BODY_PREF: readonly SetupAiKey[] = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'];

export const SINGLE_AI_TRADEOFFS = [
  '사용 가능한 AI가 적어 한 모델이 여러 역할을 맡을 수 있습니다.',
  '세션 분할(멀티 세션): 장점 — 부서 작업을 동시에 병렬 진행해 전체 속도가 빨라집니다. 단점 — 세션마다 프로젝트 문맥을 따로 읽어 토큰 소모가 늘어날 수 있습니다.',
  '단일 세션 통합: 장점 — 한 세션이 문맥을 재사용해 토큰을 아낄 수 있습니다. 단점 — 작업이 순차 진행되어 병렬 속도는 낮아집니다.',
  '완전 커스텀 역할 목록을 주시면 그 구성을 최우선으로 따릅니다. Head는 최소 1명이어야 합니다.',
].join('\n');

function pickAi(order: readonly SetupAiKey[], available: readonly SetupAiKey[]): SetupAiKey | null {
  return order.find((ai) => available.includes(ai)) ?? available[0] ?? null;
}

function roleFor(ai: SetupAiKey, rank: ProjectRoleSpec['rank'], dept: string, plans: PersonalPlansConfig, wantHigh: boolean): ProjectRoleSpec {
  return {
    rank,
    dept,
    cli: AI_TO_CLI[ai],
    model: modelsForPlan(ai, plans)[0] ?? '',
    effort: defaultEffortFor(ai, plans, wantHigh),
  };
}

export function availableAiCount(plans: PersonalPlansConfig): number {
  return activeSetupAis(plans).length;
}

export function tradeoffsNoteFor(plans: PersonalPlansConfig, mode: SetupOrgMode): string {
  const active = activeSetupAis(plans);
  const vendorSummary = formatVendorStrengthsBrief(active.map((ai) => AI_TO_CLI[ai]));
  const withVendor = (base: string): string => (vendorSummary ? `${base}\n${vendorSummary}` : base);
  const count = active.length;
  if (count <= 2 || mode === 'single-ai-split' || mode === 'single-ai-merged') return withVendor(SINGLE_AI_TRADEOFFS);
  if (mode === 'custom') return withVendor('사용자 지정 역할 목록을 그대로 사용합니다. Head 최소 1명.');
  return withVendor('보유 요금제 기준으로 지휘실(Head) 1 + 활성 AI별 실무 Body를 추천합니다. 완전 커스텀도 가능합니다.');
}

function bestRecommendedDept(ai: SetupAiKey, usedDepts: ReadonlySet<string>, topic: string): string {
  const candidates = SPECIALTY_DEPTS[ai].filter((dept) => !usedDepts.has(dept));
  if (candidates.length === 0) return nextSpecialtyDept(ai, usedDepts);
  const cli = AI_TO_CLI[ai];
  let best = candidates[0]!;
  let bestScore = scoreRoleAssignmentByVendorGuideline(cli, best, topic).score;
  for (const dept of candidates.slice(1)) {
    const score = scoreRoleAssignmentByVendorGuideline(cli, dept, topic).score;
    if (score > bestScore) {
      best = dept;
      bestScore = score;
    }
  }
  return best;
}

export function recommendOrgRoles(
  plans: PersonalPlansConfig,
  mode: SetupOrgMode = 'recommended',
  topic = '',
): ProjectRoleSpec[] {
  const active = activeSetupAis(plans);
  const heads = headCapableAis(plans);
  if (active.length === 0) return [];

  if (mode === 'single-ai-merged') {
    const ai = pickAi(HEAD_PREF, heads.length > 0 ? heads : active.filter((item) => !BODY_ONLY_AI.includes(item)))
      ?? pickAi(HEAD_PREF, heads);
    if (ai === null || BODY_ONLY_AI.includes(ai)) return [];
    return [roleFor(ai, 'Head', '지휘실 (기획/검수 · 통합 세션)', plans, true)];
  }

  if (mode === 'single-ai-split') {
    const ai = pickAi(HEAD_PREF, heads);
    if (ai === null) return [];
    return [
      roleFor(ai, 'Head', '지휘실 (기획/검수)', plans, true),
      roleFor(ai, 'Body', '코어 구현팀 (병렬 세션)', plans, true),
    ];
  }

  const headAi = pickAi(HEAD_PREF, heads);
  if (headAi === null) return [];
  const roles: ProjectRoleSpec[] = [roleFor(headAi, 'Head', '지휘실 (기획/검수)', plans, true)];
  const used = new Set<SetupAiKey>([headAi]);
  const usedDepts = new Set<string>(['지휘실 (기획/검수)']);
  const bodyCandidates = BODY_PREF.filter((ai) => active.includes(ai) && !used.has(ai));
  const orderedBodies = topic.trim() === ''
    ? bodyCandidates
    : bodyCandidates.slice().sort((a, b) => {
      const scoreA = scoreRoleAssignmentByVendorGuideline(AI_TO_CLI[a], SPECIALTY_DEPTS[a][0], topic).score;
      const scoreB = scoreRoleAssignmentByVendorGuideline(AI_TO_CLI[b], SPECIALTY_DEPTS[b][0], topic).score;
      return scoreB - scoreA || BODY_PREF.indexOf(a) - BODY_PREF.indexOf(b);
    });
  for (const ai of orderedBodies) {
    if (used.has(ai)) continue;
    const dept = bestRecommendedDept(ai, usedDepts, topic);
    roles.push(roleFor(ai, 'Body', dept, plans, ai === 'claude' || ai === 'codex'));
    used.add(ai);
    usedDepts.add(dept);
  }
  return roles;
}

export function validateCustomRoles(roles: readonly ProjectRoleSpec[], plans?: PersonalPlansConfig): string | null {
  if (roles.length === 0) return '역할이 비어 있습니다. Head를 최소 1명 지정하세요.';
  const heads = roles.filter((role) => role.rank === 'Head');
  if (heads.length < 1) return 'Head가 없습니다. 완전 커스텀이어도 지휘실(Head)은 최소 1명이어야 합니다.';
  if (heads.length !== 1) return 'Head는 정확히 1명이어야 합니다.';
  const illegal = heads.find((role) => !canLeadAsHead(role.cli));
  if (illegal) return `${CLI_LABEL[illegal.cli]}는 Body 전용이라 Head를 맡을 수 없습니다.`;
  for (const role of roles) {
    if (role.dept.trim() === '' || role.model.trim() === '' || role.effort.trim() === '') {
      return '부서명·모델·추론 수준은 비울 수 없습니다.';
    }
  }
  const depts = roles.map((role) => role.dept.trim());
  if (new Set(depts).size !== depts.length) return '부서명은 중복될 수 없습니다.';
  if (plans !== undefined) {
    const disabled = roles.find((role) => !isPlanActive(CLI_TO_AI[role.cli], plans));
    if (disabled) return `${CLI_LABEL[disabled.cli]}는 비활성 요금제라 역할을 배정할 수 없습니다.`;
  }
  return null;
}

export function formatRosterBrief(roles: readonly ProjectRoleSpec[]): string {
  if (roles.length === 0) return '(역할 없음)';
  return roles.map((role) => {
    const tag = role.rank === 'Head' ? 'Head' : 'Body';
    const scope = role.scope?.replace(/\s+/g, ' ').trim();
    return `- **${role.dept}** (${tag} · ${CLI_LABEL[role.cli]}): ${role.model} + ${role.effort}${scope ? ` · 담당 범위: ${scope}` : ''}`;
  }).join('\n');
}

/** 요금제 토큰 여유량 티어. `off`는 비활성·미설정. */
export type PlanTokenCapacity = 'very-high' | 'high' | 'tight' | 'off';

const VERY_HIGH_PLANS: Readonly<Record<SetupAiKey, readonly string[]>> = {
  claude: ['ultra'],
  deepseek: ['pay-as-you-go'],
  grok: [],
  copilot: [],
  codex: ['pro_500', 'pro_200'],
  gemini: ['ultra_20x'],
};

const HIGH_PLANS: Readonly<Record<SetupAiKey, readonly string[]>> = {
  claude: ['max'],
  grok: ['pro', 'pay-as-you-go'],
  copilot: ['pro_plus'],
  deepseek: [],
  codex: ['pro_100'],
  gemini: ['ultra_5x'],
};

const TIGHT_PLANS: Readonly<Record<SetupAiKey, readonly string[]>> = {
  claude: ['pro'],
  copilot: ['pro_student', 'pro', 'free'],
  grok: [],
  deepseek: [],
  codex: ['plus', 'go', 'free'],
  gemini: ['pro', 'plus', 'free'],
};

const CAPACITY_MAX_SESSIONS: Readonly<Record<PlanTokenCapacity, number>> = {
  'very-high': 3,
  high: 2,
  tight: 1,
  off: 0,
};

const CAPACITY_SCORE: Readonly<Record<PlanTokenCapacity, number>> = {
  'very-high': 3,
  high: 2,
  tight: 1,
  off: 0,
};

/** AI별 특장점 부서(전역 부서명 중복 0). 3번째 칸은 very-high 3세션용. */
const SPECIALTY_DEPTS: Readonly<Record<SetupAiKey, readonly [string, string, string]>> = {
  claude: ['코어 아키텍처팀', '보안 · TDD 감사팀', '품질 검증팀 (Claude)'],
  gemini: ['UI · 디자인 시스템팀', '대시보드 · 인터랙션팀', '문서 · 기획 보조팀 (Gemini)'],
  codex: ['백엔드 고속 구현팀', '테스트 · 빌드 자동화팀', '플랫폼 연동팀 (Codex)'],
  copilot: ['테스트 · 문서 보조팀', '코드 리뷰팀 (Copilot)', '보조 구현팀 (Copilot)'],
  deepseek: ['코드 보조팀 (DeepSeek)', '병렬 구현팀 (DeepSeek)', '빌드 검증팀 (DeepSeek)'],
  grok: ['실무 지원팀 (Grok)', '교차 검증팀 (Grok)', '조사 지원팀 (Grok)'],
};

const HEAD_DEPT = '지휘실 (기획/검수)';

const STAGE_TITLE: Readonly<Record<SetupEfficiencyStage, string>> = {
  1: '1단계(최고 속도)',
  2: '2단계(속도 우선)',
  3: '3단계(균형)',
  4: '4단계(효율 우선)',
  5: '5단계(최대 절약)',
};

export function planTokenCapacity(ai: SetupAiKey, plans: PersonalPlansConfig): PlanTokenCapacity {
  const id = planIdOf(ai, plans);
  if (id === 'disabled') return 'off';
  if (VERY_HIGH_PLANS[ai].includes(id)) return 'very-high';
  if (HIGH_PLANS[ai].includes(id)) return 'high';
  if (TIGHT_PLANS[ai].includes(id)) return 'tight';
  return 'tight';
}

export function maxSessionsForCapacity(capacity: PlanTokenCapacity): number {
  return CAPACITY_MAX_SESSIONS[capacity];
}

function stackHitCount(stack: string): number {
  const matches = stack.toLowerCase().match(
    /next\.?js|react|vue|svelte|electron|typescript|javascript|python|supabase|firebase|postgres|mysql|sqlite|android|ios|aws|azure|desktop|모바일|데스크톱/g,
  );
  return matches?.length ?? 0;
}

function projectScale(planDraft?: SetupPlanSummary): 'small' | 'medium' | 'large' {
  if (planDraft === undefined) return 'medium';
  const features = planDraft.mvpFeatures.length;
  const stackHits = stackHitCount(planDraft.stackAndConstraints);
  const textLen = `${planDraft.goal} ${planDraft.stackAndConstraints}`.trim().length;
  let score = 0;
  if (features >= 6) score += 2;
  else if (features >= 3) score += 1;
  if (stackHits >= 3 || textLen > 180) score += 2;
  else if (stackHits >= 1 || textLen > 60) score += 1;
  if (score >= 3) return 'large';
  if (score <= 0) return 'small';
  return 'medium';
}

export function recommendEfficiencyStage(
  plans: PersonalPlansConfig,
  planDraft?: SetupPlanSummary,
): { readonly stage: SetupEfficiencyStage; readonly reason: string } {
  const active = activeSetupAis(plans);
  const capacities = active.map((ai) => planTokenCapacity(ai, plans));
  const multiCapable = capacities.filter((cap) => cap === 'very-high' || cap === 'high').length;
  const totalScore = capacities.reduce((sum, cap) => sum + CAPACITY_SCORE[cap], 0);
  const allTight = active.length > 0 && multiCapable === 0;
  const scale = projectScale(planDraft);
  const featureCount = planDraft?.mvpFeatures.length ?? 0;

  if (active.length === 0) {
    return { stage: 5, reason: '활성 요금제가 없어 최대 절약(5단계)을 추천합니다.' };
  }
  if (scale === 'large' && multiCapable >= 2) {
    return {
      stage: 2,
      reason: `대규모 기획(핵심 기능 ${featureCount}개)과 토큰 여유 AI ${multiCapable}종으로 속도 우선(2단계)을 추천합니다.`,
    };
  }
  if (scale === 'small' || allTight) {
    if (scale === 'small' && (allTight || totalScore <= 2)) {
      return { stage: 5, reason: '소규모 기획과 타이트한 요금제라 최대 절약(5단계)을 추천합니다.' };
    }
    return { stage: 4, reason: '소규모이거나 전원 타이트 요금제라 효율 우선(4단계)을 추천합니다.' };
  }
  return { stage: 3, reason: '중형 기획과 표준 요금제 구성이라 균형(3단계)을 추천합니다.' };
}

function splitTarget(ai: SetupAiKey, plans: PersonalPlansConfig, stage: SetupEfficiencyStage): number {
  const max = CAPACITY_MAX_SESSIONS[planTokenCapacity(ai, plans)];
  if (stage === 1) return max;
  if (stage === 2) return Math.min(max, 2);
  return Math.min(max, 1);
}

function nextSpecialtyDept(ai: SetupAiKey, used: ReadonlySet<string>): string {
  const found = SPECIALTY_DEPTS[ai].find((dept) => !used.has(dept));
  if (found !== undefined) return found;
  let n = 2;
  while (used.has(`${CLI_LABEL[AI_TO_CLI[ai]]} 실무팀 ${n}`)) n += 1;
  return `${CLI_LABEL[AI_TO_CLI[ai]]} 실무팀 ${n}`;
}

function capacityRank(ai: SetupAiKey, plans: PersonalPlansConfig): number {
  return -CAPACITY_SCORE[planTokenCapacity(ai, plans)];
}

function byCapacityThenPref(plans: PersonalPlansConfig): (a: SetupAiKey, b: SetupAiKey) => number {
  return (a, b) => capacityRank(a, plans) - capacityRank(b, plans) || BODY_PREF.indexOf(a) - BODY_PREF.indexOf(b);
}

export function buildOrgForEfficiencyStage(
  plans: PersonalPlansConfig,
  stage: SetupEfficiencyStage,
  planDraft?: SetupPlanSummary,
): { readonly roles: ProjectRoleSpec[]; readonly tradeoffsNote: string } {
  const active = activeSetupAis(plans);
  const heads = headCapableAis(plans);
  const headAi = pickAi(HEAD_PREF, heads);
  if (headAi === null) {
    return { roles: [], tradeoffsNote: '사용 가능한 Head 역할 AI가 없어 편성을 만들 수 없습니다.' };
  }

  const topicText = planDraft
    ? `${planDraft.topic} ${planDraft.goal} ${planDraft.stackAndConstraints} ${planDraft.mvpFeatures.join(' ')}`.trim()
    : '';
  const roles: ProjectRoleSpec[] = [roleFor(headAi, 'Head', HEAD_DEPT, plans, true)];
  const usedDepts = new Set<string>([HEAD_DEPT]);
  const sessionCount = new Map<SetupAiKey, number>([[headAi, 1]]);

  const capOf = (ai: SetupAiKey): PlanTokenCapacity => planTokenCapacity(ai, plans);
  const hardMax = (ai: SetupAiKey): number => CAPACITY_MAX_SESSIONS[capOf(ai)];

  const addBody = (ai: SetupAiKey): boolean => {
    const current = sessionCount.get(ai) ?? 0;
    if (current >= hardMax(ai)) return false;
    const dept = topicText ? bestRecommendedDept(ai, usedDepts, topicText) : nextSpecialtyDept(ai, usedDepts);
    if (usedDepts.has(dept)) return false;
    const wantHigh = ai === 'claude' || ai === 'codex' || capOf(ai) !== 'tight';
    roles.push(roleFor(ai, 'Body', dept, plans, wantHigh));
    usedDepts.add(dept);
    sessionCount.set(ai, current + 1);
    return true;
  };

  const fillTo = (ai: SetupAiKey, target: number): void => {
    while ((sessionCount.get(ai) ?? 0) < target) {
      if (!addBody(ai)) break;
    }
  };

  if (stage === 1 || stage === 2) {
    const order = BODY_PREF.filter((ai) => active.includes(ai)).slice().sort(byCapacityThenPref(plans));
    for (const ai of order) fillTo(ai, splitTarget(ai, plans, stage));
  } else if (stage === 3) {
    for (const ai of BODY_PREF) {
      if (!active.includes(ai) || ai === headAi) continue;
      fillTo(ai, 1);
    }
  } else if (stage === 4) {
    const others = BODY_PREF.filter((ai) => active.includes(ai) && ai !== headAi).slice().sort(byCapacityThenPref(plans));
    for (const ai of others.slice(0, 2)) fillTo(ai, 1);
  } else {
    const others = BODY_PREF.filter((ai) => active.includes(ai) && ai !== headAi).slice().sort(byCapacityThenPref(plans));
    const top = others[0];
    if (top !== undefined) fillTo(top, 1);
  }

  const tightNotes = active
    .filter((ai) => capOf(ai) === 'tight')
    .map((ai) => {
      const plan = planIdOf(ai, plans);
      return `${CLI_LABEL[AI_TO_CLI[ai]]} ${plan}는 토큰 한도가 타이트해 1세션으로 보호합니다.`;
    });
  const vendorSummary = formatVendorStrengthsBrief(roles.map((role) => role.cli));
  const countNote = availableAiCount(plans) <= 2 || stage === 1 || stage === 5 ? SINGLE_AI_TRADEOFFS : '';
  const tradeoffsNote = [
    `${STAGE_TITLE[stage]} 편성: Head 1명, 활성 AI는 요금제 토큰 여유량·특장점 부서로 배정합니다.`,
    vendorSummary,
    ...tightNotes,
    countNote,
  ].filter((line) => line !== '').join('\n');

  return { roles, tradeoffsNote };
}
