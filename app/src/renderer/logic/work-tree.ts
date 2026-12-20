/**
 * TASK-163(DEC-148 · DEC-232) · TASK-172(DEC-254): `🌳 작업 트리(트리그래프)` 순수 로직.
 * - 대주제(요청 단위) → 소속 Task 노드 그룹화 · 정렬 · 필터 · 선행 대기/후행 역인덱스
 * - 의존성 화살표(같은 대주제 = intra 실선, 다른 대주제 = cross 점선 + 선행 ID 배지)
 * - TASK-172: 취소·대체 기본 접힘(isClosedStatus) · 종료 대주제 분리(partitionWorkTreeGroups) · 가로 DAG 단계 열 배정(assignDagColumns)
 * - 상태 라벨/톤 메타, 데모 데이터(DEMO_WORK_TREE)
 * DOM·IPC에 의존하지 않는다.
 */

import type { WorkTreeResponse, WorkTreeNodePayload, WorkTreeNodeStatus, WorkTreeTimelineEntry, WorkTreeTimelineStatus, WorkTreeTopicPayload } from '../../../contracts/ipc-channels';

export type WorkTreeSort = 'recent' | 'active-first' | 'by-ai';

export interface WorkTreeGroupOptions {
  /** 정렬: recent(최근 활동순, 기본) · active-first(막힘·진행 먼저) · by-ai(담당 AI별). */
  readonly sort?: WorkTreeSort;
  /** 완료·취소·대체(닫힌 상태) 노드를 foldedDone으로 접는다(기본 true). expandAll이면 무시. */
  readonly foldDone?: boolean;
  /** 보류(hold) 노드와 보류 대주제를 숨긴다(기본 false). */
  readonly hideHold?: boolean;
  /** 전체 펼치기: 완료·취소 접기·예정/보류 접힘을 모두 무시하고 전부 보여 준다. */
  readonly expandAll?: boolean;
}

export interface WorkTreeNodeView extends WorkTreeNodePayload {
  /** 아직 끝나지 않은(닫힌 상태가 아닌) 선행 작업 ID 목록. 1개 이상이면 "선행 대기" 배지. */
  readonly waitingOn: readonly string[];
  /** 이 노드를 선행으로 삼는 후행 작업 ID 목록(역인덱스). */
  readonly dependents: readonly string[];
}

export interface WorkTreeTopicGroup {
  readonly topic: WorkTreeTopicPayload;
  /** 필터·정렬을 적용해 펼쳐 보여 줄 노드(살아 있는 작업: 진행·발행·보고·보완·예정·보류). */
  readonly nodes: readonly WorkTreeNodeView[];
  /** foldDone=true이고 expandAll이 아닐 때 접힌 종료 노드(검수완료·취소됨·대체됨, "▸ 완료·취소 N건 펼치기"). */
  readonly foldedDone: readonly WorkTreeNodeView[];
  /** 하위 호환용 필드 — TASK-172부터 예정·보류는 기본 표시(항상 빈 배열). */
  readonly foldedDeferred: readonly WorkTreeNodeView[];
  /** 취소·대체를 제외한 유효 작업 수(접힘 포함). */
  readonly total: number;
  /** 검수완료 건수(유효 작업 기준). */
  readonly done: number;
  /** 진행률(%) — 유효 작업이 0이면 100(취소 전용 대주제가 0%로 남지 않게). */
  readonly pct: number;
  /** 이 대주제에 살아 있는 작업이 없고 닫힌 상태만 있으면 true(유효 작업 0 + 취소/대체만 있어도 true). */
  readonly allDone: boolean;
  /** 예정(planned)·보류(hold) 노드 수. */
  readonly deferredCount: number;
  /** 취소됨·대체됨 노드 수. */
  readonly cancelledCount: number;
}

export type WorkTreeTone = 'run' | 'plan' | 'hold' | 'done' | 'bad' | 'muted';

export interface WorkTreeStatusMeta {
  readonly label: string;
  readonly tone: WorkTreeTone;
}

const STATUS_META: Readonly<Record<WorkTreeNodeStatus, WorkTreeStatusMeta>> = {
  running: { label: '진행 중', tone: 'run' },
  issued: { label: '발행됨', tone: 'plan' },
  reported: { label: '보고수신', tone: 'run' },
  'needs-revision': { label: '보완필요', tone: 'bad' },
  done: { label: '검수완료', tone: 'done' },
  planned: { label: '예정', tone: 'plan' },
  hold: { label: '보류', tone: 'hold' },
  cancelled: { label: '취소됨', tone: 'muted' },
  superseded: { label: '대체됨', tone: 'muted' },
};

