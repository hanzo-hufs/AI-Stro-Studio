import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as studio from '../../src/renderer/data/useStudio';

describe('Head 보고 검토 예약 정리', () => {
  it.each([
    ['TASK-565 보고 확인해', 'TASK-565'],
    ['TASK-565 보고 확인해\n[사전검증 통과]', 'TASK-565'],
    ['TASK-552-R1 보고 확인해', 'TASK-552-R1'],
    ['TASK-552-H2 보고 확인해', 'TASK-552-H2'],
    ['TASK-565 수정해줘', null],
    ['보고 확인해줘', null],
    ['TASK-565 보고 확인해줘', null],
    ['TASK-565\n보고 확인해', null],
  ])('첫 줄에서 %s의 작업 ID를 판별한다', (text, expected) => {
    expect(studio.extractReviewRequestTaskId(text)).toBe(expected);
  });

  it('종결 작업의 검토 요청만 제거하고 나머지 순서를 보존한다', () => {
    const queue = [
      'TASK-565 보고 확인해',
      'TASK-552-R1 보고 확인해',
      'TASK-566 보고 확인해\n[사전검증 통과]',
      'TASK-571 보고 확인해',
      'TASK-565 수정해줘',
    ].map((text, index) => ({ id: String(index), text, attachments: [], createdAt: '' }));
    const closed = new Set(['TASK-565', 'TASK-552-R1', 'TASK-566']);
    expect(studio.pruneClosedReviewQueuedMessages(queue, closed)).toEqual(queue.slice(3));
    expect(studio.pruneClosedReviewQueuedMessages(queue, new Set())).toBe(queue);
  });

  it('자동 예약만 정리할 때 같은 문구의 사용자 예약을 보존한다', () => {
    const manual = { id: 'q-user-1', text: 'TASK-565 보고 확인해', attachments: [], createdAt: '' };
    const automatic = { ...manual, id: 'review-TASK-565-codex' };
    expect(studio.pruneClosedReviewQueuedMessages([automatic, manual], new Set(['TASK-565']), true)).toEqual([manual]);
  });

  it('상태 이벤트의 종결 분기가 Head 예약 상태를 갱신하고 큐 동기화를 사용한다', () => {
    const source = readFileSync(new URL('../../src/renderer/data/useStudio.ts', import.meta.url), 'utf8');
    const listener = source.split("ipc.on('hub:event', (ev) => {")[1]?.split("ev.type === 'hub.warning'")[0];
    expect(listener).toContain("ev.type === 'status.changed' && CLOSED_REVIEW_STATUSES.has(ev.to)");
    expect(listener).toMatch(/setQueuedMessages\([\s\S]*?pruneClosedReviewQueuedMessages/);
    expect(source).toContain("ipc.invoke('chat:queued-sync'");
  });
});
