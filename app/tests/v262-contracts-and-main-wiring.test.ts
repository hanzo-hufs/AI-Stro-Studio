/**
 * TASK-715(DEC-677 · DEC-678): C-07 1.10.0 · C-02 3.26.0 계약과 메인 배선.
 * 사용자지정 권한 · 고비용 자동 전달 · Head 알림 · 승인 만료 · 설치 중단 · Set-UP 임시 저장 · 여러 줄 선택 카드.
 */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../contracts/cli-adapter';
import type { HubEvent } from '../contracts/hub-events';
import { IPC, IPC_CONTRACT_VERSION, type ProjectRoleSpec, type ProjectSummary } from '../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES, PROTOCOL_ENGINE_BY_CLI, PROTOCOL_ENGINE_CONTRACT_VERSION,
  type CustomPermissionProfile, type DriverStartRequest, type ProtocolSessionDriver,
} from '../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../src/main/chat';
import { itemSchema } from '../src/main/chat-store/validation';
import { headPushNotifications } from '../src/main/chat/chat-service';
import { watchHub, type HubWatchOptions } from '../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../src/main/ipc/app-services';
import { sanitizeAuditRecord } from '../src/main/ipc/audit-log';
import { INITIAL_SCAN_MS } from '../src/main/ipc/auto-dispatch';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '../src/main/ipc/channels';
import { INVOKE_SCHEMAS } from '../src/main/ipc/schemas';
import { createSetupHost, type HostExec } from '../src/main/ipc/setup-host';
import { createSetupSessionHost, SETUP_SNAPSHOT_FILE } from '../src/main/ipc/setup-session-host';
import { readProjectRules, writeProjectRules } from '../src/main/projects/rules';
import { ChatEventBus } from '../src/main/protocol';
import { buildHeadRoleFramingPrompt } from '../src/main/protocol/drivers/head-delegation-guard';
import { createExecutableResolver } from '../src/main/pty/resolve';
import type { CliQuotaSnapshot } from '../src/main/protocol/quota-probe';
import { extractUserChoiceBlock } from '../src/main/remote-approval/unified-confirm';
import { evaluatePeerActionPolicy } from '../src/main/remote-host/peer-policy';
import { classifyRemoteInvokeChannel, isRemoteEventAllowed } from '../src/main/remote-host/rpc-policy';
import { createSetupInstaller } from '../src/main/setup/installer';

const login = vi.hoisted(() => ({ claude: null as boolean | null }));
vi.mock('../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../src/main/pty/resolve', async original => {
  const actual = await original<typeof import('../src/main/pty/resolve')>();
  return { ...actual, createExecutableResolver: vi.fn(actual.createExecutableResolver) };
});
vi.mock('../src/main/chat', async original => ({
  ...await original<typeof import('../src/main/chat')>(), createProtocolDriverFactory: vi.fn(),
}));
vi.mock('../src/main/hub-watcher', async original => ({
  ...await original<typeof import('../src/main/hub-watcher')>(), watchHub: vi.fn(),
}));
vi.mock('../src/main/protocol/quota-probe', async original => {
  const snapshot = (cli: CliId, loggedIn: boolean | null): CliQuotaSnapshot => ({
    cli, detectedAt: new Date().toISOString(), detectedPlan: null, rawPlanLabel: null,
    installed: loggedIn !== null, loggedIn, weekly: null, fiveHour: null, condition: 'fresh', source: 'unavailable', error: null,
  });
  return {
    ...await original<typeof import('../src/main/protocol/quota-probe')>(),
    probeAllCliQuotas: async () => ({
      claude: snapshot('claude', login.claude), codex: snapshot('codex', null), agy: snapshot('agy', null), copilot: snapshot('copilot', null),
    }),
  };
});

