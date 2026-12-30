import { copyFile, mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TARGETS = ['mobile', 'tablet'];

const EXPECTED_PACKAGE = {
  mobile: 'studio.aistro.mobile',
  tablet: 'com.aistro.tablet',
};

const RELEASE_FILENAME = {
  mobile: /^AI-Stro-Mobile-\d+\.\d+\.\d+\.apk$/i,
  tablet: /^AI-Stro-Tablet-\d+\.\d+\.\d+\.apk$/i,
};

const TARGET_LABEL = {
  mobile: 'Mobile',
  tablet: 'Tablet',
};

const TARGET_APK_PATTERNS = {
  mobile: /^AI-Stro-Mobile-.*\.apk$/i,
  tablet: /^AI-Stro-Tablet-.*\.apk$/i,
};

const SEMVER_RE = /(\d+)\.(\d+)\.(\d+)/;

function parseSemver(filename) {
  const match = SEMVER_RE.exec(filename);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

async function readTargetPackageVersion(appRoot, target) {
  const pkgPath = path.join(appRoot, target, 'package.json');
  try {
    const text = await readFile(pkgPath, 'utf8');
    const parsed = JSON.parse(text);
    if (typeof parsed?.version === 'string' && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // package.json이 없거나 읽을 수 없으면 폴백 버전을 사용한다.
  }
  return null;
}

async function resolveApkVersion(appRoot, target, filePath) {
  const match = SEMVER_RE.exec(path.basename(filePath));
  if (match) {
    return `${match[1]}.${match[2]}.${match[3]}`;
  }
  const pkgVersion = await readTargetPackageVersion(appRoot, target);
  if (pkgVersion) {
    return pkgVersion;
  }
  return '0.0.0';
}

function buildSafeApkFilename(target, version) {
  const safeVersion = version.replace(/[^A-Za-z0-9._-]/g, '-') || '0.0.0';
  return `AI-Stro-${TARGET_LABEL[target]}-${safeVersion}.apk`;
}

function isDebugArtifact(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  const base = path.basename(normalized);
  return /\/apk\/debug\//i.test(normalized) || /^app-debug\.apk$/i.test(base) || /debug/i.test(base);
}

function isReleaseFilename(target, filePath) {
  const base = path.basename(filePath);
  if (RELEASE_FILENAME[target].test(base)) return true;
  const normalized = filePath.replace(/\\/g, '/');
  return /^app-release\.apk$/i.test(base) && /\/apk\/release\//i.test(normalized);
}

function isSelectableApk(target, filePath, allowDebug) {
  if (isDebugArtifact(filePath)) {
    if (!allowDebug) return false;
    const base = path.basename(filePath);
    return isReleaseFilename(target, filePath)
      || TARGET_APK_PATTERNS[target].test(base)
      || /^app-debug\.apk$/i.test(base);
  }
  return isReleaseFilename(target, filePath);
}

function bufferIncludesText(buffer, text) {
  return buffer.includes(Buffer.from(text, 'utf8')) || buffer.includes(Buffer.from(text, 'utf16le'));
}

/** APK 바이트에 기대 패키지 ID가 있는지 확인한다. 매니페스트가 없는 픽스처는 파일명 검증만 통과시킨다. */
export function apkDeclaresPackage(bytes, expectedPackage) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const hasManifest = buffer.includes(Buffer.from('AndroidManifest.xml', 'utf8'));
  const hasExpected = bufferIncludesText(buffer, expectedPackage);
  if (!hasManifest) {
    const others = Object.values(EXPECTED_PACKAGE).filter((id) => id !== expectedPackage);
    return !others.some((id) => bufferIncludesText(buffer, id));
  }
  return hasExpected;
}

async function findLatestSourceApk(appRoot, target, allowDebug) {
  const pattern = TARGET_APK_PATTERNS[target];
  const candidatePaths = [];

  for (const releaseDir of [path.join(appRoot, 'release', target), path.join(appRoot, 'release')]) {
    try {
      const entries = await readdir(releaseDir, { withFileTypes: true });
      for (const entry of entries) {
        if ((entry.isFile() || entry.isSymbolicLink()) && pattern.test(entry.name)) {
          candidatePaths.push(path.join(releaseDir, entry.name));
        }
      }
    } catch {
      // release 폴더가 없으면 다음 경로 또는 Gradle 출력 폴백만 탐색한다.
    }
  }

  candidatePaths.push(
    path.join(appRoot, target, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
  );
  if (allowDebug) {
    candidatePaths.push(
      path.join(appRoot, target, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
    );
  }

  let bestVersioned = null;
  let bestUnversioned = null;

  for (const filePath of candidatePaths) {
    if (!isSelectableApk(target, filePath, allowDebug)) continue;
    const info = await stat(filePath).catch(() => undefined);
    if (!info?.isFile()) continue;
    const bytes = await readFile(filePath);
    if (!apkDeclaresPackage(bytes, EXPECTED_PACKAGE[target])) continue;

    const semver = parseSemver(path.basename(filePath));
    const entry = { filePath, mtimeMs: info.mtimeMs, sizeBytes: info.size, semver };

    if (semver !== null) {
      if (bestVersioned === null) {
        bestVersioned = entry;
      } else {
        const cmp = compareSemver(entry.semver, bestVersioned.semver);
        if (cmp > 0 || (cmp === 0 && entry.mtimeMs > bestVersioned.mtimeMs)) {
          bestVersioned = entry;
        }
      }
    } else if (bestUnversioned === null || entry.mtimeMs > bestUnversioned.mtimeMs) {
      bestUnversioned = entry;
    }
  }

  if (bestVersioned && bestUnversioned) {
    return bestUnversioned.mtimeMs > bestVersioned.mtimeMs ? bestUnversioned : bestVersioned;
  }
  return bestVersioned ?? bestUnversioned;
}

async function pruneTargetApks(destDir, target) {
  const pattern = TARGET_APK_PATTERNS[target];
  const pruned = [];
  let entries = [];
  try {
    entries = await readdir(destDir, { withFileTypes: true });
  } catch {
    return pruned;
  }

  for (const entry of entries) {
    if ((entry.isFile() || entry.isSymbolicLink()) && pattern.test(entry.name)) {
      await unlink(path.join(destDir, entry.name));
      pruned.push(entry.name);
    }
  }
  return pruned;
}

export async function stageClientApks(options = {}) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const appRoot = options.appRoot ? path.resolve(options.appRoot) : path.resolve(scriptDir, '..');
  const targets = Array.isArray(options.targets) && options.targets.length > 0
    ? options.targets
    : DEFAULT_TARGETS;

  const destDir = path.join(appRoot, 'resources', 'client-apks');
  await mkdir(destDir, { recursive: true });

  const results = [];
  for (const target of targets) {
    if (!Object.prototype.hasOwnProperty.call(TARGET_APK_PATTERNS, target)) {
      throw new Error(`Unsupported client APK target: ${target}`);
    }

    const latest = await findLatestSourceApk(appRoot, target, options.allowDebug === true);
    if (!latest) {
      results.push({ target, staged: false, pruned: [] });
      continue;
    }

    const version = await resolveApkVersion(appRoot, target, latest.filePath);
    const filename = buildSafeApkFilename(target, version);
    const destPath = path.join(destDir, filename);

    const pruned = await pruneTargetApks(destDir, target);
    await copyFile(latest.filePath, destPath);

    results.push({
      target,
      staged: true,
      version,
      filename,
      sourcePath: latest.filePath,
      destPath,
      pruned,
    });
  }

  return { destDir, results };
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliEntry) {
  const requireAll = process.argv.includes('--require-all');
  const allowDebug = process.argv.includes('--allow-debug');
  stageClientApks({ allowDebug })
    .then(({ destDir, results }) => {
      for (const item of results) {
        if (item.staged) {
          console.log(`[stage-client-apks] ${item.target}: staged ${item.filename} -> ${destDir}`);
        } else {
          console.log(`[stage-client-apks] ${item.target}: no APK found (skipped)`);
        }
      }
      if (requireAll && results.some((item) => !item.staged)) {
        console.error('[stage-client-apks] Missing required client APK(s).');
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error('[stage-client-apks] Failed:', err);
      process.exitCode = 1;
    });
}
