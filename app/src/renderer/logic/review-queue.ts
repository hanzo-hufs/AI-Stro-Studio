/**
 * TASK-243(DEC-360 계열 · Q-256:1): Head 세션 인스펙터의 `보고서 대기열` 순수 로직.
 * - Head는 작업을 배정받는 쪽이 아니라 보고서를 검수하는 쪽이므로, Head 세션 선택 시 세션 대기열 자리에
 *   STATUS.md 상태가 `보고수신`(보고서 도착, 검수 전)인 작업 목록을 보여 준다.
 * - 데이터 근거: 렌더러 `reportLedger`(허브 `hub:event`의 `task.issued`·`status.changed`·`report.state` 누적).
 *   `보고수신`만 포함하고 `보완필요`·`발행됨`·`검수완료` 등은 넣지 않는다.
 * - 새 메인 프로세스 코드·계약 변경 없음. Ledger·제목 맵을 읽기만 한다.
 */

import type { AiId } from '../../../contracts/hub-events';
import type { Ledger, LedgerTask } from './report-ledger';

/** Head 검수를 기다리는 STATUS.md 상태(보고서 도착, 검수 전). */
export const REPORT_QUEUE_STATUS = '보고수신';

/** 보고서 대기열 한 줄. */
export interface ReportQueueItem {
  readonly taskId: string;
  readonly ai: AiId | null;
  /** 지시서 한 줄 제목(없으면 undefined — 만들어 내지 않는다). */
  readonly title?: string;
  /** STATUS가 보고수신이 된(또는 마지막으로 갱신된) 시각(ms). 0 이하/비유한이면 시각 없음. */
  readonly updatedAt: number;
}

/** 이 장부 항목이 Head 검수 대기 보고서인가(상태가 정확히 `보고수신`). */
export function isReportAwaitingReview(task: LedgerTask | undefined): boolean {
  return task !== undefined && task.status === REPORT_QUEUE_STATUS;
}

/**
 * 장부에서 보고서 대기열 목록을 만든다.
 * - `status === '보고수신'`인 작업만 포함한다.
 * - 정렬: 보고서 도착(마지막 갱신)이 이른 것부터(오래 기다린 보고서 먼저). 시각이 같으면 taskId 오름차순.
 * - 제목은 `titles[taskId]`가 비어 있지 않은 문자열일 때만 넣는다.
 */
export function reportQueueItems(ledger: Ledger, titles?: Readonly<Record<string, string>>): readonly ReportQueueItem[] {
  const items: ReportQueueItem[] = [];
  for (const [taskId, task] of Object.entries(ledger)) {
    if (!isReportAwaitingReview(task)) continue;
    const rawTitle = titles?.[taskId];
    const title = typeof rawTitle === 'string' && rawTitle.trim() !== '' ? rawTitle.trim() : undefined;
    const updatedAt = Number.isFinite(task.updatedAt) ? task.updatedAt : 0;
    items.push({ taskId, ai: task.ai, updatedAt, ...(title === undefined ? {} : { title }) });
  }
  items.sort((a, b) => a.updatedAt - b.updatedAt || a.taskId.localeCompare(b.taskId));
  return items;
}

/** 요약 칸 문구 — Head 보고서 대기열은 `N건 대기`만 쓴다(`Cap`·`상한 없음` 없음). */
export function reportQueueSummary(count: number): string {
  return `${Math.max(0, Math.trunc(count))}건 대기`;
}

/** 구역 제목 — 세션 제목이 있으면 `보고서 대기열 · <제목>`. */
export function reportQueueHeading(sessionTitle?: string | null): string {
  const title = typeof sessionTitle === 'string' ? sessionTitle.trim() : '';
  return title === '' ? '보고서 대기열' : `보고서 대기열 · ${title}`;
}

/** 보고서 도착(마지막 갱신) 시각을 `HH:MM`으로 표시한다. 시각을 얻을 수 없으면 빈 문자열(표시 생략). */
export function formatReportQueueClock(updatedAt: number): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return '';
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
}
