import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { CliId } from '../../contracts/cli-adapter';
import type { HubEvent } from '../../contracts/hub-events';
import type { IpcInvokeMap, ProjectCreateRequest, ProjectSummary } from '../../contracts/ipc-channels';
import { IPC_CONTRACT_VERSION } from '../../contracts/ipc-channels';
import { DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, type ProtocolSessionDriver } from '../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../src/main/chat';
import { createProtocolDriverFactory as realDriverFactory } from '../../src/main/chat/driver-factory';
import { watchHub, type HubWatchOptions } from '../../src/main/hub-watcher';
import { createAppServices, windowsLoginConsoleArgs, type PushFn } from '../../src/main/ipc/app-services';
import { INITIAL_SCAN_MS } from '../../src/main/ipc/auto-dispatch';
import { ALL_CHANNELS } from '../../src/main/ipc/channels';
import { dispatchLedgerPath } from '../../src/main/ipc/dispatch-ledger';
import { createPluginStore } from '../../src/main/plugins';
import { ChatEventBus, createDeepSeekPrepareLaunch } from '../../src/main/protocol';
import { mergeLiveUserApiEnv } from '../../src/main/protocol/core/api-token-env';
import type { PreparedLaunch } from '../../src/main/protocol/drivers/claude-stream-json';
import { probeAllCliQuotas, probeGrokQuota, type CliQuotaSnapshot } from '../../src/main/protocol/quota-probe';
import { readRegistryPathDirs } from '../../src/main/pty/registry-path';
import { probeDeepSeekQuota } from '../../src/main/quota/deepseek-quota';
import { initialRootDocuments } from '../../src/main/setup/project-documents';
import { t } from '../../src/renderer/logic/i18n';

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});
vi.mock('../../src/main/chat', async original => ({
  ...await original<typeof import('../../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../../src/main/hub-watcher', async original => ({
  ...await original<typeof import('../../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: vi.fn(async () => []) }));
vi.mock('../../src/main/ipc/auto-dispatch', async original => ({
  ...await original<typeof import('../../src/main/ipc/auto-dispatch')>(), INITIAL_SCAN_MS: 5,
}));
vi.mock('../../src/main/restart/version-brief', async original => ({
  ...await original<typeof import('../../src/main/restart/version-brief')>(),
  checkAppVersionUpgrade: ({ currentVersion }: { currentVersion: string }) => ({ previousVersion: currentVersion, upgraded: false }),
}));
vi.mock('../../src/main/protocol/core/api-token-env', async original => ({
  ...await original<typeof import('../../src/main/protocol/core/api-token-env')>(),
  mergeLiveUserApiEnv: vi.fn((env: NodeJS.ProcessEnv) => ({ ...env })),
}));
vi.mock('../../src/main/protocol/quota-probe', async original => ({
  ...await original<typeof import('../../src/main/protocol/quota-probe')>(),
  probeAllCliQuotas: vi.fn(), probeGrokQuota: vi.fn(),
}));
vi.mock('../../src/main/quota/deepseek-quota', () => ({ probeDeepSeekQuota: vi.fn() }));
vi.mock('../../src/main/plugins', async original => {
  const actual = await original<typeof import('../../src/main/plugins')>();
  return { ...actual, createPluginStore: vi.fn(actual.createPluginStore) };
});
vi.mock('../../src/main/protocol', async original => {
  const actual = await original<typeof import('../../src/main/protocol')>();
  return { ...actual, createDeepSeekPrepareLaunch: vi.fn(actual.createDeepSeekPrepareLaunch) };
});

type Issued = Extract<HubEvent, { type: 'task.issued' }>;
type Snapshot = ReturnType<ReturnType<typeof watchHub>['snapshot']>;
const taskId = 'TASK-1674';
const task: Issued = { type: 'task.issued', ai: 'claude', taskId, size: 'M', dep: 'D0', dept: '구현팀',
  recommendedModel: 'Claude Sonnet 5.5 + high', contracts: [] };
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function mockDriver(cli: CliId) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
  let bus: ChatEventBus;
  let turn = 0;
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec(): never { throw new Error('테스트는 CLI를 실행하지 않습니다.'); },
    async start(input) {
      bus = new ChatEventBus({ sessionId: input.sessionId });
      bus.on(event => { for (const listener of listeners) listener(event); });
      const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false,
        model: input.selection?.model ?? null, effort: input.selection?.effort ?? null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: input.permissionMode });
      return result;
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadHistory: async () => [],
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>(async (parts, origin) => {
      const turnId = String(++turn);
      bus.emit({ type: 'user.message', turnId, origin, text: parts.filter(p => p.type === 'text').map(p => p.text).join('\n'), attachments: [] });
      bus.emit({ type: 'turn.started', turnId, origin });
      return { accepted: true, turnId };
    }),
    setModel: async () => true,
    setPermissionMode: async () => true,
    decideApproval: async () => true,
    interrupt: async () => undefined,
    close: async reason => { bus.emit({ type: 'session.exited', reason, exitCode: 0, signal: null }); },
  } satisfies ProtocolSessionDriver;
  return { driver,
    finish: () => bus.emit({ type: 'turn.completed', turnId: String(turn), stopReason: 'end_turn', usage: null }),
    failAuth: () => bus.emit({ type: 'turn.error', turnId: String(turn), code: 'auth', message: '인증 필요', retryable: false, gateRule: 'G-16' }),
  };
}

function snapshot(state: string): Snapshot {
  return {
    archiveClosedRows: [],
    tasks: [{ event: task, predecessors: [], supersedes: null, workType: null, contractRefsValid: true }],
    status: { rev: 1, rows: [{ id: taskId, ai: task.ai, state, replacement: null, replacementAi: null }] },
  };
}

async function harness(prepare?: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-final-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(readRegistryPathDirs).mockResolvedValue([]);
  vi.mocked(mergeLiveUserApiEnv).mockImplementation(env => ({ ...env, DEEPSEEK_API_KEY: 'test-key' }));
  let authenticated: boolean | null = null;
  const quota = <C extends CliId>(cli: C): CliQuotaSnapshot & { cli: C } => ({ cli, condition: 'fresh', source: 'unavailable', installed: true,
    detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    loggedIn: cli === 'claude' ? authenticated : null, weekly: null, fiveHour: null, error: null });
  vi.mocked(probeDeepSeekQuota).mockImplementation(async () => quota('deepseek'));
  vi.mocked(probeGrokQuota).mockImplementation(async () => quota('grok'));
  vi.mocked(probeAllCliQuotas).mockImplementation(async () => ({
    claude: quota('claude'), codex: quota('codex'), agy: quota('agy'), copilot: quota('copilot'),
  }));
  const drives = new Map<string, ReturnType<typeof mockDriver>>();
  vi.mocked(createProtocolDriverFactory).mockReturnValue((cli, context) => {
    const next = mockDriver(cli as CliId);
    drives.set(context?.projectId + '/' + context?.roleKey, next);
    return next.driver;
  });
  const watches = new Map<string, HubWatchOptions>();
  let state = '진행중';
  vi.mocked(watchHub).mockImplementation(options => {
    watches.set(options.root, options);
    return { close: async () => undefined, snapshot: () => snapshot(state), checkContracts: async () => undefined };
  });
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  const project: ProjectSummary = {
    id: 'final-a', name: '통합 A', initials: 'A', dirPath: path.join(root, 'a'), kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'pro', codex: 'plus', gemini: 'pro' },
    roles: [{ rank: 'Head', cli: 'codex', dept: '지휘실', model: 'GPT-6.2 Sol', effort: 'high' },
      { rank: 'Body', cli: 'claude', dept: '구현팀', model: 'Sonnet 5.5', effort: 'high' }],
    hasHub: true, hasGit: false, lastOpenedAt: new Date().toISOString(),
  };
  const other = { ...project, id: 'final-b', name: '통합 B', dirPath: path.join(root, 'b') };
  const tasks = path.join(project.dirPath, '_ai_hub', 'claude', 'tasks');
  const reports = path.join(project.dirPath, '_ai_hub', 'claude', 'reports');
  await mkdir(tasks, { recursive: true });
  await mkdir(reports, { recursive: true });
  await mkdir(path.join(other.dirPath, '_ai_hub'), { recursive: true });
  await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project, other]));
  await prepare?.(root);
  const push = vi.fn<PushFn>();
  const services = await createAppServices({ userDataDir, resourcesPath: root, push, updater: { disabled: true },
    pickDirectory: async () => ({ canceled: true, dirPath: null }), openExternalUrl: async () => undefined,
    openPath: async () => '', trashItem: async () => undefined });
  cleanups.push(() => services.dispose());
  const invoke = services.handlers.invoke;
  async function open(target: ProjectSummary) {
    expect(await invoke['project:open']({ dirPath: target.dirPath })).toMatchObject({ ok: true });
    await delay(INITIAL_SCAN_MS);
  }
  async function finishSetup() {
    await open(project);
    await invoke['quota:probe']({ forceRefresh: true });
    await writeFile(path.join(tasks, taskId + '.md'), '# 통합 테스트 지시서');
  }
  return {
    root, project, other, reports, userDataDir, invoke, push, drives, open, finishSetup,
    emit: (event: HubEvent) => watches.get(project.dirPath)!.onEvent(event),
    setState: (value: string) => { state = value; },
    setAuthenticated: (value: boolean) => { authenticated = value; },
    ledger: async () => JSON.parse(await readFile(dispatchLedgerPath(userDataDir), 'utf8')).entries as unknown[],
  };
}

