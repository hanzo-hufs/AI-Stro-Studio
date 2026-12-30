/**
 * AI-Stro Beta 2.0.0 `Nocturne` 5탭(아이디어 노트 ON이면 6탭) 반응형 모바일 셸 + OLED 바텀시트 (`DEC-33` 인라인 스타일·문자열 이벤트 0건)
 * 근거: DEC-563 · docs/design/v2.0/mobile-app-ui-draft.html · REMOTE_HOST_PROTOCOL_SPEC.md §5.2
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DesignLexiconPackId, RemoteQueuedChatItem } from '../../../../contracts/ipc-channels';
import type { PreviewKind } from '../../../../contracts/preview-viewer';
import {
  popNavHistory,
  pushNavHistory,
  registerAndroidBackHandler,
} from '../../remote/android-back';
import type { RemoteConnectionState } from '../../remote/remote-bridge';
import {
  formatRemoteStatusLabel,
  resolveRemotePcStatus,
  type RemotePcStatusInfo,
} from '../remote/RemoteStatusBanner';
import { MobileDeptChatSheet, type MobileDeptChatMessage } from './MobileDeptChatSheet';
import { VoiceBrainstormSheet, type VoiceBrainstormSheetProps } from '../voice/VoiceBrainstormSheet';
import {
  VoiceIdeaInboxDrawer,
  VoiceIdeaReconnectBanner,
  type VoiceIdeaInboxDrawerProps,
} from '../voice/VoiceIdeaInboxDrawer';
import type { VoiceBrainstormMode } from '../../logic/voice-brainstorm/types';
import { MobileIdeaNoteTab } from './MobileIdeaNoteTab';
import type { PreparedMobileImage } from '../../mobile/mobile-image-upload';
import { MobileOfficeView, resolveMobileDeskBadge, type MobileOfficeDesk } from './MobileOfficeView';
import {
  MobileSettingsTab,
  type MobileConnectionRouteKind,
  type MobileDeptCardDisplayMode,
  type MobileDeviceTrustTier,
  type MobilePushPreferences,
  type MobileThemeMode,
} from './MobileSettingsTab';

export type MobileTabId = 'chat' | 'note' | 'office' | 'approvals' | 'preview' | 'settings';
export type MobileStatusSubView = 'cards' | 'office2d' | 'tree';

export interface MobileTabDefinition {
  readonly id: MobileTabId;
  readonly icon: string;
  readonly label: string;
}

export interface MobileProjectOption {
  readonly id: string;
  readonly name: string;
  readonly pendingCount?: number;
}

export const MOBILE_SHELL_TABS: readonly MobileTabDefinition[] = [
  { id: 'chat', icon: '💬', label: '지휘' },
  { id: 'office', icon: '📊', label: '현황' },
  { id: 'approvals', icon: '🛡️', label: '승인' },
  { id: 'preview', icon: '👁️', label: '프리뷰' },
  { id: 'settings', icon: '⚙️', label: '설정' },
] as const;

export const MOBILE_NOTE_TAB: MobileTabDefinition = { id: 'note', icon: '📝', label: '노트' };

/** `아이디어 노트` 실험실 설정이 켜져 있을 때만 `지휘` 옆에 `노트` 탭을 끼운다. */
export function resolveMobileTabs(noteEnabled: boolean): readonly MobileTabDefinition[] {
  if (!noteEnabled) return MOBILE_SHELL_TABS;
  const [chat, ...rest] = MOBILE_SHELL_TABS;
  return [chat!, MOBILE_NOTE_TAB, ...rest];
}

