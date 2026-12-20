/**
 * DEC-519 / DEC-523: 0토큰 보고서 사전검증 순수 모듈.
 * Body 보고서 COMPLETE 감지 시 AI 토큰을 쓰지 않고 5가지 항목을 검사해
 * Head `"TASK-NNN 보고 확인해"` 체인 메시지에 붙일 1줄 체크리스트 요약을 만든다.
 */
import path from 'node:path';
import { tableCells } from './markdown';

export interface ReportPrecheckInput {
  readonly taskId: string;
  readonly reportText: string;
  readonly taskText?: string | null;
}

export interface ReportPrecheckResult {
  readonly ok: boolean;
  readonly summaryLine: string;
  readonly issues: readonly string[];
  readonly expectedReqs: number;
  readonly reportedReqs: number;
  readonly sectionsFound: number;
}

const SECTION_RE = [
  /^##\s*1\./m,
  /^##\s*2\./m,
  /^##\s*3\./m,
  /^##\s*4\./m,
  /^##\s*5\./m,
  /^##\s*6\./m,
] as const;

function nonEmptyLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
}

function normalizePath(value: string): string {
  const cleaned = value.replace(/\\/g, '/').replace(/^`+|`+$/g, '').trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    return cleaned;
  }
  const trailingSlash = cleaned.endsWith('/');
  const normalized = path.posix.normalize(cleaned).replace(/^\.\//, '');
  if (trailingSlash && normalized !== '.' && normalized !== '..' && !normalized.endsWith('/')) {
    return `${normalized}/`;
  }
  return normalized === '.' ? '' : normalized;
}

function isUnsafePath(normalized: string): boolean {
  return !normalized || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized);
}

function extractTaskReqCount(taskText: string | null | undefined): number {
  if (!taskText) return 0;
  const ids = new Set<string>();
  for (const match of taskText.matchAll(/\b(REQ-\d+)\b/g)) {
    ids.add(match[1]!);
  }
  return ids.size;
}

function extractReportReqInfo(reportText: string): {
  declaredExpected: number | null;
  declaredReported: number | null;
  checklistCount: number;
  hasIncompleteReq: boolean;
} {
  const countMatch = /지시서\s*REQ\s*수\s*:\s*(\d+)\s*\/\s*보고\s*REQ\s*수\s*:\s*(\d+)/.exec(reportText);
  const declaredExpected = countMatch ? Number(countMatch[1]) : null;
  const declaredReported = countMatch ? Number(countMatch[2]) : null;

  const section2Match = /^##\s*2\.[\s\S]*?(?=^##\s*3\.|(?![\s\S]))/m.exec(reportText);
  const section2 = section2Match ? section2Match[0] : '';
  const seen = new Set<string>();
  let hasIncompleteReq = false;
  for (const line of section2.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = tableCells(line);
    const id = /^`?(REQ-\d+)`?$/.exec(cells[0] ?? '')?.[1];
    if (!id) continue;
    seen.add(id);
    const status = (cells[2] ?? '').replace(/`/g, '').trim();
    if (status === '부분완료' || status === '미완료') hasIncompleteReq = true;
  }

  return { declaredExpected, declaredReported, checklistCount: seen.size, hasIncompleteReq };
}

function extractOverallStatus(reportText: string): string | null {
  const match = /^-\s*\*\*전체\s*결과\s*상태:\*\*\s*`?([^`\r\n]+)`?/m.exec(reportText);
  return match ? match[1]!.trim() : null;
}

function extractAllowedPaths(taskText: string | null | undefined): string[] {
  if (!taskText) return [];
  const blockMatch = /^###\s*생성[·・\s/]*수정\s*허용[\s\S]*?(?=^###\s|^##\s|(?![\s\S]))/m.exec(taskText);
  if (!blockMatch) return [];
  const patterns: string[] = [];
  for (const line of blockMatch[0].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('-')) continue;
    const codeMatch = /`([^`]+)`/.exec(trimmed);
    if (codeMatch) patterns.push(normalizePath(codeMatch[1]!));
  }
  return patterns;
}

function extractChangedPaths(reportText: string): string[] {
  const section3Match = /^##\s*3\.[\s\S]*?(?=^##\s*4\.|(?![\s\S]))/m.exec(reportText);
  if (!section3Match) return [];
  const paths: string[] = [];
  for (const line of section3Match[0].split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = tableCells(line);
    const action = (cells[0] ?? '').replace(/`/g, '').trim();
    if (!/^(생성|수정|삭제)$/.test(action)) continue;
    const rawPath = cells[1] ?? '';
    const cleaned = normalizePath(rawPath.split(/\s+/)[0] ?? '');
    if (cleaned) paths.push(cleaned);
  }
  return paths;
}

