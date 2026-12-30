/**
 * TASK-500 (DEC-559 Beta 2.0.0): Head 채팅 플러그인 설치 안내 프롬프트 생성기 및 마커 안전 파서.
 */
import { parseGitHubRepoSource } from './store.js';
import type { HeadPluginInstallMarker, HeadPluginInstallPromptInput } from './types.js';

const MAX_SOURCE_LENGTH = 300;
const MAX_PROMPT_LENGTH = 1200;
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\s]+/gu;

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /-----BEGIN [A-Z0-9 ]+-----/gi,
  /\bgithub_pat_[A-Za-z0-9_]+\b/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  /\bxox[a-z]-[A-Za-z0-9-]+\b/gi,
  /\b(?:password|token|secret|key)\s*=\s*(?:"[^"]*"|'[^']*'|[^&\s]+)/gi,
  /https?:\/\/[^/\s:@]+:[^/\s@]+@/gi,
  /\bgh[pousr]_[A-Za-z0-9_]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi,
];

function maskSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

export function buildHeadPluginInstallPrompt(input: HeadPluginInstallPromptInput): string {
  const safeSource = maskSecrets(input.source).replace(CONTROL_CHARS, ' ').trim().slice(0, MAX_SOURCE_LENGTH);
  const markerPayload = JSON.stringify({ source: safeSource, scope: input.scope })
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const scopeLabel = input.scope === 'global' ? '전역 (모든 프로젝트)' : '이 프로젝트 전용';
  const projectSuffix =
    input.scope === 'project' && input.projectName && input.projectName.trim() !== ''
      ? ` (${maskSecrets(input.projectName).replace(CONTROL_CHARS, ' ').replace(/[<>]/g, '').trim().slice(0, 80)})`
      : '';

  const prompt = [
    '아래 플러그인을 AI-Stro 관리 저장소에 설치해 주세요.',
    `- 설치 대상: ${safeSource.replace(/[<>]/g, '') || '(미지정)'}`,
    `- 적용 범위: ${scopeLabel}${projectSuffix}`,
    '- 요청 사항: 출처 안전성과 라이선스·보안 위험을 확인한 뒤 문제가 없으면 설치 마커를 출력해 주세요.',
    `- 마커 형식: <!-- PLUGIN-INSTALL: ${markerPayload} -->`,
  ].join('\n');

  return prompt.slice(0, MAX_PROMPT_LENGTH);
}

function topLevelText(text: string): string {
  let fence = '';
  const lines = text.split(/\r\n?|\n/).map((line) => {
    const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== '') {
      const closing = delimiter?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length && delimiter?.[2]?.trim() === '') {
        fence = '';
      }
      return '\0';
    }
    if (delimiter?.[1]) {
      fence = delimiter[1];
      return '\0';
    }
    if (/^ {0,3}>/.test(line)) return '\0';
    return line;
  });
  // 인라인 코드 구분자는 같은 길이의 백틱 묶음으로 닫힌다.
  return lines.join('\n').replace(/(?<!\x60)(\x60+)(?!\x60)[^\0]*?(?<!\x60)\1(?!\x60)/g, '\0');
}

function jsonObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length && i - start < 1024; i += 1) {
    const char = text[i];
    if (char === '\0') break;
    if (inString && char === '\\') {
      i += 1;
    } else if (char === '"') {
      inString = !inString;
    } else if (!inString) {
      if (char === '{') depth += 1;
      if (char === '}' && --depth === 0) return i + 1;
    }
  }
  return -1;
}

export function parseHeadPluginInstallMarker(text: string): HeadPluginInstallMarker | null {
  if (typeof text !== 'string') return null;
  const cleaned = topLevelText(text);
  const comment = /<!--/g;
  const opening = /\s*PLUGIN-INSTALL:\s*(?=\{)/y;
  const closing = /\s*-->/y;
  let found: HeadPluginInstallMarker | null = null;
  for (let match = comment.exec(cleaned); match; match = comment.exec(cleaned)) {
    const index = match.index;
    const lineStart = cleaned.lastIndexOf('\n', index - 1) + 1;
    opening.lastIndex = comment.lastIndex;
    if (!opening.test(cleaned)) {
      const commentEnd = cleaned.indexOf('-->', comment.lastIndex);
      if (commentEnd < 0) break;
      comment.lastIndex = commentEnd + 3;
      continue;
    }
    const start = opening.lastIndex;
    const end = jsonObjectEnd(cleaned, start);
    if (end < 0) continue;
    closing.lastIndex = end;
    if (!closing.test(cleaned)) continue;
    // 들여쓰기 코드에서는 내부 주석을 건너뛰고 다음 마커를 검사한다.
    const prefix = cleaned.slice(lineStart, index);
    if (/^(?: {4}| {0,3}\t)/.test(prefix)) continue;
    comment.lastIndex = closing.lastIndex;
    try {
      const { source, scope } = JSON.parse(cleaned.slice(start, end)) as Record<string, unknown>;
      if (typeof source !== 'string' || source.length > MAX_SOURCE_LENGTH || /[\x00-\x1f\x7f]/u.test(source)) continue;
      if (scope !== 'global' && scope !== 'project') continue;
      if (!parseGitHubRepoSource(source)) continue;
      if (found) return null;
      found = { source: source.trim(), scope };
    } catch {
      continue;
    }
  }
  return found;
}
