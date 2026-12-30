/**
 * TASK-642: 태블릿 PC 동일 UI(프로젝트 생성·Set-UP·조직) · 모바일/태블릿 스트리밍 스크롤 해제 ·
 * 모바일 한글 IME 전문용어 도우미 · 원격 라이브러리 100개/999+ · 태블릿 업데이터·딥리서치 배선.
 * jsdom이 없어 훅 최소 런타임으로 컴포넌트를 실행하고 엘리먼트 트리의 props를 직접 부른다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Store {
  index: number;
  slots: unknown[];
  effects: (() => void)[];
}

const hooks = vi.hoisted(() => ({ store: null as null | { index: number; slots: unknown[]; effects: (() => void)[] } }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const slot = (init: () => unknown) => {
    const store = hooks.store!;
    const i = store.index++;
    if (!(i in store.slots)) store.slots[i] = init();
    return i;
  };
  const effect = (run: () => void | (() => void), deps?: unknown[]) => {
    const store = hooks.store!;
    const i = store.index++;
    const previous = store.slots[i] as { deps?: unknown[]; cleanup?: void | (() => void) } | undefined;
    if (previous && deps && deps.every((dep, n) => Object.is(dep, previous.deps?.[n]))) return;
    store.effects.push(() => {
      previous?.cleanup?.();
      store.slots[i] = { deps, cleanup: run() };
    });
  };
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks.store) return actual.useState(initial);
      const { slots } = hooks.store;
      const i = slot(() => (typeof initial === 'function' ? (initial as () => unknown)() : initial));
      return [slots[i], (next: unknown) => {
        slots[i] = typeof next === 'function' ? (next as (v: unknown) => unknown)(slots[i]) : next;
      }];
    },
    useRef: (initial: unknown) => {
      if (!hooks.store) return actual.useRef(initial);
      const i = slot(() => ({ current: initial }));
      return hooks.store.slots[i];
    },
    useMemo: (factory: () => unknown, deps: unknown[]) => (hooks.store ? factory() : actual.useMemo(factory, deps)),
    useCallback: (fn: () => unknown, deps: unknown[]) => {
      if (!hooks.store) return actual.useCallback(fn, deps);
      const i = slot(() => ({ fn, deps }));
      const memo = hooks.store.slots[i] as { fn: () => unknown; deps: unknown[] };
      if (!deps.every((dep, n) => Object.is(dep, memo.deps[n]))) Object.assign(memo, { fn, deps });
      return memo.fn;
    },
    useEffect: (run: () => void, deps?: unknown[]) => (hooks.store ? effect(run, deps) : actual.useEffect(run, deps)),
    useDeferredValue: <T,>(v: T) => v,
  };
});

import type { AiStroIpcBridge, PreviewEntry, ProjectSummary } from '../../contracts/ipc-channels';
import { useDesignLexicon } from '../../src/renderer/components/design-lexicon/useDesignLexicon';
import {
  CHAT_FOLLOW_RESUME_PX,
  chatGestureProps,
  createChatFollowController,
} from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobilePreviewViewer } from '../../src/renderer/components/mobile/MobilePreviewViewer';
import { OrgTab } from '../../src/renderer/components/project/OrgTab';
import { ClientApkUpdateCard } from '../../src/renderer/components/remote/ClientApkUpdateCard';
import { SetupSessionView } from '../../src/renderer/components/setup/SetupSessionView';
import { ProjectWizard, resolveRemoteProjectDir } from '../../src/renderer/components/wizard/ProjectWizard';
import {
  isSetupSessionVisible,
  resolveRemoteBaseDir,
  useTabletSetupSession,
} from '../../src/renderer/tablet/TabletProjectAdmin';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (path: string) => readFileSync(resolve(APP_ROOT, path), 'utf8');

beforeEach(() => {
  hooks.store = null;
});

afterEach(() => {
  hooks.store = null;
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
};

const newStore = (): Store => ({ index: 0, slots: [], effects: [] });

function run<T>(store: Store, body: () => T): T {
  hooks.store = store;
  store.index = 0;
  const result = body();
  hooks.store = null;
  store.effects.splice(0).forEach((effect) => effect());
  return result;
}

function findElement(node: ReactNode, match: (element: ReactElement<any>) => boolean): ReactElement<any> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return null;
  const element = node as ReactElement<any>;
  if (match(element)) return element;
  return findElement(element.props.children as ReactNode, match);
}

/** 바닥에 붙은 상태의 가짜 스크롤 컨테이너(브라우저처럼 scrollTop을 범위 안으로 자른다). */
function fakeLog(scrollHeight = 1000, clientHeight = 400) {
  let top = scrollHeight - clientHeight;
  return {
    scrollHeight,
    clientHeight,
    get scrollTop() { return top; },
    set scrollTop(next: number) { top = Math.max(0, Math.min(next, this.scrollHeight - this.clientHeight)); },
  };
}

