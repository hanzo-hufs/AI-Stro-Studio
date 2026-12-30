/**
 * agy-acp 드라이버 — Antigravity CLI(agy)를 `agy acp`(Agent Client Protocol, JSON-RPC 2.0)로 띄워
 * C-07 `ProtocolSessionDriver`로 감싼다.
 *
 * 근거: 설계서 `docs/design/v1/PROTOCOL_SPIKE_AND_ARCHITECTURE.md` §2(agy 1.5.29/1.5.30 실측), TASK-023-R1 보고서, C-07 v1.0.0.
 *
 * 지키는 규칙
 * - 새 대화는 첫 입력 때 `session/new`로 만든다(DEC-38). `start()`는 `initialize`까지만 하고 `session.bound(null)`을 낸다.
 * - 승인은 사용자의 클릭으로만 답한다(G-03). 'allow-session'은 넣지 않는다. 모르는 요청에는 허용하지 않고 오류로 답한다.
 * - 권한 모드 `auto`는 어떤 경로로도 보내지 않는다. 앱 모드는 ask→`default`, accept-edits→`accept-edits`, plan→`plan`.
 *   agy가 실제로 그 모드에 있다고 확인하기 전에는 입력을 보내지 않는다.
 * - 초고비용 모델·추론 수준으로의 승격은 'user-click' 승인 없이는 보내지 않는다(G-19).
 * - 지원 범위 밖 CLI는 띄우지 않는다(G-17). 한도·인증 오류는 G-16.
 * - 공급자 응답에서는 필요한 필드만 골라 쓴다. `initialize`의 `authMethods`·`_meta`(등급 등)는 읽지 않는다.
 * - 스트림 처리기에서 예외를 밖으로 내보내지 않는다. 로그에는 본문을 넣지 않는다.
 */

import { publishAvailableModels, type ProviderModelListener } from '../../models/provider-probes';
import { randomUUID } from 'node:crypto';
import { readFile as readFileFromDisk } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { HIGH_COST_RULES, SUPPORTED_EFFORTS, type ModelSelection } from '../../../../contracts/cli-adapter';
import {
  DRIVER_CAPABILITIES,
  PROTOCOL_BASE_ARGS,
  isProviderSessionId,
  type ApprovalDecision,
  type ApprovalKind,
  type ApprovalOrigin,
  type ChatPathAttachment,
  type ChatPermissionMode,
  type ChatTranscriptItem,
  type DriverStartRequest,
  type DriverStartResult,
  type FileChangeSummary,
  type ModelChangeApproval,
  type NormalizedChatEvent,
  type ProtocolLaunchSpec,
  type ProtocolSessionDriver,
  type ProtocolSlashCommand,
  type SendTurnResult,
  type SessionExitReason,
  type ToolKind,
  type ToolStatus,
  type TurnOrigin,
  type TurnStopReason,
  type TurnUsage,
  type UserInputPart,
} from '../../../../contracts/protocol-engine';
import { assertModelName, isHighCostSelection, isHighCostUpgrade, normalizeEffort, parseVersion } from '../../adapters/common';
import { attachmentReferenceText, isPathInputPart, pathAttachmentMeta } from '../core/attachment-reference';
import { ProtocolDriverError, classifyTurnError, type DriverLogEntry, type DriverLogger, type TurnErrorClass } from '../core/errors';
import { ChatEventBus, type ChatEventInput } from '../core/event-bus';
import { approvalGateRules } from '../core/gate-patterns';
import { headDelegationDenial } from './head-delegation-guard';
import { LEASE_ENV, LEASE_SESSION_ENV } from '../../computer-use/types';
import { JsonRpcClient, JsonRpcError, type JsonRpcId, type JsonRpcInboundRequest, type JsonRpcNotification } from '../core/jsonrpc-client';
import { createNdjsonJsonReader, type NdjsonFramer } from '../core/ndjson-framer';
import { defaultNetworkProbe, type NetworkProbe } from '../core/network-check';
import { ProcessRunner, createLaunchEnv, type ProcessExit, type ProcessTreeKiller, type SpawnLike } from '../core/process-runner';
import { limitApprovalDetail, limitDiff, limitToolInput, limitToolOutput, redactEmails, stringifyForDisplay, truncateChars } from '../core/truncate';
import { checkCliVersion, versionGateEvent, versionGateMessage } from '../core/version-guard';
import { AGY_MEDIA_MAX_LINK_CHARS, extractAgyMediaLinks } from './agy-media';

const ENGINE = 'agy-acp' as const;
const CLI_NAME = 'agy';
const NETWORK_MESSAGE = '네트워크 연결이 끊겨 있거나 불안정합니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
const NETWORK_ERROR_TEXT = /\b(?:ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|network|offline|socket hang up|ECONNREFUSED)\b/i;

/** `adapters/agy.ts`의 `supportedVersions`와 같은 범위. */
export const AGY_SUPPORTED_VERSIONS = '>=1.5.0 <2.0.0';

/** ACP 프로토콜 버전(실측 1). */
const ACP_PROTOCOL_VERSION = 1;

/**
 * ask 모드 투명 안내(DEC-42 Q1=A). agy는 ask(`default`) 모드에서도 작업 폴더 안의 파일 수정을 CLI가 스스로 허용한다(실측,
 * C-07 `editApprovalInAskMode: 'auto-allowed'`). 사용자가 "매번 확인"으로 오해하지 않게 한 번 알린다.
 */
export const AGY_ASK_MODE_NOTICE =
  'agy는 매번 확인(ask) 모드에서도 작업 폴더 안의 파일 수정을 CLI가 스스로 허용합니다. 명령 실행은 매번 확인을 받고, 작업 폴더 밖의 파일 변경은 앱의 G-06 감시가 따로 잡아 알립니다.';

export interface AgyDriverTimeouts {
  /** `initialize` 응답을 기다리는 시간(ms). */
  readonly handshakeMs: number;
  /** `session/new`·`session/set_mode`·`session/set_model` 응답을 기다리는 시간(ms). */
  readonly requestMs: number;
  /** `session/load`(과거 기록 재생 포함) 응답을 기다리는 시간(ms). */
  readonly loadMs: number;
  /** stdin을 닫은 뒤 스스로 끝나기를 기다리는 시간(ms). */
  readonly closeGraceMs: number;
  /** 프로세스 트리를 끝낸 뒤 종료 이벤트를 기다리는 시간(ms). */
  readonly killWaitMs: number;
  /** `/compact`·`/compress` 문맥 요약 응답을 기다리는 시간(ms). 생략 시 `DEFAULT_COMPACT_TIMEOUT_MS`. */
  readonly compactMs?: number;
  /** `session/prompt` 턴 유휴 감시 기한(ms). 기본 10분, 0 이하는 비활성. 승인 대기 중에는 일시정지한다. */
  readonly promptIdleMs?: number;
  /** 유휴 만료로 `session/cancel`을 보낸 뒤 응답을 기다리는 유예 시간(ms). 기본 5초. */
  readonly cancelGraceMs?: number;
}

const DEFAULT_COMPACT_TIMEOUT_MS = 120_000;
const DEFAULT_PROMPT_IDLE_MS = 10 * 60_000;
const DEFAULT_CANCEL_GRACE_MS = 5_000;

const DEFAULT_TIMEOUTS: AgyDriverTimeouts = { handshakeMs: 30_000, requestMs: 30_000, loadMs: 120_000, closeGraceMs: 3_000, killWaitMs: 2_000 };

export interface AgyAcpDriverDeps {
  readonly onAvailableModels?: ProviderModelListener;
  readonly sessionRole?: 'Head' | 'Body';
  readonly hasBodyRoles?: boolean;
  readonly isNetworkOnline?: NetworkProbe;
  /** `agy.exe` 절대 경로(C-01과 같은 PATH 탐색 결과). */
  readonly command: string;
  /** `agy --version` 출력 또는 버전 문자열. 알 수 없으면 null. 호출자가 캐시해도 된다. */
  readonly probeVersion: () => Promise<string | null>;
  /** 자식 환경의 바탕. 기본은 현재 프로세스 환경. `buildChildEnv` 규칙을 거친다. */
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly registryPathDirs?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly comSpec?: string;
  readonly spawn?: SpawnLike;
  readonly killTree?: ProcessTreeKiller;
  readonly now?: () => Date;
  /** UUID 생성기. 턴 ID·미디어 ID에 쓴다. */
  readonly newId?: () => string;
  readonly timeouts?: Partial<AgyDriverTimeouts>;
  readonly log?: DriverLogger;
  /** 이미지 첨부를 읽는다. 기본은 디스크에서 읽기. */
  readonly readFile?: (filePath: string) => Promise<Uint8Array>;
  /** 사용자 홈 폴더. NanoBanana 산출물 폴더(`~/.gemini/antigravity-cli/brain/<id>/`) 판정에 쓴다. 기본 `os.homedir()`. */
  readonly homeDir?: string;
  /** `initialize`의 `clientInfo.version`. */
  readonly clientVersion?: string;
  /** DEC-312 2단계: Computer Use가 켜진 경우 `session/new`·`session/load`에 붙이는 ACP MCP 서버. 생략·빈 배열이면 기존처럼 연결하지 않는다. */
  readonly mcpServers?: readonly { readonly name: string; readonly command: string; readonly args: readonly string[]; readonly env?: Readonly<Record<string, string>> }[];
}

// ── 작은 도우미 ───────────────────────────────────────────────────────

type Json = Record<string, unknown>;

