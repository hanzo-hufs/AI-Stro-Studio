/**
 * TASK-042 REQ-1 · REQ-4 (DEC-50 · DEC-53 · DEC-56): RoleFailoverService 상태머신.
 * 가짜 ChatService(인플레이스 스왑 결과를 조절)와 실제 state-store · HANDOVER_LOG 기록을 쓴다.
 */
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type { CliQuotaPayload, HeadFailoverSettings, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { requiresHighCostApproval } from '../../../src/main/chat';
import {
  RoleFailoverService, actingSessionKeyFor, appendHandoverLog, createHeadFailoverStateStore, type RoleFailoverChat,
} from '../../../src/main/failover';

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
  { rank: 'Body', dept: '구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
];
const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;
const BRIEF_SECRET = '브리핑 본문 원문은 로그에 남으면 안 됨';

function quota(cli: CliId, over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli, detectedAt: '2026-12-15T09:00:00.000Z', installed: true, loggedIn: true, detectedPlan: 'pro', rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: null }, weekly: null, condition: 'fresh', source: 'cli-live', error: null, ...over,
  };
}
const EXHAUSTED: Partial<CliQuotaPayload> = { condition: 'exhausted', fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: '2026-12-15T14:00:00.000Z' } };
function snapshots(over: Partial<Record<CliId, Partial<CliQuotaPayload>>> = {}): Record<CliId, CliQuotaPayload> {
  return { claude: quota('claude', over.claude), codex: quota('codex', over.codex), agy: quota('agy', over.agy), copilot: quota('copilot', over.copilot), deepseek: quota('deepseek', { installed: false, loggedIn: false, ...over.deepseek }), grok: quota('grok', { installed: false, loggedIn: false, ...over.grok }) };
}

interface FakeRole { cli: CliId; selection: ModelSelection | null; sessionId: string | null; state: SessionState | null; acting: string | null }

function fakeChat() {
  const roles = new Map<string, FakeRole>([
    ['role-0', { cli: 'claude', selection: { model: 'claude-opus-5-5', effort: 'high' }, sessionId: 's-head', state: 'IDLE_PROMPT', acting: null }],
    ['role-1', { cli: 'codex', selection: { model: 'gpt-6.2-sol', effort: 'medium' }, sessionId: 's-body', state: 'IDLE_PROMPT', acting: null }],
  ]);
  let restoreBusy = false;
  const swaps: { roleKey: string; cli: CliId; selection: ModelSelection | null; actingSessionKey: string; allowHighCost: boolean | undefined; brief: string }[] = [];
  const restores: string[] = [];
  const chat: RoleFailoverChat = {
    roleRuntime: (_projectId, roleKey) => {
      const r = roles.get(roleKey);
      return r === undefined ? null : { cli: r.cli, selection: r.selection, sessionId: r.sessionId, state: r.state, actingSessionKey: r.acting };
    },
    recentItems: async () => [{ kind: 'user', id: 'u1', at: '2026-12-15T08:00:00.000Z', turnId: 't1', text: BRIEF_SECRET, origin: 'user' }],
    swapDriverInPlace: vi.fn(async (_projectId: string, roleKey: string, opts) => {
      // 임의 시간 지연 없이 비동기 경계를 만들어 동시 요청 합류를 검증한다.
      await Promise.resolve();
      swaps.push({ roleKey, cli: opts.cli, selection: opts.selection, actingSessionKey: opts.actingSessionKey, allowHighCost: opts.allowHighCost, brief: opts.handoverBrief });
      const r = roles.get(roleKey)!;
      r.cli = opts.cli;
      r.selection = opts.selection;
      r.acting = opts.actingSessionKey;
      return { ok: true, sessionId: r.sessionId, error: null };
    }),
    restoreOriginalDriverInPlace: vi.fn(async (_projectId: string, roleKey: string) => {
      const r = roles.get(roleKey)!;
      if (restoreBusy) return { status: 'pending' as const, sessionId: r.sessionId, error: null };
      restores.push(roleKey);
      r.acting = null;
      r.cli = ROLES[Number(roleKey.slice(5))]!.cli;
      return { status: 'returned' as const, sessionId: r.sessionId, error: null };
    }),
  };
  return { chat, roles, swaps, restores, setRestoreBusy: (v: boolean) => { restoreBusy = v; } };
}

