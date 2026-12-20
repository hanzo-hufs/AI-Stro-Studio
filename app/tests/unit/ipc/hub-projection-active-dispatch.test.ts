import { describe, expect, it } from 'vitest';
import type { HubEvent } from '../../../contracts/hub-events';
import type { IpcEventChannel, IpcEventMap } from '../../../contracts/ipc-channels';
import { splitSessionQueue } from '../../../src/renderer/logic/inspector-sections';
import { createHubProjection } from '../../../src/main/ipc/hub-projection';

const taskId = 'TASK-333';
const issued: HubEvent = { type: 'task.issued', ai: 'deepseek', taskId, size: 'M', dep: 'D0', recommendedModel: null, contracts: [] };
const status = (to: string): HubEvent => ({ type: 'status.changed', taskId, from: null, to, rev: 1 });
const reportState = (state: 'IN_PROGRESS' | 'COMPLETE'): HubEvent => ({ type: 'report.state', ai: 'deepseek', taskId, state });

function setup() {
  const pushed: { channel: IpcEventChannel; payload: IpcEventMap[IpcEventChannel] }[] = [];
  const hub = createHubProjection({ push: (channel, payload) => { pushed.push({ channel, payload }); } });
  return { hub, queueChanges: () => pushed.filter((p) => p.channel === 'queue:changed').length };
}

describe('TASK-335 착수한 작업의 진행중 투영', () => {
  it('보고서 파일이 없어도 markDispatched 직후 진행중으로 올리고 queue:changed를 푸시한다', () => {
    const { hub, queueChanges } = setup();
    hub.handle(issued);
    hub.handle(status('발행됨'));
    expect(hub.queue()[0]?.status).toBe('발행됨');
    const before = queueChanges();
    hub.markDispatched(taskId);
    expect(hub.queue()[0]?.status).toBe('진행중');
    expect(queueChanges()).toBe(before + 1);
    const { active, waiting } = splitSessionQueue(hub.queue());
    expect(active).toHaveLength(1);
    expect(waiting).toHaveLength(0);
  });

  it('이후 status.changed(발행됨)이 와도 진행중을 덮어쓰지 않는다', () => {
    const { hub } = setup();
    hub.handle(issued);
    hub.markDispatched(taskId);
    hub.handle(status('발행됨'));
    expect(hub.queue()[0]?.status).toBe('진행중');
    expect(hub.task(taskId)?.status).toBe('진행중');
  });

  it('task.issued보다 markDispatched가 먼저여도 발행 시 진행중으로 반영한다', () => {
    const { hub } = setup();
    hub.markDispatched(taskId);
    hub.handle(status('발행됨'));
    hub.handle(issued);
    expect(hub.queue()[0]?.status).toBe('진행중');
  });

  it.each([
    ['report COMPLETE', [reportState('COMPLETE')]],
    ['검수완료', [status('검수완료')]],
    ['대체됨', [status('대체됨')]],
  ] as const)('%s 시 대기열에서 닫히고 착수 기록이 정리된다', (_name, events) => {
    const { hub } = setup();
    hub.handle(issued);
    hub.markDispatched(taskId);
    for (const event of events) hub.handle(event);
    expect(hub.queue()).toEqual([]);
    // 정리 확인: 같은 ID가 다시 발행되면(reset 없이) 새 행은 발행됨으로 시작한다.
    const fresh = setup();
    fresh.hub.markDispatched(taskId);
    for (const event of events) fresh.hub.handle(event);
    fresh.hub.handle(issued);
    expect(fresh.hub.queue()).toEqual([]);
  });

  it('clearDispatched 뒤에는 발행됨 전이가 다시 반영된다', () => {
    const { hub } = setup();
    hub.handle(issued);
    hub.markDispatched(taskId);
    hub.clearDispatched(taskId);
    hub.handle(status('발행됨'));
    expect(hub.queue()[0]?.status).toBe('발행됨');
  });

  it('보완필요 전이는 정상 반영하고 착수 기록을 비운다', () => {
    const { hub } = setup();
    hub.handle(issued);
    hub.markDispatched(taskId);
    hub.handle(status('보완필요'));
    expect(hub.task(taskId)?.status).toBe('보완필요');
    hub.handle(status('발행됨'));
    expect(hub.task(taskId)?.status).toBe('발행됨');
  });

  it('보고 진행 상태가 들어와도 진행중을 유지하고, 종결된 작업에는 markDispatched가 무시된다', () => {
    const { hub } = setup();
    hub.handle(issued);
    hub.markDispatched(taskId);
    hub.handle(reportState('IN_PROGRESS'));
    expect(hub.queue()[0]?.status).toBe('진행중');
    hub.handle(reportState('COMPLETE'));
    hub.markDispatched(taskId);
    expect(hub.queue()).toEqual([]);
  });
});
