/**
 * TASK-155(DEC-141): 중앙 단축키 등록부 · matchGlobalShortcut 전 키 조합 · 입력창 중 '?' 무시 · IME 무시 ·
 * 승인 단축키 부재 · 글자 배율 경계 · ShortcutHelpModal 렌더 · DEC-33(HEX 0건 · 인라인 style 0건).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ZOOM,
  isEditableElement,
  loadZoomLevel,
  matchGlobalShortcut,
  nextZoomLevel,
  parseZoomLevel,
  saveZoomLevel,
  SHORTCUT_REGISTRY,
  ZOOM_LEVELS,
  ZOOM_STORAGE_KEY,
  zoomClass,
  type KeyValueStorage,
  type ZoomLevel,
} from '../../../src/renderer/logic/shortcuts';
import { ShortcutHelpModal } from '../../../src/renderer/components/common/ShortcutHelpModal';

const src = (p: string) => readFileSync(resolve(__dirname, '../../../src/renderer', p), 'utf8');

describe('REQ-2 SHORTCUT_REGISTRY', () => {
  it('1단계 및 신규 4종 단축키 전 항목이 등록돼 있다', () => {
    const ids = SHORTCUT_REGISTRY.map((s) => s.id);
    expect(ids).toEqual([
      'find',
      'find-next-prev',
      'focus-composer',
      'interrupt-send',
      'stop-or-close',
      'restore-last',
      'edit-queued',
      'open-settings',
      'zoom-in',
      'zoom-out',
      'zoom-reset',
      'worktree-zoom',
      'toggle-help',
      'toggle-sidebar',
      'toggle-inspector',
    ]);
    const byId = Object.fromEntries(SHORTCUT_REGISTRY.map((s) => [s.id, s]));
    expect(byId.find?.keys).toBe('Ctrl+F');
    expect(byId['find-next-prev']?.keys).toBe('F3 / Shift+F3');
    expect(byId['focus-composer']?.keys).toBe('Ctrl+L');
    expect(byId['interrupt-send']?.keys).toBe('Ctrl+Enter');
    expect(byId['stop-or-close']?.keys).toBe('Esc');
    expect(byId['restore-last']?.keys).toBe('↑');
    expect(byId['edit-queued']?.keys).toBe('F2');
    expect(byId['open-settings']?.keys).toBe('Ctrl+,');
    expect(byId['zoom-in']?.keys).toBe('Ctrl+=');
    expect(byId['zoom-out']?.keys).toBe('Ctrl+-');
    expect(byId['zoom-reset']?.keys).toBe('Ctrl+0');
    expect(byId['worktree-zoom']?.keys).toBe('Ctrl+휠');
    expect(byId['toggle-help']?.keys).toBe('?');
    // TASK-207(DEC-306 후속): 패널 접기 단축키 안내 항목(동작은 logic/panel-collapse.ts).
    expect(byId['toggle-sidebar']?.keys).toBe('Ctrl+B');
    expect(byId['toggle-sidebar']?.description).toContain('모달');
    expect(byId['toggle-inspector']?.keys).toBe('Ctrl+Shift+B');
    for (const shortcut of SHORTCUT_REGISTRY) {
      expect(shortcut.label.trim()).not.toBe('');
      expect(shortcut.description.trim()).not.toBe('');
    }
  });

  it('민감 승인을 허용하는 단축키는 존재하지 않는다(승인·approve·allow·허용 동작 없음)', () => {
    const ids = SHORTCUT_REGISTRY.map((s) => s.id);
    for (const forbidden of ['approve', 'approval', 'allow', 'consent', 'accept']) {
      expect(ids.some((id) => id.includes(forbidden))).toBe(false);
    }
    const serialized = JSON.stringify(SHORTCUT_REGISTRY);
    expect(serialized).not.toMatch(/승인.{0,4}(허용|승락|수락)|approve/i);
  });
});

describe('REQ-2 matchGlobalShortcut', () => {
  const ctrl = (key: string, extra: Record<string, unknown> = {}) => matchGlobalShortcut({ key, ctrlKey: true, ...extra });

  it('Ctrl 조합 전 키를 판별한다', () => {
    expect(ctrl('l')).toBe('focus-composer');
    expect(ctrl('L')).toBe('focus-composer');
    expect(ctrl(',')).toBe('open-settings');
    expect(ctrl('=')).toBe('zoom-in');
    expect(ctrl('+')).toBe('zoom-in');
    expect(ctrl('-')).toBe('zoom-out');
    expect(ctrl('0')).toBe('zoom-reset');
    expect(ctrl('f')).toBe('find');
  });

  it('Alt/Meta가 함께 눌린 Ctrl 조합은 무시한다', () => {
    expect(ctrl('l', { altKey: true })).toBeNull();
    expect(ctrl('l', { metaKey: true })).toBeNull();
    expect(ctrl('=', { shiftKey: false, altKey: true })).toBeNull();
  });

  it('수식키 없는 일반 키는 무시한다', () => {
    expect(matchGlobalShortcut({ key: 'l' })).toBeNull();
    expect(matchGlobalShortcut({ key: 'a' })).toBeNull();
    expect(matchGlobalShortcut({ key: 'ArrowUp' })).toBeNull();
    expect(matchGlobalShortcut({ key: 'Enter' })).toBeNull();
  });

  it('Esc는 모달이 열려 있으면 닫기, 없으면 응답 중지로 판별한다', () => {
    expect(matchGlobalShortcut({ key: 'Escape' }, { modalOpen: true })).toBe('close-modal');
    expect(matchGlobalShortcut({ key: 'Escape' }, { modalOpen: false })).toBe('stop-response');
    expect(matchGlobalShortcut({ key: 'Escape' })).toBe('stop-response');
  });

  it('?는 입력창 밖에서만 단축키 안내를 토글하고 입력창 포커스 중이면 무시한다', () => {
    expect(matchGlobalShortcut({ key: '?', shiftKey: true }, { targetInInput: false, modalOpen: false })).toBe('toggle-help');
    expect(matchGlobalShortcut({ key: '?' }, { targetInInput: true, modalOpen: false })).toBeNull();
    // 모달이 이미 열려 있어도 입력창 밖이면 토글(닫기)로 판별한다.
    expect(matchGlobalShortcut({ key: '?' }, { targetInInput: false, modalOpen: true })).toBe('toggle-help');
  });

  it('IME 조합 중(isComposing·keyCode 229)에는 어떤 단축키도 발동하지 않는다', () => {
    expect(matchGlobalShortcut({ key: '?', isComposing: true }, { targetInInput: false })).toBeNull();
    expect(matchGlobalShortcut({ key: 'l', ctrlKey: true, isComposing: true })).toBeNull();
    expect(matchGlobalShortcut({ key: 'Escape', keyCode: 229 })).toBeNull();
    expect(matchGlobalShortcut({ key: 'l', ctrlKey: true, keyCode: 229 })).toBeNull();
  });

  it('isEditableElement는 INPUT·TEXTAREA·SELECT·contentEditable만 입력 요소로 본다', () => {
    expect(isEditableElement({ tagName: 'textarea' })).toBe(true);
    expect(isEditableElement({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableElement({ tagName: 'select' })).toBe(true);
    expect(isEditableElement({ tagName: 'div', isContentEditable: true })).toBe(true);
    expect(isEditableElement({ tagName: 'div', isContentEditable: false })).toBe(false);
    expect(isEditableElement({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableElement(null)).toBe(false);
  });
});

describe('REQ-2 글자 배율 단계·저장·경계', () => {
  it('단계는 [90, 100, 110, 120], 기본 100이며 클래스로 적용한다', () => {
    expect(ZOOM_LEVELS).toEqual([90, 100, 110, 120]);
    expect(DEFAULT_ZOOM).toBe(100);
    expect(ZOOM_STORAGE_KEY).toBe('ai-stro.ui-zoom.v1');
    expect(zoomClass(90)).toBe('ui-zoom-90');
    expect(zoomClass(100)).toBe('ui-zoom-100');
    expect(zoomClass(110)).toBe('ui-zoom-110');
    expect(zoomClass(120)).toBe('ui-zoom-120');
    const css = src('styles/chat-extras.css');
    for (const level of ZOOM_LEVELS) expect(css).toContain(`.ui-zoom-${level}`);
  });

  it('nextZoomLevel은 양 끝(90·120)에서 더 진행하지 않는다', () => {
    expect(nextZoomLevel(90, -1)).toBe(90);
    expect(nextZoomLevel(90, 1)).toBe(100);
    expect(nextZoomLevel(100, 1)).toBe(110);
    expect(nextZoomLevel(110, 1)).toBe(120);
    expect(nextZoomLevel(120, 1)).toBe(120);
    expect(nextZoomLevel(120, -1)).toBe(110);
  });

  it('parseZoomLevel은 허용 단계만 받아들이고 손상·범위 밖 값은 기본 100으로 되돌린다', () => {
    expect(parseZoomLevel('90')).toBe(90);
    expect(parseZoomLevel('120')).toBe(120);
    expect(parseZoomLevel(' 110 ')).toBe(110);
    expect(parseZoomLevel('95')).toBe(100);
    expect(parseZoomLevel('abc')).toBe(100);
    expect(parseZoomLevel(null)).toBe(100);
    expect(parseZoomLevel('')).toBe(100);
  });

  it('loadZoomLevel·saveZoomLevel은 주입 저장소를 사용하고 오류를 삼킨다', () => {
    const data = new Map<string, string>();
    const storage: KeyValueStorage = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value);
      },
    };
    expect(loadZoomLevel(storage)).toBe(100);
    saveZoomLevel(120, storage);
    expect(data.get(ZOOM_STORAGE_KEY)).toBe('120');
    expect(loadZoomLevel(storage)).toBe(120);
    data.set(ZOOM_STORAGE_KEY, '999');
    expect(loadZoomLevel(storage)).toBe(100);

    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadZoomLevel(broken)).toBe(100);
    expect(() => saveZoomLevel(110, broken)).not.toThrow();
  });
});

describe('REQ-2 ShortcutHelpModal 렌더', () => {
  it('role=dialog · aria-modal=true로 열리고 모든 단축키와 닫기 버튼을 보여 준다', () => {
    const html = renderToStaticMarkup(createElement(ShortcutHelpModal, { onClose: () => undefined }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('키보드 단축키 안내');
    for (const shortcut of SHORTCUT_REGISTRY) {
      expect(html).toContain(shortcut.keys);
      expect(html).toContain(shortcut.label);
    }
    expect(html).toContain('닫기');
    expect(html).toContain('민감 승인을 허용하는 단축키는 없습니다');
  });

  it('Studio는 전역 keydown 리스너에서 Ctrl+L · Esc · Ctrl+, · 배율 · ?를 연결한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('matchGlobalShortcut');
    expect(studio).toContain('window.addEventListener(\'keydown\'');
    expect(studio).toContain('ShortcutHelpModal');
    expect(studio).toContain('data.chats[primary]');
    expect(studio).toContain("chat?.state !== 'BUSY'");
    expect(studio).toContain('data.interrupt(primary)');
    expect(studio).toContain('setView(\'settings\')');
    expect(studio).toContain('nextZoomLevel');
    expect(studio).toContain('zoomClass(zoom)');
    expect(studio).toContain('shortcutHelpOpen');
  });

  it('Composer는 선택적 lastUserMessage와 빈 입력창 ↑ 복원(IME·커서 맨 앞 조건)을 갖는다', () => {
    const composer = src('components/session/Composer.tsx');
    expect(composer).toContain('lastUserMessage?: string | null');
    expect(composer).toContain("e.key === 'ArrowUp'");
    expect(composer).toContain("text === ''");
    expect(composer).toContain('selectionStart');
    expect(composer).toContain('!guard.isComposing()');
    expect(composer).toContain('setText(restoreMessage)');
  });

  it('인스펙터 메모 입력창도 createImeGuard를 재사용해 IME 조합 중 Enter 전송을 막는다', () => {
    const inspector = src('components/shell/Inspector.tsx');
    expect(inspector).toContain('createImeGuard()');
    expect(inspector).toContain('memoGuard.shouldSubmit');
    expect(inspector).toContain('onCompositionStart={() => memoGuard.compositionStart()}');
    expect(inspector).toContain('onCompositionEnd={() => memoGuard.compositionEnd()}');
  });
});

describe('REQ-3 DEC-33: HEX 컬러 0건 · 인라인 style={} 0건', () => {
  it('이번 작업 파일 TSX에는 인라인 style={}이 없다', () => {
    for (const file of [
      'components/common/ShortcutHelpModal.tsx',
      'components/shell/Inspector.tsx',
      'components/shell/Studio.tsx',
      'components/session/Composer.tsx',
      'logic/idea-memo.ts',
      'logic/shortcuts.ts',
    ]) {
      expect(src(file), file).not.toMatch(/style=\{/);
    }
  });

  it('chat-extras.css 추가분에는 HEX 컬러가 없다', () => {
    const css = src('styles/chat-extras.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain('.idea-memo-item');
    expect(css).toContain('.shortcut-help-table');
    expect(css).toContain('.ui-zoom-120');
  });

  it('ShortcutHelpModal 렌더 결과에도 인라인 style·HEX가 없다', () => {
    const html = renderToStaticMarkup(createElement(ShortcutHelpModal, { onClose: () => undefined }));
    expect(html).not.toMatch(/ style=/);
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('배율 타입은 4단계만 허용한다', () => {
    const levels: readonly ZoomLevel[] = ZOOM_LEVELS;
    expect(levels).toHaveLength(4);
  });
});
