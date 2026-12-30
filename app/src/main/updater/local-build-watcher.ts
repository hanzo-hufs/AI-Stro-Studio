import { promises as fs } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { compareSemver, normalizeVersion } from './semver';
import { INSTALLER_NAME_PATTERN } from './types';

interface LocalBuild {
  readonly version: string;
  readonly filePath: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

interface LocalBuildWatcherOptions {
  readonly workspaceRoot: string;
  readonly currentVersion: string;
  readonly appStartedAtMs?: number;
  readonly pollIntervalMs?: number;
  readonly settleMs?: number;
  readonly isPackaged?: boolean;
  readonly onBuildReady: (build: LocalBuild) => void | Promise<void>;
}

function isPackagedElectron(): boolean {
  if (process.versions.electron === undefined) return false;
  try {
    const { app } = require('electron') as Pick<typeof import('electron'), 'app'>;
    return app?.isPackaged !== false;
  } catch {
    return true;
  }
}

async function readSelfProjectManifest(workspaceRoot: string): Promise<{ isSelf: boolean; version: string | null }> {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(workspaceRoot, 'app', 'package.json'), 'utf8'));
    return manifest?.name === 'ai-stro-app'
      ? { isSelf: true, version: normalizeVersion(manifest?.version) }
      : { isSelf: false, version: null };
  } catch {
    return { isSelf: false, version: null };
  }
}

export async function isAiStroSelfProject(workspaceRoot: string): Promise<boolean> {
  return (await readSelfProjectManifest(workspaceRoot)).isSelf;
}

async function findLatestBuild(
  releaseDir: string,
  currentVersion: string,
  appStartedAtMs: number,
  maxVersion: string | null = null,
): Promise<LocalBuild | null> {
  const names = await fs.readdir(releaseDir).catch(() => []);
  let latest: LocalBuild | null = null;
  for (const name of names) {
    const match = INSTALLER_NAME_PATTERN.exec(name);
    const version = match?.[0] === name ? normalizeVersion(match[1]) : null;
    if (!version || (maxVersion && compareSemver(version, maxVersion) > 0)) continue;
    const comparison = compareSemver(version, currentVersion);
    if (comparison < 0) continue;
    const filePath = path.join(releaseDir, name);
    const stat = await fs.lstat(filePath).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.size <= 0) continue;
    if (comparison === 0 && stat.mtimeMs <= appStartedAtMs) continue;
    if (!latest || compareSemver(version, latest.version) > 0) {
      latest = { version, filePath, sizeBytes: stat.size, mtimeMs: stat.mtimeMs };
    }
  }
  return latest;
}

export function createLocalBuildWatcher({
  workspaceRoot,
  currentVersion,
  appStartedAtMs = performance.timeOrigin,
  pollIntervalMs = 3_000,
  settleMs = 2_500,
  isPackaged = isPackagedElectron(),
  onBuildReady,
}: LocalBuildWatcherOptions) {
  const root = path.resolve(workspaceRoot);
  const releaseDir = path.join(root, 'app', 'release');
  const version = normalizeVersion(currentVersion);
  const notified = new Set<string>();
  let generation = 0;
  let active = false;
  let starting: Promise<{ active: boolean }> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function start(): Promise<{ active: boolean }> {
    if (active) return { active };
    if (starting) return starting;
    if (isPackaged && process.env['AI_STRO_ALLOW_LOCAL_BUILD_WATCHER'] !== '1') return { active: false };
    const run = ++generation;
    starting = (async () => {
      if (!version || !await isAiStroSelfProject(root) || generation !== run) return { active: false };
      active = true;
      let candidate: { signature: string; since: number } | null = null;
      const poll = async (): Promise<void> => {
        try {
          const manifest = await readSelfProjectManifest(root);
          const build = manifest.isSelf
            ? await findLatestBuild(releaseDir, version, appStartedAtMs, manifest.version)
            : null;
          if (generation !== run) return;
          if (!build) {
            candidate = null;
            return;
          }
          const signature = JSON.stringify([build.filePath, build.sizeBytes, build.mtimeMs]);
          const now = performance.now();
          if (candidate?.signature !== signature) {
            candidate = { signature, since: now };
            return;
          }
          if (now - candidate.since >= settleMs && !notified.has(signature)) {
            notified.add(signature);
            await onBuildReady(build);
          }
        } catch {
          // 다음 폴링에서 감시를 이어간다.
        } finally {
          if (generation === run) {
            timer = setTimeout(() => void poll(), pollIntervalMs);
            timer.unref?.();
          }
        }
      };
      void poll();
      return { active };
    })();
    try {
      return await starting;
    } finally {
      if (generation === run) starting = null;
    }
  }

  function stop(): void {
    generation += 1;
    active = false;
    starting = null;
    clearTimeout(timer);
    timer = undefined;
  }

  return { get active() { return active; }, start, stop };
}
