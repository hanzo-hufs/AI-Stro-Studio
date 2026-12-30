/**
 * TASK-086: 라이브러리 목록의 날짜 → 부서 분류(순수 함수). `now`·시간대는 인자로 받아 실제 시계에 의존하지 않는다.
 * 계약(PreviewEntry)은 바꾸지 않는다: 부서는 경로(`_ai_hub/<ai>/`)·지시서 번호·역할 목록으로 화면에서 계산하고, 모르면 `출처 미상`.
 */

import type { PreviewEntry } from '../../../contracts/ipc-channels';
import type { PreviewSource } from '../../../contracts/preview-viewer';
import { PLAN_CATALOG, cliToAi, type AiKey } from './wizard';
import type { DispatchRole } from './dispatch';

export const UNKNOWN_DEPT_KEY = 'unknown';
export const UNKNOWN_DEPT_LABEL = '출처 미상';
export const UNKNOWN_DAY_KEY = 'unknown-day';
export const UNKNOWN_DAY_LABEL = '날짜 미상';

/** TASK-641: 배지 표시 상한(999 초과는 `999+`) · 모바일·태블릿 원격 라이브러리 최신 슬라이스 기본 건수. */
export const LIBRARY_BADGE_CAP = 999;
export const REMOTE_LIBRARY_MAX_ENTRIES = 100;

/** 건수 배지 문자열. 0 이하는 `'0'`, 999 초과는 `'999+'`, 그 외는 내림 정수 문자열. */
export function formatLibraryCount(count: number): string {
  if (Number.isNaN(count) || count <= 0) return '0';
  const whole = Math.floor(count);
  return whole > LIBRARY_BADGE_CAP ? `${LIBRARY_BADGE_CAP}+` : String(whole);
}

export interface RemoteLibrarySlice {
  /** 최신순으로 자른 최대 `maxCount`건. */
  readonly entries: readonly PreviewEntry[];
  readonly totalCount: number;
  readonly visibleCount: number;
  readonly hiddenCount: number;
  readonly hasMore: boolean;
  readonly badgeLabel: string;
}

/** 원격(모바일·태블릿) 라이브러리용 순수 슬라이스. `detectedAt` 내림차순(같으면 입력 순서)으로 최대 `maxCount`건만 남긴다. */
export function sliceRemoteLibraryEntries(entries: readonly PreviewEntry[], maxCount: number = REMOTE_LIBRARY_MAX_ENTRIES): RemoteLibrarySlice {
  const limit = Number.isFinite(maxCount) && maxCount > 0 ? Math.floor(maxCount) : 0;
  const ranked = entries
    .map((entry, index) => {
      const ms = Date.parse(entry.detectedAt);
      return { entry, index, ms: Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY };
    })
    .sort((a, b) => (b.ms === a.ms ? a.index - b.index : b.ms > a.ms ? 1 : -1));
  const visible = ranked.slice(0, limit).map((r) => r.entry);
  const totalCount = entries.length;
  const visibleCount = visible.length;
  const hiddenCount = totalCount - visibleCount;
  return { entries: visible, totalCount, visibleCount, hiddenCount, hasMore: hiddenCount > 0, badgeLabel: formatLibraryCount(totalCount) };
}

const DAY_MS = 86_400_000;
const AI_FOLDERS: ReadonlySet<string> = new Set(['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok']);

export interface LibraryContext {
  /** 기준 시각(ms). 호출부가 `Date.now()`를 넘긴다. */
  readonly now: number;
  /** UTC에 더하면 로컬 시각이 되는 분(예: KST 540). 호출부는 `-new Date().getTimezoneOffset()`. */
  readonly utcOffsetMinutes: number;
  readonly roles: readonly DispatchRole[];
  /** 지시서 번호 → 담당 AI(화면이 이미 가진 작업·대기열 정보). */
  readonly taskAi: Readonly<Record<string, AiKey>>;
  readonly newPaths: ReadonlySet<string>;
}

