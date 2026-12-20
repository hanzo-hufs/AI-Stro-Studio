import { describe, expect, it, vi } from 'vitest';
import type { RemoteApprovalChallengePayload, RemoteApprovalSettings } from '../../../contracts/ipc-channels';
import { createUnifiedConfirmBroker, extractUserChoiceBlock } from '../../../src/main/remote-approval';
import { createDiscordRemote } from '../../../src/main/remote-approval/discord';
import { createDiscordTransport } from '../../../src/main/remote-approval/discord/transport';
import { createTotpSession } from '../../../src/main/remote-approval/totp-session';
import type { DiscordMessage } from '../../../src/main/remote-approval/discord/messages';

const channelId = '333333333333333333';
const owner = '111111111111111111';
const other = '222222222222222222';
const block = { title: 'Q-17 새 UI?', summary: '짧은 설명', options: Array.from({ length: 6 }, (_, i) => ({
  id: String(i), label: '선택 ' + (i + 1), value: 'Q-17: 원래 값 ' + (i + 1),
})) };
const marker = (value: unknown) => '<!-- USER-CHOICE: ' + JSON.stringify(value) + ' -->';
const settings = { enabled: true, allowedUserIds: [owner, other], autoRejectMinutes: 30, channelId, secondFactor: 'totp' } as const;

describe('Head USER-CHOICE 마커', () => {
  it('코드 펜스 밖의 단독 유효 블록만 읽는다', () => {
    const hidden = '~~~text\n' + marker(block) + '\n' + '\x60\x60\x60\n' + marker(block) + '\n~~~';
    expect(extractUserChoiceBlock(hidden)).toBeNull();
    expect(extractUserChoiceBlock(hidden + '\n' + marker(block))).toEqual(block);
    expect(extractUserChoiceBlock('본문 ' + marker(block))).toBeNull();
  });

  it('중복 ID, 빈 선택지, 비정상 요약과 악성 마커를 거부하고 BiDi를 정화한다', () => {
    expect(extractUserChoiceBlock(marker({ ...block, options: [block.options[0], block.options[0]] }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, options: [] }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, summary: { unsafe: true } }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, title: 'x-->y' }))).toBeNull();
    expect(extractUserChoiceBlock(marker({ ...block, title: 'Q-17 \u202E표시' }))?.title).toBe('Q-17 �표시');
  });
});

function harness(secondFactor: 'totp' | 'pc-code' = 'totp') {
  let nonce = 0;
  let id = 0;
  const clock = { now: 0 };
  const totpSession = createTotpSession({ now: () => clock.now });
  const sent: DiscordMessage[] = [];
  const edits: DiscordMessage[] = [];
  const response = vi.fn(async (_id: string, _token: string, _body: { type: number; data?: unknown }) => undefined);
  const challenge = vi.fn<(payload: RemoteApprovalChallengePayload) => void>();
  const verifyTotp = vi.fn((code: string) => code === '123456' ? 'accepted' as const : 'wrong' as const);
  const config: RemoteApprovalSettings = { ...settings, secondFactor };
  const transport = createDiscordTransport({
    core: { open: async () => ({ status: 'unavailable' }), decide: async () => 'invalid', requestCode: async () => ({ status: 'not-needed' }), onResolved: () => undefined },
    rest: {
      createMessage: async (channelId, body) => { sent.push(body); return { id: String(sent.length), channelId }; },
      editMessage: async (_channel, _id, body) => { edits.push(body); },
      respondInteraction: response,
    },
    settings: () => config,
    audit: () => undefined,
    now: () => clock.now,
    schedule: () => () => undefined,
    nonce: () => (++nonce).toString(16).padStart(12, '0'),
    applicationId: () => 'app',
    limits: { interaction: () => true, codeRequest: () => true, auditNoise: () => true },
    unified: { challenge, verifyTotp, totpSession },
    isTotpSessionActive: totpSession.isActive,
  });

  const click = (custom: string, user = owner, message = '1') => transport.handleInteraction({
    id: 'ix-' + ++id, token: 'interaction-token', type: 3, application_id: 'app', channel_id: channelId,
    member: { user: { id: user } }, message: { id: message }, data: { custom_id: custom },
  });
  const submit = (custom: string, code: string, answer?: string, user = owner) => transport.handleInteraction({
    id: 'ix-' + ++id, token: 'interaction-token', type: 5, application_id: 'app', channel_id: channelId,
    member: { user: { id: user } }, data: { custom_id: custom, components: [
      { component: { custom_id: 'code', value: code } }, ...(answer === undefined ? [] : [{ component: { custom_id: 'answer', value: answer } }]),
    ] },
  });
  const modal = () => response.mock.calls.findLast(([, , body]) => body.type === 9)?.[2].data as {
    custom_id: string; components: { component: { custom_id: string } }[];
  };
  return { transport, sent, edits, response, challenge, verifyTotp, click, submit, modal, clock };
}

