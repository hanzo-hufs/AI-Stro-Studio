/**
 * TASK-261 REQ-2 Step 1: 이해도 <80% 전이 차단 → 요약 카드 → 피드백 루프 → confirmPlan.
 */
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import {
  SETUP_CLARITY_THRESHOLD, createSetupSession, formatReadablePlanSummary,
} from '../../../src/main/setup-session';

const plans: PersonalPlansConfig = {
  claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled',
};

const TOPIC_ONLY = '일정 관리 SaaS';
const RICH = '팀 내부 사용자가 쓰는 웹 대시보드를 만들고 싶어. Next.js와 Supabase가 스택이고, 로그인과 푸시 알림이 핵심 기능이야.';

describe('REQ-2 Step 1 반복 인터뷰', () => {
  it('대주제만 있으면 이해도 25%·interviewing을 유지하고 advanceToOrg를 거부한다', () => {
    const session = createSetupSession({ projectName: 'MySaaS', plans, topic: TOPIC_ONLY });
    const state = session.getState();
    expect(state.step).toBe(1);
    expect(state.phase).toBe('interviewing');
    expect(state.interview.clarityPct).toBeLessThan(SETUP_CLARITY_THRESHOLD);
    expect(state.interview.axes.goal).toBe(true);
    expect(state.interview.axes.audience).toBe(false);
    const question = session.nextInterviewQuestion();
    expect(question).toMatch(/누가 사용|핵심 기능|기술 스택/);
    const jump = session.advanceToOrg();
    expect(jump.ok).toBe(false);
    expect(jump.state.step).toBe(1);
    expect(jump.state.phase).toBe('interviewing');
    expect(jump.ok ? undefined : jump.reason).toContain('조직도 단계에 갈 수 없습니다');
    expect(session.confirmPlan().ok).toBe(false);
  });

  it('부족한 축을 채워 80% 이상이 되면 자동으로 Step 2가 아니라 plan-review로 간다', () => {
    const session = createSetupSession({ projectName: 'MySaaS', plans, topic: TOPIC_ONLY });
    expect(session.recordInterviewAnswer('대상은 팀 내부 운영자와 관리자입니다.').ok).toBe(true);
    expect(session.getState().phase).toBe('interviewing');
    expect(session.recordInterviewAnswer('핵심 기능은 로그인, 일정 보드, 푸시 알림입니다.').ok).toBe(true);
    expect(session.getState().interview.clarityPct).toBeLessThan(SETUP_CLARITY_THRESHOLD);
    const last = session.recordInterviewAnswer('스택은 Next.js와 TypeScript, 제약은 웹만. 네이티브 앱은 제외.');
    expect(last.ok).toBe(true);
    const state = last.state;
    expect(state.interview.clarityPct).toBeGreaterThanOrEqual(SETUP_CLARITY_THRESHOLD);
    expect(state.step).toBe(1);
    expect(state.phase).toBe('plan-review');
    expect(state.interview.axes).toEqual({ goal: true, audience: true, mvpFeatures: true, stackAndConstraints: true });
    const card = session.readablePlanSummary();
    expect(card).toContain('## 목표');
    expect(card).toContain('## 대상 사용자');
    expect(card).toContain('## 핵심 MVP 기능');
    expect(card).toContain('## 기술 스택 / 제약');
    expect(card).toContain('## 제외 범위');
    expect(formatReadablePlanSummary(state.interview.planDraft)).toContain('이해한 기획 요약');
  });

  it('한 번에 네 축이 채워져도 Step 2로 건너뛰지 않고 요약 카드 컨펌을 기다린다', () => {
    const session = createSetupSession({ projectName: 'MySaaS', plans });
    const result = session.recordInterviewAnswer(RICH);
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('plan-review');
    expect(result.state.step).toBe(1);
    expect(result.state.interview.clarityPct).toBe(100);
    expect(session.advanceToOrg().ok).toBe(true);
    expect(session.getState().step).toBe(2);
  });

  it('revisePlan은 초안을 고치고 plan-review에 남기며, confirmPlan만 org-design으로 보낸다', () => {
    const session = createSetupSession({ projectName: 'MySaaS', plans, topic: RICH });
    expect(session.getState().phase).toBe('plan-review');
    const revised = session.revisePlan('푸시 알림은 빼고 이메일만 넣자. 제외 범위에 네이티브 앱.');
    expect(revised.ok).toBe(true);
    expect(revised.state.step).toBe(1);
    expect(revised.state.phase).toBe('plan-review');
    expect(revised.state.interview.revisionCount).toBe(1);
    expect(revised.state.interview.planDraft.outOfScope).toMatch(/빼|제외|네이티브/);
    expect(session.confirmPlan().ok).toBe(true);
    const state = session.getState();
    expect(state.step).toBe(2);
    expect(state.phase).toBe('org-design');
    expect(state.org.roles.some((role) => role.rank === 'Head')).toBe(true);
  });
});
