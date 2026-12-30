/**
 * 디자인·전문 용어 실시간 도우미 (Design Lexicon) 제로토큰(`< 1ms`) 순수 키워드 매처 엔진.
 *
 * 7대 오탐 방지 가드:
 * - G1: 코드 펜스(``` / ~~~) · 인라인 코드(`...`) 동일 길이 공백 마스킹
 * - G2: URL(http/https/file) · Windows/POSIX 경로 · 확장자 파일명 동일 길이 공백 마스킹
 * - G3: ±24자 문맥 버그/장애 부정어(-3) vs 제작 긍정어(+2) 점수 필터
 * - G4: 영문 ASCII 토큰 앞뒤 `[A-Za-z0-9_-]` 비결합 경계 + 한국어 1음절 엄격 선행 경계
 * - G5: `dismissed` 카테고리 및 `'__ALL_DISMISSED__'` 감시
 * - G6: 카테고리당 최고 점수 1건 대표 선정 + 커서 근접도·특이도·문맥 점수로 최대 3칩 반환
 * - G7: `intentMode === 'strict'` 카테고리(문서·인증/결제 등) 전용 Strict Intent Guard
 */
import type {
  DesignLexiconPackId,
  LexiconCategoryDef,
  LexiconCategoryId,
  LexiconMatch,
  LexiconPackCatalogChunk,
  LexiconTerm,
} from './types';

export const DISMISSED_ALL_SENTINEL = '__ALL_DISMISSED__' as const;

export type LexiconDismissedKey = LexiconCategoryId | typeof DISMISSED_ALL_SENTINEL;

export interface CompiledCategoryEntry {
  readonly category: LexiconCategoryDef;
  readonly triggersKo: readonly string[];
  readonly triggersEn: readonly string[];
  readonly negativePrefixes: readonly string[];
}

export interface CompiledLexiconIndex {
  readonly packIds: readonly DesignLexiconPackId[];
  readonly categories: readonly CompiledCategoryEntry[];
  readonly categoryById: ReadonlyMap<LexiconCategoryId, LexiconCategoryDef>;
  readonly termsByCategory: ReadonlyMap<LexiconCategoryId, readonly LexiconTerm[]>;
  readonly termById: ReadonlyMap<string, LexiconTerm>;
}

const MAX_FULL_SCAN_LENGTH = 4000;
const WINDOW_BEFORE_CURSOR = 1200;
const WINDOW_AFTER_CURSOR = 400;
const MAX_MATCH_CHIPS = 3;
const G3_WINDOW_RADIUS = 24;
const G7_WINDOW_RADIUS = 28;

// G1: 코드 펜스 및 인라인 코드
const FENCE_BACKTICK_RE = /```[\s\S]*?(?:```|$)/g;
const FENCE_TILDE_RE = /~~~[\s\S]*?(?:~~~|$)/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;

