import type { AiId, ContractRef, HubEvent } from '../../../contracts/hub-events';
import { headerFields, proseLines, tableCells, taskIdPattern, taskIds } from './markdown';

export interface StatusRow {
  readonly id: string;
  readonly ai: AiId | null;
  readonly state: string;
  readonly replacement: string | null;
  readonly replacementAi: AiId | null;
}

export interface StatusBoard {
  readonly rev: number | null;
  readonly rows: readonly StatusRow[];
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
  const match = /^`?rev-(\d+)`?$/.exec(values.length === 1 ? values[0]![1] : '');
  const rev = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(rev) ? rev : null;
}

function tableRows(lines: readonly string[]) {
  const rows: ReadonlyMap<string, string>[] = [];
  let columns: string[] = [];
  for (const line of lines) {
    const cells = tableCells(line);
    if (!cells.length) { columns = []; continue; }
    if (!columns.length) {
      columns = cells;
      continue;
    }
    if (!/^-{2,}|^:-{2,}/.test(cells[0] ?? '') && cells.length === columns.length) {
      rows.push(new Map(columns.map((column, index) => [column, cells[index]!])));
    }
  }
  return rows;
}

export function parseStatus(text: string): StatusBoard {
  const lines = proseLines(text);
  const rows: StatusRow[] = [];
  for (const cells of tableRows(lines)) {
    const id = cells.get('작업 ID') ?? '';
    const stateCell = cells.get('상태') ?? '';
    if (!taskIdPattern.test(id) || !stateCell) continue;
    const state = stateCell.replace(/`/g, '');
    const replacement = state.startsWith('대체됨') ? taskIds(state)[0] ?? null : null;
    const replacementAi = aiId(/담당:\s*(\w+)/.exec(state)?.[1]);
    rows.push({ id, state: state.startsWith('대체됨') ? '대체됨' : state,
      ai: aiId(cells.get('담당 Body AI') ?? cells.get('담당 AI')), replacement, replacementAi });
  }
  return { rev: revision(lines), rows };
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
