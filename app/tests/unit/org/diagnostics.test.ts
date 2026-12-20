/**
 * TASK-106 REQ-4: 조직 진단 내보내기. 대상: app/src/main/org/diagnostics.ts `createOrgDiagnostics`(와 파일 모양을 정하는 `buildDiagnosticsBody`·`composeDiagnosticsFile`).
 * 시험은 임시 폴더(가짜 userData·가짜 프로젝트 허브)만 쓰고 실제 audit.jsonl·%APPDATA%\AI-Stro·_ai_hub/00_plan은 건드리지 않는다.
 */
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RosterRoleLike } from '../../../src/main/org/activity-metrics';
import { createOrgDiagnostics, DIAGNOSTICS_FILE_NAME } from '../../../src/main/org/diagnostics';
import type { PlanObservation } from '../../../src/main/org/plan-history';

const T0 = Date.parse('2026-12-16T12:00:00.000Z');
const ROLES: readonly RosterRoleLike[] = [
  { dept: '지휘실', rank: 'Head', cli: 'agy' },
  { dept: '코어 개발팀', rank: 'Body', cli: 'claude' },
  { dept: 'UI 개발팀', rank: 'Body', cli: 'claude' },
];

let scratch: string;
let userData: string;
let projectDir: string;
let output: string;
let plans: PlanObservation[];
const errors: { scope: string; error: unknown }[] = [];
const audits: Record<string, unknown>[] = [];

const activityRecord = (over: Record<string, unknown> = {}) => JSON.stringify({
  id: `id-${Math.random()}`, at: new Date(Date.now() - 60_000).toISOString(), day: '2026-12-16', projectId: 'p1', projectName: 'sk-live-SECRET-NAME', cli: 'claude',
  dept: '코어 개발팀', kind: 'turn.completed', title: '턴 완료', taskId: null, inputTokens: 100, outputTokens: 50, ...over,
});
const stalled = (waitMs: number, over: Record<string, unknown> = {}) => JSON.stringify({
  kind: 'dispatch', at: new Date(Date.now() - 30_000).toISOString(), action: 'dispatch-stalled', projectId: 'p1', taskId: 'TASK-1',
  reasons: JSON.stringify({ roleKey: 'role-1', reason: 'not-ready:BUSY', state: 'BUSY', waitMs }), ...over,
});
const basePlans = (): PlanObservation[] => [
  { cli: 'claude', plan: 'pro', source: 'fallback', rawLabel: 'Claude Pro' }, { cli: 'codex', plan: 'free', source: 'fallback', rawLabel: null },
  { cli: 'gemini', plan: 'free', source: 'fallback', rawLabel: null }, { cli: 'copilot', plan: 'disabled', source: 'fallback', rawLabel: null },
];

async function writeFixtures(extraActivity: string[] = [], extraAudit: string[] = []) {
  await mkdir(path.join(userData, 'activity'), { recursive: true });
  await writeFile(path.join(userData, 'activity', 'events.jsonl'), [activityRecord(), activityRecord({ dept: 'UI 개발팀', kind: 'report.complete', inputTokens: 0, outputTokens: 0, taskId: 'TASK-2' }), ...extraActivity].join('\n') + '\n');
  await writeFile(path.join(userData, 'audit.jsonl'), [stalled(2000), ...extraAudit].join('\n') + '\n');
}

function service(over: Partial<Parameters<typeof createOrgDiagnostics>[0]> = {}) {
  return createOrgDiagnostics({
    userDataDir: userData, now: () => Date.now(), plans: async () => plans,
    getProject: async (id) => (id === 'p1' ? { id: 'p1', dirPath: projectDir, roles: ROLES } : null),
    onError: (scope, error) => { errors.push({ scope, error }); }, audit: (record) => { audits.push({ ...record }); }, ...over,
  });
}
const read = async () => JSON.parse(await readFile(output, 'utf8')) as Record<string, any>;
const mtime = async () => (await stat(output)).mtimeMs;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(T0);
  scratch = await mkdtemp(path.join(tmpdir(), 'org-diag-'));
  userData = path.join(scratch, 'userData');
  projectDir = path.join(scratch, 'project');
  await mkdir(path.join(projectDir, '_ai_hub', '00_plan'), { recursive: true });
  output = path.join(projectDir, '_ai_hub', '00_plan', DIAGNOSTICS_FILE_NAME);
  plans = basePlans();
  errors.length = 0;
  audits.length = 0;
});
afterEach(async () => { vi.useRealTimers(); await rm(scratch, { recursive: true, force: true }); });

