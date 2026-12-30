/**
 * TASK-612: Gemini(agy) 모델명·추론 깊이 분리와 이중 접미사 차단 회귀 TDD
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseAgyModelsOutput } from '../../src/main/models/dynamic-catalog';
import { agyModelId } from '../../src/main/protocol/drivers/agy-acp';
import { ModelSwitcher } from '../../src/renderer/components/session/ModelSwitcher';
import { splitModelEffortSuffix, stripEffortFromModelOptions } from '../../src/renderer/logic/dynamic-models';
import { modelChoices, validateRole } from '../../src/renderer/logic/roles';
import { DEFAULT_PLANS } from '../../src/renderer/logic/wizard';

const LIVE = ['gemini-4-neon-low', 'gemini-4-neon-medium', 'gemini-4-neon-high', 'gemini-4-neon-xhigh'];
const PLANS = { ...DEFAULT_PLANS, gemini: 'ultra_5x' as const };

function render(model: string, effort: string | null): { models: string; efforts: string } {
  const html = renderToStaticMarkup(
    createElement(ModelSwitcher, { cli: 'agy', model, effort, plans: PLANS, disabled: false, dynamicModels: LIVE, onRequest: async () => true }),
  );
  const [models = '', efforts = ''] = html.match(/<select[\s\S]*?<\/select>/g) ?? [];
  return { models, efforts };
}

describe('splitModelEffortSuffix · stripEffortFromModelOptions', () => {
  it.each([
    ['gemini-4-neon-high', 'gemini-4-neon', 'high'],
    ['gemini-4-neon-XHigh', 'gemini-4-neon', 'xhigh'],
    ['claude-opus-5-5-medium', 'claude-opus-5-5', 'medium'],
    ['gemini-4-neon', 'gemini-4-neon', null],
    ['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-neon', null],
    ['gemini-4-helium-low', 'gemini-helium', 'low'],
  ])('%s → %s / %s', (raw, model, effort) => {
    expect(splitModelEffortSuffix(raw)).toEqual({ model, effort });
  });

  it('접미사를 떼고 단독 제목 단어를 거른 뒤 대소문자 무시로 중복 제거한다', () => {
    expect(stripEffortFromModelOptions(['Gemini', ...LIVE, 'Claude', 'GEMINI-4-NEON', 'gemini-4-helium-high', 'gemini-helium-low'])).toEqual([
      'gemini-4-neon',
      'gemini-helium',
    ]);
  });
});

describe('ModelSwitcher(agy)', () => {
  it('모델 칸에는 Gemini 4 Neon이 한 번만, 추론 수준은 별도 칸에 표시한다', () => {
    const { models, efforts } = render('gemini-4-neon', 'medium');
    expect(models.match(/>Gemini 4 Neon</g)).toHaveLength(1);
    expect(models).not.toMatch(/High|Medium|Low|XHigh/);
    for (const level of ['low', 'medium', 'high', 'xhigh']) expect(efforts).toContain(`>${level}</option>`);
  });

  it('레거시 결합 ID는 모델과 추론 수준으로 나눠 선택한다', () => {
    const { models, efforts } = render('gemini-4-neon-high', null);
    expect(models).toContain('<option value="gemini-4-neon" selected="">');
    expect(models).not.toContain('value="gemini-4-neon-high"');
    expect(efforts).toContain('<option value="high" selected="">');
  });
});

describe('roles(agy)', () => {
  it('결합 ID를 중복 제거해 모델명만 돌려준다', () => {
    const models = modelChoices('agy', PLANS, undefined, { agy: LIVE });
    expect(models.filter((m) => m.startsWith('gemini-4-neon'))).toEqual(['gemini-4-neon']);
  });

  it('결합 ID인 current의 모델명을 맨 앞에 둔다(동적 목록 유무 모두)', () => {
    for (const dynamic of [{ agy: LIVE }, undefined]) {
      const models = modelChoices('agy', PLANS, 'gemini-helium-high', dynamic);
      expect(models[0]).toBe('gemini-helium');
      expect(models).not.toContain('gemini-helium-high');
    }
  });

  it('조직 개편 제안의 결합 ID는 계속 받는다', () => {
    const draft = { dept: '새 부서', cli: 'agy' as const, model: 'gemini-4-neon-high', effort: 'high' };
    expect(validateRole(draft, [], PLANS, null, { agy: LIVE })).toBeNull();
  });
});

describe('agy main 경로', () => {
  it('추론 접미사를 두 번 붙이지 않는다', () => {
    expect(agyModelId({ model: 'gemini-4-neon-high', effort: 'xhigh' })).toBe('gemini-4-neon-xhigh');
    expect(agyModelId({ model: 'gemini-4-neon-high', effort: 'high' })).toBe('gemini-4-neon-high');
  });

  it('단독 Gemini·Claude 제목을 모델로 읽지 않는다', () => {
    expect(parseAgyModelsOutput('Gemini\n  gemini-4-neon-high\nClaude\n  claude-opus-5-6\n')).toEqual(['gemini-4-neon-high', 'claude-opus-5-6']);
  });
});

describe('Grok 전용 모델 필터 (백엔드 · PC · 태블릿 공용)', () => {
  it('grok 공급자에서는 grok-* 모델만 허용하고 타사 모델·default를 모두 제외한다', async () => {
    const { isProviderModelAllowed } = await import('../../src/main/models/dynamic-catalog');
    const { filterDynamicModelsForCli } = await import('../../src/renderer/logic/dynamic-models');
    const { splitTabletModelCatalog } = await import('../../src/renderer/tablet/TabletShell');

    const polluted = [
      'grok-4.7',
      'grok-4.6',
      'default',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'gemini-4-neon',
      'gpt-6.2-sol',
      'kimi-k3',
      'glm-5.2',
      'grok-4.5',
    ];

    expect(polluted.filter((id) => isProviderModelAllowed('grok', id))).toEqual(['grok-4.7', 'grok-4.6', 'grok-4.5']);
    expect(filterDynamicModelsForCli('grok', polluted)).toEqual(['grok-4.7', 'grok-4.6', 'grok-4.5']);

    const tabletSplit = splitTabletModelCatalog(
      'grok',
      polluted.map((id) => ({ id, tier: 'high' as const, highCost: false })),
    );
    expect(tabletSplit.models.map((m) => m.id)).toEqual(['grok-4.7', 'grok-4.6', 'grok-4.5']);
  });

  it('agy(Gemini) 공급자에서는 순수 Gemini 모델만 허용하고 Orchestrator·Claude·타사 모델을 모두 제외한다', async () => {
    const { isProviderModelAllowed } = await import('../../src/main/models/dynamic-catalog');
    const { filterDynamicModelsForCli } = await import('../../src/renderer/logic/dynamic-models');
    const { splitTabletModelCatalog } = await import('../../src/renderer/tablet/TabletShell');

    const pollutedAgy = [
      'gemini-4-neon-high',
      'gemini-4-neon-medium',
      'gemini-4-carbon-high',
      'gemini-helium-medium',
      'gemini-4-hydrogen-low',
      'gemini-pro-orchestrator-neon',
      'gemini-pro-orchestrator',
      'claude-opus-5-5-high',
      'claude-sonnet-5-5-medium',
      'gpt-6.2-sol',
      'Gemini',
    ];

    expect(pollutedAgy.filter((id) => isProviderModelAllowed('agy', id))).toEqual([
      'gemini-4-neon-high',
      'gemini-4-neon-medium',
      'gemini-4-carbon-high',
      'gemini-helium-medium',
      'gemini-4-hydrogen-low',
    ]);
    expect(filterDynamicModelsForCli('agy', pollutedAgy)).toEqual([
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-helium',
      'gemini-4-hydrogen',
    ]);

    const tabletSplit = splitTabletModelCatalog(
      'agy',
      pollutedAgy.map((id) => ({ id, tier: 'high' as const, highCost: false })),
    );
    expect(tabletSplit.models.map((m) => m.id)).toEqual([
      'gemini-4-neon',
      'gemini-4-carbon',
      'gemini-helium',
      'gemini-4-hydrogen',
    ]);

    const { models } = render('gemini-4-neon', 'medium');
    expect(models).not.toMatch(/orchestrator|claude/i);
  });
});
