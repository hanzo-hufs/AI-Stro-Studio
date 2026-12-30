/**
 * TASK-629: 태블릿 좌측 레일(.tablet-rail) 하단 PC 동일 설정(⚙) 버튼 추가 회귀 가드.
 * node 환경(DOM 없음)이라 정적 마크업 + 소스 가드로 검증한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const shellSrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');

const baseProps: TabletShellProps = {
  theme: 'nocturne',
  trust: 'standard',
  connected: true,
  connectionLabel: '집 PC 연결됨',
  projects: [
    { id: 'proj-1', name: 'AI_Stro', initials: 'AS', dirPath: '/p1' } as never,
    { id: 'proj-2', name: 'Demo', initials: 'DM', dirPath: '/p2' } as never,
  ],
  projectId: 'proj-1',
  desks: [{ id: 'proj-1:head', name: '지휘실', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null }],
  initialView: 'office',
  onTheme: vi.fn(),
  onProject: vi.fn(),
  onChat: async () => undefined,
  onInterrupt: async () => undefined,
  onApproval: vi.fn(),
  onEstop: vi.fn(),
  onPreview: vi.fn(),
  onEmulator: vi.fn(),
  onDisconnect: vi.fn(),
};

const render = (patch: Partial<TabletShellProps> = {}) =>
  renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

function extractRail(html: string): string {
  const match = html.match(/<nav class="tablet-rail"[^>]*>[\s\S]*?<\/nav>/);
  expect(match).not.toBeNull();
  return match![0];
}

describe('REQ-1: 좌측 레일 하단 전역 설정 버튼 배치', () => {
  it('.tablet-rail 내부 프로젝트 버튼 뒤에 .tablet-rail-spacer와 전역 설정 버튼이 위치한다', () => {
    const rail = extractRail(render());
    const lastProjectIdx = rail.indexOf('aria-label="Demo"');
    const spacerIdx = rail.indexOf('class="tablet-rail-spacer"');
    const gearIdx = rail.indexOf('class="tablet-rail-gear"');

    expect(lastProjectIdx).toBeGreaterThan(-1);
    expect(spacerIdx).toBeGreaterThan(lastProjectIdx);
    expect(gearIdx).toBeGreaterThan(spacerIdx);
    expect(rail).toContain('aria-hidden="true"');
    expect(rail).toContain('title="전역 설정"');
    expect(rail).toContain('aria-label="전역 설정"');
    expect(rail).toMatch(/class="tablet-rail-gear"[^>]*><svg/);
  });

  it('initialView가 settings일 때만 aria-current="page"가 설정된다', () => {
    const settingsRail = extractRail(render({ initialView: 'settings' }));
    const officeRail = extractRail(render({ initialView: 'office' }));
    const focusRail = extractRail(render({ initialView: 'settings', initialPreviewFocus: true }));

    const gearTag = (rail: string) => rail.match(/<button[^>]*class="tablet-rail-gear"[^>]*>/)?.[0] ?? '';

    expect(gearTag(settingsRail)).toContain('aria-current="page"');
    expect(gearTag(officeRail)).not.toContain('aria-current=');
    expect(gearTag(focusRail)).not.toContain('aria-current=');
  });

  it('사이드바가 접힌 상태에서도 .tablet-rail 하단 전역 설정 버튼이 유지된다', () => {
    const html = render({ initialSidebarCollapsed: true, initialView: 'settings' });
    expect(html).toContain('data-sidebar-collapsed="true"');
    const rail = extractRail(html);
    expect(rail).toContain('class="tablet-rail-spacer"');
    expect(rail).toContain('class="tablet-rail-gear"');
    expect(rail).toContain('aria-label="전역 설정"');
    expect(rail).toContain('aria-current="page"');
  });
});

describe('REQ-2 · REQ-3: 핸들러 배선 및 DEC-33 가드', () => {
  it('클릭 핸들러가 집중 모드 시 leaveFocusForView, 평상시 setView를 호출한다', () => {
    const railBlock = shellSrc.match(/<nav className="tablet-rail"[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect(railBlock).toContain('className="tablet-rail-spacer"');
    expect(railBlock).toContain('className="tablet-rail-gear"');
    expect(railBlock).toContain("onClick={() => (focusActive ? leaveFocusForView('settings') : setView('settings'))}");
    expect(railBlock).toContain('<IconGear />');
  });

  it('CSS에 하단 고정 스페이서·44px 터치 영역·활성 스타일이 정의되고 인라인 style·하드코딩 HEX가 0건이다', () => {
    expect(shellSrc).not.toMatch(/\bstyle=\{/);
    expect(shellSrc).not.toMatch(/\bstyle="/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain('.tablet-rail-spacer { flex: 1;');
    expect(css).toContain('.tablet-shell .tablet-rail-gear');
    expect(css).toContain('min-width: 44px;');
    expect(css).toContain('min-height: 44px;');
    expect(css).toContain('.tablet-shell .tablet-rail-gear[aria-current="page"]');
    expect(css).toContain('var(--accent-soft)');
    expect(css).toContain('var(--accent)');
  });
});
