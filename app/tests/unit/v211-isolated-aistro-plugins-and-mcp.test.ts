import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import { CodexAppServerDriver } from '../../src/main/protocol/drivers/codex-app-server';
import { CopilotAcpDriver } from '../../src/main/protocol/drivers/copilot-acp';
import { GrokAcpDriver } from '../../src/main/protocol/drivers/grok-acp';
import { createHarness, startDriver, startRequest } from './protocol/claude/harness';
import { createAgyHarness, requests, sendTurn, startAgy, startRequest as agyRequest } from './protocol/agy/harness';

describe('AI-Stro CLI 설정 격리', () => {
  it('Claude는 별도 MCP 설정 없이도 격리 플래그를 쓰고 120초를 기다린다', () => {
    const { driver } = createHarness({ timeouts: undefined });
    const args = driver.launchSpec(startRequest()).args;
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('project,local');
    expect(args).not.toContain('--mcp-config');
    expect(driver).toHaveProperty('timeouts.handshakeMs', 120_000);
    expect(createHarness({ isolateClientSettings: false }).driver.launchSpec(startRequest()).args)
      .not.toContain('--strict-mcp-config');
  });

  it('Claude는 유효한 플러그인 경로를 중복 없이 MCP 설정보다 먼저 전달한다', async () => {
    const pluginDir = tmpdir();
    const missingDir = path.join(pluginDir, 'ai-stro-missing-plugin-task-560');
    expect(existsSync(missingDir)).toBe(false);
    const h = createHarness({
      platform: process.platform,
      pluginDirs: [pluginDir, pluginDir, missingDir],
      computerUse: { enabled: false, prepareMcpConfig: async () => path.join(pluginDir, 'mcp.json') },
    });
    await startDriver(h, startRequest({ cwd: pluginDir }));
    const args = h.calls[0]!.args;
    expect(args.filter((arg) => arg === '--plugin-dir')).toHaveLength(1);
    expect(args[args.indexOf('--plugin-dir') + 1]).toBe(pluginDir);
    expect(args.indexOf('--plugin-dir')).toBeLessThan(args.indexOf('--mcp-config'));
    expect(args.indexOf('--strict-mcp-config')).toBeLessThan(args.indexOf('--mcp-config'));
    expect(args.indexOf('--setting-sources')).toBeLessThan(args.indexOf('--mcp-config'));
    expect(args).not.toContain(missingDir);
  });

  it.each(['-flag', 'relative', 'C:\\plugins\\bad\u0001name'])('Claude가 위험한 플러그인 경로 %j를 거부한다', (pluginDir) => {
    const { driver } = createHarness({ pluginDirs: [pluginDir] });
    expect(() => driver.launchSpec(startRequest())).toThrow(/플러그인.*경로/);
  });

  it('Claude는 유효한 플러그인 디렉터리를 32개까지만 전달한다', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ai-stro-plugin-test-'));
    try {
      const pluginDirs = Array.from({ length: 33 }, (_, index) => path.join(root, String(index)));
      pluginDirs.forEach((dir) => mkdirSync(dir));
      const { driver } = createHarness({ platform: process.platform, pluginDirs });
      const args = driver.launchSpec(startRequest({ cwd: root })).args;
      expect(args.filter((arg) => arg === '--plugin-dir')).toHaveLength(32);
      expect(args).not.toContain(pluginDirs[32]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it('팩토리는 Claude 플러그인을 세션 컨텍스트로 조회한다', () => {
    const context = { projectId: 'p1', roleKey: 'Head', workspaceRoot: tmpdir() };
    const factory = createProtocolDriverFactory({
      adapters: new Map([['claude', { executableName: 'claude', probeVersion: async () => ({ version: null, exitCode: 0 }) }]]),
      resolveExecutable: () => path.join(tmpdir(), 'claude.exe'),
      env: {},
      homeDir: tmpdir(),
      platform: process.platform,
      resolvePluginDirs: (cli, received) => cli === 'claude' && received === context ? [tmpdir()] : [],
    });
    const args = factory('claude', context).launchSpec(startRequest({ cwd: tmpdir() })).args;
    expect(args[args.indexOf('--plugin-dir') + 1]).toBe(tmpdir());
  });

  it('Copilot의 내장 MCP를 끄고 ACP에는 지정한 앱 MCP만 전달한다', () => {
    const server = { name: 'only_app', command: 'node', args: [] };
    const driver = new CopilotAcpDriver({
      command: 'copilot.exe', probeVersion: async () => null, platform: 'win32', mcpServers: [server],
    });
    expect(driver.launchSpec(startRequest()).args).toContain('--disable-builtin-mcps');
    expect(driver['mcpServersForSession']()).toEqual([{ ...server, env: [] }]);
  });

  it('Codex는 설치 플러그인을 끄고 앱 MCP의 실행 인자를 유지한다', () => {
    const driver = new CodexAppServerDriver({
      command: 'codex.cmd',
      probeVersion: async () => null,
      mcpServers: { only_app: { command: 'node', args: ['app.js'] } },
    });
    const args = driver.launchSpec(startRequest({ cwd: tmpdir() })).args;
    expect(args).toContain('features.plugins=false');
    expect(args).toContain('mcp_servers."only_app".command="node"');
    expect(args).toContain('mcp_servers."only_app".args=["app.js"]');
  });

  it('Grok은 기존 격리 프로필을 사용하고 명시된 앱 MCP만 직렬화한다', () => {
    const profileDir = path.join(tmpdir(), 'grok-profile');
    const driver = new GrokAcpDriver({
      command: 'grok.exe',
      profileDir,
      probeVersion: async () => null,
      mcpServers: [{ name: 'only_app', command: 'node', args: [] }],
    });
    expect(driver.launchSpec(startRequest({ cwd: tmpdir() })).env.GROK_HOME).toBe(profileDir);
    expect(driver['mcpServersForSession']()).toEqual([{ name: 'only_app', command: 'node', args: [], env: [] }]);
  });

  it.each([{ servers: [] }, { servers: [{ name: 'only_app', command: 'node', args: [] }] }])('AGY 새 세션에는 앱 MCP만 보낸다 ($servers)', async ({ servers }) => {
    const h = createAgyHarness({ mcpServers: servers });
    await startAgy(h, agyRequest());
    await sendTurn(h);
    expect(requests(h.child, 'session/new')[0]?.['params']).toMatchObject({
      mcpServers: servers.map((server) => ({ ...server, env: [] })),
    });
    h.child.exit(0);
  });
});
