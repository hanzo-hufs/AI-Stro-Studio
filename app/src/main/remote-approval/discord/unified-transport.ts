import { createUnifiedConfirmBroker, type UnifiedDecision, type UnifiedItem, type UnifiedResult } from '../unified-confirm';
import { buildUnifiedMessage, buildUnifiedModal, CALLBACK_TYPE, INTERACTION_TYPE, isSnowflake, mentionIds, NOTICE, readUnifiedModal } from './messages';
import type { OfferResult, TransportDeps } from './transport';

interface Posted {
  readonly item: UnifiedItem;
  readonly channelId: string;
  readonly factor: 'pc-code' | 'totp';
  messageId: string | null;
  closed: string | null;
  modal?: { nonce: string; userId: string; action: 'free' | 'allow' };
  deciding: boolean;
}

const RESULT: Readonly<Record<UnifiedResult, string>> = {
  accepted: '✅ 처리했습니다.',
  denied: '⏸ 거부 또는 보류했습니다.',
  'wrong-code': '❌ 확인 코드가 맞지 않거나 이미 사용됐습니다. 다시 시도하세요.',
  locked: '🔒 시도 횟수를 초과했습니다. 앱 화면에서 처리하세요.',
  unavailable: NOTICE.codeUnavailable,
  closed: 'ℹ️ 이미 처리되었거나 만료된 요청입니다.',
  forbidden: '⛔ 허용된 계정이 아닙니다.',
  invalid: '⚠️ 입력을 확인해 주세요.',
  failed: '⚠️ 앱에 전달하지 못했습니다. 앱 화면에서 확인하세요.',
};

