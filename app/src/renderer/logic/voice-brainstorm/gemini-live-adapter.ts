/**
 * TASK-620 REQ-3(DEC-629): 선택적 Gemini Live WebSocket 어댑터.
 * - 사용자 API 키를 받아 `connect()`를 부를 때만 네트워크를 연다. 키가 없으면 소켓을 만들지 않는다.
 * - 밖으로 나가는 모든 오류 문구는 `sanitizeErrorMessage`를 거친다. 이 모듈은 로그를 남기지 않는다.
 * - 프로토콜: https://ai.google.dev/api/live (native audio 모델은 응답 모달리티가 AUDIO뿐이라 글은 전사로 받는다).
 */
import { buildConversationalSessionSystemInstruction, type VoiceProjectContext } from './role-charter';

export const GEMINI_LIVE_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
export const GEMINI_LIVE_DEFAULT_MODEL = 'models/gemini-2.5-flash-native-audio-preview-12-2025';

/** 역할 헌장에는 없는 음성 입력 언어 안내. 기본 지침에만 덧붙인다. */
const LIVE_LANGUAGE_HINT =
  '사용자는 한국어(ko-KR)를 주로 쓰고 영어(en-US) 단어와 기술 용어를 섞어 말한다. 둘 다 그대로 이해한다.';

const CONNECT_TIMEOUT_MS = 10_000;
const PCM_INPUT_MIME = 'audio/pcm;rate=16000';

