/**
 * TASK-044 REQ-1: 권한대행 상태머신의 방전·복구·재시작·E-STOP 엣지 케이스.
 * 실제 상태 저장소와 원문 기록을 쓰되 ChatService 경계는 가짜로 둔다.
 */
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type { CliQuotaPayload, HeadFailoverSettings, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  RoleFailoverService, appendHandoverLog, createHeadFailoverStateStore, type RoleFailoverChat,
} from '../../../src/main/failover';

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
  { rank: 'Body', dept: '구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
];
const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;
const BRIEF_SECRET = '비공개 인계 원문';
const EXHAUSTED: Partial<CliQuotaPayload> = {
  condition: 'exhausted',
  fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: '2026-12-15T14:00:00.000Z' },
};

function quota(cli: CliId, over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli, detectedAt: '2026-12-15T09:00:00.000Z', installed: true, loggedIn: true, detectedPlan: 'pro', rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: null }, weekly: null, condition: 'fresh', source: 'cli-live', error: null, ...over,
  };
}

function snapshots(over: Partial<Record<CliId, Partial<CliQuotaPayload>>> = {}): Record<CliId, CliQuotaPayload> {
  return {
    claude: quota('claude', over.claude),
    codex: quota('codex', over.codex),
    agy: quota('agy', over.agy),
    copilot: quota('copilot', over.copilot),
    deepseek: quota('deepseek', { installed: false, loggedIn: false, ...over.deepseek }),
    grok: quota('grok', { installed: false, loggedIn: false, ...over.grok }),
  };
}

function allExhausted(): Record<CliId, CliQuotaPayload> {
  return snapshots({ claude: EXHAUSTED, codex: EXHAUSTED, agy: EXHAUSTED, copilot: EXHAUSTED });
}

interface FakeRole {
  cli: CliId;
  selection: ModelSelection | null;
  sessionId: string | null;
  state: SessionState | null;
  acting: string | null;
}

function fakeChat() {
  const roles = new Map<string, FakeRole>([
    ['role-0', { cli: 'claude', selection: { model: 'claude-opus-5-5', effort: 'high' }, sessionId: 's-head', state: 'IDLE_PROMPT', acting: null }],
    ['role-1', { cli: 'codex', selection: { model: 'gpt-6.2-sol', effort: 'medium' }, sessionId: 's-body', state: 'IDLE_PROMPT', acting: null }],
  ]);
  const swaps: string[] = [];
  const restores: string[] = [];
  const chat: RoleFailoverChat = {
    roleRuntime: (_projectId, roleKey) => {
      const role = roles.get(roleKey);
      return role === undefined ? null : { cli: role.cli, selection: role.selection, sessionId: role.sessionId, state: role.state, actingSessionKey: role.acting };
    },
    recentItems: async () => [{ kind: 'user', id: 'secret', at: '2026-12-15T08:00:00.000Z', turnId: 'turn-secret', text: BRIEF_SECRET, origin: 'user' }],
    swapDriverInPlace: vi.fn(async (_projectId: string, roleKey: string, opts) => {
      swaps.push(roleKey);
      const role = roles.get(roleKey)!;
      role.cli = opts.cli;
      role.selection = opts.selection;
      role.acting = opts.actingSessionKey;
      return { ok: true, sessionId: role.sessionId, error: null };
    }),
    restoreOriginalDriverInPlace: vi.fn(async (_projectId: string, roleKey: string) => {
      const role = roles.get(roleKey)!;
      if (role.state === 'BUSY') return { status: 'pending' as const, sessionId: role.sessionId, error: null };
      restores.push(roleKey);
      role.acting = null;
      role.cli = ROLES[Number(roleKey.slice(5))]!.cli;
      return { status: 'returned' as const, sessionId: role.sessionId, error: null };
    }),
  };
  return { chat, roles, swaps, restores };
}

const cleanup: string[] = [];
const cleanupFlushes: (() => Promise<unknown>)[] = [];
function trackCleanup(service: RoleFailoverService): RoleFailoverService {
  cleanupFlushes.push(() => service.flush());
  return service;
}

