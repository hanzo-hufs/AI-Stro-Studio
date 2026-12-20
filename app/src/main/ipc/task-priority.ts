import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export const TASK_PRIORITIES = ['긴급', '높음', '보통', '낮음'] as const;
export type TaskPriority = 0 | 1 | 2 | 3;
export const DEFAULT_TASK_PRIORITY: TaskPriority = 2;

export async function readTaskPriority(file: string): Promise<TaskPriority> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    let lineNumber = 0;
    for await (const line of lines) {
      lineNumber += 1;
      const field = /^\s*-\s+\*\*우선순위:\*\*\s*`?([^\s`(*]*)/.exec(line);
      if (field !== null) {
        switch (field[1]) {
          case '긴급': return 0;
          case '높음': return 1;
          case '낮음': return 3;
          default: return DEFAULT_TASK_PRIORITY;
        }
      }
      if (lineNumber === 40) break;
    }
  } catch {
    // 우선순위를 읽지 못해도 지시서 배정은 계속할 수 있다.
  } finally {
    lines.close();
    stream.destroy();
  }
  return DEFAULT_TASK_PRIORITY;
}
