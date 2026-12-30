import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActivityStore } from '../../../src/main/projects/activity-store';

const turn = {
  projectId: 'project-a',
  projectName: '프로젝트 A',
  cli: 'codex',
  dept: '개발',
  kind: 'turn.completed',
  taskId: null,
  inputTokens: 17,
  outputTokens: 3,
} as const;

let userDataDir: string;
let file: string;
let now: Date;

function openStore() {
  return createActivityStore({ userDataDir, now: () => now });
}

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-activity-'));
  file = path.join(userDataDir, 'activity', 'events.jsonl');
  now = new Date(2026, 11, 14, 0, 15);
});

afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

describe('활동 저장소', () => {
  it('허용된 메타데이터만 저장하고 재시작 후 손상된 중간 줄과 미완성 마지막 줄을 건너뛴다', async () => {
    const store = openStore();
    const input = { ...turn, title: 'private-title', text: 'private-message', accountId: 'private-account' };
    const first = await store.record(input);
    expect(first).toEqual({ ...turn, id: expect.any(String), at: now.toISOString(), day: '2026-12-14', title: '턴 완료' });
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(first)}\n`);

    await appendFile(file, 'invalid-json\n{"kind":"turn.completed"}\n');
    const second = await store.record(turn);
    await appendFile(file, '{"id":');
    const reopened = openStore();
    const third = await reopened.record(turn);

    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    expect(await reopened.summary()).toMatchObject({ recent: [third, second, first], totalTurns: 3, totalTokens: 60 });
    expect(await readFile(file, 'utf8')).not.toContain('private-');
  });

  it('로컬 달력 기준으로 기본 182일을 채우고 범위와 프로젝트를 적용해 네 CLI를 집계한다', async () => {
    const store = openStore();
    now = new Date(2026, 5, 15, 23, 59);
    await store.record(turn);
    now = new Date(2026, 5, 16, 0, 1);
    const boundary = await store.record({ ...turn, cli: 'claude' });
    now = new Date(2026, 11, 13, 23, 59);
    const task = await store.record({ ...turn, cli: 'agy', kind: 'task.issued', taskId: 'TASK-001', inputTokens: 0, outputTokens: 0 });
    now = new Date(2026, 11, 14, 0, 1);
    const report = await store.record({ ...turn, projectId: 'project-b', cli: 'copilot', kind: 'report.complete', taskId: 'TASK-002', inputTokens: 0, outputTokens: 0 });
    now = new Date(2026, 11, 14, 0, 2);
    const latest = await store.record(turn);

    const totals = await store.summary({ projectId: null });
    expect(totals.days).toHaveLength(182);
    // TASK-156: CliId 6종이라 일별 byCli에 grok 키(0)가 함께 들어간다.
    expect(totals.days[0]).toEqual({ day: '2026-06-16', count: 1, tokens: 20, byCli: { claude: 1, codex: 0, agy: 0, copilot: 0, deepseek: 0, grok: 0 } });
    expect(totals.days[1]).toEqual({ day: '2026-06-17', count: 0, tokens: 0, byCli: { claude: 0, codex: 0, agy: 0, copilot: 0, deepseek: 0, grok: 0 } });
    expect(totals.days.at(-1)).toEqual({ day: '2026-12-14', count: 2, tokens: 20, byCli: { claude: 0, codex: 1, agy: 0, copilot: 1, deepseek: 0, grok: 0 } });
    expect(totals.recent).toEqual([latest, report, task, boundary]);
    expect(totals).toMatchObject({
      totalTurns: 2, totalTokens: 40, totalReports: 1,
      byCli: {
        claude: { count: 1, tokens: 20 }, codex: { count: 1, tokens: 20 },
        agy: { count: 1, tokens: 0 }, copilot: { count: 1, tokens: 0 },
      },
    });
    expect(await store.summary({ projectId: 'project-a', days: 2 })).toMatchObject({
      recent: [latest, task], totalTurns: 1, totalTokens: 20, totalReports: 0,
      byCli: { claude: { count: 0, tokens: 0 }, copilot: { count: 0, tokens: 0 } },
    });
    expect((await store.summary({ days: 500 })).days).toHaveLength(366);
  });

  it('동시 기록에도 10,000줄 초과 시 8,000줄로 여유 절삭하고 타임라인에는 최근 60건만 반환한다', async () => {
    const store = openStore();
    const first = await store.record(turn);
    const seeded = Array.from({ length: 9_999 }, (_, index) => JSON.stringify({ ...first, id: `existing-${index}` }));
    await writeFile(file, seeded.join('\n') + '\n');

    const [second, third] = await Promise.all([store.record(turn), openStore().record(turn)]);
    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(8_000);
    expect(JSON.parse(lines[0]!)).toMatchObject({ id: 'existing-2001' });
    expect(lines.slice(-2)).toEqual([JSON.stringify(second), JSON.stringify(third)]);

    const summary = await store.summary({ days: 1 });
    expect(summary.totalTurns).toBe(8_000);
    expect(summary.recent).toHaveLength(60);
    expect(summary.recent.slice(0, 2)).toEqual([third, second]);
  });

  it('워처가 재시작되어도 같은 프로젝트, CLI, 작업 ID의 동일한 이벤트를 한 번만 저장한다', async () => {
    const store = openStore();
    const report = { ...turn, kind: 'report.complete', taskId: 'TASK-001', inputTokens: 0, outputTokens: 0 } as const;
    const results = await Promise.all([store.recordHubEvent(report), openStore().recordHubEvent(report)]);
    expect(results[0]).toMatchObject({ kind: 'report.complete' });
    expect(results[1]).toBeNull();

    const reopened = openStore();
    expect(await reopened.recordHubEvent(report)).toBeNull();
    await reopened.recordHubEvent({ ...report, kind: 'task.issued' });
    await reopened.recordHubEvent({ ...report, cli: 'copilot' });
    await reopened.recordHubEvent({ ...report, projectId: 'project-b' });
    await reopened.recordHubEvent({ ...report, taskId: 'TASK-002' });
    expect(await reopened.summary()).toMatchObject({ totalReports: 4, totalTurns: 0, totalTokens: 0 });
    expect((await reopened.summary()).recent).toHaveLength(5);
  });
});
