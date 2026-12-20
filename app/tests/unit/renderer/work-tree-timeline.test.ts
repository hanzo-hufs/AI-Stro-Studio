/**
 * TASK-194-R1(DEC-275) REQ-3·4: 작업 트리 타임라인 탭 · 완료 기록 기본 접힘/접힌 항목 검색 · Studio busyCount 연결.
 * - 공유 형식 `WorkTreeResponse.timeline?`(누락=빈 배열) 기반.
 * - 검수 완료 중심 표시, 결정·진행 중은 필터로 포함.
 * - 설치판 반영(released)은 releaseVersion이 있을 때만 구분.
 */
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkTreeResponse } from '../../../contracts/ipc-channels';
import { buildWorkTree } from '../../../src/main/hub-watcher/work-tree';
import { WorkTreeView } from '../../../src/renderer/components/worktree/WorkTreeView';
import {
  DEMO_WORK_TREE,
  filterTimelineEntries,
  searchWorkTreeNodes,
  timelineStatusText,
} from '../../../src/renderer/logic/work-tree';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const noop = () => undefined;

function render(over: Record<string, unknown> = {}) {
  return renderToStaticMarkup(createElement(WorkTreeView, { projectId: 'p1', demo: true, ...over }));
}

const baseData = (over: Partial<WorkTreeResponse> = {}): WorkTreeResponse => ({
  ok: true,
  updatedAt: '2026-12-18T00:00:00.000Z',
  error: null,
  topics: [{ id: 't1', title: '대주제', total: 2, done: 2, active: 0, updatedAt: '2026-12-18T00:00:00.000Z' }],
  nodes: [
    {
      id: 'TASK-001', topicId: 't1', topicTitle: '대주제', title: '현재 작업', ai: 'deepseek', status: 'running', rawStatus: '진행 중',
      dependsOn: [], priority: '높음', taskPath: '_ai_hub/deepseek/tasks/TASK-001.md', reportPath: null,
      isDraft: false, holdReason: null, updatedAt: '2026-12-18T01:00:00.000Z',
    },
    {
      id: 'TASK-002', topicId: 't1', topicTitle: '대주제', title: '접힌 완료 작업', ai: 'claude', status: 'done', rawStatus: '검수완료',
      dependsOn: [], priority: '보통', taskPath: '_ai_hub/claude/tasks/TASK-002.md', reportPath: null,
      isDraft: false, holdReason: null, updatedAt: '2026-12-18T00:30:00.000Z',
    },
  ],
  timeline: [
    { id: 'decision:DEC-1', title: '결정 하나', at: '2026-12-18T02:00:00.000Z', status: 'decided', decisionId: 'DEC-1' },
    { id: 'task:TASK-001', title: '현재 작업', at: '2026-12-18T01:00:00.000Z', status: 'in-progress', taskId: 'TASK-001', decisionId: 'DEC-2' },
    { id: 'task:TASK-002', title: '검수된 작업', at: '2026-12-18T00:30:00.000Z', status: 'reviewed', taskId: 'TASK-002', decisionId: 'DEC-3' },
    { id: 'task:TASK-003', title: '설치된 작업', at: '2026-12-17T23:00:00.000Z', status: 'released', taskId: 'TASK-003', decisionId: 'DEC-4', releaseVersion: '1.3.1' },
    { id: 'task:TASK-004', title: '버전 없는 released', at: '2026-12-17T22:00:00.000Z', status: 'released', taskId: 'TASK-004' },
  ],
  ...over,
});

