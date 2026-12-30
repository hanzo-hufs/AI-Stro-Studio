import type { AiId, HubEvent, ReportState } from '../../../contracts/hub-events';
import type { IpcEventChannel, IpcEventMap, PreviewEntry, QueueItem } from '../../../contracts/ipc-channels';
import type { PreviewKind } from '../../../contracts/preview-viewer';
import { archiveClosedStatuses, archiveClosedTaskIds, CLOSED_TASK_STATUSES } from '../hub-watcher/plan-parser';

export { CLOSED_TASK_STATUSES } from '../hub-watcher/plan-parser';

/**
 * 허브 워처 이벤트 → 렌더러용 투영(TASK-019 REQ-1).
 * - 미종결 지시서와 기타 허브 이벤트를 푸시하고 대기열이 바뀌면 queue:changed를 발행한다.
 * - 대기열: 발행된 작업 중 완료 보고(COMPLETE)·검수완료가 아닌 것. AI 순서(claude→codex→gemini→copilot→deepseek) · 작업 번호 순.
 * - 산출물: deliverable.detected를 경로 기준으로 중복 제거하고 최신 감지를 앞에 둔다.
 */
interface TaskRow {
  readonly ai: AiId;
  readonly taskId: string;
  readonly recommendedModel: string | null;
  readonly size: 'S' | 'M' | 'L';
  readonly title?: string;
  /** TASK-097: 지시서 `담당 부서`(없으면 키 없음). 활동 기록·알림을 같은 AI의 여러 Body 중 맞는 부서로 귀속하는 데 쓴다. */
  readonly dept?: string;
  status: string;
  report: ReportState | null;
  overall: '완료' | '부분완료' | '차단됨' | null;
  closed: boolean;
}

const AI_ORDER: Readonly<Record<AiId, number>> = { claude: 0, codex: 1, gemini: 2, copilot: 3, deepseek: 4, grok: 5 };
const REPORT_STATUS: Partial<Record<ReportState, string>> = {
  IN_PROGRESS: '진행중', DRAFT: '진행중', SETTLING: '진행중', STALE: '응답 없음',
  MALFORMED: '보고서 형식 확인 필요',
};

function closedWithReport(status: string | undefined, report: ReportState | null): boolean {
  if (report === 'COMPLETE') return true;
  if (status === undefined) return false;
  return CLOSED_TASK_STATUSES.has(status)
    || ((status === '보고수신' || status === '보완필요') && report !== null && report !== 'ABSENT');
}

function taskNumber(taskId: string): number {
  const m = /^TASK-(\d{3,})(?:-(R|H)(\d+))?$/.exec(taskId);
  if (m === null) return Number.MAX_SAFE_INTEGER;
  const sub = m[3] ? Number(m[3]) : 0;
  return Number(m[1]) * 1000 + (m[2] === 'H' ? 500 + sub : sub);
}

export interface HubProjectionDeps {
  readonly push: <C extends IpcEventChannel>(channel: C, payload: IpcEventMap[C]) => void;
  readonly queueCoalesceMs?: number;
  readonly shouldPublishQueue?: () => boolean;
  readonly bufferInitialIssued?: boolean;
}

