/**
 * TASK-515: Beta 2.0.0 Claude API 모드 간헐 실패 3대 근본 수정 단위 테스트.
 * 1) Windows 사용자 환경변수 실시간 조회(mergeLiveUserApiEnv / readWindowsUserEnvValue)
 * 2) Claude API 모드 CLAUDE_CODE_OAUTH_TOKEN 차단(filterDriverEnvForCli)
 * 3) Claude API 격리 프로필 CLAUDE_CONFIG_DIR 주입(driver-factory)
 * 4) 유휴 세션 자동 리셋(ChatService.resetIdleSessionsForCli)
 */
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../contracts/cli-adapter';
import type { ApiTokenCliId, ApiTokenMode } from '../../contracts/ipc-channels';
import {
  DRIVER_CAPABILITIES,
  PROTOCOL_ENGINE_BY_CLI,
  type DriverStartRequest,
  type NormalizedChatEvent,
  type ProtocolLaunchSpec,
  type ProtocolSessionDriver,
  type TurnOrigin,
  type UserInputPart,
} from '../../contracts/protocol-engine';
import { ChatService, createProtocolDriverFactory } from '../../src/main/chat';
import { ChatStore } from '../../src/main/chat-store';
import {
  ChatEventBus,
  detectApiKeys,
  filterDriverEnvForCli,
  mergeLiveUserApiEnv,
  readWindowsUserEnvValue,
  type ChatEventInput,
} from '../../src/main/protocol';
import type { CreateSessionRequest, SessionInfo } from '../../src/main/pty/session-manager';

const CLAUDE_LIVE_KEY = 'sk-ant-live-fixture-not-a-secret';
const CLAUDE_BASE_KEY = 'sk-ant-base-fixture-not-a-secret';
const OAUTH_TOKEN = 'sk-ant-oat01-fixture-not-a-secret';
const OPENAI_LIVE_KEY = 'sk-openai-live-fixture-not-a-secret';

const startRequest = (): DriverStartRequest => ({
  sessionId: 's-claude-api',
  role: 'Body',
  cwd: 'C:\\ws',
  selection: null,
  permissionMode: 'ask',
  resume: null,
});

function foldedKeys(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(env).map((key) => key.toUpperCase());
}

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dispose) => dispose()));
});

