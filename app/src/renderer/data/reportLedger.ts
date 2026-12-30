/**
 * 보고서 장부 저장소(TASK-063). 프로젝트별 `Ledger`를 모듈 안에 보관해 화면 전환·프로젝트 전환에도 남긴다.
 * - 쓰는 곳: `useReportBubbles`(Studio가 항상 마운트) — `hub:event`를 받는 즉시 기록한다.
 * - 읽는 곳: `OfficeView`(`useActiveLedger`) — 활성 프로젝트의 장부로 지속 `완료` 배지를 계산한다.
 * 메인은 같은 프로젝트의 이벤트를 다시 재생해 주지 않으므로(이미 열린 프로젝트로 돌아올 때), 렌더러 쪽에 남겨 두는 것이 유일한 방법이다.
 */

import { useSyncExternalStore } from 'react';
import type { HubEvent } from '../../../contracts/hub-events';
import { EMPTY_LEDGER, applyHubEventToLedger, type Ledger } from '../logic/report-ledger';

/** TASK-731(GM15): 메모리에 남기는 프로젝트 장부 상한. 넘으면 가장 오래 쓰지 않은 프로젝트부터 내린다. */
export const LEDGER_PROJECT_LIMIT = 16;
const ledgers = new Map<string, Ledger>();
const listeners = new Set<() => void>();
let activeProjectId: string | null = null;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function getLedger(projectId: string): Ledger {
  return ledgers.get(projectId) ?? EMPTY_LEDGER;
}

/** Map 삽입 순서를 최근 사용 순서로 쓴다. 화면에 열린 프로젝트의 장부는 내리지 않는다. */
function touchLedger(projectId: string, ledger: Ledger): void {
  ledgers.delete(projectId);
  ledgers.set(projectId, ledger);
  for (const key of ledgers.keys()) {
    if (ledgers.size <= LEDGER_PROJECT_LIMIT) break;
    if (key !== activeProjectId && key !== projectId) ledgers.delete(key);
  }
}

/** `hub:event`를 그 프로젝트의 장부에 반영한다. 바뀐 것이 있을 때만 구독자에게 알린다. */
export function recordLedgerEvent(projectId: string, event: HubEvent, now: number = Date.now()): void {
  const prior = getLedger(projectId);
  const next = applyHubEventToLedger(prior, event, now);
  if (next === prior) return;
  touchLedger(projectId, next);
  if (projectId === activeProjectId) emit();
}

/** 지금 화면에 열린 프로젝트를 알린다(오피스가 이 프로젝트의 장부를 읽는다). */
export function activateLedgerProject(projectId: string): void {
  if (activeProjectId === projectId) return;
  activeProjectId = projectId;
  const ledger = ledgers.get(projectId);
  if (ledger !== undefined) touchLedger(projectId, ledger);
  emit();
}

/** 테스트 전용: 모든 상태를 지운다. */
export function resetLedgerStore(): void {
  ledgers.clear();
  activeProjectId = null;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): Ledger {
  return activeProjectId === null ? EMPTY_LEDGER : getLedger(activeProjectId);
}

/** 활성 프로젝트의 보고서 장부. 서버 렌더(테스트)도 같은 값을 읽는다. */
export function useActiveLedger(): Ledger {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
