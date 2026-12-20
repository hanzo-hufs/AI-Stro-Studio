import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { MAX_WORKSPACE_READ_BYTES, readBoundedFile } from '../hub-watcher/workspace-path';
import { stageAtomicFile } from './atomic-file';
import { assertProjectDirectory } from './rules';

type PlanFileName = 'ORG.md' | 'ROSTER.md' | 'ROLE_PROPOSALS.json';
export type PlanFile = { readonly bytes: Buffer; readonly mode: number };

function pathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

async function infoAt(filename: string) {
  try { return await lstat(filename); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function planDirectory(root: string): Promise<string | null> {
  await assertProjectDirectory(root);
  let directory = root;
  for (const component of ['_ai_hub', '00_plan']) {
    directory = path.join(directory, component);
    const info = await infoAt(directory);
    if (info === null) return null;
    if (!info.isDirectory()) throw new Error('협업 허브는 프로젝트 내부의 일반 폴더여야 합니다.');
  }
  if (pathKey(await realpath(directory)) !== pathKey(directory)) throw new Error('협업 허브의 위치를 확인할 수 없습니다.');
  return directory;
}

export async function readPlanFile(root: string, name: PlanFileName): Promise<PlanFile | null> {
  const directory = await planDirectory(root);
  if (directory === null) return null;
  const filename = path.join(directory, name);
  const limit = name === 'ROLE_PROPOSALS.json' ? 2 * 1024 * 1024 : MAX_WORKSPACE_READ_BYTES;
  const info = await infoAt(filename);
  if (info === null) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Error(`${name}은 프로젝트 내부의 일반 파일이어야 합니다.`);
  if (pathKey(await realpath(filename)) !== pathKey(filename)) throw new Error(`${name}의 위치를 확인할 수 없습니다.`);
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || info.dev !== opened.dev || info.ino !== opened.ino) {
      throw new Error(`${name}이 읽는 도중 변경되었습니다.`);
    }
    return { bytes: await readBoundedFile(handle, opened.size, limit), mode: opened.mode & 0o777 };
  } finally {
    await handle.close();
  }
}

export interface PlanFileChange {
  publish(): Promise<void>;
  rollback(): Promise<void>;
  dispose(): Promise<void>;
}

export async function stagePlanFile(root: string, name: PlanFileName, previous: PlanFile, content: string): Promise<PlanFileChange> {
  const directory = await planDirectory(root);
  if (directory === null) throw new Error('협업 허브 폴더를 찾을 수 없습니다.');
  const filename = path.join(directory, name);
  const updated = Buffer.from(content);
  const backup = await stageAtomicFile(filename, previous.bytes, previous.mode);
  try {
    const replacement = await stageAtomicFile(filename, updated, previous.mode);
    let published = false;
    let keepBackup = false;
    async function assertUnchanged(bytes: Buffer, mode?: number): Promise<void> {
      const current = await readPlanFile(root, name);
      if (current === null || !current.bytes.equals(bytes) || (mode !== undefined && current.mode !== mode)) {
        throw new Error(`${name}이 다른 곳에서 변경되었습니다. 다시 시도하세요.`);
      }
    }
    return {
      async publish() {
        await assertUnchanged(previous.bytes, previous.mode);
        await replacement.publish();
        published = true;
      },
      async rollback() {
        if (!published) return;
        try {
          await assertUnchanged(updated);
          await backup.publish();
        } catch (error) {
          keepBackup = true;
          throw error;
        }
      },
      async dispose() {
        await replacement.dispose();
        if (!keepBackup) await backup.dispose();
      },
    };
  } catch (error) {
    await backup.dispose();
    throw error;
  }
}
