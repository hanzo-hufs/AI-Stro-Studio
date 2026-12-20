/**
 * TASK-280 REQ-2: 쓰기 도구 분류 + 부서별 `--mcp-config` 최소 스키마 합성.
 * E-STOP 또는 바인딩 0개면 빈 맵. 비밀 env 원문은 합성 결과에 넣지 않는다.
 */
import type {
  McpRoleRuntimeStatus,
  McpToolboxServerView,
  McpToolboxViewPayload,
} from '../../../contracts/ipc-channels';
import { getOfficialPreset, OFFICIAL_PRESETS } from './catalog';
import { detectRequiredEnv, missingRequiredEnvKeys } from './env-detect';
import {
  LOCAL_VERIFY_ESTOP_ENV,
  LOCAL_VERIFY_SERVER_ID,
  LOCAL_VERIFY_SERVER_NAME,
  LOCAL_VERIFY_TOOL_NAMES,
  LOCAL_VERIFY_WORKSPACE_ENV,
  type BuildRoleMcpServersInput,
  type CustomServerSpec,
  type LocalVerifyLaunch,
  type McpServerLaunch,
  type McpToolboxState,
  type OfficialPreset,
  type RoleMcpServersResult,
  type SkippedMcpServer,
} from './types';

const MCP_PREFIX = 'mcp__';
/** 서버 이름에 `_`가 있어도 마지막 `__`로 `mcp__<server>__<tool>`을 가른다. */
const WRITE_VERB_TOKEN = /(?:^|[_-])(?:create|update|delete|remove|push|merge|comment|post|write|edit|click|type|navigate|fill|close|run|execute|fork|submit|publish|send|share|upload|reply|forward|apply|label|move|insert|append|batch|copy|add|set|evaluate|press|drag|scroll|install|grant|revoke)(?:$|[_-])/i;
const EXPLICIT_READ_TOKEN = /(?:^|[_-])(?:get|list|read|search|query|find|describe|resolve|fetch|inspect|check|show|view|diff|log|count)(?:$|[_-])|(?:^|[_-])(?:status|info|snapshot|screenshot|take_screenshot|take_snapshot)$/i;
const LOCAL_VERIFY_SAFE = new Set<string>(LOCAL_VERIFY_TOOL_NAMES);
const LOCAL_VERIFY_SERVERS = new Set<string>([LOCAL_VERIFY_SERVER_ID, LOCAL_VERIFY_SERVER_NAME]);

/**
 * TASK-466 · REQ-1 (DEC-551): MCP 자식 프로세스에 무심코 상속되면 안 되는
 * AI-Stro 내부 토큰 및 타 AI·외부 서비스 비밀 환경변수 일괄 차단 목록.
 * 단, 해당 MCP 서버의 `requiredEnv`에 명시된 키는 예외로 유지한다.
 */
export const MCP_SENSITIVE_STRIP_ENV_KEYS: readonly string[] = [
  'AISTRO_UPDATE_TOKEN',
  'AISTRO_GROK_BRIDGE_TOKEN',
  'AISTRO_GROK_BRIDGE_URL',
  'DISCORD_BOT_TOKEN',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'AZURE_OPENAI_API_KEY',
  'XAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'PERPLEXITY_API_KEY',
  'NOTION_API_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'COPILOT_GITHUB_TOKEN',
  'GITHUB_PERSONAL_ACCESS_TOKEN',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'SLACK_BOT_TOKEN',
];

const MCP_SENSITIVE_STRIP_UPPER = new Set<string>(
  MCP_SENSITIVE_STRIP_ENV_KEYS.map((key) => key.toUpperCase()),
);

/**
 * 외부·내장 MCP 자식 프로세스 스폰용 환경변수를 정제한다.
 * `MCP_SENSITIVE_STRIP_ENV_KEYS`에 속한 키를 대소문자 무시로 제거하되,
 * 해당 MCP 서버가 `requiredEnv`로 명시 요구한 키는 보존한다. 원본 객체는 변경하지 않는다.
 */
