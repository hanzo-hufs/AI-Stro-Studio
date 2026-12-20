/**
 * TASK-108-R1 REQ-7: 마지막 코드 변경 뒤 재실행한 ECC 독립 검토(보안 A·TypeScript B)가 지적한 후보를 실제 판정으로 고정한다.
 * 핵심: 드라이브 상대 한 조각 경로(`C:.envrc`), 검색 도구 `glob` 값의 공백·쉼표 다중 패턴, 판정 한 건의 파일 시스템 호출 총량 상한, `include` 값의 공백 없는 `#`.
 * 입력은 문자열로만 넣고 실행하지 않는다.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { defaultTriageFileSystem, triageApproval, type ApprovalTriageInput, type TriageFileSystem } from '../../../src/main/failover/approval-triage';

const temps: string[] = [];
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix))); temps.push(dir); return dir; };
beforeAll(() => { vi.stubEnv('XDG_CONFIG_HOME', ''); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

const emptyHome = temp('r1r4-home-');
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

const workspace = temp('r1r4-ws-');
mkdirSync(path.join(workspace, 'src'));
writeFileSync(path.join(workspace, 'src', 'a.ts'), 'x', 'utf8');
writeFileSync(path.join(workspace, '.envrc'), 'export X=1', 'utf8');

describe('4라운드 HIGH(윈도): 드라이브 상대 한 조각 경로가 비밀 이름을 가리지 못한다', () => {
  // `C:.envrc`는 윈도에서 "C 드라이브의 현재 폴더의 .envrc"다. 작업 폴더가 C 드라이브가 아니면 다른 드라이브의 경로가 되어 밖으로 카드.
  const drive = path.parse(workspace).root.slice(0, 2);
  it.skipIf(process.platform !== 'win32')('`<드라이브>:.envrc`·`<드라이브>:.env.production.local`·`<드라이브>:server.key` → 카드', () => {
    for (const name of ['.envrc', '.env.production.local', 'server.key', '.htpasswd']) {
      expect(tainted(readEvent('Read', `file_path: ${drive}${name}`), workspace), name).toEqual(CARD);
      expect(tainted(readEvent('Grep', `pattern: .\npath: ${drive}${name}`), workspace), name).toEqual(CARD);
    }
  });
  it('작업 폴더 상대 이름은 같은 이름이면 카드(드라이브 표기 없이)', () => {
    for (const name of ['.envrc', '.env.production.local', 'server.key', 'terraform.tfvars']) expect(tainted(readEvent('Read', `file_path: ${name}`), workspace), name).toEqual(CARD);
  });
});

describe('4라운드: 검색 도구 `glob` 값의 공백·쉼표 다중 패턴은 조각마다 판정', () => {
  it.each(['*.md .env*', '*.md,.env.production.local', '*.ts server.key', '*.ts\t.npmrc', '*.md , .ssh/*', '*.ts,*.tsx .gi[t]/config'])('glob: %s → 카드', (value) => {
    expect(tainted(readEvent('Grep', `pattern: .\nglob: ${value}`), workspace)).toEqual(CARD);
  });
  it.each(['*.ts *.tsx', '*.ts,*.tsx', '*.{ts,tsx}', 'src/**/*.ts docs/**', '*.md, *.txt'])('안전한 다중 패턴 glob: %s → 자동', (value) => {
    expect(tainted(readEvent('Grep', `pattern: x\nglob: ${value}`), workspace).route).toBe('auto');
  });
  it('밖을 가리키는 조각이 하나만 있어도 카드', () => {
    expect(tainted(readEvent('Grep', 'pattern: x\nglob: *.ts ../**'), workspace)).toEqual(CARD);
    expect(tainted(readEvent('Grep', 'pattern: x\nglob: *.ts,C:/Windows/**'), workspace)).toEqual(CARD);
  });
});

describe('4라운드: 파일 시스템 호출 총량 상한', () => {
  it('갈래 64개 × 존재하지 않는 깊은 경로 × 여러 줄도 빠르게 카드(호출 상한 초과)', () => {
    const line = `glob: {${'a,'.repeat(63)}a}${'/x'.repeat(55)}`;
    const detail = `pattern: x\n${Array.from({ length: 28 }, () => line).join('\n')}`;
    expect(detail.length).toBeLessThan(7_900);
    const started = performance.now();
    let calls = 0;
    const counting = fsWith({ realpath: (file) => { calls += 1; return defaultTriageFileSystem.realpath(file); } });
    expect(tainted(readEvent('Grep', detail), workspace, { fileSystem: counting })).toEqual(CARD);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(calls).toBeLessThanOrEqual(520);
  });
  it('일반 입력은 상한에 닿지 않는다(여러 경로·`git status` 점검)', () => {
    let calls = 0;
    const counting = fsWith({ realpath: (file) => { calls += 1; return defaultTriageFileSystem.realpath(file); } });
    expect(tainted(readEvent('Grep', 'pattern: x\npath: src\nglob: *.ts'), workspace, { fileSystem: counting }).route).toBe('auto');
    expect(calls).toBeLessThan(40);
  });
  it('판정 중 파일 시스템이 늦게 실패해도(읽기 도구) 사유는 web-content-tainted', () => {
    let calls = 0;
    const flaky = fsWith({ realpath: (file) => { calls += 1; if (calls > 3) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return defaultTriageFileSystem.realpath(file); } });
    expect(tainted(readEvent('Read', 'file_path: src/a.ts'), workspace, { fileSystem: flaky })).toEqual(CARD);
  });
});

describe('4라운드: `include` 값의 공백 없는 주석 글자', () => {
  const status = command('git status');
  function repo(): string { const root = temp('r1r4-repo-'); mkdirSync(path.join(root, '.git')); writeFileSync(path.join(root, '.git', 'config'), '[core]\n\tbare = false\n', 'utf8'); return root; }
  function homeWith(files: Readonly<Record<string, string>>): TriageFileSystem {
    const home = temp('r1r4-gh-');
    for (const [relative, text] of Object.entries(files)) writeFileSync(path.join(home, relative), text, 'utf8');
    return fsWith({ homeDir: () => home });
  }
  it.each(['work.cfg#note', 'work.cfg;note', 'work.cfg #note', '"work.cfg"#note'])('include path = %s → 파일을 읽어 fsmonitor를 잡아 카드', (value) => {
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': `[include]\n\tpath = ${value}\n`, 'work.cfg': '[core]\n\tfsmonitor = /x\n' }) })).toEqual(CARD);
  });
  it('안전한 include는 자동', () => {
    expect(tainted(status, repo(), { fileSystem: homeWith({ '.gitconfig': '[include]\n\tpath = work.cfg#note\n', 'work.cfg': '[user]\n\tname = x\n' }) }).route).toBe('auto');
  });
});
