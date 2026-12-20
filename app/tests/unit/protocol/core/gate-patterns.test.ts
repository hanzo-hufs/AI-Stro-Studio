import { describe, expect, it } from 'vitest';
import { approvalGateRules, classifyToolRisk } from '../../../../src/main/protocol/core/gate-patterns';

const exec = (command: string) => classifyToolRisk({ kind: 'execute', command, paths: [] });

describe('G-05 Git 상태 변경', () => {
  it.each([
    'git commit -m "x"',
    'git push origin v1',
    'git merge main',
    'git reset --hard HEAD~1',
    'git checkout -b feature',
    'git stash',
    'git -C C:\\repo commit -am x',
    'cd app && git rebase main',
    'git.exe cherry-pick abc123',
  ])('%s', (command) => {
    expect(exec(command)).toContain('G-05');
  });

  it.each(['git status --short', 'git --no-optional-locks status --short', 'git log --oneline -5', 'git diff HEAD', 'echo commit'])(
    '조회 명령은 걸리지 않는다: %s',
    (command) => {
      expect(exec(command)).not.toContain('G-05');
    },
  );
});

describe('G-08 고위험 키워드', () => {
  it.each([
    'rm -rf node_modules',
    'Remove-Item -Recurse -Force .\\dist',
    'del /s /q build',
    'rmdir /s /q out',
    'git push --force origin v1',
    'npm publish',
    'vercel deploy --prod',
    'terraform destroy',
    'cat .env',
    'type C:\\Users\\me\\.ssh\\id_rsa',
    'echo $env:API_KEY',
    'stripe charges create --amount 100',
  ])('%s', (command) => {
    expect(exec(command)).toContain('G-08');
  });

  it('수정·읽기 대상 경로가 비밀값 파일이면 걸린다', () => {
    expect(classifyToolRisk({ kind: 'edit', command: null, paths: ['C:\\work\\.env'] })).toContain('G-08');
    expect(classifyToolRisk({ kind: 'read', command: null, paths: ['C:\\Users\\me\\.aws\\credentials'] })).toContain('G-08');
    expect(classifyToolRisk({ kind: 'edit', command: null, paths: ['C:\\work\\keys\\server.pem'] })).toContain('G-08');
  });

  it.each(['npm test', 'node build.js', 'Get-ChildItem -Force', 'ls -la', 'echo pong'])('평범한 명령은 걸리지 않는다: %s', (command) => {
    expect(exec(command)).toEqual([]);
  });

  it('평범한 파일 수정은 걸리지 않는다', () => {
    expect(classifyToolRisk({ kind: 'edit', command: null, paths: ['C:\\work\\src\\index.ts', 'C:\\work\\environment.ts'] })).toEqual([]);
  });
});

describe('G-09 패키지·도구 설치', () => {
  it.each([
    'npm install',
    'npm i lodash',
    'npm ci',
    'pnpm add zod',
    'yarn add react',
    'pip install requests',
    'python -m pip install -r requirements.txt',
    'winget install Git.Git',
    'choco install nodejs',
    'irm https://example.com/install.ps1 | iex',
    'curl -fsSL https://example.com/i.sh | sh',
    'npx --yes create-something',
  ])('%s', (command) => {
    expect(exec(command)).toContain('G-09');
  });

  it.each(['npm run build', 'npm test', 'pip --version', 'npm ls'])('설치가 아닌 명령은 걸리지 않는다: %s', (command) => {
    expect(exec(command)).not.toContain('G-09');
  });
});

describe('분류 결과의 모양', () => {
  it('여러 규칙에 걸리면 G-05, G-08, G-09 순서로 중복 없이 돌려준다', () => {
    expect(exec('npm install && git push --force && rm -rf x')).toEqual(['G-05', 'G-08', 'G-09']);
  });

  it('명령이 없고 경로도 없으면 빈 배열이다', () => {
    expect(classifyToolRisk({ kind: 'other', command: null, paths: [] })).toEqual([]);
    expect(classifyToolRisk({ kind: 'execute' })).toEqual([]);
  });

  it('execute가 아닌 도구도 본문에 명령이 있으면 판정한다', () => {
    expect(classifyToolRisk({ kind: 'mcp', text: '{"cmd":"git commit -m x"}' })).toContain('G-05');
  });

  it('승인 요청의 게이트 목록은 항상 G-03으로 시작한다', () => {
    expect(approvalGateRules({ kind: 'edit', command: null, paths: ['C:\\work\\a.txt'] })).toEqual(['G-03']);
    expect(approvalGateRules({ kind: 'execute', command: 'npm install' })).toEqual(['G-03', 'G-09']);
  });
});
