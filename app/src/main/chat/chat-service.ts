import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { lstat, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prepareImportedHandover } from '../projects/project-transfer';
import { HIGH_COST_RULES, SUPPORTED_EFFORTS, type AnyCliId, type CliId, type ModelSelection, type SessionRole } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type { ComputerUseHolder, DeveloperModeSettings, HeadPushNotifyPayload, IpcEventChannel, IpcEventMap, IpcInvokeMap, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import {
  CHAT_LIMITS, CHAT_STORE_LIMITS, KICKOFF_RULE, isProviderSessionId, nextSessionState,
  type ApprovalDecision, type ApprovalOrigin, type ApprovalRequestedEvent, type ChatPathAttachment, type ChatPermissionMode, type ChatSessionKey, type ChatTranscriptItem, type DriverStartRequest, type ModelChangeApproval,
  type NormalizedChatEvent, type ProtocolSessionDriver, type ProtocolSlashCommand, type SendTurnResult, type SessionExitReason,
  type SessionSurface, type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine';
import { prepareAttachmentParts, refreshAttachmentMissing } from './attachments';
import { agyConversationsDir } from '../adapters/agy';
import { claudeProjectDirName } from '../adapters/claude';
import { isHighCostSelection, isHighCostUpgrade } from '../adapters/common';
import { TranscriptAggregator, type ChatStore } from '../chat-store';
import { triageApproval, type ApprovalPolicy, type ApprovalTriage } from '../failover/approval-triage';
import type { CustomPermissionProfile } from '../failover/custom-permission';
import { resolveEffectivePermissionMode } from '../failover/full-access-guard';
import type { SafetyClassifier, SafetyClassifyResult } from '../failover/safety-classifier';
import { isWebContentSource, scanWebContent } from '../failover/web-lookup-guard';
import { normalizeSelection } from '../ipc/model-ids';
import { DEFAULT_PERMISSION_MODE } from '../ipc/schemas';
import { agyBrainDir } from '../protocol';
import type { DeepSeekPrepareLaunchOptions } from '../protocol/deepseek-launch';
import { buildBodyRoleFramingPrompt, buildHeadRoleFramingPrompt, HeadTurnWriteTracker, stripRoleFraming } from '../protocol/drivers/head-delegation-guard';
import type { PtySessionManager, SessionInfo } from '../pty/session-manager';
import { consumeRemoteApprovalToken } from '../remote-approval/token';
import { extractUserChoiceBlock, visibleMarkerBodies } from '../remote-approval/unified-confirm';
import { redactSecrets } from '../shutdown/mask';
import { ApprovalReviewQueue, approvalReviewPrompt, createApprovalDelegationSwitch, type ReviewFallback } from './approval-review';
import type { DriverSessionContext, PreambleSessionDriver, TurnPreamble } from './driver-factory';
import { createRestartCheckDelivery } from '../restart/delivery';
import type { RestartCheckReport } from '../restart/report';

type Request<C extends keyof IpcInvokeMap> = IpcInvokeMap[C]['request'];
type Response<C extends keyof IpcInvokeMap> = IpcInvokeMap[C]['response'];
type AuditRecord = Readonly<Record<string, string | number | boolean | null>>;

interface ChatProject {
  readonly dirPath: string;
  readonly isNew: boolean;
  readonly roles?: readonly ProjectRoleSpec[];
  readonly roleKeys?: readonly string[];
  /** DEC-51 · DEC-60: 이 프로젝트에 저장된 편집 권한 모드(없으면 전역 기본값 → 'proactive'). */
  readonly permissionMode?: ChatPermissionMode;
}

/**
 * TASK-100(DEC-98): 재시작 뒤 이 역할이 권한대행 중이었는지 알려 주는 조회(RoleFailoverService.restoreInfo와 같은 모양).
 * 대행 공급자 세션 ID는 저장소에 없다(DEC-56)이므로 `actingProviderSessionId`는 보통 null이다.
 */
export interface FailoverRestoreInfo {
  readonly status: 'acting' | 'return-pending';
  readonly actingCli: CliId;
  readonly actingModel: ModelSelection;
  readonly actingSessionKey: string;
  readonly actingProviderSessionId: string | null;
  buildBrief(): Promise<string>;
}

/** DEC-56 인플레이스 핫스왑 결과. */
export interface InPlaceSwapResult {
  readonly ok: boolean;
  readonly sessionId: string | null;
  readonly error: string | null;
  readonly pending?: true;
}

/** DEC-56 원대복귀 결과: 대행 턴이 진행 중이면 끊지 않고 'pending'(호출자가 return-pending으로 대기). */
export interface InPlaceRestoreResult {
  readonly status: 'returned' | 'pending' | 'not-acting' | 'error';
  readonly sessionId: string | null;
  readonly error: string | null;
}

/** RoleFailoverService가 읽는 역할 슬롯의 현재 실행 상태. */
export interface RoleRuntime {
  readonly projectId: string;
  readonly roleKey: string;
  readonly rank: SessionRole;
  readonly cli: CliId;
  readonly selection: ModelSelection | null;
  readonly sessionId: string | null;
  readonly state: SessionState | null;
  /** 대행 드라이버가 인플레이스로 붙어 있으면 그 격리 키, 아니면 null. */
  readonly actingSessionKey: string | null;
  /** 원래 AI의 프로필(대행 중일 때만). */
  readonly originalCli: CliId | null;
  readonly originalSelection: ModelSelection | null;
}

export interface ChatServiceDeps {
  readonly importedHandoverUserDataDir?: string;
  readonly store: Pick<ChatStore, 'readPage' | 'getSession' | 'upsertSession' | 'appendItem' | 'resetSessionForNewChat' | 'markKickoffSent' | 'flush' | 'clearProviderRef'> &
    Partial<Pick<ChatStore, 'undoLastTurn' | 'undoToTurn'>>;
  /** DEC-51: 프로젝트에 권한 모드가 없을 때 쓰는 전역 기본 권한 모드. */
  readonly defaultPermissionMode?: () => Promise<ChatPermissionMode | null>;
  /** DEC-55: turn.completed · turn.error(quota) 신호(한도 재감지 디바운스용). */
  readonly onTurnSignal?: (identity: ChatSessionIdentity, signal: 'turn-completed' | 'quota-error') => void;
  /** CRASH-B09: turn.error/session.exited 발생 시 대기 중인 turnWaiters를 즉시 해제한다. */
  readonly onTurnEnded?: (sessionId: string, turnId: string | null) => void;
  /** TASK-234: Head 어시스턴트 턴이 끝나면 본문(텍스트 델타만). 마커 해석은 호출부가 한다. */
  readonly onHeadAssistantText?: (identity: ChatSessionIdentity, text: string, webTainted?: boolean) => void;
  /** TASK-288: Body 어시스턴트 턴이 끝나면 본문(텍스트 델타만). 막힘 핑 중계는 호출부가 한다. */
  readonly onBodyAssistantText?: (identity: ChatSessionIdentity, text: string, webTainted?: boolean) => void;
  /** DEC-56: 채팅 세션 상태가 바뀌었을 때(원대복귀 return-pending → IDLE_PROMPT 감지용). */
  readonly onChatState?: (identity: ChatSessionIdentity, state: SessionState, sessionId: string) => void;
  readonly onDispatchReady?: (identity: ChatSessionIdentity) => void;
  readonly onChatInput?: (identity: ChatSessionIdentity, event: Extract<NormalizedChatEvent, { type: 'user.message' }>) => void;
  /** DEC-56: 역할 재배치로 표시 키(role-N)가 옮겨지거나 지워졌을 때. */
  readonly onRolesRemapped?: (projectId: string, moves: readonly { readonly from: string; readonly to: string }[], removed: readonly string[]) => void;
  /** TASK-100: 재시작 뒤 대행 복원 조회(없으면 지금처럼 항상 원래 AI로 연다). 던지면 대행 여부를 알 수 없어 열지 않는다. */
  readonly failoverRestore?: (projectId: string, roleKey: string, role: { readonly rank: SessionRole; readonly cli: CliId }) => Promise<FailoverRestoreInfo | null>;
  /** E-STOP: 켜져 있으면 능동적 처리 자동 컨펌도 멈춘다. */
  readonly isStopped?: () => boolean;
  /** TASK-320 · TASK-340 (DEC-497): 자리비움 활성. `full-access`는 강등하지 않고 그대로 유지한다. */
  readonly isAwayActive?: () => boolean;
  /** TASK-324 · TASK-397: `desktop_*` 호출 시 1-AI 락을 자동 획득하고 턴/세션 종료 때 락·허가를 비운다. */
  readonly computerUseGuard?: {
    tryAcquireLock?(holder: ComputerUseHolder): unknown;
    onTurnFinished(sessionId: string): void;
    releaseForSession(sessionId: string): void;
  };
  readonly approvalPolicy?: ApprovalPolicy;
  /** DEC-677: 'custom' 모드 프로젝트의 현재 허용 항목. 없으면 모든 요청을 사용자 카드로 보낸다. */
  readonly customPermissionProfile?: (projectId: string) => CustomPermissionProfile | undefined;
  readonly approvalDelegationUserDataDir?: string;
  readonly isHeadQuotaExhausted?: (cli: CliId) => boolean;
  /** TASK-275(DEC-456 · DEC-463): 2단계 6-AI 경량 AI 안전 분류기(선택 — 미주입 시 기존 Head 위임 경로 불변). */
  readonly safetyClassifier?: SafetyClassifier;
  readonly isSafetyClassifierEnabled?: () => boolean;
  readonly push: <C extends IpcEventChannel>(channel: C, payload: IpcEventMap[C]) => void;
  readonly getProject: (projectId: string) => Promise<ChatProject | null>;
  readonly getDeveloperMode?: () => DeveloperModeSettings | undefined;
  readonly createDriver: (cli: CliId, sessionContext?: DriverSessionContext) => PreambleSessionDriver;
  readonly terminal: Pick<PtySessionManager, 'create' | 'get' | 'kill'>;
  readonly homeDir: string;
  readonly audit?: (record: AuditRecord) => void;
  readonly onTerminalCreated?: (info: SessionInfo) => void;
  readonly onStatusChange?: () => void;
  readonly onActivityEvent?: (identity: ChatSessionIdentity, event: ChatActivityEvent) => void;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly fileExists?: (file: string) => Promise<boolean>;
  readonly claudeConfigDir?: string;
  /** TASK-139: 딥시크의 격리 `CLAUDE_CONFIG_DIR`(TASK-138 프로필). 딥시크 대화 기록(jsonl)은 사용자의 `~/.claude`가 아니라 여기 쌓이므로 이어받기 확인이 여기를 본다. */
  readonly deepseekConfigDir?: string;
}

export interface ChatSessionIdentity extends ChatSessionKey {
  readonly cli: CliId;
  readonly rank: SessionRole;
}
type ChatActivityEvent = Extract<NormalizedChatEvent, { type: 'approval.requested' | 'turn.completed' }>;

interface Profile {
  readonly cli: CliId;
  readonly role: SessionRole;
  readonly selection: ModelSelection | null;
  readonly allowHighCost: boolean;
}

interface TurnCheckpoint {
  readonly turnId: string;
  readonly rootDir: string;
  readonly backups: Map<string, Buffer | null>;
}

/** 대화 하나가 되돌리기용으로 메모리에 두는 원본 파일의 합계 상한. */
const MAX_CHECKPOINT_BYTES = 32 * 1024 * 1024;

function checkpointBytes(checkpoints: readonly TurnCheckpoint[]): number {
  let total = 0;
  for (const { backups } of checkpoints) for (const original of backups.values()) total += original?.byteLength ?? 0;
  return total;
}

/** DEC-56: 인플레이스 대행 중 보존하는 원래 드라이버 정보. 대행 providerSessionId는 저장소에 쓰지 않고 여기에만 격리한다. */
interface SlotFailover {
  readonly originalProfile: Profile;
  readonly originalProviderSessionId: string | null;
  readonly actingSessionKey: string;
  actingProviderSessionId: string | null;
}

interface Slot {
  readonly key: ChatSessionKey;
  displayRoleKey: string;
  profile: Profile;
  permissionMode: ChatPermissionMode;
  /** 프로젝트·전역 기본 권한 모드를 처음 한 번 적용했는지. */
  permissionResolved: boolean;
  failover: SlotFailover | null;
  /** IDLE_PROMPT가 되면 'handover'로 보낼 인계 브리핑(시작 직후 아직 준비 전인 경우). */
  pendingHandover: string | null;
  /** TASK-288: 작업 중 `@부서명` 멘션을 IDLE_PROMPT에 사용자 입력으로 보낸다. */
  readonly pendingMentions: string[];
  chat: LiveChat | null;
  terminalId: string | null;
  terminalKillFailed: boolean;
  brainDir: string | null;
  kickoffSent: boolean;
  needsHeadRoleFraming: boolean;
  /** 압축으로 역할 안내가 사라졌다. 직접 수정 경고와 달리 다음 턴의 출처를 가리지 않고 한 번 다시 붙인다. */
  roleFramingLost: boolean;
  projectDir: string | null;
  /** 이 슬롯에서 마지막으로 준비된 독립 작업 ID. 같은 ID를 살아 있는 세션에 다시 배정하면 CLI를 다시 열지 않는다. */
  lastIndependentTaskId: string | null;
  readonly checkpoints: TurnCheckpoint[];
}

interface LiveChat {
  readonly id: string;
  readonly slot: Slot;
  readonly driver: ProtocolSessionDriver;
  readonly aggregator: TranscriptAggregator;
  readonly approvals: Map<string, string>;
  readonly hiddenApprovals: Map<string, ApprovalRequestedEvent>;
  readonly decidingApprovals: Map<string, { readonly decision: ApprovalDecision; readonly origin: ApprovalOrigin }>;
  readonly events: NormalizedChatEvent[];
  sequenceOffset: number;
  lastSeq: number;
  unsubscribe: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  writes: Promise<void>;
  state: SessionState;
  providerSessionId: string | null;
  resumable: boolean;
  resumed: boolean;
  changing: boolean;
  sending: boolean;
  hasSentTurn: boolean;
  hasBodyRoles: boolean;
  inputPrefix: string | null;
  endedWhileSending: { readonly turnId: string | null; readonly type: 'turn.completed' | 'turn.error' } | null;
  importedHandover: { readonly turnId: string; readonly complete: () => Promise<void> } | null;
  handoverWrite: Promise<void> | null;
  readonly headWrites: Map<string, HeadTurnWriteTracker>;
  replacingDriver: boolean;
  /** TASK-108: 웹 조회 결과가 들어온 턴(오염 턴) 추적. 메모리에만 두고 세션 수명을 따른다. */
  readonly web: WebTurnState;
  /** TASK-135: 사용자 메시지 턴 → 붙인 첨부 메타. 기록 항목(`user`)을 저장할 때 `attachments`로 더한다(메모리에만, 오래된 턴은 버린다). */
  readonly turnAttachments: Map<string, readonly ChatPathAttachment[]>;
  /** TASK-304: 가장 최근 origin==='user' 텍스트. 2단계 분류기 trustedUserPrompt. */
  lastUserPrompt: string | null;
  /** TASK-320: 세션이 광고한 `/` 명령어 캐시. */
  availableCommands: ProtocolSlashCommand[];
  lastContextUsed: number | null;
  lastContextSize: number | null;
  autoCompactFailed: boolean;
  compacting: boolean;
}

/** 첨부 메타를 들고 있는 턴의 상한(기록 저장이 끝나면 쓸모없다). */
const MAX_TRACKED_ATTACHMENT_TURNS = 100;

/** TASK-108: 세션 하나의 웹 조회 추적 상태. 서로 다른 세션은 섞이지 않는다(LiveChat마다 하나). */
interface WebTurnState {
  /** 시작된 웹 조회 도구 호출 `toolCallId → turnId`. 완료·턴 종료 때 지운다. */
  readonly calls: Map<string, string>;
  /** 웹 결과가 들어온(오염된) 턴. */
  readonly tainted: Set<string>;
  /** 오염 턴 중 결과에 의심 서명이 있었던 턴(끝나면 다음 턴까지 오염을 연장한다). */
  readonly suspect: Set<string>;
  /** 다음에 시작하는 턴을 오염으로 시작한다(의심 결과가 있던 턴의 연장). */
  carryNext: boolean;
}

/** 한 세션에서 동시에 추적하는(시작했지만 아직 끝나지 않은) 웹 호출 상한. 넘으면 안전 쪽으로 그 턴을 오염으로 본다(상태가 한없이 커지지 않게). */
const MAX_TRACKED_WEB_CALLS = 50;

const HEAD_PUSH_CATEGORIES: ReadonlySet<string> = new Set(['confirm', 'milestone', 'taskDone', 'error', 'headDirect', 'updates']);
/** 한 턴에서 보내는 Head 알림 상한. */
const MAX_HEAD_PUSHES_PER_TURN = 2;

type HeadPush = Pick<HeadPushNotifyPayload, 'category' | 'title' | 'body'>;

function pushText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const chars = Array.from(redactSecrets(value).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim());
  return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('') + '…';
}

/** DEC-678: Head 턴 본문의 `PUSH-NOTIFY` 마커와 선택 카드를 알림으로 바꾼다. 선택 카드가 있으면 결정 요청 알림을 빠뜨리지 않는다. */
export function headPushNotifications(text: string): readonly HeadPush[] {
  const found: HeadPush[] = [];
  for (const json of visibleMarkerBodies(text, 'PUSH-NOTIFY')) {
    let raw: { category?: unknown; title?: unknown; body?: unknown } | null;
    try { raw = JSON.parse(json); } catch { continue; }
    const category = raw?.category;
    if (typeof category !== 'string' || !HEAD_PUSH_CATEGORIES.has(category)) continue;
    const push = { category: category as HeadPush['category'], title: pushText(raw?.title, 80), body: pushText(raw?.body, 300) };
    if (push.title === '' || push.body === '') continue;
    if (!found.some(item => item.category === push.category && item.title === push.title && item.body === push.body)) found.push(push);
  }
  const choice = extractUserChoiceBlock(text);
  if (choice === null || found.some(item => item.category === 'confirm')) return found.slice(0, MAX_HEAD_PUSHES_PER_TURN);
  return [...found.slice(0, MAX_HEAD_PUSHES_PER_TURN - 1),
    { category: 'confirm', title: '결정이 필요합니다', body: pushText(choice.title, 300) }];
}

const EMPTY_HISTORY = { items: [], hasMore: false } as const;
const IMMEDIATE_EVENTS = new Set<NormalizedChatEvent['type']>([
  'turn.completed', 'turn.error', 'session.exited', 'approval.requested', 'approval.resolved',
  'commands.updated', 'context.compacted',
]);

/**
 * OPT-05: 동일 IPC 배치 창 내 연속 델타(`text.delta` · `thinking.delta` · `tool.delta`)를
 * 1개 이벤트로 병합한다(`delta`는 `join`, `seq`·`at`는 마지막 이벤트 유지).
 * `IMMEDIATE_EVENTS`를 포함한 비델타 이벤트는 절대 병합·재정렬하지 않는다.
 */
export function coalesceChatEvents(events: readonly NormalizedChatEvent[]): NormalizedChatEvent[] {
  if (events.length <= 1) return events.slice();
  const out: NormalizedChatEvent[] = [];
  let i = 0;
  while (i < events.length) {
    const cur = events[i]!;
    if (cur.type === 'text.delta') {
      const chunks = [cur.delta];
      let last = cur;
      let j = i + 1;
      while (j < events.length) {
        const next = events[j]!;
        if (next.type !== 'text.delta' || next.turnId !== cur.turnId || next.messageId !== cur.messageId) break;
        chunks.push(next.delta);
        last = next;
        j += 1;
      }
      out.push(chunks.length === 1 ? cur : { ...last, delta: chunks.join('') });
      i = j;
      continue;
    }
    if (cur.type === 'thinking.delta') {
      const chunks = [cur.delta];
      let last = cur;
      let estimatedTokens = cur.estimatedTokens;
      let j = i + 1;
      while (j < events.length) {
        const next = events[j]!;
        if (next.type !== 'thinking.delta' || next.turnId !== cur.turnId || next.messageId !== cur.messageId || next.summarized !== cur.summarized) break;
        chunks.push(next.delta);
        if (next.estimatedTokens !== null) estimatedTokens = next.estimatedTokens;
        last = next;
        j += 1;
      }
      out.push(chunks.length === 1 ? cur : { ...last, delta: chunks.join(''), estimatedTokens });
      i = j;
      continue;
    }
    if (cur.type === 'tool.delta') {
      const chunks = [cur.delta];
      let last = cur;
      let j = i + 1;
      while (j < events.length) {
        const next = events[j]!;
        if (next.type !== 'tool.delta' || next.turnId !== cur.turnId || next.toolCallId !== cur.toolCallId || next.stream !== cur.stream) break;
        chunks.push(next.delta);
        last = next;
        j += 1;
      }
      out.push(chunks.length === 1 ? cur : { ...last, delta: chunks.join('') });
      i = j;
      continue;
    }
    out.push(cur);
    i += 1;
  }
  return out;
}
const KICKOFF_PARTS = [{ type: 'text', text: 'START.md를 읽고 Head 킥오프를 진행해. '
  + '_ai_hub/00_plan/PLAN.md와 _ai_hub/00_plan/ROSTER.md가 있으면 그 두 문서를 가장 먼저 읽어. '
  + '이미 PLAN.md가 확정되어 있으면 초기 인터뷰를 반복하지 말고 3줄 요약 후 바로 첫 작업을 제안해.' }] as const;
/** 지시서 착수 입력(`TASK-001 진행해` 등). 이 턴에는 Body 정체성 안내를 다시 붙인다. */
const TASK_START_PATTERN = /^\s*TASK-\d{3,}(?:-(?:R|H)\d+)?\s*(?:진행|시작|수행)해/;
/** AI별 허브 폴더. Gemini CLI(`agy`)만 이름이 다르다. */
const hubDirOf = (cli: CliId): string => cli === 'agy' ? 'gemini' : cli;
/** 이어 연 대행 Head에게 역할 안내와 함께 한 번 주는 취임 요약. */
function actingResumeNote(original: CliId, acting: CliId): string {
  return `원래 Head는 ${CLI_NAME[original]}이고 지금은 ${CLI_NAME[acting]}가 대화를 이어받아 대행한다. _ai_hub/00_plan/STATUS.md와 DECISION_LOG.md의 최신 내용을 이전 대화와 대조한 뒤 이어서 진행한다.`;
}

/** Body 첫 턴과 지시서 착수 턴의 정체성 안내. 인계 브리핑은 자체 역할 안내가 있고, 슬래시 명령은 맨 앞에 있어야 동작하므로 건드리지 않는다. */
function bodyPreamble(slot: Slot, dept: string | null): TurnPreamble {
  return (parts, origin) => {
    const chat = slot.chat;
    const texts = parts.flatMap(part => part.type === 'text' ? [part.text] : []);
    if (chat === null || origin === 'handover' || texts.some(text => text.trimStart().startsWith('/'))) return null;
    if (chat.hasSentTurn && !texts.some(text => TASK_START_PATTERN.test(text))) return null;
    const framing = buildBodyRoleFramingPrompt({ dept, hubDir: hubDirOf(slot.failover?.originalProfile.cli ?? slot.profile.cli) });
    // 화면과 기록에는 사용자 원문만 남긴다(`user.message`에서 이 앞부분을 뗀다).
    chat.inputPrefix = chat.inputPrefix === null ? framing : `${framing}\n${chat.inputPrefix}`;
    return framing;
  };
}
const DESKTOP_ACTION_PATTERN = /(desktop_screenshot|desktop_list_windows|desktop_click|desktop_type|desktop_key|desktop_scroll)/i;
const DESKTOP_SERVER_PATTERN = /ai_stro_desktop/i;
/** 일반 셸·파일·검색 도구의 명령/검색어 제목에 `desktop_click` 문자열이 들어 있어도 화면 제어로 오탐하지 않는다. */
const GENERIC_MCP_WRAPPER_TOOL = /^(?:mcp|call_mcp_tool|use_mcp_tool|tool|unknown)$/i;

function matchComputerUseIdentifier(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || text === '') return null;
  const match = DESKTOP_ACTION_PATTERN.exec(text);
  if (match !== null) return match[1]!.toLowerCase();
  if (DESKTOP_SERVER_PATTERN.test(text)) return 'ai_stro_desktop';
  return null;
}