describe('REQ-2 스트리밍 중 자동 하단 고정 해제', () => {
  let frames: FrameRequestCallback[];
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = () => undefined; });
  });
  const runFrames = () => { for (let i = 0; i < frames.length; i += 1) frames[i]!(0); };

  it('상향 스크롤은 16px 안쪽이어도 즉시 해제하고 스트리밍이 끌어내리지 않는다', () => {
    const changes: boolean[] = [];
    const follow = createChatFollowController((value) => changes.push(value));
    const el = fakeLog();
    follow.settle(el);
    el.scrollTop -= 10;
    follow.scrolled(el);
    expect(follow.isFollowing()).toBe(false);
    expect(changes.at(-1)).toBe(false);
    el.scrollHeight += 200;
    follow.follow(el);
    runFrames();
    expect(el.scrollTop).toBe(590);
  });

  it('터치 중에는 대기 중인 프레임과 스트리밍 갱신이 위치를 바꾸지 않는다', () => {
    const follow = createChatFollowController(() => undefined);
    const el = fakeLog();
    follow.settle(el);
    follow.gestureStart(el);
    el.scrollHeight += 300;
    follow.follow(el);
    runFrames();
    expect(el.scrollTop).toBe(600);
    // 움직이지 않고 손을 떼면 그동안 늘어난 본문을 따라간다.
    follow.gestureEnd(el);
    expect(follow.isFollowing()).toBe(true);
    expect(el.scrollTop).toBe(900);
  });

  it('손가락으로 올린 뒤 떼면 해제 상태를 유지하고, 바닥 16px 이내로 내려오면 재개한다', () => {
    const follow = createChatFollowController(() => undefined);
    const el = fakeLog();
    follow.settle(el);
    follow.gestureStart(el);
    el.scrollTop = 300;
    follow.gestureEnd(el);
    expect(follow.isFollowing()).toBe(false);
    el.scrollTop = 600 - CHAT_FOLLOW_RESUME_PX - 1;
    follow.scrolled(el);
    expect(follow.isFollowing()).toBe(false);
    el.scrollTop = 600 - CHAT_FOLLOW_RESUME_PX;
    follow.scrolled(el);
    expect(follow.isFollowing()).toBe(true);
  });

  it('자동 스크롤 OFF로 본문이 아래에 쌓인 상태에서는 탭만 해도 끌어내리지 않는다', () => {
    const follow = createChatFollowController(() => undefined);
    const el = fakeLog();
    follow.settle(el);
    el.scrollHeight += 300; // 설정 OFF라 follow()를 부르지 않았다.
    follow.gestureStart(el);
    follow.gestureEnd(el);
    expect(el.scrollTop).toBe(600);
  });

  it('상향 휠은 해제하고, 본문이 줄어 생긴 위치 당김은 해제로 보지 않는다', () => {
    const follow = createChatFollowController(() => undefined);
    const el = fakeLog();
    follow.settle(el);
    el.scrollHeight = 900;
    el.scrollTop = 500;
    follow.scrolled(el);
    expect(follow.isFollowing()).toBe(true);
    follow.wheel(el, 40);
    expect(follow.isFollowing()).toBe(true);
    follow.wheel(el, -40);
    expect(follow.isFollowing()).toBe(false);
    follow.resume(el);
    expect(follow.isFollowing()).toBe(true);
  });

  it('터치 포인터는 touch 이벤트만 쓰고, 마우스 포인터는 pointer 이벤트로 조작을 잡는다', () => {
    const calls: string[] = [];
    const follow = createChatFollowController(() => undefined);
    const spy = { ...follow, gestureStart: () => calls.push('start'), gestureEnd: () => calls.push('end') };
    const props = chatGestureProps(spy);
    const currentTarget = fakeLog() as unknown as HTMLDivElement;
    props.onPointerDown({ currentTarget, pointerType: 'touch' });
    expect(calls).toEqual([]);
    props.onTouchStart({ currentTarget });
    props.onPointerDown({ currentTarget, pointerType: 'mouse' });
    props.onPointerUp({ currentTarget, pointerType: 'mouse' });
    expect(calls).toEqual(['start', 'start', 'end']);
  });

  it('태블릿은 의존성 없는 자동 스크롤 effect가 없고 모바일 Head 채팅에도 조작 핸들러가 붙는다', () => {
    const shell = readApp('src/renderer/tablet/TabletShell.tsx');
    expect(shell).not.toMatch(/el\.scrollTop = el\.scrollHeight;\s*\}\);/);
    expect(shell).toContain('{...chatGestureProps(follow)}');
    expect(readApp('src/renderer/mobile/mobile-entry.tsx')).toContain('{...headScroll.gestureProps}');
    expect(readApp('src/renderer/components/mobile/MobileDeptChatSheet.tsx')).toContain('{...gestureProps}');
  });
});

