/**
 * TASK-485: Beta 2.0.0 원격 호스트 순수 코어 공개 진입점.
 */
export {
  BruteForceLockout,
  DEFAULT_LOCKOUT_DURATION_MS,
  DEFAULT_LOCKOUT_MAX_FAILURES,
  DEFAULT_LOCKOUT_MAX_KEYS,
  GIST_ENDPOINT_ALGORITHM,
  GIST_ENDPOINT_VERSION,
  NONCE_REPLAY_MAX_ENTRIES,
  NONCE_REPLAY_TTL_MS,
  NonceReplayGuard,
  REMOTE_REQUEST_HEADERS,
  REMOTE_TIMESTAMP_TOLERANCE_SEC,
  buildRemoteRequestSignatureBase,
  decryptGistEndpointPayload,
  deriveGistHostId,
  encryptGistEndpointPayload,
  sha256Hex,
  signRemoteRequest,
  verifyRemoteRequest,
} from './crypto-auth.js';
export type {
  BruteForceFailureState,
  BruteForceLockoutOptions,
  EncryptGistPayloadInput,
  GistEndpointEnvelope,
  GistEndpointPlaintext,
  HeaderValue,
  NonceReplayGuardOptions,
  RemoteRequestSignatureInput,
  RemoteVerificationFailureReason,
  RemoteVerificationResult,
  SecretKeyInput,
  VerifyRemoteRequestInput,
} from './crypto-auth.js';

export {
  REMOTE_EVENT_ALLOW_CHANNELS,
  REMOTE_EVENT_BLOCKED_CHANNELS,
  REMOTE_INVOKE_ALLOW_CHANNELS,
  REMOTE_INVOKE_LOCAL_ONLY_CHANNELS,
  REMOTE_INVOKE_TOTP_CHANNELS,
  REMOTE_READONLY_INVOKE_CHANNELS,
  REMOTE_SAFE_GLOBAL_SETTINGS_FIELDS,
  REMOTE_SEND_ALLOW_CHANNELS,
  REMOTE_SEND_CONDITIONAL_CHANNELS,
  classifyRemoteInvokeChannel,
  classifyRemoteSendChannel,
  isRemoteEventAllowed,
  isRemoteReadonlyChannel,
  normalizeDeviceTrustTier,
} from './rpc-policy.js';
export type { DeviceTrustTier, RemoteRpcPolicy } from './rpc-policy.js';

export {
  DEFAULT_EVENT_RING_MAX_AGE_MS,
  DEFAULT_EVENT_RING_MAX_ENTRIES,
  EventRingBuffer,
} from './event-ring-buffer.js';
export type {
  EventReplayResult,
  EventRingBufferOptions,
  RemoteEventRecord,
} from './event-ring-buffer.js';

export {
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_REMOTE_HOST_BIND,
  DEFAULT_REMOTE_HOST_VERSION,
  createRemoteHostServer,
} from './server.js';
export type {
  PairingExchangeResult,
  RemoteHostAddress,
  RemoteHostServer,
  RemoteHostServerDeps,
  TokenRefreshResult,
} from './server.js';

export { DeviceStore } from './device-store.js';
export type { DeviceInfo, DeviceStoreOptions, StoredDevice } from './device-store.js';

export { CloudflareTunnelManager } from './tunnel-manager.js';
export type { CloudflareTunnelOptions, TunnelProcess } from './tunnel-manager.js';

export { GIST_FILENAME, GistDirectory } from './gist-directory.js';
export type { EndpointEnvelope } from './gist-directory.js';

export * from './auto-setup.js';
export { createRemoteHostService, detectTailscaleIpv4 } from './service.js';
export { createVoiceBrainstormRunner } from './voice-brainstorm-runner.js';
export type { VoiceBrainstormCompleteRequest, VoiceBrainstormCompleteResult } from './voice-brainstorm-runner.js';
export type {
  RemoteHostBeginPairingOptions,
  RemoteHostGistConfig,
  RemoteHostPairingOffer,
  RemoteHostPersistence,
  RemoteHostService,
  RemoteHostServiceDeps,
  RemoteHostStatus,
  RemoteHostTunnelConfig,
} from './service.js';

export { USB_PAIR_PACKAGE_IDS, buildUsbPairDeepLink, runUsbPair } from './usb-pair.js';
export type { UsbPairParams, UsbPairResult, UsbPairPackageId } from './usb-pair.js';

export { createRemoteHostSecretPersistence, summarizeRemoteHostDevices } from './secret-persistence.js';
export type { RemoteHostEncryption, RemoteHostSnapshot } from './secret-persistence.js';

export { evaluateRemoteHostPrerequisites, probeCloudflaredBinary } from './prerequisites.js';
export type {
  CloudflaredExecFileFn,
  CloudflaredExecOptions,
  CloudflaredProbeResult,
  EvaluateRemoteHostPrerequisitesInput,
  ProbeCloudflaredOptions,
} from './prerequisites.js';

export {
  DEFAULT_APPROVAL_MAX_ENTRIES,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_COMMANDER_LEASE_TTL_MS,
  DEFAULT_IDEMPOTENCY_MAX_ENTRIES,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  ESTOP_CHANNEL,
  createAtomicApprovalGate,
  createCommanderLease,
  createIdempotencyWindow,
  detectRemoteProjectOverlap,
  normalizeGitRemoteUrl,
} from './traffic-control.js';
export type {
  AcquireExclusiveResult,
  ApprovalActor,
  AtomicApprovalGate,
  AtomicApprovalGateOptions,
  AtomicApprovalResult,
  CommanderHolder,
  CommanderLease,
  CommanderLeaseMode,
  CommanderLeaseOptions,
  CommanderLeaseState,
  CommanderWriteDecision,
  CommanderWriteInput,
  DetectRemoteProjectOverlapInput,
  IdempotencyCheckResult,
  IdempotencyWindow,
  IdempotencyWindowOptions,
  LocalProjectIdentity,
  ReclaimByHostResult,
  RemoteProjectIdentity,
  RemoteProjectOverlapResult,
  SenderMeta,
} from './traffic-control.js';

export { createRemoteClientSessionStore, type RemoteClientSavedSession } from './client-session-store.js';