function detectComputerUseTool(event: NormalizedChatEvent): string | null {
  if (event.type !== 'tool.started' && event.type !== 'approval.requested') return null;
  const primary = event.type === 'tool.started' ? event.name : event.toolName;
  const fromPrimary = matchComputerUseIdentifier(primary);
  if (fromPrimary !== null) return fromPrimary;
  if (typeof primary === 'string' && primary.trim() !== '' && !GENERIC_MCP_WRAPPER_TOOL.test(primary.trim())) {
    return null;
  }
  return matchComputerUseIdentifier(event.title);
}
const slotId = (key: ChatSessionKey) => JSON.stringify([key.projectId, key.roleKey]);
const CLI_NAME: Readonly<Record<CliId, string>> = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' };
/** 실패한 드라이버가 이미 소비했을 수 있는 seq를 건너뛰는 여유(렌더러는 seq ≤ lastSeq를 버리므로 간격은 무해하다). */
const SEQ_RECOVERY_GAP = 1_000;
/** TASK-100: 대행 중인 역할은 새 대화·비상 터미널·fresh 열기로 풀 수 없다(풀리는 길은 원래 AI 토큰 복구와 사용자 복귀 요청뿐). */
const ACTING_NEW_CHAT_BLOCK = '권한대행 중에는 새 대화를 시작할 수 없습니다. 먼저 원래 AI로 복귀하세요.';
export function independentTaskDivider(taskId: string): string {
  return `─── 새 작업 시작 (${taskId}) · 문맥 초기화 ───`;
}
export function compactDivider(preTokens: number | null, postTokens: number | null): string {
  const pre = preTokens === null ? '—' : String(preTokens);
  const post = postTokens === null ? '—' : String(postTokens);
  return `─── 문맥 압축 완료 (${pre} → ${post}) ───`;
}

function compactFailReasonLabel(error: string | undefined): string {
  if (error === 'timeout') return '응답 시간 초과';
  if (error === 'busy') return '세션 작업 중';
  const trimmed = error?.trim() ?? '';
  return trimmed === '' ? '알 수 없는 오류' : trimmed;
}

function autoCompactFailNotice(error: string | undefined): string {
  return `문맥 자동 압축에 실패했습니다 (${compactFailReasonLabel(error)}). 이 세션에서는 다시 시도하지 않습니다.`;
}
/** TASK-100: 대행 복원 시작이 실패한 슬롯을 다시 시도하기까지의 최소 간격(알림·시작 도배 방지). */
const RESTORE_RETRY_MS = 30_000;
const roleIndex = (roleKey: string): number => Number(/^role-(0|[1-9]\d*)$/.exec(roleKey)?.[1]);

function storageKey(project: ChatProject, key: ChatSessionKey): ChatSessionKey | null {
  if (project.roleKeys === undefined) return key;
  const roleKey = project.roleKeys[roleIndex(key.roleKey)];
  return roleKey === undefined ? null : { projectId: key.projectId, roleKey };
}

function costRule(cli: CliId) {
  const rule = HIGH_COST_RULES[cli];
  return cli === 'codex' ? { ...rule, modelNameIncludes: ['astra'] } : rule;
}

/**
 * TASK-379 (SEC-104): 선택 카드 정형 응답(`Q-NNN:` · `Q-NNN 1안`)은 안전 분류기
 * `TRUSTED_USER_INTENT`(`lastUserPrompt`)를 덮어쓰지 않는다.
 */
export function isTrustedUserIntentSource(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return false;
  if (/^Q-?\d+\s*[:：]/.test(trimmed)) return false;
  if (/^Q-?\d+\s+\d+\s*안/.test(trimmed)) return false;
  return true;
}

export function requiresHighCostApproval(cli: CliId, current: ModelSelection | null, to: ModelSelection): boolean {
  const rule = costRule(cli);
  return current === null ? isHighCostSelection(to, rule, SUPPORTED_EFFORTS[cli]) : isHighCostUpgrade(current, to, rule, SUPPORTED_EFFORTS[cli]);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : '채팅 세션을 준비하지 못했습니다.';
}

function switchBlock(state: SessionState): 'busy' | 'awaiting-approval' | null {
  if (state === 'AWAITING_USER_TUI') return 'awaiting-approval';
  if (state === 'BUSY' || state === 'STARTING' || state === 'SWITCHING_MODEL') return 'busy';
  return null;
}

function failoverSwapBlocked(chat: LiveChat): boolean {
  return chat.approvals.size > 0 || chat.sending || chat.changing || chat.compacting || chat.replacingDriver || switchBlock(chat.state) !== null;
}

const FAILOVER_SWAP_BUSY = '턴 진행 중이거나 승인 대기 중에는 권한대행으로 전환할 수 없습니다.';

export class ChatService {
  private readonly slots = new Map<string, Slot>();
  /** TASK-100: 대행 복원 시작이 실패한 슬롯과 그 시각(ms). 성공하면 지운다. */
  private readonly restoreFailures = new Map<string, number>();
  private readonly sessions = new Map<string, LiveChat>();
  private readonly terminals = new Map<string, Slot>();
  private readonly projectOperations = new Map<string, Promise<void>>();
  private readonly slotOpens = new Map<string, Map<string, Promise<void>>>();
  private readonly closingProjects = new Map<string, Promise<void>>();
  private disposed = false;
  private readonly delegationSwitch?: ReturnType<typeof createApprovalDelegationSwitch>;
  private readonly restartChecks = createRestartCheckDelivery({
    send: async (projectId, text) => {
      if (this.approvalsStopped()) return 'blocked';
      const heads = [...this.sessions.values()].filter(chat => chat.slot.key.projectId === projectId && chat.slot.profile.role === 'Head');
      const head = heads[0];
      if (heads.length !== 1 || head === undefined || head.state !== 'IDLE_PROMPT' || head.sending || head.changing
        || head.approvals.size > 0 || head.slot.pendingHandover !== null || this.deps.isHeadQuotaExhausted?.(head.slot.profile.cli)) return 'blocked';
      return (await this.sendTurn(head.id, [{ type: 'text', text }], 'handover')).accepted ? 'accepted' : 'rejected';
    },
    onSent: count => this.audit({ kind: 'restart', action: 'restart-check-sent', itemCount: count }),
  });
  private readonly assistantTurnText = new WeakMap<LiveChat, { readonly turnId: string; messageId: string; chunks: string[] }>();
  private readonly approvalReviews = new ApprovalReviewQueue<LiveChat>({
    canSend: head => this.sessions.get(head.id) === head && head.slot.profile.role === 'Head'
      && head.state === 'IDLE_PROMPT' && !head.changing && !head.sending && !this.approvalsStopped()
      && this.delegationSwitch?.current().enabled !== false,
    send: (head, text) => this.sendTurn(head.id, [{ type: 'text', text }], 'approval-review'),
    decide: ({ owner, head, event }, decision, delay) => this.applyHeadDecision(owner, head, event, decision, delay),
    fallback: ({ owner, event }, reason) => this.revealApproval(owner, event, reason),
  });

  constructor(private readonly deps: ChatServiceDeps) {
    if (deps.approvalDelegationUserDataDir !== undefined) {
      this.delegationSwitch = createApprovalDelegationSwitch(deps.approvalDelegationUserDataDir, state => {
        this.audit({ action: 'approval-delegation-setting', enabled: state.enabled, reason: state.reason });
        if (!state.enabled) this.approvalReviews.invalidate(state.reason);
      });
    }
  }

  queueRestartCheck(projectId: string, report: RestartCheckReport | null): void { this.restartChecks.queue(projectId, report); }

  retryRestartChecks(): void { this.restartChecks.retryPending(); }

  removeRestartCheck(projectId: string): void { this.restartChecks.removeProject(projectId); }

  async history(req: Request<'chat:history'>): Promise<Response<'chat:history'>> {
    const project = await this.deps.getProject(req.projectId);
    const key = project === null ? null : storageKey(project, req);
    return key === null ? EMPTY_HISTORY : this.freshAttachments(await this.deps.store.readPage(key.projectId, key.roleKey, req.beforeItemId, req.limit));
  }

  /**
   * TASK-135: 기록 쪽의 파일·폴더 첨부가 지금도 있는지 다시 본다(`lstat`만). 원본이 지워졌거나 옮겨졌으면 `missing: true`로 돌려 칩이 흐리게 보이게 하고,
   * 어떤 오류도 기록 조회를 막지 않는다(`refreshAttachmentMissing`은 던지지 않으며 여기서도 한 번 더 막는다).
   */
  private async freshAttachments<T extends { readonly items: readonly ChatTranscriptItem[] }>(page: T): Promise<T> {
    try {
      const items = await Promise.all(page.items.map(async (item): Promise<ChatTranscriptItem> => {
        if (item.kind !== 'user' || item.pathAttachments === undefined || item.pathAttachments.length === 0) return item;
        return { ...item, pathAttachments: await refreshAttachmentMissing(item.pathAttachments) };
      }));
      return { ...page, items };
    } catch {
      return page;
    }
  }

  async open(req: Request<'chat:open'>): Promise<Response<'chat:open'>> {
    const page = async (key: ChatSessionKey) => this.freshAttachments(await this.deps.store.readPage(key.projectId, key.roleKey, null, CHAT_STORE_LIMITS.initialItems));
    if (!req.start) {
      const project = await this.deps.getProject(req.projectId);
      const key = project === null ? null : storageKey(project, req);
      if (key === null) return this.openResponse(null, EMPTY_HISTORY);
      return this.openResponse(this.slots.get(slotId(key))?.chat, await page(key));
    }

    const { work } = await this.inProject(req.projectId, async () => {
      try {
        const project = await this.requireProject(req.projectId);
        const key = storageKey(project, req);
        if (key === null) throw new Error('역할 슬롯을 찾을 수 없습니다.');
        return { work: this.openSlot(project, key, req, () => page(key)) };
      } catch (error) {
        return { work: Promise.resolve({ ...this.openResponse(null, EMPTY_HISTORY), error: message(error) }) };
      }
    }, false);
    return work;
  }

  private openSlot(project: ChatProject, key: ChatSessionKey, req: Request<'chat:open'>,
    page: () => Promise<Response<'chat:history'>>): Promise<Response<'chat:open'>> {
    const opens = this.slotOpens.get(key.projectId) ?? new Map<string, Promise<void>>();
    this.slotOpens.set(key.projectId, opens);
    const work = (opens.get(key.roleKey) ?? Promise.resolve()).then(async () => {
      let stored: Response<'chat:history'> = EMPTY_HISTORY;
      try {
        const configured = project.roleKeys === undefined ? undefined : project.roles?.[roleIndex(req.roleKey)];
        if (configured && (configured.cli !== req.cli || configured.rank !== req.role)) {
          throw new Error('역할 설정이 변경되었습니다. 프로젝트를 새로 고침하세요.');
        }
        // TASK-139 가정 ①: 딥시크는 Body 전용 — 저장된 역할 목록과 무관하게 Head로는 열지 않는다.
        if (req.cli === 'deepseek' && req.role === 'Head') throw new Error('딥시크는 Head 역할을 맡을 수 없습니다.');
        if (req.cli === 'grok' && req.role === 'Head') throw new Error('Grok은 Head 역할을 맡을 수 없습니다(Body 전용).');
        const slot = this.slot(key, req, req.roleKey);
        // TASK-100: 대행 중인 슬롯은 새 대화(fresh)로 원래 AI를 시작하거나 기록을 지우지 못한다(실행 중이어도 마찬가지).
        if (slot.failover !== null && req.resumeMode === 'fresh') return { ...this.openResponse(null, EMPTY_HISTORY), error: ACTING_NEW_CHAT_BLOCK };
        stored = await page();
        // 인플레이스 대행 중이면 슬롯의 실제 cli가 조직도와 달라도 같은 세션을 그대로 돌려준다(DEC-56).
        if (req.resumeMode === 'auto' && slot.chat !== null && slot.chat.state !== 'EXITED' && (slot.profile.cli === req.cli || slot.failover !== null)) {
          return this.openResponse(slot.chat, stored);
        }
        if (this.terminalInfo(slot) !== null) throw new Error('채팅 면으로 전환한 뒤 대화를 시작하세요.');
        if (slot.terminalKillFailed) throw new Error('이전 터미널 프로세스 종료를 확인할 수 없습니다.');
        if (slot.chat !== null && slot.chat.state !== 'EXITED' && req.resumeMode !== 'fresh') {
          throw new Error('실행 중인 역할의 CLI를 바꾸려면 새 대화를 시작하세요.');
        }
        // TASK-100: 대행 중인 역할은 원래 AI로 열지 않는다 — 재시작 뒤 복원, 그리고 대행 드라이버가 끝난 뒤 다시 열 때(슬롯의 대행 정보가 남아 있는 경우).
        if (slot.chat === null || slot.chat.state === 'EXITED') {
          const resumeActing = await this.actingReopener(slot, project, req);
          if (resumeActing !== null) {
            if (req.resumeMode === 'fresh') throw new Error(ACTING_NEW_CHAT_BLOCK);
            const started = await resumeActing();
            return this.openResponse(started, await page());
          }
        }
        const profile = this.profile(req);
        this.assertLaunchAllowed(profile);
        await this.stopChat(slot, req.resumeMode === 'fresh' ? 'new-chat' : 'user-closed');
        slot.profile = profile;
        if (req.resumeMode === 'fresh') {
          await this.reset(slot);
          stored = EMPTY_HISTORY;
        }
        const saved = await this.deps.store.getSession(key.projectId, key.roleKey);
        const priorId = req.resumeMode === 'auto' && saved?.cli === req.cli ? saved.providerSessionId : null;
        const resume = await this.resolveResume(slot, project, priorId);
        const chat = await this.startWithResumeFallback(slot, project, resume);
        if (chat.resumed && stored.items.length === 0 && chat.driver.capabilities.historySource !== 'none') {
          await this.restoreProviderHistory(chat);
          stored = await page();
        }
        await this.kickoff(chat, project, saved?.kickoffSent === true);
        return this.openResponse(chat, stored);
      } catch (error) {
        return { ...this.openResponse(null, stored), error: message(error) };
      }
    });
    const tail = work.then(() => undefined, () => undefined);
    opens.set(key.roleKey, tail);
    void tail.then(() => {
      if (opens.get(key.roleKey) === tail) opens.delete(key.roleKey);
      if (opens.size === 0) this.slotOpens.delete(key.projectId);
    });
    return work;
  }

