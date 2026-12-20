import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createQuotaService } from '../../../src/main/ipc/quota-service';
import type { AllCliQuotasResult, CliQuotaSnapshot } from '../../../src/main/protocol/quota-probe';
import { createHarness, startDriver } from '../protocol/claude/harness';

const START = '2026-12-14T04:00:00.000Z';
const FIVE_HOUR_RESET = '2026-12-14T05:00:00.000Z';
const WEEKLY_RESET = '2026-12-18T01:00:00.000Z';

function planQuota(detectedAt = START): AllCliQuotasResult {
  const sample = (cli: CliQuotaSnapshot['cli'], detectedPlan: string): CliQuotaSnapshot => ({
    cli, detectedAt, detectedPlan, rawPlanLabel: 'fixture@example.test',
    installed: true, loggedIn: true, fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-plan-only', error: null,
  });
  return { claude: sample('claude', 'pro'), codex: sample('codex', 'plus'), agy: sample('agy', 'pro'), copilot: sample('copilot', 'pro_student') };
}

function harness(probe: () => Promise<AllCliQuotasResult> = async () => planQuota()) {
  let at = Date.parse(START);
  const push = vi.fn();
  const onWriteError = vi.fn();
  const service = createQuotaService({
    probe, push, onWriteError, now: () => at,
    settings: async () => ({ quotaOverheatedMaxPct: 15, quotaTiredMaxPct: 30 }),
  });
  return { service, push, onWriteError, setTime: (time: string) => { at = Date.parse(time); } };
}

describe('Claude 실시간 할당량 IPC', () => {
  it('감지가 진행 중이어도 스트림에서 받은 한도를 푸시하고 파일에 기록한다', async () => {
    let finishProbe!: (value: AllCliQuotasResult) => void;
    const { service, push, onWriteError } = harness(() => new Promise(resolve => { finishProbe = resolve; }));
    const root = await mkdtemp(path.join(os.tmpdir(), 'aistro-quota-live-'));
    try {
      const plan = path.join(root, '_ai_hub', '00_plan');
      await mkdir(plan, { recursive: true });
      const pending = service.read(true, root);
      let liveWrite: Promise<void> | undefined;
      const claude = createHarness({ onRateLimit: update => { liveWrite = service.recordLiveQuota('claude', update, root); } });
      await startDriver(claude);
      claude.child.emitLine({
        type: 'rate_limit_event', session_id: 'provider-session',
        rate_limit_info: {
          status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse(FIVE_HOUR_RESET) / 1000,
          email: 'fixture@example.test', organizationId: 'fixture-org-id',
        },
      });
      expect(liveWrite).toBeDefined();
      await liveWrite;
      expect(push).toHaveBeenCalledExactlyOnceWith('quota:state', expect.objectContaining({
        updatedAt: START,
        snapshots: expect.objectContaining({ claude: expect.objectContaining({
          condition: 'exhausted', source: 'cli-live', fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100, resetsAt: FIVE_HOUR_RESET },
        }) }),
      }));
      const file = await readFile(path.join(plan, 'QUOTA_STATE.json'), 'utf8');
      expect(JSON.parse(file).snapshots.claude).toEqual({
        condition: 'exhausted', fiveHour: { remainingPct: 0, resetsAt: FIVE_HOUR_RESET }, weekly: null,
      });
      expect(file + JSON.stringify(push.mock.calls)).not.toMatch(/fixture@example\.test|fixture-org-id|provider-session/);
      expect(onWriteError).not.toHaveBeenCalled();
      finishProbe(planQuota());
      expect((await pending).snapshots.claude).toMatchObject({ source: 'cli-live', detectedPlan: 'pro', condition: 'exhausted' });
      claude.child.exit(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('재감지가 살아 있는 창을 보존하고 각각의 재설정 시각에 맞춰 제거한다', async () => {
    const { service, push, setTime } = harness();
    await service.recordLiveQuota('claude', { weekly: { remainingPct: 60, resetsAt: WEEKLY_RESET } });
    await service.recordLiveQuota('claude', { fiveHour: { resetsAt: FIVE_HOUR_RESET } });
    await service.recordLiveQuota('claude', { fiveHour: { remainingPct: 22 } });
    expect((await service.read(true, undefined)).snapshots.claude).toMatchObject({
      fiveHour: { remainingPct: 22, resetsAt: FIVE_HOUR_RESET }, weekly: { remainingPct: 60 }, condition: 'tired', source: 'cli-live',
    });
    setTime(FIVE_HOUR_RESET);
    await service.recordLiveQuota('claude', { fiveHour: { resetsAt: '2026-12-14T10:00:00.000Z' } });
    expect(push).toHaveBeenLastCalledWith('quota:state', expect.objectContaining({
      snapshots: expect.objectContaining({ claude: expect.objectContaining({ fiveHour: null }) }),
    }));
    expect((await service.read(true, undefined)).snapshots.claude).toMatchObject({
      fiveHour: null, weekly: { remainingPct: 60 }, condition: 'fresh', source: 'cli-live',
    });
    setTime(WEEKLY_RESET);
    expect((await service.read(true, undefined)).snapshots.claude).toMatchObject({
      fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-plan-only',
    });
  });

  it('시각이 없는 관측은 창 길이만큼 보존한다', async () => {
    const { service, setTime } = harness();
    await service.recordLiveQuota('claude', { fiveHour: { remainingPct: 12 } });
    setTime('2026-12-14T08:59:59.000Z');
    expect((await service.read(true, undefined)).snapshots.claude.fiveHour).toMatchObject({ remainingPct: 12, resetsAt: null });
    setTime('2026-12-14T09:00:00.000Z');
    expect((await service.read(true, undefined)).snapshots.claude.fiveHour).toBeNull();
  });
});
