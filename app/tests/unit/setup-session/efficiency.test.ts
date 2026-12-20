/**
 * TASK-299 REQ-2: 1~5단계 속도↔토큰 효율 엔진 · 요금제 1세션 보호 · set-efficiency-stage.
 */
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  buildOrgForEfficiencyStage, createSetupSession, planTokenCapacity, recommendEfficiencyStage,
  validateCustomRoles,
} from '../../../src/main/setup-session';
import type { SetupPlanSummary } from '../../../src/main/setup-session';

const RICH = '팀 사용자가 쓰는 웹 대시보드. Next.js + Supabase, 로그인과 알림이 핵심 기능.';

const abundant: PersonalPlansConfig = {
  claude: 'max',
  codex: 'pro_200',
  gemini: 'ultra_20x',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};

const tightAll: PersonalPlansConfig = {
  claude: 'pro',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'free',
  deepseek: 'disabled',
  grok: 'disabled',
};

const medium: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'disabled',
  grok: 'disabled',
};

const mixedProtect: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'disabled',
  copilot: 'disabled',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};

const largeDraft: SetupPlanSummary = {
  topic: '엔터프라이즈 협업 플랫폼',
  goal: '전사 워크플로와 권한·감사·실시간 협업을 한 제품으로 묶는다',
  audience: '대기업 운영팀',
  mvpFeatures: ['SSO', '권한', '감사로그', '실시간 협업', '대시보드', '알림', '검색', '리포트'],
  stackAndConstraints: 'Next.js TypeScript React Electron Postgres AWS Android iOS',
  outOfScope: '',
};

const smallDraft: SetupPlanSummary = {
  topic: '메모',
  goal: '개인 메모',
  audience: '나',
  mvpFeatures: ['메모'],
  stackAndConstraints: '',
  outOfScope: '',
};

const midDraft: SetupPlanSummary = {
  topic: '팀 대시보드',
  goal: '팀 내부 웹 대시보드',
  audience: '팀 내부',
  mvpFeatures: ['로그인', '대시보드'],
  stackAndConstraints: 'Next.js',
  outOfScope: '',
};

function sessionsOf(roles: readonly ProjectRoleSpec[], cli: ProjectRoleSpec['cli']): number {
  return roles.filter((role) => role.cli === cli).length;
}

describe('planTokenCapacity 티어표', () => {
  it('very-high / high / tight / off 를 요금제 id 로 가른다', () => {
    expect(planTokenCapacity('claude', abundant)).toBe('high');
    expect(planTokenCapacity('deepseek', abundant)).toBe('very-high');
    expect(planTokenCapacity('codex', abundant)).toBe('very-high');
    expect(planTokenCapacity('gemini', abundant)).toBe('very-high');
    expect(planTokenCapacity('grok', abundant)).toBe('high');
    expect(planTokenCapacity('claude', tightAll)).toBe('tight');
    expect(planTokenCapacity('codex', tightAll)).toBe('tight');
    expect(planTokenCapacity('gemini', { ...tightAll, gemini: 'disabled' })).toBe('off');
  });
});

describe('recommendEfficiencyStage', () => {
  it('대규모+여유 요금제 2종 이상은 2단계를 추천한다', () => {
    const rec = recommendEfficiencyStage(abundant, largeDraft);
    expect(rec.stage).toBe(2);
    expect(rec.reason).toMatch(/2단계|속도 우선/);
  });

  it('소규모 또는 전원 타이트 요금제는 4~5단계를 추천한다', () => {
    expect(recommendEfficiencyStage(tightAll, smallDraft).stage).toBeGreaterThanOrEqual(4);
    expect(recommendEfficiencyStage(tightAll, smallDraft).stage).toBeLessThanOrEqual(5);
    expect(recommendEfficiencyStage(tightAll, midDraft).stage).toBeGreaterThanOrEqual(4);
  });

  it('중형·표준은 3단계를 추천한다', () => {
    expect(recommendEfficiencyStage(medium, midDraft).stage).toBe(3);
  });
});

