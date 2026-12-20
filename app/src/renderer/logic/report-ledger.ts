/**
 * 보고서 장부(TASK-063): 허브 이벤트(`hub:event`)에서 작업별 보고서·STATUS 상태를 모은 순수 상태.
 * 오피스의 지속 `완료` 배지는 이 장부와 Body 대화 타임라인(마지막으로 받은 지시서)만으로 매번 다시 계산한다.
 * - 보고서 상태가 확정적이면(COMPLETE 또는 진행 중·형식 오류 등) 그것이 우선이고, 모를 때만 STATUS(보고수신·검수완료)를 본다.
 * - 읽기 실패(UNKNOWN)는 직전 상태를 지우지 않는다(배지가 깜빡이지 않게).
 */

import type { AiId, HubEvent, ReportState } from '../../../contracts/hub-events';

export interface LedgerTask {
  readonly ai: AiId | null;
  /** 가장 최근 보고서 상태(모르면 null). */
  readonly report: ReportState | null;
  /** STATUS.md 상태(모르면 null). */
  readonly status: string | null;
  /** 이 작업을 처음 본 시각(ms). 이후 바뀌어도 그대로다 — 재생(초기 스캔) 판정은 "구독 전부터 알던 작업인가"로 한다. */
  readonly firstSeenAt: number;
  /** 이 항목이 마지막으로 바뀐 시각(ms). */
  readonly updatedAt: number;
}

export type Ledger = Readonly<Record<string, LedgerTask>>;

export const EMPTY_LEDGER: Ledger = {};
export const LEDGER_LIMIT = 500;

/** STATUS가 이 상태면 보고서가 도착했거나 검수가 끝난 것으로 본다. */
export const DONE_STATUSES: ReadonlySet<string> = new Set(['보고수신', '검수완료']);

/** 보고서 상태가 "아직 끝나지 않음"으로 확정된 값들. */
const NOT_DONE_REPORT_STATES: ReadonlySet<ReportState> = new Set(['SETTLING', 'IN_PROGRESS', 'DRAFT', 'STALE', 'MALFORMED']);

function put(ledger: Ledger, taskId: string, next: LedgerTask): Ledger {
  const rest = { ...ledger };
  delete rest[taskId];
  // 가장 최근에 바뀐 작업을 뒤에 둔다(상한을 넘으면 오래된 것부터 버린다).
  const entries = Object.entries({ ...rest, [taskId]: next });
  return Object.fromEntries(entries.length > LEDGER_LIMIT ? entries.slice(entries.length - LEDGER_LIMIT) : entries);
}

/** 이벤트를 반영한 새 장부. 관련 없는 이벤트·바뀐 것이 없으면 같은 객체를 돌려준다. */
export function applyHubEventToLedger(ledger: Ledger, event: HubEvent, now: number): Ledger {
  switch (event.type) {
    case 'task.issued': {
      const prior = ledger[event.taskId];
      if (prior?.ai === event.ai) return ledger;
      return put(ledger, event.taskId, { ai: event.ai, report: prior?.report ?? null, status: prior?.status ?? null, firstSeenAt: prior?.firstSeenAt ?? now, updatedAt: now });
    }
    case 'report.state': {
      const prior = ledger[event.taskId];
      // 읽기 실패는 직전 상태를 그대로 둔다. 파일이 지워진 것(ABSENT)은 상태로 기록해 완료를 푼다.
      if (event.state === 'UNKNOWN') return ledger;
      if (prior?.report === event.state) return ledger;
      return put(ledger, event.taskId, { ai: prior?.ai ?? event.ai, report: event.state, status: prior?.status ?? null, firstSeenAt: prior?.firstSeenAt ?? now, updatedAt: now });
    }
    case 'status.changed': {
      const prior = ledger[event.taskId];
      if (prior?.status === event.to) return ledger;
      return put(ledger, event.taskId, { ai: prior?.ai ?? null, report: prior?.report ?? null, status: event.to, firstSeenAt: prior?.firstSeenAt ?? now, updatedAt: now });
    }
    default:
      return ledger;
  }
}

/** 이 작업의 보고가 끝났다는 증거가 있는지. 보고서 상태가 확정적이면 그것을, 모를 때만 STATUS를 본다. */
export function hasDoneEvidence(task: LedgerTask | undefined): boolean {
  if (task === undefined) return false;
  if (task.report === 'COMPLETE') return true;
  if (task.report !== null && NOT_DONE_REPORT_STATES.has(task.report)) return false;
  return task.status !== null && DONE_STATUSES.has(task.status);
}
