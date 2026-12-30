/**
 * TASK-693 (`DEC-666` 실험실 AI 커스텀 테마 스튜디오 Wave 2 UI 통합) 단위/UI 테스트:
 * 1. SettingsView: 실험실 카드 기본 OFF → ON 시 스튜디오 열기 · 1/2/3안 단계별 스위치 · 복구 버튼 노출
 * 2. ThemeStudioModal: full-access vs ask 권한 범위 차등 · 6구역 전환 · 느낌 1줄 즉시 생성 · Head AI 요청 · 2안 악성/숨김 CSS 차단 경고 · 저장/복구
 * 3. useCustomThemeRuntime: ON 시 <style id="aistro-custom-theme-style"> 및 data-custom-theme/data-theme-* 주입 · OFF/Ctrl+Shift+Alt+R 완전 제거 · 프로젝트 전환 우선 적용
 * 4. NativeChatView: <!-- THEME-DRAFT: {...} --> 마커 숨김 + [✨ AI 커스텀 테마 제안] 카드 렌더링 · 미리보기 · 적용
 * 5. Studio ProjectHeaderBar: #aistro-theme-emergency-reset · [🎨 테마] 노출 및 안전 보호 표식
 * 6. DEC-33 정적 가드: 신규/수정 TSX 파일 인라인 style= 0건 및 v260-custom-theme.css 하드코딩 HEX 0건
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomThemePack } from '../../src/renderer/logic/custom-theme';
import {
  applyThemePack,
  ESSENTIAL_GUARD_BLOCK_REASON,
  STARTER_THEME_PRESETS,
} from '../../src/renderer/logic/custom-theme';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';
import { emptyChatView } from '../../src/renderer/logic/chat-stream';

type Deps = readonly unknown[] | undefined;
interface Instance {
  slots: unknown[];
  index: number;
  effects: (() => void)[];
  cleanups: (() => void)[];
}

const h = vi.hoisted(() => ({
  current: null as Instance | null,
  contexts: new Map<unknown, unknown>(),
  dirty: false,
}));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const same = (a: Deps, b: Deps) =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const slot = <T,>(create: () => T): T => {
    const instance = h.current!;
    const i = instance.index++;
    if (!(i in instance.slots)) instance.slots[i] = create();
    return instance.slots[i] as T;
  };
  const memo = (factory: () => unknown, deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, value: undefined as unknown }));
    if (!same(s.deps, deps)) {
      s.value = factory();
      s.deps = deps;
    }
    return s.value;
  };
  const effect = (fn: () => void | (() => void), deps: Deps) => {
    const s = slot(() => ({ deps: undefined as Deps, cleanup: undefined as void | (() => void) }));
    if (same(s.deps, deps)) return;
    s.deps = deps;
    const inst = h.current!;
    inst.effects.push(() => {
      if (typeof s.cleanup === 'function') s.cleanup();
      s.cleanup = fn();
      if (typeof s.cleanup === 'function') inst.cleanups.push(s.cleanup);
    });
  };
  const R = react as unknown as Record<string, (...args: never[]) => unknown>;
  const pick = (name: string, harnessFn: (...args: never[]) => unknown) =>
    (...args: never[]) => (h.current ? harnessFn(...args) : R[name]!(...args));
  return {
    ...react,
    useState: pick('useState', ((initial: unknown) => {
      const s = slot(() => {
        const cell = {
          value: typeof initial === 'function' ? (initial as () => unknown)() : initial,
          set: (_: unknown): void => undefined,
        };
        cell.set = (next: unknown) => {
          const value = typeof next === 'function' ? (next as (p: unknown) => unknown)(cell.value) : next;
          if (Object.is(value, cell.value)) return;
          cell.value = value;
          h.dirty = true;
        };
        return cell;
      });
      return [s.value, s.set];
    }) as never),
    useRef: pick('useRef', ((initial: unknown) => slot(() => ({ current: initial }))) as never),
    useMemo: pick('useMemo', memo as never),
    useCallback: pick('useCallback', ((fn: unknown, deps: Deps) => memo(() => fn, deps)) as never),
    useEffect: pick('useEffect', effect as never),
    useLayoutEffect: pick('useLayoutEffect', effect as never),
    useSyncExternalStore: pick('useSyncExternalStore', ((_: unknown, snapshot: () => unknown) => snapshot()) as never),
    useId: pick('useId', (() => 'v260-theme-id') as never),
    useContext: pick('useContext', ((context: { _currentValue: unknown }) => (
      h.contexts.has(context) ? h.contexts.get(context) : context._currentValue
    )) as never),
  };
});

const {
  applyCustomThemePack,
  CUSTOM_THEME_STYLE_ELEMENT_ID,
  getCustomThemeStoreSnapshot,
  resetCustomThemeStoreForTest,
  setCustomThemeEnabled,
  useCustomThemeRuntime,
} = await import('../../src/renderer/components/custom-theme/useCustomThemeRuntime');
const {
  clearPendingThemeStudioDraftsForTest,
  ThemeStudioModal,
} = await import('../../src/renderer/components/custom-theme/ThemeStudioModal');
const { SettingsView } = await import('../../src/renderer/components/views/SettingsView');
const { NativeChatView } = await import('../../src/renderer/components/session/NativeChatView');
const { ProjectHeaderBar } = await import('../../src/renderer/components/shell/Studio');

interface El {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function findAll(node: unknown, pred: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, pred, out);
    return out;
  }
  if (node === null || typeof node !== 'object' || !('props' in node)) return out;
  const el = node as El;
  if (pred(el)) out.push(el);
  findAll(el.props.children, pred, out);
  return out;
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node as El).props.children);
  return '';
}

function expandComponents(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expandComponents);
  if (node === null || typeof node !== 'object' || !('type' in node)) return node;
  const el = node as El;
  if (typeof el.type === 'function') {
    const fn = el.type as (props: Record<string, unknown>) => unknown;
    return expandComponents(fn(el.props));
  }
  if (el.type && typeof el.type === 'object' && 'type' in (el.type as Record<string, unknown>)) {
    const inner = (el.type as { type: (props: Record<string, unknown>) => unknown }).type;
    if (typeof inner === 'function') return expandComponents(inner(el.props));
  }
  if ('children' in el.props) {
    return { ...el, props: { ...el.props, children: expandComponents(el.props.children) } };
  }
  return el;
}

function findButton(tree: unknown, labelPart: string): El {
  const found = findAll(tree, (el) => el.type === 'button' && textOf(el).includes(labelPart));
  if (found.length === 0) throw new Error(`button not found: ${labelPart}`);
  return found[0]!;
}

const activeCleanups: (() => void)[] = [];

function mountHooks<T>(body: () => T) {
  const instance: Instance = { slots: [], index: 0, effects: [], cleanups: [] };
  let result!: T;
  const render = () => {
    for (let i = 0; i < 40; i += 1) {
      h.dirty = false;
      instance.index = 0;
      h.current = instance;
      try {
        result = body();
      } finally {
        h.current = null;
      }
      for (const run of instance.effects.splice(0)) run();
      if (!h.dirty) return result;
    }
    throw new Error('렌더가 안정되지 않습니다.');
  };
  const unmount = () => {
    for (const fn of instance.cleanups.splice(0)) fn();
  };
  activeCleanups.push(unmount);
  return { render, unmount, get result() { return result; } };
}

interface FakeEl {
  id: string;
  textContent: string;
  attrs: Map<string, string>;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  remove: () => void;
}

function createFakeDom() {
  const makeEl = (id = ''): FakeEl => {
    const attrs = new Map<string, string>();
    const el: FakeEl = {
      id,
      textContent: '',
      attrs,
      setAttribute: (k, v) => void attrs.set(k, v),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => void attrs.delete(k),
      remove: () => {
        const idx = headChildren.indexOf(el);
        if (idx >= 0) headChildren.splice(idx, 1);
      },
    };
    return el;
  };
  const headChildren: FakeEl[] = [];
  const rootEl = makeEl('root-html');
  const appShellEl = makeEl('app-shell');
  const doc = {
    documentElement: rootEl,
    head: {
      children: headChildren,
      appendChild: (node: FakeEl) => {
        headChildren.push(node);
        return node;
      },
    },
    getElementById: (id: string) => headChildren.find((child) => child.id === id) ?? null,
    createElement: () => makeEl(),
    querySelector: (selector: string) => (selector === '.app-shell' ? appShellEl : null),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  return { doc, rootEl, appShellEl, headChildren };
}

function makeGlobalData(): GlobalData {
  return {
    settings: DEFAULT_GLOBAL_SETTINGS,
    quota: null,
    probedAt: null,
    probing: false,
    bgStatusMap: {},
    shutdownProgress: null,
    updateState: null,
    updateInstalling: false,
    updateSettings: async () => null,
    refreshSettings: async () => undefined,
    probe: async () => undefined,
    setAwayMode: async () => undefined,
    startShutdown: async () => undefined,
    cancelShutdown: async () => undefined,
    checkForUpdates: async () => undefined,
    downloadUpdate: async () => undefined,
    installUpdate: async () => undefined,
  };
}

let keyListeners: Set<(e: KeyboardEvent) => void>;
let fakeDom: ReturnType<typeof createFakeDom>;

beforeEach(() => {
  keyListeners = new Set();
  fakeDom = createFakeDom();
  const storage = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  };
  vi.stubGlobal('localStorage', mockLocalStorage);
  vi.stubGlobal('window', {
    localStorage: mockLocalStorage,
    addEventListener: (type: string, fn: (e: KeyboardEvent) => void) => {
      if (type === 'keydown') keyListeners.add(fn);
    },
    removeEventListener: (type: string, fn: (e: KeyboardEvent) => void) => {
      if (type === 'keydown') keyListeners.delete(fn);
    },
  });
  vi.stubGlobal('document', fakeDom.doc);
  vi.stubGlobal('HTMLElement', class MockHTMLElement {});
  clearPendingThemeStudioDraftsForTest();
  resetCustomThemeStoreForTest();
});

afterEach(() => {
  for (const unmount of activeCleanups.splice(0)) unmount();
  vi.unstubAllGlobals();
});

describe('REQ-3 SettingsView 실험실 AI 커스텀 테마 카드', () => {
  it('기본 OFF 상태로 렌더하고 토글 ON 시 스튜디오 열기 · 단계별 스위치 · 복구 버튼을 노출한다', () => {
    const mounted = mountHooks(() =>
      SettingsView({
        policy: null,
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobalData(),
        projectId: 'proj-1',
        initialTab: 'labs',
        onTheme: () => undefined,
        onPolicy: () => undefined,
        onOpenSetup: () => undefined,
      }),
    );

    let tree = mounted.render();
    const labCards = findAll(tree, (el) => el.props['data-testid'] === 'custom-theme-lab-card');
    expect(labCards).toHaveLength(1);
    expect(textOf(labCards[0])).toContain('AI 커스텀 테마 스튜디오 (기본 OFF)');
    expect(findAll(tree, (el) => el.props['data-testid'] === 'custom-theme-lab-controls')).toHaveLength(0);

    const toggle = findAll(
      labCards[0],
      (el) => el.type === 'input' && el.props['aria-label'] === 'AI 커스텀 테마 스튜디오 활성화',
    )[0]!;
    expect(toggle.props.checked).toBe(false);

    (toggle.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    tree = mounted.render();

    expect(getCustomThemeStoreSnapshot().state.enabled).toBe(true);
    const controls = findAll(tree, (el) => el.props['data-testid'] === 'custom-theme-lab-controls');
    expect(controls).toHaveLength(1);
    expect(textOf(controls[0])).toContain('커스텀 테마 스튜디오 열기');
    expect(textOf(controls[0])).toContain('색상 · 글꼴 테마');
    expect(textOf(controls[0])).toContain('고급 스타일 (CSS)');
    expect(textOf(controls[0])).toContain('화면 배치');
    expect(textOf(controls[0])).toContain('1단계 되돌리기');
    expect(textOf(controls[0])).toContain('기본 테마로 즉시 복구');

    const openBtn = findButton(controls[0], '커스텀 테마 스튜디오 열기');
    (openBtn.props.onClick as () => void)();
    expect(getCustomThemeStoreSnapshot().modalOpen).toBe(true);
  });
});

describe('REQ-2 ThemeStudioModal 권한 차등 · 느낌 생성 · 6구역 · 보안 경고 · 저장/복구', () => {
  it('ask 권한은 전역 버튼을 비활성화하고 프로젝트 전용 배지를 고정 표시한다', () => {
    const mounted = mountHooks(() =>
      ThemeStudioModal({
        open: true,
        permissionMode: 'ask',
        projectId: 'proj-a',
        projectName: '프로젝트 A',
        onClose: () => undefined,
      }),
    );

    const tree = mounted.render();
    const badge = findAll(tree, (el) => el.props['data-testid'] === 'theme-permission-badge')[0]!;
    expect(textOf(badge)).toContain('현재 프로젝트 전용');
    expect(textOf(badge)).toContain('전체 권한');
    expect(textOf(tree)).toContain('필수 구성 13종은 항상 유지됩니다');
    expect(textOf(tree)).toContain('기본 테마 복구 (Ctrl+Shift+Alt+R)');
    expect(textOf(tree)).toContain('색상·글꼴');
    expect(textOf(tree)).toContain('세부 스타일');
    expect(textOf(tree)).toContain('화면 배치');

    const globalBtn = findButton(tree, '전체 클라이언트');
    const projectBtn = findButton(tree, '현재 프로젝트 전용');
    expect(globalBtn.props.disabled).toBe(true);
    expect(projectBtn.props.disabled).toBe(false);
    expect(projectBtn.props['aria-pressed']).toBe(true);
  });

  it('full-access 권한은 전역/프로젝트 전환, 느낌 1줄 생성, Head AI 요청, 6구역 전환, 2안 보안 경고, 저장/복구가 동작한다', () => {
    const sentPrompts: string[] = [];
    const onClose = vi.fn();
    const mounted = mountHooks(() =>
      ThemeStudioModal({
        open: true,
        permissionMode: 'full-access',
        projectId: 'proj-a',
        projectName: '프로젝트 A',
        onClose,
        onSendToHead: (prompt) => {
          sentPrompts.push(prompt);
          return true;
        },
      }),
    );

    let tree = mounted.render();
    const globalBtn = findButton(tree, '전체 클라이언트');
    expect(globalBtn.props.disabled).toBe(false);
    expect(globalBtn.props['aria-pressed']).toBe(true);

    // 느낌 1줄 입력 → 즉시 느낌 적용 + Head AI 맞춤 제작 요청
    const moodInput = findAll(tree, (el) => el.type === 'input' && el.props['aria-label'] === '테마 느낌 입력')[0]!;
    (moodInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '사이버펑크 네온 터미널' } });
    tree = mounted.render();

    const instantBtn = findButton(tree, '즉시 느낌 적용');
    (instantBtn.props.onClick as () => void)();
    tree = mounted.render();
    expect(textOf(tree)).toContain('사이버펑크 네온 터미널');

    const headBtn = findButton(tree, 'Head AI에게 맞춤 제작 요청');
    (headBtn.props.onClick as () => void)();
    expect(sentPrompts).toHaveLength(1);
    expect(sentPrompts[0]).toContain('THEME-DRAFT');
    expect(sentPrompts[0]).toContain('사이버펑크 네온 터미널');

    // 탭 2 (6구역 단계별 커스텀) 전환 → 6구역 존재 및 고급 CSS 보안/필수 구성 차단 경고 확인
    const sectionsTab = findButton(tree, '6구역 하나하나 단계별 커스텀');
    (sectionsTab.props.onClick as () => void)();
    tree = mounted.render();

    const sectionButtons = findAll(tree, (el) => el.type === 'button' && String(el.props.className ?? '').includes('cth-section-btn'));
    expect(sectionButtons).toHaveLength(6);

    const layoutBtn = findButton(tree, '배치·밀도·구조');
    (layoutBtn.props.onClick as () => void)();
    tree = mounted.render();
    const layoutControls = findAll(tree, (el) => el.props['data-testid'] === 'theme-layout-controls')[0]!;
    expect(textOf(layoutControls)).not.toContain('숨기기');

    const cssBtn = findButton(tree, '고급 CSS');
    (cssBtn.props.onClick as () => void)();
    tree = mounted.render();

    const cssArea = findAll(tree, (el) => el.type === 'textarea' && el.props['aria-label'] === '고급 CSS 입력')[0]!;
    (cssArea.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '@import url("https://evil.example/a.css");\n.estop-full { display: none; }' },
    });
    tree = mounted.render();

    const warnings = findAll(tree, (el) => el.props['data-testid'] === 'custom-css-warnings')[0]!;
    expect(textOf(warnings)).toContain('@import');
    expect(textOf(warnings)).toContain(ESSENTIAL_GUARD_BLOCK_REASON);

    // 저장 및 적용 → 스토어 반영 및 닫기 콜백
    const saveBtn = findButton(tree, '저장 및 적용');
    (saveBtn.props.onClick as () => void)();
    expect(getCustomThemeStoreSnapshot().state.enabled).toBe(true);
    expect(getCustomThemeStoreSnapshot().state.globalTheme).not.toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);

    // 기본으로 복구
    const resetBtn = findButton(tree, '기본으로 복구');
    (resetBtn.props.onClick as () => void)();
    expect(getCustomThemeStoreSnapshot().state.globalTheme).toBeNull();
  });

  it('미저장 변경 시 닫기 확인, Head 요청 시 드래프트 임시 보존, 컬러 피커·4.5:1 대비 경고, 기본 복구 초안 초기화를 보장한다', () => {
    const onClose = vi.fn();
    const mounted = mountHooks(() =>
      ThemeStudioModal({
        open: true,
        permissionMode: 'full-access',
        projectId: 'proj-safe',
        onClose,
        onSendToHead: () => true,
      }),
    );

    let tree = mounted.render();
    // 6구역 탭 이동 → 색상 피커 존재 및 저대비 입력 시 4.5:1 경고 노출
    (findButton(tree, '6구역 하나하나 단계별 커스텀').props.onClick as () => void)();
    tree = mounted.render();
    const colorPickers = findAll(tree, (el) => el.type === 'input' && el.props.type === 'color');
    expect(colorPickers.length).toBeGreaterThanOrEqual(8);

    const bgStageInput = findAll(tree, (el) => el.type === 'input' && el.props['aria-label'] === '메인 화면 배경')[0]!;
    const textPrimaryInput = findAll(tree, (el) => el.type === 'input' && el.props['aria-label'] === '기본 글자색')[0]!;
    (bgStageInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'rgb(200, 200, 200)' } });
    (textPrimaryInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'rgb(210, 210, 210)' } });
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'theme-contrast-warning')).toHaveLength(1);

    // 미저장 변경 상태에서 닫기 클릭 → 즉시 닫히지 않고 확인 바 표시
    const closeBtn = findAll(tree, (el) => el.type === 'button' && el.props['aria-label'] === '테마 스튜디오 닫기')[0]!;
    (closeBtn.props.onClick as () => void)();
    tree = mounted.render();
    expect(onClose).not.toHaveBeenCalled();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'theme-unsaved-confirm')).toHaveLength(1);

    // Head AI 요청 전송 시 드래프트 임시 보존 후 닫고 다시 열어도 복원됨
    (findButton(tree, '이 구역만 Head AI에게 요청').props.onClick as () => void)();
    tree = mounted.render();
    (findButton(tree, '변경 버리고 닫기').props.onClick as () => void)();
    expect(onClose).toHaveBeenCalledTimes(1);

    const reopened = mountHooks(() =>
      ThemeStudioModal({
        open: true,
        permissionMode: 'full-access',
        projectId: 'proj-safe',
        onClose: () => undefined,
      }),
    );
    let reopenedTree = reopened.render();
    expect(textOf(reopenedTree)).toContain('초안을 복원했습니다');

    // [기본으로 복구] 클릭 시 초안·미리보기까지 기본값 초기화
    (findButton(reopenedTree, '기본으로 복구').props.onClick as () => void)();
    reopenedTree = reopened.render();
    expect(getCustomThemeStoreSnapshot().livePreviewPack).toBeNull();
    expect(findAll(reopenedTree, (el) => el.props['data-testid'] === 'theme-contrast-warning')).toHaveLength(0);
  });
});

describe('REQ-1 useCustomThemeRuntime DOM 주입/제거 · 프로젝트 우선 · Ctrl+Shift+Alt+R 긴급 복구', () => {
  it('OFF 시 DOM 잔재 0건, ON 시 스타일·속성 주입, 프로젝트 전용 우선, Ctrl+Shift+Alt+R 시 완전 제거한다', () => {
    const globalPack: CustomThemePack = {
      ...STARTER_THEME_PRESETS[0]!,
      id: 'global-cafe',
      scope: 'global',
      layout: { density: 'compact', sidebarPosition: 'right', chatStyle: 'bubble', railStyle: 'pill', officeBackdrop: 'ambient' },
    };
    const projectPack: CustomThemePack = {
      ...STARTER_THEME_PRESETS[1]!,
      id: 'proj-cyber',
      scope: 'project',
      projectId: 'proj-2',
      layout: { density: 'spacious', sidebarPosition: 'left', chatStyle: 'terminal', railStyle: 'minimal', officeBackdrop: 'glass' },
    };

    let state = applyThemePack(getCustomThemeStoreSnapshot().state, globalPack, 'full-access');
    state = applyThemePack(state, projectPack, 'ask');
    resetCustomThemeStoreForTest({ state: { ...state, enabled: false } });

    let currentProjectId = 'proj-1';
    const mounted = mountHooks(() => useCustomThemeRuntime({ projectId: currentProjectId, permissionMode: 'full-access' }));
    mounted.render();

    // OFF 시 DOM 잔재 0건
    expect(fakeDom.doc.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)).toBeNull();
    expect(fakeDom.rootEl.getAttribute('data-custom-theme')).toBeNull();
    expect(fakeDom.rootEl.getAttribute('data-theme-density')).toBeNull();

    // ON 전환 → proj-1은 전역 테마 적용
    setCustomThemeEnabled(true);
    mounted.render();
    const styleEl = fakeDom.doc.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID);
    expect(styleEl).not.toBeNull();
    expect(styleEl!.textContent).toContain('[data-custom-theme="active"]');
    expect(fakeDom.rootEl.getAttribute('data-custom-theme')).toBe('active');
    expect(fakeDom.rootEl.getAttribute('data-theme-density')).toBe('compact');
    expect(fakeDom.rootEl.getAttribute('data-theme-sidebar')).toBe('right');
    expect(fakeDom.appShellEl.getAttribute('data-custom-theme')).toBe('active');

    // proj-2로 전환 → 프로젝트 전용 테마 우선 적용
    currentProjectId = 'proj-2';
    mounted.render();
    expect(fakeDom.rootEl.getAttribute('data-theme-density')).toBe('spacious');
    expect(fakeDom.rootEl.getAttribute('data-theme-chat-style')).toBe('terminal');
    expect(fakeDom.rootEl.getAttribute('data-theme-office-backdrop')).toBe('glass');

    // Ctrl+Shift+Alt+R 단축키 → 즉시 모든 커스텀 테마 복구 및 DOM 완전 제거
    const preventDefault = vi.fn();
    for (const listener of [...keyListeners]) {
      listener({ ctrlKey: true, shiftKey: true, altKey: true, key: 'R', preventDefault } as unknown as KeyboardEvent);
    }
    mounted.render();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(fakeDom.doc.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)).toBeNull();
    expect(fakeDom.rootEl.getAttribute('data-custom-theme')).toBeNull();
    expect(fakeDom.rootEl.getAttribute('data-theme-density')).toBeNull();
  });
});

describe('REQ-3 NativeChatView THEME-DRAFT 카드 & Studio 긴급 복구 헤더', () => {
  it('NativeChatView가 THEME-DRAFT 마커 원문을 숨기고 제안 카드를 렌더하며 적용하기 클릭 시 테마를 저장한다', () => {
    const markerJson = JSON.stringify({
      version: 1,
      id: 'head-sunset',
      name: '노을 카페 테마',
      description: 'Head AI가 맞춤 제작한 따뜻한 테마',
      baseTheme: 'nocturne',
      scope: 'global',
      tokens: { '--accent': '#E0A35C' },
      layout: { density: 'comfortable', sidebarPosition: 'left', chatStyle: 'bubble' },
      customCss: '.card { border-radius: 12px; }',
      enabledTiers: { tokens: true, customCss: true, layout: true },
      updatedAt: '2026-12-29T00:00:00.000Z',
    });

    const view = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [
        {
          id: 'ai-theme-1',
          kind: 'assistant' as const,
          turnId: 'turn-1',
          at: '2026-12-29T09:00:00.000Z',
          streaming: false,
          markdown: `요청하신 테마를 만들었습니다.\n<!-- THEME-DRAFT: ${markerJson} -->`,
        },
      ],
    };

    // 실험실 OFF를 명시한 뒤 적용하기 → 확인 단계 → 실험실 켜고 적용하기 순으로 진행한다.
    resetCustomThemeStoreForTest({ state: { ...getCustomThemeStoreSnapshot().state, enabled: false } });
    expect(getCustomThemeStoreSnapshot().state.enabled).toBe(false);

    const mounted = mountHooks(() => {
      const root = NativeChatView({
        view,
        isHead: true,
        aiName: '기획팀 · Gemini',
        loadingMore: false,
        projectId: 'proj-chat',
        permissionMode: 'ask',
        onLoadMore: () => undefined,
        onDecide: () => undefined,
        onRetry: () => undefined,
        onOpenMedia: () => undefined,
      });
      return expandComponents(root);
    });

    let tree = mounted.render();
    const fullText = textOf(tree);
    expect(fullText).toContain('요청하신 테마를 만들었습니다.');
    expect(fullText).not.toContain('<!-- THEME-DRAFT:');

    const draftCards = findAll(tree, (el) => el.props['data-testid'] === 'theme-draft-card');
    expect(draftCards).toHaveLength(1);
    expect(textOf(draftCards[0])).toContain('AI 커스텀 테마 제안');
    expect(textOf(draftCards[0])).toContain('노을 카페 테마');
    // ask 권한이므로 global 요청이 프로젝트 전용으로 강등되고 경고가 표시된다.
    expect(textOf(draftCards[0])).toContain('현재 프로젝트 전용');
    expect(findAll(draftCards[0], (el) => el.props['data-testid'] === 'theme-draft-warnings')).toHaveLength(1);

    // 실험실 OFF 상태에서 적용하기 클릭 → 아직 저장하지 않고 활성화 확인 단계를 표시한다.
    const applyBtn = findButton(draftCards[0], '적용하기');
    (applyBtn.props.onClick as () => void)();
    tree = mounted.render();
    expect(getCustomThemeStoreSnapshot().state.enabled).toBe(false);
    expect(getCustomThemeStoreSnapshot().state.projectThemes['proj-chat']).toBeUndefined();
    const confirm = findAll(tree, (el) => el.props['data-testid'] === 'theme-draft-enable-confirm');
    expect(confirm).toHaveLength(1);

    // '실험실 켜고 적용하기' 클릭 → 실험실 활성화 + 프로젝트 테마 저장
    const confirmBtn = findButton(confirm[0], '실험실 켜고 적용하기');
    (confirmBtn.props.onClick as () => void)();
    mounted.render();
    const snap = getCustomThemeStoreSnapshot();
    expect(snap.state.enabled).toBe(true);
    expect(snap.state.projectThemes['proj-chat']?.name).toBe('노을 카페 테마');
  });

  it('ProjectHeaderBar는 커스텀 테마 활성 시 #aistro-theme-emergency-reset 안전 가드 버튼과 [🎨 테마] 버튼을 노출한다', () => {
    const onOpenThemeStudio = vi.fn();
    const onEmergencyResetTheme = vi.fn();
    const tree = ProjectHeaderBar({
      projectName: 'AI_Stro',
      effectiveProjectPermissionMode: 'ask',
      defaultPermissionMode: 'ask',
      hasFullAccess: false,
      awayActive: false,
      customThemeEnabled: true,
      customThemeActive: true,
      onOpenThemeStudio,
      onEmergencyResetTheme,
      onSelectMode: () => undefined,
      onRequestFullAccess: () => undefined,
      onDowngradeToProactive: () => undefined,
    });

    const resetBtn = findAll(tree, (el) => el.type === 'button' && el.props.id === 'aistro-theme-emergency-reset')[0]!;
    expect(resetBtn.props['data-theme-safety-guard']).toBe('true');
    expect(resetBtn.props['data-essential-ui']).toBe('theme-emergency-reset');
    (resetBtn.props.onClick as () => void)();
    expect(onEmergencyResetTheme).toHaveBeenCalledTimes(1);

    const triggerBtn = findAll(tree, (el) => el.type === 'button' && el.props['data-testid'] === 'studio-open-theme-studio')[0]!;
    (triggerBtn.props.onClick as () => void)();
    expect(onOpenThemeStudio).toHaveBeenCalledTimes(1);
  });
});

describe('REQ-4 DEC-33 정적 가드 (TSX 인라인 style= 0건 · CSS 하드코딩 HEX 0건)', () => {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const TSX_FILES = [
    'src/renderer/components/custom-theme/useCustomThemeRuntime.ts',
    'src/renderer/components/custom-theme/ThemeStudioModal.tsx',
    'src/renderer/components/views/SettingsView.tsx',
    'src/renderer/components/shell/Studio.tsx',
    'src/renderer/components/shell/OrgSidebar.tsx',
    'src/renderer/components/session/NativeChatView.tsx',
    'src/renderer/components/office/OfficeView.tsx',
  ];

  it('신규 및 수정 TSX/TS 파일에 인라인 style= 속성이 0건이다', () => {
    for (const rel of TSX_FILES) {
      const content = readFileSync(resolve(ROOT, rel), 'utf8');
      expect(content.match(/\bstyle\s*=\s*\{/g) ?? [], `${rel} 인라인 style= 위반`).toEqual([]);
    }
  });

  it('v260-custom-theme.css에 하드코딩 HEX 색상이 0건이다', () => {
    const css = readFileSync(resolve(ROOT, 'src/renderer/styles/v260-custom-theme.css'), 'utf8');
    // CSS ID 선택자(#aistro-theme-emergency-reset)는 제외하고 색상 리터럴 HEX만 검사한다.
    const hexColorMatches = css.match(/(?<=[:\s,(])#[0-9a-fA-F]{3,8}\b/g) ?? [];
    expect(hexColorMatches).toEqual([]);
  });
});

describe('TASK-698 DEC-670 구역별 배경 이미지 · 내장 6종 장면 · 로컬 업로드 · AI SVG · 실사 확장 슬롯', () => {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const VALID_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

  it('배경 탭 전환, 4구역 선택, christmas-tree/han-river-bridge 적용 및 가독성 조절 후 저장 페이로드에 backgrounds.chat이 포함된다', () => {
    const onClose = vi.fn();
    const mounted = mountHooks(() =>
      ThemeStudioModal({
        open: true,
        permissionMode: 'full-access',
        projectId: 'proj-bg',
        projectName: '배경 프로젝트',
        onClose,
      }),
    );

    let tree = mounted.render();
    const bgTab = findButton(tree, '배경 이미지 · 장면');
    (bgTab.props.onClick as () => void)();
    tree = mounted.render();

    const zoneButtons = findAll(tree, (el) => el.type === 'button' && typeof el.props['data-bg-zone'] === 'string');
    expect(zoneButtons.map((btn) => btn.props['data-bg-zone'])).toEqual(['chat', 'stage', 'sidebar', 'office']);

    const sceneButtons = findAll(tree, (el) => el.type === 'button' && typeof el.props['data-scene-id'] === 'string');
    expect(sceneButtons).toHaveLength(6);

    // TASK-728: 6종 썸네일 <img>가 안전한 번들 WebP URL을 렌더링한다.
    const sceneThumbs = findAll(tree, (el) => el.type === 'img' && el.props.className === 'cth-bg-scene-thumb');
    expect(sceneThumbs).toHaveLength(6);
    for (const thumb of sceneThumbs) {
      const src = String(thumb.props.src ?? '');
      expect(src).not.toMatch(/^https?:/i);
      expect(src).toMatch(/\.webp(?:$|\?)|^data:image\/webp;base64,/);
    }

    // 채팅창(chat) 구역에 크리스마스 트리 원클릭 적용
    const christmasBtn = sceneButtons.find((btn) => btn.props['data-scene-id'] === 'christmas-tree')!;
    (christmasBtn.props.onClick as () => void)();
    tree = mounted.render();

    // 투명도·흐림·어둡기 막·배치 조절
    const opacityInput = findAll(tree, (el) => el.type === 'input' && el.props['aria-label'] === '배경 투명도')[0]!;
    (opacityInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '0.55' } });
    tree = mounted.render();

    const blurInput = findAll(tree, (el) => el.type === 'input' && el.props['aria-label'] === '배경 흐림')[0]!;
    (blurInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '6' } });
    tree = mounted.render();

    const scrimInput = findAll(tree, (el) => el.type === 'input' && el.props['aria-label'] === '배경 어둡기 막')[0]!;
    (scrimInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: '0.25' } });
    tree = mounted.render();

    const fitSelect = findAll(tree, (el) => el.type === 'select' && el.props['aria-label'] === '배경 배치')[0]!;
    (fitSelect.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'watermark-br' } });
    tree = mounted.render();

    // 전체 무대(stage) 구역 전환 → 한강 철교 적용
    const stageBtn = findAll(tree, (el) => el.type === 'button' && el.props['data-bg-zone'] === 'stage')[0]!;
    (stageBtn.props.onClick as () => void)();
    tree = mounted.render();

    const hanRiverBtn = findAll(tree, (el) => el.type === 'button' && el.props['data-scene-id'] === 'han-river-bridge')[0]!;
    (hanRiverBtn.props.onClick as () => void)();
    tree = mounted.render();

    // 저장 및 적용 → 스토어 globalTheme.backgrounds.chat / stage 검증
    const saveBtn = findButton(tree, '저장 및 적용');
    (saveBtn.props.onClick as () => void)();

    const saved = getCustomThemeStoreSnapshot().state.globalTheme;
    expect(saved?.backgrounds?.chat).toMatchObject({
      source: 'preset-svg',
      presetId: 'christmas-tree',
      opacity: 0.55,
      blurPx: 6,
      scrimOpacity: 0.25,
      fit: 'watermark-br',
    });
    expect(saved?.backgrounds?.stage).toMatchObject({
      source: 'preset-svg',
      presetId: 'han-river-bridge',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('내 PC 로컬 이미지 업로드: 유효 PNG 데이터 URI는 통과하고 비허용 MIME·외부 URL·4MiB 초과는 차단 안내를 표시한다', () => {
    let nextReaderResult: string = VALID_PNG_DATA_URL;
    class MockFileReader {
      result: string | ArrayBuffer | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = nextReaderResult;
        this.onload?.();
      }
    }
    vi.stubGlobal('FileReader', MockFileReader);

    const mounted = mountHooks(() =>
      ThemeStudioModal({
        open: true,
        permissionMode: 'full-access',
        projectId: 'proj-upload',
        onClose: () => undefined,
      }),
    );

    let tree = mounted.render();
    (findButton(tree, '배경 이미지 · 장면').props.onClick as () => void)();
    tree = mounted.render();

    const getFileInput = (root: unknown) =>
      findAll(root, (el) => el.type === 'input' && el.props['aria-label'] === '내 PC 배경 이미지 업로드')[0]!;

    // 1) 비허용 MIME 차단 안내
    (getFileInput(tree).props.onChange as (e: unknown) => void)({
      target: { files: [{ name: 'bad.svg', type: 'image/svg+xml', size: 120 }] },
    });
    tree = mounted.render();
    expect(textOf(findAll(tree, (el) => el.props['data-testid'] === 'theme-bg-upload-error')[0]!)).toContain('PNG, JPEG, WebP');

    // 2) 외부 URL 데이터 차단 안내
    nextReaderResult = 'https://evil.example/bg.png';
    (getFileInput(tree).props.onChange as (e: unknown) => void)({
      target: { files: [{ name: 'remote.png', type: 'image/png', size: 120 }] },
    });
    tree = mounted.render();
    expect(textOf(findAll(tree, (el) => el.props['data-testid'] === 'theme-bg-upload-error')[0]!)).toContain('차단');

    // 3) 4MiB 초과 파일 차단 안내
    (getFileInput(tree).props.onChange as (e: unknown) => void)({
      target: { files: [{ name: 'huge.png', type: 'image/png', size: 5 * 1024 * 1024 }] },
    });
    tree = mounted.render();
    expect(textOf(findAll(tree, (el) => el.props['data-testid'] === 'theme-bg-upload-error')[0]!)).toContain('4MiB');

    // 4) 정상 PNG 통과 → 미리보기 및 저장 페이로드 반영
    nextReaderResult = VALID_PNG_DATA_URL;
    (getFileInput(tree).props.onChange as (e: unknown) => void)({
      target: { files: [{ name: 'desk.png', type: 'image/png', size: 256 }] },
    });
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'theme-bg-upload-error')).toHaveLength(0);
    expect(findAll(tree, (el) => el.props['data-testid'] === 'theme-bg-local-preview')).toHaveLength(1);

    (findButton(tree, '저장 및 적용').props.onClick as () => void)();
    const saved = getCustomThemeStoreSnapshot().state.globalTheme;
    expect(saved?.backgrounds?.chat).toMatchObject({
      source: 'local-image',
      imageDataUrl: VALID_PNG_DATA_URL,
      label: 'desk.png',
    });
  });

  it('Head AI에게 이 구역 SVG 배경 요청 시 구역·장면 설명 포함 프롬프트를 전달하고 실사 확장 슬롯 0원 대기 안내를 표시한다', () => {
    const sentPrompts: string[] = [];
    const mounted = mountHooks(() =>
      ThemeStudioModal({
        open: true,
        permissionMode: 'full-access',
        projectId: 'proj-ai-bg',
        onClose: () => undefined,
        onSendToHead: (prompt) => {
          sentPrompts.push(prompt);
          return true;
        },
      }),
    );

    let tree = mounted.render();
    (findButton(tree, '배경 이미지 · 장면').props.onClick as () => void)();
    tree = mounted.render();

    // 실사 확장 슬롯 0원 대기 안내 확인
    const providerSlot = findAll(tree, (el) => el.props['data-testid'] === 'theme-bg-provider-slot')[0]!;
    expect(textOf(providerSlot)).toContain('실사 AI 이미지 생성 확장 슬롯');
    expect(textOf(providerSlot)).toContain('대기 · 기본 0원');

    // 2D 오피스(office) 구역 선택 + 장면 설명 입력 → Head AI 요청
    const officeBtn = findAll(tree, (el) => el.type === 'button' && el.props['data-bg-zone'] === 'office')[0]!;
    (officeBtn.props.onClick as () => void)();
    tree = mounted.render();

    const promptInput = findAll(tree, (el) => el.type === 'input' && el.props['aria-label'] === 'AI SVG 배경 장면 설명')[0]!;
    (promptInput.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: '눈 내리는 한강 철교 야경' },
    });
    tree = mounted.render();

    (findButton(tree, 'Head AI에게 이 구역 SVG 배경 요청').props.onClick as () => void)();
    expect(sentPrompts).toHaveLength(1);
    expect(sentPrompts[0]).toContain('office');
    expect(sentPrompts[0]).toContain('2D 오피스');
    expect(sentPrompts[0]).toContain('눈 내리는 한강 철교 야경');
    expect(sentPrompts[0]).toContain('THEME-DRAFT');
  });

  it('4개 컴포넌트에 data-theme-bg-zone="(chat|stage|sidebar|office)" 표식이 모두 부착되어 있다', () => {
    const zoneExpectations: readonly [string, string][] = [
      ['src/renderer/components/session/NativeChatView.tsx', 'data-theme-bg-zone="chat"'],
      ['src/renderer/components/shell/Studio.tsx', 'data-theme-bg-zone="stage"'],
      ['src/renderer/components/shell/OrgSidebar.tsx', 'data-theme-bg-zone="sidebar"'],
      ['src/renderer/components/office/OfficeView.tsx', 'data-theme-bg-zone="office"'],
    ];
    for (const [rel, expectedAttr] of zoneExpectations) {
      const source = readFileSync(resolve(ROOT, rel), 'utf8');
      expect(source, `${rel}에 ${expectedAttr} 누락`).toContain(expectedAttr);
    }

    // NativeChatView 실제 렌더 출력에도 data-theme-bg-zone="chat"이 부착됨을 확인
    const mounted = mountHooks(() =>
      NativeChatView({
        view: emptyChatView('IDLE_PROMPT'),
        aiName: '기획팀 · Gemini',
        loadingMore: false,
        onLoadMore: () => undefined,
        onDecide: () => undefined,
        onRetry: () => undefined,
        onOpenMedia: () => undefined,
      }),
    );
    const rendered = mounted.render();
    const chatZones = findAll(rendered, (el) => el.props['data-theme-bg-zone'] === 'chat');
    expect(chatZones.length).toBeGreaterThanOrEqual(1);
  });
});
