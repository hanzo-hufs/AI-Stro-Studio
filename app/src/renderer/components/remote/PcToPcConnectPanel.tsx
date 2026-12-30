/**
 * TASK-676 (DEC-653 · Q-448: 3안): PC ↔ PC 원격 연결 독립 패널.
 * - RemoteConnectModal의 parsePairingQrPayload · validateManualHostUrl · formatRemoteConnectError 재사용(Ponytail YAGNI)
 * - DEC-33 준수: 인라인 style= 0건, 하드코딩 HEX 0건(v244-pc-connect.css 토큰 변수만 사용)
 */
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import type { PeerAdbDeviceDto, PeerAgentAllowLevel } from '../../../../contracts/ipc-channels';
import { getIpc } from '../../data/bridge';
import {
  formatVersionTag,
  getPcVersionGateUiState,
  notifyLocalPeerConfigChanged,
  PEER_ALLOW_LEVEL_OPTIONS,
  subscribePcVersionGateUiState,
  type PcVersionGateUiState,
} from '../../logic/peer-client-helpers';
import type { RemoteConnectionState } from '../../remote/remote-bridge';
import {
  formatRemoteConnectError,
  parsePairingQrPayload,
  validateManualHostUrl,
  type ParsedPairingQrPayload,
  type RemotePairingSubmitPayload,
} from './RemoteConnectModal';
import { formatRemoteStatusLabel } from './RemoteStatusBanner';
import '../../styles/v244-pc-connect.css';

export interface PcToPcConnectPanelProps {
  readonly connectionState?: RemoteConnectionState;
  readonly hostLabel?: string | null;
  readonly remoteProjectCount?: number;
  readonly initialDeviceName?: string;
  readonly submitting?: boolean;
  readonly errorMessage?: string | null;
  readonly onConnect?: (payload: RemotePairingSubmitPayload) => void | Promise<void>;
  readonly onDisconnect?: () => void;
  /** 저장된 페어링이 남아 있으면 true. 끊겨도 새 연결 코드를 요구하지 않는다. */
  readonly paired?: boolean;
  readonly onReconnect?: () => void | Promise<void>;
  readonly onOpenHostSettings?: () => void;
  readonly versionGateState?: PcVersionGateUiState | null;
  readonly onInstallWindowsUpdate?: () => void | Promise<void>;
  readonly onRecheckVersion?: () => void | Promise<void>;
}

const DEFAULT_DISCONNECTED_STATE: RemoteConnectionState = {
  status: 'disconnected',
  endpoint: null,
  reconnectAttempt: 0,
  lastSeq: 0,
  lastError: null,
};

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const MAX_DEVICE_NAME_LENGTH = 48;

function sanitizeDeviceName(raw: string): string | null {
  if (CONTROL_CHARS.test(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DEVICE_NAME_LENGTH) return null;
  return trimmed;
}

function sanitizeSixDigitOtp(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

function sanitizePairCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 6);
}

function summarizeEndpoints(parsed: ParsedPairingQrPayload): string {
  const routes: string[] = [];
  if (parsed.lanUrl) routes.push('집 Wi-Fi(LAN)');
  if (parsed.tailscaleUrl) routes.push('Tailscale VPN');
  if (parsed.namedTunnelUrl || parsed.quickTunnelUrl || parsed.gistId) routes.push('외부 터널');
  return routes.length > 0 ? routes.join(' · ') : '원격 호스트';
}

function connectionBadgeInfo(state: RemoteConnectionState, paired: boolean): {
  readonly toneClass: string;
  readonly label: string;
} {
  if (state.status === 'connected') {
    return { toneClass: 'tone-done', label: `연결됨 · ${formatRemoteStatusLabel(state)}` };
  }
  if (state.status === 'connecting' || state.status === 'reconnecting') {
    return { toneClass: 'tone-warn', label: `연결 중 · ${formatRemoteStatusLabel(state)}` };
  }
  if (paired) {
    return { toneClass: 'tone-warn', label: '페어링 유지됨 · 연결 끊김' };
  }
  return { toneClass: 'tone-muted', label: '로컬 모드 (미연결)' };
}