it.runIf(process.platform === 'win32')('설정 IPC가 갱신된 PATH, 격리 Grok 환경, 래핑한 Codex 로그인 진단과 MinGit을 사용한다', async () => {
  let bin = '';
  const paths: NodeJS.ProcessEnv[] = [];
  const originalExec = vi.mocked(execFile).getMockImplementation()!;
  const h = await harness(async root => {
    bin = path.join(root, 'new cli');
    await mkdir(bin);
    await mkdir(path.join(root, 'mingit', 'cmd'), { recursive: true });
    for (const file of [path.join(bin, 'codex.cmd'), path.join(bin, 'grok.exe'), path.join(root, 'mingit', 'cmd', 'git.exe')]) {
      await writeFile(file, '');
    }
    vi.stubEnv('PATH', path.dirname(process.execPath));
  });
  vi.mocked(readRegistryPathDirs).mockResolvedValue([bin]);
  vi.mocked(execFile).mockImplementation((...input: unknown[]) => {
    const [file, args, options, done] = input as [string, string[], { env: NodeJS.ProcessEnv }, (error: null, stdout: string, stderr: string) => void];
    if (file.toLowerCase().endsWith('powershell.exe') || args?.includes('--version') || args?.includes('status')) {
      paths.push(options.env);
      queueMicrotask(() => done(null, args.includes('status') ? 'Logged in using ChatGPT' : '1.2.3', ''));
      return {} as ReturnType<typeof execFile>;
    }
    return Reflect.apply(originalExec, undefined, input);
  });
  cleanups.push(async () => { vi.mocked(execFile).mockImplementation(originalExec); });
  const diagnostic = await h.invoke['setup:diagnose']({});
  expect(diagnostic.tools.find(tool => tool.id === 'codex')).toMatchObject({ installed: true, loggedIn: true, version: '1.2.3' });
  expect(vi.mocked(execFile).mock.calls).toContainEqual([
    expect.stringMatching(/cmd\.exe$/i), ['/d', '/c', path.join(bin, 'codex.cmd'), 'login', 'status'],
    expect.objectContaining({ env: expect.objectContaining({ Path: expect.stringContaining(bin) }) }), expect.any(Function),
  ]);
  const request: IpcInvokeMap['setup:login-cli']['request'] = { tool: 'grok' };
  expect(await h.invoke['setup:login-cli'](request)).toMatchObject({ started: true });
  expect(process.env.PATH).toContain(bin);
  const grokHome = path.join(h.userDataDir, 'grok-profile');
  expect(paths.at(-1)).toMatchObject({ Path: expect.stringContaining(bin), GROK_HOME: grokHome });
  await h.invoke['quota:probe']({ forceRefresh: true });
  expect(probeGrokQuota).toHaveBeenLastCalledWith(expect.objectContaining({ grokHome, command: path.join(bin, 'grok.exe') }));
  expect(probeDeepSeekQuota).toHaveBeenLastCalledWith(expect.objectContaining({ env: expect.objectContaining({ DEEPSEEK_API_KEY: 'test-key' }) }));
  expect(vi.mocked(createPluginStore).mock.calls.at(-1)?.[0].resolveGit?.()).toBe(path.join(h.root, 'mingit', 'cmd', 'git.exe'));
});

