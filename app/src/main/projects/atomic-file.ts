import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

export const ATOMIC_RENAME_RETRY_MS = [40, 120, 240] as const;
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function isRetryableRename(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && RENAME_RETRY_CODES.has(code);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

export async function renameWithRetry(
  from: string,
  to: string,
  renameFn: (source: string, dest: string) => Promise<unknown> = rename,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= ATOMIC_RENAME_RETRY_MS.length; attempt += 1) {
    try {
      await renameFn(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!isRetryableRename(error) || attempt === ATOMIC_RENAME_RETRY_MS.length) throw error;
      await wait(ATOMIC_RENAME_RETRY_MS[attempt]!);
    }
  }
  throw lastError;
}

export async function stageAtomicFile(file: string, content: string | Uint8Array, mode = 0o600) {
  const temporary = path.join(path.dirname(file), `.ai-stro-${randomUUID()}.tmp`);
  const output = await open(temporary, 'wx', mode);
  try {
    try {
      await output.writeFile(content);
    } finally {
      await output.close();
    }
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }

  let published = false;
  return {
    async publish(): Promise<void> {
      await renameWithRetry(temporary, file);
      published = true;
    },
    async dispose(): Promise<void> {
      if (!published) await unlink(temporary).catch(() => undefined);
    },
  };
}

export async function writeFileAtomically(file: string, content: string | Uint8Array): Promise<void> {
  const staged = await stageAtomicFile(file, content);
  try {
    await staged.publish();
  } finally {
    await staged.dispose();
  }
}
