/**
 * 태블릿 경량 프리뷰 헬퍼 — REQ-1 (TASK-575)
 * 외부 npm 의존 없음; 순수 함수만 포함.
 */
import type { PreviewSource } from '../../../contracts/preview-viewer';
import type { PreviewEntry } from '../../../contracts/ipc-channels';

export const TABLET_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
export const DEV_SOURCE_HTML_GUIDANCE =
  '개발 서버가 필요한 소스 HTML 파일입니다. 시안·리포트 HTML 파일(예: logo-drafts/index.html)을 선택해 주세요.';

/** 원격 RPC 바이트 응답을 불필요한 배열 복사 없이 `Uint8Array<ArrayBuffer>`로 정규화한다. */
export function toPreviewBytes(data: Uint8Array | Readonly<Record<string, number>>): Uint8Array<ArrayBuffer> {
  if (data instanceof Uint8Array) {
    return data.buffer instanceof ArrayBuffer
      ? (data as Uint8Array<ArrayBuffer>)
      : new Uint8Array(data);
  }
  return Uint8Array.from(Object.values(data));
}

const DEV_MODULE_SCRIPT_RE = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'][^"']+\.(?:tsx|ts|jsx)(?:[?#][^"']*)?["']|<script\b[^>]*\bsrc=["'][^"']+\.(?:tsx|ts|jsx)(?:[?#][^"']*)?["'][^>]*\btype=["']module["']/i;

/** Vite 등 개발 번들러가 변환해야 실행되는 소스 HTML 진입점인지 판별한다. */
export function isDevSourceHtml(html: string): boolean {
  return DEV_MODULE_SCRIPT_RE.test(html);
}

/** 같은 파일명(`index.html` 등)이 여러 개일 때 상위 폴더명을 최소한으로 붙여 구분한다. */
export function formatDisambiguatedPreviewLabels(entries: readonly PreviewEntry[]): ReadonlyMap<string, string> {
  const locations = entries.map((entry) =>
    entry.source.type === 'file' ? entry.source.path : entry.source.url,
  );
  const partsByLocation = new Map<string, readonly string[]>();
  const baseCount = new Map<string, number>();

  for (const loc of locations) {
    if (partsByLocation.has(loc)) continue;
    const parts = loc.split(/[\\/]/).filter(Boolean);
    partsByLocation.set(loc, parts);
    const base = parts.at(-1) ?? loc;
    baseCount.set(base, (baseCount.get(base) ?? 0) + 1);
  }

  const labels = new Map<string, string>();
  const colliding: string[] = [];

  for (const [loc, parts] of partsByLocation) {
    const base = parts.at(-1) ?? loc;
    if ((baseCount.get(base) ?? 0) <= 1) {
      labels.set(loc, base);
    } else {
      colliding.push(loc);
    }
  }

  for (const loc of colliding) {
    const parts = partsByLocation.get(loc) ?? [loc];
    let chosen = loc;
    for (let depth = 2; depth <= parts.length; depth += 1) {
      const candidate = parts.slice(-depth).join('/');
      const unique = colliding.every((other) => {
        if (other === loc) return true;
        const otherParts = partsByLocation.get(other) ?? [other];
        return otherParts.slice(-depth).join('/') !== candidate;
      });
      if (unique) {
        chosen = candidate;
        break;
      }
    }
    labels.set(loc, chosen);
  }

  return labels;
}

export type TabletClassifyResult =
  | { supported: true }
  | { supported: false; message: string };

/** 무거운 형식(차단)과 경량 허용 형식(10종)을 판별한다. */
export function classifyTabletPreviewSupport(source: PreviewSource): TabletClassifyResult {
  if (source.type === 'localhost') {
    return { supported: false, message: '집 PC 내부 로컬 서버 프리뷰는 PC에서 확인해 주세요.' };
  }
  const { kind, sizeBytes } = source;
  if (kind === 'model3d') return { supported: false, message: '3D 모델은 태블릿 프리뷰를 지원하지 않습니다. PC에서 열어 주세요.' };
  if (kind === 'video') return { supported: false, message: '동영상은 태블릿 프리뷰를 지원하지 않습니다. PC에서 열어 주세요.' };
  if (kind === 'apk') return { supported: false, message: 'Android 앱 패키지는 태블릿 프리뷰를 지원하지 않습니다. PC에서 열어 주세요.' };
  if (sizeBytes > TABLET_PREVIEW_MAX_BYTES) {
    const mb = (sizeBytes / 1024 / 1024).toFixed(1);
    return { supported: false, message: `10MB 초과 대용량 파일(${mb}MB)은 태블릿에서 프리뷰할 수 없습니다. PC에서 열어 주세요.` };
  }
  return { supported: true };
}

/** CSV/TSV 경량 파서 — 따옴표·이스케이프(`""`) 처리, 최대 500행 × 40열. */
export function parseDelimitedTable(text: string, delimiter: string): string[][] {
  const MAX_ROWS = 500;
  const MAX_COLS = 40;
  const rows: string[][] = [];
  let i = 0;
  let currentRow: string[] = [];

  while (i < text.length && rows.length < MAX_ROWS) {
    let cell = '';
    if (text[i] === '"') {
      i++;
      while (i < text.length) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            cell += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          cell += text[i];
          i++;
        }
      }
    } else {
      while (i < text.length && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') {
        cell += text[i];
        i++;
      }
    }

    if (currentRow.length < MAX_COLS) currentRow.push(cell);

    if (i >= text.length || text[i] === '\n' || text[i] === '\r') {
      rows.push(currentRow);
      currentRow = [];
      if (text[i] === '\r' && text[i + 1] === '\n') i += 2;
      else if (i < text.length) i++;
    } else {
      // delimiter
      i++;
    }
  }

  if (currentRow.length > 0) rows.push(currentRow);
  return rows;
}

