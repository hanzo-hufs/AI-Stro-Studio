/**
 * TASK-623 REQ-2: 모바일 바텀시트 · 태블릿 우측 패널 공용 아이디어 노트.
 * - 세션 동작은 `createVoiceSheetController`가 맡고, 화면(`VoiceBrainstormSheetView`)은 훅 없이 상태만 그린다.
 * - DEC-33: 인라인 스타일 속성 0건.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createApiKeyVault } from '../../logic/voice-brainstorm/api-key-vault';
import { createGeminiLiveAdapter, type GeminiLiveEvent } from '../../logic/voice-brainstorm/gemini-live-adapter';
import {
  buildLocalStructuredDraft,
  mergeRawTranscript,
  parseStructuredDraftResponse,
} from '../../logic/voice-brainstorm/local-structurer';
import {
  buildConversationalTurnPrompt,
  buildOrganizeDraftPrompt,
  formatDraftForHead,
} from '../../logic/voice-brainstorm/prompt-builder';
import {
  createConversationalSessionInit,
  type VoiceProjectContext,
} from '../../logic/voice-brainstorm/role-charter';
import type {
  VoiceBrainstormMode,
  VoiceSessionStatus,
  VoiceStructuredDraft,
  VoiceTurn,
} from '../../logic/voice-brainstorm/types';
import { registerAndroidBackHandler } from '../../remote/android-back';
import { TINYASR_PREPARING_NOTICE } from '../../remote/tinyasr-client';
import { createVoiceBrainstormClient, type VoiceState } from '../../remote/voice-brainstorm-native';
import { loadVoiceBrainstormPrefs } from './voice-brainstorm-prefs';
import '../../styles/v22-voice-brainstorm.css';

/** 확정 발화 뒤 이만큼 조용하면 AI 질문을 요청한다. */
export const VOICE_SILENCE_MS = 1800;
export const VOICE_REPLY_TIMEOUT_MS = 30_000;
export const VOICE_ORGANIZE_TIMEOUT_MS = 45_000;
/** 이보다 짧은 인식 결과는 "예", "대화형" 같은 답일 수 있어 낭독 되울림으로 보지 않는다. */
const ECHO_MIN_CHARS = 8;

export interface VoiceBrainstormSheetProps {
  readonly open: boolean;
  readonly variant: 'mobile' | 'tablet';
  readonly connected: boolean;
  readonly readonly?: boolean;
  readonly initialMode?: VoiceBrainstormMode;
  /** 열 때 한 번만 읽어 세션 지침에 싣는다. */
  readonly projectContext?: VoiceProjectContext | null;
  readonly onClose: () => void;
  readonly onCompleteTurn?: (input: {
    mode: 'conversational' | 'organize';
    prompt: string;
  }) => Promise<{ text: string; provider?: string }>;
  readonly onSendToHead: (message: string, variant: 'structured' | 'raw') => Promise<void> | void;
  /** 주면 검토 화면에 아이디어 모음집 보관 버튼이 생긴다. 실패하면 던진다. */
  readonly onSaveToInbox?: (draft: VoiceStructuredDraft, variant: 'structured' | 'raw') => void | Promise<void>;
  readonly voiceClientFactory?: typeof createVoiceBrainstormClient;
  readonly apiKeyVault?: ReturnType<typeof createApiKeyVault>;
  readonly geminiLiveFactory?: typeof createGeminiLiveAdapter;
}

export type VoiceFormField = 'title' | 'goal' | 'features' | 'constraints' | 'openQuestions';

export interface VoiceSheetState {
  readonly mode: VoiceBrainstormMode;
  readonly status: VoiceSessionStatus;
  readonly micDenied: boolean;
  readonly thinking: boolean;
  readonly liveActive: boolean;
  readonly turns: readonly VoiceTurn[];
  readonly partial: string;
  readonly typed: string;
  /** 파형 단계 0~4. */
  readonly level: number;
  /** Gemini Live에서 받는 중인 답변. */
  readonly streamingReply: string;
  readonly notice: string;
  readonly draft: VoiceStructuredDraft | null;
  readonly form: Readonly<Record<VoiceFormField, string>>;
  readonly sending: boolean;
  /** 첫 닫기 입력을 받아 확인을 기다리는 중. */
  readonly closeArmed: boolean;
}

