/**
 * TASK-408 (DEC-524): v1.10.0 Wave 3 교차 보안·안정성 감사 결함 보정 B 회귀 TDD.
 * - A1-01/02/04: safety-classifier & approval-triage 죽은 `\b--` 정규식 교체 + `--config-env`/`-c[^\s]`/`--no-index`/`--untracked`/`-o`/`-O` L1 차단
 * - A1-03/05/06: brief-builder STATUS 512 KiB 상한 + fitBrief 작은 maxBytes 음수 슬라이스 방어 + head-snapshot BiDi 이스케이프
 * - F-397-02/03/08: codex-app-server 하이픈 MCP 키 TOML 인용 + features.computer_use=false 상시 주입 + \u2028/\u2029 차단
 * - F-397-04/05: connection-test 자식 env 타 AI 키 차단(OS 필수 + requiredEnv + local-verify만) + spawnError 마스킹·160자 제한
 * - F-397-06: driver-factory E-STOP 활성 시 MCP 맵 이중 격리
 */
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../contracts/cli-adapter';
import type { PersonalPlansConfig } from '../../contracts/ipc-channels';
import { createProtocolDriverFactory } from '../../src/main/chat/driver-factory';
import { triageApproval } from '../../src/main/failover/approval-triage';
import { buildTakeoverBrief, fitBrief } from '../../src/main/failover/brief-builder';
import { sanitizeHeadSnapshot } from '../../src/main/failover/head-snapshot';
import { createSafetyClassifier, type SafetyClassifierRunner } from '../../src/main/failover/safety-classifier';
import {
  emptyMcpToolboxState,
  LOCAL_VERIFY_ESTOP_ENV,
  LOCAL_VERIFY_SERVER_ID,
  LOCAL_VERIFY_WORKSPACE_ENV,
  testMcpServerConnection,
} from '../../src/main/mcp-toolbox';
import type { ChildLike, SpawnLike } from '../../src/main/protocol/core/process-runner';
import { CodexAppServerDriver } from '../../src/main/protocol/drivers/codex-app-server';
import { commandEvent } from './failover/name-splitting-table';

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const WORKSPACE = 'C:\\workspace\\demo';
const ALL_PLANS: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro',
};

function createFakeHandshakeChild(options: { readonly spawnError?: string } = {}): ChildLike {
  const emitter = new EventEmitter();
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const stdinEmitter = new EventEmitter();

  if (options.spawnError !== undefined) {
    queueMicrotask(() => {
      emitter.emit('error', Object.assign(new Error('spawn failed'), { code: options.spawnError }));
    });
  }

  let buffer = '';
  const stdin = {
    destroyed: false,
    on: stdinEmitter.on.bind(stdinEmitter),
    write(chunk: string, cb?: (err?: Error | null) => void): boolean {
      cb?.(null);
      if (options.spawnError !== undefined) return true;
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        const msg = JSON.parse(line) as { id?: number; method?: string };
        if (msg.method === 'initialize' && msg.id === 1) {
          const reply = { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } };
          queueMicrotask(() => stdout.emit('data', Buffer.from(`${JSON.stringify(reply)}\n`, 'utf8')));
        } else if (msg.method === 'tools/list' && msg.id === 2) {
          const reply = { jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'ping' }] } };
          queueMicrotask(() => stdout.emit('data', Buffer.from(`${JSON.stringify(reply)}\n`, 'utf8')));
        }
      }
      return true;
    },
    end() {
      stdin.destroyed = true;
      queueMicrotask(() => {
        emitter.emit('exit', 0, null);
        emitter.emit('close', 0, null);
      });
    },
  };

  return {
    pid: options.spawnError !== undefined ? undefined : 54321,
    stdin,
    stdout: { on: stdout.on.bind(stdout) },
    stderr: { on: stderr.on.bind(stderr) },
    on: emitter.on.bind(emitter),
    kill: () => true,
  };
}

