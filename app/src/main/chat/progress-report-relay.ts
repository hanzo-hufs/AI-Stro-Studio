/**
 * TASK-357 REQ-1 (DEC-503): Body 중간보고 파서·Head 중계·자동 재개 가드.
 * 코드펜스/인라인 코드 안 마커는 무시한다. Body→Head 중계만 하며 타 Body API는 두지 않는다.
 */
import { redactSecrets } from '../shutdown/mask';

const CONTROL_AND_BIDI = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const PROGRESS_MARKER = /<!--\s*PROGRESS-REPORT:\s*(\{[\s\S]*?\})\s*-->/g;
const REQUEST_MARKER = /<!--\s*REQUEST-PROGRESS-REPORT:\s*(\{[\s\S]*?\})\s*-->/g;
const REPORT_COMPLETE = /<!--\s*REPORT-COMPLETE:/;
const ROLE_KEY = /^role-[A-Za-z0-9_-]{1,64}$/;
const TASK_ID = /^TASK-\d{3}(?:-(?:R|H)\d+)?$/;
const FIELD_MAX = 200;
const FILES_MAX = 20;
const DEFAULT_NOTICE_COOLDOWN_MS = 15_000;
const DEFAULT_AUTO_RESUME_COOLDOWN_MS = 30_000;
const DEFAULT_REQUEST_COOLDOWN_MS = 10_000;
/** SEC-07: 세션·작업당 연속 자동 재개 상한(무한 재개 루프 방지). */
export const MAX_CONSECUTIVE_AUTO_RESUMES = 3;
/** SEC-CL08: 세션 단위 총 자동 재개 상한(작업 ID 회전 무한 재개 차단). 완료 마커가 오면 리셋된다. */
export const MAX_SESSION_AUTO_RESUMES = 6;

export interface ProgressReport {
  readonly taskId: string;
  readonly stage: string;
  readonly editedFiles: readonly string[];
  readonly remaining: string;
  readonly blocked: boolean;
  readonly blockerReason?: string;
}

export interface ProgressReportRequest {
  readonly roleKey: string;
  readonly taskId: string | null;
}

export interface ProgressRelayDeps {
  readonly cooldownMs?: number;
  readonly autoResumeCooldownMs?: number;
  readonly requestCooldownMs?: number;
  readonly now?: () => number;
}

export interface IngestBodyProgressInput {
  readonly sessionId: string;
  readonly projectId: string;
  readonly roleKey: string;
  readonly dept: string;
  readonly cli: string;
  readonly text: string;
  /** SEC-CL08: 현재 세션에 배정된 작업 ID(선택). 제공 시 보고의 taskId와 일치할 때만 자동 재개한다. */
  readonly assignedTaskId?: string | null;
}

export interface BodyProgressRelayResult {
  readonly report: ProgressReport | null;
  readonly notice: string | null;
  readonly shouldAutoResume: boolean;
}

export interface ProgressReportRelay {
  ingestBody(input: IngestBodyProgressInput): BodyProgressRelayResult;
  ingestHead(text: string): readonly ProgressReportRequest[];
  clearProject(projectId: string): void;
}