type Issued = Extract<HubEvent, { type: 'task.issued' }>;
type Snapshot = NonNullable<ReturnType<ReturnType<typeof watchHub>['snapshot']>>;
const HEAD: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' };
const BODY: ProjectRoleSpec = { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' };
const PUSH_MARKER = (value: unknown) => `<!-- PUSH-NOTIFY: ${JSON.stringify(value)} -->`;
const CHOICE = '<!-- USER-CHOICE: {"title":"배포 방식","options":[{"id":"A","label":"A안","value":"a"},{"id":"B","label":"B안","value":"b"}]} -->';

let root: string;
let cleanups: (() => Promise<unknown>)[];
beforeEach(async () => {
  cleanups = [];
  login.claude = null;
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-v262-main-')));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
});
afterEach(async () => {
  let closed = false;
  const closing = (async () => { for (const cleanup of cleanups.reverse()) await cleanup(); })().finally(() => { closed = true; });
  // 앱 종료가 가짜 시계의 타이머를 기다릴 수 있어 끝날 때까지 시계를 함께 돌린다.
  while (!closed && vi.isFakeTimers()) {
    await vi.advanceTimersByTimeAsync(50);
    await new Promise<void>(resolve => { setImmediate(resolve); });
  }
  await closing;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

function mockDriver(cli: CliId) {
  const engine = PROTOCOL_ENGINE_BY_CLI[cli];
  const listeners = new Set<Parameters<ProtocolSessionDriver['onEvent']>[0]>();
  let bus: ChatEventBus;
  let turn = 0;
  const turnId = () => `turn-${turn}`;
  const driver = {
    cli, engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec(): never { throw new Error('테스트는 CLI를 실행하지 않습니다.'); },
    async start(input: DriverStartRequest) {
      bus = new ChatEventBus({ sessionId: input.sessionId });
      bus.on(event => { for (const listener of listeners) listener(event); });
      const result = { providerSessionId: '00000000-0000-4000-8000-000000000001', resumed: false,
        model: input.selection?.model ?? 'demo', effort: input.selection?.effort ?? null };
      bus.emit({ type: 'session.bound', ...result, cli, engine, cliVersion: null, permissionMode: input.permissionMode });
      return result;
    },
    onEvent(listener: Parameters<ProtocolSessionDriver['onEvent']>[0]) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadHistory: async () => [],
    sendTurn: vi.fn<ProtocolSessionDriver['sendTurn']>(async (_parts, origin) => {
      turn += 1;
      bus.emit({ type: 'turn.started', turnId: turnId(), origin });
      return { accepted: true, turnId: turnId() };
    }),
    setModel: vi.fn<ProtocolSessionDriver['setModel']>(async () => true),
    setPermissionMode: vi.fn<ProtocolSessionDriver['setPermissionMode']>(async () => true),
    decideApproval: vi.fn<ProtocolSessionDriver['decideApproval']>(async () => true),
    interrupt: async () => undefined,
    close: async () => undefined,
  } satisfies ProtocolSessionDriver;
  return {
    driver,
    say(text: string, messageId = 'm1') { bus.emit({ type: 'text.delta', turnId: turnId(), messageId, delta: text }); },
    finish() { bus.emit({ type: 'turn.completed', turnId: turnId(), stopReason: 'end_turn', usage: null }); },
    requestShell(approvalId: string, detail: string) {
      bus.emit({ type: 'approval.requested', approvalId, turnId: turnId(), kind: 'command', title: '명령 실행', detail,
        allowed: ['allow-once', 'deny'], toolCallId: null, toolName: 'Bash', changes: [], gateRules: ['G-03'] });
    },
    expire(approvalId: string) { bus.emit({ type: 'approval.resolved', turnId: turnId(), approvalId, outcome: 'expired' }); },
  };
}

const issued = (taskId: string, recommendedModel = 'Claude Sonnet 5.5 + high'): Issued =>
  ({ type: 'task.issued', ai: 'claude', taskId, size: 'M', dep: 'D0', recommendedModel, contracts: [] });
const board = (event: Issued, state = '발행됨'): Snapshot => ({
  archiveClosedRows: [],
  tasks: [{ event, predecessors: [], supersedes: null, workType: null, contractRefsValid: true }],
  status: { rev: 1, rows: [{ id: event.taskId, ai: event.ai, state, replacement: null, replacementAi: null }] },
});

async function boot() {
  let emit: HubWatchOptions['onEvent'] = () => undefined;
  let snapshot: Snapshot = { archiveClosedRows: [], tasks: [], status: { rev: 1, rows: [] } };
  vi.mocked(watchHub).mockImplementation(({ onEvent }) => {
    emit = onEvent;
    return { close: async () => undefined, snapshot: () => snapshot, checkContracts: async () => undefined };
  });
  const head = mockDriver('codex');
  const body = mockDriver('claude');
  vi.mocked(createProtocolDriverFactory).mockReturnValue(cli => cli === 'codex' ? head.driver : body.driver);
  const dirPath = path.join(root, 'workspace');
  await mkdir(path.join(dirPath, '_ai_hub', 'claude', 'tasks'), { recursive: true });
  const project: ProjectSummary = {
    id: 'p-262', name: 'DEMO', initials: 'D', dirPath, kitVersion: 'v1', orgPreset: 'A',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro' }, roles: [HEAD, BODY],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-18T00:00:00.000Z',
  };
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify([project]));
  const push = vi.fn<PushFn>();
  const start = () => createAppServices({
    userDataDir, resourcesPath: root, push, pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  const services = await start();
  cleanups.push(() => services.dispose());
  const { invoke } = services.handlers;
  const open = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    expect(await invoke['project:open']({ dirPath })).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(INITIAL_SCAN_MS);
  };
  const openRole = async (index: 0 | 1) => {
    const spec = project.roles[index]!;
    const chat = await invoke['chat:open']({ projectId: project.id, roleKey: `role-${index}`, cli: spec.cli, role: spec.rank,
      selection: null, resumeMode: 'auto', start: true });
    expect(chat.sessionId).toEqual(expect.any(String));
    return chat.sessionId!;
  };
  const issue = async (event: Issued, state?: string) => {
    await writeFile(path.join(dirPath, '_ai_hub', 'claude', 'tasks', `${event.taskId}.md`),
      `# ${event.taskId}\n- **작업 ID:** \`${event.taskId}\`\n- **작업 크기:** \`M\`\n- **의존 등급:** \`D0\``);
    snapshot = board(event, state);
    emit(event);
  };
  const audit = async () => (await readFile(path.join(userDataDir, 'audit.jsonl'), 'utf8').catch(() => ''))
    .split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  const pushes = (channel: string) => push.mock.calls.filter(([name]) => name === channel).map(([, payload]) => payload);
  const noticed = (text: string) => push.mock.calls.filter(([, payload]) => (JSON.stringify(payload) ?? '').includes(text)).length;
  return { project, userDataDir, invoke, services, start, head, body, open, openRole, issue, audit, push, pushes, noticed,
    emitHub: (event: HubEvent) => emit(event) };
}
const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5_000 });

describe('계약 가산', () => {
  it('버전과 신규 채널 3개가 계약·허용 목록·원격 정책에서 일치한다', () => {
    expect(PROTOCOL_ENGINE_CONTRACT_VERSION).toBe('1.10.0');
    expect(IPC_CONTRACT_VERSION).toBe('3.26.0');
    expect([IPC.setupCancelInstall, IPC.pushHeadNotify, IPC.chatApprovalExpired])
      .toEqual(['setup:cancel-install', 'push:head-notify', 'chat:approval-expired']);
    expect(INVOKE_CHANNELS).toContain('setup:cancel-install');
    expect(EVENT_CHANNELS).toEqual(expect.arrayContaining(['push:head-notify', 'chat:approval-expired']));
    expect(classifyRemoteInvokeChannel('setup:cancel-install')).toBe('LOCAL_ONLY');
    expect(isRemoteEventAllowed('push:head-notify')).toBe(true);
    expect(isRemoteEventAllowed('chat:approval-expired')).toBe(true);
  });

  it('권한 요청은 이전 형식과 신규 선택 필드를 모두 받고 잘못된 값은 거부한다', () => {
    const schema = INVOKE_SCHEMAS['project:set-permission-mode'];
    expect(schema.safeParse({ projectId: 'p1', mode: 'ask' }).success).toBe(true);
    expect(schema.safeParse({ projectId: 'p1', mode: 'custom', customPermissionProfile: { name: '내 권한', grants: { 'file-read': true } }, allowHighCostAutoDispatch: false }).success).toBe(true);
    expect(schema.safeParse({ projectId: 'p1', mode: 'custom', customPermissionProfile: { name: '내 권한', grants: { 'file-read': 'yes' } } }).success).toBe(false);
    expect(schema.safeParse({ projectId: 'p1', mode: 'root' }).success).toBe(false);
  });
});

describe('여러 줄 USER-CHOICE', () => {
  const pretty = '<!-- USER-CHOICE: {\n  "title": "배포 방식",\n  "options": [\n    {"id":"A","label":"A안","value":"a"},\n    {"id":"B","label":"B안","value":"b"}\n  ]\n} -->';
  it('한 줄 카드와 여러 줄 카드를 같은 결과로 읽는다', () => {
    expect(extractUserChoiceBlock(pretty)).toEqual(extractUserChoiceBlock(CHOICE));
    expect(extractUserChoiceBlock(`설명\r\n${pretty.replace(/\n/g, '\r\n')}\r\n끝`)).toMatchObject({ title: '배포 방식' });
  });
  it('코드펜스 안·닫히지 않은 카드·다음 주석까지 이어진 카드는 읽지 않는다', () => {
    expect(extractUserChoiceBlock('```html\n' + pretty + '\n```')).toBeNull();
    expect(extractUserChoiceBlock(pretty.replace(' -->', ''))).toBeNull();
    expect(extractUserChoiceBlock('<!-- USER-CHOICE: {"title":"x",\n<!-- OTHER: 1 -->')).toBeNull();
  });
});

describe('Head PUSH-NOTIFY 파서', () => {
  it('한 줄·여러 줄 마커를 읽고 비밀값을 가린다', () => {
    const secret = 'sk-ant-test-dummy-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const [first, second] = headPushNotifications([
      PUSH_MARKER({ category: 'milestone', title: '배포 준비', body: `키 ${secret} 확인` }),
      '<!-- PUSH-NOTIFY: {\n"category": "headDirect",\n"title": "안내",\n"body": "확인해 주세요"\n} -->',
    ].join('\n'));
    expect(first).toMatchObject({ category: 'milestone', title: '배포 준비' });
    expect(first!.body).not.toContain(secret);
    expect(second).toEqual({ category: 'headDirect', title: '안내', body: '확인해 주세요' });
  });

  it('모르는 분류·빈 내용·깨진 JSON·코드펜스는 버리고 한 턴에 2건만 보낸다', () => {
    expect(headPushNotifications(PUSH_MARKER({ category: 'spam', title: 't', body: 'b' }))).toEqual([]);
    expect(headPushNotifications(PUSH_MARKER({ category: 'error', title: ' ', body: 'b' }))).toEqual([]);
    expect(headPushNotifications('<!-- PUSH-NOTIFY: {깨짐} -->\n<!-- PUSH-NOTIFY: null -->')).toEqual([]);
    expect(headPushNotifications('```\n' + PUSH_MARKER({ category: 'error', title: 't', body: 'b' }) + '\n```')).toEqual([]);
    const same = PUSH_MARKER({ category: 'error', title: 't', body: 'b' });
    expect(headPushNotifications(`${same}\n${same}`)).toHaveLength(1);
    expect(headPushNotifications([1, 2, 3].map(n => PUSH_MARKER({ category: 'updates', title: `t${n}`, body: 'b' })).join('\n'))).toHaveLength(2);
    expect(Array.from(headPushNotifications(PUSH_MARKER({ category: 'error', title: '가'.repeat(500), body: '나'.repeat(900) }))[0]!.body).length).toBe(300);
  });

  it('선택 카드는 마커 없이도 confirm을 만들고, 이미 confirm이 있으면 겹치지 않는다', () => {
    expect(headPushNotifications(CHOICE)).toEqual([{ category: 'confirm', title: '결정이 필요합니다', body: '배포 방식' }]);
    expect(headPushNotifications(`${PUSH_MARKER({ category: 'confirm', title: '골라 주세요', body: '배포' })}\n${CHOICE}`))
      .toEqual([{ category: 'confirm', title: '골라 주세요', body: '배포' }]);
    const many = [1, 2, 3].map(n => PUSH_MARKER({ category: 'updates', title: `t${n}`, body: 'b' })).join('\n');
    expect(headPushNotifications(`${many}\n${CHOICE}`).map(item => item.category)).toEqual(['updates', 'confirm']);
  });

  it('Head 공통 프롬프트가 마커 사용법을 알려 준다', () => {
    expect(JSON.stringify(buildHeadRoleFramingPrompt({ hasBodyRoles: true }))).toContain('PUSH-NOTIFY');
  });
});

