/**
 * TASK-671 / DEC-651 Batch B: 지시서 파서 · 허브 워처 · 자동 배정 · 잠금/대기열/리마인더 하드닝.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HubEvent } from '../../contracts/hub-events';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import { createHubObserver, sameHubRelativePath } from '../../src/main/hub-watcher';
import { parseStatus } from '../../src/main/hub-watcher/plan-parser';
import { parseReport } from '../../src/main/hub-watcher/report-parser';
import { parseTask, parseTaskResult } from '../../src/main/hub-watcher/task-parser';
import { taskIdPattern, taskIds } from '../../src/main/hub-watcher/markdown';
import { createDispatchRunner, DISPATCH_TIMEOUTS, type DispatchRequest } from '../../src/main/ipc/dispatch-confirm';
import { createDispatchLedger } from '../../src/main/ipc/dispatch-ledger';
import { createDispatchQueue, dispatchQueueStorage } from '../../src/main/ipc/dispatch-queue';
import { preflightWithContracts } from '../../src/main/ipc/dispatch-preflight';
import { openHubReplayCursor } from '../../src/main/ipc/hub-replay-cursor';
import { createHubProjection } from '../../src/main/ipc/hub-projection';
import { createReportReminder } from '../../src/main/ipc/report-reminder';
import { createReviewQueue } from '../../src/main/ipc/review-queue';
import { heartbeat, registryText, statusText, taskId } from '../fixtures/hub/cases';

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const sha = 'a'.repeat(64);
function taskDoc(over: { id?: string; size?: string; dep?: string; refs?: string } = {}): string {
  const id = over.id ?? 'TASK-671';
  return [
    `# 지시서: [${id}] 하드닝`,
    `- **작업 ID:** ${over.id ? over.id : '`TASK-671` *(원 지시서)*'}`,
    `- **작업 크기:** ${over.size ?? '`S` *(소규모)*'}`,
    `- **의존 등급:** ${over.dep ?? '`D0` *(독립)*'}`,
    `- **참조 계약:** ${over.refs ?? '`없음` *(신규 모듈)*'}`,
    '- **권장 모델 / 추론 수준:** `grok-4.6 + medium`',
    '## 1. 배경',
  ].join('\n');
}

describe('REQ-1 파서 관용성 · 4자리 ID · -H 하트비트', () => {
  it('백틱+괄호 부연의 작업 ID·크기·의존 등급을 수용한다', () => {
    const parsed = parseTask(taskDoc(), 'grok', 'TASK-671');
    expect(parsed?.event).toMatchObject({ taskId: 'TASK-671', size: 'S', dep: 'D0', contracts: [] });
    expect(parsed?.contractRefsValid).toBe(true);
    expect(parseTaskResult(taskDoc(), 'grok', 'TASK-671').rejection).toBeNull();
  });

  it('D0의 없음/해당 없음 부연은 빈 계약으로 통과하고 D1 형식 오류는 거부한다', () => {
    expect(parseTask(taskDoc({ refs: '`해당 없음` (신규)' }), 'grok', 'TASK-671')?.contractRefsValid).toBe(true);
    expect(parseTask(taskDoc({ refs: '없음 (읽기 전용)' }), 'grok', 'TASK-671')?.contractRefsValid).toBe(true);
    const d1ExactNone = parseTaskResult(taskDoc({ dep: '`D1`', refs: '`없음`' }), 'grok', 'TASK-671');
    expect(d1ExactNone.task?.contractRefsValid).toBe(false);
    expect(d1ExactNone.rejection?.code).toBe('contract-refs-required');
    const d1None = parseTaskResult(taskDoc({ dep: '`D1` *(계약)*', refs: '`없음` *(신규 모듈)*' }), 'grok', 'TASK-671');
    expect(d1None.task?.contractRefsValid).toBe(false);
    expect(d1None.rejection?.code).toBe('contract-refs-format');
    const d1Bad = parseTaskResult(taskDoc({ dep: '`D1`', refs: '`C-02 읽기 전용`' }), 'grok', 'TASK-671');
    expect(d1Bad.rejection?.code).toBe('contract-refs-format');
    const row = `- \`C-02\` \`app/contracts/ipc-channels.ts\` @ \`2.4.0\` / SHA-256 \`${sha}\``;
    const d1Ok = parseTask(taskDoc({ dep: '`D1`', refs: `\n  ${row}` }), 'grok', 'TASK-671');
    expect(d1Ok?.contractRefsValid).toBe(true);
  });

  it('TASK-1000과 TASK-1000-H1을 파싱하고 하트비트를 읽는다', () => {
    expect(taskIdPattern.test('TASK-1000')).toBe(true);
    expect(taskIdPattern.test('TASK-1000-H1')).toBe(true);
    expect(taskIds('선행 TASK-1000-H1 그리고 TASK-099')).toEqual(expect.arrayContaining(['TASK-1000-H1', 'TASK-099']));
    const heartbeatLine = '<!-- IN-PROGRESS: TASK-1000-H1 / 소유자:grok / 시작 2026-12-29 09:00 / 갱신 09:00 / 진척 REQ 1/4 -->\n# 보고서';
    expect(parseReport(heartbeatLine, 'grok', 'TASK-1000-H1', Date.parse(heartbeat)).event).toMatchObject({
      state: 'IN_PROGRESS', taskId: 'TASK-1000-H1', reqDone: 1, reqTotal: 4,
    });
    const projection = createHubProjection({ push: () => undefined });
    projection.handle({
      type: 'task.issued', ai: 'grok', taskId: 'TASK-1000', size: 'M', dep: 'D0', recommendedModel: null, contracts: [],
    });
    expect(projection.queue().map((item) => item.taskId)).toEqual(['TASK-1000']);
  });

  it('STATUS 리비전 부연과 상태 셀 첫 토큰을 읽는다', () => {
    const board = [
      '- **현황판 리비전:** `rev-938` (갱신)',
      '| 작업 ID | 담당 AI | 상태 |',
      '| --- | --- | --- |',
      '| TASK-1000 | grok | `발행됨` (재배정) |',
    ].join('\n');
    expect(parseStatus(board)).toMatchObject({
      rev: 938,
      rows: [expect.objectContaining({ id: 'TASK-1000', state: '발행됨' })],
    });
  });
});

describe('REQ-2 허브 워처 REV_DRIFT · 경로 · 최초 오픈 커서', () => {
  it('동일 리비전 STATUS 재편집은 경고만 내고 plans.status를 유지한다', async () => {
    const events: HubEvent[] = [];
    let board = statusText;
    const observer = createHubObserver({
      root: process.cwd(),
      read: async () => Buffer.from(board),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh('_ai_hub/00_plan/STATUS.md');
      expect(observer.snapshot().status).toMatchObject({ rev: 1, rows: [expect.objectContaining({ id: taskId, state: '발행됨' })] });
      board = statusText.replace('발행됨', '보류');
      await observer.refresh('_ai_hub/00_plan/STATUS.md');
      expect(events).toContainEqual(expect.objectContaining({ type: 'hub.warning', code: 'REV_DRIFT' }));
      expect(observer.snapshot().status).toMatchObject({ rev: 1, rows: [expect.objectContaining({ id: taskId, state: '보류' })] });
    } finally {
      observer.close();
    }
  });

  it('win32에서 허브 상대경로 비교는 대소문자를 무시한다', () => {
    const left = '_ai_hub\\00_plan\\STATUS.md';
    const right = '_ai_hub/00_plan/status.md';
    expect(sameHubRelativePath(left, right)).toBe(process.platform === 'win32');
    expect(sameHubRelativePath('_ai_hub/00_plan/STATUS.md', '_ai_hub/00_plan/STATUS.md')).toBe(true);
  });

  it('STATUS.md가 없어도 초기 플러시로 지시서 형식 경고를 낸다', async () => {
    const events: HubEvent[] = [];
    const observer = createHubObserver({
      root: process.cwd(),
      read: async () => Buffer.from('# 지시서\n- **작업 ID:** `TASK-016`'),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh('_ai_hub/codex/tasks/TASK-016.md');
      expect(events.filter((event) => event.type === 'hub.warning')).toHaveLength(0);
      observer.flushPendingTaskReadFailed(true);
      expect(events).toContainEqual(expect.objectContaining({ type: 'hub.warning', code: 'READ_FAILED' }));
    } finally {
      observer.close();
    }
  });

  it('완결 보고서 격리 직전에 SETTLING을 내고 UNKNOWN으로 닫는다', async () => {
    const events: HubEvent[] = [];
    let text = [
      '# 결과 보고서: [TASK-016] 예제',
      '- **작업 ID:** `TASK-016`',
      '- **전체 결과 상태:** `완료`',
      '## 3. 변경 파일',
      '## 5. 검증',
      '## 6. 미완료',
      '',
      '<!-- REPORT-COMPLETE: TASK-016 -->',
      '',
    ].join('\n');
    const observer = createHubObserver({
      root: process.cwd(),
      read: async () => Buffer.from(text),
      onEvent: (event) => events.push(event),
    });
    try {
      await observer.refresh('_ai_hub/codex/reports/TASK-016_report.md');
      text = text.replace('완료', '부분완료');
      await observer.refresh('_ai_hub/codex/reports/TASK-016_report.md');
      const states = events.filter((event) => event.type === 'report.state').map((event) => event.state);
      expect(states).toEqual(expect.arrayContaining(['SETTLING', 'COMPLETE', 'UNKNOWN']));
      expect(states.at(-1)).toBe('UNKNOWN');
      expect(events).toContainEqual(expect.objectContaining({ type: 'hub.warning', code: 'REV_DRIFT' }));
    } finally {
      observer.close();
    }
  });

  it('CONTRACTS.md를 읽어 스냅샷에 올려 시작 직후 D1 검사를 가능하게 한다', async () => {
    const observer = createHubObserver({
      root: process.cwd(),
      read: async (filename) => Buffer.from(filename.endsWith('CONTRACTS.md') ? registryText : statusText),
      onEvent: () => undefined,
    });
    try {
      await observer.refresh('_ai_hub/00_plan/STATUS.md');
      await observer.refresh('_ai_hub/00_plan/CONTRACTS.md');
      expect(observer.snapshot().contracts?.entries.length).toBeGreaterThan(0);
      expect(observer.snapshot().status?.rev).toBe(1);
    } finally {
      observer.close();
    }
  });

  it('최초 오픈 1초 뒤 생성된 지시서는 shouldReplay가 true다', async () => {
    const onError = vi.fn();
    const openedAt = 5_000;
    const cursor = await openHubReplayCursor({ read: async () => null, write: async () => undefined }, openedAt, onError);
    expect(cursor.shouldReplay(openedAt + 1_000)).toBe(true);
    expect(cursor.shouldReplay(openedAt)).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });
});

async function bodyProject(ids: readonly string[]): Promise<ProjectSummary> {
  const root = await mkdtemp(path.join(tmpdir(), 'aistro-v244-dispatch-'));
  roots.push(root);
  await mkdir(path.join(root, '_ai_hub', 'claude', 'tasks'), { recursive: true });
  for (const id of ids) await writeFile(path.join(root, '_ai_hub', 'claude', 'tasks', `${id}.md`), '# 지시서');
  return {
    id: 'p1', name: 'DEMO', initials: 'D', dirPath: root, kitVersion: 'v1', orgPreset: 'B',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
    roles: [
      { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
    ],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-15T00:00:00.000Z',
  };
}

const dispatchReq = (taskIdValue: string): DispatchRequest => ({
  projectId: 'p1', roleKey: 'role-1', taskId: taskIdValue, selection: { model: 'Sonnet 5.5', effort: 'high' },
});

describe('REQ-3 자동 배정 잠금 · 장부 · 대기열 · 검수 · 리마인더', () => {
  it('sendInternal not-started/exited는 busy가 아니라 rejected다', async () => {
    const project = await bodyProject(['TASK-671']);
    for (const reason of ['not-started', 'exited'] as const) {
      const runner = createDispatchRunner({
        getProject: async () => project,
        isHighCost: () => false,
        open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
        setModel: async () => true,
        sendInternal: async () => ({ accepted: false, reason }),
      });
      const result = await runner.run(dispatchReq('TASK-671'));
      expect(result.outcome).toBe('rejected');
      expect(result.response.ok).toBe(false);
    }
  });

  it('prepareIndependentTask 타임아웃은 잠금을 해제하고 timeout이다', async () => {
    const project = await bodyProject(['TASK-1000']);
    const prepareIndependentTask = vi.fn(() => new Promise<{ error: string | null }>(() => undefined));
    const runner = createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal: async () => ({ accepted: true, turnId: 't1' }),
      prepareIndependentTask,
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = runner.run(dispatchReq('TASK-1000'));
    await vi.waitFor(() => expect(prepareIndependentTask).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(DISPATCH_TIMEOUTS.openMs);
    await expect(pending).resolves.toMatchObject({ outcome: 'timeout', response: { ok: false } });
    expect(runner.taskError(dispatchReq('TASK-1000'))).toBeNull();
    expect(runner.rolePending('p1', 'role-1')).toBe(false);
  });

  it('prepareIndependentTask G-17은 rejected, 이전 작업 진행은 busy다', async () => {
    const project = await bodyProject(['TASK-671']);
    const run = async (error: string) => createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal: async () => ({ accepted: true, turnId: 't1' }),
      prepareIndependentTask: async () => ({ error }),
    }).run(dispatchReq('TASK-671'));
    expect((await run('G-17: CLI 버전이 지원 범위 밖입니다.')).outcome).toBe('rejected');
    expect((await run('실행 파일을 찾을 수 없습니다.')).outcome).toBe('rejected');
    expect((await run('Claude가 이전 작업을 아직 진행 중입니다. 끝난 뒤 다시 배정해 주세요.')).outcome).toBe('busy');
  });

  it('checking 중 sendInternal reject와 EXITED는 역할 잠금을 즉시 해제한다', async () => {
    const project = await bodyProject(['TASK-671']);
    let rejectSend!: (error: Error) => void;
    const sendInternal = vi.fn(() => new Promise<never>((_, reject) => { rejectSend = reject; }));
    const runner = createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal,
      onRoleAvailable: vi.fn(),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = runner.run(dispatchReq('TASK-671'));
    await vi.waitFor(() => expect(sendInternal).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(DISPATCH_TIMEOUTS.sendMs);
    await expect(pending).resolves.toMatchObject({ outcome: 'timeout' });
    expect(runner.rolePending('p1', 'role-1')).toBe(true);
    rejectSend(new Error('auth failed'));
    await Promise.resolve();
    await Promise.resolve();
    expect(runner.rolePending('p1', 'role-1')).toBe(false);
    expect(runner.taskError(dispatchReq('TASK-671'))).toBeNull();

    let hang!: (value: { accepted: true; turnId: string }) => void;
    const sendHang = vi.fn(() => new Promise<{ accepted: true; turnId: string }>((resolve) => { hang = resolve; }));
    const exited = createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's2', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal: sendHang,
    });
    const hanging = exited.run(dispatchReq('TASK-671'));
    await vi.waitFor(() => expect(sendHang).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(DISPATCH_TIMEOUTS.sendMs);
    await expect(hanging).resolves.toMatchObject({ outcome: 'timeout' });
    expect(exited.rolePending('p1', 'role-1')).toBe(true);
    exited.onSessionState('p1', 'role-1', 's2', 'EXITED');
    expect(exited.rolePending('p1', 'role-1')).toBe(false);
    hang({ accepted: true, turnId: 'late' });
  });

  it('revokeAccepted는 착수 기록을 지워 재배정을 허용한다', async () => {
    const project = await bodyProject(['TASK-671']);
    const runner = createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal: async () => ({ accepted: true, turnId: 't1' }),
    });
    expect((await runner.run(dispatchReq('TASK-671'))).outcome).toBe('ok');
    expect(runner.taskError(dispatchReq('TASK-671'))).toBe('이미 착수된 지시서입니다.');
    expect(runner.revokeAccepted('p1', 'TASK-671')).toBe(true);
    expect(runner.taskError(dispatchReq('TASK-671'))).toBeNull();
  });

  it('dispatchLedger.remove는 기록을 지워 재배정을 허용한다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aistro-v244-ledger-'));
    roots.push(root);
    const ledger = createDispatchLedger({ userDataDir: root });
    await ledger.record({ projectId: 'p1', ai: 'grok', taskId: 'TASK-671', at: '2026-12-29T00:00:00.000Z', outcome: 'ok' });
    expect(await ledger.lookup('p1', 'grok', 'TASK-671')).toBe('hit');
    expect(await ledger.remove('p1', 'grok', 'TASK-671')).toBe(true);
    expect(await ledger.lookup('p1', 'grok', 'TASK-671')).toBe('miss');
    expect(await ledger.remove('p1', 'grok', 'TASK-671')).toBe(false);
  });

  it('대기열 rejected/timeout/closeProject는 onDropped를 호출한다', async () => {
    const project = await bodyProject(['TASK-671', 'TASK-672']);
    const dropped: { taskId: string; reason: string }[] = [];
    const runner = createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal: async () => ({ accepted: false, reason: 'exited' }),
    });
    const queue = createDispatchQueue({
      storage: dispatchQueueStorage(project.dirPath),
      runner,
      roleState: () => ({ ready: true, sessionId: 's1', state: 'IDLE_PROMPT' }),
      isPaused: () => false,
      notice: () => undefined,
      onError: () => undefined,
      onDropped: (item, reason) => { dropped.push({ taskId: item.taskId, reason }); },
    });
    expect((await queue.submit(dispatchReq('TASK-671'))).outcome).toBe('rejected');
    expect(dropped).toEqual([{ taskId: 'TASK-671', reason: 'rejected' }]);
    const paused = createDispatchRunner({
      getProject: async () => project,
      isHighCost: () => false,
      open: async () => ({ sessionId: 's1', resumed: false, items: [], hasMore: false, state: 'IDLE_PROMPT', error: null }),
      setModel: async () => true,
      sendInternal: async () => ({ accepted: true, turnId: 't1' }),
    });
    const parked = createDispatchQueue({
      storage: dispatchQueueStorage(project.dirPath),
      runner: paused,
      roleState: () => ({ ready: false, sessionId: null, state: 'BUSY' }),
      isPaused: () => false,
      notice: () => undefined,
      onError: () => undefined,
      onDropped: (item, reason) => { dropped.push({ taskId: item.taskId, reason }); },
    });
    expect((await parked.submit(dispatchReq('TASK-672'))).outcome).toBe('queued');
    await parked.closeProject('p1');
    expect(dropped).toContainEqual({ taskId: 'TASK-672', reason: 'closeProject' });
    parked.dispose();
    queue.dispose();
  });

  it('프리플라이트는 같은 taskId라도 ai가 다르면 다른 지시서로 본다', async () => {
    const event = {
      type: 'task.issued' as const, ai: 'grok' as const, taskId: 'TASK-671', size: 'M' as const, dep: 'D0' as const,
      recommendedModel: null, contracts: [],
    };
    const other = { ...event, ai: 'claude' as const };
    const runtime = {
      project: { dirPath: path.resolve('fixture-root') },
      watcher: {
        checkContracts: async () => undefined,
        snapshot: () => ({
          archiveClosedRows: [],
          tasks: [{ event: other, predecessors: [], supersedes: null, workType: null, contractRefsValid: true }],
          status: { rev: 1, rows: [{ id: event.taskId, ai: event.ai, state: '발행됨', replacement: null, replacementAi: null }] },
        }),
      },
    };
    await expect(preflightWithContracts(runtime, event)).resolves.toBe(false);
  });

  it('review-queue는 실패를 seen에 남기지 않고 busy/not-started는 대기열로 넘긴다', async () => {
    const send = vi.fn(async (): Promise<{ accepted: false; reason: 'busy' | 'not-started' }> => ({ accepted: false, reason: 'busy' }));
    const push = vi.fn();
    const q = createReviewQueue({
      isStopped: () => false,
      activeHead: () => ({ sessionId: 'head-1', state: 'IDLE_PROMPT' }),
      send,
      push,
      reportDigest: async () => 'a'.repeat(64),
      now: () => new Date('2026-12-29T00:00:00.000Z'),
    });
    const report = { projectId: 'p1', ai: 'grok' as const, taskId: 'TASK-1000', reportStatus: 'COMPLETE' as const };
    expect(await q.onReport(report)).toBe('queued');
    expect(push).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce({ accepted: false, reason: 'not-started' });
    expect(await q.onReport({ ...report, taskId: 'TASK-1001' })).toBe('queued');

    let stopped = true;
    const failing = createReviewQueue({
      isStopped: () => stopped,
      activeHead: () => ({ sessionId: 'head-1', state: 'IDLE_PROMPT' }),
      send: async () => ({ accepted: true }),
      push: () => undefined,
      reportDigest: async () => 'b'.repeat(64),
    });
    expect(await failing.onReport(report)).toBe('failed');
    stopped = false;
    expect(await failing.onReport(report)).toBe('sent');
  });

  it('우회 배정 프롬프트도 보고서 리마인더가 추적한다', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const reminder = createReportReminder({
      isStopped: () => false, isIdle: () => true, isComplete: () => false, send,
    });
    reminder.onInput('p1', 'body-1', 'TASK-671 진행해 (우회 배정: 지시서 경로 _ai_hub/claude/tasks/TASK-671.md)', 'chain');
    reminder.onState('body-1', 'BUSY');
    reminder.onState('body-1', 'IDLE_PROMPT');
    vi.advanceTimersByTime(10 * 60_000);
    expect(send).toHaveBeenCalledExactlyOnceWith('body-1', expect.stringContaining('TASK-671 보고서 작성을 마무리해 주세요'));
  });
});
