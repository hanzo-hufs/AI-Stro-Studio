/**
 * TASK-244: 재시작 점검이 `STATUS_ARCHIVE.md`로 옮겨진 닫힌 작업(검수완료·취소됨·대체됨)을 닫힌 것으로 인식한다.
 * REQ-1 실패 시험(아카이브 행이 상태표에 없으면 카드가 뜸) · REQ-2 병합 규칙 · REQ-3 실제 계획 파일 재현.
 */
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createHubObserver, type HubClock } from '../../../src/main/hub-watcher';
import { restartStatusRows } from '../../../src/main/restart/status-rows';
import { scanRestart, type RestartScanInput } from '../../../src/main/restart/scan';
import { mergeResumeTargets } from '../../../src/main/restart/resume-targets';

const activePath = '_ai_hub/00_plan/STATUS.md';
const archivePath = '_ai_hub/00_plan/STATUS_ARCHIVE.md';
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const clock: HubClock = { now: () => 0, sleep: async () => undefined, schedule: () => () => undefined };

const table = (rows: readonly (readonly [string, string])[]) => [
  '| 작업 ID | 담당 AI | 상태 |', '| --- | --- | --- |',
  ...rows.map(([id, state]) => '| `' + id + '` | `claude` | `' + state + '` |'),
].join('\n');
const memory = (files: Record<string, string>) => async (relative: string) => {
  const text = files[relative];
  if (text === undefined) throw Object.assign(new Error('파일 없음'), { code: 'ENOENT' });
  return Buffer.from(text);
};

/** 닫힌 작업이었는데 끊긴 턴·전달 기록·예약 대기열이 남아 있는 입력(재시작 직전 상태). */
function evidence(ids: readonly string[], statusRows: RestartScanInput['statusRows']): RestartScanInput {
  return {
    statusRows,
    tasks: ids.map((id) => ({ id, ai: 'claude' as const, parsed: true, role: 'role-1' })),
    reports: new Map(),
    dispatch: ids.map((taskId) => ({ taskId, status: 'accepted' as const, at: 1_000 })),
    sessions: [{ role: 'role-1', lastInput: { taskId: ids[0], ended: false }, dispatchedTasks: [...ids] }],
    queued: ids.map((taskId) => ({ taskId, role: 'role-1', queuedAt: 0, state: 'IDLE_PROMPT' as const })),
    drift: new Set(),
    now: 10_000_000,
  };
}
/** 관심 ID(증거로 넣은 작업)에 대한 항목만 본다 — 실제 상태표의 다른 열린 행이 만드는 항목은 이 시험의 대상이 아니다. */
const summarize = (items: ReturnType<typeof scanRestart>, ids?: readonly string[]) =>
  items.filter((item) => ids === undefined || (item.taskId !== undefined && ids.includes(item.taskId))).map((item) => `${item.type}:${item.taskId ?? ''}`);

async function observe(files: Record<string, string>) {
  const observer = createHubObserver({ root: repoRoot, clock, read: memory(files), onEvent: () => undefined });
  await observer.refresh(activePath);
  await observer.refresh(archivePath);
  return observer;
}