describe('원격 PC 사용자지정 권한', () => {
  const check = (action: string, grants?: CustomPermissionProfile['grants'], over: { clientAllowLevel?: string; estopActive?: boolean } = {}) =>
    evaluatePeerActionPolicy({ action, projectPermissionMode: 'custom', clientAllowLevel: 'full-with-approval', estopActive: false,
      ...(action === 'peer:exec-shell' ? { payload: { command: 'echo 1' } } : {}), ...(grants === undefined ? {} : { customGrants: grants }), ...over });
  it.each([['peer:list-staging', 'remote-detect'], ['peer:adb-install-apk', 'remote-patch'], ['peer:exec-shell', 'remote-shell']])('%s는 %s가 켜졌을 때만 자동 허용한다', (action, grant) => {
    expect(check(action, { [grant]: true }).decision).toBe('allow');
    expect(check(action, { [grant]: false }).decision).toBe('require-approval');
    expect(check(action).decision).toBe('require-approval');
    expect(check(action, { [grant]: true }, { estopActive: true }).decision).toBe('deny');
    expect(check(action, { [grant]: true }, { clientAllowLevel: 'off' }).decision).toBe('deny');
  });
  it('치명 명령은 모든 항목을 켜도 승인이 필요하다', () => {
    expect(evaluatePeerActionPolicy({ action: 'peer:exec-shell', payload: { command: 'rm -rf /' }, projectPermissionMode: 'custom', clientAllowLevel: 'full-with-approval',
      estopActive: false, customGrants: { 'remote-detect': true, 'remote-patch': true, 'remote-shell': true } })).toMatchObject({ decision: 'require-approval', riskTier: 'R3' });
  });
});

