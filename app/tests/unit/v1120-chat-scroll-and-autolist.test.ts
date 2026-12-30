import { readFileSync } from 'node:fs';
import { createElement, type KeyboardEventHandler } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Composer, applyAutoListContinuation, clearComposerDraft, loadComposerDraft, saveComposerDraft } from '../../src/renderer/components/session/Composer';
import { SettingsView } from '../../src/renderer/components/views/SettingsView';
import type { GlobalData } from '../../src/renderer/data/useGlobal';
import { DEFAULT_GLOBAL_SETTINGS } from '../../src/renderer/logic/settings';
import {
  ChatNewMessagePopup,
  NativeChatView,
  createChatScrollJumpState,
  reconcileChatScrollItems,
  reconcileChatScrollPosition,
} from '../../src/renderer/components/session/NativeChatView';
import { emptyChatView, type ChatViewItem } from '../../src/renderer/logic/chat-stream';

const composerKeyDown = vi.hoisted(() => ({ handler: undefined as KeyboardEventHandler<HTMLTextAreaElement> | undefined }));
const chatScroll = vi.hoisted(() => ({
  element: null as HTMLElement | null,
  observe: undefined as (() => void | (() => void)) | undefined,
  wheel: undefined as ((event: { deltaY: number }) => void) | undefined,
  scroll: undefined as (() => void) | undefined,
}));
vi.mock(import('react'), async (importOriginal) => {
  const react = await importOriginal();
  return {
    ...react,
    useEffect: (effect: Parameters<typeof react.useEffect>[0], deps?: Parameters<typeof react.useEffect>[1]) => {
      if (chatScroll.element && effect.name === 'observeChatSize') chatScroll.observe = effect;
      react.useEffect(effect, deps);
    },
  };
});
vi.mock(import('react/jsx-dev-runtime'), async (importOriginal) => {
  const runtime = await importOriginal();
  return {
    ...runtime,
    jsxDEV: (...args: Parameters<typeof runtime.jsxDEV>) => {
      const [type, props] = args;
      if (type === 'textarea') {
        const textarea = props as { onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement> };
        if (textarea.onKeyDown) composerKeyDown.handler = textarea.onKeyDown;
      }
      if (type === 'div' && chatScroll.element) {
        const div = props as {
          className?: string;
          ref?: { current: HTMLElement | null };
          onWheel?: typeof chatScroll.wheel;
          onScroll?: typeof chatScroll.scroll;
        };
        if (div.className === 'stream' && div.ref) {
          div.ref.current = chatScroll.element;
          chatScroll.wheel = div.onWheel;
          chatScroll.scroll = div.onScroll;
        }
      }
      return runtime.jsxDEV(...args);
    },
  };
});

const at = '2026-12-21T00:00:00Z';
const assistant: ChatViewItem = { kind: 'assistant', id: 'a1', at, turnId: 't1', markdown: '응답', streaming: true };
const source = (path: string) => readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8');

