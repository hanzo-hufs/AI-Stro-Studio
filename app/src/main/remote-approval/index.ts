/**
 * TASK-118: 임시 장치 원격 승인 모듈의 공개 표면.
 * 일회용 토큰은 검증 함수만 내보낸다 — 토큰을 만드는 쪽은 `service.ts` 안에서만 쓰인다.
 */
export { createChallengeStore, generateCode, CODE_ALPHABET, CODE_LENGTH, CODE_MAX_WRONG, CODE_VALID_MS, type ChallengeStore } from './challenge';
export { classifyRemoteApproval, deriveRemoteReasons, type RemoteClassification, type RemoteMethod } from './policy';
export {
  createRemoteApprovalService,
  type RemoteApprovalAuditRecord, type RemoteApprovalService, type RemoteApprovalServiceDeps, type RemoteAuditEvent,
  type RemoteCodeResult, type RemoteDecision, type RemoteDecisionRequest, type RemoteDecisionResult, type RemoteOpenRequest, type RemoteOpenResult,
  type SendNoticeResult,
} from './service';
export {
  NOTICE_COOLDOWN_MS, NOTICE_MAX_CHARS, NOTICE_PER_MINUTE, buildDiscordNoticeMessage, createDiscordNoticeLimiter, extractDiscordNotices,
  normalizeDiscordNotice, redactSecrets,
  type DiscordNoticeDirective, type DiscordNoticeLevel, type DiscordNoticeLimiter, type DiscordNoticeMessage, type DiscordNoticeVerdict,
} from './discord-notice';
export { consumeRemoteApprovalToken, type RemoteApprovalGrant, type RemoteApprovalToken } from './token';
export type { RemoteApprovalSettings } from '../../../contracts/ipc-channels';
export { createTotpStore } from './totp-store';
export { createUnifiedConfirmBroker, extractUserChoiceBlock, type UnifiedItem } from './unified-confirm';
export {
  createHeadChatBridge, formatReplyChunks, headChatChannel, parseDiscordCallMarker, resolveProjectApprovalChannel, resolveProjectChatChannel,
  type DiscordCallMarker, type HeadChatAuditRecord, type HeadChatBridge,
} from './discord/head-chat-bridge';
