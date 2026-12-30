/**
 * TASK-623: 음성 브레인스토밍 UI. jsdom이 없어 컨트롤러는 직접 부르고,
 * 화면은 엘리먼트 트리에서 핸들러를 찾아 누른다. 컨테이너는 최소 훅 런타임으로 실행한다.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  active: false,
  index: 0,
  slots: [] as unknown[],
  effects: [] as (() => void)[],
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks.active) return actual.useState(initial);
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [hooks.slots[i], (next: unknown) => {
        hooks.slots[i] = typeof next === 'function' ? (next as (v: unknown) => unknown)(hooks.slots[i]) : next;
      }];
    },
    useRef: (initial: unknown) => {
      if (!hooks.active) return actual.useRef(initial);
      const i = hooks.index++;
      if (!(i in hooks.slots)) hooks.slots[i] = { current: initial };
      return hooks.slots[i];
    },
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
      if (!hooks.active) return actual.useEffect(effect, deps);
      const i = hooks.index++;
      const previous = hooks.slots[i] as { deps?: unknown[]; cleanup?: void | (() => void) } | undefined;
      if (previous && deps && deps.every((dep, n) => Object.is(dep, previous.deps?.[n]))) return undefined;
      hooks.effects.push(() => {
        previous?.cleanup?.();
        hooks.slots[i] = { deps, cleanup: effect() };
      });
      return undefined;
    },
  };
});

import {
  VOICE_ORGANIZE_TIMEOUT_MS,
  VOICE_SILENCE_MS,
  VoiceBrainstormSheet,
  VoiceBrainstormSheetView,
  VoiceBrainstormSettingsSection,
  createVoiceSheetController,
  loadVoiceBrainstormPrefs,
  saveVoiceBrainstormPrefs,
  subscribeVoiceBrainstormPrefs,
  VOICE_BRAINSTORM_PREFS_KEY,
  type VoiceBrainstormSheetProps,
  type VoiceSheetController,
} from '../../src/renderer/components/voice';
import { createApiKeyVault } from '../../src/renderer/logic/voice-brainstorm/api-key-vault';
import type { GeminiLiveAdapterOptions } from '../../src/renderer/logic/voice-brainstorm/gemini-live-adapter';
import { dispatchAndroidBack, resetAndroidBackHandlersForTest } from '../../src/renderer/remote/android-back';
import type { VoiceListeningHandlers } from '../../src/renderer/remote/voice-brainstorm-native';

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.stubGlobal('window', new EventTarget());
  Object.assign(hooks, { active: false, index: 0, slots: [], effects: [] });
  resetAndroidBackHandlersForTest();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

function renderHooked<P>(component: (props: P) => ReactNode, props: P): ReactNode {
  hooks.active = true;
  hooks.index = 0;
  const tree = component(props);
  hooks.active = false;
  hooks.effects.splice(0).forEach((run) => run());
  return tree;
}

type Props = Record<string, any>;

/** 훅 없는 엘리먼트 트리에서 `data-action`으로 노드를 찾는다. */
function find(node: ReactNode, action: string): Props | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, action);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!node || typeof node !== 'object') return undefined;
  const { props } = node as ReactElement<Props>;
  return props['data-action'] === action ? props : find(props.children, action);
}

function fakeVoice(options: { granted?: boolean } = {}) {
  let handlers: VoiceListeningHandlers = {};
  const client = {
    getCapabilities: () => ({ available: true, mode: 'native' as const, ttsAvailable: true }),
    ensureMicrophonePermission: vi.fn(async () => ({ granted: options.granted ?? true, state: 'x' })),
    startListening: vi.fn(async (_options: unknown, next: VoiceListeningHandlers) => {
      handlers = next;
    }),
    stopListening: vi.fn(async () => undefined),
    speak: vi.fn(async () => undefined),
    stopSpeaking: vi.fn(async () => undefined),
    dispose: vi.fn(async () => undefined),
  };
  return { client, factory: () => client, say: (text: string) => handlers.onFinal?.(text), hear: () => handlers };
}

