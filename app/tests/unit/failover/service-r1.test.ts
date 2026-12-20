/**
 * TASK-042-R1 REQ-1: RoleFailoverService 리뷰 반영분 회귀.
 * 코드 M4(역할 재배치 remap) · M5(제안·전원방전 재평가) · 보안 M-3(자동 취임 E-STOP 재확인) · 보안 L-1(반복 실패 로그 억제).
 */
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, HeadFailoverSettings, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { RoleFailoverService, appendHandoverLog, type RoleFailoverChat } from '../../../src/main/failover';

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
  { rank: 'Body', dept: '구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
  { rank: 'Body', dept: 'QA팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
];
const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;

function quota(cli: CliId, over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli, detectedAt: '2026-12-15T09:00:00.000Z', installed: true, loggedIn: true, detectedPlan: 'pro', rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: null }, weekly: null, condition: 'fresh', source: 'cli-live', error: null, ...over,
  };
}
const EXHAUSTED: Partial<CliQuotaPayload> = { condition: 'exhausted', fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: '2026-12-15T14:00:00.000Z' } };
const snaps = (over: Partial<Record<CliId, Partial<CliQuotaPayload>>> = {}): Record<CliId, CliQuotaPayload> =>
  ({ claude: quota('claude', over.claude), codex: quota('codex', over.codex), agy: quota('agy', over.agy), copilot: quota('copilot', over.copilot), deepseek: quota('deepseek', { installed: false, loggedIn: false, ...over.deepseek }), grok: quota('grok', { installed: false, loggedIn: false, ...over.grok }) });

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(opts: { settings?: Partial<HeadFailoverSettings>; swapOk?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-r1-failover-'));
  cleanup.push(root);
  await mkdir(path.join(root, '_ai_hub', '00_plan'), { recursive: true });
  let stopped = false;
  let onBrief: () => void = () => undefined;
  const swaps: string[] = [];
  const chat: RoleFailoverChat = {
    roleRuntime: (_p, roleKey) => ({ cli: ROLES[Number(roleKey.slice(5))]?.cli ?? 'codex', selection: null as ModelSelection | null, sessionId: `s-${roleKey}`, state: 'IDLE_PROMPT', actingSessionKey: null }),
    recentItems: async () => [],
    swapDriverInPlace: vi.fn(async (_p: string, roleKey: string) => {
      swaps.push(roleKey);
      return opts.swapOk === false ? { ok: false, sessionId: null, error: '턴 진행 중이거나 승인 대기 중에는 권한대행으로 전환할 수 없습니다.' } : { ok: true, sessionId: `s-${roleKey}`, error: null };
    }),
    restoreOriginalDriverInPlace: vi.fn(async () => ({ status: 'returned' as const, sessionId: null, error: null })),
  };
  const pushRole = vi.fn();
  const service = new RoleFailoverService({
    chat,
    getProject: async () => ({ id: 'p1', name: 'DEMO', dirPath: root, roles: ROLES, plans: PLANS }),
    settings: async () => ({ headFailover: { enabled: true, takeoverMode: 'confirm', autoReturnOnRecovery: true, candidatePriority: ['agy', 'claude', 'codex', 'copilot'], handoverRecentTurns: 10, ...opts.settings } }),
    quota: () => snaps({ codex: EXHAUSTED }),
    isStopped: () => stopped,
    openProjects: () => ['p1'],
    pushRole, appendLog: appendHandoverLog,
    buildTakeover: async () => { onBrief(); return '브리핑'; },
    buildReturn: async () => '',
  });
  const log = () => readFile(path.join(root, '_ai_hub', '00_plan', 'HANDOVER_LOG.md'), 'utf8').catch(() => '');
  return { service, swaps, pushRole, log, stop: () => { stopped = true; }, setOnBrief: (fn: () => void) => { onBrief = fn; } };
}

describe('M4 역할 재배치(remap) — 권한대행 상태가 role-N 위치 키를 따라간다', () => {
  it('role-2가 대행 중일 때 role-1이 지워져 role-2→role-1로 옮겨지면 상태도 role-1로 옮기고, 지워진 역할 상태는 버린다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-2' });
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1' });
    expect((await t.service.list('p1')).filter((s) => s.status === 'acting').map((s) => s.roleKey).sort()).toEqual(['role-1', 'role-2']);
    t.service.remap('p1', [{ from: 'role-2', to: 'role-1' }], ['role-1']);
    const states = await t.service.list('p1');
    expect(states.find((s) => s.roleKey === 'role-1')).toMatchObject({ status: 'acting', actingProviderSessionKey: 'body-acting:role-2:agy' });
    expect(states.find((s) => s.roleKey === 'role-2')?.status).toBe('normal');
    expect(t.pushRole).toHaveBeenLastCalledWith(expect.objectContaining({ roleKey: 'role-1', status: 'acting' }));
  });

  it('다른 프로젝트의 상태는 건드리지 않는다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1' });
    t.service.remap('other', [], ['role-1']);
    expect((await t.service.list('p1')).find((s) => s.roleKey === 'role-1')?.status).toBe('acting');
  });
});

