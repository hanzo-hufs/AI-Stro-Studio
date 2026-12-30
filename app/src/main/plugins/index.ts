/**
 * TASK-500 (DEC-559 Beta 2.0.0): 플러그인 관리 코어 공개 API 배럴.
 */
export * from './types.js';
export {
  PLUGIN_MAX_BYTES,
  PLUGIN_MAX_FILES,
  PLUGIN_SCAN_MAX_DEPTH,
  PLUGIN_SCAN_MAX_ENTRIES_PER_ROOT,
  extractPluginMetadata,
  isIgnoredDirectoryName,
  isPathInside,
  isSecretFileName,
  isUnsafeEntryName,
  parseSkillFrontmatter,
  scanPcPlugins,
} from './scanner.js';
export {
  copyDirectorySafe,
  createPluginStore,
  parseGitHubRepoSource,
  sanitizePluginSlug,
} from './store.js';
export {
  buildHeadPluginInstallPrompt,
  parseHeadPluginInstallMarker,
} from './head-install.js';
