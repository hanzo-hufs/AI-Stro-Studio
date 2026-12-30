/**
 * TASK-484-R1 (DEC-558 Beta 2.0.0 Phase 1-B): 로컬 AI(Ollama · LM Studio · OpenAI 호환 서버) 전역 설정 패널.
 * DEC-33 준수: 인라인 style/이벤트 0건, 평문 API 키 저장 금지(환경변수 전용).
 */
import { useEffect, useId, useState } from 'react';
import type {
  LocalAiProbeResponse,
  LocalAiProbeResultDto,
  LocalAiProviderKind,
  LocalAiSettings,
} from '../../../../contracts/ipc-channels';
import { useIpc } from '../../data/bridge';
import { resolveLocalAiSettings } from '../../logic/settings';

const PROVIDER_OPTIONS: readonly { readonly id: LocalAiProviderKind; readonly label: string; readonly defaultUrl: string }[] = [
  { id: 'ollama', label: 'Ollama (127.0.0.1:11434)', defaultUrl: 'http://127.0.0.1:11434' },
  { id: 'lmstudio', label: 'LM Studio (127.0.0.1:1234)', defaultUrl: 'http://127.0.0.1:1234' },
  { id: 'openai-compatible', label: 'OpenAI 호환 서버', defaultUrl: 'http://127.0.0.1:8000' },
];

const PROVIDER_LABEL: Readonly<Record<LocalAiProviderKind, string>> = {
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  'openai-compatible': 'OpenAI 호환',
};

function defaultUrlFor(provider: LocalAiProviderKind): string {
  return PROVIDER_OPTIONS.find((item) => item.id === provider)?.defaultUrl ?? 'http://127.0.0.1:11434';
}

interface Props {
  readonly settings?: LocalAiSettings | null;
  readonly onSave: (next: LocalAiSettings) => Promise<string | null | void> | void;
  /** SSR·테스트용 초기 감지 결과 주입(선택). */
  readonly initialProbeResults?: readonly LocalAiProbeResultDto[];
  /** 테스트용 감지 콜백 주입(생략 시 IPC `local-ai:probe` 사용). */
  readonly onProbe?: (customBaseUrl?: string) => Promise<LocalAiProbeResponse>;
}

