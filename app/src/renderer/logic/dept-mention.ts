/**
 * TASK-282 · REQ-1 — 사용자 전용 `@부서명` 빠른 멘션 엔진 (`Q-291:1` · `DEC-459` · `DEC-465`).
 *
 * 보안·라우팅 불변식:
 * - 이 모듈의 파싱 함수(`parseUserDeptMention`)는 **오직 `origin === 'user'` 경로 전용**이다.
 *   채팅 입력창에서 사람이 직접 입력·전송한 텍스트에만 호출해야 하며, AI 출력 텍스트(어시스턴트·도구 결과 등)에는
 *   절대 호출하지 않는다(`DEC-12` Body↔Body 직접 발송 금지 · AI 출력의 `@부서명` 자동 라우팅 원천 차단).
 * - 모든 함수는 입력을 변경하지 않는 순수 함수이며, DOM·IPC·전역 상태에 의존하지 않는다.
 */

/** 프로젝트 활성 부서 정보(최소 필드). `roleKey`는 세션 라우팅 키(예: `role-1`). */
export interface DeptRoleInput {
  readonly roleKey: string;
  readonly dept: string;
  readonly cli: string;
  readonly rank: string;
}

/** 자동완성 후보 1건. `aliases`는 부서명·짧은 별칭·`팀` 변형을 모두 포함한다. */
export interface DeptMentionCandidate {
  readonly roleKey: string;
  readonly dept: string;
  readonly cli: string;
  readonly rank: string;
  readonly aliases: readonly string[];
}

/** 치환 대상 범위. `text.slice(start, end)`가 `@<검색어>` 토큰 전체를 가리킨다(`start`는 `@` 위치). */
export interface MentionRange {
  readonly start: number;
  readonly end: number;
}

/** 커서 바로 앞의 활성 `@<검색어>` 감지 결과. */
export interface ActiveMention {
  /** `@` 뒤에 입력된 검색어(공백 없는 토큰, 원문 표기 유지). */
  readonly query: string;
  readonly range: MentionRange;
  /** 검색어와 일치하는 후보 목록(정확 일치 우선). */
  readonly candidates: readonly DeptMentionCandidate[];
}

/** `applyMentionCandidate` 결과. */
export interface AppliedMention {
  readonly text: string;
  readonly cursor: number;
}

/** `parseUserDeptMention` 결과. */
export interface ParsedUserDeptMention {
  readonly candidate: DeptMentionCandidate;
  readonly body: string;
}

const COMPOUND_SEPARATOR = /[·•/|,+&()\-]+/;
const ASCII_ONLY = /^[A-Za-z0-9._-]+$/;

/** 부서명에서 짧은 별칭을 파생한다(예: `보안 감사·백엔드 고속팀` → `보안`, `백엔드`). */
function deriveAliases(dept: string, rank: string): string[] {
  const full = dept.trim();
  const out = new Set<string>();
  if (full.length === 0) return [];
  out.add(full);

  const withoutTeam = full.replace(/\s*팀$/, '').trim();
  if (withoutTeam.length > 0) out.add(withoutTeam);

  const parts = full.split(COMPOUND_SEPARATOR).map((p) => p.trim()).filter((p) => p.length > 0);
  for (const part of parts) {
    const first = part.split(/\s+/).find((w) => w.length > 0);
    if (!first) continue;
    const word = first.replace(/팀$/, '');
    if (word.length > 0) out.add(word);
    // '프론트엔드' → '프론트' 같은 구어 축약
    if (word.length > 2 && word.endsWith('엔드')) out.add(word.slice(0, -2));
  }

  if (rank === 'Head' || /지휘/.test(full)) {
    out.add('지휘실');
    out.add('Head');
  }

  // 한국어 별칭에는 '팀' 접미 변형을 함께 허용한다(예: '@보안팀 확인해 줘').
  for (const alias of [...out]) {
    if (alias.endsWith('팀') || ASCII_ONLY.test(alias)) continue;
    out.add(`${alias}팀`);
  }
  return [...out];
}

/** 후보의 별칭 목록(외부에서 만든 후보에 `aliases`가 비어 있으면 부서명에서 파생). */
function aliasListOf(candidate: DeptMentionCandidate): readonly string[] {
  if (Array.isArray(candidate.aliases) && candidate.aliases.length > 0) return candidate.aliases;
  const derived = deriveAliases(candidate.dept, candidate.rank);
  return derived.length > 0 ? derived : [candidate.dept];
}

/**
 * 활성 부서 목록에서 자동완성 후보를 만든다.
 * 각 후보는 부서명 원문과 짧은 별칭(예: `보안`, `코어`, `UI`, `프론트`, `백엔드`, `지휘실`/`Head`)을 가진다.
 */
