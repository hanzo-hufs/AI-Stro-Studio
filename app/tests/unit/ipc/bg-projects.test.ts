import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { HubEvent } from '../../../contracts/hub-events';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest,
  type ProtocolSessionDriver, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub, type HubWatchOptions } from '../../../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../../../src/main/ipc/app-services';
import { INITIAL_SCAN_MS } from '../../../src/main/ipc/auto-dispatch';
import { hubReplayStorage } from '../../../src/main/ipc/hub-replay-cursor';
import { ChatEventBus } from '../../../src/main/protocol';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/restart/version-brief', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/restart/version-brief')>(),
  checkAppVersionUpgrade: ({ currentVersion }: { currentVersion: string }) => ({ previousVersion: currentVersion, upgraded: false }),
}));
vi.mock('../../../src/main/chat', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../../src/main/hub-watcher', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../../src/main/protocol/quota-probe', async importOriginal => {
  const sample = (cli: CliId): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await importOriginal<typeof import('../../../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

const turnId = 'turn-1';

function mockDriver(cli: CliId) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
  let bus: ChatEventBus;
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec(): never { throw new Error('테스트는 CLI 프로세스를 시작하지 않습니다.'); },
    async start(request: DriverStartRequest) {
      bus = new ChatEventBus({ sessionId: request.sessionId });
      bus.on(event => { for (const listener of listeners) listener(event); });
      const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false, model: 'demo', effort: null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: request.permissionMode });
      return result;
    },
    onEvent(listener: Parameters<ProtocolSessionDriver['onEvent']>[0]) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadHistory: async () => [],
    sendTurn: vi.fn(async (_parts: readonly UserInputPart[], origin: TurnOrigin) => {
      bus.emit({ type: 'turn.started', turnId, origin });
      return { accepted: true, turnId } as const;
    }),
    interrupt: async () => undefined,
    decideApproval: async () => true,
    setModel: async () => true,
    setPermissionMode: async () => true,
    close: vi.fn<ProtocolSessionDriver['close']>(async () => undefined),
  } satisfies ProtocolSessionDriver;

  return {
    driver,
    requestApproval() {
      bus.emit({ type: 'approval.requested', approvalId: 'approval-1', turnId, kind: 'command',
        title: '비밀 제목', detail: '비밀 본문', allowed: ['allow-once', 'deny'],
        toolCallId: null, toolName: null, changes: [], gateRules: ['G-03'] });
    },
    finish() {
      bus.emit({ type: 'turn.completed', turnId, stopReason: 'end_turn', usage: {
        inputTokens: 12, outputTokens: 8, cachedInputTokens: null, thinkingTokens: null, contextUsed: null, contextSize: null,
      } });
    },
  };
}

async function createProject(root: string, id: string, cli: CliId): Promise<ProjectSummary> {
  const dirPath = path.join(root, id);
  await mkdir(path.join(dirPath, '_ai_hub'), { recursive: true });
  return {
    id, name: id, initials: id.slice(-1), dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [{ rank: 'Head', cli, dept: '기획', model: 'demo', effort: 'high' }],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-14T00:00:00.000Z',
  };
}

const waitForBackground = <T>(observe: () => T | Promise<T>) => vi.waitFor(observe, { timeout: 5_000 });

