/**
 * TASK-086: 라이브러리 목록 — 날짜 → 부서 분류(순수 함수)와 목록 화면. 실제 시계·시간대에 의존하지 않는다(now·오프셋을 인자로 고정).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PreviewEntry } from '../../../contracts/ipc-channels';
import type { PreviewKind } from '../../../contracts/preview-viewer';
import { LibraryList } from '../../../src/renderer/components/preview/LibraryList';
import { PreviewPane } from '../../../src/renderer/components/preview/PreviewPane';
import type { DispatchRole } from '../../../src/renderer/logic/dispatch';
import { aiFromPath, buildLibrary, departmentOf, libraryKindPriority, shortenFolder, splitPath, type LibraryContext } from '../../../src/renderer/logic/library';

const KST = 540;
// 2026-12-15 10:00 KST
const NOW = Date.parse('2026-12-15T01:00:00Z');
const file = (path: string, taskId: string | null, detectedAt: string): PreviewEntry => ({
  source: { type: 'file', path, kind: 'markdown', sizeBytes: 10, mime: null } as PreviewEntry['source'],
  sourceTaskId: taskId,
  detectedAt,
});
const typedFile = (name: string, kind: PreviewKind, detectedAt: string, ai = 'claude'): PreviewEntry => ({
  source: { type: 'file', path: `_ai_hub/${ai}/reports/${name}`, kind, sizeBytes: 10, mime: null },
  sourceTaskId: null,
  detectedAt,
});
const role = (key: string, cli: DispatchRole['cli'], dept: string): DispatchRole => ({ key, rank: 'Body', cli, dept });
const ctx = (over: Partial<LibraryContext> = {}): LibraryContext => ({ now: NOW, utcOffsetMinutes: KST, roles: [], taskAi: {}, newPaths: new Set(), ...over });
const labels = (entries: readonly PreviewEntry[], c: LibraryContext, f: string | null = null) => buildLibrary(entries, c, f).days.map((d) => d.label);

describe('aiFromPath', () => {
  it('_ai_hub/<ai>/ 경로에서 출처 AI를 읽는다(상대·절대·역슬래시)', () => {
    expect(aiFromPath('_ai_hub/claude/reports/TASK-1_report.md')).toBe('claude');
    expect(aiFromPath('C:\\Users\\u\\AI_stro\\_ai_hub\\codex\\reports\\a.md')).toBe('codex');
    expect(aiFromPath('/work/_ai_hub/Copilot/x.png')).toBe('copilot');
    expect(aiFromPath('_ai_hub/gemini/a.md')).toBe('gemini');
  });
  it('모양이 다르면 null', () => {
    expect(aiFromPath('_ai_hub/00_plan/STATUS.md')).toBeNull();
    expect(aiFromPath('docs/claude/a.md')).toBeNull();
    expect(aiFromPath('x_ai_hub/claude/a.md')).toBeNull();
    expect(aiFromPath('_ai_hub')).toBeNull();
  });
});

describe('REQ-2 날짜 그룹', () => {
  it('자정 직전·직후는 다른 그룹(오늘/어제)이고 최신이 위', () => {
    const before = file('a/x.md', null, '2026-12-14T14:59:00Z'); // 12-14 23:59 KST
    const after = file('a/y.md', null, '2026-12-14T15:00:00Z'); // 12-15 00:00 KST
    expect(labels([before, after], ctx())).toEqual(['오늘', '어제']);
  });
  it('오래된 날짜는 `M월 D일`, 연도가 다르면 연도 표시, 읽을 수 없는 시각은 맨 아래 `날짜 미상`', () => {
    const list = [file('a/1.md', null, '2026-12-01T03:00:00Z'), file('a/2.md', null, '2025-12-30T03:00:00Z'), file('a/3.md', null, 'garbage'), file('a/4.md', null, '2026-12-15T00:00:00Z')];
    expect(labels(list, ctx())).toEqual(['오늘', '12월 1일', '2025년 12월 30일', '날짜 미상']);
  });
  it('같은 날은 최신 시각이 위이고, 시각은 로컬 HH:mm', () => {
    const view = buildLibrary([file('a/old.md', null, '2026-12-15T00:30:00Z'), file('a/new.md', null, '2026-12-15T01:05:00Z')], ctx());
    const items = view.days[0]!.departments[0]!.items;
    expect(items.map((i) => i.fileName)).toEqual(['new.md', 'old.md']);
    expect(items.map((i) => i.time)).toEqual(['10:05', '09:30']);
  });
  it('시간대 오프셋이 날짜 경계를 바꾼다(UTC 기준이면 같은 날)', () => {
    const e = file('a/x.md', null, '2026-12-15T16:00:00Z'); // KST 12-16 01:00
    expect(labels([e], ctx())).toEqual(['12월 16일']);
    expect(labels([e], ctx({ utcOffsetMinutes: 0 }))).toEqual(['오늘']);
  });
  it('빈 목록', () => {
    const v = buildLibrary([], ctx());
    expect(v).toEqual({ days: [], departments: [], total: 0 });
  });
});

describe('종류별 부서 묶음 정렬', () => {
  const roles = [role('r1', 'claude', '코어 구현팀')];

  it('종류 우선순위를 고정하고 알 수 없는 종류는 중간 순위로 둔다', () => {
    expect(['web', 'pdf', 'image', 'model3d', 'markdown', 'unknown'].map(libraryKindPriority)).toEqual([0, 0, 1, 1, 2, 1]);
  });

  it('부서 안에서는 종류 순위가 우선이고, 같은 순위는 최신 시각·입력 순서를 유지한다', () => {
    const entries = [
      typedFile('old.md', 'markdown', '2026-12-15T00:40:00Z'),
      typedFile('report-b.pdf', 'pdf', '2026-12-15T00:50:00Z'),
      typedFile('image.png', 'image', '2026-12-15T00:40:00Z'),
      typedFile('new.md', 'markdown', '2026-12-15T00:59:00Z'),
      typedFile('index.html', 'web', '2026-12-15T00:55:00Z'),
      typedFile('model.glb', 'model3d', '2026-12-15T00:35:00Z'),
      typedFile('report-a.pdf', 'pdf', '2026-12-15T00:50:00Z'),
    ];
    const expected = ['index.html', 'report-b.pdf', 'report-a.pdf', 'image.png', 'model.glb', 'new.md', 'old.md'];
    const view = buildLibrary(entries, ctx({ roles }));
    expect(view.days[0]!.departments[0]!.items.map((item) => item.fileName)).toEqual(expected);
    expect(buildLibrary(entries, ctx({ roles }), 'dept:코어 구현팀').days[0]!.departments[0]!.items.map((item) => item.fileName)).toEqual(expected);
  });

  it('Markdown만 있는 묶음은 최신 시각 순이고, 날짜 그룹은 종류보다 먼저 유지된다', () => {
    const entries = [
      typedFile('older.md', 'markdown', '2026-12-15T00:30:00Z'),
      typedFile('today.md', 'markdown', '2026-12-15T00:45:00Z'),
      typedFile('yesterday.pdf', 'pdf', '2026-12-14T14:59:00Z'),
    ];
    const view = buildLibrary(entries, ctx({ roles }));
    expect(view.days.map((day) => day.label)).toEqual(['오늘', '어제']);
    expect(view.days[0]!.departments[0]!.items.map((item) => item.fileName)).toEqual(['today.md', 'older.md']);
    expect(view.days[1]!.departments[0]!.items.map((item) => item.fileName)).toEqual(['yesterday.pdf']);
  });
});

describe('REQ-3/5 부서 판별', () => {
  const roles = [role('r1', 'claude', '코어 구현팀'), role('r2', 'codex', '검증팀'), role('r3', 'codex', '백엔드팀')];
  const e = (path: string, task: string | null) => file(path, task, '2026-12-15T00:00:00Z');
  it('경로의 AI에 부서가 하나면 부서 이름', () => {
    expect(departmentOf(e('_ai_hub/claude/reports/a.md', null), roles, {}).label).toBe('코어 구현팀');
  });
  it('AI에 부서가 여럿이면 AI 이름', () => {
    expect(departmentOf(e('_ai_hub/codex/reports/a.md', null), roles, {}).label).toBe('Codex');
  });
  it('AI는 알지만 역할이 없으면 AI 이름', () => {
    expect(departmentOf(e('_ai_hub/copilot/a.md', null), roles, {}).label).toBe('Copilot');
  });
  it('경로로 모르면 지시서 번호로 담당 AI를 찾는다(agy는 gemini)', () => {
    expect(departmentOf(e('output/a.md', 'TASK-5'), roles, { 'TASK-5': 'claude' }).label).toBe('코어 구현팀');
    expect(departmentOf(e('output/a.md', 'TASK-6'), [role('r9', 'agy', '기획팀')], { 'TASK-6': 'gemini' }).label).toBe('기획팀');
  });
  it('경로가 지시서 번호보다 우선한다', () => {
    expect(departmentOf(e('_ai_hub/claude/a.md', 'TASK-5'), roles, { 'TASK-5': 'codex' }).label).toBe('코어 구현팀');
  });
  it('아무것도 모르면 `출처 미상`(대화·웹 시안 포함)', () => {
    expect(departmentOf(e('output/a.md', null), roles, {})).toEqual({ key: 'unknown', label: '출처 미상' });
    expect(departmentOf(e('output/a.md', '대화'), roles, { 'TASK-5': 'claude' }).label).toBe('출처 미상');
    expect(departmentOf(e('output/a.md', 'toString'), roles, {}).label).toBe('출처 미상');
    const web: PreviewEntry = { source: { type: 'localhost', url: 'http://localhost:5173/', kind: 'web' }, sourceTaskId: null, detectedAt: '2026-12-15T00:00:00Z' };
    expect(departmentOf(web, roles, {}).label).toBe('출처 미상');
  });
});

describe('REQ-3 부서 하위 그룹 + 필터', () => {
  const roles = [role('r1', 'claude', '코어 구현팀'), role('r2', 'codex', '검증팀')];
  const list = [
    file('_ai_hub/claude/reports/a.md', 'TASK-1', '2026-12-15T01:00:00Z'),
    file('_ai_hub/codex/reports/b.md', 'TASK-2', '2026-12-15T00:50:00Z'),
    file('_ai_hub/claude/reports/c.md', 'TASK-3', '2026-12-14T01:00:00Z'),
    file('misc/d.md', null, '2026-12-13T01:00:00Z'),
  ];
  it('날짜 안에서 부서별로 나뉜다', () => {
    const v = buildLibrary(list, ctx({ roles }));
    expect(v.days.map((d) => [d.label, d.departments.map((g) => g.label)])).toEqual([
      ['오늘', ['코어 구현팀', '검증팀']],
      ['어제', ['코어 구현팀']],
      ['12월 13일', ['출처 미상']],
    ]);
    expect(v.departments.map((d) => [d.label, d.count])).toEqual([['코어 구현팀', 2], ['검증팀', 1], ['출처 미상', 1]]);
  });
  it('한 부서만 고르면 다른 부서가 사라지고 빈 날짜 그룹도 보이지 않으며 날짜 순서는 유지', () => {
    const v = buildLibrary(list, ctx({ roles }), 'dept:코어 구현팀');
    expect(v.days.map((d) => d.label)).toEqual(['오늘', '어제']);
    expect(v.days.flatMap((d) => d.departments.map((g) => g.label))).toEqual(['코어 구현팀', '코어 구현팀']);
    expect(buildLibrary(list, ctx({ roles }), 'unknown').days.map((d) => d.label)).toEqual(['12월 13일']);
    // 선택지는 필터와 무관하게 전체 기준
    expect(v.departments).toHaveLength(3);
  });
  it('없는 부서 키는 전체로 본다', () => {
    expect(buildLibrary(list, ctx({ roles }), 'dept:사라진팀').days).toHaveLength(3);
  });
});

describe('REQ-4 항목 표시', () => {
  it('같은 파일 이름이 다른 폴더에 있어도 구분된다', () => {
    const v = buildLibrary([file('_ai_hub/claude/reports/r.md', null, '2026-12-15T01:00:00Z'), file('_ai_hub/codex/reports/r.md', null, '2026-12-15T00:00:00Z')], ctx());
    const items = v.days.flatMap((d) => d.departments.flatMap((g) => g.items));
    expect(items.map((i) => i.fileName)).toEqual(['r.md', 'r.md']);
    expect(new Set(items.map((i) => i.id)).size).toBe(2);
    expect(items.map((i) => i.folder)).toEqual(['_ai_hub/claude/reports', '_ai_hub/codex/reports']);
  });
  it('splitPath·shortenFolder', () => {
    expect(splitPath({ type: 'file', path: 'C:\\a\\b\\c.png', kind: 'image', sizeBytes: 1, mime: null } as never)).toEqual({ fileName: 'c.png', folder: 'C:\\a\\b', fullPath: 'C:\\a\\b\\c.png' });
    expect(splitPath({ type: 'file', path: 'c.png', kind: 'image', sizeBytes: 1, mime: null } as never).folder).toBe('');
    expect(splitPath({ type: 'localhost', url: 'http://localhost:3000/', kind: 'web' }).fileName).toBe('http://localhost:3000/');
    expect(shortenFolder('short')).toBe('short');
    const long = `${'x'.repeat(60)}/end`;
    expect(shortenFolder(long, 20)).toHaveLength(20);
    expect(shortenFolder(long, 20).startsWith('…')).toBe(true);
    expect(shortenFolder(long, 20).endsWith('/end')).toBe(true);
  });
  it('새 시안 표시는 newPaths 기준', () => {
    const v = buildLibrary([file('a/n.md', null, '2026-12-15T01:00:00Z'), file('a/o.md', null, '2026-12-15T00:00:00Z')], ctx({ newPaths: new Set(['a/n.md']) }));
    expect(v.days[0]!.departments[0]!.items.map((i) => i.isNew)).toEqual([true, false]);
  });
});

describe('목록 화면 렌더(REQ-1·4·6)', () => {
  const roles = [role('r1', 'claude', '코어 구현팀')];
  const entries = [file('_ai_hub/claude/reports/TASK-1_report.md', 'TASK-1', '2026-12-15T01:00:00Z'), file('_ai_hub/codex/reports/TASK-1_report.md', 'TASK-1', '2026-12-14T01:00:00Z')];
  const render = (list: readonly PreviewEntry[], extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(LibraryList, { entries: list, newPreviewPaths: new Set(['_ai_hub/claude/reports/TASK-1_report.md']), roles, taskAi: {}, onOpen: () => undefined, now: NOW, utcOffsetMinutes: KST, ...extra }));

  it('날짜·부서 제목, 접근 이름, 필터, 제목 속성, 새 시안', () => {
    const html = render(entries);
    expect(html).toContain('aria-label="산출물 목록"');
    expect(html).toContain('aria-label="부서 필터"');
    expect(html).toMatch(/<h3[^>]*>오늘<\/h3>/);
    expect(html).toMatch(/<h3[^>]*>어제<\/h3>/);
    expect(html).toMatch(/<h4[^>]*>코어 구현팀/);
    expect(html).toContain('title="_ai_hub/claude/reports/TASK-1_report.md"');
    expect(html).toContain('title="_ai_hub/codex/reports/TASK-1_report.md"');
    expect(html).toContain('새 시안');
    expect(html).toContain('10:00');
    expect(html).toContain('<button type="button" class="library-item"');
  });
  it('부서 필터를 고르면 다른 부서가 사라진다', () => {
    const html = render(entries, { initialDept: 'dept:코어 구현팀' });
    expect(html).not.toContain('어제');
    expect(html).not.toContain('Codex</h4>');
  });
  it('항목이 없으면 안내 문구(오류 없음)', () => {
    const html = render([]);
    expect(html).toContain('아직 산출물이 없습니다');
    expect(html).not.toContain('부서 필터');
  });
  it('PreviewPane 목록 모드는 목록을, 미리보기 모드는 `← 목록`을 가진다(접근 이름 `라이브러리` 유지)', () => {
    const base = { entries, newPreviewPaths: new Set<string>(), roles, taskAi: {}, ipc: null, theme: 'nocturne' as const, onSelect: () => undefined, onClose: () => undefined };
    const list = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: entries[0]!.source, listMode: true }));
    expect(list).toContain('aria-label="라이브러리"');
    expect(list).toContain('aria-label="산출물 목록"');
    expect(list).not.toContain('← 목록');
    const view = renderToStaticMarkup(createElement(PreviewPane, { ...base, selected: entries[0]!.source, onShowList: () => undefined }));
    expect(view).toContain('aria-label="라이브러리"');
    expect(view).toContain('← 목록');
    expect(view).toContain('TASK-1_report.md');
    expect(view).not.toContain('산출물 목록');
  });
});

describe('구조: Studio 연결', () => {
  it('라이브러리 버튼만 목록으로 열고, 다른 선택은 미리보기로 간다', () => {
    const src = readFileSync(resolve(__dirname, '../../../src/renderer/components/shell/Studio.tsx'), 'utf8');
    expect(src).toContain('listMode={libraryList}');
    expect(src).toContain('onShowList={() => setLibraryList(true)}');
    expect(src).toMatch(/setLibraryList\(false\);\s*\n\s*setPreview\(source\);/);
    // 버튼으로 열 때는 `새 시안` 표시를 지우지 않는다(selectPreview를 거치지 않음).
    expect(src).toMatch(/setPreview\(first\.source\);\s*\n\s*setLibraryList\(true\);/);
    expect(src).not.toMatch(/selectPreview\(first\.source\)/);
    // 대화창 링크로 직접 여는 경로(openConversationPreview)도 목록 모드를 푼다.
    expect(src).toMatch(/setLibraryList\(false\);\s*\n\s*setPreview\(source\);\s*\n\s*\} else if \(automatic\)/);
  });
});
