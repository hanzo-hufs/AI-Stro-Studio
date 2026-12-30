import type { AiId, ContractRef, HubEvent } from '../../../contracts/hub-events';
import { firstHeaderToken, headerFields, proseLines, tableCells, taskIdPattern, taskIds } from './markdown';

export interface StatusRow {
  readonly id: string;
  readonly ai: AiId | null;
  readonly state: string;
  readonly replacement: string | null;
  readonly replacementAi: AiId | null;
}

/** 열 개수가 머리글과 달라 읽지 못한 작업 행. */
export interface DroppedStatusRow {
  readonly id: string;
  readonly cells: number;
  readonly columns: number;
}

export interface StatusBoard {
  readonly rev: number | null;
  readonly rows: readonly StatusRow[];
  /** 읽지 못한 작업 행이 있을 때만 있다. */
  readonly dropped?: readonly DroppedStatusRow[];
}

export const CLOSED_TASK_STATUSES: ReadonlySet<string> = new Set(['검수완료', '취소됨', '대체됨']);

const archiveClosure = Symbol('archiveClosure');
interface ArchiveClosurePayload {
  readonly ids: ReadonlySet<string>;
  readonly statuses: ReadonlyMap<string, string>;
}
type ArchiveClosureUpdate = Extract<HubEvent, { type: 'status.changed' }> & {
  readonly [archiveClosure]: ArchiveClosurePayload;
};

// 기존 워처 콜백으로 내부 스냅샷을 전달한다. 이 값에는 작업 ID나 체이닝을 일으키는 전이가 없다.
export function archiveClosureUpdate(ids: ReadonlySet<string>, statuses?: ReadonlyMap<string, string>): HubEvent {
  const event: ArchiveClosureUpdate = {
    type: 'status.changed', taskId: 'STATUS_ARCHIVE.md', from: '', to: '', rev: 0,
    [archiveClosure]: { ids, statuses: statuses ?? new Map() },
  };
  return event;
}

export function archiveClosedTaskIds(event: HubEvent): ReadonlySet<string> | undefined {
  return isArchiveClosureUpdate(event) ? event[archiveClosure].ids : undefined;
}

export function archiveClosedStatuses(event: HubEvent): ReadonlyMap<string, string> | undefined {
  return isArchiveClosureUpdate(event) ? event[archiveClosure].statuses : undefined;
}

function isArchiveClosureUpdate(event: HubEvent): event is ArchiveClosureUpdate {
  return archiveClosure in event;
}

export interface RegisteredContract extends ContractRef {
  readonly status: '고정' | '변경중' | '폐기';
  readonly consumers: readonly string[];
}

export interface ContractRegistry {
  readonly rev: number | null;
  readonly entries: readonly RegisteredContract[];
}

function aiId(text: string | undefined): AiId | null {
  const id = /^(codex|claude|gemini|copilot|deepseek|grok)(?:$|\s|\()/i.exec(text ?? '')?.[1]?.toLowerCase();
  return (id as AiId | undefined) ?? null;
}

function revision(lines: readonly string[]): number | null {
  const fields = headerFields(lines);
  const values = [...fields].filter(([key]) => /리비전/.test(key));
  const raw = values.length === 1 ? values[0]![1] : '';
  const token = firstHeaderToken(raw) || unmarkRevision(raw);
  const match = /^rev-(\d+)$/.exec(token);
  const rev = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(rev) ? rev : null;
}

function unmarkRevision(raw: string): string {
  return /^`?rev-(\d+)`?/.exec(raw.trim())?.[0]?.replace(/`/g, '') ?? '';
}

function tableRows(lines: readonly string[], onDropped?: (cells: readonly string[], columns: readonly string[]) => void) {
  const rows: ReadonlyMap<string, string>[] = [];
  let columns: string[] = [];
  for (const line of lines) {
    const cells = tableCells(line);
    if (!cells.length) { columns = []; continue; }
    if (!columns.length) {
      columns = cells;
      continue;
    }
    if (/^-{2,}|^:-{2,}/.test(cells[0] ?? '')) continue;
    if (cells.length === columns.length) rows.push(new Map(columns.map((column, index) => [column, cells[index]!])));
    else onDropped?.(cells, columns);
  }
  return rows;
}

export function parseStatus(text: string): StatusBoard {
  const lines = proseLines(text);
  const rows: StatusRow[] = [];
  const dropped: DroppedStatusRow[] = [];
  for (const cells of tableRows(lines, (raw, columns) => {
    const id = raw[columns.indexOf('작업 ID')] ?? '';
    if (columns.includes('상태') && taskIdPattern.test(id)) dropped.push({ id, cells: raw.length, columns: columns.length });
  })) {
    const id = cells.get('작업 ID') ?? '';
    const stateCell = cells.get('상태') ?? '';
    if (!taskIdPattern.test(id) || !stateCell) continue;
    const rawState = stateCell.replace(/`/g, '');
    const stateToken = firstHeaderToken(stateCell) || rawState.trim().split(/\s+/)[0] || rawState;
    const replacement = rawState.startsWith('대체됨') ? taskIds(rawState)[0] ?? null : null;
    const replacementAi = aiId(/담당:\s*(\w+)/.exec(rawState)?.[1]);
    rows.push({ id, state: stateToken.startsWith('대체됨') ? '대체됨' : stateToken,
      ai: aiId(cells.get('담당 Body AI') ?? cells.get('담당 AI')), replacement, replacementAi });
  }
  return { rev: revision(lines), rows, ...(dropped.length > 0 ? { dropped } : {}) };
}