  async send(sessionId: string, parts: readonly UserInputPart[]): Promise<SendTurnResult> {
    // TASK-135: 파일·폴더 조각은 렌더러가 준 값을 믿지 않고 메인이 경로를 다시 검사한다(20MB 상한·없음 표시·비밀 경고). 자동 입력(sendInternal)에는 이 조각이 없다.
    const prepared = await prepareAttachmentParts(parts);
    if (!prepared.ok) return { accepted: false, reason: 'empty-input', message: prepared.message }; // 이유는 `message`로(기존 거부 사유 집합은 바꾸지 않는다)
    return this.sendTurn(sessionId, prepared.parts, 'user');
  }

  /**
   * TASK-288: 사용자 `@부서명` 멘션을 해당 부서 세션에 origin `'user'`로 전달한다.
   * 세션이 없으면 열고, 작업 중이면 슬롯 큐에 적재한다.
   */
  async sendUserMention(input: {
    readonly projectId: string;
    readonly roleKey: string;
    readonly text: string;
    readonly cli: CliId;
    readonly role: SessionRole;
    readonly enqueueIfBusy: boolean;
  }): Promise<{ readonly queued: boolean; readonly error: string | null }> {
    const opened = await this.open({
      projectId: input.projectId,
      roleKey: input.roleKey,
      cli: input.cli,
      role: input.role,
      selection: null,
      resumeMode: 'auto',
      start: true,
    });
    const sessionId = opened.sessionId;
    if (sessionId === null || opened.error !== null) {
      return { queued: false, error: opened.error ?? '세션을 열지 못했습니다.' };
    }
    const chat = this.sessions.get(sessionId);
    if (chat === undefined || chat.state === 'EXITED') {
      return { queued: false, error: '세션을 열지 못했습니다.' };
    }
    const busy = chat.sending || chat.changing || chat.compacting || chat.replacingDriver || chat.approvals.size > 0
      || chat.state === 'BUSY' || chat.state === 'STARTING' || chat.state === 'SWITCHING_MODEL'
      || chat.state === 'AWAITING_USER_TUI' || chat.state === 'PAUSED' || chat.state !== 'IDLE_PROMPT';
    if (input.enqueueIfBusy || busy) {
      chat.slot.pendingMentions.push(input.text);
      this.flushPendingMentions(chat);
      return { queued: true, error: null };
    }
    const result = await this.sendTurn(sessionId, [{ type: 'text', text: input.text }], 'user');
    if (result.accepted) return { queued: false, error: null };
    if (result.reason === 'busy' || result.reason === 'not-started' || result.reason === 'awaiting-approval') {
      chat.slot.pendingMentions.push(input.text);
      return { queued: true, error: null };
    }
    return { queued: false, error: result.message ?? result.reason };
  }

  private flushPendingMentions(chat: LiveChat): void {
    const slot = chat.slot;
    if (chat.state !== 'IDLE_PROMPT' || chat.sending || chat.changing || chat.compacting || chat.replacingDriver
      || chat.approvals.size > 0 || slot.pendingMentions.length === 0 || this.sessions.get(chat.id) !== chat) return;
    const text = slot.pendingMentions.shift();
    if (text === undefined) return;
    void this.sendTurn(chat.id, [{ type: 'text', text }], 'user')
      .then((result) => {
        if (!result.accepted && this.sessions.get(chat.id) === chat && chat.state !== 'EXITED') slot.pendingMentions.unshift(text);
      }, () => {
        if (this.sessions.get(chat.id) === chat && chat.state !== 'EXITED') slot.pendingMentions.unshift(text);
      });
  }

  sendInternal(sessionId: string, parts: readonly UserInputPart[], origin: 'chain' | 'kickoff' | 'handover'): Promise<SendTurnResult> {
    return this.sendTurn(sessionId, parts, origin);
  }

  appendNotice(sessionId: string, level: 'info' | 'warning', text: string): void {
    const chat = this.sessions.get(sessionId);
    if (chat === undefined || chat.state === 'EXITED') return;
    chat.sequenceOffset += 1;
    this.acceptEvent(chat, { type: 'session.notice', sessionId, seq: chat.lastSeq + 1,
      at: (this.deps.now ?? (() => new Date()))().toISOString(), level, text, code: 'other', gateRule: null });
    this.flushEvents(chat);
  }

  /** 표시 역할 키(role-N)의 현재 실행 상태. 슬롯이 없으면 null. */
  roleRuntime(projectId: string, roleKey: string): RoleRuntime | null {
    const slot = this.findSlot(projectId, roleKey);
    if (slot === null) return null;
    const live = slot.chat !== null && slot.chat.state !== 'EXITED' ? slot.chat : null;
    return {
      projectId, roleKey: slot.displayRoleKey, rank: slot.profile.role, cli: slot.profile.cli, selection: slot.profile.selection,
      sessionId: live?.id ?? null, state: live?.state ?? null,
      actingSessionKey: slot.failover?.actingSessionKey ?? null,
      originalCli: slot.failover?.originalProfile.cli ?? null,
      originalSelection: slot.failover?.originalProfile.selection ?? null,
    };
  }

  dispatchRoleState(projectId: string, roleKey: string) {
    const slot = this.findSlot(projectId, roleKey);
    const live = slot?.chat;
    const state = live?.state ?? null;
    const acting = slot?.failover != null;
    const transitioning = live?.changing === true || live?.compacting === true || live?.replacingDriver === true;
    return { state, acting, ready: !transitioning && (state === 'IDLE_PROMPT' || (!acting && (state === null || state === 'EXITED'))),
      ...(slot?.failover ? { actingCli: slot.profile.cli, actingBinding: slot.failover } : {}),
      sessionId: state === 'EXITED' ? null : live?.id ?? null, approvalCount: live?.approvals.size ?? 0,
      sending: live?.sending === true || transitioning };
  }

  /**
   * DEC-431: 새 독립 Body 작업(`^TASK-\d{3}$`) 착수 때 CLI `--resume`만 끊고 UI 기록은 남긴다.
   * `resumeMode: 'fresh'`처럼 대화 저장소를 지우지 않으며, 대행 슬롯은 바인딩을 유지한 채 대행 드라이버만 새로 연다.
   */
  async prepareIndependentTaskSession(projectId: string, roleKey: string, taskId: string): Promise<{ error: string | null }> {
    if (!/^TASK-\d{3}$/.test(taskId)) return { error: null };
    return this.inProject(projectId, async () => {
      try {
        if (this.deps.isStopped?.() === true) return { error: '긴급 정지(E-STOP) 중이라 배정을 보류했습니다.' };
        const project = await this.requireProject(projectId);
        const key = storageKey(project, { projectId, roleKey });
        if (key === null) return { error: '역할 슬롯을 찾을 수 없습니다.' };
        const role = project.roles?.[roleIndex(roleKey)];
        const slot = this.slots.get(slotId(key)) ?? (role === undefined ? null : this.slot(key, {
          cli: role.cli, role: role.rank, selection: { model: role.model, effort: role.effort },
        }, roleKey));
        if (slot === null) return { error: '역할 슬롯을 찾을 수 없습니다.' };
        const live = slot.chat !== null && slot.chat.state !== 'EXITED' ? slot.chat : null;
        if (live !== null && failoverSwapBlocked(live)) {
          return { error: `${CLI_NAME[slot.profile.cli]}가 이전 작업을 아직 진행 중입니다. 끝난 뒤 다시 배정해 주세요.` };
        }
        const saved = await this.deps.store.getSession(key.projectId, key.roleKey);
        const storedProvider = slot.failover !== null ? slot.failover.actingProviderSessionId : saved?.providerSessionId ?? null;
        if (live !== null && slot.lastIndependentTaskId === taskId) return { error: null };
        const prevIndependentTaskId = slot.lastIndependentTaskId;
        slot.lastIndependentTaskId = taskId;
        if (live === null && storedProvider === null) return { error: null };
        const divider = independentTaskDivider(taskId);
        const reuse = live === null ? null : { id: live.id, sequenceOffset: live.lastSeq };
        if (live !== null) {
          live.replacingDriver = true;
          await this.stopChat(slot, 'user-closed');
        }
        if (slot.failover !== null) slot.failover.actingProviderSessionId = null;
        else await this.deps.store.clearProviderRef(key.projectId, key.roleKey);
        try {
          const chat = await this.startAfterNotice(slot, project, null, reuse, divider);
          await this.kickoff(chat, project, saved?.kickoffSent === true);
          return { error: null };
        } catch (startError) {
          slot.lastIndependentTaskId = prevIndependentTaskId;
          if (slot.chat === null) this.emitSurface(slot, 'chat', null, null);
          throw startError;
        }
      } catch (error) {
        return { error: message(error) };
      }
    });
  }

  /** 인계 브리핑용 최근 대화 기록(저장소 페이지). */
  async recentItems(projectId: string, roleKey: string, limit: number) {
    const project = await this.deps.getProject(projectId);
    const key = project === null ? null : storageKey(project, { projectId, roleKey });
    if (key === null) return [];
    return (await this.deps.store.readPage(key.projectId, key.roleKey, null, Math.max(1, Math.min(limit, CHAT_STORE_LIMITS.pageItems)))).items;
  }

  /** TASK-100: 저장된 대행 기록 조회(주입이 없으면 null). 읽기 실패는 던진다 — 대행 여부를 모른 채 원래 AI로 열면 대행이 풀리기 때문이다. */
  private async lookupRestore(projectId: string, roleKey: string, role: { readonly rank: SessionRole; readonly cli: CliId }): Promise<FailoverRestoreInfo | null> {
    return this.deps.failoverRestore === undefined ? null : this.deps.failoverRestore(projectId, roleKey, role);
  }

  /** TASK-100: 대행 중이면 슬롯을 대행 AI로 여는 함수를, 아니면 null을 돌려준다. */
  private async actingReopener(slot: Slot, project: ChatProject, req: Request<'chat:open'>): Promise<(() => Promise<LiveChat>) | null> {
    const spec = project.roles?.[roleIndex(req.roleKey)];
    const role = { rank: spec?.rank ?? req.role, cli: spec?.cli ?? req.cli };
    if (slot.failover !== null) return () => this.reopenActing(slot, project, req.roleKey, role);
    const info = await this.lookupRestore(req.projectId, req.roleKey, role);
    return info === null ? null : () => this.restoreActing(slot, project, req, info);
  }

  /** TASK-100: 슬롯에 대행 정보가 남은 채 대행 드라이버가 끝났다 — 원래 AI로 슬쩍 돌아가지 않고 대행 AI로 다시 연다. */
  private async reopenActing(slot: Slot, project: ChatProject, roleKey: string, role: { readonly rank: SessionRole; readonly cli: CliId }): Promise<LiveChat> {
    const failover = slot.failover!;
    const resume = await this.resolveResume(slot, project, failover.actingProviderSessionId);
    const label = `🔄 권한대행 유지: ${CLI_NAME[slot.profile.cli]} 세션을 다시 열었습니다`;
    let chat: LiveChat;
    try {
      chat = await this.startAfterNotice(slot, project, resume, null, label);
    } catch (error) {
      if (resume === null || slot.chat !== null) throw error;
      chat = await this.startAfterNotice(slot, project, null, null, null);
    }
    if (!chat.resumed) {
      const info = await this.lookupRestore(slot.key.projectId, roleKey, role).catch(() => null);
      await this.deliverHandover(chat, await info?.buildBrief().catch(() => '') ?? '');
    }
    return chat;
  }

  /**
   * TASK-100(DEC-98): 재시작 뒤 저장된 대행 기록대로 슬롯을 대행 AI로 연다(Head·Body 공통).
   * - 슬롯의 대행 정보(원래 프로필·원래 공급자 세션 ID)를 채우고 대행 프로필로 시작한다. 대행 공급자 세션 ID가 있으면 이어가기를, 없거나 실패하면 새 세션 + 인계 브리프.
   * - 시작이 실패해도 서비스 상태·저장 기록은 `acting` 그대로다: 슬롯만 원래 상태로 되돌려 두고(대행 정보 없음) 오류를 알리며 최소 간격 뒤 다시 시도한다.
   */
  private async restoreActing(slot: Slot, project: ChatProject, req: Request<'chat:open'>, info: FailoverRestoreInfo): Promise<LiveChat> {
    const retryKey = slotId(slot.key);
    const nowMs = (this.deps.now ?? (() => new Date()))().getTime();
    const failedAt = this.restoreFailures.get(retryKey);
    if (failedAt !== undefined && nowMs - failedAt < RESTORE_RETRY_MS) {
      throw new Error('권한대행 복원에 실패했습니다. 대행 상태는 유지되며 잠시 뒤 다시 열면 재시도합니다.');
    }
    const originalProfile = this.profile(req);
    // 대행 취임 때 사용자가 G-19 동의를 했거나(사용자 취임) 초고비용이 아니었다(자동 취임: 항상 초고비용 제외). 저장 기록이 있다는 것이 그 증거다.
    const actingProfile = this.profile({ cli: info.actingCli, role: req.role, selection: info.actingModel, allowHighCost: true });
    this.assertLaunchAllowed(actingProfile);
    const saved = await this.deps.store.getSession(slot.key.projectId, slot.key.roleKey);
    const originalProviderSessionId = saved?.cli === originalProfile.cli ? saved.providerSessionId : null;
    slot.failover = { originalProfile, originalProviderSessionId, actingSessionKey: info.actingSessionKey, actingProviderSessionId: null };
    slot.profile = actingProfile;
    // 디스크의 원문이 아니라 정규화된 선택값을 보인다.
    const shown = actingProfile.selection;
    const label = `🔄 재시작 뒤 권한대행 복원: ${CLI_NAME[originalProfile.cli]} → ${CLI_NAME[info.actingCli]}${shown ? ` (${shown.model}${shown.effort ? ` + ${shown.effort}` : ''})` : ''}`;
    let chat: LiveChat;
    try {
      const resume = await this.resolveResume(slot, project, info.actingProviderSessionId);
      try {
        chat = await this.startAfterNotice(slot, project, resume, null, label);
      } catch (error) {
        if (resume === null || slot.chat !== null) throw error;
        chat = await this.startAfterNotice(slot, project, null, null, null);
      }
    } catch (error) {
      // 정지까지 실패해 대행 드라이버가 아직 떠 있으면 슬롯의 대행 정보를 그대로 둔다(원래 AI 프로필로 되돌리면 구동 AI와 어긋난다).
      if (slot.chat === null || slot.chat.state === 'EXITED') {
        slot.profile = originalProfile;
        slot.failover = null;
      }
      const firstFailure = !this.restoreFailures.has(retryKey);
      // 느린 실패여도 간격은 실패한 시각 기준으로 센다.
      this.restoreFailures.set(retryKey, (this.deps.now ?? (() => new Date()))().getTime());
      this.audit({ action: 'failover-swap', projectId: slot.key.projectId, cli: info.actingCli, rank: originalProfile.role, ok: false, reason: 'restart-restore-failed' });
      // 알림은 연속 실패에서 한 번만 남긴다(재시도마다 쌓이지 않게).
      if (firstFailure) {
        const at = (this.deps.now ?? (() => new Date()))().toISOString();
        await this.deps.store.appendItem(slot.key.projectId, slot.key.roleKey, {
          kind: 'notice', id: `failover:${randomUUID()}`, at, level: 'warning',
          text: `⚠️ 재시작 뒤 권한대행 복원 실패: 대행 상태는 유지됩니다. 잠시 뒤 다시 열면 재시도합니다. (${CLI_NAME[info.actingCli]})`,
        }).catch(() => undefined);
      }
      throw new Error(`권한대행 복원에 실패했습니다. 대행 상태는 유지되며 잠시 뒤 다시 열면 재시도합니다. (${message(error)})`);
    }
    this.restoreFailures.delete(retryKey);
    this.audit({ action: 'failover-swap', projectId: slot.key.projectId, cli: info.actingCli, rank: originalProfile.role, reason: 'restart-restore', resumed: chat.resumed });
    if (!chat.resumed) await this.deliverHandover(chat, await info.buildBrief().catch(() => ''));
    return chat;
  }