describe('사용자지정 권한 저장과 판정', () => {
  it('정책을 프로젝트 목록 파일에 저장해 재시작 뒤에도 돌려준다', async () => {
    const t = await boot();
    const saved = await t.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'custom',
      customPermissionProfile: { name: '내 권한', grants: { 'file-read': true, 'unknown-item': true } }, allowHighCostAutoDispatch: true });
    expect(saved).toMatchObject({ ok: true, project: { permissionMode: 'custom', allowHighCostAutoDispatch: true,
      customPermissionProfile: { name: '내 권한', grants: { 'file-read': true, 'file-write': false }, updatedAt: expect.any(String) } } });
    expect(saved.project!.customPermissionProfile!.grants).not.toHaveProperty('unknown-item');
    expect(JSON.parse(await readFile(path.join(t.userDataDir, 'projects.json'), 'utf8'))).toMatchObject([{ permissionMode: 'custom', allowHighCostAutoDispatch: true, customPermissionProfile: { name: '내 권한' } }]);
    expect((await readdir(t.userDataDir)).filter(name => name.startsWith('project-permission-policies'))).toEqual([]);

    const again = await t.start();
    cleanups.push(() => again.dispose());
    const list = async () => (await again.handlers.invoke['project:list']({})).projects[0]!;
    expect(await list()).toMatchObject({ permissionMode: 'custom', customPermissionProfile: { name: '내 권한' } });
    // 다른 모드로 바꾸면 항목은 남기고 모드만 바뀐다. null은 항목을 지운다.
    await again.handlers.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'ask' });
    expect(await list()).toMatchObject({ permissionMode: 'ask', customPermissionProfile: { name: '내 권한' } });
    await again.handlers.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'ask', customPermissionProfile: null });
    expect(await list()).not.toHaveProperty('customPermissionProfile');
  });

  const POLICY_FILE = 'project-permission-policies.json';
  const restart = async (t: Awaited<ReturnType<typeof boot>>) => {
    const again = await t.start();
    cleanups.push(() => again.dispose());
    return { invoke: again.handlers.invoke, project: async () => (await again.handlers.invoke['project:list']({})).projects[0]! };
  };

  it('옛 정책 파일을 한 번만 옮기고 원본을 보관한다', async () => {
    const t = await boot();
    await t.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'ask' });
    const legacy = JSON.stringify({ version: 1, projects: {
      [t.project.id]: { customMode: true, customPermissionProfile: { name: '옛 권한', grants: { 'file-read': true }, updatedAt: '2026-12-29T00:00:00.000Z' }, allowHighCostAutoDispatch: false },
      'gone': { customMode: true },
    } });
    await writeFile(path.join(t.userDataDir, POLICY_FILE), legacy);
    const first = await restart(t);
    expect(await first.project()).toMatchObject({ permissionMode: 'custom', allowHighCostAutoDispatch: false,
      customPermissionProfile: { name: '옛 권한', grants: { 'file-read': true, 'file-write': false }, updatedAt: '2026-12-29T00:00:00.000Z' } });
    expect((await readdir(t.userDataDir)).filter(name => name.startsWith(POLICY_FILE))).toEqual([`${POLICY_FILE}.migrated`]);
    expect(await readFile(path.join(t.userDataDir, `${POLICY_FILE}.migrated`), 'utf8')).toBe(legacy);

    // 옮긴 뒤에 바꾼 값은 다시 시작해도 옛 값으로 돌아가지 않는다. 옛 파일이 다시 생겨도 새 값을 덮어쓰지 않는다.
    await first.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'ask', customPermissionProfile: null, allowHighCostAutoDispatch: true });
    await writeFile(path.join(t.userDataDir, POLICY_FILE), legacy);
    const second = await (await restart(t)).project();
    expect(second).toMatchObject({ permissionMode: 'ask', allowHighCostAutoDispatch: true });
    expect(second.customPermissionProfile).toBeUndefined();
  });

  it('깨진 옛 정책 파일은 무시하고 저장된 값을 유지한다', async () => {
    const t = await boot();
    await t.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'accept-edits' });
    await writeFile(path.join(t.userDataDir, POLICY_FILE), '{');
    expect(await (await restart(t)).project()).toMatchObject({ permissionMode: 'accept-edits' });
  });

  it('목록 파일의 정책 필드만 깨지면 그 필드만 버리고 프로젝트는 읽는다', async () => {
    const t = await boot();
    await writeFile(path.join(t.userDataDir, 'projects.json'), JSON.stringify([{ ...t.project, permissionMode: 'custom',
      customPermissionProfile: { name: 1, grants: 'x' }, allowHighCostAutoDispatch: 'yes' }]));
    const project = await (await restart(t)).project();
    expect(project).toMatchObject({ id: t.project.id, permissionMode: 'custom' });
    expect([project.customPermissionProfile, project.allowHighCostAutoDispatch]).toEqual([undefined, undefined]);
  });

  it('켜진 항목의 승인만 자동 허용하고 꺼진 항목은 카드로 남긴다', async () => {
    const t = await boot();
    await t.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'custom',
      customPermissionProfile: { name: 'x', grants: { 'shell-readonly': true } } });
    await t.open();
    const sessionId = await t.openRole(1);
    await t.invoke['chat:send']({ sessionId, parts: [{ type: 'text', text: '작업' }] });
    t.body.requestShell('approve-me', 'git status');
    await eventually(() => expect(t.body.driver.decideApproval.mock.calls).toEqual([['approve-me', 'allow-once', 'custom-permission']]));
    t.body.requestShell('ask-user', 'npm install left-pad');
    await eventually(() => expect(t.noticed('ask-user')).toBeGreaterThan(0));
    expect(t.body.driver.decideApproval).toHaveBeenCalledTimes(1);
    // 항목을 끄면 실행 중 세션에도 바로 적용한다.
    await t.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'custom', customPermissionProfile: { name: 'x', grants: {} } });
    t.body.requestShell('now-off', 'git status');
    await eventually(() => expect(t.noticed('now-off')).toBeGreaterThan(0));
    expect(t.body.driver.decideApproval).toHaveBeenCalledTimes(1);
  });

  it('만료된 승인 카드를 알린다', async () => {
    const t = await boot();
    await t.invoke['project:set-permission-mode']({ projectId: t.project.id, mode: 'ask' });
    await t.open();
    const sessionId = await t.openRole(1);
    await t.invoke['chat:send']({ sessionId, parts: [{ type: 'text', text: '작업' }] });
    t.body.requestShell('late', 'npm install left-pad');
    await eventually(() => expect(t.noticed('late')).toBeGreaterThan(0));
    t.body.expire('late');
    await eventually(() => expect(t.pushes('chat:approval-expired'))
      .toEqual([{ sessionId, approvalId: 'late', projectId: t.project.id, at: expect.any(String) }]));
  });
});

