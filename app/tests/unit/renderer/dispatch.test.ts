import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BotConditionTier, CliQuotaPayload } from '../../../contracts/ipc-channels';
import { DispatchConfirmCard } from '../../../src/renderer/components/shell/DispatchConfirmCard';
import type { CliId } from '../../../contracts/cli-adapter';
import type { QuotaSnapshots } from '../../../src/renderer/logic/quota';
import {
  TASK_ESTIMATED_QUOTA_PCT,
  assessCompletionFeasibility,
  recommendFeasibleAlternative,
  isAutoRecommendBlocked,
  needsHighCostConsent,
  parseRecommended,
  recommendDispatchEffort,
  recommendDispatchModel,
  roleForTask,
  routeAroundCondition,
} from '../../../src/renderer/logic/dispatch';

const CODEX_MODELS = ['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.2 Mini'];

describe('DEC-41 배정 컨펌 — 추천 모델', () => {
  it('Codex Astra · Claude Fable · xhigh 이상은 자동 추천 대상에서 뺀다', () => {
    expect(isAutoRecommendBlocked('codex', 'GPT-6.2 Astra', 'high')).toBe(true);
    expect(isAutoRecommendBlocked('codex', 'GPT-6.2 Astra (Ultrafast)', 'medium')).toBe(true);
    expect(isAutoRecommendBlocked('claude', 'Fable 5.2', 'medium')).toBe(true);
    expect(isAutoRecommendBlocked('claude', 'Opus 5.5', 'xhigh')).toBe(true);
    expect(isAutoRecommendBlocked('codex', 'GPT-6.2 Sol', 'high')).toBe(false);
  });

  it('지시서 권장 문구에서 모델과 추론 수준을 나눈다', () => {
    expect(parseRecommended('GPT-6.2 Sol + high')).toEqual({ model: 'GPT-6.2 Sol', effort: 'high' });
    expect(parseRecommended('Opus')).toEqual({ model: 'Opus', effort: null });
    expect(parseRecommended(null)).toEqual({ model: null, effort: null });
  });

  it('Codex는 GPT-6.2 Sol이 기본 상한 — Astra 권장이 와도 Sol로 추천한다', () => {
    expect(recommendDispatchModel('codex', CODEX_MODELS, 'GPT-6.2 Astra + high', false)).toBe('GPT-6.2 Sol');
    expect(recommendDispatchModel('codex', CODEX_MODELS, null, false)).toBe('GPT-6.2 Sol');
    expect(recommendDispatchModel('codex', ['GPT-6.2 Mini', 'GPT-6.2 Sol (제한)'], null, false)).toBe('GPT-6.2 Sol (제한)');
  });

  it('허용 목록에 있는 권장 모델은 앞부분 일치로 고른다', () => {
    expect(recommendDispatchModel('codex', CODEX_MODELS, 'GPT-6.2 Mini + low', false)).toBe('GPT-6.2 Mini');
    expect(recommendDispatchModel('claude', ['Opus 5.5', 'Sonnet 5.5'], 'Sonnet + medium', false)).toBe('Sonnet 5.5');
  });

  it('초고비용 자동 추천을 켜면(전역 설정) Astra 권장을 그대로 따른다', () => {
    expect(recommendDispatchModel('codex', CODEX_MODELS, 'GPT-6.2 Astra + high', true)).toBe('GPT-6.2 Astra');
  });

  it('G-19 동의가 필요한 조합: Astra는 추론 수준과 무관하게, 나머지는 C-01 초고비용일 때', () => {
    // 자동 추천 허용 토글로 Astra가 추천되어도, 실행 전 사용자 동의 체크는 반드시 요구한다.
    expect(needsHighCostConsent('codex', 'GPT-6.2 Astra', 'low')).toBe(true);
    expect(needsHighCostConsent('codex', 'GPT-6.2 Astra', 'medium')).toBe(true);
    expect(needsHighCostConsent('claude', 'Fable 5.2', 'low')).toBe(true);
    expect(needsHighCostConsent('claude', 'Opus 5.5', 'xhigh')).toBe(true);
    expect(needsHighCostConsent('codex', 'GPT-6.2 Sol', 'high')).toBe(false);
    expect(needsHighCostConsent('claude', 'Opus 5.5', 'high')).toBe(false);
  });

  it('허용 모델이 없으면 null', () => {
    expect(recommendDispatchModel('claude', [], null, false)).toBeNull();
  });

  it('추론 수준은 권장값을 따르되 xhigh 이상은 차단 시 high로 낮춘다', () => {
    expect(recommendDispatchEffort('codex', 'GPT-6.2 Sol + medium', false)).toBe('medium');
    expect(recommendDispatchEffort('codex', 'GPT-6.2 Sol + ultra', false)).toBe('high');
    expect(recommendDispatchEffort('codex', 'GPT-6.2 Sol + ultra', true)).toBe('ultra');
    expect(recommendDispatchEffort('agy', null, false)).toBe('medium');
    expect(recommendDispatchEffort('claude', 'Opus + bogus', false)).toBe('medium');
  });
});

