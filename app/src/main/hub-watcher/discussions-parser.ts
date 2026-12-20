/**
 * TASK-260 REQ-2 (DEC-430, Q-281:1): 작업 트리 `논의·안건` 탭용 순수 파서.
 * DECISION_LOG.md / DECISION_ARCHIVE.md 의 `| DEC-NNN | 제목 | 확정 내용 | 이유 |` 표와
 * HEAD_STATE.md 의 예약·미결 안건을 읽어 요약 지표·앞으로 논의할 것·버전별 확정 결정 그룹으로 정리한다.
 * 입력이 null/빈 문자열/깨진 행이어도 예외를 던지지 않는다. 파일 I/O 없음(호출자가 문자열을 넘긴다).
 */
import { tableCells, taskIds } from './markdown';

export type DiscussionKind = 'open-question' | 'reserved-discussion' | 'draft-pending';

export interface DiscussionUpcomingItem {
  readonly id: string;
  readonly title: string;
  readonly targetVersion: string | null;
  readonly kind: DiscussionKind;
  readonly summary: string;
  readonly sourcePath: string;
}

export interface DiscussionDecisionItem {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly rationale: string;
  readonly version: string;
  readonly archived: boolean;
  readonly relatedTasks: readonly string[];
  readonly relatedQuestions: readonly string[];
}

export interface DiscussionVersionGroup {
  readonly version: string;
  readonly count: number;
  readonly items: readonly DiscussionDecisionItem[];
}

export interface DiscussionsSummary {
  readonly upcomingCount: number;
  readonly decidedTotal: number;
  readonly latestVersion: string | null;
}

export interface ProjectDiscussions {
  readonly summary: DiscussionsSummary;
  readonly upcoming: readonly DiscussionUpcomingItem[];
  readonly groups: readonly DiscussionVersionGroup[];
}

export interface ParseDiscussionsInput {
  readonly decisionLog?: string | null;
  readonly decisionArchive?: string | null;
  readonly headState?: string | null;
  readonly statusText?: string | null;
}

export const OTHER_GROUP_LABEL = '초기/기타';
const LOG_PATH = '_ai_hub/00_plan/DECISION_LOG.md';
const HEAD_STATE_PATH = '_ai_hub/00_plan/HEAD_STATE.md';
const STATUS_PATH = '_ai_hub/00_plan/STATUS.md';
const SUMMARY_MAX = 200;
const MAX_LINE_LENGTH = 1_024;

interface RawRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly rationale: string;
}

type Ver = { readonly major: number; readonly minor: number; readonly patch: number };

function clean(text: string): string {
  return text.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
}

function clip(text: string, max = SUMMARY_MAX): string {
  const value = clean(text);
  return value.length <= max ? value : value.slice(0, max - 1).trimEnd() + '…';
}

/** 앱 버전(`1.5.0`, `v1.3.0`)만 고른다. `C-02 3.0.0` 같은 계약 버전·`rev-37`은 건너뛴다. */
function findVersion(text: string): Ver | null {
  const re = /(?<![\w.-])v?(\d{1,2})\.(\d{1,2})\.(\d{1,2})(?:\.\d{1,2})?(?![\w.]*\d)/g;
  for (const match of text.matchAll(re)) {
    const before = text.slice(Math.max(0, match.index - 8), match.index);
    if (/C-\d+\s*$/i.test(before)) continue;
    const major = Number(match[1]);
    if (major < 1 || major > 9) continue;
    return { major, minor: Number(match[2]), patch: Number(match[3]) };
  }
  return null;
}

function groupLabel(v: Ver): string {
  return v.minor >= 4 ? `${v.major}.${v.minor}.0` : `${v.major}.${v.minor}.x`;
}

function compareVer(a: Ver, b: Ver): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function labelToVer(label: string): Ver | null {
  const m = /^(\d+)\.(\d+)\.(\d+|x)$/.exec(label);
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: m[3] === 'x' ? 99 : Number(m[3]) } : null;
}

function parseDecisionRows(text: string | null | undefined): RawRow[] {
  const rows: RawRow[] = [];
  if (!text) return rows;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.slice(0, MAX_LINE_LENGTH);
    if (!/^\s*\|\s*`?DEC-\d+`?\s*\|/.test(line)) continue;
    const cells = tableCells(line);
    const id = /^DEC-\d+$/.exec(cells[0] ?? '')?.[0];
    if (!id || cells.length < 2) continue;
    rows.push({ id, title: cells[1] ?? '', body: cells[2] ?? '', rationale: cells.slice(3).join(' ') });
  }
  return rows;
}

