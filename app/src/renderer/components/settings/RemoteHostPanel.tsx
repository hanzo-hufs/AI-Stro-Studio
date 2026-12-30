/**
 * TASK-494 (DEC-558 Beta 2.0.0 Phase 2/3): 메인 PC [원격 호스트] 설정 패널.
 * DEC-33 준수: 인라인 style= 및 문자열 이벤트 0건, Named Tunnel 토큰 평문 재노출 금지.
 */
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type {
  DeviceTrustTier,
  PeerAgentActionKind,
  PeerAgentSummaryDto,
  RemoteHostPrerequisitesPayload,
} from '../../../../contracts/ipc-channels';
import { copyTextToClipboard } from '../../logic/clipboard';
import {
  canPeerPatchApk,
  formatPeerAllowLevelBadge,
  formatVersionTag,
} from '../../logic/peer-client-helpers';
import { buildQrSvgSafe } from '../../logic/qr-svg';
import { getIpc } from '../../data/bridge';
import { readTailscaleUrl } from '../../remote/bootstrap-mode';
import '../../styles/v244-pc-connect.css';

export type RemoteTunnelMode = 'lan-only' | 'quick-gist' | 'named-tunnel';

export interface RemoteHostConfig {
  readonly enabled: boolean;
  readonly tunnelMode: RemoteTunnelMode;
  readonly port?: number;
  readonly namedTunnelDomain?: string;
  readonly namedTunnelTokenConfigured?: boolean;
  readonly githubTokenConfigured?: boolean;
  readonly gistId?: string;
}

export interface RemoteHostStatus {
  readonly running: boolean;
  readonly port?: number;
  readonly lanUrl?: string | null;
  readonly tailscaleUrl?: string | null;
  readonly publicUrl?: string | null;
  readonly gistSyncedAt?: string | null;
  readonly gistError?: string | null;
  readonly prerequisites?: RemoteHostPrerequisitesPayload;
}

export interface ActivePairingSession {
  readonly pairSessionId: string;
  readonly pairCode: string;
  readonly expiresAt: string;
  readonly qrPayload: string;
}

export interface PairedRemoteDevice {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly platform: string;
  readonly createdAt: string;
  readonly lastSeenAt?: string | null;
  readonly trustTier?: DeviceTrustTier;
}

export interface RemoteHostSecretInput {
  readonly namedTunnelToken?: string;
  readonly githubToken?: string;
}

export interface RemoteHostPanelProps {
  readonly config: RemoteHostConfig;
  readonly status: RemoteHostStatus;
  readonly projectId?: string;
  readonly pairingSession?: ActivePairingSession | null;
  readonly devices?: readonly PairedRemoteDevice[];
  readonly onSaveConfig?: (
    next: RemoteHostConfig,
    secretInput?: RemoteHostSecretInput,
  ) => Promise<string | null | void> | string | null | void;
  readonly onRefreshStatus?: () => Promise<void> | void;
  readonly onInstallCloudflared?: RemoteHostSetupCallback;
  readonly onAutoSetupQuickGist?: RemoteHostSetupCallback;
  readonly onStartPairing?: () => Promise<ActivePairingSession | null | void> | void;
  readonly onCancelPairing?: () => Promise<void> | void;
  readonly onRevokeDevice?: (deviceId: string) => Promise<string | null | void> | string | null | void;
  readonly onSetDeviceTrustTier?: (
    deviceId: string,
    trustTier: DeviceTrustTier,
  ) => Promise<string | null | void> | string | null | void;
  readonly onCopyPayload?: (payload: string) => Promise<void> | void;
  readonly onCopyFirewallCommand?: (command: string) => Promise<void> | void;
  readonly onUsbPair?: () => Promise<{ ok: boolean; serial?: string; error?: string }> | { ok: boolean; serial?: string; error?: string };
}

type RemoteHostSetupAction = 'cloudflared' | 'quick-gist';
type RemoteHostSetupCallback = () => { readonly ok: boolean } | Promise<{ readonly ok: boolean }>;

export async function runRemoteHostSetup(action: RemoteHostSetupAction, callback?: RemoteHostSetupCallback) {
  if (callback) return (await callback()).ok;
  const ipc = getIpc();
  if (!ipc) return false;
  const result = action === 'cloudflared'
    ? await ipc.invoke('remote-host:install-cloudflared', {})
    : await ipc.invoke('remote-host:auto-setup-quick-gist', { installCloudflared: true });
  return result.ok;
}

export const DEVICE_TRUST_TIER_OPTIONS: readonly {
  readonly id: DeviceTrustTier;
  readonly label: string;
  readonly badge: string;
}[] = [
  { id: 'readonly', label: '관제 전용 (읽기 전용)', badge: '관제 전용' },
  { id: 'standard', label: '표준 · OTP', badge: '표준 · OTP' },
  { id: 'trusted', label: '신뢰 기기 · OTP 면제', badge: '신뢰 기기 · OTP 면제' },
];

function isValidTrustTier(value: unknown): value is DeviceTrustTier {
  return value === 'readonly' || value === 'standard' || value === 'trusted';
}

function trustTierBadgeLabel(tier: DeviceTrustTier): string {
  return DEVICE_TRUST_TIER_OPTIONS.find((opt) => opt.id === tier)?.badge ?? '표준 · OTP';
}

const DEFAULT_REMOTE_HOST_PORT = 48712;
const PEER_APK_PATCH_TIMEOUT_MS = 180_000;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

interface PendingPeerRetryRequest {
  readonly deviceId: string;
  readonly action: PeerAgentActionKind;
  readonly apkTarget?: 'mobile' | 'tablet';
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly successLabel: string;
}

interface PeerDispatchFeedback {
  readonly tone: 'info' | 'ok' | 'warn' | 'err';
  readonly text: string;
  readonly pendingApproval?: PendingPeerRetryRequest;
}
const MAX_TUNNEL_TOKEN_LENGTH = 2_048;
const NAMED_TUNNEL_DOMAIN_PATTERN =
  /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;

