/**
 * TASK-500 (DEC-559 Beta 2.0.0): 읽기 전용 PC 플러그인 스캐너 및 공통 보안 필터.
 * 원본 CLI 폴더는 읽기 전용으로만 조회하며 심볼릭링크·비밀파일·.git·node_modules를 제외한다.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DiscoveredPcPlugin,
  PcPluginSourceCli,
  PluginEntryKind,
  ScanPcPluginsOptions,
} from './types.js';

export const PLUGIN_SCAN_MAX_DEPTH = 6;
export const PLUGIN_SCAN_MAX_ENTRIES_PER_ROOT = 200;
export const PLUGIN_MAX_ENTRIES = 2000;
export const PLUGIN_MAX_FILES = 500;
export const PLUGIN_MAX_BYTES = 25 * 1024 * 1024; // 25 MiB

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

const IGNORED_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '.aws',
  '.ssh',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
  '__pycache__',
]);

const SECRET_EXACT_NAMES = new Set([
  '.env',
  '.envrc',
  '.kube',
  '.docker',
  '.azure',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
]);

const SECRET_EXTENSIONS = new Set([
  '.pem',
  '.p8',
  '.ppk',
  '.secret',
  '.key',
  '.p12',
  '.pfx',
  '.kdbx',
  '.jks',
  '.keystore',
]);

function normalizeWindowsName(name: string): string {
  return name.normalize('NFC').replace(/[. ]+$/u, '').toLowerCase();
}

export function isWindowsDeviceName(name: string): boolean {
  const base = normalizeWindowsName(name).split('.')[0]?.trimEnd();
  return /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/u.test(base ?? '');
}

export function isUnsafeEntryName(name: string): boolean {
  if (!normalizeWindowsName(name) || /[. ]$/u.test(name) || isWindowsDeviceName(name)) return true;
  if (CONTROL_CHARS.test(name)) return true;
  // Windows ADS(:), 경로 구분자 차단
  if (name.includes(':') || name.includes('/') || name.includes('\\')) return true;
  return false;
}

export function isIgnoredDirectoryName(name: string): boolean {
  return IGNORED_DIR_NAMES.has(normalizeWindowsName(name));
}

export function isSecretFileName(name: string): boolean {
  const lower = normalizeWindowsName(name);
  if (isWindowsDeviceName(lower) || lower.includes('service-account')) return true;
  if (SECRET_EXACT_NAMES.has(lower)) return true;
  if (lower.startsWith('.env.')) return true;
  if (
    lower.startsWith('id_rsa.') ||
    lower.startsWith('id_ed25519.') ||
    lower.startsWith('id_ecdsa.') ||
    lower.startsWith('id_dsa.')
  ) {
    return true;
  }
  if (lower.startsWith('credentials')) return true;
  const ext = path.extname(lower);
  if (ext !== '' && SECRET_EXTENSIONS.has(ext)) return true;
  return false;
}

export function isPathInside(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = path.relative(rootRealPath, candidateRealPath);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

export interface ParsedPluginMetadata {
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly entryKind: PluginEntryKind;
  readonly recognized: boolean;
}

export function safeReadUtf8(filePath: string, maxBytes = 64 * 1024): string | null {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return null;
      const buffer = Buffer.alloc(Math.min(opened.size, maxBytes));
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      return new TextDecoder().decode(buffer.subarray(0, read), { stream: true });
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function parseSkillFrontmatter(markdown: string): { readonly name?: string; readonly description?: string } {
  const trimmed = markdown.replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(trimmed);
  if (!match?.[1]) return {};
  const yaml = match[1];
  let name: string | undefined;
  let description: string | undefined;
  for (const rawLine of yaml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    let value = line.slice(colonIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1).trim();
    }
    if (key === 'name' && value !== '') name = value.slice(0, 120);
    if (key === 'description' && value !== '') description = value.slice(0, 400);
  }
  return { name, description };
}

function tryReadJsonManifest(filePath: string): { readonly name?: string; readonly description?: string; readonly version?: string } | null {
  const raw = safeReadUtf8(filePath);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    const name = typeof rec.name === 'string' && rec.name.trim() !== '' ? rec.name.trim().slice(0, 120) : undefined;
    const description =
      typeof rec.description === 'string' && rec.description.trim() !== ''
        ? rec.description.trim().slice(0, 400)
        : undefined;
    const version =
      typeof rec.version === 'string' && rec.version.trim() !== '' ? rec.version.trim().slice(0, 40) : undefined;
    return { name, description, version };
  } catch {
    return null;
  }
}

export function extractPluginMetadata(dirPath: string, defaultKind: PluginEntryKind = 'plugin'): ParsedPluginMetadata {
  const fallbackName = path.basename(dirPath);

  const jsonCandidates = [
    path.join(dirPath, 'plugin.json'),
    path.join(dirPath, '.claude-plugin', 'plugin.json'),
    path.join(dirPath, 'manifest.json'),
    path.join(dirPath, 'package.json'),
  ];

  for (const candidate of jsonCandidates) {
    const parent = path.dirname(candidate);
    const parentStat = fs.lstatSync(parent, { throwIfNoEntry: false });
    if (!parentStat?.isDirectory() || parentStat.isSymbolicLink()) continue;
    const meta = tryReadJsonManifest(candidate);
    if (meta) {
      return {
        name: meta.name ?? fallbackName,
        description: meta.description ?? '',
        version: meta.version ?? '0.0.0',
        entryKind: defaultKind,
        recognized: true,
      };
    }
  }

  const skillPath = path.join(dirPath, 'SKILL.md');
  const skillRaw = safeReadUtf8(skillPath);
  if (skillRaw !== null) {
    const fm = parseSkillFrontmatter(skillRaw);
    return {
      name: fm.name ?? fallbackName,
      description: fm.description ?? '',
      version: '0.0.0',
      entryKind: 'skill',
      recognized: true,
    };
  }

  // 하위 skills/*/SKILL.md 번들 확인
  const skillsSubdir = path.join(dirPath, 'skills');
  try {
    const st = fs.lstatSync(skillsSubdir);
    if (st.isDirectory() && !st.isSymbolicLink()) {
      const children = fs.opendirSync(skillsSubdir);
      try {
        for (let i = 0; i < 20; i += 1) {
          const child = children.readSync();
          if (!child) break;
            if (!child.isDirectory() || child.isSymbolicLink() || isUnsafeEntryName(child.name)) continue;
            const subSkill = path.join(skillsSubdir, child.name, 'SKILL.md');
            if (safeReadUtf8(subSkill) !== null) {
              return {
                name: fallbackName,
                description: '로컬 스킬 번들',
                version: '0.0.0',
                entryKind: 'bundle',
                recognized: true,
              };
            }
          }
      } finally {
        children.closeSync();
      }
    }
  } catch {
    // 무시
  }

  return {
    name: fallbackName,
    description: '',
    version: '0.0.0',
    entryKind: defaultKind,
    recognized: false,
  };
}

