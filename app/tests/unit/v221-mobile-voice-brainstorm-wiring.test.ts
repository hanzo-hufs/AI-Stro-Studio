/**
 * TASK-625: `대화형 세션` 역할 헌장 자동 주입 · 닫기 2단계 보호 · 모바일 단독 장착 배선.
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
    useCallback: (fn: () => unknown, deps: unknown[]) => (hooks.store ? fn : actual.useCallback(fn, deps)),
    useEffect: (run: () => void, deps?: unknown[]) => (hooks.store ? effect(run, deps) : actual.useEffect(run, deps)),
    useLayoutEffect: (run: () => void, deps?: unknown[]) =>
      (hooks.store ? undefined : actual.useLayoutEffect(run, deps)),
    useDeferredValue: <T,>(v: T) => v,
  };
});

import type { ProjectSummary } from '../../contracts/ipc-channels';
import { MobileChatComposer, type MobileChatComposerProps } from '../../src/renderer/components/mobile/MobileDeptChatSheet';
import { MobileSettingsTab } from '../../src/renderer/components/mobile/MobileSettingsTab';
import { MobileShell, type MobileShellProps } from '../../src/renderer/components/mobile/MobileShell';
import {
  VoiceBrainstormSheet,
  VoiceBrainstormSheetView,
  createVoiceSheetController,
  loadVoiceBrainstormPrefs,
  saveVoiceBrainstormPrefs,
  type VoiceBrainstormSheetProps,
  type VoiceSheetController,
} from '../../src/renderer/components/voice';
import {
  CONVERSATIONAL_SESSION_DUTIES,
  CONVERSATIONAL_SESSION_FORBIDDEN_BOUNDARIES,
  buildConversationalSessionSystemInstruction,
  buildConversationalTurnPrompt,
  buildOrganizeDraftPrompt,
  createApiKeyVault,
  createConversationalSessionInit,
  createGeminiLiveAdapter,
  type GeminiLiveSocket,
} from '../../src/renderer/logic/voice-brainstorm';
import { MobileAppRoot, type MobileRemoteConnection } from '../../src/renderer/mobile/mobile-entry';
import { dispatchAndroidBack, resetAndroidBackHandlersForTest } from '../../src/renderer/remote/android-back';
import type { VoiceListeningHandlers } from '../../src/renderer/remote/voice-brainstorm-native';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (path: string) => readFileSync(resolve(APP_ROOT, path), 'utf8');
const CONTEXT = { projectId: 'proj-625', projectName: '산책 앱', projectSummary: '강아지 산책 기록' };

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

function expectCharter(text: string): void {
  CONVERSATIONAL_SESSION_DUTIES.forEach((duty) => expect(text).toContain(duty));
  CONVERSATIONAL_SESSION_FORBIDDEN_BOUNDARIES.forEach((rule) => expect(text).toContain(rule));
  expect(text).toContain('프로젝트 이름: 산책 앱');
  expect(text).toContain('한 줄 요약: 강아지 산책 기록');
}

function liveSetupText(extra: { projectContext?: typeof CONTEXT; systemInstruction?: string }): string {
  const sent: string[] = [];
  const socket: GeminiLiveSocket = {
    onopen: null, onmessage: null, onerror: null, onclose: null,
    send: (data) => void sent.push(data),
    close: () => undefined,
  };
  const adapter = createGeminiLiveAdapter({ apiKey: 'k', onEvent: () => undefined, createWebSocket: () => socket, ...extra });
  void adapter.connect().catch(() => undefined);
  socket.onopen!({});
  adapter.disconnect();
  return JSON.parse(sent[0]!).setup.systemInstruction.parts[0].text;
}

describe('역할 헌장 자동 주입', () => {
  it('대화 턴·정리 프롬프트 맨 앞에 헌장과 프로젝트 최소 맥락을 싣는다', () => {
    const conversation = buildConversationalTurnPrompt([], '안녕', { projectContext: CONTEXT });
    expect(conversation.startsWith('[대화형 세션 역할 헌장')).toBe(true);
    expectCharter(conversation);

    const organize = buildOrganizeDraftPrompt([], 'dictation', { projectContext: CONTEXT });
    expect(organize.startsWith('[대화형 세션 1차 정리 역할 헌장')).toBe(true);
    expect(organize).toContain('프로젝트 이름: 산책 앱');

    const sessionInit = createConversationalSessionInit({ projectContext: CONTEXT });
    expect(buildConversationalTurnPrompt([], '안녕', { sessionInit }).startsWith(sessionInit.systemInstruction)).toBe(true);
    expect(buildOrganizeDraftPrompt([], 'dictation', { sessionInit }).startsWith(sessionInit.organizeInstruction)).toBe(true);
  });

  it('기존 2인자 호출도 헌장을 싣는다', () => {
    expect(buildConversationalTurnPrompt([], '안녕').startsWith(buildConversationalSessionSystemInstruction())).toBe(true);
    expect(buildOrganizeDraftPrompt([], 'dictation')).toContain('1차 정리 역할 헌장');
  });

  it('Gemini Live setup.systemInstruction 기본값이 헌장이고 직접 지정이 우선한다', () => {
    expectCharter(liveSetupText({ projectContext: CONTEXT }));
    expect(liveSetupText({ systemInstruction: '직접 지정' })).toBe('직접 지정');
  });
});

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
  return { client, factory: () => client, say: (t: string) => handlers.onFinal?.(t), hear: (t: string) => handlers.onPartial?.(t) };
}

async function setup(overrides: Partial<VoiceBrainstormSheetProps> = {}) {
  const voice = fakeVoice();
  const props = {
    open: true,
    variant: 'mobile' as const,
    connected: true,
    projectContext: CONTEXT,
    onClose: vi.fn(),
    onSendToHead: vi.fn(),
    onCompleteTurn: vi.fn(async (_input: { mode: string; prompt: string }) => ({ text: '누가 쓰나요?' })),
    voiceClientFactory: voice.factory,
    apiKeyVault: createApiKeyVault({ plugin: null }),
    ...overrides,
  };
  const controller = createVoiceSheetController(() => props);
  await controller.start();
  return { controller, props, voice };
}

const sheetHtml = (controller: VoiceSheetController) =>
  renderToStaticMarkup(
    VoiceBrainstormSheetView({ state: controller.getState(), controller, variant: 'mobile', connected: true }),
  );

const WARNING = '아직 보내지 않은 내용이 있습니다. 한 번 더 누르면 닫힙니다.';

describe('대화형 세션 1회성 초기화', () => {
  it('세션마다 새 sessionId를 만들고 대화·정리 프롬프트에 같은 지침을 싣는다', async () => {
    const first = await setup();
    const second = await setup();
    const init = first.controller.getSessionInit();
    expect(init.sessionId).not.toBe(second.controller.getSessionInit().sessionId);
    expect(sheetHtml(first.controller)).toContain('대화형 세션 · Head와 분리됨 · 산책 앱');

    first.voice.say('산책 기록');
    await first.controller.askNow();
    await first.controller.finish();
    const prompts = vi.mocked(first.props.onCompleteTurn!).mock.calls.map(([input]) => input.prompt);
    expect(prompts[0]!.startsWith(init.systemInstruction)).toBe(true);
    expect(prompts[1]!.startsWith(init.organizeInstruction)).toBe(true);
  });

  it('Gemini Live 어댑터에 세션 맥락을 넘긴다', async () => {
    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), engine: 'gemini-live' });
    const vault = createApiKeyVault({ plugin: null });
    await vault.save('AIzaTESTKEY1234567890');
    const factory = vi.fn((_options: { projectContext?: unknown; systemInstruction?: string }) => {
      throw new Error('stop');
    });
    const { controller, voice } = await setup({ apiKeyVault: vault, geminiLiveFactory: factory });
    await flush();
    voice.say('산책 기록');
    await controller.askNow();
    expect(factory.mock.calls[0]![0].projectContext).toBe(controller.getSessionInit().projectContext);
    expect(factory.mock.calls[0]![0].systemInstruction).toBeUndefined();
    controller.dispose();
  });
});

describe('닫기 2단계 보호', () => {
  it('발화가 있으면 첫 뒤로가기는 일시정지와 안내만, 두 번째에 닫는다', async () => {
    const { controller, props, voice } = await setup();
    voice.say('산책 기록');
    expect(dispatchAndroidBack()).toBe(true);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(voice.client.stopListening).toHaveBeenCalledTimes(1);
    expect(controller.getState().status).toBe('paused');
    expect(sheetHtml(controller)).toContain(WARNING);

    expect(dispatchAndroidBack()).toBe(true);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('미확정 전사만 있어도 보호하고, 다시 작업하면 확인 상태를 푼다', async () => {
    const { controller, props, voice } = await setup();
    voice.hear('아직 말하는 중');
    controller.requestClose();
    expect(controller.getState().turns.map((turn) => turn.text)).toEqual(['아직 말하는 중']);

    await controller.listen();
    expect(sheetHtml(controller)).not.toContain(WARNING);
    controller.requestClose();
    expect(props.onClose).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('review 초안도 보호한다', async () => {
    const { controller, props, voice } = await setup({ connected: false });
    voice.say('산책 기록');
    await controller.finish();
    controller.requestClose();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(sheetHtml(controller)).toContain(WARNING);
    controller.requestClose();
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('기록이 비어 있으면 즉시 닫는다', async () => {
    const { controller, props } = await setup();
    controller.requestClose();
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('모바일 설정 탭', () => {
  it('실험실 음성 브레인스토밍을 기본 OFF로 그리고 pcSettingsSlot을 유지한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileSettingsTab, {
        connectionState: { status: 'disconnected', endpoint: null, lastSeq: 0, reconnectAttempt: 0, lastError: null },
        onDisconnectHost: () => undefined,
        pcSettingsSlot: 'PC-SLOT',
      }),
    );
    expect(html).toContain('실험실 · 아이디어 노트');
    expect(html).toContain('aria-label="아이디어 노트 켜기"');
    expect(html).toMatch(/aria-checked="false" aria-label="아이디어 노트 켜기"/);
    expect(html).toContain('PC-SLOT');
  });
});

const composerProps: MobileChatComposerProps = {
  draft: '',
  onDraftChange: () => undefined,
  disabled: false,
  placeholder: '',
  inputAriaLabel: 'Head 지휘 메시지 입력',
  onSubmit: () => undefined,
};

const PROJECT: ProjectSummary = {
  id: 'proj-625',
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

function fakeConnection(sendReply: { accepted: boolean; reason?: string } = { accepted: true }) {
  const listeners = new Map<string, (payload: any) => void>();
  const invoke = vi.fn(async (channel: string, _request?: unknown) => {
    if (channel === 'chat:open') return { sessionId: 's-head' };
    if (channel === 'chat:send') return sendReply;
    return { ok: true };
  });
  const completeVoiceBrainstorm = vi.fn(async () => ({ text: '질문', provider: 'agy' }));
  const connection = {
    credentials: { trustTier: 'standard', hostId: 'host', deviceId: 'd' },
    hostLabel: 'host',
    hostId: 'host',
    pushRouter: {},
    bridge: {
      getConnectionState: () => ({
        status: 'connected', endpoint: { url: 'https://h', mode: 'lan', latencyMs: 1 }, lastSeq: 0,
        reconnectAttempt: 0, lastError: null,
      }),
      onConnectionStateChange: () => () => undefined,
      completeVoiceBrainstorm,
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
  return { connection, invoke, completeVoiceBrainstorm, listeners };
}

/** 앱 루트를 그려 🎙️를 누르고 MobileShell에 전달된 시트 props를 읽는다. */
function openVoiceFromApp(fake: ReturnType<typeof fakeConnection>) {
  const store = newStore();
  const shell = () => {
    const tree = render(MobileAppRoot, { initialConnection: fake.connection, initialProjects: [PROJECT] }, store);
    return findElement(tree, byType(MobileShell))!.props as unknown as MobileShellProps;
  };
  const composer = findElement(shell().chatSlot, byType(MobileChatComposer))!;
  composer.props.onOpenVoice();
  return { shell };
}

