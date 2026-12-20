export interface SessionFindMatch {
  readonly itemId: string;
  readonly itemKind: 'user' | 'assistant';
  readonly occurrence: number;
  readonly start: number;
  readonly end: number;
}

export interface SessionFindDocumentItem {
  readonly id: string;
  readonly kind: 'user' | 'assistant';
  readonly text: string;
}

export function findSessionMatches(query: string, items: readonly SessionFindDocumentItem[]): readonly SessionFindMatch[] {
  if (query.length === 0) return [];
  const needle = query.toLocaleLowerCase();
  const matches: SessionFindMatch[] = [];
  for (const item of items) {
    const haystack = item.text.toLocaleLowerCase();
    let from = 0;
    let occurrence = 0;
    while (from < haystack.length) {
      const start = haystack.indexOf(needle, from);
      if (start < 0) break;
      matches.push({ itemId: item.id, itemKind: item.kind, occurrence, start, end: start + needle.length });
      occurrence += 1;
      from = start + Math.max(1, needle.length);
    }
  }
  return matches;
}

export function nextSessionFindIndex(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0) return direction === 1 ? 0 : total - 1;
  return (current + direction + total) % total;
}
