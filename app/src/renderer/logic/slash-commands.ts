/**
 * TASK-318 · REQ-1 — 채팅창 `/` 슬래시 명령어 자동완성 순수 엔진 (`DEC-481`).
 *
 * 정규화 규칙:
 * - 모든 `SlashCommandEntry.name`은 선행 `/`가 제거된 소문자 토큰으로 저장한다.
 * - 빈 문자열, 공백·제어문자 포함, 선행 `/` 외 추가 `/` 포함 이름은 거절한다.
 * - 모든 함수는 입력을 변경하지 않는 순수 함수이며 DOM·IPC·전역 상태에 의존하지 않는다.
 */

export type SlashCommandSource = 'app' | 'cli';

export interface SlashCommandEntry {
  /** 선행 `/` 없이 소문자 정규화된 명령어 이름(예: `compact`, `new`, `stop`). */
  readonly name: string;
  readonly description: string;
  readonly source: SlashCommandSource;
  readonly argHint?: string;
  readonly aliases?: readonly string[];
  readonly supportsCompact?: boolean;
}

export interface SlashRange {
  /** 입력 문자열에서 선행 `/`의 인덱스. */
  readonly start: number;
  /** 치환 대상 명령어 토큰의 끝 인덱스(배타). */
  readonly end: number;
  /** `/` 직후부터 커서까지 사용자가 입력한 검색어(원문 표기). */
  readonly query: string;
}

export interface MergeSlashCommandsOptions {
  readonly includeAppBuiltins?: boolean;
  readonly compactAvailable?: boolean;
}

export interface AppliedSlashCommand {
  readonly text: string;
  readonly cursor: number;
}

export interface ParsedSlashCommand {
  readonly name: string;
  readonly args: string;
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001F\u007F]/g;
const WHITESPACE_RE = /\s/;

/** 앱이 100% 보장하는 공통 슬래시 명령어 3종. */
export const APP_BUILTIN_SLASH_COMMANDS: readonly SlashCommandEntry[] = Object.freeze([
  Object.freeze({
    name: 'compact',
    description: '현재 대화 문맥을 압축해 토큰 한도를 절약합니다',
    source: 'app' as const,
    argHint: '[보존할 내용]',
    aliases: Object.freeze(['문맥 압축', '압축']),
    supportsCompact: true,
  }),
  Object.freeze({
    name: 'new',
    description: '현재 대화 화면을 유지한 채 AI 문맥을 비우고 새 대화를 시작합니다',
    source: 'app' as const,
    aliases: Object.freeze(['새 대화', '초기화']),
  }),
  Object.freeze({
    name: 'stop',
    description: '현재 진행 중인 AI 응답이나 도구 실행을 즉시 중단합니다',
    source: 'app' as const,
    aliases: Object.freeze(['작업 중단', '중단']),
  }),
]);

/**
 * 명령어 이름을 선행 `/` 없는 소문자 토큰으로 정규화한다.
 * 빈 값·공백·제어문자·중간 `/`가 포함된 입력은 `null`을 반환해 거절한다.
 */
function normalizeCommandName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || CONTROL_CHAR_RE.test(raw) || WHITESPACE_RE.test(raw)) return null;
  const stripped = raw.startsWith('/') ? raw.slice(1) : raw;
  if (stripped.length === 0 || stripped.includes('/')) return null;
  return stripped.toLowerCase();
}

function sanitizeText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHAR_GLOBAL_RE, '').trim();
}

