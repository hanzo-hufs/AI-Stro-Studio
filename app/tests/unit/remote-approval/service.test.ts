/**
 * TASK-118 REQ-3·REQ-6·REQ-4(⑤): 원격 승인 서비스 상태 기계.
 * 시계·타이머·난수·결정 전달·화면 신호·감사는 모두 가짜로 주입한다. 입력은 문자열로만 넣는다.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RemoteApprovalChallengePayload } from '../../../contracts/ipc-channels';
import { consumeRemoteApprovalToken, createRemoteApprovalService, type RemoteApprovalSettings } from '../../../src/main/remote-approval';
import { createTotpSession } from '../../../src/main/remote-approval/totp-session';

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const OWNER = '111122223333444455';
const OTHER = '999988887777666655';

interface Timer { readonly at: number; readonly fn: () => void; cancelled: boolean }

function harness(over: {
  settings?: Partial<RemoteApprovalSettings>;
  decideImpl?: 'real' | 'false' | 'throw' | 'pending';
  verifyTotp?: NonNullable<Parameters<typeof createRemoteApprovalService>[0]['verifyTotp']>;
  useSessions?: boolean;
} = {}) {
  const clock = { now: T0 };
  const totpSession = createTotpSession({ now: () => clock.now });
  const timers: Timer[] = [];
  const audits: Record<string, unknown>[] = [];
  const challenges: RemoteApprovalChallengePayload[] = [];
  const decided: { sessionId: string; approvalId: string; decision: string; ok: boolean }[] = [];
  const pendingDecisions: (() => void)[] = [];
  const settings: { -readonly [K in keyof RemoteApprovalSettings]: RemoteApprovalSettings[K] } = { enabled: true, allowedUserIds: [OWNER], autoRejectMinutes: 30, ...over.settings };
  const service = createRemoteApprovalService({
    settings: () => settings,
    ...(over.verifyTotp ? { verifyTotp: over.verifyTotp } : {}),
    ...(over.useSessions ? { totpSession } : {}),
    now: () => clock.now,
    schedule: (fn, ms) => { const timer: Timer = { at: clock.now + ms, fn, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; },
    decide: async (sessionId, approvalId, decision, token) => {
      const mode = over.decideImpl ?? 'real';
      if (mode === 'throw') throw new Error('driver down');
      if (mode === 'false') return false;
      const ok = consumeRemoteApprovalToken(token, { sessionId, approvalId, decision });
      decided.push({ sessionId, approvalId, decision, ok });
      if (mode === 'pending') await new Promise<void>((resolve) => { pendingDecisions.push(resolve); });
      return ok;
    },
    challenge: (payload) => { challenges.push(payload); },
    audit: (record) => { audits.push({ ...record }); },
  });
  const advance = (ms: number): void => {
    clock.now += ms;
    for (const timer of [...timers].sort((a, b) => a.at - b.at)) if (!timer.cancelled && timer.at <= clock.now) { timer.cancelled = true; timer.fn(); }
  };
  return { service, settings, clock, timers, audits, challenges, decided, pendingDecisions, advance, totpSession };
}

const REQ = (over: Partial<Parameters<ReturnType<typeof harness>['service']['open']>[0]> = {}) => ({
  sessionId: 's1', approvalId: 'card-1', turnId: 'turn-1', approvalKind: 'command', gateRules: ['G-03'], reasons: ['mode-not-proactive'] as readonly string[], ...over,
});
const CRITICAL = REQ({ reasons: ['network-upload'] });
const flush = async (rounds = 10): Promise<void> => { for (let i = 0; i < rounds; i += 1) await Promise.resolve(); };
const HASH = /^sha256:[0-9a-f]{16}$/;

describe('TASK-146 OTP 원격 승인', () => {
  const submit = (code: string) => ({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' as const, code });

  it('OTP로 치명 카드를 승인하고 PC 코드를 발급하지 않는다', async () => {
    const verifyTotp = vi.fn(() => 'accepted' as const);
    const h = harness({ settings: { secondFactor: 'totp' }, verifyTotp });
    await h.service.open(CRITICAL);
    expect(await h.service.requestCode({ approvalId: 'card-1', userId: OWNER })).toEqual({ status: 'not-needed' });
    expect(await h.service.decide(submit('340825'))).toBe('approved');
    expect(verifyTotp).toHaveBeenCalledWith('340825');
    expect(h.challenges).toEqual([]);
    expect(JSON.stringify(h.audits)).not.toContain('340825');
  });

  it('OTP 오답 네 번 뒤 다섯 번째에 잠그고 자동 거절한다', async () => {
    const h = harness({ settings: { secondFactor: 'totp' }, verifyTotp: () => 'wrong' });
    await h.service.open(CRITICAL);
    for (let attempt = 0; attempt < 4; attempt++) {
      expect(await h.service.decide(submit('340825'))).toBe('wrong-code');
    }
    expect(await h.service.decide(submit('340825'))).toBe('locked');
    expect(h.decided.map((result) => result.decision)).toEqual(['deny']);
    expect(h.challenges).toEqual([]);
  });

  it('같은 허용 계정만 세션을 재사용하며 초기화·만료·PC 코드에는 다시 인증한다', async () => {
    const verifyTotp = vi.fn(() => 'accepted' as const);
    const h = harness({ settings: { secondFactor: 'totp', allowedUserIds: [OWNER, OTHER] }, useSessions: true, verifyTotp });
    const open = (id: string) => h.service.open({ ...CRITICAL, approvalId: id });
    const allow = (approvalId: string, userId = OWNER) => h.service.decide({ approvalId, userId, decision: 'allow-once' });
    await open('card-1');
    expect(await h.service.decide(submit('340825'))).toBe('approved');
    await open('card-2');
    expect(await allow('card-2', OTHER)).toBe('code-required');
    h.settings.allowedUserIds = [OTHER];
    expect(await allow('card-2')).toBe('forbidden');
    h.settings.allowedUserIds = [OWNER, OTHER];
    expect(await allow('card-2')).toBe('approved');
    expect(verifyTotp).toHaveBeenCalledTimes(1);
    expect(h.audits).toContainEqual(expect.objectContaining({ event: 'approved', reason: 'totp-session' }));
    h.settings.secondFactor = 'pc-code';
    await open('card-3');
    expect(await allow('card-3')).toBe('code-required');
    h.settings.secondFactor = 'totp';
    h.advance(3_600_001);
    await open('card-4');
    expect(await allow('card-4')).toBe('code-required');
    h.totpSession.grant(OWNER);
    h.totpSession.clear();
    expect(await allow('card-4')).toBe('code-required');
  });

  it('미등록이나 방식 변경은 승인을 차단하고 거절은 받는다', async () => {
    const h = harness({ settings: { secondFactor: 'totp' } });
    await h.service.open(CRITICAL);
    expect(await h.service.decide(submit('340825'))).toBe('code-unavailable');
    h.settings.secondFactor = 'pc-code';
    expect(await h.service.requestCode({ approvalId: 'card-1', userId: OWNER })).toEqual({ status: 'not-needed' });
    expect(await h.service.decide(submit('340825'))).toBe('code-unavailable');
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' })).toBe('denied');
  });
});

describe('REQ-3 요청 열기', () => {
  it('일반 카드는 버튼만, 치명 카드는 버튼+코드로 열리고 감사에 requested가 남는다', async () => {
    const h = harness();
    expect(await h.service.open(REQ())).toMatchObject({ status: 'open', method: 'button' });
    expect(await h.service.open({ ...CRITICAL, approvalId: 'card-2' })).toMatchObject({ status: 'open', method: 'button+code' });
    expect(h.audits.map((a) => [a['event'], a['method']])).toEqual([['requested', 'button'], ['requested', 'button+code']]);
    expect(h.service.size()).toBe(2);
  });

  it('원격 불가 카드·꺼짐·중복·용량 초과는 열리지 않는다', async () => {
    const h = harness();
    expect(await h.service.open(REQ({ approvalKind: 'question', reasons: ['user-question'] }))).toEqual({ status: 'unavailable' });
    expect(await h.service.open(REQ())).toMatchObject({ status: 'open' });
    expect(await h.service.open(REQ())).toEqual({ status: 'duplicate' });
    expect(h.timers).toHaveLength(1);
    const off = harness({ settings: { enabled: false } });
    expect(await off.service.open(REQ())).toEqual({ status: 'disabled' });
    expect(off.timers).toHaveLength(0);
    expect(off.audits).toEqual([]);
    const full = harness();
    for (let i = 0; i < 50; i += 1) await full.service.open(REQ({ approvalId: `c-${i}` }));
    expect(await full.service.open(REQ({ approvalId: 'c-over' }))).toEqual({ status: 'unavailable' });
  });

  it('설정을 읽다 오류가 나도 던지지 않고 꺼진 것으로 본다', async () => {
    const service = createRemoteApprovalService({
      settings: () => { throw new Error('settings down'); }, now: () => T0, schedule: () => () => undefined,
      decide: async () => false, challenge: () => undefined, audit: () => undefined,
    });
    expect(await service.open(REQ())).toEqual({ status: 'disabled' });
    expect(await service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' })).toBe('disabled');
  });
});

describe('REQ-3 버튼 결정·허용 목록·첫 결정만 유효', () => {
  it('허용 목록의 계정이 버튼으로 허용하면 서비스가 만든 토큰으로 결정이 전달되고 approved가 남는다', async () => {
    const h = harness();
    await h.service.open(REQ());
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('approved');
    expect(h.decided).toEqual([{ sessionId: 's1', approvalId: 'card-1', decision: 'allow-once', ok: true }]);
    const last = h.audits.at(-1)!;
    expect(last).toMatchObject({ kind: 'remote-approval', event: 'approved', method: 'button' });
    expect(String(last['approvalId'])).toMatch(HASH);
    expect(String(last['userId'])).toMatch(HASH);
    expect(h.service.size()).toBe(0);
  });

  it('거절은 코드 없이도 되고 denied가 남는다(치명 카드도)', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' })).toBe('denied');
    expect(h.audits.at(-1)).toMatchObject({ event: 'denied', method: 'button+code' });
  });

  it('허용 목록 밖 계정·빈 목록·허용 1회가 아닌 결정은 거부하고 아무것도 전달하지 않는다', async () => {
    const h = harness();
    await h.service.open(REQ());
    expect(await h.service.decide({ approvalId: 'card-1', userId: OTHER, decision: 'allow-once' })).toBe('forbidden');
    expect(await h.service.decide({ approvalId: 'card-1', userId: '', decision: 'allow-once' })).toBe('forbidden');
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-session' as never })).toBe('invalid');
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'cancel' as never })).toBe('invalid');
    expect(h.decided).toEqual([]);
    const empty = harness({ settings: { allowedUserIds: [] } });
    await empty.service.open(REQ());
    expect(await empty.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('forbidden');
  });

  it('계정 비교는 정확히 같은 문자열만 허용한다(대소문자·공백·접두 일치로 통과하지 않는다)', async () => {
    const h = harness({ settings: { allowedUserIds: ['AbC123'] } });
    await h.service.open(REQ());
    for (const user of ['abc123', ' AbC123', 'AbC123 ', 'AbC12', 'AbC1234', 'AbC123\u0000']) {
      expect(await h.service.decide({ approvalId: 'card-1', userId: user, decision: 'allow-once' }), user).toBe('forbidden');
    }
    expect(await h.service.decide({ approvalId: 'card-1', userId: 'AbC123', decision: 'allow-once' })).toBe('approved');
  });

  it('열려 있지 않은 카드·이미 닫힌 카드는 no-request', async () => {
    const h = harness();
    expect(await h.service.decide({ approvalId: 'nothing', userId: OWNER, decision: 'deny' })).toBe('no-request');
    await h.service.open(REQ());
    await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' });
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('no-request');
    expect(h.decided).toHaveLength(1);
  });

  it('한 카드에 두 번째 결정이 동시에 와도 첫 결정만 전달된다(허용·거절이 엇갈려도)', async () => {
    const h = harness({ decideImpl: 'pending' });
    await h.service.open(REQ());
    const first = h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' });
    const second = h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' });
    const third = h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' });
    await flush();
    expect(await second).toBe('closed');
    expect(await third).toBe('closed');
    h.pendingDecisions.splice(0).forEach((resolve) => resolve());
    expect(await first).toBe('approved');
    expect(h.decided).toHaveLength(1);
    expect(h.decided[0]).toMatchObject({ decision: 'allow-once' });
  });

  it('전달이 false를 돌려주거나(이미 닫힘) 예외를 던지면 failed로 닫는다(다시 시도할 수 없다)', async () => {
    for (const mode of ['false', 'throw'] as const) {
      const h = harness({ decideImpl: mode });
      await h.service.open(REQ());
      expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('failed');
      expect(h.service.size()).toBe(0);
      expect(h.audits.map((a) => a['event'])).toEqual(['requested', 'failed']);
      expect(h.audits.at(-1)).toMatchObject({ reason: 'delivery-failed' });
    }
  });

  it('설정이 꺼지면(요청이 열려 있어도) 결정은 disabled로 거부하지만 자동 거절 타이머는 그대로 동작한다', async () => {
    const h = harness();
    await h.service.open(REQ());
    h.settings.enabled = false;
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('disabled');
    h.advance(30 * MIN);
    await flush();
    expect(h.decided).toEqual([{ sessionId: 's1', approvalId: 'card-1', decision: 'deny', ok: true }]);
  });
});

describe('REQ-3 확인 코드(버튼+코드)', () => {
  it('코드 발급: 화면 신호에만 코드가 가고 호출 반환값에는 없다. 맞는 코드로 허용된다', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    const issued = await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    expect(issued).toEqual({ status: 'issued', expiresAt: T0 + 5 * MIN, attemptsLeft: 3 });
    expect(h.challenges).toHaveLength(1);
    const shown = h.challenges[0]!;
    expect(shown).toMatchObject({ approvalId: 'card-1', state: 'issued', attemptsLeft: 3, expiresAt: new Date(T0 + 5 * MIN).toISOString() });
    expect(shown.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(JSON.stringify(issued)).not.toContain(shown.code as string);
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: shown.code as string })).toBe('approved');
    expect(h.challenges.at(-1)).toMatchObject({ approvalId: 'card-1', state: 'closed', code: null });
    expect(h.audits.at(-1)).toMatchObject({ event: 'approved', method: 'button+code' });
  });

  it('코드 없이·코드를 받기 전에 허용하면 code-required이고 전달되지 않는다', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('code-required');
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: 'ABCDEF' })).toBe('code-required');
    expect(h.decided).toEqual([]);
  });

  it('틀린 코드는 code-failed(남은 시도 표시), 3번 틀리면 잠기고 자동 거절된다(locked)', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    const code = h.challenges[0]!.code as string;
    const wrong = code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: wrong })).toBe('wrong-code');
    expect(h.challenges.at(-1)).toMatchObject({ state: 'wrong', attemptsLeft: 2, code: null });
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: wrong })).toBe('wrong-code');
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: wrong })).toBe('locked');
    expect(h.challenges.at(-1)).toMatchObject({ state: 'locked', attemptsLeft: 0, code: null });
    expect(h.decided).toEqual([{ sessionId: 's1', approvalId: 'card-1', decision: 'deny', ok: true }]); // 잠기면 그 카드는 자동 거절
    expect(h.audits.map((a) => a['event'])).toEqual(['requested', 'code-failed', 'code-failed', 'locked']);
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code })).toBe('no-request');
  });

  it('코드 유효 5분이 지나면 expired-code이고 새 코드를 요청해 다시 할 수 있다(틀린 횟수는 이어진다)', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    const first = h.challenges[0]!.code as string;
    h.advance(5 * MIN + 1);
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: first })).toBe('expired-code');
    expect(h.challenges.at(-1)).toMatchObject({ state: 'expired', code: null });
    await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    const second = h.challenges.at(-1)!.code as string;
    expect(second).not.toBe(first);
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: first })).toBe('wrong-code'); // 이전 코드는 무효
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: second })).toBe('approved');
  });

  it('코드 요청은 허용 목록·버튼+코드 카드·열린 요청에서만 된다', async () => {
    const h = harness();
    await h.service.open(REQ()); // 버튼만
    await h.service.open({ ...CRITICAL, approvalId: 'card-2' });
    expect(await h.service.requestCode({ approvalId: 'card-1', userId: OWNER })).toEqual({ status: 'not-needed' });
    expect(await h.service.requestCode({ approvalId: 'card-2', userId: OTHER })).toEqual({ status: 'forbidden' });
    expect(await h.service.requestCode({ approvalId: 'nothing', userId: OWNER })).toEqual({ status: 'no-request' });
    expect(h.challenges).toEqual([]);
    h.settings.enabled = false;
    expect(await h.service.requestCode({ approvalId: 'card-2', userId: OWNER })).toEqual({ status: 'disabled' });
  });

  it('3번 틀려 잠기면 요청이 닫혀 새 코드를 받을 수 없고(no-request), 같은 카드를 다시 열어도 시도 횟수가 되살아나지 않는다', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    for (let i = 0; i < 3; i += 1) await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: 'ZZZZZZ' });
    expect(await h.service.requestCode({ approvalId: 'card-1', userId: OWNER })).toEqual({ status: 'no-request' });
    expect(await h.service.open(CRITICAL)).toEqual({ status: 'unavailable' }); // 잠긴 번호는 기억한다
    expect(h.service.size()).toBe(0);
    h.advance(24 * 60 * MIN + 1); // 기억은 24시간 뒤에 풀린다
    expect(await h.service.open(CRITICAL)).toMatchObject({ status: 'open' });
  });

  it('잠금 때문에 낸 자동 거절이 전달되지 않으면 failed가 남고, 요청은 닫힌다', async () => {
    const h = harness({ decideImpl: 'false' });
    await h.service.open(CRITICAL);
    await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    for (let i = 0; i < 3; i += 1) await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: 'ZZZZZZ' });
    expect(h.audits.map((a) => a['event'])).toEqual(['requested', 'code-failed', 'code-failed', 'locked', 'failed']);
    expect(h.audits.at(-1)).toMatchObject({ reason: 'delivery-failed' });
    expect(h.service.size()).toBe(0);
  });

  it('코드는 화면 신호의 issued 한 건에만 나타난다(감사·반환값·다른 신호·콘솔에 없다)', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    try {
      const h = harness();
      await h.service.open(CRITICAL);
      const returned: unknown[] = [];
      returned.push(await h.service.requestCode({ approvalId: 'card-1', userId: OWNER }));
      const code = h.challenges[0]!.code as string;
      returned.push(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: 'ZZZZZZ' }));
      returned.push(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code }));
      expect(JSON.stringify(h.audits)).not.toContain(code);
      expect(JSON.stringify(returned)).not.toContain(code);
      expect(h.challenges.filter((payload) => JSON.stringify(payload).includes(code))).toHaveLength(1);
      expect(JSON.stringify(h.decided)).not.toContain(code);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('REQ-3 자동 거절·정리', () => {
  it('응답이 없으면 30분 뒤 자동 거절되고 감사에 timeout·remote-timeout이 남는다', async () => {
    const h = harness();
    await h.service.open(REQ());
    h.advance(30 * MIN - 1);
    await flush();
    expect(h.decided).toEqual([]);
    h.advance(1);
    await flush();
    expect(h.decided).toEqual([{ sessionId: 's1', approvalId: 'card-1', decision: 'deny', ok: true }]);
    expect(h.audits.at(-1)).toMatchObject({ kind: 'remote-approval', event: 'timeout', reason: 'remote-timeout' });
    expect(h.audits.at(-1)).not.toHaveProperty('userId');
    expect(h.service.size()).toBe(0);
  });

  it('자동 거절 시간은 설정(분)을 따르고 5분~24시간으로 제한된다', async () => {
    const cases: readonly (readonly [number, number])[] = [[10, 10], [1, 5], [0, 5], [5000, 1440], [-3, 5], [Number.NaN, 30], [90.7, 90]];
    for (const [setting, minutes] of cases) {
      const h = harness({ settings: { autoRejectMinutes: setting } });
      await h.service.open(REQ());
      expect(h.timers[0]!.at - T0, `설정 ${setting}`).toBe(minutes * MIN);
    }
  });

  it('결정이 끝나면 타이머가 취소되어 자동 거절이 나가지 않는다', async () => {
    const h = harness();
    await h.service.open(REQ());
    await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' });
    expect(h.timers[0]!.cancelled).toBe(true);
    h.advance(60 * MIN);
    await flush();
    expect(h.decided).toHaveLength(1);
  });

  it('앱 화면에서 같은 카드를 클릭하면 원격 요청이 즉시 닫히고 superseded-by-click이 남는다(코드도 폐기)', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    const code = h.challenges[0]!.code as string;
    h.service.onResolved('s1', 'card-1', 'user-click');
    expect(h.service.size()).toBe(0);
    expect(h.timers[0]!.cancelled).toBe(true);
    expect(h.audits.at(-1)).toMatchObject({ event: 'superseded-by-click' });
    expect(h.challenges.at(-1)).toMatchObject({ approvalId: 'card-1', state: 'closed', code: null });
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code })).toBe('no-request');
    expect(h.decided).toEqual([]);
  });

  it('우리가 낸 결정의 해결 이벤트는 superseded로 세지 않고, 다른 세션·다른 카드의 해결은 영향이 없다', async () => {
    const h = harness({ decideImpl: 'pending' });
    await h.service.open(REQ());
    await h.service.open(REQ({ approvalId: 'card-2', sessionId: 's2' }));
    const deciding = h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' });
    await flush();
    h.service.onResolved('s1', 'card-1', 'user-click'); // 전달 중에 도착한 해결 이벤트(우리 결정)
    h.service.onResolved('s2', 'card-1', 'user-click'); // 다른 세션의 같은 번호
    h.service.onResolved('s1', 'card-2', 'user-click'); // 같은 세션의 다른 번호(카드 2는 s2 소속)
    h.pendingDecisions.splice(0).forEach((resolve) => resolve());
    expect(await deciding).toBe('approved');
    expect(h.audits.map((a) => a['event'])).toEqual(['requested', 'requested', 'approved']);
    expect(h.service.size()).toBe(1);
  });

  it('턴이 끝나면(해결 이벤트 없이 카드가 버려지므로) 그 세션의 열린 요청을 닫고 turn-ended가 남는다. 다른 세션은 그대로다', async () => {
    const h = harness();
    await h.service.open(REQ());
    await h.service.open(REQ({ approvalId: 'card-2', sessionId: 's2' }));
    h.service.onTurnEnded('s1');
    expect(h.service.size()).toBe(1);
    expect(h.timers[0]!.cancelled).toBe(true);
    expect(h.audits.at(-1)).toMatchObject({ event: 'turn-ended' });
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('no-request');
    expect(await h.service.open(REQ())).toMatchObject({ status: 'open' }); // 같은 번호가 새 카드로 다시 올 수 있다(낡은 분류가 따라가지 않는다)
  });

  it('자동 거절이 전달되지 않으면 failed(remote-timeout)가 남고 요청은 닫힌다. 전달 중인 요청은 타이머가 건드리지 않는다', async () => {
    const failing = harness({ decideImpl: 'false' });
    await failing.service.open(REQ());
    failing.advance(30 * MIN);
    await flush();
    expect(failing.audits.at(-1)).toMatchObject({ event: 'failed', reason: 'remote-timeout' });
    expect(failing.service.size()).toBe(0);

    const busy = harness({ decideImpl: 'pending' });
    await busy.service.open(REQ());
    const deciding = busy.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' });
    await flush();
    busy.advance(30 * MIN);
    await flush();
    expect(busy.decided).toHaveLength(1); // 타이머가 두 번째 결정(거절)을 보내지 않았다
    busy.pendingDecisions.splice(0).forEach((resolve) => resolve());
    expect(await deciding).toBe('approved');
  });

  it('타이머를 걸 수 없으면(예외) 요청을 열지 않고 던지지도 않는다', async () => {
    const service = createRemoteApprovalService({
      settings: () => ({ enabled: true, allowedUserIds: [OWNER], autoRejectMinutes: 30 }), now: () => T0,
      schedule: () => { throw new Error('no timers'); }, decide: async () => true, challenge: () => undefined, audit: () => undefined,
    });
    expect(await service.open(REQ())).toEqual({ status: 'unavailable' });
    expect(service.size()).toBe(0);
  });

  it('요청을 열 때 준 턴 번호가 결정 전달에 함께 넘어간다', async () => {
    const seen: string[] = [];
    const service = createRemoteApprovalService({
      settings: () => ({ enabled: true, allowedUserIds: [OWNER], autoRejectMinutes: 30 }), now: () => T0, schedule: () => () => undefined,
      decide: async (sessionId, approvalId, decision, token, turnId) => { seen.push(turnId); return consumeRemoteApprovalToken(token, { sessionId, approvalId, decision }); },
      challenge: () => undefined, audit: () => undefined,
    });
    await service.open(REQ({ turnId: 'turn-7' }));
    expect(await service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' })).toBe('denied');
    expect(seen).toEqual(['turn-7']);
  });

  it('턴 번호가 없거나 비어 있으면 요청을 열지 않는다(번호 재사용 보호를 건너뛰지 못하게)', async () => {
    const h = harness();
    for (const turnId of [undefined, '', 7]) {
      expect(await h.service.open(REQ({ turnId: turnId as never }))).toEqual({ status: 'unavailable' });
    }
    expect(h.service.size()).toBe(0);
    expect(h.timers).toHaveLength(0);
  });

  it('이상한 요청 객체(null 등)에도 던지지 않는다', async () => {
    const h = harness();
    await h.service.open(REQ());
    expect(await h.service.open(null as never)).toEqual({ status: 'unavailable' });
    expect(await h.service.decide(null as never)).toBe('invalid');
    expect(await h.service.requestCode(null as never)).toEqual({ status: 'no-request' });
    expect(h.service.size()).toBe(1);
  });

  it('원격 승인 출처의 해결 알림은 클릭으로 세지 않는다', async () => {
    const h = harness();
    await h.service.open(REQ());
    h.service.onResolved('s1', 'card-1', 'remote-approval');
    expect(h.service.size()).toBe(1);
    h.service.onResolved('s1', 'card-1', 'user-click');
    expect(h.service.size()).toBe(0);
  });

  it('허용 목록 밖 호출자는 카드가 열려 있든 없든 전달 중이든 똑같이 forbidden이다(카드 존재 여부를 알 수 없다)', async () => {
    const h = harness({ decideImpl: 'pending' });
    await h.service.open(REQ());
    void h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' });
    await flush();
    for (const approvalId of ['card-1', 'nothing']) {
      expect(await h.service.decide({ approvalId, userId: OTHER, decision: 'deny' })).toBe('forbidden');
      expect(await h.service.requestCode({ approvalId, userId: OTHER })).toEqual({ status: 'forbidden' });
    }
    h.pendingDecisions.splice(0).forEach((resolve) => resolve());
  });

  it('세션이 끝나면 그 세션의 요청만 조용히 닫고 타이머를 취소한다', async () => {
    const h = harness();
    await h.service.open(REQ());
    await h.service.open(REQ({ approvalId: 'card-2', sessionId: 's2' }));
    h.service.onSessionEnded('s1');
    expect(h.service.size()).toBe(1);
    expect(h.timers[0]!.cancelled).toBe(true);
    expect(h.timers[1]!.cancelled).toBe(false);
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once' })).toBe('no-request');
    expect(await h.service.decide({ approvalId: 'card-2', userId: OWNER, decision: 'deny' })).toBe('denied');
  });

  it('dispose는 모든 요청을 닫고 타이머를 취소하며 이후 호출은 모두 거부한다', async () => {
    const h = harness();
    await h.service.open(REQ());
    h.service.dispose();
    expect(h.service.size()).toBe(0);
    expect(h.timers.every((timer) => timer.cancelled)).toBe(true);
    expect(await h.service.open(REQ({ approvalId: 'card-9' }))).toEqual({ status: 'disabled' });
    expect(await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' })).toBe('no-request');
  });

  it('감사 줄은 해시된 카드·계정 ID와 고정 낱말만 담는다(원문 ID·코드 없음)', async () => {
    const h = harness();
    await h.service.open(CRITICAL);
    await h.service.requestCode({ approvalId: 'card-1', userId: OWNER });
    await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code: 'ZZZZZZ' });
    await h.service.decide({ approvalId: 'card-1', userId: OWNER, decision: 'deny' });
    const text = JSON.stringify(h.audits);
    for (const secret of ['card-1', OWNER, 's1', 'ZZZZZZ']) expect(text).not.toContain(secret);
    for (const record of h.audits) {
      expect(Object.keys(record).every((key) => ['kind', 'at', 'event', 'approvalId', 'userId', 'method', 'reason'].includes(key))).toBe(true);
      expect(record['kind']).toBe('remote-approval');
      expect(String(record['approvalId'])).toMatch(HASH);
    }
  });
});
