/**
 * TASK-403 (`v1.10.0` Wave 2-B — `OPT-03` · `OPT-05` · `OPT-06` + Claude 콜드 스타트 60s 타임아웃) 단위 테스트.
 */
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HubEvent } from '../../contracts/hub-events';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import type { ChatTranscriptItem, NormalizedChatEvent } from '../../contracts/protocol-engine';
import { coalesceChatEvents } from '../../src/main/chat/chat-service';
import { ChatStore } from '../../src/main/chat-store/store';
import { createHubObserver } from '../../src/main/hub-watcher';
import { createDispatchRunner, type DispatchRequest } from '../../src/main/ipc/dispatch-confirm';
import { createDispatchQueue, dispatchQueueStorage } from '../../src/main/ipc/dispatch-queue';
import { applyChatEvents, emptyChatView } from '../../src/renderer/logic/chat-stream';
import { statusText } from '../fixtures/hub/cases';
import { initializeResponse, systemInit } from '../fixtures/protocol/claude/wire-samples';
import { controlRequests, createHarness, startRequest } from './protocol/claude/harness';

vi.mock('node:fs/promises', async (load) => {
  const actual = await load<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    open: vi.fn(actual.open),
  };
});

const tempDirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('OPT-03: dispatch-queue 적응형 대기열·배치 저장·빈 스캔 생략', () => {
  const makeRequest = (taskId: string): DispatchRequest => ({
    projectId: 'p1',
    taskId,
    roleKey: 'role-1',
    selection: { model: 'Sonnet 5.5', effort: 'high' },
  });

  async function buildQueueHarness(opts?: {
    quotaBlocked?: (cli: string) => boolean;
    watchStall?: boolean;
  }) {
    const root = await makeTempDir('aistro-opt03-');
    const taskDir = path.join(root, '_ai_hub', 'claude', 'tasks');
    await fs.mkdir(taskDir, { recursive: true });
    for (const id of ['TASK-401', 'TASK-402', 'TASK-403']) {
      await fs.writeFile(path.join(taskDir, `${id}.md`), '# 지시서');
    }
    const project: ProjectSummary = {
      id: 'p1', name: 'OPT', initials: 'O', dirPath: root, kitVersion: 'v1', orgPreset: 'B',
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
      roles: [
        { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
        { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
      ],
      hasHub: true, hasGit: false, lastOpenedAt: '2026-12-20T00:00:00.000Z',
    };
    let ready = true;
    const sent: string[] = [];
    const roleState = vi.fn(() => ({ ready, sessionId: 'body-1', state: (ready ? 'IDLE_PROMPT' : 'BUSY') as 'IDLE_PROMPT' | 'BUSY' }));
    const baseStorage = dispatchQueueStorage(root);
    const saveSpy = vi.fn(baseStorage.save.bind(baseStorage));
    const storage = { load: baseStorage.load.bind(baseStorage), save: saveSpy };
    const onStall = vi.fn();
    const onError = vi.fn();
    const notice = vi.fn();
    const runner = createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 'body-1', resumed: false, items: [], hasMore: false, state: ready ? 'IDLE_PROMPT' : 'BUSY', error: null }),
      setModel: async () => true,
      sendInternal: async (_id, parts) => {
        if (parts[0]?.type === 'text') sent.push(parts[0].text);
        ready = false;
        return { accepted: true, turnId: 't1' };
      },
      isStopped: () => false,
      onRoleAvailable: (projectId, roleKey) => queue.onIdle(projectId, roleKey),
    });
    const queue = createDispatchQueue({
      runner,
      storage,
      roleState,
      isPaused: () => false,
      quotaBlocked: opts?.quotaBlocked,
      notice,
      onError,
      ...(opts?.watchStall ? { onStall } : {}),
    });
    return { queue, storage, saveSpy, roleState, onStall, onError, sent, setReady: (v: boolean) => { ready = v; } };
  }

  it('quotaBlocked가 true면 소진 CLI로 헛배정하지 않고 quota:<cli> 사유를 기록하며 해제 시 착수한다', async () => {
    vi.useFakeTimers();
    let blocked = true;
    const h = await buildQueueHarness({ quotaBlocked: (cli) => cli === 'claude' && blocked, watchStall: true });
    try {
      const res = await h.queue.submit(makeRequest('TASK-401'));
      expect(res.outcome).toBe('queued');
      expect(h.sent).toEqual([]);

      await vi.advanceTimersByTimeAsync(120_000);
      await h.queue.flush();
      expect(h.onStall).toHaveBeenCalledWith(expect.objectContaining({
        action: 'dispatch-stalled',
        taskId: 'TASK-401',
        reason: 'quota:claude',
      }));
      expect(h.sent).toEqual([]);

      blocked = false;
      h.queue.onIdle('p1', 'role-1');
      await h.queue.flush();
      expect(h.sent).toEqual(['TASK-401 진행해']);
    } finally {
      await h.queue.close();
    }
  });

  it('quotaBlocked가 예외를 던져도 fail-open으로 정상 배정한다', async () => {
    const h = await buildQueueHarness({
      quotaBlocked: () => { throw new Error('quota state unreadable'); },
    });
    try {
      const res = await h.queue.submit(makeRequest('TASK-401'));
      expect(res.outcome).toBe('ok');
      expect(h.sent).toEqual(['TASK-401 진행해']);
    } finally {
      await h.queue.close();
    }
  });

  it('연속 submit 3건은 100ms 디바운스 배치 저장으로 1회만 기록하고 close/flushSave 시 즉시 플러시한다', async () => {
    vi.useFakeTimers();
    const h = await buildQueueHarness();
    h.setReady(false);
    try {
      await h.queue.submit(makeRequest('TASK-401'));
      await h.queue.submit(makeRequest('TASK-402'));
      await h.queue.submit(makeRequest('TASK-403'));
      expect(h.saveSpy).toHaveBeenCalledTimes(0);

      await vi.advanceTimersByTimeAsync(100);
      await h.queue.flushSave();
      expect(h.saveSpy).toHaveBeenCalledTimes(1);
      expect((await h.storage.load()).map((i) => i.taskId)).toEqual(['TASK-401', 'TASK-402', 'TASK-403']);

      await h.queue.close();
      expect(h.onError).not.toHaveBeenCalled();
    } finally {
      await h.queue.close();
    }
  });

  it('flushSave와 close는 100ms 경과 전에도 즉시 디스크 저장을 보장한다', async () => {
    vi.useFakeTimers();
    const h = await buildQueueHarness();
    h.setReady(false);
    await h.queue.submit(makeRequest('TASK-401'));
    expect(h.saveSpy).toHaveBeenCalledTimes(0);
    await h.queue.close();
    expect(h.saveSpy).toHaveBeenCalledTimes(1);
    expect((await h.storage.load()).map((i) => i.taskId)).toEqual(['TASK-401']);
  });

  it('빈 대기열에서는 30초 워치독 scanStalls가 조기 반환해 roleState를 호출하지 않는다', async () => {
    vi.useFakeTimers();
    const h = await buildQueueHarness({ watchStall: true });
    try {
      await h.queue.flush();
      h.roleState.mockClear();
      await vi.advanceTimersByTimeAsync(90_000);
      expect(h.roleState).not.toHaveBeenCalled();
      expect(h.onStall).not.toHaveBeenCalled();
    } finally {
      await h.queue.close();
    }
  });
});

