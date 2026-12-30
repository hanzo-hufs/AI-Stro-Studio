/**
 * TASK-628: 오프라인 음성 메모 → 아이디어 모음집 → 재연결 1터치 Head 전달 통합 배선.
 * jsdom이 없어 훅 최소 런타임으로 컴포넌트를 실행하고 엘리먼트 트리의 props를 직접 부른다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement, ReactNode } from 'react';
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
    useCallback: (fn: () => unknown, deps: unknown[]) => (hooks.store ? fn : actual.useCallback(fn, deps)),
    useEffect: (run: () => void | (() => void), deps?: unknown[]) => {
      if (!hooks.store) return actual.useEffect(run, deps);
      const store = hooks.store;
      const i = store.index++;
      const previous = store.slots[i] as { deps?: unknown[]; cleanup?: void | (() => void) } | undefined;
      if (previous && deps && deps.every((dep, n) => Object.is(dep, previous.deps?.[n]))) return undefined;
      store.effects.push(() => {
        previous?.cleanup?.();
        store.slots[i] = { deps, cleanup: run() };
      });
      return undefined;
    },
  };
});

import type { ProjectSummary } from '../../contracts/ipc-channels';
import { MobileChatComposer } from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobileShell, type MobileShellProps } from '../../src/renderer/components/mobile/MobileShell';
import {
  VoiceBrainstormSheet,
  VoiceBrainstormSheetView,
  VoiceIdeaInboxDrawer,
  VoiceIdeaReconnectBanner,
  createVoiceSheetController,
  loadVoiceBrainstormPrefs,
  saveVoiceBrainstormPrefs,
  type VoiceBrainstormSheetProps,
  type VoiceSheetController,
} from '../../src/renderer/components/voice';
import {
  HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE,
  addOfflineVoiceIdea,
  createApiKeyVault,
  formatDraftForHead,
  loadOfflineVoiceIdeas,
  type VoiceStructuredDraft,
} from '../../src/renderer/logic/voice-brainstorm';
import { MobileAppRoot, type MobileRemoteConnection } from '../../src/renderer/mobile/mobile-entry';
import { resetAndroidBackHandlersForTest } from '../../src/renderer/remote/android-back';
import type { VoiceListeningHandlers } from '../../src/renderer/remote/voice-brainstorm-native';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (path: string) => readFileSync(resolve(APP_ROOT, path), 'utf8');

const DRAFT: VoiceStructuredDraft = {
  title: '산책 기록',
  goal: '기록 남기기',
  features: ['지도'],
  constraints: [],
  openQuestions: [],
  rawTranscript: '산책 기록 앱',
  sourceMode: 'dictation',
  generatedBy: 'local-fallback',
};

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
  resetAndroidBackHandlersForTest();
});

afterEach(() => {
  hooks.store = null;
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

const newStore = (): Store => ({ index: 0, slots: [], effects: [] });

function render<P>(component: (props: P) => ReactNode, props: P, store: Store): ReactNode {
  hooks.store = store;
  store.index = 0;
  const tree = component(props);
  hooks.store = null;
  store.effects.splice(0).forEach((run) => {
    try {
      run();
    } catch {
      // 브라우저 전용 API를 쓰는 effect는 이 테스트의 관심 밖이다.
    }
  });
  return tree;
}

type Props = Record<string, any>;

function findElement(node: ReactNode, match: (element: ReactElement<Props>) => boolean): ReactElement<Props> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, match);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!node || typeof node !== 'object') return undefined;
  const element = node as ReactElement<Props>;
  return match(element) ? element : findElement(element.props.children, match);
}

const byType = (type: unknown) => (element: ReactElement<Props>) => element.type === type;
const byAction = (action: string) => (element: ReactElement<Props>) => element.props['data-action'] === action;

function fakeVoice() {
  let handlers: VoiceListeningHandlers = {};
  const client = {
    getCapabilities: () => ({ available: true, mode: 'native' as const, ttsAvailable: true }),
    ensureMicrophonePermission: vi.fn(async () => ({ granted: true, state: 'x' })),
    startListening: vi.fn(async (_options: unknown, next: VoiceListeningHandlers) => {
      handlers = next;
    }),
    stopListening: vi.fn(async () => undefined),
    speak: vi.fn(async () => undefined),
    stopSpeaking: vi.fn(async () => undefined),
    dispose: vi.fn(async () => undefined),
  };
  return { client, factory: () => client, say: (text: string) => handlers.onFinal?.(text) };
}

async function setup(overrides: Partial<VoiceBrainstormSheetProps> = {}) {
  const voice = fakeVoice();
  const props: { -readonly [K in keyof VoiceBrainstormSheetProps]: VoiceBrainstormSheetProps[K] } = {
    open: true,
    variant: 'mobile',
    connected: false,
    onClose: vi.fn(),
    onSendToHead: vi.fn(),
    onSaveToInbox: vi.fn(),
    onCompleteTurn: vi.fn(async () => ({ text: '질문' })),
    voiceClientFactory: voice.factory,
    apiKeyVault: createApiKeyVault({ plugin: null }),
    ...overrides,
  };
  const controller = createVoiceSheetController(() => props);
  await controller.start();
  return { controller, props, voice };
}

const view = (controller: VoiceSheetController, connected: boolean) =>
  VoiceBrainstormSheetView({
    state: controller.getState(), controller, variant: 'mobile', connected, canSaveToInbox: true,
  });

const OFFLINE_NOTICE = '집 PC 연결 끊김 · 오프라인 음성 메모지 모드로 기록한 뒤 아이디어 모음집에 보관할 수 있습니다';

describe('Head 협업 구체화 지시', () => {
  it('단건 정리본에도 동봉하고 원문 함수 출력은 유지한다', () => {
    const structured = formatDraftForHead(DRAFT, 'structured');
    expect(structured.startsWith('[아이디어 노트 정리본]')).toBe(true);
    expect(structured).toContain(HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE);
    expect(formatDraftForHead(DRAFT, 'raw')).toBe('[아이디어 노트 원문]\n산책 기록 앱');
  });
});

describe('오프라인 음성 메모지', () => {
  it('받아쓰기로 열고 로컬 정리 뒤 모음집에 보관하고 닫는다', async () => {
    const { controller, props, voice } = await setup();
    expect(controller.getState().mode).toBe('dictation');
    expect(renderToStaticMarkup(view(controller, false))).toContain(OFFLINE_NOTICE);

    voice.say('산책 기록 앱');
    findElement(view(controller, false), byAction('finish'))!.props.onClick();
    await flush();
    expect(props.onCompleteTurn).not.toHaveBeenCalled();

    const review = view(controller, false);
    expect(renderToStaticMarkup(review)).toContain('📥 아이디어 모음집에 보관 (정리본)');
    expect(findElement(review, byAction('save-raw'))).toBeDefined();
    expect(findElement(review, byAction('save-later'))).toBeUndefined();
    expect(findElement(review, byAction('send-structured'))!.props.disabled).toBe(true);
    expect(findElement(review, byAction('send-raw'))!.props.disabled).toBe(true);

    findElement(review, byAction('save-structured'))!.props.onClick();
    await flush();
    expect(props.onSaveToInbox).toHaveBeenCalledWith(
      expect.objectContaining({ rawTranscript: '산책 기록 앱', generatedBy: 'local-fallback' }), 'structured');
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onSendToHead).not.toHaveBeenCalled();
  });

  it('보관에 실패하면 시트와 초안을 유지한다', async () => {
    const { controller, props, voice } = await setup({
      onSaveToInbox: () => {
        throw new Error('quota');
      },
    });
    voice.say('산책 기록 앱');
    await controller.finish();
    await controller.saveToInbox('raw');
    expect(props.onClose).not.toHaveBeenCalled();
    expect(controller.getState().draft).not.toBeNull();
    expect(controller.getState().notice).toContain('보관하지 못했습니다');
  });

  it('온라인에서는 전송 버튼 아래에 나중에 보내기를 둔다', async () => {
    const { controller, voice } = await setup({ connected: true, initialMode: 'dictation' });
    voice.say('산책 기록 앱');
    await controller.finish();
    const review = view(controller, true);
    expect(findElement(review, byAction('send-structured'))!.props.disabled).toBe(false);
    expect(renderToStaticMarkup(review)).toContain('📥 나중에 보내기 (모음집 보관)');
    expect(findElement(review, byAction('save-structured'))).toBeUndefined();
  });

  it('녹음 중 연결이 끊기면 기록을 유지한 채 받아쓰기로 바꾼다', async () => {
    const { controller, props, voice } = await setup({ connected: true });
    expect(controller.getState().mode).toBe('conversational');
    voice.say('첫 생각');
    props.connected = false;
    controller.syncConnection();
    expect(controller.getState().mode).toBe('dictation');
    expect(controller.getState().turns.map((turn) => turn.text)).toEqual(['첫 생각']);
    expect(voice.client.stopListening).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('시트 컨테이너가 연결 변화를 컨트롤러에 전달하고 Gemini Live 설정은 바꾸지 않는다', async () => {
    const run = async (engine: 'subscription' | 'gemini-live') => {
      saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), engine });
      const voice = fakeVoice();
      const props: VoiceBrainstormSheetProps = {
        open: true, variant: 'mobile', connected: true, onClose: vi.fn(), onSendToHead: vi.fn(),
        voiceClientFactory: voice.factory, apiKeyVault: createApiKeyVault({ plugin: null }),
      };
      const store = newStore();
      render(VoiceBrainstormSheet, props, store);
      render(VoiceBrainstormSheet, props, store);
      await flush();
      render(VoiceBrainstormSheet, { ...props, connected: false }, store);
      const session = render(VoiceBrainstormSheet, { ...props, connected: false }, store) as ReactElement<Props>;
      return (session.props.session as VoiceSheetController).getState().mode;
    };
    expect(await run('subscription')).toBe('dictation');
    expect(await run('gemini-live')).toBe('conversational');
  });
});

const PROJECT: ProjectSummary = {
  id: 'proj-628',
  dirPath: 'C:/workspace/walk',
  name: '산책 앱',
  initials: 'WA',
  kitVersion: 'v1',
  orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro' },
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-27T00:00:00.000Z',
  roles: [{ rank: 'Head', dept: 'Head 지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' }],
};

function fakeConnection(options: { status?: 'connected' | 'disconnected'; accepted?: boolean } = {}) {
  const listeners = new Map<string, (payload: any) => void>();
  const stateListeners: ((state: any) => void)[] = [];
  const stateOf = (status: string) => ({
    status, endpoint: status === 'connected' ? { url: 'https://h', mode: 'lan', latencyMs: 1 } : null,
    lastSeq: 0, reconnectAttempt: 0, lastError: null,
  });
  const invoke = vi.fn(async (channel: string, _request?: unknown) => {
    if (channel === 'chat:open') return { sessionId: 's-head' };
    if (channel === 'chat:send') {
      return options.accepted === false ? { accepted: false, reason: 'rejected' } : { accepted: true };
    }
    return { ok: true };
  });
  const connection = {
    credentials: { trustTier: 'standard', hostId: 'host', deviceId: 'd' },
    hostLabel: 'host',
    hostId: 'host',
    pushRouter: {},
    bridge: {
      getConnectionState: () => stateOf(options.status ?? 'connected'),
      onConnectionStateChange: (listener: (state: any) => void) => {
        stateListeners.push(listener);
        return () => undefined;
      },
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(),
      completeVoiceBrainstorm: vi.fn(),
      ipc: {
        invoke,
        send: vi.fn(),
        on: (channel: string, listener: (payload: any) => void) => {
          listeners.set(channel, listener);
          return () => undefined;
        },
      },
    },
  } as unknown as MobileRemoteConnection;
  return { connection, invoke, listeners, setStatus: (status: string) => stateListeners.forEach((listener) => listener(stateOf(status))) };
}

function mountApp(fake: ReturnType<typeof fakeConnection>, projects: ProjectSummary[] = [PROJECT]) {
  const appStore = newStore();
  const shellStore = newStore();
  const appProps = { initialConnection: fake.connection, initialProjects: projects };
  const shellProps = () =>
    findElement(render(MobileAppRoot, appProps, appStore), byType(MobileShell))!.props as unknown as MobileShellProps;
  const shell = () => render(MobileShell, shellProps(), shellStore);
  return { shellProps, shell };
}

const enableLab = () => saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), enabled: true });
const seedIdea = (title = DRAFT.title) => addOfflineVoiceIdea({ variant: 'structured', draft: { ...DRAFT, title } });
const banner = (tree: ReactNode) => findElement(tree, byType(VoiceIdeaReconnectBanner));
const sentTexts = (invoke: ReturnType<typeof fakeConnection>['invoke']) =>
  invoke.mock.calls.filter(([channel]) => channel === 'chat:send')
    .map(([, request]) => (request as { parts: { text: string }[] }).parts[0]!.text);

describe('MobileShell 오프라인 진입', () => {
  it('콜드 스타트 오프라인에서도 메모·모음집 버튼으로 기록하고 보관한다', async () => {
    enableLab();
    seedIdea();
    const app = mountApp(fakeConnection({ status: 'disconnected' }), []);
    const memo = findElement(app.shell(), byAction('offline-voice-memo'))!;
    expect(findElement(app.shell(), byAction('open-idea-inbox'))!.props.children).toBe('📥 아이디어 모음집 (1)');
    expect(banner(app.shell())!.props.connected).toBe(false);

    memo.props.onClick();
    expect(app.shellProps().voiceBrainstorm).toMatchObject({ open: true, connected: false, projectContext: null });
    await app.shellProps().voiceBrainstorm!.onSaveToInbox!(DRAFT, 'raw');
    expect(loadOfflineVoiceIdeas()).toHaveLength(2);
    expect(findElement(app.shell(), byAction('open-idea-inbox'))!.props.children).toBe('📥 아이디어 모음집 (2)');
  });

  it('실험실 OFF면 진입 버튼이 없고, 온라인·프로젝트 로드 뒤에는 오프라인 메모 버튼이 없다', () => {
    seedIdea();
    const off = mountApp(fakeConnection({ status: 'disconnected' }), []);
    expect(findElement(off.shell(), byAction('offline-voice-memo'))).toBeUndefined();
    expect(findElement(off.shell(), byAction('open-idea-inbox'))).toBeUndefined();

    enableLab();
    const online = mountApp(fakeConnection());
    expect(findElement(online.shell(), byAction('offline-voice-memo'))).toBeUndefined();
    expect(findElement(online.shell(), byAction('open-idea-inbox'))).toBeDefined();
  });

  it('연결이 끊겨도 열린 시트를 닫지 않는다', () => {
    const fake = fakeConnection();
    const app = mountApp(fake);
    findElement(app.shellProps().chatSlot, byType(MobileChatComposer))!.props.onOpenVoice();
    fake.setStatus('disconnected');
    app.shellProps();
    expect(app.shellProps().voiceBrainstorm).toMatchObject({ open: true, connected: false });
  });
});

describe('재연결 1터치 배너', () => {
  it('모두 보내기는 성공한 뒤에만 보관함을 비운다', async () => {
    seedIdea('첫째');
    seedIdea('둘째');
    const fake = fakeConnection();
    const app = mountApp(fake);
    const props = banner(app.shell())!.props;
    expect(props).toMatchObject({ count: 2, connected: true, dismissed: false });

    await props.onSendAll();
    const [text] = sentTexts(fake.invoke);
    expect(text).toContain('[음성 아이디어 모음집 (2건)');
    expect(text).toContain(HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE);
    expect(text).toContain('> 산책 앱');
    expect(loadOfflineVoiceIdeas()).toHaveLength(0);
  });

  it('전송이 거부되면 던지고 보관을 유지한다', async () => {
    seedIdea();
    const app = mountApp(fakeConnection({ accepted: false }));
    await expect(banner(app.shell())!.props.onSendAll()).rejects.toThrow('rejected');
    expect(loadOfflineVoiceIdeas()).toHaveLength(1);
  });

  it('프로젝트가 아직 없으면 모두 보내기를 잠그고 보관을 유지한다', async () => {
    seedIdea();
    const app = mountApp(fakeConnection(), []);
    const props = banner(app.shell())!.props;
    expect(props.sending).toBe(true);
    await expect(props.onSendAll()).rejects.toThrow();
    expect(loadOfflineVoiceIdeas()).toHaveLength(1);
  });

  it('Head가 작업 중이면 예약 전송하고 비운다', async () => {
    seedIdea();
    const fake = fakeConnection();
    const app = mountApp(fake);
    app.shell();
    fake.listeners.get('chat:surface-state')!({ projectId: 'proj-628', roleKey: 'role-0', sessionId: 's-head', state: 'BUSY' });
    await banner(app.shell())!.props.onSendAll();
    expect(fake.invoke).toHaveBeenCalledWith('chat:queued-mutate', expect.objectContaining({ action: 'add' }));
    expect(loadOfflineVoiceIdeas()).toHaveLength(0);
  });

  it('골라 보내기 드로어에서 선택분만 보내고 수정·삭제·새 메모를 배선한다', async () => {
    enableLab();
    const keep = seedIdea('남길 것');
    const send = seedIdea('보낼 것');
    const fake = fakeConnection();
    const app = mountApp(fake);
    banner(app.shell())!.props.onOpenInbox();
    const drawer = () => findElement(app.shell(), byType(VoiceIdeaInboxDrawer))!.props;
    expect(drawer()).toMatchObject({ open: true, connected: true, targetProjectName: '산책 앱' });

    await drawer().onSendSelected([send]);
    expect(loadOfflineVoiceIdeas().map((item) => item.id)).toEqual([keep.id]);
    drawer().onUpdateIdea(keep.id, { ...DRAFT, title: '고친 제목' });
    expect(loadOfflineVoiceIdeas()[0]!.draft.title).toBe('고친 제목');

    drawer().onNewVoiceMemo();
    expect(drawer().open).toBe(false);
    expect(app.shellProps().voiceBrainstorm!.open).toBe(true);
    drawer().onDeleteIdea(keep.id);
    expect(loadOfflineVoiceIdeas()).toHaveLength(0);
  });

  it('닫은 배너는 새 메모나 재연결 때 다시 보인다', () => {
    seedIdea();
    const fake = fakeConnection();
    const app = mountApp(fake);
    const dismissed = () => banner(app.shell())!.props.dismissed;
    banner(app.shell())!.props.onDismiss();
    expect(dismissed()).toBe(true);

    seedIdea('새 메모');
    expect(dismissed()).toBe(false);

    banner(app.shell())!.props.onDismiss();
    fake.setStatus('disconnected');
    app.shell();
    fake.setStatus('connected');
    expect(dismissed()).toBe(false);
  });

  it('시트의 원문 전송에도 협업 구체화 지시를 동봉한다', async () => {
    const fake = fakeConnection();
    const app = mountApp(fake);
    findElement(app.shellProps().chatSlot, byType(MobileChatComposer))!.props.onOpenVoice();
    await app.shellProps().voiceBrainstorm!.onSendToHead(formatDraftForHead(DRAFT, 'raw'), 'raw');
    expect(sentTexts(fake.invoke)[0]).toBe(
      `${HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE}\n\n[아이디어 노트 원문]\n산책 기록 앱`);
  });
});

describe('정적 검증', () => {
  it('태블릿 파일은 모음집을 참조하지 않는다', () => {
    for (const file of ['src/renderer/tablet/TabletShell.tsx', 'src/renderer/tablet/tablet-entry.tsx']) {
      expect(readApp(file), file).not.toMatch(/VoiceIdea|idea-inbox|OfflineVoice/);
    }
  });

  it('변경 파일에 인라인 style과 HEX 색상이 없다', () => {
    for (const file of ['components/voice/VoiceBrainstormSheet.tsx', 'components/mobile/MobileShell.tsx',
      'mobile/mobile-entry.tsx', 'styles/v20-remote-mobile.css', 'styles/v22-voice-brainstorm.css']) {
      const source = readApp(`src/renderer/${file}`);
      expect(source, file).not.toMatch(/style=\{|style="/);
      expect(source, file).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    }
  });
});
