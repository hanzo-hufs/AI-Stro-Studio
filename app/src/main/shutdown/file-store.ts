/**
 * TASK-095: 원자적 파일 저장소(임시 파일 → 이름 바꾸기). 쓰기 도중 실패해도 옛 파일이 온전하다.
 * `keepPrevious`는 덮어쓰기 전 내용을 `<파일>.prev`로 한 세대만 보관한다(새 파일이 자리 잡은 뒤에 쓴다).
 */
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { FileStore } from './types';

let counter = 0;
const tempPath = (path: string): string => `${path}.tmp-${process.pid}-${(counter += 1)}`;

export interface NodeFileStoreOverrides {
  readonly rename?: typeof rename;
  readonly renameSync?: typeof renameSync;
}

/** Windows에서 동기화 클라이언트·백신이 대상을 잠시 열고 있으면 EPERM·EBUSY가 난다: 짧게 몇 번 다시 시도한다. */
async function renameWithRetry(doRename: typeof rename, from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await doRename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 3 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

export function createNodeFileStore(overrides: NodeFileStoreOverrides = {}): FileStore {
  const doRename = overrides.rename ?? rename;
  const doRenameSync = overrides.renameSync ?? renameSync;
  const read = async (path: string): Promise<string | null> => {
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  return {
    read,
    async writeAtomic(path, text, options) {
      await mkdir(dirname(path), { recursive: true });
      // 이전 파일을 읽을 수 없으면(잠김 등) "이전 없음"으로 보고 새 파일 쓰기는 계속한다.
      const previous = options?.keepPrevious === true ? await read(path).catch(() => null) : null;
      const tmp = tempPath(path);
      try {
        await writeFile(tmp, text, 'utf8');
        await renameWithRetry(doRename, tmp, path);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      if (previous !== null) {
        const prevTmp = tempPath(`${path}.prev`);
        try {
          await writeFile(prevTmp, previous, 'utf8');
          await doRename(prevTmp, `${path}.prev`);
        } catch {
          await rm(prevTmp, { force: true }).catch(() => undefined); // 보관 실패는 본 쓰기를 되돌리지 않는다.
        }
      }
    },
    writeAtomicSync(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = tempPath(path);
      try {
        writeFileSync(tmp, text, 'utf8');
        doRenameSync(tmp, path);
      } catch {
        try { rmSync(tmp, { force: true }); } catch { /* 정리 실패가 원래 오류를 가리지 않게 한다 */ }
        // 이름 바꾸기가 막혀도(OneDrive·백신이 대상을 연 경우) 표식은 반드시 남긴다: 마지막 수단으로 직접 쓴다.
        writeFileSync(path, text, 'utf8');
      }
    },
  };
}
