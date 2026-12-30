#!/usr/bin/env node
/**
 * TASK-466 · REQ-2 (DEC-551): AI-Stro 공개 배포 위생 자동 검증 스크립트.
 * Node 표준 모듈만 사용하며, 위반 발견 시 종료 코드 1을 반환한다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** 클린 공개 저장소 복사 허용 목록 (Allowlist). */
export const PUBLIC_ALLOWLIST = Object.freeze([
  'LICENSE',
  'SECURITY.md',
  'README.md',
  'README_KO.md',
  'THIRD_PARTY_NOTICES.txt',
  '.gitignore',
  '.gitattributes',
  '.gitleaksignore',
  '.gitleaks.toml',
  '.github/dependabot.yml',
  '.github/ISSUE_TEMPLATE/',
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/workflows/security.yml',
  '.github/workflows/release.yml',
  'docs/SECURITY_THREAT_MODEL.md',
  'docs/guides/USER_GUIDE_KO.md',
  'app/src/',
  'app/contracts/',
  'app/tests/',
  'app/scripts/',
  'app/package.json',
  'app/package-lock.json',
  'app/electron-builder.yml',
  'app/tsconfig.json',
  'app/tsconfig.base.json',
  'app/tsconfig.main.json',
  'app/tsconfig.renderer.json',
  'app/tsconfig.tools.json',
  'app/vite.config.ts',
  'app/vitest.config.ts',
  'app/playwright.config.ts',
  'app/resources/fonts/PretendardVariable.woff2',
  'app/resources/fonts/Pretendard-LICENSE.txt',
  'app/resources/icon.ico',
  'app/resources/icon.png',
]);

/** 공개 저장소 복사·커밋 절대 금지 목록 (Denylist). */
export const PUBLIC_DENYLIST = Object.freeze([
  '_ai_hub/',
  'app/_ai_hub/',
  'docs/reports/',
  'docs/reports/AI-Stro_Project_Report_for_Dad.html',
  'docs/reports/AI-Stro_Project_Report_for_Dad.pdf',
  'docs/design/',
  'docs/guides/v1.5/',
  'docs/guides/v1.9/',
  'docs/guides/TESTER_GUIDE_KO.md',
  'docs/MARKETING_LAUNCH_PLAN.md',
  'app/README_DEV.md',
  'bash.exe.stackdump',
  'app/bash.exe.stackdump',
  'CLAUDE.md',
  'GPT.md',
  'GEMINI.md',
  'AGENTS.md',
  'COPILOT.md',
  'DEEPSEEK.md',
  'GROK.md',
  '.claude/',
  '.grok/',
  '.github/skills/',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml',
  '.md', '.css', '.html', '.txt', '.svg', '.ps1', '.sh',
]);

const SECRET_PATTERNS = [
  { name: 'OpenAI/Anthropic/xAI key', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'GitHub PAT', re: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'xAI key', re: /\bxai-[A-Za-z0-9]{20,}\b/g },
  { name: 'Google OAuth secret', re: /\bGOCSPX-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Discord token for bots', re: /\b[MN][A-Za-z\d]{23,26}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,}\b/g },
  { name: 'Discord webhook', re: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/g },
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g },
];

const DISCORD_SNOWFLAKE_RE = /\b\d{17,20}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const ALLOWED_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.test',
  'b.com',
  'localhost',
  'users.noreply.github.com',
]);

/** 로컬 개인 경로 정규식 (Windows·MSYS·WSL 일반 계정명 탐지, 명시적 문서/테스트 가상 예시만 허용). */
const LOCAL_USER_PATH_RE = /(?:[A-Za-z]:|\/mnt\/[A-Za-z]|\/[A-Za-z])?(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)([A-Za-z0-9._<>-]+)(?:\\|\/)/gi;
const ALLOWED_LOCAL_PATH_ACCOUNTS = new Set([
  '<user>',
  '<u>',
  'example',
  'sample',
  'alice',
  'bob',
  'dev',
  'your-name',
  'username',
  'user-name',
  'public',
  'default',
]);
const ALLOWED_TEST_LOCAL_PATH_ACCOUNTS = new Set([
  'me',
  'u',
  'tester',
  'x',
  'a',
  'name',
  'other',
  't',
  'admin',
]);

/** Android 실기기 시리얼(삼성 R + 10자리 대문자/숫자, 숫자 1개 이상 포함). 가짜 표식은 제외한다. */
const ANDROID_SERIAL_RE = /\bR(?=[0-9A-Z]{10}\b)(?=[0-9A-Z]*\d)[0-9A-Z]{10}\b/g;
const FAKE_SERIAL_MARKER_RE = /(?:FAKE|TEST|DUMMY|EMU|EXAMPLE|SAMPLE|00000)/i;

/** Google Drive 개인 공유 링크. */
const GOOGLE_DRIVE_SHARE_RE = /https?:\/\/(?:www\.)?drive\.google\.com\/file\/d\/[A-Za-z0-9_-]+/i;

