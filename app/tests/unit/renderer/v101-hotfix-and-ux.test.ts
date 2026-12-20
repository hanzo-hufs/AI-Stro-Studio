/**
 * v1.0.1 핫픽스(P0 5종) + 채팅 UX 업그레이드(P1 3종) 렌더러 단위 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PersonalPlansConfig } from '../../../contracts/ipc-channels';
import { BotInspector } from '../../../src/renderer/components/office/BotInspector';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { NativeChatView } from '../../../src/renderer/components/session/NativeChatView';
import { applyHubEventToIssued, type StudioSession } from '../../../src/renderer/data/useStudio';
import { applyChatEvents, emptyChatView, groupChatItems, lastUserTurnInfo } from '../../../src/renderer/logic/chat-stream';
import { DEFAULT_GLOBAL_SETTINGS } from '../../../src/renderer/logic/settings';
import { buildRolesForOrg } from '../../../src/renderer/logic/wizard';

const noop = () => undefined;

describe('P0-0 · P1-6 · P1-7: Composer 항상 입력 가능 · IME onBlur · 예약/끼어들기 · 이미지 첨부', () => {
  it('BUSY 상태에서도 textarea가 활성화되고 [예약 전송] + [바로 끼어들기] + 예약 칩을 렌더링한다', () => {
    const html = renderToStaticMarkup(
      createElement(Composer, {
        target: '코어 개발팀 · Claude',
        disabled: false,
        mode: 'busy',
        queued: [{ id: 'q1', text: '다음으로 테스트도 돌려줘', attachments: [], createdAt: '2026-12-15T00:00:00Z' }],
        onSend: () => true,
        onSteer: () => true,
        onCancelQueued: noop,
        onStageImage: async () => ({ ok: true, path: '/tmp/a.png', error: null }),
      }),
    );
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(html).toContain('예약 전송');
    expect(html).toContain('바로 끼어들기');
    expect(html).toContain('다음으로 테스트도 돌려줘');
    expect(html).not.toContain('📎 이미지 첨부');
  });

  it('Composer 소스에 onBlur IME compositionEnd 가드와 onPaste/onDrop 이미지 핸들러가 포함된다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/session/Composer.tsx'), 'utf8');
    expect(src).toContain('onBlur={() => guard.compositionEnd()}');
    expect(src).toContain('onPaste={onPaste}');
    expect(src).toContain('onDrop={onDrop}');
  });

  it('exited 상태일 때만 textarea를 비활성화한다', () => {
    const html = renderToStaticMarkup(
      createElement(Composer, { target: '지휘실', disabled: true, mode: 'exited', onSend: () => false }),
    );
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });
});

describe('P0-1: useStudio 과거 완료 지시서 필터링(applyHubEventToIssued)', () => {
  it('report.state COMPLETE 및 STATUS.md 검수완료/취소됨/대체됨 작업은 순서와 무관하게 배정 컨펌 목록에서 제외한다', () => {
    let state = { issued: [] as ReturnType<typeof applyHubEventToIssued>['issued'], closed: new Set<string>() as ReadonlySet<string> };
    // 먼저 task.issued가 온 뒤 완료되는 경우
    state = applyHubEventToIssued(state.issued, state.closed, {
      type: 'task.issued', ai: 'codex', taskId: 'TASK-001', size: 'S', dep: 'D0', recommendedModel: 'Sol', contracts: [],
    });
    expect(state.issued.map((t) => t.taskId)).toEqual(['TASK-001']);
    state = applyHubEventToIssued(state.issued, state.closed, {
      type: 'report.state', ai: 'codex', taskId: 'TASK-001', state: 'COMPLETE', overall: '완료',
    });
    expect(state.issued).toEqual([]);

    // 먼저 STATUS.md 종결이 온 뒤 task.issued가 늦게 도착하는 경우
    state = applyHubEventToIssued(state.issued, state.closed, {
      type: 'status.changed', taskId: 'TASK-002', from: null, to: '검수완료', rev: 10,
    });
    state = applyHubEventToIssued(state.issued, state.closed, {
      type: 'status.changed', taskId: 'TASK-003', from: null, to: '취소됨', rev: 10,
    });
    state = applyHubEventToIssued(state.issued, state.closed, {
      type: 'status.changed', taskId: 'TASK-004', from: null, to: '대체됨', rev: 10,
    });
    for (const taskId of ['TASK-002', 'TASK-003', 'TASK-004', 'TASK-005']) {
      state = applyHubEventToIssued(state.issued, state.closed, {
        type: 'task.issued', ai: 'claude', taskId, size: 'M', dep: 'D0', recommendedModel: null, contracts: [],
      });
    }
    expect(state.issued.map((t) => t.taskId)).toEqual(['TASK-005']);
  });
});

describe('P0-3: BotInspector 승인 대기 및 배정 컨펌 카드 노출', () => {
  it('봇에 걸린 미결 승인 카드와 배정 컨펌 카드를 상단에 바로 렌더링한다', () => {
    const session: StudioSession = {
      key: 'role-1',
      title: '코어 개발팀 · Claude',
      role: { rank: 'Body', dept: '코어 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' },
      sessionId: 'sess-1',
    };
    const view = applyChatEvents(emptyChatView('BUSY'), [
      {
        sessionId: 'sess-1', seq: 1, at: '2026-12-15T00:00:00Z', type: 'approval.requested',
        turnId: 't1', approvalId: 'ap-1', toolCallId: 'tc-1', toolName: 'Bash', kind: 'command',
        title: 'npm test 실행 승인', detail: 'npm test', changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03'],
      },
    ]);
    const plans: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' };
    const html = renderToStaticMarkup(
      createElement(BotInspector, {
        session,
        view,
        state: 'AWAITING_USER_TUI',
        quota: undefined,
        settings: DEFAULT_GLOBAL_SETTINGS,
        plans,
        dispatch: {
          issued: [{ taskId: 'TASK-038', ai: 'claude', recommendedModel: 'Sonnet 5.5 + high', size: 'S' }],
          roles: [
            { key: 'role-0', rank: 'Head', cli: 'agy', dept: '지휘실' },
            { key: 'role-1', rank: 'Body', cli: 'claude', dept: '코어 개발팀' },
          ],
          plans,
          conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh' },
          allowAutoHighCost: false,
          quota: null,
          onConfirm: async () => ({ ok: true, error: null }),
          onDismiss: noop,
        },
        onDecideApproval: noop,
        onOpenChat: noop,
        onModelSwitch: async () => null,
        onClose: noop,
      }),
    );
    expect(html).toContain('승인 대기 (1)');
    expect(html).toContain('npm test 실행 승인');
    expect(html).toContain('이번만 허용');
    expect(html).toContain('지시서 배정 컨펌 (1)');
    expect(html).toContain('TASK-038');
    expect(html).toContain('컨펌 및 자동 배정 실행 →');
  });
});

describe('P0-4: 마법사 4-AI 시 Copilot 역할 자동 편성', () => {
  it('plans.copilot이 활성화된 4-AI 구성이면 프리셋 A/B/C 모두 4번째 역할로 Copilot을 편성한다', () => {
    const fourAi: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student' };
    let seq = 0;
    const gen = () => `id-${++seq}`;
    for (const preset of ['A', 'B', 'C'] as const) {
      const roles = buildRolesForOrg(preset, fourAi, gen);
      expect(roles).toHaveLength(4);
      const copilotRole = roles[3];
      expect(copilotRole).toMatchObject({
        rank: 'Body',
        dept: '테스트·문서 보조팀',
        cli: 'copilot',
        model: 'auto',
        effort: 'medium',
      });
    }
  });
});

describe('P1-5: 도구 호출·사고 과정 로그 1줄 접힘 그룹', () => {
  it('연속된 thinking과 tool 항목을 기본 접힌 1줄 요약 카드(activity-group)로 묶는다', () => {
    let view = emptyChatView('IDLE_PROMPT');
    view = applyChatEvents(view, [
      { sessionId: 's1', seq: 1, at: '2026-12-15T00:00:00Z', type: 'user.message', turnId: 't1', text: '코드 분석해줘', origin: 'user', attachments: [] },
      { sessionId: 's1', seq: 2, at: '2026-12-15T00:00:01Z', type: 'thinking.delta', turnId: 't1', messageId: 'th1', delta: '파일을 읽어보자', summarized: false, estimatedTokens: 120 },
      { sessionId: 's1', seq: 3, at: '2026-12-15T00:00:02Z', type: 'tool.started', turnId: 't1', toolCallId: 'c1', kind: 'read', name: 'read_file', title: 'a.ts', input: '', paths: ['a.ts'], parentToolCallId: null, subagentLabel: null },
      { sessionId: 's1', seq: 4, at: '2026-12-15T00:00:03Z', type: 'tool.completed', turnId: 't1', toolCallId: 'c1', status: 'completed', output: 'ok', exitCode: 0, changes: [] },
      { sessionId: 's1', seq: 5, at: '2026-12-15T00:00:04Z', type: 'tool.started', turnId: 't1', toolCallId: 'c2', kind: 'read', name: 'read_file', title: 'b.ts', input: '', paths: ['b.ts'], parentToolCallId: null, subagentLabel: null },
      { sessionId: 's1', seq: 6, at: '2026-12-15T00:00:05Z', type: 'tool.completed', turnId: 't1', toolCallId: 'c2', status: 'completed', output: 'ok', exitCode: 0, changes: [{ path: 'b.ts', kind: 'update', diff: null }] },
      { sessionId: 's1', seq: 7, at: '2026-12-15T00:00:06Z', type: 'text.delta', turnId: 't1', messageId: 'a1', delta: '분석 완료했습니다.' },
      { sessionId: 's1', seq: 8, at: '2026-12-15T00:00:07Z', type: 'turn.completed', turnId: 't1', stopReason: 'end_turn', usage: null },
    ]);

    const grouped = groupChatItems(view.items);
    expect(grouped.map((g) => g.kind)).toEqual(['item', 'activity-group', 'item', 'item']);
    const group = grouped[1]!;
    expect(group.kind).toBe('activity-group');
    if (group.kind === 'activity-group') {
      expect(group.summary).toBe('작업 과정 3단계 (read_file 2건 · 생각 과정)');
      expect(group.running).toBe(false);
    }

    const html = renderToStaticMarkup(
      createElement(NativeChatView, {
        view,
        aiName: '지휘실 · Gemini',
        loadingMore: false,
        onLoadMore: noop,
        onDecide: noop,
        onRetry: noop,
        onOpenMedia: noop,
      }),
    );
    expect(html).toContain('activity-group');
    expect(html).toContain('작업 과정 3단계 (read_file 2건 · 생각 과정) — 펼쳐보기');
    expect(html).not.toMatch(/<details class="activity-group[^"]*" open/);

    expect(lastUserTurnInfo(view)).toEqual({ turnId: 't1', text: '코드 분석해줘', changedFiles: 1 });
  });
});
