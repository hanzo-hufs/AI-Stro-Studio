/**
 * TASK-656 (DEC-643): 프로젝트 내보내기/불러오기 렌더러 UI — 순수 로직 · 마법사 3단계 불러오기 · 관리 모달 내보내기.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary, ProjectTransferManifest, ProjectTransferProgress } from '../../contracts/ipc-channels';
import { ProjectManageModal } from '../../src/renderer/components/project/ProjectManageModal';
import { ProjectWizard } from '../../src/renderer/components/wizard/ProjectWizard';
import {
  defaultImportNames,
  evaluateBundleVersionCompat,
  exportStartBlockReason,
  formatTransferBytes,
  importInspectBlockReason,
  importTargetBlockReason,
  isImportedProject,
  isSafeImportFolderName,
  sanitizeImportFolderName,
  transferPhaseLabel,
} from '../../src/renderer/logic/project-transfer';

vi.mock('../../src/renderer/components/common/useDialog', () => ({ useDialog: () => undefined }));

/* ───────── 최소 React 훅 하네스(v15-wizard-and-model-switch와 같은 방식) ───────── */

const stateStore = new Map<string, unknown>();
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
    useRef: (initial: unknown) => (harness ? { current: initial } : react.useRef(initial)),
    useId: () => (harness ? 'test-id' : react.useId()),
    useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!harness) return react.useEffect(fn, deps);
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

