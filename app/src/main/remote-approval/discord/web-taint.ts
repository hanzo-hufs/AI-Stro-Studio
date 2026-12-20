/**
 * TASK-119: 웹 결과가 들어온 턴(오염 턴) 추적. 채팅 서비스(`chat-service.ts`의 `trackWebTurn`, TASK-108)는 같은 규칙으로 오염 턴을 알지만 비공개라
 * 앱 연결에서 읽을 수 없다. 원격 승인이 그 정보 없이 분류하면 웹 결과를 읽은 모델이 올린 위험 행동 카드가 "버튼만"으로 격하되므로(프롬프트 주입 연쇄),
 * 같은 이벤트 흐름(`chat:event`)을 보고 같은 규칙으로 따로 추적한다. 채팅 서비스를 고치지 않기 위한 임시 복제이며, 규칙이 어긋나면 `chat-service.ts`가 정본이다.
 *
 * 규칙(복제 원본: `trackWebTurn`): 웹 내용이 들어올 수 있는 도구가 끝나면(`isWebContentSource`) 그 턴은 오염 · 결과 본문에 의심 서명이 있으면 다음 턴까지 연장 ·
 * 동시 추적 호출 50개를 넘으면 안전 쪽(오염) · 추적 중 오류도 안전 쪽(오염) · Copilot은 턴 ID가 불안정해 세션 전체 기준.
 * 모르는 세션(이벤트를 본 적 없음)은 오염으로 본다(안전 쪽).
 */
import type { NormalizedChatEvent } from '../../../../contracts/protocol-engine';
import { isWebContentSource, scanWebContent } from '../../failover/web-lookup-guard';

const MAX_TRACKED_WEB_CALLS = 50;
const MAX_SESSIONS = 64;
const MAX_LOST = 1_024;

interface SessionWeb {
  readonly calls: Map<string, string>;
  readonly tainted: Set<string>;
  readonly suspect: Set<string>;
  carryNext: boolean;
}

export interface WebTaintTracker {
  observe(sessionId: string, cli: string | null, event: NormalizedChatEvent): void;
  isTainted(sessionId: string, turnId: string, cli: string | null): boolean;
  forget(sessionId: string): void;
}

export function createWebTaintTracker(): WebTaintTracker {
  const sessions = new Map<string, SessionWeb>();
  /** 상한 때문에 추적을 버린 세션: 그 세션의 오염 정보는 잃었으므로 알 수 없는 세션처럼 오염(안전 쪽)으로 본다. */
  const lost = new Set<string>();

  const stateOf = (sessionId: string): SessionWeb => {
    let web = sessions.get(sessionId);
    if (web !== undefined) { sessions.delete(sessionId); sessions.set(sessionId, web); return web; } // 최근에 쓴 세션을 뒤로(가장 오래 안 쓴 세션부터 버린다)
    web = { calls: new Map(), tainted: new Set(), suspect: new Set(), carryNext: false };
    sessions.set(sessionId, web);
    while (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next();
      if (oldest.done === true) break;
      sessions.delete(oldest.value);
      lost.add(oldest.value);
      while (lost.size > MAX_LOST) { const first = lost.values().next(); if (first.done === true) break; lost.delete(first.value); }
    }
    return web;
  };

  return {
    observe(sessionId, cli, event) {
      if (event.type !== 'turn.started' && event.type !== 'tool.started' && event.type !== 'tool.completed' && event.type !== 'turn.completed' && event.type !== 'turn.error') return;
      const web = stateOf(sessionId);
      try {
        if (event.type === 'turn.started') {
          if (web.carryNext) { web.carryNext = false; web.tainted.add(event.turnId); }
        } else if (event.type === 'tool.started') {
          if (!isWebContentSource({ cli, toolName: event.name, kind: event.kind })) return;
          if (web.calls.size >= MAX_TRACKED_WEB_CALLS) web.tainted.add(event.turnId);
          else web.calls.set(event.toolCallId, event.turnId);
        } else if (event.type === 'tool.completed') {
          const turnId = web.calls.get(event.toolCallId);
          const unreliableTurns = cli === 'copilot';
          if (turnId === undefined || (turnId !== event.turnId && !unreliableTurns)) return;
          web.calls.delete(event.toolCallId);
          if (event.status !== 'completed') return;
          web.tainted.add(turnId);
          if (scanWebContent(event.output).length > 0) web.suspect.add(turnId);
        } else {
          const ended = event.turnId;
          const wholeSession = ended === null || cli === 'copilot';
          const turns = wholeSession ? [...web.suspect] : web.suspect.has(ended) ? [ended] : [];
          if (turns.length > 0) web.carryNext = true;
          if (wholeSession || ended === null) { web.tainted.clear(); web.suspect.clear(); web.calls.clear(); return; }
          web.tainted.delete(ended);
          web.suspect.delete(ended);
          for (const [id, turn] of web.calls) if (turn === ended) web.calls.delete(id);
        }
      } catch {
        if ('turnId' in event && typeof event.turnId === 'string') web.tainted.add(event.turnId); // 추적 실패는 안전 쪽(오염)
      }
    },
    isTainted(sessionId, turnId, cli) {
      const web = sessions.get(sessionId);
      if (web === undefined || lost.has(sessionId)) return true; // 이벤트를 본 적 없거나 추적을 잃은 세션은 알 수 없으므로 안전 쪽
      return web.tainted.has(turnId) || (cli === 'copilot' && web.tainted.size > 0);
    },
    forget(sessionId) { sessions.delete(sessionId); lost.delete(sessionId); },
  };
}