/** 상태 → 한국어 라벨 + CSS 톤 클래스(wt-tone-<tone>). */
export function workTreeStatusMeta(status: WorkTreeNodeStatus): WorkTreeStatusMeta {
  return STATUS_META[status] ?? { label: status, tone: 'muted' };
}

/** TASK-172(DEC-254): 닫힌(종료) 상태 — 검수완료·취소됨·대체됨. 기본 접힘 대상. */
export function isClosedStatus(status: WorkTreeNodeStatus): boolean {
  return status === 'done' || status === 'cancelled' || status === 'superseded';
}

/** TASK-172: 취소·대체 — 진행률(유효 작업) 계산에서 제외. */
export function isCancelledOrSuperseded(status: WorkTreeNodeStatus): boolean {
  return status === 'cancelled' || status === 'superseded';
}

const AI_ORDER: readonly NonNullable<WorkTreeNodePayload['ai']>[] = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'];

function aiRank(ai: WorkTreeNodePayload['ai']): number {
  if (ai === null) return AI_ORDER.length + 1;
  const index = AI_ORDER.indexOf(ai);
  return index < 0 ? AI_ORDER.length : index;
}

function timeOf(iso: string | null): number {
  if (iso === null) return Number.NEGATIVE_INFINITY;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

/** 깊은 복사 없이 원본 노드에 waitingOn·dependents를 붙인 뷰 노드를 만든다. */
export function decorateWorkTreeNodes(nodes: readonly WorkTreeNodePayload[]): readonly WorkTreeNodeView[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const dependents = new Map<string, string[]>();
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      if (!byId.has(dep)) continue;
      const list = dependents.get(dep) ?? [];
      if (!list.includes(node.id)) list.push(node.id);
      dependents.set(dep, list);
    }
  }
  return nodes.map((node) => {
    const waitingOn: string[] = [];
    for (const dep of node.dependsOn) {
      const target = byId.get(dep);
      if (!target || waitingOn.includes(dep)) continue;
      if (!isClosedStatus(target.status)) waitingOn.push(dep);
    }
    return { ...node, waitingOn, dependents: dependents.get(node.id) ?? [] };
  });
}

function sortRecent<T extends { readonly updatedAt: string | null; readonly id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt) || a.id.localeCompare(b.id));
}

function activeRank(node: WorkTreeNodeView): number {
  if (node.status === 'needs-revision') return 0;
  if (node.status === 'running') return 1;
  if (node.waitingOn.length > 0) return 2;
  if (node.status === 'reported') return 3;
  return 4;
}

/**
 * 작업 트리 입력을 대주제별 그룹으로 정리한다(정렬·필터·waitingOn/dependents 계산).
 * TASK-172(DEC-254): foldDone=true && !expandAll이면 done·cancelled·superseded(닫힌 상태)를 foldedDone으로 접고,
 * total·done·pct는 취소·대체를 제외한 유효 작업 기준으로 계산한다(유효 작업 0이면 pct 100·allDone true).
 */
