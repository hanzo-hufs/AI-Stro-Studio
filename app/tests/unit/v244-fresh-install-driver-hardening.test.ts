/**
 * TASK-670: 신규 PC 첫 설치·이전 경로의 회귀 테스트(5종 드라이버 · 설치/로그인 · API 프로필 격리 · 패키징 · 프로젝트 이전).
 * 실제 CLI·설치기·네트워크는 실행하지 않는다.
 */
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCreateRequest } from '../../contracts/ipc-channels';
import type { DriverStartRequest, NormalizedChatEvent, ProtocolSessionDriver } from '../../contracts/protocol-engine';
import { createWindowsLidMonitor } from '../../src/main/away/windows-lid';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import { ensureGrokProfile } from '../../src/main/grok';
import { createSetupHost, type HostSpawn } from '../../src/main/ipc/setup-host';
import { createPluginStore } from '../../src/main/plugins/store';
import { exportProjectBundle, importProjectBundle } from '../../src/main/projects/project-transfer';
import { createProjectService } from '../../src/main/projects/registry';
import { AgyAcpDriver } from '../../src/main/protocol/drivers/agy-acp';
import { CodexAppServerDriver } from '../../src/main/protocol/drivers/codex-app-server';
import { CopilotAcpDriver } from '../../src/main/protocol/drivers/copilot-acp';
import { GrokAcpDriver } from '../../src/main/protocol/drivers/grok-acp';
import { INSTALL_COMMANDS, createSetupInstaller } from '../../src/main/setup/installer';
import { initialTemplateDocuments } from '../../src/main/setup/project-documents';
import { FakeChild } from './protocol/core/fake-child';
import { controlRequests, createHarness, ofType, startDriver, waitFor } from './protocol/claude/harness';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn), execFile: vi.fn(actual.execFile) };
});

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined); });

async function tempRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-v244-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

const request = (over: Partial<DriverStartRequest> = {}): DriverStartRequest => ({
  sessionId: 'app-session-1', role: 'Body', cwd: os.tmpdir(), selection: null, permissionMode: 'ask', resume: null, ...over,
});

// ── REQ-1: ACP 드라이버 ─────────────────────────────────────────────

type Message = { id?: number | string; method?: string };
type Reply = (message: Message, child: FakeChild) => void;

const answer = (child: FakeChild, id: Message['id'], result: unknown) => child.emitLine({ jsonrpc: '2.0', id, result });
const chunk = (child: FakeChild, sessionUpdate: string, text: string) => child.emitLine({
  jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate, content: { type: 'text', text } } },
});
const handshake: Reply = (message, child) => {
  if (message.method === 'initialize') answer(child, message.id, { protocolVersion: 1 });
  else if (message.method === 'session/new') answer(child, message.id, { sessionId: 'sess-1' });
  else if (message.method?.startsWith('session/set_')) answer(child, message.id, {});
};

function acpChild(reply: Reply): FakeChild {
  const child = new FakeChild();
  const write = child.stdin.write.bind(child.stdin);
  child.stdin.write = (text, callback) => {
    const result = write(text, callback);
    for (const line of text.split('\n').filter(Boolean)) queueMicrotask(() => reply(JSON.parse(line) as Message, child));
    return result;
  };
  child.stdin.end = () => { queueMicrotask(() => child.exit(0)); };
  return child;
}

const KINDS = ['grok', 'copilot'] as const;

