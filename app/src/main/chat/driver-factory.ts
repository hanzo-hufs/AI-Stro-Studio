import type { ProviderModel } from '../models/provider-probes';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEEPSEEK_CLI_ID, GROK_CLI_ID, type AnyCliId, type CliId, type SessionRole } from '../../../contracts/cli-adapter';
import type { ApiTokenCliId, ApiTokenMode } from '../../../contracts/ipc-channels';
import type { ProtocolSessionDriver, TurnOrigin, UserInputPart } from '../../../contracts/protocol-engine';
import type { AiStroCliAdapter } from '../adapters';
import { parseVersion, wrapForWindows } from '../adapters/common';
import type { VersionRunner } from '../adapters/types';
import { createDeepSeekTelemetryStore, resolveProvider, startAnthropicOpenAiBridge, type DeepSeekTelemetryEvent } from '../deepseek';
import { LOCAL_AI_HELPER_NAME } from '../local-ai/body-helper-config';
import {
  AgyAcpDriver, ClaudeStreamJsonDriver, CodexAppServerDriver, CopilotAcpDriver, DEEPSEEK_CLAUDE_MISSING, DEEPSEEK_KEY_MISSING, GrokAcpDriver, createDeepSeekPrepareLaunch,
  detectApiKeys, filterDriverEnvForCli, mergeLiveUserApiEnv, shouldUseApiToken,
  type ClaudeStreamJsonDriverDeps, type ProcessTreeKiller,
} from '../protocol';
import { headSystemRules } from '../protocol/drivers/head-delegation-guard';

/** TASK-156: Grok Build 실행 파일 이름 후보(Windows). 첫 번째로 찾은 것을 쓴다. */
export const GROK_EXECUTABLE_NAMES = ['grok.exe', 'grok.cmd'] as const;
/** 어댑터 기본 이름(`executableName`)이 없을 때 찾아볼 후보(네이티브 `.exe` ↔ npm `.cmd`). */
const FALLBACK_EXECUTABLE_NAMES: Readonly<Partial<Record<AnyCliId, readonly string[]>>> = {
  claude: ['claude.exe', 'claude.cmd'],
  codex: ['codex.cmd', 'codex.exe'],
  copilot: ['copilot.cmd', 'copilot.exe'],
};
/** TASK-156: Grok이 설치되어 있지 않을 때의 안내(드라이버를 만들지 않는다). */
export const GROK_MISSING = 'Grok Build(grok) 실행 파일을 찾을 수 없습니다. 공식 grok CLI를 설치하고 로그인한 뒤 다시 시도해 주세요.';

