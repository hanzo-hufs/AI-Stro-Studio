/**
 * TASK-280: 부서별 외부 MCP 도구함 공유 타입.
 * 비밀 환경변수 원문은 어떤 필드에도 담지 않는다.
 */

export const MCP_TOOLBOX_SCHEMA_VERSION = 1 as const;
export const MCP_TOOLBOX_FILE_NAME = 'mcp-toolbox.json';
export const LOCAL_VERIFY_SERVER_ID = 'local-verify';
export const LOCAL_VERIFY_SERVER_NAME = 'ai_stro_local_verify';
export const LOCAL_VERIFY_ESTOP_ENV = 'AISTRO_MCP_ESTOP_FILE';
export const LOCAL_VERIFY_WORKSPACE_ENV = 'AISTRO_MCP_WORKSPACE_ROOT';

export const OFFICIAL_PRESET_IDS = [
  'perplexity',
  'github',
  'context7',
  'playwright',
  'notion',
  'fetch',
  'chrome-devtools',
  'memory',
  'local-verify',
] as const;

export type OfficialPresetId = (typeof OFFICIAL_PRESET_IDS)[number];

export const LOCAL_VERIFY_TOOL_NAMES = ['workspace_stats', 'file_hash', 'json_validate'] as const;
export type LocalVerifyToolName = (typeof LOCAL_VERIFY_TOOL_NAMES)[number];

export const MCP_WRITE_VERBS = [
  'create', 'update', 'delete', 'push', 'merge', 'comment', 'post',
  'write', 'edit', 'click', 'type', 'navigate', 'submit', 'publish', 'send',
] as const;

export const CUSTOM_SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/;
export const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
/** 실행 파일·인자에서 거부하는 셸 메타문자·제어문자. */
export const SHELL_META = /[\x00-\x1f\x7f;&|`$<>(){}!#*?~'"^%]/;

export const WORKSPACE_STATS_MAX_FILES = 2_000;
export const FILE_HASH_MAX_BYTES = 50 * 1024 * 1024;
export const JSON_VALIDATE_MAX_BYTES = 5 * 1024 * 1024;
export const MAX_RPC_FRAME_BYTES = 32 * 1024;

export interface OfficialPreset {
  readonly id: OfficialPresetId;
  readonly title: string;
  readonly description: string;
  readonly requiredEnv: readonly string[];
  readonly hasWriteTools: boolean;
  readonly enabledByDefault: false;
  readonly command: string;
  readonly args: readonly string[];
  readonly free: boolean;
  readonly useCases: readonly string[];
  readonly providedTools: readonly string[];
  readonly envSetupHint?: string;
}

export interface CustomServerSpec {
  readonly id: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly requiredEnv: readonly string[];
  readonly hasWriteTools: boolean;
}

export interface McpToolboxState {
  readonly version: typeof MCP_TOOLBOX_SCHEMA_VERSION;
  readonly enabled: Readonly<Record<string, boolean>>;
  readonly customServers: readonly CustomServerSpec[];
  readonly roleBindings: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

export interface McpServerLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface SkippedMcpServer {
  readonly serverId: string;
  readonly reason: 'estop' | 'disabled' | 'unbound' | 'missing-env' | 'missing-launch' | 'unknown';
  readonly envKeys?: readonly string[];
}

export interface RoleMcpServersResult {
  readonly mcpServers: Readonly<Record<string, McpServerLaunch>>;
  readonly skipped: readonly SkippedMcpServer[];
}

export interface LocalVerifyLaunch {
  readonly execPath: string;
  readonly entryScriptPath: string;
  readonly workspaceRoot: string;
  readonly estopFilePath: string;
}

export interface BuildRoleMcpServersInput {
  readonly estop: boolean;
  readonly projectId: string;
  readonly roleKey: string;
  readonly state: McpToolboxState;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly localVerify?: LocalVerifyLaunch;
}

export interface EnvPresence {
  readonly [name: string]: boolean;
}

export function emptyMcpToolboxState(): McpToolboxState {
  return { version: MCP_TOOLBOX_SCHEMA_VERSION, enabled: {}, customServers: [], roleBindings: {} };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isOfficialPresetId(id: string): id is OfficialPresetId {
  return (OFFICIAL_PRESET_IDS as readonly string[]).includes(id);
}