describe('고비용 자동 전달 3분기', () => {
  const OPUS_MAX = 'Claude Opus 5.5 + max';
  it.each([
    ['full-access', undefined, undefined, true], ['full-access', undefined, false, false],
    ['proactive', undefined, undefined, false], ['proactive', undefined, true, true],
    ['custom', { 'ai-high-cost-dispatch': true }, undefined, true], ['custom', { 'ai-auto-dispatch': true }, true, false],
  ] as const)('%s · 항목 %o · 설정 %s → 배정 %s', async (mode, grants, allowHighCostAutoDispatch, sent) => {
    const t = await boot();
    expect(await t.invoke['project:set-permission-mode']({ projectId: t.project.id, mode,
      ...(grants === undefined ? {} : { customPermissionProfile: { name: 'x', grants } }),
      ...(allowHighCostAutoDispatch === undefined ? {} : { allowHighCostAutoDispatch }) })).toMatchObject({ ok: true });
    await t.open();
    await t.issue(issued('TASK-701', OPUS_MAX));
    if (sent) {
      await eventually(() => expect(t.body.driver.sendTurn).toHaveBeenCalled());
      expect(t.body.driver.setModel).toHaveBeenCalledWith(expect.objectContaining({ effort: 'max' }), 'user-click');
    } else {
      await eventually(async () => expect(await t.audit()).toContainEqual(expect.objectContaining({ action: 'auto-dispatch-skip', reasons: 'high-cost' })));
      expect(t.body.driver.sendTurn).not.toHaveBeenCalled();
    }
  });
});

