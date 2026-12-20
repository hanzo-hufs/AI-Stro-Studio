/**
 * TASK-106 REQ-1: 부서별 활동 집계(순수 함수). 대상: app/src/main/org/activity-metrics.ts `aggregateDeptActivity`.
 * 나중에 `ActivitySummaryResponse.byDept`(HEAD_BACKLOG §5-8)가 그대로 가져다 쓸 수 있어야 하므로 입력은 활동 기록 모양만 요구한다.
 */
import { describe, expect, it } from 'vitest';
import { aggregateDeptActivity, normalizeDeptName, windowStart, type ActivityRecordLike, type RosterRoleLike } from '../../../src/main/org/activity-metrics';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ROLES: readonly RosterRoleLike[] = [
  { dept: '지휘실', rank: 'Head', cli: 'agy' },
  { dept: '코어 개발팀', rank: 'Body', cli: 'claude' },
  { dept: 'UI 개발팀', rank: 'Body', cli: 'claude' },
  { dept: 'QA팀', rank: 'Body', cli: 'codex' },
];

function rec(over: Partial<ActivityRecordLike> = {}): ActivityRecordLike {
  return { at: new Date(NOW - 60_000).toISOString(), projectId: 'p1', cli: 'claude', dept: '코어 개발팀', kind: 'turn.completed', taskId: null, inputTokens: 10, outputTokens: 5, ...over };
}
const run = (records: readonly ActivityRecordLike[], window: '7d' | 'all' = 'all', roles: readonly RosterRoleLike[] = ROLES) =>
  aggregateDeptActivity(records, { now: NOW, window, projectId: 'p1', roles });
const dept = (result: ReturnType<typeof run>, name: string) => result.depts.find((entry) => entry.dept === name);

