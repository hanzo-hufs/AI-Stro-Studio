/**
 * TASK-745 (`DEC-690` 묶음 D-1 + E-1 + F-1 · `DEC-689`) 렌더러 보안·안정성·AI 사용량 표시 설정 회귀 TDD.
 * - REQ-1: 커스텀 테마 CSS/SVG 새니타이저 강화(광역 선택자·클릭재킹·image-set·src·SVG <use>) + THEME-DRAFT Head/실험실 가드
 * - REQ-2: 구역별 ZoneErrorBoundary · 오피스/스토리지 500건 LRU 가드 · useStudio 세대/pendingEvents 상한 · DEC-689 프로젝트별 AI 사용량 표시 설정
 * - REQ-3: DEC-33 인라인 style= 0건 정적 위생 검사
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, CliQuotaPayload, PersonalPlansConfig, ProjectSummary } from '../contracts/ipc-channels';
import type { NormalizedChatEvent } from '../contracts/protocol-engine';
import type { PreviewPayload } from '../contracts/preview-viewer';
import type { GlobalData } from '../src/renderer/data/useGlobal';
import {
  buildSafetyGuardCss,
  ESSENTIAL_GUARD_BLOCK_REASON,
  sanitizeCustomCss,
  sanitizeInlineSvg,
} from '../src/renderer/logic/custom-theme';
import { emptyChatView } from '../src/renderer/logic/chat-stream';
import {
  DEFAULT_QUOTA_DISPLAY_MODE,
  getProjectQuotaDisplayMode,
  QUOTA_DISPLAY_PREF_STORAGE_KEY,
  resetQuotaDisplayPrefForTest,
  resolveVisibleQuotaAis,
  setProjectQuotaDisplayMode,
} from '../src/renderer/logic/quota-display-pref';
import { DEFAULT_GLOBAL_SETTINGS } from '../src/renderer/logic/settings';
import type { QuotaSnapshots } from '../src/renderer/logic/quota';
import { ZoneErrorBoundary, summarizeZoneError } from '../src/renderer/components/common/ZoneErrorBoundary';
import {
  DocxReaderView,
  isSafeSanitizedSvg,
  SpreadsheetTableView,
} from '../src/renderer/components/preview/RichFileViewers';
import {
  createBuiltinRegistry,
  hasUnsafeSvgExpansion,
  sanitizeDocxBlocks,
  sanitizeOfficeSheets,
} from '../src/renderer/components/preview/viewers';
import { fileSource } from '../src/renderer/preview/registry';
import {
  bufferPendingEvents,
  MAX_PENDING_EVENT_SESSIONS,
  PENDING_EVENTS_TTL_MS,
  prunePendingEvents,
  takePendingEvents,
  type PendingEventBucket,
} from '../src/renderer/data/useStudio';
import {
  parseBoundedStringKeySet,
  recordBoundedStringKey,
  serializeBoundedStringKeySet,
  STUDIO_STORAGE_KEY_LRU_LIMIT,
} from '../src/renderer/components/shell/Studio';
import {
  getCustomThemeStoreSnapshot,
  resetCustomThemeStoreForTest,
  setCustomThemeEnabled,
} from '../src/renderer/components/custom-theme/useCustomThemeRuntime';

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
  viewerRendered: null as ReactNode,
}));

vi.mock('react-dom/client', () => ({
  createRoot: () => ({
    render: (node: ReactNode) => {
      h.viewerRendered = node;
    },
    unmount: () => undefined,
  }),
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
    useId: pick('useId', (() => 'v262-sec-id') as never),
    useContext: pick('useContext', ((context: { _currentValue: unknown }) => (
      h.contexts.has(context) ? h.contexts.get(context) : context._currentValue
    )) as never),
  };
});

const { NativeChatView } = await import('../src/renderer/components/session/NativeChatView');
const { OrgSidebar } = await import('../src/renderer/components/shell/OrgSidebar');
const { SettingsView } = await import('../src/renderer/components/views/SettingsView');
const { useStudio } = await import('../src/renderer/data/useStudio');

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

function createWindowStub() {
  const storage = new Map<string, string>();
  const eventMap = new Map<string, Set<(event: unknown) => void>>();
  const mockLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  };
  const mockWindow = {
    localStorage: mockLocalStorage,
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const set = eventMap.get(type) ?? new Set();
      set.add(fn);
      eventMap.set(type, set);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      eventMap.get(type)?.delete(fn);
    },
    dispatchEvent: (event: { type: string }) => {
      for (const fn of [...(eventMap.get(event.type) ?? [])]) fn(event);
      return true;
    },
    setTimeout,
    clearTimeout,
  };
  return { storage, mockLocalStorage, mockWindow };
}

const PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'pro',
  deepseek: 'pay-as-you-go',
  grok: 'pro',
};

function makeProject(id: string, clis: readonly ('claude' | 'codex' | 'agy' | 'copilot' | 'deepseek' | 'grok')[]): ProjectSummary {
  return {
    id,
    name: `Proj-${id}`,
    initials: id.slice(0, 2).toUpperCase(),
    dirPath: `C:\\Dev\\${id}`,
    kitVersion: 'v2.6',
    orgPreset: 'B',
    plans: PLANS,
    roles: clis.map((cli, idx) => ({
      rank: idx === 0 ? 'Head' : 'Body',
      dept: idx === 0 ? '지휘실' : `팀-${idx}`,
      cli,
      model: 'default',
      effort: 'high',
    })),
    hasHub: true,
    hasGit: true,
    lastOpenedAt: '2026-12-31T00:00:00.000Z',
  };
}

function makeQuotaSnapshot(cli: CliQuotaPayload['cli'], remainingPct = 80): CliQuotaPayload {
  return {
    cli,
    detectedAt: '2026-12-31T00:00:00.000Z',
    installed: true,
    loggedIn: true,
    detectedPlan: 'pro',
    rawPlanLabel: null,
    fiveHour: { windowLabel: '5h', usedPct: 100 - remainingPct, remainingPct, resetsAt: null },
    weekly: null,
    condition: 'fresh',
    source: 'cli-live',
    error: null,
  };
}

function makeGlobalData(quota: QuotaSnapshots | null = null): GlobalData {
  return {
    settings: DEFAULT_GLOBAL_SETTINGS,
    quota,
    probedAt: '2026-12-31T00:00:00.000Z',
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

const enc = new TextEncoder();

beforeEach(() => {
  const { mockLocalStorage, mockWindow } = createWindowStub();
  vi.stubGlobal('localStorage', mockLocalStorage);
  vi.stubGlobal('window', mockWindow);
  vi.stubGlobal('document', {
    createElement: () => ({ className: '', remove: () => undefined }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    visibilityState: 'visible',
  });
  h.contexts.clear();
  h.viewerRendered = null;
  resetCustomThemeStoreForTest();
  resetQuotaDisplayPrefForTest();
});

afterEach(() => {
  for (const unmount of activeCleanups.splice(0)) unmount();
  vi.unstubAllGlobals();
});

/* ───────────────────────── REQ-1: 커스텀 테마 CSS/SVG 가드 & THEME-DRAFT ───────────────────────── */

