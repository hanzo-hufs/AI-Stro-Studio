import { createHash, randomUUID } from 'node:crypto';
import {
  createReadStream, createWriteStream, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { DriveBackupFileEntry, DriveBackupRecord, DriveBackupSettings, IpcInvokeMap } from '../../../contracts/ipc-channels';
import { GOOGLE_TOKEN_URL, replaceFile, resolveAccessToken, type DriveTokenStore } from './token-store';

const DRIVE = 'https://www.googleapis.com';
export const ALLOWED_DRIVE_HOSTS: readonly string[] = Object.freeze([new URL(DRIVE).hostname, new URL(GOOGLE_TOKEN_URL).hostname]);
const CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
const MAX_MANIFEST_RECORDS = 50;
const MAX_MANIFEST_FILES = 1_000;
const DRIVE_ID = /^[A-Za-z0-9_-]{3,128}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const UNSAFE = /^(?:\.git|node_modules|\.env(?:\..*)?|.*\.env|\.(?:envrc|npmrc|pypirc|netrc|htpasswd|aws|ssh)|id_(?:rsa|ed25519|ecdsa|dsa).*|credentials.*|.*secret.*|.*\.(?:pem|key|p12|pfx|token|ppk|jks|keystore|kdbx|ovpn)|remote-totp\.bin|drive-oauth\.bin)$/i;
const DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
type Reply<C extends keyof IpcInvokeMap> = IpcInvokeMap[C]['response'];

function segments(path: string): string[] {
  return path.split(/[\\/]/);
}

export function isForbiddenBackupPath(path: string): boolean {
  return segments(path).some(part => !part || /[. ]$/.test(part) || /[<>:"|?*\x00-\x1f]/.test(part)
    || UNSAFE.test(part) || DEVICE.test(part) || /^[^~]{1,6}~\d+(?:\.|$)/i.test(part));
}

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

// 각 경로 성분을 확인해서 링크를 통과하거나 특수 파일을 열지 않는다.
function checkedPath(root: string, path: string): string {
  if (isForbiddenBackupPath(path)) throw new Error('허용되지 않는 파일 경로입니다.');
  let current = root;
  const parts = segments(path);
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = stat(current);
    if (info && (info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()))) {
      throw new Error('허용되지 않는 파일 유형입니다.');
    }
  }
  return current;
}