function toDecision(row: RawRow, version: string, archived: boolean): DiscussionDecisionItem {
  const all = `${row.title} ${row.body} ${row.rationale}`;
  return {
    id: row.id,
    title: clean(row.title),
    summary: clip(row.body || row.rationale),
    rationale: clip(row.rationale, 400),
    version,
    archived,
    relatedTasks: taskIds(all).slice(0, 12),
    relatedQuestions: [...new Set(all.match(/\bQ-\d+(?::\d+)?(?![\w-])/g) ?? [])].slice(0, 12),
  };
}

function kindOf(id: string, title: string): DiscussionKind {
  if (/^Q-/.test(id)) return 'open-question';
  return /초안/.test(title) ? 'draft-pending' : 'reserved-discussion';
}

const RESERVED_FEATURE_RE = /예약\s*(?:메시지|메세지|전송|자동\s*전송|송신|칩|큐|문자|보류)/g;
const EXPLICIT_RESERVED_RE = /논의\s*예약|안건\s*예약|착수\s*예약|선행\s*예약|재시작\s*후\s*논의|재시작\s*이후\s*(?:착수|논의)|추후\s*논의|논의\s*안건\s*예약/;
const CLOSED_DECISION_RE = /검수완료|확정\s*완료|미결\s*0\s*건|마감|구현\s*완료|수정\s*완료/;

function hasClosedDecision(text: string): boolean {
  const sanitized = clean(text).replace(RESERVED_FEATURE_RE, ' ');
  if (!CLOSED_DECISION_RE.test(sanitized)) return false;
  // "수정 완료 후 추후 논의"처럼 미래 예약 문구가 함께 있으면 종결로 오탐하지 않는다.
  if (EXPLICIT_RESERVED_RE.test(sanitized)) return false;
  return true;
}

function isExplicitReservedTitle(title: string): boolean {
  const sanitized = clean(title).replace(RESERVED_FEATURE_RE, ' ');
  if (hasClosedDecision(sanitized)) return false;
  if (EXPLICIT_RESERVED_RE.test(sanitized)) return true;
  return /미결/.test(sanitized);
}

function upcomingFromLog(rows: readonly RawRow[], latestShipped: Ver | null): DiscussionUpcomingItem[] {
  const out: DiscussionUpcomingItem[] = [];
  let inheritedVer: Ver | null = null;
  for (const row of rows) {
    const titleVer = findVersion(row.title);
    if (titleVer) inheritedVer = titleVer;
    if (!isExplicitReservedTitle(row.title)) continue;
    const bodyHead = clean(row.body.slice(0, 300)).replace(RESERVED_FEATURE_RE, ' ');
    if (hasClosedDecision(bodyHead)) continue;
    const targetVer = titleVer ?? findVersion(row.body.slice(0, 300)) ?? inheritedVer;
    const kind = kindOf(row.id, row.title);
    if (kind !== 'open-question' && latestShipped && targetVer && compareVer(targetVer, latestShipped) < 0) continue;
    out.push({
      id: row.id,
      title: clean(row.title),
      targetVersion: targetVer ? groupLabel(targetVer) : null,
      kind,
      summary: clip(row.body),
      sourcePath: LOG_PATH,
    });
  }
  return out;
}

/** HEAD_STATE: `[착수 시 함께 논의 (`DEC-428`)]` 같은 예약 항목과 미결 Q 줄을 읽는다. */
function upcomingFromHeadState(text: string | null | undefined, latestShipped: Ver | null): DiscussionUpcomingItem[] {
  const out: DiscussionUpcomingItem[] = [];
  if (!text) return out;
  let currentVersion: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.slice(0, MAX_LINE_LENGTH);
    const heading = /`(\d+\.\d+\.\d+)`\s*\(`(?:MAJOR|MINOR|PATCH)`/.exec(line);
    if (heading) currentVersion = heading[1]!;
    const bracket = /\[([^\[\]]*)\]/g;
    const reserved = Array.from(line.matchAll(bracket), (match) => match[1]!)
      .filter((label) => {
        const sanitized = label.replace(RESERVED_FEATURE_RE, ' ');
        return /착수|논의|예약/.test(sanitized);
      })
      .map((label) => /\(`?(DEC-\d+)`?\)$/.exec(label))
      .find((match) => match !== null);
    if (reserved && !hasClosedDecision(line)) {
      const targetVer = currentVersion ? labelToVer(currentVersion) : null;
      const kind: DiscussionKind = /초안/.test(line) ? 'draft-pending' : 'reserved-discussion';
      if (!(latestShipped && targetVer && compareVer(targetVer, latestShipped) < 0)) {
        const body = line.replace(/^\s*[-*]\s*/, '').replace(/\[[^\]]*\]\s*/, '');
        out.push({
          id: reserved[1]!,
          title: clip(body.split(/[—:]/)[0] ?? body, 80),
          targetVersion: currentVersion,
          kind,
          summary: clip(body),
          sourcePath: HEAD_STATE_PATH,
        });
      }
    }
    const open = /^\s*[-*]/.test(line) ? /\b(Q-\d+)\b/.exec(line) : null;
    if (open && /미결|답변\s*대기/.test(line.slice(open.index + open[0].length)) && !/미결\s*0\s*건/.test(line)) {
      const body = line.replace(/^\s*[-*]\s*/, '');
      out.push({ id: open[1]!, title: clip(body, 80), targetVersion: currentVersion, kind: 'open-question', summary: clip(body), sourcePath: HEAD_STATE_PATH });
    }
  }
  return out;
}

