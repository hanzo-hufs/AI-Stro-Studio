/**
 * TASK-108-R1 REQ-7: ECC 독립 검토 2라운드(보안 A·TypeScript B)가 지적한 후보를 실제 판정으로 고정한다.
 * 핵심: 서로게이트 쌍에서 잘려 7,999자가 된 본문, 윈도 이름 정규화(`.env:스트림`)로 가린 비밀 파일, 글로브 괄호 안의 루트 경로, 모든 `..`의 링크 검사,
 * 전역 git 설정의 `include`·`core.hooksPath`·한 줄 다중 머리줄, 하위 모듈·`.exe` 훅, 다른 공급자의 읽기 도구 이름. 입력은 문자열로만 넣고 실행하지 않는다.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHAT_LIMITS, type ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { defaultTriageFileSystem, triageApproval, type ApprovalTriageInput, type TriageFileSystem } from '../../../src/main/failover/approval-triage';

const temps: string[] = [];
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix))); temps.push(dir); return dir; };
beforeAll(() => { vi.stubEnv('XDG_CONFIG_HOME', ''); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

const LIMIT = CHAT_LIMITS.approvalDetailChars;
const SAFE_CONFIG = '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://example.com/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';
const emptyHome = temp('r1r2-home-');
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

const workspace = temp('r1r2-ws-');
const outside = temp('r1r2-out-');
mkdirSync(path.join(workspace, 'src'));
writeFileSync(path.join(workspace, 'src', 'a.ts'), 'x', 'utf8');
let junction: string | null = null;
try { junction = path.join(workspace, 'jump'); symlinkSync(outside, junction, 'junction'); } catch { junction = null; }

function repo(): string {
  const root = temp('r1r2-repo-');
  mkdirSync(path.join(root, '.git'));
  writeFileSync(path.join(root, '.git', 'config'), SAFE_CONFIG, 'utf8');
  return root;
}
function homeWith(files: Readonly<Record<string, string>>): TriageFileSystem {
  const home = temp('r1r2-gh-');
  for (const [relative, text] of Object.entries(files)) {
    const target = path.join(home, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text, 'utf8');
  }
  return fsWith({ homeDir: () => home });
}

describe('2라운드 HIGH: 서로게이트 쌍에서 잘린 7,999자 본문(끝이 `…`)도 잘린 것으로 본다', () => {
  // truncateChars는 상한-1(7,999)자 위치가 높은 서로게이트의 가운데면 한 글자를 더 덜어 7,998자 + `…` = 7,999자를 만든다.
  const truncatedBySurrogate = (first: string) => `${first}${'a'.repeat(LIMIT - 1 - 1 - first.length)}…`;
  it.each(['Grep', 'Glob', 'LS', 'Read', 'NotebookRead'])('%s: 길이 7,999 + `…` 끝은 카드', (toolName) => {
    const detail = truncatedBySurrogate(toolName === 'Read' ? 'file_path: ' : 'pattern: ');
    expect(detail.length).toBe(LIMIT - 1);
    expect(tainted(readEvent(toolName, detail), workspace)).toEqual(CARD);
  });
  it('짧은 본문이 `…`로 끝나도 카드(잘렸는지 알 수 없는 쪽으로 본다), 7,998자 이하·`…` 없음은 자동', () => {
    expect(tainted(readEvent('Grep', 'pattern: wait…'), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: ${'a'.repeat(LIMIT - 12)}`), workspace).route).toBe('auto');
  });
});

describe('2라운드: 윈도 이름 정규화로 가린 비밀 파일은 카드', () => {
  it.each([
    '.env:Zone.Identifier', '.env:x', '.npmrc:x', '.netrc:stream', 'sub/.env:stream', '.aws/credentials:x', '"C:\\ws\\.env:x"',
  ])('Read file_path: %s → 카드', (name) => {
    expect(tainted(readEvent('Read', `file_path: ${name}`), workspace)).toEqual(CARD);
  });
  it.each(['.env.', '.npmrc.', '.aws.\\credentials', '.docker.\\config.json', '.env ', 'sub/.env.'])('끝 점·공백·중간 점으로 가린 %j → 카드', (name) => {
    expect(tainted(readEvent('Read', `file_path: ${name}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: x\npath: ${name}`), workspace)).toEqual(CARD);
  });
  it.each(['.en[v]', '.e?v', '.e*', '**/.e*', 'src/.np[m]rc', '.{env,x}'])('점 파일을 글자 없이 가리키는 글로브 %s → 카드', (pattern) => {
    expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: x\nglob: ${pattern}`), workspace)).toEqual(CARD);
  });
  it('일반 파일·점으로 시작하지 않는 글로브는 자동', () => {
    for (const name of ['src/a.ts', 'package.json', 'docs/readme.md', 'src/a.ts:']) {
      expect(tainted(readEvent('Read', `file_path: ${name}`), workspace).route, name).toBe('auto');
    }
    for (const pattern of ['*.env.example', '**/*.ts', 'src/**']) expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace).route, pattern).toBe('auto');
  });
});

describe('2라운드: 글로브 괄호·확장 글로브 안의 루트 경로', () => {
  it.each(['{/etc,src}/*', '{C:/Windows,src}/*', '{~,x}/*', '{$HOME,x}/*', '@(/etc)/*', '+(C:/Windows|src)/*', '{{/etc,a},b}/*', '{%APPDATA%,x}/*', '{\\\\server\\share,x}/*'])('Glob %s → 카드', (pattern) => {
    expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: x\nglob: ${pattern}`), workspace)).toEqual(CARD);
  });
  it('흔한 괄호 글로브는 자동', () => {
    for (const pattern of ['**/*.{ts,tsx}', '{src,docs}/**/*.md', 'src/**/*.@(ts|tsx)', '*.{js,json}', 'docs/{a,b}/*.md']) {
      expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace).route, pattern).toBe('auto');
    }
  });
});

