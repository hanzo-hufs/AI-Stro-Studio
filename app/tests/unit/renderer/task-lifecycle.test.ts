import { describe, expect, it } from 'vitest';
import type { ReportState } from '../../../contracts/hub-events';
import type { TurnOrigin } from '../../../contracts/protocol-engine';
import { isDispatchInProgressMessage } from '../../../src/renderer/components/shell/DispatchConfirmCard';
import {
  deriveTaskLifecycle,
  taskLifecycleChip,
  taskStartIds,
  type TaskLifecycleInput,
} from '../../../src/renderer/logic/task-lifecycle';

const message = (origin: TurnOrigin, text: string) => ({ origin, text });

function lifecycle(overrides: Partial<TaskLifecycleInput> = {}) {
  return deriveTaskLifecycle({
    timelines: {},
    reports: {},
    headReviewQueuedTaskIds: [],
    headQueueMessages: [],
    headSessionKey: 'role-0',
    now: 100_000,
    ...overrides,
  });
}

describe('지시서 작업 생애주기 판정', () => {
  it('세 가지 트리거 문구, 보완 ID, 우회 배정 접미사를 찾고 세션별 최신 작업을 추적한다', () => {
    expect(taskStartIds('TASK-001 진행해 / TASK-002 시작해 (우회 배정: Copilot) / TASK-003-R1 수행해 / TASK-004-H2 진행해')).toEqual([
      'TASK-001',
      'TASK-002',
      'TASK-003-R1',
      'TASK-004-H2',
    ]);

    const result = lifecycle({
      timelines: {
        'role-1': [
          message('user', 'TASK-001 진행해'),
          message('chain', 'TASK-049-R1 시작해 (우회 배정: codex)'),
          message('handover', 'TASK-088 수행해'),
        ],
      },
    });
    expect(result.bySession['role-1']).toEqual({ phase: 'working', taskId: 'TASK-049-R1' });
    expect(result.startedTaskIds).toEqual(['TASK-001', 'TASK-049-R1']);
  });

  it('완료 뒤 30초 전은 작업 중, 30초 경과 후에는 Head 전달 대기, 적재 증거 후에는 idle이다', () => {
    const reports = { 'TASK-049': { state: 'COMPLETE' as ReportState, observedAt: 50_000 } };
    const timelines = { 'role-1': [message('user', 'TASK-049 진행해')] };
    expect(lifecycle({ reports, timelines, now: 79_999 }).bySession['role-1']).toEqual({ phase: 'working', taskId: 'TASK-049' });
    expect(lifecycle({ reports, timelines, now: 80_000 }).bySession['role-1']).toEqual({ phase: 'report-done-awaiting-head', taskId: 'TASK-049' });
    expect(lifecycle({
      reports,
      timelines,
      headReviewQueuedTaskIds: ['TASK-049'],
      now: 90_000,
    }).bySession['role-1']).toEqual({ phase: 'idle', taskId: 'TASK-049' });
  });

  it('Head 예약 문구와 Head 타임라인 전송도 적재 증거로 인정하고 MALFORMED는 경고 상태다', () => {
    const reports = { 'TASK-049': { state: 'COMPLETE' as ReportState, observedAt: 10_000 } };
    const timelines = {
      'role-0': [message('chain', 'TASK-049 보고 확인해')],
      'role-1': [message('user', 'TASK-049 수행해')],
    };
    expect(lifecycle({ reports, timelines, headSessionKey: 'role-0', now: 50_000 }).bySession['role-1']?.phase).toBe('idle');
    expect(lifecycle({
      reports,
      timelines: { 'role-1': [message('user', 'TASK-049 시작해')] },
      headQueueMessages: ['TASK-049 보고 확인해'],
      now: 50_000,
    }).bySession['role-1']?.phase).toBe('idle');
    expect(lifecycle({
      reports: { 'TASK-049': { state: 'MALFORMED', observedAt: 10_000 } },
      timelines: { 'role-1': [message('user', 'TASK-049 시작해')] },
    }).bySession['role-1']).toEqual({ phase: 'report-malformed', taskId: 'TASK-049' });
  });

  it('같은 입력은 재계산해도 같은 결과이며 배정 중 응답은 오류가 아닌 진행 안내로 분류한다', () => {
    const input: TaskLifecycleInput = {
      timelines: { 'role-1': [message('user', 'TASK-049 진행해')] },
      reports: {},
      headReviewQueuedTaskIds: [],
      headQueueMessages: [],
      headSessionKey: 'role-0',
      now: 100_000,
    };
    expect(lifecycle(input)).toEqual(lifecycle(input));
    expect(isDispatchInProgressMessage('이 역할에 대한 작업 배정이 진행 중입니다.')).toBe(true);
    expect(isDispatchInProgressMessage('대상 세션을 찾지 못해 배정에 실패했습니다.')).toBe(false);
  });
});

describe('SCORE 띠 작업 표시', () => {
  const task = { phase: 'working' as const, taskId: 'TASK-049' };
  const fallback = { label: '입력 대기', tone: 'done' as const };

  it('일반 대기/시작 상태를 작업 중으로 고정하고 예외 상태는 함께 표시한다', () => {
    expect(taskLifecycleChip(task, 'IDLE_PROMPT', fallback)).toEqual({ label: '작업 중 · TASK-049', tone: 'run' });
    expect(taskLifecycleChip(task, 'STARTING', null)).toEqual({ label: '작업 중 · TASK-049', tone: 'run' });
    expect(taskLifecycleChip(task, 'AWAITING_USER_TUI', { label: '사용자 응답 필요', tone: 'warn' })).toEqual({
      label: 'TASK-049 · 사용자 응답 필요',
      tone: 'warn',
    });
    expect(taskLifecycleChip(task, 'SWITCHING_MODEL', { label: '모델 전환 중', tone: 'accent' })?.label).toBe('TASK-049 · 모델 전환 중');
    expect(taskLifecycleChip(task, 'PAUSED', { label: '일시 정지', tone: 'muted' })?.label).toBe('TASK-049 · 일시 정지');
    expect(taskLifecycleChip(task, 'EXITED', { label: '종료됨', tone: 'err' })?.label).toBe('TASK-049 · 종료됨');
  });

  it('Head 전달 대기·형식 오류는 경고 톤이고 idle은 기존 표기로 복귀한다', () => {
    expect(taskLifecycleChip({ phase: 'report-done-awaiting-head', taskId: 'TASK-049' }, 'IDLE_PROMPT', fallback)).toEqual({
      label: '보고 완료 · Head 전달 대기',
      tone: 'warn',
    });
    expect(taskLifecycleChip({ phase: 'report-malformed', taskId: 'TASK-049' }, 'IDLE_PROMPT', fallback)).toEqual({
      label: '보고서 형식 오류',
      tone: 'warn',
    });
    expect(taskLifecycleChip({ phase: 'idle', taskId: 'TASK-049' }, 'IDLE_PROMPT', fallback)).toBeNull();
  });
});