describe('TASK-194-R1 REQ-3 타임라인 필터', () => {
  it('기본은 검수 완료(reviewed)·설치판 반영(released)만 보여 준다(검수 완료 중심)', () => {
    const visible = filterTimelineEntries(baseData().timeline);
    expect(visible.map((e) => e.id)).toEqual(['task:TASK-002', 'task:TASK-003', 'task:TASK-004']);
    expect(visible.some((e) => e.status === 'decided' || e.status === 'in-progress')).toBe(false);
  });

  it('필터로 결정(decided)·진행 중(in-progress)을 포함할 수 있다', () => {
    const entries = baseData().timeline;
    expect(filterTimelineEntries(entries, { includeDecided: true }).map((e) => e.status)).toContain('decided');
    expect(filterTimelineEntries(entries, { includeDecided: true }).some((e) => e.status === 'in-progress')).toBe(false);
    expect(filterTimelineEntries(entries, { includeInProgress: true }).map((e) => e.id)).toContain('task:TASK-001');
    expect(filterTimelineEntries(entries, { includeDecided: true, includeInProgress: true })).toHaveLength(5);
  });

  it('누락(undefined/null)은 빈 배열로 안전 처리하고 입력 배열을 바꾸지 않는다', () => {
    expect(filterTimelineEntries(undefined)).toEqual([]);
    expect(filterTimelineEntries(null)).toEqual([]);
    const entries = [...baseData().timeline!];
    const snapshot = JSON.stringify(entries);
    filterTimelineEntries(entries, { includeDecided: true, includeInProgress: true });
    expect(JSON.stringify(entries)).toBe(snapshot);
  });

  it('검수 완료와 설치판 반영을 구분한다 — releaseVersion이 있을 때만 `설치판 반영 · v<버전>`', () => {
    expect(timelineStatusText({ status: 'reviewed' })).toBe('검수 완료');
    expect(timelineStatusText({ status: 'released', releaseVersion: '1.3.1' })).toBe('설치판 반영 · v1.3.1');
    // 버전 증거가 없는 released는 검수 완료로 낮춰 표시(버전을 지어내지 않는다).
    expect(timelineStatusText({ status: 'released' })).toBe('검수 완료');
    expect(timelineStatusText({ status: 'released', releaseVersion: '  ' })).toBe('검수 완료');
    expect(timelineStatusText({ status: 'decided' })).toBe('결정');
    expect(timelineStatusText({ status: 'in-progress' })).toBe('진행 중');
  });

  it('DEMO_WORK_TREE에는 공유 형식 timeline 예시가 있고 released 항목에는 releaseVersion이 있다', () => {
    expect(Array.isArray(DEMO_WORK_TREE.timeline)).toBe(true);
    expect(DEMO_WORK_TREE.timeline!.some((e) => e.status === 'reviewed')).toBe(true);
    expect(DEMO_WORK_TREE.timeline!.some((e) => e.status === 'decided' && e.decisionId !== undefined)).toBe(true);
    const released = DEMO_WORK_TREE.timeline!.find((e) => e.status === 'released');
    expect(released?.releaseVersion).toBeTruthy();
  });
});

describe('TASK-194-R1 REQ-3 접힌 항목 검색', () => {
  it('기본 접힘인 완료(done) 노드도 검색으로 찾고 folded=true로 표시한다', () => {
    const results = searchWorkTreeNodes(baseData().nodes, '접힌 완료');
    expect(results).toHaveLength(1);
    expect(results[0]!.node.id).toBe('TASK-002');
    expect(results[0]!.folded).toBe(true);
    // 살아 있는 노드는 folded=false.
    const live = searchWorkTreeNodes(baseData().nodes, 'TASK-001');
    expect(live[0]!.folded).toBe(false);
  });

  it('ID·제목·담당 AI에서 대소문자 무시 부분 일치, 빈 검색어는 빈 배열', () => {
    expect(searchWorkTreeNodes(baseData().nodes, 'task-002').map((r) => r.node.id)).toEqual(['TASK-002']);
    expect(searchWorkTreeNodes(baseData().nodes, 'deepseek').map((r) => r.node.id)).toEqual(['TASK-001']);
    expect(searchWorkTreeNodes(baseData().nodes, '   ')).toEqual([]);
    expect(searchWorkTreeNodes(baseData().nodes, '없는검색어')).toEqual([]);
  });
});

