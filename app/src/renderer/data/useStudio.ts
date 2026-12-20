/**
 * 지휘실(스튜디오) 상태 훅 — C-02 v2.0.0.
 * - 대화: chat:open(기록 즉시 복원 → 시작) · chat:event(실시간 묶음) · chat:surface-state(대화/터미널 면) · chat:history(이전 대화)
 * - 오케스트레이션: queue · gate · model:switch · chain:estop · hub:event(task.issued → 배정 컨펌 카드, 산출물, 계약)
 * ipc가 없으면(단독·스모크) 합성 데모 데이터로 같은 화면을 보여 준다.
 * 사용자 결정(chat:approval-decide · gate:decide · model:switch-decide · task:dispatch-confirm · chain:estop)은 클릭 핸들러에서만 보낸다.
 * START.md 킥오프는 메인 프로세스가 origin 'kickoff'로 보낸다(C-07 KICKOFF_RULE). 렌더러는 보내지 않는다.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { HubEvent, SessionState, TaskSize } from '../../../contracts/hub-events';
import type {
  BlockerPingItemPayload,
  ComputerUseStatePayload,
  DynamicModelCatalogPayload,
  GateChoice,
  GateOpenedPayload,
  InboundMessageVerdict,
  McpRoleRuntimeStatus,
  ModelSwitchStatePayload,
  PreviewEntry,
  ProjectRoleSpec,
  ProjectSummary,
  QueueItem,
  RemoteApprovalStatusPayload,
  RestructureStatePayload,
  RoleProposalPayload,
  RoleFailoverStatePayload,
  SetupSessionActionRequest,
  SetupSessionStatePayload,
} from '../../../contracts/ipc-channels';
import type { SetupTranscriptTurn } from '../components/setup/SetupSessionView';
import {
  CHAT_STORE_LIMITS,
  type ApprovalDecision,
  type ChatPermissionMode,
  type NormalizedChatEvent,
  type ProtocolSlashCommand,
  type SendTurnResult,
  type SessionSurface,
  type TurnRejectReason,
  type UserInputPart,
} from '../../../contracts/protocol-engine';
import { applyChatEvents, chatViewFromTranscript, emptyChatView, latestErrorCode, oldestItemId, prependHistory, runFullHistoryLoad, type ChatView } from '../logic/chat-stream';
import { consumeHoldBypass, nextAutoSendIndex, registerHoldBypass } from '../logic/user-choice';
import { acceptRoleFailoverState, isReturnTransition, RETURN_BUBBLE_MS } from '../logic/failover';
import { CHAT_RETENTION_LIMIT, orderSessionsForRestore, selectChatKeysToEvict, trimChatView } from '../logic/chat-retention';
import { usePageVisible } from '../logic/visibility';
import { summarizePolicy, type PolicySummary } from '../logic/policy';
import { deriveTaskLifecycle, HEAD_REVIEW_WAIT_MS, type TaskLifecycleStatus, type TaskReportSnapshot } from '../logic/task-lifecycle';
import { attachmentPart, chatRejectionMessage } from '../logic/attachments';
import { useRoleRetirement } from './useRoleRetirement';
import type { CanRetireRoleResult, RoleRetirement } from '../logic/role-retire';
import { afterDecision, pendingProposals, roleSlotReplacements, type ProposalDecisionOptions, type RoleDraft } from '../logic/roles';
import { hideQueuedTasks } from '../logic/queued-tasks';
import { isHighCostSelection } from '../logic/wizard';
import { CLI_LABEL, errorText, getIpc } from './bridge';
import { DEMO_GATES, DEMO_POLICY_JSON, DEMO_PREVIEWS, DEMO_QUEUE, DEMO_ROLE_PROPOSALS, DEMO_SWITCHES, demoChat, demoTurnEvents } from './demo';
import { applyRestructure as applyRestructureRequest, decideProposal, type ProposalDecisionResult, type RestructureApplyResult } from './roles';
import { moveQueuedMessage } from '../logic/queue-reorder';
import { editQueuedMessageText, migrateQueuedHoldBypass, pruneEditingQueued, validateQueuedEditText } from '../logic/queue-edit';

export interface StudioSession {
  readonly key: string;
  readonly title: string;
  readonly role: ProjectRoleSpec;
  /** 대화 면의 앱 세션 ID(chat:open 결과). 아직 시작 전이면 null. */
  readonly sessionId: string | null;
}

export interface ReturnBubble {
  /** 말풍선을 띄울 원래 Head 슬롯 키. */
  readonly roleKey: string;
  /** 표시 종료 시각(epoch ms). */
  readonly until: number;
}

export interface ContractWatch {
  readonly id: string;
  readonly version: string;
  readonly ok: boolean;
}

/** TASK-287(REQ-2 · C-02 3.3.0): 사용자 `@부서명` 직접 라우팅(`chat:send-mention`) 응답 요약. */
export interface MentionSendResult {
  readonly ok: boolean;
  readonly verdict: InboundMessageVerdict;
  readonly queued: boolean;
  readonly targetDept: string | null;
  readonly reason: string | null;
}

/** hub:event task.issued로 감지한 새 지시서(배정 컨펌 카드 대상). */
export interface IssuedTask {
  readonly taskId: string;
  /** hub-events `AiId`(3종)의 상위 집합: 대기열 항목(C-02 `QueueItem.ai`)은 copilot도 담는다(DEC-47). */
  readonly ai: QueueItem['ai'];
  readonly recommendedModel: string | null;
  readonly size: TaskSize | null;
  /** 지시서 제목 한 줄 요약(C-03 1.5.0 `task.issued.title`, DEC-230). 없으면 생략 — 화면은 `TASK-NNN`만 보인다. */
  readonly title?: string;
}

export interface DispatchConfirmInput {
  readonly taskId: string;
  readonly roleKey: string;
  readonly selection: ModelSelection;
  readonly allowHighCost: boolean;
}

export interface DispatchConfirmResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface StagedAttachment {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind?: 'image' | 'file' | 'folder';
  readonly ext?: string;
  readonly sizeBytes?: number;
  readonly previewUrl?: string;
}

export interface QueuedMessage {
  readonly id: string;
  readonly text: string;
  readonly attachments: readonly StagedAttachment[];
  readonly createdAt: string;
}

export interface StageImageInput {
  readonly mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  readonly dataBase64: string;
  readonly name?: string;
}

export interface UndoResult {
  readonly ok: boolean;
  readonly restoredText: string | null;
  readonly revertedFiles: readonly string[];
  readonly error: string | null;
}

/**
 * 이미 종결되었거나 보고서가 제출되어 배정 컨펌 대상에서 제외해야 하는 STATUS.md 상태.
 * TASK-152(DEC-230): `보고수신`(보고서 제출됨)·`보완필요`(보완은 `-R1` 새 지시서로 진행)도 원본 작업은 더 이상 배정 대상이 아니다.
 */
export const CLOSED_ISSUE_STATUSES: ReadonlySet<string> = new Set(['검수완료', '취소됨', '대체됨', '보고수신', '보완필요']);

/** 보고서 파일이 이미 완결(COMPLETE)되었거나 완료 마커가 깨진 채 제출(MALFORMED)된 상태 — 둘 다 배정 컨펌 대상이 아니다. */
const CLOSING_REPORT_STATES: ReadonlySet<string> = new Set(['COMPLETE', 'MALFORMED']);

/**
 * hub:event를 반영해 배정 컨펌 목록(issued)과 종결 작업 집합(closed)을 갱신하는 순수 함수(P0-1).
 * - report.state === 'COMPLETE'·'MALFORMED' 또는 STATUS.md 종결 상태(검수완료/취소됨/대체됨/보고수신/보완필요)면 closed에 기록하고 issued에서 즉시 제거한다.
 *   (DRAFT·IN_PROGRESS·SETTLING·STALE은 진행 중이라 닫지 않는다 — 착수 뒤에도 사용자가 배정을 확인·변경할 수 있어야 한다.)
 * - 이미 closed에 있는 taskId의 task.issued는 무시한다(초기 스캔 순서 무관).
 */
export function applyHubEventToIssued(
  issued: readonly IssuedTask[],
  closed: ReadonlySet<string>,
  ev: HubEvent,
): { readonly issued: readonly IssuedTask[]; readonly closed: ReadonlySet<string> } {
  if (ev.type === 'report.state' && CLOSING_REPORT_STATES.has(ev.state)) {
    const nextClosed = new Set(closed);
    nextClosed.add(ev.taskId);
    return { issued: issued.filter((t) => t.taskId !== ev.taskId), closed: nextClosed };
  }
  if (ev.type === 'status.changed' && CLOSED_ISSUE_STATUSES.has(ev.to)) {
    const nextClosed = new Set(closed);
    nextClosed.add(ev.taskId);
    return { issued: issued.filter((t) => t.taskId !== ev.taskId), closed: nextClosed };
  }
  if (ev.type === 'task.issued') {
    if (closed.has(ev.taskId)) return { issued, closed };
    return {
      issued: capList([
        ...issued.filter((t) => t.taskId !== ev.taskId),
        { taskId: ev.taskId, ai: ev.ai, recommendedModel: ev.recommendedModel, size: ev.size, ...(ev.title === undefined || ev.title === '' ? {} : { title: ev.title }) },
      ]),
      closed,
    };
  }
  return { issued, closed };
}

/** 대기열(`QueueItem.title`)과 `task.issued.title`에서 taskId → 한 줄 요약 맵을 만든다(빈 값 제외, 대기열이 더 최신이라 우선). */
export function collectTaskTitles(queue: readonly QueueItem[], issuedTitles: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const out: Record<string, string> = { ...issuedTitles };
  for (const item of queue) {
    if (typeof item.title === 'string' && item.title.trim() !== '') out[item.taskId] = item.title;
  }
  return out;
}

/** 예약 송신 실패(`not-started`·`busy`·`awaiting-approval`) 뒤 다시 시도하기까지의 대기(ms). 연속 실패 횟수가 늘수록 길어진다. */
export const QUEUE_RETRY_DELAYS_MS = [3_000, 6_000, 12_000] as const;
/** 연속 실패가 이 횟수에 닿으면 자동 송신을 일시 정지한다(메시지는 대기열에 보존). */
export const QUEUE_RETRY_MAX_FAILURES = 3;
/** 직전 오류가 이 코드이면 재시도해도 같은 오류가 반복되므로 자동 송신을 즉시 멈춘다. */
export const QUEUE_PAUSE_ERROR_CODES: ReadonlySet<string> = new Set(['auth', 'network', 'quota']);
/** 자동 송신 일시 정지 안내(정지 1회당 1번). */
export const QUEUE_PAUSED_NOTICE = '네트워크 연결이 불안정하거나 세션 준비가 지연되어 자동 전송을 잠시 멈췄습니다. 연결 복구 후 예약 칩을 클릭해 전송할 수 있습니다.';

/** 세션별 예약 송신 재시도 상태. */
export interface QueueRetryState {
  readonly failures: number;
  /** 이 시각(epoch ms) 전에는 다시 보내지 않는다. */
  readonly nextAt: number;
  readonly paused: boolean;
}

/** 거부 응답 1건을 기록한다: 실패 횟수 +1, 다음 시도 시각 = 지금 + 지수 백오프, 연속 3회째면 정지. */
export function recordQueueSendFailure(prev: QueueRetryState | undefined, now: number): QueueRetryState {
  const failures = (prev?.failures ?? 0) + 1;
  const delay = QUEUE_RETRY_DELAYS_MS[Math.min(failures, QUEUE_RETRY_DELAYS_MS.length) - 1] ?? QUEUE_RETRY_DELAYS_MS[0];
  return { failures, nextAt: now + delay, paused: failures >= QUEUE_RETRY_MAX_FAILURES };
}

export type QueueSendGate =
  | { readonly action: 'send' }
  | { readonly action: 'wait'; readonly reason: 'offline' | 'backoff'; readonly retryAfterMs: number | null }
  | { readonly action: 'pause'; readonly reason: 'error' | 'retries' };

/**
 * 예약 메시지를 지금 자동으로 보내도 되는지 정하는 순수 함수(TASK-152 REQ-3).
 * 오프라인이면 보류(대기열 보존·온라인 복귀 시 재개), 직전 오류가 auth/network/quota이거나 연속 3회 실패했으면 정지, 백오프 시간이 남았으면 대기.
 */
export function queueSendGate(input: { readonly online: boolean; readonly retry: QueueRetryState | undefined; readonly now: number; readonly lastErrorCode: string | null }): QueueSendGate {
  if (!input.online) return { action: 'wait', reason: 'offline', retryAfterMs: null };
  if (input.lastErrorCode !== null && QUEUE_PAUSE_ERROR_CODES.has(input.lastErrorCode)) return { action: 'pause', reason: 'error' };
  if (input.retry?.paused === true) return { action: 'pause', reason: 'retries' };
  if (input.retry !== undefined && input.now < input.retry.nextAt) return { action: 'wait', reason: 'backoff', retryAfterMs: input.retry.nextAt - input.now };
  return { action: 'send' };
}

function buildInputParts(text: string, attachments: readonly StagedAttachment[]): UserInputPart[] {
  const parts: UserInputPart[] = [];
  for (const a of attachments) parts.push(attachmentPart(a));
  if (text.trim() !== '') parts.push({ type: 'text', text });
  return parts;
}

function demoInputSummary(text: string, attachments: readonly StagedAttachment[]): string {
  if (attachments.length === 0 || text.trim() !== '') return text;
  return attachments.every(item => item.kind === undefined || item.kind === 'image')
    ? `[이미지 ${attachments.length}장 첨부]` : `[첨부 ${attachments.length}개]`;
}

/** 게이트·승격·산출물·계약 목록 상한(이벤트 폭주 시 메모리·렌더 비용 제한). */
const MAX_LIST_ITEMS = 200;
/** 아직 세션 ID가 묶이지 않은 chat:event 임시 보관 상한(세션당). */
const MAX_PENDING_EVENTS = 2000;

function capList<T>(list: readonly T[]): readonly T[] {
  return list.length > MAX_LIST_ITEMS ? list.slice(-MAX_LIST_ITEMS) : list;
}

/**
 * 초기 목록 조회(invoke)와 변경 푸시(on)의 도착 순서 경쟁 보정(TASK-018 React 리뷰 L13).
 * 푸시가 한 번이라도 먼저 반영됐으면 늦게 도착한 조회 응답(더 오래된 값)은 버린다.
 */
export function createListSync<T>(apply: (value: T) => void) {
  let pushedOnce = false;
  return {
    pushed(value: T): void {
      pushedOnce = true;
      apply(value);
    },
    listed(value: T): void {
      if (!pushedOnce) apply(value);
    },
  };
}

function previewKey(source: PreviewEntry['source']): string {
  return (source.type === 'file' ? `file:${source.path}` : `url:${source.url}`).toLowerCase();
}

/** 산출물 목록 합치기: newer를 앞에 두고 같은 경로·URL은 하나만 남긴다. */
export function mergePreviews(newer: readonly PreviewEntry[], older: readonly PreviewEntry[]): PreviewEntry[] {
  const seen = new Set<string>();
  const out: PreviewEntry[] = [];
  for (const entry of [...newer, ...older]) {
    const key = previewKey(entry.source);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= MAX_LIST_ITEMS) break;
  }
  return out;
}

const REJECT_TEXT: Readonly<Record<TurnRejectReason, string>> = {
  busy: '응답이 끝난 뒤에 보내 주세요(진행 중).',
  'awaiting-approval': '대화창의 승인 카드를 먼저 결정해 주세요.',
  'not-started': '세션이 아직 시작되지 않았습니다.',
  exited: '세션이 종료되었습니다. 다시 시작해 주세요.',
  'empty-input': '보낼 내용이 없습니다.',
};

/** TASK-231(DEC-349): `■ 중단` 접수 뒤 턴이 이 시간 안에 끝나지 않으면 "응답 없음"으로 보고 안내한다. */
export const INTERRUPT_STALL_MS = 10_000;

export const INTERRUPT_TEXT = {
  notConnected: '세션이 연결되지 않아 중단할 수 없습니다. 세션을 시작한 뒤 다시 시도하세요.',
  exited: '세션이 이미 종료되어 중단할 수 없습니다.',
  nothing: '지금은 중단할 수 있는 턴이 없습니다.',
  starting: '세션 시작 중이라 지금은 중단할 수 없습니다. 잠시 후 다시 시도하세요.',
  switching: '모델 전환 중이라 지금은 중단할 수 없습니다. 전환이 끝난 뒤 다시 시도하세요.',
  tui: '터미널에서 사용자 입력을 기다리는 중이라 앱에서 중단할 수 없습니다. 터미널에서 직접 응답하거나 [세션 종료]를 누르세요.',
  stalled: '중단 요청에 응답이 없습니다. 세션을 종료하려면 [세션 종료]를 누르세요.',
} as const;

/** `chat:interrupt`가 `interrupted:false`를 돌려줬을 때 상태에 맞는 사유 문구. */
export function interruptDeclinedNotice(state: SessionState | null): string {
  if (state === 'STARTING') return INTERRUPT_TEXT.starting;
  if (state === 'SWITCHING_MODEL') return INTERRUPT_TEXT.switching;
  if (state === 'AWAITING_USER_TUI') return INTERRUPT_TEXT.tui;
  if (state === 'EXITED') return INTERRUPT_TEXT.exited;
  return INTERRUPT_TEXT.nothing;
}

/** 중단을 접수한 뒤에도 턴이 끝나지 않았는가(진행 중이거나 열린 승인이 있음). 끝났으면 `중단 중…` 표시를 푼다. */
export function interruptStillPending(state: SessionState | null, openApprovals: number): boolean {
  return state === 'BUSY' || state === 'AWAITING_USER_TUI' || openApprovals > 0;
}

interface InterruptRequest {
  readonly sessionId: string | null | undefined;
  readonly state: SessionState | null;
  readonly interrupt: (sessionId: string) => Promise<{ readonly interrupted: boolean }>;
  readonly onPending: () => void;
  readonly onSettled: () => void;
  readonly notify: (message: string) => void;
}

/**
 * 사용자가 `■ 중단`을 눌렀을 때: 결과를 숨기지 않고 알린다.
 * - 'unavailable': 세션이 없거나 종료돼 요청하지 않음 · 'declined': 메인이 `interrupted:false` · 'failed': 요청 예외
 * - 'pending': 접수됨(`중단 중…` 유지 — 호출부가 턴 종료·시간 초과 때 푼다).
 */
export async function requestInterrupt(request: InterruptRequest): Promise<'pending' | 'declined' | 'unavailable' | 'failed'> {
  const { sessionId, state, notify } = request;
  if (!sessionId) {
    notify(INTERRUPT_TEXT.notConnected);
    return 'unavailable';
  }
  if (state === 'EXITED') {
    notify(INTERRUPT_TEXT.exited);
    return 'unavailable';
  }
  request.onPending();
  try {
    const result = await request.interrupt(sessionId);
    if (result.interrupted) return 'pending';
    request.onSettled();
    notify(interruptDeclinedNotice(state));
    return 'declined';
  } catch (error) {
    request.onSettled();
    notify(`중단 실패: ${errorText(error)}`);
    return 'failed';
  }
}

/** TASK-239(DEC-374 · REQ-5): 예약 칩 자동 전송이 보류된 이유를 한 줄로 보여 주기 위한, 이미 계산 가능한 상태만 담은 입력. */
export interface QueueHoldContext extends QueueAutoSendHolds {
  readonly state: SessionState | null | undefined;
  readonly openApprovals: number;
}

/** 렌더마다 새 `{}`가 만들어져 효과 의존성이 흔들리지 않게 쓰는 빈 권한대행 맵. */
const NO_ROLE_FAILOVERS: Readonly<Record<string, RoleFailoverStatePayload>> = {};

