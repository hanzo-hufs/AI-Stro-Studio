/**
 * TASK-267 (DEC-423 · Q-272 · DEC-452): `1.5.0` Wave 2 렌더러 파트 A — 3단계 ProjectWizard 개편 + Head 수동 모델 전 모델 개방.
 * ① REQ-1: PLAN_CATALOG Gemini 유료 요금제 4종 개방 + recommendLocalSetupModel 로컬 추천 + 하위 호환
 * ② REQ-2: ProjectWizard 3단계(폴더·방식 → AI 요금제 → 제목·Set-UP 모델) · needsSetup 분기 안내 · 추천 배지·자유 선택 · setupModel 전달
 * ③ REQ-3: ModelSwitcher 요금제 전 모델·추론 강도 노출 · 즉시 전환(수동 승인 안내 제거) · SessionStage activeCli 전달
 * ④ REQ-4: DEC-33 JSX 인라인 style= 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalPlansConfig, ProjectSummary, SetupModelCandidatePayload } from '../../../contracts/ipc-channels';
import { ModelSwitcher } from '../../../src/renderer/components/session/ModelSwitcher';
import { ProjectWizard, WIZARD_STEPS } from '../../../src/renderer/components/wizard/ProjectWizard';
import {
  PLAN_CATALOG,
  buildCreateRequest,
  canAdvanceSetupStep,
  modelsFor,
  recommendLocalSetupModel,
  setupModelScore,
} from '../../../src/renderer/logic/wizard';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

// node 환경 테스트: DOM 전용 대화상자 훅(useDialog)은 무해한 no-op으로 대체한다.
vi.mock('../../../src/renderer/components/common/useDialog', () => ({ useDialog: () => undefined }));

/* ───────────────────────── 최소 React 훅 하네스 ───────────────────────── */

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

/* ───────────────────────── 공통 픽스처 ───────────────────────── */

const PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'disabled',
  grok: 'disabled',
};

const RECOMMEND_CANDIDATES: readonly SetupModelCandidatePayload[] = [
  { cli: 'claude', aiKey: 'claude', label: 'Claude', model: 'Opus 5.5', effort: 'high', plan: 'max', score: 10095, recommended: true },
  { cli: 'codex', aiKey: 'codex', label: 'Codex', model: 'GPT-6.2 Sol', effort: 'high', plan: 'plus', score: 9624, recommended: false },
  { cli: 'agy', aiKey: 'gemini', label: 'Gemini', model: 'gemini-4-neon', effort: 'high', plan: 'pro', score: 9424, recommended: false },
];

const DEMO_PROJECT: ProjectSummary = {
  id: 'p-created',
  name: 'WIZ_DEMO',
  initials: 'WI',
  dirPath: 'C:\\Dev\\WIZ_DEMO',
  kitVersion: 'v1.0',
  orgPreset: 'D',
  plans: PLANS,
  roles: [],
  hasHub: false,
  hasGit: true,
  lastOpenedAt: '2026-12-19T00:00:00.000Z',
  setupPending: true,
};

interface FakeIpc {
  readonly calls: { channel: string; request: unknown }[];
  invoke(channel: string, request: unknown): Promise<unknown>;
}

function installIpc(handlers: Partial<Record<string, (request: unknown) => unknown>> = {}): FakeIpc {
  const calls: { channel: string; request: unknown }[] = [];
  const ipc: FakeIpc = {
    calls,
    async invoke(channel: string, request: unknown) {
      calls.push({ channel, request });
      const handler = handlers[channel];
      if (handler !== undefined) return handler(request);
      return undefined;
    },
  };
  (globalThis as { aiStro?: unknown }).aiStro = { ipc };
  return ipc;
}

const defaultHandlers = (): Partial<Record<string, (request: unknown) => unknown>> => ({
  'project:inspect-dir': () => ({ hasHub: false, orgPreset: null, roles: null, needsSetup: true }),
  'setup-session:recommend': () => ({ primary: RECOMMEND_CANDIDATES[0], candidates: RECOMMEND_CANDIDATES }),
  'project:create': () => ({ ok: true, project: DEMO_PROJECT, error: null }),
});

afterEach(() => {
  delete (globalThis as { aiStro?: unknown }).aiStro;
});

