/**
 * TASK-119 REQ-3: 디스코드 메시지·버튼·코드 입력 창(모달) 모양과 길이 제한, custom_id 규칙, 요약 정화.
 * 제한값(공식 문서 확인): custom_id 100자·버튼 label 80자·행당 버튼 5개·메시지당 행 5개·content 2000자·모달 title 45자·입력 label 45자.
 */
import { describe, expect, it } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../../contracts/protocol-engine';
import {
  buildApprovalMessage, buildCodeModal, buildCustomId, buildResultMessage, buildRetryMessage, decisionText, hashApprovalId, parseCustomId,
  readModalCode, sanitizeDept, summarizeCard, buildUnifiedMessage,
} from '../../../../src/main/remote-approval/discord/messages';

const NONCE = '0123456789ab';
const LONG_ID = `provider-approval-${'x'.repeat(900)}`;

const event = (over: Partial<ApprovalRequestedEvent> = {}): ApprovalRequestedEvent => ({
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 't1', approvalId: 'a1', toolCallId: null, toolName: 'Bash',
  kind: 'command', title: 'npm test', detail: 'npm test', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'], ...over,
});

describe('custom_id', () => {
  it('접두·동작·카드 해시 16자·논스 12자만 담고 100자를 넘지 않는다(카드 ID가 1,000자여도)', () => {
    const id = buildCustomId('allow', LONG_ID, NONCE);
    expect(id).toBe(`ra1:allow:${hashApprovalId(LONG_ID)}:${NONCE}`);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(id).not.toContain('provider-approval');
    expect(hashApprovalId('a')).toMatch(/^[0-9a-f]{16}$/);
    expect(hashApprovalId('a')).not.toBe(hashApprovalId('b'));
  });

  it('엄격한 형식만 해석한다', () => {
    const good = buildCustomId('deny', 'card-1', NONCE);
    expect(parseCustomId(good)).toEqual({ action: 'deny', hash: hashApprovalId('card-1'), nonce: NONCE });
    for (const bad of [undefined, null, 5, '', 'ra1:allow', 'ra2:allow:0123456789abcdef:0123456789ab', 'ra1:run:0123456789abcdef:0123456789ab',
      'ra1:allow:0123456789ABCDEF:0123456789ab', 'ra1:allow:0123456789abcdef:0123456789abc', `${good}x`, `x${good}`, `${good}\n`, 'ra1:allow:0123456789abcdef:0123456789ab:extra']) {
      expect(parseCustomId(bad), String(bad)).toBeNull();
    }
  });
});

