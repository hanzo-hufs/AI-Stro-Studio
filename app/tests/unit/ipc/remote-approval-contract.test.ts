/**
 * TASK-118 REQ-5·REQ-6: 계약 가산(C-02 2.7.0 · C-07 1.6.0)과 설정·감사 경계.
 * 기본값이 꺼짐이라 기존 동작은 바뀌지 않아야 하고, 코드는 화면 신호 채널에만 있고 감사·설정 어디에도 남지 않아야 한다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC, IPC_CONTRACT_VERSION } from '../../../contracts/ipc-channels';
import { PROTOCOL_ENGINE_CONTRACT_VERSION } from '../../../contracts/protocol-engine';
import { EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS, isEventChannel } from '../../../src/main/ipc/channels';
import { sanitizeAuditRecord } from '../../../src/main/ipc/audit-log';
import { GLOBAL_SETTINGS_SCHEMA, INVOKE_SCHEMAS } from '../../../src/main/ipc/schemas';

const BASE_SETTINGS = {
  theme: 'nocturne', defaultStartView: 'office', officeTimeMode: 'auto', officeAnimation: '2fps',
  quotaTiredMaxPct: 30, quotaOverheatedMaxPct: 15, allowAutoRecommendHighCost: false,
  fallbackPlans: { claude: 'pro', codex: 'free', gemini: 'free', copilot: 'disabled' },
  notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
  defaultProjectsDir: '', terminalFontSize: 14,
} as const;
const REMOTE = { enabled: true, allowedUserIds: ['111122223333444455'], autoRejectMinutes: 30 } as const;
const HASH_A = 'sha256:0123456789abcdef';
const HASH_U = 'sha256:fedcba9876543210';

describe('REQ-5 버전과 채널', () => {
  it('통합 컨펌 설정은 선택 사항이고 연결 상태는 메인 이벤트 전용이다', () => {
    expect(IPC.remoteApprovalStatus).toBe('remote-approval:status');
    expect(EVENT_CHANNELS).toContain(IPC.remoteApprovalStatus);
    expect(INVOKE_CHANNELS).not.toContain(IPC.remoteApprovalStatus);
    expect(SEND_CHANNELS).not.toContain(IPC.remoteApprovalStatus);
    const schema = INVOKE_SCHEMAS['settings:global-update'];
    expect(schema.safeParse({ patch: { remoteApproval: { ...REMOTE, unifiedConfirm: false } } }).success).toBe(true);
    expect(schema.safeParse({ patch: { remoteApproval: { ...REMOTE, unifiedConfirm: 'false' } } }).success).toBe(false);
  });

  it('C-02는 3.10.0, C-07은 1.9.0이다', () => {
    expect(IPC_CONTRACT_VERSION).toBe('3.10.0');
    expect(PROTOCOL_ENGINE_CONTRACT_VERSION).toBe('1.9.0');
  });

  it('`remote-approval:challenge`는 main → renderer 이벤트 채널로만 있고 invoke·send에는 없다', () => {
    expect(IPC.remoteApprovalChallenge).toBe('remote-approval:challenge');
    expect(isEventChannel('remote-approval:challenge')).toBe(true);
    expect(EVENT_CHANNELS).toContain('remote-approval:challenge');
    expect([...INVOKE_CHANNELS, ...SEND_CHANNELS]).not.toContain('remote-approval:challenge');
  });

  it('OTP 채널은 Invoke만 허용하고 확인 요청은 정확히 6자리 숫자를 받는다', () => {
    for (const channel of [IPC.remoteApprovalTotpStatus, IPC.remoteApprovalTotpBegin, IPC.remoteApprovalTotpConfirm, IPC.remoteApprovalTotpReset]) {
      expect(INVOKE_CHANNELS).toContain(channel);
      expect(SEND_CHANNELS).not.toContain(channel);
      expect(EVENT_CHANNELS).not.toContain(channel);
    }
    expect(INVOKE_SCHEMAS['remote-approval:totp-confirm'].safeParse({ code: ' 012345 ' })).toMatchObject({ success: true, data: { code: '012345' } });
    expect(INVOKE_SCHEMAS['remote-approval:totp-confirm'].safeParse({ code: '12345x' }).success).toBe(false);
    const update = INVOKE_SCHEMAS['settings:global-update'];
    expect(update.safeParse({ patch: { remoteApproval: { ...REMOTE, secondFactor: 'totp' } } }).success).toBe(true);
    expect(update.safeParse({ patch: { remoteApproval: { ...REMOTE, secretBase32: 'KEY' } } }).success).toBe(false);
  });

  it('계약 머리말이 보안 규칙 2의 원격 승인 예외와 가산 내역을 적는다', () => {
    const text = readFileSync(path.resolve(__dirname, '../../../contracts/ipc-channels.ts'), 'utf8');
    expect(text).toMatch(/버전: 3\.10\.0/);
    expect(text).toMatch(/2\.23\.0 주요 변경/);
    expect(text).toMatch(/2\.14\.0 주요 변경/);
    expect(text).toMatch(/2\.10\.0 주요 변경/);
    expect(text).toMatch(/2\.9\.0 주요 변경/);
    expect(text).toMatch(/2\.8\.0 주요 변경/);
    expect(text).toMatch(/2\.7\.0 주요 변경/);
    expect(text).toMatch(/임시 장치 원격 승인은 허용 목록의 계정이 보낸 `허용 1회`·`거절`만/);
  });
});

describe('REQ-5 설정(`remoteApproval`)은 가산이고 기본은 꺼짐이다', () => {
  it('기존 설정(필드 없음)은 그대로 통과하고 원격 승인 값이 생기지 않는다(꺼짐)', () => {
    const parsed = GLOBAL_SETTINGS_SCHEMA.parse(BASE_SETTINGS);
    expect(parsed.remoteApproval).toBeUndefined();
    expect(Object.keys(parsed)).not.toContain('remoteApproval');
  });

  it('올바른 값은 저장되고 왕복해도 같다', () => {
    const parsed = GLOBAL_SETTINGS_SCHEMA.parse({ ...BASE_SETTINGS, remoteApproval: REMOTE });
    expect(parsed.remoteApproval).toEqual(REMOTE);
    expect(GLOBAL_SETTINGS_SCHEMA.parse(JSON.parse(JSON.stringify(parsed))).remoteApproval).toEqual(REMOTE);
  });

  it('잘못된 값은 거부한다(계정 ID 형식·개수, 자동 거절 시간 범위, 모르는 키, 켜짐 표시 누락)', () => {
    const bad = (remoteApproval: unknown) => GLOBAL_SETTINGS_SCHEMA.safeParse({ ...BASE_SETTINGS, remoteApproval }).success;
    expect(bad({ ...REMOTE, allowedUserIds: ['has space'] })).toBe(false);
    expect(bad({ ...REMOTE, allowedUserIds: [''] })).toBe(false);
    expect(bad({ ...REMOTE, allowedUserIds: ['a'.repeat(65)] })).toBe(false);
    expect(bad({ ...REMOTE, allowedUserIds: ['x\u0000y'] })).toBe(false);
    expect(bad({ ...REMOTE, allowedUserIds: Array.from({ length: 21 }, (_, i) => `u${i}`) })).toBe(false);
    expect(bad({ ...REMOTE, autoRejectMinutes: 4 })).toBe(false);
    expect(bad({ ...REMOTE, autoRejectMinutes: 1441 })).toBe(false);
    expect(bad({ ...REMOTE, autoRejectMinutes: 30.5 })).toBe(false);
    expect(bad({ ...REMOTE, extra: true })).toBe(false);
    expect(bad({ allowedUserIds: [], autoRejectMinutes: 30 })).toBe(false);
    expect(bad(REMOTE)).toBe(true);
    expect(bad({ enabled: false, allowedUserIds: [], autoRejectMinutes: 5 })).toBe(true);
  });

  it('컨펌 채널 ID(channelId, 2.8.0 가산): 선택이고 숫자 17~20자리만 받는다. 없으면 기존 설정 그대로', () => {
    const parse = (remoteApproval: unknown) => GLOBAL_SETTINGS_SCHEMA.safeParse({ ...BASE_SETTINGS, remoteApproval }).success;
    expect(GLOBAL_SETTINGS_SCHEMA.parse({ ...BASE_SETTINGS, remoteApproval: REMOTE }).remoteApproval).toEqual(REMOTE); // 없음 = 기존 동작
    const withChannel = { ...REMOTE, channelId: '555566667777888899' };
    expect(GLOBAL_SETTINGS_SCHEMA.parse({ ...BASE_SETTINGS, remoteApproval: withChannel }).remoteApproval).toEqual(withChannel);
    for (const ok of ['12345678901234567', '12345678901234567890']) expect(parse({ ...REMOTE, channelId: ok }), ok).toBe(true);
    for (const bad of ['', '1234567890123456', '123456789012345678901', '55556666777788889a', '#컨펌함', '555566667777888899 ', '<#555566667777888899>', -5, 555566667777888899, null]) {
      expect(parse({ ...REMOTE, channelId: bad }), JSON.stringify(bad)).toBe(false);
    }
  });

  it('설정 갱신 요청(settings:global-update)이 원격 승인 부분 갱신을 받는다', () => {
    const schema = INVOKE_SCHEMAS['settings:global-update'];
    expect(schema.safeParse({ patch: { remoteApproval: REMOTE } }).success).toBe(true);
    expect(schema.safeParse({ patch: { remoteApproval: { ...REMOTE, autoRejectMinutes: 1 } } }).success).toBe(false);
    expect(schema.safeParse({ patch: {} }).success).toBe(true);
  });
});

describe('REQ-6 감사 줄: 해시와 고정 낱말만', () => {
  const record = { kind: 'remote-approval', at: '2026-12-16T00:00:00.000Z', event: 'approved', approvalId: HASH_A, userId: HASH_U, method: 'button+code' } as const;

  it('서비스가 만든 모양은 그대로 남는다', () => {
    expect(sanitizeAuditRecord(record)).toEqual(record);
    expect(sanitizeAuditRecord({ ...record, event: 'timeout', userId: undefined, reason: 'remote-timeout' })).toEqual({
      kind: 'remote-approval', at: record.at, event: 'timeout', approvalId: HASH_A, method: 'button+code', reason: 'remote-timeout',
    });
  });

  it('서비스가 내는 모든 사건 낱말과 사유 낱말을 받아들인다', () => {
    for (const event of ['requested', 'approved', 'denied', 'timeout', 'code-failed', 'locked', 'superseded-by-click', 'session-ended', 'turn-ended', 'failed']) {
      expect(sanitizeAuditRecord({ ...record, event })).toMatchObject({ event });
    }
    for (const reason of ['remote-timeout', 'code-expired', 'code-wrong', 'code-locked', 'delivery-failed']) {
      expect(sanitizeAuditRecord({ ...record, reason })).toMatchObject({ reason });
    }
  });

  it('원문 ID·알 수 없는 낱말·잘못된 해시는 줄째 버리거나 해당 필드를 버린다', () => {
    expect(sanitizeAuditRecord({ ...record, approvalId: 'card-1' })).toBeNull();
    expect(sanitizeAuditRecord({ ...record, approvalId: 'sha256:ABCDEF0123456789' })).toBeNull();
    expect(sanitizeAuditRecord({ ...record, event: 'mystery' })).toBeNull();
    expect(sanitizeAuditRecord({ ...record, method: 'sms' })).toBeNull();
    expect(sanitizeAuditRecord({ ...record, userId: '111122223333444455' })).toEqual({ kind: 'remote-approval', at: record.at, event: 'approved', approvalId: HASH_A, method: 'button+code' });
    expect(sanitizeAuditRecord({ ...record, reason: '임의 문장' })).not.toHaveProperty('reason');
  });

  it('코드·본문·세션 같은 추가 필드는 어디에도 새지 않는다', () => {
    const out = sanitizeAuditRecord({ ...record, code: 'ABCDEF', detail: '비밀 본문', sessionId: 's-1', text: 'x', challenge: { code: 'ABCDEF' } });
    expect(Object.keys(out ?? {}).sort()).toEqual(['approvalId', 'at', 'event', 'kind', 'method', 'userId']);
    expect(JSON.stringify(out)).not.toMatch(/ABCDEF|비밀|s-1/);
  });

  it('원격 결정의 승인 감사에는 결정 주체 remote-approval만 남고 실패한 결정에는 남지 않는다', () => {
    const decided = { kind: 'chat', action: 'approval-decide', gateId: 'G-03', sessionId: 's', approvalId: '7', decision: 'allow-once', ok: true, route: 'user', decidedBy: 'remote-approval' };
    expect(sanitizeAuditRecord(decided)).toMatchObject({ decidedBy: 'remote-approval', route: 'user', approvalId: '7' });
    expect(sanitizeAuditRecord({ ...decided, ok: false })).not.toHaveProperty('decidedBy');
    expect(sanitizeAuditRecord({ ...decided, decidedBy: 'someone-else' })).not.toHaveProperty('decidedBy');
    expect(sanitizeAuditRecord({ ...decided, decidedBy: 'user-click' })).toMatchObject({ decidedBy: 'user-click' });
  });
});

describe('DEC-542 디스코드 알림 경계', () => {
  it('자리비움 전용 설정은 선택 값이며 불리언만 저장한다', () => {
    const settings = { ...REMOTE, chatBridgeEnabled: true, chatBridgeAwayOnly: true };
    const saved = GLOBAL_SETTINGS_SCHEMA.parse({ ...BASE_SETTINGS, remoteApproval: settings });
    expect(saved.remoteApproval).toEqual(settings);
    expect(GLOBAL_SETTINGS_SCHEMA.safeParse({ ...BASE_SETTINGS, remoteApproval: { ...settings, chatBridgeAwayOnly: 'true' } }).success).toBe(false);
  });

  it('통합 카드와 승인 요청은 자리비움 중이거나 상시 대화를 허용한 경우에만 디스코드로 보낸다', () => {
    const src = readFileSync(path.resolve(__dirname, '../../../src/main/ipc/app-services.ts'), 'utf8');
    expect(src).toMatch(/function canOfferDiscord[\s\S]{0,270}awayMode\?\.active === true\s*\|\| \(remoteApprovalSettings\?\.chatBridgeEnabled === true && remoteApprovalSettings\.chatBridgeAwayOnly !== true\)/);
    expect(src).toMatch(/function offerUnified[\s\S]{0,100}if \(!canOfferDiscord\(\)\) return/);
    expect(src).toMatch(/async function offerHeadChoice[\s\S]{0,180}awayMode\?\.active !== true/);
    expect(src).toMatch(/if \(event\.type === 'approval\.requested'\)[\s\S]{0,100}if \(canOfferDiscord\(\)\)\s*\{\s*void discord\.offerApproval/);
  });
});