/** 브라우저 `WebSocket` 중 어댑터가 쓰는 부분. */
export interface GeminiLiveSocket {
  binaryType?: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type GeminiLiveEvent =
  | { type: 'ready' }
  | { type: 'model-text'; text: string }
  /** `data`는 base64 PCM(24kHz). */
  | { type: 'model-audio'; data: string; mimeType: string }
  | { type: 'input-transcript'; text: string }
  | { type: 'output-transcript'; text: string }
  | { type: 'turn-complete' }
  | { type: 'interrupted' }
  | { type: 'error'; message: string }
  | { type: 'closed'; code: number; reason: string };

export interface GeminiLiveAdapterOptions {
  apiKey: string;
  onEvent: (event: GeminiLiveEvent) => void;
  /** 테스트 주입용. 생략하면 전역 `WebSocket`. */
  createWebSocket?: (url: string) => GeminiLiveSocket;
  model?: string;
  /** 생략하면 `projectContext`를 담은 `대화형 세션` 역할 헌장에 언어 안내를 덧붙여 쓴다. */
  systemInstruction?: string;
  projectContext?: VoiceProjectContext | null;
}

/** 오류 문구에서 API 키와 URL의 키 파라미터를 지운다. */
export function sanitizeErrorMessage(error: unknown, apiKey = ''): string {
  let text = error instanceof Error ? error.message : String(error ?? '');
  if (apiKey !== '') {
    for (const secret of [apiKey, encodeURIComponent(apiKey)]) text = text.split(secret).join('***');
  }
  return text
    .replace(/([?&](?:key|access_token)=)[^&\s"']*/gi, '$1***')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '***');
}

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;

function parseServerContent(content: Json): GeminiLiveEvent[] {
  const events: GeminiLiveEvent[] = [];
  if (content.interrupted === true) events.push({ type: 'interrupted' });

  const input = asRecord(content.inputTranscription)?.text;
  if (typeof input === 'string' && input !== '') events.push({ type: 'input-transcript', text: input });

  const parts = asRecord(content.modelTurn)?.parts;
  for (const raw of Array.isArray(parts) ? parts : []) {
    const part = asRecord(raw);
    if (!part || part.thought === true) continue; // 모델의 사고 과정은 대화에 싣지 않는다.
    if (typeof part.text === 'string' && part.text !== '') events.push({ type: 'model-text', text: part.text });
    const inline = asRecord(part.inlineData);
    if (typeof inline?.data === 'string') {
      events.push({ type: 'model-audio', data: inline.data, mimeType: String(inline.mimeType ?? '') });
    }
  }

  const output = asRecord(content.outputTranscription)?.text;
  if (typeof output === 'string' && output !== '') events.push({ type: 'output-transcript', text: output });

  if (content.turnComplete === true) events.push({ type: 'turn-complete' });
  return events;
}

export function createGeminiLiveAdapter(options: GeminiLiveAdapterOptions) {
  const apiKey = options.apiKey.trim();
  const emit = options.onEvent;
  const createWebSocket = options.createWebSocket
    ?? ((url: string) => new WebSocket(url) as unknown as GeminiLiveSocket);
  const safe = (error: unknown) => sanitizeErrorMessage(error, apiKey);

  let socket: GeminiLiveSocket | null = null;
  let ready = false;
  let pending: Promise<void> | null = null;
  let settlePending: ((error?: Error) => void) | null = null;

  /** 소켓을 떼어 내고 대기 중인 `connect()`가 있으면 `error`로 끝낸다. */
  function teardown(error: Error): void {
    const current = socket;
    socket = null;
    ready = false;
    if (current) {
      current.onopen = current.onmessage = current.onerror = current.onclose = null;
      try {
        current.close(1000);
      } catch {
        // 이미 닫힌 소켓이다.
      }
    }
    settlePending?.(error);
  }

  function handleMessage(data: unknown): void {
    let message: Json | null = null;
    try {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer);
      message = asRecord(JSON.parse(text));
    } catch {
      // 아래에서 오류로 알린다.
    }
    if (!message) {
      emit({ type: 'error', message: 'Gemini Live 응답을 해석하지 못했습니다.' });
      return;
    }
    if (message.setupComplete) {
      ready = true;
      settlePending?.();
      emit({ type: 'ready' });
    }
    const error = asRecord(message.error);
    if (error) emit({ type: 'error', message: safe(error.message ?? 'Gemini Live 서버 오류') });
    const content = asRecord(message.serverContent);
    if (content) parseServerContent(content).forEach(emit);
  }

  function open(resolve: () => void, reject: (error: Error) => void): void {
    const timer = setTimeout(
      () => teardown(new Error('Gemini Live 연결 시간이 초과되었습니다.')),
      CONNECT_TIMEOUT_MS,
    );
    settlePending = (error) => {
      clearTimeout(timer);
      settlePending = null;
      pending = null;
      if (error) reject(error);
      else resolve();
    };

    try {
      const current = createWebSocket(`${GEMINI_LIVE_ENDPOINT}?key=${encodeURIComponent(apiKey)}`);
      socket = current;
      // 서버는 JSON을 바이너리 프레임으로도 보낸다. ArrayBuffer로 받아야 수신 순서대로 해석된다.
      current.binaryType = 'arraybuffer';
      current.onopen = () => {
        try {
          current.send(JSON.stringify({
            setup: {
              model: options.model ?? GEMINI_LIVE_DEFAULT_MODEL,
              generationConfig: { responseModalities: ['AUDIO'] },
              systemInstruction: {
                parts: [{
                  text: options.systemInstruction
                    ?? `${buildConversationalSessionSystemInstruction(options.projectContext)}

${LIVE_LANGUAGE_HINT}`,
                }],
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
            },
          }));
        } catch (error) {
          teardown(new Error(safe(error)));
        }
      };
      current.onmessage = (event) => handleMessage(event.data);
      current.onerror = () => emit({ type: 'error', message: 'Gemini Live 연결 오류가 발생했습니다.' });
      current.onclose = (event) => {
        const code = event.code ?? 1006;
        const reason = safe(event.reason);
        teardown(new Error(`Gemini Live 연결이 닫혔습니다 (${code}) ${reason}`.trim()));
        emit({ type: 'closed', code, reason });
      };
    } catch (error) {
      teardown(new Error(safe(error)));
    }
  }

  /** 준비 전이거나 전송에 실패하면 `false`. */
  function send(frame: Json): boolean {
    if (!ready || !socket) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch (error) {
      emit({ type: 'error', message: safe(error) });
      return false;
    }
  }

  return {
    isReady: (): boolean => ready,
    /** 서버의 `setupComplete`를 받으면 끝난다. */
    connect(): Promise<void> {
      if (ready) return Promise.resolve();
      if (pending) return pending;
      if (apiKey === '') return Promise.reject(new Error('Gemini API 키가 없습니다.'));
      const attempt = new Promise<void>(open);
      // `open`이 곧바로 실패하면 끝난 약속을 `pending`에 남기지 않는다.
      if (settlePending) pending = attempt;
      return attempt;
    },
    sendTextTurn(text: string): boolean {
      if (text.trim() === '') return false;
      return send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } });
    },
    sendPcmAudioChunk(base64Pcm16k: string): boolean {
      if (base64Pcm16k === '') return false;
      return send({ realtimeInput: { audio: { data: base64Pcm16k, mimeType: PCM_INPUT_MIME } } });
    },
    /** `clientContent`는 진행 중인 생성을 끊는다. `turnComplete: false`라 새 답변은 시작하지 않는다. */
    interrupt(): boolean {
      return send({ clientContent: { turnComplete: false } });
    },
    disconnect(): void {
      if (!socket) return;
      teardown(new Error('Gemini Live 연결을 취소했습니다.'));
      emit({ type: 'closed', code: 1000, reason: '' });
    },
  };
}