  /**
   * DEC-56 · DEC-53: 같은 역할 슬롯(roleKey)과 대화 타임라인을 유지한 채 드라이버·모델만 대행 AI로 갈아끼운다.
   * - 원래 드라이버의 providerSessionId는 슬롯에 보존하고, 대행 providerSessionId는 저장소에 쓰지 않는다(타 부서 세션과 100% 분리).
   * - G-19: allowHighCost가 없으면 초고비용 선택으로는 시작하지 않는다.
   * - 같은 AI 요청은 멱등이다. 대행 간 교체는 명시적으로 요청한 경우에만 처리한다.
   */
  swapDriverInPlace(projectId: string, roleKey: string, opts: {
    readonly cli: CliId;
    readonly selection: ModelSelection | null;
    readonly actingSessionKey: string;
    readonly handoverBrief: string;
    readonly allowHighCost?: boolean;
    readonly replaceActing?: boolean;
  }): Promise<InPlaceSwapResult> {
    // 모델 변경이 프로젝트 큐를 점유 중이면 완료를 기다리기 전에 예약으로 응답한다.
    // 실제 종료 직전에는 큐 안에서 슬롯과 상태를 다시 확인한다.
    if (opts.replaceActing === true) {
      const slot = this.findSlot(projectId, roleKey);
      const live = slot?.chat;
      if (slot?.failover != null && slot.profile.cli !== opts.cli && slot.failover.originalProfile.cli !== opts.cli
          && live != null && live.state !== 'EXITED' && failoverSwapBlocked(live)) {
        return Promise.resolve({ ok: false, sessionId: live.id, error: FAILOVER_SWAP_BUSY, pending: true });
      }
    }
    return this.inProject(projectId, async () => {
      try {
        const project = await this.requireProject(projectId);
        const key = storageKey(project, { projectId, roleKey });
        if (key === null) return { ok: false, sessionId: null, error: '역할 슬롯을 찾을 수 없습니다.' };
        const role = project.roles?.[roleIndex(roleKey)];
        const slot = this.slots.get(slotId(key)) ?? (role === undefined ? null : this.slot(key, {
          cli: role.cli, role: role.rank, selection: { model: role.model, effort: role.effort },
        }, roleKey));
        if (slot === null) return { ok: false, sessionId: null, error: '역할 슬롯을 찾을 수 없습니다.' };
        const priorFailover = slot.failover;
        const prior = slot.profile;
        if (priorFailover !== null && prior.cli === opts.cli && slot.chat !== null && slot.chat.state !== 'EXITED') {
          return { ok: true, sessionId: slot.chat.id, error: null };
        }
        if (priorFailover !== null && opts.replaceActing !== true) {
          return { ok: false, sessionId: null, error: '이미 다른 AI가 권한대행 중입니다.' };
        }
        if (opts.cli === (priorFailover?.originalProfile.cli ?? prior.cli)) {
          return { ok: false, sessionId: null, error: '원래 AI와 같은 AI로는 대행할 수 없습니다.' };
        }
        if (opts.cli === prior.cli) return { ok: false, sessionId: null, error: '선택한 AI가 이미 권한대행 중입니다.' };
        if (this.terminalInfo(slot) !== null) return { ok: false, sessionId: null, error: '비상 터미널 사용 중에는 권한대행으로 전환할 수 없습니다.' };
        const profile = this.profile({ cli: opts.cli, role: slot.profile.role, selection: opts.selection, allowHighCost: opts.allowHighCost });
        this.assertLaunchAllowed(profile);
        // 비동기 조회는 상태 검사보다 먼저: 검사와 드라이버 정지 사이에 await가 없어야 그 틈에 들어온 사용자 턴을 끊지 않는다.
        const saved = await this.deps.store.getSession(key.projectId, key.roleKey);
        const live = slot.chat !== null && slot.chat.state !== 'EXITED' ? slot.chat : null;
        if (live !== null && failoverSwapBlocked(live)) {
          return { ok: false, sessionId: live.id, error: FAILOVER_SWAP_BUSY,
            ...(priorFailover !== null ? { pending: true } : {}) };
        }
        const previousProviderSessionId = live?.resumable ? live.providerSessionId
          : priorFailover !== null ? priorFailover.actingProviderSessionId
          : saved?.cli === prior.cli ? saved.providerSessionId : null;
        const reuse = live === null ? null : { id: live.id, sequenceOffset: live.lastSeq };
        const priorHandover = slot.pendingHandover;
        if (live !== null) {
          live.replacingDriver = true;
          await this.stopChat(slot, 'model-switch');
        }
        slot.pendingHandover = null;
        slot.failover = {
          originalProfile: priorFailover?.originalProfile ?? prior,
          originalProviderSessionId: priorFailover === null ? previousProviderSessionId : priorFailover.originalProviderSessionId,
          actingSessionKey: opts.actingSessionKey,
          actingProviderSessionId: null,
        };
        slot.profile = profile;
        const transition = priorFailover === null ? '권한대행 전환' : '대행 간 전환';
        const label = `🔄 ${transition}: ${CLI_NAME[prior.cli]} → ${CLI_NAME[opts.cli]}${opts.selection ? ` (${opts.selection.model}${opts.selection.effort ? ` + ${opts.selection.effort}` : ''})` : ''}`;
        let chat: LiveChat;
        try {
          chat = await this.startAfterNotice(slot, project, null, reuse, label);
        } catch (error) {
          // 최초 취임은 원래 AI, 대행 간 교체는 직전 대행 AI를 같은 세션으로 복구한다.
          slot.profile = prior;
          slot.failover = priorFailover;
          slot.pendingHandover = priorHandover;
          if (reuse !== null) {
            try {
              const resume = await this.resolveResume(slot, project, previousProviderSessionId);
              const recovery = { id: reuse.id, sequenceOffset: reuse.sequenceOffset + SEQ_RECOVERY_GAP };
              const previous = priorFailover === null ? '원래 AI' : '기존 대행 AI';
              try {
                await this.startAfterNotice(slot, project, resume, recovery, `⚠️ ${transition} 실패: ${previous}(${CLI_NAME[prior.cli]}) 유지`);
              } catch (resumeError) {
                if (priorFailover === null || resume === null || slot.chat !== null) throw resumeError;
                slot.pendingHandover = priorHandover;
                await this.startAfterNotice(slot, project, null, { ...recovery, sequenceOffset: recovery.sequenceOffset + SEQ_RECOVERY_GAP }, null);
              }
            } catch {
              this.audit({ action: 'failover-swap-recover-failed', projectId, cli: prior.cli });
              if (slot.chat === null) this.emitSurface(slot, 'chat', null, null);
              if (priorFailover !== null) {
                return { ok: false, sessionId: null, error: `${message(error)} 기존 대행 AI를 다시 열지 못했습니다.` };
              }
            }
          }
          if (priorFailover !== null) return { ok: false, sessionId: slot.chat?.id ?? null, error: message(error) };
          throw error;
        }
        this.audit({ action: 'failover-swap', projectId, cli: opts.cli, rank: prior.role,
          ...(priorFailover === null ? {} : { from: prior.cli, reason: transition }) });
        await this.deliverHandover(chat, opts.handoverBrief);
        return { ok: true, sessionId: chat.id, error: null };
      } catch (error) {
        return { ok: false, sessionId: null, error: message(error) };
      }
    });
  }

  /**
   * DEC-56: 대행 드라이버를 끄고 보존한 원래 providerSessionId로 원래 AI를 --resume 복구한다.
   * 대행 턴이 BUSY · 승인 대기이면 절대 끊지 않고 'pending'을 돌려준다(호출자가 IDLE_PROMPT에서 다시 부른다).
   */
  restoreOriginalDriverInPlace(projectId: string, roleKey: string, opts: { readonly returnBrief: string; readonly force?: boolean }): Promise<InPlaceRestoreResult> {
    return this.inProject(projectId, async () => {
      try {
        const slot = this.findSlot(projectId, roleKey);
        if (slot === null || slot.failover === null) return { status: 'not-acting', sessionId: null, error: null };
        // 비동기 조회는 상태 검사보다 먼저(검사 ~ 정지 사이 await 없음).
        const project = await this.requireProject(projectId);
        // await 사이에 다른 작업이 대행을 풀었을 수 있으므로 다시 읽는다.
        const failover: SlotFailover | null = this.findSlot(projectId, roleKey)?.failover ?? null;
        if (failover === null) return { status: 'not-acting', sessionId: null, error: null };
        const live = slot.chat !== null && slot.chat.state !== 'EXITED' ? slot.chat : null;
        if (live !== null && (live.approvals.size > 0 || live.sending || live.changing || live.compacting || switchBlock(live.state) !== null)) {
          return { status: 'pending', sessionId: live.id, error: null };
        }
        const actingProfile = slot.profile;
        const actingCli = slot.profile.cli;
        const reuse = live === null ? null : { id: live.id, sequenceOffset: live.lastSeq };
        if (live !== null) {
          live.replacingDriver = true;
          await this.stopChat(slot, 'failover-return');
        }
        slot.profile = failover.originalProfile;
        slot.failover = null;
        const resume = await this.resolveResume(slot, project, failover.originalProviderSessionId);
        const label = `✅ 원래 AI 복귀: ${CLI_NAME[slot.profile.cli]}`;
        let chat: LiveChat;
        try {
          try {
            chat = await this.startAfterNotice(slot, project, resume, reuse, label);
          } catch (error) {
            if (resume === null || slot.chat !== null) throw error;
            chat = await this.startAfterNotice(slot, project, null, reuse === null ? null : { id: reuse.id, sequenceOffset: reuse.sequenceOffset + SEQ_RECOVERY_GAP }, null);
          }
        } catch (error) {
          // 원래 AI를 다시 띄우지 못하면 대행 상태로 되돌리고 대행 드라이버를 이어서 연다(지휘 공백 방지).
          slot.profile = actingProfile;
          slot.failover = failover;
          if (reuse !== null) {
            try {
              const actingResume = await this.resolveResume(slot, project, failover.actingProviderSessionId);
              await this.startAfterNotice(slot, project, actingResume, { id: reuse.id, sequenceOffset: reuse.sequenceOffset + SEQ_RECOVERY_GAP * 2 },
                `⚠️ 원대복귀 실패: ${CLI_NAME[actingCli]} 권한대행 유지`);
            } catch {
              this.audit({ action: 'failover-return-recover-failed', projectId });
              if (slot.chat === null) this.emitSurface(slot, 'chat', null, null);
            }
          }
          throw error;
        }
        this.audit({ action: 'failover-return', projectId, cli: slot.profile.cli, from: actingCli, resumed: chat.resumed });
        await this.deliverHandover(chat, opts.returnBrief);
        return { status: 'returned', sessionId: chat.id, error: null };
      } catch (error) {
        return { status: 'error', sessionId: null, error: message(error) };
      }
    });
  }

  async interrupt(sessionId: string): Promise<Response<'chat:interrupt'>> {
    const chat = this.sessions.get(sessionId);
    if (chat === undefined || chat.changing || (chat.state !== 'BUSY' && chat.approvals.size === 0 && !chat.sending)) {
      return { interrupted: false };
    }
    await chat.driver.interrupt();
    return { interrupted: true };
  }

  async close(sessionId: string): Promise<Response<'chat:close'>> {
    const chat = this.sessions.get(sessionId);
    if (chat === undefined) return { closed: false };
    return this.inProject(chat.slot.key.projectId, async () => {
      if (chat.slot.chat?.id !== sessionId || chat.slot.chat.state === 'EXITED') return { closed: false };
      await this.stopChat(chat.slot, 'user-closed');
      return { closed: true };
    });
  }

  async undo(req: Request<'chat:undo'>): Promise<Response<'chat:undo'>> {
    return this.inProject(req.projectId, async () => {
      const page = (key: ChatSessionKey) => this.deps.store.readPage(key.projectId, key.roleKey, null, CHAT_STORE_LIMITS.initialItems);
      const project = await this.deps.getProject(req.projectId);
      const key = project === null ? null : storageKey(project, req);
      if (project === null || key === null) {
        return { ok: false, restoredText: null, revertedFiles: [], items: [], hasMore: false, error: '역할 세션을 찾을 수 없습니다.' };
      }
      const slot = this.slots.get(slotId(key));
      const live = slot?.chat;
      if (live && live.state !== 'EXITED' && (live.state === 'BUSY' || live.state === 'AWAITING_USER_TUI' || live.state === 'SWITCHING_MODEL' || live.sending)) {
        const stored = await page(key);
        return { ok: false, restoredText: null, revertedFiles: [], ...stored, error: '턴 진행 중이거나 승인 대기 중에는 되돌릴 수 없습니다.' };
      }
      if (live) await live.writes;
      const target = req.targetTurnId;
      // DEC-53: targetTurnId가 있으면 그 사용자 메시지부터 이후 모든 턴을 되돌린다(없으면 직전 1턴).
      let undone: { readonly undone: boolean; readonly turnId: string | null; readonly restoredText: string | null; readonly turnIds: readonly string[] };
      if (this.deps.store.undoToTurn) {
        undone = await this.deps.store.undoToTurn(key.projectId, key.roleKey, target);
      } else if (this.deps.store.undoLastTurn && target === undefined) {
        const last = await this.deps.store.undoLastTurn(key.projectId, key.roleKey);
        undone = { ...last, turnIds: last.turnId === null ? [] : [last.turnId] };
      } else {
        const stored = await page(key);
        return { ok: false, restoredText: null, revertedFiles: [], ...stored, error: '되돌리기 저장소가 준비되지 않았습니다.' };
      }
      if (!undone.undone) {
        const stored = await page(key);
        const error = target === undefined ? '되돌릴 직전 사용자 턴이 없습니다.' : '되돌릴 사용자 메시지를 찾지 못했습니다(이미 지워졌거나 오래된 기록입니다).';
        return { ok: false, restoredText: null, revertedFiles: [], ...stored, error };
      }
      const revertedFiles: string[] = [];
      if (req.revertFiles && slot) {
        const rolled = new Set(undone.turnIds);
        // 최근 턴부터 거꾸로 복원해야 여러 턴이 같은 파일을 고쳤을 때 가장 이른 원본이 최종으로 남는다.
        const targets = slot.checkpoints.filter((c) => rolled.has(c.turnId)).reverse();
        for (let i = slot.checkpoints.length - 1; i >= 0; i -= 1) {
          const cp = slot.checkpoints[i];
          if (cp && rolled.has(cp.turnId)) slot.checkpoints.splice(i, 1);
        }
        const canonicalRoot = targets.length === 0 ? null : await realpath(project.dirPath).catch(() => null);
        if (canonicalRoot !== null) {
          for (const cp of targets) {
            for (const [absPath, original] of cp.backups) {
              const rel = path.relative(canonicalRoot, absPath);
              if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue;
              // 심볼릭 링크·정션을 따라 워크스페이스 밖에 쓰거나 지우지 않는다(대상·실제 상위 폴더 재검사).
              if (!await this.safeRestoreTarget(canonicalRoot, absPath)) {
                this.audit({ action: 'undo-file-skipped', projectId: req.projectId });
                continue;
              }
              try {
                if (original !== null) {
                  await mkdir(path.dirname(absPath), { recursive: true });
                  await writeFile(absPath, original);
                } else {
                  await rm(absPath, { force: true });
                }
                const shown = rel.replace(/\\/g, '/');
                if (!revertedFiles.includes(shown)) revertedFiles.push(shown);
              } catch {
                // 개별 파일 복구 실패는 감사만 남기고 나머지 복구를 이어간다.
                this.audit({ action: 'undo-file-failed', projectId: req.projectId });
              }
            }
          }
        }
      }
      const stored = await page(key);
      this.audit({ action: 'undo', projectId: req.projectId, revertFiles: req.revertFiles, revertedCount: revertedFiles.length, turns: undone.turnIds.length });
      return { ok: true, restoredText: undone.restoredText, revertedFiles, ...stored, error: null };
    });
  }

  newChat(key: ChatSessionKey): Promise<Response<'chat:new'>> {
    return this.inProject(key.projectId, async () => {
      try {
        const project = await this.requireProject(key.projectId);
        const stored = storageKey(project, key);
        if (stored === null) return { sessionId: null, error: '역할 세션을 찾을 수 없습니다.' };
        const existing = this.slots.get(slotId(stored));
        if (existing?.failover) return { sessionId: null, error: ACTING_NEW_CHAT_BLOCK };
        const role = project.roles?.[roleIndex(key.roleKey)];
        // TASK-100: 재시작 직후(슬롯에 대행 정보가 아직 없어도) 저장된 대행 기록이 있으면 새 대화로 원래 AI로 돌아가지 않는다.
        if (role !== undefined && (existing?.chat == null || existing.chat.state === 'EXITED') && await this.lookupRestore(key.projectId, key.roleKey, role) !== null) {
          return { sessionId: null, error: ACTING_NEW_CHAT_BLOCK };
        }
        if (existing !== undefined && role !== undefined) {
          const sameModel =
            existing.profile.cli === role.cli &&
            existing.profile.selection?.model === role.model &&
            existing.profile.selection?.effort === role.effort;
          existing.profile = {
            cli: role.cli,
            role: role.rank,
            selection: { model: role.model, effort: role.effort },
            allowHighCost: sameModel ? existing.profile.allowHighCost : false,
          };
          existing.displayRoleKey = key.roleKey;
        }
        const slot = existing ?? (role === undefined ? null : this.slot(stored, {
          cli: role.cli, role: role.rank, selection: { model: role.model, effort: role.effort },
        }, key.roleKey));
        if (slot === null) return { sessionId: null, error: '역할 세션을 찾을 수 없습니다.' };
        this.assertLaunchAllowed(slot.profile);
        await this.stopTerminal(slot);
        await this.stopChat(slot, 'new-chat');
        await this.reset(slot);
        const chat = await this.startChat(slot, project, null);
        const saved = await this.deps.store.getSession(stored.projectId, stored.roleKey);
        await this.kickoff(chat, project, saved?.kickoffSent === true);
        return { sessionId: chat.id, error: null };
      } catch (error) {
        return { sessionId: null, error: message(error) };
      }
    });
  }

  async setPermissionMode(sessionId: string, mode: ChatPermissionMode): Promise<Response<'chat:set-permission-mode'>> {
    const chat = this.sessions.get(sessionId);
    if (chat === undefined) return { ok: false };
    return this.inProject(chat.slot.key.projectId, async () => {
      const live = this.sessions.get(sessionId);
      if (live === undefined) return { ok: false };
      const ok = await live.driver.setPermissionMode(mode);
      if (ok) {
        live.slot.permissionMode = mode;
        if (mode !== 'proactive') this.revealSessionApprovals(live, 'session-changed');
      }
      return { ok };
    });
  }

  /**
   * TASK-336(DEC-495): 같은 프로젝트의 실행 중 세션 전부(Head·전 Body·권한대행 슬롯)에 권한 모드를 일괄 적용한다.
   * 다른 프로젝트 세션은 건드리지 않는다. 종료(EXITED)된 세션은 대상이 아니다. 대상이 0개여도 빈 목록을 돌려준다.
   * 사용자 클릭 IPC(`project:set-permission-mode` 등)에서만 호출한다.
   */
  async setProjectPermissionMode(
    projectId: string,
    mode: ChatPermissionMode,
  ): Promise<{ readonly updatedSessionIds: readonly string[]; readonly failedSessionIds: readonly string[] }> {
    const targets = [...this.sessions.entries()]
      .filter(([, chat]) => chat.slot.key.projectId === projectId && chat.state !== 'EXITED')
      .map(([sessionId]) => sessionId);
    const updatedSessionIds: string[] = [];
    const failedSessionIds: string[] = [];
    for (const sessionId of targets) {
      const ok = await this.setPermissionMode(sessionId, mode).then(result => result.ok, () => false);
      (ok ? updatedSessionIds : failedSessionIds).push(sessionId);
    }
    return { updatedSessionIds, failedSessionIds };
  }

