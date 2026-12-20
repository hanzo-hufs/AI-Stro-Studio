import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ATTACHMENT_LIMITS, type AttachmentInspection, type ChatPathAttachment, type UserInputPart } from '../../../contracts/protocol-engine';

export const MAX_STAGED_IMAGE_BYTES = 5 * 1024 * 1024;

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
} as const;

export type AllowedImageMime = keyof typeof MIME_TO_EXT;

/** 매직 바이트가 선언된 이미지 MIME과 일치하는지 확인한다(임의 파일 저장 방지). */
export function matchesImageMagic(mime: AllowedImageMime, bytes: Buffer): boolean {
  if (bytes.length < 4) return false;
  switch (mime) {
    case 'image/png':
      return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
        && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/gif':
      return bytes.subarray(0, 4).toString('ascii') === 'GIF8';
    case 'image/webp':
      return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
        && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  }
}

export function attachmentsDir(userDataDir: string): string {
  return path.join(path.resolve(userDataDir), 'attachments');
}

export interface StageImageResult {
  readonly ok: boolean;
  readonly path: string | null;
  readonly error: string | null;
}

/**
 * 클립보드/드래그/파일 선택 이미지를 `%APPDATA%\AI-Stro\attachments\<uuid>.<ext>`에 안전하게 저장한다.
 * 저장된 절대 경로는 기존 C-07 `UserInputPart({ type: 'image', path })`로 4-AI에 그대로 전달된다.
 */
export async function stageChatImage(
  userDataDir: string,
  request: { readonly mime: AllowedImageMime; readonly dataBase64: string; readonly name?: string },
): Promise<StageImageResult> {
  const ext = MIME_TO_EXT[request.mime];
  if (!ext) return { ok: false, path: null, error: '지원하지 않는 이미지 형식입니다(PNG · JPG · WEBP · GIF).' };

  const cleaned = request.dataBase64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    return { ok: false, path: null, error: '이미지 데이터가 올바른 base64 형식이 아닙니다.' };
  }
  const bytes = Buffer.from(cleaned, 'base64');
  if (bytes.byteLength === 0) return { ok: false, path: null, error: '비어 있는 이미지입니다.' };
  if (bytes.byteLength > MAX_STAGED_IMAGE_BYTES) {
    return { ok: false, path: null, error: `이미지는 최대 ${MAX_STAGED_IMAGE_BYTES / 1024 / 1024}MB까지 첨부할 수 있습니다.` };
  }
  if (!matchesImageMagic(request.mime, bytes)) {
    return { ok: false, path: null, error: '이미지 헤더가 형식과 일치하지 않습니다.' };
  }

  const dir = attachmentsDir(userDataDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `${randomUUID()}${ext}`);
  await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
  return { ok: true, path: target, error: null };
}

// ---------------------------------------------------------------------------
// TASK-135 (DEC-127·DEC-128·DEC-184): 파일·폴더 원본 경로 첨부 검사
//  - 복사하지 않는다. `lstat`/`stat`/`realpath`만 쓰고 파일 내용을 읽지 않으며 폴더 안을 훑지도 않는다(폴더는 폴더 자체 메타만).
//  - 파일당 20MB 상한. 비밀 패턴은 막지 않고 한국어 경고(`secretWarning`)만 붙인다.
//  - 원본이 없으면 `missing: true`(기록·렌더가 깨지지 않게 칩을 흐리게 하는 용도).
// ---------------------------------------------------------------------------

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.csv': 'text/csv', '.html': 'text/html',
  '.zip': 'application/zip', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** 이름(파일·폴더 마지막 조각)이 비밀 정보일 수 있는 패턴. 첫 번째로 걸린 것의 설명을 경고에 쓴다. */
