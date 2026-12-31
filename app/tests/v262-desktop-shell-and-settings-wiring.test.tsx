/**
 * TASK-720 (`DEC-677` · `DEC-675` · `DEC-674` Wave 2-B):
 * 데스크톱 셸·설정 최종 통합 배선 회귀 TDD.
 * - PermissionModeDropdown + CustomPermissionModal 통합 + 고비용 모델 자동 전달 스위치
 * - 0프로젝트 빈 화면 3개 CTA + 좌하단 ⚙ 전역 설정 진입
 * - SettingsView 좌측 17개 탭 키보드 방향키(ArrowDown/ArrowUp/Home/End)
 * - guide(사용 가이드) 탭 선택 시 Studio 우측 도움말 사이드바 자동 숨김(타 탭 50% 반폭 유지)
 * - DRY-RUN 일상어화 + 상단 안내 배너·1클릭 해제, 359종 동적 표시, 민감 게이트 thead/th, 커스텀 테마 미적용 비활성 + 1단계 되돌리기
 * - ProjectManageModal unreadable 규칙 파일 편집 잠금 vs missing + 실제 저장 파일 수 안내
 * - useStudio 만료 승인 카드 유지([다시 요청]), Inspector 메모 [수정]·개발자 모드 OFF 숨김, OfficeView 첫 대화 CTA, OrgSidebar aria-current="page"
 * - DEC-33 정적 가드 (수정 허용 파일 인라인 style= 0건 · HEX 0건)
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge, GlobalAppSettings, ProjectSummary } from '../contracts/ipc-channels';
import type { GlobalData } from '../src/renderer/data/useGlobal';
import {
  DEFAULT_GLOBAL_SETTINGS,
  PERMISSION_MODE_OPTIONS,
  SESSION_PERMISSION_MODE_OPTIONS,
  isPermissionMode,
  permissionModeLabel,
} from '../src/renderer/logic/settings';
import { emptyChatView } from '../src/renderer/logic/chat-stream';
import { buildPresetCustomProfile } from '../src/renderer/logic/custom-permission-ui';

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
    useId: pick('useId', (() => 'v262-id') as never),
    useContext: pick('useContext', ((context: { _currentValue: unknown }) => (
      h.contexts.has(context) ? h.contexts.get(context) : context._currentValue
    )) as never),
  };
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyApprovalExpiredToView } from '../src/renderer/data/useStudio';
import { CustomPermissionModal } from '../src/renderer/components/common/CustomPermissionModal';
import { PermissionModeDropdown } from '../src/renderer/components/common/PermissionModeDropdown';
import { OfficeView } from '../src/renderer/components/office/OfficeView';
import { ProjectManageModal } from '../src/renderer/components/project/ProjectManageModal';
import { Inspector } from '../src/renderer/components/shell/Inspector';
import { OrgSidebar } from '../src/renderer/components/shell/OrgSidebar';
import { ProjectRail } from '../src/renderer/components/shell/ProjectRail';
import { ProjectHeaderBar, Studio } from '../src/renderer/components/shell/Studio';
import { SettingsView } from '../src/renderer/components/views/SettingsView';

interface El {
  type: unknown;
  props: Record<string, unknown>;
}

const isEl = (v: unknown): v is El => typeof v === 'object' && v !== null && 'type' in v && 'props' in v;

function findAll(node: unknown, test: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, test, out);
  } else if (isEl(node)) {
    if (test(node)) out.push(node);
    findAll(node.props.children, test, out);
  }
  return out;
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return isEl(node) ? textOf(node.props.children) : '';
}

const mountedInstances: { unmount(): void }[] = [];

function mountHooks<T>(renderFn: () => T) {
  const inst: Instance = { slots: [], index: 0, effects: [], cleanups: [] };
  let last: T;
  const runOnce = (): T => {
    inst.index = 0;
    inst.effects = [];
    h.current = inst;
    try {
      last = renderFn();
    } finally {
      h.current = null;
    }
    const pending = inst.effects;
    inst.effects = [];
    for (const fn of pending) fn();
    return last;
  };
  const render = (): T => {
    for (let i = 0; i < 8; i++) {
      h.dirty = false;
      runOnce();
      if (!h.dirty) break;
    }
    return last;
  };
  const settle = async (): Promise<T> => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await Promise.resolve();
      render();
    }
    return last;
  };
  const handle = {
    render,
    settle,
    get result() {
      return last;
    },
    unmount() {
      for (const cleanup of inst.cleanups) cleanup();
      inst.cleanups = [];
    },
  };
  mountedInstances.push(handle);
  return handle;
}

afterEach(() => {
  while (mountedInstances.length > 0) mountedInstances.pop()!.unmount();
  h.contexts.clear();
  vi.unstubAllGlobals();
});

const noop = () => undefined;

function makeGlobal(overrides: Partial<GlobalAppSettings> = {}): GlobalData {
  return {
    settings: { ...DEFAULT_GLOBAL_SETTINGS, ...overrides },
    quota: null,
    probedAt: null,
    probing: false,
    error: null,
    bgStatusMap: {},
    refreshBgStatus: noop,
    updateSettings: async () => null,
    setAwayMode: async () => null,
    shutdownProgress: null,
    startShutdown: async () => false,
    cancelShutdown: async () => false,
    probe: async () => true,
  };
}

const SAMPLE_PROJECT: ProjectSummary = {
  id: 'proj-720',
  name: 'Alpha Workspace',
  initials: 'AW',
  dirPath: 'C:\\Dev\\alpha',
  orgPreset: 'preset-a',
  kitVersion: '2.6.2',
  hasHub: true,
  hasGit: true,
  plans: DEFAULT_GLOBAL_SETTINGS.fallbackPlans,
  roles: [
    { rank: 'Head', dept: '기획 PM', cli: 'agy', model: 'Gemini 4 Neon', effort: 'high' },
    { rank: 'Body', dept: '프론트엔드', cli: 'claude', model: 'Sonnet 5.5', effort: 'medium' },
  ],
  lastOpenedAt: '2026-12-30T00:00:00.000Z',
  permissionMode: 'proactive',
};

describe('REQ-1: logic/settings custom 권한 통합 · useStudio 만료 승인 보존', () => {
  it('PERMISSION_MODE_OPTIONS·SESSION_PERMISSION_MODE_OPTIONS·isPermissionMode·permissionModeLabel이 custom을 지원한다', () => {
    expect(PERMISSION_MODE_OPTIONS.some((o) => o.id === 'custom')).toBe(true);
    expect(PERMISSION_MODE_OPTIONS.some((o) => o.id === 'full-access')).toBe(false);
    expect(SESSION_PERMISSION_MODE_OPTIONS.some((o) => o.id === 'custom')).toBe(true);
    expect(isPermissionMode('custom')).toBe(true);
    expect(isPermissionMode('full-access')).toBe(true);
    expect(permissionModeLabel('custom')).toBe('사용자지정 권한');
    expect(permissionModeLabel('custom', '내 안전 프리셋')).toBe('내 안전 프리셋');
  });

  it('applyApprovalExpiredToView는 만료된 승인 카드를 없애지 않고 expired 상태와 [다시 요청] 안내를 유지한다', () => {
    const base = {
      ...emptyChatView('IDLE_PROMPT'),
      openApprovals: ['ap-1'],
      items: [
        {
          kind: 'approval' as const,
          id: 'item-ap-1',
          at: '2026-12-30T10:00:00.000Z',
          turnId: 'turn-1',
          approvalId: 'ap-1',
          approvalKind: 'shell' as const,
          title: 'npm test',
          detail: '테스트 실행',
          toolName: 'bash',
          changes: [],
          allowed: ['allow', 'deny'] as const,
          gateRules: [],
          outcome: null,
        },
      ],
    };
    const next = applyApprovalExpiredToView(base, 'ap-1', '2026-12-30T10:05:00.000Z');
    expect(next.matched).toBe(true);
    expect(next.view.openApprovals).toEqual([]);
    const approvalItem = next.view.items.find((i) => i.kind === 'approval');
    expect(approvalItem?.kind === 'approval' && approvalItem.outcome).toBe('expired');
    const noticeItem = next.view.items.find((i) => i.kind === 'notice');
    expect(noticeItem?.kind === 'notice' && noticeItem.text).toContain('[다시 요청]');
  });
});

describe('REQ-2: PermissionModeDropdown + CustomPermissionModal · 고비용 스위치 · 17탭 키보드 · DRY-RUN 배너', () => {
  it('SettingsView 프로젝트 권한 카드가 PermissionModeDropdown·CustomPermissionModal·고비용 자동전달 스위치를 연동한다', () => {
    const onSave = vi.fn();
    const view = mountHooks(() =>
      SettingsView({
        scope: 'project',
        initialTab: 'project-general',
        policy: { enabled: true, dryRun: true, a1: true, a2: false, gates: [] },
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobal(),
        projectId: SAMPLE_PROJECT.id,
        projectName: SAMPLE_PROJECT.name,
        projectPermissionMode: 'proactive',
        projectCustomPermissionProfile: null,
        projectAllowHighCostAutoDispatch: false,
        onSaveProjectPermission: onSave,
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
      }) as unknown as El,
    );
    let tree = view.render();

    const dropdown = findAll(tree, (el) => el.type === PermissionModeDropdown)[0]!;
    expect(dropdown).toBeDefined();
    expect(dropdown.props.mode).toBe('proactive');
    expect(findAll(tree, (el) => el.type === CustomPermissionModal)).toHaveLength(0);

    // 드롭다운 편집 요청(미설정 선택 또는 ⚙ 톱니 클릭) → CustomPermissionModal 오픈
    (dropdown.props.onRequestEditCustom as () => void)();
    tree = view.render();
    const modal = findAll(tree, (el) => el.type === CustomPermissionModal)[0]!;
    expect(modal).toBeDefined();

    // 저장 시 custom 모드 + 프로필 + 고비용 체크박스 연동 전달
    const savedProfile = buildPresetCustomProfile('full-access', '내 커스텀');
    (modal.props.onSave as (p: typeof savedProfile) => void)(savedProfile);
    tree = view.render();
    expect(findAll(tree, (el) => el.type === CustomPermissionModal)).toHaveLength(0);
    expect(onSave).toHaveBeenCalledWith('custom', {
      customPermissionProfile: savedProfile,
      allowHighCostAutoDispatch: true,
    });

    // 하위 모드 고비용 모델 Opt-in 스위치 토글 검증
    const highCostSwitch = findAll(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '고비용 모델 지시서 자동 전달',
    )[0]!;
    expect(highCostSwitch.props.checked).toBe(false);
    (highCostSwitch.props.onChange as (e: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    expect(onSave).toHaveBeenLastCalledWith('proactive', { allowHighCostAutoDispatch: true });
  });

  it('SettingsView 좌측 17개 탭은 ArrowDown·ArrowUp·Home·End 키보드로 탐색된다', () => {
    const view = mountHooks(() =>
      SettingsView({
        scope: 'project',
        initialTab: 'project-general',
        policy: null,
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobal(),
        projectId: SAMPLE_PROJECT.id,
        projectName: SAMPLE_PROJECT.name,
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
      }) as unknown as El,
    );
    let tree = view.render();

    const getNav = () => findAll(tree, (el) => el.type === 'nav' && el.props.role === 'tablist')[0]!;
    const getTabs = () => findAll(getNav(), (el) => el.type === 'button' && el.props.role === 'tab');
    expect(getTabs()).toHaveLength(17);
    expect(getTabs()[0]!.props['aria-selected']).toBe(true);

    const press = (key: string) => {
      const preventDefault = vi.fn();
      (getNav().props.onKeyDown as (e: { key: string; preventDefault: () => void; target: null }) => void)({ key, preventDefault, target: null });
      expect(preventDefault).toHaveBeenCalled();
      tree = view.render();
    };

    press('ArrowDown');
    expect(getTabs()[1]!.props['aria-selected']).toBe(true);

    press('End');
    expect(getTabs()[16]!.props['aria-selected']).toBe(true);

    press('ArrowUp');
    expect(getTabs()[15]!.props['aria-selected']).toBe(true);

    press('Home');
    expect(getTabs()[0]!.props['aria-selected']).toBe(true);
  });

  it('SettingsView는 DRY-RUN 일상어·상단 배너·1클릭 해제, 359종, 민감 게이트 thead/th, system LocalAiPanel을 제공한다', () => {
    const onPolicy = vi.fn();
    const view = mountHooks(() =>
      SettingsView({
        scope: 'project',
        initialTab: 'project-general',
        policy: {
          enabled: true,
          dryRun: true,
          a1: true,
          a2: false,
          gates: [{ id: 'G-08', enabled: true, locked: false, label: '고위험 작업 확인' }],
        },
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobal(),
        projectId: SAMPLE_PROJECT.id,
        projectName: SAMPLE_PROJECT.name,
        onTheme: noop,
        onPolicy,
        onOpenSetup: noop,
      }) as unknown as El,
    );
    const tree = view.render();
    const banner = findAll(tree, (el) => el.props['data-testid'] === 'dryrun-warning-banner')[0]!;
    expect(banner).toBeDefined();
    expect(textOf(banner)).toContain('시뮬레이션 모드(안전)');
    const panelText = textOf(tree);
    expect(panelText).not.toContain('DRY-RUN');
    expect(panelText).not.toContain('A-1');
    expect(panelText).not.toContain('A-2');

    const disableBtn = findAll(banner, (el) => el.type === 'button')[0]!;
    (disableBtn.props.onClick as () => void)();
    expect(onPolicy).toHaveBeenCalledWith({ dryRun: false });

    const securityHtml = renderToStaticMarkup(
      createElement(SettingsView, {
        scope: 'global',
        initialTab: 'security',
        policy: {
          enabled: true,
          dryRun: true,
          a1: true,
          a2: false,
          gates: [{ id: 'G-08', enabled: true, locked: false, label: '고위험 작업 확인' }],
        },
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobal(),
        projectId: '',
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
      }),
    );
    expect(securityHtml).toContain('<thead><tr><th scope="col">번호</th><th scope="col">보호 내용</th><th scope="col">상태</th></tr></thead>');
    expect(securityHtml).not.toContain('하드 치명 6종');

    const labsHtml = renderToStaticMarkup(
      createElement(SettingsView, {
        scope: 'global',
        initialTab: 'labs',
        policy: null,
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobal(),
        projectId: '',
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
      }),
    );
    expect(labsHtml).toContain('359종');
    expect(labsHtml).not.toContain('162종');

    const systemHtml = renderToStaticMarkup(
      createElement(SettingsView, {
        scope: 'global',
        initialTab: 'system',
        policy: null,
        diagnose: null,
        theme: 'nocturne',
        global: makeGlobal(),
        projectId: '',
        onTheme: noop,
        onPolicy: noop,
        onOpenSetup: noop,
      }),
    );
    expect(systemHtml).toContain('로컬 AI');
  });

  it('0프로젝트 빈 화면에서 3개 1차 CTA가 보이고 좌하단 ⚙ 클릭 시 SettingsView(scope=global)가 열린다', () => {
    const outer = mountHooks(() =>
      Studio({
        projects: [],
        activeId: null,
        theme: 'nocturne',
        diagnose: null,
        global: makeGlobal(),
        onTheme: noop,
        onSelectProject: noop,
        onCreateProject: noop,
        onOpenSetup: noop,
        onProjectUpdated: noop,
        onProjectDeleted: noop,
      }) as unknown as El,
    );
    const remoteOnlyEl = outer.render();
    const inner = mountHooks(() => (remoteOnlyEl.type as (p: unknown) => unknown)(remoteOnlyEl.props) as El);
    let tree = inner.render();

    const emptyPanel = findAll(tree, (el) => typeof el.type === 'function' && el.type !== ProjectRail)[0]!;
    const emptyTree = (emptyPanel.type as (p: unknown) => unknown)(emptyPanel.props);
    const emptyText = textOf(emptyTree);
    expect(emptyText).toContain('+ 새 프로젝트 만들기');
    expect(emptyText).toContain('기존 폴더 불러오기');
    expect(emptyText).toContain('설정 도우미 열기');

    const rail = findAll(tree, (el) => el.type === ProjectRail)[0]!;
    (rail.props.onSettings as () => void)();
    tree = inner.render();

    const settingsEl = findAll(tree, (el) => el.props.scope === 'global' && el.props.projectId === '')[0]!;
    expect(settingsEl).toBeDefined();
    expect(settingsEl.props.initialTab).toBe('quota');
  });

  it('Studio에서 SettingsView guide 탭 선택 시 우측 도움말 사이드바가 자동 숨김된다', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      addEventListener: noop,
      removeEventListener: noop,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
    const outer = mountHooks(() =>
      Studio({
        projects: [SAMPLE_PROJECT],
        activeId: SAMPLE_PROJECT.id,
        theme: 'nocturne',
        diagnose: null,
        global: makeGlobal(),
        initialSettingsTab: 'quota',
        onTheme: noop,
        onSelectProject: noop,
        onCreateProject: noop,
        onOpenSetup: noop,
        onProjectUpdated: noop,
        onProjectDeleted: noop,
      }) as unknown as El,
    );
    const localStudioEl = outer.render();
    const inner = mountHooks(() => (localStudioEl.type as (p: unknown) => unknown)(localStudioEl.props) as El);
    let tree = inner.render();

    const mainEl = () => findAll(tree, (el) => el.type === 'main')[0]!;
    const settingsEl = () => findAll(tree, (el) => el.props.onActiveTabChange !== undefined)[0]!;
    const helperSidebar = () => findAll(tree, (el) => el.props.variant === 'sidebar');

    expect(helperSidebar()).toHaveLength(1);
    expect(String(mainEl().props.className)).toContain('with-helper');

    (settingsEl().props.onActiveTabChange as (tab: string) => void)('guide');
    tree = inner.render();

    expect(helperSidebar()).toHaveLength(0);
    expect(String(mainEl().props.className)).not.toContain('with-helper');
    expect(String(mainEl().props.className)).toContain('full-wide');
  });
});

describe('REQ-2: ProjectManageModal · Inspector · OfficeView · OrgSidebar · ProjectHeaderBar', () => {
  it('ProjectManageModal은 unreadable 규칙 파일을 편집 잠금하고 경고하며, 공통 규칙 저장 시 실제 파일 수를 안내한다', async () => {
    vi.stubGlobal('window', {
      addEventListener: noop,
      removeEventListener: noop,
    });
    const fakeIpc = {
      invoke: vi.fn(async (channel: string) => {
        if (channel === 'project:rules-read') {
          return {
            ok: true,
            commonRules: '공통 규칙 본문',
            files: {
              'START.md': '# START',
              'GEMINI.md': null,
              'CLAUDE.md': null,
              'GPT.md': '# GPT',
              'DEEPSEEK.md': null,
              'GROK.md': null,
            },
            missing: ['GEMINI.md'],
            unreadable: ['CLAUDE.md'],
            error: null,
          };
        }
        if (channel === 'project:rules-write') {
          return { ok: true, updatedFiles: ['START.md', 'GPT.md', 'AGENTS.md'], error: null };
        }
        return {};
      }),
      send: noop,
      on: () => noop,
    } as unknown as AiStroIpcBridge;
    vi.stubGlobal('aiStro', { ipc: fakeIpc });

    const view = mountHooks(() =>
      ProjectManageModal({
        project: SAMPLE_PROJECT,
        slotUse: null,
        initialTab: 'rules',
        globalPlans: DEFAULT_GLOBAL_SETTINGS.fallbackPlans,
        onClose: noop,
        onUpdated: noop,
        onDeleted: noop,
      }) as unknown as El,
    );
    view.render();
    let tree = await view.settle();

    // 공통 규칙 저장 → 실제 저장된 3개 파일 수 안내
    const saveCommonBtn = findAll(tree, (el) => el.type === 'button' && textOf(el) === '공통 규칙 저장')[0]!;
    await (saveCommonBtn.props.onClick as () => Promise<void>)();
    tree = await view.settle();
    expect(textOf(tree)).toContain('공통 규칙을 3개 지침 파일에 반영했습니다.');

    // CLAUDE.md(unreadable) 탭 선택 → 편집 잠금 + 경고
    const claudeTab = findAll(tree, (el) => el.type === 'button' && el.props.role === 'tab' && textOf(el) === 'CLAUDE.md')[0]!;
    (claudeTab.props.onClick as () => void)();
    tree = view.render();
    expect(textOf(tree)).toContain('읽기 불가 — 편집 잠금');
    const claudeEditor = findAll(tree, (el) => el.type === 'textarea')[0]!;
    expect(claudeEditor.props.disabled).toBe(true);
    const claudeSaveBtn = findAll(tree, (el) => el.type === 'button' && textOf(el) === 'CLAUDE.md 저장')[0]!;
    expect(claudeSaveBtn.props.disabled).toBe(true);

    // GEMINI.md(missing) 탭 선택 → 새로 생성 가능(잠기지 않음)
    const geminiTab = findAll(tree, (el) => el.type === 'button' && el.props.role === 'tab' && textOf(el) === 'GEMINI.md')[0]!;
    (geminiTab.props.onClick as () => void)();
    tree = view.render();
    expect(textOf(tree)).toContain('파일 없음 — 저장하면 새로 만듭니다');
    const geminiEditor = findAll(tree, (el) => el.type === 'textarea')[0]!;
    expect(geminiEditor.props.disabled).toBe(false);
  });

  it('ProjectHeaderBar·Inspector·OfficeView·OrgSidebar의 커스텀 권한·접근성·일상어 배선이 동작한다', () => {
    const customProfile = buildPresetCustomProfile('proactive', '내 맞춤 안전');
    const headerHtml = renderToStaticMarkup(
      createElement(ProjectHeaderBar, {
        projectName: SAMPLE_PROJECT.name,
        effectiveProjectPermissionMode: 'custom',
        defaultPermissionMode: 'proactive',
        customPermissionProfile: customProfile,
        hasFullAccess: false,
        awayActive: false,
        onSelectMode: noop,
        onRequestEditCustom: noop,
        onRequestFullAccess: noop,
        onDowngradeToProactive: noop,
      }),
    );
    expect(headerHtml).toContain('내 맞춤 안전');

    const inspectorHtml = renderToStaticMarkup(
      createElement(Inspector, {
        session: null,
        queue: [],
        queueCap: 0,
        contracts: [{ id: 'C-02', version: '3.26.0', ok: true }],
        gates: [{ gateId: 'g1', ruleId: 'G-07', sessionId: null, summary: '계약 불일치', dryRun: false, openedAt: '' }],
        switches: [],
        previews: [],
        newPreviewPaths: new Set(),
        dispatch: {
          issued: [],
          roles: [],
          plans: DEFAULT_GLOBAL_SETTINGS.fallbackPlans,
          conditions: { claude: 'fresh', codex: 'fresh', agy: 'fresh', copilot: 'fresh', deepseek: 'fresh', grok: 'fresh' },
          allowAutoHighCost: false,
          quota: null,
          onConfirm: async () => ({ ok: true, error: null }),
          onDismiss: noop,
        },
        onApprovals: noop,
        onPreview: noop,
        developerMode: false,
      }),
    );
    expect(inspectorHtml).toContain('안전 확인 대기');
    expect(inspectorHtml).not.toContain('계약서 감시');
    expect(inspectorHtml).not.toContain('G-07 ·');

    const sessions = [
      { key: 'role-0', title: '기획 PM · Gemini', role: SAMPLE_PROJECT.roles[0]!, sessionId: 's-0' },
      { key: 'role-1', title: '프론트엔드 · Claude', role: SAMPLE_PROJECT.roles[1]!, sessionId: 's-1' },
    ];
    const officeHtml = renderToStaticMarkup(
      createElement(OfficeView, {
        sessions,
        chats: { 'role-0': emptyChatView('IDLE_PROMPT'), 'role-1': emptyChatView('IDLE_PROMPT') },
        states: { 'role-0': 'IDLE_PROMPT', 'role-1': 'IDLE_PROMPT' },
        quota: null,
        settings: DEFAULT_GLOBAL_SETTINGS,
        theme: 'nocturne',
        selectedKey: 'role-0',
        dryRun: true,
        onSelect: noop,
      }),
    );
    expect(officeHtml).toContain('Head(기획자)와 첫 대화 시작하기');
    expect(officeHtml).toContain('시뮬레이션 모드(안전)');
    expect(officeHtml).not.toContain('DRY-RUN');
    expect(officeHtml).not.toContain('야외 묘지');

    const sidebarHtml = renderToStaticMarkup(
      createElement(OrgSidebar, {
        project: SAMPLE_PROJECT,
        sessions,
        chats: {},
        states: {},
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
        onManualFailover: noop,
      }),
    );
    expect(sidebarHtml).toContain('aria-current="page"');
    expect(sidebarHtml).not.toContain('aria-label="Head 더보기 메뉴"');
    expect(sidebarHtml).not.toContain('aria-current="true"');
  });
});

describe('REQ-3: DEC-33 정적 가드 (수정 대상 파일 인라인 style= · 하드코딩 HEX 0건)', () => {
  it('수정 허용 렌더러 TSX·CSS 파일에 JSX 인라인 style= 및 하드코딩 HEX 색상이 0건이다', () => {
    const targets = [
      'src/renderer/styles/index.css',
      'src/renderer/App.tsx',
      'src/renderer/components/shell/Studio.tsx',
      'src/renderer/components/views/SettingsView.tsx',
      'src/renderer/components/shell/OrgSidebar.tsx',
      'src/renderer/components/shell/Inspector.tsx',
      'src/renderer/components/office/OfficeView.tsx',
      'src/renderer/components/project/ProjectManageModal.tsx',
    ];
    for (const rel of targets) {
      const content = readFileSync(resolve(__dirname, '..', rel), 'utf8');
      if (rel.endsWith('.tsx')) {
        expect(content, `${rel}: 인라인 style= 위반`).not.toMatch(/\bstyle=\{\{/);
      }
      expect(content, `${rel}: 하드코딩 HEX 색상 위반`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
