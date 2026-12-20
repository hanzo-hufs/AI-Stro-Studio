/**
 * TASK-397 (DEC-519 · DEC-523): v1.10.0 Wave 1-B 단위·통합 TDD.
 * - REQ-1: MCP 도구함 9종 프리셋 + 메타 + 5초 핸드셰이크 연결 테스트 + computeRoleMcpStatuses/buildMcpToolboxView
 * - REQ-2: 6-AI 전원 MCP 실제 주입 + Codex 앱 창 한정 ai_stro_desktop 통합(features.computer_use=true 제거)
 * - REQ-3: Computer Use P0 닭·달걀 데드락 메인 수정(desktop_* 자동 tryAcquireLock + LEASE_NOT_GRANTED_MESSAGE 분리)
 */
import { DRIVER_CAPABILITIES } from '../../contracts/protocol-engine';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../contracts/cli-adapter';
import type { DriverStartRequest, NormalizedChatEvent, ProtocolLaunchSpec, ProtocolSessionDriver } from '../../contracts/protocol-engine';
import { ChatService } from '../../src/main/chat/chat-service';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import {
  computerUseLeaseDenial,
  createComputerUseControlGuard,
  DESKTOP_SERVER_NAME,
  ESTOP_ENV,
  LEASE_ENV,
  LEASE_HELD_MESSAGE,
  LEASE_NOT_GRANTED_MESSAGE,
  LEASE_SESSION_ENV,
} from '../../src/main/computer-use';
import {
  buildMcpToolboxView,
  computeRoleMcpStatuses,
  emptyMcpToolboxState,
  LOCAL_VERIFY_SERVER_ID,
  OFFICIAL_PRESETS,
  officialPresetIds,
  testMcpServerConnection,
  type LocalVerifyLaunch,
  type McpToolboxState,
} from '../../src/main/mcp-toolbox';
import type { ChildLike, SpawnLike } from '../../src/main/protocol/core/process-runner';
import { CodexAppServerDriver } from '../../src/main/protocol/drivers/codex-app-server';

const SECRET = 'sk-super-secret-do-not-leak-987654321';
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function createFakeMcpChild(behavior: {
  readonly tools?: readonly string[];
  readonly hang?: boolean;
  readonly exitBeforeHandshake?: number;
  readonly initError?: boolean;
  readonly pid?: number;
}): { readonly child: ChildLike; readonly killSpy: ReturnType<typeof vi.fn> } {
  const emitter = new EventEmitter();
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const stdinEmitter = new EventEmitter();
  const killSpy = vi.fn(() => {
    queueMicrotask(() => {
      emitter.emit('exit', null, 'SIGKILL');
      emitter.emit('close', null, 'SIGKILL');
    });
    return true;
  });

  if (behavior.exitBeforeHandshake !== undefined) {
    queueMicrotask(() => {
      emitter.emit('exit', behavior.exitBeforeHandshake, null);
      emitter.emit('close', behavior.exitBeforeHandshake, null);
    });
  }

  let buffer = '';
  const stdin = {
    destroyed: false,
    on: stdinEmitter.on.bind(stdinEmitter),
    write(chunk: string, cb?: (err?: Error | null) => void): boolean {
      cb?.(null);
      if (behavior.hang || behavior.exitBeforeHandshake !== undefined) return true;
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        const msg = JSON.parse(line) as { id?: number; method?: string };
        if (msg.method === 'initialize' && msg.id === 1) {
          const reply = behavior.initError
            ? { jsonrpc: '2.0', id: 1, error: { code: -32000, message: `bad ${SECRET}` } }
            : { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } };
          queueMicrotask(() => stdout.emit('data', Buffer.from(`${JSON.stringify(reply)}\n`, 'utf8')));
        } else if (msg.method === 'tools/list' && msg.id === 2) {
          const tools = (behavior.tools ?? ['fetch', 'get_docs']).map((name) => ({ name }));
          const reply = { jsonrpc: '2.0', id: 2, result: { tools } };
          queueMicrotask(() => stdout.emit('data', Buffer.from(`${JSON.stringify(reply)}\n`, 'utf8')));
        }
      }
      return true;
    },
    end() {
      stdin.destroyed = true;
      if (!behavior.hang) {
        queueMicrotask(() => {
          emitter.emit('exit', 0, null);
          emitter.emit('close', 0, null);
        });
      }
    },
  };

  const child: ChildLike = {
    pid: behavior.pid ?? 42424,
    stdin,
    stdout: { on: stdout.on.bind(stdout) },
    stderr: { on: stderr.on.bind(stderr) },
    on: emitter.on.bind(emitter),
    kill: killSpy,
  };
  return { child, killSpy };
}

