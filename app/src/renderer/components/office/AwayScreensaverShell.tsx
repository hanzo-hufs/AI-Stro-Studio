/**
 * TASK-375(DEC-513): 자리비움 전체화면 2D 오피스 화면보호기 셸.
 * - 정본 UX: docs/design/v1.9/away-office-screensaver-v2-draft.html (27f4d4d)
 * - 가짜 봇을 새로 그리지 않고 실제 <OfficeView />와 실제 Head <SessionStage />를 ReactNode 슬롯으로 주입·재사용한다.
 * - DEC-33 준수: 인라인 스타일 속성 0건, CSS 클래스와 data-* 속성만 사용한다.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { isEditableElement } from '../../logic/shortcuts';
import { usePageVisible } from '../../logic/visibility';

export type AmbientTimeBucket = 'day' | 'sunset' | 'night';

export type AwayScreensaverBotStatusTone = 'work' | 'ready' | 'warn' | 'err' | 'muted';

export interface AwayScreensaverBotPopupData {
  readonly key: string;
  readonly dept: string;
  readonly rankLabel: string;
  readonly cliLabel: string;
  readonly modelLabel: string;
  readonly statusLabel: string;
  readonly statusTone: AwayScreensaverBotStatusTone;
  readonly taskSummary?: string | null;
  readonly quotaSummary?: string | null;
  readonly actingLabel?: string | null;
}

export interface AwayScreensaverShellProps {
  readonly projectName: string;
  readonly awayStartedAt: string | null | undefined;
  readonly busyCount: number;
  readonly totalCount: number;
  readonly estop: boolean;
  readonly officeContent: ReactNode;
  readonly headChatContent?: ReactNode;
  readonly renderHeadChat?: (visible: boolean) => ReactNode;
  readonly headLabel?: string;
  readonly headStatusLabel?: string;
  readonly headThinking?: boolean;
  readonly headUnreadCount?: number;
  readonly defaultHeadOpen?: boolean;
  readonly defaultHeadPinned?: boolean;
  readonly defaultDimmed?: boolean;
  readonly modalOpen?: boolean;
  readonly approvalModalOpen?: boolean;
  readonly approvalCount?: number;
  readonly approvalContent?: ReactNode;
  readonly onCloseApprovalModal?: () => void;
  readonly botPopup?: AwayScreensaverBotPopupData | null;
  readonly onCloseBotPopup?: () => void;
  readonly onOpenBotChat?: (key: string) => void;
  readonly onTemporaryExit: () => void;
  readonly onExitAway: () => void;
  readonly onToggleEstop: (next: boolean) => void;
}

/** 로컬 시각을 2자리 0채움 HH:MM 문자열로 반환한다. */
export function formatClockHHMM(now: Date): string {
  if (Number.isNaN(now.getTime())) return '00:00';
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** startedAt부터 nowMs까지 경과 시간을 MM:SS 또는 1시간 이상 시 H:MM:SS로 반환한다. */
export function formatAwayElapsed(startedAt: string | null | undefined, nowMs: number): string {
  if (!startedAt || !Number.isFinite(nowMs)) return '00:00';
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return '00:00';
  const totalSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 로컬 시(0~23)를 앰비언트 배경 시간대 버킷으로 매핑한다. */
export function resolveAmbientTimeBucket(hour: number): AmbientTimeBucket {
  if (hour >= 7 && hour < 17) return 'day';
  if (hour >= 17 && hour < 20) return 'sunset';
  return 'night';
}

/** 자리비움 화면보호기를 표시해야 하는지 판정한다. */
export function shouldShowAwayScreensaver(
  awayActive: boolean,
  hasProject: boolean,
  showSetupSession: boolean,
  dismissedTemporarily: boolean,
): boolean {
  return awayActive && hasProject && !showSetupSession && !dismissedTemporarily;
}

export function AwayScreensaverShell({
  projectName,
  awayStartedAt,
  busyCount,
  totalCount,
  estop,
  officeContent,
  headChatContent,
  renderHeadChat,
  headLabel = '지휘실 (Head)',
  headStatusLabel = '대기 중',
  headThinking = false,
  headUnreadCount = 0,
  defaultHeadOpen = false,
  defaultHeadPinned = true,
  defaultDimmed = false,
  modalOpen = false,
  approvalModalOpen = false,
  approvalCount = 0,
  approvalContent,
  onCloseApprovalModal,
  botPopup,
  onCloseBotPopup,
  onOpenBotChat,
  onTemporaryExit,
  onExitAway,
  onToggleEstop,
}: AwayScreensaverShellProps) {
  const pageVisible = usePageVisible();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [headOpen, setHeadOpen] = useState<boolean>(defaultHeadOpen);
  const [headPinned, setHeadPinned] = useState<boolean>(defaultHeadPinned);
  const [dimmed, setDimmed] = useState<boolean>(defaultDimmed);

  useEffect(() => {
    if (!pageVisible) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [pageVisible]);

  const approvalVisible = approvalModalOpen && Boolean(approvalContent);
  const botPopupVisible = Boolean(botPopup) && !approvalVisible;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (modalOpen || event.defaultPrevented || event.isComposing) return;
      const key = event.key.toLowerCase();
      if (approvalVisible) {
        if (key === 'escape') {
          event.preventDefault();
          event.stopPropagation();
          onCloseApprovalModal?.();
        }
        return;
      }
      if (botPopupVisible && key === 'escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseBotPopup?.();
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'h') {
        event.preventDefault();
        setHeadOpen((prev) => !prev);
        return;
      }
      if (key === 'escape' && headOpen && !isEditableElement(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        setHeadOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [headOpen, modalOpen, approvalVisible, onCloseApprovalModal, botPopupVisible, onCloseBotPopup]);

  const nowDate = new Date(nowMs);
  const clockText = formatClockHHMM(nowDate);
  const [clockHour, clockMinute] = clockText.split(':');
  const elapsedText = formatAwayElapsed(awayStartedAt, nowMs);
  const timeBucket = resolveAmbientTimeBucket(nowDate.getHours());
  const safeUnread = headUnreadCount > 0 ? Math.min(99, headUnreadCount) : 0;

  return (
    <section
      className="away-ss-root"
      role="region"
      aria-label="자리비움 오피스 화면보호기"
      data-head-open={headOpen ? 'true' : 'false'}
      data-head-pinned={headPinned ? 'true' : 'false'}
      data-dimmed={dimmed ? 'true' : 'false'}
      data-time-bucket={timeBucket}
    >
      <div className="away-ss-stage-area">
        <div className="away-ss-ambient-horizon" aria-hidden="true" />
        <div className="away-ss-ambient-glow" aria-hidden="true" />
        <div className="away-ss-stage-frame">
          {officeContent}
        </div>
      </div>

      <div className="away-ss-dim-layer" aria-hidden="true" />

      <header className="away-ss-hud" aria-label="자리비움 상태 요약">
        <div className="away-ss-clock" aria-label={`현재 시각 ${clockText}`}>
          <span>{clockHour}</span>
          <span className="away-ss-clock-colon" aria-hidden="true">:</span>
          <span>{clockMinute}</span>
        </div>
        <div className="away-ss-hud-divider" aria-hidden="true" />
        <div className="away-ss-hud-meta">
          <div className="away-ss-hud-away-line">
            <span>🌙 자리비움 중 · 경과</span>
            <span className="away-ss-elapsed">{elapsedText}</span>
          </div>
          <div className="away-ss-hud-status-line">
            <span>{projectName}</span>
            <span aria-hidden="true"> · </span>
            <span>작업 중 {busyCount}/{totalCount}팀</span>
          </div>
        </div>
      </header>

      <div className="away-ss-actions" role="toolbar" aria-label="화면보호기 빠른 제어">
        <button
          type="button"
          className={`away-ss-btn${dimmed ? ' is-active' : ''}`}
          aria-pressed={dimmed}
          onClick={() => setDimmed((prev) => !prev)}
        >
          야간 디밍
        </button>
        <button
          type="button"
          className="away-ss-btn"
          onClick={onTemporaryExit}
        >
          일반 화면
        </button>
        <button
          type="button"
          className="away-ss-btn away-ss-btn--wake"
          onClick={onExitAway}
        >
          자리비움 해제
        </button>
        <button
          type="button"
          className={`away-ss-btn away-ss-btn--estop${estop ? ' is-stopped' : ''}`}
          aria-pressed={estop}
          onClick={() => onToggleEstop(!estop)}
        >
          {estop ? 'E-STOP 해제' : 'E-STOP'}
        </button>
      </div>

      <button
        type="button"
        className="away-ss-edge-tab"
        aria-label="지휘실 Head 미니 대화창 열기"
        aria-expanded={headOpen}
        aria-controls="away-ss-head-drawer"
        title="지휘실 열기 (Alt+H)"
        onClick={() => setHeadOpen(true)}
      >
        <span
          className={`away-ss-edge-dot${headThinking ? ' is-thinking' : ''}`}
          aria-hidden="true"
        />
        <span className="away-ss-edge-icon" aria-hidden="true">💬</span>
        <span className="away-ss-edge-label">지휘실</span>
        {safeUnread > 0 && (
          <span className="away-ss-edge-unread" aria-label={`미확인 ${safeUnread}건`}>
            {safeUnread}
          </span>
        )}
      </button>

      <aside
        id="away-ss-head-drawer"
        className="away-ss-head-drawer"
        aria-label="지휘실 Head 미니 대화창"
        aria-hidden={!headOpen}
        inert={!headOpen}
      >
        <div className="away-ss-head-top">
          <div className="away-ss-head-title-wrap">
            <span
              className={`away-ss-head-dot${headThinking ? ' is-thinking' : ''}`}
              aria-hidden="true"
            />
            <strong className="away-ss-head-title">{headLabel}</strong>
            <span className="away-ss-head-status">{headStatusLabel}</span>
          </div>
          <div className="away-ss-head-top-btns">
            <button
              type="button"
              className={`away-ss-panel-btn${headPinned ? ' is-active' : ''}`}
              aria-pressed={headPinned}
              onClick={() => setHeadPinned((prev) => !prev)}
            >
              {headPinned ? '📌 옆에 고정' : '오버레이'}
            </button>
            <button
              type="button"
              className="away-ss-panel-btn"
              aria-label="지휘실 대화창 접기"
              onClick={() => setHeadOpen(false)}
            >
              접기 ▸
            </button>
          </div>
        </div>
        <div className="away-ss-head-body">
          {renderHeadChat?.(headOpen) ?? headChatContent ?? (
            <div className="away-ss-head-empty">
              활성 Head 세션이 없어 미니 대화창을 표시할 수 없습니다.
            </div>
          )}
        </div>
      </aside>

      {botPopupVisible && botPopup && (
        <div
          className="away-ss-bot-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) onCloseBotPopup?.();
          }}
        >
          <div
            className="away-ss-bot-card"
            role="dialog"
            aria-modal="true"
            aria-label="봇 간략 정보"
          >
            <div className="away-ss-bot-head">
              <div className="away-ss-bot-id">
                <strong className="away-ss-bot-dept">{botPopup.dept}</strong>
                <span className="away-ss-bot-meta">
                  {botPopup.rankLabel} · {botPopup.cliLabel}
                </span>
              </div>
              <span className={`away-ss-bot-status tone-${botPopup.statusTone}`}>
                {botPopup.statusLabel}
              </span>
            </div>
            <div className="away-ss-bot-body">
              <div className="away-ss-bot-row">
                <span className="away-ss-bot-label">모델</span>
                <span className="away-ss-bot-val away-ss-bot-mono">{botPopup.modelLabel}</span>
              </div>
              {botPopup.actingLabel && (
                <div className="away-ss-bot-acting">{botPopup.actingLabel}</div>
              )}
              <div className="away-ss-bot-task">
                <span className="away-ss-bot-label">현재 상태</span>
                <p className="away-ss-bot-task-text">{botPopup.taskSummary || '대기 중'}</p>
              </div>
              {botPopup.quotaSummary && (
                <div className="away-ss-bot-row">
                  <span className="away-ss-bot-label">남은 한도</span>
                  <span className="away-ss-bot-val away-ss-bot-mono">{botPopup.quotaSummary}</span>
                </div>
              )}
            </div>
            <div className="away-ss-bot-foot">
              <button
                type="button"
                className="away-ss-bot-btn away-ss-bot-btn--primary"
                onClick={() => onOpenBotChat?.(botPopup.key)}
              >
                💬 채팅 열기
              </button>
              <button
                type="button"
                className="away-ss-bot-btn"
                onClick={() => onCloseBotPopup?.()}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {approvalVisible && (
        <div
          className="away-ss-approval-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) onCloseApprovalModal?.();
          }}
        >
          <div
            className="away-ss-approval-modal"
            role="dialog"
            aria-modal="true"
            aria-label="통합 컨펌함 팝업"
          >
            <div className="away-ss-approval-header">
              <strong className="away-ss-approval-title">✅ 통합 컨펌함</strong>
              {approvalCount > 0 && (
                <span className="away-ss-approval-count" aria-label={`미결 ${approvalCount}건`}>
                  {approvalCount}
                </span>
              )}
              <button
                type="button"
                className="away-ss-panel-btn away-ss-approval-close"
                onClick={() => onCloseApprovalModal?.()}
              >
                닫기
              </button>
            </div>
            <div className="away-ss-approval-body">{approvalContent}</div>
          </div>
        </div>
      )}
    </section>
  );
}
