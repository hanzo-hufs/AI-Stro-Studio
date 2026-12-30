import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

export function protectedName(name: string): boolean {
  return /^(?:\.git(?:$|:)|node_modules$|\.env|\.npmrc$|\.pypirc$|[._]netrc$|\.aws$|\.ssh$|id_(?:rsa|ed25519|ecdsa|dsa)|credentials|service[-_ ]?account)|\.(?:pem|key|ppk|kdbx|p12|pfx|jks|keystore|ovpn)$/i.test(name);
}

export function positiveLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('상한은 양의 정수여야 합니다.');
  return value;
}

function inside(root: string, target: string): boolean {
  const difference = relative(root, target);
  return difference !== '..' && !difference.startsWith('..' + sep) && !isAbsolute(difference);
}

export class Workspace {
  private constructor(private readonly root: string) {}

  static async open(root: string): Promise<Workspace> {
    return new Workspace(await realpath(root));
  }

  private async resolve(path: string, create = false): Promise<string> {
    if (isAbsolute(path) || /[:\x00-\x1f]/.test(path)) throw new Error('허용되지 않는 작업 공간 경로입니다.');
    const parts = path.split(/[\\/]+/).filter(part => part && part !== '.');
    let target = this.root;
    const reservedDevice = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
    if (parts.some(part => part === '..' || /[ .]$/.test(part) || protectedName(part) || reservedDevice.test(part))) {
      throw new Error('허용되지 않는 작업 공간 경로입니다.');
    }
    for (const [index, part] of parts.entries()) {
      target = join(target, part);
      const entry = await lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (create && index === parts.length - 1 && error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (entry?.isSymbolicLink()) throw new Error('심볼릭 링크 경로는 사용할 수 없습니다.');
      if (entry) {
        const canonical = await realpath(target);
        if (!inside(this.root, canonical) || relative(this.root, canonical).split(sep).some(protectedName)) {
          throw new Error('허용되지 않는 작업 공간 경로입니다.');
        }
      }
    }
    return target;
  }

  async list(path: string): Promise<string[]> {
    const entries = await readdir(await this.resolve(path), { withFileTypes: true });
    return entries.filter(entry => !protectedName(entry.name) && !entry.isSymbolicLink())
      .map(entry => entry.name);
  }

  async read(path: string, limit: number, signal: AbortSignal): Promise<Buffer> {
    signal.throwIfAborted();
    const target = await this.resolve(path);
    const entry = await lstat(target);
    if (!entry.isFile() || entry.nlink !== 1) throw new Error('일반 파일만 읽을 수 있습니다.');
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const actual = await handle.stat();
      const verified = await lstat(await this.resolve(path));
      if (!actual.isFile() || actual.nlink !== 1 || actual.ino !== verified.ino || actual.dev !== verified.dev) {
        throw new Error('파일 경로가 변경되었습니다.');
      }
      const buffer = Buffer.alloc(Math.min(limit, actual.size));
      const { bytesRead } = await handle.read(buffer);
      signal.throwIfAborted();
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async write(path: string, content: string, signal: AbortSignal): Promise<void> {
    const target = await this.resolve(path, true);
    const directory = dirname(target);
    signal.throwIfAborted();
    const readTarget = () => lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    const existing = await readTarget();
    if (existing !== undefined && (!existing.isFile() || existing.nlink !== 1)) {
      throw new Error('일반 파일만 저장할 수 있습니다.');
    }
    const temp = join(directory, `.aistro-write-${randomBytes(8).toString('hex')}.tmp`);
    const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    let closed = false;
    let renamed = false;
    try {
      await handle.writeFile(content);
      await handle.sync();
      const actual = await handle.stat();
      if (!actual.isFile() || actual.nlink !== 1) throw new Error('파일 경로가 변경되었습니다.');
      signal.throwIfAborted();
      const verified = await readTarget();
      if (existing === undefined) {
        if (verified !== undefined) throw new Error('파일 경로가 변경되었습니다.');
      } else if (verified === undefined || !verified.isFile() || verified.nlink !== 1
        || verified.ino !== existing.ino || verified.dev !== existing.dev) {
        throw new Error('파일 경로가 변경되었습니다.');
      }
      if (await this.resolve(path, true) !== target) throw new Error('파일 경로가 변경되었습니다.');
      await handle.close();
      closed = true;
      await rename(temp, target);
      renamed = true;
    } finally {
      if (!closed) await handle.close().catch(() => undefined);
      if (!renamed) await unlink(temp).catch(() => undefined);
    }
  }

  cwd(): string {
    return this.root;
  }
}
