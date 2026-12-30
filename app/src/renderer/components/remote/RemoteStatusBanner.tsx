/**
 * AI-Stro Beta 2.0.0 랩탑 `[원격 접속 모드]` 상단 상태 배너 (`DEC-33` 인라인 스타일 0건)
 * 근거: docs/design/v2.0/REMOTE_HOST_PROTOCOL_SPEC.md §5.1
 */
import type { ReactNode } from 'react';
import type { RemoteConnectionState } from '../../remote/remote-bridge';

export interface RemoteStatusBannerProps {
  readonly state: RemoteConnectionState;
  readonly hostLabel?: string;
  readonly estopActive?: boolean;
  readonly estopSlot?: ReactNode;
  readonly onSwitchToLocal: () => void;
  readonly onReconnect?: () => void;
  /** 저장된 페어링이 남아 있으면 true. 배너가 끊김 중에도 재연결 출구를 유지한다. */
  readonly paired?: boolean;
  readonly onEstop?: () => void;
}

export type RemotePcStatusKind = 'online' | 'connecting' | 'reconnecting' | 'pc-offline' | 'device-offline';
export type RemotePcStatusTone = 'online' | 'warn' | 'offline';

export interface RemotePcStatusInfo {
  readonly kind: RemotePcStatusKind;
  readonly tone: RemotePcStatusTone;
  readonly badgeLabel: string;
  readonly bannerText: string | null;
  readonly showBanner: boolean;
}

export function resolveRemotePcStatus(
  state: RemoteConnectionState,
  deviceOnline = true,
): RemotePcStatusInfo {
  if (state.status === 'connected') {
    return {
      kind: 'online',
      tone: 'online',
      badgeLabel: 'PC 온라인',
      bannerText: null,
      showBanner: false,
    };
  }
  if (deviceOnline === false) {
    return {
      kind: 'device-offline',
      tone: 'offline',
      badgeLabel: '기기 오프라인',
      bannerText: '이 기기의 인터넷 연결이 끊겼습니다. 네트워크를 확인해 주세요.',
      showBanner: true,
    };
  }
  if (state.status === 'reconnecting') {
    const attemptSuffix = state.reconnectAttempt > 0 ? ` (${state.reconnectAttempt}회)` : '';
    return {
      kind: 'reconnecting',
      tone: 'warn',
      badgeLabel: state.reconnectAttempt > 0
        ? `PC 오프라인 · 재연결 중 (${state.reconnectAttempt}회)`
        : 'PC 오프라인 · 재연결 중…',
      bannerText: `집 PC가 오프라인이거나 응답이 없습니다. 자동 재연결 중입니다…${attemptSuffix}`,
      showBanner: true,
    };
  }
  if (state.status === 'connecting') {
    return {
      kind: 'connecting',
      tone: 'warn',
      badgeLabel: 'PC 연결 중…',
      bannerText: null,
      showBanner: false,
    };
  }
  return {
    kind: 'pc-offline',
    tone: 'offline',
    badgeLabel: 'PC 오프라인',
    bannerText: '집 PC가 오프라인입니다. PC에서 AI-Stro가 실행 중인지 확인한 뒤 다시 연결해 주세요.',
    showBanner: true,
  };
}

export function formatRemoteStatusLabel(state: RemoteConnectionState): string {
  if (state.status === 'connected' && state.endpoint) {
    const ms = Math.max(0, Math.round(state.endpoint.latencyMs));
    if (state.endpoint.mode === 'lan') {
      return `LAN 직결 (${ms}ms)`;
    }
    if (state.endpoint.mode === 'tailscale') {
      return `Tailscale VPN (${ms}ms)`;
    }
    return `Cloudflare 터널 (${ms}ms)`;
  }
  if (state.status === 'reconnecting' || state.status === 'connecting') {
    return state.reconnectAttempt > 0 ? `재연결 중… (${state.reconnectAttempt}회)` : '재연결 중…';
  }
  return '원격 연결 끊김';
}

function statusClassName(state: RemoteConnectionState): string {
  if (state.status === 'connected' && state.endpoint?.mode === 'lan') {
    return 'remote-status-badge is-lan';
  }
  if (state.status === 'connected') {
    return 'remote-status-badge is-tunnel';
  }
  if (state.status === 'reconnecting' || state.status === 'connecting') {
    return 'remote-status-badge is-reconnecting';
  }
  return 'remote-status-badge is-disconnected';
}

export function RemoteStatusBanner({
  state,
  hostLabel,
  estopActive = false,
  estopSlot,
  onSwitchToLocal,
  onReconnect,
  paired = false,
  onEstop,
}: RemoteStatusBannerProps) {
  const statusLabel = formatRemoteStatusLabel(state);

  return (
    <div className="remote-status-banner" role="status" aria-live="polite" aria-label="원격 접속 상태" data-paired={paired ? 'true' : undefined}>
      <div className="remote-status-info">
        <span className={statusClassName(state)}>{statusLabel}</span>
        {hostLabel && <span className="remote-status-host">{hostLabel}</span>}
        {state.lastError && state.status !== 'connected' && (
          <span className="remote-status-error">{state.lastError}</span>
        )}
      </div>

      <div className="remote-status-controls">
        <button
          type="button"
          className="remote-status-local-btn"
          onClick={onSwitchToLocal}
        >
          로컬 모드로 전환
        </button>
        {state.status !== 'connected' && onReconnect && (
          <button
            type="button"
            className="remote-status-local-btn remote-status-reconnect-btn"
            data-testid="remote-status-reconnect"
            onClick={onReconnect}
          >
            재연결 시도
          </button>
        )}

        <div className="remote-status-estop-slot">
          {estopSlot ?? (
            <button
              type="button"
              className={estopActive ? 'remote-status-estop-btn is-active' : 'remote-status-estop-btn'}
              onClick={onEstop}
              disabled={!onEstop}
              aria-pressed={estopActive}
            >
              {estopActive ? 'E-STOP 발동됨' : 'E-STOP'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
