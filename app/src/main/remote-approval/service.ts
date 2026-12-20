/**
 * TASK-118 REQ-3·REQ-6: 원격 승인 서비스 상태 기계.
 *
 * 승인 카드가 사용자 카드로 열릴 때 `open`으로 원격 요청을 만들고, 허용 목록의 계정이 보낸 결정만 `decide`로 받는다.
 * 결정은 이 모듈이 만든 일회용 토큰과 함께 `deps.decide`로 전달된다(채팅 서비스가 토큰을 검증한다).
 * 네트워크 코드는 없다: 외부 전송 수단은 이 서비스를 호출하는 별도 작업의 몫이며, 시계·타이머·결정 전달·화면 신호·감사는 모두 주입한다.
 *
 * 규칙
 * - 허용 1회·거절만 받는다. 첫 결정만 유효하고(동시에 와도), 전달이 실패하면 그 요청은 닫힌다(재시도 없음).
 * - 치명 카드(`button+code`)의 허용은 PC 코드 또는 OTP 인증을 요구한다. 거절은 코드가 필요 없다.
 * - 응답이 없으면 설정한 시간(기본 30분, 5분~24시간) 뒤 자동 거절한다. 설정이 꺼져도 이미 열린 요청의 자동 거절은 그대로 동작한다.
 * - 앱 화면에서 같은 카드를 클릭하면 원격 요청은 즉시 닫힌다.
 * - 감사 줄에는 해시한 카드·계정 ID와 고정 낱말만 담는다. 확인 코드는 화면 신호(`challenge`)의 issued 한 건에만 실린다.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { RemoteApprovalChallengePayload, RemoteApprovalSettings } from '../../../contracts/ipc-channels';
import { createChallengeStore, type RandomInt } from './challenge';
import { buildDiscordNoticeMessage, createDiscordNoticeLimiter, type DiscordNoticeDirective, type DiscordNoticeMessage } from './discord-notice';
import { isSnowflake } from './discord/messages';
import { classifyRemoteApproval, type RemoteMethod } from './policy';
import { mintRemoteApprovalToken, type RemoteApprovalToken } from './token';
import type { TotpSessionStore } from './totp-session';

export type RemoteDecision = 'allow-once' | 'deny';

export type RemoteAuditEvent = 'requested' | 'approved' | 'denied' | 'timeout' | 'code-failed' | 'locked' | 'superseded-by-click' | 'session-ended' | 'turn-ended' | 'failed';

/** 감사 한 줄. 카드·계정 ID는 해시이고 코드·본문은 없다. */
export interface RemoteApprovalAuditRecord {
  readonly kind: 'remote-approval';
  readonly at: string;
  readonly event: RemoteAuditEvent;
  readonly approvalId: string;
  readonly userId?: string;
  readonly method: Exclude<RemoteMethod, 'unavailable'>;
  readonly reason?: string;
}

export interface RemoteApprovalServiceDeps {
  readonly settings: () => RemoteApprovalSettings | undefined;
  readonly verifyTotp?: (code: string) => 'accepted' | 'wrong' | 'unavailable';
  readonly totpSession?: TotpSessionStore;
  readonly now: () => number;
  /** 타이머 예약. 취소 함수를 돌려준다. */
  readonly schedule: (fn: () => void, ms: number) => () => void;
  /** 결정을 채팅 서비스로 전달한다. 성공하면 true. */
  readonly decide: (sessionId: string, approvalId: string, decision: RemoteDecision, token: RemoteApprovalToken, turnId: string) => Promise<boolean>;
  /** 앱 화면에 확인 코드 상태를 보낸다(코드는 `issued`일 때만 실린다). */
  readonly challenge: (payload: RemoteApprovalChallengePayload) => void;
  readonly audit: (record: RemoteApprovalAuditRecord) => void;
  readonly randomInt?: RandomInt;
  /**
   * TASK-319 (DEC-407): 일반 문자 알림을 설정한 채널에 올린다. 보냈으면 true, Discord에 연결되어 있지 않으면 false, 전송 오류는 예외.
   * 없으면 `sendNotice`는 `not-connected`를 돌려준다.
   */
  readonly postNotice?: (channelId: string, message: DiscordNoticeMessage) => Promise<boolean>;
  /** SEC-105: E-STOP 활성 시 외부 Discord 알림 발송을 차단한다. */
  readonly isStopped?: () => boolean;
}