// G2: URL · 파일 경로 · 파일명 (`UI/UX`, `HP/MP`, `2FA/TOTP` 오마스킹 방지)
const URL_RE = /(?:https?|file):\/\/\S+/gi;
const WIN_PATH_RE = /[A-Za-z]:\\[^\s]+/g;
const POSIX_ANCHORED_PATH_RE = /(?:^|(?<=\s))(?:\.\.?\/|\/|~\/)[\w./-]+/g;
const POSIX_MULTI_SLASH_PATH_RE = /(?:^|(?<=\s))[\w.-]+(?:\/[\w.-]+){2,}/g;
const REL_FILE_PATH_RE =
  /(?:^|(?<=\s))[\w.-]+\/[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|css|scss|less|html?|json|ya?ml|md|mdx|png|jpe?g|webp|svg|gif|mp3|wav|ogg|glb|gltf|py|rs|go|java|kt|sh|ps1|sql|env|lock)(?=$|[\s.,!?;:()[\]{}<>~/"'·\-+])/gi;
const FILENAME_RE =
  /(?<![A-Za-z0-9_-])[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|css|scss|less|html?|json|ya?ml|md|mdx|png|jpe?g|webp|svg|gif|mp3|wav|ogg|glb|gltf|py|rs|go|java|kt|sh|ps1|sql|env|lock)(?![A-Za-z0-9_-])/gi;

// 한국어 선행 허용 수식 접두어(2음절 이상 한국어 트리거 앞 복합어 허용)
const ALLOWED_KO_PREFIXES: readonly string[] = [
  '대시보드',
  '프로필',
  '관리자',
  '사용자',
  '모바일',
  '태블릿',
  '사이드',
  '인게임',
  '페이지',
  '리스트',
  '메인',
  '상단',
  '하단',
  '화면',
  '카드',
  '버튼',
  '전체',
  '게임',
  '결제',
  '로그인',
  '입력',
  '검색',
  '우측',
  '좌측',
  '중앙',
  '알림',
  '대기',
  '설정',
  '목록',
  '상품',
  '상세',
  '데이터',
  '차트',
  '계정',
  '앱',
  '웹',
  '새',
];

// 한국어 어간 뒤 허용되는 복합 명사 꼬리(치환 범위에 포함)
const KO_COMPOUND_TAILS =
  '애니메이션|컴포넌트|레이아웃|효과음|스타일|그래프|화면|영역|효과|모션|느낌|컨셉|박스|차트|구조|방식|흐름|재질|질감|UI|UX|창|바|표|음';

// 순수 조사 19종(긴 조사 우선: `particle`로 분리 및 `inserter` 보정 대상)
const KO_PURE_PARTICLES =
  '에서|으로|처럼|같이|부터|까지|을|를|이|가|은|는|에|로|와|과|도|만|의';

// 비치환 후행 어미/보조사(매칭은 허용하되 `particle`은 빈 문자열, `tokenEnd = stemEnd`)
const KO_NON_PARTICLE_TAILS =
  '이랑|이나|하고|라도|마저|조차|밖에|랑|나|중|하(?:는|고|면|서|게|지)?|해(?:서|야|줘)?|되(?:는|고|면|서)?|돼(?:서|야)?';

const DELIMITER_LOOKAHEAD = '(?=$|[\\s.,!?;:()\\[\\]{}<>~/"\'·\\-+])';

/**
 * 한국어 어간 뒤 접미 패턴:
 * - group 1: 복합 명사 꼬리(선택)
 * - group 2: 순수 조사 19종(선택)
 * - group 3: 비치환 후행 어미/보조사(선택)
 */
const KO_SUFFIX_RE = new RegExp(
  `^(${KO_COMPOUND_TAILS})?(?:(${KO_PURE_PARTICLES})|(${KO_NON_PARTICLE_TAILS}))?${DELIMITER_LOOKAHEAD}`,
);

/** 영문 ASCII 토큰 뒤에도 한국어 복합어/조사가 자연스럽게 붙을 수 있다(예: `HUD를`, `modal창을`). */
const EN_TRAILING_KO_RE = new RegExp(
  `^(${KO_COMPOUND_TAILS})?(?:(${KO_PURE_PARTICLES}))?${DELIMITER_LOOKAHEAD}`,
);

// G3 부정어(버그·장애·오류 문맥: -3점)
const G3_NEG_KO: readonly string[] = [
  '안돼',
  '안됨',
  '안 돼',
  '안 되',
  '안나와',
  '안 나와',
  '에러',
  '오류',
  '버그',
  '고장',
  '깨짐',
  '깨져',
  '무한',
  '멈춤',
  '먹통',
  '크래시',
  '실패',
  '만료',
  '거부',
  '차단됨',
  '끊김',
  '고쳐',
  '수정해',
  '디버깅',
  '원인',
  '재현',
  '로그',
];

const G3_NEG_ASCII_RE =
  /(?<![A-Za-z0-9_-])(?:fix|bug|debug|error|crash|stuck|infinite|broken|failed|denied|401|403|500)(?![A-Za-z0-9_-])/gi;

// G3 긍정어(제작·설계·개선 문맥: +2점)
const G3_POS_KO: readonly string[] = [
  '만들어',
  '바꿔',
  '추천',
  '종류',
  '느낌',
  '예쁘게',
  '세련',
  '고급',
  '리디자인',
  '디자인',
  '스타일',
  '시안',
  '개선',
  '모션',
  '효과',
  '어떤',
  '설계',
  '기획',
  '도입',
];

const G3_POS_ASCII_RE = /(?<![A-Za-z0-9_-])(?:ui|ux)(?![A-Za-z0-9_-])/gi;

// G7 Strict Intent Guard 설계·기획 의도어(좌우 ±28자 내 최소 1개 필수)
const G7_INTENT_KO_MULTI: readonly string[] = [
  '비교표',
  '레이아웃',
  '템플릿',
  '플로우',
  '디자인',
  '만들어',
  '설계',
  '기획',
  '방식',
  '화면',
  '추천',
  '도입',
  '구조',
  '흐름',
  '양식',
  '포맷',
  '구성',
  '패턴',
  '종류',
  '시안',
  '말투',
  '작성',
  '카피',
];

// 1음절 G7 의도어(`표`, `톤`)는 `전표`/`대표` 등 오탐 방지를 위해 단독 경계 요구
const G7_INTENT_KO_SINGLE_RE =
  /(?:^|[\s.,!?;:()[\]{}<>~/"'·\-+])(?:표|톤)(?=$|[\s.,!?;:()[\]{}<>~/"'·\-+]|으로|에서|을|를|이|가|은|는|에|로|도|만|의|와|과)/g;

const G7_INTENT_ASCII_RE = /(?<![A-Za-z0-9_-])(?:ui|ux)(?![A-Za-z0-9_-])/gi;

function isAsciiWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 45 // -
  );
}

function isHangulChar(code: number): boolean {
  return (
    (code >= 0xac00 && code <= 0xd7a3) || // 완성형 한글
    (code >= 0x3131 && code <= 0x318e) // 자모
  );
}

function isDelimiterBefore(ch: string): boolean {
  return /[\s.,!?;:()[\]{}<>~/"'·\-+]/.test(ch);
}

function replaceWithSpaces(match: string): string {
  return ' '.repeat(match.length);
}

/**
 * G1(코드펜스·인라인코드) + G2(URL·Windows/POSIX 경로·파일명) 구간을
 * 동일 길이의 공백으로 치환해 원본 문자 인덱스를 100% 보존한다.
 */
export function maskNonProseSpans(text: string): string {
  if (!text) return text;
  let masked = text;
  // G1: 코드 펜스 -> 인라인 코드 순으로 마스킹
  masked = masked.replace(FENCE_BACKTICK_RE, replaceWithSpaces);
  masked = masked.replace(FENCE_TILDE_RE, replaceWithSpaces);
  masked = masked.replace(INLINE_CODE_RE, replaceWithSpaces);
  // G2: URL · 경로 · 파일명 마스킹
  masked = masked.replace(URL_RE, replaceWithSpaces);
  masked = masked.replace(WIN_PATH_RE, replaceWithSpaces);
  masked = masked.replace(POSIX_ANCHORED_PATH_RE, replaceWithSpaces);
  masked = masked.replace(POSIX_MULTI_SLASH_PATH_RE, replaceWithSpaces);
  masked = masked.replace(REL_FILE_PATH_RE, replaceWithSpaces);
  masked = masked.replace(FILENAME_RE, replaceWithSpaces);
  return masked;
}

/**
 * 활성 팩 사전 청크 배열을 매칭 전용 불변 인덱스로 컴파일한다.
 * 꺼진 팩은 아예 포함되지 않으므로 매칭 스캔 비용이 0이 된다.
 */
export function compileLexiconIndex(
  chunks: readonly LexiconPackCatalogChunk[],
): CompiledLexiconIndex {
  const packIds: DesignLexiconPackId[] = [];
  const categories: CompiledCategoryEntry[] = [];
  const categoryById = new Map<LexiconCategoryId, LexiconCategoryDef>();
  const termsByCategory = new Map<LexiconCategoryId, LexiconTerm[]>();
  const termById = new Map<string, LexiconTerm>();

  for (const chunk of chunks) {
    if (!packIds.includes(chunk.packId)) {
      packIds.push(chunk.packId);
    }

    for (const cat of chunk.categories) {
      if (categoryById.has(cat.id)) continue;
      categoryById.set(cat.id, cat);

      const triggersKo = Array.from(
        new Set(cat.triggersKo.map((t) => t.trim()).filter((t) => t.length > 0)),
      ).sort((a, b) => b.length - a.length);

      const triggersEn = Array.from(
        new Set(cat.triggersEn.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0)),
      ).sort((a, b) => b.length - a.length);

      const negativePrefixes = Array.from(
        new Set((cat.negativePrefixes ?? []).map((p) => p.trim()).filter((p) => p.length > 0)),
      );

      categories.push({
        category: cat,
        triggersKo,
        triggersEn,
        negativePrefixes,
      });
    }

    for (const term of chunk.terms) {
      let bucket = termsByCategory.get(term.categoryId);
      if (!bucket) {
        bucket = [];
        termsByCategory.set(term.categoryId, bucket);
      }
      bucket.push(term);
      termById.set(term.id, term);
    }
  }

  return {
    packIds,
    categories,
    categoryById,
    termsByCategory,
    termById,
  };
}

function checkKoreanPrefixBoundary(
  masked: string,
  matchStart: number,
  trigger: string,
  negativePrefixes: readonly string[],
): boolean {
  if (matchStart === 0) return true;

  // negativePrefixes 명시 차단(예: `다운로딩`, `업로딩`, `리로딩`)
  for (const neg of negativePrefixes) {
    if (matchStart >= neg.length && masked.slice(matchStart - neg.length, matchStart) === neg) {
      return false;
    }
  }

  const prevChar = masked[matchStart - 1];
  if (prevChar === undefined) return true;
  if (isDelimiterBefore(prevChar)) return true;

  // 1음절 한국어 트리거(예: `탭`, `폼`)는 공백/문장부호 직후 단독 선행 경계만 허용
  if (trigger.length < 2) {
    return false;
  }

  // 앞 문자가 영숫자인 경우(예: `UI로딩`, `3D재질`) 허용
  const prevCode = prevChar.charCodeAt(0);
  if (!isHangulChar(prevCode)) {
    return true;
  }

  // 앞 문자가 한글인 경우 허용 수식 접두어(`메인`, `화면`, `상단` 등)만 통과
  for (const prefix of ALLOWED_KO_PREFIXES) {
    if (
      matchStart >= prefix.length &&
      masked.slice(matchStart - prefix.length, matchStart) === prefix
    ) {
      const beforePrefixIdx = matchStart - prefix.length - 1;
      if (beforePrefixIdx < 0) return true;
      const beforePrefix = masked[beforePrefixIdx];
      if (beforePrefix !== undefined && !isHangulChar(beforePrefix.charCodeAt(0))) {
        return true;
      }
    }
  }

  return false;
}

function countPatternMatches(text: string, re: RegExp): number {
  re.lastIndex = 0;
  let count = 0;
  while (re.exec(text) !== null) {
    count += 1;
  }
  return count;
}

function countDistinctTokens(text: string, tokens: readonly string[]): number {
  let count = 0;
  for (const token of tokens) {
    if (text.includes(token)) {
      count += 1;
    }
  }
  return count;
}

interface ContextEvaluation {
  readonly passed: boolean;
  readonly contextScore: number;
}

function evaluateContextGuards(
  masked: string,
  stemStart: number,
  tokenEnd: number,
  intentMode: LexiconCategoryDef['intentMode'],
): ContextEvaluation {
  const g3Left = masked.slice(Math.max(0, stemStart - G3_WINDOW_RADIUS), stemStart);
  const g3Right = masked.slice(tokenEnd, Math.min(masked.length, tokenEnd + G3_WINDOW_RADIUS));
  const g3Surrounding = `${g3Left} ${g3Right}`;

  const negCount =
    countDistinctTokens(g3Surrounding, G3_NEG_KO) +
    countPatternMatches(g3Surrounding, G3_NEG_ASCII_RE);
  const posCount =
    countDistinctTokens(g3Surrounding, G3_POS_KO) +
    countPatternMatches(g3Surrounding, G3_POS_ASCII_RE);

  if (intentMode === 'strict') {
    // G7 Strict Intent Guard: 부정어 0건 AND 좌우 ±28자 내 설계·기획 의도어 최소 1개
    if (negCount > 0) {
      return { passed: false, contextScore: 0 };
    }
    const g7Left = masked.slice(Math.max(0, stemStart - G7_WINDOW_RADIUS), stemStart);
    const g7Right = masked.slice(tokenEnd, Math.min(masked.length, tokenEnd + G7_WINDOW_RADIUS));
    const g7Surrounding = `${g7Left} ${g7Right}`;

    const intentCount =
      countDistinctTokens(g7Surrounding, G7_INTENT_KO_MULTI) +
      countPatternMatches(g7Surrounding, G7_INTENT_KO_SINGLE_RE) +
      countPatternMatches(g7Surrounding, G7_INTENT_ASCII_RE);

    if (intentCount < 1) {
      return { passed: false, contextScore: 0 };
    }
    return {
      passed: true,
      contextScore: Math.min(14, intentCount * 4 + posCount * 2),
    };
  }

  // G3 Standard 모드: base(2) + pos(*2) - neg(*3) <= 0 이면 차단
  const net = 2 + posCount * 2 - negCount * 3;
  if (net <= 0) {
    return { passed: false, contextScore: 0 };
  }
  return {
    passed: true,
    contextScore: Math.min(12, net * 2),
  };
}

function computeDistance(cursor: number, start: number, end: number): number {
  if (cursor < start) return start - cursor;
  if (cursor > end) return cursor - end;
  return 0;
}

function computeMatchScore(
  cursor: number,
  stemStart: number,
  tokenEnd: number,
  triggerLen: number,
  specificityBonus: number,
  contextScore: number,
): number {
  const dist = computeDistance(cursor, stemStart, tokenEnd);
  const proximityScore = 100 / (1 + dist / 40);
  const lengthBonus = Math.min(8, triggerLen * 1.5);
  return Number((proximityScore + specificityBonus + lengthBonus + contextScore).toFixed(2));
}

interface CandidateMatch {
  readonly match: LexiconMatch;
  readonly dist: number;
}

/**
 * 현재 입력 텍스트와 커서 위치를 기준으로 활성 팩에서 최대 3개의 추천 용어 카테고리를 감지한다.
 * - 순수 동기 함수(`< 1ms`), AI 토큰·네트워크·DOM 비의존.
 */
export function detectDesignLexiconMatches(
  text: string,
  cursor: number,
  index: CompiledLexiconIndex,
  dismissed?: ReadonlySet<LexiconDismissedKey>,
): readonly LexiconMatch[] {
  if (!text || index.categories.length === 0) return [];
  if (text.trimStart().startsWith('/')) return [];
  if (dismissed?.has(DISMISSED_ALL_SENTINEL)) return [];

  const safeCursor = Math.max(
    0,
    Math.min(text.length, Number.isFinite(cursor) ? Math.floor(cursor) : text.length),
  );

  let windowStart = 0;
  let windowEnd = text.length;
  if (text.length > MAX_FULL_SCAN_LENGTH) {
    windowStart = Math.max(0, safeCursor - WINDOW_BEFORE_CURSOR);
    windowEnd = Math.min(text.length, safeCursor + WINDOW_AFTER_CURSOR);
  }

  const sliceText = windowStart === 0 && windowEnd === text.length
    ? text
    : text.slice(windowStart, windowEnd);
  const masked = maskNonProseSpans(sliceText);
  const maskedLower = masked.toLowerCase();
  const localCursor = safeCursor - windowStart;

  const bestPerCategory: CandidateMatch[] = [];

  for (const entry of index.categories) {
    const { category, triggersKo, triggersEn, negativePrefixes } = entry;
    if (dismissed?.has(category.id)) continue;

    const specificityBonus = category.specificityBonus ?? 10;
    let best: CandidateMatch | null = null;

    const considerCandidate = (
      localStemStart: number,
      localStemEnd: number,
      localTokenEnd: number,
      particle: string,
      triggerLen: number,
    ): void => {
      const ctx = evaluateContextGuards(
        masked,
        localStemStart,
        localTokenEnd,
        category.intentMode,
      );
      if (!ctx.passed) return;

      const score = computeMatchScore(
        localCursor,
        localStemStart,
        localTokenEnd,
        triggerLen,
        specificityBonus,
        ctx.contextScore,
      );
      const dist = computeDistance(localCursor, localStemStart, localTokenEnd);

      const absStemStart = windowStart + localStemStart;
      const absStemEnd = windowStart + localStemEnd;
      const absTokenEnd = windowStart + localTokenEnd;

      if (
        best === null ||
        score > best.match.score ||
        (score === best.match.score && dist < best.dist)
      ) {
        best = {
          dist,
          match: {
            packId: category.packId,
            categoryId: category.id,
            categoryLabel: category.labelKo,
            matchedText: text.slice(absStemStart, absTokenEnd),
            stemStart: absStemStart,
            stemEnd: absStemEnd,
            tokenEnd: absTokenEnd,
            particle,
            score,
          },
        };
      }
    };

    // 1. 한국어 트리거 스캔
    for (const trigger of triggersKo) {
      let searchFrom = 0;
      while (searchFrom < masked.length) {
        const idx = masked.indexOf(trigger, searchFrom);
        if (idx === -1) break;
        searchFrom = idx + 1;

        if (!checkKoreanPrefixBoundary(masked, idx, trigger, negativePrefixes)) {
          continue;
        }

        const afterTrigger = masked.slice(idx + trigger.length);
        const suffixMatch = KO_SUFFIX_RE.exec(afterTrigger);
        if (suffixMatch === null) continue;

        const compoundTail = suffixMatch[1] ?? '';
        const pureParticle = suffixMatch[2] ?? '';
        const localStemEnd = idx + trigger.length + compoundTail.length;
        const localTokenEnd = localStemEnd + pureParticle.length;

        considerCandidate(idx, localStemEnd, localTokenEnd, pureParticle, trigger.length);
      }
    }

    // 2. 영문 ASCII 트리거 스캔 (G4 비결합 경계 강제)
    for (const trigger of triggersEn) {
      let searchFrom = 0;
      while (searchFrom < maskedLower.length) {
        const idx = maskedLower.indexOf(trigger, searchFrom);
        if (idx === -1) break;
        searchFrom = idx + 1;

        const endIdx = idx + trigger.length;
        if (idx > 0) {
          const prevCode = maskedLower.charCodeAt(idx - 1);
          if (isAsciiWordChar(prevCode)) continue;
        }
        if (endIdx < maskedLower.length) {
          const nextCode = maskedLower.charCodeAt(endIdx);
          if (isAsciiWordChar(nextCode)) continue;
        }

        // 영문 토큰 직후 한글 조사·복합어(`HUD를`, `modal창을`)가 붙으면 자연스럽게 분리
        let localStemEnd = endIdx;
        let localTokenEnd = endIdx;
        let pureParticle = '';
        if (endIdx < masked.length) {
          const nextCh = masked[endIdx];
          if (nextCh !== undefined && isHangulChar(nextCh.charCodeAt(0))) {
            const koMatch = EN_TRAILING_KO_RE.exec(masked.slice(endIdx));
            if (koMatch === null) continue;
            const compoundTail = koMatch[1] ?? '';
            pureParticle = koMatch[2] ?? '';
            localStemEnd = endIdx + compoundTail.length;
            localTokenEnd = localStemEnd + pureParticle.length;
          }
        }

        considerCandidate(idx, localStemEnd, localTokenEnd, pureParticle, trigger.length);
      }
    }

    if (best !== null) {
      bestPerCategory.push(best);
    }
  }

  // G6: 점수 내림차순 -> 커서 근접도 -> 최근 위치 우선, 최대 3칩 반환
  bestPerCategory.sort((a, b) => {
    if (b.match.score !== a.match.score) return b.match.score - a.match.score;
    if (a.dist !== b.dist) return a.dist - b.dist;
    return b.match.stemStart - a.match.stemStart;
  });

  return bestPerCategory.slice(0, MAX_MATCH_CHIPS).map((item) => item.match);
}
