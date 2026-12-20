export const INSPECTOR_SECTION_IDS = [
  'dispatch',
  'memo',
  'queue',
  'contracts',
  'approvals',
  'outputs',
] as const;

export type InspectorSectionId = (typeof INSPECTOR_SECTION_IDS)[number];
export type InspectorCollapsedMap = Readonly<Partial<Record<InspectorSectionId, boolean>>>;

export const INSPECTOR_COLLAPSED_STORAGE_KEY = 'ai-stro.inspector.collapsed.v1';

export function defaultInspectorCollapsed(): InspectorCollapsedMap {
  return {};
}

export function deserializeInspectorCollapsed(raw: string | null): InspectorCollapsedMap {
  if (!raw) return defaultInspectorCollapsed();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultInspectorCollapsed();
    const next: Partial<Record<InspectorSectionId, boolean>> = {};
    for (const id of INSPECTOR_SECTION_IDS) {
      if ((parsed as Record<string, unknown>)[id] === true) next[id] = true;
    }
    return next;
  } catch {
    return defaultInspectorCollapsed();
  }
}

export function serializeInspectorCollapsed(collapsed: InspectorCollapsedMap): string {
  const next: Partial<Record<InspectorSectionId, boolean>> = {};
  for (const id of INSPECTOR_SECTION_IDS) {
    if (collapsed[id] === true) next[id] = true;
  }
  return JSON.stringify(next);
}

export function toggleInspectorSection(collapsed: InspectorCollapsedMap, id: InspectorSectionId): InspectorCollapsedMap {
  return collapsed[id] === true ? { ...collapsed, [id]: false } : { ...collapsed, [id]: true };
}

export interface InspectorTocItem {
  readonly id: InspectorSectionId;
  readonly label: string;
  readonly count: number;
  readonly warningCount: number;
}

export const STARTED_QUEUE_STATUSES: ReadonlySet<string> = new Set([
  '진행중', '진행 중', '착수', '작업 중', '초안 작성 중', '보고수신', 'IN_PROGRESS', 'DRAFT',
]);

export function splitSessionQueue<T extends { readonly status: string }>(items: readonly T[]): {
  readonly active: readonly T[];
  readonly waiting: readonly T[];
} {
  const active: T[] = [];
  const waiting: T[] = [];
  for (const item of items) {
    if (STARTED_QUEUE_STATUSES.has(item.status.trim())) active.push(item);
    else waiting.push(item);
  }
  return { active, waiting };
}

export function buildInspectorToc(
  counts: Readonly<Record<InspectorSectionId, number>>,
  warnings: Readonly<Partial<Record<InspectorSectionId, number>>> = {},
): readonly InspectorTocItem[] {
  const labels: Readonly<Record<InspectorSectionId, string>> = {
    dispatch: '새 지시서 배정',
    queue: '세션 대기열',
    contracts: '계약서 감시',
    approvals: '민감 게이트 · 승격',
    outputs: '산출물',
    memo: '아이디어 메모',
  };
  return INSPECTOR_SECTION_IDS.map((id) => ({
    id,
    label: labels[id],
    count: counts[id],
    warningCount: warnings[id] ?? 0,
  }));
}