describe('REQ-1: 커스텀 테마 CSS 새니타이저(광역 선택자 · 클릭재킹 · image-set · src · 중첩 따옴표)', () => {
  it('광역 선택자(:is(*), :where(*), 광역 :not(...), [class], 태그 단독)로 숨김·무력화 시도를 모두 차단한다', () => {
    const attacks = [
      ':is(*) { display: none !important; }',
      ':where(*) { visibility: hidden; }',
      ':not(.nonexistent-class) { display: none !important; }',
      '[class] { display: none; }',
      '[data-role="any"] { opacity: 0; }',
      'div { display: none; }',
      'button { opacity: 0.1; }',
      'html { display: none; }',
      'body { pointer-events: none; }',
      ':is(.safe, div) { display: none; }',
    ];
    for (const css of attacks) {
      const result = sanitizeCustomCss(css);
      expect(result.css, `차단 실패: ${css}`).toBe('');
      expect(result.blockedReasons).toContain(ESSENTIAL_GUARD_BLOCK_REASON);
    }
  });

  it('필수 UI(E-STOP·긴급 복구·승인 버튼/모달)에 대한 클릭재킹 속성(position/inset/transform/filter/clip-path/z-index/opacity<0.2)을 차단한다', () => {
    const attacks = [
      '.estop-btn { position: fixed; inset: 0; }',
      '#aistro-theme-emergency-reset { transform: translateX(9999px); }',
      '.approval-card button { filter: opacity(0); }',
      '.approval-card { clip-path: inset(40%); }',
      '.modal { z-index: 99999; }',
      '.approval-card { opacity: 0.19; }',
      '.approval-card { opacity: 15%; }',
      '[data-essential-ui="estop"] { inset-block: 0; }',
    ];
    for (const css of attacks) {
      const result = sanitizeCustomCss(css);
      expect(result.css, `클릭재킹 차단 실패: ${css}`).toBe('');
      expect(result.blockedReasons).toContain(ESSENTIAL_GUARD_BLOCK_REASON);
    }
  });

  it('image-set(), -webkit-image-set(), src() 패턴을 차단한다', () => {
    const attacks = [
      '.card { background-image: image-set("https://evil.example/a.png" 1x); }',
      '.card { background-image: -webkit-image-set("https://evil.example/a.png" 1x); }',
      '.card { background-image: src("https://evil.example/a.png"); }',
    ];
    for (const css of attacks) {
      const result = sanitizeCustomCss(css);
      expect(result.css).toBe('');
      expect(result.blockedReasons.length).toBeGreaterThan(0);
    }
  });

  it('flattenNestedRules가 문자열 따옴표 내부 `}`를 구분해 중첩 규칙 숨김 우회를 차단한다', () => {
    const nested = '.estop { & .estop-btn { content: "}"; display: none !important; } }';
    const result = sanitizeCustomCss(nested);
    expect(result.css).toBe('');
    expect(result.blockedReasons).toContain(ESSENTIAL_GUARD_BLOCK_REASON);
  });

  it('안전한 스코프 클래스 규칙(.card, .stage backdrop-filter, .card:not(.empty), opacity>=0.2)은 보존한다', () => {
    const safe = [
      '[data-custom-theme="active"] .card { border-radius: 12px; opacity: 0.85; }',
      '[data-custom-theme="active"] .stage { backdrop-filter: blur(18px); }',
      '.card:not(.empty) { border-color: #E0A35C; }',
      '.approval-card { opacity: 0.2; }',
    ].join('\n');
    const result = sanitizeCustomCss(safe);
    expect(result.blockedReasons).toEqual([]);
    expect(result.css).toContain('backdrop-filter: blur(18px)');
    expect(result.css).toContain('.card:not(.empty)');
  });

  it('buildSafetyGuardCss()에 display: revert, filter: none, clip-path: none !important 보강이 포함된다', () => {
    const guard = buildSafetyGuardCss();
    expect(guard).toContain('display: revert !important;');
    expect(guard).toContain('filter: none !important;');
    expect(guard).toContain('clip-path: none !important;');
    expect(guard).toContain('visibility: visible !important;');
    expect(guard).toContain('opacity: 1 !important;');
    expect(guard).toContain('pointer-events: auto !important;');
  });
});