const SECRET_NAME_RULES: readonly { readonly test: RegExp; readonly label: string }[] = [
  { test: /^\.env(\..*)?$/i, label: '.env 환경 변수 파일' },
  { test: /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?$/i, label: '개인키(id_rsa 등)' },
  { test: /\.(?:pem|key|p12|pfx|jks|keystore|ppk)$/i, label: '인증서·개인키 파일(.pem·.key 등)' },
  { test: /^credentials?(?:\..*)?$/i, label: '접속 정보(credentials)' },
  { test: /^\.(?:npmrc|netrc|pgpass|git-credentials)$/i, label: '접속 정보 설정 파일' },
  { test: /\.kdbx$/i, label: '비밀번호 보관함 파일' },
  { test: /secret/i, label: '이름에 secret이 들어 있는 항목' },
  { test: /token/i, label: '이름에 token이 들어 있는 항목' },
];
/** 경로의 어느 조각이든 이 이름이면(그 폴더 안의 파일 포함) 비밀 보관 위치로 본다. */
const SECRET_SEGMENTS: ReadonlySet<string> = new Set(['.ssh', '.aws', '.gnupg', '.kube']);

/** 윈도에서 같은 파일을 가리키는 이름 변형(대체 데이터 스트림 `.env:x`, 끝의 점·공백 `.env `)을 걷어 낸 비교용 이름. */
function comparableSegment(segment: string): string {
  const colon = segment.indexOf(':', 1);
  return (colon > 0 ? segment.slice(0, colon) : segment).replace(/[. ]+$/, '');
}

/** 비밀 패턴에 걸리면 한국어 경고 문구, 아니면 undefined. 파일 내용은 보지 않고 경로 이름만 본다. */
export function secretWarningFor(fullPath: string): string | undefined {
  const segments = fullPath.split(/[\\/]+/).filter((part) => part !== '').map((part, index, all) => (index === 0 && /^[A-Za-z]:$/.test(part) ? part : comparableSegment(part) || (all[index] ?? part)));
  const name = segments.at(-1) ?? '';
  const nameRule = SECRET_NAME_RULES.find((rule) => rule.test.test(name));
  const segment = segments.find((part) => SECRET_SEGMENTS.has(part.toLowerCase()));
  const label = nameRule?.label ?? (segment === undefined ? undefined : `${segment} 보관 위치`);
  return label === undefined ? undefined : `비밀 정보가 들어 있을 수 있는 ${label}입니다. 첨부하면 AI가 이 경로의 내용을 읽을 수 있으니 꼭 필요한 경우에만 첨부하세요.`;
}

/** 네트워크 드라이브·끊긴 SMB 경로에서 `lstat`이 오래 매달려 앱 전체 파일 입출력을 막지 않도록 하는 응답 대기 상한(밀리초). */
const FS_TIMEOUT_MS = 2_000;
/** 한 번에 `lstat`을 거는 경로 수(스레드 풀을 독점하지 않는다). */
const FS_CONCURRENCY = 8;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(Object.assign(new Error('경로 응답 시간 초과'), { code: 'ETIMEDOUT' })); }, FS_TIMEOUT_MS);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

/** 순서를 지키며 동시에 `limit`개까지만 실행한다. */
async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next; index < items.length; index = next) { next = index + 1; results[index] = await run(items[index] as T, index); }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

function rejectedItem(rawPath: string, reason: string): AttachmentInspection {
  const shown = rawPath.slice(0, ATTACHMENT_LIMITS.maxPathChars);
  return { kind: 'file', path: shown, name: path.basename(shown) || shown.slice(0, 80), rejected: reason };
}

function itemName(resolved: string): string {
  return path.basename(resolved) || resolved;
}

/**
 * 경로 하나를 검사한다(내용 읽기·복사 없음). 던지지 않는다.
 * 반환: 첨부 메타(+ 첨부할 수 없으면 `rejected`). 원본이 없으면 `missing: true`로 돌려주고 거부하지는 않는다(과거 기록·지워진 파일을 위해).
 */