export function buildDeptMentionCandidates(roles: readonly DeptRoleInput[]): DeptMentionCandidate[] {
  const seen = new Set<string>();
  const result: DeptMentionCandidate[] = [];
  for (const role of roles) {
    const dept = typeof role.dept === 'string' ? role.dept.trim() : '';
    const roleKey = typeof role.roleKey === 'string' ? role.roleKey.trim() : '';
    if (roleKey.length === 0 || dept.length === 0 || seen.has(roleKey)) continue;
    seen.add(roleKey);
    result.push({
      roleKey,
      dept,
      cli: role.cli,
      rank: role.rank,
      aliases: deriveAliases(dept, role.rank),
    });
  }
  return result;
}

/**
 * 입력창 커서 바로 앞의 `@<검색어>` 토큰을 감지해 일치 후보와 치환 범위를 반환한다.
 * - 이메일 주소(`a@b.com`)처럼 `@` 앞이 영숫자·`.`·`_`·`%`·`+`·`-`인 경우는 무시한다.
 * - `@` 뒤 검색어에 공백이 끼거나 일치 후보가 없으면 `null`.
 */
export function detectActiveMention(
  text: string,
  cursorPos: number,
  candidates: readonly DeptMentionCandidate[],
): ActiveMention | null {
  const pos = Math.max(0, Math.min(text.length, Math.trunc(cursorPos)));
  const before = text.slice(0, pos);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0) {
    const prev = before.charAt(at - 1);
    if (/[A-Za-z0-9._%+-]/.test(prev)) return null;
  }
  const token = before.slice(at + 1);
  if (/\s/.test(token)) return null;

  const query = token.toLowerCase();
  const matched = candidates
    .map((candidate, index) => {
      const aliases = aliasListOf(candidate).map((a) => a.toLowerCase());
      const exact = aliases.some((a) => a === query);
      const prefix = aliases.some((a) => a.startsWith(query));
      return { candidate, index, exact, prefix };
    })
    .filter((m) => m.prefix)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || a.index - b.index)
    .map((m) => m.candidate);

  if (matched.length === 0) return null;
  return { query: token, range: { start: at, end: pos }, candidates: matched };
}

/**
 * 감지된 범위를 `@<부서명> `으로 치환하고 새 커서 위치를 반환한다.
 * 뒤쪽에 이미 공백이 있으면 공백을 중복 삽입하지 않는다.
 */
export function applyMentionCandidate(
  text: string,
  range: MentionRange,
  candidate: DeptMentionCandidate,
): AppliedMention {
  const start = Math.max(0, Math.min(text.length, range.start));
  const end = Math.max(start, Math.min(text.length, range.end));
  const head = text.slice(0, start);
  let tail = text.slice(end);
  if (tail.startsWith(' ')) tail = tail.slice(1);
  const insertion = `@${candidate.dept} `;
  return { text: `${head}${insertion}${tail}`, cursor: head.length + insertion.length };
}

/**
 * 선두 `@<부서명 또는 별칭> <본문>`을 파싱해 `{ candidate, body }`를 반환한다.
 * 본문이 비어 있거나 일치 부서가 없으면 `null`.
 *
 * **주의:** 오직 `origin === 'user'` 경로 전용이다. AI 출력 텍스트에는 절대 적용하지 않는다(`DEC-465`).
 */
export function parseUserDeptMention(
  text: string,
  candidates: readonly DeptMentionCandidate[],
): ParsedUserDeptMention | null {
  const withoutLeading = text.replace(/^\s+/, '');
  if (!withoutLeading.startsWith('@')) return null;
  const rest = withoutLeading.slice(1);
  const lowerRest = rest.toLowerCase();

  let best: { readonly candidate: DeptMentionCandidate; readonly aliasLength: number } | null = null;
  for (const candidate of candidates) {
    for (const alias of aliasListOf(candidate)) {
      const trimmed = alias.trim();
      if (trimmed.length === 0) continue;
      if (!lowerRest.startsWith(trimmed.toLowerCase())) continue;
      const next = rest.charAt(trimmed.length);
      // 별칭 뒤에는 공백 또는 끝이어야 한다('@보안팀' 은 '보안' 별칭과 경계가 맞도록 '보안팀' 별칭이 먼저 일치).
      if (next.length > 0 && !/\s/.test(next)) continue;
      if (best === null || trimmed.length > best.aliasLength) {
        best = { candidate, aliasLength: trimmed.length };
      }
    }
  }
  if (best === null) return null;

  const body = rest.slice(best.aliasLength).trim();
  if (body.length === 0) return null;
  return { candidate: best.candidate, body };
}
