/**
 * Set-UP 요금제·모델 카탈로그. 렌더러 `wizard.ts` PLAN_CATALOG와 같은 표시값을 메인에서 독립 복제한다
 * (렌더러 import 금지 · Wave 2 계약 변경 없음).
 */
import type { CliId } from '../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';

export const SETUP_AI_KEYS = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const;
export type SetupAiKey = (typeof SETUP_AI_KEYS)[number];

export const BODY_ONLY_AI: readonly SetupAiKey[] = ['deepseek', 'grok'];

export const AI_TO_CLI: Record<SetupAiKey, CliId> = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'agy',
  copilot: 'copilot',
  deepseek: 'deepseek',
  grok: 'grok',
};

export const CLI_TO_AI: Record<CliId, SetupAiKey> = {
  claude: 'claude',
  codex: 'codex',
  agy: 'gemini',
  copilot: 'copilot',
  deepseek: 'deepseek',
  grok: 'grok',
};

export const CLI_LABEL: Record<CliId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Gemini',
  copilot: 'Copilot',
  deepseek: 'DeepSeek',
  grok: 'Grok',
};

export const HUB_AI_FOLDERS = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const;

export interface SetupPlanModels {
  readonly id: string;
  readonly weight: number;
  readonly models: readonly string[];
}

const CLAUDE_TOP = ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'] as const;
const CODEX_STD = ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.2 Mini'] as const;
const GEMINI_ULTRA = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'] as const;
const COPILOT_PRO = ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6'] as const;
const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
const GROK_MODELS = ['grok-4.6'] as const;

export const SETUP_PLAN_MODELS: Record<SetupAiKey, readonly SetupPlanModels[]> = {
  claude: [
    { id: 'ultra', weight: 220, models: CLAUDE_TOP },
    { id: 'max', weight: 95, models: CLAUDE_TOP },
    { id: 'pro', weight: 22, models: ['Sonnet 5.6', 'Opus 5.6', 'Haiku 5.5'] },
  ],
  codex: [
    { id: 'pro_500', weight: 320, models: ['GPT-6.2 Sol', 'GPT-6.2 Astra (Ultrafast)', 'GPT-6.2 Mini'] },
    { id: 'pro_200', weight: 200, models: CODEX_STD },
    { id: 'pro_100', weight: 95, models: CODEX_STD },
    { id: 'plus', weight: 24, models: CODEX_STD },
    { id: 'go', weight: 12, models: ['GPT-6.2 Mini', 'GPT-6.2 Sol (제한)'] },
    { id: 'free', weight: 6, models: ['GPT-6.2 Mini (무료)', 'GPT-6.2 Sol (제한)'] },
  ],
  gemini: [
    { id: 'ultra_20x', weight: 240, models: GEMINI_ULTRA },
    { id: 'ultra_5x', weight: 95, models: GEMINI_ULTRA },
    { id: 'pro', weight: 24, models: GEMINI_ULTRA },
    { id: 'plus', weight: 12, models: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon (제한)'] },
    { id: 'free', weight: 6, models: ['gemini-4-hydrogen (무료)'] },
  ],
  copilot: [
    { id: 'pro_plus', weight: 85, models: ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6', 'claude-opus-4.6'] },
    { id: 'pro_student', weight: 28, models: COPILOT_PRO },
    { id: 'pro', weight: 28, models: COPILOT_PRO },
    { id: 'free', weight: 6, models: ['auto', 'gpt-5-mini'] },
  ],
  deepseek: [
    { id: 'pay-as-you-go', weight: 8, models: DEEPSEEK_MODELS },
  ],
  grok: [
    { id: 'pro', weight: 24, models: GROK_MODELS },
    { id: 'pay-as-you-go', weight: 8, models: GROK_MODELS },
  ],
};

export function planIdOf(ai: SetupAiKey, plans: PersonalPlansConfig): string {
  return plans[ai] ?? 'disabled';
}

export function isPlanActive(ai: SetupAiKey, plans: PersonalPlansConfig): boolean {
  return planIdOf(ai, plans) !== 'disabled';
}

export function activeSetupAis(plans: PersonalPlansConfig): SetupAiKey[] {
  return SETUP_AI_KEYS.filter((ai) => isPlanActive(ai, plans));
}

export function headCapableAis(plans: PersonalPlansConfig): SetupAiKey[] {
  return activeSetupAis(plans).filter((ai) => !BODY_ONLY_AI.includes(ai));
}

export function canLeadAsHead(cli: CliId): boolean {
  return !BODY_ONLY_AI.includes(CLI_TO_AI[cli]);
}

export function planEntryOf(ai: SetupAiKey, plans: PersonalPlansConfig): SetupPlanModels | null {
  const id = planIdOf(ai, plans);
  if (id === 'disabled') return null;
  return SETUP_PLAN_MODELS[ai].find((entry) => entry.id === id) ?? null;
}

export type SetupModelsByCli = Readonly<Partial<Record<CliId, readonly string[]>>>;

export function modelsForPlan(
  ai: SetupAiKey,
  plans: PersonalPlansConfig,
  dynamicModels?: SetupModelsByCli,
): readonly string[] {
  const entry = planEntryOf(ai, plans);
  if (entry === null) return [];
  const live = dynamicModels?.[AI_TO_CLI[ai]]?.map((model) => model.trim()).filter(Boolean);
  return live?.length ? [...new Set(live)] : entry.models;
}

export function defaultEffortFor(ai: SetupAiKey, plans: PersonalPlansConfig, wantHigh: boolean): string {
  const id = planIdOf(ai, plans);
  if (id === 'free' || id === 'go') return 'medium';
  return wantHigh ? 'high' : 'medium';
}

/** 사용 가능 모델의 상대 성능. 제한·무료 표기는 감점. */
export function setupModelScore(model: string): number {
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

export function rankScore(model: string, planWeight: number): number {
  return setupModelScore(model) * 100 + planWeight;
}
