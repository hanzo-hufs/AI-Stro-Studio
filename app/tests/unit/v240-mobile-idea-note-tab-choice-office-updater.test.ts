/**
 * TASK-639: 아이디어 노트 `노트` 탭 · 질문지 직접 입력 · 2D 오피스 상태 점 · 무선 업데이트 동일 버전 차단.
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
    useId: () => (hooks.store ? 'test-id' : actual.useId()),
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
    useLayoutEffect: (run: () => void, deps?: unknown[]) =>
      (hooks.store ? undefined : actual.useLayoutEffect(run, deps)),
  };
});

import type { AiStroIpcBridge, ProjectSummary } from '../../contracts/ipc-channels';
import { ClientApkUpdateCard } from '../../src/renderer/components/remote/ClientApkUpdateCard';
import { MobileChatMessageList } from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobileIdeaNoteTab } from '../../src/renderer/components/mobile/MobileIdeaNoteTab';
import {
  MobileOfficeView,
  resolveMobileDeskBadge,
  type MobileOfficeDesk,
} from '../../src/renderer/components/mobile/MobileOfficeView';
import { MobileApkUpToDateCard, MobileApkUpdateSection } from '../../src/renderer/components/mobile/MobileSettingsTab';
import {
  MobileShell,
  resolveMobileTabs,
  type MobileShellProps,
  type MobileVoiceInbox,
} from '../../src/renderer/components/mobile/MobileShell';
import { VoiceBrainstormSettingsSection } from '../../src/renderer/components/voice/VoiceBrainstormSettingsSection';
import { attachSessionStates, mapProjectRolesToDesks, useDeskSessions } from '../../src/renderer/mobile/mobile-entry';
import { isApkUpdateAvailable } from '../../src/renderer/remote/apk-updater';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (path: string) => readFileSync(resolve(APP_ROOT, path), 'utf8');
const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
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

const byClass = (name: string) => (element: ReactElement<any>) => element.props.className === name;

const DRAFT = {
  title: '산책 기록', goal: '산책 거리 저장', features: [], constraints: [], openQuestions: [],
  rawTranscript: '산책 기록 앱', generatedBy: 'local', mode: 'dictation',
};

function inbox(patch: Partial<MobileVoiceInbox> = {}): MobileVoiceInbox {
  return {
    entryEnabled: true,
    sendBlocked: false,
    ideas: [{ id: 'idea-1', createdAtMs: 0, variant: 'structured', draft: DRAFT } as never],
    targetProjectName: '산책 앱',
    onSendAll: vi.fn(async () => undefined),
    onSendSelected: vi.fn(),
    onUpdateIdea: vi.fn(),
    onDeleteIdea: vi.fn(),
    onNewMemo: vi.fn(),
    onStartMode: vi.fn(),
    ...patch,
  };
}

const shellProps = (patch: Partial<MobileShellProps> = {}): MobileShellProps => ({
  connectionState: { status: 'connected', endpoint: null, lastSeq: 0, reconnectAttempt: 0, lastError: null },
  onEstop: vi.fn(),
  onSwitchToLocal: vi.fn(),
  chatSlot: 'CHAT-SLOT',
  officeTreeSlot: null,
  approvalsSlot: null,
  previewSlot: null,
  projects: [{ id: 'p', name: '산책 앱' }],
  ...patch,
});

describe('REQ-1 아이디어 노트 명칭과 `노트` 탭', () => {
  it('설정이 ON일 때만 `노트` 탭을 노출한다', () => {
    expect(resolveMobileTabs(false).map((tab) => tab.id)).toEqual(['chat', 'office', 'approvals', 'preview', 'settings']);
    expect(resolveMobileTabs(true).map((tab) => tab.label)).toEqual(['지휘', '노트', '현황', '승인', '프리뷰', '설정']);

    const on = renderToStaticMarkup(createElement(MobileShell, shellProps({ voiceInbox: inbox() })));
    expect(on).toContain('id="mobile-tab-note"');
    expect(on).toContain('mobile-tabbar has-note');
    const off = renderToStaticMarkup(createElement(MobileShell, shellProps({ voiceInbox: inbox({ entryEnabled: false }) })));
    expect(off).not.toContain('id="mobile-tab-note"');
  });

  it('`노트` 탭 안에서 시작 버튼과 모음집을 바로 쓰고 상단 진입 바는 숨긴다', () => {
    const html = renderToStaticMarkup(createElement(MobileShell, shellProps({ activeTab: 'note', voiceInbox: inbox() })));
    expect(html).toContain('대화형 정리 시작');
    expect(html).toContain('자유 받아쓰기 시작');
    expect(html).toContain('voice-idea-inbox--inline');
    expect(html).toContain('선택한 1건 Head에 보내기');
    expect(html).not.toContain('<dialog');
    expect(html).not.toContain('mobile-voice-memo-bar');
  });

  it('연결이 끊기면 오프라인 음성 메모 기록을 안내한다', () => {
    const html = renderToStaticMarkup(createElement(MobileIdeaNoteTab, { inbox: inbox(), connected: false, readonly: false }));
    expect(html).toContain('오프라인 음성 메모 기록');
  });

  it('시작 버튼은 고른 모드로 연다', () => {
    const box = inbox();
    const tree = MobileIdeaNoteTab({ inbox: box, connected: true, readonly: false });
    for (const action of ['note-conversational', 'note-dictation']) {
      findElement(tree, (element) => element.props['data-action'] === action)!.props.onClick();
    }
    expect(vi.mocked(box.onStartMode!).mock.calls).toEqual([['conversational'], ['dictation']]);
  });

  it('`노트` 탭에 있던 중 설정이 꺼지면 기본 탭으로 돌아간다', () => {
    const onTabChange = vi.fn();
    const props = shellProps({ activeTab: 'note', onTabChange, voiceInbox: inbox() });
    const store = newStore();
    run(store, () => MobileShell(props));
    expect(onTabChange).not.toHaveBeenCalled();
    run(store, () => MobileShell({ ...props, voiceInbox: inbox({ entryEnabled: false }) }));
    expect(onTabChange).toHaveBeenCalledWith('chat');

    const off = renderToStaticMarkup(createElement(MobileShell, { ...props, voiceInbox: inbox({ entryEnabled: false }) }));
    expect(off).toContain('CHAT-SLOT');
  });

  it('설정 패널 문구는 `아이디어 노트`다', () => {
    const html = renderToStaticMarkup(createElement(VoiceBrainstormSettingsSection));
    expect(html).toContain('실험실 · 아이디어 노트');
    expect(html).not.toContain('브레인스토밍');
  });
});

const CHOICE_TEXT = '골라 주세요\n<!-- USER-CHOICE: {"title":"Q-12: 저장 방식","options":[{"id":"A","label":"1안","value":"Q-12: 1안"}]} -->';

function choiceCard(onSendChoice: (value: string) => void | Promise<void>, readOnly = false) {
  const list = run(newStore(), () => MobileChatMessageList({
    messages: [{ id: 'm1', role: 'assistant', text: CHOICE_TEXT }], onSendChoice, readOnly,
  }));
  const card = findElement(list, (element) => typeof element.type === 'function' && element.type.name === 'MobileUserChoiceCard')!;
  const store = newStore();
  return () => run(store, () => (card.type as (props: unknown) => ReactNode)(card.props));
}

const input = (tree: ReactNode) => findElement(tree, byClass('mobile-choice-direct-input'))!;
const sendButton = (tree: ReactNode) => findElement(tree, byClass('mobile-choice-direct-send'))!;
const type = (tree: ReactNode, value: string) => input(tree).props.onChange({ target: { value } });
const enter = (tree: ReactNode, isComposing = false) =>
  input(tree).props.onKeyDown({ key: 'Enter', shiftKey: false, keyCode: 13, nativeEvent: { isComposing }, preventDefault: vi.fn() });

describe('REQ-2 질문지 기타(직접 입력)', () => {
  it('입력칸을 그리고 `Q-n:` 접두를 붙여 한 번만 보낸다', async () => {
    const onSend = vi.fn(async () => undefined);
    const render = choiceCard(onSend);
    let tree = render();
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('기타 (직접 입력)');
    expect(sendButton(tree).props.disabled).toBe(true);

    type(tree, '  둘 다 저장  ');
    tree = render();
    sendButton(tree).props.onClick();
    sendButton(tree).props.onClick();
    enter(tree);
    await flush();

    expect(onSend.mock.calls).toEqual([['Q-12: 둘 다 저장']]);
    expect(input(render()).props.disabled).toBe(true);
  });

  it('이미 `Q-n`으로 시작하면 덧붙이지 않고, 빈 입력과 IME 조합 중 Enter는 보내지 않는다', async () => {
    const onSend = vi.fn(async () => undefined);
    const render = choiceCard(onSend);
    type(render(), '   ');
    enter(render());
    type(render(), 'Q-12 3안으로');
    enter(render(), true);
    expect(onSend).not.toHaveBeenCalled();
    enter(render());
    await flush();
    expect(onSend.mock.calls).toEqual([['Q-12 3안으로']]);
  });

  it('전송이 실패하면 입력을 남기고 다시 보낼 수 있다', async () => {
    const onSend = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('offline'));
    const render = choiceCard(onSend);
    type(render(), '재시도');
    sendButton(render()).props.onClick();
    await flush();
    expect(input(render()).props.value).toBe('재시도');
    sendButton(render()).props.onClick();
    await flush();
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('읽기 전용 기기는 보낼 수 없다', () => {
    const tree = choiceCard(vi.fn(), true)();
    expect(input(tree).props.disabled).toBe(true);
    expect(sendButton(tree).props.disabled).toBe(true);
  });
});

const PROJECT = {
  id: 'p639',
  name: '산책 앱',
  roles: [
    { cli: 'claude', rank: 'Head', model: 'm', effort: null, dept: '지휘' },
    { cli: 'codex', rank: 'Body', model: 'm', effort: null, dept: '개발' },
    { cli: 'agy', rank: 'Body', model: 'm', effort: null, dept: '기획' },
  ],
} as unknown as ProjectSummary;

describe('REQ-3 모바일 2D 오피스 상태 점', () => {
  it('PC 세션 상태의 라벨과 색 의미를 따른다', () => {
    const badge = (sessionState: MobileOfficeDesk['sessionState'], sessionId: string | null = 's') =>
      resolveMobileDeskBadge({ status: 'idle', sessionState, sessionId });
    expect([
      badge('BUSY'), badge('IDLE_PROMPT'), badge('AWAITING_USER_TUI'), badge(null, null),
      badge('STARTING'), badge('PAUSED'), badge('SWITCHING_MODEL'), badge('EXITED'),
    ].map(({ label, tone }) => `${label}/${tone}`)).toEqual([
      '작업 중/work', '입력 대기/ready', '승인 대기/warn', '미시작/idle',
      '시작 중/idle', '일시 정지/idle', '모델 전환 중/accent', '종료됨/err',
    ]);
  });

  it('연결 직후 `chat:open(start:false)`와 `chat:surface-state`가 상태 점에 반영된다', async () => {
    let surface: (payload: unknown) => void = () => undefined;
    const invoke = vi.fn(async (channel: string, request: { roleKey: string }) => (channel === 'chat:open'
      ? {
        items: [], hasMore: false, resumed: false, error: null,
        sessionId: request.roleKey === 'role-2' ? null : `s-${request.roleKey}`,
        state: request.roleKey === 'role-0' ? 'IDLE_PROMPT' : request.roleKey === 'role-1' ? 'BUSY' : null,
      }
      : { items: [], hasMore: false }));
    const ipc = {
      invoke,
      send: vi.fn(),
      on: (_channel: string, listener: (payload: unknown) => void) => { surface = listener; return () => undefined; },
    } as unknown as AiStroIpcBridge;
    const store = newStore();
    const render = () => run(store, () => useDeskSessions(ipc, true, PROJECT, false));
    const view = () => {
      const sessions = render();
      return renderToStaticMarkup(createElement(MobileOfficeView, {
        desks: attachSessionStates(PROJECT, mapProjectRolesToDesks(PROJECT), sessions.rawStateByKey, sessions.links),
      }));
    };
    const dots = (html: string) => [...html.matchAll(/mobile-office-pulse is-\w+" data-tone="(\w+)"/g)].map((m) => m[1]);

    render();
    await flush();
    const opens = invoke.mock.calls.filter(([channel]) => channel === 'chat:open');
    expect(opens.map(([, request]) => (request as unknown as { start: boolean }).start)).toEqual([false, false, false]);
    expect(dots(view())).toEqual(['ready', 'work', 'idle']);
    expect(view()).toContain('가동 1 / 3');

    surface({ projectId: PROJECT.id, roleKey: 'role-1', sessionId: 's-role-1', state: 'AWAITING_USER_TUI', surface: 'chat' });
    surface({ projectId: PROJECT.id, roleKey: 'role-0', sessionId: null, state: null, surface: 'chat' });
    expect(dots(view())).toEqual(['idle', 'warn', 'idle']);
  });

  it('부서 카드 목록도 같은 라벨을 쓴다', () => {
    const desks: MobileOfficeDesk[] = [{
      id: 'd', name: '개발', role: 'Body', department: '개발', status: 'idle', sessionState: 'IDLE_PROMPT', sessionId: 's',
    }];
    const html = renderToStaticMarkup(createElement(MobileShell, shellProps({
      activeTab: 'office', deptCardDisplayMode: 'cards', officeDesks: desks,
    })));
    expect(html).toContain('data-tone="ready">입력 대기');
  });
});

describe('REQ-4 무선 업데이트 동일 버전 차단', () => {
  it('새 버전만 업데이트로 인정한다', () => {
    expect(isApkUpdateAvailable('v2.3.0', '2.3.0')).toBe(false);
    expect(isApkUpdateAvailable('2.3.0', '2.4.0')).toBe(true);
    expect(isApkUpdateAvailable('2.4.0', '2.3.0')).toBe(false);
    expect(isApkUpdateAvailable('2.3.0', '2.3.0', 10, 11)).toBe(true);
    expect(isApkUpdateAvailable('2.3.0', '2.3.0', 10, 10)).toBe(false);
    expect(isApkUpdateAvailable('2.3.0', '2.3.0', undefined, 11)).toBe(false);
    expect(isApkUpdateAvailable('2.3.0', '손상', 1, 2)).toBe(true);
  });

  it('같은 버전이면 `최신 버전입니다`와 비활성 설치 버튼을 보이고, 새 버전이면 설치 카드로 돌아온다', async () => {
    let version = '2.3.0';
    const props = {
      currentVersion: '2.3.0',
      connected: true,
      checkUpdate: vi.fn(async () => ({ available: true, target: 'mobile' as const, version })),
      requestTicket: vi.fn(async () => null),
    };
    const store = newStore();
    const render = (connected = true) => run(store, () => MobileApkUpdateSection({ ...props, connected })) as ReactElement<any>;

    await render().props.checkUpdate();
    const upToDate = render();
    expect(upToDate.type).toBe(MobileApkUpToDateCard);
    const html = renderToStaticMarkup(createElement(MobileApkUpToDateCard, upToDate.props));
    expect(html).toContain('최신 버전입니다');
    expect(html).toMatch(/class="rpc-apk-install-btn" disabled=""/);

    version = '2.4.0';
    upToDate.props.onRecheck();
    await flush();
    expect(render().type).toBe(ClientApkUpdateCard);

    version = '2.3.0';
    await render().props.checkUpdate();
    render(false);
    expect(render().type).toBe(ClientApkUpdateCard);
    expect(props.requestTicket).not.toHaveBeenCalled();
  });

  it('모바일 진입점은 차단 기능이 있는 카드를 쓴다', () => {
    const entry = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(entry).toContain('<MobileApkUpdateSection');
    expect(entry).not.toContain('<ClientApkUpdateCard');
  });
});

describe('DEC-33', () => {
  it('바뀐 화면 파일과 추가한 CSS에 인라인 style·HEX 색이 없다', () => {
    const files = [
      'components/mobile/MobileIdeaNoteTab.tsx',
      'components/mobile/MobileShell.tsx',
      'components/mobile/MobileOfficeView.tsx',
      'components/mobile/MobileSettingsTab.tsx',
      'components/mobile/MobileDeptChatSheet.tsx',
      'components/voice/VoiceIdeaInboxDrawer.tsx',
    ].map((path) => readApp(`src/renderer/${path}`));
    for (const source of files) {
      expect(source).not.toMatch(/\sstyle=/);
      expect(source).not.toMatch(/['"]#[0-9a-fA-F]{3,8}['"]/);
    }
    for (const path of ['v20-remote-mobile.css', 'v22-voice-idea-inbox.css']) {
      const added = readApp(`src/renderer/styles/${path}`).split('/* TASK-639')[1];
      expect(added).toBeTruthy();
      expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
