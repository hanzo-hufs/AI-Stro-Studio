/**
 * TASK-152 REQ-1~REQ-4 (DEC-230): Task 한 줄 요약 전 화면 적용 · 이미 완료/보고 제출된 작업의 배정 컨펌 차단 ·
 * 예약 송신 백오프/오프라인 보류/오류 중단 · 같은 오류 15초 `(×N)` 병합. 서버 렌더(renderToStaticMarkup)와 순수 함수로 검증한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HubEvent } from '../../../contracts/hub-events';
import type { NormalizedChatEvent } from '../../../contracts/protocol-engine';
import type { QueueItem } from '../../../contracts/ipc-channels';
import { BotInspector } from '../../../src/renderer/components/office/BotInspector';
import { OfficeView } from '../../../src/renderer/components/office/OfficeView';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { DispatchConfirmCard } from '../../../src/renderer/components/shell/DispatchConfirmCard';
import { Inspector } from '../../../src/renderer/components/shell/Inspector';
import {
  CLOSED_ISSUE_STATUSES, QUEUE_PAUSED_NOTICE, QUEUE_RETRY_DELAYS_MS, QUEUE_RETRY_MAX_FAILURES, applyHubEventToIssued, collectTaskTitles, queueSendGate,
  recordQueueSendFailure, type IssuedTask, type QueueRetryState, type StudioSession,
} from '../../../src/renderer/data/useStudio';
import { ERROR_MERGE_WINDOW_MS, applyChatEvents, emptyChatView, latestErrorCode, type ChatView } from '../../../src/renderer/logic/chat-stream';
import { buildConfirmBoardItems } from '../../../src/renderer/logic/office-confirm-board';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { formatBotTaskLine, taskWithTitle } from '../../../src/renderer/logic/task-lifecycle';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
type IssuedState = { issued: readonly IssuedTask[]; closed: ReadonlySet<string> };
const start = (): IssuedState => ({ issued: [], closed: new Set<string>() });
const issuedEv = (taskId: string, title?: string): HubEvent => ({ type: 'task.issued', ai: 'codex', taskId, size: 'S', dep: 'D0', recommendedModel: null, contracts: [], ...(title === undefined ? {} : { title }) });
const statusEv = (taskId: string, to: string): HubEvent => ({ type: 'status.changed', taskId, from: null, to, rev: 1 });
const reportEv = (taskId: string, state: Extract<HubEvent, { type: 'report.state' }>['state']): HubEvent => ({ type: 'report.state', ai: 'codex', taskId, state });
const apply = (state: IssuedState, ev: HubEvent): IssuedState => applyHubEventToIssued(state.issued, state.closed, ev);

describe('REQ-2 이미 완료·보고 제출된 작업은 배정 컨펌에 올라오지 않는다', () => {
  it('종결 상태 집합에 보고수신·보완필요가 포함된다', () => {
    for (const status of ['검수완료', '취소됨', '대체됨', '보고수신', '보완필요']) expect(CLOSED_ISSUE_STATUSES.has(status), status).toBe(true);
    expect(CLOSED_ISSUE_STATUSES.has('발행됨')).toBe(false);
  });

  it.each(['보고수신', '보완필요'])('status.changed → %s: 먼저 올라온 카드도 지워지고, 늦게 오는 task.issued도 무시한다', (status) => {
    let state = apply(start(), issuedEv('TASK-107'));
    expect(state.issued.map((t) => t.taskId)).toEqual(['TASK-107']);
    state = apply(state, statusEv('TASK-107', status));
    expect(state.issued).toEqual([]);
    state = apply(state, issuedEv('TASK-107'));
    expect(state.issued).toEqual([]);
  });

  it('report.state MALFORMED(보고서가 이미 제출됨)도 COMPLETE처럼 닫는다 — 순서 무관', () => {
    let state = apply(apply(start(), issuedEv('TASK-010')), reportEv('TASK-010', 'MALFORMED'));
    expect(state.issued).toEqual([]);
    // 보고서가 먼저 오고 task.issued가 나중에 와도(초기 스캔 역순) 올라오지 않는다.
    state = apply(apply(start(), reportEv('TASK-011', 'MALFORMED')), issuedEv('TASK-011'));
    expect(state.issued).toEqual([]);
    state = apply(apply(start(), reportEv('TASK-012', 'COMPLETE')), issuedEv('TASK-012'));
    expect(state.issued).toEqual([]);
  });

  it('초기 스캔에서 종결 이벤트가 task.issued보다 먼저·나중 어느 순서로 와도 issued에 남지 않고, 진행 중 보고서는 닫지 않는다', () => {
    const closing: HubEvent[][] = [
      [statusEv('TASK-A', '보고수신'), issuedEv('TASK-A')],
      [issuedEv('TASK-B'), statusEv('TASK-B', '보완필요')],
      [reportEv('TASK-C', 'MALFORMED'), issuedEv('TASK-C')],
      [issuedEv('TASK-D'), reportEv('TASK-D', 'COMPLETE')],
    ];
    for (const events of closing) expect(events.reduce(apply, start()).issued, JSON.stringify(events[0])).toEqual([]);
    // 진행 중 상태(DRAFT·IN_PROGRESS·SETTLING·STALE)는 아직 배정 컨펌을 지우지 않는다(이미 착수했어도 사용자가 확인 가능).
    for (const progress of ['DRAFT', 'IN_PROGRESS', 'SETTLING', 'STALE'] as const) {
      const state = [issuedEv('TASK-E'), reportEv('TASK-E', progress)].reduce(apply, start());
      expect(state.issued.map((t) => t.taskId), progress).toEqual(['TASK-E']);
    }
  });

  it('task.issued의 title(C-03 1.5.0)이 IssuedTask에 실리고, 없으면 키가 없다', () => {
    const state = [issuedEv('TASK-020', 'Discord 알림 정리'), issuedEv('TASK-021')].reduce(apply, start());
    expect(state.issued.find((t) => t.taskId === 'TASK-020')?.title).toBe('Discord 알림 정리');
    expect(state.issued.find((t) => t.taskId === 'TASK-021')).not.toHaveProperty('title');
  });
});

describe('REQ-3 예약 송신 백오프 · 오프라인 보류 · 오류 중단 헬퍼', () => {
  it('실패마다 3s → 6s → 12s 대기가 늘고, 연속 3회째에 정지한다', () => {
    expect([...QUEUE_RETRY_DELAYS_MS]).toEqual([3_000, 6_000, 12_000]);
    expect(QUEUE_RETRY_MAX_FAILURES).toBe(3);
    const first = recordQueueSendFailure(undefined, 1_000);
    expect(first).toEqual({ failures: 1, nextAt: 4_000, paused: false });
    const second = recordQueueSendFailure(first, 4_000);
    expect(second).toEqual({ failures: 2, nextAt: 10_000, paused: false });
    const third = recordQueueSendFailure(second, 10_000);
    expect(third).toMatchObject({ failures: 3, paused: true });
  });

  const base = { online: true, retry: undefined as QueueRetryState | undefined, now: 100_000, lastErrorCode: null as string | null };

  it('정상이면 보낸다', () => {
    expect(queueSendGate(base)).toEqual({ action: 'send' });
  });

  it('오프라인이면 보류(대기열 보존), 온라인 복귀 시 다시 보낼 수 있다', () => {
    expect(queueSendGate({ ...base, online: false })).toEqual({ action: 'wait', reason: 'offline', retryAfterMs: null });
    expect(queueSendGate({ ...base, online: true })).toEqual({ action: 'send' });
  });

  it('직전 오류가 auth/network/quota이면 즉시 정지, 다른 코드는 정지하지 않는다', () => {
    for (const code of ['auth', 'network', 'quota']) expect(queueSendGate({ ...base, lastErrorCode: code })).toEqual({ action: 'pause', reason: 'error' });
    for (const code of ['provider', 'protocol', 'unknown', 'model-unavailable', 'context-overflow']) expect(queueSendGate({ ...base, lastErrorCode: code })).toEqual({ action: 'send' });
  });

  it('백오프 시간이 남으면 대기(남은 ms 계산), 지나면 보내고, 3회 연속 실패면 정지', () => {
    const retry = recordQueueSendFailure(undefined, 100_000); // nextAt 103_000
    expect(queueSendGate({ ...base, retry, now: 100_500 })).toEqual({ action: 'wait', reason: 'backoff', retryAfterMs: 2_500 });
    expect(queueSendGate({ ...base, retry, now: 103_000 })).toEqual({ action: 'send' });
    const paused = [0, 1, 2].reduce<QueueRetryState | undefined>((state, i) => recordQueueSendFailure(state, 200_000 + i), undefined);
    expect(queueSendGate({ ...base, retry: paused, now: 999_999_999 })).toEqual({ action: 'pause', reason: 'retries' });
  });

  it('우선순위: 오프라인 > 오류 코드 > 재시도 정지 > 백오프', () => {
    const paused = recordQueueSendFailure(recordQueueSendFailure(recordQueueSendFailure(undefined, 0), 0), 0);
    expect(queueSendGate({ online: false, retry: paused, now: 1, lastErrorCode: 'auth' }).action).toBe('wait');
    expect(queueSendGate({ online: true, retry: paused, now: 1, lastErrorCode: 'auth' })).toEqual({ action: 'pause', reason: 'error' });
  });

  it('안내 문구는 지시서 문장 그대로다', () => {
    expect(QUEUE_PAUSED_NOTICE).toBe('네트워크 연결이 불안정하거나 세션 준비가 지연되어 자동 전송을 잠시 멈췄습니다. 연결 복구 후 예약 칩을 클릭해 전송할 수 있습니다.');
  });

  it('useStudio 소스: online/offline 구독 · 거부 시 백오프 기록 · 0ms 즉시 재삽입 없음 · 칩 클릭·성공·온라인 복귀 시 초기화', () => {
    const text = src('data/useStudio.ts');
    expect(text).toContain("window.addEventListener('online', goOnline)");
    expect(text).toContain("window.addEventListener('offline', goOffline)");
    expect(text).toContain('queueRetryRef.current.set(scoped, recordQueueSendFailure(');
    expect(text).toContain('queueSendGate({ online: isOnline');
    expect(text).toMatch(/const sendQueuedNow = useCallback\([\s\S]*?queueRetryRef\.current\.delete\(scoped\);/);
    expect(text).toMatch(/const goOnline = \(\) => \{\s*[^}]*queueRetryRef\.current\.clear\(\);/);
  });
});

describe('REQ-3 같은 오류 15초 (×N) 병합', () => {
  const T0 = Date.parse('2026-12-17T10:00:00.000Z');
  const at = (ms: number) => new Date(T0 + ms).toISOString();
  const err = (seq: number, ms: number, code: 'auth' | 'network' | 'quota' | 'unknown' = 'auth', message = 'Authentication required'): NormalizedChatEvent => ({
    sessionId: 's1', seq, at: at(ms), type: 'turn.error', turnId: null, code, message, retryable: false, gateRule: 'G-16',
  } as NormalizedChatEvent);
  const notices = (view: ChatView) => view.items.filter((item) => item.kind === 'notice');

  it('1초 간격 같은 오류 9회는 카드 1장 + ×9, at은 마지막 시각', () => {
    const view = applyChatEvents(emptyChatView('STARTING'), Array.from({ length: 9 }, (_, i) => err(i + 1, i * 1000)));
    const list = notices(view);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ level: 'error', code: 'auth', repeatCount: 9, at: at(8000) });
    expect(list[0]!.kind === 'notice' && list[0]!.text).toContain('로그인이 만료되었거나 필요합니다(G-16)');
  });

  it('처음 한 번은 repeatCount가 없고, 두 번째부터 2, 3… 으로 늘어난다', () => {
    const one = applyChatEvents(emptyChatView('STARTING'), [err(1, 0)]);
    expect(notices(one)[0]).not.toHaveProperty('repeatCount');
    const two = applyChatEvents(one, [err(2, 500)]);
    expect(notices(two)[0]).toMatchObject({ repeatCount: 2 });
    expect(notices(applyChatEvents(two, [err(3, 900)]))[0]).toMatchObject({ repeatCount: 3 });
  });

  it('다른 코드·다른 문구는 병합하지 않고 따로 쌓는다', () => {
    const view = applyChatEvents(emptyChatView('STARTING'), [err(1, 0, 'auth'), err(2, 1000, 'network', 'offline'), err(3, 2000, 'auth', 'Other message')]);
    expect(notices(view)).toHaveLength(3);
  });

  it('15초 이내는 병합(경계 포함), 15초를 넘기면 새 카드', () => {
    expect(ERROR_MERGE_WINDOW_MS).toBe(15_000);
    const within = applyChatEvents(emptyChatView('STARTING'), [err(1, 0), err(2, 15_000)]);
    expect(notices(within)).toHaveLength(1);
    const beyond = applyChatEvents(emptyChatView('STARTING'), [err(1, 0), err(2, 15_001)]);
    expect(notices(beyond)).toHaveLength(2);
    // 마지막 시각 기준으로 창이 이어진다(14초 간격으로 계속 오면 계속 합쳐짐).
    const chain = applyChatEvents(emptyChatView('STARTING'), [err(1, 0), err(2, 14_000), err(3, 28_000)]);
    expect(notices(chain)).toHaveLength(1);
    expect(notices(chain)[0]).toMatchObject({ repeatCount: 3 });
  });

  it('사이에 다른 항목이 끼면 병합하지 않는다', () => {
    const between: NormalizedChatEvent = { sessionId: 's1', seq: 2, at: at(500), type: 'session.notice', level: 'info', text: '재연결 시도' } as NormalizedChatEvent;
    const view = applyChatEvents(emptyChatView('STARTING'), [err(1, 0), between, err(3, 1000)]);
    expect(notices(view)).toHaveLength(3);
  });

  it('latestErrorCode: 맨 끝이 턴 오류 알림일 때만 그 코드', () => {
    const view = applyChatEvents(emptyChatView('STARTING'), [err(1, 0, 'network', 'offline')]);
    expect(latestErrorCode(view)).toBe('network');
    const info: NormalizedChatEvent = { sessionId: 's1', seq: 2, at: at(1000), type: 'session.notice', level: 'info', text: '복구됨' } as NormalizedChatEvent;
    expect(latestErrorCode(applyChatEvents(view, [info]))).toBeNull();
    expect(latestErrorCode(emptyChatView('IDLE_PROMPT'))).toBeNull();
    expect(latestErrorCode(undefined)).toBeNull();
  });

  it('NativeChatView: repeatCount > 1이면 ×N 배지, 1회면 배지 없음', () => {
    const render = (events: NormalizedChatEvent[]) => renderToStaticMarkup(createElement(NativeChatView, {
      view: applyChatEvents(emptyChatView('IDLE_PROMPT'), events), aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
    }));
    const many = render([err(1, 0), err(2, 1000), err(3, 2000)]);
    expect(many).toContain('repeat-count');
    expect(many).toContain('×3');
    expect(many).toContain('같은 오류 3회 반복');
    expect(many).not.toContain('style=');
    const once = render([err(1, 0)]);
    expect(once).not.toContain('repeat-count');
    expect(once).not.toContain('×');
  });
});

describe('REQ-1 한 줄 요약 표시 — 순수 함수', () => {
  it('taskWithTitle: 요약이 있으면 "TASK-NNN · 요약", 없거나 공백이면 "TASK-NNN"만(빈 구분자 없음)', () => {
    expect(taskWithTitle('TASK-152', 'Task 한 줄 요약 적용')).toBe('TASK-152 · Task 한 줄 요약 적용');
    for (const empty of [undefined, null, '', '   ']) expect(taskWithTitle('TASK-152', empty)).toBe('TASK-152');
  });

  it('formatBotTaskLine: 상태별 라벨 + 요약 폴백', () => {
    expect(formatBotTaskLine({ phase: 'working', taskId: 'TASK-150' }, '컨펌보드 복귀')).toBe('TASK-150 · 컨펌보드 복귀 처리 중');
    expect(formatBotTaskLine({ phase: 'working', taskId: 'TASK-150' }, undefined)).toBe('TASK-150 처리 중');
    expect(formatBotTaskLine({ phase: 'report-done-awaiting-head', taskId: 'TASK-150' }, '요약')).toBe('TASK-150 · 요약 보고 완료 · Head 전달 대기');
    expect(formatBotTaskLine({ phase: 'report-malformed', taskId: 'TASK-150' }, '요약')).toBe('TASK-150 · 요약 보고서 형식 확인 필요');
    expect(formatBotTaskLine({ phase: 'idle', taskId: 'TASK-150' }, '요약')).toBe('최근 완료: TASK-150 · 요약');
    expect(formatBotTaskLine({ phase: 'idle', taskId: null }, '요약')).toBeNull();
    expect(formatBotTaskLine(undefined, '요약')).toBeNull();
  });

  it('collectTaskTitles: 대기열이 우선, 빈 값은 제외', () => {
    const queue = [
      { ai: 'codex', taskId: 'TASK-1', status: '발행됨', recommendedModel: null, position: 1, title: '대기열 제목' },
      { ai: 'codex', taskId: 'TASK-2', status: '발행됨', recommendedModel: null, position: 2, title: '  ' },
      { ai: 'codex', taskId: 'TASK-3', status: '발행됨', recommendedModel: null, position: 3 },
    ] as QueueItem[];
    expect(collectTaskTitles(queue, { 'TASK-1': '옛 제목', 'TASK-3': '이슈드 제목' })).toEqual({ 'TASK-1': '대기열 제목', 'TASK-3': '이슈드 제목' });
  });

  it('통합 컨펌 항목: 배정 카드·게이트에 요약이 붙고, 없으면 기존 문구', () => {
    const issued: IssuedTask[] = [
      { taskId: 'TASK-070', ai: 'codex', recommendedModel: null, size: 'S', title: 'Discord 알림 정리' },
      { taskId: 'TASK-071', ai: 'codex', recommendedModel: null, size: 'S' },
    ];
    const gates = [{ gateId: 'g1', ruleId: 'G-05', taskId: 'TASK-060', sessionId: null }] as never;
    const items = buildConfirmBoardItems({ sessions: [], chats: {}, gates, switches: [], issued, roleProposals: [], roleFailovers: {}, retirements: [], taskTitles: { 'TASK-060': '보안 점검' } }, 0);
    const summaries = items.map((item) => item.summary);
    expect(summaries).toContain('TASK-070 · Discord 알림 정리 배정');
    expect(summaries).toContain('TASK-071 배정');
    expect(summaries).toContain('G-05 · TASK-060 · 보안 점검');
    const plain = buildConfirmBoardItems({ sessions: [], chats: {}, gates, switches: [], issued, roleProposals: [], roleFailovers: {}, retirements: [] }, 0).map((item) => item.summary);
    expect(plain).toContain('G-05 · TASK-060');
  });
});

describe('REQ-1 한 줄 요약 표시 — 화면', () => {
  const roles = [{ key: 'role-1', rank: 'Body' as const, cli: 'codex' as const, dept: '코어 구현팀' }];
  const conditions = { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh' } as never;
  const plans = { claude: 'max', codex: 'plus', gemini: 'pro' } as never;
  const card = (task: IssuedTask) => renderToStaticMarkup(createElement(DispatchConfirmCard, {
    task, roles, plans, conditions, allowAutoHighCost: false, quota: null, onConfirm: () => Promise.resolve(true),
  }));

  it('DispatchConfirmCard: TASK-NNN · 규모 아래에 요약(툴팁에 전체), 없으면 요약 줄 자체가 없다', () => {
    const withTitle = card({ taskId: 'TASK-152', ai: 'codex', recommendedModel: null, size: 'M', title: 'Task 한 줄 요약 전 화면 적용' });
    expect(withTitle).toContain('<span class="task-title-line" title="Task 한 줄 요약 전 화면 적용">Task 한 줄 요약 전 화면 적용</span>');
    expect(withTitle.indexOf('규모 M')).toBeLessThan(withTitle.indexOf('task-title-line'));
    const without = card({ taskId: 'TASK-152', ai: 'codex', recommendedModel: null, size: 'M' });
    expect(without).not.toContain('task-title-line');
    expect(without).toContain('<strong>TASK-152 · 규모 M</strong>'); // 요약이 없어도 헤더는 기존 그대로(빈 구분자 추가 없음)
  });

  const session: StudioSession = { key: 'role-1', title: '코어 구현팀 · Codex', role: { rank: 'Body', dept: '코어 구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' }, sessionId: 'sess-1' };
  const dispatchCtx = (taskTitles: Record<string, string>) => ({
    issued: [], roles, plans, conditions, allowAutoHighCost: false, quota: null, onConfirm: () => Promise.resolve({ ok: true, error: null }), onDismiss: noop, taskTitles,
  }) as never;
  const botHtml = (taskStatus: { phase: 'working' | 'idle'; taskId: string | null } | undefined, titles: Record<string, string>) => renderToStaticMarkup(createElement(BotInspector, {
    session, view: emptyChatView('BUSY'), state: 'BUSY', quota: undefined, settings: DEFAULT_GLOBAL_SETTINGS, plans,
    dispatch: dispatchCtx(titles), taskStatus: taskStatus as never, onOpenChat: noop, onModelSwitch: () => Promise.resolve(null), onClose: noop,
  }));

  it('BotInspector: "TASK-NNN · 한 줄 요약 처리 중"을 보이고, 요약이 없으면 "TASK-NNN 처리 중"', () => {
    const html = botHtml({ phase: 'working', taskId: 'TASK-152' }, { 'TASK-152': '요약 전 화면 적용' });
    expect(html).toContain('bot-task-line task-title-line');
    expect(html).toContain('TASK-152 · 요약 전 화면 적용 처리 중');
    expect(botHtml({ phase: 'working', taskId: 'TASK-152' }, {})).toContain('TASK-152 처리 중');
    expect(botHtml({ phase: 'working', taskId: 'TASK-152' }, {})).not.toContain('TASK-152 ·');
    expect(botHtml(undefined, { 'TASK-152': '요약' })).not.toContain('bot-task-line');
    expect(botHtml({ phase: 'idle', taskId: 'TASK-150' }, { 'TASK-150': '컨펌보드' })).toContain('최근 완료: TASK-150 · 컨펌보드');
  });

  const inspectorHtml = (taskTitles: Record<string, string> | undefined, queueTitle?: string) => renderToStaticMarkup(createElement(Inspector, {
    session, contracts: [], gates: [], switches: [], previews: [], newPreviewPaths: new Set<string>(), queueCap: 3,
    queue: [
      { ai: 'codex', taskId: 'TASK-100', status: '진행중', recommendedModel: 'GPT-6.2 Sol', position: 1, ...(queueTitle === undefined ? {} : { title: queueTitle }) },
      { ai: 'codex', taskId: 'TASK-101', status: '발행됨', recommendedModel: null, position: 2 },
    ] as QueueItem[],
    dispatch: dispatchCtx({}), ...(taskTitles === undefined ? {} : { taskTitles }), onApprovals: noop, onPreview: noop,
  }));

  it('Inspector: 현재 진행 중·세션 대기열 카드에 q.title ?? taskTitles[taskId], 없으면 줄 없음', () => {
    const html = inspectorHtml({ 'TASK-100': '맵에서 온 제목', 'TASK-101': '대기 작업 제목' });
    expect(html).toContain('title="맵에서 온 제목">맵에서 온 제목</div>');
    expect(html).toContain('title="대기 작업 제목">대기 작업 제목</div>');
    // 대기열 항목의 title이 맵보다 우선한다.
    expect(inspectorHtml({ 'TASK-100': '맵 제목' }, '대기열 제목')).toContain('>대기열 제목</div>');
    expect(inspectorHtml({ 'TASK-100': '맵 제목' }, '대기열 제목')).not.toContain('>맵 제목</div>');
    expect(inspectorHtml(undefined)).not.toContain('task-title-line');
  });

  it('OfficeView: 일하는 Body의 툴팁·낭독 라벨에 TASK-NNN · 요약 처리 중(요약이 없으면 기존 라벨 그대로)', () => {
    const body: StudioSession = { key: 'qa', title: 'QA', sessionId: 's-qa', role: { rank: 'Body', dept: 'QA', cli: 'codex', model: 'm', effort: 'high' } };
    const chat: ChatView = { ...emptyChatView('BUSY'), items: [{ kind: 'user', id: 'u1', at: '2026-12-17T00:00:00Z', turnId: 't1', text: 'TASK-050 진행해', origin: 'user' }] };
    const render = (taskTitles?: Record<string, string>) => renderToStaticMarkup(createElement(OfficeView, {
      sessions: [body], chats: { qa: chat }, states: { qa: 'BUSY' }, quota: null, settings: DEFAULT_GLOBAL_SETTINGS, theme: 'nocturne', selectedKey: null,
      onSelect: noop, ...(taskTitles === undefined ? {} : { taskTitles }),
    }));
    const withTitle = render({ 'TASK-050': '로그인 오류 수정' });
    expect(withTitle).toContain(' · 작업 중 · TASK-050 · 로그인 오류 수정 처리 중');
    const without = render();
    expect(without).toContain(' · 작업 중"');
    expect(without).not.toContain('TASK-050');
    expect(withTitle).not.toContain('style=');
  });
});

describe('DEC-33: HEX·인라인 style 없음', () => {
  it('이번 작업이 건드린 TSX에는 인라인 style={}이 없고, 추가한 CSS에는 HEX 컬러가 없다', () => {
    for (const file of ['components/shell/DispatchConfirmCard.tsx', 'components/shell/Inspector.tsx', 'components/office/BotInspector.tsx', 'components/views/ApprovalCenterView.tsx']) {
      expect(src(file), file).not.toMatch(/style=\{/);
    }
    const css = src('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain('.task-title-line');
    expect(css).toContain('-webkit-line-clamp: 2');
    expect(css).toContain('.repeat-count');
  });
});
