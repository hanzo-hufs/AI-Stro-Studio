/**
 * AI 커스텀 테마 보안 새니타이저 & 권한별 적용 범위 강제기 (순수 TS · DOM/IPC 비의존).
 * - 1안 토큰: 화이트리스트 키·값 검증·주입 문자 차단·160자 상한
 * - 2안 CSS: 주석 제거 후 위험 at-rule/함수/프로토콜/태그를 규칙 단위로 차단
 * - 권한 범위: full-access만 global 허용, 그 외 global 요청은 project로 강등
 */
import {
  ALLOWED_THEME_COLOR_KEYS,
  ALLOWED_TOKEN_KEYS,
  type AllowedTokenKey,
  type BaseThemeName,
  type CustomThemeEnabledTiers,
  type CustomThemeLayout,
  type CustomThemePack,
  type CustomThemeScope,
  type CustomThemeTokens,
  type PermissionModeLike,
  type ThemeChatStyle,
  type ThemeDensity,
  type ThemeOfficeBackdrop,
  type ThemeRailStyle,
  type ThemeSidebarPosition,
} from './types';
import { sanitizeThemeBackgrounds } from './backgrounds';

export const TOKEN_VALUE_MAX_LENGTH = 160;
export const CUSTOM_CSS_MAX_BYTES = 16 * 1024;

export const SCOPE_DOWNGRADE_REASON =
  '전체 권한(full-access) 미만에서는 현재 프로젝트에만 커스텀 테마를 적용할 수 있습니다.';

const COLOR_KEY_SET: ReadonlySet<string> = new Set(ALLOWED_THEME_COLOR_KEYS);
const TOKEN_KEY_SET: ReadonlySet<string> = new Set(ALLOWED_TOKEN_KEYS);

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_FN_RE = /^(?:rgb|rgba|hsl|hsla)\([^()]*\)$/;
const LENGTH_RE = /^\d+(?:\.\d+)?(?:px|rem|em|pt)$/;
const LINE_HEIGHT_RE = /^\d+(?:\.\d+)?$/;
const RADIUS_RE = /^(?:\d+(?:\.\d+)?(?:px|rem|em|%)|999px)$/;

