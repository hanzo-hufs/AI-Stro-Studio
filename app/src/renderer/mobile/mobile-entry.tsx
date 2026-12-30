/**
 * AI-Stro Beta 2.0.0 Android(Capacitor) 모바일 앱 단독 진입점 (`DEC-33` 인라인 스타일·문자열 이벤트 0건)
 *
 * - 미연결: `RemoteConnectModal`로 QR 페어링 페이로드/6자리 코드와 수동 호스트 연결 화면을 제공한다.
 * - 연결됨: `createRemoteAistroBridge` + `createMobilePushRouter` + `Nocturne` 5탭 `MobileShell` · `<PixelBot />` 2D 오피스 ·
 *   부서 직접 개입 `MobileDeptChatSheet` · `MobileApprovalSheet`(신뢰 등급 연동) · `MobileSettingsTab`을 실배선한다.
 * - Electron 데스크톱 렌더러(`main.tsx` · `App.tsx` · `vite.config.ts`)와 코드·번들·의존성을 공유하지 않는다.
 */
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { CliId } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type {
  AiStroIpcBridge,
  DesignLexiconPackId,
  GlobalAppSettings,
  IpcInvokeMap,
  PreviewEntry,
  ProjectRoleSpec,
  ProjectSummary,
  RemoteQueuedChatItem,
} from '../../../contracts/ipc-channels';
import type { PreviewKind } from '../../../contracts/preview-viewer';
import type { ChatPathAttachment } from '../../../contracts/protocol-engine';
import {
  DeepLinkConfirmBanner,
  RemoteConnectModal,
  decodePairingDeepLinkUrl,
  deepLinkBannerAddress,
  deepLinkRequiresConfirmation,
  readRecentRemoteHost,
  rememberRecentRemoteHost,
  type ParsedPairingQrPayload,
  type RemotePairingSubmitPayload,
} from '../components/remote/RemoteConnectModal';
import { RemotePcSettingsSection } from '../components/remote/RemotePcSettingsSection';
import { registerAndroidBackHandler } from '../remote/android-back';
import { nowPcIso } from '../remote/pc-clock';
import {
  MobileApprovalSheet,
  type MobileApprovalDecision,
  type MobileApprovalItem,
} from '../components/mobile/MobileApprovalSheet';
import {
  MobileChatComposer,
  MobileChatMessageList,
  MobileDeptChatSheet,
  MobileQueuedMessageList,
  extractInlineThinkingBlocks,
  useMobileChatScroll,
  type MobileDeptChatMessage,
  type MobileFoldedStep,
} from '../components/mobile/MobileDeptChatSheet';
import {
  buildMobileChatSendParts,
  stageMobileImages,
  type PreparedMobileImage,
} from './mobile-image-upload';
import { MobileWorkTreeView } from '../components/mobile/MobileWorkTreeView';
import { MobilePreviewViewer, type MobilePreviewPayload } from '../components/mobile/MobilePreviewViewer';
import {
  DEV_SOURCE_HTML_GUIDANCE,
  INLINE_HTML_LIMIT_MESSAGE,
  InlineHtmlLimitError,
  MAX_INLINE_HTML_BYTES,
  classifyTabletPreviewSupport,
  inlineLocalHtmlAssets,
  isDevSourceHtml,
  parseDelimitedTable,
  previewImageMimeFromExtension,
  toPreviewBytes,
  utf8ByteLength,
} from '../tablet/tablet-preview';
import type { MobileOfficeDesk, MobileOfficeDeskStatus } from '../components/mobile/MobileOfficeView';
import {
  resolveConnectionRouteKind,
  resolveConnectionRouteLabel,
  MobileApkUpdateSection,
  MobileSettingsTab,
  type MobileDeptCardDisplayMode,
  type MobileDeviceTrustTier,
  type MobilePushPreferences,
  type MobileThemeMode,
} from '../components/mobile/MobileSettingsTab';
import {
  MobileShell,
  type MobileProjectOption,
  type MobileTabId,
} from '../components/mobile/MobileShell';
import {
  createRemoteAistroBridge,
  type RemoteAistroBridge,
  type RemoteConnectionState,
} from '../remote';
import {
  AUTH_REFRESH_PATH,
  MANUAL_PAIRING_GUIDANCE,
  probePairedLanEndpoint,
  refreshPairedTokens,
  resolvePairedEndpoint,
  requestRemotePairing as requestMobilePairing,
  type RemotePairedCredentials as MobilePairedCredentials,
} from '../remote/remote-session';
export {
  AUTH_REFRESH_PATH,
  MANUAL_PAIRING_GUIDANCE,
  PAIR_EXCHANGE_PATH,
  requestRemotePairing as requestMobilePairing,
  type RemotePairedCredentials as MobilePairedCredentials,
} from '../remote/remote-session';
import { consumePendingPairUrl, createNativeSecureCredentialStore } from '../remote/secure-credential-store';
import {
  createMobilePushRouter,
  ensureAndroidNotificationPermission,
  readPushCategoryPreferences,
  toLegacyPushPreferences,
  writePushCategoryPreferences,
  type PushCategoryPreferences,
} from './push-notifications';
import {
  readKeepAliveEnabled,
  startKeepAlive,
  stopKeepAlive,
  writeKeepAliveEnabled,
} from '../remote/background-keepalive';
import { stripInternalBackendMarkers } from '../logic/backend-markers';
import { roleSlotReplacements } from '../logic/roles';
import type { VoiceProjectContext } from '../logic/voice-brainstorm/role-charter';
import type { VoiceBrainstormMode } from '../logic/voice-brainstorm/types';
import {
  HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE,
  addOfflineVoiceIdea,
  formatIdeaInboxForHead,
  loadOfflineVoiceIdeas,
  removeOfflineVoiceIdea,
  removeOfflineVoiceIdeas,
  subscribeOfflineVoiceIdeas,
  updateOfflineVoiceIdea,
  type OfflineVoiceIdeaItem,
} from '../logic/voice-brainstorm/idea-inbox';
import { loadVoiceBrainstormPrefs, subscribeVoiceBrainstormPrefs } from '../components/voice/voice-brainstorm-prefs';
import {
  APP_VERSION,
  DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  resolveExperimentalDesignLexicon,
  resolveExperimentalDesignLexiconPacks,
} from '../logic/settings';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/v20-remote-mobile.css';

export const THEME_CLASS_NOCTURNE = 'theme-nocturne';
export const THEME_CLASS_PAPER = 'theme-paper';
export const LOCAL_MODE_UNAVAILABLE_GUIDANCE =
  '이 기기는 Android 모바일 앱입니다. 로컬 메인 PC 모드는 데스크톱 앱에서만 사용할 수 있습니다.';

export const SESSION_REVOKED_GUIDANCE =
  '저장된 연결이 만료되었거나 집 PC에서 이 기기가 해제되었습니다. QR 코드로 다시 로그인해 주세요.';
export const LOGOUT_CLEAR_FAILED_GUIDANCE =
  '연결은 끊었지만 저장된 연결 정보를 지우지 못했습니다. 집 PC의 연결된 기기 목록에서 이 기기를 해제해 주세요.';

const INITIAL_CONNECTION_STATE: RemoteConnectionState = {
  status: 'disconnected',
  endpoint: null,
  lastSeq: 0,
  reconnectAttempt: 0,
  lastError: null,
};

const KEEP_ALIVE_RESTORE_TITLE = 'AI-Stro 원격 연결 유지 중';

/** 앱 시작·원격 연결 때 저장된 백그라운드 유지가 켜져 있으면 포그라운드 서비스를 다시 켠다. */
export function restoreBackgroundKeepAliveIfEnabled(): void {
  if (readKeepAliveEnabled()) void startKeepAlive(KEEP_ALIVE_RESTORE_TITLE);
}

const MOBILE_AUTO_SCROLL_STORAGE_KEY = 'aistro.mobile.autoScroll';
const MOBILE_DEPT_CARD_MODE_STORAGE_KEY = 'aistro.mobile.deptCardDisplayMode';
export const DESIGN_LEXICON_SYNCED_STORAGE_KEY = 'aistro:design-lexicon-synced:v2';

export interface StoredDesignLexiconSync {
  readonly enabled: boolean;
  readonly packs: readonly DesignLexiconPackId[];
}

export function readStoredDesignLexiconSync(): StoredDesignLexiconSync {
  const fallback: StoredDesignLexiconSync = {
    enabled: false,
    packs: DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  };
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(DESIGN_LEXICON_SYNCED_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { enabled?: unknown; packs?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      enabled: parsed.enabled === true,
      packs: resolveExperimentalDesignLexiconPacks({
        experimentalDesignLexiconPacks: Array.isArray(parsed.packs)
          ? (parsed.packs as DesignLexiconPackId[])
          : undefined,
      }),
    };
  } catch {
    return fallback;
  }
}

export function writeStoredDesignLexiconSync(value: StoredDesignLexiconSync): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      DESIGN_LEXICON_SYNCED_STORAGE_KEY,
      JSON.stringify({
        enabled: value.enabled === true,
        packs: [...value.packs],
      }),
    );
  } catch {
    // 저장소 접근 불가 환경은 메모리 상태만 유지
  }
}

function readStoredAutoScroll(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem(MOBILE_AUTO_SCROLL_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function writeStoredAutoScroll(value: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(MOBILE_AUTO_SCROLL_STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // 저장소 접근 불가 환경은 메모리 상태만 유지
  }
}

function readStoredDeptCardDisplayMode(): MobileDeptCardDisplayMode {
  if (typeof localStorage === 'undefined') return 'office2d';
  try {
    return localStorage.getItem(MOBILE_DEPT_CARD_MODE_STORAGE_KEY) === 'cards' ? 'cards' : 'office2d';
  } catch {
    return 'office2d';
  }
}

function writeStoredDeptCardDisplayMode(mode: MobileDeptCardDisplayMode): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(MOBILE_DEPT_CARD_MODE_STORAGE_KEY, mode);
  } catch {
    // 저장소 접근 불가 환경은 메모리 상태만 유지
  }
}

const CLI_DISPLAY_LABEL: Readonly<Record<CliId, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Gemini',
  copilot: 'Copilot',
  deepseek: 'DeepSeek',
  grok: 'Grok',
};

const MAX_MESSAGES_PER_DEPT = 120;

/** Capacitor LocalNotifications 플러그인의 최소 계약(미설치 웹 빌드에서도 타입만으로 동작). */
export interface LocalNotificationsPluginLike {
  createChannel(channel: { id: string; name: string; importance: 3 | 5 }): Promise<void>;
  schedule(options: {
    notifications: { id: number; title: string; body: string; channelId: string }[];
  }): Promise<void>;
  checkPermissions?: () => Promise<{ display?: string }>;
  requestPermissions?: () => Promise<{ display?: string }>;
}

export interface RemoteHostStatusSnapshot {
  readonly bootId?: string;
  readonly currentSeq: number;
  readonly estop?: boolean;
}

export interface MobileApprovalEntry {
  readonly sessionId: string;
  readonly approvalId: string;
  readonly title: string;
  readonly detail: string;
  readonly kind: string;
  readonly createdAt: string;
  readonly requiresTotp?: boolean;
}

export interface MobileRemoteConnection {
  readonly credentials: MobilePairedCredentials;
  readonly bridge: RemoteAistroBridge;
  readonly pushRouter: ReturnType<typeof createMobilePushRouter>;
  readonly hostLabel: string;
  readonly hostId: string;
  setResyncHandler(handler: ((currentSeq: number) => void) | null): void;
  setHostStatusHandler(handler: ((status: RemoteHostStatusSnapshot) => void) | null): void;
  ensureNotificationPermission(): ReturnType<typeof ensureAndroidNotificationPermission>;
}

export interface MobileConnectionDeps {
  readonly fetchImpl?: typeof fetch;
  readonly platform?: string;
  /** 원격 호스트가 에뮬레이터 프레임을 보낼 대상을 고르는 값. 없으면 전화로 본다. */
  readonly clientClass?: 'phone' | 'tablet' | 'desktop';
  readonly nowMs?: () => number;
  readonly totpPrompt?: (channel: string, reason: string) => Promise<string | null>;
  readonly localNotifications?: LocalNotificationsPluginLike;
  /** 6카테고리 수신 설정. 라우터가 이벤트마다 이 값을 읽는다. */
  readonly getPushPreferences?: () => PushCategoryPreferences;
  readonly onSendError?: (channel: string, error: Error) => void;
  readonly onResyncRequired?: (currentSeq: number) => void;
  readonly onHostStatus?: (status: RemoteHostStatusSnapshot) => void;
  /** 토큰이 교체될 때마다 새 자격 증명을 받는다(이전 갱신 토큰을 다시 쓰면 호스트가 기기를 폐기한다). */
  readonly onCredentialsUpdated?: (next: MobilePairedCredentials) => void | Promise<void>;
  /** 호스트가 갱신을 확정 거부했을 때(만료·기기 폐기)만 호출한다. 네트워크 오류·잠금에는 호출하지 않는다. */
  readonly onSessionRevoked?: () => void;
}

export interface MobileAppRootProps extends MobileConnectionDeps {
  readonly initialDeviceName?: string;
  readonly initialConnection?: MobileRemoteConnection | null;
  readonly initialProjects?: readonly ProjectSummary[];
  readonly initialApprovals?: readonly MobileApprovalEntry[];
  readonly initialDeptMessagesById?: Readonly<Record<string, readonly MobileDeptChatMessage[]>>;
  readonly initialQueuedByDesk?: Readonly<Record<string, readonly RemoteQueuedChatItem[]>>;
  readonly initialPreviews?: readonly PreviewEntry[];
  readonly initialPreviewPayload?: MobilePreviewPayload | null;
  readonly initialTrustTier?: MobileDeviceTrustTier;
  readonly initialTheme?: MobileThemeMode;
  readonly initialTab?: MobileTabId;
}

function resolveLocalNotificationsPlugin(): LocalNotificationsPluginLike | undefined {
  const capacitor = (globalThis as {
    readonly Capacitor?: { readonly Plugins?: Readonly<Record<string, unknown>> };
  }).Capacitor;
  const plugin = capacitor?.Plugins?.LocalNotifications;
  if (!plugin || typeof plugin !== 'object') return undefined;
  const candidate = plugin as Partial<LocalNotificationsPluginLike>;
  if (typeof candidate.createChannel !== 'function' || typeof candidate.schedule !== 'function') {
    return undefined;
  }
  return candidate as LocalNotificationsPluginLike;
}

/**
 * 보안 저장소 쓰기를 순서대로 처리하고 현재 연결 세션의 저장만 허용한다.
 * 로그아웃·재페어링 뒤 늦게 끝난 토큰 갱신이 지운 자격 증명을 되살리지 못한다.
 */
export function createCredentialKeeper(
  store: Pick<ReturnType<typeof createNativeSecureCredentialStore>, 'load' | 'save' | 'clear'>,
) {
  let current = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T,>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job);
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    begin: () => ++current,
    isCurrent: (session: number) => session === current,
    load: () => enqueue(() => store.load()),
    save: (session: number, credentials: MobilePairedCredentials): Promise<boolean> =>
      enqueue(async () => session === current && store.save(credentials)).catch(() => false),
    /** 저장값을 지운다. 지우지 못하면 false. */
    clear(): Promise<boolean> {
      current += 1;
      return enqueue(() => store.clear()).then(() => true, () => false);
    },
  };
}

/**
 * 페어링이 끝난 기기 자격 증명으로 원격 브리지와 모바일 푸시 라우터를 조립한다.
 * 비밀 값(deviceSecret · accessToken · refreshToken)은 메모리에만 두고, 저장은 `onCredentialsUpdated`를 받은 쪽이 맡는다.
 */