describe('REQ-1 readWindowsUserEnvValue · mergeLiveUserApiEnv · OAuth 토큰 차단', () => {
  it('readWindowsUserEnvValue는 reg.exe 출력(REG_SZ/REG_EXPAND_SZ)을 안전 파싱하고 실패 시 undefined를 반환한다', () => {
    const okExec = vi.fn(() => [
      '',
      'HKEY_CURRENT_USER\\Environment',
      `    ANTHROPIC_API_KEY    REG_SZ    ${CLAUDE_LIVE_KEY}`,
      '',
    ].join('\r\n'));

    expect(readWindowsUserEnvValue('ANTHROPIC_API_KEY', { execFileSync: okExec })).toBe(CLAUDE_LIVE_KEY);
    expect(okExec).toHaveBeenCalledWith(
      'reg.exe',
      ['query', 'HKCU\\Environment', '/v', 'ANTHROPIC_API_KEY'],
      expect.objectContaining({
        encoding: 'utf8',
        timeout: 1500,
        windowsHide: true,
        shell: false,
      }),
    );

    const expandExec = vi.fn(() => `    OPENAI_API_KEY    REG_EXPAND_SZ    ${OPENAI_LIVE_KEY}\r\n`);
    expect(readWindowsUserEnvValue('OPENAI_API_KEY', { execFileSync: expandExec })).toBe(OPENAI_LIVE_KEY);

    const failExec = vi.fn(() => {
      throw new Error('ERROR: The system was unable to find the specified registry key or value.');
    });
    expect(readWindowsUserEnvValue('ANTHROPIC_API_KEY', { execFileSync: failExec })).toBeUndefined();
    expect(readWindowsUserEnvValue('BAD-NAME;whoami', { execFileSync: okExec })).toBeUndefined();
  });

  it('mergeLiveUserApiEnv는 baseEnv에 없는 키를 DI readUserEnv로 병합해 detectApiKeys와 자식 env 전달을 활성화한다', () => {
    const baseEnv: Readonly<Record<string, string | undefined>> = {
      PATH: 'C:\\Windows\\System32',
      KEEP: '1',
    };
    const readUserEnv = vi.fn((name: string) => (name === 'ANTHROPIC_API_KEY' ? CLAUDE_LIVE_KEY : undefined));

    const merged = mergeLiveUserApiEnv(baseEnv, { platform: 'win32', readUserEnv });
    expect(detectApiKeys(baseEnv).claude).toBe(false);
    expect(detectApiKeys(merged).claude).toBe(true);
    expect(merged.ANTHROPIC_API_KEY).toBe(CLAUDE_LIVE_KEY);
    expect(baseEnv.ANTHROPIC_API_KEY).toBeUndefined();

    const childEnv = filterDriverEnvForCli('claude', merged, true);
    expect(childEnv.ANTHROPIC_API_KEY).toBe(CLAUDE_LIVE_KEY);
  });

  it('mergeLiveUserApiEnv는 baseEnv에 이미 값이 있으면 기존 값을 우선하고, 비-Windows에서는 원본을 그대로 반환한다', () => {
    const readUserEnv = vi.fn(() => CLAUDE_LIVE_KEY);
    const baseEnv = { ANTHROPIC_API_KEY: CLAUDE_BASE_KEY };

    const mergedWin = mergeLiveUserApiEnv(baseEnv, { platform: 'win32', readUserEnv });
    expect(mergedWin.ANTHROPIC_API_KEY).toBe(CLAUDE_BASE_KEY);
    expect(readUserEnv).not.toHaveBeenCalledWith('ANTHROPIC_API_KEY');

    const emptyBase = { KEEP: '1' };
    const mergedLinux = mergeLiveUserApiEnv(emptyBase, { platform: 'linux', readUserEnv });
    expect(mergedLinux).toBe(emptyBase);
  });

  it('filterDriverEnvForCli("claude", env, true)는 ANTHROPIC_API_KEY를 유지하고 CLAUDE_CODE_OAUTH_TOKEN을 제거한다', () => {
    const env = {
      KEEP: '1',
      ANTHROPIC_API_KEY: CLAUDE_BASE_KEY,
      CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN,
    };

    const apiModeEnv = filterDriverEnvForCli('claude', env, true);
    expect(apiModeEnv.ANTHROPIC_API_KEY).toBe(CLAUDE_BASE_KEY);
    expect(foldedKeys(apiModeEnv)).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(apiModeEnv.KEEP).toBe('1');

    const subModeEnv = filterDriverEnvForCli('claude', env, false);
    expect(foldedKeys(subModeEnv)).not.toContain('ANTHROPIC_API_KEY');
    expect(subModeEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe(OAUTH_TOKEN);
    expect(subModeEnv.KEEP).toBe('1');
  });
});

describe('REQ-2 driver-factory Claude API 격리 프로필 및 실시간 env 반영', () => {
  const adapter = (executableName: string) => ({
    executableName,
    probeVersion: async () => ({ version: '2.1.50', exitCode: 0 }),
  });
  const adapters = new Map<CliId, ReturnType<typeof adapter>>([
    ['claude', adapter('claude.exe')],
    ['codex', adapter('codex.cmd')],
    ['agy', adapter('agy.exe')],
    ['copilot', adapter('copilot.cmd')],
  ]);

  it('claude on-exhausted + exhausted=true + claudeApiProfileDir 시 CLAUDE_CONFIG_DIR·ANTHROPIC_API_KEY 포함 + CLAUDE_CODE_OAUTH_TOKEN 미포함', async () => {
    const tmpRoot = await mkdtemp(path.join(tmpdir(), 'aistro-claude-api-profile-'));
    cleanup.push(() => rm(tmpRoot, { recursive: true, force: true }));
    const claudeApiProfileDir = path.join(tmpRoot, 'claude-api-profile');

    const factory = createProtocolDriverFactory({
      adapters: adapters as never,
      resolveExecutable: (name) => `C:\\bin\\${name}`,
      env: {
        Path: 'C:\\Windows\\System32',
        CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN,
      },
      resolveLiveEnv: () => ({
        Path: 'C:\\Windows\\System32',
        ANTHROPIC_API_KEY: CLAUDE_LIVE_KEY,
        CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN,
      }),
      homeDir: 'C:\\home',
      platform: 'win32',
      claudeApiProfileDir,
      resolveApiTokenMode: (cli: ApiTokenCliId): { readonly mode: ApiTokenMode; readonly exhausted: boolean } =>
        cli === 'claude' ? { mode: 'on-exhausted', exhausted: true } : { mode: 'off', exhausted: false },
    });

    const driver = factory('claude') as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec };
    const env = driver.launchSpec(startRequest()).env;

    expect(existsSync(claudeApiProfileDir)).toBe(true);
    expect(env.CLAUDE_CONFIG_DIR).toBe(claudeApiProfileDir);
    expect(env.ANTHROPIC_API_KEY).toBe(CLAUDE_LIVE_KEY);
    expect(foldedKeys(env)).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
  });

  it('구독 모드(exhausted=false)에서는 CLAUDE_CONFIG_DIR을 주입하지 않고 OAuth 토큰을 유지한다', async () => {
    const tmpRoot = await mkdtemp(path.join(tmpdir(), 'aistro-claude-sub-profile-'));
    cleanup.push(() => rm(tmpRoot, { recursive: true, force: true }));
    const claudeApiProfileDir = path.join(tmpRoot, 'claude-api-profile');

    const factory = createProtocolDriverFactory({
      adapters: adapters as never,
      resolveExecutable: (name) => `C:\\bin\\${name}`,
      env: {
        Path: 'C:\\Windows\\System32',
        ANTHROPIC_API_KEY: CLAUDE_LIVE_KEY,
        CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN,
      },
      resolveLiveEnv: () => ({
        Path: 'C:\\Windows\\System32',
        ANTHROPIC_API_KEY: CLAUDE_LIVE_KEY,
        CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN,
      }),
      homeDir: 'C:\\home',
      platform: 'win32',
      claudeApiProfileDir,
      resolveApiTokenMode: () => ({ mode: 'on-exhausted', exhausted: false }),
    });

    const driver = factory('claude') as unknown as { launchSpec: (r: DriverStartRequest) => ProtocolLaunchSpec };
    const env = driver.launchSpec(startRequest()).env;

    expect(existsSync(claudeApiProfileDir)).toBe(false);
    expect(foldedKeys(env)).not.toContain('CLAUDE_CONFIG_DIR');
    expect(foldedKeys(env)).not.toContain('ANTHROPIC_API_KEY');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(OAUTH_TOKEN);
  });
});