const FORBIDDEN_TOKEN_VALUE_RE = /[;\u0000-\u001F\u007F-\u009F{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|<\/style/i;

const DENSITIES: readonly ThemeDensity[] = ['compact', 'comfortable', 'spacious'];
const SIDEBAR_POSITIONS: readonly ThemeSidebarPosition[] = ['left', 'right'];
const CHAT_STYLES: readonly ThemeChatStyle[] = ['clean', 'bubble', 'card', 'terminal'];
const RAIL_STYLES: readonly ThemeRailStyle[] = ['icons', 'pill', 'minimal'];
const OFFICE_BACKDROPS: readonly ThemeOfficeBackdrop[] = ['default', 'ambient', 'glass', 'minimal'];
const BASE_THEMES: readonly BaseThemeName[] = ['nocturne', 'paper'];

export interface ScopeResolution {
  readonly allowed: boolean;
  readonly effectiveScope: CustomThemeScope;
  readonly downgraded: boolean;
  readonly reason?: string;
}

/** 권한 모드와 요청 범위를 대조해 실제 적용 범위를 결정한다. */
export function resolveAllowedThemeScope(
  permissionMode: PermissionModeLike,
  requestedScope: CustomThemeScope,
): ScopeResolution {
  if (permissionMode === 'full-access') {
    return { allowed: true, effectiveScope: requestedScope, downgraded: false };
  }
  if (requestedScope === 'global') {
    return { allowed: false, effectiveScope: 'project', downgraded: true, reason: SCOPE_DOWNGRADE_REASON };
  }
  return { allowed: true, effectiveScope: 'project', downgraded: false };
}

function isValidTokenValue(key: AllowedTokenKey, value: string): boolean {
  if (COLOR_KEY_SET.has(key)) return HEX_RE.test(value) || COLOR_FN_RE.test(value);
  if (key === '--fs-body' || key === '--fs-lg') return LENGTH_RE.test(value);
  if (key === '--lh-body') return LINE_HEIGHT_RE.test(value);
  if (key === '--radius-sm' || key === '--radius-md' || key === '--radius-lg' || key === '--radius-pill') {
    return RADIUS_RE.test(value);
  }
  if (key === '--stage-shadow') return /^[\w#%.,()\s-]+$/.test(value);
  // --font-ui / --font-mono
  return /^[\w\s,'"().-]+$/.test(value);
}

export interface TokenSanitizeResult {
  readonly tokens: CustomThemeTokens;
  readonly warnings: string[];
}

/** 화이트리스트 토큰만 유효값으로 통과시키고, 위반 항목은 드롭하며 경고를 남긴다. */
export function sanitizeTokenMap(raw: unknown): TokenSanitizeResult {
  const warnings: string[] = [];
  const tokens: Record<string, string> = {};
  if (raw === undefined || raw === null) return { tokens, warnings };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push('토큰 맵 형식이 아닙니다.');
    return { tokens, warnings };
  }
  for (const [key, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    if (!TOKEN_KEY_SET.has(key)) {
      warnings.push(`허용되지 않은 토큰 키를 무시했습니다: ${key}`);
      continue;
    }
    if (typeof rawValue !== 'string') {
      warnings.push(`토큰 값이 문자열이 아닙니다: ${key}`);
      continue;
    }
    const value = rawValue.trim();
    if (value === '' || value.length > TOKEN_VALUE_MAX_LENGTH) {
      warnings.push(`토큰 값 길이 제한(1~${TOKEN_VALUE_MAX_LENGTH}자) 위반: ${key}`);
      continue;
    }
    if (FORBIDDEN_TOKEN_VALUE_RE.test(value)) {
      warnings.push(`토큰 값에 위험 문자가 포함되어 차단했습니다: ${key}`);
      continue;
    }
    if (!isValidTokenValue(key as AllowedTokenKey, value)) {
      warnings.push(`토큰 값 형식이 올바르지 않습니다: ${key}`);
      continue;
    }
    tokens[key] = value;
  }
  return { tokens, warnings };
}

interface CssBlockPattern {
  readonly label: string;
  readonly re: RegExp;
}

const CSS_BLOCKED_PATTERNS: readonly CssBlockPattern[] = [
  { label: '@import', re: /@import\b/i },
  { label: '@charset', re: /@charset\b/i },
  { label: '@namespace', re: /@namespace\b/i },
  { label: 'url()', re: /\burl\s*\(/i },
  { label: 'image-set()', re: /(?:-webkit-)?image-set\s*\(/i },
  { label: 'src()', re: /\bsrc\s*\(/i },
  { label: 'expression()', re: /\bexpression\s*\(/i },
  { label: 'behavior:', re: /\bbehavior\s*:/i },
  { label: '-moz-binding', re: /-moz-binding/i },
  { label: 'javascript:', re: /javascript\s*:/i },
  { label: 'vbscript:', re: /vbscript\s*:/i },
  { label: '<script', re: /<\s*script/i },
  { label: '</style', re: /<\s*\/\s*style/i },
  { label: '<link', re: /<\s*link/i },
  { label: 'CSS 이스케이프(\\\\)', re: /\\/ },
];

export interface CustomCssSanitizeResult {
  readonly css: string;
  readonly blockedReasons: string[];
}

/** 필수 구성 요소·안전 제어 숨김/무력화 규칙 차단 사유(고정 문구). */
export const ESSENTIAL_GUARD_BLOCK_REASON = '필수 구성 요소 또는 안전 제어 숨김/무력화 차단';

// 광역 선택자: `*`, `html`, `body`, `#root`, `.app-shell` (속성 선택자 내부는 제외하고 판정)
const BROAD_SELECTOR_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s>+~,])\*(?=$|[\s>+~,.:#[])/,
  /(?:^|[\s>+~,])(?:html|body)(?=$|[\s>+~,.:#[])/i,
  /#root(?=$|[\s>+~,.:#[])/i,
  /\.app-shell(?=$|[\s>+~,.:#[])/i,
];

// 필수 구성 요소·안전 제어 대상 선택자 키워드
const PROTECTED_SELECTOR_KEYWORDS: readonly string[] = [
  'data-essential-ui',
  'data-theme-safety-guard',
  'estop',
  'approval',
  'confirm',
  'project-rail',
  'sidebar',
  'composer',
  'titlebar',
  'settings',
  'office',
  'work-tree',
  'inspector',
  'theme-emergency-reset',
  'modal',
  'dialog',
  'button',
  'input',
  'textarea',
  'form',
  'nav',
  'main',
  'aside',
];

// 숨김·축소·클릭 차단·클릭재킹 선언 패턴 (필수 UI·광역 선택자 대상)
const ESSENTIAL_HARM_PATTERNS: readonly RegExp[] = [
  /display\s*:\s*none\b/i,
  /visibility\s*:\s*(?:hidden|collapse)\b/i,
  /pointer-events\s*:\s*none\b/i,
  /(?:^|[;\s{])(?:min-|max-)?(?:width|height)\s*:\s*0(?:px|%|rem|em|vw|vh)?(?:\s|;|!|$)/i,
  /(?:^|[;\s{])position\s*:/i,
  /(?:^|[;\s{])(?:inset|inset-block|inset-inline|inset-block-start|inset-block-end|inset-inline-start|inset-inline-end)\s*:/i,
  /(?:^|[;\s{])transform\s*:/i,
  /(?:^|[;\s{])filter\s*:/i,
  /(?:^|[;\s{])clip-path\s*:/i,
  /(?:^|[;\s{])z-index\s*:/i,
];

const OPACITY_DECL_RE = /(?:^|[;\s{])opacity\s*:\s*([^;!}]+)/gi;
const ACTIVE_SCOPE_PREFIX_RE = /^\[data-custom-theme\s*=\s*(?:"active"|'active'|active)\]\s*(?:[>+~]\s*|\s+)(?=\S)/i;
const FUNCTIONAL_PSEUDO_RE = /:(is|where|not|has)\s*\(/gi;

/** 따옴표·괄호 깊이를 존중해 선택자 목록을 최상위 구분자(예: `,`)로 분리한다. */
function splitByTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === sep && parenDepth === 0 && bracketDepth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

/** 괄호·대괄호·따옴표 밖의 결합자(공백, `>`, `+`, `~`)로 복합 선택자를 세그먼트 배열로 나눈다. */
function splitCompoundSegments(selector: string): string[] {
  const out: string[] = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;
  let buf = '';
  const flush = () => {
    const trimmed = buf.trim();
    if (trimmed !== '') out.push(trimmed);
    buf = '';
  };
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (quote !== null) {
      buf += ch;
      if (ch === '\\' && i + 1 < selector.length) {
        i += 1;
        buf += selector[i]!;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      buf += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      buf += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      buf += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      buf += ch;
    } else if (parenDepth === 0 && bracketDepth === 0 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '>' || ch === '+' || ch === '~')) {
      flush();
    } else {
      buf += ch;
    }
  }
  flush();
  return out;
}

/** `:is(...)`/`:where(...)`/`:not(...)`/`:has(...)`의 최상위 괄호 인자를 추출한다. */
function extractFunctionalPseudos(segment: string): Array<{ readonly name: string; readonly arg: string }> {
  const results: Array<{ readonly name: string; readonly arg: string }> = [];
  FUNCTIONAL_PSEUDO_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FUNCTIONAL_PSEUDO_RE.exec(segment)) !== null) {
    const name = (match[1] ?? '').toLowerCase();
    const openIdx = match.index + match[0].length - 1;
    let depth = 1;
    let quote: '"' | "'" | null = null;
    let i = openIdx + 1;
    while (i < segment.length && depth > 0) {
      const ch = segment[i]!;
      if (quote !== null) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      i += 1;
    }
    const arg = segment.slice(openIdx + 1, depth === 0 ? i - 1 : segment.length).trim();
    results.push({ name, arg });
    FUNCTIONAL_PSEUDO_RE.lastIndex = i;
  }
  return results;
}

/** 세그먼트에서 대괄호·괄호 안을 제외한 본체에 특정 `.class` 또는 `#id` 한정이 있는지 판정한다. */
function segmentHasSpecificClassOrId(segment: string): boolean {
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;
  let core = '';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (parenDepth === 0 && bracketDepth === 0) core += ch;
  }
  // 의사클래스/의사요소 이전의 기본 선택자 부분에서 `.class` 또는 `#id` 존재 여부 확인
  const base = core.replace(/:{1,2}[a-zA-Z0-9_-]+/g, '');
  return /[.#][a-zA-Z0-9_-]+/.test(base);
}

/** 세그먼트 1개가 광역 선택자(`*`, `:is(*)`, `:where(*)`, 광역 `:not(...)`, 속성 단독 `[class]`, 태그 단독 `div`/`button`)인지 판정한다. */
function compoundSegmentIsBroad(segment: string, isTargetSegment: boolean, depth = 0): boolean {
  if (depth > 6) return true;
  const trimmed = segment.trim();
  if (trimmed === '') return false;
  const lower = trimmed.toLowerCase();
  if (PROTECTED_SELECTOR_KEYWORDS.some((keyword) => lower.includes(keyword))) return true;
  const withoutAttrs = trimmed.replace(/\[[^\]]*\]/g, ' ');
  if (BROAD_SELECTOR_PATTERNS.some((re) => re.test(withoutAttrs))) return true;

  const hasSpecific = segmentHasSpecificClassOrId(trimmed);
  const pseudos = extractFunctionalPseudos(trimmed);
  for (const pseudo of pseudos) {
    if (pseudo.name === 'not') {
      // `.card:not(.empty)`처럼 비보호 클래스/ID에 붙은 `:not`은 허용하되, 단독 `:not(...)` 또는 `*`/`태그` 기반 광역 `:not(...)`은 차단한다.
      if (!hasSpecific) return true;
    } else if (pseudo.name === 'is' || pseudo.name === 'where' || pseudo.name === 'has') {
      if (pseudo.arg === '' || selectorTouchesProtected(pseudo.arg, depth + 1)) return true;
    }
  }

  // 타깃(마지막) 세그먼트가 특정 `.class`/`#id` 없이 속성 단독(`[class]`) 또는 태그 단독(`div`, `button`, `span` 등)이면 광역으로 차단한다.
  if (isTargetSegment && !hasSpecific) {
    // 속성 선택자 단독(예: `[class]`, `[role="button"]`, `div[class]`)
    if (/\[[^\]]*\]/.test(trimmed)) return true;
    // 태그 단독(예: `div`, `button`, `span:hover`, `a::after`)
    const tagOnlyBase = trimmed.replace(/:{1,2}[a-zA-Z0-9_-]+(?:\([^)]*\))?/g, '').trim();
    if (/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(tagOnlyBase)) return true;
  }

  return false;
}

function selectorTouchesProtected(selector: string, depth = 0): boolean {
  if (depth > 6) return true;
  const parts = splitByTopLevel(selector, ',');
  for (const rawPart of parts) {
    let part = rawPart.trim();
    if (part === '') continue;
    // 선행 스코프 `[data-custom-theme="active"] .card`는 스코프 접두를 벗기고 실제 대상 선택자를 검사한다.
    part = part.replace(ACTIVE_SCOPE_PREFIX_RE, '').trim();
    if (part === '') return true;
    const lower = part.toLowerCase();
    if (PROTECTED_SELECTOR_KEYWORDS.some((keyword) => lower.includes(keyword))) return true;
    const withoutAttrs = part.replace(/\[[^\]]*\]/g, ' ');
    if (BROAD_SELECTOR_PATTERNS.some((re) => re.test(withoutAttrs))) return true;

    const segments = splitCompoundSegments(part);
    if (segments.length === 0) return true;
    for (let i = 0; i < segments.length; i += 1) {
      const isTarget = i === segments.length - 1;
      if (compoundSegmentIsBroad(segments[i]!, isTarget, depth)) return true;
    }
  }
  return false;
}

/** `opacity` 선언값이 0.2 미만(20% 미만 포함) 또는 해석 불가 수식인지 판정한다. */
function hasLowOpacityDeclaration(decls: string): boolean {
  OPACITY_DECL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OPACITY_DECL_RE.exec(decls)) !== null) {
    const raw = (match[1] ?? '').trim();
    if (raw === '') continue;
    if (raw.endsWith('%')) {
      const pct = Number(raw.slice(0, -1).trim());
      if (!Number.isFinite(pct) || pct < 20) return true;
    } else {
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0.2) return true;
    }
  }
  return false;
}

/** 따옴표 밖에서 특정 문자의 첫 인덱스를 찾는다. */
function findUnquotedChar(input: string, target: string, from = 0): number {
  let quote: '"' | "'" | null = null;
  for (let i = from; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === target) return i;
  }
  return -1;
}

/** 중첩 규칙(본문 안에 따옴표 밖 `{` 포함) 여부를 판정한다. */
function ruleHasNesting(rule: string): boolean {
  const open = findUnquotedChar(rule, '{');
  if (open < 0) return false;
  const close = rule.lastIndexOf('}');
  const body = rule.slice(open + 1, close > open ? close : rule.length);
  return findUnquotedChar(body, '{') >= 0;
}

/** 평탄화된 규칙 1개가 필수 구성 요소·안전 제어를 숨기거나 무력화·클릭재킹하는지 판정한다. */
function flatRuleViolatesEssentialGuard(rule: string): boolean {
  const open = findUnquotedChar(rule, '{');
  if (open < 0) return false;
  const close = rule.lastIndexOf('}');
  const prelude = rule.slice(0, open).trim();
  if (prelude === '' || prelude.startsWith('@')) return false;
  const decls = rule.slice(open + 1, close > open ? close : rule.length);
  if (!selectorTouchesProtected(prelude)) return false;
  return ESSENTIAL_HARM_PATTERNS.some((re) => re.test(decls)) || hasLowOpacityDeclaration(decls);
}

/**
 * 중첩 규칙을 부모 선택자에 합성한 규칙 목록으로 만든다(문자열 따옴표 내부 `{`/`}` 구분).
 * 예: `.estop { & .estop-btn { display:none } }` → `['.estop .estop-btn { display:none }']`
 */
function flattenNestedRules(css: string, parent = ''): string[] {
  const out: string[] = [];
  let cursor = 0;
  while (cursor < css.length) {
    const open = findUnquotedChar(css, '{', cursor);
    const semi = findUnquotedChar(css, ';', cursor);
    if (open < 0) break;
    const prelude = css.slice(cursor, open).trim();
    let depth = 1;
    let quote: '"' | "'" | null = null;
    let i = open + 1;
    while (i < css.length && depth > 0) {
      const ch = css[i]!;
      if (quote !== null) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      i += 1;
    }
    const body = css.slice(open + 1, depth === 0 ? i - 1 : css.length);
    cursor = i;
    if (prelude === '' || (semi >= 0 && semi < open)) continue;
    if (prelude.startsWith('@')) {
      out.push(...flattenNestedRules(body, parent));
      continue;
    }
    const combined = splitByTopLevel(prelude, ',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map((part) => {
        if (parent === '') return part;
        return part.includes('&') ? part.replace(/&/g, parent) : `${parent} ${part}`;
      })
      .join(', ');
    if (findUnquotedChar(body, '{') >= 0) {
      out.push(...flattenNestedRules(body, combined));
    } else if (body.trim() !== '') {
      out.push(`${combined} { ${body.trim()} }`);
    }
  }
  return out;
}

function stripCssComments(input: string): string {
  return input.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
}

function splitTopLevelRules(css: string): string[] {
  const rules: string[] = [];
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let start = 0;
  let pendingHasLt = false;
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i]!;
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      pendingHasLt = false;
      if (depth === 0) {
        rules.push(css.slice(start, i + 1));
        start = i + 1;
      }
    } else if (ch === ';' && depth === 0) {
      pendingHasLt = false;
      rules.push(css.slice(start, i + 1));
      start = i + 1;
    } else if (depth === 0) {
      // '<'는 유효한 CSS 선택자에 쓰이지 않는다. 줄 단위로 섞여 들어온 태그 조각(예: </style><script>…)이
      // 뒤따르는 정상 규칙과 한 덩어리로 묶여 함께 버려지지 않도록 조각 경계에서 분리한다.
      if (ch === '<') pendingHasLt = true;
      if (ch === '\n' && pendingHasLt) {
        rules.push(css.slice(start, i + 1));
        start = i + 1;
        pendingHasLt = false;
      }
    }
  }
  const tail = css.slice(start).trim();
  if (tail !== '') rules.push(tail);
  return rules.map((rule) => rule.trim()).filter((rule) => rule !== '');
}

/** 2안 보안 새니타이저: 위험 규칙을 규칙 단위로 제거하고 사유를 기록한다. */
export function sanitizeCustomCss(rawCss: unknown): CustomCssSanitizeResult {
  const blockedReasons: string[] = [];
  if (rawCss === undefined || rawCss === null || rawCss === '') return { css: '', blockedReasons };
  if (typeof rawCss !== 'string') {
    return { css: '', blockedReasons: ['CSS 입력이 문자열이 아닙니다.'] };
  }
  let working = rawCss;
  if (working.length > CUSTOM_CSS_MAX_BYTES) {
    const sliced = working.slice(0, CUSTOM_CSS_MAX_BYTES);
    const lastClose = sliced.lastIndexOf('}');
    working = lastClose > 0 ? sliced.slice(0, lastClose + 1) : '';
    blockedReasons.push(`CSS 최대 길이(${CUSTOM_CSS_MAX_BYTES}자)를 초과해 초과분을 잘랐습니다.`);
  }
  const withoutComments = stripCssComments(working);
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const rule of splitTopLevelRules(withoutComments)) {
    const hits = CSS_BLOCKED_PATTERNS.filter((pattern) => pattern.re.test(rule)).map((pattern) => pattern.label);
    if (hits.length > 0) {
      for (const hit of hits) {
        if (!seen.has(hit)) {
          seen.add(hit);
          blockedReasons.push(`차단된 CSS 패턴: ${hit}`);
        }
      }
      continue;
    }
    if (/^@import\b|^@charset\b|^@namespace\b/i.test(rule)) {
      blockedReasons.push('차단된 at-rule');
      continue;
    }
    if (ruleHasNesting(rule)) {
      const flattened = flattenNestedRules(rule);
      const safeFlattened = flattened.filter((item) => !flatRuleViolatesEssentialGuard(item));
      if (safeFlattened.length !== flattened.length) {
        if (!seen.has(ESSENTIAL_GUARD_BLOCK_REASON)) {
          seen.add(ESSENTIAL_GUARD_BLOCK_REASON);
          blockedReasons.push(ESSENTIAL_GUARD_BLOCK_REASON);
        }
      }
      if (safeFlattened.length > 0) kept.push(...safeFlattened);
      continue;
    }
    if (flatRuleViolatesEssentialGuard(rule)) {
      if (!seen.has(ESSENTIAL_GUARD_BLOCK_REASON)) {
        seen.add(ESSENTIAL_GUARD_BLOCK_REASON);
        blockedReasons.push(ESSENTIAL_GUARD_BLOCK_REASON);
      }
      continue;
    }
    kept.push(rule);
  }
  return { css: kept.join('\n'), blockedReasons };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanLabel(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').trim().slice(0, maxLength);
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

export interface ThemePackSanitizeOptions {
  readonly permissionMode: PermissionModeLike;
  readonly requestedScope?: CustomThemeScope;
  readonly projectId?: string;
  readonly now?: string;
}

export interface ThemePackSanitizeResult {
  readonly pack: CustomThemePack | null;
  readonly warnings: string[];
}

function sanitizeLayout(raw: unknown, warnings: string[]): CustomThemeLayout {
  if (!isPlainRecord(raw)) return {};
  const layout: {
    density?: ThemeDensity;
    sidebarPosition?: ThemeSidebarPosition;
    chatStyle?: ThemeChatStyle;
    railStyle?: ThemeRailStyle;
    officeBackdrop?: ThemeOfficeBackdrop;
  } = {};
  if (raw.density !== undefined) {
    const v = pickEnum(raw.density, DENSITIES);
    if (v) layout.density = v;
    else warnings.push('레이아웃 density 값이 허용 목록에 없어 무시했습니다.');
  }
  if (raw.sidebarPosition !== undefined) {
    const v = pickEnum(raw.sidebarPosition, SIDEBAR_POSITIONS);
    if (v) layout.sidebarPosition = v;
    else warnings.push('레이아웃 sidebarPosition 값이 허용 목록에 없어 무시했습니다.');
  }
  if (raw.chatStyle !== undefined) {
    const v = pickEnum(raw.chatStyle, CHAT_STYLES);
    if (v) layout.chatStyle = v;
    else warnings.push('레이아웃 chatStyle 값이 허용 목록에 없어 무시했습니다.');
  }
  if (raw.railStyle !== undefined) {
    const v = pickEnum(raw.railStyle, RAIL_STYLES);
    if (v) layout.railStyle = v;
    else warnings.push('레이아웃 railStyle 값이 허용 목록에 없어 무시했습니다.');
  }
  if (raw.officeBackdrop !== undefined) {
    const v = pickEnum(raw.officeBackdrop, OFFICE_BACKDROPS);
    if (v) layout.officeBackdrop = v;
    else warnings.push('레이아웃 officeBackdrop 값이 허용 목록에 없어 무시했습니다.');
  }
  return layout;
}

function sanitizeEnabledTiers(raw: unknown, warnings: string[]): CustomThemeEnabledTiers {
  if (raw === undefined || raw === null) return { tokens: true, customCss: true, layout: true };
  if (!isPlainRecord(raw)) {
    warnings.push('enabledTiers 형식이 아니어서 기본값(전체 ON)을 사용합니다.');
    return { tokens: true, customCss: true, layout: true };
  }
  const read = (key: keyof CustomThemeEnabledTiers): boolean => {
    const v = raw[key];
    if (v === undefined) return true;
    if (typeof v !== 'boolean') {
      warnings.push(`enabledTiers.${key} 값이 불리언이 아니어서 기본값(true)을 사용합니다.`);
      return true;
    }
    return v;
  };
  return { tokens: read('tokens'), customCss: read('customCss'), layout: read('layout') };
}

/** 1안 토큰 + 2안 CSS + 3안 layout + 권한 범위를 한 번에 검증해 안전한 테마팩을 만든다. */
export function sanitizeCustomThemePack(raw: unknown, options: ThemePackSanitizeOptions): ThemePackSanitizeResult {
  const warnings: string[] = [];
  if (!isPlainRecord(raw)) {
    return { pack: null, warnings: ['테마팩이 객체 형식이 아닙니다.'] };
  }
  if (raw.version !== undefined && raw.version !== 1) {
    warnings.push('지원하지 않는 테마팩 버전이어서 거부했습니다.');
    return { pack: null, warnings };
  }
  const rawScope: CustomThemeScope = raw.scope === 'global' || raw.scope === 'project' ? raw.scope : 'project';
  const requestedScope = options.requestedScope ?? rawScope;
  const resolution = resolveAllowedThemeScope(options.permissionMode, requestedScope);
  if (resolution.downgraded && resolution.reason) warnings.push(resolution.reason);

  const id = cleanLabel(raw.id, 64).replace(/[^a-zA-Z0-9_-]/g, '') || 'custom-theme';
  const name = cleanLabel(raw.name, 80) || '이름 없는 테마';
  if (!cleanLabel(raw.name, 80)) warnings.push('테마 이름이 비어 있어 기본 이름을 사용했습니다.');
  const description = cleanLabel(raw.description, 240);
  const baseTheme = pickEnum(raw.baseTheme, BASE_THEMES) ?? 'nocturne';
  if (raw.baseTheme !== undefined && !pickEnum(raw.baseTheme, BASE_THEMES)) {
    warnings.push('baseTheme 값이 허용 목록에 없어 nocturne을 사용합니다.');
  }

  const tokenResult = sanitizeTokenMap(raw.tokens);
  warnings.push(...tokenResult.warnings);
  const cssResult = sanitizeCustomCss(raw.customCss);
  warnings.push(...cssResult.blockedReasons);
  const layout = sanitizeLayout(raw.layout, warnings);
  const enabledTiers = sanitizeEnabledTiers(raw.enabledTiers, warnings);
  const backgroundResult = raw.backgrounds === undefined
    ? { backgrounds: {}, warnings: [] as string[] }
    : sanitizeThemeBackgrounds(raw.backgrounds);
  warnings.push(...backgroundResult.warnings);
  const hasBackgrounds = Object.keys(backgroundResult.backgrounds).length > 0;

  const projectIdRaw = typeof options.projectId === 'string' ? options.projectId : raw.projectId;
  const projectId = resolution.effectiveScope === 'project' && typeof projectIdRaw === 'string'
    ? cleanLabel(projectIdRaw, 128) || undefined
    : undefined;

  const nowCandidate = options.now ?? raw.updatedAt;
  const updatedAt = typeof nowCandidate === 'string' && nowCandidate.trim() !== '' && nowCandidate.length <= 40
    ? nowCandidate
    : new Date().toISOString();

  const pack: CustomThemePack = {
    version: 1,
    id,
    name,
    ...(description !== '' ? { description } : {}),
    baseTheme,
    scope: resolution.effectiveScope,
    ...(projectId !== undefined ? { projectId } : {}),
    tokens: tokenResult.tokens,
    layout,
    customCss: cssResult.css,
    enabledTiers,
    ...(hasBackgrounds ? { backgrounds: backgroundResult.backgrounds } : {}),
    updatedAt,
  };
  return { pack, warnings: [...new Set(warnings)] };
}
