/**
 * AI-Stro Beta 2.0.0 모바일 전용 가로/세로 반응형 2D 오피스 (`DEC-33` 인라인 스타일·문자열 이벤트 0건)
 * 근거: DEC-563 · DEC-565 · docs/design/v2.0/mobile-office-view-draft.html
 */
import { useState } from 'react';
import type { CliId } from '../../../../contracts/cli-adapter';
import type { SessionState } from '../../../../contracts/hub-events';
import type { BotConditionTier } from '../../../../contracts/ipc-channels';
import { SESSION_STATE_VIEW, type Tone } from '../../logic/readable';
import '../../styles/office.css';
import { PixelBot } from '../office/PixelBot';

export type MobileOfficeOrientation = 'auto' | 'portrait' | 'landscape';
export type MobileOfficeDeskStatus = 'running' | 'idle' | 'waiting' | 'error' | 'exhausted';

export interface MobileOfficeDesk {
  readonly id: string;
  readonly name: string;
  readonly role: 'Head' | 'Body';
  readonly department: string;
  readonly cliLabel?: string;
  readonly cli?: CliId;
  readonly tier?: BotConditionTier;
  readonly boostCount?: number;
  readonly apiZombie?: boolean;
  readonly speechText?: string;
  readonly status: MobileOfficeDeskStatus;
  readonly taskId?: string | null;
  readonly taskSummary?: string;
  readonly remainingPct?: number | null;
  /** 메인 PC의 원본 세션 상태. `undefined`면 `status`만으로 그리고, `null`이고 세션 ID도 없으면 미시작이다. */
  readonly sessionState?: SessionState | null;
  readonly sessionId?: string | null;
}

export interface MobileOfficeViewProps {
  readonly desks: readonly MobileOfficeDesk[];
  readonly selectedDeskId?: string | null;
  readonly orientationMode?: MobileOfficeOrientation;
  readonly onOrientationChange?: (mode: MobileOfficeOrientation) => void;
  readonly onSelectDesk?: (deskId: string) => void;
  readonly floorLabel?: string;
}

export const MOBILE_OFFICE_STATUS_LABEL: Readonly<Record<MobileOfficeDeskStatus, string>> = {
  running: '가동 중',
  idle: '대기',
  waiting: '승인 대기',
  error: '오류',
  exhausted: '방전',
};

const DEFAULT_SPEECH_BY_STATUS: Readonly<Record<MobileOfficeDeskStatus, string>> = {
  running: '가동 중',
  idle: '대기',
  waiting: '승인 대기',
  error: '주의!',
  exhausted: '주의!',
};

export type MobileSessionTone = 'work' | 'ready' | 'warn' | 'err' | 'accent' | 'idle';

export interface MobileDeskBadge {
  readonly label: string;
  /** 태블릿 상태 점과 같은 색 의미. 원본 세션 상태가 없으면 비워 기존 상태 클래스 색을 쓴다. */
  readonly tone?: MobileSessionTone;
  /** 모니터·말풍선·봇 동작·요약 숫자에 쓰는 상태. */
  readonly status: MobileOfficeDeskStatus;
}

const TONE_BY_PC: Readonly<Record<Tone, MobileSessionTone>> = {
  run: 'work', done: 'ready', warn: 'warn', err: 'err', accent: 'accent', muted: 'idle',
};

const STATUS_BY_TONE: Readonly<Record<MobileSessionTone, MobileOfficeDeskStatus>> = {
  work: 'running', ready: 'idle', warn: 'waiting', err: 'error', accent: 'idle', idle: 'idle',
};

/** PC `SESSION_STATE_VIEW`로 부서 상태 점·라벨을 정한다. 승인 대기 라벨은 PC 2D 오피스 말풍선과 같다. */
export function resolveMobileDeskBadge(
  desk: Pick<MobileOfficeDesk, 'status' | 'sessionState' | 'sessionId'>,
): MobileDeskBadge {
  const fallback = { label: MOBILE_OFFICE_STATUS_LABEL[desk.status], status: desk.status };
  if (desk.sessionState === undefined) return fallback;
  if (desk.sessionState === null) {
    return desk.sessionId ? fallback : { label: '미시작', tone: 'idle', status: 'idle' };
  }
  const view = SESSION_STATE_VIEW[desk.sessionState];
  const tone = TONE_BY_PC[view.tone];
  return {
    label: desk.sessionState === 'AWAITING_USER_TUI' ? '승인 대기' : view.label,
    tone,
    status: STATUS_BY_TONE[tone],
  };
}

export function inferMobileDeskCli(desk: Pick<MobileOfficeDesk, 'cli' | 'cliLabel' | 'name'>): CliId {
  if (desk.cli) return desk.cli;
  const hint = `${desk.cliLabel ?? ''} ${desk.name}`.toLowerCase();
  if (hint.includes('claude')) return 'claude';
  if (hint.includes('codex') || hint.includes('gpt')) return 'codex';
  if (hint.includes('copilot')) return 'copilot';
  if (hint.includes('deepseek')) return 'deepseek';
  if (hint.includes('grok')) return 'grok';
  if (hint.includes('agy') || hint.includes('gemini')) return 'agy';
  return 'agy';
}

export function inferMobileDeskTier(desk: Pick<MobileOfficeDesk, 'tier' | 'status'>): BotConditionTier {
  if (desk.tier) return desk.tier;
  if (desk.status === 'exhausted') return 'exhausted';
  if (desk.status === 'error') return 'overheated';
  if (desk.status === 'waiting') return 'tired';
  return 'fresh';
}

function formatQuotaLabel(remainingPct: number | null | undefined): string | null {
  if (typeof remainingPct !== 'number' || Number.isNaN(remainingPct)) return null;
  return `${Math.max(0, Math.min(100, Math.round(remainingPct)))}%`;
}