interface ProtocolDriverFactoryDeps {
  readonly onAvailableModels?: (cli: CliId, models: readonly ProviderModel[]) => void;
  readonly resolvePluginDirs?: (cli: AnyCliId, context?: DriverSessionContext) => readonly string[];
  readonly localAiHelperMcpServer?: (sessionContext?: DriverSessionContext) => AcpMcpServer | null;
  readonly adapters: ReadonlyMap<CliId, Pick<AiStroCliAdapter, 'executableName' | 'probeVersion'>>;
  readonly resolveExecutable: (name: string) => string | null;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly platform: NodeJS.Platform;
  readonly killTree?: ProcessTreeKiller;
  readonly comSpec?: string;
  readonly onClaudeRateLimit?: ClaudeStreamJsonDriverDeps['onRateLimit'];
  /** TASK-138: 딥시크 격리 `CLAUDE_CONFIG_DIR` 위치(앱 데이터 폴더 아래). 없으면 딥시크 세션을 만들 수 없다. */
  readonly deepseekProfileDir?: string;
  /** TASK-156: Grok 격리 `GROK_HOME` 위치(앱 데이터 폴더 아래, 보통 `userData/grok-profile`). 없으면 Grok 세션을 만들 수 없다. */
  readonly grokProfileDir?: string;
  /** TASK-515: Claude API 모드 격리 `CLAUDE_CONFIG_DIR` 위치(기존 `~/.claude/.credentials.json` OAuth 충돌 차단). */
  readonly claudeApiProfileDir?: string;
  /** Codex API 모드 격리 `CODEX_HOME`. 없으면 `claudeApiProfileDir`의 형제 폴더 `codex-api-profile`(`~/.codex/auth.json` OAuth 충돌 차단). */
  readonly codexApiProfileDir?: string;
  /** TASK-515: 최신 사용자 환경변수 조회기(미주입 시 `mergeLiveUserApiEnv(deps.env, { platform: deps.platform })`). */
  readonly resolveLiveEnv?: () => Readonly<Record<string, string | undefined>>;
  /** TASK-156: `grok --version` 실행기(없으면 버전을 알 수 없어 G-17로 막힌다). */
  readonly runVersion?: VersionRunner;
  /** TASK-181: CLI별 API 토큰 모드. 없으면 `{ mode: 'off', exhausted: false }`(구독 전용). */
  readonly resolveApiTokenMode?: (cli: ApiTokenCliId) => { readonly mode: ApiTokenMode; readonly exhausted: boolean };
  /** TASK-185(DEC-264) · TASK-320(DEC-312 2단계): CLI별 Computer Use 켜짐 여부. 생략하면 전부 꺼짐(기본). 세션을 만들 때마다 읽는다. */
  readonly resolveComputerUse?: (cli: 'claude' | 'codex' | 'grok' | 'agy' | 'copilot') => boolean;
  /** TASK-320 · TASK-397: ACP(agy/copilot/grok) 및 Codex에 붙일 내장 앱 창 한정 `ai_stro_desktop` MCP 서버. 생략·null이면 미연결. */
  readonly computerUseMcpServer?: (sessionContext?: DriverSessionContext) => {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
  } | null;
  /** TASK-397 (DEC-519): 부서 바인딩 외부 MCP 서버 맵(ACP 3-AI · Codex 주입용). 생략 시 빈 맵. */
  readonly resolveRoleMcpServers?: (input: {
    readonly projectId: string;
    readonly roleKey: string;
    readonly workspaceRoot: string;
  }) => Readonly<Record<string, {
    readonly command: string;
    readonly args: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
  }>>;
  /** TASK-185: Claude용 내장 데스크톱 MCP 설정 파일을 만들고 그 경로를 돌려준다(켠 경우에만 시작 직전에 부른다). */
  readonly prepareClaudeDesktopMcp?: () => Promise<string>;
  /** TASK-283(Q-290:2): 전역 설정에서 Claude Code Mode를 명시적으로 켰는지. 생략·false면 자식 env에서 제거(기본 OFF). */
  readonly resolveClaudeCodeMode?: () => boolean;
  /**
   * TASK-283·TASK-285: 부서별 MCP + Computer Use를 합친 `--mcp-config` 파일 경로.
   * 비어 있지 않은 경로를 주면 Claude만 그 파일을 쓰고, 미주입이면 기존 `prepareClaudeDesktopMcp`를 보존한다.
   * `computerUse: false`여도 훅이 있으면 드라이버에 `prepareMcpConfig`를 넘긴다(0개 서버/`null`이면 `--mcp-config` 미부착).
   * `projectId`·`roleKey`·`workspaceRoot`는 `resolveRoleMcpContext`가 있으면 그 값, 없으면 빈 문자열이다.
   */
  readonly prepareRoleMcpConfig?: (input: {
    readonly projectId: string;
    readonly roleKey: string;
    readonly workspaceRoot: string;
    readonly computerUse: boolean;
  }) => string | null;
  /** TASK-285: 세션 시작 직전 활성 프로젝트·부서·cwd. 생략하면 빈 문자열. */
  readonly resolveRoleMcpContext?: () => {
    readonly projectId: string;
    readonly roleKey: string;
    readonly workspaceRoot: string;
  };
  /** TASK-408 (`F-397-06`): E-STOP 활성 시 방어적으로 MCP 맵을 비워 이중 격리한다. */
  readonly isEstopActive?: () => boolean;
  /** TASK-451 (`DEC-537` · `W-04-H`): 개발자 모드 CLI 실행 파일 오버라이드. 미제공·undefined 반환 시 기본 CLI를 사용한다. */
  readonly resolveCliOverride?: (cli: AnyCliId) => { readonly executablePath?: string } | undefined;
}