describe('REQ-1 부서별 활동 집계', () => {
  it('빈 입력: 명단의 Body 부서는 활동 0으로 모두 나온다(유휴 부서가 보여야 개편 근거가 된다)', () => {
    const result = run([]);
    expect(result.depts.map((entry) => entry.dept).sort()).toEqual(['QA팀', 'UI 개발팀', '코어 개발팀']);
    for (const entry of result.depts) {
      expect(entry).toMatchObject({ events: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, turns: 0, reports: 0, tasksIssued: 0, approvals: 0, tokenSharePct: null, eventSharePct: null, inRoster: true });
    }
    expect(result.head).toBeNull();
    expect(result.totals).toEqual({ events: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, turns: 0, reports: 0, tasksIssued: 0 });
    expect(dept(result, 'QA팀')?.clis).toEqual(['codex']);
  });

  it('종류별로 턴·보고서·지시 발행·승인과 토큰 합계를 센다', () => {
    const result = run([
      rec({ kind: 'turn.completed', inputTokens: 100, outputTokens: 40 }),
      rec({ kind: 'turn.completed', inputTokens: 1, outputTokens: 2 }),
      rec({ kind: 'report.complete', taskId: 'TASK-1', inputTokens: 0, outputTokens: 0 }),
      rec({ kind: 'task.issued', taskId: 'TASK-2', inputTokens: 0, outputTokens: 0 }),
      rec({ kind: 'task.issued', taskId: 'TASK-3', inputTokens: 0, outputTokens: 0 }),
      rec({ kind: 'approval.decided', inputTokens: 0, outputTokens: 0 }),
    ]);
    expect(dept(result, '코어 개발팀')).toMatchObject({ events: 6, turns: 2, reports: 1, tasksIssued: 2, approvals: 1, inputTokens: 101, outputTokens: 42, cachedInputTokens: 0 });
    expect(result.totals).toEqual({ events: 6, inputTokens: 101, outputTokens: 42, cachedInputTokens: 0, turns: 2, reports: 1, tasksIssued: 2 });
  });

  it('프로젝트 합계 대비 비중(%): 토큰 기준과 건수 기준, 소수 첫째 자리', () => {
    const result = run([
      rec({ dept: '코어 개발팀', inputTokens: 20, outputTokens: 10 }),
      rec({ dept: 'UI 개발팀', cli: 'claude', inputTokens: 5, outputTokens: 5 }),
      rec({ dept: 'UI 개발팀', cli: 'claude', inputTokens: 0, outputTokens: 0, kind: 'report.complete' }),
      rec({ dept: 'QA팀', cli: 'codex', inputTokens: 0, outputTokens: 0, kind: 'approval.decided' }),
    ]);
    expect(dept(result, '코어 개발팀')).toMatchObject({ tokenSharePct: 75, eventSharePct: 25 });
    expect(dept(result, 'UI 개발팀')).toMatchObject({ tokenSharePct: 25, eventSharePct: 50 });
    expect(dept(result, 'QA팀')).toMatchObject({ tokenSharePct: 0, eventSharePct: 25 });
    const odd = run([rec({ inputTokens: 1, outputTokens: 0 }), rec({ dept: 'UI 개발팀', inputTokens: 2, outputTokens: 0 })]);
    expect(dept(odd, '코어 개발팀')?.tokenSharePct).toBe(33.3);
    expect(dept(odd, 'UI 개발팀')?.tokenSharePct).toBe(66.7);
  });

  it('토큰을 알려 주지 않는 AI(토큰 0)만 있으면 토큰 비중은 null, 건수 비중만 나온다(추측하지 않는다)', () => {
    const result = run([rec({ cli: 'agy', dept: 'UI 개발팀', inputTokens: 0, outputTokens: 0 }), rec({ cli: 'agy', dept: 'UI 개발팀', inputTokens: 0, outputTokens: 0 })]);
    expect(dept(result, 'UI 개발팀')).toMatchObject({ events: 2, tokenSharePct: null, eventSharePct: 100 });
  });

  it('Head 부서의 기록은 부서 합산에서 분리해 head로 낸다(프로젝트 합계에는 포함)', () => {
    const result = run([rec({ dept: '지휘실', cli: 'agy', inputTokens: 30, outputTokens: 10 }), rec({ inputTokens: 20, outputTokens: 20 })]);
    expect(result.depts.map((entry) => entry.dept)).not.toContain('지휘실');
    expect(result.head).toMatchObject({ dept: '지휘실', events: 1, inputTokens: 30, outputTokens: 10, tokenSharePct: 50 });
    expect(result.totals.events).toBe(2);
  });

  it('명단에 없는 부서(이름이 바뀌었거나 삭제된 부서의 옛 기록)는 inRoster false로 따로 나온다', () => {
    const result = run([rec({ dept: '옛 부서', cli: 'codex' })]);
    expect(dept(result, '옛 부서')).toMatchObject({ inRoster: false, events: 1, clis: ['codex'] });
  });

  it('dept가 빈 문자열이면 이름 없음(null)으로 묶는다', () => {
    const result = run([rec({ dept: '' }), rec({ dept: '   ' })]);
    const unnamed = result.depts.find((entry) => entry.dept === null);
    expect(unnamed).toMatchObject({ events: 2, inRoster: false });
  });

  it('이름은 앞뒤 공백·연속 공백·대소문자를 같게 보고 한 부서로 합친다(표시는 명단 이름)', () => {
    const result = run([rec({ dept: ' 코어   개발팀 ' }), rec({ dept: 'ui 개발팀' }), rec({ dept: 'UI 개발팀' })]);
    expect(dept(result, '코어 개발팀')?.events).toBe(1);
    expect(dept(result, 'UI 개발팀')?.events).toBe(2);
    expect(normalizeDeptName('  A   b ')).toBe('a b');
  });

  it('출력용 부서 이름은 제어·방향·서식 문자를 지우고 60자로 제한한다(Head가 읽는 파일로 지시문이 새지 않게)', () => {
    const noisy = `UI‮​ 개발팀\u0007${'가'.repeat(100)}`;
    const result = run([rec({ dept: noisy, cli: 'codex' })], 'all', [...ROLES, { dept: `지휘‮실2\u0007`, rank: 'Head', cli: 'agy' }]);
    const stray = result.depts.find((entry) => entry.inRoster === false);
    expect(stray?.dept).toBeTruthy();
    expect(stray!.dept!.length).toBeLessThanOrEqual(60);
    expect(stray!.dept).not.toMatch(/[‮​\u0007]/);
    expect(stray!.dept!.startsWith('UI 개발팀')).toBe(true);
    const named = run([rec({ dept: '코어 개발팀' })], 'all', [{ dept: `지휘‮실`, rank: 'Head', cli: 'agy' }, { dept: `코어​ 개발팀`, rank: 'Body', cli: 'claude' }]);
    expect(named.depts).toHaveLength(1);
    expect(named.depts[0]).toMatchObject({ dept: '코어 개발팀', events: 1, inRoster: true });
  });

  it('눈에 보이지 않는 채움·변형 선택 문자와 공백류 제어 문자(`\\v`·`\\f`)도 정리한다', () => {
    const hidden = `Q️ㅤ⠀͏A\u000B팀\u000C이름\u{E0100}`;
    const result = run([rec({ dept: hidden })], 'all', []);
    expect(result.depts[0]?.dept).toBe('QA 팀 이름');
    expect(run([rec({ dept: 'qa 팀 이름' })], 'all', [{ dept: hidden, rank: 'Body', cli: 'claude' }]).depts).toHaveLength(1);
  });

  it('창 경계: 7일 전 정각은 포함, 1ms 이전은 제외, 전체는 모두 포함', () => {
    const edge = new Date(NOW - 7 * DAY).toISOString();
    const before = new Date(NOW - 7 * DAY - 1).toISOString();
    const recent = [rec({ at: edge }), rec({ at: before }), rec({ at: new Date(NOW - 30 * DAY).toISOString() })];
    expect(dept(run(recent, '7d'), '코어 개발팀')?.events).toBe(1);
    expect(dept(run(recent, 'all'), '코어 개발팀')?.events).toBe(3);
    expect(run(recent, '7d').since).toBe(edge);
    expect(run(recent, 'all').since).toBeNull();
    expect(windowStart(NOW, '7d')).toBe(NOW - 7 * DAY);
    expect(windowStart(NOW, 'all')).toBeNull();
  });

  it('다른 프로젝트·날짜를 읽을 수 없는 기록은 제외한다', () => {
    const result = run([rec({ projectId: 'other' }), rec({ at: 'not-a-date' }), rec()]);
    expect(dept(result, '코어 개발팀')?.events).toBe(1);
  });

  it('입력 배열과 기록을 바꾸지 않는다', () => {
    const records = Object.freeze([Object.freeze(rec()), Object.freeze(rec({ dept: 'QA팀', cli: 'codex' }))]);
    const roles = Object.freeze(ROLES.map((role) => Object.freeze({ ...role })));
    expect(() => aggregateDeptActivity(records, { now: NOW, window: 'all', projectId: 'p1', roles })).not.toThrow();
  });

  it('토큰이 많은 부서가 앞에 오고 같으면 건수·이름 순이다', () => {
    const result = run([rec({ dept: 'QA팀', cli: 'codex', inputTokens: 500, outputTokens: 0 }), rec({ dept: 'UI 개발팀', inputTokens: 100, outputTokens: 0 }), rec({ dept: '코어 개발팀', inputTokens: 100, outputTokens: 0 })]);
    expect(result.depts.map((entry) => entry.dept)).toEqual(['QA팀', 'UI 개발팀', '코어 개발팀']);
  });

  it('cachedInputTokens는 입력·출력과 따로 합산하고 tokenSharePct는 비캐시(input+output)만 본다', () => {
    const result = run([
      rec({ dept: '코어 개발팀', inputTokens: 20, outputTokens: 10, cachedInputTokens: 80 }),
      rec({ dept: 'UI 개발팀', inputTokens: 5, outputTokens: 5, cachedInputTokens: 40 }),
      rec({ dept: '지휘실', cli: 'agy', inputTokens: 4, outputTokens: 1, cachedInputTokens: 9 }),
      rec({ kind: 'report.complete', taskId: 'TASK-9', inputTokens: 0, outputTokens: 0 }),
    ]);
    expect(dept(result, '코어 개발팀')).toMatchObject({ inputTokens: 20, outputTokens: 10, cachedInputTokens: 80, tokenSharePct: 66.7 });
    expect(dept(result, 'UI 개발팀')).toMatchObject({ inputTokens: 5, outputTokens: 5, cachedInputTokens: 40, tokenSharePct: 22.2 });
    expect(result.head).toMatchObject({ inputTokens: 4, outputTokens: 1, cachedInputTokens: 9 });
    expect(result.totals).toEqual({ events: 4, inputTokens: 29, outputTokens: 16, cachedInputTokens: 129, turns: 3, reports: 1, tasksIssued: 0 });
  });
});
