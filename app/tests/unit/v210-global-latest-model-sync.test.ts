import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import { toCliModelId } from '../../src/main/ipc/model-ids';
import { modelsForPlan, setupModelScore } from '../../src/main/setup-session/catalog';
import { recommendSetupModel } from '../../src/main/setup-session/recommend';
import { wizardModelOptions, refreshWizardRecommendation } from '../../src/renderer/components/wizard/ProjectWizard';
import { AddRoleModal } from '../../src/renderer/components/project/AddRoleModal';
import { OrgTab } from '../../src/renderer/components/project/OrgTab';
import { RoleFields } from '../../src/renderer/components/project/RoleFields';
import { addRole, batchUpdateRoles, defaultDraft, IDLE_SLOTS, modelChoices, updateRole } from '../../src/renderer/logic/roles';
import { DEFAULT_PLANS, modelScore } from '../../src/renderer/logic/wizard';

describe('TASK-536 모델 카탈로그', () => {
  it('정적 기본값과 데모에서 이전 Opus 기본값을 제거한다', () => {
    for (const path of ['main/setup-session/catalog.ts', 'renderer/logic/wizard.ts', 'renderer/data/demo.ts']) {
      expect(readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')).not.toContain("'Opus 5.5'");
    }
  });

  it.each([setupModelScore, modelScore])('패밀리와 버전으로 점수를 계산한다', (score) => {
    expect(score('Opus 5.7')).toBeGreaterThan(score('Opus 5.5'));
    expect(score('claude-opus-6-0')).toBeGreaterThan(score('Opus 5.7'));
    expect(score('Opus 5.10')).toBeGreaterThan(score('Opus 5.9'));
    expect(score('Fable 1')).toBeGreaterThanOrEqual(score('claude-opus-6-0'));
    expect(score('sonnet 6.0')).toBeGreaterThan(score('sonnet 5.5'));
    expect(score('haiku 6.0')).toBeGreaterThan(score('haiku 5.5'));
    expect(score('gpt-6.5-sol')).toBeGreaterThan(score('GPT-6.2 Sol'));
    expect(score('gpt-5.9')).toBeGreaterThan(score('gpt-5.1'));
    expect(score('gemini-5-neon')).toBeGreaterThan(score('gemini-4-neon'));
  });

  it('활성 요금제에서 CLI 정본으로 추천하고, 비활성 요금제는 제외한다', () => {
    const dynamic = { claude: ['claude-opus-5-7', 'claude-opus-5-6'] };
    expect(modelsForPlan('claude', DEFAULT_PLANS, dynamic)).toEqual(dynamic.claude);
    expect(modelsForPlan('claude', { ...DEFAULT_PLANS, claude: 'disabled' }, dynamic)).toEqual([]);
    expect(recommendSetupModel(DEFAULT_PLANS, undefined, dynamic).primary?.model).toBe('claude-opus-5-7');
  });

  it('Set-UP 옵션에 새 ID의 표시명을 먼저 두고 동급 추천을 갱신한다', () => {
    const dynamic = { claude: ['claude-opus-5-7', 'claude-sonnet-6-0'] };
    expect(wizardModelOptions('claude', DEFAULT_PLANS, dynamic)[0]).toEqual({
      id: 'claude-opus-5-7', label: 'Claude Opus 5.7',
    });
    expect(refreshWizardRecommendation('Opus 5.5', dynamic.claude)).toBe('claude-opus-5-7');
    expect(refreshWizardRecommendation('Sonnet 7.0', dynamic.claude)).toBe('Sonnet 7.0');
  });

  it('최신과 기존 Claude 표시명을 CLI ID로 변환한다', () => {
    expect(toCliModelId('claude', 'Opus 5.6')).toBe('claude-opus-5-6');
    expect(toCliModelId('claude', 'claude-opus-5-6')).toBe('claude-opus-5-6');
    expect(toCliModelId('claude', 'Fable 1')).toBe('claude-fable-1');
    expect(toCliModelId('claude', 'Opus 5.5')).toBe('claude-opus-5-5');
  });

  it('대상 화면에서 JSX 인라인 스타일을 사용하지 않는다', () => {
    for (const path of ['wizard/ProjectWizard.tsx', 'project/AddRoleModal.tsx', 'project/OrgTab.tsx', 'project/RoleFields.tsx', 'project/ProjectManageModal.tsx', 'shell/Studio.tsx']) {
      expect(readFileSync(new URL(`../../src/renderer/components/${path}`, import.meta.url), 'utf8'))
        .not.toMatch(/\bstyle\s*=\s*\{\s*\{/);
    }
  });
});

describe('TASK-536-R1 역할 모델 카탈로그', () => {
  const plans = DEFAULT_PLANS;
  const dynamicModelsByCli = { claude: ['claude-opus-5-7', 'claude-opus-5-6'] };
  const draft = { ...defaultDraft(plans, dynamicModelsByCli), dept: '신규 부서' };
  const project: ProjectSummary = {
    id: 'role-models',
    name: '역할 모델 테스트',
    initials: 'RM',
    dirPath: 'C:/Dev/RoleModels',
    kitVersion: 'v1.0',
    orgPreset: 'B',
    plans,
    roles: [
      { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: '기존 부서', cli: 'claude', model: 'Opus 4.6', effort: 'medium' },
    ],
    hasHub: true,
    hasGit: true,
    lastOpenedAt: '2026-12-23T00:00:00Z',
    setupPending: false,
  };
  const noop = () => undefined;

  it('공용 필드, 부서 추가, 조직도의 모델 목록에서 CLI 신모델을 첫 옵션으로 표시한다', () => {
    const shared = { project, plans, dynamicModelsByCli, onUpdated: noop };
    const views = [
      createElement(RoleFields, { draft, plans, dynamicModelsByCli, currentModel: 'Opus 4.6', onChange: noop }),
      createElement(AddRoleModal, { ...shared, onClose: noop }),
      createElement(OrgTab, { ...shared, slotUse: IDLE_SLOTS, saving: false, run: async () => undefined }),
    ];
    for (const view of views) {
      const html = renderToStaticMarkup(view);
      expect(html).toMatch(/<select[^>]*-model"[^>]*><option value="claude-opus-5-7"[^>]*>Claude Opus 5\.7<\/option>/);
      expect(html).not.toMatch(/\sstyle=/);
    }
    expect(renderToStaticMarkup(views[0]!)).toContain('value="Opus 4.6"');
  });

  it('신모델의 원본 ID를 추가·개별 변경·일괄 변경에 저장한다', () => {
    const edited = { ...draft, dept: '기존 부서' };
    expect(addRole(project.roles, draft, plans, dynamicModelsByCli))
      .toMatchObject({ ok: true, roles: [...project.roles, { model: 'claude-opus-5-7' }] });
    for (const result of [
      updateRole(project.roles, 1, edited, plans, IDLE_SLOTS, dynamicModelsByCli),
      batchUpdateRoles(project.roles, [1], draft, plans, IDLE_SLOTS, dynamicModelsByCli),
    ]) {
      expect(result).toMatchObject({ ok: true, roles: [project.roles[0], { model: 'claude-opus-5-7' }] });
    }
    expect(addRole(project.roles, draft, plans).ok).toBe(false);
    expect(addRole(project.roles, draft, { ...plans, claude: 'disabled' }, dynamicModelsByCli).ok).toBe(false);
    expect(addRole(project.roles, { ...draft, model: 'unlisted-model' }, plans, dynamicModelsByCli).ok).toBe(false);
    expect(modelChoices('claude', plans, 'Opus 4.6', { claude: [] })[0]).toBe('Opus 4.6');
  });
});
