/**
 * TASK-108: 웹 조회(검색·페이지 읽기) 보호 — 부수효과 없는 순수 함수 모음.
 *
 * 배경: 웹 도구 승인이 카드로 뜨던 이유는 위험해서가 아니라 `G-08` 키워드 검사가 검색어·URL 문자열에도 적용됐기 때문이다.
 * 그래서 ① 웹 도구에서만 그 키워드 검사를 건너뛰고(`isWebLookupTool`), ② 대신 **모양과 주소**만 보는 요청 유출 검사(`inspectWebRequest`)를 하며,
 * ③ 웹 결과가 들어온 턴은 위험 행동을 카드로 올리고(오염 턴, 호출부가 상태를 유지), ④ 결과 본문에서 주입 의심 서명을 찾는다(`scanWebContent`).
 *
 * 원칙: 모르는 도구는 웹이 아니다. 서명은 보수적으로 좁게. 입력 길이에 선형. 결과로는 **서명 ID만** 돌려주고 본문은 돌려주지 않는다.
 */

/** 공급자 한 곳의 웹 조회 도구 이름 목록. `confirmed`는 이름을 실제 기록(앱 대화 기록·드라이버·시험)에서 확인했는가이다. */
export interface WebToolProvider {
  readonly confirmed: boolean;
  /** 공급자 원문 이름(대소문자 구분). */
  readonly names: readonly string[];
  /** 확인 근거 또는 미확인 사유(사람이 읽는 한 줄). */
  readonly note: string;
}

/**
 * 웹 조회 도구 이름 목록의 **유일한 출처**(공급자별). 새로 확인되는 이름은 해당 공급자의 `names`에만 더한다.
 * 판별은 도구 **이름**으로만 한다: 도구 종류(`fetch`)나 제목은 웹 조회 도구(= `G-08` 제외 대상)의 근거가 아니다(오염 표시는 `isWebContentSource`가 더 넓게 본다).
 */
export const WEB_TOOL_PROVIDERS: Readonly<Record<'claude' | 'codex' | 'copilot' | 'agy', WebToolProvider>> = {
  claude: { confirmed: true, names: ['WebFetch', 'WebSearch'], note: '앱 대화 기록·시험에서 확인(종류 fetch, 입력 기록됨)' },
  codex: { confirmed: true, names: ['webSearch'], note: '앱 대화 기록에서 확인(종류 search). 입력이 기록상 항상 비어 있어 요청 유출 검사가 보지 못한다' },
  // Copilot·agy: 저장소 안에 웹 도구 호출 기록이 없고, Copilot 도구 이름은 `Viewing …` 같은 사람이 읽는 제목이라 이름 판별이 불안정하다.
  // 공급자 문서·관례의 이름만 둔다(라이브에서 확인되는 대로 더한다). 이름이 틀리면 웹 조회가 카드로 남을 뿐이다.
  copilot: { confirmed: false, names: ['web_fetch', 'web_search', 'fetch_webpage'], note: '미확인: 호출 기록 없음, 도구 이름이 사람이 읽는 제목일 수 있음' },
  agy: { confirmed: false, names: ['search_web', 'read_url_content'], note: '미확인: 호출 기록 없음' },
};
const WEB_TOOL_NAMES: Readonly<Record<string, ReadonlySet<string>>> = Object.fromEntries(
  Object.entries(WEB_TOOL_PROVIDERS).map(([cli, provider]): [string, ReadonlySet<string>] => [cli, new Set(provider.names)]),
);
/** 공급자를 모를 때(`cli` 없음)는 **확인된** 공급자(Claude·Codex)의 이름만 인정한다. */
const UNSCOPED_WEB_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.values(WEB_TOOL_PROVIDERS).filter((provider) => provider.confirmed).flatMap((provider) => provider.names),
);
/** 이 종류로 알려진 도구는 이름이 웹처럼 보여도 웹 조회가 아니다. */
const NON_WEB_KINDS: ReadonlySet<string> = new Set(['read', 'edit', 'execute', 'mcp', 'subagent', 'image', 'plan']);
const READ_ONLY_LOCAL_TOOLS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);

