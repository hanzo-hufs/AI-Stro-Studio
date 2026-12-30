import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createWindowOptions,
  isBorderlessFullscreenToggleInput,
  toggleBorderlessFullscreen,
} from '../../src/main/window-options';

describe('F11 테두리 없는 전체화면 창 모드', () => {
  it('단독 F11 keyDown만 토글 입력으로 인식하고 수정키·반복·keyUp은 무시한다', () => {
    expect(isBorderlessFullscreenToggleInput({ type: 'keyDown', key: 'F11' })).toBe(true);
    expect(isBorderlessFullscreenToggleInput({ type: 'keyUp', key: 'F11' })).toBe(false);
    expect(isBorderlessFullscreenToggleInput({ type: 'keyDown', key: 'F11', isAutoRepeat: true })).toBe(false);
    expect(isBorderlessFullscreenToggleInput({ type: 'keyDown', key: 'F11', control: true })).toBe(false);
    expect(isBorderlessFullscreenToggleInput({ type: 'keyDown', key: 'F11', alt: true })).toBe(false);
    expect(isBorderlessFullscreenToggleInput({ type: 'keyDown', key: 'F11', shift: true })).toBe(false);
    expect(isBorderlessFullscreenToggleInput({ type: 'keyDown', key: 'F11', meta: true })).toBe(false);
    expect(isBorderlessFullscreenToggleInput({ type: 'keyDown', key: 'F12' })).toBe(false);
  });

  it('toggleBorderlessFullscreen이 전체화면 상태를 안전하게 왕복 토글하고 파괴된 창은 무시한다', () => {
    let fullscreen = false;
    const setFullScreen = vi.fn((next: boolean) => {
      fullscreen = next;
    });
    const win = {
      isDestroyed: () => false,
      isFullScreen: () => fullscreen,
      setFullScreen,
    };

    expect(toggleBorderlessFullscreen(win)).toBe(true);
    expect(setFullScreen).toHaveBeenLastCalledWith(true);
    expect(toggleBorderlessFullscreen(win)).toBe(false);
    expect(setFullScreen).toHaveBeenLastCalledWith(false);

    const destroyedWin = {
      isDestroyed: () => true,
      isFullScreen: () => false,
      setFullScreen: vi.fn(),
    };
    expect(toggleBorderlessFullscreen(destroyedWin)).toBe(false);
    expect(destroyedWin.setFullScreen).not.toHaveBeenCalled();
  });

  it('창 옵션에 fullscreenable과 hidden titleBarStyle이 설정되고 메인·프리뷰 뷰 모두 F11을 연결한다', () => {
    const opts = createWindowOptions('/tmp/preload.js', 'nocturne');
    expect(opts.fullscreenable).toBe(true);
    expect(opts.titleBarStyle).toBe('hidden');

    const indexSource = readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8');
    expect(indexSource).toContain("win.webContents.on('before-input-event'");
    expect(indexSource).toContain("view.webContents.on('before-input-event'");
    expect(indexSource).toContain('toggleBorderlessFullscreen(win)');
  });
});
