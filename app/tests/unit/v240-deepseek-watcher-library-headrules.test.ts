import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeepSeekTurnMonitor } from '../../src/main/deepseek/deadlock-turn-monitor';
import { inspectSuspectedDeadlock } from '../../src/main/deepseek/deadlock-ai-watcher';
import { HEAD_RULES_TEXT, HEAD_RULES_SHA256, verifyHeadRules } from '../../src/main/head-rules';
import { createHubProjection } from '../../src/main/ipc/hub-projection';
import type { HubEvent } from '../../contracts/hub-events';
import { watchHub } from '../../src/main/hub-watcher';
import { createAppServices } from '../../src/main/ipc/app-services';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../src/main/protocol/quota-probe', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/protocol/quota-probe')>(), probeAllCliQuotas: async () => ({}),
}));

const turn = { projectId: 'project', sessionId: 'session', taskId: 'TASK-638' };
const completionEvent = {
  type: 'turn.completed', stopReason: 'interrupted', sessionId: turn.sessionId,
  turnId: 'turn', at: '2026-12-27T00:00:00Z', seq: 1, usage: null,
} as const;

function watcherFixture() {
  const runWatcherCompletion = vi.fn<NonNullable<Parameters<typeof inspectSuspectedDeadlock>[1]['runWatcherCompletion']>>()
    .mockResolvedValue(JSON.stringify({
      verdict: 'deadlocked', confidence: 1, rootCauseCategory: 'tool-loop',
      summaryKo: '도구가 반복 실행됩니다.', evidence: ['동일한 호출'],
      recommendedAction: 'interrupt-and-reassign',
    }));
  const interrupt = vi.fn<(sessionId: string) => Promise<boolean>>();
  const brief = vi.fn(async () => undefined);
  const watch = vi.fn(inspectSuspectedDeadlock);
  const onError = vi.fn();
  const monitor = createDeepSeekTurnMonitor({
    watch, watcherOptions: () => ({ availableClis: ['deepseek', 'codex'], runWatcherCompletion }),
    isActive: () => true, interrupt, brief, onError,
  });
  interrupt.mockImplementation(async () => {
    monitor.observe(turn.sessionId, completionEvent);
    return true;
  });
  return { monitor, watch, runWatcherCompletion, interrupt, brief, onError };
}

afterEach(() => vi.useRealTimers());