/** TASK-255(DEC-418): 상태(IDLE 여부)와 무관하게 예약 자동 전송을 멈추는 정책성 보류 4종. 자동 전송 효과와 안내 문구가 같은 입력을 쓴다. */
export interface QueueAutoSendHolds {
  /** E-STOP 활성(chain:estop-state). */
  readonly estop?: boolean;
  /** 부서 해체·개편 잠금(retirementLocks)에 이 슬롯이 들어 있음. */
  readonly retiring?: boolean;
  /** roleFailovers[slot].status === 'takeover-pending' (권한대행 취임 확인 대기). */
  readonly takeoverPending?: boolean;
  /** 이 세션 또는 프로젝트 전체(sessionId 없음)에 열린 민감 게이트가 있음. */
  readonly sensitiveGateOpen?: boolean;
}

/** 열린 민감 게이트가 이 세션을 막는지: 이 세션 소속이거나 세션 지정이 없는(프로젝트 범위) 게이트. dry-run은 실제로 보내지 않으므로 제외한다. */
export function hasOpenSensitiveGate(gates: readonly GateOpenedPayload[], sessionId: string | null | undefined): boolean {
  return gates.some((gate) => !gate.dryRun && (gate.sessionId === null || (sessionId != null && gate.sessionId === sessionId)));
}

/** 정책성 보류 사유 한 줄(없으면 null). 우선순위: E-STOP → 해체 잠금 → 권한대행 확인 → 민감 게이트. */
export function queueAutoSendHold(holds: QueueAutoSendHolds): string | null {
  if (holds.estop === true) return '긴급 정지(E-STOP) 중이라 해제되면 예약이 이어서 나갑니다';
  if (holds.retiring === true) return '부서 해체·개편 잠금 중이라 끝나면 예약이 이어서 나갑니다';
  if (holds.takeoverPending === true) return '권한대행 취임 확인 대기 중이라 확정되면 예약이 이어서 나갑니다';
  if (holds.sensitiveGateOpen === true) return '민감 게이트 결정을 기다리는 중이라 결정 후 예약이 이어서 나갑니다';
  return null;
}

/**
 * 자동 전송이 멈춰 있는 사유 한 줄(없으면 null). 선택 카드 미답변은 `queueHoldNotice`(user-choice)가 따로 알리고,
 * 여기서는 그 밖의 사유만 고른다. 자동 전송 효과는 세션이 `IDLE_PROMPT`일 때만 보내므로 실제로 보류를 일으키는 상태
 * (승인 대기·모델 전환·작업 중 등)만 다룬다. TASK-255(DEC-418)부터 E-STOP·해체 잠금·권한대행 확인·민감 게이트도 자동 전송 효과가 실제로 막으므로(`queueAutoSendHold`) 같은 입력으로 사유를 보인다.
 * 새 상태를 만들지 않으며 알 수 없는 사유는 생략한다. 사용자가 칩에서 직접 누르는 강제 전송은 정책성 보류(선택 카드)를 통과한다(`dispatchQueuedNow`).
 */
export function queueHoldReason(ctx: QueueHoldContext): string | null {
  const policy = queueAutoSendHold(ctx);
  if (policy !== null) return policy;
  if (ctx.state === 'SWITCHING_MODEL') return '모델 전환 중이라 끝나면 예약이 이어서 나갑니다';
  if (ctx.openApprovals > 0 || ctx.state === 'AWAITING_USER_TUI') return '승인 대기 중이라 승인 후 예약이 이어서 나갑니다';
  if (ctx.state === 'EXITED') return '세션이 종료되어 다시 시작하면 예약이 이어서 나갑니다';
  if (ctx.state === 'STARTING') return '세션 시작 중이라 시작이 끝나면 예약이 나갑니다';
  if (ctx.state === 'PAUSED') return '세션이 일시 정지되어 재개하면 예약이 나갑니다';
  if (ctx.state === 'BUSY') return '작업 중이라 턴이 끝나면 예약이 이어서 나갑니다';
  return null;
}

/** TASK-251(DEC-419 · DEC-420): BUSY 중 예약 강제 전송이 중단을 요청했을 때의 안내(전송 완료·도착 시 정리한다). */
export const FORCED_QUEUE_INTERRUPT_NOTICE = '중단을 요청했습니다. 세션이 유휴 상태가 되면 선택한 예약을 먼저 보냅니다.';
/** TASK-345(REQ-2): BUSY 중단 대기(`deferred`)가 이 시간 안에 유휴 복귀하지 않으면 잠금을 자동 해제한다. */
export const FORCED_QUEUE_DEFERRED_TIMEOUT_MS = 5_000;
/** TASK-345(REQ-2): `deferred` 대기 타임아웃 안내(예약 칩은 보존한다). */
export const FORCED_QUEUE_TIMEOUT_NOTICE = '응답 중단이 지연되고 있습니다. 다시 클릭해 재시도하거나 상단 ■ 중단을 눌러 주세요.';
/** TASK-345(REQ-1): 바로 끼어들기 중단 거절·예외 시 예약 맨 앞 보존 안내. */
export const STEER_INTERRUPT_FALLBACK_NOTICE = '현재 턴을 중단하지 못해 예약 목록 맨 앞에 두었습니다. 턴이 끝나면 바로 전송됩니다.';
/** TASK-251: 이미 전송이 확정된 예약 messageId 기억 상한(최근 N건). */
export const SENT_QUEUED_ID_LIMIT = 200;

/** TASK-251: 최근 전송 완료 messageId를 기억해 같은 칩의 중복 전송을 막는다(오래된 것부터 버린다). */
export function rememberSentQueuedId(sent: Set<string>, id: string, limit: number = SENT_QUEUED_ID_LIMIT): void {
  sent.add(id);
  while (sent.size > limit) {
    const oldest = sent.values().next().value;
    if (oldest === undefined) break;
    sent.delete(oldest);
  }
}

/** TASK-251: 전송 중인 예약 메시지 추적(세션 범위 키 → 항목). */
export interface InFlightQueuedMessage {
  readonly id: string;
  readonly sessionId: string;
  readonly message: QueuedMessage;
  /** interrupting: BUSY 중 중단 요청 응답 대기 · deferred: 유휴가 되면 보낼 예약 · sending: chat:send 호출 중. */
  readonly phase: 'interrupting' | 'deferred' | 'sending';
}

/** TASK-251: 강제 전송 클릭 시 실제 전송 시도 여부 사전 판정(dispatchQueuedNow 규칙과 같은 순서). */
export type QueuedForcePrecheck = 'send-now' | 'interrupt' | 'notify-only';

export function queuedForcePrecheck(input: {
  readonly sessionId: string | null | undefined;
  readonly state: SessionState | null;
  readonly awaitingApproval: boolean;
}): QueuedForcePrecheck {
  if (input.state === 'EXITED' || !input.sessionId) return 'notify-only';
  if (input.awaitingApproval || input.state === 'AWAITING_USER_TUI') return 'notify-only';
  if (input.state === 'STARTING' || input.state === 'SWITCHING_MODEL' || input.state === 'PAUSED') return 'notify-only';
  if (input.state === 'BUSY') return 'interrupt';
  return 'send-now';
}

/** TASK-251 · TASK-345: 강제 전송 대기·지연 안내가 남아 있으면 지우고, 다른 안내는 건드리지 않는다. */
export function noticeAfterForcedQueueSettled(notice: string | null): string | null {
  return notice === FORCED_QUEUE_INTERRUPT_NOTICE || notice === FORCED_QUEUE_TIMEOUT_NOTICE ? null : notice;
}

/** TASK-345(REQ-2): 예약 칩 강제 전송 클릭 시 현재 잠금 상태 판정. */
export type ForcedQueueStartVerdict = 'allow' | 'replace-deferred' | 'skip-duplicate' | 'busy-sending';

/**
 * TASK-345(REQ-2): 예약 칩 클릭 시 중복 차단·전송 중 차단·`deferred` 대상 교체를 구분한다.
 * - 실제 `sending`·`interrupting`·`draining` 중에만 중복 클릭을 막는다.
 * - `deferred`(중단 대기) 중에는 같은 칩 재시도·다른 칩 교체를 허용한다.
 */
export function decideForcedQueueStart(input: {
  readonly messageId: string;
  readonly alreadySent: boolean;
  readonly draining: boolean;
  readonly inFlight: InFlightQueuedMessage | undefined;
  readonly hasForced: boolean;
}): ForcedQueueStartVerdict {
  if (input.alreadySent) return 'skip-duplicate';
  if (input.inFlight?.id === input.messageId && input.inFlight.phase === 'sending') return 'skip-duplicate';
  if (input.draining || input.inFlight?.phase === 'sending' || input.inFlight?.phase === 'interrupting') {
    return 'busy-sending';
  }
  if (input.inFlight?.phase === 'deferred' || input.hasForced) return 'replace-deferred';
  return 'allow';
}

/**
 * TASK-345(REQ-2): `deferred` 대기 5초 타임아웃 시 잠금을 해제한다.
 * 이미 `sending`으로 승격되었거나 다른 대상으로 교체된 경우에는 건드리지 않고 false를 반환한다.
 */
export function expireDeferredForcedQueue(input: {
  readonly scoped: string;
  readonly messageId: string;
  readonly forcedQueue: Map<string, { readonly id: string; readonly sessionId: string }>;
  readonly inFlightQueue: Map<string, InFlightQueuedMessage>;
}): boolean {
  const forced = input.forcedQueue.get(input.scoped);
  const inflight = input.inFlightQueue.get(input.scoped);
  if (inflight?.id === input.messageId && inflight.phase === 'sending') return false;
  const matchesForced = forced?.id === input.messageId;
  const matchesDeferred = inflight?.id === input.messageId && inflight.phase === 'deferred';
  if (!matchesForced && !matchesDeferred) return false;
  if (matchesForced) input.forcedQueue.delete(input.scoped);
  if (matchesDeferred) input.inFlightQueue.delete(input.scoped);
  return true;
}

export interface SteerInterruptRequest {
  readonly sessionId: string;
  readonly interrupt: (sessionId: string) => Promise<{ readonly interrupted: boolean }>;
  readonly isStillTarget: () => boolean;
  readonly onDeferred: () => void;
  readonly onFallback: () => void;
  readonly notify: (message: string) => void;
}

/**
 * TASK-345(REQ-1): 바로 끼어들기(`steerChat`) 중단 요청 결과를 강제 전송 파이프라인에 반영한다.
 * - `interrupted: true` → `deferred` 전환 및 안내
 * - `interrupted: false` 또는 예외 → 잠금 즉시 해제 + 예약 맨 앞 보존 안내
 */
export async function dispatchSteerInterrupt(request: SteerInterruptRequest): Promise<'deferred' | 'fallback' | 'stale'> {
  try {
    const result = await request.interrupt(request.sessionId);
    if (!request.isStillTarget()) return 'stale';
    if (result.interrupted) {
      request.onDeferred();
      request.notify(FORCED_QUEUE_INTERRUPT_NOTICE);
      return 'deferred';
    }
    request.onFallback();
    request.notify(STEER_INTERRUPT_FALLBACK_NOTICE);
    return 'fallback';
  } catch {
    if (!request.isStillTarget()) return 'stale';
    request.onFallback();
    request.notify(STEER_INTERRUPT_FALLBACK_NOTICE);
    return 'fallback';
  }
}

/** TASK-251: 실패 복구 시 같은 칩이 이미 있으면 중복으로 넣지 않고 맨 앞에 되돌린다. */
export function prependQueuedIfAbsent(list: readonly QueuedMessage[], message: QueuedMessage): readonly QueuedMessage[] {
  if (list.some((item) => item.id === message.id)) return list;
  return [message, ...list];
}

/** TASK-251: 전송 중 예약과 일치하는 `user.message(origin 'user')`가 도착했는지. */
export function deliveredQueuedText(inFlight: InFlightQueuedMessage | undefined, events: readonly NormalizedChatEvent[]): boolean {
  if (inFlight === undefined) return false;
  const target = inFlight.message.text.trim();
  return events.some((e) => e.type === 'user.message' && e.origin === 'user' && e.text.trim() === target);
}

interface QueuedDispatch {
  readonly sessionId: string | null | undefined;
  readonly state: SessionState | null;
  readonly awaitingApproval: boolean;
  readonly send: (sessionId: string) => Promise<SendTurnResult>;
  readonly interrupt: (sessionId: string) => Promise<{ readonly interrupted: boolean }>;
  readonly onSent: () => void;
  readonly onDeferred: () => void;
  readonly notify: (message: string) => void;
}

export async function dispatchQueuedNow(request: QueuedDispatch): Promise<void> {
  const { sessionId, state, notify } = request;
  if (state === 'EXITED') return notify(REJECT_TEXT.exited);
  if (!sessionId) return notify('세션을 시작한 뒤 예약 메시지를 보낼 수 있습니다.');
  if (request.awaitingApproval || state === 'AWAITING_USER_TUI') {
    return notify('승인 대기 중이라 지금 보낼 수 없습니다.');
  }
  if (state === 'STARTING') return notify('세션 시작 중이라 지금 보낼 수 없습니다.');
  if (state === 'SWITCHING_MODEL') return notify('모델 전환 중이라 지금 보낼 수 없습니다.');
  if (state === 'PAUSED') return notify('세션이 일시 정지되어 지금 보낼 수 없습니다.');
  try {
    if (state === 'BUSY') {
      const result = await request.interrupt(sessionId);
      if (!result.interrupted) return notify('진행 중인 턴을 중단하지 못했습니다. 예약 메시지는 유지됩니다.');
      request.onDeferred();
      return notify(FORCED_QUEUE_INTERRUPT_NOTICE);
    }
    const result = await request.send(sessionId);
    if (!result.accepted) return notify(`예약 전송 거부: ${chatRejectionMessage(result, REJECT_TEXT[result.reason])}`);
    request.onSent();
  } catch (error) {
    notify(`예약 전송 실패: ${errorText(error)}`);
  }
}

const SURFACE_REJECT_TEXT: Readonly<Record<'busy' | 'awaiting-approval' | 'no-session' | 'failed', string>> = {
  busy: '턴 진행 중에는 대화/터미널을 바꿀 수 없습니다.',
  'awaiting-approval': '승인 대기 중에는 대화/터미널을 바꿀 수 없습니다.',
  'no-session': '전환할 세션이 없습니다. 먼저 세션을 시작해 주세요.',
  failed: '실행 면 전환에 실패했습니다.',
};

/** TASK-321(REQ-2 · DEC-335 · DEC-409): Computer Use 초기(비활성) 상태. */
export const EMPTY_COMPUTER_USE_STATE: ComputerUseStatePayload = {
  active: false,
  holder: null,
  grant: null,
};