interface DirStats {
  readonly fileCount: number;
  readonly totalBytes: number;
}

function measureDirectorySafe(rootDir: string): DirStats {
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(rootDir);
  } catch {
    return { fileCount: 0, totalBytes: 0 };
  }

  let fileCount = 0;
  let totalBytes = 0;

  let entryCount = 0;
  const walk = (currentDir: string, depth: number) => {
    if (depth > PLUGIN_SCAN_MAX_DEPTH) return;
    const dir = fs.opendirSync(currentDir);
    try {
      while (entryCount < PLUGIN_MAX_ENTRIES && fileCount < PLUGIN_MAX_FILES && totalBytes < PLUGIN_MAX_BYTES) {
        const entry = dir.readSync();
        if (!entry) break;
        entryCount += 1;
        if (isUnsafeEntryName(entry.name) || isSecretFileName(entry.name)) continue;
        const fullPath = path.join(currentDir, entry.name);
        const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
        if (!stat || stat.isSymbolicLink() || !isPathInside(rootReal, fs.realpathSync(fullPath))) continue;
        if (stat.isDirectory() && !isIgnoredDirectoryName(entry.name)) walk(fullPath, depth + 1);
        if (stat.isFile()) {
          fileCount += 1;
          totalBytes += stat.size;
        }
      }
    } finally {
      dir.closeSync();
    }
  };

  try {
    walk(rootDir, 0);
  } catch {
    return { fileCount: 0, totalBytes: 0 };
  }
  return { fileCount, totalBytes };
}