describe('M5 제안·전원방전 재평가 — 다른 AI가 회복하면 다시 고른다', () => {
  it('all-exhausted였다가 Gemini가 회복하면 같은 갱신에서 takeover-pending(Gemini)으로 바뀐다', async () => {
    const t = await setup();
    const all = snaps({ claude: EXHAUSTED, codex: EXHAUSTED, agy: EXHAUSTED, copilot: EXHAUSTED });
    await t.service.onQuotaUpdated(all);
    expect((await t.service.list('p1')).find((s) => s.roleKey === 'role-1')?.status).toBe('all-exhausted');
    await t.service.onQuotaUpdated(snaps({ claude: EXHAUSTED, codex: EXHAUSTED, copilot: EXHAUSTED }));
    expect((await t.service.list('p1')).find((s) => s.roleKey === 'role-1')).toMatchObject({ status: 'takeover-pending', actingCli: 'agy' });
  });

  it('같은 제안이 반복되면 다시 알리지 않는다', async () => {
    const t = await setup();
    await t.service.onQuotaUpdated(snaps({ codex: EXHAUSTED }));
    const count = t.pushRole.mock.calls.length;
    await t.service.onQuotaUpdated(snaps({ codex: EXHAUSTED }));
    expect(t.pushRole.mock.calls.length).toBe(count);
  });

  it('auto 모드에서 전원방전 뒤 후보가 생기면 바로 취임한다', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' } });
    await t.service.onQuotaUpdated(snaps({ claude: EXHAUSTED, codex: EXHAUSTED, agy: EXHAUSTED, copilot: EXHAUSTED }));
    expect(t.swaps).toEqual([]);
    await t.service.onQuotaUpdated(snaps({ codex: EXHAUSTED }));
    expect(t.swaps.length).toBeGreaterThan(0);
  });
});

describe('보안 M-3 자동 취임 E-STOP 재확인', () => {
  it('브리핑을 만드는 사이 E-STOP이 켜지면 스왑하지 않는다', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' } });
    t.setOnBrief(() => t.stop());
    const result = await t.service.trigger({ projectId: 'p1', roleKey: 'role-1' }, 'auto');
    expect(result.ok).toBe(false);
    expect(t.swaps).toEqual([]);
  });
});

describe('보안 L-1 반복 실패 로그 억제', () => {
  it('같은 사유의 자동 취임 실패는 HANDOVER_LOG에 한 번만 남는다', async () => {
    const t = await setup({ swapOk: false });
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1' });
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1' });
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1' });
    const rows = (await t.log()).split('\n').filter((line) => line.includes('takeover-failed'));
    expect(rows).toHaveLength(1);
  });
});
