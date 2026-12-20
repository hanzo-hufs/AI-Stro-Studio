/**
 * DEC-48(B-1) 잔디 히트맵 · 활동 요약 순수 함수.
 * 날짜 키는 로컬 `YYYY-MM-DD`(C-02 `ActivityEventRecord.day`와 같은 규칙).
 */

import type { CliId } from '../../../contracts/cli-adapter';
import type { ActivityDayBucket, ActivityEventRecord, ActivitySummaryResponse } from '../../../contracts/ipc-channels';
import { PLAN_CATALOG, cliToAi } from './wizard';

export const ACTIVITY_CLIS: readonly CliId[] = ['claude', 'codex', 'agy', 'copilot', 'deepseek', 'grok'];
export const HEATMAP_WEEKS = 26;

export type CliFilter = CliId | 'all';
export type HeatLevel = 0 | 1 | 2 | 3 | 4;

/** 필터를 걸면 AI별 일간 토큰을 알 수 없어 `tokens`가 null이 된다. */
export type HeatDay = Omit<ActivityDayBucket, 'tokens'> & { readonly tokens: number | null };

export interface HeatCell {
  readonly day: string;
  readonly count: number;
  readonly tokens: number | null;
  readonly byCli: Readonly<Record<CliId, number>>;
  readonly level: HeatLevel;
  /** 기준일 뒤의 날(마지막 주의 남은 칸). */
  readonly future: boolean;
}

export interface HeatmapGrid {
  /** 열(주, 오래된 것부터) → 행 7개(일~토). */
  readonly weeks: readonly (readonly HeatCell[])[];
  readonly months: readonly { readonly col: number; readonly label: string }[];
  readonly currentStreak: number;
  readonly longestStreak: number;
}

export function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

const parseDay = (key: string): Date => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
};

export function levelOf(count: number): HeatLevel {
  if (count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 9) return 3;
  return 4;
}

const emptyByCli = (): Record<CliId, number> => ({ claude: 0, codex: 0, agy: 0, copilot: 0, deepseek: 0, grok: 0 });

export function buildHeatmapGrid(days: readonly HeatDay[], endDate: Date, weeks: number = HEATMAP_WEEKS): HeatmapGrid {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const end = addDays(endDate, 0);
  const start = addDays(end, -end.getDay() - (weeks - 1) * 7);

  const columns = Array.from({ length: weeks }, (_, col) =>
    Array.from({ length: 7 }, (_, row): HeatCell => {
      const date = addDays(start, col * 7 + row);
      const key = dayKey(date);
      const future = date > end;
      const hit = future ? undefined : byDay.get(key);
      const count = hit?.count ?? 0;
      return { day: key, count, tokens: hit ? hit.tokens : 0, byCli: hit?.byCli ?? emptyByCli(), level: levelOf(count), future };
    }),
  );

  const months: { col: number; label: string }[] = [];
  let lastMonth = -1;
  columns.forEach((week, col) => {
    const month = parseDay(week[0]!.day).getMonth();
    if (month !== lastMonth) months.push({ col, label: `${month + 1}월` });
    lastMonth = month;
  });
  // 첫 달이 한 열뿐이면 다음 달 라벨과 겹치므로 생략한다.
  if (months.length > 1 && months[1]!.col - months[0]!.col < 2) months.shift();

  return { weeks: columns, months, ...streaks(columns.flat().filter((c) => !c.future)) };
}

/** 연속 작업 일수(그리드 기간 안). 오늘 기록이 아직 없으면 어제까지 이어진 것을 현재 연속으로 본다. */
function streaks(cells: readonly HeatCell[]): { currentStreak: number; longestStreak: number } {
  let run = 0;
  let longest = 0;
  for (const cell of cells) {
    run = cell.count > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const tail = cells[cells.length - 1]?.count === 0 ? cells.slice(0, -1) : cells;
  let current = 0;
  for (let i = tail.length - 1; i >= 0 && tail[i]!.count > 0; i -= 1) current += 1;
  return { currentStreak: current, longestStreak: longest };
}

/** 키보드 이동: `delta`일 옮긴 날짜. 그리드 밖이나 미래로는 나가지 않는다. */
export function moveDay(grid: HeatmapGrid, day: string, delta: number): string {
  const next = dayKey(addDays(parseDay(day), delta));
  return grid.weeks.some((w) => w.some((c) => c.day === next && !c.future)) ? next : day;
}

/** AI 필터를 잔디 강도와 타임라인에 적용한다(타임라인은 최신순). */
export function filterActivity(
  summary: ActivitySummaryResponse,
  { cliFilter }: { readonly cliFilter: CliFilter },
): { readonly days: readonly HeatDay[]; readonly recent: readonly ActivityEventRecord[] } {
  const recent = [...summary.recent].filter((e) => cliFilter === 'all' || e.cli === cliFilter).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (cliFilter === 'all') return { days: summary.days, recent };
  const days = summary.days.map((d): HeatDay => {
    const count = d.byCli[cliFilter] ?? 0;
    return { day: d.day, count, tokens: null, byCli: { ...emptyByCli(), [cliFilter]: count } };
  });
  return { days, recent };
}

/** `950` · `12.4K` · `1.2M`. */
export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 1000) return String(Math.round(tokens));
  const short = (n: number) => String(Math.round(n * 10) / 10);
  // 999_950 이상은 반올림하면 "1000K"가 되므로 M 단위로 올린다.
  return tokens < 999_950 ? `${short(tokens / 1000)}K` : `${short(tokens / 1_000_000)}M`;
}

export const cliLabel = (cli: CliId): string => PLAN_CATALOG[cliToAi(cli)].label;

/** 셀 상세 한 줄: `2026-12-14 · 8건 · 42.1K 토큰 · Claude 4 · Codex 3 · Copilot 1`. */
export function dayDetail(cell: HeatCell): string {
  const parts = [cell.day, `${cell.count}건`];
  if (cell.tokens !== null && cell.tokens > 0) parts.push(`${formatCompactTokens(cell.tokens)} 토큰`);
  for (const cli of ACTIVITY_CLIS) if (cell.byCli[cli] > 0) parts.push(`${cliLabel(cli)} ${cell.byCli[cli]}`);
  return parts.join(' · ');
}