it('프로젝트 전환 후 백그라운드 세션과 허브를 유지하고 삭제 및 앱 종료에서 정리한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-bg-projects-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  const watchers = new Map<string, { emit: HubWatchOptions['onEvent']; close: ReturnType<typeof vi.fn> }>();
  vi.mocked(watchHub).mockImplementation(({ root: projectRoot, onEvent }) => {
    const close = vi.fn(async () => undefined);
    watchers.set(projectRoot, { emit: onEvent, close });
    return { close, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined };
  });
  const projectADriver = mockDriver('copilot');
  const projectBDriver = mockDriver('codex');
  vi.mocked(createProtocolDriverFactory).mockReturnValue(cli => cli === 'copilot' ? projectADriver.driver : projectBDriver.driver);

  try {
    const [projectA, projectB] = await Promise.all([
      createProject(root, 'project-A', 'copilot'), createProject(root, 'project-B', 'codex'),
    ]);
    const plan = path.join(projectA.dirPath, '_ai_hub', '00_plan');
    await mkdir(plan);
    await writeFile(path.join(plan, 'STATUS.md'), [
      '| 작업 ID | 담당 AI | 제목 | 상태 |', '| --- | --- | --- | --- |',
      '| TASK-001 | copilot | 작업 트리 IPC | 발행됨 |',
    ].join('\n'));
    const userDataDir = path.join(root, 'profile');
    await mkdir(userDataDir);
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([projectA, projectB]));
    const push = vi.fn<PushFn>();
    const showNotification = vi.fn();
    const previewHost = { show: vi.fn(async () => ({ ok: true as const })), setBounds: vi.fn(() => true), close: vi.fn() };
    const services = await createAppServices({
      userDataDir, resourcesPath: root, push, showNotification,
      getPreviewHost: () => previewHost,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });

    try {
      const invoke = services.handlers.invoke;
      expect(await invoke['hub:work-tree']({ projectId: 'unknown' })).toMatchObject({ ok: false, nodes: [] });
      expect(await invoke['hub:work-tree']({ projectId: projectA.id })).toMatchObject({
        ok: true, nodes: [{ id: 'TASK-001', title: '작업 트리 IPC', status: 'issued' }],
      });
      // DEC-60 이후 기본 권한은 proactive라 비크리티컬 승인이 자동 허용된다. 이 테스트는 승인 대기 알림을 보려는 것이므로 전역 기본을 ask로 고른다.
      expect(await invoke['settings:global-update']({ patch: {
        notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: false },
        defaultPermissionMode: 'ask',
      } })).toMatchObject({ ok: true });
      const open = async (project: ProjectSummary, cli: CliId) => {
        expect(await invoke['project:open']({ dirPath: project.dirPath })).toMatchObject({ ok: true, project: { id: project.id } });
        await vi.advanceTimersByTimeAsync(INITIAL_SCAN_MS);
        const chat = await invoke['chat:open']({ projectId: project.id, roleKey: 'role-0', cli, role: 'Head',
          selection: null, resumeMode: 'auto', start: true });
        expect(chat).toMatchObject({ sessionId: expect.any(String), state: 'IDLE_PROMPT', error: null });
        expect(await invoke['chat:send']({ sessionId: chat.sessionId!, parts: [{ type: 'text', text: '작업 시작' }] }))
          .toMatchObject({ accepted: true });
      };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await open(projectA, 'copilot');
      previewHost.close.mockClear();
      const target = { type: 'file', path: 'plan.html' } as const;
      const bounds = { x: 0, y: 0, width: 100, height: 100 };
      expect(await invoke['preview:show-view']({ target, bounds })).toEqual({ ok: true });
      expect(previewHost.show).toHaveBeenCalledExactlyOnceWith(target, bounds);
      expect(await invoke['preview:set-bounds']({ bounds })).toEqual({ ok: true });
      expect(previewHost.setBounds).toHaveBeenCalledExactlyOnceWith(bounds);
      expect(await invoke['preview:close-view']({})).toEqual({ ok: true });
      expect(previewHost.close).toHaveBeenCalledTimes(1);
      await invoke['preview:show-view']({ target, bounds });
      const statusA = { projectId: projectA.id, watching: true, activeClis: ['copilot'], busyCount: 1, approvalCount: 0 };
      await waitForBackground(() => expect(push).toHaveBeenCalledWith('project:bg-status-changed', { projects: [statusA] }));
      await open(projectB, 'codex');
      expect(previewHost.close).toHaveBeenCalledTimes(2);
      const statusB = { projectId: projectB.id, watching: true, activeClis: ['codex'], busyCount: 1, approvalCount: 0 };
      expect(await invoke['project:bg-status']({})).toEqual({ projects: [statusA, statusB] });

      const watcherA = watchers.get(projectA.dirPath)!;
      const watcherB = watchers.get(projectB.dirPath)!;
      expect(watcherA.close).not.toHaveBeenCalled();
      expect(projectADriver.driver.close).not.toHaveBeenCalled();

      push.mockClear();
      const issuedA: HubEvent = { type: 'task.issued', ai: 'copilot', taskId: 'TASK-013', size: 'S', dep: 'D0',
        recommendedModel: null, contracts: [] };
      const issuedB: HubEvent = { ...issuedA, ai: 'codex', taskId: 'TASK-014' };
      const reportA: HubEvent = { type: 'report.state', ai: 'copilot', taskId: issuedA.taskId, state: 'COMPLETE' };
      watcherA.emit(issuedA);
      watcherB.emit(issuedB);
      projectADriver.requestApproval();
      await waitForBackground(() => expect(push).toHaveBeenCalledWith('project:bg-status-changed', {
        projects: [{ ...statusA, busyCount: 0, approvalCount: 1 }, statusB],
      }));
      await waitForBackground(() => expect(showNotification).toHaveBeenCalledWith('AI-Stro 승인 대기', '[project-A] 기획 — 승인 요청 대기 중'));
      projectADriver.finish();
      watcherA.emit(reportA);

      await waitForBackground(async () => {
        const activity = await invoke['activity:summary']({ projectId: projectA.id });
        expect(activity).toMatchObject({ totalTurns: 1, totalTokens: 20, totalReports: 1 });
        expect(activity.recent).toEqual(expect.arrayContaining([
          expect.objectContaining({ projectId: projectA.id, cli: 'copilot', kind: 'task.issued', taskId: issuedA.taskId }),
          expect.objectContaining({ projectId: projectA.id, cli: 'copilot', kind: 'report.complete', taskId: issuedA.taskId }),
        ]));
        expect(showNotification).toHaveBeenCalledWith('AI-Stro 보고서 완료', '[project-A] TASK-013 완료 보고서 도착');
      });
      await waitForBackground(() => expect(push).toHaveBeenCalledWith('hub:event', issuedB));
      expect(push).not.toHaveBeenCalledWith('hub:event', issuedA);
      expect(push).not.toHaveBeenCalledWith('hub:event', reportA);
      expect(push.mock.calls.filter(([channel]) => channel === 'queue:changed')).toEqual([
        ['queue:changed', { items: [{ ai: 'codex', taskId: issuedB.taskId, status: '발행됨', recommendedModel: null, position: 1 }] }],
      ]);
      expect(await invoke['project:bg-status']({})).toEqual({ projects: [{ ...statusA, busyCount: 0 }, statusB] });

      expect(await invoke['project:delete']({ projectId: projectA.id, confirmName: projectA.name, mode: 'trash' }))
        .toEqual({ ok: true, error: null });
      expect(watcherA.close).toHaveBeenCalledTimes(1);
      expect(projectADriver.driver.close).toHaveBeenCalledTimes(1);
      expect(watcherB.close).not.toHaveBeenCalled();
      expect(projectBDriver.driver.close).not.toHaveBeenCalled();
      expect(await invoke['project:bg-status']({})).toEqual({ projects: [statusB] });
      await waitForBackground(() => expect(push).toHaveBeenCalledWith('project:bg-status-changed', { projects: [statusB] }));
    } finally {
      vi.useRealTimers();
      await services.dispose();
    }

    expect(watchers.get(projectA.dirPath)?.close).toHaveBeenCalledTimes(1);
    expect(watchers.get(projectB.dirPath)?.close).toHaveBeenCalledTimes(1);
    expect(projectADriver.driver.close).toHaveBeenCalledTimes(1);
    expect(projectBDriver.driver.close).toHaveBeenCalledTimes(1);
    expect(previewHost.close).toHaveBeenCalledTimes(3);
  } finally {
    home.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

it('재시작 초기 스캔의 새 자동 배정과 수동 확인을 같은 FIFO에 넣고 보고 결과를 Body에 남긴다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-startup-replay-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  const head = mockDriver('codex');
  const body = mockDriver('claude');
  vi.mocked(createProtocolDriverFactory).mockReturnValue(cli => cli === 'claude' ? body.driver : head.driver);
  try {
    const headProject = await createProject(root, 'project-replay', 'codex');
    const project: ProjectSummary = { ...headProject, roles: [...headProject.roles,
      { rank: 'Body', cli: 'claude', dept: '구현', model: 'Sonnet 5.5', effort: 'medium' }] };
    const userDataDir = path.join(root, 'profile');
    await mkdir(userDataDir);
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));

    const baseline = Date.now() - 60_000;
    await hubReplayStorage(userDataDir, project.id).write(baseline);
    type Issued = Extract<HubEvent, { type: 'task.issued' }>;
    const oldTask: Issued = { type: 'task.issued', ai: 'claude', taskId: 'TASK-021', size: 'S', dep: 'D0', recommendedModel: null, contracts: [] };
    const newTask = { ...oldTask, taskId: 'TASK-022' };
    const newReport: HubEvent = { type: 'report.state', ai: 'claude', taskId: 'TASK-020', state: 'COMPLETE' };
    const hubDir = path.join(project.dirPath, '_ai_hub', 'claude');
    const files = [[path.join(hubDir, 'tasks', 'TASK-021.md'), baseline - 10_000],
      [path.join(hubDir, 'tasks', 'TASK-022.md'), baseline + 10_000],
      [path.join(hubDir, 'tasks', 'TASK-024.md'), baseline - 5_000],
      [path.join(hubDir, 'reports', 'TASK-020_report.md'), baseline + 5_000]] as const;
    for (const [file, time] of files) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, '테스트 문서');
      await utimes(file, time / 1000, time / 1000);
    }

    let emit: HubWatchOptions['onEvent'];
    vi.mocked(watchHub).mockImplementation(({ onEvent }) => {
      emit = onEvent;
      return {
        close: async () => undefined, checkContracts: async () => undefined,
        snapshot: () => ({
          archiveClosedRows: [],
          tasks: [oldTask, newTask].map(event => ({ event, predecessors: [], supersedes: null, workType: null, contractRefsValid: true })),
          status: { rev: 1, rows: [oldTask, newTask].map(event => ({ id: event.taskId, ai: event.ai, state: '발행됨', replacement: null, replacementAi: null })) },
        }),
      };
    });
    const push = vi.fn<PushFn>();
    const services = await createAppServices({ userDataDir, resourcesPath: root, push,
      pickDirectory: async () => ({ canceled: true, dirPath: null }), openExternalUrl: async () => undefined,
      openPath: async () => '', trashItem: async () => undefined });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const invoke = services.handlers.invoke;
      expect(await invoke['project:open']({ dirPath: project.dirPath })).toMatchObject({ ok: true });
      const h = await invoke['chat:open']({ projectId: project.id, roleKey: 'role-0', cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true });
      const b = await invoke['chat:open']({ projectId: project.id, roleKey: 'role-1', cli: 'claude', role: 'Body', selection: null, resumeMode: 'auto', start: true });
      expect(b.sessionId).toEqual(expect.any(String));
      await invoke['chat:send']({ sessionId: h.sessionId!, parts: [{ type: 'text', text: '먼저 이 작업을 처리해' }] });
      await invoke['chat:send']({ sessionId: b.sessionId!, parts: [{ type: 'text', text: '현재 작업을 마무리해' }] });
      body.driver.sendTurn.mockClear();
      expect(await invoke['task:dispatch-confirm']({ projectId: project.id, taskId: 'TASK-024', roleKey: 'role-1',
        selection: { model: 'Sonnet 5.5', effort: 'medium' } })).toEqual({ ok: true, sessionId: b.sessionId, error: null });
      emit!(newTask);
      emit!(oldTask);
      emit!(newReport);
      emit!(newReport);
      await waitForBackground(() => expect(push).toHaveBeenCalledWith('hub:event', newReport));
      expect(body.driver.sendTurn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(INITIAL_SCAN_MS);

      await waitForBackground(() => expect(push).toHaveBeenCalledWith('chat:event', expect.objectContaining({ sessionId: b.sessionId, events: expect.arrayContaining([
        expect.objectContaining({ type: 'session.notice', text: '📥 TASK-022 배정 대기열 2번째로 추가됨 (우선순위 보통)' }),
      ]) })));
      expect(body.driver.sendTurn).not.toHaveBeenCalled();
      body.finish();
      await waitForBackground(() => expect(body.driver.sendTurn).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: 'TASK-024 진행해' }], 'chain'));
      body.finish();
      await waitForBackground(() => expect(body.driver.sendTurn).toHaveBeenNthCalledWith(2, [{ type: 'text', text: 'TASK-022 진행해' }], 'chain'));
      expect(push.mock.calls.filter(([channel]) => channel === 'head:review-queued')).toHaveLength(1);
      expect(push).toHaveBeenCalledWith('chat:event', expect.objectContaining({ sessionId: b.sessionId, events: expect.arrayContaining([
        expect.objectContaining({ type: 'session.notice', text: '✅ Head에게 보고 요청을 성공적으로 보냈어요 (TASK-020)' }),
      ]) }));
      await waitForBackground(async () => {
        const history = await invoke['chat:history']({ projectId: project.id, roleKey: 'role-1', beforeItemId: null, limit: 10 });
        expect(history.items).toContainEqual(expect.objectContaining({ kind: 'notice', text: '✅ Head에게 보고 요청을 성공적으로 보냈어요 (TASK-020)' }));
      });
    } finally {
      vi.useRealTimers();
      await services.dispose();
    }
  } finally {
    home.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