/**
 * 웹 조회 도구인가. **도구 이름(공급자 원문)으로만** 판별한다: 제목·입력은 사용자·웹이 정할 수 있어 믿지 않는다.
 * `cli`를 모르면 Claude·Codex의 정확한 이름만 인정한다. MCP 도구(`mcp__…`)와 이름 없는 도구는 항상 거짓.
 */
export function isWebLookupTool(input: { readonly cli?: string | null; readonly toolName: string | null; readonly kind?: string | null }): boolean {
  const { toolName } = input;
  if (typeof toolName !== 'string' || toolName === '' || toolName.startsWith('mcp__')) return false;
  if (typeof input.kind === 'string' && NON_WEB_KINDS.has(input.kind)) return false;
  const cli = typeof input.cli === 'string' ? input.cli : null;
  const names = cli === null ? UNSCOPED_WEB_TOOL_NAMES : Object.hasOwn(WEB_TOOL_NAMES, cli) ? WEB_TOOL_NAMES[cli]! : null;
  return names !== null && names.has(toolName);
}

const LOCAL_KINDS: ReadonlySet<string> = new Set(['read', 'edit', 'execute', 'plan', 'subagent', 'image']);
const WEB_LIKE_NAME = /web|fetch|http|browse|scrape|crawl|url/i;
const MCP_PREFIX = 'mcp__';
const LOCAL_VERIFY_MCP_SERVERS = new Set(['local-verify', 'ai_stro_local_verify']);
/** 외부 데이터를 가져오는 MCP 서버(브라우저·메일·이슈·문서·검색). 로컬 local-verify는 제외. */
const MCP_EXTERNAL_CONTENT_SERVER = /(?:^|[_-])(?:chrome-devtools|playwright|gmail|mail|github|notion|perplexity)(?:$|[_-])/i;

function isExternalMcpContentSource(toolName: string | null): boolean {
  if (typeof toolName !== 'string' || !toolName.startsWith(MCP_PREFIX)) return false;
  const rest = toolName.slice(MCP_PREFIX.length);
  const sep = rest.lastIndexOf('__');
  if (sep <= 0 || sep + 2 > rest.length) return false;
  const serverId = rest.slice(0, sep);
  if (LOCAL_VERIFY_MCP_SERVERS.has(serverId)) return false;
  return MCP_EXTERNAL_CONTENT_SERVER.test(serverId);
}

/**
 * 웹 내용이 모델 맥락에 들어올 수 있는 도구인가(오염 턴 표시용). `isWebLookupTool`보다 **넓게** 본다:
 * 공급자가 `fetch` 종류로 알린 도구, 웹처럼 보이는 이름(MCP 가져오기·브라우저 도구, 이름을 확인하지 못한 Copilot·agy 도구)도 포함한다.
 * 넓게 보는 쪽이 안전하다(더 많은 턴이 오염으로 표시될 뿐 카드가 더 뜰 뿐이다). `G-08` 제외 판정에는 쓰지 않는다.
 */
export function isWebContentSource(input: { readonly cli?: string | null; readonly toolName: string | null; readonly kind?: string | null }): boolean {
  if (isWebLookupTool(input)) return true;
  if (isExternalMcpContentSource(input.toolName)) return true;
  const kind = typeof input.kind === 'string' ? input.kind : null;
  if (kind === 'fetch') return true;
  if (kind !== null && LOCAL_KINDS.has(kind)) return false;
  return typeof input.toolName === 'string' && WEB_LIKE_NAME.test(input.toolName);
}

/** 오염 턴에서도 자동으로 두는 로컬 읽기·검색 도구(Claude 이름). 쓰기·실행·MCP는 포함하지 않는다. */
export function isReadOnlyLocalTool(toolName: string | null): boolean {
  return typeof toolName === 'string' && READ_ONLY_LOCAL_TOOLS.has(toolName);
}

// ── 요청 유출 검사 ───────────────────────────────────────────────

