/** TASK-620(DEC-629): 음성 브레인스토밍 도메인 타입. React·네이티브 플러그인에 의존하지 않는다. */

export type VoiceBrainstormMode = 'conversational' | 'dictation';

export type VoiceBrainstormEngine = 'subscription' | 'gemini-live';

export type VoiceSessionStatus =
  | 'idle'
  | 'listening'
  | 'paused'
  | 'thinking'
  | 'speaking'
  | 'organizing'
  | 'review'
  | 'error';

export interface VoiceTurn {
  id: string;
  speaker: 'user' | 'assistant';
  text: string;
  timestampMs: number;
}

export interface VoiceStructuredDraft {
  title: string;
  goal: string;
  features: string[];
  constraints: string[];
  openQuestions: string[];
  rawTranscript: string;
  sourceMode: VoiceBrainstormMode;
  generatedBy: 'llm' | 'local-fallback';
}