  getSessionCommands(sessionId: string): Response<'chat:commands'> {
    const chat = this.sessions.get(sessionId);
    if (chat === undefined) return { commands: [], compactSupported: false };
    return {
      commands: chat.availableCommands,
      compactSupported: typeof chat.driver.compactContext === 'function',
    };
  }

  async compactSession(sessionId: string, instructions?: string): Promise<Response<'chat:compact'>> {
    const empty = { ok: false, compacted: false, preTokens: null, postTokens: null, error: 'not-started' as string | null };
    const chat = this.sessions.get(sessionId);
    if (chat === undefined || chat.state === 'EXITED') return { ...empty, error: chat === undefined ? 'not-started' : 'exited' };
    if (typeof chat.driver.compactContext !== 'function') return { ...empty, error: 'unsupported' };
    if (chat.approvals.size > 0) return { ...empty, error: 'awaiting-approval' };
    if (chat.state === 'STARTING') return empty;
    if (chat.changing || chat.replacingDriver || chat.sending || chat.compacting || chat.state !== 'IDLE_PROMPT') {
      return { ...empty, error: 'busy' };
    }
    return this.runCompact(chat, instructions, false);
  }

  async decideApproval(sessionId: string, approvalId: string, decision: ApprovalDecision, origin: 'user-click'): Promise<boolean> {
    if (origin !== 'user-click') return false;
    const chat = this.sessions.get(sessionId);
    if (chat === undefined || chat.changing || !chat.approvals.has(approvalId) || chat.decidingApprovals.has(approvalId)) return false;
    const held = chat.hiddenApprovals.get(approvalId);
    if (held) this.approvalReviews.discard(chat, approvalId);
    const forgetAttempt = this.trackApprovalDecision(chat, approvalId, decision, origin);
    let ok = false;
    try {
      ok = await chat.driver.decideApproval(approvalId, decision, origin);
      this.audit({ action: 'approval-decide', gateId: 'G-03', sessionId, approvalId, decision, ok, route: 'user',
        ...(ok ? { decidedBy: origin } : {}) });
      if (!ok && held) this.revealApproval(chat, held, 'error');
      return ok;
    } catch (error) {
      if (held) this.revealApproval(chat, held, 'error');
      throw error;
    } finally {
      if (!ok) forgetAttempt();
    }
  }

  /**
   * TASK-118 REQ-4: 임시 장치 원격 승인의 유일한 결정 경로(DEC-133 · DEC-139).
   * 원격 승인 서비스가 카드·결정마다 만든 일회용 토큰이 있어야 하고, 허용 1회·거절만 받는다(허용 세션·취소·만료는 원격 불가).
   * 드라이버에는 클릭과 같은 출처로 넘기므로 드라이버의 출처 검사는 그대로이고, 감사에만 원격 출처가 남는다.
   * 모델 입력·출력으로는 토큰을 만들 수 없으므로 이 경로가 열리지 않는다.
   */
  async decideRemoteApproval(sessionId: string, approvalId: string, decision: ApprovalDecision, token: unknown, turnId?: string): Promise<boolean> {
    if (decision !== 'allow-once' && decision !== 'deny') return false;
    if (this.approvalsStopped()) return false;
    if (!consumeRemoteApprovalToken(token, { sessionId, approvalId, decision })) return false;
    const chat = this.sessions.get(sessionId);
    if (chat === undefined || chat.changing || !chat.approvals.has(approvalId) || chat.decidingApprovals.has(approvalId)) return false;
    // 요청을 연 뒤 같은 번호가 새 턴의 다른 카드로 재사용됐다면(해결·턴 종료 알림이 늦게 도착하는 사이) 결정하지 않는다.
    if (turnId !== undefined && chat.approvals.get(approvalId) !== turnId) return false;
    const held = chat.hiddenApprovals.get(approvalId);
    if (held) this.approvalReviews.discard(chat, approvalId);
    const forgetAttempt = this.trackApprovalDecision(chat, approvalId, decision, 'user-click');
    let ok = false;
    try {
      ok = await chat.driver.decideApproval(approvalId, decision, 'user-click');
      this.audit({ action: 'approval-decide', gateId: 'G-03', sessionId, approvalId, decision, ok, route: 'user',
        ...(ok ? { decidedBy: 'remote-approval' } : {}) });
      if (!ok && held) this.revealApproval(chat, held, 'error');
      return ok;
    } catch (error) {
      if (held) this.revealApproval(chat, held, 'error');
      throw error;
    } finally {
      if (!ok) forgetAttempt();
    }
  }

  modelContext(sessionId: string): { readonly cli: CliId; readonly selection: ModelSelection | null; readonly state: SessionState } | null {
    const chat = this.sessions.get(sessionId);
    if (chat === undefined) return null;
    return { cli: chat.slot.profile.cli, selection: chat.slot.profile.selection, state: chat.state };
  }

  private identify(slot: Slot): ChatSessionIdentity {
    return { projectId: slot.key.projectId, roleKey: slot.displayRoleKey, cli: slot.profile.cli, rank: slot.profile.role };
  }

  sessionIdentity(sessionId: string): ChatSessionIdentity | null {
    const slot = this.sessions.get(sessionId)?.slot ?? this.terminals.get(sessionId);
    return slot === undefined ? null : this.identify(slot);
  }

  activitySessions() {
    const active = [...this.sessions.values()].filter(chat => chat.state !== 'EXITED')
      .map(chat => ({ ...this.identify(chat.slot), state: chat.state, approvalCount: this.visibleApprovals(chat) }));
    for (const slot of this.terminals.values()) {
      const terminal = this.terminalInfo(slot);
      if (terminal !== null) active.push({
        ...this.identify(slot), state: terminal.state, approvalCount: terminal.state === 'AWAITING_USER_TUI' ? 1 : 0,
      });
    }
    return active;
  }

  chainSessions(projectId: string): Pick<SessionInfo, 'id' | 'cli' | 'role' | 'state' | 'selection'>[] {
    return [...this.sessions.values()].filter((chat) => chat.slot.key.projectId === projectId && !chat.changing)
      .map(({ id, state, slot: { profile: { cli, role, selection } } }) => ({ id, state, cli, role, selection }));
  }

  async setModel(sessionId: string, selection: ModelSelection, approval: ModelChangeApproval): Promise<boolean> {
    const current = this.sessions.get(sessionId);
    if (current === undefined) return false;
    return this.inProject(current.slot.key.projectId, async () => {
      const chat = this.sessions.get(sessionId);
      if (chat !== current || chat.state !== 'IDLE_PROMPT' || chat.approvals.size > 0 || chat.sending || chat.changing || chat.replacingDriver) return false;
      const slot = chat.slot;
      const normalized = normalizeSelection(slot.profile.cli, selection);
      if (normalized === null) return false;
      const from = slot.profile.selection;
      if (from?.model === normalized.model && from.effort === normalized.effort) return true;
      if (approval !== 'user-click' && requiresHighCostApproval(slot.profile.cli, from, normalized)) {
        throw new Error('초고비용 모델·추론 수준 승격에는 사용자 클릭 승인이 필요합니다(G-19).');
      }
      chat.changing = true;
      try {
        if (await chat.driver.setModel(normalized, approval)) {
          slot.profile = { ...slot.profile, selection: normalized, allowHighCost: approval === 'user-click' || slot.profile.allowHighCost };
          await this.persistBinding(chat);
          return true;
        }
        if (chat.driver.capabilities.liveEffortSwitch || normalized.effort === null || normalized.effort === from?.effort) return false;
        const profile = { ...slot.profile, selection: normalized, allowHighCost: approval === 'user-click' || slot.profile.allowHighCost };
        this.assertLaunchAllowed(profile);
        const project = await this.requireProject(slot.key.projectId);
        const resume = chat.resumable ? chat.providerSessionId : null;
        chat.replacingDriver = true;
        await this.stopChat(slot, 'model-switch');
        const prevProfile = slot.profile;
        slot.profile = profile;
        try {
          await this.startChat(slot, project, resume, { id: sessionId, sequenceOffset: chat.lastSeq });
        } catch (error) {
          slot.profile = prevProfile;
          this.emitSurface(slot, 'chat', null, null);
          throw error;
        }
        return true;
      } finally {
        chat.changing = false;
        if (chat.slot.profile.role === 'Body' && chat.state === 'IDLE_PROMPT' && !chat.replacingDriver
            && this.sessions.get(sessionId) === chat) this.deps.onDispatchReady?.(this.identify(chat.slot));
      }
    });
  }

  switchSurface(req: Request<'chat:surface-switch'>): Promise<Response<'chat:surface-switch'>> {
    return this.inProject(req.projectId, async () => {
      const reject = (reason: 'busy' | 'awaiting-approval' | 'no-session' | 'failed'): Response<'chat:surface-switch'> =>
        ({ ok: false, sessionId: null, reason });
      const project = await this.deps.getProject(req.projectId);
      const key = project === null ? null : storageKey(project, req);
      if (project === null || key === null) return reject('no-session');
      const slot = this.slots.get(slotId(key));
      if (slot === undefined) return reject('no-session');
      // 대행 드라이버는 비상 터미널로 옮기지 않는다(원래 AI 대화 ID 격리 유지).
      if (slot.failover !== null) return reject('failed');
      const terminal = this.terminalInfo(slot);
      const chat = slot.chat?.state !== 'EXITED' ? slot.chat : null;
      if (chat === null && terminal === null) return reject(slot.terminalKillFailed ? 'failed' : 'no-session');
      const sameId = req.to === 'chat' ? chat?.id : terminal?.id;
      if (sameId !== undefined) return { ok: true, sessionId: sameId, reason: null };
      const state = chat?.state ?? terminal?.state ?? 'EXITED';
      const blocked = chat && chat.approvals.size > 0 ? 'awaiting-approval' : (chat?.sending || chat?.compacting) ? 'busy' : switchBlock(state);
      if (blocked !== null) return reject(blocked);
      if (chat !== null) chat.changing = true;
      try {
        if (terminal !== null && chat === null) {
          const resume = isProviderSessionId(terminal.sessionRef) ? terminal.sessionRef : null;
          const handoff = await this.resolveResume(slot, project, resume);
          await this.stopTerminal(slot);
          const started = await this.startChat(slot, project, handoff);
          const saved = await this.deps.store.getSession(key.projectId, key.roleKey);
          await this.kickoff(started, project, saved?.kickoffSent === true);
          return { ok: true, sessionId: started.id, reason: null };
        }
        const resume = chat?.resumable ? chat.providerSessionId : null;
        await this.stopChat(slot, 'surface-switch');
        const started = this.startTerminal(slot, project, resume);
        return { ok: true, sessionId: started.id, reason: null };
      } catch {
        if (chat !== null) chat.changing = false;
        return reject('failed');
      }
    });
  }

  createTerminal(projectId: string, req: Request<'session:create'>): Promise<Response<'session:create'>> {
    return this.inProject(projectId, async () => {
      const project = await this.requireProject(projectId);
      const registeredRole = project.roles?.findIndex((role) => role.cli === req.cli && role.rank === req.role) ?? -1;
      const displayRoleKey = req.roleKey ?? `role-${registeredRole < 0 ? (req.role === 'Head' ? 0 : 1) : registeredRole}`;
      const key = storageKey(project, { projectId, roleKey: displayRoleKey });
      const configured = project.roleKeys === undefined ? undefined : project.roles?.[roleIndex(displayRoleKey)];
      if (key === null || (configured && (configured.cli !== req.cli || configured.rank !== req.role))) {
        throw new Error('역할 설정이 변경되었습니다. 프로젝트를 새로 고침하세요.');
      }
      const slot = this.slot(key, req, displayRoleKey);
      // TASK-100: 대행 중인 역할은 원래 AI의 비상 터미널로 대행을 우회해 열 수 없다.
      const spec = project.roles?.[roleIndex(displayRoleKey)];
      if (slot.failover !== null || await this.lookupRestore(projectId, displayRoleKey, { rank: spec?.rank ?? req.role, cli: spec?.cli ?? req.cli }) !== null) {
        throw new Error('권한대행 중에는 비상 터미널을 열 수 없습니다. 먼저 원래 AI로 복귀하세요.');
      }
      if (slot.chat !== null && slot.chat.state !== 'EXITED') throw new Error('터미널 면으로 전환한 뒤 세션을 시작하세요.');
      const running = this.terminalInfo(slot);
      if (running !== null) return { sessionId: running.id, resumed: running.sessionRef !== null };
      await this.stopTerminal(slot);
      slot.profile = this.profile(req);
      this.assertLaunchAllowed(slot.profile);
      const saved = await this.deps.store.getSession(projectId, key.roleKey);
      const resume = req.resumeMode === 'auto' && saved?.cli === req.cli ? await this.resolveResume(slot, project, saved.providerSessionId) : null;
      const terminal = this.startTerminal(slot, project, resume);
      return { sessionId: terminal.id, resumed: resume !== null };
    });
  }

  onTerminalState(sessionId: string, state: SessionState): void {
    const slot = this.terminals.get(sessionId);
    if (slot === undefined) return;
    this.emitSurface(slot, 'terminal', sessionId, state);
  }

  onTerminalKillFailure(sessionId: string): void {
    const slot = this.terminals.get(sessionId);
    if (slot !== undefined) slot.terminalKillFailed = true;
  }

  previewRoots(projectId: string): string[] {
    const roots = [...this.slots.values()].flatMap((slot) => slot.key.projectId === projectId && slot.brainDir !== null ? [slot.brainDir] : []);
    return [...new Set(roots)].filter((root) => {
      try {
        const expected = path.join(realpathSync(this.deps.homeDir), path.relative(this.deps.homeDir, root));
        return path.relative(expected, realpathSync(root)) === '';
      } catch {
        return false;
      }
    });
  }

  /**
   * TASK-515: API 토큰 모드·한도 소진 상태가 바뀐 뒤 지정 CLI의 유휴 세션만 안전 종료한다.
   * 진행 중(busy)·승인 대기 세션은 절대 중단하지 않으며, 실제로 닫힌 세션 수를 반환한다.
   */
  async resetIdleSessionsForCli(cli: AnyCliId): Promise<number> {
    if (this.disposed) return 0;
    const candidates = [...this.sessions.values()].filter(
      (chat) => chat.slot.profile.cli === cli && chat.state === 'IDLE_PROMPT' && !failoverSwapBlocked(chat),
    );
    let closed = 0;
    for (const chat of candidates) {
      const didClose = await this.inProject(chat.slot.key.projectId, async () => {
        if (chat.slot.chat !== chat || chat.slot.profile.cli !== cli || chat.state !== 'IDLE_PROMPT' || failoverSwapBlocked(chat)) {
          return false;
        }
        await this.stopChat(chat.slot, 'user-closed');
        return true;
      }).catch(() => false);
      if (didClose) closed += 1;
    }
    return closed;
  }

  closeProject(projectId: string): Promise<void> {
    const closing = this.closingProjects.get(projectId);
    if (closing !== undefined) return closing;
    const work = this.enqueue(projectId, async () => {
      const active = [...this.slots.values()].filter((slot) => slot.key.projectId === projectId);
      const stopped = await Promise.allSettled(active.map(async (slot) => {
        await this.stopChat(slot, this.disposed ? 'app-quit' : 'user-closed');
        await this.stopTerminal(slot);
        this.slots.delete(slotId(slot.key));
      }));
      const fail = stopped.find((result) => result.status === 'rejected');
      if (fail?.status === 'rejected') throw fail.reason;
    });
    this.closingProjects.set(projectId, work);
    const done = () => { if (this.closingProjects.get(projectId) === work) this.closingProjects.delete(projectId); };
    void work.then(done, done);
    return work;
  }

  /** Registry mutations and session starts share the same project queue. Removed slots keep their transcript on disk. */
  reconfigureRoles<T>(
    projectId: string,
    update: (settle: (roleKeys: readonly string[]) => Promise<void>) => Promise<T>,
  ): Promise<T> {
    return this.inProject(projectId, () => update(async (roleKeys) => {
      const positions = new Map(roleKeys.map((key, index) => [key, `role-${index}`]));
      const current = [...this.slots.values()].filter((slot) => slot.key.projectId === projectId);
      const removedKeys: string[] = [];
      for (const slot of current) {
        if (positions.has(slot.key.roleKey)) continue;
        removedKeys.push(slot.displayRoleKey);
        await this.stopChat(slot, 'user-closed');
        await this.stopTerminal(slot);
        this.slots.delete(slotId(slot.key));
      }
      const moved = current.flatMap((slot) => {
        const next = positions.get(slot.key.roleKey);
        return next !== undefined && next !== slot.displayRoleKey
          ? [{ slot, next, chat: slot.chat, terminal: this.terminalInfo(slot) }] : [];
      });
      for (const { slot, chat, terminal } of moved) {
        if (chat !== null) this.emitSurface(slot, 'chat', null, null);
        if (terminal !== null) this.emitSurface(slot, 'terminal', null, null);
      }
      const remaps = moved.map(({ slot, next }) => ({ from: slot.displayRoleKey, to: next }));
      for (const { slot, next, chat, terminal } of moved) {
        slot.displayRoleKey = next;
        if (chat !== null) this.emitSurface(slot, 'chat', chat.id, chat.state);
        if (terminal !== null) this.emitSurface(slot, 'terminal', terminal.id, terminal.state);
      }
      // DEC-56: 권한대행 상태(role-N 위치 키)도 같은 자리로 따라가게 알린다.
      if (remaps.length > 0 || removedKeys.length > 0) this.deps.onRolesRemapped?.(projectId, remaps, removedKeys);
    }));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.restartChecks.close();
    this.delegationSwitch?.close();
    this.approvalReviews.invalidate('session-changed');
    this.deps.safetyClassifier?.invalidateAll();
    const projects = new Set([...this.projectOperations.keys(), ...this.slotOpens.keys(), ...[...this.slots.values()].map((slot) => slot.key.projectId)]);
    await Promise.allSettled([...projects].map((projectId) => this.closeProject(projectId)));
    await this.deps.store.flush();
  }

