import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';

interface CursorStorage {
  readonly read: () => Promise<number | null>;
  readonly write: (time: number) => Promise<void>;
}

export function hubReplayStorage(userDataDir: string, projectId: string): CursorStorage {
  const directory = path.join(userDataDir, 'hub-replay');
  const name = createHash('sha256').update(projectId).digest('hex');
  const file = path.join(directory, `${name}.json`);
  return {
    async read() {
      try {
        const { lastProcessedAt } = JSON.parse(await readFile(file, 'utf8')) as { lastProcessedAt?: unknown };
        if (typeof lastProcessedAt !== 'number' || !Number.isFinite(lastProcessedAt) || lastProcessedAt <= 0) {
          throw new Error('잘못된 허브 처리 시각입니다.');
        }
        return lastProcessedAt;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(lastProcessedAt) {
      await mkdir(directory, { recursive: true });
      await writeFileAtomically(file, JSON.stringify({ lastProcessedAt }) + '\n');
    },
  };
}

export async function openHubReplayCursor(storage: CursorStorage, openedAt: number, onError: (error: unknown) => void) {
  let replayAfter: number | null = null;
  let lastProcessedAt = openedAt;
  let writable = true;
  try {
    replayAfter = await storage.read();
    lastProcessedAt = replayAfter ?? openedAt;
    // 시작 시 쓰기 가능성도 확인한다. 읽기만 가능한 저장소에서는 초기 스캔을 재생하지 않는다.
    await storage.write(lastProcessedAt);
  } catch (error) {
    writable = false;
    onError(error);
  }
  return {
    shouldReplay(modifiedAt: number): boolean {
      // 초기 스캔 중에는 이전 실행의 기준을 고정한다. 파일 탐색 순서는 mtime 순서가 아니다.
      return writable && replayAfter !== null && Number.isFinite(modifiedAt) && modifiedAt > replayAfter;
    },
    async advance(modifiedAt: number): Promise<void> {
      if (!writable || !Number.isFinite(modifiedAt) || modifiedAt <= lastProcessedAt) return;
      try {
        await storage.write(modifiedAt);
        lastProcessedAt = modifiedAt;
      } catch (error) {
        writable = false;
        onError(error);
      }
    },
  };
}
