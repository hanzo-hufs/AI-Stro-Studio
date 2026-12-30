import { readFileSync } from 'node:fs';
import { isValidElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addOfflineVoiceIdea,
  clearOfflineVoiceIdeas,
  formatIdeaInboxForHead,
  HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE,
  loadOfflineVoiceIdeas,
  MAX_OFFLINE_VOICE_IDEAS,
  OFFLINE_VOICE_IDEAS_STORAGE_KEY,
  removeOfflineVoiceIdea,
  removeOfflineVoiceIdeas,
  subscribeOfflineVoiceIdeas,
  updateOfflineVoiceIdea,
} from '../../src/renderer/logic/voice-brainstorm/idea-inbox';
import type { VoiceStructuredDraft } from '../../src/renderer/logic/voice-brainstorm/types';
import {
  VoiceIdeaInboxDrawer,
  VoiceIdeaReconnectBanner,
  type VoiceIdeaInboxDrawerProps,
  type VoiceIdeaReconnectBannerProps,
} from '../../src/renderer/components/voice/VoiceIdeaInboxDrawer';
import { dispatchAndroidBack, registerAndroidBackHandler } from '../../src/renderer/remote/android-back';

// DOM 실행 환경이 없는 단위 테스트에서 React 훅의 렌더·정리 주기를 모사한다.
const hooks = vi.hoisted(() => ({
  index: 0,
  slots: [] as unknown[],
  effects: [] as (() => void)[],
  cleanup: new Map<number, () => void>(),
}));

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useId: () => 'inbox-title',
  useRef: (initial: unknown) => {
    const index = hooks.index++;
    return hooks.slots[index] ??= { current: initial };
  },
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === 'function' ? initial() : initial;
    return [hooks.slots[index], (next: unknown) => {
      hooks.slots[index] = typeof next === 'function' ? next(hooks.slots[index]) : next;
    }];
  },
  useEffect: (effect: () => undefined | void | (() => void), deps: readonly unknown[]) => {
    const index = hooks.index++;
    const previous = hooks.slots[index] as readonly unknown[] | undefined;
    if (previous && deps.every((dep, i) => Object.is(dep, previous[i]))) return;
    hooks.slots[index] = deps;
    hooks.effects.push(() => {
      hooks.cleanup.get(index)?.();
      const cleanup = effect();
      if (cleanup) hooks.cleanup.set(index, cleanup);
    });
  },
}));

function unmount() {
  for (const cleanup of hooks.cleanup.values()) cleanup();
  hooks.cleanup.clear();
  hooks.slots = [];
}

let storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
let events: EventTarget;
const key = OFFLINE_VOICE_IDEAS_STORAGE_KEY;
const draft: VoiceStructuredDraft = {
  title: '분류 도구',
  goal: '회의 메모 정리',
  features: ['검색'],
  constraints: ['오프라인'],
  openQuestions: ['태그가 필요한가?'],
  rawTranscript: '회의 메모를 요약하고 싶어요.',
  sourceMode: 'dictation',
  generatedBy: 'local-fallback',
};

function add(variant: 'structured' | 'raw' = 'structured') {
  return addOfflineVoiceIdea({ variant, draft, projectName: '기록 프로젝트 A' });
}