it('새 콘솔 명령은 공백이 있는 경로를 보존하고 cmd 메타문자를 거부한다', () => {
  const comSpec = 'C:\\Windows\\System32\\cmd.exe';
  const shim = "C:\\Program Files\\O'Brien\\codex.cmd";
  const args = windowsLoginConsoleArgs(comSpec, ['/d', '/c', shim, 'login'], comSpec);
  const script = Buffer.from(args!.at(-1)!, 'base64').toString('utf16le');
  expect(script).toContain('Start-Process');
  expect(script).toContain("/d /s /c \"\"C:\\Program Files\\O''Brien\\codex.cmd\" login\"");
  expect(windowsLoginConsoleArgs(comSpec, ['/d', '/c', 'C:\\bad&name.cmd', 'login'], comSpec)).toBeNull();
});

it('미인증 자동 배정을 보류하고 STATUS 변경으로 재시도하며 auth 오류 뒤 4자리 작업을 다시 배정한다', async () => {
  const h = await harness();
  h.setAuthenticated(false);
  await h.finishSetup();
  h.setState('발행됨');
  h.emit({ type: 'status.changed', taskId, from: '진행중', to: '발행됨', rev: 2 });
  await vi.waitFor(async () => expect(await readFile(path.join(h.userDataDir, 'audit.jsonl'), 'utf8')).toContain('not-authenticated'));
  expect(h.drives.size).toBe(0);
  h.setAuthenticated(true);
  await h.invoke['quota:probe']({ forceRefresh: true });
  h.emit({ type: 'status.changed', taskId: 'TASK-1673', from: '보고완료', to: '검수완료', rev: 3 });
  await vi.waitFor(async () => expect(await h.ledger()).toContainEqual(expect.objectContaining({ taskId, outcome: 'ok' })));
  const body = h.drives.get(h.project.id + '/role-1')!;
  expect(body.driver.sendTurn).toHaveBeenCalledWith(expect.arrayContaining([{ type: 'text', text: taskId + ' 진행해' }]), 'chain');
  body.failAuth();
  await vi.waitFor(async () => expect(await h.ledger()).toEqual([]));
  h.emit({ type: 'status.changed', taskId, from: '진행중', to: '발행됨', rev: 4 });
  await vi.waitFor(() => expect(body.driver.sendTurn).toHaveBeenCalledTimes(2));
  body.finish();
});