/** 읽지 못한 행을 Head·사용자가 고칠 수 있게 알리는 문장. 없으면 null. */
export function droppedRowsDetail(board: StatusBoard): string | null {
  const dropped = board.dropped ?? [];
  if (dropped.length === 0) return null;
  const sample = dropped.slice(0, 5).map((row) => `${row.id}(${row.cells}칸, 머리글 ${row.columns}칸)`).join(', ');
  const more = dropped.length > 5 ? ` 외 ${dropped.length - 5}건` : '';
  return `현황판 작업 행 ${dropped.length}건을 읽지 못했습니다: ${sample}${more}. 표의 칸 수를 머리글과 맞추고 셀 안의 세로줄은 \\|로 적으세요.`;
}

/** 리비전을 올리지 않고 새로 추가한 `발행됨` 행. 기존 행의 상태 전이는 리비전을 올려야만 인정한다. */
export function newlyIssuedRows(before: StatusBoard | undefined, after: StatusBoard): HubEvent[] {
  if (before === undefined || before.rev === null || before.rev !== after.rev) return [];
  const known = new Set(before.rows.map((row) => row.id));
  return statusChanges(before, after).filter((event) =>
    event.type === 'status.changed' && event.to === '발행됨' && !known.has(event.taskId));
}

export function statusChanges(before: StatusBoard | undefined, after: StatusBoard): HubEvent[] {
  if (after.rev === null) return [];
  const prior = new Map(before?.rows.map((row) => [row.id, row]));
  return after.rows.flatMap((row) => {
    const old = prior.get(row.id);
    if (old?.state === row.state && old.replacement === row.replacement && old.replacementAi === row.replacementAi) return [];
    return [{ type: 'status.changed', taskId: row.id, from: old?.state ?? null, to: row.state, rev: after.rev! }];
  });
}

export function parseContracts(text: string): ContractRegistry {
  const lines = proseLines(text);
  const entries: RegisteredContract[] = [];
  for (const row of tableRows(lines)) {
    const id = row.get('계약 ID') ?? '';
    const path = row.get('계약 파일') ?? '';
    const version = row.get('버전') ?? '';
    const sha256 = [...row].find(([key]) => key.startsWith('SHA-256'))?.[1].toLowerCase() ?? '';
    const status = row.get('상태') ?? [...row].find(([key]) => key.startsWith('상태 '))?.[1];
    if (!/^C-\d+$/.test(id) || !path || !version || !/^[a-f0-9]{64}$/.test(sha256)) continue;
    if (status !== '고정' && status !== '변경중' && status !== '폐기') continue;
    const consumers = taskIds([...row].find(([key]) => key.startsWith('소비 작업'))?.[1] ?? '');
    entries.push({ id, path, version, sha256, status, consumers });
  }
  return { rev: revision(lines), entries };
}

export function parseRoster(text: string) {
  const assignments = [];
  const budgets = [];
  for (const row of tableRows(proseLines(text))) {
    const ai = aiId(row.get('AI'));
    if (!ai) continue;
    const role = /^(Head|Body)(?=\s|\(|$)/.exec(row.get('지휘 직책') ?? '')?.[1];
    const dept = [...row].find(([key]) => key.startsWith('소속 부서'))?.[1];
    if (role && dept !== undefined) {
      assignments.push({ ai, role, departments: dept.split(',').map((item) => item.trim()).filter(Boolean),
        sessionName: [...row].find(([key]) => key.startsWith('표준 세션 이름'))?.[1] ?? null });
    }
    const plan = row.get('현재 요금제');
    if (plan) budgets.push({ ai, plan, share: row.get('권장 작업 비중') ?? null });
  }
  return { assignments, budgets };
}