afterEach(async () => {
  await Promise.all(cleanupFlushes.splice(0).map((flush) => flush()));
  await Promise.all(cleanup.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function setup(opts: {
  readonly settings?: Partial<HeadFailoverSettings>;
  readonly stopped?: boolean;
  readonly quota?: Record<CliId, CliQuotaPayload> | null;
} = {}) {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'aistro-edge-user-'));
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'aistro-edge-project-'));
  cleanup.push(userDataDir, projectRoot);
  await mkdir(path.join(projectRoot, '_ai_hub', '00_plan'), { recursive: true });

  const fake = fakeChat();
  const store = createHeadFailoverStateStore({ userDataDir });
  const pushRole = vi.fn();
  const notify = vi.fn();
  let stopped = opts.stopped === true;
  let current = opts.quota === undefined ? snapshots({ claude: EXHAUSTED }) : opts.quota;
  const createService = (activeStore = store) => trackCleanup(new RoleFailoverService({
    chat: fake.chat,
    getProject: async (id) => id === 'p1' ? { id: 'p1', name: 'DEMO', dirPath: projectRoot, roles: ROLES, plans: PLANS } : null,
    settings: async () => ({
      headFailover: {
        enabled: true, takeoverMode: 'confirm', autoReturnOnRecovery: true,
        candidatePriority: ['agy', 'claude', 'codex', 'copilot'], handoverRecentTurns: 10, ...opts.settings,
      },
    }),
    quota: () => current,
    isStopped: () => stopped,
    openProjects: () => ['p1'],
    pushRole, notify, store: activeStore, appendLog: appendHandoverLog,
    buildTakeover: async () => `취임 브리핑: ${BRIEF_SECRET}`,
    buildReturn: async () => '복귀 브리핑',
    now: () => new Date('2026-12-15T09:30:00.000Z'),
  }));
  const log = () => readFile(path.join(projectRoot, '_ai_hub', '00_plan', 'HANDOVER_LOG.md'), 'utf8').catch(() => '');
  return {
    service: createService(), createService, store, userDataDir, fake, pushRole, notify, log,
    setStopped: (value: boolean) => { stopped = value; },
    setRoleState: (roleKey: string, state: SessionState) => { fake.roles.get(roleKey)!.state = state; },
    setQuota: (value: Record<CliId, CliQuotaPayload> | null) => { current = value; },
  };
}

describe('4-AI 전원 방전 엣지', () => {
  it('자동 모드에서도 대행 후보가 없으면 핫스왑 없이 원래 역할과 비공개 기록을 유지한다', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' }, quota: allExhausted() });

    await t.service.onQuotaUpdated(allExhausted());

    expect((await t.service.headState('p1'))?.status).toBe('all-exhausted');
    expect(t.fake.swaps).toHaveLength(0);
    expect(t.fake.roles.get('role-0')).toMatchObject({ cli: 'claude', acting: null });
    expect(await t.log()).not.toContain(BRIEF_SECRET);
  });

  it('사용자 취임도 전원 방전 시 거절하고 안내하며 핫스왑을 시작하지 않는다', async () => {
    const t = await setup({ quota: allExhausted() });

    const result = await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });

    expect(result).toMatchObject({ ok: false, state: { status: 'all-exhausted' } });
    expect(t.fake.swaps).toHaveLength(0);
    expect(t.notify).toHaveBeenCalledWith('DEMO', expect.stringContaining('대행 가능한 AI가 없어'));
    expect(await t.log()).not.toContain(BRIEF_SECRET);
  });
});

