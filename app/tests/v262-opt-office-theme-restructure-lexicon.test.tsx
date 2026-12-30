/**
 * TASK-732 회귀 TDD:
 * 1. 조직개편 예약 상태 블러 오버레이 UI (`DEC-683` · `RoleProposalCard` + `org-restructure.css`)
 * 2. 3D·게임 그래픽 용어 10종 + 고유 JSX SVG 프리뷰 (`DEC-684` · `threed-materials.ts` + `ThreeDMaterialsPreviews.tsx`)
 * 3. 2단계 최적화 묶음 C (`DEC-682`):
 *    - `AwayScreensaverShell` / `ProjectSetupModal` 숨김 타이머 정지
 *    - `OfficeCanvas` 오프스크린 정적 월드 캐싱 및 틱당 재할당 0회
 *    - `useCustomThemeRuntime` / `backgrounds` / `store` 대용량 자산 `<style id="aistro-custom-theme-assets">` 분리
 *    - `ThemeStudioModal` `pendingHeadDrafts` LRU 상한(3개)
 *    - `audioSynth` 유휴 60초 `AudioContext.close()` + CSS `contain` / 화면보호기 경량화 + DEC-33 가드
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PersonalPlansConfig,
  ProjectRoleSpec,
  ProjectSummary,
  RestructureStatePayload,
  RoleProposalPayload,
} from '../contracts/ipc-channels';
import {
  buildBackgroundAssetsCss,
  buildBackgroundLayersCss,
  buildScopedThemeCss,
  STARTER_THEME_PRESETS,
  type CustomThemePack,
} from '../src/renderer/logic/custom-theme';
import {
  compileLexiconIndex,
  detectDesignLexiconMatches,
} from '../src/renderer/logic/design-lexicon';
import THREED_MATERIALS_PACK from '../src/renderer/logic/design-lexicon/packs/threed-materials';
import { computeOfficeScene } from '../src/renderer/logic/office-scene';

type Deps = readonly unknown[] | undefined;
interface Instance {
  slots: unknown[];
  index: number;
  effects: (() => void)[];
  cleanups: (() => void)[];
}

const h = vi.hoisted(() => ({
  current: null as Instance | null,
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
    useDeferredValue: pick('useDeferredValue', ((value: unknown) => value) as never),
    useSyncExternalStore: pick('useSyncExternalStore', ((_: unknown, snapshot: () => unknown) => snapshot()) as never),
    useId: pick('useId', (() => 'v262-test-id') as never),
  };
});

const { RoleProposalCard } = await import('../src/renderer/components/project/RoleProposalCard');
const { AwayScreensaverShell } = await import('../src/renderer/components/office/AwayScreensaverShell');
const { ProjectSetupModal } = await import('../src/renderer/components/setup/ProjectSetupModal');
const { OfficeCanvas } = await import('../src/renderer/components/office/OfficeCanvas');
const { ThreeDMaterialsPreviews } = await import(
  '../src/renderer/components/design-lexicon/previews/ThreeDMaterialsPreviews'
);
const {
  AUDIO_SYNTH_IDLE_CLOSE_MS,
  playLexiconAudioPreset,
  stopAllLexiconAudio,
} = await import('../src/renderer/components/design-lexicon/previews/audioSynth');
const {
  CUSTOM_THEME_ASSETS_STYLE_ELEMENT_ID,
  CUSTOM_THEME_STYLE_ELEMENT_ID,
  resetCustomThemeStoreForTest,
  syncCustomThemeDom,
} = await import('../src/renderer/components/custom-theme/useCustomThemeRuntime');
const {
  clearPendingThemeStudioDraftsForTest,
  getPendingThemeStudioDraftKeysForTest,
  PENDING_HEAD_DRAFTS_MAX,
  ThemeStudioModal,
} = await import('../src/renderer/components/custom-theme/ThemeStudioModal');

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
  return { render, unmount };
}

afterEach(() => {
  for (const unmount of activeCleanups.splice(0)) unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/* =========================================================================
 * 1. 조직개편 예약 상태 블러 오버레이 UI (`DEC-683`)
 * ========================================================================= */
