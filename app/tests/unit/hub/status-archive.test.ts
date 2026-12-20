import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { AiId, HubEvent } from '../../../contracts/hub-events';
import { createChainEngine } from '../../../src/main/chain-engine';
import { defaultPolicy, updatePolicy } from '../../../src/main/chain-engine/policy';
import { createHubObserver, watchHub, type HubClock } from '../../../src/main/hub-watcher';
import { archiveClosedTaskIds, parseStatus } from '../../../src/main/hub-watcher/plan-parser';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';

const activePath = '_ai_hub/00_plan/STATUS.md';
const archivePath = '_ai_hub/00_plan/STATUS_ARCHIVE.md';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const clock: HubClock = { now: () => 0, sleep: async () => undefined, schedule: () => () => undefined };

function status(rows: readonly (readonly [string, string])[], rev?: number) {
  return [
    ...(rev === undefined ? [] : ['- **현황판 리비전:** `rev-' + rev + '`']),
    '| 작업 ID | 담당 AI | 상태 |',
    '| --- | --- | --- |',
    ...rows.map(([id, state]) => '| `' + id + '` | `codex` | `' + state + '` |'),
  ].join('\n');
}

function setup(read?: (relative: string) => Promise<Uint8Array>, observeChain?: (event: HubEvent) => void) {
  const pushes = vi.fn();
  const events: HubEvent[] = [];
  const hub = createHubProjection({ push: pushes });
  const observer = createHubObserver({ root, clock, ...(read === undefined ? {} : { read }), onEvent: (event) => {
    events.push(event);
    hub.handle(event);
    observeChain?.(event);
  } });
  const issue = (taskId: string, ai: AiId = 'codex') => hub.handle({
    type: 'task.issued', ai, taskId, size: 'S', dep: 'D0', recommendedModel: null, contracts: [],
  });
  return { observer, hub, events, issue, pushes };
}

function memory(files: Map<string, string>) {
  return async (relative: string) => {
    const text = files.get(relative);
    if (text === undefined) throw Object.assign(new Error('파일 없음'), { code: 'ENOENT' });
    return Buffer.from(text);
  };
}

