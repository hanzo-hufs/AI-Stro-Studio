/**
 * TASK-482 (DEC-558 Beta 2.0.0 Phase 1-A) REQ-1 · REQ-2:
 * DeepSeek 공식(`sk-`) vs Deploy.com 공급자별 모델 필터링 및 ModelSwitcher 회귀 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../contracts/ipc-channels';
import { ModelSwitcher } from '../../src/renderer/components/session/ModelSwitcher';
import {
  DEEPSEEK_DEPLOY_MODELS,
  DEEPSEEK_OFFICIAL_MODELS,
  PLAN_CATALOG,
  detectDeepSeekProviderKind,
  modelsFor,
  modelsForDeepSeekProvider,
} from '../../src/renderer/logic/wizard';

const PLANS_WITH_DEEPSEEK: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'disabled',
};

function renderSwitcher(overrides: Partial<Parameters<typeof ModelSwitcher>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(ModelSwitcher, {
      cli: 'deepseek',
      model: 'deepseek-flash',
      effort: 'medium',
      plans: PLANS_WITH_DEEPSEEK,
      disabled: false,
      onRequest: async () => true,
      ...overrides,
    }),
  );
}

describe('TASK-482 REQ-1 — DeepSeek 공급자 판별 및 모델 목록 순수 함수', () => {
  it('공식·Deploy 상수가 정확한 2종씩으로 분리되어 있다', () => {
    expect(DEEPSEEK_OFFICIAL_MODELS).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    expect(DEEPSEEK_DEPLOY_MODELS).toEqual(['deepseek-ai/deepseek-v4.1-flash-1214', 'zai-org/glm-5.3-flash']);
  });

  it('detectDeepSeekProviderKind: Deploy.com 포함 시 deploy, 공식 잔액·null·undefined 시 official', () => {
    expect(detectDeepSeekProviderKind('Deploy.com 연결됨')).toBe('deploy');
    expect(detectDeepSeekProviderKind('종량제 · deploy.com')).toBe('deploy');
    expect(detectDeepSeekProviderKind('잔액 약 $15.00 (50%)')).toBe('official');
    expect(detectDeepSeekProviderKind(null)).toBe('official');
    expect(detectDeepSeekProviderKind(undefined)).toBe('official');
    expect(detectDeepSeekProviderKind('')).toBe('official');
  });

  it('modelsForDeepSeekProvider: 공급자별 2종만 반환한다', () => {
    expect(modelsForDeepSeekProvider('Deploy.com 연결됨')).toEqual(DEEPSEEK_DEPLOY_MODELS);
    expect(modelsForDeepSeekProvider('잔액 약 $15.00 (50%)')).toEqual(DEEPSEEK_OFFICIAL_MODELS);
    expect(modelsForDeepSeekProvider(null)).toEqual(DEEPSEEK_OFFICIAL_MODELS);
    expect(modelsForDeepSeekProvider(undefined)).toEqual(DEEPSEEK_OFFICIAL_MODELS);
  });

  it('PLAN_CATALOG.deepseek 기본 목록은 일반 공개 사용자 기준 공식 모델 2종이 우선 배치된다', () => {
    const payg = PLAN_CATALOG.deepseek.plans.find((p) => p.id === 'pay-as-you-go');
    expect(payg?.models.slice(0, 2)).toEqual(DEEPSEEK_OFFICIAL_MODELS);
    expect(modelsFor('deepseek', PLANS_WITH_DEEPSEEK).slice(0, 2)).toEqual(DEEPSEEK_OFFICIAL_MODELS);
  });
});

describe('TASK-482 REQ-1 — ModelSwitcher DeepSeek 공급자별 UI 필터링 회귀', () => {
  it('공식 잔액 라벨 또는 기본 상태에서는 공식 2종만 표시하고 Deploy 모델을 섞지 않는다', () => {
    for (const label of ['잔액 약 $15.00 (50%)', null, undefined]) {
      const html = renderSwitcher({ deepseekRawPlanLabel: label });
      expect(html).toContain('value="deepseek-flash"');
      expect(html).toContain('value="deepseek-v4-pro"');
      expect(html).not.toContain('value="deepseek-ai/deepseek-v4.1-flash-1214"');
      expect(html).not.toContain('value="zai-org/glm-5.3-flash"');
    }
  });

  it('Deploy.com 라벨이 전달되면 Deploy 2종을 표시한다', () => {
    const html = renderSwitcher({
      model: 'deepseek-ai/deepseek-v4.1-flash-1214',
      deepseekRawPlanLabel: 'Deploy.com 연결됨',
    });
    expect(html).toContain('value="deepseek-ai/deepseek-v4.1-flash-1214"');
    expect(html).toContain('value="zai-org/glm-5.3-flash"');
    expect(html).not.toContain('value="deepseek-flash"');
    expect(html).not.toContain('value="deepseek-v4-pro"');
  });

  it('라벨 미전달이라도 현재 모델/동적 모델이 Deploy 계열이면 Deploy 2종을 표시한다', () => {
    const html = renderSwitcher({
      model: 'deepseek-ai/deepseek-v4.1-flash-1214',
      deepseekRawPlanLabel: undefined,
    });
    expect(html).toContain('value="deepseek-ai/deepseek-v4.1-flash-1214"');
    expect(html).toContain('value="zai-org/glm-5.3-flash"');
    expect(html).not.toContain('value="deepseek-flash"');
  });

  it('이미 선택된 모델이 공급자 목록에 없어도 맨 앞에 안전하게 보존된다', () => {
    const html = renderSwitcher({
      model: 'legacy-deepseek-custom',
      deepseekRawPlanLabel: '잔액 약 $15.00 (50%)',
    });
    expect(html).toContain('value="legacy-deepseek-custom"');
    expect(html).toContain('value="deepseek-flash"');
    expect(html).toContain('value="deepseek-v4-pro"');
  });

  it('DEC-33 정적 가드: ModelSwitcher.tsx에 인라인 style=이 없다', () => {
    const src = readFileSync(resolve(__dirname, '../../src/renderer/components/session/ModelSwitcher.tsx'), 'utf8');
    expect(src).not.toMatch(/\sstyle=\{/);
    expect(src).not.toMatch(/\sstyle="/);
  });
});