/** 이 값이 바뀌면 사용자가 작업을 이어 간 것이므로 닫기 확인을 푼다. */
const DISARM_KEYS = ['turns', 'partial', 'typed', 'form', 'status', 'mode'] as const;

const EMPTY_FORM: Record<VoiceFormField, string> = {
  title: '',
  goal: '',
  features: '',
  constraints: '',
  openQuestions: '',
};

const normalizeSpeech = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 마지막 AI 발화 뒤에 쌓인 사용자 발화(아직 질문을 받지 않은 부분). */
function pendingUserTurns(turns: readonly VoiceTurn[]): VoiceTurn[] {
  let start = turns.length;
  while (start > 0 && turns[start - 1]?.speaker === 'user') start -= 1;
  return turns.slice(start);
}

const toLines = (value: string) =>
  value.split('\n').map((line) => line.replace(/^\s*[-•]\s*/, '').trim()).filter(Boolean);

interface LiveReply {
  text: string;
  interrupted: boolean;
}

export function createVoiceSheetController(getProps: () => VoiceBrainstormSheetProps) {
  const initial = getProps();
  const prefs = loadVoiceBrainstormPrefs();
  const client = (initial.voiceClientFactory ?? createVoiceBrainstormClient)();
  const vault = initial.apiKeyVault ?? createApiKeyVault();
  const createLive = initial.geminiLiveFactory ?? createGeminiLiveAdapter;
  // 컨트롤러는 시트를 열 때마다 새로 만들고 닫으면 버리므로 세션도 1회성이다.
  const sessionInit = createConversationalSessionInit({ projectContext: initial.projectContext });

  /** 구독 엔진의 AI 질문은 집 PC가 필요하므로 끊기면 음성 메모지(받아쓰기)로 쓴다. */
  const needsMemoMode = () => !getProps().connected && prefs.engine === 'subscription';

  let state: VoiceSheetState = {
    mode: needsMemoMode() ? 'dictation' : initial.initialMode ?? prefs.defaultMode,
    status: 'idle',
    micDenied: false,
    thinking: false,
    liveActive: false,
    turns: [],
    partial: '',
    typed: '',
    level: 0,
    streamingReply: '',
    notice: '',
    draft: null,
    form: EMPTY_FORM,
    sending: false,
    closeArmed: false,
  };

  const listeners = new Set<() => void>();
  let disposed = false;
  let unregisterBack: (() => void) | undefined;
  let listenSeq = 0;
  let askSeq = 0;
  let turnId = 0;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let spoke = false;
  let echo = { text: '', until: 0 };
  let keyReady: Promise<void> = Promise.resolve();
  let live: ReturnType<typeof createGeminiLiveAdapter> | null = null;
  let liveTurn: {
    output: string;
    text: string;
    resolve: (reply: LiveReply) => void;
    reject: (error: Error) => void;
  } | null = null;

  function set(patch: Partial<VoiceSheetState>): void {
    if (disposed) return;
    const disarm = state.closeArmed && DISARM_KEYS.some((key) => key in patch);
    state = { ...state, ...patch, ...(disarm ? { closeArmed: false } : {}) };
    listeners.forEach((listener) => listener());
  }

  const isFinishing = () => state.status === 'organizing' || state.status === 'review';
  const makeTurn = (speaker: VoiceTurn['speaker'], text: string): VoiceTurn => ({
    id: `vb-${++turnId}`,
    speaker,
    text,
    timestampMs: Date.now(),
  });

  function clearSilence(): void {
    clearTimeout(silenceTimer);
    silenceTimer = undefined;
  }

  function scheduleAsk(): void {
    clearSilence();
    if (state.mode !== 'conversational' || isFinishing()) return;
    silenceTimer = setTimeout(() => void askNow(), VOICE_SILENCE_MS);
  }

  function stopSpeaking(): void {
    if (!spoke) return;
    spoke = false;
    void client.stopSpeaking().catch(() => undefined);
  }

  function speak(reply: string): void {
    if (!prefs.ttsEnabled || !client.getCapabilities().ttsAvailable) return;
    // 낭독 종료 이벤트가 없어 글자 수로 낭독 시간을 어림한다.
    echo = { text: normalizeSpeech(reply), until: Date.now() + reply.length * 200 + 2000 };
    spoke = true;
    void client.speak(reply, { lang: 'ko-KR' }).catch(() => set({ notice: '음성 읽기를 사용할 수 없습니다.' }));
  }

  /** 마이크가 낭독 소리를 다시 받아쓴 결과인지 판단한다. */
  function isEcho(text: string, minChars: number): boolean {
    const heard = normalizeSpeech(text);
    return Date.now() < echo.until && heard.length >= minChars && echo.text.includes(heard);
  }

  /** 사용자가 다시 말하면 낭독과 받는 중인 Live 답변을 끊는다. */
  function bargeIn(): void {
    stopSpeaking();
    const turn = liveTurn;
    const received = turn ? turn.output || turn.text : '';
    if (turn && received) {
      live?.interrupt();
      turn.resolve({ text: received, interrupted: true });
    }
  }

  function addUserTurn(text: string): void {
    set({ turns: [...state.turns, makeTurn('user', text)], partial: '' });
  }

  function commitPartial(): void {
    const text = state.partial.trim();
    if (text) addUserTurn(text);
  }

  function dropLive(): void {
    const current = live;
    live = null;
    current?.disconnect();
  }

  function cancelAsk(): void {
    askSeq += 1;
    clearSilence();
    liveTurn?.reject(new Error('cancelled'));
    set({ thinking: false, streamingReply: '' });
  }

  function onLiveEvent(event: GeminiLiveEvent): void {
    if (event.type === 'error' || event.type === 'closed') {
      if (event.type === 'closed') live = null;
      liveTurn?.reject(new Error('live'));
      return;
    }
    const turn = liveTurn;
    if (!turn) return;
    if (event.type === 'output-transcript') turn.output += event.text;
    else if (event.type === 'model-text') turn.text += event.text;
    else if (event.type === 'turn-complete' || event.type === 'interrupted') {
      // 끊긴 이전 답변의 늦은 종료 신호는 내용이 없으므로 무시한다.
      const text = turn.output || turn.text;
      if (text) turn.resolve({ text, interrupted: event.type === 'interrupted' });
      return;
    } else return;
    set({ streamingReply: turn.output || turn.text });
  }

  async function askLive(history: readonly VoiceTurn[], latest: string, seq: number): Promise<LiveReply> {
    let fresh = false;
    if (!live) {
      const apiKey = await vault.load();
      if (!apiKey || seq !== askSeq) throw new Error('no key');
      // 어댑터가 같은 맥락으로 세션과 동일한 역할 헌장을 만들고 음성 언어 안내를 덧붙인다.
      live = createLive({ apiKey, onEvent: onLiveEvent, projectContext: sessionInit.projectContext });
      await live.connect();
      fresh = true;
    }
    const adapter = live;
    if (!adapter || seq !== askSeq) throw new Error('cancelled');
    const reply = new Promise<LiveReply>((resolve, reject) => {
      liveTurn = { output: '', text: '', resolve, reject };
      // 새 연결은 이전 대화를 모르므로 첫 요청에만 이력을 싣는다.
      const message = fresh && history.length
        ? buildConversationalTurnPrompt(history, latest, { sessionInit })
        : latest;
      if (!adapter.sendTextTurn(message)) reject(new Error('send'));
    });
    return withTimeout(reply, VOICE_REPLY_TIMEOUT_MS).finally(() => {
      liveTurn = null;
    });
  }

  async function askNow(): Promise<void> {
    if (disposed || state.mode !== 'conversational' || state.thinking || isFinishing()) return;
    const pending = pendingUserTurns(state.turns);
    if (pending.length === 0) return;
    clearSilence();
    const seq = ++askSeq;
    const askedCount = state.turns.length;
    const history = state.turns.slice(0, askedCount - pending.length);
    const latest = pending.map((turn) => turn.text).join(' ');
    set({ thinking: true, notice: '' });

    let reply: LiveReply | null = null;
    let notice = '';
    await keyReady;
    if (seq !== askSeq) return;
    if (state.liveActive) {
      try {
        reply = await askLive(history, latest, seq);
      } catch {
        if (seq !== askSeq) return;
        dropLive();
        notice = 'Gemini Live 연결에 실패해 0원 구독 모드로 전환했습니다.';
        set({ liveActive: false, streamingReply: '', notice });
      }
    }
    if (!reply) {
      const { connected, onCompleteTurn } = getProps();
      if (!connected || !onCompleteTurn) {
        set({ thinking: false, notice: `${notice} 집 PC에 연결되지 않아 AI 질문 없이 기록만 합니다.`.trim() });
        return;
      }
      try {
        const result = await withTimeout(
          onCompleteTurn({
            mode: 'conversational',
            prompt: buildConversationalTurnPrompt(history, latest, { sessionInit }),
          }),
          VOICE_REPLY_TIMEOUT_MS,
        );
        reply = { text: result.text, interrupted: false };
      } catch {
        if (seq === askSeq) set({ thinking: false, notice: 'AI 질문을 받지 못했습니다. 말씀은 그대로 기록됩니다.' });
        return;
      }
    }
    if (seq !== askSeq || disposed) return;

    const text = reply.text.trim();
    if (!text) {
      set({ thinking: false, streamingReply: '' });
      return;
    }
    const turns = [...state.turns];
    const userKeptTalking = turns.length > askedCount || state.partial !== '';
    turns.splice(askedCount, 0, makeTurn('assistant', text));
    set({ turns, thinking: false, streamingReply: '' });
    if (!reply.interrupted && !userKeptTalking) speak(text);
    if (turns.length > askedCount + 1) scheduleAsk();
  }

  async function listen(): Promise<void> {
    if (disposed || isFinishing()) return;
    const seq = ++listenSeq;
    const current = () => !disposed && seq === listenSeq;
    const permission = await client.ensureMicrophonePermission().catch(() => ({ granted: false }));
    if (!current()) return;
    if (!permission.granted) {
      set({ status: 'idle', micDenied: true });
      return;
    }
    const sttEngine = loadVoiceBrainstormPrefs().sttEngine;
    set({
      status: 'listening',
      micDenied: false,
      notice: sttEngine === 'tinyasr' ? TINYASR_PREPARING_NOTICE : '',
    });
    await client.startListening(
      { primaryLang: 'ko-KR', secondaryLangs: ['en-US'], continuous: true, sttEngine },
      {
        onPartial: (text) => {
          // 되울림의 부분 전사는 짧게 시작하므로 길이를 따지지 않는다. 진짜 짧은 답은 확정 전사로 들어온다.
          if (!current() || !text.trim() || isEcho(text, 1)) return;
          clearSilence();
          bargeIn();
          set({ partial: text });
        },
        onFinal: (text) => {
          if (!current()) return;
          if (!text.trim() || isEcho(text, ECHO_MIN_CHARS)) {
            set({ partial: '' });
            return;
          }
          bargeIn();
          addUserTurn(text.trim());
          scheduleAsk();
        },
        onRms: (rmsDb) => {
          const level = Math.max(0, Math.min(4, Math.ceil(rmsDb / 2.5)));
          if (current() && level !== state.level) set({ level });
        },
        onState: (voice: VoiceState) => {
          if (!current()) return;
          if (voice.state === 'listening') {
            if (typeof voice.message === 'string') set({ notice: voice.message });
            return;
          }
          commitPartial();
          set({
            status: voice.state === 'error' ? 'error' : 'paused',
            level: 0,
            notice: voice.state === 'error' ? voice.message ?? '음성 인식 중 오류가 발생했습니다.' : state.notice,
          });
        },
      },
    );
  }

  /** 인식 중이던 말을 먼저 확정한다. 명시적 중지는 미확정 전사를 버리기 때문이다. */
  function stopMic(): void {
    listenSeq += 1;
    commitPartial();
    set({ level: 0 });
    void client.stopListening().catch(() => undefined);
  }

  function dispose(): void {
    if (disposed) return;
    cancelAsk();
    listenSeq += 1;
    disposed = true;
    unregisterBack?.();
    dropLive();
    void client.dispose().catch(() => undefined);
  }

  function close(): void {
    dispose();
    getProps().onClose();
  }

  /** 사용자의 닫기·뒤로가기. 보내지 않은 기록이 있으면 첫 입력은 일시정지하고 확인만 받는다. */
  function requestClose(): void {
    const { closeArmed, turns, partial, typed, draft, form, status } = state;
    const unsent = turns.length > 0
      || partial.trim() !== ''
      || typed.trim() !== ''
      || Boolean(draft && (draft.rawTranscript.trim() || Object.values(form).some((value) => value.trim())));
    if (closeArmed || !unsent) {
      close();
      return;
    }
    if (status !== 'organizing' && status !== 'review') {
      cancelAsk();
      stopSpeaking();
      stopMic();
      if (status === 'listening') set({ status: 'paused' });
    }
    set({ closeArmed: true });
  }

  function submitTyped(): void {
    const text = state.typed.trim();
    if (!text || isFinishing()) return;
    bargeIn();
    set({ typed: '', turns: [...state.turns, makeTurn('user', text)] });
    scheduleAsk();
  }

  function setMode(mode: VoiceBrainstormMode): void {
    if (mode === state.mode || isFinishing()) return;
    cancelAsk();
    stopSpeaking();
    dropLive();
    set({ mode, notice: '' });
  }

  /** 검토 화면에서 고친 값을 반영한 초안. */
  function editedDraft(): VoiceStructuredDraft | null {
    const { draft, form } = state;
    if (!draft || !draft.rawTranscript.trim()) return null;
    return {
      ...draft,
      title: form.title,
      goal: form.goal,
      features: toLines(form.features),
      constraints: toLines(form.constraints),
      openQuestions: toLines(form.openQuestions),
    };
  }

  /** 전송·보관 공통: 성공하면 닫고, 실패하면 초안과 안내를 남긴다. */
  async function deliver(action: () => void | Promise<void>, failure: string): Promise<void> {
    set({ sending: true, notice: '' });
    try {
      await action();
    } catch {
      set({ sending: false, notice: failure });
      return;
    }
    if (!disposed) close();
  }

  return {
    getState: (): VoiceSheetState => state,
    getSessionInit: () => sessionInit,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(): Promise<void> {
      unregisterBack = registerAndroidBackHandler(() => {
        requestClose();
        return true;
      });
      if (prefs.engine === 'gemini-live') {
        keyReady = vault.load().then(
          (key) => set({ liveActive: Boolean(key) }),
          () => undefined,
        );
      }
      return listen();
    },
    dispose,
    close,
    requestClose,
    listen,
    pause(): void {
      if (state.status !== 'listening') return;
      clearSilence();
      stopMic();
      set({ status: 'paused' });
    },
    setMode,
    /** 연결 상태가 바뀔 때 부른다. 녹음은 멈추지 않는다. */
    syncConnection(): void {
      if (needsMemoMode()) setMode('dictation');
    },
    askNow,
    setTyped: (typed: string) => set({ typed }),
    submitTyped,
    async finish(): Promise<void> {
      if (disposed || isFinishing()) return;
      // 말하던 내용을 먼저 확정하고, 입력칸에 남은 글을 그 뒤에 붙인다.
      stopMic();
      submitTyped();
      cancelAsk();
      stopSpeaking();
      dropLive();
      set({ status: 'organizing', notice: '' });

      const { turns } = state;
      const raw = mergeRawTranscript(turns);
      const sourceMode = turns.some((turn) => turn.speaker === 'assistant') ? 'conversational' : state.mode;
      const { connected, onCompleteTurn } = getProps();
      let draft = buildLocalStructuredDraft(turns, sourceMode);
      if (turns.length > 0 && connected && onCompleteTurn) {
        try {
          const result = await withTimeout(
            onCompleteTurn({ mode: 'organize', prompt: buildOrganizeDraftPrompt(turns, sourceMode, { sessionInit }) }),
            VOICE_ORGANIZE_TIMEOUT_MS,
          );
          draft = parseStructuredDraftResponse(result.text, raw, sourceMode);
        } catch {
          // 위에서 만든 기기 내 정리본을 그대로 쓴다.
        }
      }
      set({
        status: 'review',
        draft,
        form: {
          title: draft.title,
          goal: draft.goal,
          features: draft.features.join('\n'),
          constraints: draft.constraints.join('\n'),
          openQuestions: draft.openQuestions.join('\n'),
        },
      });
    },
    /** 인식된 말이 없을 때 녹음 화면으로 돌아간다. */
    resumeFromReview(): Promise<void> {
      if (state.status !== 'review') return Promise.resolve();
      set({ status: 'idle', draft: null });
      return listen();
    },
    editForm(field: VoiceFormField, value: string): void {
      set({ form: { ...state.form, [field]: value } });
    },
    async send(variant: 'structured' | 'raw'): Promise<void> {
      const draft = editedDraft();
      if (!draft || state.sending || getProps().readonly) return;
      const message = formatDraftForHead(draft, variant);
      if (!message) return;
      await deliver(
        () => getProps().onSendToHead(message, variant),
        '전송하지 못했습니다. 연결을 확인하고 다시 보내 주세요.',
      );
    },
    async saveToInbox(variant: 'structured' | 'raw'): Promise<void> {
      const draft = editedDraft();
      const save = getProps().onSaveToInbox;
      if (!draft || !save || state.sending) return;
      await deliver(() => save(draft, variant), '보관하지 못했습니다. 기기 저장 공간을 확인하고 다시 시도해 주세요.');
    },
  };
}