function rec(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const TITLE_MAX_CHARS = 200;
const ERROR_MESSAGE_MAX_CHARS = 500;
const STDERR_TAIL_CHARS = 2_000;
const STDERR_SUMMARY_CHARS = 300;
const PROVIDER_TEXT_SCAN_CHARS = 64_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOOL_PATHS = 50;
const MAX_FILE_CHANGES = 50;
/** 미디어 링크를 찾으려고 메시지별로 들고 있는 본문 상한. 넘으면 끝부분만 남긴다. */
const MEDIA_SCAN_BUFFER_CHARS = 256_000;
const MEDIA_SCAN_OVERLAP_CHARS = AGY_MEDIA_MAX_LINK_CHARS + 16;
/** 과거 기록 재생에서 받는 알림 수 상한과 블록 하나의 글자 수 상한. */
const MAX_HISTORY_UPDATES = 50_000;
const HISTORY_BLOCK_MAX_CHARS = 1_000_000;
const MAX_LOGGED_UNKNOWN = 20;

/** 첫 줄만 남겨 카드 제목으로 쓴다. */
function oneLine(text: string): string {
  const first = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  return truncateChars(first.trim(), TITLE_MAX_CHARS);
}

/** 공급자 문구를 화면·오류용으로 줄인다. 이메일은 가린다. */
function providerText(text: string, maxChars = ERROR_MESSAGE_MAX_CHARS): string {
  const head = text.length > PROVIDER_TEXT_SCAN_CHARS ? text.slice(0, PROVIDER_TEXT_SCAN_CHARS) : text;
  return truncateChars(redactEmails(head).trim(), maxChars);
}

const IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** 앱 권한 모드 → `session/set_mode`의 `modeId`(설계서 §2-4 실측). `auto`는 없다. */
const WIRE_PERMISSION_MODE: Readonly<Record<ChatPermissionMode, string>> = {
  ask: 'default',
  'accept-edits': 'accept-edits',
  // DEC-64 H1: 능동적 처리는 공급자 편집 자동 허용을 켜지 않는다. 모든 요청이 `session/request_permission`으로 와서 앱 정책을 거친다.
  proactive: 'default',
  plan: 'plan',
  // DEC-478: agy 문서화된 최고 허용은 accept-edits(`auto` 미전송). 잔여 카드는 앱이 full-access origin으로 자동 허용한다.
  'full-access': 'accept-edits',
  // DEC-677: 사용자지정 권한은 CLI를 '매번 확인'으로 두고, 허용 여부는 메인의 승인 분류가 정한다.
  custom: 'default',
};

function normalizeSlashCommands(raw: unknown): ProtocolSlashCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: ProtocolSlashCommand[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const row = rec(item);
    if (row === null) continue;
    const name = (str(row['name']) ?? '').replace(/^\/+/, '').trim();
    if (name === '' || seen.has(name)) continue;
    seen.add(name);
    const description = typeof row['description'] === 'string' ? row['description'] : '';
    const input = rec(row['input']);
    const argHint = str(input?.['hint']) ?? str(row['argHint']) ?? undefined;
    out.push(argHint === undefined ? { name, description } : { name, description, argHint });
  }
  return out;
}

function approvalOriginAllowed(origin: ApprovalOrigin, mode: ChatPermissionMode, decision: ApprovalDecision): boolean {
  if (origin === 'user-click') return true;
  if (origin === 'full-access' && mode === 'full-access' && decision === 'allow-once') return true;
  if (origin === 'custom-permission' && mode === 'custom' && decision === 'allow-once') return true;
  if (origin === 'proactive-policy' && (mode === 'proactive' || mode === 'full-access') && decision === 'allow-once') return true;
  if (origin === 'head-delegate' && (mode === 'proactive' || mode === 'full-access') && (decision === 'allow-once' || decision === 'deny')) return true;
  return false;
}

function appModeOf(wire: string): ChatPermissionMode | null {
  for (const mode of Object.keys(WIRE_PERMISSION_MODE) as ChatPermissionMode[]) {
    if (WIRE_PERMISSION_MODE[mode] === wire) return mode;
  }
  return null;
}

/**
 * 앱의 모델 선택 → `session/set_model`의 `modelId`. 실측 ID는 `gemini-4-hydrogen-low`처럼 모델 이름 뒤에 추론 수준이 붙는다.
 * Helium만 실측 `agy models` ID에 `-4-`가 없으므로(`gemini-helium-{low,medium,high,xhigh}`), 레거시 별칭 `gemini-4-helium`을 `gemini-helium`으로 정규화한다.
 * 추론 수준이 없으면 모델 이름 그대로다. 추론 수준이 있으면 모델 이름에 남은 접미사를 떼고 한 번만 붙인다(TASK-612).
 */
export function agyModelId(selection: ModelSelection): string {
  const model = selection.model.replace(/^gemini-4-helium/i, 'gemini-helium');
  return selection.effort === null ? model : `${model.replace(AGY_EFFORT_SUFFIX, '')}-${selection.effort}`;
}

const AGY_EFFORT_SUFFIX = /-(minimal|none|low|medium|high|xhigh|max)$/i;

/** `currentModelId`(결합 ID)를 모델 이름과 추론 수준으로 나눈다. agy가 지원하지 않는 수준이면 null이다. */
function splitAgyModelId(modelId: string): ModelSelection {
  const normalized = modelId.replace(/^gemini-4-helium/i, 'gemini-helium');
  const suffix = AGY_EFFORT_SUFFIX.exec(normalized)?.[1]?.toLowerCase() ?? null;
  return {
    model: normalized.replace(AGY_EFFORT_SUFFIX, ''),
    effort: suffix !== null && SUPPORTED_EFFORTS.agy.includes(suffix) ? suffix : null,
  };
}

function stopReasonOf(wire: string | null): TurnStopReason {
  if (wire === 'end_turn' || wire === 'max_tokens' || wire === 'refusal') return wire;
  if (wire === 'cancelled') return 'interrupted';
  return 'other';
}

/** ACP `-32000`은 인증 필요다(실측: 한도 초과도 같은 코드로 온다). 한도 문구면 quota, 아니면 auth. 둘 다 G-16. */
function classifyRpcError(error: unknown): TurnErrorClass {
  const message = errorText(error);
  if (error instanceof JsonRpcError && error.code === -32000) {
    const found = classifyTurnError(message);
    return found.code === 'quota' ? found : { code: 'auth', retryable: false, gateRule: 'G-16' };
  }
  return classifyTurnError(message);
}

// ── 사용량 ────────────────────────────────────────────────────────────

interface AgyTokens {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly thinkingTokens: number | null;
}

const NO_TOKENS: AgyTokens = { inputTokens: null, outputTokens: null, cachedInputTokens: null, thinkingTokens: null };

/** `_meta.antigravity.turnUsage`·`session/prompt` 결과의 `usage`(실측 모양). */
function readTokens(value: unknown): AgyTokens | null {
  const usage = rec(value);
  if (!usage) return null;
  return {
    inputTokens: num(usage['inputTokens']),
    outputTokens: num(usage['outputTokens']),
    cachedInputTokens: num(usage['cachedReadTokens']),
    thinkingTokens: num(usage['thoughtTokens']),
  };
}

// ── 도구 ──────────────────────────────────────────────────────────────

/** ACP `ToolKind` → C-07 `ToolKind`. */
const WIRE_TOOL_KIND: Readonly<Record<string, ToolKind>> = {
  read: 'read',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  search: 'search',
  execute: 'execute',
  fetch: 'fetch',
  think: 'other',
  switch_mode: 'plan',
};

function toolKindOf(name: string, wireKind: string | null, args: Json): ToolKind {
  if (name === 'generate_image') return 'image';
  if (name === 'invoke_subagent') return str(args['TypeName']) === 'image-generator' ? 'image' : 'subagent';
  if (wireKind !== null && Object.hasOwn(WIRE_TOOL_KIND, wireKind)) return WIRE_TOOL_KIND[wireKind] ?? 'other';
  return 'other';
}

function toolArgs(state: Json): Json {
  return rec(state['args']) ?? rec(state['rawInput']) ?? {};
}

function commandOf(args: Json): string | null {
  return str(args['CommandLine']) ?? str(args['command']);
}

interface ToolState {
  readonly toolCallId: string;
  /** 지금까지 받은 상태를 합친 것(`tool_call_update`는 전체 상태를 다시 보낸다, 실측). */
  merged: Json;
  started: boolean;
  completed: boolean;
}

/** 공급자 도구 상태에서 카드에 쓸 값을 뽑는다. */
interface ToolView {
  readonly name: string;
  readonly kind: ToolKind;
  readonly title: string;
  readonly command: string | null;
  readonly args: Json;
  readonly paths: string[];
  readonly subagentLabel: string | null;
}

/** 출력 조각(`content[]`의 text)을 잇는다. */
function contentText(content: unknown): string {
  const texts: string[] = [];
  for (const item of list(content)) {
    const entry = rec(item);
    if (entry?.['type'] !== 'content') continue;
    const inner = rec(entry['content']);
    const text = inner?.['type'] === 'text' ? str(inner['text']) : null;
    if (text !== null) texts.push(text);
  }
  return texts.join('\n');
}

function textLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** `{type:'diff', path, oldText?, newText}`(실측)로 통합 diff를 만든다. 앞뒤 문맥 없이 전체를 바꾸는 덩어리 하나다. */
function unifiedDiff(filePath: string, oldText: string | null, newText: string): string {
  const cap = (text: string): string => (text.length > CHAT_DIFF_SOURCE_CHARS ? text.slice(0, CHAT_DIFF_SOURCE_CHARS) : text);
  const added = textLines(cap(newText));
  const removed = oldText === null ? [] : textLines(cap(oldText));
  const range = (count: number): string => `${count === 0 ? 0 : 1},${count}`;
  const lines = [
    oldText === null ? '--- /dev/null' : `--- ${filePath}`,
    `+++ ${filePath}`,
    `@@ -${range(removed.length)} +${range(added.length)} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ];
  return limitDiff(lines.join('\n'));
}

/** diff를 만들 때 원문에서 보는 글자 수. 결과는 `CHAT_LIMITS.diffChars`에서 다시 자른다. */
const CHAT_DIFF_SOURCE_CHARS = 400_000;

interface OpenApproval {
  readonly rpcId: JsonRpcId;
  readonly turnId: string;
  readonly toolCallId: string | null;
  readonly allowOptionId: string | null;
  readonly rejectOptionId: string | null;
}

/** 실시간 턴과 과거 기록 재생이 같은 규칙으로 정규화하도록 공유하는 상태. */
interface StreamContext {
  turnId: string;
  readonly tools: Map<string, ToolState>;
  /** 드라이버가 거부·취소로 답한 도구 호출 ID. `declined` 판정의 유일한 근거다. */
  readonly declined: ReadonlySet<string>;
  /** 이 턴에서 가장 최근의 이미지 도구 호출. 본문 링크 미디어의 `toolCallId`로 쓴다. */
  lastImageToolId: string | null;
  /** 이 턴에서 이미 낸 미디어 경로(Windows는 소문자). */
  readonly mediaSeen: Set<string>;
  readonly emit: (input: ChatEventInput) => void;
}

interface TurnState extends StreamContext {
  readonly id: string;
  readonly origin: TurnOrigin;
  interruptRequested: boolean;
  /** 메시지별 본문(미디어 링크 찾기용, 상한 있음). 키는 정규화한 messageId. */
  readonly messageText: Map<string, string>;
  tokens: AgyTokens | null;
  contextUsed: number | null;
  contextSize: number | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  cancelTimer: ReturnType<typeof setTimeout> | null;
  timedOutReason: 'idle' | 'compact' | null;
}

/** idle: 시작 전 · starting: 핸드셰이크 중 · ready: 입력 가능 · failed: 시작 실패(프로세스 없음 또는 정리 중) · exited: 프로세스 종료 */
type Phase = 'idle' | 'starting' | 'ready' | 'failed' | 'exited';

type SessionOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: 'not-started' | 'exited' };

// ── 드라이버 ──────────────────────────────────────────────────────────

export class AgyAcpDriver implements ProtocolSessionDriver {
  readonly cli = 'agy' as const;
  readonly engine = ENGINE;
  readonly capabilities = DRIVER_CAPABILITIES[ENGINE];
  readonly supportedVersions = AGY_SUPPORTED_VERSIONS;

  private readonly deps: AgyAcpDriverDeps;
  private readonly platform: NodeJS.Platform;
  private readonly timeouts: AgyDriverTimeouts;
  private readonly newId: () => string;
  private readonly homeDir: string;

  private listeners: readonly ((event: NormalizedChatEvent) => void)[] = [];
  private bus: ChatEventBus | null = null;
  private runner: ProcessRunner | null = null;
  private reader: NdjsonFramer | null = null;
  private client: JsonRpcClient | null = null;
  private readonly stderrDecoder = new StringDecoder('utf8');
  private stderrTail = '';

  private phase: Phase = 'idle';
  private appSessionId = '';
  private cwd = '';
  private providerSessionId: string | null = null;
  private cliVersion: string | null = null;
  private loadSessionSupported = false;
  private model: string | null = null;
  private effort: string | null = null;
  /** 대화를 만들기 전에 고른 모델. `session/new` 직후 적용한다. */
  private pendingSelection: ModelSelection | null = null;
  private permissionMode: ChatPermissionMode = 'ask';
  /** agy가 실제로 있다고 알려 준 모드(`modeId`). 모르면 null. */
  private wireMode: string | null = null;
  private resumed = false;
  private askNoticeSent = false;

  /** `session/load` 재생 중이면 true. 그동안 온 알림은 화면에 내지 않고 기록으로 모은다. */
  private loading = false;
  private historyRaw: Json[] = [];
  private history: readonly NormalizedChatEvent[] | null = null;

  private turn: TurnState | null = null;
  private sending = false;
  private readonly approvals = new Map<string, OpenApproval>();
  private readonly declinedTools = new Set<string>();

  private closeReason: SessionExitReason | null = null;
  private handshakeMessage: string | null = null;
  private handshakeErrorEmitted = false;
  private unknownMessages = 0;
  private advertisedCommands: ProtocolSlashCommand[] = [];
  private lastContextUsed: number | null = null;
  private lastContextSize: number | null = null;
  private compacting: {
    resolve: (result: { readonly ok: boolean; readonly error?: string }) => void;
    emitted: boolean;
    preTokens: number | null;
    timer: ReturnType<typeof setTimeout>;
    turnId: string;
  } | null = null;

  constructor(deps: AgyAcpDriverDeps) {
    this.deps = deps;
    this.platform = deps.platform ?? process.platform;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts };
    this.newId = deps.newId ?? (() => randomUUID());
    this.homeDir = deps.homeDir ?? homedir();
  }

  // ── 실행 규격 ───────────────────────────────────────────────────────

  /** 프로세스를 띄우지 않고 실행 규격만 만든다. agy는 인자가 `acp`뿐이다(모델·모드·이어받기는 실행 중 요청으로 정한다). */
  launchSpec(request: DriverStartRequest): ProtocolLaunchSpec {
    if (typeof request.sessionId !== 'string' || request.sessionId.trim() === '') {
      throw new ProtocolDriverError('INVALID_INPUT', '세션 ID가 비어 있습니다.');
    }
    if (typeof request.cwd !== 'string' || !this.isAbsolutePath(request.cwd)) {
      throw new ProtocolDriverError('INVALID_INPUT', '작업 폴더는 절대 경로여야 합니다.');
    }
    // 계약에 없는 값(`auto` 등)으로는 시작하지 않는다.
    if (!Object.hasOwn(WIRE_PERMISSION_MODE, request.permissionMode)) {
      throw new ProtocolDriverError('INVALID_INPUT', '지원하지 않는 권한 모드입니다.');
    }
    if (request.resume !== null && !isProviderSessionId(request.resume)) {
      throw new ProtocolDriverError('INVALID_INPUT', '이어받을 대화 ID가 UUID 형식이 아닙니다.');
    }
    if (request.selection !== null) this.checkedSelection(request.selection);
    return {
      engine: ENGINE,
      command: this.deps.command,
      args: [...PROTOCOL_BASE_ARGS[ENGINE]],
      cwd: request.cwd,
      env: createLaunchEnv(this.deps.baseEnv ?? process.env, this.deps.registryPathDirs ?? [], this.platform),
      stdio: 'pipe',
    };
  }

  private isAbsolutePath(value: string): boolean {
    return this.platform === 'win32' ? path.win32.isAbsolute(value) && /^[A-Za-z]:[\\/]/.test(value) : path.posix.isAbsolute(value);
  }

  /** 모델 이름 형식과 추론 수준을 확인하고 추론 수준 표기를 정규화한다. */
  private checkedSelection(selection: ModelSelection): ModelSelection {
    try {
      assertModelName(selection.model);
    } catch (error) {
      throw new ProtocolDriverError('INVALID_INPUT', errorText(error));
    }
    if (selection.effort === null) return { model: selection.model, effort: null };
    const effort = normalizeEffort(selection.effort);
    if (!SUPPORTED_EFFORTS.agy.includes(effort)) {
      throw new ProtocolDriverError('INVALID_INPUT', `지원하지 않는 추론 수준입니다: ${JSON.stringify(selection.effort)}`);
    }
    return { model: selection.model, effort };
  }

  // ── 시작 ────────────────────────────────────────────────────────────

  async start(request: DriverStartRequest): Promise<DriverStartResult> {
    if (this.phase !== 'idle') throw new ProtocolDriverError('ALREADY_STARTED', '이미 시작한 드라이버입니다. 세션마다 새 드라이버를 만드세요.');
    const spec = this.launchSpec(request);
    this.phase = 'starting';
    this.appSessionId = request.sessionId;
    this.cwd = request.cwd;
    this.bus = new ChatEventBus({ sessionId: request.sessionId, ...(this.deps.now ? { now: this.deps.now } : {}) });
    this.bus.on((event) => this.dispatch(event));

    // G-17: 지원 범위 밖이거나 버전을 모르면 띄우지 않는다.
    let versionOutput: string | null = null;
    try {
      versionOutput = await this.deps.probeVersion();
    } catch (error) {
      this.log('warn', 'CLI 버전 조회 실패', { error: providerText(errorText(error), 120) });
    }
    const check = checkCliVersion(versionOutput, AGY_SUPPORTED_VERSIONS);
    if (!check.ok) {
      this.phase = 'failed';
      this.emit(versionGateEvent(check, CLI_NAME, AGY_SUPPORTED_VERSIONS));
      throw new ProtocolDriverError('VERSION_UNSUPPORTED', versionGateMessage(check, CLI_NAME, AGY_SUPPORTED_VERSIONS), 'G-17');
    }
    if (this.closeReason !== null) {
      this.phase = 'failed';
      throw new ProtocolDriverError('HANDSHAKE_FAILED', '시작 도중 닫혔습니다.', 'G-17');
    }

    this.cliVersion = check.version;
    const selection = request.selection === null ? null : this.checkedSelection(request.selection);
    this.pendingSelection = selection;
    this.model = selection?.model ?? null;
    this.effort = selection?.effort ?? null;
    this.permissionMode = request.permissionMode;

    const client = new JsonRpcClient({
      flavor: 'jsonrpc-2.0',
      send: (line) => this.runner?.write(line) ?? false,
      onRequest: (inbound) => this.handleRequest(inbound),
      onNotification: (notification) => this.handleNotification(notification),
      onProtocolError: (error) => this.log('warn', 'JSON-RPC 메시지를 처리하지 못함', { kind: error.kind }),
      defaultTimeoutMs: this.timeouts.requestMs,
    });
    this.client = client;
    const reader = createNdjsonJsonReader({
      onMessage: (value) => client.handleMessage(value),
      onError: (error) => this.log('warn', 'stdout 줄을 해석하지 못함', { kind: error.kind, chars: error.chars }),
    });
    this.reader = reader;
    const runner = new ProcessRunner({
      command: spec.command,
      args: spec.args,
      cwd: spec.cwd,
      env: spec.env,
      platform: this.platform,
      closeGraceMs: this.timeouts.closeGraceMs,
      killWaitMs: this.timeouts.killWaitMs,
      ...(this.deps.comSpec !== undefined ? { comSpec: this.deps.comSpec } : {}),
      ...(this.deps.spawn ? { spawn: this.deps.spawn } : {}),
      ...(this.deps.killTree ? { killTree: this.deps.killTree } : {}),
      onStdout: (chunk) => reader.push(chunk),
      onStderr: (chunk) => this.handleStderr(chunk),
      onExit: (exit) => this.handleExit(exit),
      onWriteError: (code) => {
        this.log('warn', 'stdin 쓰기 오류', { code });
        this.handleStdinFailure();
      },
    });
    this.runner = runner;
    try {
      runner.start();
    } catch (error) {
      this.runner = null;
      this.phase = 'failed';
      throw this.handshakeFailure(`${CLI_NAME}를 실행하지 못했습니다: ${providerText(errorText(error), 200)}`);
    }
    if (!runner.running) throw this.handshakeFailure(`${CLI_NAME}를 실행하지 못했습니다.`);

    await this.initialize(client);

    if (request.resume !== null) {
      await this.loadSession(client, request.resume);
    }
    if (this.phase !== 'starting' || this.closeReason !== null) throw this.handshakeFailure(`${CLI_NAME}가 시작 도중 끝났습니다.`);

    this.phase = 'ready';
    this.emitBound();
    this.maybeAskNotice();
    return { providerSessionId: this.providerSessionId, resumed: this.resumed, model: this.model, effort: this.effort };
  }

  private async initialize(client: JsonRpcClient): Promise<void> {
    let init: Json;
    try {
      init =
        rec(
          await client.request(
            'initialize',
            {
              protocolVersion: ACP_PROTOCOL_VERSION,
              clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
              clientInfo: { name: 'ai-stro', title: 'AI-Stro', version: this.deps.clientVersion ?? '1.0.0' },
            },
            this.timeouts.handshakeMs,
          ),
        ) ?? {};
    } catch (error) {
      throw this.handshakeFailure(`${CLI_NAME} 초기 요청(initialize)에 실패했습니다: ${providerText(errorText(error), 200)}`);
    }
    // 필요한 값만 읽는다. `authMethods`·`agentCapabilities._meta`는 읽지 않는다.
    if (num(init['protocolVersion']) !== ACP_PROTOCOL_VERSION) {
      throw this.handshakeFailure(`${CLI_NAME}의 ACP 프로토콜 버전이 지원 범위(1) 밖입니다.`);
    }
    const reportedText = str(rec(init['agentInfo'])?.['version']);
    const reported = reportedText === null ? null : parseVersion(reportedText);
    if (reported !== null) {
      // 미리 조회한 버전이 캐시였거나 다른 실행 파일의 것일 수 있다. 실제로 뜬 프로세스가 보고한 버전으로 다시 확인한다(G-17).
      const recheck = checkCliVersion(reported, AGY_SUPPORTED_VERSIONS);
      if (!recheck.ok) throw this.handshakeFailure(versionGateMessage(recheck, CLI_NAME, AGY_SUPPORTED_VERSIONS), 'VERSION_UNSUPPORTED');
      this.cliVersion = reported;
    }
    const capabilities = rec(init['agentCapabilities']);
    this.loadSessionSupported = capabilities?.['loadSession'] === true || capabilities?.['load_session'] === true;
  }

  private mcpServersForSession(): readonly { readonly name: string; readonly command: string; readonly args: readonly string[]; readonly env: readonly { readonly name: string; readonly value: string }[] }[] {
    const sessionId = this.appSessionId;
    return (this.deps.mcpServers ?? []).map((server) => {
      const env = { ...(server.env ?? {}) };
      if (typeof env[LEASE_ENV] === 'string' && env[LEASE_ENV] !== '' && sessionId !== '') {
        env[LEASE_SESSION_ENV] = sessionId;
      }
      // ACP McpServerStdio 규격: `env`는 `EnvVariable[]` (`[{ name, value }]`)다.
      return { ...server, env: Object.entries(env).map(([name, value]) => ({ name, value })) };
    });
  }

  /** 이어받기: `session/load`는 응답 전에 과거 기록을 `session/update`로 재생한다(실측). 재생분은 기록으로만 모은다. */
  private async loadSession(client: JsonRpcClient, resume: string): Promise<void> {
    if (!this.loadSessionSupported) throw this.handshakeFailure(`이 ${CLI_NAME}는 대화 이어받기(session/load)를 지원하지 않습니다.`);
    this.providerSessionId = resume;
    this.loading = true;
    this.historyRaw = [];
    let result: Json;
    try {
      result = rec(await client.request('session/load', { sessionId: resume, cwd: this.cwd, mcpServers: this.mcpServersForSession() }, this.timeouts.loadMs)) ?? {};
    } catch (error) {
      throw this.handshakeFailure(`이전 대화를 열지 못했습니다: ${providerText(errorText(error), 200)}`);
    } finally {
      this.loading = false;
    }
    this.resumed = true;
    this.readSessionConfig(result);
    await this.pushMode();
    if (this.wireMode !== WIRE_PERMISSION_MODE[this.permissionMode] && this.closeReason === null && this.phase === 'starting') {
      this.emit({
        type: 'session.notice',
        level: 'warning',
        code: 'other',
        text: `권한 모드를 '${this.permissionMode}'로 맞추지 못했습니다. 첫 입력 때 다시 시도하고, 맞추지 못하면 입력을 보내지 않습니다.`,
        gateRule: null,
      });
    }
    await this.pushPendingModel();
  }

  /** `session/new`·`session/load` 결과에서 현재 모델·모드를 읽는다. */
  private readSessionConfig(result: Json): void {
    publishAvailableModels(this.deps.onAvailableModels, rec(result['models']));
    const currentModel = str(rec(result['models'])?.['currentModelId']);
    const current = currentModel === null ? null : splitAgyModelId(currentModel);
    if (this.pendingSelection === null && current !== null) {
      this.model = current.model;
      this.effort = current.effort;
    }
    this.lastProviderSelection = current;
    const currentMode = str(rec(result['modes'])?.['currentModeId']);
    if (currentMode !== null) this.wireMode = currentMode;
  }

  private lastProviderSelection: ModelSelection | null = null;

  /** 지금 앱 모드를 agy에 보낸다. 실패하면 agy가 알려 준 모드를 그대로 둔다. */
  private async pushMode(): Promise<boolean> {
    const client = this.client;
    const sessionId = this.providerSessionId;
    if (!client || sessionId === null) return false;
    const wanted = WIRE_PERMISSION_MODE[this.permissionMode];
    try {
      await client.request('session/set_mode', { sessionId, modeId: wanted }, this.timeouts.requestMs);
      this.wireMode = wanted;
      return true;
    } catch (error) {
      this.log('warn', 'session/set_mode 실패', { reason: error instanceof JsonRpcError ? error.kind : 'unknown' });
      return false;
    }
  }

  /** 대화를 만들기 전에 고른 모델을 적용한다. 실패하면 경고를 내고 agy의 현재 모델로 진행한다. */
  private async pushPendingModel(): Promise<void> {
    const client = this.client;
    const sessionId = this.providerSessionId;
    const selection = this.pendingSelection;
    if (!client || sessionId === null || selection === null) return;
    this.pendingSelection = null;
    const modelId = agyModelId(selection);
    try {
      await client.request('session/set_model', { sessionId, modelId }, this.timeouts.requestMs);
      this.model = selection.model;
      this.effort = selection.effort;
    } catch (error) {
      if (error instanceof JsonRpcError && error.kind === 'closed') return;
      this.model = this.lastProviderSelection?.model ?? null;
      this.effort = this.lastProviderSelection?.effort ?? null;
      this.emit({
        type: 'session.notice',
        level: 'warning',
        code: 'other',
        text: `모델 '${modelId}'을(를) 적용하지 못해 ${CLI_NAME}의 현재 모델${this.model === null ? '' : `(${providerText(this.model, 80)})`}로 진행합니다.`,
        gateRule: null,
      });
    }
  }

  /** 핸드셰이크 실패를 한 번만 알리고(G-17), 떠 있는 프로세스를 정리한 뒤 던질 오류를 만든다. */
  private handshakeFailure(message: string, code: 'HANDSHAKE_FAILED' | 'VERSION_UNSUPPORTED' = 'HANDSHAKE_FAILED'): ProtocolDriverError {
    const text = this.handshakeMessage ?? message;
    this.emitHandshakeError(text);
    if (this.phase === 'starting') this.phase = 'failed';
    void this.runner?.close();
    return new ProtocolDriverError(code, text, 'G-17');
  }

  /** 호출자가 요청한 종료인가. 드라이버가 stdin 끊김을 보고 스스로 건 정리('crash')는 요청한 종료가 아니다. */
  private get closedOnPurpose(): boolean {
    return this.closeReason !== null && this.closeReason !== 'crash';
  }

  /** stdin이 닫혔는데 프로세스가 살아 있으면 입력도 승인 응답도 보낼 수 없다. 프로세스를 정리하고 'crash'로 알린다. */
  private handleStdinFailure(): void {
    const runner = this.runner;
    if (!runner || !runner.running || runner.stdinWritable || this.closeReason !== null) return;
    void this.close('crash');
  }

  private emitHandshakeError(message: string): void {
    if (this.handshakeErrorEmitted || this.closedOnPurpose) return;
    this.handshakeErrorEmitted = true;
    this.handshakeMessage = message;
    this.emit({ type: 'turn.error', turnId: null, code: 'protocol', message, retryable: false, gateRule: 'G-17' });
  }

  private emitBound(): void {
    this.emit({
      type: 'session.bound',
      cli: 'agy',
      engine: ENGINE,
      providerSessionId: this.providerSessionId,
      cliVersion: this.cliVersion,
      model: this.model,
      effort: this.effort,
      permissionMode: this.permissionMode,
      resumed: this.resumed,
    });
  }

  /** ask 모드가 처음 적용될 때 한 번만 안내한다(DEC-42 Q1=A). C-07에 'permission-mode' 코드가 없어 'other'를 쓴다. */
  private maybeAskNotice(): void {
    if ((this.permissionMode !== 'ask' && this.permissionMode !== 'custom') || this.askNoticeSent) return;
    this.askNoticeSent = true;
    this.emit({ type: 'session.notice', level: 'info', code: 'other', text: AGY_ASK_MODE_NOTICE, gateRule: null });
  }

  // ── 과거 기록 ───────────────────────────────────────────────────────

  /**
   * 이어받은 대화의 과거 기록을 정규화 이벤트로 돌려준다(`historySource: 'driver-replay'`).
   * 실시간 버스와 별개의 seq(1부터)를 쓰고, 청취자에게는 보내지 않는다. 새 대화면 빈 배열.
   * 재생 기록에는 턴 경계 신호가 없어 `turn.started`·`turn.completed`는 만들지 않는다. 턴 ID는 `history-<n>`이다.
   */
  async loadHistory(): Promise<readonly NormalizedChatEvent[]> {
    if (this.history === null) this.history = this.historyRaw.length === 0 ? [] : this.buildHistory();
    return this.history;
  }

  /** 같은 기록을 화면 복원용 `ChatTranscriptItem[]`로 접는다. */
  async loadHistoryTranscript(): Promise<readonly ChatTranscriptItem[]> {
    return foldTranscript(await this.loadHistory());
  }

  private buildHistory(): NormalizedChatEvent[] {
    const events: NormalizedChatEvent[] = [];
    const bus = new ChatEventBus({ sessionId: this.appSessionId, ...(this.deps.now ? { now: this.deps.now } : {}) });
    bus.on((event) => events.push(event));
    let turnNumber = 0;
    const context: StreamContext = {
      turnId: 'history-0',
      tools: new Map(),
      declined: new Set(),
      lastImageToolId: null,
      mediaSeen: new Set(),
      emit: (input) => {
        bus.emit(input);
      },
    };
    let block: { kind: 'user' | 'text' | 'thought'; messageId: string | null; text: string } | null = null;
    const flush = (): void => {
      if (block === null) return;
      const current = block;
      block = null;
      if (current.kind === 'user') {
        turnNumber += 1;
        context.turnId = `history-${turnNumber}`;
        context.lastImageToolId = null;
        context.mediaSeen.clear();
        context.emit({ type: 'user.message', turnId: context.turnId, text: current.text, origin: 'user', attachments: [] });
        return;
      }
      const messageId = `${context.turnId}:${current.messageId ?? current.kind}`;
      if (current.kind === 'thought') {
        context.emit({ type: 'thinking.delta', turnId: context.turnId, messageId, delta: current.text, summarized: false, estimatedTokens: null });
        return;
      }
      context.emit({ type: 'text.delta', turnId: context.turnId, messageId, delta: current.text });
      this.emitMedia(context, current.text);
    };
    const KIND: Readonly<Record<string, 'user' | 'text' | 'thought'>> = {
      user_message_chunk: 'user',
      agent_message_chunk: 'text',
      agent_thought_chunk: 'thought',
    };
    for (const update of this.historyRaw) {
      const type = str(update['sessionUpdate']) ?? '';
      const kind = Object.hasOwn(KIND, type) ? KIND[type] : undefined;
      if (kind !== undefined) {
        const text = chunkText(update);
        if (text === null) continue;
        const messageId = str(update['messageId']);
        if (block !== null && block.kind === kind && block.messageId === messageId) {
          if (block.text.length < HISTORY_BLOCK_MAX_CHARS) block.text = truncateChars(block.text + text, HISTORY_BLOCK_MAX_CHARS);
          continue;
        }
        flush();
        block = { kind, messageId, text: truncateChars(text, HISTORY_BLOCK_MAX_CHARS) };
        continue;
      }
      if (type === 'tool_call' || type === 'tool_call_update') {
        flush();
        this.trackTool(context, update);
      }
    }
    flush();
    return events;
  }

  // ── 입력 ────────────────────────────────────────────────────────────

  async sendTurn(parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> {
    if (this.phase === 'exited' || this.closeReason !== null) return { accepted: false, reason: 'exited' };
    if (this.phase !== 'ready') return { accepted: false, reason: 'not-started' };
    const usable = parts.filter((part) => part.type !== 'text' || part.text.trim() !== '');
    if (usable.length === 0) return { accepted: false, reason: 'empty-input' };
    if (this.approvals.size > 0) return { accepted: false, reason: 'awaiting-approval' };
    if (this.turn !== null || this.sending) return { accepted: false, reason: 'busy' };

    this.sending = true;
    try {
      const prompt: Json[] = [];
      const texts: string[] = [];
      const attachments: { kind: 'image'; path: string }[] = [];
      const pathAttachments: ChatPathAttachment[] = [];
      for (const part of usable) {
        if (part.type === 'text') {
          prompt.push({ type: 'text', text: part.text });
          texts.push(part.text);
        } else if (isPathInputPart(part)) {
          // TASK-135: 파일·폴더는 내용을 읽지 않고 원본 경로 참조 문구만 모델 입력에 더한다.
          prompt.push({ type: 'text', text: attachmentReferenceText(part) });
          pathAttachments.push(pathAttachmentMeta(part));
        } else {
          prompt.push(await this.imageBlock(part.path));
          attachments.push({ kind: 'image', path: part.path });
        }
      }
      if (this.phase !== 'ready' || this.closeReason !== null) return { accepted: false, reason: 'exited' };

      // DEC-38: 새 대화는 첫 입력 때 만든다.
      if (this.providerSessionId === null) {
        const created = await this.createSession();
        if (!created.ok) return { accepted: false, reason: created.reason };
      } else if (this.wireMode !== WIRE_PERMISSION_MODE[this.permissionMode]) {
        const synced = await this.ensureMode();
        if (!synced.ok) return { accepted: false, reason: synced.reason };
      }
      const client = this.client;
      const sessionId = this.providerSessionId;
      if (this.phase !== 'ready' || this.closeReason !== null || !client || sessionId === null || !(this.runner?.stdinWritable ?? false)) {
        return { accepted: false, reason: 'exited' };
      }

      // 거부 기록은 턴 안에서만 쓴다(리뷰 LOW-6).
      this.declinedTools.clear();
      const turn = this.newTurn(this.newId(), origin);
      this.turn = turn;
      this.emit({ type: 'user.message', turnId: turn.id, text: texts.join('\n'), origin, attachments, ...(pathAttachments.length > 0 ? { pathAttachments } : {}) });
      this.emit({ type: 'turn.started', turnId: turn.id, origin });
      this.refreshTurnIdleTimer(turn);
      // 턴 전체가 요청 하나다. 응답(`stopReason`)이 턴의 끝이므로 RPC 자체 기한은 0으로 두고 유휴 감시 타이머로 보호한다(CRASH-A01).
      client.request('session/prompt', { sessionId, prompt }, 0).then(
        (result) => this.finishTurn(turn, result),
        (error: unknown) => this.failTurn(turn, error),
      );
      return { accepted: true, turnId: turn.id };
    } finally {
      this.sending = false;
    }
  }

  /** 첫 입력 때 대화를 만들고 모드·모델을 맞춘 뒤 실제 ID를 담은 `session.bound`를 낸다. */
  private async createSession(): Promise<SessionOutcome> {
    const client = this.client;
    if (!client) return { ok: false, reason: 'exited' };
    const isOnline = this.deps.isNetworkOnline ?? defaultNetworkProbe;
    const networkFailure = (): SessionOutcome => {
      this.emit({ type: 'turn.error', turnId: null, code: 'network', message: NETWORK_MESSAGE, retryable: true, gateRule: null });
      return { ok: false, reason: 'not-started' };
    };
    if (!isOnline()) return networkFailure();
    let result: Json;
    try {
      result = rec(await client.request('session/new', { cwd: this.cwd, mcpServers: this.mcpServersForSession() }, this.timeouts.requestMs)) ?? {};
    } catch (error) {
      if (this.phase !== 'ready' || this.closeReason !== null || (error instanceof JsonRpcError && error.kind === 'closed')) {
        return { ok: false, reason: 'exited' };
      }
      if (!isOnline() || NETWORK_ERROR_TEXT.test(errorText(error))) return networkFailure();
      const found = classifyRpcError(error);
      const known = found.code !== 'unknown';
      this.emit({
        type: 'turn.error',
        turnId: null,
        code: known ? found.code : 'protocol',
        message: `새 대화를 만들지 못했습니다: ${providerText(errorText(error), 200)}`,
        retryable: known ? found.retryable : false,
        gateRule: known ? found.gateRule : 'G-17',
      });
      return { ok: false, reason: 'not-started' };
    }
    if (this.phase !== 'ready' || this.closeReason !== null) return { ok: false, reason: 'exited' };
    const sessionId = str(result['sessionId']);
    if (sessionId === null || !isProviderSessionId(sessionId)) {
      this.emit({ type: 'turn.error', turnId: null, code: 'protocol', message: 'session/new 응답에 올바른 대화 ID가 없습니다.', retryable: false, gateRule: 'G-17' });
      return { ok: false, reason: 'not-started' };
    }
    this.providerSessionId = sessionId;
    this.readSessionConfig(result);
    await this.pushMode();
    const modeOk = this.wireMode === WIRE_PERMISSION_MODE[this.permissionMode];
    if (modeOk) await this.pushPendingModel();
    if (this.phase !== 'ready' || this.closeReason !== null) return { ok: false, reason: 'exited' };
    this.emitBound();
    if (!modeOk) {
      this.emitModeRefusal();
      return { ok: false, reason: 'not-started' };
    }
    return { ok: true };
  }

  /** 이미 있는 대화의 모드가 앱 모드와 다르면 맞춘다. 맞추지 못하면 입력을 보내지 않는다. */
  private async ensureMode(): Promise<SessionOutcome> {
    await this.pushMode();
    if (this.phase !== 'ready' || this.closeReason !== null) return { ok: false, reason: 'exited' };
    if (this.wireMode === WIRE_PERMISSION_MODE[this.permissionMode]) {
      // 첫 입력 때 모드를 맞추지 못해 미뤄 둔 모델이 있으면 지금 적용한다(리뷰 MEDIUM-1).
      if (this.pendingSelection !== null) {
        await this.pushPendingModel();
        if (this.phase !== 'ready' || this.closeReason !== null) return { ok: false, reason: 'exited' };
        this.emitBound();
      }
      return { ok: true };
    }
    this.emitModeRefusal();
    return { ok: false, reason: 'not-started' };
  }

  private emitModeRefusal(): void {
    this.emit({
      type: 'turn.error',
      turnId: null,
      code: 'protocol',
      message: `${CLI_NAME}에 권한 모드 '${this.permissionMode}'를 적용하지 못해 입력을 보내지 않았습니다. 다시 보내면 다시 시도합니다.`,
      retryable: true,
      gateRule: null,
    });
  }

  private newTurn(id: string, origin: TurnOrigin): TurnState {
    return {
      id,
      origin,
      turnId: id,
      interruptRequested: false,
      tools: new Map(),
      declined: this.declinedTools,
      lastImageToolId: null,
      mediaSeen: new Set(),
      emit: (input) => this.emit(input),
      messageText: new Map(),
      tokens: null,
      contextUsed: null,
      contextSize: null,
      idleTimer: null,
      cancelTimer: null,
      timedOutReason: null,
    };
  }

  private clearTurnTimers(turn: TurnState): void {
    if (turn.idleTimer !== null) {
      clearTimeout(turn.idleTimer);
      turn.idleTimer = null;
    }
    if (turn.cancelTimer !== null) {
      clearTimeout(turn.cancelTimer);
      turn.cancelTimer = null;
    }
  }

  private pauseTurnIdleTimer(turn: TurnState | null): void {
    if (turn === null || turn.idleTimer === null) return;
    clearTimeout(turn.idleTimer);
    turn.idleTimer = null;
  }

  private refreshTurnIdleTimer(turn: TurnState): void {
    if (this.turn !== turn || turn.timedOutReason !== null || this.approvals.size > 0) return;
    if (turn.idleTimer !== null) {
      clearTimeout(turn.idleTimer);
      turn.idleTimer = null;
    }
    const idleMs = this.timeouts.promptIdleMs ?? DEFAULT_PROMPT_IDLE_MS;
    if (idleMs <= 0) return;
    turn.idleTimer = setTimeout(() => this.onTurnIdleTimeout(turn), idleMs);
  }

  private onTurnIdleTimeout(turn: TurnState): void {
    if (this.turn !== turn || turn.timedOutReason !== null) return;
    turn.timedOutReason = 'idle';
    this.clearTurnTimers(turn);
    this.cancelTurn();
    const graceMs = Math.max(0, this.timeouts.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS);
    turn.cancelTimer = setTimeout(() => {
      turn.cancelTimer = null;
      if (this.turn !== turn) return;
      this.turn = null;
      this.expireApprovals(turn.id);
      if (this.settleCompact(turn.id, false, null, 'timeout')) return;
      this.emit({
        type: 'turn.error',
        turnId: turn.id,
        code: 'provider',
        message: `${CLI_NAME}가 장시간 응답하지 않아 턴을 정리했습니다.`,
        retryable: true,
        gateRule: null,
      });
    }, graceMs);
  }

  /** ACP 이미지 블록 `{type:'image', mimeType, data}`(ACP 규격, agy 수신은 미실측). */
  private async imageBlock(filePath: string): Promise<Json> {
    if (typeof filePath !== 'string' || !this.isAbsolutePath(filePath)) throw new ProtocolDriverError('INVALID_INPUT', '이미지 경로는 절대 경로여야 합니다.');
    const extension = /\.[A-Za-z0-9]+$/.exec(filePath)?.[0]?.toLowerCase() ?? '';
    const mime = Object.hasOwn(IMAGE_MIME, extension) ? IMAGE_MIME[extension] : undefined;
    if (mime === undefined) throw new ProtocolDriverError('INVALID_INPUT', '지원하지 않는 이미지 형식입니다(png · jpg · gif · webp).');
    const read = this.deps.readFile ?? ((target: string): Promise<Uint8Array> => readFileFromDisk(target));
    let bytes: Uint8Array;
    try {
      bytes = await read(filePath);
    } catch {
      throw new ProtocolDriverError('INVALID_INPUT', '이미지 파일을 읽지 못했습니다.');
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new ProtocolDriverError('INVALID_INPUT', `이미지 크기가 허용 범위(1바이트~${MAX_IMAGE_BYTES / 1024 / 1024}MB) 밖입니다.`);
    }
    return { type: 'image', mimeType: mime, data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') };
  }

  /** `session/prompt` 응답이 턴의 끝이다(실측). */
  private finishTurn(turn: TurnState, value: unknown): void {
    if (this.turn !== turn) return;
    this.clearTurnTimers(turn);
    const result = rec(value) ?? {};
    const stopReason: TurnStopReason = turn.interruptRequested ? 'interrupted' : stopReasonOf(str(result['stopReason']));
    const tokens = readTokens(result['usage']) ?? turn.tokens;
    const usage: TurnUsage | null =
      tokens === null && turn.contextUsed === null && turn.contextSize === null
        ? null
        : { ...(tokens ?? NO_TOKENS), contextUsed: turn.contextUsed, contextSize: turn.contextSize };
    this.turn = null;
    this.expireApprovals(turn.id);
    if (this.settleCompact(turn.id, true, usage?.contextUsed ?? this.lastContextUsed)) return;
    this.emit({ type: 'turn.completed', turnId: turn.id, stopReason, usage });
  }

  private failTurn(turn: TurnState, error: unknown): void {
    if (this.turn !== turn) return;
    this.clearTurnTimers(turn);
    if (this.settleCompact(turn.id, false, null, providerText(errorText(error)))) {
      this.turn = null;
      this.expireApprovals(turn.id);
      return;
    }
    // 연결이 끊긴 경우는 종료 처리가 턴을 닫는다.
    if (error instanceof JsonRpcError && error.kind === 'closed') return;
    const found = classifyRpcError(error);
    this.turn = null;
    this.expireApprovals(turn.id);
    if (turn.interruptRequested && found.code === 'unknown') {
      this.emit({ type: 'turn.completed', turnId: turn.id, stopReason: 'interrupted', usage: null });
      return;
    }
    this.emit({
      type: 'turn.error',
      turnId: turn.id,
      code: found.code,
      message: providerText(errorText(error)),
      retryable: found.retryable,
      gateRule: found.gateRule,
    });
  }

  // ── 중단 · 승인 ─────────────────────────────────────────────────────

  /**
   * `session/cancel` 알림을 먼저 보내고, 열린 승인 요청마다 `cancelled`로 답한다(실측 순서: 답한 뒤 23ms 만에 `stopReason: "cancelled"`).
   */
  async interrupt(): Promise<void> {
    this.cancelTurn();
  }

  private cancelTurn(): void {
    const turn = this.turn;
    const client = this.client;
    if (this.phase !== 'ready' || turn === null || !client || this.providerSessionId === null) return;
    turn.interruptRequested = true;
    if (!client.notify('session/cancel', { sessionId: this.providerSessionId })) this.log('warn', 'session/cancel을 보내지 못함', {});
    for (const [approvalId, approval] of [...this.approvals]) {
      this.answerApproval(approvalId, approval, 'cancel');
    }
  }

  async decideApproval(approvalId: string, decision: ApprovalDecision, origin: ApprovalOrigin): Promise<boolean> {
    // 형 검사를 우회한 호출(체이닝 엔진 등)도 여기서 막는다(G-03). 'proactive-policy'는 proactive·full-access(자리비움 강등)의 allow-once만 허용.
    if (!approvalOriginAllowed(origin, this.permissionMode, decision)) {
      this.log('warn', '사용자 클릭이 아닌 승인 결정을 거부함', {});
      return false;
    }
    const approval = this.approvals.get(approvalId);
    if (!approval) return false;
    if (decision === 'cancel') {
      this.cancelTurn();
      return !this.approvals.has(approvalId);
    }
    // v1.0.0은 'allow-session'을 선택지로 내지 않는다(C-07 `ApprovalRequestedEvent` 주석).
    if (decision === 'allow-once') {
      if (approval.allowOptionId === null) return false;
      return this.answerApproval(approvalId, approval, 'allow-once');
    }
    if (decision === 'deny') return this.answerApproval(approvalId, approval, 'deny');
    return false;
  }

  /** 승인 요청에 답하고 카드를 닫는다. 보내지 못했으면 false(이때는 종료 처리에서 'expired'로 닫힌다). */
  private answerApproval(approvalId: string, approval: OpenApproval, decision: 'allow-once' | 'deny' | 'cancel'): boolean {
    const client = this.client;
    if (!client) return false;
    let outcome: Json;
    if (decision === 'allow-once' && approval.allowOptionId !== null) outcome = { outcome: 'selected', optionId: approval.allowOptionId };
    else if (decision === 'deny' && approval.rejectOptionId !== null) outcome = { outcome: 'selected', optionId: approval.rejectOptionId };
    else outcome = { outcome: 'cancelled' };
    if (!client.respond(approval.rpcId, { outcome })) return false;
    this.approvals.delete(approvalId);
    if (decision !== 'allow-once' && approval.toolCallId !== null) this.declinedTools.add(approval.toolCallId);
    this.emit({ type: 'approval.resolved', turnId: approval.turnId, approvalId, outcome: decision });
    if (this.approvals.size === 0 && this.turn !== null && decision !== 'cancel') {
      this.refreshTurnIdleTimer(this.turn);
    }
    return true;
  }

  private expireApprovals(turnId?: string): void {
    for (const [approvalId, approval] of [...this.approvals]) {
      if (turnId !== undefined && approval.turnId !== turnId) continue;
      this.approvals.delete(approvalId);
      this.emit({ type: 'approval.resolved', turnId: approval.turnId, approvalId, outcome: 'expired' });
    }
  }

  // ── 모델 · 권한 모드 ────────────────────────────────────────────────

  async setModel(selection: ModelSelection, approval: ModelChangeApproval): Promise<boolean> {
    const target = this.checkedSelection(selection);
    if (this.phase !== 'ready' || this.closeReason !== null) return false;

    // G-19: 초고비용 승격은 사용자 클릭 승인 없이는 보내지 않는다. 지금 선택을 모르면 대상이 초고비용인지로 본다.
    const rule = HIGH_COST_RULES.agy;
    const efforts = SUPPORTED_EFFORTS.agy;
    const upgrade =
      this.model === null ? isHighCostSelection(target, rule, efforts) : isHighCostUpgrade({ model: this.model, effort: this.effort }, target, rule, efforts);
    if (upgrade && approval !== 'user-click') {
      throw new ProtocolDriverError('HIGH_COST_APPROVAL_REQUIRED', '초고비용 모델·추론 수준으로 바꾸려면 사용자의 승인이 필요합니다.', 'G-19');
    }
    if (this.turn !== null || this.sending) throw new ProtocolDriverError('BUSY', '응답이 진행 중일 때는 모델을 바꿀 수 없습니다.');

    const client = this.client;
    const sessionId = this.providerSessionId;
    if (sessionId === null) {
      // 대화를 만들기 전이다. 기억해 두었다가 `session/new` 직후 적용한다.
      this.pendingSelection = target;
      this.model = target.model;
      this.effort = target.effort;
      this.emitBound();
      return true;
    }
    if (!client) return false;
    // 응답을 기다리는 동안 새 입력이 먼저 나가지 않게 막는다(리뷰 LOW-3).
    this.sending = true;
    try {
      await client.request('session/set_model', { sessionId, modelId: agyModelId(target) }, this.timeouts.requestMs);
    } catch (error) {
      this.log('warn', 'session/set_model 실패', { reason: error instanceof JsonRpcError ? error.kind : 'unknown' });
      return false;
    } finally {
      this.sending = false;
    }
    this.model = target.model;
    this.effort = target.effort;
    this.emitBound();
    return true;
  }

  async setPermissionMode(mode: ChatPermissionMode): Promise<boolean> {
    if (this.phase !== 'ready' || this.closeReason !== null) return false;
    // 계약에 없는 값(`auto`·권한 우회 모드 등)은 보내지 않는다.
    if (!Object.hasOwn(WIRE_PERMISSION_MODE, mode)) return false;
    const wanted = WIRE_PERMISSION_MODE[mode];
    const sessionId = this.providerSessionId;
    if (sessionId === null) {
      if (mode !== this.permissionMode) {
        this.permissionMode = mode;
        this.emitBound();
      }
      this.maybeAskNotice();
      return true;
    }
    if (mode === this.permissionMode && this.wireMode === wanted) return true;
    const client = this.client;
    if (!client) return false;
    try {
      await client.request('session/set_mode', { sessionId, modeId: wanted }, this.timeouts.requestMs);
    } catch (error) {
      this.log('warn', 'session/set_mode 실패', { reason: error instanceof JsonRpcError ? error.kind : 'unknown' });
      return false;
    }
    this.wireMode = wanted;
    this.permissionMode = mode;
    this.emitBound();
    this.maybeAskNotice();
    return true;
  }

  async compactContext(instructions?: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    if (this.phase !== 'ready' || this.closeReason !== null) return { ok: false, error: 'not-started' };
    if (this.turn !== null || this.sending || this.approvals.size > 0 || this.compacting !== null) {
      return { ok: false, error: this.approvals.size > 0 ? 'awaiting-approval' : 'busy' };
    }
    const client = this.client;
    const sessionId = this.providerSessionId;
    if (!client || sessionId === null) return { ok: false, error: 'not-started' };
    const advertised = this.advertisedCommands.find((command) => command.name === 'compact')
      ?? this.advertisedCommands.find((command) => command.name === 'compress');
    const extra = typeof instructions === 'string' && instructions.trim() !== '' ? ` ${instructions.trim()}` : '';
    const text = `/${advertised?.name ?? 'compact'}${extra}`;
    this.sending = true;
    const turn = this.newTurn(this.newId(), 'user');
    this.turn = turn;
    const waiter = new Promise<{ readonly ok: boolean; readonly error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        if (this.compacting?.turnId === turn.id) {
          this.compacting = null;
          turn.timedOutReason = 'compact';
          this.clearTurnTimers(turn);
          this.cancelTurn();
          if (this.turn === turn) {
            this.turn = null;
            this.expireApprovals(turn.id);
          }
          resolve({ ok: false, error: 'timeout' });
        }
      }, this.timeouts.compactMs ?? DEFAULT_COMPACT_TIMEOUT_MS);
      this.compacting = { resolve, emitted: false, preTokens: this.lastContextUsed, timer, turnId: turn.id };
    });
    try {
      client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, 0).then(
        (result) => this.finishTurn(turn, result),
        (error: unknown) => this.failTurn(turn, error),
      );
      return await waiter;
    } finally {
      this.sending = false;
    }
  }

  private settleCompact(turnId: string, ok: boolean, postTokens: number | null, error?: string): boolean {
    const compacting = this.compacting;
    if (compacting === null || compacting.turnId !== turnId) return false;
    this.compacting = null;
    clearTimeout(compacting.timer);
    if (ok && !compacting.emitted) {
      compacting.emitted = true;
      this.emit({ type: 'context.compacted', trigger: 'manual', preTokens: compacting.preTokens, postTokens });
    }
    compacting.resolve(ok ? { ok: true } : { ok: false, ...(error === undefined ? {} : { error }) });
    return true;
  }

  // ── 종료 ────────────────────────────────────────────────────────────

  async close(reason: SessionExitReason): Promise<void> {
    if (this.phase === 'idle') return;
    if (this.closeReason === null && this.phase !== 'exited') this.closeReason = reason;
    await this.runner?.close();
  }

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    this.listeners = [...this.listeners, listener];
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }

  private handleExit(exit: ProcessExit): void {
    const previous = this.phase;
    this.phase = 'exited';
    this.reader?.end();
    this.expireApprovals();

    const how = exit.spawnError !== null ? `실행 오류 ${exit.spawnError}` : exit.signal !== null ? `신호 ${exit.signal}` : `종료 코드 ${exit.code ?? '없음'}`;
    const stderr = this.stderrSummary();
    if (previous === 'starting') {
      this.emitHandshakeError(`${CLI_NAME}가 시작 도중 끝났습니다(${how}).${stderr === '' ? '' : ` ${stderr}`}`);
    }
    const turn = this.turn;
    if (turn !== null) {
      this.clearTurnTimers(turn);
      this.turn = null;
      this.settleCompact(turn.id, false, null, 'exited');
      if (this.closedOnPurpose) {
        this.emit({ type: 'turn.completed', turnId: turn.id, stopReason: 'interrupted', usage: null });
      } else {
        const found = classifyTurnError(this.stderrTail);
        this.emit({
          type: 'turn.error',
          turnId: turn.id,
          code: found.code,
          message: `${CLI_NAME}가 응답 도중 끝났습니다(${how}).${stderr === '' ? '' : ` ${stderr}`}`,
          retryable: found.retryable,
          gateRule: found.gateRule,
        });
      }
    }
    this.declinedTools.clear();
    this.emit({ type: 'session.exited', reason: this.closeReason ?? 'crash', exitCode: exit.code, signal: exit.signal });
    // 대기 중인 요청(시작·대화 만들기·응답)을 모두 'closed'로 끝낸다. 위에서 턴을 이미 닫았으므로 중복 알림은 없다.
    this.client?.close('프로세스가 끝났습니다.');
  }

  private handleStderr(chunk: Uint8Array): void {
    const text = this.stderrDecoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_CHARS);
  }

  /** stderr의 마지막 줄을 이메일을 가려 요약한다. */
  private stderrSummary(): string {
    const last = this.stderrTail
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .at(-1);
    return last === undefined ? '' : providerText(last, STDERR_SUMMARY_CHARS);
  }

  // ── 받은 메시지 ─────────────────────────────────────────────────────

  private handleNotification(notification: JsonRpcNotification): void {
    if (notification.method !== 'session/update') {
      this.logUnknown('모르는 알림', notification.method);
      return;
    }
    const params = rec(notification.params);
    const update = rec(params?.['update']);
    if (!params || !update) return;
    // 다른 대화의 알림은 버린다.
    if (this.providerSessionId === null || str(params['sessionId']) !== this.providerSessionId) return;
    if (this.loading) {
      if (this.historyRaw.length < MAX_HISTORY_UPDATES) this.historyRaw.push(update);
      return;
    }
    this.handleUpdate(update);
  }

  private handleUpdate(update: Json): void {
    const type = str(update['sessionUpdate']) ?? '';
    const turn = this.turn;
    if (turn !== null) this.refreshTurnIdleTimer(turn);
    switch (type) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const text = chunkText(update);
        if (turn === null || text === null || text === '') return;
        const messageId = `${turn.id}:${str(update['messageId']) ?? (type === 'agent_message_chunk' ? 'text' : 'thought')}`;
        if (type === 'agent_thought_chunk') {
          this.emit({ type: 'thinking.delta', turnId: turn.id, messageId, delta: text, summarized: false, estimatedTokens: null });
          return;
        }
        this.emit({ type: 'text.delta', turnId: turn.id, messageId, delta: text });
        this.scanMedia(turn, messageId, text);
        return;
      }
      case 'tool_call':
      case 'tool_call_update':
        if (turn !== null) this.trackTool(turn, update);
        return;
      case 'usage_update':
        this.handleUsage(turn, update);
        return;
      case 'current_mode_update': {
        const wire = str(update['currentModeId']);
        if (wire === null) return;
        // 앱 모드는 사용자만 바꾼다. 공급자가 바꾼 모드는 기록만 하고, 다음 입력 전에 앱 모드로 되돌린다(리뷰 MEDIUM-2).
        const changed = wire !== this.wireMode;
        this.wireMode = wire;
        if (changed && wire !== WIRE_PERMISSION_MODE[this.permissionMode] && this.phase === 'ready') {
          const label = appModeOf(wire) ?? (/^[\w-]{1,40}$/.test(wire) ? wire : '알 수 없음');
          this.emit({
            type: 'session.notice',
            level: 'warning',
            code: 'config-changed',
            text: `${CLI_NAME}가 권한 모드를 '${label}'(으)로 바꿨습니다. 앱 설정('${this.permissionMode}')은 그대로이며 다음 입력 전에 되돌립니다.`,
            gateRule: null,
          });
        }
        return;
      }
      case 'available_commands_update': {
        const commands = normalizeSlashCommands(update['availableCommands'] ?? update['commands']);
        this.advertisedCommands = commands;
        if (commands.length > 0) this.emit({ type: 'commands.updated', commands });
        return;
      }
      // 실시간 사용자 입력 되울림·제목·설정·계획은 화면 이벤트로 내지 않는다.
      case 'user_message_chunk':
      case 'session_info_update':
      case 'config_option_update':
      case 'plan':
        return;
      default:
        this.logUnknown('모르는 session/update', type);
    }
  }

  private handleUsage(turn: TurnState | null, update: Json): void {
    const used = num(update['used']);
    const size = num(update['size']);
    const tokens = readTokens(rec(rec(update['_meta'])?.['antigravity'])?.['turnUsage']);
    if (used !== null) this.lastContextUsed = used;
    if (size !== null) this.lastContextSize = size;
    if (turn !== null) {
      if (used !== null) turn.contextUsed = used;
      if (size !== null) turn.contextSize = size;
      if (tokens !== null) turn.tokens = tokens;
    }
    this.emit({ type: 'usage.updated', turnId: turn?.id ?? null, usage: { ...(tokens ?? NO_TOKENS), contextUsed: used, contextSize: size } });
  }

  /** 스트리밍 중 본문에서 NanoBanana 링크를 찾는다. 조각 경계에 걸친 링크를 위해 앞부분을 조금 겹쳐 본다. */
  private scanMedia(turn: TurnState, messageId: string, delta: string): void {
    const previous = turn.messageText.get(messageId) ?? '';
    const combined = previous + delta;
    const from = Math.max(0, previous.length - MEDIA_SCAN_OVERLAP_CHARS);
    this.emitMedia(turn, combined.slice(from));
    turn.messageText.set(messageId, combined.length > MEDIA_SCAN_BUFFER_CHARS ? combined.slice(-MEDIA_SCAN_OVERLAP_CHARS) : combined);
  }

  private emitMedia(context: StreamContext, text: string): void {
    const sessionId = this.providerSessionId;
    if (sessionId === null) return;
    const links = extractAgyMediaLinks(text, sessionId, this.cwd, { homeDir: this.homeDir, platform: this.platform });
    for (const link of links) {
      const key = this.platform === 'win32' ? link.path.toLowerCase() : link.path;
      if (context.mediaSeen.has(key)) continue;
      context.mediaSeen.add(key);
      context.emit({
        type: 'media.generated',
        turnId: context.turnId,
        mediaId: this.newId(),
        kind: 'image',
        path: link.path,
        mime: link.mime,
        toolCallId: context.lastImageToolId,
        origin: 'text-link',
      });
    }
  }

  /** `tool_call`·`tool_call_update`를 합쳐 시작·끝을 한 번씩만 낸다. 끝나지 않은 도구는 상태만 갱신한다. */
  private trackTool(context: StreamContext, update: Json): ToolState | null {
    const toolCallId = str(update['toolCallId']);
    if (toolCallId === null) return null;
    let state = context.tools.get(toolCallId);
    if (!state) {
      state = { toolCallId, merged: {}, started: false, completed: false };
      context.tools.set(toolCallId, state);
    }
    state.merged = { ...state.merged, ...update };
    const view = this.toolView(state.merged);
    if (!state.started) {
      state.started = true;
      if (view.kind === 'image') context.lastImageToolId = toolCallId;
      context.emit({
        type: 'tool.started',
        turnId: context.turnId,
        toolCallId,
        kind: view.kind,
        name: view.name,
        title: view.title,
        input: limitToolInput(view.command ?? stringifyForDisplay(view.args)),
        paths: view.paths,
        parentToolCallId: null,
        subagentLabel: view.subagentLabel,
      });
    }
    const status = str(state.merged['status']);
    if (!state.completed && (status === 'completed' || status === 'failed')) {
      state.completed = true;
      const rawOutput = state.merged['rawOutput'];
      const raw = rec(rawOutput);
      const text = contentText(state.merged['content']) || (str(raw?.['output']) ?? str(rawOutput) ?? '');
      const toolStatus: ToolStatus = status === 'completed' ? 'completed' : context.declined.has(toolCallId) ? 'declined' : 'failed';
      context.emit({
        type: 'tool.completed',
        turnId: context.turnId,
        toolCallId,
        status: toolStatus,
        output: limitToolOutput(text),
        exitCode: num(raw?.['exit_code']) ?? num(raw?.['exitCode']),
        changes: this.fileChanges(state.merged['content']),
      });
    }
    return state;
  }

  private toolView(merged: Json): ToolView {
    const name = str(merged['name']) ?? 'tool';
    const args = toolArgs(merged);
    const kind = toolKindOf(name, str(merged['kind']), args);
    const command = kind === 'execute' ? commandOf(args) : null;
    const paths: string[] = [];
    for (const location of list(merged['locations'])) {
      const value = str(rec(location)?.['path']);
      if (value !== null && paths.length < MAX_TOOL_PATHS) paths.push(this.localPath(value));
    }
    const label = kind === 'image' || kind === 'subagent' ? (str(args['Role']) ?? str(args['TypeName'])) : null;
    return {
      name,
      kind,
      title: oneLine(str(merged['title']) ?? command ?? name) || name,
      command,
      args,
      paths,
      subagentLabel: label === null ? null : truncateChars(label, TITLE_MAX_CHARS),
    };
  }

  /** 실측 경로 `/C:/work/x`를 `C:\work\x`로 바꾼다(Windows). 그 밖은 그대로. */
  private localPath(value: string): string {
    if (this.platform !== 'win32') return value;
    const trimmed = /^\/[A-Za-z]:[\\/]/.test(value) ? value.slice(1) : value;
    return /^[A-Za-z]:[\\/]/.test(trimmed) ? trimmed.replace(/\//g, '\\') : value;
  }

  private fileChanges(content: unknown): FileChangeSummary[] {
    const changes: FileChangeSummary[] = [];
    for (const item of list(content)) {
      const entry = rec(item);
      if (entry?.['type'] !== 'diff' || changes.length >= MAX_FILE_CHANGES) continue;
      const rawPath = str(entry['path']);
      const newText = typeof entry['newText'] === 'string' ? entry['newText'] : null;
      if (rawPath === null || newText === null) continue;
      const oldText = typeof entry['oldText'] === 'string' ? entry['oldText'] : null;
      const filePath = this.localPath(rawPath);
      changes.push({ path: filePath, kind: oldText === null ? 'add' : 'update', diff: unifiedDiff(filePath, oldText, newText) });
    }
    return changes;
  }

  private handleRequest(request: JsonRpcInboundRequest): void {
    const client = this.client;
    if (!client) return;
    if (request.method !== 'session/request_permission') {
      // 파일 읽기·쓰기·터미널 능력은 알리지 않았다. 모르는 요청을 허용하지 않고 오류로 답한다.
      client.respondError(request.id, -32601, 'Method not found');
      this.logUnknown('모르는 요청에 오류로 응답함', request.method);
      return;
    }
    const params = rec(request.params);
    const turn = this.turn;
    // 중단을 요청한 턴의 늦게 온 승인 요청도 카드로 띄우지 않는다(리뷰 LOW-1).
    if (
      !params ||
      turn === null ||
      turn.interruptRequested ||
      this.loading ||
      this.providerSessionId === null ||
      str(params['sessionId']) !== this.providerSessionId
    ) {
      // 물어볼 턴이 없다. 사용자 대신 허용하지 않는다.
      client.respond(request.id, { outcome: { outcome: 'cancelled' } });
      this.log('warn', '턴 밖의 승인 요청을 취소로 답함', {});
      return;
    }
    const approvalId = typeof request.id === 'string' ? request.id : `#${request.id}`;
    if (this.approvals.has(approvalId)) return;

    const toolCall = rec(params['toolCall']) ?? {};
    const state = this.trackTool(turn, toolCall);
    const view = this.toolView(state?.merged ?? toolCall);
    let allowOptionId: string | null = null;
    let rejectOptionId: string | null = null;
    for (const item of list(params['options'])) {
      const option = rec(item);
      const optionId = str(option?.['optionId']);
      if (optionId === null) continue;
      // 'allow_always'·'reject_always'는 쓰지 않는다(C-07: v1.0.0은 'allow-session'을 내지 않는다).
      if (option?.['kind'] === 'allow_once' && allowOptionId === null) allowOptionId = optionId;
      if (option?.['kind'] === 'reject_once' && rejectOptionId === null) rejectOptionId = optionId;
    }
    const toolName = view.name === 'tool' ? view.title : view.name;
    if (headDelegationDenial(this.deps, toolName, view.args, view.kind, view.command) !== null) {
      if (state !== null) this.declinedTools.add(state.toolCallId);
      client.respond(request.id, { outcome: rejectOptionId === null
        ? { outcome: 'cancelled' }
        : { outcome: 'selected', optionId: rejectOptionId } });
      return;
    }
    const allowed: ApprovalDecision[] = [...(allowOptionId === null ? [] : (['allow-once'] as const)), 'deny', 'cancel'];
    const kind: ApprovalKind = view.kind === 'execute' ? 'command' : view.kind === 'edit' ? 'file-change' : 'tool';
    const detail = view.command ?? argsDetail(view.args);
    const changes = this.fileChanges(toolCall['content']);
    this.approvals.set(approvalId, { rpcId: request.id, turnId: turn.id, toolCallId: state?.toolCallId ?? null, allowOptionId, rejectOptionId });
    this.pauseTurnIdleTimer(turn);
    this.emit({
      type: 'approval.requested',
      turnId: turn.id,
      approvalId,
      toolCallId: state?.toolCallId ?? null,
      toolName: str(toolCall['name']) ?? (view.name === 'tool' ? null : view.name),
      kind,
      title: view.title,
      detail: limitApprovalDetail(detail),
      changes,
      allowed,
      // TASK-141(DEC-211): 파일 편집(`edit`)은 본문이 아니라 대상 경로(`locations`·`changes`)로만 판정한다 — 문서·주석에 적힌 명령 문구(설치·Git 변이 안내)를 실제 실행으로 오인해
      // `G-05`·`G-09`가 붙고 승인 카드가 강제로 열리는 데드락을 막는다. 경로 기준 `G-08`은 변경 경로까지 넣어 그대로 본다. 실행 명령·MCP 같은 도구 입력 본문 판정은 그대로다.
      gateRules: approvalGateRules(view.kind === 'edit'
        ? { kind: view.kind, command: view.command, paths: [...view.paths, ...changes.map((change) => change.path)], text: null }
        : { kind: view.kind, command: view.command, paths: view.paths, text: view.command === null ? detail : null }),
    });
  }

  private logUnknown(message: string, label: string): void {
    if (this.unknownMessages >= MAX_LOGGED_UNKNOWN) return;
    this.unknownMessages += 1;
    this.log('info', message, { kind: /^[\w/.-]{1,60}$/.test(label) ? label : 'unknown' });
  }

  private emit(input: ChatEventInput): void {
    this.bus?.emit(input);
  }

  private dispatch(event: NormalizedChatEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.log('error', '이벤트 청취자 예외', { error: providerText(errorText(error), 120) });
      }
    }
  }

  private log(level: DriverLogEntry['level'], message: string, detail: NonNullable<DriverLogEntry['detail']>): void {
    try {
      this.deps.log?.({ level, message, detail });
    } catch {
      // 로그 실패로 드라이버가 멈추지 않게 한다.
    }
  }
}