describe('단일 채널 통합 컨펌', () => {
  it('게이트 OTP 인증을 다음 게이트와 자유 답변에 공유하고 만료 후 코드 입력을 되돌린다', async () => {
    const h = harness();
    const decide = vi.fn(async (_value: boolean) => true);
    const send = vi.fn(async (_value: string) => true);
    const gate = (key: string) => h.transport.offerUnified({ kind: 'gate', key, ruleId: 'G-19', summary: '검토', sessionId: 'head', submit: decide });
    await gate('first');
    await h.click(h.sent[0]!.components[0]!.components[0]!.custom_id);
    await h.submit(h.modal().custom_id, '123456');
    await gate('second');
    await h.click(h.sent[1]!.components[0]!.components[0]!.custom_id, owner, '2');
    expect(decide.mock.calls).toEqual([[true], [true]]);
    expect(h.response.mock.calls.at(-1)?.[2].type).toBe(6);
    await h.transport.offerUnified({ kind: 'choice', key: 'answer', sessionId: 'head', choice: block, submit: send });
    const free = h.sent[2]!.components[1]!.components[2]!.custom_id;
    await h.click(free, other, '3');
    expect(h.modal().components.map(field => field.component.custom_id)).toEqual(['answer', 'code']);
    await h.click(free, owner, '3');
    expect(h.modal().components.map(field => field.component.custom_id)).toEqual(['answer']);
    await h.submit(h.modal().custom_id, '', '세션 답변');
    expect(send).toHaveBeenCalledExactlyOnceWith('Q-17: 세션 답변');
    expect(h.verifyTotp).toHaveBeenCalledTimes(1);
    h.clock.now += 3_600_001;
    await gate('expired');
    await h.click(h.sent[3]!.components[0]!.components[0]!.custom_id, owner, '4');
    expect(h.response.mock.calls.at(-1)?.[2].type).toBe(9);
  });
  it('여섯 고정 선택지와 기타를 두 행으로 올리고 고정 값은 인증 없이 한 번만 전달한다', async () => {
    const h = harness();
    const send = vi.fn(async (_value: string) => true);
    await h.transport.offerUnified({ kind: 'choice', key: 'q', sessionId: 'head', choice: block, submit: send });
    const card = h.sent[0]!;
    expect(card.content.split('\n')[0]).toBe('💬 **[질문]** · Head');
    expect(card.allowed_mentions).toEqual({ parse: [], users: [owner, other] });
    expect(card.components.map(row => row.components.length)).toEqual([4, 3]);
    expect(JSON.stringify(card)).not.toContain('원래 값');
    const wanted = card.components[1]!.components[1]!.custom_id;
    await h.click(wanted, '999999999999999999');
    await Promise.all([h.click(wanted), h.click(wanted)]);
    expect(send).toHaveBeenCalledExactlyOnceWith('Q-17: 원래 값 6');
    expect(h.verifyTotp).not.toHaveBeenCalled();
  });

  it('기타 입력은 모달을 연 계정과 올바른 OTP를 요구하며 번호를 붙여 전달한다', async () => {
    const h = harness();
    const send = vi.fn(async (_value: string) => true);
    await h.transport.offerUnified({ kind: 'choice', key: 'q', sessionId: 'head', choice: block, submit: send });
    const button = h.sent[0]!.components[1]!.components[2]!.custom_id;
    await h.click(button);
    await h.submit(h.modal().custom_id, '123456', '자유 답변', other);
    expect(h.verifyTotp).not.toHaveBeenCalled();
    await h.submit(h.modal().custom_id, '000000', '자유 답변');
    expect(send).not.toHaveBeenCalled();
    expect(h.edits.at(-1)?.components).toHaveLength(2);
    await h.click(button);
    const id = h.modal().custom_id;
    await h.submit(id, '123456', '자유 답변');
    await h.submit(id, '123456', '자유 답변');
    expect(send).toHaveBeenCalledExactlyOnceWith('Q-17: 자유 답변');
    expect(JSON.stringify(h.edits)).not.toContain('자유 답변');
    expect(JSON.stringify(h.edits)).not.toContain('123456');
  });

  it('게이트의 PC 확인 코드는 앱 신호에만 보내고 확인 전에는 허용하지 않는다', async () => {
    const h = harness('pc-code');
    const decide = vi.fn(async (_value: boolean) => true);
    await h.transport.offerUnified({ kind: 'gate', key: 'g', ruleId: 'G-19', summary: '민감 확인', sessionId: 'head', submit: decide });
    expect(h.sent[0]?.content).toContain('🛡 **[게이트]** · G-19');
    await h.click(h.sent[0]!.components[0]!.components[0]!.custom_id);
    const { code } = h.challenge.mock.calls[0]![0];
    expect(code).toHaveLength(6);
    expect(JSON.stringify(h.response.mock.calls)).not.toContain(code);
    await h.submit(h.modal().custom_id, code!);
    expect(decide).toHaveBeenCalledExactlyOnceWith(true);
    expect(h.verifyTotp).not.toHaveBeenCalled();
  });

  it('배정을 앱에서 먼저 처리하면 버튼을 닫고 디스코드에서 다시 전달하지 않는다', async () => {
    const h = harness();
    const decide = vi.fn(async (_value: boolean) => true);
    await h.transport.offerUnified({ kind: 'dispatch', key: 'd', ai: 'codex', taskId: 'TASK-153', title: '통합 컨펌', submit: decide });
    expect(h.sent[0]?.content).toContain('📥 **[배정]** · TASK-153');
    expect(h.sent[0]?.content).toContain('통합 컨펌');
    h.transport.resolveUnified('d');
    await h.click(h.sent[0]!.components[0]!.components[0]!.custom_id);
    expect(decide).not.toHaveBeenCalled();
    expect(h.edits[0]).toMatchObject({ components: [], content: expect.stringContaining('앱에서 처리되었습니다') });
  });

  it('모델 전환과 배정 보류는 고정 버튼으로 전달한다', async () => {
    const h = harness();
    const decide = vi.fn(async (_value: boolean) => true);
    await h.transport.offerUnified({ kind: 'model-switch', key: 'm', summary: '모델 전환', submit: decide });
    await h.click(h.sent[0]!.components[0]!.components[0]!.custom_id);
    await h.transport.offerUnified({ kind: 'dispatch', key: 'd', ai: 'codex', taskId: 'TASK-153', submit: decide });
    await h.click(h.sent[1]!.components[0]!.components[1]!.custom_id, owner, '2');
    expect(decide.mock.calls).toEqual([[true], [false]]);
    expect(h.verifyTotp).not.toHaveBeenCalled();
  });
});