describe('buildOrgForEfficiencyStage', () => {
  it('1단계에서 Codex Plus·Claude Pro는 1세션 보호, DeepSeek·Claude Max·Grok Pro만 2+세션이다', () => {
    const { roles, tradeoffsNote } = buildOrgForEfficiencyStage(mixedProtect, 1, largeDraft);
    expect(validateCustomRoles(roles, mixedProtect)).toBeNull();
    expect(roles.filter((role) => role.rank === 'Head')).toHaveLength(1);
    expect(roles.filter((role) => role.rank === 'Head')[0]?.cli).not.toMatch(/deepseek|grok/);
    expect(sessionsOf(roles, 'codex')).toBe(1);
    expect(sessionsOf(roles, 'claude')).toBeGreaterThanOrEqual(2);
    expect(sessionsOf(roles, 'deepseek')).toBeGreaterThanOrEqual(2);
    expect(sessionsOf(roles, 'grok')).toBeGreaterThanOrEqual(2);
    expect(tradeoffsNote).toMatch(/Codex plus는 토큰 한도가 타이트해 1세션으로 보호/);

    const proOnly: PersonalPlansConfig = {
      claude: 'pro', codex: 'disabled', gemini: 'disabled', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled',
    };
    const protectedPro = buildOrgForEfficiencyStage(proOnly, 1, largeDraft);
    expect(sessionsOf(protectedPro.roles, 'claude')).toBe(1);
    expect(validateCustomRoles(protectedPro.roles, proOnly)).toBeNull();
  });

  it('3단계는 활성 AI당 1세션이고 부서명이 중복되지 않는다', () => {
    const { roles } = buildOrgForEfficiencyStage(mixedProtect, 3, midDraft);
    expect(validateCustomRoles(roles, mixedProtect)).toBeNull();
    const depts = roles.map((role) => role.dept.trim());
    expect(new Set(depts).size).toBe(depts.length);
    expect(sessionsOf(roles, 'claude')).toBe(1);
    expect(sessionsOf(roles, 'deepseek')).toBe(1);
    expect(sessionsOf(roles, 'grok')).toBe(1);
    expect(sessionsOf(roles, 'codex')).toBe(1);
  });

  it('5단계는 Head 통합 1세션 또는 Head+최상위 Body 1명이다', () => {
    const one: PersonalPlansConfig = {
      claude: 'pro', codex: 'disabled', gemini: 'disabled', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled',
    };
    const merged = buildOrgForEfficiencyStage(one, 5);
    expect(merged.roles).toHaveLength(1);
    expect(merged.roles[0]?.rank).toBe('Head');

    const compressed = buildOrgForEfficiencyStage(mixedProtect, 5);
    expect(compressed.roles.filter((role) => role.rank === 'Head')).toHaveLength(1);
    expect(compressed.roles.filter((role) => role.rank === 'Body')).toHaveLength(1);
    expect(validateCustomRoles(compressed.roles, mixedProtect)).toBeNull();
  });
});

describe('set-efficiency-stage 상태 전이', () => {
  it('confirm-plan 이후 1~5단계 전환이 roles를 바꾸고 notice를 초기화한다', () => {
    const session = createSetupSession({ projectName: 'MySaaS', plans: mixedProtect, topic: RICH });
    expect(session.confirmPlan().ok).toBe(true);
    expect(session.getState().org.recommendedEfficiencyStage).toBeGreaterThanOrEqual(1);
    expect(session.acknowledgeNotice().ok).toBe(true);
    expect(session.getState().phase).toBe('notice-pending');

    for (const stage of [1, 2, 3, 4, 5] as const) {
      const result = session.setEfficiencyStage(stage);
      expect(result.ok, result.ok ? undefined : result.reason).toBe(true);
      expect(result.state.phase).toBe('org-design');
      expect(result.state.org.efficiencyStage).toBe(stage);
      expect(result.state.org.noticeAcknowledged).toBe(false);
      expect(validateCustomRoles(result.state.org.roles, mixedProtect)).toBeNull();
    }
  });

  it('Step 1에서는 set-efficiency-stage를 거부한다', () => {
    const session = createSetupSession({ projectName: 'MySaaS', plans: mixedProtect, topic: RICH });
    const refused = session.setEfficiencyStage(1);
    expect(refused.ok).toBe(false);
    expect(refused.state.step).toBe(1);
  });
});