function openQuestionsFromStatus(text: string | null | undefined): DiscussionUpcomingItem[] {
  const out: DiscussionUpcomingItem[] = [];
  if (!text) return out;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.slice(0, MAX_LINE_LENGTH);
    const cells = tableCells(line);
    const id = /^Q-\d+$/.exec(cells[0] ?? '')?.[0];
    if (!id || !/미결|대기/.test(cells.slice(1).join(' '))) continue;
    out.push({ id, title: clip(cells[1] ?? id, 80), targetVersion: null, kind: 'open-question', summary: clip(cells.slice(1).join(' ')), sourcePath: STATUS_PATH });
  }
  return out;
}

function buildGroups(logRows: readonly RawRow[], archiveRows: readonly RawRow[]): DiscussionVersionGroup[] {
  const seen = new Set<string>();
  const buckets = new Map<string, DiscussionDecisionItem[]>();
  const push = (item: DiscussionDecisionItem): void => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    const list = buckets.get(item.version) ?? [];
    list.push(item);
    buckets.set(item.version, list);
  };
  let inherited = OTHER_GROUP_LABEL;
  for (const row of logRows) {
    const ver = findVersion(row.title);
    if (ver) inherited = groupLabel(ver);
    push(toDecision(row, inherited, false)); // 버전 표기가 없는 행은 직전 행(시간순)의 버전을 따른다
  }
  for (const row of archiveRows) {
    const ver = findVersion(row.title);
    push(toDecision(row, ver ? groupLabel(ver) : OTHER_GROUP_LABEL, true));
  }
  const groups = [...buckets.entries()].map(([version, list]) => ({
    version,
    count: list.length,
    items: [...list].sort((a, b) => Number(b.id.slice(4)) - Number(a.id.slice(4))),
  }));
  return groups.sort((a, b) => {
    const va = labelToVer(a.version);
    const vb = labelToVer(b.version);
    if (va && vb) return compareVer(vb, va);
    return va ? -1 : vb ? 1 : 0;
  });
}

export function parseProjectDiscussions(input: ParseDiscussionsInput = {}): ProjectDiscussions {
  try {
    const logRows = parseDecisionRows(input.decisionLog);
    const archiveRows = parseDecisionRows(input.decisionArchive);
    const groups = buildGroups(logRows, archiveRows);

    let latestShipped: Ver | null = null;
    for (const row of archiveRows) {
      const ver = findVersion(row.title);
      if (ver && (!latestShipped || compareVer(ver, latestShipped) > 0)) {
        latestShipped = ver;
      }
    }
    let inheritedForShipped: Ver | null = null;
    for (const row of logRows) {
      const titleVer = findVersion(row.title);
      if (isExplicitReservedTitle(row.title)) continue;
      if (titleVer) inheritedForShipped = titleVer;
      const ver = titleVer ?? inheritedForShipped;
      if (ver && (!latestShipped || compareVer(ver, latestShipped) > 0)) {
        latestShipped = ver;
      }
    }
    const latestLabel = latestShipped ? groupLabel(latestShipped) : (groups.find((g) => labelToVer(g.version) !== null)?.version ?? null);

    const merged = new Map<string, DiscussionUpcomingItem>();
    for (const item of [...upcomingFromLog(logRows, latestShipped), ...upcomingFromHeadState(input.headState, latestShipped), ...openQuestionsFromStatus(input.statusText)]) {
      const prev = merged.get(item.id);
      // 같은 안건이 여러 곳에 있으면 결정 로그(정본)를 쓰되, 비어 있는 목표 버전만 HEAD_STATE에서 보충한다.
      if (!prev) merged.set(item.id, item);
      else if (!prev.targetVersion && item.targetVersion) merged.set(item.id, { ...prev, targetVersion: item.targetVersion });
    }
    const upcoming = [...merged.values()].sort((a, b) => {
      const rank = (k: DiscussionKind): number => (k === 'open-question' ? 0 : 1);
      return rank(a.kind) - rank(b.kind) || a.id.localeCompare(b.id, 'en', { numeric: true });
    });

    return {
      summary: {
        upcomingCount: upcoming.length,
        decidedTotal: groups.reduce((sum, g) => sum + g.count, 0),
        latestVersion: latestLabel,
      },
      upcoming,
      groups,
    };
  } catch {
    return { summary: { upcomingCount: 0, decidedTotal: 0, latestVersion: null }, upcoming: [], groups: [] };
  }
}
