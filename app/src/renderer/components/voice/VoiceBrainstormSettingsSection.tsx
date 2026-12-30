/**
 * TASK-623 REQ-1: 실험실 설정 패널(아이디어 노트).
 * - API 키는 `createApiKeyVault()`로만 저장·삭제한다.
 * - DEC-33: 인라인 스타일 속성 0건.
 */
import { useEffect, useState } from 'react';
import { createApiKeyVault, maskApiKey } from '../../logic/voice-brainstorm/api-key-vault';
import {
  loadVoiceBrainstormPrefs,
  saveVoiceBrainstormPrefs,
  subscribeVoiceBrainstormPrefs,
  type VoiceBrainstormPrefs,
} from './voice-brainstorm-prefs';
import '../../styles/v22-voice-brainstorm.css';

export interface VoiceBrainstormSettingsSectionProps {
  /** 테스트 주입용. */
  readonly apiKeyVault?: ReturnType<typeof createApiKeyVault>;
}

export function VoiceBrainstormSettingsSection({ apiKeyVault }: VoiceBrainstormSettingsSectionProps) {
  const [vault] = useState(() => apiKeyVault ?? createApiKeyVault());
  const [prefs, setPrefs] = useState(loadVoiceBrainstormPrefs);
  const [keyInput, setKeyInput] = useState('');
  const [maskedKey, setMaskedKey] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const update = (patch: Partial<VoiceBrainstormPrefs>) => {
    setPrefs(saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), ...patch }));
  };

  useEffect(() => subscribeVoiceBrainstormPrefs(setPrefs), []);

  useEffect(() => {
    let alive = true;
    void vault.load().then((key) => {
      if (!alive) return;
      setMaskedKey(maskApiKey(key));
      // 키가 사라졌으면(메모리 보관 후 앱 재시작 등) 구독 모드로 되돌린다.
      if (!key && loadVoiceBrainstormPrefs().engine === 'gemini-live') update({ engine: 'subscription' });
    });
    return () => {
      alive = false;
    };
  }, [vault]);

  const runKeyAction = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'API 키를 처리하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const saveKey = () => runKeyAction(async () => {
    const value = keyInput.trim();
    const where = await vault.save(value);
    setKeyInput('');
    setMaskedKey(maskApiKey(value));
    setMessage(where === 'secure' ? 'API 키를 저장했습니다.' : 'API 키를 저장했습니다. 앱을 닫으면 키가 사라집니다.');
  });

  const deleteKey = () => runKeyAction(async () => {
    await vault.clear();
    setMaskedKey('');
    update({ engine: 'subscription' });
    setMessage('API 키를 삭제했습니다. 무료 구독 모드를 사용합니다.');
  });

  const hasKey = maskedKey !== '';
  const engine = hasKey ? prefs.engine : 'subscription';

  return (
    <section className="vb-settings">
      <div className="vb-settings__row">
        <div className="vb-settings__text">
          <strong>🧪 실험실 · 아이디어 노트 (Beta)</strong>
          <span className="vb-hint">말로 아이디어를 풀면 정리해서 Head에게 보냅니다. 처음에는 꺼져 있습니다.</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={prefs.enabled}
          aria-label="아이디어 노트 켜기"
          className="vb-switch"
          data-action="toggle-enabled"
          onClick={() => update({ enabled: !prefs.enabled })}
        >
          {prefs.enabled ? '켜짐' : '꺼짐'}
        </button>
      </div>

      {prefs.enabled ? (
        <>
          <div className="vb-settings__group" role="group" aria-label="기본 시작 모드">
            <span className="vb-label">기본 시작 모드</span>
            <div className="vb-segment">
              <button
                type="button"
                aria-pressed={prefs.defaultMode === 'conversational'}
                data-action="mode-conversational"
                onClick={() => update({ defaultMode: 'conversational' })}
              >
                🗣️ 대화형 정리
              </button>
              <button
                type="button"
                aria-pressed={prefs.defaultMode === 'dictation'}
                data-action="mode-dictation"
                onClick={() => update({ defaultMode: 'dictation' })}
              >
                🎙️ 자유 받아쓰기 (STT)
              </button>
            </div>
          </div>

          <div className="vb-settings__row">
            <span>AI 질문을 음성으로 읽기 (TTS)</span>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.ttsEnabled}
              aria-label="AI 질문 음성 읽기"
              className="vb-switch"
              data-action="toggle-tts"
              onClick={() => update({ ttsEnabled: !prefs.ttsEnabled })}
            >
              {prefs.ttsEnabled ? '켜짐' : '꺼짐'}
            </button>
          </div>

          <div className="vb-settings__group" role="group" aria-label="음성 인식 엔진">
            <span className="vb-label">음성 인식 엔진</span>
            <div className="vb-segment">
              <button
                type="button"
                aria-pressed={prefs.sttEngine === 'tinyasr'}
                data-action="stt-tinyasr"
                onClick={() => update({ sttEngine: 'tinyasr' })}
              >
                TinyASR 온디바이스 (완전 오프라인 · 한국어 내장)
              </button>
              <button
                type="button"
                aria-pressed={prefs.sttEngine === 'os'}
                data-action="stt-os"
                onClick={() => update({ sttEngine: 'os' })}
              >
                기기 기본 음성인식 (OS STT)
              </button>
            </div>
          </div>

          <div className="vb-settings__group" role="group" aria-label="음성 엔진">
            <span className="vb-label">엔진</span>
            <div className="vb-segment">
              <button
                type="button"
                aria-pressed={engine === 'subscription'}
                data-action="engine-subscription"
                onClick={() => update({ engine: 'subscription' })}
              >
                무료 구독 모드 (0원 · 기본)
              </button>
              <button
                type="button"
                aria-pressed={engine === 'gemini-live'}
                data-action="engine-gemini-live"
                disabled={!hasKey}
                onClick={() => update({ engine: 'gemini-live' })}
              >
                Gemini Live API (내 API 키 · 종량 과금)
              </button>
            </div>
          </div>

          <div className="vb-settings__group">
            <label className="vb-label" htmlFor="vb-api-key">
              Gemini Live API 키 (선택)
            </label>
            <div className="vb-settings__key">
              <input
                id="vb-api-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                className="vb-input"
                placeholder={hasKey ? `저장된 키 ${maskedKey}` : '입력하지 않으면 0원 구독 모드'}
                value={keyInput}
                data-action="key-input"
                onChange={(event) => setKeyInput(event.target.value)}
              />
              <button type="button" className="vb-btn" data-action="key-save" disabled={busy || keyInput.trim() === ''} onClick={saveKey}>
                저장
              </button>
              <button type="button" className="vb-btn" data-action="key-delete" disabled={busy || !hasKey} onClick={deleteKey}>
                삭제
              </button>
            </div>
            <p className="vb-notice" data-tone="warn">
              ⚠️ Gemini Live를 쓰면 내 API 키의 사용량만큼 요금이 청구될 수 있습니다.
            </p>
            <p className="vb-hint">
              {vault.isPersistent()
                ? '🔒 기기 보안 금고(AndroidKeyStore) 암호화 보관'
                : '🔒 이 기기에는 보안 금고가 없어 메모리에만 둡니다. 앱을 닫으면 키가 사라집니다.'}
            </p>
            {message ? (
              <p className="vb-hint" role="status">
                {message}
              </p>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
