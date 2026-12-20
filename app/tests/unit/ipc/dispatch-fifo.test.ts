import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../../../contracts/ipc-channels';
import type { SendTurnResult } from '../../../contracts/protocol-engine';
import { createDispatchRunner, DISPATCH_SETTLEMENT_MS, DISPATCH_TIMEOUTS, type DispatchRequest } from '../../../src/main/ipc/dispatch-confirm';
import { createDispatchQueue, dispatchQueueStorage } from '../../../src/main/ipc/dispatch-queue';

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const request = (taskId: string): DispatchRequest => ({
  projectId: 'p1', taskId, roleKey: 'role-1', selection: { model: 'Sonnet 5.5', effort: 'high' },
});
const first = request('TASK-061');
const second = request('TASK-062');
const third = request('TASK-063');
const accepted = { accepted: true, turnId: 'test-turn' } as const;

async function harness(watch = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-dispatch-fifo-'));
  roots.push(root);
  const taskDir = path.join(root, '_ai_hub', 'claude', 'tasks');
  await mkdir(taskDir, { recursive: true });
  for (const { taskId } of [first, second, third]) await writeFile(path.join(taskDir, `${taskId}.md`), '# 테스트 지시서');
  const project: ProjectSummary = {
    id: 'p1', name: 'DEMO', initials: 'D', dirPath: root, kitVersion: 'v1', orgPreset: 'B',
    plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' },
    roles: [{ rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: '구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
      { rank: 'Body', dept: '검수팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' }],
    hasHub: true, hasGit: false, lastOpenedAt: '2026-12-15T00:00:00.000Z',
  };
  let ready = true;
  let otherReady = true;
  let stopped = false;
  let enforceHighCost = true;
  const sendInternal = vi.fn<Parameters<typeof createDispatchRunner>[0]['sendInternal']>(async id => {
    if (id === 'body-2') otherReady = false;
    else ready = false;
    return accepted;
  });
  const notice = vi.fn();
  const onError = vi.fn();
  const onStall = vi.fn();
  let blockers: { approvalCount?: number; sending?: boolean } = {};
  const deps = {
    getProject: async () => project,
    isHighCost: (_cli: string, selection: { model: string }) => enforceHighCost && selection.model.includes('fable'),
    open: vi.fn<Parameters<typeof createDispatchRunner>[0]['open']>(async ({ roleKey }) => ({
      sessionId: roleKey === 'role-2' ? 'body-2' : 'body-1', resumed: false, items: [], hasMore: false,
      state: (roleKey === 'role-2' ? otherReady : ready) ? 'IDLE_PROMPT' : 'BUSY', error: null })),
    setModel: vi.fn(async () => true),
    sendInternal,
    isStopped: () => stopped,
  };
  const storage = dispatchQueueStorage(root);
  function build() {
    const runner = createDispatchRunner({ ...deps, onRoleAvailable: (projectId, roleKey) => queue.onIdle(projectId, roleKey) });
    const queue = createDispatchQueue({ runner, storage, roleState: (_projectId, roleKey) => roleKey === 'role-2'
      ? { ready: otherReady, sessionId: 'body-2' } : { ready, sessionId: 'body-1', state: ready ? 'IDLE_PROMPT' : 'BUSY', ...blockers },
      isPaused: () => stopped, notice, onError, ...(watch ? { onStall } : {}) });
    return { queue, runner };
  }
  return { ...build(), build, deps, notice, onError, onStall, storage, taskDir, root,
    blockers(value: typeof blockers) { blockers = value; },
    ready(value: boolean) { ready = value; }, stopped(value: boolean) { stopped = value; },
    otherReady(value: boolean) { otherReady = value; },
    highCost(value: boolean) { enforceHighCost = value; },
    priority(item: DispatchRequest, value: string) { return writeFile(path.join(taskDir, `${item.taskId}.md`), '# 테스트 지시서\n- **우선순위:** ' + value); },
    sent: () => sendInternal.mock.calls.map(([, parts]) => parts[0]?.type === 'text' ? parts[0].text : null),
  };
}

describe('배정 FIFO', () => {
  it.each(['approvals:1', 'sending', 'role-pending'])('정체 %s 해제 뒤 누락된 유휴 신호를 복구한다', async reason => {
    vi.useFakeTimers();
    const t = await harness(true);
    const rolePending = vi.spyOn(t.runner, 'rolePending').mockReturnValue(reason === 'role-pending');
    t.blockers({ approvalCount: reason === 'approvals:1' ? 1 : 0, sending: reason === 'sending' });
    try {
      expect((await t.queue.submit(first)).outcome).toBe('queued');
      await vi.advanceTimersByTimeAsync(120_000);
      await t.queue.flush();
      expect(t.sent()).toEqual([]);
      expect(t.onStall).toHaveBeenCalledWith(expect.objectContaining({ action: 'dispatch-stalled', reason }));
      t.blockers({});
      rolePending.mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(30_000);
      await t.queue.flush();
      expect(t.sent()).toEqual(['TASK-061 진행해']);
      expect(t.onStall).toHaveBeenCalledWith(expect.objectContaining({ action: 'dispatch-unstuck' }));
    } finally { t.queue.dispose(); }
  });

  it('BUSY 슬롯은 감사만 남기고 5분 간격과 종료 후 감시 중단을 지킨다', async () => {
    vi.useFakeTimers();
    const t = await harness(true);
    t.ready(false);
    expect((await t.queue.submit(first)).outcome).toBe('queued');
    await vi.advanceTimersByTimeAsync(120_000);
    await t.queue.flush();
    expect(t.onStall).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'dispatch-stalled', reason: 'not-ready:BUSY', waitMs: 120_000 }));
    await vi.advanceTimersByTimeAsync(270_000);
    expect(t.onStall).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.onStall).toHaveBeenCalledTimes(2);
    expect(t.sent()).toEqual([]);
    t.queue.dispose();
    t.ready(true);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(t.sent()).toEqual([]);
    expect(t.onStall).toHaveBeenCalledTimes(2);
  });
  it('유휴 슬롯에는 즉시 착수하고 중복을 거절한다', async () => {
    const t = await harness();
    expect(await t.queue.submit(first)).toMatchObject({ outcome: 'ok', response: { ok: true, sessionId: 'body-1' } });
    expect(await t.queue.submit(first)).toMatchObject({ response: { ok: false, error: '이미 착수된 지시서입니다.' } });
    expect(t.sent()).toEqual(['TASK-061 진행해']);
    expect(t.notice).not.toHaveBeenCalled();
  });

  it('연속 요청 3건을 FIFO로 보관하고 IDLE마다 한 건씩 착수한다', async () => {
    const t = await harness();
    t.ready(false);
    const results = await Promise.all([t.queue.submit(first), t.queue.submit(second), t.queue.submit(third)]);
    expect(results.map(result => result.outcome)).toEqual(['queued', 'queued', 'queued']);
    expect(results.every(result => result.response.ok)).toBe(true);
    expect(t.notice.mock.calls.map(([, , text]) => text)).toEqual([
      '📥 TASK-061 배정 대기열 1번째로 추가됨 (우선순위 보통)', '📥 TASK-062 배정 대기열 2번째로 추가됨 (우선순위 보통)',
      '📥 TASK-063 배정 대기열 3번째로 추가됨 (우선순위 보통)',
    ]);
    expect(await t.queue.submit(second)).toMatchObject({ response: { ok: false, error: '이미 배정 대기열에 있는 지시서입니다.' } });
    expect(t.sent()).toEqual([]);
    for (const [count, item] of [first, second, third].entries()) {
      t.ready(true);
      t.queue.onIdle(item.projectId, item.roleKey);
      t.queue.onIdle(item.projectId, item.roleKey);
      await vi.waitFor(() => expect(t.sent()).toHaveLength(count + 1));
      await t.queue.flush();
    }
    expect(t.sent()).toEqual(['TASK-061 진행해', 'TASK-062 진행해', 'TASK-063 진행해']);
    expect(await t.storage.load()).toEqual([]);
  });

  it('낮음, 보통, 높음 순으로 적재해도 높은 항목부터 한 건씩 시작한다', async () => {
    const t = await harness();
    t.ready(false);
    await t.priority(first, '`낮음`');
    await t.priority(third, '`높음` (우선 처리)');
    for (const item of [first, second, third]) expect((await t.queue.submit(item)).outcome).toBe('queued');
    expect(t.notice.mock.calls.map(([, , text]) => text)).toEqual([
      '📥 TASK-061 배정 대기열 1번째로 추가됨 (우선순위 낮음)',
      '📥 TASK-062 배정 대기열 1번째로 추가됨 (우선순위 보통) 기존 대기 1건보다 먼저 착수됩니다',
      '📥 TASK-063 배정 대기열 1번째로 추가됨 (우선순위 높음) 기존 대기 2건보다 먼저 착수됩니다',
    ]);
    await t.queue.flushSave();
    expect((await t.storage.load()).map(item => [item.taskId, item.priority])).toEqual([['TASK-063', 1], ['TASK-062', 2], ['TASK-061', 3]]);
    expect(t.sent()).toEqual([]);
    for (const [index, item] of [third, second, first].entries()) {
      t.ready(true);
      t.queue.onIdle(item.projectId, item.roleKey);
      await vi.waitFor(() => expect(t.sent()[index]).toBe(`${item.taskId} 진행해`));
      await t.queue.flush();
    }
  });

  it('모델 준비 중인 작업을 선점하지 않고 다른 역할의 대기열과도 분리한다', async () => {
    const t = await harness();
    t.otherReady(false);
    await t.priority(second, '긴급');
    await t.priority(third, '높음');
    let modelReady!: (result: boolean) => void;
    t.deps.setModel.mockImplementationOnce(() => new Promise(resolve => { modelReady = resolve; }));
    const started = t.queue.submit(first);
    await vi.waitFor(() => expect(t.deps.setModel).toHaveBeenCalledTimes(1));
    const other = { ...second, roleKey: 'role-2' };
    expect((await t.queue.submit(other)).outcome).toBe('queued');
    expect((await t.queue.submit(third)).outcome).toBe('queued');
    expect(t.sent()).toEqual([]);
    expect(t.notice.mock.calls.map(([, , text]) => text)).toEqual([
      '📥 TASK-062 배정 대기열 1번째로 추가됨 (우선순위 긴급)',
      '📥 TASK-063 배정 대기열 1번째로 추가됨 (우선순위 높음)',
    ]);
    modelReady(true);
    expect((await started).outcome).toBe('ok');
    expect(t.sent()).toEqual(['TASK-061 진행해']);

    t.ready(true);
    t.queue.onIdle(third.projectId, third.roleKey);
    await vi.waitFor(() => expect(t.sent()).toEqual(['TASK-061 진행해', 'TASK-063 진행해']));
    t.otherReady(true);
    t.queue.onIdle(other.projectId, other.roleKey);
    await vi.waitFor(() => expect(t.sent()).toEqual(['TASK-061 진행해', 'TASK-063 진행해', 'TASK-062 진행해']));
    await t.queue.flush();
  });

  it('구형 항목을 보통으로 읽고 섞인 저장 순서를 복원할 때 정렬한다', async () => {
    const t = await harness();
    t.ready(false);
    for (const item of [first, second, third]) await t.queue.submit(item);
    await t.queue.flushSave();
    const [older, newer, urgent] = await t.storage.load();
    const { priority: _oldPriority, ...legacy } = older!;
    const { priority: _newPriority, ...legacyNew } = newer!;
    await writeFile(path.join(t.root, 'dispatch-queue.json'), JSON.stringify([legacyNew, legacy, { ...urgent, priority: 0 }]));
    expect((await t.storage.load()).map(item => item.priority)).toEqual([2, 2, 0]);
    const restored = t.build();
    await restored.queue.restore(first.projectId);
    for (const [index, item] of [third, first, second].entries()) {
      t.ready(true);
      restored.queue.onIdle(item.projectId, item.roleKey);
      await vi.waitFor(() => expect(t.sent()[index]).toBe(`${item.taskId} 진행해`));
      await restored.queue.flush();
    }
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('E-STOP의 유휴 신호는 넘기고 해제 후 대기 작업을 재개한다', async () => {
    const t = await harness();
    t.stopped(true);
    expect(await t.queue.submit(first)).toMatchObject({ outcome: 'queued', response: { ok: true } });
    t.queue.onIdle(first.projectId, first.roleKey);
    await t.queue.flush();
    expect(t.sent()).toEqual([]);
    t.stopped(false);
    t.queue.resume();
    await vi.waitFor(() => expect(t.sent()).toEqual(['TASK-061 진행해']));
  });

  it('대기열 적재와 실행 모두 G-19 검사를 거친다', async () => {
    const t = await harness();
    t.ready(false);
    const high = { ...first, selection: { model: 'Fable 5.2', effort: 'high' } };
    expect(await t.queue.submit(high)).toMatchObject({ response: { ok: false, error: expect.stringContaining('G-19') } });
    expect(await t.queue.submit({ ...high, allowHighCost: true })).toMatchObject({ outcome: 'queued' });
    expect(t.sent()).toEqual([]);
    await t.queue.flushSave();
    const authorized = (await t.storage.load())[0]!;
    expect(authorized.allowHighCost).toBe(true);
    t.ready(true);
    t.queue.onIdle(first.projectId, first.roleKey);
    await vi.waitFor(() => expect(t.sent()).toEqual(['TASK-061 진행해']));
    expect(t.deps.setModel).toHaveBeenCalledWith('body-1', expect.objectContaining({ model: 'claude-fable-5-2' }), 'user-click');
  });

  it('꺼낼 때 G-19에 해당하는 무클릭 항목은 전송하지 않는다', async () => {
    const t = await harness();
    t.ready(false);
    t.highCost(false);
    const high = { ...first, selection: { model: 'Fable 5.2', effort: 'high' } };
    expect(await t.queue.submit(high)).toMatchObject({ outcome: 'queued' });
    t.highCost(true);
    t.ready(true);
    t.queue.onIdle(first.projectId, first.roleKey);
    await vi.waitFor(() => expect(t.notice).toHaveBeenCalledWith(expect.objectContaining({ taskId: first.taskId }),
      'warning', expect.stringContaining('G-19')));
    expect(t.deps.setModel).not.toHaveBeenCalled();
    expect(t.sent()).toEqual([]);
  });

  it('다음 착수 시 지시서가 사라졌으면 알림을 남기고 제거한다', async () => {
    const t = await harness();
    t.ready(false);
    await t.queue.submit(first);
    await unlink(path.join(t.taskDir, `${first.taskId}.md`));
    t.ready(true);
    t.queue.onIdle(first.projectId, first.roleKey);
    await vi.waitFor(() => expect(t.notice).toHaveBeenCalledWith(expect.objectContaining({ taskId: first.taskId }),
      'warning', expect.stringContaining('지시서 파일')));
    expect(await t.storage.load()).toEqual([]);
    expect(t.sent()).toEqual([]);
  });

  it('프로젝트를 닫으면 대기 작업을 기록에서 제거하고 이유를 알린다', async () => {
    const t = await harness();
    t.ready(false);
    await t.queue.submit(first);
    await t.queue.closeProject(first.projectId);
    expect(t.notice).toHaveBeenCalledWith(expect.objectContaining({ taskId: first.taskId }), 'warning', expect.stringContaining('프로젝트를 닫았습니다'));
    await t.queue.flushSave();
    expect(await t.storage.load()).toEqual([]);
    expect(t.sent()).toEqual([]);
  });

  it('재시작 후 완료 마커가 있는 작업을 제외하고 남은 FIFO를 복원한다', async () => {
    const t = await harness();
    t.ready(false);
    await t.queue.submit(first);
    await t.queue.submit(second);
    await t.queue.submit(third);
    const reportDir = path.join(t.taskDir, '..', 'reports');
    await mkdir(reportDir);
    await writeFile(path.join(reportDir, 'TASK-062_report.md'), '<!-- REPORT-COMPLETE: TASK-062 -->\n');
    await t.queue.flushSave();
    const saved = await readFile(path.join(t.root, 'dispatch-queue.json'), 'utf8');
    expect(saved).not.toContain('진행해');
    expect(saved).not.toContain('테스트 지시서');
    const afterRestart = t.build();
    await afterRestart.queue.restore(first.projectId);
    expect((await t.storage.load()).map(item => item.taskId)).toEqual(['TASK-061', 'TASK-063']);
    t.ready(true);
    afterRestart.queue.onIdle(first.projectId, first.roleKey);
    await vi.waitFor(() => expect(t.sent()).toEqual(['TASK-061 진행해']));
    await afterRestart.queue.flush();
    t.ready(true);
    afterRestart.queue.onIdle(third.projectId, third.roleKey);
    await vi.waitFor(() => expect(t.sent()).toEqual(['TASK-061 진행해', 'TASK-063 진행해']));
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('모델 준비 중에는 복원할 항목을 보존하고 전송 직전에 소비한다', async () => {
    const t = await harness();
    let readyToSend!: (value: boolean) => void;
    t.deps.setModel.mockImplementationOnce(() => new Promise(resolve => { readyToSend = resolve; }));
    t.ready(false);
    await t.queue.submit(first);
    t.ready(true);
    t.queue.onIdle(first.projectId, first.roleKey);
    await vi.waitFor(() => expect(t.deps.setModel).toHaveBeenCalledTimes(1));
    await t.queue.flushSave();
    expect((await t.storage.load()).map(item => item.taskId)).toEqual(['TASK-061']);
    expect(t.sent()).toEqual([]);
    readyToSend(true);
    await vi.waitFor(() => expect(t.sent()).toEqual(['TASK-061 진행해']));
    await t.queue.flushSave();
    expect(await t.storage.load()).toEqual([]);
  });
});

describe('전송 결과 확인 중 배정 보호', () => {
  async function timeOut() {
    const t = await harness();
    let settle!: (value: SendTurnResult) => void;
    t.deps.sendInternal.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const running = t.queue.submit(first);
    const deadline = Date.now() + 3_000;
    while (t.sent().length === 0 && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
    expect(t.sent()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(DISPATCH_TIMEOUTS.sendMs);
    expect(await running).toMatchObject({ outcome: 'timeout', response: { ok: false, error: expect.stringContaining('착수 여부 확인 중') } });
    return { ...t, settle };
  }

  it('확인 대기와 늦은 수락에서 같은 지시서의 착수 요청은 한 건을 유지한다', async () => {
    const t = await timeOut();
    expect(t.runner.rolePending(first.projectId, first.roleKey)).toBe(true);
    expect(await t.queue.submit(first)).toMatchObject({ response: { ok: false, error: '지시서 착수 여부 확인 중입니다.' } });
    t.settle(accepted);
    await vi.advanceTimersByTimeAsync(0);
    expect(await t.queue.submit(first)).toMatchObject({ response: { ok: false, error: '이미 착수된 지시서입니다.' } });
    expect(t.sent()).toEqual(['TASK-061 진행해']);
  });

  it('늦은 거부가 확인되면 기록을 해제하고 자동 재전송은 하지 않는다', async () => {
    const t = await timeOut();
    t.settle({ accepted: false, reason: 'exited' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.runner.taskError(first)).toBeNull();
    expect(t.runner.rolePending(first.projectId, first.roleKey)).toBe(false);
    expect(t.sent()).toEqual(['TASK-061 진행해']);
  });

  it('끝까지 응답이 없으면 안전 상한에서만 보호를 해제한다', async () => {
    const t = await timeOut();
    await vi.advanceTimersByTimeAsync(DISPATCH_SETTLEMENT_MS - 1);
    expect(t.runner.taskError(first)).toContain('착수 여부 확인 중');
    await vi.advanceTimersByTimeAsync(1);
    expect(t.runner.taskError(first)).toBeNull();
    expect(t.runner.rolePending(first.projectId, first.roleKey)).toBe(false);
    expect(t.sent()).toEqual(['TASK-061 진행해']);
  });
});
