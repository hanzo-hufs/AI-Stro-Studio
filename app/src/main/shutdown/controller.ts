/**
 * TASK-180(Q-27:2 · DEC-95 · DEC-263): 안전 종료 컨트롤러. `ShutdownOrchestrator`(TASK-095, 창·IPC·세션을 모르는 코어)를 앱에 연결하는 어댑터 묶음이다.
 *
 * - **사용자 클릭/창 닫기 전용(C-02 보안 규칙 2):** 진입점은 `app:shutdown-start`·`app:shutdown-cancel` IPC 핸들러와 메인의 창 닫기·`before-quit` 판정뿐이다.
 *   메인 내부 체이닝·자동 배정은 이 컨트롤러를 부르지 않는다.
 * - **실행마다 새 오케스트레이터:** 인수인계서·강제 종료 표식 경로가 "그때 열려 있는 프로젝트"에 따라 달라 실행(`start`)마다 만든다. 취소로 끝난 뒤 다시 시작해도 된다.
 * - **종료를 영구히 막지 않는다:** 세션 어댑터의 어떤 실패도 오케스트레이터가 단계 실패로 기록하고 다음 단계로 간다(여기서 예외를 삼키거나 던지지 않고 그대로 넘긴다).
 * - 진행 상태가 바뀔 때마다 `onProgress`로 알린다(`app:shutdown-progress` 푸시).
 */

import path from 'node:path';
import { createNodeFileStore } from './file-store';
import { ShutdownOrchestrator, type CancelResult } from './orchestrator';
import { EMPTY_RESUME_EVIDENCE, resolveInterruptedTaskId, type ResumeEvidence } from './resolve-task';
import {
  DEFAULT_FORCED_MARKER_PATH, DEFAULT_HANDOVER_PATH, DEFAULT_RESUME_SIDECAR_PATH,
  type Clock, type FileStore, type HeadBridge, type QuitHooks, type SessionControl, type ShutdownProgress, type ShutdownSessionInfo, type ShutdownTimeouts,
} from './types';

// ── 어댑터: 채팅 서비스 → SessionControl · HeadBridge ───────────────────────────────

/** 채팅 서비스에서 이 어댑터가 쓰는 부분만(시험에서 가짜로 바꿀 수 있게). `ChatService`가 구조적으로 만족한다. */
export interface ShutdownChatPort {
  roleRuntime(projectId: string, roleKey: string): {
    readonly rank: 'Head' | 'Body';
    readonly cli: string;
    readonly sessionId: string | null;
    readonly state: string | null;
    readonly actingSessionKey: string | null;
    readonly originalCli: string | null;
  } | null;
  dispatchRoleState(projectId: string, roleKey: string): { readonly approvalCount: number };
  /** 터미널(PTY) 세션까지 포함한 열린 세션 수 계산용. */
  activitySessions(): readonly unknown[];
  modelContext(sessionId: string): { readonly state: string } | null;
  interrupt(sessionId: string): Promise<unknown>;
  close(sessionId: string): Promise<unknown>;
  sendInternal(sessionId: string, parts: readonly { readonly type: 'text'; readonly text: string }[], origin: 'handover'): Promise<{ readonly accepted: boolean; readonly turnId?: string | null }>;
}

export interface ShutdownProjectMeta {
  readonly id: string;
  readonly roles: readonly { readonly rank: 'Head' | 'Body'; readonly dept: string; readonly cli: string }[];
}

export interface ChatSessionControlDeps {
  readonly chat: ShutdownChatPort;
  /** 지금 열려 있는 프로젝트들(역할 메타 포함). */
  readonly projects: () => readonly ShutdownProjectMeta[];
  /** "이어가기 가능한 상태로 저장": 대화 저장소의 밀린 쓰기를 비운다(공급자 세션 ID는 연결 때 이미 저장돼 있다). */
  readonly flush: () => Promise<void>;
  /** TASK-234: 세션 `taskId`가 비었을 때 배정 기록으로 보완. 던지면 빈 증거로 본다. */
  readonly resumeEvidence?: (projectId: string) => ResumeEvidence;
}