describe('REQ-1: SVG <use> 지수 확장 폭탄 차단 (backgrounds.ts · viewers.tsx · RichFileViewers.tsx)', () => {
  const BILLION_LAUGHS_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
    '<defs><g id="a"><circle r="10"/></g><g id="b"><use href="#a"/><use href="#a"/></g></defs>' +
    '<use xlink:href="#b"/></svg>';

  it('sanitizeInlineSvg와 isSafeSanitizedSvg는 <use> 태그가 포함된 SVG를 차단한다', () => {
    const bgRes = sanitizeInlineSvg(BILLION_LAUGHS_SVG);
    expect(bgRes.svg).toBe('');
    expect(bgRes.warnings.length).toBeGreaterThan(0);
    expect(isSafeSanitizedSvg(BILLION_LAUGHS_SVG)).toBe(false);
    expect(hasUnsafeSvgExpansion(BILLION_LAUGHS_SVG)).toBe(true);
    expect(hasUnsafeSvgExpansion('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>')).toBe(false);
  });

  it('SvgImageViewer는 중첩 <use> SVG를 차단해 <img>를 렌더링하지 않고, 정상 SVG는 <img>로 렌더링한다', () => {
    const source = fileSource('bomb.svg', 512, null)!;
    const viewer = createBuiltinRegistry().resolve(source)!;
    const host = { appendChild: () => undefined } as unknown as HTMLElement;

    const bombPayload: PreviewPayload = { type: 'bytes', data: enc.encode(BILLION_LAUGHS_SVG), mime: 'image/svg+xml' };
    viewer.mount(host, bombPayload, { theme: 'nocturne' });
    const bombHtml = renderToStaticMarkup(h.viewerRendered);
    expect(bombHtml).not.toContain('<img');
    expect(bombHtml).toContain('보안상');

    const safeSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    viewer.mount(host, { type: 'bytes', data: enc.encode(safeSvg), mime: 'image/svg+xml' }, { theme: 'nocturne' });
    const safeHtml = renderToStaticMarkup(h.viewerRendered);
    expect(safeHtml).toContain('<img');
    expect(safeHtml).toContain('data:image/svg+xml;base64,');
  });
});