export async function inspectAttachmentPath(rawPath: unknown): Promise<AttachmentInspection> {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return rejectedItem(typeof rawPath === 'string' ? rawPath : '', '경로가 비어 있습니다.');
  if (rawPath.length > ATTACHMENT_LIMITS.maxPathChars) return rejectedItem(rawPath, '경로가 너무 깁니다.');
  if (/[\x00-\x1f\x7f]/.test(rawPath)) return rejectedItem(rawPath, '경로에 제어 문자가 있어 첨부할 수 없습니다.');
  if (!path.isAbsolute(rawPath)) return rejectedItem(rawPath, '절대 경로만 첨부할 수 있습니다.');
  // 장치·파이프·특수 접두(`\\.\pipe\x`·`\\?\GLOBALROOT\…`)는 열지 않는다. `\\?\C:\…`(드라이브 경로)만 허용한다.
  if (/^\\\\[.?]\\/.test(rawPath) && !/^\\\\\?\\[A-Za-z]:\\/.test(rawPath)) return rejectedItem(rawPath, '장치나 특수 경로는 첨부할 수 없습니다.');
  const resolved = path.resolve(rawPath);
  const name = itemName(resolved);
  let info;
  try {
    info = await withTimeout(lstat(resolved));
    if (info.isSymbolicLink()) info = await withTimeout(stat(resolved)); // 링크는 가리키는 대상의 종류·크기를 본다(경로는 사용자가 고른 그대로 둔다)
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: /[\\/]$/.test(rawPath) ? 'folder' : 'file', path: resolved, name, missing: true };
    if (code === 'ETIMEDOUT') return rejectedItem(resolved, '경로가 응답하지 않아(네트워크 드라이브 등) 첨부할 수 없습니다.');
    return rejectedItem(resolved, '이 경로를 읽을 권한이 없거나 열 수 없습니다.');
  }
  const warnReal = async (): Promise<string | undefined> => {
    try { const real = await withTimeout(realpath(resolved)); return real === resolved ? undefined : secretWarningFor(real); } catch { return undefined; }
  };
  const secretWarning = secretWarningFor(resolved) ?? await warnReal();
  const withWarning = secretWarning === undefined ? {} : { secretWarning };
  if (info.isDirectory()) return { kind: 'folder', path: resolved, name, ...withWarning };
  if (!info.isFile()) return rejectedItem(resolved, '일반 파일이나 폴더가 아니라 첨부할 수 없습니다.');
  if (info.size > ATTACHMENT_LIMITS.maxFileBytes) {
    return { ...rejectedItem(resolved, `파일이 ${ATTACHMENT_LIMITS.maxFileBytes / 1024 / 1024}MB를 넘어 첨부할 수 없습니다(${(info.size / 1024 / 1024).toFixed(1)}MB).`), sizeBytes: info.size, ...withWarning };
  }
  const ext = path.extname(resolved).toLowerCase();
  const common = { path: resolved, name, sizeBytes: info.size, ...(ext === '' ? {} : { ext }), ...withWarning };
  const mime = MIME_BY_EXTENSION[ext];
  const imageLike = IMAGE_EXTENSIONS.has(ext) && info.size > 0 && info.size <= MAX_STAGED_IMAGE_BYTES;
  return { kind: imageLike ? 'image' : 'file', ...common, ...(mime === undefined ? {} : { mime }) };
}

