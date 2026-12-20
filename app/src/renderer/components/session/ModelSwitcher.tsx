/**
 * Head 모델 드롭다운(DEC-41 · TASK-267 DEC-452): 모델·추론 수준을 고르고 [모델 전환]을 눌렀을 때만 model:switch-request를 보낸다.
 * 사용자가 직접 고르고 클릭하는 수동 모델 변경은 별도 2차 승인이 필요 없다(DEC-452).
 * 요금제에서 고를 수 있는 모든 모델·추론 수준을 노출하고, 초고비용 조합은 차단 버튼 대신 중립 참고 칩(`고비용 조합 · 즉시 전환`)만 표시한다.
 */

import { useEffect, useId, useState } from 'react';
import type { CliId, ModelSelection } from '../../../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../../../contracts/ipc-channels';
import { isDynamicHighCostModel, mergeDynamicModelOptions, normalizeCustomModelId } from '../../logic/dynamic-models';
import { cliToAi, effortsFor, modelsFor } from '../../logic/wizard';

const CUSTOM_MODEL_SENTINEL = '__custom__';

interface Props {
  readonly cli: CliId;
  readonly model: string;
  readonly effort: string | null;
  readonly plans: PersonalPlansConfig;
  readonly disabled: boolean;
  readonly dynamicModels?: readonly string[];
  readonly onRequest: (to: ModelSelection) => Promise<boolean | null>;
}

export function ModelSwitcher({ cli, model, effort, plans, disabled, dynamicModels, onRequest }: Props) {
  const id = useId();
  const ai = cliToAi(cli);
  const models = modelsFor(ai, plans);
  const efforts = effortsFor(ai);
  const [nextModel, setNextModel] = useState(model);
  const [nextEffort, setNextEffort] = useState(effort ?? efforts[0] ?? '');
  const [customMode, setCustomMode] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setNextModel(model);
    setNextEffort(effort ?? '');
    setCustomMode(false);
    setCustomInput('');
  }, [model, effort]);

  // 현재 활성 모델이 요금제 목록에 없으면 맨 앞에 보존하고 동적 감지 모델과 중복 제거해 병합한다.
  const options = mergeDynamicModelOptions(models, dynamicModels ?? [], nextModel);
  const effortOptions = nextEffort === '' || efforts.includes(nextEffort) ? efforts : [nextEffort, ...efforts];
  const normalizedCustom = customMode ? normalizeCustomModelId(customInput) : null;
  const effectiveModel = customMode ? (normalizedCustom ?? '') : nextModel;
  const validModel = effectiveModel !== '';
  const customInvalid = customMode && customInput.trim() !== '' && normalizedCustom === null;
  const changed = validModel && (effectiveModel !== model || nextEffort !== (effort ?? ''));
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
    setNextModel(model);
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
            {m}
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
            onChange={(e) => setCustomInput(e.target.value)}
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
