/**
 * TASK-095 (DEC-95): 안전 종료 흐름의 타입. 이 모듈은 창·IPC·계약을 모른다(연결은 TASK-096).
 * 진행 상태(`ShutdownProgress`)는 직렬화 가능한 단순 값이라 TASK-096이 C-02 가산 타입으로 옮길 수 있다.
 */

export type ShutdownStepId = 'handover' | 'suspend-bodies' | 'stop-sessions' | 'cleanup' | 'quit';
export type ShutdownStepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';
export type ShutdownKind = 'normal' | 'cancelled' | 'forced';
export type ShutdownFlowStatus = 'idle' | 'running' | 'cancelled' | 'forced' | 'finished';

export interface ShutdownStepState {
  readonly id: ShutdownStepId;
  readonly status: ShutdownStepStatus;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  /** 이 단계의 제한 시간(ms). 넘으면 `failed`로 기록하고 다음 단계로 간다. */
  readonly timeoutMs: number;
  readonly detail: string | null;
}

export type BodySuspendResult = 'suspended' | 'idle' | 'failed' | 'timeout';

export type BodyTaskIdSource = 'session' | 'queue' | 'dispatch-ledger' | 'audit' | 'unknown';

export interface BodySuspendRecord {
  readonly sessionKey: string;
  readonly dept: string;
  readonly ai: string;
  readonly taskId: string | null;
  /** 중단 위치(마지막 단계). 알 수 없으면 `알 수 없음`. */
  readonly position: string;
  readonly result: BodySuspendResult;
  readonly error: string | null;
  /** TASK-234: 작업 ID를 어디서 채웠는지. 없으면 세션 스냅샷(또는 알 수 없음). */
  readonly source?: BodyTaskIdSource;
  readonly reason?: string | null;
}

export type HeadSummaryStatus = 'pending' | 'running' | 'included' | 'skipped';
export type HeadSummarySkipReason = 'no-head' | 'busy' | 'timeout' | 'error' | 'empty';

export interface ShutdownProgress {
  readonly runId: string;
  readonly kind: ShutdownKind;
  readonly flow: ShutdownFlowStatus;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly steps: readonly ShutdownStepState[];
  readonly bodies: readonly BodySuspendRecord[];
  readonly headSummary: { readonly status: HeadSummaryStatus; readonly reason: HeadSummarySkipReason | null };
  readonly handover: { readonly path: string; readonly written: boolean; readonly truncated: boolean; readonly error: string | null };
  readonly forcedMarkerWritten: boolean;
}

export interface ShutdownSessionInfo {
  readonly key: string;
  readonly role: 'Head' | 'Body';
  readonly dept: string;
  readonly ai: string;
  /** `SessionState`(STARTING·IDLE_PROMPT·BUSY·AWAITING_USER_TUI·PAUSED·SWITCHING_MODEL·EXITED)의 문자열 값. */
  readonly state: string;
  readonly taskId: string | null;
  /** TASK-234: `taskId` 보완 출처. 없으면 세션 값 그대로. */
  readonly taskIdSource?: BodyTaskIdSource;
  readonly taskIdReason?: string | null;
  readonly lastStep: string | null;
  readonly queuedCount: number;
  readonly pendingApprovals: number;
  readonly pendingChoices: number;
  /** 권한대행 중이면 원래 AI와 대행 AI(DEC-98 연계, 선택). 값이 없으면 인수인계서 출력은 이전과 같다. 채우는 일은 TASK-096. */
  readonly actingFor?: { readonly originalAi: string; readonly actingAi: string };
}

/** 세션 제어(주입). 실제 구현은 chat-service 등에 연결한다(TASK-096). */
export interface SessionControl {
  list(): readonly ShutdownSessionInfo[];
  /** 진행 중인 턴을 중단한다. */
  interrupt(key: string): Promise<void>;
  /** 이어가기(`--resume`) 가능한 상태로 저장한다. */
  saveResumable(key: string): Promise<void>;
  /** 세션을 정상 종료한다. */
  stop(key: string): Promise<void>;
}

