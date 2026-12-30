/**
 * TASK-672 (DEC-650 · Q-446/Q-447: 1안) — 클라이언트 설정 도우미 Wave 2 UI · 설정 11탭 · 첫 실행 우선 진입 · 감사 보강 단위/회귀 TDD.
 * - REQ-1: ClientSetupHelperView 대화형 UI, 5종 원클릭 카드, API 키 마스킹 저장 후 state 비움, 비밀키 붙여넣기 전송 차단, 스트리밍/중단, DEC-33
 * - REQ-2: 전역 환경설정 11탭 최상단 `설정 도우미`(helper) + App.tsx 프로젝트 0개 첫 실행 `helper` 우선 진입·위저드 왕복·기존 1개+ `studio` 즉시 진입
 * - REQ-3: FirstRunSetup(Node.js 행 · loggedIn null/false 구분 · Grok 격리 프로필 로그인) + ProjectWizard/ProjectImportFlow `defaultProjectsDir` 반영
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AiStroIpcBridge,
  GlobalAppSettings,
  ProjectSummary,
  SetupDiagnoseResult,
  SetupHelperChunk,
  SetupHelperResult,
  SetupProgressPayload,
} from '../../contracts/ipc-channels';
import { ClientSetupHelperView } from '../../src/renderer/components/setup/ClientSetupHelperView';
import { FirstRunSetup } from '../../src/renderer/components/setup/FirstRunSetup';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import { ProjectWizard } from '../../src/renderer/components/wizard/ProjectWizard';
import { ProjectImportFlow } from '../../src/renderer/components/wizard/ProjectImportFlow';
import { DEMO_DIAGNOSE, DEMO_QUOTA } from '../../src/renderer/data/demo';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import {
  DEFAULT_GLOBAL_SETTINGS,
  GLOBAL_SETTINGS_TABS,
  defaultSettingsTab,
  isTabAllowedInScope,
} from '../../src/renderer/logic/settings';
import { HELPER_QUICK_PROMPTS } from '../../src/renderer/logic/setup-helper';

vi.mock('../../src/renderer/components/common/useDialog', () => ({ useDialog: () => undefined }));

/* ───────── 최소 React 훅 하네스(v242-project-export-import-ui와 동일 패턴) ───────── */

const stateStore = new Map<string, unknown>();
const refStore = new Map<string, { current: unknown }>();
const effectSlots = new Map<string, { deps: readonly unknown[] | undefined; cleanup?: (() => void) | void }>();
let pendingEffects: { key: string; fn: () => void | (() => void); deps?: readonly unknown[] }[] = [];
let pathParts: string[] = [];
let hookIndex = 0;
let harness = false;

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!harness) return react.useState(initial);
      const key = `${pathParts.join('/')}#${hookIndex++}`;
      if (!stateStore.has(key)) stateStore.set(key, typeof initial === 'function' ? (initial as () => unknown)() : initial);
      const set = (value: unknown) => {
        const prev = stateStore.get(key);
        stateStore.set(key, typeof value === 'function' ? (value as (p: unknown) => unknown)(prev) : value);
      };
      return [stateStore.get(key), set];
    },
    useMemo: (factory: () => unknown, deps?: readonly unknown[]) => (harness ? factory() : react.useMemo(factory, deps ?? [])),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]) =>
      harness ? fn : react.useCallback(fn, deps ?? []),
    useRef: (initial: unknown) => {
      if (!harness) return react.useRef(initial);
      const key = `${pathParts.join('/')}#${hookIndex++}`;
      if (!refStore.has(key)) refStore.set(key, { current: initial });
      return refStore.get(key)!;
    },
    useId: () => (harness ? 'test-uid' : react.useId()),
    useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!harness) return react.useEffect(fn, deps);
      pendingEffects.push({ key: `${pathParts.join('/')}#${hookIndex++}`, fn, deps });
    },
    useLayoutEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!harness) return react.useLayoutEffect(fn, deps);
      pendingEffects.push({ key: `${pathParts.join('/')}#${hookIndex++}`, fn, deps });
    },
  };
});

interface Node { readonly type: unknown; readonly props: Record<string, unknown> }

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
      return expand((el.type as (p: Record<string, unknown>) => unknown)(props), path);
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