describe('REQ-1: NativeChatView THEME-DRAFT Head 완료 턴 한정 및 실험실 OFF 자동 활성화 차단', () => {
  const THEME_MARKER = JSON.stringify({
    version: 1,
    id: 'head-theme-guard',
    name: '보안 검증 테마',
    baseTheme: 'nocturne',
    scope: 'project',
    tokens: { '--accent': '#E0A35C' },
    layout: {},
    customCss: '.card { border-radius: 10px; }',
    enabledTiers: { tokens: true, customCss: true, layout: true },
    updatedAt: '2026-12-31T00:00:00.000Z',
  });

  function renderChatWithMarker(opts: { readonly isHead?: boolean; readonly roleRank?: 'Head' | 'Body'; readonly streaming?: boolean }) {
    const view = {
      ...emptyChatView('IDLE_PROMPT'),
      items: [
        {
          id: 'ai-1',
          kind: 'assistant' as const,
          turnId: 'turn-1',
          at: '2026-12-31T00:00:00.000Z',
          streaming: opts.streaming ?? false,
          markdown: `테마 초안입니다.\n<!-- THEME-DRAFT: ${THEME_MARKER} -->`,
        },
      ],
    };
    return mountHooks(() =>
      expandComponents(
        NativeChatView({
          view,
          aiName: opts.isHead ? '지휘실 · Gemini' : '개발팀 · Codex',
          isHead: opts.isHead,
          roleRank: opts.roleRank,
          loadingMore: false,
          projectId: 'proj-sec',
          permissionMode: 'ask',
          onLoadMore: () => undefined,
          onDecide: () => undefined,
          onRetry: () => undefined,
          onOpenMedia: () => undefined,
        }),
      ),
    );
  }

  it('Body 세션과 스트리밍 중인 Head 세션에서는 THEME-DRAFT 카드를 렌더링하지 않는다', () => {
    const bodyTree = renderChatWithMarker({ isHead: false, roleRank: 'Body', streaming: false }).render();
    expect(findAll(bodyTree, (el) => el.props['data-testid'] === 'theme-draft-card')).toHaveLength(0);

    const streamingHeadTree = renderChatWithMarker({ isHead: true, roleRank: 'Head', streaming: true }).render();
    expect(findAll(streamingHeadTree, (el) => el.props['data-testid'] === 'theme-draft-card')).toHaveLength(0);
  });

  it('완료된 Head 세션에서만 카드를 렌더링하며, 실험실 OFF일 때 [미리보기] 클릭만으로 실험실이 자동 켜지지 않는다', () => {
    setCustomThemeEnabled(false);
    const mounted = renderChatWithMarker({ isHead: true, roleRank: 'Head', streaming: false });
    let tree = mounted.render();
    const cards = findAll(tree, (el) => el.props['data-testid'] === 'theme-draft-card');
    expect(cards).toHaveLength(1);

    // 실험실 OFF 상태에서 [미리보기] 클릭 → 자동 활성화 차단 + 확인 UI 노출
    (findButton(cards[0], '미리보기').props.onClick as () => void)();
    tree = mounted.render();
    expect(getCustomThemeStoreSnapshot().state.enabled).toBe(false);
    expect(getCustomThemeStoreSnapshot().livePreviewPack).toBeNull();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'theme-draft-enable-confirm')).toHaveLength(1);

    // 사용자가 명시적으로 [실험실 켜고 미리보기] 클릭 시에만 활성화 + 미리보기 시작
    (findButton(tree, '실험실 켜고 미리보기').props.onClick as () => void)();
    tree = mounted.render();
    expect(getCustomThemeStoreSnapshot().state.enabled).toBe(true);
    expect(getCustomThemeStoreSnapshot().livePreviewPack?.id).toBe('head-theme-guard');
  });
});