const STATIC_IMG_EXT_RE = /\.(png|jpg|jpeg|webp|gif|svg|avif)$/i;
const MIME_MAP: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif',
};
const MAX_INLINE_ASSETS = 24;
const MAX_ASSET_BYTES = 3 * 1024 * 1024;
export const MAX_INLINE_BASE64_BYTES = 8 * 1024 * 1024;
export const MAX_INLINE_HTML_BYTES = 12 * 1024 * 1024;
export const INLINE_HTML_LIMIT_MESSAGE = '인라인 미리보기가 용량 상한을 초과했습니다. 파일 크기를 줄이거나 원격 미리보기를 사용해 주세요.';

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export class InlineHtmlLimitError extends Error {
  constructor() {
    super(INLINE_HTML_LIMIT_MESSAGE);
    this.name = 'InlineHtmlLimitError';
  }
}

const SAFE_PREVIEW_IMAGE_EXT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
};

const SAFE_PREVIEW_IMAGE_MIMES = new Set<string>([
  ...Object.values(SAFE_PREVIEW_IMAGE_EXT),
  'image/vnd.microsoft.icon',
]);

export function previewImageMimeFromExtension(ext: string): string | null {
  return SAFE_PREVIEW_IMAGE_EXT[ext.toLowerCase()] ?? null;
}

export function isAllowedPreviewImageMime(mime: string): boolean {
  return SAFE_PREVIEW_IMAGE_MIMES.has(mime.trim().toLowerCase());
}
const DEFAULT_CONCURRENCY = 6;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 12;
const DEFAULT_ASSET_TIMEOUT_MS = 10_000;
const B64_CHUNK = 8192;
const ASSET_CACHE_MAX = 48;

export interface InlineHtmlAssetsOptions {
  /** 동시 자산 조회 수 (기본 6, 1~12 클램프) */
  readonly concurrency?: number;
  /** 단일 자산 조회 타임아웃 ms (기본 10_000) */
  readonly assetTimeoutMs?: number;
  /** 세션 인메모리 캐시 사용 여부 (기본 true) */
  readonly useCache?: boolean;
  /** 처리 완료 자산 수(1..total) 콜백 */
  readonly onProgress?: (loaded: number, total: number) => void;
}

/** 세션 인메모리 캐시 — htmlPath 디렉터리 + cleanRef 키, LRU 48개 상한 */
const inlineAssetCache = new Map<string, string>();

/** 세션 자산 캐시 초기화 (테스트·재오픈 강제용) */
export function clearInlineAssetCache(): void {
  inlineAssetCache.clear();
}

function cacheGet(key: string): string | undefined {
  const value = inlineAssetCache.get(key);
  if (value === undefined) return undefined;
  // LRU 갱신: 최근 사용 항목을 맵 끝으로 이동
  inlineAssetCache.delete(key);
  inlineAssetCache.set(key, value);
  return value;
}

function cacheSet(key: string, value: string): void {
  if (inlineAssetCache.has(key)) inlineAssetCache.delete(key);
  inlineAssetCache.set(key, value);
  while (inlineAssetCache.size > ASSET_CACHE_MAX) {
    const oldest = inlineAssetCache.keys().next().value;
    if (oldest === undefined) break;
    inlineAssetCache.delete(oldest);
  }
}

function isSafeRelPath(ref: string): boolean {
  if (!ref) return false;
  if (ref.includes('..')) return false;
  if (ref.startsWith('/')) return false;
  if (/^https?:/i.test(ref)) return false;
  if (/^data:/i.test(ref)) return false;
  return STATIC_IMG_EXT_RE.test(ref);
}

