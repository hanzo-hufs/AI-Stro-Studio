/**
 * DEC-503 (Q-325: 1안): Body 세션 강제전송(steer) 중간보고 요청 문구 · 마커 파서 · Head 중계 포매터(순수 함수).
 */

export interface ProgressReportPayload {
  readonly taskId: string;
  readonly stage: string;
  readonly editedFiles: readonly string[];
  readonly remaining: string;
  readonly blocked: boolean;
  readonly blockerReason?: string;
}

const MAX_TASK_ID_LEN = 40;
const MAX_STAGE_LEN = 200;
const MAX_REMAINING_LEN = 200;
const MAX_FILE_LEN = 260;
const MAX_FILES_COUNT = 20;
const MAX_BLOCKER_LEN = 200;
const MAX_DEPT_LEN = 80;
const MAX_CLI_LEN = 40;

const PROGRESS_MARKER_LINE_RE = /<!--\s*PROGRESS-REPORT:\s*(\{.*\})\s*-->/g;
const CODE_FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/;
// C0/C1 제어 문자 및 BiDi 재정렬 문자 제거
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function cleanSingleLine(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function cleanFiles(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= MAX_FILES_COUNT) break;
    const cleaned = cleanSingleLine(item, MAX_FILE_LEN);
    if (cleaned !== '') out.push(cleaned);
  }
  return out;
}

/**
 * 강제전송(steer)으로 Body 세션에 보낼 중간보고 요청 문구를 생성한다.
 * 보고 직후 같은 턴에서 중단했던 원래 작업을 즉시 이어서 진행하도록 명시한다.
 */
export function buildProgressReportRequest(taskId?: string | null): string {
  const normalizedTaskId = cleanSingleLine(taskId ?? '', MAX_TASK_ID_LEN);
  const taskLabel = normalizedTaskId !== '' ? `(${normalizedTaskId}) ` : '';
  const exampleJson = JSON.stringify({
    taskId: normalizedTaskId,
    stage: '현재 단계 1줄',
    editedFiles: [],
    remaining: '남은 작업 1줄',
    blocked: false,
  });

  return [
    `[중간보고 요청] ${taskLabel}지금까지의 진행 상황을 3~4줄로 짧게 보고해 주세요.`,
    '보고 마지막에는 코드펜스(```) 밖 일반 텍스트 한 줄로 아래 마커를 정확히 출력해 주세요:',
    `<!-- PROGRESS-REPORT: ${exampleJson} -->`,
    '중요: 중간보고 직후 멈추거나 대기하지 말고, 같은 턴에서 중단했던 원래 작업을 즉시 이어서 진행하세요.',
  ].join('\n');
}

/**
 * 코드펜스(``` / ~~~) 밖 일반 텍스트 줄에서 마지막 유효 `PROGRESS-REPORT` 마커를 파싱한다.
 * 깨진 JSON, 비객체, 빈 stage는 무시하며 유효한 마커가 없으면 `null`을 반환한다.
 */
export function parseProgressReportMarker(text: string): ProgressReportPayload | null {
  if (typeof text !== 'string' || text === '') return null;

  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let lastValid: ProgressReportPayload | null = null;

  for (const line of lines) {
    const fenceMatch = CODE_FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().length === marker.length) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    if (inFence) continue;

    PROGRESS_MARKER_LINE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PROGRESS_MARKER_LINE_RE.exec(line)) !== null) {
      const rawJson = match[1];
      if (!rawJson) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        continue;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;
      const stage = cleanSingleLine(obj.stage, MAX_STAGE_LEN);
      if (stage === '') continue;

      const taskId = cleanSingleLine(obj.taskId, MAX_TASK_ID_LEN);
      const editedFiles = cleanFiles(obj.editedFiles);
      const remaining = cleanSingleLine(obj.remaining, MAX_REMAINING_LEN);
      const blocked = obj.blocked === true;
      const blockerReason = cleanSingleLine(obj.blockerReason, MAX_BLOCKER_LEN);

      lastValid = {
        taskId,
        stage,
        editedFiles,
        remaining,
        blocked,
        ...(blockerReason !== '' ? { blockerReason } : {}),
      };
    }
  }

  return lastValid;
}

/**
 * Head가 사용자에게 쉬운 한국어로 브리핑할 수 있도록 중간보고 구조화 중계 문구를 생성한다.
 */
export function formatProgressReportForHead(input: {
  readonly dept: string;
  readonly cli?: string;
  readonly report: ProgressReportPayload;
}): string {
  const dept = cleanSingleLine(input.dept, MAX_DEPT_LEN) || '담당 부서';
  const cli = cleanSingleLine(input.cli ?? '', MAX_CLI_LEN);
  const taskId = cleanSingleLine(input.report.taskId, MAX_TASK_ID_LEN);
  const stage = cleanSingleLine(input.report.stage, MAX_STAGE_LEN);
  const remaining = cleanSingleLine(input.report.remaining, MAX_REMAINING_LEN);
  const files = cleanFiles(input.report.editedFiles);
  const blockerReason = cleanSingleLine(input.report.blockerReason ?? '', MAX_BLOCKER_LEN);

  const actor = cli !== '' ? `${dept} (${cli})` : dept;
  const taskLabel = taskId !== '' ? ` · ${taskId}` : '';
  const filesText = files.length > 0 ? files.join(', ') : '없음';
  const statusText = input.report.blocked
    ? `막힘 있음${blockerReason !== '' ? ` (${blockerReason})` : ''}`
    : '막힘 없음 (계속 진행 중)';

  return [
    `[중간보고 수신] ${actor}${taskLabel}`,
    `- 현재 단계: ${stage || '미기재'}`,
    `- 수정 파일: ${filesText}`,
    `- 남은 작업: ${remaining || '미기재'}`,
    `- 상태: ${statusText}`,
    '위 진행 상황을 사용자에게 쉬운 한국어 2~3줄로 브리핑해 주세요.',
  ].join('\n');
}