function depsEqual(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => Object.is(v, b[i]));
}

function mount(render: () => ReactElement) {
  harness = true;
  stateStore.clear();
  refStore.clear();
  effectSlots.clear();
  const step = (): unknown => {
    pendingEffects = [];
    pathParts = [];
    hookIndex = 0;
    const tree = expand(render(), 'root');
    for (const eff of pendingEffects) {
      const prev = effectSlots.get(eff.key);
      if (!prev || !depsEqual(prev.deps, eff.deps)) {
        prev?.cleanup?.();
        const cleanup = eff.fn();
        effectSlots.set(eff.key, { deps: eff.deps, cleanup });
      }
    }
    return tree;
  };
  let tree = step();
  return {
    get tree() { return tree; },
    rerender: () => { tree = step(); return tree; },
    findAll: (pred: (n: Node) => boolean) => findAll(tree, pred),
    button: (label: string) => {
      const found = findAll(tree, (n) => n.type === 'button' && textOf(n).includes(label));
      if (found.length === 0) throw new Error(`버튼을 찾을 수 없음: ${label}`);
      return found[0]!;
    },
    unmount: () => {
      for (const slot of effectSlots.values()) slot.cleanup?.();
      effectSlots.clear();
      harness = false;
    },
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const EMPTY_DIAGNOSE: SetupDiagnoseResult = {
  tools: [
    { id: 'git', installed: true, version: '2.47.0', path: 'C:\\git.exe', supportsFreePlan: false, loggedIn: null, bundled: true, detail: null },
    { id: 'node', installed: false, version: null, path: null, supportsFreePlan: false, loggedIn: null, bundled: false, detail: '미설치' },
    { id: 'agy', installed: false, version: null, path: null, supportsFreePlan: true, loggedIn: null, bundled: false, detail: null },
    { id: 'codex', installed: true, version: '0.1.0', path: 'C:\\codex.cmd', supportsFreePlan: true, loggedIn: null, bundled: false, detail: null },
    { id: 'claude', installed: true, version: '2.0.0', path: 'C:\\claude.exe', supportsFreePlan: false, loggedIn: false, bundled: false, detail: null },
    { id: 'copilot', installed: true, version: '1.0.0', path: 'C:\\copilot.cmd', supportsFreePlan: true, loggedIn: true, bundled: false, detail: null },
  ],
  readyForFreeStart: false,
  checkedAt: '2026-12-29T00:00:00Z',
  deepseek: { claudeInstalled: true, keyDetected: false },
  grok: { installed: true, version: '0.9.5' },
  apiKeysDetected: { claude: false, codex: false, grok: false, gemini: false },
};

const READY_DIAGNOSE: SetupDiagnoseResult = {
  ...EMPTY_DIAGNOSE,
  readyForFreeStart: true,
  tools: EMPTY_DIAGNOSE.tools.map((t) =>
    t.id === 'agy' ? { ...t, installed: true, version: '1.2.0', loggedIn: true } : t,
  ),
  apiKeysDetected: { claude: true, codex: false, grok: false, gemini: false },
};

function makeGlobalData(over: Partial<GlobalAppSettings> = {}): GlobalData {
  const noop = () => undefined;
  return {
    settings: { ...DEFAULT_GLOBAL_SETTINGS, ...over },
    quota: DEMO_QUOTA,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings: () => Promise.resolve(null),
    setAwayMode: () => Promise.resolve(null),
    shutdownProgress: null,
    startShutdown: () => Promise.resolve(false),
    cancelShutdown: () => Promise.resolve(false),
    probe: () => Promise.resolve(true),
  };
}

function makeMockIpc(handlers: {
  readonly diagnose?: () => SetupDiagnoseResult | Promise<SetupDiagnoseResult>;
  readonly installCli?: (tool: string) => Promise<{ ok: boolean; version: string | null; message: string }>;
  readonly loginCli?: (tool: string) => Promise<{ started: boolean; message: string }>;
  readonly apiKeySet?: (req: { provider: string; value: string }) => Promise<{ ok: boolean; provider: string; detected: boolean; message: string }>;
  readonly apiKeyClear?: (req: { provider: string }) => Promise<{ ok: boolean; provider: string; detected: boolean; message: string }>;
  readonly helperSend?: (req: Record<string, unknown>) => Promise<SetupHelperResult>;
  readonly helperAbort?: () => Promise<{ aborted: boolean }>;
  readonly projectList?: () => Promise<{ projects: readonly ProjectSummary[] }>;
} = {}) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const calls: { channel: string; payload: unknown }[] = [];
  const ipc = {
    invoke: vi.fn(async (channel: string, payload: unknown) => {
      calls.push({ channel, payload });
      if (channel === 'setup:diagnose') return handlers.diagnose ? handlers.diagnose() : EMPTY_DIAGNOSE;
      if (channel === 'setup:install-cli') {
        const tool = (payload as { tool: string }).tool;
        return handlers.installCli ? handlers.installCli(tool) : { ok: true, version: '1.0.0', message: '설치 완료' };
      }
      if (channel === 'setup:login-cli') {
        const tool = (payload as { tool: string }).tool;
        return handlers.loginCli ? handlers.loginCli(tool) : { started: true, message: `${tool} 로그인 창을 열었습니다.` };
      }
      if (channel === 'setup:api-key-set') {
        const req = payload as { provider: string; value: string };
        return handlers.apiKeySet ? handlers.apiKeySet(req) : { ok: true, provider: req.provider, detected: true, message: '안전하게 저장했습니다.' };
      }
      if (channel === 'setup:api-key-clear') {
        const req = payload as { provider: string };
        return handlers.apiKeyClear ? handlers.apiKeyClear(req) : { ok: true, provider: req.provider, detected: false, message: '키를 삭제했습니다.' };
      }
      if (channel === 'setup:helper-send') {
        return handlers.helperSend
          ? handlers.helperSend(payload as Record<string, unknown>)
          : { ok: true, requestId: String((payload as { requestId?: string }).requestId ?? 'r1'), mode: 'builtin', usedCli: null, reply: '안내 응답', actions: [] };
      }
      if (channel === 'setup:helper-abort') return handlers.helperAbort ? handlers.helperAbort() : { aborted: true };
      if (channel === 'project:list') return handlers.projectList ? handlers.projectList() : { projects: [] };
      return {};
    }),
    on: vi.fn((channel: string, fn: (payload: unknown) => void) => {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
      }
      set.add(fn);
      return () => { set?.delete(fn); };
    }),
  } as unknown as AiStroIpcBridge;

  const emit = (channel: string, payload: unknown) => {
    for (const fn of listeners.get(channel) ?? []) fn(payload);
  };
  return { ipc, calls, emit };
}

