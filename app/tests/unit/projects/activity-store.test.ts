import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActivityStore } from '../../../src/main/projects/activity-store';

const turn = {
  projectId: 'project-a',
  projectName: '프로젝트 A',
  cli: 'codex' as const,
  dept: '개발',
  kind: 'turn.completed' as const,
  taskId: null,
  inputTokens: 17,
  outputTokens: 3,
};

let userDataDir: string;
let file: string;
let now: Date;

function openStore() {
  return createActivityStore({ userDataDir, now: () => now });
}

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-activity-cached-'));
  file = path.join(userDataDir, 'activity', 'events.jsonl');
  now = new Date(2026, 11, 18, 0, 15);
});

afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

describe('TASK-177 활동 저장소 cachedInputTokens', () => {
  it('필드 없는 옛 jsonl 줄은 손실 없이 파싱하고 cachedInputTokens를 붙이지 않는다', async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const legacy = {
      id: 'legacy-1',
      at: now.toISOString(),
      day: '2026-12-18',
      projectId: 'project-a',
      projectName: '프로젝트 A',
      cli: 'codex',
      dept: '개발',
      kind: 'turn.completed',
      title: '턴 완료',
      taskId: null,
      inputTokens: 17,
      outputTokens: 3,
    };
    await writeFile(file, `${JSON.stringify(legacy)}\n`);
    const summary = await openStore().summary();
    expect(summary.recent).toHaveLength(1);
    expect(summary.recent[0]).toEqual(legacy);
    expect(summary.recent[0]).not.toHaveProperty('cachedInputTokens');
    expect(summary.totalTurns).toBe(1);
    expect(summary.totalTokens).toBe(20);
  });

  it('양수 cachedInputTokens만 저장하고 0·미지정은 생략한다', async () => {
    const store = openStore();
    const withCache = await store.record({ ...turn, cachedInputTokens: 80 });
    expect(withCache.cachedInputTokens).toBe(80);
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ cachedInputTokens: 80, inputTokens: 17 });

    now = new Date(2026, 11, 18, 0, 16);
    const zero = await store.record({ ...turn, cachedInputTokens: 0 });
    expect(zero).not.toHaveProperty('cachedInputTokens');
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(JSON.parse(lines[1]!)).not.toHaveProperty('cachedInputTokens');

    now = new Date(2026, 11, 18, 0, 17);
    const omitted = await store.record(turn);
    expect(omitted).not.toHaveProperty('cachedInputTokens');
  });

  it('cachedInputTokens가 음수·소수는 무시하고 나머지 필드는 파싱한다', async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const bad = {
      id: 'bad-cache',
      at: now.toISOString(),
      day: '2026-12-18',
      projectId: 'project-a',
      projectName: '프로젝트 A',
      cli: 'copilot',
      dept: '개발',
      kind: 'turn.completed',
      title: '턴 완료',
      taskId: null,
      inputTokens: 9,
      outputTokens: 1,
      cachedInputTokens: -4,
    };
    await writeFile(file, `${JSON.stringify(bad)}\n`);
    const [record] = (await openStore().summary()).recent;
    expect(record).toMatchObject({ id: 'bad-cache', inputTokens: 9, outputTokens: 1 });
    expect(record).not.toHaveProperty('cachedInputTokens');
  });
});