/** 세션 한 개에 대한 "마지막 단계"를 알 수 없을 때 쓰는 표시(진행 중인 턴이면 그렇게 적는다). */
const BUSY_STEP = '턴 진행 중';

/**
 * `chat`의 역할 슬롯(`role-N`)을 훑어 `ShutdownSessionInfo` 목록을 만든다. 키는 살아 있는 세션 ID다(중단·종료가 그 ID로 간다).
 * 아직 열리지 않았거나 이미 끝난 슬롯은 뺀다.
 */
export function createChatSessionControl({ chat, projects, flush, resumeEvidence }: ChatSessionControlDeps): SessionControl {
  return {
    list(): readonly ShutdownSessionInfo[] {
      const infos: ShutdownSessionInfo[] = [];
      for (const project of projects()) {
        let evidence = EMPTY_RESUME_EVIDENCE;
        try { evidence = resumeEvidence?.(project.id) ?? EMPTY_RESUME_EVIDENCE; } catch { evidence = EMPTY_RESUME_EVIDENCE; }
        project.roles.forEach((spec, index) => {
          const roleKey = `role-${index}`;
          const runtime = chat.roleRuntime(project.id, roleKey);
          if (runtime === null || runtime.sessionId === null || runtime.state === null || runtime.state === 'EXITED') return;
          const acting = runtime.actingSessionKey !== null && runtime.originalCli !== null && runtime.originalCli !== runtime.cli;
          const resolved = runtime.rank === 'Body'
            ? resolveInterruptedTaskId({ sessionTaskId: null, ai: runtime.cli, roleKey, evidence })
            : { taskId: null as string | null, source: 'unknown' as const, reason: 'head' };
          infos.push({
            key: runtime.sessionId,
            role: runtime.rank,
            dept: spec.dept,
            ai: runtime.cli,
            state: runtime.state,
            taskId: resolved.taskId,
            taskIdSource: resolved.source,
            taskIdReason: resolved.reason,
            lastStep: runtime.state === 'BUSY' ? BUSY_STEP : null,
            queuedCount: 0,
            pendingApprovals: chat.dispatchRoleState(project.id, roleKey).approvalCount,
            pendingChoices: 0,
            ...(acting ? { actingFor: { originalAi: runtime.originalCli!, actingAi: runtime.cli } } : {}),
          });
        });
      }
      return infos;
    },
    async interrupt(key) { await chat.interrupt(key); },
    async saveResumable() { await flush(); },
    async stop(key) { await chat.close(key); },
  };
}

export interface ChatHeadBridgeDeps {
  readonly chat: ShutdownChatPort;
  /** 방금 보낸 턴의 어시스턴트 응답 본문을 기다린다(끝나지 않으면 호출부가 정한 시간 뒤 null). */
  readonly awaitAnswer: (sessionId: string, turnId: string) => Promise<string | null>;
}

/**
 * Head가 유휴(`IDLE_PROMPT`)일 때만 요약·알림 턴을 보낸다(출처는 항상 `handover`). 없거나 바쁘면 보내지 않고 즉시 `null`/`false`다.
 * 바쁜 Head에게 끼어들면 진행 중인 턴을 흐트러뜨리므로 스킵이 옳다.
 */
export function createChatHeadBridge({ chat, awaitAnswer }: ChatHeadBridgeDeps): HeadBridge {
  const idle = (headKey: string): boolean => chat.modelContext(headKey)?.state === 'IDLE_PROMPT';
  return {
    async requestSummary({ headKey, prompt, origin }) {
      if (!idle(headKey)) return null;
      const sent = await chat.sendInternal(headKey, [{ type: 'text', text: prompt }], origin);
      if (!sent.accepted || typeof sent.turnId !== 'string') return null;
      return awaitAnswer(headKey, sent.turnId);
    },
    async notifyResume({ headKey, text, origin }) {
      if (!idle(headKey)) return false;
      return (await chat.sendInternal(headKey, [{ type: 'text', text }], origin)).accepted;
    },
  };
}

