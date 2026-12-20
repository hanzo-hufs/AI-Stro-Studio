/**
 * TASK-108-R1 REQ-7: ECC 독립 검토(보안 A·TypeScript B) 1라운드가 지적한 후보를 실제 판정으로 고정한다.
 * 핵심: 드라이버가 8,000자에서 자른 승인 본문, 배열·객체 경로 값, 글로브의 `..`, 링크 뒤 `..`, 저장소 설정을 가리는 파일들(`commondir`·훅·`config.worktree`),
 * 윈도 실행 확장자, 전역 설정의 줄 구분 유니코드. 입력은 문자열로만 넣고 실행하지 않는다.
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
const emptyHome = temp('r1r1-home-');
const fsWith = (over: Partial<TriageFileSystem> = {}): TriageFileSystem => ({ ...defaultTriageFileSystem, homeDir: () => emptyHome, ...over });

const repo = (): string => { const root = temp('r1r1-repo-'); mkdirSync(path.join(root, '.git')); writeFileSync(path.join(root, '.git', 'config'), SAFE_CONFIG, 'utf8'); return root; };
const base: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 't1', approvalId: 'a1',
  toolCallId: 'tool-1', toolName: 'Grep', kind: 'tool', title: 'search', detail: '', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
};
const readEvent = (toolName: string, detail: string): ApprovalRequestedEvent => ({ ...base, toolName, detail });
const command = (detail: string): ApprovalRequestedEvent => ({ ...base, toolName: 'Bash', kind: 'command', toolCallId: null, title: detail.slice(0, 40), detail });
const tainted = (event: ApprovalRequestedEvent, workspaceRoot: string, extra: Partial<ApprovalTriageInput> = {}) =>
  triageApproval({ permissionMode: 'proactive', event, workspaceRoot, isHeadSession: false, webTainted: true, fileSystem: fsWith(), ...extra });
const CARD = { route: 'user', reasons: ['web-content-tainted'] } as const;

const workspace = temp('r1r1-ws-');
const outside = temp('r1r1-out-');
mkdirSync(path.join(workspace, 'src'));
writeFileSync(path.join(workspace, 'src', 'a.ts'), 'x', 'utf8');
let junction: string | null = null;
try { junction = path.join(workspace, 'jump'); symlinkSync(outside, junction, 'junction'); } catch { junction = null; }

describe('1라운드 HIGH: 드라이버가 8,000자에서 자른 승인 본문은 뒤쪽 경로를 볼 수 없으므로 카드', () => {
  const longValue = (n: number) => 'a'.repeat(n);
  it.each(['Grep', 'Glob', 'LS', 'Read', 'NotebookRead'])('%s: 상한 이상 길이의 본문은 카드(뒤쪽 `path:` 줄이 잘렸을 수 있다)', (toolName) => {
    const first = toolName === 'Read' ? 'file_path' : toolName === 'NotebookRead' ? 'notebook_path' : 'pattern';
    const truncated = `${first}: ${longValue(LIMIT)}\npath: C:\\Windows`.slice(0, LIMIT);
    expect(truncated.length).toBe(LIMIT);
    expect(tainted(readEvent(toolName, truncated), workspace)).toEqual(CARD);
    expect(tainted(readEvent(toolName, `${truncated}…`), workspace)).toEqual(CARD);
  });

  it('상한보다 짧으면(경로 없는 검색·안쪽 경로) 자동 유지', () => {
    expect(tainted(readEvent('Grep', `pattern: ${longValue(LIMIT - 20)}`), workspace).route).toBe('auto');
    expect(tainted(readEvent('Grep', `pattern: x\npath: src`), workspace).route).toBe('auto');
  });
});

describe('1라운드: 경로 값이 배열·객체·JSON 모양이면 카드', () => {
  it.each([
    ['JSON 배열 값', '{"path":["C:\\\\Windows"]}'],
    ['JSON 객체 값', '{"path":{"x":"C:\\\\Windows"}}'],
    ['JSON 숫자 값', '{"path":5}'],
    ['최상위 배열', '["/etc/passwd"]'],
    ['줄 값이 JSON 배열', 'path: ["C:\\\\Windows"]'],
    ['줄 값이 JSON 객체', 'file_path: {"a":"C:\\\\Windows"}'],
    ['줄 값이 깨진 JSON 배열', 'path: ["C:\\\\Windows"'],
  ])('%s → 카드', (_label, detail) => {
    expect(tainted(readEvent('Grep', detail), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Read', detail), workspace)).toEqual(CARD);
  });
  it('안쪽 경로의 JSON 배열 값은 자동', () => {
    expect(tainted(readEvent('Grep', 'path: ["src"]'), workspace).route).toBe('auto');
  });
});

describe('1라운드: Read·NotebookRead는 경로가 하나도 없으면 카드(경로가 필수인 도구)', () => {
  it.each(['', 'Read(file_path=/etc/x)', 'something: else', 'pattern: x'])('Read 본문 %j → 카드', (detail) => {
    expect(tainted(readEvent('Read', detail), workspace)).toEqual(CARD);
    expect(tainted(readEvent('NotebookRead', detail), workspace)).toEqual(CARD);
  });
  it('경로가 선택인 검색·목록 도구는 경로가 없어도 자동', () => {
    for (const toolName of ['Grep', 'Glob', 'LS']) expect(tainted(readEvent(toolName, 'pattern: x'), workspace).route, toolName).toBe('auto');
    expect(tainted(readEvent('LS', ''), workspace).route).toBe('auto');
  });
});

describe('1라운드: 글로브의 `..`와 괄호 확장', () => {
  it.each(['{../..,src}/*', '{..,src}/**', 'src/{..}/x', '**/../x', 'a/../../b/*', '*/..'])('Glob pattern %s → 카드', (pattern) => {
    expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', `pattern: x\nglob: ${pattern}`), workspace)).toEqual(CARD);
  });
  it('`..`이 없는 흔한 글로브는 자동', () => {
    for (const pattern of ['**/*.d.ts', 'src/**/*.{ts,tsx}', '*.md', 'docs/**']) expect(tainted(readEvent('Glob', `pattern: ${pattern}`), workspace).route, pattern).toBe('auto');
  });
});

