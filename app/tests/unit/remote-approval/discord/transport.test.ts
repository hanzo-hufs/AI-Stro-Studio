/**
 * TASK-119 REQ-3·REQ-4·REQ-5 → TASK-134: 디스코드 전송 계층(통합 시험). 코어는 **진짜 원격 승인 서비스**(TASK-118)를 쓰고, 디스코드 쪽(REST)만 가짜다.
 * TASK-134로 DM 전제 시험(DM 열기·DM 전용 상호작용·`dm-blocked`)을 서버 채널(컨펌함) 전제로 고쳤다: 카드는 설정 `channelId`에 멘션과 함께 올라가고 그 채널의 상호작용만 받는다.
 * 위험한 명령은 문자열로만 입력한다(실행하지 않는다). 시계·타이머·논스는 주입한다.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalRequestedEvent } from '../../../../contracts/protocol-engine';
import { classifyRemoteApproval, consumeRemoteApprovalToken, createRemoteApprovalService, type RemoteApprovalSettings } from '../../../../src/main/remote-approval';
import { buildCustomId } from '../../../../src/main/remote-approval/discord/messages';
import { createTransportLimits } from '../../../../src/main/remote-approval/discord/rate-limit';
import { createDiscordTransport } from '../../../../src/main/remote-approval/discord/transport';
import { createTotpSession } from '../../../../src/main/remote-approval/totp-session';

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const OWNER = '111122223333444455';
const OTHER = '999988887777666655';
/** 컨펌 채널·서버 ID는 설정값으로만 다룬다(시험용 가짜 값). */
const CHANNEL = '555566667777888899';
const OTHER_CHANNEL = '555566667777888800';
const GUILD = '123123123123123123';
const APP = 'APP-1';
const TOKEN = 'MTIzNDU2Nzg5MDEyMzQ1Njc4OQ.GabcDE.abcdefghijklmnopqrstuvwxyz0123456789';
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };

interface Timer { readonly at: number; readonly fn: () => void; cancelled: boolean }
type Json = Record<string, unknown>;

const cmdEvent = (detail: string, over: Partial<ApprovalRequestedEvent> = {}): ApprovalRequestedEvent => ({
  type: 'approval.requested', sessionId: 's1', seq: 1, at: '2026-12-16T00:00:00.000Z', turnId: 'turn-1', approvalId: 'card-1', toolCallId: null, toolName: 'Bash',
  kind: 'command', title: detail.slice(0, 40), detail, changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'], ...over,
});