export function isValidTunnelMode(mode: unknown): mode is RemoteTunnelMode {
  return mode === 'lan-only' || mode === 'quick-gist' || mode === 'named-tunnel';
}

export function isValidNamedTunnelDomain(domain: string): boolean {
  if (typeof domain !== 'string' || CONTROL_CHARS.test(domain)) return false;
  const trimmed = domain.trim();
  return trimmed.length > 0 && NAMED_TUNNEL_DOMAIN_PATTERN.test(trimmed);
}

export const REMOTE_TUNNEL_MODE_OPTIONS: readonly {
  readonly id: RemoteTunnelMode;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    id: 'lan-only',
    label: '집 Wi-Fi(LAN) 직결만',
    description: '외부 터널 없이 같은 공유기 내부망에서만 직접 연결합니다.',
  },
  {
    id: 'quick-gist',
    label: 'Cloudflare Quick Tunnel + 비공개 GitHub Gist 자동 주소록 (0원)',
    description: '암호화된 Secret Gist로 최신 Quick Tunnel 주소를 자동 동기화합니다.',
  },
  {
    id: 'named-tunnel',
    label: 'Cloudflare Named Tunnel (고정 도메인)',
    description: '보유 중인 고정 도메인으로 안정적으로 원격 접속합니다.',
  },
];

function normalizeConfig(config: RemoteHostConfig): RemoteHostConfig {
  return {
    enabled: Boolean(config.enabled),
    tunnelMode: isValidTunnelMode(config.tunnelMode) ? config.tunnelMode : 'lan-only',
    port: config.port ?? DEFAULT_REMOTE_HOST_PORT,
    namedTunnelDomain: (config.namedTunnelDomain ?? '').trim(),
    namedTunnelTokenConfigured: Boolean(config.namedTunnelTokenConfigured),
    githubTokenConfigured: Boolean(config.githubTokenConfigured),
    gistId: (config.gistId ?? '').trim(),
  };
}

