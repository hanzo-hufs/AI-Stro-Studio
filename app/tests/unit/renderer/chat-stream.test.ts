import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatTranscriptItem, NormalizedChatEvent } from '../../../contracts/protocol-engine';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import {
  MAX_VIEW_ITEMS,
  applyChatEvents,
  canInterrupt,
  canSwitchSurface,
  chatViewFromTranscript,
  emptyChatView,
  formatThinkingElapsed,
  groupChatItems,
  kickoffSent,
  oldestItemId,
  pendingApprovals,
  prependHistory,
  subSessionsOf,
  startThinkingTicker,
  turnErrorText,
  type ChatView,
  type ChatViewItem,
} from '../../../src/renderer/logic/chat-stream';

const S = 's1';
const T = 'turn-1';
let seq = 0;
const at = '2026-12-14T07:00:00Z';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function ev<E extends NormalizedChatEvent = NormalizedChatEvent>(e: DistributiveOmit<E, 'sessionId' | 'seq' | 'at'> & { readonly seq?: number }): E {
  seq += 1;
  return { sessionId: S, at, ...e, seq: e.seq ?? seq } as unknown as E;
}

function live(): ChatView {
  seq = 0;
  return applyChatEvents(emptyChatView('STARTING'), [
    ev({ type: 'session.bound', cli: 'claude', engine: 'claude-stream-json', providerSessionId: null, cliVersion: '2.1', model: 'Opus 5.5', effort: 'high', permissionMode: 'ask', resumed: false }),
    ev({ type: 'user.message', turnId: T, text: '안녕', origin: 'user', attachments: [] }),
    ev({ type: 'turn.started', turnId: T, origin: 'user' }),
  ]);
}

function find<K extends ChatViewItem['kind']>(view: ChatView, kind: K): Extract<ChatViewItem, { kind: K }>[] {
  return view.items.filter((i): i is Extract<ChatViewItem, { kind: K }> => i.kind === kind);
}