/** TASK-283: Claude Code Mode 실험 플래그. `claude`이고 설정이 켜진 경우에만 `'1'`. */
export const CLAUDE_CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';

function liveEnvFor(deps: ProtocolDriverFactoryDeps): Readonly<Record<string, string | undefined>> {
  if (deps.resolveLiveEnv !== undefined) return deps.resolveLiveEnv();
  if (deps.env !== process.env) return deps.env;
  return mergeLiveUserApiEnv(deps.env, { platform: deps.platform });
}

function useApiTokenFor(
  deps: ProtocolDriverFactoryDeps,
  cli: ApiTokenCliId,
  liveEnv: Readonly<Record<string, string | undefined>>,
): boolean {
  const resolved = deps.resolveApiTokenMode?.(cli) ?? { mode: 'off' as const, exhausted: false };
  // Extra Usage(Claude OAuth overage)는 키가 없으면 주입하지 않는다. 기존 OAuth 프로필 그대로 실행한다.
  return shouldUseApiToken({
    mode: resolved.mode,
    exhausted: resolved.exhausted,
    keyPresent: detectApiKeys(liveEnv)[cli],
  });
}

/** 부모 env에 우연히 있어도 지우고, `cli === 'claude'` + 명시 ON일 때만 `'1'`을 넣는다. DeepSeek·타 CLI는 절대 주입하지 않는다. */
function applyClaudeCodeModeEnv(
  cli: AnyCliId,
  env: Readonly<Record<string, string | undefined>>,
  resolveClaudeCodeMode: (() => boolean) | undefined,
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === CLAUDE_CODE_MODE_ENV) continue;
    next[key] = value;
  }
  if (cli === 'claude' && resolveClaudeCodeMode?.() === true) {
    next[CLAUDE_CODE_MODE_ENV] = '1';
  }
  return next;
}

function driverBaseEnv(
  deps: ProtocolDriverFactoryDeps,
  cli: AnyCliId,
  useApiToken: boolean,
  liveEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return applyClaudeCodeModeEnv(cli, filterDriverEnvForCli(cli, liveEnv, useApiToken), deps.resolveClaudeCodeMode);
}

/** 대소문자만 다른 기존 값을 지우고 `name`을 넣은 사본(Windows 환경 변수는 대소문자를 구분하지 않는다). */
function withEnvValue(
  env: Record<string, string | undefined>,
  name: 'CLAUDE_CONFIG_DIR' | 'CODEX_HOME',
  value: string,
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = {};
  for (const [key, current] of Object.entries(env)) {
    if (key.toUpperCase() === name) continue;
    next[key] = current;
  }
  next[name] = value;
  return next;
}