function acpDriver(kind: (typeof KINDS)[number], reply: Reply, compactMs = 2_000) {
  const child = acpChild(reply);
  const shared = {
    command: `C:\\tools\\${kind}.exe`, platform: 'win32' as const, spawn: () => child, killTree: async () => undefined,
    timeouts: { handshakeMs: 2_000, requestMs: 2_000, loadMs: 2_000, closeGraceMs: 100, killWaitMs: 100, compactMs },
  };
  const driver: ProtocolSessionDriver = kind === 'copilot'
    ? new CopilotAcpDriver({ ...shared, probeVersion: async () => '1.0.125' })
    : new GrokAcpDriver({
      ...shared, probeVersion: async () => 'grok 0.5.0', profileDir: path.join(os.tmpdir(), 'unused-grok-profile'),
      startBridge: async () => ({ env: { AISTRO_GROK_BRIDGE_URL: 'http://127.0.0.1:1', AISTRO_GROK_BRIDGE_TOKEN: 't' }, close: async () => undefined }) as never,
      ensureProfile: async (dir) => ({ profileDir: dir, settingsPath: dir, hookScriptPath: dir, hookCommand: '' }),
    });
  const events: NormalizedChatEvent[] = [];
  driver.onEvent((event) => events.push(event));
  cleanups.push(() => driver.close('user-closed'));
  return { driver, child, events };
}

const send = (driver: ProtocolSessionDriver) => driver.sendTurn([{ type: 'text', text: '시험' }], 'user');
const CHUNKS = ['안녕', ' ', '하세요', '\n', '\t', '반가워요'];

describe.each(KINDS)('REQ-1 %s-acp', (kind) => {
  it('공백·줄바꿈만 있는 스트리밍 조각을 그대로 보존한다', async () => {
    const t = acpDriver(kind, (message, child) => {
      handshake(message, child);
      if (message.method !== 'session/prompt') return;
      for (const text of CHUNKS) chunk(child, 'agent_message_chunk', text);
      for (const text of CHUNKS) chunk(child, 'agent_thought_chunk', text);
      answer(child, message.id, { stopReason: 'end_turn' });
    });
    await t.driver.start(request());
    await send(t.driver);
    await waitFor(() => ofType(t.events, 'turn.completed').length === 1, 'turn.completed');
    expect(ofType(t.events, 'text.delta').map((e) => e.delta)).toEqual(CHUNKS);
    expect(ofType(t.events, 'thinking.delta').map((e) => e.delta)).toEqual(CHUNKS);
  });

  it.each([
    ['Error: authentication required', 'auth'],
    ['', 'provider'],
  ])('프롬프트 도중 프로세스가 끝나면 turn.error를 낸다(stderr "%s" → %s)', async (stderr, code) => {
    const t = acpDriver(kind, (message, child) => {
      handshake(message, child);
      if (message.method !== 'session/prompt') return;
      child.stderr.emit('data', Buffer.from(stderr));
      child.exit(1);
    });
    await t.driver.start(request());
    await send(t.driver);
    await waitFor(() => ofType(t.events, 'session.exited').length === 1, 'session.exited');
    expect(ofType(t.events, 'turn.error')).toEqual([expect.objectContaining({ code })]);
  });

  it('JSON-RPC -32000은 문구와 관계없이 auth(G-16)다', async () => {
    const t = acpDriver(kind, (message, child) => {
      if (message.method === 'session/new') child.emitLine({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'sign in required' } });
      else handshake(message, child);
    });
    await t.driver.start(request());
    await send(t.driver);
    expect(ofType(t.events, 'turn.error')).toEqual([expect.objectContaining({ code: 'auth', gateRule: 'G-16' })]);
  });

  it('압축 시간 초과는 취소를 보내고 결과를 돌려주며 다음 입력을 막지 않는다', async () => {
    let promptId: Message['id'];
    let prompts = 0;
    const t = acpDriver(kind, (message, child) => {
      handshake(message, child);
      if (message.method === 'session/prompt') {
        promptId = message.id;
        prompts += 1;
        if (prompts !== 2) answer(child, message.id, { stopReason: 'end_turn' });
      }
      if (message.method === 'session/cancel') answer(child, promptId, { stopReason: 'cancelled' });
    }, 30);
    await t.driver.start(request());
    await send(t.driver);
    await waitFor(() => ofType(t.events, 'turn.completed').length === 1, '첫 턴');
    await expect(t.driver.compactContext!()).resolves.toEqual({ ok: false, error: 'timeout' });
    expect(t.child.sentMessages().filter((m) => m['method'] === 'session/cancel')).toHaveLength(1);
    await new Promise((resolve) => setImmediate(resolve));
    await expect(send(t.driver)).resolves.toMatchObject({ accepted: true });
    expect(ofType(t.events, 'turn.error')).toEqual([]);
  });

  it('압축 도중 프로세스가 끝나면 바로 exited로 끝난다', async () => {
    let prompts = 0;
    const t = acpDriver(kind, (message, child) => {
      handshake(message, child);
      if (message.method !== 'session/prompt') return;
      prompts += 1;
      if (prompts === 1) answer(child, message.id, { stopReason: 'end_turn' });
      else child.exit(1);
    });
    await t.driver.start(request());
    await send(t.driver);
    await waitFor(() => ofType(t.events, 'turn.completed').length === 1, '첫 턴');
    await expect(t.driver.compactContext!()).resolves.toEqual({ ok: false, error: 'exited' });
    expect(ofType(t.events, 'turn.error')).toEqual([]);
  });
});

