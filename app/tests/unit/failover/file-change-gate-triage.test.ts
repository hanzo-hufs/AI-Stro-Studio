/**
 * TASK-141(DEC-211): `triageApproval`의 file-change는 공급자가 붙인 G-05·G-09(본문 문구 오탐)로 즉시 잠그지 않고
 * `evaluateProactiveApproval`의 경로 판정에 맡긴다. 보안 불변: 비밀·실행 설정·워크스페이스 밖 경로, 보이지 않는 글자, 웹 오염 턴,
 * 다른 잠금(G-06·G-10·G-18·G-19·G-08), 그리고 command·tool 종류의 G-05·G-09 판정은 그대로다.
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent, ProtocolGateId } from '../../../contracts/protocol-engine';
import { triageApproval } from '../../../src/main/failover/approval-triage';

const workspaceRoot = 'C:\\repo';
const base: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-17T00:00:00.000Z', turnId: 't1', approvalId: 'a1',
  toolCallId: 'tool-1', toolName: 'write_file', kind: 'file-change', title: 'File C:\\repo\\docs\\TASK-140.md', detail: 'npm install left-pad && git commit -m x',
  changes: [{ path: 'C:\\repo\\docs\\TASK-140.md', kind: 'update', diff: null }], allowed: ['allow-once', 'deny', 'cancel'], gateRules: ['G-03'],
};
const fileChange = (over: Partial<ApprovalRequestedEvent> = {}): ApprovalRequestedEvent => ({ ...base, ...over });
const triage = (event: ApprovalRequestedEvent, extra: Partial<Parameters<typeof triageApproval>[0]> = {}) =>
  triageApproval({ permissionMode: 'proactive', event, isHeadSession: true, workspaceRoot, ...extra });

describe('file-change 공급자 G-05·G-09(본문 오탐)는 경로 판정으로 넘긴다', () => {
  it.each([[['G-03', 'G-09']], [['G-03', 'G-05']], [['G-03', 'G-05', 'G-09']]] as const)('워크스페이스 안 일반 파일 %j → auto', (gateRules) => {
    expect(triage(fileChange({ gateRules: [...gateRules] as ProtocolGateId[] }))).toEqual({ route: 'auto', reasons: [] });
  });
});

describe('보안 불변(file-change)', () => {
  it.each([
    ['.env 비밀 파일', 'C:\\repo\\.env', 'secret-file'],
    ['Git 훅', 'C:\\repo\\.git\\hooks\\pre-commit', 'sensitive-config-edit'],
    ['AI 설정', 'C:\\repo\\.claude\\settings.json', 'sensitive-config-edit'],
    ['워크스페이스 밖', 'C:\\other\\notes.md', 'external-path'],
  ])('%s는 공급자 G-05·G-09 유무와 상관없이 정책 판정(사유 기록)이 그대로다', (_label, filePath, reason) => {
    // 공급자 G-05·G-09와 별개로 비밀 파일은 사용자 승인을 요구한다.
    const withPath = { title: `File ${filePath}`, changes: [{ path: filePath, kind: 'update' as const, diff: null }] };
    const baseline = triage(fileChange({ ...withPath, gateRules: ['G-03'] }));
    expect(baseline.reasons.join(' ')).toContain(reason);
    if (reason === 'secret-file') expect(baseline.route).toBe('user');
    for (const gateRules of [['G-03', 'G-09'], ['G-03', 'G-05'], ['G-03', 'G-05', 'G-09']] as ProtocolGateId[][]) {
      expect(triage(fileChange({ ...withPath, gateRules })), `${filePath} ${gateRules.join()}`).toEqual(baseline);
    }
  });

  it('보이지 않는 글자(제목·본문·경로)는 G-05·G-09를 넘긴 뒤에도 막는다', () => {
    const zeroWidth = '\u200B';
    for (const over of [{ title: `File C:\\repo\\a${zeroWidth}.md` }, { detail: `x${zeroWidth}y` }, { changes: [{ path: `C:\\repo\\a${zeroWidth}.md`, kind: 'update' as const, diff: null }] }]) {
      const decision = triage(fileChange({ gateRules: ['G-03', 'G-09'], ...over }));
      expect(decision.route).toBe('user');
      expect(decision.reasons).toContain('invisible-character');
    }
  });

  it('웹 오염 턴의 파일 편집은 G-05·G-09 없이도 있어도 막는다(web-content-tainted)', () => {
    for (const gateRules of [['G-03'], ['G-03', 'G-09']] as ProtocolGateId[][]) {
      const decision = triage(fileChange({ gateRules }), { webTainted: true });
      expect(decision.route).toBe('user');
      expect(decision.reasons).toContain('web-content-tainted');
    }
  });

  it.each(['G-06', 'G-10', 'G-18', 'G-19'] satisfies ProtocolGateId[])('다른 잠금 %s는 file-change에서도 그대로 잠근다', (gate) => {
    expect(triage(fileChange({ gateRules: ['G-03', gate] }))).toEqual({ route: 'user', reasons: [`critical-gate:${gate}`] });
  });

  it('G-08(고위험 경로)이 붙은 file-change는 기존처럼 사유(critical-gate:G-08)를 감사에 남기고, G-09를 함께 붙여도 결과가 같다', () => {
    const decision = triage(fileChange({ gateRules: ['G-03', 'G-08'] }));
    expect(decision.reasons).toContain('critical-gate:G-08');
    expect(triage(fileChange({ gateRules: ['G-03', 'G-08', 'G-09'] }))).toEqual(decision);
  });

  it('일회 승인 불가·비활성 모드·워크스페이스 없음·중지는 file-change도 사용자 확인', () => {
    expect(triage(fileChange({ allowed: ['deny'] })).route).toBe('user');
    expect(triage(fileChange(), { permissionMode: 'ask' }).route).toBe('user');
    expect(triage(fileChange(), { workspaceRoot: null }).route).toBe('user');
    expect(triage(fileChange(), { stopped: true }).route).toBe('user');
  });
});

describe('보안 불변(command·tool의 G-05·G-09 판정)', () => {
  const command = (over: Partial<ApprovalRequestedEvent>) => ({ ...base, kind: 'command' as const, toolName: 'Bash', title: '명령', changes: [], ...over });
  const tool = (over: Partial<ApprovalRequestedEvent>) => ({ ...base, kind: 'tool' as const, toolName: 'mcp__files__read', title: '도구', detail: 'x', changes: [], ...over });

  it('tool 종류의 G-05·G-09는 즉시 잠금이다', () => {
    for (const gate of ['G-05', 'G-09'] as const) {
      expect(triage(tool({ gateRules: ['G-03', gate] }))).toEqual({ route: 'user', reasons: [`critical-gate:${gate}`] });
    }
  });

  it('command 종류는 기존처럼 정책이 다시 계산한다(설치·Git 변이는 사용자 확인, 일상 명령은 자동)', () => {
    expect(triage(command({ gateRules: ['G-03', 'G-09'], detail: 'npm install example-package' })).route).toBe('user');
    expect(triage(command({ gateRules: ['G-03', 'G-05'], detail: 'git push --force origin main' })).route).toBe('user');
    expect(triage(command({ gateRules: ['G-03'], detail: 'npm test' }))).toEqual({ route: 'auto', reasons: [] });
  });
});
