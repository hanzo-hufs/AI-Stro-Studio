import type { SpawnOptions } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

import type { ClientApkTarget, ResolvedClientApk } from './client-apk-update.js';
import {
  deriveGistHostId,
  encryptGistEndpointPayload,
  type GistEndpointPlaintext,
} from './crypto-auth.js';
import { DeviceStore, type StoredDevice } from './device-store.js';
import type { RemoteEventRecord } from './event-ring-buffer.js';
import { GistDirectory } from './gist-directory.js';
import type { DeviceInfo } from './device-store.js';
import { classifyPeerActionRisk } from './peer-policy.js';
import type { ConnectedPeerInfo, PeerAgentRegistry } from './peer-registry.js';
import type { DeviceTrustTier } from './rpc-policy.js';
import {
  createRemoteHostServer,
  type PairingExchangeResult,
  type RemoteHostServer,
  type TokenRefreshResult,
} from './server.js';
import { createCommanderLease, type CommanderLease } from './traffic-control.js';
import { CloudflareTunnelManager, type TunnelProcess } from './tunnel-manager.js';
import type { VoiceBrainstormCompletion } from './voice-brainstorm-runner.js';

/**
 * TASK-492 REQ-1: Beta 2.0.0 원격 호스트 통합 오케스트레이터.
 * 기기 저장소 · HTTP/WS RPC 서버 · Cloudflare 터널 · Secret Gist 자동 주소록을 단일 수명주기로 조립한다.
 */

const GIST_PAYLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const GIST_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface RemoteHostPersistence {
  load: () => StoredDevice[] | undefined;
  save: (devices: StoredDevice[]) => void;
}

export interface RemoteHostGistConfig {
  readonly token?: string;
  readonly gistId: string;
  readonly encKey32: Uint8Array;
  readonly apiBaseUrl?: string;
  /** 만료형 토큰 대비: 동기화 직전에 최신 토큰을 조회한다. undefined면 `token`을 쓴다. */
  readonly resolveToken?: () => Promise<string | undefined>;
  /** Gist TTL(24시간) 연장 주기. 기본 6시간. */
  readonly refreshIntervalMs?: number;
}

export interface PeerApkDownload {
  readonly downloadUrl: string;
  readonly expectedSha256: string;
  readonly filename: string;
  readonly version: string;
}

export interface RemoteHostTunnelConfig {
  readonly mode: 'none' | 'quick' | 'named';
  readonly cloudflaredPath?: string;
  readonly namedTunnelToken?: string;
  readonly namedTunnelUrl?: string;
  readonly spawnProcess?: (path: string, args: string[], options: SpawnOptions) => TunnelProcess;
}

export interface RemoteHostServiceDeps {
  readonly hostId: string;
  readonly getPreviewRoot?: () => string | undefined;
  readonly resolveClientApk?: (target: ClientApkTarget) => Promise<ResolvedClientApk | null>;
  readonly version?: string;
  /** 피어 앱 버전 대조에 쓰는 호스트 앱 버전. 생략하면 서버가 package.json에서 읽는다. */
  readonly hostVersion?: string;
  readonly resolveApprovalRequiresTotp?: (approvalId: string) => boolean;
  readonly verifyTotp: (code: string) => boolean | Promise<boolean>;
  /** DEC-610(Q-403): true일 때만 페어링 교환에서 Google OTP를 요구한다. 기본 false. */
  readonly requirePairingTotp?: boolean;
  readonly invoke: (channel: string, request: unknown) => Promise<unknown> | unknown;
  readonly send: (channel: string, payload: unknown) => Promise<void> | void;
  readonly isEstop?: () => boolean;
  readonly runVoiceBrainstormCompletion?: VoiceBrainstormCompletion;
  readonly devicePersistence?: RemoteHostPersistence;
  readonly gistConfig?: RemoteHostGistConfig;
  readonly tunnelConfig?: RemoteHostTunnelConfig;
  readonly lanUrl?: string;
  readonly bindHost?: string;
  readonly port?: number;
  readonly onStatusChanged?: (status: RemoteHostStatus) => void;
}

