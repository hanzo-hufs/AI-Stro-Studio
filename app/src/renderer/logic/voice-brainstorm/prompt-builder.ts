/** TASK-620 REQ-1: 대화·정리 프롬프트와 Head 전달 문구 조립(순수 함수). */
import { HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE } from './idea-inbox';
import { mergeRawTranscript } from './local-structurer';
import {
  buildConversationalSessionSystemInstruction,
  buildOrganizeSessionInstruction,
  type VoiceConversationalSessionInit,
  type VoiceProjectContext,
} from './role-charter';
import type { VoiceBrainstormMode, VoiceStructuredDraft, VoiceTurn } from './types';

/** 대화 단계 프롬프트에서 역할 헌장과 이력이 함께 쓰는 상한(글자). */
export const VOICE_CONVERSATION_HISTORY_MAX_CHARS = 6000;
/** 정리 프롬프트에 싣는 기록 상한(글자). 전체 원문은 초안의 `rawTranscript`에 그대로 남는다. */
export const VOICE_ORGANIZE_HISTORY_MAX_CHARS = 24000;

const TRIM_MARKER = '\n…(중략)…\n';

/** 구독 세션 프롬프트와 Gemini Live `systemInstruction`이 함께 쓰는 대화 규칙. */
export const VOICE_CONVERSATION_RULES = [
  '1. 지금은 아이디어를 듣는 단계다. 코딩, 파일 수정, 지시서 발행을 절대 시작하지 않는다.',
  '2. 사용자의 말을 1문장으로 공감하거나 확인한다.',
  '3. 이어서 아이디어를 구체화하는 짧고 쉬운 한국어 질문을 1~2개만 묻는다.',
  '4. 답변은 음성으로 낭독한다. 마크다운, 코드블록, 목록을 쓰지 않고 전체 2~4문장으로 말한다.',
  '5. 한국어로 답하고 영어 기술 용어는 원문 그대로 둔다.',
].join('\n');

/** 상한을 넘으면 첫 부분(처음 꺼낸 아이디어) 1/4과 최근 부분 3/4을 남긴다. */
function trimHistory(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars / 4);
  return `${text.slice(0, head)}${TRIM_MARKER}${text.slice(head - maxChars)}`;
}

/** 역할 헌장 주입 선택값. `sessionInit`이 있으면 `projectContext`보다 우선한다. */
export interface VoicePromptSessionOptions {
  readonly projectContext?: VoiceProjectContext | null;
  readonly sessionInit?: VoiceConversationalSessionInit;
}

export function buildConversationalTurnPrompt(
  turns: readonly VoiceTurn[],
  latestUserUtterance: string,
  options?: VoicePromptSessionOptions,
): string {
  const latest = latestUserUtterance.trim();
  const last = turns[turns.length - 1];
  // 호출부가 최신 발화를 이미 이력에 넣었으면 두 번 싣지 않는다.
  const history = last?.speaker === 'user' && last.text.trim() === latest ? turns.slice(0, -1) : turns;
  const transcript = mergeRawTranscript(history);
  const instruction =
    options?.sessionInit?.systemInstruction ?? buildConversationalSessionSystemInstruction(options?.projectContext);
  return [
    instruction,
    '',
    '[아이디어 노트 · 대화 단계]',
    '규칙:',
    VOICE_CONVERSATION_RULES,
    '',
    '이전 대화:',
    transcript === '' ? '(없음)' : trimHistory(transcript, VOICE_CONVERSATION_HISTORY_MAX_CHARS - instruction.length),
    '',
    '사용자의 최신 발화:',
    latest === ''
      ? '(인식된 말이 없다. 다시 말해 달라고 짧게 요청한다.)'
      : trimHistory(latest, VOICE_CONVERSATION_HISTORY_MAX_CHARS),
  ].join('\n');
}

export function buildOrganizeDraftPrompt(
  turns: readonly VoiceTurn[],
  mode: VoiceBrainstormMode,
  options?: VoicePromptSessionOptions,
): string {
  const transcript = mergeRawTranscript(turns);
  return [
    options?.sessionInit?.organizeInstruction ?? buildOrganizeSessionInstruction(options?.projectContext),
    '',
    '[아이디어 노트 · 1차 정리 단계]',
    mode === 'dictation'
      ? '아래는 사용자가 혼자 말한 내용을 받아쓴 기록이다.'
      : '아래는 사용자와 AI가 나눈 음성 대화 기록이다.',
    '음성 인식 오류와 추임새가 섞일 수 있다.',
    '규칙:',
    '- 코딩, 파일 수정, 지시서 발행을 하지 않는다. 정리만 한다.',
    '- 한국어로 쓰고 영어 기술 용어는 원문 그대로 둔다.',
    '- 기록에 없는 내용을 지어내지 않는다. 해당 항목이 없으면 빈 문자열이나 빈 배열로 둔다.',
    '- 설명 없이 아래 형식의 JSON 객체 하나만 출력한다.',
    '{"title":"","goal":"","features":[""],"constraints":[""],"openQuestions":[""]}',
    '',
    '기록:',
    transcript === '' ? '(없음)' : trimHistory(transcript, VOICE_ORGANIZE_HISTORY_MAX_CHARS),
  ].join('\n');
}

/** Head에게 보낼 문구. 보낼 내용이 없으면 빈 문자열을 돌려준다. */
export function formatDraftForHead(draft: VoiceStructuredDraft, variant: 'structured' | 'raw'): string {
  if (variant === 'raw') {
    const raw = draft.rawTranscript.trim();
    return raw === '' ? '' : `[아이디어 노트 원문]\n${raw}`;
  }

  const sections: string[] = [];
  const addText = (label: string, value: string) => {
    if (value.trim() !== '') sections.push(`${label}\n${value.trim()}`);
  };
  const addList = (label: string, items: readonly string[]) => {
    addText(label, items.map((item) => item.trim()).filter(Boolean).map((item) => `- ${item}`).join('\n'));
  };
  addText('## 제목', draft.title);
  addText('## 목표', draft.goal);
  addList('## 주요 기능', draft.features);
  addList('## 제약 조건', draft.constraints);
  addList('## 열린 질문', draft.openQuestions);
  return sections.length === 0
    ? ''
    : ['[아이디어 노트 정리본]', HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE, ...sections].join('\n\n');
}
