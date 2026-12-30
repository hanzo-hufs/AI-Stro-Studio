import {
  createTinyAsrClient,
  TINYASR_FALLBACK_NOTICE,
  TINYASR_PREPARING_NOTICE,
  type TinyAsrClient,
} from './tinyasr-client';

export interface VoiceListeningOptions {
  readonly primaryLang?: string;
  readonly secondaryLangs?: readonly string[];
  readonly preferOnDevice?: boolean;
  readonly continuous?: boolean;
  /** 기본 경로를 바꾸지 않는다. `'tinyasr'`일 때만 온디바이스 엔진을 먼저 쓴다. */
  readonly sttEngine?: 'tinyasr' | 'os';
}

export interface VoiceState {
  readonly state: 'listening' | 'stopped' | 'error';
  readonly code?: number | string;
  readonly message?: string;
}

export interface VoiceListeningHandlers {
  readonly onPartial?: (text: string) => void;
  readonly onFinal?: (text: string) => void;
  readonly onRms?: (rmsDb: number) => void;
  readonly onState?: (state: VoiceState) => void;
}

export interface VoiceSpeakOptions {
  readonly lang?: string;
  readonly rate?: number;
}

interface AudioPermission {
  readonly granted: boolean;
  readonly state: string;
}

interface VoiceEvents {
  voicePartial: { text: string };
  voiceFinal: { text: string };
  voiceRms: { rmsDb: number };
  voiceState: VoiceState;
}

interface ListenerHandle {
  remove(): Promise<void> | void;
}

export interface VoiceBrainstormPlugin {
  checkAudioPermission(): Promise<AudioPermission>;
  requestAudioPermission(): Promise<AudioPermission>;
  startListening(options: VoiceListeningOptions): Promise<void>;
  stopListening(): Promise<void>;
  speak(options: VoiceSpeakOptions & { text: string }): Promise<void>;
  stopSpeaking(): Promise<void>;
  addListener<K extends keyof VoiceEvents>(
    event: K,
    handler: (value: VoiceEvents[K]) => void,
  ): Promise<ListenerHandle> | ListenerHandle;
}

