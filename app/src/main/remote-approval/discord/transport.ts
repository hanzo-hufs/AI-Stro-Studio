/**
 * TASK-119 REQ-3·REQ-4·REQ-5 → TASK-134(DEC-164·DEC-165): 디스코드 전송 계층. 승인 카드를 **설정한 서버 채널(컨펌함)** 에 올리고(본문 맨 앞에 허용 사용자 멘션),
 * 그 채널에서 온 버튼·모달 상호작용을 **코어(TASK-118) 호출로만** 바꾼다. DM으로 보내거나 DM에서 받지 않는다(폴백 없음).
 * 이 계층은 코드를 비교하지 않고(검증·만료·잠금·허용 목록 확인은 코어의 몫), 코어 결과를 같은 메시지에 보여 줄 뿐이다.
 *
 * 받아들이는 상호작용 조건(하나라도 어긋나면 응답 없이 무시):
 *  앱 ID가 READY로 알려진 우리 앱 · 채널 ID가 설정한 `channelId`와 정확히 같음(서버 맥락 `guild_id`·`member.user.id` 허용, DM이면 `user.id`) · 보낸 사용자 ID가 허용 목록 ·
 *  우리가 보낸 그 채널·그 메시지(모달 제출은 메시지 정보가 없을 수 있어 논스로 대신) · `custom_id`의 카드 해시·논스가 대기 중 요청과 일치 · 속도 제한 안.
 * 감사에는 `chat`/`remote-transport` + 고정 낱말만 남긴다(사용자 ID·채널 ID·카드 ID·토큰·본문 없음).
 */
import type { ApprovalRequestedEvent } from '../../../../contracts/protocol-engine';
import type { RemoteApprovalSettings } from '../../../../contracts/ipc-channels';
import { deriveRemoteReasons } from '../policy';
import type { RemoteCodeResult, RemoteDecisionRequest, RemoteDecisionResult, RemoteOpenRequest, RemoteOpenResult } from '../service';
import {
  CALLBACK_TYPE, INTERACTION_TYPE, NOTICE, buildApprovalMessage, buildCodeModal, buildResultMessage, buildRetryMessage, decisionText, hashApprovalId,
  isSnowflake, mentionIds, parseCustomId, readModalCode, sanitizeDept, summarizeCard, type CardView, type DiscordMessage,
} from './messages';
import type { TransportLimits } from './rate-limit';
import { createUnifiedTransport } from './unified-transport';
import type { UnifiedItem } from '../unified-confirm';
import type { RemoteApprovalChallengePayload } from '../../../../contracts/ipc-channels';

export interface TransportCore {
  open(request: RemoteOpenRequest): Promise<RemoteOpenResult>;
  decide(request: RemoteDecisionRequest): Promise<RemoteDecisionResult>;
  requestCode(request: { readonly approvalId: string; readonly userId: string }): Promise<RemoteCodeResult>;
  onResolved(sessionId: string, approvalId: string, origin: string): void;
}

export interface TransportRest {
  createMessage(channelId: string, body: DiscordMessage): Promise<{ readonly id: string; readonly channelId: string }>;
  editMessage(channelId: string, messageId: string, body: DiscordMessage): Promise<void>;
  respondInteraction(interactionId: string, interactionToken: string, response: { readonly type: number; readonly data?: unknown }, options?: { readonly maxRetries?: number; readonly timeoutMs?: number }): Promise<void>;
}

/** `not-channel`(지정 채널이 아님)·`channel-unavailable`(채널에 못 보냄: 403/404)은 TASK-134가 DM 전용 `not-dm`·`dm-blocked`를 대신한다. */
export type TransportAuditReason = 'not-allowed' | 'not-channel' | 'stale' | 'rate-limited' | 'send-failed' | 'channel-unavailable' | 'bad-input' | 'gateway-fatal';

export interface TransportAuditRecord {
  readonly kind: 'chat';
  readonly at: string;
  readonly action: 'remote-transport';
  readonly reason: TransportAuditReason;
}