describe('OPT-05: IPC 델타 병합 · chat-stream O(n) 누적 · hub-watcher onStatusBatch', () => {
  const base = { sessionId: 's1', at: '2026-12-20T00:00:00.000Z' } as const;

  it('coalesceChatEvents는 연속 text/thinking/tool 델타를 병합하고 IMMEDIATE_EVENTS는 절대 병합하지 않는다', () => {
    const events: NormalizedChatEvent[] = [
      { ...base, seq: 1, type: 'text.delta', turnId: 't1', messageId: 'm1', delta: '안' },
      { ...base, seq: 2, type: 'text.delta', turnId: 't1', messageId: 'm1', delta: '녕' },
      { ...base, seq: 3, type: 'text.delta', turnId: 't1', messageId: 'm1', delta: '하세요' },
      { ...base, seq: 4, type: 'thinking.delta', turnId: 't1', messageId: 'th1', delta: '생각1 ', summarized: false, estimatedTokens: 10 },
      { ...base, seq: 5, type: 'thinking.delta', turnId: 't1', messageId: 'th1', delta: '생각2', summarized: false, estimatedTokens: 25 },
      { ...base, seq: 6, type: 'tool.delta', turnId: 't1', toolCallId: 'tc1', stream: 'output', delta: 'line1\n' },
      { ...base, seq: 7, type: 'tool.delta', turnId: 't1', toolCallId: 'tc1', stream: 'output', delta: 'line2\n' },
      { ...base, seq: 8, type: 'tool.delta', turnId: 't1', toolCallId: 'tc1', stream: 'input', delta: '{"a":' },
      { ...base, seq: 9, type: 'tool.delta', turnId: 't1', toolCallId: 'tc1', stream: 'input', delta: '1}' },
      {
        ...base, seq: 10, type: 'approval.requested', turnId: 't1', toolCallId: null, approvalId: 'ap1', kind: 'command',
        title: 'npm test', detail: 'npm test', toolName: 'Bash', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
      },
      { ...base, seq: 11, type: 'text.delta', turnId: 't1', messageId: 'm1', delta: '!' },
      { ...base, seq: 12, type: 'turn.completed', turnId: 't1', stopReason: 'end_turn', usage: null },
    ];

    const merged = coalesceChatEvents(events);
    expect(merged).toHaveLength(7);
    expect(merged[0]).toMatchObject({ type: 'text.delta', seq: 3, delta: '안녕하세요' });
    expect(merged[1]).toMatchObject({ type: 'thinking.delta', seq: 5, delta: '생각1 생각2', estimatedTokens: 25 });
    expect(merged[2]).toMatchObject({ type: 'tool.delta', seq: 7, stream: 'output', delta: 'line1\nline2\n' });
    expect(merged[3]).toMatchObject({ type: 'tool.delta', seq: 9, stream: 'input', delta: '{"a":1}' });
    expect(merged[4]).toMatchObject({ type: 'approval.requested', seq: 10, approvalId: 'ap1' });
    expect(merged[5]).toMatchObject({ type: 'text.delta', seq: 11, delta: '!' });
    expect(merged[6]).toMatchObject({ type: 'turn.completed', seq: 12 });
  });

  it('applyChatEvents는 대량 연속 text/thinking 델타를 O(n)으로 결합하고 중복 seq와 tool input 규칙을 보존한다', () => {
    const events: NormalizedChatEvent[] = [
      { ...base, seq: 1, type: 'turn.started', turnId: 't1', origin: 'user' },
      { ...base, seq: 2, type: 'thinking.delta', turnId: 't1', messageId: 'th1', delta: 'A', summarized: false, estimatedTokens: 5 },
      { ...base, seq: 2, type: 'thinking.delta', turnId: 't1', messageId: 'th1', delta: 'DUP', summarized: false, estimatedTokens: 99 },
      { ...base, seq: 3, type: 'thinking.delta', turnId: 't1', messageId: 'th1', delta: 'B', summarized: true, estimatedTokens: 12 },
      { ...base, seq: 4, type: 'tool.started', turnId: 't1', toolCallId: 'tc1', kind: 'execute', paths: [], name: 'Bash', title: 'echo', input: 'echo hi', parentToolCallId: null, subagentLabel: null },
      { ...base, seq: 5, type: 'tool.delta', turnId: 't1', toolCallId: 'tc1', stream: 'input', delta: '12345' },
    ];
    for (let i = 0; i < 500; i += 1) {
      events.push({ ...base, seq: 6 + i, type: 'text.delta', turnId: 't1', messageId: 'm1', delta: 'x' });
    }
    // 중복 seq 삽입
    events.push({ ...base, seq: 100, type: 'text.delta', turnId: 't1', messageId: 'm1', delta: 'DUPLICATE' });

    const view = applyChatEvents(emptyChatView('IDLE_PROMPT'), events);
    expect(view.lastSeq).toBe(505);
    const thinking = view.items.find((i) => i.kind === 'thinking');
    const tool = view.items.find((i) => i.kind === 'tool');
    const assistant = view.items.find((i) => i.kind === 'assistant');
    expect(thinking).toMatchObject({ text: 'AB', summarized: true, estimatedTokens: 12 });
    expect(tool).toMatchObject({ input: 'echo hi', inputDeltaChars: 5 });
    expect(assistant).toMatchObject({ markdown: 'x'.repeat(500), streaming: true });
  });

  it('hub-watcher는 onStatusBatch 제공 시 배열 1회로 묶어 전달하고 미제공 시 기존 onEvent 경로를 유지한다', async () => {
    const root = await makeTempDir('aistro-opt05-hub-');
    const batches: (readonly HubEvent[])[] = [];
    const singleEvents: HubEvent[] = [];
    const read = async () => Buffer.from(statusText, 'utf8');

    const batchObserver = createHubObserver({
      root,
      onEvent: (e) => singleEvents.push(e),
      onStatusBatch: (events) => batches.push(events),
      read,
    });
    await batchObserver.refresh('_ai_hub/00_plan/STATUS.md');
    expect(batches).toHaveLength(1);
    expect(batches[0]!.length).toBeGreaterThanOrEqual(1);
    expect(singleEvents).toEqual([]);
    batchObserver.close();

    const legacyEvents: HubEvent[] = [];
    const legacyObserver = createHubObserver({
      root,
      onEvent: (e) => legacyEvents.push(e),
      read,
    });
    await legacyObserver.refresh('_ai_hub/00_plan/STATUS.md');
    expect(legacyEvents.length).toBe(batches[0]!.length);
    legacyObserver.close();
  });
});