export function groupTopicsWithNodes(
  topics: readonly WorkTreeTopicPayload[],
  nodes: readonly WorkTreeNodePayload[],
  options: WorkTreeGroupOptions = {},
): readonly WorkTreeTopicGroup[] {
  const sort = options.sort ?? 'recent';
  const foldDone = options.foldDone ?? true;
  const hideHold = options.hideHold ?? false;
  const expandAll = options.expandAll === true;

  const decorated = decorateWorkTreeNodes(nodes);
  const byTopic = new Map<string, WorkTreeNodeView[]>();
  for (const node of decorated) {
    if (hideHold && node.status === 'hold') continue;
    const list = byTopic.get(node.topicId) ?? [];
    list.push(node);
    byTopic.set(node.topicId, list);
  }

  const groups: WorkTreeTopicGroup[] = [];
  for (const topic of topics) {
    const topicNodes = byTopic.get(topic.id) ?? [];
    if (hideHold && topicNodes.length === 0) continue;

    const cancelledCount = topicNodes.filter((node) => isCancelledOrSuperseded(node.status)).length;
    const validNodes = topicNodes.filter((node) => !isCancelledOrSuperseded(node.status));
    const total = validNodes.length;
    const done = validNodes.filter((node) => node.status === 'done').length;
    const pct = total === 0 ? 100 : Math.round((done / total) * 100);
    const deferredCount = validNodes.filter((node) => node.status === 'planned' || node.status === 'hold').length;

    let main: WorkTreeNodeView[] = topicNodes;
    let foldedDone: WorkTreeNodeView[] = [];
    if (!expandAll && foldDone) {
      main = topicNodes.filter((node) => !isClosedStatus(node.status));
      foldedDone = topicNodes.filter((node) => isClosedStatus(node.status));
    }

    if (sort === 'recent') {
      main = sortRecent(main);
      foldedDone = sortRecent(foldedDone);
    } else if (sort === 'active-first') {
      const rank = (node: WorkTreeNodeView) => activeRank(node);
      const byActive = (a: WorkTreeNodeView, b: WorkTreeNodeView) => rank(a) - rank(b) || timeOf(b.updatedAt) - timeOf(a.updatedAt) || a.id.localeCompare(b.id);
      main = [...main].sort(byActive);
      foldedDone = sortRecent(foldedDone);
    } else {
      const byAi = (a: WorkTreeNodeView, b: WorkTreeNodeView) => aiRank(a.ai) - aiRank(b.ai) || a.id.localeCompare(b.id);
      main = [...main].sort(byAi);
      foldedDone = [...foldedDone].sort(byAi);
    }

    groups.push({
      topic: { ...topic, total, done },
      nodes: main,
      foldedDone,
      foldedDeferred: [],
      total,
      done,
      pct,
      allDone: topicNodes.length > 0 && topicNodes.every((node) => isClosedStatus(node.status)),
      deferredCount,
      cancelledCount,
    });
  }

  if (sort === 'recent') {
    return groups
      .map((group, index) => ({ group, index }))
      .sort((a, b) => timeOf(b.group.topic.updatedAt) - timeOf(a.group.topic.updatedAt) || a.index - b.index)
      .map((entry) => entry.group);
  }
  if (sort === 'active-first') {
    const blocked = (group: WorkTreeTopicGroup) => (group.nodes.some((node) => node.status === 'needs-revision' || node.status === 'running' || node.waitingOn.length > 0) ? 0 : 1);
    return groups
      .map((group, index) => ({ group, index }))
      .sort((a, b) => blocked(a.group) - blocked(b.group) || timeOf(b.group.topic.updatedAt) - timeOf(a.group.topic.updatedAt) || a.index - b.index)
      .map((entry) => entry.group);
  }
  // by-ai: 대주제를 살아 있는 노드의 최소 AI 순서로, 다음 제목순으로 정렬.
  const groupAiRank = (group: WorkTreeTopicGroup) => {
    const ranks = group.nodes.map((node) => aiRank(node.ai));
    return ranks.length === 0 ? aiRank(null) : Math.min(...ranks);
  };
  return groups
    .map((group, index) => ({ group, index }))
    .sort((a, b) => groupAiRank(a.group) - groupAiRank(b.group) || a.group.topic.title.localeCompare(b.group.topic.title) || a.index - b.index)
    .map((entry) => entry.group);
}

export interface WorkTreePartition {
  /** 살아 있는 작업(running·issued·reported·needs-revision·planned·hold)이 1건 이상인 대주제. */
  readonly activeGroups: readonly WorkTreeTopicGroup[];
  /** 살아 있는 작업이 0건인 완료·종료 대주제(하단 아코디언에 기본 접힘). */
  readonly archivedGroups: readonly WorkTreeTopicGroup[];
}

/** TASK-172(DEC-254): 대주제 그룹을 활성/종료(아카이브)로 분리한다. */
export function partitionWorkTreeGroups(groups: readonly WorkTreeTopicGroup[]): WorkTreePartition {
  const activeGroups: WorkTreeTopicGroup[] = [];
  const archivedGroups: WorkTreeTopicGroup[] = [];
  for (const group of groups) {
    const all = [...group.nodes, ...group.foldedDone];
    const hasLive = all.some((node) => !isClosedStatus(node.status));
    if (hasLive) activeGroups.push(group);
    else archivedGroups.push(group);
  }
  return { activeGroups, archivedGroups };
}