function directory(path: string, create = false): string {
  const parent = dirname(path);
  if (parent !== path) directory(parent, create);
  if (!stat(path) && create) {
    try { mkdirSync(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const info = stat(path);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error('유효한 디렉터리가 필요합니다.');
  return path;
}

function workspace(path: string): string {
  return realpathSync(directory(resolve(path)));
}

function contains(root: string, target: string): boolean {
  const rel = relative(root, target);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\');
}

function localRoot(path: string | undefined, root: string, userData: string): string {
  if (!path || !isAbsolute(path) || /^[\\/]{2}/.test(path) || /^[\\/](?![\\/])/.test(path) && process.platform === 'win32'
    || segments(path).some(part => part === '..' || /[. ]$/.test(part))) throw new Error('유효한 로컬 백업 경로가 필요합니다.');
  const systemPaths = [
    '/etc', '/usr', process.env.SystemRoot, 'C:/Windows',
    process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432,
    process.env.ProgramData, process.env.APPDATA, process.env.LOCALAPPDATA,
  ].filter((value): value is string => Boolean(value));
  const resolvedUserData = resolve(userData);
  const userDataPaths = [resolvedUserData];
  try { userDataPaths.push(realpathSync(resolvedUserData)); } catch { /* userData 미생성 시 resolved 경로만 사용 */ }
  const unsafe = (candidate: string) => dirname(candidate) === candidate
    || systemPaths.some(system => {
      const normal = (value: string) => value.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
      return normal(candidate) === normal(system) || normal(candidate).startsWith(normal(system) + '/');
    })
    || userDataPaths.some(dir => contains(dir, candidate) || contains(candidate, dir))
    || segments(candidate).some(part => /^system32$/i.test(part));
  const normalized = resolve(path);
  if (unsafe(normalized) || contains(root, normalized)) throw new Error('허용되지 않는 로컬 백업 위치입니다.');
  const canonical = realpathSync(directory(normalized));
  if (unsafe(canonical) || contains(root, canonical)) throw new Error('허용되지 않는 로컬 백업 위치입니다.');
  return canonical;
}

function matchSegment(pattern: string, value: string): boolean {
  let p = 0;
  let v = 0;
  let starP = -1;
  let starV = 0;
  while (v < value.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === value[v])) {
      p += 1;
      v += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      starP = p;
      starV = v;
      p += 1;
    } else if (starP !== -1) {
      p = starP + 1;
      starV += 1;
      v = starV;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p += 1;
  return p === pattern.length;
}

function compileExclusion(raw: string): (targetSegs: readonly string[]) => boolean {
  const collapsed: string[] = [];
  for (const part of raw.replace(/\\/g, '/').toLowerCase().split('/')) {
    if (!part) continue;
    const normalized = part === '**' ? '**' : part.replace(/\*{2,}/g, '*');
    if (normalized === '**' && collapsed.at(-1) === '**') continue;
    collapsed.push(normalized);
  }
  if (collapsed.length === 0) return () => false;
  return (targetSegs: readonly string[]) => {
    let p = 0;
    let t = 0;
    let starP = -1;
    let starT = 0;
    while (t < targetSegs.length) {
      if (p < collapsed.length && collapsed[p] === '**') {
        starP = p;
        starT = t;
        p += 1;
      } else if (p < collapsed.length && matchSegment(collapsed[p]!, targetSegs[t]!)) {
        p += 1;
        t += 1;
      } else if (starP !== -1) {
        p = starP + 1;
        starT += 1;
        t = starT;
      } else {
        return false;
      }
    }
    while (p < collapsed.length && collapsed[p] === '**') p += 1;
    return p === collapsed.length;
  };
}

export function scanLargeFiles(options: {
  workspaceRoot: string;
  minFileSizeMb?: number;
  includePaths?: readonly string[];
  excludePatterns?: readonly string[];
}): Reply<'drive-backup:scan'> {
  let skippedSecrets = 0;
  try {
    const root = workspace(options.workspaceRoot);
    const minMb = options.minFileSizeMb ?? 10;
    if (!Number.isFinite(minMb) || minMb < 1 || minMb > 10240) throw new Error('잘못된 파일 크기 기준입니다.');
    const exclusions = (options.excludePatterns ?? []).map(compileExclusion);
    const files = new Map<string, Reply<'drive-backup:scan'>['files'][number]>();
    const visit = (path: string, explicit = false): void => {
      if (isForbiddenBackupPath(path)) { skippedSecrets += 1; return; }
      const parts = segments(path);
      const normalized = parts.join('/');
      const lowerParts = parts.map(part => part.toLowerCase());
      const basename = lowerParts.at(-1) ?? '';
      if (exclusions.some(match => match(lowerParts) || match([basename]))) return;
      const absolute = join(root, normalized);
      const info = stat(absolute);
      if (info?.isSymbolicLink()) { skippedSecrets += 1; return; }
      if (info?.isDirectory() && !explicit) {
        for (const name of readdirSync(absolute)) visit(normalized + '/' + name);
      } else if (info?.isFile() && (explicit || info.size >= minMb * 1024 * 1024)) {
        files.set(normalized, { relativePath: normalized, sizeBytes: info.size, mtimeIso: info.mtime.toISOString() });
      }
    };
    if (options.includePaths) {
      for (const path of options.includePaths) {
        try { checkedPath(root, path); } catch { skippedSecrets += 1; continue; }
        visit(path, true);
      }
    } else {
      for (const name of readdirSync(root)) visit(name);
    }
    return { ok: true, files: [...files.values()], totalBytes: [...files.values()].reduce((sum, file) => sum + file.sizeBytes, 0), skippedSecrets, error: null };
  } catch {
    return { ok: false, files: [], totalBytes: 0, skippedSecrets, error: '워크스페이스를 스캔할 수 없습니다.' };
  }
}

function tempPath(target: string): string {
  return join(dirname(target), '.ai-stro-' + randomUUID() + '.tmp');
}

function isValidManifestFile(item: unknown): item is DriveBackupFileEntry {
  if (typeof item !== 'object' || item === null) return false;
  const file = item as Record<string, unknown>;
  return typeof file.relativePath === 'string' && file.relativePath.length > 0
    && typeof file.sizeBytes === 'number' && Number.isSafeInteger(file.sizeBytes) && file.sizeBytes >= 0
    && typeof file.sha256 === 'string' && SHA256.test(file.sha256)
    && typeof file.deduplicated === 'boolean'
    && (file.remoteFileId === undefined || (typeof file.remoteFileId === 'string' && DRIVE_ID.test(file.remoteFileId)));
}

function isValidManifestRecord(item: unknown): item is DriveBackupRecord {
  if (typeof item !== 'object' || item === null) return false;
  const record = item as Record<string, unknown>;
  return typeof record.backupId === 'string' && record.backupId.length > 0
    && typeof record.projectId === 'string' && record.projectId.length > 0
    && typeof record.createdAt === 'string' && record.createdAt.length > 0
    && (record.mode === 'local-folder' || record.mode === 'google-drive')
    && typeof record.targetSummary === 'string'
    && typeof record.totalBytes === 'number' && Number.isFinite(record.totalBytes) && record.totalBytes >= 0
    && typeof record.deduplicatedCount === 'number' && Number.isFinite(record.deduplicatedCount) && record.deduplicatedCount >= 0
    && Array.isArray(record.files) && record.files.length <= MAX_MANIFEST_FILES
    && record.files.every(isValidManifestFile);
}

function readManifest(path: string): DriveBackupRecord[] {
  const info = stat(path);
  if (!info) return [];
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('백업 이력 경로가 안전하지 않습니다.');
  if (info.size > MAX_MANIFEST_BYTES) throw new Error('백업 이력 파일 크기가 상한을 초과했습니다.');
  const records: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(records) || records.length > MAX_MANIFEST_RECORDS || !records.every(isValidManifestRecord)) {
    throw new Error('백업 이력 형식이 잘못되었습니다.');
  }
  return records;
}

function recordBackup(path: string, record: DriveBackupRecord): void {
  directory(dirname(path));
  const records = readManifest(path);
  const temp = tempPath(path);
  try {
    writeFileSync(temp, JSON.stringify([record, ...records].slice(0, MAX_MANIFEST_RECORDS)), { flag: 'wx', flush: true, mode: 0o600 });
    replaceFile(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

async function digest(source: Readable, temp?: string, maxBytes?: number) {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const collect = (chunk: Buffer) => {
    sizeBytes += chunk.length;
    if (maxBytes !== undefined && sizeBytes > maxBytes) {
      throw new Error('복원 스트림 크기가 예상 상한을 초과했습니다.');
    }
    hash.update(chunk);
  };
  if (temp) {
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        try {
          collect(chunk);
          done(null, chunk);
        } catch (error) {
          source.destroy(error as Error);
          done(error as Error);
        }
      },
    });
    await pipeline(source, meter, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
  } else {
    try {
      for await (const chunk of source) collect(chunk);
    } catch (error) {
      source.destroy(error as Error);
      throw error;
    }
  }
  return { sha256: hash.digest('hex'), sizeBytes };
}

async function saveBlob(source: string, blobs: string, assertActive: () => void) {
  const temp = tempPath(join(blobs, 'blob'));
  try {
    const result = await digest(createReadStream(source));
    const target = checkedPath(blobs, result.sha256);
    if (stat(target)?.size === result.sizeBytes) {
      const existing = await digest(createReadStream(target));
      if (existing.sha256 === result.sha256) return { ...result, deduplicated: true };
    }
    assertActive();
    const copied = await digest(createReadStream(source), temp);
    if (copied.sha256 !== result.sha256 || copied.sizeBytes !== result.sizeBytes) {
      throw new Error('백업하는 동안 원본 파일이 변경되었습니다.');
    }
    directory(blobs);
    assertActive();
    replaceFile(temp, checkedPath(blobs, result.sha256));
    return { ...result, deduplicated: false };
  } finally { rmSync(temp, { force: true }); }
}

function driveUrl(value: string): URL {
  const url = new URL(value);
  if (url.origin !== DRIVE || url.username || url.password || url.hash) throw new Error('허용되지 않는 Google Drive 주소입니다.');
  return url;
}

function driveRequest(fetchImpl: typeof fetch, token: string) {
  return async (value: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('authorization', 'Bearer ' + token);
    // Drive는 Location 없는 308을 업로드 진행 응답으로 사용한다.
    const response = await fetchImpl(driveUrl(value).href, { ...init, headers, redirect: 'manual' });
    if (response.redirected || response.type === 'opaqueredirect'
      || (response.status >= 300 && response.status < 400 && (response.status !== 308 || response.headers.has('location')))) {
      throw new Error('Google Drive 리다이렉트가 차단되었습니다.');
    }
    return response;
  };
}

async function driveId(response: Response): Promise<string> {
  if (!response.ok) throw new Error('Google Drive 요청에 실패했습니다.');
  const { id } = await response.json() as { id?: unknown };
  if (typeof id !== 'string' || !DRIVE_ID.test(id)) throw new Error('Google Drive 파일 ID가 잘못되었습니다.');
  return id;
}

async function defaultDriveFolder(request: ReturnType<typeof driveRequest>): Promise<string> {
  const params = new URLSearchParams({
    q: "'root' in parents and trashed = false and name = 'AI-Stro-Backups' and mimeType = 'application/vnd.google-apps.folder'",
    fields: 'files(id)',
    pageSize: '1',
  });
  const response = await request(DRIVE + '/drive/v3/files?' + params);
  if (!response.ok) throw new Error('Google Drive 폴더 조회에 실패했습니다.');
  const { files } = await response.json() as { files?: { id: string }[] };
  const existing = files?.[0]?.id;
  if (existing && DRIVE_ID.test(existing)) return existing;
  return driveId(await request(DRIVE + '/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'AI-Stro-Backups', mimeType: 'application/vnd.google-apps.folder' }),
  }));
}

async function upload(source: string, path: string, folderId: string, request: ReturnType<typeof driveRequest>, assertActive: () => void) {
  const file = await open(source, 'r');
  try {
    const { size: sizeBytes } = await file.stat();
    const initiation = await request(DRIVE + '/upload/drive/v3/files?uploadType=resumable', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-upload-content-length': String(sizeBytes), 'x-upload-content-type': 'application/octet-stream' },
      body: JSON.stringify({ name: segments(path).at(-1), parents: [folderId] }),
    });
    const location = initiation.headers.get('location');
    if (!initiation.ok || !location) throw new Error('업로드 세션을 만들 수 없습니다.');
    const session = driveUrl(location).href;
    const hash = createHash('sha256');
    let start = 0;
    do {
      assertActive();
      const chunk = new Uint8Array(Math.min(CHUNK_SIZE, sizeBytes - start));
      let filled = 0;
      while (filled < chunk.length) {
        const { bytesRead } = await file.read(chunk, filled, chunk.length - filled, start + filled);
        if (!bytesRead) throw new Error('백업하는 동안 원본 파일이 변경되었습니다.');
        filled += bytesRead;
      }
      const next = start + filled;
      hash.update(chunk);
      const response = await request(session, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(filled),
          ...(sizeBytes ? { 'content-range': `bytes ${start}-${next - 1}/${sizeBytes}` } : {}) },
        body: chunk,
      });
      if (response.status === 308 && next < sizeBytes) {
        const range = response.headers.get('range');
        if (range && range !== `bytes=0-${next - 1}`) throw new Error('Google Drive가 청크 전체를 수신하지 못했습니다.');
        start = next;
        continue;
      }
      if (next === sizeBytes && (response.status === 200 || response.status === 201)) {
        return { sizeBytes, sha256: hash.digest('hex'), remoteFileId: await driveId(response), deduplicated: false };
      }
      throw new Error('Google Drive 업로드를 완료할 수 없습니다.');
    } while (start < sizeBytes);
    throw new Error('Google Drive 업로드를 완료할 수 없습니다.');
  } finally { await file.close(); }
}