export function PcToPcConnectPanel({
  connectionState = DEFAULT_DISCONNECTED_STATE,
  hostLabel = null,
  remoteProjectCount = 0,
  initialDeviceName = '내 보조 PC',
  submitting = false,
  errorMessage = null,
  onConnect,
  onDisconnect,
  paired = false,
  onReconnect,
  onOpenHostSettings,
  versionGateState,
  onInstallWindowsUpdate,
  onRecheckVersion,
}: PcToPcConnectPanelProps) {
  const uid = useId();
  const [deviceName, setDeviceName] = useState(initialDeviceName);
  const [codeText, setCodeText] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [manualHostUrl, setManualHostUrl] = useState('');
  const [manualPairCode, setManualPairCode] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [attemptedUrls, setAttemptedUrls] = useState<readonly (string | undefined)[]>([]);

  // TASK-690: 로컬 PC 피어 허용 단계 및 USB Android 기기 목록
  const [peerAllowLevel, setPeerAllowLevel] = useState<PeerAgentAllowLevel>('off');
  const [peerAdbAvailable, setPeerAdbAvailable] = useState<boolean>(false);
  const [peerAdbDevices, setPeerAdbDevices] = useState<readonly PeerAdbDeviceDto[]>([]);
  const [peerHostname, setPeerHostname] = useState<string>('');
  const [peerBusy, setPeerBusy] = useState<boolean>(false);
  const [peerMessage, setPeerMessage] = useState<string>('');
  const [peerError, setPeerError] = useState<string>('');
  const [sharedVersionGate, setSharedVersionGate] = useState<PcVersionGateUiState | null>(() => getPcVersionGateUiState());

  useEffect(() => subscribePcVersionGateUiState(setSharedVersionGate), []);

  const refreshLocalPeerStatus = useCallback(async (notifyAfter = false) => {
    const ipc = getIpc();
    if (!ipc) return;
    setPeerBusy(true);
    setPeerError('');
    try {
      const status = await ipc.invoke('peer-agent:local-status', {});
      setPeerAllowLevel(status.allowLevel);
      setPeerAdbAvailable(status.adbAvailable);
      setPeerAdbDevices(status.adbDevices);
      setPeerHostname(status.hostname);
      if (notifyAfter) {
        notifyLocalPeerConfigChanged();
        setPeerMessage(`USB Android 기기 ${status.adbDevices.length}대를 확인했습니다.`);
      }
    } catch {
      if (notifyAfter) setPeerError('로컬 USB 기기 상태를 불러오지 못했습니다.');
    } finally {
      setPeerBusy(false);
    }
  }, []);

  useEffect(() => {
    void refreshLocalPeerStatus(false);
  }, [refreshLocalPeerStatus]);

  const handleChangePeerAllowLevel = async (nextLevel: PeerAgentAllowLevel) => {
    const ipc = getIpc();
    setPeerMessage('');
    setPeerError('');
    if (!ipc) {
      setPeerAllowLevel(nextLevel);
      setPeerMessage('데모 모드에서는 앱 실행 시에만 허용 단계가 저장됩니다.');
      return;
    }
    setPeerBusy(true);
    try {
      const result = await ipc.invoke('peer-agent:local-config', { allowLevel: nextLevel });
      setPeerAllowLevel(result.allowLevel);
      if (result.ok) {
        notifyLocalPeerConfigChanged();
        setPeerMessage('원격 제어 허용 단계를 저장했습니다.');
      } else {
        setPeerError(result.error ?? '원격 제어 허용 단계를 저장하지 못했습니다.');
      }
    } catch {
      setPeerError('원격 제어 허용 단계를 저장하지 못했습니다.');
    } finally {
      setPeerBusy(false);
    }
  };

  const effectiveVersionGate = versionGateState !== undefined ? versionGateState : sharedVersionGate;
  const triggerInstallUpdate = onInstallWindowsUpdate ?? effectiveVersionGate?.onInstallUpdate;
  const triggerRecheckVersion = onRecheckVersion ?? effectiveVersionGate?.onRecheck;

  const trimmedCode = codeText.trim();
  const parsedCode = useMemo(
    () => (trimmedCode === '' ? null : parsePairingQrPayload(trimmedCode)),
    [trimmedCode],
  );
  const hasInvalidCode = trimmedCode !== '' && parsedCode === null;

  const badge = connectionBadgeInfo(connectionState, paired);
  const isConnected = connectionState.status === 'connected';
  const isConnecting = connectionState.status === 'connecting' || connectionState.status === 'reconnecting';
  const visibleError = errorMessage
    ? formatRemoteConnectError(errorMessage, attemptedUrls)
    : localError;

  const handleQuickConnect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLocalError(null);

    const validName = sanitizeDeviceName(deviceName);
    if (!validName) {
      setLocalError('내 PC 이름을 1~48자 이내로 입력해 주세요.');
      return;
    }

    const parsed = parsePairingQrPayload(codeText);
    if (!parsed) {
      setLocalError('올바른 PC 연결 코드가 아닙니다. 호스트 PC에서 [PC 연결 코드 복사 (노트북용)] 버튼으로 다시 복사해 주세요.');
      return;
    }

    if (totpCode !== '' && !/^\d{6}$/.test(totpCode)) {
      setLocalError('Google OTP를 입력할 때는 6자리 숫자를 정확히 입력해 주세요.');
      return;
    }

    setAttemptedUrls([
      parsed.usbUrl,
      parsed.lanUrl,
      parsed.tailscaleUrl,
      parsed.namedTunnelUrl,
      parsed.quickTunnelUrl,
    ]);
    void onConnect?.({
      mode: 'qr',
      deviceName: validName,
      totpCode,
      qrPayload: parsed,
    });
  };

  const handleManualConnect = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLocalError(null);

    const validName = sanitizeDeviceName(deviceName);
    if (!validName) {
      setLocalError('내 PC 이름을 1~48자 이내로 입력해 주세요.');
      return;
    }

    const trimmedHost = manualHostUrl.trim();
    if (!validateManualHostUrl(trimmedHost)) {
      setLocalError('호스트 주소 형식이 올바르지 않습니다. 같은 Wi-Fi 주소(http://192.168.0.x:48712) 또는 https:// 주소를 입력해 주세요.');
      return;
    }

    if (manualPairCode.length !== 6) {
      setLocalError('6자리 페어링 코드를 정확히 입력해 주세요.');
      return;
    }

    if (totpCode !== '' && !/^\d{6}$/.test(totpCode)) {
      setLocalError('Google OTP를 입력할 때는 6자리 숫자를 정확히 입력해 주세요.');
      return;
    }

    setAttemptedUrls([trimmedHost]);
    void onConnect?.({
      mode: 'manual',
      deviceName: validName,
      totpCode,
      hostUrl: trimmedHost,
      pairCode: manualPairCode,
    });
  };

  return (
    <div className="pc-connect-panel" data-testid="pc-to-pc-connect-panel">
      {/* 1. 현재 연결 상태 카드 */}
      <section className="card pc-connect-status-card" aria-label="현재 PC 원격 연결 상태">
        <div className="ins-head">
          <span>다른 PC 연결 (PC ↔ PC)</span>
          <span className={`pill ${badge.toneClass}`} role="status" data-testid="pc-connect-status-badge">
            {badge.label}
          </span>
        </div>

        {isConnected ? (
          <div className="pc-connect-status-body">
            <div className="pc-connect-status-meta">
              <div className="pc-connect-meta-row">
                <span className="small muted">연결된 호스트</span>
                <strong>{hostLabel || '집 메인 PC'}</strong>
              </div>
              <div className="pc-connect-meta-row">
                <span className="small muted">불러온 원격 프로젝트</span>
                <strong data-testid="pc-connect-project-count">{remoteProjectCount}개</strong>
              </div>
            </div>
            {effectiveVersionGate?.active && !effectiveVersionGate.gate.allowed && (
              <div className="pc-version-gate-inline" role="alert" data-testid="pc-connect-version-mismatch">
                {effectiveVersionGate.gate.status === 'host-newer' ? (
                  <>
                    <p className="small">
                      <strong>버전 불일치:</strong> 메인 PC({formatVersionTag(effectiveVersionGate.hostVersion)})와 버전이 다릅니다(현재 {formatVersionTag(effectiveVersionGate.localVersion)}). 버전이 일치할 때만 원격 제어할 수 있습니다.
                    </p>
                    <div className="pc-connect-status-actions">
                      {effectiveVersionGate.gate.canOneClickUpdate && triggerInstallUpdate ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-accent"
                          disabled={effectiveVersionGate.updateBusy}
                          onClick={() => void triggerInstallUpdate()}
                        >
                          {effectiveVersionGate.updateBusy
                            ? '업데이트 내려받는 중…'
                            : `메인 PC에서 ${formatVersionTag(effectiveVersionGate.hostVersion)} 내려받아 업데이트`}
                        </button>
                      ) : (
                        <span className="small muted">메인 PC에 Windows 설치 파일이 아직 준비되지 않았습니다.</span>
                      )}
                      {triggerRecheckVersion && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={effectiveVersionGate.checking || effectiveVersionGate.updateBusy}
                          onClick={() => void triggerRecheckVersion()}
                        >
                          다시 확인
                        </button>
                      )}
                    </div>
                  </>
                ) : effectiveVersionGate.gate.status === 'host-older' ? (
                  <>
                    <p className="small">
                      <strong>버전 불일치:</strong> 메인 PC({formatVersionTag(effectiveVersionGate.hostVersion)})가 현재 PC({formatVersionTag(effectiveVersionGate.localVersion)})보다 구버전입니다. 메인 PC를 먼저 최신 버전으로 업데이트해 주세요.
                    </p>
                    {triggerRecheckVersion && (
                      <div className="pc-connect-status-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={effectiveVersionGate.checking}
                          onClick={() => void triggerRecheckVersion()}
                        >
                          다시 확인
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="small muted">
                    {effectiveVersionGate.checkError ?? '메인 PC 버전 일치 여부를 확인하는 중입니다…'}
                  </p>
                )}
                {effectiveVersionGate.updateMessage && (
                  <p className="small" role="status">{effectiveVersionGate.updateMessage}</p>
                )}
                {effectiveVersionGate.updateError && (
                  <p className="small pc-connect-inline-error" role="alert">{effectiveVersionGate.updateError}</p>
                )}
              </div>
            )}
            <div className="pc-connect-status-actions">
              <button
                type="button"
                className="btn btn-sm pc-connect-disconnect-btn"
                onClick={() => onDisconnect?.()}
                disabled={!onDisconnect}
              >
                연결 해제 · 로컬 모드로 전환
              </button>
            </div>
          </div>
        ) : isConnecting ? (
          <div className="pc-connect-status-body">
            <p className="small secondary">
              {hostLabel ? `${hostLabel}에 연결을 시도하는 중입니다…` : '호스트 PC에 연결을 시도하는 중입니다…'}
            </p>
            {connectionState.lastError && (
              <p className="small pc-connect-inline-error" role="status">
                {connectionState.lastError}
              </p>
            )}
            <div className="pc-connect-status-actions">
              {onReconnect && (
                <button
                  type="button"
                  className="btn btn-sm btn-accent"
                  data-testid="pc-connect-reconnect-btn"
                  onClick={() => void onReconnect()}
                >
                  지금 재연결 시도
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm pc-connect-disconnect-btn"
                onClick={() => onDisconnect?.()}
                disabled={!onDisconnect}
              >
                연결 해제 · 로컬 모드로 전환
              </button>
            </div>
          </div>
        ) : paired ? (
          <div className="pc-connect-status-body">
            <div className="pc-connect-status-meta">
              <div className="pc-connect-meta-row">
                <span className="small muted">연결된 호스트</span>
                <strong>{hostLabel || '집 메인 PC'}</strong>
              </div>
            </div>
            {connectionState.lastError && (
              <p className="small pc-connect-inline-error" role="status">
                {connectionState.lastError}
              </p>
            )}
            <div className="pc-connect-status-actions">
              <button
                type="button"
                className="btn btn-sm btn-accent"
                data-testid="pc-connect-reconnect-btn"
                onClick={() => void onReconnect?.()}
              >
                지금 재연결 시도
              </button>
              <button
                type="button"
                className="btn btn-sm pc-connect-disconnect-btn"
                onClick={() => onDisconnect?.()}
                disabled={!onDisconnect}
              >
                연결 해제 · 로컬 모드로 전환
              </button>
            </div>
          </div>
        ) : (
          <p className="small secondary">
            현재 로컬 모드입니다. 노트북이나 보조 PC에서 집 메인 PC의 AI-Stro에 바로 접속해 프로젝트를 원격 제어할 수 있습니다.
          </p>
        )}
      </section>

      {/* 2. 1단계 빠른 연결 카드 (기본 열림) */}
      <section className="card pc-connect-quick-card" aria-label="1단계 빠른 연결">
        <div className="ins-head">
          <span>1단계 빠른 연결</span>
          <span className="pill tone-accent">권장</span>
        </div>

        <p className="pc-connect-steps-guide" data-testid="pc-connect-steps-guide">
          ① 호스트 PC의 <strong>원격 호스트 · 모바일</strong>에서 <strong>[PC 연결 코드 복사]</strong> 클릭 → ② 아래 칸에 붙여넣기 → ③ <strong>[바로 연결]</strong>
        </p>

        <form className="pc-connect-form" onSubmit={handleQuickConnect} noValidate>
          <div className="pc-connect-field">
            <label htmlFor={`${uid}-device-name`} className="pc-connect-label">
              내 PC 이름
            </label>
            <input
              id={`${uid}-device-name`}
              type="text"
              className="input pc-connect-input"
              maxLength={MAX_DEVICE_NAME_LENGTH}
              value={deviceName}
              onChange={(event) => {
                setDeviceName(event.target.value);
                setLocalError(null);
              }}
              placeholder="예: 내 보조 PC, 거실 노트북"
              disabled={submitting}
            />
          </div>

          <div className="pc-connect-field">
            <label htmlFor={`${uid}-code`} className="pc-connect-label">
              연결 코드 붙여넣기
            </label>
            <textarea
              id={`${uid}-code`}
              className="pc-connect-textarea"
              rows={4}
              value={codeText}
              onChange={(event) => {
                setCodeText(event.target.value);
                setLocalError(null);
              }}
              placeholder="호스트 PC에서 [PC 연결 코드 복사 (노트북용)]으로 복사한 내용을 여기에 붙여 넣으세요."
              disabled={submitting}
            />
            {parsedCode && (
              <div className="pc-connect-code-hint is-valid" role="status" data-testid="pc-connect-code-valid">
                <span className="pill tone-done">준비 완료</span>
                <span>올바른 PC 연결 코드입니다 ({summarizeEndpoints(parsedCode)}). [바로 연결]을 눌러 접속하세요.</span>
              </div>
            )}
            {hasInvalidCode && (
              <div className="pc-connect-code-hint is-invalid" role="alert" data-testid="pc-connect-code-invalid">
                연결 코드 형식이 깨졌거나 일부가 빠졌습니다. 호스트 PC에서 [PC 연결 코드 복사 (노트북용)]으로 전체 내용을 다시 복사해 주세요.
              </div>
            )}
          </div>

          <div className="pc-connect-field">
            <label htmlFor={`${uid}-totp`} className="pc-connect-label">
              Google OTP 6자리 <span className="pc-connect-optional-tag">(선택 · 호스트에서 OTP를 켠 경우에만 입력)</span>
            </label>
            <input
              id={`${uid}-totp`}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className="input pc-connect-otp-input"
              value={totpCode}
              onChange={(event) => {
                setTotpCode(sanitizeSixDigitOtp(event.target.value));
                setLocalError(null);
              }}
              placeholder="필요할 때만 6자리 입력"
              disabled={submitting}
            />
          </div>

          {visibleError && (
            <div className="pc-connect-error" role="alert" data-testid="pc-connect-error">
              {visibleError}
            </div>
          )}

          <div className="pc-connect-actions">
            <button
              type="submit"
              className="btn btn-accent pc-connect-submit-btn"
              disabled={submitting}
            >
              {submitting ? '연결 중…' : '바로 연결'}
            </button>
          </div>
        </form>
      </section>

      {/* 3. 고급: 주소 · 페어링 코드 직접 입력 (접힘 기본) */}
      <details className="card pc-connect-advanced" data-testid="pc-connect-advanced-details">
        <summary className="pc-connect-advanced-summary">
          고급: 주소 · 페어링 코드 직접 입력
        </summary>
        <p className="small muted pc-connect-advanced-desc">
          연결 코드를 복사할 수 없는 환경에서 호스트 주소와 6자리 페어링 코드를 직접 입력합니다.
        </p>
        <form className="pc-connect-form" onSubmit={handleManualConnect} noValidate>
          <div className="pc-connect-field">
            <label htmlFor={`${uid}-manual-url`} className="pc-connect-label">
              호스트 주소
            </label>
            <input
              id={`${uid}-manual-url`}
              type="url"
              className="input pc-connect-input"
              value={manualHostUrl}
              onChange={(event) => {
                setManualHostUrl(event.target.value);
                setLocalError(null);
              }}
              placeholder="http://192.168.0.x:48712 또는 https://example.trycloudflare.com"
              disabled={submitting}
            />
          </div>
          <div className="pc-connect-field">
            <label htmlFor={`${uid}-manual-code`} className="pc-connect-label">
              6자리 페어링 코드
            </label>
            <input
              id={`${uid}-manual-code`}
              type="text"
              className="input pc-connect-code-input"
              maxLength={6}
              value={manualPairCode}
              onChange={(event) => {
                setManualPairCode(sanitizePairCode(event.target.value));
                setLocalError(null);
              }}
              placeholder="A1B2C3"
              disabled={submitting}
            />
          </div>
          <div className="pc-connect-actions">
            <button
              type="submit"
              className="btn btn-sm"
              disabled={submitting}
            >
              {submitting ? '연결 중…' : '주소 · 코드로 연결'}
            </button>
          </div>
        </form>
      </details>

      {/* 3-B. 원격 제어 허용 (메인 PC → 이 PC) */}
      <section className="card pc-connect-peer-card" aria-label="원격 제어 허용" data-testid="pc-connect-peer-section">
        <div className="ins-head">
          <span>원격 제어 허용 (메인 PC → 이 PC)</span>
          <span className={`pill ${peerAllowLevel === 'off' ? 'tone-muted' : 'tone-done'}`} data-testid="pc-peer-allow-badge">
            {PEER_ALLOW_LEVEL_OPTIONS.find((item) => item.id === peerAllowLevel)?.badge ?? peerAllowLevel}
          </span>
        </div>

        <p className="small secondary">
          메인 PC에서 이 PC에 USB로 연결된 휴대폰/태블릿을 감지하거나 APK를 원격 패치할 수 있도록 허용 범위를 설정합니다. 기본값은 허용 안 함입니다.
        </p>

        <fieldset className="peer-allow-group" aria-label="원격 제어 허용 단계">
          <legend className="pc-connect-label">허용 단계 선택</legend>
          {PEER_ALLOW_LEVEL_OPTIONS.map((option) => (
            <label
              key={option.id}
              className={`peer-allow-option${peerAllowLevel === option.id ? ' is-selected' : ''}`}
            >
              <input
                type="radio"
                name={`${uid}-peer-allow-level`}
                value={option.id}
                checked={peerAllowLevel === option.id}
                disabled={peerBusy}
                onChange={() => void handleChangePeerAllowLevel(option.id)}
              />
              <span className="peer-allow-option-text">
                <strong>{option.label}</strong>
                <span className="small muted">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {peerAllowLevel === 'full-auto' && (
          <p className="small pc-connect-inline-error" role="status">
            APK 패치·파일 전달과 비파괴 셸 명령이 매번 확인 없이 자동 실행됩니다. 대량 삭제·권한 변경·비밀키 접근 등 파괴적 명령 확인과 긴급 정지(E-STOP)는 항상 유지됩니다.
          </p>
        )}

        {peerMessage !== '' && (
          <p className="small muted" role="status" data-testid="pc-peer-status-message">
            {peerMessage}
          </p>
        )}
        {peerError !== '' && (
          <p className="small pc-connect-inline-error" role="alert">
            {peerError}
          </p>
        )}

        <div className="peer-device-box" data-testid="pc-peer-device-list">
          <div className="ins-head">
            <span>
              이 PC에 연결된 USB Android 기기 ({peerAdbDevices.length}대)
              {peerHostname ? ` · ${peerHostname}` : ''}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={peerBusy}
              onClick={() => void refreshLocalPeerStatus(true)}
            >
              {peerBusy ? '감지 중…' : '다시 감지'}
            </button>
          </div>
          {peerAdbDevices.length === 0 ? (
            <p className="small muted">
              {peerAdbAvailable
                ? 'USB로 연결된 Android 기기가 없습니다. USB 디버깅을 켠 뒤 [다시 감지]를 눌러 주세요.'
                : '감지된 USB Android 기기가 없습니다(ADB 미감지 또는 기기 미연결).'}
            </p>
          ) : (
            <ul className="peer-device-list">
              {peerAdbDevices.map((device) => (
                <li key={device.serial} className="peer-device-row">
                  <div className="peer-device-info">
                    <strong>{device.model || device.device || device.serial}</strong>
                    <span className="small muted">{device.serial}</span>
                  </div>
                  <span className={`pill ${device.state === 'device' ? 'tone-done' : 'tone-warn'}`}>
                    {device.state}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* 4. 호스트 설정 바로가기 */}
      <section className="card pc-connect-host-cta" aria-label="원격 호스트 설정 안내">
        <div className="pc-connect-host-cta-row">
          <div className="pc-connect-host-cta-text">
            <strong>이 PC를 반대로 서버(호스트)로 열고 싶으신가요?</strong>
            <span className="small secondary">
              다른 노트북·스마트폰·태블릿에서 이 PC에 접속하려면 원격 호스트를 켜고 연결 코드를 발급하세요.
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onOpenHostSettings?.()}
            disabled={!onOpenHostSettings}
          >
            원격 호스트 설정으로 이동
          </button>
        </div>
      </section>
    </div>
  );
}