describe('TASK-194-R1 REQ-3 WorkTreeView SSR — 타임라인 탭·검색·기본 접힘 유지', () => {
  it('메인 작업 트리 응답을 렌더러에 전달하면 검수·설치판·과거 결정이 표시된다', async () => {
    const project = await mkdtemp(join(tmpdir(), 'aistro-timeline-integration-'));
    try {
      const plan = join(project, '_ai_hub', '00_plan');
      await mkdir(plan, { recursive: true });
      await writeFile(join(plan, 'STATUS.md'), [
        '| 작업 ID | 담당 AI | 제목 | 상태 | 지시서 경로 | 보고서 경로 |',
        '| --- | --- | --- | --- | --- | --- |',
        '| TASK-801 | claude | 설치 확인 작업 | 검수완료 | — | — |',
        '| TASK-802 | claude | 검수만 완료한 작업 | 검수완료 | — | — |',
      ].join('\n'));
      await writeFile(join(plan, 'DECISION_ARCHIVE.md'), '| DEC-801 | TASK-801 AI-Stro-Setup-1.3.1.exe 패키징 완료 | 기록 | 근거 |');
      const initialData = await buildWorkTree(project);
      const html = render({ initialData, demo: false, initialViewMode: 'timeline', initialTimelineFilter: { includeDecided: true } });
      expect(html).toContain('설치판 반영 · v1.3.1');
      expect(html).toContain('설치판 반영 전');
      expect(html).toContain('TASK-801 AI-Stro-Setup-1.3.1.exe 패키징 완료');
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
  it('보기 전환에 타임라인 탭이 있고, 기본 트리 화면에서는 접힌 완료 노드가 여전히 렌더되지 않는다', () => {
    const html = render();
    expect(html).toContain('타임라인</button>');
    expect(html).toContain('aria-label="보기 전환"');
    // 기본 접힘 유지: DEMO의 완료 노드(TASK-160)는 트리 기본 화면에 렌더되지 않는다.
    expect(html).not.toContain('data-node-id="TASK-160"');
    expect(html).toContain('완료·취소 3건 펼치기');
  });

  it('검색 입력이 있고, 검색어가 있으면 접힌 완료 기록 포함 결과 영역이 보인다', () => {
    const plain = render();
    expect(plain).toContain('wt-search-input');
    expect(plain).toContain('접힌 완료 기록 포함');
    expect(plain).not.toContain('class="wt-search-results"');
    const searched = render({ initialSearchQuery: 'AI 잔여 한도' });
    expect(searched).toContain('class="wt-search-results"');
    expect(searched).toContain('접힌 기록');
    expect(searched).toContain('TASK-160');
    expect(searched).toContain('검색 지우기');
    // 결과에서 접힌 노드를 클릭하면 트리로 돌아가 접힘을 펼친다.
    const view = src('components/worktree/WorkTreeView.tsx');
    expect(view).toContain('setExpandedTopics((prev) => new Set(prev).add(target.topicId))');
    expect(view).toContain("setViewMode('tree');");
    expect(view).toContain('jumpToNode(node.id)');
  });

  it('타임라인 탭 기본: 검수 완료·설치판 반영 항목만 표시하고 결정·진행 중은 숨긴다(필터 버튼 제공)', () => {
    const html = render({ initialViewMode: 'timeline' });
    expect(html).toContain('aria-label="작업 타임라인"');
    expect(html).toContain('검수 완료 중심');
    expect(html).toContain('TASK-194');
    expect(html).toContain('TASK-187');
    expect(html).toContain('설치판 반영 · v1.3.1');
    expect(html).toContain('검수 완료');
    // 기본 숨김: 결정·진행 중 항목.
    expect(html).not.toContain('Q-156~164 최적화·타임라인 확정');
    expect(html).not.toContain('작업 트리 아카이브 병합 읽기 + 개편 카드 busyCount');
    // 필터 버튼 2종.
    expect(html).toContain('결정 기록 포함');
    expect(html).toContain('진행 중 포함');
    expect(html).toContain('DEC-271');
  });

  it('타임라인 필터로 결정·진행 중을 포함하면 해당 항목과 연결 링크(작업·결정 기록)가 보인다', () => {
    const withAll = render({ initialViewMode: 'timeline', initialTimelineFilter: { includeDecided: true, includeInProgress: true } });
    expect(withAll).toContain('Q-156~164 최적화·타임라인 확정');
    expect(withAll).toContain('작업 트리 아카이브 병합 읽기 + 개편 카드 busyCount');
    expect(withAll).toContain('결정 기록 보기');
    expect(withAll).toContain('작업 보기');
    expect(withAll).toContain('지시서 보기');
    // 콜백이 없으면 결정 기록·지시서 링크는 비활성.
    expect(withAll).toMatch(/<button[^>]*disabled=""[^>]*>결정 기록 보기<\/button>/);
  });

  it('timeline이 누락된 응답은 빈 상태 문구를 보여 준다(크래시 없음)', () => {
    const withoutTimeline = baseData({ timeline: undefined });
    const html = render({ initialData: withoutTimeline, initialViewMode: 'timeline' });
    expect(html).toContain('아직 타임라인 기록이 없습니다.');
    // 누락이어도 트리 화면은 기존처럼 동작한다.
    expect(render({ initialData: withoutTimeline })).toContain('TASK-001');
  });

  it('타임라인 필터 결과가 0건이면 필터 안내 문구를 보여 준다', () => {
    const onlyDecided = baseData({ timeline: [baseData().timeline![0]!] });
    const html = render({ initialData: onlyDecided, initialViewMode: 'timeline' });
    expect(html).toContain('표시할 타임라인 항목이 없습니다.');
  });

  it('타임라인에서 연결된 작업이 없는 항목도 크래시 없이 렌더되고, 작업 링크는 노드가 있으면 표시된다', () => {
    const html = render({ initialViewMode: 'timeline', initialTimelineFilter: { includeDecided: true, includeInProgress: true } });
    // TASK-194는 DEMO_WORK_TREE.nodes에 없다 → '작업 보기' 대신 '지시서 보기'도 없다(연결 노드 없음).
    const item = html.slice(html.indexOf('TASK-194'), html.indexOf('TASK-193'));
    expect(item).not.toContain('작업 보기');
  });

  it('DEC-33: work-tree.css 추가분에 HEX 0건, WorkTreeView.tsx에 인라인 style 0건', () => {
    const css = stripComments(src('styles/work-tree.css'));
    expect(css).not.toMatch(HEX);
    for (const cls of ['.wt-timeline', '.wt-timeline-item', '.wt-search-input', '.wt-search-results', '.wt-badge-folded']) {
      expect(css).toContain(cls);
    }
    expect(src('components/worktree/WorkTreeView.tsx')).not.toMatch(/\sstyle=\{/);
  });
});

describe('TASK-194-R1 REQ-4 Studio busyCount 연결', () => {
  it('Studio는 활성 작업 중(작업 상태가 확인된) 세션 수를 RoleProposalCard busyCount로 넘긴다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('busyCount={busyCount}');
    expect(studio).toContain('const busyCount = data.sessions.filter((s) => {');
    expect(studio).toContain('return state !== undefined && isWorking(state);');
    // busyCount는 인스펙터 RoleProposalCard와 중앙 팝업 RoleProposalModal과 자리비움 화면보호기까지 3곳에 전달한다.
    expect((studio.match(/busyCount=\{busyCount\}/g) ?? []).length).toBe(3);
  });

  it('busyCount 세기: 상태가 없는(undefined) 세션·IDLE·EXITED는 세지 않고 BUSY·AWAITING_USER_TUI만 센다', () => {
    // isWorking 규칙(office.ts) 그대로: BUSY·AWAITING_USER_TUI만 작업 중.
    const office = src('logic/office.ts');
    expect(office).toContain("export function isWorking(state: SessionState | null | undefined): boolean {");
    expect(office).toContain("return state === 'BUSY' || state === 'AWAITING_USER_TUI';");
  });
});
