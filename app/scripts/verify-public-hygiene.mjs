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
  { name: 'Discord bot token', re: /\b[MN][A-Za-z\d]{23,26}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,}\b/g },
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

if (isDirectRun) {
  const result = verifyPublicHygiene(REPO_ROOT);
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
