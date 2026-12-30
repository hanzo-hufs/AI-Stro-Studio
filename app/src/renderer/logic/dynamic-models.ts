/**
 * DEC-505(TASK-358): 동적 모델 옵션 병합 · 등급 분류 · G-19 고비용 보수 판정 순수 유틸.
 * 내장 정적 목록에 없는 신규 모델 ID를 중복 제거·검증하고 안전한 기본값으로 분류한다.
 * DOM 및 IPC에 의존하지 않는다.
 */

import type { CliId } from '../../../contracts/cli-adapter';
import { isHighCostSelection } from './wizard';

export type DynamicModelTier = 'light' | 'standard' | 'high' | 'flagship';

const CUSTOM_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const CUSTOM_MODEL_MAX_LENGTH = 80;
const GEMINI_4_HELIUM_PREFIX = 'gemini-4-helium';
const GEMINI_HELIUM_CANONICAL = 'gemini-helium';

const EFFORT_SUFFIX_RE = /^(.+)-(minimal|none|low|medium|high|xhigh|max)$/i;
const SIMPLE_WORD_RE = /^[^-/:.\d]*$/;

const FLAGSHIP_RE = /(?:^|[^a-z0-9])(?:opus|astra|orchestrator|ultra(?:fast)?|pro-max)(?:[^a-z0-9]|$)/;
const LIGHT_RE = /(?:^|[^a-z0-9])(?:flash|mini|lite|haiku|fast)(?:[^a-z0-9]|$)/;
const HIGH_RE = /(?:^|[^a-z0-9])(?:pro|sonnet|neon|carbon|codex)(?:[^a-z0-9]|$)/;

/**
 * 모델 ID 패턴으로 등급을 분류한다.
 * 단어 경계 정규식으로 `gemini` 내부의 `mini` 오탐을 방지한다.
 * 판정 우선순위: flagship → light → high → standard(미지 신규 모델 기본값).
 * (예: `GPT-6.2 Astra (Ultrafast)`는 `fast`보다 `astra`/`ultrafast`가 우선해 `flagship`,
 * `pro-max`는 `pro`보다 우선해 `flagship`으로 분류된다.)
 */
export function classifyDynamicModelTier(_cli: CliId, modelId: string): DynamicModelTier {
  const lower = modelId.trim().toLowerCase();
  if (lower === '') return 'standard';
  if (FLAGSHIP_RE.test(lower)) return 'flagship';
  if (LIGHT_RE.test(lower)) return 'light';
  if (HIGH_RE.test(lower)) return 'high';
  return 'standard';
}

/**
 * G-19 fail-closed 고비용 판정.
 * 기존 `isHighCostSelection` 결과, `flagship` 등급, 또는 `xhigh`/`max` 추론 수준 중 하나라도 해당하면 `true`를 반환한다.
 */
export function isDynamicHighCostModel(cli: CliId, modelId: string, effort: string | null): boolean {
  const normalizedEffort = (effort ?? '').trim().toLowerCase();
  if (normalizedEffort === 'xhigh' || normalizedEffort === 'max') return true;
  if (isHighCostSelection(cli, modelId, effort ?? '')) return true;
  return classifyDynamicModelTier(cli, modelId) === 'flagship';
}

/**
 * 사용자 직접 입력 모델 ID를 검증·정규화한다.
 * - 앞뒤 공백 제거 후 1~80자여야 한다.
 * - 제어 문자·내부 공백을 포함한 비허용 문자는 거부한다(`/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/`).
 * - `gemini-4-helium` 접두어는 `gemini-helium`으로 정규화한다.
 */
export function normalizeCustomModelId(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > CUSTOM_MODEL_MAX_LENGTH) return null;
  if (!CUSTOM_MODEL_ID_RE.test(trimmed)) return null;
  if (trimmed.toLowerCase().startsWith(GEMINI_4_HELIUM_PREFIX)) {
    return `${GEMINI_HELIUM_CANONICAL}${trimmed.slice(GEMINI_4_HELIUM_PREFIX.length)}`;
  }
  return trimmed;
}

/**
 * TASK-612: `agy`의 결합 ID(`gemini-4-neon-high`)를 모델명과 추론 깊이로 나눈다.
 * 레거시 `gemini-4-helium` 접두어는 `gemini-helium`으로 정규화한다.
 */
export function splitModelEffortSuffix(rawModel: string): { readonly model: string; readonly effort: string | null } {
  const trimmed = rawModel.trim();
  const match = EFFORT_SUFFIX_RE.exec(trimmed);
  const base = match ? match[1]! : trimmed;
  const model = base.toLowerCase().startsWith(GEMINI_4_HELIUM_PREFIX)
    ? `${GEMINI_HELIUM_CANONICAL}${base.slice(GEMINI_4_HELIUM_PREFIX.length)}`
    : base;
  return { model, effort: match ? match[2]!.toLowerCase() : null };
}

/** TASK-612: 추론 접미사를 떼고, 섹션 제목 같은 단독 단어를 거른 뒤, 등장 순서대로 중복 제거한다(대소문자 무시). */
export function stripEffortFromModelOptions(models: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of models) {
    const { model } = splitModelEffortSuffix(raw);
    const key = model.toLowerCase();
    if (SIMPLE_WORD_RE.test(model) || seen.has(key)) continue;
    seen.add(key);
    out.push(model);
  }
  return out;
}

const GROK_MODEL_RE = /^grok(?:[-_./]|$)/i;
const AGY_GEMINI_ONLY_RE = /^gemini[-_./]/i;
const AGY_ORCHESTRATOR_RE = /(?:^|[-_./:])orchestrator(?:[-_./:]|$)/i;