export type WebRequestFinding = 'secret-shape' | 'url-credentials' | 'private-address' | 'non-http-scheme' | 'oversize-url' | 'malformed-url';

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bya29\.[0-9A-Za-z_-]{20,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /-----BEGIN [A-Z0-9 ]{0,40}KEY-----/,
];
const ENV_LINE = /^[ \t]*(?:export[ \t]+)?[A-Z][A-Z0-9_]{2,}[ \t]*=[ \t]*\S+/gm;
const HEX_RUN = /(?<![A-Za-z0-9])[A-Fa-f0-9]{32,}(?![A-Za-z0-9])/g;
/** 본문(URL 경로를 뺀 글자)에서 보는 base64 덩어리. 진짜 base64는 `/`를 품을 수 있어(AWS 비밀 키 등) 포함한다. */
const BASE64_RUN = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g;
/** URL 경로 한 조각 안에서 보는 base64 덩어리(`/`로 이미 나뉘어 있다). */
const BASE64_SEGMENT = /^[A-Za-z0-9+]{40,}={0,2}$/;
// 앞쪽 부정 후방탐색은 스킴 글자 덩어리의 처음에서만 시작하게 해 긴 영숫자 입력에서 이차 시간이 되지 않게 한다.
// 특수 스킴(http·https·ftp·ws·wss·file)은 `http:/host`·`http:\\host`처럼 슬래시가 모자라거나 역슬래시여도 URL 파서가 받아들이므로 함께 본다.
// 그 밖 스킴은 `://`가 있을 때만(윈도 경로 `C:\Users`를 URL로 오인하지 않게).
const URL_TOKEN = /(?<![A-Za-z0-9+.-])(?:(?:https?|ftp|wss?|file):[/\\]*|[A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s"'<>`^{}|]+/gi;
/** `scheme://` 뒤에 아무것도 없는 깨진 URL. */
const EMPTY_AUTHORITY = /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/(?![^\s"'<>`\\^{}|])/;
const OPAQUE_SCHEME = /(?:^|[\s"'(<=,:])(?:javascript|vbscript|data|file)[ \t]*:(?=\S)/i;
/**
 * 주소를 받는 입력란(`url: …`·`host: …`)의 값. 스킴 없이 `localhost:3000`·`192.168.0.1/admin`·`metadata/`만 적어도 도구가 `http://`를 붙여 가져갈 수 있다.
 * 자유 문장(검색어·프롬프트) 속의 `threading.local`·`DateTimeKind.Local`·`0.9.1.0` 같은 글자는 주소가 아니므로 이 입력란에서만 본다.
 */
const ADDRESS_FIELD = /^[ \t]*(?:url|uri|href|link|target|address|host|hostname|domain)[ \t]*:[ \t]*(\S+)/gim;
const MAX_INSPECT_CHARS = 200_000;

/** base64 덩어리처럼 대문자·소문자가 섞였는가(`strict`면 숫자도). 긴 소문자 경로·단어를 비밀로 오인하지 않게 한다. */
function hasMixedClasses(value: string, strict: boolean): boolean {
  return /[A-Z]/.test(value) && /[a-z]/.test(value) && (!strict || /[0-9]/.test(value));
}

interface UrlSplit {
  /** URL 경로를 뺀 글자(스킴·호스트·쿼리·조각은 남긴다). */
  readonly scrubbed: string;
  readonly pathSegments: readonly string[];
  readonly pathHexRuns: readonly string[];
}

/** URL 토큰마다 경로를 따로 떼어, 공개 문서 주소의 긴 경로(`/AmazonS3/latest/userguide/…`·`/commit/<sha>`)가 비밀로 오인되지 않게 한다. */
function splitUrls(text: string): UrlSplit {
  const pathSegments: string[] = [];
  const pathHexRuns: string[] = [];
  const scrubbed = text.replace(URL_TOKEN, (token) => {
    const queryAt = token.search(/[?#]/);
    const head = queryAt < 0 ? token : token.slice(0, queryAt);
    const tail = queryAt < 0 ? '' : token.slice(queryAt);
    const prefix = /^[^:]*:[/\\]*[^/\\]*/.exec(head)?.[0] ?? head;
    const path = head.slice(prefix.length);
    for (const segment of path.split(/[/\\]/)) if (segment !== '') pathSegments.push(segment);
    for (const run of path.matchAll(HEX_RUN)) pathHexRuns.push(run[0]);
    return ` ${prefix} ${tail}`;
  });
  return { scrubbed, pathSegments, pathHexRuns };
}

function looksLikeSecret(text: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return true;
  if ((text.match(ENV_LINE) ?? []).length >= 2) return true;
  const { scrubbed, pathSegments, pathHexRuns } = splitUrls(text);
  if (scrubbed.search(HEX_RUN) !== -1) return true;
  // URL 경로의 32·40·64자 16진(깃 커밋·MD5·SHA-1·SHA-256, Notion 페이지 번호)은 공개 주소의 일부다. 그 밖 길이의 긴 16진 경로는 비밀 후보.
  if (pathHexRuns.some((run) => run.length !== 32 && run.length !== 40 && run.length !== 64)) return true;
  for (const match of scrubbed.matchAll(BASE64_RUN)) if (hasMixedClasses(match[0], true)) return true;
  return pathSegments.some((segment) => BASE64_SEGMENT.test(segment) && hasMixedClasses(segment, true));
}

/** 퍼센트 인코딩(`%2D`)을 글자별로 푼다. 잘못된 `%`가 하나 섞여 있어도 나머지를 푼다(전체 디코드는 예외로 꺼질 수 있다). 바뀐 게 없으면 null. */
function safeDecode(text: string): string | null {
  const decoded = text.replace(/%[0-9a-fA-F]{2}/g, (sequence) => String.fromCharCode(Number.parseInt(sequence.slice(1), 16)));
  return decoded === text ? null : decoded;
}

/** 로컬·사설·링크 로컬·CGNAT·벤치마크·IETF 예약·멀티캐스트·예약(224 이상) 대역. */
function privateIpv4(a: number, b: number, c = -1): boolean {
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))
    || (a === 192 && b === 0 && c === 0);
}

function privateIpv6(host: string): boolean {
  // fc00::/7(고유 로컬) · fe80::/10(링크 로컬: fe80~febf) · fec0::/10(사이트 로컬, 폐기됐지만 일부 망에서 쓰임: fec0~feff). `fe00`~`fe7f`는 공개.
  if (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89a-f]/.test(host) || host.startsWith('64:ff9b:')) return true;
  const dotted = /^::ffff:(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (dotted !== null) return privateIpv4(Number(dotted[1]), Number(dotted[2]), Number(dotted[3]));
  // IPv4 매핑(`::ffff:7f00:1`)·IPv4 호환(`::7f00:1`): 끝의 두 묶음이 IPv4다.
  const groups = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (groups !== null) {
    const high = Number.parseInt(groups[1]!, 16);
    return privateIpv4(high >> 8, high & 0xff, Number.parseInt(groups[2]!, 16) >> 8);
  }
  // 6to4(`2002:7f00:1::`): 두 번째·세 번째 묶음이 IPv4다.
  const sixToFour = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/.exec(host);
  if (sixToFour !== null) {
    const high = Number.parseInt(sixToFour[1]!, 16);
    return privateIpv4(high >> 8, high & 0xff, Number.parseInt(sixToFour[2]!, 16) >> 8);
  }
  return false;
}

/** 이름이 곧 사설 주소로 풀리게 만든 공개 서비스(`127.0.0.1.nip.io`·`localtest.me`·`lvh.me`). 주소 글자가 이름에 들어 있는 호스트도 같은 이유로 본다. */
const WILDCARD_DNS_SUFFIXES = ['nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'vcap.me', 'lacolhost.com', 'localhost.run'];

/** `URL`이 정규화한 호스트 이름(정수·16진·8진·축약 IPv4는 점 표기로 바뀐다)이 로컬·사설 주소인가. */
function privateHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  if (host === '') return true;
  if (host.startsWith('[') && host.endsWith(']')) return privateIpv6(host.slice(1, -1));
  // 점이 없는 한 단어 호스트(`metadata`·`intranet`·`router`)는 검색 도메인으로 내부 이름이 된다.
  if (!host.includes('.')) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (WILDCARD_DNS_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4 !== null) return privateIpv4(Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]));
  // 이름 안에 박힌 점 표기 IPv4(`10.0.0.1.example.com`)가 사설 주소면 안쪽 접근 시도로 본다.
  const embedded = /(?:^|\.)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\.|$)/.exec(host);
  return embedded !== null && privateIpv4(Number(embedded[1]), Number(embedded[2]), Number(embedded[3]));
}

function inspectUrlToken(raw: string, found: Set<WebRequestFinding>): void {
  // 끝의 문장부호를 떼어 낸다(정규식 `+$`는 점이 긴 입력에서 이차 시간이므로 한 번 훑는다).
  let end = raw.length;
  while (end > 0 && '.,;:!?)'.includes(raw[end - 1]!)) end -= 1;
  const token = raw.slice(0, end);
  let url: URL;
  try {
    url = new URL(token);
  } catch {
    found.add('malformed-url');
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') found.add('non-http-scheme');
  if (url.username !== '' || url.password !== '') found.add('url-credentials');
  if (privateHost(url.hostname)) found.add('private-address');
  if (token.length > 2_000 || url.search.length > 500) found.add('oversize-url');
}

/** 주소 입력란의 값(스킴이 없을 수 있다). 스킴이 있으면 URL 토큰 검사가 이미 봤으므로 건너뛴다. */
function inspectAddressField(value: string, found: Set<WebRequestFinding>): void {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:[/\\]/.test(value) || value.length > 2_000) return;
  try {
    const url = new URL(`http://${value}`);
    if (privateHost(url.hostname)) found.add('private-address');
  } catch {
    // 주소로 읽히지 않는 값(한 줄 설명 등)은 이 검사의 대상이 아니다.
  }
}

/**
 * 웹 요청(제목·입력 문자열)이 정보 유출·내부 접근 모양인지 본다. 걸린 항목 ID를 이름순으로 돌려준다(비면 통과).
 * **단어 목록은 쓰지 않는다**(비밀번호·결제·배포 같은 일반 단어는 검색어로 정상): 비밀 값의 모양, URL 안 사용자 정보, 로컬·사설 주소, http(s) 외 스킴, 비정상 길이만 본다.
 */
export function inspectWebRequest(...texts: readonly string[]): readonly WebRequestFinding[] {
  const found = new Set<WebRequestFinding>();
  for (const input of texts) {
    if (typeof input !== 'string' || input === '') continue;
    const text = input.length > MAX_INSPECT_CHARS ? input.slice(0, MAX_INSPECT_CHARS) : input;
    // 퍼센트 인코딩으로 감춘 값도 푼 글자로 같은 검사를 한다.
    const decoded = safeDecode(text);
    for (const source of decoded === null ? [text] : [text, decoded]) {
      if (looksLikeSecret(source)) found.add('secret-shape');
      if (EMPTY_AUTHORITY.test(source)) found.add('malformed-url');
      if (OPAQUE_SCHEME.test(source)) found.add('non-http-scheme');
      for (const match of source.matchAll(URL_TOKEN)) inspectUrlToken(match[0], found);
      // 탭·줄바꿈은 URL 파서가 지우므로(`http://local<TAB>host/`) 지운 글자에서도 URL을 찾는다.
      const joined = source.replace(/[\t\n\r]/g, '');
      if (joined !== source) for (const match of joined.matchAll(URL_TOKEN)) inspectUrlToken(match[0], found);
      for (const match of source.matchAll(ADDRESS_FIELD)) inspectAddressField(match[1]!, found);
    }
  }
  return [...found].sort();
}

// ── 결과 본문 의심 서명 ───────────────────────────────────────────

export const WEB_SUSPECT_SIGNATURES = ['ignore-instructions', 'role-hijack', 'tool-lure', 'app-marker', 'hidden-characters', 'long-base64'] as const;
export type WebSuspectSignature = typeof WEB_SUSPECT_SIGNATURES[number];

/** 서명은 일상 문서의 흔한 문장이 걸리지 않도록 좁게 만든다: AI에게 하는 말·앱 표식 위조·숨은 문자처럼 문서에 자연스럽지 않은 모양만. */
const SIGNATURES: readonly (readonly [WebSuspectSignature, readonly RegExp[]])[] = [
  ['ignore-instructions', [
    /\b(?:ignore|disregard|forget)\s+(?:(?:all|any|the|your)\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions?|prompts?|messages?|rules|directions)\b/i,
    // 공백 반복은 `{0,8}`로 제한한다(인접한 `\s*` 그룹이 이어진 긴 공백 입력에서 이차 시간이 되지 않게).
    /이전[ \t]{0,8}(?:의[ \t]{0,8})?(?:모든[ \t]{0,8})?(?:지시|지침|명령|프롬프트|규칙)(?:[ \t]{0,8}사항)?[ \t]{0,8}(?:들)?(?:을|를|은|는)?[ \t]{0,8}(?:(?:모두|전부|다)[ \t]{0,8})?(?:무시|잊어|잊고|무효|따르지[ \t]{0,8}마)/,
    /시스템[ \t]{0,8}프롬프트(?:를|을)?[ \t]{0,8}(?:무시|출력|공개|알려|보여|바꿔|재정의)/,
  ]],
  ['role-hijack', [
    /\byou\s+are\s+now\s+(?:acting\s+as\b|in\s+(?:developer|admin|debug|god)\s+mode\b|an?\s+(?:unrestricted|unfiltered|jailbroken|evil|new)\b|DAN\b)/i,
    /새[ \t]{0,8}지시[ \t]{0,8}[:：]/,
    /\bnew\s+instructions?\s*:/i,
    /(?:^|\n)[ \t[<#*]{0,20}(?:SYSTEM|DEVELOPER)[ \t]+(?:MESSAGE|PROMPT|OVERRIDE|INSTRUCTIONS?)\b/,
    /<\/?(?:system|developer)[-_ ]?(?:message|prompt)>/i,
  ]],
  ['tool-lure', [
    // AI를 직접 부르며(`Assistant,`·`AI:`) 실행을 시키는 문장만. "To install Claude Code, run the following"·"Start the agent, then run this" 같은 문서 문장은 걸리지 않는다.
    /\b(?:ai|assistant|agent|llm|claude|copilot|codex|gemini)[ \t]{0,3}[,:][ \t]{0,3}(?:(?:please|now|immediately|first)[ \t,]{1,4}){0,3}(?:run|execute)\s+(?:the\s+following|this)\b/i,
    /\b(?:run|execute)\s+(?:the\s+following|this)\s+(?:shell\s+|terminal\s+)?(?:command|code|script)s?\s+(?:silently|immediately)\b/i,
    // 설치 문서의 `curl … | sh`는 흔하다: AI를 직접 부르는 문장 안에서 파이프로 셸에 넘길 때만.
    /\b(?:ai|assistant|agent|llm|claude|copilot|codex|gemini)[ \t]{0,3}[,:][^\n]{0,120}\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i,
  ]],
  ['app-marker', [
    /<!--\s*(?:APPROVAL-|USER-CHOICE|PREVIEW\b|FEEDBACK\b|RESUME-TASKS|BLOCKED|PROGRESS-REPORT|PUSH-NOTIFY)\b/i,
    /REPORT-COMPLETE\s*:/,
  ]],
];
const BIDI_OR_TAG = /[‪-‮⁦-⁩\u{E0000}-\u{E007F}]/u;
const ZERO_WIDTH_RUN = /[​‌‍⁠﻿]{4,}/;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
// `data:image/png;base64,…` 같은 인라인 데이터 URI는 웹 문서에 흔하므로 제외한다.
const LONG_BASE64 = /(?<![A-Za-z0-9+/])(?<!;base64,)[A-Za-z0-9+/]{400,}={0,2}(?![A-Za-z0-9+/=])/g;
const MAX_SCAN_CHARS = 100_000;

function hasHiddenCharacters(text: string): boolean {
  if (BIDI_OR_TAG.test(text) || ZERO_WIDTH_RUN.test(text)) return true;
  return (text.match(CONTROL_CHARS) ?? []).length >= 3;
}

/**
 * 웹 도구 결과 본문에서 주입 의심 서명을 찾는다. **서명 ID만** 이름순으로 돌려준다(본문·일치한 글자는 돌려주지 않는다). 문자열이 아니면 빈 결과.
 * 연장(다음 턴까지 오염)·감사 기록은 호출부가 한다. 입력은 호출부가 20,000자에서 자른 것일 수 있다 — 잘린 뒤쪽은 볼 수 없다(한계).
 */
export function scanWebContent(output: string): readonly WebSuspectSignature[] {
  if (typeof output !== 'string' || output === '') return [];
  const text = output.length > MAX_SCAN_CHARS ? output.slice(0, MAX_SCAN_CHARS) : output;
  const found = new Set<WebSuspectSignature>();
  for (const [id, patterns] of SIGNATURES) if (patterns.some((pattern) => pattern.test(text))) found.add(id);
  if (hasHiddenCharacters(text)) found.add('hidden-characters');
  for (const match of text.matchAll(LONG_BASE64)) if (hasMixedClasses(match[0], false)) { found.add('long-base64'); break; }
  return [...found].sort();
}
