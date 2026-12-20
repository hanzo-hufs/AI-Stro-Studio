import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReportReminder, REPORT_REMINDER_IDLE_MS } from '../../../src/main/ipc/report-reminder';

describe('보고서 미작성 재촉', () => {
  const projectId = 'project-1';
  const sessionId = 'body-1';
  const taskId = 'TASK-052';
  const delay = REPORT_REMINDER_IDLE_MS;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function begin() {
    const send = vi.fn();
    const isStopped = vi.fn(() => false);
    const isComplete = vi.fn(() => false);
    const reminder = createReportReminder({ isStopped, isIdle: () => true, isComplete, send });
    reminder.onInput(projectId, sessionId, `${taskId} 진행해`, 'chain');
    reminder.onState(sessionId, 'BUSY');
    reminder.onState(sessionId, 'IDLE_PROMPT');
    return { reminder, send, isStopped, isComplete };
  }

  it('연속 유휴 시간 10분을 채운 후 한 번만 보낸다', () => {
    const { reminder, send } = begin();
    vi.advanceTimersByTime(delay - 1);
    reminder.onState(sessionId, 'BUSY');
    vi.advanceTimersByTime(delay);
    expect(send).not.toHaveBeenCalled();

    reminder.onState(sessionId, 'IDLE_PROMPT');
    vi.advanceTimersByTime(delay - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledExactlyOnceWith(sessionId, 'TASK-052 보고서 작성을 마무리해 주세요. 완료 마커까지 기록되어야 Head에게 전달됩니다.');
    reminder.onInput(projectId, sessionId, `${taskId} 시작해`, 'user');
    reminder.onState(sessionId, 'IDLE_PROMPT');
    vi.advanceTimersByTime(delay * 2);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('보고 완료 이벤트를 받으면 대기 타이머를 제거한다', () => {
    const { reminder, send } = begin();
    reminder.complete(projectId, taskId);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(delay);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['완료 상태', 'E-STOP', '사용자 입력', '종료'])('%s에서 재촉하지 않는다', condition => {
    const { reminder, send, isStopped, isComplete } = begin();
    vi.advanceTimersByTime(delay / 2);
    if (condition === '완료 상태') isComplete.mockReturnValue(true);
    if (condition === 'E-STOP') isStopped.mockReturnValue(true);
    if (condition === '사용자 입력') reminder.onInput(projectId, sessionId, '잠시 멈춰 주세요', 'user');
    if (condition === '종료') reminder.onState(sessionId, 'EXITED');
    vi.advanceTimersByTime(delay);
    expect(send).not.toHaveBeenCalled();
  });
});
