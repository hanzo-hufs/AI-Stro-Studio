import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { evaluateProactiveApproval } from '../../../src/main/failover/proactive-policy';

const event: ApprovalRequestedEvent = {
  type: 'approval.requested',
  sessionId: 'session-1',
  seq: 1,
  at: '2026-12-15T00:00:00Z',
  turnId: 'turn-1',
  approvalId: 'approval-1',
  toolCallId: null,
  toolName: null,
  kind: 'file-change',
  title: '문서 변경',
  detail: '문서의 제목을 갱신합니다.',
  changes: [{ path: 'docs/notes.txt', kind: 'update', diff: null }],
  allowed: ['allow-once', 'deny'],
  gateRules: ['G-03'],
};

function evaluate(overrides: Partial<ApprovalRequestedEvent> = {}, permissionMode = 'proactive') {
  return evaluateProactiveApproval({ permissionMode, event: { ...event, ...overrides }, workspaceRoot: 'C:/audit-workspace' });
}

describe('능동적 처리의 승인 경계', () => {
  it('작업공간 내 일반 문서 변경을 허용한다', () => {
    expect(evaluate()).toEqual({ autoApprove: true, reasons: [] });
  });

  it.each(['ask', 'accept-edits', 'plan'])('%s 모드에서 자동 승인하지 않는다', (mode) => {
    expect(evaluate({}, mode)).toEqual({ autoApprove: false, reasons: ['mode-not-proactive'] });
  });

  // DEC-66: 파일 편집은 본문에서 계산된 게이트를 쓰지 않고 대상 경로만 본다(문서 속 명령 글자 오탐 방지).
  it.each(['G-05', 'G-08', 'G-09'] as const)('편집 본문에서 나온 %s 게이트는 경로가 안전하면 자동 허용한다', (gate) => {
    expect(evaluate({ gateRules: ['G-03', gate] })).toEqual({ autoApprove: true, reasons: [] });
  });

  it.each(['G-05', 'G-09'] as const)('명령이 아닌 도구에 붙은 %s 게이트는 사용자에게 넘긴다', (gate) => {
    expect(evaluate({ kind: 'tool', toolName: 'Read', gateRules: ['G-03', gate] })).toEqual({ autoApprove: false, reasons: [`critical-gate:${gate}`] });
  });

  it.each([
    ['permissions', 'permission-change'],
    ['question', 'user-question'],
  ] as const)('%s 이벤트는 사용자 응답이 필요하다', (kind, reason) => {
    expect(evaluate({ kind })).toEqual({ autoApprove: false, reasons: [reason] });
  });

  it.each([
    ['거부만', ['deny']],
    ['세션 허용 및 거부', ['allow-session', 'deny']],
    ['결정 없음', []],
  ] satisfies [string, ApprovalRequestedEvent['allowed']][])('%s 가능하면 자동 승인하지 않는다', (_label, allowed) => {
    expect(evaluate({ allowed })).toEqual({ autoApprove: false, reasons: ['allow-once-unavailable'] });
  });

  it('명시된 외부 문서 경로를 사용자에게 넘긴다', () => {
    const changes = [{ path: 'C:/other-workspace/notes.txt', kind: 'update', diff: null }] as const;
    expect(evaluate({ changes })).toEqual({ autoApprove: false, reasons: ['external-path'] });
  });

  it('명령 본문이 검사 상한을 넘으면 사용자에게 넘긴다(편집 본문은 경로만 보므로 무관)', () => {
    expect(evaluate({ kind: 'command', detail: 'echo '.repeat(8_000) }).reasons).toContain('oversize-command');
    expect(evaluate({ detail: '문'.repeat(40_000) })).toEqual({ autoApprove: true, reasons: [] });
  });

  it('크리티컬 사유가 여러 개인 경우 모두 기록한다', () => {
    const result = evaluate({ kind: 'permissions', gateRules: ['G-03', 'G-08'], allowed: ['deny'] });
    expect(result.autoApprove).toBe(false);
    expect(result.reasons).toEqual(['permission-change', 'allow-once-unavailable']);
  });
});
