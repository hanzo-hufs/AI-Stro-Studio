/**
 * DEC-519 / DEC-523: 0토큰 보고서 사전검증 순수 모듈.
 * Body 보고서 COMPLETE 감지 시 AI 토큰을 쓰지 않고 5가지 항목을 검사해
 * Head `"TASK-NNN 보고 확인해"` 체인 메시지에 붙일 1줄 체크리스트 요약을 만든다.
 */
import path from 'node:path';
import { previewKindFromPath, type PreviewKind } from '../../../contracts/preview-viewer';
import { changedFileRow, looksLikePath, tableCells } from './markdown';

/** 사용자에게 그림·화면으로 보여줄 초안/시안 종류. */
export const VISUAL_PREVIEW_KINDS: readonly PreviewKind[] = ['image', 'web', 'pdf', 'diagram'];

export interface ReportPrecheckInput {
  readonly taskId: string;
  readonly reportText: string;
  readonly taskText?: string | null;
  /** 앱이 감지한 시각 산출물의 상대 경로. 생략하면 보고서 §3에서 찾는다. */
  readonly visualDeliverables?: readonly string[];
}

export interface ReportPrecheckResult {
  readonly ok: boolean;
  readonly summaryLine: string;
  /** 시각 산출물이 있을 때 `summaryLine` 끝에 붙는 PREVIEW 안내 1줄. 없으면 null. */
  readonly visualHint: string | null;
  readonly issues: readonly string[];
  readonly expectedReqs: number;
  readonly reportedReqs: number;
  readonly sectionsFound: number;
}

const SECTION_RE = [
  /^##\s*(?:§\s*)?1(?:\.(?!\d)|\s|$)/m,
  /^##\s*(?:§\s*)?2(?:\.(?!\d)|\s|$)/m,
  /^##\s*(?:§\s*)?3(?:\.(?!\d)|\s|$)/m,
  /^##\s*(?:§\s*)?4(?:\.(?!\d)|\s|$)/m,
  /^##\s*(?:§\s*)?5(?:\.(?!\d)|\s|$)/m,
  /^##\s*(?:§\s*)?6(?:\.(?!\d)|\s|$)/m,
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

  const section2Match = /^##\s*(?:§\s*)?2(?:\.(?!\d)|\s|$)[\s\S]*?(?=^##\s*(?:§\s*)?3(?:\.(?!\d)|\s|$)|(?![\s\S]))/m.exec(reportText);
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
  const patterns: string[] = [];
  const blockMatch = /^###\s*생성[·・\s/]*수정\s*허용[\s\S]*?(?=^###\s|^##\s|(?![\s\S]))/m.exec(taskText);
  for (const line of blockMatch?.[0].split(/\r?\n/) ?? []) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('-')) continue;
    const codeMatch = /`([^`]+)`/.exec(trimmed);
    if (codeMatch) patterns.push(normalizePath(codeMatch[1]!));
  }
  return [...patterns, ...bulletAllowedPaths(taskText)];
}

/** `- **생성·수정 허용:** …` 불릿의 같은 줄 경로와 그 아래 들여쓴 하위 목록을 읽는다. 다음 같은 수준 항목이나 제목에서 끝난다. */
function bulletAllowedPaths(taskText: string): string[] {
  const patterns: string[] = [];
  let indent = -1;
  for (const line of taskText.split(/\r?\n/)) {
    const head = /^(\s*)[-*]\s+\*\*\s*생성[·・\s/]*수정\s*허용[^*]*\*\*\s*:?(.*)$/.exec(line);
    const current = /^\s*/.exec(line)![0].length;
    let text: string;
    if (head) {
      indent = head[1]!.length;
      text = head[2]!;
    } else {
      if (indent < 0 || line.trim() === '') continue;
      if (current <= indent || /^\s*#/.test(line)) { indent = -1; continue; }
      text = line;
    }
    // 한 줄에 경로를 여러 개 적을 수 있다. 공백이 든 코드 조각(명령 등)은 경로로 보지 않는다.
    for (const match of text.matchAll(/`([^`]+)`/g)) {
      const value = match[1]!.trim();
      if (looksLikePath(value) && !/\s/.test(value)) patterns.push(normalizePath(value));
    }
  }
  return patterns;
}

function extractChangedRows(reportText: string): { readonly action: string; readonly path: string }[] {
  const section3Match = /^##\s*(?:§\s*)?3(?:\.(?!\d)|\s|$)[\s\S]*?(?=^##\s*(?:§\s*)?4(?:\.(?!\d)|\s|$)|(?![\s\S]))/m.exec(reportText);
  if (!section3Match) return [];
  return section3Match[0].split(/\r?\n/).flatMap((line) => changedFileRow(line) ?? []);
}

function extractChangedPaths(reportText: string): string[] {
  return extractChangedRows(reportText).map((row) => normalizePath(row.path.split(/\s+/)[0] ?? '')).filter(Boolean);
}

function extractVisualPaths(reportText: string): string[] {
  const paths = extractChangedRows(reportText).filter((row) => row.action !== '삭제').map((row) => normalizePath(row.path));
  return [...new Set(paths)].filter((file) => {
    const kind = previewKindFromPath(file);
    return !isUnsafePath(file) && kind !== null && VISUAL_PREVIEW_KINDS.includes(kind);
  });
}

function buildVisualHint(paths: readonly string[]): string | null {
  if (paths.length === 0) return null;
  const sample = paths.slice(0, 3).join(', ') + (paths.length > 3 ? ` 외 ${paths.length - 3}건` : '');
  return `[시각 초안 ${paths.length}건: ${sample} — 사용자에게 초안·그림을 보여줄 때는 폴더 경로만 적지 말고 <!-- PREVIEW: 상대경로 -->(또는 비교 HTML 생성 후 PREVIEW 마커)로 직접 프리뷰를 띄우세요]`;
}

/** `app/tests/*rules*` 처럼 이름 중간에 `*`를 쓴 허용 경로. `*`는 한 폴더 안에서만 맞는다. */
function globPattern(pattern: string): RegExp {
  const source = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*?/g, (token) => token === '**' ? '.*' : '[^/]*');
  return new RegExp(`^${source}$`);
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
    } else if (pattern.includes('*') && globPattern(pattern).test(normalized)) return true;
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
    // 자기 보고서는 지시서 목록에 없어도 항상 쓰는 파일이다.
    const ownReport = new RegExp(`^_ai_hub/[a-z]+/reports/${input.taskId}_report\\.md$`);
    const outOfScope = changed.filter((p) => !ownReport.test(p) && !matchesAllowed(p, allowedPatterns));
    if (outOfScope.length > 0) {
      issues.push(`허용 외 경로 ${outOfScope.length}건(${outOfScope[0]})`);
    }
  }

  const ok = issues.length === 0;
  const visualHint = buildVisualHint(input.visualDeliverables ?? extractVisualPaths(input.reportText));
  const checkLine = ok
    ? `[사전검증 통과 · REQ ${reportedReqs}/${expectedReqs} · 6섹션]`
    : `[사전검증 주의: ${issues.join(' · ')}]`;

  return {
    ok,
    summaryLine: visualHint === null ? checkLine : `${checkLine}\n${visualHint}`,
    visualHint,
    issues,
    expectedReqs,
    reportedReqs,
    sectionsFound,
  };
}
