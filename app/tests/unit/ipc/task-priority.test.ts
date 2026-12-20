import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readTaskPriority } from '../../../src/main/ipc/task-priority';

let root: string;
beforeAll(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'aistro-priority-')); });
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

describe('지시서 우선순위 헤더', () => {
  it.each([
    ['긴급', '- **우선순위:** `긴급`', 0],
    ['백틱과 강조 설명', '- **우선순위:** `높음` *(사용자 지정)*', 1],
    ['괄호 설명', '- **우선순위:** 낮음 (후순위, 사용자 지정)', 3],
    ['CRLF', '# 지시서\r\n- **우선순위:** `높음`\r\n본문', 1],
    ['누락', '# 지시서\n본문', 2],
    ['빈 값', '- **우선순위:**\n본문', 2],
    ['알 수 없는 값', '- **우선순위:** 미정 (높음)', 2],
    ['40번째 줄', '\n'.repeat(39) + '- **우선순위:** 낮음', 3],
    ['41번째 줄', '\n'.repeat(40) + '- **우선순위:** 긴급', 2],
  ] as const)('%s 형식을 처리한다', async (name, markdown, expected) => {
    const file = path.join(root, `${name}.md`);
    await writeFile(file, markdown);
    await expect(readTaskPriority(file)).resolves.toBe(expected);
  });

  it('파일 열기 실패는 보통으로 처리한다', async () => {
    await expect(readTaskPriority(path.join(root, 'missing.md'))).resolves.toBe(2);
  });
});
