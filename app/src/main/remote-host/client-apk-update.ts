import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export type ClientApkTarget = 'mobile' | 'tablet';
export type ClientUpdateTarget = ClientApkTarget | 'windows';

export interface ResolvedClientApk<T extends ClientUpdateTarget = ClientApkTarget> {
  readonly target: T;
  readonly version: string;
  readonly buildTimeMs: number;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly filename: string;
  readonly filePath: string;
}

const MAX_SHA256_CACHE_ENTRIES = 64;
const sha256Cache = new Map<string, string>();

const RELEASE_APK_PATTERNS: Readonly<Record<ClientApkTarget, RegExp>> = {
  mobile: /^AI-Stro-Mobile-.*\.apk$/i,
  tablet: /^AI-Stro-Tablet-.*\.apk$/i,
};

const TARGET_LABEL: Readonly<Record<ClientApkTarget, string>> = {
  mobile: 'Mobile',
  tablet: 'Tablet',
};

const SEMVER_RE = /(\d+)\.(\d+)\.(\d+)/;
const SEMVER_IDENTIFIER = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
const STRICT_SEMVER = new RegExp(
  `^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)`
  + `(?:-(${SEMVER_IDENTIFIER}(?:\\.${SEMVER_IDENTIFIER})*))?`
  + '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
);
const WINDOWS_INSTALLER = /^AI-Stro-Setup-(.+)\.exe$/;

type SemverTuple = readonly [number, number, number];

export interface ResolveHostAppVersionOptions {
  readonly appRoot?: string;
  readonly hostVersion?: string;
}

export interface ResolveClientApkOptions extends Pick<ResolveHostAppVersionOptions, 'appRoot'> {
  readonly resourcesPath?: string;
  readonly workspaceRoot?: string;
}

function parseSemverFromFilename(filePath: string): SemverTuple | null {
  const match = SEMVER_RE.exec(path.basename(filePath));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a: SemverTuple, b: SemverTuple): number {
  const [aMajor, aMinor, aPatch] = a;
  const [bMajor, bMinor, bPatch] = b;
  if (aMajor !== bMajor) return aMajor - bMajor;
  if (aMinor !== bMinor) return aMinor - bMinor;
  return aPatch - bPatch;
}

function resolveResourcesPath(override?: string): string | null {
  if (typeof override === 'string' && override.trim().length > 0) {
    return path.resolve(override);
  }
  const runtimeResourcesPath = (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath;
  if (typeof runtimeResourcesPath === 'string' && runtimeResourcesPath.trim().length > 0) {
    return path.resolve(runtimeResourcesPath);
  }
  return null;
}

export function isClientApkTarget(v: unknown): v is ClientApkTarget {
  return v === 'mobile' || v === 'tablet';
}

export function isClientUpdateTarget(v: unknown): v is ClientUpdateTarget {
  return isClientApkTarget(v) || v === 'windows';
}

export async function resolveHostAppVersion(options?: ResolveHostAppVersionOptions): Promise<string> {
  const injected = options?.hostVersion?.trim();
  if (injected && STRICT_SEMVER.test(injected)) return injected;
  const appRoots = options?.appRoot ? [path.resolve(options.appRoot)] : [
    path.resolve(__dirname, '../../..'),
    path.resolve(__dirname, '../../../..'),
    await detectDefaultAppRoot(),
  ];
  for (const appRoot of new Set(appRoots)) {
    try {
      const parsed = JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8')) as { version?: unknown } | null;
      if (typeof parsed?.version === 'string' && STRICT_SEMVER.exec(parsed.version)?.[0] === parsed.version) {
        return parsed.version;
      }
    } catch {
      // 패키지 정보를 읽을 수 없으면 다음 경로를 확인한다.
    }
  }
  return '0.0.0';
}

async function pathIsDirectory(targetPath: string): Promise<boolean> {
  const info = await stat(targetPath).catch(() => undefined);
  return Boolean(info?.isDirectory());
}

async function pathIsFile(targetPath: string): Promise<boolean> {
  const info = await stat(targetPath).catch(() => undefined);
  return Boolean(info?.isFile());
}

async function detectDefaultAppRoot(): Promise<string> {
  const rawCandidates: string[] = [
    path.resolve(__dirname, '../../..'),
    path.resolve(__dirname, '../../../..'),
  ];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath;
  if (typeof resourcesPath === 'string' && resourcesPath.trim().length > 0) {
    rawCandidates.push(
      path.resolve(resourcesPath),
      path.resolve(resourcesPath, '..'),
      path.resolve(resourcesPath, '../..'),
      path.resolve(resourcesPath, '../../..'),
    );
  }
  const cwd = process.cwd();
  rawCandidates.push(cwd, path.resolve(cwd, 'app'));

  const candidates = Array.from(new Set(rawCandidates));
  for (const candidate of candidates) {
    if (
      await pathIsDirectory(path.join(candidate, 'release')) ||
      await pathIsDirectory(path.join(candidate, 'resources', 'client-apks'))
    ) {
      return candidate;
    }
  }
  for (const candidate of candidates) {
    if (await pathIsFile(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }
  return path.resolve(__dirname, '../../..');
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: string | Buffer) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(hash.digest('hex'));
    });
  });
}