describe('채팅 하단 추적', () => {
  it('상향 휠이 하단 추적을 즉시 끊고 크기 변경 관찰에서도 읽는 위치를 유지한다', () => {
    let notifyResize: (() => void) | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notifyResize = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    const metrics = { scrollTop: 500, clientHeight: 500, scrollHeight: 1000 };
    chatScroll.element = metrics as HTMLElement;
    try {
      const noop = () => undefined;
      renderToStaticMarkup(createElement(NativeChatView, {
        view: { ...emptyChatView('BUSY'), items: [assistant] }, aiName: 'Codex', loadingMore: false,
        onLoadMore: noop, onDecide: noop, onRetry: noop, onOpenMedia: noop,
      }));
      const cleanup = chatScroll.observe?.();
      expect(observe).toHaveBeenCalledWith(metrics);
      expect(notifyResize).toBeTypeOf('function');
      expect(chatScroll.wheel).toBeTypeOf('function');
      chatScroll.wheel?.({ deltaY: -12 });
      metrics.scrollHeight = 1200;
      notifyResize?.();
      expect(metrics.scrollTop).toBe(500);

      expect(chatScroll.scroll).toBeTypeOf('function');
      chatScroll.scroll?.();
      metrics.scrollTop = 700;
      chatScroll.scroll?.();
      metrics.scrollHeight = 1400;
      notifyResize?.();
      expect(metrics.scrollTop).toBe(1400);

      cleanup?.();
      expect(disconnect).toHaveBeenCalledOnce();
    } finally {
      chatScroll.element = null;
      chatScroll.observe = undefined;
      chatScroll.wheel = undefined;
      chatScroll.scroll = undefined;
      vi.unstubAllGlobals();
    }
  });

  it('하단 임계값 안의 작은 상향 스크롤에도 추적을 끊고 내려오면 새 응답을 따라간다', () => {
    const state = { ...createChatScrollJumpState([assistant]), atBottom: false };
    const metrics = { scrollTop: 490, clientHeight: 500, scrollHeight: 1000 };
    const up = reconcileChatScrollPosition(state, metrics, undefined, 500);
    const updated = [{ ...assistant, markdown: '응답 추가' }];
    expect(up.atBottom).toBe(false);
    expect(reconcileChatScrollItems(up, updated).shouldAutoScroll).toBe(false);

    const down = reconcileChatScrollPosition(up, { ...metrics, scrollTop: 500 }, undefined, 490);
    expect(down.atBottom).toBe(true);
    expect(reconcileChatScrollItems(down, updated).shouldAutoScroll).toBe(true);
  });

  it('콘텐츠 성장 후 지연된 스크롤 이벤트에서 하단 추적을 유지한다', () => {
    const state = createChatScrollJumpState([assistant]);
    const next = reconcileChatScrollPosition(state, { scrollTop: 500, clientHeight: 500, scrollHeight: 1200 }, undefined, 500);
    expect(next.atBottom).toBe(true);
    expect(reconcileChatScrollItems(next, [{ ...assistant, markdown: '응답 추가' }]).shouldAutoScroll).toBe(true);
  });

  it('실제로 위로 스크롤하면 신규 응답 도착 시 팝업을 표시하고 직접 전송하면 하단으로 복귀한다', () => {
    const state = createChatScrollJumpState([assistant]);
    const up = reconcileChatScrollPosition(state, { scrollTop: 380, clientHeight: 500, scrollHeight: 1000 }, undefined, 500);
    const items = [assistant, { ...assistant, id: 'a2' }];
    const unread = reconcileChatScrollItems(up, items);
    expect(unread.shouldAutoScroll).toBe(false);
    expect(unread.state).toMatchObject({ atBottom: false, unreadCount: 1 });
    expect(renderToStaticMarkup(createElement(ChatNewMessagePopup, {
      count: unread.state.unreadCount, preview: unread.state.preview, onJump: () => undefined,
    }))).toContain('↓ 새 메시지');
    expect(reconcileChatScrollItems(unread.state, [
      ...items, { kind: 'user', id: 'u1', at, turnId: 't2', text: '새 질문', origin: 'user' },
    ])).toMatchObject({ shouldAutoScroll: true, state: { atBottom: true, unreadCount: 0, preview: null } });
  });

  it('텍스트가 같아도 스트리밍 종료 시 하단을 다시 맞춘다', () => {
    expect(reconcileChatScrollItems(createChatScrollJumpState([assistant]), [
      { ...assistant, streaming: false },
    ]).shouldAutoScroll).toBe(true);
  });

  it('채팅 CSS에서 브라우저 스크롤 앵커링을 끄고 색상 토큰 규칙을 지킨다', () => {
    const css = source('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.stream\s*\{[^}]*overflow-anchor:\s*none;/);
    const settledRule = css.match(/\.stream > \.is-settled-turn\s*\{([^}]+)\}/)?.[1];
    expect(settledRule).toContain('contain: layout style paint;');
    expect(settledRule).not.toMatch(/content-visibility|contain-intrinsic-size/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(source('components/session/NativeChatView.tsx')).not.toMatch(/\sstyle\s*=/);
    const foldRules = css.match(/\.preview-links-fold[^{}]*\{[^}]*\}/g) ?? [];
    expect(foldRules.join('\n')).toContain('var(--');
    expect(foldRules.join('\n')).not.toMatch(/rgba?\(/i);
    expect(css).toMatch(/\.preview-links-fold\[open\]\s*>\s*\.preview-links-fold-summary\s+\.preview-links-fold-hint\s*\{\s*display:\s*none;/);
  });
});

describe('입력창 목록 자동 서식', () => {
  it.each([
    ['1. 첫째', '1. 첫째\n2. '],
    ['  10. 열', '  10. 열\n  11. '],
    ['- 항목', '- 항목\n- '],
    ['* 별', '* 별\n* '],
    ['2. ', ''],
    ['- ', ''],
  ])('%s에서 목록을 이어 쓰거나 종료한다', (text, nextText) => {
    expect(applyAutoListContinuation(text, text.length, text.length)).toEqual({ nextText, nextCursor: nextText.length });
  });

  it('선택 영역과 일반 줄에는 적용하지 않고 커서 뒤 본문을 보존한다', () => {
    expect(applyAutoListContinuation('- 항목', 2, 4)).toBeNull();
    expect(applyAutoListContinuation('일반', 2, 2)).toBeNull();
    expect(applyAutoListContinuation('앞줄\n2. 다음', 6, 6)).toEqual({ nextText: '앞줄\n2. \n3. 다음', nextCursor: 10 });
  });

  it.each([
    { enabled: undefined, composing: false, prevented: true },
    { enabled: false, composing: false, prevented: false },
    { enabled: true, composing: true, prevented: false },
  ])('목록 설정 $enabled 및 IME 조합 $composing 상태에서 Shift+Enter를 처리한다', ({ enabled, composing, prevented }) => {
    composerKeyDown.handler = undefined;
    renderToStaticMarkup(createElement(Composer, {
      target: 'Head', disabled: false, autoListFormat: enabled, onSend: () => true,
    }));
    const preventDefault = vi.fn();
    const frame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', frame);
    try {
      const handler = composerKeyDown.handler as KeyboardEventHandler<HTMLTextAreaElement> | undefined;
      expect(handler).toBeTypeOf('function');
      handler?.({
        key: 'Enter', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false,
        keyCode: 13, nativeEvent: { isComposing: composing },
        currentTarget: { value: '1. 첫째', selectionStart: 5, selectionEnd: 5 }, preventDefault,
      } as unknown as Parameters<KeyboardEventHandler<HTMLTextAreaElement>>[0]);
      expect(preventDefault).toHaveBeenCalledTimes(Number(prevented));
      expect(frame).toHaveBeenCalledTimes(Number(prevented));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { language: 'ko' as const, enabled: undefined, label: '입력창 목록 자동 서식 (1. → 2., -)' },
    { language: 'en' as const, enabled: false, label: 'Auto-continue lists in composer (1. → 2., -)' },
  ])('화면 탭에 $language 목록 설정과 체크 상태를 표시한다', ({ language, enabled, label }) => {
    const noop = () => undefined;
    const global: GlobalData = {
      settings: { ...DEFAULT_GLOBAL_SETTINGS, language, autoListFormat: enabled },
      quota: null, probedAt: null, probing: false, error: null, bgStatusMap: {},
      refreshBgStatus: noop, updateSettings: async () => null, setAwayMode: async () => null,
      shutdownProgress: null, startShutdown: async () => false, cancelShutdown: async () => false, probe: async () => true,
    };
    const html = renderToStaticMarkup(createElement(SettingsView, {
      policy: null, diagnose: null, theme: 'nocturne', global, projectId: 'demo', initialTab: 'display',
      onTheme: noop, onPolicy: noop, onOpenSetup: noop,
    }));
    expect(html).toContain(label);
    const input = html.match(/<input[^>]*aria-describedby="[^"]+-auto-list-hint"[^>]*>/)?.[0];
    expect(input).toContain('type="checkbox"');
    expect(input?.includes('checked=""')).toBe(enabled !== false);
  });

  it('SEC-11: 비밀 키 패턴이 포함된 초안은 메모리에서만 유지하고 localStorage 영속 저장을 건너뛴다', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });
    const secretDraft = `token=${'sk-'}${'x'.repeat(24)}`;
    try {
      saveComposerDraft('sec11:safe', '일반 초안');
      saveComposerDraft('sec11:secret', secretDraft);
      expect(loadComposerDraft('sec11:secret')).toBe(secretDraft);
      const persisted = stored.get('aistro:composer-drafts:v1') ?? '';
      expect(persisted).toContain('일반 초안');
      expect(persisted).not.toContain('sec11:secret');
      expect(persisted).not.toContain(secretDraft);
    } finally {
      clearComposerDraft('sec11:safe');
      clearComposerDraft('sec11:secret');
      vi.unstubAllGlobals();
    }
  });
});
