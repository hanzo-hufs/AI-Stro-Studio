/**
 * C-03 _ai_hub 워처 이벤트 · 상태 머신 계약 (AI-Stro v5.0)
 * 버전: 1.6.0 · 상태: TASK-156 가산 반영(CONTRACTS.md 등록은 Head 몫; 1.5.0까지는 rev-24 고정)
 * 근거: TASK-011 보고서 §4-3-1~§4-3-3, DEC-06(완료 마커), DEC-29 ④·DEC-30 ②(산출물 감지), DEC-47/48(4-AI `copilot` 확장), DEC-193·DEC-194·DEC-196(딥시크 5번째 AI), DEC-230(작업 한 줄 요약)
 * 변경 1.6.0(TASK-156 · DEC-236, 가산만): `AiId`를 `'grok'`(6번째 AI Grok Build, Body 전용)까지 넓혔다. `GROK_AI_ID`·`AI_IDS`(6종 목록)를 더했다. `AnyAiId`는 `AiId` 호환 별칭 그대로.
 * 변경 1.5.0(DEC-230, 가산만): `task.issued`에 선택 필드 `title?: string`(지시서 제목 한 줄 요약, 없으면 생략). 기존 값·필드는 그대로.
 * 변경 1.4.0(TASK-139, 가산만): `AiId`를 `'deepseek'`까지 넓혔다(DEC-201). `AnyAiId`는 TASK-138 호환 별칭으로 남긴다.
 * 변경 1.3.0(TASK-138, 가산만): `AnyAiId`(= `AiId | 'deepseek'`)·`DEEPSEEK_AI_ID` 추가. `AiId`(4종)는 바꾸지 않는다 — `Record<AiId, …>`·`AiKey`로 선언된 기존 화면 코드가 수정 없이 컴파일되도록. 허브 워처 이벤트의 `ai`는 이번에 넓히지 않는다.
 * 변경 1.2.0(TASK-097, 가산만): `task.issued`에 선택 필드 `dept?: string`(지시서 머리 `담당 부서`, 없으면 키 자체가 없다). 기존 값·필드는 그대로.
 * 인코딩: UTF-8(무 BOM) · LF
 *
 * 원칙
 * - 앱은 _ai_hub/에 아무것도 쓰지 않는다(읽기 전용 워처). 앱 기록은 %APPDATA%\AI-Stro\ 에만 남긴다.
 * - 파일 이벤트 후 400ms 안정 + 2회 읽기 SHA-256 일치일 때만 확정한다. EBUSY/EPERM/EACCES는 50→800ms 5회 재시도.
 * - 완료 판정: 마지막 비어 있지 않은 줄이 정확히 `<!-- REPORT-COMPLETE: <파일명의 작업ID> -->`일 때만.
 */

import type { PreviewKind } from './preview-viewer';

export const HUB_EVENTS_CONTRACT_VERSION = '1.6.0' as const;

export const DEEPSEEK_AI_ID = 'deepseek' as const;
/** TASK-156 (DEC-236): 6번째 AI Grok Build(Body 전용). 허브 폴더는 `_ai_hub/grok/{tasks,reports}`. */
export const GROK_AI_ID = 'grok' as const;
export type AiId = 'claude' | 'codex' | 'gemini' | 'copilot' | typeof DEEPSEEK_AI_ID | typeof GROK_AI_ID;
/** 6종 목록(화면·검증 공용). */
export const AI_IDS: readonly AiId[] = ['claude', 'codex', 'gemini', 'copilot', 'deepseek', 'grok'];
/** @deprecated TASK-138 호환 별칭 — `AiId`를 쓴다. */
export type AnyAiId = AiId;

export type ReportState = 'ABSENT' | 'SETTLING' | 'IN_PROGRESS' | 'DRAFT' | 'COMPLETE' | 'MALFORMED' | 'STALE' | 'UNKNOWN';

export type SessionState = 'STARTING' | 'IDLE_PROMPT' | 'BUSY' | 'AWAITING_USER_TUI' | 'PAUSED' | 'SWITCHING_MODEL' | 'EXITED';

export type OverallStatus = '완료' | '부분완료' | '차단됨';

export type TaskSize = 'S' | 'M' | 'L';
export type DependencyGrade = 'D0' | 'D1' | 'D2';

export interface ContractRef {
  readonly id: string;
  readonly path: string;
  readonly version: string;
  readonly sha256: string;
}

export type ReportEvent =
  | 'file.created'
  | 'settled'
  | 'still.changing'
  | 'parsed.inProgressMarker'
  | 'parsed.noMarkers'
  | 'parsed.completeMarker'
  | 'parsed.malformedMarker'
  | 'heartbeat.stale'
  | 'file.modified'
  | 'read.failed';