const cleanup: string[] = [];
const cleanupFlushes: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanupFlushes.splice(0).map((flush) => flush()));
  await Promise.all(cleanup.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(opts: {
  settings?: Partial<HeadFailoverSettings>;
  stopped?: boolean;
  quota?: Record<CliId, CliQuotaPayload> | null;
  isQuotaFallbackAvailable?: (cli: CliId) => boolean;
} = {}) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'aistro-failover-user-'));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'aistro-failover-project-'));
  cleanup.push(userData, projectRoot);
  await mkdir(path.join(projectRoot, '_ai_hub', '00_plan'), { recursive: true });
  const fake = fakeChat();
  const store = createHeadFailoverStateStore({ userDataDir: userData });
  const pushRole = vi.fn();
  const notify = vi.fn();
  const errors: unknown[] = [];
  let stopped = opts.stopped === true;
  let current: Record<CliId, CliQuotaPayload> | null = opts.quota === undefined ? snapshots({ claude: EXHAUSTED }) : opts.quota;
  const service = new RoleFailoverService({
    chat: fake.chat,
    getProject: async (id) => id === 'p1' ? { id: 'p1', name: 'DEMO', dirPath: projectRoot, roles: ROLES, plans: PLANS } : null,
    settings: async () => ({ headFailover: { enabled: true, takeoverMode: 'confirm', autoReturnOnRecovery: true, candidatePriority: ['agy', 'claude', 'codex', 'copilot'], handoverRecentTurns: 10, ...opts.settings } }),
    quota: () => current,
    isStopped: () => stopped,
    openProjects: () => ['p1'],
    pushRole, notify, store, appendLog: appendHandoverLog,
    buildTakeover: async () => `취임 브리핑: ${BRIEF_SECRET}`,
    buildReturn: async () => '복귀 브리핑',
    now: () => new Date('2026-12-15T09:30:00.000Z'),
    onError: (_scope, error) => errors.push(error),
    ...(opts.isQuotaFallbackAvailable === undefined ? {} : { isQuotaFallbackAvailable: opts.isQuotaFallbackAvailable }),
  });
  cleanupFlushes.push(() => service.flush());
  const log = () => readFile(path.join(projectRoot, '_ai_hub', '00_plan', 'HANDOVER_LOG.md'), 'utf8').catch(() => '');
  return {
    service, fake, store, pushRole, notify, errors, projectRoot, log,
    setStopped: (v: boolean) => { stopped = v; }, setQuota: (q: Record<CliId, CliQuotaPayload> | null) => { current = q; },
  };
}

describe('REQ-1 사용자 취임 → 인플레이스 핫스왑', () => {
  it('Head: 우선순위·컨디션으로 후보를 골라 동급 모델로 같은 role-0 슬롯에 갈아끼우고, head:/role: 양쪽에 푸시·영속·로그·알림', async () => {
    const t = await setup();
    const result = await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    expect(result.ok).toBe(true);
    expect(t.fake.swaps).toHaveLength(1);
    const swap = t.fake.swaps[0]!;
    expect(swap).toMatchObject({ roleKey: 'role-0', cli: 'agy', actingSessionKey: 'head-acting:agy', allowHighCost: false });
    expect(swap.brief).toContain('취임 브리핑');
    expect(result.state).toMatchObject({ projectId: 'p1', scope: 'Head', roleKey: 'role-0', status: 'acting', originalCli: 'claude', actingCli: 'agy', hotSwapped: true, actingProviderSessionKey: 'head-acting:agy' });
    expect(t.pushRole).toHaveBeenCalledWith(expect.objectContaining({ status: 'acting', roleKey: 'role-0' }));
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));
    expect(t.notify).toHaveBeenCalledWith('DEMO', expect.stringContaining('Claude → Gemini 권한대행 취임'));
    const log = await t.log();
    expect(log).toContain('| Head | takeover | claude | agy |');
    // HANDOVER_LOG에는 메타데이터 1행만: 브리핑·대화 원문 0바이트.
    expect(log).not.toContain(BRIEF_SECRET);
    expect(log).not.toContain('취임 브리핑');
    expect(t.errors).toEqual([]);
  });

  it('Body: 격리 키 body-acting:<roleKey>:<cli>로 갈아끼우고 Body 상태를 저장한다(타 부서 세션과 분리)', async () => {
    const t = await setup({ quota: snapshots({ codex: EXHAUSTED }) });
    const result = await t.service.trigger({ projectId: 'p1', roleKey: 'role-1' });
    expect(result.ok).toBe(true);
    expect(t.fake.swaps[0]).toMatchObject({ roleKey: 'role-1', actingSessionKey: 'body-acting:role-1:agy' });
    expect(actingSessionKeyFor('Body', 'role-1', 'agy')).toBe('body-acting:role-1:agy');
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-1']?.actingProviderSessionKey).toBe('body-acting:role-1:agy'));
    // Head 슬롯은 건드리지 않는다.
    expect(t.fake.roles.get('role-0')?.acting).toBeNull();
  });

  it('같은 역할의 동시 취임은 한 번만 스왑하고, 이미 대행 중인 AI를 명시하면 거절한다', async () => {
    const t = await setup();
    const [a, b] = await Promise.all([t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }), t.service.trigger({ projectId: 'p1', roleKey: 'role-0' })]);
    expect(a.ok && b.ok).toBe(true);
    expect(t.fake.swaps).toHaveLength(1);
    expect(await t.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'agy' }))
      .toMatchObject({ ok: false, state: { actingCli: 'agy' }, error: '선택한 AI가 이미 권한대행 중입니다.' });
    const other = await t.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'codex' });
    expect(other).toMatchObject({ ok: true, state: { status: 'acting', actingCli: 'codex' } });
    expect(t.fake.swaps).toHaveLength(2);
  });

  it('사용자가 고른 후보가 자격이 없으면(방전) 다른 AI로 바꾸지 않고 거절, 원래 AI 자신은 거절', async () => {
    const t = await setup({ quota: snapshots({ claude: EXHAUSTED, codex: EXHAUSTED }) });
    expect((await t.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'codex' })).ok).toBe(false);
    expect((await t.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'claude' })).ok).toBe(false);
    expect(t.fake.swaps).toHaveLength(0);
  });

  it('4-AI 모두 불가면 all-exhausted로 알리고 스왑하지 않는다', async () => {
    const all = snapshots({ claude: EXHAUSTED, codex: EXHAUSTED, agy: EXHAUSTED, copilot: EXHAUSTED });
    const t = await setup({ quota: all });
    const result = await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    expect(result.ok).toBe(false);
    expect(result.state?.status).toBe('all-exhausted');
    expect(t.fake.swaps).toHaveLength(0);
    expect(t.notify).toHaveBeenCalled();
  });
});

