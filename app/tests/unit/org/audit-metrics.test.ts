/**
 * TASK-106 REQ-2: 감사 기록(audit.jsonl) 꼬리 읽기·해석·집계. 대상: app/src/main/org/audit-metrics.ts
 * (`readFileTail`·`parseAuditLines`·`aggregateAudit`). 실제 사용자 audit.jsonl은 건드리지 않고 임시 폴더·문자열만 쓴다.
 */
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityRecordLike, RosterRoleLike } from '../../../src/main/org/activity-metrics';
import { aggregateAudit, parseAuditLines, readFileTail } from '../../../src/main/org/audit-metrics';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const ROLES: readonly RosterRoleLike[] = [
  { dept: '지휘실', rank: 'Head', cli: 'agy' },
  { dept: '코어 개발팀', rank: 'Body', cli: 'claude' },
  { dept: 'UI 개발팀', rank: 'Body', cli: 'claude' },
];

let stallSeq = 0;
const stall = (offsetMs: number, roleKey: string, waitMs: number, reason = 'not-ready:BUSY', over: Record<string, unknown> = {}) => JSON.stringify({
  kind: 'dispatch', at: iso(offsetMs), action: 'dispatch-stalled', projectId: 'p1', taskId: `TASK-${String(++stallSeq).padStart(3, '0')}`,
  reasons: JSON.stringify({ roleKey, reason, state: 'BUSY', waitMs }), ...over,
});
const dispatchLine = (offsetMs: number, taskId: string, ok = true, reasons = 'ok') => JSON.stringify({ kind: 'dispatch', at: iso(offsetMs), action: 'auto-dispatch', projectId: 'p1', taskId, ok, reasons });
const swap = (offsetMs: number, over: Record<string, unknown> = {}) => JSON.stringify({ kind: 'chat', at: iso(offsetMs), action: 'failover-swap', projectId: 'p1', cli: 'codex', rank: 'Body', reason: 'quota', ...over });
const issued = (offsetMs: number, taskId: string): ActivityRecordLike => ({ at: iso(offsetMs), projectId: 'p1', cli: 'claude', dept: '코어 개발팀', kind: 'task.issued', taskId, inputTokens: 0, outputTokens: 0 });

const options = (window: '7d' | 'all' = 'all') => ({ now: NOW, window, projectId: 'p1', roles: ROLES });
const lines = (...rows: string[]) => rows.join('\n') + '\n';
const aggregate = (text: string, activity: readonly ActivityRecordLike[] = [], window: '7d' | 'all' = 'all') =>
  aggregateAudit(parseAuditLines(text, 'p1').entries, activity, options(window));