export interface TransportDeps {
  readonly unified?: {
    readonly verifyTotp: (code: string) => 'accepted' | 'wrong' | 'unavailable';
    readonly challenge: (payload: RemoteApprovalChallengePayload) => void;
    readonly totpSession?: import('../totp-session').TotpSessionStore;
  };
  readonly isTotpSessionActive?: (userId: string) => boolean;
  readonly core: TransportCore;
  readonly rest: TransportRest;
  readonly settings: () => RemoteApprovalSettings | undefined;
  readonly audit: (record: TransportAuditRecord) => void;
  readonly onError?: (scope: string, error: unknown) => void;
  readonly now: () => number;
  readonly schedule: (fn: () => void, ms: number) => () => void;
  /** 12자리 소문자 16진 논스(요청마다 새로). */
  readonly nonce: () => string;
  readonly applicationId: () => string | null;
  readonly limits: TransportLimits;
}

export interface OfferInput {
  readonly away?: boolean;
  readonly sessionId: string;
  readonly event: ApprovalRequestedEvent;
  /** 이 카드가 사용자 카드가 된 실제 사유. 코어에 넘기는 사유는 항상 이것으로 `deriveRemoteReasons`를 거쳐 만든다(날것의 사유를 넘길 수 없다). */
  readonly actualReasons: readonly string[];
  readonly workspaceRoot: string | null;
  readonly cli: string | null;
  readonly webTainted?: boolean;
  readonly dept: string;
}

export type OfferResult = 'sent' | 'unavailable' | 'duplicate' | 'disabled' | 'send-failed';

export interface DiscordTransport {
  offerUnified(item: UnifiedItem): Promise<OfferResult>;
  resolveUnified(key: string): void;
  closeUnified(): void;
  offerApproval(input: OfferInput): Promise<OfferResult>;
  handleInteraction(raw: unknown): Promise<void>;
  noteChallenge(payload: { readonly sessionId?: string; readonly approvalId: string; readonly state: string; readonly attemptsLeft: number }): void;
  noteResolved(sessionId: string, approvalId: string, origin: string): void;
  noteTurnEnded(sessionId: string): void;
  noteSessionEnded(sessionId: string): void;
  /** 디스코드 연결이 끊겨 더는 상호작용을 받을 수 없을 때: 대기 요청을 모두 닫고(코어에도 알려 앱 카드가 자동 거절되지 않게) 채널의 카드를 안내문으로 고친다. */
  closeAll(text: string): void;
  pendingCount(): number;
  dispose(): void;
}

/** 상호작용 응답 마감(디스코드는 3초): 여유를 두고 2.5초를 넘기면 응답 대신 메시지를 고친다. */
const RESPOND_DEADLINE_MS = 2_500;
const RESPOND_HARD_LIMIT_MS = 2_900;
const MINUTE_MS = 60_000;

/** 코어의 자동 거절 시간과 같은 규칙(5분~24시간 정수, 숫자가 아니면 30분). */
function autoRejectMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 30;
  return Math.min(24 * 60, Math.max(5, Math.floor(value)));
}

interface Pending {
  readonly sessionId: string;
  readonly approvalId: string;
  readonly hash: string;
  readonly nonce: string;
  channelId: string;
  messageId: string | null;
  readonly card: CardView;
  finalizing: boolean;
  closedText: string | null;
  attemptsLeft: number | null;
  /** 코어가 이 요청을 자동 거절하는 시각(요청을 연 시각 + 설정 분). 이 시각 뒤의 해결 알림은 "시간 초과"로 본다. */
  readonly autoRejectAt: number;
  cancelExpiry: () => void;
}

/** 채널에 카드를 올릴 수 없는 오류: 권한 없음(403, 코드 50013·50001) 또는 채널 없음(404, 코드 10003). */
function isChannelUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { status, discordCode } = error as { status?: unknown; discordCode?: unknown };
  return (status === 403 && (discordCode === 50013 || discordCode === 50001)) || (status === 404 && discordCode === 10003);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 && value.length <= 2_048 ? value : null);