export type VoiceSheetController = ReturnType<typeof createVoiceSheetController>;

const FORM_FIELDS: readonly { field: VoiceFormField; label: string; rows: number }[] = [
  { field: 'title', label: '제목', rows: 1 },
  { field: 'goal', label: '핵심 목표', rows: 2 },
  { field: 'features', label: '주요 기능·아이디어 (한 줄에 하나)', rows: 4 },
  { field: 'constraints', label: '제약·고려사항 (한 줄에 하나)', rows: 3 },
  { field: 'openQuestions', label: '열린 질문 (한 줄에 하나)', rows: 3 },
];

const STATUS_LABEL: Partial<Record<VoiceSessionStatus, string>> = {
  idle: '대기 중',
  listening: '듣고 있습니다 · ko-KR + en-US',
  paused: '일시정지됨',
  error: '음성 인식이 멈췄습니다',
};

export interface VoiceBrainstormSheetViewProps {
  readonly state: VoiceSheetState;
  readonly controller: VoiceSheetController;
  readonly variant: 'mobile' | 'tablet';
  readonly connected: boolean;
  readonly readonly?: boolean;
  readonly canSaveToInbox?: boolean;
}

export function VoiceBrainstormSheetView({
  state,
  controller,
  variant,
  connected,
  readonly = false,
  canSaveToInbox = false,
}: VoiceBrainstormSheetViewProps) {
  const { status, mode, turns, partial, draft, form } = state;
  const recording = status !== 'organizing' && status !== 'review';
  const hasRaw = Boolean(draft?.rawTranscript.trim());
  const canAsk = !state.thinking && pendingUserTurns(turns).length > 0;
  const projectName = controller.getSessionInit().projectContext?.projectName;
  /** 보낼 수 없으니 보관이 기본 동작이 되는 상태. */
  const inboxOnly = canSaveToInbox && !connected;
  const sendDisabled = !hasRaw || readonly || state.sending || inboxOnly;

  return (
    <div className={`vb-overlay vb-overlay--${variant}`}>
      <div
        className={`vb-sheet vb-sheet--${variant}`}
        role="dialog"
        aria-modal={variant === 'mobile'}
        aria-label="아이디어 노트"
      >
        <header className="vb-header">
          <div className="vb-header__title">
            <h2>🎙️ 아이디어 노트</h2>
            <span className="vb-badge" data-engine={state.liveActive ? 'gemini-live' : 'subscription'}>
              {state.liveActive ? 'Gemini Live' : '무료 구독 · 0원'}
            </span>
            <span className="vb-session">
              대화형 세션 · Head와 분리됨{projectName ? ` · ${projectName}` : ''}
            </span>
          </div>
          <button type="button" className="vb-btn" aria-label="닫기" data-action="close" onClick={() => controller.requestClose()}>
            ✕
          </button>
        </header>

        {recording ? (
          <div className="vb-segment vb-segment--header" role="group" aria-label="모드 전환">
            <button
              type="button"
              aria-pressed={mode === 'conversational'}
              data-action="mode-conversational"
              onClick={() => controller.setMode('conversational')}
            >
              🗣️ 대화형 (질문 유도)
            </button>
            <button
              type="button"
              aria-pressed={mode === 'dictation'}
              data-action="mode-dictation"
              onClick={() => controller.setMode('dictation')}
            >
              🎙️ 자유 받아쓰기 (STT)
            </button>
          </div>
        ) : null}

        {inboxOnly && recording && mode === 'dictation' ? (
          <p className="vb-notice vb-offline" data-tone="warn" role="status">
            집 PC 연결 끊김 · 오프라인 음성 메모지 모드로 기록한 뒤 아이디어 모음집에 보관할 수 있습니다
          </p>
        ) : null}

        <div className="vb-body">
          {state.notice ? (
            <p className="vb-notice" data-tone="warn" role="status">
              {state.notice}
            </p>
          ) : null}

          {recording && state.micDenied ? (
            <div className="vb-notice" data-tone="err" role="alert">
              <strong>마이크 권한이 필요합니다</strong>
              <span>기기 설정에서 AI-Stro의 마이크 권한을 허용한 뒤 다시 시도해 주세요. 아래 칸에 글로 적어도 됩니다.</span>
            </div>
          ) : null}

          {recording ? (
            <>
              <p className="vb-hint">{STATUS_LABEL[status]}</p>
              <div className="vb-wave" data-level={state.level} aria-hidden="true">
                {Array.from({ length: 12 }, (_, index) => (
                  <span key={index} className="vb-wave__bar" />
                ))}
              </div>
              <ul className="vb-feed" aria-live="polite">
                {turns.map((turn) => (
                  <li key={turn.id} className="vb-turn" data-speaker={turn.speaker}>
                    {turn.speaker === 'assistant' ? <span className="vb-turn__who">✨ AI 확인 질문</span> : null}
                    {turn.text}
                  </li>
                ))}
                {partial ? <li className="vb-turn vb-turn--partial">{partial}</li> : null}
                {state.streamingReply ? (
                  <li className="vb-turn" data-speaker="assistant">
                    {state.streamingReply}
                  </li>
                ) : null}
                {state.thinking && !state.streamingReply ? <li className="vb-hint">AI가 생각하고 있습니다…</li> : null}
                <li key={`end-${turns.length}`} ref={(node) => node?.scrollIntoView({ block: 'nearest' })} />
              </ul>
            </>
          ) : null}

          {status === 'organizing' ? (
            <p className="vb-hint" role="status">
              1차 정리 중입니다…
            </p>
          ) : null}

          {status === 'review' && draft ? (
            <div className="vb-review">
              {!hasRaw ? (
                <p className="vb-notice" data-tone="warn">
                  인식된 말이 없습니다.
                </p>
              ) : (
                <p className="vb-hint">
                  {draft.generatedBy === 'llm'
                    ? '1차 정리가 끝났습니다. 보내기 전에 고칠 수 있습니다.'
                    : '기기에서 간단히 정리했습니다. 내용을 확인하고 고쳐 주세요.'}
                </p>
              )}
              {FORM_FIELDS.map(({ field, label, rows }) => (
                <label key={field} className="vb-field">
                  <span className="vb-label">{label}</span>
                  <textarea
                    className="vb-input"
                    rows={rows}
                    value={form[field]}
                    data-action={`field-${field}`}
                    onChange={(event) => controller.editForm(field, event.target.value)}
                  />
                </label>
              ))}
              <details className="vb-raw">
                <summary>원문 전체 보기</summary>
                <pre>{draft.rawTranscript}</pre>
              </details>
              {readonly ? (
                <p className="vb-notice" data-tone="warn">
                  이 기기는 읽기 전용이라 Head에 보낼 수 없습니다.
                </p>
              ) : null}
              {!connected ? (
                <p className="vb-hint">
                  {canSaveToInbox
                    ? '집 PC에 연결되어 있지 않아 Head에 보낼 수 없습니다. 아이디어 모음집에 보관해 주세요.'
                    : '집 PC에 연결되어 있지 않습니다. 전송이 실패할 수 있습니다.'}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {state.closeArmed ? (
          <p className="vb-notice vb-confirm" data-tone="warn" role="alert">
            아직 보내지 않은 내용이 있습니다. 한 번 더 누르면 닫힙니다.
          </p>
        ) : null}

        <footer className="vb-footer">
          {recording ? (
            <>
              <form
                className="vb-footer__row"
                onSubmit={(event) => {
                  event.preventDefault();
                  controller.submitTyped();
                }}
              >
                <input
                  className="vb-input"
                  aria-label="직접 입력해 보충"
                  placeholder="빠진 단어는 여기에 적어 주세요"
                  value={state.typed}
                  data-action="typed-input"
                  onChange={(event) => controller.setTyped(event.target.value)}
                />
                <button type="submit" className="vb-btn" disabled={!state.typed.trim()}>
                  추가
                </button>
              </form>
              {mode === 'conversational' ? (
                <button type="button" className="vb-btn" data-action="ask" disabled={!canAsk} onClick={() => void controller.askNow()}>
                  AI에게 질문 받기
                </button>
              ) : null}
              <div className="vb-footer__row">
                {status === 'listening' ? (
                  <button type="button" className="vb-btn" data-action="pause" onClick={() => controller.pause()}>
                    일시정지
                  </button>
                ) : (
                  <button type="button" className="vb-btn" data-action="listen" onClick={() => void controller.listen()}>
                    {status === 'paused' ? '재개' : '말하기 시작'}
                  </button>
                )}
                <button type="button" className="vb-btn vb-btn--primary" data-action="finish" onClick={() => void controller.finish()}>
                  종료 및 1차 정리
                </button>
              </div>
            </>
          ) : null}
          {status === 'review' ? (
            <>
              {!hasRaw ? (
                <button type="button" className="vb-btn" data-action="resume" onClick={() => void controller.resumeFromReview()}>
                  다시 말하기
                </button>
              ) : null}
              {inboxOnly ? (
                <>
                  <button
                    type="button"
                    className="vb-btn vb-btn--primary"
                    data-action="save-structured"
                    disabled={!hasRaw || state.sending}
                    onClick={() => void controller.saveToInbox('structured')}
                  >
                    📥 아이디어 모음집에 보관 (정리본)
                  </button>
                  <button
                    type="button"
                    className="vb-btn"
                    data-action="save-raw"
                    disabled={!hasRaw || state.sending}
                    onClick={() => void controller.saveToInbox('raw')}
                  >
                    원문 보관
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className={inboxOnly ? 'vb-btn' : 'vb-btn vb-btn--primary'}
                data-action="send-structured"
                disabled={sendDisabled}
                onClick={() => void controller.send('structured')}
              >
                ✨ 정리본 Head에 보내기
              </button>
              <button
                type="button"
                className="vb-btn"
                data-action="send-raw"
                disabled={sendDisabled}
                onClick={() => void controller.send('raw')}
              >
                원문 그대로 보내기
              </button>
              {canSaveToInbox && connected ? (
                <button
                  type="button"
                  className="vb-btn"
                  data-action="save-later"
                  disabled={!hasRaw || state.sending}
                  onClick={() => void controller.saveToInbox('structured')}
                >
                  📥 나중에 보내기 (모음집 보관)
                </button>
              ) : null}
            </>
          ) : null}
        </footer>
      </div>
    </div>
  );
}

function VoiceSheetSession({ session, ...view }: Omit<VoiceBrainstormSheetViewProps, 'state' | 'controller'> & {
  readonly session: VoiceSheetController;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  return <VoiceBrainstormSheetView {...view} state={state} controller={session} />;
}

export function VoiceBrainstormSheet(props: VoiceBrainstormSheetProps) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const [session, setSession] = useState<VoiceSheetController | null>(null);

  useEffect(() => {
    if (!props.open) return;
    const next = createVoiceSheetController(() => propsRef.current);
    setSession(next);
    void next.start();
    return () => {
      next.dispose();
      setSession(null);
    };
  }, [props.open]);

  useEffect(() => session?.syncConnection(), [session, props.connected]);

  if (!props.open || !session) return null;
  return (
    <VoiceSheetSession
      session={session}
      variant={props.variant}
      connected={props.connected}
      readonly={props.readonly}
      canSaveToInbox={Boolean(props.onSaveToInbox)}
    />
  );
}