class MockDriver implements ProtocolSessionDriver {
  readonly engine;
  readonly capabilities;
  readonly supportedVersions = '*';
  private readonly listeners = new Set<(event: NormalizedChatEvent) => void>();
  private bus!: ChatEventBus;

  constructor(readonly cli: CliId) {
    this.engine = PROTOCOL_ENGINE_BY_CLI[cli];
    this.capabilities = DRIVER_CAPABILITIES[this.engine];
  }

  launchSpec(): never {
    throw new Error('테스트는 프로세스를 띄우지 않습니다.');
  }

  readonly start = vi.fn(async (req: DriverStartRequest) => {
    this.bus = new ChatEventBus({ sessionId: req.sessionId, now: () => new Date('2026-12-21T00:00:00.000Z') });
    this.bus.on((event) => {
      for (const listen of this.listeners) listen(event);
    });
    const result = {
      providerSessionId: req.resume ?? '00000000-0000-4000-8000-000000000001',
      resumed: req.resume !== null,
      model: req.selection?.model ?? 'demo',
      effort: req.selection?.effort ?? null,
    };
    this.emit({
      type: 'session.bound',
      ...result,
      cli: this.cli,
      engine: this.engine,
      cliVersion: null,
      permissionMode: req.permissionMode,
    });
    return result;
  });

  readonly loadHistory = vi.fn(async (): Promise<readonly NormalizedChatEvent[]> => []);

  readonly sendTurn = vi.fn(async (parts: readonly UserInputPart[], origin: TurnOrigin) => {
    const turnId = 'turn-1';
    this.emit({
      type: 'user.message',
      turnId,
      origin,
      text: parts.map((part) => (part.type === 'text' ? part.text : '')).join(' '),
      attachments: [],
    });
    this.emit({ type: 'turn.started', turnId, origin });
    return { accepted: true, turnId } as const;
  });