export interface RemoteHostStatus {
  readonly running: boolean;
  readonly port: number | null;
  readonly quickTunnelUrl: string | null;
  readonly namedTunnelUrl: string | null;
  readonly lanUrl: string | null;
  readonly tailscaleUrl: string | null;
  readonly deviceCount: number;
  readonly lastGistSyncAt: string | null;
  readonly lastError: string | null;
}

export interface RemoteHostPairingOffer {
  /** QR 코드에 인코딩할 페어링 JSON 문자열. */
  readonly qrPayload: string;
  readonly pairSessionId: string;
  readonly pairCode: string;
  readonly expiresAt: number;
}

export interface RemoteHostBeginPairingOptions {
  readonly defaultTrustTier?: DeviceTrustTier;
  /** USB 직결(`adb reverse`)용 로컬 주소. QR `u` 키로만 담긴다(DEC-610). */
  readonly usbUrl?: string;
}

export interface RemoteHostService {
  readonly commanderLease: CommanderLease;
  start(): Promise<RemoteHostStatus>;
  stop(): Promise<void>;
  beginPairing(options?: RemoteHostBeginPairingOptions): RemoteHostPairingOffer;
  listDevices(): ReturnType<DeviceStore['listDevices']>;
  revokeDevice(deviceId: string): void;
  /** TASK-505 REQ-1: 기기 신뢰 등급을 원자적으로 저장·변경한다. 미등록 기기면 undefined. */
  setDeviceTrustTier(deviceId: string, trustTier: DeviceTrustTier): DeviceInfo | undefined;
  publishEvent(channel: string, payload: unknown): RemoteEventRecord | null;
  getStatus(): RemoteHostStatus;
  /** TASK-689: 현재 연결된 원격 클라이언트 PC 목록. 호스트가 꺼져 있으면 빈 목록이다. */
  listPeers(): readonly ConnectedPeerInfo[];
  /** 구독은 호스트를 다시 시작해도 유지된다. 반환값은 해제 함수다. */
  onPeersChanged(listener: (peers: readonly ConnectedPeerInfo[]) => void): () => void;
  dispatchPeerAction(
    input: Parameters<PeerAgentRegistry['dispatchAction']>[0],
  ): ReturnType<PeerAgentRegistry['dispatchAction']>;
  /** 피어 기기 전용 단기 APK 다운로드 주소. 호스트 미실행·APK 없음·접속 주소 없음이면 null. */
  issueApkDownloadUrlForPeer(deviceId: string, target: ClientApkTarget): Promise<PeerApkDownload | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTailscaleIpv4(address: string): boolean {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 100 && second !== undefined && second >= 64 && second <= 127;
}

function isLinkLocalIpv4(address: string): boolean {
  return address.startsWith('169.254.');
}

function isRfc1918PrivateIpv4(address: string): boolean {
  return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);
}

const VIRTUAL_IFACE_RE = /virtualbox|vbox|vmware|vmnet|vethernet|hyper-v|wsl|docker|podman|br-|virbr|hamachi|zerotier|tailscale|nordlynx|wireguard|tun|tap|loopback|npcap/i;

function isVirtualMac(mac: string): boolean {
  const n = mac.toLowerCase();
  return n.startsWith('0a:00:27')
    || n.startsWith('08:00:27')
    || n.startsWith('00:50:56')
    || n.startsWith('00:0c:29')
    || n.startsWith('00:15:5d')
    || n.startsWith('02:42:');
}

function isVirtualLanIpv4(address: string): boolean {
  return address.startsWith('192.168.56.') || address.startsWith('192.168.99.');
}

function isVirtualAdapter(name: string, address: string, mac: string): boolean {
  return VIRTUAL_IFACE_RE.test(name) || isVirtualMac(mac) || isVirtualLanIpv4(address);
}

function pickPrivateByClass(addresses: string[]): string | undefined {
  return addresses.find(ip => ip.startsWith('192.168.'))
    ?? addresses.find(ip => ip.startsWith('10.'))
    ?? addresses.find(ip => /^172\.(1[6-9]|2\d|3[01])\./.test(ip));
}

