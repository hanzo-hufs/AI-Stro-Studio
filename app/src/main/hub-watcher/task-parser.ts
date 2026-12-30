import type { AiId, ContractRef, DependencyGrade, HubEvent, TaskSize } from '../../../contracts/hub-events';
import { firstHeaderToken, headerFields, proseLines, taskIdPattern, taskIds, unmark } from './markdown';

export interface ParsedTask {
  readonly event: Extract<HubEvent, { type: 'task.issued' }>;
  readonly predecessors: readonly string[];
  readonly supersedes: string | null;
  readonly workType: string | null;
  readonly contractRefsValid: boolean;
  readonly assignmentMode?: 'user-pinned';
}

/** TASK-198: 지시서가 발행되지 않은 이유(가산 전용 — 허용·거부 판정 규칙은 기존과 같다). */
export type TaskRejectionCode =
  | 'invalid-task-id'
  | 'missing-required-field'
  | 'contract-refs-format'
  | 'contract-refs-duplicate'
  | 'contract-refs-required';

export interface TaskRejection {
  readonly code: TaskRejectionCode;
  /** 문제가 된 머리 필드 이름(여러 개면 `작업 ID, 작업 크기`처럼 쉼표로 구분). */
  readonly field: string;
  /** 지시서에서 읽힌 원문 값(표시용 정리는 `formatTaskRejectionDetail`이 한다). */
  readonly value: string;
}

export interface TaskParseResult {
  readonly task: ParsedTask | null;
  readonly rejection: TaskRejection | null;
}

/** 지시서 `참조 계약` 허용 형식 안내(경고 문구용). */
export const TASK_CONTRACT_REF_FORMAT = '비우기, "없음", "해당 없음", 또는 "C-02 app/contracts/ipc-channels.ts @ 2.4.0 / SHA-256 <64자 해시>"';
const REQUIRED_FIELD_FORMAT = '작업 ID "TASK-000", 작업 크기 "S"·"M"·"L", 의존 등급 "D0"·"D1"·"D2"';
const TASK_REJECTION_PREFIX = '지시서 필수 필드 또는 계약 참조를 확인할 수 없습니다.';
const TASK_REJECTION_CODES: readonly TaskRejectionCode[] = [
  'invalid-task-id', 'missing-required-field', 'contract-refs-format', 'contract-refs-duplicate', 'contract-refs-required',
];

/** 경고에 싣는 읽힌 값: 마크다운 백틱 꾸밈을 벗기고 제어·서식 문자를 지워 유니코드 기준 앞 80자만 남긴다. */
export function previewTaskFieldValue(value: string): string {
  const cleaned = value
    .replace(/[\t\n\r\v\f]/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^`+|`+$/g, '')
    .trim();
  const chars = Array.from(cleaned);
  return chars.length <= 80 ? cleaned : chars.slice(0, 80).join('');
}

/** TASK-198 REQ-1: 거부 경고 `detail`에 지시서 경로·문제 필드·읽힌 값(앞 80자)·허용 형식 예시·사유 코드를 담는다. */
export function formatTaskRejectionDetail(taskPath: string, rejection: TaskRejection): string {
  const raw = previewTaskFieldValue(rejection.value);
  const value = raw === '' ? '(빈 값)' : raw;
  // 여러 필드가 한꺼번에 빠진 경우의 값은 이미 `작업 ID=…; 작업 크기=…` 꼴로 조합되어 있어 따옴표를 덧붙이지 않는다.
  const combined = rejection.code === 'missing-required-field' && rejection.field.includes(',');
  const shown = combined ? value : `"${value}"`;
  const example = rejection.field.startsWith('참조 계약') ? TASK_CONTRACT_REF_FORMAT : REQUIRED_FIELD_FORMAT;
  return `${TASK_REJECTION_PREFIX} 지시서 ${taskPath} · 문제 필드: ${rejection.field} · 읽힌 값: ${shown} · 허용 형식: ${example} (사유: ${rejection.code})`;
}

/** TASK-198 REQ-2: 경고 `detail`이 지시서 거부 경고면 사유 코드를 돌려준다(감사 로그용). */
export function taskRejectionCodeFromDetail(detail: string): TaskRejectionCode | null {
  if (!detail.startsWith(`${TASK_REJECTION_PREFIX} 지시서 `)) return null;
  const match = /\(사유: ([a-z-]+)\)$/.exec(detail);
  if (!match) return null;
  return TASK_REJECTION_CODES.find((code) => code === match[1]) ?? null;
}

