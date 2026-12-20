/**
 * TASK-244: 재시작 점검·재개 대상 병합이 쓰는 상태표(`statusRows`).
 * 활성 `STATUS.md` 행 + "활성에 없고 `STATUS_ARCHIVE.md`에만 있으며 상태가 닫힘(검수완료·취소됨·대체됨)인 행".
 * 활성 행이 같은 ID를 가지면 활성이 우선하고, 아카이브의 열린 상태 행은 합치지 않는다.
 * (아카이브 닫힘 판정은 `hub-watcher`의 `publishArchiveClosure`와 같은 규칙을 쓴다.)
 */

export interface RestartStatusRow {
  readonly id: string;
  readonly state: string;
}

export function restartStatusRows(snapshot: {
  readonly status?: { readonly rows: readonly RestartStatusRow[] };
  readonly archiveClosedRows?: readonly RestartStatusRow[];
}): RestartStatusRow[] {
  const active = (snapshot.status?.rows ?? []).map((row) => ({ id: row.id, state: row.state }));
  const activeIds = new Set(active.map((row) => row.id));
  const archived = (snapshot.archiveClosedRows ?? [])
    .filter((row) => !activeIds.has(row.id))
    .map((row) => ({ id: row.id, state: row.state }));
  return [...active, ...archived];
}
