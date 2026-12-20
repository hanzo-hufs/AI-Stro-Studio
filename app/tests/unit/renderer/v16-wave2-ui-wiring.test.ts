/**
 * TASK-287 (Q-290:2 · Q-291:1 · DEC-457 · DEC-459 · C-02 3.3.0): v1.6.0 Wave 2 렌더러 설정·컴포저·사이드바 실연결 단위 테스트.
 * ① Claude Code Mode 토글(기본 OFF · settings:global-update patch) + MCP 도구함(mcp-toolbox:* 5채널 · 전원 기본 OFF · 키 입력란 0건)
 * ② Composer `@부서명` 자동완성 팝업 · 사용자 제출 시 onSendMention 호출(일반 메시지는 기존 onSend 유지)
 * ③ OrgSidebar blockerPings — 해당 Body에만 data-blocker-ping 배지(접힘 스트립 포함 · resolved 무시)
 * ④ DEC-33 정적 검사(HEX 0건 · JSX 인라인 style 0건 · password input 0건)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BlockerPingItemPayload, GlobalAppSettings, McpToolboxViewPayload, PersonalPlansConfig, ProjectSummary } from '../../../contracts/ipc-channels';
import type { SessionState } from '../../../contracts/hub-events';
import { Composer } from '../../../src/renderer/components/session/Composer';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import { SettingsView } from '../../../src/renderer/components/views/SettingsView';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../../src/renderer/data/demo';
import type { GlobalData } from '../../../src/renderer/data/useGlobal';
import type { StudioSession } from '../../../src/renderer/data/useStudio';
import { buildDeptMentionCandidates, type DeptRoleInput } from '../../../src/renderer/logic/dept-mention';
import {
  DEFAULT_CLAUDE_CODE_MODE,
  DEFAULT_GLOBAL_SETTINGS,
  resolveClaudeCodeMode,
  type SettingsTabId,
} from '../../../src/renderer/logic/settings';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripCssComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const stripTsComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

/* ───────────────────────── 최소 React 훅 하네스(node 환경) ───────────────────────── */

const stateStore = new Map<string, unknown>();
const memoSlots = new Map<string, { deps: readonly unknown[] | undefined; value: unknown }>();
const effectSlots = new Map<string, { deps: readonly unknown[] | undefined; cleanup?: (() => void) | void }>();
let pendingEffects: { key: string; fn: () => void | (() => void); deps?: readonly unknown[] }[] = [];
let pathParts: string[] = [];
let hookIndex = 0;

const depsEqual = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean =>
  a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

const resetHarness = () => {
  stateStore.clear();
  memoSlots.clear();
  effectSlots.clear();
  pendingEffects = [];
  pathParts = [];
  hookIndex = 0;
};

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
    useMemo: (factory: () => unknown, deps?: readonly unknown[]) => {
      const key = `${pathParts.join('/')}#${hookIndex++}`;
      const prev = memoSlots.get(key);
      if (prev !== undefined && depsEqual(prev.deps, deps)) return prev.value;
      const value = factory();
      memoSlots.set(key, { deps, value });
      return value;
    },
    useCallback: (fn: unknown) => fn,
    useRef: (initial: unknown) => ({ current: initial }),
    useId: () => 'test-id',
    useContext: (context: { readonly _currentValue?: unknown } | null | undefined) => context?._currentValue ?? null,
    useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      pendingEffects.push({ key: `${pathParts.join('/')}#${hookIndex++}`, fn, deps });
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

function hasClass(n: Node, cls: string): boolean {
  return typeof n.props.className === 'string' && n.props.className.split(/\s+/).includes(cls);
}

function makeHarness(element: () => ReturnType<typeof createElement>) {
  let tree = expand(element(), 'root') as Node;
  const rerender = () => {
    tree = expand(element(), 'root') as Node;
  };
  const flush = async () => {
    for (let round = 0; round < 8; round += 1) {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      const batch = pendingEffects;
      pendingEffects = [];
      let ran = false;
      for (const effect of batch) {
        const prev = effectSlots.get(effect.key);
        if (prev !== undefined && depsEqual(prev.deps, effect.deps)) continue;
        prev?.cleanup?.();
        const cleanup = effect.fn();
        effectSlots.set(effect.key, { deps: effect.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined });
        ran = true;
      }
      rerender();
      if (!ran && pendingEffects.length === 0) {
        for (let i = 0; i < 4; i += 1) await Promise.resolve();
        if (pendingEffects.length === 0) break;
      }
    }
  };
  return {
    get tree() {
      return tree;
    },
    rerender,
    async settle() {
      await flush();
    },
    has(text: string) {
      return textOf(tree).includes(text);
    },
  };
}

