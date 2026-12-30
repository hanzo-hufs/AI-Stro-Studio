import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { IpcInvokeMap } from '../../../contracts/ipc-channels';
import { PREVIEW_MAX_BYTES, previewKindFromPath, type PreviewKind } from '../../../contracts/preview-viewer';
import { inside, workspaceRelativePath } from '../hub-watcher/workspace-path';
import { mimeForPath } from './mime';

/**
 * C-02 preview:read 메인 측 보안 경계(TASK-014 §4-1 "파일 프로토콜" 항목).
 * - 허용 루트(활성 프로젝트 작업 폴더) 안의 프리뷰 종류 파일만 읽는다.
 * - 경로 정규화 → 상위 이동·UNC·대체 데이터 스트림 거부 → realpath로 심볼릭 링크·junction 탈출 차단
 *   → 실제로 연 파일의 크기를 다시 재서 PREVIEW_MAX_BYTES와 비교한다(렌더러가 알려 준 크기는 믿지 않는다).
 */

export type PreviewReadResult = IpcInvokeMap['preview:read']['response'];
export type PreviewAssetReadResult = PreviewReadResult
  | (Extract<PreviewReadResult, { ok: true }> & { readonly contentRange: string })
  | { readonly ok: false; readonly reason: 'range-not-satisfiable'; readonly size: number };
type FailReason = Extract<PreviewReadResult, { ok: false }>['reason'];
export type ResolvedPreviewPath =
  | { readonly ok: true; readonly resolved: string; readonly kind: PreviewKind }
  | { readonly ok: false; readonly reason: FailReason };

const MAX_PATH_CHARS = 32_767;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const fail = (reason: FailReason) => ({ ok: false, reason }) as const;

const STATIC_MIME: ReadonlyMap<string, string> = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
]);
const SECRET_NAME = /^\.|^(?:id_rsa|id_ed25519)|(?:^|[._-])(?:secret|secrets|token|tokens|credential|credentials|service[-_]?account)(?:[._-]|$)|\.(?:env|pem|key|p12|pfx)$/i;

export async function readPreviewStaticAsset(
  entryPath: string, encodedPath: string, validateWorkspaceEntry: () => Promise<boolean>,
): Promise<PreviewAssetReadResult> {
  let relative: string;
  try {
    relative = decodeURIComponent(encodedPath);
  } catch {
    return fail('not-allowed');
  }
  if (relative.length > MAX_PATH_CHARS || /[\\:%]/.test(relative) || CONTROL_CHARS.test(relative)) return fail('not-allowed');
  const parts = relative.split('/');
  if (parts.some((part) => !part || part === '..' || /[. ]$/.test(part) || SECRET_NAME.test(part))) return fail('not-allowed');
  const mime = STATIC_MIME.get(path.extname(relative).toLowerCase());
  if (mime === undefined) return fail('not-found');
  const root = path.dirname(entryPath);
  const file = path.resolve(root, relative);
  if (!inside(root, file)) return fail('not-allowed');

  return readResolvedAsset(async () => {
    if (!(await validateWorkspaceEntry())) return fail('not-allowed');
    return resolvePreviewPath([root], file, mime.startsWith('image/') ? 'image' : 'web');
  }, undefined, PREVIEW_MAX_BYTES, mime);
}

/** 절대 경로의 각 구성 요소 검사: '..', 끝 점·공백(Windows가 지워 다른 이름이 됨), 드라이브 뒤 ':'(대체 데이터 스트림). */
function safeAbsolute(value: string): string | null {
  if (/^[\\/]{2}/.test(value) || !path.isAbsolute(value)) return null;
  const parsed = path.parse(path.normalize(value));
  const rest = value.slice(parsed.root.length);
  if (rest.includes(':')) return null;
  const parts = rest.split(/[\\/]/).filter((part) => part !== '');
  if (parts.some((part) => part === '..' || part === '.' || /[. ]$/.test(part))) return null;
  return path.resolve(value);
}

function candidates(roots: readonly string[], requested: unknown): { root: string; file: string }[] | null {
  if (typeof requested !== 'string' || requested === '' || requested.length > MAX_PATH_CHARS || CONTROL_CHARS.test(requested)) return null;
  if (path.isAbsolute(requested) || /^[\\/]/.test(requested)) {
    const file = safeAbsolute(requested);
    if (file === null) return null;
    return roots.map((root) => ({ root: path.resolve(root), file })).filter(({ root, file: f }) => inside(root, f));
  }
  const relative = workspaceRelativePath(requested);
  if (relative === null) return null;
  return roots.map((root) => ({ root: path.resolve(root), file: path.resolve(root, relative) }));
}