function matchesAllowed(filePath: string, patterns: readonly string[]): boolean {
  const normalized = normalizePath(filePath);
  if (isUnsafePath(normalized)) return false;
  for (const rawPattern of patterns) {
    const pattern = normalizePath(rawPattern);
    if (isUnsafePath(pattern)) continue;
    if (normalized === pattern) return true;
    if (pattern.endsWith('/**')) {
      const prefix = pattern.slice(0, -3);
      if (normalized === prefix || normalized.startsWith(`${prefix}/`)) return true;
    } else if (pattern.endsWith('/*')) {
      const prefix = pattern.slice(0, -2);
      if (normalized.startsWith(`${prefix}/`) && !normalized.slice(prefix.length + 1).includes('/')) return true;
    } else if (pattern.endsWith('/')) {
      if (normalized.startsWith(pattern)) return true;
    }
  }
  return false;
}

export function precheckReport(input: ReportPrecheckInput): ReportPrecheckResult {
  const issues: string[] = [];
  const lines = nonEmptyLines(input.reportText);
  const expectedMarker = `<!-- REPORT-COMPLETE: ${input.taskId} -->`;
  if (lines.at(-1) !== expectedMarker) {
    issues.push('마커 불일치');
  }

  const sectionsFound = SECTION_RE.filter((re) => re.test(input.reportText)).length;
  if (sectionsFound < 6) {
    issues.push(`섹션 ${sectionsFound}/6`);
  }

  const taskReqCount = extractTaskReqCount(input.taskText);
  const reqInfo = extractReportReqInfo(input.reportText);
  const expectedReqs = reqInfo.declaredExpected ?? (taskReqCount || reqInfo.checklistCount);
  const reportedReqs = reqInfo.declaredReported ?? reqInfo.checklistCount;
  if (taskReqCount > 0 && reportedReqs !== taskReqCount) {
    issues.push(`REQ ${reportedReqs}/${taskReqCount}`);
  } else if (reqInfo.declaredExpected !== null && reqInfo.declaredReported !== null && reqInfo.declaredExpected !== reqInfo.declaredReported) {
    issues.push(`REQ ${reqInfo.declaredReported}/${reqInfo.declaredExpected}`);
  }

  const overall = extractOverallStatus(input.reportText);
  if (overall === '완료' && reqInfo.hasIncompleteReq) {
    issues.push('상태 불일치(미완료 REQ 포함)');
  }

  const allowedPatterns = extractAllowedPaths(input.taskText);
  if (allowedPatterns.length > 0) {
    const changed = extractChangedPaths(input.reportText);
    const outOfScope = changed.filter((p) => !matchesAllowed(p, allowedPatterns));
    if (outOfScope.length > 0) {
      issues.push(`허용 외 경로 ${outOfScope.length}건(${outOfScope[0]})`);
    }
  }

  const ok = issues.length === 0;
  const summaryLine = ok
    ? `[사전검증 통과 · REQ ${reportedReqs}/${expectedReqs} · 6섹션]`
    : `[사전검증 주의: ${issues.join(' · ')}]`;

  return {
    ok,
    summaryLine,
    issues,
    expectedReqs,
    reportedReqs,
    sectionsFound,
  };
}