/** Windows D 드라이브 로컬 개발 절대 경로. C 드라이브 예시 경로와 아래 가상 프로젝트명은 허용한다. */
const LOCAL_DEV_PATH_RE = /(?<![A-Za-z0-9])D:(?:\\{1,2}|\/)Dev(?:\\{1,2}|\/)([A-Za-z0-9._<>-]*)/gi;
const ALLOWED_DEV_PATH_SEGMENTS = new Set([
  '',
  'example',
  'sample',
  'demo',
  'proj-main',
  'project',
  'my-project',
  'your-project',
]);

function hasDisallowedLocalDevPath(line) {
  LOCAL_DEV_PATH_RE.lastIndex = 0;
  let match;
  while ((match = LOCAL_DEV_PATH_RE.exec(line)) !== null) {
    const segment = (match[1] ?? '').toLowerCase();
    if (ALLOWED_DEV_PATH_SEGMENTS.has(segment)) continue;
    return true;
  }
  return false;
}

function hasAndroidDeviceSerial(line) {
  ANDROID_SERIAL_RE.lastIndex = 0;
  let match;
  while ((match = ANDROID_SERIAL_RE.exec(line)) !== null) {
    if (!FAKE_SERIAL_MARKER_RE.test(match[0])) return true;
  }
  return false;
}

function hasDisallowedLocalUserPath(line, testFile = false) {
  LOCAL_USER_PATH_RE.lastIndex = 0;
  let match;
  while ((match = LOCAL_USER_PATH_RE.exec(line)) !== null) {
    const account = (match[1] ?? '').toLowerCase();
    if (ALLOWED_LOCAL_PATH_ACCOUNTS.has(account)) continue;
    if (testFile && ALLOWED_TEST_LOCAL_PATH_ACCOUNTS.has(account)) continue;
    return true;
  }
  return false;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function isTestFile(posixRelPath) {
  return posixRelPath.startsWith('app/tests/');
}

function walkDir(dirAbs, rootAbs, out) {
  if (!fs.existsSync(dirAbs)) return;
  const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(dirAbs, entry.name);
    const rel = toPosix(path.relative(rootAbs, abs));
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      walkDir(abs, rootAbs, out);
    } else if (entry.isFile()) {
      out.push({ abs, rel });
    }
  }
}

function overlaps(a, b) {
  const normA = a.replace(/\/+$/, '');
  const normB = b.replace(/\/+$/, '');
  return (
    normA === normB
    || normA.startsWith(`${normB}/`)
    || normB.startsWith(`${normA}/`)
  );
}

export function verifyPublicHygiene(repoRoot = REPO_ROOT, includedFiles) {
  const violations = [];
  const files = [];

  if (includedFiles) {
    for (const rel of includedFiles) {
      const normalized = toPosix(rel);
      const abs = path.join(repoRoot, normalized);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        files.push({ abs, rel: normalized });
      }
    }
  } else {
    for (const entry of PUBLIC_ALLOWLIST) {
      if (entry.endsWith('/')) {
        walkDir(path.join(repoRoot, entry), repoRoot, files);
      } else {
        const abs = path.join(repoRoot, entry);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          files.push({ abs, rel: toPosix(entry) });
        }
      }
    }
  }

  // 1 & 2: 비밀/토큰/Discord ID/이메일/.env(비테스트) + 전체 로컬 개인 경로 점검
  for (const { abs, rel } of files) {
    const baseName = path.basename(rel);
    const testFile = isTestFile(rel);

    if (!testFile && /^\.env(?:\..+)?$/i.test(baseName)) {
      violations.push(`[ENV] 비테스트 공개 후보에 .env 파일 존재: ${rel}`);
      continue;
    }

    const ext = path.extname(rel).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;

    const content = fs.readFileSync(abs, 'utf8');
    const lines = content.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      const lineNo = idx + 1;

      if (hasDisallowedLocalUserPath(line, testFile)) {
        violations.push(`[LOCAL-PATH] 로컬 개인 경로 발견: ${rel}:${lineNo}`);
      }

      if (hasAndroidDeviceSerial(line)) {
        violations.push(`[SERIAL] Android 실기기 시리얼 패턴 발견: ${rel}:${lineNo}`);
      }

      if (GOOGLE_DRIVE_SHARE_RE.test(line)) {
        violations.push(`[DRIVE-LINK] Google Drive 개인 공유 링크 발견: ${rel}:${lineNo}`);
      }

      if (hasDisallowedLocalDevPath(line)) {
        violations.push(`[LOCAL-DEV-PATH] 로컬 개발 절대 경로 발견: ${rel}:${lineNo}`);
      }

      if (!testFile) {
        for (const { name, re } of SECRET_PATTERNS) {
          re.lastIndex = 0;
          if (re.test(line)) {
            violations.push(`[SECRET:${name}] 비테스트 파일에 비밀 패턴 발견: ${rel}:${lineNo}`);
          }
        }

        DISCORD_SNOWFLAKE_RE.lastIndex = 0;
        let sfMatch;
        while ((sfMatch = DISCORD_SNOWFLAKE_RE.exec(line)) !== null) {
          const id = sfMatch[0];
          if (/^(\d)\1+$/.test(id)) continue;
          violations.push(`[DISCORD-ID] 비테스트 파일에 17~20자리 숫자 ID 발견: ${rel}:${lineNo}`);
        }

        // npm lockfile의 업스트림 deprecated 안내 문자열은 이메일 오탐에서 제외한다(비밀/토큰/경로는 계속 검사).
        if (rel === 'app/package-lock.json') continue;
        EMAIL_RE.lastIndex = 0;
        let emailMatch;
        while ((emailMatch = EMAIL_RE.exec(line)) !== null) {
          const email = emailMatch[0].toLowerCase();
          const domain = email.split('@')[1] ?? '';
          if (ALLOWED_EMAIL_DOMAINS.has(domain)) continue;
          violations.push(`[EMAIL] 비테스트 파일에 이메일 주소 발견: ${rel}:${lineNo}`);
        }
      }
    }
  }

  // 3: app/package.json license === 'Apache-2.0'
  const pkgPath = path.join(repoRoot, 'app', 'package.json');
  if (includedFiles ? !includedFiles.includes('app/package.json') : !fs.existsSync(pkgPath)) {
    violations.push('[LICENSE] app/package.json 파일이 없습니다.');
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.license !== 'Apache-2.0') {
        violations.push(`[LICENSE] app/package.json license가 'Apache-2.0'이 아닙니다 (현재: ${String(pkg.license)})`);
      }
    } catch (error) {
      violations.push(`[LICENSE] app/package.json 파싱 실패: ${String(error)}`);
    }
  }

  // 4: PUBLIC_ALLOWLIST vs PUBLIC_DENYLIST 상호배타 검증
  for (const allowed of PUBLIC_ALLOWLIST) {
    for (const denied of PUBLIC_DENYLIST) {
      if (overlaps(allowed, denied)) {
        violations.push(`[ALLOWLIST] 허용 경로 '${allowed}'가 금지 경로 '${denied}'와 겹칩니다.`);
      }
    }
  }

  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    violations,
  };
}

