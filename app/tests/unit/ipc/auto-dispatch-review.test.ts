/**
 * TASK-042 REQ-4 (DEC-52): 무마찰 AutoDispatch 판정 + Body 보고서 완료 → 활성 Head 대기열.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { requiresHighCostApproval } from '../../../src/main/chat';
import { parseRecommendedModel, planAutoDispatch, type TaskIssuedEvent } from '../../../src/main/ipc/auto-dispatch';
import { createReviewQueue, reviewPrompt, type ActiveHeadTarget } from '../../../src/main/ipc/review-queue';

const ROLES: readonly ProjectRoleSpec[] = [
  { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
  { rank: 'Body', dept: '코어 구현팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
  { rank: 'Body', dept: 'QA팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' },
];

function issued(over: Partial<TaskIssuedEvent> = {}): TaskIssuedEvent {
  return { type: 'task.issued', ai: 'claude', taskId: 'TASK-050', size: 'M', dep: 'D1', recommendedModel: 'Claude Sonnet 5.5 + high', contracts: [], ...over };
}

function plan(over: Partial<Parameters<typeof planAutoDispatch>[0]> = {}) {
  return planAutoDispatch({
    event: issued(), autoDispatch: undefined, stopped: false, preflightEligible: true, roles: ROLES,
    isHighCost: (cli, selection) => requiresHighCostApproval(cli, null, selection), canComplete: () => true, ...over,
  });
}

describe('AutoDispatch 판정(planAutoDispatch)', () => {
  it('비크리티컬(S/M · D0/D1 · 사전 점검 통과 · 비고비용 · 완주 가능)이면 담당 Body 슬롯과 권장 모델로 자동 배정', () => {
    const decision = plan();
    expect(decision.reasons).toEqual([]);
    expect(decision.plan).toEqual({ roleKey: 'role-1', cli: 'claude', selection: { model: 'claude-sonnet-5-5', effort: 'high' } });
    expect(plan({ event: issued({ ai: 'codex', recommendedModel: 'GPT-6.2 Sol + medium', size: 'S', dep: 'D0' }) }).plan?.roleKey).toBe('role-2');
  });

  it('autoDispatch 기본값(미지정)은 켜짐, false면 수동 카드', () => {
    expect(plan({ autoDispatch: true }).plan).not.toBeNull();
    expect(plan({ autoDispatch: false })).toMatchObject({ plan: null, reasons: ['auto-dispatch-off'] });
  });

  it('E-STOP · 크기 L · D2 · 사전 점검 미통과 · 완주 불가면 자동 배정하지 않는다', () => {
    expect(plan({ stopped: true }).reasons).toContain('estop');
    expect(plan({ event: issued({ size: 'L' }) }).reasons).toContain('size-L');
    expect(plan({ event: issued({ dep: 'D2' }) }).reasons).toContain('dep-D2');
    expect(plan({ preflightEligible: false }).reasons).toContain('preflight');
    expect(plan({ canComplete: () => false }).reasons).toContain('cannot-complete');
    for (const reasons of [plan({ stopped: true }), plan({ event: issued({ size: 'L' }) }), plan({ canComplete: () => false })]) expect(reasons.plan).toBeNull();
  });

  it('G-19: 권장 모델이 초고비용(Codex Astra · Claude Fable · xhigh/max)이면 자동 배정하지 않는다', () => {
    expect(plan({ event: issued({ ai: 'codex', recommendedModel: 'GPT-6.2 Astra + high' }) }).reasons).toContain('high-cost');
    expect(plan({ event: issued({ recommendedModel: 'Claude Fable 5.2 + high' }) }).reasons).toContain('high-cost');
    expect(plan({ event: issued({ recommendedModel: 'Claude Opus 5.5 + max' }) }).reasons).toContain('high-cost');
  });

  it('담당 AI의 Body 역할이 없으면 수동 카드(Head에게 자동 배정하지 않음)', () => {
    expect(plan({ event: issued({ ai: 'copilot' }) })).toMatchObject({ plan: null, reasons: ['no-body-role'] });
    expect(plan({ event: issued({ ai: 'gemini' }) }).reasons).toContain('no-body-role');
  });

  it('권장 모델을 해석하지 못하면 조직도 모델로 폴백한다', () => {
    expect(plan({ event: issued({ recommendedModel: null }) }).plan?.selection).toEqual({ model: 'claude-sonnet-5-5', effort: 'high' });
    expect(parseRecommendedModel('claude', 'Claude Sonnet 5.5 + high')).toEqual({ model: 'claude-sonnet-5-5', effort: 'high' });
    expect(parseRecommendedModel('codex', '`GPT-6.2 Sol` + medium')).toEqual({ model: 'gpt-6.2-sol', effort: 'medium' });
    expect(parseRecommendedModel('claude', 'Sonnet 5.5 + ultra-turbo')).toBeNull();
    expect(parseRecommendedModel('claude', null)).toBeNull();
  });
});

describe('Body 보고서 완료 → 활성 Head 대기열(createReviewQueue)', () => {
  function queue(head: ActiveHeadTarget | null, opts: { digest?: string | null; stopped?: boolean; accepted?: boolean } = {}) {
    let digest = opts.digest === undefined ? 'a'.repeat(64) : opts.digest;
    const send = vi.fn(async () => ({ accepted: opts.accepted ?? true }));
    const push = vi.fn();
    const notice = vi.fn();
    const q = createReviewQueue({
      isStopped: () => opts.stopped === true,
      activeHead: () => head,
      send,
      push,
      notice,
      reportDigest: async () => digest,
      now: () => new Date('2026-12-15T09:00:00.000Z'),
    });
    return { q, send, push, notice, setDigest: (value: string) => { digest = value; } };
  }
  const report = { projectId: 'p1', ai: 'claude', taskId: 'TASK-050', reportStatus: 'COMPLETE' } as const;

  it('활성 Head가 IDLE_PROMPT이면 즉시 "TASK-XXX 보고 확인해"를 보낸다', async () => {
    const { q, send, push, notice } = queue({ sessionId: 'head-1', state: 'IDLE_PROMPT' });
    expect(await q.onReport(report)).toBe('sent');
    expect(send).toHaveBeenCalledWith('head-1', 'TASK-050 보고 확인해');
    expect(push).not.toHaveBeenCalled();
    expect(q.handledTask('p1', 'TASK-050')).toBe(true);
    expect(notice).toHaveBeenCalledWith(report, 'info', '✅ Head에게 보고 요청을 성공적으로 보냈어요 (TASK-050)');
  });

  it('BUSY · 승인 대기 · 미시작이면 head:review-queued로 적재하고 메인은 직접 보내지 않는다', async () => {
    for (const head of [{ sessionId: 'h', state: 'BUSY' }, { sessionId: 'h', state: 'AWAITING_USER_TUI' }, { sessionId: null, state: null }] as const) {
      const { q, send, push, notice } = queue(head);
      expect(await q.onReport({ ...report, reportStatus: 'MALFORMED' })).toBe('queued');
      expect(send).not.toHaveBeenCalled();
      expect(notice).toHaveBeenCalledWith({ ...report, reportStatus: 'MALFORMED' }, 'info', '✅ Head에게 보고 요청을 성공적으로 보냈어요 (TASK-050)');
      expect(push).toHaveBeenCalledWith({
        projectId: 'p1', taskId: 'TASK-050', ai: 'claude', reportStatus: 'MALFORMED', prompt: reviewPrompt('TASK-050'), queuedAt: '2026-12-15T09:00:00.000Z',
      });
    }
  });

  it('같은 (프로젝트, 작업, 보고서 해시)는 한 번만 처리하고, 보고서가 바뀌면(새 해시) 다시 처리한다', async () => {
    const { q, send, setDigest, notice } = queue({ sessionId: 'head-1', state: 'IDLE_PROMPT' });
    expect(await q.onReport(report)).toBe('sent');
    expect(await q.onReport(report)).toBe('duplicate');
    // 동시에 같은 보고서가 두 번 들어와도 한 번만 보낸다.
    setDigest('b'.repeat(64));
    const both = await Promise.all([q.onReport(report), q.onReport(report)]);
    expect(both.sort()).toEqual(['duplicate', 'sent']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(notice).toHaveBeenCalledTimes(2);
  });

  it.each(['stopped', 'no-head', 'rejected'])('%s의 전달 실패는 seen에 남기지 않아 재전달한다', async condition => {
    const { q, push, notice } = queue(condition === 'no-head' ? null : { sessionId: 'head-1', state: 'IDLE_PROMPT' }, {
      stopped: condition === 'stopped', accepted: condition !== 'rejected',
    });
    expect(await q.onReport(report)).toBe('failed');
    expect(await q.onReport(report)).toBe('failed');
    expect(push).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledTimes(2);
    expect(notice).toHaveBeenCalledWith(report, 'warning', '⚠ Head에게 보고 요청을 보내지 못했어요 (TASK-050) — Head 세션에 "TASK-050 보고 확인해"를 직접 보내 주세요');
  });

  it('잘못된 작업 ID와 보고서 해시를 못 구한 경우 무시한다', async () => {
    expect(await queue({ sessionId: 'h', state: 'IDLE_PROMPT' }).q.onReport({ ...report, taskId: '../../etc/passwd' })).toBe('ignored');
    expect(await queue({ sessionId: 'h', state: 'IDLE_PROMPT' }, { digest: null }).q.onReport(report)).toBe('ignored');
  });
});
