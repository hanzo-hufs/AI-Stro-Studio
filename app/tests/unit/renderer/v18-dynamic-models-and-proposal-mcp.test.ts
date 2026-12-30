/**
 * TASK-358 (DEC-505 · DEC-502): 동적 모델 병합·분류 유틸 + ModelSwitcher 직접 모델 ID 입력 +
 * RoleProposalCard "연결 예정 MCP" 배지 단위 테스트.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DynamicModelCatalogPayload,
  GlobalAppSettings,
  PersonalPlansConfig,
  ProjectRoleSpec,
  RoleProposalPayload,
} from '../../../contracts/ipc-channels';
import { BotInspector } from '../../../src/renderer/components/office/BotInspector';
import { RoleProposalCard } from '../../../src/renderer/components/project/RoleProposalCard';
import { ModelSwitcher } from '../../../src/renderer/components/session/ModelSwitcher';
import { SessionStage } from '../../../src/renderer/components/session/SessionStage';
import { mapDynamicModelCatalog } from '../../../src/renderer/data/useStudio';
import { emptyChatView } from '../../../src/renderer/logic/chat-stream';
import {
  classifyDynamicModelTier,
  isDynamicHighCostModel,
  mergeDynamicModelOptions,
  normalizeCustomModelId,
} from '../../../src/renderer/logic/dynamic-models';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');

/* ───────────────────────── 최소 React 훅 하네스 ───────────────────────── */

const stateStore = new Map<string, unknown>();
let pathParts: string[] = [];
let hookIndex = 0;