// ── 컨트롤러 ──────────────────────────────────────────────────────────────────────────

export interface ShutdownControllerDeps {
  readonly session: SessionControl;
  readonly head: HeadBridge;
  readonly hooks: QuitHooks;
  /** 인수인계서·표식을 둘 폴더. 열린 프로젝트가 있으면 그 프로젝트 루트, 없으면 null(→ `fallbackDir`). 실행(start)마다 다시 읽는다. */
  readonly projectRoot: () => string | null;
  /** 열린 프로젝트가 없을 때의 안전한 기록 위치(보통 `userData/shutdown`). */
  readonly fallbackDir: string;
  /** 터미널 세션까지 포함해 열려 있는 세션이 하나라도 있는가. */
  readonly hasOpenSessions: () => boolean;
  readonly onProgress: (progress: ShutdownProgress) => void;
  readonly files?: FileStore;
  readonly statusRevision?: () => Promise<string | null>;
  readonly clock?: Clock;
  readonly timeouts?: Partial<ShutdownTimeouts>;
  readonly makeRunId?: () => string;
  readonly mask?: (text: string) => string;
}

export type ShutdownStartResult = { readonly started: boolean; readonly progress: ShutdownProgress };
export type ShutdownCancelResult = CancelResult & { readonly progress: ShutdownProgress };

/** 아직 한 번도 시작하지 않았을 때의 진행 상태(화면은 `flow: 'idle'`로 본다). */
export function idleShutdownProgress(): ShutdownProgress {
  return {
    runId: '', kind: 'normal', flow: 'idle', startedAt: null, finishedAt: null,
    steps: [], bodies: [], headSummary: { status: 'pending', reason: null },
    handover: { path: '', written: false, truncated: false, error: null }, forcedMarkerWritten: false,
  };
}

/** 인수인계서·표식 경로: 열린 프로젝트가 있으면 `_ai_hub/00_plan/`, 없으면 안전한 폴백 폴더. */
export function resolveShutdownPaths(root: string | null, fallbackDir: string): { readonly handover: string; readonly forcedMarker: string; readonly resumeSidecar: string } {
  if (root === null) {
    return {
      handover: path.join(fallbackDir, 'RESTART_HANDOVER.md'),
      forcedMarker: path.join(fallbackDir, 'RESTART_FORCED.json'),
      resumeSidecar: path.join(fallbackDir, 'RESTART_RESUME.json'),
    };
  }
  return {
    handover: path.join(root, ...DEFAULT_HANDOVER_PATH.split('/')),
    forcedMarker: path.join(root, ...DEFAULT_FORCED_MARKER_PATH.split('/')),
    resumeSidecar: path.join(root, ...DEFAULT_RESUME_SIDECAR_PATH.split('/')),
  };
}

