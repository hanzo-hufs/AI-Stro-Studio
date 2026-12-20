/**
 * TASK-108-R1 REQ-7: ECC 독립 검토 3라운드(보안 A·TypeScript B)가 지적한 후보를 실제 판정으로 고정한다.
 * 핵심: 정책 패턴이 놓치는 비밀 파일 이름(`.env.production.local`·`.envrc`·`*.key`·`.git/`·`.ssh/`), 8.3 짧은 이름·링크가 가린 파일, 글로브 갈래 펼침 뒤 재판정,
 * `include` 값의 주석, 이차 시간 후보. 입력은 문자열로만 넣고 실행하지 않는다.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { defaultTriageFileSystem, triageApproval, type ApprovalTriageInput, type TriageFileSystem } from '../../../src/main/failover/approval-triage';

const temps: string[] = [];
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix))); temps.push(dir); return dir; };
beforeAll(() => { vi.stubEnv('XDG_CONFIG_HOME', ''); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

const SAFE_CONFIG = '[core]\n\tbare = false\n';
const emptyHome = temp('r1r3-home-');
const fsWith = (over: Partial<TriageFileSystem> = {}): TriageFileSystem => ({ ...defaultTriageFileSystem, homeDir: () => emptyHome, ...over });
const CARD = { route: 'user', reasons: ['web-content-tainted'] } as const;

const base: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 't1', approvalId: 'a1',
  toolCallId: 'tool-1', toolName: 'Grep', kind: 'tool', title: 'search', detail: '', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
};
const readEvent = (toolName: string, detail: string): ApprovalRequestedEvent => ({ ...base, toolName, detail });
const command = (detail: string): ApprovalRequestedEvent => ({ ...base, toolName: 'Bash', kind: 'command', toolCallId: null, title: detail.slice(0, 40), detail });
const tainted = (event: ApprovalRequestedEvent, workspaceRoot: string, extra: Partial<ApprovalTriageInput> = {}) =>
  triageApproval({ permissionMode: 'proactive', event, workspaceRoot, isHeadSession: false, webTainted: true, fileSystem: fsWith(), ...extra });

const workspace = temp('r1r3-ws-');
const outside = temp('r1r3-out-');
mkdirSync(path.join(workspace, 'src'));
writeFileSync(path.join(workspace, 'src', 'a.ts'), 'x', 'utf8');
writeFileSync(path.join(workspace, '.env'), 'SECRET=1', 'utf8');
writeFileSync(path.join(workspace, 'notes.txt'), 'plain', 'utf8');
let envAlias: string | null = null;
try { envAlias = path.join(workspace, 'innocent.txt'); symlinkSync(path.join(workspace, '.env'), envAlias, 'file'); } catch { envAlias = null; }
let dirAlias: string | null = null;
try { mkdirSync(path.join(workspace, '.ssh')); writeFileSync(path.join(workspace, '.ssh', 'id_x'), 'k', 'utf8'); dirAlias = path.join(workspace, 'docs-link'); symlinkSync(path.join(workspace, '.ssh'), dirAlias, 'junction'); } catch { dirAlias = null; }

describe('3라운드 HIGH: 기존 정책 패턴이 놓치는 비밀 파일·폴더 이름', () => {
  it.each([
    '.env.production.local', '.env.development.local', '.env.test.local', '.env.local', '.envrc', 'sub/.env.staging.local', '.htpasswd',
    'certs/server.key', 'terraform.tfvars', 'infra/terraform.tfstate', 'keys/id.pem', '.npmrc', '.netrc', '.pypirc', '.git-credentials',
  ])('Read file_path: %s → 카드', (name) => {
    expect(tainted(readEvent('Read', `file_path: ${name}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: x\npath: ${name}`), workspace)).toEqual(CARD);
  });
  it.each(['.git', '.git/', '.git/config', '.ssh', '.ssh/', '.aws', '.aws/credentials', '.gnupg', '.kube/config', '.azure', '.docker/config.json', 'sub/.ssh'])('폴더·그 안의 파일 %s → 카드', (name) => {
    expect(tainted(readEvent('Grep', `pattern: url\npath: ${name}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Read', `file_path: ${name}`), workspace)).toEqual(CARD);
  });
  it('일반 파일·`.github`·`.gitignore`·`.eslintrc.json`은 자동', () => {
    for (const name of ['src/a.ts', 'notes.txt', '.github/workflows/ci.yml', '.gitignore', '.eslintrc.json', 'package.json', 'src/keyboard.ts', 'monkey.txt']) {
      expect(tainted(readEvent('Read', `file_path: ${name}`), workspace).route, name).toBe('auto');
    }
  });
});

describe('3라운드 HIGH: 8.3 짧은 이름·링크가 가린 비밀 파일', () => {
  it.each(['ENV~1', 'GIT~1/config', 'AWS~1/credentials', 'CREDEN~1.JSO', 'src/PROGRA~1/x'])('짧은 이름 %s → 카드', (name) => {
    expect(tainted(readEvent('Read', `file_path: ${name}`), workspace)).toEqual(CARD);
  });
  it('이름이 평범한 링크가 `.env`를 가리키면 실제 경로로 보고 카드', (ctx) => {
    if (envAlias === null) return ctx.skip();
    expect(tainted(readEvent('Read', 'file_path: innocent.txt'), workspace)).toEqual(CARD);
  });
  it('이름이 평범한 정션이 `.ssh`를 가리키면 실제 경로로 보고 카드', (ctx) => {
    if (dirAlias === null) return ctx.skip();
    expect(tainted(readEvent('Grep', 'pattern: x\npath: docs-link'), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Read', 'file_path: docs-link/id_x'), workspace)).toEqual(CARD);
  });
});

describe('3라운드: 글로브 형태 우회와 갈래 펼침 뒤 재판정', () => {
  it.each(['{.env,.npmrc}', '[.]env', '?env', '*/[.]env', '**/{.env,x}', '{.env,x}', '.{env,x}', '.gi[t]/config', '.aw[s]/credentials', '**/.git/**', '{.ssh,x}/id_x'])('글로브 %s → 카드', (pattern) => {
    expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: .\nglob: ${pattern}`), workspace)).toEqual(CARD);
  });
  it.each(['{C,D}:/Users/**', '.{.,x}/**', '@(a|/etc/passwd@(@(@(@(@(@(@(@(@(@(z))))))))))', '{a,{b,{c,{d,{e,{f,{g,{h,{i,/etc}}}}}}}}}/*', '{1,2,3,4,5,6,7,8,9}{1,2,3,4,5,6,7,8,9}/*'])('갈래를 이어 붙여 만든 루트·`..`·너무 깊거나 많은 갈래 %s → 카드', (pattern) => {
    expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace)).toEqual(CARD);
  });
  it('흔한 글로브는 계속 자동(펼친 갈래도 안쪽)', () => {
    for (const pattern of ['**/*.{ts,tsx}', '{src,docs}/**/*.md', 'src/**/*.@(ts|tsx)', '*.{js,json}', 'src/(app)/**/*.tsx', '**/*.test.ts', 'src/**']) {
      expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace).route, pattern).toBe('auto');
    }
  });
});

describe('3라운드: 배열 값의 각 항목을 따로 본다', () => {
  it('배열 항목 중 비밀 이름이 있으면 카드(한 이름으로 합쳐 콜론을 자르지 않는다)', () => {
    expect(tainted(readEvent('Grep', 'pattern: x\npath: ["x:y", ".env:"]'), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', 'pattern: x\npaths: ["src", ".env.local"]'), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', 'pattern: x\npaths: ["src","docs"]'), workspace).route).toBe('auto');
  });
});

describe('3라운드: `include` 값의 주석·전역 `core.hooksPath`(읽을 수 없는 머리줄 뒤)·긴 머리줄', () => {
  const status = command('git status');
  function repo(): string { const root = temp('r1r3-repo-'); mkdirSync(path.join(root, '.git')); writeFileSync(path.join(root, '.git', 'config'), SAFE_CONFIG, 'utf8'); return root; }
  function homeWith(files: Readonly<Record<string, string>>): TriageFileSystem {
    const home = temp('r1r3-gh-');
    for (const [relative, text] of Object.entries(files)) writeFileSync(path.join(home, relative), text, 'utf8');
    return fsWith({ homeDir: () => home });
  }
  it('주석이 붙은 include 경로도 읽어 검사한다', () => {
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[include]\n\tpath = work.cfg ; 업무용\n', 'work.cfg': '[core]\n\tfsmonitor = /x\n' }) })).toEqual(CARD);
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[include]\n\tpath = work.cfg # note\n', 'work.cfg': '[core]\n\tfsmonitor = /x\n' }) })).toEqual(CARD);
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[include]\n\tpath = "work.cfg" ; note\n', 'work.cfg': '[user]\n\tname = x\n' }) }).route).toBe('auto');
  });
  it('읽을 수 없는 머리줄 뒤의 hooksPath도 카드', () => {
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[core "unterminated\n\thooksPath = .githooks\n' }) })).toEqual(CARD);
  });
  it('64KB의 `[a][a]…` 한 줄도 2초 이내(머리줄은 8개까지만 벗긴다)', () => {
    const started = performance.now();
    const result = tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': `${'[a]'.repeat(21_000)}\n` }) });
    expect(result).toEqual(CARD);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('3라운드: 경계·성능', () => {
  it('`..` 16개는 자동(링크 검사만), 17개는 카드', () => {
    expect(tainted(readEvent('Read', `file_path: ${'src/../'.repeat(16)}src/a.ts`), workspace).route).toBe('auto');
    expect(tainted(readEvent('Read', `file_path: ${'src/../'.repeat(17)}src/a.ts`), workspace)).toEqual(CARD);
  });
  it('끝 점이 길게 이어진 이름도 2초 이내', () => {
    const started = performance.now();
    expect(tainted(readEvent('Read', `file_path: src/${'.'.repeat(7_900)}x`), workspace)).toEqual({ route: 'auto', reasons: [] }); // 끝이 점이 아닌 긴 이름은 안쪽 새 파일이라 자동
    expect(tainted(readEvent('Read', `file_path: src/a${'.'.repeat(7_900)}`), workspace)).toEqual(CARD);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
  it('글로브 갈래가 폭발하는 입력도 2초 이내에 카드', () => {
    const started = performance.now();
    expect(tainted(readEvent('Glob', `pattern: ${'{a,b}'.repeat(200)}`), workspace)).toEqual(CARD);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
