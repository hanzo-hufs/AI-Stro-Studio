/**
 * TASK-280: 외부 MCP 도구함 백엔드 코어 배럴.
 * Wave 1은 이 모듈만 노출한다. IPC·렌더러 배선은 후속 작업.
 */
export {
  OFFICIAL_PRESETS, getOfficialPreset, isPresetEnabledByDefault, officialPresetIds,
} from './catalog';
export { detectRequiredEnv, missingRequiredEnvKeys } from './env-detect';
export { createMcpToolboxStore, validateCustomServerSpec, isServerKnown } from './store';
export {
  buildRoleMcpServers,
  buildMcpToolboxView,
  computeRoleMcpStatuses,
  isExternalMcpWriteTool,
  type BuildMcpToolboxViewInput,
  type ComputeRoleMcpStatusesInput,
} from './policy';
export {
  testMcpServerConnection,
  DEFAULT_MCP_TEST_TIMEOUT_MS,
  type TestMcpServerConnectionInput,
} from './connection-test';
export {
  writeMergedClaudeMcpConfig, roleMcpConfigHash, MCP_CONFIGS_DIR_NAME,
  type DesktopMcpEntry, type WriteMergedClaudeMcpConfigInput,
} from './claude-config';
export {
  createLocalVerifyServer, isLocalVerifyEstopActive, runLocalVerifyStdio, LOCAL_VERIFY_TOOLS,
} from './local-verify-server';
export {
  CUSTOM_SERVER_ID_PATTERN,
  FILE_HASH_MAX_BYTES,
  JSON_VALIDATE_MAX_BYTES,
  LOCAL_VERIFY_ESTOP_ENV,
  LOCAL_VERIFY_SERVER_ID,
  LOCAL_VERIFY_SERVER_NAME,
  LOCAL_VERIFY_TOOL_NAMES,
  LOCAL_VERIFY_WORKSPACE_ENV,
  MCP_TOOLBOX_FILE_NAME,
  MCP_TOOLBOX_SCHEMA_VERSION,
  MCP_WRITE_VERBS,
  MAX_RPC_FRAME_BYTES,
  OFFICIAL_PRESET_IDS,
  SHELL_META,
  WORKSPACE_STATS_MAX_FILES,
  emptyMcpToolboxState,
  isOfficialPresetId,
  type BuildRoleMcpServersInput,
  type CustomServerSpec,
  type EnvPresence,
  type LocalVerifyLaunch,
  type McpServerLaunch,
  type McpToolboxState,
  type OfficialPreset,
  type OfficialPresetId,
  type RoleMcpServersResult,
  type SkippedMcpServer,
} from './types';