describe('대기열 착수 직전 정책 재판정', () => {
  const OPUS_MAX = 'Claude Opus 5.5 + max';
  type Services = Awaited<ReturnType<typeof boot>>;
  const setPolicy = async (t: Services, patch: { mode: 'full-access' | 'custom'; allowHighCostAutoDispatch?: boolean; customPermissionProfile?: CustomPermissionProfile }) =>
    expect(await t.invoke['project:set-permission-mode']({ projectId: t.project.id, ...patch })).toMatchObject({ ok: true });
  /** Body가 일하는 동안 지시서를 대기열에 넣는다. */
  const queueWhileBusy = async (t: Services, enqueue: () => Promise<unknown>) => {
    await t.open();
    const sessionId = await t.openRole(1);
    await t.invoke['chat:send']({ sessionId, parts: [{ type: 'text', text: '작업' }] });
    await enqueue();
    await eventually(() => expect(t.noticed('배정 대기열 1번째로 추가됨')).toBeGreaterThan(0));
    expect(t.body.driver.sendTurn).toHaveBeenCalledTimes(1);
  };

  it('대기 중에 고비용 자동 전달을 끄면 착수하지 않고 알린다', async () => {
    const t = await boot();
    await setPolicy(t, { mode: 'full-access' });
    await queueWhileBusy(t, () => t.issue(issued('TASK-711', OPUS_MAX)));
    await setPolicy(t, { mode: 'full-access', allowHighCostAutoDispatch: false });
    t.body.finish();
    await eventually(() => expect(t.noticed('고비용 모델 자동 전달이 꺼져 있습니다')).toBeGreaterThan(0));
    expect(t.body.driver.sendTurn).toHaveBeenCalledTimes(1);
  });

  it('정책이 그대로면 대기한 작업을 착수한다', async () => {
    const t = await boot();
    await setPolicy(t, { mode: 'full-access' });
    await queueWhileBusy(t, () => t.issue(issued('TASK-712', OPUS_MAX)));
    t.body.finish();
    await eventually(() => expect(t.body.driver.sendTurn).toHaveBeenCalledTimes(2));
  });

  it('사용자지정 권한에서 일반 자동 전달을 끄면 대기한 일반 지시서도 착수하지 않는다', async () => {
    const t = await boot();
    await setPolicy(t, { mode: 'custom', customPermissionProfile: { name: 'x', grants: { 'ai-auto-dispatch': true } } });
    await queueWhileBusy(t, () => t.issue(issued('TASK-713')));
    await setPolicy(t, { mode: 'custom', customPermissionProfile: { name: 'x', grants: {} } });
    t.body.finish();
    await eventually(() => expect(t.noticed('일반 지시서 자동 전달이 꺼져 있습니다')).toBeGreaterThan(0));
    expect(t.body.driver.sendTurn).toHaveBeenCalledTimes(1);
  });

  it('사용자가 직접 승인한 고비용 배정은 정책과 관계없이 착수한다', async () => {
    const t = await boot();
    await setPolicy(t, { mode: 'full-access', allowHighCostAutoDispatch: false });
    await queueWhileBusy(t, async () => {
      await t.issue(issued('TASK-714', OPUS_MAX));
      expect(await t.invoke['task:dispatch-confirm']({ projectId: t.project.id, taskId: 'TASK-714', roleKey: 'role-1',
        selection: { model: 'claude-opus-5-5', effort: 'max' }, allowHighCost: true })).toMatchObject({ ok: true });
    });
    t.body.finish();
    await eventually(() => expect(t.body.driver.sendTurn).toHaveBeenCalledTimes(2));
  });
});

describe('기록 형식과 규칙 파일', () => {
  it('대화 기록과 감사 로그가 사용자지정 권한의 모드·출처를 보존한다', () => {
    const at = '2026-12-30T00:00:00.000Z';
    expect(itemSchema.parse({ kind: 'approval', id: 'i', at, turnId: 't', title: '명령 실행', approvalKind: 'command', outcome: 'allow-once', decidedBy: 'custom-permission' }))
      .toMatchObject({ decidedBy: 'custom-permission' });
    expect(sanitizeAuditRecord({ kind: 'chat', action: 'proactive-auto-approve', at, mode: 'custom', decidedBy: 'custom-permission', ok: true }))
      .toMatchObject({ mode: 'custom', decidedBy: 'custom-permission' });
  });

  it('AGENTS.md와 COPILOT.md를 개별로 읽고 저장한다', async () => {
    await writeFile(path.join(root, 'AGENTS.md'), '# 공통\n');
    expect((await readProjectRules(root)).files).toMatchObject({ 'AGENTS.md': '# 공통\n', 'COPILOT.md': null });
    for (const fileName of ['AGENTS.md', 'COPILOT.md'] as const) {
      expect(await writeProjectRules(root, { projectId: 'p', mode: 'single', fileName, content: `${fileName} 새 내용` })).toEqual([fileName]);
      expect(await readFile(path.join(root, fileName), 'utf8')).toBe(`${fileName} 새 내용`);
    }
  });
});

