/**
 * TASK-119 REQ-2: 디스코드 게이트웨이(v10, JSON) 클라이언트 — 새 의존성 없이 Node 내장 `WebSocket`을 주입받아 쓴다.
 * 확인한 공식 사실(보고서 §4): 연결 `wss://…/?v=10&encoding=json`, 연산 코드 0 Dispatch·1 Heartbeat·2 Identify·6 Resume·7 Reconnect·9 Invalid Session·10 Hello·11 ACK,
 * 첫 하트비트는 `heartbeat_interval × 0~1 난수` 뒤, ACK가 없으면 1000·1001이 아닌 코드로 끊고 재개, `resume_gateway_url`로 재개,
 * 치명 종료 코드 4004·4010·4011·4012·4013·4014는 다시 연결하지 않음, 상호작용 이벤트(INTERACTION_CREATE)는 별도 인텐트 없이 항상 전달됨.
 * 기본 인텐트는 0이다. Head 대화가 활성화된 연결만 서버 메시지 인텐트를 추가한다.
 * 재연결은 1·2·4…60초 지터 백오프(준비 상태가 되면 처음으로)라 폭주하지 않는다.
 */

export interface WsEvent { readonly data?: unknown; readonly code?: unknown }

export interface WsLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  removeEventListener?(type: 'message' | 'close', listener: (event: WsEvent) => void): void;
  addEventListener(type: 'message' | 'close', listener: (event: WsEvent) => void): void;
}

export type GatewayState = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'fatal' | 'stopped';

export interface GatewayOptions {
  readonly token: string;
  readonly getUrl: () => Promise<string>;
  readonly createWebSocket: (url: string) => WsLike;
  readonly setTimer: (fn: () => void, ms: number) => () => void;
  readonly random: () => number;
  readonly onInteraction: (payload: unknown) => void;
  readonly onMessage?: (payload: unknown) => void;
  readonly headChatEnabled?: () => boolean;
  readonly onChatIntentsDenied?: () => boolean;
  readonly onState?: (state: GatewayState) => void;
  /** 연결을 못 만들었을 때(주소 조회·웹소켓 생성 실패) 연속 실패 횟수와 함께 알린다. 오류 문구는 호출자가 가린다. */
  readonly onConnectError?: (error: unknown, consecutive: number) => void;
  readonly intents?: number;
  readonly platform?: string;
}

export interface DiscordGateway {
  start(): void;
  stop(): void;
  state(): GatewayState;
  applicationId(): string | null;
  botUserId(): string | null;
}

const FATAL_CODES: ReadonlySet<number> = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const PRIVILEGED_INTENTS = (1 << 1) | (1 << 8) | (1 << 15);
const HEAD_CHAT_INTENTS = (1 << 9) | (1 << 15);
const HELLO_TIMEOUT_MS = 20_000;
const MAX_FRAME_CHARS = 1_000_000;
const MIN_HEARTBEAT_MS = 1_000;
const MAX_HEARTBEAT_MS = 120_000;
const MAX_BACKOFF_MS = 60_000;
const RESUME_URL = /^wss:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.discord\.gg\/?$/;

const OS_NAMES: Readonly<Record<string, string>> = { win32: 'windows', darwin: 'macos', linux: 'linux' };

