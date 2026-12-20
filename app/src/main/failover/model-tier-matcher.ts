import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';

export type ModelPerformanceTier = 'light' | 'standard' | 'high' | 'flagship';

export interface EquivalentModelMatch {
  readonly tier: ModelPerformanceTier;
  readonly matchedTier: ModelPerformanceTier;
  readonly selection: ModelSelection;
  readonly downgradedFromFlagship: boolean;
}

const MODEL_NAMES: Readonly<Record<CliId, Readonly<Record<ModelPerformanceTier, ModelSelection>>>> = {
  claude: {
    light: { model: 'haiku', effort: 'medium' },
    standard: { model: 'claude-sonnet-5-5', effort: 'medium' },
    high: { model: 'claude-sonnet-5-5', effort: 'high' },
    flagship: { model: 'claude-fable-5-2', effort: 'high' },
  },
  codex: {
    light: { model: 'gpt-6-luna', effort: 'medium' },
    standard: { model: 'gpt-6.2-sol', effort: 'medium' },
    high: { model: 'gpt-6.2-sol', effort: 'high' },
    flagship: { model: 'gpt-6.2-astra', effort: 'high' },
  },
  agy: {
    light: { model: 'gemini-4-hydrogen', effort: 'low' },
    standard: { model: 'gemini-4-neon', effort: 'medium' },
    high: { model: 'gemini-4-neon', effort: 'high' },
    flagship: { model: 'gemini-4-neon', effort: 'xhigh' },
  },
  copilot: {
    light: { model: 'auto', effort: 'low' },
    standard: { model: 'auto', effort: 'medium' },
    high: { model: 'claude-sonnet-4.6', effort: 'high' },
    flagship: { model: 'claude-opus-4.6', effort: 'high' },
  },
  // TASK-139(DEC-194): 기본 `deepseek-flash`, 고난도만 `deepseek-v4-pro`. 종량제라 flagship도 `max` 추론은 쓰지 않는다.
  deepseek: {
    light: { model: 'deepseek-flash', effort: 'low' },
    standard: { model: 'deepseek-flash', effort: 'medium' },
    high: { model: 'deepseek-flash', effort: 'high' },
    flagship: { model: 'deepseek-v4-pro', effort: 'high' },
  },
  // TASK-156(DEC-236): Grok은 현재 모델이 `grok-4.6` 하나뿐이라 등급은 추론 수준으로만 나눈다(고비용 승격 규칙 없음, 값은 라이브 확인 전 설계값).
  grok: {
    light: { model: 'grok-4.6', effort: 'low' },
    standard: { model: 'grok-4.6', effort: 'medium' },
    high: { model: 'grok-4.6', effort: 'high' },
    flagship: { model: 'grok-4.6', effort: 'high' },
  },
};

export function classifyModelTier(
  _cli: CliId,
  selection: ModelSelection | null,
): ModelPerformanceTier {
  if (!selection) return 'standard';

  const model = selection.model.toLowerCase();
  const effort = selection.effort?.toLowerCase() ?? '';

  if (/\b(fable|astra)\b/.test(model) || ['xhigh', 'max', 'ultra'].includes(effort)) return 'flagship';
  if (/\bopus\b/.test(model) || (/\b(sonnet|sol|neon)\b/.test(model) && effort === 'high')) return 'high';
  if (/\b(haiku|luna|mini|hydrogen)\b/.test(model) || ['low', 'none'].includes(effort)) return 'light';
  return 'standard';
}

export function matchEquivalentModel(input: {
  readonly originalCli: CliId;
  readonly originalSelection: ModelSelection | null;
  readonly targetCli: CliId;
  readonly allowHighCost?: boolean;
}): EquivalentModelMatch {
  const tier = classifyModelTier(input.originalCli, input.originalSelection);
  const downgradedFromFlagship = tier === 'flagship' && input.allowHighCost !== true;
  const matchedTier = downgradedFromFlagship ? 'high' : tier;
  const selection = MODEL_NAMES[input.targetCli][matchedTier];

  return {
    tier,
    matchedTier,
    selection: { ...selection },
    downgradedFromFlagship,
  };
}
