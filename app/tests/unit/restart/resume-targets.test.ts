/**
 * TASK-234 REQ-2·4: 사이드카와 재시작 점검을 합치고 Head 인계 본문을 만든다.
 */
import { describe, expect, it } from 'vitest';
import { combineRestartHandover, formatResumeHandover, mergeResumeTargets } from '../../../src/main/restart/resume-targets';
import { formatRestartCheck } from '../../../src/main/restart/report';
import { sidecarFromBodies } from '../../../src/main/shutdown/resume-sidecar';
import type { BodySuspendRecord } from '../../../src/main/shutdown/types';

const body = (over: Partial<BodySuspendRecord> = {}): BodySuspendRecord => ({
  sessionKey: 's1', dept: 'UI·프론트엔드 개발팀', ai: 'deepseek', taskId: 'TASK-220',
  position: '턴 진행 중', result: 'suspended', error: null, source: 'dispatch-ledger', reason: 'dispatch-ledger', ...over,
});

describe('mergeResumeTargets', () => {
  it('사이드카와 점검 결과를 작업 ID로 합치고 완료·취소·대체됨은 뺀다', () => {
    const sidecar = sidecarFromBodies({
      runId: 'run-1', writtenAt: '2026-12-18T10:00:00.000Z', shutdownKind: 'forced',
      bodies: [body(), body({ sessionKey: 's2', taskId: 'TASK-109', ai: 'claude', dept: '코어' })],
    });
    const targets = mergeResumeTargets({
      sidecar,
      scan: [
        { type: 'unfinishedReport', status: 'delivered-no-progress', taskId: 'TASK-220' },
        { type: 'unfinishedReport', status: 'delivered-no-progress', taskId: 'TASK-231' },
        { type: 'unassignedTask', status: 'no-attempt', taskId: 'TASK-010' },
      ],
      tasks: [{ id: 'TASK-231', ai: 'claude', parsed: true }],
      statusRows: [
        { id: 'TASK-220', state: '발행됨' },
        { id: 'TASK-109', state: '검수완료' },
        { id: 'TASK-231', state: '발행됨' },
      ],
      reports: new Map([['TASK-220', 'ABSENT'], ['TASK-109', 'COMPLETE'], ['TASK-231', 'ABSENT']]),
    });
    expect(targets.map(row => row.taskId)).toEqual(['TASK-220', 'TASK-231']);
    expect(targets[0]).toMatchObject({ ai: 'deepseek', dept: 'UI·프론트엔드 개발팀', position: '턴 진행 중' });
    expect(targets[1]).toMatchObject({ ai: 'claude', position: '보고 없음' });
  });

  it('사이드카가 없거나 손상(null)이면 점검 결과만 쓰고, 없으면 빈 목록이다', () => {
    expect(mergeResumeTargets({
      sidecar: null, scan: [], statusRows: [], reports: new Map(),
    })).toEqual([]);
    const targets = mergeResumeTargets({
      sidecar: null,
      scan: [{ type: 'interruptedTurn', status: 'BUSY', taskId: 'TASK-220', role: 'role-5' }],
      tasks: [{ id: 'TASK-220', ai: 'deepseek', parsed: true }],
      statusRows: [{ id: 'TASK-220', state: '발행됨' }],
      reports: new Map(),
    });
    expect(targets).toEqual([{ taskId: 'TASK-220', ai: 'deepseek', dept: '알 수 없음', position: '턴 진행 중', source: 'BUSY' }]);
  });
});

describe('formatResumeHandover', () => {
  it('재개 목록과 실제 작업 ID가 든 마커 한 줄을 넣고 자동 재개하지 않는다고 적는다', () => {
    const text = formatResumeHandover([
      { taskId: 'TASK-220', ai: 'deepseek', dept: 'UI·프론트엔드 개발팀', position: '턴 진행 중', source: 'dispatch-ledger' },
      { taskId: 'TASK-231', ai: 'claude', dept: '코어', position: '보고 없음', source: 'delivered-no-progress' },
    ]);
    expect(text).toContain('<!-- RESUME-TASKS: TASK-220, TASK-231 -->');
    expect(text).toContain('앱이 자동으로 재개하지 않습니다');
    expect(text).toContain('- TASK-220 · deepseek · UI·프론트엔드 개발팀 · 중단 위치 턴 진행 중');
    expect(formatResumeHandover([])).toBeNull();
  });

  it('점검 본문과 합치면 origin handover용 단일 보고서가 되고 빈 입력이면 null이다', () => {
    const resume = formatResumeHandover([{ taskId: 'TASK-220', ai: 'deepseek', dept: 'UI', position: '턴 진행 중', source: 'session' }]);
    const scan = formatRestartCheck([{ type: 'unfinishedReport', status: 'delivered-no-progress', taskId: 'TASK-220' }]);
    const combined = combineRestartHandover(resume, scan);
    expect(combined?.text).toContain('## 재개 대상 작업');
    expect(combined?.text).toContain('## 앱 시작 점검 보고');
    expect(combined?.id).toHaveLength(64);
    expect(combineRestartHandover(null, null)).toBeNull();
  });
});