export function createDiscordGateway(options: GatewayOptions): DiscordGateway {
  const intents = options.intents ?? 0;
  if (!Number.isInteger(intents) || intents < 0 || (intents & PRIVILEGED_INTENTS) !== 0) throw new Error('gateway: privileged or invalid intents are not allowed');
  const osName = OS_NAMES[options.platform ?? process.platform] ?? 'linux';

  let generation = 0;
  let current: GatewayState = 'idle';
  let socket: WsLike | null = null;
  let detachSocketListeners: (() => void) | undefined;
  const releaseSocket = (): WsLike | null => {
    const old = socket;
    socket = null;
    detachSocketListeners?.();
    detachSocketListeners = undefined;
    return old;
  };
  let baseUrl: string | null = null;
  let resumeUrl: string | null = null;
  let sessionId: string | null = null;
  let sequence: number | null = null;
  let appId: string | null = null;
  let botId: string | null = null;
  let attempts = 0;
  let acked = true;
  let heartbeatMs = 0;
  let cancelHeartbeat: (() => void) | null = null;
  let cancelHello: (() => void) | null = null;
  let cancelReconnect: (() => void) | null = null;

  const setState = (next: GatewayState): void => {
    if (current === next) return;
    current = next;
    try { options.onState?.(next); } catch { /* 상태 알림 실패는 무시 */ }
  };

  const clearTimers = (): void => {
    cancelHeartbeat?.(); cancelHeartbeat = null;
    cancelHello?.(); cancelHello = null;
    cancelReconnect?.(); cancelReconnect = null;
  };

  const send = (payload: Record<string, unknown>): void => {
    try { socket?.send(JSON.stringify(payload)); } catch { /* 닫히는 중이면 닫힘 이벤트가 처리한다 */ }
  };

  const backoff = (): number => {
    const base = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** attempts);
    attempts += 1;
    return Math.round(base * (0.5 + 0.5 * options.random()));
  };

  const scheduleReconnect = (delayMs?: number): void => {
    clearTimers();
    const delay = delayMs ?? backoff();
    if (attempts >= 3) { sessionId = null; sequence = null; resumeUrl = null; baseUrl = null; }
    setState('reconnecting');
    cancelReconnect = options.setTimer(() => { cancelReconnect = null; void connect(); }, delay);
  };

  /** 현재 연결을 버리고(늦게 오는 이벤트는 무시) 다시 연결한다. */
  const dropAndReconnect = (code: number, delayMs?: number): void => {
    generation += 1;
    const old = releaseSocket();
    try { old?.close(code); } catch { /* 이미 닫힘 */ }
    scheduleReconnect(delayMs);
  };

  const heartbeat = (): void => send({ op: 1, d: sequence });

  const startHeartbeat = (intervalMs: number, mine: number): void => {
    heartbeatMs = intervalMs;
    acked = true;
    const tick = (): void => {
      if (mine !== generation) return;
      if (!acked) { dropAndReconnect(4000); return; } // 확인이 없으면 좀비 연결: 1000·1001이 아닌 코드로 끊고 재개
      heartbeat();
      acked = false;
      cancelHeartbeat = options.setTimer(tick, heartbeatMs);
    };
    cancelHeartbeat = options.setTimer(tick, Math.round(intervalMs * options.random()));
  };

  const handleDispatch = (type: unknown, data: unknown): void => {
    if (type === 'READY' && typeof data === 'object' && data !== null) {
      const d = data as Record<string, unknown>;
      sessionId = typeof d['session_id'] === 'string' ? d['session_id'] : null;
      resumeUrl = typeof d['resume_gateway_url'] === 'string' && RESUME_URL.test(d['resume_gateway_url']) ? d['resume_gateway_url'].replace(/\/$/, '') : null;
      const application = d['application'];
      const user = d['user'];
      appId = typeof application === 'object' && application !== null && typeof (application as Record<string, unknown>)['id'] === 'string' ? (application as Record<string, string>)['id']! : appId;
      botId = typeof user === 'object' && user !== null && typeof (user as Record<string, unknown>)['id'] === 'string' ? (user as Record<string, string>)['id']! : botId;
      attempts = 0;
      setState('ready');
    } else if (type === 'RESUMED') {
      attempts = 0;
      setState('ready');
    } else if (type === 'INTERACTION_CREATE' && typeof data === 'object' && data !== null) {
      try { options.onInteraction(data); } catch { /* 처리기 오류가 연결을 끊지 않는다 */ }
    } else if (type === 'MESSAGE_CREATE' && current === 'ready') {
      try { options.onMessage?.(data); } catch { /* 처리기 오류가 연결을 끊지 않는다 */ }
    }
  };

  const handleFrame = (raw: unknown, mine: number): void => {
    if (mine !== generation || typeof raw !== 'string' || raw.length > MAX_FRAME_CHARS) return;
    let frame: unknown;
    try { frame = JSON.parse(raw); } catch { return; }
    if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) return;
    const { op, d, s, t } = frame as Record<string, unknown>;
    if (typeof s === 'number' && Number.isFinite(s)) sequence = s;
    switch (op) {
      case 0: handleDispatch(t, d); break;
      case 1: heartbeat(); break;
      case 7: dropAndReconnect(4000); break;
      case 9:
        if (d !== true) { sessionId = null; sequence = null; }
        dropAndReconnect(4000, 1_000 + Math.round(4_000 * options.random()));
        break;
      case 10: {
        cancelHello?.(); cancelHello = null;
        const interval = typeof d === 'object' && d !== null ? (d as Record<string, unknown>)['heartbeat_interval'] : undefined;
        if (typeof interval !== 'number' || !Number.isFinite(interval) || interval < MIN_HEARTBEAT_MS || interval > MAX_HEARTBEAT_MS) { dropAndReconnect(4000); break; }
        cancelHeartbeat?.(); cancelHeartbeat = null; // Hello가 되풀이돼도 하트비트 타이머가 겹치지 않게
        startHeartbeat(interval, mine);
        if (sessionId !== null && sequence !== null) send({ op: 6, d: { token: options.token, session_id: sessionId, seq: sequence } });
        else send({ op: 2, d: { token: options.token, intents: intents | (options.headChatEnabled?.() === true ? HEAD_CHAT_INTENTS : 0), properties: { os: osName, browser: 'aistro', device: 'aistro' } } });
        break;
      }
      case 11: acked = true; break;
      default: break;
    }
  };

  const handleClose = (code: unknown, mine: number): void => {
    if (mine !== generation) return;
    generation += 1;
    releaseSocket();
    if (code === 4014 && options.onChatIntentsDenied?.() === true) {
      sessionId = null;
      sequence = null;
      resumeUrl = null;
      scheduleReconnect();
      return;
    }
    if (typeof code === 'number' && FATAL_CODES.has(code)) {
      clearTimers();
      sessionId = null;
      setState('fatal');
      return;
    }
    // 정상 종료 코드(1000·1001)와 순서 번호 오류(4007)·세션 시간 초과(4009)는 세션을 다시 쓸 수 없다 → 새로 IDENTIFY한다.
    if (code === 1000 || code === 1001 || code === 4007 || code === 4009) { sessionId = null; sequence = null; }
    scheduleReconnect();
  };

  /** 토큰이 거부된 REST 오류(401)는 다시 시도해도 같다 → 치명으로 멈춘다(잘못된 토큰으로 서버를 계속 두드리지 않는다). 403은 일시 차단일 수 있어 백오프로 다시 시도한다. */
  const isAuthRejection = (error: unknown): boolean => {
    const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
    return status === 401;
  };

  const connectFailed = (error: unknown, mine: number): void => {
    if (mine !== generation) return;
    try { options.onConnectError?.(error, attempts + 1); } catch { /* 보고 실패는 무시 */ }
    if (isAuthRejection(error)) { clearTimers(); generation += 1; sessionId = null; setState('fatal'); return; }
    scheduleReconnect();
  };

  async function connect(): Promise<void> {
    generation += 1;
    const mine = generation;
    clearTimers();
    setState(attempts === 0 && sessionId === null ? 'connecting' : 'reconnecting');
    let url: string;
    try {
      if (sessionId !== null && resumeUrl !== null) url = resumeUrl;
      else {
        baseUrl ??= await options.getUrl();
        url = baseUrl;
      }
    } catch (error) {
      connectFailed(error, mine);
      return;
    }
    if (mine !== generation) return; // 그 사이 stop()이나 다른 연결이 있었다
    let ws: WsLike;
    try {
      ws = options.createWebSocket(`${url}/?v=10&encoding=json`);
    } catch (error) {
      connectFailed(error, mine);
      return;
    }
    socket = ws;
    const onMessage = (event: WsEvent) => { handleFrame(event?.data, mine); };
    const onClose = (event: WsEvent) => { handleClose(event?.code, mine); };
    detachSocketListeners = () => {
      ws.removeEventListener?.('message', onMessage);
      ws.removeEventListener?.('close', onClose);
    };
    ws.addEventListener('message', onMessage);
    ws.addEventListener('close', onClose);
    cancelHello = options.setTimer(() => { cancelHello = null; if (mine === generation) dropAndReconnect(4000); }, HELLO_TIMEOUT_MS);
  }

  return {
    start() {
      if (current === 'connecting' || current === 'ready' || current === 'reconnecting' || current === 'fatal') return;
      attempts = 0;
      void connect();
    },
    stop() {
      generation += 1;
      clearTimers();
      const old = releaseSocket();
      sessionId = null;
      sequence = null;
      resumeUrl = null;
      baseUrl = null;
      try { old?.close(1000); } catch { /* 이미 닫힘 */ }
      setState('stopped');
    },
    state: () => current,
    applicationId: () => appId,
    botUserId: () => botId,
  };
}