it('브로커는 만료, OTP 5회 잠금, 앱 선처리 뒤 같은 키를 다시 열지 않는다', async () => {
  const now = { value: 1 };
  const close = vi.fn();
  const broker = createUnifiedConfirmBroker({
    settings: () => settings, now: () => now.value, schedule: () => () => undefined,
    verifyTotp: () => 'wrong', onClose: close,
  });
  const submit = vi.fn(async () => true);
  const gate = { kind: 'gate', key: 'g', ruleId: 'G-19', summary: '', submit } as const;
  expect(broker.open(gate)).toBe('totp');
  for (let i = 0; i < 4; i++) expect(await broker.decide('g', owner, { action: 'allow' }, '000000')).toBe('wrong-code');
  expect(await broker.decide('g', owner, { action: 'allow' }, '000000')).toBe('locked');
  expect(broker.open(gate)).toBeNull();
  const expiring = { ...gate, key: 'e', expiresInMs: 10 };
  expect(broker.open(expiring)).toBe('totp');
  now.value += 11;
  expect(await broker.decide('e', owner, { action: 'deny' })).toBe('closed');
  expect(close).toHaveBeenCalledWith('e', 'expired');
  expect(submit).not.toHaveBeenCalled();
});

it('봇 토큰 미설정 시 연결 상태와 채널만 푸시한다', () => {
  const onStatus = vi.fn();
  const discord = createDiscordRemote({
    token: null, settings: () => settings, now: () => 0, onStatus,
    core: { open: async () => ({ status: 'unavailable' }), decide: async () => 'invalid', requestCode: async () => ({ status: 'not-needed' }), onResolved: () => undefined },
    audit: () => undefined, onError: () => undefined,
  });
  discord.sync();
  discord.sync();
  expect(onStatus).toHaveBeenCalledExactlyOnceWith({ state: 'disabled', channelId, hasToken: false, updatedAt: '1970-01-01T00:00:00.000Z' });
});
