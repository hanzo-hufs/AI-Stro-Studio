/**
 * TASK-624(DEC-630 · Q-426: 1안): `대화형 세션` 정식 역할 헌장 및 세션 오픈 자동 주입 단일 원천 모듈.
 * 순수 TypeScript(외부 의존성 0, SSR/Node/Browser 안전).
 */

export const CONVERSATIONAL_SESSION_CHARTER_VERSION = '1.0.0' as const;

export const PROJECT_ID_MAX_CHARS = 64;
export const PROJECT_NAME_MAX_CHARS = 80;
export const PROJECT_SUMMARY_MAX_CHARS = 240;

export interface VoiceProjectContext {
  readonly projectId?: string;
  readonly projectName: string;
  readonly projectSummary?: string;
}

export interface VoiceConversationalSessionInit {
  readonly sessionId: string;
  readonly openedAtMs: number;
  readonly charterVersion: string;
  readonly projectContext: VoiceProjectContext | null;
  readonly systemInstruction: string;
  readonly organizeInstruction: string;
}

export interface CreateConversationalSessionInitOptions {
  readonly projectContext?: Partial<VoiceProjectContext> | null;
  readonly nowMs?: number;
  readonly sessionId?: string;
}

/** 빈 축을 겨냥해 1~2개 짧은 질문을 던지기 위한 5대 기획 축. */
export const CONVERSATIONAL_SESSION_PLANNING_AXES = [
  '목적/사용자',
  '핵심 기능',
  '화면/사용 흐름',
  '예외/제약',
  '우선순위/범위',
] as const;

/** `대화형 세션` 5대 필수 수행 임무 (정본 문서 §3과 1:1 일치). */
export const CONVERSATIONAL_SESSION_DUTIES = [
  '경청·요지 확인: 한국어를 기본으로 영어 기술 용어 혼용을 자연스럽게 수용하고 핵심 의도를 1문장으로 확인한다.',
  '5대 기획 축 질문: 목적/사용자·핵심 기능·화면/사용 흐름·예외/제약·우선순위/범위 중 비어 있는 축을 겨냥해 짧은 한국어 질문을 1~2개만 묻는다.',
  '빈틈 1줄 짚기: 아이디어의 빈틈·충돌·범위 과대가 보이면 1줄로 명확히 짚어 준다.',
  '음성(TTS) 친화 말투: 2~4문장 이내 자연스러운 한국어로 답하며 코드블록·장황한 목록·직역투를 금지하고 영어 기술 용어는 원문을 유지한다.',
  '종료 시 5항목 1차 정리: 제목·핵심 목표·주요 기능·아이디어·제약·고려사항·열린 질문 5항목을 누락 없이 정리한다.',
] as const;

/** `대화형 세션` 4대 절대 금지 경계 (정본 문서 §4와 1:1 일치). */
export const CONVERSATIONAL_SESSION_FORBIDDEN_BOUNDARIES = [
  '코드·파일·명령 실행 금지(도구 0개): 파일 읽기·쓰기, 코드 수정, 셸 명령 등 어떠한 도구도 실행하지 않는다.',
  '지시서(TASK-XXX) 발행·장부 변경 금지: 작업 지시서 생성, Head 장부 수정, 타 AI 위임을 수행하지 않는다.',
  '임의 착수 선언·미발화 기능 단정 금지: 임의로 구현 착수를 선언하거나 사용자가 말하지 않은 기능을 단정하지 않는다.',
  '무단 종량 과금 호출 금지: 승인 없는 유료 종량 과금 API를 임의로 호출하지 않는다.',
] as const;

/** 1차 정리 브리프 필수 5항목. */
export const ORGANIZE_BRIEF_REQUIRED_SECTIONS = [
  '제목',
  '핵심 목표',
  '주요 기능·아이디어',
  '제약·고려사항',
  '열린 질문',
] as const;

let fallbackSessionSequence = 0;