describe('REQ-1 (A1-01~06): failover 보안·안정성 보정', () => {
  it('A1-01/02: 위험 git 옵션(--output, --ext-diff, --no-index, --untracked, -o, -O, --config-env, -c"...")은 L1 캐시를 절대 타지 않는다', async () => {
    const blockedCommands = [
      'git log --output=/tmp/x',
      'git log --ext-diff',
      'git diff --textconv',
      'git diff --no-index a.txt b.txt',
      'git status --untracked',
      'git diff -o/tmp/out.patch',
      'git diff -O/etc/passwd',
      'git log --config-env=core.pager=PAGER',
      'git log -c"core.pager=calc"',
      'git log -ccore.pager=calc',
    ];

    for (const command of blockedCommands) {
      const runner = vi.fn<SafetyClassifierRunner>(async () => '{"verdict":"allow","reason":"test"}');
      const classifier = createSafetyClassifier({ getPlans: () => ALL_PLANS, runner, cacheTtlMs: 60_000 });
      const event = commandEvent(command);

      const first = await classifier.classify({
        event, reasons: ['git-unrecognized-option'], workspaceRoot: WORKSPACE,
        trustedUserPrompt: '의도 1', projectId: 'p-1', sessionScope: 's-1',
      });
      expect(first.cached, `${command} first`).toBe(false);

      // L1이라면 다른 세션/의도에서 캐시 히트가 발생하지만, 차단되었으므로 L2로 빠져 캐시 미스여야 한다.
      const second = await classifier.classify({
        event, reasons: ['git-unrecognized-option'], workspaceRoot: WORKSPACE,
        trustedUserPrompt: '의도 2', projectId: 'p-2', sessionScope: 's-2',
      });
      expect(second.cached, `${command} must not hit L1`).toBe(false);
      expect(runner, `${command} runner calls`).toHaveBeenCalledTimes(2);
    }
  });

  it('A1-01/04: approval-triage도 --output / --ext-diff / --upload-pack 을 1단계 auto로 통과시키지 않는다', () => {
    for (const command of ['git log --output=/tmp/x', 'git log --ext-diff', 'git log --upload-pack=calc']) {
      const res = triageApproval({
        permissionMode: 'proactive',
        workspaceRoot: WORKSPACE,
        isHeadSession: false,
        cli: 'claude',
        event: commandEvent(command),
      });
      expect(res.route, command).not.toBe('auto');
    }
  });

  it('A1-05: fitBrief는 maxBytes가 절삭 마커 길이보다 작아도 음수 슬라이스 없이 안전하게 절삭한다', () => {
    const sample = '가나다라마바사아자차카타파하 ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789';
    for (const limit of [0, 1, 5, 16, 32]) {
      const out = fitBrief(sample, limit);
      expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(limit);
      expect(out).not.toContain('상한에 따라 절삭됨');
    }
  });

  it('A1-03: STATUS.md 읽기 상한이 512 KiB로 완화되어 256~400 KiB 구간의 중간 활성 작업이 보존된다', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-audit408-'));
    tempDirs.push(root);
    const plan = path.join(root, '_ai_hub', '00_plan');
    await mkdir(plan, { recursive: true });
    const midPad = 'a'.repeat(160_000);
    const tailPad = 'b'.repeat(160_000);
    const status = [
      '# 프로젝트 작업 현황판 (STATUS)',
      '- **현황판 리비전:** `rev-408`',
      '- **현재 단계:** **Wave 3 감사 보정**',
      '',
      midPad,
      '',
      '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 | 비고 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
      '| `TASK-408` | `codex` | 중간활성작업 | `발행됨` | `t.md` | `r.md` | |',
      '',
      tailPad,
    ].join('\n');
    expect(Buffer.byteLength(status, 'utf8')).toBeGreaterThan(256 * 1024);
    expect(Buffer.byteLength(status, 'utf8')).toBeLessThan(512 * 1024);

    await Promise.all([
      writeFile(path.join(plan, 'STATUS.md'), status, 'utf8'),
      writeFile(path.join(plan, 'DECISION_LOG.md'), '| `DEC-524` | **결정** | 본문 |\n', 'utf8'),
      writeFile(path.join(plan, 'ROSTER.md'), '| H-01 | Head | gemini | Head | 지휘실 | neon |\n', 'utf8'),
      writeFile(path.join(plan, 'CONTRACTS.md'), '- **등록부 리비전:** `rev-46`\n', 'utf8'),
    ]);

    const brief = await buildTakeoverBrief({
      projectRoot: root,
      originalCli: 'agy',
      actingCli: 'claude',
      originalRoleKey: 'role-0',
      actingRoleKey: 'head-acting:claude',
      recentItems: [],
      appSnapshot: null,
    });
    expect(brief).toContain('TASK-408');
    expect(brief).toContain('중간활성작업');
  });

  it('A1-06: head-snapshot은 이스케이프된 BiDi 제어 문자를 공백으로 정리한다', () => {
    const clean = sanitizeHeadSnapshot({
      updatedAt: '2026-12-20T00:00:00.000Z',
      projectName: 'proj\u202e\u2066test\u200f\u061c',
      activeTasks: [],
      recentCompleted: [],
      openApprovals: 0,
      roles: [],
    });
    expect(clean?.projectName).toBe('proj test');
  });
});

