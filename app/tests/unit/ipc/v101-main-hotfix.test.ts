import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import type { NormalizedChatEvent, ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import { ChatService, stageChatImage } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { createDispatchConfirm, findTaskFile } from '../../../src/main/ipc/dispatch-confirm';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';
import { inspectProjectDir, parseRosterDocument } from '../../../src/main/projects/organization';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'aistro-v101-main-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('P0-1: 허브 투영 — 초기 스캔 순서 무관 완료·종결 작업 필터링', () => {
  it('report.state(COMPLETE)나 status.changed(검수완료/취소됨/대체됨)가 task.issued보다 먼저 도착해도 대기열에서 제외된다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle({ type: 'report.state', ai: 'codex', taskId: 'TASK-010', state: 'COMPLETE', overall: '완료' });
    hub.handle({ type: 'status.changed', taskId: 'TASK-011', from: null, to: '검수완료', rev: 5 });
    hub.handle({ type: 'status.changed', taskId: 'TASK-012', from: null, to: '취소됨', rev: 5 });
    hub.handle({ type: 'status.changed', taskId: 'TASK-013', from: null, to: '대체됨', rev: 5 });

    hub.handle({ type: 'task.issued', ai: 'codex', taskId: 'TASK-010', size: 'S', dep: 'D0', recommendedModel: null, contracts: [] });
    hub.handle({ type: 'task.issued', ai: 'claude', taskId: 'TASK-011', size: 'M', dep: 'D0', recommendedModel: null, contracts: [] });
    hub.handle({ type: 'task.issued', ai: 'claude', taskId: 'TASK-012', size: 'S', dep: 'D0', recommendedModel: null, contracts: [] });
    hub.handle({ type: 'task.issued', ai: 'codex', taskId: 'TASK-013', size: 'S', dep: 'D0', recommendedModel: null, contracts: [] });
    hub.handle({ type: 'task.issued', ai: 'copilot', taskId: 'TASK-037-H1', size: 'S', dep: 'D0', recommendedModel: 'auto + medium', contracts: [] });

    expect(hub.queue().map((q) => q.taskId)).toEqual(['TASK-037-H1']);
    expect(hub.isClosed('TASK-010')).toBe(true);
    expect(hub.isClosed('TASK-011')).toBe(true);
    expect(hub.isClosed('TASK-012')).toBe(true);
    expect(hub.isClosed('TASK-013')).toBe(true);
    expect(hub.isClosed('TASK-037-H1')).toBe(false);
  });
});

describe('P0-2: 우회 배정 컨펌 및 -H1 인계 ID 지원', () => {
  it('Codex 지시서(TASK-026)를 Claude Body로 우회 배정하면 실제 경로를 찾아 안내 메시지와 함께 전달한다', async () => {
    const project: ProjectSummary = {
      id: 'p1', name: '테스트', dirPath: root, initials: '테', hasHub: true, hasGit: false,
      kitVersion: 'v1.0', lastOpenedAt: '2026-12-15T00:00:00Z', orgPreset: 'B',
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
      roles: [
        { rank: 'Head', cli: 'agy', dept: '지휘실', model: 'gemini-4-neon', effort: 'high' },
        { rank: 'Body', cli: 'claude', dept: '코어 개발팀', model: 'Sonnet 5.5', effort: 'high' },
      ],
    };
    const codexTasks = path.join(root, '_ai_hub', 'codex', 'tasks');
    await mkdir(codexTasks, { recursive: true });
    await writeFile(path.join(codexTasks, 'TASK-026.md'), '# TASK-026');
    await writeFile(path.join(codexTasks, 'TASK-037-H1.md'), '# TASK-037-H1');

    const located = await findTaskFile(root, 'claude', 'TASK-026');
    expect(located).toEqual({ owner: 'codex', relativePath: '_ai_hub/codex/tasks/TASK-026.md', rerouted: true });

    const sendInternal = vi.fn(async () => ({ accepted: true as const, turnId: 't1' }));
    const confirm = createDispatchConfirm({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's-claude', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal,
    });

    const r1 = await confirm({ projectId: 'p1', roleKey: 'role-1', taskId: 'TASK-026', selection: { model: 'Sonnet 5.5', effort: 'high' } });
    expect(r1).toEqual({ ok: true, sessionId: 's-claude', error: null });
    expect(sendInternal).toHaveBeenCalledWith(
      's-claude',
      [{ type: 'text', text: 'TASK-026 진행해 (우회 배정: 지시서 경로 _ai_hub/codex/tasks/TASK-026.md)' }],
      'chain',
    );

    const r2 = await confirm({ projectId: 'p1', roleKey: 'role-1', taskId: 'TASK-037-H1', selection: { model: 'Sonnet 5.5', effort: 'high' } });
    expect(r2.ok).toBe(true);
  });
});