function htmlDirOf(htmlPath: string): string {
  const normalized = htmlPath.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  return slash >= 0 ? normalized.slice(0, slash) : '';
}

function clampConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(value)));
}

function normalizeTimeout(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return DEFAULT_ASSET_TIMEOUT_MS;
  return value;
}

/** Uint8Array → base64: 8192바이트 청크를 배열에 모아 join('') 후 btoa */
function bytesToBase64(data: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < data.length; i += B64_CHUNK) {
    parts.push(String.fromCharCode(...data.subarray(i, i + B64_CHUNK)));
  }
  return btoa(parts.join(''));
}

/** 단일 자산 조회 — 예외는 null 처리, 타임아웃 시 타이머 정리 후 null 반환 */
async function readAssetSafe(
  readFile: (relPath: string) => Promise<Uint8Array | null>,
  relPath: string,
  timeoutMs: number,
): Promise<Uint8Array | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const readPromise = Promise.resolve()
      .then(() => readFile(relPath))
      .catch(() => null);
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    return await Promise.race([readPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * HTML 내 같은 폴더 상대 경로 이미지(src/href 속성 + JS 문자열 `'./file.ext'`)를
 * base64 data URL로 인라인 치환한다.
 * 보안 경계: `..` 탈출 · 절대/외부/data: URL은 건드리지 않는다.
 * 동시성 워커 풀·세션 캐시·자산 타임아웃으로 대용량 HTML 프리뷰 로딩을 최적화한다.
 */
export async function inlineLocalHtmlAssets(
  html: string,
  htmlPath: string,
  readFile: (relPath: string) => Promise<Uint8Array | null>,
  options?: InlineHtmlAssetsOptions,
): Promise<string> {
  if (utf8ByteLength(html) > MAX_INLINE_HTML_BYTES) throw new InlineHtmlLimitError();
  // 패턴 1: src="relative/path.ext" or href="relative/path.ext"
  // 패턴 2: JS 문자열 '././path.ext' (single-quoted, starts with ./)
  const refRe = /(?:src|href)=["']([^"']+\.(png|jpg|jpeg|webp|gif|svg|avif))["']|'(\.[^']*\.(png|jpg|jpeg|webp|gif|svg|avif))'/gi;

  const refs = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = refRe.exec(html)) !== null) {
    const ref = m[1] ?? m[3];
    if (ref && isSafeRelPath(ref)) refs.add(ref);
  }

  const toInline = [...refs].slice(0, MAX_INLINE_ASSETS);
  const total = toInline.length;
  const replacements = new Map<string, string>();
  if (total === 0) return html;

  const concurrency = clampConcurrency(options?.concurrency);
  const timeoutMs = normalizeTimeout(options?.assetTimeoutMs);
  const useCache = options?.useCache ?? true;
  const onProgress = options?.onProgress;
  const htmlDir = htmlDirOf(htmlPath);

  let nextIndex = 0;
  let loaded = 0;
  let usedBytes = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < toInline.length) {
      const ref = toInline[nextIndex++];
      if (ref === undefined) break;
      const cleanRef = ref.startsWith('./') ? ref.slice(2) : ref;
      const ext = ref.split('.').at(-1)?.toLowerCase() ?? '';
      const mime = MIME_MAP[ext] ?? 'image/png';
      const cacheKey = `${htmlDir}\u0000${cleanRef}`;

      let dataUrl = useCache ? cacheGet(cacheKey) : undefined;
      let rawBytes = 0;
      if (dataUrl === undefined) {
        const data = await readAssetSafe(readFile, cleanRef, timeoutMs);
        if (data !== null && data.length <= MAX_ASSET_BYTES) {
          rawBytes = data.length;
          dataUrl = `data:${mime};base64,${bytesToBase64(data)}`;
          if (useCache) cacheSet(cacheKey, dataUrl);
        }
      } else {
        const payload = dataUrl.slice(dataUrl.indexOf(',') + 1);
        rawBytes = Math.floor((payload.length * 3) / 4);
      }
      if (dataUrl !== undefined) {
        if (usedBytes + rawBytes > MAX_INLINE_BASE64_BYTES) throw new InlineHtmlLimitError();
        usedBytes += rawBytes;
        replacements.set(ref, dataUrl);
      }

      loaded += 1;
      onProgress?.(loaded, total);
    }
  };

  const workerCount = Math.min(concurrency, total);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  let result = html;
  for (const [ref, dataUrl] of replacements) {
    const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'g'), dataUrl);
  }
  if (utf8ByteLength(result) > MAX_INLINE_HTML_BYTES) throw new InlineHtmlLimitError();
  return result;
}