describe('REQ-2 DEC-683 조직개편 예약 상태 블러 오버레이 UI', () => {
  const PLANS: PersonalPlansConfig = { claude: 'max', codex: 'plus', gemini: 'pro' };
  const ROLES: readonly ProjectRoleSpec[] = [
    { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
    { rank: 'Body', dept: '코어팀', cli: 'claude', model: 'Opus 5.6', effort: 'high' },
  ];

  const makeProposal = (proposalId = 'rp-sched-1'): RoleProposalPayload => ({
    proposalId,
    proposedBy: 'head',
    reason: '작업량 집중을 해소하기 위해 팀을 분리합니다.',
    role: { rank: 'Body', dept: 'UI팀', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
    status: 'pending',
    createdAt: '2026-12-30T14:00:00Z',
    kind: 'split',
    title: '코어팀 → 코어팀 + UI팀',
    beforeRoles: ROLES,
    afterRoles: [
      ...ROLES,
      { rank: 'Body', dept: 'UI팀', cli: 'agy', model: 'gemini-4-neon', effort: 'high' },
    ],
    effects: ['병렬 작업 처리량 향상'],
    tradeoffs: ['세션 1개 추가'],
    irreversibleNote: '대화 맥락은 자동 복사되지 않습니다.',
  });

  const makeScheduledState = (overrides: Partial<RestructureStatePayload> = {}): RestructureStatePayload => ({
    projectId: 'proj-1',
    phase: 'scheduled',
    proposalId: 'rp-sched-1',
    summary: '진행 중인 작업 2건 종료 후 자동 실행됩니다.',
    frozen: false,
    updatedAt: '2026-12-30T14:01:00Z',
    error: null,
    ...overrides,
  });

  it('phase === scheduled에서 블러 + 안내 문구 + [원래 제안서 보기] + [예약 취소]를 렌더링하고 클릭 동작 및 상태 초기화를 보장한다', async () => {
    const onRestructure = vi.fn().mockResolvedValue(null);
    let proposal = makeProposal('rp-sched-1');
    let restructureState: RestructureStatePayload | null = makeScheduledState();

    const mounted = mountHooks(() =>
      expandComponents(
        RoleProposalCard({
          proposals: [proposal],
          roles: ROLES,
          plans: PLANS,
          onDecide: async () => null,
          onRestructure,
          restructureState,
        }),
      ),
    );

    // 1) 초기 예약 대기 상태: 본문 블러 + 중앙 안내 오버레이
    let tree = mounted.render();
    const body = findAll(tree, (el) => el.props['data-testid'] === 'org-restructure-body')[0]!;
    expect(String(body.props.className)).toContain('is-blurred');
    expect(body.props['aria-hidden']).toBe(true);
    expect(body.props.inert).toBe(true);

    const overlay = findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')[0]!;
    expect(textOf(overlay)).toContain('예약 중인 작업입니다. 정정 사항이나 취소를 원하시나요?');
    expect(textOf(overlay)).toContain('진행 중인 작업 2건 종료 후 자동 실행됩니다.');

    // 2) [예약 취소] 클릭 시 cancel 즉시 호출
    const cancelBtn = findButton(overlay, '예약 취소');
    (cancelBtn.props.onClick as () => void)();
    await Promise.resolve();
    expect(onRestructure).toHaveBeenCalledWith({ action: 'cancel', proposalId: 'rp-sched-1' });

    // 3) [원래 제안서 보기] 클릭 시 블러 해제 + [예약 안내로 접기] 노출
    const revealBtn = findButton(overlay, '원래 제안서 보기');
    (revealBtn.props.onClick as () => void)();
    tree = mounted.render();

    const bodyAfterReveal = findAll(tree, (el) => el.props['data-testid'] === 'org-restructure-body')[0]!;
    expect(String(bodyAfterReveal.props.className)).not.toContain('is-blurred');
    expect(bodyAfterReveal.props['aria-hidden']).toBeUndefined();
    expect(bodyAfterReveal.props.inert).toBe(false);
    expect(findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')).toHaveLength(0);

    const revealBar = findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-reveal-bar')[0]!;
    const foldBtn = findButton(revealBar, '예약 안내로 접기');
    (foldBtn.props.onClick as () => void)();
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')).toHaveLength(1);

    // 4) 다시 연 상태에서 phase !== scheduled → 재예약 또는 다른 제안으로 바뀌면 revealed 자동 초기화
    (findButton(tree, '원래 제안서 보기').props.onClick as () => void)();
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')).toHaveLength(0);

    restructureState = makeScheduledState({ phase: 'idle' });
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')).toHaveLength(0);

    restructureState = makeScheduledState({ phase: 'scheduled', updatedAt: '2026-12-30T14:05:00Z' });
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')).toHaveLength(1);

    // 다른 proposalId로 변경되어도 초기화됨
    (findButton(tree, '원래 제안서 보기').props.onClick as () => void)();
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')).toHaveLength(0);

    proposal = makeProposal('rp-sched-2');
    restructureState = makeScheduledState({ proposalId: 'rp-sched-2', updatedAt: '2026-12-30T14:06:00Z' });
    tree = mounted.render();
    expect(findAll(tree, (el) => el.props['data-testid'] === 'org-scheduled-overlay')).toHaveLength(1);
  });
});

/* =========================================================================
 * 2. 3D·게임 그래픽 용어 10종 + 고유 JSX SVG 프리뷰 (`DEC-684`)
 * ========================================================================= */
describe('REQ-2 DEC-684 3D·게임 그래픽 용어 10종 & 고유 프리뷰', () => {
  const EXPECTED_NEW_10 = [
    ['td-procedural-noise', '절차적 노이즈', 'Procedural Noise'],
    ['td-gpu-instancing', '인스턴싱', 'GPU Instancing'],
    ['td-terrain-deformation', '지형 변형', 'Terrain Deformation'],
    ['td-hdri-sky', 'HDRI 하늘', 'HDRI Sky'],
    ['td-normal-map', '노멀 맵', 'Normal Map'],
    ['td-soft-shadow', '소프트 섀도', 'Soft Shadow'],
    ['td-subsurface-scattering', '서브서피스 스캐터링', 'Subsurface Scattering'],
    ['td-volumetric-lighting', '볼류메트릭 라이트', 'Volumetric Lighting'],
    ['td-motion-blur', '모션 블러', 'Motion Blur'],
    ['td-color-grading', '컬러 그레이딩', 'Color Grading'],
  ] as const;

  it('threed-materials 팩은 기존 8종 + 신규 10종 = 18종을 포함하고 td-particles 키워드와 신규 10종 메타가 완전하다', () => {
    expect(THREED_MATERIALS_PACK.terms).toHaveLength(18);
    expect(new Set(THREED_MATERIALS_PACK.terms.map((t) => t.id)).size).toBe(18);
    expect(new Set(THREED_MATERIALS_PACK.terms.map((t) => t.previewId)).size).toBe(18);

    const particles = THREED_MATERIALS_PACK.terms.find((t) => t.id === 'td-particles')!;
    for (const kw of ['파티클', 'particles', '눈발', '불꽃 입자']) {
      expect(particles.tags ?? []).toContain(kw);
    }

    for (const [id, labelKo, labelEn] of EXPECTED_NEW_10) {
      const term = THREED_MATERIALS_PACK.terms.find((t) => t.id === id);
      expect(term, `누락 용어: ${id}`).toBeDefined();
      expect(term!.labelKo).toBe(labelKo);
      expect(term!.labelEn).toBe(labelEn);
      expect(term!.previewId).toBe(id);
      expect(term!.summaryKo.length).toBeGreaterThan(10);
      expect(term!.promptPhrase).toContain(labelKo);
      expect(term!.promptPhrase).toContain(labelEn);
    }
  });

  it('신규 10종 한국어/영문 키워드가 threed-materials 카테고리로 매칭된다', () => {
    const index = compileLexiconIndex([THREED_MATERIALS_PACK]);
    const samples = [
      '게임 지형에 절차적 노이즈 넣어줘',
      '풀숲을 GPU instancing 으로 배치해줘',
      '실시간 지형 변형 효과 추가해줘',
      '배경에 HDRI sky 적용해줘',
      '벽돌에 노멀 맵 질감 넣어줘',
      '자연스러운 소프트 섀도 표현해줘',
      '나뭇잎에 subsurface scattering 느낌 줘',
      '창문에 볼류메트릭 빛줄기 만들어줘',
      '질주할 때 모션 블러 잔상 넣어줘',
      '영화 같은 컬러 그레이딩 색보정 적용해줘',
    ];
    for (const sample of samples) {
      const matches = detectDesignLexiconMatches(sample, sample.length, index);
      expect(matches.length, `매칭 실패: ${sample}`).toBeGreaterThanOrEqual(1);
      expect(matches[0]!.categoryId).toBe('threed-materials');
    }
  });

  it('ThreeDMaterialsPreviews는 18종 전체(신규 10종 고유 SVG 포함)를 인라인 style·HEX 0건으로 렌더링한다', () => {
    const newMarkups = new Set<string>();
    for (const term of THREED_MATERIALS_PACK.terms) {
      const html = renderToStaticMarkup(
        createElement(ThreeDMaterialsPreviews, { previewId: term.previewId }),
      );
      expect(html.length, `빈 프리뷰: ${term.previewId}`).toBeGreaterThan(30);
      expect(html, `인라인 style 위반: ${term.previewId}`).not.toMatch(/\bstyle=/);
      expect(html, `HEX 위반: ${term.previewId}`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      if (EXPECTED_NEW_10.some(([id]) => id === term.previewId)) {
        expect(html).toContain(`data-preview-id="${term.previewId}"`);
        expect(html).toContain('<svg');
        newMarkups.add(html);
      }
    }
    expect(newMarkups.size).toBe(10);
  });
});

/* =========================================================================
 * 3. 2단계 최적화 묶음 C (`DEC-682`)
 * ========================================================================= */
describe('REQ-1 DEC-682 커스텀 테마 자산 <style> 분리 · pendingHeadDrafts LRU 상한', () => {
  const PNG_DATA_URL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

  function createTrackedDom() {
    const headChildren: Array<{
      id: string;
      _text: string;
      writes: number;
      textContent: string;
      remove: () => void;
    }> = [];
    const makeStyle = () => {
      const node = {
        id: '',
        _text: '',
        writes: 0,
        get textContent() {
          return this._text;
        },
        set textContent(val: string) {
          this._text = val;
          this.writes += 1;
        },
        remove() {
          const idx = headChildren.indexOf(node);
          if (idx >= 0) headChildren.splice(idx, 1);
        },
      };
      return node;
    };
    const attrs = new Map<string, string>();
    const rootEl = {
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => void attrs.delete(k),
    };
    const doc = {
      documentElement: rootEl,
      head: {
        appendChild: (node: ReturnType<typeof makeStyle>) => {
          headChildren.push(node);
          return node;
        },
      },
      getElementById: (id: string) => headChildren.find((n) => n.id === id) ?? null,
      createElement: () => makeStyle(),
      querySelector: () => null,
    } as unknown as Document;
    return { doc, headChildren };
  }

  it('대용량 이미지 규칙은 aistro-custom-theme-assets로 분리되고 슬라이더 변경 시 자산 <style> 재쓰기가 0회다', () => {
    const { doc } = createTrackedDom();
    const basePack: CustomThemePack = {
      ...STARTER_THEME_PRESETS[0]!,
      backgrounds: {
        chat: {
          source: 'local-image',
          imageDataUrl: PNG_DATA_URL,
          opacity: 0.35,
          blurPx: 2,
          scrimOpacity: 0.4,
          fit: 'cover',
        },
      },
    };

    expect(buildBackgroundAssetsCss(basePack)).toContain(PNG_DATA_URL);
    expect(buildBackgroundLayersCss(basePack, { includeAssets: false })).not.toContain(PNG_DATA_URL);
    expect(buildScopedThemeCss(basePack, { includeBackgroundAssets: false })).not.toContain(PNG_DATA_URL);

    syncCustomThemeDom(basePack, doc);
    const assetsEl = doc.getElementById(CUSTOM_THEME_ASSETS_STYLE_ELEMENT_ID) as unknown as {
      textContent: string;
      writes: number;
    };
    const mainEl = doc.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID) as unknown as {
      textContent: string;
      writes: number;
    };
    expect(assetsEl).not.toBeNull();
    expect(mainEl).not.toBeNull();
    expect(assetsEl.textContent).toContain(PNG_DATA_URL);
    expect(mainEl.textContent).not.toContain(PNG_DATA_URL);
    expect(mainEl.textContent).toContain('opacity: 0.35;');
    expect(assetsEl.writes).toBe(1);

    // 슬라이더 드래그(opacity/blur/scrim만 변경): 자산 <style>은 0회 재쓰기!
    const draggedPack: CustomThemePack = {
      ...basePack,
      backgrounds: {
        chat: { ...basePack.backgrounds!.chat!, opacity: 0.7, blurPx: 8, scrimOpacity: 0.2 },
      },
    };
    syncCustomThemeDom(draggedPack, doc);
    expect(assetsEl.writes).toBe(1);
    expect(mainEl.textContent).toContain('opacity: 0.7;');
    expect(mainEl.textContent).toContain('filter: blur(8px);');

    // 비활성화 시 두 <style> 모두 제거
    syncCustomThemeDom(null, doc);
    expect(doc.getElementById(CUSTOM_THEME_ASSETS_STYLE_ELEMENT_ID)).toBeNull();
    expect(doc.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)).toBeNull();
  });

  it('ThemeStudioModal pendingHeadDrafts는 최대 3개 프로젝트 LRU 상한을 지키고 초기화 시 정리한다', () => {
    const storage = new Map<string, string>();
    const mockLocalStorage = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    };
    vi.stubGlobal('localStorage', mockLocalStorage);
    vi.stubGlobal('window', {
      localStorage: mockLocalStorage,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    vi.stubGlobal('document', {
      documentElement: { setAttribute: () => undefined, removeAttribute: () => undefined },
      getElementById: () => null,
      querySelector: () => null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    vi.stubGlobal('HTMLElement', class MockHTMLElement {});
    clearPendingThemeStudioDraftsForTest();
    resetCustomThemeStoreForTest();

    expect(PENDING_HEAD_DRAFTS_MAX).toBe(3);

    for (const pid of ['p1', 'p2', 'p3', 'p4']) {
      const m = mountHooks(() =>
        ThemeStudioModal({
          open: true,
          permissionMode: 'full-access',
          projectId: pid,
          onClose: () => undefined,
          onSendToHead: () => true,
        }),
      );
      const tree = m.render();
      (findButton(tree, 'Head AI에게 맞춤 제작 요청').props.onClick as () => void)();
    }

    expect(getPendingThemeStudioDraftKeysForTest()).toEqual([
      'project:p2',
      'project:p3',
      'project:p4',
    ]);
  });
});

describe('REQ-1 DEC-682 OfficeCanvas 오프스크린 정적 월드 캐싱 & 숨김 타이머 정지', () => {
  function createFakeCanvas(w = 340, h = 200) {
    let widthVal = w;
    let heightVal = h;
    let widthWrites = 0;
    let heightWrites = 0;
    const stats = {
      fillRect: 0,
      clearRect: 0,
      drawImage: 0,
    };
    const ctx = {
      imageSmoothingEnabled: true,
      fillStyle: '',
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      clearRect: () => {
        stats.clearRect += 1;
      },
      fillRect: () => {
        stats.fillRect += 1;
      },
      drawImage: () => {
        stats.drawImage += 1;
      },
    };
    const canvas = {
      get width() {
        return widthVal;
      },
      set width(v: number) {
        widthVal = v;
        widthWrites += 1;
      },
      get height() {
        return heightVal;
      },
      set height(v: number) {
        heightVal = v;
        heightWrites += 1;
      },
      getContext: (type: string) => (type === '2d' ? ctx : null),
      get stats() {
        return stats;
      },
      get sizeWrites() {
        return { widthWrites, heightWrites };
      },
    };
    return canvas;
  }

  it('OfficeCanvas는 500ms 파티클 틱에서 canvas.width/height 재할당 없이 drawImage(offscreen) + 파티클만 그린다', () => {
    vi.useFakeTimers();
    const scene = computeOfficeScene('open-tech', [
      { key: 'head', zone: 'war-room', working: false, active: true },
      { key: 'b1', zone: 'island', working: true, active: true },
    ]);
    const mainCanvas = createFakeCanvas(scene.viewport.w, scene.viewport.h);
    const offscreenCanvases: ReturnType<typeof createFakeCanvas>[] = [];

    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
    });
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          const c = createFakeCanvas(0, 0);
          offscreenCanvases.push(c);
          return c;
        }
        return {};
      },
    });

    const mounted = mountHooks(() => {
      const el = OfficeCanvas({
        scene,
        timeOfDay: 'day',
        theme: 'nocturne',
        season: 'winter',
        animated: true,
      });
      // React 19: ref는 일반 props.ref로 전달됨
      const refObj = (el as unknown as { props: { ref?: { current: unknown } } }).props?.ref;
      if (refObj && refObj.current === null) {
        refObj.current = mainCanvas;
      }
      return el;
    });

    mounted.render();
    expect(offscreenCanvases).toHaveLength(1);
    const offscreen = offscreenCanvases[0]!;
    const initialOffscreenFills = offscreen.stats.fillRect;
    expect(initialOffscreenFills).toBeGreaterThan(50);
    expect(mainCanvas.stats.drawImage).toBe(1);
    expect(mainCanvas.sizeWrites).toEqual({ widthWrites: 0, heightWrites: 0 });

    // 500ms 틱 3회 진행: 정적 오프스크린 재페인트 0회, 메인 canvas.width 재할당 0회, drawImage만 증가!
    vi.advanceTimersByTime(1500);
    mounted.render();
    expect(offscreen.stats.fillRect).toBe(initialOffscreenFills);
    expect(mainCanvas.sizeWrites).toEqual({ widthWrites: 0, heightWrites: 0 });
    expect(mainCanvas.stats.drawImage).toBeGreaterThanOrEqual(2);
    // 메인 캔버스에 직접 그려진 fillRect는 파티클 소수뿐(정적 월드 대비 90%+ 절감)
    expect(mainCanvas.stats.fillRect).toBeLessThan(initialOffscreenFills * 0.25);
  });

  it('AwayScreensaverShell은 document.hidden === true 동안 1초 인터벌을 정지하고 가시 복귀 시 즉시 동기화한다', () => {
    vi.useFakeTimers();
    const startMs = Date.parse('2026-12-30T10:00:00.000Z');
    vi.setSystemTime(startMs);

    const visibilityListeners = new Set<() => void>();
    const fakeDoc = {
      visibilityState: 'hidden' as 'visible' | 'hidden',
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.delete(fn);
      },
    };
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });

    const mounted = mountHooks(() =>
      AwayScreensaverShell({
        projectName: 'AI_Stro',
        awayStartedAt: '2026-12-30T10:00:00.000Z',
        busyCount: 1,
        totalCount: 3,
        estop: false,
        officeContent: createElement('div', null, 'OFFICE'),
        onTemporaryExit: () => undefined,
        onExitAway: () => undefined,
        onToggleEstop: () => undefined,
      }),
    );

    // 숨김 상태 시작: 1초 타이머가 등록되지 않음
    let tree = mounted.render();
    expect(setIntervalSpy).toHaveBeenCalledTimes(0);
    expect(textOf(tree)).toContain('00:00');

    // 45초 경과해도 숨김 중에는 인터벌 미실행
    vi.advanceTimersByTime(45_000);
    tree = mounted.render();
    expect(setIntervalSpy).toHaveBeenCalledTimes(0);

    // 가시 상태 복귀 → 즉시 00:45 동기화 + 인터벌 재개
    fakeDoc.visibilityState = 'visible';
    for (const fn of visibilityListeners) fn();
    tree = mounted.render();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(textOf(tree)).toContain('00:45');
  });

  it('ProjectSetupModal은 진행 중+가시 상태일 때만 경과 타이머를 실행하고 숨김/완료 시 정지한다', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-30T10:00:00.000Z'));

    const visibilityListeners = new Set<() => void>();
    const fakeDoc = {
      visibilityState: 'visible' as 'visible' | 'hidden',
      activeElement: null,
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.delete(fn);
      },
    };
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    vi.stubGlobal('HTMLElement', class MockHTMLElement {});
    vi.stubGlobal('document', fakeDoc);
    vi.stubGlobal('window', {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });

    const project = {
      id: 'p1',
      name: 'Demo',
      dirPath: 'D:/Demo',
      orgPreset: 'standard',
      kitVersion: 'v2.6',
      roles: [{ rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' }],
    } as unknown as ProjectSummary;

    let headState: 'BUSY' | 'IDLE_PROMPT' = 'BUSY';
    const mounted = mountHooks(() =>
      ProjectSetupModal({
        project,
        topic: '테스트 주제',
        headState,
        onReadyEnter: () => undefined,
        onOpenTerminal: () => undefined,
        onRestartHead: () => undefined,
      }),
    );

    let tree = mounted.render();
    vi.advanceTimersByTime(3000);
    tree = mounted.render();
    expect(textOf(tree)).toContain('초기화 중 (3s)');

    // 숨김 전환 시 타이머 즉시 정지
    const clearBeforeHide = clearIntervalSpy.mock.calls.length;
    fakeDoc.visibilityState = 'hidden';
    for (const fn of visibilityListeners) fn();
    mounted.render();
    expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(clearBeforeHide);

    // 가시 복귀 + 완료 전환 시 타이머 정지
    fakeDoc.visibilityState = 'visible';
    for (const fn of visibilityListeners) fn();
    mounted.render();
    const clearBeforeReady = clearIntervalSpy.mock.calls.length;
    headState = 'IDLE_PROMPT';
    mounted.render();
    expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(clearBeforeReady);
  });

  it('audioSynth는 유휴 60초 후 AudioContext.close()로 정리하고 CSS 경량화·DEC-33을 준수한다', () => {
    vi.useFakeTimers();
    const closeSpy = vi.fn().mockResolvedValue(undefined);
    const suspendSpy = vi.fn().mockResolvedValue(undefined);
    class FakeAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          onended: null as null | (() => void),
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
      }
      resume = vi.fn().mockResolvedValue(undefined);
      suspend = suspendSpy;
      close = closeSpy;
    }

    vi.stubGlobal('window', { AudioContext: FakeAudioContext });
    expect(AUDIO_SYNTH_IDLE_CLOSE_MS).toBe(60_000);
    expect(playLexiconAudioPreset('ui-click-sfx')).toBe(true);
    stopAllLexiconAudio();
    expect(suspendSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(0);

    vi.advanceTimersByTime(AUDIO_SYNTH_IDLE_CLOSE_MS);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // CSS 최적화 및 DEC-33 정적 검증
    const readRenderer = (rel: string) => readFileSync(resolve(__dirname, '../src/renderer', rel), 'utf8');
    expect(readRenderer('styles/office.css')).toContain('.pixelbot { shape-rendering: crispEdges; overflow: visible; display: block; contain: layout style paint; }');
    expect(readRenderer('styles/chat-extras.css')).toContain('contain: layout style paint;');
    const ssCss = readRenderer('styles/v19-away-screensaver.css');
    expect(ssCss).not.toContain('filter: blur(48px)');
    expect(ssCss).not.toMatch(/\.away-ss-btn\s*\{[^}]*backdrop-filter/s);
    expect(readRenderer('components/design-lexicon/useDesignLexicon.ts')).toContain('useDeferredValue');
    expect(readRenderer('styles/org-restructure.css').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