export function createDriveBackupService(options: {
  userData: string;
  tokenStore: DriveTokenStore;
  isEstopActive: () => boolean;
  fetchImpl?: typeof fetch;
}) {
  const { userData, tokenStore, isEstopActive, fetchImpl = fetch } = options;
  const assertActive = () => {
    if (isEstopActive() !== false) throw new Error('E-STOP이 활성화되어 있습니다.');
  };
  const request = async () => {
    let token = await resolveAccessToken(tokenStore, fetchImpl);
    if (!token) throw new Error('Google Drive 인증 정보를 사용할 수 없습니다.');
    assertActive();
    let send = driveRequest(fetchImpl, token);
    return async (url: string, init?: RequestInit) => {
      assertActive();
      const response = await send(url, init);
      if (response.status !== 401) return response;
      const refreshed = await resolveAccessToken(tokenStore, fetchImpl, { forceRefresh: true });
      if (!refreshed) return response;
      token = refreshed;
      send = driveRequest(fetchImpl, token);
      assertActive();
      return send(url, init);
    };
  };

  const target = (root: string, projectId: string, settings: DriveBackupSettings, create = false) => {
    if (!projectId.trim()) throw new Error('프로젝트 ID가 비어 있습니다.');
    const key = createHash('sha256').update(projectId).digest('hex');
    if (settings.mode === 'local-folder') {
      const base = localRoot(settings.localFolderPath, root, userData);
      const backups = join(base, 'AI-Stro-Backups');
      const project = join(backups, key);
      if (contains(root, backups)) throw new Error('백업 위치가 워크스페이스와 겹칩니다.');
      if (create || stat(backups)) directory(backups, create);
      if (create || stat(project)) directory(project, create);
      const blobs = join(project, 'blobs');
      if (create) directory(blobs, true);
      return { manifest: join(project, 'manifest.json'), blobs, summary: '로컬 동기화 폴더' };
    }
    if (settings.mode !== 'google-drive') throw new Error('백업 모드가 잘못되었습니다.');
    const folderId = settings.googleDriveFolderId || undefined;
    if (folderId && !DRIVE_ID.test(folderId)) throw new Error('Google Drive 폴더 ID가 잘못되었습니다.');
    const manifests = join(resolve(userData), 'drive-backups');
    if (create || stat(manifests)) directory(manifests, create);
    return { manifest: join(manifests, key + '.json'), folderId, summary: 'Google Drive' };
  };

  type Project = { workspaceRoot: string; projectId: string; settings: DriveBackupSettings };
  return {
    scanLargeFiles,
    async runBackup(input: Project & { relativePaths?: readonly string[] }): Promise<Reply<'drive-backup:run'>> {
      try {
        assertActive();
        if (!input.settings.enabled) throw new Error('백업이 비활성화되어 있습니다.');
        const root = workspace(input.workspaceRoot);
        const scan = scanLargeFiles({ workspaceRoot: root, minFileSizeMb: input.settings.minFileSizeMb,
          includePaths: input.relativePaths, excludePatterns: input.settings.excludePatterns });
        if (!scan.ok || !scan.files.length) throw new Error('백업할 파일이 없습니다.');
        const destination = target(root, input.projectId, input.settings, true);
        const { blobs } = destination;
        const save = blobs
          ? (source: string) => saveBlob(source, directory(blobs), assertActive)
          : await (async () => {
            const remote = await request();
            const folder = destination.folderId ?? await defaultDriveFolder(remote);
            return (source: string, path: string) => upload(source, path, folder, remote, assertActive);
          })();
        const files: DriveBackupFileEntry[] = [];
        for (const { relativePath } of scan.files) {
          assertActive();
          const source = checkedPath(root, relativePath);
          const result = await save(source, relativePath);
          files.push({ relativePath, ...result });
        }
        assertActive();
        const record: DriveBackupRecord = {
          backupId: randomUUID(), projectId: input.projectId, createdAt: new Date().toISOString(),
          mode: input.settings.mode, targetSummary: destination.summary, files,
          totalBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
          deduplicatedCount: files.filter(file => file.deduplicated).length,
        };
        recordBackup(destination.manifest, record);
        return { ok: true, record, backedUpCount: files.length, deduplicatedCount: record.deduplicatedCount,
          totalBytes: record.totalBytes, targetSummary: destination.summary, error: null };
      } catch {
        return { ok: false, record: null, backedUpCount: 0, deduplicatedCount: 0, totalBytes: 0,
          targetSummary: '', error: '백업을 완료할 수 없습니다.' };
      }
    },
    listBackups(input: Project): Reply<'drive-backup:list'> {
      const status = { hasGoogleToken: tokenStore.hasToken(), encryptionAvailable: tokenStore.encryptionAvailable() };
      try {
        const location = target(workspace(input.workspaceRoot), input.projectId, input.settings);
        const records = readManifest(location.manifest).filter(record => record.projectId === input.projectId && record.mode === input.settings.mode);
        return { ok: true, records, ...status, error: null };
      } catch { return { ok: false, records: [], ...status, error: '백업 이력을 읽을 수 없습니다.' }; }
    },
    async restoreBackup(input: Project & { backupId: string; relativePath: string }): Promise<Reply<'drive-backup:restore'>> {
      let temp: string | undefined;
      try {
        assertActive();
        const root = workspace(input.workspaceRoot);
        const path = checkedPath(root, input.relativePath);
        const location = target(root, input.projectId, input.settings);
        const record = readManifest(location.manifest).find(item => item.backupId === input.backupId
          && item.projectId === input.projectId && item.mode === input.settings.mode);
        const entry = record?.files.find(file => file.relativePath === segments(input.relativePath).join('/'));
        if (!entry || !SHA256.test(entry.sha256) || !Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes < 0) {
          throw new Error('복원할 백업 항목을 찾을 수 없습니다.');
        }
        directory(dirname(path), true);
        temp = tempPath(path);
        let source: Readable;
        if (location.blobs) {
          source = createReadStream(checkedPath(directory(location.blobs), entry.sha256));
        } else {
          if (!entry.remoteFileId || !DRIVE_ID.test(entry.remoteFileId)) throw new Error('Google Drive 파일 ID가 잘못되었습니다.');
          const remote = await request();
          const response = await remote(DRIVE + '/drive/v3/files/' + entry.remoteFileId + '?alt=media');
          if (!response.ok || !response.body) throw new Error('Google Drive 다운로드에 실패했습니다.');
          source = Readable.fromWeb(response.body as ReadableStream);
        }
        const actual = await digest(source, temp, entry.sizeBytes);
        if (actual.sha256 !== entry.sha256 || actual.sizeBytes !== entry.sizeBytes) throw new Error('백업 파일 무결성 확인에 실패했습니다.');
        assertActive();
        directory(root);
        replaceFile(temp, checkedPath(root, input.relativePath));
        return { ok: true, restoredPath: path, verifiedSha256: true, error: null };
      } catch {
        return { ok: false, restoredPath: null, verifiedSha256: false, error: '복원을 완료할 수 없습니다.' };
      } finally {
        if (temp) {
          try { rmSync(temp, { force: true }); } catch { /* 복원 결과에는 경로 오류를 노출하지 않는다. */ }
        }
      }
    },
  };
}