describe('REQ-2 감사 줄 해석', () => {
  it('손상 줄·알 수 없는 모양·다른 프로젝트·날짜 없는 줄은 건너뛰고 건수만 센다(던지지 않는다)', () => {
    const parsed = parseAuditLines(lines(
      stall(-1000, 'role-1', 500), '{깨진 json', '', '[]', '"문자열"', 'null',
      JSON.stringify({ kind: 'dispatch', at: 'not-a-date', action: 'dispatch-stalled', projectId: 'p1', reasons: '{}' }),
      stall(-1000, 'role-1', 500, 'x', { projectId: 'other' }),
      JSON.stringify({ kind: 'session', at: iso(0), action: 'create' }),
      swap(-10, { projectId: undefined }),
    ), 'p1');
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.skipped).toBe(5);
  });

  it('진단에 쓰지 않는 종류(`chain`·`restart`·`session` 등, `action`이 없는 줄 포함)는 조용히 무시하고 건너뜀으로 세지 않는다', () => {
    const parsed = parseAuditLines(lines(
      JSON.stringify({ kind: 'chain', at: iso(-1), gateId: 'G-1', choice: 'allow' }),
      JSON.stringify({ kind: 'restart', at: iso(-1), action: 'restart-scan', itemCount: 2 }),
      JSON.stringify({ kind: 'session', at: iso(-1), action: 'create' }),
      JSON.stringify({ kind: 'project', action: 'open', projectId: 'p1', ok: true }),
      stall(-1000, 'role-1', 10),
    ), 'p1');
    expect(parsed.skipped).toBe(0);
    expect(parsed.entries).toHaveLength(1);
  });

  it('집계에 쓰는 동작(`dispatch-stalled`·`auto-dispatch`·`failover-swap`)인데 `at`이 없거나 틀린 줄만 건너뜀으로 센다(그 밖의 동작은 무시)', () => {
    const parsed = parseAuditLines(lines(
      JSON.stringify({ kind: 'chat', action: 'failover-swap', projectId: 'p1' }),
      JSON.stringify({ kind: 'dispatch', at: 'nope', action: 'auto-dispatch', projectId: 'p1' }),
      JSON.stringify({ kind: 'dispatch', projectId: 'p1' }),
      JSON.stringify({ kind: 'chat', action: 'approval-decide', projectId: 'p1' }),
      JSON.stringify({ kind: 'chat', action: 'permission-mode', at: 'nope', projectId: 'p1' }),
    ), 'p1');
    expect(parsed).toMatchObject({ skipped: 2, entries: [] });
  });

  it('`reasons`가 JSON이 아니거나 모양이 틀린 `dispatch-stalled` 줄은 대기 집계에서 뺀다', () => {
    const text = lines(
      stall(-1000, 'role-1', 100),
      stall(-1000, 'role-1', 100, 'x', { reasons: 'not json' }),
      stall(-1000, 'role-1', 100, 'x', { reasons: '[1,2]' }),
      stall(-1000, 'role-1', 100, 'x', { reasons: JSON.stringify({ roleKey: '../../etc', reason: 'x', waitMs: 5 }) }),
      stall(-1000, 'role-1', 100, 'x', { reasons: JSON.stringify({ roleKey: 'role-1', reason: 'x', waitMs: -5 }) }),
      stall(-1000, 'role-1', 100, 'x', { reasons: JSON.stringify({ roleKey: 'role-1', reason: 'x', waitMs: 'abc' }) }),
    );
    const result = aggregate(text);
    expect(result.waits.totalStalls).toBe(1);
    expect(result.waits.byRole).toHaveLength(1);
  });
});

