/** TASK-567 (DEC-33): PC 앱 우측 사이드바 ↔ 채팅창 경계면 드래그 리사이즈 단위·회귀 테스트. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RightPaneResizer } from '../../src/renderer/components/shell/Studio';
import {
  HELPER_WIDTH_STORAGE_KEY,
  INSPECTOR_WIDTH_STORAGE_KEY,
  PREVIEW_WIDTH_STORAGE_KEY,
  RESIZER_WIDTH_PX,
  RESIZE_KEYBOARD_STEP_PX,
  RIGHT_PANE_BOUNDS,
  STAGE_MIN_WIDTH_PX,
  buildRightPaneWidthCss,
  clampRightPaneWidth,
  clearRightPaneWidth,
  loadRightPaneWidth,
  saveRightPaneWidth,
  stepRightPaneWidth,
  storageKeyForRightPaneMode,
  type PaneWidthStorageLike,
} from '../../src/renderer/logic/pane-resize';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

function createMemoryStorage(initial: Record<string, string> = {}): PaneWidthStorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe('REQ-1 pane-resize 순수 계산·저장 모듈', () => {
  it('인스펙터(220~560)와 프리뷰(280~900) 안전 폭 범위로 클램프하고 비유한수는 기본값으로 폴백한다', () => {
    expect(clampRightPaneWidth(100, 'inspector')).toBe(RIGHT_PANE_BOUNDS.inspector.min);
    expect(clampRightPaneWidth(800, 'inspector')).toBe(RIGHT_PANE_BOUNDS.inspector.max);
    expect(clampRightPaneWidth(345.6, 'inspector')).toBe(346);
    expect(clampRightPaneWidth(Number.NaN, 'inspector')).toBe(RIGHT_PANE_BOUNDS.inspector.defaultWidth);

    expect(clampRightPaneWidth(120, 'preview')).toBe(RIGHT_PANE_BOUNDS.preview.min);
    expect(clampRightPaneWidth(1200, 'preview')).toBe(RIGHT_PANE_BOUNDS.preview.max);
    expect(clampRightPaneWidth(520.2, 'preview')).toBe(520);
    expect(clampRightPaneWidth(Number.POSITIVE_INFINITY, 'preview')).toBe(RIGHT_PANE_BOUNDS.preview.defaultWidth);
  });

  it('컨테이너 너비가 주어지면 가운데 채팅창 최소 폭(320px)을 보장하도록 우측 패널 최대 폭을 클램프한다', () => {
    const containerWidth = 760;
    const maxAllowed = containerWidth - STAGE_MIN_WIDTH_PX - RESIZER_WIDTH_PX;
    expect(maxAllowed).toBe(434);
    expect(clampRightPaneWidth(560, 'inspector', containerWidth)).toBe(434);
    expect(clampRightPaneWidth(900, 'preview', containerWidth)).toBe(434);

    // 컨테이너가 극단적으로 좁아도 채팅창 320px 최소 폭을 침범하지 않는다.
    expect(clampRightPaneWidth(300, 'preview', 500)).toBe(500 - STAGE_MIN_WIDTH_PX - RESIZER_WIDTH_PX);
  });

  it('localStorage에 인스펙터/프리뷰 폭을 분리 저장·복원·초기화하고 손상값·예외를 안전하게 폴백한다', () => {
    const storage = createMemoryStorage();
    expect(loadRightPaneWidth('inspector', storage)).toBeNull();
    expect(loadRightPaneWidth('preview', storage)).toBeNull();

    expect(saveRightPaneWidth('inspector', 380, storage)).toBe(380);
    expect(saveRightPaneWidth('preview', 640, storage)).toBe(640);
    expect(storage.map.get(INSPECTOR_WIDTH_STORAGE_KEY)).toBe('380');
    expect(storage.map.get(PREVIEW_WIDTH_STORAGE_KEY)).toBe('640');
    expect(loadRightPaneWidth('inspector', storage)).toBe(380);
    expect(loadRightPaneWidth('preview', storage)).toBe(640);

    // 손상값(NaN, 음수, 비숫자, 0) 방어
    for (const bad of ['NaN', '-120', 'abc', '0', '', '300px', 'Infinity']) {
      storage.map.set(INSPECTOR_WIDTH_STORAGE_KEY, bad);
      expect(loadRightPaneWidth('inspector', storage)).toBeNull();
    }
    expect(saveRightPaneWidth('inspector', Number.NaN, storage)).toBeNull();
    expect(saveRightPaneWidth('inspector', -10, storage)).toBeNull();

    // 초기화
    clearRightPaneWidth('preview', storage);
    expect(loadRightPaneWidth('preview', storage)).toBeNull();

    // 저장소 예외 방어
    const brokenStorage: PaneWidthStorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadRightPaneWidth('inspector', brokenStorage)).toBeNull();
    expect(saveRightPaneWidth('inspector', 350, brokenStorage)).toBe(350);
    expect(() => clearRightPaneWidth('inspector', brokenStorage)).not.toThrow();
  });

  it('키보드 ArrowLeft(+16px) · ArrowRight(-16px) · Home/Enter(null) · 미지원 키(undefined)를 정확히 계산한다', () => {
    expect(stepRightPaneWidth(300, 'ArrowLeft', 'inspector')).toBe(300 + RESIZE_KEYBOARD_STEP_PX);
    expect(stepRightPaneWidth(300, 'ArrowRight', 'inspector')).toBe(300 - RESIZE_KEYBOARD_STEP_PX);
    expect(stepRightPaneWidth(560, 'ArrowLeft', 'inspector')).toBe(560);
    expect(stepRightPaneWidth(220, 'ArrowRight', 'inspector')).toBe(220);
    expect(stepRightPaneWidth(430, 'ArrowLeft', 'preview', 760)).toBe(434);
    expect(stepRightPaneWidth(350, 'Home', 'inspector')).toBeNull();
    expect(stepRightPaneWidth(350, 'Enter', 'preview')).toBeNull();
    expect(stepRightPaneWidth(350, 'Tab', 'inspector')).toBeUndefined();
  });

  it('CSP 준수 CSS 변수 스타일 텍스트를 정수 검증 후 생성한다', () => {
    expect(buildRightPaneWidthCss({ inspector: null, preview: null })).toBe('');
    expect(buildRightPaneWidthCss({ inspector: null, preview: null, helper: null })).toBe('');
    expect(buildRightPaneWidthCss({ inspector: 340.7, preview: null })).toBe(':root { --right-pane-width: 341px; }');
    expect(buildRightPaneWidthCss({ inspector: 340, preview: 520.2 })).toBe(
      ':root { --right-pane-width: 340px; --right-pane-preview-width: 520px; }',
    );
    expect(buildRightPaneWidthCss({ inspector: null, preview: null, helper: 612.6 })).toBe(
      ':root { --right-pane-helper-width: 613px; }',
    );
    expect(buildRightPaneWidthCss({ inspector: 300, preview: 480, helper: 640 })).toBe(
      ':root { --right-pane-width: 300px; --right-pane-preview-width: 480px; --right-pane-helper-width: 640px; }',
    );
  });

  it('TASK-685: helper 모드(280~960, 기본 520)는 inspector/preview와 완전히 독립 저장·복원·초기화·클램프·키보드 조작된다', () => {
    expect(RIGHT_PANE_BOUNDS.helper).toEqual({ defaultWidth: 520, min: 280, max: 960 });
    expect(storageKeyForRightPaneMode('helper')).toBe(HELPER_WIDTH_STORAGE_KEY);
    expect(HELPER_WIDTH_STORAGE_KEY).toBe('aistro:studio:helper-width');

    expect(clampRightPaneWidth(100, 'helper')).toBe(280);
    expect(clampRightPaneWidth(1400, 'helper')).toBe(960);
    expect(clampRightPaneWidth(Number.NaN, 'helper')).toBe(520);
    expect(clampRightPaneWidth(900, 'helper', 760)).toBe(760 - STAGE_MIN_WIDTH_PX - RESIZER_WIDTH_PX);

    const storage = createMemoryStorage();
    expect(saveRightPaneWidth('inspector', 292, storage)).toBe(292);
    expect(saveRightPaneWidth('helper', 620, storage)).toBe(620);
    expect(storage.map.get(HELPER_WIDTH_STORAGE_KEY)).toBe('620');
    expect(loadRightPaneWidth('helper', storage)).toBe(620);
    expect(loadRightPaneWidth('inspector', storage)).toBe(292);

    expect(stepRightPaneWidth(520, 'ArrowLeft', 'helper')).toBe(520 + RESIZE_KEYBOARD_STEP_PX);
    expect(stepRightPaneWidth(520, 'ArrowRight', 'helper')).toBe(520 - RESIZE_KEYBOARD_STEP_PX);
    expect(stepRightPaneWidth(520, 'Home', 'helper')).toBeNull();
    expect(stepRightPaneWidth(520, 'Enter', 'helper')).toBeNull();

    clearRightPaneWidth('helper', storage);
    expect(loadRightPaneWidth('helper', storage)).toBeNull();
    expect(loadRightPaneWidth('inspector', storage)).toBe(292);
  });
});

describe('REQ-2 Studio.tsx · layout.css 경계면 리사이즈 실배선 및 CSP/토큰 준수', () => {
  it('RightPaneResizer가 separator ARIA 속성과 툴팁을 렌더링하고 드래그·더블클릭·키보드 콜백을 연결한다', () => {
    const onPointerDown = vi.fn();
    const onDoubleClick = vi.fn();
    const onKeyDown = vi.fn();
    const element = RightPaneResizer({
      mode: 'inspector',
      width: 340,
      onPointerDown,
      onDoubleClick,
      onKeyDown,
    });
    const html = renderToStaticMarkup(
      createElement(RightPaneResizer, {
        mode: 'inspector',
        width: 340,
        onPointerDown,
        onDoubleClick,
        onKeyDown,
      }),
    );
    expect(html).toContain('class="pane-resizer"');
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('aria-label="우측 패널 너비 조절"');
    expect(html).toContain('aria-valuemin="220"');
    expect(html).toContain('aria-valuemax="560"');
    expect(html).toContain('aria-valuenow="340"');
    expect(html).toContain('title="드래그해 너비 조절 · 더블클릭으로 초기화"');
    expect(html).not.toContain('style=');

    // 포인터 드래그·더블클릭·키보드 핸들러 직접 호출 검증
    element.props.onPointerDown({ button: 0, clientX: 900 } as never);
    element.props.onDoubleClick();
    element.props.onKeyDown({ key: 'ArrowLeft' } as never);
    expect(onPointerDown).toHaveBeenCalledTimes(1);
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('Studio.tsx에 인라인 style=가 0건이고 접힘/풀와이드 시 스플리터 미표시·<style data-aistro-pane-width> 배선이 존재한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).not.toMatch(/\bstyle\s*=\s*\{/);
    expect(studio).not.toMatch(/\bstyle\s*=\s*["']/);
    expect(studio).toContain('<style data-aistro-pane-width="">{paneWidthCss}</style>');
    expect(studio).toContain('const showRightPaneResizer = dockedPane !== null && !(inspectorCollapsed && inspectorAvailable);');
    expect(studio).toContain('{showRightPaneResizer && (');
    expect(studio).toContain('<RightPaneResizer');
    expect(studio).toContain('onPointerDown={handleResizerPointerDown}');
    expect(studio).toContain('onDoubleClick={handleResizerDoubleClick}');
    expect(studio).toContain('onKeyDown={handleResizerKeyDown}');
    expect(studio).toContain('setPointerCapture');
    expect(studio).toContain("window.addEventListener('pointermove', onPointerMove)");
    expect(studio).toContain("window.addEventListener('pointerup', onPointerEnd)");
    expect(studio).toContain('clearRightPaneWidth(activeRightPaneMode)');
  });

  it('layout.css의 신규 리사이저 규칙에 하드코딩 HEX가 0건이고 그리드·호버·좁은창·이중선 제거 규칙이 정의돼 있다', () => {
    const css = src('styles/layout.css');
    const blockStart = css.indexOf('/* TASK-567:');
    const blockEnd = css.indexOf('.inset-canvas.no-side');
    expect(blockStart).toBeGreaterThan(-1);
    expect(blockEnd).toBeGreaterThan(blockStart);
    const resizerBlock = stripComments(css.slice(blockStart, blockEnd));

    expect(resizerBlock).not.toMatch(/#[\da-f]{3,8}\b/i);
    expect(resizerBlock).toContain('.inset-canvas.has-resizer');
    expect(resizerBlock).toContain('var(--right-pane-width, 292px)');
    expect(resizerBlock).toContain('.inset-canvas.with-preview.has-resizer');
    expect(resizerBlock).toContain('var(--right-pane-preview-width, clamp(340px, 46%, 720px))');
    expect(resizerBlock).toContain('.inset-canvas.with-helper.has-resizer');
    expect(resizerBlock).toContain('var(--right-pane-helper-width, clamp(340px, 50%, 820px))');
    expect(resizerBlock).toContain('.inset-canvas.is-resizing');
    expect(resizerBlock).toContain('user-select: none');
    expect(resizerBlock).toContain('cursor: col-resize');
    expect(resizerBlock).toContain('background: var(--line-hair)');
    expect(resizerBlock).toContain('background: var(--accent)');
    expect(resizerBlock).toContain('border-left: none');

    expect(css).toContain('.inset-canvas.with-helper { grid-template-columns: minmax(320px, 1fr) minmax(320px, 50%); }');
    expect(css.indexOf('.inset-canvas.inspector-collapsed {')).toBeGreaterThan(css.indexOf('.inset-canvas.with-helper {'));

    const mediaBlock = css.slice(css.indexOf('@media (max-width: 1100px)'));
    expect(mediaBlock).toContain('.inset-canvas.has-resizer');
    expect(mediaBlock).toContain('.inset-canvas.with-helper.has-resizer');
    expect(mediaBlock).toContain('.pane-resizer { display: none; }');
  });

  it('TASK-685: RightPaneResizer가 helper 모드의 ARIA 범위(280~960)와 data-pane-mode="helper"를 렌더링한다', () => {
    const html = renderToStaticMarkup(
      createElement(RightPaneResizer, {
        mode: 'helper',
        width: null,
        onPointerDown: () => undefined,
        onDoubleClick: () => undefined,
        onKeyDown: () => undefined,
      }),
    );
    expect(html).toContain('data-pane-mode="helper"');
    expect(html).toContain('aria-valuemin="280"');
    expect(html).toContain('aria-valuemax="960"');
    expect(html).toContain('aria-valuenow="520"');
    expect(html).not.toContain('style=');
  });
});