export function detectTailscaleIpv4(ifaces = networkInterfaces()): string | null {
  for (const entries of Object.values(ifaces)) {
    const match = entries?.find(info => info.family === 'IPv4' && !info.internal && isTailscaleIpv4(info.address));
    if (match) return match.address;
  }
  return null;
}

/** TASK-675: 물리 LAN IPv4 우선. 가상 NIC·Tailscale CGNAT·링크로컬은 제외/후순위. */
export function detectLocalLanIpv4(ifaces = networkInterfaces()): string {
  const physicalPrivate: string[] = [];
  const virtualPrivate: string[] = [];
  const other: string[] = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (isLinkLocalIpv4(info.address) || isTailscaleIpv4(info.address)) continue;
      const virtual = isVirtualAdapter(name, info.address, info.mac);
      if (isRfc1918PrivateIpv4(info.address)) {
        (virtual ? virtualPrivate : physicalPrivate).push(info.address);
      } else {
        other.push(info.address);
      }
    }
  }
  return pickPrivateByClass(physicalPrivate)
    ?? pickPrivateByClass(virtualPrivate)
    ?? other[0]
    ?? '127.0.0.1';
}

export function createRemoteHostService(deps: RemoteHostServiceDeps): RemoteHostService {
  const commanderLease = createCommanderLease();
  let store: DeviceStore | undefined;
  let server: RemoteHostServer | undefined;
  let tunnel: CloudflareTunnelManager | undefined;
  let running = false;
  let port: number | null = null;
  let quickTunnelUrl: string | null = null;
  let namedTunnelUrl: string | null = deps.tunnelConfig?.mode === 'named' ? (deps.tunnelConfig.namedTunnelUrl ?? null) : null;
  let lastGistSyncAt: string | null = null;
  let lastError: string | null = null;
  let gistSyncChain: Promise<void> = Promise.resolve();
  let gistRefreshTimer: ReturnType<typeof setInterval> | undefined;
  let hostPublicKey: string | undefined;
  const peerListeners = new Set<(peers: readonly ConnectedPeerInfo[]) => void>();

  // 외부 터널은 cloudflared가 루프백으로 붙는다. 호출부가 `bindHost`로 LAN 공유를 켜지 않았으면
  // Tailscale이 있어도 `0.0.0.0`을 열지 않고, 닿을 수 없는 LAN·Tailscale 주소도 알리지 않는다.
  const tunnelOnly = deps.bindHost === undefined
    && (deps.tunnelConfig?.mode === 'quick' || deps.tunnelConfig?.mode === 'named');

  const resolveLanUrl = (): string | null => {
    if (deps.lanUrl) return deps.lanUrl;
    if (tunnelOnly || !running || port === null) return null;
    return `http://${detectLocalLanIpv4()}:${port}`;
  };

  const resolveTailscaleUrl = (): string | null => {
    const ip = !tunnelOnly && running && port !== null ? detectTailscaleIpv4() : null;
    return ip ? 'http://' + ip + ':' + port : null;
  };

  const getStatus = (): RemoteHostStatus => ({
    running,
    port,
    quickTunnelUrl,
    namedTunnelUrl,
    lanUrl: resolveLanUrl(),
    tailscaleUrl: resolveTailscaleUrl(),
    deviceCount: store?.listDevices().length ?? 0,
    lastGistSyncAt,
    lastError,
  });

  const notify = (): void => {
    if (!deps.onStatusChanged) return;
    try {
      deps.onStatusChanged(getStatus());
    } catch {
      // 상태 구독자 예외가 서비스 수명주기를 중단하지 않게 한다.
    }
  };

  const recordError = (error: unknown): void => {
    lastError = error instanceof Error ? error.message : String(error);
    notify();
  };

  const getHostPublicKey = (): string => {
    if (hostPublicKey === undefined) {
      hostPublicKey = generateKeyPairSync('ed25519').publicKey
        .export({ type: 'spki', format: 'der' })
        .toString('base64');
    }
    return hostPublicKey;
  };

  const syncGist = (quickUrl: string): Promise<void> => {
    const config = deps.gistConfig;
    if (!config) return Promise.resolve();
    const run = async (): Promise<void> => {
      try {
        const now = new Date();
        const payload: GistEndpointPlaintext = {
          quickTunnelUrl: quickUrl,
          namedTunnelUrl,
          lanUrl: deps.lanUrl ?? null,
          lanCertSha256: null,
          hostPublicKeyEd25519: getHostPublicKey(),
          issuedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + GIST_PAYLOAD_TTL_MS).toISOString(),
        };
        const envelope = encryptGistEndpointPayload(config.encKey32, {
          hostId: deriveGistHostId(deps.hostId),
          updatedAt: now.toISOString(),
          payload,
        });
        const update = (token: string | undefined): Promise<void> => new GistDirectory({
          token,
          apiBaseUrl: config.apiBaseUrl,
        }).updateSecretGist(config.gistId, envelope);
        const freshToken = async (): Promise<string | undefined> => {
          try {
            return await config.resolveToken?.();
          } catch {
            return undefined;
          }
        };
        const resolved = await freshToken();
        const token = resolved ?? config.token;
        try {
          await update(token);
        } catch (error) {
          if (!config.resolveToken) throw error;
          const retryToken = (await freshToken()) ?? config.token;
          if (retryToken === token && resolved !== undefined) throw error;
          await update(retryToken);
        }
        lastGistSyncAt = new Date().toISOString();
        if (lastError === 'remote-host-gist-sync-failed') lastError = null;
      } catch {
        lastError = 'remote-host-gist-sync-failed';
      }
      notify();
    };
    gistSyncChain = gistSyncChain.then(run);
    return gistSyncChain;
  };

  const buildExchangePairing = (activeStore: DeviceStore) => async (input: {
    readonly body: unknown;
  }): Promise<PairingExchangeResult | null> => {
    if (!isRecord(input.body)) return null;
    const { pairSessionId, pairCode, deviceName, platform, clientId } = input.body;
    // DEC-610: totpCode는 생략·빈 문자열 허용(`requirePairingTotp`일 때만 DeviceStore가 검증한다).
    const rawTotp = input.body.totpCode;
    if (
      typeof pairSessionId !== 'string' || typeof pairCode !== 'string'
      || (rawTotp !== undefined && rawTotp !== null && typeof rawTotp !== 'string')
      || typeof deviceName !== 'string' || typeof platform !== 'string'
    ) {
      return null;
    }
    const totpCode = typeof rawTotp === 'string' ? rawTotp : '';
    const result = await activeStore.exchangePairing({
      pairSessionId, pairCode, totpCode, deviceName, platform,
      clientId: typeof clientId === 'string' ? clientId : undefined,
    });
    if (!result.ok) return null;
    if (result.replacedExisting && result.replacedDeviceId && store === activeStore) {
      server?.disconnectDevice(result.replacedDeviceId);
    }
    const gistConfig = deps.gistConfig;
    return {
      deviceId: result.deviceId,
      deviceSecret: result.deviceSecret,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      accessExpiresAt: result.accessExpiresAt,
      refreshExpiresAt: result.refreshExpiresAt,
      replacedExisting: result.replacedExisting,
      trustTier: activeStore.getDeviceTrustTier(result.deviceId) ?? 'standard',
      // DEC-610: 초경량 v:2 QR에서 뺀 호스트 메타·자동 재연결 정보를 교환 응답으로 내려준다(하위 호환 가산).
      hostId: deps.hostId,
      gistHostId: deriveGistHostId(deps.hostId),
      gistId: gistConfig?.gistId ?? null,
      gistEncKey: gistConfig ? Buffer.from(gistConfig.encKey32).toString('base64') : null,
      endpoints: {
        lanUrl: resolveLanUrl(),
        tailscaleUrl: resolveTailscaleUrl(),
        namedTunnelUrl,
        quickTunnelUrl,
      },
    };
  };

  const buildRefreshAccessToken = (activeStore: DeviceStore) => (input: {
    readonly body: unknown;
    readonly deviceId: string;
  }): TokenRefreshResult | null => {
    if (!isRecord(input.body) || typeof input.body.refreshToken !== 'string') return null;
    const result = activeStore.refreshAccessToken(input.deviceId, input.body.refreshToken);
    if (!result.ok) return null;
    return {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      accessExpiresAt: result.accessExpiresAt,
      refreshExpiresAt: result.refreshExpiresAt,
    };
  };

  const start = async (): Promise<RemoteHostStatus> => {
    if (running) return getStatus();
    const activeStore = new DeviceStore({
      verifyTotp: deps.verifyTotp,
      requirePairingTotp: deps.requirePairingTotp === true,
      persistence: deps.devicePersistence,
    });
    store = activeStore;
    const activeServer = createRemoteHostServer({
      hostId: deps.hostId,
      getPreviewRoot: deps.getPreviewRoot,
      resolveClientApk: deps.resolveClientApk,
      version: deps.version,
      hostVersion: deps.hostVersion,
      resolveDeviceSecret: (deviceId) => activeStore.getDeviceSecret(deviceId),
      commanderLease,
      resolveDeviceName: (deviceId) => activeStore.listDevices().find(device => device.deviceId === deviceId)?.deviceName,
      resolveDeviceTrustTier: (deviceId) => activeStore.getDeviceTrustTier(deviceId),
      resolvePairingSecret: (id) => activeStore.getPairingSecret(id),
      discardPairingSession: (id) => activeStore.discardPairingSession(id),
      resolveApprovalRequiresTotp: deps.resolveApprovalRequiresTotp,
      exchangePairing: buildExchangePairing(activeStore),
      refreshAccessToken: buildRefreshAccessToken(activeStore),
      verifyAccessToken: (token, deviceId) => activeStore.verifyAccessToken(deviceId, token),
      verifyTotp: deps.verifyTotp,
      invoke: deps.invoke,
      send: deps.send,
      isEstop: deps.isEstop,
      runVoiceBrainstormCompletion: deps.runVoiceBrainstormCompletion,
      bindHost: tunnelOnly
        ? '127.0.0.1'
        : deps.bindHost ?? ((deps.tunnelConfig?.mode === 'none' || detectTailscaleIpv4()) ? '0.0.0.0' : undefined),
      port: deps.port,
    });
    server = activeServer;
    // 서버와 레지스트리는 수명이 같아 별도 구독 해제가 필요 없다.
    activeServer.getPeerRegistry().onChange((peers) => {
      for (const listener of peerListeners) {
        try {
          listener(peers);
        } catch {
          // 구독자 예외가 피어 연결 정리를 중단하지 않게 한다.
        }
      }
    });

    let address: { host: string; port: number };
    try {
      address = await activeServer.start();
    } catch (error) {
      server = undefined;
      store = undefined;
      recordError(error);
      throw error;
    }
    port = address.port;
    running = true;
    notify();

    const tunnelConfig = deps.tunnelConfig;
    if (tunnelConfig && tunnelConfig.mode !== 'none') {
      try {
        if (tunnelConfig.mode === 'named' && !(tunnelConfig.namedTunnelToken ?? '').trim()) {
          throw new Error('Named 터널 토큰 누락');
        }
        const manager = new CloudflareTunnelManager({
          cloudflaredPath: tunnelConfig.cloudflaredPath ?? 'cloudflared',
          spawnProcess: tunnelConfig.spawnProcess,
          onUrlChanged: (url) => {
            quickTunnelUrl = url;
            notify();
            void syncGist(url);
            if (deps.gistConfig && gistRefreshTimer === undefined) {
              gistRefreshTimer = setInterval(() => {
                if (running && quickTunnelUrl) void syncGist(quickTunnelUrl);
              }, deps.gistConfig.refreshIntervalMs ?? GIST_REFRESH_INTERVAL_MS);
              gistRefreshTimer.unref?.();
            }
          },
          onError: (error) => {
            lastError = error.message;
            notify();
          },
        });
        tunnel = manager;
        if (tunnelConfig.mode === 'quick') {
          manager.start({ mode: 'quick', localPort: address.port });
        } else {
          manager.start({ mode: 'named', token: tunnelConfig.namedTunnelToken ?? '' });
        }
      } catch (error) {
        tunnel?.stop();
        tunnel = undefined;
        recordError(error);
        running = false;
        port = null;
        await activeServer.close();
        server = undefined;
        throw error;
      }
    }
    return getStatus();
  };

  const stop = async (): Promise<void> => {
    clearInterval(gistRefreshTimer);
    gistRefreshTimer = undefined;
    const activeTunnel = tunnel;
    tunnel = undefined;
    if (activeTunnel) activeTunnel.stop();
    const activeServer = server;
    server = undefined;
    commanderLease.reclaimByHost();
    if (activeServer) await activeServer.close();
    running = false;
    port = null;
    notify();
  };

  const beginPairing = (options?: RemoteHostBeginPairingOptions): RemoteHostPairingOffer => {
    if (!store) throw new Error('원격 호스트가 시작되지 않았습니다');
    const session = store.createPairingSession({ defaultTrustTier: options?.defaultTrustTier });
    // DEC-610: 초경량 v:2 — 비어 있는 URL 키는 생략하고 hostId·gist*·endpoints는 교환 응답으로 넘긴다.
    const qrPayload = JSON.stringify({
      v: 2,
      s: session.pairSessionId,
      c: session.pairCode,
      k: session.pairSecret,
      ...(options?.usbUrl ? { u: options.usbUrl } : {}),
      ...(resolveLanUrl() ? { l: resolveLanUrl() } : {}),
      ...(resolveTailscaleUrl() ? { t: resolveTailscaleUrl() } : {}),
      ...(namedTunnelUrl ? { n: namedTunnelUrl } : {}),
      ...(quickTunnelUrl ? { q: quickTunnelUrl } : {}),
    });
    return {
      qrPayload,
      pairSessionId: session.pairSessionId,
      pairCode: session.pairCode,
      expiresAt: session.expiresAt,
    };
  };

  const listDevices = (): ReturnType<DeviceStore['listDevices']> => store?.listDevices() ?? [];

  const revokeDevice = (deviceId: string): void => {
    store?.revokeDevice(deviceId);
    commanderLease.release(deviceId);
    server?.disconnectDevice(deviceId);
    notify();
  };

  const setDeviceTrustTier = (deviceId: string, trustTier: DeviceTrustTier): DeviceInfo | undefined => {
    const updated = store?.setDeviceTrustTier(deviceId, trustTier);
    if (updated) {
      if (trustTier === 'readonly') commanderLease.release(deviceId);
      notify();
    }
    return updated;
  };

  const publishEvent = (channel: string, payload: unknown): RemoteEventRecord | null =>
    server?.publishEvent(channel, payload) ?? null;

  const listPeers = (): readonly ConnectedPeerInfo[] => server?.getPeerRegistry().listPeers() ?? [];

  const onPeersChanged: RemoteHostService['onPeersChanged'] = (listener) => {
    peerListeners.add(listener);
    return () => { peerListeners.delete(listener); };
  };

  const dispatchPeerAction: RemoteHostService['dispatchPeerAction'] = async (input) => (
    server?.getPeerRegistry().dispatchAction(input) ?? {
      ok: false,
      decision: 'deny',
      riskTier: classifyPeerActionRisk(input.action, input.payload),
      code: 'PEER_DISCONNECTED',
    }
  );

  const issueApkDownloadUrlForPeer: RemoteHostService['issueApkDownloadUrlForPeer'] = async (deviceId, target) => {
    const activeServer = server;
    const baseUrl = resolveLanUrl() ?? namedTunnelUrl ?? quickTunnelUrl;
    if (!running || !activeServer || !baseUrl) return null;
    const grant = await activeServer.issueClientUpdateTicket(deviceId, target);
    if (!grant) return null;
    return {
      downloadUrl: new URL(grant.urlPath, baseUrl).toString(),
      expectedSha256: grant.sha256,
      filename: grant.filename,
      version: grant.version,
    };
  };

  return {
    commanderLease,
    start,
    stop,
    beginPairing,
    listDevices,
    revokeDevice,
    setDeviceTrustTier,
    publishEvent,
    getStatus,
    listPeers,
    onPeersChanged,
    dispatchPeerAction,
    issueApkDownloadUrlForPeer,
  };
}