export interface MobileVoiceInbox
  extends Pick<VoiceIdeaInboxDrawerProps,
    'ideas' | 'targetProjectName' | 'onSendSelected' | 'onUpdateIdea' | 'onDeleteIdea'> {
  /** 실험실 토글. 꺼져 있으면 진입 버튼을 그리지 않는다. */
  readonly entryEnabled: boolean;
  /** 보낼 프로젝트가 아직 없어 일괄 전송을 잠근다. */
  readonly sendBlocked: boolean;
  readonly onSendAll: () => Promise<void>;
  readonly onNewMemo: () => void;
  /** `노트` 탭에서 고른 모드로 연다. 없으면 `onNewMemo`로 연다. */
  readonly onStartMode?: (mode: VoiceBrainstormMode) => void;
}

export interface MobileShellProps {
  readonly connectionState: RemoteConnectionState;
  readonly hostLabel?: string;
  readonly estopActive?: boolean;
  readonly onEstop: (active: boolean) => void;
  readonly onSwitchToLocal: () => void;
  readonly activeTab?: MobileTabId;
  readonly defaultTab?: MobileTabId;
  readonly onTabChange?: (tab: MobileTabId) => void;
  readonly pendingApprovalCount?: number;
  readonly chatSlot: ReactNode;
  readonly officeTreeSlot: ReactNode;
  readonly approvalsSlot: ReactNode;
  readonly previewSlot: ReactNode;
  readonly settingsSlot?: ReactNode;
  readonly officeViewSlot?: ReactNode;
  readonly workTreeSlot?: ReactNode;
  readonly officeDesks?: readonly MobileOfficeDesk[];
  readonly onSelectDesk?: (deskId: string) => void;
  readonly deptMessagesById?: Readonly<Record<string, readonly MobileDeptChatMessage[]>>;
  readonly onSendDeptMessage?: (
    deptId: string,
    text: string,
    images?: readonly PreparedMobileImage[],
  ) => void | Promise<void>;
  readonly onInterruptDept?: (deptId: string) => void | Promise<void>;
  readonly onOpenPreviewPath?: (path: string, kind: PreviewKind) => void;
  readonly queuedMessagesById?: Readonly<Record<string, readonly RemoteQueuedChatItem[]>>;
  readonly onQueueAdd?: (
    deptId: string,
    text: string,
    images?: readonly PreparedMobileImage[],
  ) => void | Promise<void>;
  readonly onQueueEdit?: (deptId: string, itemId: string, text: string) => void | Promise<void>;
  readonly onQueueRemove?: (deptId: string, itemId: string) => void | Promise<void>;
  readonly onQueueSendNow?: (deptId: string, itemId: string) => void | Promise<void>;
  readonly onForceSend?: (deptId: string, text: string) => void | Promise<void>;
  readonly initialOpenDeptId?: string | null;
  readonly activeStatusSubView?: MobileStatusSubView;
  readonly onStatusSubViewChange?: (subView: MobileStatusSubView) => void;
  readonly projects?: readonly MobileProjectOption[];
  readonly activeProjectId?: string;
  readonly activeProjectName?: string;
  readonly onSelectProject?: (projectId: string) => void;
  readonly trustTier?: MobileDeviceTrustTier;
  readonly connectionRoute?: MobileConnectionRouteKind;
  readonly theme?: MobileThemeMode;
  readonly onThemeChange?: (theme: MobileThemeMode) => void;
  readonly pushPreferences?: MobilePushPreferences;
  readonly onPushPreferencesChange?: (next: MobilePushPreferences) => void;
  readonly autoScroll?: boolean;
  readonly onAutoScrollChange?: (next: boolean) => void;
  readonly deptCardDisplayMode?: MobileDeptCardDisplayMode;
  readonly onDeptCardDisplayModeChange?: (next: MobileDeptCardDisplayMode) => void;
  readonly hasMoreById?: Readonly<Record<string, boolean>>;
  readonly onLoadMore?: (deptId: string) => void | Promise<void>;
  readonly designLexiconEnabled?: boolean;
  readonly designLexiconPacks?: readonly DesignLexiconPackId[];
  readonly pcSettingsSlot?: ReactNode;
  readonly onReconnect?: () => void;
  /** Head 지휘 채팅의 음성 브레인스토밍 시트. */
  readonly voiceBrainstorm?: Omit<VoiceBrainstormSheetProps, 'variant'>;
  /** 오프라인 음성 메모 · 아이디어 모음집 · 재연결 배너. */
  readonly voiceInbox?: MobileVoiceInbox;
}

