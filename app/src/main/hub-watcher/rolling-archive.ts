/**
 * DEC-519 / DEC-524: Head 유휴(IDLE_PROMPT) 시 자동 롤링 아카이브.
 * - STATUS.md: 진행 중 행(발행됨/보완필요/보고수신) 100% 보존, 종결 행(검수완료/취소됨/대체됨)이
 *   최근 keepClosed(기본 30행)를 초과하면 오래된 초과분을 STATUS_ARCHIVE.md로 원자 이관.
 * - DECISION_LOG.md: 결정 행이 최근 keepDecisions(기본 50건)를 초과하면 오래된 초과분을
 *   DECISION_ARCHIVE.md로 원자 이관.
 * 기존 아카이브 병합 읽기와 100% 호환(중복 ID 방지, 데이터 유실 0%).
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomically } from '../projects/atomic-file';
import { tableCells } from './markdown';

export const DEFAULT_STATUS_KEEP_CLOSED = 30;
export const DEFAULT_DECISION_KEEP = 50;

const PLAN_DIR = path.join('_ai_hub', '00_plan');
const STATUS_FILE = 'STATUS.md';
const STATUS_ARCHIVE_FILE = 'STATUS_ARCHIVE.md';
const DECISION_FILE = 'DECISION_LOG.md';
const DECISION_ARCHIVE_FILE = 'DECISION_ARCHIVE.md';

const OPEN_STATES = new Set(['발행됨', '보완필요', '보고수신']);
const CLOSED_STATES = new Set(['검수완료', '취소됨', '대체됨']);

export interface SplitArchiveResult {
  readonly changed: boolean;
  readonly activeText: string;
  readonly archiveText: string;
  readonly movedCount: number;
}

export interface RollingArchiveResult {
  readonly skipped: boolean;
  readonly reason?: 'head-not-idle' | 'concurrent-modification';
  readonly statusMoved: number;
  readonly decisionsMoved: number;
}

function isSeparatorRow(line: string): boolean {
  return /^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$/.test(line);
}

function extractTaskId(line: string): string | null {
  const cells = tableCells(line);
  const raw = (cells[0] ?? '').replace(/`/g, '').trim();
  return /^TASK-\d{3}(?:-(?:R|H)\d+)?$/.test(raw) ? raw : null;
}

function findStatusColumnIndex(headerLines: readonly string[]): number | undefined {
  const headerLine = headerLines[0];
  if (!headerLine) return undefined;
  const cells = tableCells(headerLine);
  const idx = cells.findIndex((cell) => cell.replace(/`/g, '').trim() === '상태');
  return idx >= 0 ? idx : undefined;
}

function extractStatusState(line: string, statusColumnIndex?: number): string | null {
  const cells = tableCells(line);
  if (statusColumnIndex !== undefined && statusColumnIndex < cells.length) {
    const cleaned = (cells[statusColumnIndex] ?? '').replace(/`/g, '').trim();
    if (OPEN_STATES.has(cleaned)) return cleaned;
    if (CLOSED_STATES.has(cleaned) || cleaned.startsWith('대체됨')) return cleaned.startsWith('대체됨') ? '대체됨' : cleaned;
    return null;
  }
  // 헤더에 상태 컬럼이 없을 때는 진행 중 상태를 전 셀 우선 확인해 제목 내 "대체됨" 오판을 막는다.
  for (const cell of cells) {
    const cleaned = cell.replace(/`/g, '').trim();
    if (OPEN_STATES.has(cleaned)) return cleaned;
  }
  for (const cell of cells) {
    const cleaned = cell.replace(/`/g, '').trim();
    if (CLOSED_STATES.has(cleaned) || cleaned.startsWith('대체됨')) return cleaned.startsWith('대체됨') ? '대체됨' : cleaned;
  }
  return null;
}

function extractDecisionId(line: string): string | null {
  const cells = tableCells(line);
  const raw = (cells[0] ?? '').replace(/`/g, '').trim();
  return /^DEC-\d+$/.test(raw) ? raw : null;
}

function taskNum(id: string): number {
  const m = /TASK-(\d+)/.exec(id);
  return m ? Number(m[1]) : 0;
}

function decNum(id: string): number {
  const m = /DEC-(\d+)/.exec(id);
  return m ? Number(m[1]) : 0;
}

function splitTableLines(text: string, isTargetRow: (line: string) => boolean): {
  lines: string[];
  headerLines: string[];
  targetIndices: number[];
} {
  const lines = text.split(/\r?\n/);
  const targetIndices: number[] = [];
  const headerLines: string[] = [];
  let firstTarget = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (isTargetRow(lines[i]!)) {
      if (firstTarget === -1) firstTarget = i;
      targetIndices.push(i);
    }
  }
  if (firstTarget >= 2 && isSeparatorRow(lines[firstTarget - 1]!)) {
    headerLines.push(lines[firstTarget - 2]!, lines[firstTarget - 1]!);
  }
  return { lines, headerLines, targetIndices };
}

function mergeIntoArchive(
  existingArchive: string,
  title: string,
  headerLines: readonly string[],
  movedLines: readonly string[],
  idOf: (line: string) => string | null,
): string {
  const seen = new Set<string>();
  const baseLines = existingArchive.trim().length > 0 ? existingArchive.split(/\r?\n/) : [
    `# ${title}`,
    '',
    ...(headerLines.length > 0 ? headerLines : []),
  ];
  for (const line of baseLines) {
    const id = idOf(line);
    if (id) seen.add(id);
  }
  const toAppend = movedLines.filter((line) => {
    const id = idOf(line);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (toAppend.length === 0) return existingArchive;
  const trimmedBase = [...baseLines];
  while (trimmedBase.length > 0 && trimmedBase.at(-1) === '') trimmedBase.pop();
  return [...trimmedBase, ...toAppend, ''].join('\n');
}

export function splitStatusForArchive(
  statusText: string,
  existingArchiveText: string,
  keepClosed = DEFAULT_STATUS_KEEP_CLOSED,
): SplitArchiveResult {
  const { lines, headerLines, targetIndices } = splitTableLines(statusText, (line) => extractTaskId(line) !== null);
  const statusColumnIndex = findStatusColumnIndex(headerLines);
  const closedEntries: Array<{ index: number; id: string; num: number; line: string }> = [];
  for (const index of targetIndices) {
    const line = lines[index]!;
    const id = extractTaskId(line);
    const state = extractStatusState(line, statusColumnIndex);
    if (!id || !state || !CLOSED_STATES.has(state)) continue;
    closedEntries.push({ index, id, num: taskNum(id), line });
  }
  if (closedEntries.length <= keepClosed) {
    return { changed: false, activeText: statusText, archiveText: existingArchiveText, movedCount: 0 };
  }
  // 번호가 큰 행(최근 작업)을 keepClosed건 남기고 오래된 행을 이관한다.
  const sortedDesc = [...closedEntries].sort((a, b) => b.num - a.num || b.index - a.index);
  const toMoveSet = new Set(sortedDesc.slice(keepClosed).map((entry) => entry.index));
  const movedLines = closedEntries.filter((entry) => toMoveSet.has(entry.index)).map((entry) => entry.line);
  const activeLines = lines.filter((_line, idx) => !toMoveSet.has(idx));
  const archiveText = mergeIntoArchive(
    existingArchiveText,
    '프로젝트 작업 현황판 아카이브 (STATUS_ARCHIVE)',
    headerLines,
    movedLines,
    extractTaskId,
  );
  return {
    changed: movedLines.length > 0,
    activeText: activeLines.join('\n'),
    archiveText,
    movedCount: movedLines.length,
  };
}

export function splitDecisionsForArchive(
  decisionText: string,
  existingArchiveText: string,
  keepDecisions = DEFAULT_DECISION_KEEP,
): SplitArchiveResult {
  const { lines, headerLines, targetIndices } = splitTableLines(decisionText, (line) => extractDecisionId(line) !== null);
  const entries = targetIndices.map((index) => {
    const line = lines[index]!;
    const id = extractDecisionId(line)!;
    return { index, id, num: decNum(id), line };
  });
  if (entries.length <= keepDecisions) {
    return { changed: false, activeText: decisionText, archiveText: existingArchiveText, movedCount: 0 };
  }
  const sortedDesc = [...entries].sort((a, b) => b.num - a.num || b.index - a.index);
  const toMoveSet = new Set(sortedDesc.slice(keepDecisions).map((entry) => entry.index));
  const movedLines = entries.filter((entry) => toMoveSet.has(entry.index)).map((entry) => entry.line);
  const activeLines = lines.filter((_line, idx) => !toMoveSet.has(idx));
  const archiveText = mergeIntoArchive(
    existingArchiveText,
    '의사결정 로그 아카이브 (DECISION_ARCHIVE)',
    headerLines,
    movedLines,
    extractDecisionId,
  );
  return {
    changed: movedLines.length > 0,
    activeText: activeLines.join('\n'),
    archiveText,
    movedCount: movedLines.length,
  };
}

export async function runRollingArchive(input: {
  readonly projectDir: string;
  readonly isHeadIdle: boolean;
  readonly statusKeepClosed?: number;
  readonly decisionKeep?: number;
}): Promise<RollingArchiveResult> {
  if (!input.isHeadIdle) {
    return { skipped: true, reason: 'head-not-idle', statusMoved: 0, decisionsMoved: 0 };
  }
  const planDir = path.join(input.projectDir, PLAN_DIR);
  let statusMoved = 0;
  let decisionsMoved = 0;

  const statusPath = path.join(planDir, STATUS_FILE);
  const statusArchivePath = path.join(planDir, STATUS_ARCHIVE_FILE);
  const statusStatBefore = await stat(statusPath).catch(() => null);
  const statusText = await readFile(statusPath, 'utf8').catch(() => null);
  if (statusText !== null && statusStatBefore !== null) {
    const existing = await readFile(statusArchivePath, 'utf8').catch(() => '');
    const split = splitStatusForArchive(statusText, existing, input.statusKeepClosed ?? DEFAULT_STATUS_KEEP_CLOSED);
    if (split.changed) {
      const statusStatNow = await stat(statusPath).catch(() => null);
      if (!statusStatNow || statusStatNow.mtimeMs !== statusStatBefore.mtimeMs) {
        return { skipped: true, reason: 'concurrent-modification', statusMoved, decisionsMoved };
      }
      // 데이터 유실 방지를 위해 아카이브를 먼저 쓰고 활성 파일을 줄인다.
      await writeFileAtomically(statusArchivePath, split.archiveText);
      const statusStatBeforeWrite = await stat(statusPath).catch(() => null);
      if (!statusStatBeforeWrite || statusStatBeforeWrite.mtimeMs !== statusStatBefore.mtimeMs) {
        return { skipped: true, reason: 'concurrent-modification', statusMoved, decisionsMoved };
      }
      await writeFileAtomically(statusPath, split.activeText);
      statusMoved = split.movedCount;
    }
  }

  const decisionPath = path.join(planDir, DECISION_FILE);
  const decisionArchivePath = path.join(planDir, DECISION_ARCHIVE_FILE);
  const decisionStatBefore = await stat(decisionPath).catch(() => null);
  const decisionText = await readFile(decisionPath, 'utf8').catch(() => null);
  if (decisionText !== null && decisionStatBefore !== null) {
    const existing = await readFile(decisionArchivePath, 'utf8').catch(() => '');
    const split = splitDecisionsForArchive(decisionText, existing, input.decisionKeep ?? DEFAULT_DECISION_KEEP);
    if (split.changed) {
      const decisionStatNow = await stat(decisionPath).catch(() => null);
      if (!decisionStatNow || decisionStatNow.mtimeMs !== decisionStatBefore.mtimeMs) {
        return { skipped: true, reason: 'concurrent-modification', statusMoved, decisionsMoved };
      }
      await writeFileAtomically(decisionArchivePath, split.archiveText);
      const decisionStatBeforeWrite = await stat(decisionPath).catch(() => null);
      if (!decisionStatBeforeWrite || decisionStatBeforeWrite.mtimeMs !== decisionStatBefore.mtimeMs) {
        return { skipped: true, reason: 'concurrent-modification', statusMoved, decisionsMoved };
      }
      await writeFileAtomically(decisionPath, split.activeText);
      decisionsMoved = split.movedCount;
    }
  }

  return { skipped: false, statusMoved, decisionsMoved };
}
