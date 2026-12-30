import {
  evaluatePeerActionPolicy,
  normalizePeerAllowLevel,
  type PeerActionKind,
  type PeerAllowLevel,
  type PeerPolicyResult,
  type PeerRiskTier,
} from './peer-policy.js';

export interface AdbDeviceInfo {
  readonly serial: string;
  readonly state: string;
  readonly model?: string;
  readonly device?: string;
  readonly transportId?: string;
}

export interface PeerHello {
  readonly hostname: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly allowLevel: PeerAllowLevel;
  readonly adbAvailable: boolean;
  readonly adbDevices: readonly AdbDeviceInfo[];
}

export interface ConnectedPeerInfo extends PeerHello {
  readonly deviceId: string;
  readonly lastSeenAt: number;
}

export interface PeerActionRequestFrame {
  readonly type: 'peer-action-request';
  readonly requestId: string;
  readonly action: PeerActionKind | string;
  readonly riskTier: PeerRiskTier;
  readonly payload?: unknown;
  readonly approved: boolean;
}

export interface PeerActionCancelFrame {
  readonly type: 'peer-action-cancel';
  readonly requestId: string;
}

export interface PeerActionResultFrame {
  readonly type: 'peer-action-result';
  readonly requestId: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly code?: string;
  readonly reason?: string;
}

type DispatchFailureCode = 'PEER_DISCONNECTED' | 'PEER_SEND_FAILED' | 'PEER_VERSION_MISMATCH' | 'PEER_ESTOP';
type SendFrame = (frame: PeerActionRequestFrame | PeerActionCancelFrame) => DispatchFailureCode | void;

interface DispatchActionInput {
  readonly deviceId: string;
  readonly action: PeerActionKind | string;
  readonly payload?: unknown;
  readonly projectPermissionMode: string;
  readonly estopActive: boolean;
  readonly approved?: boolean;
  readonly timeoutMs?: number;
}

type DispatchResult = Omit<PeerActionResultFrame, 'type' | 'requestId'> & {
  readonly decision: PeerPolicyResult['decision'];
  readonly riskTier: PeerRiskTier;
};

export interface PeerAgentRegistry {
  upsertPeer(deviceId: string, hello: PeerHello, sendFrame: SendFrame): void;
  removePeer(deviceId: string): void;
  listPeers(): readonly ConnectedPeerInfo[];
  onChange(listener: (peers: readonly ConnectedPeerInfo[]) => void): () => void;
  dispatchAction(input: DispatchActionInput): Promise<DispatchResult>;
  handleActionResult(deviceId: string, frame: PeerActionResultFrame): boolean;
  cancelAllPending(reason: string): void;
}

interface PendingAction {
  readonly deviceId: string;
  readonly sendFrame: SendFrame;
  readonly finish: (result: Omit<PeerActionResultFrame, 'type' | 'requestId'>) => void;
}

function objectRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : undefined;
}

function boundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
}

export function parsePeerHello(value: unknown): PeerHello | undefined {
  const entry = objectRecord(value);
  if (!entry) return undefined;
  const { hostname, platform, appVersion, allowLevel, adbAvailable, adbDevices } = entry;
  if (!boundedString(hostname) || !boundedString(platform) || !boundedString(appVersion)
    || typeof adbAvailable !== 'boolean' || !Array.isArray(adbDevices) || adbDevices.length > 128) return undefined;
  const devices: AdbDeviceInfo[] = [];
  for (const value of adbDevices) {
    const device = objectRecord(value);
    if (!device || !boundedString(device.serial) || !boundedString(device.state)) return undefined;
    devices.push(Object.freeze({
      serial: device.serial,
      state: device.state,
      ...(boundedString(device.model) ? { model: device.model } : {}),
      ...(boundedString(device.device) ? { device: device.device } : {}),
      ...(boundedString(device.transportId) ? { transportId: device.transportId } : {}),
    }));
  }
  return { hostname, platform, appVersion, adbAvailable, adbDevices: Object.freeze(devices), allowLevel: normalizePeerAllowLevel(allowLevel) };
}

