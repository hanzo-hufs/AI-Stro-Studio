/**
 * TASK-205 REQ-3·4: 자동 배정의 조용한 종료 감사, 장부 분리, 시작 스캔 요약.
 */
import { deferred } from '../../fixtures/deferred';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { HubEvent } from '../../../contracts/hub-events';
import type { ProjectRoleSpec, ProjectSummary } from '../../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type DriverStartRequest, type ProtocolSessionDriver,
} from '../../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub, type HubWatchOptions } from '../../../src/main/hub-watcher';
import { createAppServices } from '../../../src/main/ipc/app-services';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';
import { INITIAL_SCAN_MS } from '../../../src/main/ipc/auto-dispatch';
import { INITIAL_SCAN_SKIP_AUDIT_LIMIT, INITIAL_SCAN_SKIPS_FILE } from '../../../src/main/restart/collect';
import { createRestructureService } from '../../../src/main/projects/restructure';
import { ChatEventBus } from '../../../src/main/protocol';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../../src/main/chat', async original => ({ ...await original<typeof import('../../../src/main/chat')>(), createProtocolDriverFactory: vi.fn() }));
vi.mock('../../../src/main/hub-watcher', async original => ({ ...await original<typeof import('../../../src/main/hub-watcher')>(), watchHub: vi.fn() }));
vi.mock('../../../src/main/projects/restructure', async original => {
  const actual = await original<typeof import('../../../src/main/projects/restructure')>();
  return { ...actual, createRestructureService: vi.fn(actual.createRestructureService) };
});
vi.mock('../../../src/main/protocol/quota-probe', async original => {
  const snapshot = (cli: CliId): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, weekly: null, fiveHour: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return { ...await original<typeof import('../../../src/main/protocol/quota-probe')>(), probeAllCliQuotas: async () => ({
    claude: snapshot('claude'), codex: snapshot('codex'), agy: snapshot('agy'), copilot: snapshot('copilot'),
  }) };
});

type Issued = Extract<HubEvent, { type: 'task.issued' }>;
type Snapshot = NonNullable<ReturnType<ReturnType<typeof watchHub>['snapshot']>>;

const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' };
const body: ProjectRoleSpec = { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' };
const extraBody: ProjectRoleSpec = { rank: 'Body', dept: 'QA팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

function mockBodyDriver() {
  const cli = 'claude';
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
  let bus: ChatEventBus;
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec(): never { throw new Error('테스트는 CLI를 실행하지 않습니다.'); },
    async start(input: DriverStartRequest) {
      bus = new ChatEventBus({ sessionId: input.sessionId });
      bus.on(event => { for (const listener of listeners) listener(event); });
      const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false,
        model: input.selection?.model ?? 'claude-sonnet-5-5', effort: input.selection?.effort ?? 'high' };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: input.permissionMode });
      return result;
    },
    onEvent(listener: Parameters<ProtocolSessionDriver['onEvent']>[0]) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadHistory: async () => [],
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>(async (_parts, origin) => {
      bus.emit({ type: 'turn.started', turnId: 't1', origin });
      return { accepted: true, turnId: 't1' };
    }),
    setModel: vi.fn<ProtocolSessionDriver['setModel']>(async () => true),
    setPermissionMode: async () => true,
    decideApproval: async () => true,
    interrupt: async () => undefined,
    close: vi.fn<ProtocolSessionDriver['close']>(async reason => {
      bus.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
    }),
  } satisfies ProtocolSessionDriver;
  return driver;
}

function issued(taskId = 'TASK-205'): Issued {
  return { type: 'task.issued', ai: 'claude', taskId, size: 'M', dep: 'D0', recommendedModel: 'Claude Sonnet 5.5 + high', contracts: [] };
}

function taskEntry(event: Issued, state = '발행됨'): Snapshot {
  return {
    archiveClosedRows: [],
    tasks: [{ event, predecessors: [], supersedes: null, workType: null, contractRefsValid: true }],
    status: { rev: 1, rows: [{ id: event.taskId, ai: event.ai, state, replacement: null, replacementAi: null }] },
  };
}

async function auditRecords(userDataDir: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(path.join(userDataDir, 'audit.jsonl'), 'utf8').catch(() => '');
  return text.trim() === '' ? [] : text.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
}

async function waitAudit(userDataDir: string, match: (row: Record<string, unknown>) => boolean, timeout = 4_000) {
  const deadline = Date.now() + timeout;
  let dispatch: Record<string, unknown>[] = [];
  while (Date.now() < deadline) {
    const rows = await auditRecords(userDataDir);
    dispatch = rows.filter(row => row['kind'] === 'dispatch');
    const found = rows.filter(match);
    if (found.length > 0) return found;
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  }
  expect(0, JSON.stringify(dispatch)).toBeGreaterThan(0);
  return [];
}