export interface WorkTreeDagColumn {
  /** 빈 열을 압축한 0부터 오름차순의 단계 열 번호. */
  readonly col: number;
  readonly nodes: readonly WorkTreeNodeView[];
}

/**
 * TASK-172(DEC-254): 같은 대주제 안에서 화면에 보이는 노드 목록을 가로 DAG 단계 열로 배정한다.
 * 각 노드의 col = (같은 visible 집합에 있는 dependsOn 선행 노드의 최대 col) + 1.
 * 순환 의존성(A→B→A)은 visiting 집합으로 끊어 무한 재귀 없이 배정한다. 빈 열을 압축해 0부터 돌려준다.
 */
export function assignDagColumns(nodes: readonly WorkTreeNodeView[]): readonly WorkTreeDagColumn[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const memo = new Map<string, number>();

  const depthOf = (id: string, visiting: Set<string>): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // 순환 의존성 방어 — 무한 재귀 차단
    visiting.add(id);
    const node = byId.get(id);
    let best = -1;
    if (node) {
      for (const dep of node.dependsOn) {
        if (dep === id || !byId.has(dep)) continue;
        best = Math.max(best, depthOf(dep, visiting));
      }
    }
    visiting.delete(id);
    const col = best + 1;
    memo.set(id, col);
    return col;
  };

  const buckets = new Map<number, WorkTreeNodeView[]>();
  for (const node of nodes) {
    const raw = depthOf(node.id, new Set<string>());
    const list = buckets.get(raw) ?? [];
    list.push(node);
    buckets.set(raw, list);
  }
  const used = [...buckets.keys()].sort((a, b) => a - b);
  return used.map((raw, index) => ({ col: index, nodes: buckets.get(raw) ?? [] }));
}

export interface WorkTreeDependencyEdge {
  /** `from->to` 형태의 안정적 ID. */
  readonly id: string;
  /** 선행 작업 ID. */
  readonly from: string;
  /** 후행 작업 ID. */
  readonly to: string;
  /** 같은 대주제 = 'intra'(실선 화살표), 다른 대주제 = 'cross'(점선 화살표 + 선행 ID 배지). */
  readonly kind: 'intra' | 'cross';
  /** cross 화살표에 붙일 선행 작업 ID 배지(모든 edge에 선행 ID를 담는다). */
  readonly label: string;
}