/** 보고서 상태 머신 전이표(TASK-011 §4-3-2). PARSED는 즉시 분류되는 중간 단계라 상태로 두지 않는다. */
export const REPORT_STATE_TRANSITIONS: readonly { readonly from: ReportState | '*'; readonly on: ReportEvent; readonly to: ReportState }[] = [
  { from: 'ABSENT', on: 'file.created', to: 'SETTLING' },
  { from: 'SETTLING', on: 'still.changing', to: 'SETTLING' },
  { from: 'SETTLING', on: 'parsed.inProgressMarker', to: 'IN_PROGRESS' },
  { from: 'SETTLING', on: 'parsed.noMarkers', to: 'DRAFT' },
  { from: 'SETTLING', on: 'parsed.completeMarker', to: 'COMPLETE' },
  { from: 'SETTLING', on: 'parsed.malformedMarker', to: 'MALFORMED' },
  { from: 'IN_PROGRESS', on: 'heartbeat.stale', to: 'STALE' },
  { from: 'IN_PROGRESS', on: 'file.modified', to: 'SETTLING' },
  { from: 'DRAFT', on: 'file.modified', to: 'SETTLING' },
  { from: 'STALE', on: 'file.modified', to: 'SETTLING' },
  { from: 'COMPLETE', on: 'file.modified', to: 'SETTLING' },
  { from: 'MALFORMED', on: 'file.modified', to: 'SETTLING' },
  { from: '*', on: 'read.failed', to: 'UNKNOWN' },
];

/** 세션 상태별 자동 입력 허용 여부(TASK-011 §4-3-3). IDLE_PROMPT에서만 허용한다. */
export const AUTO_INPUT_ALLOWED: Readonly<Record<SessionState, boolean>> = {
  STARTING: false,
  IDLE_PROMPT: true,
  BUSY: false,
  AWAITING_USER_TUI: false,
  PAUSED: false,
  SWITCHING_MODEL: false,
  EXITED: false,
};

/** 타이밍 상수(ms). */
export const HUB_TIMING = {
  settleMs: 400,
  settleForceParseMs: 30_000,
  readRetryDelaysMs: [50, 100, 200, 400, 800],
  heartbeatStaleMs: 20 * 60_000,
  draftAlertMs: 30 * 60_000,
  idlePromptQuietMs: 3_000,
} as const;

export type HubWarningCode = 'READ_FAILED' | 'REV_DRIFT' | 'CONFLICT_COPY' | 'UNKNOWN_CLI_VERSION';

export type HubEvent =
  | {
      readonly type: 'task.issued';
      readonly ai: AiId;
      readonly taskId: string;
      readonly size: TaskSize;
      readonly dep: DependencyGrade;
      readonly recommendedModel: string | null;
      readonly contracts: readonly ContractRef[];
      /** 지시서 머리 `담당 부서`(예: `UI 개발팀`). 같은 AI의 여러 Body 중 이 이름의 부서로 배정한다. 없으면 이 키가 없다(1.2.0 가산). */
      readonly dept?: string;
      /** 지시서 제목 한 줄 요약(최대 80자). 없으면 생략한다(1.5.0 가산, DEC-230). */
      readonly title?: string;
    }
  | { readonly type: 'status.changed'; readonly taskId: string; readonly from: string | null; readonly to: string; readonly rev: number }
  | {
      readonly type: 'report.state';
      readonly ai: AiId;
      readonly taskId: string;
      readonly state: ReportState;
      readonly reqDone?: number;
      readonly reqTotal?: number;
      readonly overall?: OverallStatus;
      readonly section6Questions?: number;
      readonly declaredPaths?: readonly string[];
      readonly heartbeatAt?: string;
    }
  | {
      readonly type: 'contract.checked';
      readonly id: string;
      readonly path: string;
      readonly version: string;
      readonly hasBom: boolean;
      readonly crCount: number;
      readonly sha256: string;
      readonly registeredSha256: string | null;
      readonly status: '고정' | '변경중' | '폐기' | null;
    }
  | {
      /** 산출물 감지: 완료 보고서 §3의 생성·수정 경로 또는 작업 폴더의 새 파일 중 프리뷰 가능한 것. */
      readonly type: 'deliverable.detected';
      readonly kind: PreviewKind;
      readonly path: string;
      readonly sizeBytes: number;
      readonly sourceTaskId: string | null;
      readonly origin: 'report-section3' | 'workspace-watch' | 'localhost-url';
      readonly detectedAt: string;
    }
  | { readonly type: 'session.state'; readonly sessionId: string; readonly from: SessionState; readonly to: SessionState; readonly at: string }
  | { readonly type: 'hub.warning'; readonly code: HubWarningCode; readonly path: string; readonly detail: string };

export type HubEventType = HubEvent['type'];

/** 보고서 완료 마커를 판정한다. 마지막 비어 있지 않은 줄이 정확히 일치해야 한다. */
export function hasCompleteMarker(reportText: string, taskId: string): boolean {
  const lines = reportText.split('\n').map((l) => l.replace(/\r$/, ''));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line === undefined || line.trim() === '') continue;
    return line === `<!-- REPORT-COMPLETE: ${taskId} -->`;
  }
  return false;
}