describe('P0-4: 기존 프로젝트 열기 시 ROSTER.md 4-AI 편성 로드', () => {
  it('ROSTER.md의 4-AI 표와 조직도 프리셋을 정확히 파싱한다', async () => {
    const roster = [
      '# 프로젝트 역할 편성표 (ROSTER)',
      '- **프로젝트명:** AI-Stro',
      '- **조직도 프리셋:** `B` (IT 개발 특화)',
      '',
      '| 발령 번호 | 표준 세션 이름 | AI | 지휘 직책 | 소속 부서 | 권장 모델 / 추론 |',
      '| :--- | :--- | :--- | :--- | :--- | :--- |',
      '| H-01 | [ AI-Stro : Gemini / Head ] | gemini | Head | PM·아키텍처 지휘실 | gemini-4-neon + high |',
      '| B-01 | [ AI-Stro : Claude / Body ] | claude | Body | 코어·UI 개발팀 | Sonnet 5.5 + high |',
      '| B-02 | [ AI-Stro : Codex / Body ] | codex | Body | 백엔드·보안 감사팀 | GPT-6.2 Sol + medium |',
      '| B-03 | [ AI-Stro : Copilot / Body ] | copilot | Body | 테스트·문서 보조팀 | auto + medium |',
    ].join('\n');
    const parsed = parseRosterDocument(roster);
    expect(parsed.orgPreset).toBe('B');
    expect(parsed.roles).toEqual([
      { rank: 'Head', dept: 'PM·아키텍처 지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: '코어·UI 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
      { rank: 'Body', dept: '백엔드·보안 감사팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
      { rank: 'Body', dept: '테스트·문서 보조팀', cli: 'copilot', model: 'auto', effort: 'medium' },
    ]);

    const planDir = path.join(root, '_ai_hub', '00_plan');
    await mkdir(planDir, { recursive: true });
    await writeFile(path.join(planDir, 'ROSTER.md'), roster, 'utf8');
    const inspected = await inspectProjectDir(root);
    expect(inspected.hasHub).toBe(true);
    expect(inspected.orgPreset).toBe('B');
    expect(inspected.roles).toHaveLength(4);
  });
});

describe('P1-7: chat:stage-image 이미지 스테이징', () => {
  // 최소 유효 PNG 시그니처 + 더미 청크
  const validPngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]).toString('base64');

  it('유효한 PNG 이미지를 attachments/<uuid>.png에 저장한다', async () => {
    const res = await stageChatImage(root, { mime: 'image/png', dataBase64: validPngBase64, name: 'shot.png' });
    expect(res.ok).toBe(true);
    expect(res.path).toMatch(/attachments[\\/][0-9a-f-]+\.png$/i);
    const saved = await readFile(res.path!);
    expect(saved.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });

  it('헤더가 위조된 파일이나 크기 초과는 거부한다', async () => {
    const fake = Buffer.from('not a png file at all').toString('base64');
    expect((await stageChatImage(root, { mime: 'image/png', dataBase64: fake })).ok).toBe(false);
    const tooBig = Buffer.alloc(5 * 1024 * 1024 + 16, 0x89).toString('base64');
    expect((await stageChatImage(root, { mime: 'image/png', dataBase64: tooBig })).ok).toBe(false);
  });
});

describe('P1-6: ChatService.undo — 직전 사용자 턴 대화 및 수정 파일 안전 되돌리기', () => {
  it('대화 기록에서 직전 사용자 턴을 제거하고, revertFiles=true일 때 수정 파일 원본을 복원한다', async () => {
    const projectDir = path.join(root, 'proj');
    const userDataDir = path.join(root, 'userdata');
    await mkdir(projectDir, { recursive: true });
    const targetFile = path.join(projectDir, 'hello.txt');
    await writeFile(targetFile, 'ORIGINAL', 'utf8');

    const store = new ChatStore(userDataDir);
    let listener: ((e: NormalizedChatEvent) => void) | null = null;
    let seq = 0;
    type ChatEventInput = NormalizedChatEvent extends infer E ? (E extends NormalizedChatEvent ? Omit<E, 'sessionId' | 'seq' | 'at'> : never) : never;
    const emit = (ev: ChatEventInput) => {
      listener?.({ ...ev, sessionId: 'chat-1', seq: ++seq, at: '2026-12-15T00:00:00.000Z' } as NormalizedChatEvent);
    };

    const driver: ProtocolSessionDriver = {
      cli: 'claude',
      engine: 'claude-stream-json',
      capabilities: {
        resume: true, historySource: 'none', liveModelSwitch: true, liveEffortSwitch: false,
        livePermissionModeSwitch: true, interrupt: true, thinkingStream: true, thinkingText: false,
        newSessionIdTiming: 'at-start', editApprovalInAskMode: 'asks', imageInput: true,
        nativeMediaEvent: false, usageOnTurnEnd: true, multiSessionProcess: false,
      },
      supportedVersions: '>=1.0.0',
      launchSpec: () => ({ engine: 'claude-stream-json', command: 'claude', args: [], cwd: projectDir, env: {}, stdio: 'pipe' }),
      start: async () => {
        emit({ type: 'session.bound', cli: 'claude', engine: 'claude-stream-json', providerSessionId: null, cliVersion: '2.1.0', model: 'sonnet', effort: 'high', permissionMode: 'ask', resumed: false });
        return { providerSessionId: null, resumed: false, model: 'sonnet', effort: 'high' };
      },
      loadHistory: async () => [],
      sendTurn: async (parts, origin) => {
        const text = parts.find((p) => p.type === 'text')?.text ?? '';
        emit({ type: 'user.message', turnId: 't-1', text, origin, attachments: [] });
        emit({ type: 'turn.started', turnId: 't-1', origin });
        emit({ type: 'tool.started', turnId: 't-1', toolCallId: 'tc-1', kind: 'edit', name: 'edit_file', title: 'hello.txt', input: '', paths: ['hello.txt'], parentToolCallId: null, subagentLabel: null });
        await writeFile(targetFile, 'MODIFIED', 'utf8');
        emit({ type: 'tool.completed', turnId: 't-1', toolCallId: 'tc-1', status: 'completed', output: 'ok', exitCode: 0, changes: [{ path: 'hello.txt', kind: 'update', diff: null }] });
        emit({ type: 'text.delta', turnId: 't-1', messageId: 'm-1', delta: '수정했습니다.' });
        emit({ type: 'turn.completed', turnId: 't-1', stopReason: 'end_turn', usage: null });
        return { accepted: true, turnId: 't-1' };
      },
      interrupt: async () => undefined,
      decideApproval: async () => true,
      setModel: async () => true,
      setPermissionMode: async () => true,
      close: async () => undefined,
      onEvent: (fn) => { listener = fn; return () => { listener = null; }; },
    };

    const service = new ChatService({
      store,
      push: () => undefined,
      getProject: async () => ({ dirPath: projectDir, isNew: false }),
      createDriver: () => driver,
      terminal: { create: () => { throw new Error('unused'); }, get: () => undefined, kill: async () => undefined },
      homeDir: root,
      newId: () => 'chat-1',
    });

    await service.open({ projectId: 'p1', roleKey: 'role-0', cli: 'claude', role: 'Body', selection: null, resumeMode: 'auto', start: true });
    await service.send('chat-1', [{ type: 'text', text: 'hello.txt 수정해줘' }]);
    expect(await readFile(targetFile, 'utf8')).toBe('MODIFIED');

    const undone = await service.undo({ projectId: 'p1', roleKey: 'role-0', revertFiles: true });
    expect(undone.ok).toBe(true);
    expect(undone.restoredText).toBe('hello.txt 수정해줘');
    expect(undone.revertedFiles).toEqual(['hello.txt']);
    expect(undone.items).toEqual([]);
    expect(await readFile(targetFile, 'utf8')).toBe('ORIGINAL');
  });
});