/** TASK-319 (DEC-407): `sendNotice` 결과. 실패해도 예외를 던지지 않는다. */
export type SendNoticeResult =
  | { readonly sent: true }
  | { readonly sent: false; readonly reason: 'disabled' | 'stopped' | 'web-tainted' | 'no-channel' | 'not-connected' | 'empty' | 'duplicate' | 'rate-limited' | 'send-failed' };

export interface RemoteOpenRequest {
  readonly sessionId: string;
  readonly approvalId: string;
  /** 카드가 속한 턴(필수). 결정을 전달할 때 채팅 서비스가 그 카드가 아직 같은 턴의 카드인지 확인한다(번호가 새 턴에서 재사용되는 경우 방지). 없으면 요청을 열지 않는다. */
  readonly turnId: string;
  readonly approvalKind: string;
  readonly gateRules: readonly string[];
  readonly reasons: readonly string[] | null;
}

export type RemoteOpenResult =
  | { readonly status: 'open'; readonly method: Exclude<RemoteMethod, 'unavailable'> }
  | { readonly status: 'unavailable' | 'duplicate' | 'disabled' };

export interface RemoteDecisionRequest {
  readonly approvalId: string;
  readonly userId: string;
  readonly decision: RemoteDecision;
  readonly code?: string;
}

export type RemoteDecisionResult =
  | 'approved' | 'denied' | 'forbidden' | 'invalid' | 'no-request' | 'closed' | 'failed' | 'disabled'
  | 'code-required' | 'wrong-code' | 'locked' | 'expired-code' | 'code-unavailable';

export type RemoteCodeResult =
  | { readonly status: 'issued'; readonly expiresAt: number; readonly attemptsLeft: number }
  | { readonly status: 'not-needed' | 'forbidden' | 'no-request' | 'disabled' };

export interface RemoteApprovalService {
  open(request: RemoteOpenRequest): Promise<RemoteOpenResult>;
  decide(request: RemoteDecisionRequest): Promise<RemoteDecisionResult>;
  requestCode(request: { readonly approvalId: string; readonly userId: string }): Promise<RemoteCodeResult>;
  /** 앱 화면(또는 다른 경로)에서 카드가 해결되었다는 알림. 원격 요청이 열려 있으면 닫는다. */
  onResolved(sessionId: string, approvalId: string, origin: string): void;
  onSessionEnded(sessionId: string): void;
  /** 턴이 끝나면 채팅 서비스가 그 턴의 승인 카드를 버린다(해결 이벤트 없이). 그 세션의 열린 요청을 닫아 낡은 요청이 새 카드에 적용되지 않게 한다. */
  onTurnEnded(sessionId: string): void;
  /**
   * TASK-319 (DEC-407): 일반 문자 알림(버튼 없음). 문자열은 `info` 본문, 지시문은 그대로 쓴다. 비밀을 가리고 1,500자로 자르며,
   * 같은 내용 60초 쿨다운·분당 5건을 지킨다. 설정이 꺼졌거나 채널이 없거나 연결이 없으면 보내지 않고 이유만 돌려준다.
   */
  sendNotice(input: string | DiscordNoticeDirective, options?: { readonly webTainted?: boolean }): Promise<SendNoticeResult>;
  size(): number;
  dispose(): void;
}

const MINUTE_MS = 60_000;
const MIN_REJECT_MINUTES = 5;
const MAX_REJECT_MINUTES = 24 * 60;
const DEFAULT_REJECT_MINUTES = 30;
/** 동시에 열 수 있는 원격 요청 수 상한. */
const MAX_OPEN_REQUESTS = 50;
const TOTP_MAX_WRONG = 5;
/** 코드가 잠긴 카드 번호를 기억하는 시간과 개수 상한(같은 번호를 다시 열어 시도 횟수를 되살리는 일을 막는다). */
const LOCK_MEMORY_MS = MAX_REJECT_MINUTES * MINUTE_MS;
const MAX_LOCK_MEMORY = 256;

/** 설정 분 → 5~1440 정수. 숫자가 아니면 기본 30분. */
function clampMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_REJECT_MINUTES;
  return Math.min(MAX_REJECT_MINUTES, Math.max(MIN_REJECT_MINUTES, Math.floor(value)));
}