export function createHubProjection(deps: HubProjectionDeps) {
  const tasks = new Map<string, TaskRow>();
  // 초기 스캔 순서에 따라 report.state / status.changed가 task.issued보다 먼저 도착할 수 있으므로 보류 상태로 보관한다.
  const earlyReports = new Map<string, { ai: AiId; state: ReportState; overall: '완료' | '부분완료' | '차단됨' | null }>();
  const earlyStatuses = new Map<string, string>();
  // TASK-335: Body 세션에 착수 요청이 실제로 전달된 작업. 보고서 파일이 생기기 전에도 '진행중'으로 보이게 하고 `발행됨` 재도착에 덮이지 않게 한다.
  const dispatchedTasks = new Set<string>();
  let archiveClosed: ReadonlySet<string> = new Set();
  const previews = new Map<string, PreviewEntry>();
  let planRev: number | null = null;
  let queueTimer: ReturnType<typeof setTimeout> | undefined;
  let buffering = deps.bufferInitialIssued ?? false;
  const initialIssued = new Map<string, Extract<HubEvent, { type: 'task.issued' }>>();

  function publishQueue(): void {
    if (buffering || deps.shouldPublishQueue?.() === false) return;
    const delay = deps.queueCoalesceMs ?? 0;
    if (delay <= 0) {
      deps.push('queue:changed', { items: queue() });
    } else if (queueTimer === undefined) {
      queueTimer = setTimeout(() => {
        queueTimer = undefined;
        if (deps.shouldPublishQueue?.() !== false) deps.push('queue:changed', { items: queue() });
      }, delay);
      queueTimer.unref?.();
    }
  }

  function cancelPendingQueue(): void {
    if (queueTimer === undefined) return;
    clearTimeout(queueTimer);
    queueTimer = undefined;
  }

  function queue(): QueueItem[] {
    if (buffering) return [];
    const open = [...tasks.values()].filter((t) => !t.closed && !archiveClosed.has(t.taskId))
      .sort((a, b) => AI_ORDER[a.ai] - AI_ORDER[b.ai] || taskNumber(a.taskId) - taskNumber(b.taskId));
    const position: Record<AiId, number> = { claude: 0, codex: 0, gemini: 0, copilot: 0, deepseek: 0, grok: 0 };
    return open.map((t) => ({
      ai: t.ai, taskId: t.taskId, status: t.status, recommendedModel: t.recommendedModel, position: ++position[t.ai],
      ...(t.title === undefined ? {} : { title: t.title }),
    }));
  }

  /** 이벤트를 반영하고 대기열이 바뀌었으면 true. */
  function apply(event: HubEvent): boolean {
    switch (event.type) {
      case 'task.issued': {
        const prior = tasks.get(event.taskId);
        const earlyReport = earlyReports.get(event.taskId);
        const earlyStatus = earlyStatuses.get(event.taskId);
        const matchedEarlyReport = earlyReport && (earlyReport.ai === event.ai || earlyReport.state === 'COMPLETE') ? earlyReport : undefined;
        const report = prior?.report ?? matchedEarlyReport?.state ?? null;
        const overall = prior?.overall ?? matchedEarlyReport?.overall ?? null;
        const status = prior?.status ?? earlyStatus ?? (report !== null && REPORT_STATUS[report] !== undefined ? REPORT_STATUS[report]! : '발행됨');
        const closed = Boolean(prior?.closed) || closedWithReport(status, report);
        const promoted = !closed && status === '발행됨' && dispatchedTasks.has(event.taskId) ? '진행중' : status;
        if (closed) dispatchedTasks.delete(event.taskId);
        tasks.set(event.taskId, {
          ai: event.ai, taskId: event.taskId, recommendedModel: event.recommendedModel, size: event.size,
          ...(event.dept === undefined ? {} : { dept: event.dept }),
          ...(event.title === undefined ? {} : { title: event.title }),
          status: promoted, report, overall, closed,
        });
        return true;
      }
      case 'report.state': {
        const row = tasks.get(event.taskId);
        if (row === undefined) {
          if (earlyReports.get(event.taskId)?.state === 'COMPLETE' && event.state !== 'COMPLETE') return false;
          earlyReports.set(event.taskId, { ai: event.ai, state: event.state, overall: event.overall ?? null });
          return false;
        }
        if (row.ai !== event.ai && event.state !== 'COMPLETE') return false;
        if (row.report === 'COMPLETE' && event.state !== 'COMPLETE') return false;
        row.report = event.state;
        row.overall = event.overall ?? null;
        if (closedWithReport(row.status, event.state)) { row.closed = true; dispatchedTasks.delete(event.taskId); }
        else if (REPORT_STATUS[event.state] !== undefined && !row.closed) row.status = REPORT_STATUS[event.state]!;
        return true;
      }
      case 'status.changed': {
        if (Number.isSafeInteger(event.rev) && event.rev >= 1 && (planRev === null || event.rev > planRev)) planRev = event.rev;
        const row = tasks.get(event.taskId);
        if (row === undefined) {
          earlyStatuses.set(event.taskId, event.to);
          return false;
        }
        // 착수가 확인된 미종결 작업에 `발행됨`이 다시 오면 '진행중'을 유지한다. 보완필요·보고수신 등 다른 전이는 그대로 반영하고 착수 기록을 비운다.
        if (event.to === '발행됨' && dispatchedTasks.has(event.taskId) && !row.closed) return false;
        row.status = event.to;
        if (closedWithReport(event.to, row.report)) row.closed = true;
        if (row.closed || event.to !== '진행중') dispatchedTasks.delete(event.taskId);
        return true;
      }
      case 'deliverable.detected': {
        const localhost = event.origin === 'localhost-url' || /^https?:\/\//i.test(event.path);
        const entry: PreviewEntry = {
          source: localhost
            ? { type: 'localhost', url: event.path, kind: 'web' }
            : { type: 'file', path: event.path, kind: event.kind, sizeBytes: event.sizeBytes, mime: null },
          sourceTaskId: event.sourceTaskId,
          detectedAt: event.detectedAt,
        };
        const key = event.path.toLowerCase();
        previews.delete(key);
        previews.set(key, entry);
        return false;
      }
      default:
        return false;
    }
  }

  return {
    handle(event: HubEvent): void {
      const archived = archiveClosedTaskIds(event);
      if (archived !== undefined) {
        const statuses = archiveClosedStatuses(event) ?? new Map();
        const previous = archiveClosed;
        archiveClosed = archived;
        let changed = false;
        for (const row of tasks.values()) {
          const nowClosed = archived.has(row.taskId);
          const wasClosed = previous.has(row.taskId) || row.closed;
          if (nowClosed && !row.closed) {
            const to = statuses.get(row.taskId) ?? row.status;
            const from = row.status;
            row.status = CLOSED_TASK_STATUSES.has(to) ? to : row.status;
            row.closed = true;
            dispatchedTasks.delete(row.taskId);
            if (!previous.has(row.taskId)) {
              deps.push('hub:event', {
                type: 'status.changed', taskId: row.taskId, from, to: row.status, rev: planRev ?? 0,
              });
            }
            changed = true;
          } else if (!nowClosed && previous.has(row.taskId) && row.report !== 'COMPLETE') {
            // 아카이브 멤버십으로만 닫힌 행은 상태 문자열이 검수완료여도 해제한다.
            // (닫을 때 row.status를 아카이브 값으로 바꿔 두면 closedWithReport가 영원히 true가 된다.)
            row.closed = false;
            changed = true;
          } else if (nowClosed !== wasClosed) {
            changed = true;
          }
        }
        if (changed || [...previous].some((id) => !archived.has(id)) || [...archived].some((id) => !previous.has(id))) {
          publishQueue();
        }
        return;
      }
      const changed = apply(event);
      if (event.type === 'task.issued') {
        if (buffering) {
          initialIssued.set(event.taskId, event);
          return;
        }
        if (tasks.get(event.taskId)?.closed || archiveClosed.has(event.taskId)) {
          if (changed) publishQueue();
          return;
        }
      }
      deps.push('hub:event', event);
      if (changed) publishQueue();
    },
    flushInitialIssued(): void {
      if (!buffering) return;
      buffering = false;
      for (const [taskId, event] of initialIssued) {
        const row = tasks.get(taskId);
        if (row && !row.closed && !archiveClosed.has(taskId)) deps.push('hub:event', event);
      }
      initialIssued.clear();
      if (queue().length > 0) publishQueue();
    },
    queue,
    /** TASK-335: Body 세션에 착수 요청이 전달된 작업을 기록한다. 이미 등록된 `발행됨` 행은 즉시 '진행중'으로 올리고 대기열 변경을 푸시한다. */
    markDispatched(taskId: string): void {
      const row = tasks.get(taskId);
      if (row?.closed === true || archiveClosed.has(taskId)) return;
      dispatchedTasks.add(taskId);
      if (row !== undefined && row.status === '발행됨') {
        row.status = '진행중';
        publishQueue();
      }
    },
    clearDispatched(taskId: string): void {
      dispatchedTasks.delete(taskId);
    },
    previews(kinds?: readonly PreviewKind[]): PreviewEntry[] {
      const newest = [...previews.values()].reverse();
      return kinds === undefined ? newest : newest.filter((p) => kinds.includes(p.source.kind));
    },
    planRev: (): number | null => planRev,
    task(taskId: string) {
      const row = tasks.get(taskId);
      return row === undefined ? null : {
        ai: row.ai, size: row.size, report: row.report, overall: row.overall, status: row.status,
        ...(row.dept === undefined ? {} : { dept: row.dept }), ...(row.title === undefined ? {} : { title: row.title }),
      };
    },
    reportState: (taskId: string): ReportState | null => tasks.get(taskId)?.report ?? earlyReports.get(taskId)?.state ?? null,
    isClosed: (taskId: string): boolean => {
      if (archiveClosed.has(taskId)) return true;
      const row = tasks.get(taskId);
      if (row !== undefined) return row.closed;
      return closedWithReport(earlyStatuses.get(taskId), earlyReports.get(taskId)?.state ?? null);
    },
    cancelPendingQueue,
    reset(): void {
      cancelPendingQueue();
      tasks.clear();
      initialIssued.clear();
      buffering = deps.bufferInitialIssued ?? false;
      earlyReports.clear();
      earlyStatuses.clear();
      dispatchedTasks.clear();
      archiveClosed = new Set();
      previews.clear();
      planRev = null;
    },
  };
}

export type HubProjection = ReturnType<typeof createHubProjection>;