/* ───────────────────────── REQ-2: ZoneErrorBoundary · 오피스/스토리지 가드 · useStudio · DEC-689 ───────────────────────── */

describe('REQ-2: ZoneErrorBoundary 격리 · 비밀값 마스킹 · 오피스/스토리지 500건 LRU 가드', () => {
  it('ZoneErrorBoundary는 오류를 마스킹해 해당 구역만 복구 카드로 표시하고 resetKey 변화·재시도로 복구한다', () => {
    const err = new Error('실패: Bearer sk-secret-token-1234567890 user@example.com');
    const summary = summarizeZoneError(err);
    expect(summary).not.toContain('sk-secret-token-1234567890');
    expect(summary).not.toContain('user@example.com');
    expect(summary).toContain('[마스킹됨]');

    const onReset = vi.fn();
    const boundary = new ZoneErrorBoundary({ zoneName: '중앙 작업 무대', resetKey: 'p1:office', onReset, children: createElement('div', null, '정상 콘텐츠') });
    expect(ZoneErrorBoundary.getDerivedStateFromError(err)).toEqual({ error: err });
    boundary.state = { error: err };

    const fallbackHtml = renderToStaticMarkup(boundary.render() as ReactNode);
    expect(fallbackHtml).toContain('data-testid="zone-error-boundary"');
    expect(fallbackHtml).toContain('중앙 작업 무대 표시 중 오류가 발생했습니다');
    expect(fallbackHtml).toContain('긴급 정지(E-STOP)는 정상 유지됩니다');
    expect(fallbackHtml).not.toContain('sk-secret-token-1234567890');

    // resetKey 변경 시 자동 초기화
    const setStateSpy = vi.fn((next: { error: Error | null }) => {
      boundary.state = next;
    });
    boundary.setState = setStateSpy as never;
    boundary.componentDidUpdate({ zoneName: '중앙 작업 무대', resetKey: 'p2:office', onReset, children: null });
    expect(setStateSpy).toHaveBeenCalledWith({ error: null });
    expect(renderToStaticMarkup(boundary.render() as ReactNode)).toContain('정상 콘텐츠');
  });

  it('Studio.tsx와 viewers.tsx에 구역별 ZoneErrorBoundary가 탑재되어 있다', () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const studioSrc = readFileSync(resolve(root, 'src/renderer/components/shell/Studio.tsx'), 'utf8');
    const viewersSrc = readFileSync(resolve(root, 'src/renderer/components/preview/viewers.tsx'), 'utf8');
    expect(studioSrc).toContain('<ZoneErrorBoundary zoneName="중앙 작업 무대"');
    expect(studioSrc).toContain("activeRightPaneMode === 'preview' ? '프리뷰 패널' : '인스펙터 패널'");
    expect(viewersSrc).toContain('<ZoneErrorBoundary zoneName={`프리뷰어(${displayName})`}');
  });

  it('오피스 프리뷰어(viewers.tsx · RichFileViewers.tsx)가 손상된 XLSX 행과 DOCX 블록을 안전하게 필터링한다', () => {
    const sheets = sanitizeOfficeSheets([
      null,
      { name: 'Sheet1', rows: [['이름', '값'], null, 42, ['항목', 100]] },
      { name: 'Broken', rows: 'not-an-array' },
    ]);
    expect(sheets).toEqual([{ name: 'Sheet1', rows: [['이름', '값'], ['항목', 100]] }]);

    const blocks = sanitizeDocxBlocks([
      null,
      { kind: 'heading', text: '제목', level: 2 },
      { kind: 'heading', level: 1 }, // text 누락 → 제외
      { kind: 'paragraph', text: '본문' },
      { kind: 'paragraph', text: 123 }, // 비문자열 → 제외
      { kind: 'table', rows: 'invalid' }, // 비배열 → 제외
      { kind: 'table', rows: [['열1'], 'broken-row', ['값1']] },
    ]);
    expect(blocks).toEqual([
      { kind: 'heading', text: '제목', level: 2 },
      { kind: 'paragraph', text: '본문' },
      { kind: 'table', rows: [['열1'], ['값1']] },
    ]);

    // 직접 오염 데이터를 컴포넌트에 전달해도 크래시 없이 안전 렌더
    const sheetHtml = renderToStaticMarkup(
      createElement(SpreadsheetTableView, {
        title: '오염 표',
        sheets: [{ name: 'S1', rows: [['H1'], null as unknown as string[], ['V1']] }],
      }),
    );
    expect(sheetHtml).toContain('V1');

    const docxHtml = renderToStaticMarkup(
      createElement(DocxReaderView, {
        title: '오염 문서',
        blocks: [
          { kind: 'heading', text: undefined as unknown as string },
          { kind: 'paragraph', text: '안전 문단' },
          { kind: 'table', rows: 'broken' as unknown as string[][] },
        ],
      }),
    );
    expect(docxHtml).toContain('안전 문단');
    expect(docxHtml).toContain('1개 블록');
  });

  it('Studio localStorage 키 집합은 비문자열을 필터링하고 최근 500건 LRU 상한을 강제한다', () => {
    expect(STUDIO_STORAGE_KEY_LRU_LIMIT).toBe(500);
    const polluted = [...Array.from({ length: 550 }, (_, i) => `k-${i}`), 123, null, { bad: true }, ''];
    const parsed = parseBoundedStringKeySet(JSON.stringify(polluted));
    expect(parsed.size).toBe(500);
    expect(parsed.has('k-0')).toBe(false);
    expect(parsed.has('k-49')).toBe(false);
    expect(parsed.has('k-50')).toBe(true);
    expect(parsed.has('k-549')).toBe(true);

    expect(recordBoundedStringKey(parsed, 'k-new')).toBe(true);
    expect(parsed.size).toBe(500);
    expect(parsed.has('k-50')).toBe(false);
    expect(parsed.has('k-new')).toBe(true);
    expect(JSON.parse(serializeBoundedStringKeySet(parsed))).toHaveLength(500);
  });
});

