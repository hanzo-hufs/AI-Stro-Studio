/**
 * TASK-081: 완주 판정은 5시간 창 우선. 주간(긴 창)은 예상 소모량보다 적게 남았을 때만 `risk`로 반영한다.
 * 5시간 정보가 없을 때만 남은 창으로 전체 판정한다. 창 정보(windowLabel·resetsAt·remainingPct)는 판정을 결정한 창의 것이다.
 */
import { describe, expect, it } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload } from '../../../contracts/ipc-channels';
import { assessCompletionFeasibility, recommendFeasibleAlternative } from '../../../src/renderer/logic/dispatch';
import type { QuotaSnapshots } from '../../../src/renderer/logic/quota';

const FIVE_RESET = '2026-12-14T12:28:00Z';
const WEEK_RESET = '2026-12-18T03:00:00Z';

function snap(cli: CliId, five: number | null, weekly: number | null, extra: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli, detectedAt: '2026-12-14T07:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null,
    fiveHour: five === null ? null : { windowLabel: '5h', remainingPct: five, usedPct: 100 - five, resetsAt: FIVE_RESET },
    weekly: weekly === null ? null : { windowLabel: 'weekly', remainingPct: weekly, usedPct: 100 - weekly, resetsAt: WEEK_RESET },
    condition: 'fresh', source: 'cli-live', error: null, ...extra,
  };
}
const quotaOf = (...list: CliQuotaPayload[]) => Object.fromEntries(list.map((s) => [s.cli, s])) as unknown as QuotaSnapshots;
const assess = (size: 'S' | 'M' | 'L', five: number | null, weekly: number | null) => assessCompletionFeasibility('claude', size, quotaOf(snap('claude', five, weekly)));

describe('REQ-1 5시간 잔여만으로 판정한다', () => {
  it('5시간 60% · 주간 20% · M(15%)이면 safe(주간이 더 낮아도 tight가 아님)', () => {
    expect(assess('M', 60, 20)).toMatchObject({ status: 'safe', remainingPct: 60, windowLabel: '5h', resetsAt: FIVE_RESET });
  });

  it('5시간 기준 경계: risk(<예상) / tight(<예상×1.5) / safe — S·M·L', () => {
    const at = (size: 'S' | 'M' | 'L', five: number) => assess(size, five, 100).status;
    expect([at('S', 4), at('S', 5), at('S', 7.5)]).toEqual(['risk', 'tight', 'safe']);
    expect([at('M', 14), at('M', 15), at('M', 22), at('M', 22.5)]).toEqual(['risk', 'tight', 'tight', 'safe']);
    expect([at('L', 29), at('L', 30), at('L', 44), at('L', 45)]).toEqual(['risk', 'tight', 'tight', 'safe']);
  });

  it('5시간이 부족하면 주간이 넉넉해도 5시간 정보로 risk', () => {
    expect(assess('M', 10, 90)).toMatchObject({ status: 'risk', remainingPct: 10, windowLabel: '5h', resetsAt: FIVE_RESET });
  });

  it('5시간이 빠듯하면 주간이 넉넉해도 tight이며 창 정보는 5시간', () => {
    expect(assess('M', 20, 90)).toMatchObject({ status: 'tight', windowLabel: '5h' });
  });
});

describe('REQ-2 주간은 예상보다 적게 남았을 때만 risk로 반영한다', () => {
  it('5시간 60% · 주간 10% · M(15%)이면 risk이고 창 정보는 주간', () => {
    expect(assess('M', 60, 10)).toMatchObject({ status: 'risk', remainingPct: 10, estimatedPct: 15, windowLabel: 'weekly', resetsAt: WEEK_RESET });
  });

  it('5시간 60% · 주간 15% · M(15%)이면 safe(주간 == 예상은 영향 없음)', () => {
    expect(assess('M', 60, 15)).toMatchObject({ status: 'safe', windowLabel: '5h' });
  });

  it('주간이 예상보다 1% 적으면 risk, 5시간이 빠듯해도 주간 risk가 우선한다', () => {
    expect(assess('M', 60, 14).status).toBe('risk');
    expect(assess('M', 20, 14)).toMatchObject({ status: 'risk', windowLabel: 'weekly', remainingPct: 14 });
  });

  it('5시간이 이미 risk면 5시간 정보를 유지한다(주간도 부족해도 먼저 막는 창을 알림)', () => {
    expect(assess('M', 5, 5)).toMatchObject({ status: 'risk', windowLabel: '5h', resetsAt: FIVE_RESET });
  });

  it('주간 판정은 tight에 쓰지 않는다: 주간이 예상 이상이면 얼마나 낮아도 영향 없음', () => {
    expect(assess('L', 80, 30).status).toBe('safe');
    expect(assess('S', 80, 5).status).toBe('safe');
  });

  it('월간 창(copilot)도 주간과 같은 긴 창으로 취급한다', () => {
    const copilot = snap('copilot', 60, null, { weekly: { windowLabel: 'monthly', remainingPct: 10, usedPct: 90, resetsAt: WEEK_RESET } });
    expect(assessCompletionFeasibility('copilot', 'M', quotaOf(copilot))).toMatchObject({ status: 'risk', windowLabel: 'monthly', remainingPct: 10, resetsAt: WEEK_RESET });
  });
});

