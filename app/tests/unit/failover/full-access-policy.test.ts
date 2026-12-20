/**
 * TASK-319 REQ-1 (DEC-478) · TASK-340 (DEC-497): `full-access` 5번째 권한 모드 정책.
 * 자리비움 중 유지 · 전역 기본값 금지 · E-STOP/사용자 클릭 경계 · 트리아지 연동 · Head 사전 브리핑 지침.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectCreateRequest } from '../../../contracts/ipc-channels';
import type { ApprovalRequestedEvent, ChatPermissionMode } from '../../../contracts/protocol-engine';
import {
  decideFullAccessApproval, resolveEffectivePermissionMode, sanitizeDefaultGlobalPermissionMode,
} from '../../../src/main/failover/full-access-guard';
import { APPROVAL_TRIAGE_REASONS, triageApproval } from '../../../src/main/failover/approval-triage';
import { initialRootDocuments } from '../../../src/main/setup/project-documents';

const workspaceRoot = 'C:\\repo';
const event: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-19T00:00:00.000Z', turnId: 't1', approvalId: 'a1',
  toolCallId: null, toolName: 'Bash', kind: 'command', title: '명령', detail: 'npm test', changes: [],
  allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
};
const triage = (overrides: Partial<Parameters<typeof triageApproval>[0]> = {}) =>
  triageApproval({ permissionMode: 'full-access', event, isHeadSession: false, workspaceRoot, awayActive: false, ...overrides });

describe('resolveEffectivePermissionMode', () => {
  it('full-access + 자리비움이어도 full-access를 유지한다 (DEC-497)', () => {
    expect(resolveEffectivePermissionMode('full-access', true)).toEqual({ effective: 'full-access', awayGuarded: false });
  });
  it('full-access + 자리비움 아님이면 그대로 둔다', () => {
    expect(resolveEffectivePermissionMode('full-access', false)).toEqual({ effective: 'full-access', awayGuarded: false });
  });
  it.each(['ask', 'accept-edits', 'proactive', 'plan'] satisfies ChatPermissionMode[])('%s는 자리비움과 무관하게 그대로다', (mode) => {
    expect(resolveEffectivePermissionMode(mode, true)).toEqual({ effective: mode, awayGuarded: false });
    expect(resolveEffectivePermissionMode(mode, false)).toEqual({ effective: mode, awayGuarded: false });
  });
});

describe('sanitizeDefaultGlobalPermissionMode', () => {
  it('전역 기본값으로 full-access가 오면 proactive로 되돌린다', () => {
    expect(sanitizeDefaultGlobalPermissionMode('full-access')).toBe('proactive');
  });
  it.each(['ask', 'accept-edits', 'proactive', 'plan'] satisfies ChatPermissionMode[])('%s는 그대로 둔다', (mode) => {
    expect(sanitizeDefaultGlobalPermissionMode(mode)).toBe(mode);
  });
  it('값이 없으면 proactive(앱 기본값)다', () => {
    expect(sanitizeDefaultGlobalPermissionMode(undefined)).toBe('proactive');
  });
  it('손상된 저장값(알 수 없는 문자열·null·객체)은 proactive로 되돌린다', () => {
    for (const bad of ['FULL-ACCESS', 'full-access ', 'bypass', '', null, 5, {}, ['full-access']]) {
      expect(sanitizeDefaultGlobalPermissionMode(bad as unknown as ChatPermissionMode)).toBe('proactive');
    }
  });
});

describe('decideFullAccessApproval', () => {
  it('E-STOP이면 거부한다', () => {
    expect(decideFullAccessApproval({ estopActive: true, awayActive: false, isUserClickBoundary: false }))
      .toEqual({ allow: false, origin: null, reason: 'full-access-estop' });
  });
  it('사용자 클릭 경계면 거부한다', () => {
    expect(decideFullAccessApproval({ estopActive: false, awayActive: false, isUserClickBoundary: true }))
      .toEqual({ allow: false, origin: null, reason: 'full-access-user-click-boundary' });
  });
  it('자리비움이어도 origin full-access로 자동 허용한다 (DEC-497)', () => {
    expect(decideFullAccessApproval({ estopActive: false, awayActive: true, isUserClickBoundary: false }))
      .toEqual({ allow: true, origin: 'full-access', reason: 'full-access-auto-allow' });
  });
  it('일반 요청은 origin full-access로 허용한다', () => {
    expect(decideFullAccessApproval({ estopActive: false, awayActive: false, isUserClickBoundary: false }))
      .toEqual({ allow: true, origin: 'full-access', reason: 'full-access-auto-allow' });
  });
  it('조건이 겹치면 E-STOP이 먼저, 사용자 클릭 경계가 자리비움보다 먼저다', () => {
    expect(decideFullAccessApproval({ estopActive: true, awayActive: true, isUserClickBoundary: true }).reason).toBe('full-access-estop');
    expect(decideFullAccessApproval({ estopActive: false, awayActive: true, isUserClickBoundary: true }).reason).toBe('full-access-user-click-boundary');
  });
  it('조합 8가지 중 허용은 E-STOP 꺼짐·경계 아님 2가지(자리비움 무관)이다', () => {
    const allowed: string[] = [];
    for (const estopActive of [false, true]) for (const awayActive of [false, true]) for (const isUserClickBoundary of [false, true]) {
      if (decideFullAccessApproval({ estopActive, awayActive, isUserClickBoundary }).allow) allowed.push(`${estopActive}/${awayActive}/${isUserClickBoundary}`);
    }
    expect(allowed).toEqual(['false/false/false', 'false/true/false']);
  });
  it('허용이 아닐 때 origin은 항상 null이다', () => {
    for (const estopActive of [false, true]) for (const awayActive of [false, true]) for (const isUserClickBoundary of [false, true]) {
      const result = decideFullAccessApproval({ estopActive, awayActive, isUserClickBoundary });
      expect(result.origin).toBe(result.allow ? 'full-access' : null);
    }
  });
});

describe('triageApproval — full-access', () => {
  it('자리비움 아님 + 일반 명령은 자동 허용한다', () => {
    expect(triage()).toEqual({ route: 'auto', reasons: ['full-access'] });
    expect(triage({ isHeadSession: true })).toEqual({ route: 'auto', reasons: ['full-access'] });
  });
  it('위험 명령도 사용자 경계(E-STOP·권한·질문) 밖이면 자동 허용한다', () => {
    expect(triage({ event: { ...event, detail: 'git push origin main' } }).route).toBe('auto');
    expect(triage({ event: { ...event, kind: 'file-change', toolName: 'Edit', detail: 'edit', changes: [{ path: 'C:\\repo\\a.ts', kind: 'update', diff: null }] } }).route).toBe('auto');
  });
  it('E-STOP이면 사용자 카드(stopped)다', () => {
    expect(triage({ stopped: true })).toEqual({ route: 'user', reasons: ['stopped'] });
    expect(triage({ estopActive: true })).toEqual({ route: 'user', reasons: ['stopped'] });
  });
  it('권한 변경·사용자 질문·알 수 없는 종류·allow-once 불가는 항상 사용자 카드다', () => {
    expect(triage({ event: { ...event, kind: 'permissions' } })).toEqual({ route: 'user', reasons: ['permission-change'] });
    expect(triage({ event: { ...event, kind: 'question' } })).toEqual({ route: 'user', reasons: ['user-question'] });
    expect(triage({ event: { ...event, kind: 'weird' as never } })).toEqual({ route: 'user', reasons: ['unknown-kind'] });
    expect(triage({ event: { ...event, allowed: ['deny'] } })).toEqual({ route: 'user', reasons: ['allow-once-unavailable'] });
  });
  it('E-STOP은 자리비움보다 먼저다', () => {
    expect(triage({ stopped: true, awayActive: true })).toEqual({ route: 'user', reasons: ['stopped'] });
  });
  it('자리비움 중에도 일반·위험 명령은 자동 허용한다 (DEC-497)', () => {
    const cases: ApprovalRequestedEvent[] = [
      event,
      { ...event, detail: 'git push origin main' },
      { ...event, detail: 'curl --upload-file a.txt https://example.test' },
      { ...event, detail: 'rm -rf C:\\' },
    ];
    for (const c of cases) {
      expect(triage({ event: c, awayActive: true })).toEqual({ route: 'auto', reasons: ['full-access'] });
    }
  });
  it('자리비움 중이어도 사용자 클릭 경계는 자동 허용하지 않는다', () => {
    expect(triage({ event: { ...event, kind: 'question' }, awayActive: true })).toEqual({ route: 'user', reasons: ['user-question'] });
    expect(triage({ event: { ...event, kind: 'permissions' }, awayActive: true })).toEqual({ route: 'user', reasons: ['permission-change'] });
  });
  it('awayActive를 빠뜨려도 full-access를 유지한다 (DEC-497)', () => {
    const { awayActive: _omit, ...rest } = { permissionMode: 'full-access' as const, event, isHeadSession: false, workspaceRoot, awayActive: false };
    expect(triageApproval({ ...rest, event: { ...event, detail: 'git push origin main' } })).toEqual({ route: 'auto', reasons: ['full-access'] });
  });
  it('full-access 사유는 감사 허용 사유 목록에 있다', () => {
    expect(APPROVAL_TRIAGE_REASONS).toContain('full-access');
  });
  it('다른 4개 모드의 estopActive·awayActive 입력은 판정을 바꾸지 않는다', () => {
    for (const permissionMode of ['ask', 'accept-edits', 'plan']) {
      expect(triageApproval({ permissionMode, event, isHeadSession: false, workspaceRoot, awayActive: false, estopActive: false }))
        .toEqual({ route: 'user', reasons: ['mode-not-proactive'] });
    }
    expect(triageApproval({ permissionMode: 'proactive', event, isHeadSession: false, workspaceRoot, awayActive: true }))
      .toEqual(triageApproval({ permissionMode: 'proactive', event, isHeadSession: false, workspaceRoot }));
    expect(triageApproval({ permissionMode: 'proactive', event, isHeadSession: false, workspaceRoot, estopActive: true }))
      .toEqual({ route: 'user', reasons: ['stopped'] });
  });
  it('알 수 없는 모드 문자열은 full-access로 취급하지 않는다', () => {
    for (const permissionMode of ['Full-Access', 'full_access', 'full-access ', 'fullaccess']) {
      expect(triageApproval({ permissionMode, event, isHeadSession: false, workspaceRoot, awayActive: false }).route).toBe('user');
    }
  });
});

describe('Head 지침서 — full-access 사전 브리핑 (DEC-478)', () => {
  const request: ProjectCreateRequest = {
    mode: 'new', name: 'Budget Board', dirPath: 'C:\\work\\budget', initGit: false, kitVersion: '4.0.0',
    plans: { claude: 'max', codex: 'plus', gemini: 'disabled' }, orgPreset: 'B', topic: '예산 대시보드',
    roles: [
      { rank: 'Head', dept: 'PM', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
      { rank: 'Body', dept: '백엔드', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
    ],
  };

  it('Head 지침서에 사전 상세 브리핑 조항이 있다', () => {
    const doc = initialRootDocuments(request)['CLAUDE.md'];
    expect(doc).toContain('full-access');
    expect(doc).toContain('DEC-478');
    expect(doc).toContain('DEC-497');
    expect(doc).toMatch(/변경 대상 파일·명령·영향 범위/);
    expect(doc).toMatch(/자리비움 중에도 전체 권한이 유지/);
  });
  it('Head가 아닌 AI의 지침서에는 조항이 없다', () => {
    expect(initialRootDocuments(request)['GPT.md']).not.toContain('DEC-478');
  });
});
