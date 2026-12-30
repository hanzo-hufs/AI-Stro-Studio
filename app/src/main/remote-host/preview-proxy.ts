import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, realpath, stat, unlink, type FileHandle } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { mimeForPath } from '../preview/mime';
import { resolvePreviewPath } from '../preview/safe-path';

interface PreviewDependencies {
  resolveProjectRoot(projectId: string): string | undefined | Promise<string | undefined>;
}

interface UploadDependencies {
  stagingDir: string;
}

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_JSON_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(MAX_JSON_UPLOAD_BYTES / 3) * 4;
const MAX_CONCURRENT_UPLOADS = 2;
let activeUploads = 0;
const SECRET_NAME = /^\.|^(?:id_rsa|id_ed25519)|(?:^|[._ -])(?:secrets?|tokens?|credentials?|service[-_ ]?account)(?:[._ -]|$)|\.(?:env|pem|key|p12|pfx)$/i;
const SAFE_UPLOAD_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.txt', '.md',
  '.json', '.csv', '.docx', '.xlsx', '.pptx', '.zip', '.glb',
]);
const UNSAFE_NAME = /[\\/:<>"|?*\p{Cc}]|[. ]$/u;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
const PREVIEW_CSP = "default-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; sandbox";

function allowedName(name: string): boolean {
  return name.length > 0 && !UNSAFE_NAME.test(name) && !SECRET_NAME.test(name) && !WINDOWS_DEVICE.test(name);
}

function parseRange(value: string, size: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || size === 0 || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : undefined;
}

/** The authenticated host supplies the root for a project accessible to this client. */
export async function handleRemotePreviewAsset(
  req: IncomingMessage, res: ServerResponse, deps: PreviewDependencies,
): Promise<void> {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', PREVIEW_CSP);
  let handle: FileHandle | undefined;
  try {
    const { searchParams } = new URL(req.url ?? '/', 'http://localhost');
    const id = searchParams.get('projectId');
    const relative = searchParams.get('relPath');
    if (!id || !relative) { res.writeHead(400).end(); return; }
    if (!relative.split('/').every(allowedName)) { res.writeHead(403).end(); return; }

    const projectRoot = await deps.resolveProjectRoot(id);
    if (!projectRoot) { res.writeHead(404).end(); return; }
    const root = await realpath(projectRoot);
    const target = await resolvePreviewPath([root], relative);
    if (!target.ok) {
      res.writeHead(target.reason === 'not-allowed' ? 403 : 404).end();
      return;
    }
    // Reject aliases within the workspace as well, including aliases to private files.
    if (path.relative(root, target.resolved) !== relative.split('/').join(path.sep)) {
      res.writeHead(403).end();
      return;
    }
    handle = await open(target.resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = await handle.stat();
    const verified = await resolvePreviewPath([root], relative);
    if (!verified.ok || verified.resolved !== target.resolved || !opened.isFile() || opened.nlink !== 1) {
      res.writeHead(403).end();
      return;
    }
    const checked = await stat(verified.resolved);
    if (checked.dev !== opened.dev || checked.ino !== opened.ino || checked.nlink !== 1) {
      res.writeHead(403).end();
      return;
    }

    res.setHeader('Accept-Ranges', 'bytes');
    const range = req.headers.range;
    const interval = range === undefined ? { start: 0, end: opened.size - 1 } : parseRange(range, opened.size);
    if (!interval) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + opened.size }).end();
      return;
    }
    const { start, end } = interval;
    res.setHeader('Content-Type', mimeForPath(target.resolved));
    res.setHeader('Content-Length', end - start + 1);
    if (range !== undefined) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + opened.size);
    res.writeHead(range === undefined ? 200 : 206);
    if (opened.size === 0) res.end();
    else await pipeline(handle.createReadStream({ start, end, autoClose: false }), res);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) res.destroy();
    else res.writeHead((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500).end();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

class UploadError extends Error {
  constructor(readonly status: number) { super('Upload rejected'); }
}

function decodeUpload(chunks: Buffer[], size: number): Buffer {
  let input: unknown;
  try {
    input = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } catch {
    throw new UploadError(400);
  }
  const base64 = input && typeof input === 'object' && 'base64' in input ? input.base64 : undefined;
  if (typeof base64 !== 'string') throw new UploadError(400);
  if (base64.length > MAX_BASE64_CHARS) throw new UploadError(413);
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new UploadError(400);
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > MAX_JSON_UPLOAD_BYTES) throw new UploadError(413);
  return bytes;
}

