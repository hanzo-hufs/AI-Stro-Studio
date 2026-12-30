/**
 * TASK-163(DEC-148 · DEC-232) · TASK-172(DEC-254 · Q-138:1 · Q-139:1): `🌳 작업 트리(트리그래프)` 풀와이드 v3.
 * - 단일 풀와이드 캔버스(고정 우측 상세 패널 없음). 활성 대주제 밴드 = 대주제 카드 + 가로 단계 DAG 열(1단계 · 선행/기반 → 2단계 · 후속 → …).
 * - 종료 대주제(완료·취소·대체만)는 하단 `.wt-archived-wrap` 아코디언에 기본 접힘.
 * - 연결선은 실제 렌더된 `[data-node-id]`·`[data-topic-anchor]`의 DOM 좌표(getBoundingClientRect)를
 *   useLayoutEffect + ResizeObserver + window.resize로 측정해 SVG path로 그린다(가짜 고정 좌표 폐기, 접힌 노드 선 0개).
 * - 호버: 직접 선행·후행 연결선/카드 강조 + 하단 미니 요약 바. 클릭: 우측 상단 플로팅 상세 팝업(Esc·바깥 클릭·✕ 닫기).
 * DEC-33: 인라인 style 속성 0건 · HEX 0건. Nocturne/Paper 모두 tokens.css 변수와 rgba()만 사용한다.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AiStroIpcBridge, WorkTreeNodePayload, WorkTreeResponse, WorkTreeTopicPayload } from '../../../../contracts/ipc-channels';
import { CLI_LABEL, useIpc } from '../../data/bridge';
import { pctClass } from '../../logic/gauge';
import { DiscussionsTab } from './DiscussionsTab';
import {
  DEMO_WORK_TREE,
  DEFAULT_WORK_TREE_VIEW_PREFS,
  WORK_TREE_VIEW_PREFS_STORAGE_KEY,
  WORK_TREE_ZOOM_MAX,
  WORK_TREE_ZOOM_MIN,
  accumulatePinchZoom,
  assignDagColumns,
  decorateWorkTreeNodes,
  filterTimelineEntries,
  flattenWorkTreeGroups,
  formatWorkTreeTime,
  groupTopicsWithNodes,
  isClosedStatus,
  normalizeWorkTreeViewPrefs,
  partitionWorkTreeGroups,
  searchWorkTreeNodes,
  stepWorkTreeZoom,
  timelineStatusMeta,
  timelineStatusText,
  touchPinchDistance,
  workTreeStatusMeta,
  type WorkTreeDensity,
  type WorkTreeGroupOptions,
  type WorkTreeSort,
  type WorkTreeTimelineFilter,
  type WorkTreeNodeView,
  type WorkTreeTopicGroup,
  type WorkTreeViewPrefs,
} from '../../logic/work-tree';

/**
 * TASK-194-R1(DEC-275 · REQ-3): 작업 트리 화면 모드.
 * - tree: 가로 DAG 그래프(현재 작업 중심, 완료·취소 기본 접힘)
 * - list: 표 목록
 * - timeline: 작업·결정·설치판 타임라인 탭(검수 완료 중심, 결정·진행 중 필터로 포함)
 * - discussions: TASK-270(Q-281:1 · DEC-430 · C-02 3.1.0): 4번째 탭 `논의·안건`(DiscussionsTab 래핑)
 */
export type WorkTreeViewMode = 'tree' | 'list' | 'timeline' | 'discussions';

export interface WorkTreeViewProps {
  readonly projectId: string;
  /** 태블릿 원격 브리지 등 외부 IPC를 직접 주입할 때 사용한다. 생략 시 useIpc()를 쓴다. */
  readonly ipc?: AiStroIpcBridge | null;
  /** 데모 모드(IPC 미연결)면 DEMO_WORK_TREE를 보여 준다. 생략 시 useIpc()===null이면 데모. */
  readonly demo?: boolean;
  /** 테스트·스토리용 초기 데이터(있으면 첫 렌더부터 사용). */
  readonly initialData?: WorkTreeResponse;
  /** 테스트·스토리용 초기 선택 노드(플로팅 상세 팝업을 연 상태로 시작). */
  readonly initialSelectedId?: string | null;
  /** 테스트·스토리용 초기 호버 노드(미니 요약 바를 띄운 상태로 시작). */
  readonly initialHoverId?: string | null;
  /** TASK-194-R1: 테스트·스토리용 초기 화면 모드(기본 'tree'). */
  readonly initialViewMode?: WorkTreeViewMode;
  /** TASK-194-R1: 테스트·스토리용 초기 타임라인 필터. */
  readonly initialTimelineFilter?: WorkTreeTimelineFilter;
  /** TASK-194-R1: 테스트·스토리용 초기 검색어(접힌 항목 포함 검색). */
  readonly initialSearchQuery?: string;
  /** `[Head 채팅 열기]`. */
  readonly onOpenHeadChat?: () => void;
  /** `[담당 부서 채팅 열기]` — 작업의 담당 AI. */
  readonly onOpenAiChat?: (ai: WorkTreeNodePayload['ai']) => void;
  /** `[지시서 프리뷰]` — 지시서 경로. 타임라인의 결정 기록 열기에도 쓴다. */
  readonly onOpenPreview?: (path: string) => void;
}

type ViewMode = WorkTreeViewMode;
const DECISION_LOG_PATH = '_ai_hub/00_plan/DECISION_LOG.md';

const SORT_OPTIONS: readonly { readonly id: WorkTreeSort; readonly label: string }[] = [
  { id: 'recent', label: '최근 활동순' },
  { id: 'active-first', label: '막힘·진행 먼저' },
  { id: 'by-ai', label: '담당 AI별' },
];

const LEGEND: readonly { readonly tone: string; readonly label: string }[] = [
  { tone: 'run', label: '진행 중' },
  { tone: 'plan', label: '예정(발행 전·선행 대기)' },
  { tone: 'hold', label: '보류(후순위·사용자 결정 대기)' },
  { tone: 'done', label: '검수완료' },
  { tone: 'bad', label: '보완필요·막힘' },
];

/** 바깥 클릭·Esc 닫기 판별(순수 함수 — 테스트용). */
export function isPopoverCloseKey(key: string): boolean {
  return key === 'Escape';
}

/**
 * TASK-238(DEC-375 · REQ-2): 작업 트리 첫 진입 표시 상태.
 * - data가 있으면 언제나 'ready'(새로고침 중에도 기존 목록을 가리지 않는다).
 * - data가 없고 읽는 중이면 'loading', 실패했으면 'error', 그 밖에는 'empty'(정말 비어 있음).
 */
export type WorkTreePhase = 'loading' | 'error' | 'empty' | 'ready';

export function workTreePhase(data: WorkTreeResponse | null, loading: boolean, error: string | null): WorkTreePhase {
  if (data !== null) return 'ready';
  if (loading) return 'loading';
  if (error !== null && error.trim() !== '') return 'error';
  return 'empty';
}

