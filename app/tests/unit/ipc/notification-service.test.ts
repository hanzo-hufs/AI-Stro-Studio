import { describe, expect, it, vi } from 'vitest';
import { createNotificationService } from '../../../src/main/ipc/notification-service';

vi.mock('electron', () => ({ Notification: undefined }));

const enabled = { onApproval: true, onReportComplete: true, onQuotaAlert: true };

describe('데스크톱 알림 서비스', () => {
  it('각 전역 토글을 이벤트마다 조회한다', async () => {
    const flags = { onApproval: false, onReportComplete: false, onQuotaAlert: false };
    const show = vi.fn();
    const service = createNotificationService({ settings: async () => flags, show });

    await service.notifyApproval('개발 프로젝트', '리뷰', '본문');
    await service.notifyReportComplete('개발 프로젝트', 'TASK-035', 'Claude');
    await service.notifyQuotaAlert('codex', 'overheated', 10);
    expect(show).not.toHaveBeenCalled();

    flags.onApproval = true;
    await service.notifyApproval('개발 프로젝트', '리뷰', '본문');
    expect(show).toHaveBeenCalledExactlyOnceWith('AI-Stro 승인 대기', '[개발 프로젝트] 리뷰 — 승인 요청 대기 중');

    flags.onReportComplete = true;
    await service.notifyReportComplete('개발 프로젝트', 'TASK-035', 'Claude');
    expect(show).toHaveBeenNthCalledWith(2, 'AI-Stro 보고서 완료', '[개발 프로젝트] TASK-035 완료 보고서 도착');

    flags.onQuotaAlert = true;
    await service.notifyQuotaAlert('codex', 'overheated', 10);
    expect(show).toHaveBeenCalledTimes(2);
    await service.notifyQuotaAlert('codex', 'exhausted', 0);
    expect(show).toHaveBeenNthCalledWith(3, 'AI-Stro 한도 경보', 'Codex — 방전 (잔여 0%)');
  });

  it('CLI별 악화와 같은 단계의 쿨다운을 기억한다', async () => {
    let clock = 0;
    const show = vi.fn();
    const service = createNotificationService({ settings: async () => enabled, show, now: () => clock });

    await service.notifyQuotaAlert('codex', 'tired', 22);
    expect(show).not.toHaveBeenCalled();
    await Promise.all([
      service.notifyQuotaAlert('codex', 'overheated', 14),
      service.notifyQuotaAlert('codex', 'overheated', 11),
    ]);
    expect(show).toHaveBeenCalledExactlyOnceWith('AI-Stro 한도 경보', 'Codex — 고열 (잔여 14%)');
    await service.notifyQuotaAlert('copilot', 'overheated', 10);
    await service.notifyQuotaAlert('codex', 'exhausted', 0);
    expect(show).toHaveBeenCalledTimes(3);

    await service.notifyQuotaAlert('codex', 'overheated', 10);
    await service.notifyQuotaAlert('codex', 'fresh', 100);
    await service.notifyQuotaAlert('codex', 'overheated', 10);
    expect(show).toHaveBeenCalledTimes(3);

    clock += 5 * 60_000;
    await service.notifyQuotaAlert('codex', 'overheated', 5);
    expect(show).toHaveBeenCalledTimes(3);
    await service.notifyQuotaAlert('codex', 'fresh', 100);
    await service.notifyQuotaAlert('codex', 'overheated', 12);
    expect(show).toHaveBeenNthCalledWith(4, 'AI-Stro 한도 경보', 'Codex — 고열 (잔여 12%)');
  });

  it('본문, 이메일, 계정 ID, 비밀값을 알림에 보내지 않는다', async () => {
    const show = vi.fn();
    const service = createNotificationService({ settings: async () => enabled, show });
    await service.notifyApproval('private@example.org', 'account-419063125', '비밀 대화와 sk-private-value');
    await service.notifyReportComplete('개발 프로젝트', 'TASK-035-R1', 'private@example.org');
    await service.notifyReportComplete('sk-private-value', 'account-419063125', '비밀 대화');
    expect(show.mock.calls).toEqual([
      ['AI-Stro 승인 대기', '[프로젝트] 부서 — 승인 요청 대기 중'],
      ['AI-Stro 보고서 완료', '[개발 프로젝트] TASK-035-R1 완료 보고서 도착'],
      ['AI-Stro 보고서 완료', '[프로젝트] 완료 보고서 도착'],
    ]);
  });
});
