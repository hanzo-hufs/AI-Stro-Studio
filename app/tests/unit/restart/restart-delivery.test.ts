import { expect, it, vi } from 'vitest';
import { createRestartCheckDelivery } from '../../../src/main/restart/delivery';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';

it('Head가 없거나 소진된 동안 대기하고 복구 뒤 같은 보고서를 한 번만 보낸다', async () => {
  vi.useFakeTimers();
  const send = vi.fn<Parameters<typeof createRestartCheckDelivery>[0]['send']>().mockResolvedValue('blocked');
  const onSent = vi.fn();
  const delivery = createRestartCheckDelivery({ send, onSent });
  const report = { id: 'scan-1', text: '점검 보고', count: 2 };
  try {
    delivery.queue('p', null);
    expect(send).not.toHaveBeenCalled();
    delivery.queue('p', report);
    await vi.advanceTimersByTimeAsync(0);
    expect(onSent).not.toHaveBeenCalled();
    send.mockResolvedValueOnce('rejected').mockResolvedValue('accepted');
    delivery.retryPending();
    delivery.pump('p');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(onSent).toHaveBeenCalledExactlyOnceWith(2);
    delivery.queue('p', report);
    delivery.retryPending();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(3);
  } finally { delivery.close(); vi.useRealTimers(); }
});

it('재시작 감사에는 분류와 정수만 남긴다', () => {
  const secret = 'C:\\private\\document.txt';
  expect(sanitizeAuditRecord({ kind: 'restart', action: 'restart-detected', classification: 'unclean', downtimeMs: 21,
    sessionId: 'private', approvalId: 'past-case', detail: secret,
  })).toEqual({ kind: 'restart', action: 'restart-detected', classification: 'unclean', downtimeMs: 21 });
  expect(sanitizeAuditRecord({ kind: 'restart', action: 'restart-detected', classification: secret })).toBeNull();
  expect(sanitizeAuditRecord({ kind: 'restart', action: 'restart-scan', interruptedTurn: 2, parserRejected: 1,
    itemCount: 3, role: secret, stalledQueue: secret, contextLost: -1, revDrift: 0,
  })).toEqual({ kind: 'restart', action: 'restart-scan', interruptedTurn: 2, parserRejected: 1, itemCount: 3, revDrift: 0 });
  expect(sanitizeAuditRecord({ kind: 'restart', action: 'restart-check-sent', itemCount: 3, revDrift: 1, detail: secret }))
    .toEqual({ kind: 'restart', action: 'restart-check-sent', itemCount: 3 });
});