describe('REQ-3 모바일 전문용어 도우미', () => {
  it('한글 IME 조합 중에도 매칭을 감지한다', async () => {
    const store = newStore();
    const render = () => run(store, () => useDesignLexicon({
      enabled: true,
      packs: ['ui-core'],
      text: '버튼 모양을 바꿔줘',
      cursor: 2,
      scopeKey: 'head',
      isComposing: () => true,
    }));
    render();
    await vi.waitFor(async () => {
      await new Promise((done) => setTimeout(done, 40));
      expect(render().matches.length).toBeGreaterThan(0);
    }, { timeout: 5000 });
  });

  it('응답 중 전송 잠금이 아니라 읽기 전용 여부로만 도우미를 끈다', () => {
    const sheet = readApp('src/renderer/components/mobile/MobileDeptChatSheet.tsx');
    expect(sheet).toContain('enabled: designLexiconEnabled === true && !lexiconLocked');
    expect(sheet).toContain('lexiconLocked={isReadonly}');
    const entry = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(entry).toContain('lexiconLocked={isReadonly}');
    expect(entry).toContain('onSettingsUpdated={applySyncedDesignLexicon}');
  });
});

const previewsOf = (count: number): PreviewEntry[] => Array.from({ length: count }, (_, i) => ({
  source: { type: 'file', path: `docs/file-${i}.md`, kind: 'markdown', sizeBytes: 1, mime: null },
  sourceTaskId: null,
  detectedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
}));

const shellProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 온라인',
  onTheme: () => undefined, onProject: () => undefined, onChat: async () => undefined,
  onInterrupt: async () => undefined, onApproval: () => undefined, onEstop: () => undefined,
  onPreview: () => undefined, onEmulator: () => undefined, onDisconnect: () => undefined,
};
const renderShell = (extra: Partial<TabletShellProps>) =>
  renderToStaticMarkup(createElement(TabletShell, { ...shellProps, ...extra }));

