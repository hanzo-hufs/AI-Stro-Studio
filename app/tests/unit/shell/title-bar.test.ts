import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TitleBar } from '../../../src/renderer/components/shell/TitleBar';

describe('TitleBar', () => {
  it('AI-Stro와 현재 프로젝트명을 표시하고 드래그 영역을 만든다', () => {
    const html = renderToStaticMarkup(createElement(TitleBar, { projectName: '대시보드 프로젝트' }));
    expect(html).toContain('AI-Stro');
    expect(html).toContain('대시보드 프로젝트');
    expect(html).toContain('title-bar');
  });

  it('표시 문자를 무력화해 안전하게 렌더링한다', () => {
    const html = renderToStaticMarkup(createElement(TitleBar, { projectName: '<script>alert(1)</script>' }));
    expect(html).not.toContain('<script>');
  });

  it('제목 표시줄 전체를 드래그 영역으로 두고 오른쪽 창 제어 버튼 폭만 제외한다', () => {
    const css = readFileSync(new URL('../../../src/renderer/styles/layout.css', import.meta.url), 'utf8');
    const rule = (selector: string) => new RegExp(`^\\.${selector}\\s*\\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
    const title = rule('title-bar');
    expect(title).toMatch(/-webkit-app-region:\s*drag;/);
    expect(title).toMatch(/\sapp-region:\s*drag;/);
    expect(title).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+calc\(100%\s*-\s*env\(titlebar-area-width,\s*calc\(100%\s*-\s*140px\)\)\s*-\s*env\(titlebar-area-x,\s*0px\)\);/);
    expect(rule('title-bar-logo')).not.toContain('no-drag');
    const controls = rule('title-bar-controls-space');
    expect(controls).toMatch(/-webkit-app-region:\s*no-drag;/);
    expect(controls).toMatch(/\sapp-region:\s*no-drag;/);
    expect(controls).not.toContain('padding-right');
  });
});