it('대기 작업의 지시서를 찾을 수 없어 배정이 거부되면 장부에서 해제한다', async () => {
  const h = await harness();
  await h.finishSetup();
  const body = await h.invoke['chat:open']({ projectId: h.project.id, roleKey: 'role-1', cli: 'claude', role: 'Body',
    selection: null, resumeMode: 'auto', start: true });
  expect(body).toMatchObject({ sessionId: expect.any(String), error: null });
  await h.invoke['chat:send']({ sessionId: body.sessionId!, parts: [{ type: 'text', text: '진행 중인 대화' }] });
  h.setState('발행됨');
  h.emit({ type: 'status.changed', taskId, from: '진행중', to: '발행됨', rev: 2 });
  await vi.waitFor(async () => expect(await h.ledger()).toContainEqual(expect.objectContaining({ taskId, outcome: 'queued' })));
  await rm(path.join(h.project.dirPath, '_ai_hub', 'claude', 'tasks', taskId + '.md'));
  const driver = h.drives.get(h.project.id + '/role-1')!;
  driver.finish();
  await vi.waitFor(async () => expect(await h.ledger()).toEqual([]));
  expect(driver.driver.sendTurn).toHaveBeenCalledTimes(1);
});

it('백그라운드 Head가 유휴가 되면 검수 요약을 한 번만 전달한다', async () => {
  const h = await harness();
  await h.finishSetup();
  const head = await h.invoke['chat:open']({ projectId: h.project.id, roleKey: 'role-0', cli: 'codex', role: 'Head',
    selection: null, resumeMode: 'auto', start: true });
  expect(head).toMatchObject({ sessionId: expect.any(String), error: null });
  const driver = h.drives.get(h.project.id + '/role-0')!;
  await h.invoke['chat:send']({ sessionId: head.sessionId!, parts: [{ type: 'text', text: '다른 대화' }] });
  await h.open(h.other);
  await writeFile(path.join(h.reports, taskId + '_report.md'), '<!-- REPORT-COMPLETE: ' + taskId + ' -->\n');
  h.emit({ type: 'report.state', ai: 'claude', taskId, state: 'COMPLETE' });
  await vi.waitFor(() => expect(h.push).toHaveBeenCalledWith('head:review-queued', expect.objectContaining({ taskId })));
  const queued = h.push.mock.calls.find(([channel]) => channel === 'head:review-queued')?.[1] as { prompt: string };
  expect(queued.prompt).toContain(taskId + ' 보고 확인해\n');
  expect(driver.driver.sendTurn).toHaveBeenCalledTimes(1);
  driver.finish();
  await vi.waitFor(() => expect(driver.driver.sendTurn).toHaveBeenCalledWith([{ type: 'text', text: queued.prompt }], 'chain'));
  const result = await h.invoke['chat:send']({ sessionId: head.sessionId!, parts: [{ type: 'text', text: queued.prompt }] });
  expect(result).toMatchObject({ accepted: true });
  expect(driver.driver.sendTurn).toHaveBeenCalledTimes(2);
  driver.finish();
});

