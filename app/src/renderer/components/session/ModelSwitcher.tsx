/**
 * Head 모델 드롭다운(DEC-41 · TASK-267 DEC-452): 모델·추론 수준을 고르고 [모델 전환]을 눌렀을 때만 model:switch-request를 보낸다.
 * 사용자가 직접 고르고 클릭하는 수동 모델 변경은 별도 2차 승인이 필요 없다(DEC-452).
 * 요금제에서 고를 수 있는 모든 모델·추론 수준을 노출하고, 초고비용 조합은 차단 버튼 대신 중립 참고 칩(`고비용 조합 · 즉시 전환`)만 표시한다.
 */

import { useEffect, useId, useState } from 'react';
import type { CliId, ModelSelection } from '../../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../../contracts/ipc-channels';
import { filterDynamicModelsForCli, formatRendererModelDisplayName, isDynamicHighCostModel, mergeDynamicModelOptions, normalizeCustomModelId, splitModelEffortSuffix, stripEffortFromModelOptions } from '../../logic/dynamic-models';
import { DEEPSEEK_DEPLOY_MODELS, cliToAi, detectDeepSeekProviderKind, effortsFor, modelsFor, modelsForDeepSeekProvider, planIdOf } from '../../logic/wizard';

const CUSTOM_MODEL_SENTINEL = '__custom__';
const DEPLOY_MODEL_SET: ReadonlySet<string> = new Set(DEEPSEEK_DEPLOY_MODELS);

function hasDeployModelHint(model: string, dynamicModels?: readonly string[]): boolean {
  const candidates = dynamicModels ? [model, ...dynamicModels] : [model];
  return candidates.some((id) => {
    const trimmed = id.trim();
    return DEPLOY_MODEL_SET.has(trimmed) || trimmed.startsWith('deepseek-ai/') || trimmed.startsWith('zai-org/');
  });
}

function resolveModelsForSwitcher(
  cli: CliId,
  plans: PersonalPlansConfig,
  model: string,
  dynamicModels?: readonly string[],
  deepseekRawPlanLabel?: string | null,
): readonly string[] {
  if (cli !== 'deepseek') return modelsFor(cliToAi(cli), plans);
  if (planIdOf('deepseek', plans) === 'disabled') return [];
  if (typeof deepseekRawPlanLabel === 'string' && deepseekRawPlanLabel.trim() !== '') {
    return modelsForDeepSeekProvider(deepseekRawPlanLabel);
  }
  return hasDeployModelHint(model, dynamicModels) ? DEEPSEEK_DEPLOY_MODELS : modelsForDeepSeekProvider(deepseekRawPlanLabel);
}

interface Props {
  readonly cli: CliId;
  readonly model: string;
  readonly effort: string | null;
  readonly plans: PersonalPlansConfig;
  readonly disabled: boolean;
  readonly dynamicModels?: readonly string[];
  /** DeepSeek 공급자 판별용 스냅샷 `rawPlanLabel`(예: `'Deploy.com 연결됨'` · `'잔액 약 $15.00 (50%)'`). */
  readonly deepseekRawPlanLabel?: string | null;
  readonly onRequest: (to: ModelSelection) => Promise<boolean | null>;
}