function aiLabel(ai: WorkTreeNodePayload['ai']): string {
  if (ai === null) return '미지정';
  if (ai === 'gemini') return CLI_LABEL.agy;
  return CLI_LABEL[ai] ?? ai;
}

/** SSR(브라우저 없음)에서는 useLayoutEffect 경고를 피하려고 useEffect로 폴백한다. */
const useMeasureLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface MeasuredEdge {
  readonly id: string;
  /** stage 기준 로컬 px 좌표 SVG path. */
  readonly d: string;
  readonly kind: 'topic' | 'intra' | 'cross';
  readonly from: string;
  readonly to: string;
}

/** TASK-435(DEC-533): 연결선 좌표 배열이 동일하면 불필요한 setState를 생략하기 위한 비교 함수. */
export function areMeasuredEdgesEqual(a: readonly MeasuredEdge[], b: readonly MeasuredEdge[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.id !== right.id || left.d !== right.d || left.kind !== right.kind || left.from !== right.from || left.to !== right.to) {
      return false;
    }
  }
  return true;
}

/** 헤더·스테이지에서 현재 렌더된 노드와 대주제 앵커를 DOM 좌표로 측정해 연결선 path를 만든다.
 * TASK-187: CSS zoom이 적용되면 getBoundingClientRect()는 뷰포트 물리 px이므로 zoomPct/100으로 나눠 SVG 로컬 좌표로 보정한다. */
