/**
 * TASK-234 REQ-3·4: Head 어시스턴트 마커만 허용 목록의 작업 ID를 1회 배정한다.
 */
import { describe, expect, it } from 'vitest';
import {
  collectResumeDispatchJobs, isResumeBusyOutcome, planResumeBody, resumeCliId,
  RESUME_RETRY_DELAYS_MS, runResumeDispatchSubmissions, type ResumeDispatchJob,
} from '../../../src/main/chat/resume-dispatch';
import { evaluateResumeMarker, parseResumeTasksMarker } from '../../../src/main/chat/resume-marker';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import type { ResumeTarget } from '../../../src/main/restart/resume-targets';

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-3-flash', effort: '' },
  { rank: 'Body', dept: '코어 개발팀', cli: 'claude', model: 'sonnet 4.5', effort: 'high' },
  { rank: 'Body', dept: 'UI·프론트엔드 개발팀', cli: 'deepseek', model: 'deepseek-chat', effort: '' },
];

const target = (over: Partial<ResumeTarget> = {}): ResumeTarget => ({
  taskId: 'TASK-220', ai: 'deepseek', dept: 'UI·프론트엔드 개발팀', position: '턴 진행 중', source: 'dispatch-ledger', ...over,
});

describe('parseResumeTasksMarker', () => {
  it('쉼표 목록과 형식 오류 토큰을 가른다', () => {
    expect(parseResumeTasksMarker('ok <!-- RESUME-TASKS: TASK-220, TASK-231 --> end')).toEqual({
      ids: ['TASK-220', 'TASK-231'], malformed: [],
    });
    expect(parseResumeTasksMarker('<!-- RESUME-TASKS: TASK-220, 220, TASK-220-R1 -->').ids).toEqual(['TASK-220', 'TASK-220-R1']);
    expect(parseResumeTasksMarker('<!-- RESUME-TASKS: 220, TASK- -->').malformed.length).toBeGreaterThan(0);
    expect(parseResumeTasksMarker('RESUME-TASKS: TASK-220').ids).toEqual([]);
  });
});

describe('evaluateResumeMarker', () => {
  const allowed = new Set(['TASK-220', 'TASK-231']);
  it('Body·도구·사용자 출처의 마커는 무시한다', () => {
    for (const source of ['body-assistant', 'tool', 'user'] as const) {
      expect(evaluateResumeMarker({
        source, text: '<!-- RESUME-TASKS: TASK-220 -->', allowed, already: new Set(), closed: new Set(),
      })).toEqual([{ taskId: 'TASK-220', ok: false, reason: 'ignored-source' }]);
    }
  });

  it('목록 밖·닫힘·중복·형식 오류는 거부하고 Head 허용 목록만 통과한다', () => {
    expect(evaluateResumeMarker({
      source: 'head-assistant',
      text: '<!-- RESUME-TASKS: TASK-220, TASK-999, TASK-109, not-id -->',
      allowed, already: new Set(['TASK-231']), closed: new Set(['TASK-109']),
    })).toEqual([
      { taskId: 'not-id', ok: false, reason: 'malformed' },
      { taskId: 'TASK-220', ok: true, reason: 'ok' },
      { taskId: 'TASK-999', ok: false, reason: 'not-in-list' },
      { taskId: 'TASK-109', ok: false, reason: 'not-in-list' },
    ]);
    expect(evaluateResumeMarker({
      source: 'head-assistant', text: '<!-- RESUME-TASKS: TASK-220 -->', allowed, already: new Set(['TASK-220']), closed: new Set(),
    })).toEqual([{ taskId: 'TASK-220', ok: false, reason: 'duplicate' }]);
    expect(evaluateResumeMarker({
      source: 'head-assistant', text: '<!-- RESUME-TASKS: TASK-220 -->', allowed, already: new Set(), closed: new Set(['TASK-220']),
    })).toEqual([{ taskId: 'TASK-220', ok: false, reason: 'closed' }]);
  });
});