  private inProject<T>(projectId: string, run: () => Promise<T>, waitForOpens = true): Promise<T> {
    if (this.disposed || this.closingProjects.has(projectId)) return Promise.reject(new Error('프로젝트 세션을 종료하고 있습니다.'));
    return this.enqueue(projectId, run, waitForOpens);
  }

  private enqueue<T>(projectId: string, run: () => Promise<T>, waitForOpens = true): Promise<T> {
    const work = (this.projectOperations.get(projectId) ?? Promise.resolve()).then(async () => {
      // 시작 요청은 슬롯 큐에 등록만 한다. 프로젝트 변경은 앞서 등록된 시작이 끝날 때까지 기다린다.
      if (waitForOpens) await Promise.all(this.slotOpens.get(projectId)?.values() ?? []);
      return run();
    });
    const tail = work.then(() => undefined, () => undefined);
    this.projectOperations.set(projectId, tail);
    void tail.then(() => { if (this.projectOperations.get(projectId) === tail) this.projectOperations.delete(projectId); });
    return work;
  }

  private async requireProject(projectId: string): Promise<ChatProject> {
    const project = await this.deps.getProject(projectId);
    if (project === null) throw new Error('등록된 프로젝트를 찾을 수 없습니다.');
    return project;
  }

  private profile(req: Omit<Profile, 'allowHighCost'> & { readonly allowHighCost?: boolean }): Profile {
    const { cli, role, selection, allowHighCost } = req;
    return { cli, role, selection: normalizeSelection(cli, selection), allowHighCost: allowHighCost === true };
  }

  private slot(key: ChatSessionKey, req: Omit<Profile, 'allowHighCost'> & { readonly allowHighCost?: boolean }, displayRoleKey: string): Slot {
    const id = slotId(key);
    const existing = this.slots.get(id);
    if (existing !== undefined) return existing;
    const slot: Slot = {
      key: { projectId: key.projectId, roleKey: key.roleKey }, displayRoleKey, profile: this.profile(req), permissionMode: DEFAULT_PERMISSION_MODE,
      permissionResolved: false, failover: null, pendingHandover: null, pendingMentions: [],
      chat: null, terminalId: null, terminalKillFailed: false, brainDir: null, kickoffSent: false, projectDir: null,
      needsHeadRoleFraming: false, roleFramingLost: false,
      lastIndependentTaskId: null, checkpoints: [],
    };
    this.slots.set(id, slot);
    return slot;
  }

