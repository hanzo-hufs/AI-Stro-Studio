/**
 * TASK-185 REQ-1·2(DEC-264 · Q-147): Claude·Codex Computer Use 인자 배선 + E-STOP 표식 파일 동기화.
 * - 드라이버: Claude는 `--no-chrome` / `--chrome` + `--mcp-config <경로>`, Codex는 항상 `app-server -c features.computer_use=false`.
 * - 팩토리: 기본 꺼짐, 딥시크는 항상 꺼짐(claude 실행 파일을 공유해도 데스크톱 MCP 미연결).
 * - app-services: 설정 동기 추적 · 설정 파일 생성 · `chain:estop`/시작/종료 때 표식 파일 반영(실제 `createAppServices`, CLI·워처는 모의).
 */
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AnyCliId, CliId } from '../../../contracts/cli-adapter';
import type { DriverStartRequest, ProtocolLaunchSpec } from '../../../contracts/protocol-engine';
import { PROTOCOL_BASE_ARGS } from '../../../contracts/protocol-engine';
import { createProtocolDriverFactory } from '../../../src/main/chat';
import { watchHub } from '../../../src/main/hub-watcher';
import { createAppServices, type PushFn } from '../../../src/main/ipc/app-services';
import { ProtocolDriverError } from '../../../src/main/protocol/core/errors';
import { CodexAppServerDriver } from '../../../src/main/protocol/drivers/codex-app-server';
import type { CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';
import { createHarness, startDriver, startRequest } from './claude/harness';

vi.mock('../../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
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

const MCP_PATH = 'C:\\data\\userData\\computer-use\\claude-mcp.json';
const CU_FLAGS = ['--chrome', '--no-chrome', '--mcp-config'];

describe('REQ-1 Claude 드라이버: --no-chrome / --chrome / --mcp-config', () => {
  it('computerUse 미지정이면 기존 인자 그대로다(--chrome·--no-chrome·--mcp-config 없음)', () => {
    const { driver } = createHarness();
    const args = driver.launchSpec(startRequest()).args;
    for (const flag of CU_FLAGS) expect(args).not.toContain(flag);
    expect(args.slice(0, PROTOCOL_BASE_ARGS['claude-stream-json'].length)).toEqual([...PROTOCOL_BASE_ARGS['claude-stream-json']]);
  });

  it('enabled:false면 --no-chrome을 유지하고, prepareMcpConfig가 null이면 --mcp-config를 붙이지 않으며 경로를 주면 단독 부착한다(v1.6.0)', async () => {
    const emptyPrepare = vi.fn(async () => '');
    const hEmpty = createHarness({ computerUse: { enabled: false, prepareMcpConfig: emptyPrepare } });
    await startDriver(hEmpty);
    expect(emptyPrepare).toHaveBeenCalledTimes(1);
    expect(hEmpty.calls[0]?.args).toContain('--no-chrome');
    expect(hEmpty.calls[0]?.args).not.toContain('--chrome');
    expect(hEmpty.calls[0]?.args).not.toContain('--mcp-config');

    const prepare = vi.fn(async () => MCP_PATH);
    const h = createHarness({ computerUse: { enabled: false, prepareMcpConfig: prepare } });
    await startDriver(h);
    expect(prepare).toHaveBeenCalledTimes(1);
    const args = h.calls[0]?.args ?? [];
    expect(args).toContain('--no-chrome');
    expect(args).not.toContain('--chrome');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe(MCP_PATH);
  });

  it('enabled:true + 준비 함수면 시작 직전에 설정 파일을 만들어 --chrome --mcp-config <경로>를 붙인다', async () => {
    const prepare = vi.fn(async () => MCP_PATH);
    const h = createHarness({ computerUse: { enabled: true, prepareMcpConfig: prepare } });
    await startDriver(h);
    expect(prepare).toHaveBeenCalledTimes(1);
    const args = h.calls[0]?.args ?? [];
    expect(args).toContain('--chrome');
    expect(args).not.toContain('--no-chrome');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe(MCP_PATH);
    expect(args.slice(0, PROTOCOL_BASE_ARGS['claude-stream-json'].length)).toEqual([...PROTOCOL_BASE_ARGS['claude-stream-json']]); // 고정 인자 순서 유지
  });

  it('enabled:true인데 준비 함수가 없으면 --chrome만 붙는다', () => {
    const { driver } = createHarness({ computerUse: { enabled: true } });
    const args = driver.launchSpec(startRequest()).args;
    expect(args).toContain('--chrome');
    expect(args).not.toContain('--mcp-config');
  });

  it.each([
    ['빈 문자열', ''],
    ['-로 시작(인자 주입)', '--dangerously-skip-permissions'],
    ['줄바꿈 포함', 'C:\\data\\a.json\n--yolo'],
    ['제어문자 포함', 'C:\\data\\a\u0000.json'],
    ['상대 경로', 'computer-use\\claude-mcp.json'],
  ])('안전하지 않은 설정 경로는 시작을 거부하고 프로세스를 띄우지 않는다: %s', async (_label, bad) => {
    const h = createHarness({ computerUse: { enabled: true, prepareMcpConfig: async () => bad } });
    await expect(h.driver.start(startRequest())).rejects.toBeInstanceOf(ProtocolDriverError);
    expect(h.calls).toEqual([]);
  });

  it('설정 파일을 만들다 실패해도 같은 방식으로 거부한다(제어 기능을 켠 채 다른 구성으로 뜨지 않는다) — 프로세스 0', async () => {
    const h = createHarness({ computerUse: { enabled: true, prepareMcpConfig: async () => { throw new Error('disk full'); } } });
    await expect(h.driver.start(startRequest())).rejects.toThrow(/Computer Use|데스크톱 제어/);
    expect(h.calls).toEqual([]);
    await expect(h.driver.start(startRequest())).rejects.toBeInstanceOf(ProtocolDriverError); // 실패한 드라이버는 재사용하지 않는다
  });
});

describe('REQ-1 Codex 드라이버: app-server 뒤에서 네이티브 Computer Use 차단', () => {
  const make = (computerUse?: boolean) => new CodexAppServerDriver({
    command: 'C:\\tools\\codex.cmd', probeVersion: async () => 'codex-cli 0.172.0', baseEnv: { Path: 'C:\\Windows' }, platform: 'win32',
    ...(computerUse === undefined ? {} : { computerUse }),
  });
  const spec = (driver: CodexAppServerDriver) => driver.launchSpec({ sessionId: 's1', role: 'Body', cwd: 'C:\\ws', selection: null, permissionMode: 'ask', resume: null });

  it('computerUse 미지정 시에도 네이티브 Computer Use를 차단한다', () => {
    expect(spec(make()).args).toEqual(['app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false']);
  });

  it.each([true, false])('computerUse=%s여도 네이티브 Computer Use를 차단한다', (value) => {
    expect(spec(make(value)).args).toEqual(['app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false']);
  });

  it('prefixArgs → app-server → 설정 옵션 순서를 지킨다', () => {
    const driver = new CodexAppServerDriver({
      command: 'node', prefixArgs: ['mock.cjs'], probeVersion: async () => 'codex-cli 0.172.0', baseEnv: {}, platform: 'win32', computerUse: true,
    });
    expect(spec(driver).args).toEqual(['mock.cjs', 'app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false']);
  });
});

describe('REQ-2 driver-factory: 기본 꺼짐 · 딥시크 항상 꺼짐', () => {
  const adapter = (executableName: string) => ({ executableName, probeVersion: async () => ({ version: '1.0.0', exitCode: 0 }) });
  const adapters = new Map<CliId, ReturnType<typeof adapter>>([
    ['claude', adapter('claude.exe')], ['codex', adapter('codex.cmd')], ['agy', adapter('agy.exe')], ['copilot', adapter('copilot.cmd')],
  ]);
  const request: DriverStartRequest = { sessionId: 's1', role: 'Body', cwd: 'C:\\ws', selection: null, permissionMode: 'ask', resume: null };
  const realFactory = async () => (await vi.importActual<typeof import('../../../src/main/chat')>('../../../src/main/chat')).createProtocolDriverFactory;
  const make = async (over: { resolveComputerUse?: (cli: 'claude' | 'codex' | 'agy' | 'copilot' | 'grok') => boolean; prepareClaudeDesktopMcp?: () => Promise<string>; computerUseMcpServer?: () => { name: string; command: string; args: string[] } } = {}) => (await realFactory())({
    adapters: adapters as never, resolveExecutable: name => `C:\\bin\\${name}`, env: { Path: 'C:\\Windows', DEEPSEEK_API_KEY: 'sk-fixture-not-a-secret' },
    homeDir: 'C:\\home', platform: 'win32', deepseekProfileDir: 'C:\\data\\deepseek-profile', ...over,
  });
  const argsOf = async (cli: AnyCliId, over?: Parameters<typeof make>[0]): Promise<readonly string[]> =>
    ((await make(over))(cli) as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec }).launchSpec(request).args;

  it('resolveComputerUse를 주지 않으면 Claude는 --no-chrome, Codex는 features.computer_use=false다', async () => {
    expect(await argsOf('claude')).toContain('--no-chrome');
    expect(await argsOf('claude')).not.toContain('--chrome');
    expect(await argsOf('codex')).toEqual(['app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false']);
  });

  it('Claude와 Codex의 Computer Use 설정을 독립적으로 적용한다', async () => {
    const computerUseMcpServer = () => ({ name: 'ai_stro_desktop', command: 'node', args: ['mcp.js'] });
    const claudeOnly: Parameters<typeof make>[0] = { resolveComputerUse: cli => cli === 'claude', computerUseMcpServer };
    expect(await argsOf('claude', claudeOnly)).toContain('--chrome');
    expect(await argsOf('codex', claudeOnly)).toEqual(['app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false']);
    const codexOnly: Parameters<typeof make>[0] = { resolveComputerUse: cli => cli === 'codex', computerUseMcpServer };
    expect(await argsOf('claude', codexOnly)).toContain('--no-chrome');
    expect(await argsOf('codex', codexOnly)).toEqual([
      'app-server', '-c', 'features.computer_use=false', '-c', 'features.plugins=false',
      '-c', 'mcp_servers."ai_stro_desktop".command="node"',
      '-c', 'mcp_servers."ai_stro_desktop".args=["mcp.js"]',
    ]);
  });

  it('claude를 켜면 준비 함수가 드라이버에 전달되고, 꺼져 있으면 전달되지 않는다', async () => {
    type WithDeps = { deps: { computerUse?: { enabled: boolean; prepareMcpConfig?: () => Promise<string | null> } } };
    const prepare = async () => MCP_PATH;
    const on = (await make({ resolveComputerUse: () => true, prepareClaudeDesktopMcp: prepare }))('claude') as unknown as WithDeps;
    expect(on.deps.computerUse?.enabled).toBe(true);
    expect(await on.deps.computerUse?.prepareMcpConfig?.()).toBe(MCP_PATH);
    const off = (await make({ resolveComputerUse: () => false, prepareClaudeDesktopMcp: prepare }))('claude') as unknown as WithDeps;
    expect(off.deps.computerUse).toEqual({ enabled: false });
  });

  it('딥시크는 claude 실행 파일을 쓰지만 resolveComputerUse가 true여도 항상 --no-chrome이고 데스크톱 MCP를 연결하지 않는다', async () => {
    const args = await argsOf('deepseek', { resolveComputerUse: () => true, prepareClaudeDesktopMcp: async () => MCP_PATH });
    expect(args).toContain('--no-chrome');
    expect(args).not.toContain('--chrome');
    expect(args).not.toContain('--mcp-config');
  });

  it('agy·copilot에는 영향이 없다', async () => {
    for (const cli of ['agy', 'copilot'] as const) {
      const args = await argsOf(cli, { resolveComputerUse: () => true });
      for (const flag of [...CU_FLAGS, 'features.computer_use=true']) expect(args).not.toContain(flag);
    }
  });
});

// ── app-services 배선(실제 createAppServices) ─────────────────────────────────────────

async function setup(prepare?: (userDataDir: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-computer-use-')));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  vi.mocked(watchHub).mockImplementation(() => ({ close: async () => undefined, snapshot: () => ({ archiveClosedRows: [], tasks: [] }), checkContracts: async () => undefined }));
  vi.mocked(createProtocolDriverFactory).mockReset();
  vi.mocked(createProtocolDriverFactory).mockReturnValue(() => { throw new Error('이 시험은 CLI 세션을 시작하지 않습니다.'); });
  const userDataDir = path.join(root, 'profile');
  await mkdir(userDataDir);
  await prepare?.(userDataDir);
  const services = await createAppServices({
    userDataDir, resourcesPath: root, push: vi.fn<PushFn>(), showNotification: vi.fn(), getPreviewHost: () => null,
    pickDirectory: async () => ({ canceled: true, dirPath: null }),
    openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
  });
  const factoryDeps = () => vi.mocked(createProtocolDriverFactory).mock.calls[0]![0];
  const marker = path.join(userDataDir, 'computer-use', 'estop.flag');
  const exists = (file: string) => access(file).then(() => true, () => false);
  return {
    root, userDataDir, services, factoryDeps, marker, exists,
    async close(dispose = true) { if (dispose) await services.dispose(); home.mockRestore(); await rm(root, { recursive: true, force: true }); },
  };
}

describe('REQ-2 app-services: 설정 추적 · 설정 파일 · E-STOP 표식', () => {
  it('기본값은 둘 다 꺼짐이고, settings:global-update로 켜면 다음 세션부터 반영된다', async () => {
    const t = await setup();
    try {
      const deps = t.factoryDeps();
      expect(deps.resolveComputerUse?.('claude')).toBe(false);
      expect(deps.resolveComputerUse?.('codex')).toBe(false);
      const updated = await t.services.handlers.invoke['settings:global-update']({ patch: { computerUse: { claude: true } } });
      expect(updated.ok, updated.error ?? '').toBe(true);
      expect(deps.resolveComputerUse?.('claude')).toBe(true);
      expect(deps.resolveComputerUse?.('codex')).toBe(false);
      await t.services.handlers.invoke['settings:global-update']({ patch: { computerUse: { claude: false, codex: true } } });
      expect(deps.resolveComputerUse?.('claude')).toBe(false);
      expect(deps.resolveComputerUse?.('codex')).toBe(true);
    } finally { await t.close(); }
  });

  it('prepareClaudeDesktopMcp가 userData/computer-use/claude-mcp.json을 원자적으로 만든다(execPath·mcp-entry.js·E-STOP 경로)', async () => {
    const t = await setup();
    try {
      const written = await t.factoryDeps().prepareClaudeDesktopMcp!();
      expect(written).toBe(path.join(t.userDataDir, 'computer-use', 'claude-mcp.json'));
      const config = JSON.parse(await readFile(written, 'utf8')) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
      const server = Object.values(config.mcpServers)[0]!;
      expect(server.command).toBe(process.execPath);
      expect(server.args).toHaveLength(1);
      expect(server.args[0]!.replaceAll('\\', '/')).toMatch(/\/computer-use\/mcp-entry\.js$/);
      expect(server.env['ELECTRON_RUN_AS_NODE']).toBe('1');
      expect(Object.values(server.env)).toContain(t.marker);
    } finally { await t.close(); }
  });

  it('시작 때 E-STOP 표식을 현재 상태(꺼짐)에 맞춘다 — 앞선 비정상 종료가 남긴 표식도 지운다', async () => {
    const t = await setup(async dir => {
      await mkdir(path.join(dir, 'computer-use'), { recursive: true });
      await writeFile(path.join(dir, 'computer-use', 'estop.flag'), '1\n');
    });
    try {
      await vi.waitFor(async () => expect(await t.exists(t.marker)).toBe(false));
      expect(await t.exists(path.dirname(t.marker))).toBe(true); // 폴더가 없으면 MCP는 안전하게 멈춘다 — 폴더는 있어야 한다
    } finally { await t.close(); }
  });

  it('chain:estop 켬 → 표식 파일 생성, 끔 → 삭제(빠르게 연달아 눌러도 마지막 상태로 끝난다)', async () => {
    const t = await setup();
    try {
      t.services.handlers.send['chain:estop']({ active: true });
      await vi.waitFor(async () => expect(await t.exists(t.marker)).toBe(true));
      t.services.handlers.send['chain:estop']({ active: false });
      await vi.waitFor(async () => expect(await t.exists(t.marker)).toBe(false));
      t.services.handlers.send['chain:estop']({ active: true });
      t.services.handlers.send['chain:estop']({ active: false });
      t.services.handlers.send['chain:estop']({ active: true });
      await vi.waitFor(async () => expect(await t.exists(t.marker)).toBe(true));
    } finally { await t.close(); }
  });

  it('앱 정리(dispose) 때는 정지 표식을 남기고, 정리 뒤에 늦게 온 E-STOP 해제는 표식을 지우지 않는다', async () => {
    const t = await setup();
    try {
      await vi.waitFor(async () => expect(await t.exists(path.dirname(t.marker))).toBe(true));
      await t.services.dispose();
      expect(await t.exists(t.marker)).toBe(true);
      t.services.handlers.send['chain:estop']({ active: false });
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(await t.exists(t.marker)).toBe(true);
    } finally { await t.close(false); }
  });
});

describe('구조: 배선 지점', () => {
  const read = (relative: string) => readFileSync(path.resolve(__dirname, '../../../src/main', relative), 'utf8');

  it('app-services는 stopChains에서 표식을 동기화하고, E-STOP 경로·진입 스크립트·설정 파일 쓰기를 연결한다', () => {
    const source = read('ipc/app-services.ts');
    const stopChains = source.slice(source.indexOf('function stopChains('), source.indexOf('async function closeRuntime('));
    expect(stopChains).toMatch(/stopped = next;[\s\S]*syncComputerUseEstop\(next\);/);
    expect(stopChains).toContain('cuGuard.onEstopActivated()');
    expect(source).toContain("path.join(computerUseDir, 'estop.flag')");
    expect(source).toContain("path.resolve(__dirname, '../computer-use/mcp-entry.js')");
    expect(source).toContain('writeClaudeDesktopMcpConfig({');
    expect(source).toContain("from '../computer-use/config'"); // MCP 서버·윈도 백엔드는 메인 번들에 끌어오지 않는다
  });

  it('driver-factory: 딥시크는 Computer Use를 차단하고 Claude와 Codex는 각자 설정을 읽는다', () => {
    const source = read('chat/driver-factory.ts');
    expect(source).toContain('computerUse: { enabled: false, ...(deepseekPrepareMcpConfig');
    expect(source).toContain("deps.resolveComputerUse?.('claude') === true");
    expect(source).toContain("deps.resolveComputerUse?.('codex') === true");
  });

  it('드라이버·팩토리는 computer-use 모듈을 직접 가져오지 않는다(설정 파일 생성은 app-services가 주입)', () => {
    for (const file of ['chat/driver-factory.ts', 'protocol/drivers/claude-stream-json.ts', 'protocol/drivers/codex-app-server.ts']) {
      expect(read(file)).not.toMatch(/from '[^']*computer-use/);
    }
  });
});