describe('REQ-4 원격 라이브러리 · 업데이터 · 딥리서치', () => {
  it('모바일 라이브러리는 최신 100개만 보이고 999+ 배지와 안내를 낸다', () => {
    const html = renderToStaticMarkup(createElement(MobilePreviewViewer, { previews: previewsOf(1001) }));
    expect(html.match(/class="mobile-preview-chip"/g)).toHaveLength(100);
    expect(html).toContain('산출물 프리뷰 (999+)');
    expect(html).toContain('최신 100개 표시 중 (전체 999+개) · 이전 파일은 세션에 요청해 띄울 수 있어요');
    expect(html).toContain('file-1000.md');
    expect(html).not.toContain('file-900.md');
  });

  it('태블릿 라이브러리도 같은 슬라이스와 배지를 쓰고, 100개 이하면 안내가 없다', () => {
    const html = renderShell({ previews: previewsOf(150), initialView: 'library' });
    expect(html).toContain('최신 100개 표시 중 (전체 150개)');
    expect(html).toContain('전체 (100)');
    expect(html).toMatch(/라이브러리<\/span><span class="tablet-pill" data-tone="muted">150<\/span>/);
    expect(renderShell({ previews: previewsOf(100), initialView: 'library' })).not.toContain('표시 중');
  });

  it.each([['mobile'], ['tablet']] as const)('%s 업데이트 카드는 같은 버전이면 최신 안내와 비활성 설치 버튼을 보인다', async (target) => {
    let version = '2.3.0';
    const store = newStore();
    const render = () => run(store, () => ClientApkUpdateCard({
      target,
      currentVersion: '2.3.0',
      connected: true,
      checkUpdate: async () => ({ available: true, target, version }),
      requestTicket: async () => null,
    })) as ReactElement<any>;
    const installButton = () => findElement(render(), (el) => el.props.className === 'rpc-apk-install-btn')!;
    render();
    await flush();
    expect(renderToStaticMarkup(render())).toContain('최신 버전입니다');
    expect(installButton().props.disabled).toBe(true);

    version = '2.4.0';
    findElement(render(), (el) => el.props.className === 'rpc-settings-refresh')!.props.onClick();
    await flush();
    expect(renderToStaticMarkup(render())).not.toContain('최신 버전입니다');
    expect(installButton().props.disabled).toBe(false);
  });

  it.each(['error', 'permission-required'])('업데이트 카드가 진행률과 네이티브 %s 메시지를 표시한다', async (outcome) => {
    const message = 'Android 설치 설정을 확인해 주세요.';
    let emitProgress!: (progress: { loaded: number; total: number; percent: number }) => void;
    let finish!: (result: { status: string; message: string }) => void;
    let fail!: (error: { message: string }) => void;
    vi.stubGlobal('window', { Capacitor: { Plugins: { ApkUpdater: {
      addListener: (_event: string, listener: typeof emitProgress) => {
        emitProgress = listener;
        return { remove: vi.fn() };
      },
      downloadAndInstall: () => new Promise((resolve, reject) => { finish = resolve; fail = reject; }),
    } } } });
    const store = newStore();
    const render = () => run(store, () => ClientApkUpdateCard({
      target: 'mobile',
      currentVersion: '2.4.1',
      connected: true,
      checkUpdate: async () => ({ available: true, target: 'mobile', version: '2.4.2' }),
      requestTicket: async () => ({
        url: 'http://localhost/update.apk', target: 'mobile', version: '2.4.2',
        buildTimeMs: 0, sizeBytes: 10, sha256: 'a'.repeat(64), filename: 'update.apk',
      }),
    }));
    render();
    await flush();
    findElement(render(), (el) => el.props.className === 'rpc-apk-install-btn')!.props.onClick();
    await flush();
    emitProgress({ loaded: 5, total: 10, percent: 50 });
    expect(renderToStaticMarkup(render())).toContain('다운로드 중… 50%');
    emitProgress({ loaded: 10, total: 10, percent: 100 });
    expect(renderToStaticMarkup(render())).toContain('다운로드 완료 · 설치 확인 창을 여는 중…');

    if (outcome === 'error') fail({ message });
    else finish({ status: outcome, message });
    await flush();
    const html = renderToStaticMarkup(render());
    expect(html).toContain(message);
    expect(html).toContain(outcome === 'error' ? 'rpc-apk-feedback is-err' : 'rpc-apk-feedback is-warn');
  });

  const research = '조사 결과\n\n[1] [문서](https://example.com/a)\n[2] [안내](https://example.com/b)';
  const chatOf = (question: string, deepResearchMode: boolean) => renderShell({
    initialView: 'chat',
    deepResearchMode,
    desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘', status: 'idle' }] as never,
    messages: {
      'p:head': [
        { id: 'u', role: 'user', text: question },
        { id: 'a', role: 'assistant', text: research },
      ],
    },
  });

  it('태블릿은 상시 딥리서치 답변 출처를 접고 1회성 호출은 펼친다', () => {
    const injected = (body: string) => `[딥리서치 자료조사 프로토콜 활성화]\n규칙\n\n${body}`;
    expect(chatOf(injected('보안 정책 알려줘'), true)).toContain('data-citations-collapsed="true"');
    expect(chatOf(injected('딥리서치로 조사해줘'), false)).toContain('data-citations-collapsed="false"');
    expect(readApp('src/renderer/tablet/tablet-entry.tsx')).toContain('deepResearchMode={globalSettings?.deepResearchMode === true}');
  });
});

