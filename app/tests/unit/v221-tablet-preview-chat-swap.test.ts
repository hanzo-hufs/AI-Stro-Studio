/**
 * TASK-606: 태블릿 프리뷰 중앙 집중 · 우측 패널 채팅 스왑 · 닫기 원상복구 회귀 TDD.
 * node 환경(DOM 없음)이라 정적 마크업 + 순수 복구 함수 + 소스 가드로 검증한다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  TabletShell, restorePreviewFocusLayout, type PreviewFocusSnapshot, type TabletShellProps,
} from '../../src/renderer/tablet/TabletShell';

const shellSrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
const entrySrc = readFileSync(resolve(__dirname, '../../src/renderer/tablet/tablet-entry.tsx'), 'utf8');
const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null }],
  projectId: 'proj-1', initialView: 'chat',
  messages: { 'p:head': [{ id: 'a1', role: 'assistant', text: '안녕하세요 채팅본문' }] } as unknown as TabletShellProps['messages'],
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

describe('REQ-1: 프리뷰 집중 — 중앙 프리뷰 + 우측 채팅', () => {
  const html = render({
    initialPreviewFocus: true, initialDock: 'inspector',
    previewPayload: { kind: 'markdown', content: '# 시안제목' },
  });

  it('중앙이 preview-focus이고 닫기 버튼이 있다', () => {
    expect(html).toContain('data-view="preview-focus"');
    expect(html).toContain('aria-label="프리뷰 닫기"');
    expect(html).toContain('시안제목');
    expect(html).toContain('data-preview-focus="true"');
  });

  it('우측 패널은 2탭(💬 채팅 | 세션 관제)이며 💬 채팅이 맨 앞이고 채팅 로그·입력창을 보여 준다', () => {
    const nav = html.slice(html.indexOf('aria-label="패널 탭"'), html.indexOf('tablet-dock-content'));
    expect(nav).not.toContain('>프리뷰<');
    const order = ['💬 채팅', '세션 관제'].map((t) => nav.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('data-dock="chat"');
    expect(html).toContain('role="log"');
    expect(html).toContain('채팅본문');
    expect(html).toContain('aria-label="메시지"');
  });

  it('프리뷰 본문은 중앙에서만 렌더(이중 렌더 없음)', () => {
    expect(html.split('시안제목').length - 1).toBe(1);
  });

  it('집중 모드가 아니면 💬 채팅 탭 없음 · 중앙 📚 라이브러리 화면에 페이로드 렌더', () => {
    const plain = render({ initialView: 'office', initialDock: 'preview', previewPayload: { kind: 'markdown', content: '# 기존' } });
    expect(plain).not.toContain('💬 채팅');
    expect(plain).not.toContain('preview-focus');
    expect(plain).toContain('data-view="library"');
    expect(plain).toContain('기존');
  });

  it('html srcDoc/url, 로딩 상태에서도 닫기 버튼 제공', () => {
    expect(render({ initialPreviewFocus: true, previewPayload: { kind: 'html', title: 'T', srcDoc: '<p>x</p>' } })).toContain('프리뷰 닫기');
    expect(render({ initialPreviewFocus: true, previewPayload: { kind: 'html', title: 'T', url: 'http://x/y' } })).toContain('src="http://x/y"');
    expect(render({ initialPreviewFocus: true, previewPayload: { kind: 'loading' } })).toContain('프리뷰 닫기');
  });
});

describe('REQ-1: 닫기 원상복구', () => {
  it('chat 뷰 + inspector 도크는 그대로 복구', () => {
    const snap: PreviewFocusSnapshot = { view: 'chat', dock: 'inspector', dockOpen: null };
    expect(restorePreviewFocusLayout(snap)).toEqual(snap);
  });
  it('office 뷰·열린 도크도 정확히 복구', () => {
    const snap: PreviewFocusSnapshot = { view: 'office', dock: 'inspector', dockOpen: true };
    expect(restorePreviewFocusLayout(snap)).toEqual(snap);
  });
  it('dock이 chat이면 inspector로 보정', () => {
    expect(restorePreviewFocusLayout({ view: 'tree', dock: 'chat', dockOpen: false }))
      .toEqual({ view: 'tree', dock: 'inspector', dockOpen: false });
  });
  it('소스: 처음 진입 때만 스냅샷 저장 · 닫기에서 onClosePreview 호출 · entry가 clearPreview 연결', () => {
    expect(shellSrc).toMatch(/if \(!focusActive\) \{\s*previewSnapRef\.current = \{ view, dock, dockOpen \}/);
    expect(shellSrc).toMatch(/function closePreviewFocus\(\)[\s\S]*props\.onClosePreview\?\.\(\)/);
    expect(entrySrc).toContain('onClosePreview={clearPreview}');
    expect(entrySrc).toMatch(/function clearPreview\(\)[\s\S]*previewLoad\.current\+\+[\s\S]*revokePrevBlobUrl\(\)[\s\S]*setPreviewPayload\(null\)/);
    expect(entrySrc).toContain('if (id !== projectId) selectProject(id);');
    expect(entrySrc).toMatch(/function selectProject\(id: string\) \{\s*clearPreview\(\)/);
  });
});

describe('REQ-2: DEC-33 정적 가드', () => {
  it('인라인 style= 0건 · 하드코딩 HEX 0건', () => {
    expect(shellSrc).not.toMatch(/\sstyle=/);
    const added = css.slice(css.indexOf('TASK-606'));
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\sstyle=/);
  });
  it('CSS 규칙 존재', () => {
    expect(css).toContain('.tablet-shell[data-preview-focus="true"] .tablet-layout');
    expect(css).toContain('clamp(320px, 34vw, 440px)');
    expect(css).toContain('.tablet-stage[data-view="preview-focus"]');
    expect(css).toContain('.tablet-dock-content[data-dock="chat"]');
  });
});