function mountWizard(props: Record<string, unknown> = {}) {
  resetHarness();
  const element = () => createElement(ProjectWizard, { fallbackPlans: PLANS, onCreated: () => undefined, ...props });
  let tree = expand(element(), 'root') as Node;
  const rerender = () => {
    tree = expand(element(), 'root') as Node;
  };
  const flushEffects = async () => {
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
      // 비동기 IPC 응답(.then → setState)이 반영되도록 매 라운드 끝에 다시 렌더한다.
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
    async settle() {
      await flushEffects();
    },
    async click(label: string) {
      const found = findAll(tree, (n) => n.type === 'button' && textOf(n.props.children).trim() === label);
      if (found.length === 0) throw new Error(`버튼을 찾지 못함: ${label}`);
      (found[0]!.props.onClick as () => void)();
      rerender();
      await flushEffects();
    },
    async clickContaining(text: string) {
      const found = findAll(tree, (n) => n.type === 'button' && textOf(n.props.children).includes(text));
      if (found.length === 0) throw new Error(`버튼을 찾지 못함: ${text}`);
      (found[0]!.props.onClick as () => void)();
      rerender();
      await flushEffects();
    },
    change(id: string, value: string) {
      const select = findAll(tree, (n) => n.props.id === id)[0];
      if (select === undefined) throw new Error(`id를 찾지 못함: ${id}`);
      (select.props.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
      rerender();
    },
    has(text: string) {
      return textOf(tree).includes(text);
    },
  };
}

/* ───────────────────────── REQ-1 ───────────────────────── */

describe('TASK-267 REQ-1 — PLAN_CATALOG 전 모델 개방 + recommendLocalSetupModel', () => {
  it('Gemini pro·ultra_20x·ultra_5x는 neon·carbon·helium·hydrogen 4종 전 모델을 연다', () => {
    const four = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'];
    expect(modelsFor('gemini', PLANS)).toEqual(four);
    expect(modelsFor('gemini', { ...PLANS, gemini: 'ultra_20x' })).toEqual(four);
    expect(modelsFor('gemini', { ...PLANS, gemini: 'ultra_5x' })).toEqual(four);
    // 기존 무료·plus 요금제는 유지된다(기존 wizard.test.ts:61 호환).
    expect(modelsFor('gemini', { ...PLANS, gemini: 'free' })).toEqual(['gemini-4-hydrogen (무료)']);
    expect(modelsFor('gemini', { ...PLANS, gemini: 'plus' })).toEqual(['gemini-4-hydrogen', 'gemini-helium', 'gemini-4-neon (제한)']);
  });

  it('Claude·Codex·Copilot·DeepSeek·Grok 요금제별 모델 목록이 열려 있다', () => {
    expect(PLAN_CATALOG.claude.plans.find((p) => p.id === 'pro')?.models).toEqual(['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5']);
    for (const id of ['pro_500', 'pro_200', 'pro_100', 'plus'] as const) {
      const models = PLAN_CATALOG.codex.plans.find((p) => p.id === id)?.models ?? [];
      expect(models).toEqual(expect.arrayContaining(['GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.2 Mini']));
    }
    expect(PLAN_CATALOG.codex.plans.find((p) => p.id === 'pro_500')?.models).toContain('GPT-6.2 Astra (Ultrafast)');
    expect(PLAN_CATALOG.copilot.plans.find((p) => p.id === 'pro_plus')?.models).toEqual(['auto', 'gpt-5-mini', 'gpt-5.1', 'claude-sonnet-4.6', 'claude-opus-4.6']);
    expect(PLAN_CATALOG.deepseek.plans[0]?.models).toEqual(['deepseek-flash', 'deepseek-v4-pro', 'deepseek-ai/deepseek-v4.1-flash-1214', 'zai-org/glm-5.3-flash']);
    expect(PLAN_CATALOG.grok.plans[0]?.models).toEqual(['grok-4.6']);
  });

  it('recommendLocalSetupModel: 보유 요금제 기준 최고 성능 1순위와 후보 목록을 돌려준다', () => {
    const result = recommendLocalSetupModel(PLANS);
    expect(result.primary).toMatchObject({ aiKey: 'claude', cli: 'claude', model: 'Opus 5.5', effort: 'high', recommended: true });
    expect(result.candidates.map((c) => c.aiKey)).toEqual(['claude', 'codex', 'gemini']);
    expect(result.candidates.filter((c) => c.recommended)).toHaveLength(1);
    // Gemini Pro만 있으면 gemini-4-neon이 1순위.
    const geminiOnly = recommendLocalSetupModel({ claude: 'disabled', codex: 'disabled', gemini: 'pro', copilot: 'disabled', deepseek: 'disabled', grok: 'disabled' });
    expect(geminiOnly.primary).toMatchObject({ aiKey: 'gemini', cli: 'agy', model: 'gemini-4-neon' });
    // 전부 비활성이면 추천 없음.
    expect(recommendLocalSetupModel({ claude: 'disabled', codex: 'disabled', gemini: 'disabled' })).toEqual({ primary: null, candidates: [] });
  });

  it('setupModelScore: 성능 순위와 제한·무료 감점을 반영한다', () => {
    expect(setupModelScore('Opus 5.5')).toBeGreaterThan(setupModelScore('GPT-6.2 Sol'));
    expect(setupModelScore('gemini-4-neon')).toBeGreaterThan(setupModelScore('gemini-4-carbon'));
    expect(setupModelScore('gemini-4-carbon')).toBeGreaterThan(setupModelScore('gemini-4-hydrogen'));
    expect(setupModelScore('gemini-4-neon (제한)')).toBeLessThan(setupModelScore('gemini-4-hydrogen'));
  });

  it('canAdvanceSetupStep: 1=경로, 2=Head 가능 AI, 3=제목+Set-UP 모델', () => {
    const base = { name: 'WIZ', dirPath: 'C:\\Dev\\WIZ', plans: PLANS, setupModel: { cli: 'claude', model: 'Opus 5.5', effort: 'high' } } as const;
    expect(canAdvanceSetupStep(1, base)).toBe(true);
    expect(canAdvanceSetupStep(1, { ...base, dirPath: '  ' })).toBe(false);
    expect(canAdvanceSetupStep(2, base)).toBe(true);
    expect(canAdvanceSetupStep(2, { ...base, plans: { claude: 'disabled', codex: 'disabled', gemini: 'disabled' } })).toBe(false);
    expect(canAdvanceSetupStep(3, base)).toBe(true);
    expect(canAdvanceSetupStep(3, { ...base, name: ' ' })).toBe(false);
    expect(canAdvanceSetupStep(3, { ...base, setupModel: null })).toBe(false);
    expect(canAdvanceSetupStep(4, base)).toBe(true);
    expect(canAdvanceSetupStep(4, { ...base, setupModel: null })).toBe(false);
  });

  it('buildCreateRequest: setupModel을 함께 보내고 기존 호출은 하위 호환된다', () => {
    const withSetup = buildCreateRequest({
      mode: 'new', name: ' WIZ ', dirPath: ' C:\\Dev\\WIZ ', initGit: true, kitVersion: 'v1.0', plans: PLANS,
      topic: '', orgPreset: 'D', roles: [], setupModel: { cli: 'claude', model: 'Opus 5.5', effort: 'high' },
    });
    expect(withSetup).toMatchObject({ name: 'WIZ', dirPath: 'C:\\Dev\\WIZ', topic: '', orgPreset: 'D', roles: [], setupModel: { cli: 'claude', model: 'Opus 5.5', effort: 'high' } });
    const legacy = buildCreateRequest({ mode: 'new', name: 'OLD', dirPath: 'C:\\Dev\\OLD', initGit: false, kitVersion: 'v1.0', plans: PLANS, topic: '주제', orgPreset: 'A', roles: [{ rank: 'Head', dept: '지휘', cli: 'claude', model: 'Opus 5.5', effort: 'high' }] });
    expect(legacy).not.toHaveProperty('setupModel');
    expect(legacy.roles).toHaveLength(1);
  });
});

/* ───────────────────────── REQ-2 ───────────────────────── */

describe('TASK-267 REQ-2 — ProjectWizard 3단계 마법사', () => {
  beforeEach(() => {
    resetHarness();
  });

  it('상단 스텝퍼는 3단계(폴더 · 방식 → AI 요금제 → 제목 · Set-UP 모델)다', () => {
    expect(WIZARD_STEPS.map((s) => s.label)).toEqual(['폴더 · 방식', 'AI 요금제', '제목 · Set-UP 모델']);
    const html = renderToStaticMarkup(createElement(ProjectWizard, { fallbackPlans: PLANS, onCreated: () => undefined }));
    expect((html.match(/class="step-tab/g) ?? []).length).toBe(3);
    expect(html).toContain('단계 1 / 3 · 폴더 · 방식');
    expect(html).not.toContain('조직도 · 모델');
    expect(html).not.toContain('주제 입력');
  });

  it('1단계: IPC 미연결/needsSetup 기본값이면 임시 Set-UP 세션 안내 배지를 보여 준다', () => {
    const ui = mountWizard();
    expect(ui.has('생성 직후 임시 Set-UP 세션이 열려 기획·조직도를 안내합니다')).toBe(true);
    expect(ui.has('생성 방식')).toBe(true);
    expect(ui.has('새 프로젝트 만들기')).toBe(true);
    expect(ui.has('기존 프로젝트 열기')).toBe(true);
  });

  it('1단계: project:inspect-dir이 needsSetup=false면 "기존 조직도 발견 — 바로 입장" 안내를 바꾼다', async () => {
    const ipc = installIpc({
      ...defaultHandlers(),
      'project:inspect-dir': () => ({ hasHub: true, orgPreset: 'B', roles: [{ rank: 'Head', dept: 'PM', cli: 'agy', model: 'gemini-4-neon', effort: 'high' }], needsSetup: false }),
    });
    const ui = mountWizard();
    await ui.settle();
    expect(ipc.calls.some((c) => c.channel === 'project:inspect-dir')).toBe(true);
    expect(ui.has('기존 조직도가 감지되어 생성 즉시 프로젝트로 입장합니다')).toBe(true);
    expect(ui.has('생성 직후 임시 Set-UP 세션이 열려 기획·조직도를 안내합니다')).toBe(false);
  });

  it('1단계→2단계→3단계: 제목 입력 + 추천 배지 + 자유 선택 후 project:create에 setupModel 전달', async () => {
    const onCreated = vi.fn();
    const ipc = installIpc(defaultHandlers());
    const ui = mountWizard({ onCreated });
    await ui.settle();

    // 1 → 2: 경로가 있으면 다음 단계 가능
    await ui.click('다음 단계 →');
    expect(ui.has('단계 2 / 3 · AI 요금제')).toBe(true);
    expect(ui.has('AI별 개인 요금제')).toBe(true);

    // 2 → 3
    await ui.click('다음 단계 →');
    expect(ui.has('단계 3 / 3 · 제목 · Set-UP 모델')).toBe(true);
    expect(ui.has('Set-UP 담당 AI · 모델 선택')).toBe(true);
    expect(ipc.calls.some((c) => c.channel === 'setup-session:recommend')).toBe(true);
    // 1순위 추천 배지(Claude · Opus 5.5)가 보이고, 제목 입력란이 3단계에 있다.
    expect(ui.has('추천: Claude · Opus 5.5 (high)')).toBe(true);
    expect(findAll(ui.tree, (n) => n.props.id === 'wiz-name')).toHaveLength(1);

    // 추천 배지는 표시만 — 사용자가 다른 AI·모델로 자유롭게 바꾼다(Gemini → gemini-4-carbon).
    ui.change('wiz-setup-ai', 'gemini');
    ui.change('wiz-setup-model', 'gemini-4-carbon');
    const nameInput = findAll(ui.tree, (n) => n.props.id === 'wiz-name')[0]!;
    (nameInput.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'WIZ_DEMO' } });
    ui.change('wiz-setup-effort', 'medium');

    await ui.click('프로젝트 생성');
    const createCall = ipc.calls.find((c) => c.channel === 'project:create');
    expect(createCall).toBeDefined();
    expect(createCall?.request).toMatchObject({
      mode: 'new',
      name: 'WIZ_DEMO',
      topic: '',
      orgPreset: 'D',
      roles: [],
      setupModel: { cli: 'agy', model: 'gemini-4-carbon', effort: 'medium' },
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('추천 후보 칩을 클릭해도 자유롭게 모델이 바뀐다', async () => {
    const ipc = installIpc(defaultHandlers());
    const ui = mountWizard();
    await ui.settle();
    await ui.click('다음 단계 →');
    await ui.click('다음 단계 →');
    expect(findAll(ui.tree, (n) => n.type === 'button' && textOf(n.props.children).includes('Gemini · gemini-4-neon')).length).toBeGreaterThan(0);
    await ui.clickContaining('Gemini · gemini-4-neon');
    await ui.click('프로젝트 생성');
    const createCall = ipc.calls.find((c) => c.channel === 'project:create');
    expect(createCall?.request).toMatchObject({ setupModel: { cli: 'agy', model: 'gemini-4-neon', effort: 'high' } });
  });

  it('setup-session:recommend 실패/미연결 시 recommendLocalSetupModel 폴백을 그대로 쓴다', async () => {
    installIpc({
      ...defaultHandlers(),
      'setup-session:recommend': () => Promise.reject(new Error('IPC 없음')),
      'project:create': () => ({ ok: true, project: DEMO_PROJECT, error: null }),
    });
    const ui = mountWizard();
    await ui.settle();
    await ui.click('다음 단계 →');
    await ui.click('다음 단계 →');
    // 로컬 추천(Claude Max → Opus 5.5)이 그대로 표시된다.
    expect(ui.has('추천: Claude · Opus 5.5 (high)')).toBe(true);
  });

  it('기존 ROSTER.md가 있는 폴더는 inspect-dir의 orgPreset·roles를 project:create에 실어 보낸다', async () => {
    const existingRoles = [{ rank: 'Head' as const, dept: '지휘실', cli: 'agy' as const, model: 'gemini-4-neon', effort: 'high' }];
    const ipc = installIpc({
      ...defaultHandlers(),
      'project:inspect-dir': () => ({ hasHub: true, orgPreset: 'B', roles: existingRoles, needsSetup: false }),
    });
    const ui = mountWizard();
    await ui.settle();
    await ui.click('다음 단계 →');
    await ui.click('다음 단계 →');
    await ui.click('프로젝트 생성');
    const createCall = ipc.calls.find((c) => c.channel === 'project:create');
    expect(createCall?.request).toMatchObject({ orgPreset: 'B', roles: existingRoles });
  });
});

/* ───────────────────────── REQ-3 ───────────────────────── */

describe('TASK-267 REQ-3 — ModelSwitcher 전 모델 개방 · 즉시 전환(DEC-452) · SessionStage activeCli', () => {
  beforeEach(() => {
    resetHarness();
  });

  function mountSwitcher(props: Record<string, unknown> = {}) {
    resetHarness();
    const onRequest = vi.fn(async () => true);
    const baseProps = { cli: 'agy' as const, model: 'gemini-4-hydrogen', effort: 'medium', plans: PLANS, disabled: false, onRequest, ...props };
    const element = () => createElement(ModelSwitcher, baseProps);
    let tree = expand(element(), 'root') as Node;
    const rerender = () => {
      tree = expand(element(), 'root') as Node;
    };
    const selects = () => findAll(tree, (n) => n.type === 'select');
    return {
      onRequest,
      get tree() {
        return tree;
      },
      selects,
      changeAt(index: number, value: string) {
        const select = selects()[index];
        if (select === undefined) throw new Error(`select[${index}] 없음`);
        (select.props.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
        rerender();
      },
      button(label: string) {
        const found = findAll(tree, (n) => n.type === 'button' && textOf(n.props.children).trim() === label);
        return found[0];
      },
      click(label: string) {
        const btn = this.button(label);
        if (btn === undefined) throw new Error(`버튼 없음: ${label}`);
        (btn.props.onClick as () => void)();
        rerender();
      },
      has(text: string) {
        return textOf(tree).includes(text);
      },
    };
  }

  it('Gemini Pro 요금제에서 neon·carbon·helium·hydrogen 4종 모델과 모든 추론 강도를 노출한다', () => {
    const html = renderToStaticMarkup(createElement(ModelSwitcher, { cli: 'agy', model: 'gemini-4-neon', effort: 'high', plans: PLANS, disabled: false, onRequest: async () => true }));
    for (const model of ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen']) expect(html).toContain(`value="${model}"`);
    for (const effort of ['none', 'low', 'medium', 'high', 'xhigh', 'max']) expect(html).toContain(`<option value="${effort}"`);
    expect(html).toContain('모델 전환');
    expect(html).not.toContain('전환 요청');
    expect(html).not.toContain('민감 승인함 수동 승인 필요');
  });

  it('현재 활성 모델이 요금제 목록에 없으면 맨 앞에 보존한다', () => {
    const ui = mountSwitcher({ model: 'old-model' });
    const modelOptions = findAll(ui.selects()[0]!, (n) => n.type === 'option').map((n) => n.props.value);
    expect(modelOptions[0]).toBe('old-model');
    expect(modelOptions).toEqual(expect.arrayContaining(['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen']));
  });

  it('고비용 조합 선택 시 차단 문구·btn-danger 없이 중립 참고 칩("고비용 조합 · 즉시 전환")만 표시하고 클릭 즉시 요청한다', async () => {
    const ui = mountSwitcher();
    ui.changeAt(0, 'gemini-4-neon');
    ui.changeAt(1, 'xhigh');
    expect(ui.has('고비용 조합 · 즉시 전환')).toBe(true);
    expect(ui.has('민감 승인함 수동 승인 필요')).toBe(false);
    expect(ui.has('G-19 초고비용')).toBe(false);
    const btn = ui.button('모델 전환');
    expect(btn).toBeDefined();
    expect(String(btn?.props.className)).not.toContain('btn-danger');
    ui.click('모델 전환');
    await Promise.resolve();
    expect(ui.onRequest).toHaveBeenCalledTimes(1);
    expect(ui.onRequest).toHaveBeenCalledWith({ model: 'gemini-4-neon', effort: 'xhigh' });
  });

  it('일반 조합에서는 참고 칩이 보이지 않고 [모델 전환]이 비활성(변경 없음)이다', () => {
    const ui = mountSwitcher({ model: 'gemini-4-neon', effort: 'high' });
    expect(ui.has('고비용 조합 · 즉시 전환')).toBe(false);
    expect(ui.button('모델 전환')?.props.disabled).toBe(true);
  });

  it('ModelSwitcher.tsx: 차단성 문구·btn-danger 제거되고 [모델 전환] 라벨을 쓴다', () => {
    const tsx = src('components/session/ModelSwitcher.tsx');
    expect(tsx).toContain('모델 전환');
    expect(tsx).not.toContain('민감 승인함 수동 승인 필요');
    expect(tsx).not.toContain('G-19 초고비용');
    expect(tsx).not.toContain('btn-danger');
    expect(tsx).toContain('고비용 조합 · 즉시 전환');
    expect(tsx).not.toContain('전환 요청');
  });

  it('SessionStage.tsx는 ModelSwitcher에 권한대행 반영 cli={activeCli}를 전달한다', () => {
    const stage = src('components/session/SessionStage.tsx');
    expect(stage).toMatch(/<ModelSwitcher\b[^>]*\bcli=\{activeCli\}/);
    expect(stage).not.toMatch(/<ModelSwitcher\b[^>]*\bcli=\{role\.cli\}/);
  });
});

/* ───────────────────────── REQ-4 정적 가드 ───────────────────────── */

describe('TASK-267 REQ-4 — DEC-33 JSX 인라인 style= 0건', () => {
  it('ProjectWizard.tsx · ModelSwitcher.tsx · SessionStage.tsx에 인라인 style=이 없다', () => {
    for (const file of ['components/wizard/ProjectWizard.tsx', 'components/session/ModelSwitcher.tsx', 'components/session/SessionStage.tsx']) {
      const tsx = src(file);
      expect(tsx, file).not.toMatch(/\sstyle=\{/);
      expect(tsx, file).not.toMatch(/\sstyle="/);
    }
  });

  it('3단계 마법사 소스가 setup-session:recommend · recommendLocalSetupModel · setupModel · project:create를 사용한다', () => {
    const tsx = src('components/wizard/ProjectWizard.tsx');
    expect(tsx).toContain("setup-session:recommend");
    expect(tsx).toContain('recommendLocalSetupModel');
    expect(tsx).toContain('setupModel');
    expect(tsx).toContain("project:create");
    expect(tsx).toContain('project:inspect-dir');
    expect(tsx).toContain('needsSetup');
    expect(tsx).toContain('기존 조직도가 감지되어 생성 즉시 프로젝트로 입장합니다');
    expect(tsx).toContain('생성 직후 임시 Set-UP 세션이 열려 기획·조직도를 안내합니다');
    expect(tsx).toContain('추론 수준');
    expect(tsx).not.toContain('추론 강도');
    expect(tsx).toContain('실무(Body) · Head 대행 가능');
    expect(tsx).not.toContain('실무(Body) 역할만 맡습니다');

    const firstRun = src('components/setup/FirstRunSetup.tsx');
    expect(firstRun).toContain('실무(Body) · Head 대행 가능');
    expect(firstRun).not.toContain('실무(Body) 전용');
    expect(firstRun).toContain('시작하기');
    expect(firstRun).not.toMatch(/>\s*지휘실 입장\s*</);

    const setupModal = src('components/setup/ProjectSetupModal.tsx');
    expect(setupModal).toContain('라이브러리(코드·문서·표·이미지·PDF·WEB·3D 등 12종)');
    expect(setupModal).not.toContain('라이브러리(WEB·PDF·이미지·3D)');
  });
});