describe('REQ-1 G-19 · E-STOP', () => {
  it('자동 취임은 초고비용 원래 모델(Fable)도 high 등급 안전 모델로 낮추고 allowHighCost=false로 시작한다', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' } });
    t.fake.roles.get('role-0')!.selection = { model: 'claude-fable-5-2', effort: 'high' };
    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(t.fake.swaps).toHaveLength(1);
    const swap = t.fake.swaps[0]!;
    expect(swap.allowHighCost).toBe(false);
    expect(swap.selection).not.toBeNull();
    expect(requiresHighCostApproval(swap.cli, null, swap.selection!)).toBe(false);
  });

  it('E-STOP 중에는 자동 취임·자동 원대복귀를 하지 않는다(사용자 클릭은 허용)', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' }, stopped: true });
    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(t.fake.swaps).toHaveLength(0);
    expect((await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto')).ok).toBe(false);
    expect((await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' })).ok).toBe(true);
    await t.service.onQuotaUpdated(snapshots());
    expect(t.fake.restores).toHaveLength(0);
    t.service.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'IDLE_PROMPT');
    expect(t.fake.restores).toHaveLength(0);
  });
});

describe('REQ-1 취임 방식(takeoverMode) · 한도 갱신 감지', () => {
  it('confirm: 실행 중인 역할의 원래 AI가 방전이면 takeover-pending(제안 후보 포함)만 띄우고 스왑하지 않는다', async () => {
    const t = await setup();
    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(t.fake.swaps).toHaveLength(0);
    const head = (await t.service.list('p1')).find((s) => s.roleKey === 'role-0');
    expect(head).toMatchObject({ status: 'takeover-pending', actingCli: 'agy', originalResetsAt: '2026-12-15T14:00:00.000Z' });
    expect(t.pushRole).toHaveBeenCalledWith(expect.objectContaining({ status: 'takeover-pending', actingProviderSessionKey: null }));
    // 제안된 후보로 1클릭 취임.
    expect((await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' })).state?.actingCli).toBe('agy');
    // 원래 AI가 방전에서 벗어나면 제안을 거둔다.
    const t2 = await setup();
    await t2.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    await t2.service.onQuotaUpdated(snapshots());
    expect((await t2.service.headState('p1'))?.status).toBe('normal');
  });

  it('auto: 즉시 취임 · manual: 아무것도 하지 않음 · 꺼짐: 아무것도 하지 않음', async () => {
    const auto = await setup({ settings: { takeoverMode: 'auto' } });
    await auto.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(auto.fake.swaps).toHaveLength(1);
    const manual = await setup({ settings: { takeoverMode: 'manual' } });
    await manual.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(manual.fake.swaps).toHaveLength(0);
    expect((await manual.service.headState('p1'))?.status).toBe('normal');
    const off = await setup({ settings: { enabled: false, takeoverMode: 'auto' } });
    await off.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(off.fake.swaps).toHaveLength(0);
  });

  it('세션이 없는(미시작) 역할은 자동 취임 대상이 아니다', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' } });
    t.fake.roles.get('role-0')!.sessionId = null;
    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(t.fake.swaps).toHaveLength(0);
  });
});

describe('REQ-1 원대복귀: 5% 채터링 방지 · BUSY면 return-pending → IDLE_PROMPT 자동 복귀', () => {
  it('원래 AI 잔여 3%면 복귀하지 않고 5%가 되면 복귀한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    await t.service.onQuotaUpdated(snapshots({ claude: { condition: 'overheated', fiveHour: { windowLabel: '5h', remainingPct: 3, usedPct: 97, resetsAt: null } } }));
    expect(t.fake.restores).toHaveLength(0);
    await t.service.onQuotaUpdated(snapshots({ claude: { condition: 'overheated', fiveHour: { windowLabel: '5h', remainingPct: 5, usedPct: 95, resetsAt: null } } }));
    expect(t.fake.restores).toEqual(['role-0']);
    expect((await t.service.headState('p1'))?.status).toBe('normal');
    expect(await t.log()).toContain('| Head | return | claude | agy |');
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']).toBeUndefined());
  });

  it('대행 턴이 BUSY면 끊지 않고 return-pending, 그 역할이 IDLE_PROMPT가 되면 자동으로 원대복귀한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    t.fake.setRestoreBusy(true);
    await t.service.onQuotaUpdated(snapshots());
    expect((await t.service.headState('p1'))?.status).toBe('return-pending');
    expect(t.pushRole).toHaveBeenCalledWith(expect.objectContaining({ status: 'return-pending' }));
    // 다른 역할의 IDLE은 무시.
    t.service.onChatState({ projectId: 'p1', roleKey: 'role-1' }, 'IDLE_PROMPT');
    t.fake.setRestoreBusy(false);
    t.service.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'BUSY');
    expect(t.fake.restores).toHaveLength(0);
    t.service.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'IDLE_PROMPT');
    await vi.waitFor(() => expect(t.fake.restores).toEqual(['role-0']));
    await vi.waitFor(async () => expect((await t.service.headState('p1'))?.status).toBe('normal'));
  });

  it('autoReturnOnRecovery=false면 자동 복귀하지 않고 사용자 [지금 복귀]만 받는다', async () => {
    const t = await setup({ settings: { autoReturnOnRecovery: false } });
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));
    await t.service.onQuotaUpdated(snapshots());
    expect(t.fake.restores).toHaveLength(0);
    expect((await t.service.returnRole({ projectId: 'p1', roleKey: 'role-0' })).ok).toBe(true);
    expect(t.fake.restores).toEqual(['role-0']);
    expect((await t.service.returnRole({ projectId: 'p1', roleKey: 'role-0' })).ok).toBe(false);
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']).toBeUndefined());
  });
});

