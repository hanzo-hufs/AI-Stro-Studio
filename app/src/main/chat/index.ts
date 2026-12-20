export { ChatService, requiresHighCostApproval, type ChatServiceDeps } from './chat-service';
export { createProtocolDriverFactory } from './driver-factory';
export {
  attachmentsDir, stageChatImage, MAX_STAGED_IMAGE_BYTES, matchesImageMagic, type AllowedImageMime, type StageImageResult,
  inspectAttachmentPath, inspectAttachmentPaths, pickAndInspectAttachments, prepareAttachmentParts, refreshAttachmentMissing, secretWarningFor,
} from './attachments';
