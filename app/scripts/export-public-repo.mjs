#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PUBLIC_ALLOWLIST, PUBLIC_DENYLIST, verifyPublicHygiene } from './verify-public-hygiene.mjs';

const repoRoot = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const blockedNames = new Set(['.git', 'node_modules', 'dist', 'release', 'mingit']);
const denylist = PUBLIC_DENYLIST.map((entry) => entry.toLowerCase().replace(/\/$/, ''));

function isBlocked(relative) {
  const lower = relative.toLowerCase();
  const parts = lower.split('/');
  return parts.some((part) => blockedNames.has(part))
    || /\.(exe|map|blockmap|stackdump)$/.test(lower)
    || denylist.some((entry) => lower === entry || lower.startsWith(entry + '/'));
}

function inventory() {
  const included = [];
  const excluded = [];
  function visit(directory, prefix = '') {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix + name;
      const allowedTree = PUBLIC_ALLOWLIST.some((entry) => entry.endsWith('/') && relative.startsWith(entry));
      const allowed = allowedTree || PUBLIC_ALLOWLIST.includes(relative);
      const parent = PUBLIC_ALLOWLIST.some((entry) => entry.startsWith(relative + '/'));
      if (isBlocked(relative) || (!allowed && !parent)) {
        excluded.push(relative);
        continue;
      }
      const source = path.join(directory, name);
      const stat = fs.lstatSync(source);
      if (stat.isDirectory() && (allowedTree || parent)) {
        visit(source, relative + '/');
      } else if (stat.isFile() && allowed) {
        included.push(relative);
      } else {
        excluded.push(relative);
      }
    }
  }
  visit(repoRoot);
  return { included, excluded };
}

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative)
    && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function canonicalDestination(location) {
  const stat = fs.lstatSync(location, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isDirectory()) throw new Error('대상은 실제 디렉터리여야 합니다.');
    return fs.realpathSync(location);
  }
  return path.join(canonicalDestination(path.dirname(location)), path.basename(location));
}

function hasGitMarker(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).some((entry) =>
    entry.name.toLowerCase() === '.git'
    || (entry.isDirectory() && hasGitMarker(path.join(directory, entry.name))));
}

function checkDestination(destination, force) {
  if (contains(repoRoot, destination) || contains(destination, repoRoot)) {
    throw new Error('원본 저장소 또는 그 상위·하위 경로를 대상으로 지정할 수 없습니다.');
  }
  for (let current = destination; ; current = path.dirname(current)) {
    if (fs.lstatSync(path.join(current, '.git'), { throwIfNoEntry: false })) {
      throw new Error('.git이 있는 디렉터리 또는 그 하위 경로는 대상으로 지정할 수 없습니다.');
    }
    if (current === path.dirname(current)) break;
  }
  const stat = fs.lstatSync(destination, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory()) throw new Error('대상은 실제 디렉터리여야 합니다.');
  if (fs.readdirSync(destination).length === 0) return true;
  const tempRoot = fs.realpathSync(os.tmpdir());
  if (!force || destination === tempRoot || !contains(tempRoot, destination)) {
    throw new Error('비어 있지 않은 대상을 교체하려면 시스템 임시 디렉터리의 하위 경로와 --force가 필요합니다.');
  }
  if (hasGitMarker(destination)) throw new Error('대상 트리에 .git이 있습니다.');
  return true;
}

function verify(root, included) {
  const result = verifyPublicHygiene(root, included);
  if (!result.ok) throw new Error(result.violations.join('\n'));
  console.log('[verify-public-hygiene] PASS (' + result.scannedFiles + ' files scanned, 0 violations)');
}

function checkExportTree(directory, prefix = '') {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (isBlocked(relative) || (!entry.isDirectory() && !entry.isFile())) {
      throw new Error('공개 금지 경로: ' + relative);
    }
    if (entry.isDirectory()) checkExportTree(path.join(directory, entry.name), relative + '/');
  }
}

function applyPublicVersion(contentDir, publicVersion) {
  if (!publicVersion) return;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(publicVersion)) {
    throw new Error('올바른 SemVer 버전이 아닙니다: ' + publicVersion);
  }
  const pkgPath = path.join(contentDir, 'app', 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.version = publicVersion;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  }
  const lockPath = path.join(contentDir, 'app', 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.version = publicVersion;
    if (lock.packages && lock.packages['']) {
      lock.packages[''].version = publicVersion;
    }
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  }
}

function exportRepo(destination, included, force, publicVersion) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.ai-stro-export-'));
  const content = path.join(staging, 'content');
  const previous = path.join(staging, 'previous');
  let restorePrevious = false;
  try {
    fs.mkdirSync(content);
    for (const relative of included) {
      const source = path.join(repoRoot, relative);
      const target = path.join(content, relative);
      if (!fs.lstatSync(source).isFile() || path.relative(source, fs.realpathSync(source)) !== '') {
        throw new Error('복사 중 원본 경로가 변경되었습니다: ' + relative);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    }
    applyPublicVersion(content, publicVersion);
    checkExportTree(content);
    verify(content);

    if (checkDestination(destination, force)) {
      fs.renameSync(destination, previous);
      restorePrevious = true;
    }
    fs.renameSync(content, destination);
    restorePrevious = false;
  } finally {
    if (restorePrevious) fs.renameSync(previous, destination);
    fs.rmSync(staging, { recursive: true, force: true });
  }
  console.log('[export-public-repo] PASS (' + included.length + ' files' + (publicVersion ? ', version=' + publicVersion : '') + ')');
}

try {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      'dry-run': { type: 'boolean' },
      force: { type: 'boolean' },
      'public-version': { type: 'string' },
    },
  });
  const dryRun = values['dry-run'];
  if ((!dryRun && !values.out) || (values.out !== undefined && !values.out.trim())) {
    throw new Error('사용법: node app/scripts/export-public-repo.mjs --out <dir> [--force] [--public-version <semver>] 또는 --dry-run');
  }
  let destination;
  if (values.out) {
    const requested = path.resolve(values.out);
    if (contains(repoRoot, requested) || contains(requested, repoRoot)) {
      throw new Error('원본 저장소 또는 그 상위·하위 경로를 대상으로 지정할 수 없습니다.');
    }
    destination = canonicalDestination(requested);
    checkDestination(destination, values.force);
  }
  const { included, excluded } = inventory();
  if (dryRun) {
    console.log(['포함 파일', ...included, '제외 경로', ...excluded].join('\n'));
    verify(repoRoot, included);
  } else {
    exportRepo(destination, included, values.force, values['public-version']);
  }
} catch (error) {
  console.error('[export-public-repo] FAIL: ' + error.message);
  process.exitCode = 1;
}
