/**
 * DEC-48(B-3) 완료 보고 신호(`hub:event` report.state · `activity:recorded` report.complete)를 오피스 말풍선으로 모은다.
 * 오피스 화면을 닫아도 수명이 이어지도록 Studio에서 호출한다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { EMPTY_BUBBLES, expireBubbles, isReplayedReport, nextExpiry, receiveForProject, type BubbleTarget, type ProjectBubbles, type ReportBubble, type ReportSignal } from '../logic/office-bubbles';
import { aiToCli } from '../logic/wizard';
import { getIpc } from './bridge';
import { activateLedgerProject, getLedger, recordLedgerEvent } from './reportLedger';

export function useReportBubbles(projectId: string, targets: readonly BubbleTarget[]): readonly ReportBubble[] {
  const ipc = getIpc();
  const [all, setAll] = useState<ProjectBubbles>({});
  const state = all[projectId] ?? EMPTY_BUBBLES;
  const targetsRef = useRef(targets);
  targetsRef.current = targets;

  const push = useCallback((signal: ReportSignal) => setAll((m) => receiveForProject(m, projectId, signal, targetsRef.current, Date.now())), [projectId]);

  // 오피스가 지금 어느 프로젝트의 보고서 장부를 읽을지 알린다(Studio는 OfficeView에 프로젝트 id를 넘기지 않는다).
  useEffect(() => {
    if (projectId !== '') activateLedgerProject(projectId);
  }, [projectId]);

  useEffect(() => {
    if (ipc === null || projectId === '') return;
    const subscribedAt = Date.now();
    // 구독 직후 초기 스캔으로 재생된 완료 보고(앱 재시작·프로젝트 열기)는 말풍선을 만들지 않는다. 지속 `완료` 배지는 장부로 따로 계산한다.
    const replayed = new Set<string>();
    const offHub = ipc.on('hub:event', (ev) => {
      // hub:event는 메인이 활성 프로젝트 것만 보내므로 구독한 projectId의 장부에 기록한다.
      // 재생은 SETTLING을 먼저 내보내므로 "직전 변경 시각"이 아니라 "이 작업을 처음 본 시각"(구독 전부터 알던가)으로 가른다.
      const priorFirstSeenAt = ev.type === 'report.state' ? (getLedger(projectId)[ev.taskId]?.firstSeenAt ?? null) : null;
      recordLedgerEvent(projectId, ev);
      if (ev.type !== 'report.state' || ev.state !== 'COMPLETE') return;
      if (isReplayedReport({ priorFirstSeenAt, subscribedAt, now: Date.now() })) {
        replayed.add(ev.taskId);
        return;
      }
      push({ cli: aiToCli(ev.ai), dept: null, taskId: ev.taskId });
    });
    const offActivity = ipc.on('activity:recorded', ({ event }) => {
      if (event.kind === 'report.complete' && event.projectId === projectId && !(event.taskId !== null && replayed.has(event.taskId))) {
        push({ cli: event.cli, dept: event.dept, taskId: event.taskId });
      }
    });
    return () => {
      offHub();
      offActivity();
    };
  }, [ipc, projectId, push]);

  // 데모(IPC 없음): QA팀의 완료 보고를 한 번 보여 준다.
  const ready = targets.length > 0;
  useEffect(() => {
    if (ipc === null && ready) push({ cli: 'codex', dept: null, taskId: 'TASK-DEMO' });
  }, [ipc, ready, push]);

  useEffect(() => {
    const at = nextExpiry(state);
    if (at === null) return;
    // 타이머가 조금 일찍 깨거나 시계가 뒤로 가도 말풍선이 남지 않게, 만료 시각 이상으로 판정한다.
    const timer = window.setTimeout(
      () => setAll((m) => ({ ...m, [projectId]: expireBubbles(m[projectId] ?? EMPTY_BUBBLES, Math.max(Date.now(), at)) })),
      Math.max(0, at - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [state, projectId]);

  return state.bubbles;
}
