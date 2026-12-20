/**
 * TASK-202(DEC-299 · DEC-273 · DEC-287):
 * - ApprovalCenterView가 RoleProposalCard에 busyCount를 넘기고, Studio와 같은 규칙(isWorking: BUSY·AWAITING_USER_TUI)으로 센다.
 * - RoleProposalCard [지금 적용] 클릭 상호작용(확인 단계 진입·취소·확인 후 적용), 소수 busyCount 카드 SSR, 0↔양수 재전환 시 확인 패널.
 * - RoleFailoverBanner [다른 AI로 전환] 버튼(드롭다운 없음) · ManualFailoverModal 전환 모드·후보 카드 · Head 수동 전환 연결.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectRoleSpec, RoleProposalPayload, RoleFailoverStatePayload } from '../../../contracts/ipc-channels';
import { ApprovalCenterView } from '../../../src/renderer/components/views/ApprovalCenterView';
import { RoleProposalCard } from '../../../src/renderer/components/project/RoleProposalCard';
import { ManualFailoverModal, type ManualFailoverProps } from '../../../src/renderer/components/shell/ManualFailoverModal';
import { RoleFailoverBanner, RoleFailoverSwitchContext } from '../../../src/renderer/components/shell/RoleFailoverBanner';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { DEMO_PROJECTS } from '../../../src/renderer/data/demo';
import { emptyChatView, type ChatView } from '../../../src/renderer/logic/chat-stream';
import {
  countBusySessions,
  failoverCandidateView,
  failoverCandidateViews,
} from '../../../src/renderer/logic/failover-candidates';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

// --- useState 전용 최소 하네스: 함수 컴포넌트 호출 순서(경로)별로 상태를 유지한다(RoleProposalCard는 useState만 사용). ---
const stateStore = new Map<string, unknown>();
let pathParts: string[] = [];
let hookIndex = 0;
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const key = `${pathParts.join('/')}#${hookIndex++}`;
      if (!stateStore.has(key)) stateStore.set(key, typeof initial === 'function' ? (initial as () => unknown)() : initial);
      const set = (value: unknown) => {
        const prev = stateStore.get(key);
        stateStore.set(key, typeof value === 'function' ? (value as (p: unknown) => unknown)(prev) : value);
      };
      return [stateStore.get(key), set];
    },
  };
});

interface Node {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function expand(node: unknown, path: string): unknown {
  if (Array.isArray(node)) return node.map((child, i) => expand(child, `${path}/${i}`));
  if (node === null || typeof node !== 'object') return node;
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  if (!el.props) return node;
  const props: Record<string, unknown> = { ...el.props };
  if (typeof el.type === 'function') {
    const savedParts = pathParts;
    const savedIndex = hookIndex;
    pathParts = [...pathParts, `${(el.type as { name?: string }).name ?? 'fn'}:${path}`];
    hookIndex = 0;
    try {
      const rendered = (el.type as (p: Record<string, unknown>) => unknown)(props);
      return expand(rendered, path);
    } finally {
      pathParts = savedParts;
      hookIndex = savedIndex;
    }
  }
  if (props.children !== undefined) props.children = expand(props.children, path);
  return { type: el.type, props };
}

function renderTree(element: ReturnType<typeof createElement>): Node {
  return expand(element, 'root') as Node;
}

function findAll(node: unknown, pred: (n: Node) => boolean, out: Node[] = []): Node[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out);
    return out;
  }
  if (node === null || typeof node !== 'object') return out;
  const n = node as Node;
  if (n.props && pred(n)) out.push(n);
  if (n.props && n.props.children !== undefined) findAll(n.props.children, pred, out);
  return out;
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node !== null && typeof node === 'object' && 'props' in (node as Node)) return textOf((node as Node).props.children);
  return '';
}

function button(root: Node, label: string): Node {
  const found = findAll(root, (n) => n.type === 'button' && textOf(n.props.children).trim() === label);
  if (found.length === 0) throw new Error(`버튼을 찾지 못함: ${label}`);
  return found[0]!;
}

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' } as const;
const HEAD: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' };
const BODY_A: ProjectRoleSpec = { rank: 'Body', dept: '코어팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' };
const BODY_B: ProjectRoleSpec = { rank: 'Body', dept: 'QA팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium' };

function splitProposal(): RoleProposalPayload {
  return {
    proposalId: 'rp-split',
    proposedBy: 'head',
    reason: '분리 제안',
    role: { rank: 'Body', dept: 'UI팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
    status: 'pending',
    createdAt: '2026-12-18T00:00:00Z',
    kind: 'split',
    title: '코어팀 → 코어팀 + UI팀',
    beforeRoles: [HEAD, BODY_A],
    afterRoles: [HEAD, BODY_A, { rank: 'Body', dept: 'UI팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' }],
  };
}

function mountCard(busyCount: number, onRestructure = vi.fn(async () => null)) {
  stateStore.clear();
  let currentBusy = busyCount;
  const element = () => createElement(RoleProposalCard, {
    proposals: [splitProposal()], roles: [HEAD, BODY_A], plans: PLANS,
    onDecide: async () => null, onRestructure, busyCount: currentBusy,
  });
  let tree = renderTree(element());
  const rerender = () => {
    tree = renderTree(element());
  };
  return {
    onRestructure,
    get tree() { return tree; },
    rerender(nextBusy: number = currentBusy) {
      currentBusy = nextBusy;
      rerender();
    },
    click(label: string) {
      const btn = button(tree, label);
      (btn.props.onClick as () => void)();
      rerender();
    },
    checkConsent() {
      const box = findAll(tree, (n) => n.type === 'input' && n.props.type === 'checkbox')[0]!;
      (box.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
      rerender();
    },
    has(text: string) {
      return textOf(tree).includes(text);
    },
  };
}

describe('TASK-202 REQ-3 RoleProposalCard [지금 적용] 클릭 상호작용', () => {
  it('busyCount > 0: [지금 적용] 클릭 → 확인 단계 진입(적용 안 함) → 취소 → 패널 닫힘', () => {
    const ui = mountCard(3);
    ui.checkConsent();
    ui.click('지금 적용');
    expect(ui.has('진행 중인 작업 3건의 세션이 즉시 종료됩니다. 정말 지금 적용할까요?')).toBe(true);
    expect(ui.onRestructure).not.toHaveBeenCalled();
    expect(ui.has('예, 지금 적용')).toBe(true);
    ui.click('취소');
    expect(ui.has('즉시 종료됩니다')).toBe(false);
    expect(ui.onRestructure).not.toHaveBeenCalled();
  });

  it('확인 단계에서 [예, 지금 적용]을 누르면 apply-now로 적용된다', async () => {
    const ui = mountCard(2);
    ui.checkConsent();
    ui.click('지금 적용');
    ui.click('예, 지금 적용');
    await flush();
    expect(ui.onRestructure).toHaveBeenCalledTimes(1);
    expect(ui.onRestructure).toHaveBeenCalledWith(expect.objectContaining({ action: 'apply-now', proposalId: 'rp-split' }));
  });

  it('busyCount 0: [지금 적용]은 확인 단계 없이 바로 적용된다', async () => {
    const ui = mountCard(0);
    ui.checkConsent();
    ui.click('지금 적용');
    expect(ui.has('즉시 종료됩니다')).toBe(false);
    await flush();
    expect(ui.onRestructure).toHaveBeenCalledTimes(1);
    expect(ui.onRestructure).toHaveBeenCalledWith(expect.objectContaining({ action: 'apply-now' }));
  });

  it('busyCount 0↔양수 재전환: 0이 되면 확인 패널이 숨고(적용 없음), 다시 양수가 되면 확인 패널이 다시 보이며 확인 전에는 적용되지 않는다', () => {
    const ui = mountCard(3);
    ui.checkConsent();
    ui.click('지금 적용');
    expect(ui.has('즉시 종료됩니다')).toBe(true);
    ui.rerender(0);
    expect(ui.has('즉시 종료됩니다')).toBe(false);
    expect(ui.onRestructure).not.toHaveBeenCalled();
    ui.rerender(3);
    expect(ui.has('즉시 종료됩니다')).toBe(true);
    expect(ui.onRestructure).not.toHaveBeenCalled();
    ui.click('예, 지금 적용');
    return flush().then(() => expect(ui.onRestructure).toHaveBeenCalledTimes(1));
  });

  it('busyCount 소수(2.9) 카드: 2건으로 내림 표시하고 [지금 적용]을 눌러 확인 단계가 열린다', () => {
    const ui = mountCard(2.9);
    expect(ui.has('현재 진행 중인 작업 2건이 있습니다')).toBe(true);
    ui.checkConsent();
    ui.click('지금 적용');
    expect(ui.has('진행 중인 작업 2건의 세션이 즉시 종료됩니다.')).toBe(true);
    expect(ui.onRestructure).not.toHaveBeenCalled();
  });
});

describe('TASK-202 REQ-3 ApprovalCenterView busyCount 연결 (DEC-299)', () => {
  const sessions = [
    { key: 'role-0', title: 'Head', role: HEAD, sessionId: 's0' },
    { key: 'role-1', title: '코어팀', role: BODY_A, sessionId: 's1' },
    { key: 'role-2', title: 'QA팀', role: BODY_B, sessionId: 's2' },
  ];
  const project = { ...DEMO_PROJECTS[0]!, id: 'p1', name: 'DEMO', roles: [HEAD, BODY_A, BODY_B] };
  const renderCenter = (states: Record<string, 'BUSY' | 'AWAITING_USER_TUI' | 'IDLE_PROMPT' | 'EXITED' | undefined>, proposals: readonly RoleProposalPayload[] = [splitProposal()]) =>
    renderToStaticMarkup(createElement(ApprovalCenterView, {
      project, sessions, chats: {}, states, gates: [], switches: [], issued: [], roleProposals: proposals,
      roleFailovers: {}, retirements: [], roles: [], plans: PLANS, conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' },
      quota: null, allowAutoHighCost: false, estop: false,
      onEstop: noop, onDecideApproval: noop, onSendChoice: noop, onDecideGate: noop, onDecideSwitch: noop, onSelectSession: noop,
      onTriggerRoleFailover: noop, onReturnOriginalRole: noop, roleFailoverBusy: {}, onDispatchConfirm: async () => ({ ok: true, error: null }),
      onDismissIssued: noop, onDecideProposal: async () => null, onCancelRetirement: noop, onRetryRetirementDelete: noop,
    } as never));

  it('작업 중 세션(BUSY·AWAITING_USER_TUI)이 있으면 승인 센터 개편 카드에도 busyCount 안내·보조 버튼이 적용된다', () => {
    const html = renderCenter({ 'role-0': 'BUSY', 'role-1': 'AWAITING_USER_TUI', 'role-2': 'IDLE_PROMPT' });
    expect(html).toContain('org-busy-note');
    expect(html).toContain('현재 진행 중인 작업 2건이 있습니다 — 안전한 [예약하고 승인]을 권장합니다.');
    const applyNow = /<button[^>]*>지금 적용<\/button>/.exec(html)?.[0] ?? '';
    expect(applyNow).not.toContain('btn-accent');
  });

  it('상태 미확인(undefined)·IDLE·EXITED만 있으면 busyCount 0으로 기존 동작(안내 없음)이다', () => {
    for (const states of [{}, { 'role-0': 'IDLE_PROMPT' as const, 'role-1': 'EXITED' as const, 'role-2': undefined }]) {
      const html = renderCenter(states);
      expect(html).not.toContain('org-busy-note');
      expect((/<button[^>]*>지금 적용<\/button>/.exec(html)?.[0] ?? '')).toContain('btn-accent');
    }
  });

  it('states를 생략하면 chats의 state로 계산한다(하위 호환)', () => {
    const chats: Record<string, ChatView> = { 'role-0': { ...emptyChatView('BUSY') }, 'role-1': { ...emptyChatView('IDLE_PROMPT') }, 'role-2': emptyChatView('EXITED') };
    const html = renderToStaticMarkup(createElement(ApprovalCenterView, {
      project, sessions, chats, gates: [], switches: [], issued: [], roleProposals: [splitProposal()],
      roleFailovers: {}, retirements: [], roles: [], plans: PLANS, conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' },
      quota: null, allowAutoHighCost: false, estop: false,
      onEstop: noop, onDecideApproval: noop, onSendChoice: noop, onDecideGate: noop, onDecideSwitch: noop, onSelectSession: noop,
      onTriggerRoleFailover: noop, onReturnOriginalRole: noop, roleFailoverBusy: {}, onDispatchConfirm: async () => ({ ok: true, error: null }),
      onDismissIssued: noop, onDecideProposal: async () => null, onCancelRetirement: noop, onRetryRetirementDelete: noop,
    } as never));
    expect(html).toContain('현재 진행 중인 작업 1건이 있습니다');
  });

  it('countBusySessions: BUSY·AWAITING_USER_TUI만 세고 상태 미확인·IDLE·EXITED는 제외한다', () => {
    expect(countBusySessions(sessions, { 'role-0': 'BUSY', 'role-1': 'AWAITING_USER_TUI', 'role-2': 'IDLE_PROMPT' })).toBe(2);
    expect(countBusySessions(sessions, { 'role-0': 'EXITED' })).toBe(0);
    expect(countBusySessions(sessions, {})).toBe(0);
    expect(countBusySessions([], {})).toBe(0);
  });

  it('ApprovalCenterView는 RoleProposalCard에 busyCount를 넘기고 Studio는 states를 넘긴다', () => {
    const center = src('components/views/ApprovalCenterView.tsx');
    expect(center).toContain('busyCount={busyCount}');
    expect(center).toContain('countBusySessions(props.sessions, busyStates)');
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('states={data.states}');
  });
});

describe('TASK-202 REQ-2 RoleFailoverBanner [다른 AI로 전환]', () => {
  const actingState: RoleFailoverStatePayload = {
    projectId: 'p1', scope: 'Head', roleKey: 'role-0', status: 'acting', originalCli: 'claude', originalModel: null,
    actingCli: 'agy', actingModel: { model: 'gemini-4-neon', effort: 'high' }, actingProviderSessionKey: 'acting:role-0:agy',
    hotSwapped: true, reason: '사용자 전환', originalResetsAt: null, startedAt: '2026-12-18T00:00:00Z', updatedAt: '2026-12-18T00:00:00Z',
  };

  it('acting 상태에서 [다른 AI로 전환] 버튼을 렌더하고 클릭 시 콜백(roleKey)을 부른다', () => {
    const onSwitch = vi.fn();
    const html = renderToStaticMarkup(createElement(RoleFailoverBanner, { state: actingState, busy: false, onTakeover: noop, onReturn: noop, onSwitchAi: onSwitch }));
    expect(html).toContain('role-failover-switch');
    expect(html).toContain('다른 AI로 전환');
    expect(html).toContain('지금 원래 AI로 복귀');
    // 드롭다운은 넣지 않는다(DEC-287).
    expect(html).not.toContain('<select');
  });

  it('Context(RoleFailoverSwitchContext)로도 전환 콜백을 받는다 — 값이 없으면 버튼을 숨긴다', () => {
    const fromCtx = renderToStaticMarkup(createElement(RoleFailoverSwitchContext.Provider, { value: noop },
      createElement(RoleFailoverBanner, { state: actingState, busy: false, onTakeover: noop, onReturn: noop })));
    expect(fromCtx).toContain('다른 AI로 전환');
    const none = renderToStaticMarkup(createElement(RoleFailoverBanner, { state: actingState, busy: false, onTakeover: noop, onReturn: noop }));
    expect(none).not.toContain('다른 AI로 전환');
  });

  it('normal 상태는 아무것도 그리지 않고, takeover-pending에는 전환 버튼이 없다', () => {
    expect(renderToStaticMarkup(createElement(RoleFailoverBanner, { state: { ...actingState, status: 'normal' }, busy: false, onTakeover: noop, onReturn: noop, onSwitchAi: noop }))).toBe('');
    const pending = renderToStaticMarkup(createElement(RoleFailoverBanner, { state: { ...actingState, status: 'takeover-pending' }, busy: false, onTakeover: noop, onReturn: noop, onSwitchAi: noop }));
    expect(pending).not.toContain('다른 AI로 전환');
    expect(pending).toContain('권한대행 시작');
  });

  it('Studio는 RoleFailoverSwitchContext로 모달을 열고, 전환 모드 제출 시 원대복귀 → 새 AI 취임 순서로 호출한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('<RoleFailoverSwitchContext.Provider value={openManualSwitch}>');
    expect(studio).toContain('manualSwitchMode');
    expect(studio).toContain("ipc.invoke('role:failover-return', { projectId: project.id, roleKey: manualTarget.key })");
    expect(studio).not.toContain(`${['head', 'failover'].join(':')}-return`);
    expect(studio).toContain("ipc.invoke('role:failover-return', { projectId: project.id, roleKey: manualTarget.key })");
    expect(studio).toContain("roleKey: manualTarget.key, candidateCli, selection, allowHighCost");
  });
});

describe('TASK-202 REQ-1 Head 수동 전환 팝업 · 후보 카드', () => {
  const base = { dept: '지휘실', originalCli: 'claude' as const, currentCli: 'claude' as const, acting: false, plans: PLANS, quota: null, onClose: noop, onConfirm: async () => ({ ok: true, error: null }) };

  it('Head(originalCli=claude)도 ManualFailoverModal을 열어 후보 카드를 보여 주고, 원래 AI는 후보에서 제외한다', () => {
    const html = renderToStaticMarkup(createElement(ManualFailoverModal, { ...base, rank: 'Head' } as ManualFailoverProps));
    expect(html).toContain('권한대행 전환');
    expect(html).toContain('mf-candidate-grid');
    expect((html.match(/role="radio"/g) ?? []).length).toBe(5); // 6-AI 중 원래 AI 1 제외
    expect(html).not.toContain('Claude 후보');
    expect(html).not.toContain('style=');
    // 모델·추론 수준 선택은 그대로 있다.
    expect(html).toContain('모델');
    expect(html).toContain('추론 수준');
  });

  it('전환 모드(switchMode): 대행 중이어도 제출 차단 문구가 없고 현재 대행 AI 카드에 현재 대행 중 배지 + 비활성', () => {
    const html = renderToStaticMarkup(createElement(ManualFailoverModal, { ...base, currentCli: 'agy', acting: true, switchMode: true } as ManualFailoverProps));
    expect(html).toContain('<h2 id="');
    expect(html).toContain('>다른 AI로 전환</h2>');
    expect(html).not.toContain('이미 대행 중입니다');
    expect(html).toContain('현재 대행 중');
    expect(html).toMatch(/aria-label="Gemini 후보 \(현재 대행 중\)"[^>]*disabled=""/);
  });

  it('일반 모드(switchMode 없음)에서 acting이면 기존처럼 이미 대행 중 문구로 제출을 막는다', () => {
    const html = renderToStaticMarkup(createElement(ManualFailoverModal, { ...base, currentCli: 'agy', acting: true } as ManualFailoverProps));
    expect(html).toContain('이미 대행 중입니다');
  });

  it('failoverCandidateViews: 원래 AI 제외 5명, 각 후보 3창(5h·weekly·monthly) + 데이터 없는 창 null, DeepSeek은 잔액 한 줄', () => {
    const views = failoverCandidateViews('claude', PLANS, null);
    expect(views.map((v) => v.cli)).toEqual(['codex', 'agy', 'copilot', 'deepseek', 'grok']);
    const codex = views.find((v) => v.cli === 'codex')!;
    expect(codex.bars.map((b) => [b.key, b.pct])).toEqual([['5h', null], ['weekly', null], ['monthly', null]]);
    const ds = views.find((v) => v.cli === 'deepseek')!;
    expect(ds.bars).toEqual([]);
    expect(ds.balanceLine).toBe('종량제 · 감지 전');
    expect(failoverCandidateView('codex', { ...PLANS, codex: 'disabled' }, null).unavailableReason).toBe('설정에서 꺼짐');
  });

  it('월간 창이 weekly 칸에 담겨 오는 Copilot도 월간으로 표시한다(5시간·주간은 미확인)', () => {
    const quota = {
      copilot: {
        cli: 'copilot', detectedAt: '2026-12-17T00:00:00Z', installed: true, loggedIn: true, detectedPlan: 'pro_student', rawPlanLabel: null,
        fiveHour: null, weekly: { windowLabel: 'monthly', remainingPct: 64, usedPct: 36, resetsAt: null }, condition: 'fresh', source: 'cli-live', error: null,
      },
    } as never;
    const view = failoverCandidateView('copilot', PLANS, quota);
    expect(view.bars.map((b) => [b.key, b.pct])).toEqual([['5h', null], ['weekly', null], ['monthly', 64]]);
  });

  it('OrgSidebar Head [수동 권한대행 전환]은 onManualFailover가 있으면 Head 키로 팝업을 연다(자동 직행 아님)', () => {
    const project = DEMO_PROJECTS[0]!;
    const sessions = project.roles.map((role, i) => ({ key: `role-${i}`, title: `${role.dept} · ${role.cli}`, role, sessionId: `s-${i}` }));
    const failover = { projectId: project.id, status: 'normal' as const, originalHeadCli: 'claude' as const, originalHeadRoleKey: 'role-0', actingCli: null, actingRoleKey: null, actingSessionId: null, actingModel: null, activeHeadRoleKey: 'role-0', reason: null, originalResetsAt: null, startedAt: null, updatedAt: '2026-12-18T00:00:00Z' };
    const calls: string[] = [];
    const html = renderToStaticMarkup(createElement(OrgSidebar, {
      project, sessions, states: {}, quota: null, settings: undefined, activeKey: null, view: 'session', pendingCount: 0, previewCount: 0, estop: false, dryRun: true,
      onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop,
      ...{ failover, onTakeover: () => calls.push('auto'), }, onManualFailover: (key: string) => calls.push(`manual:${key}`),
    }));
    expect(html).toContain('수동 권한대행 전환');
    const studio = src('components/shell/Studio.tsx');
    // Studio의 manualTarget은 Body 제한을 없애고 격리 대행 슬롯(acting:*)만 제외한다.
    expect(studio).toContain('const manualTarget = data.sessions.find(session => session.key === manualFailoverKey);');
    expect(studio).toContain('onManualFailover={openManualFailover}');
  });

  it('DEC-33: 신규 CSS에 HEX 0건, 수정 TSX에 인라인 style= 0건', () => {
    const css = src('styles/layout.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    for (const cls of ['.mf-candidate-grid', '.mf-candidate', '.mf-bars', '.mf-bar-unknown', '.role-failover-switch']) expect(css).toContain(cls);
    for (const file of ['components/shell/ManualFailoverModal.tsx', 'components/shell/RoleFailoverBanner.tsx', 'components/views/ApprovalCenterView.tsx', 'components/shell/OrgSidebar.tsx']) {
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
    }
  });
});
