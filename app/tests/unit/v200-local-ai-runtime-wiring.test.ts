import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../contracts/cli-adapter';
import type { LocalAiSettings } from '../../contracts/ipc-channels';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import { buildLocalAiHelperMcpServer } from '../../src/main/local-ai';

const settings: LocalAiSettings = {
  enabled: true,
  provider: 'ollama',
  baseUrl: 'http://LOCALHOST:11434',
  model: ' qwen ',
  headAllowed: true,
  bodyHelperEnabled: true,
};
const input = {
  role: 'Body' as const,
  settings,
  workspaceRoot: process.cwd(),
  nodeExecutable: process.execPath,
  mcpEntryPath: 'mcp-entry.js',
};
const name = 'ai_stro_local_ai_helper';
const helper = {
  name,
  command: process.execPath,
  args: ['mcp-entry.js'],
  env: {
    ELECTRON_RUN_AS_NODE: '1',
    AISTRO_LOCAL_AI_WORKSPACE: process.cwd(),
    AISTRO_LOCAL_AI_ENDPOINT: 'http://localhost:11434/',
    AISTRO_LOCAL_AI_MODEL: 'qwen',
    AISTRO_LOCAL_AI_KIND: 'ollama',
  },
};
const { name: helperName, ...helperLaunch } = helper;
const desktop = { name: 'ai_stro_desktop', command: 'desktop', args: [] };
const roleServer = { command: 'department', args: [] };
const adapters = new Map<CliId, { executableName: string; probeVersion: () => Promise<never> }>(
  (['claude', 'codex', 'agy', 'copilot'] as const).map(cli => [cli, {
    executableName: cli,
    probeVersion: async () => { throw new Error('이 테스트에서는 CLI를 실행하지 않습니다.'); },
  }]),
);
const deps = {
  adapters,
  resolveExecutable: (cli: string) => cli,
  env: { DEEPSEEK_API_KEY: 'fixture' },
  homeDir: tmpdir(),
  platform: process.platform,
  grokProfileDir: path.join(tmpdir(), 'grok-profile'),
  deepseekProfileDir: path.join(tmpdir(), 'deepseek-profile'),
};

describe('로컬 AI MCP 스펙', () => {
  it('Body 스펙에 정규화한 URL과 모델을 전달한다', () => {
    expect(buildLocalAiHelperMcpServer(input)).toEqual(helper);
  });

  it.each([
    { role: 'Head' as const },
    { estopActive: true },
    { settings: { ...settings, bodyHelperEnabled: false } },
    { settings: { ...settings, enabled: false } },
    { settings: { ...settings, baseUrl: 'http://example.com' } },
    { settings: { ...settings, model: ' ' } },
    { workspaceRoot: ' ' },
  ])('설치 조건을 충족하지 않으면 차단한다 (%j)', overrides => {
    expect(buildLocalAiHelperMcpServer({ ...input, ...overrides })).toBeNull();
  });
});

describe('드라이버 팩터리의 로컬 AI MCP 병합', () => {
  it.each(['codex', 'agy', 'grok', 'copilot'] as const)('%s의 Body 설정에만 추가한다', cli => {
    const resolveHelper = vi.fn(() => helper);
    const factory = createProtocolDriverFactory({
      ...deps,
      localAiHelperMcpServer: resolveHelper,
      resolveComputerUse: () => true,
      computerUseMcpServer: () => desktop,
      resolveRoleMcpServers: () => ({ department: roleServer }),
    });
    for (const role of ['Head', 'Body'] as const) {
      const driver = factory(cli, { role }) as unknown as {
        deps: { mcpServers: unknown };
      };
      const servers = driver.deps.mcpServers;
      if (cli === 'codex') {
        expect(servers).toEqual({
          department: roleServer,
          ai_stro_desktop: { command: desktop.command, args: [] },
          ...(role === 'Body' ? { [helperName]: helperLaunch } : {}),
        });
      } else {
        expect(servers).toEqual([
          { name: 'department', ...roleServer },
          desktop,
          ...(role === 'Body' ? [helper] : []),
        ]);
      }
    }
    expect(resolveHelper.mock.calls).toEqual([[{ role: 'Body' }]]);
  });

  it.each(['claude', 'deepseek'] as const)('%s의 기존 설정을 보존하고 실행 직전 E-STOP을 확인한다', async cli => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aistro-wiring-test-'));
    try {
      const baseConfig = path.join(dir, 'base.json');
      const mcpServers = { department: roleServer, ai_stro_desktop: { command: desktop.command, args: [] } };
      writeFileSync(baseConfig, JSON.stringify({ mcpServers: { ...mcpServers, [name]: roleServer } }));
      let stopped = false;
      const resolveHelper = vi.fn(() => helper);
      const factory = createProtocolDriverFactory({
        ...deps,
        isEstopActive: () => stopped,
        localAiHelperMcpServer: resolveHelper,
        prepareRoleMcpConfig: () => baseConfig,
      });
      type DriverWithMcpConfig = {
        deps: { computerUse: { prepareMcpConfig: () => Promise<string | null> } };
      };
      const head = factory(cli, { role: 'Head' }) as unknown as DriverWithMcpConfig;
      expect(await head.deps.computerUse.prepareMcpConfig()).toBe(baseConfig);
      expect(resolveHelper).not.toHaveBeenCalled();
      const body = factory(cli, { role: 'Body' }) as unknown as DriverWithMcpConfig;
      const config = await body.deps.computerUse.prepareMcpConfig();
      if (config === null) throw new Error('Body MCP 설정 파일이 생성되지 않았습니다.');
      expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ mcpServers: { ...mcpServers, [name]: helperLaunch } });
      expect(JSON.parse(readFileSync(baseConfig, 'utf8')).mcpServers[name]).toEqual(roleServer);
      stopped = true;
      expect(await body.deps.computerUse.prepareMcpConfig()).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