interface WebRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: {
    resultIndex: number;
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

type WebSpeechCtor = new () => WebRecognition;
type SpeechSynthesisLike = Pick<SpeechSynthesis, 'speak' | 'cancel'>;
type VoiceHost = {
  readonly Capacitor?: { readonly Plugins?: { readonly VoiceBrainstorm?: VoiceBrainstormPlugin } };
  readonly SpeechRecognition?: WebSpeechCtor;
  readonly webkitSpeechRecognition?: WebSpeechCtor;
};

export interface VoiceBrainstormDependencies {
  readonly plugin?: VoiceBrainstormPlugin | null;
  readonly webSpeechCtor?: WebSpeechCtor | null;
  readonly speechSynthesis?: SpeechSynthesisLike | null;
  readonly utteranceCtor?: typeof SpeechSynthesisUtterance;
  readonly createTinyAsr?: typeof createTinyAsrClient;
}

interface ListeningSession {
  readonly listeners: ListenerHandle[];
  readonly handlers: VoiceListeningHandlers;
  registration?: Promise<void>;
  recognition?: WebRecognition;
  nativeStarted?: boolean;
  tiny?: TinyAsrClient;
}

async function removeListeners(session: ListeningSession): Promise<void> {
  await Promise.allSettled([
    session.registration,
    ...session.listeners.splice(0).map(async (listener) => listener.remove()),
  ]);
}

function detachRecognition(recognition: WebRecognition): void {
  recognition.onresult = null;
  recognition.onerror = null;
  recognition.onend = null;
}

export function createVoiceBrainstormClient(dependencies: VoiceBrainstormDependencies = {}) {
  const browser = typeof window === 'undefined' ? undefined : window;
  const host = (browser ?? globalThis) as VoiceHost;
  const detected = host.Capacitor?.Plugins?.VoiceBrainstorm;
  const plugin = dependencies.plugin === undefined
    ? (typeof detected?.startListening === 'function' ? detected : null)
    : dependencies.plugin;
  const WebSpeech = dependencies.webSpeechCtor === undefined
    ? host.SpeechRecognition ?? host.webkitSpeechRecognition
    : dependencies.webSpeechCtor;
  const synth = dependencies.speechSynthesis === undefined ? browser?.speechSynthesis : dependencies.speechSynthesis;
  const Utterance = dependencies.utteranceCtor ?? browser?.SpeechSynthesisUtterance;
  let active: ListeningSession | undefined;
  let disposed = false;

  function reportState(session: ListeningSession, state: VoiceState): void {
    if (active !== session) return;
    if (state.state !== 'listening') {
      active = undefined;
      if (session.recognition) detachRecognition(session.recognition);
      void removeListeners(session);
    }
    session.handlers.onState?.(state);
  }

  async function stopSession(session: ListeningSession): Promise<void> {
    active = undefined;
    const tiny = session.tiny;
    session.tiny = undefined;
    try {
      if (tiny) {
        await tiny.stop().catch(() => undefined);
        tiny.dispose();
      }
      if (session.recognition) {
        detachRecognition(session.recognition);
        session.recognition.abort();
      }
      if (session.nativeStarted) await plugin?.stopListening();
    } finally {
      await removeListeners(session);
    }
  }

  async function startTinyAsr(session: ListeningSession, handlers: VoiceListeningHandlers): Promise<boolean> {
    const factory = dependencies.createTinyAsr ?? createTinyAsrClient;
    const tiny = factory({
      onPartial: (text) => { if (active === session) handlers.onPartial?.(text); },
      onFinal: (text) => { if (active === session) handlers.onFinal?.(text); },
      onRms: (rmsDb) => { if (active === session) handlers.onRms?.(rmsDb); },
    });
    session.tiny = tiny;
    handlers.onState?.({ state: 'listening', message: TINYASR_PREPARING_NOTICE });
    try {
      await tiny.start();
    } catch {
      if (session.tiny === tiny) session.tiny = undefined;
      tiny.dispose();
      if (active !== session) return false;
      handlers.onState?.({ state: 'listening', message: TINYASR_FALLBACK_NOTICE });
      return false;
    }
    if (active !== session) return false;
    handlers.onState?.({ state: 'listening', message: '' });
    return true;
  }

  async function startListening(options: VoiceListeningOptions, handlers: VoiceListeningHandlers): Promise<void> {
    if (disposed) return;
    const previous = active;
    const session: ListeningSession = { handlers, listeners: [] };
    const previousStop = previous ? stopSession(previous) : undefined;
    active = session;
    try {
      await previousStop;
      if (active !== session) return;
      if (options.sttEngine === 'tinyasr') {
        const started = await startTinyAsr(session, handlers);
        if (active !== session) return;
        if (started) return;
      }
      if (plugin) {
        async function listen<K extends keyof VoiceEvents>(name: K, callback: (value: VoiceEvents[K]) => void) {
          if (!plugin || active !== session) return;
          session.registration = Promise.resolve(plugin.addListener(name, (value) => {
            if (active === session) callback(value);
          })).then(async (handle) => {
            if (active === session) session.listeners.push(handle);
            else await handle.remove();
          });
          await session.registration;
        }
        await listen('voicePartial', ({ text }) => handlers.onPartial?.(text));
        await listen('voiceFinal', ({ text }) => handlers.onFinal?.(text));
        await listen('voiceRms', ({ rmsDb }) => handlers.onRms?.(rmsDb));
        await listen('voiceState', (state) => reportState(session, state));
        if (active !== session) return;
        session.nativeStarted = true;
        const { sttEngine: _ignored, ...osOptions } = options;
        await plugin.startListening(osOptions);
      } else if (WebSpeech) {
        const recognition = new WebSpeech();
        session.recognition = recognition;
        recognition.lang = options.primaryLang ?? 'ko-KR';
        recognition.continuous = options.continuous ?? true;
        recognition.interimResults = true;
        recognition.onresult = ({ resultIndex, results }) => {
          for (let i = resultIndex; i < results.length && active === session; i++) {
            const result = results[i];
            if (!result) continue;
            if (result.isFinal) handlers.onFinal?.(result[0].transcript);
            else handlers.onPartial?.(result[0].transcript);
          }
        };
        recognition.onerror = ({ error }) => {
          reportState(session, { state: 'error', code: error, message: '브라우저 음성 인식 중 오류가 발생했습니다.' });
        };
        recognition.onend = () => reportState(session, { state: 'stopped' });
        recognition.start();
        reportState(session, { state: 'listening' });
      } else {
        reportState(session, { state: 'error', message: '이 환경에서는 음성 인식을 사용할 수 없습니다.' });
      }
    } catch {
      if (active === session) {
        const cleanup = stopSession(session);
        await Promise.allSettled([cleanup]);
        if (!disposed && !active) {
          handlers.onState?.({ state: 'error', message: '음성 인식을 시작할 수 없습니다. 마이크 권한을 확인해 주세요.' });
        }
      }
    }
  }

  async function stopSpeaking(): Promise<void> {
    if (plugin) await plugin.stopSpeaking();
    else synth?.cancel();
  }

  return {
    getCapabilities() {
      const mode = plugin ? 'native' : WebSpeech ? 'web-speech' : 'unsupported';
      return { available: mode !== 'unsupported', mode, ttsAvailable: Boolean(plugin || (synth && Utterance)) } as const;
    },
    async ensureMicrophonePermission(): Promise<AudioPermission> {
      if (disposed) return { granted: false, state: 'denied' };
      if (!plugin) return { granted: true, state: 'granted' };
      const permission = await plugin.checkAudioPermission();
      return permission.granted || disposed ? permission : plugin.requestAudioPermission();
    },
    startListening,
    async stopListening(): Promise<void> {
      const session = active;
      if (!session) return;
      const stopped = stopSession(session);
      session.handlers.onState?.({ state: 'stopped' });
      await stopped;
    },
    async speak(text: string, options: VoiceSpeakOptions = {}): Promise<void> {
      if (disposed) return;
      const { lang = 'ko-KR', rate = 1 } = options;
      if (!text.trim() || !Number.isFinite(rate) || rate <= 0) {
        throw new Error('낭독할 텍스트와 속도를 확인해 주세요.');
      }
      if (plugin) {
        await plugin.speak({ text, lang, rate });
      } else if (synth && Utterance) {
        const utterance = new Utterance(text);
        utterance.lang = lang;
        utterance.rate = rate;
        synth.cancel();
        synth.speak(utterance);
      } else {
        throw new Error('이 환경에서는 음성 낭독을 사용할 수 없습니다.');
      }
    },
    stopSpeaking,
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      await Promise.allSettled([active && stopSession(active), stopSpeaking()]);
    },
  };
}