export interface LibraryItem {
  readonly id: string;
  readonly source: PreviewSource;
  readonly fileName: string;
  readonly folder: string;
  readonly fullPath: string;
  readonly taskId: string | null;
  /** `HH:mm`(로컬). 시각을 읽을 수 없으면 빈 문자열. */
  readonly time: string;
  readonly isNew: boolean;
}

export interface LibraryDeptGroup {
  readonly key: string;
  readonly label: string;
  readonly items: readonly LibraryItem[];
}

export interface LibraryDayGroup {
  readonly key: string;
  readonly label: string;
  readonly departments: readonly LibraryDeptGroup[];
}

export interface LibraryDeptOption {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

export interface LibraryView {
  readonly days: readonly LibraryDayGroup[];
  /** 필터 선택지(필터 적용 전 전체 기준). */
  readonly departments: readonly LibraryDeptOption[];
  readonly total: number;
}

export function sourceId(s: PreviewSource): string {
  return s.type === 'file' ? s.path : s.url;
}

/** `_ai_hub/<ai>/...` 경로에서 출처 AI를 읽는다(구분자 `\`·`/` 모두, 절대 경로 가능). 아니면 null. */
export function aiFromPath(path: string): AiKey | null {
  const parts = path.split(/[\\/]+/);
  const at = parts.lastIndexOf('_ai_hub');
  if (at < 0) return null;
  const next = parts[at + 1]?.toLowerCase();
  return next !== undefined && AI_FOLDERS.has(next) ? (next as AiKey) : null;
}

export interface DeptRef {
  readonly key: string;
  readonly label: string;
}

/** 출처 AI → 부서. 부서가 하나뿐이면 부서 이름, 여럿이거나 없으면 AI 이름. */
function deptOfAi(ai: AiKey, roles: readonly DispatchRole[]): DeptRef {
  const depts = [...new Set(roles.filter((r) => cliToAi(r.cli) === ai).map((r) => r.dept.trim()).filter((d) => d !== ''))];
  if (depts.length === 1) return { key: `dept:${depts[0]}`, label: depts[0]! };
  return { key: `ai:${ai}`, label: PLAN_CATALOG[ai].label };
}

export function departmentOf(entry: PreviewEntry, roles: readonly DispatchRole[], taskAi: Readonly<Record<string, AiKey>>): DeptRef {
  const fromPath = entry.source.type === 'file' ? aiFromPath(entry.source.path) : null;
  const fromTask = entry.sourceTaskId !== null ? (Object.prototype.hasOwnProperty.call(taskAi, entry.sourceTaskId) ? taskAi[entry.sourceTaskId]! : null) : null;
  const ai = fromPath ?? fromTask;
  return ai === null ? { key: UNKNOWN_DEPT_KEY, label: UNKNOWN_DEPT_LABEL } : deptOfAi(ai, roles);
}

/** 파일 이름과 폴더로 나눈다. 웹 시안은 주소 전체를 이름으로, 폴더는 비운다. */
export function splitPath(source: PreviewSource): { readonly fileName: string; readonly folder: string; readonly fullPath: string } {
  if (source.type !== 'file') return { fileName: source.url, folder: '', fullPath: source.url };
  const path = source.path;
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (cut < 0) return { fileName: path, folder: '', fullPath: path };
  return { fileName: path.slice(cut + 1) || path, folder: path.slice(0, cut), fullPath: path };
}

/** 긴 폴더 경로는 앞을 줄이고 끝(가까운 폴더)을 남긴다. */
export function shortenFolder(folder: string, max = 36): string {
  return folder.length <= max ? folder : `…${folder.slice(folder.length - (max - 1))}`;
}

export function libraryKindPriority(kind: string): number {
  if (kind === 'web' || kind === 'pdf') return 0;
  if (kind === 'image' || kind === 'model3d') return 1;
  if (kind === 'markdown') return 2;
  return 1;
}

interface LocalParts {
  readonly dayNumber: number;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly time: string;
}

function localParts(ms: number, utcOffsetMinutes: number): LocalParts | null {
  if (!Number.isFinite(ms)) return null;
  const shifted = ms + utcOffsetMinutes * 60_000;
  const d = new Date(shifted);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    dayNumber: Math.floor(shifted / DAY_MS),
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  };
}