describe('REQ-4 내보내기', () => {
  it('요청하면 `_ai_hub/00_plan/ORG_DIAGNOSTICS.json`을 만든다: 스키마·필드 전수', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    expect(DIAGNOSTICS_FILE_NAME).toBe('ORG_DIAGNOSTICS.json');
    const data = await read();
    expect(Object.keys(data).sort()).toEqual(['generatedAt', 'limits', 'plans', 'projectId', 'schemaVersion', 'windows']);
    expect(data['schemaVersion']).toBe(1);
    expect(data['projectId']).toBe('p1');
    expect(data['generatedAt']).toBe(new Date(T0).toISOString());
    expect(Object.keys(data['windows']).sort()).toEqual(['7d', 'all']);
    for (const window of ['7d', 'all']) expect(Object.keys(data['windows'][window]).sort()).toEqual(['depts', 'head', 'quotaSwaps', 'totals', 'waits']);
    expect(Object.keys(data['plans']).sort()).toEqual(['current', 'history']);
    expect(data['windows']['all']['depts'].map((entry: { dept: string }) => entry.dept).sort()).toEqual(['UI 개발팀', '코어 개발팀']);
    expect(data['windows']['all']['waits']['byRole'][0]).toMatchObject({ roleKey: 'role-1', dept: '코어 개발팀', stalls: 1, maxWaitMs: 2000 });
    expect(data['windows']['all']['depts'].find((entry: { dept: string }) => entry.dept === '코어 개발팀')).toMatchObject({ turns: 1, inputTokens: 100, outputTokens: 50, tokenSharePct: 100 });
    expect(data['plans']['current']).toHaveLength(4);
    expect(data['plans']['history']).toHaveLength(4);
  });

  it('메타데이터만: 입력 기록에 비밀 비슷한 값·명령·경로를 넣어도 출력에 나오지 않는다', async () => {
    await writeFixtures(
      [activityRecord({ title: 'rm -rf C:\\secret --token=sk-live-SECRET-TITLE', taskId: 'sk-live-SECRET-TASK', projectName: 'sk-live-SECRET-PROJECT' })],
      [stalled(5, { taskId: 'TASK-9', reasons: JSON.stringify({ roleKey: 'role-1', reason: 'C:\\Users\\me\\.ssh\\id_rsa sk-live-SECRET-REASON', state: 'BUSY', waitMs: 90_000 }), command: 'curl -H "Authorization: sk-live-SECRET-CMD"', prompt: 'sk-live-SECRET-PROMPT' }),
        JSON.stringify({ kind: 'chat', at: new Date(T0 - 5000).toISOString(), action: 'failover-swap', projectId: 'p1', cli: 'codex', rank: 'Body', reason: 'sk-live-SECRET-SWAP' })],
    );
    plans = [{ ...basePlans()[0]!, rawLabel: 'Claude Max a@b.com sk-live-SECRET-PLAN' }, ...basePlans().slice(1)];
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const text = await readFile(output, 'utf8');
    for (const forbidden of ['SECRET', 'rm -rf', 'C:\\\\', '.ssh', 'Authorization', 'curl', 'a@b.com', 'TASK-1', 'TASK-2']) expect(text, forbidden).not.toContain(forbidden);
  });

  it('허브 폴더(`_ai_hub/00_plan`)가 없거나 프로젝트를 못 찾으면 아무것도 쓰지 않고 던지지도 않는다', async () => {
    await writeFixtures();
    await rm(path.join(projectDir, '_ai_hub'), { recursive: true });
    const diagnostics = service();
    diagnostics.request('p1');
    diagnostics.request('unknown');
    await diagnostics.idle();
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(errors).toEqual([]);
  });

  it('활동·감사 파일이 없어도(첫 실행) 빈 지표로 쓴다', async () => {
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const data = await read();
    expect(data['windows']['all']['totals']).toEqual({ events: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, turns: 0, reports: 0, tasksIssued: 0 });
    expect(data['limits']).toEqual({ auditTruncated: false, activityTruncated: false, skippedAuditLines: 0, skippedActivityLines: 0 });
  });

  it('감사 파일이 4 MB를 넘으면 끝쪽만 읽고 표시한다', async () => {
    await mkdir(path.join(userData), { recursive: true });
    const filler = JSON.stringify({ kind: 'session', at: new Date(T0 - 1000).toISOString(), action: 'create', sessionId: 'x'.repeat(100) });
    const body = Array.from({ length: 45_000 }, () => filler).join('\n');
    await writeFile(path.join(userData, 'audit.jsonl'), body + '\n' + stalled(777) + '\n');
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const data = await read();
    expect(data['limits']['auditTruncated']).toBe(true);
    expect(data['windows']['all']['waits']['byRole'][0]).toMatchObject({ stalls: 1, maxWaitMs: 777 });
  });
});