/** Head에게 보내는 턴은 항상 `handover` 출처로 구분된다. */
export interface HeadBridge {
  /** 맥락 요약을 요청하고 다음 어시스턴트 응답 본문을 돌려준다(없으면 null). 제한 시간은 오케스트레이터가 건다. */
  requestSummary(request: { readonly headKey: string; readonly prompt: string; readonly origin: 'handover' }): Promise<string | null>;
  /** 중단된 Body가 있음을 알리는 턴 1회. 받아들여졌으면 true. */
  notifyResume(request: { readonly headKey: string; readonly text: string; readonly origin: 'handover' }): Promise<boolean>;
}

export interface FileStore {
  read(path: string): Promise<string | null>;
  /** 임시 파일에 쓴 뒤 이름 바꾸기. `keepPrevious`면 덮어쓰기 전 내용을 한 세대만 보관한다. */
  writeAtomic(path: string, text: string, options?: { readonly keepPrevious?: boolean }): Promise<void>;
  /** 강제 종료 표식용 동기 원자 쓰기. */
  writeAtomicSync(path: string, text: string): void;
}

export interface ShutdownTimer {
  readonly promise: Promise<void>;
  cancel(): void;
}

export interface Clock {
  now(): number;
  timer(ms: number): ShutdownTimer;
}

export interface QuitHooks {
  cleanupServices(): Promise<void>;
  cleanupPreview(): Promise<void>;
  quit(): void;
}

export interface ShutdownTimeouts {
  readonly handoverWrite: number;
  readonly headSummary: number;
  readonly bodyEach: number;
  readonly stopEach: number;
  readonly cleanupEach: number;
  readonly stepHandover: number;
  readonly stepSuspend: number;
  readonly stepStop: number;
  readonly stepCleanup: number;
}

export const DEFAULT_TIMEOUTS: ShutdownTimeouts = {
  handoverWrite: 10_000,
  headSummary: 90_000,
  bodyEach: 15_000,
  stopEach: 10_000,
  cleanupEach: 8_000,
  // 단계 제한은 안쪽 제한의 합보다 넉넉하게(S1: 쓰기·리비전 두 번 + 요약 90초, S2: 중단 + 인수인계서 쓰기, S3: Body 병렬 뒤 Head).
  stepHandover: 140_000,
  stepSuspend: 40_000,
  stepStop: 25_000,
  stepCleanup: 20_000,
};

export const DEFAULT_HANDOVER_PATH = '_ai_hub/00_plan/RESTART_HANDOVER.md';
export const DEFAULT_FORCED_MARKER_PATH = '_ai_hub/00_plan/RESTART_FORCED.json';
/** TASK-234: 중단 작업 목록. `RESTART_FORCED.json`과 같은 폴더. */
export const DEFAULT_RESUME_SIDECAR_PATH = '_ai_hub/00_plan/RESTART_RESUME.json';

export interface ShutdownOptions {
  readonly session: SessionControl;
  readonly head: HeadBridge;
  readonly files: FileStore;
  readonly hooks: QuitHooks;
  readonly clock?: Clock;
  /** `STATUS.md` 리비전(읽기 값). 못 읽으면 null. */
  readonly statusRevision?: () => Promise<string | null>;
  /** 비밀 마스킹(주입). 기본은 shutdown/mask.ts. */
  readonly mask?: (text: string) => string;
  readonly paths?: { readonly handover?: string; readonly forcedMarker?: string; readonly resumeSidecar?: string };
  readonly timeouts?: Partial<ShutdownTimeouts>;
  readonly maxHandoverChars?: number;
  readonly maxSummaryChars?: number;
  readonly makeRunId?: () => string;
}

export interface ForcedMarker {
  readonly kind: 'forced';
  readonly runId: string;
  readonly forcedAt: string;
  readonly lastStep: ShutdownStepId | null;
}
