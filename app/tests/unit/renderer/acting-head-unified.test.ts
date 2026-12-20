/**
 * TASK-239(DEC-381 · DEC-374): Head 권한대행을 단일 슬롯(핫스왑) 방식으로 — 렌더러에 Head 슬롯은 하나뿐이다.
 * (옛 TASK-194 별도 대행 세션 합성·타임라인 병합 시험을 대체한다.)
 * REQ-1 상태 소스: 슬롯의 RoleFailoverStatePayload 하나 · REQ-2 가짜 세션·병합 제거 · REQ-4 한 슬롯 키 일관성 · REQ-5 보류 사유·강제 송신.
 */
import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../../../contracts/hub-events';
import type { RoleFailoverStatePayload } from '../../../contracts/ipc-channels';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { DEMO_PROJECTS } from '../../../src/renderer/data/demo';
import { dispatchQueuedNow, queueHoldReason, requestInterrupt, type StudioSession } from '../../../src/renderer/data/useStudio';
import { emptyChatView, type ChatView, type ChatViewItem } from '../../../src/renderer/logic/chat-stream';
import { nextAutoSendIndex } from '../../../src/renderer/logic/user-choice';

const noop = () => undefined;
const PROJECT = DEMO_PROJECTS[0]!;
const read = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

const slots = (): StudioSession[] => PROJECT.roles.map((role, i) => ({ key: `role-${i}`, title: `${role.dept} · ${role.cli}`, role, sessionId: `s-${i}` }));
const headKey = 'role-0';

function acting(over: Partial<RoleFailoverStatePayload> = {}): RoleFailoverStatePayload {
  return {
    projectId: 'demo-pnp', scope: 'Head', roleKey: headKey, status: 'acting', originalCli: PROJECT.roles[0]!.cli, originalModel: null,
    actingCli: 'agy', actingModel: { model: 'gemini-4-neon', effort: 'high' }, actingProviderSessionKey: 'acting:role-0:agy',
    hotSwapped: true, reason: null, originalResetsAt: null, startedAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z', ...over,
  };
}

const sidebar = (states: Readonly<Record<string, SessionState>>, roleFailovers: Readonly<Record<string, RoleFailoverStatePayload>>) =>
  renderToStaticMarkup(createElement(OrgSidebar, {
    project: PROJECT, sessions: slots(), states, activeKey: null, view: 'session', pendingCount: 0, previewCount: 0, estop: false, dryRun: true,
    onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop, roleFailovers, onTakeover: noop, onReturnOriginalRole: noop,
  }));
const headSectionOf = (html: string) => html.slice(html.indexOf('경영 / PM (Head)'), html.indexOf('실무 부서 (Body)'));

describe('REQ-1·2 상태 소스 일원화 · 가짜 대행 세션 제거', () => {
  it('logic/failover에는 가짜 세션 합성·타임라인 병합·옛 Head 판단 함수가 더 이상 없다', async () => {
    const mod: Record<string, unknown> = await import('../../../src/renderer/logic/failover');
    for (const gone of ['withActingSession', 'effectiveHeadSession', 'acceptFailoverState', 'visibleHeadSidebarSessions', 'mergeActingHeadTimeline', 'isActingRoleKey', 'headViewKeys', 'actingRoleSpec']) {
      expect(mod[gone], gone).toBeUndefined();
    }
    expect(typeof mod['acceptRoleFailoverState']).toBe('function');
    expect(typeof mod['isActingStatus']).toBe('function');
  });

  // C-02 3.0.0에서 사라진 이름은 리터럴로 적지 않고 조각을 합쳐 만든다(정적 참조 0건 유지).
  const LEGACY_HEAD_PATTERN = new RegExp(['actingRoleKey', 'actingSessionId', 'activeHeadRoleKey', 'Head' + 'FailoverStatePayload', 'head' + ':failover', '`head' + '-acting', "'head" + '-acting', 'mergeActingHeadTimeline', 'withActingSession'].join('|'));
  it('렌더러 소스에 옛 Head 대행 상태 필드·채널·가짜 슬롯 키 사용이 없다(주석 제외)', () => {
    const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
    for (const file of ['data/useStudio.ts', 'data/demo.ts', 'components/shell/Studio.tsx', 'components/shell/OrgSidebar.tsx', 'components/office/OfficeView.tsx', 'components/session/SessionStage.tsx', 'components/shell/RoleFailoverBanner.tsx']) {
      const code = strip(read(file));
      expect(code, file).not.toMatch(LEGACY_HEAD_PATTERN);
    }
  });

  it('대행 중에도 사이드바 Head 줄은 원래 슬롯 하나이고 `대행 중: Gemini` 배지가 같은 줄에 붙는다', () => {
    const headSection = headSectionOf(sidebar({}, { [headKey]: acting() }));
    expect((headSection.match(/nav-channel-shell/g) ?? []).length).toBe(1);
    expect(headSection).toContain('대행 중: Gemini');
    expect(headSection).toContain(PROJECT.roles[0]!.dept);
  });
});