export interface StudioData {
  readonly demo: boolean;
  readonly remoteApprovalStatus: RemoteApprovalStatusPayload | null;
  readonly sessions: readonly StudioSession[];
  /** 역할 키별 대화 화면 상태. */
  readonly chats: Readonly<Record<string, ChatView>>;
  readonly surfaces: Readonly<Record<string, SessionSurface>>;
  /** 역할 키별 비상 터미널(PTY) 세션 ID. */
  readonly terminalIds: Readonly<Record<string, string | null>>;
  /** 역할 키별 세션 상태(현재 면 기준). */
  readonly states: Readonly<Record<string, SessionState | undefined>>;
  readonly loadingMore: Readonly<Record<string, boolean>>;
  readonly queuedMessages: Readonly<Record<string, readonly QueuedMessage[]>>;
  readonly queue: readonly QueueItem[];
  readonly issued: readonly IssuedTask[];
  /** taskId → 지시서 제목 한 줄 요약(DEC-230). 대기열(`QueueItem.title`)과 `task.issued.title`에서 모은다. 없는 작업은 키가 없다. */
  readonly taskTitles: Readonly<Record<string, string>>;
  readonly taskLifecycle: Readonly<Record<string, TaskLifecycleStatus>>;
  readonly gates: readonly GateOpenedPayload[];
  readonly switches: readonly ModelSwitchStatePayload[];
  readonly estop: boolean;
  readonly previews: readonly PreviewEntry[];
  addConversationPreview(source: PreviewEntry['source']): void;
  removeConversationPreview(path: string): void;
  readonly policy: PolicySummary | null;
  readonly contracts: readonly ContractWatch[];
  readonly notice: string | null;
  /** 세션 키별 최근 시작 실패 사유(현재 프로젝트 범위). 다시 시도하면 지워진다. */
  readonly startErrors: Readonly<Record<string, string>>;
  /** TASK-239(DEC-381): Head·Body 공통 — 역할별 권한대행 상태(원래 슬롯 키 기준, `hotSwapped`면 같은 슬롯에서 대행 AI가 응답 중). */
  readonly roleFailovers: Readonly<Record<string, RoleFailoverStatePayload>>;
  /** 원대복귀 직후 12초간 원래 Head 봇 머리 위에 띄울 `복귀 완료!` 말풍선(없으면 null). */
  readonly returnBubble: ReturnBubble | null;
  /** 사용자 클릭 전용: 권한대행 취임(`role:failover-trigger`, roleKey = 원래 Head 슬롯). allowHighCost는 G-19 동의를 직접 체크한 경우에만 true. */
  triggerHeadFailover(candidateCli?: CliId, selection?: ModelSelection, allowHighCost?: boolean): Promise<void>;
  /** 사용자 클릭 전용: 원래 Head로 원대복귀(`role:failover-return`, roleKey = 원래 Head 슬롯). */
  returnOriginalHead(force?: boolean): Promise<void>;
  triggerRoleFailover(roleKey: string, candidateCli?: CliId, selection?: ModelSelection, allowHighCost?: boolean): Promise<void>;
  returnOriginalRole(roleKey: string, force?: boolean): Promise<void>;
  readonly roleFailoverBusy: Readonly<Record<string, boolean>>;
  /** Head 취임·복귀 요청이 진행 중이면 true(중복 클릭 방지). */
  readonly failoverBusy: boolean;
  decideGate(gateId: string, choice: GateChoice): void;
  decideSwitch(switchId: string, approve: boolean): void;
  setEstop(active: boolean): void;
  /** allowHighCost: 사용자가 G-19 동의를 직접 체크한 경우에만 true. */
  startSession(key: string, allowHighCost?: boolean): Promise<void>;
  sendChat(key: string, text: string, attachments?: readonly StagedAttachment[]): boolean;
  steerChat(key: string, text: string, attachments?: readonly StagedAttachment[]): boolean;
  cancelQueued(key: string, messageId: string): void;
  reorderQueued(key: string, fromIndex: number, toIndex: number): void;
  editQueuedText(key: string, messageId: string, text: string): boolean;
  setEditingQueued(key: string, messageId: string | null): void;
  sendQueuedNow(key: string, messageId: string): boolean;
  stageImage(input: StageImageInput): Promise<{ readonly ok: boolean; readonly path: string | null; readonly error: string | null }>;
  undoLastTurn(key: string, revertFiles: boolean, targetTurnId?: string): Promise<UndoResult>;
  interrupt(key: string): void;
  /** TASK-231: 중단을 접수해 턴이 끝나기를 기다리는 세션 키(`■ 중단` 버튼에 `중단 중…` 표시). */
  readonly interrupting: Readonly<Record<string, boolean>>;
  /** chat:close — 사용자 클릭으로만. */
  closeSession(key: string): Promise<void>;
  newChat(key: string): Promise<void>;
  /** TASK-337(DEC-495 · REQ-1): 프로젝트 단위 권한 일괄 변경(`project:set-permission-mode`) 및 전 세션 동기화. */
  setProjectPermissionMode(mode: ChatPermissionMode): Promise<boolean>;
  /** @deprecated 하위 호환 위임용 — 내부적으로 `setProjectPermissionMode(mode)`에 위임한다. */
  setPermissionMode(key: string, mode: ChatPermissionMode): void;
  switchSurface(key: string, to: SessionSurface): Promise<void>;
  decideApproval(key: string, approvalId: string, decision: ApprovalDecision): void;
  loadMore(key: string): Promise<void>;
  /** TASK-302: hasMore가 꺼질 때까지 과거 대화를 순차 적재한다. UI 버튼은 NativeChatView(TASK-300)에서 연결. */
  loadAllHistory(key: string): Promise<void>;
  /** G-19 초고비용 승격이면 true(승인함에서 수동 승인 필요). 실패하면 null. */
  requestModelSwitch(key: string, to: ModelSelection): Promise<boolean | null>;
  dispatchConfirm(input: DispatchConfirmInput): Promise<DispatchConfirmResult>;
  dismissIssued(taskId: string): void;
  updatePolicy(patch: { readonly dryRun?: boolean; readonly a2OptIn?: boolean }): Promise<void>;
  /** 이 프로젝트의 pending 부서 신설 제안(DEC-45). */
  readonly roleProposals: readonly RoleProposalPayload[];
  /** TASK-179(DEC-107 · DEC-260): 조직 개편 예약·실행·동결 상태(없으면 null). */
  readonly restructureState: RestructureStatePayload | null;
  readonly retirements: readonly RoleRetirement[];
  readonly retirementEligibility: Readonly<Record<string, CanRetireRoleResult>>;
  /** 사용자 클릭 전용. 수락이 성공하면 result.project가 갱신된 프로젝트다. */
  decideRoleProposal(proposalId: string, decision: 'accept' | 'reject', overrideRole?: RoleDraft, options?: ProposalDecisionOptions): Promise<ProposalDecisionResult>;
  /** TASK-179(DEC-107 · DEC-260): 사용자 클릭 전용 — 조직 개편 예약(schedule)·지금 적용(apply-now)·예약 취소(cancel). */
  applyRestructure(request: Omit<import('../../../contracts/ipc-channels').IpcInvokeMap['project:restructure-apply']['request'], 'projectId'>): Promise<RestructureApplyResult>;
  startRoleRetirement(roleKey: string, exhausted?: boolean): boolean;
  continueRetirementWithFallback(retireId: string): boolean;
  cancelRoleRetirement(retireId: string): boolean;
  retryRoleRetirementDelete(retireId: string): boolean;
  isRoleRetirementLocked(roleKey: string): boolean;
  setNotice(text: string | null): void;
  clearNotice(): void;
  /**
   * TASK-207(DEC-276 · Q-167·168·170): 화면에 보이는 세션 키를 알린다(최근에 본 시각 기록 + 정리 제외 대상).
   * Studio가 주·보조 무대에 열린 세션 키로 호출한다. 정리됐던 세션이면 저장소에서 대화 기록을 다시 불러온다.
   */
  markSessionsViewed(keys: readonly string[]): void;
  /** TASK-269(DEC-423 · DEC-440): 임시 Set-UP 4단계 세션 상태(setup-session:state/changed). 없으면 null. */
  readonly setupSession: SetupSessionStatePayload | null;
  /** Step 1 인터뷰 대화 로그(사용자·AI 발화). */
  readonly setupTranscript: readonly SetupTranscriptTurn[];
  /** 적용 완료 후 Head 인사말(setup-session:action apply 응답). */
  readonly setupGreeting: string | null;
  /** setup-session:action 호출 중. */
  readonly setupBusy: boolean;
  /** 사용자 클릭 전용 — Set-UP 상태 전이·적용·중단 요청. */
  runSetupAction(action: SetupSessionActionRequest): Promise<void>;
  /** Set-UP 화면을 닫고 공식 지휘실로 전환한다. */
  dismissSetupSession(): void;
  /** TASK-287(REQ-3 · C-02 3.3.0): 현재 프로젝트의 미해결(`!resolved`) 막힘 핑 목록(`chat:blocker-ping-changed`). */
  readonly blockerPings: readonly BlockerPingItemPayload[];
  /** TASK-287(REQ-2 · Q-291:1): 사용자 입력 `@부서명` 직접 라우팅(`chat:send-mention`) — 사용자 제출 경로 전용. */
  sendMention(targetRoleKey: string, text: string): Promise<MentionSendResult>;
  /** TASK-321(REQ-1 · DEC-481): 역할 키별 세션 동적 `/` 슬래시 명령어 목록(`commands.updated` + `chat:commands`). */
  readonly slashCommands: Readonly<Record<string, readonly ProtocolSlashCommand[]>>;
  /** TASK-321(REQ-1 · DEC-319): 역할 키별 수동 문맥 압축(`chat:compact`) 지원 여부. */
  readonly compactSupported: Readonly<Record<string, boolean>>;
  /** TASK-321(REQ-1 · DEC-319): 같은 세션 수동 문맥 압축 실행(`chat:compact`). */
  compactSession(key: string, instructions?: string): Promise<boolean>;
  /** TASK-321(REQ-2 · DEC-335 · DEC-409): Computer Use 활성 1-AI 락 · 1회 허가 실시간 상태(`computer-use:state`). */
  readonly computerUseState: ComputerUseStatePayload;
  /** TASK-321(REQ-2 · DEC-409): Computer Use 작업 단위 1회 허가 즉시 회수(`computer-use:grant` `revoke`, 사용자 클릭 전용). */
  revokeComputerUseGrant(): Promise<void>;
  /** TASK-354(REQ-3 · DEC-409): Computer Use 작업 단위 1회 허가 승인(`computer-use:grant` `grant`, 사용자 클릭 전용). */
  grantComputerUse(roleKey: string, taskId?: string): Promise<void>;
  /** TASK-360(DEC-505 · C-02 3.7.0): `model:catalog`에서 조회한 공급자별 동적 모델 ID 목록. */
  readonly dynamicModelsByCli: Readonly<Partial<Record<CliId, readonly string[]>>>;
  /** TASK-360(DEC-505): 동적 모델 카탈로그를 재조회한다(실패 시 빈 폴백 유지). */
  refreshModelCatalog(forceRefresh?: boolean): Promise<void>;
  /** TASK-396(DEC-519): 현재 프로젝트 부서별 실제 MCP 연결·건너뜀 실시간 상태(`McpToolboxViewPayload.roleStatuses`). */
  readonly mcpRoleStatuses: Readonly<Record<string, McpRoleRuntimeStatus>>;
  /** TASK-396(DEC-519): 현재 프로젝트의 부서별 MCP 런타임 상태를 다시 조회한다. */
  refreshMcpRoleStatuses(): Promise<void>;
}

/** TASK-360(DEC-505): `DynamicModelCatalogPayload`를 공급자별 모델 ID 배열 맵으로 변환한다. */
export function mapDynamicModelCatalog(
  payload: DynamicModelCatalogPayload | null | undefined,
): Readonly<Partial<Record<CliId, readonly string[]>>> {
  const providers = payload?.providers;
  if (!providers) return {};
  const mapped: Partial<Record<CliId, readonly string[]>> = {};
  for (const [cli, models] of Object.entries(providers) as [CliId, readonly { readonly id: string }[] | undefined][]) {
    if (!Array.isArray(models) || models.length === 0) continue;
    mapped[cli] = models.map((m) => m.id);
  }
  return mapped;
}

function sessionKey(index: number): string {
  return `role-${index}`;
}

function titleOf(role: ProjectRoleSpec): string {
  return `${role.dept} · ${CLI_LABEL[role.cli]}`;
}

/** 프로젝트 범위 키. 프로젝트 전환 시 다른 프로젝트의 세션으로 입력이 새지 않도록 모든 상태를 이 키로 나눈다. */
const scope = (projectId: string, key: string) => `${projectId}:${key}`;

/**
 * TASK-337(DEC-495 · REQ-1): 특정 프로젝트의 모든 세션 `chats[scoped].permissionMode`를 일괄 동기화한다.
 * 다른 프로젝트 키는 건드리지 않으며 실행 중 세션이 0개여도 안전하게 동작한다.
 */
export function syncProjectChatsPermissionMode(
  prev: Readonly<Record<string, ChatView>>,
  projectId: string,
  roleKeys: readonly string[],
  mode: ChatPermissionMode,
): Readonly<Record<string, ChatView>> {
  const prefix = `${projectId}:`;
  const next: Record<string, ChatView> = { ...prev };
  let changed = false;
  for (const [k, view] of Object.entries(prev)) {
    if (!k.startsWith(prefix)) continue;
    if (view.permissionMode !== mode) {
      next[k] = { ...view, permissionMode: mode };
      changed = true;
    }
  }
  for (const key of roleKeys) {
    const scoped = scope(projectId, key);
    const existing = next[scoped];
    if (existing === undefined) {
      next[scoped] = { ...emptyChatView(), permissionMode: mode };
      changed = true;
    } else if (existing.permissionMode !== mode) {
      next[scoped] = { ...existing, permissionMode: mode };
      changed = true;
    }
  }
  return changed ? next : prev;
}

function pick<T>(record: Readonly<Record<string, T>>, projectId: string | null): Record<string, T> {
  const out: Record<string, T> = {};
  if (projectId === null) return out;
  const prefix = `${projectId}:`;
  for (const [k, v] of Object.entries(record)) if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  return out;
}

export interface VisibleStageRef {
  current: readonly string[];
}