describe('REQ-2 대기 집계', () => {
  it('역할 키별 횟수·최대·평균·이유별 건수, 역할 키는 현재 부서 이름에 연결(범위 밖은 null)', () => {
    const result = aggregate(lines(
      stall(-1000, 'role-1', 1000), stall(-2000, 'role-1', 3000, 'role-pending'), stall(-3000, 'role-2', 500), stall(-4000, 'role-9', 70),
    ));
    expect(result.waits.totalStalls).toBe(4);
    const core = result.waits.byRole.find((row) => row.roleKey === 'role-1');
    expect(core).toMatchObject({ dept: '코어 개발팀', stalls: 2, maxWaitMs: 3000, avgWaitMs: 2000, byReason: { 'not-ready:BUSY': 1, 'role-pending': 1 } });
    expect(result.waits.byRole.find((row) => row.roleKey === 'role-2')).toMatchObject({ dept: 'UI 개발팀', stalls: 1, maxWaitMs: 500, avgWaitMs: 500 });
    expect(result.waits.byRole.find((row) => row.roleKey === 'role-9')).toMatchObject({ dept: null, stalls: 1 });
    expect(result.waits.byRole[0]?.roleKey).toBe('role-1');
  });

  it('같은 지시서라도 역할 키가 다르면 합치지 않고, 이유는 가장 긴 대기 줄의 것을 따른다', () => {
    const line = (offsetMs: number, roleKey: string, waitMs: number, reason: string) => stall(offsetMs, roleKey, waitMs, reason, { taskId: 'TASK-SAME' });
    const result = aggregate(lines(line(-3_000, 'role-1', 100, 'first'), line(-2_000, 'role-1', 900, 'longest'), line(-1_000, 'role-1', 300, 'later'), line(-1_000, 'role-2', 50, 'other-role')));
    expect(result.waits.totalStalls).toBe(2);
    expect(result.waits.byRole.find((row) => row.roleKey === 'role-1')).toMatchObject({ stalls: 1, maxWaitMs: 900, byReason: { longest: 1 } });
    expect(result.waits.byRole.find((row) => row.roleKey === 'role-2')).toMatchObject({ stalls: 1, maxWaitMs: 50 });
  });

  it('같은 정체(같은 역할 키·같은 지시서)가 주기적으로 다시 기록돼도 한 번의 대기로 센다: 가장 긴 대기를 쓴다', () => {
    const repeated = (offsetMs: number, waitMs: number) => stall(offsetMs, 'role-1', waitMs, 'not-ready:BUSY', { taskId: 'TASK-REPEAT' });
    const result = aggregate(lines(repeated(-5_000, 60_000), repeated(-4_000, 120_000), repeated(-3_000, 300_000), stall(-2_000, 'role-1', 1_000)));
    expect(result.waits.totalStalls).toBe(2);
    expect(result.waits.byRole[0]).toMatchObject({ roleKey: 'role-1', stalls: 2, maxWaitMs: 300_000, avgWaitMs: 150_500, byReason: { 'not-ready:BUSY': 2 } });
  });

  it('지시서 번호가 없는 대기 줄은 줄마다 따로 센다', () => {
    const noTask = (offsetMs: number, waitMs: number) => stall(offsetMs, 'role-1', waitMs, 'x', { taskId: undefined });
    expect(aggregate(lines(noTask(-3_000, 10), noTask(-2_000, 20))).waits.totalStalls).toBe(2);
  });

  it('역할 이름(명단)의 제어·방향 문자는 지우고 길이를 제한한다', () => {
    const roles: readonly RosterRoleLike[] = [{ dept: 'x', rank: 'Head', cli: 'agy' }, { dept: `부서‮​이름${'가'.repeat(100)}\u0007`, rank: 'Body', cli: 'claude' }];
    const result = aggregateAudit(parseAuditLines(lines(stall(-1000, 'role-1', 5)), 'p1').entries, [], { now: NOW, window: 'all', projectId: 'p1', roles });
    const name = result.waits.byRole[0]?.dept ?? '';
    expect(name.startsWith('부서이름')).toBe(true);
    expect(name.length).toBeLessThanOrEqual(60);
    expect(name).not.toMatch(/[‮​\u0007]/);
  });

  it('역할 하나의 이유 종류는 10가지까지만 따로 세고 나머지는 `other`로 묶는다(변조된 감사 파일로 출력이 커지지 않게)', () => {
    const text = lines(...Array.from({ length: 25 }, (_, index) => stall(-1000 - index, 'role-1', 1, `reason-${index}`)));
    const reasons = aggregate(text).waits.byRole[0]?.byReason ?? {};
    expect(Object.keys(reasons).length).toBeLessThanOrEqual(11);
    expect(Object.values(reasons).reduce((total, count) => total + count, 0)).toBe(25);
    expect(reasons['other']).toBeGreaterThanOrEqual(15);
  });

  it('조각 하나가 너무 길거나 조각이 너무 많은 이유 코드는 `other`(토큰을 구분자로 쪼개 숨기는 경우)', () => {
    const result = aggregate(lines(stall(-1, 'role-1', 1, `${'a'.repeat(20)}-x`), stall(-1, 'role-1', 1, 'a-b-c-d-e-f-g-h'), stall(-1, 'role-1', 1, 'restart-restore-failed'), stall(-1, 'role-1', 1, 'not-ready:BUSY')));
    expect(result.waits.byRole[0]?.byReason).toEqual({ other: 2, 'restart-restore-failed': 1, 'not-ready:BUSY': 1 });
  });

  it('이유 문자열은 안전한 글자만 남기고 이상하면 `other`로 묶는다', () => {
    const result = aggregate(lines(stall(-1, 'role-1', 1, 'C:\\secret\\path --token=abc'), stall(-1, 'role-1', 1, 'a'.repeat(200))));
    const reasons = result.waits.byRole[0]?.byReason ?? {};
    expect(Object.keys(reasons)).toEqual(['other']);
    expect(reasons['other']).toBe(2);
  });

  it('창: 7일 안의 줄만 센다', () => {
    const text = lines(stall(-1000, 'role-1', 1), stall(-8 * DAY, 'role-1', 1), stall(-7 * DAY, 'role-1', 1));
    expect(aggregate(text, [], '7d').waits.totalStalls).toBe(2);
    expect(aggregate(text, [], 'all').waits.totalStalls).toBe(3);
  });

  it('빈 입력은 0이다', () => {
    const result = aggregate('');
    expect(result.waits).toMatchObject({ totalStalls: 0, byRole: [], dispatchLatency: { count: 0, avgMs: null, medianMs: null, maxMs: null } });
    expect(result.quotaSwaps).toEqual({ total: 0, failed: 0, groups: [] });
  });
});