describe('REQ-2 (F-397-02~06,08): codex-app-server · connection-test · driver-factory 보정', () => {
  it('F-397-02: 하이픈 포함 MCP 서버 ID(chrome-devtools, local-verify)를 TOML 문자열로 인용한다', () => {
    const driver = new CodexAppServerDriver({
      command: 'C:\\bin\\codex.cmd',
      probeVersion: async () => 'codex-cli 0.172.0',
      platform: 'win32',
      mcpServers: {
        'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp'], env: { MCP_MODE: 'safe' } },
        'local-verify': { command: 'node', args: ['verify.js'] },
      },
    });
    const spec = driver.launchSpec({
      sessionId: 's-408',
      role: 'Body',
      cwd: 'C:\\ws',
      selection: null,
      permissionMode: 'ask',
      resume: null,
    });
    expect(spec.args).toContain('mcp_servers."chrome-devtools".command="npx"');
    expect(spec.args).toContain('mcp_servers."chrome-devtools".args=["-y","chrome-devtools-mcp"]');
    expect(spec.args).toContain('mcp_servers."chrome-devtools".env.MCP_MODE="safe"');
    expect(spec.args).toContain('mcp_servers."local-verify".command="node"');
    expect(spec.args).toContain('mcp_servers."local-verify".args=["verify.js"]');
  });

  it('F-397-03: computerUse 값(true/false/undefined)과 무관하게 항상 -c features.computer_use=false를 주입한다', () => {
    for (const computerUse of [true, false, undefined] as const) {
      const driver = new CodexAppServerDriver({
        command: 'C:\\bin\\codex.cmd',
        probeVersion: async () => 'codex-cli 0.172.0',
        platform: 'win32',
        ...(computerUse === undefined ? {} : { computerUse }),
      });
      const spec = driver.launchSpec({
        sessionId: 's-408-cu',
        role: 'Body',
        cwd: 'C:\\ws',
        selection: null,
        permissionMode: 'ask',
        resume: null,
      });
      const idx = spec.args.indexOf('features.computer_use=false');
      expect(idx, `computerUse=${String(computerUse)}`).toBeGreaterThan(0);
      expect(spec.args[idx - 1]).toBe('-c');
      expect(spec.args.join(' ')).not.toContain('features.computer_use=true');
    }
  });

  it('F-397-08: Codex MCP command/args/env에 유니코드 줄 구분자(\\u2028/\\u2029)가 포함되면 거부한다', () => {
    for (const badChar of ['\u2028', '\u2029']) {
      const driver = new CodexAppServerDriver({
        command: 'C:\\bin\\codex.cmd',
        probeVersion: async () => 'codex-cli 0.172.0',
        platform: 'win32',
        mcpServers: {
          fetch: { command: 'npx', args: [`arg${badChar}inject`] },
        },
      });
      expect(() => driver.launchSpec({
        sessionId: 's-408-ls',
        role: 'Body',
        cwd: 'C:\\ws',
        selection: null,
        permissionMode: 'ask',
        resume: null,
      })).toThrow(/제어문자/);
    }
  });

  it('F-397-04: 연결 테스트 자식 env에서 타 AI 비밀 키를 차단하고 OS 필수 + 해당 서버 requiredEnv + local-verify 키만 통과시킨다', async () => {
    const capturedEnvs: Record<string, string | undefined>[] = [];
    const spawn = vi.fn<SpawnLike>((_cmd, _args, options) => {
      capturedEnvs.push({ ...(options.env ?? {}) });
      return createFakeHandshakeChild();
    });

    const parentEnv: Record<string, string> = {
      PATH: 'C:\\Windows\\System32',
      TEMP: 'C:\\Temp',
      NODE_OPTIONS: '--max-old-space-size=2048',
      NPM_CONFIG_CACHE: 'C:\\npm-cache',
      ANTHROPIC_API_KEY: 'sk-ant-secret-1234567890',
      OPENAI_API_KEY: 'sk-openai-secret-1234567890',
      GEMINI_API_KEY: 'AIzaSySecretKey1234567890123456789012345',
      XAI_API_KEY: 'xai-secret-12345678901234567890',
      DEEPSEEK_API_KEY: 'sk-deepseek-secret-1234567890',
      PERPLEXITY_API_KEY: 'pplx-allowed-for-perplexity-only',
      GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_123456789012345678901234567890123456',
    };

    // 1) fetch (requiredEnv: []) → 타 AI 키 & perplexity/github 키 모두 차단, OS 필수 + NODE_*/NPM_* 통과
    const fetchRes = await testMcpServerConnection({
      serverId: 'fetch',
      state: emptyMcpToolboxState(),
      env: parentEnv,
      estop: false,
      cwd: 'C:\\ws',
      platform: 'win32',
      spawn,
    });
    expect(fetchRes.ok).toBe(true);
    const fetchEnv = capturedEnvs[0]!;
    expect(fetchEnv['TEMP']).toBe('C:\\Temp');
    expect(fetchEnv['NODE_OPTIONS']).toBe('--max-old-space-size=2048');
    expect(fetchEnv['NPM_CONFIG_CACHE']).toBe('C:\\npm-cache');
    for (const forbidden of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY', 'PERPLEXITY_API_KEY', 'GITHUB_PERSONAL_ACCESS_TOKEN']) {
      expect(fetchEnv[forbidden], `fetch must strip ${forbidden}`).toBeUndefined();
    }

    // 2) perplexity (requiredEnv: ['PERPLEXITY_API_KEY']) → PERPLEXITY_API_KEY만 통과, 타 AI 키 차단
    const pplxRes = await testMcpServerConnection({
      serverId: 'perplexity',
      state: emptyMcpToolboxState(),
      env: parentEnv,
      estop: false,
      cwd: 'C:\\ws',
      platform: 'win32',
      spawn,
    });
    expect(pplxRes.ok).toBe(true);
    const pplxEnv = capturedEnvs[1]!;
    expect(pplxEnv['PERPLEXITY_API_KEY']).toBe('pplx-allowed-for-perplexity-only');
    for (const forbidden of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'XAI_API_KEY', 'DEEPSEEK_API_KEY', 'GITHUB_PERSONAL_ACCESS_TOKEN']) {
      expect(pplxEnv[forbidden], `perplexity must strip ${forbidden}`).toBeUndefined();
    }

    // 3) local-verify → 전용 키만 추가 통과, 타 AI 키 차단
    const lvRes = await testMcpServerConnection({
      serverId: LOCAL_VERIFY_SERVER_ID,
      state: emptyMcpToolboxState(),
      env: parentEnv,
      estop: false,
      cwd: 'C:\\ws',
      platform: 'win32',
      localVerify: {
        execPath: 'C:\\AI-Stro\\AI-Stro.exe',
        entryScriptPath: 'C:\\AI-Stro\\local-verify.js',
        workspaceRoot: 'C:\\ws',
        estopFilePath: 'C:\\data\\estop.flag',
      },
      spawn,
    });
    expect(lvRes.ok).toBe(true);
    const lvEnv = capturedEnvs[2]!;
    expect(lvEnv['ELECTRON_RUN_AS_NODE']).toBe('1');
    expect(lvEnv[LOCAL_VERIFY_ESTOP_ENV]).toBe('C:\\data\\estop.flag');
    expect(lvEnv[LOCAL_VERIFY_WORKSPACE_ENV]).toBe('C:\\ws');
    expect(lvEnv['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(lvEnv['OPENAI_API_KEY']).toBeUndefined();
  });

  it('F-397-05: spawnError 실패 메시지는 비밀을 마스킹하고 160자 이내로 제한한다', async () => {
    const secret = 'sk-super-secret-spawn-leak-9876543210';
    const longError = `spawn ENOENT token=${secret} ${'x'.repeat(240)}`;
    const result = await testMcpServerConnection({
      serverId: 'fetch',
      state: emptyMcpToolboxState(),
      env: {},
      estop: false,
      cwd: 'C:\\ws',
      spawn: () => createFakeHandshakeChild({ spawnError: longError }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).not.toBeNull();
    expect(result.error!).not.toContain(secret);
    expect(result.error!).toContain('[비밀값 마스킹]');
    // 괄호 안의 spawnError가 160자 이하인지 확인
    const inner = /\((.*)\)\.$/.exec(result.error!)?.[1] ?? '';
    expect(inner.length).toBeLessThanOrEqual(160);
  });

  it('F-397-06: driver-factory는 isEstopActive()가 true이면 6-AI 전원의 MCP 주입을 방어적으로 비운다', async () => {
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

    const resolveRoleMcpServers = vi.fn(() => ({
      fetch: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-fetch'] },
    }));
    const computerUseMcpServer = vi.fn(() => ({
      name: 'ai_stro_desktop',
      command: 'C:\\AI-Stro\\AI-Stro.exe',
      args: ['entry.js'],
    }));
    const prepareRoleMcpConfig = vi.fn(() => 'C:\\data\\mcp.json');

    const factory = createProtocolDriverFactory({
      adapters: adapters as never,
      resolveExecutable: (name) => `C:\\bin\\${name}`,
      env: { Path: 'C:\\Windows', DEEPSEEK_API_KEY: 'sk-fixture-key' },
      homeDir: 'C:\\home',
      platform: 'win32',
      deepseekProfileDir: 'C:\\data\\deepseek-profile',
      grokProfileDir: 'C:\\data\\grok-profile',
      isEstopActive: () => true,
      resolveComputerUse: () => true,
      computerUseMcpServer,
      resolveRoleMcpServers,
      prepareRoleMcpConfig,
    });

    const ctx = { projectId: 'p1', roleKey: 'role-1', workspaceRoot: 'C:\\ws' };

    for (const cli of ['agy', 'grok', 'copilot'] as const) {
      const drv = factory(cli, ctx) as unknown as { deps: { mcpServers?: unknown } };
      expect(drv.deps.mcpServers, cli).toBeUndefined();
    }

    const codexDrv = factory('codex', ctx) as CodexAppServerDriver;
    const codexSpec = codexDrv.launchSpec({
      sessionId: 's-estop',
      role: 'Body',
      cwd: 'C:\\ws',
      selection: null,
      permissionMode: 'ask',
      resume: null,
    });
    expect(codexSpec.args.join(' ')).not.toContain('mcp_servers.');

    const claudeDrv = factory('claude', ctx) as unknown as {
      deps: { computerUse?: { prepareMcpConfig?: () => Promise<string | null> } };
    };
    expect(claudeDrv.deps.computerUse?.prepareMcpConfig).toBeUndefined();

    const dsDrv = factory('deepseek', ctx) as unknown as {
      deps: { computerUse?: { prepareMcpConfig?: () => Promise<string | null> } };
    };
    expect(dsDrv.deps.computerUse?.prepareMcpConfig).toBeUndefined();

    expect(resolveRoleMcpServers).not.toHaveBeenCalled();
    expect(computerUseMcpServer).not.toHaveBeenCalled();
    expect(prepareRoleMcpConfig).not.toHaveBeenCalled();
  });
});