describe('collectResumeDispatchJobs', () => {
  it('TASK-220 시나리오: Head 마커 → DeepSeek Body 기존 배정 대상', () => {
    const audits: { action: string; taskId: string; reasons: string }[] = [];
    const already = new Set<string>();
    const jobs = collectResumeDispatchJobs({
      rank: 'Head',
      projectId: 'p1',
      text: '재개합니다.\n<!-- RESUME-TASKS: TASK-220 -->',
      allowed: new Map([['TASK-220', target()]]),
      already,
      closed: new Set(),
      roles: ROLES,
      audit: row => audits.push(row),
    });
    expect(jobs).toEqual([expect.objectContaining({ projectId: 'p1', taskId: 'TASK-220', roleKey: 'role-2', cli: 'deepseek' })]);
    expect(already.has('TASK-220')).toBe(true);
    expect(audits).toEqual([]);
    const again = collectResumeDispatchJobs({
      rank: 'Head', projectId: 'p1', text: '<!-- RESUME-TASKS: TASK-220 -->',
      allowed: new Map([['TASK-220', target()]]), already, closed: new Set(), roles: ROLES,
      audit: row => audits.push(row),
    });
    expect(again).toEqual([]);
    expect(audits).toEqual([expect.objectContaining({ action: 'resume-rejected', taskId: 'TASK-220', reasons: 'duplicate' })]);
  });

  it('적대 케이스: Body 출력, 목록 밖, 닫힘, 형식 오류를 거부하고 감사한다', () => {
    const audits: string[] = [];
    const audit = (row: { action: string; taskId: string; reasons: string }): void => { audits.push(`${row.action}:${row.taskId}:${row.reasons}`); };
    expect(collectResumeDispatchJobs({
      rank: 'Body', projectId: 'p1', text: '<!-- RESUME-TASKS: TASK-220 -->',
      allowed: new Map([['TASK-220', target()]]), already: new Set(), closed: new Set(), roles: ROLES, audit,
    })).toEqual([]);
    expect(collectResumeDispatchJobs({
      rank: 'Head', projectId: 'p1', text: '<!-- RESUME-TASKS: TASK-999, TASK-220 -->',
      allowed: new Map([['TASK-220', target()]]), already: new Set(), closed: new Set(['TASK-220']), roles: ROLES, audit,
    })).toEqual([]);
    expect(collectResumeDispatchJobs({
      rank: 'Head', projectId: 'p1', text: '<!-- RESUME-TASKS: nope -->',
      allowed: new Map([['TASK-220', target()]]), already: new Set(), closed: new Set(), roles: ROLES, audit,
    })).toEqual([]);
    expect(audits).toEqual([
      'resume-rejected:TASK-220:ignored-source',
      'resume-rejected:TASK-999:not-in-list',
      'resume-rejected:TASK-220:closed',
      'resume-rejected:nope:malformed',
    ]);
  });
});

describe('runResumeDispatchSubmissions — resume-rejected 롤백·재시도', () => {
  const job: ResumeDispatchJob = {
    projectId: 'p1', taskId: 'TASK-220', roleKey: 'role-2', cli: 'deepseek',
    selection: { model: 'deepseek-chat', effort: null },
  };

  it('BUSY면 3초·8초 뒤 최대 2회 재시도하고 성공하면 already를 유지한다', async () => {
    const already = new Set(['TASK-220']);
    const outcomes = ['busy', 'busy', 'ok'];
    const slept: number[] = [];
    const attempts: string[] = [];
    let failures = 0;
    await runResumeDispatchSubmissions({
      jobs: [job],
      already,
      submit: async () => ({ ok: outcomes[attempts.length] === 'ok', outcome: outcomes[attempts.length] ?? 'rejected' }),
      sleep: async ms => { slept.push(ms); },
      onAttempt: (_job, attempt) => { attempts.push(attempt.outcome); },
      onFinalFailure: () => { failures += 1; },
    });
    expect(attempts).toEqual(['busy', 'busy', 'ok']);
    expect(slept).toEqual([3_000, 8_000]);
    expect(RESUME_RETRY_DELAYS_MS).toEqual([3_000, 8_000]);
    expect(already.has('TASK-220')).toBe(true);
    expect(failures).toBe(0);
  });

  it('거절·예외면 already에서 빼고 최종 실패 콜백을 부른다', async () => {
    const already = new Set(['TASK-220', 'TASK-221']);
    const notices: string[] = [];
    await runResumeDispatchSubmissions({
      jobs: [job],
      already,
      submit: async () => ({ ok: false, outcome: 'rejected' }),
      sleep: async () => { throw new Error('should-not-sleep'); },
      onAttempt: () => undefined,
      onFinalFailure: (failed, outcome) => { notices.push(`${failed.taskId}:${outcome}`); },
    });
    expect(already.has('TASK-220')).toBe(false);
    expect(already.has('TASK-221')).toBe(true);
    expect(notices).toEqual(['TASK-220:rejected']);

    const again = new Set(['TASK-220']);
    await runResumeDispatchSubmissions({
      jobs: [job],
      already: again,
      submit: async () => { throw new Error('boom'); },
      sleep: async () => undefined,
      onAttempt: () => undefined,
      onFinalFailure: (failed, outcome) => { notices.push(`${failed.taskId}:${outcome}`); },
    });
    expect(again.has('TASK-220')).toBe(false);
    expect(notices).toEqual(['TASK-220:rejected', 'TASK-220:submit-failed']);
    expect(isResumeBusyOutcome('busy')).toBe(true);
    expect(isResumeBusyOutcome('rejected')).toBe(false);
  });
});

describe('planResumeBody', () => {
  it('gemini/agy를 같은 CLI로 보고 부서 Body를 고른다', () => {
    expect(resumeCliId('gemini')).toBe('agy');
    expect(resumeCliId('deepseek')).toBe('deepseek');
    expect(planResumeBody({ ai: 'deepseek', dept: 'UI·프론트엔드 개발팀', roles: ROLES })).toEqual(
      expect.objectContaining({ roleKey: 'role-2', cli: 'deepseek' }),
    );
    expect(planResumeBody({ ai: 'unknown', dept: 'x', roles: ROLES })).toEqual({ error: 'unknown-ai' });
  });
});
