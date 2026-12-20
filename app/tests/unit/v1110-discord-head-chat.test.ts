import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import type { RemoteApprovalSettings } from '../../contracts/ipc-channels';
import type { NormalizedChatEvent } from '../../contracts/protocol-engine';
import { createHeadChatBridge, HEAD_CHAT_BUSY_MESSAGE, HEAD_CHAT_DISCORD_BUSY_MESSAGE, HEAD_CHAT_PC_BUSY_MESSAGE, HEAD_CHAT_TRUNCATION } from '../../src/main/remote-approval/discord/head-chat-bridge';
import { createDiscordRemote, type FetchLike, type WsEvent } from '../../src/main/remote-approval/discord';
import { createAppServices } from '../../src/main/ipc/app-services';
import { ChatService, type ChatServiceDeps } from '../../src/main/chat';
import { DiscordHeadChatSettings } from '../../src/renderer/components/settings/DiscordHeadChatSettings';

const hooks = vi.hoisted(() => ({
  askHead: undefined as ((text: string) => Promise<string>) | undefined,
  push: undefined as ChatServiceDeps['push'] | undefined,
}));
vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/chat', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/main/chat')>();
  return { ...original, ChatService: class extends original.ChatService {
    constructor(deps: ChatServiceDeps) {
      super(deps);
      hooks.push = deps.push;
    }
  } };
});
vi.mock('../../src/main/remote-approval/discord', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/main/remote-approval/discord')>();
  return { ...original, takeDiscordBotToken: () => null, createDiscordRemote: (options: Parameters<typeof original.createDiscordRemote>[0]) => {
    if (options.headChat) hooks.askHead = options.headChat.askHead;
    return original.createDiscordRemote(options);
  } };
});

const user = '111111111111111111';
const channel = '222222222222222222';
const other = '333333333333333333';
const bot = '444444444444444444';
const message = {
  id: '555555555555555555', channel_id: channel, guild_id: other, author: { id: user }, content: '  안녕\u0000하세요  ',
};

function setup(overrides: Partial<RemoteApprovalSettings> = {}, stopped = false) {
  let settings: RemoteApprovalSettings = { enabled: true, chatBridgeEnabled: true, allowedUserIds: [user], channelId: channel, autoRejectMinutes: 5, ...overrides };
  let time = 0;
  let away = false;
  const askHead = vi.fn(async (_text: string) => '응답');
  const createMessage = vi.fn(async (channelId: string, _body: { content?: string }) => ({ id: message.id, channelId }));
  const audit = vi.fn();
  const onError = vi.fn();
  const receive = createHeadChatBridge({ settings: () => settings, botUserId: () => bot, isEstopActive: () => stopped,
    isAwayActive: () => away, askHead, rest: { createMessage }, now: () => time, audit, onError });
  return { receive, askHead, createMessage, audit, onError, advance: (ms: number) => { time += ms; },
    setAway: (value: boolean) => { away = value; },
    setSettings: (patch: Partial<RemoteApprovalSettings>) => { settings = { ...settings, ...patch }; } };
}