export function createMobileRemoteConnection(
  credentials: MobilePairedCredentials,
  deps: MobileConnectionDeps = {},
): MobileRemoteConnection {
  let currentCredentials = { ...credentials };
  const tokens = { accessToken: credentials.accessToken, refreshToken: credentials.refreshToken };
  const sessionDeps = {
    ...deps,
    onEndpointResolved: (resolved: Awaited<ReturnType<typeof resolvePairedEndpoint>>) => {
      const lanUrl = resolved.mode === 'lan' ? resolved.url : currentCredentials.lanUrl;
      const tailscaleUrl = resolved.mode === 'tailscale' ? resolved.url : currentCredentials.tailscaleUrl;
      if (resolved.url === currentCredentials.baseUrl && lanUrl === currentCredentials.lanUrl
        && tailscaleUrl === currentCredentials.tailscaleUrl) return;
      currentCredentials = {
        ...currentCredentials,
        baseUrl: resolved.url,
        ...(lanUrl !== undefined ? { lanUrl } : {}),
        ...(tailscaleUrl !== undefined ? { tailscaleUrl } : {}),
      };
      void Promise.resolve(deps.onCredentialsUpdated?.({ ...currentCredentials, ...tokens })).catch(() => undefined);
    },
  };
  const resolveEndpoint = (context?: { readonly preferFallback?: boolean }) =>
    resolvePairedEndpoint(currentCredentials, currentCredentials.deviceSecret, {
      ...sessionDeps,
      ...(context?.preferFallback ? { skipLan: true } : {}),
    });
  const probePreferredLan = () =>
    probePairedLanEndpoint(currentCredentials, currentCredentials.deviceSecret, sessionDeps);
  const localNotifications = deps.localNotifications ?? resolveLocalNotificationsPlugin();
  const pushRouter = createMobilePushRouter({
    ...(localNotifications ? { localNotifications } : {}),
    hostId: credentials.hostId,
    ...(deps.getPushPreferences ? { getPreferences: deps.getPushPreferences } : {}),
  });

  // 갱신 토큰은 1회용이므로 동시에 만료된 호출은 갱신 한 번을 함께 기다린다.
  let refreshing: Promise<boolean> | null = null;
  const refreshTokens = async (): Promise<boolean> => {
    const baseFetch = deps.fetchImpl ?? globalThis.fetch;
    let status = 0;
    const refreshed = await refreshPairedTokens(currentCredentials, tokens, {
      ...sessionDeps,
      fetchImpl: async (input, init) => {
        const response = await baseFetch(input, init);
        if (String(input).endsWith(AUTH_REFRESH_PATH)) status = response.status;
        return response;
      },
    });
    if (refreshed) {
      await Promise.resolve(deps.onCredentialsUpdated?.({ ...currentCredentials, ...tokens })).catch(() => undefined);
    }
    // 401: 갱신 토큰 거부, 404: 호스트가 모르는(폐기된) 기기.
    else if (status === 401 || status === 404) deps.onSessionRevoked?.();
    return refreshed;
  };

  let resyncHandler: ((currentSeq: number) => void) | null = null;
  let hostStatusHandler: ((status: RemoteHostStatusSnapshot) => void) | null = null;
  let pendingResync: number | null = null;
  let lastHostStatus: RemoteHostStatusSnapshot | null = null;

  const bridge = createRemoteAistroBridge({
    getEndpoint: () => resolveEndpoint(),
    resolveEndpoint,
    probePreferredLan,
    reconnectOnResume: true,
    deviceId: credentials.deviceId,
    deviceSecret: credentials.deviceSecret,
    getAccessToken: async () => tokens.accessToken,
    onAuthExpired: () => {
      refreshing ??= refreshTokens().finally(() => { refreshing = null; });
      return refreshing;
    },
    onTotpPrompt: deps.totpPrompt ?? (async () => null),
    onResyncRequired: (currentSeq) => {
      deps.onResyncRequired?.(currentSeq);
      if (resyncHandler) resyncHandler(currentSeq);
      else pendingResync = currentSeq;
    },
    onHostStatus: (status) => {
      lastHostStatus = status;
      deps.onHostStatus?.(status);
      hostStatusHandler?.(status);
    },
    platform: deps.platform ?? 'android',
    clientClass: deps.clientClass ?? 'phone',
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.nowMs ? { nowMs: deps.nowMs } : {}),
    ...(deps.onSendError ? { onSendError: deps.onSendError } : {}),
  });

  return {
    credentials,
    bridge,
    pushRouter,
    hostLabel: credentials.hostId,
    hostId: credentials.hostId,
    setResyncHandler(handler) {
      resyncHandler = handler;
      if (handler && pendingResync !== null) {
        const seq = pendingResync;
        pendingResync = null;
        handler(seq);
      }
    },
    setHostStatusHandler(handler) {
      hostStatusHandler = handler;
      if (handler && lastHostStatus) handler(lastHostStatus);
    },
    ensureNotificationPermission: () => ensureAndroidNotificationPermission(localNotifications),
  };
}

export function reloadOnMobileConnected(
  bridge: Pick<RemoteAistroBridge, 'getConnectionState' | 'onConnectionStateChange'>,
  loadProjects: () => Promise<void>,
): () => void {
  let connected = false;
  let loading = false;
  let pending = false;
  let disposed = false;
  const load = async () => {
    loading = true;
    try {
      do {
        pending = false;
        await loadProjects();
      } while (pending && connected && !disposed);
    } finally {
      loading = false;
    }
  };
  const onState = (state: RemoteConnectionState) => {
    const wasConnected = connected;
    connected = state.status === 'connected';
    if (!connected || wasConnected) return;
    if (loading) pending = true;
    else void load().catch(() => undefined);
  };
  const unsubscribe = bridge.onConnectionStateChange(onState);
  onState(bridge.getConnectionState());
  return () => {
    disposed = true;
    unsubscribe();
  };
}

/** TASK-735(DEC-685): 조직 개편이 끝났을 때만 `reload`를 부른다(모바일·태블릿 공용). 같은 완료(프로젝트·시각)를 다시 받으면 건너뛴다. */
export function onRestructureCompleted(ipc: AiStroIpcBridge, reload: () => void): () => void {
  const seen = new Map<string, string>();
  return ipc.on('project:restructure-state', ({ phase, projectId, updatedAt }) => {
    if (phase !== 'completed' || seen.get(projectId) === updatedAt) return;
    seen.set(projectId, updatedAt);
    reload();
  });
}

interface ChatEventLike {
  readonly type?: unknown;
  readonly approvalId?: unknown;
  readonly title?: unknown;
  readonly detail?: unknown;
  readonly kind?: unknown;
  readonly at?: unknown;
  readonly requiresTotp?: unknown;
  readonly text?: unknown;
  readonly delta?: unknown;
  readonly content?: unknown;
  readonly message?: unknown;
  readonly role?: unknown;
  readonly origin?: unknown;
  readonly taskId?: unknown;
  readonly sessionId?: unknown;
  readonly seq?: unknown;
  readonly turnId?: unknown;
  readonly messageId?: unknown;
  readonly toolCallId?: unknown;
  readonly name?: unknown;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly status?: unknown;
}

/** `chat:event` 묶음에서 승인 요청/완료 이벤트만 반영해 모바일 승인 대기함 목록을 갱신한다. */
export function applyChatEventsToApprovals(
  current: readonly MobileApprovalEntry[],
  sessionId: string,
  events: readonly unknown[],
): readonly MobileApprovalEntry[] {
  let next: MobileApprovalEntry[] | null = null;
  const ensure = (): MobileApprovalEntry[] => {
    if (next === null) next = [...current];
    return next;
  };
  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue;
    const event = raw as ChatEventLike;
    if (event.type === 'approval.requested' && typeof event.approvalId === 'string') {
      const approvalId = event.approvalId;
      const list = ensure();
      if (list.some((item) => item.sessionId === sessionId && item.approvalId === approvalId)) continue;
      const kind = typeof event.kind === 'string' ? event.kind : '승인';
      const requiresTotp =
        typeof event.requiresTotp === 'boolean'
          ? event.requiresTotp
          : kind === 'critical' || kind === 'dangerous';
      list.push({
        sessionId,
        approvalId,
        title: typeof event.title === 'string' ? event.title : '승인 요청',
        detail: typeof event.detail === 'string' ? event.detail : '',
        kind,
        createdAt: typeof event.at === 'string' ? event.at : '',
        requiresTotp,
      });
    } else if (event.type === 'approval.resolved' && typeof event.approvalId === 'string') {
      const approvalId = event.approvalId;
      const list = ensure();
      const index = list.findIndex((item) => item.sessionId === sessionId && item.approvalId === approvalId);
      if (index >= 0) list.splice(index, 1);
    }
  }
  return next ?? current;
}

function extractEventText(event: ChatEventLike): string {
  for (const field of [event.text, event.delta, event.content, event.message]) {
    if (typeof field === 'string' && field.trim().length > 0) {
      return field;
    }
  }
  return '';
}

function resolveChatMessageRole(event: ChatEventLike): MobileDeptChatMessage['role'] {
  if (event.role === 'user' || event.type === 'user.message') return 'user';
  if (event.role === 'system' || event.type === 'system' || event.type === 'error'
    || event.type === 'turn.error' || event.type === 'session.notice') return 'system';
  return 'assistant';
}

/** 이어 붙일 `text.delta`와 같은 턴의 접힘 과정을 찾기 위한 내부 표식을 가진 메시지. */
interface StreamedMessage extends MobileDeptChatMessage {
  readonly streamKey?: string;
  readonly turnKey?: string;
}

const FOLDED_DETAIL_CAP = 600;

const IGNORED_META_EVENT_TYPES: ReadonlySet<string> = new Set([
  'approval.requested',
  'approval.resolved',
  'tool.delta',
  'usage.updated',
  'commands.updated',
  'context.compacted',
  'turn.started',
  'turn.completed',
  'turn.aborted',
  'session.bound',
  'session.exited',
  'media.generated',
]);

const VISIBLE_TEXT_EVENT_TYPES: ReadonlySet<string> = new Set([
  'user.message',
  'text.delta',
  'message.delta',
  'assistant.delta',
  'assistant.message',
  'system',
  'error',
  'turn.error',
  'session.notice',
]);

function isThinkingEventType(type: string): boolean {
  return type === 'thinking.delta'
    || type === 'thinking'
    || type === 'reasoning'
    || type.startsWith('thinking.')
    || type.startsWith('reasoning.');
}

function truncateFoldedDetail(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length > FOLDED_DETAIL_CAP ? `${trimmed.slice(0, FOLDED_DETAIL_CAP)}…` : trimmed;
}

function buildToolStepTitle(name: unknown, title: unknown, kind: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  const t = typeof title === 'string' ? title.trim() : '';
  const k = typeof kind === 'string' ? kind.trim() : '';
  if (n && t && t !== n) return `${n} · ${t}`;
  return t || n || k || '도구 실행';
}

function mergeThinkingText(base: string | undefined, extra: string | undefined): string | undefined {
  const a = base?.trim() ?? '';
  const b = extra?.trim() ?? '';
  if (!a) return b || undefined;
  if (!b) return a;
  return `${a}\n\n${b}`;
}

/** `chat:event` 묶음에서 부서/Head 대화 메시지를 추출해 `deptMessagesById`에 누적한다. */
export function applyChatEventsToDeptMessages(
  current: Readonly<Record<string, readonly MobileDeptChatMessage[]>>,
  sessionId: string,
  events: readonly unknown[],
): Readonly<Record<string, readonly MobileDeptChatMessage[]>> {
  let list: StreamedMessage[] | undefined;
  const ensureList = (): StreamedMessage[] => {
    if (list === undefined) {
      list = [...(current[sessionId] ?? [])];
    }
    return list;
  };

  for (let i = 0; i < events.length; i += 1) {
    const raw = events[i];
    if (!raw || typeof raw !== 'object') continue;
    const event = raw as ChatEventLike;
    const type = typeof event.type === 'string' ? event.type : '';
    if (IGNORED_META_EVENT_TYPES.has(type)) continue;

    const ts = typeof event.at === 'string' ? event.at : undefined;
    const turnKey = typeof event.turnId === 'string' && event.turnId !== '' ? event.turnId : undefined;
    const hostId = typeof event.seq === 'number' ? JSON.stringify([event.sessionId ?? sessionId, event.seq]) : undefined;

    // 1) 생각 과정 이벤트(thinking.* / reasoning.*)는 일반 본문에 섞지 않고 접힘 블록으로 분리한다.
    if (isThinkingEventType(type)) {
      const piece = typeof event.delta === 'string' && event.delta !== ''
        ? event.delta
        : extractEventText(event);
      if (!piece) continue;
      const target = ensureList();
      if (hostId !== undefined && target.some((item) => item.id === hostId)) continue;
      const last = target[target.length - 1];
      if (last && last.role === 'assistant' && last.text === '' && last.foldedKind && (!turnKey || !last.turnKey || last.turnKey === turnKey)) {
        const sep = type === 'thinking.delta' || type === 'reasoning.delta' ? '' : '\n\n';
        const nextThinking = last.thinkingText ? `${last.thinkingText}${sep}${piece}` : piece;
        target[target.length - 1] = {
          ...last,
          thinkingText: nextThinking,
          ...(ts ? { ts } : {}),
          ...(turnKey ? { turnKey } : {}),
        };
      } else {
        target.push({
          id: hostId ?? `${sessionId}-think-${target.length + 1}-${i}`,
          role: 'assistant',
          text: '',
          foldedKind: 'thinking',
          thinkingText: piece,
          ...(ts ? { ts } : {}),
          ...(turnKey ? { turnKey } : {}),
        });
      }
      continue;
    }

    // 2) 도구 시작/완료 이벤트는 일반 본문에 섞지 않고 접힘 작업 과정 단계로 수집한다.
    if (type === 'tool.started' || type === 'tool.completed') {
      const target = ensureList();
      if (hostId !== undefined && target.some((item) => item.id === hostId)) continue;
      const toolCallId = typeof event.toolCallId === 'string' && event.toolCallId !== '' ? event.toolCallId : undefined;
      const last = target[target.length - 1];
      const canAttachToLast = Boolean(
        last && last.role === 'assistant' && last.text === '' && last.foldedKind
        && (!turnKey || !last.turnKey || last.turnKey === turnKey),
      );

      if (type === 'tool.started') {
        const step: MobileFoldedStep = {
          ...(toolCallId ? { id: toolCallId } : {}),
          kind: 'tool',
          title: buildToolStepTitle(event.name, event.title, event.kind),
          ...(truncateFoldedDetail(event.input) ? { detail: truncateFoldedDetail(event.input) } : {}),
          status: '실행 중',
        };
        if (canAttachToLast && last) {
          target[target.length - 1] = {
            ...last,
            foldedSteps: [...(last.foldedSteps ?? []), step],
            ...(ts ? { ts } : {}),
            ...(turnKey ? { turnKey } : {}),
          };
        } else {
          target.push({
            id: hostId ?? `${sessionId}-tool-${target.length + 1}-${i}`,
            role: 'assistant',
            text: '',
            foldedKind: 'tool',
            foldedSteps: [step],
            ...(ts ? { ts } : {}),
            ...(turnKey ? { turnKey } : {}),
          });
        }
        continue;
      }

      // tool.completed: 기존 단계를 toolCallId로 갱신하거나 없으면 새 완료 단계로 추가한다.
      const statusLabel = typeof event.status === 'string' && event.status ? event.status : 'completed';
      const detail = truncateFoldedDetail(event.output);
      let updatedExisting = false;
      if (toolCallId) {
        for (let idx = target.length - 1; idx >= 0; idx -= 1) {
          const candidate = target[idx]!;
          const steps = candidate.foldedSteps;
          if (!steps || steps.length === 0) continue;
          const stepIndex = steps.findIndex((s) => s.id === toolCallId);
          if (stepIndex >= 0) {
            const nextSteps = steps.map((s, sIdx) => (
              sIdx === stepIndex
                ? { ...s, status: statusLabel, ...(detail ? { detail } : {}) }
                : s
            ));
            target[idx] = { ...candidate, foldedSteps: nextSteps, ...(ts ? { ts } : {}) };
            updatedExisting = true;
            break;
          }
        }
      }
      if (!updatedExisting) {
        const step: MobileFoldedStep = {
          ...(toolCallId ? { id: toolCallId } : {}),
          kind: 'tool',
          title: buildToolStepTitle(event.name, event.title, event.kind),
          ...(detail ? { detail } : {}),
          status: statusLabel,
        };
        if (canAttachToLast && last) {
          target[target.length - 1] = {
            ...last,
            foldedSteps: [...(last.foldedSteps ?? []), step],
            ...(ts ? { ts } : {}),
            ...(turnKey ? { turnKey } : {}),
          };
        } else {
          target.push({
            id: hostId ?? `${sessionId}-tool-${target.length + 1}-${i}`,
            role: 'assistant',
            text: '',
            foldedKind: 'tool',
            foldedSteps: [step],
            ...(ts ? { ts } : {}),
            ...(turnKey ? { turnKey } : {}),
          });
        }
      }
      continue;
    }

    // 3) 허용된 본문/사용자/시스템 이벤트 외 미분류 메타 이벤트는 말풍선으로 출력하지 않는다.
    const explicitRole = event.role === 'user' || event.role === 'assistant' || event.role === 'system';
    if (!VISIBLE_TEXT_EVENT_TYPES.has(type) && !explicitRole) continue;

    // 공백·줄바꿈만 있는 조각도 본문의 일부다.
    const streamed = type === 'text.delta' && typeof event.delta === 'string' && event.delta !== '';
    const text = streamed ? String(event.delta) : extractEventText(event);
    if (!text) continue;

    const role = resolveChatMessageRole(event);
    const origin = role === 'user' && typeof event.origin === 'string' && event.origin ? event.origin : undefined;
    const target = ensureList();
    const streamKey = streamed ? `${String(event.turnId)}:${String(event.messageId)}` : undefined;
    const openIndex = streamKey === undefined ? -1 : target.findIndex((item) => item.streamKey === streamKey);
    if (openIndex >= 0) {
      const nextRaw = `${target[openIndex]!.text}${text}`;
      const extracted = role === 'assistant' ? extractInlineThinkingBlocks(nextRaw) : { visibleText: nextRaw, thinkingText: '' };
      target[openIndex] = {
        ...target[openIndex]!,
        text: extracted.thinkingText ? extracted.visibleText : nextRaw,
        ...(extracted.thinkingText
          ? { thinkingText: mergeThinkingText(target[openIndex]!.thinkingText, extracted.thinkingText) }
          : {}),
      };
      continue;
    }
    if (hostId !== undefined && target.some((item) => item.id === hostId)) continue;

    if ((type === 'message.delta' || type === 'assistant.delta') && target.length > 0) {
      const last = target[target.length - 1]!;
      if (last.role === 'assistant' && !last.foldedKind) {
        const nextRaw = `${last.text}${text}`;
        const extracted = extractInlineThinkingBlocks(nextRaw);
        target[target.length - 1] = {
          ...last,
          text: extracted.thinkingText ? extracted.visibleText : nextRaw,
          ...(extracted.thinkingText
            ? { thinkingText: mergeThinkingText(last.thinkingText, extracted.thinkingText) }
            : {}),
          ...(ts ? { ts } : {}),
        };
        continue;
      }
    }

    const extracted = role === 'assistant' ? extractInlineThinkingBlocks(text) : { visibleText: text, thinkingText: '' };
    const visibleText = extracted.thinkingText ? extracted.visibleText : text;

    // 같은 턴에서 직전에 쌓인 단독 접힘 항목(생각/도구)이 있으면 본문 응답으로 승격·병합한다.
    const prev = target[target.length - 1];
    if (
      role === 'assistant'
      && prev
      && prev.role === 'assistant'
      && prev.text === ''
      && prev.foldedKind
      && (!turnKey || !prev.turnKey || prev.turnKey === turnKey)
    ) {
      const combinedThinking = mergeThinkingText(prev.thinkingText, extracted.thinkingText);
      target[target.length - 1] = {
        id: hostId ?? prev.id,
        role: 'assistant',
        text: visibleText,
        ...(ts ? { ts } : prev.ts ? { ts: prev.ts } : {}),
        ...(streamKey ? { streamKey } : {}),
        ...(turnKey ? { turnKey } : {}),
        ...(combinedThinking ? { thinkingText: combinedThinking } : {}),
        ...(prev.foldedSteps && prev.foldedSteps.length > 0 ? { foldedSteps: prev.foldedSteps } : {}),
      };
      continue;
    }

    target.push({
      id: hostId ?? `${sessionId}-${target.length + 1}-${i}`,
      role,
      text: visibleText,
      ...(origin ? { origin } : {}),
      ...(extracted.thinkingText && !visibleText.trim() ? { foldedKind: 'thinking' as const } : {}),
      ...(extracted.thinkingText ? { thinkingText: extracted.thinkingText } : {}),
      ...(ts ? { ts } : {}),
      ...(streamKey ? { streamKey } : {}),
      ...(turnKey ? { turnKey } : {}),
    });
  }

  if (list === undefined) return current;
  const trimmed = list.length > MAX_MESSAGES_PER_DEPT ? list.slice(list.length - MAX_MESSAGES_PER_DEPT) : list;
  return {
    ...current,
    [sessionId]: trimmed,
  };
}