async function harness(over: { readonly snapshot?: () => Snapshot | undefined } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-dispatch-silent-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  let emit: HubWatchOptions['onEvent'] = () => undefined;
  let snapshot: Snapshot | undefined = over.snapshot?.() ?? { archiveClosedRows: [], tasks: [], status: { rev: 1, rows: [] } };
  vi.mocked(watchHub).mockImplementation(({ onEvent }) => {
    emit = onEvent;
    return { close: async () => undefined, snapshot: () => snapshot ?? { archiveClosedRows: [], tasks: [] }, checkContracts: async () => undefined };
  });
  vi.mocked(createProtocolDriverFactory).mockReturnValue(() => mockBodyDriver());
  const dirPath = path.join(root, 'workspace');
  await mkdir(path.join(dirPath, '_ai_hub', 'claude', 'tasks'), { recursive: true });
  const project: ProjectSummary = {
    id: 'p-silent', name: 'DEMO', initials: 'D', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [head, body], hasHub: true, hasGit: false, lastOpenedAt: '2026-12-18T00:00:00.000Z',
  };
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push: vi.fn(),
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  cleanups.push(() => services.dispose());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  expect(await services.handlers.invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
  async function pastStartup() {
    await vi.advanceTimersByTimeAsync(INITIAL_SCAN_MS);
  }
  async function writeTask(taskId: string) {
    await writeFile(path.join(dirPath, '_ai_hub', 'claude', 'tasks', `${taskId}.md`), `# ${taskId}\n- **작업 ID:** \`${taskId}\`\n- **작업 크기:** \`M\`\n- **의존 등급:** \`D0\``);
  }
  return {
    userDataDir, project, services, emit: (event: HubEvent) => emit(event),
    setSnapshot(next: Snapshot | undefined) { snapshot = next; },
    pastStartup, writeTask,
  };
}

describe('REQ-4 재현', () => {
  it('첫 배정이 사전 점검으로 건너뛴 작업을 고쳐 재저장하면 다시 배정된다', async () => {
    const t = await harness();
    const event = issued('TASK-110');
    await t.writeTask(event.taskId);
    t.setSnapshot(taskEntry(event, '진행중'));
    await t.pastStartup();
    t.emit(event);
    await waitAudit(t.userDataDir, row => row['action'] === 'auto-dispatch-skip' && row['taskId'] === event.taskId && row['reasons'] === 'preflight');
    t.setSnapshot(taskEntry(event));
    t.emit(event);
    const accepted = await waitAudit(t.userDataDir, row => row['action'] === 'auto-dispatch' && row['taskId'] === event.taskId && row['ok'] === true);
    expect(accepted[0]).toMatchObject({ kind: 'dispatch', action: 'auto-dispatch', projectId: t.project.id, taskId: event.taskId, ok: true });
    expect(['ok', 'queued']).toContain(accepted[0]?.['reasons']);
  });

  it('이미 배정된 작업은 재저장해도 다시 배정되지 않고 already-dispatched만 남긴다', async () => {
    const t = await harness();
    const event = issued('TASK-111');
    await t.writeTask(event.taskId);
    t.setSnapshot(taskEntry(event));
    await t.pastStartup();
    t.emit(event);
    await waitAudit(t.userDataDir, row => row['action'] === 'auto-dispatch' && row['taskId'] === event.taskId && row['ok'] === true);
    t.emit(event);
    await waitAudit(t.userDataDir, row => row['action'] === 'dispatch-skipped' && row['reasons'] === 'already-dispatched' && row['taskId'] === event.taskId);
    const rows = (await auditRecords(t.userDataDir)).filter(row => row['action'] === 'auto-dispatch' && row['taskId'] === event.taskId);
    expect(rows).toHaveLength(1);
  });

  it('활동 기록 경로가 쓰기를 실패해도 새 지시서는 배정되고 activity-write-failed를 남긴다', async () => {
    const t = await harness();
    await writeFile(path.join(t.userDataDir, 'activity'), 'not-a-directory');
    const event = issued('TASK-112');
    await t.writeTask(event.taskId);
    t.setSnapshot(taskEntry(event));
    await t.pastStartup();
    t.emit(event);
    await waitAudit(t.userDataDir, row => row['action'] === 'dispatch-skipped' && row['reasons'] === 'activity-write-failed' && row['taskId'] === event.taskId);
    await waitAudit(t.userDataDir, row => row['action'] === 'auto-dispatch' && row['taskId'] === event.taskId && row['ok'] === true);
  });

  it('동결 중 발행된 지시서는 frozen-held를 남기고 해제 뒤 배정된다', async () => {
    const actual = await vi.importActual<typeof import('../../../src/main/projects/restructure')>('../../../src/main/projects/restructure');
    const entered = deferred<void>();
    const release = deferred<void>();
    vi.mocked(createRestructureService).mockImplementationOnce(deps => actual.createRestructureService({
      ...deps,
      execute: async (job, before, signal) => {
        entered.resolve();
        await release.promise;
        return deps.execute(job, before, signal);
      },
    }));
    const t = await harness();
    const event = issued('TASK-113');
    await t.writeTask(event.taskId);
    t.setSnapshot(taskEntry(event));
    await t.pastStartup();
    vi.useRealTimers();
    const apply = t.services.handlers.invoke['project:restructure-apply']({
      projectId: t.project.id, action: 'apply-now', irreversibleAck: true, roles: [head, extraBody, body],
    });
    try {
      await Promise.race([entered.promise, apply.then(result => { throw new Error(result.error ?? '개편 적용 단계에 진입하지 않았습니다.'); })]);
      expect(t.services.isRestructureFrozen()).toBe(true);
      t.emit(event);
      await waitAudit(t.userDataDir, row => row['action'] === 'dispatch-skipped' && row['reasons'] === 'frozen-held' && row['taskId'] === event.taskId);
    } finally {
      release.resolve();
      await apply;
    }
    expect((await apply).ok).toBe(true);
    await waitAudit(t.userDataDir, row => row['action'] === 'dispatch-skipped' && row['reasons'] === 'frozen-resumed' && row['taskId'] === event.taskId);
    await waitAudit(t.userDataDir, row => row['action'] === 'auto-dispatch' && row['taskId'] === event.taskId && row['ok'] === true);
  }, 15_000);

  it('시작 스캔 건너뜀은 프로젝트당 한 줄 요약이고 0건이면 줄을 남기지 않는다', async () => {
    const t = await harness();
    const ids = Array.from({ length: 12 }, (_, index) => `TASK-${String(200 + index).padStart(3, '0')}`);
    for (const id of ids) t.emit(issued(id));
    await t.pastStartup();
    const skips = await waitAudit(t.userDataDir, row => row['action'] === 'skip-initial-scan' && row['projectId'] === t.project.id);
    expect(skips).toHaveLength(1);
    expect(skips[0]).toMatchObject({
      kind: 'dispatch', action: 'skip-initial-scan', projectId: t.project.id, taskId: ids[0], count: 12,
    });
    expect(String(skips[0]?.['reasons']).split(',')).toEqual(ids.slice(0, INITIAL_SCAN_SKIP_AUDIT_LIMIT));
    const sidecar = JSON.parse(await readFile(path.join(t.userDataDir, INITIAL_SCAN_SKIPS_FILE), 'utf8')) as { byProject: Record<string, string[]> };
    expect(sidecar.byProject[t.project.id]).toEqual(ids);
    const later = issued('TASK-099');
    t.emit(later);
    await vi.advanceTimersByTimeAsync(0);
    const after = (await auditRecords(t.userDataDir)).filter(row => row['action'] === 'skip-initial-scan');
    expect(after).toHaveLength(1);
  });

  it('기존 auto-dispatch·auto-dispatch-skip 줄 형식은 그대로다', async () => {
    const skip = { kind: 'dispatch', at: '2026-12-18T00:00:00.000Z', action: 'auto-dispatch-skip', projectId: 'p', taskId: 'TASK-050', reasons: 'preflight', title: '본문' };
    const ok = { kind: 'dispatch', at: '2026-12-18T00:00:00.000Z', action: 'auto-dispatch', projectId: 'p', taskId: 'TASK-050', ok: true, reasons: 'ok', prompt: '진행해' };
    expect(sanitizeAuditRecord(skip)).toEqual({
      kind: 'dispatch', at: '2026-12-18T00:00:00.000Z', action: 'auto-dispatch-skip', projectId: 'p', taskId: 'TASK-050', reasons: 'preflight',
    });
    expect(sanitizeAuditRecord(ok)).toEqual({
      kind: 'dispatch', at: '2026-12-18T00:00:00.000Z', action: 'auto-dispatch', projectId: 'p', taskId: 'TASK-050', ok: true, reasons: 'ok',
    });
    const t = await harness();
    const event = issued('TASK-114');
    await t.writeTask(event.taskId);
    t.setSnapshot(taskEntry(event, '진행중'));
    await t.pastStartup();
    t.emit(event);
    const skipped = await waitAudit(t.userDataDir, row => row['action'] === 'auto-dispatch-skip' && row['taskId'] === event.taskId);
    expect(Object.keys(skipped[0] ?? {}).sort()).toEqual(['action', 'at', 'kind', 'projectId', 'reasons', 'taskId'].sort());
  });
});