describe('TASK-237 현황판 아카이브', () => {
  it('보고서가 없는 검수완료·취소·대체 작업을 제외한다', async () => {
    const archived = status([
      ['TASK-001', '검수완료'], ['TASK-002', '취소됨'], ['TASK-003', '대체됨 → TASK-004'], ['TASK-004', '보완필요'],
    ]);
    const { observer, hub, issue, pushes } = setup(memory(new Map([[archivePath, archived]])));
    issue('TASK-001');
    issue('TASK-002');
    await observer.refresh(archivePath);
    expect(hub.isClosed('TASK-003')).toBe(true);
    expect(pushes.mock.calls.at(-1)).toEqual(['queue:changed', { items: [] }]);
    issue('TASK-003');
    issue('TASK-004');
    expect(hub.queue().map((row) => row.taskId)).toEqual(['TASK-004']);
    expect(parseStatus(archived).rows[2]).toMatchObject({ ai: 'codex', state: '대체됨', replacement: 'TASK-004' });
    observer.close();
  });

  it.each([[activePath, archivePath], [archivePath, activePath]])('현황판을 우선한다 (%s → %s)', async (first, second) => {
    const files = new Map([
      [activePath, status([['TASK-001', '발행됨'], ['TASK-002', '보완필요'], ['TASK-003', '보고수신']], 1)],
      [archivePath, status([['TASK-001', '검수완료'], ['TASK-002', '취소됨'], ['TASK-003', '대체됨 → TASK-004']])],
    ]);
    const { observer, hub, issue } = setup(memory(files));
    for (const id of ['TASK-001', 'TASK-002', 'TASK-003']) issue(id);
    await observer.refresh(first);
    if (first === archivePath) expect(hub.queue()).toEqual([]);
    await observer.refresh(second);
    expect(hub.queue().map((row) => [row.taskId, row.status])).toEqual([
      ['TASK-001', '발행됨'], ['TASK-002', '보완필요'], ['TASK-003', '보고수신'],
    ]);
    observer.close();
  });

  it('아카이브 읽기 실패에도 실행하고, 파일 제거 시 아카이브에 의한 종결을 해제한다', async () => {
    const files = new Map<string, string>();
    const { observer, hub, events, issue } = setup(memory(files));
    issue('TASK-001');
    issue('TASK-002');
    await observer.refresh(archivePath);
    expect(hub.queue()).toHaveLength(2);
    expect(events).toMatchObject([{ type: 'hub.warning', code: 'READ_FAILED', path: archivePath }]);
    files.set(archivePath, status([['TASK-001', '검수완료'], ['TASK-002', '검수완료']]));
    await observer.refresh(archivePath);
    files.delete(archivePath);
    await observer.refresh(archivePath);
    expect(hub.queue()).toHaveLength(0);
    hub.handle({ type: 'report.state', taskId: 'TASK-002', ai: 'codex', state: 'COMPLETE', overall: '완료' });
    observer.remove(archivePath);
    expect(hub.queue().map((row) => row.taskId)).toEqual(['TASK-001']);
    observer.close();
  });

  it('파일 감시 중 생성·수정·삭제된 아카이브를 반영한다', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'hub-status-archive-'));
    const archive = path.join(workspace, archivePath);
    const { hub, issue } = setup();
    try {
      await mkdir(path.dirname(archive), { recursive: true });
      const watcher = watchHub({ root: workspace, clock, onEvent: hub.handle });
      try {
        issue('TASK-001');
        issue('TASK-002');
        await writeFile(archive, status([['TASK-001', '검수완료']]));
        await vi.waitFor(() => expect(hub.queue().map((row) => row.taskId)).toEqual(['TASK-002']), { timeout: 3_000 });
        await writeFile(archive, status([['TASK-002', '취소됨']]));
        await vi.waitFor(() => expect(hub.queue().map((row) => row.taskId)).toEqual(['TASK-001']), { timeout: 3_000 });
        await rm(archive);
        await vi.waitFor(() => expect(hub.queue()).toHaveLength(2), { timeout: 3_000 });
      } finally {
        await watcher.close();
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 15_000);

  it('아카이브 194개 행에 대해 정상 상태 전이나 체이닝 없이 대기열만 갱신한다', async () => {
    const rows = Array.from({ length: 194 }, (_, i) => ['TASK-' + String(i + 1).padStart(3, '0'), '검수완료'] as const);
    const files = new Map([[archivePath, status(rows)], [activePath, status([['TASK-500', '보완필요']], 12)]]);
    const readSnapshot = vi.fn(() => null);
    const onGate = vi.fn();
    const notify = vi.fn();
    const audit = vi.fn();
    const chain = createChainEngine({ readSnapshot, onGate, notify, audit,
      policy: updatePolicy(defaultPolicy(), { a2OptIn: true }) });
    const observeChain = vi.fn(chain.observeHub);
    const { observer, hub, events, issue, pushes } = setup(memory(files), observeChain);
    await observer.refresh(activePath);
    for (const [id] of rows) issue(id);
    expect(hub.queue()).toHaveLength(194);
    expect(hub.planRev()).toBe(12);
    events.length = 0;
    pushes.mockClear();
    observeChain.mockClear();

    await observer.refresh(archivePath);
    expect(events).toHaveLength(1);
    expect(archiveClosedTaskIds(events[0]!)).toHaveProperty('size', 194);
    expect(observeChain).toHaveBeenCalledExactlyOnceWith(events[0]);
    expect(readSnapshot).not.toHaveBeenCalled();
    expect(onGate).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    const hubEvents = pushes.mock.calls.filter((call) => call[0] === 'hub:event');
    expect(hubEvents).toHaveLength(194);
    expect(hubEvents.every((call) => (call[1] as { type: string }).type === 'status.changed')).toBe(true);
    expect(pushes.mock.calls.filter((call) => call[0] === 'queue:changed')).toEqual([['queue:changed', { items: [] }]]);
    expect(hub.queue()).toEqual([]);
    expect(hub.planRev()).toBe(12);
    observer.close();
  });

  it('실제 계획 파일에서 TASK-102·TASK-110은 닫고 현황판의 열린 작업을 유지한다', async () => {
    const { observer, hub, issue } = setup();
    await observer.refresh(activePath);
    await observer.refresh(archivePath);
    issue('TASK-102', 'claude');
    issue('TASK-110', 'claude');
    expect(hub.isClosed('TASK-102')).toBe(true);
    expect(hub.isClosed('TASK-110')).toBe(true);

    const openStates = ['발행됨', '보완필요', '보고수신'];
    const openRows = observer.snapshot().status!.rows.filter((row) => openStates.includes(row.state));
    expect(openRows.length).toBeGreaterThan(0);
    for (const row of openRows) issue(row.id, row.ai ?? 'codex');
    const queued = new Map(hub.queue().map((row) => [row.taskId, row.status]));
    for (const row of openRows) expect(queued.get(row.id), row.id).toBe(row.state);
    expect(queued.has('TASK-102')).toBe(false);
    expect(queued.has('TASK-110')).toBe(false);
    observer.close();
  });
});
