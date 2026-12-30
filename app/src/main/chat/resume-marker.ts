/**
 * TASK-234: Head 어시스턴트 출력의 `<!-- RESUME-TASKS: TASK-220, TASK-231 -->` 마커.
 * Head 세션의 어시스턴트 텍스트에서만 해석한다. 배정은 호출부가 기존 chain 경로로 보낸다.
 */
import { taskIdPattern } from '../hub-watcher/markdown';

export const RESUME_TASKS_MARKER = /<!--\s*RESUME-TASKS:\s*([^>]*?)\s*-->/gi;

export type ResumeMarkerSource = 'head-assistant' | 'body-assistant' | 'tool' | 'user';

export interface ResumeMarkerDecision {
  readonly taskId: string;
  readonly ok: boolean;
  readonly reason: string;
}

/** SEC-CL14: 코드펜스(``` / ~~~) 안에 예시로 적힌 마커는 무시한다(unified-confirm.ts `visibleMarkerBodies`와 같은 방식). */
function stripFenced(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const token = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (token) {
      if (fence === undefined) fence = token[1];
      else if (fence[0] === token[1]![0] && token[1]!.length >= fence.length && !token[2]?.trim()) fence = undefined;
      continue;
    }
    kept.push(fence === undefined ? line : '');
  }
  return kept.join('\n');
}

export function parseResumeTasksMarker(text: string): { readonly ids: readonly string[]; readonly malformed: readonly string[] } {
  const ids: string[] = [];
  const malformed: string[] = [];
  const seen = new Set<string>();
  for (const match of stripFenced(text).matchAll(RESUME_TASKS_MARKER)) {
    const body = match[1] ?? '';
    for (const part of body.split(/[,，]/)) {
      const token = part.trim();
      if (token === '') continue;
      if (!taskIdPattern.test(token)) {
        malformed.push(token.slice(0, 40));
        continue;
      }
      if (seen.has(token)) continue;
      seen.add(token);
      ids.push(token);
    }
  }
  return { ids, malformed };
}

export function evaluateResumeMarker(input: {
  readonly source: ResumeMarkerSource;
  readonly text: string;
  readonly allowed: ReadonlySet<string>;
  readonly already: ReadonlySet<string>;
  readonly closed: ReadonlySet<string>;
}): readonly ResumeMarkerDecision[] {
  const parsed = parseResumeTasksMarker(input.text);
  const out: ResumeMarkerDecision[] = [];
  if (input.source !== 'head-assistant') {
    for (const taskId of parsed.ids) out.push({ taskId, ok: false, reason: 'ignored-source' });
    for (const token of parsed.malformed) out.push({ taskId: token, ok: false, reason: 'ignored-source' });
    return out;
  }
  for (const token of parsed.malformed) out.push({ taskId: token, ok: false, reason: 'malformed' });
  for (const taskId of parsed.ids) {
    if (!input.allowed.has(taskId)) {
      out.push({ taskId, ok: false, reason: 'not-in-list' });
      continue;
    }
    if (input.closed.has(taskId)) {
      out.push({ taskId, ok: false, reason: 'closed' });
      continue;
    }
    if (input.already.has(taskId)) {
      out.push({ taskId, ok: false, reason: 'duplicate' });
      continue;
    }
    out.push({ taskId, ok: true, reason: 'ok' });
  }
  return out;
}