describe('모바일 Head 지휘 채팅 진입', () => {
  it('실험실 OFF면 🎙️ 버튼이 없고 ON이면 있다', () => {
    const off = renderToStaticMarkup(createElement(MobileChatComposer, { ...composerProps, onOpenVoice: () => undefined }));
    expect(off).not.toContain('아이디어 노트 열기');

    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), enabled: true });
    const on = renderToStaticMarkup(createElement(MobileChatComposer, { ...composerProps, onOpenVoice: () => undefined }));
    expect(on).toContain('aria-label="아이디어 노트 열기"');
    // 부서 직접 개입 입력창은 핸들러를 넘기지 않는다.
    expect(renderToStaticMarkup(createElement(MobileChatComposer, composerProps))).not.toContain('아이디어 노트 열기');
  });

  it('설정 변경을 실시간으로 반영한다', () => {
    const store = newStore();
    const props = { ...composerProps, onOpenVoice: vi.fn() };
    const button = () => findElement(render(MobileChatComposer, props, store),
      (element) => element.props['aria-label'] === '아이디어 노트 열기');
    expect(button()).toBeUndefined();
    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), enabled: true });
    button()!.props.onClick();
    expect(props.onOpenVoice).toHaveBeenCalledTimes(1);
  });

  it('MobileShell은 받은 props로 모바일 시트를 마운트한다', () => {
    const fake = fakeConnection();
    const { shell } = openVoiceFromApp(fake);
    const sheet = findElement(render(MobileShell, shell(), newStore()), byType(VoiceBrainstormSheet))!;
    expect(sheet.props).toMatchObject({
      open: true,
      variant: 'mobile',
      connected: true,
      readonly: false,
      projectContext: { projectId: 'proj-625', projectName: '산책 앱' },
    });
  });

  it('completeVoiceBrainstorm과 Head 전송에 실배선하고 닫으면 시트를 접는다', async () => {
    const fake = fakeConnection();
    const { shell } = openVoiceFromApp(fake);
    const voice = shell().voiceBrainstorm!;
    const input = { mode: 'organize' as const, prompt: 'p' };
    await voice.onCompleteTurn!(input);
    expect(fake.completeVoiceBrainstorm).toHaveBeenCalledWith(input);

    await voice.onSendToHead('정리본', 'structured');
    expect(fake.invoke).toHaveBeenCalledWith('chat:send', { sessionId: 's-head', parts: [{ type: 'text', text: '정리본' }] });

    voice.onClose();
    expect(shell().voiceBrainstorm!.open).toBe(false);
  });

  it('Head가 작업 중이면 예약 전송한다', async () => {
    const fake = fakeConnection();
    const { shell } = openVoiceFromApp(fake);
    fake.listeners.get('chat:surface-state')!({ projectId: 'proj-625', roleKey: 'role-0', sessionId: 's-head', state: 'BUSY' });
    await shell().voiceBrainstorm!.onSendToHead('정리본', 'structured');
    expect(fake.invoke).toHaveBeenCalledWith(
      'chat:queued-mutate', expect.objectContaining({ projectId: 'proj-625', action: 'add', text: '정리본' }));
    expect(fake.invoke).not.toHaveBeenCalledWith('chat:send', expect.anything());
  });

  it('전송이 거부되면 던져서 초안을 보존한다', async () => {
    const fake = fakeConnection({ accepted: false, reason: 'rejected' });
    const { shell } = openVoiceFromApp(fake);
    await expect(shell().voiceBrainstorm!.onSendToHead('정리본', 'raw')).rejects.toThrow('rejected');
  });
});

describe('단독 장착 정적 검증', () => {
  it('태블릿 파일은 음성 브레인스토밍을 참조하지 않는다', () => {
    for (const file of ['src/renderer/tablet/TabletShell.tsx', 'src/renderer/tablet/tablet-entry.tsx']) {
      expect(readApp(file), file).not.toMatch(/VoiceBrainstorm|onOpenVoice/);
    }
  });

  it('변경한 모바일 파일에 인라인 style과 HEX 색상이 없다', () => {
    for (const file of ['components/mobile/MobileDeptChatSheet.tsx', 'components/mobile/MobileSettingsTab.tsx',
      'components/mobile/MobileShell.tsx', 'mobile/mobile-entry.tsx', 'styles/v20-remote-mobile.css']) {
      const source = readApp(`src/renderer/${file}`);
      expect(source, file).not.toMatch(/style=\{|style="/);
      expect(source, file).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    }
  });
});