describe('REQ-1 핸드셰이크·재생·압축·MCP env', () => {
  it('Copilot initialize 실패는 프로세스를 닫고 G-17을 던진다', async () => {
    const t = acpDriver('copilot', (message, child) => {
      if (message.method === 'initialize') child.emitLine({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'boom' } });
    });
    const end = vi.spyOn(t.child.stdin, 'end');
    await expect(t.driver.start(request())).rejects.toMatchObject({ code: 'HANDSHAKE_FAILED', gateRule: 'G-17' });
    expect(end).toHaveBeenCalled();
  });

  it('Copilot 재생의 user_message_chunk도 공백을 보존한다', async () => {
    const t = acpDriver('copilot', (message, child) => {
      if (message.method === 'session/load') {
        chunk(child, 'user_message_chunk', ' ');
        answer(child, message.id, {});
      } else handshake(message, child);
    });
    await t.driver.start(request({ resume: '00000000-0000-4000-8000-000000000001' }));
    expect(await t.driver.loadHistory()).toEqual([expect.objectContaining({ type: 'user.message', text: ' ' })]);
  });

  it('Claude는 압축 중 종료되면 바로 exited이고, 시간 초과면 interrupt를 보낸다', async () => {
    const exited = createHarness();
    await startDriver(exited);
    const pending = exited.driver.compactContext();
    exited.child.exit(1);
    await expect(pending).resolves.toEqual({ ok: false, error: 'exited' });
    expect(ofType(exited.events, 'turn.error')).toEqual([]);

    const slow = createHarness({ timeouts: { handshakeMs: 300, controlMs: 300, closeGraceMs: 40, killWaitMs: 40, compactMs: 20 } });
    await startDriver(slow);
    await expect(slow.driver.compactContext()).resolves.toEqual({ ok: false, error: 'timeout' });
    expect(controlRequests(slow.child, 'interrupt')).toHaveLength(1);
    slow.child.exit(0);
  });

  it('Codex는 압축 대기 중 종료되면 바로 exited다', async () => {
    const driver = new CodexAppServerDriver({ command: 'codex.exe', probeVersion: async () => null });
    const internals = driver as unknown as Record<string, unknown> & { finalizeExit(exit: unknown): void };
    Object.assign(internals, { started: true, threadId: 'thread-1', rpc: { request: async () => ({}), close: () => undefined } });
    const pending = driver.compactContext();
    await new Promise((resolve) => setImmediate(resolve));
    internals.finalizeExit({ code: 1, signal: null, forced: false, spawnError: null });
    await expect(pending).resolves.toEqual({ ok: false, error: 'exited' });
  });

  it('AGY·Copilot은 MCP env를 ACP EnvVariable 배열로 보낸다', () => {
    const mcpServers = [{ name: 'app', command: 'node', args: [], env: { A: '1' } }];
    const probeVersion = async () => null;
    for (const driver of [
      new CopilotAcpDriver({ command: 'copilot.exe', probeVersion, mcpServers }),
      new AgyAcpDriver({ command: 'agy.exe', probeVersion, mcpServers, homeDir: os.tmpdir() }),
    ]) {
      expect((driver as unknown as { mcpServersForSession(): unknown }).mcpServersForSession())
        .toEqual([{ name: 'app', command: 'node', args: [], env: [{ name: 'A', value: '1' }] }]);
    }
  });
});