describe('2라운드: 모든 `..` 앞 부분의 링크 검사와 끝 점·공백 이름', () => {
  it('첫 `..`가 안전해도 뒤의 `..` 앞이 링크면 카드', (ctx) => {
    if (junction === null) return ctx.skip();
    expect(tainted(readEvent('Read', 'file_path: src/../jump/../x'), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Read', 'file_path: src/../src/../src/a.ts'), workspace).route).toBe('auto');
  });
  it('작업 폴더가 링크·다른 이름을 거쳐도 안쪽 `..` 경로는 자동(오탐 없음)', (ctx) => {
    if (junction === null) return ctx.skip();
    const aliasRoot = temp('r1r2-alias-');
    const alias = path.join(aliasRoot, 'ws-link');
    try { symlinkSync(workspace, alias, 'junction'); } catch { return ctx.skip(); }
    expect(triageApproval({ permissionMode: 'proactive', event: readEvent('Read', 'file_path: src/../src/a.ts'), workspaceRoot: alias, isHeadSession: false, webTainted: true, fileSystem: fsWith() }).route).toBe('auto');
  });
  it.each(['src/a.ts.', 'src/.. /x', 'src /a.ts', 'src/a.ts .', 'dir./a.ts'])('끝 점·공백이 붙은 이름 %j → 카드', (name) => {
    expect(tainted(readEvent('Read', `file_path: ${name}`), workspace)).toEqual(CARD);
  });
  it('`..`이 17개를 넘으면 카드, 인라인 항목이 17개를 넘어도 카드', () => {
    expect(tainted(readEvent('Read', `file_path: ${'src/../'.repeat(17)}src/a.ts`), workspace)).toEqual(CARD);
    const many = JSON.stringify(Array.from({ length: 17 }, () => 'src/a.ts'));
    expect(tainted(readEvent('Grep', `pattern: x\npaths: ${many}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', 'pattern: x\npaths: ["src/a.ts","src"]'), workspace).route).toBe('auto');
  });
});

describe('2라운드: 다른 이름의 경로 입력란과 다른 공급자의 읽기 도구 이름', () => {
  it.each(['directory', 'dir', 'cwd', 'root', 'paths', 'files', 'AbsolutePath', 'SearchPath', 'target_directory'])('%s: C:\\Windows → 카드', (key) => {
    expect(tainted(readEvent('Grep', `pattern: x\n${key}: C:\\Windows`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: x\n${key}: src`), workspace).route).toBe('auto');
  });
  it('Copilot·Codex·agy가 `Grep`·`Read`라는 이름(사람이 읽는 제목·MCP 제목)으로 승인을 요청해도 면제하지 않는다', () => {
    for (const cli of ['copilot', 'codex', 'agy']) {
      expect(tainted(readEvent('Grep', 'pattern: x'), workspace, { cli }), cli).toEqual(CARD);
      expect(tainted(readEvent('Read', 'file_path: src/a.ts'), workspace, { cli }), cli).toEqual(CARD);
    }
    expect(tainted(readEvent('Read', 'file_path: src/a.ts'), workspace, { cli: 'claude' }).route).toBe('auto');
    expect(tainted(readEvent('Read', 'file_path: src/a.ts'), workspace).route).toBe('auto');
  });
});

describe('2라운드: 전역 git 설정의 include·hooksPath·한 줄 다중 머리줄', () => {
  const status = command('git status');
  it.each([
    ['core.hooksPath', { '.gitconfig': '[core]\n\thooksPath = .githooks\n' }],
    ['include → fsmonitor', { '.gitconfig': '[include]\n\tpath = extra\n', extra: '[core]\n\tfsmonitor = /x\n' }],
    ['includeIf(조건과 상관없이 읽음) → fsmonitor', { '.gitconfig': '[includeIf "gitdir:~/work/"]\n\tpath = ~/work.cfg\n', 'work.cfg': '[core]\n\tfsmonitor = /x\n' }],
    ['include 사슬 3단계 안', { '.gitconfig': '[include]\n\tpath = a\n', a: '[include]\n\tpath = b\n', b: '[include]\n\tpath = c\n', c: '[core]\n\tfsmonitor = /x\n' }],
    ['include 사슬이 너무 깊음', { '.gitconfig': '[include]\n\tpath = a\n', a: '[include]\n\tpath = b\n', b: '[include]\n\tpath = c\n', c: '[include]\n\tpath = d\n', d: '[core]\n\tbare = false\n' }],
    ['include 대상을 풀 수 없음', { '.gitconfig': '[include]\n\tpath = ~other/x\n' }],
    ['include 안의 훅 폴더', { '.gitconfig': '[include]\n\tpath = h\n', h: '[core]\n\thooksPath = /x\n' }],
    ['한 줄 다중 머리줄', { '.gitconfig': '[user][core]fsmonitor=1\n' }],
    ['한 줄 다중 머리줄(뒤 머리줄이 필터)', { '.gitconfig': '[user]\n[filter "x"][core] fsmonitor = /x\n' }],
  ])('%s → 카드', (_label, files) => {
    expect(tainted(status, repo(), { fileSystem: homeWith(files) })).toEqual(CARD);
  });
  it('안전한 include(신원 분리용 includeIf)·없는 include 파일은 자동', () => {
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[includeIf "gitdir:~/work/"]\n\tpath = ~/work.cfg\n', 'work.cfg': '[user]\n\temail = w@example.com\n' }) }).route).toBe('auto');
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[include]\n\tpath = missing.cfg\n' }) }).route).toBe('auto');
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[include]\n\tpath = "~/ok.cfg"\n', 'ok.cfg': '[alias]\n\tco = checkout\n' }) }).route).toBe('auto');
  });
  it('전역 설정 파일이 일반 파일이 아니면(폴더) 카드', () => {
    const home = temp('r1r2-dirhome-');
    mkdirSync(path.join(home, '.gitconfig'));
    expect(tainted(status, repo(), { fileSystem: fsWith({ homeDir: () => home }) })).toEqual(CARD);
  });
});

describe('2라운드: 하위 모듈·`.exe` 훅', () => {
  const status = command('git status');
  const withFile = (relative: string) => {
    const root = repo();
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, 'x', 'utf8');
    return root;
  };
  it.each([['.gitmodules', '.gitmodules'], ['.git/modules', '.git/modules/x/config'], ['post-index-change.exe', '.git/hooks/post-index-change.exe']])('%s → 카드', (_label, relative) => {
    expect(tainted(status, withFile(relative))).toEqual(CARD);
  });
  it('깨끗한 저장소는 자동(대조군)', () => { expect(tainted(status, repo()).route).toBe('auto'); });
});