const project = {
  id: 'p1', name: 'Demo', initials: 'DE', dirPath: 'D:\\Work\\Demo', kitVersion: 'v1.0', orgPreset: 'D',
  plans: { claude: 'pro', codex: 'plus', gemini: 'pro', copilot: 'disabled' },
  roles: [{ cli: 'claude', rank: 'Head', model: 'opus', effort: 'high', dept: '지휘' }],
  hasHub: true, hasGit: true, lastOpenedAt: '2026-12-01T00:00:00.000Z',
} as unknown as ProjectSummary;

describe('REQ-1 태블릿 PC 동일 UI', () => {
  it('레일 `+`와 `조직 · 부서`는 콜백이 있을 때만 보이고 열람 전용에서는 생성이 잠긴다', () => {
    expect(renderShell({})).not.toContain('tablet-rail-add');
    const html = renderShell({ onNewProject: () => undefined, onOpenOrg: () => undefined, onResumeSetup: () => undefined });
    expect(html).toContain('aria-label="새 프로젝트"');
    expect(html).toContain('조직 · 부서');
    expect(html).toContain('Set-UP으로 돌아가기');
    expect(renderShell({ trust: 'readonly', onNewProject: () => undefined }))
      .toMatch(/class="tablet-rail-add"[^>]*disabled=""/);
  });

  it('원격 마법사는 폴더 다이얼로그 대신 집 PC 폴더명·경로를 입력받는다', () => {
    expect(resolveRemoteProjectDir('MyApp', 'D:\\Work\\')).toBe('D:\\Work\\MyApp');
    expect(resolveRemoteProjectDir('E:\\x\\y', 'D:\\Work')).toBe('E:\\x\\y');
    expect(resolveRemoteProjectDir('sub/app', 'D:\\Work')).toBe('D:\\Work\\sub/app');
    expect(resolveRemoteProjectDir('\\\\nas\\share', 'D:\\Work')).toBe('\\\\nas\\share');
    expect(resolveRemoteProjectDir('  ', 'D:\\Work')).toBe('');
    expect(resolveRemoteBaseDir([project])).toBe('D:\\Work');
    expect(resolveRemoteBaseDir([])).toBeUndefined();
    const remote = renderToStaticMarkup(createElement(ProjectWizard, {
      remoteMode: true, remoteBaseDir: 'D:\\Work', ipc: null, onCreated: () => undefined,
    }));
    expect(remote).not.toContain('폴더 선택');
    expect(remote).toContain('D:\\Work\\내_프로젝트');
    const local = renderToStaticMarkup(createElement(ProjectWizard, { onCreated: () => undefined }));
    expect(local).toContain('폴더 선택');
    expect(local).toContain('value="C:\\Dev\\내_프로젝트"');
  });

  it('OrgTab 부서 추가는 주입한 원격 브리지의 project:roles-update로 저장한다', async () => {
    const invoke = vi.fn(async () => ({ ok: true, project }));
    const onUpdated = vi.fn();
    const store = newStore();
    const render = () => run(store, () => OrgTab({
      ipc: { invoke } as unknown as AiStroIpcBridge,
      project, plans: project.plans, slotUse: null, saving: false,
      run: async (fn) => { await fn(); },
      onUpdated,
    })) as ReactElement<any>;
    const fields = () => findElement(render(), (el) => typeof el.props.onChange === 'function' && 'draft' in el.props)!;
    fields().props.onChange({ ...fields().props.draft, dept: 'QA' });
    findElement(render(), (el) => el.type === 'button' && el.props.children === '부서 추가')!.props.onClick();
    await flush();
    expect(invoke).toHaveBeenCalledWith('project:roles-update', expect.objectContaining({ projectId: 'p1' }));
    expect(onUpdated).toHaveBeenCalledWith(project);
  });

  it('Set-UP 대기 프로젝트는 상태가 없으면 시작하고, 열람 전용은 조회만 한다', async () => {
    const pending = { ...project, setupPending: true } as ProjectSummary;
    for (const readOnly of [false, true]) {
      const invoke = vi.fn(async () => ({ ok: true, state: null }));
      const ipc = { invoke, on: () => () => undefined } as unknown as AiStroIpcBridge;
      run(newStore(), () => useTabletSetupSession({
        ipc, project: pending, online: true, readOnly, notify: () => undefined, onProjectUpdated: () => undefined,
      }));
      await flush();
      expect(invoke).toHaveBeenCalledWith('setup-session:state', { projectId: 'p1' });
      const started = (invoke.mock.calls as unknown[][]).some(([channel]) => channel === 'setup-session:action');
      expect(started).toBe(!readOnly);
    }
    expect(isSetupSessionVisible(pending, null)).toBe(true);
    expect(isSetupSessionVisible(project, null)).toBe(false);
  });

  it('원격 Set-UP 화면은 PC 전용인 파일 첨부를 숨긴다', () => {
    const state = {
      projectId: 'p1', projectName: 'Demo', step: 1, phase: 'interviewing', locked: false, active: true, retired: false,
      plans: project.plans, applySteps: [], handoverPrompt: '', lastError: null,
      interview: {
        round: 1, clarityPct: 0, revisionCount: 0, lastQuestion: '무엇을 만드나요?',
        axes: { goal: false, audience: false, mvpFeatures: false, stackAndConstraints: false },
        planDraft: { topic: '', goal: '', audience: '', mvpFeatures: [], stackAndConstraints: '', outOfScope: '' },
      },
      org: { mode: 'recommended', tradeoffsNote: '', roles: [], noticeAcknowledged: false },
    } as never;
    expect(renderToStaticMarkup(createElement(SetupSessionView, { state }))).toContain('파일 첨부</button>');
    const remote = renderToStaticMarkup(createElement(SetupSessionView, { state, attachmentsDisabled: true }));
    expect(remote).not.toContain('파일 첨부</button>');
    expect(remote).toContain('파일 첨부는 집 PC에서만');
  });

  it('태블릿 진입점이 PC 컴포넌트를 연결하고 개편 제안 채널을 처리한다', () => {
    const entry = readApp('src/renderer/tablet/tablet-entry.tsx');
    for (const piece of ['<ProjectWizard ipc={ipc} remoteMode', '<TabletSetupOverlay', '<TabletOrgPanel',
      "ipc.on('project:role-proposals'", "ipc.on('project:restructure-state'"]) {
      expect(entry).toContain(piece);
    }
    const admin = readApp('src/renderer/tablet/TabletProjectAdmin.tsx');
    for (const piece of ['<SetupSessionView', '<OrgTab ipc={ipc}', '<RoleProposalCard', 'decideProposal(ipc', 'applyRestructure(ipc',
      'disabled={readOnly || frozen}']) {
      expect(admin).toContain(piece);
    }
  });
});

describe('DEC-33', () => {
  it('이번에 바꾼 화면 코드에 인라인 style=과 HEX 색상이 없다', () => {
    for (const path of [
      'src/renderer/tablet/TabletProjectAdmin.tsx',
      'src/renderer/tablet/TabletShell.tsx',
      'src/renderer/tablet/tablet-entry.tsx',
      'src/renderer/components/mobile/MobileDeptChatSheet.tsx',
      'src/renderer/components/mobile/MobilePreviewViewer.tsx',
      'src/renderer/components/remote/ClientApkUpdateCard.tsx',
      'src/renderer/components/wizard/ProjectWizard.tsx',
      'src/renderer/components/setup/SetupSessionView.tsx',
      'src/renderer/components/project/OrgTab.tsx',
    ]) {
      const source = readApp(path);
      expect(source, path).not.toMatch(/\sstyle=\{/);
      expect(source, path).not.toMatch(/['"]#[0-9a-fA-F]{3,8}['"]/);
    }
    for (const path of ['src/renderer/styles/v21-tablet.css', 'src/renderer/styles/v20-remote-mobile.css']) {
      expect(readApp(path), path).not.toMatch(/:[^;{}]*#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
