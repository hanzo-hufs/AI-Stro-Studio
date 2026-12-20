/**
 * TASK-261 REQ-2 Step 2: 단일 AI 분할/통합 장단점 + 커스텀 + 공고 미확인 시 Step 3 차단.
 */
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  createSetupSession, recommendOrgRoles, validateCustomRoles,
} from '../../../src/main/setup-session';

const many: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'pro',
};
const one: PersonalPlansConfig = {
  claude: 'pro', codex: 'disabled', gemini: 'disabled', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled',
};
const two: PersonalPlansConfig = {
  claude: 'max', codex: 'disabled', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled',
};

const RICH = '팀 사용자가 쓰는 웹 대시보드. Next.js + Supabase, 로그인과 알림이 핵심 기능.';

function toOrg(plans: PersonalPlansConfig) {
  const session = createSetupSession({ projectName: 'MySaaS', plans, topic: RICH });
  expect(session.confirmPlan().ok).toBe(true);
  return session;
}

describe('REQ-2 Step 2 조직도', () => {
  it('추천 편성은 Head 1 + 활성 Body를 만들고, AI가 1~2개면 분할/통합 장단점을 안내한다', () => {
    const recommended = recommendOrgRoles(many, 'recommended');
    expect(recommended.filter((role) => role.rank === 'Head')).toHaveLength(1);
    expect(recommended.some((role) => role.cli === 'agy' && role.rank === 'Head')).toBe(true);
    expect(recommended.some((role) => role.cli === 'deepseek' && role.rank === 'Body')).toBe(true);
    expect(recommended.some((role) => role.cli === 'grok' && role.rank === 'Body')).toBe(true);

    const session = toOrg(one);
    expect(session.getState().org.tradeoffsNote).toContain('세션 분할');
    expect(session.getState().org.tradeoffsNote).toContain('단일 세션 통합');
    expect(session.getState().org.efficiencyStage === 4 || session.getState().org.efficiencyStage === 5).toBe(true);
    expect(session.getState().org.roles.filter((role) => role.cli === 'claude')).toHaveLength(1);

    const legacySplit = recommendOrgRoles(one, 'single-ai-split');
    expect(legacySplit).toHaveLength(2);
    expect(legacySplit.every((role) => role.cli === 'claude')).toBe(true);

    const split = session.setOrgMode('single-ai-split');
    expect(split.ok).toBe(true);
    expect(split.state.org.efficiencyStage).toBe(1);
    expect(split.state.org.roles.filter((role) => role.cli === 'claude')).toHaveLength(1);
    expect(split.state.org.tradeoffsNote).toMatch(/1세션으로 보호/);

    const merged = session.setOrgMode('single-ai-merged');
    expect(merged.ok).toBe(true);
    expect(merged.state.org.efficiencyStage).toBe(5);
    expect(merged.state.org.roles).toEqual([
      expect.objectContaining({ rank: 'Head', cli: 'claude' }),
    ]);
    expect(merged.state.org.noticeAcknowledged).toBe(false);
  });

  it('AI 2개여도 장단점 문구를 주고, 완전 커스텀은 Head 1개 이상이면 그대로 수용한다', () => {
    const session = toOrg(two);
    expect(session.getState().org.tradeoffsNote).toContain('세션 분할');
    expect(session.getState().org.tradeoffsNote).toContain('단일 세션 통합');
    const custom: ProjectRoleSpec[] = [
      { rank: 'Head', dept: '나의 지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
      { rank: 'Body', dept: '프론트', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
      { rank: 'Body', dept: '실험팀', cli: 'claude', model: 'Haiku 5.5', effort: 'medium' },
    ];
    const result = session.setCustomRoles(custom);
    expect(result.ok).toBe(true);
    expect(result.state.org.mode).toBe('custom');
    expect(result.state.org.roles).toEqual(custom);
  });

  it('Head가 없거나 Body 전용 AI를 Head로 두면 커스텀을 거부한다', () => {
    expect(validateCustomRoles([])).toMatch(/Head/);
    expect(validateCustomRoles([{ rank: 'Body', dept: '구현', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' }])).toMatch(/Head가 없습니다/);
    expect(validateCustomRoles([{ rank: 'Head', dept: '지휘', cli: 'grok', model: 'grok-4.6', effort: 'medium' }])).toMatch(/Body 전용/);
    const session = toOrg(many);
    expect(session.setCustomRoles([{ rank: 'Body', dept: '구현', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' }]).ok).toBe(false);
  });

  it('공고를 확인하지 않으면 startApply·runApply를 거부한다', async () => {
    const session = toOrg(many);
    const start = session.startApply();
    expect(start.ok).toBe(false);
    expect(start.ok ? undefined : start.reason).toMatch(/공고/);
    expect(start.state.step).toBe(2);
    expect(start.state.locked).toBe(false);
    const applied = await session.runApply({
      dirPath: 'C:\\tmp\\unused-setup',
      isStopped: () => false,
      createSessions: () => {
        throw new Error('공고 없이는 세션을 만들면 안 됩니다');
      },
      transcript: '',
    });
    expect(applied.state.step).toBe(2);
    expect(applied.state.phase).toBe('org-design');
    expect(applied.written).toEqual([]);

    expect(session.acknowledgeNotice().ok).toBe(true);
    expect(session.getState().org.noticeAcknowledged).toBe(true);
    expect(session.getState().phase).toBe('notice-pending');
    const locked = session.startApply();
    expect(locked.ok).toBe(true);
    expect(locked.state.step).toBe(3);
    expect(locked.state.phase).toBe('applying');
    expect(locked.state.locked).toBe(true);
  });
});