const isDirectRun = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === path.resolve(__filename);

function scanReleaseDir(dir) {
  const violations = [];
  let scannedFiles = 0;
  function visit(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      const relative = toPosix(path.relative(dir, abs));
      const name = entry.name.toLowerCase();
      if (entry.isSymbolicLink()) {
        violations.push(`[RELEASE-LINK] 검사할 수 없는 심볼릭 링크: ${relative}`);
        continue;
      }
      if (entry.isFile()) scannedFiles++;
      if (/^\.env(?:\.|$)/.test(name)
        || /^(?:\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)(?:_|$))/.test(name)
        || /^(?:secrets?|credentials?)(?:[.-]|$)/.test(name)
        || /\.(?:pem|key|p12|pfx|jks)$/.test(name)) {
        violations.push(`[RELEASE-SECRET-FILE] 비밀 파일명: ${relative}`);
      }
      if ((entry.isDirectory() && /^(?:__tests__|test|tests|__mocks__|__snapshots__)$/.test(name))
        || /\.(?:test|spec)\.[^.]+$/.test(name) || name.endsWith('.snap')) {
        violations.push(`[RELEASE-TEST] 테스트 산출물: ${relative}`);
      }
      if (name.endsWith('.map')) violations.push(`[RELEASE-SOURCEMAP] 소스맵: ${relative}`);
      if (entry.isDirectory()) visit(abs);
    }
  }
  try {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error();
    visit(dir);
  } catch {
    violations.push(`[RELEASE-DIR] 산출물 디렉터리를 검사하지 못했습니다: ${dir}`);
  }
  return { scannedFiles, violations };
}

if (isDirectRun) {
  const result = verifyPublicHygiene(REPO_ROOT);
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    let releaseDir;
    if (args[i] === '--include-dist') releaseDir = path.join(REPO_ROOT, 'app', 'dist');
    else if (args[i] === '--check-release-dir' && args[i + 1] && !args[i + 1].startsWith('--')) {
      releaseDir = path.resolve(args[++i]);
    } else {
      result.violations.push('[USAGE] --check-release-dir <dir> 또는 --include-dist를 사용하세요.');
      break;
    }
    const scanned = scanReleaseDir(releaseDir);
    result.scannedFiles += scanned.scannedFiles;
    result.violations.push(...scanned.violations);
  }
  result.ok = result.violations.length === 0;
  if (result.ok) {
    console.log(`[verify-public-hygiene] PASS (${result.scannedFiles} files scanned, 0 violations)`);
    process.exit(0);
  } else {
    console.error(`[verify-public-hygiene] FAIL (${result.violations.length} violations in ${result.scannedFiles} files):`);
    for (const item of result.violations) {
      console.error(`  - ${item}`);
    }
    process.exit(1);
  }
}