function harness(over: { settings?: Partial<RemoteApprovalSettings> | null; coreDelayMs?: number; verifyTotp?: (code: string) => 'accepted' | 'wrong' | 'unavailable' } = {}) {
  const clock = { now: T0 };
  const totpSession = createTotpSession({ now: () => clock.now });
  const order: string[] = [];
  const timers: Timer[] = [];
  const serviceAudits: Json[] = [];
  const transportAudits: Json[] = [];
  const challenges: { approvalId: string; state: string; code: string | null; attemptsLeft: number }[] = [];
  const decided: { approvalId: string; decision: string }[] = [];
  const respondOptions: unknown[] = [];
  const rest = {
    calls: [] as { kind: string; args: unknown[] }[],
    messageSeq: 0,
    failCreate: false as boolean | Error, failRespond: false,
    gateCreate: null as null | Promise<void>,
  };
  const settings = { enabled: true, allowedUserIds: [OWNER], autoRejectMinutes: 30, channelId: CHANNEL, ...over.settings } as { -readonly [K in keyof RemoteApprovalSettings]: RemoteApprovalSettings[K] };
  const settingsFn = () => (over.settings === null ? undefined : settings);

  // eslint-disable-next-line prefer-const -- 서비스의 화면 신호가 전송 계층을 부르고, 전송 계층이 서비스를 부른다(상호 참조)
  let transport!: ReturnType<typeof createDiscordTransport>;
  const schedule = (fn: () => void, ms: number) => { const timer: Timer = { at: clock.now + ms, fn, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; };
  const service = createRemoteApprovalService({
    settings: settingsFn, now: () => clock.now, schedule,
    ...(over.verifyTotp ? { verifyTotp: over.verifyTotp } : {}),
    totpSession,
    decide: async (sessionId, approvalId, decision, token) => { const ok = consumeRemoteApprovalToken(token, { sessionId, approvalId, decision }); decided.push({ approvalId, decision }); return ok; },
    challenge: (payload) => { challenges.push({ approvalId: payload.approvalId, state: payload.state, code: payload.code, attemptsLeft: payload.attemptsLeft }); transport.noteChallenge(payload); },
    audit: (record) => { serviceAudits.push({ ...record }); },
  });
  const core = {
    open: vi.fn(async (request: Parameters<typeof service.open>[0]) => { order.push('open'); return service.open(request); }),
    decide: vi.fn(async (request: Parameters<typeof service.decide>[0]) => { order.push('decide'); return service.decide(request); }),
    requestCode: vi.fn(async (request: Parameters<typeof service.requestCode>[0]) => {
      order.push('requestCode');
      const result = await service.requestCode(request);
      if (over.coreDelayMs !== undefined) clock.now += over.coreDelayMs;
      return result;
    }),
    onResolved: vi.fn((sessionId: string, approvalId: string, origin: string) => { service.onResolved(sessionId, approvalId, origin); }),
  };
  const record = (kind: string, ...args: unknown[]) => { rest.calls.push({ kind, args }); order.push(kind); };
  transport = createDiscordTransport({
    core,
    isTotpSessionActive: totpSession.isActive,
    rest: {
      createMessage: async (channelId, body) => {
        record('createMessage', channelId, body);
        if (rest.gateCreate !== null) await rest.gateCreate;
        if (rest.failCreate !== false) throw rest.failCreate === true ? new Error(`create failed ${TOKEN}`) : rest.failCreate;
        rest.messageSeq += 1;
        return { id: `MSG-${rest.messageSeq}`, channelId };
      },
      editMessage: async (channelId, messageId, body) => { record('editMessage', channelId, messageId, body); },
      respondInteraction: async (id, token, response, callOptions) => { respondOptions.push(callOptions); record(`respond:${(response as Json)['type'] as number}`, id, token, response); if (rest.failRespond) throw new Error('respond failed'); },
    },
    settings: settingsFn,
    audit: (entry) => { transportAudits.push({ ...entry }); },
    now: () => clock.now,
    schedule,
    nonce: (() => { let n = 0; return () => { n += 1; return n.toString(16).padStart(12, '0'); }; })(),
    applicationId: () => APP,
    limits: createTransportLimits(() => clock.now),
  });

  const offer = (detail: string, over2: { event?: Partial<ApprovalRequestedEvent>; settingsNow?: boolean; actualReasons?: string[]; dept?: string } = {}) =>
    transport.offerApproval({
      sessionId: 's1', event: cmdEvent(detail, over2.event), actualReasons: over2.actualReasons ?? ['mode-not-proactive'], workspaceRoot: 'C:\\repo', cli: 'claude',
      dept: over2.dept ?? '개발',
    });
  const advance = async (ms: number): Promise<void> => {
    clock.now += ms;
    for (const timer of [...timers].sort((a, b) => a.at - b.at)) if (!timer.cancelled && timer.at <= clock.now) { timer.cancelled = true; timer.fn(); }
    await flush();
  };
  let seq = 0;
  const baseIx = (patch: Json = {}): Json => { seq += 1; return { id: `ix-${seq}`, application_id: APP, type: 3, token: `itok-${seq}`, guild_id: GUILD, member: { user: { id: OWNER } }, channel_id: CHANNEL, message: { id: 'MSG-1' }, version: 1, ...patch }; };
  const sentBody = (index = 0): { content: string; components: { components: { custom_id: string; label: string }[] }[] } =>
    (rest.calls.filter((call) => call.kind === 'createMessage')[index]!.args[1]) as never;
  const ids = (index = 0) => {
    const [allow, deny] = sentBody(index).components[0]!.components.map((button) => button.custom_id) as [string, string];
    return { allow, deny, code: buildCustomId('code', 'card-1', (index + 1).toString(16).padStart(12, '0')) };
  };
  const click = (action: 'allow' | 'deny', patch: Json = {}): Json => baseIx({ data: { custom_id: ids()[action], component_type: 2 }, ...patch });
  const submit = (code: string, patch: Json = {}): Json => baseIx({ type: 5, message: undefined, data: { custom_id: ids().code, components: [{ type: 18, component: { type: 4, custom_id: 'code', value: code } }] }, ...patch });
  const calls = (kind: string) => rest.calls.filter((call) => call.kind === kind);
  const latestCode = (): string => { const issued = challenges.filter((c) => c.state === 'issued').at(-1); if (issued?.code == null) throw new Error('no code issued'); return issued.code; };
  const lastBody = (kind: string): Json => (calls(kind).at(-1)!.args.at(-1)) as Json;
  return { transport, service, core, rest, calls, offer, advance, click, submit, ids, baseIx, settings, clock, order, serviceAudits, transportAudits, challenges, decided, latestCode, lastBody, sentBody, respondOptions, timers };
}

const DANGEROUS = 'git push --force origin main';

it('OTP 세션이 유효한 치명 카드에서 모달 없이 코어로 즉시 전달한다', async () => {
  const h = harness({ settings: { secondFactor: 'totp' }, verifyTotp: () => 'accepted' });
  expect(await h.offer(DANGEROUS)).toBe('sent');
  await h.transport.handleInteraction(h.click('allow'));
  await h.transport.handleInteraction(h.submit('340825'));
  expect(await h.offer(DANGEROUS, { event: { approvalId: 'card-2' } })).toBe('sent');
  await h.transport.handleInteraction(h.baseIx({ message: { id: 'MSG-2' }, data: { custom_id: h.ids(1).allow } }));
  expect(h.core.decide).toHaveBeenLastCalledWith({ approvalId: 'card-2', userId: OWNER, decision: 'allow-once' });
  expect(h.calls('respond:9')).toHaveLength(1);
  expect(h.decided).toHaveLength(2);
});

it('TASK-146: Google OTP 모달을 바로 열고 코어에 숫자만 전달한다', async () => {
  const h = harness({ settings: { secondFactor: 'totp' }, verifyTotp: code => code === '340825' ? 'accepted' : 'wrong' });
  expect(await h.offer(DANGEROUS)).toBe('sent');
  expect(h.sentBody().content).toContain('치명 (Google OTP 6자리 필요)');
  await h.transport.handleInteraction(h.click('allow'));
  expect(h.core.requestCode).not.toHaveBeenCalled();
  expect(JSON.stringify(h.lastBody('respond:9'))).toContain('Google OTP 앱의 6자리 숫자를 입력하세요');
  await h.transport.handleInteraction(h.submit('340825'));
  expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'allow-once' }]);
  expect(JSON.stringify(h.rest.calls)).not.toContain('340825');
  expect(JSON.stringify(h.transportAudits)).not.toContain('340825');
});

