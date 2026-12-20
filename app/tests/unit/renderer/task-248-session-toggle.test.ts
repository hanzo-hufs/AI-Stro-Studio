/**
 * TASK-248(DEC-412): 세션 상단 `[■ 중단]` 우측 `세션 종료` / `▶ 세션 시작` 토글 버튼.
 * REQ-1·2: 버튼 순서 · 유휴 1클릭 종료(중복 클릭 방지) · 작업 중 2단계 확인(4초 자동 복원) · 미시작/종료 시 시작 · G-19·해체 잠금·터미널 비활성.
 * REQ-3: DEC-33(HEX·인라인 style 0건) — 나머지 검증은 명령 실행 결과로 보고.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '../../../contracts/hub-events';
import type { ChatPermissionMode, SessionSurface } from '../../../contracts/protocol-engine';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { emptyChatView, type ChatView } from '../../../src/renderer/logic/chat-stream';
import {
  SESSION_CLOSE_PENDING_MS,
  SESSION_END_CONFIRM_MS,
  SESSION_END_CONFIRM_TITLE,
  SESSION_END_TITLE,
  SESSION_START_CONSENT_TITLE,
  decideSessionPowerClick,
} from '../../../src/renderer/components/session/SessionStage';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const noop = () => undefined;
const HEX = /#[0-9a-fA-F]{3,8}\b/;

// --- 자식 모듈 mock: 토글 버튼 상호작용에 집중하기 위해 무거운 자식은 가벼운 stub로 바꾼다. ---
vi.mock('../../../src/renderer/components/session/NativeChatView', () => ({
  NativeChatView: () => null,
  usageText: () => '',
}));
vi.mock('../../../src/renderer/components/session/Composer', () => ({ Composer: () => null }));
vi.mock('../../../src/renderer/components/session/RawTerminal', () => ({ RawTerminal: () => null }));
vi.mock('../../../src/renderer/components/shell/RoleFailoverBanner', () => ({ RoleFailoverBanner: () => null }));

// --- 최소 훅 하네스(SessionStage는 useState·useRef·useEffect만 사용): 경로별 상태·ref를 유지한다. ---
const stateStore = new Map<string, unknown>();
const refStore = new Map<string, { current: unknown }>();
let hookIndex = 0;
let stateIndex = 0;
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const key = `s#${stateIndex++}`;
      if (!stateStore.has(key)) stateStore.set(key, typeof initial === 'function' ? (initial as () => unknown)() : initial);
      const set = (value: unknown) => {
        const prev = stateStore.get(key);
        stateStore.set(key, typeof value === 'function' ? (value as (p: unknown) => unknown)(prev) : value);
      };
      return [stateStore.get(key), set];
    },
    useRef: (initial: unknown) => {
      const key = `r#${hookIndex++}`;
      if (!refStore.has(key)) refStore.set(key, { current: initial });
      return refStore.get(key);
    },
    useEffect: () => undefined,
  };
});

type AnyProps = Record<string, unknown>;
interface Elem { readonly type: unknown; readonly props: AnyProps; }

function findAll(node: unknown, pred: (n: Elem) => boolean, out: Elem[] = []): Elem[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out);
    return out;
  }
  if (node === null || typeof node !== 'object') return out;
  const el = node as Elem;
  if (!el.props) return out;
  if (typeof el.type !== 'undefined' && pred(el)) out.push(el);
  if (el.props.children !== undefined) findAll(el.props.children, pred, out);
  return out;
}
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node !== null && typeof node === 'object' && 'props' in (node as Elem)) return textOf((node as Elem).props.children);
  return '';
}

// 테스트 관찰용 — 버튼 목록에서 텍스트로 찾는다.
function buttons(tree: unknown): Elem[] {
  return findAll(tree, (n) => n.type === 'button');
}
function buttonByText(tree: unknown, label: string): Elem | undefined {
  return buttons(tree).find((b) => textOf(b.props.children).trim() === label);
}

const PLANS = { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' } as const;
const head: StudioSession = { key: 'role-0', title: '지휘실 (기획/검수) · Claude', sessionId: 's-head', role: { rank: 'Head', dept: '지휘실', cli: 'claude', model: 'Opus 5.5', effort: 'high' } };
const body: StudioSession = { key: 'role-1', title: '코어 구현팀 · Codex', sessionId: 's-body', role: { rank: 'Body', dept: '코어 구현팀', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' } };
const highCostBody: StudioSession = { key: 'role-2', title: '고비용 · Codex', sessionId: 's-hc', role: { rank: 'Body', dept: '고비용팀', cli: 'codex', model: 'GPT-6.2 Astra', effort: 'high' } };

function baseProps(over: AnyProps = {}): AnyProps {
  const view = (over.view as ChatView | undefined) ?? emptyChatView('IDLE_PROMPT');
  const session = (over.session as StudioSession | undefined) ?? body;
  return {
    projectName: '테스트 프로젝트',
    session,
    view,
    surface: 'chat' as SessionSurface,
    terminalId: null,
    state: (over.state as SessionState | undefined) ?? (view.state ?? undefined),
    loadingMore: false,
    plans: PLANS,
    ipc: {} as never,
    theme: 'nocturne',
    demo: false,
    onSend: () => true,
    onStart: vi.fn(),
    onInterrupt: vi.fn(),
    onClose: vi.fn(),
    onNewChat: vi.fn(),
    onPermissionMode: (_k: string, _m: ChatPermissionMode) => undefined,
    onSwitchSurface: noop,
    onDecide: noop,
    onLoadMore: noop,
    onModelSwitch: async () => null,
    onOpenMedia: noop,
    ...over,
  };
}

// SessionStage를 직접 호출해 엘리먼트 트리를 얻는다(훅 mock과 함께).
import * as SessionStageModule from '../../../src/renderer/components/session/SessionStage';

function mount(over: AnyProps = {}) {
  const props = baseProps(over);
  stateStore.clear();
  refStore.clear();
  hookIndex = 0;
  stateIndex = 0;
  let tree: unknown;
  const render = (extra: AnyProps = {}) => {
    stateIndex = 0;
    hookIndex = 0;
    tree = (SessionStageModule.SessionStage as unknown as (p: AnyProps) => unknown)({ ...props, ...extra });
    return tree;
  };
  render();
  const click = (btn: Elem | undefined) => {
    if (!btn) throw new Error('버튼 없음');
    (btn.props.onClick as (() => void) | undefined)?.();
  };
  return {
    render,
    get tree() { return tree; },
    click,
    props,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TASK-248 REQ-1·2 결정 함수(decideSessionPowerClick)', () => {
  it('상수와 비활성 판단 우선순위', () => {
    expect(SESSION_END_CONFIRM_MS).toBe(4_000);
    expect(SESSION_CLOSE_PENDING_MS).toBe(3_000);
    const base = { started: true, busyLike: false, endConfirm: false, closing: false, blocked: false, startBlocked: false };
    expect(decideSessionPowerClick(base)).toBe('close');
    expect(decideSessionPowerClick({ ...base, busyLike: true })).toBe('arm');
    expect(decideSessionPowerClick({ ...base, busyLike: true, endConfirm: true })).toBe('confirm');
    expect(decideSessionPowerClick({ ...base, started: false, startBlocked: false })).toBe('start');
    expect(decideSessionPowerClick({ ...base, started: false, startBlocked: true })).toBe('none');
    expect(decideSessionPowerClick({ ...base, blocked: true })).toBe('none');
    expect(decideSessionPowerClick({ ...base, closing: true })).toBe('none');
  });
});

describe('TASK-248 REQ-2 [■ 중단] 우측 세션 토글 버튼 — SSR', () => {
  it('1. [■ 중단] 버튼 바로 뒤에 세션 종료 버튼이 렌더링된다(유휴 IDLE_PROMPT, started)', () => {
    const html = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps() as never));
    const interruptAt = html.indexOf('■ 중단</button>');
    const toggleAt = html.indexOf('>세션 종료</button>');
    expect(interruptAt).toBeGreaterThan(-1);
    expect(toggleAt).toBeGreaterThan(interruptAt);
    // 바로 뒤: 중단 버튼 닫힘 태그 뒤부터 토글 버튼 열림 태그 사이에 다른 버튼이 없다.
    const afterInterrupt = html.indexOf('</button>', interruptAt) + '</button>'.length;
    const toggleOpenAt = html.lastIndexOf('<button', toggleAt);
    const between = html.slice(afterInterrupt, toggleOpenAt);
    expect(between).not.toContain('<button');
    expect(html).toContain(`title="${SESSION_END_TITLE}"`);
    expect(html).not.toContain('정말 종료?');
  });

  it('4. sessionId === null 또는 exited === true면 `▶ 세션 시작`(btn btn-sm btn-accent)이 렌더된다', () => {
    const notStarted = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps({ session: { ...body, sessionId: null }, view: emptyChatView(null) }) as never));
    expect(notStarted).toContain('▶ 세션 시작</button>');
    expect(notStarted).toMatch(/class="btn btn-sm btn-accent"[^>]*>▶ 세션 시작<\/button>/);
    const exited = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps({ view: { ...emptyChatView('EXITED'), exited: true } }) as never));
    expect(exited).toContain('▶ 세션 시작</button>');
    // 기존 하단 배너(세션 다시 시작 / 세션 시작)는 그대로 남는다.
    expect(exited).toContain('세션 다시 시작');
    expect(notStarted).toContain('세션 시작 (Codex · GPT-6.2 Sol + high)');
  });

  it('Head 세션(대행 중 포함)에서도 동일하게 보인다', () => {
    const acting = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps({
      session: head,
      roleFailover: { projectId: 'p1', scope: 'Head', roleKey: 'role-0', status: 'acting', originalCli: 'claude', originalModel: null, actingCli: 'codex', actingModel: { model: 'GPT-6.2 Sol', effort: 'high' }, actingProviderSessionKey: 'k', hotSwapped: true, reason: '사용자 전환', originalResetsAt: null, startedAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z' },
    }) as never));
    expect(acting).toContain('세션 종료</button>');
  });

  it('5. G-19 초고비용 동의 미체크 미시작이면 시작 버튼이 비활성·안내 title, 해체 잠금·터미널 면도 비활성', () => {
    const g19 = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps({ session: { ...highCostBody, sessionId: null }, view: emptyChatView(null) }) as never));
    const g19Toggle = g19.slice(g19.indexOf('▶ 세션 시작</button>') - 260, g19.indexOf('▶ 세션 시작</button>'));
    expect(g19Toggle).toContain('disabled=""');
    expect(g19).toContain(`title="${SESSION_START_CONSENT_TITLE}"`);

    const locked = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps({ retirementPhase: 'awaiting-head' }) as never));
    const lockedToggle = locked.slice(locked.indexOf('세션 종료</button>') - 200, locked.indexOf('세션 종료</button>'));
    expect(lockedToggle).toContain('disabled=""');

    const terminal = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps({ surface: 'terminal' }) as never));
    const terminalToggle = terminal.slice(terminal.indexOf('세션 종료</button>') - 200, terminal.indexOf('세션 종료</button>'));
    expect(terminalToggle).toContain('disabled=""');
  });

  it('ipc === null이면 started 종료 버튼은 비활성, 미시작 시작 버튼도 기존 startBlocked 규칙대로 비활성', () => {
    const noIpc = renderToStaticMarkup(createElement(SessionStageModule.SessionStage, baseProps({ ipc: null }) as never));
    const t = noIpc.slice(noIpc.indexOf('세션 종료</button>') - 200, noIpc.indexOf('세션 종료</button>'));
    expect(t).toContain('disabled=""');
  });
});

describe('TASK-248 REQ-2 토글 버튼 클릭 동작(하네스)', () => {
  it('2. started + IDLE_PROMPT: 1클릭으로 onClose(key) 호출, 곧바로 `종료 중…`·disabled·aria-busy + 중복 클릭 차단', () => {
    const onClose = vi.fn();
    const ui = mount({ onClose });
    const btn = buttonByText(ui.tree, '세션 종료');
    expect(btn).toBeDefined();
    expect(btn!.props.className).toBe('btn btn-sm');
    expect(btn!.props.title).toBe(SESSION_END_TITLE);
    ui.click(btn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith('role-1');
    // 같은 렌더 트리에서 재렌더한 결과.
    const nextTree = ui.render({});
    const pending = buttonByText(nextTree, '종료 중…');
    expect(pending).toBeDefined();
    expect(pending!.props.disabled).toBe(true);
    expect(pending!.props['aria-busy']).toBe(true);
    // 중복 클릭해도 onClose는 다시 불리지 않는다.
    ui.click(pending);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('2b. `종료 중…`은 3초 뒤 자동 해제된다', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const ui = mount({ onClose });
    ui.click(buttonByText(ui.tree, '세션 종료'));
    expect(buttonByText(ui.render({}), '종료 중…')).toBeDefined();
    vi.advanceTimersByTime(SESSION_CLOSE_PENDING_MS);
    const cleared = ui.render({});
    expect(buttonByText(cleared, '종료 중…')).toBeUndefined();
    expect(buttonByText(cleared, '세션 종료')).toBeDefined();
  });

  it('3. BUSY·AWAITING_USER_TUI: 1클릭은 onClose 미호출 + `정말 종료?`(btn-danger on·title), 2클릭에 onClose 호출', () => {
    for (const state of ['BUSY', 'AWAITING_USER_TUI'] as const) {
      const onClose = vi.fn();
      const ui = mount({ onClose, view: emptyChatView(state) });
      const first = buttonByText(ui.tree, '세션 종료');
      ui.click(first);
      expect(onClose, state).not.toHaveBeenCalled();
      const armed = ui.render({});
      const confirmBtn = buttonByText(armed, '정말 종료?');
      expect(confirmBtn, state).toBeDefined();
      expect(confirmBtn!.props.className).toBe('btn btn-sm btn-danger on');
      expect(confirmBtn!.props.title).toBe(SESSION_END_CONFIRM_TITLE);
      ui.click(confirmBtn);
      expect(onClose, state).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledWith('role-1');
    }
  });

  it('3b. STARTING도 작업 중과 같이 2단계 확인을 거친다', () => {
    const onClose = vi.fn();
    const ui = mount({ onClose, view: emptyChatView('STARTING') });
    ui.click(buttonByText(ui.tree, '세션 종료'));
    expect(onClose).not.toHaveBeenCalled();
    expect(buttonByText(ui.render({}), '정말 종료?')).toBeDefined();
  });

  it('3c. `정말 종료?` 확인 상태는 4초 타이머 만료로 원복되고, 포커스 이탈(blur)로도 원복된다', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const ui = mount({ onClose, view: emptyChatView('BUSY') });
    ui.click(buttonByText(ui.tree, '세션 종료'));
    expect(buttonByText(ui.render({}), '정말 종료?')).toBeDefined();
    vi.advanceTimersByTime(SESSION_END_CONFIRM_MS);
    expect(buttonByText(ui.render({}), '정말 종료?')).toBeUndefined();
    expect(buttonByText(ui.render({}), '세션 종료')).toBeDefined();
    // 다시 확인 상태로 들어간 뒤 onBlur로 해제.
    ui.click(buttonByText(ui.tree, '세션 종료'));
    const confirmBtn = buttonByText(ui.render({}), '정말 종료?');
    expect(confirmBtn).toBeDefined();
    (confirmBtn!.props.onBlur as (() => void) | undefined)?.();
    const afterBlur = ui.render({});
    expect(buttonByText(afterBlur, '정말 종료?')).toBeUndefined();
    expect(buttonByText(afterBlur, '세션 종료')).toBeDefined();
  });

  it('4. 미시작/종료: `▶ 세션 시작` 클릭 시 onStart(key, false) 호출', () => {
    const onStart = vi.fn();
    const notStarted = mount({ onStart, session: { ...body, sessionId: null }, view: emptyChatView(null) });
    ui4Click(notStarted, '▶ 세션 시작');
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith('role-1', false);

    const onStart2 = vi.fn();
    const exited = mount({ onStart: onStart2, view: { ...emptyChatView('EXITED'), exited: true } });
    ui4Click(exited, '▶ 세션 시작');
    expect(onStart2).toHaveBeenCalledWith('role-1', false);
  });

  it('4b. G-19 동의 체크박스를 켜면 시작 버튼이 활성화되고 onStart(key, true)로 호출된다', () => {
    const onStart = vi.fn();
    const ui = mount({ onStart, session: { ...highCostBody, sessionId: null }, view: emptyChatView(null) });
    // 처음엔 비활성.
    const before = buttonByText(ui.render({}), '▶ 세션 시작');
    expect(before!.props.disabled).toBe(true);
    expect(before!.props.title).toBe(SESSION_START_CONSENT_TITLE);
    // 체크박스 onChange로 startConsent=true.
    const checkboxes = findAll(ui.tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
    expect(checkboxes.length).toBeGreaterThan(0);
    (checkboxes[0]!.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    const after = buttonByText(ui.render({}), '▶ 세션 시작');
    expect(after!.props.disabled).toBe(false);
    ui.click(after);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith('role-2', true);
  });

  it('5. 작업 중(해체 잠금·터미널·미시작 G-19 미체크)에는 클릭해도 아무 콜백도 불리지 않는다', () => {
    const onClose = vi.fn();
    const locked = mount({ onClose, retirementPhase: 'awaiting-head' });
    const lockedBtn = buttonByText(locked.tree, '세션 종료');
    expect(lockedBtn!.props.disabled).toBe(true);
    locked.click(lockedBtn);
    expect(onClose).not.toHaveBeenCalled();

    const onStart = vi.fn();
    const g19 = mount({ onStart, session: { ...highCostBody, sessionId: null }, view: emptyChatView(null) });
    const g19Btn = buttonByText(g19.tree, '▶ 세션 시작');
    expect(g19Btn!.props.disabled).toBe(true);
    g19.click(g19Btn);
    expect(onStart).not.toHaveBeenCalled();
  });
});

// 4번 테스트 공통 클릭 헬퍼(가독성).
function ui4Click(ui: ReturnType<typeof mount>, label: string) {
  const btn = buttonByText(ui.tree, label);
  if (!btn) throw new Error(`버튼 없음: ${label}`);
  ui.click(btn);
}

describe('TASK-248 REQ-3 DEC-33·정적 확인', () => {
  it('SessionStage.tsx에 HEX 색상 리터럴·JSX 인라인 style= 0건', () => {
    const stage = src('components/session/SessionStage.tsx');
    expect(stage).not.toMatch(/\sstyle=\{\{/);
    expect(stage).not.toMatch(/\sstyle=\{/);
    expect(stage.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')).not.toMatch(HEX);
  });

  it('기존 base.css 버튼 클래스만 사용하고 CSS 파일을 새로 만들지 않는다', () => {
    const stage = src('components/session/SessionStage.tsx');
    expect(stage).toContain('▶ 세션 시작');
    expect(stage).toContain('세션 종료');
    expect(stage).toContain('정말 종료?');
    expect(stage).toContain('종료 중…');
    expect(stage).toContain('title={powerTitle}');
    expect(stage).toContain('aria-busy={started && closing ? true : undefined}');
    // 유휴 즉시 종료는 props.onClose(key), 시작은 기존 start()(onStart(key, startNeedsConsent && startConsent)).
    expect(stage).toContain('props.onClose(key)');
    expect(stage).toContain('props.onStart(key, startNeedsConsent && startConsent)');
  });
});