describe('승인 메시지', () => {
  it('자리비움 표시는 치명 승인과 통합 게이트에만 붙이며 인증과 멘션 정책을 보존한다', () => {
    const user = '111111111111111111';
    const base = { approvalId: 'card-1', nonce: NONCE, dept: '개발', summary: '명령 확인', away: true } as const;
    const critical = buildApprovalMessage({ ...base, method: 'button+code', secondFactor: 'totp' }, [user]);
    const normal = buildApprovalMessage({ ...base, method: 'button' }, [user]);
    expect(critical.content).toContain('자리비움 알림');
    expect(critical.content).toContain('Google OTP');
    expect(critical.allowed_mentions).toEqual({ parse: [], users: [user] });
    expect(normal.content).not.toContain('자리비움 알림');
    const gate = buildUnifiedMessage({ key: 'g', kind: 'gate', ruleId: 'G-19', summary: '모델 검토', away: true, submit: async () => true }, NONCE, [user]);
    expect(gate.content).toContain('자리비움 알림');
    expect(gate.components[0]?.components[0]?.label).toContain('2차 인증');
    expect(gate.allowed_mentions).toEqual({ parse: [], users: [user] });
  });

  it('일반 카드: 버튼 2개(허용 1회·거절) 한 줄, 멘션 없음', () => {
    const body = buildApprovalMessage({ approvalId: 'card-1', nonce: NONCE, dept: '개발', summary: '명령 실행: npm', method: 'button' });
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.components).toHaveLength(1);
    const row = body.components[0]!;
    expect(row.type).toBe(1);
    expect(row.components).toHaveLength(2);
    expect(row.components.map((button) => [button.type, button.style, button.label])).toEqual([[2, 3, '허용 1회'], [2, 4, '거절']]);
    expect(row.components.map((button) => parseCustomId(button.custom_id)?.action)).toEqual(['allow', 'deny']);
    expect(body.content).toContain('개발');
    expect(body.content).toContain('명령 실행: npm');
    expect(body.content).toContain('일반');
    expect(body.content).not.toContain('코드');
  });

  it('치명 카드: 위험 등급과 "PC 화면에서 코드 확인" 안내가 있다', () => {
    const body = buildApprovalMessage({ approvalId: 'card-1', nonce: NONCE, dept: '개발', summary: '명령 실행: git', method: 'button+code' });
    expect(body.content).toContain('치명');
    expect(body.content).toContain('PC 화면에서 코드');
  });

  it('길이 제한을 지킨다(content 2000자, 버튼 label 80자, custom_id 100자)', () => {
    const body = buildApprovalMessage({ approvalId: LONG_ID, nonce: NONCE, dept: '부'.repeat(5_000), summary: '요'.repeat(5_000), method: 'button+code' });
    expect(body.content.length).toBeLessThanOrEqual(2_000);
    for (const button of body.components[0]!.components) {
      expect(button.label.length).toBeLessThanOrEqual(80);
      expect(button.custom_id.length).toBeLessThanOrEqual(100);
    }
    expect(body.components.length).toBeLessThanOrEqual(5);
    expect(body.components[0]!.components.length).toBeLessThanOrEqual(5);
  });

  it('부서 이름은 정화한다(멘션·백틱·줄바꿈·제어문자 제거, 30자로 자름)', () => {
    expect(sanitizeDept('개발 @everyone `x`\n<@123> \u202E')).not.toMatch(/[@`<>\n\u202E]/);
    expect(sanitizeDept('가'.repeat(100)).length).toBeLessThanOrEqual(30);
    expect(sanitizeDept('')).toBe('부서');
    expect(sanitizeDept(undefined as never)).toBe('부서');
  });

  it('결과 메시지는 버튼을 없애고, 다시 시도 메시지는 같은 버튼을 유지한다', () => {
    const base = { approvalId: 'card-1', nonce: NONCE, dept: '개발', summary: '명령 실행: npm', method: 'button+code' as const };
    const done = buildResultMessage(base, '✅ 허용했습니다.');
    expect(done.components).toEqual([]);
    expect(done.content).toContain('✅ 허용했습니다.');
    expect(done.content).toContain('명령 실행: npm');
    const retry = buildRetryMessage(base, '❌ 코드가 맞지 않습니다.');
    expect(retry.components).toHaveLength(1);
    expect(retry.content).toContain('❌ 코드가 맞지 않습니다.');
    expect(done.content.length).toBeLessThanOrEqual(2_000);
  });
});

describe('코드 입력 창(모달)', () => {
  it('안내 문구·제목·6자 입력칸(필수, 짧은 한 줄)·custom_id 100자 이내', () => {
    const modal = buildCodeModal('card-1', NONCE);
    expect(parseCustomId(modal.custom_id)).toEqual({ action: 'code', hash: hashApprovalId('card-1'), nonce: NONCE });
    expect(modal.title.length).toBeLessThanOrEqual(45);
    const text = JSON.stringify(modal);
    expect(text).toContain('PC 화면에 표시된 6자 코드를 입력하세요');
    const label = modal.components[0] as unknown as { type: number; label: string; component: { type: number; custom_id: string; style: number; min_length: number; max_length: number; required: boolean } };
    expect(label.type).toBe(18);
    expect(label.label.length).toBeLessThanOrEqual(45);
    expect(label.component).toMatchObject({ type: 4, style: 1, min_length: 6, max_length: 6, required: true });
    expect(label.component.custom_id.length).toBeLessThanOrEqual(100);
    expect(modal.components.length).toBeGreaterThanOrEqual(1);
    expect(modal.components.length).toBeLessThanOrEqual(5);
  });

  it('구형 행(Action Row) 배치도 만들 수 있다(공식 문서가 폐지 예정으로 표시한 형식이라 기본은 아님)', () => {
    const modal = buildCodeModal('card-1', NONCE, 'action-row');
    const row = modal.components[0] as unknown as { type: number; components: { type: number; label?: string }[] };
    expect(row.type).toBe(1);
    expect(row.components[0]!.type).toBe(4);
  });

  it('제출 값 읽기: Label 배치(components[].component.value)와 구형(components[].components[].value) 둘 다, 이상하면 null', () => {
    expect(readModalCode({ custom_id: 'x', components: [{ type: 18, component: { type: 4, custom_id: 'code', value: 'AB23CD' } }] })).toBe('AB23CD');
    expect(readModalCode({ custom_id: 'x', components: [{ type: 1, components: [{ type: 4, custom_id: 'code', value: 'ab23cd' }] }] })).toBe('ab23cd');
    for (const bad of [null, undefined, 'x', {}, { components: 'x' }, { components: [] }, { components: [null] }, { components: [{ component: { value: 5 } }] },
      { components: [{ component: {} }] }, { components: [{ type: 18, component: { value: 'x'.repeat(5_000) } }] }]) {
      expect(readModalCode(bad), JSON.stringify(bad)?.slice(0, 40)).toBeNull();
    }
  });
});

describe('한 줄 요약(명령 본문을 싣지 않는다)', () => {
  it('명령: 실행 파일 이름만(경로·환경 변수 할당·인자는 제외)', () => {
    expect(summarizeCard(event({ detail: 'npm test --silent' }))).toBe('명령 실행: npm');
    expect(summarizeCard(event({ detail: 'git push --force origin main' }))).toBe('명령 실행: git');
    for (const secretish of ['TOKEN=abc123 curl https://x', '/usr/bin/curl -d @file', 'C:\\Windows\\x.exe', '$(cat /etc/passwd)', '"quoted" thing', '', '   ']) {
      expect(summarizeCard(event({ detail: secretish })), secretish).toBe('명령 실행');
    }
  });

  it('파일 변경은 개수만, 도구는 안전한 이름만, 그 밖은 일반 문구', () => {
    expect(summarizeCard(event({ kind: 'file-change', detail: 'secret path', changes: [{ kind: 'update', path: '/a', diff: '' }, { kind: 'add', path: '/b', diff: '' }] }))).toBe('파일 변경 2개');
    expect(summarizeCard(event({ kind: 'tool', toolName: 'mcp__server__tool' }))).toBe('도구 호출: mcp__server__tool');
    expect(summarizeCard(event({ kind: 'tool', toolName: 'bad name; rm -rf' }))).toBe('도구 호출');
    expect(summarizeCard(event({ kind: 'tool', toolName: null }))).toBe('도구 호출');
    expect(summarizeCard(event({ kind: 'question' }))).toBe('승인 요청');
    expect(summarizeCard({} as never)).toBe('승인 요청');
  });

  it('제목·본문 어느 쪽의 비밀 문자열도 요약에 들어가지 않는다', () => {
    const text = summarizeCard(event({ title: 'sk-ant-api03-SECRETSECRETSECRET', detail: 'deploy --key sk-ant-api03-SECRETSECRETSECRET' }));
    expect(text).not.toMatch(/SECRET|sk-ant/);
  });
});

describe('결과 문구', () => {
  it('종료 결과와 다시 시도 가능한 결과를 구분한다', () => {
    expect(decisionText('approved')).toMatchObject({ terminal: true });
    expect(decisionText('denied')).toMatchObject({ terminal: true });
    expect(decisionText('locked')).toMatchObject({ terminal: true });
    for (const failure of ['failed', 'closed', 'no-request', 'disabled', 'forbidden', 'invalid']) expect(decisionText(failure as never), failure).toMatchObject({ terminal: true });
    expect(decisionText('wrong-code', 2)).toMatchObject({ terminal: false });
    expect(decisionText('wrong-code', 2).text).toContain('2');
    expect(decisionText('expired-code')).toMatchObject({ terminal: false });
    expect(decisionText('code-required')).toMatchObject({ terminal: false });
  });
});