export function createDiscordTransport(deps: TransportDeps): DiscordTransport {
  const unified = createUnifiedTransport(deps);
  const pending = new Map<string, Pending>();
  let disposed = false;
  /** `closeAll`·`dispose`가 불릴 때마다 올라간다 — 그 사이에 진행 중이던 카드 보내기는 스스로 정리한다. */
  let epoch = 0;

  const note = (reason: TransportAuditReason): void => {
    if (!deps.limits.auditNoise(reason)) return;
    try { deps.audit({ kind: 'chat', at: new Date(deps.now()).toISOString(), action: 'remote-transport', reason }); } catch { /* 감사 실패는 흐름을 막지 않는다 */ }
  };

  const end = (p: Pending): void => {
    p.cancelExpiry();
    if (pending.get(p.nonce) === p) pending.delete(p.nonce);
  };

  const safeEdit = async (p: Pending, body: DiscordMessage): Promise<void> => {
    if (p.messageId === null) return;
    try { await deps.rest.editMessage(p.channelId, p.messageId, body); } catch { /* 메시지를 못 고쳐도 결정에는 영향이 없다 */ }
  };

  /** 대기 요청을 끝내고 채널의 카드를 결과 문구로 바꾼다(카드 전송이 끝나기 전이면 전송 직후에 바꾼다). */
  const closeWith = (p: Pending, text: string): void => {
    end(p);
    if (p.messageId === null) { p.closedText = text; return; }
    void safeEdit(p, buildResultMessage(p.card, text));
  };

  const findByApproval = (sessionId: string | null, approvalId: string): Pending | undefined => {
    for (const p of pending.values()) if (p.approvalId === approvalId && (sessionId === null || p.sessionId === sessionId)) return p;
    return undefined;
  };

  /** 상호작용에 응답한다. 마감을 넘겼거나 응답이 실패하면 메시지 수정으로 대신한다. */
  const respond = async (ix: { id: string; token: string; receivedAt: number }, p: Pending, response: { type: number; data?: unknown }, fallback: DiscordMessage | null): Promise<boolean> => {
    const elapsed = deps.now() - ix.receivedAt;
    if (elapsed <= RESPOND_DEADLINE_MS) {
      // 남은 시간만큼만 기다린다(3초가 지나면 디스코드가 어차피 받지 않는다).
      try { await deps.rest.respondInteraction(ix.id, ix.token, response, { maxRetries: 0, timeoutMs: Math.max(300, RESPOND_HARD_LIMIT_MS - elapsed) }); return true; } catch { /* 아래에서 대신한다 */ }
    }
    if (fallback !== null) await safeEdit(p, fallback);
    return false;
  };

  /** 모달 응답은 1차 `type: 18` Label 실패(HTTP 400) 시 `type: 1` ActionRow로 1회 폴백하고, 실패를 삼키지 않고 기록한다. */
  const respondModal = async (
    ix: { id: string; token: string; receivedAt: number },
    p: Pending,
    makeModal: (layout: 'label' | 'action-row') => unknown,
    fallback: DiscordMessage,
  ): Promise<boolean> => {
    const elapsed = deps.now() - ix.receivedAt;
    if (elapsed <= RESPOND_DEADLINE_MS) {
      const timeoutMs = Math.max(300, RESPOND_HARD_LIMIT_MS - elapsed);
      try {
        await deps.rest.respondInteraction(ix.id, ix.token, { type: CALLBACK_TYPE.MODAL, data: makeModal('label') }, { maxRetries: 0, timeoutMs });
        return true;
      } catch (error) {
        const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
        if (status === 400) {
          const retryElapsed = deps.now() - ix.receivedAt;
          try {
            await deps.rest.respondInteraction(
              ix.id,
              ix.token,
              { type: CALLBACK_TYPE.MODAL, data: makeModal('action-row') },
              { maxRetries: 0, timeoutMs: Math.max(300, RESPOND_HARD_LIMIT_MS - retryElapsed) },
            );
            return true;
          } catch (fallbackError) {
            deps.onError?.('remote.discord.modal', fallbackError);
          }
        } else {
          deps.onError?.('remote.discord.modal', error);
        }
      }
    } else {
      deps.onError?.('remote.discord.modal', new Error('modal response deadline exceeded'));
    }
    await safeEdit(p, fallback);
    return false;
  };

  const settle = async (ix: { id: string; token: string; receivedAt: number }, p: Pending, result: RemoteDecisionResult): Promise<void> => {
    const { text, terminal } = decisionText(result, p.attemptsLeft, p.card.secondFactor);
    let body: DiscordMessage;
    if (terminal) { end(p); body = buildResultMessage(p.card, text); } else { p.finalizing = false; body = buildRetryMessage(p.card, text); }
    await respond(ix, p, { type: CALLBACK_TYPE.UPDATE_MESSAGE, data: body }, body);
  };

  async function offerApproval(input: OfferInput): Promise<OfferResult> {
    if (disposed) return 'disabled';
    const cfg = deps.settings();
    // 컨펌 채널과 멘션할 허용 사용자(숫자 ID)가 모두 있어야 보낸다. 없으면 연결해도 아무것도 보내지 않는다(DM으로 되돌리지 않는다).
    const mentions = mentionIds(cfg?.allowedUserIds);
    const targetChannel = cfg?.channelId;
    if (cfg === undefined || cfg.enabled !== true || mentions.length === 0 || !isSnowflake(targetChannel)) return 'disabled';
    const { event } = input;
    const derived = deriveRemoteReasons(event, {
      workspaceRoot: input.workspaceRoot, actualReasons: input.actualReasons, cli: input.cli, ...(input.webTainted === undefined ? {} : { webTainted: input.webTainted }),
    });
    // 웹 결과가 들어온 턴의 카드는 사유와 상관없이 코드를 요구한다: 분류기는 이미 사용자 카드인 사유(작업 폴더 밖 쓰기 등)에는 오염 사유를 더하지 않아
    // 그대로면 일반 사유로 "버튼만"이 될 수 있다(프롬프트 주입으로 올라온 위험 행동을 휴대폰 한 번 클릭으로 승인하지 못하게).
    const reasons = input.webTainted === true && !derived.includes('web-content-tainted') ? [...derived, 'web-content-tainted'] : derived;
    const startEpoch = epoch;
    const opened = await deps.core.open({ sessionId: input.sessionId, approvalId: event.approvalId, turnId: event.turnId, approvalKind: event.kind, gateRules: event.gateRules, reasons });
    if (opened.status !== 'open') return opened.status;
    // 코어를 여는 사이에 연결이 끊기거나 종료됐다면 보내지 않고 코어 요청만 닫는다(앱 카드가 나중에 자동 거절되지 않게).
    if (disposed || epoch !== startEpoch) { try { deps.core.onResolved(input.sessionId, event.approvalId, 'transport-failed'); } catch { /* 무시 */ } return 'send-failed'; }

    // 코어 요청이 열린 뒤에는 어떤 실패든 코어 요청을 닫아야 앱 카드가 자동 거절되지 않는다 → 이후 준비 작업도 같은 보호 안에서 한다.
    const nonce = deps.nonce();
    const minutes = autoRejectMinutes(cfg.autoRejectMinutes);
    let p: Pending | null = null;
    try {
      const card: CardView = { approvalId: event.approvalId, nonce, dept: sanitizeDept(input.dept), summary: summarizeCard(event),
        method: opened.method, secondFactor: cfg.secondFactor ?? 'pc-code', away: input.away === true && opened.method === 'button+code' };
      const created: Pending = {
        sessionId: input.sessionId, approvalId: event.approvalId, hash: hashApprovalId(event.approvalId), nonce, channelId: '', messageId: null,
        card, finalizing: false, closedText: null, attemptsLeft: null, autoRejectAt: deps.now() + minutes * MINUTE_MS, cancelExpiry: () => undefined,
      };
      p = created;
      pending.set(nonce, created);
      const expire = (): void => {
        if (pending.get(nonce) !== created) return;
        if (created.finalizing) { created.cancelExpiry = deps.schedule(expire, MINUTE_MS); return; } // 결정을 전달하는 중이면 끝난 뒤 다시 본다
        closeWith(created, NOTICE.timedOut);
      };
      created.cancelExpiry = deps.schedule(expire, (minutes + 1) * MINUTE_MS);
      if (disposed || epoch !== startEpoch) throw new Error('closed before send'); // 준비하는 사이에 연결이 끊김 → 보내지 않고 아래에서 정리
      const sent = await deps.rest.createMessage(targetChannel, buildApprovalMessage(card, mentions));
      created.channelId = sent.channelId;
      created.messageId = sent.id;
      if (created.closedText !== null) await safeEdit(created, buildResultMessage(card, created.closedText)); // 보내는 사이 앱에서 먼저 처리됨
      return 'sent';
    } catch (error) {
      const wasClosed = p !== null && p.closedText !== null;
      if (p !== null) end(p);
      // 채널에 보낼 권한이 없거나(403: 50013·50001) 채널이 없으면(404: 10003) 따로 남겨 원인을 알 수 있게 한다(그 밖은 일반 전송 실패).
      note(isChannelUnavailable(error) ? 'channel-unavailable' : 'send-failed');
      // 앱 화면의 카드는 그대로 남아야 하므로 코어 요청만 조용히 닫는다(30분 자동 거절이 앱 카드를 거절하지 않게).
      if (!wasClosed) { try { deps.core.onResolved(input.sessionId, event.approvalId, 'transport-failed'); } catch { /* 무시 */ } }
      return 'send-failed';
    }
  }

  async function handleInteraction(raw: unknown): Promise<void> {
    const receivedAt = deps.now();
    if (!isRecord(raw)) { note('bad-input'); return; }
    const id = str(raw['id']);
    const token = str(raw['token']);
    const type = raw['type'];
    const data = raw['data'];
    if (id === null || token === null || (type !== INTERACTION_TYPE.MESSAGE_COMPONENT && type !== INTERACTION_TYPE.MODAL_SUBMIT) || !isRecord(data)) { note('bad-input'); return; }
    const app = deps.applicationId();
    if (app === null || raw['application_id'] !== app) { note('bad-input'); return; }

    // 지정한 컨펌 채널만: 채널 ID가 설정과 정확히 같아야 한다(다른 채널·DM은 보낸 사람이 누구든 무시). 서버 맥락은 보낸 사람이 `member.user.id`, DM이면 `user.id`.
    const configured = deps.settings();
    if (!isSnowflake(configured?.channelId) || raw['channel_id'] !== configured.channelId) { note('not-channel'); return; }
    const member = raw['member'];
    const user = raw['user'];
    const fromMember = isRecord(member) && isRecord(member['user']) ? str(member['user']['id']) : null;
    const fromUser = isRecord(user) ? str(user['id']) : null;
    if ((fromMember === null && fromUser === null) || (fromMember !== null && fromUser !== null && fromMember !== fromUser)) { note('bad-input'); return; }
    const userId = (fromMember ?? fromUser)!;
    const allowed = configured.allowedUserIds;
    if (!Array.isArray(allowed) || !allowed.some((entry) => entry === userId)) { note('not-allowed'); return; }
    if (!deps.limits.interaction()) { note('rate-limited'); return; }
    if (await unified.handle(raw, userId, id, token, data)) return;

    const custom = parseCustomId(data['custom_id']);
    if (custom === null) { note('bad-input'); return; }
    const p = pending.get(custom.nonce);
    if (p === undefined || p.hash !== custom.hash || p.messageId === null) { note('stale'); return; }
    if (raw['channel_id'] !== p.channelId) { note('not-channel'); return; } // 카드를 올린 뒤 설정 채널이 바뀌었다면 옛 카드의 클릭은 받지 않는다
    const message = raw['message'];
    if (type === INTERACTION_TYPE.MESSAGE_COMPONENT && (!isRecord(message) || message['id'] !== p.messageId)) { note('stale'); return; }
    if (type === INTERACTION_TYPE.MESSAGE_COMPONENT ? custom.action === 'code' : custom.action !== 'code') { note('bad-input'); return; }
    if (p.finalizing) return;

    const ix = { id, token, receivedAt };
    p.finalizing = true;
    try {
      if (custom.action === 'deny') { await settle(ix, p, await deps.core.decide({ approvalId: p.approvalId, userId, decision: 'deny' })); return; }
      if (custom.action === 'allow' && (p.card.method === 'button'
        || (p.card.secondFactor === 'totp' && deps.isTotpSessionActive?.(userId) === true))) {
        await settle(ix, p, await deps.core.decide({ approvalId: p.approvalId, userId, decision: 'allow-once' }));
        return;
      }
      if (custom.action === 'allow') {
        if (!deps.limits.codeRequest(userId, p.approvalId)) {
          p.finalizing = false;
          note('rate-limited');
          await respond(ix, p, { type: CALLBACK_TYPE.DEFERRED_UPDATE_MESSAGE }, null);
          return;
        }
        if (p.card.secondFactor === 'totp') {
          p.finalizing = false;
          await respondModal(
            ix,
            p,
            (layout) => buildCodeModal(p.approvalId, p.nonce, layout, 'totp'),
            buildRetryMessage(p.card, NOTICE.codeLate),
          );
          return;
        }
        const issued = await deps.core.requestCode({ approvalId: p.approvalId, userId });
        if (issued.status !== 'issued') {
          const closed = decisionText(issued.status === 'disabled' ? 'disabled' : issued.status === 'forbidden' ? 'forbidden' : 'no-request');
          end(p);
          const body = buildResultMessage(p.card, issued.status === 'not-needed' ? NOTICE.codeUnavailable : closed.text);
          await respond(ix, p, { type: CALLBACK_TYPE.UPDATE_MESSAGE, data: body }, body);
          return;
        }
        p.finalizing = false;
        await respondModal(
          ix,
          p,
          (layout) => buildCodeModal(p.approvalId, p.nonce, layout),
          buildRetryMessage(p.card, NOTICE.codeLate),
        );
        return;
      }
      // 코드 입력 창 제출: 코드는 코어 `decide`로만 보낸다(여기서 비교하지 않는다).
      const code = readModalCode(data);
      if (code === null) { p.finalizing = false; note('bad-input'); return; }
      await settle(ix, p, await deps.core.decide({ approvalId: p.approvalId, userId, decision: 'allow-once', code }));
    } catch (error) {
      p.finalizing = false;
      throw error;
    }
  }

  return {
    offerUnified: unified.offer,
    resolveUnified: unified.resolveFromApp,
    closeUnified: unified.closeAll,
    offerApproval,
    handleInteraction,
    noteChallenge(payload) {
      if (typeof payload !== 'object' || payload === null || typeof payload.approvalId !== 'string') return;
      const p = findByApproval(typeof payload.sessionId === 'string' ? payload.sessionId : null, payload.approvalId);
      if (p === undefined) return;
      if (payload.state === 'locked') p.attemptsLeft = 0;
      else if ((payload.state === 'issued' || payload.state === 'wrong') && typeof payload.attemptsLeft === 'number') p.attemptsLeft = payload.attemptsLeft;
      // 코드(`code`)는 읽지도 저장하지도 않는다.
    },
    noteResolved(sessionId, approvalId, origin) {
      const p = findByApproval(sessionId, approvalId);
      if (p === undefined || p.finalizing || origin === 'remote-approval') return;
      // 코어의 자동 거절(응답 없음)도 채팅 쪽에서는 같은 해결 알림으로 보인다 → 자동 거절 시각 뒤이면 "시간 초과"로 안내한다.
      closeWith(p, deps.now() >= p.autoRejectAt - 2_000 ? NOTICE.timedOut : NOTICE.appHandled);
    },
    closeAll(text) {
      unified.closeAll();
      epoch += 1;
      for (const p of [...pending.values()]) {
        if (p.finalizing) continue;
        closeWith(p, text);
        try { deps.core.onResolved(p.sessionId, p.approvalId, 'transport-failed'); } catch { /* 무시 */ }
      }
    },
    noteTurnEnded(sessionId) {
      for (const p of [...pending.values()]) if (p.sessionId === sessionId && !p.finalizing) closeWith(p, NOTICE.turnEnded);
    },
    noteSessionEnded(sessionId) {
      for (const p of [...pending.values()]) if (p.sessionId === sessionId && !p.finalizing) closeWith(p, NOTICE.sessionEnded);
    },
    pendingCount: () => pending.size,
    dispose() {
      unified.closeAll();
      disposed = true;
      epoch += 1;
      for (const p of pending.values()) p.cancelExpiry();
      pending.clear();
    },
  };
}
