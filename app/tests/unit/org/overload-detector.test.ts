/**
 * TASK-259 REQ-1: 반복 과부하 3중 보수 감지기.
 * 임시 폴더만 쓰고 실제 userData·ORG_DIAGNOSTICS.json은 건드리지 않는다.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RosterRoleLike } from '../../../src/main/org/activity-metrics';
import {
  DEFAULT_OVERLOAD_THRESHOLDS, MIN_FAILOVER_SWAPS, MIN_OBSERVATION_GAP_MS, MIN_REPEAT_OBSERVATIONS, MIN_SAMPLE_TASKS,
  OVERLOAD_BACKLOG, OVERLOAD_SHARE_PCT, PROPOSAL_COOLDOWN_MS, REJECTED_COOLDOWN_MS,
  applyObservation, createOverloadDetector, decideOverload, emptyOverloadState, evaluateOverload,
  formatOverloadProposalPrompt, markProposed, markRejected, overloadStatePath, pruneObservations,
  reviveOverloadState, safeOverloadProjectId, shouldPropose, shouldRecordObservation, toOverloadSnapshot,
  type OverloadHit, type OverloadObservationInput, type OverloadSnapshot, type OverloadState,
} from '../../../src/main/org/overload-detector';

const T0 = Date.parse('2026-12-19T00:00:00.000Z');
const ROLES: readonly RosterRoleLike[] = [
  { dept: '지휘실', rank: 'Head', cli: 'agy' },
  { dept: '코어 개발팀', rank: 'Body', cli: 'claude' },
  { dept: 'UI 개발팀', rank: 'Body', cli: 'deepseek' },
];

const hit = (over: Partial<OverloadHit> = {}): OverloadHit => ({
  dept: '코어 개발팀', tasksIssued: 8, sharePct: 80, backlog: 0, failoverSwaps: 0,
  reasons: ['share'], sampleTasks: 12, ...over,
});

const snapshot = (over: Partial<OverloadSnapshot> = {}): OverloadSnapshot => ({
  at: T0, projectId: 'p1', sampleTasks: 12,
  depts: [{ dept: '코어 개발팀', tasksIssued: 8, sharePct: 80, backlog: 0, failoverSwaps: 0 }],
  ...over,
});

const input = (over: Partial<OverloadObservationInput['window7d']> = {}, roles = ROLES): OverloadObservationInput => ({
  at: T0, projectId: 'p1', roles,
  window7d: {
    totals: { tasksIssued: 12 },
    depts: [
      { dept: '코어 개발팀', tasksIssued: 8 },
      { dept: 'UI 개발팀', tasksIssued: 3 },
      { dept: '지휘실', tasksIssued: 1 },
    ],
    waits: { byRole: [{ dept: '코어 개발팀', stalls: 0 }, { dept: 'UI 개발팀', stalls: 0 }] },
    quotaSwaps: { groups: [] },
    ...over,
  },
});

function withHits(state: OverloadState, count: number, dept = '코어 개발팀', gap = MIN_OBSERVATION_GAP_MS): OverloadState {
  let next = state;
  for (let index = 0; index < count; index += 1) {
    next = applyObservation(next, hit({ dept }), T0 + index * gap);
  }
  return next;
}

describe('REQ-1 순수 판정 임계치', () => {
  it('표본 9건은 기록·제안하지 않고 10건부터 관측을 남긴다', () => {
    const nine = decideOverload(emptyOverloadState('p1'), snapshot({ sampleTasks: 9, depts: [{ dept: '코어 개발팀', tasksIssued: 8, sharePct: 88.9, backlog: 0, failoverSwaps: 0 }] }));
    expect(nine).toMatchObject({ triggered: false, skipReason: 'sample' });
    expect(nine.state.observations).toHaveLength(0);
    const ten = decideOverload(emptyOverloadState('p1'), snapshot({ sampleTasks: 10, depts: [{ dept: '코어 개발팀', tasksIssued: 8, sharePct: 80, backlog: 0, failoverSwaps: 0 }] }));
    expect(ten.skipReason).toBe('repeat');
    expect(ten.state.observations).toHaveLength(1);
    expect(ten.triggered).toBe(false);
  });

  it('관측 2회는 제안하지 않고 서로 다른 시점 3회부터 트리거한다', () => {
    const one = withHits(emptyOverloadState('p1'), 1);
    const second = decideOverload(one, snapshot({ at: T0 + MIN_OBSERVATION_GAP_MS }));
    expect(second.triggered).toBe(false);
    expect(second.skipReason).toBe('repeat');
    expect(second.state.observations).toHaveLength(2);
    const third = decideOverload(second.state, snapshot({ at: T0 + 2 * MIN_OBSERVATION_GAP_MS }));
    expect(third.triggered).toBe(true);
    expect(third.observationCount).toBe(3);
    expect(third.prompt).toContain('조직 개편은 세션 재구성');
  });

  it('최소 간격보다 짧은 중복 스냅샷은 관측으로 세지 않는다', () => {
    const first = decideOverload(emptyOverloadState('p1'), snapshot({ at: T0 }));
    expect(first.state.observations).toHaveLength(1);
    const tooSoon = decideOverload(first.state, snapshot({ at: T0 + MIN_OBSERVATION_GAP_MS - 1 }));
    expect(tooSoon.skipReason).toBe('gap');
    expect(tooSoon.state.observations).toHaveLength(1);
    expect(shouldRecordObservation(first.state, '코어 개발팀', T0 + MIN_OBSERVATION_GAP_MS, MIN_OBSERVATION_GAP_MS)).toBe(true);
  });

  it('편중 59%는 과부하가 아니고 60% 또는 적체 3 또는 한도 대행 2면 과부하다', () => {
    expect(evaluateOverload(snapshot({ depts: [{ dept: '코어 개발팀', tasksIssued: 7, sharePct: 59, backlog: 2, failoverSwaps: 1 }] }))).toEqual([]);
    expect(evaluateOverload(snapshot({ depts: [{ dept: '코어 개발팀', tasksIssued: 6, sharePct: OVERLOAD_SHARE_PCT, backlog: 0, failoverSwaps: 0 }] }))[0]?.reasons).toEqual(['share']);
    expect(evaluateOverload(snapshot({ depts: [{ dept: '코어 개발팀', tasksIssued: 3, sharePct: 30, backlog: OVERLOAD_BACKLOG, failoverSwaps: 0 }] }))[0]?.reasons).toEqual(['backlog']);
    expect(evaluateOverload(snapshot({ depts: [{ dept: '코어 개발팀', tasksIssued: 3, sharePct: 30, backlog: 0, failoverSwaps: MIN_FAILOVER_SWAPS }] }))[0]?.reasons).toEqual(['failover']);
  });

  it('제안 후 7일 쿨다운 안에는 다시 트리거하지 않는다', () => {
    const ready = markProposed(withHits(emptyOverloadState('p1'), 3), T0);
    const inside = decideOverload(ready, snapshot({ at: T0 + PROPOSAL_COOLDOWN_MS - 1 }));
    expect(inside).toMatchObject({ triggered: false, skipReason: 'cooldown' });
    const outside = decideOverload(ready, snapshot({ at: T0 + PROPOSAL_COOLDOWN_MS }));
    expect(outside.triggered).toBe(true);
  });

  it('거절 후 14일 안에는 7일 쿨다운보다 거절이 우선하고, 풀린 뒤에는 최근 7일 관측 3회가 다시 필요하다', () => {
    const ready = markRejected(markProposed(withHits(emptyOverloadState('p1'), 3), T0), T0);
    expect(shouldPropose(ready, hit(), T0 + PROPOSAL_COOLDOWN_MS, DEFAULT_OVERLOAD_THRESHOLDS)).toBe('rejected');
    const inside = decideOverload(ready, snapshot({ at: T0 + REJECTED_COOLDOWN_MS - 1 }));
    expect(inside).toMatchObject({ triggered: false, skipReason: 'rejected' });
    const start = T0 + REJECTED_COOLDOWN_MS;
    const first = decideOverload(ready, snapshot({ at: start }));
    expect(first).toMatchObject({ triggered: false, skipReason: 'repeat' });
    const second = decideOverload(first.state, snapshot({ at: start + MIN_OBSERVATION_GAP_MS }));
    expect(second.triggered).toBe(false);
    const third = decideOverload(second.state, snapshot({ at: start + 2 * MIN_OBSERVATION_GAP_MS }));
    expect(third.triggered).toBe(true);
  });

  it('Head 부서는 스냅샷에서 빠져 과부하 대상이 되지 않는다', () => {
    const converted = toOverloadSnapshot(input({
      totals: { tasksIssued: 20 },
      depts: [{ dept: '지휘실', tasksIssued: 18 }, { dept: '코어 개발팀', tasksIssued: 2 }],
      waits: { byRole: [{ dept: '지휘실', stalls: 9 }] },
      quotaSwaps: { groups: [{ cli: 'agy', rank: 'Head', count: 9 }] },
    }));
    expect(converted.depts.map((row) => row.dept)).toEqual(['코어 개발팀', 'UI 개발팀']);
    expect(evaluateOverload(converted)).toEqual([]);
  });

  it('7일이 지난 관측은 버리고, 브리프는 무거운 작업·표본·편중·ROLE_PROPOSALS 지침을 담는다', () => {
    const stale = applyObservation(emptyOverloadState('p1'), hit(), T0 - (7 * 24 * 60 * 60 * 1000) - 1);
    expect(pruneObservations(stale, T0, DEFAULT_OVERLOAD_THRESHOLDS.sampleWindowMs).observations).toHaveLength(0);
    const prompt = formatOverloadProposalPrompt(hit(), MIN_REPEAT_OBSERVATIONS);
    expect(prompt).toContain('무거운 작업');
    expect(prompt).toContain('ROLE_PROPOSALS.json');
    expect(prompt).toContain('편중률');
    expect(prompt).toContain('병렬');
    expect(prompt).toContain('토큰');
    expect(prompt).toContain(String(MIN_SAMPLE_TASKS));
  });
});

describe('REQ-1 영속 저장소', () => {
  let scratch: string;
  afterEach(async () => { if (scratch) await rm(scratch, { recursive: true, force: true }); });

  it('손상 파일은 빈 상태로 복구하고 .bak을 남긴 뒤 이후 관측을 이어 간다', async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'org-overload-'));
    const file = overloadStatePath(scratch, 'p1');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{깨진 json');
    const errors: string[] = [];
    const detector = createOverloadDetector({ userDataDir: scratch, now: () => T0, onError: (scope) => { errors.push(scope); } });
    const first = await detector.observe(snapshot({ at: T0 }));
    expect(first.state.observations).toHaveLength(1);
    expect(errors.some((scope) => scope.includes('corrupt'))).toBe(true);
    expect(await readFile(`${file}.bak`, 'utf8')).toBe('{깨진 json');
    const saved = JSON.parse(await readFile(file, 'utf8')) as OverloadState;
    expect(saved.observations).toHaveLength(1);
    expect(reviveOverloadState({ schemaVersion: 1, observations: 'nope' }, 'p1')).toBeNull();
    expect(reviveOverloadState({ schemaVersion: 99, observations: [] }, 'p1')).toBeNull();
  });

  it('거절 기록을 남기면 14일 쿨다운이 적용되고, 안전하지 않은 projectId는 해시 파일명으로 가둔다', async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'org-overload-'));
    const detector = createOverloadDetector({ userDataDir: scratch, now: () => T0 });
    const ready = snapshot({ at: T0 + 3 * MIN_OBSERVATION_GAP_MS });
    await detector.observe(snapshot({ at: T0 }));
    await detector.observe(snapshot({ at: T0 + MIN_OBSERVATION_GAP_MS }));
    const third = await detector.observe(snapshot({ at: T0 + 2 * MIN_OBSERVATION_GAP_MS }));
    expect(third.triggered).toBe(true);
    await detector.recordRejection('p1');
    const afterReject = await detector.observe(ready);
    expect(afterReject).toMatchObject({ triggered: false, skipReason: 'rejected' });
    expect(safeOverloadProjectId('p1')).toBe('p1');
    expect(safeOverloadProjectId('..\\..\\etc')).toMatch(/^h-[a-f0-9]{32}$/);
    expect(overloadStatePath(scratch, '..\\..\\etc').startsWith(path.join(scratch, 'org-overload'))).toBe(true);
  });

  it('진단 창 입력에서 Head를 빼고 Body 적체·한도 대행을 부서에 붙인다', () => {
    const converted = toOverloadSnapshot(input({
      waits: { byRole: [{ dept: '코어 개발팀', stalls: 3 }, { dept: '지휘실', stalls: 8 }] },
      quotaSwaps: { groups: [{ cli: 'claude', rank: 'Body', count: 2 }, { cli: 'agy', rank: 'Head', count: 5 }] },
    }));
    const core = converted.depts.find((row) => row.dept === '코어 개발팀');
    expect(core).toMatchObject({ backlog: 3, failoverSwaps: 2, sharePct: 66.7 });
    expect(evaluateOverload(converted)[0]?.reasons).toEqual(['share', 'backlog', 'failover']);
  });
});