export function createUnifiedTransport(deps: TransportDeps) {
  const cards = new Map<string, Posted>();
  const byKey = new Map<string, string>();
  const forget = (nonce: string, card: Posted) => {
    cards.delete(nonce);
    if (byKey.get(card.item.key) === nonce) byKey.delete(card.item.key);
  };
  const edit = async (nonce: string, card: Posted, message: string) => {
    if (!card.messageId) return;
    await deps.rest.editMessage(card.channelId, card.messageId, buildUnifiedMessage(card.item, nonce, [], message)).catch(() => undefined);
  };
  const broker = createUnifiedConfirmBroker({
    settings: deps.settings, now: deps.now, schedule: deps.schedule,
    ...(deps.unified?.verifyTotp ? { verifyTotp: deps.unified.verifyTotp } : {}),
    ...(deps.unified?.totpSession ? { totpSession: deps.unified.totpSession } : {}),
    ...(deps.unified?.challenge ? { challenge: deps.unified.challenge } : {}),
    onClose: (key, cause) => {
      const nonce = byKey.get(key);
      const card = nonce === undefined ? undefined : cards.get(nonce);
      if (!card || !nonce) return;
      card.closed = cause === 'app' ? NOTICE.appHandled : cause === 'expired' ? '⌛ 확인 시간이 지났습니다.' : NOTICE.disconnected;
      forget(nonce, card);
      void edit(nonce, card, card.closed);
    },
  });

  async function offer(item: UnifiedItem): Promise<OfferResult> {
    const cfg = deps.settings();
    if (!deps.unified || cfg?.enabled !== true || cfg.unifiedConfirm === false || !isSnowflake(cfg.channelId)) return 'disabled';
    if (byKey.has(item.key)) return 'duplicate';
    const users = mentionIds(cfg.allowedUserIds);
    if (users.length === 0) return 'disabled';
    const factor = broker.open(item);
    if (factor === null) return 'unavailable';
    const nonce = deps.nonce();
    const card: Posted = { item, channelId: cfg.channelId, factor, messageId: null, closed: null, deciding: false };
    cards.set(nonce, card);
    byKey.set(item.key, nonce);
    try {
      const posted = await deps.rest.createMessage(card.channelId, buildUnifiedMessage(item, nonce, users));
      if (posted.channelId !== card.channelId) throw new Error('다른 채널에 응답했습니다.');
      card.messageId = posted.id;
      if (card.closed) await edit(nonce, card, card.closed);
      return 'sent';
    } catch {
      if (cards.get(nonce) === card) broker.cancel(item.key);
      forget(nonce, card);
      return 'send-failed';
    }
  }

  async function handle(raw: Record<string, unknown>, userId: string, id: string, token: string, data: Record<string, unknown>): Promise<boolean> {
    const custom = data.custom_id;
    if (typeof custom !== 'string' || !custom.startsWith('uc1:')) return false;
    const match = /^uc1:([a-f0-9]{12}):(allow|deny|free|[0-5]|form-([a-f0-9]{12}))$/.exec(custom);
    if (!match || deps.settings()?.unifiedConfirm === false) return true;
    const [, nonce, action, modalNonce] = match;
    const card = cards.get(nonce!);
    if (!card?.messageId || card.channelId !== raw.channel_id || card.deciding) return true;
    const modalSubmit = raw.type === INTERACTION_TYPE.MODAL_SUBMIT;
    if (modalSubmit !== Boolean(modalNonce)) return true;
    if (!modalSubmit && (!raw.message || typeof raw.message !== 'object' || (raw.message as { id?: unknown }).id !== card.messageId)) return true;

    let decision: UnifiedDecision;
    let code: string | undefined;
    const activeTotp = card.factor === 'totp' && deps.isTotpSessionActive?.(userId) === true;
    if (modalSubmit) {
      const modal = card.modal;
      if (!modal || modal.nonce !== modalNonce || modal.userId !== userId) return true;
      delete card.modal;
      const fields = readUnifiedModal(data);
      code = fields.code;
      decision = modal.action === 'free' ? { action: 'free', text: fields.answer ?? '' } : { action: 'allow' };
    } else if (action === 'free' || (action === 'allow' && card.item.kind === 'gate' && !activeTotp)) {
      if (!deps.limits.codeRequest(userId, card.item.key)) return true;
      const ready = broker.requestCode(card.item.key, userId);
      if (!ready) {
        await deps.rest.respondInteraction(id, token, { type: 4, data: { content: NOTICE.codeUnavailable, flags: 64, allowed_mentions: { parse: [] } } },
          { maxRetries: 0, timeoutMs: 2500 }).catch(() => undefined);
        return true;
      }
      const modalId = deps.nonce();
      card.modal = { nonce: modalId, userId, action };
      const customId = 'uc1:' + nonce + ':form-' + modalId;
      const sendModal = (layout: 'label' | 'action-row') => deps.rest.respondInteraction(
        id,
        token,
        {
          type: CALLBACK_TYPE.MODAL,
          data: buildUnifiedModal(customId, action === 'free', card.factor, action === 'free' && activeTotp, layout),
        },
        { maxRetries: 0, timeoutMs: 2500 },
      );
      try {
        await sendModal('label');
      } catch (error) {
        const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
        let failed: unknown = error;
        let recovered = false;
        if (status === 400) {
          try {
            await sendModal('action-row');
            recovered = true;
          } catch (fallbackError) {
            failed = fallbackError;
          }
        }
        if (!recovered) {
          delete card.modal;
          deps.onError?.('remote.discord.modal', failed);
          const body = buildUnifiedMessage(card.item, nonce!);
          await deps.rest.editMessage(card.channelId, card.messageId, {
            ...body,
            content: body.content + '\n→ ⚠️ 입력 창을 열지 못했습니다. 다시 시도하거나 앱 화면에서 처리하세요.',
          }).catch(() => undefined);
        }
      }
      return true;
    } else {
      decision = action === 'allow' || action === 'deny' ? { action } : { action: 'option', index: Number(action) };
    }

    card.deciding = true;
    try {
      // 앱의 모델 전환이나 배정이 오래 걸려도 Discord 응답 기한과 분리한다.
      const resultPromise = broker.decide(card.item.key, userId, decision, code);
      const ack = deps.rest.respondInteraction(id, token, { type: CALLBACK_TYPE.DEFERRED_UPDATE_MESSAGE }, { maxRetries: 0, timeoutMs: 2500 }).catch(() => undefined);
      const result = await resultPromise;
      await ack;
      if (result === 'wrong-code' || result === 'unavailable' || result === 'invalid' || result === 'forbidden') {
        if (!card.closed) {
          const body = buildUnifiedMessage(card.item, nonce!);
          await deps.rest.editMessage(card.channelId, card.messageId, { ...body, content: body.content + '\n→ ' + RESULT[result] }).catch(() => undefined);
        }
      } else if (!card.closed) {
        forget(nonce!, card);
        await edit(nonce!, card, RESULT[result]);
      }
    } finally {
      card.deciding = false;
    }
    return true;
  }
  return { offer, handle, resolveFromApp: broker.resolveFromApp, closeAll: broker.closeAll };
}