describe('REQ-4 한 슬롯 키 일관성 — 칩·상태 점·중단·강제 송신', () => {
  it('② 대행 중 작업을 시작하면 지휘실 상태 점이 작업 중 색(dot-work)이다(같은 슬롯 키의 상태를 본다)', () => {
    expect(headSectionOf(sidebar({ [headKey]: 'BUSY' }, { [headKey]: acting() }))).toContain('dot-work');
    expect(headSectionOf(sidebar({ [headKey]: 'IDLE_PROMPT' }, { [headKey]: acting() }))).not.toContain('dot-work');
  });

  it('① 대행 중 수동 전송(sendQueuedNow) — 같은 sessionId로 전송이 수락되면 칩을 대기열에서 뺀다', async () => {
    const send = vi.fn(async () => ({ accepted: true as const, turnId: 't1' }));
    const onSent = vi.fn();
    await dispatchQueuedNow({ sessionId: 'sess-head', state: 'IDLE_PROMPT', awaitingApproval: false, send, interrupt: vi.fn(async () => ({ interrupted: true })), onSent, onDeferred: noop, notify: noop });
    expect(send).toHaveBeenCalledExactlyOnceWith('sess-head');
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it('③ 자동 전송은 유휴 복귀 때 맨 앞 한 건씩만 고른다(칩이 남지 않게 한 번에 한 건)', () => {
    const view: ChatView = { ...emptyChatView('IDLE_PROMPT'), items: [] };
    const queue = [{ text: '첫째' }, { text: '둘째' }, { text: '셋째' }];
    expect(nextAutoSendIndex(view, queue)).toBe(0);
    expect(nextAutoSendIndex(view, queue.slice(1))).toBe(0);
    expect(nextAutoSendIndex(view, [])).toBe(-1);
  });

  it('④ 중단은 그 슬롯의 sessionId 하나를 대상으로 한다', async () => {
    const interrupt = vi.fn(async () => ({ interrupted: true }));
    await requestInterrupt({ sessionId: 'sess-head', state: 'BUSY', interrupt, onPending: noop, onSettled: noop, notify: noop });
    expect(interrupt).toHaveBeenCalledExactlyOnceWith('sess-head');
  });

  it('원인 근거: 합성 슬롯이 없으면 bound·chats·queuedMessages·states가 모두 같은 role-N 키를 쓴다', () => {
    const hook = read('data/useStudio.ts');
    const body = hook.slice(hook.indexOf('const sessions = useMemo<StudioSession[]>('), hook.indexOf('const sessionsRef = useRef(sessions);'));
    expect(body).toContain('sessionKey(i)');
    expect(body).not.toContain('acting');
  });
});

const assistantChoice = (turnId: string): ChatViewItem => ({
  kind: 'assistant', id: `a-${turnId}`, at: '2026-12-18T00:00:00.000Z', turnId, streaming: false,
  markdown: '<!-- USER-CHOICE: {"title":"Q-1 결정","options":[{"id":"a","label":"A","value":"A"},{"id":"b","label":"B","value":"B"}]} -->',
});

describe('REQ-5 예약 전송 보류 사유 표시 · 강제 송신 통과', () => {
  const ctx = { state: 'IDLE_PROMPT' as SessionState | null, openApprovals: 0 };

  it('유휴이고 막는 것이 없으면 사유가 없다', () => {
    expect(queueHoldReason(ctx)).toBeNull();
    expect(queueHoldReason({ ...ctx, state: undefined })).toBeNull();
  });

  it.each([
    [{ state: 'SWITCHING_MODEL' as const }, '모델 전환'],
    [{ openApprovals: 1 }, '승인 대기'],
    [{ state: 'AWAITING_USER_TUI' as const }, '승인 대기'],
    [{ state: 'EXITED' as const }, '종료'],
    [{ state: 'STARTING' as const }, '시작 중'],
    [{ state: 'PAUSED' as const }, '일시 정지'],
    [{ state: 'BUSY' as const }, '작업 중'],
  ])('사유 문구: %j → %s', (over, fragment) => {
    expect(queueHoldReason({ ...ctx, ...over })).toContain(fragment);
  });

  it('여러 사유가 겹치면 더 강한 쪽(모델 전환 > 승인 대기 > 종료 > 시작 중 > 일시 정지 > 작업 중)을 먼저 보인다', () => {
    expect(queueHoldReason({ ...ctx, state: 'SWITCHING_MODEL', openApprovals: 2 })).toContain('모델 전환');
    expect(queueHoldReason({ ...ctx, state: 'BUSY', openApprovals: 2 })).toContain('승인 대기');
  });

  it('TASK-255(DEC-418): E-STOP·해체 잠금·권한대행 확인·민감 게이트는 자동 전송 효과가 실제로 막으므로 사유로도 보인다(거짓 안내 아님)', () => {
    expect(queueHoldReason(ctx)).toBeNull();
    expect(queueHoldReason({ ...ctx, estop: true })).toContain('긴급 정지');
    expect(queueHoldReason({ ...ctx, retiring: true })).toContain('해체');
    expect(queueHoldReason({ ...ctx, takeoverPending: true })).toContain('권한대행');
    expect(queueHoldReason({ ...ctx, sensitiveGateOpen: true })).toContain('민감 게이트');
    const src = fs.readFileSync(resolve(__dirname, '../../../src/renderer/data/useStudio.ts'), 'utf8');
    expect(src).toContain('queueAutoSendHold({');
  });

  it('SessionStage는 선택 카드 안내를 먼저, 없으면 이 사유 한 줄을 예약 칩 영역에 넘긴다', () => {
    const stage = read('components/session/SessionStage.tsx');
    expect(stage).toContain('queueHoldNotice(view, queued) ?? (queued.length === 0 ? null : queueHoldReason({');
    expect(stage).toContain('retiring: retirementLocked');
  });

  it('강제 송신은 선택 카드 미답변을 통과한다(정책성 보류)', async () => {
    const send = vi.fn(async () => ({ accepted: true as const, turnId: 't' }));
    const onSent = vi.fn();
    const view: ChatView = { ...emptyChatView('IDLE_PROMPT'), items: [assistantChoice('c1')] };
    expect(nextAutoSendIndex(view, [{ text: '예약' }])).toBe(-1); // 자동 전송은 보류
    await dispatchQueuedNow({ sessionId: 's', state: 'IDLE_PROMPT', awaitingApproval: false, send, interrupt: vi.fn(async () => ({ interrupted: true })), onSent, onDeferred: noop, notify: noop });
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it.each(['STARTING', 'SWITCHING_MODEL', 'PAUSED', 'EXITED', 'AWAITING_USER_TUI'] as const)('물리적으로 보낼 수 없는 상태(%s)는 강제 송신도 막고 이유를 알린다', async (state) => {
    const send = vi.fn(async () => ({ accepted: true as const, turnId: 't' }));
    const notify = vi.fn();
    await dispatchQueuedNow({ sessionId: 's', state, awaitingApproval: false, send, interrupt: vi.fn(async () => ({ interrupted: true })), onSent: noop, onDeferred: noop, notify });
    expect(send).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