describe('DeepSeek 초과시간 감시', () => {
  it.each([['S', 10], ['M', 20], ['L', 35], [undefined, 15]] as const)('%s 크기는 %d분에 한 번 감시한다', async (size, minutes) => {
    vi.useFakeTimers();
    const { monitor, watch, runWatcherCompletion, interrupt, brief, onError } = watcherFixture();
    const job = { ...turn, ...(size === undefined ? {} : { size }) };
    monitor.start(job, 'turn');
    await vi.advanceTimersByTimeAsync(minutes * 60_000 - 1);
    monitor.start(job, 'turn');
    expect(watch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(runWatcherCompletion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ watcherCli: 'codex' }));
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(turn.sessionId);
    expect(brief).toHaveBeenCalledExactlyOnceWith(job, expect.stringContaining('턴 중단 완료. 타 부서 이관'));
    expect(brief.mock.calls).toEqual([[job, expect.stringContaining('동일한 호출')]]);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(watch).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['turn', 'project', 'stop'] as const)('%s 종료 시 타이머를 즉시 정리한다', async (kind) => {
    vi.useFakeTimers();
    const { monitor, watch } = watcherFixture();
    monitor.start(turn, 'turn');
    if (kind === 'turn') monitor.observe(turn.sessionId, completionEvent);
    if (kind === 'project') monitor.closeProject(turn.projectId);
    if (kind === 'stop') monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(watch).not.toHaveBeenCalled();
  });

  it('실행 중 종료하면 CLI 취소 신호를 보내고 늦은 판정을 폐기한다', async () => {
    vi.useFakeTimers();
    const { monitor, runWatcherCompletion, interrupt, brief, onError } = watcherFixture();
    const verdict = await runWatcherCompletion({ watcherCli: 'codex', prompt: 'fixture' });
    runWatcherCompletion.mockClear();
    let finish!: (value: string) => void;
    runWatcherCompletion.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    monitor.start(turn, 'turn');
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    const signal = runWatcherCompletion.mock.calls[0]?.[0].signal;
    expect(signal?.aborted).toBe(false);
    monitor.observe(turn.sessionId, completionEvent);
    expect(signal?.aborted).toBe(true);
    finish(verdict);
    await vi.advanceTimersByTimeAsync(0);
    expect(interrupt).not.toHaveBeenCalled();
    expect(brief).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('라이브러리 전체 산출물 투영', () => {
  it.each([250, 1_050])('%d개 모두 보존하고 재감지 경로를 최신으로 올린다', count => {
    const hub = createHubProjection({ push: () => undefined });
    const add = (file: string) => hub.handle({
      type: 'deliverable.detected', kind: 'image', path: file, sizeBytes: 1,
      sourceTaskId: turn.taskId, origin: 'report-section3', detectedAt: new Date().toISOString(),
    });
    for (let i = 0; i < count; i += 1) add(`out/${i}.png`);
    expect(hub.previews()).toHaveLength(count);
    expect(hub.previews()[0]?.source).toMatchObject({ path: `out/${count - 1}.png` });
    add('OUT/0.PNG');
    expect(hub.previews(['image'])).toHaveLength(count);
    expect(hub.previews()[0]?.source).toMatchObject({ path: 'OUT/0.PNG' });
    hub.reset();
    expect(hub.previews()).toEqual([]);
  });

  it('메인 preview:list 핸들러가 감지 이벤트 1,050건을 모두 반환한다', async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'aistro-v240-preview-')));
    const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
    let emit!: (event: HubEvent) => void;
    vi.mocked(watchHub).mockImplementation(({ onEvent }) => {
      emit = onEvent;
      return { snapshot: () => ({ archiveClosedRows: [], tasks: [] }), close: async () => undefined,
        checkContracts: async () => undefined };
    });
    try {
      const dirPath = path.join(root, 'project');
      const userDataDir = path.join(root, 'profile');
      await mkdir(path.join(dirPath, '_ai_hub', 'codex', 'reports'), { recursive: true });
      await mkdir(userDataDir);
      await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([{
        id: 'project', name: 'Project', initials: 'P', dirPath, kitVersion: 'v1', orgPreset: 'A',
        plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
        roles: [{ rank: 'Head', cli: 'codex', dept: '기획', model: 'demo', effort: 'high' }],
        hasHub: true, hasGit: false, lastOpenedAt: '2026-12-27T00:00:00Z',
      }]));
      const services = await createAppServices({
        userDataDir, resourcesPath: root, deepSeekWatcher: { enableBackground: false },
        push: () => undefined, pickDirectory: async () => ({ canceled: true, dirPath: null }),
        openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
      });
      try {
        const invoke = services.handlers.invoke;
        const opened = await invoke['project:open']({ dirPath });
        expect(opened.ok, opened.error ?? '').toBe(true);
        for (let i = 0; i < 1_050; i += 1) emit({
          type: 'deliverable.detected', kind: 'image', path: `out/${i}.png`, sizeBytes: 1,
          sourceTaskId: turn.taskId, origin: 'report-section3', detectedAt: '2026-12-27T00:00:00Z',
        });
        await vi.waitFor(async () => {
          expect((await invoke['preview:list']({ kinds: ['image'] })).entries).toHaveLength(1_050);
        }, { timeout: 10_000 });
      } finally {
        await services.dispose();
      }
    } finally {
      home.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

it('R4는 설명 길이, 번호안과 기타, 금지 라벨, 선택 카드 1개를 고정한다', () => {
  const r4 = HEAD_RULES_TEXT.split('## R4.')[1]?.split('---')[0];
  for (const text of ['4~5문장', '6~7문장', '**1안**·**2안**·**n안**', '기타(직접 입력)',
    '본문과 선택 카드에는 **논안**', '기계적 라벨을 쓰지 않는다', 'USER-CHOICE', '한 메시지에 카드는 1개']) {
    expect(r4).toContain(text);
  }
  expect(verifyHeadRules(HEAD_RULES_TEXT)).toMatchObject({ ok: true, rawOk: true, actual: HEAD_RULES_SHA256 });
});
