import { describe, expect, it, vi } from 'vitest';
import { RoleFailoverService, type RoleFailoverChat, type RoleFailoverProject } from '../../../src/main/failover/role-failover-service';

const project: RoleFailoverProject = {
  id: 'p1', name: '테스트', dirPath: '.',
  roles: [
    { rank: 'Head', dept: '지휘', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
    { rank: 'Body', dept: '구현', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
  ],
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', grok: 'pro' },
};

function setup() {
  const swap = vi.fn<RoleFailoverChat['swapDriverInPlace']>()
    .mockResolvedValue({ ok: true, sessionId: 'session', error: null });
  const restore = vi.fn<RoleFailoverChat['restoreOriginalDriverInPlace']>()
    .mockResolvedValue({ status: 'returned', sessionId: 'session', error: null });
  const appendLog = vi.fn(async () => undefined);
  const service = new RoleFailoverService({
    getProject: async () => project,
    settings: async () => ({}),
    quota: () => null,
    isStopped: () => false,
    openProjects: () => [project.id],
    chat: { roleRuntime: () => null, recentItems: async () => [], swapDriverInPlace: swap, restoreOriginalDriverInPlace: restore },
    pushRole: () => undefined,
    buildTakeover: async () => '취임 브리핑',
    buildReturn: async () => '복귀 브리핑',
    appendLog,
  });
  return { service, swap, restore, appendLog };
}

describe('TASK-210 대행 중 같은 AI 및 원래 AI 요청', () => {
  it.each([{ roleKey: 'role-0', originalCli: 'claude' }, { roleKey: 'role-1', originalCli: 'codex' }] as const)(
    '$roleKey: 동일 AI 및 비활성 후보는 기존 대행을 유지하고 원래 AI는 복귀한다',
    async ({ roleKey, originalCli }) => {
      const { service, swap, restore } = setup();
      const request = { projectId: project.id, roleKey };
      const initial = await service.trigger({ ...request, candidateCli: 'agy' });
      expect(initial.ok).toBe(true);
      expect(await service.trigger({ ...request, candidateCli: 'agy' })).toMatchObject({ ok: false, state: initial.state });
      expect(await service.trigger({ ...request, candidateCli: 'copilot' })).toMatchObject({
        ok: false, state: initial.state, error: '선택한 AI는 요금제 설정에서 꺼져 있습니다.',
      });
      expect(swap).toHaveBeenCalledTimes(1);
      expect(restore).not.toHaveBeenCalled();

      const result = await service.trigger({ ...request, candidateCli: originalCli });
      expect(result).toMatchObject({ ok: true, state: { status: 'normal', originalCli, actingCli: null } });
      expect(restore).toHaveBeenCalledExactlyOnceWith(project.id, roleKey, { returnBrief: '복귀 브리핑' });
    },
  );

  it('대행이 바쁘면 원래 AI 요청을 기존 복귀 경로로 예약한다', async () => {
    const { service, restore } = setup();
    const request = { projectId: project.id, roleKey: 'role-0' };
    await service.trigger({ ...request, candidateCli: 'agy' });
    restore.mockResolvedValueOnce({ status: 'pending', sessionId: 'session', error: null });
    expect(await service.trigger({ ...request, candidateCli: 'claude' })).toMatchObject({
      ok: true, state: { status: 'return-pending', actingCli: 'agy' },
    });
    service.onChatState(request, 'IDLE_PROMPT');
    await vi.waitFor(async () => expect(await service.headState(project.id)).toMatchObject({ status: 'normal' }));
  });

  it.each([{ roleKey: 'role-0', replacement: 'codex' }, { roleKey: 'role-1', replacement: 'claude' }] as const)(
    '$roleKey: 다른 대행 AI로 바로 전환하고 인계 및 로그를 남긴다', async ({ roleKey, replacement }) => {
      const { service, swap, restore, appendLog } = setup();
      const request = { projectId: project.id, roleKey };
      await service.trigger({ ...request, candidateCli: 'agy' });
      expect(await service.trigger({ ...request, candidateCli: replacement })).toMatchObject({
        ok: true, state: { status: 'acting', actingCli: replacement },
      });
      expect(swap).toHaveBeenLastCalledWith(project.id, roleKey, expect.objectContaining({
        cli: replacement, replaceActing: true, handoverBrief: '취임 브리핑',
      }));
      expect(restore).not.toHaveBeenCalled();
      expect(appendLog).toHaveBeenLastCalledWith(expect.objectContaining({
        entry: expect.objectContaining({ event: 'takeover', reason: expect.stringContaining('대행 간 전환') }),
      }));
    },
  );

  it('응답 중 연속 요청은 최신 전환만 유휴 때 실행한다', async () => {
    const { service, swap, restore } = setup();
    const request = { projectId: project.id, roleKey: 'role-0' };
    await service.trigger({ ...request, candidateCli: 'agy' });
    const blocked = { ok: false, pending: true, sessionId: 'session', error: '대행 턴 진행 중' } as const;
    swap.mockResolvedValueOnce(blocked).mockResolvedValueOnce(blocked);
    const [first, latest] = await Promise.all([
      service.trigger({ ...request, candidateCli: 'codex' }),
      service.trigger({ ...request, candidateCli: 'grok' }),
    ]);
    expect(first).toMatchObject({ ok: true, state: { status: 'acting', actingCli: 'agy', reason: '대행 간 전환 예약: Codex' } });
    expect(latest).toMatchObject({ ok: true, state: { status: 'acting', actingCli: 'agy', reason: '대행 간 전환 예약: Grok' } });
    expect(await service.headState(project.id)).toMatchObject({ actingCli: 'agy', reason: '대행 간 전환 예약: Grok' });
    service.onChatState({ ...request, roleKey: 'role-1' }, 'IDLE_PROMPT');
    service.onChatState(request, 'BUSY');
    expect(swap).toHaveBeenCalledTimes(3);
    service.onChatState(request, 'IDLE_PROMPT');
    service.onChatState(request, 'IDLE_PROMPT');
    await vi.waitFor(async () => expect(await service.headState(project.id)).toMatchObject({ status: 'acting', actingCli: 'grok' }));
    expect(swap.mock.calls.map(([, , options]) => options.cli)).toEqual(['agy', 'codex', 'grok', 'grok']);
    expect(restore).not.toHaveBeenCalled();
  });

  it('원래 AI로의 복귀 예약보다 나중에 접수한 대행 교체를 먼저 처리한다', async () => {
    const { service, swap, restore } = setup();
    const request = { projectId: project.id, roleKey: 'role-0' };
    await service.trigger({ ...request, candidateCli: 'agy' });
    restore.mockResolvedValueOnce({ status: 'pending', sessionId: 'session', error: null });
    await service.returnRole(request);
    swap.mockResolvedValueOnce({ ok: false, sessionId: 'session', error: '바쁨', pending: true });
    expect(await service.trigger({ ...request, candidateCli: 'codex' })).toMatchObject({ ok: true, state: { status: 'return-pending', actingCli: 'agy' } });
    service.onChatState(request, 'IDLE_PROMPT');
    await vi.waitFor(async () => expect(await service.headState(project.id)).toMatchObject({ status: 'acting', actingCli: 'codex' }));
    expect(restore).toHaveBeenCalledTimes(1);
  });
});