/* ───────────────────────── REQ-1: settings.logic ───────────────────────── */

describe('REQ-1 logic/settings — Claude Code Mode 기본 OFF', () => {
  it('DEFAULT_CLAUDE_CODE_MODE === false, resolveClaudeCodeMode는 생략·비불리언·undefined에서 false', () => {
    expect(DEFAULT_CLAUDE_CODE_MODE).toBe(false);
    expect(resolveClaudeCodeMode(undefined)).toBe(false);
    expect(resolveClaudeCodeMode(null)).toBe(false);
    expect(resolveClaudeCodeMode({})).toBe(false);
    expect(resolveClaudeCodeMode({ claudeCodeMode: false })).toBe(false);
    expect(resolveClaudeCodeMode({ claudeCodeMode: true })).toBe(true);
    expect(resolveClaudeCodeMode({ claudeCodeMode: 'yes' as unknown as boolean })).toBe(false);
    expect(DEFAULT_GLOBAL_SETTINGS.claudeCodeMode === true).toBe(false);
  });

  it('styles/index.css가 v16-features.css를 import 한다', () => {
    expect(src('styles/index.css')).toContain("@import './v16-features.css';");
  });
});

const MCP_STATE: McpToolboxViewPayload = {
  servers: [
    { id: 'perplexity', title: 'Perplexity', description: '웹 리서치 MCP', preset: true, enabled: false, requiredEnv: ['PERPLEXITY_API_KEY'], envPresent: { PERPLEXITY_API_KEY: true }, hasWriteTools: false, local: false, command: 'npx', args: ['-y', '@perplexity-ai/mcp-server'] },
    { id: 'github', title: 'GitHub', description: 'GitHub MCP', preset: true, enabled: false, requiredEnv: ['GITHUB_PERSONAL_ACCESS_TOKEN'], envPresent: { GITHUB_PERSONAL_ACCESS_TOKEN: false }, hasWriteTools: true, local: false, command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
    { id: 'context7', title: 'Context7', description: '문서 조회', preset: true, enabled: false, requiredEnv: [], envPresent: {}, hasWriteTools: false, local: false, command: 'npx', args: [] },
    { id: 'playwright', title: 'Playwright', description: '브라우저', preset: true, enabled: false, requiredEnv: [], envPresent: {}, hasWriteTools: true, local: false, command: 'npx', args: [] },
    { id: 'notion', title: 'Notion', description: '노션', preset: true, enabled: false, requiredEnv: ['NOTION_API_KEY'], envPresent: { NOTION_API_KEY: false }, hasWriteTools: true, local: false, command: 'npx', args: [] },
    { id: 'local-verify', title: 'Local Verify', description: '로컬 검증', preset: true, enabled: false, requiredEnv: [], envPresent: {}, hasWriteTools: false, local: true, command: 'ELECTRON_RUN_AS_NODE', args: ['local-verify-entry'] },
  ],
  roleBindings: { p1: { 'role-1': ['perplexity'] } },
};

const MCP_DEPARTMENTS = [
  { roleKey: 'role-1', dept: '코어 아키텍처팀' },
  { roleKey: 'role-4', dept: '보안 감사·백엔드 고속팀' },
];

function globalData(settings: GlobalAppSettings, updateSettings: (patch: Partial<GlobalAppSettings>) => Promise<string | null>): GlobalData {
  return {
    settings,
    quota: DEMO_QUOTA,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings,
    setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null,
    startShutdown: () => Promise.resolve(false),
    cancelShutdown: () => Promise.resolve(false),
    probe: () => Promise.resolve(true),
  };
}

function settingsElement(tab: SettingsTabId, updateSettings: (patch: Partial<GlobalAppSettings>) => Promise<string | null>, scope: 'global' | 'project' = 'global') {
  return () =>
    createElement(SettingsView, {
      policy: null,
      diagnose: DEMO_DIAGNOSE,
      theme: 'nocturne',
      global: globalData(DEFAULT_GLOBAL_SETTINGS, updateSettings),
      projectId: 'p1',
      scope,
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
      initialTab: tab,
      departments: MCP_DEPARTMENTS,
    });
}

type InvokeHandler = (request: unknown) => unknown;

function installFakeIpc(handlers: Record<string, InvokeHandler>) {
  const calls: { channel: string; request: unknown }[] = [];
  const ipc = {
    async invoke(channel: string, request: unknown) {
      calls.push({ channel, request });
      const handler = handlers[channel];
      return handler === undefined ? undefined : handler(request);
    },
    send: noop,
    on: () => noop,
  };
  (globalThis as { aiStro?: unknown }).aiStro = { ipc };
  return calls;
}

afterEach(() => {
  delete (globalThis as { aiStro?: unknown }).aiStro;
  resetHarness();
});

describe('REQ-1 SettingsView — Claude Code Mode 토글', () => {
  it('system 탭에 토글 카드(기본 꺼짐·unchecked)가 있고, 켜면 settings:global-update로 claudeCodeMode patch를 보낸다', async () => {
    resetHarness();
    installFakeIpc({ 'mcp-toolbox:state': () => ({ state: MCP_STATE }) });
    const updateSettings = vi.fn(async (_patch: Partial<GlobalAppSettings>) => null);
    const ui = makeHarness(settingsElement('system', updateSettings));
    await ui.settle();

    const card = findAll(ui.tree, (n) => n.props['data-testid'] === 'claude-code-mode-toggle')[0];
    expect(card).toBeDefined();
    expect(textOf(card!.props.children)).toContain('Claude Code Mode (실험 · 기본 OFF)');
    expect(ui.has('DeepSeek·Gemini·Codex 등 다른 AI에는 적용되지 않습니다')).toBe(true);

    const toggle = findAll(card!, (n) => n.type === 'input' && n.props['aria-label'] === 'Claude Code Mode 활성화')[0];
    expect(toggle).toBeDefined();
    expect(toggle!.props.type).toBe('checkbox');
    expect(toggle!.props.checked).toBe(false);

    (toggle!.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    await ui.settle();
    expect(updateSettings).toHaveBeenCalledWith({ claudeCodeMode: true });
  });

  it('다른 탭(security)에서는 Claude Code Mode 카드가 보이지 않는다', async () => {
    resetHarness();
    installFakeIpc({ 'mcp-toolbox:state': () => ({ state: MCP_STATE }) });
    const ui = makeHarness(settingsElement('security', () => Promise.resolve(null)));
    await ui.settle();
    expect(ui.has('Claude Code Mode (실험 · 기본 OFF)')).toBe(false);
  });
});

describe('REQ-1 SettingsView — McpToolboxPanel mcp-toolbox:* 5채널 실연결', () => {
  it('project-mcp 탭: mcp-toolbox:state 결과(envPresent boolean·바인딩)를 표시하고 토글 시 mcp-toolbox:set-enabled를 호출한다', async () => {
    resetHarness();
    const calls = installFakeIpc({
      'mcp-toolbox:state': () => ({ state: MCP_STATE }),
      'mcp-toolbox:set-enabled': (req) => {
        const { serverId, enabled } = req as { serverId: string; enabled: boolean };
        return {
          ok: true,
          state: { ...MCP_STATE, servers: MCP_STATE.servers.map((s) => (s.id === serverId ? { ...s, enabled } : s)) },
          error: null,
        };
      },
    });
    const ui = makeHarness(settingsElement('project-mcp', () => Promise.resolve(null), 'project'));
    await ui.settle();

    expect(calls[0]).toEqual({ channel: 'mcp-toolbox:state', request: { projectId: 'p1' } });
    expect(ui.has('부서별 외부 MCP 도구함')).toBe(true);
    expect(ui.has('PERPLEXITY_API_KEY: 키 감지됨')).toBe(true);
    expect(ui.has('GITHUB_PERSONAL_ACCESS_TOKEN: 미설정')).toBe(true);
    // 상태 응답의 부서 바인딩(role-1 → perplexity)이 체크되어 표시된다.
    const bindBox = findAll(ui.tree, (n) => n.type === 'input' && n.props['aria-label'] === 'Perplexity → 코어 아키텍처팀')[0];
    expect(bindBox).toBeDefined();
    expect(bindBox!.props.checked).toBe(true);
    const otherBind = findAll(ui.tree, (n) => n.type === 'input' && n.props['aria-label'] === 'Perplexity → 보안 감사·백엔드 고속팀')[0];
    expect(otherBind!.props.checked).toBe(false);

    const toggle = findAll(ui.tree, (n) => n.type === 'input' && n.props['aria-label'] === 'Perplexity 사용')[0];
    expect(toggle).toBeDefined();
    expect(toggle!.props.checked).toBe(false);
    (toggle!.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    await ui.settle();

    expect(calls).toContainEqual({ channel: 'mcp-toolbox:set-enabled', request: { serverId: 'perplexity', enabled: true } });
    expect(ui.has('켜진 서버 1 / 9')).toBe(true);
  });

  it('부서 바인딩 변경·커스텀 삭제는 mcp-toolbox:set-role-bindings · mcp-toolbox:remove-custom을 호출한다', async () => {
    resetHarness();
    const customState: McpToolboxViewPayload = {
      ...MCP_STATE,
      servers: [
        ...MCP_STATE.servers,
        { id: 'my-srv', title: '내부 서버', description: '', preset: false, enabled: false, requiredEnv: [], envPresent: {}, hasWriteTools: false, local: false, command: 'npx', args: ['-y', 'my-mcp'] },
      ],
    };
    const calls = installFakeIpc({
      'mcp-toolbox:state': () => ({ state: customState }),
      'mcp-toolbox:set-role-bindings': () => ({ ok: true, state: customState, error: null }),
      'mcp-toolbox:remove-custom': () => ({ ok: true, state: { ...MCP_STATE }, error: null }),
    });
    const ui = makeHarness(settingsElement('project-mcp', () => Promise.resolve(null), 'project'));
    await ui.settle();

    const bind = findAll(ui.tree, (n) => n.type === 'input' && n.props['aria-label'] === 'GitHub → 보안 감사·백엔드 고속팀')[0];
    expect(bind).toBeDefined();
    (bind!.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    await ui.settle();
    expect(calls).toContainEqual({
      channel: 'mcp-toolbox:set-role-bindings',
      request: { projectId: 'p1', roleKey: 'role-4', serverIds: ['github'] },
    });

    const removeBtn = findAll(ui.tree, (n) => n.type === 'button' && textOf(n.props.children).trim() === '삭제')[0];
    expect(removeBtn).toBeDefined();
    (removeBtn!.props.onClick as () => void)();
    await ui.settle();
    expect(calls).toContainEqual({ channel: 'mcp-toolbox:remove-custom', request: { id: 'my-srv' } });
  });

  it('IPC 미주입(데모/SSR) 환경에서도 패널을 기본 시드(전원 OFF)로 안전 폴백한다', () => {
    const html = renderToStaticMarkup(createElement(SettingsView, {
      policy: null,
      diagnose: DEMO_DIAGNOSE,
      theme: 'nocturne',
      global: globalData(DEFAULT_GLOBAL_SETTINGS, () => Promise.resolve(null)),
      projectId: 'p1',
      scope: 'project',
      onTheme: noop,
      onPolicy: noop,
      onOpenSetup: noop,
      initialTab: 'project-mcp',
    }));
    expect(html).toContain('v16-mcp-panel');
    expect(html).toContain('기본값: 전원 꺼짐');
    expect(html).toContain('켜진 서버 0 / 9');
    expect(html).not.toMatch(/<input[^>]*type="password"/);
  });
});

/* ───────────────────────── REQ-2: Composer @부서명 ───────────────────────── */

const ROLES: readonly DeptRoleInput[] = [
  { roleKey: 'role-0', dept: '지휘실', cli: 'gemini', rank: 'Head' },
  { roleKey: 'role-1', dept: '코어 아키텍처팀', cli: 'claude', rank: 'Body' },
  { roleKey: 'role-2', dept: '백엔드/시스템 코어 팀', cli: 'codex', rank: 'Body' },
  { roleKey: 'role-4', dept: '보안 감사·백엔드 고속팀', cli: 'grok', rank: 'Body' },
];

function composerHarness(over: Record<string, unknown> = {}) {
  const onSend = vi.fn(() => true);
  const onSendMention = vi.fn();
  const mentionTargets = buildDeptMentionCandidates(ROLES);
  const props = { target: '지휘실', disabled: false, onSend, mentionTargets, onSendMention, ...over } as Record<string, unknown>;
  const element = () => createElement(Composer, props as never);
  const ui = makeHarness(element);
  const textarea = () => findAll(ui.tree, (n) => n.type === 'textarea')[0]!;
  const popup = () => findAll(ui.tree, (n) => hasClass(n, 'v16-mention-popup'))[0];
  const type = (value: string, caret: number = value.length) => {
    (textarea().props.onChange as (e: { target: { value: string; selectionStart: number } }) => void)({ target: { value, selectionStart: caret } });
    ui.rerender();
  };
  const keyDown = (key: string) => {
    const preventDefault = vi.fn();
    (textarea().props.onKeyDown as (e: Record<string, unknown>) => void)({
      key,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      keyCode: 13,
      nativeEvent: { isComposing: false },
      preventDefault,
    });
    ui.rerender();
    return preventDefault;
  };
  const clickSubmit = () => {
    const btn = findAll(ui.tree, (n) => n.type === 'button' && textOf(n.props.children).trim() === '전송')[0]!;
    (btn.props.onClick as () => void)();
    ui.rerender();
  };
  return { ui, onSend, onSendMention, textarea, popup, type, keyDown, clickSubmit };
}

describe('REQ-2 Composer — @부서명 자동완성 팝업', () => {
  it('@ 입력 시 팝업이 뜨고 Enter로 @부서명 이 완성된다', () => {
    resetHarness();
    const c = composerHarness();
    expect(c.popup()).toBeUndefined();

    c.type('@보', 2);
    const popup = c.popup();
    expect(popup).toBeDefined();
    expect(textOf(popup!.props.children)).toContain('@보안 감사·백엔드 고속팀');
    expect(findAll(popup!, (n) => n.props.role === 'option').every((n) => n.props['aria-selected'] === false || n.props['aria-selected'] === true)).toBe(true);

    const prevented = c.keyDown('Enter');
    expect(prevented).toHaveBeenCalled();
    expect(c.textarea().props.value).toBe('@보안 감사·백엔드 고속팀 ');
    expect(c.popup()).toBeUndefined();
    expect(c.onSend).not.toHaveBeenCalled();
    expect(c.onSendMention).not.toHaveBeenCalled();
  });

  it('화살표로 후보를 옮기고 Tab으로 완성하며, Esc는 팝업만 닫는다', () => {
    resetHarness();
    const c = composerHarness();
    // '백'은 role-2·role-4 두 후보의 별칭에 모두 걸린다.
    c.type('@백', 2);
    expect(findAll(c.popup()!, (n) => n.props.role === 'option')).toHaveLength(2);

    c.keyDown('ArrowDown');
    c.keyDown('Tab');
    expect(c.textarea().props.value).toBe('@보안 감사·백엔드 고속팀 ');

    c.type('@백', 2);
    expect(c.popup()).toBeDefined();
    const prevent = c.keyDown('Escape');
    expect(prevent).toHaveBeenCalled();
    expect(c.popup()).toBeUndefined();
    expect(c.textarea().props.value).toBe('@백');
  });

  it('후보를 클릭(mousedown)하면 해당 부서명으로 완성된다', () => {
    resetHarness();
    const c = composerHarness();
    c.type('확인 부탁 @코', '확인 부탁 @코'.length);
    const option = findAll(c.popup()!, (n) => n.props.role === 'option')[0]!;
    const preventDefault = vi.fn();
    (option.props.onMouseDown as (e: { preventDefault: () => void }) => void)({ preventDefault });
    c.ui.rerender();
    expect(preventDefault).toHaveBeenCalled();
    expect(c.textarea().props.value).toBe('확인 부탁 @코어 아키텍처팀 ');
  });
});

describe('REQ-2 Composer — 사용자 제출 @부서명 직접 라우팅(onSendMention)', () => {
  it('`@보안팀 확인해줘` 제출 시 Head onSend 대신 onSendMention(roleKey, 본문, 부서)을 부른다', () => {
    resetHarness();
    const c = composerHarness();
    c.type('@보안팀 확인해줘');
    expect(c.popup()).toBeUndefined();
    c.clickSubmit();
    expect(c.onSendMention).toHaveBeenCalledTimes(1);
    expect(c.onSendMention).toHaveBeenCalledWith('role-4', '확인해줘', '보안 감사·백엔드 고속팀');
    expect(c.onSend).not.toHaveBeenCalled();
    expect(c.textarea().props.value).toBe('');
  });

  it('일반 메시지는 기존 onSend를 그대로 유지하고 onSendMention은 부르지 않는다', () => {
    resetHarness();
    const c = composerHarness();
    c.type('오늘 우선순위 정리해줘');
    c.clickSubmit();
    expect(c.onSend).toHaveBeenCalledTimes(1);
    expect(c.onSend).toHaveBeenCalledWith('오늘 우선순위 정리해줘');
    expect(c.onSendMention).not.toHaveBeenCalled();
  });

  it('onSendMention이 없으면(하위 호환·Body) 기존처럼 onSend로 보낸다', () => {
    resetHarness();
    const c = composerHarness({ onSendMention: undefined });
    c.type('@보안팀 확인해줘');
    c.clickSubmit();
    expect(c.onSend).toHaveBeenCalledWith('@보안팀 확인해줘');
  });
});

/* ───────────────────────── REQ-3: OrgSidebar blockerPings ───────────────────────── */

const PROJECT: ProjectSummary = {
  id: 'p1',
  name: 'AI_Stro',
  initials: 'AI',
  dirPath: 'C:\\Dev\\AI_Stro',
  kitVersion: 'v1.0',
  orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'disabled', deepseek: 'pay-as-you-go', grok: 'pro' } as PersonalPlansConfig,
  roles: [],
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-19T00:00:00Z',
};

const SESSIONS: readonly StudioSession[] = [
  { key: 'role-0', title: '지휘실 · Gemini', sessionId: 's0', role: { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' } },
  { key: 'role-1', title: '코어 아키텍처팀 · Claude', sessionId: 's1', role: { rank: 'Body', dept: '코어 아키텍처팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'high' } },
  { key: 'role-2', title: 'UI·프론트엔드 개발팀 · DeepSeek', sessionId: 's2', role: { rank: 'Body', dept: 'UI·프론트엔드 개발팀', cli: 'deepseek', model: 'deepseek-flash', effort: 'medium' } },
];

function ping(over: Partial<BlockerPingItemPayload> = {}): BlockerPingItemPayload {
  return {
    id: 'bp-1',
    projectId: 'p1',
    roleKey: 'role-1',
    dept: '코어 아키텍처팀',
    taskId: 'TASK-901',
    reason: '경로 충돌로 진행 불가',
    need: 'Head 결정',
    createdAt: '2026-12-19T01:00:00.000Z',
    resolved: false,
    ...over,
  };
}

function renderSidebar(over: Record<string, unknown> = {}) {
  return renderToStaticMarkup(createElement(OrgSidebar, {
    project: PROJECT,
    sessions: SESSIONS,
    states: { 'role-0': 'IDLE_PROMPT', 'role-1': 'BUSY', 'role-2': 'IDLE_PROMPT' } as Record<string, SessionState | undefined>,
    quota: null,
    settings: DEFAULT_GLOBAL_SETTINGS,
    activeKey: 'role-0',
    view: 'session',
    pendingCount: 0,
    previewCount: 0,
    estop: false,
    dryRun: true,
    onSession: noop,
    onView: noop,
    onApprovals: noop,
    onPreview: noop,
    onEstop: noop,
    ...over,
  }));
}

describe('REQ-3 OrgSidebar — blockerPings 주황 막힘 배지', () => {
  it('해당 Body(role-1)에만 data-blocker-ping 배지(텍스트 막힘 · title에 taskId · reason)를 표시한다', () => {
    const html = renderSidebar({ blockerPings: [ping()] });
    const badges = html.match(/data-blocker-ping="[^"]*"/g) ?? [];
    expect(badges).toHaveLength(1);
    expect(html).toContain('data-blocker-ping="bp-1"');
    expect(html).toContain('data-blocker-role="role-1"');
    expect(html).toContain('>막힘</span>');
    expect(html).toContain('title="TASK-901 · 경로 충돌로 진행 불가"');
    expect(html).toContain('nav-blocker-badge');
    // role-2 행에는 배지가 없다.
    const role2 = html.slice(html.indexOf('UI·프론트엔드 개발팀 · DeepSeek'));
    expect(role2).not.toContain('data-blocker-ping');
  });

  it('resolved 핑과 다른 부서 핑만 있으면 배지를 표시하지 않는다', () => {
    const html = renderSidebar({ blockerPings: [ping({ resolved: true }), ping({ id: 'bp-x', roleKey: 'role-9', dept: '없는 부서' })] });
    expect(html).not.toContain('data-blocker-ping');
    expect(html).not.toContain('nav-blocker-badge');
  });

  it('접힌 40px 스트립에서도 막힌 Body 버튼에 점 배지와 안내가 붙는다', () => {
    const html = renderSidebar({ collapsed: true, blockerPings: [ping()] });
    expect(html).toContain('org-strip-session has-blocker-ping');
    expect(html).toContain('org-strip-blocker-dot');
    expect(html).toContain('data-blocker-ping="bp-1"');
    expect(html).toContain('코어 아키텍처팀 · Cl · 막힘');
  });

  it('useStudio가 chat:blocker-ping-changed를 구독해 미해결 핑만 관리하고 Studio가 OrgSidebar로 전달한다', () => {
    const studio = src('data/useStudio.ts');
    expect(studio).toContain("ipc.on('chat:blocker-ping-changed'");
    expect(studio).toContain("payload.pings.filter((ping) => !ping.resolved)");
    expect(studio).toContain("if (payload.projectId !== project.id) return;");
    expect(studio).toContain('blockerPings,');
    expect(src('components/shell/Studio.tsx')).toContain('blockerPings={data.blockerPings}');
  });
});

/* ───────────────────────── REQ-4: DEC-33 정적 가드 ───────────────────────── */

describe('REQ-4 DEC-33 정적 검사', () => {
  const TSX = [
    'components/views/SettingsView.tsx',
    'components/session/Composer.tsx',
    'components/shell/Studio.tsx',
    'components/shell/OrgSidebar.tsx',
  ];
  const TS = ['logic/settings.ts', 'data/useStudio.ts'];
  const CSS = ['styles/index.css', 'styles/v16-features.css'];

  it('수정·생성 TSX/TS에 HEX 0건 · JSX 인라인 style= 0건 · password input 0건', () => {
    for (const rel of [...TSX, ...TS]) {
      const text = stripTsComments(src(rel));
      expect(text, rel).not.toMatch(HEX);
      expect(text, rel).not.toMatch(/\sstyle=\{/);
      expect(text, rel).not.toMatch(/style=\{\{/);
    }
    for (const rel of TSX) {
      expect(stripTsComments(src(rel)), rel).not.toMatch(/type=["']password["']/i);
    }
  });

  it('수정 CSS(index.css · v16-features.css)에 HEX 0건', () => {
    for (const rel of CSS) {
      expect(stripCssComments(src(rel)), rel).not.toMatch(HEX);
    }
    expect(src('styles/index.css')).toContain("@import './v16-features.css';");
  });

  it('SettingsView·Studio·useStudio 배선: mcp-toolbox 5채널 · chat:send-mention · chat:blocker-ping-changed 문자열이 존재한다', () => {
    const settings = src('components/views/SettingsView.tsx');
    for (const ch of ['mcp-toolbox:state', 'mcp-toolbox:set-enabled', 'mcp-toolbox:set-role-bindings', 'mcp-toolbox:add-custom', 'mcp-toolbox:remove-custom']) {
      expect(settings, ch).toContain(`'${ch}'`);
    }
    expect(settings).toContain('claudeCodeMode: checked');
    expect(settings).not.toMatch(/ipc\.invoke\('settings:global-update'/);
    expect(src('data/useStudio.ts')).toContain("ipc.invoke('chat:send-mention'");
    expect(src('components/shell/Studio.tsx')).toContain('ComposerMentionContext.Provider');
    expect(src('components/session/Composer.tsx')).toContain('parseUserDeptMention');
    expect(src('components/session/Composer.tsx')).toContain('v16-mention-popup');
    expect(src('components/shell/Studio.tsx')).toContain('v16-mention-notice');
  });
});
