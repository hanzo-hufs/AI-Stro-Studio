import { constants } from 'node:fs';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

export function workspaceRelativePath(value: string): string | null {
  const portable = value.replace(/\\/g, '/');
  if (!portable || portable.startsWith('/') || /[:\p{Cc}]/u.test(portable)) return null;
  const parts = portable.split('/');
  if (parts.includes('..') || parts.some((part) => /[. ]$/.test(part) && part !== '.')) return null;
  return parts.filter((part) => part && part !== '.').join('/') || null;
}

export function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export const MAX_WORKSPACE_READ_BYTES = 4 * 1024 * 1024;

export async function workspaceFile(root: string, relative: string) {
  const name = workspaceRelativePath(relative);
  if (!name) throw new Error('Invalid workspace-relative path');
  const base = await realpath(root);
  const resolved = await realpath(path.resolve(base, name));
  if (!inside(base, resolved)) throw new Error('Path is outside the workspace root');
  const metadata = await stat(resolved);
  if (!metadata.isFile() || metadata.nlink !== 1) throw new Error('Expected a regular workspace file');
  return { name, resolved, sizeBytes: metadata.size, dev: metadata.dev, ino: metadata.ino };
}

/** ??? ?? ?? ??? ??? ????? ???? ????. */
export async function readBoundedFile(handle: FileHandle, size: number, limit: number): Promise<Buffer> {
  if (size > limit) throw new Error('File exceeds the read size limit');
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  if (offset !== size || (await handle.read(Buffer.alloc(1), 0, 1, size)).bytesRead !== 0) {
    throw new Error('File size changed while reading');
  }
  return bytes;
}

export async function readWorkspaceFile(file: Awaited<ReturnType<typeof workspaceFile>>): Promise<Buffer> {
  if (file.sizeBytes > MAX_WORKSPACE_READ_BYTES) throw new Error('File exceeds the read size limit');
  const handle = await open(file.resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.dev !== file.dev || info.ino !== file.ino) {
      throw new Error('Workspace file changed while opening');
    }
    return await readBoundedFile(handle, info.size, MAX_WORKSPACE_READ_BYTES);
  } finally {
    await handle.close();
  }
}