export function ModelSwitcher({ cli, model, effort, plans, disabled, dynamicModels, deepseekRawPlanLabel, onRequest }: Props) {
  const id = useId();
  const ai = cliToAi(cli);
  const models = resolveModelsForSwitcher(cli, plans, model, dynamicModels, deepseekRawPlanLabel);
  const effectiveDynamicModels =
    cli === 'deepseek' && typeof deepseekRawPlanLabel === 'string' && deepseekRawPlanLabel.trim() !== ''
      ? (dynamicModels ?? []).filter((m) =>
          detectDeepSeekProviderKind(deepseekRawPlanLabel) === 'deploy' ? true : !DEPLOY_MODEL_SET.has(m.trim()),
        )
      : (dynamicModels ?? []);
  const efforts = effortsFor(ai);
  // TASK-612: agy는 저장된 결합 ID를 모델명·추론 깊이로 나눠 다룬다. 다른 CLI는 값을 그대로 쓴다.
  const isAgy = cli === 'agy';
  const parsed = isAgy ? splitModelEffortSuffix(model) : null;
  const baseModel = parsed?.model ?? model;
  const baseEffort = effort ?? parsed?.effort ?? '';
  const [nextModel, setNextModel] = useState(baseModel);
  const [nextEffort, setNextEffort] = useState(isAgy ? baseEffort : (effort ?? efforts[0] ?? ''));
  const [customMode, setCustomMode] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setNextModel(baseModel);
    setNextEffort(baseEffort);
    setCustomMode(false);
    setCustomInput('');
  }, [model, effort, baseModel, baseEffort]);

  // 현재 활성 모델이 요금제 목록에 없으면 맨 앞에 보존하고 동적 감지 모델과 중복 제거해 병합한다.
  const options = isAgy
    ? mergeDynamicModelOptions(stripEffortFromModelOptions(models), filterDynamicModelsForCli('agy', effectiveDynamicModels), nextModel)
    : mergeDynamicModelOptions(models, filterDynamicModelsForCli(cli, effectiveDynamicModels), nextModel);
  const effortOptions = nextEffort === '' || efforts.includes(nextEffort) ? efforts : [nextEffort, ...efforts];
  const normalizedCustom = customMode ? normalizeCustomModelId(customInput) : null;
  const customModel = isAgy && normalizedCustom !== null ? splitModelEffortSuffix(normalizedCustom).model : normalizedCustom;
  const effectiveModel = customMode ? (customModel ?? '') : nextModel;
  const validModel = effectiveModel !== '';
  const customInvalid = customMode && customInput.trim() !== '' && normalizedCustom === null;
  const changed = validModel && (effectiveModel !== baseModel || nextEffort !== baseEffort);
  const highCost = validModel && isDynamicHighCostModel(cli, effectiveModel, nextEffort);

  const handleModelChange = (value: string) => {
    if (value === CUSTOM_MODEL_SENTINEL) {
      setCustomMode(true);
      setCustomInput('');
      return;
    }
    setCustomMode(false);
    setCustomInput('');
    setNextModel(value);
  };

  const cancelCustom = () => {
    setCustomMode(false);
    setCustomInput('');
    setNextModel(baseModel);
    setNextEffort(baseEffort);
  };

  // 직접 입력한 ID에 추론 접미사가 있으면 추론 수준 칸에 옮겨 보이게 한다(TASK-612).
  const handleCustomInput = (value: string) => {
    setCustomInput(value);
    const typed = isAgy ? splitModelEffortSuffix(value).effort : null;
    if (typed !== null && efforts.includes(typed)) setNextEffort(typed);
  };

  const request = async () => {
    if (!validModel || !changed) return;
    setBusy(true);
    try {
      await onRequest({ model: effectiveModel, effort: nextEffort === '' ? null : nextEffort });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="model-switch" role="group" aria-label="모델 전환">
      <label className="sr-only" htmlFor={`${id}-m`}>
        모델
      </label>
      <select
        id={`${id}-m`}
        className="select"
        value={customMode ? CUSTOM_MODEL_SENTINEL : nextModel}
        disabled={disabled || busy}
        onChange={(e) => handleModelChange(e.target.value)}
      >
        {options.map((m) => (
          <option key={m} value={m}>
            {formatRendererModelDisplayName(m)}
          </option>
        ))}
        <option value={CUSTOM_MODEL_SENTINEL}>직접 모델 ID 입력…</option>
      </select>
      {customMode && (
        <>
          <input
            id={`${id}-c`}
            type="text"
            className="input"
            value={customInput}
            disabled={disabled || busy}
            placeholder="예: gemini-4-neon-high"
            aria-label="직접 모델 ID"
            maxLength={80}
            onChange={(e) => handleCustomInput(e.target.value)}
          />
          <button type="button" className="btn btn-sm" disabled={disabled || busy} onClick={cancelCustom}>
            취소
          </button>
        </>
      )}
      <label className="sr-only" htmlFor={`${id}-e`}>
        추론 수준
      </label>
      <select id={`${id}-e`} className="select" value={nextEffort} disabled={disabled || busy} onChange={(e) => setNextEffort(e.target.value)}>
        {effort === null && <option value="">기본</option>}
        {effortOptions.map((e) => (
          <option key={e} value={e}>
            {e}
          </option>
        ))}
      </select>
      <button type="button" className="btn btn-sm" disabled={disabled || busy || !changed} onClick={() => void request()}>
        모델 전환
      </button>
      {customInvalid && (
        <span className="pill tone-muted" role="status">
          모델 ID 형식을 확인하세요
        </span>
      )}
      {highCost && changed && (
        <span className="pill tone-muted" role="status">
          고비용 조합 · 즉시 전환
        </span>
      )}
    </div>
  );
}