function normalizeAliases(aliases: readonly string[] | undefined, commandName: string): readonly string[] | undefined {
  if (!Array.isArray(aliases) || aliases.length === 0) return undefined;
  const seen = new Set<string>([commandName]);
  const out: string[] = [];
  for (const item of aliases) {
    if (typeof item !== 'string' || CONTROL_CHAR_RE.test(item)) continue;
    const cleaned = item.trim().replace(/^\/+/, '');
    if (cleaned.length === 0) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeEntry(entry: SlashCommandEntry): SlashCommandEntry | null {
  const name = normalizeCommandName(entry.name);
  if (name === null) return null;
  const description = sanitizeText(entry.description);
  const source: SlashCommandSource = entry.source === 'app' ? 'app' : 'cli';
  const argHint = sanitizeText(entry.argHint);
  const aliases = normalizeAliases(entry.aliases, name);
  return {
    name,
    description,
    source,
    ...(argHint.length > 0 ? { argHint } : {}),
    ...(aliases !== undefined ? { aliases } : {}),
    ...(typeof entry.supportsCompact === 'boolean' ? { supportsCompact: entry.supportsCompact } : {}),
  };
}

function mergeTwoEntries(primary: SlashCommandEntry, secondary: SlashCommandEntry): SlashCommandEntry {
  const description = primary.description.length > 0 ? primary.description : secondary.description;
  const argHint = primary.argHint ?? secondary.argHint;
  const aliases = normalizeAliases(
    [...(primary.aliases ?? []), ...(secondary.aliases ?? [])],
    primary.name,
  );
  const supportsCompact =
    primary.supportsCompact === true || secondary.supportsCompact === true
      ? true
      : primary.supportsCompact ?? secondary.supportsCompact;
  return {
    name: primary.name,
    description,
    source: primary.source,
    ...(argHint !== undefined ? { argHint } : {}),
    ...(aliases !== undefined ? { aliases } : {}),
    ...(supportsCompact !== undefined ? { supportsCompact } : {}),
  };
}

function compareEntries(a: SlashCommandEntry, b: SlashCommandEntry): number {
  const sourceRank = (s: SlashCommandSource) => (s === 'app' ? 0 : 1);
  return sourceRank(a.source) - sourceRank(b.source) || a.name.localeCompare(b.name);
}

/**
 * CLI 동적 슬래시 명령어와 앱 공통 명령어를 병합·정규화·정렬한다.
 * - `compactAvailable === false`이면 `compact` 명령어를 결과에서 제외한다.
 * - 이름 중복 시 앱 공통 명령어를 우선 기준으로 1건으로 합친다.
 * - 빈 이름·공백 포함·제어문자 포함 명령어는 필터링한다.
 */
export function mergeSlashCommands(
  cliCommands: readonly SlashCommandEntry[],
  options?: MergeSlashCommandsOptions,
): readonly SlashCommandEntry[] {
  const includeAppBuiltins = options?.includeAppBuiltins !== false;
  const compactAvailable = options?.compactAvailable !== false;
  const byName = new Map<string, SlashCommandEntry>();

  const register = (raw: SlashCommandEntry) => {
    const normalized = normalizeEntry(raw);
    if (normalized === null) return;
    if (normalized.name === 'compact' && !compactAvailable) return;
    const existing = byName.get(normalized.name);
    if (existing === undefined) {
      byName.set(normalized.name, normalized);
      return;
    }
    const primary = existing.source === 'app' || normalized.source !== 'app' ? existing : normalized;
    const secondary = primary === existing ? normalized : existing;
    byName.set(normalized.name, mergeTwoEntries(primary, secondary));
  };

  if (includeAppBuiltins) {
    for (const builtin of APP_BUILTIN_SLASH_COMMANDS) {
      register(builtin);
    }
  }
  for (const cmd of cliCommands) {
    register(cmd);
  }

  return [...byName.values()].sort(compareEntries);
}

/**
 * 입력창 맨 앞(선행 공백 허용) 또는 줄 시작이 `/`이고 커서가 명령어 토큰 내부(`/` 직후부터 첫 공백 전)일 때만 `SlashRange`를 반환한다.
 * 문장 중간 경로(`src/app/index.ts`, `https://...`) 및 이중 슬래시(`//`)·절대경로(`/etc/hosts`)에서는 `null`을 반환한다.
 */
export function detectActiveSlashCommand(text: string, cursor: number): SlashRange | null {
  if (!Number.isFinite(cursor)) return null;
  const pos = Math.max(0, Math.min(text.length, Math.trunc(cursor)));
  if (pos === 0) return null;

  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  let slashIndex = lineStart;
  while (slashIndex < pos && (text[slashIndex] === ' ' || text[slashIndex] === '\t')) {
    slashIndex += 1;
  }
  if (slashIndex >= pos || text[slashIndex] !== '/') return null;

  const typed = text.slice(slashIndex + 1, pos);
  if (WHITESPACE_RE.test(typed) || CONTROL_CHAR_RE.test(typed) || typed.includes('/')) {
    return null;
  }

  let tokenEnd = pos;
  while (tokenEnd < text.length && !WHITESPACE_RE.test(text[tokenEnd]!)) {
    tokenEnd += 1;
  }
  const fullToken = text.slice(slashIndex + 1, tokenEnd);
  if (CONTROL_CHAR_RE.test(fullToken) || fullToken.includes('/')) {
    return null;
  }

  return { start: slashIndex, end: tokenEnd, query: typed };
}

function matchRank(entry: SlashCommandEntry, lowerQuery: string): number | null {
  const name = entry.name.toLowerCase();
  if (name === lowerQuery) return 0;
  if (name.startsWith(lowerQuery)) return 1;

  const aliases = entry.aliases ?? [];
  let aliasTier: number | null = null;
  for (const alias of aliases) {
    const lowerAlias = alias.toLowerCase();
    if (lowerAlias === lowerQuery) {
      aliasTier = 2;
      break;
    }
    if (lowerAlias.startsWith(lowerQuery)) {
      aliasTier = aliasTier === null ? 3 : Math.min(aliasTier, 3);
    } else if (lowerAlias.includes(lowerQuery)) {
      aliasTier = aliasTier === null ? 4 : Math.min(aliasTier, 4);
    }
  }
  if (aliasTier !== null) return aliasTier;

  if (name.includes(lowerQuery)) return 5;
  if (entry.description.toLowerCase().includes(lowerQuery)) return 6;
  return null;
}

/**
 * 명령어 목록을 대소문자 무시 접두사 일치 → 별칭 일치 → 부분/설명 일치 순으로 필터링해 상위 `limit`건을 반환한다.
 */
export function filterSlashCommands(
  commands: readonly SlashCommandEntry[],
  query: string,
  limit = 10,
): readonly SlashCommandEntry[] {
  const maxItems = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 10;
  if (maxItems === 0) return [];

  const lowerQuery = query.trim().replace(/^\/+/, '').toLowerCase();
  if (lowerQuery.length === 0) {
    return commands.slice(0, maxItems);
  }

  return commands
    .map((entry) => ({ entry, rank: matchRank(entry, lowerQuery) }))
    .filter((item): item is { readonly entry: SlashCommandEntry; readonly rank: number } => item.rank !== null)
    .sort((a, b) => a.rank - b.rank || compareEntries(a.entry, b.entry))
    .slice(0, maxItems)
    .map((item) => item.entry);
}

/**
 * 감지된 `range`를 `/${command.name} `로 치환하고 커서를 뒤 공백 직후로 이동한다.
 * 치환 직후 문자가 이미 공백이면 중복 공백을 넣지 않는다.
 */
export function applySlashCommand(
  text: string,
  range: SlashRange,
  command: SlashCommandEntry,
): AppliedSlashCommand {
  const cleanName = normalizeCommandName(command.name) ?? command.name.replace(/^\/+/, '').toLowerCase();
  const start = Math.max(0, Math.min(text.length, Math.trunc(range.start)));
  const end = Math.max(start, Math.min(text.length, Math.trunc(range.end)));
  const head = text.slice(0, start);
  let tail = text.slice(end);
  if (tail.startsWith(' ')) tail = tail.slice(1);
  const insertion = `/${cleanName} `;
  return {
    text: `${head}${insertion}${tail}`,
    cursor: head.length + insertion.length,
  };
}

/**
 * 제출된 텍스트가 `/명령어 [인자]` 형식이면 정규화된 이름과 인자를 반환한다.
 * 일반 문장·경로·유효하지 않은 명령어 형식이면 `null`을 반환한다.
 */
export function parseSubmittedSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmedStart = text.replace(/^\s+/, '');
  if (!trimmedStart.startsWith('/')) return null;
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmedStart);
  if (match === null) return null;
  const name = normalizeCommandName(match[1]);
  if (name === null) return null;
  return {
    name,
    args: (match[2] ?? '').trim(),
  };
}
