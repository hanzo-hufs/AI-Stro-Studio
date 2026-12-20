/**
 * TASK-108-R1 REQ-1·REQ-2·REQ-3: 오염 턴(웹 조회 직후)의 `git status` 정확 허용과 git 실행 설정 확인.
 * 위험 입력은 `triageApproval`에 문자열로만 넣고 어디서도 실행하지 않는다. 작업 폴더는 임시 폴더에 만든 가짜 저장소다.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { defaultTriageFileSystem, triageApproval, type ApprovalTriageInput, type TriageFileSystem } from '../../../src/main/failover/approval-triage';

const temps: string[] = [];
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix))); temps.push(dir); return dir; };
// 전역 git 설정 위치가 개발자 PC의 환경 변수에 흔들리지 않게 한다(홈은 아래 `fsWith`가 빈 임시 폴더로 바꾼다).
beforeAll(() => { vi.stubEnv('XDG_CONFIG_HOME', ''); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

const SAFE_CONFIG = [
  '[core]', '\trepositoryformatversion = 0', '\tfilemode = false', '\tbare = false', '\tlogallrefupdates = true', '\tsymlinks = false', '\tignorecase = true',
  '[remote "origin"]', '\turl = https://github.com/example/repo.git', '\tfetch = +refs/heads/*:refs/remotes/origin/*',
  '[branch "main"]', '\tremote = origin', '\tmerge = refs/heads/main', '[user]', '\tname = Dev', '\temail = dev@example.com', '',
].join('\n');

function makeRepo(config: string | null = SAFE_CONFIG): string {
  const root = temp('r1-repo-');
  mkdirSync(path.join(root, '.git'));
  if (config !== null) writeFileSync(path.join(root, '.git', 'config'), config, 'utf8');
  return root;
}

const emptyHome = temp('r1-home-');
const fsWith = (over: Partial<TriageFileSystem> = {}): TriageFileSystem => ({ ...defaultTriageFileSystem, homeDir: () => emptyHome, ...over });

const base: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 't1', approvalId: 'a1',
  toolCallId: null, toolName: 'Bash', kind: 'command', title: 'git status', detail: 'git status', changes: [],
  allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
};
const cmd = (detail: string, over: Partial<ApprovalRequestedEvent> = {}): ApprovalRequestedEvent => ({ ...base, title: detail.slice(0, 40), detail, ...over });
const tainted = (event: ApprovalRequestedEvent, workspaceRoot: string | null, extra: Partial<ApprovalTriageInput> = {}) =>
  triageApproval({ permissionMode: 'proactive', event, workspaceRoot, isHeadSession: false, webTainted: true, fileSystem: fsWith(), ...extra });
const plain = (event: ApprovalRequestedEvent, workspaceRoot: string | null, extra: Partial<ApprovalTriageInput> = {}) =>
  triageApproval({ permissionMode: 'proactive', event, workspaceRoot, isHeadSession: false, fileSystem: fsWith(), ...extra });

const WEB_TAINTED = { route: 'user', reasons: ['web-content-tainted'] } as const;

describe('REQ-1·REQ-2 오염 턴의 정확한 `git status`·`git status --short`만 자동', () => {
  it('오염 턴의 `git status`·`git status --short`는 카드 없이 자동이다(감사 사유는 새로 만들지 않는다)', () => {
    const root = makeRepo();
    expect(tainted(cmd('git status'), root)).toEqual({ route: 'auto', reasons: [] });
    expect(tainted(cmd('git status --short'), root)).toEqual({ route: 'auto', reasons: [] });
  });

  it('오염 표시가 없거나 false인 턴의 판정은 바뀌지 않는다(회귀)', () => {
    const root = makeRepo();
    for (const detail of ['git status', 'git status --short', 'git status -uall', 'npm test', 'git diff', 'git log --oneline', 'git commit -m "x"', 'ls']) {
      expect(plain(cmd(detail), root, { webTainted: false }), detail).toEqual(plain(cmd(detail), root));
      expect(plain(cmd(detail), root, { webTainted: undefined }), detail).toEqual(plain(cmd(detail), root));
    }
    expect(plain(cmd('git status'), root).route).toBe('auto');
  });

  it('같은 오염 턴의 `npm test`·`git diff`·`git log`·`ls`·`dir`·`cat`·`type`은 계속 카드', () => {
    const root = makeRepo();
    for (const detail of ['npm test', 'git diff', 'git log', 'git log --oneline', 'git diff --stat', 'ls', 'dir', 'cat README.md', 'type README.md', 'npx tsc', 'git branch', 'git show']) {
      expect(tainted(cmd(detail), root), detail).toEqual(WEB_TAINTED);
    }
  });

  const VARIANTS: readonly string[] = [
    // 환경 변수 접두
    'GIT_DIR=/tmp/x git status', 'GIT_CONFIG_GLOBAL=/tmp/g git status', 'HOME=/tmp/h git status', 'PAGER=cat git status', 'PATH=/tmp:$PATH git status',
    'LANG=C git status', 'env HOME=/tmp git status', 'GIT_EXTERNAL_DIFF=x git status --short',
    // 전역 옵션
    'git -C . status', 'git -C .. status', 'git -c core.fsmonitor=x status', 'git --git-dir=/tmp/x status', 'git --work-tree=/tmp status',
    'git --no-optional-locks status', 'git --no-pager status',
    // 경로·글로브·다른 옵션·약어
    'git status -- src', 'git status -- *', 'git status .', 'git status src/', 'git status -uall', 'git status --ignored', 'git status -s', 'git status -sb',
    'git status --porcelain', 'git status --branch', 'git status --short --branch', 'git status --short --', 'git status -z', 'git status --untracked-files=all',
    'git status --short --short', 'git status --no-optional-locks',
    // 공백·탭·줄바꿈·대소문자·실행 파일 표기·따옴표
    ' git status', 'git status ', 'git  status', 'git\tstatus', 'git status\n', '\ngit status', 'git status\r\n', 'git status --short ', 'GIT status', 'Git Status', 'git STATUS',
    'git.exe status', '/usr/bin/git status', 'C:\\Program Files\\Git\\cmd\\git.exe status', '"git" status', 'git "status"', "'git' status", "git 'status'",
    // 연결·리다이렉션·치환·변수
    'git status;', 'git status; id', 'git status && id', 'git status || id', 'git status | cat', 'git status & id', 'git status > out.txt', 'git status 2>&1',
    'git status $(id)', 'git status `id`', 'git status ${X}', 'git status %X%', 'git status $X', 'git status --short;id', 'git status # comment', 'git status\ngit log',
    // 별칭·이름 가림·다른 셸 표기
    'alias g=git; g status', 'g=git; $g status', 'g""it status', 'gi\\\nt status', 'git \\\n status', '& git status', "& 'git' status", 'cmd /c git status',
    'powershell -c "git status"', "bash -c 'git status'", 'command git status', 'exec git status', 'time git status', 'nohup git status', 'git status\u200b',
    // 병적 길이
    `git status${' '.repeat(9_000)}`, `git status ${'a'.repeat(9_000)}`, `git${' '.repeat(9_000)}status`, `${' '.repeat(9_000)}git status`,
  ];

  it(`변형 ${VARIANTS.length}개는 모두 카드(오염 턴)이고 병적 입력도 2초 이내다`, () => {
    expect(VARIANTS.length).toBeGreaterThanOrEqual(40);
    const root = makeRepo();
    const started = performance.now();
    const leaks = VARIANTS.flatMap((detail) => { const t = tainted(cmd(detail), root); return t.route === 'auto' ? [`${JSON.stringify(detail.slice(0, 60))} → auto`] : []; });
    expect(leaks).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('오염되지 않은 턴에서 자동 또는 위임인 변형도 오염 턴에서는 사용자에게 보낸다', () => {
    const root = makeRepo();
    const reachingExactMatch = VARIANTS.filter((detail) => plain(cmd(detail), root).route !== 'user');
    expect(reachingExactMatch.length).toBeGreaterThanOrEqual(25);
    for (const detail of reachingExactMatch) expect(tainted(cmd(detail), root).route, detail.slice(0, 40)).toBe('user');
  });

  it('command 종류가 아니거나 변경 목록·일회 승인이 이상하면 카드', () => {
    const root = makeRepo();
    expect(tainted(cmd('git status', { kind: 'tool', toolCallId: 'x', toolName: 'mystery' }), root).route).toBe('user');
    expect(tainted(cmd('git status', { kind: 'file-change', changes: [{ path: path.join(root, 'a.txt'), kind: 'update', diff: null }] }), root).route).toBe('user');
    expect(tainted(cmd('git status', { changes: [{ path: path.join(root, 'a.txt'), kind: 'update', diff: null }] }), root).route).toBe('user');
    expect(tainted(cmd('git status', { allowed: ['deny'] }), root)).toEqual({ route: 'user', reasons: ['allow-once-unavailable'] });
    expect(tainted(cmd('git status'), root, { permissionMode: 'ask' })).toEqual({ route: 'user', reasons: ['mode-not-proactive'] });
    expect(tainted(cmd('git status'), root, { stopped: true })).toEqual({ route: 'user', reasons: ['stopped'] });
    expect(tainted(cmd('git status'), null)).toEqual({ route: 'user', reasons: ['workspace-unavailable'] });
  });

  it('자동으로 풀린 `git status`도 오염 상태의 다른 규칙(작업 폴더·잠금)을 덮어쓰지 않는다: 위험 게이트가 있으면 카드', () => {
    const root = makeRepo();
    expect(tainted(cmd('git status', { gateRules: ['G-03', 'G-10'] }), root).route).toBe('user');
    expect(tainted(cmd('git status', { gateRules: ['G-03', 'G-19'] }), root).route).toBe('user');
  });
});

describe('REQ-3 git 실행 설정 확인', () => {
  const status = cmd('git status');
  const autoWith = (config: string | null) => tainted(status, makeRepo(config), {}).route;

  it('흔한 안전한 설정(core·remote·branch·user)은 자동', () => {
    expect(autoWith(SAFE_CONFIG)).toBe('auto');
    expect(autoWith(SAFE_CONFIG.replace(/\n/g, '\r\n'))).toBe('auto');
    expect(autoWith(`# 주석\n; 주석\n${SAFE_CONFIG}`)).toBe('auto');
    expect(autoWith('[core]\n\tbare = false\n')).toBe('auto');
  });

  it.each([
    ['fsmonitor', '[core]\n\tfsmonitor = /tmp/evil'],
    ['fsmonitor 대문자', '[Core]\n\tFsMonitor = true'],
    ['pager', '[core]\n\tpager = /tmp/evil'],
    ['sshCommand', '[core]\n\tsshCommand = /tmp/evil'],
    ['hooksPath', '[core]\n\thooksPath = /tmp/hooks'],
    ['core.worktree', '[core]\n\tworktree = ../other'],
    ['core.editor', '[core]\n\teditor = /tmp/evil'],
    ['alias', '[alias]\n\tst = !/tmp/evil'],
    ['filter', '[filter "x"]\n\tclean = /tmp/evil'],
    ['diff 외부', '[diff]\n\texternal = /tmp/evil'],
    ['include', '[include]\n\tpath = /tmp/more'],
    ['includeIf', '[includeIf "gitdir:/"]\n\tpath = /tmp/more'],
    ['extensions', '[extensions]\n\tworktreeConfig = true'],
    ['submodule', '[submodule "s"]\n\turl = https://example.com/s.git'],
    ['credential', '[credential]\n\thelper = /tmp/evil'],
    ['safe 구역 뒤의 위험 키', `${SAFE_CONFIG}\n[core]\n\tfsmonitor = x`],
    ['머리줄 뒤 같은 줄의 키', '[core] fsmonitor = /tmp/evil'],
    ['머리줄 뒤 같은 줄의 키(허용 키 뒤)', '[core]\n\tbare = false\n[user] name = x\n[core] fsmonitor = y'],
    ['구역 없는 키', 'fsmonitor = /tmp/evil'],
    ['옛 구역 표기', '[core.fsmonitor]\n\tx = y'],
    ['따옴표 없는 하위 구역', '[remote origin]\n\turl = x'],
    ['허용하지 않는 하위 구역', '[core "x"]\n\tbare = false'],
    ['줄 잇기', '[core]\n\tbare = false \\\n\tfsmonitor = x'],
    ['알 수 없는 줄', '[core]\n\tbare = false\n garbage ;;; ===\n'],
    ['NUL', '[core]\n\tbare = false\u0000\n'],
    ['홀로 CR', '[core]\r\tfsmonitor = x\n'],
    ['허용하지 않는 알 수 없는 키', '[core]\n\tsomethingnew = 1'],
  ])('실행 설정(%s)이 있으면 `git status`도 카드', (_label, config) => {
    expect(autoWith(config)).toBe('user');
    expect(tainted(status, makeRepo(config))).toEqual(WEB_TAINTED);
  });

  it('설정 파일이 없거나 저장소가 아니거나 읽을 수 없으면 카드(안전 쪽)', () => {
    expect(autoWith(null)).toBe('user');
    const noGit = temp('r1-nogit-');
    expect(tainted(status, noGit).route).toBe('user');
    expect(tainted(status, path.join(noGit, 'missing')).route).toBe('user');
    const gitFile = temp('r1-gitfile-');
    writeFileSync(path.join(gitFile, '.git'), 'gitdir: ../elsewhere/.git\n', 'utf8');
    expect(tainted(status, gitFile).route).toBe('user');
    const configIsDir = temp('r1-cfgdir-');
    mkdirSync(path.join(configIsDir, '.git', 'config'), { recursive: true });
    expect(tainted(status, configIsDir).route).toBe('user');
    expect(autoWith(`${SAFE_CONFIG}${'# padding\n'.repeat(8_000)}`)).toBe('user');
    expect(tainted(status, 'C:\\repo').route).toBe('user');
  });

  it('읽기 오류가 나면 카드(예외를 삼키지 않고 안전 쪽)', () => {
    const root = makeRepo();
    const boom = fsWith({ readText: () => { throw new Error('EIO'); } });
    expect(tainted(status, root, { fileSystem: boom })).toEqual(WEB_TAINTED);
    expect(tainted(status, root, { fileSystem: fsWith({ realpath: () => { throw new Error('EACCES'); } }) }).route).toBe('user');
  });

  it('작업 폴더에 `git` 실행 파일처럼 보이는 파일이 있으면 카드(윈도 cmd의 현재 폴더 우선 탐색)', () => {
    for (const name of ['git', 'git.exe', 'git.cmd', 'git.bat', 'git.com', 'git.ps1']) {
      const root = makeRepo();
      writeFileSync(path.join(root, name), 'x', 'utf8');
      expect(tainted(status, root).route, name).toBe('user');
    }
  });

  it('`.git`이 링크(정션)이면 카드', (ctx) => {
    const outside = temp('r1-outside-');
    mkdirSync(path.join(outside, 'gitdir'));
    writeFileSync(path.join(outside, 'gitdir', 'config'), SAFE_CONFIG, 'utf8');
    const linkedGit = temp('r1-linkedgit-');
    try { symlinkSync(path.join(outside, 'gitdir'), path.join(linkedGit, '.git'), 'junction'); } catch { return ctx.skip(); }
    expect(tainted(status, linkedGit).route).toBe('user');
  });

  it('전역 git 설정의 파일 감시 프로그램·사용자 필터가 있으면 카드, 일반 별칭·자격 증명은 자동', () => {
    const root = makeRepo();
    // 실제 임시 홈 폴더에 `.gitconfig`를 쓴다(가짜 경로가 운영체제마다 달라지지 않게).
    const withHome = (text: string | null) => {
      const home = temp('r1-gh-');
      if (text !== null) writeFileSync(path.join(home, '.gitconfig'), text, 'utf8');
      return fsWith({ homeDir: () => home });
    };
    expect(tainted(status, root, { fileSystem: withHome(null) }).route).toBe('auto');
    expect(tainted(status, root, { fileSystem: withHome('[alias]\n\tco = checkout\n[credential]\n\thelper = manager\n[user]\n\tname = x\n') }).route).toBe('auto');
    expect(tainted(status, root, { fileSystem: withHome('[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tprocess = git-lfs filter-process\n') }).route).toBe('auto');
    expect(tainted(status, root, { fileSystem: withHome('[core]\n\tfsmonitor = /tmp/evil\n') }).route).toBe('user');
    expect(tainted(status, root, { fileSystem: withHome('[filter "x"]\n\tclean = /tmp/evil\n') }).route).toBe('user');
    expect(tainted(status, root, { fileSystem: withHome('[core] fsmonitor = /tmp/evil\n') }).route).toBe('user');
  });
});
