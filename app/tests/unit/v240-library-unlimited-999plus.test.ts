/**
 * TASK-641: Beta 2.4.0 Wave 1-D — 라이브러리 전체 로딩 · `999+` 배지 · 원격 최신 100건 슬라이스.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PreviewEntry, ProjectSummary } from '../../contracts/ipc-channels';
import { PreviewPane } from '../../src/renderer/components/preview/PreviewPane';
import { OrgSidebar } from '../../src/renderer/components/shell/OrgSidebar';
import {
  LIBRARY_BADGE_CAP,
  REMOTE_LIBRARY_MAX_ENTRIES,
  buildLibrary,
  formatLibraryCount,
  sliceRemoteLibraryEntries,
  type LibraryContext,
} from '../../src/renderer/logic/library';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../src/renderer', rel), 'utf8');
const KST = 540;
const NOW = Date.parse('2026-12-15T01:00:00Z');
const ctx: LibraryContext = { now: NOW, utcOffsetMinutes: KST, roles: [], taskAi: {}, newPaths: new Set() };

const entryAt = (index: number): PreviewEntry => ({
  source: { type: 'file', path: `_ai_hub/claude/reports/out-${index}.md`, kind: 'markdown', sizeBytes: 10, mime: null },
  sourceTaskId: null,
  // 1분 간격으로 서로 다른 시각 — index가 클수록 최신.
  detectedAt: new Date(Date.UTC(2026, 0, 1, 0, 0) + index * 60_000).toISOString(),
});
const entries = (count: number): PreviewEntry[] => Array.from({ length: count }, (_, i) => entryAt(i));

describe('REQ-1 formatLibraryCount', () => {
  it('0·1·200·999는 그대로, 1000·1500은 999+', () => {
    expect(formatLibraryCount(0)).toBe('0');
    expect(formatLibraryCount(1)).toBe('1');
    expect(formatLibraryCount(200)).toBe('200');
    expect(formatLibraryCount(999)).toBe('999');
    expect(formatLibraryCount(1000)).toBe('999+');
    expect(formatLibraryCount(1500)).toBe('999+');
    expect(LIBRARY_BADGE_CAP).toBe(999);
  });
  it('음수·NaN은 0, 소수는 내림', () => {
    expect(formatLibraryCount(-1)).toBe('0');
    expect(formatLibraryCount(Number.NaN)).toBe('0');
    expect(formatLibraryCount(12.9)).toBe('12');
    expect(formatLibraryCount(999.9)).toBe('999');
  });
});

describe('REQ-1 buildLibrary 전체 로딩', () => {
  it('1,050건 입력 시 누락 0건', () => {
    const list = entries(1050);
    const view = buildLibrary(list, ctx);
    expect(view.total).toBe(1050);
    const items = view.days.flatMap((d) => d.departments.flatMap((g) => g.items));
    expect(items).toHaveLength(1050);
    expect(new Set(items.map((i) => i.id)).size).toBe(1050);
    expect(items[0]!.fileName).toBe('out-1049.md');
  });
});

describe('REQ-1 sliceRemoteLibraryEntries', () => {
  it('기본 상수 100', () => {
    expect(REMOTE_LIBRARY_MAX_ENTRIES).toBe(100);
  });
  it('입력 순서가 뒤섞여도 최신 100건만 반환한다(150건)', () => {
    const list = entries(150).reverse();
    const result = sliceRemoteLibraryEntries(list);
    expect(result.entries).toHaveLength(100);
    expect(result.entries.map((e) => e.source.type === 'file' && e.source.path)).toEqual(
      Array.from({ length: 100 }, (_, i) => `_ai_hub/claude/reports/out-${149 - i}.md`),
    );
    expect(result.totalCount).toBe(150);
    expect(result.visibleCount).toBe(100);
    expect(result.hiddenCount).toBe(50);
    expect(result.hasMore).toBe(true);
    expect(result.badgeLabel).toBe('150');
  });
  it('1,200건은 최신 100건 + hiddenCount 1100 + badgeLabel 999+', () => {
    const result = sliceRemoteLibraryEntries(entries(1200));
    expect(result.entries).toHaveLength(100);
    expect(result.entries[0]!.detectedAt).toBe(entryAt(1199).detectedAt);
    expect(result.hiddenCount).toBe(1100);
    expect(result.hasMore).toBe(true);
    expect(result.badgeLabel).toBe('999+');
  });
  it('100건 이하면 숨김 0건·hasMore false', () => {
    const result = sliceRemoteLibraryEntries(entries(100));
    expect(result.visibleCount).toBe(100);
    expect(result.hiddenCount).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(sliceRemoteLibraryEntries([]).badgeLabel).toBe('0');
  });
  it('maxCount 인자로 건수를 바꿀 수 있다', () => {
    const result = sliceRemoteLibraryEntries(entries(10), 3);
    expect(result.visibleCount).toBe(3);
    expect(result.hiddenCount).toBe(7);
    expect(result.entries[0]!.detectedAt).toBe(entryAt(9).detectedAt);
  });
});

describe('REQ-2 OrgSidebar · PreviewPane 적용', () => {
  it('소스에서 formatLibraryCount를 사용한다', () => {
    const sidebar = src('components/shell/OrgSidebar.tsx');
    const pane = src('components/preview/PreviewPane.tsx');
    expect(sidebar).toContain("import { formatLibraryCount } from '../../logic/library'");
    expect(sidebar).toContain('{formatLibraryCount(previewCount)}');
    expect(pane).toContain('formatLibraryCount');
    expect(pane).toContain('{formatLibraryCount(rest.entries.length)}');
  });

  it('OrgSidebar는 1,200건일 때 999+ 배지, 툴팁·접근 이름에 전체 건수', () => {
    const project: ProjectSummary = {
      id: 'p1', name: 'DEMO', initials: 'DEM', dirPath: 'C:\\Dev\\DEMO', kitVersion: 'v1.0', orgPreset: 'B',
      plans: { claude: 'max', codex: 'plus', gemini: 'pro', copilot: 'pro_student', deepseek: 'pay-as-you-go', grok: 'pro' },
      roles: [], hasHub: true, hasGit: true, lastOpenedAt: '2026-12-17T00:00:00Z',
    };
    const html = renderToStaticMarkup(createElement(OrgSidebar, {
      project, sessions: [], states: {}, quota: null, activeKey: null, view: 'office',
      pendingCount: 0, previewCount: 1200, estop: false, dryRun: true, onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop,
    }));
    expect(html).toContain('>999+<');
    expect(html).toContain('전체 산출물 1200개');
  });

  it('PreviewPane 목록 모드는 전체 건수 배지를 999+로 표기하고 1,050건 목록을 자르지 않는다', () => {
    const list = entries(1050);
    const html = renderToStaticMarkup(createElement(PreviewPane, {
      entries: list, newPreviewPaths: new Set<string>(), roles: [], taskAi: {}, selected: list[0]!.source,
      ipc: null, theme: 'nocturne' as const, listMode: true, onSelect: noop, onClose: noop,
    }));
    expect(html).toContain('>999+<');
    expect(html).toContain('전체 산출물 1050개');
    expect((html.match(/class="library-item"/g) ?? []).length).toBe(1050);
  });
});