/** 선두 토큰이 `없음`/`해당 없음`인지. 백틱·괄호·이탤릭 부연을 허용한다. */
function noneReference(text: string): boolean {
  const raw = text.trim();
  const fromTicks = raw.startsWith('`') ? firstHeaderToken(raw) : '';
  const source = fromTicks || unmark(raw);
  return /^(?:해당 없음|없음)(?=$|\s|\*|[(（])/.test(source.trim());
}

/** TASK-198: 기존 `참조 계약` 판정 규칙을 그대로 두고 거부 사유(형식 위반 행·중복 경로)만 덧붙여 돌려준다. */
function parseReferencesDetailed(value: string, dep?: DependencyGrade): { contracts: ContractRef[]; valid: boolean; invalidRow: string | null; duplicate: boolean } {
  const rows = value.split('\n').map((row) => row.trim()).filter(Boolean);
  if (!rows.length || /^(?:해당 없음|없음)$/.test(unmark(value))) return { contracts: [], valid: true, invalidRow: null, duplicate: false };
  // D1은 계약 행 형식을 엄격히 유지한다. D0/D2만 선두 `없음`/`해당 없음`+부연을 빈 계약으로 수용한다.
  if (dep !== 'D1' && noneReference(rows[0]!)) return { contracts: [], valid: true, invalidRow: null, duplicate: false };
  const contracts: ContractRef[] = [];
  let invalidRow: string | null = null;
  for (const row of rows) {
    const input = row.slice(0, 512);
    const fields = input.length === row.length ? /^(?:-\s*)?(?:`?(C-\d+)`?(?:[·:]\s*|\s+(?:[·:]\s*)?)(?=\S|$))?`?([^`@]+)(?:`\s*)?@\s*`?([\w.-]+)`?\s*\/\s*SHA-256\s*`?([a-f0-9]{64})`?\s*$/i.exec(input) : null;
    if (!fields) {
      if (invalidRow === null) invalidRow = input;
      continue;
    }
    contracts.push({ id: fields[1] ?? '', path: fields[2]!.trim(), version: fields[3]!, sha256: fields[4]!.toLowerCase() });
  }
  const duplicate = contracts.length === rows.length && new Set(contracts.map((ref) => ref.path)).size !== contracts.length;
  return { contracts, valid: contracts.length === rows.length && !duplicate, invalidRow, duplicate };
}

/**
 * TASK-097: 머리 필드 `담당 부서`의 값 = 마크다운 꾸밈(백틱·`*`)과 괄호 설명(`*(…)*`·`(…)`)을 뺀 부서 이름.
 * 비어 있거나 `해당 없음`·`없음`이면 지정 없음(undefined). 같은 필드가 머리에 두 번 있으면 headerFields가 빈 값으로 만들어 지정 없음이 된다.
 */
function parseDepartment(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  // 앞 256자만 읽는다(지시서 파일은 에이전트가 쓰는 신뢰할 수 없는 텍스트라, 긴 공백 줄에서 정규식이 이차 시간이 되지 않게 한다).
  const text = value.trim().slice(0, 256);
  const ticked = /^`([^`]*)`/.exec(text)?.[1];
  const raw = (ticked ?? text.split(/\*?\(/)[0] ?? '').replace(/[`*]/g, '').replace(/\t/g, ' ');
  // 제어·서식 문자(제로폭·방향 제어·줄 구분 등)는 공백 정리 **전에** 검사한다(정리가 먼저면 줄 구분 문자가 공백으로 바뀌어 검사가 무의미해진다).
  // 이런 값은 사람이 읽는 이름과 다를 수 있어 지정 없음으로 본다(첫 Body로 배정). NBSP 같은 일반 공백류는 아래에서 한 칸 공백이 된다.
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(raw)) return undefined;
  const name = raw.replace(/\s+/g, ' ').trim();
  if (name === '' || name.length > 120 || /^(?:해당 없음|없음)$/.test(name)) return undefined;
  return name;
}

/** 첫 H1에서 지시서 표식만 걷어내고 표시할 제목을 만든다. */
export function parseTaskTitle(lines: readonly string[], taskId: string): string | undefined {
  if (!taskIdPattern.test(taskId)) return undefined;
  const heading = lines.find((line) => /^ {0,3}#[ \t]+/.test(line));
  if (heading === undefined) return undefined;
  const idPrefix = new RegExp('^(?:\\[' + taskId + '\\]|' + taskId + '(?![\\w-]))');
  const title = heading
    .replace(/^ {0,3}#[ \t]+/, '')
    .replace(/[\t\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}\x60*]/gu, '')
    .trim()
    .replace(/^지시서(?:\s*:\s*|$)/, '')
    .replace(/^[\s:—·-]+/, '')
    .replace(idPrefix, '')
    .replace(/^[\s:—·-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (title === '') return undefined;
  const chars = Array.from(title);
  return chars.length <= 80 ? title : chars.slice(0, 79).join('') + '…';
}

export function parseTask(text: string, ai: AiId, taskId: string): ParsedTask | null {
  return parseTaskResult(text, ai, taskId).task;
}

/**
 * TASK-198: `parseTask`와 같은 결과에 더해, 발행되지 않았을 때의 거부 사유를 함께 돌려준다.
 * 판정 규칙은 `parseTask`와 완전히 같다(수용/거부가 갈리는 지점만 사유로 기록한다).
 */
export function parseTaskResult(text: string, ai: AiId, taskId: string): TaskParseResult {
  if (!taskIdPattern.test(taskId)) {
    return { task: null, rejection: { code: 'invalid-task-id', field: '지시서 파일 이름', value: taskId } };
  }
  const lines = proseLines(text);
  const fields = headerFields(lines);
  const sizeRaw = fields.get('작업 크기') ?? fields.get('크기') ?? '';
  const depRaw = fields.get('의존 등급') ?? '';
  const size = /^[SML](?=\s|$|\()/.exec(firstHeaderToken(sizeRaw) || unmark(sizeRaw))?.[0] as TaskSize | undefined;
  const dep = /^D[012](?=\s|$|\()/.exec(firstHeaderToken(depRaw) || unmark(depRaw))?.[0] as DependencyGrade | undefined;
  const idRaw = fields.get('작업 ID') ?? '';
  const missing: { readonly name: string; readonly raw: string }[] = [];
  if (firstHeaderToken(idRaw) !== taskId && unmark(idRaw) !== taskId) missing.push({ name: '작업 ID', raw: idRaw });
  if (!size) missing.push({ name: '작업 크기', raw: sizeRaw });
  if (!dep) missing.push({ name: '의존 등급', raw: depRaw });
  if (missing.length > 0) {
    return {
      task: null,
      rejection: {
        code: 'missing-required-field',
        field: missing.map((item) => item.name).join(', '),
        value: missing.map((item) => `${item.name}=${item.raw === '' ? '(빈 값)' : item.raw}`).join('; '),
      },
    };
  }
  const model = fields.get('권장 모델 / 추론 수준') ?? '';
  const recommendedModel = ( /^`([^`]+)`/.exec(model)?.[1] ?? model.split(/\s+\*?\(/)[0]?.trim()) || null;
  const refs = [...fields].filter(([name]) => /^참조 계약(?:$|\s|\()/.test(name));
  const refValue = refs[0]?.[1] ?? '';
  const parsed = parseReferencesDetailed(refValue, dep);
  const dept = parseDepartment(fields.get('담당 부서'));
  const title = parseTaskTitle(lines, taskId);
  const pinned = /^(?:사용자 지정|`사용자 지정`)$/.test(fields.get('배정 방식')?.trim() ?? '');
  const contractRefsValid = refs.length <= 1 && parsed.valid && (dep !== 'D1' || parsed.contracts.length > 0);
  const parsedTask: ParsedTask = {
    event: {
      type: 'task.issued', ai, taskId, size: size!, dep: dep!, recommendedModel, contracts: parsed.contracts,
      ...(dept === undefined ? {} : { dept }), ...(title === undefined ? {} : { title }),
    },
    predecessors: taskIds(fields.get('선행 작업 / 의존성') ?? fields.get('선행 작업') ?? ''),
    supersedes: taskIds(fields.get('대체 대상 지시서') ?? '')[0] ?? null,
    workType: unmark(fields.get('작업 유형') ?? '') || null,
    ...(pinned ? { assignmentMode: 'user-pinned' as const } : {}),
    contractRefsValid,
  };
  if (contractRefsValid) return { task: parsedTask, rejection: null };
  if (refs.length > 1) return { task: parsedTask, rejection: { code: 'contract-refs-format', field: '참조 계약', value: refs.map(([, value]) => value.trim()).filter(Boolean).join(' / ') } };
  if (parsed.invalidRow !== null) return { task: parsedTask, rejection: { code: 'contract-refs-format', field: '참조 계약', value: parsed.invalidRow } };
  if (parsed.duplicate) return { task: parsedTask, rejection: { code: 'contract-refs-duplicate', field: '참조 계약', value: refValue } };
  return { task: parsedTask, rejection: { code: 'contract-refs-required', field: '참조 계약', value: refValue } };
}