describe('REQ-5 카드 보내기와 코어 연결', () => {
  it('일반 카드: 코어에서 열린 뒤 설정한 컨펌 채널에 올린다(DM 열기 없음, 버튼 2개), 본문에 명령 내용·비밀이 없다', async () => {
    const h = harness();
    expect(await h.offer('curl -H "Authorization: Bearer abcSECRETtoken" https://example.com')).toBe('sent');
    expect(h.order.slice(0, 2)).toEqual(['open', 'createMessage']);
    expect(h.calls('createMessage')[0]!.args[0]).toBe(CHANNEL);
    const body = h.sentBody();
    expect(body.components[0]!.components).toHaveLength(2);
    expect(body.content).toContain('개발');
    expect(body.content).toContain('명령 실행: curl');
    expect(JSON.stringify(body)).not.toMatch(/SECRET|Bearer|example\.com/);
  });

  it('위험한 명령은 날것의 사유가 아니라 도출한 사유로 코어에 넘기고 버튼+코드가 된다', async () => {
    const h = harness();
    expect(await h.offer(DANGEROUS)).toBe('sent');
    const request = h.core.open.mock.calls[0]![0];
    expect(request.reasons).not.toEqual(['mode-not-proactive']);
    expect(request.reasons).toContain('mode-not-proactive');
    expect(request.reasons!.length).toBeGreaterThan(1);
    expect(classifyRemoteApproval({ approvalKind: request.approvalKind, reasons: request.reasons, gateRules: request.gateRules }).method).toBe('button+code');
    expect(request.turnId).toBe('turn-1');
    expect(h.sentBody().content).toContain('PC 화면에서 코드');
  });

  it('일상 명령은 도출 뒤에도 버튼만이다(코드 안내 없음)', async () => {
    const h = harness();
    await h.offer('npm test');
    expect(h.sentBody().content).not.toContain('PC 화면에서 코드');
    expect(h.sentBody().content).toContain('일반');
  });

  it('원격 불가(질문 카드)·중복·꺼짐·허용 목록 없음·채널 ID 없음·잘못된 채널 ID·설정 없음은 아무것도 보내지 않는다(DM 폴백 없음)', async () => {
    const h = harness();
    expect(await h.offer('x', { event: { kind: 'question' } })).toBe('unavailable');
    expect(await h.offer('npm test')).toBe('sent');
    expect(await h.offer('npm test')).toBe('duplicate');
    expect(h.calls('createMessage')).toHaveLength(1);
    for (const settings of [{ enabled: false }, { allowedUserIds: [] as string[] }, { channelId: undefined }, { channelId: '123' }, { channelId: 'abc' }, { allowedUserIds: ['not-a-snowflake'] }] as const) {
      const off = harness({ settings });
      expect(await off.offer('npm test')).toBe('disabled');
      expect(off.calls('createMessage')).toHaveLength(0);
      expect(off.core.open).not.toHaveBeenCalled();
    }
    const none = harness({ settings: null });
    expect(await none.offer('npm test')).toBe('disabled');
    expect(none.core.open).not.toHaveBeenCalled();
  });

  it('허용 사용자 멘션: 새 카드 말머리 다음에 `<@ID>`(최대 5명)와 allowed_mentions.users, 부서 이름의 멘션은 정화되어 남지 않는다', async () => {
    const extra = ['222222222222222221', '222222222222222222', '222222222222222223', '222222222222222224'];
    const h = harness({ settings: { allowedUserIds: [OWNER, OTHER, OWNER, 'bad id', '1', ...extra] } });
    await h.offer('npm test', { dept: '@everyone <@123456789012345678> `x`' });
    const body = h.sentBody() as unknown as { content: string; allowed_mentions: { parse: unknown[]; users: string[] } };
    expect(body.content.split('\n')[0]).toContain('**[승인]**');
    expect((body.content.split('\n')[1] + '\n').startsWith(`<@${OWNER}> <@${OTHER}> <@${extra[0]}> <@${extra[1]}> <@${extra[2]}>\n`)).toBe(true);
    expect(body.allowed_mentions.parse).toEqual([]);
    expect(body.allowed_mentions.users).toEqual([OWNER, OTHER, extra[0], extra[1], extra[2]]);
    expect(body.content.match(/<@\d+>/g)).toHaveLength(5); // 정화된 부서 이름의 멘션은 더해지지 않는다
    expect(body.content).not.toMatch(/@everyone|<@123456789012345678>/);
  });

  it('보내기가 실패하면 코어에 알려 요청을 닫고(앱 카드는 그대로), 오류·감사에 토큰이 없다', async () => {
    const h = harness();
    h.rest.failCreate = true;
    expect(await h.offer('npm test')).toBe('send-failed');
    expect(h.core.onResolved).toHaveBeenCalledWith('s1', 'card-1', 'transport-failed');
    expect(h.service.size()).toBe(0);
    expect(h.transportAudits).toEqual([{ kind: 'chat', at: new Date(T0).toISOString(), action: 'remote-transport', reason: 'send-failed' }]);
    expect(JSON.stringify(h.transportAudits)).not.toContain(TOKEN);
  });

  it.each([
    ['403 권한 없음(50013)', 403, 50013], ['403 접근 불가(50001)', 403, 50001], ['404 채널 없음(10003)', 404, 10003],
  ] as const)('채널에 못 올리면(%s) 코어 요청을 닫고(앱 카드 그대로) 감사 낱말 channel-unavailable만 남긴다', async (_label, status, discordCode) => {
    const h = harness();
    h.rest.failCreate = Object.assign(new Error(`forbidden ${TOKEN}`), { status, discordCode });
    expect(await h.offer('npm test')).toBe('send-failed');
    expect(h.core.onResolved).toHaveBeenCalledWith('s1', 'card-1', 'transport-failed');
    expect(h.service.size()).toBe(0);
    expect(h.transportAudits).toEqual([{ kind: 'chat', at: new Date(T0).toISOString(), action: 'remote-transport', reason: 'channel-unavailable' }]);
    expect(JSON.stringify(h.transportAudits)).not.toContain(TOKEN);
  });

  it('다른 오류 코드(403이지만 50007·500 등)는 channel-unavailable이 아니라 일반 send-failed다', async () => {
    for (const [status, discordCode] of [[403, 50007], [403, null], [404, 10004], [500, null]] as const) {
      const h = harness();
      h.rest.failCreate = Object.assign(new Error('x'), { status, discordCode });
      expect(await h.offer('npm test')).toBe('send-failed');
      expect(h.transportAudits.map((record) => record['reason'])).toEqual(['send-failed']);
    }
  });

  it('설정의 채널 ID가 바뀌면 다음 카드부터 새 채널로 올라가고, 옛 채널 카드의 클릭은 무시한다', async () => {
    const h = harness();
    await h.offer('npm test');
    h.settings.channelId = OTHER_CHANNEL;
    await h.transport.handleInteraction(h.click('deny'));
    expect(h.decided).toEqual([]);
    expect(h.transportAudits.some((record) => record['reason'] === 'not-channel')).toBe(true);
    await h.offer('npm test', { event: { approvalId: 'card-2' } });
    expect(h.calls('createMessage').map((call) => call.args[0])).toEqual([CHANNEL, OTHER_CHANNEL]);
  });

  it('긴 카드 ID(1,000자)도 보낼 수 있다', async () => {
    const h = harness();
    expect(await h.offer('npm test', { event: { approvalId: `id-${'x'.repeat(1_000)}` } })).toBe('sent');
    for (const button of h.sentBody().components[0]!.components) expect(button.custom_id.length).toBeLessThanOrEqual(100);
  });
});