  readonly interrupt = vi.fn<ProtocolSessionDriver['interrupt']>(async () => undefined);
  readonly decideApproval = vi.fn<ProtocolSessionDriver['decideApproval']>(async () => true);
  readonly setModel = vi.fn<ProtocolSessionDriver['setModel']>(async () => true);
  readonly setPermissionMode = vi.fn<ProtocolSessionDriver['setPermissionMode']>(async () => true);
  readonly close = vi.fn<ProtocolSessionDriver['close']>(async (reason) => {
    this.emit({ type: 'session.exited', reason, exitCode: 0, signal: null });
  });

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(input: ChatEventInput): void {
    this.bus.emit(input);
  }
}

describe('REQ-2 ChatService.resetIdleSessionsForCli', () => {
  it('지정 CLI의 유휴 세션만 종료하고 진행 중(busy)·승인 대기 세션 및 타 CLI 세션은 유지한다', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'aistro-chat-reset-idle-'));
    const store = new ChatStore(base);
    const drivers: MockDriver[] = [];
    const terminals = new Map<string, SessionInfo>();

    const service = new ChatService({
      store,
      homeDir: base,
      fileExists: async () => true,
      getProject: async (projectId) => (projectId === 'p1' ? { dirPath: base, isNew: false } : null),
      createDriver: (cli) => {
        const driver = new MockDriver(cli);
        drivers.push(driver);
        return driver;
      },
      terminal: {
        create: (req: CreateSessionRequest) => {
          const info: SessionInfo = { ...req, id: `pty-${terminals.size + 1}`, pid: 1, state: 'IDLE_PROMPT' };
          terminals.set(info.id, info);
          return info;
        },
        get: (id) => terminals.get(id),
        kill: async () => undefined,
      },
      push: () => undefined,
    });
    cleanup.push(async () => {
      await service.dispose();
      await rm(base, { recursive: true, force: true });
    });

    // role-0: claude 유휴 세션
    const idleClaude = await service.open({
      projectId: 'p1', roleKey: 'role-0', cli: 'claude', role: 'Body', selection: null, resumeMode: 'auto', start: true,
    });
    expect(idleClaude.sessionId).not.toBeNull();
    const idleClaudeDriver = drivers[0]!;

    // role-1: claude 진행 중(busy) 세션
    const busyClaude = await service.open({
      projectId: 'p1', roleKey: 'role-1', cli: 'claude', role: 'Body', selection: null, resumeMode: 'auto', start: true,
    });
    expect(busyClaude.sessionId).not.toBeNull();
    const busyClaudeDriver = drivers[1]!;
    const sent = await service.send(busyClaude.sessionId!, [{ type: 'text', text: '진행 중 작업' }]);
    expect(sent.accepted).toBe(true);

    // role-2: codex 유휴 세션 (타 CLI)
    const idleCodex = await service.open({
      projectId: 'p1', roleKey: 'role-2', cli: 'codex', role: 'Head', selection: null, resumeMode: 'auto', start: true,
    });
    expect(idleCodex.sessionId).not.toBeNull();
    const idleCodexDriver = drivers[2]!;

    const closedCount = await service.resetIdleSessionsForCli('claude');
    expect(closedCount).toBe(1);

    // 유휴 Claude만 닫히고, busy Claude 및 유휴 Codex는 그대로 유지된다.
    expect(idleClaudeDriver.close).toHaveBeenCalledTimes(1);
    expect(busyClaudeDriver.close).not.toHaveBeenCalled();
    expect(idleCodexDriver.close).not.toHaveBeenCalled();

    expect(service.roleRuntime('p1', 'role-0')?.sessionId).toBeNull();
    expect(service.roleRuntime('p1', 'role-1')?.sessionId).toBe(busyClaude.sessionId);
    expect(service.roleRuntime('p1', 'role-1')?.state).toBe('BUSY');
    expect(service.roleRuntime('p1', 'role-2')?.sessionId).toBe(idleCodex.sessionId);
    expect(service.roleRuntime('p1', 'role-2')?.state).toBe('IDLE_PROMPT');
  });
});