describe('Head 알림 배선', () => {
  it('Head 턴이 끝나면 마커를 푸시하고 Body 턴의 마커는 무시한다', async () => {
    const t = await boot();
    await t.open();
    const head = await t.openRole(0);
    const body = await t.openRole(1);
    await t.invoke['chat:send']({ sessionId: head, parts: [{ type: 'text', text: '보고' }] });
    t.head.say('작업을 마쳤습니다.', 'm1');
    t.head.say(PUSH_MARKER({ category: 'milestone', title: '목표 도달', body: '검수 완료' }) + '\n' + CHOICE, 'm2');
    expect(t.pushes('push:head-notify')).toEqual([]);
    t.head.finish();
    await eventually(() => expect(t.pushes('push:head-notify')).toEqual([
      { id: expect.any(String), category: 'milestone', title: '목표 도달', body: '검수 완료', projectId: t.project.id, at: expect.any(String) },
      { id: expect.any(String), category: 'confirm', title: '결정이 필요합니다', body: '배포 방식', projectId: t.project.id, at: expect.any(String) },
    ]));
    await t.invoke['chat:send']({ sessionId: body, parts: [{ type: 'text', text: '작업' }] });
    t.body.say(PUSH_MARKER({ category: 'error', title: 'Body', body: '무시' }));
    t.body.finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.pushes('push:head-notify')).toHaveLength(2);
  });

  it('Head가 작업 중일 때 온 막힘 신호를 유휴가 되면 한 번 전달한다', async () => {
    const t = await boot();
    await t.open();
    const head = await t.openRole(0);
    const body = await t.openRole(1);
    await t.invoke['chat:send']({ sessionId: head, parts: [{ type: 'text', text: '긴 작업' }] });
    await t.invoke['chat:send']({ sessionId: body, parts: [{ type: 'text', text: '작업' }] });
    t.body.say('<!-- BLOCKED: {"taskId":"TASK-702","reason":"경로 충돌","need":"경로 확정"} -->');
    t.body.finish();
    await eventually(() => expect(t.pushes('chat:blocker-ping-changed')).toHaveLength(1));
    expect(t.noticed('[막힘 TASK-702]')).toBe(0);
    t.head.finish();
    await eventually(() => expect(t.noticed('[막힘 TASK-702]')).toBe(1));
    await t.invoke['chat:send']({ sessionId: head, parts: [{ type: 'text', text: '다음' }] });
    t.head.finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.noticed('[막힘 TASK-702]')).toBe(1);
  });

  it('현황판에서 읽지 못한 행을 한 번만 알린다', async () => {
    const t = await boot();
    await t.open();
    await t.openRole(0);
    const detail = '현황판 작업 행 1건을 읽지 못했습니다: TASK-703(3칸, 머리글 6칸). 표의 칸 수를 머리글과 맞추고 셀 안의 세로줄은 \\|로 적으세요.';
    const warning: HubEvent = { type: 'hub.warning', code: 'READ_FAILED', path: '_ai_hub/00_plan/STATUS.md', detail };
    t.emitHub(warning);
    await eventually(() => expect(t.noticed('⚠ 현황판 작업 행')).toBe(1));
    t.emitHub(warning);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.noticed('⚠ 현황판 작업 행')).toBe(1);
  });

  it('사전 점검이 재확인 3회까지 실패하면 Head에 알린다', async () => {
    const t = await boot();
    await t.open();
    await t.openRole(0);
    await t.issue(issued('TASK-704'), '진행중');
    for (const [index, delay] of [5_000, 15_000, 45_000].entries()) {
      await eventually(async () => expect((await t.audit()).filter(row => row['action'] === 'auto-dispatch-skip')).toHaveLength(index + 1));
      expect(t.noticed('사전 점검을 3회')).toBe(0);
      await vi.advanceTimersByTimeAsync(delay);
    }
    await eventually(() => expect(t.noticed('TASK-704 자동 배정 실패: 사전 점검을 3회')).toBe(1));
    expect(t.noticed('P-1')).toBe(1);
  });

  it('로그인이 없어 보류한 작업을 로그인 확인 뒤 다시 배정한다', async () => {
    login.claude = false;
    const t = await boot();
    await t.open();
    await t.openRole(0);
    await t.invoke['quota:probe']({ forceRefresh: true });
    await t.issue(issued('TASK-705'));
    await eventually(() => expect(t.pushes('push:head-notify')).toEqual([
      expect.objectContaining({ category: 'confirm', title: '로그인이 필요합니다', projectId: t.project.id }),
    ]));
    expect(t.noticed('TASK-705 자동 배정 보류')).toBe(1);
    expect(t.body.driver.sendTurn).not.toHaveBeenCalled();
    login.claude = true;
    await t.invoke['quota:probe']({ forceRefresh: true });
    await eventually(() => expect(t.body.driver.sendTurn).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(t.body.driver.sendTurn.mock.calls[0]![0])).toContain('TASK-705 진행해');
  });
});

describe('설치 중단', () => {
  it('진행 중인 설치가 없으면 cancelled: false를 돌려준다', async () => {
    const t = await boot();
    expect(await t.invoke['setup:cancel-install']({})).toEqual({ ok: true, cancelled: false });
    expect(INVOKE_SCHEMAS['setup:cancel-install'].safeParse({ tool: 'codex' }).success).toBe(true);
    expect(INVOKE_SCHEMAS['setup:cancel-install'].safeParse({ tool: 'evil' }).success).toBe(false);
  });

  it.runIf(process.platform === 'win32')('실행 중인 설치 프로세스를 하위 프로세스까지 끝낸다', async () => {
    // 실제 설치를 하지 않도록 모든 실행 파일 조회를 가짜 npm 하나로 고정한다.
    const marker = path.join(root, 'finished.txt');
    const started = path.join(root, 'started.txt');
    const npm = path.join(root, 'npm.cmd');
    await writeFile(npm, `@echo off\r\necho 1 > "${started}"\r\n"%SystemRoot%\\System32\\ping.exe" -n 6 127.0.0.1 > nul\r\necho 1 > "${marker}"\r\n`);
    vi.mocked(createExecutableResolver).mockReturnValue(name => name === 'npm.cmd' ? npm : null);
    try {
      const t = await boot();
      const running = t.invoke['setup:install-cli']({ tool: 'codex' });
      await vi.waitFor(() => readFile(started), { timeout: 4_000 });
      const at = Date.now();
      expect(await t.invoke['setup:cancel-install']({ tool: 'codex' })).toEqual({ ok: true, cancelled: true });
      expect(await running).toMatchObject({ ok: false, reason: 'cancelled' });
      expect(Date.now() - at).toBeLessThan(4_000);
      await new Promise<void>(resolve => { setTimeout(resolve, 6_000); });
      await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      vi.mocked(createExecutableResolver).mockReset();
    }
  }, 20_000);

  it('설치 중단 신호가 실행기까지 전달되고 결과가 cancelled로 끝난다', async () => {
    let received: AbortSignal | undefined;
    const exec = vi.fn<HostExec>((_file, _args, options) => new Promise(resolve => {
      received = options.signal;
      options.signal?.addEventListener('abort', () => resolve({ exitCode: 1, stdout: '' }), { once: true });
    }));
    const host = createSetupHost({
      resolveExecutable: name => `C:\\Tools\\${name}`, comSpec: 'C:\\Windows\\System32\\cmd.exe', systemRoot: 'C:\\Windows',
      homeDir: 'C:\\Users\\u', exec, spawnDetached: async () => true,
    });
    const installer = createSetupInstaller({
      run: host.runInstall, runCancellable: host.runInstall, resolveInstaller: host.resolveInstaller,
      installAgy: host.installAgy, installAgyCancellable: host.installAgy,
      login: host.login, verify: async () => null, onProgress: () => undefined,
    });
    const running = installer.install('codex', true);
    await vi.waitFor(() => expect(exec).toHaveBeenCalled());
    expect(installer.cancelInstall('git')).toBe(false);
    expect(installer.cancelInstall('codex')).toBe(true);
    expect(received?.aborted).toBe(true);
    expect(await running).toMatchObject({ ok: false, reason: 'cancelled' });
  });
});