export function sanitizeMcpChildEnv(
  env: Readonly<Record<string, string | undefined>>,
  requiredEnv: readonly string[] = [],
): Record<string, string> {
  const requiredUpper = new Set<string>(requiredEnv.map((key) => key.toUpperCase()));
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (MCP_SENSITIVE_STRIP_UPPER.has(upper) && !requiredUpper.has(upper)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

export interface ParsedMcpToolName {
  readonly serverId: string;
  readonly tool: string;
}

export function parseMcpToolName(toolName: string): ParsedMcpToolName | null {
  if (typeof toolName !== 'string' || !toolName.startsWith(MCP_PREFIX)) return null;
  const rest = toolName.slice(MCP_PREFIX.length);
  const sep = rest.lastIndexOf('__');
  if (sep <= 0 || sep + 2 >= rest.length) return null;
  return { serverId: rest.slice(0, sep), tool: rest.slice(sep + 2) };
}

function isLocalVerifySafeRead(serverId: string, tool: string): boolean {
  return LOCAL_VERIFY_SERVERS.has(serverId) && LOCAL_VERIFY_SAFE.has(tool);
}

/**
 * 외부 MCP 쓰기(사용자 승인 필수)인가. `ai_stro_local_verify`/`local-verify`의 읽기 3종만 예외.
 * 쓰기 동사 토큰이 있거나, 명시적 읽기 접두/이름이 아닌 미분류 `mcp__*`는 fail-closed `true`.
 */
export function isExternalMcpWriteTool(toolName: string): boolean {
  if (typeof toolName !== 'string' || toolName.length === 0) return false;
  if (!toolName.startsWith(MCP_PREFIX)) return false;
  const parsed = parseMcpToolName(toolName);
  if (parsed === null) return true;
  if (isLocalVerifySafeRead(parsed.serverId, parsed.tool)) return false;
  if (WRITE_VERB_TOKEN.test(parsed.tool)) return true;
  if (EXPLICIT_READ_TOKEN.test(parsed.tool)) return false;
  return true;
}

function boundIds(state: McpToolboxState, projectId: string, roleKey: string): readonly string[] {
  return state.roleBindings[projectId]?.[roleKey] ?? [];
}

function isEnabled(state: McpToolboxState, serverId: string): boolean {
  return state.enabled[serverId] === true;
}

function resolveSpec(state: McpToolboxState, serverId: string): OfficialPreset | CustomServerSpec | undefined {
  return getOfficialPreset(serverId) ?? state.customServers.find((server) => server.id === serverId);
}

function localVerifyLaunch(launch: LocalVerifyLaunch): McpServerLaunch {
  return {
    command: launch.execPath,
    args: [launch.entryScriptPath],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      [LOCAL_VERIFY_ESTOP_ENV]: launch.estopFilePath,
      [LOCAL_VERIFY_WORKSPACE_ENV]: launch.workspaceRoot,
    },
  };
}

function launchOf(
  spec: OfficialPreset | CustomServerSpec,
  localVerify: LocalVerifyLaunch | undefined,
): McpServerLaunch | 'missing-launch' {
  if (spec.id === LOCAL_VERIFY_SERVER_ID) {
    if (localVerify === undefined) return 'missing-launch';
    return localVerifyLaunch(localVerify);
  }
  return { command: spec.command, args: [...spec.args] };
}

export function buildRoleMcpServers(input: BuildRoleMcpServersInput): RoleMcpServersResult {
  if (input.estop === true) {
    return { mcpServers: {}, skipped: [{ serverId: '*', reason: 'estop' }] };
  }
  const bound = boundIds(input.state, input.projectId, input.roleKey);
  if (bound.length === 0) return { mcpServers: {}, skipped: [] };

  const mcpServers: Record<string, McpServerLaunch> = {};
  const skipped: SkippedMcpServer[] = [];

  for (const serverId of bound) {
    if (!isEnabled(input.state, serverId)) {
      skipped.push({ serverId, reason: 'disabled' });
      continue;
    }
    const spec = resolveSpec(input.state, serverId);
    if (spec === undefined) {
      skipped.push({ serverId, reason: 'unknown' });
      continue;
    }
    const missing = missingRequiredEnvKeys(spec.requiredEnv, input.env);
    if (missing.length > 0) {
      skipped.push({ serverId, reason: 'missing-env', envKeys: missing });
      continue;
    }
    const launch = launchOf(spec, input.localVerify);
    if (launch === 'missing-launch') {
      skipped.push({ serverId, reason: 'missing-launch' });
      continue;
    }
    mcpServers[serverId] = launch;
  }

  return { mcpServers, skipped };
}

export interface ComputeRoleMcpStatusesInput {
  readonly estop: boolean;
  readonly state: McpToolboxState;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly projectId?: string | null;
  readonly localVerify?: LocalVerifyLaunch;
}

/**
 * TASK-397 (DEC-519): 프로젝트·부서별 실제 MCP 연결(`active`) 및 건너뜀 사유(`skipped`)를 실시간 계산한다.
 * 비밀 env 원문은 어떤 필드에도 포함하지 않는다.
 */
export function computeRoleMcpStatuses(
  input: ComputeRoleMcpStatusesInput,
): Readonly<Record<string, Readonly<Record<string, McpRoleRuntimeStatus>>>> {
  const projectIds =
    typeof input.projectId === 'string' && input.projectId !== ''
      ? (Object.hasOwn(input.state.roleBindings, input.projectId) ? [input.projectId] : [])
      : Object.keys(input.state.roleBindings);

  const statuses: Record<string, Record<string, McpRoleRuntimeStatus>> = {};
  for (const projectId of projectIds) {
    const roles = input.state.roleBindings[projectId];
    if (roles === undefined) continue;
    const byRole: Record<string, McpRoleRuntimeStatus> = {};
    for (const roleKey of Object.keys(roles)) {
      const built = buildRoleMcpServers({
        estop: input.estop,
        projectId,
        roleKey,
        state: input.state,
        env: input.env,
        localVerify: input.localVerify,
      });
      byRole[roleKey] = {
        active: Object.keys(built.mcpServers),
        skipped: built.skipped,
      };
    }
    statuses[projectId] = byRole;
  }
  return statuses;
}

export interface BuildMcpToolboxViewInput {
  readonly state: McpToolboxState;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly estop: boolean;
  readonly projectId?: string | null;
  readonly localVerify?: LocalVerifyLaunch;
}

/**
 * TASK-397 (DEC-519): 렌더러 `McpToolboxViewPayload` 생성 헬퍼.
 * 9종 공식 프리셋 메타(`free`/`useCases`/`providedTools`/`envSetupHint`) + 커스텀 서버 + 부서별 실시간 `roleStatuses`를 반환한다.
 */
export function buildMcpToolboxView(input: BuildMcpToolboxViewInput): McpToolboxViewPayload {
  const presetViews: McpToolboxServerView[] = OFFICIAL_PRESETS.map((preset) => ({
    id: preset.id,
    title: preset.title,
    description: preset.description,
    preset: true,
    enabled: input.state.enabled[preset.id] === true,
    requiredEnv: preset.requiredEnv,
    envPresent: detectRequiredEnv(preset.requiredEnv, input.env),
    hasWriteTools: preset.hasWriteTools,
    local: preset.id === LOCAL_VERIFY_SERVER_ID,
    command: preset.command,
    args: preset.args,
    free: preset.free,
    useCases: preset.useCases,
    providedTools: preset.providedTools,
    ...(preset.envSetupHint === undefined ? {} : { envSetupHint: preset.envSetupHint }),
  }));

  const customViews: McpToolboxServerView[] = input.state.customServers.map((custom) => ({
    id: custom.id,
    title: custom.id,
    description: '사용자 추가 stdio MCP 서버',
    preset: false,
    enabled: input.state.enabled[custom.id] === true,
    requiredEnv: custom.requiredEnv,
    envPresent: detectRequiredEnv(custom.requiredEnv, input.env),
    hasWriteTools: custom.hasWriteTools,
    local: false,
    command: custom.command,
    args: custom.args,
  }));

  const projectId = typeof input.projectId === 'string' && input.projectId !== '' ? input.projectId : null;
  const roleBindings: Record<string, Readonly<Record<string, readonly string[]>>> =
    projectId !== null
      ? { [projectId]: input.state.roleBindings[projectId] ?? {} }
      : { ...input.state.roleBindings };

  return {
    servers: [...presetViews, ...customViews],
    roleBindings,
    roleStatuses: computeRoleMcpStatuses(input),
  };
}