beforeEach(() => {
  const values = new Map<string, string>();
  storage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => { values.set(name, value); },
    removeItem: (name) => { values.delete(name); },
  };
  events = new EventTarget();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', events);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-27T12:00:00.000Z'));
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('아이디어 모음집 저장소', () => {
  it('최신순으로 저장하고 모든 편집 필드를 갱신하며 개별·일괄·전체 삭제한다', () => {
    const first = add();
    vi.setSystemTime(first.createdAtMs + 1);
    const second = add('raw');
    const third = add();
    const fourth = add();
    expect(loadOfflineVoiceIdeas()).toEqual([fourth, third, second, first]);
    const patch = { title: '새 제목', goal: '새 목표', features: ['알림'], constraints: [], openQuestions: [], rawTranscript: '수정 원문' };
    const updated = updateOfflineVoiceIdea(first.id, patch, storage);
    expect(updated).toEqual({ ...first, updatedAtMs: first.createdAtMs + 1, draft: { ...draft, ...patch } });
    expect(loadOfflineVoiceIdeas(storage).at(-1)).toEqual(updated);
    expect(updateOfflineVoiceIdea('missing', patch)).toBeUndefined();
    removeOfflineVoiceIdea(first.id);
    removeOfflineVoiceIdeas([second.id, third.id]);
    expect(loadOfflineVoiceIdeas()).toEqual([fourth]);
    clearOfflineVoiceIdeas();
    expect(storage.getItem(key)).toBeNull();
  });

  it('같은 시각에 저장해도 최신 50건과 고유 ID를 유지한다', () => {
    const first = add();
    const inserted = Array.from({ length: MAX_OFFLINE_VOICE_IDEAS }, () => add());
    const saved = loadOfflineVoiceIdeas();
    expect(saved).toEqual(inserted.reverse());
    expect(new Set(saved.map(({ id }) => id)).size).toBe(50);
    expect(saved.some(({ id }) => id === first.id)).toBe(false);
  });

  it('손상된 저장값을 무시하고 다음 추가에서 복구한다', () => {
    for (const broken of ['{', 'null', '[null]', '[{"draft":{}}]']) {
      storage.setItem(key, broken);
      expect(loadOfflineVoiceIdeas()).toEqual([]);
    }
    const recovered = add();
    expect(loadOfflineVoiceIdeas()).toEqual([recovered]);
  });

  it('저장소나 window가 없는 환경에서 안전하게 호출할 수 있다', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('localStorage', undefined);
    expect(loadOfflineVoiceIdeas()).toEqual([]);
    expect(add()).toHaveProperty('id');
    expect(() => clearOfflineVoiceIdeas()).not.toThrow();
    expect(() => subscribeOfflineVoiceIdeas(vi.fn())()).not.toThrow();
  });

  it('기존 데이터를 읽을 수 없을 때 새 항목으로 덮어쓰지 않는다', () => {
    const unavailable = {
      ...storage,
      getItem: () => { throw new Error('storage unavailable'); },
      setItem: vi.fn(),
    };
    expect(loadOfflineVoiceIdeas(unavailable)).toEqual([]);
    expect(() => addOfflineVoiceIdea({ variant: 'raw', draft }, unavailable)).toThrow('storage unavailable');
    expect(unavailable.setItem).not.toHaveBeenCalled();
  });

  it('같은 탭과 다른 탭의 변경을 전달하고 해제 후에는 알리지 않는다', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOfflineVoiceIdeas(listener);
    const first = add();
    expect(listener).toHaveBeenLastCalledWith([first]);
    const external = (changedKey: string | null) => {
      events.dispatchEvent(Object.assign(new Event('storage'), { key: changedKey }));
    };
    storage.removeItem(key);
    external('unrelated');
    expect(listener).toHaveBeenCalledTimes(1);
    external(key);
    external(null);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(listener).toHaveBeenLastCalledWith([]);
    unsubscribe();
    add();
    external(key);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('단건과 혼합 묶음에 협업 지시, 기록 메타, 유형별 내용을 포함한다', () => {
    expect(formatIdeaInboxForHead([])).toBe('');
    const structured = add();
    const raw = add('raw');
    const single = formatIdeaInboxForHead([structured]);
    expect(single).toContain('[음성 아이디어 모음집 (1건) — Head 기획·구체화 요청]');
    expect(single).toContain(HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE);
    for (const part of [draft.title, draft.goal, ...draft.features, ...draft.constraints, ...draft.openQuestions]) {
      expect(single).toContain(part);
    }
    const bundle = formatIdeaInboxForHead([structured, raw], { targetProjectName: '대상 B' });
    expect(bundle).toContain('[음성 아이디어 모음집 (2건) — Head 기획·구체화 요청]');
    expect(bundle).toContain(HEAD_COLLABORATIVE_REFINEMENT_PREAMBLE);
    for (const part of ['1. 정리본', '2. 원문', '기록 프로젝트 A', '대상 B', '2026-12-27T12:00:00.000Z', draft.rawTranscript]) {
      expect(bundle).toContain(part);
    }
  });
});