it('거부 안내를 미시작 Head 기록에 저장하고 문제 필드와 허용 형식을 보여준다', async () => {
  const h = await harness();
  await h.finishSetup();
  h.emit({ type: 'hub.warning', code: 'READ_FAILED', path: '_ai_hub/claude/tasks/' + taskId + '.md',
    detail: '지시서 필수 필드 또는 계약 참조를 확인할 수 없습니다. 지시서 파일 · 문제 필드: 의존 등급 · 읽힌 값: 원문 · 허용 형식: D0 (사유: missing-required-field)' });
  await vi.waitFor(async () => {
    const history = await h.invoke['chat:history']({ projectId: h.project.id, roleKey: 'role-0', beforeItemId: null, limit: 20 });
    expect(history.items).toContainEqual(expect.objectContaining({ kind: 'notice', level: 'warning',
      text: expect.stringMatching(/문제 필드: 의존 등급\n허용 형식: D0/) }));
  });
});

it('즉시 전송이 바쁨으로 거부되어도 대기 후 전송에 같은 사전검증 요약을 붙인다', async () => {
  const h = await harness();
  await h.finishSetup();
  const head = await h.invoke['chat:open']({ projectId: h.project.id, roleKey: 'role-0', cli: 'codex', role: 'Head',
    selection: null, resumeMode: 'auto', start: true });
  expect(head).toMatchObject({ sessionId: expect.any(String), error: null });
  const driver = h.drives.get(h.project.id + '/role-0')!;
  driver.driver.sendTurn.mockResolvedValueOnce({ accepted: false, reason: 'busy' });
  await writeFile(path.join(h.reports, taskId + '_report.md'), '<!-- REPORT-COMPLETE: ' + taskId + ' -->\n');
  h.emit({ type: 'report.state', ai: 'claude', taskId, state: 'COMPLETE' });
  await vi.waitFor(() => expect(h.push.mock.calls.map(([channel]) => channel)).toContain('head:review-queued'));
  expect(driver.driver.sendTurn.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([
    { type: 'text', text: expect.stringContaining(taskId + ' 보고 확인해\n') },
  ]));
  await vi.waitFor(() => expect(driver.driver.sendTurn).toHaveBeenCalledTimes(2));
  const first = driver.driver.sendTurn.mock.calls[0]?.[0];
  const second = driver.driver.sendTurn.mock.calls[1]?.[0];
  expect(first).toEqual(second);
  expect(first).toEqual(expect.arrayContaining([{ type: 'text', text: expect.stringContaining(taskId + ' 보고 확인해\n') }]));
  expect(h.push).toHaveBeenCalledWith('head:review-queued', expect.objectContaining({ taskId }));
  driver.finish();
});