describe('REQ-2 지시서 발행 → 배정 지연', () => {
  it('같은 taskId의 발행(활동)과 `auto-dispatch ok`(감사) 시각 차이를 센다. 중복 줄은 첫 줄만', () => {
    const result = aggregate(
      lines(dispatchLine(-5_000, 'TASK-1'), dispatchLine(-1_000, 'TASK-1'), dispatchLine(-9_000, 'TASK-2')),
      [issued(-15_000, 'TASK-1'), issued(-12_000, 'TASK-2')],
    );
    expect(result.waits.dispatchLatency).toMatchObject({ count: 2, avgMs: 6_500, maxMs: 10_000, medianMs: 6_500 });
  });

  it('짝이 없는 건수를 따로 센다(발행만 있음·배정만 있음·배정이 발행보다 앞섬)', () => {
    const result = aggregate(
      lines(dispatchLine(-1_000, 'TASK-ONLY-DISPATCH'), dispatchLine(-10_000, 'TASK-EARLY'), dispatchLine(-1_000, 'TASK-OK')),
      [issued(-5_000, 'TASK-ONLY-ISSUE'), issued(-5_000, 'TASK-EARLY'), issued(-3_000, 'TASK-OK')],
    );
    expect(result.waits.dispatchLatency).toMatchObject({ count: 1, avgMs: 2_000, issuedWithoutDispatch: 1, dispatchWithoutIssue: 2 });
  });

  it('`ok:false`는 배정 성공이 아니고, `queued`는 따로 센다', () => {
    const result = aggregate(lines(dispatchLine(-1_000, 'TASK-1', false, 'rejected'), dispatchLine(-1_000, 'TASK-2', true, 'queued')), [issued(-4_000, 'TASK-1'), issued(-4_000, 'TASK-2')]);
    expect(result.waits.dispatchLatency).toMatchObject({ count: 1, queued: 1, issuedWithoutDispatch: 1 });
  });

  it('중복 배정 줄이 7일 창 경계에 걸치면 가장 이른 줄을 기준으로 한다(창 안의 중복을 발행 시각과 짝지어 지연을 부풀리지 않는다)', () => {
    const text = lines(dispatchLine(-8 * DAY, 'TASK-X'), dispatchLine(-1_000, 'TASK-X'));
    const result = aggregate(text, [issued(-9 * DAY, 'TASK-X')], '7d');
    expect(result.waits.dispatchLatency.count).toBe(0);
    expect(aggregate(text, [issued(-9 * DAY, 'TASK-X')], 'all').waits.dispatchLatency).toMatchObject({ count: 1, maxMs: DAY });
  });

  it('다른 프로젝트의 지시 발행 기록은 짝으로 쓰지 않는다', () => {
    const foreign = { ...issued(-5_000, 'TASK-1'), projectId: 'other' };
    expect(aggregate(lines(dispatchLine(-1_000, 'TASK-1')), [foreign]).waits.dispatchLatency).toMatchObject({ count: 0, dispatchWithoutIssue: 1 });
  });
});

