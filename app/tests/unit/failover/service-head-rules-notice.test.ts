/**
 * TASK-074 REQ-2 (DEC-86): Head 취임 직후 프로젝트 HEAD_RULES.md를 고정본과 대조해 사용자에게 한 번 알린다.
 * 알림 수단은 서비스가 이미 가진 deps.notify(Windows 알림)·onError뿐이다. 복귀·Body 취임에는 적용하지 않는다.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { RoleFailoverService, type RoleFailoverChat } from '../../../src/main/failover';
import { HEAD_RULES_TEXT } from '../../../src/main/head-rules';

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
  { rank: 'Body', dept: '구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
];
const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;
const TAMPERED = HEAD_RULES_TEXT.replace('45% 이상', '46% 이상');
const NOTICE = 'Head 고정 규칙';

function quota(cli: CliId): CliQuotaPayload {
  return {
    cli, detectedAt: '2026-12-15T09:00:00.000Z', installed: true, loggedIn: true, detectedPlan: 'pro', rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', remainingPct: 80, usedPct: 20, resetsAt: null }, weekly: null, condition: 'fresh', source: 'cli-live', error: null,
  };
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(opts: { readonly notify?: 'none' | 'throws'; readonly onError?: 'throws'; readonly swapFailsOnce?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-notice-'));
  dirs.push(root);
  const plan = path.join(root, '_ai_hub', '00_plan');
  await mkdir(plan, { recursive: true });
  const rulesFile = path.join(plan, 'HEAD_RULES.md');
  const roles = new Map([
    ['role-0', { cli: 'claude' as CliId, acting: null as string | null }],
    ['role-1', { cli: 'codex' as CliId, acting: null as string | null }],
  ]);
  let failSwap = true;
  const chat: RoleFailoverChat = {
    roleRuntime: (_p, roleKey) => {
      const role = roles.get(roleKey);
      return role === undefined ? null : { cli: role.cli, selection: null, sessionId: `s-${roleKey}`, state: 'IDLE_PROMPT', actingSessionKey: role.acting };
    },
    recentItems: async () => [],
    swapDriverInPlace: vi.fn(async (_p: string, roleKey: string, o) => {
      if (opts.swapFailsOnce === true && failSwap) { failSwap = false; return { ok: false, sessionId: null, error: '전환 실패' }; }
      roles.get(roleKey)!.acting = o.actingSessionKey;
      return { ok: true, sessionId: `s-${roleKey}`, error: null };
    }),
    restoreOriginalDriverInPlace: vi.fn(async (_p: string, roleKey: string) => { roles.get(roleKey)!.acting = null; return { status: 'returned' as const, sessionId: `s-${roleKey}`, error: null }; }),
  };
  const notify = vi.fn((_name: string, message: string) => { if (opts.notify === 'throws' && message.includes(NOTICE)) throw new Error('알림 실패'); });
  const onError = vi.fn((scope: string, _error: unknown) => { if (opts.onError === 'throws' && scope === 'failover.headRules') throw new Error('기록 실패'); });
  const snapshots = { claude: quota('claude'), codex: quota('codex'), agy: quota('agy'), copilot: quota('copilot') };
  const service = new RoleFailoverService({
    chat,
    getProject: async (id) => id === 'p1' ? { id: 'p1', name: 'DEMO', dirPath: root, roles: ROLES, plans: PLANS } : null,
    settings: async () => ({}),
    quota: () => snapshots,
    isStopped: () => false,
    openProjects: () => ['p1'],
    pushRole: vi.fn(),
    ...(opts.notify === 'none' ? {} : { notify }),
    onError,
    buildTakeover: async () => '취임 브리핑',
    buildReturn: async () => '복귀 브리핑',
    now: () => new Date('2026-12-15T09:30:00.000Z'),
  });
  const notices = () => notify.mock.calls.filter(([, message]) => String(message).includes(NOTICE));
  const ruleErrors = () => onError.mock.calls.filter(([scope]) => scope === 'failover.headRules');
  const takeHead = () => service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'agy' });
  const returnHead = () => service.returnRole({ projectId: 'p1', roleKey: 'role-0' });
  const write = (content: string) => writeFile(rulesFile, content, 'utf8');
  return { service, notify, onError, notices, ruleErrors, takeHead, returnHead, write, plan, rulesFile, chat };
}

describe('Head 취임 시 고정 규칙 불일치 알림', () => {
  it('정상(고정본과 같음)이면 알림도 오류 기록도 없다', async () => {
    const t = await setup();
    await t.write(HEAD_RULES_TEXT);
    expect((await t.takeHead()).ok).toBe(true);
    expect(t.notices()).toHaveLength(0);
    expect(t.ruleErrors()).toHaveLength(0);
  });

  it('변조된 규칙 파일이면 취임 한 번에 알림 1회와 onError 1회를 남기고 취임은 성공한다', async () => {
    const t = await setup();
    await t.write(TAMPERED);
    const result = await t.takeHead();
    expect(result.ok).toBe(true);
    expect(t.notices()).toHaveLength(1);
    expect(t.notices()[0]![0]).toBe('DEMO');
    expect(t.notices()[0]![1]).toContain('고정본과 다릅니다');
    expect(t.notices()[0]![1]).toContain('고정본을 따릅니다');
    expect(t.ruleErrors()).toHaveLength(1);
    // 변조된 내용은 알림·오류에 담지 않는다.
    const recorded = t.onError.mock.calls.map(([, error]) => (error instanceof Error ? error.message : String(error)));
    expect(recorded.join('\n')).toContain('고정본과 다릅니다');
    expect(JSON.stringify(t.notify.mock.calls) + recorded.join('\n')).not.toContain('46%');
    expect(t.chat.swapDriverInPlace).toHaveBeenCalledTimes(1);
  });

  it('같은 불일치 상태로 다시 취임해도 중복 알림이 없다', async () => {
    const t = await setup();
    await t.write(TAMPERED);
    await t.takeHead();
    await t.returnHead();
    await t.takeHead();
    await t.returnHead();
    await t.takeHead();
    expect(t.notices()).toHaveLength(1);
    expect(t.ruleErrors()).toHaveLength(1);
  });

  it('상태가 바뀌면(정상→변조) 다시 한 번 알린다', async () => {
    const t = await setup();
    await t.write(HEAD_RULES_TEXT);
    await t.takeHead();
    expect(t.notices()).toHaveLength(0);
    await t.returnHead();
    await t.write(TAMPERED);
    await t.takeHead();
    expect(t.notices()).toHaveLength(1);
    await t.returnHead();
    await t.write(HEAD_RULES_TEXT);
    await t.takeHead(); // 정상으로 돌아옴 → 기록 갱신
    await t.returnHead();
    await t.write(TAMPERED);
    await t.takeHead();
    expect(t.notices()).toHaveLength(2);
  });

  it('읽을 수 없으면(폴더로 바뀜) 알림 1회', async () => {
    const t = await setup();
    await mkdir(t.rulesFile);
    expect((await t.takeHead()).ok).toBe(true);
    expect(t.notices()).toHaveLength(1);
    expect(t.notices()[0]![1]).toContain('읽을 수 없');
    expect(t.ruleErrors()).toHaveLength(1);
  });

  it('파일이 없으면(이전 프로젝트) 알리지 않는다', async () => {
    const t = await setup();
    expect((await t.takeHead()).ok).toBe(true);
    expect(t.notices()).toHaveLength(0);
    expect(t.ruleErrors()).toHaveLength(0);
  });

  it('notify가 주입되지 않아도 예외 없이 취임이 성공한다', async () => {
    const t = await setup({ notify: 'none' });
    await t.write(TAMPERED);
    const result = await t.takeHead();
    expect(result.ok).toBe(true);
    expect(t.chat.swapDriverInPlace).toHaveBeenCalledTimes(1);
  });

  it('알림이 실패해도 취임 결과는 바뀌지 않는다', async () => {
    const t = await setup({ notify: 'throws' });
    await t.write(TAMPERED);
    const result = await t.takeHead();
    expect(result.ok).toBe(true);
    expect(result.state?.status).toBe('acting');
    expect(t.chat.swapDriverInPlace).toHaveBeenCalledTimes(1);
    // 던지는 notify가 실제로 호출됐고, 안내 1건 + 알림 실패 1건이 기록됐다.
    expect(t.notices()).toHaveLength(1);
    expect(t.ruleErrors()).toHaveLength(2);
  });

  it('오류 기록(onError)이 던져도 알림은 나가고 취임은 막히지 않는다', async () => {
    const t = await setup({ onError: 'throws' });
    await t.write(TAMPERED);
    const result = await t.takeHead();
    expect(result.ok).toBe(true);
    expect(t.notices()).toHaveLength(1);
    expect(t.chat.swapDriverInPlace).toHaveBeenCalledTimes(1);
  });

  it('알림 뒤 전환이 실패해 다시 취임해도 같은 상태라 중복 알림이 없다', async () => {
    const t = await setup({ swapFailsOnce: true });
    await t.write(TAMPERED);
    const first = await t.takeHead();
    expect(first.ok).toBe(false);
    expect(t.notices()).toHaveLength(1);
    const second = await t.takeHead();
    expect(second.ok).toBe(true);
    expect(t.notices()).toHaveLength(1);
  });

  it('변조에서 읽기 불가로 상태가 바뀌면 다시 알린다', async () => {
    const t = await setup();
    await t.write(TAMPERED);
    await t.takeHead();
    await t.returnHead();
    await rm(t.rulesFile);
    await mkdir(t.rulesFile);
    await t.takeHead();
    expect(t.notices()).toHaveLength(2);
    expect(t.notices()[1]![1]).toContain('읽을 수 없');
  });

  it('복귀에는 적용하지 않는다(취임 시점만)', async () => {
    const t = await setup();
    await t.write(HEAD_RULES_TEXT);
    await t.takeHead();
    await t.write(TAMPERED);
    await t.returnHead();
    expect(t.notices()).toHaveLength(0);
  });

  it('Body 취임에는 적용하지 않는다', async () => {
    const t = await setup();
    await t.write(TAMPERED);
    const result = await t.service.trigger({ projectId: 'p1', roleKey: 'role-1', candidateCli: 'agy' });
    expect(result.ok).toBe(true);
    expect(t.notices()).toHaveLength(0);
  });

  it('취임이 시작되지 못하면(후보 거절) 대조·알림을 하지 않는다', async () => {
    const t = await setup();
    await t.write(TAMPERED);
    const result = await t.service.trigger({ projectId: 'p1', roleKey: 'role-0', candidateCli: 'claude' });
    expect(result.ok).toBe(false);
    expect(t.notices()).toHaveLength(0);
  });
});
