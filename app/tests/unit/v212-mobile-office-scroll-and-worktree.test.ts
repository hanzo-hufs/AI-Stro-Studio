/**
 * TASK-579 회귀 TDD:
 * 1. 모바일 2D 오피스 및 전 탭 터치 드래그/스크롤 CSS 복구 (`v20-remote-mobile.css`)
 * 2. 모바일 `🌳 작업 트리` 실조회(`hub:work-tree`) 뷰 구현 (`MobileWorkTreeView.tsx`)
 * 3. `mobile-entry.tsx`의 `<MobileShell workTreeSlot=...>` 실연결 검증
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkTreeResponse } from '../../contracts/ipc-channels';
import {
  MobileWorkTreeView,
  buildMobileWorkTreeGroups,
} from '../../src/renderer/components/mobile/MobileWorkTreeView';

const APP_ROOT = resolve(__dirname, '../..');
const readApp = (relPath: string) => readFileSync(resolve(APP_ROOT, relPath), 'utf8');

const SAMPLE_WORK_TREE: WorkTreeResponse = {
  ok: true,
  updatedAt: '2026-12-26T00:30:00.000Z',
  error: null,
  topics: [
    { id: 'topic-mobile', title: '모바일 APK UX 보완', total: 2, done: 1, active: 1, updatedAt: '2026-12-26T00:30:00.000Z' },
    { id: 'topic-done', title: '완료된 이전 마일스톤', total: 1, done: 1, active: 0, updatedAt: '2026-12-25T18:00:00.000Z' },
  ],
  nodes: [
    {
      id: 'TASK-579',
      topicId: 'topic-mobile',
      topicTitle: '모바일 APK UX 보완',
      title: '2D 오피스 스크롤 복구 및 작업 트리 실조회 뷰',
      ai: 'gemini',
      status: 'running',
      rawStatus: '진행 중',
      dependsOn: [],
      priority: '높음',
      taskPath: '_ai_hub/gemini/tasks/TASK-579.md',
      reportPath: null,
      isDraft: false,
      holdReason: null,
      updatedAt: '2026-12-26T00:30:00.000Z',
    },
    {
      id: 'TASK-578',
      topicId: 'topic-mobile',
      topicTitle: '모바일 APK UX 보완',
      title: '대화 내역 생각·작업 과정 기본 접힘',
      ai: 'claude',
      status: 'done',
      rawStatus: '검수완료',
      dependsOn: [],
      priority: '높음',
      taskPath: '_ai_hub/claude/tasks/TASK-578.md',
      reportPath: '_ai_hub/claude/reports/TASK-578_report.md',
      isDraft: false,
      holdReason: null,
      updatedAt: '2026-12-26T00:10:00.000Z',
    },
    {
      id: 'TASK-570',
      topicId: 'topic-done',
      topicTitle: '완료된 이전 마일스톤',
      title: '원격 호스트 연결 안정화',
      ai: 'codex',
      status: 'done',
      rawStatus: '검수완료',
      dependsOn: [],
      priority: '보통',
      taskPath: '_ai_hub/codex/tasks/TASK-570.md',
      reportPath: '_ai_hub/codex/reports/TASK-570_report.md',
      isDraft: false,
      holdReason: null,
      updatedAt: '2026-12-25T18:00:00.000Z',
    },
  ],
};

describe('TASK-579 REQ-1 — 모바일 2D 오피스 및 전 탭 터치 드래그/스크롤 CSS 회귀', () => {
  it('v20-remote-mobile.css가 #mobile-root · .mobile-shell · .mobile-shell-main · .mobile-office-view 스크롤 규칙을 갖춘다', () => {
    const css = readApp('src/renderer/styles/v20-remote-mobile.css');

    expect(css).toMatch(/#mobile-root\s*\{[^}]*height:\s*100%;[^}]*overflow:\s*hidden;/s);
    expect(css).toMatch(/\.mobile-shell\s*\{[^}]*height:\s*100dvh;[^}]*overflow:\s*hidden;/s);
    expect(css).toMatch(
      /\.mobile-shell-main\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden;[^}]*-webkit-overflow-scrolling:\s*touch;[^}]*touch-action:\s*pan-y;[^}]*overscroll-behavior-y:\s*contain;/s,
    );
    expect(css).toMatch(/\.mobile-office-view\s*\{[^}]*touch-action:\s*pan-x pan-y;/s);
    expect(css).toMatch(
      /\.mobile-office-view\.is-orientation-landscape\s+\.mobile-office-floor\s*\{[^}]*overflow-x:\s*auto;[^}]*touch-action:\s*pan-x pan-y;/s,
    );
  });

  it('v20-remote-mobile.css의 MobileWorkTreeView 신규 영역에 하드코딩 HEX 색상이 0건이다', () => {
    const css = readApp('src/renderer/styles/v20-remote-mobile.css');
    const workTreeSection = css.split('/* ===== 5-1. MobileWorkTreeView')[1]?.split('/* ===== 6.')[0] ?? '';
    expect(workTreeSection.length).toBeGreaterThan(200);
    expect(workTreeSection).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe('TASK-579 REQ-2 — MobileWorkTreeView 렌더링 · 필터 · 상태 · DEC-33 검증', () => {
  it('hub:work-tree 응답의 대주제·작업 ID·담당 AI·상태 배지를 렌더링하고 진행 중 대주제만 기본 펼침으로 둔다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileWorkTreeView, {
        projectId: 'proj-1',
        ipc: null,
        initialData: SAMPLE_WORK_TREE,
      }),
    );

    expect(html).toContain('모바일 APK UX 보완');
    expect(html).toContain('완료된 이전 마일스톤');
    expect(html).toContain('TASK-579');
    expect(html).toContain('2D 오피스 스크롤 복구 및 작업 트리 실조회 뷰');
    expect(html).toContain('Gemini');
    expect(html).toContain('진행 중');
    expect(html).toContain('TASK-578');
    expect(html).toContain('검수완료');
    expect(html).toContain('총 3건');
    // 진행 중 대주제는 open, 완료 대주제는 접힘
    expect(html).toContain('<details class="mobile-worktree-group" open="">');
    expect(html).toContain('<details class="mobile-worktree-group"><summary class="mobile-worktree-group-summary"><span class="mobile-worktree-group-title">완료된 이전 마일스톤</span>');
  });

  it('buildMobileWorkTreeGroups는 전체/진행 중/완료 필터별로 작업과 건수를 정확히 분류한다', () => {
    const all = buildMobileWorkTreeGroups(SAMPLE_WORK_TREE, 'all');
    const active = buildMobileWorkTreeGroups(SAMPLE_WORK_TREE, 'active');
    const done = buildMobileWorkTreeGroups(SAMPLE_WORK_TREE, 'done');

    expect(all.totalCount).toBe(3);
    expect(all.groups).toHaveLength(2);
    expect(active.totalCount).toBe(1);
    expect(active.groups).toHaveLength(1);
    expect(active.groups[0]?.visibleNodes[0]?.id).toBe('TASK-579');
    expect(done.totalCount).toBe(2);
    expect(done.groups).toHaveLength(2);
  });

  it('빈 상태와 오류 재시도 상태를 명확히 렌더링한다', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(MobileWorkTreeView, {
        projectId: 'proj-1',
        ipc: null,
        initialData: { ok: true, updatedAt: '2026-12-26T00:30:00.000Z', error: null, topics: [], nodes: [] },
      }),
    );
    expect(emptyHtml).toContain('표시할 작업 트리가 없습니다.');

    const errorHtml = renderToStaticMarkup(
      createElement(MobileWorkTreeView, {
        projectId: 'proj-1',
        ipc: null,
        initialError: '원격 호스트 응답 시간 초과',
      }),
    );
    expect(errorHtml).toContain('원격 호스트 응답 시간 초과');
    expect(errorHtml).toContain('다시 시도');
  });

  it('MobileWorkTreeView.tsx는 DEC-33 인라인 style= 0건이다', () => {
    const source = readApp('src/renderer/components/mobile/MobileWorkTreeView.tsx');
    expect(source).not.toMatch(/\bstyle=/);
    expect(source).toContain("ipc.invoke('hub:work-tree', { projectId })");
  });

  it('mobile-entry.tsx가 <MobileShell에 workTreeSlot=으로 MobileWorkTreeView를 실연결한다', () => {
    const entrySource = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(entrySource).toMatch(/<MobileShell[\s\S]*workTreeSlot=\{\s*<MobileWorkTreeView/);
    expect(entrySource).toContain('onOpenAiChat=');
  });
});