describe('REQ-4 디바운스·동일 내용 생략', () => {
  it('60초 안의 두 번째 요청은 미뤘다가 간격이 지나면 한 번 쓴다', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const first = await read();
    await appendFile(path.join(userData, 'activity', 'events.jsonl'), activityRecord({ dept: 'UI 개발팀', inputTokens: 1000 }) + '\n');
    vi.setSystemTime(T0 + 10_000);
    diagnostics.request('p1');
    diagnostics.request('p1');
    await diagnostics.idle();
    expect((await read())['windows']['all']['totals']).toEqual(first['windows']['all']['totals']);
    await vi.advanceTimersByTimeAsync(49_000);
    await diagnostics.idle();
    expect((await read())['windows']['all']['totals']).toEqual(first['windows']['all']['totals']);
    await vi.advanceTimersByTimeAsync(1_500);
    await diagnostics.idle();
    expect((await read())['windows']['all']['totals']['inputTokens']).toBe(first['windows']['all']['totals']['inputTokens'] + 1000);
  });

  it('내용이 직전과 같으면(`generatedAt` 제외) 다시 쓰지 않는다', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const old = new Date('2020-01-01T00:00:00.000Z');
    await utimes(output, old, old);
    await vi.advanceTimersByTimeAsync(120_000);
    diagnostics.request('p1');
    await diagnostics.idle();
    expect(await mtime()).toBe(old.getTime());
  });

  it('앱을 다시 켜도(새 서비스) 같은 내용이면 쓰지 않는다', async () => {
    await writeFixtures();
    const first = service();
    first.request('p1');
    await first.idle();
    await first.dispose();
    const old = new Date('2020-01-01T00:00:00.000Z');
    await utimes(output, old, old);
    vi.setSystemTime(T0 + 3_600_000);
    const second = service();
    second.request('p1');
    await second.idle();
    expect(await mtime()).toBe(old.getTime());
  });

  it('주기 폴링이 없다: 요청이 없으면 시간이 지나도 타이머가 쓰기를 일으키지 않는다', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const old = new Date('2020-01-01T00:00:00.000Z');
    await utimes(output, old, old);
    await appendFile(path.join(userData, 'activity', 'events.jsonl'), activityRecord({ inputTokens: 999 }) + '\n');
    await vi.advanceTimersByTimeAsync(3 * 3_600_000);
    await diagnostics.idle();
    expect(await mtime()).toBe(old.getTime());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('dispose하면 대기 중인 타이머를 정리하고 이후 요청은 무시한다', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    await appendFile(path.join(userData, 'activity', 'events.jsonl'), activityRecord({ inputTokens: 5000 }) + '\n');
    diagnostics.request('p1');
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await diagnostics.dispose();
    expect(vi.getTimerCount()).toBe(0);
    const before = await readFile(output, 'utf8');
    diagnostics.request('p1');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await readFile(output, 'utf8')).toBe(before);
  });
});