describe('REQ-1: MCP 도구함 9프리셋 · 메타 · 5초 연결 테스트 · roleStatuses', () => {
  it('9종 공식 프리셋(전원 기본 OFF)과 신규 3종·context7 무료 메타가 정합한다', () => {
    expect(officialPresetIds()).toEqual([
      'perplexity', 'github', 'context7', 'playwright', 'notion',
      'fetch', 'chrome-devtools', 'memory', 'local-verify',
    ]);
    expect(OFFICIAL_PRESETS).toHaveLength(9);

    const byId = new Map(OFFICIAL_PRESETS.map((p) => [p.id, p]));
    expect(byId.get('fetch')).toMatchObject({
      command: 'uvx',
      args: ['mcp-server-fetch==2026.12.18'],
      requiredEnv: [],
      hasWriteTools: false,
      free: true,
      enabledByDefault: false,
    });
    expect(byId.get('chrome-devtools')).toMatchObject({
      command: 'npx',
      args: ['-y', 'chrome-devtools-mcp@1.17.0'],
      requiredEnv: [],
      hasWriteTools: true,
      free: true,
      enabledByDefault: false,
    });
    expect(byId.get('memory')).toMatchObject({
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-memory@2.2.4'],
      requiredEnv: [],
      free: true,
      enabledByDefault: false,
    });
    expect(byId.get('context7')).toMatchObject({
      requiredEnv: [],
      free: true,
      enabledByDefault: false,
    });
    for (const preset of OFFICIAL_PRESETS) {
      expect(preset.enabledByDefault, preset.id).toBe(false);
      expect(typeof preset.free, preset.id).toBe('boolean');
      expect(preset.useCases.length, preset.id).toBeGreaterThan(0);
      expect(preset.providedTools.length, preset.id).toBeGreaterThan(0);
      if (preset.requiredEnv.length > 0) {
        expect(preset.envSetupHint, preset.id).toContain(preset.requiredEnv[0]!);
      }
    }
  });

  it('testMcpServerConnection: 정상 핸드셰이크(initialize→tools/list) 성공 및 자식 정리', async () => {
    const { child } = createFakeMcpChild({ tools: ['fetch', 'fetch', 'get_markdown'] });
    const spawn = vi.fn<SpawnLike>(() => child);
    const killTree = vi.fn(async () => undefined);

    const result = await testMcpServerConnection({
      serverId: 'fetch',
      state: emptyMcpToolboxState(),
      env: {},
      estop: false,
      cwd: 'C:\\ws',
      spawn,
      killTree,
    });

    expect(result.ok).toBe(true);
    expect(result.serverId).toBe('fetch');
    expect(result.tools).toEqual(['fetch', 'get_markdown']);
    expect(result.toolCount).toBe(2);
    expect(result.error).toBeNull();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('testMcpServerConnection: E-STOP · 필수 env 누락 시 스폰 없이 거부하고 비밀 0바이트', async () => {
    const spawn = vi.fn<SpawnLike>();

    const estopRes = await testMcpServerConnection({
      serverId: 'fetch',
      state: emptyMcpToolboxState(),
      env: { PERPLEXITY_API_KEY: SECRET },
      estop: true,
      cwd: 'C:\\ws',
      spawn,
    });
    expect(estopRes.ok).toBe(false);
    expect(estopRes.error).toContain('E-STOP');
    expect(spawn).not.toHaveBeenCalled();

    const envRes = await testMcpServerConnection({
      serverId: 'perplexity',
      state: emptyMcpToolboxState(),
      env: {},
      estop: false,
      cwd: 'C:\\ws',
      spawn,
    });
    expect(envRes.ok).toBe(false);
    expect(envRes.error).toContain('PERPLEXITY_API_KEY');
    expect(spawn).not.toHaveBeenCalled();
    expect(JSON.stringify({ estopRes, envRes })).not.toContain(SECRET);
  });

  it('testMcpServerConnection: 타임아웃 시 거부하고 killTree로 자식 프로세스 트리를 정리한다', async () => {
    const { child } = createFakeMcpChild({ hang: true, pid: 51515 });
    const killTree = vi.fn(async () => {
      child.kill('SIGKILL');
    });
    const spawn = vi.fn<SpawnLike>(() => child);

    const result = await testMcpServerConnection({
      serverId: 'fetch',
      state: emptyMcpToolboxState(),
      env: { PERPLEXITY_API_KEY: SECRET },
      estop: false,
      cwd: 'C:\\ws',
      timeoutMs: 80,
      spawn,
      killTree,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('초과');
    expect(killTree).toHaveBeenCalledWith(51515);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('testMcpServerConnection: 초기화 오류 시에도 비밀 원문을 노출하지 않는다', async () => {
    const { child } = createFakeMcpChild({ initError: true });
    const result = await testMcpServerConnection({
      serverId: 'perplexity',
      state: emptyMcpToolboxState(),
      env: { PERPLEXITY_API_KEY: SECRET },
      estop: false,
      cwd: 'C:\\ws',
      spawn: () => child,
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('computeRoleMcpStatuses & buildMcpToolboxView: 부서별 active/skipped 및 메타 반환', () => {
    const localVerify: LocalVerifyLaunch = {
      execPath: 'C:\\AI-Stro\\AI-Stro.exe',
      entryScriptPath: 'C:\\AI-Stro\\local-verify-entry.js',
      workspaceRoot: 'C:\\work',
      estopFilePath: 'C:\\data\\estop.flag',
    };
    const state: McpToolboxState = {
      version: 1,
      enabled: { fetch: true, github: true, [LOCAL_VERIFY_SERVER_ID]: true },
      customServers: [],
      roleBindings: {
        p1: {
          'role-1': ['fetch', 'github', 'memory'],
          'role-2': [LOCAL_VERIFY_SERVER_ID],
        },
      },
    };
    const statuses = computeRoleMcpStatuses({
      estop: false,
      state,
      env: { PERPLEXITY_API_KEY: SECRET },
      projectId: 'p1',
      localVerify,
    });
    expect(statuses.p1?.['role-1']).toEqual({
      active: ['fetch'],
      skipped: [
        { serverId: 'github', reason: 'missing-env', envKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'] },
        { serverId: 'memory', reason: 'disabled' },
      ],
    });
    expect(statuses.p1?.['role-2']).toEqual({
      active: [LOCAL_VERIFY_SERVER_ID],
      skipped: [],
    });

    const view = buildMcpToolboxView({
      estop: false,
      state,
      env: { PERPLEXITY_API_KEY: SECRET },
      projectId: 'p1',
      localVerify,
    });
    expect(view.servers).toHaveLength(9);
    expect(view.roleStatuses).toEqual(statuses);
    expect(view.servers.find((s) => s.id === 'fetch')?.free).toBe(true);
    expect(JSON.stringify(view)).not.toContain(SECRET);
  });
});

describe('REQ-2: 6-AI 전원 MCP 주입 + Codex 앱 창 한정 ai_stro_desktop 통합', () => {
  const adapter = (executableName: string) => ({
    executableName,
    probeVersion: async () => ({ version: '1.0.0', exitCode: 0 }),
  });
  const adapters = new Map<CliId, ReturnType<typeof adapter>>([
    ['claude', adapter('claude.exe')],
    ['codex', adapter('codex.cmd')],
    ['agy', adapter('agy.exe')],
    ['copilot', adapter('copilot.cmd')],
  ]);

  const DESKTOP_SPEC = {
    name: DESKTOP_SERVER_NAME,
    command: 'C:\\AI-Stro\\AI-Stro.exe',
    args: ['C:\\AI-Stro\\computer-use\\mcp-entry.js'],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      [ESTOP_ENV]: 'C:\\data\\estop.flag',
      [LEASE_ENV]: 'C:\\data\\control-lease.json',
      [LEASE_SESSION_ENV]: 'sess-codex-1',
    },
  };

  const ROLE_SERVERS = {
    fetch: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-fetch'] },
    context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
  };

  it('6-AI(claude · deepseek · agy · grok · copilot · codex) 모두 부서 MCP를 주입받는다', async () => {
    const prepareCalls: { computerUse: boolean; roleKey: string }[] = [];
    const factory = createProtocolDriverFactory({
      adapters: adapters as never,
      resolveExecutable: (name) => `C:\\bin\\${name}`,
      env: { Path: 'C:\\Windows', DEEPSEEK_API_KEY: 'sk-fixture-key' },
      homeDir: 'C:\\home',
      platform: 'win32',
      deepseekProfileDir: 'C:\\data\\deepseek-profile',
      grokProfileDir: 'C:\\data\\grok-profile',
      resolveComputerUse: () => true,
      computerUseMcpServer: () => DESKTOP_SPEC,
      resolveRoleMcpServers: () => ROLE_SERVERS,
      prepareRoleMcpConfig: (input) => {
        prepareCalls.push({ computerUse: input.computerUse, roleKey: input.roleKey });
        return `C:\\data\\mcp-configs\\${input.roleKey}-${input.computerUse ? 'cu' : 'nocu'}.json`;
      },
    });

    const ctx = { projectId: 'p1', roleKey: 'role-1', workspaceRoot: 'C:\\ws' };

    // 1. claude: computerUse=true + prepareRoleMcpConfig
    const claudeDrv = factory('claude', ctx) as unknown as {
      deps: { computerUse?: { enabled: boolean; prepareMcpConfig?: () => Promise<string | null> } };
    };
    expect(claudeDrv.deps.computerUse?.enabled).toBe(true);
    expect(await claudeDrv.deps.computerUse?.prepareMcpConfig?.()).toBe('C:\\data\\mcp-configs\\role-1-cu.json');

    // 2. deepseek: computerUse=false 유지 + 부서 MCP는 prepareMcpConfig로 주입!
    const dsDrv = factory('deepseek', ctx) as unknown as {
      deps: { computerUse?: { enabled: boolean; prepareMcpConfig?: () => Promise<string | null> } };
    };
    expect(dsDrv.deps.computerUse?.enabled).toBe(false);
    expect(await dsDrv.deps.computerUse?.prepareMcpConfig?.()).toBe('C:\\data\\mcp-configs\\role-1-nocu.json');
    expect(prepareCalls).toEqual([
      { computerUse: true, roleKey: 'role-1' },
      { computerUse: false, roleKey: 'role-1' },
    ]);

    // 3~5. agy · grok · copilot (ACP 3-AI): 부서 MCP + ai_stro_desktop 병합
    for (const cli of ['agy', 'grok', 'copilot'] as const) {
      const drv = factory(cli, ctx) as unknown as {
        deps: { mcpServers?: readonly { name: string; command: string; args: readonly string[] }[] };
      };
      const names = (drv.deps.mcpServers ?? []).map((s) => s.name).sort();
      expect(names, cli).toEqual([DESKTOP_SERVER_NAME, 'context7', 'fetch'].sort());
    }

    // 6. codex: 부서 MCP + 앱 창 한정 ai_stro_desktop 주입, features.computer_use=true 완전 제거!
    const codexDrv = factory('codex', ctx) as CodexAppServerDriver;
    const spec: ProtocolLaunchSpec = codexDrv.launchSpec({
      sessionId: 'sess-codex-1',
      role: 'Body',
      cwd: 'C:\\ws',
      selection: null,
      permissionMode: 'ask',
      resume: null,
    });
    expect(spec.args.join(' ')).not.toContain('features.computer_use=true');
    expect(spec.args).toContain('features.computer_use=false');
    expect(spec.args).toContain(`mcp_servers."fetch".command="npx"`);
    expect(spec.args).toContain(`mcp_servers."fetch".args=["-y","@modelcontextprotocol/server-fetch"]`);
    expect(spec.args).toContain(`mcp_servers.${JSON.stringify(DESKTOP_SERVER_NAME)}.command=${JSON.stringify(DESKTOP_SPEC.command)}`);
    expect(spec.args).toContain(`mcp_servers.${JSON.stringify(DESKTOP_SERVER_NAME)}.env.${ESTOP_ENV}=${JSON.stringify(DESKTOP_SPEC.env[ESTOP_ENV])}`);
    expect(spec.args).toContain(`mcp_servers.${JSON.stringify(DESKTOP_SERVER_NAME)}.env.${LEASE_ENV}=${JSON.stringify(DESKTOP_SPEC.env[LEASE_ENV])}`);
    expect(spec.args).toContain(`mcp_servers.${JSON.stringify(DESKTOP_SERVER_NAME)}.env.${LEASE_SESSION_ENV}="sess-codex-1"`);
  });

  it('CodexAppServerDriver: computerUse=true여도 features.computer_use=true를 절대 생성하지 않는다', () => {
    const driver = new CodexAppServerDriver({
      command: 'C:\\bin\\codex.cmd',
      probeVersion: async () => 'codex-cli 0.172.0',
      computerUse: true,
      platform: 'win32',
    });
    const spec = driver.launchSpec({
      sessionId: 's1',
      role: 'Body',
      cwd: 'C:\\ws',
      selection: null,
      permissionMode: 'ask',
      resume: null,
    });
    expect(spec.args).not.toContain('features.computer_use=true');
    expect(spec.args).toContain('app-server');
  });
});

describe('REQ-3: Computer Use P0 닭·달걀 데드락 메인 근본 수정', () => {
  it('computerUseLeaseDenial: 미허가(ENOENT / granted=false)와 타 세션 점유/손상을 명확히 분리한다(fail-closed 유지)', async () => {
    const dir = await makeTempDir('cu-lease-');
    const leasePath = path.join(dir, 'control-lease.json');

    // 1. ENOENT → 미허가 메시지
    expect(await computerUseLeaseDenial(leasePath, 's1')).toBe(LEASE_NOT_GRANTED_MESSAGE);

    // 2. 같은 세션 락 보유, 아직 허가 전(granted: false) → 미허가 메시지 (fail-closed!)
    await writeFile(leasePath, JSON.stringify({
      sessionId: 's1', projectId: 'p1', cli: 'claude', updatedAt: '2026-12-20T00:00:00.000Z', granted: false,
    }), 'utf8');
    expect(await computerUseLeaseDenial(leasePath, 's1')).toBe(LEASE_NOT_GRANTED_MESSAGE);

    // 3. 다른 세션 점유 → 타 세션 점유 메시지
    expect(await computerUseLeaseDenial(leasePath, 's2')).toBe(LEASE_HELD_MESSAGE);

    // 4. 같은 세션 + granted: true → 통과(null)
    await writeFile(leasePath, JSON.stringify({
      sessionId: 's1', projectId: 'p1', cli: 'claude', updatedAt: '2026-12-20T00:00:00.000Z', granted: true,
    }), 'utf8');
    expect(await computerUseLeaseDenial(leasePath, 's1')).toBeNull();

    // 5. 손상 JSON → 타 세션/손상 메시지 (fail-closed)
    await writeFile(leasePath, '{corrupt', 'utf8');
    expect(await computerUseLeaseDenial(leasePath, 's1')).toBe(LEASE_HELD_MESSAGE);
  });

  it('ChatService: desktop_* tool.started / approval.requested 감지 시 tryAcquireLock 자동 호출로 배너가 활성화된다', async () => {
    const listeners: ((event: NormalizedChatEvent) => void)[] = [];
    const emit = (event: NormalizedChatEvent) => {
      for (const fn of listeners) fn(event);
    };

    const fakeDriver: ProtocolSessionDriver = {
      cli: 'claude',
      engine: 'claude-stream-json',
      capabilities: DRIVER_CAPABILITIES['claude-stream-json'],
      supportedVersions: '>=1.0.0',
      launchSpec: () => ({ engine: 'claude-stream-json', command: 'claude', args: [], cwd: 'C:\\ws', env: {}, stdio: 'pipe' }),
      start: async () => ({ providerSessionId: null, resumed: false, model: 'claude-sonnet-4-6', effort: 'medium' }),
      loadHistory: async () => [],
      sendTurn: async () => ({ accepted: true, turnId: 't1' }),
      interrupt: async () => undefined,
      decideApproval: async () => true,
      setModel: async () => true,
      setPermissionMode: async () => true,
      close: async () => undefined,
      onEvent: (fn) => {
        listeners.push(fn);
        return () => {
          const idx = listeners.indexOf(fn);
          if (idx >= 0) listeners.splice(idx, 1);
        };
      },
    };

    const guard = createComputerUseControlGuard({ isEstopActive: () => false });
    const service = new ChatService({
      store: {
        readPage: async () => ({ items: [], hasMore: false }),
        getSession: async () => null,
        upsertSession: async (row) => ({
          ...row,
          providerSessionId: row.providerSessionId ?? null,
          model: row.model ?? null,
          effort: row.effort ?? null,
          kickoffSent: row.kickoffSent ?? false,
          engine: 'claude-stream-json', historyFile: '', itemCount: 0,
          createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
        }),
        appendItem: async () => undefined,
        resetSessionForNewChat: async () => undefined,
        markKickoffSent: async () => undefined,
        flush: async () => undefined,
        clearProviderRef: async () => undefined,
      },
      push: () => undefined,
      getProject: async () => ({ dirPath: 'C:\\ws', isNew: false }),
      createDriver: () => fakeDriver,
      terminal: { create: () => { throw new Error('unused'); }, get: () => undefined, kill: async () => undefined },
      homeDir: 'C:\\home',
      computerUseGuard: guard,
    });

    const opened = await service.open({
      projectId: 'p1',
      roleKey: 'role-1',
      cli: 'claude',
      role: 'Body',
      selection: null,
      resumeMode: 'auto',
      start: true,
    });
    expect(opened.sessionId).toBeTruthy();
    const sessionId = opened.sessionId!;
    expect(guard.getState().active).toBe(false);

    // tool.started with mcp__ai_stro_desktop__desktop_screenshot → tryAcquireLock 자동 호출!
    emit({
      type: 'tool.started',
      sessionId,
      seq: 1,
      at: '2026-12-20T00:00:00.000Z',
      turnId: 't1',
      toolCallId: 'tc-1',
      kind: 'mcp',
      name: 'mcp__ai_stro_desktop__desktop_screenshot',
      title: 'desktop_screenshot',
      input: '{}',
      paths: [],
      parentToolCallId: null,
      subagentLabel: null,
    });

    expect(guard.getState().active).toBe(true);
    expect(guard.getState().holder).toMatchObject({
      sessionId,
      projectId: 'p1',
      roleKey: 'role-1',
      cli: 'claude',
      lastTool: 'desktop_screenshot',
    });

    // approval.requested with desktop_click → lastTool 자동 갱신!
    emit({
      type: 'approval.requested',
      sessionId,
      seq: 2,
      at: '2026-12-20T00:00:01.000Z',
      turnId: 't1',
      approvalId: 'ap-1',
      toolCallId: 'tc-2',
      toolName: 'mcp__ai_stro_desktop__desktop_click',
      kind: 'tool',
      title: 'desktop_click',
      detail: 'click (100, 100)',
      changes: [],
      allowed: ['allow-once', 'deny'],
      gateRules: ['G-03'],
    });
    expect(guard.getState().holder?.lastTool).toBe('desktop_click');

    // turn.completed → 자동 해제
    emit({
      type: 'turn.completed',
      sessionId,
      seq: 3,
      at: '2026-12-20T00:00:02.000Z',
      turnId: 't1',
      stopReason: 'end_turn',
      usage: null,
    });
    expect(guard.getState().active).toBe(false);
    expect(guard.getState().holder).toBeNull();
  });
});
