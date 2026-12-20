/**
 * TASK-190 REQ-2·3: `app-services.ts` `orgDiagnostics.plans`가 6-AI와
 * `override ?? detected ?? fallback` 우선순위를 쓰는지(소스 구조 + 식 일치).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLAN_CLIS, resolveObservedPlan } from '../../../src/main/org/plan-history';

const services = readFileSync(resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');
const plansStart = services.indexOf('plans: async () => {');
const plansEnd = services.indexOf('onError: (scope, error) => recordError(scope, error)', plansStart);
const plansBlock = plansStart >= 0 && plansEnd > plansStart ? services.slice(plansStart, plansEnd) : '';

describe('TASK-190 orgDiagnostics.plans 소스 구조', () => {
  it('orgDiagnostics.plans 콜백 블록을 잘라 낸다', () => {
    expect(plansBlock.length).toBeGreaterThan(80);
    expect(plansBlock).toContain('plans: async () => {');
  });

  it('순회 대상은 6-AI이고 gemini 스냅샷 키는 agy, deepseek·grok는 동명 키', () => {
    expect(plansBlock).toContain("(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'] as const)");
    expect(plansBlock).toContain("latestQuota?.[key === 'gemini' ? 'agy' : key]");
    expect(plansBlock).not.toContain("(['claude', 'codex', 'gemini', 'copilot'] as const)");
    expect([...PLAN_CLIS]).toEqual(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok']);
  });

  it('우선순위는 override ?? detected ?? fallback 이며 옛 fallback-only 식을 쓰지 않는다', () => {
    expect(plansBlock).toContain('const override = overrides[key]');
    expect(plansBlock).toContain('const detected = snapshot?.detectedPlan ?? null');
    expect(plansBlock).toContain('const fb = fallback[key] ?? null');
    expect(plansBlock).toContain('const plan = override ?? detected ?? fb ?? null');
    expect(plansBlock).toContain("override ? 'override' as const : detected ? 'detected' as const : 'fallback' as const");
    expect(plansBlock).toContain('const rawLabel = snapshot?.rawPlanLabel ?? null');
    expect(plansBlock).not.toContain('override ?? fallback[key] ?? null');
    expect(plansBlock).not.toContain('detected !== null && detected === plan');
  });

  it('resolveObservedPlan(스펙)과 콜백 식이 같은 결과(지시서 예시 포함)', () => {
    expect(resolveObservedPlan(undefined, 'max', 'pro')).toEqual({ plan: 'max', source: 'detected' });
    expect(resolveObservedPlan('ultra', 'max', 'pro')).toEqual({ plan: 'ultra', source: 'override' });
    expect(resolveObservedPlan(undefined, null, 'pro')).toEqual({ plan: 'pro', source: 'fallback' });
    expect(resolveObservedPlan(undefined, null, null)).toEqual({ plan: null, source: 'fallback' });
  });
});