function formatBadgeCount(count: number): string {
  if (count > 99) return '99+';
  return String(count);
}

function connectionPillToneClass(state: RemoteConnectionState, pcStatus: RemotePcStatusInfo): string {
  if (state.status === 'connected' && state.endpoint?.mode === 'lan') {
    return 'mobile-conn-pill is-lan';
  }
  if (state.status === 'connected') {
    return 'mobile-conn-pill is-tunnel';
  }
  if (pcStatus.tone === 'warn') {
    return 'mobile-conn-pill is-reconnecting';
  }
  return 'mobile-conn-pill is-disconnected';
}

export function MobileShell({
  connectionState,
  hostLabel,
  estopActive = false,
  onEstop,
  onSwitchToLocal,
  activeTab,
  defaultTab = 'chat',
  onTabChange,
  pendingApprovalCount = 0,
  chatSlot,
  officeTreeSlot,
  approvalsSlot,
  previewSlot,
  settingsSlot,
  officeViewSlot,
  workTreeSlot,
  officeDesks = [],
  onSelectDesk,
  deptMessagesById,
  onSendDeptMessage,
  onInterruptDept,
  onOpenPreviewPath,
  queuedMessagesById,
  onQueueAdd,
  onQueueEdit,
  onQueueRemove,
  onQueueSendNow,
  onForceSend,
  initialOpenDeptId = null,
  activeStatusSubView,
  onStatusSubViewChange,
  projects = [],
  activeProjectId,
  activeProjectName,
  onSelectProject,
  trustTier = 'standard',
  connectionRoute,
  theme = 'nocturne',
  onThemeChange,
  pushPreferences,
  onPushPreferencesChange,
  autoScroll,
  onAutoScrollChange,
  deptCardDisplayMode,
  onDeptCardDisplayModeChange,
  hasMoreById,
  onLoadMore,
  designLexiconEnabled,
  designLexiconPacks,
  pcSettingsSlot,
  onReconnect,
  voiceBrainstorm,
  voiceInbox,
}: MobileShellProps) {
  const [internalTab, setInternalTab] = useState<MobileTabId>(defaultTab);
  const [internalSubView, setInternalSubView] = useState<MobileStatusSubView>('cards');
  const [internalDeptCardMode, setInternalDeptCardMode] = useState<MobileDeptCardDisplayMode>(
    deptCardDisplayMode ?? 'office2d',
  );
  const [projectSheetOpen, setProjectSheetOpen] = useState(false);
  const [estopSheetOpen, setEstopSheetOpen] = useState(false);
  const [openDeptId, setOpenDeptId] = useState<string | null>(initialOpenDeptId);
  const [deviceOnline, setDeviceOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setDeviceOnline(true);
    const handleOffline = () => setDeviceOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const noteEnabled = Boolean(voiceInbox?.entryEnabled);
  const requestedTab: MobileTabId = activeTab ?? internalTab;
  const homeTab: MobileTabId = defaultTab === 'note' && !noteEnabled ? 'chat' : defaultTab;
  const noteHidden = requestedTab === 'note' && !noteEnabled;
  const currentTab: MobileTabId = noteHidden ? homeTab : requestedTab;
  const currentSubView: MobileStatusSubView = activeStatusSubView ?? internalSubView;
  const currentDeptCardMode: MobileDeptCardDisplayMode = deptCardDisplayMode ?? internalDeptCardMode;
  const tabHistoryRef = useRef<readonly MobileTabId[]>([]);
  const prevTabRef = useRef<MobileTabId>(currentTab);
  const poppingTabRef = useRef(false);

  useEffect(() => {
    const prev = prevTabRef.current;
    if (prev !== currentTab) {
      if (poppingTabRef.current) {
        poppingTabRef.current = false;
      } else {
        tabHistoryRef.current = pushNavHistory(tabHistoryRef.current, prev, currentTab, defaultTab);
      }
      prevTabRef.current = currentTab;
    }
  }, [currentTab, defaultTab]);

  const connected = connectionState.status === 'connected';
  const [inboxOpen, setInboxOpen] = useState(false);
  /** 배너를 닫을 때 있던 메모. 새 메모가 생기거나 연결이 한 번 끊기면 다시 보인다. */
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!connected) setDismissedIds(null);
  }, [connected]);
  const ideaCount = voiceInbox?.ideas.length ?? 0;
  const showMemoEntry = Boolean(voiceInbox?.entryEnabled) && (!connected || projects.length === 0);
  const showInboxEntry = Boolean(voiceInbox?.entryEnabled) && ideaCount > 0;

  const safePendingCount = Math.max(0, Math.floor(pendingApprovalCount));
  const pcStatus = resolveRemotePcStatus(connectionState, deviceOnline);
  const statusLabel = connectionState.status === 'connected'
    ? formatRemoteStatusLabel(connectionState)
    : pcStatus.badgeLabel;
  const projectLabel = activeProjectName ?? hostLabel ?? 'AI-Stro';
  const openDept = openDeptId ? (officeDesks.find((desk) => desk.id === openDeptId) ?? null) : null;

  const handleSelectDesk = (deskId: string) => {
    setOpenDeptId(deskId);
    onSelectDesk?.(deskId);
  };

  const handleSelectTab = (tab: MobileTabId) => {
    if (activeTab === undefined) {
      setInternalTab(tab);
    }
    onTabChange?.(tab);
  };

  // `노트` 탭에 있던 중 설정이 꺼지면 기본 탭으로 옮긴다.
  useEffect(() => {
    if (noteHidden) handleSelectTab(homeTab);
  }, [noteHidden]);

  const handleSelectSubView = (subView: MobileStatusSubView) => {
    if (activeStatusSubView === undefined) {
      setInternalSubView(subView);
    }
    onStatusSubViewChange?.(subView);
  };

  const handleDeptCardModeChange = (next: MobileDeptCardDisplayMode) => {
    if (deptCardDisplayMode === undefined) {
      setInternalDeptCardMode(next);
    }
    onDeptCardDisplayModeChange?.(next);
  };

  const handleConfirmEstop = (active: boolean) => {
    setEstopSheetOpen(false);
    onEstop(active);
  };

  const backHandlerRef = useRef<() => boolean>(() => false);
  backHandlerRef.current = () => {
    if (estopSheetOpen) {
      setEstopSheetOpen(false);
      return true;
    }
    if (projectSheetOpen) {
      setProjectSheetOpen(false);
      return true;
    }
    if (openDeptId !== null) {
      setOpenDeptId(null);
      return true;
    }
    if (currentTab === 'office' && currentSubView === 'tree') {
      handleSelectSubView('cards');
      return true;
    }
    const history = noteEnabled ? tabHistoryRef.current : tabHistoryRef.current.filter((tab) => tab !== 'note');
    const popped = popNavHistory(history, currentTab, homeTab);
    if (popped.handled) {
      tabHistoryRef.current = popped.rest;
      poppingTabRef.current = true;
      handleSelectTab(popped.next);
      return true;
    }
    return false;
  };

  useEffect(() => registerAndroidBackHandler(() => backHandlerRef.current()), []);

  const renderOfficeSubContent = (): ReactNode => {
    if (currentSubView === 'tree') {
      return workTreeSlot ?? officeTreeSlot;
    }
    if (currentSubView === 'office2d' || currentDeptCardMode === 'office2d') {
      return (
        officeViewSlot ?? (
          <MobileOfficeView
            desks={officeDesks}
            selectedDeskId={openDeptId}
            onSelectDesk={handleSelectDesk}
          />
        )
      );
    }
    if (officeDesks.length > 0) {
      return (
        <div className="mobile-dept-cards-wrap">
          {officeTreeSlot}
          <div className="mobile-dept-card-list" role="list" aria-label="부서별 빠른 대화 열기">
            {officeDesks.map((desk) => ({ desk, badge: resolveMobileDeskBadge(desk) })).map(({ desk, badge }) => (
              <button
                key={desk.id}
                type="button"
                className={openDeptId === desk.id ? 'mobile-dept-quick-card is-selected' : 'mobile-dept-quick-card'}
                onClick={() => handleSelectDesk(desk.id)}
              >
                <span className="mobile-dept-quick-title">{desk.name}</span>
                <span className="mobile-dept-quick-meta">
                  {desk.department}
                  {desk.taskId ? ` · ${desk.taskId}` : ''}
                </span>
                <span className={`mobile-office-status-pill is-${badge.status}`} data-tone={badge.tone}>
                  {badge.label}
                </span>
              </button>
            ))}
          </div>
        </div>
      );
    }
    return officeTreeSlot;
  };

  let activeContent: ReactNode;
  switch (currentTab) {
    case 'chat':
      activeContent = chatSlot;
      break;
    case 'note':
      activeContent = voiceInbox && (
        <MobileIdeaNoteTab
          inbox={voiceInbox}
          connected={connected}
          readonly={trustTier === 'readonly'}
        />
      );
      break;
    case 'office':
      activeContent = (
        <div className="mobile-status-panel">
          <div className="mobile-status-subswitch" role="tablist" aria-label="현황 보기 전환">
            <button
              type="button"
              role="tab"
              aria-selected={currentSubView !== 'tree'}
              className={currentSubView !== 'tree' ? 'mobile-status-subswitch-btn is-active' : 'mobile-status-subswitch-btn'}
              onClick={() => handleSelectSubView('cards')}
            >
              부서 카드
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={currentSubView === 'tree'}
              className={currentSubView === 'tree' ? 'mobile-status-subswitch-btn is-active' : 'mobile-status-subswitch-btn'}
              onClick={() => handleSelectSubView('tree')}
            >
              🌳 작업 트리
            </button>
          </div>
          {renderOfficeSubContent()}
        </div>
      );
      break;
    case 'approvals':
      activeContent = approvalsSlot;
      break;
    case 'preview':
      activeContent = previewSlot;
      break;
    case 'settings':
      activeContent = settingsSlot ?? (
        <MobileSettingsTab
          connectionState={connectionState}
          connectionRoute={connectionRoute}
          hostLabel={hostLabel}
          trustTier={trustTier}
          theme={theme}
          onThemeChange={onThemeChange}
          pushPreferences={pushPreferences}
          onPushPreferencesChange={onPushPreferencesChange}
          autoScroll={autoScroll}
          onAutoScrollChange={onAutoScrollChange}
          deptCardDisplayMode={currentDeptCardMode}
          onDeptCardDisplayModeChange={handleDeptCardModeChange}
          pcSettingsSlot={pcSettingsSlot}
          onReconnect={onReconnect}
          onDisconnectHost={onSwitchToLocal}
        />
      );
      break;
  }

  return (
    <div className={`mobile-shell theme-${theme}`}>
      <header className="mobile-shell-header">
        <div className="mobile-topbar" role="banner">
          <button
            type="button"
            className="mobile-project-btn"
            onClick={() => setProjectSheetOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={projectSheetOpen}
          >
            <span className="mobile-project-name">{projectLabel}</span>
            <span className="mobile-project-caret" aria-hidden="true">▼</span>
          </button>

          <div className="mobile-topbar-right">
            <span className={connectionPillToneClass(connectionState, pcStatus)} role="status" aria-live="polite">
              {statusLabel}
            </span>
            <button
              type="button"
              className={estopActive ? 'mobile-shell-estop-btn is-active' : 'mobile-shell-estop-btn'}
              onClick={() => setEstopSheetOpen(true)}
              aria-pressed={estopActive}
              aria-haspopup="dialog"
            >
              {estopActive ? 'E-STOP 발동됨' : 'E-STOP'}
            </button>
          </div>
        </div>
        {pcStatus.showBanner && pcStatus.bannerText && (
          <div className="mobile-pc-offline-banner" role="status" aria-live="polite" data-tone={pcStatus.tone}>
            <span className="mobile-pc-offline-dot" aria-hidden="true" />
            <span className="mobile-pc-offline-text">{pcStatus.bannerText}</span>
            {onReconnect && (
              <button type="button" className="mobile-pc-offline-btn" onClick={onReconnect}>
                다시 연결
              </button>
            )}
          </div>
        )}
        {currentTab !== 'note' && (showMemoEntry || showInboxEntry) && (
          <div className="mobile-voice-memo-bar">
            {showMemoEntry && (
              <button type="button" className="mobile-voice-memo-btn" data-action="offline-voice-memo" onClick={voiceInbox?.onNewMemo}>
                🎙️ 오프라인 음성 메모
              </button>
            )}
            {showInboxEntry && (
              <button type="button" className="mobile-voice-memo-btn" data-action="open-idea-inbox" onClick={() => setInboxOpen(true)}>
                {`📥 아이디어 모음집 (${ideaCount})`}
              </button>
            )}
          </div>
        )}
        {voiceInbox && (
          <VoiceIdeaReconnectBanner
            count={ideaCount}
            connected={connected}
            readonly={trustTier === 'readonly'}
            sending={voiceInbox.sendBlocked}
            dismissed={dismissedIds !== null && voiceInbox.ideas.every((idea) => dismissedIds.has(idea.id))}
            onSendAll={voiceInbox.onSendAll}
            onOpenInbox={() => setInboxOpen(true)}
            onDismiss={() => setDismissedIds(new Set(voiceInbox.ideas.map((idea) => idea.id)))}
          />
        )}
      </header>

      <main
        className={currentTab === 'chat' ? 'mobile-shell-main is-chat-tab' : 'mobile-shell-main'}
        role="tabpanel"
        id={`mobile-panel-${currentTab}`}
        aria-labelledby={`mobile-tab-${currentTab}`}
      >
        {activeContent}
      </main>

      <nav className={noteEnabled ? 'mobile-tabbar has-note' : 'mobile-tabbar'} role="tablist" aria-label="모바일 주요 메뉴">
        {resolveMobileTabs(noteEnabled).map((tab) => {
          const isActive = currentTab === tab.id;
          const showBadge = tab.id === 'approvals' && safePendingCount > 0;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`mobile-tab-${tab.id}`}
              aria-controls={`mobile-panel-${tab.id}`}
              aria-selected={isActive}
              className={isActive ? 'mobile-tabbar-item is-active' : 'mobile-tabbar-item'}
              onClick={() => handleSelectTab(tab.id)}
            >
              <span className="mobile-tabbar-icon" aria-hidden="true">{tab.icon}</span>
              <span className="mobile-tabbar-label">{tab.label}</span>
              {showBadge && (
                <span
                  className="mobile-tabbar-badge"
                  aria-label={`미처리 승인 ${safePendingCount}건`}
                >
                  {formatBadgeCount(safePendingCount)}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {projectSheetOpen && (
        <div
          className="mobile-bottom-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="프로젝트 전환"
        >
          <div className="mobile-bottom-sheet">
            <div className="mobile-bottom-sheet-handle" aria-hidden="true" />
            <h2 className="mobile-bottom-sheet-title">프로젝트 전환</h2>
            {projects.length > 0 ? (
              <ul className="mobile-project-list">
                {projects.map((project) => {
                  const isCurrent = project.id === activeProjectId;
                  return (
                    <li key={project.id}>
                      <button
                        type="button"
                        className={isCurrent ? 'mobile-project-option is-active' : 'mobile-project-option'}
                        onClick={() => {
                          setProjectSheetOpen(false);
                          onSelectProject?.(project.id);
                        }}
                      >
                        <span>{project.name}</span>
                        {project.pendingCount !== undefined && project.pendingCount > 0 && (
                          <span className="mobile-tabbar-badge">{formatBadgeCount(project.pendingCount)}</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mobile-bottom-sheet-desc">
                현재 연결된 호스트: {hostLabel ?? '메인 PC'}
              </p>
            )}
            <button
              type="button"
              className="mobile-bottom-sheet-close"
              onClick={() => setProjectSheetOpen(false)}
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {estopSheetOpen && (
        <div
          className="mobile-bottom-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="긴급 정지 확인"
        >
          <div className="mobile-bottom-sheet is-danger">
            <div className="mobile-bottom-sheet-handle" aria-hidden="true" />
            <h2 className="mobile-bottom-sheet-title">E-STOP 긴급 정지 확인</h2>
            <p className="mobile-bottom-sheet-desc">
              {estopActive
                ? '현재 E-STOP이 발동된 상태입니다. 긴급 정지 신호를 다시 전송하거나 해제 절차를 진행할까요?'
                : '실수 방지 확인: 모든 AI 세션을 즉시 중단합니다. 계속하시겠습니까?'}
            </p>
            <div className="mobile-bottom-sheet-actions">
              <button
                type="button"
                className="mobile-bottom-sheet-close"
                onClick={() => setEstopSheetOpen(false)}
              >
                취소
              </button>
              {estopActive ? (
                <>
                  <button
                    type="button"
                    className="mobile-bottom-sheet-danger-btn"
                    onClick={() => handleConfirmEstop(true)}
                  >
                    긴급 정지 다시 보내기
                  </button>
                  <button
                    type="button"
                    className="mobile-bottom-sheet-close"
                    onClick={() => handleConfirmEstop(false)}
                  >
                    긴급 정지 해제
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="mobile-bottom-sheet-danger-btn"
                  onClick={() => handleConfirmEstop(true)}
                >
                  긴급 정지 확정
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {voiceBrainstorm && <VoiceBrainstormSheet {...voiceBrainstorm} variant="mobile" />}
      {voiceInbox && (
        <VoiceIdeaInboxDrawer
          open={inboxOpen}
          ideas={voiceInbox.ideas}
          connected={connected}
          readonly={trustTier === 'readonly'}
          targetProjectName={voiceInbox.targetProjectName}
          onClose={() => setInboxOpen(false)}
          onSendSelected={voiceInbox.onSendSelected}
          onUpdateIdea={voiceInbox.onUpdateIdea}
          onDeleteIdea={voiceInbox.onDeleteIdea}
          onNewVoiceMemo={() => {
            setInboxOpen(false);
            voiceInbox.onNewMemo();
          }}
        />
      )}
      {openDept && (
        <MobileDeptChatSheet
          department={openDept}
          messages={deptMessagesById?.[openDept.id] ?? []}
          trustTier={trustTier}
          autoScroll={autoScroll}
          hasMore={Boolean(hasMoreById?.[openDept.id])}
          onLoadMore={onLoadMore}
          onClose={() => setOpenDeptId(null)}
          onSendDirect={onSendDeptMessage}
          onInterruptTurn={onInterruptDept}
          queuedMessages={queuedMessagesById?.[openDept.id]}
          onQueueAdd={onQueueAdd}
          onQueueEdit={onQueueEdit}
          onQueueRemove={onQueueRemove}
          onQueueSendNow={onQueueSendNow}
          onForceSend={onForceSend}
          designLexiconEnabled={designLexiconEnabled}
          designLexiconPacks={designLexiconPacks}
          onOpenPreviewPath={
            onOpenPreviewPath
              ? (relativePath, kind) => {
                  setOpenDeptId(null);
                  onOpenPreviewPath(relativePath, kind);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