async function getCachedFileSha256(filePath: string, mtimeMs: number, sizeBytes: number): Promise<string> {
  const cacheKey = `${filePath}\0${mtimeMs}\0${sizeBytes}`;
  const cached = sha256Cache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const digest = await computeFileSha256(filePath);
  if (sha256Cache.size >= MAX_SHA256_CACHE_ENTRIES) {
    const oldest = sha256Cache.keys().next().value;
    if (oldest !== undefined) sha256Cache.delete(oldest);
  }
  sha256Cache.set(cacheKey, digest);
  return digest;
}

async function readTargetPackageVersion(appRoot: string, target: ClientApkTarget): Promise<string | null> {
  const pkgPath = path.join(appRoot, target, 'package.json');
  try {
    const text = await readFile(pkgPath, 'utf8');
    const parsed = JSON.parse(text) as { version?: unknown } | null;
    if (typeof parsed?.version === 'string' && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // package.json이 없거나 읽을 수 없으면 폴백 버전을 사용한다.
  }
  return null;
}

async function resolveApkVersion(appRoot: string, target: ClientApkTarget, filePath: string): Promise<string> {
  const match = SEMVER_RE.exec(path.basename(filePath));
  if (match?.[0]) {
    return match[0];
  }
  const pkgVersion = await readTargetPackageVersion(appRoot, target);
  if (pkgVersion) {
    return pkgVersion;
  }
  return '0.0.0';
}

function buildSafeApkFilename(target: ClientApkTarget, version: string): string {
  const safeVersion = version.replace(/[^A-Za-z0-9._-]/g, '-') || '0.0.0';
  return `AI-Stro-${TARGET_LABEL[target]}-${safeVersion}.apk`;
}

async function collectMatchingApksInDir(dirPath: string, pattern: RegExp): Promise<string[]> {
  const matched: string[] = [];
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if ((entry.isFile() || entry.isSymbolicLink()) && pattern.test(entry.name)) {
        matched.push(path.join(dirPath, entry.name));
      }
    }
  } catch {
    // 디렉터리가 없거나 읽을 수 없으면 건너뛴다.
  }
  return matched;
}

function gradleOutputPaths(appDir: string, target: ClientApkTarget): string[] {
  const outputs = path.join(appDir, target, 'android', 'app', 'build', 'outputs', 'apk');
  return [
    path.join(outputs, 'release', 'app-release.apk'),
    path.join(outputs, 'debug', 'app-debug.apk'),
  ];
}

async function collectCandidatePaths(
  appRoot: string,
  target: ClientApkTarget,
  resourcesPath: string | null,
  wsRoot: string | null,
): Promise<string[]> {
  const pattern = RELEASE_APK_PATTERNS[target];
  const scanDirs: string[] = [];
  if (resourcesPath) {
    scanDirs.push(path.join(resourcesPath, 'client-apks'));
  }
  scanDirs.push(
    path.join(appRoot, 'resources', 'client-apks'),
    path.join(appRoot, 'release', target),
    path.join(appRoot, 'release'),
  );
  if (wsRoot) {
    scanDirs.push(
      path.join(wsRoot, 'app', 'release', target),
      path.join(wsRoot, 'app', 'release'),
      path.join(wsRoot, 'release', target),
      path.join(wsRoot, 'release'),
      path.join(wsRoot, 'app', 'resources', 'client-apks'),
    );
  }

  const uniqueScanDirs = Array.from(new Set(scanDirs));
  const scannedLists = await Promise.all(
    uniqueScanDirs.map((dirPath) => collectMatchingApksInDir(dirPath, pattern)),
  );

  const candidates = new Set<string>();
  for (const list of scannedLists) {
    for (const filePath of list) {
      candidates.add(filePath);
    }
  }

  const gradlePaths = gradleOutputPaths(appRoot, target);
  if (wsRoot) {
    gradlePaths.push(...gradleOutputPaths(path.join(wsRoot, 'app'), target));
  }
  for (const filePath of gradlePaths) {
    candidates.add(filePath);
  }
  return Array.from(candidates);
}

interface CandidateStat {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly semver: SemverTuple | null;
}