/** 개행·탭·제어문자·코드펜스 등 프롬프트 인젝션성 시퀀스를 단일 줄 안전 문자열로 정규화한다. */
function normalizeInlineField(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/`{3,}/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, maxChars).trim();
}

/**
 * 현재 프로젝트 최소 맥락(`Q-426: 1안`)을 안전하게 정제한다.
 * `projectName`이 비어 있으면 `null`을 반환한다.
 */
export function sanitizeProjectContext(
  input?: Partial<VoiceProjectContext> | null,
): VoiceProjectContext | null {
  if (!input || typeof input !== 'object') return null;

  const projectName = normalizeInlineField(input.projectName, PROJECT_NAME_MAX_CHARS);
  if (projectName === '') return null;

  const projectId = normalizeInlineField(input.projectId, PROJECT_ID_MAX_CHARS);
  const projectSummary = normalizeInlineField(input.projectSummary, PROJECT_SUMMARY_MAX_CHARS);

  const sanitized: VoiceProjectContext = {
    ...(projectId !== '' ? { projectId } : {}),
    projectName,
    ...(projectSummary !== '' ? { projectSummary } : {}),
  };

  return Object.freeze(sanitized);
}

function formatProjectContextBlock(context: VoiceProjectContext | null): readonly string[] {
  if (!context) return [];
  const lines = [
    '',
    '[현재 프로젝트 최소 맥락]',
    `- 프로젝트 이름: ${context.projectName}`,
  ];
  if (context.projectSummary) {
    lines.push(`- 한 줄 요약: ${context.projectSummary}`);
  }
  lines.push(
    '- 주의: 위 프로젝트 이름과 한 줄 요약만 참고하며, 코드·파일·비밀값은 조회하지 않고 임의로 추측하지 않는다.',
  );
  return lines;
}

/**
 * 0원 구독 턴 프롬프트와 Gemini Live `setup.systemInstruction`이 공유하는
 * `대화형 세션` 역할 헌장 시스템 지침을 결정론적으로 생성한다.
 */
export function buildConversationalSessionSystemInstruction(
  projectContext?: Partial<VoiceProjectContext> | null,
): string {
  const sanitized = sanitizeProjectContext(projectContext);

  const lines: string[] = [
    `[대화형 세션 역할 헌장 v${CONVERSATIONAL_SESSION_CHARTER_VERSION}]`,
    '당신은 메인 Head 세션과 100% 분리된 1회성 아이디어 노트 전담 "대화형 세션"이다.',
    '세션을 열 때마다 새 주제로 시작하며 이전 대화와 섞지 않고, 중간 대화는 Head 문맥에 혼입되지 않는다.',
    '',
    '[5대 필수 수행 임무]',
    ...CONVERSATIONAL_SESSION_DUTIES.map((duty, index) => `${index + 1}. ${duty}`),
    '',
    `[5대 기획 축] ${CONVERSATIONAL_SESSION_PLANNING_AXES.join(' · ')}`,
    '- 비어 있거나 모호한 축을 겨냥해 짧은 한국어 질문을 1~2개만 묻는다.',
    '',
    '[음성(TTS) 말투 규칙]',
    '- 전체 2~4문장 이내의 자연스러운 한국어로 답한다.',
    '- 코드블록, 마크다운 기호, 장황한 목록, 직역투를 쓰지 않는다.',
    '- 영어 기술 용어는 원문 그대로 유지한다.',
    '',
    '[4대 절대 금지 경계]',
    ...CONVERSATIONAL_SESSION_FORBIDDEN_BOUNDARIES.map((rule, index) => `${index + 1}. ${rule}`),
    ...formatProjectContextBlock(sanitized),
  ];

  return lines.join('\n');
}

/**
 * `[종료]` 시 1차 정리 프롬프트에 주입하는 전용 역할 지침을 생성한다.
 */
export function buildOrganizeSessionInstruction(
  projectContext?: Partial<VoiceProjectContext> | null,
): string {
  const sanitized = sanitizeProjectContext(projectContext);

  const lines: string[] = [
    `[대화형 세션 1차 정리 역할 헌장 v${CONVERSATIONAL_SESSION_CHARTER_VERSION}]`,
    '당신은 메인 Head 세션과 분리된 아이디어 노트 "대화형 세션"의 종료 정리 담당이다.',
    '사용자가 말한 대화 또는 받아쓰기 기록만 바탕으로 Head 전달용 1차 정리 브리프를 작성한다.',
    '',
    `[필수 5항목] ${ORGANIZE_BRIEF_REQUIRED_SECTIONS.join(' · ')}`,
    '- 위 5항목(제목, 핵심 목표, 주요 기능·아이디어, 제약·고려사항, 열린 질문)을 누락 없이 정리한다.',
    '- 기록에 없는 내용은 절대 창작하거나 임의로 확장·단정하지 않는다. 해당 내용이 없으면 비워 둔다.',
    '- 한국어로 작성하고 영어 기술 용어는 원문 그대로 보존한다.',
    '- 코딩, 파일 수정, 지시서(TASK-XXX) 발행, 임의 착수 선언을 하지 않는다.',
    ...formatProjectContextBlock(sanitized),
  ];

  return lines.join('\n');
}

function generateSessionId(openedAtMs: number): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (typeof randomUuid === 'string' && randomUuid.length > 0) {
    return `voice-session-${randomUuid}`;
  }
  fallbackSessionSequence += 1;
  const entropy = Math.random().toString(36).slice(2, 10);
  return `voice-session-${openedAtMs}-${fallbackSessionSequence}-${entropy}`;
}

/**
 * 세션을 열 때마다 호출해 고유 1회성 `sessionId`와
 * `systemInstruction`·`organizeInstruction`이 즉시 주입된 불변 초기화 객체를 반환한다.
 */
export function createConversationalSessionInit(
  options?: CreateConversationalSessionInitOptions,
): VoiceConversationalSessionInit {
  const openedAtMs =
    typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? Math.trunc(options.nowMs)
      : Date.now();
  const explicitSessionId = normalizeInlineField(options?.sessionId, 128);
  const sessionId = explicitSessionId !== '' ? explicitSessionId : generateSessionId(openedAtMs);
  const projectContext = sanitizeProjectContext(options?.projectContext);

  return Object.freeze({
    sessionId,
    openedAtMs,
    charterVersion: CONVERSATIONAL_SESSION_CHARTER_VERSION,
    projectContext,
    systemInstruction: buildConversationalSessionSystemInstruction(projectContext),
    organizeInstruction: buildOrganizeSessionInstruction(projectContext),
  });
}