async function writeUploadBytes(handle: FileHandle, bytes: Buffer): Promise<void> {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesWritten } = await handle.write(bytes.subarray(offset));
    if (bytesWritten === 0) throw new UploadError(500);
    offset += bytesWritten;
  }
}

export async function handleRemoteUpload(
  req: IncomingMessage, res: ServerResponse, deps: UploadDependencies,
): Promise<void> {
  if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
    res.writeHead(429, { Connection: 'close' }).end();
    return;
  }
  activeUploads += 1;
  let filename = req.headers['x-aistro-filename'];
  let stagedPath: string | undefined;
  let handle: FileHandle | undefined;
  let committed = false;
  let openedFile: Stats | undefined;
  const discardStagedFile = async (): Promise<void> => {
    if (!stagedPath || !openedFile) return;
    try {
      const current = await lstat(stagedPath);
      if (current.dev === openedFile.dev && current.ino === openedFile.ino && current.isFile()) {
        await unlink(stagedPath);
      }
    } catch {
      // The staged file may already be gone.
    }
    stagedPath = undefined;
  };
  try {
    if (typeof filename !== 'string') throw new UploadError(400);
    // Percent encoding permits Unicode names in the HTTP header.
    try { filename = decodeURIComponent(filename).normalize('NFC').trimStart(); }
    catch { throw new UploadError(400); }
    if (Buffer.byteLength(filename) > 200 || !allowedName(filename) || !SAFE_UPLOAD_EXTENSIONS.has(path.extname(filename).toLowerCase())) {
      throw new UploadError(403);
    }

    const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (type?.startsWith('multipart/')) throw new UploadError(415);
    const json = type === 'application/json';
    const wireLimit = json ? MAX_BASE64_CHARS + 1024 : MAX_UPLOAD_BYTES;
    if (Number(req.headers['content-length']) > wireLimit) throw new UploadError(413);
    const chunks: Buffer[] = [];
    const stagingRoot = path.resolve(deps.stagingDir);
    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    if (path.relative(stagingRoot, await realpath(stagingRoot)) !== '') throw new UploadError(403);
    const destination = path.join(stagingRoot, randomUUID() + '-' + filename);
    const verifyDestination = async (file: FileHandle): Promise<void> => {
      const canonical = await realpath(destination);
      if (path.relative(destination, canonical) !== '') throw new UploadError(403);
      const [opened, current] = await Promise.all([file.stat(), stat(canonical)]);
      if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== current.dev || opened.ino !== current.ino) {
        throw new UploadError(403);
      }
    };
    const openDestination = async (): Promise<FileHandle> => {
      if (path.relative(stagingRoot, await realpath(stagingRoot)) !== '') throw new UploadError(403);
      const file = await open(destination, 'wx', 0o600);
      handle = file;
      openedFile = await file.stat();
      stagedPath = destination;
      await verifyDestination(file);
      return file;
    };
    if (!json) handle = await openDestination();

    let sizeBytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += bytes.length;
      if (sizeBytes > wireLimit) throw new UploadError(413);
      if (handle) await writeUploadBytes(handle, bytes);
      else chunks.push(bytes);
    }
    if (json) {
      const bytes = decodeUpload(chunks, sizeBytes);
      sizeBytes = bytes.length;
      handle = await openDestination();
      await writeUploadBytes(handle, bytes);
    }
    if (handle) {
      await verifyDestination(handle);
      await handle.close();
    }
    handle = undefined;
    if (res.destroyed) return;
    committed = true;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ stagedPath, sizeBytes, mimeType: mimeForPath(filename) }));
  } catch (error) {
    await handle?.close().catch(() => undefined);
    handle = undefined;
    await discardStagedFile();
    if (!res.destroyed) {
      req.pause();
      res.writeHead(error instanceof UploadError ? error.status : 500, { Connection: 'close' }).end();
    }
  } finally {
    await handle?.close().catch(() => undefined);
    if (!committed) await discardStagedFile();
    activeUploads -= 1;
  }
}