describe('REQ-3 버튼과 코드 입력 창', () => {
  it('거절 버튼: 코어에 거절을 전달하고 같은 메시지를 "거절" 결과로 바꾼다(버튼 제거)', async () => {
    const h = harness();
    await h.offer('npm test');
    await h.transport.handleInteraction(h.click('deny'));
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
    const response = h.lastBody('respond:7') as { type: number; data: { content: string; components: unknown[] } };
    expect(response.type).toBe(7);
    expect(response.data.components).toEqual([]);
    expect(response.data.content).toContain('거절');
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('일반 카드의 허용 버튼: 코드 없이 허용 1회가 전달된다', async () => {
    const h = harness();
    await h.offer('npm test');
    await h.transport.handleInteraction(h.click('allow'));
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'allow-once' }]);
    expect(h.core.requestCode).not.toHaveBeenCalled();
    expect((h.lastBody('respond:7') as { data: { content: string } }).data.content).toContain('허용');
  });

  it('치명 카드의 허용 버튼: 코드를 먼저 요청한 뒤에야 코드 입력 창으로 응답한다(순서)', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    h.order.length = 0;
    await h.transport.handleInteraction(h.click('allow'));
    expect(h.order).toEqual(['requestCode', 'respond:9']);
    const modal = h.lastBody('respond:9') as { type: number; data: { custom_id: string; title: string } };
    expect(modal.type).toBe(9);
    expect(modal.data.custom_id).toBe(h.ids().code);
    expect(JSON.stringify(modal)).toContain('PC 화면에 표시된 6자 코드를 입력하세요');
    expect(h.decided).toEqual([]); // 아직 결정하지 않았다
  });

  it('코드 입력 제출: 코드는 코어 decide로만 전달하고(전송 계층은 비교하지 않는다) 허용 결과로 바뀐다. 코드가 디스코드로 새지 않는다', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.click('allow'));
    const code = h.latestCode();
    await h.transport.handleInteraction(h.submit(code));
    expect(h.core.decide).toHaveBeenLastCalledWith({ approvalId: 'card-1', userId: OWNER, decision: 'allow-once', code });
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'allow-once' }]);
    expect((h.lastBody('respond:7') as { data: { content: string } }).data.content).toContain('허용');
    expect(JSON.stringify(h.rest.calls)).not.toContain(code);
    expect(JSON.stringify(h.transportAudits)).not.toContain(code);
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('틀린 코드: 남은 시도를 보여 주고 버튼은 유지, 3번째에는 잠겨 자동 거절되고 버튼이 사라진다', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.click('allow'));
    const code = h.latestCode();
    const wrong = code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
    await h.transport.handleInteraction(h.submit(wrong));
    let data = (h.lastBody('respond:7') as { data: { content: string; components: unknown[] } }).data;
    expect(data.content).toMatch(/남은 시도 2회/);
    expect(data.components).toHaveLength(1);
    await h.transport.handleInteraction(h.submit(wrong));
    data = (h.lastBody('respond:7') as { data: { content: string; components: unknown[] } }).data;
    expect(data.content).toMatch(/남은 시도 1회/);
    await h.transport.handleInteraction(h.submit(wrong));
    data = (h.lastBody('respond:7') as { data: { content: string; components: unknown[] } }).data;
    expect(data.content).toContain('잠');
    expect(data.components).toEqual([]);
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('코드가 만료되면 허용을 다시 눌러 새 코드를 받도록 안내하고 버튼을 유지한다', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.click('allow'));
    const first = h.latestCode();
    h.clock.now += 5 * MIN + 1;
    await h.transport.handleInteraction(h.submit(first));
    const data = (h.lastBody('respond:7') as { data: { content: string; components: unknown[] } }).data;
    expect(data.content).toContain('만료');
    expect(data.components).toHaveLength(1);
    h.clock.now += 5_000;
    await h.transport.handleInteraction(h.click('allow'));
    expect(h.latestCode()).not.toBe(first);
    expect(h.calls('respond:9')).toHaveLength(2);
  });

  it('코드를 받기 전에 입력 창 제출이 오면 허용되지 않는다(코드 먼저 필요 안내)', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.submit('ABCDEF'));
    expect(h.decided).toEqual([]);
    expect((h.lastBody('respond:7') as { data: { content: string } }).data.content).toContain('허용');
    expect(h.transport.pendingCount()).toBe(1);
  });

  it('3초 마감: 코드 요청이 늦어져 응답 시한(2.5초)을 넘기면 입력 창 대신 메시지를 고쳐 다시 누르게 안내한다', async () => {
    const h = harness({ coreDelayMs: 3_000 });
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.click('allow'));
    expect(h.calls('respond:9')).toHaveLength(0);
    expect(h.calls('editMessage')).toHaveLength(1);
    expect((h.lastBody('editMessage') as { content: string }).content).toMatch(/다시/);
  });

  it('상호작용 응답이 실패하면(시한 초과 등) 메시지 수정으로 결과를 남긴다', async () => {
    const h = harness();
    await h.offer('npm test');
    h.rest.failRespond = true;
    await h.transport.handleInteraction(h.click('deny'));
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
    expect((h.lastBody('editMessage') as { content: string }).content).toContain('거절');
  });

  it('코어가 설정 꺼짐·이미 닫힘을 알리면 그 결과를 같은 메시지에 보여 주고 정리한다', async () => {
    const h = harness();
    await h.offer('npm test');
    h.settings.enabled = false;
    await h.transport.handleInteraction(h.click('allow'));
    expect((h.lastBody('respond:7') as { data: { content: string; components: unknown[] } }).data.components).toEqual([]);
    expect(h.transport.pendingCount()).toBe(0);
  });
});