// ── REQ-2: 설치 · 로그인 · API 프로필 ────────────────────────────────

describe('REQ-2 설치기와 로그인 호스트', () => {
  const host = (found: readonly string[], grokProfileDir?: string) => {
    const spawnDetached = vi.fn<HostSpawn>(async () => true);
    const created = createSetupHost({
      resolveExecutable: (name) => (found.includes(name) ? `C:\\tools\\${name}` : null),
      comSpec: 'C:\\Windows\\System32\\cmd.exe', systemRoot: 'C:\\Windows', homeDir: 'C:\\home',
      exec: async () => ({ exitCode: 0, stdout: '' }), spawnDetached,
      ...(grokProfileDir === undefined ? {} : { grokProfileDir }),
    });
    return { host: created, spawnDetached };
  };
  const installer = (run: Parameters<typeof createSetupInstaller>[0]['run'], login = vi.fn(async () => true)) =>
    createSetupInstaller({ run, login, verify: async () => '1.0.0', onProgress: () => undefined });

  it('winget 3종에 비대화형 동의 플래그가 있다', () => {
    for (const id of ['git', 'node', 'claude'] as const) {
      expect(INSTALL_COMMANDS[id][1]).toEqual(expect.arrayContaining(['--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity']));
    }
  });

  it('설치 실패 사유를 비밀값을 가려 메시지에 남긴다', async () => {
    const failed = await installer(async () => ({ exitCode: 1, stdout: 'progress\nnpm error code EACCES\nnpm error token=sk-abcdefgh12345678' })).install('codex', true);
    expect(failed.message).toContain('EACCES');
    expect(failed.message).not.toContain('sk-abcdefgh12345678');
    const thrown = await installer(async () => { throw new Error('spawn blocked'); }).install('codex', true);
    expect(thrown.message).toContain('spawn blocked');
  });

  it('.exe/.cmd 후보를 차례로 찾는다', async () => {
    const t = host(['claude.cmd', 'codex.exe', 'copilot.exe', 'grok.cmd']);
    await expect(t.host.locate('claude')).resolves.toBe('C:\\tools\\claude.cmd');
    await expect(t.host.locate('codex')).resolves.toBe('C:\\tools\\codex.exe');
    await expect(t.host.locate('copilot')).resolves.toBe('C:\\tools\\copilot.exe');
  });

  it('Grok 로그인은 격리 GROK_HOME으로만 연다', async () => {
    const isolated = host(['grok.exe'], 'C:\\data\\grok-profile');
    await expect(installer(isolated.host.runInstall, isolated.host.login as never).openLogin('grok', true)).resolves.toMatchObject({ started: true });
    expect(isolated.spawnDetached).toHaveBeenCalledWith('C:\\tools\\grok.exe', ['login'], 'C:\\home', { GROK_HOME: 'C:\\data\\grok-profile' });

    const bare = host(['grok.exe']);
    await expect(bare.host.login('grok')).resolves.toBe(false);
    expect(bare.spawnDetached).not.toHaveBeenCalled();
  });

  it('Grok 훅 명령은 공백 없는 기본 node를 따옴표 없이 쓴다', async () => {
    const root = await tempRoot();
    const profile = await ensureGrokProfile(path.join(root, 'grok-profile'), { homeDir: path.join(root, 'home') });
    expect(profile.hookCommand).toBe(`node "${profile.hookScriptPath}"`);
  });

  it('Grok 훅 명령은 공백이 있는 Node 경로도 따옴표로 감싼다', async () => {
    const root = await tempRoot();
    const profile = await ensureGrokProfile(path.join(root, 'grok-profile'), { nodeCommand: 'C:\\Program Files\\nodejs\\node.exe', homeDir: path.join(root, 'home') });
    expect(profile.hookCommand).toBe(`"C:\\Program Files\\nodejs\\node.exe" "${profile.hookScriptPath}"`);
  });
});

