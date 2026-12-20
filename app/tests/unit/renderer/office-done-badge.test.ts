/**
 * TASK-063: 오피스 뷰 `완료` 지속 표시 — Body 유휴 + 마지막 지시서 보고 완료.
 * REQ-2(순수 판정 · 배지 렌더 · 재시작 재계산) · REQ-3(의심 3건: 오배정 · 재시작 재표시 · projectId 필터).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import type { HubEvent, SessionState } from '../../../contracts/hub-events';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { activateLedgerProject, getLedger, recordLedgerEvent, resetLedgerStore } from '../../../src/renderer/data/reportLedger';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';
import {
  EMPTY_BUBBLES,
  INITIAL_REPLAY_WINDOW_MS,
  REPORT_BUBBLE_TTL_MS,
  isReplayedReport,
  receiveReport,
  retargetBubbles,
  type BubbleTarget,
} from '../../../src/renderer/logic/office-bubbles';
import { EMPTY_LEDGER, applyHubEventToLedger, hasDoneEvidence, type Ledger } from '../../../src/renderer/logic/report-ledger';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { deriveBodyDone, lastTaskStartMessages, latestStartedTaskId, type TaskTimelineMessage } from '../../../src/renderer/logic/task-lifecycle';

const noop = () => undefined;
const T0 = 1_800_000_000_000;

const start = (taskId: string, origin: 'user' | 'chain' = 'chain'): TaskTimelineMessage => ({ origin, text: `${taskId} 진행해` });
const report = (taskId: string, state: Extract<HubEvent, { type: 'report.state' }>['state'], ai: 'claude' | 'codex' = 'claude'): HubEvent => ({ type: 'report.state', ai, taskId, state });
const status = (taskId: string, to: string): HubEvent => ({ type: 'status.changed', taskId, from: null, to, rev: 1 });
const ledgerOf = (...events: HubEvent[]): Ledger => events.reduce<Ledger>((l, e, i) => applyHubEventToLedger(l, e, T0 + i), EMPTY_LEDGER);

function derive(over: { timelines?: Record<string, readonly TaskTimelineMessage[]>; states?: Record<string, SessionState | undefined>; ledger?: Ledger; bodies?: string[] } = {}) {
  return deriveBodyDone({
    bodies: (over.bodies ?? ['role-1']).map((key) => ({ key })),
    timelines: over.timelines ?? { 'role-1': [start('TASK-050')] },
    sessionStates: over.states ?? { 'role-1': 'IDLE_PROMPT' },
    ledger: over.ledger ?? ledgerOf(report('TASK-050', 'COMPLETE')),
  });
}

describe('REQ-2 순수 판정(deriveBodyDone)', () => {
  it('유휴 + 마지막 지시서 보고 COMPLETE → done', () => {
    expect(derive()).toEqual({ 'role-1': { taskId: 'TASK-050' } });
  });

  it('작업 중(BUSY) · 시작 중 · 승인 대기 · 모델 전환 중 · 일시 정지는 done이 아니다', () => {
    for (const state of ['BUSY', 'STARTING', 'AWAITING_USER_TUI', 'SWITCHING_MODEL', 'PAUSED'] as const) {
      expect(derive({ states: { 'role-1': state } }), state).toEqual({});
    }
  });

  it('새 지시서가 배정되면 해제된다(새 지시서의 보고서가 아직 완료가 아님)', () => {
    const timelines = { 'role-1': [start('TASK-050'), start('TASK-051')] };
    expect(derive({ timelines, ledger: ledgerOf(report('TASK-050', 'COMPLETE'), report('TASK-051', 'IN_PROGRESS')) })).toEqual({});
    // 새 지시서에 보고서가 아직 없어도(미관측) 이전 완료 배지는 남지 않는다.
    expect(derive({ timelines, ledger: ledgerOf(report('TASK-050', 'COMPLETE')) })).toEqual({});
  });

  it('보고서가 MALFORMED · IN_PROGRESS · DRAFT · SETTLING · STALE이면 done이 아니다', () => {
    for (const state of ['MALFORMED', 'IN_PROGRESS', 'DRAFT', 'SETTLING', 'STALE'] as const) {
      expect(derive({ ledger: ledgerOf(report('TASK-050', state)) }), state).toEqual({});
    }
  });

  it('보고서 상태를 모르면 STATUS가 보고수신·검수완료일 때만 done, 그 밖의 STATUS는 아님', () => {
    expect(derive({ ledger: ledgerOf(status('TASK-050', '보고수신')) })).toEqual({ 'role-1': { taskId: 'TASK-050' } });
    expect(derive({ ledger: ledgerOf(status('TASK-050', '검수완료')) })).toEqual({ 'role-1': { taskId: 'TASK-050' } });
    expect(derive({ ledger: ledgerOf(status('TASK-050', '발행됨')) })).toEqual({});
    expect(derive({ ledger: ledgerOf(status('TASK-050', '진행중')) })).toEqual({});
    // 보고서가 MALFORMED로 알려져 있으면 STATUS가 검수완료여도 완료로 보지 않는다(보고서 우선).
    expect(derive({ ledger: ledgerOf(status('TASK-050', '검수완료'), report('TASK-050', 'MALFORMED')) })).toEqual({});
  });

  it('여러 Body는 서로 독립이다', () => {
    const result = derive({
      bodies: ['role-1', 'role-2', 'role-3'],
      timelines: { 'role-1': [start('TASK-050')], 'role-2': [start('TASK-051')], 'role-3': [start('TASK-052')] },
      states: { 'role-1': 'IDLE_PROMPT', 'role-2': 'BUSY', 'role-3': 'IDLE_PROMPT' },
      ledger: ledgerOf(report('TASK-050', 'COMPLETE'), report('TASK-051', 'COMPLETE'), report('TASK-052', 'IN_PROGRESS')),
    });
    expect(result).toEqual({ 'role-1': { taskId: 'TASK-050' } });
  });

  it('지시서를 받은 적이 없는 Body · 사용자·체인이 아닌 메시지(킥오프·인계)는 done이 아니다', () => {
    expect(derive({ timelines: { 'role-1': [] } })).toEqual({});
    expect(derive({ timelines: { 'role-1': [{ origin: 'kickoff', text: 'TASK-050 진행해' }, { origin: 'handover', text: 'TASK-050 진행해' }] } })).toEqual({});
  });

  it('lastTaskStartMessages: 뒤에서부터 마지막 지시서 시작 메시지 하나만 돌려줘 스트리밍 중에도 비용이 작다(코드 리뷰 MEDIUM-3)', () => {
    const items: Parameters<typeof lastTaskStartMessages>[0] = [
      { kind: 'user', origin: 'chain', text: 'TASK-050 진행해' },
      { kind: 'assistant', text: '작업합니다' },
      { kind: 'user', origin: 'user', text: '그냥 질문입니다' },
      ...Array.from({ length: 50 }, (_, i) => ({ kind: i % 2 === 0 ? 'tool' : 'thinking', text: `t${i}` })),
    ];
    expect(lastTaskStartMessages(items)).toEqual([{ origin: 'chain', text: 'TASK-050 진행해' }]);
    expect(lastTaskStartMessages([{ kind: 'assistant', text: 'x' }])).toEqual([]);
    // 킥오프·인계 메시지는 지시서 시작이 아니다.
    expect(lastTaskStartMessages([{ kind: 'user', origin: 'kickoff', text: 'TASK-050 진행해' }])).toEqual([]);
    expect(latestStartedTaskId(lastTaskStartMessages(items))).toBe('TASK-050');
  });

  it('latestStartedTaskId: 가장 마지막 지시서, 우회 배정 문구 · -R1 · -H1 번호 지원', () => {
    expect(latestStartedTaskId([start('TASK-050'), start('TASK-051-R1', 'user'), { origin: 'chain', text: 'TASK-052-H1 진행해 (우회 배정: 지시서 경로 _ai_hub/codex/tasks/TASK-052-H1.md)' }])).toBe('TASK-052-H1');
    expect(latestStartedTaskId([{ origin: 'user', text: 'TASK-050 보고 확인해' }])).toBeNull();
  });

  it('Body 세션이 살아 있지 않아도(앱 재시작 직후: 상태 없음 · 종료됨) 마지막 지시서가 완료면 done — 재시작 뒤 재계산', () => {
    expect(derive({ states: {} })).toEqual({ 'role-1': { taskId: 'TASK-050' } });
    expect(derive({ states: { 'role-1': 'EXITED' } })).toEqual({ 'role-1': { taskId: 'TASK-050' } });
  });
});

describe('보고서 장부(applyHubEventToLedger)', () => {
  it('report.state · status.changed · task.issued를 작업별로 모은다', () => {
    const ledger = ledgerOf(
      { type: 'task.issued', ai: 'claude', taskId: 'TASK-050', size: 'M', dep: 'D1', recommendedModel: null, contracts: [] },
      report('TASK-050', 'COMPLETE'),
      status('TASK-050', '보고수신'),
    );
    expect(ledger['TASK-050']).toMatchObject({ report: 'COMPLETE', status: '보고수신', ai: 'claude' });
    expect(hasDoneEvidence(ledger['TASK-050'])).toBe(true);
  });

  it('읽기 실패(UNKNOWN)는 직전 보고서 상태를 지우지 않는다(배지가 깜빡이지 않게)', () => {
    const ledger = ledgerOf(report('TASK-050', 'COMPLETE'), report('TASK-050', 'UNKNOWN'));
    expect(ledger['TASK-050']?.report).toBe('COMPLETE');
  });

  it('보고서 파일이 지워지면(ABSENT) 완료가 풀린다(코드 리뷰 LOW-2)', () => {
    const ledger = ledgerOf(report('TASK-050', 'COMPLETE'), report('TASK-050', 'ABSENT'));
    expect(ledger['TASK-050']?.report).toBe('ABSENT');
    expect(hasDoneEvidence(ledger['TASK-050'])).toBe(false);
    // STATUS가 이미 검수완료라면 보고서 파일이 없어도 검수된 작업으로 본다.
    expect(hasDoneEvidence(ledgerOf(report('TASK-050', 'ABSENT'), status('TASK-050', '검수완료'))['TASK-050'])).toBe(true);
  });

  it('보고서가 다시 수정되면(SETTLING) 완료가 풀린다', () => {
    expect(hasDoneEvidence(ledgerOf(report('TASK-050', 'COMPLETE'), report('TASK-050', 'SETTLING'))['TASK-050'])).toBe(false);
  });

  it('관련 없는 이벤트는 같은 객체를 돌려주고, 작업 수는 상한(500)을 넘지 않는다', () => {
    expect(applyHubEventToLedger(EMPTY_LEDGER, { type: 'hub.warning', code: 'READ_FAILED', path: 'x', detail: 'y' }, T0)).toBe(EMPTY_LEDGER);
    let ledger = EMPTY_LEDGER;
    for (let i = 0; i < 600; i += 1) ledger = applyHubEventToLedger(ledger, report(`TASK-${String(i).padStart(3, '0')}`, 'COMPLETE'), T0 + i);
    expect(Object.keys(ledger)).toHaveLength(500);
    expect(ledger['TASK-599']).toBeDefined();
    expect(ledger['TASK-000']).toBeUndefined();
  });
});

const targets: readonly BubbleTarget[] = [
  { key: 'role-0', rank: 'Head', cli: 'agy', dept: '지휘실' },
  { key: 'role-1', rank: 'Body', cli: 'claude', dept: '코어 구현팀' },
  { key: 'role-2', rank: 'Body', cli: 'claude', dept: '리서치팀' },
];

describe('REQ-3 ① 같은 CLI Body가 둘일 때 말풍선 오배정', () => {
  it('재현됨: 부서 정보가 없는 hub:event는 같은 CLI의 첫 Body로 간다(리서치팀 보고인데 코어 구현팀에 뜸)', () => {
    const state = receiveReport(EMPTY_BUBBLES, { cli: 'claude', dept: null, taskId: 'TASK-051' }, targets, T0);
    expect(state.bubbles[0]?.botKey).toBe('role-1');
  });

  it('수정됨: 지시서를 실제로 받은 Body 쪽으로 옮긴다(retargetBubbles)', () => {
    const state = receiveReport(EMPTY_BUBBLES, { cli: 'claude', dept: null, taskId: 'TASK-051' }, targets, T0);
    const moved = retargetBubbles(state.bubbles, [
      { key: 'role-1', latestTaskId: 'TASK-050' },
      { key: 'role-2', latestTaskId: 'TASK-051' },
    ]);
    expect(moved[0]?.botKey).toBe('role-2');
    // 소유자를 알 수 없으면(타임라인에 없음) 그대로 둔다.
    expect(retargetBubbles(state.bubbles, [{ key: 'role-1', latestTaskId: 'TASK-050' }])[0]?.botKey).toBe('role-1');
  });
});

describe('REQ-3 ② 재시작 시 seen 초기화로 과거 보고서가 12초 동안 다시 뜸', () => {
  it('재현됨: 앱을 새로 켠 직후(seen 비어 있음) 이미 끝난 보고서를 받으면 말풍선이 다시 생긴다', () => {
    const state = receiveReport(EMPTY_BUBBLES, { cli: 'claude', dept: null, taskId: 'TASK-001' }, targets, T0);
    expect(state.bubbles).toHaveLength(1);
    expect(state.bubbles[0]?.expiresAt).toBe(T0 + REPORT_BUBBLE_TTL_MS);
  });

  it('수정됨: 구독 직후 10초 안에, 구독 전에는 몰랐던 작업의 완료는 재생으로 보고 말풍선을 만들지 않는다', () => {
    expect(INITIAL_REPLAY_WINDOW_MS).toBe(10_000);
    const subscribedAt = T0;
    expect(isReplayedReport({ priorFirstSeenAt: null, subscribedAt, now: T0 + 3_000 })).toBe(true);
    // 재생은 SETTLING을 먼저 내보내므로, 창 안에서 처음 알게 된 작업(처음 본 시각이 구독 이후)도 재생이다.
    expect(isReplayedReport({ priorFirstSeenAt: T0 + 1_000, subscribedAt, now: T0 + 3_000 })).toBe(true);
  });

  it('구독 전부터 알던 작업의 완료 · 창이 지난 뒤의 완료는 진짜 이벤트다', () => {
    const subscribedAt = T0;
    expect(isReplayedReport({ priorFirstSeenAt: T0 - 60_000, subscribedAt, now: T0 + 3_000 })).toBe(false);
    expect(isReplayedReport({ priorFirstSeenAt: null, subscribedAt, now: T0 + INITIAL_REPLAY_WINDOW_MS + 1 })).toBe(false);
  });

  /** 허브 워처의 실제 순서를 그대로 흘려 판정한다: 매번 SETTLING을 먼저 내보낸 뒤 COMPLETE를 낸다(코드 리뷰 MEDIUM-1). */
  function judge(options: { knownBeforeSubscribe: boolean }): boolean {
    resetLedgerStore();
    const subscribedAt = T0;
    if (options.knownBeforeSubscribe) {
      recordLedgerEvent('p1', report('TASK-050', 'SETTLING'), T0 - 120_000);
      recordLedgerEvent('p1', report('TASK-050', 'IN_PROGRESS'), T0 - 60_000);
    }
    recordLedgerEvent('p1', report('TASK-050', 'SETTLING'), T0 + 1_000);
    const priorFirstSeenAt = getLedger('p1')['TASK-050']?.firstSeenAt ?? null;
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0 + 1_001);
    return isReplayedReport({ priorFirstSeenAt, subscribedAt, now: T0 + 3_000 });
  }

  it('실제 순서(SETTLING → COMPLETE): 앱을 켠 직후 처음 보는 작업은 재생, 구독 전부터 진행 중이던 작업의 진짜 완료는 말풍선 대상', () => {
    expect(judge({ knownBeforeSubscribe: false })).toBe(true);
    expect(judge({ knownBeforeSubscribe: true })).toBe(false);
  });

  it('SETTLING이 다시 와도 "처음 본 시각"은 바뀌지 않는다', () => {
    const ledger = ledgerOf(report('TASK-050', 'SETTLING'), report('TASK-050', 'IN_PROGRESS'), report('TASK-050', 'SETTLING'), report('TASK-050', 'COMPLETE'));
    expect(ledger['TASK-050']?.firstSeenAt).toBe(T0);
    expect(ledger['TASK-050']?.updatedAt).toBe(T0 + 3);
  });

  it('재생이어도 장부에는 기록돼 지속 완료 배지는 계산된다(말풍선만 억제)', () => {
    const ledger = ledgerOf(report('TASK-001', 'SETTLING'), report('TASK-001', 'COMPLETE'));
    expect(derive({ timelines: { 'role-1': [start('TASK-001')] }, ledger })).toEqual({ 'role-1': { taskId: 'TASK-001' } });
  });
});