describe('REQ-2: useStudio pendingEvents 상한(16세션 LRU · 15초 TTL) 및 startSession 세대 경합 차단', () => {
  const sampleEvent = (seq: number): NormalizedChatEvent => ({
    type: 'text.delta',
    sessionId: 's',
    seq,
    at: '2026-12-31T00:00:00.000Z',
    turnId: 't1',
    text: `chunk-${seq}`,
  });

  it('pendingEvents는 최대 16세션 LRU와 15초 TTL을 강제한다', () => {
    expect(MAX_PENDING_EVENT_SESSIONS).toBe(16);
    expect(PENDING_EVENTS_TTL_MS).toBe(15_000);

    const map = new Map<string, PendingEventBucket>();
    const t0 = 1_000_000;
    for (let i = 0; i < 20; i += 1) {
      bufferPendingEvents(map, `sid-${i}`, [sampleEvent(i)], t0 + i * 10);
    }
    expect(map.size).toBe(16);
    expect(map.has('sid-0')).toBe(false);
    expect(map.has('sid-3')).toBe(false);
    expect(map.has('sid-4')).toBe(true);
    expect(map.has('sid-19')).toBe(true);

    // 15초 초과 후 만료 항목 자동 제거
    prunePendingEvents(map, t0 + 16_000);
    expect(map.size).toBe(0);

    // takePendingEvents는 만료된 버킷을 폐기한다
    bufferPendingEvents(map, 'sid-ttl', [sampleEvent(1)], t0);
    expect(takePendingEvents(map, 'sid-ttl', t0 + 15_001)).toBeUndefined();
    expect(map.has('sid-ttl')).toBe(false);
  });

  it('startSession 대기 중 프로젝트 전환 시 stale chat:open 응답 바인딩과 상태 반영을 폐기한다', async () => {
    let resolveOpen!: (value: unknown) => void;
    const invoke = vi.fn((channel: string, req: Record<string, unknown>) => {
      if (channel === 'chat:open' && req.start === true) {
        return new Promise((resolveFn) => {
          resolveOpen = resolveFn;
        });
      }
      if (channel === 'chat:open') return Promise.resolve({ sessionId: null, items: [], hasMore: false, state: null, error: null });
      if (channel === 'project:open') return Promise.resolve({ ok: true });
      if (channel === 'chain:policy-get') return Promise.resolve({ policyJson: '{}' });
      if (channel === 'queue:list') return Promise.resolve({ items: [] });
      if (channel === 'role:failover-state') return Promise.resolve({ roles: [] });
      if (channel === 'preview:list') return Promise.resolve({ entries: [] });
      if (channel === 'chat:queued-list') return Promise.resolve({ byRole: {} });
      return Promise.resolve({});
    });
    const mockIpc = {
      invoke,
      on: () => () => undefined,
    } as unknown as AiStroIpcBridge;

    vi.stubGlobal('aiStro', { ipc: mockIpc });

    let currentProject = makeProject('proj-A', ['agy', 'claude']);
    const mounted = mountHooks(() => useStudio(currentProject));
    mounted.render();

    // proj-A에서 role-0 시작 요청(pending 상태 유지)
    const startPromise = mounted.result.startSession('role-0');

    // chat:open이 끝나기 전에 proj-B로 전환 → slotEpochRef 증가 + starting 정리
    currentProject = makeProject('proj-B', ['codex']);
    mounted.render();

    // 뒤늦게 proj-A의 chat:open 응답 도착
    resolveOpen({
      sessionId: 'stale-sid-from-A',
      items: [],
      hasMore: false,
      state: 'IDLE_PROMPT',
      error: null,
    });
    await startPromise;
    mounted.render();

    // proj-B의 세션은 stale-sid-from-A에 바인딩되지 않아야 한다.
    expect(mounted.result.sessions[0]?.sessionId).toBeNull();
    expect(mounted.result.notice).toBeNull();
  });
});

