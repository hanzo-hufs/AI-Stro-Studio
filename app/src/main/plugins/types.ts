/**
 * TASK-500 (DEC-559 Beta 2.0.0): 전역·프로젝트 플러그인 관리 코어 타입 정의.
 */

export type PluginScope = 'global' | 'project';
export type PluginOrigin = 'downloaded' | 'imported';
export type PluginSourceKind = 'github' | 'local' | 'pc-import';
export type PluginTargetCli = 'all' | 'agy' | 'claude' | 'codex' | 'copilot' | 'grok' | 'deepseek';
export type PluginEntryKind = 'plugin' | 'skill' | 'bundle';
export type PcPluginSourceCli = 'agy' | 'claude' | 'codex' | 'copilot' | 'agents';

export interface ManagedPluginEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly scope: PluginScope;
  readonly projectPath?: string;
  readonly origin: PluginOrigin;
  readonly sourceKind: PluginSourceKind;
  readonly sourceRef: string;
  readonly targetClis: readonly PluginTargetCli[];
  readonly enabled: boolean;
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly storageRelPath: string;
  readonly entryKind: PluginEntryKind;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly manifestSha256: string;
}

export interface DiscoveredPcPlugin {
  readonly candidateId: string;
  readonly name: string;
  readonly description: string;
  readonly sourceCli: PcPluginSourceCli;
  readonly sourcePath: string;
  readonly entryKind: PluginEntryKind;
  readonly alreadyImported: boolean;
  readonly fileCount: number;
  readonly totalBytes: number;
}

export interface ScanPcPluginsOptions {
  readonly homeDir?: string;
  readonly existingSourceRefs?: ReadonlySet<string>;
}

export interface GitHubPluginDownloadInput {
  readonly repoUrl: string;
  readonly destDir: string;
}

export type GitHubPluginDownloader = (input: GitHubPluginDownloadInput) => Promise<void>;

export interface PluginStoreDeps {
  readonly userDataDir: string;
  readonly downloader?: GitHubPluginDownloader;
  readonly now?: () => number;
}

export interface ListPluginsInput {
  readonly scope?: PluginScope;
  readonly projectPath?: string;
}

export interface ImportPcPluginCandidate {
  readonly name: string;
  readonly description: string;
  readonly sourceCli: PcPluginSourceCli;
  readonly sourcePath: string;
  readonly entryKind: PluginEntryKind;
}

export interface ImportFromPcInput {
  readonly candidates: readonly ImportPcPluginCandidate[];
  readonly scope: PluginScope;
  readonly projectPath?: string;
  readonly targetClis?: readonly PluginTargetCli[];
}

export interface InstallPluginInput {
  readonly source: string;
  readonly scope: PluginScope;
  readonly projectPath?: string;
  readonly name?: string;
  readonly targetClis?: readonly PluginTargetCli[];
}

export interface SetPluginEnabledInput {
  readonly pluginId: string;
  readonly scope: PluginScope;
  readonly enabled: boolean;
  readonly projectPath?: string;
}

export interface MovePluginScopeInput {
  readonly pluginId: string;
  readonly fromScope: PluginScope;
  readonly toScope: PluginScope;
  readonly projectPath: string;
}

export interface RemovePluginInput {
  readonly pluginId: string;
  readonly scope: PluginScope;
  readonly projectPath?: string;
}

export interface BuildActivePluginPromptContextInput {
  readonly scope?: PluginScope;
  readonly projectPath?: string;
  readonly targetCli?: PluginTargetCli;
  readonly maxBytes?: number;
}

export interface SafeCopyLimits {
  readonly maxDepth?: number;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
}

export interface SafeCopyResult {
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly manifestSha256: string;
  readonly skippedCount: number;
}

export interface HeadPluginInstallPromptInput {
  readonly source: string;
  readonly scope: PluginScope;
  readonly projectName?: string;
}

export interface HeadPluginInstallMarker {
  readonly source: string;
  readonly scope: PluginScope;
}

export interface PluginStore {
  listPlugins(input?: ListPluginsInput): Promise<ManagedPluginEntry[]>;
  listActivePluginDirsSync(input?: { readonly projectPath?: string; readonly targetCli?: PluginTargetCli }): readonly string[];
  importFromPc(input: ImportFromPcInput): Promise<ManagedPluginEntry[]>;
  installPlugin(input: InstallPluginInput): Promise<ManagedPluginEntry>;
  setPluginEnabled(input: SetPluginEnabledInput): Promise<ManagedPluginEntry>;
  movePluginScope(input: MovePluginScopeInput): Promise<ManagedPluginEntry>;
  removePlugin(input: RemovePluginInput): Promise<{ readonly removed: boolean }>;
  buildActivePluginPromptContext(input?: BuildActivePluginPromptContextInput): Promise<string>;
}
