/**
 * TASK-587: 태블릿 채팅 이미지 첨부 UI + 프리뷰 산출물 서식 필터 회귀 TDD.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PreviewEntry } from '../../contracts/ipc-channels';
import type { PreviewKind } from '../../contracts/preview-viewer';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const baseProps: TabletShellProps = {
  theme: 'nocturne', trust: 'standard', connected: true, connectionLabel: '집 PC 연결됨',
  desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null }],
  projectId: 'proj-1',
  onTheme: vi.fn(), onProject: vi.fn(), onChat: async () => undefined, onInterrupt: async () => undefined,
  onApproval: vi.fn(), onEstop: vi.fn(), onPreview: vi.fn(), onEmulator: vi.fn(), onDisconnect: vi.fn(),
};
const render = (patch: Partial<TabletShellProps> = {}) => renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

const at = '2026-12-15T00:30:00Z';
const entry = (name: string, kind: PreviewKind): PreviewEntry => ({
  source: { type: 'file', path: `_ai_hub/claude/reports/${name}`, kind, sizeBytes: 10, mime: null },
  sourceTaskId: null,
  detectedAt: at,
});
const previews = [entry('a.md', 'markdown'), entry('b.png', 'image'), entry('c.png', 'image'), entry('d.pdf', 'pdf')];

describe('REQ-1: 채팅 이미지 첨부 UI', () => {
  const chat = { initialView: 'chat' as const, onSendImages: async () => undefined };
  it('이미지 첨부 입력(image/*, multiple)과 [🖼️] 버튼이 있다', () => {
    const html = render(chat);
    expect(html).toContain('accept="image/*"');
    expect(html).toContain('multiple');
    expect(html).toContain('aria-label="이미지 첨부"');
    expect(html).toContain('🖼️');
  });
  it('readonly 이면 첨부 입력·버튼이 비활성화된다', () => {
    const html = render({ ...chat, trust: 'readonly' });
    expect(html).toMatch(/<input[^>]*type="file"[^>]*disabled/);
    expect(html).toMatch(/<button[^>]*aria-label="이미지 첨부"[^>]*disabled|<button[^>]*disabled[^>]*aria-label="이미지 첨부"/);
  });
  it('미연결이면 비활성화되고 onSendImages 없이도 기존 전송 UI는 유지된다', () => {
    expect(render({ ...chat, connected: false })).toMatch(/<input[^>]*type="file"[^>]*disabled/);
    expect(render({ initialView: 'chat' })).toContain('>전송<');
  });
});

describe('REQ-2: 프리뷰 서식 필터 칩', () => {
  const dock = { initialDock: 'preview' as const, previews };
  it('전체 (N) 와 서식별 개수 칩을 렌더한다', () => {
    const html = render(dock);
    expect(html).toContain('aria-label="산출물 파일 서식 필터"');
    expect(html).toContain('전체 (4)');
    expect(html).toContain('이미지 (2)');
    expect(html).toContain('PDF (1)');
  });
  it('특정 서식을 고르면 해당 산출물만 표시한다', () => {
    const html = render({ ...dock, initialPreviewFormat: 'image' });
    expect(html).toContain('b.png');
    expect(html).toContain('c.png');
    expect(html).not.toContain('a.md');
    expect(html).not.toContain('d.pdf');
  });
  it('목록에 없는 서식이면 전체로 되돌린다', () => {
    const html = render({ ...dock, initialPreviewFormat: 'audio' });
    expect(html).toContain('a.md');
  });
  it('산출물이 없으면 필터 바를 숨긴다', () => {
    expect(render({ initialDock: 'preview', previews: [] })).not.toContain('산출물 파일 서식 필터');
  });
});

describe('REQ-3: 스타일 규칙', () => {
  const css = readFileSync(resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'), 'utf8');
  it('v21-tablet.css 에 하드코딩 HEX 가 없다', () => {
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });
  it('이미지 스트립·서식 필터 스타일이 있다', () => {
    expect(css).toContain('.tablet-image-strip');
    expect(css).toContain('.tablet-format-filter');
  });
  it('TabletShell 에 인라인 style= 이 없다', () => {
    const src = readFileSync(resolve(__dirname, '../../src/renderer/tablet/TabletShell.tsx'), 'utf8');
    expect(src).not.toMatch(/\bstyle=\{/);
  });
});
