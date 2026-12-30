/**
 * TASK-147 REQ-2·REQ-3·REQ-4 (DEC-217, Q-119:1): 요금제 전역 단일 진실 원천 — 렌더러 `resolveGlobalPlans`,
 * `ProjectManageModal` `적용 요금제` 읽기 전용 요약 + `전역 설정에서 변경 ↗`, Studio·SettingsView 연결.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CliQuotaPayload, PersonalPlansConfig, ProjectSummary } from '../../../contracts/ipc-channels';
import { ProjectManageModal } from '../../../src/renderer/components/project/ProjectManageModal';
import { effectivePlan, resolveGlobalPlans, type QuotaSnapshots } from '../../../src/renderer/logic/quota';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { AI_KEYS, DEFAULT_PLANS } from '../../../src/renderer/logic/wizard';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

function snap(cli: CliQuotaPayload['cli'], over: Partial<CliQuotaPayload> = {}): CliQuotaPayload {
  return { cli, detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: null, rawPlanLabel: null, fiveHour: null, weekly: null, condition: 'fresh', source: 'cli-live', error: null, ...over } as CliQuotaPayload;
}
const settings = (planOverrides: Record<string, string> | undefined, fallbackPlans: Record<string, string> = {}) => ({
  planOverrides: planOverrides as never,
  fallbackPlans: { ...DEFAULT_PLANS, ...fallbackPlans } as unknown as PersonalPlansConfig,
});

describe('REQ-2 resolveGlobalPlans — 수동 보정 > 자동 감지 > 폴백', () => {
  it('모든 AI_KEYS를 effectivePlan.planId로 채운다', () => {
    const quota = { claude: snap('claude', { detectedPlan: 'max' }), codex: snap('codex', { detectedPlan: 'plus' }), agy: snap('agy'), copilot: snap('copilot') } as unknown as QuotaSnapshots;
    const s = settings({ codex: 'go' });
    const plans = resolveGlobalPlans(quota, s);
    for (const ai of AI_KEYS) expect(plans[ai] ?? 'disabled').toBe(effectivePlan(ai, quota, s).planId);
  });

  it('수동 보정이 자동 감지보다 앞선다', () => {
    const quota = { claude: snap('claude', { detectedPlan: 'pro' }) } as unknown as QuotaSnapshots;
    expect(resolveGlobalPlans(quota, settings({ claude: 'ultra' })).claude).toBe('ultra');
  });

  it('보정이 없으면 실시간 자동 감지값(폴백보다 앞선다) — 전역 따르기 시 Claude가 기본 폴백으로 내려가지 않는다', () => {
    const quota = { claude: snap('claude', { detectedPlan: 'max' }), codex: snap('codex', { detectedPlan: 'pro_200' }) } as unknown as QuotaSnapshots;
    const plans = resolveGlobalPlans(quota, settings(undefined, { claude: 'pro', codex: 'free' }));
    expect(plans.claude).toBe('max');
    expect(plans.codex).toBe('pro_200');
  });

  it('감지 불가(source unavailable)·카탈로그에 없는 감지값·스냅샷 없음은 폴백', () => {
    const quota = { claude: snap('claude', { detectedPlan: 'max', source: 'unavailable' }), codex: snap('codex', { detectedPlan: 'enterprise' }) } as unknown as QuotaSnapshots;
    const plans = resolveGlobalPlans(quota, settings(undefined, { claude: 'pro', codex: 'free', gemini: 'plus' }));
    expect(plans).toMatchObject({ claude: 'pro', codex: 'free', gemini: 'plus' });
    expect(resolveGlobalPlans(null, settings(undefined, { claude: 'ultra' })).claude).toBe('ultra');
  });

  it('미설치는 disabled(수동 보정이 있으면 보정이 우선)', () => {
    const quota = { claude: snap('claude', { installed: false, source: 'unavailable' }), codex: snap('codex', { installed: false }) } as unknown as QuotaSnapshots;
    const plans = resolveGlobalPlans(quota, settings({ codex: 'plus' }, { claude: 'max', codex: 'free' }));
    expect(plans.claude).toBe('disabled');
    expect(plans.codex).toBe('plus');
  });

  it('DeepSeek는 자동 활성화 금지 — 키·설치가 있어도 사용자 선택값(폴백)만, 미지정은 disabled', () => {
    const quota = { deepseek: snap('deepseek', { detectedPlan: 'pay-as-you-go', rawPlanLabel: '잔액 약 $15.00 (50%)' }) } as unknown as QuotaSnapshots;
    expect(resolveGlobalPlans(quota, settings(undefined)).deepseek ?? 'disabled').toBe('disabled');
    expect(resolveGlobalPlans(quota, settings(undefined, { deepseek: 'pay-as-you-go' })).deepseek).toBe('pay-as-you-go');
    expect(resolveGlobalPlans(quota, settings({ deepseek: 'pay-as-you-go' })).deepseek).toBe('pay-as-you-go');
    const missing = { deepseek: snap('deepseek', { installed: false }) } as unknown as QuotaSnapshots;
    expect(resolveGlobalPlans(missing, settings(undefined, { deepseek: 'pay-as-you-go' })).deepseek).toBe('disabled');
  });
});

describe('REQ-3 ProjectManageModal — 적용 요금제 탭은 읽기 전용 요약 + 전역 설정 바로가기', () => {
  const project: ProjectSummary = {
    id: 'p1', name: 'AI_Stro', initials: 'AI', dirPath: 'C:\\Dev\\AI_Stro', kitVersion: 'v1.0', orgPreset: 'B',
    plans: { claude: 'pro', codex: 'free', gemini: 'free' } as PersonalPlansConfig,
    roles: [{ rank: 'Head', dept: 'PM', cli: 'claude', model: 'Opus 5.5', effort: 'high' }],
    hasHub: true, hasGit: true, lastOpenedAt: '2026-12-17T00:00:00Z', customPlansOverride: true,
  };
  const globalPlans = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go' } as unknown as PersonalPlansConfig;
  const render = (tab: 'plans' | 'overview', onOpen?: () => void) => renderToStaticMarkup(createElement(ProjectManageModal, {
    project, initialTab: tab, globalPlans, slotUse: null, onClose: () => undefined, onUpdated: () => undefined, onDeleted: () => undefined,
    ...(onOpen === undefined ? {} : { onOpenGlobalSettings: onOpen }),
  }));

  it('안내 한 줄 + 5종 AI 현재 적용 요금제 표 + `전역 설정에서 변경 ↗` 버튼, 옛 편집 UI는 없다', () => {
    const html = render('plans', () => undefined);
    expect(html).toContain('AI 구독·API 요금제는 앱 전역 설정 1곳에서 통합 관리하며 모든 프로젝트에 동일하게 적용됩니다.');
    expect(html).toContain('전역 설정에서 변경 ↗');
    expect(html).toContain('aria-label="현재 적용 중인 요금제"');
    // 프로젝트의 옛 값(pro/free)이 아니라 전역 값이 보인다(5종).
    expect(html).toContain('Claude Max');
    expect(html).toContain('ChatGPT Plus');
    expect(html).toContain('Google AI Pro');
    expect(html).toContain('GitHub Copilot Pro · 학생 무료');
    expect(html).toContain('DeepSeek 종량제');
    expect(html).not.toContain('<select');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('전역 설정의 요금제 따르기');
    expect(html).not.toContain('요금제 정책 저장');
  });

  it('개요 요약의 요금제 행은 "전역 설정 통합 적용"(프로젝트 전용 표기 없음)', () => {
    const html = render('overview');
    expect(html).toContain('전역 설정 통합 적용');
    expect(html).not.toContain('프로젝트 전용');
    expect(html).not.toContain('전역 설정 따름');
  });

  it('소스: 바로가기 버튼은 onOpenGlobalSettings를 호출하고, 저장(plans-update) 호출은 더 이상 없다', () => {
    const text = src('components/project/ProjectManageModal.tsx');
    expect(text).toContain('onClick={() => onOpenGlobalSettings?.()}');
    expect(text).not.toContain('project:plans-update');
    expect(text).not.toMatch(/style=\{/);
    expect(text.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('REQ-2·3 Studio · SettingsView 연결(소스 구조)', () => {
  it('Studio는 globalPlans를 resolveGlobalPlans(global.quota, global.settings)로 구하고 모달 바로가기를 설정 화면에 연결한다', () => {
    const text = src('components/shell/Studio.tsx');
    expect(text).toContain('const globalPlans = resolveGlobalPlans(global.quota, global.settings);');
    expect(text).toContain("onOpenGlobalSettings={() => { setManage(null); openSettings(project?.id ? 'project' : 'global'); }}");
    expect(text).not.toContain('applyOverrides(');
  });

  it('SettingsView는 요금제를 고르면 수동 보정과 폴백을 한 번에 저장하고, 자동 감지 따름은 보정만 지운다', () => {
    const text = src('components/views/SettingsView.tsx');
    const fn = /const setPlan = \(ai: AiKey, planId: string\) => \{[\s\S]*?\n  \};/.exec(text)?.[0] ?? '';
    expect(fn).toContain('withOverride(settings.planOverrides, ai, null)');
    expect(fn).toContain('save({ planOverrides: withOverride(settings.planOverrides, ai, planId), fallbackPlans }');
    expect(text).not.toContain('setFallback(');
    expect(text).not.toContain('setOverride(');
  });

  it('기본 설정에서 resolveGlobalPlans는 폴백 기본값과 같다(회귀)', () => {
    const plans = resolveGlobalPlans(null, DEFAULT_GLOBAL_SETTINGS);
    for (const ai of AI_KEYS) expect(plans[ai] ?? 'disabled').toBe(DEFAULT_GLOBAL_SETTINGS.fallbackPlans[ai] ?? 'disabled');
  });
});
