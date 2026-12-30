/**
 * TASK-623 REQ-1: 아이디어 노트 실험실 환경설정(기본 OFF).
 * API 키는 여기에 두지 않는다. 키는 `createApiKeyVault()`만 다룬다.
 */
import type { VoiceBrainstormEngine, VoiceBrainstormMode } from '../../logic/voice-brainstorm/types';

export type VoiceSttEngine = 'tinyasr' | 'os';

export interface VoiceBrainstormPrefs {
  enabled: boolean;
  defaultMode: VoiceBrainstormMode;
  engine: VoiceBrainstormEngine;
  ttsEnabled: boolean;
  /** 온디바이스 TinyASR가 기본이다. OS 음성인식은 사용자가 고르거나 초기화 실패 때 쓴다. */
  sttEngine: VoiceSttEngine;
}

export const VOICE_BRAINSTORM_PREFS_KEY = 'aistro.voiceBrainstorm.prefs.v1';
const CHANGE_EVENT = 'aistro:voice-brainstorm-prefs';

export const DEFAULT_VOICE_BRAINSTORM_PREFS: Readonly<VoiceBrainstormPrefs> = {
  enabled: false,
  defaultMode: 'conversational',
  engine: 'subscription',
  ttsEnabled: true,
  sttEngine: 'tinyasr',
};

/** 저장값에서 아는 필드만 검증해 꺼낸다. 다른 필드는 버린다. */
function normalize(value: unknown): VoiceBrainstormPrefs {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    enabled: raw.enabled === true,
    defaultMode: raw.defaultMode === 'dictation' ? 'dictation' : 'conversational',
    engine: raw.engine === 'gemini-live' ? 'gemini-live' : 'subscription',
    ttsEnabled: raw.ttsEnabled !== false,
    sttEngine: raw.sttEngine === 'os' ? 'os' : 'tinyasr',
  };
}

export function loadVoiceBrainstormPrefs(): VoiceBrainstormPrefs {
  try {
    return normalize(JSON.parse(globalThis.localStorage.getItem(VOICE_BRAINSTORM_PREFS_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_VOICE_BRAINSTORM_PREFS };
  }
}

export function saveVoiceBrainstormPrefs(next: VoiceBrainstormPrefs): VoiceBrainstormPrefs {
  const prefs = normalize(next);
  try {
    globalThis.localStorage.setItem(VOICE_BRAINSTORM_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 저장소가 없거나 가득 찼다. 이번 값은 유지되지 않는다.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
  return prefs;
}

/** 같은 탭 저장과 다른 탭의 `storage` 이벤트를 함께 받는다. 해제 함수를 돌려준다. */
export function subscribeVoiceBrainstormPrefs(listener: (prefs: VoiceBrainstormPrefs) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onChange = () => listener(loadVoiceBrainstormPrefs());
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === VOICE_BRAINSTORM_PREFS_KEY) onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}
