export const PROJECT_ORDER_STORAGE_KEY = 'aistro:project-order:v1';

export function loadProjectOrder(storage?: Pick<Storage, 'getItem'> | null): readonly string[] {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem(PROJECT_ORDER_STORAGE_KEY);
    const ids: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(ids) && ids.every((id) => typeof id === 'string') ? ids : [];
  } catch {
    return [];
  }
}

export function saveProjectOrder(ids: readonly string[], storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    // 저장소를 쓸 수 없어도 현재 화면 순서는 유지한다.
  }
}

export function applyProjectOrder<T extends { readonly id: string }>(
  projects: readonly T[],
  orderIds: readonly string[],
): readonly T[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const ordered: T[] = [];
  for (const id of orderIds) {
    const project = byId.get(id);
    if (!project) continue;
    ordered.push(project);
    byId.delete(id);
  }
  return [...ordered, ...byId.values()];
}

export function reorderProjectIds(
  ids: readonly string[],
  fromId: string,
  toId: string,
  position: 'before' | 'after' = 'before',
): readonly string[] {
  if (fromId === toId || !ids.includes(fromId) || !ids.includes(toId)) return ids;
  const ordered = ids.filter((id) => id !== fromId);
  ordered.splice(ordered.indexOf(toId) + (position === 'after' ? 1 : 0), 0, fromId);
  return ordered;
}

export function moveProjectIdByDelta(ids: readonly string[], id: string, delta: -1 | 1): readonly string[] {
  const index = ids.indexOf(id);
  const neighbor = ids[index + delta];
  if (index === -1 || neighbor === undefined) return ids;
  return reorderProjectIds(ids, id, neighbor, delta === -1 ? 'before' : 'after');
}