describe('1라운드: 링크 뒤 `..`(POSIX는 링크를 따른 뒤 올라간다)', () => {
  it('정션을 거친 `..`는 글자로 접어 안쪽으로 보이더라도 카드', (ctx) => {
    if (junction === null) return ctx.skip();
    expect(tainted(readEvent('Read', 'file_path: jump/../src/a.ts'), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Read', 'file_path: src/../src/a.ts'), workspace).route).toBe('auto');
  });
});

describe('1라운드: 읽기 판정 중 파일 시스템 오류와 깊은 경로', () => {
  it('읽기 도구에서 파일 시스템 오류가 나도 사유는 web-content-tainted(정책 오류가 아니다)', () => {
    const files = fsWith({ realpath: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } });
    expect(tainted(readEvent('Read', 'file_path: src/a.ts'), workspace, { fileSystem: files })).toEqual(CARD);
  });
  it('존재하지 않는 깊은 경로는 부모를 끝없이 올라가지 않고 카드, 2초 이내', () => {
    const started = performance.now();
    expect(tainted(readEvent('Read', `file_path: ${'a/'.repeat(3_900)}x`), workspace)).toEqual(CARD);
    expect(performance.now() - started).toBeLessThan(2_000);
    // 얕은 새 경로는 자동.
    expect(tainted(readEvent('Read', 'file_path: new/a/b/c.ts'), workspace).route).toBe('auto');
  });
});

describe('1라운드: `git status` — 저장소 안의 숨은 실행 지점', () => {
  const status = command('git status');
  const withFile = (relative: string, content = 'x') => {
    const root = repo();
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    return root;
  };

  it('깨끗한 저장소는 자동(대조군)', () => { expect(tainted(status, repo()).route).toBe('auto'); });

  it.each([
    ['post-index-change 훅', '.git/hooks/post-index-change'],
    ['commondir', '.git/commondir'],
    ['config.worktree', '.git/config.worktree'],
    ['git.vbs', 'git.vbs'], ['git.vbe', 'git.vbe'], ['git.js', 'git.js'], ['git.jse', 'git.jse'], ['git.wsf', 'git.wsf'], ['git.wsh', 'git.wsh'],
    ['git.msc', 'git.msc'], ['git.py', 'git.py'], ['git.pyw', 'git.pyw'], ['git.lnk', 'git.lnk'],
  ])('%s가 있으면 카드', (_label, relative) => {
    expect(tainted(status, withFile(relative))).toEqual(CARD);
  });

  // 대소문자를 구분하지 않는 파일 시스템(윈도·macOS 기본)에서만 같은 이름이다.
  it.skipIf(process.platform === 'linux')('대문자 GIT.EXE도 카드(대소문자 구분 없는 파일 시스템)', () => {
    expect(tainted(status, withFile('GIT.EXE'))).toEqual(CARD);
  });

  it('설정 파일이 `.git` 밖을 가리키면 카드(가짜 파일 시스템)', () => {
    const root = repo();
    const outsideConfig = path.join(outside, 'config');
    const files = fsWith({ realpath: (file) => (file === path.join(root, '.git', 'config') ? outsideConfig : defaultTriageFileSystem.realpath(file)) });
    expect(tainted(status, root, { fileSystem: files })).toEqual(CARD);
  });

  it('윈도 실행 확장자 목록에 없는 평범한 파일(README 등)은 영향 없음', () => {
    const root = repo();
    for (const name of ['README.md', 'gitignore.txt', 'digit.exe', 'src.git']) writeFileSync(path.join(root, name), 'x', 'utf8');
    expect(tainted(status, root).route).toBe('auto');
  });
});

describe('1라운드: 전역 git 설정의 줄 구분 유니코드·깨진 머리줄', () => {
  const status = command('git status');
  const globalWith = (text: string) => {
    const home = temp('r1r1-gh-');
    writeFileSync(path.join(home, '.gitconfig'), text, 'utf8');
    return fsWith({ homeDir: () => home });
  };
  it.each([
    ['U+2028 뒤 값', '[core]\n\tfsmonitor = /x\u2028y\n'],
    ['U+2029 뒤 값', '[core]\n\tfsmonitor = /x\u2029y\n'],
    ['머리줄이 깨진 뒤의 키', '[core "unterminated\n\tfsmonitor = /x\n'],
    ['머리줄이 깨진 뒤의 필터', '[filter "x\n\tclean = /x\n'],
    ['알 수 없는 구역의 fsmonitor', '[whatever]\n\tfsmonitor = true\n'],
    ['머리줄 뒤 같은 줄 필터', '[filter "x"] clean = /x\n'],
  ])('%s → 카드', (_label, text) => {
    expect(tainted(status, repo(), { fileSystem: globalWith(text) })).toEqual(CARD);
  });
  it('일반 전역 설정은 자동', () => {
    expect(tainted(status, repo(), { fileSystem: globalWith('[user]\n\tname = A\n[alias]\n\tco = checkout\n') }).route).toBe('auto');
  });
});