describe('REQ-3 5시간 정보가 없거나 사용 불가', () => {
  it('5시간 없음 + 주간 20% · M이면 주간으로 전체 판정해 tight', () => {
    expect(assess('M', null, 20)).toMatchObject({ status: 'tight', windowLabel: 'weekly', resetsAt: WEEK_RESET });
  });

  it('5시간 없음 + 주간 10% · M이면 risk, 주간 50%면 safe', () => {
    expect(assess('M', null, 10).status).toBe('risk');
    expect(assess('M', null, 50).status).toBe('safe');
  });

  it('창이 없거나 로그아웃·미설치·unavailable이면 unknown', () => {
    expect(assess('M', null, null)).toMatchObject({ status: 'unknown', remainingPct: null, windowLabel: null, resetsAt: null });
    expect(assessCompletionFeasibility('claude', 'M', null).status).toBe('unknown');
    for (const extra of [{ loggedIn: false }, { installed: false }, { source: 'unavailable' as const }]) {
      expect(assessCompletionFeasibility('claude', 'M', quotaOf(snap('claude', 60, 60, extra))).status).toBe('unknown');
    }
  });
});

describe('REQ-4 우회 추천 사유에 판정 창이 드러난다', () => {
  const roles = [
    { key: 'role-1', rank: 'Body' as const, cli: 'claude' as CliId, dept: '코어' },
    { key: 'role-2', rank: 'Body' as const, cli: 'codex' as CliId, dept: 'QA' },
  ];
  const plans = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro' } as const;

  it('5시간이 위험이면 사유에 5시간 창과 그 복구 시각이 나온다', () => {
    const alt = recommendFeasibleAlternative(roles[0]!, 'M', roles, quotaOf(snap('claude', 6, 90), snap('codex', 100, 90)), plans);
    expect(alt?.roleKey).toBe('role-2');
    expect(alt?.reason).toMatch(/^완주 위험 \(잔여 6% < 예상 M 15% · 5시간 창 .+ 복구\) → Codex\(100%\) 우회 추천$/);
  });

  it('주간이 위험을 냈으면 사유에 주간 창과 주간 복구 시각이 나온다', () => {
    const alt = recommendFeasibleAlternative(roles[0]!, 'M', roles, quotaOf(snap('claude', 60, 10), snap('codex', 100, 90)), plans);
    expect(alt?.reason).toMatch(/^완주 위험 \(잔여 10% < 예상 M 15% · 주간 창 \d+\/\d+ .+ 복구\) → /);
  });

  it('5시간은 넉넉하고 주간도 예상 이상이면 우회를 추천하지 않는다', () => {
    expect(recommendFeasibleAlternative(roles[0]!, 'M', roles, quotaOf(snap('claude', 60, 20), snap('codex', 100, 90)), plans)).toBeNull();
  });

  it('대안 후보는 기존대로 5시간 기준 safe인 AI 중 잔여가 많은 순(주간이 낮아도 5시간이 넉넉하면 후보)', () => {
    const alt = recommendFeasibleAlternative(roles[0]!, 'M', roles, quotaOf(snap('claude', 6, 90), snap('codex', 70, 20)), plans);
    expect(alt).toMatchObject({ roleKey: 'role-2', cli: 'codex', remainingPct: 70 });
  });
});
