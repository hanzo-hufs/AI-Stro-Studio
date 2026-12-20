/**
 * TASK-147 REQ-1·REQ-4 (DEC-217): 메인 전역 요금제 계산 `resolveGlobalPlansFromQuota`(registry.ts)와 `app-services.ts` 연결.
 * 렌더러 `resolveGlobalPlans`(logic/quota.ts)와 모든 입력 조합에서 같은 결과여야 한다(단일 진실 원천).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, GlobalAppSettings } from '../../../contracts/ipc-channels';
import { resolveGlobalPlansFromQuota, type GlobalPlanQuota } from '../../../src/main/projects/registry';
import { resolveGlobalPlans, type QuotaSnapshots } from '../../../src/renderer/logic/quota';
import { AI_KEYS, DEFAULT_PLANS } from '../../../src/renderer/logic/wizard';

type Entry = { readonly installed: boolean; readonly source: string; readonly detectedPlan: string | null };
type PlanSettings = Pick<GlobalAppSettings, 'planOverrides' | 'fallbackPlans'>;
const settings = (planOverrides: Record<string, string> | undefined, fallbackPlans: Record<string, string> = {}): PlanSettings => ({
  planOverrides: planOverrides as never,
  fallbackPlans: { ...DEFAULT_PLANS, ...fallbackPlans } as never,
});
const entry = (over: Partial<Entry> = {}): Entry => ({ installed: true, source: 'cli-live', detectedPlan: null, ...over });
const asRenderer = (quota: GlobalPlanQuota | null): QuotaSnapshots | null => quota as unknown as QuotaSnapshots | null;

describe('resolveGlobalPlansFromQuota — 수동 보정 > 실시간 감지 > 폴백', () => {
  it('수동 보정(카탈로그에 있는 id)이 최우선, 없는 id는 무시', () => {
    const quota: GlobalPlanQuota = { claude: entry({ detectedPlan: 'pro' }) };
    expect(resolveGlobalPlansFromQuota(quota, settings({ claude: 'max' })).claude).toBe('max');
    expect(resolveGlobalPlansFromQuota(quota, settings({ claude: 'enterprise' })).claude).toBe('pro');
  });

  it('실시간 감지값이 폴백보다 앞선다(전역 따르기 시 Claude/Codex가 폴백으로 내려가지 않는다)', () => {
    const quota: GlobalPlanQuota = { claude: entry({ detectedPlan: 'max' }), codex: entry({ detectedPlan: 'pro_200' }), agy: entry({ detectedPlan: 'ultra_5x' }), copilot: entry({ detectedPlan: 'pro_plus' }) };
    expect(resolveGlobalPlansFromQuota(quota, settings(undefined, { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'free' }))).toMatchObject({
      claude: 'max', codex: 'pro_200', gemini: 'ultra_5x', copilot: 'pro_plus',
    });
  });

  it('감지 불가·카탈로그 밖 감지값·스냅샷 없음(첫 감지 전)은 폴백', () => {
    const quota: GlobalPlanQuota = { claude: entry({ detectedPlan: 'max', source: 'unavailable' }), codex: entry({ detectedPlan: 'enterprise' }) };
    expect(resolveGlobalPlansFromQuota(quota, settings(undefined, { claude: 'pro', codex: 'free', gemini: 'plus' }))).toMatchObject({ claude: 'pro', codex: 'free', gemini: 'plus' });
    expect(resolveGlobalPlansFromQuota(null, settings(undefined, { claude: 'ultra' })).claude).toBe('ultra');
  });

  it('미설치는 disabled, 단 수동 보정이 있으면 보정이 우선', () => {
    const quota: GlobalPlanQuota = { claude: entry({ installed: false, source: 'unavailable' }), codex: entry({ installed: false }) };
    const plans = resolveGlobalPlansFromQuota(quota, settings({ codex: 'plus' }, { claude: 'max' }));
    expect(plans.claude).toBe('disabled');
    expect(plans.codex).toBe('plus');
  });

  it('DeepSeek는 자동 활성화 금지: 감지돼도 사용자 선택값만, 미지정은 disabled, 미설치(claude 없음)는 disabled', () => {
    const quota: GlobalPlanQuota = { deepseek: entry({ detectedPlan: 'pay-as-you-go' }) };
    expect(resolveGlobalPlansFromQuota(quota, settings(undefined)).deepseek ?? 'disabled').toBe('disabled');
    expect(resolveGlobalPlansFromQuota(quota, settings(undefined, { deepseek: 'pay-as-you-go' })).deepseek).toBe('pay-as-you-go');
    expect(resolveGlobalPlansFromQuota(quota, settings({ deepseek: 'pay-as-you-go' })).deepseek).toBe('pay-as-you-go');
    expect(resolveGlobalPlansFromQuota({ deepseek: entry({ installed: false }) }, settings(undefined, { deepseek: 'pay-as-you-go' })).deepseek).toBe('disabled');
  });

  it('copilot·deepseek 폴백이 없으면 disabled', () => {
    const plans = resolveGlobalPlansFromQuota(null, { planOverrides: undefined, fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free' } } as never);
    expect(plans.copilot).toBe('disabled');
    expect(plans.deepseek).toBe('disabled');
  });
});

describe('메인 ↔ 렌더러 동일 결과(모든 조합)', () => {
  const detectedVariants: readonly (Entry | undefined)[] = [
    undefined,
    entry({ detectedPlan: 'max' }),
    entry({ detectedPlan: 'pro_200' }),
    entry({ detectedPlan: 'bogus' }),
    entry({ detectedPlan: 'max', source: 'unavailable' }),
    entry({ installed: false, source: 'unavailable' }),
    entry({ detectedPlan: 'pay-as-you-go' }),
  ];
  const overrideVariants: readonly (Record<string, string> | undefined)[] = [undefined, {}, { claude: 'ultra', codex: 'go', gemini: 'plus', copilot: 'pro', deepseek: 'pay-as-you-go' }, { claude: 'bogus', deepseek: 'disabled' }];
  const fallbackVariants: readonly Record<string, string>[] = [{}, { claude: 'ultra', codex: 'pro_500', gemini: 'ultra_20x', copilot: 'pro_plus', deepseek: 'pay-as-you-go' }];

  it('수동 보정 × 감지 상태 × 폴백 조합 전부에서 resolveGlobalPlansFromQuota === resolveGlobalPlans', () => {
    let cases = 0;
    for (const overrides of overrideVariants) for (const fallbacks of fallbackVariants) for (const variant of detectedVariants) {
      const quota: GlobalPlanQuota = variant === undefined ? {} : { claude: variant, codex: variant, agy: variant, copilot: variant, deepseek: variant };
      const s = settings(overrides, fallbacks);
      const main = resolveGlobalPlansFromQuota(quota, s) as unknown as Record<string, string | undefined>;
      const renderer = resolveGlobalPlans(asRenderer(quota), s) as unknown as Record<string, string | undefined>;
      for (const ai of AI_KEYS) expect(main[ai] ?? 'disabled', `${JSON.stringify({ overrides, fallbacks, variant, ai })}`).toBe(renderer[ai] ?? 'disabled');
      cases += 1;
    }
    expect(cases).toBe(overrideVariants.length * fallbackVariants.length * detectedVariants.length);
  });

  it('CliQuotaPayload 전체 모양도 그대로 받는다(타입 호환)', () => {
    const payload = { cli: 'claude', detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: 'max', rawPlanLabel: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null } as CliQuotaPayload;
    expect(resolveGlobalPlansFromQuota({ claude: payload }, settings(undefined)).claude).toBe('max');
  });
});

describe('app-services 연결(소스 구조)', () => {
  const text = readFileSync(resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');

  it('globalPlans는 마지막 실시간 감지(quota:state)와 설정을 합쳐 resolveGlobalPlansFromQuota로 계산한다(지연 참조)', () => {
    expect(text).toContain('let latestPlanQuota: GlobalPlanQuota | null = null;');
    expect(text).toContain('globalPlans: async () => resolveGlobalPlansFromQuota(latestPlanQuota, (await settings.read()).settings),');
    expect(text).toContain('latestPlanQuota = { ...snapshots, ...(deepseek === undefined ? {} : { deepseek }), ...(grok === undefined ? {} : { grok }) };'); // TASK-156: grok 필드도 함께
    expect(text).not.toContain('{ ...current.fallbackPlans, ...current.planOverrides }'); // 옛 계산(감지 누락)
    // 변수는 projects 생성보다 앞서 선언된다(초기화 순환·TDZ 방지).
    expect(text.indexOf('let latestPlanQuota')).toBeLessThan(text.indexOf('const projects = createProjectService('));
  });
});