function stripFencedAndInline(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of lines) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (match) {
      const marker = match[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        kept.push('');
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().length === marker.length) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        kept.push('');
        continue;
      }
    }
    if (inFence) {
      kept.push('');
      continue;
    }
    kept.push(line.replace(/`[^`]*`/g, ' '));
  }
  return kept.join('\n');
}

function sanitizeField(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = redactSecrets(value.replace(CONTROL_AND_BIDI, '')).trim();
  if (cleaned.length < 1) return null;
  return cleaned.slice(0, max);
}

function sanitizeTaskId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(CONTROL_AND_BIDI, '').trim();
  if (cleaned.length === 0) return '';
  return TASK_ID.test(cleaned) ? cleaned : '';
}

function parseEditedFiles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= FILES_MAX) break;
    const cleaned = sanitizeField(item, 240);
    if (cleaned === null) continue;
    out.push(cleaned);
  }
  return out;
}

function parseProgressPayload(raw: string): ProgressReport | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const stage = sanitizeField(record.stage, FIELD_MAX);
  const remaining = sanitizeField(record.remaining, FIELD_MAX);
  if (stage === null || remaining === null) return null;
  const blocked = record.blocked === true;
  const blockerReason = blocked ? (sanitizeField(record.blockerReason, FIELD_MAX) ?? undefined) : undefined;
  return {
    taskId: sanitizeTaskId(record.taskId),
    stage,
    editedFiles: parseEditedFiles(record.editedFiles),
    remaining,
    blocked,
    ...(blockerReason === undefined ? {} : { blockerReason }),
  };
}

function parseRequestPayload(raw: string): ProgressReportRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.roleKey !== 'string') return null;
  const roleKey = record.roleKey.replace(CONTROL_AND_BIDI, '').trim();
  if (!ROLE_KEY.test(roleKey) || roleKey === 'role-0') return null;
  const taskRaw = typeof record.taskId === 'string' ? record.taskId.replace(CONTROL_AND_BIDI, '').trim() : '';
  const taskId = taskRaw.length === 0 ? null : (TASK_ID.test(taskRaw) ? taskRaw : null);
  if (taskRaw.length > 0 && taskId === null) return null;
  return { roleKey, taskId };
}

export function extractProgressReport(text: string): ProgressReport | null {
  const reports = extractProgressReports(text);
  return reports[reports.length - 1] ?? null;
}

export function extractProgressReports(text: string): readonly ProgressReport[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const visible = stripFencedAndInline(text).replace(CONTROL_AND_BIDI, '');
  const out: ProgressReport[] = [];
  for (const match of visible.matchAll(PROGRESS_MARKER)) {
    const raw = match[1];
    if (raw === undefined) continue;
    const parsed = parseProgressPayload(raw);
    if (parsed === null) continue;
    out.push(parsed);
  }
  return out;
}

export function extractProgressReportRequests(text: string): readonly ProgressReportRequest[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const visible = stripFencedAndInline(text).replace(CONTROL_AND_BIDI, '');
  const out: ProgressReportRequest[] = [];
  const seen = new Set<string>();
  for (const match of visible.matchAll(REQUEST_MARKER)) {
    const raw = match[1];
    if (raw === undefined) continue;
    const parsed = parseRequestPayload(raw);
    if (parsed === null) continue;
    const key = `${parsed.roleKey}\0${parsed.taskId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
  }
  return out;
}

export function hasUnfencedReportComplete(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  return REPORT_COMPLETE.test(stripFencedAndInline(text));
}

export function buildMainProgressReportRequest(taskId?: string | null): string {
  const id = typeof taskId === 'string' ? taskId.replace(CONTROL_AND_BIDI, '').trim() : '';
  const exampleJson = JSON.stringify({
    taskId: id,
    stage: '현재 단계 한 줄',
    editedFiles: ['상대경로.ts'],
    remaining: '남은 일',
    blocked: false,
  });
  const taskLabel = id.length > 0 ? id : '현재 작업';
  return [
    `${taskLabel}의 중간 진행 상황을 지금 보고하세요.`,
    '코드펜스와 인라인 코드 밖의 일반 텍스트에 아래 마커를 한 줄로 넣고, 같은 턴에서 보고 직후 즉시 이어서 진행하세요.',
    `<!-- PROGRESS-REPORT: ${exampleJson} -->`,
  ].join('\n');
}

export function formatProgressReportNotice(input: {
  readonly dept: string;
  readonly cli?: string;
  readonly report: ProgressReport;
}): string {
  const who = input.cli === undefined || input.cli.length === 0 ? input.dept : `${input.dept} (${input.cli})`;
  const files = input.report.editedFiles.length === 0 ? '없음' : input.report.editedFiles.join(', ');
  const blocked = input.report.blocked
    ? `막힘 있음${input.report.blockerReason === undefined ? '' : ` (${input.report.blockerReason})`}`
    : '막힘 없음';
  const task = input.report.taskId.length > 0 ? input.report.taskId : '(작업 ID 없음)';
  return [
    `[중간보고] ${who}`,
    `작업: ${task}`,
    `단계: ${input.report.stage}`,
    `수정 파일: ${files}`,
    `남은 일: ${input.report.remaining}`,
    blocked,
  ].join('\n');
}

export function buildProgressAutoResumePrompt(taskId?: string | null): string {
  const id = typeof taskId === 'string' ? taskId.replace(CONTROL_AND_BIDI, '').trim() : '';
  const label = id.length > 0 ? id : '현재 작업';
  return [
    `${label} 중간보고만 하고 턴이 끝났습니다. 보고서는 아직 완료 마커가 없습니다.`,
    '같은 작업을 즉시 이어서 진행하세요. 완료되면 코드펜스 밖에 `<!-- REPORT-COMPLETE:` 마커를 남기세요.',
  ].join('\n');
}