function dayLabel(p: LocalParts, today: LocalParts | null): string {
  if (today !== null) {
    if (p.dayNumber === today.dayNumber) return '오늘';
    if (p.dayNumber === today.dayNumber - 1) return '어제';
  }
  const md = `${p.month}월 ${p.day}일`;
  return today !== null && p.year === today.year ? md : `${p.year}년 ${md}`;
}

/** 날짜(최신순) → 부서 그룹으로 나눈다. `deptFilter`가 선택지에 없으면 전체로 본다. */
export function buildLibrary(entries: readonly PreviewEntry[], ctx: LibraryContext, deptFilter: string | null = null): LibraryView {
  const today = localParts(ctx.now, ctx.utcOffsetMinutes);
  interface Row {
    readonly item: LibraryItem;
    readonly ms: number;
    readonly index: number;
    readonly dept: DeptRef;
    readonly dayKey: string;
    readonly dayNumber: number;
    readonly label: string;
  }
  const rows: Row[] = entries.map((entry, index) => {
    const ms = Date.parse(entry.detectedAt);
    const p = localParts(ms, ctx.utcOffsetMinutes);
    const { fileName, folder, fullPath } = splitPath(entry.source);
    const id = sourceId(entry.source);
    return {
      item: { id, source: entry.source, fileName, folder, fullPath, taskId: entry.sourceTaskId, time: p?.time ?? '', isNew: ctx.newPaths.has(id) },
      ms: p === null ? Number.NEGATIVE_INFINITY : ms,
      index,
      dept: departmentOf(entry, ctx.roles, ctx.taskAi),
      dayKey: p === null ? UNKNOWN_DAY_KEY : `d${p.dayNumber}`,
      dayNumber: p === null ? Number.NEGATIVE_INFINITY : p.dayNumber,
      label: p === null ? UNKNOWN_DAY_LABEL : dayLabel(p, today),
    };
  });
  // 최신 시각이 위, 같은 시각이면 입력 순서.
  rows.sort((a, b) => (b.ms === a.ms ? a.index - b.index : b.ms > a.ms ? 1 : -1));

  const counts = new Map<string, { label: string; count: number }>();
  for (const r of rows) {
    const c = counts.get(r.dept.key);
    if (c) c.count += 1;
    else counts.set(r.dept.key, { label: r.dept.label, count: 1 });
  }
  const departments: LibraryDeptOption[] = [...counts.entries()].map(([key, v]) => ({ key, label: v.label, count: v.count }));
  const activeFilter = deptFilter !== null && counts.has(deptFilter) ? deptFilter : null;

  const days: { key: string; label: string; depts: Map<string, { label: string; items: LibraryItem[] }> }[] = [];
  for (const r of rows) {
    if (activeFilter !== null && r.dept.key !== activeFilter) continue;
    let day = days.find((d) => d.key === r.dayKey);
    if (!day) {
      day = { key: r.dayKey, label: r.label, depts: new Map() };
      days.push(day);
    }
    const group = day.depts.get(r.dept.key);
    if (group) group.items.push(r.item);
    else day.depts.set(r.dept.key, { label: r.dept.label, items: [r.item] });
  }
  return {
    days: days.map((d) => ({
      key: d.key,
      label: d.label,
      departments: [...d.depts.entries()].map(([key, g]) => ({
        key,
        label: g.label,
        items: g.items
          .map((item, index) => ({ item, index, priority: libraryKindPriority(item.source.kind) }))
          .sort((a, b) => a.priority - b.priority || a.index - b.index)
          .map(({ item }) => item),
      })),
    })),
    departments,
    total: rows.length,
  };
}
