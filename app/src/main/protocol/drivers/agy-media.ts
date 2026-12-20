/**
 * agy NanoBanana 이미지 링크 추출(REQ-2, TASK-027).
 *
 * agy 1.5.x는 이미지 생성 결과를 전용 이벤트로 주지 않는다. 답변 본문에
 * `[name.jpg](file:///C:/Users/<u>/.gemini/antigravity-cli/brain/<sessionId>/name.jpg)` 꼴 링크를 쓸 뿐이다
 * (설계서 §2-1 실측, C-07 `DRIVER_CAPABILITIES['agy-acp'].nativeMediaEvent: false`).
 *
 * 이 모듈은 본문에서 그 링크를 찾아 **안전한 로컬 절대 경로**로 바꾼다. 화면이 그 경로의 파일을 열기 때문에
 * 모델이 쓴 링크를 그대로 믿지 않는다:
 * - `file://` 스킴만, 호스트는 비었거나 `localhost`(UNC 원격 경로 금지)
 * - 쿼리·프래그먼트·역슬래시·NUL·제어문자·깨진 퍼센트 인코딩 금지
 * - `.`·`..` 세그먼트 금지(인코딩한 `%2e%2e`도 풀고 나서 검사), Windows는 `:`(대체 데이터 스트림)·끝의 점/공백·예약 장치명도 금지
 * - 허용 루트는 `~/.gemini/antigravity-cli/brain/<sessionId>/`(대화 ID가 UUID일 때)와 작업 폴더(cwd, 절대 경로일 때)뿐
 * - 허용 확장자는 `.png .jpg .jpeg .webp .gif .svg`
 * - 같은 경로는 한 번만(Windows는 대소문자 무시)
 *
 * 파일 시스템에 접근하지 않는 순수 함수다. 링크 하나는 {@link AGY_MEDIA_MAX_LINK_CHARS}자까지만 본다.
 */
import { posix, win32 } from 'node:path';

export const AGY_MEDIA_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'] as const;

export type AgyMediaExtension = (typeof AGY_MEDIA_EXTENSIONS)[number];

const MIME_BY_EXTENSION: Readonly<Record<AgyMediaExtension, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

/** 링크 URI 하나의 최대 길이. 스트리밍 중 조각 경계에 걸친 링크를 다시 볼 때 이만큼 되돌아가면 된다. */
export const AGY_MEDIA_MAX_LINK_CHARS = 2_048;

/** 이미지가 들어 있는 허용 루트. */
export type AgyMediaRoot = 'brain' | 'cwd';

export interface AgyMediaLink {
  /** 로컬 절대 경로(플랫폼 구분자). */
  readonly path: string;
  readonly mime: string;
  readonly root: AgyMediaRoot;
}