export function createShutdownController(deps: ShutdownControllerDeps) {
  const files = deps.files ?? createNodeFileStore();
  let current: ShutdownOrchestrator | null = null;
  let unsubscribe: (() => void) | null = null;
  let disposed = false;

  function create(): ShutdownOrchestrator {
    unsubscribe?.();
    const paths = resolveShutdownPaths(deps.projectRoot(), deps.fallbackDir);
    const orchestrator = new ShutdownOrchestrator({
      session: deps.session, head: deps.head, files, hooks: deps.hooks, paths,
      ...(deps.statusRevision === undefined ? {} : { statusRevision: deps.statusRevision }),
      ...(deps.clock === undefined ? {} : { clock: deps.clock }),
      ...(deps.timeouts === undefined ? {} : { timeouts: deps.timeouts }),
      ...(deps.makeRunId === undefined ? {} : { makeRunId: deps.makeRunId }),
      ...(deps.mask === undefined ? {} : { mask: deps.mask }),
    });
    unsubscribe = orchestrator.subscribe((progress) => {
      if (!disposed) deps.onProgress(progress);
    });
    current = orchestrator;
    return orchestrator;
  }

  const progress = (): ShutdownProgress => current?.getProgress() ?? idleShutdownProgress();

  /** 흐름이 진행 중인가(일반 `running` 또는 아직 끝나지 않은 강제 종료). */
  function isActive(): boolean {
    const now = progress();
    return now.flow === 'running' || (now.flow === 'forced' && now.finishedAt === null);
  }

  return {
    /**
     * 안전 종료를 시작하거나(`force: false`) 지금 즉시 강제 종료한다(`force: true`, 어느 단계에서든).
     * 이미 진행 중이면 새 흐름을 만들지 않고(`started: false`) 현재 상태를 돌려준다. 강제 종료는 표식을 남기고 정리·종료까지 간다.
     */
    start(force = false): ShutdownStartResult {
      if (disposed) return { started: false, progress: progress() };
      if (force) {
        if (current !== null && current.getProgress().steps.some(s => s.id === 'quit' && s.status === 'done')) {
          return { started: false, progress: current.getProgress() };
        }
        const orchestrator = current !== null && isActive() ? current : create();
        void orchestrator.forceQuit(); // 동기 구간에서 표식·상태가 먼저 기록된다 — 응답에는 그 상태가 담긴다.
        return { started: true, progress: orchestrator.getProgress() };
      }
      if (current !== null && (isActive() || current.getProgress().flow === 'finished')) return { started: false, progress: progress() };
      const orchestrator = create();
      return orchestrator.start();
    },
    /** S3(세션 종료) 시작 전까지만 취소할 수 있다. 그 뒤는 `too-late`, 진행 중이 아니면 `not-running`. */
    cancel(): ShutdownCancelResult {
      if (current === null) return { ok: false, reason: 'not-running', progress: progress() };
      const result = current.cancel();
      return { ...result, progress: current.getProgress() };
    },
    isActive,
    /** 열려 있는 세션(터미널 포함)이 하나라도 있는가 — 0건이면 종료 모달 없이 예전처럼 바로 정리·종료한다. */
    hasActiveSessions: (): boolean => deps.hasOpenSessions(),
    getProgress: progress,
    dispose(): void {
      disposed = true;
      if (current !== null && isActive()) {
        try { current.cancel(); } catch { /* 종료 취소 실패는 무시 */ }
      }
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}

export type ShutdownController = ReturnType<typeof createShutdownController>;

// ── 종료 요청 판정(창 닫기·before-quit 공용) ─────────────────────────────────────────────

export type QuitDecision =
  /** 정리가 이미 끝났다(앱을 실제로 끄는 중): 그대로 둔다. */
  | 'proceed'
  /** 조직 개편 실행 중(동결): 기존 보류 가드가 처리한다. */
  | 'block-frozen'
  /** 안전 종료가 이미 진행 중: 막고 기다린다(새로 시작하지 않는다). */
  | 'wait'
  /** 열린 세션이 없다: 종료 모달 없이 기존처럼 정리 후 종료한다. */
  | 'quick-quit'
  /** 열린 세션이 있고 아직 안 시작했다: 막고 안전 종료를 시작한다. */
  | 'start-safe-shutdown';

export interface QuitDecisionInput {
  readonly cleanupDone: boolean;
  readonly restructureFrozen: boolean;
  readonly shutdownActive: boolean;
  readonly hasActiveSessions: boolean;
}

/** 우선순위: 정리 완료 → 조직 개편 동결 → 안전 종료 진행 중 → 세션 없음 → 안전 종료 시작. */
export function decideQuit(input: QuitDecisionInput): QuitDecision {
  if (input.cleanupDone) return 'proceed';
  if (input.restructureFrozen) return 'block-frozen';
  if (input.shutdownActive) return 'wait';
  if (!input.hasActiveSessions) return 'quick-quit';
  return 'start-safe-shutdown';
}
