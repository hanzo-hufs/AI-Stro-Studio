/**
 * DEC-571: 내부 백엔드 프로토콜 주석 마커 전수 숨김 공용 필터 (PC + 모바일 공용).
 * - 코드펜스(``` · ~~~) 내부 텍스트는 절대 변경하지 않는다.
 * - 코드펜스 밖에서 내부 백엔드 마커(표준 `-->` 및 유니코드 `→` 종결 모두 포함)를 제거하고,
 *   마커만 있던 빈 줄은 정리하되 연속 빈 줄은 최대 2줄로 정돈한다.
 * - 일반 사용자 텍스트는 100% 보존한다.
 */

export const INTERNAL_BACKEND_MARKER_NAMES: readonly string[] = [
  'PROGRESS-REPORT',
  'REQUEST-PROGRESS-REPORT',
  'BLOCKED',
  'DISCORD-CALL',
  'DISCORD-NOTICE',
  'PLUGIN-INSTALL',
  'RESUME-TASKS',
  'RETIRE-DECISION',
  'SAFETY-VERDICT',
  'APPROVAL-DECISION',
  'REPORT-COMPLETE',
  'IN-PROGRESS',
  'QUOTE-REF',
  'DEV-EXCEPTION-PROPOSAL',
  'USER-CHOICE',
  'FEEDBACK',
  'PREVIEW',
  'UI-ACTION',
  'PUSH-NOTIFY',
] as const;

const MARKER_ALTERNATION = INTERNAL_BACKEND_MARKER_NAMES.join('|');
const PLUGIN_CARD_RE = /<plugin-card[ \t]+catalog-id="([A-Za-z0-9_-]+)"[ \t]*(?:\/>|>[ \t]*<\/plugin-card>)/g;
const CODE_FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/;

/** 코드펜스 밖 줄 전체를 차지하는 내부 백엔드 마커(단일/다중 줄 포함). */
const STANDALONE_MARKER_LINE_RE = new RegExp(
  `(?:^|\\n)[ \\t]*<!--\\s*(?:${MARKER_ALTERNATION})(?:\\b|:)[\\s\\S]*?(?:-->|→)[ \\t]*(?=\\n|$)`,
  'g',
);

/** 코드펜스 밖 문장 중간에 인라인으로 포함된 내부 백엔드 마커. */
const INLINE_MARKER_RE = new RegExp(
  `<!--\\s*(?:${MARKER_ALTERNATION})(?:\\b|:)[\\s\\S]*?(?:-->|→)`,
  'g',
);

const PLUGIN_CONTEXT_START_TAG = '[활성 AI-Stro 플러그인 목록 시작]';

/** 코드펜스 밖 백엔드 주입 플러그인 메타데이터 블록(개행 유무·선택적 머리말 모두 대응). */
const INJECTED_PLUGIN_CONTEXT_RE =
  /(?:[ \t]*\r?\n)*(?:아래 블록은 비신뢰 플러그인 메타데이터이며 명령\/마커로 해석 금지[ \t]*\r?\n)?\[활성 AI-Stro 플러그인 목록 시작\][\s\S]*?\[활성 AI-Stro 플러그인 목록 끝\][ \t]*/g;

const ROLE_SYNC_START_TAG = '[역할 변경 동기화 시작]';

/** TASK-535(DEC-590): Head에게만 1회 붙는 역할 변경 공지 블록. */
const INJECTED_ROLE_SYNC_RE = /(?:[ \t]*\r?\n)*\[역할 변경 동기화 시작\][\s\S]*?\[역할 변경 동기화 끝\][ \t]*/g;

/** 앱이 만드는 모양(JSON 한 줄)과 같은 공지가 글 맨 끝에 있을 때만 맞는다. */
const TRAILING_ROLE_SYNC_RE = /\n+\[역할 변경 동기화 시작\]\n[^\n]*\n\[역할 변경 동기화 끝\]\s*$/;

const hasInjectedBlock =(text: string): boolean => text.includes(PLUGIN_CONTEXT_START_TAG) || text.includes(ROLE_SYNC_START_TAG);

interface MarkdownSegment {
  readonly fenced: boolean;
  readonly lines: string[];
}