function fakePlugin() {
  const values = new Map<string, string>();
  return {
    save: vi.fn(async ({ key, value }: { key: string; value: string }) => void values.set(key, value)),
    load: vi.fn(async ({ key }: { key: string }) => ({ value: values.get(key) ?? null })),
    clear: vi.fn(async ({ key }: { key: string }) => void values.delete(key)),
  };
}

async function setup(overrides: Partial<VoiceBrainstormSheetProps> = {}, granted = true) {
  const voice = fakeVoice({ granted });
  const props = {
    open: true,
    variant: 'mobile' as const,
    connected: true,
    onClose: vi.fn(),
    onSendToHead: vi.fn(),
    onCompleteTurn: vi.fn(async (_input: { mode: string; prompt: string }) => ({ text: '어떤 사용자를 위한 건가요?' })),
    voiceClientFactory: voice.factory,
    apiKeyVault: createApiKeyVault({ plugin: null }),
    ...overrides,
  };
  const controller = createVoiceSheetController(() => props);
  await controller.start();
  return { controller, props, voice };
}

const view = (controller: VoiceSheetController, extra: { variant?: 'mobile' | 'tablet'; readonly?: boolean } = {}) =>
  VoiceBrainstormSheetView({ state: controller.getState(), controller, variant: 'mobile', connected: true, ...extra });

const html = (controller: VoiceSheetController, extra: { variant?: 'mobile' | 'tablet'; readonly?: boolean } = {}) =>
  renderToStaticMarkup(view(controller, extra));

describe('voice-brainstorm-prefs', () => {
  it('기본값은 실험실 OFF다', () => {
    expect(loadVoiceBrainstormPrefs()).toEqual({
      enabled: false,
      defaultMode: 'conversational',
      engine: 'subscription',
      sttEngine: 'tinyasr',
      ttsEnabled: true,
    });
  });

  it('저장·조회·구독하고 모르는 필드는 저장하지 않는다', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeVoiceBrainstormPrefs(listener);
    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), enabled: true, apiKey: 'AIzaSECRET' } as never);
    expect(loadVoiceBrainstormPrefs().enabled).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(storage.get(VOICE_BRAINSTORM_PREFS_KEY)).not.toContain('AIzaSECRET');

    window.dispatchEvent(Object.assign(new Event('storage'), { key: VOICE_BRAINSTORM_PREFS_KEY }));
    expect(listener).toHaveBeenCalledTimes(2);
    window.dispatchEvent(Object.assign(new Event('storage'), { key: 'other' }));
    unsubscribe();
    saveVoiceBrainstormPrefs(loadVoiceBrainstormPrefs());
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('localStorage가 없어도 기본값을 돌려준다', () => {
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('window', undefined);
    expect(loadVoiceBrainstormPrefs().enabled).toBe(false);
    expect(() => saveVoiceBrainstormPrefs(loadVoiceBrainstormPrefs())).not.toThrow();
    expect(() => subscribeVoiceBrainstormPrefs(() => undefined)()).not.toThrow();
  });
});

describe('VoiceBrainstormSettingsSection', () => {
  it('기본 OFF에서는 토글만 그린다', () => {
    const out = renderToStaticMarkup(createElement(VoiceBrainstormSettingsSection));
    expect(out).toContain('실험실 · 아이디어 노트');
    expect(out).toContain('aria-checked="false"');
    expect(out).not.toContain('type="password"');
  });

  it('토글을 켜면 모드·엔진·키 입력을 보이고 키는 SecureVault에만 저장한다', async () => {
    const plugin = fakePlugin();
    const props = { apiKeyVault: createApiKeyVault({ plugin }) };
    const render = async () => {
      const tree = renderHooked(VoiceBrainstormSettingsSection, props);
      await flush();
      return tree;
    };

    find(await render(), 'toggle-enabled')!.onClick();
    let tree = await render();
    expect(find(tree, 'mode-dictation')).toBeDefined();
    expect(find(tree, 'key-input')!.type).toBe('password');
    expect(find(tree, 'engine-gemini-live')!.disabled).toBe(true);

    find(tree, 'key-input')!.onChange({ target: { value: 'AIzaTESTKEY1234567890' } });
    find(await render(), 'key-save')!.onClick();
    await flush();
    tree = await render();
    expect(plugin.save).toHaveBeenCalledWith({ key: 'gemini_live_api_key_v1', value: 'AIzaTESTKEY1234567890' });
    expect([...storage.values()].join()).not.toContain('AIzaTESTKEY');
    expect(find(tree, 'key-input')!.placeholder).toContain('••••7890');
    // 키를 저장해도 과금 엔진은 사용자가 직접 골라야 한다.
    expect(loadVoiceBrainstormPrefs().engine).toBe('subscription');
    find(tree, 'engine-gemini-live')!.onClick();
    expect(loadVoiceBrainstormPrefs().engine).toBe('gemini-live');

    find(await render(), 'key-delete')!.onClick();
    await flush();
    expect(plugin.clear).toHaveBeenCalled();
    expect(loadVoiceBrainstormPrefs().engine).toBe('subscription');
  });

  it('저장된 키가 없으면 gemini-live 설정을 구독으로 되돌린다', async () => {
    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), enabled: true, engine: 'gemini-live' });
    renderHooked(VoiceBrainstormSettingsSection, { apiKeyVault: createApiKeyVault({ plugin: fakePlugin() }) });
    await flush();
    expect(loadVoiceBrainstormPrefs().engine).toBe('subscription');
  });
});

