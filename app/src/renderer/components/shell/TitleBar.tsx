import type { ProjectSummary } from '../../../../contracts/ipc-channels';
import type { BgStatusMap } from '../../logic/bg-status';
import { t, type AppLanguage } from '../../logic/i18n';
import { sanitizeDisplayText } from '../../logic/readable';
import { APP_VERSION, formatDisplayVersion } from '../../logic/settings';

export interface OtherBgSummary {
  readonly approvalTotal: number;
  readonly busyTotal: number;
  readonly priorityProjectId: string | null;
  readonly priorityProjectName: string | null;
  readonly kind: 'approval' | 'busy' | null;
}

export function summarizeOtherProjectsBg(
  bgStatusMap: BgStatusMap | undefined,
  projects: readonly ProjectSummary[] | undefined,
  activeId: string | null | undefined,
): OtherBgSummary {
  if (!bgStatusMap) {
    return { approvalTotal: 0, busyTotal: 0, priorityProjectId: null, priorityProjectName: null, kind: null };
  }
  const projectList = projects ?? [];
  const nameMap = new Map(projectList.map((p) => [p.id, p.name] as const));
  let approvalTotal = 0;
  let busyTotal = 0;
  let bestApprovalId: string | null = null;
  let bestApprovalCount = 0;
  let bestBusyId: string | null = null;
  let bestBusyCount = 0;

  for (const [projectId, status] of Object.entries(bgStatusMap)) {
    if (projectId === activeId) continue;
    if (status.approvalCount > 0) {
      approvalTotal += status.approvalCount;
      if (status.approvalCount > bestApprovalCount) {
        bestApprovalCount = status.approvalCount;
        bestApprovalId = projectId;
      }
    }
    if (status.busyCount > 0) {
      busyTotal += status.busyCount;
      if (status.busyCount > bestBusyCount) {
        bestBusyCount = status.busyCount;
        bestBusyId = projectId;
      }
    }
  }

  if (bestApprovalId !== null) {
    return {
      approvalTotal,
      busyTotal,
      priorityProjectId: bestApprovalId,
      priorityProjectName: nameMap.get(bestApprovalId) ?? bestApprovalId,
      kind: 'approval',
    };
  }
  if (bestBusyId !== null) {
    return {
      approvalTotal,
      busyTotal,
      priorityProjectId: bestBusyId,
      priorityProjectName: nameMap.get(bestBusyId) ?? bestBusyId,
      kind: 'busy',
    };
  }
  return { approvalTotal: 0, busyTotal: 0, priorityProjectId: null, priorityProjectName: null, kind: null };
}

interface Props {
  readonly projectName: string;
  readonly lang?: AppLanguage;
  readonly bgStatusMap?: BgStatusMap;
  readonly projects?: readonly ProjectSummary[];
  readonly activeId?: string | null;
  readonly onSelectProject?: (id: string) => void;
  /** WCAG 3.2.6 일관된 도움말 진입점(선택 콜백). */
  readonly onOpenHelp?: () => void;
}

export function TitleBar({
  projectName,
  lang = 'ko',
  bgStatusMap,
  projects,
  activeId = null,
  onSelectProject,
  onOpenHelp,
}: Props) {
  const name = sanitizeDisplayText(projectName, 48);
  const bg = summarizeOtherProjectsBg(bgStatusMap, projects, activeId);
  const badgeLabel = bg.kind === 'approval'
    ? `${t(lang, 'titlebar.bg.approval')} ${bg.approvalTotal}`
    : bg.kind === 'busy'
      ? `${t(lang, 'titlebar.bg.busy')} ${bg.busyTotal}`
      : null;
  const badgeTitle = bg.priorityProjectName ? `${badgeLabel} · ${bg.priorityProjectName}` : badgeLabel ?? undefined;

  return (
    <header className="title-bar" aria-label={t(lang, 'titlebar.aria')}>
      <div className="title-bar-brand">
        <span className="title-bar-logo" aria-hidden="true">A</span>
        <span className="title-bar-app">AI-Stro</span>
        {APP_VERSION && <span className="small muted">{formatDisplayVersion(APP_VERSION, 'beta')}</span>}
        <span className="title-bar-divider" aria-hidden="true" />
        <span className="title-bar-project" title={name}>{name}</span>
      </div>
      <div className="title-bar-right">
        {badgeLabel !== null && bg.priorityProjectId !== null && (
          <button
            type="button"
            className={`title-bar-bg-badge is-${bg.kind}`}
            title={badgeTitle}
            aria-label={badgeTitle}
            onClick={() => onSelectProject?.(bg.priorityProjectId!)}
          >
            <span className="title-bar-bg-dot" aria-hidden="true" />
            <span>{badgeLabel}</span>
          </button>
        )}
        {onOpenHelp && (
          <button
            type="button"
            className="btn btn-sm btn-ghost title-bar-help-btn"
            aria-label={lang === 'en' ? 'Help' : '도움말 열기'}
            title={lang === 'en' ? 'Help & User Guide' : '도움말 · 사용 가이드 열기'}
            onClick={onOpenHelp}
          >
            ?
          </button>
        )}
      </div>
      <div className="title-bar-controls-space" aria-hidden="true" />
    </header>
  );
}
