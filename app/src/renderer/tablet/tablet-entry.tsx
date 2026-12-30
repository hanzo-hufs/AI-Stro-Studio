import { lazy, Suspense, useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  AwayModeSettings, CliQuotaPayload, DesignLexiconPackId, DynamicModelCatalogPayload, GlobalAppSettings, IpcInvokeMap,
  PreviewEntry, ProjectSummary, QueueItem, RemoteEmulatorFrameDto, RemoteQueuedChatItem, RestructureStatePayload,
  RoleFailoverStatePayload, RoleProposalPayload,
} from '../../../contracts/ipc-channels';
import {
  DeepLinkConfirmBanner, RemoteConnectModal, decodePairingDeepLinkUrl, deepLinkBannerAddress, deepLinkRequiresConfirmation,
  formatRemoteConnectError, readRecentRemoteHost, rememberRecentRemoteHost,
  type ParsedPairingQrPayload, type RemotePairingSubmitPayload,
} from '../components/remote/RemoteConnectModal';
import { ClientApkUpdateCard } from '../components/remote/ClientApkUpdateCard';
import { RemotePcSettingsSection } from '../components/remote/RemotePcSettingsSection';
import { ANDROID_KEYCODES, avcCodecFromConfig, base64ToBytes } from '../components/android/AndroidEmulatorDock';
import { resolveConnectionRouteLabel } from '../components/mobile/MobileSettingsTab';
import {
  readPushCategoryPreferences,
  writePushCategoryPreferences,
  type PushCategoryPreferences,
} from '../mobile/push-notifications';
import {
  readKeepAliveEnabled,
  startKeepAlive,
  stopKeepAlive,
  writeKeepAliveEnabled,
} from '../remote/background-keepalive';
import type { MobileDeptChatMessage } from '../components/mobile/MobileDeptChatSheet';
import type { MobileOfficeDeskStatus } from '../components/mobile/MobileOfficeView';
import type { SessionState } from '../../../contracts/hub-events';
import { stripInternalBackendMarkers } from '../logic/backend-markers';
import {
  APP_VERSION,
  DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  DEFAULT_GLOBAL_SETTINGS,
  resolveExperimentalDesignLexicon,
  resolveExperimentalDesignLexiconPacks,
} from '../logic/settings';
import {
  ClientRootErrorBoundary, aliasByDesk, applyChatEventsToApprovals, applyChatEventsToDeptMessages, applyChatEventsToSessionStatus,
  createCredentialKeeper, createMobileRemoteConnection, dropProjectScopedMessages, LOGOUT_CLEAR_FAILED_GUIDANCE, MANUAL_PAIRING_GUIDANCE,
  onRestructureCompleted, restoreBackgroundKeepAliveIfEnabled,
  mapDeskIdToRoleKey, mapProjectRolesToDesks, mapSessionsToDesks, projectDeskStatusesByKey, projectMessagesToDesks,
  projectQueuedByRoleToDesks, projectRawStatesByKey, projectSessionIdsByDesk, requestMobilePairing, SESSION_REVOKED_GUIDANCE,
  useDeskSessions, type MobileApprovalEntry, type MobilePairedCredentials, type MobileRemoteConnection,
} from '../mobile/mobile-entry';
import { consumePendingPairUrl, createNativeSecureCredentialStore } from '../remote/secure-credential-store';
import { resolveGlobalPlans, type QuotaSnapshots } from '../logic/quota';
import { pendingProposals } from '../logic/roles';
import type { CliId } from '../../../contracts/cli-adapter';
import {
  MOBILE_IMAGE_MAX_COUNT, buildMobileChatSendParts, prepareMobileImageFile, stageMobileImages,
} from '../mobile/mobile-image-upload';
import { TabletShell, type TabletPreviewPayload, type TabletTheme } from './TabletShell';
import {
  isSetupSessionVisible, resolveRemoteBaseDir, TabletOrgPanel, TabletPcOverlay, TabletSetupOverlay, useTabletSetupSession,
} from './TabletProjectAdmin';
import {
  DEV_SOURCE_HTML_GUIDANCE, INLINE_HTML_LIMIT_MESSAGE, InlineHtmlLimitError, MAX_INLINE_HTML_BYTES,
  classifyTabletPreviewSupport, inlineLocalHtmlAssets, isDevSourceHtml, parseDelimitedTable, previewImageMimeFromExtension,
  toPreviewBytes, utf8ByteLength,
} from './tablet-preview';
import '../styles/office.css';
import '../styles/v21-tablet.css';
import '../styles/work-tree.css';

const themeKey = 'aistro:tablet-theme';
const KEEP_ALIVE_RESTORE_TITLE = 'AI-Stro 원격 연결 유지 중';
const PUSH_PERMISSION_DENIED_GUIDANCE =
  '알림 권한이 거부되어 승인·긴급 정지 알림을 받을 수 없습니다.';
const designLexiconKey = 'aistro:design-lexicon-synced:v2';

export interface SyncedDesignLexicon {
  readonly enabled: boolean;
  readonly packs: readonly DesignLexiconPackId[];
}

export function readSyncedDesignLexicon(): SyncedDesignLexicon {
  const fallback: SyncedDesignLexicon = {
    enabled: false,
    packs: DEFAULT_EXPERIMENTAL_DESIGN_LEXICON_PACKS,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(designLexiconKey);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    const record = parsed as { readonly enabled?: unknown; readonly packs?: unknown };
    return {
      enabled: record.enabled === true,
      packs: resolveExperimentalDesignLexiconPacks(
        Array.isArray(record.packs)
          ? { experimentalDesignLexiconPacks: record.packs as DesignLexiconPackId[] }
          : null,
      ),
    };
  } catch {
    return fallback;
  }
}

export function writeSyncedDesignLexicon(next: SyncedDesignLexicon): void {
  try {
    localStorage.setItem(
      designLexiconKey,
      JSON.stringify({ enabled: next.enabled, packs: [...next.packs] }),
    );
  } catch { /* 저장소가 제한된 WebView */ }
}

const ProjectWizard = lazy(() => import('../components/wizard/ProjectWizard').then((mod) => ({ default: mod.ProjectWizard })));

/** `useStudio`를 정적으로 당기지 않는 모델 목록 변환. */
function mapDynamicModelCatalog(
  payload: DynamicModelCatalogPayload | null | undefined,
): Readonly<Partial<Record<CliId, readonly string[]>>> {
  const providers = payload?.providers;
  if (!providers) return {};
  const mapped: Partial<Record<CliId, readonly string[]>> = {};
  for (const [cli, models] of Object.entries(providers) as [CliId, readonly { readonly id: string }[] | undefined][]) {
    if (!Array.isArray(models) || models.length === 0) continue;
    mapped[cli] = models.map((model) => model.id);
  }
  return mapped;
}

/** 구독형 4종 `snapshots`와 선택 필드 `deepseek`·`grok`을 하나의 목록으로 병합한다. */
export function collectQuotaList(payload: {
  readonly snapshots: Readonly<Record<string, CliQuotaPayload>>;
  readonly deepseek?: unknown;
  readonly grok?: unknown;
}): readonly CliQuotaPayload[] {
  const list: CliQuotaPayload[] = Object.values(payload.snapshots);
  if (payload.deepseek) list.push(payload.deepseek as CliQuotaPayload);
  if (payload.grok) list.push(payload.grok as CliQuotaPayload);
  return list;
}

function readTheme(): TabletTheme {
  if (typeof window === 'undefined') return 'nocturne';
  try {
    return localStorage.getItem(themeKey) === 'paper' ? 'paper' : 'nocturne';
  } catch {
    return 'nocturne';
  }
}

type LeaseReply = IpcInvokeMap['remote-host:commander-lease']['response'];
type MirrorReply = IpcInvokeMap['remote-host:emulator-mirror']['response'];

