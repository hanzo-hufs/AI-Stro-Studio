import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import { watchHub, type HubWatchOptions } from '../../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services';
import { INITIAL_SCAN_MS } from '../../src/main/ipc/auto-dispatch';
import { hubReplayStorage, openHubReplayCursor } from '../../src/main/ipc/hub-replay-cursor';

vi.mock('../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));

it('직전 실행 커서 이하만 과거 파일로 판정한다', async () => {
  const write = async () => undefined;
  const onError = vi.fn();
  const restart = await openHubReplayCursor({ read: async () => 100, write }, 200, onError);
  const first = await openHubReplayCursor({ read: async () => null, write }, 200, onError);
  await restart.advance(200);
  expect([99, 100, 101, NaN, -Infinity, Infinity].map(time => restart.isBeforePreviousCursor(time)))
    .toEqual([true, true, false, false, false, false]);
  expect(first.isBeforePreviousCursor(100)).toBe(false);
  expect(onError).not.toHaveBeenCalled();
});

it('느린 초기 스캔과 라이브 처리에서 과거 보고서를 제외하고 재개된 작업의 새 보고서를 전달한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-report-replay-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  try {
    const project: ProjectSummary = {
      id: 'report-replay', name: 'report-replay', initials: 'R', dirPath: path.join(root, 'report-replay'), kitVersion: 'v1', orgPreset: 'A',
      plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
      roles: [{ rank: 'Head', cli: 'codex', dept: '기획', model: 'demo', effort: 'high' }],
      hasHub: true, hasGit: false, lastOpenedAt: new Date().toISOString(),
    };
    const userDataDir = path.join(root, 'profile');
    const reports = path.join(project.dirPath, '_ai_hub', 'claude', 'reports');
    await mkdir(reports, { recursive: true });
    await mkdir(userDataDir);
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
    const baseline = Date.now() - 60_000;
    const storage = hubReplayStorage(userDataDir, project.id);
    await storage.write(baseline);
    const writeReport = async (taskId: string, time: number, revision = '') => {
      const file = path.join(reports, `${taskId}_report.md`);
      await writeFile(file, `# 보고서 ${revision}\n<!-- REPORT-COMPLETE: ${taskId} -->\n`);
      await utimes(file, time / 1000, time / 1000);
    };
    await writeReport('TASK-001', baseline - 10_000);
    await writeReport('TASK-002', baseline + 10_000);
    await writeReport('TASK-003', baseline + 20_000);
    await writeReport('TASK-004', baseline - 10_000);
    let emit!: HubWatchOptions['onEvent'];
    let scanning = true;
    let reopened = false;
    vi.mocked(watchHub).mockImplementation(({ onEvent }) => {
      emit = onEvent;
      return {
        close: async () => undefined, checkContracts: async () => undefined, isInitialScanning: () => scanning,
        snapshot: () => ({
          tasks: [],
          archiveClosedRows: reopened ? [] : [{ id: 'TASK-003', state: '검수완료' }],
          status: { rev: 1, rows: reopened ? [
            { id: 'TASK-003', ai: 'claude', state: '발행됨', replacement: null, replacementAi: null },
          ] : [] },
        }),
      };
    });
    const push = vi.fn<PushFn>();
    const queued = () => push.mock.calls.filter(([channel]) => channel === 'head:review-queued')
      .map(([, payload]) => (payload as { taskId: string }).taskId);
    const emitReport = (taskId: string) => emit({ type: 'report.state', ai: 'claude', taskId, state: 'COMPLETE' });
    const services = await createAppServices({
      userDataDir, resourcesPath: root, push, pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const opened = await services.handlers.invoke['project:open']({ dirPath: project.dirPath });
      expect(opened.ok, opened.error ?? '').toBe(true);
      await vi.advanceTimersByTimeAsync(INITIAL_SCAN_MS + 1_000);
      emitReport('TASK-001');
      emitReport('TASK-002');
      await vi.waitFor(() => expect(push).toHaveBeenCalledWith('hub:event', expect.objectContaining({ taskId: 'TASK-002' })));
      expect(queued()).toEqual([]);
      scanning = false;
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(queued()).toEqual(['TASK-002']));

      emitReport('TASK-003');
      emitReport('TASK-004');
      await vi.waitFor(async () => expect(await storage.read()).toBeCloseTo(baseline + 20_000, -1));
      reopened = true;
      await writeReport('TASK-003', baseline + 30_000, '보완');
      emitReport('TASK-003');
      await vi.waitFor(() => expect(queued()).toEqual(['TASK-002', 'TASK-003']));
    } finally {
      vi.useRealTimers();
      await services.dispose();
    }
  } finally {
    home.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it('실제 감시기는 초기 파일 읽기가 끝날 때까지 스캔 상태를 유지한다', async () => {
  const actual = await vi.importActual<typeof import('../../src/main/hub-watcher')>('../../src/main/hub-watcher');
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-hub-initial-scan-'));
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  await writeFile(path.join(plan, 'STATUS.md'), '');
  const readStarted = vi.fn();
  let finishRead!: (data: Uint8Array) => void;
  const pendingRead = new Promise<Uint8Array>(resolve => { finishRead = resolve; });
  const watcher = actual.watchHub({ root, onEvent: vi.fn(), read: () => { readStarted(); return pendingRead; } });
  try {
    expect(watcher.isInitialScanning?.()).toBe(true);
    await vi.waitFor(() => expect(readStarted).toHaveBeenCalled(), { timeout: 3_000 });
    expect(watcher.isInitialScanning?.()).toBe(true);
    finishRead(new TextEncoder().encode('| 작업 ID | 담당 AI | 제목 | 상태 |\n| --- | --- | --- | --- |\n| TASK-001 | claude | 테스트 | 발행됨 |'));
    await vi.waitFor(() => expect(watcher.isInitialScanning?.()).toBe(false));
    expect(watcher.snapshot().status?.rows[0]?.id).toBe('TASK-001');
  } finally {
    finishRead(new Uint8Array());
    await watcher.close();
    await rm(root, { recursive: true, force: true });
  }
});