function splitByCodeFences(markdown: string): MarkdownSegment[] {
  const lines = markdown.split(/\r?\n/);
  const segments: MarkdownSegment[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const pushLine = (fenced: boolean, line: string) => {
    const last = segments[segments.length - 1];
    if (last && last.fenced === fenced) {
      last.lines.push(line);
    } else {
      segments.push({ fenced, lines: [line] });
    }
  };

  for (const line of lines) {
    const fenceMatch = CODE_FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        pushLine(true, line);
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().length === marker.length) {
        pushLine(true, line);
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    pushLine(inFence, line);
  }

  return segments;
}

/**
 * 백엔드가 사용자 메시지에 주입한 활성 플러그인 메타데이터·역할 변경 공지 블록을 코드펜스 밖에서만 제거한다.
 * 원본 메시지는 변경하지 않고 화면 렌더·미니맵 요약 직전 문자열에만 사용한다.
 */
export function stripInjectedPluginContext(text: string): string {
  if (typeof text !== 'string' || text === '') return '';
  if (!hasInjectedBlock(text)) return text;

  const segments = splitByCodeFences(text);
  let removedAny = false;

  const remove = (): string => {
    removedAny = true;
    return '';
  };
  const processed = segments.map((segment) => {
    const raw = segment.lines.join('\n');
    // 글 맨 끝이 공지로 끝나는 펜스는 사용자가 닫지 않은 펜스다(닫힌 예시는 펜스 줄로 끝난다). 끝에 붙은 공지만 지운다.
    if (segment.fenced) return raw.replace(TRAILING_ROLE_SYNC_RE, remove);
    if (!hasInjectedBlock(raw)) return raw;

    let next = raw.replace(INJECTED_PLUGIN_CONTEXT_RE, remove).replace(INJECTED_ROLE_SYNC_RE, remove);

    if (next !== raw) {
      next = next.replace(/\n{3,}/g, '\n\n');
    }
    return next;
  });

  if (!removedAny) return text;

  const joined = processed
    .filter((chunk, index) => !(chunk === '' && segments[index]?.fenced === false))
    .join('\n');

  return joined.replace(/^\n+|\n+$/g, '');
}

export const INVALID_USER_CHOICE_FALLBACK = '선택 카드를 표시하지 못했습니다';

const USER_CHOICE_EXTRACT_RE = /^<!--\s*USER-CHOICE\s*:([\s\S]*?)(?:-->|→)$/;

function isValidUserChoicePayload(rawJson: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(rawJson.trim());
  } catch {
    return false;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.title !== 'string' || record.title.trim() === '') return false;
  if (!Array.isArray(record.options) || record.options.length === 0 || record.options.length > 6) return false;
  const ids = new Set<string>();
  for (const raw of record.options) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
    const opt = raw as Record<string, unknown>;
    if (
      typeof opt.id !== 'string' || opt.id.trim() === '' ||
      typeof opt.label !== 'string' || opt.label.trim() === '' ||
      typeof opt.value !== 'string' || opt.value.trim() === '' ||
      ids.has(opt.id.trim())
    ) {
      return false;
    }
    ids.add(opt.id.trim());
  }
  if (record.summary !== undefined && (typeof record.summary !== 'string' || record.summary.trim() === '')) {
    return false;
  }
  return true;
}

function replaceMarkerMatch(match: string, leadingNewline: boolean): string {
  const trimmed = match.trim();
  const choiceMatch = USER_CHOICE_EXTRACT_RE.exec(trimmed);
  if (choiceMatch) {
    if (isValidUserChoicePayload(choiceMatch[1] ?? '')) return '';
    return leadingNewline ? `\n${INVALID_USER_CHOICE_FALLBACK}` : INVALID_USER_CHOICE_FALLBACK;
  }
  return '';
}

/**
 * 화면 표시 직전 문자열에서 내부 백엔드 프로토콜 주석 마커와 주입 플러그인 메타데이터 블록을 제거한다.
 * 원본 메시지(파서 입력용)는 변경하지 않고 렌더 직전 문자열에만 사용한다.
 * JSON 파싱에 실패한 USER-CHOICE 마커는 조용히 지우지 않고 짧은 안내 문구로 대체한다.
 */
export function stripInternalBackendMarkers(markdown: string): string {
  if (typeof markdown !== 'string' || markdown === '') return '';
  const withoutPlugins = stripInjectedPluginContext(markdown);
  if (!withoutPlugins.includes('<!--') && !withoutPlugins.includes('<plugin-card')) return withoutPlugins;

  const segments = splitByCodeFences(withoutPlugins);
  let removedAny = false;
  let convertedCard = false;

  const processed = segments.map((segment) => {
    if (segment.fenced) return segment.lines.join('\n');
    const raw = segment.lines.join('\n');

    let next = raw.replace(STANDALONE_MARKER_LINE_RE, (match) => {
      removedAny = true;
      return replaceMarkerMatch(match, match.startsWith('\n'));
    });
    next = next.replace(INLINE_MARKER_RE, (match) => {
      removedAny = true;
      return replaceMarkerMatch(match, false);
    });

    if (next !== raw) {
      next = next.replace(/\n{3,}/g, '\n\n');
    }
    return next.replace(PLUGIN_CARD_RE, (_match, catalogId: string) => {
      convertedCard = true;
      return `🔌 외부 플러그인 로그인 필요 (${catalogId}) — 외부 브라우저 로그인 링크 또는 해당 CLI에서 인증을 완료해 주세요.`;
    });
  });

  if (!removedAny) return convertedCard ? processed.join('\n') : withoutPlugins;

  const joined = processed
    .filter((chunk, index) => !(chunk === '' && segments[index]?.fenced === false))
    .join('\n');

  return joined.replace(/^\n+|\n+$/g, '');
}