function measureStageEdges(stage: HTMLElement, nodes: readonly WorkTreeNodePayload[], zoomPct = 100): readonly MeasuredEdge[] {
  const scale = zoomPct > 0 ? zoomPct / 100 : 1;
  const stageRect = stage.getBoundingClientRect();
  const cards = new Map<string, { readonly rect: DOMRect; readonly topicId: string }>();
  stage.querySelectorAll<HTMLElement>('[data-node-id]').forEach((el) => {
    if (el.closest('.wt-archived-wrap')) return;
    const id = el.dataset.nodeId;
    if (!id) return;
    cards.set(id, { rect: el.getBoundingClientRect(), topicId: el.dataset.topicId ?? '' });
  });
  const out: MeasuredEdge[] = [];

  // 1) 대주제 카드 오른쪽 중앙 → 같은 밴드 첫 열 노드 왼쪽 중앙(구조선)
  stage.querySelectorAll<HTMLElement>('[data-topic-anchor]').forEach((anchor) => {
    const tid = anchor.dataset.topicAnchor;
    if (!tid) return;
    const band = anchor.closest('.wt-topic-band');
    const firstColumn = band?.querySelector('.wt-dag-col');
    if (!firstColumn) return;
    const aRect = anchor.getBoundingClientRect();
    const x1 = (aRect.right - stageRect.left) / scale;
    const y1 = (aRect.top + aRect.height / 2 - stageRect.top) / scale;
    // TASK-435(DEC-533): 전체 cards(T×V) 순회 대신 첫 열 노드만 O(1) 맵 조회로 순회한다.
    firstColumn.querySelectorAll<HTMLElement>('[data-node-id]').forEach((el) => {
      const id = el.dataset.nodeId;
      if (!id) return;
      const info = cards.get(id);
      if (!info) return;
      const x2 = (info.rect.left - stageRect.left) / scale - 2;
      const y2 = (info.rect.top + info.rect.height / 2 - stageRect.top) / scale;
      const mx = (x1 + x2) / 2;
      out.push({ id: `topic:${tid}->${id}`, kind: 'topic', from: tid, to: id, d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}` });
    });
  });

  // 2) 실제로 렌더된 노드 간 선행 → 후행 의존선(접힌 노드의 선은 그리지 않는다)
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const [toId, toInfo] of cards) {
    const node = byId.get(toId);
    if (!node) continue;
    for (const fromId of node.dependsOn) {
      if (fromId === toId) continue;
      const fromInfo = cards.get(fromId);
      if (!fromInfo) continue;
      const isCross = fromInfo.topicId !== toInfo.topicId;
      const x1 = (fromInfo.rect.right - stageRect.left) / scale;
      const y1 = (fromInfo.rect.top + fromInfo.rect.height / 2 - stageRect.top) / scale;
      const x2 = (toInfo.rect.left - stageRect.left) / scale - 3;
      const y2 = (toInfo.rect.top + toInfo.rect.height / 2 - stageRect.top) / scale;
      const dx = Math.max(28, Math.abs(x2 - x1) * 0.48);
      out.push({
        id: `${fromId}->${toId}`,
        kind: isCross ? 'cross' : 'intra',
        from: fromId,
        to: toId,
        d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
      });
    }
  }
  return out;
}

function loadViewPrefs(): WorkTreeViewPrefs {
  if (typeof window === 'undefined') return DEFAULT_WORK_TREE_VIEW_PREFS;
  try {
    const raw = window.localStorage.getItem(WORK_TREE_VIEW_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_WORK_TREE_VIEW_PREFS;
    return normalizeWorkTreeViewPrefs(JSON.parse(raw) as unknown);
  } catch {
    return DEFAULT_WORK_TREE_VIEW_PREFS;
  }
}

function saveViewPrefs(prefs: WorkTreeViewPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WORK_TREE_VIEW_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 저장소가 막혀도 현재 화면 설정은 유지한다.
  }
}

export function WorkTreeView(props: WorkTreeViewProps) {
  const { projectId, initialData, initialSelectedId = null, initialHoverId = null, onOpenHeadChat, onOpenAiChat, onOpenPreview } = props;
  const contextIpc = useIpc();
  const ipc = props.ipc !== undefined ? props.ipc : contextIpc;
  const demo = props.demo ?? ipc === null;

  const [request, setRequest] = useState(() => ({
    projectId,
    data: initialData ?? (demo ? DEMO_WORK_TREE : null),
    loading: initialData === undefined && !demo,
    error: null as string | null,
  }));
  const isCurrentProject = request.projectId === projectId;
  const data = isCurrentProject ? request.data : null;
  const loading = !isCurrentProject || request.loading;
  const error = isCurrentProject ? request.error : null;
  const [attempt, setAttempt] = useState(0);
  // TASK-435(DEC-533): 단조 증가 요청 ID로 느린 이전 응답이 최신 프로젝트/재시도 결과를 덮어쓰는 레이스를 차단한다.
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    if (demo || ipc === null) {
      if (requestSeqRef.current !== seq) return;
      setRequest({ projectId, data: DEMO_WORK_TREE, loading: false, error: null });
      return;
    }
    setRequest((previous) => ({
      projectId,
      data: previous.projectId === projectId ? previous.data : null,
      loading: true,
      error: null,
    }));
    try {
      const res = await ipc.invoke('hub:work-tree', { projectId });
      if (requestSeqRef.current !== seq) return;
      if (res.ok) {
        setRequest({ projectId, data: res, loading: false, error: null });
      } else {
        // TASK-238(REQ-2): 실패하면 기존 목록을 지우지 않는다(새로고침 중 실패해도 목록 유지).
        setRequest((previous) => ({
          ...previous,
          loading: false,
          error: res.error ?? '작업 트리를 불러오지 못했습니다.',
        }));
      }
    } catch (e) {
      if (requestSeqRef.current !== seq) return;
      setRequest((previous) => ({
        ...previous,
        loading: false,
        error: e instanceof Error ? e.message : '작업 트리를 불러오지 못했습니다.',
      }));
    }
  }, [demo, ipc, projectId]);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
    // projectId가 바뀌거나 [다시 시도]를 누를 때만 1회 조회한다(이중 effect 통합).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, demo, attempt]);

  const [viewMode, setViewMode] = useState<ViewMode>(props.initialViewMode ?? 'tree');
  // TASK-194-R1(DEC-275 · REQ-3): 타임라인 필터(기본 검수 완료 중심 — 결정·진행 중은 명시적으로 포함할 때만)와 접힌 항목 포함 검색어.
  const [timelineIncludeDecided, setTimelineIncludeDecided] = useState(props.initialTimelineFilter?.includeDecided === true);
  const [timelineIncludeInProgress, setTimelineIncludeInProgress] = useState(props.initialTimelineFilter?.includeInProgress === true);
  const [searchQuery, setSearchQuery] = useState(props.initialSearchQuery ?? '');
  const [sort, setSort] = useState<WorkTreeSort>('recent');
  const [foldDone, setFoldDone] = useState(true);
  const [hideHold, setHideHold] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const [hoveredId, setHoveredId] = useState<string | null>(initialHoverId);
  const [expandedTopics, setExpandedTopics] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [expandedArchived, setExpandedArchived] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const pinchAccumRef = useRef(0);
  const touchPinchBaseRef = useRef<number | null>(null);
  const [measuredEdges, setMeasuredEdges] = useState<readonly MeasuredEdge[]>([]);
  // TASK-187(Q-149:1 · DEC-268): 줌(50~150%)·가로/세로 밀도 — localStorage에 저장·복원(SSR/예외 안전).
  const [viewPrefs, setViewPrefs] = useState<WorkTreeViewPrefs>(() => loadViewPrefs());
  const zoom = viewPrefs.zoom;
  const densityX = viewPrefs.densityX;
  const densityY = viewPrefs.densityY;
  useEffect(() => {
    saveViewPrefs(viewPrefs);
  }, [viewPrefs]);
  const changeZoom = useCallback((deltaSteps: number) => {
    setViewPrefs((prev) => {
      const next = stepWorkTreeZoom(prev.zoom, deltaSteps);
      return next === prev.zoom ? prev : { ...prev, zoom: next };
    });
  }, []);
  const setDensity = useCallback((axis: 'densityX' | 'densityY', density: WorkTreeDensity) => {
    setViewPrefs((prev) => (prev[axis] === density ? prev : { ...prev, [axis]: density }));
  }, []);

  const options: WorkTreeGroupOptions = { sort, foldDone, hideHold, expandAll };
  const groups = useMemo(
    () => groupTopicsWithNodes(data?.topics ?? [], data?.nodes ?? [], options),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, sort, foldDone, hideHold, expandAll],
  );
  const partition = useMemo(() => partitionWorkTreeGroups(groups), [groups]);
  const decoratedNodes = useMemo(() => decorateWorkTreeNodes(data?.nodes ?? []), [data]);
  // TASK-194-R1(DEC-275 · REQ-3): 타임라인(작업·결정·설치판) — 누락(timeline? 생략)은 빈 배열로 안전 처리.
  const timelineEntries = useMemo(
    () => filterTimelineEntries(data?.timeline, { includeDecided: timelineIncludeDecided, includeInProgress: timelineIncludeInProgress }),
    [data, timelineIncludeDecided, timelineIncludeInProgress],
  );
  const totalTimelineCount = data?.timeline?.length ?? 0;
  // TASK-194-R1: 접힌 완료·취소 항목까지 포함하는 검색 결과.
  const searchResults = useMemo(() => searchWorkTreeNodes(data?.nodes ?? [], searchQuery), [data, searchQuery]);
  const foldedSearchResults = useMemo(() => searchResults.filter((r) => r.folded), [searchResults]);
  const flatRows = useMemo(() => flattenWorkTreeGroups(groups), [groups]);
  const nodeMap = useMemo(() => new Map(decoratedNodes.map((node) => [node.id, node])), [decoratedNodes]);

  // 활성 대주제별 표시 노드(대주제 접힘/펼침 상태 반영) — DOM에 그려질 노드 집합.
  const shownByTopic = useMemo(() => {
    const map = new Map<string, { readonly shown: readonly WorkTreeNodeView[]; readonly hasClosed: boolean; readonly expanded: boolean }>();
    for (const group of partition.activeGroups) {
      const expanded = expandAll || expandedTopics.has(group.topic.id);
      const shown = expanded ? [...group.nodes, ...group.foldedDone] : group.nodes;
      map.set(group.topic.id, { shown, hasClosed: group.foldedDone.length > 0, expanded });
    }
    return map;
  }, [partition.activeGroups, expandedTopics, expandAll]);

  const visibleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of shownByTopic.values()) for (const node of entry.shown) ids.add(node.id);
    if (archivedOpen) {
      for (const group of partition.archivedGroups) {
        if (!expandedArchived.has(group.topic.id)) continue;
        for (const node of [...group.nodes, ...group.foldedDone]) ids.add(node.id);
      }
    }
    return ids;
  }, [shownByTopic, archivedOpen, expandedArchived, partition.archivedGroups]);

  const selectedNode = selectedId !== null ? (nodeMap.get(selectedId) ?? null) : null;
  const selectedMeta = selectedNode ? workTreeStatusMeta(selectedNode.status) : null;
  const hoveredNode = hoveredId !== null ? (nodeMap.get(hoveredId) ?? null) : null;
  const hoveredMeta = hoveredNode ? workTreeStatusMeta(hoveredNode.status) : null;

  const focusId = hoveredId ?? selectedId;
  const relatedIds = useMemo(() => {
    const set = new Set<string>();
    if (focusId === null) return set;
    set.add(focusId);
    const focusNode = nodeMap.get(focusId);
    if (focusNode) {
      for (const dep of focusNode.dependsOn) if (visibleIds.has(dep)) set.add(dep);
      for (const node of decoratedNodes) if (node.id !== focusId && node.dependsOn.includes(focusId)) set.add(node.id);
    }
    return set;
  }, [focusId, nodeMap, decoratedNodes, visibleIds]);

  const selectedDependents = useMemo(() => {
    if (!selectedNode) return [];
    return decoratedNodes.filter((node) => node.dependsOn.includes(selectedNode.id)).map((node) => node.id);
  }, [decoratedNodes, selectedNode]);

  // 실제 DOM 측정 기반 연결선: 렌더 직후(layout effect) + ResizeObserver + window.resize(1-RAF 병합 · 동일 좌표 갱신 생략).
  const measureRafRef = useRef<number | null>(null);
  const measureEdgesNow = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || typeof stage.getBoundingClientRect !== 'function') return;
    const nextEdges = measureStageEdges(stage, data?.nodes ?? [], zoom);
    setMeasuredEdges((prev) => (areMeasuredEdgesEqual(prev, nextEdges) ? prev : nextEdges));
  }, [data, zoom]);

  const measureEdges = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      measureEdgesNow();
      return;
    }
    if (measureRafRef.current !== null) return;
    measureRafRef.current = window.requestAnimationFrame(() => {
      measureRafRef.current = null;
      measureEdgesNow();
    });
  }, [measureEdgesNow]);

  useMeasureLayoutEffect(() => {
    if (viewMode !== 'tree') {
      setMeasuredEdges((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    measureEdgesNow();
    const stage = stageRef.current;
    if (!stage || typeof window === 'undefined') return;
    measureEdges();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measureEdges());
      observer.observe(stage);
    }
    window.addEventListener('resize', measureEdges);
    return () => {
      if (measureRafRef.current !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(measureRafRef.current);
        measureRafRef.current = null;
      }
      observer?.disconnect();
      window.removeEventListener('resize', measureEdges);
    };
    // 레이아웃을 바꾸는 모든 상태가 바뀌면 다시 측정한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measureEdges, measureEdgesNow, viewMode, groups, expandedTopics, archivedOpen, expandedArchived, expandAll, zoom, densityX, densityY]);

  // TASK-187: Ctrl+마우스 휠 · 노트북 트랙패드 핀치(wheel + ctrlKey) · 2핑거 터치 핀치로 작업 트리 확대·축소.
  useEffect(() => {
    const el = canvasScrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || viewMode !== 'tree') return;
      // Electron 창 전체 브라우저 줌을 막고 작업 트리만 확대·축소한다.
      event.preventDefault();
      const result = accumulatePinchZoom(pinchAccumRef.current, event.deltaY);
      pinchAccumRef.current = result.nextAccum;
      if (result.steps !== 0) changeZoom(result.steps);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [viewMode, changeZoom]);

  useEffect(() => {
    const el = canvasScrollRef.current;
    if (!el) return;
    const onTouchStart = (event: TouchEvent) => {
      if (viewMode !== 'tree' || event.touches.length !== 2) {
        touchPinchBaseRef.current = null;
        return;
      }
      const [a, b] = [event.touches[0], event.touches[1]];
      touchPinchBaseRef.current = a && b ? touchPinchDistance(a, b) : null;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (viewMode !== 'tree' || event.touches.length !== 2) return;
      const [a, b] = [event.touches[0], event.touches[1]];
      if (!a || !b) return;
      const distance = touchPinchDistance(a, b);
      const base = touchPinchBaseRef.current;
      if (base === null || base <= 0) {
        touchPinchBaseRef.current = distance;
        return;
      }
      event.preventDefault();
      const ratio = distance / base;
      if (ratio >= 1.12) {
        touchPinchBaseRef.current = distance;
        changeZoom(1);
      } else if (ratio <= 0.88) {
        touchPinchBaseRef.current = distance;
        changeZoom(-1);
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length !== 2) touchPinchBaseRef.current = null;
    };
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    el.addEventListener('touchcancel', onTouchEnd, { passive: false });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [viewMode, changeZoom]);

  // 팝업 닫기: Esc 키 · 바깥 클릭. (노드 카드 클릭은 열기이므로 무시)
  const popoverOpen = selectedNode !== null;
  useEffect(() => {
    if (!popoverOpen || typeof document === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isPopoverCloseKey(event.key)) {
        event.preventDefault();
        setSelectedId(null);
      }
    };
    const onDocumentClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('.wt-popover') || target.closest('[data-node-id]')) return;
      setSelectedId(null);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('click', onDocumentClick);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('click', onDocumentClick);
    };
  }, [popoverOpen]);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
  }, []);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    if (typeof window !== 'undefined') {
      toastTimerRef.current = setTimeout(() => setToast(null), 2200);
    }
  };

  const toggleTopic = (topicId: string) => {
    setExpandedTopics((prev) => {
      const next = new Set(prev);
      if (next.has(topicId)) next.delete(topicId);
      else next.add(topicId);
      return next;
    });
  };

  const toggleArchivedTopic = (topicId: string) => {
    setExpandedArchived((prev) => {
      const next = new Set(prev);
      if (next.has(topicId)) next.delete(topicId);
      else next.add(topicId);
      return next;
    });
  };

  /** 선행/후행 ID 버튼: 해당 노드로 스크롤하고 선택(팝업)을 그 노드로 전환한다. 접혀 있으면 안내. */
  const jumpToNode = (id: string) => {
    setHoveredId(null);
    setSelectedId(id);
    // TASK-194-R1(REQ-3): 접힌 완료·취소 노드를 검색·연결선에서 고르면 해당 대주제·아카이브를 펼쳐 카드가 보이게 한다.
    const target = nodeMap.get(id);
    if (target && isClosedStatus(target.status)) {
      setFoldDone(true);
      setExpandedTopics((prev) => new Set(prev).add(target.topicId));
      setArchivedOpen(true);
      setExpandedArchived((prev) => new Set(prev).add(target.topicId));
    }
    if (typeof document === 'undefined') return;
    const card = document.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    } else {
      showToast(`${id}는 접혀 있습니다. "완료·취소 접기"를 끄면 볼 수 있어요.`);
    }
  };

  const renderNodeCard = (node: WorkTreeNodeView, topicId: string) => {
    const meta = workTreeStatusMeta(node.status);
    const waiting = node.waitingOn.length > 0;
    const deferred = node.status === 'planned' || node.status === 'hold';
    const closed = isClosedStatus(node.status);
    const isSelected = selectedId === node.id;
    const related = focusId !== null && relatedIds.has(node.id);
    const hiClass = focusId !== null && related ? (focusId === node.id ? ' wt-node-focus' : ' wt-node-hi') : '';
    const dimClass = focusId !== null && !related ? ' wt-node-dim' : '';
    const hiddenDeps = node.dependsOn.filter((dep) => !visibleIds.has(dep));
    return (
      <button
        key={node.id}
        type="button"
        className={`wt-node wt-node-card wt-tone-${meta.tone}${closed ? ' wt-closed' : ''}${deferred ? ' wt-deferred' : ''}${isSelected ? ' wt-selected' : ''}${waiting ? ' wt-waiting' : ''}${hiClass}${dimClass}`}
        data-node-id={node.id}
        data-topic-id={topicId}
        aria-pressed={isSelected}
        onMouseEnter={() => setHoveredId(node.id)}
        onMouseLeave={() => setHoveredId((cur) => (cur === node.id ? null : cur))}
        onFocus={() => setHoveredId(node.id)}
        onBlur={() => setHoveredId((cur) => (cur === node.id ? null : cur))}
        onClick={(event) => {
          event.stopPropagation();
          setSelectedId(node.id);
        }}
      >
        <span className="wt-node-top">
          <span className="wt-node-id mono">{node.id}</span>
          <span className="wt-node-ai">{aiLabel(node.ai)}</span>
        </span>
        <span className="wt-node-title">{node.title}</span>
        {hiddenDeps.length > 0 && (
          <span className="wt-node-hidden-deps">
            {hiddenDeps.map((dep) => (
              <span className="wt-dep-chip mono" key={dep}>← {dep}</span>
            ))}
          </span>
        )}
        <span className="wt-node-foot">
          <span className={`wt-status wt-tone-${meta.tone}`}>{meta.label}</span>
          {waiting && <span className="wt-badge wt-badge-wait" title={`선행 대기: ${node.waitingOn.join(', ')}`}>선행 대기</span>}
          {node.isDraft && <span className="wt-badge wt-badge-draft">예정</span>}
        </span>
      </button>
    );
  };

  const renderColumns = (nodes: readonly WorkTreeNodeView[], topicId: string, keyPrefix: string) => {
    const columns = assignDagColumns(nodes);
    if (columns.length === 0) return null;
    return (
      <div className="wt-dag-cols">
        {columns.map((column, index) => (
          <div className="wt-dag-col" key={`${keyPrefix}:${column.col}`}>
            <div className="wt-col-label">{index === 0 ? '1단계 · 선행/기반' : `${index + 1}단계 · 후속`}</div>
            {column.nodes.map((node) => renderNodeCard(node, topicId))}
          </div>
        ))}
      </div>
    );
  };

  const renderTopicCard = (group: WorkTreeTopicGroup, cancelledHidden: boolean) => {
    const t = group.topic;
    return (
      <div className={`wt-topic-card${group.allDone ? ' wt-topic-done' : ''}${t.isHold ? ' wt-topic-hold' : ''}`} data-topic-anchor={t.id} data-topic={t.id}>
        <div className="wt-topic-head">
          <strong className="wt-topic-title">{t.title}</strong>
          {t.isHold && <span className="wt-badge wt-badge-hold">보류</span>}
        </div>
        <div className="wt-topic-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={group.pct} aria-label={`${t.title} 진행률 ${group.pct}%`}>
          <span className={`wt-progress-fill ${pctClass(group.pct)}`} />
        </div>
        <div className="wt-topic-meta">
          <span>완료 {group.done}/{group.total} ({group.pct}%)</span>
          <span>{formatWorkTreeTime(t.updatedAt)}</span>
        </div>
        {group.cancelledCount > 0 && (
          <span className="wt-topic-cancel-note">
            취소·대체 {group.cancelledCount}건 {cancelledHidden ? '숨김' : '포함'}
          </span>
        )}
      </div>
    );
  };

  const renderArchived = () => {
    if (partition.archivedGroups.length === 0) return null;
    const totalDone = partition.archivedGroups.reduce((sum, group) => sum + group.done, 0);
    const totalCancelled = partition.archivedGroups.reduce((sum, group) => sum + group.cancelledCount, 0);
    return (
      <section className="wt-archived-wrap" aria-label="완료·종료된 이전 대주제">
        <button
          type="button"
          className="wt-archived-toggle"
          aria-expanded={archivedOpen}
          onClick={() => setArchivedOpen((v) => !v)}
        >
          <span>{archivedOpen ? '▾' : '▸'} 완료·종료된 이전 대주제 {partition.archivedGroups.length}건 (검수완료 {totalDone} · 취소/대체 {totalCancelled} 숨김)</span>
          <span>클릭해 {archivedOpen ? '접기' : '펼치기'}</span>
        </button>
        {archivedOpen && (
          <div className="wt-archived-list">
            {partition.archivedGroups.map((group) => {
              const t = group.topic;
              const expanded = expandedArchived.has(t.id);
              const allNodes = [...group.nodes, ...group.foldedDone];
              return (
                <div className="wt-archived-item" key={t.id}>
                  <div className="wt-topic-head">
                    <strong className="wt-topic-title">{t.title}</strong>
                    <span className="wt-status wt-tone-done">100%</span>
                  </div>
                  <div className="wt-topic-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={group.pct} aria-label={`${t.title} 진행률 ${group.pct}%`}>
                    <span className={`wt-progress-fill ${pctClass(group.pct)}`} />
                  </div>
                  <div className="wt-topic-meta">
                    <span>완료 {group.done}/{group.total}</span>
                    <span>취소·대체 {group.cancelledCount}건</span>
                  </div>
                  <button type="button" className="wt-fold" aria-expanded={expanded} onClick={() => toggleArchivedTopic(t.id)}>
                    {expanded ? '전체 보기 접기' : '전체 보기'}
                  </button>
                  {expanded && (
                    <div className="wt-archived-nodes">
                      {renderColumns(allNodes, t.id, `archived:${t.id}`)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  const hasAnyData = data !== null && groups.length > 0;
  const hasNodesInList = flatRows.length > 0;
  const phase = workTreePhase(data, loading, error);
  const upcomingDiscussionCount = data?.discussions?.summary.upcomingCount ?? 0;
  /** TASK-270 REQ-2: 관련 작업 칩 클릭 → 노드가 있으면 트리 탭으로 전환하고 상세 팝업을 연다. */
  const handleSelectDiscussionTask = (taskId: string) => {
    if (!(data?.nodes ?? []).some((node) => node.id === taskId)) return;
    setViewMode('tree');
    setSelectedId(taskId);
  };
  const isDiscussionsMode = viewMode === 'discussions';
  const isTreeMode = viewMode === 'tree';
  const headerSubtitle =
    viewMode === 'tree'
      ? '대주제 → 선행(왼쪽) → 후행(오른쪽) 흐름 · 노드에 마우스를 올리면 연결선만 강조, 클릭하면 상세 팝업이 열립니다 · Ctrl+휠 또는 트랙패드 핀치로 확대·축소'
      : viewMode === 'list'
        ? '전체 작업을 표로 모아 검색·필터링하고 행을 클릭해 상세 정보를 확인합니다.'
        : viewMode === 'timeline'
          ? '대주제별 작업 일정과 진행 흐름을 타임라인으로 확인합니다.'
          : '미결 질문·논의 예정 안건과 버전별 확정 결정을 한곳에서 조회합니다.';

  return (
    <div className="wt-page" aria-label="작업 트리">
      <div className="wt-header">
        <div>
          <h2 className="wt-title">🌳 작업 트리</h2>
          <p className="wt-sub">{headerSubtitle}</p>
        </div>
        <span className="wt-updated small muted">{data ? `갱신 ${formatWorkTreeTime(data.updatedAt)}` : '불러오는 중…'}</span>
      </div>

      <div className="wt-toolbar" role="toolbar" aria-label="작업 트리 보기 제어">
        <div className="seg" role="group" aria-label="보기 전환">
          <button type="button" className={viewMode === 'tree' ? 'active' : ''} aria-pressed={viewMode === 'tree'} aria-label="트리그래프" onClick={() => setViewMode('tree')}>트리</button>
          <button type="button" className={viewMode === 'list' ? 'active' : ''} aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>목록</button>
          <button type="button" className={viewMode === 'timeline' ? 'active' : ''} aria-pressed={viewMode === 'timeline'} onClick={() => setViewMode('timeline')}>타임라인</button>
          {/* TASK-270 REQ-1: 4번째 세그먼트 탭 `논의·안건` + 미결·예정 건수 배지 */}
          <button type="button" className={viewMode === 'discussions' ? 'active' : ''} aria-pressed={viewMode === 'discussions'} onClick={() => setViewMode('discussions')}>
            논의·안건
            {upcomingDiscussionCount >= 1 && <span className="pill tone-warn">{upcomingDiscussionCount}</span>}
          </button>
        </div>
        {!isDiscussionsMode && (<>
        {/* TASK-194-R1(DEC-275 · REQ-3): 완료 기록 기본 접힘 상태에서도 접힌 항목까지 검색한다. */}
        <div className="wt-chip-group wt-search-group" role="search" aria-label="작업 검색">
          <span className="wt-lbl">검색</span>
          <input
            type="search"
            className="wt-search-input"
            aria-label="작업 검색 (접힌 완료 기록 포함)"
            placeholder="ID·제목·AI (접힌 완료 기록 포함)"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </div>
        <div className="wt-chip-group" role="group" aria-label="정렬">
          <span className="wt-lbl">정렬</span>
          {SORT_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`wt-chip${sort === option.id ? ' active' : ''}`}
              aria-pressed={sort === option.id}
              onClick={() => setSort(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="wt-chip-group" role="group" aria-label="필터">
          <span className="wt-lbl">보기</span>
          <button type="button" className={`wt-chip${foldDone && !expandAll ? ' active' : ''}`} aria-pressed={foldDone && !expandAll} onClick={() => setFoldDone((v) => !v)}>완료·취소 접기</button>
          <button type="button" className={`wt-chip${hideHold ? ' active' : ''}`} aria-pressed={hideHold} onClick={() => setHideHold((v) => !v)}>보류 숨기기</button>
          <button type="button" className={`wt-chip${expandAll ? ' active' : ''}`} aria-pressed={expandAll} onClick={() => setExpandAll((v) => !v)}>전체 펼치기</button>
        </div>
        {isTreeMode && (<>
        <div className="wt-chip-group wt-zoom-group" role="group" aria-label="확대율">
          <span className="wt-lbl">배율</span>
          <button type="button" className="wt-chip wt-zoom-btn" aria-label="작업 트리 축소" disabled={zoom <= WORK_TREE_ZOOM_MIN} onClick={() => changeZoom(-1)}>−</button>
          <button type="button" className="wt-chip wt-zoom-value mono" aria-label={`확대율 ${zoom}%로 초기화`} title="클릭하면 100%로 초기화" onClick={() => setViewPrefs((prev) => ({ ...prev, zoom: 100 }))}>{zoom}%</button>
          <button type="button" className="wt-chip wt-zoom-btn" aria-label="작업 트리 확대" disabled={zoom >= WORK_TREE_ZOOM_MAX} onClick={() => changeZoom(1)}>+</button>
        </div>
        <div className="wt-chip-group wt-density-group" role="group" aria-label="가로 밀도">
          <span className="wt-lbl">↔ 가로</span>
          {(['compact', 'normal', 'wide'] as const).map((d) => (
            <button key={d} type="button" className={`wt-chip${densityX === d ? ' active' : ''}`} aria-pressed={densityX === d} onClick={() => setDensity('densityX', d)}>
              {d === 'compact' ? '좁게' : d === 'normal' ? '보통' : '넓게'}
            </button>
          ))}
        </div>
        <div className="wt-chip-group wt-density-group" role="group" aria-label="세로 밀도">
          <span className="wt-lbl">↕ 세로</span>
          {(['compact', 'normal', 'wide'] as const).map((d) => (
            <button key={d} type="button" className={`wt-chip${densityY === d ? ' active' : ''}`} aria-pressed={densityY === d} onClick={() => setDensity('densityY', d)}>
              {d === 'compact' ? '좁게' : d === 'normal' ? '보통' : '넓게'}
            </button>
          ))}
        </div>
        </>)}
        </>)}
        <button type="button" className="btn btn-sm wt-refresh" disabled={loading} onClick={() => void load()} title="작업 트리 최신 상태로 새로고침">↻ 새로고침</button>
      </div>

      {!isDiscussionsMode && (<>
      <div className="wt-legend" aria-label="상태 범례">
        {LEGEND.map((item) => (
          <span key={item.tone} className="wt-legend-item">
            <span className={`wt-legend-dot wt-tone-${item.tone}`} aria-hidden />
            {item.label}
          </span>
        ))}
        {isTreeMode && (<>
        <span className="wt-legend-item"><span className="wt-legend-line" aria-hidden />같은 대주제 선행→후행</span>
        <span className="wt-legend-item"><span className="wt-legend-line cross" aria-hidden />다른 대주제 연결</span>
        </>)}
        <span className="wt-legend-note">※ 취소됨·대체됨·100% 종료된 옛 버전은 기본 접힘</span>
      </div>

      {error && data !== null && (
        <div className="wt-error" role="alert">{error}</div>
      )}

      {/* TASK-194-R1(REQ-3): 접힌 항목 검색 결과 — 기본 접힘인 완료·취소 기록도 검색에서 찾아 클릭해 펼친다. */}
      {searchQuery.trim() !== '' && (
        <section className="wt-search-results" aria-label="검색 결과" role="region">
          <div className="wt-search-summary">
            <span>검색 결과 {searchResults.length}건</span>
            <span className="muted small">접힌 완료 기록 {foldedSearchResults.length}건 포함</span>
            <button type="button" className="wt-link-btn" onClick={() => setSearchQuery('')}>검색 지우기</button>
          </div>
          {searchResults.length === 0 ? (
            <div className="wt-empty-inline small muted">검색어와 일치하는 작업이 없습니다. (접힌 완료 기록 포함)</div>
          ) : (
            <ul className="wt-search-list">
              {searchResults.slice(0, 30).map(({ node, folded }) => {
                const meta = workTreeStatusMeta(node.status);
                return (
                  <li key={node.id} className={`wt-search-item${folded ? ' is-folded' : ''}`}>
                    <button
                      type="button"
                      className="wt-search-open"
                      onClick={() => {
                        setViewMode('tree');
                        jumpToNode(node.id);
                      }}
                    >
                      <span className="mono">{node.id}</span>
                      <span className="wt-search-title">{node.title}</span>
                      <span className={`wt-status wt-tone-${meta.tone}`}>{meta.label}</span>
                      {folded && <span className="wt-badge wt-badge-folded">접힌 기록</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      </>)}

      {isDiscussionsMode ? (
        /* TASK-270 REQ-2: 4번째 탭 `논의·안건` — DiscussionsTab에 데이터·콜백 연결 */
        <div className="wt-main wt-main-discussions">
          <DiscussionsTab
            data={data?.discussions ?? null}
            loading={loading && data === null}
            onOpenFile={onOpenPreview}
            onSelectTask={handleSelectDiscussionTask}
          />
        </div>
      ) : (
      <div className="wt-main" ref={canvasScrollRef}>
        {/* TASK-238(DEC-375 · REQ-2): 로딩 중 / 정말 비어 있음 / 읽기 실패를 구분한다. 첫 진입 순간에 "비어 있습니다"가 먼저 뜨지 않는다. */}
        {phase === 'loading' && (
          <div className="wt-loading" role="status" aria-live="polite">작업 트리를 불러오는 중…</div>
        )}
        {phase === 'error' && (
          <div className="wt-error-state" role="alert">
            <div className="wt-error-title">작업 트리를 불러오지 못했습니다.</div>
            <div className="wt-error-detail small muted">{error}</div>
            <button type="button" className="btn btn-sm wt-retry" onClick={() => setAttempt((n) => n + 1)}>다시 시도</button>
          </div>
        )}
        {phase === 'empty' && <div className="wt-empty">작업 트리가 비어 있습니다.</div>}
        {data !== null && groups.length === 0 && <div className="wt-empty">조건에 맞는 작업이 없습니다.</div>}

        {hasAnyData && viewMode === 'tree' && (
          <div className={`wt-tree wt-zoom-${zoom} wt-density-x-${densityX} wt-density-y-${densityY}`} ref={stageRef} role="list" aria-label="작업 트리 그래프">
            <svg className="wt-edges" aria-hidden>
              <defs>
                <marker id="wt-arr-base" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="wt-arrow-base" />
                </marker>
                <marker id="wt-arr-hi" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="wt-arrow-hi" />
                </marker>
                <marker id="wt-arr-cross-hi" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="wt-arrow-cross-hi" />
                </marker>
              </defs>
              {measuredEdges.map((edge) => {
                const isTopic = edge.kind === 'topic';
                const isRelated = focusId !== null && (edge.from === focusId || edge.to === focusId);
                const cls = [
                  'wt-edge-path',
                  isTopic ? 'wt-edge-topic' : `wt-edge-${edge.kind}`,
                  focusId !== null ? (isRelated ? 'wt-edge-hi' : 'wt-edge-dim') : '',
                ].filter(Boolean).join(' ');
                const marker = isRelated ? (edge.kind === 'cross' ? 'url(#wt-arr-cross-hi)' : 'url(#wt-arr-hi)') : 'url(#wt-arr-base)';
                return (
                  <path
                    key={edge.id}
                    d={edge.d}
                    className={cls}
                    data-kind={edge.kind}
                    data-from={edge.from}
                    data-to={edge.to}
                    markerEnd={marker}
                  />
                );
              })}
            </svg>

            {partition.activeGroups.map((group) => {
              const t = group.topic;
              const entry = shownByTopic.get(t.id) ?? { shown: group.nodes, hasClosed: false, expanded: false };
              const canExpand = entry.hasClosed || group.foldedDone.length > 0;
              return (
                <section className={`wt-topic-band${t.isHold ? ' wt-deferred-band' : ''}`} role="listitem" key={t.id}>
                  {renderTopicCard(group, !entry.expanded && foldDone && !expandAll)}
                  <div className="wt-lanes-wrap">
                    {renderColumns(entry.shown, t.id, `topic:${t.id}`)}
                    {group.nodes.length === 0 && !entry.expanded && <span className="small muted">표시할 작업이 없습니다.</span>}
                    {canExpand && (
                      <button type="button" className="wt-fold" aria-expanded={entry.expanded} onClick={() => toggleTopic(t.id)}>
                        {entry.expanded ? '▾ 완료·취소 접기' : `▸ 완료·취소 ${group.foldedDone.length}건 펼치기`}
                      </button>
                    )}
                  </div>
                </section>
              );
            })}

            {renderArchived()}
          </div>
        )}

        {viewMode === 'timeline' && (
          <section className="wt-timeline" aria-label="작업 타임라인">
            <div className="wt-timeline-head">
              <strong className="wt-timeline-title">작업 · 결정 타임라인</strong>
              <span className="small muted">검수 완료 중심 · 전체 {totalTimelineCount}건 중 {timelineEntries.length}건 표시</span>
            </div>
            <div className="wt-chip-group wt-timeline-filters" role="group" aria-label="타임라인 필터">
              <span className="wt-lbl">포함</span>
              <button
                type="button"
                className={`wt-chip${timelineIncludeDecided ? ' active' : ''}`}
                aria-pressed={timelineIncludeDecided}
                onClick={() => setTimelineIncludeDecided((v) => !v)}
              >
                결정 기록 포함
              </button>
              <button
                type="button"
                className={`wt-chip${timelineIncludeInProgress ? ' active' : ''}`}
                aria-pressed={timelineIncludeInProgress}
                onClick={() => setTimelineIncludeInProgress((v) => !v)}
              >
                진행 중 포함
              </button>
            </div>
            {timelineEntries.length === 0 ? (
              <div className="wt-empty">
                {totalTimelineCount === 0
                  ? '아직 타임라인 기록이 없습니다. 검수 완료된 작업과 결정이 쌓이면 여기에 표시됩니다.'
                  : '표시할 타임라인 항목이 없습니다. 위 필터로 결정 기록·진행 중을 포함해 보세요.'}
              </div>
            ) : (
              <ol className="wt-timeline-list">
                {timelineEntries.map((entry) => {
                  const evidential = entry.status === 'released' && (entry.releaseVersion ?? '').trim() !== '';
                  const meta = evidential ? timelineStatusMeta('released') : timelineStatusMeta(entry.status === 'released' ? 'reviewed' : entry.status);
                  const linkedNode = entry.taskId ? nodeMap.get(entry.taskId) ?? null : null;
                  return (
                    <li key={entry.id} className={`wt-timeline-item wt-tone-${meta.tone}`}>
                      <div className="wt-timeline-top">
                        <span className="wt-timeline-at mono">{formatWorkTreeTime(entry.at)}</span>
                        <span className={`wt-status wt-tone-${meta.tone}`}>{timelineStatusText(entry)}</span>
                        {entry.status === 'reviewed' && <span className="small muted">설치판 반영 전</span>}
                        {entry.decisionId && <span className="wt-badge wt-badge-decision mono">{entry.decisionId}</span>}
                        {entry.taskId && <span className="wt-badge wt-badge-task mono">{entry.taskId}</span>}
                      </div>
                      <div className="wt-timeline-body">
                        <span className="wt-timeline-entry-title">{entry.title}</span>
                        <div className="wt-timeline-actions">
                          {entry.taskId && linkedNode && (
                            <button
                              type="button"
                              className="wt-link-btn"
                              onClick={() => {
                                setViewMode('tree');
                                jumpToNode(linkedNode.id);
                              }}
                            >
                              작업 보기
                            </button>
                          )}
                          {entry.taskId && linkedNode?.taskPath && (
                            <button
                              type="button"
                              className="wt-link-btn"
                              disabled={onOpenPreview === undefined}
                              onClick={() => { if (linkedNode.taskPath) onOpenPreview?.(linkedNode.taskPath); }}
                            >
                              지시서 보기
                            </button>
                          )}
                          {entry.decisionId && (
                            <button
                              type="button"
                              className="wt-link-btn"
                              disabled={onOpenPreview === undefined}
                              onClick={() => onOpenPreview?.(entry.decisionArchived ? '_ai_hub/00_plan/DECISION_ARCHIVE.md' : DECISION_LOG_PATH)}
                            >
                              결정 기록 보기
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        )}

        {hasAnyData && viewMode === 'list' && (
          <table className="wt-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>제목</th>
                <th>대주제</th>
                <th>담당 AI</th>
                <th>상태</th>
                <th>선행 작업</th>
              </tr>
            </thead>
            <tbody>
              {hasNodesInList && flatRows.map(({ node, topic }) => {
                const meta = workTreeStatusMeta(node.status);
                return (
                  <tr
                    key={node.id}
                    className={`wt-row-item${selectedId === node.id ? ' wt-selected' : ''}${node.status === 'planned' || node.status === 'hold' ? ' wt-deferred' : ''}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setSelectedId(node.id);
                    }}
                  >
                    <td className="mono">{node.id}</td>
                    <td>
                      <button type="button" className="wt-link-btn" onClick={(event) => { event.stopPropagation(); setSelectedId(node.id); }}>{node.title}</button>
                      {node.waitingOn.length > 0 && <span className="wt-badge wt-badge-wait">선행 대기</span>}
                    </td>
                    <td>{topic.title}</td>
                    <td>{aiLabel(node.ai)}</td>
                    <td><span className={`wt-status wt-tone-${meta.tone}`}>{meta.label}</span></td>
                    <td className="mono">{node.dependsOn.length > 0 ? node.dependsOn.join(', ') : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      )}

      {/* 하단 플로팅 미니 요약 바 — 호버 시 표시(CSS position: fixed, 인라인 style 없음) */}
      {hoveredNode && hoveredMeta && (
        <div className="wt-hover-bar" role="status" aria-label="호버 요약">
          <strong className="wt-hover-bar-id mono">{hoveredNode.id}</strong>
          <span className="wt-hover-bar-title">{hoveredNode.title}</span>
          <span className={`wt-status wt-tone-${hoveredMeta.tone}`}>{hoveredMeta.label}</span>
          <span className="wt-hover-bar-ai">{aiLabel(hoveredNode.ai)}</span>
          <span className="wt-hover-bar-dep">선행 {hoveredNode.dependsOn.length}건</span>
          <span className="wt-hover-bar-hint">클릭하여 상세 열기</span>
        </div>
      )}

      {/* 우측 상단 고정 플로팅 상세 팝업 — 노드 클릭 시 열림(Esc·바깥 클릭·✕ 닫기) */}
      {selectedNode && selectedMeta && (
        <section className="wt-popover" role="dialog" aria-label="선택한 작업 상세">
          <div className="wt-pop-head">
            <span className="wt-pop-id mono">{selectedNode.id}</span>
            <span className={`wt-status wt-tone-${selectedMeta.tone}`}>{selectedMeta.label}</span>
            <button type="button" className="wt-pop-close" aria-label="닫기" onClick={() => setSelectedId(null)}>✕</button>
          </div>
          <h3 className="wt-pop-title">{selectedNode.title}</h3>
          <dl className="wt-pop-grid">
            <dt>대주제</dt>
            <dd>{selectedNode.topicTitle}</dd>
            <dt>담당 AI</dt>
            <dd>{aiLabel(selectedNode.ai)}</dd>
            <dt>상태</dt>
            <dd>{selectedMeta.label}{selectedNode.rawStatus && selectedNode.rawStatus !== selectedMeta.label ? ` (${selectedNode.rawStatus})` : ''}</dd>
            {selectedNode.priority && <><dt>우선순위</dt><dd>{selectedNode.priority}</dd></>}
            <dt>선행</dt>
            <dd>
              {selectedNode.dependsOn.length === 0 ? '없음' : selectedNode.dependsOn.map((dep) => (
                <button key={dep} type="button" className="wt-dep-link mono" onClick={() => jumpToNode(dep)}>{dep}</button>
              ))}
            </dd>
            <dt>후행</dt>
            <dd>
              {selectedDependents.length === 0 ? '없음' : selectedDependents.map((dep) => (
                <button key={dep} type="button" className="wt-dep-link mono" onClick={() => jumpToNode(dep)}>{dep}</button>
              ))}
            </dd>
            {selectedNode.holdReason && (
              <>
                <dt>보류 이유</dt>
                <dd className="wt-hold-reason">{selectedNode.holdReason}</dd>
              </>
            )}
            <dt>지시서</dt>
            <dd className="mono wt-path">{selectedNode.taskPath ?? '발행 전 (예정)'}</dd>
            <dt>보고서</dt>
            <dd className="mono wt-path">{selectedNode.reportPath ?? '작성 전'}</dd>
            <dt>갱신</dt>
            <dd>{formatWorkTreeTime(selectedNode.updatedAt)}</dd>
          </dl>
          <div className="wt-detail-actions">
            <button type="button" className="btn btn-sm btn-accent" disabled={onOpenHeadChat === undefined} onClick={() => onOpenHeadChat?.()}>
              Head 채팅 열기
            </button>
            <button type="button" className="btn btn-sm" disabled={onOpenAiChat === undefined || selectedNode.ai === null} onClick={() => onOpenAiChat?.(selectedNode.ai)}>
              담당 부서 채팅 열기
            </button>
            <button type="button" className="btn btn-sm" disabled={onOpenPreview === undefined || selectedNode.taskPath === null} onClick={() => { if (selectedNode.taskPath) onOpenPreview?.(selectedNode.taskPath); }}>
              지시서 프리뷰
            </button>
          </div>
        </section>
      )}

      <div className={`wt-toast${toast ? ' show' : ''}`} role="status">{toast ?? ''}</div>
    </div>
  );
}

export type { WorkTreeTopicPayload };