describe('REQ-1·2 아카이브 닫힌 행을 상태표에 합친다', () => {
  const files = {
    [activePath]: table([['TASK-010', '발행됨'], ['TASK-020', '검수완료']]),
    [archivePath]: table([
      ['TASK-102', '검수완료'], ['TASK-110', '취소됨'], ['TASK-111', '대체됨'],
      ['TASK-120', '발행됨'], // 아카이브의 열린 행은 합치지 않는다
      ['TASK-010', '검수완료'], // 활성 행이 우선한다
    ]),
  };

  it('기준선: 활성 STATUS.md 행만 쓰면 아카이브로 옮겨진 닫힌 작업이 미완결 항목으로 올라온다(수정 전 증상)', async () => {
    const observer = await observe(files);
    const activeOnly = (observer.snapshot().status?.rows ?? []).map((row) => ({ id: row.id, state: row.state }));
    const items = summarize(scanRestart(evidence(['TASK-102', 'TASK-110'], activeOnly)));
    expect(items).toContain('interruptedTurn:TASK-102');
    expect(items).toContain('stalledQueue:TASK-102');
    expect(items).toContain('stalledQueue:TASK-110');
    observer.close();
  });

  it('restartStatusRows: 활성 행 + 활성에 없는 아카이브 닫힌 행만(열린 행 제외, 활성 우선)', async () => {
    const observer = await observe(files);
    const rows = restartStatusRows(observer.snapshot());
    const byId = new Map(rows.map((row) => [row.id, row.state]));
    expect(byId.get('TASK-102')).toBe('검수완료');
    expect(byId.get('TASK-110')).toBe('취소됨');
    expect(byId.get('TASK-111')).toContain('대체됨');
    expect(byId.has('TASK-120')).toBe(false);
    expect(byId.get('TASK-010')).toBe('발행됨');
    expect(rows.filter((row) => row.id === 'TASK-010')).toHaveLength(1);
    observer.close();
  });

  it('합친 상태표를 쓰면 같은 증거에서도 아카이브 닫힌 작업이 어떤 유형으로도 나타나지 않는다(보고서 없음이어도)', async () => {
    const observer = await observe(files);
    const rows = restartStatusRows(observer.snapshot());
    expect(summarize(scanRestart(evidence(['TASK-102', 'TASK-110', 'TASK-111'], rows)), ['TASK-102', 'TASK-110', 'TASK-111'])).toEqual([]);
    observer.close();
  });

  it('아카이브에 없는 ID의 기존 동작은 그대로다(열린 작업은 계속 항목으로 올라온다)', async () => {
    const observer = await observe(files);
    const rows = restartStatusRows(observer.snapshot());
    expect(summarize(scanRestart(evidence(['TASK-120'], rows)))).toContain('interruptedTurn:TASK-120');
    observer.close();
  });

  it('재개 대상 병합도 같은 상태표를 쓰면 닫힌 아카이브 작업을 되살리지 않는다', async () => {
    const observer = await observe(files);
    const rows = restartStatusRows(observer.snapshot());
    const input = evidence(['TASK-102'], rows);
    const targets = mergeResumeTargets({
      sidecar: { schemaVersion: 1, createdAt: '2026-12-19T00:00:00.000Z', targets: [{ taskId: 'TASK-102', role: 'role-1', ai: 'claude', reason: 'turn-interrupted' }] } as never,
      scan: scanRestart(input), tasks: input.tasks, statusRows: rows, reports: input.reports,
    });
    expect(targets.map((target) => target.taskId)).not.toContain('TASK-102');
    observer.close();
  });

  it('아카이브 파일이 없으면 활성 행만 그대로 돌려준다', async () => {
    const observer = createHubObserver({ root: repoRoot, clock, read: memory({ [activePath]: table([['TASK-010', '발행됨']]) }), onEvent: () => undefined });
    await observer.refresh(activePath);
    expect(restartStatusRows(observer.snapshot()).map((row) => row.id)).toEqual(['TASK-010']);
    expect(restartStatusRows({})).toEqual([]);
    observer.close();
  });
});

describe('REQ-3 실제 STATUS.md · STATUS_ARCHIVE.md 재현', () => {
  it('TASK-102·110은 활성 상태표만으로는 항목이 되고, 합친 상태표로는 사라진다', async () => {
    const observer = createHubObserver({ root: repoRoot, clock, onEvent: () => undefined });
    await observer.refresh(activePath);
    await observer.refresh(archivePath);
    const snap = observer.snapshot();
    const activeOnly = (snap.status?.rows ?? []).map((row) => ({ id: row.id, state: row.state }));
    const ids = ['TASK-102', 'TASK-110'];
    const before = summarize(scanRestart(evidence(ids, activeOnly)), ids);
    const after = summarize(scanRestart(evidence(ids, restartStatusRows(snap))), ids);
    console.log('REAL-BEFORE', JSON.stringify(before), 'REAL-AFTER', JSON.stringify(after));
    expect(before.some((item) => item.endsWith(':TASK-102'))).toBe(true);
    expect(before.some((item) => item.endsWith(':TASK-110'))).toBe(true);
    expect(after).toEqual([]);
    observer.close();
  });
});