it('딥시크 Head 대행 프롬프트, 신규 AGENTS 가드, IPC 계약과 설정 번역을 확인한다', async () => {
  const h = await harness();
  const depsMock = vi.mocked(createDeepSeekPrepareLaunch);
  const originalPrepare = depsMock.getMockImplementation()!;
  let prepared: PreparedLaunch | undefined;
  depsMock.mockImplementationOnce(deps => async request => {
    prepared = await originalPrepare({ ...deps, ensureProfile: async (dir, config) => ({
      ANTHROPIC_BASE_URL: config.baseUrl, ANTHROPIC_AUTH_TOKEN: config.authToken,
      ANTHROPIC_MODEL: config.model, CLAUDE_CONFIG_DIR: dir,
    }) })(request);
    return prepared;
  });
  const factory = realDriverFactory({
    adapters: new Map([['claude', { executableName: 'claude.exe' }]]) as never,
    resolveExecutable: name => name === 'claude.exe' ? path.join(h.root, name) : null,
    env: { DEEPSEEK_API_KEY: 'sk-test-official-0123456789abcdef' },
    platform: process.platform, homeDir: h.root, deepseekProfileDir: path.join(h.root, 'isolated'),
  });
  const driver = factory('deepseek', { role: 'Head' }) as unknown as {
    deps: { prepareLaunch: ReturnType<typeof createDeepSeekPrepareLaunch> };
  };
  expect(depsMock).toHaveBeenLastCalledWith(expect.objectContaining({ sessionRole: 'Head' }));
  await driver.deps.prepareLaunch({ sessionId: 'head', cwd: h.root, permissionMode: 'ask', resume: null, role: 'Head', selection: null });
  expect(prepared?.appendSystemPrompt).toContain('현재 프로젝트의 Head를 권한대행한다');
  await prepared?.dispose();
  const creation: ProjectCreateRequest = { ...h.project, mode: 'new', initGit: false, topic: 'Head 대행 검증' };
  const docs = initialRootDocuments(creation);
  expect(docs['AGENTS.md'].split('\n').slice(0, 4).join('\n')).toContain('자기 전용 지침의 역할·규칙을 최우선으로');
  expect(IPC_CONTRACT_VERSION).toBe('3.26.0');
  expect(ALL_CHANNELS).toHaveLength(187);
  expect(t('ko', 'settings.tab.helper.label')).toBe('설정 도우미');
  expect(t('en', 'settings.tab.helper.label')).toBe('Setup Assistant');
  for (const lang of ['ko', 'en'] as const) expect(t(lang, 'settings.tab.helper.hint')).toContain('CLI');
});
