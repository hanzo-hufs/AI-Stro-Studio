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

const CLAUDE_TOP = ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5'] as const;
const CODEX_STD = ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.2 Mini'] as const;
const GEMINI_ULTRA = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'] as const;
const COPILOT_PRO = ['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6'] as const;
const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
const GROK_MODELS = ['grok-4.6'] as const;

export const SETUP_PLAN_MODELS: Record<SetupAiKey, readonly SetupPlanModels[]> = {
  claude: [
    { id: 'ultra', weight: 220, models: CLAUDE_TOP },
    { id: 'max', weight: 95, models: CLAUDE_TOP },
    { id: 'pro', weight: 22, models: ['Sonnet 5.5', 'Opus 5.5', 'Haiku 5.5'] },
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

export function modelsForPlan(ai: SetupAiKey, plans: PersonalPlansConfig): readonly string[] {
  return planEntryOf(ai, plans)?.models ?? [];
}

export function defaultEffortFor(ai: SetupAiKey, plans: PersonalPlansConfig, wantHigh: boolean): string {
  const id = planIdOf(ai, plans);
  if (id === 'free' || id === 'go') return 'medium';
  return wantHigh ? 'high' : 'medium';
}

/** 사용 가능 모델의 상대 성능. 제한·무료 표기는 감점. */
export function setupModelScore(model: string): number {
  const text = model.toLowerCase();
  const limited = /제한|무료/.test(text);
  let score = 50;
  if (text.includes('opus 5.5') || text.includes('claude-opus-4.6')) score = 100;
  else if (text.includes('gpt-6.2 sol')) score = 96;
  else if (text.includes('gpt-6.2 astra')) score = 92;
  else if (text.includes('gemini-4-neon')) score = 94;
  else if (text.includes('sonnet')) score = 88;
  else if (text.includes('grok-4.6')) score = 84;
  else if (text.includes('gemini-4-carbon')) score = 82;
  else if (text.includes('gemini-helium') || text.includes('gemini-4-helium')) score = 79;
  else if (text.includes('gemini-4-hydrogen')) score = 76;
  else if (text.includes('gpt-6.2 mini')) score = 70;
  else if (text.includes('deepseek-v4-pro')) score = 68;
  else if (text.includes('gpt-5.1')) score = 66;
  else if (text.includes('deepseek-flash')) score = 62;
  else if (text.includes('gpt-5-mini') || text === 'auto') score = 55;
  else if (text.includes('haiku') || text.includes('luna')) score = 48;
  return limited ? Math.max(20, score - 30) : score;
}

export function rankScore(model: string, planWeight: number): number {
  return setupModelScore(model) * 100 + planWeight;
}