export function LocalAiPanel({ settings, onSave, initialProbeResults = [], onProbe }: Props) {
  const id = useId();
  const resolved = resolveLocalAiSettings(settings);
  const [draft, setDraft] = useState<LocalAiSettings>(resolved);
  const [dirty, setDirty] = useState(false);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [endpoints, setEndpoints] = useState<readonly LocalAiProbeResultDto[]>(initialProbeResults);
  const [statusMessage, setStatusMessage] = useState('');
  const ipc = useIpc();

  useEffect(() => {
    if (dirty) return;
    setDraft(resolved);
  }, [
    dirty,
    resolved.enabled,
    resolved.provider,
    resolved.baseUrl,
    resolved.model,
    resolved.headAllowed,
    resolved.bodyHelperEnabled,
  ]);

  const updateDraft = (patch: Partial<LocalAiSettings>) => {
    setDirty(true);
    setStatusMessage('');
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleProviderChange = (nextProvider: LocalAiProviderKind) => {
    const knownDefault = PROVIDER_OPTIONS.some((opt) => opt.defaultUrl === draft.baseUrl.trim());
    updateDraft({
      provider: nextProvider,
      baseUrl: knownDefault || draft.baseUrl.trim() === '' ? defaultUrlFor(nextProvider) : draft.baseUrl,
    });
  };

  const detectedModels = endpoints
    .filter((ep) => ep.reachable)
    .flatMap((ep) => ep.models.map((m) => m.id))
    .filter((modelId, idx, arr) => modelId !== '' && arr.indexOf(modelId) === idx);

  const runProbe = async () => {
    setProbing(true);
    setStatusMessage('');
    try {
      const customBaseUrl = draft.baseUrl.trim() || undefined;
      const response = onProbe
        ? await onProbe(customBaseUrl)
        : ipc
          ? await ipc.invoke('local-ai:probe', customBaseUrl ? { customBaseUrl } : {})
          : { endpoints: [] };
      const list = response.endpoints ?? [];
      setEndpoints(list);
      const reachable = list.filter((ep) => ep.reachable);
      if (reachable.length === 0) {
        setStatusMessage('감지된 로컬 AI 서버가 없습니다. Ollama 또는 LM Studio 실행 상태를 확인해 주세요.');
      } else {
        const firstReachable = reachable.find((ep) => ep.kind === draft.provider) ?? reachable[0]!;
        const firstModel = firstReachable.models[0]?.id ?? '';
        if (draft.model.trim() === '' && firstModel !== '') {
          updateDraft({ provider: firstReachable.kind, baseUrl: firstReachable.baseUrl, model: firstModel });
        }
        const totalModels = reachable.reduce((acc, ep) => acc + ep.models.length, 0);
        setStatusMessage(`로컬 서버 ${reachable.length}곳 · 모델 ${totalModels}개를 감지했습니다.`);
      }
    } catch {
      setStatusMessage('로컬 서버 감지에 실패했습니다. 주소가 루프백 또는 사설 IP인지 확인해 주세요.');
    } finally {
      setProbing(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setStatusMessage('');
    try {
      const normalized: LocalAiSettings = {
        ...draft,
        baseUrl: draft.baseUrl.trim() || defaultUrlFor(draft.provider),
        model: draft.model.trim(),
      };
      const error = await onSave(normalized);
      if (typeof error === 'string' && error !== '') {
        setStatusMessage(error);
      } else {
        setDirty(false);
        setStatusMessage('로컬 AI 설정을 저장했습니다.');
      }
    } catch {
      setStatusMessage('로컬 AI 설정을 저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  };

  const hasChanges =
    draft.enabled !== resolved.enabled ||
    draft.provider !== resolved.provider ||
    draft.baseUrl.trim() !== resolved.baseUrl.trim() ||
    draft.model.trim() !== resolved.model.trim() ||
    draft.headAllowed !== resolved.headAllowed ||
    draft.bodyHelperEnabled !== resolved.bodyHelperEnabled;

  return (
    <section className="card local-ai-settings" aria-label="로컬 AI 설정">
      <div className="ins-head">
        <span>로컬 AI (Ollama · LM Studio · OpenAI 호환)</span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={probing || saving || (!onProbe && !ipc)}
          onClick={() => void runProbe()}
        >
          {probing ? '감지 중…' : '로컬 서버 자동 감지'}
        </button>
      </div>
      <p className="small secondary">
        내 PC 또는 사설망(127.0.0.1 · RFC1918)에서 실행 중인 로컬 AI 서버를 연결합니다. 외부 공용 인터넷 주소는 차단되며 API 키는 평문 설정에 저장하지 않습니다.
      </p>

      <div className="ins-list">
        <label className="row small">
          <input
            id={`${id}-enabled`}
            type="checkbox"
            className="check"
            checked={draft.enabled}
            disabled={saving}
            onChange={(e) => updateDraft({ enabled: e.target.checked })}
          />
          <strong>로컬 AI 사용</strong>
          <span className="pill tone-muted">{draft.enabled ? '활성' : '비활성'}</span>
        </label>

        <div className="ins-row">
          <label className="small" htmlFor={`${id}-provider`}>공급자</label>
          <select
            id={`${id}-provider`}
            className="select"
            value={draft.provider}
            disabled={saving}
            onChange={(e) => handleProviderChange(e.target.value as LocalAiProviderKind)}
          >
            {PROVIDER_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="ins-row">
          <label className="small" htmlFor={`${id}-url`}>서버 주소</label>
          <input
            id={`${id}-url`}
            type="text"
            className="input"
            value={draft.baseUrl}
            disabled={saving}
            placeholder="http://127.0.0.1:11434"
            maxLength={256}
            onChange={(e) => updateDraft({ baseUrl: e.target.value })}
          />
        </div>

        {endpoints.length > 0 && (
          <div className="row" role="status" aria-label="로컬 서버 감지 결과">
            {endpoints.map((ep) => (
              <span
                key={`${ep.kind}:${ep.baseUrl}`}
                className={`pill ${ep.reachable ? 'tone-done' : 'tone-muted'}`}
              >
                {PROVIDER_LABEL[ep.kind]} · {ep.reachable ? `연결됨 (${ep.models.length}개)` : '미감지'}
              </span>
            ))}
          </div>
        )}

        {detectedModels.length > 0 && (
          <div className="ins-row">
            <label className="small" htmlFor={`${id}-detected-model`}>감지된 모델 선택</label>
            <select
              id={`${id}-detected-model`}
              className="select"
              value={detectedModels.includes(draft.model) ? draft.model : ''}
              disabled={saving}
              onChange={(e) => {
                if (e.target.value !== '') updateDraft({ model: e.target.value });
              }}
            >
              <option value="">직접 입력 사용</option>
              {detectedModels.map((modelId) => (
                <option key={modelId} value={modelId}>
                  {modelId}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="ins-row">
          <label className="small" htmlFor={`${id}-model`}>모델 ID (선택 또는 직접 입력)</label>
          <input
            id={`${id}-model`}
            type="text"
            className="input"
            value={draft.model}
            disabled={saving}
            placeholder="예: qwen2.5-coder:32b"
            maxLength={160}
            onChange={(e) => updateDraft({ model: e.target.value })}
          />
        </div>

        <label className="row small">
          <input
            id={`${id}-head-allowed`}
            type="checkbox"
            className="check"
            checked={draft.headAllowed}
            disabled={saving}
            onChange={(e) => updateDraft({ headAllowed: e.target.checked })}
          />
          <span>로컬 AI Head(기획) 허용</span>
        </label>
        <p className="small muted">32B 이상 고사양 모델 또는 오프라인 전용 권장 (기본 OFF)</p>

        <label className="row small">
          <input
            id={`${id}-body-helper`}
            type="checkbox"
            className="check"
            checked={draft.bodyHelperEnabled}
            disabled={saving}
            onChange={(e) => updateDraft({ bodyHelperEnabled: e.target.checked })}
          />
          <span>Body용 읽기·요약 보조 MCP (local_ai_helper)</span>
        </label>
        <p className="small muted">대량 파일 탐색·요약 시 클라우드 토큰 절감, 읽기 전용 (기본 ON)</p>

        <div className="row">
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={saving || !hasChanges}
            onClick={() => void save()}
          >
            {saving ? '저장 중…' : '로컬 AI 설정 저장'}
          </button>
          {statusMessage !== '' && (
            <span className="small muted" role="status">
              {statusMessage}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
