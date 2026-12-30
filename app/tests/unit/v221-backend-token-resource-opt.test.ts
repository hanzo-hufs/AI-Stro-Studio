/**
 * TASK-615: 플러그인 프롬프트 압축·캐시 · 제안 파일/세션 유휴 폴링 제거 · 허브 초기 스캔의 종결 지시서 생략.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../contracts/cli-adapter';
import type { HubEvent } from '../../contracts/hub-events';
import type { PersonalPlansConfig, ProjectRoleSpec, RoleProposalPayload } from '../../contracts/ipc-channels';
import type { UserInputPart } from '../../contracts/protocol-engine';
import { ChatService } from '../../src/main/chat';
import { watchHub } from '../../src/main/hub-watcher';
import { createAppServices } from '../../src/main/ipc/app-services';
import { createSessionService } from '../../src/main/ipc/session-service';
import { createPluginStore } from '../../src/main/plugins';
import { readPlanFile } from '../../src/main/projects/plan-files';
import { createRoleProposalService } from '../../src/main/projects/role-proposals';
import type { CliQuotaSnapshot } from '../../src/main/protocol/quota-probe';

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/projects/plan-files', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/main/projects/plan-files')>();
  return { ...actual, readPlanFile: vi.fn(actual.readPlanFile) };
});
vi.mock('../../src/main/protocol/quota-probe', async importOriginal => {
  const sample = (cli: CliId): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: false, loggedIn: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await importOriginal<typeof import('../../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({ claude: sample('claude'), codex: sample('codex'), agy: sample('agy'), copilot: sample('copilot') }),
  };
});

vi.setConfig({ testTimeout: 30_000 });
const scratch: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 3 })));
});

async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-615-')));
  scratch.push(dir);
  return dir;
}

async function put(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, 'utf8');
}

const PLUGIN_HEADER = '[활성 AI-Stro 플러그인 목록 시작]';
const blocksOf = (context: string) => context.split('\n').filter(line => line.startsWith('{'))
  .map(line => JSON.parse(line) as Record<string, string>);

async function installSkill(store: ReturnType<typeof createPluginStore>, name: string, description: string, body: string) {
  const source = await tempDir();
  await put(path.join(source, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
  return store.installPlugin({ source, scope: 'global', name });
}

describe('REQ-1 플러그인 컨텍스트 압축·캐시', () => {
  it('7개 샘플에서 예전 형식보다 50% 이상 작고 roots 1회 + name·dir·desc·summary만 싣는다', async () => {
    const userDataDir = await tempDir();
    const store = createPluginStore({ userDataDir });
    const samples = Array.from({ length: 7 }, (_, index) => ({
      name: `skill-${index}`,
      description: `Sample skill ${index} description. ${'Reviews code and reports findings. '.repeat(6)}`.trim(),
      body: `# Skill ${index}\n\n${'Follow the checklist before editing any file. '.repeat(10)}`,
    }));
    for (const sample of samples) await installSkill(store, sample.name, sample.description, sample.body);

    const context = await store.buildActivePluginPromptContext();
    const entries = await store.listPlugins();
    // 예전 형식을 상한 없이 그대로 재현한다(scope·entryKind·path 포함, 설명 전체, 요약 220자).
    const clean = (text: string) => text.replace(/\s+/g, ' ').trim();
    const legacy = [
      context.split('\n').slice(0, 2).join('\n'),
      ...entries.map(entry => JSON.stringify({
        name: entry.name, description: entry.description, scope: entry.scope, entryKind: entry.entryKind,
        path: path.join(userDataDir, 'plugins', 'global', entry.storageRelPath),
        summary: clean(samples.find(sample => sample.name === entry.name)!.body).slice(0, 220),
      })),
      '[활성 AI-Stro 플러그인 목록 끝]',
    ].join('\n');

    const blocks = blocksOf(context);
    expect(context).toContain('roots:');
    expect(blocks).toHaveLength(7);
    for (const block of blocks) {
      expect(Object.keys(block)).toEqual(['name', 'dir', 'desc', 'summary']);
      expect(block.dir).toMatch(/^g\//);
      expect(Array.from(block.desc!).length).toBeLessThanOrEqual(100);
      expect(Array.from(block.summary!).length).toBeLessThanOrEqual(100);
    }
    expect(Buffer.byteLength(context)).toBeLessThanOrEqual(Buffer.byteLength(legacy) / 2);
    expect(Buffer.byteLength(context)).toBeLessThanOrEqual(4096);
  });

  it('설명과 같은 요약·빈 값은 생략한다', async () => {
    const store = createPluginStore({ userDataDir: await tempDir() });
    await installSkill(store, 'same', '같은 문장', '같은 문장');
    await installSkill(store, 'empty-body', '설명만', '');
    expect(blocksOf(await store.buildActivePluginPromptContext()).map(({ dir: _dir, ...rest }) => rest))
      .toEqual([{ name: 'empty-body', desc: '설명만' }, { name: 'same', desc: '같은 문장' }]);
  });

  it('변경이 없으면 SKILL.md를 다시 읽지 않고, 상태 변경 때 리비전을 올려 다시 만든다', async () => {
    const userDataDir = await tempDir();
    const store = createPluginStore({ userDataDir });
    const entry = await installSkill(store, 'cached', '설명', '처음 본문');
    const revision = store.getRevision();
    expect(revision).toBeGreaterThan(0);
    const first = await store.buildActivePluginPromptContext();

    await put(path.join(userDataDir, 'plugins', 'global', entry.storageRelPath, 'SKILL.md'), '바뀐 본문');
    expect(await store.buildActivePluginPromptContext()).toBe(first);
    expect(store.getRevision()).toBe(revision);

    await store.setPluginEnabled({ pluginId: entry.id, scope: 'global', enabled: true });
    expect(store.getRevision()).toBe(revision + 1);
    expect(await store.buildActivePluginPromptContext()).toContain('바뀐 본문');
    await store.removePlugin({ pluginId: entry.id, scope: 'global' });
    expect(store.getRevision()).toBe(revision + 2);
    expect(await store.buildActivePluginPromptContext()).toBe('');
  });

  it('claude·deepseek는 본문을 넣지 않고, 다른 CLI는 세션당 리비전이 바뀔 때만 1회 넣는다', async () => {
    const root = await tempDir();
    vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
    const dirPath = path.join(root, 'workspace');
    await mkdir(path.join(dirPath, '_ai_hub', '00_plan'), { recursive: true });
    const userDataDir = path.join(root, 'profile');
    const entry = await installSkill(createPluginStore({ userDataDir }), 'injected', '주입 설명', '주입 본문');
    const services = await createAppServices({
      userDataDir, resourcesPath: root, push: vi.fn(), trashItem: async () => undefined,
      updater: { disabled: true }, getPreviewHost: () => null,
      pickDirectory: async () => ({ canceled: true, dirPath: null }), openExternalUrl: async () => undefined, openPath: async () => '',
    });
    try {
      const { invoke } = services.handlers;
      const roles: ProjectRoleSpec[] = [
        { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        { rank: 'Body', dept: '코어 개발팀', cli: 'claude', model: 'claude-sonnet', effort: 'medium' },
      ];
      const plans: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' };
      const created = await invoke['project:create']({
        mode: 'open', name: 'Demo', dirPath, kitVersion: '1.5.0', initGit: false, topic: '검증', orgPreset: 'D', roles, plans,
      });
      expect(created.ok, created.error ?? '').toBe(true);
      const projectId = created.project!.id;
      vi.spyOn(ChatService.prototype, 'sessionIdentity').mockImplementation(id =>
        ({ projectId, roleKey: 'role-1', rank: 'Body', cli: id.split(':')[0] as CliId }));
      const send = vi.spyOn(ChatService.prototype, 'send').mockResolvedValue({ accepted: true, turnId: 'turn' });
      const injected = async (sessionId: string): Promise<boolean> => {
        await invoke['chat:send']({ sessionId, parts: [{ type: 'text', text: '안녕하세요' }] });
        const parts = send.mock.calls.at(-1)![1] as readonly UserInputPart[];
        return parts.some(part => part.type === 'text' && part.text.includes(PLUGIN_HEADER));
      };

      expect(await injected('claude:a')).toBe(false);
      expect(await injected('deepseek:a')).toBe(false);
      for (const cli of ['codex', 'agy', 'grok', 'copilot']) {
        expect(await injected(`${cli}:a`), cli).toBe(true);
        expect(await injected(`${cli}:a`), cli).toBe(false);
      }

      const toggle = (enabled: boolean) => invoke['plugins:toggle']({ pluginId: entry.id, scope: 'global', enabled });
      expect((await toggle(true)).ok).toBe(true);
      expect(await injected('codex:a')).toBe(false); // 리비전은 올랐지만 본문이 같으면 다시 넣지 않는다.
      await toggle(false);
      expect(await injected('codex:a')).toBe(false);
      await toggle(true);
      expect(await injected('codex:a')).toBe(true);
    } finally {
      await services.dispose();
    }
  });
});

describe('REQ-2 제안 파일 변경 감시', () => {
  const proposal: RoleProposalPayload = {
    proposalId: 'p1', proposedBy: 'head', reason: '검증', status: 'pending', createdAt: '2026-12-26T00:00:00.000Z',
    role: { rank: 'Body', dept: '검증팀', cli: 'claude', model: 'claude-sonnet', effort: 'medium' },
  };
  const projects = { find: async () => null, updateRoles: vi.fn() };
  const tick = () => new Promise(resolve => setTimeout(resolve, 150));
  const read = vi.mocked(readPlanFile);

  it('파일이 없거나 그대로면 다시 읽지 않고, 생기거나 바뀌면 알린다', async () => {
    const root = await tempDir();
    const file = path.join(root, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json');
    await mkdir(path.dirname(file), { recursive: true });
    const onPending = vi.fn();
    read.mockClear();
    const stop = createRoleProposalService({ projects, pollMs: 10 }).watch('p', root, onPending);
    try {
      await vi.waitFor(() => expect(onPending).toHaveBeenCalledWith([]));
      read.mockClear();
      await tick();
      expect(read).not.toHaveBeenCalled();

      await writeFile(file, JSON.stringify([proposal]));
      await vi.waitFor(() => expect(onPending).toHaveBeenLastCalledWith([proposal]));
      read.mockClear();
      await tick();
      expect(read).not.toHaveBeenCalled();

      await writeFile(file, JSON.stringify([{ ...proposal, status: 'rejected' }]));
      await vi.waitFor(() => expect(onPending).toHaveBeenLastCalledWith([]));
    } finally {
      stop();
    }
  });

  it('읽기에 실패한 파일은 다음 주기에 다시 읽는다', async () => {
    const root = await tempDir();
    await put(path.join(root, '_ai_hub', '00_plan', 'ROLE_PROPOSALS.json'), '{ 깨진 JSON');
    read.mockClear();
    const stop = createRoleProposalService({ projects, pollMs: 10 }).watch('p', root, vi.fn());
    try {
      await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(2));
    } finally {
      stop();
    }
  });

  it('기본 주기는 0.5초다', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    createRoleProposalService({ projects }).watch('p', await tempDir(), vi.fn())();
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 500);
  });
});

describe('REQ-2 세션 기록 타이머', () => {
  const info = (id: string) => ({
    id, cli: 'claude' as const, role: 'Body' as const, cwd: 'C:\\work', state: 'STARTING' as const, pid: 1, selection: null, sessionRef: null,
  });

  it('추적할 세션이 있을 때만 타이머를 둔다', async () => {
    vi.useFakeTimers();
    const service = createSessionService({
      push: () => undefined, adapters: new Map(), isAllowedCwd: async cwd => cwd, mtimeMs: async () => null, locateTimeoutMs: 5_000,
    });
    service.bind({ get: () => undefined, disposeAll: async () => undefined } as never);
    expect(vi.getTimerCount()).toBe(0);

    service.track(info('a'));
    service.track(info('b'));
    expect(vi.getTimerCount()).toBe(1);
    service.events.onState?.({ sessionId: 'a', from: 'BUSY', to: 'EXITED', at: '2026-12-26T00:00:00.000Z' });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(6_000); // 남은 b는 탐색 시간 초과로 추적에서 빠진다.
    expect(vi.getTimerCount()).toBe(0);

    service.track(info('c'));
    expect(vi.getTimerCount()).toBe(1);
    await service.disposeAll();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('REQ-3 초기 스캔의 종결 지시서', () => {
  it('읽지 않되 런타임 변경은 감지하고, 다시 열리면 상태 변경보다 먼저 발행한다', async () => {
    const root = await tempDir();
    const taskKey = (id: string) => `_ai_hub/codex/tasks/${id}.md`;
    const table = (rows: string) => `| 작업 ID | 담당 AI | 상태 |\n| --- | --- | --- |\n${rows}`;
    const statusFile = path.join(root, '_ai_hub', '00_plan', 'STATUS.md');
    const status = (rev: number, second: string) => `- **현황판 리비전:** \`rev-${rev}\`\n\n`
      + table(`| TASK-002 | codex | ${second} |\n| TASK-003 | codex | 발행됨 |\n`);
    await put(statusFile, status(1, '취소됨'));
    await put(path.join(root, '_ai_hub', '00_plan', 'STATUS_ARCHIVE.md'),
      table('| TASK-001 | codex | 검수완료 |\n| TASK-004 | codex | 대체됨 |\n'));
    const task = (id: string) => `# 지시서\n\n- **작업 ID:** ${id}\n- **작업 크기:** S\n- **의존 등급:** D0\n`;
    for (const id of ['TASK-001', 'TASK-002', 'TASK-003', 'TASK-004']) await put(path.join(root, taskKey(id)), task(id));
    await put(path.join(root, '_ai_hub', 'codex', 'reports', 'TASK-001_report.md'), '# 보고서\n<!-- REPORT-COMPLETE: TASK-001 -->\n');

    const events: HubEvent[] = [];
    const read = vi.fn((relative: string) => readFile(path.join(root, relative)));
    const watcher = watchHub({ root, read, onEvent: event => events.push(event) });
    const reads = () => read.mock.calls.map(([relative]) => relative);
    const issued = () => events.flatMap(event => event.type === 'task.issued' ? [event.taskId] : []);
    try {
      await vi.waitFor(() => expect(watcher.isInitialScanning?.()).toBe(false), { timeout: 10_000 });
      expect(reads().filter(key => key.includes('/tasks/'))).toEqual(expect.arrayContaining([taskKey('TASK-003')]));
      for (const id of ['TASK-001', 'TASK-002', 'TASK-004']) expect(reads()).not.toContain(taskKey(id));
      expect(reads()).toContain('_ai_hub/codex/reports/TASK-001_report.md');
      expect(issued()).toEqual(['TASK-003']);

      await writeFile(path.join(root, taskKey('TASK-004')), `${task('TASK-004')}\n수정\n`);
      await vi.waitFor(() => expect(issued()).toContain('TASK-004'), { timeout: 10_000 });

      await writeFile(statusFile, status(2, '보완필요'));
      const reopened = () => events.findIndex(event => event.type === 'status.changed' && event.taskId === 'TASK-002' && event.to === '보완필요');
      await vi.waitFor(() => expect(reopened()).toBeGreaterThan(-1), { timeout: 10_000 });
      const published = events.findIndex(event => event.type === 'task.issued' && event.taskId === 'TASK-002');
      expect(published).toBeGreaterThan(-1);
      expect(published).toBeLessThan(reopened());
      expect(watcher.snapshot().tasks.map(item => item.event.taskId)).toContain('TASK-002');
    } finally {
      await watcher.close();
    }
  });
});