const CHAT_HISTORY_PAGE_ITEMS = 200;
const CHAT_HISTORY_MAX_PAGES = 3;
const CHAT_HISTORY_ENOUGH_MESSAGES = 20;

/** `chat:history` 응답(또는 항목 배열)에서 사용자·AI·접힘 과정(thinking/tool)을 모바일 대화 목록으로 바꾼다. */
export function mapChatHistoryToMobileMessages(history: unknown): readonly MobileDeptChatMessage[] {
  const items = Array.isArray(history) ? history : (history as { readonly items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return [];

  const messages = new Map<string, MobileDeptChatMessage>();
  const seenIds = new Set<string>();
  let pendingThinking: string[] = [];
  let pendingTools: MobileFoldedStep[] = [];
  let pendingMeta: { readonly id: string; readonly ts?: string } | null = null;

  const flushPendingFolded = () => {
    if (pendingThinking.length === 0 && pendingTools.length === 0) {
      pendingMeta = null;
      return;
    }
    const id = pendingMeta?.id ?? `folded-${messages.size + 1}`;
    if (!messages.has(id)) {
      const thinkingText = pendingThinking.join('\n\n');
      messages.set(id, {
        id,
        role: 'assistant',
        text: '',
        foldedKind: thinkingText ? 'thinking' : 'tool',
        ...(pendingMeta?.ts ? { ts: pendingMeta.ts } : {}),
        ...(thinkingText ? { thinkingText } : {}),
        ...(pendingTools.length > 0 ? { foldedSteps: [...pendingTools] } : {}),
      });
    }
    pendingThinking = [];
    pendingTools = [];
    pendingMeta = null;
  };

  for (const raw of items as readonly unknown[]) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Readonly<Record<string, unknown>>;
    const { kind, id, at } = item;
    if (typeof id !== 'string' || seenIds.has(id)) continue;
    const ts = typeof at === 'string' ? at : undefined;

    if (kind === 'thinking') {
      seenIds.add(id);
      const rawThinking = typeof item.text === 'string' ? item.text.trim() : '';
      if (rawThinking) {
        pendingThinking.push(rawThinking);
        pendingMeta ??= { id, ...(ts ? { ts } : {}) };
      }
      continue;
    }

    if (kind === 'tool') {
      seenIds.add(id);
      const detail = truncateFoldedDetail(item.output) ?? truncateFoldedDetail(item.input);
      const status = typeof item.status === 'string' && item.status ? item.status : undefined;
      pendingTools.push({
        id,
        kind: 'tool',
        title: buildToolStepTitle(item.name, item.title, item.toolKind),
        ...(detail ? { detail } : {}),
        ...(status ? { status } : {}),
      });
      pendingMeta ??= { id, ...(ts ? { ts } : {}) };
      continue;
    }

    if (kind === 'user') {
      seenIds.add(id);
      flushPendingFolded();
      const rawBody = typeof item.text === 'string' ? item.text : '';
      const origin = typeof item.origin === 'string' && item.origin ? item.origin : undefined;
      const visible = rawBody ? stripInternalBackendMarkers(rawBody) : '';
      const displayText = visible.trim() ? visible : rawBody;
      if (!displayText.trim()) continue;
      messages.set(id, {
        id,
        role: 'user',
        text: displayText,
        ...(rawBody !== displayText ? { rawText: rawBody } : {}),
        ...(origin ? { origin } : {}),
        ...(ts ? { ts } : {}),
      });
      continue;
    }

    if (kind === 'assistant') {
      seenIds.add(id);
      const rawBody = typeof item.markdown === 'string' ? item.markdown : '';
      const stripped = rawBody ? stripInternalBackendMarkers(rawBody) : '';
      const extracted = extractInlineThinkingBlocks(stripped);
      const visible = extracted.visibleText;
      const combinedThinking = [...pendingThinking, ...(extracted.thinkingText ? [extracted.thinkingText] : [])].join('\n\n');
      const combinedTools = [...pendingTools];
      pendingThinking = [];
      pendingTools = [];
      pendingMeta = null;

      if (!visible.trim()) {
        if (combinedThinking || combinedTools.length > 0) {
          messages.set(id, {
            id,
            role: 'assistant',
            text: '',
            foldedKind: combinedThinking ? 'thinking' : 'tool',
            ...(ts ? { ts } : {}),
            ...(combinedThinking ? { thinkingText: combinedThinking } : {}),
            ...(combinedTools.length > 0 ? { foldedSteps: combinedTools } : {}),
          });
        }
        continue;
      }

      messages.set(id, {
        id,
        role: 'assistant',
        text: visible,
        ...(rawBody !== visible ? { rawText: rawBody } : {}),
        ...(ts ? { ts } : {}),
        ...(combinedThinking ? { thinkingText: combinedThinking } : {}),
        ...(combinedTools.length > 0 ? { foldedSteps: combinedTools } : {}),
      });
    }
  }

  flushPendingFolded();
  return [...messages.values()];
}

/**
 * 메인 PC 기록과 실시간 메시지를 합친다. 같은 id는 기록을 남긴다.
 * 호스트 순번 id가 없는 메시지만 역할·내용으로 한 번씩 맞춰, 같은 말을 반복한 실제 대화는 지우지 않는다.
 */
function mobileMessageTime(message: MobileDeptChatMessage): number | null {
  if (!message.ts) return null;
  const parsed = Date.parse(message.ts);
  return Number.isFinite(parsed) ? parsed : null;
}

export function mergeMobileMessages(
  history: readonly MobileDeptChatMessage[],
  live: readonly MobileDeptChatMessage[],
): readonly MobileDeptChatMessage[] {
  if (history.length === 0) return live;
  const liveIds = new Set(live.map((message) => message.id));
  const historyIds = new Set(history.map((message) => message.id));
  const unmatched = history.filter((message) => !liveIds.has(message.id));
  const fresh = live.filter((message) => {
    if (historyIds.has(message.id)) return false;
    if (message.id.startsWith('[')) return true;
    const text = stripInternalBackendMarkers(message.text);
    const index = unmatched.findIndex((item) => item.role === message.role && item.text === text);
    if (index < 0) return true;
    unmatched.splice(index, 1);
    return false;
  });
  const merged = [...history];
  for (const message of fresh) {
    const time = mobileMessageTime(message);
    if (time === null) {
      merged.push(message);
      continue;
    }
    const index = merged.findIndex((item) => {
      const itemTime = mobileMessageTime(item);
      return itemTime !== null && itemTime > time;
    });
    if (index < 0) merged.push(message);
    else merged.splice(index, 0, message);
  }
  const cap = Math.max(MAX_MESSAGES_PER_DEPT, history.length + 40);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}

export function newestMobileMessage(
  messages: readonly MobileDeptChatMessage[],
): MobileDeptChatMessage | null {
  return messages.length > 0 ? messages[messages.length - 1]! : null;
}

/** 화면에 있는 마지막 메시지와 최신 페이지 사이에 빈 구간이 있는지 본다. */
export function mobileHistoryHasGap(
  screen: readonly MobileDeptChatMessage[],
  latest: readonly MobileDeptChatMessage[],
): boolean {
  if (screen.length === 0 || latest.length === 0) return false;
  const anchor = newestMobileMessage(screen);
  if (!anchor) return false;
  if (latest.some((message) => message.id === anchor.id)) return false;
  const anchorTime = mobileMessageTime(anchor);
  const oldestTime = mobileMessageTime(latest[0]!);
  if (anchorTime !== null && oldestTime !== null && oldestTime > anchorTime) return true;
  const screenIds = new Set(screen.map((message) => message.id));
  return !latest.some((message) => screenIds.has(message.id));
}

const CHAT_HISTORY_GAP_MAX_PAGES = 8;

/** 최신 페이지에 화면의 마지막 메시지가 없으면 이전 쪽을 읽어 사이에 끼운다. */
export async function fillMobileHistoryGap(
  ipc: AiStroIpcBridge,
  projectId: string,
  roleKey: string,
  screen: readonly MobileDeptChatMessage[],
  latestPage: readonly MobileDeptChatMessage[],
  pageHasMore: boolean,
  oldestId: string | null,
): Promise<readonly MobileDeptChatMessage[]> {
  if (!mobileHistoryHasGap(screen, latestPage)) return latestPage;
  const anchorId = newestMobileMessage(screen)?.id;
  if (!anchorId) return latestPage;
  let collected = [...latestPage];
  let beforeItemId = oldestId ?? latestPage[0]?.id ?? null;
  let hasMore = pageHasMore && beforeItemId !== null;
  for (let page = 0; page < CHAT_HISTORY_GAP_MAX_PAGES && hasMore && beforeItemId; page += 1) {
    if (collected.some((message) => message.id === anchorId)) break;
    const reply: IpcInvokeMap['chat:history']['response'] = await ipc.invoke('chat:history', {
      projectId, roleKey, beforeItemId, limit: CHAT_HISTORY_PAGE_ITEMS,
    });
    const older = mapChatHistoryToMobileMessages(reply);
    collected = [...mergeMobileMessages(older, collected)];
    if (older.some((message) => message.id === anchorId) || collected.some((message) => message.id === anchorId)) break;
    beforeItemId = reply.items[0]?.id ?? null;
    hasMore = Boolean(reply.hasMore && beforeItemId);
  }
  return collected;
}

function deskIdOfRole(project: Pick<ProjectSummary, 'id' | 'roles'>, index: number): string {
  return `${project.id}:${project.roles[index]?.rank === 'Head' ? 'head' : `body-${index}`}`;
}

const ROLE_KEY_INDEX_RE = /^role-(\d+)$/;

/** `role-N` ↔ 모바일 `deskId`(`${project.id}:head` | `${project.id}:body-N`) 변환: roleKey → deskId. */
export function mapRoleKeyToDeskId(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  roleKey: string,
): string {
  if (!project || !Array.isArray(project.roles)) return roleKey;
  const match = ROLE_KEY_INDEX_RE.exec(roleKey);
  if (match) {
    const index = Number(match[1]);
    if (Number.isInteger(index) && index >= 0 && index < project.roles.length) {
      return deskIdOfRole(project, index);
    }
  }
  if (project.roles.some((_role, index) => deskIdOfRole(project, index) === roleKey)) {
    return roleKey;
  }
  return roleKey;
}

/** 모바일 `deskId`(`${project.id}:head` | `${project.id}:body-N`) → 메인 PC `roleKey`(`role-N`) 변환. */
export function mapDeskIdToRoleKey(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  deskId: string,
): string {
  if (!project || !Array.isArray(project.roles)) return deskId;
  const index = project.roles.findIndex((_role, i) => deskIdOfRole(project, i) === deskId);
  if (index >= 0) return `role-${index}`;
  if (ROLE_KEY_INDEX_RE.test(deskId)) return deskId;
  return deskId;
}

/** `roleKey` 기준 예약 메시지 맵을 모바일 `deskId` 기준 맵으로 투영한다. */
export function projectQueuedByRoleToDesks(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  byRole: Readonly<Record<string, readonly RemoteQueuedChatItem[]>>,
): Readonly<Record<string, readonly RemoteQueuedChatItem[]>> {
  const next: Record<string, readonly RemoteQueuedChatItem[]> = {};
  for (const [key, items] of Object.entries(byRole)) {
    next[mapRoleKeyToDeskId(project, key)] = items;
  }
  return next;
}

function sessionLinkKey(projectId: string, roleKey: string): string {
  return `${projectId}:${roleKey}`;
}

/** 역할 슬롯(`projectId:role-N`)별 메인 PC 대화 세션 ID. */
export type ChatSessionLinks = Readonly<Record<string, string>>;
type DeptMessages = Readonly<Record<string, readonly MobileDeptChatMessage[]>>;

/** 메인 PC 세션 ID → 화면의 부서 카드 ID. */
export function mapSessionsToDesks(
  projects: readonly Pick<ProjectSummary, 'id' | 'roles'>[],
  links: ChatSessionLinks,
): Readonly<Record<string, string>> {
  const desks: Record<string, string> = {};
  for (const project of projects) {
    (project.roles ?? []).forEach((_role, index) => {
      const sessionId = links[sessionLinkKey(project.id, `role-${index}`)];
      if (sessionId) desks[sessionId] = deskIdOfRole(project, index);
    });
  }
  return desks;
}

/** 세션 ID로 쌓인 값을 부서 카드 ID로도 찾을 수 있게 한다. */
export function aliasByDesk<T>(
  byId: Readonly<Record<string, T>>,
  sessionToDesk: Readonly<Record<string, string>>,
): Readonly<Record<string, T>> {
  const next: Record<string, T> = { ...byId };
  for (const [sessionId, deskId] of Object.entries(sessionToDesk)) {
    if (sessionId in byId) next[deskId] = byId[sessionId]!;
  }
  return next;
}

/** 이전 프로젝트의 부서 키(`projectId:…`)와 그 세션 ID 실시간 기록을 뺀다. */
export function dropProjectScopedMessages<T>(
  current: Readonly<Record<string, T>>,
  projectId: string,
  links: ChatSessionLinks,
): Readonly<Record<string, T>> {
  const prefix = `${projectId}:`;
  const sessionIds = new Set<string>();
  for (const [key, sessionId] of Object.entries(links)) {
    if (key.startsWith(prefix) && sessionId) sessionIds.add(sessionId);
  }
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(current)) {
    if (key.startsWith(prefix) || sessionIds.has(key)) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : current;
}

/** 부서마다 메인 PC 기록과 실시간 메시지를 합친 `deptMessagesById`를 만든다. */
export function projectMessagesToDesks(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  links: ChatSessionLinks,
  history: DeptMessages,
  live: DeptMessages,
): DeptMessages {
  const next: Record<string, readonly MobileDeptChatMessage[]> = { ...live };
  (project?.roles ?? []).forEach((_role, index) => {
    const deskId = deskIdOfRole(project!, index);
    const key = sessionLinkKey(project!.id, `role-${index}`);
    const sessionId = links[key];
    next[deskId] = mergeMobileMessages(history[key] ?? [], [
      ...(live[deskId] ?? []), ...(sessionId ? live[sessionId] ?? [] : []),
    ]);
  });
  return next;
}

/** 역할의 저장된 대화를 읽는다. 도구 항목이 많아 대화가 적게 잡히면 이전 쪽을 더 읽는다. 조회 오류면 null. */
export async function loadDeskChat(
  ipc: AiStroIpcBridge,
  projectId: string,
  roleKey: string,
  initial?: {
    readonly messages: readonly MobileDeptChatMessage[];
    readonly hasMore: boolean;
    readonly oldestId: string | null;
  },
): Promise<{ messages: readonly MobileDeptChatMessage[]; hasMore: boolean; oldestId: string | null } | null> {
  try {
    let messages: readonly MobileDeptChatMessage[] = initial?.messages ?? [];
    let beforeItemId: string | null = initial?.oldestId ?? null;
    let hasMore = initial?.hasMore ?? false;
    const startPage = initial ? 1 : 0;
    if (initial && (!hasMore || beforeItemId === null || messages.length >= CHAT_HISTORY_ENOUGH_MESSAGES)) {
      return { messages, hasMore, oldestId: beforeItemId };
    }
    for (let page = startPage; page < CHAT_HISTORY_MAX_PAGES; page += 1) {
      const reply: IpcInvokeMap['chat:history']['response'] = await ipc.invoke(
        'chat:history', { projectId, roleKey, beforeItemId, limit: CHAT_HISTORY_PAGE_ITEMS });
      messages = [...mapChatHistoryToMobileMessages(reply), ...messages];
      beforeItemId = reply.items[0]?.id ?? null;
      hasMore = reply.hasMore && beforeItemId !== null;
      if (!reply.hasMore || beforeItemId === null || messages.length >= CHAT_HISTORY_ENOUGH_MESSAGES) break;
    }
    const trimmed = messages.slice(-MAX_MESSAGES_PER_DEPT);
    return { messages: trimmed, hasMore, oldestId: beforeItemId ?? trimmed[0]?.id ?? null };
  } catch {
    return initial ?? null;
  }
}

function openDeskSession(ipc: AiStroIpcBridge, project: ProjectSummary, index: number, start: boolean) {
  const role = project.roles[index]!;
  return ipc.invoke('chat:open', {
    projectId: project.id, roleKey: `role-${index}`, cli: role.cli, role: role.rank,
    selection: { model: role.model, effort: role.effort ?? null }, resumeMode: 'auto', start,
  });
}

/** 살아 있는 세션으로 보낸다. 세션이 없거나 끝났으면 저장된 대화를 이어 연 뒤 보낸다. 거부되면 이유를 던진다. */
export async function sendDeskChat(
  ipc: AiStroIpcBridge,
  project: ProjectSummary,
  deskId: string,
  sessionId: string | undefined,
  text: string,
  onSession: (sessionId: string) => void,
  stagedImagePaths?: readonly string[],
): Promise<void> {
  const parts = buildMobileChatSendParts(text, stagedImagePaths ?? []);
  if (parts.length === 0) return;
  const send = async (target: string): Promise<boolean> => {
    const result = await ipc.invoke('chat:send', { sessionId: target, parts });
    if (result.accepted) return true;
    if (result.reason === 'exited') return false;
    throw new Error(result.message ?? result.reason);
  };
  if (sessionId && await send(sessionId)) return;
  const index = project.roles.findIndex((_role, i) => deskIdOfRole(project, i) === deskId);
  if (index < 0) throw new Error('부서를 찾을 수 없습니다.');
  const opened = await openDeskSession(ipc, project, index, true);
  if (!opened.sessionId || opened.error) throw new Error(opened.error ?? '대화 세션을 열지 못했습니다.');
  onSession(opened.sessionId);
  if (!await send(opened.sessionId)) throw new Error('대화 세션이 종료되었습니다.');
}

/** 메인 PC `SessionState`를 모바일·태블릿 부서 상태(`running`/`waiting`/`idle`)로 변환한다. */
export function mapSessionStateToDeskStatus(
  state: SessionState | null | undefined,
): MobileOfficeDeskStatus | undefined {
  if (!state) return undefined;
  if (state === 'BUSY' || state === 'STARTING' || state === 'SWITCHING_MODEL') return 'running';
  if (state === 'AWAITING_USER_TUI' || state === 'PAUSED') return 'waiting';
  return 'idle';
}

/** `useDeskSessions`의 `statusByKey`(`${projectId}:role-N`)를 `deskId` 기준 맵으로 투영한다. */
export function projectDeskStatusesByKey(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  statusByKey: Readonly<Record<string, MobileOfficeDeskStatus>>,
): Readonly<Record<string, MobileOfficeDeskStatus>> {
  if (!project || !Array.isArray(project.roles)) return {};
  const next: Record<string, MobileOfficeDeskStatus> = {};
  project.roles.forEach((_role, index) => {
    const status = statusByKey[sessionLinkKey(project.id, `role-${index}`)];
    if (status) next[deskIdOfRole(project, index)] = status;
  });
  return next;
}

/** `useDeskSessions`의 원본 `SessionState`(`${projectId}:role-N` 키)를 `deskId` 기준 맵으로 투영한다. 기록 없는 부서는 `null`(세션 시작 전). */
export function projectRawStatesByKey(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  rawStateByKey: Readonly<Record<string, SessionState | null>>,
): Readonly<Record<string, SessionState | null>> {
  if (!project || !Array.isArray(project.roles)) return {};
  const next: Record<string, SessionState | null> = {};
  project.roles.forEach((_role, index) => {
    next[deskIdOfRole(project, index)] = rawStateByKey[sessionLinkKey(project.id, `role-${index}`)] ?? null;
  });
  return next;
}

/** `useDeskSessions`의 `links`(`${projectId}:role-N` → sessionId)를 `deskId` 기준 맵으로 투영한다. */
export function projectSessionIdsByDesk(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  links: ChatSessionLinks,
): Readonly<Record<string, string | null>> {
  if (!project || !Array.isArray(project.roles)) return {};
  const next: Record<string, string | null> = {};
  project.roles.forEach((_role, index) => {
    next[deskIdOfRole(project, index)] = links[sessionLinkKey(project.id, `role-${index}`)] ?? null;
  });
  return next;
}

/** 부서 카드에 메인 PC의 원본 세션 상태와 세션 ID를 붙인다(`null` 상태 + `null` ID = 미시작). */
export function attachSessionStates(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  desks: readonly MobileOfficeDesk[],
  rawStateByKey: Readonly<Record<string, SessionState | null>>,
  links: ChatSessionLinks,
): readonly MobileOfficeDesk[] {
  const states = projectRawStatesByKey(project, rawStateByKey);
  const sessionIds = projectSessionIdsByDesk(project, links);
  return desks.map((desk) => ({
    ...desk, sessionState: states[desk.id] ?? null, sessionId: sessionIds[desk.id] ?? null,
  }));
}

/** 활성 프로젝트의 부서별 대화 기록과 메인 PC 세션 연결을 관리한다(모바일·태블릿 공용). */
export function useDeskSessions(
  ipc: AiStroIpcBridge | null,
  online: boolean,
  project: ProjectSummary | null | undefined,
  readonly: boolean,
  resyncNonce = 0,
  liveSeq = 0,
) {
  const [links, setLinks] = useState<ChatSessionLinks>({});
  const [history, setHistory] = useState<DeptMessages>({});
  const historyRef = useRef<DeptMessages>({});
  historyRef.current = history;
  const liveSeqRef = useRef(liveSeq);
  liveSeqRef.current = liveSeq;
  const syncedFloorRef = useRef<number | null>(null);
  const [hasMoreByKey, setHasMoreByKey] = useState<Readonly<Record<string, boolean>>>({});
  const [statusByKey, setStatusByKey] = useState<Readonly<Record<string, MobileOfficeDeskStatus>>>({});
  const [rawStateByKey, setRawStateByKey] = useState<Readonly<Record<string, SessionState | null>>>({});
  const linksRef = useRef<ChatSessionLinks>({});
  const hasMoreRef = useRef<Readonly<Record<string, boolean>>>({});
  const oldestIdRef = useRef<Readonly<Record<string, string | null>>>({});

  const link =useCallback((key: string, sessionId: string) => {
    if (linksRef.current[key] === sessionId) return;
    linksRef.current = { ...linksRef.current, [key]: sessionId };
    setLinks(linksRef.current);
  }, []);

  const recordStatus = useCallback((key: string, state: SessionState | null | undefined) => {
    setRawStateByKey((prev) => ((prev[key] ?? null) === (state ?? null) ? prev : { ...prev, [key]: state ?? null }));
    const mapped = mapSessionStateToDeskStatus(state);
    if (!mapped) return;
    setStatusByKey((prev) => (prev[key] === mapped ? prev : { ...prev, [key]: mapped }));
  }, []);

  useEffect(() => {
    linksRef.current = {};
    setLinks({});
    setHistory({});
    setHasMoreByKey({});
    setStatusByKey({});
    setRawStateByKey({});
    hasMoreRef.current = {};
    oldestIdRef.current = {};
    if (!ipc) return;
    let alive = true;
    const off = ipc.on('chat:surface-state', ({ projectId, roleKey, sessionId, state }) => {
      const key = sessionLinkKey(projectId, roleKey);
      recordStatus(key, state);
      if (!sessionId) {
        if (linksRef.current[key] !== undefined) {
          const { [key]: _closed, ...rest } = linksRef.current;
          linksRef.current = rest;
          setLinks(rest);
        }
        return;
      }
      const previous = linksRef.current[key];
      link(key, sessionId);
      // 세션이 바뀌면 이전 세션의 실시간 목록 대신 메인 PC 기록을 다시 읽는다.
      if (previous && previous !== sessionId) {
        void loadDeskChat(ipc, projectId, roleKey).then((result) => {
          if (!alive || !result) return;
          setHistory((prev) => ({ ...prev, [key]: result.messages }));
          oldestIdRef.current = { ...oldestIdRef.current, [key]: result.oldestId };
          if (result.hasMore !== hasMoreRef.current[key]) {
            hasMoreRef.current = { ...hasMoreRef.current, [key]: result.hasMore };
            setHasMoreByKey(hasMoreRef.current);
          }
        });
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [ipc, link, recordStatus]);

  useEffect(() => {
    const projectId = project?.id;
    if (!projectId) return;
    const prefix = `${projectId}:`;
    setHistory((prev) => {
      if (Object.keys(prev).every((key) => key.startsWith(prefix))) return prev;
      const next: Record<string, readonly MobileDeptChatMessage[]> = {};
      for (const [key, value] of Object.entries(prev)) {
        if (key.startsWith(prefix)) next[key] = value;
      }
      return next;
    });
  }, [project?.id]);

  // TASK-735(DEC-685): 개편으로 `role-N` 자리의 부서가 바뀌면 옛 부서의 대화·상태를 비운다. 새 기록은 바로 아래 효과가 채운다.
  const seenProjectRef = useRef(project);
  useEffect(() => {
    const before = seenProjectRef.current;
    seenProjectRef.current = project;
    if (!before?.roles || !project?.roles || before.id !== project.id) return;
    const stale = new Set(roleSlotReplacements(before.roles, project.roles).map((index) => sessionLinkKey(project.id, `role-${index}`)));
    if (stale.size === 0) return;
    const drop = <T,>(prev: Readonly<Record<string, T>>): Readonly<Record<string, T>> =>
      Object.fromEntries(Object.entries(prev).filter(([key]) => !stale.has(key)));
    oldestIdRef.current = drop(oldestIdRef.current);
    hasMoreRef.current = drop(hasMoreRef.current);
    setHistory(drop);
    setHasMoreByKey(hasMoreRef.current);
    setStatusByKey(drop);
    setRawStateByKey(drop);
  }, [project]);

  useEffect(() => {
    if (!ipc || !online || !project?.roles) return;
    syncedFloorRef.current = null;
    let alive = true;
    const order = project.roles.map((_role, index) => index)
      .sort((a, b) => Number(project.roles[b]?.rank === 'Head') - Number(project.roles[a]?.rank === 'Head'));
    // 1단계: 전 부서 라이브 세션 ID·상태 + 초기 대화 기록(`opened.items`)을 병렬로 즉시 반영한다.
    const hydrateInitialHistory = (
      key: string,
      opened: IpcInvokeMap['chat:open']['response'] | null,
    ): { readonly messages: readonly MobileDeptChatMessage[]; readonly hasMore: boolean; readonly oldestId: string | null } | null => {
      if (!opened || !Array.isArray(opened.items)) return null;
      const initialMessages = mapChatHistoryToMobileMessages(opened.items);
      const rawOldestId = opened.items[0]?.id ?? null;
      const initialHasMore = Boolean(opened.hasMore && rawOldestId !== null);
      if (initialMessages.length > 0) {
        setHistory((prev) => ({ ...prev, [key]: mergeMobileMessages(prev[key] ?? [], initialMessages) }));
      }
      if (rawOldestId !== null && !oldestIdRef.current[key]) {
        oldestIdRef.current = { ...oldestIdRef.current, [key]: rawOldestId };
      }
      if (initialHasMore && !hasMoreRef.current[key]) {
        hasMoreRef.current = { ...hasMoreRef.current, [key]: true };
        setHasMoreByKey(hasMoreRef.current);
      }
      return { messages: initialMessages, hasMore: initialHasMore, oldestId: rawOldestId };
    };
    const syncLive = async (): Promise<ReadonlyMap<string, { readonly messages: readonly MobileDeptChatMessage[]; readonly hasMore: boolean; readonly oldestId: string | null }>> => {
      const initialByKey = new Map<string, { readonly messages: readonly MobileDeptChatMessage[]; readonly hasMore: boolean; readonly oldestId: string | null }>();
      await Promise.all(order.map(async (index) => {
        const key = sessionLinkKey(project.id, `role-${index}`);
        const opened = await openDeskSession(ipc, project, index, false).catch(() => null);
        if (!alive) return;
        if (opened?.sessionId) {
          link(key, opened.sessionId);
        } else if (linksRef.current[key] !== undefined) {
          const { [key]: _closed, ...rest } = linksRef.current;
          linksRef.current = rest;
          setLinks(rest);
        }
        recordStatus(key, opened?.state ?? null);
        const hydrated = hydrateInitialHistory(key, opened);
        if (!hydrated) return;
        initialByKey.set(key, hydrated);
        const screen = historyRef.current[key] ?? [];
        if (!mobileHistoryHasGap(screen, hydrated.messages)) return;
        try {
          const filled = await fillMobileHistoryGap(
            ipc, project.id, `role-${index}`, screen, hydrated.messages, hydrated.hasMore, hydrated.oldestId,
          );
          if (!alive) return;
          setHistory((prev) => ({ ...prev, [key]: mergeMobileMessages(prev[key] ?? [], filled) }));
          oldestIdRef.current = { ...oldestIdRef.current, [key]: filled[0]?.id ?? hydrated.oldestId };
        } catch {
          // 중간 구간 조회 실패는 이미 합친 최신 페이지를 유지한다.
        }
      }));
      return initialByKey;
    };
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return;
      const floor = syncedFloorRef.current;
      if (floor !== null && liveSeqRef.current >= floor) return;
      void syncLive().then(() => {
        if (alive) syncedFloorRef.current = liveSeqRef.current;
      });
    };
    document.addEventListener('visibilitychange', onVisible);
    void (async () => {
      const initialByKey = await syncLive();
      if (!alive) return;
      syncedFloorRef.current = liveSeqRef.current;
      // 2단계: 초기 페이지에 대화가 적거나 실패한 부서만 병렬로 추가 페이지를 보강한다.
      await Promise.all(order.map(async (index) => {
        const key = sessionLinkKey(project.id, `role-${index}`);
        const seed = initialByKey.get(key);
        if (seed && (seed.messages.length >= CHAT_HISTORY_ENOUGH_MESSAGES || !seed.hasMore || seed.oldestId === null)) {
          return;
        }
        const result = await loadDeskChat(ipc, project.id, `role-${index}`, seed);
        if (!alive || !result) return;
        setHistory((prev) => ({ ...prev, [key]: mergeMobileMessages(prev[key] ?? [], result.messages) }));
        oldestIdRef.current = { ...oldestIdRef.current, [key]: result.oldestId };
        if (result.hasMore !== Boolean(hasMoreRef.current[key])) {
          hasMoreRef.current = { ...hasMoreRef.current, [key]: result.hasMore };
          setHasMoreByKey(hasMoreRef.current);
        }
      }));
    })();
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ipc, online, project, readonly, resyncNonce, link, recordStatus]);

  const linkKeyOf = (deskId: string): string => {
    const index = project?.roles?.findIndex((_role, i) => deskIdOfRole(project, i) === deskId) ?? -1;
    return sessionLinkKey(project?.id ?? '', `role-${index}`);
  };

  return {
    links,
    history,
    hasMoreByKey,
    statusByKey,
    rawStateByKey,
    async loadMore(deskId: string): Promise<void> {
      if (!ipc || !project) return;
      const key = linkKeyOf(deskId);
      const index = project.roles.findIndex((_role, i) => deskIdOfRole(project, i) === deskId);
      if (index < 0) return;
      const oldestId = oldestIdRef.current[key];
      if (!oldestId) return;
      try {
        const reply: IpcInvokeMap['chat:history']['response'] = await ipc.invoke(
          'chat:history', { projectId: project.id, roleKey: `role-${index}`, beforeItemId: oldestId, limit: CHAT_HISTORY_PAGE_ITEMS });
        const older = mapChatHistoryToMobileMessages(reply);
        if (older.length === 0) {
          if (!(reply as unknown as { hasMore?: boolean }).hasMore) {
            hasMoreRef.current = { ...hasMoreRef.current, [key]: false };
            setHasMoreByKey(hasMoreRef.current);
          }
          return;
        }
        setHistory((prev) => ({ ...prev, [key]: [...older, ...(prev[key] ?? [])] }));
        const newOldestId = (reply as unknown as { items?: Array<{ id?: string }> }).items?.[0]?.id ?? null;
        oldestIdRef.current = { ...oldestIdRef.current, [key]: newOldestId };
        if (!newOldestId || !(reply as unknown as { hasMore?: boolean }).hasMore) {
          hasMoreRef.current = { ...hasMoreRef.current, [key]: false };
          setHasMoreByKey(hasMoreRef.current);
        }
      } catch {
        // 조용히 처리
      }
    },
    async send(deskId: string, text: string, stagedImagePaths?: readonly string[]): Promise<void> {
      if (!ipc || !project) throw new Error('집 PC와 연결이 필요합니다.');
      const key = linkKeyOf(deskId);
      await sendDeskChat(
        ipc,
        project,
        deskId,
        linksRef.current[key],
        text,
        (sessionId) => link(key, sessionId),
        stagedImagePaths,
      );
    },
    async interrupt(deskId: string): Promise<boolean> {
      const sessionId = linksRef.current[linkKeyOf(deskId)];
      if (!ipc || !sessionId) return false;
      return (await ipc.invoke('chat:interrupt', { sessionId })).interrupted;
    },
  };
}

/** `chat:event` 묶음에서 세션 가동 상태(`running`/`waiting`/`error`/`idle`)와 현재 작업 ID를 추출한다. */
export function applyChatEventsToSessionStatus(
  currentStatus: Readonly<Record<string, MobileOfficeDeskStatus>>,
  currentTaskId: Readonly<Record<string, string | null>>,
  sessionId: string,
  events: readonly unknown[],
): {
  readonly statusById: Readonly<Record<string, MobileOfficeDeskStatus>>;
  readonly taskById: Readonly<Record<string, string | null>>;
} {
  let nextStatus: MobileOfficeDeskStatus | undefined;
  let nextTask: string | null | undefined;

  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue;
    const event = raw as ChatEventLike;
    const type = typeof event.type === 'string' ? event.type : '';
    if (type === 'session.state') {
      const to = typeof (event as { readonly to?: unknown }).to === 'string'
        ? (event as { readonly to: string }).to
        : '';
      if (to === 'BUSY') nextStatus = 'running';
      else if (to === 'AWAITING_USER_TUI') nextStatus = 'waiting';
      else if (to === 'EXITED') nextStatus = 'error';
      else if (to === 'IDLE_PROMPT' || to === 'STARTING' || to === 'PAUSED' || to === 'SWITCHING_MODEL') nextStatus = 'idle';
    } else if (
      type === 'turn.started'
      || type === 'user.message'
      || type === 'thinking.delta'
      || type === 'tool.started'
      || type === 'text.delta'
      || type === 'message.delta'
      || type === 'assistant.delta'
    ) {
      nextStatus = 'running';
    } else if (type === 'approval.requested') {
      nextStatus = 'waiting';
    } else if (type === 'error' || type === 'turn.error') {
      nextStatus = 'error';
    } else if (type === 'turn.ended' || type === 'turn.completed' || type === 'turn.aborted' || type === 'approval.resolved' || type === 'session.bound') {
      nextStatus = 'idle';
    } else if (type === 'session.exited') {
      nextStatus = 'error';
    }
    if (typeof event.taskId === 'string' && event.taskId.trim().length > 0) {
      nextTask = event.taskId.trim();
    }
  }

  return {
    statusById: nextStatus && currentStatus[sessionId] !== nextStatus
      ? { ...currentStatus, [sessionId]: nextStatus }
      : currentStatus,
    taskById: nextTask !== undefined && currentTaskId[sessionId] !== nextTask
      ? { ...currentTaskId, [sessionId]: nextTask }
      : currentTaskId,
  };
}

/** 활성 프로젝트의 역할 목록(`ProjectSummary.roles`)을 `<PixelBot />` 기반 `MobileOfficeDesk[]`로 변환한다. */
export function mapProjectRolesToDesks(
  project: Pick<ProjectSummary, 'id' | 'roles'> | null | undefined,
  statusById: Readonly<Record<string, MobileOfficeDeskStatus>> = {},
  taskById: Readonly<Record<string, string | null>> = {},
): readonly MobileOfficeDesk[] {
  if (!project || !Array.isArray(project.roles)) return [];
  return project.roles.map((role: ProjectRoleSpec, index: number): MobileOfficeDesk => {
    const isHead = role.rank === 'Head';
    const id = `${project.id}:${isHead ? 'head' : `body-${index}`}`;
    const deptName = role.dept?.trim() || (isHead ? 'Head 지휘실' : `부서 ${index + 1}`);
    const cliBase = CLI_DISPLAY_LABEL[role.cli] ?? role.cli;
    const cliLabel = role.model?.trim() ? `${cliBase} · ${role.model.trim()}` : cliBase;
    return {
      id,
      name: deptName,
      role: isHead ? 'Head' : 'Body',
      department: deptName,
      cli: role.cli,
      cliLabel,
      status: statusById[id] ?? 'idle',
      taskId: taskById[id] ?? null,
    };
  });
}

function applyDocumentTheme(theme: MobileThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement.classList;
  if (theme === 'paper') {
    root.remove(THEME_CLASS_NOCTURNE);
    root.add(THEME_CLASS_PAPER);
  } else {
    root.remove(THEME_CLASS_PAPER);
    root.add(THEME_CLASS_NOCTURNE);
  }
}

/**
 * 모바일 앱 루트 컴포넌트.
 * - 미연결: `RemoteConnectModal`(QR 페이로드 붙여넣기/6자리 코드 탭 · 수동 호스트 입력)을 렌더한다.
 * - 연결: `Nocturne` 5탭 `MobileShell` · `<PixelBot />` 2D 오피스 · 부서 직접 개입 · 신뢰 등급 승인 · 설정 탭을 실배선한다.
 */
export function MobileAppRoot({
  fetchImpl,
  platform = 'android',
  nowMs,
  totpPrompt,
  localNotifications,
  onSendError,
  initialDeviceName = '내 Android 기기',
  initialConnection = null,
  initialProjects = [],
  initialApprovals = [],
  initialDeptMessagesById = {},
  initialQueuedByDesk = {},
  initialPreviews = [],
  initialPreviewPayload = null,
  initialTrustTier,
  initialTheme = 'nocturne',
  initialTab = 'chat',
}: MobileAppRootProps) {
  const [connection, setConnection] = useState<MobileRemoteConnection | null>(initialConnection);
  const [submitting, setSubmitting] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<RemoteConnectionState>(
    () => initialConnection?.bridge.getConnectionState() ?? INITIAL_CONNECTION_STATE,
  );
  const [estopActive, setEstopActive] = useState(false);
  const [resyncNonce, setResyncNonce] = useState(0);
  const [notificationDenied, setNotificationDenied] = useState(false);
  const pendingApprovalIdRef = useRef<string | null>(null);
  const notifiedConnectionRef = useRef<MobileRemoteConnection | null>(null);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>(initialProjects);
  const [activeProjectId, setActiveProjectId] = useState<string | undefined>(initialProjects[0]?.id);
  const [approvals, setApprovals] = useState<readonly MobileApprovalEntry[]>(initialApprovals);
  const [submittingApprovalId, setSubmittingApprovalId] = useState<string | null>(null);
  const [approvalErrorById, setApprovalErrorById] = useState<Readonly<Record<string, string>>>({});
  const [deptMessagesById, setDeptMessagesById] = useState<Readonly<Record<string, readonly MobileDeptChatMessage[]>>>(
    initialDeptMessagesById,
  );
  const [queuedByRole, setQueuedByRole] = useState<Readonly<Record<string, readonly RemoteQueuedChatItem[]>>>(
    initialQueuedByDesk,
  );
  const [statusById, setStatusById] = useState<Readonly<Record<string, MobileOfficeDeskStatus>>>({});
  const [taskById, setTaskById] = useState<Readonly<Record<string, string | null>>>({});
  const [headDraft, setHeadDraft] = useState('');
  const [headSending, setHeadSending] = useState(false);
  /** 아이디어 노트를 연 시점의 프로젝트와 시작 모드. null이면 닫힘. */
  const [voiceTarget, setVoiceTarget] = useState<{
    readonly projectContext: VoiceProjectContext | null;
    readonly mode?: VoiceBrainstormMode;
  } | null>(null);
  const [voiceIdeas, setVoiceIdeas] = useState<readonly OfflineVoiceIdeaItem[]>(() => loadOfflineVoiceIdeas());
  const [voiceLabEnabled, setVoiceLabEnabled] = useState(() => loadVoiceBrainstormPrefs().enabled);
  const ideaSendRef = useRef(false);
  const [theme, setTheme] = useState<MobileThemeMode>(initialTheme);
  const [categoryPreferences, setCategoryPreferences] = useState<PushCategoryPreferences>(() => readPushCategoryPreferences());
  const categoryPrefsRef = useRef(categoryPreferences);
  categoryPrefsRef.current = categoryPreferences;
  const [pushPreferences, setPushPreferences] = useState<MobilePushPreferences>(() => toLegacyPushPreferences(categoryPreferences));
  const [keepAliveEnabled, setKeepAliveEnabled] = useState(() => readKeepAliveEnabled());
  const handleCategoryPreferencesChange = (next: PushCategoryPreferences) => {
    categoryPrefsRef.current = next;
    setCategoryPreferences(next);
    writePushCategoryPreferences(next);
  };
  const handleKeepAliveChange = (enabled: boolean) => {
    setKeepAliveEnabled(enabled);
    writeKeepAliveEnabled(enabled);
    if (enabled) void startKeepAlive(KEEP_ALIVE_RESTORE_TITLE);
    else void stopKeepAlive();
  };
  const [autoScroll, setAutoScroll] = useState<boolean>(() => readStoredAutoScroll());
  const [deptCardDisplayMode, setDeptCardDisplayMode] = useState<MobileDeptCardDisplayMode>(
    () => readStoredDeptCardDisplayMode(),
  );
  const [designLexiconSync, setDesignLexiconSync] = useState<StoredDesignLexiconSync>(
    () => readStoredDesignLexiconSync(),
  );
  const [treeOpenDeptId, setTreeOpenDeptId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<MobileTabId>(initialTab);
  const [previews, setPreviews] = useState<readonly PreviewEntry[]>(initialPreviews);
  const [previewsRefreshing, setPreviewsRefreshing] = useState(false);
  const [selectedPreviewPath, setSelectedPreviewPath] = useState<string | null>(null);
  const [previewPayload, setPreviewPayload] = useState<MobilePreviewPayload | null>(initialPreviewPayload);

  const previewLoadRef = useRef(0);
  const previewBlobUrlRef = useRef<string | null>(null);

  const revokePreviewBlobUrl = useCallback(() => {
    if (previewBlobUrlRef.current) {
      URL.revokeObjectURL(previewBlobUrlRef.current);
      previewBlobUrlRef.current = null;
    }
  }, []);

  useEffect(() => () => revokePreviewBlobUrl(), [revokePreviewBlobUrl]);

  const pushPrefsRef = useRef<MobilePushPreferences>(pushPreferences);
  pushPrefsRef.current = pushPreferences;

  const activeProjectIdRef = useRef<string | undefined>(activeProjectId);
  activeProjectIdRef.current = activeProjectId ?? projects[0]?.id;

  const [deepLinkBanner, setDeepLinkBanner] = useState<{ parsed: ParsedPairingQrPayload; hostAddress: string } | null>(null);

  const [keeper] = useState(() => createCredentialKeeper(createNativeSecureCredentialStore()));

  const resetSession = () => {
    revokePreviewBlobUrl();
    setConnection(null);
    setConnectionState(INITIAL_CONNECTION_STATE);
    setProjects([]);
    setActiveProjectId(undefined);
    setApprovals([]);
    setDeptMessagesById({});
    setQueuedByRole({});
    setStatusById({});
    setTaskById({});
    setEstopActive(false);
    setTreeOpenDeptId(null);
    setPreviews([]);
    setSelectedPreviewPath(null);
    setPreviewPayload(null);
  };

  const openConnection = (credentials: MobilePairedCredentials, session: number) =>
    createMobileRemoteConnection(credentials, {
      ...(fetchImpl ? { fetchImpl } : {}),
      platform,
      ...(nowMs ? { nowMs } : {}),
      ...(totpPrompt ? { totpPrompt } : {}),
      ...(localNotifications ? { localNotifications } : {}),
      getPushPreferences: () => categoryPrefsRef.current,
      onSendError: (channel, error) => {
        onSendError?.(channel, error);
        if (channel !== 'chat:approval-decide') return;
        const id = pendingApprovalIdRef.current;
        if (!id) return;
        setApprovalErrorById((prev) => ({ ...prev, [id]: error.message }));
      },
      onResyncRequired: () => setResyncNonce((nonce) => nonce + 1),
      onHostStatus: (status) => {
        if (typeof status.estop === 'boolean') setEstopActive(status.estop);
      },
      onCredentialsUpdated: async (next) => { await keeper.save(session, next); },
      onSessionRevoked: () => {
        if (!keeper.isCurrent(session)) return;
        void keeper.clear();
        resetSession();
        setPairingError(SESSION_REVOKED_GUIDANCE);
      },
    });

  // 앱 실행 시 저장된 페어링으로 자동 재연결한다. 그 사이 수동 페어링이 시작되면 복원을 버린다.
  useEffect(() => {
    if (initialConnection) return;
    let alive = true;
    const session = keeper.begin();
    void keeper.load().then((saved) => {
      if (alive && saved && keeper.isCurrent(session)) setConnection(openConnection(saved, session));
    });
    return () => { alive = false; };
  }, [keeper]);

  // aistro://pair 딥링크 소비: usbUrl(loopback)을 포함해 모두 확인 배너로만 보낸다.
  useEffect(() => {
    const checkDeepLink = async () => {
      const { url } = await consumePendingPairUrl();
      if (!url) return;
      const parsed = decodePairingDeepLinkUrl(url);
      if (!parsed || !deepLinkRequiresConfirmation(parsed)) return;
      setDeepLinkBanner({ parsed, hostAddress: deepLinkBannerAddress(parsed) });
    };
    void checkDeepLink();
    const onVisible = () => { if (document.visibilityState === 'visible') void checkDeepLink(); };
    const onFocus = () => void checkDeepLink();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, [keeper]);

  const trustTier: MobileDeviceTrustTier =
    initialTrustTier ?? connection?.credentials.trustTier ?? 'standard';

  useEffect(() => {
    applyDocumentTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!connection) return;
    const { bridge, pushRouter, hostId } = connection;
    let alive = true;
    setConnectionState(bridge.getConnectionState());

    const unsubscribeState = bridge.onConnectionStateChange((next) => {
      if (alive) setConnectionState(next);
    });
    const unsubscribers: Array<() => void> = [];

    unsubscribers.push(
      bridge.ipc.on('gate:opened', (payload) => {
        if (pushPrefsRef.current.approvals) {
          void pushRouter.handleEvent({ channel: 'gate:opened', payload, hostId }).catch(() => undefined);
        }
      }),
    );
    unsubscribers.push(
      bridge.ipc.on('head:review-queued', (payload) => {
        if (pushPrefsRef.current.taskDone) {
          void pushRouter.handleEvent({ channel: 'head:review-queued', payload, hostId }).catch(() => undefined);
        }
      }),
    );
    unsubscribers.push(
      bridge.ipc.on('chat:blocker-ping-changed', (payload) => {
        if (pushPrefsRef.current.errors) {
          void pushRouter.handleEvent({ channel: 'chat:blocker-ping-changed', payload, hostId }).catch(() => undefined);
        }
      }),
    );
    unsubscribers.push(
      bridge.ipc.on('chain:estop-state', (payload) => {
        if (alive) setEstopActive(Boolean(payload.active));
        if (pushPrefsRef.current.errors) {
          void pushRouter.handleEvent({ channel: 'chain:estop-state', payload, hostId }).catch(() => undefined);
        }
      }),
    );
    unsubscribers.push(
      bridge.ipc.on('chat:event', (payload) => {
        if (alive) {
          setApprovals((prev) => applyChatEventsToApprovals(prev, payload.sessionId, payload.events));
          setDeptMessagesById((prev) => applyChatEventsToDeptMessages(prev, payload.sessionId, payload.events));
          setStatusById((prevStatus) => {
            const updated = applyChatEventsToSessionStatus(prevStatus, taskById, payload.sessionId, payload.events);
            if (updated.taskById !== taskById) {
              setTaskById(updated.taskById);
            }
            return updated.statusById;
          });
        }
        if (pushPrefsRef.current.approvals) {
          void pushRouter.handleEvent({ channel: 'chat:event', payload, hostId }).catch(() => undefined);
        }
      }),
    );

    unsubscribers.push(
      bridge.ipc.on('push:head-notify', (payload) => {
        void pushRouter.handleEvent({ channel: 'push:head-notify', payload, hostId }).catch(() => undefined);
      }),
    );
    unsubscribers.push(
      bridge.ipc.on('chat:queued-updated', (payload) => {
        if (!alive) return;
        if (activeProjectIdRef.current && payload.projectId !== activeProjectIdRef.current) return;
        setQueuedByRole((prev) => ({ ...prev, [payload.roleKey]: payload.items }));
      }),
    );

    const loadProjectList = async () => {
      try {
        const result = await bridge.ipc.invoke('project:list', {});
        if (!alive) return;
        const listed = Array.isArray(result?.projects) ? result.projects : [];
        setProjects(listed);
        setActiveProjectId((prev) => (prev && listed.some((p) => p.id === prev) ? prev : listed[0]?.id));
      } catch {
        // 연결 복구 전 일시적 실패는 무시하고 연결 유지
      }
    };
    unsubscribers.push(onRestructureCompleted(bridge.ipc, () => void loadProjectList()));

    const loadProjects = async () => {
      await loadProjectList();
      if (!alive) return;
      try {
        const listedPreviews = await bridge.ipc.invoke('preview:list', {});
        if (!alive) return;
        if (Array.isArray(listedPreviews?.entries)) {
          setPreviews(listedPreviews.entries);
        }
      } catch {
        // 프리뷰 목록 초기 조회 실패는 무시
      }
    };

    const stopReload = reloadOnMobileConnected(bridge, loadProjects);
    void bridge.connect().catch(() => undefined);

    return () => {
      alive = false;
      stopReload();
      for (const unsubscribe of unsubscribers) unsubscribe();
      unsubscribeState();
      bridge.disconnect();
    };
  }, [connection]);

  const applySyncedDesignLexicon = useCallback((settings: GlobalAppSettings | null | undefined) => {
    const next: StoredDesignLexiconSync = {
      enabled: resolveExperimentalDesignLexicon(settings),
      packs: resolveExperimentalDesignLexiconPacks(settings),
    };
    setDesignLexiconSync(next);
    writeStoredDesignLexiconSync(next);
  }, []);

  useEffect(() => {
    const ipc = connection?.bridge.ipc;
    if (!ipc || connectionState.status !== 'connected') return;
    let alive = true;
    const syncDesignLexicon = async () => {
      try {
        const res = await ipc.invoke('settings:global-read', {});
        if (!alive || !res?.settings) return;
        applySyncedDesignLexicon(res.settings);
      } catch {
        // 원격 설정 일시 조회 실패 시 마지막 동기화값 유지
      }
    };
    void syncDesignLexicon();
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void syncDesignLexicon();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      alive = false;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [connection, connectionState.status, applySyncedDesignLexicon]);

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId],
  );

  useEffect(() => {
    const ipc = connection?.bridge.ipc;
    const projectId = activeProject?.id;
    if (!ipc || connectionState.status !== 'connected' || !projectId) return;
    let alive = true;
    void ipc.invoke('chat:queued-list', { projectId })
      .then((res) => {
        if (!alive || !res?.byRole) return;
        setQueuedByRole(res.byRole);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [connection, connectionState.status, activeProject?.id]);

  const queuedByDesk = useMemo(
    () => projectQueuedByRoleToDesks(activeProject, queuedByRole),
    [activeProject, queuedByRole],
  );

  const deskSessions = useDeskSessions(
    connection?.bridge.ipc ?? null, connectionState.status === 'connected', activeProject, trustTier === 'readonly', resyncNonce,
    connectionState.lastSeq);

  useEffect(() => {
    restoreBackgroundKeepAliveIfEnabled();
  }, []);

  useEffect(() => {
    if (connectionState.status !== 'connected') return;
    restoreBackgroundKeepAliveIfEnabled();
  }, [connectionState.status]);

  useEffect(() => {
    if (!connection || connectionState.status !== 'connected') return;
    if (notifiedConnectionRef.current === connection) return;
    notifiedConnectionRef.current = connection;
    void connection.ensureNotificationPermission().then((result) => {
      if (notifiedConnectionRef.current !== connection) return;
      setNotificationDenied(result === 'denied');
    });
  }, [connection, connectionState.status]);
  const { links, history } = deskSessions;
  const sessionToDesk = useMemo(() => mapSessionsToDesks(projects, links), [projects, links]);
  const deskMessagesById = useMemo(
    () => projectMessagesToDesks(activeProject, links, history, deptMessagesById),
    [activeProject, links, history, deptMessagesById],
  );

  const officeDesks = useMemo(
    () => mapProjectRolesToDesks(
      activeProject,
      { ...projectDeskStatusesByKey(activeProject, deskSessions.statusByKey), ...aliasByDesk(statusById, sessionToDesk) },
      aliasByDesk(taskById, sessionToDesk),
    ),
    [activeProject, deskSessions.statusByKey, statusById, taskById, sessionToDesk],
  );

  /** 2D 오피스 · 부서 카드의 상태 점은 PC처럼 원본 세션 상태(`chat:open(start:false)` · `chat:surface-state`)로 그린다. */
  const viewDesks = useMemo(
    () => attachSessionStates(activeProject, officeDesks, deskSessions.rawStateByKey, links),
    [activeProject, officeDesks, deskSessions.rawStateByKey, links],
  );

  const headDesk = useMemo(
    () => officeDesks.find((desk) => desk.role === 'Head') ?? officeDesks[0] ?? null,
    [officeDesks],
  );

  const treeOpenDept = useMemo(
    () => (treeOpenDeptId ? (viewDesks.find((desk) => desk.id === treeOpenDeptId) ?? null) : null),
    [viewDesks, treeOpenDeptId],
  );

  const handleOpenWorkTreeAiChat = useCallback(
    (ai: string) => {
      const key = ai.trim().toLowerCase();
      if (!key) return;
      const targetCli = key === 'gemini' ? 'agy' : key === 'gpt' ? 'codex' : key;
      const matched =
        officeDesks.find((desk) => desk.cli === targetCli && desk.role === 'Body') ??
        officeDesks.find((desk) => desk.cli === targetCli) ??
        officeDesks.find((desk) => `${desk.cliLabel ?? ''} ${desk.name}`.toLowerCase().includes(key)) ??
        null;
      if (matched) setTreeOpenDeptId(matched.id);
    },
    [officeDesks],
  );

  const headSessionId = headDesk?.id ?? (activeProject ? `${activeProject.id}:head` : 'head');
  const headMessages = deskMessagesById[headSessionId] ?? [];
  const headLoading = headDesk?.status === 'running' || headSending;

  const hasMoreByDesk = useMemo<Readonly<Record<string, boolean>>>(() => {
    if (!activeProject || !Array.isArray(activeProject.roles)) return {};
    const next: Record<string, boolean> = {};
    activeProject.roles.forEach((_role, index) => {
      const key = sessionLinkKey(activeProject.id, `role-${index}`);
      if (deskSessions.hasMoreByKey[key]) {
        next[deskIdOfRole(activeProject, index)] = true;
      }
    });
    return next;
  }, [activeProject, deskSessions.hasMoreByKey]);

  const headHasMore = Boolean(hasMoreByDesk[headSessionId]);
  const handleHeadLoadMore = useCallback(
    () => deskSessions.loadMore(headSessionId),
    [deskSessions, headSessionId],
  );
  const headScroll = useMobileChatScroll({
    scrollKey: headSessionId,
    messages: headMessages,
    loading: headLoading,
    autoScroll,
    active: activeTab === 'chat',
    onLoadMore: headHasMore ? handleHeadLoadMore : undefined,
  });

  const projectOptions: readonly MobileProjectOption[] = useMemo(
    () =>
      projects.map((project) => ({
        id: project.id,
        name: project.name,
        pendingCount: approvals.filter((item) =>
          (sessionToDesk[item.sessionId] ?? item.sessionId).startsWith(`${project.id}:`)).length,
      })),
    [projects, approvals, sessionToDesk],
  );

  const approvalItems: readonly MobileApprovalItem[] = useMemo(
    () =>
      approvals.map((entry) => ({
        id: `${entry.sessionId}:${entry.approvalId}`,
        title: entry.title,
        detail: entry.detail,
        requiresTotp: entry.requiresTotp === true,
        kind: entry.kind,
        createdAt: entry.createdAt,
      })),
    [approvals],
  );

  const handleSubmit = async (payload: RemotePairingSubmitPayload) => {
    setPairingError(null);
    if (payload.mode === 'manual') {
      setPairingError(MANUAL_PAIRING_GUIDANCE);
      return;
    }
    if (!payload.qrPayload) {
      setPairingError('QR 페어링 페이로드가 비어 있습니다.');
      return;
    }
    setSubmitting(true);
    const session = keeper.begin();
    try {
      const credentials = await requestMobilePairing(
        {
          qr: payload.qrPayload,
          deviceName: payload.deviceName,
          totpCode: payload.totpCode,
        },
        {
          ...(fetchImpl ? { fetchImpl } : {}),
          platform,
          ...(nowMs ? { nowMs } : {}),
        },
      );
      void keeper.save(session, credentials);
      const nextConnection = openConnection(credentials, session);
      resetSession();
      rememberRecentRemoteHost({
        hostName: nextConnection.hostLabel, lanUrl: credentials.lanUrl, tailscaleUrl: credentials.tailscaleUrl,
      });
      setConnection(nextConnection);
    } catch (error) {
      setPairingError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisconnect = async () => {
    connection?.bridge.disconnect();
    const cleared = await keeper.clear();
    resetSession();
    setPairingError(cleared ? null : LOGOUT_CLEAR_FAILED_GUIDANCE);
  };

  const handleReconnect = () => {
    if (!connection) return;
    connection.bridge.disconnect();
    void connection.bridge.connect().catch(() => undefined);
  };

  const handleAutoScrollChange = useCallback((next: boolean) => {
    setAutoScroll(next);
    writeStoredAutoScroll(next);
  }, []);

  const handleDeptCardDisplayModeChange = useCallback((next: MobileDeptCardDisplayMode) => {
    setDeptCardDisplayMode(next);
    writeStoredDeptCardDisplayMode(next);
  }, []);

  const handleEstop = (active: boolean) => {
    connection?.bridge.ipc.send('chain:estop', { active });
  };

  const refreshPreviews = useCallback(async () => {
    if (!connection) return;
    setPreviewsRefreshing(true);
    try {
      const reply = await connection.bridge.ipc.invoke('preview:list', {});
      if (Array.isArray(reply?.entries)) {
        setPreviews(reply.entries);
      }
    } catch {
      // 일시적 조회 오류는 기존 목록 유지
    } finally {
      setPreviewsRefreshing(false);
    }
  }, [connection]);

  const loadPreview = useCallback(
    async (entry: PreviewEntry) => {
      const ipc = connection?.bridge.ipc;
      if (!ipc) return;
      const generation = ++previewLoadRef.current;
      const { source } = entry;
      const location = source.type === 'file' ? source.path : source.url;
      setSelectedPreviewPath(location);
      setPreviewPayload({ kind: 'loading' });
      revokePreviewBlobUrl();

      const classify = classifyTabletPreviewSupport(source);
      if (!classify.supported) {
        if (generation === previewLoadRef.current) {
          setPreviewPayload({ kind: 'unsupported', message: classify.message });
        }
        return;
      }

      if (source.type !== 'file') return;
      const { kind, path } = source;
      const ext = path.split('.').at(-1)?.toLowerCase() ?? '';
      const fileTitle = path.split(/[\\/]/).at(-1) ?? path;

      if (kind === 'document' || ext === 'docx') {
        try {
          const reply = await ipc.invoke('preview:parse-office', { path });
          if (generation !== previewLoadRef.current) return;
          if (!reply.ok) throw new Error(reply.reason);
          if (reply.kind === 'docx' && reply.blocks) {
            setPreviewPayload({ kind: 'docx', blocks: reply.blocks, title: fileTitle });
          } else {
            setPreviewPayload({ kind: 'error', message: '이 문서 파일 형식의 프리뷰를 지원하지 않습니다.' });
          }
        } catch {
          if (generation === previewLoadRef.current) {
            setPreviewPayload({ kind: 'error', message: '집 PC에서 문서 프리뷰를 읽을 수 없습니다.' });
          }
        }
        return;
      }

      if (kind === 'spreadsheet' && ext === 'xlsx') {
        try {
          const reply = await ipc.invoke('preview:parse-office', { path });
          if (generation !== previewLoadRef.current) return;
          if (!reply.ok) throw new Error(reply.reason);
          if (reply.kind === 'xlsx' && reply.sheets) {
            setPreviewPayload({ kind: 'xlsx', sheets: reply.sheets, title: fileTitle });
          } else {
            setPreviewPayload({ kind: 'error', message: '이 스프레드시트 파일 형식의 프리뷰를 지원하지 않습니다.' });
          }
        } catch {
          if (generation === previewLoadRef.current) {
            setPreviewPayload({ kind: 'error', message: '집 PC에서 스프레드시트 프리뷰를 읽을 수 없습니다.' });
          }
        }
        return;
      }

      if (kind === 'spreadsheet' && (ext === 'csv' || ext === 'tsv')) {
        try {
          const reply = await ipc.invoke('preview:read', { path });
          if (!reply.ok) throw new Error(reply.reason);
          const bytes = toPreviewBytes(reply.data);
          const text = new TextDecoder().decode(bytes);
          const delimiter = ext === 'tsv' ? '\t' : ',';
          const rows = parseDelimitedTable(text, delimiter);
          if (generation !== previewLoadRef.current) return;
          setPreviewPayload({
            kind: 'xlsx',
            title: fileTitle,
            sheets: [{ name: fileTitle, rows, truncated: rows.length >= 500 }],
          });
        } catch {
          if (generation === previewLoadRef.current) {
            setPreviewPayload({ kind: 'error', message: 'CSV/TSV 파일을 불러올 수 없습니다.' });
          }
        }
        return;
      }

      if (kind === 'web') {
        try {
          const reply = await ipc.invoke('preview:read', { path });
          if (generation !== previewLoadRef.current) return;
          if (reply.ok) {
            const rawHtml = new TextDecoder().decode(toPreviewBytes(reply.data));
            if (isDevSourceHtml(rawHtml)) {
              setPreviewPayload({ kind: 'unsupported', message: DEV_SOURCE_HTML_GUIDANCE });
              return;
            }
            const previewUrl = await connection.bridge.createPreviewUrl?.(path);
            if (generation !== previewLoadRef.current) return;
            if (previewUrl) {
              setPreviewPayload({ kind: 'html', title: fileTitle, url: previewUrl });
              return;
            }
            const html = await inlineLocalHtmlAssets(rawHtml, path, async (relPath) => {
              const dir = /[\\/]/.test(path) ? path.replace(/[\\/][^\\/]*$/, '') : '';
              const imgPath = dir ? `${dir}/${relPath}` : relPath;
              try {
                const assetReply = await ipc.invoke('preview:read', { path: imgPath });
                if (!assetReply.ok) return null;
                return toPreviewBytes(assetReply.data);
              } catch {
                return null;
              }
            });
            if (utf8ByteLength(html) > MAX_INLINE_HTML_BYTES) throw new InlineHtmlLimitError();
            if (generation !== previewLoadRef.current) return;
            setPreviewPayload({ kind: 'html', title: fileTitle, srcDoc: html });
            return;
          }
          const fallbackUrl = await connection.bridge.createPreviewUrl?.(path);
          if (generation !== previewLoadRef.current) return;
          if (fallbackUrl) {
            setPreviewPayload({ kind: 'html', title: fileTitle, url: fallbackUrl });
            return;
          }
          throw new Error(reply.reason);
        } catch (error) {
          if (generation === previewLoadRef.current) {
            setPreviewPayload({
              kind: 'error',
              message: error instanceof InlineHtmlLimitError ? INLINE_HTML_LIMIT_MESSAGE : 'HTML 파일을 불러올 수 없습니다.',
            });
          }
        }
        return;
      }

      if (kind === 'pdf') {
        try {
          const reply = await ipc.invoke('preview:read', { path });
          if (!reply.ok) throw new Error(reply.reason);
          const bytes = toPreviewBytes(reply.data);
          const blob = new Blob([bytes], { type: 'application/pdf' });
          const blobUrl = URL.createObjectURL(blob);
          if (generation !== previewLoadRef.current) {
            URL.revokeObjectURL(blobUrl);
            return;
          }
          previewBlobUrlRef.current = blobUrl;
          setPreviewPayload({ kind: 'pdf', title: fileTitle, blobUrl });
        } catch {
          if (generation === previewLoadRef.current) {
            setPreviewPayload({ kind: 'error', message: 'PDF 파일을 불러올 수 없습니다.' });
          }
        }
        return;
      }

      if (kind === 'audio') {
        try {
          const reply = await ipc.invoke('preview:read', { path });
          if (!reply.ok) throw new Error(reply.reason);
          const bytes = toPreviewBytes(reply.data);
          const audioMimeMap: Readonly<Record<string, string>> = {
            mp3: 'audio/mpeg',
            wav: 'audio/wav',
            ogg: 'audio/ogg',
            m4a: 'audio/mp4',
            flac: 'audio/flac',
          };
          const mime = audioMimeMap[ext] ?? 'audio/mpeg';
          const blob = new Blob([bytes], { type: mime });
          const blobUrl = URL.createObjectURL(blob);
          if (generation !== previewLoadRef.current) {
            URL.revokeObjectURL(blobUrl);
            return;
          }
          previewBlobUrlRef.current = blobUrl;
          setPreviewPayload({ kind: 'audio', title: fileTitle, blobUrl });
        } catch {
          if (generation === previewLoadRef.current) {
            setPreviewPayload({ kind: 'error', message: '오디오 파일을 불러올 수 없습니다.' });
          }
        }
        return;
      }

      if (kind === 'image') {
        try {
          const reply = await ipc.invoke('preview:read', { path });
          if (!reply.ok) throw new Error(reply.reason);
          const bytes = toPreviewBytes(reply.data);
          const mime = previewImageMimeFromExtension(ext);
          if (!mime) {
            if (generation === previewLoadRef.current) {
              setPreviewPayload({ kind: 'error', message: '이 이미지 형식은 미리보기를 지원하지 않습니다.' });
            }
            return;
          }
          let b64 = '';
          for (let i = 0; i < bytes.length; i += 1024) {
            b64 += String.fromCharCode(...bytes.subarray(i, i + 1024));
          }
          if (generation === previewLoadRef.current) {
            setPreviewPayload({
              kind: 'image',
              mimeType: mime,
              dataUrl: `data:${mime};base64,${btoa(b64)}`,
              title: fileTitle,
            });
          }
        } catch {
          if (generation === previewLoadRef.current) {
            setPreviewPayload({ kind: 'error', message: '이미지를 불러올 수 없습니다.' });
          }
        }
        return;
      }

      try {
        const reply = await ipc.invoke('preview:read', { path });
        if (!reply.ok) throw new Error(reply.reason);
        const bytes = toPreviewBytes(reply.data);
        const content = new TextDecoder().decode(bytes.subarray(0, 512 * 1024));
        if (generation !== previewLoadRef.current) return;
        if (kind === 'markdown') {
          setPreviewPayload({ kind: 'markdown', content, title: fileTitle });
        } else {
          setPreviewPayload({ kind: 'code', content, path });
        }
      } catch {
        if (generation === previewLoadRef.current) {
          setPreviewPayload({ kind: 'error', message: '집 PC에서 이 프리뷰를 읽을 수 없습니다.' });
        }
      }
    },
    [connection, revokePreviewBlobUrl],
  );

  const handleOpenPreviewFromChat = useCallback(
    (path: string, kind: PreviewKind) => {
      setTreeOpenDeptId(null);
      setActiveTab('preview');
      void loadPreview({
        source: { type: 'file', path, kind, sizeBytes: 0, mime: null },
        sourceTaskId: null,
        detectedAt: '',
      });
    },
    [loadPreview],
  );

  const appendSystemMessage = (deptId: string, text: string) => {
    setDeptMessagesById((prev) => {
      const current = prev[deptId] ?? [];
      const next: MobileDeptChatMessage = {
        id: `local-${deptId}-${Date.now()}-${current.length}`, role: 'system', text, ts: nowPcIso(),
      };
      return { ...prev, [deptId]: [...current, next].slice(-MAX_MESSAGES_PER_DEPT) };
    });
  };

  const appendOptimisticUserMessage = (deptId: string, text: string, imageCount: number) => {
    const summary = imageCount > 0
      ? (text ? `${text}\n[이미지 ${imageCount}장]` : `[이미지 ${imageCount}장]`)
      : text;
    if (!summary) return;
    setDeptMessagesById((prev) => {
      const current = prev[deptId] ?? [];
      const next: MobileDeptChatMessage = {
        id: `local-user-${deptId}-${Date.now()}-${current.length}`,
        role: 'user',
        text: summary,
        ts: nowPcIso(),
      };
      return { ...prev, [deptId]: [...current, next].slice(-MAX_MESSAGES_PER_DEPT) };
    });
  };

  /** 보낸 메시지는 메인 PC가 `user.message`로 되돌려 줄 때 표시하며, 이미지 전송 시 낙관적 요약을 즉시 표시한다. */
  const handleSendDeptMessage = async (
    deptId: string,
    text: string,
    images?: readonly PreparedMobileImage[],
  ) => {
    if (!connection || trustTier === 'readonly') return;
    const trimmed = text.trim();
    const imageList = images ?? [];
    if (!trimmed && imageList.length === 0) return;
    let stagedPaths: readonly string[] = [];
    try {
      stagedPaths = imageList.length > 0
        ? await stageMobileImages(connection.bridge.ipc, imageList)
        : [];
      await deskSessions.send(deptId, trimmed, stagedPaths);
      if (imageList.length > 0) {
        appendOptimisticUserMessage(deptId, trimmed, imageList.length);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const isBusyLike = reason === 'busy' || reason === 'awaiting-approval' || /\bbusy\b/i.test(reason);
      if (isBusyLike && activeProject && (imageList.length === 0 || stagedPaths.length > 0)) {
        const liveSessionId = Object.entries(sessionToDesk).find(([, mapped]) => mapped === deptId)?.[0];
        if (liveSessionId) {
          setStatusById((prev) => ({ ...prev, [liveSessionId]: reason === 'awaiting-approval' ? 'waiting' : 'running' }));
        }
        if (imageList.length === 0) {
          await handleQueueAdd(deptId, trimmed);
        } else {
          await queueStaged(deptId, trimmed, imageList, stagedPaths);
        }
        return;
      }
      const fallback = imageList.length > 0
        ? (trimmed ? `${trimmed}\n[이미지 ${imageList.length}장]` : `[이미지 ${imageList.length}장]`)
        : trimmed;
      appendSystemMessage(deptId, `전송하지 못했습니다 (${reason})\n${fallback}`);
      throw error instanceof Error ? error : new Error(reason);
    }
  };

  const handleInterruptDept = async (deptId: string) => {
    if (!connection || trustTier === 'readonly') return;
    const interrupted = await deskSessions.interrupt(deptId).catch(() => false);
    if (!interrupted) appendSystemMessage(deptId, '중단할 응답이 없습니다.');
  };

  const mutateQueued = async (
    deptId: string,
    action: 'add' | 'edit' | 'remove' | 'send-now' | 'force-send',
    options: {
      readonly itemId?: string;
      readonly text?: string;
      readonly attachments?: readonly ChatPathAttachment[];
    } = {},
    fallbackError: string,
  ) => {
    if (!connection || trustTier === 'readonly' || !activeProject) return;
    const roleKey = mapDeskIdToRoleKey(activeProject, deptId);
    const res = await connection.bridge.ipc.invoke('chat:queued-mutate', {
      projectId: activeProject.id,
      roleKey,
      action,
      ...(options.itemId !== undefined ? { itemId: options.itemId } : {}),
      ...(options.text !== undefined ? { text: options.text } : {}),
      ...(options.attachments !== undefined ? { attachments: options.attachments } : {}),
    });
    if (!res.ok) {
      const reason = res.error ?? fallbackError;
      appendSystemMessage(deptId, reason);
      throw new Error(reason);
    }
  };

  /** 이미 스테이징한 이미지를 예약에 붙인다. PC 전송 시 메인이 이미지 확장자를 이미지 조각으로 바꾼다. */
  const queueStaged = async (
    deptId: string,
    text: string,
    images: readonly PreparedMobileImage[],
    paths: readonly string[],
  ) => {
    const attachments = paths.map((path, index): ChatPathAttachment => ({
      kind: 'file', path, name: images[index]!.name,
    }));
    await mutateQueued(deptId, 'add', { text, attachments }, '예약 추가에 실패했습니다.');
  };

  const handleQueueAdd = async (deptId: string, text: string, images: readonly PreparedMobileImage[] = []) => {
    const trimmed = text.trim();
    if (images.length === 0) {
      if (trimmed) await mutateQueued(deptId, 'add', { text: trimmed }, '예약 추가에 실패했습니다.');
      return;
    }
    if (!connection || trustTier === 'readonly' || !activeProject) return;
    await queueStaged(deptId, trimmed, images, await stageMobileImages(connection.bridge.ipc, images));
  };

  const handleQueueEdit = async (deptId: string, itemId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    await mutateQueued(deptId, 'edit', { itemId, text: trimmed }, '예약 수정에 실패했습니다.');
  };

  const handleQueueRemove = async (deptId: string, itemId: string) => {
    await mutateQueued(deptId, 'remove', { itemId }, '예약 취소에 실패했습니다.');
  };

  const handleQueueSendNow = async (deptId: string, itemId: string) => {
    await mutateQueued(deptId, 'send-now', { itemId }, '지금 보내기에 실패했습니다.');
  };

  const handleForceSend = async (deptId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    await mutateQueued(deptId, 'force-send', { text: trimmed }, '강제 전송에 실패했습니다.');
  };

  const handleHeadSubmit = async (trimmed: string, images: readonly PreparedMobileImage[]) => {
    if ((!trimmed && images.length === 0) || headSending || trustTier === 'readonly') return;
    setHeadSending(true);
    headScroll.jumpToBottom();
    try {
      await handleSendDeptMessage(headSessionId, trimmed, images);
      setHeadDraft('');
    } finally {
      setHeadSending(false);
    }
  };

  const handleHeadQueueAdd = async (trimmed: string, images: readonly PreparedMobileImage[] = []) => {
    if ((!trimmed && images.length === 0) || headSending || trustTier === 'readonly') return;
    setHeadSending(true);
    headScroll.jumpToBottom();
    try {
      await handleQueueAdd(headSessionId, trimmed, images);
      setHeadDraft('');
    } finally {
      setHeadSending(false);
    }
  };

  const handleHeadForceSend = async (trimmed: string) => {
    if (!trimmed || headSending || trustTier === 'readonly' || headDesk?.status !== 'running') return;
    setHeadSending(true);
    headScroll.jumpToBottom();
    try {
      await handleForceSend(headSessionId, trimmed);
      setHeadDraft('');
    } finally {
      setHeadSending(false);
    }
  };

  /** 현재 프로젝트 Head에게 보낸다. 작업 중이면 예약하고, 보내지 못하면 던진다. */
  const sendToCurrentHead = async (message: string) => {
    if (!connection || trustTier === 'readonly' || !activeProject) {
      throw new Error('지금은 Head에게 보낼 수 없습니다.');
    }
    if (headDesk?.status === 'running' || headDesk?.status === 'waiting') {
      await handleQueueAdd(headSessionId, message);
      return;
    }
    await handleSendDeptMessage(headSessionId, message);
  };

  /** 프로젝트를 고른 뒤 연 시트는 그 Head에게만 보낸다. 던지면 시트가 초안을 유지한다. */
  const handleVoiceSendToHead = async (message: string, variant: 'structured' | 'raw') => {
    const openedProjectId = voiceTarget?.projectContext?.projectId;
    if (!voiceTarget || (openedProjectId && openedProjectId !== activeProject?.id)) {
      throw new Error('지금은 Head에게 보낼 수 없습니다.');
    }
    // 정리본 문구에는 지시가 이미 있고, 원문 문구에는 여기서 붙인다.
    await sendToCurrentHead(
      variant === 'raw' ? `${HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE}\n\n${message}` : message,
    );
  };

  const openVoiceSheet = (mode?: VoiceBrainstormMode) => setVoiceTarget({
    projectContext: activeProject ? { projectId: activeProject.id, projectName: activeProject.name } : null,
    ...(mode ? { mode } : {}),
  });

  /** 전송에 성공한 메모만 보관함에서 지운다. */
  const sendVoiceIdeas = async (items: readonly OfflineVoiceIdeaItem[]) => {
    if (items.length === 0) return;
    if (ideaSendRef.current) throw new Error('이미 보내는 중입니다.');
    ideaSendRef.current = true;
    try {
      await sendToCurrentHead(formatIdeaInboxForHead(items, { targetProjectName: activeProject?.name }));
      removeOfflineVoiceIdeas(items.map((item) => item.id));
    } finally {
      ideaSendRef.current = false;
    }
  };

  useEffect(() => {
    setVoiceIdeas(loadOfflineVoiceIdeas());
    return subscribeOfflineVoiceIdeas(setVoiceIdeas);
  }, []);
  useEffect(() => subscribeVoiceBrainstormPrefs((prefs) => setVoiceLabEnabled(prefs.enabled)), []);

  // 로그아웃·호스트 전환 때만 닫는다. 연결 끊김과 재접속에는 기록 중인 시트를 유지한다.
  useEffect(() => setVoiceTarget(null), [connection?.hostId]);

  const handleApprovalDecide = async (
    compositeId: string,
    decision: MobileApprovalDecision,
    totpCode?: string,
  ) => {
    if (!connection || trustTier === 'readonly') return;
    const entry = approvals.find((item) => `${item.sessionId}:${item.approvalId}` === compositeId);
    if (!entry) return;
    setSubmittingApprovalId(compositeId);
    pendingApprovalIdRef.current = compositeId;
    setApprovalErrorById((prev) => {
      if (!(compositeId in prev)) return prev;
      const next = { ...prev };
      delete next[compositeId];
      return next;
    });
    const code = totpCode?.trim() ?? '';
    try {
      connection.bridge.ipc.send('chat:approval-decide', {
        sessionId: entry.sessionId,
        approvalId: entry.approvalId,
        decision,
        ...(code ? { totpCode: code } : {}),
      } as never);
    } catch (error) {
      setApprovalErrorById((prev) => ({
        ...prev,
        [compositeId]: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setSubmittingApprovalId(null);
    }
  };

  // Android 뒤로가기: 프리뷰 상세 → 목록, 작업 트리 부서 대화 시트 → 작업 트리, 딥링크 배너 닫기
  useEffect(() => {
    if (!connection || activeTab !== 'preview' || (selectedPreviewPath === null && previewPayload === null)) return undefined;
    return registerAndroidBackHandler(() => {
      setSelectedPreviewPath(null);
      setPreviewPayload(null);
      return true;
    });
  }, [connection, activeTab, selectedPreviewPath, previewPayload]);

  useEffect(() => {
    if (!connection || !treeOpenDeptId) return undefined;
    return registerAndroidBackHandler(() => {
      setTreeOpenDeptId(null);
      return true;
    });
  }, [connection, treeOpenDeptId]);

  useEffect(() => {
    if (!deepLinkBanner) return undefined;
    return registerAndroidBackHandler(() => {
      setDeepLinkBanner(null);
      return true;
    });
  }, [deepLinkBanner]);

  const deepLinkConfirm = deepLinkBanner ? (
    <DeepLinkConfirmBanner
      hostAddress={deepLinkBanner.hostAddress}
      confirming={submitting}
      onAllow={() => {
        const { parsed } = deepLinkBanner;
        setDeepLinkBanner(null);
        void handleSubmit({ mode: 'qr', deviceName: initialDeviceName ?? '내 모바일', totpCode: '', qrPayload: parsed });
      }}
      onCancel={() => setDeepLinkBanner(null)}
    />
  ) : null;

  if (!connection) {
    return (
      <>
        {deepLinkConfirm}
        <RemoteConnectModal
          initialDeviceName={initialDeviceName}
          hideLocalModeButton
          recentHost={readRecentRemoteHost()}
          submitting={submitting}
          errorMessage={pairingError}
          onSubmit={handleSubmit}
          onSwitchToLocal={() => setPairingError(LOCAL_MODE_UNAVAILABLE_GUIDANCE)}
        />
      </>
    );
  }

  const isReadonly = trustTier === 'readonly';
  const headQueuedMessages = queuedByDesk[headSessionId] ?? [];
  const headQueueable = headDesk?.status === 'running' || headDesk?.status === 'waiting';
  const headForceSendable = headDesk?.status === 'running';

  const chatSlot = (
    <section className="card stack mobile-head-chat-panel" aria-label="Head 지휘 채팅">
      <header className="row mobile-head-chat-header">
        <h2 className="small muted">{headDesk ? `${headDesk.name} · 지휘실` : 'Head 지휘실'}</h2>
        {activeProject && <span className="small muted">{activeProject.name}</span>}
      </header>
      <div className="mobile-chat-log-wrap">
        <div
          ref={headScroll.logRef}
          className="mobile-dept-chat-log"
          role="log"
          aria-live="polite"
          aria-label="Head 실시간 채팅 스트림"
          onScroll={headScroll.handleScroll}
          {...headScroll.gestureProps}
        >
          {headHasMore && (
            <button
              type="button"
              className="mobile-load-more"
              disabled={headScroll.loadingMore}
              onClick={() => void headScroll.handleLoadMore()}
            >
              {headScroll.loadingMore ? '이전 대화 불러오는 중…' : '이전 대화 더 보기'}
            </button>
          )}
          {headMessages.length === 0 && !headLoading ? (
            <p className="mobile-dept-chat-empty">
              메인 PC 호스트에 연결했습니다. Head에게 지시를 보내면 답변을 실시간으로 볼 수 있습니다.
            </p>
          ) : (
            <MobileChatMessageList
              messages={headMessages}
              roleLabels={{ user: '지시', assistant: 'Head', system: '시스템' }}
              loading={headLoading}
              loadingLabel={headDesk?.name ? `${headDesk.name} 응답 준비 중` : 'Head 지휘실 응답 준비 중'}
              onOpenPreviewPath={handleOpenPreviewFromChat}
              readOnly={isReadonly}
              onSendChoice={(value) => {
                headScroll.jumpToBottom();
                return handleSendDeptMessage(headSessionId, value);
              }}
            />
          )}
        </div>
        {headScroll.showJumpBottom && (
          <button
            type="button"
            className="mobile-chat-jump-bottom"
            aria-label="대화 맨 아래로 이동"
            onClick={headScroll.jumpToBottom}
          >
            ↓ 맨 아래로
          </button>
        )}
      </div>
      <div className="mobile-head-chat-footer">
        {isReadonly && (
          <div className="mobile-dept-chat-readonly-banner" role="status">
            관제 전용 기기입니다 (열람만 가능)
          </div>
        )}
        <MobileQueuedMessageList
          items={headQueuedMessages}
          readOnly={isReadonly}
          busy={headSending}
          onSendNow={(itemId) => handleQueueSendNow(headSessionId, itemId)}
          onEdit={(itemId, text) => handleQueueEdit(headSessionId, itemId, text)}
          onRemove={(itemId) => handleQueueRemove(headSessionId, itemId)}
        />
        <MobileChatComposer
          draft={headDraft}
          onDraftChange={setHeadDraft}
          disabled={isReadonly || headSending}
          placeholder="Head에게 지시 보내기…"
          inputAriaLabel="Head 지휘 메시지 입력"
          onSubmit={handleHeadSubmit}
          queueable={headQueueable}
          forceSendable={headForceSendable}
          onQueueAdd={handleHeadQueueAdd}
          onForceSend={handleHeadForceSend}
          designLexiconEnabled={designLexiconSync.enabled}
          designLexiconPacks={designLexiconSync.packs}
          lexiconScopeKey={headSessionId}
          lexiconLocked={isReadonly}
          onOpenVoice={() => openVoiceSheet()}
        />
      </div>
    </section>
  );

  const officeTreeSlot = (
    <section className="card stack" aria-label="오피스 및 작업 트리">
      <h2 className="small muted">
        {activeProject ? `${activeProject.name} · 부서 현황 (${officeDesks.length})` : '오피스 / 작업 트리'}
      </h2>
      {officeDesks.length === 0 ? (
        <p className="small muted">
          {activeProject?.setupPending === true
            ? 'PC에서 초기 셋업을 마쳐 주세요'
            : '연결된 프로젝트의 부서 목록을 불러오는 중입니다.'}
        </p>
      ) : (
        <p className="small muted">부서를 탭하면 실시간 대화를 열람하고 직접 개입할 수 있습니다.</p>
      )}
    </section>
  );

  const approvalsSlot = (
    <MobileApprovalSheet
      items={approvalItems}
      submittingId={submittingApprovalId}
      errorById={approvalErrorById}
      trustTier={trustTier}
      onDecide={handleApprovalDecide}
    />
  );

  const previewSlot = (
    <MobilePreviewViewer
      previews={previews}
      selectedPath={selectedPreviewPath}
      payload={previewPayload}
      onSelectPreview={(entry) => void loadPreview(entry)}
      onRefreshList={() => void refreshPreviews()}
      refreshing={previewsRefreshing}
    />
  );

  return (
    <>
      {deepLinkConfirm}
      {notificationDenied && (
        <p className="mobile-pc-offline-banner" role="status" data-tone="warn">
          알림 권한이 거부되어 승인·긴급 정지 알림을 받을 수 없습니다.
        </p>
      )}
      <MobileShell
        connectionState={connectionState}
        hostLabel={connection.hostLabel}
        estopActive={estopActive}
        onEstop={handleEstop}
        onSwitchToLocal={() => void handleDisconnect()}
        activeTab={activeTab}
        defaultTab={initialTab}
        onTabChange={setActiveTab}
        pendingApprovalCount={approvals.length}
        chatSlot={chatSlot}
        officeTreeSlot={officeTreeSlot}
        workTreeSlot={
          <MobileWorkTreeView
            projectId={activeProject?.id ?? null}
            ipc={connection.bridge.ipc}
            onOpenAiChat={handleOpenWorkTreeAiChat}
          />
        }
        approvalsSlot={approvalsSlot}
        previewSlot={previewSlot}
        officeDesks={viewDesks}
        deptMessagesById={deskMessagesById}
        onSendDeptMessage={handleSendDeptMessage}
        onInterruptDept={handleInterruptDept}
        queuedMessagesById={queuedByDesk}
        onQueueAdd={handleQueueAdd}
        onQueueEdit={handleQueueEdit}
        onQueueRemove={handleQueueRemove}
        onQueueSendNow={handleQueueSendNow}
        onForceSend={handleForceSend}
        onOpenPreviewPath={handleOpenPreviewFromChat}
        projects={projectOptions}
        activeProjectId={activeProject?.id}
        activeProjectName={activeProject?.name ?? connection.hostLabel}
        onSelectProject={(projectId) => {
          const previousId = activeProject?.id;
          setTreeOpenDeptId(null);
          setQueuedByRole({});
          if (previousId && previousId !== projectId) {
            setDeptMessagesById((prev) => dropProjectScopedMessages(prev, previousId, deskSessions.links));
          }
          setActiveProjectId(projectId);
        }}
        trustTier={trustTier}
        connectionRoute={resolveConnectionRouteKind(connectionState)}
        theme={theme}
        onThemeChange={setTheme}
        pushPreferences={pushPreferences}
        onPushPreferencesChange={setPushPreferences}
        autoScroll={autoScroll}
        onAutoScrollChange={handleAutoScrollChange}
        deptCardDisplayMode={deptCardDisplayMode}
        onDeptCardDisplayModeChange={handleDeptCardDisplayModeChange}
        settingsSlot={
          <MobileSettingsTab
            connectionState={connectionState}
            connectionRoute={resolveConnectionRouteKind(connectionState)}
            hostLabel={connection.hostLabel}
            trustTier={trustTier}
            theme={theme}
            onThemeChange={setTheme}
            pushPreferences={pushPreferences}
            onPushPreferencesChange={setPushPreferences}
            categoryPreferences={categoryPreferences}
            onCategoryPreferencesChange={handleCategoryPreferencesChange}
            keepAliveEnabled={keepAliveEnabled}
            onKeepAliveChange={handleKeepAliveChange}
            autoScroll={autoScroll}
            onAutoScrollChange={handleAutoScrollChange}
            deptCardDisplayMode={deptCardDisplayMode}
            onDeptCardDisplayModeChange={handleDeptCardDisplayModeChange}
            pcSettingsSlot={
              <>
                <MobileApkUpdateSection
                  currentVersion={APP_VERSION}
                  connected={connectionState.status === 'connected'}
                  routeLabel={resolveConnectionRouteLabel(connectionState)}
                  checkUpdate={() => connection.bridge.checkClientApkUpdate?.('mobile') ?? Promise.resolve(null)}
                  requestTicket={() => connection.bridge.requestClientApkTicket?.('mobile') ?? Promise.resolve(null)}
                />
                <RemotePcSettingsSection
                  invoke={(channel, req) => connection.bridge.ipc.invoke(channel, req)}
                  connected={connectionState.status === 'connected'}
                  readOnly={trustTier === 'readonly'}
                  onSettingsUpdated={applySyncedDesignLexicon}
                />
              </>
            }
            onReconnect={handleReconnect}
            onDisconnectHost={() => void handleDisconnect()}
          />
        }
        hasMoreById={hasMoreByDesk}
        onLoadMore={(deptId) => deskSessions.loadMore(deptId)}
        designLexiconEnabled={designLexiconSync.enabled}
        designLexiconPacks={designLexiconSync.packs}
        onReconnect={handleReconnect}
        voiceBrainstorm={{
          open: voiceTarget !== null,
          projectContext: voiceTarget?.projectContext ?? null,
          ...(voiceTarget?.mode ? { initialMode: voiceTarget.mode } : {}),
          connected: connectionState.status === 'connected',
          readonly: isReadonly,
          onClose: () => setVoiceTarget(null),
          onCompleteTurn: (input) => connection.bridge.completeVoiceBrainstorm(input),
          onSendToHead: handleVoiceSendToHead,
          onSaveToInbox: (draft, variant) => {
            const context = voiceTarget?.projectContext;
            addOfflineVoiceIdea({
              draft,
              variant,
              ...(context ? { projectId: context.projectId, projectName: context.projectName } : {}),
            });
          },
        }}
        voiceInbox={{
          ideas: voiceIdeas,
          entryEnabled: voiceLabEnabled,
          sendBlocked: !activeProject,
          targetProjectName: activeProject?.name,
          onSendAll: () => sendVoiceIdeas(voiceIdeas),
          onSendSelected: sendVoiceIdeas,
          onUpdateIdea: (id, draft) => void updateOfflineVoiceIdea(id, draft),
          onDeleteIdea: removeOfflineVoiceIdea,
          onNewMemo: () => openVoiceSheet(),
          onStartMode: openVoiceSheet,
        }}
      />
      {treeOpenDept && (
        <MobileDeptChatSheet
          department={treeOpenDept}
          messages={deskMessagesById[treeOpenDept.id] ?? []}
          trustTier={trustTier}
          autoScroll={autoScroll}
          hasMore={Boolean(hasMoreByDesk[treeOpenDept.id])}
          onLoadMore={(deptId) => deskSessions.loadMore(deptId)}
          onClose={() => setTreeOpenDeptId(null)}
          onSendDirect={handleSendDeptMessage}
          onInterruptTurn={handleInterruptDept}
          queuedMessages={queuedByDesk[treeOpenDept.id] ?? []}
          onQueueAdd={handleQueueAdd}
          onQueueEdit={handleQueueEdit}
          onQueueRemove={handleQueueRemove}
          onQueueSendNow={handleQueueSendNow}
          onForceSend={handleForceSend}
          onOpenPreviewPath={handleOpenPreviewFromChat}
          designLexiconEnabled={designLexiconSync.enabled}
          designLexiconPacks={designLexiconSync.packs}
        />
      )}
    </>
  );
}

interface ClientRootBoundaryState {
  readonly failed: boolean;
}

/** 렌더 예외가 흰 화면으로 번지지 않게 루트를 감싼다. */
export class ClientRootErrorBoundary extends Component<{ readonly children: ReactNode }, ClientRootBoundaryState> {
  override state: ClientRootBoundaryState = { failed: false };

  static getDerivedStateFromError(): ClientRootBoundaryState {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <div className="card stack" role="alert">
          <p>화면을 표시하지 못했습니다.</p>
          <button type="button" className="btn btn-accent" onClick={() => window.location.reload()}>화면을 다시 불러오기</button>
        </div>
      );
    }
    return this.props.children;
  }
}

/** 브라우저(WebView) 환경에서만 Nocturne 테마를 적용하고 `#root`에 앱을 마운트한다. */
export function mountMobileApp(rootElement?: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;
  const target = rootElement ?? document.getElementById('root');
  if (!target) return false;
  document.documentElement.classList.add(THEME_CLASS_NOCTURNE);
  createRoot(target).render(
    <ClientRootErrorBoundary>
      <MobileAppRoot />
    </ClientRootErrorBoundary>,
  );
  return true;
}

if (typeof document !== 'undefined') {
  mountMobileApp();
}
