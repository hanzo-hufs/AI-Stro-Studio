/**
 * TASK-108-R1 REQ-4: 오염 턴 읽기 도구(Read·Grep·Glob·LS·NotebookRead)의 경로 판정 보강.
 * `~`·`$HOME`·`%USERPROFILE%` 시작, 링크·정션을 푼 실제 경로, 파싱할 수 없는 입력을 본다. 경로는 문자열로만 넣고 파일은 읽지 않는다.
 * 앞선 시험(approval-triage-web.test.ts)은 수정하지 않았다.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { triageApproval, type ApprovalTriageInput } from '../../../src/main/failover/approval-triage';

const temps: string[] = [];
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix))); temps.push(dir); return dir; };
afterAll(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

const root = temp('r1-ws-');
const outside = temp('r1-out-');
mkdirSync(path.join(root, 'src'));
mkdirSync(path.join(root, 'docs'));
writeFileSync(path.join(root, 'src', 'a.ts'), 'x', 'utf8');
writeFileSync(path.join(outside, 'secret.txt'), 'x', 'utf8');
mkdirSync(path.join(outside, 'deep'));

// 링크: 작업 폴더 안 → 밖 / 안 → 안. 정션은 권한 없이 만들어진다. 못 만들면 해당 시험은 건너뛴다.
let linkToOutside: string | null = null;
let linkToInside: string | null = null;
let fileLinkToOutside: string | null = null;
const linkSkipReasons: string[] = [];
try { linkToOutside = path.join(root, 'jump'); symlinkSync(outside, linkToOutside, 'junction'); } catch (error) { linkToOutside = null; linkSkipReasons.push(`정션(밖) 생성 실패: ${(error as Error).message}`); }
try { linkToInside = path.join(root, 'shortcut'); symlinkSync(path.join(root, 'src'), linkToInside, 'junction'); } catch (error) { linkToInside = null; linkSkipReasons.push(`정션(안) 생성 실패: ${(error as Error).message}`); }
try { fileLinkToOutside = path.join(root, 'secret-link.txt'); symlinkSync(path.join(outside, 'secret.txt'), fileLinkToOutside, 'file'); } catch (error) { fileLinkToOutside = null; linkSkipReasons.push(`파일 링크 생성 실패: ${(error as Error).message}`); }

const base: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 't1', approvalId: 'a1',
  toolCallId: 'tool-1', toolName: 'Read', kind: 'tool', title: 'read', detail: '', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
};
const read = (detail: string, toolName = 'Read'): ApprovalRequestedEvent => ({ ...base, toolName, detail });
const tainted = (event: ApprovalRequestedEvent, extra: Partial<ApprovalTriageInput> = {}) =>
  triageApproval({ permissionMode: 'proactive', event, workspaceRoot: root, isHeadSession: false, webTainted: true, ...extra });
const route = (detail: string, toolName = 'Read') => tainted(read(detail, toolName)).route;

describe('REQ-4 ① `~`·`$HOME`·`%USERPROFILE%`로 시작하는 경로는 작업 폴더 밖으로 본다', () => {
  it.each([
    '~', '~/notes.txt', '~\\notes.txt', '~user/notes.txt', '$HOME/notes.txt', '${HOME}/notes.txt', '$env:USERPROFILE\\notes.txt', '$USERPROFILE/notes.txt',
    '%USERPROFILE%\\notes.txt', '%HOMEPATH%\\notes.txt', '%APPDATA%\\x', 'src/$HOME/a.ts', 'src/%TEMP%/a.ts',
  ])('file_path: %s → 카드', (target) => {
    expect(route(`file_path: ${target}`), target).toBe('user');
    expect(tainted(read(`file_path: ${target}`))).toEqual({ route: 'user', reasons: ['web-content-tainted'] });
    // 검색 도구의 path도 같다.
    expect(route(`path: ${target}`, 'Grep'), target).toBe('user');
  });

  it('작업 폴더 안의 평범한 경로는 자동 유지', () => {
    for (const target of ['src/a.ts', './src/a.ts', 'docs', path.join(root, 'src', 'a.ts'), 'src/../docs', 'new/file.ts']) {
      expect(route(`file_path: ${target}`), target).toBe('auto');
    }
  });
});

describe('REQ-4 ② 존재하는 경로는 링크·정션을 푼 실제 경로로, 없으면 가장 가까운 존재하는 부모로 확인', () => {
  it('작업 폴더 밖을 가리키는 정션 안의 경로는 카드', (ctx) => {
    if (linkToOutside === null) return ctx.skip();
    expect(route(`file_path: ${path.join(linkToOutside, 'secret.txt')}`)).toBe('user');
    expect(route('file_path: jump/secret.txt')).toBe('user');
    expect(route('file_path: jump')).toBe('user');
    expect(route('path: jump', 'Grep')).toBe('user');
    expect(route('path: jump/deep', 'LS')).toBe('user');
  });

  it('정션 안에 아직 없는 파일(가장 가까운 존재하는 부모가 밖)도 카드', (ctx) => {
    if (linkToOutside === null) return ctx.skip();
    expect(route('file_path: jump/not-yet/new.txt')).toBe('user');
    expect(route('file_path: jump/deep/new.txt')).toBe('user');
  });

  it('작업 폴더 안을 가리키는 정션은 자동 유지', (ctx) => {
    if (linkToInside === null) return ctx.skip();
    expect(route('file_path: shortcut/a.ts')).toBe('auto');
    expect(route('file_path: shortcut/new.ts')).toBe('auto');
  });

  it('밖을 가리키는 파일 링크도 카드', (ctx) => {
    if (fileLinkToOutside === null) return ctx.skip();
    expect(route('file_path: secret-link.txt')).toBe('user');
  });

  it('존재하지 않는 경로는 가장 가까운 존재하는 부모(작업 폴더 안)로 판정해 자동', () => {
    expect(route('file_path: src/not-yet/new.ts')).toBe('auto');
    expect(route('file_path: brand-new-dir/new.ts')).toBe('auto');
  });

  it('존재하지 않는 경로가 `..`로 밖으로 나가면 카드', () => {
    expect(route('file_path: ../elsewhere/new.txt')).toBe('user');
    expect(route('file_path: src/../../elsewhere/new.txt')).toBe('user');
    expect(route(`file_path: ${path.join(outside, 'deep', 'nothing.txt')}`)).toBe('user');
  });

  it('작업 폴더 자체가 존재하지 않으면 글자 비교로만 판정한다(기존 동작 유지)', () => {
    const t = (detail: string) => triageApproval({ permissionMode: 'proactive', event: read(detail), workspaceRoot: 'C:\\repo-not-real', isHeadSession: false, webTainted: true }).route;
    expect(t('file_path: C:\\repo-not-real\\src\\a.ts')).toBe('auto');
    expect(t('file_path: C:\\elsewhere\\a.ts')).toBe('user');
  });
});

describe('REQ-4 ③ 파싱할 수 없는 입력은 카드', () => {
  it.each([
    ['따옴표 짝이 안 맞음', 'file_path: "src/a.ts'],
    ['따옴표 짝이 안 맞음(작은)', "file_path: 'src/a.ts"],
    ['NUL 문자', 'file_path: src/a.ts\u0000.txt'],
    ['URL 스킴', 'file_path: file:///C:/Users/me/a.txt'],
    ['URL 스킴(http)', 'path: https://example.com/x'],
    ['JSON 깨짐', '{"file_path": "src/a.ts"'],
    ['JSON 키 밖 경로', '{"file_path": "../elsewhere/a.ts"}'],
    ['JSON 중첩 경로', '{"input": {"path": "C:\\\\Windows\\\\System32"}}'],
    ['따옴표 안의 밖 경로', 'file_path: "C:\\Users\\me\\a.txt"'],
    ['작은따옴표 안의 밖 경로', "file_path: '../elsewhere/a.txt'"],
    ['너무 큰 입력', `file_path: src/a.ts\n${'x'.repeat(70_000)}`],
  ])('%s → 카드', (_label, detail) => {
    expect(route(detail), detail.slice(0, 40)).toBe('user');
  });

  it('JSON 모양이라도 안쪽 경로면 자동', () => {
    expect(route('{"file_path": "src/a.ts"}')).toBe('auto');
    expect(route('{"pattern": "TODO", "path": "src"}', 'Grep')).toBe('auto');
  });

  it('따옴표로 감싼 작업 폴더 안 경로는 자동', () => {
    expect(route('file_path: "src/a.ts"')).toBe('auto');
    expect(route(`file_path: '${path.join(root, 'src', 'a.ts')}'`)).toBe('auto');
  });

  it('경로 입력란이 없는 검색(작업 폴더 기준)은 자동 유지', () => {
    expect(route('pattern: TODO', 'Grep')).toBe('auto');
    expect(route('pattern: password secret', 'Grep')).toBe('auto');
    expect(route('', 'LS')).toBe('auto');
  });
});

describe('REQ-4 Glob 패턴·Grep glob 인자의 경로', () => {
  it.each(['../**/*.ts', '..\\x\\*', 'C:\\Users\\**\\*.key', '~/**', '$HOME/**', '/etc/*', 'src/../../x/**'])('Glob pattern: %s → 카드', (pattern) => {
    expect(route(`pattern: ${pattern}`, 'Glob'), pattern).toBe('user');
  });
  it('Glob 패턴이 작업 폴더 안이면 자동', () => {
    for (const pattern of ['**/*.ts', 'src/**/*.ts', '*.md', 'docs/{a,b}/*.md']) expect(route(`pattern: ${pattern}`, 'Glob'), pattern).toBe('auto');
  });
  it('Grep의 glob 입력란이 밖을 가리키면 카드', () => {
    expect(route('pattern: x\nglob: ../**', 'Grep')).toBe('user');
    expect(route('pattern: x\nglob: *.ts', 'Grep')).toBe('auto');
  });
  it('Grep의 `pattern`(정규식)은 경로로 보지 않는다', () => {
    expect(route('pattern: ../..', 'Grep')).toBe('auto');
    expect(route('pattern: C:\\\\Users', 'Grep')).toBe('auto');
  });
});

describe('REQ-4 회귀·사유·기존 동작', () => {
  it('오염 턴이 아니면 읽기 판정은 바뀌지 않는다', () => {
    const outsideRead = read('file_path: ~/notes.txt');
    expect(triageApproval({ permissionMode: 'proactive', event: outsideRead, workspaceRoot: root, isHeadSession: false }).route).toBe('auto');
    expect(triageApproval({ permissionMode: 'proactive', event: outsideRead, workspaceRoot: root, isHeadSession: false, webTainted: false }).route).toBe('auto');
  });
  it('비밀 파일은 여전히 카드', () => {
    expect(tainted(read(`file_path: ${path.join(root, '.env')}`))).toEqual({ route: 'user', reasons: ['web-content-tainted'] });
  });
  it('링크 시험을 건너뛰는 경우 그 사유가 시험 출력에 남는다(보고서 §5)', () => {
    if (linkSkipReasons.length > 0) console.warn(`TASK-108-R1 링크 시험 일부 건너뜀: ${linkSkipReasons.join(' | ')}`);
    // 링크를 만들지 못한 항목마다 건너뜀 사유가 정확히 하나씩 기록된다(조용히 사라지지 않는다).
    const missing = [linkToOutside, linkToInside, fileLinkToOutside].filter((link) => link === null).length;
    expect(linkSkipReasons).toHaveLength(missing);
  });
});