/** 새 격리 프로필의 첫 실행 온보딩 화면은 비대화형 세션을 멈춘다. 파일이 이미 있으면 건드리지 않는다. */
function seedClaudeOnboarding(profileDir: string): void {
  try {
    writeFileSync(path.join(profileDir, '.claude.json'), '{"hasCompletedOnboarding":true}', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

function codexApiProfileDirFor(deps: ProtocolDriverFactoryDeps): string | null {
  const explicit = deps.codexApiProfileDir?.trim();
  if (explicit) return explicit;
  const claude = deps.claudeApiProfileDir?.trim();
  return claude ? path.join(path.dirname(path.resolve(claude)), 'codex-api-profile') : null;
}

/** TASK-288 · TASK-397: 세션을 열 때 넘기는 부서 MCP·Computer Use 컨텍스트. 생략하면 `resolveRoleMcpContext` 폴백. */
export interface DriverSessionContext {
  readonly role?: SessionRole;
  readonly hasBodyRoles?: boolean;
  readonly projectId?: string;
  readonly roleKey?: string;
  readonly workspaceRoot?: string;
  readonly sessionId?: string;
}

/** 이 턴의 모델 입력 맨 앞에 붙일 안내. 없으면 null. 화면에 보이는 사용자 원문은 바꾸지 않는다. */
export type TurnPreamble = (parts: readonly UserInputPart[], origin: TurnOrigin) => string | null;

/** 팩토리가 만든 드라이버. 세션이 턴 앞 안내를 등록할 수 있다. */
export interface PreambleSessionDriver extends ProtocolSessionDriver {
  setTurnPreamble?(preamble: TurnPreamble): void;
}

export type ProtocolDriverFactory = (cli: AnyCliId, sessionContext?: DriverSessionContext) => PreambleSessionDriver;

function roleMcpContext(
  deps: ProtocolDriverFactoryDeps,
  sessionContext: DriverSessionContext | undefined,
): { readonly projectId: string; readonly roleKey: string; readonly workspaceRoot: string } {
  const fallback = deps.resolveRoleMcpContext?.() ?? { projectId: '', roleKey: '', workspaceRoot: '' };
  return {
    projectId: sessionContext?.projectId ?? fallback.projectId,
    roleKey: sessionContext?.roleKey ?? fallback.roleKey,
    workspaceRoot: sessionContext?.workspaceRoot ?? fallback.workspaceRoot,
  };
}

type AcpMcpServer = CodexMcpSpec & { readonly name: string };

type CodexMcpSpec = {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
};

function resolveBodyHelper(deps: ProtocolDriverFactoryDeps, context?: DriverSessionContext): AcpMcpServer | null {
  if (context?.role !== 'Body') return null;
  const helper = deps.localAiHelperMcpServer?.(context);
  return helper?.name === LOCAL_AI_HELPER_NAME ? helper : null;
}

function acpMergedMcpServers(
  deps: ProtocolDriverFactoryDeps,
  cli: 'grok' | 'agy' | 'copilot',
  sessionContext?: DriverSessionContext,
): readonly AcpMcpServer[] | undefined {
  if (deps.isEstopActive?.() === true) return undefined;
  const byName = new Map<string, AcpMcpServer>();
  if (deps.resolveRoleMcpServers !== undefined) {
    const ctx = roleMcpContext(deps, sessionContext);
    const roleServers = deps.resolveRoleMcpServers(ctx);
    for (const [name, spec] of Object.entries(roleServers)) {
      byName.set(name, {
        name,
        command: spec.command,
        args: [...spec.args],
        ...(spec.env === undefined ? {} : { env: spec.env }),
      });
    }
  }
  if (deps.resolveComputerUse?.(cli) === true) {
    const spec = deps.computerUseMcpServer?.(sessionContext);
    if (spec != null) byName.set(spec.name, spec);
  }
  const helper = resolveBodyHelper(deps, sessionContext);
  if (helper !== null) byName.set(LOCAL_AI_HELPER_NAME, helper);
  return byName.size === 0 ? undefined : [...byName.values()];
}

function codexMergedMcpServers(
  deps: ProtocolDriverFactoryDeps,
  sessionContext?: DriverSessionContext,
): Readonly<Record<string, CodexMcpSpec>> | undefined {
  if (deps.isEstopActive?.() === true) return undefined;
  const merged: Record<string, CodexMcpSpec> = {};
  if (deps.resolveRoleMcpServers !== undefined) {
    const ctx = roleMcpContext(deps, sessionContext);
    const roleServers = deps.resolveRoleMcpServers(ctx);
    for (const [name, spec] of Object.entries(roleServers)) {
      merged[name] = {
        command: spec.command,
        args: [...spec.args],
        ...(spec.env === undefined ? {} : { env: spec.env }),
      };
    }
  }
  if (deps.resolveComputerUse?.('codex') === true) {
    const spec = deps.computerUseMcpServer?.(sessionContext);
    if (spec != null) {
      merged[spec.name] = {
        command: spec.command,
        args: [...spec.args],
        ...(spec.env === undefined ? {} : { env: spec.env }),
      };
    }
  }
  const helper = resolveBodyHelper(deps, sessionContext);
  if (helper !== null) {
    const { name, ...spec } = helper;
    merged[name] = spec;
  }
  return Object.keys(merged).length === 0 ? undefined : merged;
}

let claudeHelperConfigDir: string | undefined;

function mergeClaudeHelperConfig(configPath: string | null, helper: AcpMcpServer): string {
  const config = configPath === null ? {} : JSON.parse(readFileSync(configPath, 'utf8'));
  const { name, ...spec } = helper;
  const content = JSON.stringify({ ...config, mcpServers: { ...config.mcpServers, [name]: spec } });
  if (claudeHelperConfigDir === undefined) {
    const directory = mkdtempSync(path.join(tmpdir(), 'aistro-local-ai-mcp-'));
    claudeHelperConfigDir = directory;
    process.once('exit', () => {
      try { rmSync(directory, { recursive: true, force: true }); } catch { /* 종료 시 가능한 범위에서 정리한다. */ }
    });
  }
  const digest = createHash('sha256').update(content).digest('hex');
  const destination = path.join(claudeHelperConfigDir, `${digest}.json`);
  if (!existsSync(destination)) writeFileSync(destination, content, { flag: 'wx', mode: 0o600 });
  return destination;
}

function claudePrepareMcpConfig(
  deps: ProtocolDriverFactoryDeps,
  computerUse: boolean,
  sessionContext?: DriverSessionContext,
): (() => Promise<string | null>) | undefined {
  if (deps.isEstopActive?.() === true) return undefined;
  const prepareRole = deps.prepareRoleMcpConfig;
  const prepareDesktop = computerUse ? deps.prepareClaudeDesktopMcp : undefined;
  const hasBodyHelper = sessionContext?.role === 'Body' && deps.localAiHelperMcpServer !== undefined;
  if (prepareRole === undefined && prepareDesktop === undefined && !hasBodyHelper) return undefined;
  const ctx = prepareRole === undefined ? undefined : roleMcpContext(deps, sessionContext);
  return async () => {
    if (deps.isEstopActive?.() === true) return null;
    const roleConfig = ctx === undefined ? null : prepareRole?.({ ...ctx, computerUse });
    const baseConfig = roleConfig?.trim() ? roleConfig : (await prepareDesktop?.() ?? null);
    if (deps.isEstopActive?.() === true) return null;
    const helper = resolveBodyHelper(deps, sessionContext);
    if (helper === null) return baseConfig;
    if (baseConfig !== null && (!path.isAbsolute(baseConfig) || /[\u0000-\u001f\u007f]/.test(baseConfig))) return baseConfig;
    try {
      return mergeClaudeHelperConfig(baseConfig, helper);
    } catch {
      return baseConfig;
    }
  };
}

function resolveOverrideExecutable(
  deps: ProtocolDriverFactoryDeps,
  cli: AnyCliId,
): string | null {
  const raw = deps.resolveCliOverride?.(cli)?.executablePath;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

/** 세션이 등록한 안내를 턴 입력 앞에 붙인다. 드라이버 종류와 상관없이 같은 방식으로 적용한다. */
function withTurnPreamble(driver: PreambleSessionDriver): PreambleSessionDriver {
  driver.setTurnPreamble = (preamble) => {
    const send = driver.sendTurn.bind(driver);
    driver.sendTurn = (parts, origin) => {
      const text = preamble(parts, origin);
      return send(text === null ? parts : [{ type: 'text', text }, ...parts], origin);
    };
  };
  return driver;
}

export function createProtocolDriverFactory(deps: ProtocolDriverFactoryDeps): ProtocolDriverFactory {
  const create = createDriverOf(deps);
  return (cli, sessionContext) => withTurnPreamble(create(cli, sessionContext));
}

function createDriverOf(deps: ProtocolDriverFactoryDeps): ProtocolDriverFactory {
  return (cli, sessionContext) => {
    const liveEnv = liveEnvFor(deps);
    const overrideCommand = resolveOverrideExecutable(deps, cli);
    const delegationContext = { sessionRole: sessionContext?.role, hasBodyRoles: sessionContext?.hasBodyRoles };
    // TASK-156(DEC-191·DEC-219): Grok은 어댑터 없이 `GrokAcpDriver`(ACP + failClosed 훅 브리지 + 격리 프로필)로만 구동한다.
    // TASK-181: API 모드면 auth.json이 없는 `grok-api-profile`로 분리하고, 아니면 구독 프로필을 쓴다.
    if (cli === GROK_CLI_ID) {
      const command = overrideCommand
        ?? GROK_EXECUTABLE_NAMES.map((name) => deps.resolveExecutable(name)).find((found): found is string => found !== null)
        ?? null;
      if (command === null) throw new Error(GROK_MISSING);
      if (deps.grokProfileDir === undefined) throw new Error('Grok 프로필 위치가 정해지지 않았습니다.');
      const runVersion = deps.runVersion;
      const useApiToken = useApiTokenFor(deps, 'grok', liveEnv);
      const grokMcp = acpMergedMcpServers(deps, 'grok', sessionContext);
      return new GrokAcpDriver({
        onAvailableModels: deps.onAvailableModels && ((models) => deps.onAvailableModels?.(cli, models)),
        command,
        profileDir: useApiToken ? path.join(path.dirname(path.resolve(deps.grokProfileDir)), 'grok-api-profile') : deps.grokProfileDir,
        probeVersion: async () => {
          if (runVersion === undefined) return null;
          const result = await runVersion(command, ['--version']);
          return result.exitCode === 0 ? parseVersion(result.output) : null;
        },
        ...delegationContext,
        baseEnv: driverBaseEnv(deps, GROK_CLI_ID, useApiToken, liveEnv), platform: deps.platform, killTree: deps.killTree, comSpec: deps.comSpec,
        ...(grokMcp === undefined ? {} : { mcpServers: grokMcp }),
      });
    }
    // 딥시크는 claude 실행 파일·어댑터를 그대로 쓴다(공급자만 환경 변수·격리 프로필로 바꾼다). API 토큰 모드는 적용하지 않는다.
    const adapter = deps.adapters.get(cli === DEEPSEEK_CLI_ID ? 'claude' : cli);
    const defaultCommand = adapter === undefined ? null : deps.resolveExecutable(adapter.executableName);
    const fallbackCommand = adapter === undefined || defaultCommand !== null || overrideCommand !== null ? null
      : (FALLBACK_EXECUTABLE_NAMES[cli === DEEPSEEK_CLI_ID ? 'claude' : cli] ?? [])
        .map((name) => deps.resolveExecutable(name)).find((found): found is string => found !== null) ?? null;
    const command = overrideCommand ?? defaultCommand ?? fallbackCommand;
    const makeProbeVersion = (targetAdapter: Pick<AiStroCliAdapter, 'probeVersion'>) => {
      if (overrideCommand !== null && deps.runVersion !== undefined) {
        const runVersion = deps.runVersion;
        return async () => {
          const result = await runVersion(overrideCommand, ['--version']);
          return result.exitCode === 0 ? parseVersion(result.output) : null;
        };
      }
      // 어댑터의 버전 확인은 기본 이름만 찾는다. 폴백 파일은 직접 확인한다.
      if (fallbackCommand !== null && deps.runVersion !== undefined) {
        const runVersion = deps.runVersion;
        return async () => {
          const probe = wrapForWindows(fallbackCommand, ['--version'], deps.comSpec ?? deps.env['ComSpec'] ?? 'cmd.exe');
          const result = await runVersion(probe.command, probe.args);
          return result.exitCode === 0 ? parseVersion(result.output) : null;
        };
      }
      return async () => (await targetAdapter.probeVersion()).version;
    };
    if (cli === DEEPSEEK_CLI_ID) {
      if (adapter === undefined || command === null) throw new Error(DEEPSEEK_CLAUDE_MISSING);
      if (resolveProvider({ env: liveEnv }) === null) throw new Error(DEEPSEEK_KEY_MISSING);
      if (deps.deepseekProfileDir === undefined) throw new Error('딥시크 프로필 위치가 정해지지 않았습니다.');
      const deepseekPrepareMcpConfig = claudePrepareMcpConfig(deps, false, sessionContext);
      const diagnosticsDir = path.join(process.env.APPDATA ? path.join(process.env.APPDATA, 'AI-Stro') :
        path.dirname(deps.deepseekProfileDir), 'deepseek-diagnostics');
      const store = createDeepSeekTelemetryStore({ dir: diagnosticsDir });
      const sessionId = randomUUID();
      const telemetry = (event: DeepSeekTelemetryEvent) => store.record({ ...event, sessionId });
      return new ClaudeStreamJsonDriver({
        ...delegationContext,
        command, probeVersion: makeProbeVersion(adapter), baseEnv: driverBaseEnv(deps, DEEPSEEK_CLI_ID, false, liveEnv), platform: deps.platform, killTree: deps.killTree, comSpec: deps.comSpec,
        pluginDirs: deps.resolvePluginDirs?.(cli, sessionContext),
        // 딥시크 응답에는 Claude 구독 한도 정보가 없으므로 `onRateLimit`(Claude 한도 갱신)을 연결하지 않는다.
        telemetry,
        prepareLaunch: createDeepSeekPrepareLaunch({
          env: liveEnv, profileDir: deps.deepseekProfileDir,
          sessionRole: sessionContext?.role,
          startBridge: options => startAnthropicOpenAiBridge({ ...options, onTelemetry: telemetry }),
        }),
        // TASK-185 · TASK-397: 딥시크는 Computer Use를 항상 끄되(`enabled: false`), 부서 바인딩 외부 MCP 도구함은 `--mcp-config`로 주입한다.
        computerUse: { enabled: false, ...(deepseekPrepareMcpConfig !== undefined ? { prepareMcpConfig: deepseekPrepareMcpConfig } : {}) },
      });
    }
    if (adapter === undefined || command === null) throw new Error(`${cli} 실행 파일을 찾을 수 없습니다.`);
    const useApiToken = cli === 'claude' || cli === 'codex' ? useApiTokenFor(deps, cli, liveEnv) : false;
    const options = {
      onAvailableModels: deps.onAvailableModels && ((models: readonly ProviderModel[]) => deps.onAvailableModels?.(cli, models)),
      command,
      probeVersion: makeProbeVersion(adapter),
      baseEnv: driverBaseEnv(deps, cli, useApiToken, liveEnv),
      platform: deps.platform,
      killTree: deps.killTree,
      comSpec: deps.comSpec,
    };
    switch (cli) {
      case 'claude': {
        const enabled = deps.resolveComputerUse?.('claude') === true;
        const prepareMcpConfig = claudePrepareMcpConfig(deps, enabled, sessionContext);
        let claudeBaseEnv = options.baseEnv;
        const profileDir = deps.claudeApiProfileDir?.trim();
        if (useApiToken && profileDir !== undefined && profileDir !== '') {
          mkdirSync(profileDir, { recursive: true, mode: 0o700 });
          seedClaudeOnboarding(profileDir);
          claudeBaseEnv = withEnvValue(claudeBaseEnv, 'CLAUDE_CONFIG_DIR', profileDir);
        }
        return new ClaudeStreamJsonDriver({
          ...options, baseEnv: claudeBaseEnv, ...(useApiToken ? {} : { onRateLimit: deps.onClaudeRateLimit }),
          pluginDirs: deps.resolvePluginDirs?.(cli, sessionContext),
          ...delegationContext,
          ...(sessionContext?.role === 'Head' ? {
            appendSystemPrompt: [
              ...headSystemRules({ hasBodyRoles: sessionContext.hasBodyRoles === true }),
              '시각 초안·그림·시안을 사용자에게 보여줄 때는 개별 파일을 <!-- PREVIEW: 상대경로 -->로 최대 3개 제시하라. 필요하면 Body가 제출한 비교 HTML을 표시하라.',
              '사용자 결정의 배경과 이유를 쉬운 한국어 4~5문장으로 설명하라. 복잡한 사안에 한해 6~7문장까지 허용한다. 1안·2안·n안에 이어 기타(직접 입력)를 두고, 논안 및 기계적 라벨을 쓰지 말라. 같은 메시지에 <!-- USER-CHOICE: {...} --> 선택 카드 1개를 붙여라.',
              '사용자가 비민감 설정 20종의 변경을 요청하면 코드펜스 밖에 <!-- UI-ACTION: {"showAndroidDockButton":true,"openAndroidDock":true} --> 형식으로 즉시 적용하라.',
              '허용 키는 theme, defaultStartView, officeTimeMode, officeSeasonMode, officeHideBotNames, officeHideRoomNames, officeAnimation, autoListFormat, showAndroidDockButton, openAndroidDock, language, terminalFontSize, notifications, deepResearchMode, autoDispatch, headFailover, awayMode, quotaPollIntervalSec, quotaTiredMaxPct/quotaOverheatedMaxPct, fallbackPlans/planOverrides, claudeCodeMode이다.',
              '권한·안전심사·Computer Use·개발자 모드·API 과금 및 고비용 자동 추천·원격/디스코드·드라이브 백업·로컬 AI·기본 프로젝트 폴더는 차단된다.',
              '프로젝트 진행 중 사용자의 어휘·질문 깊이·피드백에 맞춰 기술 설명 깊이를 유동적으로 조절하라. 초기에는 화면·기능 중심의 쉬운 일상 한국어를 기본으로 하라.',
            ].join(' '),
          } : {}),
          computerUse: { enabled, ...(prepareMcpConfig !== undefined ? { prepareMcpConfig } : {}) },
        });
      }
      case 'codex': {
        const codexMcp = codexMergedMcpServers(deps, sessionContext);
        let codexBaseEnv = options.baseEnv;
        const codexProfileDir = useApiToken ? codexApiProfileDirFor(deps) : null;
        if (codexProfileDir !== null) {
          mkdirSync(codexProfileDir, { recursive: true, mode: 0o700 });
          codexBaseEnv = withEnvValue(codexBaseEnv, 'CODEX_HOME', codexProfileDir);
        }
        return new CodexAppServerDriver({
          ...options, ...delegationContext, baseEnv: codexBaseEnv,
          computerUse: deps.resolveComputerUse?.('codex') === true,
          ...(codexMcp === undefined ? {} : { mcpServers: codexMcp }),
        });
      }
      case 'agy': {
        const agyMcp = acpMergedMcpServers(deps, 'agy', sessionContext);
        return new AgyAcpDriver({ ...options, ...delegationContext, homeDir: deps.homeDir, ...(agyMcp === undefined ? {} : { mcpServers: agyMcp }) });
      }
      case 'copilot': {
        const copilotMcp = acpMergedMcpServers(deps, 'copilot', sessionContext);
        return new CopilotAcpDriver({ ...options, ...delegationContext, ...(copilotMcp === undefined ? {} : { mcpServers: copilotMcp }) });
      }
    }
  };
}