describe('REQ-4 실패 격리', () => {
  it('읽기 실패(감사 경로가 폴더)여도 던지지 않고 감사에 한 줄, 이전 파일은 그대로', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const before = await readFile(output, 'utf8');
    await rm(path.join(userData, 'audit.jsonl'));
    await mkdir(path.join(userData, 'audit.jsonl'));
    await vi.advanceTimersByTimeAsync(120_000);
    diagnostics.request('p1');
    await expect(diagnostics.idle()).resolves.toBeUndefined();
    expect(await readFile(output, 'utf8')).toBe(before);
    expect(audits.at(-1)).toMatchObject({ kind: 'project', action: 'org-diagnostics-failed', projectId: 'p1', ok: false });
    expect(errors.length).toBeGreaterThan(0);
  });

  it('요금제 읽기가 던져도 진단은 요금제 없이 계속된다(앱 흐름을 막지 않는다)', async () => {
    await writeFixtures();
    const diagnostics = service({ plans: async () => { throw new Error('settings broken'); } });
    diagnostics.request('p1');
    await expect(diagnostics.idle()).resolves.toBeUndefined();
    expect(errors.some((entry) => entry.scope.includes('plans'))).toBe(true);
    expect((await read())['plans']['current']).toEqual([]);
  });
});

describe('리뷰 반영: 상태 기계·복구·경로·직렬화', () => {
  it('내보내는 중에 요청이 또 오면(dirty) 끝난 뒤 간격을 지켜 한 번 더 돈다', async () => {
    await writeFixtures();
    let calls = 0;
    const diagnostics = service({ getProject: async (id) => { calls += 1; return id === 'p1' ? { id: 'p1', dirPath: projectDir, roles: ROLES } : null; } });
    diagnostics.request('p1');
    diagnostics.request('p1');
    diagnostics.request('p1');
    await diagnostics.idle();
    expect(calls).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(61_000);
    await diagnostics.idle();
    expect(calls).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('출력 파일이 깨졌거나 지워졌으면(메모리에 같은 내용을 기억하고 있어도) 다음 내보내기에서 되살린다', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    await writeFile(output, '{조작된 내용');
    await vi.advanceTimersByTimeAsync(61_000);
    diagnostics.request('p1');
    await diagnostics.idle();
    expect((await read())['schemaVersion']).toBe(1);
    await rm(output);
    await vi.advanceTimersByTimeAsync(61_000);
    diagnostics.request('p1');
    await diagnostics.idle();
    expect((await read())['projectId']).toBe('p1');
  });

  it('`_ai_hub/00_plan`이 프로젝트 밖을 가리키는 정션이면 아무것도 쓰지 않는다', async () => {
    await writeFixtures();
    const outside = path.join(scratch, 'outside');
    await mkdir(outside);
    await rm(path.join(projectDir, '_ai_hub', '00_plan'), { recursive: true });
    await symlink(outside, path.join(projectDir, '_ai_hub', '00_plan'), 'junction');
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    expect(await readdir(outside)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('요금제 이력을 쓰다 실패해도 읽은 현재 요금제는 파일에 남는다(요금제 읽기가 실패했을 때만 비운다)', async () => {
    await writeFixtures();
    await mkdir(path.join(userData, 'plan-history.json'), { recursive: true }); // 이력 경로가 폴더 → 이력 읽기·쓰기 모두 실패
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const data = await read();
    expect(data['plans']['current']).toHaveLength(4);
    expect(data['plans']['history']).toEqual([]);
    expect(errors.some((entry) => entry.scope.includes('plans'))).toBe(true);
  });

  it('같은 실패가 이어지면 감사에는 처음 한 번만 남기고, 회복한 뒤 다시 실패하면 또 남긴다', async () => {
    await writeFixtures();
    await rm(path.join(userData, 'audit.jsonl'));
    await mkdir(path.join(userData, 'audit.jsonl'));
    const diagnostics = service();
    for (let index = 0; index < 3; index += 1) {
      diagnostics.request('p1');
      await diagnostics.idle();
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(audits.filter((record) => record['action'] === 'org-diagnostics-failed')).toHaveLength(1);
    await rm(path.join(userData, 'audit.jsonl'), { recursive: true });
    await writeFile(path.join(userData, 'audit.jsonl'), stalled(10) + '\n');
    diagnostics.request('p1');
    await diagnostics.idle();
    await vi.advanceTimersByTimeAsync(61_000);
    await rm(path.join(userData, 'audit.jsonl'));
    await mkdir(path.join(userData, 'audit.jsonl'));
    diagnostics.request('p1');
    await diagnostics.idle();
    expect(audits.filter((record) => record['action'] === 'org-diagnostics-failed')).toHaveLength(2);
  });

  it('여러 프로젝트의 내보내기는 한 줄로 직렬화된다(같은 큰 파일을 동시에 여러 번 읽지 않는다)', async () => {
    await writeFixtures();
    const second = path.join(scratch, 'project2');
    await mkdir(path.join(second, '_ai_hub', '00_plan'), { recursive: true });
    let running = 0;
    let maxRunning = 0;
    const diagnostics = service({
      getProject: async (id) => (id === 'p1' ? { id, dirPath: projectDir, roles: ROLES } : id === 'p2' ? { id, dirPath: second, roles: ROLES } : null),
      plans: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((resolve) => setImmediate(resolve));
        running -= 1;
        return plans;
      },
    });
    diagnostics.request('p1');
    diagnostics.request('p2');
    await diagnostics.idle();
    expect(maxRunning).toBe(1);
    expect(await stat(path.join(second, '_ai_hub', '00_plan', DIAGNOSTICS_FILE_NAME))).toBeTruthy();
    expect(await stat(output)).toBeTruthy();
  });

  it('시계가 거꾸로 가도 대기 시간은 간격(60초)을 넘지 않는다', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    await appendFile(path.join(userData, 'activity', 'events.jsonl'), activityRecord({ inputTokens: 123 }) + '\n');
    vi.setSystemTime(T0 - 3 * 3_600_000);
    diagnostics.request('p1');
    await diagnostics.idle();
    await vi.advanceTimersByTimeAsync(61_000);
    await diagnostics.idle();
    expect((await read())['windows']['all']['totals']['inputTokens']).toBeGreaterThan(100);
  });
});

describe('REQ-3·4 요금제 연결', () => {
  it('첫 내보내기에서 기준 기록 4줄이 userData/plan-history.json과 진단 파일에 생긴다', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const history = JSON.parse(await readFile(path.join(userData, 'plan-history.json'), 'utf8')) as { entries: unknown[] };
    expect(history.entries).toHaveLength(4);
    expect((await read())['plans']['history']).toHaveLength(4);
  });

  it('요금제가 바뀌면 observePlans가 true를 돌려주고 다음 내보내기에 변경 이력이 들어간다(최근 20건만)', async () => {
    await writeFixtures();
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    plans = basePlans().map((entry) => (entry.cli === 'codex' ? { ...entry, plan: 'plus', source: 'override' as const } : entry));
    expect(await diagnostics.observePlans()).toBe(true);
    expect(await diagnostics.observePlans()).toBe(false);
    await vi.advanceTimersByTimeAsync(61_000);
    diagnostics.request('p1');
    await diagnostics.idle();
    const data = await read();
    expect(data['plans']['history'].at(-1)).toMatchObject({ cli: 'codex', from: 'free', to: 'plus', source: 'override' });
    expect(data['plans']['current'].find((entry: { cli: string }) => entry.cli === 'codex')).toMatchObject({ plan: 'plus', source: 'override' });
    for (let index = 0; index < 30; index += 1) {
      plans = basePlans().map((entry) => (entry.cli === 'codex' ? { ...entry, plan: index % 2 === 0 ? 'pro' : 'plus' } : entry));
      await diagnostics.observePlans();
    }
    await vi.advanceTimersByTimeAsync(61_000);
    diagnostics.request('p1');
    await diagnostics.idle();
    expect((await read())['plans']['history']).toHaveLength(20);
  });

  it('6-AI(deepseek·grok 포함) 현재 요금제를 그대로 싣고 이력에도 기준 기록을 남긴다', async () => {
    await writeFixtures();
    plans = [
      ...basePlans(),
      { cli: 'deepseek', plan: 'pay-as-you-go', source: 'detected', rawLabel: 'DeepSeek Pay As You Go' },
      { cli: 'grok', plan: 'super', source: 'detected', rawLabel: 'xAI SuperGrok' },
    ];
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const data = await read();
    expect(data['plans']['current']).toHaveLength(6);
    expect(data['plans']['current'].map((entry: { cli: string }) => entry.cli).sort()).toEqual(['claude', 'codex', 'copilot', 'deepseek', 'gemini', 'grok']);
    expect(data['plans']['current'].find((entry: { cli: string }) => entry.cli === 'deepseek')).toMatchObject({ plan: 'pay-as-you-go', source: 'detected', rawLabel: 'DeepSeek Pay As You Go' });
    expect(data['plans']['current'].find((entry: { cli: string }) => entry.cli === 'grok')).toMatchObject({ plan: 'super', source: 'detected', rawLabel: 'xAI SuperGrok' });
    expect(data['plans']['history']).toHaveLength(6);
  });

  it('TASK-259: onSnapshot이 있으면 진단 본문을 넘기고, 없어도 기존과 같이 파일을 쓴다', async () => {
    await writeFixtures();
    const snapshots: unknown[] = [];
    const hooked = service({ onSnapshot: (snapshot) => { snapshots.push(snapshot); } });
    hooked.request('p1');
    await hooked.idle();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ projectId: 'p1', roles: ROLES, window7d: { totals: { tasksIssued: 0 } } });
    expect((await read())['schemaVersion']).toBe(1);
  });

  it('TASK-259: onSnapshot이 던져도 진단 파일은 쓰고 오류만 기록한다', async () => {
    await writeFixtures();
    const diagnostics = service({ onSnapshot: () => { throw new Error('overload hook'); } });
    diagnostics.request('p1');
    await expect(diagnostics.idle()).resolves.toBeUndefined();
    expect((await read())['schemaVersion']).toBe(1);
    expect(errors.some((entry) => entry.scope === 'org.diagnostics.overload')).toBe(true);
  });

  it('cachedInputTokens가 있는 줄은 진단 totals/depts에 따로 합산하고, 필드 없는 옛 줄은 0으로 호환한다', async () => {
    await writeFixtures([
      activityRecord({ dept: '코어 개발팀', inputTokens: 30, outputTokens: 2, cachedInputTokens: 70 }),
      activityRecord({ dept: 'UI 개발팀', inputTokens: 10, outputTokens: 1 }),
    ]);
    const diagnostics = service();
    diagnostics.request('p1');
    await diagnostics.idle();
    const data = await read();
    expect(data['windows']['all']['totals']).toMatchObject({ inputTokens: 140, outputTokens: 53, cachedInputTokens: 70, turns: 3 });
    expect(data['windows']['all']['depts'].find((entry: { dept: string }) => entry.dept === '코어 개발팀')).toMatchObject({
      inputTokens: 130, outputTokens: 52, cachedInputTokens: 70,
    });
    expect(data['windows']['all']['depts'].find((entry: { dept: string }) => entry.dept === 'UI 개발팀')).toMatchObject({
      inputTokens: 10, outputTokens: 1, cachedInputTokens: 0,
    });
  });
});