interface ScanTarget {
  readonly relSegments: readonly string[];
  readonly sourceCli: PcPluginSourceCli;
  readonly defaultKind: PluginEntryKind;
}

const DEFAULT_SCAN_TARGETS: readonly ScanTarget[] = [
  { relSegments: ['.gemini', 'config', 'plugins'], sourceCli: 'agy', defaultKind: 'plugin' },
  { relSegments: ['.agents', 'skills'], sourceCli: 'agents', defaultKind: 'skill' },
  { relSegments: ['.claude', 'plugins'], sourceCli: 'claude', defaultKind: 'plugin' },
  { relSegments: ['.claude', 'skills'], sourceCli: 'claude', defaultKind: 'skill' },
  { relSegments: ['.codex', 'plugins'], sourceCli: 'codex', defaultKind: 'plugin' },
  { relSegments: ['.codex', 'skills'], sourceCli: 'codex', defaultKind: 'skill' },
  { relSegments: ['.copilot', 'plugins'], sourceCli: 'copilot', defaultKind: 'plugin' },
  { relSegments: ['.copilot', 'skills'], sourceCli: 'copilot', defaultKind: 'skill' },
];

function normalizeRefPath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function makeCandidateId(sourceCli: PcPluginSourceCli, sourcePath: string): string {
  return crypto
    .createHash('sha256')
    .update(`${sourceCli}:${normalizeRefPath(sourcePath)}`)
    .digest('hex')
    .slice(0, 16);
}

export async function scanPcPlugins(options: ScanPcPluginsOptions = {}): Promise<DiscoveredPcPlugin[]> {
  const homeDir = options.homeDir ? path.resolve(options.homeDir) : os.homedir();
  const normalizedExisting = new Set<string>();
  if (options.existingSourceRefs) {
    for (const ref of options.existingSourceRefs) {
      normalizedExisting.add(ref);
      normalizedExisting.add(normalizeRefPath(ref.startsWith('~/') ? path.join(homeDir, ref.slice(2)) : ref));
    }
  }

  const discovered: DiscoveredPcPlugin[] = [];
  const seenCandidateIds = new Set<string>();

  for (const target of DEFAULT_SCAN_TARGETS) {
    const scanRoot = path.join(homeDir, ...target.relSegments);
    let rootStat: fs.Stats;
    try {
      rootStat = fs.lstatSync(scanRoot);
    } catch {
      continue;
    }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) continue;

    let rootReal: string;
    try {
      rootReal = fs.realpathSync(scanRoot);
    } catch {
      continue;
    }

    const entries: fs.Dirent[] = [];
    try {
      const dir = fs.opendirSync(scanRoot);
      try {
        for (let i = 0; i < PLUGIN_SCAN_MAX_ENTRIES_PER_ROOT; i += 1) {
          const entry = dir.readSync();
          if (!entry) break;
          entries.push(entry);
        }
      } finally {
        dir.closeSync();
      }
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (isUnsafeEntryName(entry.name) || isIgnoredDirectoryName(entry.name) || isSecretFileName(entry.name)) continue;

      const candidatePath = path.join(scanRoot, entry.name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(candidatePath);
      } catch {
        continue;
      }
      if (!st.isDirectory() || st.isSymbolicLink()) continue;

      let candidateReal: string;
      try {
        candidateReal = fs.realpathSync(candidatePath);
      } catch {
        continue;
      }
      if (!isPathInside(rootReal, candidateReal)) continue;

      const meta = extractPluginMetadata(candidatePath, target.defaultKind);
      if (!meta.recognized) continue;

      const stats = measureDirectorySafe(candidatePath);
      if (stats.fileCount === 0) continue;

      const candidateId = makeCandidateId(target.sourceCli, candidatePath);
      if (seenCandidateIds.has(candidateId)) continue;
      seenCandidateIds.add(candidateId);

      const normPath = normalizeRefPath(candidatePath);
      discovered.push({
        candidateId,
        name: meta.name,
        description: meta.description,
        sourceCli: target.sourceCli,
        sourcePath: candidatePath,
        entryKind: meta.entryKind,
        alreadyImported: normalizedExisting.has(normPath) || normalizedExisting.has(normalizeRefPath(candidateReal)),
        fileCount: stats.fileCount,
        totalBytes: stats.totalBytes,
      });
    }
  }

  return discovered.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}