export function createPeerAgentRegistry(options: {
  readonly evaluatePolicy?: typeof evaluatePeerActionPolicy;
  readonly timeoutMs?: number;
  readonly nowMs?: () => number;
} = {}): PeerAgentRegistry {
  const evaluatePolicy = options.evaluatePolicy ?? evaluatePeerActionPolicy;
  const nowMs = options.nowMs ?? Date.now;
  const peers = new Map<string, { info: ConnectedPeerInfo; sendFrame: SendFrame }>();
  const pending = new Map<string, PendingAction>();
  const listeners = new Set<(peers: readonly ConnectedPeerInfo[]) => void>();
  const listPeers = () => Array.from(peers.values(), ({ info }) => info);
  const notify = () => {
    const snapshot = Object.freeze(listPeers());
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // 구독자의 오류가 등록이나 연결 정리를 중단하지 않도록 한다.
      }
    }
  };

  return {
    upsertPeer(deviceId, hello, sendFrame) {
      const info = parsePeerHello(hello);
      if (!info) return;
      peers.set(deviceId, { info: Object.freeze({ ...info, deviceId, lastSeenAt: nowMs() }), sendFrame });
      notify();
    },
    removePeer(deviceId) {
      const removed = peers.delete(deviceId);
      for (const request of pending.values()) {
        if (request.deviceId === deviceId) request.finish({ ok: false, code: 'PEER_DISCONNECTED' });
      }
      if (removed) notify();
    },
    listPeers,
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async dispatchAction(input) {
      const peer = peers.get(input.deviceId);
      const { decision, riskTier, reason } = evaluatePolicy({
        ...input,
        clientAllowLevel: peer?.info.allowLevel ?? 'off',
      });
      if (!peer) return { ok: false, decision: 'deny', riskTier, reason, code: 'PEER_DISCONNECTED' };
      if (decision === 'deny' || (decision === 'require-approval' && input.approved !== true)) {
        return { ok: false, decision, riskTier, reason };
      }

      const requestId = globalThis.crypto.randomUUID();
      const configuredTimeout = input.timeoutMs ?? options.timeoutMs ?? 30_000;
      const timeoutMs = Number.isFinite(configuredTimeout) ? Math.min(2_147_483_647, Math.max(1, configuredTimeout)) : 30_000;
      return new Promise<DispatchResult>((resolve) => {
        const finish: PendingAction['finish'] = (result) => {
          if (!pending.delete(requestId)) return;
          clearTimeout(timer);
          resolve({ ...result, decision, riskTier });
        };
        const timer = setTimeout(() => {
          finish({ ok: false, code: 'PEER_TIMEOUT' });
          // 호스트가 포기한 작업이 상대 PC에서 계속 돌지 않게 취소를 알린다.
          try {
            peer.sendFrame({ type: 'peer-action-cancel', requestId });
          } catch {
            // 이미 끊긴 피어에는 보낼 수 없다.
          }
        }, timeoutMs);
        pending.set(requestId, { deviceId: input.deviceId, sendFrame: peer.sendFrame, finish });
        try {
          const failure = peer.sendFrame({
            type: 'peer-action-request', requestId, action: input.action, riskTier,
            payload: input.payload, approved: input.approved === true,
          });
          if (failure) finish({ ok: false, code: failure });
        } catch {
          finish({ ok: false, code: 'PEER_SEND_FAILED' });
        }
      });
    },
    handleActionResult(deviceId, frame) {
      const request = pending.get(frame.requestId);
      if (!request || request.deviceId !== deviceId || typeof frame.ok !== 'boolean') return false;
      request.finish({
        ok: frame.ok,
        ...(frame.result !== undefined ? { result: frame.result } : {}),
        ...(typeof frame.code === 'string' ? { code: frame.code } : {}),
        ...(typeof frame.reason === 'string' ? { reason: frame.reason } : {}),
      });
      return true;
    },
    cancelAllPending(reason) {
      const requests = Array.from(pending);
      for (const [, request] of requests) request.finish({ ok: false, code: 'PEER_CANCELLED', reason });
      for (const [requestId, request] of requests) {
        try {
          request.sendFrame({ type: 'peer-action-cancel', requestId });
        } catch {
          // 이미 종료된 피어에는 취소 프레임을 전송할 수 없다.
        }
      }
    },
  };
}
