import { describe, expect, it } from 'vitest';
import type { HubEvent } from '../../../contracts/hub-events';
import { archiveClosureUpdate } from '../../../src/main/hub-watcher/plan-parser';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';

const taskId = 'TASK-107';
const issued = { type: 'task.issued', ai: 'codex', taskId, size: 'M', dep: 'D0', recommendedModel: null, contracts: [] } as const;
const report = { type: 'report.state', ai: 'codex', taskId, state: 'MALFORMED' } as const;
const status = (to: string): HubEvent => ({ type: 'status.changed', taskId, from: null, to, rev: 1 });

describe('TASK-151 제목 및 종결 투영', () => {
  it('제목을 큐와 개별 작업에 선택적으로 전달한다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle(issued);
    expect(hub.queue()[0]).not.toHaveProperty('title');
    expect(hub.task(taskId)).not.toHaveProperty('title');
    hub.handle({ ...issued, title: '재시작 점검' });
    expect(hub.queue()[0]?.title).toBe('재시작 점검');
    expect(hub.task(taskId)?.title).toBe('재시작 점검');
  });

  it.each(['보고수신', '보완필요'])('%s 상태는 보고가 존재할 때만 배정 대기열에서 닫힌다', (to) => {
    for (const events of [[issued, status(to), report], [issued, report, status(to)], [status(to), report, issued], [report, status(to), issued]]) {
      const hub = createHubProjection({ push: () => undefined });
      for (const event of events) hub.handle(event);
      expect(hub.isClosed(taskId)).toBe(true);
      expect(hub.queue()).toEqual([]);
      expect(hub.reportState(taskId)).toBe('MALFORMED');
    }
    const open = createHubProjection({ push: () => undefined });
    open.handle(status(to));
    open.handle({ ...report, state: 'ABSENT' });
    open.handle(issued);
    expect(open.isClosed(taskId)).toBe(false);
    expect(open.queue()).toHaveLength(1);
  });

  it('발행 전 완료 보고는 이전 보고 상태의 재전송으로 되돌아가지 않는다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle({ ...report, state: 'COMPLETE' });
    hub.handle(report);
    expect(hub.isClosed(taskId)).toBe(true);
    hub.handle(issued);
    expect(hub.queue()).toEqual([]);
  });

  it('SETTLING 뒤 MALFORMED는 진행중이 아니라 보고서 형식 확인 필요로 남고 열림을 유지한다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle(issued);
    hub.handle({ type: 'report.state', ai: 'codex', taskId, state: 'SETTLING' });
    expect(hub.queue()[0]?.status).toBe('진행중');
    hub.handle(report);
    expect(hub.isClosed(taskId)).toBe(false);
    expect(hub.reportState(taskId)).toBe('MALFORMED');
    expect(hub.task(taskId)?.status).toBe('보고서 형식 확인 필요');
    expect(hub.queue()[0]?.status).toBe('보고서 형식 확인 필요');
  });

  it('SETTLING 뒤 COMPLETE는 대기열에서 닫힌다', () => {
    const hub = createHubProjection({ push: () => undefined });
    hub.handle(issued);
    hub.handle({ type: 'report.state', ai: 'codex', taskId, state: 'SETTLING' });
    hub.handle({ type: 'report.state', ai: 'codex', taskId, state: 'COMPLETE', overall: '완료' });
    expect(hub.isClosed(taskId)).toBe(true);
    expect(hub.queue()).toEqual([]);
  });
});

describe('DEC-434 아카이브 종결 유령 배정 컨펌 (TASK-102/110)', () => {
  const issuedOf = (id: string) => ({
    type: 'task.issued' as const, ai: 'claude' as const, taskId: id, size: 'S' as const, dep: 'D0' as const,
    recommendedModel: null, contracts: [] as const,
  });
  const archive = () => archiveClosureUpdate(
    new Set(['TASK-102', 'TASK-110']),
    new Map([['TASK-102', '검수완료'], ['TASK-110', '취소됨']]),
  );

  it('순서 A: 아카이브가 먼저면 task.issued를 렌더러로 푸시하지 않는다', () => {
    const pushes: Array<[string, unknown]> = [];
    const hub = createHubProjection({ push: (channel, payload) => { pushes.push([channel, payload]); } });
    hub.handle(archive());
    hub.handle(issuedOf('TASK-102'));
    hub.handle(issuedOf('TASK-110'));
    const events = pushes.filter(([channel]) => channel === 'hub:event').map(([, payload]) => payload as HubEvent);
    expect(events.filter((event) => event.type === 'task.issued')).toEqual([]);
    expect(hub.queue()).toEqual([]);
    expect(hub.isClosed('TASK-102')).toBe(true);
    expect(hub.isClosed('TASK-110')).toBe(true);
  });

  it('순서 B: issued가 먼저면 status.changed로 아카이브 종결을 렌더러에 알린다', () => {
    const pushes: Array<[string, unknown]> = [];
    const hub = createHubProjection({ push: (channel, payload) => { pushes.push([channel, payload]); } });
    hub.handle(issuedOf('TASK-102'));
    hub.handle(issuedOf('TASK-110'));
    expect(hub.queue().map((row) => row.taskId).sort()).toEqual(['TASK-102', 'TASK-110']);
    hub.handle(archive());
    const changed = pushes
      .filter(([channel, payload]) => channel === 'hub:event' && (payload as HubEvent).type === 'status.changed')
      .map(([, payload]) => payload as Extract<HubEvent, { type: 'status.changed' }>);
    expect(changed).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'status.changed', taskId: 'TASK-102', from: '발행됨', to: '검수완료' }),
      expect.objectContaining({ type: 'status.changed', taskId: 'TASK-110', from: '발행됨', to: '취소됨' }),
    ]));
    expect(hub.queue()).toEqual([]);
    expect(hub.isClosed('TASK-102')).toBe(true);
    expect(hub.isClosed('TASK-110')).toBe(true);
  });
});

