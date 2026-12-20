import { describe, expect, it, vi } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, PersonalPlansConfig } from '../../../contracts/ipc-channels';
import { RoleFailoverService, type RoleFailoverChat } from '../../../src/main/failover/role-failover-service';

const base = { projectId: 'p1', roleKey: 'role-0' };
const plans = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' } as const;

function fixture(projectPlans: PersonalPlansConfig = plans, uninstalled?: CliId) {
  const swap = vi.fn<RoleFailoverChat['swapDriverInPlace']>(async () => ({ ok: true, sessionId: 's1', error: null }));
  const quota = (cli: CliId): CliQuotaPayload => ({
    cli, detectedAt: '2026-12-17T00:00:00Z', installed: cli !== uninstalled, loggedIn: true,
    detectedPlan: null, rawPlanLabel: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null,
  });
  const service = new RoleFailoverService({
    chat: {
      roleRuntime: () => ({ cli: 'claude', selection: null, sessionId: 's1', state: 'IDLE_PROMPT', actingSessionKey: null }),
      recentItems: async () => [],
      swapDriverInPlace: swap,
      restoreOriginalDriverInPlace: async () => ({ status: 'returned', sessionId: 's1', error: null }),
    },
    getProject: async () => ({ id: 'p1', name: '테스트', dirPath: '.', plans: projectPlans, roles: [
      { rank: 'Body', dept: 'QA', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
    ] }),
    settings: async () => ({}), isStopped: () => false, openProjects: () => ['p1'],
    quota: () => ({ claude: quota('claude'), agy: quota('agy'), codex: quota('codex'), copilot: quota('copilot') }),
    pushRole: () => undefined, buildTakeover: async () => '',
  });
  return { service, swap };
}

describe('Body 수동 권한대행', () => {
  it('명시한 후보와 선택값을 추천 모델로 덮어쓰지 않는다', async () => {
    const { service, swap } = fixture();
    const selection = { model: 'gemini-4-hydrogen', effort: 'low' };
    const result = await service.trigger({ ...base, candidateCli: 'agy', selection });
    expect(result).toMatchObject({ ok: true, state: { actingCli: 'agy', actingModel: selection } });
    expect(swap).toHaveBeenCalledWith('p1', 'role-0', expect.objectContaining({ cli: 'agy', selection, allowHighCost: false }));
  });

  it('초고비용 선택은 사용자 동의가 있을 때만 전환한다', async () => {
    const { service, swap } = fixture();
    const selection = { model: 'gpt-6.2-astra', effort: 'medium' };
    const request = { ...base, candidateCli: 'codex' as const, selection };
    expect(await service.trigger(request)).toMatchObject({ ok: false, error: expect.stringContaining('G-19') });
    expect(swap).not.toHaveBeenCalled();
    expect((await service.trigger({ ...request, allowHighCost: true })).ok).toBe(true);
    expect(swap).toHaveBeenCalledWith('p1', 'role-0', expect.objectContaining({ cli: 'codex', selection, allowHighCost: true }));
  });

  it('원래 AI, 꺼진 AI, 미설치 AI를 각각 설명하고 전환하지 않는다', async () => {
    const { service, swap } = fixture({ ...plans, gemini: 'disabled' }, 'codex');
    for (const [candidateCli, error] of [['claude', '같은 AI'], ['agy', '꺼져'], ['codex', '설치되어 있지']] as const) {
      expect(await service.trigger({ ...base, candidateCli })).toMatchObject({ ok: false, error: expect.stringContaining(error) });
    }
    expect(swap).not.toHaveBeenCalled();
  });
});
