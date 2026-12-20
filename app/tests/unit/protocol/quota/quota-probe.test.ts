import { describe, expect, it } from 'vitest';
import {
  computeBotCondition,
  DEFAULT_TIMEOUT_MS,
  parseAgyUsageOutput,
  parseClaudeAuthStatus,
  parseCodexAccountAndLimits,
  parseCopilotInternalUser,
  probeAllCliQuotas,
} from '../../../../src/main/protocol/quota-probe';

const NOW = '2026-12-14T05:13:00.000Z';

describe('DEC-43 · DEC-44 3사 요금제·실시간 한도 자동 감지(quota-probe)', () => {
  it('기본 15초 타임아웃을 세 CLI 조회에 전달한다', async () => {
    const timeouts: number[] = [];
    await probeAllCliQuotas({
      commands: { claude: 'claude.exe', codex: 'codex.exe', agy: 'agy.exe', copilot: null },
      exec: async (_command, _args, timeoutMs) => {
        timeouts.push(timeoutMs);
        return { ok: false, error: 'fixture' };
      },
      probeCodexRpc: async (_command, timeoutMs) => {
        timeouts.push(timeoutMs);
        return { account: null, rateLimits: null };
      },
    });
    expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(timeouts).toEqual([15_000, 15_000, 15_000]);
  });

  it('computeBotCondition은 DEC-43 확정 경계(0% 방전 / 1~15% 고열 / 15~30% 피곤 / 30% 초과 쌩쌩)를 정확히 판정한다', () => {
    expect(computeBotCondition(0)).toBe('exhausted');
    expect(computeBotCondition(-5)).toBe('exhausted');
    expect(computeBotCondition(1)).toBe('overheated');
    expect(computeBotCondition(14)).toBe('overheated');
    expect(computeBotCondition(15)).toBe('tired');
    expect(computeBotCondition(22)).toBe('tired');
    expect(computeBotCondition(30)).toBe('tired');
    expect(computeBotCondition(31)).toBe('fresh');
    expect(computeBotCondition(100)).toBe('fresh');
    expect(computeBotCondition(null)).toBe('fresh');
  });

  it('parseClaudeAuthStatus는 실측 JSON에서 요금제만 추출하고 이메일·조직 ID를 절대 유출하지 않는다', () => {
    const sample = JSON.stringify({
      loggedIn: true,
      email: 'secret.user@example.com',
      orgId: 'org-secret-1234',
      orgName: "secret.user@example.com's Organization",
      subscriptionType: 'pro',
      planTier: 'pro',
    });
    const result = parseClaudeAuthStatus(sample, NOW);
    expect(result).toMatchObject({
      cli: 'claude',
      installed: true,
      loggedIn: true,
      detectedPlan: 'pro',
      source: 'cli-plan-only',
      condition: 'fresh',
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret.user@example.com');
    expect(serialized).not.toContain('org-secret-1234');
  });

  it('parseCodexAccountAndLimits는 실측 5h/주간 잔여 %와 방전 상태(0%)를 정확히 계산하고 PII를 제거한다', () => {
    const account = {
      account: { type: 'chatgpt', email: 'secret@example.com', planType: 'plus', workspaceName: null },
      userId: 'user-secret-xyz',
      requiresOpenaiAuth: true,
    };
    const limits = {
      ordinaryUsageAllowed: false,
      rateLimits: {
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1797233179 },
        secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: 1797819979 },
        planType: 'plus',
      },
      accountId: 'acc-secret-999',
    };
    const result = parseCodexAccountAndLimits(account, limits, NOW);
    expect(result).toMatchObject({
      cli: 'codex',
      installed: true,
      loggedIn: true,
      detectedPlan: 'plus',
      source: 'cli-live',
      condition: 'exhausted',
      fiveHour: { windowLabel: '5h', remainingPct: 0, usedPct: 100 },
      weekly: { windowLabel: 'weekly', remainingPct: 84, usedPct: 16 },
    });
    expect(result.fiveHour?.resetsAt).toBe(new Date(1797233179 * 1000).toISOString());
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret@example.com');
    expect(serialized).not.toContain('user-secret-xyz');
    expect(serialized).not.toContain('acc-secret-999');
  });

  it('parseAgyUsageOutput는 실측 TSV에서 Gemini 5시간/주간 잔여 %와 복구 시각을 추출한다', () => {
    const tsv = [
      'Gemini Models\tWeekly Limit Remaining\t44%\t2026-12-16T16:09:37Z',
      'Gemini Models\tFive Hour Limit Remaining\t53%\t2026-12-14T06:56:36Z',
      'Claude and GPT models\tWeekly Limit Remaining\t100%\t',
    ].join('\n');
    const result = parseAgyUsageOutput(tsv, NOW);
    expect(result).toMatchObject({
      cli: 'agy',
      installed: true,
      loggedIn: true,
      source: 'cli-live',
      condition: 'fresh',
      fiveHour: { windowLabel: '5h', remainingPct: 53, usedPct: 47, resetsAt: '2026-12-14T06:56:36.000Z' },
      weekly: { windowLabel: 'weekly', remainingPct: 44, usedPct: 56, resetsAt: '2026-12-16T16:09:37.000Z' },
    });

    const lowTsv = 'Gemini Models\tFive Hour Limit Remaining\t8%\t2026-12-14T07:00:00Z\n';
    expect(parseAgyUsageOutput(lowTsv, NOW).condition).toBe('overheated');
  });

  it('parseCopilotInternalUser는 학생 Pro(free_educational_quota) 월간 프리미엄 한도와 복구일을 추출하고 PII를 제거한다', () => {
    const sample = JSON.stringify({
      login: 'secret-user',
      access_type_sku: 'free_educational_quota',
      chat_enabled: true,
      cli_enabled: true,
      copilot_plan: 'individual',
      quota_reset_date: '2027-01-01',
      quota_snapshots: {
        chat: { unlimited: true, percent_remaining: 100 },
        premium_interactions: { entitlement: 200, remaining: 150, percent_remaining: 75, unlimited: false },
      },
    });
    const result = parseCopilotInternalUser(sample, NOW);
    expect(result).toMatchObject({
      cli: 'copilot',
      installed: true,
      loggedIn: true,
      detectedPlan: 'pro_student',
      source: 'cli-live',
      condition: 'fresh',
      fiveHour: null,
      weekly: { windowLabel: 'monthly', remainingPct: 75, usedPct: 25 },
    });
    expect(result.weekly?.resetsAt).toBe(new Date('2027-01-01').toISOString());
    expect(JSON.stringify(result)).not.toContain('secret-user');
  });

  it('probeAllCliQuotas는 미설치·실패·성공이 섞여도 예외 없이 4사 스냅샷을 병렬 반환한다', async () => {
    const res = await probeAllCliQuotas({
      commands: { claude: 'claude.exe', codex: null, agy: 'agy.exe', copilot: 'copilot.cmd' },
      ghCommand: 'gh.exe',
      now: () => new Date(NOW),
      exec: async (cmd, args) => {
        if (cmd === 'claude.exe' && args[0] === 'auth') {
          return { ok: true, stdout: JSON.stringify({ loggedIn: true, planTier: 'max_5x' }) };
        }
        if (cmd === 'gh.exe' && args[0] === 'api') {
          return {
            ok: true,
            stdout: JSON.stringify({
              access_type_sku: 'free_educational_quota',
              quota_reset_date: '2027-01-01',
              quota_snapshots: { premium_interactions: { percent_remaining: 100, unlimited: false } },
            }),
          };
        }
        return { ok: false, error: 'command timed out for user@example.com' };
      },
    });

    expect(res.claude.detectedPlan).toBe('max');
    expect(res.codex).toMatchObject({ installed: false, source: 'unavailable', condition: 'fresh' });
    expect(res.agy).toMatchObject({ installed: true, source: 'unavailable', condition: 'fresh' });
    expect(res.agy.error).not.toContain('user@example.com');
    expect(res.copilot).toMatchObject({
      installed: true,
      loggedIn: true,
      detectedPlan: 'pro_student',
      source: 'cli-live',
      weekly: { windowLabel: 'monthly', remainingPct: 100, usedPct: 0 },
    });
  });
});