export function createProgressReportRelay(deps: ProgressRelayDeps = {}): ProgressReportRelay {
  const noticeCooldownMs = deps.cooldownMs ?? DEFAULT_NOTICE_COOLDOWN_MS;
  const autoResumeCooldownMs = deps.autoResumeCooldownMs ?? DEFAULT_AUTO_RESUME_COOLDOWN_MS;
  const requestCooldownMs = deps.requestCooldownMs ?? DEFAULT_REQUEST_COOLDOWN_MS;
  const now = deps.now ?? Date.now;
  const lastNotice = new Map<string, number>();
  const lastAutoResume = new Map<string, number>();
  const autoResumeCount = new Map<string, number>();
  const sessionAutoResumeCount = new Map<string, number>();
  const lastRequest = new Map<string, number>();
  const sessionProject = new Map<string, string>();

  return {
    ingestBody(input) {
      const report = extractProgressReport(input.text);
      if (report === null) {
        return { report: null, notice: null, shouldAutoResume: false };
      }
      sessionProject.set(input.sessionId, input.projectId);
      const at = now();
      const noticeKey = `${input.projectId}\0${input.roleKey}\0${report.taskId}\0${report.stage}`;
      const prevNotice = lastNotice.get(noticeKey);
      let notice: string | null = null;
      if (prevNotice === undefined || at - prevNotice >= noticeCooldownMs) {
        lastNotice.set(noticeKey, at);
        notice = formatProgressReportNotice({ dept: input.dept, cli: input.cli, report });
      }
      const complete = hasUnfencedReportComplete(input.text);
      const resumeKey = `${input.sessionId}\0${report.taskId}`;
      if (complete || report.blocked === true) {
        autoResumeCount.delete(resumeKey);
        // SEC-CL08: 완료·막힘 신호가 오면 세션 총 재개 예산도 리셋한다(작업 경계 기준).
        sessionAutoResumeCount.delete(input.sessionId);
      }
      const prevResume = lastAutoResume.get(resumeKey);
      const count = autoResumeCount.get(resumeKey) ?? 0;
      const sessionCount = sessionAutoResumeCount.get(input.sessionId) ?? 0;
      // SEC-CL08: assignedTaskId가 제공되면 현재 배정된 작업 ID와 보고의 taskId가 일치할 때만 자동 재개한다(회전 우회 차단).
      const assignedId = input.assignedTaskId;
      const assignmentOk = assignedId === undefined || assignedId === null || assignedId === '' || report.taskId === assignedId;
      const shouldAutoResume = !complete && report.blocked !== true
        && count < MAX_CONSECUTIVE_AUTO_RESUMES
        && sessionCount < MAX_SESSION_AUTO_RESUMES
        && assignmentOk
        && (prevResume === undefined || at - prevResume >= autoResumeCooldownMs);
      if (shouldAutoResume) {
        lastAutoResume.set(resumeKey, at);
        autoResumeCount.set(resumeKey, count + 1);
        sessionAutoResumeCount.set(input.sessionId, sessionCount + 1);
      }
      return { report, notice, shouldAutoResume };
    },
    ingestHead(text) {
      const requests = extractProgressReportRequests(text);
      if (requests.length === 0) return [];
      const at = now();
      const accepted: ProgressReportRequest[] = [];
      for (const request of requests) {
        const key = `${request.roleKey}\0${request.taskId ?? ''}`;
        const prev = lastRequest.get(key);
        if (prev !== undefined && at - prev < requestCooldownMs) continue;
        lastRequest.set(key, at);
        accepted.push(request);
      }
      return accepted;
    },
    clearProject(projectId) {
      const noticePrefix = `${projectId}\0`;
      for (const key of lastNotice.keys()) if (key.startsWith(noticePrefix)) lastNotice.delete(key);
      for (const [sessionId, owner] of sessionProject) {
        if (owner !== projectId) continue;
        sessionProject.delete(sessionId);
        const resumePrefix = `${sessionId}\0`;
        for (const key of lastAutoResume.keys()) if (key.startsWith(resumePrefix)) lastAutoResume.delete(key);
        for (const key of autoResumeCount.keys()) if (key.startsWith(resumePrefix)) autoResumeCount.delete(key);
        sessionAutoResumeCount.delete(sessionId);
      }
      lastRequest.clear();
    },
  };
}