export function MobileOfficeView({
  desks,
  selectedDeskId = null,
  orientationMode = 'auto',
  onOrientationChange,
  onSelectDesk,
  floorLabel = '모바일 2D 오피스',
}: MobileOfficeViewProps) {
  const [manualOrientation, setManualOrientation] = useState<MobileOfficeOrientation | null>(null);
  const effectiveOrientation: MobileOfficeOrientation =
    orientationMode !== 'auto' ? orientationMode : (manualOrientation ?? 'auto');
  const isLandscape = effectiveOrientation === 'landscape';

  const handleToggleOrientation = () => {
    const next: MobileOfficeOrientation = isLandscape ? 'portrait' : 'landscape';
    if (orientationMode === 'auto') {
      setManualOrientation(next);
    }
    onOrientationChange?.(next);
  };

  const heads = desks.filter((desk) => desk.role === 'Head');
  const bodies = desks.filter((desk) => desk.role === 'Body');
  const statuses = desks.map((desk) => resolveMobileDeskBadge(desk).status);
  const runningCount = statuses.filter((status) => status === 'running').length;
  const waitingCount = statuses.filter((status) => status === 'waiting').length;
  const alertCount = statuses.filter((status) => status === 'error' || status === 'exhausted').length;

  const renderDeskCard = (desk: MobileOfficeDesk) => {
    const isSelected = selectedDeskId === desk.id;
    const quotaText = formatQuotaLabel(desk.remainingPct);
    const cli = inferMobileDeskCli(desk);
    const badge = resolveMobileDeskBadge(desk);
    const { status } = badge;
    const tier = inferMobileDeskTier({ tier: desk.tier, status });
    const speechText = desk.speechText?.trim() || (badge.tone ? badge.label : DEFAULT_SPEECH_BY_STATUS[status]);
    const cardClass = [
      'mobile-office-desk',
      desk.role === 'Head' ? 'is-head' : 'is-body',
      `is-status-${status}`,
      isSelected ? 'is-selected' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <button
        key={desk.id}
        type="button"
        className={cardClass}
        onClick={() => onSelectDesk?.(desk.id)}
        aria-pressed={isSelected}
      >
        <div className="mobile-office-pixel-room">
          <span className="mobile-office-pixel-desk" aria-hidden="true" />
          <span className={`mobile-office-pixel-monitor is-${status}`} aria-hidden="true" />
          <svg viewBox="0 0 16 16" className="mobile-office-pixel-svg" aria-hidden="true">
            <PixelBot
              cli={cli}
              tier={tier}
              working={status === 'running'}
              animated={status === 'running'}
              label={desk.name}
              boostCount={desk.boostCount}
              apiZombie={desk.apiZombie}
            />
          </svg>
          <span className={`mobile-office-speech-bubble is-${status}`}>{speechText}</span>
        </div>

        <div className="mobile-office-desk-head">
          <span className={`mobile-office-pulse is-${status}`} data-tone={badge.tone} aria-hidden="true" />
          <span className="mobile-office-desk-role">{desk.role === 'Head' ? 'HEAD 지휘실' : desk.department}</span>
          <span className={`mobile-office-status-pill is-${status}`} data-tone={badge.tone}>{badge.label}</span>
        </div>

        <div className="mobile-office-desk-name">{desk.name}</div>

        <div className="mobile-office-desk-meta">
          {desk.cliLabel && <span className="mobile-office-cli-chip">{desk.cliLabel}</span>}
          {desk.taskId && <span className="mobile-office-task-id">{desk.taskId}</span>}
          {quotaText && <span className="mobile-office-quota-chip">{quotaText}</span>}
        </div>

        {desk.taskSummary && <p className="mobile-office-task-summary">{desk.taskSummary}</p>}
      </button>
    );
  };

  return (
    <section
      className={`mobile-office-view is-orientation-${effectiveOrientation}`}
      data-orientation={effectiveOrientation}
      aria-label="모바일 2D 오피스"
    >
      <header className="mobile-office-toolbar">
        <div className="mobile-office-title-group">
          <h2 className="mobile-office-title">{floorLabel}</h2>
          <span className="mobile-office-count">
            가동 {runningCount} / {desks.length}
          </span>
        </div>
        <button
          type="button"
          className="mobile-office-orient-btn"
          onClick={handleToggleOrientation}
          aria-pressed={isLandscape}
        >
          {isLandscape ? '↔ 세로 보기' : '↔ 가로 보기'}
        </button>
      </header>

      <div className="mobile-office-floor">
        <div className="mobile-office-war-room" aria-label="Head 지휘실">
          <div className="mobile-office-zone-label">지휘실 (War Room)</div>
          {heads.length > 0 ? (
            <div className="mobile-office-head-list">{heads.map(renderDeskCard)}</div>
          ) : (
            <div className="mobile-office-empty">배치된 Head 세션이 없습니다.</div>
          )}
        </div>

        <div className="mobile-office-workstations" aria-label="부서 워크스테이션">
          <div className="mobile-office-zone-label">부서 워크스테이션 ({bodies.length})</div>
          {bodies.length > 0 ? (
            <div className="mobile-office-desks">{bodies.map(renderDeskCard)}</div>
          ) : (
            <div className="mobile-office-empty">배치된 부서 실무진 세션이 없습니다.</div>
          )}
        </div>
      </div>

      <footer className="mobile-office-summary-bar" role="status" aria-label="실시간 오피스 요약">
        <span className="mobile-office-summary-item is-running">가동 {runningCount}</span>
        <span className="mobile-office-summary-item is-waiting">승인 대기 {waitingCount}</span>
        <span className="mobile-office-summary-item is-alert">주의 {alertCount}</span>
      </footer>
    </section>
  );
}
