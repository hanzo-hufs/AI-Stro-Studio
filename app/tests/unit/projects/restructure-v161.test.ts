/**
 * TASK-308: 삭제 세션 아카이브 · 6대 호환성 점검 · 배포본 문서 보강.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  ARCHIVE_REF_PERMISSION,
  archiveRetiredSessions,
  countGhostDispatchItems,
  countRosterRoleRows,
  diffRestructureRoles,
  ensureBodyHubFolders,
  formatArchiveStamp,
  formatRestructureNotice,
  historyFileName,
  hubFolderId,
  sanitizeDeptForFilename,
  verifyPostRestructureCompatibility,
} from '../../../src/main/projects/retired-archive';
import { initialRootDocuments } from '../../../src/main/setup/project-documents';

const head: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
const eng: ProjectRoleSpec = { rank: 'Body', dept: '코어', cli: 'codex', model: 'gpt-6.2-sol', effort: 'medium' };
const ui: ProjectRoleSpec = { rank: 'Body', dept: 'UI', cli: 'claude', model: 'claude-sonnet', effort: 'high' };
const grok: ProjectRoleSpec = { rank: 'Body', dept: '보안', cli: 'grok', model: 'grok-4.6', effort: 'medium' };

let scratch: string;
beforeEach(async () => { scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'ai-stro-v161-')); });
afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

describe('파일명·경로 규칙', () => {
  it('대화 파일 이름은 projectId+roleKey SHA-256 앞 16자다', () => {
    expect(historyFileName('p1', 'role-2')).toMatch(/^h-[0-9a-f]{16}\.jsonl$/);
    expect(historyFileName('p1', 'role-2')).toBe(historyFileName('p1', 'role-2'));
    expect(historyFileName('p1', 'role-2')).not.toBe(historyFileName('p1', 'role-3'));
  });

  it('부서명에서 제어문자와 경로 구분자를 제거하고 agy는 gemini 폴더다', () => {
    expect(sanitizeDeptForFilename('코어/개발\n팀')).toBe('코어개발팀');
    expect(sanitizeDeptForFilename('..\\secret')).toBe('secret');
    expect(hubFolderId('agy')).toBe('gemini');
    expect(hubFolderId('grok')).toBe('grok');
  });
});

describe('archiveRetiredSessions', () => {
  it('대화 기록을 마스킹해 retired_sessions에 원자 저장하고 빈 기록도 안전하다', async () => {
    const workspace = path.join(scratch, 'ws');
    const userData = path.join(scratch, 'ud');
    await mkdir(path.join(workspace, '_ai_hub', '00_plan'), { recursive: true });
    const roleKey = 'role-2';
    const history = historyFileName('proj-1', roleKey);
    await mkdir(path.join(userData, 'chat'), { recursive: true });
    await writeFile(path.join(userData, 'chat', history), [
      JSON.stringify({ kind: 'user', id: 'u1', at: '2026-12-19T00:00:00.000Z', turnId: 't1', text: 'token sk-abcdefghijklmnop1234', origin: 'user' }),
      JSON.stringify({ kind: 'assistant', id: 'a1', at: '2026-12-19T00:00:01.000Z', turnId: 't1', markdown: 'contact a@b.com' }),
      JSON.stringify({ kind: 'tool', id: 'x1', at: '2026-12-19T00:00:02.000Z', turnId: 't1', name: 'Read', title: 'read', toolKind: 'read', input: '{}', status: 'completed', output: 'ok', exitCode: 0, changes: [] }),
    ].join('\n') + '\n', 'utf8');

    const result = await archiveRetiredSessions({
      workspaceRoot: workspace,
      userDataDir: userData,
      projectId: 'proj-1',
      restructureId: 'rs-1',
      now: new Date(Date.UTC(2026, 11, 19, 9, 15)),
      slots: [
        { roleKey, dept: 'UI', cli: 'claude', model: 'claude-sonnet' },
        { roleKey: 'role-9', dept: '미사용', cli: 'grok', model: 'grok-4.6' },
      ],
    });
    expect(result.warnings).toEqual([]);
    expect(result.files).toHaveLength(2);
    const stamped = formatArchiveStamp(new Date(Date.UTC(2026, 11, 19, 9, 15)));
    expect(result.files[0]).toBe(`_ai_hub/00_plan/retired_sessions/${stamped}_UI_claude.md`);
    const archived = await readFile(path.join(workspace, result.files[0]!), 'utf8');
    expect(archived).toContain('삭제 전 부서명:** UI');
    expect(archived).toContain('담당 AI:** claude');
    expect(archived).toContain('개편 ID:** rs-1');
    expect(archived).toContain(ARCHIVE_REF_PERMISSION);
    expect(archived).not.toContain('sk-abcdefghijklmnop1234');
    expect(archived).toContain('[이메일 마스킹]');
    expect(archived).toContain('### tool Read');
    const empty = await readFile(path.join(workspace, result.files[1]!), 'utf8');
    expect(empty).toContain('저장된 대화 기록 없음');
  });

  it('같은 파일명이 있으면 -2 접미사를 붙이고 워크스페이스 밖은 경고만 남긴다', async () => {
    const workspace = path.join(scratch, 'ws2');
    await mkdir(path.join(workspace, '_ai_hub', '00_plan', 'retired_sessions'), { recursive: true });
    const now = new Date(Date.UTC(2026, 11, 19, 10, 0));
    const stamp = formatArchiveStamp(now);
    await writeFile(path.join(workspace, '_ai_hub', '00_plan', 'retired_sessions', `${stamp}_UI_claude.md`), '# exists\n', 'utf8');
    const first = await archiveRetiredSessions({
      workspaceRoot: workspace,
      userDataDir: path.join(scratch, 'ud2'),
      projectId: 'proj-1',
      restructureId: 'rs-2',
      now,
      slots: [{ roleKey: 'role-1', dept: 'UI', cli: 'claude', model: 'sonnet' }],
    });
    expect(first.files[0]).toContain(`${stamp}_UI_claude-2.md`);
  });
});

describe('verifyPostRestructureCompatibility', () => {
  it('6항목이 모두 참이면 ok: true다', () => {
    const roles = [head, eng, grok];
    const result = verifyPostRestructureCompatibility({
      runtimeRoles: roles,
      storedRoles: roles,
      storedRoleKeys: ['role-0', 'role-abc', 'role-2'],
      hubFolders: {
        grok: { tasks: true, reports: true },
        codex: { tasks: true, reports: true },
      },
      watcherActive: true,
      dispatchRestored: true,
      ghostDispatchCount: 0,
      rosterRoleCount: 3,
      mentionTargetsMatch: true,
      leftoverBlockerPings: 0,
      leftoverReminders: 0,
    });
    expect(result.ok).toBe(true);
    expect(result.checks).toHaveLength(6);
    expect(result.checks.every((check) => check.ok)).toBe(true);
  });

  it('유령 대기열·폴더 누락·역할 불일치는 실패한다', () => {
    const result = verifyPostRestructureCompatibility({
      runtimeRoles: [head, eng],
      storedRoles: [head, ui],
      storedRoleKeys: ['role-0'],
      hubFolders: {},
      watcherActive: false,
      dispatchRestored: true,
      ghostDispatchCount: 2,
      rosterRoleCount: 1,
      mentionTargetsMatch: false,
      leftoverBlockerPings: 1,
      leftoverReminders: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.checks.filter((check) => !check.ok).map((check) => check.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('ROSTER 역할 수와 유령 대기 항목 수를 센다', () => {
    expect(countRosterRoleRows('| H-01 | x | codex | Head | 지휘실 | m |\n| B-02 | y | grok | Body | 보안 | m |\n')).toBe(2);
    expect(countGhostDispatchItems(
      [{ projectId: 'p1', roleKey: 'role-0' }, { projectId: 'p1', roleKey: 'role-9' }, { projectId: 'p2', roleKey: 'role-9' }],
      'p1',
      ['role-0', 'role-1'],
    )).toBe(1);
  });
});

describe('ensureBodyHubFolders · 안내문', () => {
  it('새 Body AI의 tasks/reports만 만들고 기존 파일은 건드리지 않는다', async () => {
    const workspace = path.join(scratch, 'ws3');
    await mkdir(path.join(workspace, '_ai_hub', 'claude', 'tasks'), { recursive: true });
    await writeFile(path.join(workspace, '_ai_hub', 'claude', 'tasks', 'TASK-001.md'), 'keep\n', 'utf8');
    await ensureBodyHubFolders(workspace, [head, ui, grok]);
    expect(await readFile(path.join(workspace, '_ai_hub', 'claude', 'tasks', 'TASK-001.md'), 'utf8')).toBe('keep\n');
    await expect(readFile(path.join(workspace, '_ai_hub', 'grok', 'reports', '.keep'))).rejects.toMatchObject({ code: 'ENOENT' });
    const { stat } = await import('node:fs/promises');
    await expect(stat(path.join(workspace, '_ai_hub', 'grok', 'tasks'))).resolves.toMatchObject({});
    await expect(stat(path.join(workspace, '_ai_hub', 'grok', 'reports'))).resolves.toMatchObject({});
  });

  it('개편 안내는 점검 결과와 추가·유지·삭제·보관 경로를 담는다', () => {
    const diff = diffRestructureRoles([head, eng], [head, ui, grok]);
    expect(diff).toEqual({ added: ['UI', '보안'], kept: ['지휘실'], removed: ['코어'] });
    const text = formatRestructureNotice({
      ok: true,
      checks: [{ id: 1, name: '역할 구성 일치', ok: true, detail: '3석' }],
      diff,
      archives: ['_ai_hub/00_plan/retired_sessions/a.md'],
      warnings: [],
    });
    expect(text).toContain('호환성 점검 통과');
    expect(text).toContain('추가 2');
    expect(text).toContain('retired_sessions/a.md');
  });
});

describe('project-documents 보강', () => {
  it('COPILOT.md와 AGENTS.md를 만들고 Body에 Blocker Ping과 겸임 가드를 넣는다', () => {
    const docs = initialRootDocuments({
      mode: 'new', name: 'Budget Board', dirPath: 'C:\\work\\budget', initGit: false, kitVersion: '4.0.0',
      plans: { claude: 'max', codex: 'plus', gemini: 'disabled', copilot: 'pro' }, orgPreset: 'B',
      topic: '대시보드',
      roles: [
        { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus', effort: 'high' },
        { rank: 'Body', dept: '프론트', cli: 'claude', model: 'Fable', effort: 'medium' },
        { rank: 'Body', dept: '지원', cli: 'copilot', model: 'gpt-5.4', effort: 'low' },
      ],
    });
    expect(docs['COPILOT.md']).toContain('Copilot');
    expect(docs['COPILOT.md']).toContain('<!-- BLOCKED: {"taskId":"<작업ID>","reason":"<막힌 이유 1줄>","need":"<Head에 필요한 결정 1줄>"} -->');
    expect(docs['AGENTS.md']).toContain('# AGENTS.md');
    expect(docs['AGENTS.md']).toContain('Codex');
    expect(docs['CLAUDE.md']).toContain('세션 배지가 Body이면 Head 규칙 대신 Body 규칙을 따른다');
    expect(docs['START.md']).toContain('COPILOT.md');
    expect(docs['START.md']).toContain('AGENTS.md');
  });
});