beforeEach(() => {
  harness = false;
});
afterEach(() => {
  harness = false;
});

/* ───────── REQ-1: ClientSetupHelperView UI · 5종 카드 · 보안 가드 · 스트리밍/중단 · DEC-33 ───────── */

describe('REQ-1 — ClientSetupHelperView 대화형 설정 도우미 UI', () => {
  it('SSR: 초기 메시지·빠른 질문 칩 5종·두뇌 드롭다운·활성 모드 배지·준비 요약·첫 실행 CTA가 렌더된다', () => {
    const html = renderToStaticMarkup(
      createElement(ClientSetupHelperView, {
        initialDiagnose: READY_DIAGNOSE,
        isFirstRun: true,
        ipc: null,
        onOpenProjectWizard: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="client-setup-helper-view"');
    expect(html).toContain('data-first-run="true"');
    expect(html).toContain('클라이언트 설정 도우미');
    expect(html).toContain('연결된 AI: Gemini (agy)');
    expect(html).toContain('Git 준비됨');
    expect(html).toContain('준비된 AI 3개');
    expect(html).toContain('API 키 1');
    expect(html).toContain('진단 새로고침');
    expect(html).toContain('새 프로젝트 만들기');
    expect(html).toContain('프로젝트 불러오기');
    for (const prompt of HELPER_QUICK_PROMPTS) {
      expect(html).toContain(prompt);
    }
  });

  it('IPC 미연결(오프라인) 환경에서 빠른 질문 칩을 누르면 내장 가이드로 즉시 응답한다', async () => {
    const ui = mount(() =>
      createElement(ClientSetupHelperView, {
        initialDiagnose: EMPTY_DIAGNOSE,
        ipc: null,
      }),
    );
    const chip = ui.button('모바일·태블릿·다른 PC 연결법');
    (chip.props.onClick as () => void)();
    ui.rerender();
    const allText = textOf(ui.tree);
    expect(allText).toContain('원격 호스트 · 모바일 설정 열기');
    ui.unmount();
  });

  it('5종 원클릭 카드(install-cli · login-cli · api-key · open-settings-tab · open-project-wizard)가 각각 정확히 동작한다', async () => {
    const onNavigateSettingsTab = vi.fn();
    const onOpenProjectWizard = vi.fn();
    let resolveSend!: (res: SetupHelperResult) => void;
    const { ipc, calls, emit } = makeMockIpc({
      diagnose: () => READY_DIAGNOSE,
      helperSend: (req) =>
        new Promise<SetupHelperResult>((resolve) => {
          resolveSend = resolve;
          setTimeout(() => {
            emit('setup:helper-chunk', { requestId: String(req.requestId), delta: '진행 중 안내 ', done: false } satisfies SetupHelperChunk);
          }, 0);
        }),
    });

    const ui = mount(() =>
      createElement(ClientSetupHelperView, {
        initialDiagnose: EMPTY_DIAGNOSE,
        ipc,
        onNavigateSettingsTab,
        onOpenProjectWizard,
      }),
    );

    // 1. 메시지 전송 → 스트리밍 델타 표시 및 중단 버튼 노출 확인
    const textarea = ui.findAll((n) => n.type === 'textarea')[0]!;
    (textarea.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '전체 설정 도와줘' } });
    ui.rerender();
    const form = ui.findAll((n) => n.type === 'form')[0]!;
    (form.props.onSubmit as (e: { preventDefault: () => void }) => void)({ preventDefault: () => undefined });
    ui.rerender();
    await flush();
    ui.rerender();
    expect(textOf(ui.tree)).toContain('진행 중 안내');

    // 중단 버튼 클릭 시 setup:helper-abort 호출
    const abortBtn = ui.button('중단');
    (abortBtn.props.onClick as () => void)();
    await flush();
    expect(calls.some((c) => c.channel === 'setup:helper-abort')).toBe(true);

    // 응답 완료: 5종 원클릭 카드 반환
    const sentReqId = String((calls.find((c) => c.channel === 'setup:helper-send')?.payload as { requestId?: string }).requestId);
    resolveSend({
      ok: true,
      requestId: sentReqId,
      mode: 'ai',
      usedCli: 'agy',
      reply: '5종 설정 카드를 준비했어요.',
      actions: [
        { kind: 'install-cli', tool: 'agy', label: 'Gemini (agy) 설치', description: '자동 설치' },
        { kind: 'login-cli', tool: 'codex', label: 'Codex 로그인', description: '브라우저 로그인' },
        { kind: 'api-key', provider: 'claude', label: 'Claude API 키 입력', description: '보안 입력' },
        { kind: 'open-settings-tab', tab: 'remote-host', label: '원격 설정 열기' },
        { kind: 'open-project-wizard', mode: 'import', label: '프로젝트 불러오기 카드' },
      ],
    });
    await flush();
    ui.rerender();

    // 2. install-cli: progress 이벤트 표시 + 자동 설치 → setup:install-cli + 자동 재진단
    emit('setup:progress', { tool: 'agy', phase: 'downloading', percent: 50, message: '내려받는 중' } satisfies SetupProgressPayload);
    ui.rerender();
    expect(textOf(ui.tree)).toContain('내려받는 중');
    const installCard = ui.findAll((n) => n.props['data-action-kind'] === 'install-cli')[0]!;
    const installBtn = findAll(installCard, (n) => n.type === 'button')[0]!;
    (installBtn.props.onClick as () => void)();
    await flush();
    ui.rerender();
    expect(calls.some((c) => c.channel === 'setup:install-cli' && (c.payload as { tool: string }).tool === 'agy')).toBe(true);
    expect(calls.some((c) => c.channel === 'setup:diagnose')).toBe(true);

    // 3. login-cli: 로그인 열기 → setup:login-cli 호출 후 다시 진단 버튼 노출
    const loginCard = ui.findAll((n) => n.props['data-action-kind'] === 'login-cli' && textOf(n).includes('Codex 로그인'))[0]!;
    const loginBtn = findAll(loginCard, (n) => n.type === 'button' && textOf(n).includes('로그인 열기'))[0]!;
    (loginBtn.props.onClick as () => void)();
    await flush();
    ui.rerender();
    expect(calls.some((c) => c.channel === 'setup:login-cli' && (c.payload as { tool: string }).tool === 'codex')).toBe(true);
    expect(textOf(ui.tree)).toContain('다시 진단');

    // 4. api-key: type="password" 마스킹 + 보기 토글 + 안전하게 저장 즉시 state 비움 + 감지됨 시 키 삭제
    const apiCard = ui.findAll((n) => n.props['data-testid'] === 'helper-apikey-card-claude')[0]!;
    const keyInput = findAll(apiCard, (n) => n.type === 'input')[0]!;
    expect(keyInput.props.type).toBe('password');
    const toggleBtn = findAll(apiCard, (n) => n.type === 'button' && textOf(n) === '보기')[0]!;
    (toggleBtn.props.onClick as () => void)();
    ui.rerender();
    const apiCardAfterToggle = ui.findAll((n) => n.props['data-testid'] === 'helper-apikey-card-claude')[0]!;
    expect(findAll(apiCardAfterToggle, (n) => n.type === 'input')[0]!.props.type).toBe('text');

    (findAll(apiCardAfterToggle, (n) => n.type === 'input')[0]!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: 'sk-ant-test-secret-value-1234567890' },
    });
    ui.rerender();
    const saveBtn = findAll(ui.findAll((n) => n.props['data-testid'] === 'helper-apikey-card-claude')[0]!, (n) => n.type === 'button' && textOf(n).includes('안전하게 저장'))[0]!;
    (saveBtn.props.onClick as () => void)();
    ui.rerender();
    // 저장 클릭 직후 입력값 state가 즉시 비워지고 password 마스킹으로 돌아간다.
    const apiCardCleared = ui.findAll((n) => n.props['data-testid'] === 'helper-apikey-card-claude')[0]!;
    expect(findAll(apiCardCleared, (n) => n.type === 'input')[0]!.props.value).toBe('');
    expect(findAll(apiCardCleared, (n) => n.type === 'input')[0]!.props.type).toBe('password');
    await flush();
    ui.rerender();
    expect(calls.some((c) => c.channel === 'setup:api-key-set' && (c.payload as { provider: string }).provider === 'claude')).toBe(true);

    // READY_DIAGNOSE에 claude 키 감지됨(true)이므로 [키 삭제] 버튼이 노출되고 클릭 시 setup:api-key-clear 호출
    const clearBtn = findAll(ui.findAll((n) => n.props['data-testid'] === 'helper-apikey-card-claude')[0]!, (n) => n.type === 'button' && textOf(n).includes('키 삭제'))[0]!;
    (clearBtn.props.onClick as () => void)();
    await flush();
    expect(calls.some((c) => c.channel === 'setup:api-key-clear' && (c.payload as { provider: string }).provider === 'claude')).toBe(true);

    // 5. open-settings-tab / open-project-wizard 콜백
    const settingsCard = ui.findAll((n) => n.props['data-action-kind'] === 'open-settings-tab')[0]!;
    (findAll(settingsCard, (n) => n.type === 'button')[0]!.props.onClick as () => void)();
    expect(onNavigateSettingsTab).toHaveBeenCalledWith('remote-host');

    const wizardCard = ui.findAll((n) => n.props['data-action-kind'] === 'open-project-wizard')[0]!;
    (findAll(wizardCard, (n) => n.type === 'button')[0]!.props.onClick as () => void)();
    expect(onOpenProjectWizard).toHaveBeenCalledWith('import');

    ui.unmount();
  });

  it('비밀키 붙여넣기 사전 차단 가드: API 키 감지 시 전송을 즉시 차단하고 경고 배너 + 보안 입력 카드를 연다', async () => {
    const { ipc, calls } = makeMockIpc();
    const ui = mount(() =>
      createElement(ClientSetupHelperView, {
        initialDiagnose: EMPTY_DIAGNOSE,
        ipc,
      }),
    );

    const leakedSecret = 'sk-ant-test-dummy-SECRETVALUE1234567890abcdef';
    const textarea = ui.findAll((n) => n.type === 'textarea')[0]!;
    (textarea.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: leakedSecret } });
    ui.rerender();

    // 전송 IPC 호출 0건, 채팅/화면에 시크릿 원문 미노출, 경고 배너 + claude 보안 입력 카드 표시
    expect(calls.some((c) => c.channel === 'setup:helper-send')).toBe(false);
    expect(textOf(ui.tree)).not.toContain(leakedSecret);
    expect(ui.findAll((n) => n.props['data-testid'] === 'helper-secret-guard-banner')).toHaveLength(1);
    expect(ui.findAll((n) => n.props['data-testid'] === 'helper-apikey-card-claude')).toHaveLength(1);
    expect(ui.findAll((n) => n.type === 'textarea')[0]!.props.value).toBe('');

    // 공급자 미특정 토큰(ghp_...) 붙여넣기 시 공급자 선택 드롭다운 노출
    const ghToken = 'ghp_1234567890abcdefghij1234567890';
    (ui.findAll((n) => n.type === 'textarea')[0]!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: ghToken },
    });
    ui.rerender();
    expect(textOf(ui.tree)).not.toContain(ghToken);
    expect(textOf(ui.tree)).toContain('공급자 선택');
    ui.unmount();
  });

  it('sidebar 배치는 제목·현재 설정 탭 배지·접기 버튼을 보이고, 접으면 40px 스트립만 남는다(DEC-657)', () => {
    const base = { initialDiagnose: READY_DIAGNOSE, ipc: null, variant: 'sidebar' as const, activeSettingsTabLabel: '보안 · 기본 권한' };
    const open = renderToStaticMarkup(createElement(ClientSetupHelperView, base));
    expect(open).toContain('class="inspector helper-sidebar"');
    expect(open).toContain('설정 도우미 · 도움말');
    expect(open).toContain('보안 · 기본 권한');
    expect(open).toContain('경계선 드래그로 폭 조절');
    expect(open).toContain('aria-label="설정 도우미 접기"');
    expect(open).toContain('helper-thread');
    expect(open).toContain('<textarea');

    const closed = renderToStaticMarkup(createElement(ClientSetupHelperView, { ...base, collapsed: true }));
    expect(closed).toContain('inspector is-collapsed');
    expect(closed).toContain('insp-strip');
    expect(closed).not.toContain('<textarea');
  });

  it('TASK-685: 사이드바 빠른 질문 칩 가로 스크롤바 제거(flex-wrap: wrap) · 스레드·입력창 세로 공간 규칙을 유지한다', () => {
    const root = resolve(__dirname, '../..');
    const css = readFileSync(resolve(root, 'src/renderer/styles/v244-setup-helper.css'), 'utf8');
    const sidebarBlock = css.slice(css.indexOf('.inspector.helper-sidebar'));
    expect(sidebarBlock).toContain('flex-wrap: wrap;');
    expect(sidebarBlock).toContain('overflow-x: visible;');
    expect(sidebarBlock).not.toContain('flex-wrap: nowrap;');
    expect(sidebarBlock).not.toContain('overflow-x: auto;');
    expect(sidebarBlock).toContain('min-height: 200px;');
    expect(sidebarBlock).toContain('.helper-shell.is-sidebar .textarea.helper-input');
    expect(sidebarBlock).toContain('min-height: 56px;');
    expect(sidebarBlock).toContain('max-height: 240px;');
    expect(sidebarBlock).toContain('resize: vertical;');
  });

  it('DEC-33 정적 가드: ClientSetupHelperView.tsx(인라인 style 0 · HEX 0) · v244-setup-helper.css(HEX 0)', () => {
    const root = resolve(__dirname, '../..');
    const HEX = /#[0-9a-fA-F]{3,8}\b/;
    const tsx = readFileSync(resolve(root, 'src/renderer/components/setup/ClientSetupHelperView.tsx'), 'utf8');
    expect(tsx).not.toMatch(/\sstyle=\{/);
    expect(tsx).not.toMatch(HEX);
    const css = readFileSync(resolve(root, 'src/renderer/styles/v244-setup-helper.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(HEX);
  });
});

/* ───────── REQ-2: 전역 설정 11탭 최상단 `설정 도우미` + App.tsx 프로젝트 0개 첫 실행 진입 ───────── */

describe('REQ-2 — 전역 12탭 최상단 `설정 도우미` & 프로젝트 0개 첫 실행 도우미 우선 진입', () => {
  it('GLOBAL_SETTINGS_TABS가 12개이며 최상단 0번 항목이 helper(설정 도우미)다', () => {
    expect(GLOBAL_SETTINGS_TABS).toHaveLength(12);
    expect(GLOBAL_SETTINGS_TABS[0]).toEqual({
      id: 'helper',
      label: '설정 도우미',
      hint: 'CLI 설치 · 로그인 · API 키 · 초기 안내',
    });
    expect(isTabAllowedInScope('helper', 'global')).toBe(true);
    expect(isTabAllowedInScope('helper', 'project')).toBe(true);
    expect(isTabAllowedInScope('remote-pc', 'global')).toBe(true);
    expect(defaultSettingsTab('project')).toBe('project-general');
  });

  it('SettingsView: 전역 목차 최상단에 설정 도우미가 표시되고 initialTab="helper"일 때 ClientSetupHelperView를 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        policy: null,
        diagnose: READY_DIAGNOSE,
        theme: 'nocturne',
        global: makeGlobalData(),
        projectId: '',
        scope: 'global',
        initialTab: 'helper',
        onTheme: () => undefined,
        onPolicy: () => undefined,
        onOpenSetup: () => undefined,
      }),
    );
    expect(html.match(/role="tab"/g)).toHaveLength(12);
    expect(html).toContain('<span class="settings-nav-label">다른 PC 연결 (PC ↔ PC)</span>');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('<span class="settings-nav-label">설정 도우미</span>');
    expect(html).toContain('data-testid="client-setup-helper-view"');
  });

  it('App.tsx 부팅 소스 정적/흐름 검증: 프로젝트 0개면 readyForFreeStart와 무관하게 helper 진입 · 위저드 왕복 · 기존 1개+ studio 즉시 진입', () => {
    const root = resolve(__dirname, '../..');
    const appSrc = readFileSync(resolve(root, 'src/renderer/App.tsx'), 'utf8');
    // Phase에 'helper' 포함
    expect(appSrc).toMatch(/type Phase = 'boot' \| 'helper' \| 'setup' \| 'wizard' \| 'studio' \| 'error'/);
    // loadProjects에서 프로젝트 0개면 'helper', 1개 이상이면 'studio'
    expect(appSrc).toContain("setPhase('studio');");
    expect(appSrc).toContain("setPhase('helper');");
    // IPC 부팅에서 readyForFreeStart 체크 없이 loadProjects 호출(0개 시 helper 우선 진입)
    expect(appSrc).not.toContain("if (!r.readyForFreeStart) setPhase('setup')");
    // helper phase에서 isFirstRun 전달 및 위저드 전환 + 위저드에서 '← 도우미로 돌아가기'로 복귀
    expect(appSrc).toContain('<ClientSetupHelperView');
    expect(appSrc).toContain('isFirstRun');
    expect(appSrc).toContain("cancelLabel={projects.length === 0 ? '← 도우미로 돌아가기' : '닫기'}");
    expect(appSrc).toContain('defaultProjectsDir={global.settings.defaultProjectsDir}');
    // FirstRunSetup 오버레이 보존
    expect(appSrc).toContain("overlay === 'setup' && <FirstRunSetup");
  });
});