export function useStudio(project: ProjectSummary | null, onProjectUpdated: (project: ProjectSummary) => void = () => undefined, visibleStageRef?: VisibleStageRef): StudioData {
  const ipc = getIpc();
  const demo = ipc === null;
  const projectId = project?.id ?? null;
  const projectDir = project?.dirPath ?? null;
  /** 구독 효과는 프로젝트 정체(id·폴더)가 바뀔 때만 다시 건다: 요금제·이름 저장처럼 객체만 바뀐 경우 진행 중 대화를 지우지 않는다. */
  const projectRef = useRef(project);
  projectRef.current = project;

  const [bound, setBound] = useState<Readonly<Record<string, string>>>({});
  const boundRef = useRef(bound);
  boundRef.current = bound;
  const [chats, setChats] = useState<Readonly<Record<string, ChatView>>>({});
  const [sessionCommands, setSessionCommands] = useState<Readonly<Record<string, { readonly commands: readonly ProtocolSlashCommand[]; readonly compactSupported: boolean }>>>({});
  const [surfaces, setSurfaces] = useState<Readonly<Record<string, SessionSurface>>>({});
  const [terminalIds, setTerminalIds] = useState<Readonly<Record<string, string | null>>>({});
  const [termStates, setTermStates] = useState<Readonly<Record<string, SessionState>>>({});
  const [loadingMore, setLoadingMore] = useState<Readonly<Record<string, boolean>>>({});
  /** TASK-302: loadMore / loadAllHistory 중복 실행 방지(렌더와 무관한 잠금). */
  const loadingHistoryRef = useRef(new Set<string>());
  const [queuedMessages, setQueuedMessages] = useState<Readonly<Record<string, readonly QueuedMessage[]>>>({});
  const [editingQueued, setEditingQueuedState] = useState<Readonly<Record<string, string | null>>>({});
  const queuedMessagesRef = useRef(queuedMessages);
  queuedMessagesRef.current = queuedMessages;
  useEffect(() => {
    setEditingQueuedState((prev) => {
      let changed = false;
      const next: Record<string, string | null> = { ...prev };
      for (const [scoped, editingId] of Object.entries(prev)) {
        if (editingId === null) continue;
        const queue = queuedMessages[scoped] ?? [];
        const pruned = pruneEditingQueued(editingId, queue);
        if (pruned !== editingId) {
          next[scoped] = pruned;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [queuedMessages]);
  const [queue, setQueue] = useState<readonly QueueItem[]>([]);
  const [issued, setIssued] = useState<readonly IssuedTask[]>([]);
  const [issuedTitles, setIssuedTitles] = useState<Readonly<Record<string, string>>>({});
  const taskTitles = useMemo(() => collectTaskTitles(queue, issuedTitles), [queue, issuedTitles]);
  const closedTaskIdsRef = useRef<ReadonlySet<string>>(new Set());
  // TASK-152(DEC-230): 예약 송신 도배 방지 — 네트워크 상태 · 세션별 재시도(백오프) 상태.
  const [isOnline, setIsOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const queueRetryRef = useRef(new Map<string, QueueRetryState>());
  const queuePausedNoticedRef = useRef(new Set<string>());
  const [queueRetryTick, setQueueRetryTick] = useState(0);
  useEffect(() => {
    const goOnline = () => {
      // 온라인 복귀: 일시 정지·백오프를 모두 초기화하고 자동 송신을 재개한다.
      queueRetryRef.current.clear();
      queuePausedNoticedRef.current.clear();
      setIsOnline(true);
      setQueueRetryTick((n) => n + 1);
    };
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);
  const [taskReports, setTaskReports] = useState<Readonly<Record<string, TaskReportSnapshot>>>({});
  const [headReviewQueued, setHeadReviewQueued] = useState<Readonly<Record<string, string>>>({});
  const [lifecycleNow, setLifecycleNow] = useState(() => Date.now());
  const drainingQueueRef = useRef(new Set<string>());
  const forcedQueueRef = useRef(new Map<string, { readonly id: string; readonly sessionId: string }>());
  // TASK-251(DEC-419 · DEC-420): 전송 중 예약 추적·이미 전송 완료된 messageId 기억(중복 전송 원천 차단).
  const inFlightQueuedRef = useRef(new Map<string, InFlightQueuedMessage>());
  const sentQueuedIdsRef = useRef(new Set<string>());
  // TASK-345(REQ-2): `deferred` 중단 대기 5초 안전 타임아웃 타이머(세션 종료·전환·언마운트 시 정리).
  const forcedDeferredTimersRef = useRef(new Map<string, number>());
  const clearForcedDeferredTimer = useCallback((scoped: string) => {
    const timer = forcedDeferredTimersRef.current.get(scoped);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      forcedDeferredTimersRef.current.delete(scoped);
    }
  }, []);
  const clearAllForcedDeferredTimers = useCallback(() => {
    for (const timer of forcedDeferredTimersRef.current.values()) window.clearTimeout(timer);
    forcedDeferredTimersRef.current.clear();
  }, []);
  useEffect(() => () => clearAllForcedDeferredTimers(), [clearAllForcedDeferredTimers]);
  const queueSeqRef = useRef(0);
  const [gates, setGates] = useState<readonly GateOpenedPayload[]>([]);
  const [remoteApprovalStatus, setRemoteApprovalStatus] = useState<RemoteApprovalStatusPayload | null>(null);
  // 연결은 앱 전역에 있으므로 프로젝트 전환과 독립적으로 구독한다.
  useEffect(() => ipc?.on('remote-approval:status', setRemoteApprovalStatus), [ipc]);
  // TASK-321(REQ-2 · DEC-335 · DEC-409): Computer Use 제어 배너 상태는 앱 전역이므로 프로젝트 전환과 독립 구독한다.
  const [computerUseState, setComputerUseState] = useState<ComputerUseStatePayload>(EMPTY_COMPUTER_USE_STATE);
  useEffect(() => ipc?.on('computer-use:state', setComputerUseState), [ipc]);
  // TASK-396(DEC-519): 부서별 실제 연결된 MCP 및 건너뜀 사유 실시간 스냅샷.
  const [mcpRoleStatuses, setMcpRoleStatuses] = useState<Readonly<Record<string, McpRoleRuntimeStatus>>>({});
  const refreshMcpRoleStatuses = useCallback(async (): Promise<void> => {
    const current = projectRef.current;
    if (ipc === null || current === null) {
      setMcpRoleStatuses({});
      return;
    }
    try {
      const res = await ipc.invoke('mcp-toolbox:state', { projectId: current.id });
      if (projectRef.current?.id === current.id) {
        setMcpRoleStatuses(res.state?.roleStatuses?.[current.id] ?? {});
      }
    } catch {
      if (projectRef.current?.id === current.id) setMcpRoleStatuses({});
    }
  }, [ipc]);
  // TASK-360(DEC-505 · C-02 3.7.0): 동적 AI 모델 카탈로그 초기 1회 조회 및 수동 재조회(실패 시 빈 폴백 유지).
  const [dynamicModelsByCli, setDynamicModelsByCli] = useState<Readonly<Partial<Record<CliId, readonly string[]>>>>({});
  const refreshModelCatalog = useCallback(async (forceRefresh?: boolean): Promise<void> => {
    if (ipc === null) return;
    try {
      const res = await ipc.invoke('model:catalog', forceRefresh === undefined ? {} : { forceRefresh });
      setDynamicModelsByCli(mapDynamicModelCatalog(res));
    } catch {
      setDynamicModelsByCli({});
    }
  }, [ipc]);
  useEffect(() => {
    if (ipc === null) return;
    let cancelled = false;
    void ipc
      .invoke('model:catalog', {})
      .then((res) => {
        if (!cancelled) setDynamicModelsByCli(mapDynamicModelCatalog(res));
      })
      .catch(() => {
        if (!cancelled) setDynamicModelsByCli({});
      });
    return () => {
      cancelled = true;
    };
  }, [ipc]);
  const [switches, setSwitches] = useState<readonly ModelSwitchStatePayload[]>([]);
  const [estop, setEstopState] = useState(false);
  useEffect(() => {
    if (ipc === null || project === null) {
      setMcpRoleStatuses({});
      return;
    }
    void refreshMcpRoleStatuses();
  }, [ipc, project?.id, estop, refreshMcpRoleStatuses]);
  const [previews, setPreviews] = useState<readonly PreviewEntry[]>([]);
  const addConversationPreview = useCallback((source: PreviewEntry['source']) => {
    const entry: PreviewEntry = { source, sourceTaskId: '대화', detectedAt: new Date().toISOString() };
    const key = previewKey(source);
    setPreviews((prev) => (prev.some((item) => previewKey(item.source) === key) ? prev : mergePreviews([entry], prev)));
  }, []);
  const removeConversationPreview = useCallback((path: string) => {
    setPreviews((prev) => prev.filter((entry) => !(entry.source.type === 'file' && entry.source.path === path && entry.sourceTaskId === '대화')));
  }, []);
  const [policy, setPolicy] = useState<PolicySummary | null>(null);
  const [contracts, setContracts] = useState<readonly ContractWatch[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  // TASK-269(DEC-423 · DEC-440): 임시 Set-UP 세션 상태 — 프로젝트가 바뀌면 초기화한다.
  const [setupSession, setSetupSession] = useState<SetupSessionStatePayload | null>(null);
  const [setupTranscript, setSetupTranscript] = useState<readonly SetupTranscriptTurn[]>([]);
  const [setupGreeting, setSetupGreeting] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const setupTranscriptRef = useRef<readonly SetupTranscriptTurn[]>([]);
  setupTranscriptRef.current = setupTranscript;
  const [startFailures, setStartFailures] = useState<Readonly<Record<string, string>>>({});
  const [proposalsByProject, setProposalsByProject] = useState<Readonly<Record<string, readonly RoleProposalPayload[]>>>({});
  // TASK-179(DEC-107 · DEC-260): 프로젝트별 조직 개편 상태(project:restructure-state 푸시). 없으면 null.
  const [restructureByProject, setRestructureByProject] = useState<Readonly<Record<string, RestructureStatePayload>>>({});

  /** 앱 세션 ID → 프로젝트 범위 키. chat:event 라우팅용(렌더 없이 즉시 참조). */
  const sidToKey = useRef(new Map<string, string>());
  const pendingEvents = useRef(new Map<string, NormalizedChatEvent[]>());
  const starting = useRef(new Set<string>());
  const retirementLocks = useRef(new Set<string>());
  // TASK-255: 잠금 변경은 ref라 렌더를 일으키지 않으므로, 예약 자동 전송 효과가 해제를 알아채도록 번호를 올린다.
  const [retirementLockTick, setRetirementLockTick] = useState(0);
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  // TASK-207(DEC-276): 창 숨김 구독(화면 표시용 주기 작업 절약). 이벤트 수신·기록 반영과는 무관하다.
  const pageVisible = usePageVisible();
  // TASK-207(DEC-276 · DEC-277 · Q-167·168·170): 대화 기록 유지·정리 상태.
  // stageKeysRef = 화면(주·보조 무대)에 열린 세션 키, viewedAtRef = 세션별 최근에 본 시각(ms, 프로젝트 범위 키), trimmedChats = 메모리에서 내린(기록 비운) 대화.
  const stageKeysRef = useRef<readonly string[]>([]);
  const viewedAtRef = useRef(new Map<string, number>());
  const trimmedChats = useRef(new Set<string>());

  const [roleFailoversByProject, setRoleFailoversByProject] = useState<Readonly<Record<string, Readonly<Record<string, RoleFailoverStatePayload>>>>>({});
  const [roleFailoverBusy, setRoleFailoverBusy] = useState<Readonly<Record<string, boolean>>>({});
  const roleFailoverBusyRef = useRef(new Set<string>());
  const [returnBubble, setReturnBubble] = useState<ReturnBubble | null>(null);
  // TASK-287(REQ-3 · DEC-459): 현재 프로젝트의 미해결 막힘 핑(사이드바 배지용). 프로젝트 전환·언마운트 시 함께 정리한다.
  const [blockerPings, setBlockerPings] = useState<readonly BlockerPingItemPayload[]>([]);
  const roleFailovers = projectId === null ? NO_ROLE_FAILOVERS : (roleFailoversByProject[projectId] ?? NO_ROLE_FAILOVERS);

  // TASK-239(DEC-381): 권한대행 중에도 세션 목록은 조직도 슬롯(role-N) 그대로다. 메인이 같은 슬롯에서 드라이버만 교체하므로
  // 별도 대행 세션을 합성하지 않는다(상태·칩·중단이 한 슬롯 키에만 붙는다).
  const sessions = useMemo<StudioSession[]>(
    () => (project?.roles ?? []).map((role, i) => {
      const key = sessionKey(i);
      return { key, title: titleOf(role), role, sessionId: demo ? `demo-${i}` : (bound[scope(project?.id ?? '', key)] ?? null) };
    }),
    [project, bound, demo],
  );
  /** 원래 Head 슬롯 키(권한대행의 기준 roleKey). Head가 없으면 null. */
  const headRoleKey = sessions.find((session) => session.role.rank === 'Head')?.key ?? null;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const applyEvents = useCallback((scoped: string, events: readonly NormalizedChatEvent[]) => {
    setChats((prev) => ({ ...prev, [scoped]: applyChatEvents(prev[scoped] ?? emptyChatView('STARTING'), events) }));
    // TASK-251(DEC-419 · DEC-420 · REQ-1.4): 실제 user.message(origin 'user') 도착 시 전송 중 예약을 즉시 정리하고 잔류 강제 전송 대기 안내를 지운다.
    const deliveredUser = events.some((e) => e.type === 'user.message' && e.origin === 'user');
    if (!deliveredUser) return;
    const inflight = inFlightQueuedRef.current.get(scoped);
    if (deliveredQueuedText(inflight, events) && inflight !== undefined) {
      const id = inflight.id;
      clearForcedDeferredTimer(scoped);
      inFlightQueuedRef.current.delete(scoped);
      rememberSentQueuedId(sentQueuedIdsRef.current, id);
      if (forcedQueueRef.current.get(scoped)?.id === id) forcedQueueRef.current.delete(scoped);
      queuedMessagesRef.current = {
        ...queuedMessagesRef.current,
        [scoped]: (queuedMessagesRef.current[scoped] ?? []).filter((item) => item.id !== id),
      };
      setQueuedMessages((prev) => ({ ...prev, [scoped]: (prev[scoped] ?? []).filter((item) => item.id !== id) }));
      consumeHoldBypass(inflight.message.text);
      // TASK-251(REQ-1.4): 강제 전송 대기 안내가 남아 있으면 깨끗이 정리한다.
      setNotice((current) => noticeAfterForcedQueueSettled(current));
    }
  }, [clearForcedDeferredTimer]);

  /** TASK-321(REQ-1 · DEC-481): 세션의 동적 `/` 슬래시 명령어 및 수동 압축 지원 여부를 안전하게 조회한다(미지원·목 환경 폴백). */
  const fetchSessionCommands = useCallback(
    (scoped: string, sessionId: string) => {
      if (ipc === null) return;
      try {
        const pending = ipc.invoke('chat:commands', { sessionId });
        if (!pending || typeof pending.then !== 'function') return;
        pending
          .then((r) => {
            if (!r || !Array.isArray(r.commands)) return;
            setSessionCommands((prev) => ({
              ...prev,
              [scoped]: { commands: r.commands, compactSupported: r.compactSupported === true },
            }));
          })
          .catch(() => undefined);
      } catch {
        // 테스트 목 또는 구버전 IPC 브리지에서는 조용히 폴백한다.
      }
    },
    [ipc],
  );

  /** 대화 세션 ID를 역할 슬롯에 묶는다. 새 세션이면 seq가 1부터 다시 시작하므로 lastSeq를 되돌린다. */
  const bindSession = useCallback(
    (scoped: string, sessionId: string) => {
      const previous = [...sidToKey.current.entries()].find(([, k]) => k === scoped)?.[0];
      if (previous !== undefined && previous !== sessionId) sidToKey.current.delete(previous);
      sidToKey.current.set(sessionId, scoped);
      setBound((prev) => (prev[scoped] === sessionId ? prev : { ...prev, [scoped]: sessionId }));
      if (previous !== sessionId) {
        setChats((prev) => (prev[scoped] ? { ...prev, [scoped]: { ...prev[scoped], lastSeq: 0, availableCommands: undefined } } : prev));
        fetchSessionCommands(scoped, sessionId);
      }
      const buffered = starting.current.has(scoped) ? undefined : pendingEvents.current.get(sessionId);
      if (buffered && buffered.length > 0) {
        pendingEvents.current.delete(sessionId);
        applyEvents(scoped, buffered);
      }
    },
    [applyEvents, fetchSessionCommands],
  );

  /** 저장된 대화 기록을 CLI 기동 없이(start:false) 복원한다. */
  const restoreChat = useCallback(
    (target: ProjectSummary, role: ProjectRoleSpec, slot: number | string, alive: () => boolean) => {
      if (ipc === null) return;
      // 숫자면 조직도 슬롯(role-N), 문자열이면 그 슬롯 키 그대로(TASK-239 이후 대행 전용 슬롯 키는 쓰이지 않는다).
      const key = typeof slot === 'number' ? sessionKey(slot) : slot;
      const scoped = scope(target.id, key);
      ipc
        .invoke('chat:open', { projectId: target.id, roleKey: key, cli: role.cli, role: role.rank, selection: { model: role.model, effort: role.effort }, resumeMode: 'auto', start: false })
        .then((r) => {
          if (!alive() || starting.current.has(scoped)) return;
          const alreadyBound = r.sessionId !== null && sidToKey.current.get(r.sessionId) === scoped;
          // TASK-207: 메모리에서 정리된(기록을 비운) 대화는 저장소에서 다시 불러온 기록으로 채운다.
          const trimmed = trimmedChats.current.has(scoped);
          trimmedChats.current.delete(scoped);
          setChats((prev) => alreadyBound && !trimmed && (prev[scoped]?.lastSeq ?? 0) > 0
            ? prev : { ...prev, [scoped]: chatViewFromTranscript(r.items, r.hasMore, r.state) });
          if (r.sessionId) bindSession(scoped, r.sessionId);
          if (r.error) setNotice(`대화 기록 복원 실패(${role.dept}): ${r.error}`);
        })
        .catch((e: unknown) => alive() && setNotice(`대화 기록 복원 실패(${role.dept}): ${errorText(e)}`));
    },
    [ipc, bindSession],
  );

  // 부서가 추가·삭제·교체되면 role-N이 가리키는 부서가 달라진다: 바뀐 자리의 세션 묶음과 대화를 버리고 다시 연다.
  const seenRoles = useRef(new Map<string, readonly ProjectRoleSpec[]>());
  const lastProjectId = useRef<string | null>(null);
  useEffect(() => {
    const current = projectRef.current;
    const switched = lastProjectId.current !== projectId;
    lastProjectId.current = projectId;
    if (switched) {
      // TASK-252(REQ-1.5) · TASK-345(REQ-2): 프로젝트 전환·해체 시 강제 전송 추적·전송 중 기록·배수 잠금·대기 타이머를 모두 정리한다.
      clearAllForcedDeferredTimers();
      forcedQueueRef.current.clear();
      inFlightQueuedRef.current.clear();
      drainingQueueRef.current.clear();
      sentQueuedIdsRef.current.clear();
      setNotice((current) => noticeAfterForcedQueueSettled(current));
    }
    if (current === null) return;
    const before = seenRoles.current.get(current.id);
    seenRoles.current.set(current.id, current.roles);
    if (before === undefined) return;
    const slots = roleSlotReplacements(before, current.roles);
    if (slots.length === 0) return;
    const stale = new Set(slots.map((i) => scope(current.id, sessionKey(i))));
    for (const scoped of stale) {
      clearForcedDeferredTimer(scoped);
      forcedQueueRef.current.delete(scoped);
      inFlightQueuedRef.current.delete(scoped);
      drainingQueueRef.current.delete(scoped);
    }
    for (const [sessionId, scoped] of sidToKey.current) if (stale.has(scoped)) sidToKey.current.delete(sessionId);
    const drop = <T,>(prev: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(prev).filter(([k]) => !stale.has(k))) as Readonly<Record<string, T>>;
    setBound(drop);
    setChats(drop);
    setSessionCommands(drop);
    setSurfaces(drop);
    setTerminalIds(drop);
    setStartFailures(drop);
    setLoadingMore(drop);
    // 프로젝트를 바꾼 경우에는 아래 구독 효과가 모든 자리를 다시 연다.
    if (switched) return;
    for (const i of slots) {
      const role = current.roles[i];
      if (role) restoreChat(current, role, i, () => projectRef.current?.id === current.id);
    }
  }, [projectId, project?.roles, restoreChat, clearAllForcedDeferredTimers, clearForcedDeferredTimer]);

  // 데모 시드
  useEffect(() => {
    const project = projectRef.current;
    if (!demo || project === null) return;
    const ch: Record<string, ChatView> = {};
    const sf: Record<string, SessionSurface> = {};
    project.roles.forEach((_, i) => {
      ch[scope(project.id, sessionKey(i))] = demoChat(i);
      sf[scope(project.id, sessionKey(i))] = 'chat';
    });
    setChats((prev) => ({ ...prev, ...ch }));
    setSurfaces((prev) => ({ ...prev, ...sf }));
    setQueue(DEMO_QUEUE);
    setIssued([{ taskId: 'TASK-016', ai: 'codex', recommendedModel: 'GPT-6.2 Astra + high', size: 'M' }]);
    setGates(DEMO_GATES);
    setSwitches(DEMO_SWITCHES);
    setPreviews(DEMO_PREVIEWS);
    setProposalsByProject((prev) => (prev[project.id] ? prev : { ...prev, [project.id]: DEMO_ROLE_PROPOSALS }));
    setPolicy(summarizePolicy(DEMO_POLICY_JSON));
    setContracts([
      { id: 'C-01 cli-adapter', version: '1.1.0', ok: true },
      { id: 'C-02 ipc-channels', version: '2.1.0', ok: true },
      { id: 'C-07 protocol-engine', version: '1.0.0', ok: true },
    ]);
  }, [demo, projectId]);

  // 실제 IPC 구독: 구독을 먼저 걸고 → project:open(메인 허브 워처 시작) → 대화 기록 복원 · 초기 목록 조회 순서.
  useEffect(() => {
    const project = projectRef.current;
    if (ipc === null || project === null) return;
    let alive = true;
    const offs: (() => void)[] = [];
    setQueue([]);
    setPreviews([]);
    setContracts([]);
    setIssued([]);
    setTaskReports({});
    setHeadReviewQueued({});
    setBlockerPings([]);
    setLifecycleNow(Date.now());
    closedTaskIdsRef.current = new Set();
    const queueSync = createListSync<readonly QueueItem[]>((items) => alive && setQueue(items));
    let rolePushReceived = false;
    // DEC-50 · DEC-51 · TASK-239(DEC-381): 권한대행 상태는 Head·Body 모두 `role:failover-*`(RoleFailoverStatePayload) 하나로 받는다.
    // Head 전용 사본 푸시는 C-02 3.0.0에서 제거됐고, 렌더러는 이 한 상태만 표시 판단에 쓴다.
    let opened = false;
    offs.push(
      ipc.on('role:failover-changed', ({ state }) => {
        if (state.projectId !== project.id) return;
        rolePushReceived = true;
        setRoleFailoversByProject((prev) => {
          const current = prev[project.id] ?? {};
          const next = acceptRoleFailoverState(current, state, project.id);
          return next === current ? prev : { ...prev, [project.id]: next };
        });
      }),
      ipc.on('head:review-queued', (payload) => {
        if (payload.projectId !== project.id) return;
        setHeadReviewQueued((prev) => ({ ...prev, [payload.taskId]: payload.queuedAt }));
        const queuedAt = Date.parse(payload.queuedAt);
        setTaskReports((prev) => ({
          ...prev,
          [payload.taskId]: {
            state: payload.reportStatus,
            observedAt: Number.isFinite(queuedAt) ? queuedAt : Date.now(),
          },
        }));
        const headIndex = project.roles.findIndex((role) => role.rank === 'Head');
        if (headIndex < 0) return;
        const scoped = scope(project.id, sessionKey(headIndex));
        setQueuedMessages((prev) => {
          const list = prev[scoped] ?? [];
          if (list.some((item) => item.text === payload.prompt)) return prev;
          const entry: QueuedMessage = {
            id: `review-${payload.taskId}-${payload.ai}`,
            text: payload.prompt,
            attachments: [],
            createdAt: payload.queuedAt,
          };
          return { ...prev, [scoped]: [...list, entry] };
        });
      }),
      ipc.on('chat:event', ({ sessionId, events }) => {
        const scoped = sidToKey.current.get(sessionId);
        if (scoped === undefined || starting.current.has(scoped)) {
          // chat:open 응답보다 먼저 도착한 묶음: 세션이 묶일 때 반영한다.
          const list = [...(pendingEvents.current.get(sessionId) ?? []), ...events];
          pendingEvents.current.set(sessionId, list.slice(-MAX_PENDING_EVENTS));
          return;
        }
        applyEvents(scoped, events);
      }),
      ipc.on('chat:surface-state', (p) => {
        if (p.projectId !== project.id) return;
        const scoped = scope(p.projectId, p.roleKey);
        setSurfaces((prev) => ({ ...prev, [scoped]: p.surface }));
        if (p.surface === 'terminal') {
          setTerminalIds((prev) => ({ ...prev, [scoped]: p.sessionId }));
          if (p.sessionId && p.state) setTermStates((prev) => ({ ...prev, [p.sessionId as string]: p.state as SessionState }));
        } else if (p.sessionId) {
          bindSession(scoped, p.sessionId);
          if (p.state) setChats((prev) => ({ ...prev, [scoped]: { ...(prev[scoped] ?? emptyChatView()), state: p.state } }));
        }
      }),
      ipc.on('session:state', ({ sessionId, state }) => setTermStates((prev) => ({ ...prev, [sessionId]: state }))),
      ipc.on('queue:changed', ({ items }) => {
        if (opened) queueSync.pushed(items);
      }),
      ipc.on('gate:opened', (payload) => setGates((prev) => capList([...prev.filter((g) => g.gateId !== payload.gateId), payload]))),
      ipc.on('model:switch-state', (payload) => setSwitches((prev) => capList([...prev.filter((s) => s.switchId !== payload.switchId), payload]))),
      ipc.on('chain:estop-state', ({ active }) => setEstopState(active)),
      // TASK-287(REQ-3 · C-02 3.3.0 · DEC-459): Body 막힘 핑 푸시 — 현재 프로젝트의 미해결(!resolved) 항목만 사이드바 배지로 쓴다.
      ipc.on('chat:blocker-ping-changed', (payload) => {
        if (payload.projectId !== project.id) return;
        setBlockerPings(payload.pings.filter((ping) => !ping.resolved));
      }),
      ipc.on('project:role-proposals', (p) => setProposalsByProject((prev) => ({ ...prev, [p.projectId]: pendingProposals(p.proposals) }))),
      ipc.on('project:restructure-state', (state) => setRestructureByProject((prev) => ({ ...prev, [state.projectId]: state }))),
      ipc.on('hub:event', (ev) => {
        if (ev.type === 'deliverable.detected') {
          const source: PreviewEntry['source'] =
            ev.origin === 'localhost-url' ? { type: 'localhost', url: ev.path, kind: 'web' } : { type: 'file', path: ev.path, kind: ev.kind, sizeBytes: ev.sizeBytes, mime: null };
          setPreviews((prev) => mergePreviews([{ source, sourceTaskId: ev.sourceTaskId, detectedAt: ev.detectedAt }], prev));
        } else if (ev.type === 'contract.checked') {
          const ok = ev.registeredSha256 !== null && ev.registeredSha256 === ev.sha256 && !ev.hasBom && ev.crCount === 0;
          setContracts((prev) => capList([...prev.filter((c) => c.id !== ev.id), { id: ev.id, version: ev.version, ok }]));
        } else if (ev.type === 'report.state') {
          const heartbeat = ev.heartbeatAt === undefined ? Number.NaN : Date.parse(ev.heartbeatAt);
          setTaskReports((prev) => ({
            ...prev,
            [ev.taskId]: { state: ev.state, observedAt: Number.isFinite(heartbeat) ? heartbeat : Date.now() },
          }));
          setIssued((prev) => {
            const next = applyHubEventToIssued(prev, closedTaskIdsRef.current, ev);
            closedTaskIdsRef.current = next.closed;
            return next.issued;
          });
        } else if (ev.type === 'task.issued' || ev.type === 'status.changed') {
          if (ev.type === 'task.issued' && typeof ev.title === 'string' && ev.title.trim() !== '') {
            const { taskId, title } = ev;
            setIssuedTitles((prev) => (prev[taskId] === title ? prev : { ...prev, [taskId]: title }));
          }
          setIssued((prev) => {
            const next = applyHubEventToIssued(prev, closedTaskIdsRef.current, ev);
            closedTaskIdsRef.current = next.closed;
            return next.issued;
          });
        } else if (ev.type === 'hub.warning') {
          setNotice(`허브 경고(${ev.code}): ${ev.detail}`);
        }
      }),
    );
    ipc.invoke('chain:policy-get', {}).then((r) => alive && setPolicy(summarizePolicy(r.policyJson))).catch((e: unknown) => alive && setNotice(`정책 조회 실패: ${errorText(e)}`));
    void (async () => {
      try {
        const openResult = await ipc.invoke('project:open', { dirPath: project.dirPath });
        if (!alive) return;
        if (!openResult.ok) setNotice(`프로젝트 열기 실패: ${openResult.error ?? '사유 미상'}`);
      } catch (e) {
        if (alive) setNotice(`프로젝트 열기 실패: ${errorText(e)}`);
      }
      if (!alive) return;
      opened = true;
      // TASK-207(DEC-276 · Q-167): 저장된 대화 기록을 CLI 기동 없이(start:false) 복원하되, 화면에 보이는 세션을 먼저 불러온다.
      const restoreTargets = project.roles.map((role, i) => ({ key: sessionKey(i), role }));
      orderSessionsForRestore(restoreTargets, visibleStageRef?.current ?? stageKeysRef.current)
        .forEach(({ key, role }) => restoreChat(project, role, key, () => alive));
      ipc.invoke('queue:list', {}).then((r) => queueSync.listed(r.items)).catch((e: unknown) => alive && setNotice(`대기열 조회 실패: ${errorText(e)}`));
      ipc.invoke('role:failover-state', { projectId: project.id }).then((r) => {
        if (!alive || rolePushReceived) return;
        const roles = Object.fromEntries(r.roles.map((state) => [state.roleKey, state]));
        setRoleFailoversByProject((prev) => ({ ...prev, [project.id]: roles }));
      }).catch((e: unknown) => alive && setNotice(`역할별 권한대행 상태 조회 실패: ${errorText(e)}`));
      ipc.invoke('preview:list', {}).then((r) => alive && setPreviews((prev) => mergePreviews(prev, r.entries))).catch((e: unknown) => alive && setNotice(`산출물 목록 조회 실패: ${errorText(e)}`));
    })();
    return () => {
      alive = false;
      offs.forEach((off) => off());
      // 떠나는 프로젝트의 라우팅·버퍼를 비운다. 다시 열면 chat:open이 기록과 세션 묶음을 새로 돌려준다.
      sidToKey.current.clear();
      pendingEvents.current.clear();
    };
    // projectDir: 같은 id라도 폴더가 바뀌면 허브 워처를 다시 연다.
  }, [ipc, projectId, projectDir, applyEvents, bindSession, restoreChat]);

  // 원대복귀(acting/return-pending → normal) 직후 원래 Head 봇 머리 위에 12초간 `복귀 완료!` 말풍선을 띄운다.
  const prevFailoverStatus = useRef<{ readonly projectId: string | null; readonly status: RoleFailoverStatePayload['status'] | null }>({ projectId: null, status: null });
  // TASK-239(DEC-381): 원래 Head 슬롯의 RoleFailoverStatePayload 하나만 본다.
  const failoverStatus = headRoleKey === null ? null : (roleFailovers[headRoleKey]?.status ?? null);
  const originalHeadKey = headRoleKey;
  useEffect(() => {
    const prev = prevFailoverStatus.current;
    prevFailoverStatus.current = { projectId, status: failoverStatus };
    // 프로젝트를 바꾼 첫 렌더는 전이로 보지 않는다(다른 프로젝트의 상태와 비교하지 않음).
    if (prev.projectId !== projectId) {
      setReturnBubble(null);
      return;
    }
    if (!isReturnTransition(prev.status, failoverStatus) || originalHeadKey === null) return;
    setReturnBubble({ roleKey: originalHeadKey, until: Date.now() + RETURN_BUBBLE_MS });
    // TASK-207: 창이 숨김인 동안에는 표시용 소거 타이머를 걸지 않는다(복귀 시 아래 효과가 만료분을 정리한다).
    if (!pageVisible) return;
    const t = window.setTimeout(() => setReturnBubble(null), RETURN_BUBBLE_MS);
    return () => window.clearTimeout(t);
  }, [projectId, failoverStatus, originalHeadKey, pageVisible]);
  useEffect(() => {
    // TASK-207: 창이 다시 보이면 12초 창이 지난 말풍선을 한 번에 정리한다.
    if (pageVisible && returnBubble !== null && returnBubble.until <= Date.now()) setReturnBubble(null);
  }, [pageVisible, returnBubble]);

  const triggerRoleFailover = useCallback(
    async (roleKey: string, candidateCli?: CliId, selection?: ModelSelection, allowHighCost?: boolean) => {
      const current = projectRef.current;
      if (current === null || roleFailoverBusyRef.current.has(roleKey)) return;
      roleFailoverBusyRef.current.add(roleKey);
      setRoleFailoverBusy((prev) => ({ ...prev, [roleKey]: true }));
      try {
        const original = current.roles[Number(roleKey.replace(/^role-/, ''))];
        if (!original || roleKey !== `role-${current.roles.indexOf(original)}`) {
          setNotice(`역할 권한대행 실패: 알 수 없는 역할(${roleKey})`);
          return;
        }
        if (ipc === null) {
          const actingCli = candidateCli ?? (['agy', 'claude', 'codex', 'copilot'] as const).find((cli) => cli !== original.cli) ?? original.cli;
          const now = new Date().toISOString();
          const state: RoleFailoverStatePayload = {
            projectId: current.id,
            scope: original.rank,
            roleKey,
            status: 'acting',
            originalCli: original.cli,
            originalModel: { model: original.model, effort: original.effort },
            actingCli,
            actingModel: selection ?? { model: original.model, effort: original.effort },
            actingProviderSessionKey: `${original.rank.toLowerCase()}-acting:${roleKey}:${actingCli}`,
            hotSwapped: true,
            reason: '데모 권한대행',
            originalResetsAt: null,
            startedAt: now,
            updatedAt: now,
          };
          setRoleFailoversByProject((prev) => ({ ...prev, [current.id]: { ...(prev[current.id] ?? {}), [roleKey]: state } }));
          setNotice(`${original.dept} 역할 권한대행을 시작했습니다(데모).`);
          return;
        }
        const response = await ipc.invoke('role:failover-trigger', {
          projectId: current.id,
          roleKey,
          ...(candidateCli ? { candidateCli } : {}),
          ...(selection ? { selection } : {}),
          ...(allowHighCost ? { allowHighCost: true } : {}),
        });
        if (response.state) {
          setRoleFailoversByProject((prev) => {
            const currentStates = prev[current.id] ?? {};
            const next = acceptRoleFailoverState(currentStates, response.state!, current.id);
            return next === currentStates ? prev : { ...prev, [current.id]: next };
          });
        }
        if (!response.ok) setNotice(`역할 권한대행 실패: ${response.error ?? '사유 미상'}`);
      } catch (e) {
        setNotice(`역할 권한대행 실패: ${errorText(e)}`);
      } finally {
        roleFailoverBusyRef.current.delete(roleKey);
        setRoleFailoverBusy((prev) => ({ ...prev, [roleKey]: false }));
      }
    },
    [ipc],
  );

  const returnOriginalRole = useCallback(
    async (roleKey: string, force?: boolean) => {
      const current = projectRef.current;
      if (current === null || roleFailoverBusyRef.current.has(roleKey)) return;
      roleFailoverBusyRef.current.add(roleKey);
      setRoleFailoverBusy((prev) => ({ ...prev, [roleKey]: true }));
      try {
        if (ipc === null) {
          setRoleFailoversByProject((prev) => {
            const state = prev[current.id]?.[roleKey];
            if (!state) return prev;
            const restored = { ...state, status: 'normal' as const, actingCli: null, actingModel: null, actingProviderSessionKey: null, hotSwapped: false, updatedAt: new Date().toISOString() };
            return { ...prev, [current.id]: { ...prev[current.id], [roleKey]: restored } };
          });
          setNotice('원래 역할로 복귀했습니다(데모).');
          return;
        }
        const response = await ipc.invoke('role:failover-return', { projectId: current.id, roleKey, ...(force ? { force: true } : {}) });
        if (response.state) {
          setRoleFailoversByProject((prev) => {
            const currentStates = prev[current.id] ?? {};
            const next = acceptRoleFailoverState(currentStates, response.state!, current.id);
            return next === currentStates ? prev : { ...prev, [current.id]: next };
          });
        }
        if (!response.ok) setNotice(`원래 역할 복귀 실패: ${response.error ?? '사유 미상'}`);
      } catch (e) {
        setNotice(`원래 역할 복귀 실패: ${errorText(e)}`);
      } finally {
        roleFailoverBusyRef.current.delete(roleKey);
        setRoleFailoverBusy((prev) => ({ ...prev, [roleKey]: false }));
      }
    },
    [ipc],
  );

  // TASK-239(DEC-381): Head 취임·복귀도 Body와 같은 `role:failover-*`(roleKey = 원래 Head 슬롯)로 보낸다. Head 전용 채널은 C-02 3.0.0에서 제거됐다.
  const failoverBusy = headRoleKey !== null && roleFailoverBusy[headRoleKey] === true;
  const triggerHeadFailover = useCallback(
    async (candidateCli?: CliId, selection?: ModelSelection, allowHighCost?: boolean) => {
      if (headRoleKey === null) return;
      await triggerRoleFailover(headRoleKey, candidateCli, selection, allowHighCost);
    },
    [headRoleKey, triggerRoleFailover],
  );
  const returnOriginalHead = useCallback(
    async (force?: boolean) => {
      if (headRoleKey === null) return;
      await returnOriginalRole(headRoleKey, force);
    },
    [headRoleKey, returnOriginalRole],
  );

  const roleProposals = useMemo(() => (projectId === null ? [] : (proposalsByProject[projectId] ?? [])), [proposalsByProject, projectId]);

  const restructureState = projectId === null ? null : (restructureByProject[projectId] ?? null);

  const decideRoleProposal = useCallback(
    async (proposalId: string, decision: 'accept' | 'reject', overrideRole?: RoleDraft, options?: ProposalDecisionOptions): Promise<ProposalDecisionResult> => {
      const current = projectRef.current;
      if (current === null) return { ok: false, project: null, proposals: [], error: '프로젝트가 없습니다.' };
      const result = await decideProposal(ipc, current, roleProposals, proposalId, decision, overrideRole, options);
      setProposalsByProject((prev) => ({ ...prev, [current.id]: afterDecision(prev[current.id] ?? [], result) }));
      return result;
    },
    [ipc, roleProposals],
  );

  const applyRestructure = useCallback(
    async (request: Omit<import('../../../contracts/ipc-channels').IpcInvokeMap['project:restructure-apply']['request'], 'projectId'>): Promise<RestructureApplyResult> => {
      const current = projectRef.current;
      if (current === null) return { ok: false, state: null, project: null, error: '프로젝트가 없습니다.' };
      const result = await applyRestructureRequest(ipc, { ...request, projectId: current.id });
      if (result.state !== null) setRestructureByProject((prev) => ({ ...prev, [current.id]: result.state as RestructureStatePayload }));
      return result;
    },
    [ipc],
  );

  const roleOf = useCallback((key: string) => sessions.find((s) => s.key === key) ?? null, [sessions]);

  const decideGate = useCallback(
    (gateId: string, choice: GateChoice) => {
      ipc?.send('gate:decide', { gateId, choice });
      setGates((prev) => prev.filter((g) => g.gateId !== gateId));
    },
    [ipc],
  );

  const decideSwitch = useCallback(
    (switchId: string, approve: boolean) => {
      ipc?.send('model:switch-decide', { switchId, approve });
      setSwitches((prev) => prev.map((s) => (s.switchId === switchId ? { ...s, status: approve ? 'restarting' : 'rejected' } : s)));
    },
    [ipc],
  );

  const setEstop = useCallback(
    (active: boolean) => {
      if (ipc) ipc.send('chain:estop', { active });
      else setEstopState(active);
    },
    [ipc],
  );

  /** allowHighCost는 사용자가 G-19 동의를 직접 체크했을 때만 true로 넘긴다(기본 false — 렌더러가 스스로 동의하지 않음). */
  const startSession = useCallback(
    async (key: string, allowHighCost = false) => {
      if (ipc === null || project === null) return;
      const s = roleOf(key);
      if (!s) return;
      const scoped = scope(project.id, key);
      if (starting.current.has(scoped)) return;
      starting.current.add(scoped);
      setStartFailures((prev) => {
        if (!(scoped in prev)) return prev;
        const next = { ...prev };
        delete next[scoped];
        return next;
      });
      try {
        const r = await ipc.invoke('chat:open', {
          projectId: project.id,
          roleKey: key,
          cli: s.role.cli,
          role: s.role.rank,
          selection: { model: s.role.model, effort: s.role.effort },
          resumeMode: 'auto',
          start: true,
          allowHighCost,
        });
        if (r.error || r.sessionId === null) throw new Error(r.error ?? '세션 ID를 받지 못했습니다');
        // 전송된 킥오프까지 담긴 실시간 묶음은 시작 전 기록 응답을 반영한 다음 적용한다.
        setChats((prev) => ({ ...prev, [scoped]: chatViewFromTranscript(r.items, r.hasMore, r.state ?? 'STARTING') }));
        setSurfaces((prev) => ({ ...prev, [scoped]: 'chat' }));
        starting.current.delete(scoped);
        bindSession(scoped, r.sessionId);
      } catch (e) {
        const message = errorText(e);
        // 초기 셋업 팝업처럼 배경 알림이 가려진 화면도 실패를 알 수 있게 세션별로 남긴다.
        setStartFailures((prev) => ({ ...prev, [scoped]: message }));
        setNotice(`세션 시작 실패: ${message}`);
      } finally {
        starting.current.delete(scoped);
        const boundId = [...sidToKey.current].find(([, slot]) => slot === scoped)?.[0];
        if (boundId && pendingEvents.current.has(boundId)) bindSession(scoped, boundId);
      }
    },
    [ipc, project, roleOf, bindSession],
  );

  const enqueueLocalMessage = useCallback(
    (scoped: string, text: string, attachments: readonly StagedAttachment[], prepend: boolean, messageId?: string) => {
      const entry: QueuedMessage = {
        id: messageId ?? `q-${Date.now().toString(36)}-${(queueSeqRef.current += 1)}`,
        text,
        attachments,
        createdAt: new Date().toISOString(),
      };
      const current = queuedMessagesRef.current[scoped] ?? [];
      queuedMessagesRef.current = {
        ...queuedMessagesRef.current,
        [scoped]: prepend ? [entry, ...current] : [...current, entry],
      };
      setQueuedMessages((prev) => {
        const list = prev[scoped] ?? [];
        return { ...prev, [scoped]: prepend ? [entry, ...list] : [...list, entry] };
      });
      return entry.id;
    },
    [],
  );

  const armForcedDeferredTimer = useCallback(
    (scoped: string, messageId: string) => {
      clearForcedDeferredTimer(scoped);
      const timer = window.setTimeout(() => {
        forcedDeferredTimersRef.current.delete(scoped);
        if (expireDeferredForcedQueue({
          scoped,
          messageId,
          forcedQueue: forcedQueueRef.current,
          inFlightQueue: inFlightQueuedRef.current,
        })) {
          setNotice(FORCED_QUEUE_TIMEOUT_NOTICE);
        }
      }, FORCED_QUEUE_DEFERRED_TIMEOUT_MS);
      forcedDeferredTimersRef.current.set(scoped, timer);
    },
    [clearForcedDeferredTimer],
  );

  const enqueueRetirementMessage = useCallback(
    (key: string, text: string, id: string) => {
      if (project === null) return;
      enqueueLocalMessage(scope(project.id, key), text, [], false, id);
    },
    [project, enqueueLocalMessage],
  );

  const setRetirementLock = useCallback((projectId: string, key: string, locked: boolean) => {
    const scoped = scope(projectId, key);
    if (locked) retirementLocks.current.add(scoped);
    else retirementLocks.current.delete(scoped);
    setRetirementLockTick((n) => n + 1);
  }, []);

  const sendChat = useCallback(
    (key: string, text: string, attachments: readonly StagedAttachment[] = []): boolean => {
      if (project === null) return false;
      if (retirementLocks.current.has(scope(project.id, key))) {
        setNotice('해체 절차가 끝날 때까지 이 부서에서는 메시지를 보낼 수 없습니다.');
        return false;
      }
      const parts = buildInputParts(text, attachments);
      if (parts.length === 0) return false;
      const scoped = scope(project.id, key);
      const view = chatsRef.current[scoped];
      if (ipc === null) {
        const summary = demoInputSummary(text, attachments);
        applyEvents(scoped, demoTurnEvents(view?.lastSeq ?? 0, summary));
        return true;
      }
      const sessionId = bound[scoped];
      if (view?.exited || view?.state === 'EXITED') {
        setNotice(REJECT_TEXT.exited);
        return false;
      }
      if (!sessionId) {
        const s = roleOf(key);
        if (!s) return false;
        if (isHighCostSelection(s.role.cli, s.role.model, s.role.effort)) {
          setNotice('G-19 초고비용 모델입니다. 상단 배너에서 동의 체크 후 세션을 시작해 주세요.');
          return false;
        }
        enqueueLocalMessage(scoped, text, attachments, false);
        setNotice(`${s.role.dept} 세션을 자동으로 시작한 뒤 메시지를 전송합니다.`);
        void startSession(key, false);
        return true;
      }
      if (view && view.state !== null && view.state !== 'IDLE_PROMPT') {
        // P0-0 · P1-6: 사고 중(BUSY)·시작 중·승인 대기 중에는 예약 큐에 담아 턴 종료 직후 자동 전송한다.
        enqueueLocalMessage(scoped, text, attachments, false);
        return true;
      }
      ipc
        .invoke('chat:send', { sessionId, parts })
        .then((r) => {
          if (!r.accepted) {
            if (r.reason === 'busy' || r.reason === 'not-started' || r.reason === 'awaiting-approval') {
              enqueueLocalMessage(scoped, text, attachments, false);
              return;
            }
            setNotice(`전송 거부: ${chatRejectionMessage(r, REJECT_TEXT[r.reason])}`);
          }
          // 바로 보내졌거나 거부됐으면 대기열에 남지 않으므로 선택 보류 통과 표시를 지운다(TASK-076).
          consumeHoldBypass(text);
        })
        .catch((e: unknown) => {
          consumeHoldBypass(text);
          setNotice(`전송 실패: ${errorText(e)}`);
        });
      return true;
    },
    [ipc, project, bound, applyEvents, roleOf, enqueueLocalMessage, startSession],
  );

  /**
   * TASK-287(REQ-2 · Q-291:1 · C-02 3.3.0): 사용자가 입력창에서 직접 제출한 `@부서명 본문`을 Head를 거치지 않고
   * 해당 부서 세션으로 바로 보낸다(`chat:send-mention`). AI 출력 텍스트에서는 절대 호출하지 않는다.
   */
  const sendMention = useCallback(
    async (targetRoleKey: string, text: string): Promise<MentionSendResult> => {
      if (project === null) return { ok: false, verdict: 'refused', queued: false, targetDept: null, reason: '프로젝트가 열려 있지 않습니다.' };
      const body = text.trim();
      if (body.length === 0) return { ok: false, verdict: 'refused', queued: false, targetDept: null, reason: '보낼 내용이 비어 있습니다.' };
      const target = roleOf(targetRoleKey);
      if (target === null) return { ok: false, verdict: 'refused', queued: false, targetDept: null, reason: '대상 부서를 찾을 수 없습니다.' };
      if (retirementLocks.current.has(scope(project.id, targetRoleKey))) {
        const reason = '해체 절차가 끝날 때까지 이 부서에서는 메시지를 보낼 수 없습니다.';
        setNotice(reason);
        return { ok: false, verdict: 'refused', queued: false, targetDept: target.role.dept, reason };
      }
      if (ipc === null) {
        // 데모 모드: 합성 턴으로 표시만 한다.
        const scoped = scope(project.id, targetRoleKey);
        const view = chatsRef.current[scoped];
        applyEvents(scoped, demoTurnEvents(view?.lastSeq ?? 0, demoInputSummary(body, [])));
        return { ok: true, verdict: 'delivered', queued: false, targetDept: target.role.dept, reason: null };
      }
      try {
        const r = await ipc.invoke('chat:send-mention', { projectId: project.id, targetRoleKey, text: body });
        if (!r.ok) setNotice(`부서 멘션 전달 거부: ${r.reason ?? '사유 미상'}`);
        return { ok: r.ok, verdict: r.verdict, queued: r.queued, targetDept: r.targetDept, reason: r.reason };
      } catch (e: unknown) {
        const reason = errorText(e);
        setNotice(`부서 멘션 전달 실패: ${reason}`);
        return { ok: false, verdict: 'refused', queued: false, targetDept: target.role.dept, reason };
      }
    },
    [ipc, project, applyEvents, roleOf, setNotice],
  );

  const steerChat = useCallback(
    (key: string, text: string, attachments: readonly StagedAttachment[] = []): boolean => {
      if (project === null) return false;
      if (retirementLocks.current.has(scope(project.id, key))) {
        setNotice('해체 절차가 끝날 때까지 이 부서에서는 메시지를 보낼 수 없습니다.');
        return false;
      }
      const parts = buildInputParts(text, attachments);
      if (parts.length === 0) return false;
      const scoped = scope(project.id, key);
      if (ipc === null) {
        const view = chatsRef.current[scoped];
        const summary = demoInputSummary(text, attachments);
        applyEvents(scoped, demoTurnEvents(view?.lastSeq ?? 0, summary));
        return true;
      }
      const sessionId = bound[scoped];
      if (!sessionId) return sendChat(key, text, attachments);
      const view = chatsRef.current[scoped];
      if (view?.exited || view?.state === 'EXITED' || view?.state === 'IDLE_PROMPT') return sendChat(key, text, attachments);
      // TASK-345(REQ-1): 바로 끼어들기를 강제 전송 파이프라인에 완전 통합한다.
      // 최우선 예약으로 추가한 직후 forcedQueueRef + inFlightQueuedRef(interrupting)에 등록하고 chat:interrupt 결과를 기다린다.
      registerHoldBypass(text);
      const messageId = enqueueLocalMessage(scoped, text, attachments, true);
      const entry = queuedMessagesRef.current[scoped]?.find((item) => item.id === messageId)
        ?? { id: messageId, text, attachments, createdAt: new Date().toISOString() };
      const existing = inFlightQueuedRef.current.get(scoped);
      if (drainingQueueRef.current.has(scoped) || existing?.phase === 'sending') return true;
      clearForcedDeferredTimer(scoped);
      forcedQueueRef.current.set(scoped, { id: messageId, sessionId });
      inFlightQueuedRef.current.set(scoped, { id: messageId, sessionId, message: entry, phase: 'interrupting' });
      void dispatchSteerInterrupt({
        sessionId,
        interrupt: (id) => ipc.invoke('chat:interrupt', { sessionId: id }),
        isStillTarget: () =>
          !sentQueuedIdsRef.current.has(messageId) &&
          forcedQueueRef.current.get(scoped)?.id === messageId &&
          inFlightQueuedRef.current.get(scoped)?.id === messageId,
        onDeferred: () => {
          queueRetryRef.current.delete(scoped);
          queuePausedNoticedRef.current.delete(scoped);
          inFlightQueuedRef.current.set(scoped, { id: messageId, sessionId, message: entry, phase: 'deferred' });
          armForcedDeferredTimer(scoped, messageId);
          setQueueRetryTick((n) => n + 1);
        },
        onFallback: () => {
          clearForcedDeferredTimer(scoped);
          if (forcedQueueRef.current.get(scoped)?.id === messageId) forcedQueueRef.current.delete(scoped);
          if (inFlightQueuedRef.current.get(scoped)?.id === messageId) inFlightQueuedRef.current.delete(scoped);
          setQueueRetryTick((n) => n + 1);
        },
        notify: setNotice,
      });
      return true;
    },
    [ipc, project, bound, applyEvents, sendChat, enqueueLocalMessage, clearForcedDeferredTimer, armForcedDeferredTimer],
  );

  const cancelQueued = useCallback(
    (key: string, messageId: string) => {
      if (project === null) return;
      const scoped = scope(project.id, key);
      if (forcedQueueRef.current.get(scoped)?.id === messageId || inFlightQueuedRef.current.get(scoped)?.id === messageId) {
        clearForcedDeferredTimer(scoped);
      }
      if (forcedQueueRef.current.get(scoped)?.id === messageId) forcedQueueRef.current.delete(scoped);
      if (inFlightQueuedRef.current.get(scoped)?.id === messageId) inFlightQueuedRef.current.delete(scoped);
      queuedMessagesRef.current = {
        ...queuedMessagesRef.current,
        [scoped]: (queuedMessagesRef.current[scoped] ?? []).filter((m) => m.id !== messageId),
      };
      setQueuedMessages((prev) => {
        const list = prev[scoped];
        if (!list) return prev;
        return { ...prev, [scoped]: list.filter((m) => m.id !== messageId) };
      });
      // TASK-252(REQ-1.4): 강제 전송 대기 안내는 취소 시에도 지운다. 다른 안내는 유지.
      setNotice((current) => noticeAfterForcedQueueSettled(current));
    },
    [project, clearForcedDeferredTimer],
  );

  const reorderQueued = useCallback(
    (key: string, fromIndex: number, toIndex: number) => {
      if (project === null) return;
      const scoped = scope(project.id, key);
      setQueuedMessages((prev) => {
        const list = prev[scoped];
        if (!list) return prev;
        return { ...prev, [scoped]: moveQueuedMessage(list, fromIndex, toIndex) };
      });
    },
    [project],
  );

  const setEditingQueued = useCallback(
    (key: string, messageId: string | null) => {
      if (project === null) return;
      const scoped = scope(project.id, key);
      setEditingQueuedState((prev) => ({ ...prev, [scoped]: messageId }));
    },
    [project],
  );

  const editQueuedText = useCallback(
    (key: string, messageId: string, text: string): boolean => {
      if (project === null) return false;
      const scoped = scope(project.id, key);
      const list = queuedMessagesRef.current[scoped] ?? [];
      const old = list.find((item) => item.id === messageId);
      if (!old) return false;
      if (validateQueuedEditText(text, old.attachments) === null) return false;
      const next = editQueuedMessageText(list, messageId, text);
      const edited = next.find((item) => item.id === messageId);
      if (!edited) return false;
      migrateQueuedHoldBypass(old.text, next.find((item) => item.id === messageId)?.text ?? '');
      setQueuedMessages((prev) => ({ ...prev, [scoped]: next }));
      setEditingQueuedState((prev) => ({ ...prev, [scoped]: null }));
      return true;
    },
    [project],
  );

  // TASK-251(DEC-419 · DEC-420): 낙관적 칩 제거·전송 중 추적·실패 복구·중복 차단 도우미.
  const dropQueuedChip = useCallback((scoped: string, id: string) => {
    queuedMessagesRef.current = {
      ...queuedMessagesRef.current,
      [scoped]: (queuedMessagesRef.current[scoped] ?? []).filter((item) => item.id !== id),
    };
    setQueuedMessages(prev => ({ ...prev, [scoped]: (prev[scoped] ?? []).filter((item) => item.id !== id) }));
  }, []);

  const restoreQueuedChip = useCallback((scoped: string, message: QueuedMessage) => {
    const inflight = inFlightQueuedRef.current.get(scoped);
    if (inflight?.id === message.id || forcedQueueRef.current.get(scoped)?.id === message.id) {
      clearForcedDeferredTimer(scoped);
    }
    if (inflight?.id === message.id) inFlightQueuedRef.current.delete(scoped);
    if (forcedQueueRef.current.get(scoped)?.id === message.id) forcedQueueRef.current.delete(scoped);
    // 이미 user.message로 도착 확인된 메시지는 되살리지 않는다.
    if (sentQueuedIdsRef.current.has(message.id)) return;
    queuedMessagesRef.current = {
      ...queuedMessagesRef.current,
      [scoped]: prependQueuedIfAbsent(queuedMessagesRef.current[scoped] ?? [], message),
    };
    setQueuedMessages(prev => ({ ...prev, [scoped]: prependQueuedIfAbsent(prev[scoped] ?? [], message) }));
  }, [clearForcedDeferredTimer]);

  const settleQueuedSent = useCallback((scoped: string, message: QueuedMessage) => {
    const inflight = inFlightQueuedRef.current.get(scoped);
    if (inflight?.id === message.id || forcedQueueRef.current.get(scoped)?.id === message.id) {
      clearForcedDeferredTimer(scoped);
    }
    if (inflight?.id === message.id) inFlightQueuedRef.current.delete(scoped);
    if (forcedQueueRef.current.get(scoped)?.id === message.id) forcedQueueRef.current.delete(scoped);
    rememberSentQueuedId(sentQueuedIdsRef.current, message.id);
    queuedMessagesRef.current = {
      ...queuedMessagesRef.current,
      [scoped]: (queuedMessagesRef.current[scoped] ?? []).filter((item) => item.id !== message.id),
    };
    setQueuedMessages(prev => ({ ...prev, [scoped]: (prev[scoped] ?? []).filter((item) => item.id !== message.id) }));
    consumeHoldBypass(message.text);
    // TASK-251(REQ-1.4): 전송 수락 시 잔류 강제 전송 대기 안내를 지운다.
    setNotice((current) => noticeAfterForcedQueueSettled(current));
  }, [clearForcedDeferredTimer]);

  const removeSentQueued = useCallback((scoped: string, message: QueuedMessage) => {
    // 응답과 다음 렌더 사이에 같은 칩을 다시 눌러도 이미 수락된 메시지를 재전송하지 않는다.
    settleQueuedSent(scoped, message);
  }, [settleQueuedSent]);

  const sendQueuedNow = useCallback(
    (key: string, messageId: string): boolean => {
      if (project === null) return false;
      const scoped = scope(project.id, key);
      const message = queuedMessagesRef.current[scoped]?.find((item) => item.id === messageId);
      if (!message) return false;
      // TASK-251(REQ-1.2) · TASK-345(REQ-2): 전송 완료 또는 실제 sending 중인 동일 messageId만 중복 차단하고, deferred 대기 중 클릭은 대상 교체·재중단을 허용한다.
      const existingInFlight = inFlightQueuedRef.current.get(scoped);
      const sameSending = inFlightQueuedRef.current.get(scoped)?.id === messageId && existingInFlight?.phase === 'sending';
      const verdict = decideForcedQueueStart({
        messageId,
        alreadySent: sentQueuedIdsRef.current.has(messageId) || sameSending,
        draining: drainingQueueRef.current.has(scoped),
        inFlight: existingInFlight,
        hasForced: forcedQueueRef.current.has(scoped),
      });
      if (verdict === 'skip-duplicate') return false;
      if (retirementLocks.current.has(scoped)) {
        setNotice('해체 절차가 끝날 때까지 이 부서에서는 메시지를 보낼 수 없습니다.');
        return false;
      }
      if (verdict === 'busy-sending') {
        setNotice('이 세션에서 예약 메시지 한 건을 이미 보내고 있습니다.');
        return false;
      }
      const parts = buildInputParts(message.text, message.attachments);
      if (parts.length === 0) {
        setNotice(REJECT_TEXT['empty-input']);
        return false;
      }
      if (verdict === 'replace-deferred') {
        clearForcedDeferredTimer(scoped);
        forcedQueueRef.current.delete(scoped);
        inFlightQueuedRef.current.delete(scoped);
      }
      if (ipc === null) {
        if (!sendChat(key, message.text, message.attachments)) return false;
        removeSentQueued(scoped, message);
        return true;
      }
      const view = chatsRef.current[scoped];
      const sessionId = bound[scoped];
      const state = view?.exited ? 'EXITED' : view?.state ?? null;
      const awaitingApproval = (view?.openApprovals.length ?? 0) > 0;
      const precheck = queuedForcePrecheck({ sessionId, state, awaitingApproval });
      const resetRetry = () => {
        queueRetryRef.current.delete(scoped);
        queuePausedNoticedRef.current.delete(scoped);
      };
      drainingQueueRef.current.add(scoped);
      if (precheck === 'send-now' && sessionId) {
        // TASK-251(REQ-1.1): chat:send 호출 직전에 칩을 낙관적으로 제거하고 전송 중으로 기록한다(실패 시에만 복구).
        inFlightQueuedRef.current.set(scoped, { id: messageId, sessionId, message, phase: 'sending' });
        dropQueuedChip(scoped, messageId);
      } else if (precheck === 'interrupt' && sessionId) {
        inFlightQueuedRef.current.set(scoped, { id: messageId, sessionId, message, phase: 'interrupting' });
      }
      void dispatchQueuedNow({
        sessionId,
        state,
        awaitingApproval,
        send: async id => {
          try {
            const result = await ipc.invoke('chat:send', { sessionId: id, parts });
            if (!result.accepted) restoreQueuedChip(scoped, message);
            return result;
          } catch (e) {
            restoreQueuedChip(scoped, message);
            throw e;
          }
        },
        interrupt: id => ipc.invoke('chat:interrupt', { sessionId: id }),
        onSent: () => {
          resetRetry();
          settleQueuedSent(scoped, message);
        },
        onDeferred: () => {
          if (!sessionId || sentQueuedIdsRef.current.has(messageId)) return;
          resetRetry();
          forcedQueueRef.current.set(scoped, { id: messageId, sessionId });
          inFlightQueuedRef.current.set(scoped, { id: messageId, sessionId, message, phase: 'deferred' });
          armForcedDeferredTimer(scoped, messageId);
          const curList = queuedMessagesRef.current[scoped] ?? [];
          const picked = curList.find(item => item.id === messageId);
          if (picked) {
            queuedMessagesRef.current = { ...queuedMessagesRef.current, [scoped]: [picked, ...curList.filter(item => item.id !== messageId)] };
          }
          setQueuedMessages(prev => {
            const list = prev[scoped] ?? [];
            const selected = list.find(item => item.id === messageId);
            return selected ? { ...prev, [scoped]: [selected, ...list.filter(item => item.id !== messageId)] } : prev;
          });
        },
        notify: setNotice,
      }).finally(() => {
        drainingQueueRef.current.delete(scoped);
        const inflight = inFlightQueuedRef.current.get(scoped);
        if (inflight?.id === messageId && inflight.phase === 'interrupting') {
          // 중단 거절·전송 불가 안내 등으로 끝났으면 추적만 지운다(칩은 유지).
          inFlightQueuedRef.current.delete(scoped);
        }
        if (forcedQueueRef.current.has(scoped)) setQueueRetryTick(n => n + 1);
      });
      return true;
    },
    [ipc, project, bound, sendChat, removeSentQueued, dropQueuedChip, restoreQueuedChip, settleQueuedSent, clearForcedDeferredTimer, armForcedDeferredTimer],
  );

  const stageImage = useCallback(
    async (input: StageImageInput): Promise<{ readonly ok: boolean; readonly path: string | null; readonly error: string | null }> => {
      if (ipc === null) {
        return { ok: true, path: `demo-attachment-${Date.now()}.png`, error: null };
      }
      try {
        return await ipc.invoke('chat:stage-image', input);
      } catch (e) {
        return { ok: false, path: null, error: errorText(e) };
      }
    },
    [ipc],
  );

  const undoLastTurn = useCallback(
    async (key: string, revertFiles: boolean, targetTurnId?: string): Promise<UndoResult> => {
      if (project === null) return { ok: false, restoredText: null, revertedFiles: [], error: '프로젝트가 없습니다.' };
      const scoped = scope(project.id, key);
      if (ipc === null) {
        const view = chatsRef.current[scoped];
        if (!view) return { ok: false, restoredText: null, revertedFiles: [], error: '되돌릴 대화가 없습니다.' };
        let cut = -1;
        for (let i = view.items.length - 1; i >= 0; i -= 1) {
          const it = view.items[i];
          if (it?.kind === 'user' && it.origin === 'user') {
            cut = i;
            break;
          }
        }
        if (cut < 0) return { ok: false, restoredText: null, revertedFiles: [], error: '되돌릴 직전 사용자 턴이 없습니다.' };
        const restored = (view.items[cut] as Extract<ChatView['items'][number], { kind: 'user' }>).text;
        setChats((prev) => ({ ...prev, [scoped]: { ...view, items: view.items.slice(0, cut) } }));
        setNotice('직전 턴을 되돌렸습니다(데모).');
        return { ok: true, restoredText: restored, revertedFiles: [], error: null };
      }
      try {
        const r = await ipc.invoke('chat:undo', { projectId: project.id, roleKey: key, revertFiles, ...(targetTurnId ? { targetTurnId } : {}) });
        if (!r.ok) {
          setNotice(`되돌리기 실패: ${r.error ?? '사유 미상'}`);
          return { ok: false, restoredText: null, revertedFiles: [], error: r.error ?? '되돌리기 실패' };
        }
        setChats((prev) => {
          const cur = prev[scoped];
          const nextView = chatViewFromTranscript(r.items, r.hasMore, cur?.state ?? 'IDLE_PROMPT');
          return {
            ...prev,
            [scoped]: {
              ...nextView,
              lastSeq: cur?.lastSeq ?? 0,
              model: cur?.model ?? null,
              effort: cur?.effort ?? null,
              permissionMode: cur?.permissionMode ?? null,
            },
          };
        });
        const fileNote = r.revertedFiles.length > 0 ? ` (수정 파일 ${r.revertedFiles.length}개 원복)` : '';
        setNotice(`직전 턴을 되돌렸습니다${fileNote}. 작성창에서 수정 후 다시 보낼 수 있습니다.`);
        return { ok: true, restoredText: r.restoredText, revertedFiles: r.revertedFiles, error: null };
      } catch (e) {
        const err = errorText(e);
        setNotice(`되돌리기 실패: ${err}`);
        return { ok: false, restoredText: null, revertedFiles: [], error: err };
      }
    },
    [ipc, project],
  );

  // 예약된 메시지 자동 전송: 세션이 IDLE_PROMPT로 돌아오면 대기열 맨 앞 1건을 즉시 전송한다.
  // TASK-152(DEC-230): 네트워크가 끊겼거나(오프라인) 직전 오류가 auth/network/quota이면 보내지 않고, 거부 응답(not-started·busy·awaiting-approval)은
  // 지수 백오프(3s→6s→12s)로 다시 시도하며 연속 3회 실패하면 자동 송신을 멈춘다(메시지는 대기열에 보존, 안내 1회). 0ms 재삽입 무한 연타 금지.
  useEffect(() => {
    if (ipc === null || project === null) return;
    let nextWakeMs: number | null = null;
    // TASK-239(DEC-381): Head도 슬롯이 하나라 예약 자동 전송 보류가 화면과 같은 대화 상태 하나를 쓴다(TASK-227의 두 뷰 합산은 필요 없다).
    const answerChats = chats;
    for (const s of sessions) {
      const scoped = scope(project.id, s.key);
      const queuedList = queuedMessages[scoped];
      const forcedEarly = forcedQueueRef.current.get(scoped);
      if (!queuedList || queuedList.length === 0) {
        // TASK-251: 낙관적으로 뺀 칩이 전송 중(inFlight)이면 추적을 유지한다(전송 결과가 정리).
        if (inFlightQueuedRef.current.get(scoped)?.phase !== 'sending') {
          clearForcedDeferredTimer(scoped);
          forcedQueueRef.current.delete(scoped);
          if (inFlightQueuedRef.current.get(scoped)?.phase === 'deferred') inFlightQueuedRef.current.delete(scoped);
        } else if (forcedEarly === undefined) {
          forcedQueueRef.current.delete(scoped);
        }
        continue;
      }
      const editingId = editingQueued[scoped];
      const prunedEditingId = pruneEditingQueued(editingId ?? null, queuedList);
      const list = prunedEditingId ? queuedList.filter((item) => item.id !== prunedEditingId) : queuedList;
      const sessionId = bound[scoped];
      const view = answerChats[scoped];
      const forced = forcedQueueRef.current.get(scoped);
      if (forced !== undefined) {
        const inflight = inFlightQueuedRef.current.get(scoped);
        const selected = inflight?.id === forced.id && inflight.phase === 'deferred' ? inflight.message : queuedList.find(item => item.id === forced.id);
        if (sentQueuedIdsRef.current.has(forced.id)) {
          clearForcedDeferredTimer(scoped);
          forcedQueueRef.current.delete(scoped);
          if (inflight?.id === forced.id) inFlightQueuedRef.current.delete(scoped);
          continue;
        }
        if (!selected || view?.exited || view?.state === 'EXITED' || sessionId !== forced.sessionId || retirementLocks.current.has(scoped)) {
          clearForcedDeferredTimer(scoped);
          forcedQueueRef.current.delete(scoped);
          if (inflight?.id === forced.id) inFlightQueuedRef.current.delete(scoped);
          if (selected && !queuedList.some(item => item.id === selected.id) && !sentQueuedIdsRef.current.has(selected.id)) restoreQueuedChip(scoped, selected);
          if (selected) setNotice('세션이 변경되거나 종료되어 지금 보낼 수 없습니다. 예약 메시지는 유지됩니다.');
          continue;
        }
        if (inflight?.id === forced.id && inflight.phase === 'interrupting') continue;
        if (view?.state !== 'IDLE_PROMPT' || view.openApprovals.length > 0 || drainingQueueRef.current.has(scoped)
            || prunedEditingId === forced.id) continue;
        const parts = buildInputParts(selected.text, selected.attachments);
        clearForcedDeferredTimer(scoped);
        forcedQueueRef.current.delete(scoped);
        if (parts.length === 0) {
          if (inflight?.id === forced.id) inFlightQueuedRef.current.delete(scoped);
          setNotice(REJECT_TEXT['empty-input']);
          continue;
        }
        drainingQueueRef.current.add(scoped);
        // TASK-251(REQ-1.1): chat:send 호출 직전에 칩을 즉시 제거하고 전송 중으로 기록한다(실패 시에만 복구).
        inFlightQueuedRef.current.set(scoped, { id: selected.id, sessionId, message: selected, phase: 'sending' });
        dropQueuedChip(scoped, selected.id);
        void dispatchQueuedNow({
          sessionId, state: 'IDLE_PROMPT', awaitingApproval: false,
          send: async id => {
            try {
              const result = await ipc.invoke('chat:send', { sessionId: id, parts });
              if (!result.accepted) restoreQueuedChip(scoped, selected);
              return result;
            } catch (e) {
              restoreQueuedChip(scoped, selected);
              throw e;
            }
          },
          interrupt: id => ipc.invoke('chat:interrupt', { sessionId: id }),
          onSent: () => settleQueuedSent(scoped, selected),
          onDeferred: () => undefined,
          notify: setNotice,
        }).finally(() => { drainingQueueRef.current.delete(scoped); });
        continue;
      }
      if (list.length === 0) continue;
      if (!sessionId || view?.state !== 'IDLE_PROMPT' || view.exited) continue;
      if (drainingQueueRef.current.has(scoped) || inFlightQueuedRef.current.has(scoped)) continue;
      // TASK-255(DEC-418): 정책성 보류 4종 — E-STOP·해체 잠금·권한대행 확인 대기·열린 민감 게이트. 칩은 그대로 두고, 해소되면 이 효과가 다시 돌아 재개한다.
      // 사용자가 칩에서 직접 누르는 강제 전송(위 forced 분기)은 이 자동 보류와 별개다.
      if (queueAutoSendHold({
        estop,
        retiring: retirementLocks.current.has(scoped),
        takeoverPending: roleFailovers[s.key]?.status === 'takeover-pending',
        sensitiveGateOpen: hasOpenSensitiveGate(gates, sessionId),
      }) !== null) continue;
      const gate = queueSendGate({ online: isOnline, retry: queueRetryRef.current.get(scoped), now: Date.now(), lastErrorCode: latestErrorCode(view) });
      if (gate.action === 'wait') {
        if (gate.retryAfterMs !== null) nextWakeMs = Math.min(nextWakeMs ?? gate.retryAfterMs, gate.retryAfterMs);
        continue;
      }
      if (gate.action === 'pause') {
        if (!queuePausedNoticedRef.current.has(scoped)) {
          queuePausedNoticedRef.current.add(scoped);
          setNotice(QUEUE_PAUSED_NOTICE);
        }
        continue;
      }
      // 답하지 않은 선택 카드가 있으면 예약 문구가 먼저 나가지 않게 대기열을 그대로 둔다(TASK-076, DEC-88).
      // 선택이 끝나면 이 효과가 다시 돌아 맨 앞 1건부터 보낸다. 강제 송신(sendQueuedNow)·바로 끼어들기는 이 보류와 무관하다.
      // 단 사용자가 선택 카드로 보낸 답이 바쁜 세션 때문에 대기열 뒤에 쌓였다면 그 답은 보류를 통과시켜 교착을 막는다.
      const index = nextAutoSendIndex(view, list);
      if (index < 0) continue;
      const head = list[index];
      if (!head) continue;
      // TASK-251(REQ-1.2): 이미 전송 완료·전송 중인 칩은 자동 전송에서도 다시 보내지 않는다.
      if (sentQueuedIdsRef.current.has(head.id)) {
        dropQueuedChip(scoped, head.id);
        continue;
      }
      const parts = buildInputParts(head.text, head.attachments);
      if (parts.length === 0) {
        setQueuedMessages((prev) => ({ ...prev, [scoped]: (prev[scoped] ?? []).filter((m) => m.id !== head.id) }));
        continue;
      }
      drainingQueueRef.current.add(scoped);
      inFlightQueuedRef.current.set(scoped, { id: head.id, sessionId, message: head, phase: 'sending' });
      dropQueuedChip(scoped, head.id);
      void ipc
        .invoke('chat:send', { sessionId, parts })
        .then((r) => {
          if (!r.accepted) {
            restoreQueuedChip(scoped, head);
            if (r.reason === 'busy' || r.reason === 'not-started' || r.reason === 'awaiting-approval') {
              // 실패를 기록해 백오프 시간이 지나기 전에는 다시 보내지 않는다(즉시 재삽입 도배 차단). 3회 연속이면 정지.
              queueRetryRef.current.set(scoped, recordQueueSendFailure(queueRetryRef.current.get(scoped), Date.now()));
              // 다시 대기열로 돌아가므로 보류 통과 표시는 유지한다(지우면 선택 답이 다시 보류에 걸려 교착).
              return;
            }
            setNotice(`예약 전송 거부: ${chatRejectionMessage(r, REJECT_TEXT[r.reason])}`);
            consumeHoldBypass(head.text);
            return;
          }
          queueRetryRef.current.delete(scoped);
          queuePausedNoticedRef.current.delete(scoped);
          rememberSentQueuedId(sentQueuedIdsRef.current, head.id);
          consumeHoldBypass(head.text);
          setNotice((current) => noticeAfterForcedQueueSettled(current));
        })
        .catch((e: unknown) => {
          restoreQueuedChip(scoped, head);
          consumeHoldBypass(head.text);
          setNotice(`예약 전송 실패: ${errorText(e)}`);
        })
        .finally(() => {
          const inflight = inFlightQueuedRef.current.get(scoped);
          if (inflight?.id === head.id) inFlightQueuedRef.current.delete(scoped);
          drainingQueueRef.current.delete(scoped);
        });
    }
    // 백오프 대기 중인 세션이 있으면 그 시간이 지난 뒤 이 효과를 다시 돌린다.
    // TASK-207(DEC-276 · Q-165): 창이 숨김인 동안에는 이 화면 표시용 재시도 타이머를 걸지 않는다(복귀 시 아래 효과가 한 번 돌린다).
    if (nextWakeMs === null || !pageVisible) return;
    const timer = window.setTimeout(() => setQueueRetryTick((n) => n + 1), Math.max(50, nextWakeMs));
    return () => window.clearTimeout(timer);
  }, [ipc, project, sessions, queuedMessages, editingQueued, bound, chats, isOnline, queueRetryTick, pageVisible, clearForcedDeferredTimer, removeSentQueued, dropQueuedChip, restoreQueuedChip, settleQueuedSent, estop, gates, roleFailovers, retirementLockTick]);
  useEffect(() => {
    // TASK-207: 창이 다시 보이면 멈춰 두었던 예약 재시도 타이머를 한 번에 재평가한다.
    if (pageVisible) setQueueRetryTick((n) => n + 1);
  }, [pageVisible]);

  // TASK-231(DEC-349): `■ 중단` 결과를 숨기지 않는다 — 접수되면 `중단 중…`을 보이고 턴이 끝나거나 시간 초과면 푼다.
  const [interruptingScoped, setInterruptingScoped] = useState<Readonly<Record<string, boolean>>>({});
  const interruptingRef = useRef(interruptingScoped);
  interruptingRef.current = interruptingScoped;
  const interruptTimers = useRef(new Map<string, number>());
  // 같은 틱의 연타·단축키 중복을 막는 동기 표식(렌더를 기다리지 않는다). 표시를 풀 때 함께 지운다.
  const interruptInFlight = useRef(new Set<string>());
  const settleInterrupt = useCallback((scoped: string) => {
    const timer = interruptTimers.current.get(scoped);
    if (timer !== undefined) window.clearTimeout(timer);
    interruptTimers.current.delete(scoped);
    interruptInFlight.current.delete(scoped);
    setInterruptingScoped((prev) => {
      if (!prev[scoped]) return prev;
      const { [scoped]: _done, ...rest } = prev;
      return rest;
    });
  }, []);
  useEffect(() => {
    // 턴이 끝났거나 세션이 바뀌면 `중단 중…` 표시를 푼다.
    for (const scoped of Object.keys(interruptingScoped)) {
      const view = chats[scoped];
      if (!interruptStillPending(view?.state ?? null, view?.openApprovals.length ?? 0)) settleInterrupt(scoped);
    }
  }, [chats, interruptingScoped, settleInterrupt]);
  useEffect(() => {
    const timers = interruptTimers.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const interrupt = useCallback(
    (key: string) => {
      if (project === null || ipc === null) return;
      const scoped = scope(project.id, key);
      if (interruptingRef.current[scoped] || interruptInFlight.current.has(scoped)) return;
      interruptInFlight.current.add(scoped);
      void requestInterrupt({
        sessionId: bound[scoped],
        state: chatsRef.current[scoped]?.state ?? null,
        interrupt: (sessionId) => ipc.invoke('chat:interrupt', { sessionId }),
        onPending: () => setInterruptingScoped((prev) => ({ ...prev, [scoped]: true })),
        onSettled: () => settleInterrupt(scoped),
        notify: (message) => setNotice(message),
      }).then((outcome) => {
        if (outcome === 'unavailable') interruptInFlight.current.delete(scoped);
        if (outcome !== 'pending') return;
        // 응답이 늦게 도착하는 사이 턴이 이미 끝나 표시가 풀렸다면 감시를 걸지 않는다(다음 턴에 거짓 "응답 없음"이 뜨는 것을 막는다).
        if (!interruptInFlight.current.has(scoped)) return;
        // 접수됐는데 제한 시간 안에 턴이 끝나지 않으면 응답 없음으로 안내한다(CLI가 제어 요청에 답하지 않는 경우).
        const previous = interruptTimers.current.get(scoped);
        if (previous !== undefined) window.clearTimeout(previous);
        const timer = window.setTimeout(() => {
          interruptTimers.current.delete(scoped);
          const view = chatsRef.current[scoped];
          const stalled = interruptStillPending(view?.state ?? null, view?.openApprovals.length ?? 0);
          settleInterrupt(scoped);
          if (stalled) setNotice(INTERRUPT_TEXT.stalled);
        }, INTERRUPT_STALL_MS);
        interruptTimers.current.set(scoped, timer);
      });
    },
    [ipc, project, bound, settleInterrupt],
  );
  const interrupting = useMemo(() => pick(interruptingScoped, projectId), [interruptingScoped, projectId]);

  /** 사용자가 [세션 종료]를 눌렀을 때만: CLI 세션을 끝낸다(기록은 남고 [세션 다시 시작]으로 이어 간다). */
  const closeSession = useCallback(
    async (key: string) => {
      if (project === null) return;
      const scoped = scope(project.id, key);
      const sessionId = bound[scoped];
      if (ipc === null || !sessionId) return;
      try {
        const r = await ipc.invoke('chat:close', { sessionId });
        if (r.closed) {
          clearForcedDeferredTimer(scoped);
          forcedQueueRef.current.delete(scoped);
          inFlightQueuedRef.current.delete(scoped);
          setChats((prev) => (prev[scoped] ? { ...prev, [scoped]: { ...prev[scoped], exited: true } } : prev));
        } else {
          setNotice('세션을 종료하지 못했습니다(이미 종료되었거나 응답 없음).');
        }
      } catch (e) {
        setNotice(`세션 종료 실패: ${errorText(e)}`);
      }
    },
    [ipc, project, bound, clearForcedDeferredTimer],
  );

  const newChat = useCallback(
    async (key: string) => {
      if (project === null) return;
      const scoped = scope(project.id, key);
      clearForcedDeferredTimer(scoped);
      forcedQueueRef.current.delete(scoped);
      inFlightQueuedRef.current.delete(scoped);
      if (ipc === null) {
        setChats((prev) => ({ ...prev, [scoped]: emptyChatView('IDLE_PROMPT') }));
        return;
      }
      try {
        const r = await ipc.invoke('chat:new', { projectId: project.id, roleKey: key });
        if (r.error) setNotice(`새 대화 실패: ${r.error}`);
        setChats((prev) => ({ ...prev, [scoped]: emptyChatView(r.sessionId ? 'STARTING' : null) }));
        if (r.sessionId) bindSession(scoped, r.sessionId);
      } catch (e) {
        setNotice(`새 대화 실패: ${errorText(e)}`);
      }
    },
    [ipc, project, bindSession, clearForcedDeferredTimer],
  );

  /** TASK-321(REQ-1 · DEC-319 · DEC-481): 같은 세션 수동 문맥 압축(`chat:compact`, 유휴 상태 전용). */
  const compactSession = useCallback(
    async (key: string, instructions?: string): Promise<boolean> => {
      if (project === null) return false;
      const scoped = scope(project.id, key);
      const view = chatsRef.current[scoped];
      if (view?.exited || view?.state !== 'IDLE_PROMPT') {
        setNotice('응답 또는 도구 실행이 끝난 뒤(유휴 상태)에 문맥 압축을 실행할 수 있습니다.');
        return false;
      }
      const trimmed = instructions?.trim() ?? '';
      if (ipc === null) {
        applyEvents(scoped, [
          {
            sessionId: 'demo',
            seq: (view.lastSeq ?? 0) + 1,
            at: new Date().toISOString(),
            type: 'context.compacted',
            trigger: 'manual',
            preTokens: view.usage?.contextUsed ?? null,
            postTokens: view.usage?.contextUsed ? Math.round(view.usage.contextUsed * 0.45) : null,
            ...(trimmed !== '' ? { detail: trimmed } : {}),
          },
        ]);
        return true;
      }
      const sessionId = bound[scoped];
      if (!sessionId) {
        setNotice('세션이 시작되지 않아 문맥 압축을 실행할 수 없습니다.');
        return false;
      }
      try {
        const r = await ipc.invoke('chat:compact', {
          sessionId,
          ...(trimmed !== '' ? { instructions: trimmed } : {}),
        });
        if (!r.ok) {
          setNotice(`문맥 압축 실패: ${r.error ?? '사유 미상'}`);
          return false;
        }
        return r.compacted;
      } catch (e) {
        setNotice(`문맥 압축 실패: ${errorText(e)}`);
        return false;
      }
    },
    [ipc, project, bound, applyEvents],
  );

  /** TASK-321(REQ-2 · DEC-409): Computer Use 작업 단위 1회 허가 회수(사용자 클릭 전용). */
  const revokeComputerUseGrant = useCallback(async () => {
    const targetSessionId = computerUseState.grant?.sessionId ?? computerUseState.holder?.sessionId;
    if (!targetSessionId) return;
    if (ipc === null) {
      setComputerUseState(EMPTY_COMPUTER_USE_STATE);
      return;
    }
    try {
      const r = await ipc.invoke('computer-use:grant', { sessionId: targetSessionId, action: 'revoke' });
      if (r?.state) setComputerUseState(r.state);
      if (r && !r.ok && r.error) setNotice(`화면 제어 허가 회수 실패: ${r.error}`);
    } catch (e) {
      setNotice(`화면 제어 허가 회수 실패: ${errorText(e)}`);
    }
  }, [ipc, computerUseState.grant?.sessionId, computerUseState.holder?.sessionId]);

  /** TASK-354(REQ-3 · DEC-409): Computer Use 작업 단위 1회 허가 승인(사용자 클릭 전용). */
  const grantComputerUse = useCallback(
    async (roleKey: string, taskId?: string) => {
      const current = projectRef.current;
      const sessionId = current ? bound[scope(current.id, roleKey)] : undefined;
      if (!sessionId) {
        setNotice('세션이 시작되지 않아 화면 제어 허가를 부여할 수 없습니다.');
        return;
      }
      if (ipc === null) return;
      try {
        const r = await ipc.invoke('computer-use:grant', {
          action: 'grant',
          sessionId,
          ...(taskId !== undefined ? { taskId } : {}),
        });
        if (r?.state) setComputerUseState(r.state);
        if (r && !r.ok && r.error) setNotice(`화면 제어 허가 실패: ${r.error}`);
      } catch (e) {
        setNotice(`화면 제어 허가 실패: ${errorText(e)}`);
      }
    },
    [ipc, bound],
  );

  /** TASK-337(DEC-495 · REQ-1): 프로젝트 단위 권한 모드 영속 저장 + 해당 프로젝트 전 세션 일괄 동기화. */
  const setProjectPermissionMode = useCallback(
    async (mode: ChatPermissionMode): Promise<boolean> => {
      const current = projectRef.current;
      if (current === null) return false;
      const applyLocal = (updatedProject: ProjectSummary | null) => {
        onProjectUpdated(updatedProject ?? { ...current, permissionMode: mode });
        setChats((prev) =>
          syncProjectChatsPermissionMode(
            prev,
            current.id,
            sessionsRef.current.map((s) => s.key),
            mode,
          ),
        );
      };
      if (ipc === null) {
        applyLocal(null);
        return true;
      }
      try {
        const r = await ipc.invoke('project:set-permission-mode', { projectId: current.id, mode });
        if (!r.ok) {
          setNotice(r.error ? `프로젝트 권한 모드를 바꾸지 못했습니다: ${r.error}` : '프로젝트 권한 모드를 바꾸지 못했습니다.');
          return false;
        }
        applyLocal(r.project);
        if (r.failedSessionIds.length > 0) {
          setNotice(`프로젝트 권한을 저장했지만 실행 중 세션 ${r.failedSessionIds.length}개에 즉시 반영하지 못했습니다.`);
        }
        return true;
      } catch (e) {
        setNotice(`프로젝트 권한 변경 실패: ${errorText(e)}`);
        return false;
      }
    },
    [ipc, onProjectUpdated],
  );

  const setPermissionMode = useCallback(
    (_key: string, mode: ChatPermissionMode) => {
      void setProjectPermissionMode(mode);
    },
    [setProjectPermissionMode],
  );

  const switchSurface = useCallback(
    async (key: string, to: SessionSurface) => {
      if (project === null) return;
      const scoped = scope(project.id, key);
      if (ipc === null) {
        setSurfaces((prev) => ({ ...prev, [scoped]: to }));
        return;
      }
      try {
        const r = await ipc.invoke('chat:surface-switch', { projectId: project.id, roleKey: key, to });
        if (!r.ok) {
          setNotice(SURFACE_REJECT_TEXT[r.reason ?? 'failed']);
          return;
        }
        setSurfaces((prev) => ({ ...prev, [scoped]: to }));
        if (to === 'terminal') setTerminalIds((prev) => ({ ...prev, [scoped]: r.sessionId }));
        else if (r.sessionId) bindSession(scoped, r.sessionId);
      } catch (e) {
        setNotice(`실행 면 전환 실패: ${errorText(e)}`);
      }
    },
    [ipc, project, bindSession],
  );

  const decideApproval = useCallback(
    (key: string, approvalId: string, decision: ApprovalDecision) => {
      if (project === null) return;
      const scoped = scope(project.id, key);
      if (ipc === null) {
        const view = chatsRef.current[scoped];
        const turnId = view?.items.find((i) => i.kind === 'approval' && i.approvalId === approvalId);
        applyEvents(scoped, [
          { sessionId: 'demo', seq: (view?.lastSeq ?? 0) + 1, at: new Date().toISOString(), type: 'approval.resolved', turnId: turnId && 'turnId' in turnId ? turnId.turnId : 'demo', approvalId, outcome: decision },
        ]);
        return;
      }
      const sessionId = bound[scoped];
      if (!sessionId) return;
      // G-03: 사용자 클릭에서만 호출된다(이 함수는 버튼 onClick에서만 쓴다).
      ipc.send('chat:approval-decide', { sessionId, approvalId, decision });
    },
    [ipc, project, bound, applyEvents],
  );

  const loadMore = useCallback(
    async (key: string) => {
      if (project === null || ipc === null) return;
      const scoped = scope(project.id, key);
      const view = chatsRef.current[scoped];
      if (!view?.hasMore) return;
      if (loadingHistoryRef.current.has(scoped)) return;
      loadingHistoryRef.current.add(scoped);
      setLoadingMore((prev) => ({ ...prev, [scoped]: true }));
      try {
        const r = await ipc.invoke('chat:history', { projectId: project.id, roleKey: key, beforeItemId: oldestItemId(view), limit: CHAT_STORE_LIMITS.pageItems });
        setChats((prev) => ({ ...prev, [scoped]: prependHistory(prev[scoped] ?? emptyChatView(), r.items, r.hasMore) }));
      } catch (e) {
        setNotice(`이전 대화를 읽지 못했습니다: ${errorText(e)}`);
      } finally {
        loadingHistoryRef.current.delete(scoped);
        setLoadingMore((prev) => ({ ...prev, [scoped]: false }));
      }
    },
    [ipc, project],
  );

  const loadAllHistory = useCallback(
    async (key: string) => {
      if (project === null || ipc === null) return;
      const startedProjectId = project.id;
      const scoped = scope(startedProjectId, key);
      if (loadingHistoryRef.current.has(scoped)) return;
      const view = chatsRef.current[scoped];
      if (!view?.hasMore) return;
      loadingHistoryRef.current.add(scoped);
      setLoadingMore((prev) => ({ ...prev, [scoped]: true }));
      let current = view;
      try {
        const reason = await runFullHistoryLoad({
          initialHasMore: view.hasMore,
          initialBeforeItemId: oldestItemId(view),
          isCancelled: () => projectRef.current?.id !== startedProjectId,
          fetchPage: (beforeItemId) => ipc.invoke('chat:history', {
            projectId: startedProjectId,
            roleKey: key,
            beforeItemId,
            limit: CHAT_STORE_LIMITS.pageItems,
          }),
          applyPage: (page) => {
            current = prependHistory(current, page.items, page.hasMore);
            setChats((prev) => ({ ...prev, [scoped]: prependHistory(prev[scoped] ?? emptyChatView(), page.items, page.hasMore) }));
            return oldestItemId(current);
          },
        });
        if (reason === 'page-limit') {
          setNotice('대화 기록이 너무 많아 200페이지까지만 불러왔습니다. 나머지는 [이전 대화 더 보기]로 이어 주세요.');
        }
      } catch (e) {
        setNotice(`이전 대화를 끝까지 읽지 못했습니다: ${errorText(e)}`);
      } finally {
        loadingHistoryRef.current.delete(scoped);
        setLoadingMore((prev) => ({ ...prev, [scoped]: false }));
      }
    },
    [ipc, project],
  );

  // TASK-269: setup-session:changed 푸시 구독 + Step 1 자동 시작(setupPending 프로젝트).
  const setupPending = project?.setupPending === true;
  // 프로젝트가 바뀔 때만 초기화한다(적용 직후 setupPending이 false로 바뀌어도 완료 화면은 유지).
  useEffect(() => {
    setSetupSession(null);
    setSetupTranscript([]);
    setSetupGreeting(null);
  }, [projectId]);

  useEffect(() => {
    if (ipc === null || projectId === null) return;
    return ipc.on('setup-session:changed', (next) => {
      if (next.projectId === projectId) setSetupSession(next);
    });
  }, [ipc, projectId]);

  useEffect(() => {
    if (ipc === null || projectId === null || !setupPending) return;
    let alive = true;
    void (async () => {
      try {
        const r = await ipc.invoke('setup-session:state', { projectId });
        if (!alive) return;
        if (r.state !== null) {
          setSetupSession(r.state);
          return;
        }
        const started = await ipc.invoke('setup-session:action', { projectId, action: { type: 'start' } });
        if (!alive) return;
        if (started.state !== null) setSetupSession(started.state);
        else if (!started.ok && started.reason) setNotice(started.reason);
      } catch (e) {
        if (alive) setNotice(`Set-UP 세션을 시작하지 못했습니다: ${errorText(e)}`);
      }
    })();
    return () => {
      alive = false;
    };
  }, [ipc, projectId, setupPending]);

  const runSetupAction = useCallback(
    async (action: SetupSessionActionRequest): Promise<void> => {
      if (ipc === null || projectId === null) return;
      const userText = action.type === 'answer' ? action.text : action.type === 'revise-plan' ? action.feedback : null;
      const prevQuestion = setupSession?.interview.lastQuestion ?? null;
      let sendAction: SetupSessionActionRequest = action;
      if (userText !== null) setSetupTranscript((prev) => [...prev, { role: 'user', text: userText }]);
      if (action.type === 'apply') {
        const transcript = setupTranscriptRef.current.map((t) => `${t.role === 'user' ? '사용자' : 'AI'}: ${t.text}`).join('\n');
        sendAction = { type: 'apply', transcript };
      }
      setSetupBusy(true);
      try {
        const res = await ipc.invoke('setup-session:action', { projectId, action: sendAction });
        if (res.state !== null) {
          setSetupSession(res.state);
          const q = res.state.interview.lastQuestion;
          if (userText !== null && q && q !== prevQuestion) setSetupTranscript((prev) => [...prev, { role: 'ai', text: q }]);
        }
        if (action.type === 'apply' && res.ok && res.project) {
          onProjectUpdated(res.project);
          if (res.greeting) setSetupGreeting(res.greeting);
        }
        if (!res.ok && res.reason) setNotice(res.reason);
      } catch (e) {
        setNotice(`Set-UP 요청 실패: ${errorText(e)}`);
      } finally {
        setSetupBusy(false);
      }
    },
    [ipc, projectId, setupSession, onProjectUpdated],
  );

  const dismissSetupSession = useCallback(() => {
    setSetupSession(null);
    setSetupGreeting(null);
  }, []);

  const requestModelSwitch = useCallback(
    async (key: string, to: ModelSelection): Promise<boolean | null> => {
      if (project === null) return null;
      const s = roleOf(key);
      if (!s) return null;
      if (ipc === null) {
        const high = isHighCostSelection(s.role.cli as CliId, to.model, to.effort ?? '');
        setNotice(`모델 전환 요청: ${to.model}${to.effort ? ` + ${to.effort}` : ''}(데모)`);
        return high;
      }
      const sessionId = bound[scope(project.id, key)];
      if (!sessionId) {
        setNotice('세션을 먼저 시작해 주세요.');
        return null;
      }
      try {
        const r = await ipc.invoke('model:switch-request', { sessionId, to });
        // DEC-452: 즉시 수동 전환이라 구형 G-19 수동 승인 안내는 띄우지 않는다(상세 상태는 model:switch-state 푸시).
        setNotice(`모델을 ${to.model}${to.effort ? ` + ${to.effort}` : ''}로 전환했습니다.`);
        return r.highCostUpgrade;
      } catch (e) {
        setNotice(`모델 전환 요청 실패: ${errorText(e)}`);
        return null;
      }
    },
    [ipc, project, roleOf, bound],
  );

  const dismissIssued = useCallback((taskId: string) => setIssued((prev) => prev.filter((t) => t.taskId !== taskId)), []);

  const dispatchConfirm = useCallback(
    async (input: DispatchConfirmInput): Promise<DispatchConfirmResult> => {
      if (project === null) return { ok: false, error: '프로젝트가 열려 있지 않습니다.' };
      if (ipc === null) {
        setNotice(`${input.taskId} 배정 컨펌(데모): ${input.roleKey} · ${input.selection.model}`);
        dismissIssued(input.taskId);
        return { ok: true, error: null };
      }
      try {
        const r = await ipc.invoke('task:dispatch-confirm', { projectId: project.id, taskId: input.taskId, roleKey: input.roleKey, selection: input.selection, allowHighCost: input.allowHighCost });
        if (!r.ok) {
          const reason = r.error ?? '사유 미상';
          setNotice(`자동 배정 실패: ${reason}`);
          return { ok: false, error: reason };
        }
        if (r.sessionId) bindSession(scope(project.id, input.roleKey), r.sessionId);
        dismissIssued(input.taskId);
        return { ok: true, error: null };
      } catch (e) {
        const reason = errorText(e);
        setNotice(`자동 배정 실패: ${reason}`);
        return { ok: false, error: reason };
      }
    },
    [ipc, project, bindSession, dismissIssued],
  );

  const updatePolicy = useCallback(
    async (patch: { readonly dryRun?: boolean; readonly a2OptIn?: boolean }) => {
      if (ipc === null) {
        setPolicy((prev) => (prev ? { ...prev, dryRun: patch.dryRun ?? prev.dryRun, a2: patch.a2OptIn ?? prev.a2 } : prev));
        return;
      }
      try {
        const r = await ipc.invoke('chain:policy-update', patch);
        if (!r.ok) setNotice(`정책 변경 거부: ${r.error ?? '사유 미상'}`);
        setPolicy(summarizePolicy(r.policyJson));
      } catch (e) {
        setNotice(`정책 변경 실패: ${errorText(e)}`);
      }
    },
    [ipc],
  );

  const clearNotice = useCallback(() => setNotice(null), []);

  // TASK-239(DEC-381): Head 슬롯이 하나라 사용자 답이 한 대화에만 있다(TASK-227의 Head 뷰 간 답 공유는 더 이상 필요 없다).
  const myChats = useMemo(() => pick(chats, projectId), [chats, projectId]);
  const mySessionCommands = useMemo(() => pick(sessionCommands, projectId), [sessionCommands, projectId]);
  const mySlashCommands = useMemo<Readonly<Record<string, readonly ProtocolSlashCommand[]>>>(() => {
    const out: Record<string, readonly ProtocolSlashCommand[]> = {};
    for (const s of sessions) {
      out[s.key] = myChats[s.key]?.availableCommands ?? mySessionCommands[s.key]?.commands ?? [];
    }
    return out;
  }, [sessions, myChats, mySessionCommands]);
  const myCompactSupported = useMemo<Readonly<Record<string, boolean>>>(() => {
    const out: Record<string, boolean> = {};
    for (const s of sessions) {
      out[s.key] = mySessionCommands[s.key]?.compactSupported === true;
    }
    return out;
  }, [sessions, mySessionCommands]);
  // 배정 대기열에서 순서를 기다리는 지시서는 사용자가 할 일이 없으므로 배정 컨펌 카드 목록에서 숨긴다(TASK-082).
  // 내부 상태(issued·closed)는 그대로 두고 노출값만 걸러내며, 대기열 알림 이력이 보이지 않으면 카드는 그대로 보인다.
  // 한 줄 요약(DEC-230)은 task.issued뿐 아니라 대기열(QueueItem.title)에서도 오므로, 비어 있는 카드에 합쳐 넣는다.
  const visibleIssued = useMemo(() => {
    if (issued.length === 0) return issued;
    const shown = hideQueuedTasks(issued, Object.values(myChats).flatMap((view) => view.items));
    return shown.map((task) => (task.title === undefined && taskTitles[task.taskId] !== undefined ? { ...task, title: taskTitles[task.taskId] } : task));
  }, [issued, myChats, taskTitles]);
  const mySurfaces = useMemo(() => pick(surfaces, projectId), [surfaces, projectId]);
  const myTerminalIds = useMemo(() => pick(terminalIds, projectId), [terminalIds, projectId]);
  const myLoading = useMemo(() => pick(loadingMore, projectId), [loadingMore, projectId]);
  const myQueued = useMemo(() => pick(queuedMessages, projectId), [queuedMessages, projectId]);
  const startErrors = useMemo(() => pick(startFailures, projectId), [startFailures, projectId]);
  const headSessionKey = sessions.find((session) => session.role.rank === 'Head')?.key ?? null;
  const taskLifecycleResult = useMemo(
    () => deriveTaskLifecycle({
      timelines: Object.fromEntries(sessions.map((session) => [
        session.key,
        (myChats[session.key]?.items ?? []).flatMap((item) =>
          item.kind === 'user' ? [{ origin: item.origin, text: item.text }] : []),
      ])),
      reports: taskReports,
      headReviewQueuedTaskIds: Object.keys(headReviewQueued),
      headQueueMessages: headSessionKey ? (myQueued[headSessionKey] ?? []).map((item) => item.text) : [],
      headSessionKey,
      now: lifecycleNow,
    }),
    [sessions, myChats, taskReports, headReviewQueued, myQueued, headSessionKey, lifecycleNow],
  );
  const nextLifecycleDeadline = useMemo(() => {
    const deadlines = Object.values(taskReports)
      .filter((report) => report.state === 'COMPLETE')
      .map((report) => report.observedAt + HEAD_REVIEW_WAIT_MS)
      .filter((deadline) => deadline > lifecycleNow);
    return deadlines.length > 0 ? Math.min(...deadlines) : null;
  }, [taskReports, lifecycleNow]);
  useEffect(() => {
    // TASK-207(DEC-276 · Q-165): 창이 숨김인 동안 화면 표시용 시각 갱신 타이머를 멈춘다(복귀 시 아래 효과가 한 번에 최신으로 맞춘다).
    if (nextLifecycleDeadline === null || !pageVisible) return;
    const timer = window.setTimeout(
      () => setLifecycleNow(Date.now()),
      Math.max(0, nextLifecycleDeadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [nextLifecycleDeadline, pageVisible]);
  useEffect(() => {
    // 창이 다시 보이면 화면 표시용 시각(작업 생명주기 기준)을 한 번에 최신으로 갱신한다.
    if (pageVisible) setLifecycleNow(Date.now());
  }, [pageVisible]);
  useEffect(() => {
    const startedTaskIds = taskLifecycleResult.startedTaskIds;
    if (startedTaskIds.length === 0) return;
    const nextClosed = new Set(closedTaskIdsRef.current);
    for (const taskId of startedTaskIds) nextClosed.add(taskId);
    closedTaskIdsRef.current = nextClosed;
    setIssued((prev) => prev.filter((task) => !nextClosed.has(task.taskId)));
  }, [taskLifecycleResult.startedTaskIds]);
  const states = useMemo(() => {
    const out: Record<string, SessionState | undefined> = {};
    for (const s of sessions) {
      const termId = myTerminalIds[s.key];
      out[s.key] = mySurfaces[s.key] === 'terminal' && termId ? termStates[termId] : (myChats[s.key]?.state ?? undefined);
    }
    return out;
  }, [sessions, myChats, mySurfaces, myTerminalIds, termStates]);

  // TASK-207(DEC-276 · DEC-277 · Q-167·168·170): 화면에 보이는 세션 표시 + 최근에 본 세션 유지/정리.
  // - visibleKeys: Studio가 주·보조 무대에 열린 세션 키로 호출한다. 최근에 본 시각을 기록하고, 정리됐던 세션이면 저장소에서 다시 불러온다.
  const markSessionsViewed = useCallback((keys: readonly string[]) => {
    stageKeysRef.current = [...keys];
    const current = projectRef.current;
    if (current === null) return;
    const now = Date.now();
    for (const key of keys) {
      const scoped = scope(current.id, key);
      viewedAtRef.current.set(scoped, now);
      if (trimmedChats.current.has(scoped) && !starting.current.has(scoped)) {
        // 메모리에서 정리된 세션을 다시 열면 저장소의 기록에서 복원한다(원본 기록은 지우지 않는다).
        trimmedChats.current.delete(scoped);
        const session = sessionsRef.current.find((item) => item.key === key);
        if (session !== undefined) restoreChat(current, session.role, key, () => projectRef.current?.id === current.id);
      }
      const boundId = boundRef.current[scoped];
      if (boundId) fetchSessionCommands(scoped, boundId);
    }
  }, [restoreChat, fetchSessionCommands]);

  // 화면 밖에서 가장 오래 보지 않은 세션 대화를 메모리에서 내린다(최근 본 세션은 CHAT_RETENTION_LIMIT개까지 유지).
  // 실행 중·승인 대기·예약 메시지·현재 화면(주·보조 무대)·권한대행 세션은 selectChatKeysToEvict가 제외한다. 저장소 원본은 건드리지 않는다.
  useEffect(() => {
    const current = projectRef.current;
    if (current === null) return;
    // 같은 슬롯에서 대행 AI가 응답 중인 세션(hotSwapped)은 메모리에서 내리지 않는다.
    const actingKeys = Object.values(roleFailovers).filter((state) => state.hotSwapped).map((state) => state.roleKey);
    const candidates = sessions.map((item) => {
      const scoped = scope(current.id, item.key);
      const view = chats[scoped];
      return {
        key: item.key,
        // 메모리에 "본문 항목"이 실제로 있는 대화만 정리 후보로 센다(이미 비운 껍데기는 다시 세지 않는다).
        inMemory: view !== undefined && !trimmedChats.current.has(scoped) && view.items.length > 0,
        lastViewedAt: viewedAtRef.current.get(scoped) ?? 0,
        state: states[item.key] ?? view?.state ?? undefined,
        hasOpenApproval: (view?.openApprovals.length ?? 0) > 0,
        hasQueuedMessage: (queuedMessages[scoped]?.length ?? 0) > 0,
      };
    });
    const evict = selectChatKeysToEvict(candidates, { limit: CHAT_RETENTION_LIMIT, visibleKeys: stageKeysRef.current, actingKeys });
    if (evict.length === 0) return;
    const evictScoped = new Set(evict.map((key) => scope(current.id, key)));
    for (const scoped of evictScoped) trimmedChats.current.add(scoped);
    setChats((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const scoped of evictScoped) {
        const view = next[scoped];
        if (view !== undefined && view.items.length > 0) {
          next[scoped] = trimChatView(view);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [sessions, chats, queuedMessages, states, projectId]);

  const retirement = useRoleRetirement({
    project,
    demo,
    sessions,
    chats: myChats,
    states,
    queuedMessages: myQueued,
    surfaces: mySurfaces,
    roleFailovers,
    sendChat,
    enqueueMessage: enqueueRetirementMessage,
    cancelQueued,
    startSession,
    setLocked: setRetirementLock,
    onProjectUpdated,
    setNotice: (text) => setNotice(text),
  });

  return {
    demo,
    remoteApprovalStatus,
    sessions,
    chats: myChats,
    surfaces: mySurfaces,
    terminalIds: myTerminalIds,
    states,
    loadingMore: myLoading,
    queuedMessages: myQueued,
    queue,
    issued: visibleIssued,
    taskTitles,
    taskLifecycle: taskLifecycleResult.bySession,
    gates,
    switches,
    estop,
    previews,
    addConversationPreview,
    removeConversationPreview,
    policy,
    contracts,
    notice,
    startErrors,
    roleFailovers,
    returnBubble,
    triggerHeadFailover,
    returnOriginalHead,
    triggerRoleFailover,
    returnOriginalRole,
    roleFailoverBusy,
    failoverBusy,
    decideGate,
    decideSwitch,
    setEstop,
    startSession,
    sendChat,
    steerChat,
    cancelQueued,
    reorderQueued,
    editQueuedText,
    setEditingQueued,
    sendQueuedNow,
    stageImage,
    undoLastTurn,
    interrupt,
    interrupting,
    closeSession,
    newChat,
    setProjectPermissionMode,
    setPermissionMode,
    switchSurface,
    decideApproval,
    loadMore,
    loadAllHistory,
    requestModelSwitch,
    dispatchConfirm,
    dismissIssued,
    updatePolicy,
    roleProposals,
    restructureState,
    decideRoleProposal,
    applyRestructure,
    retirements: retirement.retirements,
    retirementEligibility: retirement.eligibility,
    startRoleRetirement: retirement.start,
    continueRetirementWithFallback: retirement.continueWithFallback,
    cancelRoleRetirement: retirement.cancel,
    retryRoleRetirementDelete: retirement.retryDelete,
    isRoleRetirementLocked: retirement.isLocked,
    setNotice,
    clearNotice,
    markSessionsViewed,
    setupSession,
    setupTranscript,
    setupGreeting,
    setupBusy,
    runSetupAction,
    dismissSetupSession,
    blockerPings,
    sendMention,
    slashCommands: mySlashCommands,
    compactSupported: myCompactSupported,
    compactSession,
    computerUseState,
    revokeComputerUseGrant,
    grantComputerUse,
    dynamicModelsByCli,
    refreshModelCatalog,
    mcpRoleStatuses,
    refreshMcpRoleStatuses,
  };
}