describe('REQ-3 ③ projectId 필터 불일치', () => {
  beforeEach(() => resetLedgerStore());

  it('아님(설계상 의도): hub:event는 메인이 활성 프로젝트 것만 푸시하므로 렌더러는 구독 중인 프로젝트로 기록하고, 프로젝트별로 섞이지 않는다', () => {
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0);
    recordLedgerEvent('p2', report('TASK-050', 'IN_PROGRESS'), T0);
    expect(getLedger('p1')['TASK-050']?.report).toBe('COMPLETE');
    expect(getLedger('p2')['TASK-050']?.report).toBe('IN_PROGRESS');
  });

  it('프로젝트를 바꿨다 돌아와도 장부가 남는다(재생이 없는 백그라운드 프로젝트 복귀)', () => {
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0);
    activateLedgerProject('p2');
    activateLedgerProject('p1');
    expect(getLedger('p1')['TASK-050']?.report).toBe('COMPLETE');
  });

  it('정적 확인: activity:recorded는 projectId 일치만 받고, hub:event 처리는 구독한 projectId로만 기록한다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/data/useReportBubbles.ts'), 'utf8');
    expect(src).toContain('event.projectId === projectId');
    expect(src).toContain('recordLedgerEvent(projectId, ev');
  });
});

function session(key: string, rank: 'Head' | 'Body', cli: 'claude' | 'codex' | 'agy', dept: string): StudioSession {
  return { key, title: `${dept} · ${cli}`, role: { rank, dept, cli, model: 'm', effort: 'high' }, sessionId: `s-${key}` };
}