describe('REQ-2 드라이버 팩토리', () => {
  const adapter = (executableName: string) => ({ executableName, probeVersion: async () => ({ version: null, exitCode: 0 }) });
  const factory = (root: string, mode: 'always' | 'off', found?: (name: string) => string | null, runVersion = vi.fn(async () => ({ output: '2.1.0', exitCode: 0 }))) =>
    createProtocolDriverFactory({
      adapters: new Map([['claude', adapter('claude.exe')], ['codex', adapter('codex.cmd')]]),
      resolveExecutable: found ?? ((name) => path.join(root, name)),
      env: { ANTHROPIC_API_KEY: 'sk-ant-test-000000', OPENAI_API_KEY: 'sk-test-000000000' },
      homeDir: root, platform: 'win32', comSpec: 'C:\\Windows\\System32\\cmd.exe', runVersion: runVersion as never,
      claudeApiProfileDir: path.join(root, 'claude-api-profile'),
      resolveApiTokenMode: () => ({ mode, exhausted: false }),
    });

  it('API 모드는 Claude 온보딩을 시드하고(덮어쓰지 않음) Codex CODEX_HOME을 격리한다', async () => {
    const root = await tempRoot();
    const seed = path.join(root, 'claude-api-profile', '.claude.json');
    factory(root, 'always')('claude');
    expect(JSON.parse(await readFile(seed, 'utf8'))).toEqual({ hasCompletedOnboarding: true });
    await writeFile(seed, '{"kept":true}');
    factory(root, 'always')('claude');
    expect(await readFile(seed, 'utf8')).toBe('{"kept":true}');

    const env = factory(root, 'always')('codex').launchSpec!(request({ cwd: root })).env;
    expect(env['CODEX_HOME']).toBe(path.join(root, 'codex-api-profile'));
    expect(existsSync(path.join(root, 'codex-api-profile'))).toBe(true);
    expect(factory(root, 'off')('codex').launchSpec!(request({ cwd: root })).env['CODEX_HOME']).toBeUndefined();
  });

  it('기본 실행 파일이 없으면 .cmd/.exe 후보를 쓰고 그 파일로 버전을 확인한다', async () => {
    const root = await tempRoot();
    const runVersion = vi.fn(async () => ({ output: '2.1.0', exitCode: 0 }));
    const only = (wanted: string) => (name: string) => (name === wanted ? path.join(root, wanted) : null);
    const driver = factory(root, 'off', only('claude.cmd'), runVersion)('claude');
    expect(driver.launchSpec!(request({ cwd: root })).command).toBe(path.join(root, 'claude.cmd'));
    await (driver as unknown as { deps: { probeVersion(): Promise<unknown> } }).deps.probeVersion();
    expect(runVersion).toHaveBeenCalledWith('C:\\Windows\\System32\\cmd.exe', ['/d', '/c', path.join(root, 'claude.cmd'), '--version']);
    expect(factory(root, 'off', only('codex.exe'))('codex').launchSpec!(request({ cwd: root })).command).toBe(path.join(root, 'codex.exe'));
  });
});

// ── REQ-3: 패키징 · 이전 · 생성 · 덮개 · 플러그인 ────────────────────