const HOST_STATE_POLL_MS = 30_000;
const hostReasons: Readonly<Record<string, string>> = {
  EXCLUSIVE_COMMANDER_ACTIVE: '다른 기기가 단독 제어 중입니다.',
  LEASE_NOT_HELD: '단독 제어가 이미 해제되었습니다.',
  EMULATOR_UNAVAILABLE: '집 PC에서 실행 중인 에뮬레이터가 없습니다.',
  MIRROR_ALREADY_STARTED: '집 PC에서 이미 에뮬레이터 화면을 사용하고 있습니다.',
  MIRROR_START_CANCELLED: '에뮬레이터 스트림 시작이 취소되었습니다.',
  MIRROR_START_FAILED: '에뮬레이터 스트림을 시작하지 못했습니다.',
  MIRROR_INPUT_UNAVAILABLE: '지금은 에뮬레이터를 조작할 수 없습니다.',
  ESTOP_ACTIVE: 'E-STOP 작동 중에는 사용할 수 없습니다.',
};

function describeHostReason(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason ?? '집 PC가 요청을 거부했습니다.');
  const code = Object.keys(hostReasons).find((key) => text.includes(key));
  return code ? hostReasons[code]! : stripInternalBackendMarkers(text);
}

/**
 * 원격 에뮬레이터 프레임을 `<img>`용 data URL로 바꾼다.
 * 집 PC에 scrcpy가 설치되어 있으면 H.264로 오므로 WebCodecs로 풀어 JPEG로 바꾼다.
 */