export function RemoteHostPanel({
  config,
  status,
  projectId = '',
  pairingSession = null,
  devices = [],
  onSaveConfig,
  onRefreshStatus,
  onInstallCloudflared,
  onAutoSetupQuickGist,
  onStartPairing,
  onCancelPairing,
  onRevokeDevice,
  onSetDeviceTrustTier,
  onCopyPayload,
  onCopyFirewallCommand,
  onUsbPair,
}: RemoteHostPanelProps) {
  const id = useId();
  const normalized = normalizeConfig(config);
  const [draft, setDraft] = useState<RemoteHostConfig>(normalized);
  const [dirty, setDirty] = useState(false);
  const [newTunnelToken, setNewTunnelToken] = useState('');
  const [newGithubToken, setNewGithubToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [updatingTrustId, setUpdatingTrustId] = useState<string | null>(null);
  const [localPairing, setLocalPairing] = useState<ActivePairingSession | null>(pairingSession);
  const [pairingError, setPairingError] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [firewallCopyMessage, setFirewallCopyMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [setupAction, setSetupAction] = useState<RemoteHostSetupAction | null>(null);
  const [setupMessage, setSetupMessage] = useState('');
  const [setupFailedAction, setSetupFailedAction] = useState<RemoteHostSetupAction | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [usbPairing, setUsbPairing] = useState(false);
  const [usbPairMessage, setUsbPairMessage] = useState('');
  const [qrExpanded, setQrExpanded] = useState(false);
  // TASK-690: 호스트 PC에 온라인 연결된 피어 PC 목록 및 원격 기기 제어 상태
  const [onlinePeers, setOnlinePeers] = useState<readonly PeerAgentSummaryDto[]>([]);
  const [peerBusyMap, setPeerBusyMap] = useState<Readonly<Record<string, boolean>>>({});
  const [peerFeedbackMap, setPeerFeedbackMap] = useState<Readonly<Record<string, PeerDispatchFeedback>>>({});

  const refreshOnlinePeers = useCallback(async () => {
    const ipc = getIpc();
    if (!ipc) return;
    try {
      const res = await ipc.invoke('peer-agent:list', {});
      setOnlinePeers(res.peers);
    } catch {
      // 피어 목록 조회 실패는 기존 목록 유지
    }
  }, []);

  useEffect(() => {
    const ipc = getIpc();
    if (!ipc) return;
    let alive = true;
    void ipc.invoke('peer-agent:list', {}).then((res) => {
      if (alive) setOnlinePeers(res.peers);
    }).catch(() => undefined);
    const off = ipc.on('peer-agent:changed', ({ peers }) => {
      if (alive) setOnlinePeers(peers);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const dispatchToPeer = async (
    request: PendingPeerRetryRequest,
    approved = false,
  ) => {
    const ipc = getIpc();
    const { deviceId } = request;
    if (!ipc) {
      setPeerFeedbackMap((prev) => ({
        ...prev,
        [deviceId]: { tone: 'err', text: '데스크톱 앱 환경에서만 원격 PC 기기를 제어할 수 있습니다.' },
      }));
      return;
    }
    setPeerBusyMap((prev) => ({ ...prev, [deviceId]: true }));
    setPeerFeedbackMap((prev) => ({
      ...prev,
      [deviceId]: {
        tone: 'info',
        text: request.action === 'peer:adb-devices'
          ? '원격 PC의 USB Android 기기를 다시 감지하는 중입니다…'
          : `${request.apkTarget === 'tablet' ? '태블릿' : '모바일'} APK 원격 패치를 전송하는 중입니다…`,
      },
    }));
    try {
      const res = await ipc.invoke('peer-agent:dispatch', {
        deviceId,
        projectId: projectId ?? '',
        action: request.action,
        ...(request.payload ? { payload: request.payload } : {}),
        ...(request.apkTarget ? { apkTarget: request.apkTarget } : {}),
        ...(request.timeoutMs ? { timeoutMs: request.timeoutMs } : {}),
        ...(approved ? { approved: true } : {}),
      });
      if (res.ok) {
        setPeerFeedbackMap((prev) => ({
          ...prev,
          [deviceId]: { tone: 'ok', text: request.successLabel },
        }));
        if (request.action === 'peer:adb-devices') {
          void refreshOnlinePeers();
        }
        return;
      }
      if (res.decision === 'require-approval') {
        setPeerFeedbackMap((prev) => ({
          ...prev,
          [deviceId]: {
            tone: 'warn',
            text: '현재 프로젝트 권한 모드에서는 승인이 필요합니다.',
            pendingApproval: request,
          },
        }));
        return;
      }
      setPeerFeedbackMap((prev) => ({
        ...prev,
        [deviceId]: {
          tone: 'err',
          text: res.error ?? '원격 PC 작업 실행에 실패했습니다.',
        },
      }));
    } catch (err) {
      setPeerFeedbackMap((prev) => ({
        ...prev,
        [deviceId]: {
          tone: 'err',
          text: err instanceof Error ? err.message : '원격 PC 작업 실행에 실패했습니다.',
        },
      }));
    } finally {
      setPeerBusyMap((prev) => ({ ...prev, [deviceId]: false }));
    }
  };

  useEffect(() => {
    if (dirty) return;
    setDraft(normalized);
  }, [
    dirty,
    normalized.enabled,
    normalized.tunnelMode,
    normalized.port,
    normalized.namedTunnelDomain,
    normalized.namedTunnelTokenConfigured,
    normalized.githubTokenConfigured,
    normalized.gistId,
  ]);

  useEffect(() => {
    setLocalPairing(pairingSession);
  }, [pairingSession]);

  const activePairing = localPairing ?? pairingSession;
  const pairingPayload = activePairing?.qrPayload ?? '';
  const pairingQr = useMemo(() => buildQrSvgSafe(pairingPayload), [pairingPayload]);
  const displayPort = status.port ?? draft.port ?? DEFAULT_REMOTE_HOST_PORT;
  const firewallCommand = `New-NetFirewallRule -DisplayName "AI-Stro Remote Host (TCP ${displayPort})" -Direction Inbound -Protocol TCP -LocalPort ${displayPort} -Action Allow -Profile Private`;
  const prereq = status.prerequisites;
  const tailscaleUrl = readTailscaleUrl({ tailscaleUrl: status.tailscaleUrl ?? prereq?.tailscaleUrl });
  const prereqModeKey: 'lan' | 'quick' | 'named' =
    draft.tunnelMode === 'quick-gist' ? 'quick' : draft.tunnelMode === 'named-tunnel' ? 'named' : 'lan';
  const modeReady = prereq ? prereq.readyForMode[prereqModeKey] : true;
  const missingItems = prereq ? prereq.missingByMode[prereqModeKey] : [];
  const enableToggleLocked = !normalized.enabled && !draft.enabled && !modeReady;

  const handleSetup = async (action: RemoteHostSetupAction) => {
    if (setupAction || saving) return;
    const label = action === 'cloudflared' ? 'cloudflared 설치' : 'Quick+Gist 자동 설치·연동';
    const callback = action === 'cloudflared' ? onInstallCloudflared : onAutoSetupQuickGist;
    setSetupAction(action);
    setSetupFailedAction(null);
    setSetupMessage(`${label} 중…`);
    try {
      if (!await runRemoteHostSetup(action, callback)) {
        setSetupFailedAction(action);
        setSetupMessage(`${label}에 실패했습니다. 인터넷 연결과 사전 준비 항목을 확인한 뒤 다시 시도해 주세요.`);
        return;
      }
      setSetupMessage(`${label}을 완료했습니다.`);
      try {
        await onRefreshStatus?.();
      } catch {
        setSetupMessage(`${label}을 완료했습니다. 사전 준비 상태를 다시 확인해 주세요.`);
      }
    } catch {
      setSetupFailedAction(action);
      setSetupMessage(`${label}에 실패했습니다. 인터넷 연결과 사전 준비 항목을 확인한 뒤 다시 시도해 주세요.`);
    } finally {
      setSetupAction(null);
    }
  };

  const updateDraft = (patch: Partial<RemoteHostConfig>) => {
    setDirty(true);
    setStatusMessage('');
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const hasChanges =
    draft.enabled !== normalized.enabled ||
    draft.tunnelMode !== normalized.tunnelMode ||
    (draft.namedTunnelDomain ?? '').trim() !== (normalized.namedTunnelDomain ?? '').trim() ||
    (draft.gistId ?? '').trim() !== (normalized.gistId ?? '').trim() ||
    newTunnelToken.trim() !== '' ||
    newGithubToken.trim() !== '';

  const handleRefresh = async () => {
    if (!onRefreshStatus) return;
    setRefreshing(true);
    setStatusMessage('');
    try {
      await onRefreshStatus();
    } catch {
      setStatusMessage('사전 준비 상태를 다시 확인하지 못했습니다.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleSave = async () => {
    if (!onSaveConfig) return;
    const trimmedDomain = (draft.namedTunnelDomain ?? '').trim();
    const trimmedToken = newTunnelToken.trim();
    const trimmedGithubToken = newGithubToken.trim();
    const trimmedGistId = (draft.gistId ?? '').trim();
    const normalizedMode: RemoteTunnelMode = isValidTunnelMode(draft.tunnelMode)
      ? draft.tunnelMode
      : 'lan-only';

    if (normalizedMode === 'named-tunnel' && trimmedDomain !== '' && !isValidNamedTunnelDomain(trimmedDomain)) {
      setNewTunnelToken('');
      setNewGithubToken('');
      setStatusMessage('유효한 고정 도메인(호스트명)을 입력해 주세요.');
      return;
    }
    if (trimmedToken !== '' && (trimmedToken.length > MAX_TUNNEL_TOKEN_LENGTH || CONTROL_CHARS.test(trimmedToken))) {
      setNewTunnelToken('');
      setNewGithubToken('');
      setStatusMessage('Named Tunnel 토큰 형식이 올바르지 않습니다.');
      return;
    }
    if (trimmedGithubToken !== '' && (trimmedGithubToken.length > MAX_TUNNEL_TOKEN_LENGTH || CONTROL_CHARS.test(trimmedGithubToken))) {
      setNewTunnelToken('');
      setNewGithubToken('');
      setStatusMessage('GitHub 토큰 형식이 올바르지 않습니다.');
      return;
    }

    setSaving(true);
    setSaveFailed(false);
    setStatusMessage('');
    try {
      const nextConfig: RemoteHostConfig = {
        enabled: draft.enabled,
        tunnelMode: normalizedMode,
        port: draft.port ?? DEFAULT_REMOTE_HOST_PORT,
        namedTunnelDomain: trimmedDomain,
        namedTunnelTokenConfigured:
          Boolean(draft.namedTunnelTokenConfigured) || trimmedToken !== '',
        githubTokenConfigured:
          Boolean(draft.githubTokenConfigured) || trimmedGithubToken !== '',
        gistId: trimmedGistId,
      };
      const secretPayload: RemoteHostSecretInput | undefined =
        trimmedToken !== '' || trimmedGithubToken !== ''
          ? {
              ...(trimmedToken !== '' ? { namedTunnelToken: trimmedToken } : {}),
              ...(trimmedGithubToken !== '' ? { githubToken: trimmedGithubToken } : {}),
            }
          : undefined;
      const error = await onSaveConfig(nextConfig, secretPayload);
      if (typeof error === 'string' && error !== '') {
        setSaveFailed(true);
        setStatusMessage(error);
      } else {
        setDirty(false);
        setSaveFailed(false);
        setStatusMessage('원격 호스트 설정을 저장했습니다.');
      }
    } catch {
      setSaveFailed(true);
      setStatusMessage('원격 호스트 설정을 저장하지 못했습니다.');
    } finally {
      setNewTunnelToken('');
      setNewGithubToken('');
      setSaving(false);
    }
  };

  const handleStartPairing = async () => {
    if (!onStartPairing) return;
    setPairingBusy(true);
    setCopyMessage('');
    setPairingError('');
    setStatusMessage('');
    try {
      const created = await onStartPairing();
      if (created) {
        setLocalPairing(created);
      } else {
        const msg = '새 기기 페어링 세션을 시작하지 못했습니다. 원격 호스트 실행 상태를 확인해 주세요.';
        setPairingError(msg);
        setStatusMessage(msg);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim() !== ''
          ? err.message
          : '새 기기 페어링 세션을 시작하지 못했습니다.';
      setPairingError(msg);
      setStatusMessage(msg);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleCancelPairing = async () => {
    setPairingBusy(true);
    setCopyMessage('');
    try {
      if (onCancelPairing) {
        await onCancelPairing();
      }
      setLocalPairing(null);
    } finally {
      setPairingBusy(false);
    }
  };

  const handleCopyPayload = async () => {
    if (!activePairing) return;
    setCopyMessage('');
    try {
      const copied = onCopyPayload
        ? await onCopyPayload(activePairing.qrPayload)
        : await copyTextToClipboard(activePairing.qrPayload);
      if (copied !== false) {
        setCopyMessage('PC 연결 코드를 복사했습니다. 다른 PC의 `다른 PC 연결 (PC ↔ PC)` 화면에 붙여 넣어 바로 연결하세요.');
        return;
      }
    } catch {
      // 외부 복사 콜백이 실패해도 같은 수동 복사 방법을 안내한다.
    }
    setCopyMessage('PC 연결 코드를 복사하지 못했습니다. [텍스트 페이로드 보기]를 펼쳐 직접 선택해 복사해 주세요.');
  };

  const handleCopyFirewallCommand = async () => {
    setFirewallCopyMessage('');
    try {
      const copied = onCopyFirewallCommand
        ? await onCopyFirewallCommand(firewallCommand)
        : await copyTextToClipboard(firewallCommand);
      if (copied !== false) {
        setFirewallCopyMessage('방화벽 허용 명령을 복사했습니다. 관리자 권한 PowerShell에 붙여 넣어 실행해 주세요.');
        return;
      }
    } catch {
      // 외부 복사 콜백이 실패해도 같은 수동 복사 방법을 안내한다.
    }
    setFirewallCopyMessage('명령을 복사하지 못했습니다. 위 명령 줄을 직접 선택해 복사해 주세요.');
  };

  const handleUsbPair = async () => {
    if (usbPairing) return;
    setUsbPairing(true);
    setUsbPairMessage('');
    try {
      let result: { ok: boolean; serial?: string; error?: string };
      if (onUsbPair) {
        result = await onUsbPair();
      } else {
        const ipc = getIpc();
        if (!ipc) { setUsbPairMessage('데스크톱 앱 연결을 확인해 주세요.'); return; }
        result = await ipc.invoke('remote-host:usb-pair', {});
      }
      setUsbPairMessage(result.ok
        ? `USB 기기(${result.serial ?? '알 수 없음'})에 연결 요청을 보냈습니다. 기기 화면에서 바로 연결됩니다.`
        : (result.error ?? 'USB 기기 연결에 실패했습니다.'));
    } catch (err) {
      setUsbPairMessage(err instanceof Error ? err.message : 'USB 기기 연결에 실패했습니다.');
    } finally {
      setUsbPairing(false);
    }
  };

  useEffect(() => {
    if (!qrExpanded) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') setQrExpanded(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [qrExpanded]);

  const handleRevoke = async (deviceId: string) => {
    if (!onRevokeDevice) return;
    setRevokingId(deviceId);
    setStatusMessage('');
    try {
      const error = await onRevokeDevice(deviceId);
      if (typeof error === 'string' && error !== '') {
        setStatusMessage(error);
      } else {
        setStatusMessage('선택한 원격 기기의 접근 권한을 폐기했습니다.');
      }
    } catch {
      setStatusMessage('원격 기기 폐기에 실패했습니다.');
    } finally {
      setRevokingId(null);
    }
  };

  const handleSetTrustTier = async (deviceId: string, nextTier: DeviceTrustTier) => {
    if (!onSetDeviceTrustTier) return;
    setUpdatingTrustId(deviceId);
    setStatusMessage('');
    try {
      const error = await onSetDeviceTrustTier(deviceId, nextTier);
      if (typeof error === 'string' && error !== '') {
        setStatusMessage(error);
      } else {
        setStatusMessage(`기기 신뢰 등급을 "${trustTierBadgeLabel(nextTier)}"(으)로 변경했습니다.`);
      }
    } catch {
      setStatusMessage('기기 신뢰 등급을 변경하지 못했습니다.');
    } finally {
      setUpdatingTrustId(null);
    }
  };

  return (
    <section className="card remote-host-settings" aria-label="원격 호스트 설정">
      <div className="ins-head">
        <span>원격 호스트 (메인 PC)</span>
        <span
          className={`pill ${status.running ? 'tone-done' : 'tone-muted'}`}
          role="status"
          aria-label="원격 호스트 상태"
        >
          {status.running ? `실행 중 · 포트 ${displayPort}` : '중지됨'}
        </span>
      </div>

      <p className="small secondary">
        외부 노트북과 모바일 앱에서 이 메인 PC의 AI-Stro에 보안 연결(기기별 보안 서명 · 1회용 QR/USB 연결 · 원격 해제/긴급 정지)로 접속합니다.
      </p>

      {/* 1단계: 집 Wi-Fi로 바로 연결 (켜기 → QR 생성) */}
      <div className="card stack" aria-label="1단계: 집 Wi-Fi로 바로 연결" data-testid="remote-host-wifi-quick-card">
        <div className="ins-head">
          <span>1단계: 집 Wi-Fi로 바로 연결 (켜기 → QR 생성)</span>
          <span className="pill tone-accent">권장</span>
        </div>
        <p className="small muted">
          같은 Wi-Fi에 연결된 휴대폰·태블릿·노트북은 원격 호스트를 켜고 QR 코드만 찍으면 바로 연결됩니다.
        </p>
        <div className="row-between">
          <label className="row small">
            <input
              id={`${id}-enabled`}
              type="checkbox"
              className="check"
              checked={draft.enabled}
              disabled={saving || enableToggleLocked}
              onChange={(e) => updateDraft({ enabled: e.target.checked })}
            />
            <strong>원격 호스트 활성화</strong>
            <span className="pill tone-muted">{draft.enabled ? '활성' : '비활성'}</span>
          </label>
          <button
            type="button"
            className="btn btn-sm btn-accent"
            disabled={saving || setupAction !== null || !onSaveConfig || !hasChanges}
            onClick={() => void handleSave()}
          >
            {saving ? '저장 중…' : '원격 호스트 설정 저장'}
          </button>
        </div>
        {!modeReady && missingItems.length > 0 && (
          <p className="small muted" role="note" data-testid="remote-host-prereq-missing">
            사전 준비를 완료해야 원격 호스트를 켤 수 있습니다: {missingItems.join(', ')}
          </p>
        )}
        {statusMessage !== '' && (
          <div className="row small" role={saveFailed ? 'alert' : 'status'}>
            <span className={saveFailed ? 'dispatch-error' : 'muted'}>{statusMessage}</span>
            {saveFailed && onSaveConfig && (
              <button type="button" className="btn btn-sm" disabled={saving} onClick={() => void handleSave()}>
                다시 시도
              </button>
            )}
          </div>
        )}

        <div className="ins-list">
          <div className="ins-head">
            <span>새 기기 연결 (QR · USB)</span>
            <div className="row">
              <button
                type="button"
                className="btn btn-sm btn-accent"
                disabled={pairingBusy || !status.running || !onStartPairing}
                onClick={() => void handleStartPairing()}
              >
                {pairingBusy ? '생성 중…' : 'QR 생성 · 새 기기 등록'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={usbPairing || !status.running}
                onClick={() => void handleUsbPair()}
              >
                {usbPairing ? 'USB 연결 중…' : '🔌 USB 기기 바로 연결'}
              </button>
            </div>
          </div>

          {usbPairMessage !== '' && (
            <p className="small muted" role="status">
              {usbPairMessage}
            </p>
          )}

          {!status.running && (
            <p className="small muted">
              원격 호스트를 켜고 저장해야 새 기기 연결용 QR 코드를 생성할 수 있습니다.
            </p>
          )}

          {pairingError !== '' && (
            <div className="alert alert-err" role="alert">
              <span className="alert-badge">오류</span>
              <div className="row-between">
                <span>{pairingError}</span>
                {onStartPairing && (
                  <button type="button" className="btn btn-sm" disabled={pairingBusy || !status.running} onClick={() => void handleStartPairing()}>
                    다시 시도
                  </button>
                )}
              </div>
            </div>
          )}

          {activePairing && (
            <div className="ins-list" role="region" aria-label="활성 페어링 세션">
              {pairingQr ? (
                <>
                  <button
                    type="button"
                    className="remote-pairing-qr-box remote-pairing-qr-enlarge-btn"
                    aria-label="QR 코드 확대 (클릭)"
                    title="클릭하면 크게 볼 수 있습니다"
                    onClick={() => setQrExpanded(true)}
                  >
                    <svg
                      className="remote-pairing-qr-svg"
                      viewBox={pairingQr.viewBox}
                      role="img"
                      aria-label="새 기기 페어링 QR 코드"
                    >
                      <path className="remote-pairing-qr-modules" d={pairingQr.path} />
                    </svg>
                  </button>
                  {qrExpanded && (
                    <div
                      className="remote-pairing-qr-modal-backdrop"
                      role="dialog"
                      aria-modal="true"
                      aria-label="QR 코드 확대 보기"
                      onClick={() => setQrExpanded(false)}
                    >
                      <div className="remote-pairing-qr-modal-box" onClick={(e) => e.stopPropagation()}>
                        <svg
                          className="remote-pairing-qr-svg"
                          viewBox={pairingQr.viewBox}
                          role="img"
                          aria-label="새 기기 페어링 QR 코드 확대"
                        >
                          <path className="remote-pairing-qr-modules" d={pairingQr.path} />
                        </svg>
                        <button type="button" className="btn btn-sm" onClick={() => setQrExpanded(false)}>
                          닫기 (Esc)
                        </button>
                      </div>
                    </div>
                  )}
                  <p className="small remote-pairing-qr-guide">
                    스마트폰·태블릿·노트북 앱의 [QR 코드 스캔]으로 이 화면을 찍어 주세요
                  </p>
                </>
              ) : (
                <p className="small" role="alert">
                  QR 코드를 만들지 못했습니다. [PC 연결 코드 복사 (노트북용)]로 새 기기에 붙여넣어 주세요.
                </p>
              )}
              <div className="row small">
                <strong>6자리 연결 코드:</strong>
                <code className="pill tone-done">{activePairing.pairCode}</code>
              </div>
              <p className="small muted">
                2분 후 자동 만료됩니다. 만료 시각: {activePairing.expiresAt}
              </p>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm btn-accent"
                  title="노트북·보조 PC용 연결 코드(QR 데이터 복사)"
                  onClick={() => void handleCopyPayload()}
                >
                  PC 연결 코드 복사 (노트북용)
                </button>
                {onCancelPairing && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={pairingBusy}
                    onClick={() => void handleCancelPairing()}
                  >
                    페어링 취소
                  </button>
                )}
                {copyMessage !== '' && (
                  <span className="small muted" role="status">
                    {copyMessage}
                  </span>
                )}
              </div>
              <details className="small">
                <summary>텍스트 페이로드 보기 (수동 입력용)</summary>
                <textarea
                  className="remote-connect-textarea"
                  aria-label="텍스트 페이로드"
                  rows={3}
                  readOnly
                  value={activePairing.qrPayload}
                />
              </details>
            </div>
          )}
        </div>
      </div>

      {/* 집 밖 연결 · 고급 설정 (외부망 터널 · 사전 체크리스트 · 방화벽 명령 접힘) */}
      <details className="card" data-testid="remote-host-advanced-details">
        <summary className="remote-firewall-summary">집 밖 연결 · 고급 설정</summary>
        <div className="stack">
          <div className="stack">
            <div className="row">
              <button
                type="button"
                className="btn btn-sm btn-accent"
                disabled={setupAction !== null || saving}
                onClick={() => void handleSetup('quick-gist')}
              >
                ⚡ Quick+Gist 자동 설치·연동
              </button>
              {prereq?.cloudflaredInstalled === false && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={setupAction !== null || saving}
                  onClick={() => void handleSetup('cloudflared')}
                >
                  cloudflared만 자동 설치
                </button>
              )}
            </div>
            {setupMessage && (
              <div className="row small" role={setupFailedAction ? 'alert' : 'status'}>
                <span className={setupFailedAction ? 'dispatch-error' : 'muted'}>{setupMessage}</span>
                {setupFailedAction && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={setupAction !== null || saving}
                    onClick={() => void handleSetup(setupFailedAction)}
                  >
                    다시 시도
                  </button>
                )}
              </div>
            )}
            {(prereq?.tailscaleDetected || tailscaleUrl) && (
              <div className="row small">
                <span className="pill tone-done">Tailscale 감지됨</span>
                {tailscaleUrl && <code className="remote-host-tailscale-url">{tailscaleUrl}</code>}
                <span className="muted" role="note">Tailscale 주소는 연결 QR에 자동 포함됩니다.</span>
              </div>
            )}
          </div>

          {prereq && (
            <div className="card stack" aria-label="사전 준비 체크리스트" data-testid="remote-host-prerequisites">
              <div className="ins-head">
                <span>사전 준비 체크리스트</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={refreshing || !onRefreshStatus}
                  onClick={() => void handleRefresh()}
                >
                  {refreshing ? '확인 중…' : '사전 준비 다시 확인'}
                </button>
              </div>
              <ul className="ins-list">
                <li className="ins-row">
                  <span className="small">Google OTP (2FA) 등록 <span className="pill tone-muted">선택 사항</span></span>
                  <span className={`pill ${prereq.totpEnrolled ? 'tone-done' : 'tone-muted'}`}>
                    {prereq.totpEnrolled ? '✅ 완료' : '⬜ 미등록'}
                  </span>
                </li>
                <li className="ins-row">
                  <span className="small">Windows 보안 저장소</span>
                  <span className={`pill ${prereq.encryptionAvailable ? 'tone-done' : 'tone-muted'}`}>
                    {prereq.encryptionAvailable ? '✅ 완료' : '⬜ 미완료'}
                  </span>
                </li>
                <li className="ins-row">
                  <span className="small">
                    Cloudflare 터널(cloudflared) 설치
                    {prereq.cloudflaredInstalled && prereq.cloudflaredVersion ? ` (${prereq.cloudflaredVersion})` : ''}
                  </span>
                  <span className={`pill ${prereq.cloudflaredInstalled ? 'tone-done' : 'tone-muted'}`}>
                    {prereq.cloudflaredInstalled ? '✅ 완료' : '⬜ 미완료'}
                  </span>
                </li>
                {draft.tunnelMode === 'quick-gist' && (
                  <li className="ins-row">
                    <span className="small">GitHub 비공개 Gist 토큰</span>
                    <span className={`pill ${prereq.hasGithubToken ? 'tone-done' : 'tone-muted'}`}>
                      {prereq.hasGithubToken ? '✅ 완료' : '⬜ 미완료'}
                    </span>
                  </li>
                )}
                {draft.tunnelMode === 'named-tunnel' && (
                  <li className="ins-row">
                    <span className="small">고정 도메인 + Named 터널 토큰</span>
                    <span
                      className={`pill ${
                        prereq.namedTunnelDomainSet && prereq.hasNamedTunnelToken ? 'tone-done' : 'tone-muted'
                      }`}
                    >
                      {prereq.namedTunnelDomainSet && prereq.hasNamedTunnelToken ? '✅ 완료' : '⬜ 미완료'}
                    </span>
                  </li>
                )}
              </ul>
            </div>
          )}

          <div className="ins-list">
            <div className="ins-row">
              <span className="small muted">
                최신 Secret Gist 동기화: {status.gistSyncedAt ? status.gistSyncedAt : '기록 없음'}
              </span>
            </div>

            {status.gistError && status.gistError.trim() !== '' && (
              <div className="remote-connect-error row-between" role="alert">
                <span>Secret Gist 동기화 오류: {status.gistError}</span>
                {onRefreshStatus && (
                  <button type="button" className="btn btn-sm" disabled={refreshing} onClick={() => void handleRefresh()}>
                    다시 시도
                  </button>
                )}
              </div>
            )}

            <fieldset className="ins-list" aria-label="터널 모드 선택">
              <legend className="small">터널 모드</legend>
              {REMOTE_TUNNEL_MODE_OPTIONS.map((option) => (
                <label key={option.id} className="row small">
                  <input
                    type="radio"
                    name={`${id}-tunnel-mode`}
                    value={option.id}
                    checked={draft.tunnelMode === option.id}
                    disabled={saving}
                    onChange={() => updateDraft({ tunnelMode: option.id })}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </fieldset>

            {draft.tunnelMode === 'quick-gist' && (
              <div className="ins-list">
                <div className="ins-row">
                  <label className="small" htmlFor={`${id}-gist-id`}>
                    비공개 GitHub Gist ID (선택)
                  </label>
                  <input
                    id={`${id}-gist-id`}
                    type="text"
                    className="input"
                    value={draft.gistId ?? ''}
                    disabled={saving}
                    placeholder="비공개 Gist ID 입력"
                    maxLength={64}
                    onChange={(e) => updateDraft({ gistId: e.target.value })}
                  />
                </div>
                <div className="ins-row">
                  <label className="small" htmlFor={`${id}-github-token`}>
                    GitHub 비공개 Gist 토큰 (저장 후 평문 미노출)
                  </label>
                  <input
                    id={`${id}-github-token`}
                    type="password"
                    className="input"
                    autoComplete="off"
                    value={newGithubToken}
                    disabled={saving}
                    placeholder={
                      draft.githubTokenConfigured
                        ? '토큰 등록됨 (변경 시에만 새 토큰 입력)'
                        : 'GitHub PAT (gist 권한) 입력'
                    }
                    onChange={(e) => setNewGithubToken(e.target.value)}
                  />
                </div>
              </div>
            )}

            {draft.tunnelMode === 'named-tunnel' && (
              <div className="ins-list">
                <div className="ins-row">
                  <label className="small" htmlFor={`${id}-named-domain`}>
                    고정 도메인
                  </label>
                  <input
                    id={`${id}-named-domain`}
                    type="text"
                    className="input"
                    value={draft.namedTunnelDomain ?? ''}
                    disabled={saving}
                    placeholder="예: aistro.example.com"
                    maxLength={253}
                    onChange={(e) => updateDraft({ namedTunnelDomain: e.target.value })}
                  />
                </div>
                <div className="ins-row">
                  <label className="small" htmlFor={`${id}-named-token`}>
                    Named Tunnel 토큰 (저장 후 평문 미노출)
                  </label>
                  <input
                    id={`${id}-named-token`}
                    type="password"
                    className="input"
                    autoComplete="off"
                    value={newTunnelToken}
                    disabled={saving}
                    placeholder={
                      draft.namedTunnelTokenConfigured
                        ? '토큰 등록됨 (변경 시에만 새 토큰 입력)'
                        : 'Cloudflare Tunnel 토큰 입력'
                    }
                    onChange={(e) => setNewTunnelToken(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="card remote-firewall-card" data-testid="remote-host-firewall-guide">
            <div className="ins-head">
              <span>집 Wi-Fi 연결이 안 될 때 (Windows 방화벽 1회 허용)</span>
            </div>
            <div className="remote-firewall-body">
              <p className="small secondary">
                새 Windows PC에서는 방화벽이 포트 {displayPort} 접속을 막을 수 있습니다. 관리자 권한 PowerShell에서 아래 1줄 명령을 한 번만 실행하면 집 Wi-Fi 직결이 열립니다.
              </p>
              <code className="remote-firewall-cmd" data-testid="remote-host-firewall-cmd">
                {firewallCommand}
              </code>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleCopyFirewallCommand()}
                >
                  방화벽 허용 명령 복사
                </button>
                {firewallCopyMessage !== '' && (
                  <span className="small muted" role="status">
                    {firewallCopyMessage}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </details>

      <div className="ins-list remote-peer-section" aria-label="연결된 원격 PC 및 원격 기기 제어" data-testid="remote-host-peer-section">
        <div className="ins-head">
          <span>연결된 원격 PC &amp; 원격 기기 제어 ({onlinePeers.length}대 온라인)</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void refreshOnlinePeers()}
          >
            목록 새로고침
          </button>
        </div>
        <p className="small muted">
          온라인으로 연결된 보조 PC에 USB로 연결된 휴대폰·태블릿을 확인하고 1클릭으로 최신 APK를 원격 패치할 수 있습니다.
        </p>

        {onlinePeers.length === 0 ? (
          <p className="small muted" data-testid="remote-host-peer-empty">
            현재 온라인으로 연결된 원격 클라이언트 PC가 없습니다.
          </p>
        ) : (
          <ul className="remote-peer-list">
            {onlinePeers.map((peer) => {
              const patchAllowed = canPeerPatchApk(peer.allowLevel);
              const peerBusy = Boolean(peerBusyMap[peer.deviceId]);
              const feedback = peerFeedbackMap[peer.deviceId];
              return (
                <li
                  key={peer.deviceId}
                  className="remote-peer-card"
                  data-testid={`remote-peer-card-${peer.deviceId}`}
                >
                  <div className="remote-peer-head">
                    <div className="row small">
                      <strong>{peer.hostname}</strong>
                      <span className="pill tone-muted">{formatVersionTag(peer.appVersion)}</span>
                      <span className={`pill ${patchAllowed ? 'tone-done' : 'tone-muted'}`}>
                        {formatPeerAllowLevelBadge(peer.allowLevel)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={peerBusy || peer.allowLevel === 'off'}
                      onClick={() => void dispatchToPeer({
                        deviceId: peer.deviceId,
                        action: 'peer:adb-devices',
                        successLabel: `${peer.hostname}의 USB 기기 목록을 다시 감지했습니다.`,
                      })}
                    >
                      {peerBusy ? '처리 중…' : '기기 다시 감지'}
                    </button>
                  </div>

                  {!patchAllowed && (
                    <p className="small remote-peer-notice" role="note" data-testid={`remote-peer-patch-hint-${peer.deviceId}`}>
                      보조 PC의 [다른 PC 연결] 설정에서 &apos;휴대폰 APK 패치 허용&apos;을 켜 주세요.
                    </p>
                  )}

                  {peer.adbDevices.length === 0 ? (
                    <p className="small muted">연결된 USB Android 기기가 없습니다.</p>
                  ) : (
                    <ul className="peer-device-list">
                      {peer.adbDevices.map((adbDev) => {
                        const isReadyDevice = adbDev.state === 'device';
                        const patchDisabled = peerBusy || !patchAllowed || !isReadyDevice;
                        return (
                          <li key={adbDev.serial} className="peer-device-row">
                            <div className="peer-device-info">
                              <strong>{adbDev.model || adbDev.device || adbDev.serial}</strong>
                              <span className="small muted">{adbDev.serial}</span>
                              <span className={`pill ${isReadyDevice ? 'tone-done' : 'tone-warn'}`}>
                                {adbDev.state}
                              </span>
                            </div>
                            {isReadyDevice && (
                              <div className="peer-device-actions">
                                <button
                                  type="button"
                                  className="btn btn-sm btn-accent"
                                  disabled={patchDisabled}
                                  onClick={() => void dispatchToPeer({
                                    deviceId: peer.deviceId,
                                    action: 'peer:adb-install-apk',
                                    apkTarget: 'mobile',
                                    payload: { serial: adbDev.serial },
                                    timeoutMs: PEER_APK_PATCH_TIMEOUT_MS,
                                    successLabel: `${adbDev.model || adbDev.serial}에 모바일 APK 원격 패치를 완료했습니다.`,
                                  })}
                                >
                                  모바일 APK 원격 패치
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={patchDisabled}
                                  onClick={() => void dispatchToPeer({
                                    deviceId: peer.deviceId,
                                    action: 'peer:adb-install-apk',
                                    apkTarget: 'tablet',
                                    payload: { serial: adbDev.serial },
                                    timeoutMs: PEER_APK_PATCH_TIMEOUT_MS,
                                    successLabel: `${adbDev.model || adbDev.serial}에 태블릿 APK 원격 패치를 완료했습니다.`,
                                  })}
                                >
                                  태블릿 APK 원격 패치
                                </button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {feedback && (
                    <div
                      className={`remote-peer-feedback is-${feedback.tone}`}
                      role={feedback.tone === 'err' || feedback.tone === 'warn' ? 'alert' : 'status'}
                      data-testid={`remote-peer-feedback-${peer.deviceId}`}
                    >
                      <span className="small">{feedback.text}</span>
                      {feedback.pendingApproval && (
                        <button
                          type="button"
                          className="btn btn-sm btn-accent"
                          disabled={peerBusy}
                          onClick={() => void dispatchToPeer(feedback.pendingApproval!, true)}
                        >
                          승인 후 다시 실행
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="ins-list" aria-label="연결된 기기 목록">
        <div className="ins-head">
          <span>연결된 기기 목록 ({devices.length}대)</span>
        </div>
        <p className="small muted">같은 기기를 다시 연결하면 목록이 늘어나지 않고 기존 기기 정보가 자동 갱신됩니다.</p>

        {devices.length === 0 ? (
          <p className="small muted">
            등록된 원격 기기가 없습니다. &quot;새 기기 등록 (QR · 6자리 코드)&quot; 버튼으로 랩탑이나 모바일 기기를 연결해 주세요.
          </p>
        ) : (
          <ul className="ins-list">
            {devices.map((device) => {
              const tier: DeviceTrustTier = isValidTrustTier(device.trustTier) ? device.trustTier : 'standard';
              return (
                <li key={device.deviceId} className="ins-row">
                  <div className="row small">
                    <strong>{device.deviceName}</strong>
                    <span className="pill tone-muted">{device.platform}</span>
                    <span className={`pill ${tier === 'trusted' ? 'tone-done' : tier === 'readonly' ? 'tone-muted' : 'tone-accent'}`}>
                      {trustTierBadgeLabel(tier)}
                    </span>
                    <span className="small muted">ID: {device.deviceId}</span>
                  </div>
                  <div className="row small muted">
                    <span>등록: {device.createdAt}</span>
                    <span>최근 접속: {device.lastSeenAt ?? '접속 기록 없음'}</span>
                  </div>
                  <div className="row">
                    <select
                      className="select"
                      aria-label="기기 신뢰 등급"
                      value={tier}
                      disabled={updatingTrustId === device.deviceId || !onSetDeviceTrustTier}
                      onChange={(e) => {
                        const next = e.target.value;
                        if (isValidTrustTier(next)) {
                          void handleSetTrustTier(device.deviceId, next);
                        }
                      }}
                    >
                      {DEVICE_TRUST_TIER_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={revokingId === device.deviceId || !onRevokeDevice}
                      onClick={() => void handleRevoke(device.deviceId)}
                    >
                      {revokingId === device.deviceId ? '해제 중…' : '연결 해제'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