describe('원래 AI 복구 중 대상 세션이 BUSY인 엣지', () => {
  it('BUSY 세션 복구는 return-pending으로 대기하고 IDLE_PROMPT 뒤 복귀한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    t.setRoleState('role-0', 'BUSY');

    await t.service.onQuotaUpdated(snapshots());
    expect((await t.service.headState('p1'))?.status).toBe('return-pending');
    expect(t.fake.restores).toHaveLength(0);
    t.setRoleState('role-0', 'IDLE_PROMPT');
    t.service.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'IDLE_PROMPT');
    await vi.waitFor(() => expect(t.fake.restores).toEqual(['role-0']));
    await vi.waitFor(async () => expect((await t.service.headState('p1'))?.status).toBe('normal'));
  });

  it('FO-01: 복구 대기 중 반복 한도 갱신은 복귀 시도를 중복 호출하지 않는다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    t.setRoleState('role-0', 'BUSY');

    await t.service.onQuotaUpdated(snapshots());
    await t.service.onQuotaUpdated(snapshots());

    expect(t.fake.chat.restoreOriginalDriverInPlace).toHaveBeenCalledTimes(1);
  });

  it('FO-01: 복귀 시도가 실패하면 잠기지 않고 다음 한도 갱신에서 다시 시도한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    const restore = vi.mocked(t.fake.chat.restoreOriginalDriverInPlace);
    restore.mockResolvedValueOnce({ status: 'error', sessionId: null, error: '일시 오류' });

    await t.service.onQuotaUpdated(snapshots());
    expect((await t.service.headState('p1'))?.status).toBe('acting');
    expect(restore).toHaveBeenCalledTimes(1);

    await t.service.onQuotaUpdated(snapshots());
    expect(restore).toHaveBeenCalledTimes(2);
    expect((await t.service.headState('p1'))?.status).toBe('normal');
  });

  it('FO-01: 복귀 시도가 예외로 끝나도 잠기지 않고 다음 갱신에서 다시 시도한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    const restore = vi.mocked(t.fake.chat.restoreOriginalDriverInPlace);
    restore.mockRejectedValueOnce(new Error('연결 끊김'));

    await t.service.onQuotaUpdated(snapshots());
    await t.service.onQuotaUpdated(snapshots());

    expect(restore).toHaveBeenCalledTimes(2);
    expect((await t.service.headState('p1'))?.status).toBe('normal');
  });

  it('FO-01: 복귀 대기 중이던 세션이 유휴가 되면 한도 갱신 없이도 복귀를 재시도한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    t.setRoleState('role-0', 'BUSY');
    await t.service.onQuotaUpdated(snapshots());
    await t.service.onQuotaUpdated(snapshots());
    expect(t.fake.chat.restoreOriginalDriverInPlace).toHaveBeenCalledTimes(1);

    t.setRoleState('role-0', 'IDLE_PROMPT');
    t.service.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'IDLE_PROMPT');

    await vi.waitFor(() => expect(t.fake.restores).toEqual(['role-0']));
    expect(t.fake.chat.restoreOriginalDriverInPlace).toHaveBeenCalledTimes(2);
  });

  it('FO-01: 한 역할이 복귀 대기 중이어도 다른 역할의 복귀는 막지 않는다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1', candidateCli: 'agy' }, 'auto');
    t.setRoleState('role-0', 'BUSY');

    await t.service.onQuotaUpdated(snapshots());
    await t.service.onQuotaUpdated(snapshots());

    expect(t.fake.restores).toEqual(['role-1']);
    const calls = vi.mocked(t.fake.chat.restoreOriginalDriverInPlace).mock.calls.map(([, roleKey]) => roleKey);
    expect(calls.filter((roleKey) => roleKey === 'role-0')).toHaveLength(1);
    expect(calls.filter((roleKey) => roleKey === 'role-1')).toHaveLength(1);
    expect((await t.service.headState('p1'))?.status).toBe('return-pending');
  });

  it('FO-01: 사용자가 누르는 원대복귀는 복귀 대기 중에도 막히지 않는다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    t.setRoleState('role-0', 'BUSY');
    await t.service.onQuotaUpdated(snapshots());
    await t.service.onQuotaUpdated(snapshots());
    // 자동 경로는 가드로 막혀 있다(호출 1회). 그래도 사용자 클릭은 통과해야 한다.
    expect(t.fake.chat.restoreOriginalDriverInPlace).toHaveBeenCalledTimes(1);
    t.setRoleState('role-0', 'IDLE_PROMPT');

    const result = await t.service.returnRole({ projectId: 'p1', roleKey: 'role-0' });

    expect(t.fake.chat.restoreOriginalDriverInPlace).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(true);
    expect(t.fake.restores).toEqual(['role-0']);
    expect((await t.service.headState('p1'))?.status).toBe('normal');
  });

  it('FO-01: E-STOP 중 버려진 유휴 신호 때문에 복귀 대기가 영구히 고착되지 않는다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    t.setRoleState('role-0', 'BUSY');
    await t.service.onQuotaUpdated(snapshots());
    expect((await t.service.headState('p1'))?.status).toBe('return-pending');

    t.setStopped(true);
    t.setRoleState('role-0', 'IDLE_PROMPT');
    t.service.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'IDLE_PROMPT');
    expect(t.fake.restores).toHaveLength(0);

    t.setStopped(false);
    await t.service.onQuotaUpdated(snapshots());

    expect(t.fake.restores).toEqual(['role-0']);
    expect((await t.service.headState('p1'))?.status).toBe('normal');
  });
});

