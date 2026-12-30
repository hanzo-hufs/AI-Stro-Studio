import { previewKindFromPath, type PreviewKind, type PreviewSource } from '../../../contracts/preview-viewer';
import { sanitizeDisplayText } from './readable';

export const PREVIEW_AUTO_OPEN_STORAGE_KEY = 'ai-stro:preview-auto-opened:v1';

export interface PreviewLink {
  readonly path: string;
  readonly kind: PreviewKind;
  readonly automatic: boolean;
  readonly featured?: boolean;
}

export interface ParsedPreviewLinks {
  readonly links: readonly PreviewLink[];
  readonly markdown: string;
}

const MAX_AUTO_PREVIEWS = 3;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const BIDI_FORMATTING = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const FENCE_START = /^\s{0,3}(`{3,}|~{3,})/;
const DRAFT_PREVIEW_NAME_PATTERN = /(?:^|[\\/._-])(draft|mockup|wireframe|prototype)(?:[\\/._-]|$)/i;
const DESIGN_PREVIEW_FILE_PATTERN = /(?:^|\/)docs\/design\/.+\.(?:html?|svg)$/i;

/** 초안/시안 패턴(draft/mockup/wireframe/prototype) 또는 docs/design/ 하위 HTML/SVG 파일 여부를 판정한다. */
export function isDraftPreviewPath(filePath: string): boolean {
  const normalized = filePath.trim().replace(/\\/g, '/');
  if (normalized.length === 0) return false;
  return DRAFT_PREVIEW_NAME_PATTERN.test(normalized) || DESIGN_PREVIEW_FILE_PATTERN.test(normalized);
}

/** `file:///C:/...` → `C:/...`. file 스킴의 드라이브 절대 경로만 허용한다(호스트가 있는 file://server/…·POSIX 경로는 거부). */
function fileUrlToDrivePath(url: string): string | null {
  const match = /^file:\/\/\/([a-z]:[^#?]*)/i.exec(url);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return null;
  }
}

function safeWorkspacePath(value: string): { readonly path: string; readonly kind: PreviewKind } | null {
  let path = value.trim().replace(/^[`"'(<[{]+|[`"'),;:!?}\]>]+$/g, '');
  // DEC-430: `file:///C:/…`(%20 등 디코딩, #L10-L20 같은 조각 제거)은 드라이브 절대 경로로 바꿔 판정한다. 다른 스킴은 계속 거부한다.
  if (/^file:/i.test(path)) {
    const drivePath = fileUrlToDrivePath(path);
    if (drivePath === null) return null;
    path = drivePath;
  }
  if (
    path.length === 0 ||
    path.length > 512 ||
    CONTROL_CHARACTERS.test(path) ||
    BIDI_FORMATTING.test(path) ||
    /^[a-z][a-z\d+.-]+:/i.test(path) ||
    path.startsWith('/') ||
    path.startsWith('\\') ||
    (/^[a-z]:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) ||
    path.includes('..')
  ) {
    return null;
  }
  const kind = previewKindFromPath(path);
  return kind === null ? null : { path, kind };
}

function bodyPathCandidates(markdown: string): string[] {
  const candidates: string[] = [];
  let remaining = markdown.replace(/`([^`\r\n]+)`/g, (_match, path: string) => {
    candidates.push(path);
    return ' ';
  });
  // DEC-430: `[라벨](대상)` 전체를 한 번에 소비해 대상 경로만 후보로 삼는다(라벨의 파일명이 오탐 후보가 되지 않게).
  remaining = remaining.replace(/\[[^\]\r\n]*\]\(\s*(?:<([^>\r\n]+)>|([^)'"`\s]+))(?:\s+[^)]*)?\)/g, (_match, angle: string | undefined, plain: string | undefined) => {
    candidates.push(angle ?? plain ?? '');
    return ' ';
  });
  for (const match of remaining.matchAll(/[^\s"'`<>()[\]{}]+/g)) {
    if (match[0]) candidates.push(match[0]);
  }
  return candidates;
}

/** PREVIEW 주석과 본문 경로를 분리한다. 메인 preview:read는 실제 경로 권한의 최종 판정자다. */
export function parsePreviewLinks(markdown: string): ParsedPreviewLinks {
  const lines = markdown.split(/\r?\n/);
  const cleanedLines: string[] = [];
  const bodyLines: string[] = [];
  const marked: PreviewLink[] = [];
  let fence: { readonly character: string; readonly length: number } | null = null;
  let markerCount = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_START.exec(line);
    if (fence !== null) {
      const closing = fenceMatch?.[1];
      if (closing && closing[0] === fence.character && closing.length >= fence.length && /^\s*$/.test(line.slice(fenceMatch[0].length))) {
        fence = null;
      }
      cleanedLines.push(line);
      continue;
    }
    if (fenceMatch) {
      fence = { character: fenceMatch[1]![0]!, length: fenceMatch[1]!.length };
      cleanedLines.push(line);
      continue;
    }

    const marker = /^\s*<!--\s*PREVIEW:\s*(.*?)\s*-->\s*$/.exec(line);
    if (!marker) {
      cleanedLines.push(line);
      bodyLines.push(line);
      continue;
    }

    markerCount += 1;
    if (markerCount <= MAX_AUTO_PREVIEWS) {
      const candidate = safeWorkspacePath(marker[1] ?? '');
      if (candidate) marked.push({ ...candidate, automatic: true, featured: true });
    }
  }

  const displayMarkdown = cleanedLines.join('\n');
  const links = [...marked];
  const seen = new Set(marked.map((link) => link.path.toLowerCase()));
  for (const raw of bodyPathCandidates(bodyLines.join('\n'))) {
    const candidate = safeWorkspacePath(raw);
    if (!candidate) continue;
    const key = candidate.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ ...candidate, automatic: false, featured: isDraftPreviewPath(candidate.path) });
  }

  return { links, markdown: displayMarkdown };
}