describe('VoiceBrainstormSheet', () => {
  it('모바일·태블릿 variant를 그린다', async () => {
    const { controller } = await setup();
    expect(html(controller)).toContain('vb-sheet--mobile');
    expect(html(controller, { variant: 'tablet' })).toContain('vb-sheet--tablet');
    expect(html(controller)).toContain('무료 구독 · 0원');
  });

  it('모드를 전환하고 받아쓰기에서는 AI를 부르지 않는다', async () => {
    vi.useFakeTimers();
    const { controller, props, voice } = await setup();
    find(view(controller), 'mode-dictation')!.onClick();
    expect(controller.getState().mode).toBe('dictation');
    voice.say('첫 번째 생각');
    await vi.advanceTimersByTimeAsync(VOICE_SILENCE_MS * 2);
    expect(props.onCompleteTurn).not.toHaveBeenCalled();
    expect(find(view(controller), 'ask')).toBeUndefined();
    find(view(controller), 'mode-conversational')!.onClick();
    expect(controller.getState().mode).toBe('conversational');
  });

  it('대화형은 묵음 뒤 질문을 받아 읽고, 다시 말하면 낭독을 멈춘다', async () => {
    vi.useFakeTimers();
    const { controller, props, voice } = await setup();
    voice.say('산책 기록 앱을 만들고 싶어');
    await vi.advanceTimersByTimeAsync(VOICE_SILENCE_MS);
    expect(props.onCompleteTurn).toHaveBeenCalledWith(expect.objectContaining({ mode: 'conversational' }));
    expect(controller.getState().turns.map((turn) => turn.speaker)).toEqual(['user', 'assistant']);
    expect(voice.client.speak).toHaveBeenCalledWith('어떤 사용자를 위한 건가요?', { lang: 'ko-KR' });

    // 낭독 되울림은 낭독을 끊지 않고 사용자 발화로 넣지도 않는다.
    voice.hear().onPartial?.('어떤');
    expect(voice.client.stopSpeaking).not.toHaveBeenCalled();
    voice.say('어떤 사용자를 위한 건가요');
    expect(controller.getState().turns).toHaveLength(2);
    voice.hear().onPartial?.('강아지를');
    expect(voice.client.stopSpeaking).toHaveBeenCalled();
  });

  it('생각 중에 더 말하면 답변을 제자리에 넣고 낭독하지 않는다', async () => {
    let answer: (value: { text: string }) => void = () => undefined;
    const onCompleteTurn = vi.fn(() => new Promise<{ text: string }>((resolve) => {
      answer = resolve;
    }));
    const { controller, voice } = await setup({ onCompleteTurn });
    voice.say('첫 말');
    const asking = controller.askNow();
    await flush();
    voice.say('덧붙이는 말');
    answer({ text: '질문입니다' });
    await asking;
    expect(controller.getState().turns.map((turn) => turn.text)).toEqual(['첫 말', '질문입니다', '덧붙이는 말']);
    expect(voice.client.speak).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('마이크 권한이 거부되면 안내하고 녹음을 시작하지 않는다', async () => {
    const { controller, voice } = await setup({}, false);
    expect(html(controller)).toContain('마이크 권한이 필요합니다');
    expect(voice.client.startListening).not.toHaveBeenCalled();
  });

  async function organized(extra: Partial<VoiceBrainstormSheetProps> = {}) {
    const onCompleteTurn = vi.fn(async () => ({
      text: '{"title":"산책 앱","goal":"기록","features":["지도"],"constraints":[],"openQuestions":[]}',
    }));
    const context = await setup({ initialMode: 'dictation', onCompleteTurn, ...extra });
    context.voice.say('산책 기록 앱');
    context.voice.hear().onPartial?.('지도도 보여줘');
    find(view(context.controller), 'finish')!.onClick();
    await flush();
    return context;
  }

  it('종료 시 미확정 전사를 보존하고, 편집한 정리본을 보낸 뒤 닫는다', async () => {
    const { controller, props, voice } = await organized();
    expect(voice.client.stopListening).toHaveBeenCalled();
    expect(controller.getState().draft?.rawTranscript).toBe('산책 기록 앱\n지도도 보여줘');
    expect(html(controller)).toContain('원문 전체 보기');

    find(view(controller), 'field-title')!.onChange({ target: { value: '고친 제목' } });
    find(view(controller), 'field-features')!.onChange({ target: { value: '- 지도\n알림' } });
    find(view(controller), 'send-structured')!.onClick();
    await flush();
    expect(props.onSendToHead).toHaveBeenCalledWith(expect.stringContaining('## 제목\n고친 제목'), 'structured');
    expect(vi.mocked(props.onSendToHead).mock.calls[0]![0]).toContain('- 지도\n- 알림');
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('원문 그대로 보내기는 raw 문구를 넘긴다', async () => {
    const { controller, props } = await organized();
    find(view(controller), 'send-raw')!.onClick();
    await flush();
    expect(props.onSendToHead).toHaveBeenCalledWith('[아이디어 노트 원문]\n산책 기록 앱\n지도도 보여줘', 'raw');
  });

  it('전송에 실패하면 시트와 초안을 유지한다', async () => {
    const { controller, props } = await organized({
      onSendToHead: vi.fn(async () => {
        throw new Error('down');
      }),
    });
    await controller.send('raw');
    expect(props.onClose).not.toHaveBeenCalled();
    expect(controller.getState().draft).not.toBeNull();
    expect(controller.getState().notice).toContain('전송하지 못했습니다');
  });

  it('readonly 기기와 빈 원문은 전송을 막는다', async () => {
    const { controller, props } = await organized({ readonly: true });
    expect(find(view(controller, { readonly: true }), 'send-raw')!.disabled).toBe(true);
    await controller.send('raw');
    expect(props.onSendToHead).not.toHaveBeenCalled();

    const empty = await setup();
    await empty.controller.finish();
    expect(find(view(empty.controller), 'send-structured')!.disabled).toBe(true);
    expect(empty.props.onCompleteTurn).not.toHaveBeenCalled();
  });

  it('오프라인과 요청 실패는 local-fallback으로 정리한다', async () => {
    const offline = await setup({ connected: false });
    offline.voice.say('기능을 추가하고 싶어');
    await offline.controller.finish();
    expect(offline.props.onCompleteTurn).not.toHaveBeenCalled();
    expect(offline.controller.getState().draft?.generatedBy).toBe('local-fallback');

    const failing = await setup({
      onCompleteTurn: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    failing.voice.say('기능을 추가하고 싶어');
    await failing.controller.finish();
    expect(failing.controller.getState().draft?.generatedBy).toBe('local-fallback');
    expect(failing.controller.getState().draft?.rawTranscript).toBe('기능을 추가하고 싶어');
  });

  it('응답이 없으면 시간 초과 뒤 local-fallback으로 정리한다', async () => {
    vi.useFakeTimers();
    const { controller, voice } = await setup({ onCompleteTurn: () => new Promise(() => undefined) });
    voice.say('기능을 추가하고 싶어');
    const done = controller.finish();
    await vi.advanceTimersByTimeAsync(VOICE_ORGANIZE_TIMEOUT_MS);
    await done;
    expect(controller.getState().draft?.generatedBy).toBe('local-fallback');
  });

  async function liveSetup(connect: () => Promise<void>) {
    saveVoiceBrainstormPrefs({ ...loadVoiceBrainstormPrefs(), engine: 'gemini-live' });
    const apiKeyVault = createApiKeyVault({ plugin: fakePlugin() });
    await apiKeyVault.save('AIzaTESTKEY1234567890');
    let emit: GeminiLiveAdapterOptions['onEvent'] = () => undefined;
    const adapter = {
      isReady: () => true,
      connect: vi.fn(connect),
      sendTextTurn: vi.fn((_text: string) => true),
      sendPcmAudioChunk: () => true,
      interrupt: vi.fn(() => true),
      disconnect: vi.fn(),
    };
    const context = await setup({
      apiKeyVault,
      geminiLiveFactory: (options) => {
        emit = options.onEvent;
        return adapter;
      },
    });
    await flush();
    return { ...context, adapter, emit: (event: Parameters<typeof emit>[0]) => emit(event) };
  }

  it('Gemini Live 전사를 표시하고 다시 말하면 interrupt한다', async () => {
    const { controller, voice, adapter, emit, props } = await liveSetup(async () => undefined);
    expect(html(controller)).toContain('Gemini Live');
    voice.say('산책 앱');
    const asking = controller.askNow();
    await flush();
    expect(adapter.sendTextTurn).toHaveBeenCalledWith('산책 앱');
    emit({ type: 'output-transcript', text: '누가 ' });
    expect(controller.getState().streamingReply).toBe('누가 ');
    voice.say('잠깐만');
    await asking;
    expect(adapter.interrupt).toHaveBeenCalled();
    expect(controller.getState().turns.map((turn) => turn.text)).toEqual(['산책 앱', '누가', '잠깐만']);
    expect(props.onCompleteTurn).not.toHaveBeenCalled();
    controller.dispose();
    expect(adapter.disconnect).toHaveBeenCalled();
  });

  it('Gemini Live 연결 실패는 구독 모드로 폴백한다', async () => {
    const { controller, voice, props } = await liveSetup(async () => {
      throw new Error('refused');
    });
    voice.say('산책 앱');
    await controller.askNow();
    expect(props.onCompleteTurn).toHaveBeenCalledTimes(1);
    expect(controller.getState().liveActive).toBe(false);
    expect(controller.getState().notice).toContain('구독 모드로 전환');
    controller.dispose();
  });

  it('Android 뒤로가기는 시트를 닫고 세션을 정리한 뒤 핸들러를 해제한다', async () => {
    const { props, voice } = await setup();
    expect(dispatchAndroidBack()).toBe(true);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(voice.client.dispose).toHaveBeenCalledTimes(1);
    expect(dispatchAndroidBack()).toBe(false);
  });

  it('컨테이너는 open일 때만 등록하고 닫히면 dispose한다', async () => {
    const voice = fakeVoice();
    const props: VoiceBrainstormSheetProps = {
      open: true,
      variant: 'mobile',
      connected: true,
      onClose: vi.fn(),
      onSendToHead: vi.fn(),
      voiceClientFactory: voice.factory,
    };
    renderHooked(VoiceBrainstormSheet, { ...props, open: false });
    expect(dispatchAndroidBack()).toBe(false);
    renderHooked(VoiceBrainstormSheet, props);
    await flush();
    expect(voice.client.startListening).toHaveBeenCalledTimes(1);
    renderHooked(VoiceBrainstormSheet, { ...props, open: false });
    expect(voice.client.dispose).toHaveBeenCalledTimes(1);
    expect(dispatchAndroidBack()).toBe(false);
  });
});

describe('정적 검증', () => {
  it('TSX·CSS에 인라인 style과 HEX 색상이 없다', () => {
    const files = [
      'components/voice/VoiceBrainstormSheet.tsx',
      'components/voice/VoiceBrainstormSettingsSection.tsx',
      'styles/v22-voice-brainstorm.css',
    ];
    for (const file of files) {
      const source = readFileSync(fileURLToPath(new URL(`../../src/renderer/${file}`, import.meta.url)), 'utf8');
      expect(source, file).not.toMatch(/style=|\.style\b/);
      expect(source, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });
});