interface OpenRequestState {
  readonly secondFactor: 'pc-code' | 'totp';
  wrongTotp: number;
  readonly sessionId: string;
  readonly approvalId: string;
  readonly method: Exclude<RemoteMethod, 'unavailable'>;
  readonly turnId: string;
  cancelTimer: () => void;
  deciding: boolean;
  codeShown: boolean;
}

export function createRemoteApprovalService(deps: RemoteApprovalServiceDeps): RemoteApprovalService {
  const requests = new Map<string, OpenRequestState>();
  const lockedIds = new Map<string, number>();
  const challenges = createChallengeStore({ now: deps.now, ...(deps.randomInt === undefined ? {} : { randomInt: deps.randomInt }) });
  const salt = randomBytes(16);
  const noticeLimiter = createDiscordNoticeLimiter({ now: deps.now });
  let disposed = false;

  const hashed = (value: string): string => `sha256:${createHash('sha256').update(salt).update(value, 'utf8').digest('hex').slice(0, 16)}`;

  const readSettings = (): RemoteApprovalSettings | null => {
    try {
      const settings = deps.settings();
      return settings !== undefined && settings.enabled === true ? settings : null;
    } catch {
      return null;
    }
  };

  const audit = (event: RemoteAuditEvent, state: OpenRequestState, extra: { readonly userId?: string; readonly reason?: string } = {}): void => {
    try {
      deps.audit({
        kind: 'remote-approval',
        at: new Date(deps.now()).toISOString(),
        event,
        approvalId: hashed(state.approvalId),
        ...(extra.userId === undefined ? {} : { userId: hashed(extra.userId) }),
        method: state.method,
        ...(extra.reason === undefined ? {} : { reason: extra.reason }),
      });
    } catch { /* 감사 실패가 결정 흐름을 막지 않는다 */ }
  };

  const signal = (state: OpenRequestState, shown: Pick<RemoteApprovalChallengePayload, 'state' | 'code' | 'expiresAt' | 'attemptsLeft'>): void => {
    try {
      deps.challenge({ sessionId: state.sessionId, approvalId: state.approvalId, ...shown });
    } catch { /* 화면 신호 실패는 무시 */ }
  };

  const isAllowed = (settings: RemoteApprovalSettings, userId: unknown): boolean =>
    typeof userId === 'string' && userId.length > 0 && Array.isArray(settings.allowedUserIds) && settings.allowedUserIds.some((allowed) => allowed === userId);

  /** 요청을 닫는다(타이머 취소·코드 폐기·열린 코드 화면 닫기). 여러 번 불러도 안전하다. */
  const close = (state: OpenRequestState, options: { readonly announce?: boolean } = {}): void => {
    if (requests.get(state.approvalId) !== state) return;
    requests.delete(state.approvalId);
    state.cancelTimer();
    challenges.revoke(state.approvalId);
    if (state.codeShown && options.announce !== false) signal(state, { state: 'closed', code: null, expiresAt: null, attemptsLeft: 0 });
  };

  /** 결정을 채팅 서비스에 넘긴다. 토큰은 여기서만 만든다. 예외는 실패로 본다. */
  const deliver = async (state: OpenRequestState, decision: RemoteDecision): Promise<boolean> => {
    try {
      const token = mintRemoteApprovalToken({ sessionId: state.sessionId, approvalId: state.approvalId, decision });
      return (await deps.decide(state.sessionId, state.approvalId, decision, token, state.turnId)) === true;
    } catch {
      return false;
    }
  };

  const rememberLocked = (approvalId: string): void => {
    lockedIds.delete(approvalId);
    lockedIds.set(approvalId, deps.now() + LOCK_MEMORY_MS);
    while (lockedIds.size > MAX_LOCK_MEMORY) {
      const oldest = lockedIds.keys().next();
      if (oldest.done === true) break;
      lockedIds.delete(oldest.value);
    }
  };

  const isLockedBefore = (approvalId: string): boolean => {
    const until = lockedIds.get(approvalId);
    if (until === undefined) return false;
    if (deps.now() < until) return true;
    lockedIds.delete(approvalId);
    return false;
  };

  const checkTotp = (state: OpenRequestState, code: string) => {
    let result: ReturnType<NonNullable<RemoteApprovalServiceDeps['verifyTotp']>>;
    try { result = deps.verifyTotp?.(code) ?? 'unavailable'; } catch { result = 'unavailable'; }
    if (result === 'unavailable') return { result } as const;
    if (result === 'accepted') return { result: 'ok' } as const;
    const attemptsLeft = TOTP_MAX_WRONG - ++state.wrongTotp;
    return { result: attemptsLeft === 0 ? 'locked' : 'wrong', attemptsLeft } as const;
  };

  const autoReject = async (state: OpenRequestState): Promise<void> => {
    if (requests.get(state.approvalId) !== state || state.deciding) return;
    state.deciding = true;
    const ok = await deliver(state, 'deny');
    audit(ok ? 'timeout' : 'failed', state, { reason: 'remote-timeout' });
    close(state);
  };

  return {
    async open(request) {
      if (disposed) return { status: 'disabled' };
      if (typeof request !== 'object' || request === null) return { status: 'unavailable' };
      const settings = readSettings();
      if (settings === null) return { status: 'disabled' };
      const { method } = classifyRemoteApproval({ approvalKind: request.approvalKind, reasons: request.reasons, gateRules: request.gateRules });
      if (method === 'unavailable' || typeof request.approvalId !== 'string' || request.approvalId === '' || typeof request.sessionId !== 'string'
        || typeof request.turnId !== 'string' || request.turnId === '') return { status: 'unavailable' };
      if (requests.has(request.approvalId)) return { status: 'duplicate' };
      if (requests.size >= MAX_OPEN_REQUESTS || isLockedBefore(request.approvalId)) return { status: 'unavailable' };
      const state: OpenRequestState = {
        sessionId: request.sessionId, approvalId: request.approvalId, method, cancelTimer: () => undefined, deciding: false, codeShown: false,
        turnId: request.turnId,
        secondFactor: settings.secondFactor ?? 'pc-code',
        wrongTotp: 0,
      };
      try {
        state.cancelTimer = deps.schedule(() => { void autoReject(state); }, clampMinutes(settings.autoRejectMinutes) * MINUTE_MS);
      } catch {
        return { status: 'unavailable' }; // 자동 거절 타이머를 걸 수 없으면 열지 않는다(응답 없는 요청이 남지 않게)
      }
      requests.set(state.approvalId, state);
      audit('requested', state);
      return { status: 'open', method };
    },

    async decide(request) {
      const settings = readSettings();
      if (settings === null) return 'disabled';
      if (typeof request !== 'object' || request === null) return 'invalid';
      // 허용 목록을 먼저 본다: 목록 밖의 호출자는 어떤 카드가 열려 있는지 알 수 없다.
      if (!isAllowed(settings, request.userId)) return 'forbidden';
      const state = requests.get(request.approvalId);
      if (state === undefined) return 'no-request';
      if (state.deciding) return 'closed';
      const { decision } = request;
      if (decision !== 'allow-once' && decision !== 'deny') return 'invalid';

      const needsFactor = decision === 'allow-once' && state.method === 'button+code';
      if (needsFactor && (settings.secondFactor ?? 'pc-code') !== state.secondFactor) return 'code-unavailable';
      const usingTotpSession = needsFactor && state.secondFactor === 'totp'
        && deps.totpSession?.isActive(request.userId) === true;
      if (needsFactor && !usingTotpSession) {
        if (typeof request.code !== 'string' || request.code === '') return 'code-required';
        const checked = state.secondFactor === 'totp'
          ? checkTotp(state, request.code)
          : challenges.verify(state.approvalId, request.code);
        if (checked.result === 'unavailable') return 'code-unavailable';
        if (checked.result === 'none' || checked.result === 'used') return 'code-required';
        if (checked.result === 'expired') {
          signal(state, { state: 'expired', code: null, expiresAt: null, attemptsLeft: checked.attemptsLeft });
          audit('code-failed', state, { userId: request.userId, reason: 'code-expired' });
          return 'expired-code';
        }
        if (checked.result === 'wrong') {
          if (state.codeShown) signal(state, { state: 'wrong', code: null, expiresAt: null, attemptsLeft: checked.attemptsLeft });
          audit('code-failed', state, { userId: request.userId, reason: 'code-wrong' });
          return 'wrong-code';
        }
        if (checked.result === 'locked') {
          // 잠기면 그 카드는 자동 거절한다(코드 추측 시도를 끝낸다).
          state.deciding = true;
          if (state.codeShown) signal(state, { state: 'locked', code: null, expiresAt: null, attemptsLeft: 0 });
          audit('locked', state, { userId: request.userId, reason: 'code-locked' });
          rememberLocked(state.approvalId);
          if (!(await deliver(state, 'deny'))) audit('failed', state, { reason: 'delivery-failed' });
          close(state, { announce: false });
          return 'locked';
        }
        if (state.secondFactor === 'totp' && checked.result === 'ok') deps.totpSession?.grant(request.userId);
      }

      state.deciding = true;
      const ok = await deliver(state, decision);
      if (!ok) {
        audit('failed', state, { userId: request.userId, reason: 'delivery-failed' });
        close(state);
        return 'failed';
      }
      audit(decision === 'allow-once' ? 'approved' : 'denied', state, {
        userId: request.userId, ...(usingTotpSession ? { reason: 'totp-session' } : {}),
      });
      close(state);
      return decision === 'allow-once' ? 'approved' : 'denied';
    },

    async requestCode(request) {
      const settings = readSettings();
      if (settings === null) return { status: 'disabled' };
      if (typeof request !== 'object' || request === null) return { status: 'no-request' };
      if (!isAllowed(settings, request.userId)) return { status: 'forbidden' };
      const state = requests.get(request.approvalId);
      if (state === undefined || state.deciding) return { status: 'no-request' };
      if (state.method !== 'button+code' || state.secondFactor !== 'pc-code' || settings.secondFactor === 'totp') return { status: 'not-needed' };
      const issued = challenges.issue(state.approvalId);
      if (issued === null) return { status: 'no-request' };
      state.codeShown = true;
      signal(state, { state: 'issued', code: issued.code, expiresAt: new Date(issued.expiresAt).toISOString(), attemptsLeft: issued.attemptsLeft });
      return { status: 'issued', expiresAt: issued.expiresAt, attemptsLeft: issued.attemptsLeft };
    },

    onResolved(sessionId, approvalId, origin) {
      const state = requests.get(approvalId);
      // 우리가 전달 중인 결정의 해결 이벤트(출처가 원격 승인이거나 전달 중)이거나 다른 세션의 같은 번호면 무시한다.
      if (state === undefined || state.sessionId !== sessionId || state.deciding || origin === 'remote-approval') return;
      audit('superseded-by-click', state);
      close(state);
    },

    onSessionEnded(sessionId) {
      for (const state of [...requests.values()]) {
        if (state.sessionId !== sessionId || state.deciding) continue;
        audit('session-ended', state);
        close(state);
      }
    },

    onTurnEnded(sessionId) {
      for (const state of [...requests.values()]) {
        if (state.sessionId !== sessionId || state.deciding) continue;
        audit('turn-ended', state);
        close(state);
      }
    },

    async sendNotice(input, options) {
      if (disposed) return { sent: false, reason: 'disabled' };
      try {
        if (deps.isStopped?.() === true) return { sent: false, reason: 'stopped' };
      } catch {
        return { sent: false, reason: 'stopped' };
      }
      if (options?.webTainted === true) return { sent: false, reason: 'web-tainted' };
      const settings = readSettings();
      if (settings === null) return { sent: false, reason: 'disabled' };
      const { channelId } = settings;
      if (!isSnowflake(channelId)) return { sent: false, reason: 'no-channel' };
      if (deps.postNotice === undefined) return { sent: false, reason: 'not-connected' };
      const message = buildDiscordNoticeMessage(input);
      if (message === null) return { sent: false, reason: 'empty' };
      // 한도 확인과 기록은 동기라서 동시에 여러 건을 불러도 상한을 넘지 않는다.
      const verdict = noticeLimiter.check(message.content);
      if (verdict !== 'ok') return { sent: false, reason: verdict };
      try {
        return (await deps.postNotice(channelId, message)) === true ? { sent: true } : { sent: false, reason: 'not-connected' };
      } catch {
        return { sent: false, reason: 'send-failed' };
      }
    },

    size() { return requests.size; },

    dispose() {
      disposed = true;
      lockedIds.clear();
      for (const state of [...requests.values()]) close(state);
    },
  };
}