describe('대화 스트림 누적(NormalizedChatEvent → 화면 항목)', () => {
  it('생각 경과 시간은 0·59·60·3599초를 분·초로 표시하고 잘못된 시계값은 안전 대체한다', () => {
    const started = Date.parse('2026-12-15T00:00:00.000Z');
    expect(formatThinkingElapsed('2026-12-15T00:00:00.000Z', started)).toBe('0초 동안 생각 중');
    expect(formatThinkingElapsed('2026-12-15T00:00:00.000Z', started + 59_000)).toBe('59초 동안 생각 중');
    expect(formatThinkingElapsed('2026-12-15T00:00:00.000Z', started + 60_000)).toBe('1분 0초 동안 생각 중');
    expect(formatThinkingElapsed('2026-12-15T00:00:00.000Z', started + 3_599_000)).toBe('59분 59초 동안 생각 중');
    expect(formatThinkingElapsed('2026-12-15T00:00:00.000Z', started - 1)).toBe('생각 중…');
    expect(formatThinkingElapsed('2026-12-15T00:00:00.000Z', Number.NaN)).toBe('생각 중…');
    expect(formatThinkingElapsed('invalid', started)).toBe('생각 중…');
  });

  it('생각 경과 타이머는 초당 한 번 갱신하고 정리 뒤에는 호출되지 않는다', () => {
    vi.useFakeTimers();
    const onTick = vi.fn();
    const stop = startThinkingTicker(onTick);
    try {
      vi.advanceTimersByTime(2_000);
      expect(onTick).toHaveBeenCalledTimes(2);
      stop();
      vi.advanceTimersByTime(2_000);
      expect(onTick).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it('session.bound로 모델·권한 모드를 기억하고 turn.started에서 BUSY가 된다', () => {
    const v = live();
    expect(v.model).toBe('Opus 5.5');
    expect(v.effort).toBe('high');
    expect(v.permissionMode).toBe('ask');
    expect(v.state).toBe('BUSY');
    expect(v.activeTurnId).toBe(T);
    expect(find(v, 'user')[0]).toMatchObject({ text: '안녕', origin: 'user', turnId: T });
  });

  it('같은 messageId의 text.delta를 이어 붙이고 turn.completed에서 스트리밍을 끝낸다', () => {
    let v = live();
    v = applyChatEvents(v, [ev({ type: 'text.delta', turnId: T, messageId: 'm1', delta: '**안' }), ev({ type: 'text.delta', turnId: T, messageId: 'm1', delta: '녕**' })]);
    expect(find(v, 'assistant')).toHaveLength(1);
    expect(find(v, 'assistant')[0]).toMatchObject({ markdown: '**안녕**', streaming: true });
    v = applyChatEvents(v, [ev({ type: 'turn.completed', turnId: T, stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, thinkingTokens: null, contextUsed: 15, contextSize: 200000 } })]);
    expect(find(v, 'assistant')[0]?.streaming).toBe(false);
    expect(v.state).toBe('IDLE_PROMPT');
    expect(v.activeTurnId).toBeNull();
    expect(v.usage?.contextUsed).toBe(15);
    expect(find(v, 'turn-end')[0]?.stopReason).toBe('end_turn');
  });

  it('thinking.delta는 같은 messageId의 답변과 섞이지 않고 별도 접힘 항목이 된다', () => {
    let v = live();
    v = applyChatEvents(v, [
      ev({ type: 'thinking.delta', turnId: T, messageId: 'm1', delta: '생각1 ', summarized: true, estimatedTokens: 12 }),
      ev({ type: 'thinking.delta', turnId: T, messageId: 'm1', delta: '생각2', summarized: true, estimatedTokens: 30 }),
      ev({ type: 'text.delta', turnId: T, messageId: 'm1', delta: '답' }),
    ]);
    expect(find(v, 'thinking')[0]).toMatchObject({ text: '생각1 생각2', summarized: true, estimatedTokens: 30 });
    expect(find(v, 'assistant')[0]?.markdown).toBe('답');
  });

  it('tool.started.input이 전체 입력이며 tool.delta(input)은 진행 표시만 늘리고 input에 절대 이어 붙이지 않는다', () => {
    let v = live();
    const full = '{"file_path":"a.ts","content":"x"}';
    v = applyChatEvents(v, [
      ev({ type: 'tool.started', turnId: T, toolCallId: 'c1', kind: 'edit', name: 'Write', title: 'a.ts', input: full, paths: ['a.ts'], parentToolCallId: null, subagentLabel: null }),
      ev({ type: 'tool.delta', turnId: T, toolCallId: 'c1', stream: 'input', delta: '{"file_' }),
      ev({ type: 'tool.delta', turnId: T, toolCallId: 'c1', stream: 'input', delta: 'path":"a.ts"' }),
    ]);
    const tool = find(v, 'tool')[0];
    expect(tool?.input).toBe(full);
    expect(tool?.inputDeltaChars).toBe('{"file_'.length + 'path":"a.ts"'.length);
    expect(tool?.status).toBe('running');
  });

  it('tool.delta(output)은 실행 중 출력에 붙고 tool.completed의 요약 출력이 최종값이 된다', () => {
    let v = live();
    v = applyChatEvents(v, [
      ev({ type: 'tool.started', turnId: T, toolCallId: 'c2', kind: 'execute', name: 'Bash', title: 'npm test', input: 'npm test', paths: [], parentToolCallId: null, subagentLabel: null }),
      ev({ type: 'tool.delta', turnId: T, toolCallId: 'c2', stream: 'output', delta: 'line1\n' }),
    ]);
    expect(find(v, 'tool')[0]?.output).toBe('line1\n');
    v = applyChatEvents(v, [
      ev({ type: 'tool.completed', turnId: T, toolCallId: 'c2', status: 'completed', output: '통과 3', exitCode: 0, changes: [{ path: 'a.ts', kind: 'update', diff: '@@ -1 +1 @@' }] }),
    ]);
    expect(find(v, 'tool')[0]).toMatchObject({ status: 'completed', output: '통과 3', exitCode: 0 });
    expect(find(v, 'tool')[0]?.changes).toHaveLength(1);
  });

  it('이미 반영한 seq 이하의 이벤트(재전송·중복 묶음)는 무시한다', () => {
    let v = live();
    const d = ev<NormalizedChatEvent>({ type: 'text.delta', turnId: T, messageId: 'm1', delta: 'A' });
    v = applyChatEvents(v, [d]);
    v = applyChatEvents(v, [d, { ...d }]);
    expect(find(v, 'assistant')[0]?.markdown).toBe('A');
    expect(v.lastSeq).toBe(d.seq);
  });

  it('approval.requested는 열린 승인으로 세고 AWAITING_USER_TUI, approval.resolved로 닫으면 BUSY로 돌아간다', () => {
    let v = live();
    v = applyChatEvents(v, [
      ev({ type: 'approval.requested', turnId: T, approvalId: 'ap1', toolCallId: 'c1', toolName: 'Bash', kind: 'command', title: 'rm -rf dist', detail: 'rm -rf dist', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'] }),
    ]);
    expect(v.state).toBe('AWAITING_USER_TUI');
    expect(pendingApprovals(v).map((a) => a.approvalId)).toEqual(['ap1']);
    expect(canSwitchSurface(v)).toBe(false);
    v = applyChatEvents(v, [ev({ type: 'approval.resolved', turnId: T, approvalId: 'ap1', outcome: 'deny' })]);
    expect(v.state).toBe('BUSY');
    expect(pendingApprovals(v)).toHaveLength(0);
    expect(find(v, 'approval')[0]?.outcome).toBe('deny');
  });

  it('턴이 끝나면 실행 중 도구는 interrupted, 닫히지 않은 승인은 expired로 정리한다', () => {
    let v = live();
    v = applyChatEvents(v, [
      ev({ type: 'tool.started', turnId: T, toolCallId: 'c3', kind: 'execute', name: 'Bash', title: 'sleep', input: 'sleep 9', paths: [], parentToolCallId: null, subagentLabel: null }),
      ev({ type: 'approval.requested', turnId: T, approvalId: 'ap2', toolCallId: 'c3', toolName: 'Bash', kind: 'command', title: 'sleep', detail: '', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'] }),
      ev({ type: 'turn.completed', turnId: T, stopReason: 'interrupted', usage: null }),
    ]);
    expect(find(v, 'tool')[0]?.status).toBe('interrupted');
    expect(find(v, 'approval')[0]?.outcome).toBe('expired');
    expect(v.openApprovals).toEqual([]);
    expect(v.state).toBe('IDLE_PROMPT');
  });

  it('DEC-215: 핫스왑·새 턴에서 같은 숫자 approvalId("77")가 재사용돼도 이전 완료 기록에 덮어쓰지 않고 새 열린 카드를 하단에 추가한다', () => {
    let v = live();
    v = applyChatEvents(v, [
      ev({ type: 'approval.requested', turnId: T, approvalId: '77', toolCallId: 'c1', toolName: 'Bash', kind: 'command', title: '이전 명령', detail: 'echo old', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'] }),
      ev({ type: 'approval.resolved', turnId: T, approvalId: '77', outcome: 'allow-once' }),
      ev({ type: 'turn.completed', turnId: T, stopReason: 'end_turn', usage: null }),
    ]);
    // 인플레이스 핫스왑 후 새 턴에서 agy/codex가 동일한 요청 번호 "77"을 다시 발행
    const T2 = 'turn-2-after-hotswap';
    v = applyChatEvents(v, [
      ev({ type: 'turn.started', turnId: T2, origin: 'user' }),
      ev({ type: 'approval.requested', turnId: T2, approvalId: '77', toolCallId: 'c2', toolName: 'Bash', kind: 'command', title: '새 명령', detail: 'echo new', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'] }),
    ]);
    const approvals = find(v, 'approval');
    expect(approvals).toHaveLength(2);
    expect(approvals[0]).toMatchObject({ turnId: T, approvalId: '77', outcome: 'allow-once', title: '이전 명령' });
    expect(approvals[1]).toMatchObject({ turnId: T2, approvalId: '77', outcome: null, title: '새 명령' });
    expect(approvals[0]?.id).not.toBe(approvals[1]?.id);
    expect(v.openApprovals).toEqual(['77']);
    expect(pendingApprovals(v)).toHaveLength(1);
    expect(v.state).toBe('AWAITING_USER_TUI');
    // 묶음 밖 독립 카드로 노출돼야 한다(접힌 묶음 속에 숨지 않음)
    const grouped = groupChatItems(v.items);
    const last = grouped.at(-1);
    expect(last?.kind === 'item' && last.item.kind === 'approval' && last.item.outcome === null && last.item.title === '새 명령').toBe(true);
    // 새 턴의 승인 해결 시 이전 턴 기록이 아닌 새 턴의 열린 카드만 닫힌다
    v = applyChatEvents(v, [ev({ type: 'approval.resolved', turnId: T2, approvalId: '77', outcome: 'deny' })]);
    expect(pendingApprovals(v)).toHaveLength(0);
    expect(find(v, 'approval')[0]?.outcome).toBe('allow-once');
    expect(find(v, 'approval')[1]?.outcome).toBe('deny');
    expect(v.state).toBe('BUSY');
  });

  it('usage.updated는 실시간 토큰·문맥 게이지 값을 바꾼다', () => {
    let v = live();
    v = applyChatEvents(v, [ev({ type: 'usage.updated', turnId: T, usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, thinkingTokens: 5, contextUsed: 1200, contextSize: 200000 } })]);
    expect(v.usage?.contextUsed).toBe(1200);
    expect(v.usage?.contextSize).toBe(200000);
  });

  it('media.generated는 미리보기 링크용 미디어 항목이 된다', () => {
    let v = live();
    v = applyChatEvents(v, [ev({ type: 'media.generated', turnId: T, mediaId: 'img1', kind: 'image', path: 'C:\\out\\hero.png', mime: 'image/png', toolCallId: null, origin: 'provider-event' })]);
    expect(find(v, 'media')[0]).toMatchObject({ path: 'C:\\out\\hero.png', mime: 'image/png' });
  });

  it('turn.error·session.notice·session.exited는 알림 항목이 되고 오류 코드는 한국어 문구로 바뀐다', () => {
    let v = live();
    v = applyChatEvents(v, [
      ev({ type: 'turn.error', turnId: T, code: 'quota', message: 'rate limited', retryable: false, gateRule: 'G-16' }),
      ev({ type: 'session.notice', level: 'warning', code: 'rate-limit', text: '한도 80%', gateRule: null }),
      ev({ type: 'session.exited', reason: 'crash', exitCode: 1, signal: null }),
    ]);
    const notices = find(v, 'notice');
    expect(notices[0]?.level).toBe('error');
    expect(notices[0]?.text).toContain(turnErrorText('quota'));
    expect(notices[1]?.text).toBe('한도 80%');
    expect(v.state).toBe('EXITED');
    expect(v.exited).toBe(true);
    expect(turnErrorText('auth')).toMatch(/로그인/);
  });

  it('중단은 BUSY·승인 대기에서만, 화면 전환은 유휴일 때만 가능하다', () => {
    const idle = applyChatEvents(emptyChatView('STARTING'), [
      ev({ type: 'session.bound', cli: 'agy', engine: 'agy-acp', providerSessionId: null, cliVersion: null, model: null, effort: null, permissionMode: 'plan', resumed: true }),
    ]);
    expect(idle.state).toBe('IDLE_PROMPT');
    expect(canInterrupt(idle)).toBe(false);
    expect(canSwitchSurface(idle)).toBe(true);
    const busy = live();
    expect(canInterrupt(busy)).toBe(true);
    expect(canSwitchSurface(busy)).toBe(false);
  });
});

describe('저장된 대화 기록 복원 · 이전 대화 더 보기', () => {
  const items: ChatTranscriptItem[] = [
    { kind: 'user', id: 'i1', at, turnId: 't0', text: 'START', origin: 'kickoff' },
    { kind: 'assistant', id: 'i2', at, turnId: 't0', markdown: '질문 3개' },
    { kind: 'tool', id: 'i3', at, turnId: 't0', toolKind: 'subagent', name: 'Task', title: '조사', input: '{}', status: 'completed', output: 'ok', exitCode: null, changes: [] },
    { kind: 'turn-end', id: 'i4', at, turnId: 't0', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 2, cachedInputTokens: null, thinkingTokens: null, contextUsed: 50, contextSize: 100 } },
  ];

  it('ChatTranscriptItem[]을 한 번에 화면 항목으로 바꾸고 마지막 사용량을 복원한다', () => {
    const v = chatViewFromTranscript(items, true, 'IDLE_PROMPT');
    expect(v.items).toHaveLength(4);
    expect(v.hasMore).toBe(true);
    expect(v.state).toBe('IDLE_PROMPT');
    expect(v.usage?.contextUsed).toBe(50);
    expect(find(v, 'assistant')[0]?.streaming).toBe(false);
    expect(oldestItemId(v)).toBe('i1');
    expect(kickoffSent(v)).toBe(true);
  });

  it('위쪽 기록을 앞에 붙이되 같은 id는 한 번만 둔다', () => {
    const v = chatViewFromTranscript(items.slice(2), true, null);
    const older = prependHistory(v, items.slice(0, 3), false);
    expect(older.items.map((i) => i.id)).toEqual(['i1', 'i2', 'i3', 'i4']);
    expect(older.hasMore).toBe(false);
  });

  it('서브에이전트 도구는 하위 세션 목록이 되고 실행 중이 먼저 온다', () => {
    let v = chatViewFromTranscript(items, false, 'IDLE_PROMPT');
    v = applyChatEvents(v, [
      { sessionId: S, seq: 1, at, type: 'turn.started', turnId: 't1', origin: 'user' },
      { sessionId: S, seq: 2, at, type: 'tool.started', turnId: 't1', toolCallId: 'sub2', kind: 'subagent', name: 'Task', title: '리뷰', input: '{}', paths: [], parentToolCallId: null, subagentLabel: '리뷰어' },
    ]);
    const subs = subSessionsOf(v);
    expect(subs.map((s) => [s.label, s.running])).toEqual([
      ['리뷰어', true],
      ['조사', false],
    ]);
  });

  it('화면 항목 수는 상한을 넘지 않고, 잘라낸 경우 hasMore가 켜진다', () => {
    const many: ChatTranscriptItem[] = Array.from({ length: MAX_VIEW_ITEMS + 5 }, (_, i) => ({ kind: 'notice', id: `n${i}`, at, level: 'info', text: `${i}` }));
    const v = chatViewFromTranscript(many, false, null);
    expect(v.items).toHaveLength(MAX_VIEW_ITEMS);
    expect(v.hasMore).toBe(true);
    expect(v.items[0]?.id).toBe('n5');
  });
});

// --- TASK-040 REQ-4 · DEC-51: 승인 기록 접기 · AI 플랫 출력 · 'handover' 라벨 ---
describe('승인 기록 접기 통합(groupChatItems)', () => {
  const noop = () => undefined;
  const toolPair = (id: string, base: number): NormalizedChatEvent[] => [
    { sessionId: S, seq: base, at, type: 'tool.started', turnId: T, toolCallId: id, kind: 'read', name: 'Read', title: `${id}.ts`, input: '', paths: [], parentToolCallId: null, subagentLabel: null },
    { sessionId: S, seq: base + 1, at, type: 'tool.completed', turnId: T, toolCallId: id, status: 'completed', output: 'ok', exitCode: 0, changes: [] },
  ];
  const request = (approvalId: string, seqNo: number): NormalizedChatEvent => ({
    sessionId: S, seq: seqNo, at, type: 'approval.requested', turnId: T, approvalId, toolCallId: 'c1', toolName: 'Bash', kind: 'command', title: `명령 ${approvalId}`, detail: 'npm test', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
  });
  const resolved = (approvalId: string, seqNo: number): NormalizedChatEvent => ({ sessionId: S, seq: seqNo, at, type: 'approval.resolved', turnId: T, approvalId, outcome: 'allow-once' });

  it('결정이 끝난 승인 기록은 연속된 도구·생각과 한 활동 묶음으로 접히고 요약에 승인 건수가 붙는다', () => {
    let v = emptyChatView('BUSY');
    v = applyChatEvents(v, [
      { sessionId: S, seq: 1, at, type: 'thinking.delta', turnId: T, messageId: 'th1', delta: '생각', summarized: false, estimatedTokens: null },
      ...toolPair('a', 2),
      request('ap1', 4),
      resolved('ap1', 5),
      request('ap2', 6),
      resolved('ap2', 7),
      ...toolPair('b', 8),
    ]);
    const grouped = groupChatItems(v.items);
    expect(grouped.map((g) => g.kind)).toEqual(['activity-group']);
    const g = grouped[0]!;
    if (g.kind !== 'activity-group') throw new Error('묶음이어야 함');
    expect(g.items.map((i) => i.kind)).toEqual(['thinking', 'tool', 'approval', 'approval', 'tool']);
    expect(g.summary).toBe('작업 과정 5단계 (Read 2건 · 생각 과정 · 승인 2건)');
  });

  it('아직 결정되지 않은 승인 요청은 절대 접지 않고 묶음 밖 독립 카드로 남긴다(앞뒤 묶음은 분리)', () => {
    let v = emptyChatView('BUSY');
    v = applyChatEvents(v, [...toolPair('a', 1), request('open', 3), ...toolPair('b', 4)]);
    const grouped = groupChatItems(v.items);
    expect(grouped.map((g) => g.kind)).toEqual(['activity-group', 'item', 'activity-group']);
    const mid = grouped[1]!;
    expect(mid.kind === 'item' && mid.item.kind === 'approval' && mid.item.outcome === null).toBe(true);
    for (const g of grouped) if (g.kind === 'activity-group') expect(g.items.some((i) => i.kind === 'approval')).toBe(false);
  });

  it('턴 종료로 만료(expired)된 승인도 결정이 끝난 기록이라 접힌다', () => {
    let v = emptyChatView('BUSY');
    v = applyChatEvents(v, [request('x', 1), { sessionId: S, seq: 2, at, type: 'turn.completed', turnId: T, stopReason: 'end_turn', usage: null }]);
    const grouped = groupChatItems(v.items);
    expect(grouped[0]?.kind).toBe('activity-group');
  });

  it('렌더: 접힌 승인 기록은 ActivityGroupCard 안(기본 접힘)에, 미결정 승인은 밖에 펼친 카드(승인 버튼)로 나온다', () => {
    let v = emptyChatView('BUSY');
    v = applyChatEvents(v, [request('done', 1), resolved('done', 2), request('open', 3)]);
    const html = renderToStaticMarkup(
      createElement(NativeChatView, { view: v, aiName: '지휘실 · Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop }),
    );
    expect(html).toContain('작업 과정 1단계 (승인 1건) — 펼쳐보기');
    expect(html).not.toMatch(/<details class="activity-group[^"]*" open/);
    const groupEnd = html.indexOf('</details>', html.indexOf('activity-group'));
    const doneAt = html.indexOf('명령 done');
    const openAt = html.indexOf('명령 open');
    expect(doneAt).toBeGreaterThan(-1);
    expect(doneAt).toBeLessThan(groupEnd);
    expect(openAt).toBeGreaterThan(groupEnd);
    expect(html).toContain('승인이 필요합니다 · 명령 open');
    expect(html).toContain('승인 기록 · 명령 done');
    expect(html).toContain('이번만 허용');
  });
});

describe('AI 플랫 출력(말풍선 제거) · handover 턴 라벨', () => {
  const noop = () => undefined;
  const render = (v: ChatView) =>
    renderToStaticMarkup(createElement(NativeChatView, { view: v, aiName: '지휘실 · Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop }));

  it("사용자 메시지만 .bubble이고, AI 응답(.turn.ai)은 말풍선 없는 .ai-body로 렌더된다(스트리밍 커서 유지)", () => {
    let v = emptyChatView('BUSY');
    v = applyChatEvents(v, [
      { sessionId: S, seq: 1, at, type: 'user.message', turnId: T, text: '표 만들어줘', origin: 'user', attachments: [] },
      { sessionId: S, seq: 2, at, type: 'text.delta', turnId: T, messageId: 'm1', delta: '| a | b |' },
    ]);
    const html = render(v);
    const userTurn = html.slice(html.indexOf('class="turn user'), html.indexOf('class="turn ai'));
    const aiTurn = html.slice(html.indexOf('class="turn ai'));
    expect(userTurn).toContain('class="bubble"');
    expect(aiTurn).not.toContain('bubble');
    expect(aiTurn).toContain('ai-body streaming');
  });

  it("origin 'handover' 사용자 턴은 `권한대행 인계` 라벨로 보인다(기존 라벨 유지)", () => {
    const label = (origin: 'user' | 'kickoff' | 'chain' | 'handover') => {
      let v = emptyChatView('IDLE_PROMPT');
      v = applyChatEvents(v, [{ sessionId: S, seq: 1, at, type: 'user.message', turnId: `t-${origin}`, text: '브리핑', origin, attachments: [] }]);
      return render(v);
    };
    expect(label('handover')).toContain('권한대행 인계');
    expect(label('user')).toContain('>사용자<');
    expect(label('kickoff')).toContain('START 킥오프');
    expect(label('chain')).toContain('자동 체인');
  });

  it('CSS: .turn.ai는 전체 폭·투명 배경·테두리/둥근모서리 없음, .turn.user .bubble만 말풍선 스타일', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/layout.css'), 'utf8');
    expect(css).toMatch(/\.turn\.ai\s*\{\s*max-width:\s*100%;\s*\}/);
    const flat = css.slice(css.indexOf('.turn.ai .ai-body'));
    const block = flat.slice(0, flat.indexOf('}'));
    expect(block).toContain('background: transparent');
    expect(block).toContain('border: none');
    expect(block).toContain('border-radius: 0');
    expect(block).toContain('padding: 2px 0');
    expect(css).toContain('.turn.user .bubble {');
    const office = readFileSync(resolve(__dirname, '../../../src/renderer/styles/office.css'), 'utf8');
    expect(office).toContain('.turn .ai-body.streaming::after');
  });
});

describe('생각 중 경과 시간 · 접근성 진행 표시', () => {
  const noop = () => undefined;

  it('생각 항목을 경과 시간·정적 점 표시로 그리고 시작 알림은 한 번만 제공한다', () => {
    const view = applyChatEvents(emptyChatView('BUSY'), [
      { sessionId: S, seq: 1, at, type: 'thinking.delta', turnId: T, messageId: 'thinking-1', delta: '생각', summarized: false, estimatedTokens: null },
    ]);
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view, aiName: 'Claude', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop, animationsEnabled: false,
    }));

    expect(html).toContain('thinking-dots is-static');
    expect(html).toContain('aria-hidden="true">');
    expect(html.match(/생각을 시작했습니다\./g)).toHaveLength(1);
    expect(html).toContain('aria-live="polite">생각을 시작했습니다.');
  });

  it('점 애니메이션은 prefers-reduced-motion에서 정지된 말줄임표로 바뀌며 색상 리터럴을 쓰지 않는다', () => {
    const css = readFileSync(resolve(__dirname, '../../../src/renderer/styles/base.css'), 'utf8');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('.thinking-dots.is-animated::before { content: \'…\'; }');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it('중간보고 요청 프롬프트는 origin이 user여도 기본 접힘 카드로 렌더링하고 일반 사용자 메시지는 펼친다', () => {
    const reqText = [
      '[중간보고 요청] (TASK-387) 지금까지의 진행 상황을 3~4줄로 짧게 보고해 주세요.',
      '보고 마지막에는 코드펜스(```) 밖 일반 텍스트 한 줄로 아래 마커를 정확히 출력해 주세요:',
      '<!-- PROGRESS-REPORT: {"taskId":"TASK-387","stage":"현재 단계 1줄","editedFiles":[],"remaining":"남은 작업 1줄","blocked":false} -->',
      '중요: 중간보고 직후 멈추거나 대기하지 말고, 같은 턴에서 중단했던 원래 작업을 즉시 이어서 진행하세요.',
    ].join('\n');
    const view = applyChatEvents(emptyChatView('BUSY'), [
      { sessionId: S, seq: 1, at, type: 'user.message', turnId: T, origin: 'user', text: reqText, attachments: [] },
      { sessionId: S, seq: 2, at, type: 'user.message', turnId: 't-2', origin: 'user', text: '[중간보고 요청] 그냥 일반 대화입니다', attachments: [] },
    ]);
    const html = renderToStaticMarkup(createElement(NativeChatView, {
      view, aiName: 'Codex', loadingMore: false, onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
    }));

    expect(html).toContain('app-turn-fold');
    expect(html).toContain('중간보고 요청 (TASK-387)');
    expect(html).toContain('약 4줄');
    expect(html).toContain('<div class="bubble"');
    expect(html).toContain('그냥 일반 대화입니다');
  });
});
