/** TASK-620 REQ-2: LLM 정리 응답 파서와 토큰을 쓰지 않는 오프라인 폴백 구조화기(순수 함수). */
import type { VoiceBrainstormMode, VoiceStructuredDraft, VoiceTurn } from './types';

const SPEAKER_LABEL = { user: '사용자', assistant: 'AI' } as const;
const LABELED_LINE = /^(사용자|AI): /;
const DEFAULT_TITLE = '아이디어 노트';
const TITLE_MAX_CHARS = 30;
const CORE_SENTENCE_MIN_CHARS = 6;

const LEADING_FILLERS = /^(?:(?:으*음+|어+|아+|그니까|그러니까|약간|막|저기)(?=[\s,.…~]|$)[\s,.…~]*)+/;
const QUESTION = /[?？]|[할될을일]까(?!지)|어떨까|고민/;
const CONSTRAINT = /빼고|없이|안\s*[되돼됨될]|비용|만약|제한/;
const FEATURE = /고\s*싶|기능|추가|보여\s*[주줘준줄]|지원/;

/**
 * 발화를 원문 문자열로 직렬화한다. 본문은 고치지 않는다.
 * AI 발화가 있으면 줄마다 화자를 붙이고, 사용자 혼자 말했으면(받아쓰기) 본문만 잇는다.
 */
export function mergeRawTranscript(turns: readonly VoiceTurn[]): string {
  const spoken = turns.filter((turn) => turn.text.trim() !== '');
  const labeled = spoken.some((turn) => turn.speaker === 'assistant');
  return spoken
    .map((turn) => (labeled ? `${SPEAKER_LABEL[turn.speaker]}: ${turn.text}` : turn.text))
    .join('\n');
}

/** `mergeRawTranscript` 결과에서 사용자 발화 줄만 뽑는다. */
function userLinesFromRaw(rawTranscript: string): string[] {
  const lines = rawTranscript.split('\n');
  if (!LABELED_LINE.test(lines[0] ?? '')) return lines;
  let speaker: string = SPEAKER_LABEL.user;
  const out: string[] = [];
  for (const line of lines) {
    const match = LABELED_LINE.exec(line);
    if (match) speaker = match[1] as string;
    if (speaker === SPEAKER_LABEL.user) out.push(match ? line.slice(match[0].length) : line);
  }
  return out;
}

/** 문장 앞 추임새와 바로 이어 반복한 단어를 걷어낸다. */
function cleanSentence(sentence: string): string {
  return sentence
    .trim()
    .replace(LEADING_FILLERS, '')
    .split(/\s+/)
    .filter((word, index, words) => word !== words[index - 1])
    .join(' ');
}

function structureUserText(
  texts: readonly string[],
  rawTranscript: string,
  sourceMode: VoiceBrainstormMode,
): VoiceStructuredDraft {
  const sentences = texts
    .flatMap((text) => text.split(/\n|(?<=[.!?。！？])\s+/))
    .map(cleanSentence)
    .filter((sentence) => sentence !== '');
  const unique = [...new Set(sentences)];

  const features: string[] = [];
  const constraints: string[] = [];
  const openQuestions: string[] = [];
  for (const sentence of unique) {
    if (QUESTION.test(sentence)) openQuestions.push(sentence);
    else if (CONSTRAINT.test(sentence)) constraints.push(sentence);
    else if (FEATURE.test(sentence)) features.push(sentence);
  }

  const goal = unique.find((sentence) => sentence.length >= CORE_SENTENCE_MIN_CHARS) ?? unique[0] ?? '';
  const title = goal.length > TITLE_MAX_CHARS ? `${goal.slice(0, TITLE_MAX_CHARS - 1)}…` : goal;
  return {
    title: title || DEFAULT_TITLE,
    goal,
    features,
    constraints,
    openQuestions,
    rawTranscript,
    sourceMode,
    generatedBy: 'local-fallback',
  };
}

export function buildLocalStructuredDraft(
  turns: readonly VoiceTurn[],
  sourceMode: VoiceBrainstormMode,
): VoiceStructuredDraft {
  return structureUserText(
    turns.filter((turn) => turn.speaker === 'user').map((turn) => turn.text),
    mergeRawTranscript(turns),
    sourceMode,
  );
}

/** 코드펜스 안, 전체 문자열, 첫 `{`~마지막 `}` 순으로 JSON 객체를 찾는다. */
function extractJsonObject(text: string): Record<string, unknown> | null {
  const fenced = Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi), (match) => match[1] ?? '');
  const braced = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  for (const candidate of [...fenced, text, braced]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // 다음 후보를 시도한다.
    }
  }
  return null;
}

const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const asList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).map(asText).filter((item) => item !== '');

export function parseStructuredDraftResponse(
  llmText: string,
  rawTranscript: string,
  sourceMode: VoiceBrainstormMode,
): VoiceStructuredDraft {
  const local = structureUserText(userLinesFromRaw(rawTranscript), rawTranscript, sourceMode);
  const json = typeof llmText === 'string' ? extractJsonObject(llmText) : null;
  if (!json) return local;

  const title = asText(json.title);
  const goal = asText(json.goal);
  const features = asList(json.features);
  const constraints = asList(json.constraints);
  const openQuestions = asList(json.openQuestions);
  // 내용이 하나도 없는 객체(오류 응답 등)는 정리 결과로 보지 않는다.
  if (!title && !goal && features.length + constraints.length + openQuestions.length === 0) return local;

  return {
    title: title || local.title,
    goal: goal || local.goal,
    features,
    constraints,
    openQuestions,
    rawTranscript,
    sourceMode,
    generatedBy: 'llm',
  };
}