describe('REQ-4 허용 목록·채널·논스·속도 제한', () => {
  const REJECTIONS: readonly (readonly [string, (h: ReturnType<typeof harness>) => unknown])[] = [
    ['허용 목록 밖 사용자(서버 맥락)', (h) => h.click('deny', { member: { user: { id: OTHER } } })],
    ['허용 목록 밖 사용자(DM 모양)', (h) => h.click('deny', { member: undefined, guild_id: undefined, user: { id: OTHER } })],
    ['사용자 정보 없음', (h) => h.click('deny', { member: undefined })],
    ['member.user 정보 없음', (h) => h.click('deny', { member: {} })],
    ['사용자 ID가 문자열이 아님', (h) => h.click('deny', { member: { user: { id: 12345 } } })],
    ['member와 user의 사용자 ID가 서로 다름', (h) => h.click('deny', { user: { id: OTHER } })],
    ['다른 서버 채널', (h) => h.click('deny', { channel_id: OTHER_CHANNEL })],
    ['DM 상호작용(채널 ID가 다름)', (h) => h.click('deny', { guild_id: undefined, member: undefined, user: { id: OWNER }, channel_id: 'DM-1', context: 1 })],
    ['DM 모양이지만 채널 ID가 지정 채널과 같지 않음', (h) => h.click('deny', { guild_id: undefined, member: undefined, user: { id: OWNER }, channel_id: '555566667777888898' })],
    ['채널 ID 없음', (h) => h.click('deny', { channel_id: undefined })],
    ['채널 ID가 문자열이 아님', (h) => h.click('deny', { channel_id: Number(CHANNEL) })],
    ['다른 앱의 상호작용', (h) => h.click('deny', { application_id: 'APP-OTHER' })],
    ['앱 ID 없음', (h) => h.click('deny', { application_id: undefined })],
    ['논스 불일치', (h) => h.baseIx({ data: { custom_id: buildCustomId('deny', 'card-1', 'ffffffffffff'), component_type: 2 } })],
    ['카드 해시 불일치', (h) => h.baseIx({ data: { custom_id: buildCustomId('deny', 'card-2', '000000000001'), component_type: 2 } })],
    ['오래된(다른) 메시지', (h) => h.click('deny', { message: { id: 'MSG-OLD' } })],
    ['메시지 정보 없음(버튼)', (h) => h.click('deny', { message: undefined })],
    ['명령(슬래시) 상호작용 종류', (h) => h.click('deny', { type: 2 })],
    ['핑 종류', (h) => h.click('deny', { type: 1 })],
    ['잘못된 custom_id', (h) => h.baseIx({ data: { custom_id: 'ra1:deny:zzz', component_type: 2 } })],
    ['data 없음', (h) => h.baseIx({ data: undefined })],
    ['토큰 없음', (h) => h.click('deny', { token: undefined })],
    ['ID 없음', (h) => h.click('deny', { id: undefined })],
    ['null', () => null],
    ['문자열', () => 'click'],
    ['배열', () => []],
    ['빈 객체', () => ({})],
  ];

  it.each(REJECTIONS)('무시: %s → 코어 호출·디스코드 응답·메시지 수정 모두 없음', async (_label, make) => {
    const h = harness();
    await h.offer('npm test');
    const before = h.rest.calls.length;
    await h.transport.handleInteraction(make(h));
    expect(h.core.decide).not.toHaveBeenCalled();
    expect(h.core.requestCode).not.toHaveBeenCalled();
    expect(h.rest.calls.length).toBe(before);
    expect(h.transport.pendingCount()).toBe(1);
    expect(h.decided).toEqual([]);
  });

  it('허용 외 사용자는 감사에 not-allowed만 남기고(분당 5줄 제한), 사용자 ID·카드 ID는 남기지 않는다', async () => {
    const h = harness();
    await h.offer('npm test');
    for (let i = 0; i < 9; i += 1) await h.transport.handleInteraction(h.click('deny', { member: { user: { id: OTHER } }, user: undefined }));
    const notAllowed = h.transportAudits.filter((record) => record['reason'] === 'not-allowed');
    expect(notAllowed).toHaveLength(5);
    expect(JSON.stringify(h.transportAudits)).not.toMatch(new RegExp(`${OTHER}|${OWNER}|card-1|itok`));
  });

  it('허용 외 사용자가 폭주해도 허용된 사용자의 한도(분당 30회)를 쓰지 않는다', async () => {
    const h = harness();
    await h.offer('npm test');
    for (let i = 0; i < 100; i += 1) await h.transport.handleInteraction(h.click('deny', { member: { user: { id: OTHER } } }));
    await h.transport.handleInteraction(h.click('deny'));
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
  });

  it('상호작용 전체 분당 30회: 31번째는 무시하고 rate-limited를 남기며, 1분 뒤 다시 처리한다', async () => {
    const h = harness();
    await h.offer('npm test');
    for (let i = 0; i < 30; i += 1) await h.transport.handleInteraction(h.baseIx({ data: { custom_id: 'ra1:garbage', component_type: 2 } }));
    await h.transport.handleInteraction(h.click('deny')); // 31번째
    expect(h.decided).toEqual([]);
    expect(h.transportAudits.some((record) => record['reason'] === 'rate-limited')).toBe(true);
    await h.advance(MIN);
    await h.transport.handleInteraction(h.click('deny'));
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
  });

  it('코드 요청 속도 제한: 같은 카드는 5초 안에 다시 못 받고(입력 창 대신 조용한 확인 응답), 5초 뒤에는 받는다', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.click('allow'));
    h.clock.now += 1_000;
    await h.transport.handleInteraction(h.click('allow'));
    expect(h.core.requestCode).toHaveBeenCalledTimes(1);
    expect(h.calls('respond:9')).toHaveLength(1);
    expect(h.calls('respond:6')).toHaveLength(1);
    expect(h.transportAudits.some((record) => record['reason'] === 'rate-limited')).toBe(true);
    h.clock.now += 4_000;
    await h.transport.handleInteraction(h.click('allow'));
    expect(h.core.requestCode).toHaveBeenCalledTimes(2);
    expect(h.calls('respond:9')).toHaveLength(2);
  });
});