describe('REQ-2 한도 소진 교체', () => {
  it('AI·역할 등급·이유별 건수와 실패 건수', () => {
    const result = aggregate(lines(
      swap(-1000), swap(-2000), swap(-3000, { rank: 'Head' }), swap(-4000, { cli: 'claude', reason: 'restart-restore', rank: 'Body' }),
      swap(-5000, { ok: false, reason: 'restart-restore-failed' }), swap(-6000, { reason: undefined }), swap(-7000, { reason: 'C:\\x --key=1' }),
      JSON.stringify({ kind: 'chat', at: iso(-1), action: 'failover-swap-recover-failed', projectId: 'p1' }),
    ));
    expect(result.quotaSwaps.total).toBe(7);
    expect(result.quotaSwaps.failed).toBe(1);
    const find = (cli: string, rank: string, reason: string) => result.quotaSwaps.groups.find((row) => row.cli === cli && row.rank === rank && row.reason === reason);
    expect(find('codex', 'Body', 'quota')).toMatchObject({ count: 2, failed: 0 });
    expect(find('codex', 'Head', 'quota')).toMatchObject({ count: 1 });
    expect(find('claude', 'Body', 'restart-restore')).toMatchObject({ count: 1 });
    expect(find('codex', 'Body', 'restart-restore-failed')).toMatchObject({ count: 1, failed: 1 });
    expect(find('codex', 'Body', 'unspecified')).toMatchObject({ count: 1 });
    expect(find('codex', 'Body', 'other')).toMatchObject({ count: 1 });
  });

  it('7일 창', () => {
    const text = lines(swap(-1000), swap(-9 * DAY));
    expect(aggregate(text, [], '7d').quotaSwaps.total).toBe(1);
    expect(aggregate(text, [], 'all').quotaSwaps.total).toBe(2);
  });
});

describe('REQ-2 파일 꼬리 읽기', () => {
  let scratch: string;
  beforeEach(async () => { scratch = await mkdtemp(path.join(tmpdir(), 'org-audit-')); });
  afterEach(async () => { await rm(scratch, { recursive: true, force: true }); });

  it('없는 파일은 null, 빈 파일은 빈 문자열', async () => {
    expect(await readFileTail(path.join(scratch, 'none.jsonl'), 1024)).toBeNull();
    const empty = path.join(scratch, 'empty.jsonl');
    await writeFile(empty, '');
    expect(await readFileTail(empty, 1024)).toMatchObject({ text: '', truncated: false, bytesRead: 0 });
  });

  it('상한보다 작으면 전부 읽는다', async () => {
    const file = path.join(scratch, 'small.jsonl');
    await writeFile(file, 'a\nb\n');
    expect(await readFileTail(file, 1024)).toMatchObject({ text: 'a\nb\n', truncated: false, bytesRead: 4 });
  });

  it('상한을 넘으면 끝쪽만 읽고 첫 줄(잘렸을 수 있음)은 버린다', async () => {
    const file = path.join(scratch, 'big.jsonl');
    const rows = Array.from({ length: 200 }, (_, index) => `{"n":${index},"pad":"${'x'.repeat(30)}"}`);
    await writeFile(file, rows.join('\n') + '\n');
    const tail = await readFileTail(file, 400);
    expect(tail?.truncated).toBe(true);
    expect(tail!.bytesRead).toBeLessThanOrEqual(400);
    const read = tail!.text.split('\n').filter(Boolean);
    expect(read.length).toBeGreaterThan(3);
    for (const row of read) expect(() => JSON.parse(row)).not.toThrow();
    expect(JSON.parse(read.at(-1)!)).toMatchObject({ n: 199 });
  });

  it('한글이 줄 경계에서 잘려도 깨진 글자가 남지 않는다', async () => {
    const file = path.join(scratch, 'hangul.jsonl');
    await writeFile(file, Array.from({ length: 100 }, () => JSON.stringify({ dept: '코어 개발팀' })).join('\n') + '\n');
    const tail = await readFileTail(file, 101);
    expect(tail?.text.includes('\uFFFD')).toBe(false);
  });

  it('읽을 수 없는 경로(폴더)는 던진다 — 호출 쪽이 실패로 처리한다', async () => {
    const dir = path.join(scratch, 'dir.jsonl');
    await mkdir(dir);
    await expect(readFileTail(dir, 1024)).rejects.toThrow();
  });
});