export interface AgyMediaOptions {
  /** 사용자 홈 폴더(절대 경로). agy의 `~/.gemini/antigravity-cli/brain`이 그 아래에 있다. */
  readonly homeDir: string;
  readonly platform: NodeJS.Platform;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 마크다운 링크·이미지의 `](file://…)` 부분. 길이를 묶어 둬서 긴 입력에서도 선형으로 끝난다. */
const LINK_PATTERN = new RegExp(String.raw`\]\((file://[^\s()<>"]{1,${AGY_MEDIA_MAX_LINK_CHARS}})\)`, 'gi');
// eslint-disable-next-line no-control-regex -- 제어문자를 막기 위한 패턴이다.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WINDOWS_FORBIDDEN_CHARS = /[<>:"|?*]/;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

function pathApi(platform: NodeJS.Platform): typeof win32 {
  return platform === 'win32' ? win32 : posix;
}

function isAbsoluteFor(path: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return /^[A-Za-z]:\\/.test(path.replace(/\//g, '\\'));
  return path.startsWith('/');
}

/** agy가 대화별 산출물을 두는 폴더: `<home>/.gemini/antigravity-cli/brain/<sessionId>`. */
export function agyBrainDir(homeDir: string, sessionId: string, platform: NodeJS.Platform): string {
  return pathApi(platform).join(homeDir, '.gemini', 'antigravity-cli', 'brain', sessionId);
}

function extensionOf(name: string): AgyMediaExtension | null {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const extension = name.slice(dot).toLowerCase();
  return (AGY_MEDIA_EXTENSIONS as readonly string[]).includes(extension) ? (extension as AgyMediaExtension) : null;
}

function safeSegment(segment: string, platform: NodeJS.Platform): boolean {
  if (segment === '' || segment === '.' || segment === '..') return false;
  if (CONTROL_CHARS.test(segment) || segment.includes('\\')) return false;
  if (platform === 'win32') {
    // Windows는 세그먼트 끝의 점·공백을 지워 버린다(`.. ` → `..`). 그런 세그먼트는 아예 받지 않는다.
    if (WINDOWS_FORBIDDEN_CHARS.test(segment) || /[. ]$/.test(segment) || WINDOWS_RESERVED_NAME.test(segment)) return false;
  }
  return true;
}

/** `file://` URI를 로컬 절대 경로로 바꾼다. 안전하지 않으면 `null`. */
function fileUriToPath(uri: string, platform: NodeJS.Platform): string | null {
  if (!/^file:\/\//i.test(uri)) return null;
  const rest = uri.slice('file://'.length);
  if (rest.includes('?') || rest.includes('#')) return null;
  const slash = rest.indexOf('/');
  if (slash < 0) return null;
  const host = rest.slice(0, slash);
  if (host !== '' && host.toLowerCase() !== 'localhost') return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest.slice(slash));
  } catch {
    return null;
  }
  if (CONTROL_CHARS.test(decoded) || decoded.includes('\\')) return null;

  if (platform === 'win32') {
    const match = /^\/([A-Za-z]):(\/.*)$/.exec(decoded);
    if (!match) return null;
    const [, drive = '', tail = ''] = match;
    const segments = tail.slice(1).split('/');
    if (!segments.every((segment) => safeSegment(segment, platform))) return null;
    return `${drive.toUpperCase()}:\\${segments.join('\\')}`;
  }
  const segments = decoded.slice(1).split('/');
  if (!segments.every((segment) => safeSegment(segment, platform))) return null;
  return `/${segments.join('/')}`;
}

interface AllowedRoot {
  readonly root: AgyMediaRoot;
  /** 끝에 구분자가 붙은 정규화된 루트. */
  readonly prefix: string;
}

function allowedRoots(sessionId: string, cwd: string, options: AgyMediaOptions): AllowedRoot[] {
  const api = pathApi(options.platform);
  const separator = options.platform === 'win32' ? '\\' : '/';
  const withSeparator = (dir: string): string => {
    const normalized = api.normalize(dir);
    return normalized.endsWith(separator) ? normalized : normalized + separator;
  };
  const roots: AllowedRoot[] = [];
  if (UUID_PATTERN.test(sessionId) && isAbsoluteFor(options.homeDir, options.platform)) {
    roots.push({ root: 'brain', prefix: withSeparator(agyBrainDir(options.homeDir, sessionId, options.platform)) });
  }
  if (isAbsoluteFor(cwd, options.platform)) {
    const prefix = withSeparator(cwd);
    // 드라이브·파일 시스템 루트를 작업 폴더로 받으면 디스크 전체가 허용된다. 그런 작업 폴더는 허용 루트로 쓰지 않는다.
    if (prefix !== withSeparator(api.parse(prefix).root)) roots.push({ root: 'cwd', prefix });
  }
  return roots;
}

/**
 * 본문에서 안전한 이미지 링크를 찾아 나온 순서대로 돌려준다.
 * @param sessionId agy 대화 ID(`session/new`가 준 UUID). UUID가 아니면 brain 폴더는 허용하지 않는다.
 * @param cwd 작업 폴더(절대 경로). 절대 경로가 아니면 작업 폴더 링크는 허용하지 않는다.
 */
export function extractAgyMediaLinks(text: string, sessionId: string, cwd: string, options: AgyMediaOptions): AgyMediaLink[] {
  if (text === '' || !text.includes('](')) return [];
  const roots = allowedRoots(sessionId, cwd, options);
  if (roots.length === 0) return [];
  const foldCase = options.platform === 'win32';
  const seen = new Set<string>();
  const links: AgyMediaLink[] = [];
  for (const match of text.matchAll(LINK_PATTERN)) {
    const path = fileUriToPath(match[1] ?? '', options.platform);
    if (path === null) continue;
    const name = path.slice(path.lastIndexOf(options.platform === 'win32' ? '\\' : '/') + 1);
    const extension = extensionOf(name);
    if (extension === null) continue;
    const compare = foldCase ? path.toLowerCase() : path;
    const root = roots.find((candidate) => compare.startsWith(foldCase ? candidate.prefix.toLowerCase() : candidate.prefix));
    if (!root) continue;
    if (seen.has(compare)) continue;
    seen.add(compare);
    links.push({ path, mime: MIME_BY_EXTENSION[extension], root: root.root });
  }
  return links;
}