describe('앱 재시작 상태 복원 엣지', () => {
  it('FO-02: 저장된 대행 상태를 다시 연 서비스가 복귀 경로를 이어간다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));

    const reopenedStore = createHeadFailoverStateStore({ userDataDir: t.userDataDir });
    expect((await reopenedStore.getRoleFailovers('p1'))['role-0']?.status).toBe('acting');
    const restartedService = t.createService(reopenedStore);
    expect((await restartedService.returnRole({ projectId: 'p1', roleKey: 'role-0' })).ok).toBe(true);
  });

  it('FO-02: 재시작한 서비스는 저장된 Head·Body 대행 상태를 normal로 오판하지 않는다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1', candidateCli: 'agy' });
    await vi.waitFor(async () => {
      expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting');
      expect(Object.keys(await t.store.getRoleFailovers('p1')).sort()).toEqual(['role-0', 'role-1']);
    });

    const restarted = t.createService(createHeadFailoverStateStore({ userDataDir: t.userDataDir }));
    const list = await restarted.list('p1');

    expect(list.map((state) => [state.roleKey, state.status, state.actingCli])).toEqual([
      ['role-0', 'acting', 'agy'],
      ['role-1', 'acting', 'agy'],
    ]);
    expect((await restarted.headState('p1'))).toMatchObject({ status: 'acting', actingCli: 'agy' });
  });

  it('FO-02: 재시작 뒤 첫 한도 갱신만으로도 대행 중이던 역할이 자동 복귀한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));
    const restarted = t.createService(createHeadFailoverStateStore({ userDataDir: t.userDataDir }));

    await restarted.onQuotaUpdated(snapshots());

    expect(t.fake.restores).toEqual(['role-0']);
    expect((await restarted.headState('p1'))?.status).toBe('normal');
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']).toBeUndefined());
  });

  it('수동 대행은 재시작 후 한도 갱신에도 유지되고 사용자가 요청하면 복귀한다', async () => {
    const t = await setup();
    expect((await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' })).ok).toBe(true);
    await t.service.flush();
    const restarted = t.createService(createHeadFailoverStateStore({ userDataDir: t.userDataDir }));

    await restarted.onQuotaUpdated(snapshots());

    expect(t.fake.restores).toHaveLength(0);
    expect((await restarted.headState('p1'))?.status).toBe('acting');
    t.setRoleState('role-0', 'BUSY');
    expect((await restarted.returnRole({ projectId: 'p1', roleKey: 'role-0' })).state?.status).toBe('return-pending');
    t.setRoleState('role-0', 'IDLE_PROMPT');
    restarted.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'IDLE_PROMPT');
    await vi.waitFor(() => expect(t.fake.restores).toEqual(['role-0']));
  });

  it('FO-02: 복귀 대기(return-pending)였던 상태도 재시작 뒤 유휴 신호로 복귀를 이어간다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' }, 'auto');
    t.setRoleState('role-0', 'BUSY');
    await t.service.onQuotaUpdated(snapshots());
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('return-pending'));
    const restarted = t.createService(createHeadFailoverStateStore({ userDataDir: t.userDataDir }));
    expect((await restarted.headState('p1'))?.status).toBe('return-pending');

    t.setRoleState('role-0', 'IDLE_PROMPT');
    restarted.onChatState({ projectId: 'p1', roleKey: 'role-0' }, 'IDLE_PROMPT');

    await vi.waitFor(() => expect(t.fake.restores).toEqual(['role-0']));
    await vi.waitFor(async () => expect((await restarted.headState('p1'))?.status).toBe('normal'));
  });

  it('FO-02: 로드 중 동시 호출은 같은 저장소 읽기에 합류하고 대행 상태를 모두 본다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));
    const reopenedStore = createHeadFailoverStateStore({ userDataDir: t.userDataDir });
    const roleReads = vi.spyOn(reopenedStore, 'getRoleFailovers');
    const restarted = t.createService(reopenedStore);

    const [list, head, again] = await Promise.all([
      restarted.list('p1'), restarted.headState('p1'), restarted.list('p1'),
    ]);

    expect(list[0]?.status).toBe('acting');
    expect(again[0]?.status).toBe('acting');
    expect(head?.status).toBe('acting');
    expect(roleReads).toHaveBeenCalledTimes(1);
    await restarted.list('p1');
    expect(roleReads).toHaveBeenCalledTimes(1);
  });

  it('FO-02: 로드 중 동시에 들어온 복귀 요청은 한 번의 시도로 합류한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));
    const restarted = t.createService(createHeadFailoverStateStore({ userDataDir: t.userDataDir }));

    const [first, second] = await Promise.all([
      restarted.returnRole({ projectId: 'p1', roleKey: 'role-0' }),
      restarted.returnRole({ projectId: 'p1', roleKey: 'role-0' }),
    ]);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(t.fake.chat.restoreOriginalDriverInPlace).toHaveBeenCalledTimes(1);
    expect((await restarted.headState('p1'))?.status).toBe('normal');
  });

  it('FO-02: 저장 파일이 손상돼 있어도 서비스는 빈 상태로 시작하고 복귀 요청을 안전하게 거절한다', async () => {
    const t = await setup();
    await writeFile(path.join(t.userDataDir, 'head-failover.json'), '{invalid', 'utf8');
    const service = t.createService(createHeadFailoverStateStore({ userDataDir: t.userDataDir }));

    const list = await service.list('p1');

    expect(list.map((state) => state.status)).toEqual(['normal', 'normal']);
    expect((await service.returnRole({ projectId: 'p1', roleKey: 'role-0' })).ok).toBe(false);
    expect(t.fake.chat.restoreOriginalDriverInPlace).not.toHaveBeenCalled();
    expect((await readdir(t.userDataDir)).some((name) => name.startsWith('head-failover.corrupt-'))).toBe(true);
  });

  it('FO-02: 저장 파일이 없으면 서비스는 모든 역할을 normal로 시작한다', async () => {
    const t = await setup();
    const emptyDir = await mkdtemp(path.join(os.tmpdir(), 'aistro-edge-empty-'));
    cleanup.push(emptyDir);
    const service = t.createService(createHeadFailoverStateStore({ userDataDir: emptyDir }));

    expect((await service.list('p1')).map((state) => state.status)).toEqual(['normal', 'normal']);
    expect((await service.headState('p1'))?.status).toBe('normal');
  });

  it('FO-02: 저장소 읽기가 실패해도 서비스는 빈 상태로 계속 동작하고 오류를 알린다', async () => {
    const t = await setup();
    const onError = vi.fn();
    const brokenStore = {
      setRoleFailover: async () => undefined,
      getRoleFailovers: async () => { throw new Error('읽기 실패'); },
    };
    const service = new RoleFailoverService({
      chat: t.fake.chat,
      getProject: async () => ({ id: 'p1', name: 'DEMO', dirPath: os.tmpdir(), roles: ROLES, plans: PLANS }),
      settings: async () => ({}), quota: () => null, isStopped: () => false, openProjects: () => ['p1'],
      pushRole: vi.fn(), store: brokenStore, onError,
    });

    expect((await service.list('p1')).map((state) => state.status)).toEqual(['normal', 'normal']);
    expect(onError).toHaveBeenCalledWith('failover.rehydrate', expect.any(Error));
  });

  it('FO-02: 실제 재시작처럼 ChatService가 대행을 모르면 복귀 요청이 not-acting으로 정리되어 normal이 된다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));
    const restoreAfterRestart = vi.fn(async () => ({ status: 'not-acting' as const, sessionId: null, error: null }));
    const restarted = trackCleanup(new RoleFailoverService({
      chat: { ...t.fake.chat, restoreOriginalDriverInPlace: restoreAfterRestart },
      getProject: async () => ({ id: 'p1', name: 'DEMO', dirPath: os.tmpdir(), roles: ROLES, plans: PLANS }),
      settings: async () => ({}), quota: () => null, isStopped: () => false, openProjects: () => ['p1'],
      pushRole: vi.fn(), notify: t.notify, store: createHeadFailoverStateStore({ userDataDir: t.userDataDir }),
    }));
    t.notify.mockClear();

    expect((await restarted.headState('p1'))?.status).toBe('acting');
    const result = await restarted.returnRole({ projectId: 'p1', roleKey: 'role-0' });

    expect(result).toMatchObject({ ok: true, state: { status: 'normal' } });
    expect(restoreAfterRestart).toHaveBeenCalledTimes(1);
    expect(t.notify).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']).toBeUndefined());
  });

  it('FO-02: 저장소 읽기 실패는 잠시 다시 읽지 않다가 시간이 지나면 다시 시도해 복원한다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-0' });
    await vi.waitFor(async () => expect((await t.store.getRoleFailovers('p1'))['role-0']?.status).toBe('acting'));
    const reopened = createHeadFailoverStateStore({ userDataDir: t.userDataDir });
    const read = vi.spyOn(reopened, 'getRoleFailovers').mockRejectedValueOnce(new Error('읽기 실패'));
    const onError = vi.fn();
    let clock = Date.parse('2026-12-15T09:30:00.000Z');
    const service = new RoleFailoverService({
      chat: t.fake.chat,
      getProject: async () => ({ id: 'p1', name: 'DEMO', dirPath: os.tmpdir(), roles: ROLES, plans: PLANS }),
      settings: async () => ({}), quota: () => null, isStopped: () => false, openProjects: () => ['p1'],
      pushRole: vi.fn(), store: reopened, onError, now: () => new Date(clock),
    });

    expect((await service.headState('p1'))?.status).toBe('normal');
    expect((await service.headState('p1'))?.status).toBe('normal');
    expect(read).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);

    clock += 31_000;
    expect((await service.headState('p1'))?.status).toBe('acting');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('FO-02: 재시작 전에 이미 재배치된 역할(삭제·이동)은 저장 기록을 새 위치로 옮기거나 버린다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1', candidateCli: 'agy' });
    await vi.waitFor(async () => expect(Object.keys(await t.store.getRoleFailovers('p1'))).toEqual(['role-1']));
    const afterRemap: readonly ProjectRoleSpec[] = [ROLES[1]!];
    const fresh = () => createHeadFailoverStateStore({ userDataDir: t.userDataDir });
    const makeService = (store: ReturnType<typeof fresh>, roles: readonly ProjectRoleSpec[]) => trackCleanup(new RoleFailoverService({
      chat: t.fake.chat,
      getProject: async () => ({ id: 'p1', name: 'DEMO', dirPath: os.tmpdir(), roles, plans: PLANS }),
      settings: async () => ({}), quota: () => null, isStopped: () => false, openProjects: () => ['p1'],
      pushRole: vi.fn(), store,
    }));

    // 지휘실(role-0)을 지워 Body가 role-1 → role-0으로 당겨진다. 서비스는 재시작 직후라 아직 저장 기록을 읽기 전이다.
    const restarted = makeService(fresh(), afterRemap);
    restarted.remap('p1', [{ from: 'role-1', to: 'role-0' }], ['role-0']);

    const list = await restarted.list('p1');
    expect(list.map((state) => [state.roleKey, state.status, state.actingCli])).toEqual([['role-0', 'acting', 'agy']]);
    await vi.waitFor(async () => expect(Object.keys(await fresh().getRoleFailovers('p1'))).toEqual(['role-0']));

    // 다시 한 번 재시작해도 저장 기록은 새 위치 기준이라 같은 결과다(옛 role-1 기록은 남지 않는다).
    const again = makeService(fresh(), afterRemap);
    expect((await again.list('p1')).map((state) => [state.roleKey, state.status])).toEqual([['role-0', 'acting']]);
  });

  it('FO-02: 이미 불러온 서비스에서 역할이 삭제되면 저장 기록도 지워 재시작 뒤 유령 상태가 없다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1', candidateCli: 'agy' });
    await vi.waitFor(async () => expect(Object.keys(await t.store.getRoleFailovers('p1'))).toEqual(['role-1']));

    t.service.remap('p1', [], ['role-1']);

    await vi.waitFor(async () => expect(await t.store.getRoleFailovers('p1')).toEqual({}));
    const restarted = t.createService(createHeadFailoverStateStore({ userDataDir: t.userDataDir }));
    expect((await restarted.list('p1')).map((state) => state.status)).toEqual(['normal', 'normal']);
  });

  it('FO-02: 역할 구성이 달라졌으면(원래 AI 불일치) 저장된 대행 상태를 적용하지 않는다', async () => {
    const t = await setup();
    await t.service.trigger({ projectId: 'p1', roleKey: 'role-1', candidateCli: 'agy' });
    await vi.waitFor(async () => expect(Object.keys(await t.store.getRoleFailovers('p1'))).toEqual(['role-1']));
    const changedRoles: readonly ProjectRoleSpec[] = [ROLES[0]!, { ...ROLES[1]!, cli: 'copilot' }];
    const service = trackCleanup(new RoleFailoverService({
      chat: t.fake.chat,
      getProject: async () => ({ id: 'p1', name: 'DEMO', dirPath: os.tmpdir(), roles: changedRoles, plans: PLANS }),
      settings: async () => ({}), quota: () => null, isStopped: () => false, openProjects: () => ['p1'],
      pushRole: vi.fn(), store: createHeadFailoverStateStore({ userDataDir: t.userDataDir }),
    }));

    expect((await service.list('p1')).map((state) => state.status)).toEqual(['normal', 'normal']);
  });

  it('저장 파일이 없으면 안전한 빈 상태로 시작한다', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'aistro-edge-missing-'));
    cleanup.push(userDataDir);
    const store = createHeadFailoverStateStore({ userDataDir });

    expect(await store.load()).toEqual({ schemaVersion: 2, projects: {} });
    expect(await store.getRoleFailovers('p1')).toEqual({});
  });

  it('손상된 저장 파일은 격리하고 유효한 빈 상태로 복구한다', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'aistro-edge-corrupt-'));
    cleanup.push(userDataDir);
    await writeFile(path.join(userDataDir, 'head-failover.json'), '{invalid', 'utf8');
    const store = createHeadFailoverStateStore({ userDataDir });

    expect(await store.load()).toEqual({ schemaVersion: 2, projects: {} });
    expect(JSON.parse(await readFile(path.join(userDataDir, 'head-failover.json'), 'utf8'))).toEqual({ schemaVersion: 2, projects: {} });
    expect((await readdir(userDataDir)).some((name) => name.startsWith('head-failover.corrupt-'))).toBe(true);
  });
});

