/**
 * AI-Stro Beta 2.0.0 모바일 `설정` 탭 — 연결 경로 · 기기 신뢰 등급 · 테마 · 푸시 알림 · 호스트 전환 통합
 * (`DEC-33` 인라인 스타일·문자열 이벤트 0건 · 근거: DEC-563)
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
  KEEP_ALIVE_NOTIFICATION_TITLE,
  readKeepAliveEnabled,
  startKeepAlive,
  stopKeepAlive,
  writeKeepAliveEnabled,
} from '../../remote/background-keepalive';
import { isApkUpdateAvailable } from '../../remote/apk-updater';
import type { RemoteConnectionState } from '../../remote/remote-bridge';
import {
  overlayLegacyPushPreferences,
  readPushCategoryPreferences,
  toLegacyPushPreferences,
  writePushCategoryPreferences,
  type PushCategoryId,
  type PushCategoryPreferences,
  normalizePushCategoryPreferences,
} from '../../mobile/push-notifications';
import { ClientApkUpdateCard, type ClientApkUpdateCardProps } from '../remote/ClientApkUpdateCard';
import { RecentRemoteHostCard, formatRemoteConnectError, readRecentRemoteHost } from '../remote/RemoteConnectModal';
import { formatRemoteStatusLabel } from '../remote/RemoteStatusBanner';
import { VoiceBrainstormSettingsSection } from '../voice/VoiceBrainstormSettingsSection';

export type MobileDeviceTrustTier = 'readonly' | 'standard' | 'trusted';
export type MobileConnectionRouteKind = 'lan' | 'tailscale' | 'cloudflare-quick' | 'cloudflare-named' | 'disconnected';
export type MobileThemeMode = 'nocturne' | 'paper';
export type MobileDeptCardDisplayMode = 'office2d' | 'cards';

export interface MobilePushPreferences {
  readonly approvals: boolean;
  readonly taskDone: boolean;
  readonly errors: boolean;
}

export const MOBILE_APP_VERSION = 'v1.1.0';

export interface MobileSettingsTabProps {
  readonly connectionState: RemoteConnectionState;
  readonly connectionRoute?: MobileConnectionRouteKind;
  readonly hostLabel?: string;
  readonly trustTier?: MobileDeviceTrustTier;
  readonly theme?: MobileThemeMode;
  readonly onThemeChange?: (theme: MobileThemeMode) => void;
  readonly pushPreferences?: MobilePushPreferences;
  readonly onPushPreferencesChange?: (next: MobilePushPreferences) => void;
  readonly categoryPreferences?: PushCategoryPreferences;
  readonly onCategoryPreferencesChange?: (next: PushCategoryPreferences) => void;
  readonly keepAliveEnabled?: boolean;
  readonly onKeepAliveChange?: (next: boolean) => void;
  readonly appVersion?: string;
  readonly autoScroll?: boolean;
  readonly onAutoScrollChange?: (next: boolean) => void;
  readonly deptCardDisplayMode?: MobileDeptCardDisplayMode;
  readonly onDeptCardDisplayModeChange?: (next: MobileDeptCardDisplayMode) => void;
  readonly pcSettingsSlot?: ReactNode;
  readonly onReconnect?: () => void;
  readonly onDisconnectHost: () => void;
}

export interface TrustTierBadgeMeta {
  readonly label: string;
  readonly toneClass: string;
  readonly description: string;
}

export function formatTrustTierBadge(tier: MobileDeviceTrustTier): TrustTierBadgeMeta {
  switch (tier) {
    case 'readonly':
      return {
        label: '관제 전용',
        toneClass: 'is-readonly',
        description: '열람 전용 기기입니다. 승인 및 원격 실행은 메인 PC에서 등급을 변경한 뒤 사용할 수 있습니다.',
      };
    case 'trusted':
      return {
        label: '⚡ 신뢰 기기 · OTP 면제',
        toneClass: 'is-trusted',
        description: '메인 PC가 신뢰한 기기입니다. 치명 작업도 Google OTP를 입력하지 않고 버튼 한 번으로 승인할 수 있습니다.',
      };
    case 'standard':
    default:
      return {
        label: '표준 · 치명 OTP',
        toneClass: 'is-standard',
        description: '일반 작업은 버튼 한 번으로 승인할 수 있습니다. 치명 작업은 Google OTP 6자리를 확인해야 합니다.',
      };
  }
}

const ROUTE_LABEL: Readonly<Record<MobileConnectionRouteKind, string>> = {
  lan: 'LAN',
  tailscale: 'Tailscale VPN',
  'cloudflare-quick': 'Cloudflare Quick',
  'cloudflare-named': 'Cloudflare Named',
  disconnected: '연결 끊김',
};

export function resolveConnectionRouteKind(state: RemoteConnectionState): MobileConnectionRouteKind {
  if (state.status !== 'connected' || !state.endpoint) return 'disconnected';
  switch (state.endpoint.mode) {
    case 'lan': return 'lan';
    case 'tailscale': return 'tailscale';
    case 'named-tunnel': return 'cloudflare-named';
    case 'quick-tunnel': return 'cloudflare-quick';
  }
}

export function resolveConnectionRouteLabel(
  state: RemoteConnectionState,
  route: MobileConnectionRouteKind = resolveConnectionRouteKind(state),
): string {
  return ROUTE_LABEL[route];
}

const CATEGORY_UI_LABEL: Readonly<Record<PushCategoryId, string>> = {
  confirm: '컨펌 · 승인 요청',
  milestone: '목표 도달 · 단계 완료',
  taskDone: '작업 완료 · 보고 도착',
  error: '오류 · 차단 · 긴급 정지',
  headDirect: 'Head 직접 알림',
  updates: '앱 업데이트 · 시스템 안내',
};

const CATEGORY_ORDER: readonly PushCategoryId[] = [
  'confirm', 'milestone', 'taskDone', 'error', 'headDirect', 'updates',
];

const withV = (version: string) => (/^v/i.test(version) ? version : `v${version}`);

/** 새 버전이 없을 때의 카드. 설치 버튼은 눌리지 않고 `확인`만 다시 누를 수 있다. */
export function MobileApkUpToDateCard({
  currentVersion,
  latestVersion,
  checking,
  errorMessage,
  onRecheck,
}: {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly checking: boolean;
  readonly errorMessage?: string;
  readonly onRecheck: () => void;
}) {
  return (
    <section className="rpc-settings-section rpc-apk-card" aria-label="모바일 앱 무선 업데이트">
      <div className="rpc-apk-header">
        <div className="rpc-apk-heading">
          <h3 className="rpc-settings-section-title">앱 무선 업데이트</h3>
          <span className="rpc-apk-current-ver">모바일 · 현재 {withV(currentVersion)}</span>
        </div>
        <button type="button" className="rpc-settings-refresh" disabled={checking} onClick={onRecheck}>
          🔄 확인
        </button>
      </div>
      <p className="rpc-apk-feedback is-ok" role="status">
        최신 버전입니다 (집 PC APK {withV(latestVersion)})
      </p>
      {errorMessage && <p className="rpc-apk-feedback is-err" role="alert">{errorMessage}</p>}
      <button type="button" className="rpc-apk-install-btn" disabled>
        📲 무선 업데이트 다운로드 · 설치
      </button>
    </section>
  );
}