  /** Undo 복원 대상이 링크가 아니고, 실제로 존재하는 가장 가까운 상위 폴더가 워크스페이스 안인지. */
  private async safeRestoreTarget(canonicalRoot: string, absPath: string): Promise<boolean> {
    const inside = (real: string) => {
      const rel = path.relative(canonicalRoot, real);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    };
    const info = await lstat(absPath).catch(() => null);
    if (info !== null && info.isSymbolicLink()) return false;
    let dir = path.dirname(absPath);
    for (let depth = 0; depth < 64; depth += 1) {
      const real = await realpath(dir).catch(() => null);
      if (real !== null) return inside(real);
      const parent = path.dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
    return false;
  }

  private findSlot(projectId: string, displayRoleKey: string): Slot | null {
    for (const slot of this.slots.values()) if (slot.key.projectId === projectId && slot.displayRoleKey === displayRoleKey) return slot;
    return null;
  }

  /**
   * 타임라인에 구분선(notice)을 먼저 남기고 같은 세션 ID·이어지는 seq로 드라이버를 시작한다.
   * notice가 seq 한 칸을 차지하므로 새 드라이버 이벤트는 그 다음 seq부터 이어진다(중복 seq로 버려지지 않음).
   */
  private async startAfterNotice(
    slot: Slot, project: ChatProject, resume: string | null,
    reuse: { readonly id: string; readonly sequenceOffset: number } | null, label: string | null,
  ): Promise<LiveChat> {
    const id = reuse?.id ?? (this.deps.newId ?? randomUUID)();
    let offset = reuse?.sequenceOffset ?? 0;
    if (label !== null) {
      offset += 1;
      const at = (this.deps.now ?? (() => new Date()))().toISOString();
      await this.deps.store.upsertSession({ ...slot.key, cli: slot.failover?.originalProfile.cli ?? slot.profile.cli });
      await this.deps.store.appendItem(slot.key.projectId, slot.key.roleKey, { kind: 'notice', id: `failover:${randomUUID()}`, at, level: 'info', text: label });
      this.deps.push('chat:event', { sessionId: id, events: [{ sessionId: id, seq: offset, at, type: 'session.notice', level: 'info', code: 'other', text: label, gateRule: null }] });
    }
    return this.startChat(slot, project, resume, { id, sequenceOffset: offset });
  }

  /** 인계 브리핑을 'handover' 턴으로 보낸다. 아직 IDLE_PROMPT가 아니면 보류했다가 준비되는 즉시 보낸다. */
  private async deliverHandover(chat: LiveChat, brief: string): Promise<void> {
    if (brief.trim() === '') return;
    const result = await this.sendTurn(chat.id, [{ type: 'text', text: brief }], 'handover').catch((): SendTurnResult => ({ accepted: false, reason: 'busy' }));
    if (!result.accepted) chat.slot.pendingHandover = brief;
  }

  /** DEC-51 능동적 처리: 정책 엔진이 비크리티컬로 판정한 승인만 자동 허용. 감사 로그에는 메타데이터만. */
  private async autoApprove(chat: LiveChat, event: ApprovalRequestedEvent, reasons: readonly string[]): Promise<void> {
    let ok = false;
    const origin = this.autoApproveOrigin(chat);
    try {
      if (origin !== null && this.sessions.get(chat.id) === chat && chat.approvals.has(event.approvalId) && !chat.changing
        && !chat.decidingApprovals.has(event.approvalId) && this.deps.isStopped?.() !== true) {
        const forgetAttempt = this.trackApprovalDecision(chat, event.approvalId, 'allow-once', origin);
        try {
          ok = await chat.driver.decideApproval(event.approvalId, 'allow-once', origin);
        } finally {
          if (!ok) forgetAttempt();
        }
      }
    } catch {
      ok = false;
    }
    this.auditApproval(chat, event, 'proactive-auto-approve', ok ? 'auto' : 'user', ok ? reasons : [...reasons, 'auto-approve-failed'],
      { ok, ...(ok ? { decidedBy: origin ?? 'proactive-policy' } : {}) });
    // 자동 허용에 실패하면 평소처럼 사용자에게 승인 대기를 알린다(카드는 이미 렌더러에 떠 있다).
    if (!ok) this.deps.onActivityEvent?.(this.identify(chat.slot), event);
  }

  /** full-access는 자리비움과 무관하게 유지한다. E-STOP이면 자동 허용하지 않는다. */
  private autoApproveOrigin(chat: LiveChat): ApprovalOrigin | null {
    if (this.deps.isStopped?.() === true) return null;
    const away = this.deps.isAwayActive?.() === true;
    const { effective } = resolveEffectivePermissionMode(chat.slot.permissionMode, away);
    if (effective === 'full-access') return 'full-access';
    if (effective === 'proactive') return 'proactive-policy';
    if (effective === 'custom') return 'custom-permission';
    return null;
  }

  private trackApprovalDecision(chat: LiveChat, id: string, decision: ApprovalDecision, origin: ApprovalOrigin): () => void {
    const attempt = { decision, origin };
    // 드라이버는 Promise가 끝나기 전에 해결 이벤트를 보낼 수 있다.
    chat.decidingApprovals.set(id, attempt);
    return () => {
      if (chat.decidingApprovals.get(id) === attempt) chat.decidingApprovals.delete(id);
    };
  }

  private auditApproval(chat: LiveChat, event: ApprovalRequestedEvent, action: string, route: ApprovalTriage['route'],
    reasons: readonly string[], details: AuditRecord = {}): void {
    this.audit({ ...details, action, route, reasons: reasons.join(','), projectId: chat.slot.key.projectId,
      sessionId: chat.id, approvalId: event.approvalId, approvalKind: event.kind, cli: chat.slot.profile.cli,
      rank: chat.slot.profile.role, mode: chat.slot.permissionMode });
  }

  private approvalsStopped(): boolean {
    try { return this.disposed || this.deps.isStopped?.() === true; } catch { return true; }
  }

  invalidateApprovalReviews(reason: 'stopped' | 'quota', cli?: CliId): void {
    if (reason === 'stopped') this.deps.safetyClassifier?.invalidateAll?.();
    if (cli === undefined) this.approvalReviews.invalidate(reason);
    else for (const chat of this.sessions.values()) if (chat.slot.profile.cli === cli) this.approvalReviews.invalidate(reason, chat);
    if (reason !== 'stopped') return;
    for (const chat of this.sessions.values()) {
      for (const event of [...chat.hiddenApprovals.values()]) this.revealApproval(chat, event, 'stopped');
    }
  }

  private revealSessionApprovals(chat: LiveChat, reason: ReviewFallback): void {
    this.approvalReviews.discard(chat);
    for (const event of chat.hiddenApprovals.values()) this.revealApproval(chat, event, reason);
  }

  private visibleApprovals(chat: LiveChat): number {
    return chat.approvals.size - chat.hiddenApprovals.size;
  }

  private deferApproval(owner: LiveChat, event: ApprovalRequestedEvent, reasons: readonly string[]): boolean {
    const heads = [...this.sessions.values()].filter(chat => chat.slot.key.projectId === owner.slot.key.projectId
      && chat.slot.profile.role === 'Head' && !chat.changing && ['IDLE_PROMPT', 'BUSY', 'AWAITING_USER_TUI'].includes(chat.state));
    const head = heads[0];
    const root = owner.slot.projectDir;
    let failure: ReviewFallback = 'no-head';
    try {
      if (head && heads.length === 1 && root !== null) {
        const prompt = approvalReviewPrompt(event, owner.slot.profile.role, owner.slot.profile.cli, root, reasons);
        if (this.deps.isHeadQuotaExhausted?.(head.slot.profile.cli)) failure = 'quota';
        else if (prompt === null) failure = 'error';
        else if (this.approvalReviews.enqueue({ owner, head, event, prompt })) {
          owner.hiddenApprovals.set(event.approvalId, event);
          this.auditApproval(owner, event, 'approval-delegated', 'delegate', reasons);
          return true;
        } else failure = 'capacity';
      }
    } catch { failure = 'error'; }
    this.auditApproval(owner, event, 'approval-delegate-escalated', 'user', [...reasons, failure], { reason: failure });
    return false;
  }

  /** TASK-275(DEC-456 · DEC-463): delegate 요청을 2단계 경량 AI 안전 분류기로 판별하고, allow 시 자동 허용, 그 외엔 Head 위임 또는 사용자 카드로 안전 폴백. */
  private async classifyDelegatedApproval(
    chat: LiveChat,
    event: ApprovalRequestedEvent,
    reasons: readonly string[],
    webTainted: boolean,
  ): Promise<void> {
    const classifier = this.deps.safetyClassifier;
    if (classifier === undefined) {
      if (chat.slot.profile.role === 'Head') {
        this.revealApproval(chat, event, 'escalate');
        return;
      }
      if (!this.deferApproval(chat, event, reasons)) this.revealApproval(chat, event, 'error');
      return;
    }
    let result: SafetyClassifyResult;
    try {
      result = await classifier.classify({
        event,
        reasons,
        workspaceRoot: chat.slot.projectDir,
        cli: chat.slot.profile.cli,
        webTainted,
        projectId: chat.slot.key.projectId,
        sessionScope: chat.id,
        ...(chat.lastUserPrompt ? { trustedUserPrompt: chat.lastUserPrompt } : {}),
      });
    } catch {
      result = { verdict: 'escalate', reason: 'classifier-error', decidedBy: 'fail-safe', cached: false };
    }
    if (this.sessions.get(chat.id) !== chat || chat.approvals.get(event.approvalId) !== event.turnId
      || !chat.hiddenApprovals.has(event.approvalId)) return;
    if (this.approvalsStopped()) {
      this.revealApproval(chat, event, 'stopped');
      return;
    }
    if (chat.web.tainted.has(event.turnId)) {
      this.revealApproval(chat, event, 'web-content-tainted');
      return;
    }
    if (this.deps.isSafetyClassifierEnabled?.() === false) {
      this.revealApproval(chat, event, 'escalate');
      return;
    }
    if (chat.changing || chat.decidingApprovals.has(event.approvalId) || chat.slot.permissionMode !== 'proactive') {
      this.revealApproval(chat, event, 'session-changed');
      return;
    }
    if (result.verdict === 'allow') {
      const forgetAttempt = this.trackApprovalDecision(chat, event.approvalId, 'allow-once', 'proactive-policy');
      let ok = false;
      try {
        ok = await chat.driver.decideApproval(event.approvalId, 'allow-once', 'proactive-policy');
      } catch {
        ok = false;
      } finally {
        if (!ok) forgetAttempt();
      }
      this.auditApproval(
        chat,
        event,
        'safety-classifier-allow',
        ok ? 'auto' : 'user',
        ok ? reasons : [...reasons, 'auto-approve-failed'],
        {
          ok,
          decidedBy: 'safety-classifier',
          cached: result.cached,
          ...(result.target ? { classifierCli: result.target.cli, classifierModel: result.target.model } : {}),
        },
      );
      if (!ok) this.revealApproval(chat, event, 'error');
      return;
    }
    this.auditApproval(
      chat,
      event,
      result.timedOut === true || result.reason === 'classifier-timeout'
        ? 'safety-classifier-timeout'
        : `safety-classifier-${result.verdict}`,
      'user',
      [...reasons, result.reason],
      {
        decidedBy: result.decidedBy,
        ...(result.timedOut === true || result.reason === 'classifier-timeout' ? { timedOut: true } : {}),
        ...(result.riskLevel !== undefined ? { riskLevel: result.riskLevel } : {}),
        ...(result.target ? { classifierCli: result.target.cli, classifierModel: result.target.model } : {}),
      },
    );
    if (result.verdict === 'deny' || result.decidedBy === 'hard-block') {
      this.revealApproval(chat, event, 'escalate');
      return;
    }
    // TASK-292 (DEC-469): Head는 escalate·타임아웃·분류기 부재 시 자기 위임(`deferApproval`) 없이 즉시 사용자 카드.
    if (chat.slot.profile.role === 'Head') {
      this.revealApproval(chat, event, 'escalate');
      return;
    }
    if (!this.deferApproval(chat, event, reasons)) {
      this.revealApproval(chat, event, 'escalate');
    }
  }

  private revealApproval(chat: LiveChat, event: ApprovalRequestedEvent, reason: ReviewFallback | 'web-content-tainted'): void {
    if (this.sessions.get(chat.id) !== chat || chat.approvals.get(event.approvalId) !== event.turnId
      || !chat.hiddenApprovals.delete(event.approvalId)) return;
    this.auditApproval(chat, event, 'approval-delegate-escalated', 'user', ['non-lock-review', reason], { reason });
    // 렌더러가 이미 본 이벤트보다 작은 seq의 카드를 버리므로 전송용 순서만 다시 매긴다.
    chat.sequenceOffset += 1;
    const card = { ...event, seq: ++chat.lastSeq };
    this.queueWrite(chat, () => chat.aggregator.accept(card));
    chat.events.push(card);
    this.flushEvents(chat);
    this.applyEventState(chat, card);
    this.deps.onActivityEvent?.(this.identify(chat.slot), event);
    this.deps.onStatusChange?.();
  }

  private async applyHeadDecision(owner: LiveChat, head: LiveChat, event: ApprovalRequestedEvent, decision: 'allow' | 'deny', delayMs: number): Promise<void> {
    const id = event.approvalId;
    if (this.sessions.get(owner.id) !== owner || owner.approvals.get(id) !== event.turnId || !owner.hiddenApprovals.has(id)) return;
    if (owner.decidingApprovals.has(id)) return this.revealApproval(owner, event, 'session-changed');
    if (this.approvalsStopped()) return this.revealApproval(owner, event, 'stopped');
    if (this.sessions.get(head.id) !== head || head.changing || head.slot.profile.role !== 'Head'
      || owner.changing || owner.slot.permissionMode !== 'proactive' || owner.slot.profile.role === 'Head') {
      return this.revealApproval(owner, event, 'session-changed');
    }
    if (this.deps.isHeadQuotaExhausted?.(head.slot.profile.cli)) return this.revealApproval(owner, event, 'quota');
    const answer = decision === 'allow' ? 'allow-once' : 'deny';
    if (!event.allowed.includes(answer)) return this.revealApproval(owner, event, 'error');
    const switchState = this.delegationSwitch?.current();
    if (switchState?.enabled === false) return this.revealApproval(owner, event, switchState.reason);
    const forgetAttempt = this.trackApprovalDecision(owner, id, answer, 'head-delegate');
    let ok = false;
    try {
      ok = await owner.driver.decideApproval(id, answer, 'head-delegate');
      if (!ok) return this.revealApproval(owner, event, 'error');
      this.auditApproval(owner, event, 'approval-head-decided', 'delegate', ['non-lock-review'],
        { decision, delayMs, decidedBy: 'head-delegate' });
    } finally {
      if (!ok) forgetAttempt();
    }
  }

  private assertLaunchAllowed(profile: Profile): void {
    if (!profile.allowHighCost && profile.selection !== null && requiresHighCostApproval(profile.cli, null, profile.selection)) {
      throw new Error('초고비용 모델·추론 수준으로 시작하려면 사용자 승인이 필요합니다(G-19).');
    }
  }

  private openResponse(chat: LiveChat | null | undefined, stored: Response<'chat:history'>): Response<'chat:open'> {
    const live = chat?.state !== 'EXITED' ? chat : null;
    return { ...stored, sessionId: live?.id ?? null, resumed: live?.resumed ?? false, state: live?.state ?? null, error: null };
  }

  private fileExists(file: string): Promise<boolean> {
    return this.deps.fileExists?.(file) ?? stat(file).then((info) => info.isFile(), () => false);
  }

  private async resolveResume(slot: Slot, project: ChatProject, providerId: string | null): Promise<string | null> {
    if (!isProviderSessionId(providerId)) return null;
    const cli = slot.profile.cli;
    if (cli === 'codex') return providerId; // thread/resume 검증은 Codex 드라이버가 수행한다.
    // TASK-156: Grok 대화 기록 위치는 실측 전이라 파일 검사 없이 넘기고, `session/load`가 실패하면 드라이버가 새 대화로 시작한다(TASK-154).
    if (cli === 'grok') return providerId;
    const configDir = cli === 'deepseek' && this.deps.deepseekConfigDir !== undefined
      ? this.deps.deepseekConfigDir
      : this.deps.claudeConfigDir ?? path.join(this.deps.homeDir, '.claude');
    const file = cli === 'agy'
      ? path.join(agyConversationsDir(this.deps.homeDir), `${providerId}.db`)
      : path.join(configDir, 'projects', claudeProjectDirName(project.dirPath), `${providerId}.jsonl`);
    return await this.fileExists(file) ? providerId : null;
  }

  private async reset(slot: Slot): Promise<void> {
    await this.deps.store.resetSessionForNewChat(slot.key.projectId, slot.key.roleKey);
    slot.kickoffSent = false;
    slot.needsHeadRoleFraming = slot.profile.role === 'Head';
    slot.roleFramingLost = false;
    slot.brainDir = null;
    slot.checkpoints.length = 0;
    slot.pendingHandover = null;
    slot.pendingMentions.length = 0;
  }

  private async startWithResumeFallback(slot: Slot, project: ChatProject, resume: string | null): Promise<LiveChat> {
    try {
      return await this.startChat(slot, project, resume);
    } catch (error) {
      if (resume === null || slot.chat !== null) throw error;
      return this.startChat(slot, project, null);
    }
  }

  private async startChat(slot: Slot, project: ChatProject, resume: string | null, reuse?: { id: string; sequenceOffset: number }): Promise<LiveChat> {
    slot.projectDir = project.dirPath;
    // DEC-51: 새로 여는 세션은 프로젝트에 유지된 권한 → 전역 기본 → 기존 값 순으로 시작한다(핫스왑·모델 전환은 현재 값을 잇는다).
    if (reuse === undefined || !slot.permissionResolved) {
      const fallback = await (this.deps.defaultPermissionMode?.() ?? Promise.resolve(null)).catch(() => null);
      slot.permissionMode = project.permissionMode ?? fallback ?? slot.permissionMode;
      slot.permissionResolved = true;
    }
    const { cli, role, selection } = slot.profile;
    const hasBodyRoles = project.roles?.some((r) => r.rank === 'Body') ?? false;
    const driver = this.deps.createDriver(cli, {
      projectId: slot.key.projectId,
      roleKey: slot.displayRoleKey,
      workspaceRoot: project.dirPath,
      role,
      hasBodyRoles,
    });
    if (role === 'Body') driver.setTurnPreamble?.(bodyPreamble(slot, project.roles?.[roleIndex(slot.displayRoleKey)]?.dept ?? null));
    const { projectId, roleKey } = slot.key;
    // 대행 중에는 저장소의 원래 AI 바인딩(cli · providerSessionId)을 덮어쓰지 않는다.
    await this.deps.store.upsertSession({ ...slot.key, cli: slot.failover?.originalProfile.cli ?? cli });
    const turnAttachments = new Map<string, readonly ChatPathAttachment[]>();
    const chat: LiveChat = {
      id: reuse?.id ?? (this.deps.newId ?? randomUUID)(), slot, driver, turnAttachments,
      lastUserPrompt: null,
      // TASK-135: 사용자 메시지 항목에 그 턴의 파일·폴더 첨부 메타를 더해 저장한다(집계기는 글·출처만 만든다).
      aggregator: new TranscriptAggregator((item) => {
        const pathAttachments = item.kind === 'user' ? turnAttachments.get(item.turnId) : undefined;
        return this.deps.store.appendItem(projectId, roleKey, item.kind === 'user' && pathAttachments !== undefined ? { ...item, pathAttachments } : item);
      }),
      approvals: new Map(), hiddenApprovals: new Map(), decidingApprovals: new Map(),
      events: [], sequenceOffset: reuse?.sequenceOffset ?? 0,
      lastSeq: reuse?.sequenceOffset ?? 0, unsubscribe: () => undefined, timer: null, writes: Promise.resolve(),
      state: 'STARTING', providerSessionId: resume, resumed: false, resumable: resume !== null,
      sending: false, changing: false, replacingDriver: false,
      hasSentTurn: false, hasBodyRoles, inputPrefix: null, endedWhileSending: null,
      importedHandover: null, handoverWrite: null, headWrites: new Map(),
      web: { calls: new Map(), tainted: new Set(), suspect: new Set(), carryNext: false },
      availableCommands: [], lastContextUsed: null, lastContextSize: null, autoCompactFailed: false, compacting: false,
    };
    slot.chat = chat;
    this.sessions.set(chat.id, chat);
    chat.unsubscribe = driver.onEvent((event) => this.handleEvent(chat, event));
    slot.needsHeadRoleFraming = role === 'Head';
    slot.roleFramingLost = false;
    this.emitSurface(slot, 'chat', chat.id, chat.state);
    try {
      const request: DriverStartRequest & DeepSeekPrepareLaunchOptions = {
        sessionId: chat.id, role, cwd: project.dirPath, selection, permissionMode: slot.permissionMode, resume,
        ...(cli === 'deepseek' ? { sessionRole: role } : {}),
      };
      const result = await driver.start(request);
      if (!this.sessions.has(chat.id)) throw new Error('채팅 세션이 시작 중 종료되었습니다.');
      chat.resumed = result.resumed;
      this.audit({ action: 'start', sessionId: chat.id, cli, role, resumed: chat.resumed });
      return chat;
    } catch (error) {
      await this.stopChat(slot, 'crash');
      throw error;
    }
  }

  private async restoreProviderHistory(chat: LiveChat): Promise<void> {
    try {
      const { projectId, roleKey } = chat.slot.key;
      const restore = new TranscriptAggregator((item) => this.deps.store.appendItem(projectId, roleKey, item));
      for (const event of await chat.driver.loadHistory()) {
        let restored = { ...event, sessionId: `history:${chat.providerSessionId ?? chat.id}` };
        if (restored.type === 'user.message') restored = { ...restored, text: stripRoleFraming(restored.text) };
        await restore.accept(restored);
      }
    } catch {
      this.audit({ action: 'restore-failed', sessionId: chat.id });
    }
  }

  private async kickoff(chat: LiveChat, project: ChatProject, sent: boolean): Promise<void> {
    const slot = chat.slot;
    if (sent) slot.kickoffSent = true;
    if (!project.isNew || slot.profile.role !== 'Head' || chat.resumed || slot.kickoffSent || chat.state !== KICKOFF_RULE.requiredState) return;
    if (!await this.fileExists(path.join(project.dirPath, 'START.md'))) return;
    try {
      if ((await this.sendInternal(chat.id, KICKOFF_PARTS, 'kickoff')).accepted) {
        slot.kickoffSent = true;
        await this.deps.store.markKickoffSent(slot.key.projectId, slot.key.roleKey);
      }
    } catch {
      this.audit({ action: 'kickoff-failed', sessionId: chat.id });
    }
  }

  private async sendTurn(sessionId: string, parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> {
    const chat = this.sessions.get(sessionId);
    if (chat === undefined || chat.state === 'EXITED') return { accepted: false, reason: 'exited' };
    if (chat.approvals.size > 0) return { accepted: false, reason: 'awaiting-approval' };
    if (chat.state === 'STARTING') return { accepted: false, reason: 'not-started' };
    if (chat.changing || chat.compacting || chat.replacingDriver || chat.sending || chat.state !== 'IDLE_PROMPT') return { accepted: false, reason: 'busy' };
    chat.sending = true;
    let accepted = false;
    let framing: string | null = null;
    let restoreFraming: Pick<Slot, 'needsHeadRoleFraming' | 'roleFramingLost'> | null = null;
    try {
      const userData = this.deps.importedHandoverUserDataDir;
      const slot = chat.slot;
      const projectTurn = origin === 'user' || origin === 'chain' || origin === 'kickoff';
      if (projectTurn && chat.handoverWrite !== null) await chat.handoverWrite;
      const handover = projectTurn && chat.importedHandover === null && userData !== undefined && slot.projectDir !== null
        ? await prepareImportedHandover(userData, slot.key.projectId, slot.displayRoleKey, slot.projectDir,
          async () => (await this.deps.store.readPage(slot.key.projectId, slot.key.roleKey, null, 12)).items)
        : null;
      if (this.sessions.get(sessionId) !== chat || chat.changing) return { accepted: false, reason: 'exited' };
      const hasInput = parts.some(part => part.type !== 'text' || part.text.trim() !== '');
      if (hasInput && slot.needsHeadRoleFraming && (origin === 'user' || !chat.hasSentTurn || slot.roleFramingLost)) {
        framing = buildHeadRoleFramingPrompt({ hasBodyRoles: chat.hasBodyRoles, acting: slot.failover !== null });
        if (slot.failover !== null && chat.resumed && !chat.hasSentTurn) framing += `\n${actingResumeNote(slot.failover.originalProfile.cli, slot.profile.cli)}`;
        restoreFraming = { needsHeadRoleFraming: true, roleFramingLost: slot.roleFramingLost };
        slot.needsHeadRoleFraming = false;
        slot.roleFramingLost = false;
      }
      const prefix = [framing, handover?.text].filter((text): text is string => text != null).join('\n').trimEnd();
      chat.inputPrefix = prefix || null;
      const input = prefix === '' ? parts : [{ type: 'text' as const, text: prefix }, ...parts];
      const result = await chat.driver.sendTurn(input, origin);
      accepted = result.accepted;
      if (result.accepted) {
        chat.hasSentTurn = true;
        if (handover !== null) {
          if (chat.endedWhileSending !== null &&
            (chat.endedWhileSending.turnId === result.turnId || chat.endedWhileSending.turnId === null)) {
            if (chat.endedWhileSending.type === 'turn.completed') this.completeImportedHandover(chat, handover.complete);
          } else if (this.sessions.get(sessionId) === chat) {
            chat.importedHandover = { turnId: result.turnId, complete: handover.complete };
          }
        }
      }
      return result;
    } finally {
      if (!accepted && restoreFraming !== null && chat.slot.chat === chat) Object.assign(chat.slot, restoreFraming);
      chat.endedWhileSending = null;
      chat.sending = false;
      if (accepted && chat.slot.profile.role === 'Head' && chat.state === 'IDLE_PROMPT') this.restartChecks.pump(chat.slot.key.projectId);
      // 신속히 종료된 Copilot 턴의 유휴 신호가 sendTurn 반환보다 먼저 도착할 수 있다.
      if (chat.slot.profile.cli === 'copilot' && chat.slot.profile.role === 'Body' && chat.state === 'IDLE_PROMPT'
          && this.sessions.get(sessionId) === chat) this.deps.onDispatchReady?.(this.identify(chat.slot));
      if (chat.slot.profile.role === 'Head' && chat.state === 'IDLE_PROMPT') this.approvalReviews.pump(chat);
      this.flushPendingMentions(chat);
    }
  }

  private completeImportedHandover(chat: LiveChat, complete: () => Promise<void>): void {
    chat.importedHandover = null;
    this.queueWrite(chat, complete);
    chat.handoverWrite = chat.writes;
  }

  private handleEvent(chat: LiveChat, input: NormalizedChatEvent): void {
    const event = chat.sequenceOffset === 0 ? input : { ...input, seq: input.seq + chat.sequenceOffset };
    this.acceptEvent(chat, event);
  }

  private acceptEvent(chat: LiveChat, input: NormalizedChatEvent): void {
    let event = input;
    if (event.sessionId !== chat.id || event.seq <= chat.lastSeq) return;
    const { slot } = chat;
    chat.lastSeq = event.seq;
    if (event.type === 'user.message') {
      const prefix = chat.inputPrefix;
      if (prefix !== null && (event.text === prefix || event.text.startsWith(prefix + '\n') || event.text.startsWith(prefix + ' '))) {
        event = { ...event, text: event.text.slice(prefix.length + 1) };
      }
      if (event.origin === 'user' && event.text.trim() !== '' && isTrustedUserIntentSource(event.text)) {
        chat.lastUserPrompt = event.text;
      }
      if (event.pathAttachments !== undefined && event.pathAttachments.length > 0) {
        chat.turnAttachments.set(event.turnId, event.pathAttachments);
        while (chat.turnAttachments.size > MAX_TRACKED_ATTACHMENT_TURNS) { const oldest = chat.turnAttachments.keys().next(); if (oldest.done === true) break; chat.turnAttachments.delete(oldest.value); }
      }
      this.deps.onChatInput?.(this.identify(slot), event);
    }
    if (event.type === 'text.delta') {
      const acc = this.assistantTurnText.get(chat);
      if (acc === undefined || acc.turnId !== event.turnId) this.assistantTurnText.set(chat, { turnId: event.turnId, messageId: event.messageId, chunks: [event.delta] });
      else {
        // 메시지가 바뀌면 줄을 나눈다. 앞 메시지에 이어 붙으면 줄 첫머리 마커를 놓친다.
        acc.chunks.push(acc.messageId === event.messageId ? event.delta : '\n' + event.delta);
        acc.messageId = event.messageId;
      }
    }
    if (event.type === 'session.bound') {
      chat.providerSessionId = isProviderSessionId(event.providerSessionId) ? event.providerSessionId : null;
      chat.resumable = event.resumed || (event.cli !== 'claude' && chat.providerSessionId !== null);
      chat.resumed = event.resumed;
      slot.permissionMode = event.permissionMode;
      if (event.model !== null) slot.profile = { ...slot.profile, selection: { model: event.model, effort: event.effort } };
      slot.brainDir = event.cli === 'agy' && chat.providerSessionId !== null
        ? agyBrainDir(this.deps.homeDir, chat.providerSessionId, process.platform) : null;
      this.queueWrite(chat, () => this.persistBinding(chat));
    }
    if (event.type === 'commands.updated') {
      chat.availableCommands = [...event.commands];
    }
    if (event.type === 'usage.updated') {
      if (event.usage.contextUsed !== null) chat.lastContextUsed = event.usage.contextUsed;
      if (event.usage.contextSize !== null) chat.lastContextSize = event.usage.contextSize;
    }
    if (event.type === 'turn.started') {
      if (slot.profile.role === 'Head' && chat.hasBodyRoles) {
        chat.headWrites.clear();
        chat.headWrites.set(event.turnId, new HeadTurnWriteTracker([]));
      }
      if (event.origin === 'user' && slot.projectDir !== null) {
        slot.checkpoints.push({ turnId: event.turnId, rootDir: slot.projectDir, backups: new Map() });
        if (slot.checkpoints.length > 10) slot.checkpoints.shift();
      }
      if (chat.providerSessionId !== null && !chat.resumable) {
        chat.resumable = true;
        this.queueWrite(chat, () => this.persistBinding(chat));
      }
    }
    let warnHeadWrite = false;
    const projectDir = slot.projectDir;
    if (event.type === 'tool.completed' && event.status !== 'declined' && event.changes.length > 0 && projectDir !== null) {
      const tracker = chat.headWrites.get(event.turnId) ??
        (slot.profile.cli === 'copilot' ? chat.headWrites.values().next().value : undefined);
      warnHeadWrite = tracker?.record(event.changes.map(change => ({
        ...change, path: path.relative(projectDir, path.resolve(projectDir, change.path)),
      }))) ?? false;
      if (warnHeadWrite) slot.needsHeadRoleFraming = true;
    }
    if (event.type === 'tool.started' && event.kind === 'edit' && event.paths.length > 0 && slot.projectDir !== null) {
      const { turnId } = event;
      const cp = slot.checkpoints.find((c) => c.turnId === turnId);
      if (cp) this.capturePreEditBackups(slot.checkpoints, cp, event.paths);
    }
    const desktopTool = detectComputerUseTool(event);
    if (desktopTool !== null) {
      this.deps.computerUseGuard?.tryAcquireLock?.({
        sessionId: chat.id,
        projectId: slot.key.projectId,
        roleKey: slot.displayRoleKey,
        dept: slot.displayRoleKey,
        cli: slot.profile.cli,
        acquiredAt: (this.deps.now ?? (() => new Date()))().toISOString(),
        lastTool: desktopTool,
      });
    }
    const turnWebTainted = event.type === 'turn.completed'
      ? (chat.web.tainted.has(event.turnId) || (slot.profile.cli === 'copilot' && chat.web.tainted.size > 0))
      : false;
    this.trackWebTurn(chat, event);
    const approvalCount = this.visibleApprovals(chat);
    let autoApprove = false;
    let autoApproveReasons: readonly string[] = [];
    let hidden = false;
    let hiddenRequest: ApprovalRequestedEvent | undefined;
    if (event.type === 'approval.requested') {
      if (chat.approvals.has(event.approvalId)) return;
      chat.approvals.set(event.approvalId, event.turnId);
      const webTainted = chat.web.tainted.has(event.turnId) || (slot.profile.cli === 'copilot' && chat.web.tainted.size > 0);
      const awayActive = this.deps.isAwayActive?.() === true;
      const estopActive = this.approvalsStopped();
      const { effective } = resolveEffectivePermissionMode(slot.permissionMode, awayActive);
      const customProfile = effective === 'custom' ? this.deps.customPermissionProfile?.(slot.key.projectId) : undefined;
      let triage = triageApproval({ permissionMode: effective, event, workspaceRoot: slot.projectDir,
        isHeadSession: slot.profile.role === 'Head', stopped: estopActive, estopActive, awayActive,
        cli: slot.profile.cli,
        devMode: this.deps.getDeveloperMode?.(), projectId: slot.key.projectId,
        webTainted,
        allowHeadClassifier: this.deps.safetyClassifier !== undefined && this.deps.isSafetyClassifierEnabled?.() !== false,
        ...(this.deps.approvalPolicy ? { policy: this.deps.approvalPolicy } : {}),
        ...(customProfile === undefined ? {} : { customProfile }) });
      if (triage.route === 'delegate') {
        const switchState = this.delegationSwitch?.current();
        if (switchState?.enabled === false) triage = { route: 'user', reasons: [...triage.reasons, switchState.reason] };
      }
      this.auditApproval(chat, event, 'approval-requested', triage.route, triage.reasons, { gateId: 'G-03' });
      autoApprove = triage.route === 'auto';
      if (autoApprove && triage.reasons.includes('head-self-check')) autoApproveReasons = triage.reasons;
      if (triage.route === 'delegate') {
        if (this.deps.safetyClassifier !== undefined && this.deps.isSafetyClassifierEnabled?.() !== false && !this.approvalsStopped()) {
          chat.hiddenApprovals.set(event.approvalId, event);
          hidden = true;
          void this.classifyDelegatedApproval(chat, event, triage.reasons, webTainted);
        } else if (chat.slot.profile.role === 'Head') {
          // TASK-292 (DEC-469): Head 자기 위임 금지. 분류기 OFF·부재·E-STOP은 즉시 사용자 카드.
          chat.hiddenApprovals.set(event.approvalId, event);
          hidden = true;
          this.revealApproval(chat, event, this.approvalsStopped() ? 'stopped' : 'escalate');
        } else {
          this.deferApproval(chat, event, triage.reasons);
          hidden = chat.hiddenApprovals.has(event.approvalId);
        }
      }
    } else if (event.type === 'approval.resolved') {
      const pendingTurn = chat.approvals.get(event.approvalId);
      if (pendingTurn !== undefined && pendingTurn !== event.turnId) return;
      if (pendingTurn === undefined && slot.profile.cli === 'copilot') return;
      this.approvalReviews.discard(chat, event.approvalId);
      hiddenRequest = chat.hiddenApprovals.get(event.approvalId);
      hidden = chat.hiddenApprovals.delete(event.approvalId);
      const attempt = chat.decidingApprovals.get(event.approvalId);
      chat.decidingApprovals.delete(event.approvalId);
      if (pendingTurn !== undefined && attempt?.decision === event.outcome) event = { ...event, decidedBy: attempt.origin };
      chat.approvals.delete(event.approvalId);
      if (pendingTurn !== undefined && !hidden && event.outcome === 'expired') {
        this.deps.push('chat:approval-expired', { sessionId: chat.id, approvalId: event.approvalId, projectId: slot.key.projectId, at: event.at });
      }
    } else if (event.type === 'turn.completed' || event.type === 'turn.error') {
      chat.headWrites.clear();
      if (chat.importedHandover !== null && (event.turnId === chat.importedHandover.turnId || event.turnId === null)) {
        if (event.type === 'turn.completed') this.completeImportedHandover(chat, chat.importedHandover.complete);
        else chat.importedHandover = null;
      } else if (chat.sending) chat.endedWhileSending = event;
      for (const [id, turn] of chat.approvals) if (turn === event.turnId || slot.profile.cli === 'copilot') {
        this.approvalReviews.discard(chat, id);
        chat.hiddenApprovals.delete(id);
        chat.decidingApprovals.delete(id);
        chat.approvals.delete(id);
      }
    }

    if (!hidden || (event.type === 'approval.resolved' && event.decidedBy !== undefined)) {
      this.queueWrite(chat, () => chat.aggregator.accept(event, hiddenRequest));
      if (event.type !== 'session.exited' || !chat.replacingDriver) chat.events.push(event);
      if (IMMEDIATE_EVENTS.has(event.type)) this.flushEvents(chat);
      else if (chat.timer === null) chat.timer = setTimeout(() => this.flushEvents(chat), CHAT_LIMITS.ipcBatchMs);
      if (!hidden) this.applyEventState(chat, event);
    }
    if (event.type === 'session.exited') {
      chat.importedHandover = null;
      this.approvalReviews.invalidate('head-exited', chat);
      this.approvalReviews.discard(chat);
      chat.hiddenApprovals.clear();
      chat.decidingApprovals.clear();
      chat.approvals.clear();
      this.deps.computerUseGuard?.releaseForSession(chat.id);
      this.deps.onTurnEnded?.(chat.id, null);
      this.sessions.delete(chat.id);
      this.audit({ action: 'exit', sessionId: chat.id, reason: event.reason, exitCode: event.exitCode });
    }
    if (event.type === 'approval.requested') {
      if (autoApprove) void this.autoApprove(chat, event, autoApproveReasons);
      else if (!hidden) this.deps.onActivityEvent?.(this.identify(slot), event);
    } else if (event.type === 'turn.completed') {
      this.deps.computerUseGuard?.onTurnFinished(chat.id);
      this.deps.onActivityEvent?.(this.identify(slot), event);
      this.deps.onTurnSignal?.(this.identify(slot), 'turn-completed');
      const acc = this.assistantTurnText.get(chat);
      this.assistantTurnText.delete(chat);
      if (acc?.turnId === event.turnId && acc.chunks.length > 0) {
        const text = acc.chunks.join('');
        if (slot.profile.role === 'Head') {
          this.deps.onHeadAssistantText?.(this.identify(slot), text, turnWebTainted);
          for (const push of headPushNotifications(text)) {
            this.deps.push('push:head-notify', { id: randomUUID(), ...push, projectId: slot.key.projectId, at: event.at });
          }
        }
        if (slot.profile.role === 'Body') this.deps.onBodyAssistantText?.(this.identify(slot), text, turnWebTainted);
      }
      if (event.usage?.contextUsed != null) chat.lastContextUsed = event.usage.contextUsed;
      if (event.usage?.contextSize != null) chat.lastContextSize = event.usage.contextSize;
      this.maybeAutoCompact(chat, event);
    } else if (event.type === 'context.compacted') {
      if (slot.profile.role === 'Head') { slot.needsHeadRoleFraming = true; slot.roleFramingLost = true; }
      if (event.postTokens !== null) chat.lastContextUsed = event.postTokens; else chat.lastContextUsed = null;
      chat.autoCompactFailed = false;
      this.appendNotice(chat.id, 'info', compactDivider(event.preTokens, event.postTokens));
    } else if (event.type === 'turn.error') {
      this.deps.computerUseGuard?.onTurnFinished(chat.id);
      this.deps.onTurnEnded?.(chat.id, event.turnId);
      if (event.code === 'quota') {
        this.approvalReviews.invalidate('quota', chat);
        this.deps.onTurnSignal?.(this.identify(slot), 'quota-error');
      }
    } else if (event.type === 'session.notice' && event.code === 'rate-limit') {
      this.approvalReviews.invalidate('quota', chat);
    }
    if (approvalCount !== this.visibleApprovals(chat)) this.deps.onStatusChange?.();
    if (slot.profile.role === 'Head') {
      this.approvalReviews.observe(chat, event);
      if (chat.state === 'IDLE_PROMPT') {
        this.approvalReviews.pump(chat);
        // 전송 중 동기 이벤트는 sendTurn 결과가 나온 뒤에 처리한다.
        if (!chat.sending) this.restartChecks.pump(slot.key.projectId);
      }
    }
    // 시작 직후 보류된 인계 브리핑은 처음 IDLE_PROMPT가 되는 즉시 보낸다.
    if (chat.state === 'IDLE_PROMPT' && slot.pendingHandover !== null && !chat.sending && !chat.changing && this.sessions.get(chat.id) === chat) {
      const brief = slot.pendingHandover;
      slot.pendingHandover = null;
      void this.sendTurn(chat.id, [{ type: 'text', text: brief }], 'handover')
        .then((r) => { if (!r.accepted && slot.pendingHandover === null) slot.pendingHandover = brief; }, () => undefined);
    } else {
      this.flushPendingMentions(chat);
    }
    if (warnHeadWrite) this.appendNotice(chat.id, 'warning',
      'Head가 관리 경로 외 코드 파일을 직접 대량 수정했습니다. 무거운 구현은 Body 공식 지시서로 하청해 주세요.');
  }

  /**
   * TASK-108: 웹 조회 도구의 결과가 들어온 턴을 오염으로 표시한다(`triageApproval`이 위험 행동을 카드로 올린다).
   * 결과 본문에 의심 서명이 있으면 감사에 서명 ID만 남기고 오염을 다음 턴까지 연장한다. 던지지 않는다(승인 흐름보다 먼저 실행되므로).
   */
  private trackWebTurn(chat: LiveChat, event: NormalizedChatEvent): void {
    const web = chat.web;
    try {
      if (event.type === 'turn.started') {
        if (web.carryNext) {
          web.carryNext = false;
          web.tainted.add(event.turnId);
        }
      } else if (event.type === 'tool.started') {
        // 웹 내용이 모델 맥락에 들어올 수 있는 도구는 넓게 본다(`fetch` 종류·웹처럼 보이는 이름·MCP 가져오기). 더 많은 턴이 오염으로 표시될 뿐이다.
        if (!isWebContentSource({ cli: chat.slot.profile.cli, toolName: event.name, kind: event.kind })) return;
        if (web.calls.size >= MAX_TRACKED_WEB_CALLS) web.tainted.add(event.turnId);
        else web.calls.set(event.toolCallId, event.turnId);
      } else if (event.type === 'tool.completed') {
        const turnId = web.calls.get(event.toolCallId);
        // Copilot은 턴 ID가 도구·승인 이벤트마다 달라질 수 있다(턴 종료 처리도 세션 전체 기준).
        const unreliableTurns = chat.slot.profile.cli === 'copilot';
        if (turnId === undefined || (turnId !== event.turnId && !unreliableTurns)) return;
        web.calls.delete(event.toolCallId);
        if (event.status !== 'completed') return;
        web.tainted.add(turnId);
        const signatures = scanWebContent(event.output);
        if (signatures.length === 0) return;
        web.suspect.add(turnId);
        this.audit({ action: 'web-content-suspect', sessionId: chat.id, projectId: chat.slot.key.projectId, cli: chat.slot.profile.cli,
          role: chat.slot.profile.role, reason: signatures.join(',') });
      } else if (event.type === 'turn.completed' || event.type === 'turn.error') {
        const ended = event.turnId;
        const wholeSession = ended === null || chat.slot.profile.cli === 'copilot';
        const turns = wholeSession ? [...web.suspect] : web.suspect.has(ended) ? [ended] : [];
        if (turns.length > 0) web.carryNext = true;
        if (wholeSession || ended === null) { web.tainted.clear(); web.suspect.clear(); web.calls.clear(); return; }
        web.tainted.delete(ended);
        web.suspect.delete(ended);
        for (const [id, turn] of web.calls) if (turn === ended) web.calls.delete(id);
      }
    } catch {
      // 추적 실패가 승인·이벤트 흐름을 막지 않는다. 이 턴은 안전 쪽(오염)으로 본다.
      if ('turnId' in event && typeof event.turnId === 'string') web.tainted.add(event.turnId);
    }
  }

  private maybeAutoCompact(chat: LiveChat, event: Extract<NormalizedChatEvent, { type: 'turn.completed' }>): void {
    if (chat.autoCompactFailed || chat.compacting) return;
    if (chat.state !== 'IDLE_PROMPT' || chat.approvals.size > 0 || chat.sending || chat.changing || chat.replacingDriver) return;
    const used = event.usage?.contextUsed ?? chat.lastContextUsed;
    const size = event.usage?.contextSize ?? chat.lastContextSize;
    const threshold = chat.slot.profile.cli === 'deepseek' ? 0.65 : 0.75;
    if (used === null || size === null || size <= 0 || used / size < threshold) return;
    if (typeof chat.driver.compactContext !== 'function') return;
    void this.runCompact(chat, undefined, true);
  }

  private async runCompact(chat: LiveChat, instructions: string | undefined, auto: boolean): Promise<Response<'chat:compact'>> {
    const fail = (error: string): Response<'chat:compact'> => (
      { ok: false, compacted: false, preTokens: chat.lastContextUsed, postTokens: null, error }
    );
    if (this.sessions.get(chat.id) !== chat || typeof chat.driver.compactContext !== 'function') return fail('not-started');
    if (chat.compacting || chat.sending || chat.changing || chat.replacingDriver || chat.state !== 'IDLE_PROMPT' || chat.approvals.size > 0) {
      return fail(chat.approvals.size > 0 ? 'awaiting-approval' : 'busy');
    }
    const preTokens = chat.lastContextUsed;
    chat.compacting = true;
    try {
      const result = await chat.driver.compactContext(instructions);
      if (!result.ok) {
        if (auto) {
          chat.autoCompactFailed = true;
          this.appendNotice(chat.id, 'warning', autoCompactFailNotice(result.error));
        }
        return fail(result.error ?? 'compact-failed');
      }
      return { ok: true, compacted: true, preTokens, postTokens: chat.lastContextUsed, error: null };
    } catch (error) {
      if (auto) {
        chat.autoCompactFailed = true;
        this.appendNotice(chat.id, 'warning', autoCompactFailNotice(error instanceof Error ? error.message : 'compact-failed'));
      }
      return fail(error instanceof Error ? error.message : 'compact-failed');
    } finally {
      chat.compacting = false;
      if (this.sessions.get(chat.id) === chat && chat.state === 'IDLE_PROMPT' && !chat.replacingDriver) {
        if (chat.slot.profile.role === 'Body') this.deps.onDispatchReady?.(this.identify(chat.slot));
        if (chat.slot.profile.role === 'Head') {
          this.restartChecks.pump(chat.slot.key.projectId);
          this.approvalReviews.pump(chat);
        }
        this.flushPendingMentions(chat);
      }
    }
  }

  private applyEventState(chat: LiveChat, event: NormalizedChatEvent): void {
    const previous = chat.state;
    chat.state = nextSessionState(previous, event, this.visibleApprovals(chat));
    if (chat.state !== previous && !chat.replacingDriver) {
      this.emitSurface(chat.slot, 'chat', chat.id, chat.state);
      this.deps.onChatState?.(this.identify(chat.slot), chat.state, chat.id);
    }
  }

  private capturePreEditBackups(checkpoints: TurnCheckpoint[], cp: TurnCheckpoint, rawPaths: readonly string[]): void {
    const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(cp.rootDir);
    } catch {
      return;
    }
    let total = checkpointBytes(checkpoints);
    for (const raw of rawPaths.slice(0, 20)) {
      const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(canonicalRoot, raw);
      const rel = path.relative(canonicalRoot, candidate);
      if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (cp.backups.has(candidate)) continue;
      try {
        const st = statSync(candidate, { throwIfNoEntry: false });
        if (st && st.isFile() && st.size <= MAX_BACKUP_BYTES) {
          while (total + st.size > MAX_CHECKPOINT_BYTES && checkpoints[0] !== undefined && checkpoints[0] !== cp) {
            total -= checkpointBytes(checkpoints.splice(0, 1));
          }
          if (total + st.size > MAX_CHECKPOINT_BYTES) {
            // 이번 턴만으로 상한을 채웠다. 이 파일은 되돌릴 수 없으므로 흔적을 남긴다.
            this.audit({ action: 'undo-backup-skipped', reason: 'checkpoint-bytes' });
            continue;
          }
          const original = readFileSync(candidate);
          cp.backups.set(candidate, original);
          total += original.byteLength;
        } else if (!st) {
          cp.backups.set(candidate, null);
        }
      } catch {
        // 읽기 실패 시 안전하게 건너뛴다.
      }
    }
  }

  private queueWrite(chat: LiveChat, work: () => Promise<unknown>): void {
    chat.writes = chat.writes.then(work).then(() => undefined, () => this.audit({ action: 'store-write-failed', sessionId: chat.id }));
  }

  private persistBinding(chat: LiveChat): Promise<unknown> {
    const { key, profile, failover } = chat.slot;
    if (failover !== null) {
      // 대행 드라이버의 대화 ID는 슬롯에만 격리한다(원래 AI의 저장된 대화 ID를 지키기 위해).
      failover.actingProviderSessionId = chat.resumable ? chat.providerSessionId : null;
      return Promise.resolve();
    }
    return this.deps.store.upsertSession({ ...key, cli: profile.cli, providerSessionId: chat.resumable ? chat.providerSessionId : null,
      model: profile.selection?.model ?? null, effort: profile.selection?.effort ?? null });
  }

  private flushEvents(chat: LiveChat): void {
    if (chat.timer !== null) clearTimeout(chat.timer);
    chat.timer = null;
    if (chat.events.length > 0) this.deps.push('chat:event', { sessionId: chat.id, events: coalesceChatEvents(chat.events.splice(0)) });
  }

  private async stopChat(slot: Slot, reason: SessionExitReason): Promise<void> {
    const chat = slot.chat;
    if (chat === null) return;
    chat.changing = true;
    this.approvalReviews.invalidate(chat.replacingDriver ? 'session-changed' : 'head-exited', chat);
    this.revealSessionApprovals(chat, 'session-changed');
    let closeError: unknown;
    try {
      if (chat.state !== 'EXITED') await chat.driver.close(reason);
    } catch (error) {
      closeError = error;
    } finally {
      if (chat.timer !== null) { clearTimeout(chat.timer); chat.timer = null; }
      this.deps.computerUseGuard?.releaseForSession(chat.id);
      try { chat.unsubscribe(); } catch { /* 구독 해제 예외는 정리 흐름을 막지 않는다 */ }
      try { this.flushEvents(chat); } catch { /* 플러시 예외는 정리 흐름을 막지 않는다 */ }
      await chat.writes.catch(() => undefined);
      this.sessions.delete(chat.id);
      if (slot.chat === chat) slot.chat = null;
      if (!chat.replacingDriver) {
        // 보류된 인계 브리핑과 대기 멘션은 그 세션 것이다: 드라이버 교체가 아닌 종료면 다음 세션으로 새지 않게 버린다.
        slot.pendingHandover = null;
        slot.pendingMentions.length = 0;
        this.emitSurface(slot, 'chat', null, null);
      }
      chat.changing = false;
      chat.replacingDriver = false;
    }
    if (closeError !== undefined) throw closeError;
  }

  private startTerminal(slot: Slot, project: ChatProject, resume: string | null): SessionInfo {
    const info = this.deps.terminal.create({ ...slot.profile, cwd: project.dirPath, sessionRef: resume, resume: resume !== null });
    slot.terminalId = info.id;
    this.terminals.set(info.id, slot);
    this.deps.onTerminalCreated?.(info);
    this.emitSurface(slot, 'terminal', info.id, info.state);
    this.audit({ action: 'terminal-start', sessionId: info.id, cli: info.cli, role: info.role, resumed: resume !== null });
    return info;
  }

  private terminalInfo(slot: Slot): SessionInfo | null {
    const info = slot.terminalId === null ? undefined : this.deps.terminal.get(slot.terminalId);
    return info?.state === 'EXITED' ? null : info ?? null;
  }

  private async stopTerminal(slot: Slot): Promise<void> {
    if (slot.terminalId === null) return;
    const id = slot.terminalId;
    if (this.terminalInfo(slot) !== null) await this.deps.terminal.kill(id);
    if (slot.terminalKillFailed || this.terminalInfo(slot) !== null) throw new Error('터미널 프로세스 종료를 확인할 수 없습니다.');
    this.terminals.delete(id);
    slot.terminalId = null;
    this.emitSurface(slot, 'terminal', null, null);
  }

  private emitSurface(slot: Slot, surface: SessionSurface, sessionId: string | null, state: SessionState | null): void {
    this.deps.push('chat:surface-state', { projectId: slot.key.projectId, roleKey: slot.displayRoleKey, surface, sessionId, state });
    this.deps.onStatusChange?.();
  }

  private audit(record: AuditRecord): void {
    this.deps.audit?.({ kind: 'chat', at: (this.deps.now ?? (() => new Date()))().toISOString(), ...record });
  }
}
