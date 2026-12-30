/** TASK-260 REQ-1 / TASK-444 REQ-2: updater 모듈 공개 진입점. */
export { createUpdaterService, type InstallResult, type UpdaterDeps, type UpdaterService, type UpdateListener } from './service';
export { assertAllowedUrl, fetchLatestRelease, safeFetch, sha256FromBody, sha256FromDigest, sha256FromLatestYml, sha256FromSums } from './github-releases';
export {
  DifferentialFallbackError,
  MAX_BLOCKMAP_BLOCKS,
  MAX_BLOCKMAP_DECOMPRESSED_BYTES,
  MAX_BLOCKMAP_GZIP_BYTES,
  MAX_RANGE_BYTES,
  downloadWithBlockmap,
  parseBlockmap,
  planDifferentialBlocks,
  readLimitedBytes,
  type BlockEntry,
  type Blockmap,
  type BlockmapFile,
  type DifferentialDownloadOptions,
  type DifferentialDownloadResult,
  type DifferentialOperation,
  type DifferentialPlan,
  type DownloadOperation,
  type FallbackReason,
  type ParseBlockmapOptions,
  type ReuseOperation,
} from './blockmap';
export { compareSemver, isNewerVersion, normalizeVersion, parseSemver, type Semver } from './semver';
export { createLocalBuildWatcher, isAiStroSelfProject } from './local-build-watcher';
export * from './types';