describe('E-STOP 권한대행 차단 엣지', () => {
  it('E-STOP 상태의 자동 취임은 후보 스왑 없이 대기하고 해제 뒤 재개한다', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' }, stopped: true });

    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(t.fake.swaps).toHaveLength(0);
    expect((await t.service.headState('p1'))?.status).toBe('normal');

    t.setStopped(false);
    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect(t.fake.swaps).toEqual(['role-0']);
    expect((await t.service.headState('p1'))?.status).toBe('acting');
  });

  it('E-STOP은 자동 복귀도 멈추며 해제 후 원래 AI 복귀를 재개한다', async () => {
    const t = await setup({ settings: { takeoverMode: 'auto' } });
    await t.service.onQuotaUpdated(snapshots({ claude: EXHAUSTED }));
    expect((await t.service.headState('p1'))?.status).toBe('acting');

    t.setStopped(true);
    await t.service.onQuotaUpdated(snapshots());
    expect(t.fake.chat.restoreOriginalDriverInPlace).not.toHaveBeenCalled();
    expect((await t.service.headState('p1'))?.status).toBe('acting');

    t.setStopped(false);
    await t.service.onQuotaUpdated(snapshots());
    expect(t.fake.restores).toEqual(['role-0']);
    expect((await t.service.headState('p1'))?.status).toBe('normal');
  });
});
