import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProjectRoleSpec } from '../../contracts/ipc-channels';
import { toCliModelId } from '../../src/main/ipc/model-ids';
import { SETUP_PLAN_MODELS } from '../../src/main/setup-session/catalog';
import { applyAnswerToPlan, emptyAxes, emptyPlanSummary } from '../../src/main/setup-session/interview';
import { validateCustomRoles } from '../../src/main/setup-session/org';
import { createCustomRole } from '../../src/renderer/components/setup/SetupSessionView';
import { PLAN_CATALOG } from '../../src/renderer/logic/wizard';

describe('TASK-458 Set-UP 커스텀 역할', () => {
  it('같은 CLI 모델을 사용하고 이미 있는 부서 번호를 건너뛴다', () => {
    const roles: ProjectRoleSpec[] = [
      { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: ' 커스텀 역할 3 ', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
    ];
    const role = createCustomRole(roles);
    expect(role).toMatchObject({ rank: 'Body', cli: 'agy', model: 'gemini-4-neon', dept: '커스텀 역할 4' });
    expect(validateCustomRoles([...roles, role])).toBeNull();
  });

  it('첫 역할 모델이 공백이면 같은 CLI의 다음 모델을 찾는다', () => {
    const roles: ProjectRoleSpec[] = [
      { rank: 'Head', dept: '지휘실', cli: 'codex', model: '  ', effort: 'high' },
      { rank: 'Body', dept: '개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
      { rank: 'Body', dept: '검증팀', cli: 'codex', model: 'GPT-6.2 Mini', effort: 'medium' },
    ];
    expect(createCustomRole(roles).model).toBe('GPT-6.2 Mini');
    expect(createCustomRole(roles.slice(0, 2)).model).toBe(PLAN_CATALOG.codex.plans[0]?.models[0]);
    expect(createCustomRole([]).model.trim()).not.toBe('');
  });
});

describe('TASK-458 Codex 무료 모델', () => {
  it.each(['GPT-6 Luna / Mini', 'GPT-6 Luna / Mini (무료)', 'gpt-6-luna-mini'])(
    '레거시 모델 %s를 GPT-6.2 Mini ID로 변환한다',
    (alias) => expect(toCliModelId('codex', alias)).toBe('gpt-6.2-mini'),
  );

  it('두 카탈로그의 무료 요금제 모델이 일치하고 Luna 모델을 포함하지 않는다', () => {
    const main = SETUP_PLAN_MODELS.codex.find(({ id }) => id === 'free')?.models;
    const renderer = PLAN_CATALOG.codex.plans.find(({ id }) => id === 'free')?.models;
    expect(main).toEqual(renderer);
    expect(main?.join(' ')).not.toMatch(/luna/i);
    expect(toCliModelId('codex', main?.[0] ?? '')).toBe('gpt-6.2-mini');
  });
});

describe('TASK-458 실기 QA UX', () => {
  it.each([
    ['포모도로 25/5 타이머', ['포모도로 25/5 타이머']],
    ['칸반(대기/진행, 완료)/통계, 포모도로 25/5 타이머', ['칸반(대기/진행, 완료)', '통계', '포모도로 25/5 타이머']],
  ])('MVP 입력 %s의 숫자·괄호 안 구분자를 보존한다', (input, expected) => {
    const plan = applyAnswerToPlan(emptyPlanSummary(), `목표: 일정 관리 / 핵심 MVP: ${input}`, emptyAxes());
    expect(plan.mvpFeatures).toEqual(expected);
  });

  it('자리비움 서랍의 세션 헤더에 줄바꿈과 모델 말줄임을 적용한다', () => {
    const css = readFileSync(new URL('../../src/renderer/styles/v19-away-screensaver.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.away-ss-head-body \.stage-id\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.away-ss-head-body \.model-pill-wrap\s*\{[^}]*max-width:\s*100%/);
    expect(css).toMatch(/\.away-ss-head-body \.model-pill\s*\{[^}]*text-overflow:\s*ellipsis/);
  });
});
