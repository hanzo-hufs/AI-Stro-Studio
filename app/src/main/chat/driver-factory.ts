import path from 'node:path';
import { DEEPSEEK_CLI_ID, GROK_CLI_ID, type AnyCliId, type CliId } from '../../../contracts/cli-adapter';
import type { ApiTokenCliId, ApiTokenMode } from '../../../contracts/ipc-channels';
import type { ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import type { AiStroCliAdapter } from '../adapters';
import { parseVersion } from '../adapters/common';
import type { VersionRunner } from '../adapters/types';
import { resolveProvider } from '../deepseek';
import {
  AgyAcpDriver, ClaudeStreamJsonDriver, CodexAppServerDriver, CopilotAcpDriver, DEEPSEEK_CLAUDE_MISSING, DEEPSEEK_KEY_MISSING, GrokAcpDriver, createDeepSeekPrepareLaunch,
  detectApiKeys, filterDriverEnvForCli, shouldUseApiToken,
  type ClaudeStreamJsonDriverDeps, type ProcessTreeKiller,
} from '../protocol';

/** TASK-156: Grok Build 실행 파일 이름 후보(Windows). 첫 번째로 찾은 것을 쓴다. */
export const GROK_EXECUTABLE_NAMES = ['grok.exe', 'grok.cmd'] as const;
/** TASK-156: Grok이 설치되어 있지 않을 때의 안내(드라이버를 만들지 않는다). */
export const GROK_MISSING = 'Grok Build(grok) 실행 파일을 찾을 수 없습니다. 공식 grok CLI를 설치하고 로그인한 뒤 다시 시도해 주세요.';

interface ProtocolDriverFactoryDeps {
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

function useApiTokenFor(deps: ProtocolDriverFactoryDeps, cli: ApiTokenCliId): boolean {
  const resolved = deps.resolveApiTokenMode?.(cli) ?? { mode: 'off' as const, exhausted: false };
  // Extra Usage(Claude OAuth overage)는 키가 없으면 주입하지 않는다. 기존 OAuth 프로필 그대로 실행한다.
  return shouldUseApiToken({
    mode: resolved.mode,
    exhausted: resolved.exhausted,
    keyPresent: detectApiKeys(deps.env)[cli],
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
): Record<string, string | undefined> {
  return applyClaudeCodeModeEnv(cli, filterDriverEnvForCli(cli, deps.env, useApiToken), deps.resolveClaudeCodeMode);
}

/** TASK-288 · TASK-397: 세션을 열 때 넘기는 부서 MCP·Computer Use 컨텍스트. 생략하면 `resolveRoleMcpContext` 폴백. */
export interface DriverSessionContext {
  readonly projectId?: string;
  readonly roleKey?: string;
  readonly workspaceRoot?: string;
  readonly sessionId?: string;
}

export type ProtocolDriverFactory = (cli: AnyCliId, sessionContext?: DriverSessionContext) => ProtocolSessionDriver;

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

type AcpMcpServer = {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
};

type CodexMcpSpec = {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
};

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
  return Object.keys(merged).length === 0 ? undefined : merged;
}

function claudePrepareMcpConfig(
  deps: ProtocolDriverFactoryDeps,
  computerUse: boolean,
  sessionContext?: DriverSessionContext,
): (() => Promise<string | null>) | undefined {
  if (deps.isEstopActive?.() === true) return undefined;
  if (deps.prepareRoleMcpConfig !== undefined) {
    const prepareRole = deps.prepareRoleMcpConfig;
    const ctx = roleMcpContext(deps, sessionContext);
    return async () => {
      if (deps.isEstopActive?.() === true) return null;
      const filePath = prepareRole({
        projectId: ctx.projectId,
        roleKey: ctx.roleKey,
        workspaceRoot: ctx.workspaceRoot,
        computerUse,
      });
      if (typeof filePath === 'string' && filePath.trim() !== '') return filePath;
      if (computerUse && deps.prepareClaudeDesktopMcp !== undefined) return deps.prepareClaudeDesktopMcp();
      return null;
    };
  }
  if (computerUse && deps.prepareClaudeDesktopMcp !== undefined) {
    const prepareDesktop = deps.prepareClaudeDesktopMcp;
    return async () => (deps.isEstopActive?.() === true ? null : prepareDesktop());
  }
  return undefined;
}

function resolveOverrideExecutable(
  deps: ProtocolDriverFactoryDeps,
  cli: AnyCliId,
): string | null {
  const raw = deps.resolveCliOverride?.(cli)?.executablePath;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

export function createProtocolDriverFactory(deps: ProtocolDriverFactoryDeps): ProtocolDriverFactory {
  return (cli, sessionContext) => {
    const overrideCommand = resolveOverrideExecutable(deps, cli);
    // TASK-156(DEC-191·DEC-219): Grok은 어댑터 없이 `GrokAcpDriver`(ACP + failClosed 훅 브리지 + 격리 프로필)로만 구동한다.
    // TASK-181: API 모드면 auth.json이 없는 `grok-api-profile`로 분리하고, 아니면 구독 프로필을 쓴다.
    if (cli === GROK_CLI_ID) {
      const command = overrideCommand
        ?? GROK_EXECUTABLE_NAMES.map((name) => deps.resolveExecutable(name)).find((found): found is string => found !== null)
        ?? null;
      if (command === null) throw new Error(GROK_MISSING);
      if (deps.grokProfileDir === undefined) throw new Error('Grok 프로필 위치가 정해지지 않았습니다.');
      const runVersion = deps.runVersion;
      const useApiToken = useApiTokenFor(deps, 'grok');
      const grokMcp = acpMergedMcpServers(deps, 'grok', sessionContext);
      return new GrokAcpDriver({
        command,
        profileDir: useApiToken ? path.join(path.dirname(path.resolve(deps.grokProfileDir)), 'grok-api-profile') : deps.grokProfileDir,
        probeVersion: async () => {
          if (runVersion === undefined) return null;
          const result = await runVersion(command, ['--version']);
          return result.exitCode === 0 ? parseVersion(result.output) : null;
        },
        baseEnv: driverBaseEnv(deps, GROK_CLI_ID, useApiToken), platform: deps.platform, killTree: deps.killTree, comSpec: deps.comSpec,
        ...(grokMcp === undefined ? {} : { mcpServers: grokMcp }),
      });
    }
    // 딥시크는 claude 실행 파일·어댑터를 그대로 쓴다(공급자만 환경 변수·격리 프로필로 바꾼다). API 토큰 모드는 적용하지 않는다.
    const adapter = deps.adapters.get(cli === DEEPSEEK_CLI_ID ? 'claude' : cli);
    const defaultCommand = adapter === undefined ? null : deps.resolveExecutable(adapter.executableName);
    const command = overrideCommand ?? defaultCommand;
    const makeProbeVersion = (targetAdapter: Pick<AiStroCliAdapter, 'probeVersion'>) => {
      if (overrideCommand !== null && deps.runVersion !== undefined) {
        const runVersion = deps.runVersion;
        return async () => {
          const result = await runVersion(overrideCommand, ['--version']);
          return result.exitCode === 0 ? parseVersion(result.output) : null;
        };
      }
      return async () => (await targetAdapter.probeVersion()).version;
    };
    if (cli === DEEPSEEK_CLI_ID) {
      if (adapter === undefined || command === null) throw new Error(DEEPSEEK_CLAUDE_MISSING);
      if (resolveProvider({ env: deps.env }) === null) throw new Error(DEEPSEEK_KEY_MISSING);
      if (deps.deepseekProfileDir === undefined) throw new Error('딥시크 프로필 위치가 정해지지 않았습니다.');
      const deepseekPrepareMcpConfig = claudePrepareMcpConfig(deps, false, sessionContext);
      return new ClaudeStreamJsonDriver({
        command, probeVersion: makeProbeVersion(adapter), baseEnv: driverBaseEnv(deps, DEEPSEEK_CLI_ID, false), platform: deps.platform, killTree: deps.killTree, comSpec: deps.comSpec,
        // 딥시크 응답에는 Claude 구독 한도 정보가 없으므로 `onRateLimit`(Claude 한도 갱신)을 연결하지 않는다.
        prepareLaunch: createDeepSeekPrepareLaunch({ env: deps.env, profileDir: deps.deepseekProfileDir }),
        // TASK-185 · TASK-397: 딥시크는 Computer Use를 항상 끄되(`enabled: false`), 부서 바인딩 외부 MCP 도구함은 `--mcp-config`로 주입한다.
        computerUse: { enabled: false, ...(deepseekPrepareMcpConfig !== undefined ? { prepareMcpConfig: deepseekPrepareMcpConfig } : {}) },
      });
    }
    if (adapter === undefined || command === null) throw new Error(`${cli} 실행 파일을 찾을 수 없습니다.`);
    const useApiToken = cli === 'claude' || cli === 'codex' ? useApiTokenFor(deps, cli) : false;
    const options = {
      command,
      probeVersion: makeProbeVersion(adapter),
      baseEnv: driverBaseEnv(deps, cli, useApiToken),
      platform: deps.platform,
      killTree: deps.killTree,
      comSpec: deps.comSpec,
    };
    switch (cli) {
      case 'claude': {
        const enabled = deps.resolveComputerUse?.('claude') === true;
        const prepareMcpConfig = claudePrepareMcpConfig(deps, enabled, sessionContext);
        return new ClaudeStreamJsonDriver({
          ...options, ...(useApiToken ? {} : { onRateLimit: deps.onClaudeRateLimit }),
          computerUse: { enabled, ...(prepareMcpConfig !== undefined ? { prepareMcpConfig } : {}) },
        });
      }
      case 'codex': {
        const codexMcp = codexMergedMcpServers(deps, sessionContext);
        return new CodexAppServerDriver({
          ...options,
          computerUse: deps.resolveComputerUse?.('codex') === true,
          ...(codexMcp === undefined ? {} : { mcpServers: codexMcp }),
        });
      }
      case 'agy': {
        const agyMcp = acpMergedMcpServers(deps, 'agy', sessionContext);
        return new AgyAcpDriver({ ...options, homeDir: deps.homeDir, ...(agyMcp === undefined ? {} : { mcpServers: agyMcp }) });
      }
      case 'copilot': {
        const copilotMcp = acpMergedMcpServers(deps, 'copilot', sessionContext);
        return new CopilotAcpDriver({ ...options, ...(copilotMcp === undefined ? {} : { mcpServers: copilotMcp }) });
      }
    }
  };
}