/** `{content:{type:'text', text}}` 꼴 조각의 글자. */
function chunkText(update: Json): string | null {
  const content = rec(update['content']);
  if (content?.['type'] !== 'text') return null;
  return typeof content['text'] === 'string' ? content['text'] : null;
}

/** 명령이 아닌 도구의 승인 상세: 인자를 `키: 값` 줄로. */
function argsDetail(args: Json): string {
  return Object.entries(args)
    .map(([key, value]) => `${key}: ${stringifyForDisplay(value)}`)
    .join('\n');
}

/** 정규화 이벤트를 화면 복원용 항목으로 접는다(과거 기록 전용). */
export function foldTranscript(events: readonly NormalizedChatEvent[]): ChatTranscriptItem[] {
  const items: ChatTranscriptItem[] = [];
  const messageIndex = new Map<string, number>();
  const toolIndex = new Map<string, number>();
  for (const event of events) {
    switch (event.type) {
      case 'user.message':
        items.push({ kind: 'user', id: `user-${event.seq}`, at: event.at, turnId: event.turnId, text: event.text, origin: event.origin });
        break;
      case 'text.delta':
      case 'thinking.delta': {
        const key = `${event.type}:${event.messageId}`;
        const index = messageIndex.get(key);
        const existing = index === undefined ? undefined : items[index];
        if (index !== undefined && existing?.kind === 'assistant') {
          items[index] = { ...existing, markdown: existing.markdown + event.delta };
        } else if (index !== undefined && existing?.kind === 'thinking') {
          items[index] = { ...existing, text: existing.text + event.delta };
        } else {
          messageIndex.set(key, items.length);
          items.push(
            event.type === 'text.delta'
              ? { kind: 'assistant', id: `assistant-${event.seq}`, at: event.at, turnId: event.turnId, markdown: event.delta }
              : { kind: 'thinking', id: `thinking-${event.seq}`, at: event.at, turnId: event.turnId, text: event.delta, summarized: event.summarized },
          );
        }
        break;
      }
      case 'tool.started':
        toolIndex.set(event.toolCallId, items.length);
        items.push({
          kind: 'tool',
          id: `tool-${event.seq}`,
          at: event.at,
          turnId: event.turnId,
          toolKind: event.kind,
          name: event.name,
          title: event.title,
          input: event.input,
          status: 'interrupted',
          output: '',
          exitCode: null,
          changes: [],
        });
        break;
      case 'tool.completed': {
        const index = toolIndex.get(event.toolCallId);
        const existing = index === undefined ? undefined : items[index];
        if (index !== undefined && existing?.kind === 'tool') {
          items[index] = { ...existing, status: event.status, output: event.output, exitCode: event.exitCode, changes: event.changes };
        }
        break;
      }
      case 'media.generated':
        items.push({ kind: 'media', id: `media-${event.seq}`, at: event.at, turnId: event.turnId, path: event.path, mime: event.mime });
        break;
      default:
        break;
    }
  }
  return items;
}

export function createAgyAcpDriver(deps: AgyAcpDriverDeps): AgyAcpDriver {
  return new AgyAcpDriver(deps);
}
