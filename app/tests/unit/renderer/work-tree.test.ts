/**
 * TASK-163(DEC-148 · DEC-232) · TASK-172(DEC-254 · Q-138:1 · Q-139:1): 🌳 작업 트리(트리그래프) —
 * 순수 로직(정렬 3종 · 필터 · waitingOn/dependents · isClosedStatus 취소/대체 접힘 · partitionWorkTreeGroups 종료 대주제 분리 ·
 * assignDagColumns 가로 DAG 단계 열 배정/순환 방어 · 의존성 edge · 상태 메타), WorkTreeView 풀와이드 v3 SSR(가로 단계 DAG ·
 * 종료 대주제 기본 아코디언 접힘 · 플로팅 상세 팝업 role=dialog · 호버 미니 요약 바 · 고정 우측 패널 없음),
 * OrgSidebar 버튼 위치, Studio 풀와이드(full-wide) 연결, DEC-33(HEX 0건 · JSX 인라인 style 0건).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkTreeNodePayload, WorkTreeResponse, WorkTreeTopicPayload } from '../../../contracts/ipc-channels';
import { WorkTreeView, isPopoverCloseKey } from '../../../src/renderer/components/worktree/WorkTreeView';
import { OrgSidebar } from '../../../src/renderer/components/shell/OrgSidebar';
import {
  DEMO_WORK_TREE,
  assignDagColumns,
  buildDependencyEdges,
  decorateWorkTreeNodes,
  flattenWorkTreeGroups,
  formatWorkTreeTime,
  groupTopicsWithNodes,
  isClosedStatus,
  partitionWorkTreeGroups,
  workTreeStatusMeta,
  WORK_TREE_ZOOM_STEPS,
  accumulatePinchZoom,
  clampWorkTreeZoom,
  normalizeWorkTreeViewPrefs,
  stepWorkTreeZoom,
  touchPinchDistance,
  type WorkTreeSort,
} from '../../../src/renderer/logic/work-tree';

const noop = () => undefined;
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

function topic(id: string, title: string, updatedAt: string | null = '2026-12-17T10:00:00.000Z'): WorkTreeTopicPayload {
  return { id, title, total: 0, done: 0, active: 0, updatedAt };
}

function node(partial: Partial<WorkTreeNodePayload> & Pick<WorkTreeNodePayload, 'id' | 'topicId' | 'status'>): WorkTreeNodePayload {
  return {
    topicTitle: partial.topicId,
    title: partial.id,
    ai: 'claude',
    rawStatus: partial.status,
    dependsOn: [],
    priority: '보통',
    taskPath: `_ai_hub/claude/tasks/${partial.id}.md`,
    reportPath: null,
    isDraft: false,
    holdReason: null,
    updatedAt: '2026-12-17T10:00:00.000Z',
    ...partial,
  };
}

describe('REQ-2 work-tree 순수 로직 — 정렬·필터·취소/대체 접힘', () => {
  const topics = [topic('t1', '대주제 1', '2026-12-17T12:00:00.000Z'), topic('t2', '대주제 2', '2026-12-17T11:00:00.000Z')];
  const nodes = [
    node({ id: 'T1', topicId: 't1', status: 'running', title: '진행', updatedAt: '2026-12-17T09:00:00.000Z', dependsOn: ['D1'] }),
    node({ id: 'D1', topicId: 't1', status: 'done', title: '완료', updatedAt: '2026-12-17T08:00:00.000Z' }),
    node({ id: 'B1', topicId: 't1', status: 'needs-revision', title: '보완', updatedAt: '2026-12-17T10:00:00.000Z' }),
    node({ id: 'P1', topicId: 't2', status: 'planned', title: '예정', updatedAt: '2026-12-17T11:00:00.000Z', dependsOn: ['T1'] }),
    node({ id: 'H1', topicId: 't2', status: 'hold', title: '보류', updatedAt: '2026-12-17T11:30:00.000Z', holdReason: '사용자 결정 대기' }),
  ];

  it('기본(최근 활동순): 대주제를 updatedAt 내림차순으로, 완료는 foldedDone으로 접고 예정·보류는 표시한다', () => {
    const groups = groupTopicsWithNodes(topics, nodes);
    expect(groups.map((g) => g.topic.id)).toEqual(['t1', 't2']);
    const t1 = groups[0]!;
    expect(t1.nodes.map((n) => n.id)).toEqual(['B1', 'T1']);
    expect(t1.foldedDone.map((n) => n.id)).toEqual(['D1']);
    expect(t1.foldedDeferred).toEqual([]);
    // TASK-172: 예정·보류는 더 이상 기본 접힘이 아니다(가로 DAG에 표시).
    const t2 = groups[1]!;
    expect(t2.nodes.map((n) => n.id)).toEqual(['H1', 'P1']);
    expect(t2.foldedDeferred).toEqual([]);
  });

  it('TASK-172: cancelled·superseded도 foldDone 기본 접힘으로 foldedDone에 들어간다', () => {
    const withClosed = [
      ...nodes,
      node({ id: 'C1', topicId: 't1', status: 'cancelled', title: '취소', updatedAt: '2026-12-17T10:30:00.000Z' }),
      node({ id: 'S1', topicId: 't1', status: 'superseded', title: '대체', updatedAt: '2026-12-17T10:20:00.000Z' }),
    ];
    const groups = groupTopicsWithNodes(topics, withClosed);
    const t1 = groups.find((g) => g.topic.id === 't1')!;
    expect(t1.nodes.map((n) => n.id).sort()).toEqual(['B1', 'T1']);
    expect(t1.foldedDone.map((n) => n.id).sort()).toEqual(['C1', 'D1', 'S1']);
    expect(t1.cancelledCount).toBe(2);
    // expandAll이면 취소·대체도 펼쳐진다.
    const expanded = groupTopicsWithNodes(topics, withClosed, { expandAll: true }).find((g) => g.topic.id === 't1')!;
    expect(expanded.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['C1', 'S1', 'D1']));
    expect(expanded.foldedDone).toEqual([]);
  });

  it('TASK-172 isClosedStatus: done·cancelled·superseded만 닫힌 상태다', () => {
    for (const s of ['done', 'cancelled', 'superseded'] as const) expect(isClosedStatus(s)).toBe(true);
    for (const s of ['running', 'issued', 'reported', 'needs-revision', 'planned', 'hold'] as const) expect(isClosedStatus(s)).toBe(false);
  });

  it('TASK-172: 취소 전용 대주제는 total 0 · pct 100 · allDone true이고 archivedGroups로 분리된다', () => {
    const cancelOnly = [
      node({ id: 'X1', topicId: 'tc', status: 'cancelled' }),
      node({ id: 'X2', topicId: 'tc', status: 'superseded' }),
    ];
    const groups = groupTopicsWithNodes([...topics, topic('tc', '취소 전용')], [...nodes, ...cancelOnly]);
    const tc = groups.find((g) => g.topic.id === 'tc')!;
    expect(tc).toMatchObject({ total: 0, done: 0, pct: 100, allDone: true, cancelledCount: 2 });
    expect(tc.nodes).toEqual([]);
    expect(tc.foldedDone.map((n) => n.id).sort()).toEqual(['X1', 'X2']);
    const part = partitionWorkTreeGroups(groups);
    expect(part.activeGroups.map((g) => g.topic.id)).toEqual(['t1', 't2']);
    expect(part.archivedGroups.map((g) => g.topic.id)).toEqual(['tc']);
  });

  it('TASK-172: 취소가 섞여도 total·pct는 유효 작업 기준으로 계산한다', () => {
    const mixed = [
      node({ id: 'A', topicId: 't1', status: 'done' }),
      node({ id: 'B', topicId: 't1', status: 'running' }),
      node({ id: 'C', topicId: 't1', status: 'cancelled' }),
    ];
    const t1 = groupTopicsWithNodes([topics[0]!], mixed).find((g) => g.topic.id === 't1')!;
    // 유효 2건 중 완료 1건 = 50% (취소 1건 제외)
    expect(t1).toMatchObject({ total: 2, done: 1, pct: 50, cancelledCount: 1, allDone: false });
  });

  it('TASK-172 partitionWorkTreeGroups: 살아 있는 작업이 있는 대주제는 active, 없으면 archived', () => {
    const data = [
      ...nodes,
      node({ id: 'DONE1', topicId: 't3', status: 'done' }),
      node({ id: 'CANC1', topicId: 't4', status: 'cancelled' }),
    ];
    const groups = groupTopicsWithNodes([...topics, topic('t3', '완료 대주제'), topic('t4', '취소 대주제')], data);
    const part = partitionWorkTreeGroups(groups);
    expect(part.activeGroups.map((g) => g.topic.id).sort()).toEqual(['t1', 't2']);
    expect(part.archivedGroups.map((g) => g.topic.id).sort()).toEqual(['t3', 't4']);
  });

  it('foldDone=false면 완료·취소 노드가 nodes에 남는다(expandAll)', () => {
    const groups = groupTopicsWithNodes(topics, nodes, { foldDone: false, expandAll: true });
    const t1 = groups[0]!;
    expect(t1.nodes.map((n) => n.id).sort()).toEqual(['B1', 'D1', 'T1']);
    expect(t1.foldedDone).toEqual([]);
  });

  it('hideHold=true면 보류 노드가 사라지고 보류만 있던 대주제는 그룹에서 제외된다', () => {
    const groups = groupTopicsWithNodes(topics, nodes, { hideHold: true });
    expect(groups.map((g) => g.topic.id)).toEqual(['t1', 't2']);
    expect(groups.some((g) => [...g.nodes, ...g.foldedDone].some((n) => n.id === 'H1'))).toBe(false);
    const t2 = groups.find((g) => g.topic.id === 't2')!;
    expect(t2.nodes.map((n) => n.id)).toEqual(['P1']);
    const withOnlyHold = [...topics, topic('t3', '보류만')];
    const groups2 = groupTopicsWithNodes(withOnlyHold, [...nodes, node({ id: 'H2', topicId: 't3', status: 'hold' })], { hideHold: true });
    expect(groups2.map((g) => g.topic.id)).toEqual(['t1', 't2']);
  });

  it('expandAll=true면 완료 접기·취소 접힘을 모두 무시하고 전부 펼친다', () => {
    const groups = groupTopicsWithNodes(topics, nodes, { expandAll: true });
    const t1 = groups.find((g) => g.topic.id === 't1')!;
    const t2 = groups.find((g) => g.topic.id === 't2')!;
    expect(t1.nodes.map((n) => n.id).sort()).toEqual(['B1', 'D1', 'T1']);
    expect(t1.foldedDone).toEqual([]);
    expect(t2.nodes.map((n) => n.id).sort()).toEqual(['H1', 'P1']);
  });

  it('정렬 active-first: 보완필요 → 진행 → 선행 대기 → 보고 → 나머지 순', () => {
    const groups = groupTopicsWithNodes(topics, nodes, { sort: 'active-first', expandAll: true });
    const t1 = groups.find((g) => g.topic.id === 't1')!;
    expect(t1.nodes.map((n) => n.id).slice(0, 2)).toEqual(['B1', 'T1']);
    const t2 = groups.find((g) => g.topic.id === 't2')!;
    const planned = t2.nodes.find((n) => n.id === 'P1')!;
    expect(planned.waitingOn).toEqual(['T1']);
  });

  it('정렬 by-ai: 대주제를 소속 노드의 AI 순서(claude→…)로 묶는다', () => {
    const aiNodes = [
      node({ id: 'A-codex', topicId: 't1', status: 'running', ai: 'codex' }),
      node({ id: 'A-claude', topicId: 't2', status: 'running', ai: 'claude' }),
    ];
    const groups = groupTopicsWithNodes([topics[0]!, topics[1]!], aiNodes, { sort: 'by-ai', expandAll: true });
    expect(groups.map((g) => g.topic.id)).toEqual(['t2', 't1']);
  });

  it('waitingOn: dependsOn 중 닫힌 상태가 아닌 선행만 모은다(완료·취소 선행은 제외)', () => {
    const groups = groupTopicsWithNodes(topics, nodes, { expandAll: true });
    const t1 = groups.find((g) => g.topic.id === 't1')!;
    const running = t1.nodes.find((n) => n.id === 'T1')!;
    expect(running.waitingOn).toEqual([]); // D1은 완료
    const t2 = groups.find((g) => g.topic.id === 't2')!;
    const planned = t2.nodes.find((n) => n.id === 'P1')!;
    expect(planned.waitingOn).toEqual(['T1']);
  });

  it('TASK-172: 취소된 선행은 waitingOn에서 제외된다', () => {
    const decorated = decorateWorkTreeNodes([
      node({ id: 'A', topicId: 't1', status: 'cancelled' }),
      node({ id: 'B', topicId: 't1', status: 'running', dependsOn: ['A'] }),
    ]);
    expect(decorated.find((n) => n.id === 'B')!.waitingOn).toEqual([]);
  });

  it('dependents: 이 작업을 선행으로 삼는 후행 작업 역인덱스를 계산한다', () => {
    const groups = groupTopicsWithNodes(topics, nodes, { expandAll: true });
    const all = groups.flatMap((g) => g.nodes);
    expect(all.find((n) => n.id === 'T1')!.dependents).toEqual(['P1']);
    expect(all.find((n) => n.id === 'D1')!.dependents).toEqual(['T1']);
    expect(all.find((n) => n.id === 'P1')!.dependents).toEqual([]);
  });

  it('그룹의 진행률·완료 수·allDone·deferredCount를 계산한다', () => {
    const groups = groupTopicsWithNodes(topics, nodes, { expandAll: true });
    const t1 = groups.find((g) => g.topic.id === 't1')!;
    expect(t1).toMatchObject({ total: 3, done: 1, pct: 33, allDone: false, deferredCount: 0 });
    expect(t1.topic.total).toBe(3);
    expect(t1.topic.done).toBe(1);
    const allDone = groupTopicsWithNodes([topic('t9', '전부 완료')], [node({ id: 'X', topicId: 't9', status: 'done' })]);
    expect(allDone[0]).toMatchObject({ total: 1, done: 1, pct: 100, allDone: true });
    expect(allDone[0]!.foldedDone.map((n) => n.id)).toEqual(['X']);
  });

  it('존재하지 않는 topicId의 노드는 그룹에 들어가지 않는다(안전)', () => {
    const groups = groupTopicsWithNodes(topics, [node({ id: 'ORPHAN', topicId: 't-unknown', status: 'running' })]);
    expect(groups.every((g) => g.total === 0)).toBe(true);
  });
});

describe('REQ-2 assignDagColumns — 가로 DAG 단계 열 배정 · 순환 방어', () => {
  const visible = (items: readonly WorkTreeNodePayload[]) => decorateWorkTreeNodes(items);

  it('3단계 체인(A→B→C)을 열 0·1·2로 배정하고 병렬 노드는 같은 열에 둔다', () => {
    const cols = assignDagColumns(visible([
      node({ id: 'A', topicId: 't1', status: 'done' }),
      node({ id: 'A2', topicId: 't1', status: 'running' }),
      node({ id: 'B', topicId: 't1', status: 'running', dependsOn: ['A'] }),
      node({ id: 'C', topicId: 't1', status: 'planned', dependsOn: ['B'] }),
    ]));
    expect(cols.map((c) => c.col)).toEqual([0, 1, 2]);
    expect(cols[0]!.nodes.map((n) => n.id).sort()).toEqual(['A', 'A2']);
    expect(cols[1]!.nodes.map((n) => n.id)).toEqual(['B']);
    expect(cols[2]!.nodes.map((n) => n.id)).toEqual(['C']);
  });

  it('여러 선행 중 최대 열 + 1을 쓴다(합류 노드)', () => {
    const cols = assignDagColumns(visible([
      node({ id: 'A', topicId: 't1', status: 'done' }),
      node({ id: 'B', topicId: 't1', status: 'running', dependsOn: ['A'] }),
      node({ id: 'C', topicId: 't1', status: 'running', dependsOn: ['A', 'B'] }),
    ]));
    expect(cols.find((c) => c.nodes.some((n) => n.id === 'C'))!.col).toBe(2);
  });

  it('visible 집합 밖의 선행 ID는 무시한다(접힌 선행은 열 계산에서 제외)', () => {
    const cols = assignDagColumns(visible([
      node({ id: 'B', topicId: 't1', status: 'running', dependsOn: ['HIDDEN'] }),
    ]));
    expect(cols).toHaveLength(1);
    expect(cols[0]!.col).toBe(0);
  });

  it('순환 의존성(A→B→A)에서도 무한 재귀 없이 반환한다', () => {
    const cols = assignDagColumns(visible([
      node({ id: 'A', topicId: 't1', status: 'running', dependsOn: ['B'] }),
      node({ id: 'B', topicId: 't1', status: 'running', dependsOn: ['A'] }),
    ]));
    const assigned = cols.flatMap((c) => c.nodes.map((n) => n.id)).sort();
    expect(assigned).toEqual(['A', 'B']);
    expect(cols.map((c) => c.col)).toEqual([0, 1]);
  });

  it('자기 참조·빈 목록·빈 열을 안전하게 처리하고 0부터 오름차순으로 압축한다', () => {
    expect(assignDagColumns([])).toEqual([]);
    const self = assignDagColumns(visible([node({ id: 'S', topicId: 't1', status: 'running', dependsOn: ['S'] })]));
    expect(self).toEqual([{ col: 0, nodes: expect.arrayContaining([expect.objectContaining({ id: 'S' })]) }]);
  });
});

describe('REQ-1 buildDependencyEdges — intra 실선 vs cross 점선 · 미존재 방어', () => {
  const edges = buildDependencyEdges([
    node({ id: 'A', topicId: 't1', status: 'done' }),
    node({ id: 'B', topicId: 't1', status: 'running', dependsOn: ['A'] }),
    node({ id: 'C', topicId: 't2', status: 'planned', dependsOn: ['B', 'MISSING', 'C'] }),
  ]);

  it('같은 대주제 의존성은 intra, 다른 대주제 의존성은 cross이며 선행 ID label을 담는다', () => {
    expect(edges.map((e) => e.id)).toEqual(['A->B', 'B->C']);
    expect(edges.find((e) => e.id === 'A->B')).toMatchObject({ from: 'A', to: 'B', kind: 'intra', label: 'A' });
    expect(edges.find((e) => e.id === 'B->C')).toMatchObject({ from: 'B', to: 'C', kind: 'cross', label: 'B' });
  });

  it('존재하지 않는 선행 ID·자기 참조는 무시하고 크래시하지 않는다', () => {
    expect(edges.some((e) => e.to === 'C' && e.from === 'MISSING')).toBe(false);
    expect(edges.some((e) => e.from === 'C' && e.to === 'C')).toBe(false);
    expect(() => buildDependencyEdges([])).not.toThrow();
    expect(buildDependencyEdges([node({ id: 'Z', topicId: 't1', status: 'running', dependsOn: ['NOPE'] })])).toEqual([]);
  });

  it('가운데 노드가 있고 양쪽 모두 존재하는 경우에만 edge를 만든다', () => {
    expect(edges).toHaveLength(2);
  });
});

describe('REQ-1 workTreeStatusMeta · DEMO_WORK_TREE', () => {
  it('9개 상태 모두 한국어 라벨과 톤 클래스를 돌려준다', () => {
    expect(workTreeStatusMeta('running')).toEqual({ label: '진행 중', tone: 'run' });
    expect(workTreeStatusMeta('issued')).toEqual({ label: '발행됨', tone: 'plan' });
    expect(workTreeStatusMeta('reported')).toEqual({ label: '보고수신', tone: 'run' });
    expect(workTreeStatusMeta('needs-revision')).toEqual({ label: '보완필요', tone: 'bad' });
    expect(workTreeStatusMeta('done')).toEqual({ label: '검수완료', tone: 'done' });
    expect(workTreeStatusMeta('planned')).toEqual({ label: '예정', tone: 'plan' });
    expect(workTreeStatusMeta('hold')).toEqual({ label: '보류', tone: 'hold' });
    expect(workTreeStatusMeta('cancelled')).toEqual({ label: '취소됨', tone: 'muted' });
    expect(workTreeStatusMeta('superseded')).toEqual({ label: '대체됨', tone: 'muted' });
  });

  it('DEMO_WORK_TREE는 대주제·작업·intra/cross 의존 관계를 모두 갖추고 종료 대주제가 archived로 분리된다', () => {
    expect(DEMO_WORK_TREE.ok).toBe(true);
    expect(DEMO_WORK_TREE.topics.length).toBeGreaterThanOrEqual(3);
    expect(DEMO_WORK_TREE.nodes.some((n) => n.status === 'running')).toBe(true);
    expect(DEMO_WORK_TREE.nodes.some((n) => n.status === 'hold' && n.holdReason !== null)).toBe(true);
    expect(DEMO_WORK_TREE.nodes.some((n) => n.status === 'planned')).toBe(true);
    const edges = buildDependencyEdges(DEMO_WORK_TREE.nodes);
    expect(edges.some((e) => e.kind === 'intra')).toBe(true);
    expect(edges.some((e) => e.kind === 'cross')).toBe(true);
    const groups = groupTopicsWithNodes(DEMO_WORK_TREE.topics, DEMO_WORK_TREE.nodes);
    const waiting = groups.flatMap((g) => [...g.nodes, ...g.foldedDone]).filter((n) => n.waitingOn.length > 0);
    expect(waiting.length).toBeGreaterThan(0);
    expect(flattenWorkTreeGroups(groups).length).toBe(DEMO_WORK_TREE.nodes.length);
    const part = partitionWorkTreeGroups(groups);
    // t-away(자리비움 모드, 3건 모두 완료)는 archivedGroups로 분리된다.
    expect(part.archivedGroups.map((g) => g.topic.id)).toContain('t-away');
    expect(formatWorkTreeTime(null)).toBe('—');
    expect(formatWorkTreeTime('bad')).toBe('—');
  });
});

describe('REQ-3 WorkTreeView 풀와이드 v3 SSR', () => {
  const render = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(WorkTreeView, { projectId: 'p1', demo: true, ...over }));

  it('기본 트리 뷰: 툴바(트리/목록·정렬 3칩·필터 3칩·새로고침)와 범례, `완료·취소 접기` 라벨을 렌더한다', () => {
    const html = render();
    expect(html).toContain('aria-label="작업 트리"');
    expect(html).toContain('트리</button>');
    expect(html).toContain('목록</button>');
    for (const label of ['최근 활동순', '막힘·진행 먼저', '담당 AI별']) expect(html).toContain(label);
    for (const label of ['완료·취소 접기', '보류 숨기기', '전체 펼치기']) expect(html).toContain(label);
    expect(html).not.toContain('>완료 접기<');
    expect(html).toContain('↻ 새로고침');
    expect(html).toContain('title="작업 트리 최신 상태로 새로고침"');
    expect(html).toContain('상태 범례');
    expect(html).toContain('진행 중');
    expect(html).toContain('검수완료');
    expect(html).toContain('같은 대주제 선행→후행');
    expect(html).toContain('다른 대주제 연결');
  });

  it('고정 우측 상세 패널(.wt-detail)이 없다 — 풀와이드 단일 캔버스', () => {
    const html = render({ initialSelectedId: 'TASK-163' });
    expect(html).not.toContain('class="wt-detail"');
    expect(html).not.toContain('aria-label="선택한 노드 상세"');
    expect(html).toContain('class="wt-tree wt-zoom-100 wt-density-x-normal wt-density-y-normal"');
    // 트리·목록 어느 상태에서도 .wt-detail은 없다.
    expect(src('components/worktree/WorkTreeView.tsx')).not.toContain('className="wt-detail"');
    expect(src('components/worktree/WorkTreeView.tsx')).not.toContain('className="wt-detail ');
  });

  it('가로 단계 DAG 밴드: .wt-topic-band · 대주제 앵커 · .wt-dag-cols · 1단계/2단계 열 헤더 · 노드 카드 [data-node-id]', () => {
    const html = render();
    expect(html).toContain('wt-topic-band');
    expect(html).toContain('data-topic-anchor="t-worktree"');
    expect(html).toContain('wt-dag-cols');
    expect(html).toContain('wt-dag-col');
    expect(html).toContain('1단계 · 선행/기반');
    expect(html).toContain('2단계 · 후속');
    expect(html).toContain('data-node-id="TASK-163"');
    expect(html).toContain('wt-node-card');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('wt-edges');
    expect(html).toContain('wt-arrow-base');
  });

  it('접힌 완료·취소 건 토글: `▸ 완료·취소 N건 펼치기` / 펼친 대주제는 `▾ 완료·취소 접기`', () => {
    const html = render();
    // t-ui-finish: 살아 있는 노드 4건 + 완료 3건(TASK-160·158·155)
    expect(html).toContain('완료·취소 3건 펼치기');
    expect(html).toContain('wt-fold');
    // 접힌 완료 노드는 트리 DOM에 렌더되지 않는다.
    expect(html).not.toContain('data-node-id="TASK-160"');
  });

  it('종료 대주제는 하단 .wt-archived-wrap 아코디언에 기본 접힘(`▸ 완료·종료된 이전 대주제 N건`)', () => {
    const html = render();
    expect(html).toContain('wt-archived-wrap');
    expect(html).toContain('완료·종료된 이전 대주제 1건');
    expect(html).toContain('aria-expanded="false"');
    // 기본 접힘이므로 종료 대주제(t-away)의 노드 카드는 렌더되지 않는다.
    expect(html).not.toContain('data-node-id="TASK-159"');
    expect(html).not.toContain('wt-archived-list');
  });

  it('예정·보류 노드는 가로 DAG에 기본 표시되고 `뱃지/선행 대기`가 붙는다', () => {
    const html = render();
    // t-v13: 예정 2 + 보류 1은 살아 있는 작업으로 활성 밴드에 표시된다.
    expect(html).toContain('data-node-id="TASK-170"');
    expect(html).toContain('TASK-170');
    expect(html).toContain('예정');
    expect(html).toContain('보류');
    // TASK-170은 TASK-163을 기다리므로 선행 대기 배지.
    expect(html).toContain('선행 대기');
  });

  it('숨겨진(접힌) 선행은 카드 하단 `← TASK-XXX` 뱃지로 표시한다', () => {
    const html = render();
    // t-worktree의 TASK-163은 TASK-160(완료, 접힘)에 의존한다.
    expect(html).toContain('← TASK-160');
    expect(html).toContain('wt-dep-chip');
  });

  it('클릭 전에는 플로팅 상세 팝업이 닫혀 있고, initialSelectedId(클릭 상태)면 role="dialog" 팝업이 열린다', () => {
    expect(render()).not.toContain('role="dialog"');
    const html = render({ initialSelectedId: 'TASK-163', onOpenHeadChat: noop, onOpenAiChat: noop, onOpenPreview: noop });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-label="선택한 작업 상세"');
    expect(html).toContain('class="wt-popover"');
    expect(html).toContain('TASK-163');
    expect(html).toContain('Head 채팅 열기');
    expect(html).toContain('담당 부서 채팅 열기');
    expect(html).toContain('지시서 프리뷰');
    expect(html).toContain('wt-dep-link');
    expect(html).toContain('_ai_hub/deepseek/tasks/TASK-163.md');
    expect(html).toContain('aria-label="닫기"');
  });

  it('팝업: Esc·바깥 클릭·✕ 닫기 배선이 있고 Esc 판별 함수가 동작한다', () => {
    expect(isPopoverCloseKey('Escape')).toBe(true);
    expect(isPopoverCloseKey('Enter')).toBe(false);
    const source = src('components/worktree/WorkTreeView.tsx');
    expect(source).toContain("document.addEventListener('keydown', onKeyDown)");
    expect(source).toContain("document.addEventListener('click', onDocumentClick)");
    expect(source).toContain('setSelectedId(null)');
    expect(source).toContain('target.closest(\'.wt-popover\')');
    expect(source).toContain('aria-label="닫기"');
  });

  it('호버 시 하단 플로팅 미니 요약 바(.wt-hover-bar)에 ID·제목·상태·담당 AI·선행 N건·클릭 안내를 표시한다', () => {
    expect(render()).not.toContain('class="wt-hover-bar"');
    const html = render({ initialHoverId: 'TASK-163' });
    expect(html).toContain('class="wt-hover-bar"');
    expect(html).toContain('aria-label="호버 요약"');
    expect(html).toContain('TASK-163');
    expect(html).toContain('좌측 메뉴 작업 트리 화면 신설');
    expect(html).toContain('진행 중');
    expect(html).toContain('DeepSeek');
    expect(html).toContain('선행 1건');
    expect(html).toContain('클릭하여 상세 열기');
    const source = src('components/worktree/WorkTreeView.tsx');
    expect(source).toContain('onMouseEnter={() => setHoveredId(node.id)}');
    expect(source).toContain('onMouseLeave={() => setHoveredId((cur) => (cur === node.id ? null : cur))}');
    expect(source).toContain('wt-node-hi');
    expect(source).toContain('wt-node-dim');
    expect(source).toContain('wt-edge-hi');
    expect(source).toContain('wt-edge-dim');
  });

  it('실제 DOM 좌표 측정: getBoundingClientRect·ResizeObserver·window.resize·data-node-id/data-topic-anchor 사용, 가짜 고정 좌표 폐기', () => {
    const source = src('components/worktree/WorkTreeView.tsx');
    expect(source).toContain('getBoundingClientRect');
    expect(source).toContain('ResizeObserver');
    expect(source).toContain("window.addEventListener('resize', measureEdges)");
    expect(source).toContain('useLayoutEffect');
    expect(source).toContain("[data-node-id]");
    expect(source).toContain('[data-topic-anchor]');
    // 가짜 고정 rowHeight 116 좌표 폐기
    expect(source).not.toContain('rowHeight');
    expect(source).not.toContain('TREE_GEOMETRY');
    expect(source).not.toContain('buildTreeRows');
  });

  it('콜백이 없으면 팝업의 채팅·프리뷰 버튼은 비활성이다', () => {
    const html = render({ initialSelectedId: 'TASK-163' });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Head 채팅 열기<\/button>|<button[^>]*disabled=""[^>]*>\s*Head 채팅 열기/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>지시서 프리뷰<\/button>|<button[^>]*disabled=""[^>]*>\s*지시서 프리뷰/);
  });

  it('initialData의 hold 노드 팝업은 보류 이유를 보여 준다', () => {
    const data: WorkTreeResponse = {
      ok: true, updatedAt: '2026-12-17T20:00:00.000Z', error: null,
      topics: [topic('t1', '대주제')],
      nodes: [node({ id: 'TASK-9', topicId: 't1', status: 'hold', title: '보류 노드', holdReason: '사용자 결정 대기 — 대주제 단위 메모' })],
    };
    const html = render({ initialData: data, initialSelectedId: 'TASK-9' });
    expect(html).toContain('보류 이유');
    expect(html).toContain('사용자 결정 대기 — 대주제 단위 메모');
    expect(html).toContain('data-node-id="TASK-9"');
  });

  it('오류·빈 데이터 안전: 빈 응답은 "조건에 맞는 작업이 없습니다."를 보여 준다', () => {
    const html = render({ initialData: { ok: true, updatedAt: '2026-12-17T20:00:00.000Z', error: null, topics: [], nodes: [] } });
    expect(html).toContain('조건에 맞는 작업이 없습니다.');
    expect(html).not.toContain('role="dialog"');
  });

  it('목록 뷰: 표 헤더(ID·제목·대주제·담당 AI·상태·선행 작업)와 hub:work-tree 조회·새로고침 배선', () => {
    const source = src('components/worktree/WorkTreeView.tsx');
    expect(source).toContain('<th>ID</th>');
    expect(source).toContain('<th>제목</th>');
    expect(source).toContain('<th>대주제</th>');
    expect(source).toContain('<th>담당 AI</th>');
    expect(source).toContain('<th>상태</th>');
    expect(source).toContain('<th>선행 작업</th>');
    expect(source).toContain("ipc.invoke('hub:work-tree', { projectId })");
    expect(source).toContain('setViewMode');
    const listHtml = render({ initialViewMode: 'list' });
    expect(listHtml).not.toContain('aria-label="확대율"');
    expect(listHtml).not.toContain('aria-label="가로 밀도"');
    expect(listHtml).not.toContain('aria-label="세로 밀도"');
    expect(listHtml).not.toContain('같은 대주제 선행→후행');
    expect(listHtml).not.toContain('다른 대주제 연결');
  });
});

describe('REQ-3 진입 버튼·Studio 풀와이드 연결', () => {
  it('OrgSidebar: `🏢 오피스 뷰` 바로 아래에 `🌳 작업 트리` 버튼이 있고 활성 시 active 클래스', () => {
    const project = {
      id: 'p1', name: 'DEMO', initials: 'DEM', dirPath: 'C:\\Dev\\DEMO', kitVersion: 'v1.0', orgPreset: 'B',
      plans: { claude: 'max', codex: 'plus', gemini: 'pro' }, roles: [], hasHub: true, hasGit: true, lastOpenedAt: '2026-12-17T00:00:00Z',
    } as const;
    const html = renderToStaticMarkup(createElement(OrgSidebar, {
      project, sessions: [], states: {}, quota: null, activeKey: null, view: 'worktree',
      pendingCount: 0, previewCount: 0, estop: false, dryRun: true, onSession: noop, onView: noop, onApprovals: noop, onPreview: noop, onEstop: noop,
    }));
    expect(html).toContain('🌳 작업 트리');
    expect(html).toContain('nav-item nav-worktree active');
    expect(html.indexOf('🏢 오피스 뷰')).toBeLessThan(html.indexOf('🌳 작업 트리'));
    const officeEnd = html.indexOf('오피스 뷰 (Live)');
    const worktreeAt = html.indexOf('🌳 작업 트리');
    expect(html.slice(officeEnd, worktreeAt)).not.toContain('nav-section');
    expect(html).toContain('AI 잔여 한도');
    expect(html).toContain('자리비움 모드');
    expect(html).toContain('긴급 정지 (E-STOP)');
  });

  it('Studio: worktree 뷰에서 rightPane을 null로 숨기고 main에 full-wide 클래스를 붙인다(다른 뷰는 기존 인스펙터 유지)', () => {
    const sidebar = src('components/shell/OrgSidebar.tsx');
    expect(sidebar).toContain("export type StudioView = 'office' | 'worktree' | 'session' | 'settings' | 'approvals' | 'guide';");
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain("const WorkTreeView = lazy(() => import('../worktree/WorkTreeView')");
    expect(studio).toContain("view === 'worktree' && (");
    expect(studio).toContain('<WorkTreeView');
    expect(studio).toContain('projectId={project.id}');
    expect(studio).toContain('onOpenHeadChat={headSession ? () => selectSession(headSession.key) : undefined}');
    expect(studio).toContain('onOpenPreview={(path) => void openConversationPreview(path)}');
    // REQ-1: preview가 없고 worktree이면 rightPane = null
    expect(studio).toMatch(/\) : view === 'worktree' \? \([\s\S]*?null[\s\S]*?\) : botSession \? \(/);
    // preview가 있으면 worktree여도 PreviewPane이 우선한다(rightPane이 preview 분기로 먼저 온다).
    const previewAt = studio.indexOf('const rightPane = preview ? (');
    const worktreeNullAt = studio.indexOf("view === 'worktree' ? (");
    expect(previewAt).toBeGreaterThan(0);
    expect(worktreeNullAt).toBeGreaterThan(previewAt);
    // main에 full-wide 클래스
    expect(studio).toContain("${rightPane === null ? ' full-wide' : ''}");
    // 다른 뷰: preview===null && view!=='worktree'이면 botSession/BotInspector 또는 Inspector로 기존 인스펙터 렌더.
    expect(studio).toContain(') : botSession ? (');
    expect(studio).toContain('<Inspector');
  });

  it('layout.css: .inset-canvas.full-wide 규칙이 가로 100% 1열 그리드로 만든다', () => {
    const css = stripComments(src('styles/layout.css'));
    expect(css).toContain('.inset-canvas.full-wide { grid-template-columns: minmax(0, 1fr); }');
  });

  it('App.tsx가 work-tree.css를 import한다', () => {
    expect(src('App.tsx')).toContain("import './styles/work-tree.css';");
  });
});

describe('REQ-4 DEC-33: work-tree.css·layout.css HEX 0건 · WorkTreeView/Studio 인라인 style 0건', () => {
  it('work-tree.css에는 HEX 컬러가 없고 풀와이드 v3 클래스가 정의돼 있다', () => {
    const css = stripComments(src('styles/work-tree.css'));
    expect(css).not.toMatch(HEX);
    for (const cls of ['.wt-page', '.wt-toolbar', '.wt-tree', '.wt-edges', '.wt-edge-path', '.wt-edge-hi', '.wt-edge-dim', '.wt-edge-intra', '.wt-edge-cross', '.wt-topic-band', '.wt-dag-cols', '.wt-dag-col', '.wt-node-card', '.wt-node-hi', '.wt-node-dim', '.wt-archived-wrap', '.wt-hover-bar', '.wt-popover', '.wt-toast']) {
      expect(css, cls).toContain(cls);
    }
    expect(css).toMatch(/\.wt-hover-bar\s*\{[^}]*position:\s*fixed;/);
    expect(css).toMatch(/\.wt-popover\s*\{[^}]*position:\s*fixed;/);
    expect(css).not.toContain('.wt-detail ');
    expect(css).not.toContain('.wt-detail{');
  });

  it('layout.css 전체에 HEX 컬러가 없다', () => {
    expect(stripComments(src('styles/layout.css'))).not.toMatch(HEX);
  });

  it('WorkTreeView.tsx·work-tree.ts·Studio.tsx에는 인라인 style={{}}가 없다', () => {
    for (const file of ['components/worktree/WorkTreeView.tsx', 'logic/work-tree.ts', 'components/shell/Studio.tsx']) {
      expect(src(file), file).not.toMatch(/style=\{\{/);
      expect(src(file), file).not.toMatch(/\sstyle=\{/);
    }
  });

  it('WorkTreeView SSR 결과에도 인라인 style·HEX가 없다', () => {
    const html = renderToStaticMarkup(createElement(WorkTreeView, { projectId: 'p1', demo: true, initialSelectedId: 'TASK-163', initialHoverId: 'TASK-163' }));
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(HEX);
  });

  it('정렬 옵션 타입 3종이 모두 존재한다', () => {
    const sorts: readonly WorkTreeSort[] = ['recent', 'active-first', 'by-ai'];
    expect(new Set(sorts).size).toBe(3);
  });

  it('TASK-187 REQ-1: clampWorkTreeZoom·stepWorkTreeZoom 경계(50 미만·150 초과·NaN·10% 스텝)', () => {
    expect(clampWorkTreeZoom(30)).toBe(50);
    expect(clampWorkTreeZoom(200)).toBe(150);
    expect(clampWorkTreeZoom(Number.NaN)).toBe(100);
    expect(clampWorkTreeZoom(Number.POSITIVE_INFINITY)).toBe(100);
    expect(clampWorkTreeZoom(104)).toBe(100);
    expect(clampWorkTreeZoom(106)).toBe(110);
    expect(stepWorkTreeZoom(100, 1)).toBe(110);
    expect(stepWorkTreeZoom(100, -1)).toBe(90);
    expect(stepWorkTreeZoom(50, -1)).toBe(50);
    expect(stepWorkTreeZoom(150, 1)).toBe(150);
    expect(stepWorkTreeZoom(Number.NaN, 1)).toBe(110);
    expect(WORK_TREE_ZOOM_STEPS).toEqual([50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150]);
  });

  it('TASK-187 REQ-1: accumulatePinchZoom — 트랙패드 미세 deltaY 누적, 방향 반전 리셋, 마우스 휠 큰 deltaY', () => {
    // deltaY 0 / 비유한수: 그대로 반환
    expect(accumulatePinchZoom(10, 0)).toEqual({ steps: 0, nextAccum: 10 });
    expect(accumulatePinchZoom(10, Number.NaN)).toEqual({ steps: 0, nextAccum: 10 });
    // 트랙패드 핀치 아웃(위로, deltaY<0): -6 × 5 = -30 → +1 스텝(확대)
    let accum = 0;
    let steps = 0;
    for (let i = 0; i < 5; i += 1) {
      const r = accumulatePinchZoom(accum, -6);
      accum = r.nextAccum;
      steps += r.steps;
    }
    expect(steps).toBe(1);
    expect(accum).toBe(0);
    // 트랙패드 핀치 인(아래로, deltaY>0): +10 × 3 = +30 → -1 스텝(축소)
    expect(accumulatePinchZoom(accumulatePinchZoom(accumulatePinchZoom(0, 10).nextAccum, 10).nextAccum, 10)).toEqual({ steps: -1, nextAccum: 0 });
    // 방향 반전 시 누적 리셋: -20 누적 뒤 +15 → -20 리셋 후 +15(임계치 미만)
    expect(accumulatePinchZoom(-20, 15)).toEqual({ steps: 0, nextAccum: 15 });
    // 마우스 휠 큰 deltaY: -100 → +1(확대), +120 → -1(축소), 1회 이벤트 클램프
    expect(accumulatePinchZoom(0, -100)).toEqual({ steps: 1, nextAccum: 0 });
    expect(accumulatePinchZoom(0, 120)).toEqual({ steps: -1, nextAccum: 0 });
    // 나머지 누적: -40 → +1 스텝 + 잔여 -10
    expect(accumulatePinchZoom(0, -40)).toEqual({ steps: 1, nextAccum: -10 });
  });

  it('TASK-187 REQ-1: touchPinchDistance & normalizeWorkTreeViewPrefs 안전 폴백', () => {
    expect(touchPinchDistance({ clientX: 0, clientY: 0 }, { clientX: 3, clientY: 4 })).toBe(5);
    expect(normalizeWorkTreeViewPrefs(null)).toEqual({ zoom: 100, densityX: 'normal', densityY: 'normal' });
    expect(normalizeWorkTreeViewPrefs('bad')).toEqual({ zoom: 100, densityX: 'normal', densityY: 'normal' });
    expect(normalizeWorkTreeViewPrefs([])).toEqual({ zoom: 100, densityX: 'normal', densityY: 'normal' });
    expect(normalizeWorkTreeViewPrefs({ zoom: 999, densityX: 'wide', densityY: 'bogus' })).toEqual({ zoom: 150, densityX: 'wide', densityY: 'normal' });
    expect(normalizeWorkTreeViewPrefs({ zoom: 'x', densityX: 'compact', densityY: 'compact' })).toEqual({ zoom: 100, densityX: 'compact', densityY: 'compact' });
    expect(normalizeWorkTreeViewPrefs({ zoom: 52, densityX: null, densityY: 'wide' })).toEqual({ zoom: 50, densityX: 'normal', densityY: 'wide' });
  });

  it('TASK-187 REQ-2: WorkTreeView SSR — 배율 컨트롤(− / 100% 초기화 / +), 가로·세로 밀도 칩, 기본 줌·밀도 클래스', () => {
    const html = renderToStaticMarkup(createElement(WorkTreeView, { projectId: 'p1', demo: true }));
    expect(html).toContain('aria-label="작업 트리 축소"');
    expect(html).toContain('aria-label="작업 트리 확대"');
    expect(html).toContain('aria-label="확대율 100%로 초기화"');
    expect(html).toContain('>100%</button>');
    expect(html).toContain('↔ 가로');
    expect(html).toContain('↕ 세로');
    expect(html).toContain('aria-label="가로 밀도"');
    expect(html).toContain('aria-label="세로 밀도"');
    const xGroup = html.slice(html.indexOf('aria-label="가로 밀도"'), html.indexOf('aria-label="세로 밀도"'));
    const yGroup = html.slice(html.indexOf('aria-label="세로 밀도"'));
    expect(xGroup.match(/aria-pressed="true"/g)?.length).toBe(1);
    expect(yGroup.match(/aria-pressed="true"/g)?.length).toBe(1);
    expect(html).toContain('Ctrl+휠 또는 트랙패드 핀치로 확대·축소');
    expect(html).toContain('class="wt-tree wt-zoom-100 wt-density-x-normal wt-density-y-normal"');
  });

  it('TASK-187 REQ-2: wheel 리스너 { passive: false } + ctrlKey + preventDefault, CSS 줌 11단계·밀도 클래스, DEC-33 준수', () => {
    const view = src('components/worktree/WorkTreeView.tsx');
    expect(view).toContain("el.addEventListener('wheel', onWheel, { passive: false })");
    expect(view).toContain('event.ctrlKey');
    expect(view).toContain('event.preventDefault()');
    expect(view).toContain("const scale = zoomPct > 0 ? zoomPct / 100 : 1;");
    expect(src('logic/work-tree.ts')).toContain("WORK_TREE_VIEW_PREFS_STORAGE_KEY = 'aistro.worktree.viewPrefs.v1'");
    expect(view).toContain('WORK_TREE_VIEW_PREFS_STORAGE_KEY');
    expect(view).toContain('wt-zoom-${zoom} wt-density-x-${densityX} wt-density-y-${densityY}');
    expect(view).toContain("el.addEventListener('touchmove', onTouchMove, { passive: false })");
    expect(view).not.toMatch(/\sstyle=\{/);
    const css = stripComments(src('styles/work-tree.css'));
    for (const pct of WORK_TREE_ZOOM_STEPS) {
      const zoomVal = pct === 100 ? '1' : pct === 50 ? '0.5' : pct === 150 ? '1.5' : String(pct / 100);
      const escapedZoom = zoomVal.replace('.', '\\.');
      const zoomPattern = new RegExp('\\.wt-zoom-' + pct + '\\s*\\{[^}]*zoom:\\s*' + escapedZoom + ';');
      expect(css).toMatch(zoomPattern);
    }
    for (const cls of ['wt-density-x-compact', 'wt-density-x-wide', 'wt-density-y-compact', 'wt-density-y-wide']) {
      expect(css).toContain(cls);
    }
    // 밀도 클래스 문자열은 템플릿 리터럴로 조합된다(인라인 style 없음).
    expect(view).toContain('wt-density-x-${densityX}');
    expect(view).toContain('wt-density-y-${densityY}');
    expect(css).toMatch(/\.wt-density-x-compact \.wt-dag-cols\s*\{[^}]*gap:\s*20px;/);
    expect(css).toMatch(/\.wt-density-x-wide \.wt-dag-cols\s*\{[^}]*gap:\s*52px;/);
    expect(css).toMatch(/\.wt-tree\.wt-density-y-compact\s*\{[^}]*gap:\s*10px;/);
    expect(css).toMatch(/\.wt-tree\.wt-density-y-wide\s*\{[^}]*gap:\s*22px;/);
    expect(css).not.toMatch(HEX);
  });

  it('작업 트리 핫픽스 회귀 방지: SVG(z-index:2)가 밴드 배경 위·카드(z-index:3) 아래에 있고, 가로 스크롤은 .wt-main 1곳으로 통일된다', () => {
    const css = stripComments(src('styles/work-tree.css'));
    expect(css).toMatch(/\.wt-main\s*\{[^}]*overflow-x:\s*auto;/);
    expect(css).toMatch(/\.wt-tree\s*\{[^}]*width:\s*max-content;/);
    expect(css).toMatch(/\.wt-edges\s*\{[^}]*z-index:\s*2;/);
    // .wt-topic-band는 z-index로 stacking context를 만들지 않아야 SVG가 밴드 배경 위로 보인다.
    const bandBlock = css.match(/\.wt-topic-band\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(bandBlock).not.toMatch(/z-index\s*:/);
    expect(css).toMatch(/\.wt-node-card\s*\{[^}]*z-index:\s*3;/);
    expect(css).toMatch(/\.wt-topic-card\s*\{[^}]*z-index:\s*3;/);
    // 활성 대주제 .wt-dag-cols는 내부 잘림(overflow-x: auto)을 쓰지 않는다.
    const colsBlock = css.match(/(?<!\.wt-archived-nodes\s)\.wt-dag-cols\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(colsBlock).toContain('overflow: visible;');
    expect(colsBlock).not.toContain('overflow-x: auto');
    // 아코디언 내부 노드는 바깥 SVG 측정에서 제외된다.
    const view = src('components/worktree/WorkTreeView.tsx');
    expect(view).toContain("if (el.closest('.wt-archived-wrap')) return;");
    expect(view).toContain("cancelledHidden ? '숨김' : '포함'");
  });
});
