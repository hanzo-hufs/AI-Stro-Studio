/**
 * TASK-586: 공용 서식 필터 유틸 + PC 라이브러리 서식 필터.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PreviewEntry } from '../../contracts/ipc-channels';
import type { PreviewKind } from '../../contracts/preview-viewer';
import { LibraryList } from '../../src/renderer/components/preview/LibraryList';
import { buildLibrary } from '../../src/renderer/logic/library';
import { collectPreviewFormatOptions, filterPreviewsByFormat, resolveActivePreviewFormat } from '../../src/renderer/logic/preview-filter';

const NOW = Date.parse('2026-12-15T01:00:00Z');
const at = '2026-12-15T00:30:00Z';
const entry = (name: string, kind: PreviewKind, ai = 'claude'): PreviewEntry => ({
  source: { type: 'file', path: `_ai_hub/${ai}/reports/${name}`, kind, sizeBytes: 10, mime: null },
  sourceTaskId: null,
  detectedAt: at,
});
const web: PreviewEntry = { source: { type: 'localhost', url: 'http://localhost:5173/', kind: 'web' }, sourceTaskId: null, detectedAt: at };
const list = [entry('a.md', 'markdown'), entry('b.png', 'image'), entry('c.png', 'image', 'codex'), entry('d.pdf', 'pdf'), web];

const render = (entries: readonly PreviewEntry[], extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(LibraryList, { entries, newPreviewPaths: new Set<string>(), roles: [], taskAi: {}, onOpen: () => undefined, now: NOW, utcOffsetMinutes: 540, ...extra }));

describe('collectPreviewFormatOptions', () => {
  it('빈 배열이면 빈 결과', () => {
    expect(collectPreviewFormatOptions([])).toEqual([]);
  });
  it('존재하는 서식만 개수와 지정 순서로 반환', () => {
    expect(collectPreviewFormatOptions(list)).toEqual([
      { kind: 'web', label: 'WEB', count: 1 },
      { kind: 'image', label: '이미지', count: 2 },
      { kind: 'markdown', label: 'Markdown', count: 1 },
      { kind: 'pdf', label: 'PDF', count: 1 },
    ]);
  });
});

describe('filterPreviewsByFormat · resolveActivePreviewFormat', () => {
  it('all은 입력 그대로, 특정 서식은 해당 항목만', () => {
    expect(filterPreviewsByFormat(list, 'all')).toBe(list);
    expect(filterPreviewsByFormat(list, 'image')).toHaveLength(2);
    expect(filterPreviewsByFormat(list, 'web')).toEqual([web]);
    expect(filterPreviewsByFormat(list, 'audio')).toEqual([]);
  });
  it('선택 서식이 목록에서 사라지면 all로 복귀', () => {
    expect(resolveActivePreviewFormat(list, 'image')).toBe('image');
    expect(resolveActivePreviewFormat(list, 'audio')).toBe('all');
    expect(resolveActivePreviewFormat(list, 'all')).toBe('all');
  });
});

describe('LibraryList 서식 필터', () => {
  it('서식 select와 `전체 (N)`·서식별 개수를 표시', () => {
    const html = render(list);
    expect(html).toContain('aria-label="파일 서식 필터"');
    expect(html).toContain('aria-label="부서 필터"');
    expect(html).toContain('전체 (5)');
    expect(html).toContain('이미지 (2)');
  });
  it('initialFormat 지정 시 해당 서식 항목만 렌더링', () => {
    const html = render(list, { initialFormat: 'image' });
    expect(html).toContain('b.png');
    expect(html).toContain('c.png');
    expect(html).not.toContain('a.md');
    expect(html).not.toContain('d.pdf');
  });
  it('부서 + 서식 교차 필터링', () => {
    const deptKeys = buildLibrary(list, { now: NOW, utcOffsetMinutes: 540, roles: [], taskAi: {}, newPaths: new Set() }).departments.map((d) => d.key);
    expect(deptKeys.length).toBeGreaterThan(1);
    for (const key of deptKeys) {
      const html = render(list, { initialFormat: 'image', initialDept: key });
      expect(html).not.toContain('a.md');
      expect(html).not.toContain('d.pdf');
    }
    const files = deptKeys.map((key) => ['b.png', 'c.png'].filter((n) => render(list, { initialFormat: 'image', initialDept: key }).includes(n)));
    expect(files.some((f) => f.length === 1)).toBe(true);
  });
  it('목록에 없는 initialFormat은 전체로 복귀', () => {
    const html = render(list, { initialFormat: 'audio' });
    expect(html).toContain('a.md');
    expect(html).toContain('d.pdf');
  });
  it('원래 목록이 비면 기존 안내 문구', () => {
    expect(render([])).toContain('아직 산출물이 없습니다');
  });
});