function mount(element: () => ReactElement) {
  harness = true;
  let tree = expand(element(), 'root');
  const rerender = () => { tree = expand(element(), 'root'); };
  const settle = async () => {
    for (let round = 0; round < 10; round += 1) {
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
      const batch = pendingEffects;
      pendingEffects = [];
      for (const effect of batch) {
        const prev = effectSlots.get(effect.key);
        if (prev?.deps !== undefined && effect.deps !== undefined && prev.deps.every((v, i) => Object.is(v, effect.deps![i]))) continue;
        prev?.cleanup?.();
        effectSlots.set(effect.key, { deps: effect.deps, cleanup: effect.fn() });
      }
      rerender();
    }
  };
  const button = (label: string) => {
    const found = findAll(tree, (n) => n.type === 'button' && textOf(n.props.children).includes(label))[0];
    if (found === undefined) throw new Error(`버튼을 찾지 못함: ${label}`);
    return found;
  };
  return {
    settle,
    button,
    has: (text: string) => textOf(tree).includes(text),
    find: (pred: (n: Node) => boolean) => findAll(tree, pred),
    async click(label: string) {
      const target = button(label);
      expect(target.props.disabled, `비활성 버튼: ${label}`).not.toBe(true);
      (target.props.onClick as () => void)();
      rerender();
      await settle();
    },
    change(id: string, value: string) {
      const input = findAll(tree, (n) => n.props.id === id)[0]!;
      (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
      rerender();
    },
    rerender,
  };
}

function fakeIpc(handlers: Record<string, (request: never) => unknown>) {
  const calls: { channel: string; request: unknown }[] = [];
  const listeners = new Set<(p: ProjectTransferProgress) => void>();
  const ipc = {
    async invoke(channel: string, request: unknown) {
      calls.push({ channel, request });
      return handlers[channel]?.(request as never);
    },
    on(channel: string, listener: (p: ProjectTransferProgress) => void) {
      if (channel === 'project:transfer-progress') listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { calls, ipc: ipc as never, push: (p: ProjectTransferProgress) => listeners.forEach((l) => l(p)) };
}

const MANIFEST: ProjectTransferManifest = {
  format: 'aistro-project-bundle', schemaVersion: 1, appVersion: '2.6.1', exportedAt: '2026-12-30T01:00:00.000Z',
  sourceProjectId: 'src-1', projectName: 'PNP', sourceDirPath: 'D:\\Old\\PNP', hasGit: true, roleCount: 2,
  rolesSummary: [
    { rank: 'Head', dept: '지휘', cli: 'claude', model: 'Opus 5.5', effort: 'high' },
    { rank: 'Body', dept: 'QA', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'high' },
  ],
  chatMessageCount: 42, attachmentCount: 3, stateSha256: 'a'.repeat(64),
};

const PROJECT: ProjectSummary = {
  id: 'p1', name: 'PNP', initials: 'PN', dirPath: 'C:\\Dev\\PNP', kitVersion: 'v1.0', orgPreset: 'D',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro' }, roles: [], hasHub: true, hasGit: true,
  lastOpenedAt: '2026-12-28T00:00:00.000Z',
};

beforeEach(() => {
  stateStore.clear();
  effectSlots.clear();
  pendingEffects = [];
});

afterEach(() => {
  harness = false;
  delete (globalThis as { aiStro?: unknown }).aiStro;
  vi.unstubAllGlobals();
});

describe('REQ-1 순수 로직', () => {
  it('evaluateBundleVersionCompat: 동·구버전 호환, 상위 버전 주의, 해석 불가', () => {
    expect(evaluateBundleVersionCompat('2.6.1', '2.6.1').status).toBe('compatible');
    expect(evaluateBundleVersionCompat('2.6.0', '2.6.1').status).toBe('compatible');
    expect(evaluateBundleVersionCompat('2.6.1-beta', '2.6.1').status).toBe('compatible');
    expect(evaluateBundleVersionCompat('2.6.2', '2.6.1')).toMatchObject({ status: 'newer-warning', label: '상위 버전 주의' });
    expect(evaluateBundleVersionCompat('3.0.0', '2.6.1').status).toBe('newer-warning');
    expect(evaluateBundleVersionCompat('nightly', '2.6.1')).toMatchObject({ status: 'unknown', label: '미지원' });
  });

  it('sanitizeImportFolderName은 항상 안전한 폴더 이름을 만든다', () => {
    for (const raw of ['a/b:c', '..', '.', '   ', 'name. ', 'CON', 'lpt1.txt', 'ok 이름 (2)']) {
      expect(isSafeImportFolderName(sanitizeImportFolderName(raw)), raw).toBe(true);
    }
    expect(sanitizeImportFolderName('a/b:c')).toBe('a_b_c');
    expect(sanitizeImportFolderName('..')).toBe('imported-project');
    expect(isSafeImportFolderName('CON')).toBe(false);
  });

  it('이름 충돌이면 폴더·표시 이름을 구분한다', () => {
    expect(defaultImportNames({ ok: true, manifest: MANIFEST, suggestedName: 'PNP' })).toEqual({ folderName: 'PNP', projectName: 'PNP' });
    expect(defaultImportNames({ ok: true, manifest: MANIFEST, nameConflict: true })).toEqual({ folderName: 'PNP (불러옴)', projectName: 'PNP (불러옴)' });
  });

  it('formatTransferBytes · transferPhaseLabel · 단계 차단 사유', () => {
    expect(formatTransferBytes(512)).toBe('512 B');
    expect(formatTransferBytes(1536)).toBe('1.5 KB');
    expect(formatTransferBytes(3 * 1024 ** 3)).toBe('3.0 GB');
    expect(formatTransferBytes(undefined)).toBe('알 수 없음');
    expect(transferPhaseLabel('archiving')).toBe('압축 중');
    expect(transferPhaseLabel('restoring')).toBe('설정·대화 복원 중');
    expect(importInspectBlockReason(null)).not.toBeNull();
    expect(importInspectBlockReason({ ok: false, error: '링크 발견' })).toBe('링크 발견');
    expect(importInspectBlockReason({ ok: true, manifest: MANIFEST })).toBeNull();
    const base = { destParentDir: 'C:\\Dev', folderName: 'PNP', projectName: 'PNP' };
    expect(importTargetBlockReason(base)).toBeNull();
    expect(importTargetBlockReason({ ...base, destParentDir: ' ' })).not.toBeNull();
    expect(importTargetBlockReason({ ...base, folderName: '' })).not.toBeNull();
    expect(importTargetBlockReason({ ...base, folderName: '..\\x' })).not.toBeNull();
    expect(importTargetBlockReason({ ...base, projectName: ' ' })).not.toBeNull();
    expect(importTargetBlockReason({ ...base, destParentDir: 'C:\\Windows' })).not.toBeNull();
    expect(exportStartBlockReason('')).not.toBeNull();
    expect(exportStartBlockReason('C:\\x.zip')).not.toBeNull();
    expect(exportStartBlockReason('C:\\x.aistro.zip')).toBeNull();
  });
});

describe('REQ-2 마법사 불러오기', () => {
  it('PC는 두 번째 카드가 프로젝트 불러오기, 원격은 기존 폴더 열기를 유지한다', () => {
    const local = renderToStaticMarkup(createElement(ProjectWizard, { onCreated: () => undefined }));
    expect(local).toContain('프로젝트 불러오기');
    expect(local).not.toContain('기존 프로젝트 열기');
    const remote = renderToStaticMarkup(createElement(ProjectWizard, { remoteMode: true, ipc: null, onCreated: () => undefined }));
    expect(remote).toContain('기존 프로젝트 열기');
    expect(remote).not.toContain('프로젝트 불러오기');
  });

  it('위험 검사 실패면 차단 사유를 보이고 다음 단계를 막는다', async () => {
    const { ipc, calls } = fakeIpc({
      'project:import-pick-file': () => ({ canceled: false, filePath: 'D:\\x.aistro.zip' }),
      'project:import-inspect': () => ({ ok: false, error: '압축 파일에 안전하지 않은 경로 또는 링크가 있습니다.' }),
    });
    const ui = mount(() => createElement(ProjectWizard, { ipc, onCreated: () => undefined }));
    await ui.click('프로젝트 불러오기');
    await ui.click('압축 파일 선택');
    expect(ui.has('안전하지 않은 경로 또는 링크')).toBe(true);
    expect(ui.button('다음 단계 →').props.disabled).toBe(true);
    expect(calls.some((c) => c.channel === 'project:import')).toBe(false);
  });

  it('검사 요약 → 경로·이름 검증 → 진행률 → project:import → onImported', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const imported = { ...PROJECT, id: 'imported-1', name: 'PNP (불러옴)' };
    const { ipc, calls, push } = fakeIpc({
      'app:update-state': () => ({ state: { currentVersion: '2.4.1' } }),
      'project:import-pick-file': () => ({ canceled: false, filePath: 'D:\\x.aistro.zip' }),
      'project:import-inspect': () => ({ ok: true, manifest: MANIFEST, archiveSizeBytes: 2048, entryCount: 17, suggestedName: 'PNP', nameConflict: true }),
      'project:pick-dir': () => ({ canceled: false, dirPath: 'D:\\Work' }),
      'project:import': () => new Promise((r) => { finish = r; }),
    });
    const onImported = vi.fn();
    const onCreated = vi.fn();
    const onCancel = vi.fn();
    const ui = mount(() => createElement(ProjectWizard, { ipc, onCreated, onImported, onCancel }));
    await ui.settle();
    await ui.click('프로젝트 불러오기');
    await ui.click('압축 파일 선택');
    for (const text of ['경로 탈출/링크 없음', '상위 버전 주의', '42개', '3개', '포함', '2.0 KB', '17', 'Head · 지휘 · Claude', 'Body · QA · Codex', '같은 이름이 있어']) {
      expect(ui.has(text), text).toBe(true);
    }

    await ui.click('다음 단계 →');
    ui.change('imp-folder', '');
    expect(ui.button('다음 단계 →').props.disabled).toBe(true);
    ui.change('imp-folder', 'PNP2');
    ui.change('imp-parent', 'C:\\Windows');
    expect(ui.button('다음 단계 →').props.disabled).toBe(true);
    await ui.click('폴더 선택');
    expect(ui.has('D:\\Work\\PNP2')).toBe(true);

    await ui.click('다음 단계 →');
    await ui.click('불러오기 실행');
    push({ op: 'import', phase: 'extracting', percent: 35, detail: '프로젝트 파일을 풉니다.' });
    push({ op: 'export', phase: 'done', percent: 100, detail: '무관' });
    ui.rerender();
    expect(ui.has('압축 푸는 중')).toBe(true);
    expect(ui.find((n) => n.props.className === 'fill-progress pct-35')).toHaveLength(1);
    expect(ui.button('닫기').props.disabled).toBe(true);
    expect(ui.button('이전').props.disabled).toBe(true);

    finish({ ok: true, project: imported });
    await ui.settle();
    expect(calls.find((c) => c.channel === 'project:import')?.request).toEqual({
      archivePath: 'D:\\x.aistro.zip', destParentDir: 'D:\\Work', folderName: 'PNP2', projectName: 'PNP (불러옴)',
    });
    expect(onImported).toHaveBeenCalledWith(imported);
    expect(onCreated).not.toHaveBeenCalled();
    expect(isImportedProject('imported-1')).toBe(true);
  });

  it('onImported가 없으면 onCreated로 넘기고, 실패하면 사유를 보이며 입장하지 않는다', async () => {
    let ok = false;
    const { ipc } = fakeIpc({
      'project:import-pick-file': () => ({ canceled: false, filePath: 'D:\\x.aistro.zip' }),
      'project:import-inspect': () => ({ ok: true, manifest: MANIFEST }),
      'project:import': () => (ok ? { ok: true, project: PROJECT } : { ok: false, error: '대상 폴더에 기존 파일이 있습니다.' }),
    });
    const onCreated = vi.fn();
    const ui = mount(() => createElement(ProjectWizard, { ipc, onCreated }));
    await ui.click('프로젝트 불러오기');
    await ui.click('압축 파일 선택');
    await ui.click('다음 단계 →');
    await ui.click('다음 단계 →');
    await ui.click('불러오기 실행');
    expect(ui.has('대상 폴더에 기존 파일이 있습니다.')).toBe(true);
    expect(onCreated).not.toHaveBeenCalled();
    ok = true;
    await ui.click('불러오기 실행');
    expect(onCreated).toHaveBeenCalledWith(PROJECT);
  });
});

describe('REQ-3 관리 모달 내보내기', () => {
  function mountModal(exportResult: unknown) {
    vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
    const fake = fakeIpc({
      'project:rules-read': () => ({ ok: true, commonRules: '', files: {} }),
      'project:export-pick-dest': () => ({ canceled: false, filePath: 'D:\\out\\PNP.aistro.zip' }),
      'project:export': () => exportResult,
    });
    (globalThis as { aiStro?: unknown }).aiStro = { ipc: fake.ipc };
    const onUnlisted = vi.fn();
    const ui = mount(() => createElement(ProjectManageModal, {
      project: PROJECT, initialTab: 'export', globalPlans: PROJECT.plans, slotUse: null,
      onClose: () => undefined, onUpdated: () => undefined, onDeleted: () => undefined, onUnlisted,
    }));
    return { ...fake, ui, onUnlisted };
  }
  const radios = (ui: ReturnType<typeof mount>) => ui.find((n) => n.type === 'input' && n.props.type === 'radio');

  it('기본은 복사(목록 유지)이며 위치를 고르기 전에는 내보낼 수 없다', async () => {
    const { ui, calls, onUnlisted } = mountModal({ ok: true, filePath: 'D:\\out\\PNP.aistro.zip', sizeBytes: 2048, unlisted: false });
    await ui.settle();
    expect(ui.has('복사 (목록 유지)')).toBe(true);
    expect(ui.has('원본 폴더는 디스크에 안전 보존')).toBe(true);
    expect(radios(ui).map((r) => r.props.checked)).toEqual([true, false]);
    expect(ui.button('압축 파일로 내보내기').props.disabled).toBe(true);
    await ui.click('저장 위치 선택');
    await ui.click('압축 파일로 내보내기');
    expect(calls.find((c) => c.channel === 'project:export')?.request).toEqual({ projectId: 'p1', destPath: 'D:\\out\\PNP.aistro.zip', unlistAfterExport: false });
    expect(ui.has('2.0 KB')).toBe(true);
    expect(ui.has('목록에 그대로 있습니다.')).toBe(true);
    expect(onUnlisted).not.toHaveBeenCalled();
  });

  it('이식 성공은 onUnlisted를 알리고 다른 탭과 재실행을 잠근다', async () => {
    const { ui, calls, onUnlisted } = mountModal({ ok: true, filePath: 'D:\\out\\PNP.aistro.zip', sizeBytes: 10, unlisted: true });
    await ui.settle();
    (radios(ui)[1]!.props.onChange as () => void)();
    ui.rerender();
    await ui.click('저장 위치 선택');
    await ui.click('압축 파일로 내보내기');
    expect(calls.find((c) => c.channel === 'project:export')?.request).toMatchObject({ unlistAfterExport: true });
    expect(onUnlisted).toHaveBeenCalledWith('p1');
    expect(ui.has('목록에서 숨겼습니다')).toBe(true);
    expect(ui.button('개요 요약').props.disabled).toBe(true);
    expect(ui.button('압축 파일로 내보내기').props.disabled).toBe(true);
  });

  it('숨김 실패는 저장 경로와 오류를 함께 보이고 목록을 건드리지 않는다', async () => {
    const { ui, onUnlisted } = mountModal({ ok: false, filePath: 'D:\\out\\PNP.aistro.zip', unlisted: false, error: '프로젝트 목록에서 숨기지 못했습니다.' });
    await ui.settle();
    await ui.click('저장 위치 선택');
    await ui.click('압축 파일로 내보내기');
    expect(ui.has('파일은 저장했습니다(D:\\out\\PNP.aistro.zip)')).toBe(true);
    expect(ui.has('숨기지 못했습니다')).toBe(true);
    expect(onUnlisted).not.toHaveBeenCalled();
  });
});

describe('REQ-3 Studio 배선 · DEC-33', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');

  it('Studio는 불러온 프로젝트의 Set-UP 팝업을 건너뛰고 이식 결과를 목록에 반영한다', () => {
    const studio = read('components/shell/Studio.tsx');
    expect(studio).toContain('!isImportedProject(project.id)');
    expect(studio).toContain('onUnlisted={(id) => unlistedRef.current(id)}');
    expect(studio).toContain('props.onProjectDeleted(projectId)');
    expect(studio).toContain('if (manage.removeOnClose) props.onProjectDeleted(manage.id)');
  });

  it('신규·수정 화면에 인라인 style=과 HEX 색상이 없다', () => {
    for (const file of ['components/wizard/ProjectWizard.tsx', 'components/wizard/ProjectImportFlow.tsx', 'components/project/ProjectManageModal.tsx', 'logic/project-transfer.ts']) {
      expect(read(file), file).not.toMatch(/\sstyle=\{/);
      expect(read(file), file).not.toMatch(/['"]#[0-9a-fA-F]{3,8}['"]/);
    }
    const css = read('styles/v17-ui.css');
    expect(css.slice(css.indexOf('/* TASK-656'))).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