const created = (dirPath: string): ProjectCreateRequest => ({
  mode: 'new', name: 'Example', dirPath, initGit: false, kitVersion: '4.0.0',
  plans: { claude: 'disabled', codex: 'free', gemini: 'free' }, orgPreset: 'D', topic: 'Research notes',
  roles: [{ rank: 'Head', dept: '연구', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' }],
});

describe('REQ-3', () => {
  it('asarUnpack이 local-ai·mcp-toolbox 폴더 전체를 푼다', () => {
    const builder = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8');
    expect(builder).toContain('- dist/src/main/local-ai/**');
    expect(builder).toContain('- dist/src/main/mcp-toolbox/**');
  });

  it('직접 만든 프로젝트에 템플릿·계약 골격이 있고, 템플릿에는 담당 부서가 있다', async () => {
    const root = await tempRoot();
    const service = createProjectService({ registryPath: path.join(root, 'projects.json') });
    const workspace = path.join(root, 'workspace');
    await service.create(created(workspace));
    expect((await readdir(path.join(workspace, '_ai_hub', 'templates'))).sort()).toEqual(['report_template.md', 'task_template.md']);
    expect(existsSync(path.join(workspace, '_ai_hub', '00_plan', 'CONTRACTS.md'))).toBe(true);
    expect(initialTemplateDocuments()['task_template.md']).toContain('- **담당 부서:** `해당 없음`');
  });

  it('없는 상위 폴더로 불러오면 만들고 kickoffEligible=false·이 PC 요금제로 등록한다(네트워크·시스템 폴더 거부)', async () => {
    const root = await tempRoot();
    const userDataDir = path.join(root, 'profile');
    await mkdir(userDataDir);
    const plans = { claude: 'max', codex: 'plus', gemini: 'pro' } as const;
    const projects = createProjectService({ registryPath: path.join(userDataDir, 'projects.json'), globalPlans: async () => plans });
    const source = await projects.create(created(path.join(root, 'source')));
    const options = { projects, userDataDir, appVersion: '2.4.3', push: vi.fn(), unlist: vi.fn() };
    const destPath = path.join(root, 'bundle.aistro.zip');
    await expect(exportProjectBundle({ projectId: source.project!.id, destPath, unlistAfterExport: false }, options)).resolves.toMatchObject({ ok: true });

    const parent = path.join(root, '없는 상위', 'Dev');
    const imported = await importProjectBundle({ archivePath: destPath, destParentDir: parent, folderName: 'copy' }, options);
    expect(imported).toMatchObject({ ok: true, project: { kickoffEligible: false, plans } });

    const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'aistro-v244-never-created');
    for (const destParentDir of ['\\\\server\\share', system]) {
      await expect(importProjectBundle({ archivePath: destPath, destParentDir, folderName: 'x' }, options)).resolves.toMatchObject({ ok: false });
    }
    expect(existsSync(system)).toBe(false);
  });

  it('NO_LID(데스크톱)는 onError 없이 비활성화한다', () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() });
    vi.mocked(spawn).mockReturnValueOnce(child as never);
    const onError = vi.fn();
    createWindowsLidMonitor(onError).onLidClose(() => undefined);
    child.stdout.write('NO_LID\n');
    child.emit('close', 0);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it.each([
    ['C:\\bundled\\mingit\\cmd\\git.exe', 'C:\\bundled\\mingit\\cmd\\git.exe'],
    [null, 'git'],
  ])('플러그인 clone은 resolveGit(%s) → %s 를 실행한다', async (resolved, expected) => {
    const userDataDir = await tempRoot();
    vi.mocked(execFile).mockClear();
    vi.mocked(execFile).mockImplementationOnce(((...args: unknown[]) => (args.at(-1) as (error: Error) => void)(new Error('stop'))) as never);
    const store = createPluginStore({ userDataDir, resolveGit: () => resolved });
    await expect(store.installPlugin({ source: 'https://github.com/owner/repo', scope: 'global' })).rejects.toThrow();
    expect(vi.mocked(execFile).mock.calls[0]?.[0]).toBe(expected);
  });
});
