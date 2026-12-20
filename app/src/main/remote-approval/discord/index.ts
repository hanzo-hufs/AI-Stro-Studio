/**
 * TASK-119: 디스코드 원격 승인 전송(임시 장치, DEC-133·DEC-139·DEC-147·DEC-149) 조립.
 * 새 의존성 없이 Node 내장 `fetch`(REST)와 `WebSocket`(게이트웨이)만 쓴다. 전달만 하고, 승인자 확인·코드 검증·만료·잠금은 코어(`../service`)의 몫이다.
 *
 * 토큰: 환경 변수 `AISTRO_DISCORD_BOT_TOKEN`에서 앱 시작 때 **한 번** 읽고 환경에서 지운다(자식 프로세스인 AI CLI가 물려받지 못하게).
 * 변수가 없거나 모양이 이상하면 이 모듈은 아무것도 하지 않는다(연결·타이머·요청 0). 토큰은 파일·감사·화면·오류 메시지·로그에 쓰지 않는다.
 *
 * 제거 방법: 이 폴더와 `tests/unit/remote-approval/discord/`를 지우고 `ipc/app-services.ts`에서 `TASK-119` 표시가 붙은 줄을 지운다.
 */
import { randomBytes } from 'node:crypto';
import type { RemoteApprovalSettings, RemoteApprovalStatusPayload } from '../../../../contracts/ipc-channels';
import type { UnifiedItem } from '../unified-confirm';
import type { NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import { createDiscordGateway, type GatewayState, type WsEvent, type WsLike } from './gateway';
import { isSnowflake, NOTICE } from './messages';
import { createTransportLimits } from './rate-limit';
import { createDiscordRest, maskSecrets, type FetchLike } from './rest';
import { createDiscordTransport, type OfferInput, type OfferResult, type TransportAuditRecord, type TransportCore, type TransportDeps } from './transport';
import { createWebTaintTracker } from './web-taint';
import { createHeadChatBridge, headChatChannel, type HeadChatAuditRecord } from './head-chat-bridge';

export const DISCORD_TOKEN_ENV = 'AISTRO_DISCORD_BOT_TOKEN';
const TOKEN_SHAPE = /^[A-Za-z0-9._-]{20,200}$/;
/** 재연결 중 상태가 이 시간을 넘기면 대기 요청을 닫는다. */
const RECONNECT_GRACE_MS = 120_000;

/** 토큰을 읽고 환경 객체에서 지운다(윈도우처럼 대소문자를 가리지 않는 이름도). 모양이 이상하면 null이지만 그래도 지운다. */
export function takeDiscordBotToken(env: Record<string, string | undefined>): string | null {
  const raw = env[DISCORD_TOKEN_ENV];
  for (const key of Object.keys(env)) if (key.toUpperCase() === DISCORD_TOKEN_ENV) delete env[key];
  delete env[DISCORD_TOKEN_ENV];
  if (typeof raw !== 'string') return null;
  const token = raw.trim();
  return TOKEN_SHAPE.test(token) ? token : null;
}

export type { GatewayState, OfferInput, TransportAuditRecord, TransportCore, WsEvent, WsLike, FetchLike };

export interface DiscordRemoteOptions {
  readonly headChat?: {
    readonly askHead: (text: string) => Promise<string>;
    readonly isAwayActive?: () => boolean;
    readonly isEstopActive: () => boolean;
    readonly audit: (record: HeadChatAuditRecord) => void;
  };
  readonly unified?: NonNullable<TransportDeps['unified']>;
  readonly isTotpSessionActive?: (userId: string) => boolean;
  readonly onStatus?: (payload: RemoteApprovalStatusPayload) => void;
  readonly token: string | null;
  readonly core: TransportCore;
  readonly settings: () => RemoteApprovalSettings | undefined;
  readonly audit: (record: TransportAuditRecord) => void;
  readonly onError: (scope: string, error: unknown) => void;
  readonly fetch?: FetchLike;
  readonly createWebSocket?: (url: string) => WsLike;
  readonly setTimer?: (fn: () => void, ms: number) => () => void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly intents?: number;
}

export type DiscordOfferResult = OfferResult | 'inactive' | 'disconnected';

export interface DiscordRemote {
  offerUnified(item: UnifiedItem): Promise<DiscordOfferResult>;
  resolveUnified(key: string): void;
  readonly active: boolean;
  /**
   * 설정(켜짐·허용 계정)에 맞춰 게이트웨이를 켜거나 끈다. 설정이 바뀔 때마다 부른다.
   * 치명 종료(fatal) 상태는 `retryFatal`일 때만 다시 시작한다(사용자가 설정을 저장했을 때: 봇 설정·인텐트를 고친 뒤). 토큰 거부(401)는 환경 변수를 고치고 앱을 다시 켜야 풀린다.
   */
  sync(options?: { readonly retryFatal?: boolean }): void;
  offerApproval(input: OfferInput): Promise<DiscordOfferResult>;
  noteChallenge(payload: { readonly approvalId: string; readonly state: string; readonly attemptsLeft: number }): void;
  noteResolved(sessionId: string, approvalId: string, origin: string): void;
  noteTurnEnded(sessionId: string): void;
  noteSessionEnded(sessionId: string): void;
  /**
   * 채팅 이벤트를 먼저 보여 준다(웹 결과가 들어온 턴 추적용). 채팅 서비스의 오염 턴 정보는 비공개라 같은 규칙으로 따로 추적한다.
   * `cliOf`는 필요할 때만 불린다.
   */
  observeEvent(sessionId: string, event: NormalizedChatEvent, cliOf: () => string | null): void;
  gatewayState(): GatewayState | 'disabled';
  dispose(): void;
}

const INACTIVE: DiscordRemote = Object.freeze({
  offerUnified: async () => 'inactive' as const,
  resolveUnified: () => undefined,
  active: false,
  sync: () => undefined,
  offerApproval: async () => 'inactive' as const,
  noteChallenge: () => undefined,
  noteResolved: () => undefined,
  noteTurnEnded: () => undefined,
  noteSessionEnded: () => undefined,
  observeEvent: () => undefined,
  gatewayState: () => 'disabled' as const,
  dispose: () => undefined,
});

export function createDiscordRemote(options: DiscordRemoteOptions): DiscordRemote {
  const { token } = options;
  const now = options.now ?? (() => Date.now());
  const hasToken = token !== null && TOKEN_SHAPE.test(token);
  let lastStatus: string | undefined;
  const notifyStatus = (wire: GatewayState) => {
    const configured = options.settings()?.channelId;
    const channelId = isSnowflake(configured) ? configured : null;
    const state = wire === 'idle' || wire === 'stopped' ? 'disabled' : wire === 'ready' ? 'connected' : wire;
    const key = JSON.stringify([state, channelId]);
    if (key === lastStatus) return;
    lastStatus = key;
    try { options.onStatus?.({ state, channelId, hasToken, updatedAt: new Date(now()).toISOString() }); } catch { /* 상태 표시는 연결을 막지 않는다. */ }
  };
  if (token === null || !hasToken) return { ...INACTIVE, sync: () => notifyStatus('stopped') };
  const setTimer = options.setTimer ?? ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return () => clearTimeout(timer); });
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const createWebSocket = options.createWebSocket ?? ((url: string) => new globalThis.WebSocket(url) as unknown as WsLike);
  const report = (scope: string, error: unknown): void => {
    const message = maskSecrets(error instanceof Error ? error.message : String(error), token);
    try { options.onError(scope, new Error(message)); } catch { /* 보고 실패는 무시 */ }
  };

  let reconnectWatch: (() => void) | null = null;
  const rest = createDiscordRest({ token, fetch: fetchImpl, sleep: options.sleep ?? ((ms) => new Promise<void>((resolve) => { setTimer(resolve, ms); })) });
  let chatIntentsEnabled = false;
  let chatIntentsDenied = false;
  let restartingForChat = false;
  const bridge = options.headChat && createHeadChatBridge({
    ...options.headChat, settings: () => disposed ? undefined : options.settings(),
    rest, now, botUserId: () => gateway.botUserId(),
    maskTransportToken: text => maskSecrets(text, token),
    onError: () => report('remote.discord.chat', new Error('Discord 대화 처리 실패')),
  });
  const gateway = createDiscordGateway({
    token,
    getUrl: () => rest.getGatewayUrl(),
    createWebSocket,
    setTimer,
    random: options.random ?? Math.random,
    ...(options.intents === undefined ? {} : { intents: options.intents }),
    onInteraction: (payload) => { void transport.handleInteraction(payload).catch((error: unknown) => { report('remote.discord.interaction', error); }); },
    headChatEnabled: () => chatIntentsEnabled && !chatIntentsDenied,
    onChatIntentsDenied: () => {
      if (!chatIntentsEnabled || chatIntentsDenied) return false;
      chatIntentsDenied = true;
      report('remote.discord.chat', new Error('Discord 봇의 Message Content Intent를 켜세요.'));
      return true;
    },
    onMessage: (payload) => {
      if (!chatIntentsEnabled || chatIntentsDenied || bridge === undefined) return;
      void bridge(payload).catch(() => report('remote.discord.chat', new Error('Discord 대화 처리 실패')));
    },
    // 연결을 못 만들 때: 첫 실패와 이후 10번째마다만 보고한다(PC가 오프라인일 때 오류 기록이 부풀지 않게). 오류 문구는 가려서 보고한다.
    onConnectError: (error, consecutive) => {
      const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
      if (status === 401) return; // 토큰 거부는 치명 상태 보고가 따로 나간다(두 번 보고하지 않는다)
      if (consecutive === 1 || consecutive % 10 === 0) report('remote.discord.connect', error);
    },
    onState: (state) => {
      notifyStatus(state);
      // 연결이 완전히 끊기면(치명·중지) 더는 버튼을 받을 수 없으므로 대기 요청을 닫고 앱 카드가 자동 거절되지 않게 코어에 알린다.
      // 재연결이 2분을 넘게 이어져도(PC가 오프라인 등) 같게 정리한다 — 짧은 끊김은 재개되면 그대로 이어진다.
      if (state === 'reconnecting') {
        reconnectWatch ??= setTimer(() => { reconnectWatch = null; transport.closeAll(NOTICE.disconnected); }, RECONNECT_GRACE_MS);
      } else if (reconnectWatch !== null) { reconnectWatch(); reconnectWatch = null; }
      if (state === 'fatal' || (state === 'stopped' && !restartingForChat)) transport.closeAll(NOTICE.disconnected);
      if (state !== 'fatal') return;
      try { options.audit({ kind: 'chat', at: new Date(now()).toISOString(), action: 'remote-transport', reason: 'gateway-fatal' }); } catch { /* 무시 */ }
      report('remote.discord.gateway', new Error('게이트웨이가 치명 종료되었습니다(토큰 거부·인텐트 오류 등). 환경 변수와 봇 설정을 확인하세요.'));
    },
  });
  const taint = createWebTaintTracker();
  const transport = createDiscordTransport({
    ...(options.unified === undefined ? {} : { unified: options.unified }),
    ...(options.isTotpSessionActive === undefined ? {} : { isTotpSessionActive: options.isTotpSessionActive }),
    core: options.core,
    rest,
    settings: options.settings,
    audit: options.audit,
    onError: report,
    now,
    schedule: setTimer,
    nonce: () => randomBytes(6).toString('hex'),
    applicationId: () => gateway.applicationId(),
    limits: createTransportLimits(now),
  });

  /** 승인 카드가 뜬 순간의 오염 여부(보내기까지 비동기 틈이 있어도 그 순간의 값을 쓴다). */
  const taintAtRequest = new Map<string, boolean>();
  const requestKey = (sessionId: string, approvalId: string): string => JSON.stringify([sessionId, approvalId]);
  let disposed = false;
  let priorUnifiedScope: string | undefined;

  const wanted = (): boolean => {
    const cfg = options.settings();
    return cfg?.enabled === true && Array.isArray(cfg.allowedUserIds) && cfg.allowedUserIds.length > 0;
  };

  const remote: DiscordRemote = {
    active: true,
    sync(syncOptions) {
      if (disposed) return;
      const state = gateway.state();
      const cfg = options.settings();
      const chatWanted = bridge !== undefined && headChatChannel(cfg) !== null && wanted();
      const restartForChat = chatWanted !== chatIntentsEnabled || (chatIntentsDenied && syncOptions?.retryFatal === true);
      chatIntentsEnabled = chatWanted;
      if (restartForChat) {
        chatIntentsDenied = false;
        if (state !== 'idle' && state !== 'stopped') {
          restartingForChat = wanted();
          try { gateway.stop(); } finally { restartingForChat = false; }
        }
      }
      const unifiedScope = JSON.stringify([cfg?.unifiedConfirm !== false, cfg?.channelId, cfg?.secondFactor, cfg?.allowedUserIds]);
      if (priorUnifiedScope !== undefined && unifiedScope !== priorUnifiedScope) transport.closeUnified();
      priorUnifiedScope = unifiedScope;
      if (wanted()) {
        if (state === 'fatal' && syncOptions?.retryFatal === true) { gateway.stop(); gateway.start(); }
        else if (gateway.state() === 'idle' || gateway.state() === 'stopped') gateway.start();
      } else if (state !== 'idle' && state !== 'stopped') gateway.stop();
      notifyStatus(gateway.state());
    },
    async offerUnified(input) {
      if (disposed || !wanted()) return 'disabled';
      if (gateway.state() !== 'ready') return 'disconnected';
      return transport.offerUnified(input);
    },
    resolveUnified: (key) => transport.resolveUnified(key),
    async offerApproval(input) {
      if (disposed || !wanted()) return 'disabled';
      // 게이트웨이가 연결되어 있지 않으면 버튼을 눌러도 앱이 받을 수 없으므로 카드를 보내지 않는다(앱 화면 카드는 그대로).
      if (gateway.state() !== 'ready') return 'disconnected';
      // 웹 결과가 들어온 턴이면 코드가 필요하다(호출자가 따로 알려 주지 않으면 여기서 추적한 값을 쓴다. 모르면 오염으로 본다).
      const key = requestKey(input.sessionId, input.event.approvalId);
      const atRequest = taintAtRequest.get(key);
      taintAtRequest.delete(key);
      return transport.offerApproval({ ...input, webTainted: input.webTainted ?? atRequest ?? taint.isTainted(input.sessionId, input.event.turnId, input.cli) });
    },
    observeEvent(sessionId, event, cliOf) {
      if (event.type === 'session.exited') { taint.forget(sessionId); return; }
      if (event.type === 'approval.requested') {
        try {
          taintAtRequest.set(requestKey(sessionId, event.approvalId), taint.isTainted(sessionId, event.turnId, cliOf()));
          while (taintAtRequest.size > 256) { const oldest = taintAtRequest.keys().next(); if (oldest.done === true) break; taintAtRequest.delete(oldest.value); }
        } catch { /* 스냅샷 실패 시 보내는 시점의 값을 쓴다 */ }
        return;
      }
      if (event.type !== 'turn.started' && event.type !== 'tool.started' && event.type !== 'tool.completed' && event.type !== 'turn.completed' && event.type !== 'turn.error') return;
      try { taint.observe(sessionId, cliOf(), event); } catch { /* 추적 실패가 채팅 흐름을 막지 않는다 */ }
    },
    noteChallenge: (payload) => { transport.noteChallenge(payload); },
    noteResolved: (sessionId, approvalId, origin) => { transport.noteResolved(sessionId, approvalId, origin); },
    noteTurnEnded: (sessionId) => { transport.noteTurnEnded(sessionId); },
    noteSessionEnded: (sessionId) => { transport.noteSessionEnded(sessionId); },
    gatewayState: () => gateway.state(),
    dispose() { disposed = true; reconnectWatch?.(); reconnectWatch = null; gateway.stop(); transport.dispose(); taintAtRequest.clear(); },
  };
  return Object.freeze(remote);
}