/** 허용 루트 안의 실제 파일 경로와 프리뷰 종류를 돌려준다. 파일은 열지 않는다. */
export async function resolvePreviewPath(
  roots: readonly string[], requested: unknown, staticKind?: 'image' | 'web',
): Promise<ResolvedPreviewPath> {
  let list: { root: string; file: string }[] | null;
  try {
    list = candidates(roots, requested);
  } catch {
    // 비정상 경로 문자열·루트 입력이 예외로 전파되지 않게 거부 결과로 환원한다.
    return fail('not-allowed');
  }
  if (list === null || list.length === 0) return fail('not-allowed');
  const kind = staticKind ?? previewKindFromPath(list[0]!.file);
  if (kind === null) return fail('unsupported');
  let sawMissing = false;
  for (const { root, file } of list) {
    let realRoot: string;
    let realFile: string;
    try {
      realRoot = await realpath(root);
    } catch {
      continue;
    }
    try {
      realFile = await realpath(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') sawMissing = true;
      continue;
    }
    // 링크·junction이 루트 밖을 가리키거나, 실제 대상의 종류가 요청과 다르면 거부한다.
    if (!inside(realRoot, realFile)) return fail('not-allowed');
    if (staticKind === undefined ? previewKindFromPath(realFile) !== kind : realRoot !== root || realFile !== file) {
      return fail('not-allowed');
    }
    // 하드링크(nlink>1)는 루트 밖 파일과 같은 실체일 수 있으므로 거부한다(보안 리뷰 L1).
    try {
      if ((await stat(realFile)).nlink > 1) return fail('not-allowed');
    } catch {
      return fail('not-found');
    }
    return { ok: true, resolved: realFile, kind };
  }
  return fail(sawMissing ? 'not-found' : 'not-allowed');
}

/** 검증 후 읽기. limits는 테스트용 주입점이며 기본은 C-06 PREVIEW_MAX_BYTES. */
export function readPreviewFile(
  roots: readonly string[],
  requested: unknown,
  limits: Readonly<Record<PreviewKind, number>> = PREVIEW_MAX_BYTES,
): Promise<PreviewReadResult> {
  return readPreviewAsset(roots, requested, undefined, limits);
}

function byteRange(value: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match) return null;
  const first = match[1] ?? '';
  const last = match[2] ?? '';
  if (first === '' && last === '') return null;
  const start = first === '' ? Math.max(0, size - Number(last)) : Number(first);
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return start <= end ? { start, end } : null;
}

export function readPreviewAsset(
  roots: readonly string[], requested: unknown, range?: undefined, limits?: Readonly<Record<PreviewKind, number>>,
): Promise<PreviewReadResult>;
export function readPreviewAsset(
  roots: readonly string[], requested: unknown, range: string | undefined, limits?: Readonly<Record<PreviewKind, number>>,
): Promise<PreviewAssetReadResult>;
export async function readPreviewAsset(
  roots: readonly string[], requested: unknown, range: string | undefined,
  limits: Readonly<Record<PreviewKind, number>> = PREVIEW_MAX_BYTES,
): Promise<PreviewAssetReadResult> {
  return readResolvedAsset(() => resolvePreviewPath(roots, requested), range, limits);
}

async function readResolvedAsset(
  resolveTarget: () => Promise<ResolvedPreviewPath>, range: string | undefined,
  limits: Readonly<Record<PreviewKind, number>>, staticMime?: string,
): Promise<PreviewAssetReadResult> {
  const target = await resolveTarget();
  if (!target.ok) return target;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(target.resolved, 'r');
    const opened = await handle.stat();
    if (!opened.isFile()) return fail('not-found');
    // 검증한 경로와 실제로 연 파일이 같은지(검사-사용 사이 교체 방지).
    const verified = await resolveTarget();
    if (!verified.ok || verified.resolved !== target.resolved) return fail('not-allowed');
    const checked = await stat(verified.resolved);
    if (checked.dev !== opened.dev || checked.ino !== opened.ino || opened.nlink > 1) return fail('not-allowed');
    if (opened.size > (limits[target.kind] ?? 0)) return fail('too-large');
    let start = 0;
    let length = opened.size;
    let contentRange: string | undefined;
    if (range !== undefined && (target.kind === 'video' || target.kind === 'audio')) {
      const part = byteRange(range, opened.size);
      if (part === null) return { ok: false, reason: 'range-not-satisfiable', size: opened.size };
      start = part.start;
      length = part.end - part.start + 1;
      contentRange = `bytes ${part.start}-${part.end}/${opened.size}`;
    }
    if (!Number.isSafeInteger(length) || length < 0 || length > (limits[target.kind] ?? 0)) return fail('too-large');
    const data = new Uint8Array(length);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, start + offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== data.length) return fail('read-failed');
    return { ok: true, kind: target.kind, mime: staticMime ?? mimeForPath(target.resolved), data,
      ...(contentRange === undefined ? {} : { contentRange }) };
  } catch (error) {
    return fail((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-found' : 'read-failed');
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