/** 여러 경로를 한꺼번에 검사한다. 같은 경로는 한 번만, 한도(`maxPaths`) 밖은 거부 항목으로 돌려준다. */
export async function inspectAttachmentPaths(paths: readonly unknown[]): Promise<AttachmentInspection[]> {
  const seen = new Set<string>();
  const unique = paths.filter((value) => {
    const key = typeof value === 'string' ? value : null;
    if (key === null) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return mapLimited(unique, FS_CONCURRENCY, async (value, index) => (index >= ATTACHMENT_LIMITS.maxPaths
    ? rejectedItem(typeof value === 'string' ? value : '', `한 번에 ${ATTACHMENT_LIMITS.maxPaths}개까지 첨부할 수 있습니다.`)
    : inspectAttachmentPath(value)));
}

/**
 * `chat:pick-attachments`의 본체: 선택 창(`pick`)이 돌려준 경로를 검사해 돌려준다. 취소하면 빈 목록, 창을 열 수 없으면 `ok: false`와 안내 문구(오류 원문은 `onError`로만 보낸다).
 */
export async function pickAndInspectAttachments(
  pick: (mode: 'file' | 'folder') => Promise<{ readonly canceled: boolean; readonly paths: readonly string[] }>,
  mode: 'file' | 'folder',
  onError?: (error: unknown) => void,
): Promise<{ readonly ok: boolean; readonly canceled: boolean; readonly items: readonly AttachmentInspection[]; readonly error: string | null }> {
  try {
    const picked = await pick(mode);
    if (picked.canceled || picked.paths.length === 0) return { ok: true, canceled: true, items: [], error: null };
    return { ok: true, canceled: false, items: await inspectAttachmentPaths(picked.paths), error: null };
  } catch (error) {
    try { onError?.(error); } catch { /* 기록 실패가 응답을 막지 않는다 */ }
    return { ok: false, canceled: false, items: [], error: '파일 선택 창을 열 수 없습니다.' };
  }
}

/**
 * 사용자 전송 입력의 파일·폴더 조각을 메인이 다시 검사한 값으로 채운다(렌더러가 준 이름·크기·경고는 버린다).
 * 이미지 확장자의 작은 파일은 기존 이미지 조각으로 바꾼다. 원본이 없으면 `missing`으로 두고 보낸다(참조 문구에 "원본 없음"이 들어간다).
 * 20MB 초과·종류 불가·한도 초과면 `ok: false`와 이유(한국어)를 돌려주고 아무것도 보내지 않는다.
 */
export async function prepareAttachmentParts(parts: readonly UserInputPart[]): Promise<{ readonly ok: true; readonly parts: readonly UserInputPart[] } | { readonly ok: false; readonly message: string }> {
  const pathParts = parts.filter((part) => part.type === 'file' || part.type === 'folder');
  if (pathParts.length === 0) return { ok: true, parts };
  if (pathParts.length > ATTACHMENT_LIMITS.maxPaths) return { ok: false, message: `한 번에 ${ATTACHMENT_LIMITS.maxPaths}개까지 첨부할 수 있습니다.` };
  const prepared: UserInputPart[] = [];
  for (const part of parts) {
    if (part.type !== 'file' && part.type !== 'folder') { prepared.push(part); continue; }
    const inspected = await inspectAttachmentPath(part.path);
    if (inspected.rejected !== undefined) return { ok: false, message: `${inspected.name}: ${inspected.rejected}` };
    // 비밀 이름의 이미지는 이미지 조각(드라이버가 내용을 읽어 올리는 경로)으로 바꾸지 않고 경고가 붙은 파일 참조로 둔다.
    if (inspected.kind === 'image' && inspected.secretWarning === undefined) { prepared.push({ type: 'image', path: inspected.path }); continue; }
    prepared.push({
      type: inspected.kind === 'image' ? 'file' : inspected.kind, path: inspected.path, name: inspected.name,
      ...(inspected.ext === undefined ? {} : { ext: inspected.ext }), ...(inspected.sizeBytes === undefined ? {} : { sizeBytes: inspected.sizeBytes }),
      ...(inspected.mime === undefined ? {} : { mime: inspected.mime }), ...(inspected.secretWarning === undefined ? {} : { secretWarning: inspected.secretWarning }),
      ...(inspected.missing === true ? { missing: true as const } : {}),
    });
  }
  return { ok: true, parts: prepared };
}

/**
 * 저장된 기록의 파일·폴더 첨부가 지금도 있는지 다시 본다(`lstat`만). 있으면 `missing`을 지우고 없으면 `true`로 둔다.
 * 기록 조회가 깨지지 않도록 어떤 오류도 던지지 않는다(권한 오류·응답 없음 등 알 수 없으면 저장된 값을 유지한다).
 * 네트워크 경로(`\\서버\공유`)는 열어 보지 않고 저장된 값을 그대로 둔다(끊긴 서버에 기록 조회가 매달리거나 인증 정보를 보내지 않게). 동시에 `FS_CONCURRENCY`개까지, 각 `FS_TIMEOUT_MS` 안에서만 본다.
 */
export async function refreshAttachmentMissing(attachments: readonly ChatPathAttachment[]): Promise<readonly ChatPathAttachment[]> {
  return mapLimited(attachments, FS_CONCURRENCY, async (attachment): Promise<ChatPathAttachment> => {
    if (attachment.path.startsWith('\\\\') || attachment.path.startsWith('//')) return attachment;
    try {
      await withTimeout(lstat(attachment.path));
      if (attachment.missing !== true) return attachment;
      const { missing: _missing, ...rest } = attachment;
      return rest;
    } catch (error) {
      const code = errorCode(error);
      return (code === 'ENOENT' || code === 'ENOTDIR') && attachment.missing !== true ? { ...attachment, missing: true } : attachment;
    }
  });
}
