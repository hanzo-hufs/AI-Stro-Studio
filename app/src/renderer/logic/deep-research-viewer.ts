/**
 * TASK-468(축 C-1): 딥리서치 응답의 1차 출처(`[1]`) 추출 및 보고서 Markdown 내보내기 순수 로직.
 * 보안: 외부 링크는 http:// · https://만 허용하고 javascript: · data: · vbscript: · file: 스킴은 차단한다.
 */

export interface ResearchCitation {
  readonly index: number;
  readonly label: string;
  readonly target: string;
  readonly kind: 'url' | 'file';
}

const MAX_CITATIONS = 30;
const MAX_RESEARCH_INPUT_CHARS = 200_000;
const MAX_RESEARCH_LINE_CHARS = 2_000;
const BLOCKED_SCHEME_RE = /^(?:javascript|data|vbscript|file):/i;
const ALLOWED_URL_RE = /^https?:\/\/[^\s)>"']+$/i;
const LOCAL_FILE_EXTS = new Set([
  'md', 'ts', 'tsx', 'js', 'jsx', 'json', 'css', 'html', 'py', 'txt', 'yml', 'yaml',
]);
const SAFE_SEGMENT_RE = /^[\w.-]+$/;
const LINE_SUFFIX_RE = /:\d+(?:-\d+)?$/;

function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (BLOCKED_SCHEME_RE.test(trimmed)) return false;
  if (!ALLOWED_URL_RE.test(trimmed)) return false;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function cleanTarget(raw: string): string {
  return raw.trim().replace(/[.,;:)>\]]+$/, '');
}

/** SEC-06: 중첩 수량자 정규식 대신 O(n) 선형 세그먼트 검사로 ReDoS를 원천 차단한다. */
function isLocalFileRef(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_RESEARCH_LINE_CHARS || BLOCKED_SCHEME_RE.test(trimmed)) return false;
  const hasDrive = /^[a-zA-Z]:[\\/]/.test(trimmed);
  if (!hasDrive && /^[a-z]+:/i.test(trimmed)) return false;
  const withoutLine = trimmed.replace(LINE_SUFFIX_RE, '');
  const body = hasDrive ? withoutLine.slice(2) : withoutLine;
  const dotIdx = body.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === body.length - 1) return false;
  const ext = body.slice(dotIdx + 1).toLowerCase();
  if (!LOCAL_FILE_EXTS.has(ext)) return false;
  const segments = body.split(/[\\/]/);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (seg === '') {
      if (i === 0 && (hasDrive || body.startsWith('/') || body.startsWith('\\'))) continue;
      return false;
    }
    if (!hasDrive && !SAFE_SEGMENT_RE.test(seg)) return false;
  }
  return true;
}

/**
 * 응답 본문에서 `[1] ...` 형식의 출처를 추출해 번호 오름차순(중복 제거, 최대 30건)으로 반환한다.
 * 지원하는 형식:
 * - `[1] [라벨](https://example.com)`
 * - `- [1] 제목: https://example.com`
 * - `[1] https://example.com`
 * - `[1] src/foo.ts:12` 또는 `[1] C:\path\to\file.md`
 */
export function extractResearchCitations(markdown: string): readonly ResearchCitation[] {
  if (!markdown) return [];
  const bounded = markdown.length > MAX_RESEARCH_INPUT_CHARS
    ? markdown.slice(0, MAX_RESEARCH_INPUT_CHARS)
    : markdown;
  const byIndex = new Map<number, ResearchCitation>();
  const lines = bounded.split(/\r?\n/);
  const lineRe = /^\s*(?:[-*+]\s+)?\[(\d{1,3})\]\s*:?\s*(.+?)\s*$/;
  const mdLinkRe = /\[([^\]]+)\]\(([^)\s]+)\)/;
  const rawUrlRe = /(?:https?|javascript|data|vbscript|file):[^\s)>"']+/i;

  for (const rawLine of lines) {
    if (byIndex.size >= MAX_CITATIONS) break;
    if (rawLine.length > MAX_RESEARCH_LINE_CHARS) continue;
    const match = lineRe.exec(rawLine);
    if (!match) continue;
    const indexRaw = match[1];
    const restRaw = match[2];
    if (!indexRaw || !restRaw) continue;
    const index = Number(indexRaw);
    const rest = restRaw.trim();
    if (!Number.isInteger(index) || index <= 0 || byIndex.has(index) || !rest) continue;

    // 1) Markdown 링크 `[라벨](대상)` 우선 처리
    const mdMatch = mdLinkRe.exec(rest);
    if (mdMatch && mdMatch[1] !== undefined && mdMatch[2] !== undefined) {
      const label = mdMatch[1].trim();
      const target = mdMatch[2].trim();
      if (BLOCKED_SCHEME_RE.test(target)) continue;
      if (isSafeHttpUrl(target)) {
        byIndex.set(index, { index, label: label || target, target, kind: 'url' });
      }
      continue;
    }

    // 2) 일반 URL 또는 위험 스킴 검사
    const urlMatch = rawUrlRe.exec(rest);
    if (urlMatch) {
      const candidate = cleanTarget(urlMatch[0]);
      if (BLOCKED_SCHEME_RE.test(candidate)) continue;
      if (isSafeHttpUrl(candidate)) {
        const beforeUrl = rest.slice(0, urlMatch.index).replace(/[:\-–—\s]+$/, '').trim();
        const label = beforeUrl || candidate;
        byIndex.set(index, { index, label, target: candidate, kind: 'url' });
      }
      continue;
    }

    // 3) 로컬 파일 경로 출처(백틱 제거 후 O(n) 선형 분리 검사)
    const stripped = rest.replace(/`/g, '').trim();
    const sepMatch = /[\s:—–-]+(?=\S+$)/.exec(stripped);
    if (sepMatch) {
      const fileLabel = stripped.slice(0, sepMatch.index).trim();
      const fileTarget = stripped.slice(sepMatch.index + sepMatch[0].length).trim();
      if (fileLabel && fileTarget && isLocalFileRef(fileTarget)) {
        byIndex.set(index, { index, label: fileLabel, target: fileTarget, kind: 'file' });
        continue;
      }
    }
    if (isLocalFileRef(stripped)) {
      byIndex.set(index, { index, label: stripped, target: stripped, kind: 'file' });
    }
  }

  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

/** 본문과 정리된 출처 목록을 클립보드 복사/저장에 적합한 Markdown으로 포맷한다. */
export function buildResearchExportMarkdown(
  markdown: string,
  citations: readonly ResearchCitation[],
): string {
  const body = markdown.trim();
  if (citations.length === 0) return body;
  const lines = citations.map((c) => (
    c.kind === 'url'
      ? `- [${c.index}] [${c.label}](${c.target})`
      : `- [${c.index}] \`${c.target}\`${c.label !== c.target ? ` — ${c.label}` : ''}`
  ));
  return `${body}\n\n## 출처 요약 (${citations.length}건)\n${lines.join('\n')}\n`;
}
