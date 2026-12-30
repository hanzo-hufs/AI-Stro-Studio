import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { watchHub } from '../../src/main/hub-watcher';
import { archiveClosureUpdate } from '../../src/main/hub-watcher/plan-parser';
import { createHubProjection } from '../../src/main/ipc/hub-projection';

const issued = (taskId: string) => ({
  type: 'task.issued', ai: 'codex', taskId, size: 'S', dep: 'D0', recommendedModel: null, contracts: [],
} as const);
const complete = (taskId: string) => ({ type: 'report.state', ai: 'codex', taskId, state: 'COMPLETE' } as const);

it('초기 스캔은 종결 작업을 제외하고 열린 지시서와 대기열을 한 번만 푸시한다', () => {
  const push = vi.fn();
  const hub = createHubProjection({ push, bufferInitialIssued: true });
  const open = issued('TASK-593');
  for (const id of ['TASK-001', 'TASK-002', 'TASK-003', open.taskId, open.taskId]) hub.handle(issued(id));
  expect(hub.task(open.taskId)?.status).toBe('발행됨');
  expect(hub.queue()).toEqual([]);
  hub.handle(archiveClosureUpdate(new Set(['TASK-001'])));
  hub.handle({ type: 'status.changed', taskId: 'TASK-002', from: null, to: '취소됨', rev: 1 });
  hub.handle(complete('TASK-003'));
  const startupPushes = () => push.mock.calls.filter(([channel, payload]) => channel === 'queue:changed' || payload.type === 'task.issued');
  expect(startupPushes()).toEqual([]);
  hub.flushInitialIssued();
  hub.flushInitialIssued();
  expect(startupPushes()).toEqual([['hub:event', open], ['queue:changed', { items: [
    { ai: 'codex', taskId: open.taskId, status: '발행됨', recommendedModel: null, position: 1 },
  ] }]]);
});

it('라이브 발행은 즉시 전달하고 이미 종결된 지시서는 차단한다', () => {
  const push = vi.fn();
  const hub = createHubProjection({ push });
  hub.handle(complete('TASK-001'));
  hub.handle(archiveClosureUpdate(new Set(['TASK-002'])));
  hub.handle({ type: 'status.changed', taskId: 'TASK-003', from: null, to: '대체됨', rev: 1 });
  for (const id of ['TASK-001', 'TASK-002', 'TASK-003', 'TASK-594']) hub.handle(issued(id));
  expect(push.mock.calls.filter(([channel, payload]) => channel === 'hub:event' && payload.type === 'task.issued'))
    .toEqual([['hub:event', issued('TASK-594')]]);
});

it('실제 워처는 활성 현황판과 아카이브를 지시서보다 먼저 반영한다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-closed-task-'));
  const statusPath = '_ai_hub/00_plan/STATUS.md';
  const table = '| 작업 ID | 담당 AI | 상태 |\n| --- | --- | --- |\n';
  try {
    await mkdir(path.join(root, '_ai_hub/00_plan'), { recursive: true });
    await mkdir(path.join(root, '_ai_hub/codex/tasks'), { recursive: true });
    await writeFile(path.join(root, statusPath), '- **현황판 리비전:** `rev-1`\n\n' + table + '| TASK-002 | codex | 취소됨 |\n');
    await writeFile(path.join(root, '_ai_hub/00_plan/STATUS_ARCHIVE.md'), table + '| TASK-001 | codex | 검수완료 |\n');
    for (const id of ['TASK-001', 'TASK-002', 'TASK-593']) {
      await writeFile(path.join(root, `_ai_hub/codex/tasks/${id}.md`),
        `# 지시서\n\n- **작업 ID:** ${id}\n- **작업 크기:** S\n- **의존 등급:** D0\n`);
    }
    let releaseStatus!: () => void;
    const statusGate = new Promise<void>(resolve => { releaseStatus = resolve; });
    const read = vi.fn(async (relative: string) => {
      if (relative === statusPath) await statusGate;
      return readFile(path.join(root, relative));
    });
    const push = vi.fn();
    const hub = createHubProjection({ push });
    const watcher = watchHub({ root, read, onEvent: hub.handle });
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith(statusPath));
      expect(watcher.isInitialScanning?.()).toBe(true);
      releaseStatus();
      await vi.waitFor(() => expect(watcher.isInitialScanning?.()).toBe(false), { timeout: 3_000 });
      const paths = read.mock.calls.map(([relative]) => relative);
      const firstTask = paths.findIndex(relative => relative.includes('/tasks/'));
      expect(firstTask).toBeGreaterThan(paths.indexOf('_ai_hub/00_plan/STATUS_ARCHIVE.md'));
      expect(firstTask).toBeGreaterThan(paths.indexOf(statusPath));
      expect(hub.isClosed('TASK-001')).toBe(true);
      expect(hub.isClosed('TASK-002')).toBe(true);
      expect(push.mock.calls.filter(([channel, payload]) => channel === 'hub:event' && payload.type === 'task.issued')
        .map(([, payload]) => payload.taskId)).toEqual(['TASK-593']);
    } finally {
      releaseStatus();
      await watcher.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