export function previewAutoOpenKey(projectId: string, sessionKey: string, turnId: string, path: string): string {
  return JSON.stringify([projectId, sessionKey, turnId, path]);
}

export function claimAutoPreview(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

export function shouldAutoOpenPreview(
  sessionKey: string,
  activeView: string,
  visibleSessionKeys: readonly string[],
  hasSelectedPreview: boolean,
  hasPendingManualPreview: boolean,
): boolean {
  return activeView === 'session' && visibleSessionKeys.includes(sessionKey) && !hasSelectedPreview && !hasPendingManualPreview;
}

export function parsePreviewAutoOpenKeys(raw: string | null): Set<string> {
  if (raw === null) return new Set();
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.some((key) => typeof key !== 'string')) {
    throw new Error('자동 프리뷰 기록 형식이 올바르지 않습니다.');
  }
  return new Set(parsed);
}

export function serializePreviewAutoOpenKeys(keys: ReadonlySet<string>): string {
  return JSON.stringify([...keys]);
}

/**
 * TASK-194-R1(DEC-275 · REQ-1): PreviewPane 정적 참조 분리 — 미리보기 화면과 Studio·Inspector가 함께 쓰던 표시 헬퍼를
 * 렌더러 로직으로 옮겼다(Inspector가 PreviewPane을 정적 import하던 순환을 끊어 PreviewPane을 별도 청크로 분리).
 */
export function sourceLabel(s: PreviewSource): string {
  return s.type === 'file' ? s.path : s.url;
}

export function previewReadErrorText(reason: string): string {
  return sanitizeDisplayText(previewReadFailureText(reason), 300);
}

export function previewReadFailureText(reason: string): string {
  switch (reason) {
    case 'not-allowed':
      return '허용 경로 밖 파일이라 열 수 없습니다.';
    case 'not-found':
      return '파일을 찾을 수 없습니다.';
    case 'too-large':
      return '크기 상한을 넘어 미리보기를 생략했습니다.';
    case 'unsupported':
      return '지원하지 않는 형식입니다.';
    // TASK-162: Chromium 내장 뷰(`preview:show-view`)가 돌려주는 사유.
    case 'invalid-bounds':
      return '미리보기 영역의 크기를 계산하지 못했습니다.';
    case 'url-not-allowed':
      return '허용되지 않은 주소라 열 수 없습니다(localhost와 허용 경로의 파일만 열립니다).';
    case 'load-failed':
      return '내용을 불러오지 못했습니다.';
    case 'not-wired':
      return '이 앱에서는 내장 프리뷰어가 아직 연결되지 않았습니다.';
    default:
      return '파일을 읽지 못했습니다.';
  }
}
