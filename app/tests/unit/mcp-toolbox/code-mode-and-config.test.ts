/**
 * TASK-283 REQ-3: Claude Code Mode env + 부서별 `--mcp-config` 병합기.
 * 비밀 env 원문은 단언 메시지에도 넣지 않고, 고정 토큰이 직렬화 결과에 0바이트인지로만 검사한다.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { DriverStartRequest, ProtocolLaunchSpec } from '../../../contracts/protocol-engine';
import { CLAUDE_CODE_MODE_ENV, createProtocolDriverFactory } from '../../../src/main/chat/driver-factory';
import {
  MCP_CONFIGS_DIR_NAME, roleMcpConfigHash, writeMergedClaudeMcpConfig,
} from '../../../src/main/mcp-toolbox/claude-config';
import {
  emptyMcpToolboxState,
  LOCAL_VERIFY_ESTOP_ENV,
  LOCAL_VERIFY_SERVER_ID,
  LOCAL_VERIFY_WORKSPACE_ENV,
  type BuildRoleMcpServersInput,
  type LocalVerifyLaunch,
  type McpToolboxState,
} from '../../../src/main/mcp-toolbox/types';

const SECRET = 'leak-token-9f3c2a1b-do-not-emit';
const dirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function leak(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text.includes(SECRET)).toBe(false);
  expect(Buffer.byteLength(SECRET) > 0).toBe(true);
}

const LAUNCH: LocalVerifyLaunch = {
  execPath: 'C:\\AI-Stro\\AI-Stro.exe',
  entryScriptPath: 'C:\\AI-Stro\\local-verify-entry.js',
  workspaceRoot: 'C:\\work\\project',
  estopFilePath: 'C:\\Users\\dev\\AppData\\Roaming\\AI-Stro\\estop.flag',
};

const DESKTOP = {
  execPath: 'C:\\AI-Stro\\AI-Stro.exe',
  entryScriptPath: 'C:\\AI-Stro\\computer-use\\mcp-entry.js',
  estopFilePath: 'C:\\Users\\dev\\AppData\\Roaming\\AI-Stro\\computer-use\\estop.flag',
};

function boundLocalVerify(): McpToolboxState {
  return {
    version: 1,
    enabled: { [LOCAL_VERIFY_SERVER_ID]: true },
    customServers: [],
    roleBindings: { p1: { security: [LOCAL_VERIFY_SERVER_ID] } },
  };
}

function mergeInput(over: Partial<BuildRoleMcpServersInput> & {
  readonly userDataDir: string;
  readonly computerUse: boolean;
  readonly desktopMcpEntry?: typeof DESKTOP;
}) {
  return {
    estop: false,
    projectId: 'p1',
    roleKey: 'security',
    state: emptyMcpToolboxState(),
    env: { PERPLEXITY_API_KEY: SECRET },
    localVerify: LAUNCH,
    ...over,
  };
}

const request: DriverStartRequest = {
  sessionId: 's1', role: 'Body', cwd: 'C:\\ws', selection: null, permissionMode: 'ask', resume: null,
};

const adapter = (executableName: string) => ({
  executableName, probeVersion: async () => ({ version: '1.0.0', exitCode: 0 }),
});
const adapters = new Map<CliId, ReturnType<typeof adapter>>([
  ['claude', adapter('claude.exe')],
  ['codex', adapter('codex.cmd')],
  ['agy', adapter('agy.exe')],
  ['copilot', adapter('copilot.cmd')],
]);

function makeFactory(over: {
  readonly env?: Record<string, string | undefined>;
  readonly resolveClaudeCodeMode?: () => boolean;
  readonly resolveComputerUse?: (cli: 'claude' | 'codex' | 'agy' | 'copilot' | 'grok') => boolean;
  readonly isEstopActive?: () => boolean;
  readonly prepareClaudeDesktopMcp?: () => Promise<string>;
  readonly prepareRoleMcpConfig?: (input: {
    readonly projectId: string;
    readonly roleKey: string;
    readonly workspaceRoot: string;
    readonly computerUse: boolean;
  }) => string | null;
} = {}) {
  return createProtocolDriverFactory({
    adapters: adapters as never,
    resolveExecutable: (name) => `C:\\bin\\${name}`,
    env: {
      Path: 'C:\\Windows',
      DEEPSEEK_API_KEY: 'sk-fixture-not-a-secret',
      [CLAUDE_CODE_MODE_ENV]: '1',
      ...over.env,
    },
    homeDir: 'C:\\home',
    platform: 'win32',
    deepseekProfileDir: 'C:\\data\\deepseek-profile',
    resolveClaudeCodeMode: over.resolveClaudeCodeMode,
    resolveComputerUse: over.resolveComputerUse,
    isEstopActive: over.isEstopActive,
    prepareClaudeDesktopMcp: over.prepareClaudeDesktopMcp,
    prepareRoleMcpConfig: over.prepareRoleMcpConfig,
  });
}

function launchEnv(cli: 'claude' | 'deepseek' | 'codex' | 'agy' | 'copilot', over?: Parameters<typeof makeFactory>[0]): Record<string, string> {
  const driver = makeFactory(over)(cli) as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec };
  return driver.launchSpec(request).env;
}

function folded(env: Record<string, string>, name: string): string | undefined {
  const target = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === target) return value;
  }
  return undefined;
}

describe('REQ-1: resolveClaudeCodeMode → Claude 자식 env, DeepSeek·타 CLI 미주입', () => {
  it('true면 claude 자식에 CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 을 넣는다', () => {
    const env = launchEnv('claude', { resolveClaudeCodeMode: () => true });
    expect(folded(env, CLAUDE_CODE_MODE_ENV)).toBe('1');
  });

  it('false이면 부모 env에 1이 있어도 제거한다', () => {
    const env = launchEnv('claude', {
      env: { Path: 'C:\\Windows', DEEPSEEK_API_KEY: 'sk-fixture-not-a-secret', [CLAUDE_CODE_MODE_ENV]: '1' },
      resolveClaudeCodeMode: () => false,
    });
    expect(folded(env, CLAUDE_CODE_MODE_ENV)).toBeUndefined();
  });

  it('미주입이면 부모 env에 1이 있어도 제거한다', () => {
    const env = launchEnv('claude');
    expect(folded(env, CLAUDE_CODE_MODE_ENV)).toBeUndefined();
  });

  it('deepseek은 resolveClaudeCodeMode가 true여도 주입하지 않는다(같은 ClaudeStreamJsonDriver)', () => {
    const env = launchEnv('deepseek', { resolveClaudeCodeMode: () => true });
    expect(folded(env, CLAUDE_CODE_MODE_ENV)).toBeUndefined();
  });

  it('codex·agy·copilot에도 주입하지 않고 부모 값을 제거한다', () => {
    for (const cli of ['codex', 'agy', 'copilot'] as const) {
      expect(folded(launchEnv(cli, { resolveClaudeCodeMode: () => true }), CLAUDE_CODE_MODE_ENV), cli).toBeUndefined();
    }
  });
});

describe('REQ-1: prepareRoleMcpConfig 훅 · 미주입 시 prepareClaudeDesktopMcp 보존', () => {
  type WithDeps = { deps: { computerUse?: { enabled: boolean; prepareMcpConfig?: () => Promise<string | null> } } };

  it('훅이 비어 있지 않은 경로를 주면 Claude --mcp-config 준비 함수로 쓴다', async () => {
    const mcpPath = 'C:\\data\\userData\\mcp-configs\\role-abcd1234abcd1234.json';
    const seen: { computerUse: boolean }[] = [];
    const driver = makeFactory({
      resolveComputerUse: () => true,
      prepareRoleMcpConfig: (input) => {
        seen.push({ computerUse: input.computerUse });
        return mcpPath;
      },
    })('claude') as unknown as WithDeps;
    expect(driver.deps.computerUse?.enabled).toBe(true);
    expect(await driver.deps.computerUse?.prepareMcpConfig?.()).toBe(mcpPath);
    expect(seen).toEqual([{ computerUse: true }]);
  });

  it('훅 미주입이면 Claude 데스크톱 설정 준비를 호출하고 E-STOP에서 차단한다', async () => {
    const mcpPath = 'C:\\data\\userData\\computer-use\\claude-mcp.json';
    const prepare = vi.fn(async () => mcpPath);
    let estop = false;
    const on = makeFactory({
      resolveComputerUse: () => true,
      prepareClaudeDesktopMcp: prepare,
      isEstopActive: () => estop,
    })('claude') as unknown as WithDeps;
    expect(on.deps.computerUse?.enabled).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
    expect(await on.deps.computerUse?.prepareMcpConfig?.()).toBe(mcpPath);
    estop = true;
    expect(await on.deps.computerUse?.prepareMcpConfig?.()).toBeNull();
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});

describe('REQ-2·3: writeMergedClaudeMcpConfig 병합·E-STOP·비밀 0바이트', () => {
  it('바인딩 0개이고 computerUse가 false면 null이고 파일을 만들지 않는다', async () => {
    const userDataDir = await tempDir('mcp-cfg-empty-');
    const result = writeMergedClaudeMcpConfig(mergeInput({ userDataDir, computerUse: false }));
    expect(result).toBeNull();
    await expect(readdir(path.join(userDataDir, MCP_CONFIGS_DIR_NAME))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('local-verify 바인딩 + computerUse true면 두 서버를 병합하고 비밀값 0바이트다', async () => {
    const userDataDir = await tempDir('mcp-cfg-merge-');
    const written = writeMergedClaudeMcpConfig(mergeInput({
      userDataDir,
      computerUse: true,
      desktopMcpEntry: DESKTOP,
      state: boundLocalVerify(),
    }));
    const expected = path.join(userDataDir, MCP_CONFIGS_DIR_NAME, `role-${roleMcpConfigHash('p1', 'security')}.json`);
    expect(written).toBe(expected);
    const raw = await readFile(written!, 'utf8');
    expect(raw.includes(SECRET)).toBe(false);
    const parsed = JSON.parse(raw) as { mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }> };
    expect(Object.keys(parsed.mcpServers).sort()).toEqual(['ai_stro_desktop', LOCAL_VERIFY_SERVER_ID].sort());
    expect(parsed.mcpServers[LOCAL_VERIFY_SERVER_ID]).toEqual({
      command: LAUNCH.execPath,
      args: [LAUNCH.entryScriptPath],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        [LOCAL_VERIFY_ESTOP_ENV]: LAUNCH.estopFilePath,
        [LOCAL_VERIFY_WORKSPACE_ENV]: LAUNCH.workspaceRoot,
      },
    });
    expect(parsed.mcpServers.ai_stro_desktop).toEqual({
      command: DESKTOP.execPath,
      args: [DESKTOP.entryScriptPath],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        AISTRO_COMPUTER_USE_ESTOP_FILE: DESKTOP.estopFilePath,
      },
    });
    leak(parsed);
    expect(createHash('sha256').update(JSON.stringify(['p1', 'security']), 'utf8').digest('hex').slice(0, 16))
      .toBe(roleMcpConfigHash('p1', 'security'));
    const leftover = await readdir(path.join(userDataDir, MCP_CONFIGS_DIR_NAME));
    expect(leftover).toEqual([`role-${roleMcpConfigHash('p1', 'security')}.json`]);
  });

  it('estop true면 외부 MCP를 제외한다(컴퓨터 사용이 꺼져 있으면 파일 없음)', async () => {
    const userDataDir = await tempDir('mcp-cfg-estop-');
    const none = writeMergedClaudeMcpConfig(mergeInput({
      userDataDir,
      computerUse: false,
      estop: true,
      state: boundLocalVerify(),
    }));
    expect(none).toBeNull();

    const desktopOnly = writeMergedClaudeMcpConfig(mergeInput({
      userDataDir,
      computerUse: true,
      desktopMcpEntry: DESKTOP,
      estop: true,
      state: boundLocalVerify(),
    }));
    expect(desktopOnly).not.toBeNull();
    const parsed = JSON.parse(await readFile(desktopOnly!, 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(parsed.mcpServers[LOCAL_VERIFY_SERVER_ID]).toBeUndefined();
    expect(parsed.mcpServers.ai_stro_desktop).toBeTruthy();
    expect(JSON.stringify(parsed).includes(SECRET)).toBe(false);
    leak(parsed);
  });
});
