/**
 * TASK-085: 배정 확인 카드의 한도 줄에 판정 창 이름(5시간/주간/월간)을 덧붙인다. 판정·톤·배지는 그대로(표시만).
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload } from '../../../contracts/ipc-channels';
import { DispatchConfirmCard, feasibilityLimitText } from '../../../src/renderer/components/shell/DispatchConfirmCard';
import type { CompletionFeasibility } from '../../../src/renderer/logic/dispatch';
import type { QuotaSnapshots } from '../../../src/renderer/logic/quota';

const fe = (over: Partial<CompletionFeasibility>): CompletionFeasibility => ({
  status: 'safe', remainingPct: 60, estimatedPct: 15, windowLabel: '5h', resetsAt: null, ...over,
});

describe('feasibilityLimitText', () => {
  it('5시간 기준이면 `(5시간)`', () => {
    expect(feasibilityLimitText(fe({ remainingPct: 60, windowLabel: '5h' }))).toBe('예상 소모 15% / 잔여 60% (5시간)');
  });

  it('주간이 막은 판정이면 `(주간)`', () => {
    expect(feasibilityLimitText(fe({ status: 'risk', remainingPct: 10, windowLabel: 'weekly' }))).toBe('예상 소모 15% / 잔여 10% (주간)');
  });

  it('월간 창이면 `(월간)`', () => {
    expect(feasibilityLimitText(fe({ status: 'risk', remainingPct: 7, windowLabel: 'monthly' }))).toBe('예상 소모 15% / 잔여 7% (월간)');
  });

  it('창 이름이 없으면 괄호를 생략하고 기존 문구 그대로', () => {
    expect(feasibilityLimitText(fe({ windowLabel: null }))).toBe('예상 소모 15% / 잔여 60%');
  });

  it('잔여 정보가 없으면 기존 `잔여 한도 정보 없음` 문구 그대로(창 이름 없음)', () => {
    expect(feasibilityLimitText(fe({ status: 'unknown', remainingPct: null, windowLabel: null }))).toBe('예상 소모 15% · 잔여 한도 정보 없음');
    expect(feasibilityLimitText(fe({ status: 'unknown', remainingPct: null, windowLabel: '5h' }))).toBe('예상 소모 15% · 잔여 한도 정보 없음');
  });

  it('잔여는 소수를 내림해 보여 준다(기존 규칙 유지)', () => {
    expect(feasibilityLimitText(fe({ remainingPct: 22.9, windowLabel: '5h' }))).toBe('예상 소모 15% / 잔여 22% (5시간)');
  });
});

describe('카드 렌더링: 판정 창 이름이 한도 줄에 나온다', () => {
  const win = (windowLabel: '5h' | 'weekly', remainingPct: number) => ({ windowLabel, remainingPct, usedPct: 100 - remainingPct, resetsAt: '2026-12-18T03:00:00Z' });
  const snap = (cli: CliId, five: number | null, weekly: number | null): CliQuotaPayload => ({
    cli, detectedAt: '2026-12-14T07:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null,
    fiveHour: five === null ? null : win('5h', five), weekly: weekly === null ? null : win('weekly', weekly), condition: 'fresh', source: 'cli-live', error: null,
  });
  const quotaOf = (...list: CliQuotaPayload[]) => Object.fromEntries(list.map((s) => [s.cli, s])) as unknown as QuotaSnapshots;
  const roles = [{ key: 'role-1', rank: 'Body' as const, cli: 'claude' as CliId, dept: '코어 구현팀' }];
  const render = (quota: QuotaSnapshots | null) => renderToStaticMarkup(createElement(DispatchConfirmCard, {
    task: { taskId: 'TASK-090', ai: 'claude', recommendedModel: null, size: 'M' },
    roles, plans: { claude: 'max', codex: 'plus', gemini: 'pro' },
    conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' },
    allowAutoHighCost: false, quota, onConfirm: () => Promise.resolve(true),
  }));

  it('5시간 기준 판정은 (5시간)', () => {
    const html = render(quotaOf(snap('claude', 60, 20)));
    expect(html).toContain('완주 가능');
    expect(html).toContain('예상 소모 15% / 잔여 60% (5시간)');
  });

  it('원래 CLI가 방전이어도 상태가 좋은 Gemini 대행 부서와 모델을 표시한다', () => {
    const html = renderToStaticMarkup(createElement(DispatchConfirmCard, {
      task: { taskId: 'TASK-132', ai: 'claude', recommendedModel: 'Sonnet 5.5', size: 'M' },
      roles: [{ ...roles[0]!, actingCli: 'agy', actingModel: { model: 'gemini-4-neon', effort: 'high' } },
        { key: 'role-2', rank: 'Body', cli: 'codex', dept: 'QA팀' }],
      plans: { claude: 'max', codex: 'plus', gemini: 'pro' },
      conditions: { claude: 'exhausted', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' },
      allowAutoHighCost: false, quota: quotaOf(snap('claude', 0, 0), snap('agy', 75, 75)), onConfirm: () => Promise.resolve(true),
    }));
    expect(html).toMatch(/코어 구현팀 \(.*대행\)/);
    expect(html).toContain('완주 가능');
    expect(html).toMatch(/<option[^>]*gemini/i);
    expect(html).not.toContain('우회 배정');
  });

  it('주간이 막은 판정은 완주 위험과 (주간)', () => {
    const html = render(quotaOf(snap('claude', 60, 10)));
    expect(html).toContain('완주 위험');
    expect(html).toContain('예상 소모 15% / 잔여 10% (주간)');
  });

  it('정보가 없으면 기존 안내 그대로', () => {
    const html = render(quotaOf(snap('claude', null, null)));
    expect(html).toContain('완주 판단 불가');
    expect(html).toContain('잔여 한도 정보 없음');
    expect(html).not.toContain('(5시간)');
  });
});
