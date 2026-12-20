import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createWindowOptions, TITLE_BAR_HEIGHT } from '../../../src/main/window-options';

describe('Windows 상단 바 창 동작 설정', () => {
  it.each(['nocturne', 'paper'] as const)('%s 테마에서 창 크기 조절과 네이티브 창 버튼을 허용한다', theme => {
    const options = createWindowOptions('preload.js', theme);
    expect(options.titleBarStyle).toBe('hidden');
    expect(options.titleBarOverlay).toMatchObject({ height: TITLE_BAR_HEIGHT });
    expect(options.resizable).not.toBe(false);
    expect(options.maximizable).not.toBe(false);
    expect(options.movable).not.toBe(false);
  });

  it('상단 바와 정적 로고를 드래그 영역으로 두고 오른쪽 창 버튼 영역만 제외한다', () => {
    const css = readFileSync(new URL('../../../src/renderer/styles/layout.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.title-bar\s*\{[^}]*-webkit-app-region:\s*drag\s*;/);
    expect(css).not.toMatch(/\.title-bar-logo\s*\{[^}]*-webkit-app-region:\s*no-drag\s*;/);
    expect(css).toMatch(/\.title-bar-controls-space\s*\{[^}]*-webkit-app-region:\s*no-drag\s*;/);
  });
});
