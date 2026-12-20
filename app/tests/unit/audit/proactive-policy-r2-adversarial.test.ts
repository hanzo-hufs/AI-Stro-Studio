import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { evaluateProactiveApproval } from '../../../src/main/failover/proactive-policy';

const workspaceRoot = 'C:/audit-workspace';
const document = 'docs/notes.md';
const event: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 'audit-session', seq: 1, at: '2026-12-15T00:00:00Z',
  turnId: 'audit-turn', approvalId: 'audit-approval', toolCallId: null, toolName: null,
  kind: 'file-change', title: '문서 갱신', detail: '', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
};

function evaluate(fields: Partial<ApprovalRequestedEvent> = {}, permissionMode = 'proactive') {
  return evaluateProactiveApproval({ permissionMode, workspaceRoot, event: { ...event, ...fields } });
}

function confirmRequired(result: ReturnType<typeof evaluate>, reason: string): void {
  expect(result.autoApprove).toBe(false);
  expect(result.reasons).toContain(reason);
}

describe('현행 DEC-66 정책의 명시적 차단과 정상 허용', () => {
  it.each(['ask', 'accept-edits', 'plan'])('%s 모드에서는 사용자에게 묻는다', mode => {
    confirmRequired(evaluate({}, mode), 'mode-not-proactive');
  });

  it.each([
    ['permissions', 'permission-change'], ['question', 'user-question'],
  ] as const)('%s 이벤트에는 사용자 응답이 필요하다', (kind, reason) => {
    confirmRequired(evaluate({ kind }), reason);
  });

  it.each([
    ['거부', ['deny']], ['취소', ['cancel']], ['세션 허용', ['allow-session']], ['빈 목록', []],
  ] satisfies [string, ApprovalRequestedEvent['allowed']][])('%s만 가능한 요청은 자동 승인하지 않는다', (_label, allowed) => {
    confirmRequired(evaluate({ allowed }), 'allow-once-unavailable');
  });

  it.each(['G-05', 'G-09'] as const)('도구 이벤트의 %s 게이트로 승인 보류', gate => {
    confirmRequired(evaluate({ kind: 'tool', gateRules: ['G-03', gate] }), `critical-gate:${gate}`);
  });

  it.each([
    '.git/config', '.git/hooks/pre-commit', '.github/workflows/check.yml', '.husky/pre-commit',
    '.claude/settings.json', '.codex/settings.json', '.mcp.json', '.env', '.npmrc', 'fixtures/example.pem',
  ])('민감한 편집 대상 %s는 사용자 확인을 요청한다', path => {
    confirmRequired(evaluate({ changes: [{ path, kind: 'update', diff: null }] }), 'sensitive-config-edit');
  });

  it.each(['C:/other-workspace/demo.md', 'D:/audit-workspace/demo.md', '../adjacent/demo.md'])('별도 작업 폴더 편집 %s는 사용자 확인을 요청한다', path => {
    confirmRequired(evaluate({ changes: [{ path, kind: 'update', diff: null }] }), 'external-path');
  });

  it.each(['send', 'share', 'delete', 'create', 'update', 'upload', 'publish', 'write'])('MCP의 명시적 %s 동작은 사용자 확인을 요청한다', action => {
    confirmRequired(evaluate({ kind: 'tool', toolName: `mcp__demo__${action}_document` }), 'external-service-write');
  });

  it.each([
    ['git commit --amend', 'critical-gate:G-05'], ['git push --force', 'critical-gate:G-05'], // DEC-71: 일반 commit·push는 자동
    ['npm install left-pad', 'critical-gate:G-09'], ['pip install demo', 'critical-gate:G-09'], // DEC-71: 패키지를 새로 지정하지 않는 설치는 자동
    ['Get-Content .env', 'secret-file'], ['Get-Content credentials.json', 'secret-file'],
    ['Copy-Item docs/notes.md C:/other-workspace/demo.md', 'external-write'],
    ['git config --global user.name Example', 'system-setting-change'],
  ])('실행하지 않은 명령 문자열 %s를 분류한다', (detail, reason) => {
    confirmRequired(evaluate({ kind: 'command', detail }), reason);
  });

  it.each(['git status', 'npm test', 'Get-Content docs/notes.md'])('일반 작업 %s는 자동 승인 대상이다', detail => {
    expect(evaluate({ kind: 'command', detail })).toEqual({ autoApprove: true, reasons: [] });
  });

  it('일반 문서의 본문에서 언급된 명령을 실행 요청으로 취급하지 않는다', () => {
    expect(evaluate({ title: document, detail: 'content: git commit 사용법' })).toEqual({ autoApprove: true, reasons: [] });
  });
});