const resetHarness = () => {
  stateStore.clear();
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
    useId: () => 'v18-test-id',
    useEffect: () => undefined,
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

const PLANS: PersonalPlansConfig = {
  claude: 'max',
  codex: 'plus',
  gemini: 'pro',
  copilot: 'disabled',
  deepseek: 'disabled',
  grok: 'disabled',
};

const HEAD: ProjectRoleSpec = { rank: 'Head', dept: '지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'high' };
const DEV: ProjectRoleSpec = { rank: 'Body', dept: '코어 개발팀', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' };
const ROLES: readonly ProjectRoleSpec[] = [HEAD, DEV];

function makeRestructureProposal(patch: Partial<RoleProposalPayload> = {}): RoleProposalPayload {
  return {
    proposalId: 'prop-mcp-1',
    proposedBy: 'head',
    reason: 'UI 검증을 분리해 처리합니다.',
    role: { rank: 'Body', dept: 'UI 검증팀', cli: 'agy', model: 'gemini-helium', effort: 'medium' },
    status: 'pending',
    createdAt: '2026-12-20T00:00:00Z',
    kind: 'split',
    title: 'UI 검증팀 분리',
    beforeRoles: ROLES,
    afterRoles: [...ROLES, { rank: 'Body', dept: 'UI 검증팀', cli: 'agy', model: 'gemini-helium', effort: 'medium' }],
    effects: ['병렬 검증 속도 향상'],
    tradeoffs: ['추가 토큰 사용'],
    ...patch,
  };
}

function mountSwitcher(props: Record<string, unknown> = {}) {
  resetHarness();
  const onRequest = vi.fn(async () => true);
  const baseProps = {
    cli: 'agy' as const,
    model: 'gemini-4-hydrogen',
    effort: 'medium',
    plans: PLANS,
    disabled: false,
    onRequest,
    ...props,
  };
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
    changeSelect(index: number, value: string) {
      const sel = selects()[index];
      if (!sel) throw new Error(`select[${index}] 없음`);
      (sel.props.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
      rerender();
    },
    customInput() {
      return findAll(tree, (n) => n.type === 'input' && n.props['aria-label'] === '직접 모델 ID')[0];
    },
    typeCustom(value: string) {
      const input = this.customInput();
      if (!input) throw new Error('직접 모델 ID 입력창 없음');
      (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
      rerender();
    },
    button(label: string) {
      return findAll(tree, (n) => n.type === 'button' && textOf(n.props.children).trim() === label)[0];
    },
    click(label: string) {
      const btn = this.button(label);
      if (!btn) throw new Error(`버튼 없음: ${label}`);
      (btn.props.onClick as () => void)();
      rerender();
    },
    has(text: string) {
      return textOf(tree).includes(text);
    },
  };
}

/* ───────────────────────── 1. dynamic-models.ts ───────────────────────── */

describe('TASK-358 REQ-1 — dynamic-models.ts 순수 유틸', () => {
  it('classifyDynamicModelTier: flagship / light / high / standard 등급을 정확히 분류한다', () => {
    expect(classifyDynamicModelTier('claude', 'claude-opus-5-5')).toBe('flagship');
    expect(classifyDynamicModelTier('codex', 'GPT-6.2 Astra (Ultrafast)')).toBe('flagship');
    expect(classifyDynamicModelTier('agy', 'orchestrator-v2')).toBe('flagship');
    expect(classifyDynamicModelTier('agy', 'gemini-ultra-preview')).toBe('flagship');
    expect(classifyDynamicModelTier('claude', 'model-pro-max')).toBe('flagship');

    expect(classifyDynamicModelTier('deepseek', 'deepseek-flash')).toBe('light');
    expect(classifyDynamicModelTier('codex', 'gpt-6-mini')).toBe('light');
    expect(classifyDynamicModelTier('agy', 'gemini-lite')).toBe('light');
    expect(classifyDynamicModelTier('claude', 'Haiku 5.5')).toBe('light');
    expect(classifyDynamicModelTier('codex', 'codex-fast')).toBe('light');

    expect(classifyDynamicModelTier('agy', 'gemini-4-neon')).toBe('high');
    expect(classifyDynamicModelTier('agy', 'gemini-4-carbon')).toBe('high');
    expect(classifyDynamicModelTier('claude', 'Sonnet 5.5')).toBe('high');
    expect(classifyDynamicModelTier('deepseek', 'deepseek-v4-pro')).toBe('high');
    expect(classifyDynamicModelTier('codex', 'codex-5')).toBe('high');

    expect(classifyDynamicModelTier('agy', 'gemini-helium')).toBe('standard');
    expect(classifyDynamicModelTier('agy', 'unknown-next-gen-42')).toBe('standard');
    expect(classifyDynamicModelTier('agy', '   ')).toBe('standard');
  });

  it('isDynamicHighCostModel: G-19 보수(fail-closed) 판정을 수행한다', () => {
    expect(isDynamicHighCostModel('agy', 'gemini-helium', 'medium')).toBe(false);
    expect(isDynamicHighCostModel('agy', 'gemini-helium', null)).toBe(false);
    expect(isDynamicHighCostModel('agy', 'gemini-helium', 'xhigh')).toBe(true);
    expect(isDynamicHighCostModel('agy', 'gemini-helium', 'max')).toBe(true);
    expect(isDynamicHighCostModel('agy', 'unknown-ultra-v9', 'low')).toBe(true);
    expect(isDynamicHighCostModel('claude', 'Opus 5.5', 'low')).toBe(true);
    expect(isDynamicHighCostModel('codex', 'GPT-6.2 Astra', 'medium')).toBe(true);
  });

  it('normalizeCustomModelId: 유효/무효/공백/제어문자/길이 제한 및 gemini-4-helium 정규화', () => {
    expect(normalizeCustomModelId('  gemini-4-neon-high  ')).toBe('gemini-4-neon-high');
    expect(normalizeCustomModelId('openai/gpt-5.2:beta_1')).toBe('openai/gpt-5.2:beta_1');
    expect(normalizeCustomModelId('gemini-4-helium')).toBe('gemini-helium');
    expect(normalizeCustomModelId('  gemini-4-helium-preview ')).toBe('gemini-helium-preview');

    expect(normalizeCustomModelId('')).toBeNull();
    expect(normalizeCustomModelId('   ')).toBeNull();
    expect(normalizeCustomModelId('bad model id')).toBeNull();
    expect(normalizeCustomModelId('bad\nmodel')).toBeNull();
    expect(normalizeCustomModelId('bad\u0000model')).toBeNull();
    expect(normalizeCustomModelId('model;rm -rf /')).toBeNull();
    expect(normalizeCustomModelId('a'.repeat(80))).toBe('a'.repeat(80));
    expect(normalizeCustomModelId('a'.repeat(81))).toBeNull();
  });

  it('mergeDynamicModelOptions: dynamicModels 존재 시 currentModel → dynamicModels → baseModels 순으로 중복 제거 병합하고, 비어 있으면 baseModels를 유지한다', () => {
    expect(
      mergeDynamicModelOptions(
        ['gemini-4-neon', 'gemini-helium'],
        ['gemini-helium', 'gemini-5-alpha', '  ', 'gemini-5-alpha'],
        'custom-active',
      ),
    ).toEqual(['custom-active', 'gemini-helium', 'gemini-5-alpha', 'gemini-4-neon']);

    expect(mergeDynamicModelOptions(['a', 'b'], ['c', 'a'], '   ')).toEqual(['c', 'a', 'b']);
    expect(mergeDynamicModelOptions(['a', 'b'], ['b', 'c'])).toEqual(['b', 'c', 'a']);
    expect(mergeDynamicModelOptions(['a', 'b'], [], 'custom')).toEqual(['custom', 'a', 'b']);
  });
});

/* ───────────────────────── 2. ModelSwitcher.tsx ───────────────────────── */

describe('TASK-358 REQ-2 — ModelSwitcher 동적 병합 및 직접 모델 ID 입력', () => {
  beforeEach(() => {
    resetHarness();
  });

  it('dynamicModels prop으로 전달한 신규 모델이 중복 제거되어 드롭다운에 표시된다', () => {
    const html = renderToStaticMarkup(
      createElement(ModelSwitcher, {
        cli: 'agy',
        model: 'gemini-4-hydrogen',
        effort: 'medium',
        plans: PLANS,
        disabled: false,
        dynamicModels: ['gemini-4-neon', 'gemini-5-preview'],
        onRequest: async () => true,
      }),
    );
    expect(html).toContain('value="gemini-5-preview"');
    expect(html).toContain('value="__custom__"');
    expect(html).toContain('직접 모델 ID 입력…');
    expect(html.match(/value="gemini-4-neon"/g)).toHaveLength(1);
  });

  it('직접 모델 ID 입력… 선택 시 인라인 입력창을 띄우고 무효 입력에서는 전환 버튼을 비활성화한다', () => {
    const ui = mountSwitcher();
    expect(ui.customInput()).toBeUndefined();

    ui.changeSelect(0, '__custom__');
    expect(ui.customInput()).toBeDefined();
    expect(ui.customInput()?.props.placeholder).toBe('예: gemini-4-neon-high');
    expect(ui.button('모델 전환')?.props.disabled).toBe(true);

    ui.typeCustom('invalid model id!');
    expect(ui.button('모델 전환')?.props.disabled).toBe(true);
    expect(ui.has('모델 ID 형식을 확인하세요')).toBe(true);

    ui.click('취소');
    expect(ui.customInput()).toBeUndefined();
  });

  it('유효한 커스텀 모델 ID 입력 시 gemini-4-helium 정규화 후 [모델 전환] 요청을 보낸다', async () => {
    const ui = mountSwitcher();
    ui.changeSelect(0, '__custom__');
    ui.typeCustom('  gemini-4-helium-preview  ');
    expect(ui.button('모델 전환')?.props.disabled).toBe(false);

    ui.click('모델 전환');
    await Promise.resolve();
    expect(ui.onRequest).toHaveBeenCalledTimes(1);
    expect(ui.onRequest).toHaveBeenCalledWith({ model: 'gemini-helium-preview', effort: 'medium' });
  });

  it('커스텀 flagship 모델 입력 시 중립 고비용 배지("고비용 조합 · 즉시 전환")가 표시된다', () => {
    const ui = mountSwitcher();
    ui.changeSelect(0, '__custom__');
    ui.typeCustom('gemini-ultra-preview');
    expect(ui.has('고비용 조합 · 즉시 전환')).toBe(true);
    expect(ui.button('모델 전환')?.props.disabled).toBe(false);
  });
});

/* ───────────────────────── 3. RoleProposalCard.tsx ───────────────────────── */

describe('TASK-358 REQ-3 — RoleProposalCard "연결 예정 MCP" 배지', () => {
  it('mcpServerIds가 있는 조직 개편 제안에서 "연결 예정 MCP" 영역과 서버 ID 배지를 렌더링한다', () => {
    const proposal = makeRestructureProposal({ mcpServerIds: ['playwright', 'github-mcp'] });
    const html = renderToStaticMarkup(
      createElement(RoleProposalCard, {
        proposals: [proposal],
        roles: ROLES,
        plans: PLANS,
        onDecide: async () => null,
      }),
    );
    expect(html).toContain('aria-label="연결 예정 MCP"');
    expect(html).toContain('연결 예정 MCP');
    expect(html).toContain('playwright');
    expect(html).toContain('github-mcp');
    expect(html).toContain('승인 시 해당 MCP가 전역 설정에서 활성화됩니다.');
  });

  it('mcpServerIds가 없거나 비어 있으면 "연결 예정 MCP" 영역을 렌더링하지 않는다', () => {
    const withoutMcp = makeRestructureProposal();
    const emptyMcp = makeRestructureProposal({ mcpServerIds: [] });

    for (const proposal of [withoutMcp, emptyMcp]) {
      const html = renderToStaticMarkup(
        createElement(RoleProposalCard, {
          proposals: [proposal],
          roles: ROLES,
          plans: PLANS,
          onDecide: async () => null,
        }),
      );
      expect(html).not.toContain('연결 예정 MCP');
      expect(html).not.toContain('aria-label="연결 예정 MCP"');
    }
  });
});

/* ───────────────────────── 4. DEC-33 정적 가드 ───────────────────────── */

describe('TASK-358 REQ-4 — DEC-33 style= 0건 가드', () => {
  it('신규·수정 파일에 style= 문자열이 없다', () => {
    for (const rel of [
      'logic/dynamic-models.ts',
      'components/session/ModelSwitcher.tsx',
      'components/project/RoleProposalCard.tsx',
      'data/useStudio.ts',
      'components/shell/Studio.tsx',
      'components/session/SessionStage.tsx',
      'components/office/BotInspector.tsx',
    ]) {
      expect(src(rel), rel).not.toMatch(/style=/);
    }
  });
});

/* ───────────────────────── 5. TASK-360 동적 모델 카탈로그 연동 ───────────────────────── */

describe('TASK-360 — model:catalog 렌더러 연동', () => {
  it('mapDynamicModelCatalog: 응답을 공급자별 모델 ID 배열 맵으로 변환하고 빈/누락 응답을 안전하게 처리한다', () => {
    const payload: DynamicModelCatalogPayload = {
      updatedAt: '2026-12-20T00:00:00.000Z',
      providers: {
        agy: [
          { id: 'gemini-5-alpha', tier: 'standard', highCost: false },
          { id: 'gemini-5-ultra', tier: 'flagship', highCost: true },
        ],
        claude: [{ id: 'claude-sonnet-6', tier: 'high', highCost: false }],
        codex: [],
      },
    };
    expect(mapDynamicModelCatalog(payload)).toEqual({
      agy: ['gemini-5-alpha', 'gemini-5-ultra'],
      claude: ['claude-sonnet-6'],
    });
    expect(mapDynamicModelCatalog(null)).toEqual({});
    expect(mapDynamicModelCatalog(undefined)).toEqual({});
    expect(mapDynamicModelCatalog({ updatedAt: null, providers: {} })).toEqual({});
  });

  it('useStudio 소스가 model:catalog 초기 조회·refreshModelCatalog·실패 빈 폴백·Studio 전달 계약을 유지한다', () => {
    const useStudioSrc = src('data/useStudio.ts');
    const studioSrc = src('components/shell/Studio.tsx');
    expect(useStudioSrc).toContain(".invoke('model:catalog', {})");
    expect(useStudioSrc).toContain("ipc.invoke('model:catalog', forceRefresh === undefined ? {} : { forceRefresh })");
    expect(useStudioSrc).toContain('mapDynamicModelCatalog(res)');
    expect(useStudioSrc).toContain('setDynamicModelsByCli({})');
    expect(useStudioSrc).toContain('dynamicModelsByCli,');
    expect(useStudioSrc).toContain('refreshModelCatalog,');
    expect(studioSrc.match(/dynamicModelsByCli=\{data\.dynamicModelsByCli\}/g)).toHaveLength(2);
  });

  it('SessionStage: dynamicModelsByCli를 activeCli 기준 ModelSwitcher 옵션으로 전달하고 생략 시에도 안전하다', () => {
    const session = { key: 'role-0', title: '지휘실 · AGY', role: HEAD, sessionId: 'sid-1' };
    const baseProps = {
      projectName: 'AI-Stro',
      session,
      view: emptyChatView('IDLE_PROMPT'),
      surface: 'chat' as const,
      terminalId: null,
      state: 'IDLE_PROMPT' as const,
      loadingMore: false,
      plans: PLANS,
      ipc: null,
      theme: 'dark',
      selectedPreviewPath: null,
      demo: true,
      onSend: () => true,
      onStart: () => undefined,
      onInterrupt: () => undefined,
      onClose: () => undefined,
      onNewChat: () => undefined,
      onSwitchSurface: () => undefined,
      onDecide: () => undefined,
      onLoadMore: () => undefined,
      onModelSwitch: async () => true,
      onOpenMedia: () => undefined,
    };

    const withDynamic = renderToStaticMarkup(
      createElement(SessionStage, {
        ...baseProps,
        dynamicModelsByCli: { agy: ['gemini-6-live'], claude: ['claude-should-not-leak'] },
      }),
    );
    expect(withDynamic).toContain('value="gemini-6-live"');
    expect(withDynamic).not.toContain('value="claude-should-not-leak"');

    const withoutDynamic = renderToStaticMarkup(createElement(SessionStage, baseProps));
    expect(withoutDynamic).not.toContain('value="gemini-6-live"');
  });

  it('BotInspector: dynamicModelsByCli를 role.cli 기준 ModelSwitcher 옵션으로 전달하고 생략 시에도 안전하다', () => {
    const session = { key: 'role-0', title: '지휘실 · AGY', role: HEAD, sessionId: 'sid-1' };
    const settings = {
      quotaTiredMaxPct: 30,
      quotaOverheatedMaxPct: 10,
      officeAnimation: 'static',
    } as GlobalAppSettings;
    const baseProps = {
      session,
      view: emptyChatView('IDLE_PROMPT'),
      state: 'IDLE_PROMPT' as const,
      quota: undefined,
      settings,
      plans: PLANS,
      onOpenChat: () => undefined,
      onModelSwitch: async () => true,
      onClose: () => undefined,
    };

    const withDynamic = renderToStaticMarkup(
      createElement(BotInspector, {
        ...baseProps,
        dynamicModelsByCli: { agy: ['gemini-6-inspector'], claude: ['claude-other'] },
      }),
    );
    expect(withDynamic).toContain('value="gemini-6-inspector"');
    expect(withDynamic).not.toContain('value="claude-other"');

    const withoutDynamic = renderToStaticMarkup(createElement(BotInspector, baseProps));
    expect(withoutDynamic).not.toContain('value="gemini-6-inspector"');
  });
});