describe('Set-UP 호스트 임시 저장·복구', () => {
  const RICH = '팀 사용자가 쓰는 웹 대시보드. Next.js + Supabase, 로그인과 푸시 알림이 핵심 기능. 네이티브 앱은 제외.';
  async function setup() {
    const dirPath = path.join(root, 'setup-project');
    await mkdir(dirPath);
    const project: ProjectSummary = { id: 'p-setup', name: 'MySaaS', initials: 'MY', dirPath, kitVersion: '1.5.0', orgPreset: 'D',
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'pro' },
      roles: [], hasHub: false, hasGit: false, lastOpenedAt: '2026-12-19T00:00:00.000Z', setupPending: true };
    const bindRoles = vi.fn(async () => ({ ok: true, project: project as ProjectSummary | null, error: null as string | null }));
    const make = () => createSetupSessionHost({ findProject: async () => project, globalPlans: async () => project.plans, diagnose: async () => undefined,
      pushChanged: () => undefined, isStopped: () => false, bindRoles });
    const act = (host: ReturnType<typeof make>, action: Parameters<ReturnType<typeof make>['action']>[0]['action']) => host.action({ projectId: project.id, action });
    return { project, bindRoles, make, act, file: path.join(dirPath, SETUP_SNAPSHOT_FILE) };
  }

  it('재시작 뒤 이어 가고, 완료하면 파일을 지우고, 건너뛴 루트 파일을 돌려준다', async () => {
    const t = await setup();
    await writeFile(path.join(t.project.dirPath, 'CLAUDE.md'), '# 내 문서');
    const before = t.make();
    await t.act(before, { type: 'start', topic: RICH });
    const planned = await t.act(before, { type: 'confirm-plan' });
    expect(planned).toMatchObject({ ok: true, state: { phase: 'org-design' } });
    before.dispose();
    const after = t.make();
    expect((await after.state(t.project.id)).state).toEqual(planned.state);
    expect(await t.act(after, { type: 'ack-notice' })).toMatchObject({ ok: true });
    const applied = await t.act(after, { type: 'apply', transcript: '' });
    expect(applied).toMatchObject({ ok: true, state: { phase: 'completed' }, skippedRootFiles: ['CLAUDE.md'] });
    expect(await readFile(path.join(t.project.dirPath, 'CLAUDE.md'), 'utf8')).toBe('# 내 문서');
    await expect(readFile(t.file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('오류 뒤 다시 시작하면 조직도 검토로 돌아가고 다시 확인하면 완료한다', async () => {
    const t = await setup();
    const host = t.make();
    await t.act(host, { type: 'start', topic: RICH });
    await t.act(host, { type: 'confirm-plan' });
    await t.act(host, { type: 'ack-notice' });
    t.bindRoles.mockResolvedValueOnce({ ok: false, project: null, error: '역할 저장 실패' });
    expect(await t.act(host, { type: 'apply', transcript: '' })).toMatchObject({ ok: false, state: { phase: 'error' } });
    expect(await t.act(host, { type: 'apply', transcript: '' })).toMatchObject({
      ok: false, reason: expect.stringContaining('다시 확인'), state: { phase: 'org-design', lastError: null } });
    expect(await t.act(host, { type: 'ack-notice' })).toMatchObject({ ok: true, state: { phase: 'notice-pending' } });
    expect(await t.act(host, { type: 'apply', transcript: '' })).toMatchObject({ ok: true, state: { phase: 'completed' } });
  });

  it('깨진 파일은 무시하고, 중단하거나 제거하면 파일을 지운다', async () => {
    const t = await setup();
    await writeFile(t.file, '{"version":1}');
    const host = t.make();
    expect(await host.state(t.project.id)).toEqual({ state: null });
    await t.act(host, { type: 'start', topic: RICH });
    expect(JSON.parse(await readFile(t.file, 'utf8'))).toMatchObject({ version: 1 });
    await t.act(host, { type: 'abort' });
    await expect(readFile(t.file)).rejects.toMatchObject({ code: 'ENOENT' });
    await t.act(host, { type: 'start', topic: RICH });
    host.remove(t.project.id);
    await vi.waitFor(() => expect(readFile(t.file)).rejects.toMatchObject({ code: 'ENOENT' }));
  });
});