const windowOf = (windowLabel: '5h' | 'weekly' | 'monthly', remainingPct: number) => ({ windowLabel, remainingPct, usedPct: 100 - remainingPct, resetsAt: '2026-12-14T12:28:00Z' });

function snapshot(cli: CliId, five: number | null, weekly: number | null, extra: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return {
    cli,
    detectedAt: '2026-12-14T07:00:00Z',
    installed: true,
    loggedIn: true,
    detectedPlan: null,
    rawPlanLabel: null,
    fiveHour: five === null ? null : windowOf('5h', five),
    weekly: weekly === null ? null : windowOf('weekly', weekly),
    condition: 'fresh',
    source: 'cli-live',
    error: null,
    ...extra,
  };
}

const snapshotsOf = (list: readonly CliQuotaPayload[]) => Object.fromEntries(list.map((s) => [s.cli, s])) as unknown as QuotaSnapshots;

describe('DEC-48 완주 가능성 계산', () => {
  const status = (size: 'S' | 'M' | 'L', pct: number) => assessCompletionFeasibility('claude', size, snapshotsOf([snapshot('claude', pct, null)])).status;

  it('크기별 보수적 소모 추정치', () => {
    expect(TASK_ESTIMATED_QUOTA_PCT).toEqual({ S: 5, M: 15, L: 30 });
  });

  it('S/M/L 경계: 잔여 < 예상 → risk, < 예상×1.5 → tight, 그 외 safe', () => {
    expect([status('S', 4), status('S', 5), status('S', 7.5)]).toEqual(['risk', 'tight', 'safe']);
    expect([status('M', 6), status('M', 15), status('M', 22), status('M', 22.5)]).toEqual(['risk', 'tight', 'tight', 'safe']);
    expect([status('L', 29), status('L', 30), status('L', 45)]).toEqual(['risk', 'tight', 'safe']);
  });

  it('주간 잔여가 예상보다 적으면 risk로 막고 그 주간 창의 복구 시각을 돌려준다(5시간 우선 규칙: TASK-081)', () => {
    const r = assessCompletionFeasibility('claude', 'M', snapshotsOf([snapshot('claude', 80, 10)]));
    expect(r).toMatchObject({ status: 'risk', remainingPct: 10, estimatedPct: 15, windowLabel: 'weekly', resetsAt: '2026-12-14T12:28:00Z' });
  });

  it('정보가 없거나 미설치·감지 불가면 unknown', () => {
    expect(assessCompletionFeasibility('claude', 'M', null).status).toBe('unknown');
    expect(assessCompletionFeasibility('claude', 'M', snapshotsOf([snapshot('claude', null, null)])).status).toBe('unknown');
    expect(assessCompletionFeasibility('claude', 'M', snapshotsOf([snapshot('claude', 80, 80, { source: 'unavailable' })])).status).toBe('unknown');
    expect(assessCompletionFeasibility('claude', 'M', snapshotsOf([snapshot('claude', 80, 80, { installed: false })])).status).toBe('unknown');
  });

  it('로그아웃한 CLI는 캐시된 잔여가 있어도 unknown(대체 AI로 추천하지 않음)', () => {
    const out = snapshotsOf([snapshot('claude', 6, null), snapshot('codex', 100, null, { loggedIn: false })]);
    expect(assessCompletionFeasibility('codex', 'M', out).status).toBe('unknown');
    const pair = [
      { key: 'a', rank: 'Body' as const, cli: 'claude' as CliId, dept: '코어' },
      { key: 'b', rank: 'Body' as const, cli: 'codex' as CliId, dept: 'QA' },
    ];
    expect(recommendFeasibleAlternative(pair[0]!, 'M', pair, out, { claude: 'max', codex: 'plus', gemini: 'pro' })).toBeNull();
  });

  const roles = [
    { key: 'role-0', rank: 'Head' as const, cli: 'copilot' as CliId, dept: 'PM' },
    { key: 'role-1', rank: 'Body' as const, cli: 'claude' as CliId, dept: '코어 구현팀' },
    { key: 'role-2', rank: 'Body' as const, cli: 'codex' as CliId, dept: 'QA팀' },
    { key: 'role-3', rank: 'Body' as const, cli: 'agy' as CliId, dept: '디자인팀' },
  ];
  const plans = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro' } as const;

  it('위험하면 safe로 완주할 수 있는 다른 AI의 Body 중 잔여가 가장 많은 곳을 1줄 사유와 함께 추천한다', () => {
    const quota = snapshotsOf([snapshot('claude', 6, null), snapshot('codex', 100, 90), snapshot('agy', 40, null), snapshot('copilot', 100, null)]);
    const alt = recommendFeasibleAlternative(roles[1]!, 'M', roles, quota, plans);
    expect(alt?.roleKey).toBe('role-2');
    // 5시간 우선 규칙(TASK-081): 후보의 잔여는 5시간 창(100%) 기준이다(옛 규칙은 더 적은 주간 90%).
    expect(alt?.reason).toMatch(/^완주 위험 \(잔여 6% < 예상 M 15% · 5시간 창 .+ 복구\) → Codex\(100%\) 우회 추천$/);
  });

  it('위험이 아니거나, safe 후보가 없으면(같은 AI · Head · 비활성 · 여유 빠듯 제외) null', () => {
    const fine = snapshotsOf([snapshot('claude', 50, null), snapshot('codex', 100, null)]);
    expect(recommendFeasibleAlternative(roles[1]!, 'M', roles, fine, plans)).toBeNull();
    const noSpare = snapshotsOf([snapshot('claude', 6, null), snapshot('codex', 20, null), snapshot('agy', 90, null), snapshot('copilot', 100, null)]);
    expect(recommendFeasibleAlternative(roles[1]!, 'M', roles, noSpare, { ...plans, gemini: 'disabled' })).toBeNull();
  });
});