export function createEmulatorFrameSink(onUrl: (url: string) => void, onError: (message: string) => void) {
  let closed = false;
  let reported = false;
  let waitingKey = true;
  let config: Uint8Array<ArrayBuffer> | null = null;
  let decoder: VideoDecoder | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let pendingPicture: VideoFrame | null = null;
  let paintFrame = 0;

  const fail = (message: string) => {
    waitingKey = true;
    if (closed || reported) return;
    reported = true;
    onError(message);
  };
  const closeDecoder = () => {
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = null;
  };
  const openDecoder = (): VideoDecoder | null => {
    closeDecoder();
    const codec = config && avcCodecFromConfig(config);
    if (!codec) return null;
    const paintLatest = () => {
      paintFrame = 0;
      const picture = pendingPicture;
      pendingPicture = null;
      if (!picture) return;
      if (!closed) {
        canvas ??= document.createElement('canvas');
        canvas.width = picture.displayWidth;
        canvas.height = picture.displayHeight;
        canvas.getContext('2d')?.drawImage(picture, 0, 0);
        onUrl(canvas.toDataURL('image/jpeg', 0.8));
      }
      picture.close();
    };
    const next = new VideoDecoder({
      output: (picture) => {
        if (closed) {
          picture.close();
          return;
        }
        pendingPicture?.close();
        pendingPicture = picture;
        if (typeof requestAnimationFrame !== 'function') {
          paintLatest();
          return;
        }
        if (paintFrame !== 0) return;
        paintFrame = requestAnimationFrame(paintLatest);
      },
      error: () => fail('에뮬레이터 화면을 해석하지 못했습니다. 스트림을 다시 시작해 주세요.'),
    });
    next.configure({ codec, optimizeForLatency: true });
    decoder = next;
    return next;
  };

  return {
    push(frame: RemoteEmulatorFrameDto) {
      if (closed) return;
      if (frame.format === 'png' || frame.format === 'jpeg') {
        onUrl(`data:image/${frame.format};base64,${frame.dataBase64}`);
        return;
      }
      if (typeof VideoDecoder === 'undefined') {
        fail('이 기기는 실시간 에뮬레이터 화면(H.264)을 지원하지 않습니다.');
        return;
      }
      try {
        const data = base64ToBytes(frame.dataBase64);
        if (frame.isConfig) {
          config = data;
          return;
        }
        if (waitingKey && !frame.isKeyFrame) return;
        let active = decoder;
        let chunk = data;
        if (frame.isKeyFrame) {
          if (!config) return;
          if (waitingKey || active?.state !== 'configured') active = openDecoder();
          // Annex B 키프레임은 SPS/PPS가 앞에 있어야 풀린다.
          chunk = new Uint8Array(config.length + data.length);
          chunk.set(config);
          chunk.set(data, config.length);
        }
        if (active?.state !== 'configured') throw new Error('decoder-unavailable');
        active.decode(new EncodedVideoChunk({
          type: frame.isKeyFrame ? 'key' : 'delta', timestamp: frame.at * 1000, data: chunk,
        }));
        waitingKey = false;
      } catch {
        fail('에뮬레이터 화면을 해석하지 못했습니다. 스트림을 다시 시작해 주세요.');
      }
    },
    close() {
      closed = true;
      if (paintFrame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(paintFrame);
      paintFrame = 0;
      pendingPicture?.close();
      pendingPicture = null;
      closeDecoder();
    },
  };
}

function TabletConnection({
  connection, theme, onTheme, onDisconnect, notice, setNotice, otp,
  categoryPreferences, onCategoryPreferencesChange, keepAliveEnabled, onKeepAliveChange,
}: {
  connection: MobileRemoteConnection;
  theme: TabletTheme;
  onTheme: (theme: TabletTheme) => void;
  onDisconnect: () => void;
  notice: string;
  setNotice: Dispatch<SetStateAction<string>>;
  otp: { current: string };
  categoryPreferences: PushCategoryPreferences;
  onCategoryPreferencesChange: (next: PushCategoryPreferences) => void;
  keepAliveEnabled: boolean;
  onKeepAliveChange: (enabled: boolean) => void;
}) {
  const { bridge, pushRouter, credentials } = connection;
  const { ipc } = bridge;
  const trust = credentials.trustTier ?? 'readonly';
  const [state, setState] = useState(bridge.getConnectionState);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [projectId, setProjectId] = useState<string>();
  const [approvals, setApprovals] = useState<readonly MobileApprovalEntry[]>([]);
  const [messages, setMessages] = useState<Readonly<Record<string, readonly MobileDeptChatMessage[]>>>({});
  const [statuses, setStatuses] = useState<{
    statusById: Readonly<Record<string, MobileOfficeDeskStatus>>;
    taskById: Readonly<Record<string, string | null>>;
  }>({ statusById: {}, taskById: {} });
  const [queue, setQueue] = useState<readonly QueueItem[]>([]);
  const [previews, setPreviews] = useState<readonly PreviewEntry[]>([]);
  const [previewDetail, setPreviewDetail] = useState<string>();
  const [previewPayload, setPreviewPayload] = useState<TabletPreviewPayload | null>(null);
  const [modelCatalog, setModelCatalog] = useState<DynamicModelCatalogPayload | null>(null);
  const [lease, setLease] = useState<LeaseReply | null>(null);
  const [leaseBusy, setLeaseBusy] = useState(false);
  const [mirror, setMirror] = useState<MirrorReply | null>(null);
  const [mirrorStarting, setMirrorStarting] = useState(false);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [quota, setQuota] = useState<readonly CliQuotaPayload[]>([]);
  const [estop, setEstop] = useState(false);
  const [resyncNonce, setResyncNonce] = useState(0);
  const [probedAt, setProbedAt] = useState<string | null>(null);
  const [quotaProbing, setQuotaProbing] = useState(false);
  const [awayMode, setAwayMode] = useState<AwayModeSettings | undefined>(undefined);
  const [designLexicon, setDesignLexicon] = useState<SyncedDesignLexicon>(readSyncedDesignLexicon);
  /** 요금제(마법사·조직 편집)와 상시 딥리서치 표시용 PC 전역 설정. */
  const [globalSettings, setGlobalSettings] = useState<GlobalAppSettings | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [orgOpen, setOrgOpen] = useState(false);
  const [hiddenSetupId, setHiddenSetupId] = useState<string | null>(null);
  const [headChatSignal, setHeadChatSignal] = useState(0);
  const [proposalsByProject, setProposalsByProject] = useState<Readonly<Record<string, readonly RoleProposalPayload[]>>>({});
  const [restructureByProject, setRestructureByProject] = useState<Readonly<Record<string, RestructureStatePayload>>>({});
  const syncDesignLexiconFromSettings = useCallback((settings: GlobalAppSettings) => {
    const next: SyncedDesignLexicon = {
      enabled: resolveExperimentalDesignLexicon(settings),
      packs: resolveExperimentalDesignLexiconPacks(settings),
    };
    setDesignLexicon(next);
    writeSyncedDesignLexicon(next);
    setGlobalSettings(settings);
  }, []);
  const [headFailover, setHeadFailover] = useState<RoleFailoverStatePayload | undefined>(undefined);
  const [failoverBusy, setFailoverBusy] = useState(false);
  const [queuedByRole, setQueuedByRole] = useState<Readonly<Record<string, readonly RemoteQueuedChatItem[]>>>({});
  const [initialSyncDone, setInitialSyncDone] = useState(false);
  const projectIdRef = useRef<string | undefined>(projectId);
  projectIdRef.current = projectId;

  useEffect(() => {
    connection.setResyncHandler(() => setResyncNonce((nonce) => nonce + 1));
    connection.setHostStatusHandler((status) => {
      if (typeof status.estop === 'boolean') setEstop(status.estop);
    });
    return () => {
      connection.setResyncHandler(null);
      connection.setHostStatusHandler(null);
    };
  }, [connection]);
  const headRoleKeyRef = useRef<string | undefined>(undefined);
  const previewLoad = useRef(0);
  const previewBlobUrl = useRef<string | null>(null);
  useEffect(() => () => {
    if (previewBlobUrl.current) {
      URL.revokeObjectURL(previewBlobUrl.current);
      previewBlobUrl.current = null;
    }
  }, []);
  const ownsMirror = useRef(false);
  const ownsLease = useRef(false);

  useEffect(() => {
    let alive = true;
    const notify = (channel: string, payload: unknown) => {
      void pushRouter.handleEvent({ channel, payload, hostId: connection.hostId }).catch(() => undefined);
    };
    const unsubs = [
      bridge.onConnectionStateChange(setState),
      ipc.on('chat:event', (payload) => {
        const { sessionId, events } = payload;
        setApprovals((previous) => applyChatEventsToApprovals(previous, sessionId, events));
        setMessages((previous) => applyChatEventsToDeptMessages(previous, sessionId, events));
        setStatuses((previous) => applyChatEventsToSessionStatus(previous.statusById, previous.taskById, sessionId, events));
        notify('chat:event', payload);
      }),
      ipc.on('queue:changed', ({ items }) => setQueue(items)),
      ipc.on('quota:state', (payload) => {
        setQuota(collectQuotaList(payload));
        setProbedAt(payload.updatedAt);
      }),
      ipc.on('away:changed', (payload) => setAwayMode(payload)),
      ipc.on('role:failover-changed', ({ state: next }) => {
        if (next.projectId === projectIdRef.current && next.roleKey === headRoleKeyRef.current) setHeadFailover(next);
      }),
      ipc.on('project:role-proposals', (payload) =>
        setProposalsByProject((prev) => ({ ...prev, [payload.projectId]: pendingProposals(payload.proposals) }))),
      ipc.on('project:restructure-state', (payload) =>
        setRestructureByProject((prev) => ({ ...prev, [payload.projectId]: payload }))),
      onRestructureCompleted(ipc, () => {
        void ipc.invoke('project:list', {}).then(({ projects: listed }) => {
          if (alive) setProjects(listed);
        }).catch(() => undefined);
      }),
      ipc.on('gate:opened', (payload) => notify('gate:opened', payload)),
      ipc.on('head:review-queued', (payload) => notify('head:review-queued', payload)),
      ipc.on('chat:blocker-ping-changed', (payload) => notify('chat:blocker-ping-changed', payload)),
      ipc.on('chain:estop-state', (payload) => {
        setEstop(payload.active);
        notify('chain:estop-state', payload);
      }),
      ipc.on('push:head-notify', (payload) => notify('push:head-notify', payload)),
      ipc.on('chat:queued-updated', (payload) => {
        if (projectIdRef.current && payload.projectId !== projectIdRef.current) return;
        setQueuedByRole((prev) => ({ ...prev, [payload.roleKey]: payload.items }));
      }),
    ];
    void bridge.connect().catch((error: unknown) => {
      if (alive) setNotice(formatRemoteConnectError(error, [credentials.lanUrl, credentials.tailscaleUrl, credentials.quickTunnelUrl]));
    });
    return () => {
      alive = false;
      unsubs.forEach((unsubscribe) => unsubscribe());
      bridge.disconnect();
    };
  }, [bridge, ipc, connection.hostId, credentials, pushRouter, setNotice]);

  useEffect(() => {
    if (state.status !== 'connected') return;
    let active = true;
    const reportUnavailable = (message: string) => {
      if (active) setNotice((previous) => previous ? `${previous} · ${message}` : message);
    };
    setNotice('');
    void ipc.invoke('project:list', {}).then(({ projects: listed }) => {
      if (!active) return;
      setProjects(listed);
      const selectedId = projectIdRef.current;
      const targetId = listed.some(({ id }) => id === selectedId) ? selectedId : listed[0]?.id;
      setProjectId(targetId);
      if (targetId) {
        void ipc.invoke('chat:queued-list', { projectId: targetId }).then((res) => {
          if (!active) return;
          setQueuedByRole(res.byRole as Record<string, readonly RemoteQueuedChatItem[]>);
        }).catch(() => undefined).finally(() => {
          if (active) setInitialSyncDone(true);
        });
      } else {
        if (active) setInitialSyncDone(true);
      }
    }).catch(() => {
      reportUnavailable('프로젝트를 불러오지 못했습니다.');
      if (active) setInitialSyncDone(true);
    });
    void ipc.invoke('queue:list', {}).then(({ items }) => {
      if (active) setQueue(items);
    }).catch(() => reportUnavailable('작업 대기열을 불러오지 못했습니다.'));
    void ipc.invoke('preview:list', {}).then(({ entries }) => {
      if (active) setPreviews(entries);
    }).catch(() => reportUnavailable('프리뷰 목록을 불러오지 못했습니다.'));
    void ipc.invoke('quota:probe', {}).then((payload) => {
      if (!active) return;
      setQuota(collectQuotaList(payload));
      setProbedAt(payload.probedAt);
    }).catch(() => undefined);
    void ipc.invoke('settings:global-read', {}).then(({ settings }) => {
      if (!active || !settings) return;
      setAwayMode(settings.awayMode);
      syncDesignLexiconFromSettings(settings);
    }).catch(() => undefined);
    void ipc.invoke('model:catalog', {}).then((catalog) => {
      if (active) setModelCatalog(catalog);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [ipc, state.status, setNotice, syncDesignLexiconFromSettings]);

  const online = state.status === 'connected';
  const pushPermissionConnectionRef = useRef<MobileRemoteConnection | null>(null);

  useEffect(() => {
    if (state.status !== 'connected') return;
    restoreBackgroundKeepAliveIfEnabled();
  }, [state.status]);

  useEffect(() => {
    if (state.status !== 'connected') return;
    if (pushPermissionConnectionRef.current === connection) return;
    pushPermissionConnectionRef.current = connection;
    const requestPushPermission = () => connection.ensureNotificationPermission();
    void requestPushPermission().then((result) => {
      if (pushPermissionConnectionRef.current !== connection) return;
      if (result === 'denied') setNotice((current) => current || PUSH_PERMISSION_DENIED_GUIDANCE);
    });
  }, [connection, state.status, setNotice]);

  useEffect(() => {
    if (!online || typeof document === 'undefined') return;
    let active = true;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void ipc.invoke('settings:global-read', {}).then(({ settings }) => {
        if (!active || !settings) return;
        setAwayMode(settings.awayMode);
        syncDesignLexiconFromSettings(settings);
      }).catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ipc, online, syncDesignLexiconFromSettings]);
  const splashProject = projects.find((item) => item.id === projectId) ?? projects[0];
  const splashStage: string | null = !initialSyncDone && online
    ? (projects.length === 0
      ? '집 PC에 연결하는 중…'
      : splashProject?.setupPending === true
        ? 'PC에서 초기 셋업을 마쳐 주세요'
        : '프로젝트와 부서 목록을 불러오는 중…')
    : null;
  const streaming = online && !estop && (mirrorStarting || mirror?.running === true);
  const leaseMine = lease?.mode === 'exclusive' && lease.holderDeviceId === credentials.deviceId;
  ownsLease.current = leaseMine;

  // 다른 기기의 제어권 변경·만료와 집 PC의 스트림 종료는 이벤트가 없어 주기적으로 확인한다.
  useEffect(() => {
    if (!online) setLease(null);
    if (!online || estop) {
      setMirror(null);
      return;
    }
    let active = true;
    const refresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void ipc.invoke('remote-host:commander-lease', { action: 'get' })
        .then((reply) => {
          if (!active) return;
          if (ownsLease.current && reply.holderDeviceId !== credentials.deviceId) {
            setNotice('단독 제어가 만료되었거나 집 PC에서 회수되었습니다.');
          }
          setLease(reply);
        }).catch(() => undefined);
      void ipc.invoke('remote-host:emulator-mirror', { action: 'status' })
        .then((reply) => { if (active) setMirror(reply); }).catch(() => undefined);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    refresh();
    const timer = window.setInterval(refresh, HOST_STATE_POLL_MS);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ipc, online, estop, credentials.deviceId, setNotice]);

  useEffect(() => {
    if (!streaming) return;
    const sink = createEmulatorFrameSink(setFrameUrl, setNotice);
    const off = ipc.on('remote-host:emulator-frame', sink.push);
    return () => {
      off();
      sink.close();
      setFrameUrl(null);
    };
  }, [ipc, streaming, setNotice]);

  // 화면을 떠나면 이 태블릿이 켠 스트림과 제어권을 집 PC에 돌려준다.
  useEffect(() => () => {
    if (ownsMirror.current) void ipc.invoke('remote-host:emulator-mirror', { action: 'stop' }).catch(() => undefined);
    if (ownsLease.current) void ipc.invoke('remote-host:commander-lease', { action: 'release' }).catch(() => undefined);
  }, [ipc]);

  async function toggleCommander() {
    setLeaseBusy(true);
    try {
      const reply = await ipc.invoke('remote-host:commander-lease', { action: leaseMine ? 'release' : 'acquire' });
      setLease(reply);
      if (!reply.ok) setNotice(describeHostReason(reply.reason));
    } catch (error) {
      setNotice(describeHostReason(error));
    } finally {
      setLeaseBusy(false);
    }
  }

  async function requestMirror(request: IpcInvokeMap['remote-host:emulator-mirror']['request']): Promise<boolean> {
    if (request.action === 'start') setMirrorStarting(true);
    try {
      const reply = await ipc.invoke('remote-host:emulator-mirror', request);
      setMirror(reply);
      if (request.action === 'start') ownsMirror.current = reply.ok;
      if (request.action === 'stop' && reply.ok) ownsMirror.current = false;
      if (!reply.ok) setNotice(describeHostReason(reply.reason));
      return reply.ok;
    } catch (error) {
      setNotice(describeHostReason(error));
      return false;
    } finally {
      if (request.action === 'start') setMirrorStarting(false);
    }
  }

  async function pressEmulatorKey(key: keyof typeof ANDROID_KEYCODES) {
    const keycode = ANDROID_KEYCODES[key];
    if (await requestMirror({ action: 'input', input: { type: 'keycode', action: 'down', keycode } })) {
      await requestMirror({ action: 'input', input: { type: 'keycode', action: 'up', keycode } });
    }
  }

  const project = projects.find(({ id }) => id === projectId);
  const headIndex = project ? project.roles.findIndex((role) => role.rank === 'Head') : -1;
  const headRoleKey = headIndex >= 0 ? `role-${headIndex}` : undefined;
  headRoleKeyRef.current = headRoleKey;

  useEffect(() => {
    setHeadFailover(undefined);
    if (!online || !projectId || !headRoleKey) return;
    let active = true;
    void ipc.invoke('role:failover-state', { projectId }).then(({ roles }) => {
      if (active) setHeadFailover(roles.find((role) => role.roleKey === headRoleKey));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [ipc, online, projectId, headRoleKey]);

  function refreshQuota() {
    if (quotaProbing) return;
    setQuotaProbing(true);
    void ipc.invoke('quota:probe', { forceRefresh: true }).then((payload) => {
      setQuota(collectQuotaList(payload));
      setProbedAt(payload.probedAt);
    }).catch(() => setNotice('AI 한도를 새로고침하지 못했습니다.')).finally(() => setQuotaProbing(false));
  }

  function changeAwayMode(next: AwayModeSettings) {
    const previous = awayMode;
    setAwayMode(next);
    const restore = (message: string) => { setAwayMode(previous); setNotice(message); };
    void ipc.invoke('settings:global-update', { patch: { awayMode: next } }).then((res) => {
      if (!res.ok) restore(res.error ?? '자리비움 모드를 변경하지 못했습니다.');
      else if (res.settings.awayMode) setAwayMode(res.settings.awayMode);
    }).catch(() => restore('자리비움 모드를 변경하지 못했습니다.'));
  }

  function runFailover(kind: 'trigger' | 'return') {
    if (!projectId || !headRoleKey || failoverBusy) return;
    setFailoverBusy(true);
    const request = { projectId, roleKey: headRoleKey };
    const call = kind === 'trigger' ? ipc.invoke('role:failover-trigger', request) : ipc.invoke('role:failover-return', request);
    void call.then((res) => {
      if (res.state) setHeadFailover(res.state);
      setNotice(res.ok
        ? (kind === 'trigger' ? 'Head 권한대행을 시작했습니다.' : '원래 AI로 복귀를 요청했습니다.')
        : (res.error ?? (kind === 'trigger' ? '권한대행 전환에 실패했습니다.' : '원래 AI 복귀에 실패했습니다.')));
    }).catch((error) => setNotice(describeHostReason(error))).finally(() => setFailoverBusy(false));
  }
  const deskSessions = useDeskSessions(ipc, online, project, trust === 'readonly', resyncNonce, state.lastSeq);
  const sessionToDesk = mapSessionsToDesks(projects, deskSessions.links);
  const mergedDeskStatus = {
    ...projectDeskStatusesByKey(project, deskSessions.statusByKey),
    ...aliasByDesk(statuses.statusById, sessionToDesk),
  };
  const desks = mapProjectRolesToDesks(
    project, mergedDeskStatus, aliasByDesk(statuses.taskById, sessionToDesk));
  const sessionIds = projectSessionIdsByDesk(project, deskSessions.links);
  // 원본 상태 위에 실시간 `chat:event` 상태(동작/승인/대기/오류)를 덮어 PC와 같은 상태를 보여 준다.
  const liveDeskStatus = aliasByDesk(statuses.statusById, sessionToDesk);
  const liveStateByStatus = { running: 'BUSY', waiting: 'AWAITING_USER_TUI', idle: 'IDLE_PROMPT', error: 'EXITED' } as const;
  const sessionStates: Record<string, SessionState | null> = { ...projectRawStatesByKey(project, deskSessions.rawStateByKey) };
  for (const [deskId, status] of Object.entries(liveDeskStatus)) {
    // 닫힌 세션(연결 없음)의 잔여 상태는 원본 상태를 덮어쓰지 않는다.
    if (!sessionIds[deskId]) continue;
    const live = liveStateByStatus[status as keyof typeof liveStateByStatus];
    if (live) sessionStates[deskId] = live;
  }
  const queuedByDesk = projectQueuedByRoleToDesks(project, queuedByRole);
  const deskMessages = projectMessagesToDesks(project, deskSessions.links, deskSessions.history, messages);
  const deskApprovals = approvals.map((item) => ({ ...item, sessionId: sessionToDesk[item.sessionId] ?? item.sessionId }));
  const rawQuota = quota.length > 0
    ? Object.fromEntries(quota.map((item) => [item.cli, item])) as unknown as QuotaSnapshots
    : null;
  const deskHasMore: Record<string, boolean> = {};
  if (project) {
    project.roles.forEach((role, index) => {
      const key = `${project.id}:role-${index}`;
      if (deskSessions.hasMoreByKey[key]) {
        deskHasMore[`${project.id}:${role.rank === 'Head' ? 'head' : `body-${index}`}`] = true;
      }
    });
  }

  function revokePrevBlobUrl() {
    if (previewBlobUrl.current) {
      URL.revokeObjectURL(previewBlobUrl.current);
      previewBlobUrl.current = null;
    }
  }

  function clearPreview() {
    previewLoad.current++;
    revokePrevBlobUrl();
    setPreviewPayload(null);
    setPreviewDetail(undefined);
  }

  async function showPreview(entry: PreviewEntry) {
    const generation = ++previewLoad.current;
    const { source } = entry;
    setPreviewPayload({ kind: 'loading' });
    setPreviewDetail(undefined);
    revokePrevBlobUrl();

    // 무거운 형식 사전 차단
    const classify = classifyTabletPreviewSupport(source);
    if (!classify.supported) {
      if (generation === previewLoad.current) setPreviewPayload({ kind: 'unsupported', message: classify.message });
      return;
    }

    if (source.type !== 'file') return;
    const { kind, path } = source;
    const ext = path.split('.').at(-1)?.toLowerCase() ?? '';

    // document (.docx)
    if (kind === 'document' || ext === 'docx') {
      try {
        const reply = await ipc.invoke('preview:parse-office', { path });
        if (generation !== previewLoad.current) return;
        if (!reply.ok) throw new Error(reply.reason);
        if (reply.kind === 'docx' && reply.blocks) {
          setPreviewPayload({ kind: 'docx', blocks: reply.blocks });
        } else {
          setPreviewPayload({ kind: 'error', message: '이 문서 파일 형식의 프리뷰를 지원하지 않습니다.' });
        }
      } catch {
        if (generation === previewLoad.current) setPreviewPayload({ kind: 'error', message: '집 PC에서 문서 프리뷰를 읽을 수 없습니다.' });
      }
      return;
    }

    // spreadsheet .xlsx
    if (kind === 'spreadsheet' && ext === 'xlsx') {
      try {
        const reply = await ipc.invoke('preview:parse-office', { path });
        if (generation !== previewLoad.current) return;
        if (!reply.ok) throw new Error(reply.reason);
        if (reply.kind === 'xlsx' && reply.sheets) {
          setPreviewPayload({ kind: 'xlsx', sheets: reply.sheets });
        } else {
          setPreviewPayload({ kind: 'error', message: '이 스프레드시트 파일 형식의 프리뷰를 지원하지 않습니다.' });
        }
      } catch {
        if (generation === previewLoad.current) setPreviewPayload({ kind: 'error', message: '집 PC에서 스프레드시트 프리뷰를 읽을 수 없습니다.' });
      }
      return;
    }

    // spreadsheet .csv / .tsv
    if (kind === 'spreadsheet' && (ext === 'csv' || ext === 'tsv')) {
      try {
        const reply = await ipc.invoke('preview:read', { path });
        if (!reply.ok) throw new Error(reply.reason);
        const bytes = toPreviewBytes(reply.data);
        const text = new TextDecoder().decode(bytes);
        const delimiter = ext === 'tsv' ? '\t' : ',';
        const rows = parseDelimitedTable(text, delimiter);
        const sheetName = path.split(/[\\/]/).at(-1) ?? 'Sheet1';
        if (generation !== previewLoad.current) return;
        setPreviewPayload({ kind: 'xlsx', sheets: [{ name: sheetName, rows, truncated: rows.length >= 500 }] });
      } catch {
        if (generation === previewLoad.current) setPreviewPayload({ kind: 'error', message: 'CSV/TSV 파일을 불러올 수 없습니다.' });
      }
      return;
    }

    // web (.html / .htm)
    if (kind === 'web') {
      try {
        const title = path.split(/[\\/]/).at(-1) ?? 'preview';
        const reply = await ipc.invoke('preview:read', { path });
        if (generation !== previewLoad.current) return;
        if (reply.ok) {
          const rawHtml = new TextDecoder().decode(toPreviewBytes(reply.data));
          if (isDevSourceHtml(rawHtml)) {
            setPreviewPayload({ kind: 'unsupported', message: DEV_SOURCE_HTML_GUIDANCE });
            return;
          }
          const previewUrl = await bridge.createPreviewUrl?.(path);
          if (generation !== previewLoad.current) return;
          if (previewUrl) {
            setPreviewPayload({ kind: 'html', title, url: previewUrl });
            return;
          }
          const html = await inlineLocalHtmlAssets(rawHtml, path, async (relPath) => {
            const dir = /[\\/]/.test(path) ? path.replace(/[\\/][^\\/]*$/, '') : '';
            const imgPath = dir ? `${dir}/${relPath}` : relPath;
            try {
              const r = await ipc.invoke('preview:read', { path: imgPath });
              if (!r.ok) return null;
              return toPreviewBytes(r.data);
            } catch {
              return null;
            }
          });
          if (utf8ByteLength(html) > MAX_INLINE_HTML_BYTES) throw new InlineHtmlLimitError();
          if (generation !== previewLoad.current) return;
          setPreviewPayload({ kind: 'html', title, srcDoc: html });
          return;
        }
        const fallbackUrl = await bridge.createPreviewUrl?.(path);
        if (generation !== previewLoad.current) return;
        if (fallbackUrl) {
          setPreviewPayload({ kind: 'html', title, url: fallbackUrl });
          return;
        }
        throw new Error(reply.reason);
      } catch (error) {
        if (generation === previewLoad.current) {
          setPreviewPayload({
            kind: 'error',
            message: error instanceof InlineHtmlLimitError ? INLINE_HTML_LIMIT_MESSAGE : 'HTML 파일을 불러올 수 없습니다.',
          });
        }
      }
      return;
    }

    // pdf
    if (kind === 'pdf') {
      try {
        const reply = await ipc.invoke('preview:read', { path });
        if (!reply.ok) throw new Error(reply.reason);
        const bytes = toPreviewBytes(reply.data);
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const blobUrl = URL.createObjectURL(blob);
        if (generation !== previewLoad.current) { URL.revokeObjectURL(blobUrl); return; }
        previewBlobUrl.current = blobUrl;
        const title = path.split(/[\\/]/).at(-1) ?? 'preview.pdf';
        setPreviewPayload({ kind: 'pdf', title, blobUrl });
      } catch {
        if (generation === previewLoad.current) setPreviewPayload({ kind: 'error', message: 'PDF 파일을 불러올 수 없습니다.' });
      }
      return;
    }

    // audio
    if (kind === 'audio') {
      try {
        const reply = await ipc.invoke('preview:read', { path });
        if (!reply.ok) throw new Error(reply.reason);
        const bytes = toPreviewBytes(reply.data);
        const audioMimeMap: Readonly<Record<string, string>> = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac' };
        const mime = audioMimeMap[ext] ?? 'audio/mpeg';
        const blob = new Blob([bytes], { type: mime });
        const blobUrl = URL.createObjectURL(blob);
        if (generation !== previewLoad.current) { URL.revokeObjectURL(blobUrl); return; }
        previewBlobUrl.current = blobUrl;
        const title = path.split(/[\\/]/).at(-1) ?? 'audio';
        setPreviewPayload({ kind: 'audio', title, blobUrl });
      } catch {
        if (generation === previewLoad.current) setPreviewPayload({ kind: 'error', message: '오디오 파일을 불러올 수 없습니다.' });
      }
      return;
    }

    // image
    if (kind === 'image') {
      try {
        const reply = await ipc.invoke('preview:read', { path });
        if (!reply.ok) throw new Error(reply.reason);
        const bytes = toPreviewBytes(reply.data);
        const mime = previewImageMimeFromExtension(ext);
        if (!mime) {
          if (generation === previewLoad.current) {
            setPreviewPayload({ kind: 'error', message: '이 이미지 형식은 미리보기를 지원하지 않습니다.' });
          }
          return;
        }
        let b64 = '';
        for (let i = 0; i < bytes.length; i += 1024) {
          b64 += String.fromCharCode(...bytes.subarray(i, i + 1024));
        }
        if (generation === previewLoad.current) setPreviewPayload({ kind: 'image', mimeType: mime, dataUrl: `data:${mime};base64,${btoa(b64)}` });
      } catch {
        if (generation === previewLoad.current) setPreviewPayload({ kind: 'error', message: '이미지를 불러올 수 없습니다.' });
      }
      return;
    }

    // markdown, code, text, diagram
    try {
      const reply = await ipc.invoke('preview:read', { path });
      if (!reply.ok) throw new Error(reply.reason);
      const bytes = toPreviewBytes(reply.data);
      const content = new TextDecoder().decode(bytes.subarray(0, 512 * 1024));
      if (generation !== previewLoad.current) return;
      if (kind === 'markdown') {
        setPreviewPayload({ kind: 'markdown', content });
      } else {
        setPreviewPayload({ kind: 'code', content, path });
      }
    } catch {
      if (generation === previewLoad.current) setPreviewPayload({ kind: 'error', message: '집 PC에서 이 프리뷰를 읽을 수 없습니다.' });
    }
  }

  const updateProject = useCallback((next: ProjectSummary) => {
    setProjects((prev) => prev.some(({ id }) => id === next.id)
      ? prev.map((item) => item.id === next.id ? next : item)
      : [...prev, next]);
  }, []);
  const setupSession = useTabletSetupSession({
    ipc, project, online, readOnly: trust === 'readonly', notify: setNotice, onProjectUpdated: updateProject,
  });
  const setupVisible = isSetupSessionVisible(project, setupSession.state);
  const setupLocked = setupSession.state?.locked === true || setupSession.state?.phase === 'applying';
  const setupOpen = setupVisible && (setupLocked || hiddenSetupId !== projectId);
  const dynamicModels = mapDynamicModelCatalog(modelCatalog);
  const globalPlans = resolveGlobalPlans(rawQuota, globalSettings ?? DEFAULT_GLOBAL_SETTINGS);
  const slotsWhere = (test: (deskId: string) => boolean) => desks.flatMap((desk, index) => test(desk.id) ? [index] : []);
  const busySlots = slotsWhere((id) => ['BUSY', 'STARTING', 'AWAITING_USER_TUI', 'SWITCHING_MODEL'].includes(sessionStates[id] ?? ''));

  function selectProject(id: string) {
    const previousId = project?.id;
    clearPreview();
    setQueuedByRole({});
    setHeadChatSignal(0);
    if (previousId && previousId !== id) {
      setMessages((prev) => dropProjectScopedMessages(prev, previousId, deskSessions.links));
    }
    setProjectId(id);
    void ipc.invoke('chat:queued-list', { projectId: id }).then((res) => {
      setQueuedByRole(res.byRole as Record<string, readonly RemoteQueuedChatItem[]>);
    }).catch(() => undefined);
  }

  if (splashStage) {
    return (
      <div className="tablet-splash" role="status" aria-live="polite">
        <div className="tablet-splash-card">
          <span className="tablet-splash-spinner" aria-hidden="true" />
          <p className="tablet-splash-stage">{splashStage}</p>
          <div className="tablet-splash-actions">
            <button type="button" onClick={onDisconnect}>취소 · 다른 PC 연결</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
    <TabletShell key={projectId} theme={theme} trust={trust} connected={state.status === 'connected'}
      connectionState={state}
      connectionLabel={
        state.status === 'connected'
          ? '집 PC 온라인'
          : state.status === 'reconnecting'
            ? `집 PC 오프라인 · 재연결 중${state.reconnectAttempt > 0 ? ` (${state.reconnectAttempt}회)` : ''}`
            : state.status === 'disconnected'
              ? '집 PC 오프라인'
              : '집 PC 연결 중'
      }
      connectionDetail={state.status === 'connected' ? `연결 경로 · ${resolveConnectionRouteLabel(state)}`
        : `최근 연결한 집 PC · ${[connection.hostLabel, credentials.lanUrl, credentials.tailscaleUrl].filter(Boolean).join(' · ')}`}
      notice={notice} estopActive={estop} projects={projects} projectId={projectId} desks={desks} approvals={deskApprovals}
      messages={deskMessages} hasMoreMessages={deskHasMore} queue={queue} previews={previews} previewDetail={previewDetail}
      previewPayload={previewPayload} modelCatalog={modelCatalog} ipc={ipc}
      queuedMessages={queuedByDesk} sessionStates={sessionStates} sessionIds={sessionIds}
      onQueueAdd={async (deskId, text) => {
        const roleKey = mapDeskIdToRoleKey(project, deskId);
        const res = await ipc.invoke('chat:queued-mutate', { projectId: projectId ?? '', roleKey, action: 'add', text });
        if (!res.ok) setNotice(hostReasons[res.error ?? ''] ?? res.error ?? '예약 추가에 실패했습니다.');
      }}
      onQueueEdit={async (deskId, itemId, text) => {
        const roleKey = mapDeskIdToRoleKey(project, deskId);
        const res = await ipc.invoke('chat:queued-mutate', { projectId: projectId ?? '', roleKey, action: 'edit', itemId, text });
        if (!res.ok) setNotice(hostReasons[res.error ?? ''] ?? res.error ?? '예약 수정에 실패했습니다.');
      }}
      onQueueRemove={async (deskId, itemId) => {
        const roleKey = mapDeskIdToRoleKey(project, deskId);
        const res = await ipc.invoke('chat:queued-mutate', { projectId: projectId ?? '', roleKey, action: 'remove', itemId });
        if (!res.ok) setNotice(hostReasons[res.error ?? ''] ?? res.error ?? '예약 취소에 실패했습니다.');
      }}
      onQueueSendNow={async (deskId, itemId) => {
        const roleKey = mapDeskIdToRoleKey(project, deskId);
        const res = await ipc.invoke('chat:queued-mutate', { projectId: projectId ?? '', roleKey, action: 'send-now', itemId });
        if (!res.ok) setNotice(hostReasons[res.error ?? ''] ?? res.error ?? '지금 보내기에 실패했습니다.');
      }}
      onForceSend={async (deskId, text) => {
        const roleKey = mapDeskIdToRoleKey(project, deskId);
        const res = await ipc.invoke('chat:queued-mutate', { projectId: projectId ?? '', roleKey, action: 'force-send', text });
        if (!res.ok) setNotice(hostReasons[res.error ?? ''] ?? res.error ?? '강제 전송에 실패했습니다.');
      }}
      onSwitchModel={(deskId, modelId, effort) => {
        const sessionId = Object.entries(sessionToDesk).find(([, mapped]) => mapped === deskId)?.[0];
        if (!sessionId) {
          setNotice('해당 부서 세션이 열려 있지 않아 모델을 전환할 수 없습니다.');
          return;
        }
        const nextEffort = effort?.trim() ? effort.trim() : null;
        void ipc.invoke('model:switch-request', { sessionId, to: { model: modelId, effort: nextEffort } })
          .then(({ switchId }) => {
            if (!switchId) {
              setNotice('모델 전환 요청을 생성하지 못했습니다.');
              return;
            }
            ipc.send('model:switch-decide', { switchId, approve: true });
            const label = nextEffort ? `${modelId} · ${nextEffort}` : modelId;
            setNotice(`모델 전환을 요청했습니다 (${label}).`);
          })
          .catch((error) => setNotice(describeHostReason(error)));
      }}
      rawQuota={rawQuota}
      projectMeta={project ? { name: project.name, orgPreset: project.orgPreset, kitVersion: project.kitVersion, hasGit: project.hasGit } : undefined}
      probedAt={probedAt} quotaProbing={quotaProbing} onRefreshQuota={refreshQuota}
      awayMode={awayMode} onAwayMode={changeAwayMode}
      headFailover={headFailover} failoverBusy={failoverBusy}
      onTakeover={trust === 'readonly' || !headRoleKey ? undefined : () => runFailover('trigger')}
      onReturnOriginalRole={trust === 'readonly' || !headRoleKey ? undefined : () => runFailover('return')}
      commanderMode={lease?.mode ?? 'shared'} commanderBusy={leaseBusy}
      commanderHolderLabel={leaseMine ? '이 태블릿' : lease?.holderLabel}
      onToggleCommander={lease && (lease.mode === 'shared' || leaseMine) ? () => void toggleCommander() : undefined}
      emulator={mirrorStarting ? '에뮬레이터 화면을 연결하는 중입니다.'
        : mirror?.running ? `${mirror.serial ?? '에뮬레이터'} · 스트리밍 중`
          : mirror ? '스트림이 꺼져 있습니다. [▶ 스트림 시작]을 누르세요.' : undefined}
      emulatorRunning={mirror?.running ?? false} emulatorMode={mirror?.mode ?? 'idle'} emulatorFrameUrl={frameUrl}
      onStartEmulatorMirror={mirrorStarting || estop ? undefined : () => void requestMirror({ action: 'start' })}
      onStopEmulatorMirror={() => void requestMirror({ action: 'stop' })}
      onEmulatorKey={(key) => void pressEmulatorKey(key)}
      quota={quota.flatMap((item) => [item.fiveHour, item.weekly].flatMap((window) =>
        item.source === 'cli-live' && window && Number.isFinite(window.remainingPct)
          ? [`${item.cli} · ${window.windowLabel} · ${window.remainingPct}%`] : []))}
      onTheme={onTheme}
      categoryPreferences={categoryPreferences}
      onCategoryPreferencesChange={onCategoryPreferencesChange}
      keepAliveEnabled={keepAliveEnabled}
      onKeepAliveChange={onKeepAliveChange}
      onProject={(id) => {
        if (id !== projectId) selectProject(id);
      }}
      deepResearchMode={globalSettings?.deepResearchMode === true}
      onNewProject={() => { setNotice(''); setWizardOpen(true); }}
      onOpenOrg={project ? () => { setNotice(''); setOrgOpen(true); } : undefined}
      orgProposalCount={proposalsByProject[projectId ?? '']?.length ?? 0}
      onResumeSetup={setupVisible && !setupOpen ? () => setHiddenSetupId(null) : undefined}
      headChatSignal={headChatSignal}
      onChat={deskSessions.send}
      onSendImages={async (deskId, text, files) => {
        try {
          if (!project) throw new Error('프로젝트가 선택되지 않았습니다.');
          if (files.length > MOBILE_IMAGE_MAX_COUNT) throw new Error(`이미지는 최대 ${MOBILE_IMAGE_MAX_COUNT}장까지 보낼 수 있습니다.`);
          const prepared = [];
          for (const file of files) prepared.push(await prepareMobileImageFile(file));
          const parts = buildMobileChatSendParts(text, await stageMobileImages(ipc, prepared));
          let sessionId = Object.entries(sessionToDesk).find(([, mapped]) => mapped === deskId)?.[0];
          if (!sessionId) {
            const index = desks.findIndex((desk) => desk.id === deskId);
            const role = project.roles[index];
            if (!role) throw new Error('부서를 찾을 수 없습니다.');
            const opened = await ipc.invoke('chat:open', {
              projectId: project.id, roleKey: `role-${index}`, cli: role.cli, role: role.rank,
              selection: { model: role.model, effort: role.effort }, resumeMode: 'auto', start: true,
            });
            if (!opened.sessionId || opened.error) throw new Error(opened.error ?? '대화 세션을 열지 못했습니다.');
            sessionId = opened.sessionId;
          }
          const result = await ipc.invoke('chat:send', { sessionId, parts });
          if (!result.accepted) throw new Error(result.message ?? result.reason);
        } catch (error) {
          const message = `이미지를 보내지 못했습니다: ${stripInternalBackendMarkers(error instanceof Error ? error.message : String(error))}`;
          setNotice(message);
          throw new Error(message);
        }
      }}
      onInterrupt={async (deskId) => {
        if (!await deskSessions.interrupt(deskId)) throw new Error('중단할 응답이 없습니다.');
      }}
      onApproval={(item, decision, code) => {
        const original = approvals.find(({ approvalId, sessionId }) =>
          approvalId === item.approvalId && (sessionToDesk[sessionId] ?? sessionId) === item.sessionId);
        if (trust === 'readonly' || !original) return;
        if (otp.current) {
          setNotice('이전 OTP 승인 요청이 처리될 때까지 기다려 주세요.');
          return;
        }
        otp.current = code;
        if (code) window.setTimeout(() => { if (otp.current === code) otp.current = ''; }, 10_000);
        ipc.send('chat:approval-decide', {
          sessionId: original.sessionId,
          approvalId: original.approvalId,
          decision,
          ...(code ? { totpCode: code } : {}),
        } as never);
      }}
      onEstop={(active) => ipc.send('chain:estop', { active })}
      onPreview={(entry) => void showPreview(entry)}
      onClosePreview={clearPreview}
      onEmulator={() => {
        if (online && !estop) void requestMirror({ action: 'status' });
      }}
      onDisconnect={onDisconnect}
      onReconnect={() => {
        void bridge.connect().catch((error: unknown) => {
          setNotice(formatRemoteConnectError(error, [credentials.lanUrl, credentials.tailscaleUrl, credentials.quickTunnelUrl]));
        });
      }}
      pcSettingsSlot={
        <>
          <ClientApkUpdateCard
            target="tablet"
            currentVersion={APP_VERSION}
            connected={online}
            routeLabel={resolveConnectionRouteLabel(state)}
            checkUpdate={() => bridge.checkClientApkUpdate?.('tablet') ?? Promise.resolve(null)}
            requestTicket={() => bridge.requestClientApkTicket?.('tablet') ?? Promise.resolve(null)}
          />
          <RemotePcSettingsSection
            invoke={(channel, req) => ipc.invoke(channel, req)}
            connected={online}
            readOnly={trust === 'readonly'}
            onSettingsUpdated={(settings) => {
              setAwayMode(settings.awayMode);
              syncDesignLexiconFromSettings(settings);
            }}
          />
        </>
      }
      designLexiconEnabled={designLexicon.enabled}
      designLexiconPacks={designLexicon.packs}
      onLoadMoreMessages={deskSessions.loadMore} />
    {setupOpen && project && (
      <TabletSetupOverlay session={setupSession} projectId={project.id} dynamicModelsByCli={dynamicModels}
        readOnly={trust === 'readonly'} notice={notice}
        onClose={() => setHiddenSetupId(project.id)}
        onEnterHead={() => {
          setupSession.dismiss();
          setHeadChatSignal((signal) => signal + 1);
        }} />
    )}
    {orgOpen && project && (
      <TabletOrgPanel ipc={ipc} project={project} plans={globalPlans} dynamicModelsByCli={dynamicModels}
        slotUse={{ busy: busySlots, live: slotsWhere((id) => Boolean(sessionIds[id]) && sessionStates[id] !== 'EXITED'), terminal: [] }}
        busyCount={busySlots.length} readOnly={trust === 'readonly' || !online}
        proposals={proposalsByProject[project.id] ?? []} restructureState={restructureByProject[project.id] ?? null}
        onProposals={(id, proposals) => setProposalsByProject((prev) => ({ ...prev, [id]: proposals }))}
        onRestructureState={(next) => setRestructureByProject((prev) => ({ ...prev, [next.projectId]: next }))}
        onProjectUpdated={updateProject} onClose={() => setOrgOpen(false)} />
    )}
    {wizardOpen && (
      <TabletPcOverlay label="새 프로젝트 만들기" bare onClose={() => setWizardOpen(false)}>
        <Suspense fallback={<p role="status">새 프로젝트 화면을 불러오는 중…</p>}>
        <ProjectWizard ipc={ipc} remoteMode remoteBaseDir={resolveRemoteBaseDir(projects)}
          dynamicModelsByCli={dynamicModels} quota={rawQuota}
          fallbackPlans={globalSettings?.fallbackPlans} planOverrides={globalSettings?.planOverrides}
          quotaBusy={quotaProbing}
          onRefreshQuota={async () => {
            const payload = await ipc.invoke('quota:probe', { forceRefresh: true });
            setQuota(collectQuotaList(payload));
            setProbedAt(payload.probedAt);
          }}
          onCancel={() => setWizardOpen(false)}
          onCreated={(created) => {
            setWizardOpen(false);
            setHiddenSetupId(null);
            updateProject(created);
            selectProject(created.id);
          }} />
        </Suspense>
      </TabletPcOverlay>
    )}
    </>
  );
}

export function TabletApp() {
  const [theme, setTheme] = useState(readTheme);
  const [categoryPreferences, setCategoryPreferences] = useState(() => readPushCategoryPreferences());
  const categoryPrefsRef = useRef(categoryPreferences);
  categoryPrefsRef.current = categoryPreferences;
  const [keepAliveEnabled, setKeepAliveEnabled] = useState(() => readKeepAliveEnabled());
  const [connection, setConnection] = useState<MobileRemoteConnection | null>(null);
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // 브라우저만 저장소 확인 스플래시로 시작한다. node 렌더는 저장소가 없어 페어링 화면이 첫 화면이다.
  const [vaultChecked, setVaultChecked] = useState(() => typeof document === 'undefined');
  const otp = useRef('');
  const [keeper] = useState(() => createCredentialKeeper(createNativeSecureCredentialStore()));
  const [deepLinkBanner, setDeepLinkBanner] = useState<{ parsed: ParsedPairingQrPayload; hostAddress: string } | null>(null);

  function openConnection(credentials: MobilePairedCredentials, session: number) {
    // 모바일의 createRemoteAistroBridge 및 createMobilePushRouter 조립을 재사용한다.
    setConnection(createMobileRemoteConnection(credentials, {
      clientClass: 'tablet',
      getPushPreferences: () => categoryPrefsRef.current,
      totpPrompt: async (channel) => {
        if (channel !== 'chat:approval-decide') return null;
        const code = otp.current;
        otp.current = '';
        return code || null;
      },
      onSendError: (channel, error) => {
        if (channel === 'chat:approval-decide') otp.current = '';
        setNotice(stripInternalBackendMarkers(error.message));
      },
      onCredentialsUpdated: (next) => keeper.save(session, next).then(() => undefined),
      onSessionRevoked: () => {
        if (!keeper.isCurrent(session)) return;
        void keeper.clear();
        otp.current = '';
        setConnection(null);
        setNotice(SESSION_REVOKED_GUIDANCE);
      },
    }));
  }

  const onCategoryPreferencesChange = (next: PushCategoryPreferences) => {
    categoryPrefsRef.current = next;
    setCategoryPreferences(next);
    writePushCategoryPreferences(next);
  };
  const onKeepAliveChange = (enabled: boolean) => {
    setKeepAliveEnabled(enabled);
    writeKeepAliveEnabled(enabled);
    if (enabled) void startKeepAlive(KEEP_ALIVE_RESTORE_TITLE);
    else void stopKeepAlive();
  };

  useEffect(() => {
    restoreBackgroundKeepAliveIfEnabled();
  }, []);

  // 앱 실행 시 저장된 페어링으로 자동 재연결한다. 그 사이 수동 페어링이 시작되면 복원을 버린다.
  useEffect(() => {
    let alive = true;
    const session = keeper.begin();
    void keeper.load().then((saved) => {
      if (alive && saved && keeper.isCurrent(session)) openConnection(saved, session);
    }).finally(() => {
      if (alive) setVaultChecked(true);
    });
    return () => { alive = false; };
  }, [keeper]);

  // aistro://pair 딥링크 폴링: usbUrl(loopback)을 포함해 확인 배너 없이 세션을 바꾸지 않는다.
  useEffect(() => {
    let alive = true;
    async function checkDeepLink() {
      const { url } = await consumePendingPairUrl();
      if (!alive || !url) return;
      const parsed = decodePairingDeepLinkUrl(url);
      if (!parsed || !deepLinkRequiresConfirmation(parsed)) return;
      if (alive) setDeepLinkBanner({ parsed, hostAddress: deepLinkBannerAddress(parsed) });
    }
    void checkDeepLink();
    const onVisible = () => { if (document.visibilityState === 'visible') void checkDeepLink(); };
    const onFocus = () => void checkDeepLink();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, [keeper]);

  async function logout() {
    connection?.bridge.disconnect();
    const cleared = await keeper.clear();
    otp.current = '';
    setConnection(null);
    setNotice(cleared ? '' : LOGOUT_CLEAR_FAILED_GUIDANCE);
  }

  useEffect(() => {
    for (const element of [document.documentElement, document.body]) {
      element.classList.toggle('theme-nocturne', theme === 'nocturne');
      element.classList.toggle('theme-paper', theme === 'paper');
    }
    try { localStorage.setItem(themeKey, theme); } catch { /* 저장소가 제한된 WebView */ }
  }, [theme]);

  async function pair(payload: RemotePairingSubmitPayload) {
    if (submitting) return;
    if (!payload.qrPayload || payload.mode === 'manual') {
      setNotice(MANUAL_PAIRING_GUIDANCE);
      return;
    }
    setSubmitting(true);
    setNotice('');
    const session = keeper.begin();
    try {
      const credentials = await requestMobilePairing({ qr: payload.qrPayload, deviceName: payload.deviceName, totpCode: payload.totpCode });
      rememberRecentRemoteHost({ hostName: credentials.hostId, lanUrl: credentials.lanUrl, tailscaleUrl: credentials.tailscaleUrl });
      void keeper.save(session, credentials);
      openConnection(credentials, session);
    } catch (error) {
      setNotice(stripInternalBackendMarkers(String(error)));
    } finally {
      setSubmitting(false);
    }
  }

  const deepLinkConfirm = deepLinkBanner ? (
    <DeepLinkConfirmBanner
      hostAddress={deepLinkBanner.hostAddress}
      confirming={submitting}
      onAllow={() => {
        const { parsed } = deepLinkBanner;
        setDeepLinkBanner(null);
        void pair({ mode: 'qr', qrPayload: parsed, deviceName: 'AI-Stro Tablet', totpCode: '' });
      }}
      onCancel={() => setDeepLinkBanner(null)}
    />
  ) : null;

  if (!vaultChecked) {
    return (
      <div className="tablet-splash" role="status" aria-live="polite">
        <div className="tablet-splash-card">
          <span className="tablet-splash-spinner" aria-hidden="true" />
          <p className="tablet-splash-stage">저장된 연결 정보를 확인하는 중…</p>
        </div>
      </div>
    );
  }

  if (!connection) {
    return (
      <>
        {deepLinkConfirm}
        <RemoteConnectModal initialDeviceName="AI-Stro Tablet" hideLocalModeButton submitting={submitting}
          recentHost={readRecentRemoteHost()}
          errorMessage={notice || null} onSubmit={pair} onSwitchToLocal={() => undefined} />
      </>
    );
  }
  return (
    <>
      {deepLinkConfirm}
      <TabletConnection connection={connection} theme={theme} onTheme={setTheme} otp={otp}
        notice={notice} setNotice={setNotice} onDisconnect={() => void logout()}
        categoryPreferences={categoryPreferences}
        onCategoryPreferencesChange={onCategoryPreferencesChange}
        keepAliveEnabled={keepAliveEnabled}
        onKeepAliveChange={onKeepAliveChange} />
    </>
  );
}

const root = typeof document === 'undefined' ? null : document.getElementById('tablet-root');
if (root) {
  createRoot(root).render(
    <ClientRootErrorBoundary>
      <TabletApp />
    </ClientRootErrorBoundary>,
  );
}