function chatWith(...messages: TaskTimelineMessage[]): ChatView {
  const items: ChatViewItem[] = messages.map((m, i) => ({ kind: 'user', id: `u${i}`, at: '2026-12-15T00:00:00Z', turnId: `t${i}`, text: m.text, origin: m.origin }));
  return { ...emptyChatView('IDLE_PROMPT'), items };
}

describe('배지 렌더(OfficeView)', () => {
  const sessions = [session('role-0', 'Head', 'agy', '지휘실'), session('role-1', 'Body', 'claude', '코어 구현팀'), session('role-2', 'Body', 'codex', 'QA팀')];
  const render = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(OfficeView, {
        sessions,
        chats: { 'role-1': chatWith(start('TASK-050')), 'role-2': chatWith(start('TASK-051')) },
        states: { 'role-0': 'IDLE_PROMPT', 'role-1': 'IDLE_PROMPT', 'role-2': 'IDLE_PROMPT' } as Record<string, SessionState>,
        quota: null,
        settings: DEFAULT_GLOBAL_SETTINGS,
        theme: 'nocturne',
        selectedKey: null,
        onSelect: noop,
        ...over,
      }),
    );

  beforeEach(() => {
    resetLedgerStore();
    activateLedgerProject('p1');
  });

  it('유휴 + 보고 완료 Body에만 `✅ TASK-XXX 완료` 배지와 aria-label이 붙는다', () => {
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0);
    recordLedgerEvent('p1', report('TASK-051', 'IN_PROGRESS', 'codex'), T0);
    const html = render();
    expect(html).toContain('svg-done-badge');
    expect(html).toContain('TASK-050 완료');
    expect(html).toContain('aria-label="TASK-050 완료"');
    expect(html).not.toContain('TASK-051 완료');
  });

  it('작업이 시작되면(BUSY) 배지가 사라진다', () => {
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0);
    const html = render({ states: { 'role-0': 'IDLE_PROMPT', 'role-1': 'BUSY', 'role-2': 'IDLE_PROMPT' } });
    expect(html).not.toContain('TASK-050 완료');
  });

  it('새 지시서가 배정되면 배지가 사라진다', () => {
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0);
    const html = render({ chats: { 'role-1': chatWith(start('TASK-050'), start('TASK-053')), 'role-2': chatWith() } });
    expect(html).not.toContain('TASK-050 완료');
  });

  it('Head에는 배지가 없고, 완료 장부가 비어 있으면 배지가 없다', () => {
    expect(render()).not.toContain('svg-done-badge');
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0);
    expect(render({ chats: { 'role-0': chatWith(start('TASK-050')) } })).not.toContain('role-0 완료');
  });

  it('앱 재시작 시나리오: 세션이 아직 시작되지 않았어도(상태 없음) 저장된 대화 + 재생된 장부로 배지가 다시 계산된다', () => {
    recordLedgerEvent('p1', report('TASK-050', 'SETTLING'), T0);
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0 + 1);
    const html = render({ states: {}, chats: { 'role-1': chatWith(start('TASK-050')), 'role-2': chatWith() } });
    expect(html).toContain('TASK-050 완료');
  });

  it('12초 말풍선과 지속 배지는 따로다: 말풍선이 떠 있는 동안에는 배지를 같은 자리에 겹쳐 그리지 않는다', () => {
    recordLedgerEvent('p1', report('TASK-050', 'COMPLETE'), T0);
    const bubble = [{ key: 'claude:TASK-050', botKey: 'role-1', taskId: 'TASK-050', expiresAt: Date.now() + 5_000 }];
    const html = render({ reportBubbles: bubble });
    expect(html).toContain('완료! 🎉');
    expect(html).not.toContain('svg-done-badge');
    // 만료 뒤에는 배지가 남는다.
    expect(render({ reportBubbles: [] })).toContain('svg-done-badge');
  });

  it('CSS: 배지 스타일은 토큰·rgb만 쓰고(HEX 0), 애니메이션이 없어 정지 모드·동작 줄이기와 충돌하지 않는다', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/office.css'), 'utf8');
    expect(css).toContain('.svg-done-badge');
    // 배지 규칙(`.svg-done-badge*`로 시작하는 줄)만 검사한다. 같은 파일의 다른 말풍선 규칙에는 애니메이션이 있다.
    const rules = css.split('\n').filter((line) => line.trimStart().startsWith('.svg-done-badge'));
    expect(rules.length).toBeGreaterThanOrEqual(3);
    for (const rule of rules) {
      expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(rule).not.toContain('animation');
    }
  });
});