describe('REQ-5 앱에서 먼저 처리·시간 초과·정리', () => {
  it('앱 화면에서 먼저 처리되면 DM을 "앱에서 처리됨"으로 고치고 버튼을 없앤다. 그 뒤의 클릭은 무시', async () => {
    const h = harness();
    await h.offer('npm test');
    h.transport.noteResolved('s1', 'card-1', 'user-click');
    await flush();
    const edit = h.lastBody('editMessage') as { content: string; components: unknown[] };
    expect(edit.content).toContain('앱에서 처리');
    expect(edit.components).toEqual([]);
    await h.transport.handleInteraction(h.click('allow'));
    expect(h.decided).toEqual([]);
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('우리가 결정을 전달하는 중에 도착한 해결 알림은 "앱에서 처리됨"으로 고치지 않는다', async () => {
    const h = harness();
    await h.offer('npm test');
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    h.core.decide.mockImplementationOnce(async (request) => { await blocked; return h.service.decide(request); });
    const clicking = h.transport.handleInteraction(h.click('deny'));
    await flush();
    h.transport.noteResolved('s1', 'card-1', 'user-click');
    await flush();
    expect(h.calls('editMessage')).toHaveLength(0);
    release();
    await clicking;
    expect(h.calls('respond:7')).toHaveLength(1);
    expect((h.lastBody('respond:7') as { data: { content: string } }).data.content).toContain('거절');
  });

  it('DM을 보내는 도중에 앱에서 처리되면, 보낸 직후 메시지를 "앱에서 처리됨"으로 고친다', async () => {
    const h = harness();
    let release!: () => void;
    h.rest.gateCreate = new Promise<void>((resolve) => { release = resolve; });
    const offering = h.offer('npm test');
    await flush();
    h.transport.noteResolved('s1', 'card-1', 'user-click');
    release();
    expect(await offering).toBe('sent');
    await flush();
    expect(h.calls('editMessage')).toHaveLength(1);
    expect((h.lastBody('editMessage') as { content: string }).content).toContain('앱에서 처리');
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('턴 종료·세션 종료 알림: 열린 DM을 "더는 유효하지 않음"으로 고친다(다른 세션은 그대로)', async () => {
    const h = harness();
    await h.offer('npm test');
    h.transport.noteTurnEnded('other-session');
    await flush();
    expect(h.calls('editMessage')).toHaveLength(0);
    h.transport.noteTurnEnded('s1');
    await flush();
    expect(h.calls('editMessage')).toHaveLength(1);
    expect((h.lastBody('editMessage') as { content: string; components: unknown[] }).components).toEqual([]);
    const ended = harness();
    await ended.offer('npm test');
    ended.transport.noteSessionEnded('s1');
    await flush();
    expect(ended.calls('editMessage')).toHaveLength(1);
  });

  it('응답이 없어 코어가 자동 거절하면(30분) 1분 뒤 DM을 "시간 초과"로 고친다', async () => {
    const h = harness();
    await h.offer('npm test');
    await h.advance(30 * MIN);
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
    await h.advance(MIN);
    expect((h.lastBody('editMessage') as { content: string; components: unknown[] }).content).toContain('시간 초과');
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('dispose하면 대기 타이머를 모두 취소한다', async () => {
    const h = harness();
    await h.offer('npm test');
    h.transport.dispose();
    await h.advance(120 * MIN);
    expect(h.calls('editMessage')).toHaveLength(0);
    expect(h.transport.pendingCount()).toBe(0);
  });
});

describe('검토 반영: 경계 사례', () => {
  it('코어의 자동 거절 시각 뒤에 도착한 해결 알림은 "앱에서 처리"가 아니라 "시간 초과"로 안내한다', async () => {
    const h = harness();
    await h.offer('npm test');
    h.clock.now += 30 * MIN;
    h.transport.noteResolved('s1', 'card-1', 'user-click');
    await flush();
    expect((h.lastBody('editMessage') as { content: string }).content).toContain('시간 초과');
  });

  it('closeAll: 전달 중이 아닌 대기 요청을 모두 닫고 DM을 안내문으로 고치며 코어에 알린다(앱 카드가 자동 거절되지 않게)', async () => {
    const h = harness();
    await h.offer('npm test');
    h.transport.closeAll('연결 끊김');
    await flush();
    expect(h.core.onResolved).toHaveBeenCalledWith('s1', 'card-1', 'transport-failed');
    expect(h.service.size()).toBe(0);
    expect((h.lastBody('editMessage') as { content: string }).content).toContain('연결 끊김');
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('dispose 뒤에는 카드를 더 보내지 않는다', async () => {
    const h = harness();
    h.transport.dispose();
    expect(await h.offer('npm test')).toBe('disabled');
    expect(h.core.open).not.toHaveBeenCalled();
  });

  it('보내는 사이 앱에서 먼저 처리됐는데 보내기도 실패하면 코어를 다시 건드리지 않는다', async () => {
    const h = harness();
    let release!: () => void;
    h.rest.gateCreate = new Promise<void>((resolve) => { release = resolve; });
    h.rest.failCreate = true;
    const offering = h.offer('npm test');
    await flush();
    h.transport.noteResolved('s1', 'card-1', 'user-click');
    release();
    expect(await offering).toBe('send-failed');
    expect(h.core.onResolved).not.toHaveBeenCalledWith('s1', 'card-1', 'transport-failed');
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('전달 중인 요청의 만료 시각이 지나면 끝난 뒤 다시 본다(고착되지 않는다)', async () => {
    const h = harness();
    await h.offer('npm test');
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    h.core.decide.mockImplementationOnce(async (request) => { await blocked; return h.service.decide({ ...request, decision: 'allow-once', code: 'ABCDEF' }); });
    // 코드가 필요 없는 일반 카드이므로 허용이 승인된다 → 거절 클릭 대신 허용으로 확인
    const clicking = h.transport.handleInteraction(h.click('allow'));
    await flush();
    await h.advance(31 * MIN); // 전달 중에 만료 시각이 지난다
    expect(h.calls('editMessage')).toHaveLength(0);
    release();
    // 전달 중이라 만료는 건드리지 않고 한 번 더 예약된다(끝나면 다시 본다)
    expect(h.timers.filter((timer) => !timer.cancelled && timer.at > h.clock.now).length).toBeGreaterThanOrEqual(1);
    await clicking;
    expect(h.transport.pendingCount()).toBe(0);
  });

  it('상호작용 응답은 재시도 없이(maxRetries 0) 남은 시간(2.9초−경과)만큼만 기다린다. 2.5초를 넘기면 응답을 시도하지 않는다', async () => {
    const quick = harness();
    await quick.offer('npm test');
    await quick.transport.handleInteraction(quick.click('deny'));
    expect(quick.respondOptions).toEqual([{ maxRetries: 0, timeoutMs: 2_900 }]);

    const slow = harness({ coreDelayMs: 2_000 });
    await slow.offer(DANGEROUS);
    await slow.transport.handleInteraction(slow.click('allow'));
    expect(slow.respondOptions).toEqual([{ maxRetries: 0, timeoutMs: 900 }]);
    expect(slow.calls('respond:9')).toHaveLength(1);

    const late = harness({ coreDelayMs: 2_501 });
    await late.offer(DANGEROUS);
    await late.transport.handleInteraction(late.click('allow'));
    expect(late.respondOptions).toEqual([]);
    expect(late.calls('respond:9')).toHaveLength(0);
    expect(late.calls('editMessage')).toHaveLength(1);
  });

  it('동작과 상호작용 종류가 맞지 않으면 무시한다(모달 제출에 허용·거절 id, 버튼 클릭에 코드 id, 다른 논스의 모달)', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.click('allow'));
    const before = h.rest.calls.length;
    const wrongSubmit = h.baseIx({ type: 5, message: undefined, data: { custom_id: h.ids().deny, components: [{ type: 18, component: { type: 4, custom_id: 'code', value: h.latestCode() } }] } });
    const wrongClick = h.baseIx({ data: { custom_id: h.ids().code, component_type: 2 } });
    const wrongNonce = h.baseIx({ type: 5, message: undefined, data: { custom_id: buildCustomId('code', 'card-1', 'eeeeeeeeeeee'), components: [{ type: 18, component: { type: 4, custom_id: 'code', value: h.latestCode() } }] } });
    for (const interaction of [wrongSubmit, wrongClick, wrongNonce]) await h.transport.handleInteraction(interaction);
    expect(h.rest.calls.length).toBe(before);
    expect(h.decided).toEqual([]);
  });

  it('카드 보내는 중에 연결이 끊기면(closeAll) 코어를 여는 사이였든 DM을 만드는 사이였든 DM을 보내지 않고 코어 요청을 닫는다', async () => {
    const duringOpen = harness();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    duringOpen.core.open.mockImplementationOnce(async (request) => { await blocked; return duringOpen.service.open(request); });
    const offering = duringOpen.offer('npm test');
    await flush();
    duringOpen.transport.closeAll('연결 끊김');
    release();
    expect(await offering).toBe('send-failed');
    expect(duringOpen.calls('createMessage')).toHaveLength(0);
    expect(duringOpen.service.size()).toBe(0);

    const duringDm = harness();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    duringDm.core.open.mockImplementationOnce(async (request) => { const result = await duringDm.service.open(request); await gate; return result; });
    const second = duringDm.offer('npm test');
    await flush();
    duringDm.transport.dispose();
    finish();
    expect(await second).toBe('send-failed');
    expect(duringDm.calls('createMessage')).toHaveLength(0);
    expect(duringDm.service.size()).toBe(0);
  });

  it('디스코드가 "DM을 보낼 수 없음"(50007)을 알려도 DM 전용 낱말(dm-blocked)은 더는 없고 일반 send-failed로 남는다', async () => {
    const h = harness();
    h.rest.failCreate = Object.assign(new Error('forbidden'), { status: 403, discordCode: 50007 });
    expect(await h.offer('npm test')).toBe('send-failed');
    expect(h.transportAudits.map((record) => record['reason'])).toEqual(['send-failed']);
    expect(h.service.size()).toBe(0);
  });

  it('웹 결과가 들어온 턴의 카드는 어떤 사유든 코드를 요구한다(작업 폴더 밖 쓰기처럼 이미 일반 사유로 보이는 카드도)', async () => {
    const clean = harness();
    expect(await clean.transport.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['external-write'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발', webTainted: false })).toBe('sent');
    expect(clean.sentBody().content).toContain('일반');

    const tainted = harness();
    expect(await tainted.transport.offerApproval({ sessionId: 's1', event: cmdEvent('npm test'), actualReasons: ['external-write'], workspaceRoot: 'C:\\repo', cli: 'claude', dept: '개발', webTainted: true })).toBe('sent');
    expect(tainted.core.open.mock.calls[0]![0].reasons).toContain('web-content-tainted');
    expect(tainted.sentBody().content).toContain('치명');
  });

  it('코드 입력 창 제출이 다른 채널에서 오면 무시한다', async () => {
    const h = harness();
    await h.offer(DANGEROUS);
    await h.transport.handleInteraction(h.click('allow'));
    const before = h.rest.calls.length;
    await h.transport.handleInteraction(h.submit(h.latestCode(), { channel_id: OTHER_CHANNEL }));
    expect(h.rest.calls.length).toBe(before);
    expect(h.decided).toEqual([]);
  });

  it('요청 뒤에 허용 목록에서 빠진 사용자의 클릭은 무시한다', async () => {
    const h = harness();
    await h.offer('npm test');
    h.settings.allowedUserIds = [OTHER];
    await h.transport.handleInteraction(h.click('deny'));
    expect(h.decided).toEqual([]);
    expect(h.transportAudits.some((record) => record['reason'] === 'not-allowed')).toBe(true);
  });

  it('카드를 고치는 호출(앱에서 먼저 처리·시간 초과·연결 끊김·턴 종료·결과)은 멘션을 다시 켜지 않는다(알림이 반복되지 않는다)', async () => {
    const mentioned = (body: Json): boolean => JSON.stringify(body).includes('<@') || (body['allowed_mentions'] as { users?: unknown }).users !== undefined;
    const h = harness();
    await h.offer('npm test');
    expect(mentioned(h.sentBody() as unknown as Json)).toBe(true); // 새 카드만 멘션
    h.transport.noteResolved('s1', 'card-1', 'user-click');
    await flush();
    expect(h.lastBody('editMessage')['allowed_mentions']).toEqual({ parse: [] });
    expect(mentioned(h.lastBody('editMessage'))).toBe(false);

    for (const act of [(x: ReturnType<typeof harness>) => x.transport.closeAll('연결 끊김'), (x: ReturnType<typeof harness>) => x.transport.noteTurnEnded('s1'), (x: ReturnType<typeof harness>) => x.transport.noteSessionEnded('s1')]) {
      const other = harness();
      await other.offer('npm test');
      act(other);
      await flush();
      expect(mentioned(other.lastBody('editMessage'))).toBe(false);
    }
    const decided = harness();
    await decided.offer('npm test');
    await decided.transport.handleInteraction(decided.click('deny'));
    expect(mentioned((decided.lastBody('respond:7') as { data: Json }).data)).toBe(false);
    const timedOut = harness();
    await timedOut.offer('npm test');
    await timedOut.advance(31 * MIN);
    expect(mentioned(timedOut.lastBody('editMessage'))).toBe(false);
  });

  it('서버 맥락(member.user.id)과 DM 모양(user.id) 모두 지정 채널이면 허용 사용자의 클릭을 받는다', async () => {
    const server = harness();
    await server.offer('npm test');
    await server.transport.handleInteraction(server.click('deny'));
    expect(server.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
    const dmShape = harness();
    await dmShape.offer('npm test');
    await dmShape.transport.handleInteraction(dmShape.click('deny', { guild_id: undefined, member: undefined, user: { id: OWNER } }));
    expect(dmShape.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
  });

  it('허용 목록의 다른 사용자도(멘션 대상 모두) 같은 채널에서 결정할 수 있다', async () => {
    const h = harness({ settings: { allowedUserIds: [OWNER, OTHER] } });
    await h.offer('npm test');
    await h.transport.handleInteraction(h.click('deny', { member: { user: { id: OTHER } } }));
    expect(h.decided).toEqual([{ approvalId: 'card-1', decision: 'deny' }]);
  });

  it('같은 채널에 허용 목록 밖 사람이 있어도 그 사람의 클릭은 무시되고, 카드 본문에는 비밀·전체 명령이 없다', async () => {
    const h = harness();
    await h.offer('curl -H "Authorization: Bearer abcSECRETtoken" https://example.com/x?token=zzz');
    await h.transport.handleInteraction(h.click('deny', { member: { user: { id: OTHER } } }));
    expect(h.decided).toEqual([]);
    expect(JSON.stringify(h.sentBody())).not.toMatch(/SECRET|Bearer|example\.com|token=zzz/);
  });
});

describe('REQ-4 감사와 비밀', () => {
  it('전송 계층의 감사 줄은 chat/remote-transport + 고정 낱말만이고 ID·토큰·본문이 없다', async () => {
    const h = harness();
    await h.offer('npm test');
    await h.transport.handleInteraction(h.click('deny', { member: { user: { id: OTHER } } }));
    await h.transport.handleInteraction(h.click('deny', { channel_id: OTHER_CHANNEL }));
    await h.transport.handleInteraction(h.click('deny', { application_id: 'APP-X' }));
    for (const record of h.transportAudits) {
      expect(Object.keys(record).sort()).toEqual(['action', 'at', 'kind', 'reason']);
      expect(record['kind']).toBe('chat');
      expect(record['action']).toBe('remote-transport');
      expect(['not-allowed', 'not-channel', 'stale', 'rate-limited', 'send-failed', 'channel-unavailable', 'bad-input']).toContain(record['reason']);
    }
    expect(JSON.stringify(h.transportAudits)).not.toMatch(new RegExp(`${CHANNEL}|${OTHER_CHANNEL}|${GUILD}|${OWNER}|${OTHER}`));
    expect(h.transportAudits.length).toBeGreaterThanOrEqual(3);
  });
});
