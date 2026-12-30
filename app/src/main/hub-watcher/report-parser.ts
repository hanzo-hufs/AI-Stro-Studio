import { hasCompleteMarker, HUB_TIMING, type AiId, type HubEvent, type OverallStatus } from '../../../contracts/hub-events';
import { changedFileRow, firstHeaderToken, headerFields, looksLikePath, proseLines, section, taskIdPattern, taskIds, unmark } from './markdown';

export interface ParsedReport {
  readonly event: Extract<HubEvent, { type: 'report.state' }>;
  readonly section5: readonly string[];
  readonly owner?: string;
  /** 이 작업의 완료 마커가 마지막 줄에 정확히 하나 있는지. 상태 헤더 누락으로 MALFORMED여도 산출물 감지에 쓴다. */
  readonly hasExactCompleteMarker?: boolean;
  readonly section3Paths?: readonly string[];
}

function pathsFrom(lines: readonly string[]): string[] {
  const paths = new Set<string>();
  let list = false;
  for (const line of lines) {
    const row = changedFileRow(line);
    if (row) {
      if (row.action !== '삭제' && looksLikePath(row.path)) paths.add(row.path);
    } else if (/^[-*]\s+\*\*(?:생성된 파일|수정된 파일):\*\*/.test(line)) list = true;
    else if (list) {
      const item = /^\s{2,}[-*]\s+`([^`]+)`/.exec(line);
      if (item?.[1]) paths.add(item[1]);
      else if (line.trim()) list = false;
    }
  }
  return [...paths];
}

function countQuestions(lines: readonly string[]): number {
  let active = false;
  let count = 0;
  for (const line of lines) {
    const heading = /^\s*[-*]\s+\*\*(.*?):\*\*\s*(.*)$/.exec(line);
    if (heading) {
      active = /모호성 질문|계약 변경|범위 외 수정/.test(heading[1]!);
      if (active && heading[2] && !/^(?:해당 없음|없음)(?:[.\s]|$)/.test(unmark(heading[2]))) count += 1;
    } else if (active && /^\s+(?:[-*]|\d+[.)])\s+(?!해당 없음)/.test(line)) count += 1;
  }
  return count;
}

function readHeartbeat(line: string, taskId: string) {
  const match = /^<!-- IN-PROGRESS: (TASK-\d{3,}(?:-(?:R|H)\d+)?) \/ 소유자:([^/]+?) \/ 시작 (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) \/ 갱신 (\d{2}:\d{2}) \/ 진척 REQ (\d+)\/(\d+) -->$/.exec(line);
  if (!match || match[1] !== taskId) return null;
  const start = Date.parse(match[3] + 'T' + match[4] + ':00+09:00');
  let update = Date.parse(match[3] + 'T' + match[5] + ':00+09:00');
  const reqDone = Number(match[6]);
  const reqTotal = Number(match[7]);
  if (!Number.isFinite(start) || !Number.isFinite(update) || !Number.isSafeInteger(reqTotal) || reqDone > reqTotal) return null;
  if (update < start) update += 86_400_000;
  return { owner: match[2]!.trim(), heartbeatAt: new Date(update).toISOString(), update, reqDone, reqTotal };
}

export function parseReport(text: string, ai: AiId, taskId: string, now = Date.now()): ParsedReport {
  const event = { type: 'report.state', ai, taskId } as const;
  const visible = proseLines(text);
  const section5 = section(visible, 5);
  const fields = headerFields(visible);
  const id = firstHeaderToken(fields.get('작업 ID') ?? '');
  const titleIds = taskIds((visible.find((line) => /^#\s/.test(line)) ?? '').match(/\[(TASK-[^\]]+)\]/)?.[1] ?? '');
  const overall = firstHeaderToken(fields.get('전체 결과 상태') ?? '');
  const markers = visible.filter((line) => /^\s*<!--\s*REPORT-COMPLETE\b/.test(line));
  const exactTail = hasCompleteMarker(text, taskId);
  const pending = visible.filter((line) => /^\s*<!--\s*IN-PROGRESS\b/.test(line));
  if (!taskIdPattern.test(taskId) || (fields.has('작업 ID') && id !== taskId)
      || titleIds.some((titleId) => titleId !== taskId)) {
    return { event: { ...event, state: 'MALFORMED' }, section5 };
  }
  if (markers.length || exactTail) {
    const hasExactCompleteMarker = markers.length === 1 && exactTail && !pending.length;
    const section3Paths = pathsFrom(section(visible, 3));
    if (!hasExactCompleteMarker || !['완료', '부분완료', '차단됨'].includes(overall)) {
      return { event: { ...event, state: 'MALFORMED' }, section5, hasExactCompleteMarker, section3Paths };
    }
    return { event: { ...event, state: 'COMPLETE', overall: overall as OverallStatus,
      section6Questions: countQuestions(section(visible, 6)), declaredPaths: section3Paths },
      section5, hasExactCompleteMarker, section3Paths };
  }
  if (pending.length) {
    const progress = pending.length === 1 ? readHeartbeat(visible[0] ?? '', taskId) : null;
    if (!progress) return { event: { ...event, state: 'MALFORMED' }, section5 };
    const { owner, update, ...rest } = progress;
    const state = now - update >= HUB_TIMING.heartbeatStaleMs ? 'STALE' : 'IN_PROGRESS';
    return { event: { ...event, ...rest, state }, section5, owner };
  }
  return { event: { ...event, state: 'DRAFT' }, section5 };
}
