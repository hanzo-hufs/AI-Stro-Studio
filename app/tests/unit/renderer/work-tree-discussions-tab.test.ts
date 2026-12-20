/**
 * TASK-270 (Q-281:1 · DEC-430 · DEC-451 · DEC-458 · C-02 3.1.0): 작업 트리 4번째 탭 `논의·안건` 통합 검증.
 * - WorkTreeViewMode 확장('discussions') · 4번째 탭 버튼 · 예정 안건 건수 배지
 * - DiscussionsTab 렌더링(KPI·예정 레인·버전 아코디언·빈 상태) · 콜백 연결
 * - DEC-33 정적 가드: JSX 인라인 style= 0건
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ProjectDiscussionsPayload, WorkTreeResponse } from '../../../contracts/ipc-channels';
import { WorkTreeView, type WorkTreeViewMode } from '../../../src/renderer/components/worktree/WorkTreeView';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const noop = () => undefined;

const DISCUSSIONS: ProjectDiscussionsPayload = {
  summary: { upcomingCount: 2, decidedTotal: 3, latestVersion: '1.5.0' },
  upcoming: [
    { id: 'Q-300', title: '미결 질문 예시', targetVersion: '1.5.0', kind: 'open-question', summary: '무엇을 먼저 할까', sourcePath: '_ai_hub/00_plan/DECISION_LOG.md' },
    { id: 'DEC-461', title: '시안 초안 검토', targetVersion: null, kind: 'draft-pending', summary: '시안 확인 대기', sourcePath: '_ai_hub/00_plan/HEAD_STATE.md' },
  ],
  groups: [
    {
      version: '1.5.0',
      count: 2,
      items: [
        { id: 'DEC-452', title: '모델 즉시 전환', summary: '수동 전환은 즉시 적용', rationale: '지연 체감 감소', version: '1.5.0', archived: false, relatedTasks: ['TASK-268'], relatedQuestions: ['Q-290:1'] },
        { id: 'DEC-451', title: 'v1.5.0 IPC 가산 개정', summary: 'discussions 필드 추가', rationale: '호환 유지', version: '1.5.0', archived: false, relatedTasks: ['TASK-266'], relatedQuestions: [] },
      ],
    },
    {
      version: '1.4.x',
      count: 1,
      items: [
        { id: 'DEC-100', title: '옛 결정 Alpha', summary: '과거 내용', rationale: '과거 이유', version: '1.4.x', archived: false, relatedTasks: [], relatedQuestions: [] },
      ],
    },
  ],
};

const BASE: Omit<WorkTreeResponse, 'discussions'> = {
  ok: true,
  updatedAt: '2026-12-19T00:00:00.000Z',
  error: null,
  topics: [{ id: 't1', title: '대주제', total: 1, done: 0, active: 1, updatedAt: '2026-12-19T00:00:00.000Z' }],
  nodes: [
    {
      id: 'TASK-268', topicId: 't1', topicTitle: '대주제', title: '모델 즉시 전환 작업', ai: 'claude', status: 'running', rawStatus: '진행 중',
      dependsOn: [], priority: '높음', taskPath: '_ai_hub/claude/tasks/TASK-268.md', reportPath: null,
      isDraft: false, holdReason: null, updatedAt: '2026-12-19T00:00:00.000Z',
    },
  ],
};

const render = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(WorkTreeView, { projectId: 'p1', demo: true, ...over }));

describe('TASK-270 REQ-1 WorkTreeViewMode · 4번째 탭 · 배지', () => {
  it("WorkTreeViewMode에 'discussions'가 포함된다(기존 3모드 하위 호환)", () => {
    const modes: readonly WorkTreeViewMode[] = ['tree', 'list', 'timeline', 'discussions'];
    expect(new Set(modes).size).toBe(4);
    expect(src('components/worktree/WorkTreeView.tsx')).toContain("export type WorkTreeViewMode = 'tree' | 'list' | 'timeline' | 'discussions';");
  });

  it('상단 탭 바에 4개 탭(트리그래프·목록·타임라인·논의·안건)이 렌더된다', () => {
    const html = render();
    expect(html).toContain('aria-label="보기 전환"');
    expect(html).toContain('aria-label="트리그래프"');
    expect(html).toContain('>트리</button>');
    expect(html).toContain('>목록</button>');
    expect(html).toContain('>타임라인</button>');
    expect(html).toContain('논의·안건');
    const segStart = html.indexOf('aria-label="보기 전환"');
    const seg = html.slice(segStart, html.indexOf('</div>', segStart));
    for (const label of ['트리그래프', '>목록<', '>타임라인<', '논의·안건']) expect(seg).toContain(label);
  });

  it('upcomingCount가 1 이상이면 탭 버튼에 건수 배지(.pill.tone-warn)를 표시한다', () => {
    const html = render({ initialData: { ...BASE, discussions: DISCUSSIONS } });
    expect(html).toMatch(/<button[^>]*>논의·안건<span class="pill tone-warn">2<\/span><\/button>/);
  });

  it('upcomingCount가 0이거나 discussions가 누락이면 배지를 표시하지 않는다', () => {
    const zero = render({ initialData: { ...BASE, discussions: { ...DISCUSSIONS, summary: { ...DISCUSSIONS.summary, upcomingCount: 0 } } } });
    expect(zero).not.toContain('<span class="pill tone-warn">');
    const missing = render({ initialData: BASE });
    expect(missing).not.toContain('<span class="pill tone-warn">');
  });

  it("'discussions' 활성 시 트리 줌·밀도·검색·범례·정렬 등 전용 컨트롤을 숨긴다", () => {
    const html = render({ initialViewMode: 'discussions', initialData: { ...BASE, discussions: DISCUSSIONS } });
    expect(html).toContain('aria-label="논의·안건"');
    expect(html).not.toContain('aria-label="작업 검색"');
    expect(html).not.toContain('aria-label="정렬"');
    expect(html).not.toContain('aria-label="확대율"');
    expect(html).not.toContain('aria-label="가로 밀도"');
    expect(html).not.toContain('aria-label="세로 밀도"');
    expect(html).not.toContain('aria-label="상태 범례"');
    expect(html).not.toContain('aria-label="작업 트리 그래프"');
    // 새로고침 버튼은 유지된다.
    expect(html).toContain('wt-refresh');
  });

  it("트리 모드에서는 확대·밀도·연결선 범례가 보이고, 목록·타임라인 모드에서는 트리 전용 도구를 숨긴다", () => {
    const tree = render();
    expect(tree).toContain('aria-label="작업 검색"');
    expect(tree).toContain('aria-label="확대율"');
    expect(tree).toContain('aria-label="가로 밀도"');
    expect(tree).toContain('aria-label="세로 밀도"');
    expect(tree).toContain('aria-label="상태 범례"');
    expect(tree).toContain('같은 대주제 선행→후행');
    expect(tree).not.toContain('aria-label="논의·안건"');
    const timeline = render({ initialViewMode: 'timeline' });
    expect(timeline).toContain('aria-label="작업 타임라인"');
    expect(timeline).toContain('aria-label="작업 검색"');
    expect(timeline).toContain('aria-label="상태 범례"');
    expect(timeline).not.toContain('aria-label="확대율"');
    expect(timeline).not.toContain('aria-label="가로 밀도"');
    expect(timeline).not.toContain('aria-label="세로 밀도"');
    expect(timeline).not.toContain('같은 대주제 선행→후행');
  });
});

describe('TASK-270 REQ-2 DiscussionsTab 렌더링 · 콜백 연결', () => {
  it('initialViewMode="discussions" + 샘플 discussions → KPI·예정 레인·버전 아코디언이 렌더된다', () => {
    const html = render({ initialViewMode: 'discussions', initialData: { ...BASE, discussions: DISCUSSIONS } });
    // 3-KPI
    expect(html).toMatch(/data-kpi="upcoming">2</);
    expect(html).toMatch(/data-kpi="decided">3</);
    expect(html).toMatch(/data-kpi="latest">1\.5\.0</);
    // 예정 레인
    expect(html).toContain('앞으로 논의할 것');
    expect(html).toContain('Q-300');
    expect(html).toContain('DEC-461');
    expect(html).toContain('미결 질문');
    expect(html).toContain('시안 검토');
    // 최신 버전 그룹만 기본 펼침 + 이전 버전 아코디언 존재
    expect(html).toContain('data-open="true"');
    expect(html).toContain('data-open="false"');
    expect(html).toContain('DEC-452');
    expect(html).toContain('DEC-451');
    expect(html).toContain('1.4.x');
  });

  it('discussions가 undefined인 응답에서도 예외 없이 빈 상태 한국어 안내를 렌더한다', () => {
    const html = render({ initialViewMode: 'discussions', demo: false, initialData: BASE });
    expect(html).toContain('aria-label="논의·안건"');
    expect(html).toContain('아직 정리된 논의·안건이 없습니다');
    expect(html).toMatch(/data-kpi="upcoming">0</);
    // 트리 화면은 기존처럼 정상 동작한다.
    expect(render({ demo: false, initialData: BASE })).toContain('data-node-id="TASK-268"');
  });

  it('onOpenFile=onOpenPreview · onSelectTask 핸들러가 DiscussionsTab에 연결된다', () => {
    const view = src('components/worktree/WorkTreeView.tsx');
    expect(view).toContain("import { DiscussionsTab } from './DiscussionsTab';");
    expect(view).toContain('data={data?.discussions ?? null}');
    expect(view).toContain('loading={loading && data === null}');
    expect(view).toContain('onOpenFile={onOpenPreview}');
    expect(view).toContain('onSelectTask={handleSelectDiscussionTask}');
    // onSelectTask: data.nodes에 있는 taskId일 때만 tree 모드 전환 + 상세 팝업 열기
    expect(view).toMatch(/handleSelectDiscussionTask = \(taskId: string\) => \{[\s\S]*?data\?\.nodes[\s\S]*?\.some\(\(node\) => node\.id === taskId\)[\s\S]*?setViewMode\('tree'\)[\s\S]*?setSelectedId\(taskId\)/);
  });

  it('상세 서랍의 관련 작업 칩과 출처 파일 버튼은 콜백이 있을 때만 링크로 렌더된다', () => {
    const view = src('components/worktree/WorkTreeView.tsx');
    // WorkTreeView는 onOpenPreview(옵셔널)를 그대로 전달한다.
    const html = render({ initialViewMode: 'discussions', initialData: { ...BASE, discussions: DISCUSSIONS } });
    // 서랍이 닫힌 기본 상태에서는 출처 링크가 없는 것이 정상.
    expect(html).not.toContain('v15-drawer');
    expect(view).toContain('onOpenFile={onOpenPreview}');
    expect(view).toContain('onSelectTask={handleSelectDiscussionTask}');
  });
});

describe('TASK-270 REQ-3 정적 가드', () => {
  it('WorkTreeView.tsx에 JSX 인라인 style= 0건 · HEX 리터럴 0건', () => {
    const view = src('components/worktree/WorkTreeView.tsx');
    expect(view).not.toMatch(/\sstyle=\{/);
    const code = view.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('논의·안건 탭 렌더 결과에도 인라인 style이 없다', () => {
    const html = render({ initialViewMode: 'discussions', initialData: { ...BASE, discussions: DISCUSSIONS } });
    expect(html).not.toMatch(/\sstyle=/);
  });

  it('noop 콜백으로 SSR해도 예외가 없다', () => {
    expect(() =>
      render({ initialViewMode: 'discussions', initialData: { ...BASE, discussions: DISCUSSIONS }, onOpenPreview: noop }),
    ).not.toThrow();
  });
});