function compareInstallerVersions(a: RegExpExecArray, b: RegExpExecArray): number {
  for (const index of [1, 2, 3]) {
    const diff = BigInt(a[index]!) - BigInt(b[index]!);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
  }
  const left = a[4]?.split('.') ?? [];
  const right = b[4]?.split('.') ?? [];
  if (!left.length || !right.length) return right.length ? 1 : left.length ? -1 : 0;
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const x = left[index]!;
    const y = right[index]!;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    if (xNumeric && x.length !== y.length) return x.length - y.length;
    return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

async function resolveLatestWindowsInstaller(appRoot: string, workspaceRoot: string | null): Promise<ResolvedClientApk<'windows'> | null> {
  const dirs = new Set([path.join(appRoot, 'release')]);
  if (workspaceRoot) dirs.add(path.join(workspaceRoot, 'app', 'release'));
  let latest: { filePath: string; filename: string; version: RegExpExecArray; mtimeMs: number; size: number } | undefined;
  for (const dir of dirs) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = WINDOWS_INSTALLER.exec(entry.name);
      const version = name?.[1] && STRICT_SEMVER.exec(name[1]);
      if (!version || name[0] !== entry.name) continue;
      const filePath = path.join(dir, entry.name);
      const info = await stat(filePath).catch(() => undefined);
      if (!info?.isFile()) continue;
      const precedence = latest ? compareInstallerVersions(version, latest.version) : 1;
      if (!latest || precedence > 0 || (precedence === 0 && info.mtimeMs > latest.mtimeMs)) {
        latest = { filePath, filename: entry.name, version, mtimeMs: info.mtimeMs, size: info.size };
      }
    }
  }
  if (!latest) return null;
  return {
    target: 'windows',
    version: latest.version[0],
    buildTimeMs: Math.floor(latest.mtimeMs),
    sizeBytes: latest.size,
    sha256: await getCachedFileSha256(latest.filePath, latest.mtimeMs, latest.size),
    filename: latest.filename,
    filePath: latest.filePath,
  };
}

export async function resolveLatestClientApk<T extends ClientUpdateTarget>(
  target: T,
  options?: ResolveClientApkOptions,
): Promise<ResolvedClientApk<T> | null>;
export async function resolveLatestClientApk(
  target: ClientUpdateTarget,
  options?: ResolveClientApkOptions,
): Promise<ResolvedClientApk<ClientUpdateTarget> | null> {
  const appRoot = options?.appRoot ? path.resolve(options.appRoot) : await detectDefaultAppRoot();
  const wsRoot = options?.workspaceRoot?.trim() ? path.resolve(options.workspaceRoot) : null;
  if (target === 'windows') return resolveLatestWindowsInstaller(appRoot, wsRoot);
  const resourcesPath = resolveResourcesPath(options?.resourcesPath);
  const candidatePaths = await collectCandidatePaths(appRoot, target, resourcesPath, wsRoot);

  let bestVersioned: CandidateStat | null = null;
  let bestUnversioned: CandidateStat | null = null;

  for (const candidatePath of candidatePaths) {
    const info = await stat(candidatePath).catch(() => undefined);
    if (!info?.isFile()) continue;

    const candidate: CandidateStat = {
      filePath: candidatePath,
      mtimeMs: info.mtimeMs,
      sizeBytes: info.size,
      semver: parseSemverFromFilename(candidatePath),
    };

    if (candidate.semver !== null) {
      if (bestVersioned === null) {
        bestVersioned = candidate;
      } else {
        const cmp = compareSemver(candidate.semver, bestVersioned.semver!);
        if (cmp > 0 || (cmp === 0 && candidate.mtimeMs > bestVersioned.mtimeMs)) {
          bestVersioned = candidate;
        }
      }
    } else if (bestUnversioned === null || candidate.mtimeMs > bestUnversioned.mtimeMs) {
      bestUnversioned = candidate;
    }
  }

  let latest: CandidateStat | null = null;
  if (bestVersioned && bestUnversioned) {
    latest = bestUnversioned.mtimeMs > bestVersioned.mtimeMs ? bestUnversioned : bestVersioned;
  } else {
    latest = bestVersioned ?? bestUnversioned;
  }

  if (latest === null) {
    return null;
  }

  // A workspace Gradle output takes its version from the workspace package.json, not the installed one.
  const wsAppDir = wsRoot ? path.join(wsRoot, 'app') : null;
  const versionRoot = wsAppDir && gradleOutputPaths(wsAppDir, target).includes(latest.filePath)
    ? wsAppDir
    : appRoot;

  const [sha256, version] = await Promise.all([
    getCachedFileSha256(latest.filePath, latest.mtimeMs, latest.sizeBytes),
    resolveApkVersion(versionRoot, target, latest.filePath),
  ]);

  return {
    target,
    version,
    buildTimeMs: Math.floor(latest.mtimeMs),
    sizeBytes: latest.sizeBytes,
    sha256,
    filename: buildSafeApkFilename(target, version),
    filePath: latest.filePath,
  };
}