/** 노드의 dependsOn을 화살표 목록으로 바꾼다. 존재하지 않는 선행 ID·자기 참조는 조용히 무시한다. */
export function buildDependencyEdges(nodes: readonly WorkTreeNodePayload[]): readonly WorkTreeDependencyEdge[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: WorkTreeDependencyEdge[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      if (dep === node.id) continue;
      const source = byId.get(dep);
      if (!source) continue;
      const key = `${dep}->${node.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        id: key,
        from: dep,
        to: node.id,
        kind: source.topicId === node.topicId ? 'intra' : 'cross',
        label: dep,
      });
    }
  }
  return edges;
}

export interface WorkTreeFlatRow {
  readonly node: WorkTreeNodeView;
  readonly topic: WorkTreeTopicPayload;
}

/** 목록 뷰용 평탄화 — 그룹 순서를 유지하며 노드를 한 줄씩 펼친다(접힘 없이 전부). */
export function flattenWorkTreeGroups(groups: readonly WorkTreeTopicGroup[]): readonly WorkTreeFlatRow[] {
  const rows: WorkTreeFlatRow[] = [];
  for (const group of groups) {
    for (const node of [...group.nodes, ...group.foldedDone]) rows.push({ node, topic: group.topic });
  }
  return rows;
}

/** ISO 시각을 표시용 짧은 문자열로 바꾼다(예: 12-17 14:30). 없거나 손상되면 '—'. */
export function formatWorkTreeTime(iso: string | null): string {
  if (iso === null) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** TASK-187(Q-149:1 · DEC-268): 작업 트리 가로·세로 밀도 3단계. */
export type WorkTreeDensity = 'compact' | 'normal' | 'wide';

/** TASK-187: 전체 등비 줌 11단계(%). CSS 클래스 `.wt-zoom-<n>`으로 적용한다(인라인 style 0건). */
export const WORK_TREE_ZOOM_STEPS = [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150] as const;
export const WORK_TREE_ZOOM_MIN = 50;
export const WORK_TREE_ZOOM_MAX = 150;
export const WORK_TREE_ZOOM_STEP = 10;
export const WORK_TREE_ZOOM_DEFAULT = 100;

/** TASK-187: 작업 트리 보기 환경설정(줌·가로 밀도·세로 밀도). localStorage 키 `aistro.worktree.viewPrefs.v1`. */
export interface WorkTreeViewPrefs {
  readonly zoom: number;
  readonly densityX: WorkTreeDensity;
  readonly densityY: WorkTreeDensity;
}

export const WORK_TREE_VIEW_PREFS_STORAGE_KEY = 'aistro.worktree.viewPrefs.v1';
export const DEFAULT_WORK_TREE_VIEW_PREFS: WorkTreeViewPrefs = {
  zoom: WORK_TREE_ZOOM_DEFAULT,
  densityX: 'normal',
  densityY: 'normal',
};

/** NaN·비유한수는 100, 10% 단위로 반올림한 뒤 [50, 150]으로 클램프한다. */
export function clampWorkTreeZoom(value: number): number {
  if (!Number.isFinite(value)) return WORK_TREE_ZOOM_DEFAULT;
  const stepped = Math.round(value / WORK_TREE_ZOOM_STEP) * WORK_TREE_ZOOM_STEP;
  return Math.min(WORK_TREE_ZOOM_MAX, Math.max(WORK_TREE_ZOOM_MIN, stepped));
}

/** 현재 배율에서 deltaSteps(±1 등)만큼 10% 단위로 옮긴다(경계 유지). */
export function stepWorkTreeZoom(current: number, deltaSteps: number): number {
  if (!Number.isFinite(deltaSteps)) return clampWorkTreeZoom(current);
  return clampWorkTreeZoom(clampWorkTreeZoom(current) + deltaSteps * WORK_TREE_ZOOM_STEP);
}

/**
 * TASK-187: 트랙패드 핀치·`Ctrl+마우스 휠` 누적 델타 → 스텝.
 * - Chromium wheel 규약: deltaY < 0(위로/핀치 아웃) → steps > 0(확대), deltaY > 0(아래로/핀치 인) → steps < 0(축소).
 * - 방향(sign)이 기존 누적과 반대면 누적을 0으로 리셋한 뒤 더한다.
 * - 연속 작은 deltaY(예: -10 × 3 → +1 스텝)는 임계치(기본 30)에서 1단계씩 소비하고 나머지를 다음 누적으로 남긴다.
 * - 마우스 휠 큰 deltaY(-100 등)는 1회 이벤트당 steps를 [-1, 1]로 클램프하고 잔여 누적을 0으로 정리한다.
 */
export function accumulatePinchZoom(accum: number, deltaY: number, threshold = 30): { readonly steps: number; readonly nextAccum: number } {
  if (!Number.isFinite(deltaY) || deltaY === 0) return { steps: 0, nextAccum: accum };
  if (!Number.isFinite(accum)) accum = 0;
  const base = accum !== 0 && Math.sign(accum) !== Math.sign(deltaY) ? 0 : accum;
  const next = base + deltaY;
  const limit = Number.isFinite(threshold) && threshold > 0 ? threshold : 30;
  if (Math.abs(next) < limit) return { steps: 0, nextAccum: next };
  const raw = Math.trunc(next / limit);
  // raw의 부호는 next(스크롤 방향)와 같다 — 축소 방향(next > 0)은 steps < 0.
  const steps = Math.max(-1, Math.min(1, -raw));
  const remainder = Math.abs(raw) > 1 ? 0 : next - raw * limit;
  return { steps, nextAccum: remainder };
}

export interface TouchPoint {
  readonly clientX: number;
  readonly clientY: number;
}

/** TASK-187: 두 손가락 유클리드 거리(px). */
export function touchPinchDistance(a: TouchPoint, b: TouchPoint): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

function isDensity(value: unknown): value is WorkTreeDensity {
  return value === 'compact' || value === 'normal' || value === 'wide';
}

/** TASK-187: 저장값·임의 객체를 안전하게 정규화한다(기본 zoom 100, 밀도 normal). */
export function normalizeWorkTreeViewPrefs(raw: unknown): WorkTreeViewPrefs {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_WORK_TREE_VIEW_PREFS;
  const record = raw as Record<string, unknown>;
  const zoom = typeof record.zoom === 'number' ? clampWorkTreeZoom(record.zoom) : WORK_TREE_ZOOM_DEFAULT;
  return {
    zoom,
    densityX: isDensity(record.densityX) ? record.densityX : 'normal',
    densityY: isDensity(record.densityY) ? record.densityY : 'normal',
  };
}

/**
 * TASK-194-R1(DEC-275 · REQ-3): 타임라인 항목 상태 메타.
 * - 검수 완료(`reviewed`)부터 기본 표시하고, 설치판 반영(`released`)은 `releaseVersion`이 있을 때만 별도 배지로 구분한다.
 */
export interface WorkTreeTimelineStatusMeta {
  readonly label: string;
  readonly tone: WorkTreeTone;
}

const TIMELINE_STATUS_META: Readonly<Record<WorkTreeTimelineStatus, WorkTreeTimelineStatusMeta>> = {
  decided: { label: '결정', tone: 'plan' },
  'in-progress': { label: '진행 중', tone: 'run' },
  reviewed: { label: '검수 완료', tone: 'done' },
  released: { label: '설치판 반영', tone: 'done' },
};

export function timelineStatusMeta(status: WorkTreeTimelineStatus): WorkTreeTimelineStatusMeta {
  return TIMELINE_STATUS_META[status] ?? { label: status, tone: 'muted' };
}

/**
 * TASK-194-R1(DEC-275 · REQ-3): 설치판 반영을 검수 완료와 구분해 표시한다.
 * - `released`이고 `releaseVersion`이 있으면 `설치판 반영 · v<version>`.
 * - `released`인데 버전 증거가 없으면(불완전 데이터) 검수 완료로 낮춰 보여 준다(버전을 지어내지 않는다).
 */
export function timelineStatusText(entry: Pick<WorkTreeTimelineEntry, 'status' | 'releaseVersion'>): string {
  if (entry.status === 'released') {
    const version = (entry.releaseVersion ?? '').trim();
    return version === '' ? '검수 완료' : `설치판 반영 · v${version}`;
  }
  return timelineStatusMeta(entry.status).label;
}

export interface WorkTreeTimelineFilter {
  /** 결정(`decided`) 항목을 포함한다(기본 false — 검수 완료 중심). */
  readonly includeDecided?: boolean;
  /** 진행 중(`in-progress`) 항목을 포함한다(기본 false — 검수 완료 중심). */
  readonly includeInProgress?: boolean;
}

/**
 * TASK-194-R1(DEC-275 · REQ-3): 타임라인 항목을 필터링한다.
 * - 기본은 검수 완료(`reviewed`)·설치판 반영(`released`)만 보여 준다.
 * - 필터를 켜면 결정(`decided`)·진행 중(`in-progress`)을 함께 보여 준다.
 * - 입력 배열은 바꾸지 않는다. 누락(`undefined`)은 빈 배열로 다룬다.
 */
export function filterTimelineEntries(
  entries: readonly WorkTreeTimelineEntry[] | null | undefined,
  filter: WorkTreeTimelineFilter = {},
): readonly WorkTreeTimelineEntry[] {
  const list = entries ?? [];
  const includeDecided = filter.includeDecided === true;
  const includeInProgress = filter.includeInProgress === true;
  return list.filter((entry) => {
    if (entry.status === 'reviewed' || entry.status === 'released') return true;
    if (entry.status === 'decided') return includeDecided;
    if (entry.status === 'in-progress') return includeInProgress;
    return false;
  });
}

export interface WorkTreeNodeSearchResult {
  readonly node: WorkTreeNodeView;
  /** 접힌 완료·취소 기록에서만 발견됐으면 true(기본 트리 화면에는 보이지 않는 항목). */
  readonly folded: boolean;
}

/**
 * TASK-194-R1(DEC-275 · REQ-3): 작업 검색 — 화면에 보이는 노드뿐 아니라 기본 접힘인 완료·취소(`foldedDone`)와
 * 초안(`isDraft`)까지 `id`·`title`·담당 AI 이름에서 대소문자 무시 부분 일치를 찾는다.
 * 빈 검색어면 빈 배열.
 */
export function searchWorkTreeNodes(
  nodes: readonly WorkTreeNodePayload[],
  query: string,
): readonly WorkTreeNodeSearchResult[] {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === '') return [];
  const decorated = decorateWorkTreeNodes(nodes);
  const out: WorkTreeNodeSearchResult[] = [];
  for (const node of decorated) {
    const haystack = [node.id, node.title, node.ai ?? ''].join('\n').toLocaleLowerCase();
    if (!haystack.includes(needle)) continue;
    out.push({ node, folded: isClosedStatus(node.status) });
  }
  return out;
}

/** TASK-163: 데모 모드(ipc === null)에서 보여 줄 예시 대주제·작업·선행 관계 데이터. */
export const DEMO_WORK_TREE: WorkTreeResponse = {
  ok: true,
  updatedAt: '2026-12-17T20:00:00.000Z',
  error: null,
  // TASK-194-R1(DEC-275): §1 공유 형식(timeline) 예시 데이터 — TASK-196 본 구현과 별개로 병렬 진행용.
  timeline: [
    { id: 'decision:DEC-275', title: 'Q-156~164 최적화·타임라인 확정', at: '2026-12-18T02:00:00.000Z', status: 'decided', decisionId: 'DEC-275' },
    { id: 'task:TASK-194', title: '권한대행 Head 단일 창 표시 통합 + 번들 분할 + 컨텍스트 경고', at: '2026-12-18T02:45:00.000Z', status: 'reviewed', taskId: 'TASK-194', decisionId: 'DEC-271' },
    { id: 'task:TASK-193', title: '작업 트리 아카이브 병합 읽기 + 개편 카드 busyCount', at: '2026-12-18T02:40:00.000Z', status: 'in-progress', taskId: 'TASK-193', decisionId: 'DEC-271' },
    { id: 'task:TASK-187', title: '작업 트리 줌·핀치·밀도 조절', at: '2026-12-17T23:10:00.000Z', status: 'released', taskId: 'TASK-187', decisionId: 'DEC-268', releaseVersion: '1.3.1' },
    { id: 'task:TASK-160', title: 'AI 잔여 한도·자리비움 UI·6-AI 설정 일치', at: '2026-12-17T20:10:00.000Z', status: 'reviewed', taskId: 'TASK-160' },
  ],
  topics: [
    { id: 't-ui-finish', title: 'v1.2.0 UI 마감', total: 4, done: 2, active: 2, updatedAt: '2026-12-17T20:10:00.000Z' },
    { id: 't-worktree', title: '작업 트리(트리그래프) 화면', total: 3, done: 1, active: 1, updatedAt: '2026-12-17T19:40:00.000Z' },
    { id: 't-away', title: '자리비움 모드', total: 3, done: 3, active: 0, updatedAt: '2026-12-17T18:20:00.000Z' },
    { id: 't-v13', title: 'v1.3.0 예정 작업', total: 3, done: 0, active: 0, isHold: true, updatedAt: '2026-12-16T09:00:00.000Z' },
  ],
  nodes: [
    {
      id: 'TASK-160', topicId: 't-ui-finish', topicTitle: 'v1.2.0 UI 마감', title: 'AI 잔여 한도·자리비움 UI·6-AI 설정 일치',
      ai: 'deepseek', status: 'done', rawStatus: '검수완료', dependsOn: [], priority: '높음',
      taskPath: '_ai_hub/deepseek/tasks/TASK-160.md', reportPath: '_ai_hub/deepseek/reports/TASK-160_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T20:10:00.000Z',
    },
    {
      id: 'TASK-158', topicId: 't-ui-finish', topicTitle: 'v1.2.0 UI 마감', title: '오피스 뷰 불꽃 부스트 v4',
      ai: 'deepseek', status: 'done', rawStatus: '검수완료', dependsOn: [], priority: '보통',
      taskPath: '_ai_hub/deepseek/tasks/TASK-158.md', reportPath: '_ai_hub/deepseek/reports/TASK-158_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T17:30:00.000Z',
    },
    {
      id: 'TASK-163', topicId: 't-worktree', topicTitle: '작업 트리(트리그래프) 화면', title: '좌측 메뉴 작업 트리 화면 신설',
      ai: 'deepseek', status: 'running', rawStatus: '진행 중', dependsOn: ['TASK-160'], priority: '높음',
      taskPath: '_ai_hub/deepseek/tasks/TASK-163.md', reportPath: null,
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T20:05:00.000Z',
    },
    {
      id: 'TASK-162', topicId: 't-worktree', topicTitle: '작업 트리(트리그래프) 화면', title: '프리뷰어 UI 마감',
      ai: 'claude', status: 'running', rawStatus: '진행 중', dependsOn: ['TASK-160'], priority: '높음',
      taskPath: '_ai_hub/claude/tasks/TASK-162.md', reportPath: null,
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T19:40:00.000Z',
    },
    {
      id: 'TASK-161', topicId: 't-worktree', topicTitle: '작업 트리(트리그래프) 화면', title: '허브 워크 트리 수집 메인 배선',
      ai: 'codex', status: 'needs-revision', rawStatus: '보완필요', dependsOn: ['TASK-160'], priority: '높음',
      taskPath: '_ai_hub/codex/tasks/TASK-161.md', reportPath: '_ai_hub/codex/reports/TASK-161_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T19:55:00.000Z',
    },
    {
      id: 'TASK-152', topicId: 't-ui-finish', topicTitle: 'v1.2.0 UI 마감', title: '세션 관제 인스펙터 작업 요약',
      ai: 'codex', status: 'reported', rawStatus: '보고수신', dependsOn: [], priority: '보통',
      taskPath: '_ai_hub/codex/tasks/TASK-152.md', reportPath: '_ai_hub/codex/reports/TASK-152_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T16:00:00.000Z',
    },
    {
      id: 'TASK-155', topicId: 't-ui-finish', topicTitle: 'v1.2.0 UI 마감', title: '인스펙터 아이디어 메모 + 단축키 1단계',
      ai: 'deepseek', status: 'done', rawStatus: '검수완료', dependsOn: ['TASK-152'], priority: '보통',
      taskPath: '_ai_hub/deepseek/tasks/TASK-155.md', reportPath: '_ai_hub/deepseek/reports/TASK-155_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T15:16:00.000Z',
    },
    {
      id: 'TASK-159', topicId: 't-away', topicTitle: '자리비움 모드', title: '자리비움 감시 메인 배선',
      ai: 'codex', status: 'done', rawStatus: '검수완료', dependsOn: [], priority: '높음',
      taskPath: '_ai_hub/codex/tasks/TASK-159.md', reportPath: '_ai_hub/codex/reports/TASK-159_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T18:20:00.000Z',
    },
    {
      id: 'TASK-156', topicId: 't-away', topicTitle: '자리비움 모드', title: '6번째 AI Grok Build 배선',
      ai: 'claude', status: 'done', rawStatus: '검수완료', dependsOn: [], priority: '보통',
      taskPath: '_ai_hub/claude/tasks/TASK-156.md', reportPath: '_ai_hub/claude/reports/TASK-156_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T17:00:00.000Z',
    },
    {
      id: 'TASK-157', topicId: 't-away', topicTitle: '자리비움 모드', title: '원격 승인·설정 6-AI 정리',
      ai: 'codex', status: 'done', rawStatus: '검수완료', dependsOn: ['TASK-156'], priority: '보통',
      taskPath: '_ai_hub/codex/tasks/TASK-157.md', reportPath: '_ai_hub/codex/reports/TASK-157_report.md',
      isDraft: false, holdReason: null, updatedAt: '2026-12-17T17:40:00.000Z',
    },
    {
      id: 'TASK-170', topicId: 't-v13', topicTitle: 'v1.3.0 예정 작업', title: '작업 트리 실시간 갱신',
      ai: 'claude', status: 'planned', rawStatus: '예정', dependsOn: ['TASK-163'], priority: '보통',
      taskPath: null, reportPath: null, isDraft: true, holdReason: null, updatedAt: '2026-12-16T09:00:00.000Z',
    },
    {
      id: 'TASK-171', topicId: 't-v13', topicTitle: 'v1.3.0 예정 작업', title: '작업 트리 필터 저장',
      ai: 'claude', status: 'planned', rawStatus: '예정', dependsOn: ['TASK-170', 'TASK-163', 'TASK-161'], priority: '낮음',
      taskPath: null, reportPath: null, isDraft: true, holdReason: null, updatedAt: '2026-12-16T08:30:00.000Z',
    },
    {
      id: 'TASK-172', topicId: 't-v13', topicTitle: 'v1.3.0 예정 작업', title: '작업 트리 노드 메모',
      ai: 'deepseek', status: 'hold', rawStatus: '보류', dependsOn: ['TASK-163'], priority: '낮음',
      taskPath: null, reportPath: null, isDraft: true, holdReason: '사용자 결정 대기 — 대주제 단위 메모 필요 여부', updatedAt: '2026-12-16T08:00:00.000Z',
    },
  ],
};
