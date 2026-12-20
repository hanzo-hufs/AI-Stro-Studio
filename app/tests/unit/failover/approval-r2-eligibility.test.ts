import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { triageApproval } from '../../../src/main/failover/approval-triage';

const read: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-15T00:00:00.000Z',
  turnId: 't1', approvalId: 'r1', toolCallId: 'tool-read1', toolName: 'Read',
  kind: 'tool', title: 'Read', detail: 'file_path: C:\\workspace\\notes.txt', changes: [],
  allowed: ['allow-once', 'deny', 'cancel'], gateRules: ['G-03'],
};

const evaluate = (changes: Partial<Parameters<typeof triageApproval>[0]> = {}) => triageApproval({
  permissionMode: 'proactive', event: read, workspaceRoot: 'C:\\workspace', isHeadSession: false, ...changes,
});

describe('DEC-89 배치에서 관측한 tool 카드의 분류 경계', () => {
  it('Head 세션도 Body와 같은 정책으로 자동 허용하고, 위험 항목·비능동 모드는 그대로 사용자에게 보낸다', () => {
    expect(evaluate({ isHeadSession: true })).toEqual({ route: 'auto', reasons: [] });
    // 비밀 파일과 외부 서비스 쓰기는 모두 사용자 승인을 요구한다.
    expect(evaluate({ isHeadSession: true, event: { ...read, detail: 'file_path: C:\\workspace\\.env' } }))
      .toEqual({ route: 'user', reasons: ['secret-file'] });
    expect(evaluate({ isHeadSession: true, event: { ...read, toolName: 'mcp__files__share' } }))
      .toEqual({ route: 'user', reasons: ['external-service-write'] });
    expect(evaluate({ isHeadSession: true, permissionMode: 'ask' })).toEqual({ route: 'user', reasons: ['mode-not-proactive'] });
    expect(evaluate()).toEqual({ route: 'auto', reasons: [] });
  });

  it.each(['Grep', 'Glob', 'LS'])('경로가 명시된 Claude %s에서 기존 자동 정책을 보존한다', toolName => {
    expect(evaluate({ event: { ...read, toolName, title: toolName, detail: 'path: C:\\workspace\\docs' } }))
      .toEqual({ route: 'auto', reasons: [] });
  });

  it('미지원 종류와 일회 허용 없는 ACP 요청을 안전한 읽기 이름으로 덮어쓰지 않는다', () => {
    const unexpectedKind = { ...read, kind: 'unknown' as ApprovalRequestedEvent['kind'] };
    expect(evaluate({ event: unexpectedKind })).toEqual({ route: 'user', reasons: ['unknown-kind'] });
    const acpWithoutAllow = { ...read, toolName: 'read_file', allowed: ['deny', 'cancel'] } as const;
    expect(evaluate({ event: acpWithoutAllow })).toEqual({ route: 'user', reasons: ['allow-once-unavailable'] });
    expect(evaluate({ workspaceRoot: null })).toEqual({ route: 'user', reasons: ['workspace-unavailable'] });
  });

  it('Body의 비밀 파일 읽기와 tool 잠금은 사용자 확인을 요구한다', () => {
    const secret = { ...read, detail: 'file_path: C:\\workspace\\.env' };
    expect(evaluate({ event: secret })).toEqual({ route: 'user', reasons: ['secret-file'] });
    const gated = { ...secret, gateRules: ['G-03', 'G-08', 'G-18'] } as const;
    expect(evaluate({ event: gated })).toEqual({ route: 'user', reasons: ['critical-gate:G-18'] });
    const g08Only = { ...secret, gateRules: ['G-03', 'G-08'] } as const;
    expect(evaluate({ event: g08Only })).toEqual({ route: 'user', reasons: ['critical-gate:G-08'] });
  });

  it.each([
    'file_path: ..\\outside.txt', 'file_path: D:\\outside.txt', 'file_path: \\\\server\\share\\notes.txt',
    'file_path: %TEMP%\\notes.txt', 'file_path: .\\link\\notes.txt', '',
  ])('외부·별칭·경로 미확인 입력 %j에서 운영 위임을 추가하지 않는다', detail => {
    expect(evaluate({ event: { ...read, detail } }).route).not.toBe('delegate');
  });
});