interface ElementProps {
  children?: ReactNode;
  role?: string;
  checked?: boolean;
  disabled?: boolean;
  onClick?: () => void | Promise<void>;
  onChange?: (event: { currentTarget: { value?: string; checked?: boolean } }) => void;
}

function elements(node: ReactNode): { type: unknown; props: ElementProps }[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<ElementProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function visibleText(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(visibleText).join('');
  if (isValidElement<ElementProps>(node)) return visibleText(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
}

function button(tree: ReactNode, label: string): ElementProps {
  const match = elements(tree).find(({ type, props }) => type === 'button' && visibleText(props.children).trim() === label);
  expect(match, label).toBeDefined();
  return match!.props;
}

function render<P>(component: (props: P) => ReactNode, props: P): ReactNode {
  const wrapper = component(props);
  if (!isValidElement<P>(wrapper) || typeof wrapper.type !== 'function') {
    unmount();
    return wrapper;
  }
  hooks.index = 0;
  const tree = (wrapper.type as (props: P) => ReactNode)(wrapper.props);
  for (const effect of hooks.effects.splice(0)) effect();
  return tree;
}

describe('재연결 배너와 드로어', () => {
  it('조건을 만족할 때만 배너를 표시하고 전송·열기·닫기를 위임한다', async () => {
    const props: VoiceIdeaReconnectBannerProps = {
      count: 2, connected: true, onSendAll: vi.fn(), onOpenInbox: vi.fn(), onDismiss: vi.fn(),
    };
    for (const hidden of [{ connected: false }, { count: 0 }, { dismissed: true }]) {
      expect(render(VoiceIdeaReconnectBanner, { ...props, ...hidden })).toBeNull();
    }
    const readonly = render(VoiceIdeaReconnectBanner, { ...props, readonly: true });
    expect(button(readonly, '모두 Head에 보내기').disabled).toBe(true);
    await button(readonly, '모두 Head에 보내기').onClick?.();
    expect(props.onSendAll).not.toHaveBeenCalled();
    expect(visibleText(readonly)).toContain('열람');
    expect(button(render(VoiceIdeaReconnectBanner, { ...props, sending: true }), '모두 Head에 보내기').disabled).toBe(true);
    const tree = render(VoiceIdeaReconnectBanner, props);
    expect(visibleText(tree)).toContain('📥 보관된 음성 아이디어 2건이 있습니다');
    await button(tree, '모두 Head에 보내기').onClick?.();
    button(tree, '골라 보내기').onClick?.();
    button(tree, '닫기').onClick?.();
    expect(props.onSendAll).toHaveBeenCalledOnce();
    expect(props.onOpenInbox).toHaveBeenCalledOnce();
    expect(props.onDismiss).toHaveBeenCalledOnce();
  });

  function drawerProps(): VoiceIdeaInboxDrawerProps {
    return {
      open: true, connected: true, ideas: [add(), add('raw')],
      onClose: vi.fn(), onSendSelected: vi.fn(), onUpdateIdea: vi.fn(),
      onDeleteIdea: vi.fn(), onNewVoiceMemo: vi.fn(),
    };
  }

  it('열릴 때 Android 뒤로가기를 가로채고 닫히면 하위 핸들러에 전달한다', () => {
    const props = drawerProps();
    const lower = vi.fn(() => true);
    const unregister = registerAndroidBackHandler(lower);
    try {
      expect(render(VoiceIdeaInboxDrawer, { ...props, open: false })).toBeNull();
      expect(elements(render(VoiceIdeaInboxDrawer, props))[0]?.type).toBe('dialog');
      expect(dispatchAndroidBack()).toBe(true);
      expect(props.onClose).toHaveBeenCalledOnce();
      expect(lower).not.toHaveBeenCalled();
      expect(render(VoiceIdeaInboxDrawer, { ...props, open: false })).toBeNull();
      dispatchAndroidBack();
      expect(lower).toHaveBeenCalledOnce();
    } finally {
      unregister();
    }
  });

  it('전체·개별 선택과 편집·취소·삭제를 처리한다', async () => {
    const props = drawerProps();
    const read = () => render(VoiceIdeaInboxDrawer, props);
    button(read(), '전체 선택 해제').onClick?.();
    expect(button(read(), '선택한 0건 Head에 보내기').disabled).toBe(true);
    button(read(), '전체 선택').onClick?.();
    const checks = elements(read()).filter(({ type }) => type === 'input');
    expect(checks.map(({ props }) => props.checked)).toEqual([true, true]);
    checks[0]?.props.onChange?.({ currentTarget: { checked: false } });
    await button(read(), '선택한 1건 Head에 보내기').onClick?.();
    expect(props.onSendSelected).toHaveBeenCalledWith([props.ideas[1]]);

    button(read(), '수정').onClick?.();
    button(read(), '취소').onClick?.();
    expect(props.onUpdateIdea).not.toHaveBeenCalled();
    button(read(), '수정').onClick?.();
    const controls = elements(read()).filter(({ type, props }) => type === 'textarea' || (type === 'input' && props.checked === undefined));
    ['편집 제목', '편집 목표', '첫 기능\n\n 둘째 기능 ', '편집 원문'].forEach((value, i) => {
      controls[i]?.props.onChange?.({ currentTarget: { value } });
    });
    button(read(), '저장').onClick?.();
    expect(props.onUpdateIdea).toHaveBeenCalledWith(props.ideas[0]?.id, {
      ...draft, title: '편집 제목', goal: '편집 목표', features: ['첫 기능', '둘째 기능'], rawTranscript: '편집 원문',
    });
    button(read(), '삭제').onClick?.();
    expect(props.onDeleteIdea).toHaveBeenCalledWith(props.ideas[0]?.id);
  });

  it('전송 실패 시 선택을 보존하고 오프라인·읽기 전용에서는 전송을 잠근다', async () => {
    const props = { ...drawerProps(), onSendSelected: vi.fn().mockRejectedValue(new Error('disconnected')) };
    const offline = render(VoiceIdeaInboxDrawer, { ...props, connected: false });
    expect(visibleText(offline)).toContain('집 PC에 연결되면 Head에 보낼 수 있습니다');
    expect(button(offline, '선택한 2건 Head에 보내기').disabled).toBe(true);
    await button(offline, '선택한 2건 Head에 보내기').onClick?.();
    button(offline, '+ 새 음성 메모').onClick?.();
    expect(props.onNewVoiceMemo).toHaveBeenCalledOnce();
    expect(props.onSendSelected).not.toHaveBeenCalled();
    const readonly = render(VoiceIdeaInboxDrawer, { ...props, readonly: true });
    expect(button(readonly, '선택한 2건 Head에 보내기').disabled).toBe(true);

    const read = () => render(VoiceIdeaInboxDrawer, props);
    elements(read()).filter(({ type }) => type === 'input')[0]?.props.onChange?.({ currentTarget: { checked: false } });
    const send = button(read(), '선택한 1건 Head에 보내기').onClick;
    const pending = send?.();
    expect(button(read(), '선택한 1건 Head에 보내기').disabled).toBe(true);
    await send?.();
    await pending;
    expect(props.onSendSelected).toHaveBeenCalledExactlyOnceWith([props.ideas[1]]);
    expect(elements(read()).some(({ props }) => props.role === 'alert')).toBe(true);
    expect(button(read(), '선택한 1건 Head에 보내기').disabled).toBeFalsy();
    expect(props.onDeleteIdea).not.toHaveBeenCalled();
  });

  it.each([
    '../../src/renderer/components/voice/VoiceIdeaInboxDrawer.tsx',
    '../../src/renderer/styles/v22-voice-idea-inbox.css',
  ])('인라인 스타일과 HEX 색상이 없다 (%s)', (path) => {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    expect(source).not.toMatch(/\bstyle\s*=/);
    expect(source).not.toMatch(/#[\da-f]{3,8}\b/i);
  });
});