describe('DEC-48 배정 컨펌 카드 — 완주 가능성 표시', () => {
  const roles = [
    { key: 'role-1', rank: 'Body' as const, cli: 'claude' as CliId, dept: '코어 구현팀' },
    { key: 'role-2', rank: 'Body' as const, cli: 'codex' as CliId, dept: 'QA팀' },
  ];
  const render = (quota: QuotaSnapshots | null) =>
    renderToStaticMarkup(
      createElement(DispatchConfirmCard, {
        task: { taskId: 'TASK-090', ai: 'claude', recommendedModel: null, size: 'M' },
        roles,
        plans: { claude: 'max', codex: 'plus', gemini: 'pro' },
        conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh' },
        allowAutoHighCost: false,
        quota,
        onConfirm: () => Promise.resolve(true),
      }),
    );

  it('위험하면 배지 · 잔여 안내 · [대체 AI로 전환] 버튼', () => {
    const html = render(snapshotsOf([snapshot('claude', 6, null), snapshot('codex', 100, null)]));
    expect(html).toContain('완주 위험');
    expect(html).toContain('예상 소모 15% / 잔여 6%');
    expect(html).toContain('[대체 AI로 전환]');
  });

  it('여유가 있으면 "완주 가능"이고 전환 버튼이 없다 · 정보가 없으면 판단 불가', () => {
    const fine = render(snapshotsOf([snapshot('claude', 80, null)]));
    expect(fine).toContain('완주 가능');
    expect(fine).not.toContain('[대체 AI로 전환]');
    expect(render(null)).toContain('완주 판단 불가');
  });
});

describe('DEC-41 배정 컨펌 — 담당 역할 · 예비 AI 우회', () => {
  const roles = [
    { key: 'role-0', rank: 'Head' as const, cli: 'claude' as CliId, dept: 'PM' },
    { key: 'role-1', rank: 'Body' as const, cli: 'claude' as CliId, dept: '코어 구현팀' },
    { key: 'role-2', rank: 'Body' as const, cli: 'codex' as CliId, dept: 'QA팀' },
    { key: 'role-3', rank: 'Body' as const, cli: 'agy' as CliId, dept: '디자인팀' },
  ];

  it('대기열 AI(gemini 포함)에 맞는 첫 Body 역할을 고른다', () => {
    expect(roleForTask(roles, 'codex')?.key).toBe('role-2');
    expect(roleForTask(roles, 'gemini')?.key).toBe('role-3');
    expect(roleForTask(roles, 'claude')?.key).toBe('role-1');
    expect(roleForTask([roles[0]!], 'claude')?.key).toBe('role-0');
    expect(roleForTask([roles[0]!], 'codex')).toBeNull();
  });

  it('담당 AI가 쌩쌩·피곤이면 그대로 배정한다', () => {
    const cond: Record<CliId, BotConditionTier> = { claude: 'fresh', codex: 'tired', agy: 'fresh', copilot: 'fresh' };
    expect(routeAroundCondition(roles[2]!, roles, cond)).toEqual({ roleKey: 'role-2', reason: null });
  });

  it('고열·방전이면 다른 CLI의 쌩쌩한 Body로 우회하고 1줄 사유를 단다', () => {
    const cond: Record<CliId, BotConditionTier> = { claude: 'tired', codex: 'overheated', agy: 'fresh', copilot: 'fresh' };
    expect(routeAroundCondition(roles[2]!, roles, cond)).toEqual({ roleKey: 'role-3', reason: 'Codex 고열 → 예비 AI Gemini(디자인팀)로 우회 배정' });
    const cond2: Record<CliId, BotConditionTier> = { claude: 'tired', codex: 'exhausted', agy: 'exhausted', copilot: 'exhausted' };
    expect(routeAroundCondition(roles[2]!, roles, cond2)).toEqual({ roleKey: 'role-1', reason: 'Codex 방전 → 예비 AI Claude(코어 구현팀)로 우회 배정' });
  });

  it('대체할 예비 AI가 없으면 그대로 두고 사유만 알린다', () => {
    const cond: Record<CliId, BotConditionTier> = { claude: 'exhausted', codex: 'overheated', agy: 'overheated', copilot: 'exhausted' };
    expect(routeAroundCondition(roles[2]!, roles, cond)).toEqual({ roleKey: 'role-2', reason: 'Codex 고열 — 대체할 예비 AI가 없어 그대로 배정' });
  });
});
