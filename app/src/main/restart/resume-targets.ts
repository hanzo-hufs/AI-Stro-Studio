/**
 * TASK-234: 종료 사이드카와 재시작 점검 결과를 작업 ID 기준으로 합친다.
 * 이미 완료·검수완료·취소·대체된 작업은 빼고, Head 인계 본문만 만든다(자동 재개는 하지 않는다).
 */
import { createHash } from 'node:crypto';
import type { ReportState } from '../../../contracts/hub-events';
import { taskIdPattern } from '../hub-watcher/markdown';
import type { RestartCheckReport } from './report';
import type { RestartItem, RestartTask } from './scan';
import type { ResumeSidecar, ResumeSidecarItem } from '../shutdown/resume-sidecar';

const CLOSED = new Set(['검수완료', '취소됨', '대체됨', '완료']);
const SCAN_RESUME_TYPES = new Set(['unfinishedReport', 'interruptedTurn']);

export interface ResumeTarget {
  readonly taskId: string;
  readonly ai: string;
  readonly dept: string;
  readonly position: string;
  readonly source: string;
}

export function isResumeClosed(taskId: string, statusRows: readonly { readonly id: string; readonly state: string }[],
  reports: ReadonlyMap<string, ReportState>): boolean {
  if ((reports.get(taskId) ?? 'ABSENT') === 'COMPLETE') return true;
  const state = statusRows.find(row => row.id === taskId)?.state ?? '';
  return CLOSED.has(state);
}

function fromSidecar(item: ResumeSidecarItem): ResumeTarget | null {
  if (item.taskId === null || !taskIdPattern.test(item.taskId)) return null;
  return { taskId: item.taskId, ai: item.ai, dept: item.dept, position: item.position, source: item.source };
}

export function mergeResumeTargets(input: {
  readonly sidecar: ResumeSidecar | null;
  readonly scan: readonly RestartItem[];
  readonly tasks?: readonly RestartTask[];
  readonly statusRows: readonly { readonly id: string; readonly state: string }[];
  readonly reports: ReadonlyMap<string, ReportState>;
}): ResumeTarget[] {
  const byId = new Map<string, ResumeTarget>();
  const closed = (id: string) => isResumeClosed(id, input.statusRows, input.reports);
  for (const item of input.sidecar?.items ?? []) {
    const target = fromSidecar(item);
    if (target === null || closed(target.taskId)) continue;
    byId.set(target.taskId, target);
  }
  const tasks = new Map((input.tasks ?? []).map(task => [task.id, task]));
  for (const item of input.scan) {
    if (!SCAN_RESUME_TYPES.has(item.type) || item.taskId === undefined || !taskIdPattern.test(item.taskId) || closed(item.taskId)) continue;
    if (byId.has(item.taskId)) continue;
    const task = tasks.get(item.taskId);
    byId.set(item.taskId, {
      taskId: item.taskId,
      ai: task?.ai ?? '알 수 없음',
      dept: '알 수 없음',
      position: item.type === 'interruptedTurn' ? '턴 진행 중' : '보고 없음',
      source: item.status,
    });
  }
  return [...byId.values()].sort((a, b) => a.taskId.localeCompare(b.taskId));
}

export function formatResumeHandover(targets: readonly ResumeTarget[]): string | null {
  if (targets.length === 0) return null;
  const ids = targets.map(target => target.taskId).join(', ');
  return [
    '## 재개 대상 작업',
    '종료 때 중단된 작업입니다. 앱이 자동으로 재개하지 않습니다. 재개하려면 응답에 아래 마커를 한 줄로 적어 주세요.',
    `<!-- RESUME-TASKS: ${ids} -->`,
    '목록에 있는 작업 ID만 처리합니다. 이미 끝난 작업은 건너뜁니다.',
    '',
    ...targets.map(target => `- ${target.taskId} · ${target.ai} · ${target.dept} · 중단 위치 ${target.position}`),
  ].join('\n');
}

export function combineRestartHandover(resumeText: string | null, scan: RestartCheckReport | null): RestartCheckReport | null {
  const parts = [resumeText, scan?.text].filter((part): part is string => part !== null && part !== undefined && part.trim() !== '');
  if (parts.length === 0) return null;
  const text = parts.join('\n\n');
  return {
    id: createHash('sha256').update(text).digest('hex'),
    text,
    count: (scan?.count ?? 0) + (resumeText ? 1 : 0),
  };
}
