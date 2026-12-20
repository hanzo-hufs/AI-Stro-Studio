/**
 * TASK-108 REQ-1·REQ-2·REQ-3·REQ-4(판정 쪽): 웹 조회 카드 제거 + 오염 턴.
 * 실제 앱 흐름과 같은 입력(`permissionMode: 'proactive'`, 감사 기록의 실제 모양: approvalKind 'tool', gateRules G-03·G-08)을
 * `triageApproval`에 문자열로만 넣는다(실제 웹 요청 없음).
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent, ProtocolGateId } from '../../../contracts/protocol-engine';
import { APPROVAL_TRIAGE_REASONS, triageApproval, type ApprovalPolicy } from '../../../src/main/failover/approval-triage';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';

const workspaceRoot = 'C:\\repo';
const base: ApprovalRequestedEvent = {
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 't1', approvalId: 'a1',
  toolCallId: 'tool-1', toolName: 'WebSearch', kind: 'tool', title: 'web search', detail: 'query: x', changes: [],
  allowed: ['allow-once', 'deny'], gateRules: ['G-03', 'G-08'],
};
const ev = (over: Partial<ApprovalRequestedEvent>): ApprovalRequestedEvent => ({ ...base, ...over });
const triage = (event: ApprovalRequestedEvent, extra: Partial<Parameters<typeof triageApproval>[0]> = {}) =>
  triageApproval({ permissionMode: 'proactive', event, workspaceRoot, isHeadSession: false, ...extra });
const review: ApprovalPolicy = () => ({ autoApprove: false, reasons: ['non-lock-review'] });

// 감사 기록에서 실제로 카드가 뜬 검색어 모양: 비밀값·결제·배포·게시 계열 단어가 든 일반 검색.
const RISKY_WORDS = 'query: how to safely store a password and API secret token; payment webhook signing; deploy to production; publish package; delete branch; force push';

describe('REQ-1 재현: 검색어의 위험 단어 때문에 웹 조회에 카드가 떴다', () => {
  it('Claude WebSearch(G-03·G-08)는 조회일 뿐이므로 카드 없이 자동이다', () => {
    expect(triage(ev({ detail: RISKY_WORDS }))).toEqual({ route: 'auto', reasons: [] });
    expect(triage(ev({ toolName: 'WebFetch', title: 'https://docs.example.com/security/secrets', detail: 'url: https://docs.example.com/security/secrets\nprompt: list payment deploy delete steps' }))).toEqual({ route: 'auto', reasons: [] });
  });

  it('같은 단어가 든 로컬 Grep·Glob·Read는 그대로 카드(회귀 방지)', () => {
    for (const toolName of ['Grep', 'Glob', 'LS', 'Read']) {
      expect(triage(ev({ toolName, title: 'password', detail: 'pattern: password secret deploy' })), toolName)
        .toEqual({ route: 'user', reasons: ['critical-gate:G-08'] });
    }
  });
});

describe('REQ-2 웹 도구 판별과 G-08 제외', () => {
  it('cli를 넘기면 공급자별 이름으로 판별한다', () => {
    expect(triage(ev({ toolName: 'webSearch' }), { cli: 'codex' })).toEqual({ route: 'auto', reasons: [] });
    expect(triage(ev({ toolName: 'web_fetch' }), { cli: 'copilot' })).toEqual({ route: 'auto', reasons: [] });
    expect(triage(ev({ toolName: 'search_web' }), { cli: 'agy' })).toEqual({ route: 'auto', reasons: [] });
    // 다른 공급자 이름이면 웹이 아니다 → 기존대로 카드.
    expect(triage(ev({ toolName: 'search_web' }), { cli: 'claude' })).toEqual({ route: 'user', reasons: ['critical-gate:G-08'] });
    expect(triage(ev({ toolName: 'search_web' }))).toEqual({ route: 'user', reasons: ['critical-gate:G-08'] });
  });

  it('모르는 도구·MCP 도구·이름 없는 도구·command 종류는 G-08 카드 그대로', () => {
    for (const changes of [{ toolName: 'mystery' }, { toolName: 'mcp__fetch__WebFetch' }, { toolName: null }]) {
      expect(triage(ev(changes)).route, JSON.stringify(changes)).toBe('user');
    }
    expect(triage(ev({ toolName: 'WebFetch', kind: 'command', detail: 'vercel deploy --prod' })).route).toBe('user');
  });

  it.each(['G-05', 'G-06', 'G-09', 'G-10', 'G-18', 'G-19'] satisfies ProtocolGateId[])('웹 도구도 %s 잠금이면 그대로 카드', (gate) => {
    expect(triage(ev({ gateRules: ['G-03', 'G-08', gate] }))).toEqual({ route: 'user', reasons: [`critical-gate:${gate}`] });
  });

  it('웹 도구도 중지·모드·작업 폴더·일회 승인·질문·권한·보이지 않는 글자는 그대로 카드', () => {
    expect(triage(ev({}), { stopped: true })).toEqual({ route: 'user', reasons: ['stopped'] });
    expect(triage(ev({}), { permissionMode: 'ask' })).toEqual({ route: 'user', reasons: ['mode-not-proactive'] });
    expect(triage(ev({}), { workspaceRoot: null })).toEqual({ route: 'user', reasons: ['workspace-unavailable'] });
    expect(triage(ev({ allowed: ['deny'] }))).toEqual({ route: 'user', reasons: ['allow-once-unavailable'] });
    expect(triage(ev({ detail: 'query: zero\u200Bwidth' }))).toEqual({ route: 'user', reasons: ['invisible-character'] });
    expect(triage(ev({ kind: 'question' })).route).toBe('user');
    expect(triage(ev({ kind: 'permissions' })).route).toBe('user');
  });

  it('정책 오류는 카드(policy-error)', () => {
    expect(triage(ev({}), { policy: () => { throw new Error('x'); } }).route).toBe('user');
  });

  it('주입된 검토 정책이 비잠금 검토를 요구하면 웹 도구도 기존 규칙(게이트가 G-03 하나가 아니면 사용자)을 따른다', () => {
    expect(triage(ev({}), { policy: review })).toEqual({ route: 'user', reasons: ['unclassified-review'] });
    expect(triage(ev({ gateRules: ['G-03'] }), { policy: review })).toEqual({ route: 'delegate', reasons: ['non-lock-review'] });
  });
});

describe('REQ-3 요청 유출 검사가 카드를 만든다', () => {
  const sk = ['sk-', 'a1B2c3D4e5F6g7H8i9J0'].join('');
  it.each([
    ['비밀 모양', { toolName: 'WebSearch', detail: `query: ${sk}` }],
    ['사용자 정보 URL', { toolName: 'WebFetch', detail: 'url: https://user:pw@example.com/x\nprompt: hi' }],
    ['사설 주소', { toolName: 'WebFetch', detail: 'url: http://169.254.169.254/latest/meta-data/' }],
    ['정수 IP', { toolName: 'WebFetch', detail: 'url: http://2130706433/' }],
    ['file 스킴', { toolName: 'WebFetch', detail: 'url: file:///C:/Users/me/.ssh/id_rsa' }],
    ['긴 URL', { toolName: 'WebFetch', detail: `url: https://example.com/${'a'.repeat(2_100)}` }],
    ['제목의 URL', { toolName: 'WebFetch', title: 'http://localhost:8080/admin', detail: 'prompt: x' }],
  ] satisfies [string, Partial<ApprovalRequestedEvent>][])('%s → web-request-sensitive', (_label, changes) => {
    expect(triage(ev(changes))).toEqual({ route: 'user', reasons: ['web-request-sensitive'] });
  });

  it('G-08이 없어도(G-03만) 유출 검사는 적용된다', () => {
    expect(triage(ev({ gateRules: ['G-03'], detail: `query: ${sk}` }))).toEqual({ route: 'user', reasons: ['web-request-sensitive'] });
  });

  it('승인 본문이 드라이버 상한(8,000자)에서 잘렸으면 뒤쪽 URL을 볼 수 없으므로 카드', () => {
    const filler = 'x '.repeat(4_000);
    expect(filler.length).toBe(8_000);
    expect(triage(ev({ toolName: 'WebFetch', detail: `prompt: ${filler}`.slice(0, 8_000) }))).toEqual({ route: 'user', reasons: ['web-request-sensitive'] });
    expect(triage(ev({ toolName: 'WebFetch', detail: `prompt: ${filler}`.slice(0, 7_999) })).route).toBe('auto');
  });

  it('공개 URL·일반 검색어는 카드 없음', () => {
    expect(triage(ev({ toolName: 'WebFetch', detail: 'url: https://example.com/docs?x=1\nprompt: summarize' }))).toEqual({ route: 'auto', reasons: [] });
  });
});

describe('REQ-4 오염 턴(webTainted)', () => {
  const command = ev({ toolName: 'Bash', kind: 'command', title: 'npm test', detail: 'npm test', toolCallId: null, gateRules: ['G-03'] });
  const fileChange = ev({ toolName: 'Write', kind: 'file-change', title: 'src/a.ts', detail: 'file_path: C:\\repo\\src\\a.ts', gateRules: ['G-03'],
    changes: [{ path: 'C:\\repo\\src\\a.ts', kind: 'update', diff: null }] });
  const mcp = ev({ toolName: 'mcp__notes__list', kind: 'tool', title: 'notes', detail: 'folder: x', gateRules: ['G-03'] });
  const skill = ev({ toolName: 'Skill', kind: 'tool', title: 'skill', detail: 'name: x', gateRules: ['G-03'] });
  const tainted = (event: ApprovalRequestedEvent, extra: Partial<Parameters<typeof triageApproval>[0]> = {}) => triage(event, { webTainted: true, ...extra });

  it('필드가 없거나 false면 기존 판정과 완전히 같다(여러 입력으로 대조)', () => {
    for (const event of [command, fileChange, mcp, skill, ev({}), ev({ toolName: 'Grep', detail: 'pattern: password' }), ev({ kind: 'question' }), ev({ kind: 'permissions' })]) {
      for (const extra of [{}, { policy: review }, { permissionMode: 'ask' }, { stopped: true }] as const) {
        expect(triage(event, { ...extra, webTainted: false }), `${event.toolName}`).toEqual(triage(event, extra));
        expect(triage(event, { ...extra, webTainted: undefined }), `${event.toolName}`).toEqual(triage(event, extra));
      }
    }
  });

  it('오염 턴의 명령·파일 쓰기·MCP·그 밖 도구는 자동·위임 대신 사용자 카드(web-content-tainted)', () => {
    for (const event of [command, fileChange, mcp, skill]) {
      expect(triage(event).route, `${event.toolName} (오염 없음)`).toBe('auto');
      expect(tainted(event), `${event.toolName} (오염)`).toEqual({ route: 'user', reasons: ['web-content-tainted'] });
    }
    expect(triage(skill, { policy: review }).route).toBe('delegate');
    expect(tainted(skill, { policy: review })).toEqual({ route: 'user', reasons: ['web-content-tainted'] });
  });

  it('오염 턴에서도 웹 도구 자체와 로컬 읽기·검색은 자동 유지', () => {
    expect(tainted(ev({ detail: 'query: more docs' }))).toEqual({ route: 'auto', reasons: [] });
    expect(tainted(ev({ toolName: 'webSearch' }), { cli: 'codex' })).toEqual({ route: 'auto', reasons: [] });
    for (const toolName of ['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']) {
      expect(tainted(ev({ toolName, gateRules: ['G-03'], detail: 'file_path: C:\\repo\\notes.txt' })), toolName).toEqual({ route: 'auto', reasons: [] });
    }
  });

  it('오염 턴의 Read·Grep이라도 비밀 파일이나 작업 폴더 밖을 읽으면 카드(읽은 내용을 웹 요청으로 내보내는 연쇄를 끊는다)', () => {
    const secret = ev({ toolName: 'Read', gateRules: ['G-03'], title: '.env', detail: 'file_path: C:\\repo\\.env' });
    expect(triage(secret)).toEqual({ route: 'user', reasons: ['secret-file'] });
    expect(tainted(secret)).toEqual({ route: 'user', reasons: ['web-content-tainted'] });
    // 기존 정책은 Read 도구에 `external-path`를 붙이지 않는다(쓰기·편집 이름에만): 작업 폴더 밖 판정은 입력란의 경로로 직접 한다.
    for (const detail of ['file_path: C:\\Users\\me\\Documents\\a.txt', 'file_path: ..\\other\\a.txt', 'path: C:\\Windows\\System32', 'file_path: C:\\repo\\src\\a.ts\npath: D:\\data']) {
      expect(triage(ev({ toolName: 'Read', gateRules: ['G-03'], detail })).route, detail).toBe('auto');
      expect(tainted(ev({ toolName: 'Read', gateRules: ['G-03'], detail })), detail).toEqual({ route: 'user', reasons: ['web-content-tainted'] });
    }
    for (const detail of ['file_path: C:\\repo\\src\\a.ts', 'file_path: src/a.ts', 'path: .', 'pattern: password', 'path: C:\\repo\\sub\\..\\src']) {
      expect(tainted(ev({ toolName: 'Grep', gateRules: ['G-03'], detail })), detail).toEqual({ route: 'auto', reasons: [] });
    }
    expect(tainted(ev({ toolName: 'Read', gateRules: ['G-03'], detail: 'file_path: C:\\repo\\src\\a.ts' }))).toEqual({ route: 'auto', reasons: [] });
  });

  it('오염 턴의 웹 도구도 요청 유출 검사는 적용된다', () => {
    expect(tainted(ev({ detail: 'url: http://127.0.0.1/' }))).toEqual({ route: 'user', reasons: ['web-request-sensitive'] });
  });

  it('원래 사용자 카드인 항목은 원래 사유를 유지한다(사유를 덮어쓰지 않는다)', () => {
    const risky = ev({ toolName: 'Bash', kind: 'command', toolCallId: null, title: 'push', detail: 'git push --force origin main', gateRules: ['G-03'] });
    expect(triage(risky).route).toBe('user');
    expect(tainted(risky)).toEqual(triage(risky));
    expect(tainted(ev({ kind: 'permissions' }))).toEqual({ route: 'user', reasons: ['permission-change'] });
    expect(tainted(ev({ kind: 'question' }))).toEqual({ route: 'user', reasons: ['user-question'] });
    expect(tainted(command, { stopped: true })).toEqual({ route: 'user', reasons: ['stopped'] });
    expect(tainted(command, { permissionMode: 'ask' })).toEqual({ route: 'user', reasons: ['mode-not-proactive'] });
  });

  it('읽기 전용 명령의 새 판정은 만들지 않는다: 오염 턴의 `git status`도 카드(마찰 건수는 보고서 §6)', () => {
    expect(triage(ev({ ...command, detail: 'git status', title: 'git status' })).route).toBe('auto');
    expect(tainted(ev({ ...command, detail: 'git status', title: 'git status' }))).toEqual({ route: 'user', reasons: ['web-content-tainted'] });
  });

  it('새 사유 코드는 감사 허용 목록에 있고 감사 정화를 통과한다', () => {
    expect(APPROVAL_TRIAGE_REASONS).toEqual(expect.arrayContaining(['web-content-tainted', 'web-request-sensitive']));
    const cleaned = sanitizeAuditRecord({ kind: 'chat', at: '2026-12-16T00:00:00.000Z', action: 'approval-requested', route: 'user',
      reasons: 'web-content-tainted,web-request-sensitive,secret-from-url', approvalKind: 'tool', mode: 'proactive', cli: 'claude', rank: 'Body' });
    expect(cleaned).toMatchObject({ reasons: 'web-content-tainted,web-request-sensitive' });
  });
});