describe('REQ-4 AutoDispatch 완주 가능 판단', () => {
  it('담당 AI가 방전이어도 동급 대행 후보가 있으면 완주 가능, 전원 방전이면 불가', async () => {
    const t = await setup({ quota: snapshots({ codex: EXHAUSTED }) });
    expect(t.service.canComplete('p1', PLANS, 'codex')).toBe(true);
    t.setQuota(snapshots({ claude: EXHAUSTED, codex: EXHAUSTED, agy: EXHAUSTED, copilot: EXHAUSTED }));
    expect(t.service.canComplete('p1', PLANS, 'codex')).toBe(false);
    t.setQuota(null);
    expect(t.service.canComplete('p1', PLANS, 'codex')).toBe(true);
  });

  it('Claude Extra Usage가 켜져 있으면 방전에도 canComplete true이고 자동 취임하지 않는다', async () => {
    const t = await setup({
      settings: { takeoverMode: 'auto' },
      quota: snapshots({ claude: EXHAUSTED }),
      isQuotaFallbackAvailable: (cli) => cli === 'claude',
    });
    expect(t.service.canComplete('p1', PLANS, 'claude')).toBe(true);
    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(t.fake.swaps).toHaveLength(0);
    expect((await t.service.headState('p1'))?.status ?? 'normal').toBe('normal');
  });

  it('Claude Extra Usage가 꺼져 있고 전원이 방전되면 canComplete는 false다', async () => {
    const t = await setup({
      quota: snapshots({ claude: EXHAUSTED, codex: EXHAUSTED, agy: EXHAUSTED, copilot: EXHAUSTED }),
      isQuotaFallbackAvailable: () => false,
    });
    expect(t.service.canComplete('p1', PLANS, 'claude')).toBe(false);
  });
});
