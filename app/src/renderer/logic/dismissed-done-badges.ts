export const DISMISSED_DONE_BADGES_KEY = 'ai-stro:office:dismissed-done-badges:v1';
export const DISMISSED_DONE_BADGES_LIMIT = 200;

export type DismissedDoneBadge = readonly [botKey: string, taskId: string];

export function dismissedBadgeKey(botKey: string, taskId: string): string {
  return `${botKey}\u0000${taskId}`;
}

export function parseDismissedDoneBadges(raw: string | null): readonly DismissedDoneBadge[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: DismissedDoneBadge[] = [];
    for (const item of parsed) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      if (typeof item[0] !== 'string' || typeof item[1] !== 'string') continue;
      if (item[0] && item[1]) result.push([item[0], item[1]]);
    }
    return result.slice(-DISMISSED_DONE_BADGES_LIMIT);
  } catch {
    return [];
  }
}

export function addDismissedDoneBadge(
  items: readonly DismissedDoneBadge[],
  botKey: string,
  taskId: string,
): readonly DismissedDoneBadge[] {
  const key = dismissedBadgeKey(botKey, taskId);
  const next = items.filter((item) => dismissedBadgeKey(item[0], item[1]) !== key);
  next.push([botKey, taskId]);
  return next.slice(-DISMISSED_DONE_BADGES_LIMIT);
}

export function isDismissedDoneBadge(
  items: readonly DismissedDoneBadge[],
  botKey: string,
  taskId: string,
): boolean {
  const key = dismissedBadgeKey(botKey, taskId);
  return items.some((item) => dismissedBadgeKey(item[0], item[1]) === key);
}