describe('Discord Head 대화', () => {
  it('게이트웨이에서 서버 메시지를 전달하고 인텐트 거부 시 승인 연결을 복구한다', async () => {
    const settings: RemoteApprovalSettings = { enabled: true, chatBridgeEnabled: true, allowedUserIds: [user], channelId: channel, autoRejectMinutes: 5 };
    const askHead = vi.fn(async () => '응답');
    const listeners = new Map<string, (event: WsEvent) => void>();
    const removeEventListener = vi.fn((type: string, listener: (event: WsEvent) => void) => {
      if (listeners.get(type) === listener) listeners.delete(type);
    });
    const send = vi.fn();
    const fetch: FetchLike = async url => ({
      ok: true, status: 200, headers: { get: () => null },
      text: async () => JSON.stringify(url.endsWith('/gateway/bot') ? { url: 'wss://gateway.discord.gg' } : { id: message.id, channel_id: channel }),
    });
    const remote = createDiscordRemote({
      token: 'synthetic.discord.bot.token', settings: () => settings,
      core: { open: vi.fn(), decide: vi.fn(), requestCode: vi.fn(), onResolved: vi.fn() },
      fetch, audit: vi.fn(), onError: vi.fn(), random: () => 1,
      createWebSocket: () => ({ send, close: vi.fn(), removeEventListener, addEventListener: (type, fn) => { listeners.set(type, fn); } }),
      headChat: { askHead, audit: vi.fn(), isEstopActive: () => false },
    });
    const frame = (data: unknown) => listeners.get('message')?.({ data: JSON.stringify(data) });
    try {
      remote.sync();
      await vi.waitFor(() => expect(listeners.has('message')).toBe(true));
      frame({ op: 10, d: { heartbeat_interval: 40_000 } });
      expect(JSON.parse(send.mock.calls[0]![0]).d.intents).toBe((1 << 9) | (1 << 15));
      frame({ op: 0, s: 1, t: 'READY', d: { session_id: 'chat', user: { id: bot } } });
      frame({ op: 0, s: 2, t: 'MESSAGE_CREATE', d: message });
      await vi.waitFor(() => expect(askHead).toHaveBeenCalledExactlyOnceWith('안녕하세요'));
      listeners.get('close')?.({ code: 4014 });
      expect(remote.gatewayState()).toBe('reconnecting');
      expect(listeners.size).toBe(0);
      expect(removeEventListener).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(listeners.has('message')).toBe(true), { timeout: 3_000 });
      frame({ op: 10, d: { heartbeat_interval: 40_000 } });
      expect(JSON.parse(send.mock.calls[1]![0]).d.intents).toBe(0);
    } finally {
      remote.dispose();
    }
  });

  it('허용된 메시지를 정리하고 중복 없이 전달해 같은 채널에 회신한다', async () => {
    const s = setup({ chatChannelId: channel, channelId: other });
    await s.receive(message);
    await s.receive(message);
    await s.receive({ ...message, channel_id: other });
    expect(s.askHead).toHaveBeenCalledExactlyOnceWith('안녕하세요');
    expect(s.createMessage).toHaveBeenCalledExactlyOnceWith(channel, { content: '응답', allowed_mentions: { parse: [] } });
    expect(s.audit.mock.calls.map(([record]) => record.action)).toEqual(['discord-chat-in', 'discord-chat-out']);
    expect(JSON.stringify(s.audit.mock.calls)).not.toContain('안녕하세요');
  });

  it.each([
    { author: { id: other } }, { channel_id: other }, { author: { id: user, bot: true } },
    { webhook_id: other }, { author: { id: bot } }, { guild_id: undefined }, { content: '/otp 123456' },
    { type: 7 }, { content: '123456' }, { content: ' \u0000 ' },
  ])('대화 입력 경계를 검사한다 (%j)', async patch => {
    const s = setup({ allowedUserIds: [user, bot] });
    await s.receive({ ...message, ...patch });
    expect(s.askHead).not.toHaveBeenCalled();
    expect(s.createMessage).not.toHaveBeenCalled();
    if (patch.author?.id === other) expect(s.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'discord-chat-rejected', reason: 'unauthorized' }));
  });

  it.each([{ enabled: false }, { chatBridgeEnabled: false }, { chatChannelId: 'bad' }])('비활성 설정을 차단한다 (%j)', async patch => {
    const s = setup(patch);
    await s.receive(message);
    expect(s.askHead).not.toHaveBeenCalled();
    expect(s.createMessage).not.toHaveBeenCalled();
  });

  it('긴급 정지 중에는 Head 호출과 회신을 모두 억제한다', async () => {
    const s = setup({}, true);
    await s.receive(message);
    await s.receive(message);
    expect(s.askHead).not.toHaveBeenCalled();
    expect(s.createMessage).not.toHaveBeenCalled();
  });

  it('응답 전체를 마스킹하고 이모지를 보존하며 1,900자 이하로 분할한다', async () => {
    const s = setup();
    const key = 'xai-fakeKey123456789000000';
    const answer = '가'.repeat(1899) + '🙂' + key + '나'.repeat(2600);
    s.askHead.mockResolvedValue(answer);
    await s.receive({ ...message, content: '가'.repeat(4500) });
    expect(s.askHead).toHaveBeenCalledExactlyOnceWith('가'.repeat(4000));
    const chunks = s.createMessage.mock.calls.map(([, body]) => body.content ?? '');
    expect(chunks).toHaveLength(3);
    expect(chunks.every(chunk => chunk.length <= 1900)).toBe(true);
    expect(chunks[0]).toHaveLength(1899);
    expect(chunks.join('')).toBe(answer.replace(key, '***REDACTED***'));
  });

  it('일반 메시지와 답글 유형을 허용하고 빈 채팅 채널은 기본 채널로 대체한다', async () => {
    const s = setup({ chatChannelId: '  ' });
    await s.receive({ ...message, type: 0 });
    await s.receive({ ...message, id: other, type: 19 });
    expect(s.askHead).toHaveBeenCalledTimes(2);
  });

  it('사용자당 분당 10건과 채널 안내 30초 제한을 적용한다', async () => {
    const s = setup();
    const incoming = (n: number) => s.receive({ ...message, id: String(100_000_000_000_000_000n + BigInt(n)) });
    for (let i = 0; i < 12; i += 1) await incoming(i);
    expect(s.askHead).toHaveBeenCalledTimes(10);
    expect(s.createMessage.mock.calls.filter(([, body]) => body.content === HEAD_CHAT_BUSY_MESSAGE)).toHaveLength(1);
    s.advance(30_000);
    await incoming(12);
    expect(s.askHead).toHaveBeenCalledTimes(10);
    expect(s.createMessage.mock.calls.filter(([, body]) => body.content === HEAD_CHAT_BUSY_MESSAGE)).toHaveLength(2);
    s.advance(30_000);
    await incoming(13);
    expect(s.askHead).toHaveBeenCalledTimes(11);
  });

  it('Head 처리 중 중복 호출을 막고 거절 안내를 한 번 보낸다', async () => {
    const s = setup();
    let complete!: (answer: string) => void;
    s.askHead.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const pending = s.receive(message);
    await s.receive({ ...message, id: other });
    await s.receive({ ...message, id: bot });
    expect(s.askHead).toHaveBeenCalledOnce();
    expect(s.createMessage).toHaveBeenCalledExactlyOnceWith(channel, expect.objectContaining({ content: HEAD_CHAT_DISCORD_BUSY_MESSAGE }));
    complete('응답');
    await pending;
  });

  it('자리비움 전용 설정은 자리비움 중에만 Discord 메시지를 전달한다', async () => {
    const s = setup({ chatBridgeAwayOnly: true });
    await s.receive(message);
    expect(s.askHead).not.toHaveBeenCalled();
    expect(s.createMessage).not.toHaveBeenCalled();
    s.setAway(true);
    await s.receive({ ...message, id: other });
    expect(s.askHead).toHaveBeenCalledOnce();
    expect(s.createMessage).toHaveBeenCalledOnce();
  });

  it('PC 무전기 잠금 안내도 30초당 한 번만 보낸다', async () => {
    const s = setup();
    s.askHead.mockResolvedValue(HEAD_CHAT_PC_BUSY_MESSAGE);
    await s.receive(message);
    await s.receive({ ...message, id: other });
    expect(s.createMessage).toHaveBeenCalledExactlyOnceWith(channel, expect.objectContaining({ content: HEAD_CHAT_PC_BUSY_MESSAGE }));
    s.advance(30_000);
    await s.receive({ ...message, id: bot });
    expect(s.createMessage).toHaveBeenCalledTimes(2);
  });

  it('자리비움 전용 토글을 표시하고 실시간 대화가 꺼지면 비활성화한다', () => {
    const settings: RemoteApprovalSettings = { enabled: true, allowedUserIds: [user], channelId: channel,
      autoRejectMinutes: 5, chatBridgeEnabled: false, chatBridgeAwayOnly: true };
    const html = renderToStaticMarkup(createElement(DiscordHeadChatSettings, { settings, save: vi.fn() }));
    expect(html).toMatch(/<input[^>]*-away[^>]*disabled=""[^>]*checked=""[^>]*\/>자리비움 중에만 디스코드 대화 허용/);
    expect(html).toContain('무전기 잠금');
  });

  it('메인 IPC와 Discord가 서로의 Head 발화를 차단하고 턴 종료 즉시 잠금을 해제한다', async () => {
    const root = await mkdtemp(join(os.tmpdir(), 'aistro-head-lock-'));
    const home = vi.spyOn(os, 'homedir').mockReturnValue(join(root, 'home'));
    try {
      const dirPath = join(root, 'workspace');
      await mkdir(dirPath);
      const services = await createAppServices({
        userDataDir: join(root, 'profile'), resourcesPath: root, push: vi.fn(), trashItem: async () => undefined,
        pickDirectory: async () => ({ canceled: true, dirPath: null }),
        openExternalUrl: async () => undefined, openPath: async () => '',
        getPreviewHost: () => ({ show: vi.fn(), setBounds: vi.fn(), close: vi.fn(), activeViewCount: () => 0 }),
      });
      try {
        const { invoke } = services.handlers;
        const created = await invoke['project:create']({
          mode: 'open', name: 'workspace', dirPath, kitVersion: '1.0.0', initGit: false,
          topic: '검증', orgPreset: 'A', roles: [{ rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
          plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled' },
        });
        expect(created.ok, created.error ?? '').toBe(true);
        const projectId = created.project!.id;
        const sessionId = 'head-session';
        const identity = { projectId, roleKey: 'role-0', rank: 'Head', cli: 'codex' } as const;
        vi.spyOn(ChatService.prototype, 'sessionIdentity').mockReturnValue(identity);
        vi.spyOn(ChatService.prototype, 'roleRuntime').mockReturnValue({
          ...identity, sessionId, state: 'IDLE_PROMPT', selection: null, actingSessionKey: null,
          originalCli: null, originalSelection: null,
        });
        const send = vi.spyOn(ChatService.prototype, 'send').mockResolvedValue({ accepted: true, turnId: 'turn' });
        const appRequest = { sessionId, parts: [{ type: 'text', text: 'PC' }] } as const;
        const eventBase = { sessionId, seq: 1, at: new Date().toISOString() };
        const finish = (event: NormalizedChatEvent) => hooks.push!('chat:event', { sessionId, events: [event] });

        const discordTurn = hooks.askHead!('Discord');
        expect(await invoke['chat:send'](appRequest)).toMatchObject({
          accepted: false, error: '디스코드 무전기 대화 진행 중입니다. 응답 완료 후 입력해 주세요.',
        });
        expect(await hooks.askHead!('Discord 동시 입력')).toBe(HEAD_CHAT_DISCORD_BUSY_MESSAGE);
        expect(send).toHaveBeenCalledTimes(1);
        finish({ ...eventBase, type: 'turn.completed', turnId: 'turn', stopReason: 'end_turn', usage: null });
        expect(await invoke['chat:send'](appRequest)).toMatchObject({ accepted: true });
        expect(await discordTurn).toBe('Head가 텍스트 응답을 남기지 않았습니다.');
        expect(await hooks.askHead!('Discord 재시도')).toBe(HEAD_CHAT_PC_BUSY_MESSAGE);
        expect(send).toHaveBeenCalledTimes(2);
        finish({ ...eventBase, type: 'turn.error', turnId: 'turn',
          code: 'provider', message: '검증용 오류', retryable: false, gateRule: null });
        const nextDiscordTurn = hooks.askHead!('Discord 재시도');
        expect(send).toHaveBeenCalledTimes(3);
        finish({ ...eventBase, type: 'session.exited', reason: 'user-closed', exitCode: 0, signal: null });
        expect(await nextDiscordTurn).toBe('Head 세션이 종료되었습니다.');
      } finally { await services.dispose(); }
    } finally {
      home.mockRestore();
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('외부 링크를 제거하고 회신을 말줄임을 포함한 최대 6청크로 제한한다', async () => {
    const s = setup();
    s.askHead.mockResolvedValue('참고 https://example.invalid/hello ' + '가'.repeat(13_000));
    await s.receive(message);
    const chunks = s.createMessage.mock.calls.map(([, body]) => body.content ?? '');
    expect(chunks).toHaveLength(6);
    expect(chunks.every(chunk => chunk.length <= 1_900)).toBe(true);
    expect(chunks.join('')).not.toContain('example.invalid');
    expect(chunks.at(-1)?.endsWith(HEAD_CHAT_TRUNCATION)).toBe(true);
  });

  it('응답 대기 중 계정이 철회되면 전송을 취소한다', async () => {
    const s = setup();
    s.askHead.mockImplementationOnce(async () => {
      s.setSettings({ allowedUserIds: [] });
      return '응답';
    });
    await s.receive(message);
    expect(s.createMessage).not.toHaveBeenCalled();
  });

  it('전송 실패를 메타데이터로 기록한다', async () => {
    const s = setup();
    s.createMessage.mockRejectedValueOnce(new Error('본문'));
    await s.receive(message);
    expect(s.onError).toHaveBeenCalledOnce();
    expect(s.audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'discord-chat-out', reason: 'failed' }));
  });

  it('WT-05: 자리비움 전용 모드에서 허용 계정의 메시지가 거절되면 away-only 감사를 기록한다', async () => {
    const s = setup({ chatBridgeAwayOnly: true });
    await s.receive(message);
    expect(s.askHead).not.toHaveBeenCalled();
    expect(s.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'discord-chat-rejected', reason: 'away-only' }));
  });

  it('DEC-543: relayProgress는 자리비움 ON일 때만 비밀 마스킹·링크 제거·최대 3청크로 전송한다', async () => {
    const s = setup();
    const secret = 'xai-fakeKey123456789000000';
    await s.receive.relayProgress(`[진행 현황]\n작업 완료 https://evil.example/a ${secret}`);
    expect(s.createMessage).not.toHaveBeenCalled();

    s.setAway(true);
    await s.receive.relayProgress(`[진행 현황]\n작업 완료 https://evil.example/a ${secret} ` + '가'.repeat(6_000));
    expect(s.createMessage.mock.calls.length).toBeGreaterThan(0);
    expect(s.createMessage.mock.calls.length).toBeLessThanOrEqual(3);
    const joined = s.createMessage.mock.calls.map(([, body]) => body.content ?? '').join('');
    expect(joined).not.toContain(secret);
    expect(joined).not.toContain('evil.example');
    expect(s.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'discord-progress-out', reason: 'sent' }));

    const stopped = setup({}, true);
    stopped.setAway(true);
    await stopped.receive.relayProgress('[진행 현황]\n중단됨');
    expect(stopped.createMessage).not.toHaveBeenCalled();
  });

  it('WT-01·WT-02·WT-03·WT-04: E-STOP 해제, 지연 turnId 방어, 멘션 잠금, interrupt/스테일 잠금 회수를 보장한다', async () => {
    const root = await mkdtemp(join(os.tmpdir(), 'aistro-head-wt-'));
    const home = vi.spyOn(os, 'homedir').mockReturnValue(join(root, 'home'));
    try {
      const dirPath = join(root, 'workspace');
      await mkdir(dirPath);
      const services = await createAppServices({
        userDataDir: join(root, 'profile'), resourcesPath: root, push: vi.fn(), trashItem: async () => undefined,
        pickDirectory: async () => ({ canceled: true, dirPath: null }),
        openExternalUrl: async () => undefined, openPath: async () => '',
        getPreviewHost: () => ({ show: vi.fn(), setBounds: vi.fn(), close: vi.fn(), activeViewCount: () => 0 }),
      });
      try {
        const { invoke, send } = services.handlers;
        const created = await invoke['project:create']({
          mode: 'open', name: 'workspace', dirPath, kitVersion: '1.0.0', initGit: false,
          topic: '검증', orgPreset: 'A', roles: [{ rank: 'Head', dept: '지휘', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }],
          plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'disabled' },
        });
        expect(created.ok, created.error ?? '').toBe(true);
        const projectId = created.project!.id;
        const sessionId = 'head-wt-session';
        const identity = { projectId, roleKey: 'role-0', rank: 'Head', cli: 'codex' } as const;
        vi.spyOn(ChatService.prototype, 'sessionIdentity').mockReturnValue(identity);
        vi.spyOn(ChatService.prototype, 'roleRuntime').mockReturnValue({
          ...identity, sessionId, state: 'IDLE_PROMPT', selection: null, actingSessionKey: null,
          originalCli: null, originalSelection: null,
        });
        vi.spyOn(ChatService.prototype, 'dispatchRoleState').mockReturnValue({
          sessionId, state: 'IDLE_PROMPT', approvalCount: 0, acting: false, ready: true, sending: false,
        });
        vi.spyOn(ChatService.prototype, 'interrupt').mockResolvedValue({ interrupted: true });
        vi.spyOn(ChatService.prototype, 'sendUserMention').mockResolvedValue({ queued: false, error: null });
        const sendSpy = vi.spyOn(ChatService.prototype, 'send')
          .mockResolvedValueOnce({ accepted: true, turnId: 'turn-1' })
          .mockResolvedValueOnce({ accepted: true, turnId: 'turn-2' })
          .mockResolvedValueOnce({ accepted: true, turnId: 'turn-3' });
        const eventBase = { sessionId, seq: 1, at: new Date().toISOString() };
        const emit = (event: NormalizedChatEvent) => hooks.push!('chat:event', { sessionId, events: [event] });

        // WT-01 + WT-03: Discord 대화 중 Head 멘션 차단, E-STOP 시 즉시 해제
        const discordTurn = hooks.askHead!('질문1');
        expect(await invoke['chat:send-mention']({ projectId, targetRoleKey: 'role-0', text: '멘션' }))
          .toMatchObject({ ok: false, verdict: 'held', reason: 'discord-chat-busy' });
        send['chain:estop']({ active: true });
        expect(await discordTurn).toBe('긴급 정지로 대화가 중단되었습니다.');
        send['chain:estop']({ active: false });

        // WT-02: 이전 turnId 지연 완료가 현재 turn-2 잠금을 해제하지 않음
        expect(await invoke['chat:send']({ sessionId, parts: [{ type: 'text', text: '앱 입력' }] }))
          .toMatchObject({ accepted: true, turnId: 'turn-2' });
        emit({ ...eventBase, type: 'turn.completed', turnId: 'turn-1', stopReason: 'end_turn', usage: null });
        expect(await hooks.askHead!('지연 이벤트 직후')).toBe(HEAD_CHAT_PC_BUSY_MESSAGE);

        // WT-04: chat:interrupt 호출 시 잠금 즉시 정리
        await invoke['chat:interrupt']({ sessionId });
        const afterInterrupt = hooks.askHead!('인터럽트 후');
        expect(sendSpy).toHaveBeenCalledTimes(3);
        emit({ ...eventBase, type: 'turn.completed', turnId: 'turn-3', stopReason: 'end_turn', usage: null });
        expect(await afterInterrupt).toBe('Head가 텍스트 응답을 남기지 않았습니다.');

        // WT-03: Head 멘션 즉시 전달 시 'app' 잠금 예약 → turn.started / turn.completed로 해제
        expect(await invoke['chat:send-mention']({ projectId, targetRoleKey: 'role-0', text: '멘션2' }))
          .toMatchObject({ ok: true, verdict: 'delivered', queued: false });
        emit({ ...eventBase, type: 'turn.started', turnId: 'turn-mention', origin: 'user' });
        expect(await hooks.askHead!('멘션 직후')).toBe(HEAD_CHAT_PC_BUSY_MESSAGE);
        emit({ ...eventBase, type: 'turn.completed', turnId: 'turn-mention', stopReason: 'end_turn', usage: null });
      } finally { await services.dispose(); }
    } finally {
      home.mockRestore();
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  });
});