/* ───────── REQ-3: FirstRunSetup · ProjectWizard · ProjectImportFlow 신규 PC 감사 보강 ───────── */

describe('REQ-3 — FirstRunSetup(Node.js · 로그인 미확인 · Grok 격리 로그인) & 위저드 defaultProjectsDir', () => {
  it('FirstRunSetup: Node.js LTS 행 · loggedIn null(로그인 미확인) vs false(로그인 필요) · Grok 격리 프로필 로그인 버튼이 동작한다', async () => {
    const html = renderToStaticMarkup(
      createElement(FirstRunSetup, {
        initial: EMPTY_DIAGNOSE,
        onDiagnosed: () => undefined,
        onEnter: () => undefined,
      }),
    );
    expect(html).toContain('Node.js LTS');
    expect(html).toContain('Codex·Copilot 설치 필수');
    // codex는 installed=true, loggedIn=null → 로그인 미확인 / claude는 installed=true, loggedIn=false → 로그인 필요 / copilot은 loggedIn=true → 로그인됨
    expect(html).toContain('로그인 미확인');
    expect(html).toContain('로그인 필요');
    expect(html).toContain('로그인됨');
    // Grok 격리 프로필 안내 및 로그인 버튼
    expect(html).toContain('격리 프로필(GROK_HOME)');
    expect(html).toContain('격리 프로필 로그인');

    // 실제 클릭 시 setup:login-cli에 tool: 'grok' 전달 검증
    const { ipc, calls } = makeMockIpc();
    const prevAiStro = (globalThis as { aiStro?: unknown }).aiStro;
    (globalThis as { aiStro?: unknown }).aiStro = { ipc };
    try {
      const ui = mount(() =>
        createElement(FirstRunSetup, {
          initial: EMPTY_DIAGNOSE,
          onDiagnosed: () => undefined,
          onEnter: () => undefined,
        }),
      );
      const grokBtn = ui.button('격리 프로필 로그인');
      (grokBtn.props.onClick as () => void)();
      await flush();
      expect(calls.some((c) => c.channel === 'setup:login-cli' && (c.payload as { tool: string }).tool === 'grok')).toBe(true);
      ui.unmount();
    } finally {
      (globalThis as { aiStro?: unknown }).aiStro = prevAiStro;
    }
  });

  it('ProjectWizard & ProjectImportFlow: defaultProjectsDir을 초기 경로로 반영하고 빈 값이면 C:\\Dev로 폴백한다', () => {
    const customWizard = renderToStaticMarkup(
      createElement(ProjectWizard, {
        defaultProjectsDir: 'D:\\Workspace',
        onCreated: () => undefined,
      }),
    );
    expect(customWizard).toContain('value="D:\\Workspace\\내_프로젝트"');

    const fallbackWizard = renderToStaticMarkup(
      createElement(ProjectWizard, {
        defaultProjectsDir: '   ',
        onCreated: () => undefined,
      }),
    );
    expect(fallbackWizard).toContain('value="C:\\Dev\\내_프로젝트"');

    // initialMode='import' 및 cancelLabel 지원 확인
    const importWizard = renderToStaticMarkup(
      createElement(ProjectWizard, {
        initialMode: 'import',
        defaultProjectsDir: 'D:\\Workspace',
        cancelLabel: '← 도우미로 돌아가기',
        onCancel: () => undefined,
        onCreated: () => undefined,
      }),
    );
    expect(importWizard).toContain('프로젝트 불러오기');
    expect(importWizard).toContain('← 도우미로 돌아가기');

    // ProjectImportFlow: defaultProjectsDir prop 반영 확인 (소스 및 마운트 step 2 검증)
    const ui = mount(() =>
      createElement(ProjectImportFlow, {
        ipc: null,
        defaultProjectsDir: 'E:\\Projects',
        onBack: () => undefined,
        onImported: () => undefined,
        onBusyChange: () => undefined,
      }),
    );
    // 초기 state에 E:\Projects가 저장됨
    const values = [...stateStore.values()];
    expect(values).toContain('E:\\Projects');
    ui.unmount();

    const uiFallback = mount(() =>
      createElement(ProjectImportFlow, {
        ipc: null,
        defaultProjectsDir: '',
        onBack: () => undefined,
        onImported: () => undefined,
        onBusyChange: () => undefined,
      }),
    );
    expect([...stateStore.values()]).toContain('C:\\Dev');
    uiFallback.unmount();
  });
});