describe('OPT-06: chat-store 메모리 인덱스 캐시 + 턴 단위 fsync & Claude 60s 콜드 스타트 타임아웃', () => {
  const key = { projectId: 'proj', roleKey: 'role-0', cli: 'claude' } as const;
  const at = '2026-12-20T00:00:00.000Z';
  const msg = (id: string): ChatTranscriptItem => ({ kind: 'notice', id, at, text: id, level: 'info' });
  const turnEnd = (id: string, turnId: string): ChatTranscriptItem => ({
    kind: 'turn-end', id, at, turnId, stopReason: 'end_turn', usage: null,
  });

  it('sessions() 메모리 캐시로 반복 조회 시 index.json readFile을 재호출하지 않으며 invalidate/외부 변경 시 재적재한다', async () => {
    const dir = await makeTempDir('aistro-opt06-cache-');
    const store = new ChatStore(dir);
    await store.upsertSession(key);

    const readMock = vi.mocked(fs.readFile);
    readMock.mockClear();
    expect(await store.getSession(key.projectId, key.roleKey)).not.toBeNull();
    expect(await store.listByProject(key.projectId)).toHaveLength(1);
    expect(await store.getSession(key.projectId, key.roleKey)).not.toBeNull();
    expect(readMock).toHaveBeenCalledTimes(0);

    store.invalidate();
    expect(await store.getSession(key.projectId, key.roleKey)).not.toBeNull();
    expect(readMock).toHaveBeenCalledTimes(1);

    readMock.mockClear();
    expect(await store.getSession(key.projectId, key.roleKey)).not.toBeNull();
    expect(readMock).toHaveBeenCalledTimes(0);

    await store.close();
  });

  it('비-turn-end 배치 저장은 fsync를 생략하고 turn-end · flush · close에서만 fsync한다', async () => {
    const dir = await makeTempDir('aistro-opt06-sync-');
    const store = new ChatStore(dir);

    let syncCalls = 0;
    const openMock = vi.mocked(fs.open);
    const baseOpen = openMock.getMockImplementation()!;
    openMock.mockImplementation(async (...openArgs) => {
      const handle = await baseOpen(...openArgs);
      const target = String(openArgs[0]);
      if (target.includes('index.json')) {
        const origSync = handle.sync.bind(handle);
        handle.sync = async () => {
          syncCalls += 1;
          return origSync();
        };
      }
      return handle;
    });

    try {
      await store.upsertSession(key);
      expect(syncCalls).toBe(0);

      await store.appendItem(key.projectId, key.roleKey, msg('n1'));
      await store.appendItem(key.projectId, key.roleKey, msg('n2'));
      expect(syncCalls).toBe(0);

      await store.appendItem(key.projectId, key.roleKey, turnEnd('end1', 't1'));
      expect(syncCalls).toBe(1);

      await store.appendItem(key.projectId, key.roleKey, msg('n3'));
      expect(syncCalls).toBe(1);

      await store.flush();
      expect(syncCalls).toBe(2);

      await store.appendItem(key.projectId, key.roleKey, msg('n4'));
      expect(syncCalls).toBe(2);
      await store.close();
      expect(syncCalls).toBe(3);
    } finally {
      openMock.mockImplementation(baseOpen);
    }
  });

  it('ClaudeStreamJsonDriver 기본 initialize 타임아웃은 60_000ms이며 옵션 오버라이드와 호환된다', async () => {
    vi.useFakeTimers();
    const h = createHarness({ timeouts: undefined });

    const started = h.driver.start(startRequest({ selection: null }));
    await vi.advanceTimersByTimeAsync(0);
    // 45초 경과(기존 30초 초과, 신규 60초 이내)에서도 타임아웃되지 않고 initialize 응답으로 성공한다.
    await vi.advanceTimersByTimeAsync(45_000);
    const req = controlRequests(h.child, 'initialize')[0]!;
    h.child.emitLine(initializeResponse(req.request_id));
    h.child.emitLine(systemInit(undefined, 'claude-opus-4-6'));
    const result = await started;
    expect(result.resumed).toBe(false);
    expect(result.providerSessionId).toBeTruthy();
    const closing = h.driver.close('user-closed');
    await vi.advanceTimersByTimeAsync(5_000);
    await closing;

    // 오버라이드 호환 검증: 500ms 지정 시 500ms 후 타임아웃
    const h2 = createHarness({ timeouts: { handshakeMs: 500, controlMs: 300, closeGraceMs: 40, killWaitMs: 40 } });
    const caught = h2.driver.start(startRequest({ selection: null })).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(600);
    const err = await caught;
    expect(err).toBeInstanceOf(Error);
    const closing2 = h2.driver.close('user-closed');
    await vi.advanceTimersByTimeAsync(200);
    await closing2;
  });
});