/**
 * 모바일 무선 업데이트: 확인 결과 버전 변화가 없으면 설치를 막고, 새 버전일 때만 공용 카드로 설치한다.
 */
export function MobileApkUpdateSection(props: Omit<ClientApkUpdateCardProps, 'target'>) {
  const { currentVersion, connected, checkUpdate } = props;
  /** 새 버전이 아니라고 확인된 집 PC APK 버전. null이면 공용 카드를 그린다. */
  const [sameVersion, setSameVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>();

  // 연결이 끊기면 이전 판정을 버리고, 다시 연결되면 새로 확인한다.
  useEffect(() => {
    if (!connected) setSameVersion(null);
  }, [connected]);

  const checkAndJudge = async () => {
    const info = await checkUpdate();
    const unchanged = info?.available && info.version && !isApkUpdateAvailable(currentVersion, info.version);
    setSameVersion(unchanged ? info.version! : null);
    return info;
  };

  const recheck = async () => {
    setChecking(true);
    setErrorMessage(undefined);
    try {
      await checkAndJudge();
    } catch {
      setErrorMessage('APK 업데이트 정보를 확인하지 못했습니다.');
    } finally {
      setChecking(false);
    }
  };

  if (connected && sameVersion !== null) {
    return (
      <MobileApkUpToDateCard
        currentVersion={currentVersion}
        latestVersion={sameVersion}
        checking={checking}
        errorMessage={errorMessage}
        onRecheck={() => void recheck()}
      />
    );
  }
  return <ClientApkUpdateCard {...props} target="mobile" checkUpdate={checkAndJudge} />;
}

export function MobileSettingsTab({
  connectionState,
  connectionRoute,
  hostLabel,
  trustTier = 'standard',
  theme,
  onThemeChange,
  pushPreferences,
  onPushPreferencesChange,
  categoryPreferences,
  onCategoryPreferencesChange,
  keepAliveEnabled,
  onKeepAliveChange,
  appVersion = MOBILE_APP_VERSION,
  autoScroll,
  onAutoScrollChange,
  deptCardDisplayMode,
  onDeptCardDisplayModeChange,
  pcSettingsSlot,
  onReconnect,
  onDisconnectHost,
}: MobileSettingsTabProps) {
  const [internalTheme, setInternalTheme] = useState<MobileThemeMode>(theme ?? 'nocturne');
  const [internalCategories, setInternalCategories] = useState<PushCategoryPreferences>(() => {
    if (categoryPreferences) return normalizePushCategoryPreferences(categoryPreferences);
    const stored = readPushCategoryPreferences();
    return pushPreferences ? overlayLegacyPushPreferences(stored, pushPreferences) : stored;
  });
  const [internalKeepAlive, setInternalKeepAlive] = useState<boolean>(
    () => keepAliveEnabled ?? readKeepAliveEnabled(),
  );
  const [internalAutoScroll, setInternalAutoScroll] = useState<boolean>(autoScroll ?? true);
  const [internalDeptCardMode, setInternalDeptCardMode] = useState<MobileDeptCardDisplayMode>(
    deptCardDisplayMode ?? 'office2d',
  );

  const activeTheme: MobileThemeMode = theme ?? internalTheme;
  const activeCategories: PushCategoryPreferences = categoryPreferences
    ? normalizePushCategoryPreferences(categoryPreferences)
    : pushPreferences
      ? overlayLegacyPushPreferences(internalCategories, pushPreferences)
      : internalCategories;
  const activeKeepAlive = keepAliveEnabled ?? internalKeepAlive;
  const activeAutoScroll: boolean = autoScroll ?? internalAutoScroll;
  const activeDeptCardMode: MobileDeptCardDisplayMode = deptCardDisplayMode ?? internalDeptCardMode;
  const trustMeta = formatTrustTierBadge(trustTier);
  const routeLabel = resolveConnectionRouteLabel(connectionState, connectionRoute);
  const statusLabel = formatRemoteStatusLabel(connectionState);
  const recentHost = connectionState.status === 'connected' ? null : readRecentRemoteHost();

  const handleSelectTheme = (nextTheme: MobileThemeMode) => {
    if (theme === undefined) {
      setInternalTheme(nextTheme);
    }
    onThemeChange?.(nextTheme);
  };

  const handleToggleCategory = (id: PushCategoryId) => {
    const next: PushCategoryPreferences = { ...activeCategories, [id]: !activeCategories[id] };
    if (categoryPreferences === undefined) setInternalCategories(next);
    writePushCategoryPreferences(next);
    onCategoryPreferencesChange?.(next);
    onPushPreferencesChange?.(toLegacyPushPreferences(next));
  };

  const handleToggleKeepAlive = () => {
    const next = !activeKeepAlive;
    if (keepAliveEnabled === undefined) setInternalKeepAlive(next);
    writeKeepAliveEnabled(next);
    onKeepAliveChange?.(next);
    if (next) void startKeepAlive(KEEP_ALIVE_NOTIFICATION_TITLE);
    else void stopKeepAlive();
  };

  const handleToggleAutoScroll = () => {
    const next = !activeAutoScroll;
    if (autoScroll === undefined) {
      setInternalAutoScroll(next);
    }
    onAutoScrollChange?.(next);
  };

  const handleSelectDeptCardMode = (next: MobileDeptCardDisplayMode) => {
    if (deptCardDisplayMode === undefined) {
      setInternalDeptCardMode(next);
    }
    onDeptCardDisplayModeChange?.(next);
  };

  return (
    <section className="mobile-settings-tab" aria-label="모바일 설정 및 연결 관리">
      <article className="mobile-settings-card" aria-label="원격 연결 정보">
        <header className="mobile-settings-card-head">
          <h2 className="mobile-settings-card-title">연결 관리</h2>
          <span className="mobile-settings-route-pill">{routeLabel}</span>
        </header>

        <dl className="mobile-settings-meta-list">
          <div className="mobile-settings-meta-row">
            <dt>연결 상태</dt>
            <dd>{statusLabel}</dd>
          </div>
          {hostLabel && (
            <div className="mobile-settings-meta-row">
              <dt>메인 호스트</dt>
              <dd>{hostLabel}</dd>
            </div>
          )}
          <div className="mobile-settings-meta-row">
            <dt>기기 신뢰 등급</dt>
            <dd>
              <span className={`mobile-trust-badge ${trustMeta.toneClass}`}>{trustMeta.label}</span>
            </dd>
          </div>
        </dl>

        <p className="mobile-settings-hint">{trustMeta.description}</p>
        {recentHost && <RecentRemoteHostCard host={recentHost} />}
        {connectionState.status !== 'connected' && connectionState.lastError && (
          <p className="mobile-settings-hint" role="status">
            {formatRemoteConnectError(connectionState.lastError, [recentHost?.lanUrl, recentHost?.tailscaleUrl, recentHost?.namedTunnelUrl])}
          </p>
        )}

        <div className="mobile-settings-actions">
          <button
            type="button"
            className="mobile-settings-btn-primary"
            onClick={onReconnect}
            disabled={!onReconnect}
          >
            다시 연결
          </button>
          <button
            type="button"
            className="mobile-settings-btn-danger"
            onClick={onDisconnectHost}
          >
            로그아웃 · 다른 PC 연결
          </button>
        </div>
        <p className="mobile-settings-hint">
          연결 해제 / 호스트 전환: 저장된 연결 정보를 지우고 다른 PC·다른 방식으로 다시 로그인합니다.
        </p>
      </article>

      <article className="mobile-settings-card" aria-label="화면 테마">
        <h2 className="mobile-settings-card-title">테마</h2>
        <div className="mobile-settings-theme-switch" role="group" aria-label="테마 선택">
          <button
            type="button"
            className={activeTheme === 'nocturne' ? 'mobile-settings-theme-btn is-active' : 'mobile-settings-theme-btn'}
            aria-pressed={activeTheme === 'nocturne'}
            onClick={() => handleSelectTheme('nocturne')}
          >
            Nocturne 다크
          </button>
          <button
            type="button"
            className={activeTheme === 'paper' ? 'mobile-settings-theme-btn is-active' : 'mobile-settings-theme-btn'}
            aria-pressed={activeTheme === 'paper'}
            onClick={() => handleSelectTheme('paper')}
          >
            Paper 라이트
          </button>
        </div>
      </article>

      <article className="mobile-settings-card" aria-label="푸시 알림 설정">
        <h2 className="mobile-settings-card-title">푸시 알림</h2>
        <ul className="mobile-settings-toggle-list">
          {CATEGORY_ORDER.map((id) => {
            const enabled = activeCategories[id];
            return (
              <li className="mobile-settings-toggle-item" key={id}>
                <span className="mobile-settings-toggle-label" title={id === 'confirm' ? '승인 요청 알림' : undefined}>
                  {CATEGORY_UI_LABEL[id]}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  className={enabled ? 'mobile-settings-switch is-on' : 'mobile-settings-switch'}
                  onClick={() => handleToggleCategory(id)}
                >
                  {enabled ? '켜짐' : '꺼짐'}
                </button>
              </li>
            );
          })}
        </ul>
      </article>

      <article className="mobile-settings-card" aria-label="Android 백그라운드 연결 유지">
        <h2 className="mobile-settings-card-title">Android 백그라운드 연결 유지</h2>
        <ul className="mobile-settings-toggle-list">
          <li className="mobile-settings-toggle-item">
            <span className="mobile-settings-toggle-label">백그라운드 연결 유지</span>
            <button
              type="button"
              role="switch"
              aria-checked={activeKeepAlive}
              className={activeKeepAlive ? 'mobile-settings-switch is-on' : 'mobile-settings-switch'}
              onClick={handleToggleKeepAlive}
            >
              {activeKeepAlive ? '켜짐' : '꺼짐'}
            </button>
          </li>
        </ul>
        <p className="mobile-settings-hint">
          화면이 꺼져도 목표 도달·컨펌 푸시를 바로 받습니다 · 배터리가 소폭 더 쓰일 수 있습니다
        </p>
      </article>

      <article className="mobile-settings-card" aria-label="클라이언트 설정">
        <h2 className="mobile-settings-card-title">클라이언트 설정</h2>
        <dl className="mobile-settings-meta-list">
          <div className="mobile-settings-meta-row">
            <dt>앱 버전</dt>
            <dd className="mobile-settings-version">{appVersion}</dd>
          </div>
        </dl>
        <ul className="mobile-settings-toggle-list">
          <li className="mobile-settings-toggle-item">
            <span className="mobile-settings-toggle-label">새 메시지 자동 스크롤</span>
            <button
              type="button"
              role="switch"
              aria-checked={activeAutoScroll}
              className={activeAutoScroll ? 'mobile-settings-switch is-on' : 'mobile-settings-switch'}
              onClick={handleToggleAutoScroll}
            >
              {activeAutoScroll ? '켜짐' : '꺼짐'}
            </button>
          </li>
        </ul>
        <div className="mobile-settings-option-block">
          <span className="mobile-settings-toggle-label">부서 카드 표시 방식</span>
          <div className="mobile-settings-theme-switch" role="group" aria-label="부서 카드 표시 방식 선택">
            <button
              type="button"
              className={activeDeptCardMode === 'office2d' ? 'mobile-settings-theme-btn is-active' : 'mobile-settings-theme-btn'}
              aria-pressed={activeDeptCardMode === 'office2d'}
              onClick={() => handleSelectDeptCardMode('office2d')}
            >
              2D 오피스
            </button>
            <button
              type="button"
              className={activeDeptCardMode === 'cards' ? 'mobile-settings-theme-btn is-active' : 'mobile-settings-theme-btn'}
              aria-pressed={activeDeptCardMode === 'cards'}
              onClick={() => handleSelectDeptCardMode('cards')}
            >
              부서 카드
            </button>
          </div>
        </div>
      </article>

      <VoiceBrainstormSettingsSection />

      {pcSettingsSlot ? (
        <div className="mobile-settings-pc-slot" aria-label="메인 PC 원격 설정">
          {pcSettingsSlot}
        </div>
      ) : null}
    </section>
  );
}
