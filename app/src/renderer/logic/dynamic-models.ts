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
 * `currentModel`(비어 있지 않을 때) → `baseModels` → `dynamicModels` 순으로 중복 제거해 병합한다.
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
  for (const model of baseModels) push(model);
  for (const model of dynamicModels) push(model);
  return merged;
}