/** 공급자별 동적 모델 정제: `grok`은 Grok 계열만, `agy`는 추론 접미사 분리 + 순수 Gemini 모델만(오케스트레이터·타사 제외). */
export function filterDynamicModelsForCli(cli: CliId, models: readonly string[]): readonly string[] {
  if (cli === 'agy') {
    return stripEffortFromModelOptions(models).filter(
      (id) => AGY_GEMINI_ONLY_RE.test(id) && !AGY_ORCHESTRATOR_RE.test(id),
    );
  }
  if (cli === 'grok') {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of models) {
      const trimmed = raw.trim();
      const key = trimmed.toLowerCase();
      if (!GROK_MODEL_RE.test(trimmed) || seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }
    return out;
  }
  return models;
}

const MODEL_TOKEN_MAP: Readonly<Record<string, string>> = {
  pro: 'Pro',
  flash: 'Flash',
  lite: 'Lite',
  mini: 'Mini',
  nano: 'Nano',
  codex: 'Codex',
  sol: 'Sol',
  astra: 'Astra',
  neon: 'Neon',
  carbon: 'Carbon',
  helium: 'Helium',
  hydrogen: 'Hydrogen',
  ultra: 'Ultra',
  ultrafast: 'Ultrafast',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  turbo: 'Turbo',
  preview: 'Preview',
  alpha: 'Alpha',
  beta: 'Beta',
  fast: 'Fast',
  max: 'Max',
};

function formatModelToken(token: string): string {
  const lower = token.toLowerCase();
  const known = MODEL_TOKEN_MAP[lower];
  if (known !== undefined) return known;
  if (/^v\d+(?:\.\d+)*$/i.test(token)) return token.toUpperCase();
  if (/^\d+(?:\.\d+)*$/.test(token)) return token;
  return token.length > 0 ? `${token[0]!.toUpperCase()}${token.slice(1)}` : token;
}

/**
 * DEC-575: 실시간 CLI 모델 ID를 깔끔한 UI 표시 이름으로 변환한다.
 * 예: `claude-opus-5-6` → `Claude Opus 5.6`, `gpt-6.5-codex` → `GPT-6.5 Codex`,
 * `gemini-5-pro` → `Gemini 5 Pro`, `grok-5` → `Grok 5`.
 */
export function formatRendererModelDisplayName(modelId: string, officialName?: string | null): string {
  if (typeof officialName === 'string' && officialName.trim() !== '') return officialName.trim();
  const trimmed = modelId.trim();
  if (trimmed === '' || trimmed.includes(' ') || trimmed.includes('/') || trimmed.toLowerCase() === 'auto') {
    return trimmed;
  }

  const claudeMatch = /^claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?(?:-(.+))?$/i.exec(trimmed);
  if (claudeMatch) {
    const family = formatModelToken(claudeMatch[1]!);
    const version = claudeMatch[3] ? `${claudeMatch[2]}.${claudeMatch[3]}` : claudeMatch[2]!;
    const suffix = claudeMatch[4] && !/^\d{8}$/.test(claudeMatch[4])
      ? ` ${claudeMatch[4].split('-').filter(Boolean).map(formatModelToken).join(' ')}`
      : '';
    return `Claude ${family} ${version}${suffix}`;
  }

  const gptMatch = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(trimmed);
  if (gptMatch) {
    const version = gptMatch[1]!;
    const rest = gptMatch[2]
      ? ` ${gptMatch[2].split('-').filter(Boolean).map(formatModelToken).join(' ')}`
      : '';
    return `GPT-${version}${rest}`;
  }

  const geminiMatch = /^gemini-(?:(\d+(?:\.\d+)?)-)?(.+)$/i.exec(trimmed);
  if (geminiMatch) {
    const version = geminiMatch[1] ? ` ${geminiMatch[1]}` : '';
    const rest = geminiMatch[2]!.split('-').filter(Boolean).map(formatModelToken).join(' ');
    return `Gemini${version} ${rest}`;
  }

  const grokMatch = /^grok-(\d+(?:\.\d+)?)(?:-(.+))?$/i.exec(trimmed);
  if (grokMatch) {
    const version = grokMatch[1]!;
    const rest = grokMatch[2]
      ? ` ${grokMatch[2].split('-').filter(Boolean).map(formatModelToken).join(' ')}`
      : '';
    return `Grok ${version}${rest}`;
  }

  const deepseekMatch = /^deepseek-(.+)$/i.exec(trimmed);
  if (deepseekMatch) {
    const rest = deepseekMatch[1]!.split('-').filter(Boolean).map(formatModelToken).join(' ');
    return `DeepSeek ${rest}`;
  }

  return trimmed;
}

/**
 * DEC-575: `dynamicModels`가 1개 이상 존재하면 `currentModel` → `dynamicModels`(실시간 CLI 정본 최상단) → `baseModels` 순으로,
 * 비어 있으면 `currentModel` → `baseModels` 순으로 중복 제거해 병합한다.
 */
export function mergeDynamicModelOptions(
  baseModels: readonly string[],
  dynamicModels: readonly string[],
  currentModel?: string,
): readonly string[] {
  const seen = new Set<string>();
  const merged: string[] = [];

  const push = (value: string | undefined) => {
    if (value === undefined) return;
    const trimmed = value.trim();
    if (trimmed === '' || seen.has(trimmed)) return;
    seen.add(trimmed);
    merged.push(trimmed);
  };

  push(currentModel);
  const hasDynamic = dynamicModels.some((model) => model.trim() !== '');
  if (hasDynamic) {
    for (const model of dynamicModels) push(model);
    for (const model of baseModels) push(model);
  } else {
    for (const model of baseModels) push(model);
  }
  return merged;
}