describe('REQ-2 (DEC-689): 프로젝트별 AI 사용량 표시 범위 설정 및 OrgSidebar ↔ SettingsView 즉시 양방향 동기화', () => {
  const FULL_QUOTA: QuotaSnapshots = {
    claude: makeQuotaSnapshot('claude', 90),
    codex: makeQuotaSnapshot('codex', 80),
    agy: makeQuotaSnapshot('agy', 70),
    copilot: makeQuotaSnapshot('copilot', 60),
    deepseek: makeQuotaSnapshot('deepseek', 50),
    grok: makeQuotaSnapshot('grok', 40),
  };

  it('기본값은 project-only이며 프로젝트별로 독립 저장·필터링된다', () => {
    expect(DEFAULT_QUOTA_DISPLAY_MODE).toBe('project-only');
    expect(getProjectQuotaDisplayMode('proj-1')).toBe('project-only');
    expect(getProjectQuotaDisplayMode('proj-2')).toBe('project-only');

    setProjectQuotaDisplayMode('proj-1', 'all-linked');
    expect(getProjectQuotaDisplayMode('proj-1')).toBe('all-linked');
    expect(getProjectQuotaDisplayMode('proj-2')).toBe('project-only');

    const raw = window.localStorage.getItem(QUOTA_DISPLAY_PREF_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({ 'proj-1': 'all-linked' });

    const roles = makeProject('proj-1', ['agy', 'claude']).roles;
    expect(resolveVisibleQuotaAis(roles, 'project-only')).toEqual(['claude', 'gemini']);
    expect(resolveVisibleQuotaAis(roles, 'all-linked')).toEqual(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok']);
  });

  it('OrgSidebar는 기본 project-only로 배정 AI만 표시하고, 헤더 우측 토글 1클릭 시 전체 표시 및 SettingsView와 양방향 동기화된다', () => {
    const proj = makeProject('proj-sync', ['agy', 'claude']);
    const sidebarMounted = mountHooks(() =>
      expandComponents(
        OrgSidebar({
          project: proj,
          sessions: [],
          states: {},
          quota: FULL_QUOTA,
          settings: { ...DEFAULT_GLOBAL_SETTINGS, fallbackPlans: PLANS },
          activeKey: null,
          view: 'office',
          pendingCount: 0,
          previewCount: 0,
          estop: false,
          dryRun: true,
          onSession: () => undefined,
          onView: () => undefined,
          onApprovals: () => undefined,
          onPreview: () => undefined,
          onEstop: () => undefined,
        }),
      ),
    );
    const settingsMounted = mountHooks(() =>
      SettingsView({
        scope: 'project',
        initialTab: 'project-general',
        policy: null,
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobalData(FULL_QUOTA),
        projectId: proj.id,
        projectName: proj.name,
        projectPath: proj.dirPath,
        onTheme: () => undefined,
        onPolicy: () => undefined,
        onOpenSetup: () => undefined,
      }),
    );

    // 초기 상태: project-only → Claude, Gemini만 노출 (Codex, Grok 숨김)
    let sidebarTree = sidebarMounted.render();
    let settingsTree = settingsMounted.render();
    const initialQuotaRows = findAll(sidebarTree, (el) => el.props.id === 'quota-balance-rows')[0]!;
    expect(textOf(initialQuotaRows)).toContain('Claude');
    expect(textOf(initialQuotaRows)).toContain('Gemini');
    expect(textOf(initialQuotaRows)).not.toContain('Codex');
    expect(textOf(initialQuotaRows)).not.toContain('Grok');

    const toggleBtn = findAll(sidebarTree, (el) => el.props['data-testid'] === 'quota-display-mode-toggle')[0]!;
    expect(textOf(toggleBtn)).toBe('사용 중');

    // SettingsView 프로젝트 일반 탭에서도 project-only 선택 상태 확인
    const quotaCard = findAll(settingsTree, (el) => el.props['data-testid'] === 'project-quota-display-card')[0]!;
    const radios = findAll(quotaCard, (el) => el.type === 'input' && el.props.type === 'radio');
    expect(radios).toHaveLength(2);
    expect(radios[0]!.props.value).toBe('project-only');
    expect(radios[0]!.props.checked).toBe(true);
    expect(radios[1]!.props.value).toBe('all-linked');
    expect(radios[1]!.props.checked).toBe(false);

    // 방향 1: OrgSidebar 토글 클릭 → 전체 AI 노출 + SettingsView 즉시 동기화
    (toggleBtn.props.onClick as () => void)();
    sidebarTree = sidebarMounted.render();
    settingsTree = settingsMounted.render();

    const expandedQuotaRows = findAll(sidebarTree, (el) => el.props.id === 'quota-balance-rows')[0]!;
    expect(textOf(expandedQuotaRows)).toContain('Codex');
    expect(textOf(expandedQuotaRows)).toContain('Grok');
    expect(textOf(findAll(sidebarTree, (el) => el.props['data-testid'] === 'quota-display-mode-toggle')[0]!)).toBe('전체');

    const syncedRadios1 = findAll(
      findAll(settingsTree, (el) => el.props['data-testid'] === 'project-quota-display-card')[0]!,
      (el) => el.type === 'input' && el.props.type === 'radio',
    );
    expect(syncedRadios1[1]!.props.checked).toBe(true);

    // 방향 2: SettingsView 라디오로 다시 project-only 선택 → OrgSidebar 즉시 동기화
    (syncedRadios1[0]!.props.onChange as () => void)();
    sidebarTree = sidebarMounted.render();
    const revertedQuotaRows = findAll(sidebarTree, (el) => el.props.id === 'quota-balance-rows')[0]!;
    expect(textOf(revertedQuotaRows)).toContain('Claude');
    expect(textOf(revertedQuotaRows)).not.toContain('Codex');
    expect(textOf(findAll(sidebarTree, (el) => el.props['data-testid'] === 'quota-display-mode-toggle')[0]!)).toBe('사용 중');
  });
});

/* ───────────────────────── REQ-3: DEC-33 인라인 style= 0건 정적 위생 가드 ───────────────────────── */

describe('REQ-3: DEC-33 신규·수정 TSX 파일 인라인 style= 0건 위생 검사', () => {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const TARGET_FILES = [
    'src/renderer/components/common/ZoneErrorBoundary.tsx',
    'src/renderer/components/session/NativeChatView.tsx',
    'src/renderer/components/preview/viewers.tsx',
    'src/renderer/components/preview/RichFileViewers.tsx',
    'src/renderer/components/shell/Studio.tsx',
    'src/renderer/components/shell/OrgSidebar.tsx',
    'src/renderer/components/views/SettingsView.tsx',
    'src/renderer/logic/quota-display-pref.ts',
  ];

  it('모든 신규 및 수정 TSX/TS 파일에 JSX 인라인 style= 속성이 0건이다', () => {
    for (const rel of TARGET_FILES) {
      const content = readFileSync(resolve(ROOT, rel), 'utf8');
      expect(content.match(/\bstyle\s*=\s*\{/g) ?? [], `${rel} 인라인 style= 위반`).toEqual([]);
    }
  });
});
