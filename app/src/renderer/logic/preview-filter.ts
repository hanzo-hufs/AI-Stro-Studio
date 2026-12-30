/**
 * TASK-586: 산출물 파일 서식(PreviewKind) 필터 — PC·태블릿·모바일 공용 순수 함수.
 * 서식은 `sourceKind(entry.source)` 기준이며 DOM·외부 패키지에 의존하지 않는다.
 */

import type { PreviewEntry } from '../../../contracts/ipc-channels';
import type { PreviewKind } from '../../../contracts/preview-viewer';
import { previewKindLabel, sourceKind } from '../preview/registry';

export type PreviewFormatFilterValue = 'all' | PreviewKind;

export interface PreviewFormatOption {
  readonly kind: PreviewKind;
  readonly label: string;
  readonly count: number;
}

/** 자주 보는 서식 우선 표시 순서. 목록에 없는 kind는 뒤로 간다. */
const FORMAT_ORDER: readonly PreviewKind[] = ['web', 'image', 'markdown', 'pdf', 'document', 'spreadsheet', 'code', 'text', 'diagram', 'audio', 'video', 'model3d', 'apk'];

function orderIndex(kind: PreviewKind): number {
  const i = FORMAT_ORDER.indexOf(kind);
  return i === -1 ? FORMAT_ORDER.length : i;
}

export function collectPreviewFormatOptions(entries: readonly PreviewEntry[]): readonly PreviewFormatOption[] {
  const counts = new Map<PreviewKind, number>();
  for (const entry of entries) {
    const kind = sourceKind(entry.source);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, label: previewKindLabel(kind), count }))
    .sort((a, b) => orderIndex(a.kind) - orderIndex(b.kind));
}

export function filterPreviewsByFormat(entries: readonly PreviewEntry[], format: PreviewFormatFilterValue): readonly PreviewEntry[] {
  if (format === 'all') return entries;
  return entries.filter((entry) => sourceKind(entry.source) === format);
}

export function resolveActivePreviewFormat(entries: readonly PreviewEntry[], selected: PreviewFormatFilterValue): PreviewFormatFilterValue {
  if (selected === 'all') return 'all';
  return entries.some((entry) => sourceKind(entry.source) === selected) ? selected : 'all';
}
