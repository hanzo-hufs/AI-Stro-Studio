/**
 * AI-Stro Beta 2.0.0 원격 클라이언트 전송 계층 공개 배럴
 */
export {
  base64ToBytes,
  buildHmacSigningPayload,
  buildRemoteHmacHeaders,
  bytesToHex,
  generateNonceHex,
  sha256HexWebCrypto,
  signRemoteRequestWebCrypto,
  type BuildHmacHeadersParams,
  type RemoteHmacHeaders,
  type RemoteRequestSigner,
} from './crypto-web';

export {
  DEFAULT_GIST_FETCH_TIMEOUT_MS,
  DEFAULT_GIST_FILENAME,
  DEFAULT_LAN_TIMEOUT_MS,
  DEFAULT_NAMED_TUNNEL_TIMEOUT_MS,
  DEFAULT_QUICK_TUNNEL_TIMEOUT_MS,
  decryptGistEndpointEnvelope,
  isAllowedRemoteUrl,
  isPrivateOrLoopbackHost,
  probeLanEndpoint,
  resolveRemoteEndpoint,
  type AllowedRemoteUrlOptions,
  type DecryptedGistEndpointPayload,
  type DecryptEnvelopeOptions,
  type GistEndpointEnvelope,
  type RemoteEndpointConfig,
  type RemoteEndpointMode,
  type RemoteHealthPayload,
  type ResolveEndpointDeps,
  type ResolvedEndpoint,
} from './endpoint-resolver';

export {
  MAX_RECONNECT_ATTEMPTS,
  createRemoteAistroBridge,
  type ResolveEndpointContext,
  type RemoteClientApkInfo,
  type RemoteClientApkTicket,
  type RemoteAistroBridge,
  type RemoteAistroBridgeOptions,
  type RemoteConnectionState,
  type RemoteConnectionStatus,
  type RemoteWebSocketFactory,
  type RemoteWebSocketLike,
} from './remote-bridge';

export {
  BOOTSTRAP_MODE_STORAGE_KEY,
  MOBILE_VIEWPORT_MAX_WIDTH,
  clearRemoteMode,
  isMobileViewport,
  loadBootstrapMode,
  sanitizeRemoteProfileMeta,
  saveBootstrapMode,
  type AppConnectionMode,
  type BootstrapModeState,
  type RemoteConnectionProfileMeta,
  type StorageLike,
} from './bootstrap-mode';

export {
  createDesktopRemoteSession,
  pairWithRemoteHost,
  probePairedLanEndpoint,
  type RemoteBridgeAuth,
  type RemotePairedCredentials,
} from './remote-session';

export { createNativeSecureCredentialStore, type SecureVaultPluginLike } from './secure-credential-store';
