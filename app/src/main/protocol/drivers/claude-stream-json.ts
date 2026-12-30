/**
 * claude-stream-json 드라이버 — Claude Code CLI를 `--print --input-format stream-json --output-format stream-json`으로 띄워
 * C-07 `ProtocolSessionDriver`로 감싼다.
 *
 * 근거: 설계서 `docs/design/v1/PROTOCOL_SPIKE_AND_ARCHITECTURE.md` §3(claude 2.1.332 실측)과 C-07 v1.0.0.
 *
 * 지키는 규칙
 * - 승인은 사용자의 클릭으로만 답한다(G-03). `decideApproval`은 `origin`이 'user-click'이 아니면 아무것도 쓰지 않는다.
 *   모르는 제어 요청에는 허용하지 않고 오류로 답한다.
 * - 초고비용 모델·추론 수준으로의 승격은 'user-click' 승인 없이는 보내지 않는다(G-19).
 * - 지원 범위 밖 CLI는 띄우지 않는다(G-17).
 * - 공급자 응답에서는 필요한 필드만 골라 쓴다. `initialize` 응답의 `account`(이메일·조직)는 읽지 않는다.
 * - 스트림 처리기에서 예외를 밖으로 내보내지 않는다.
 */

import { publishAvailableModels, type ProviderModelListener } from '../../models/provider-probes';
import { createHash, randomUUID } from 'node:crypto';
import { publishDeepSeekTelemetry, type DeepSeekTelemetryEvent } from '../../deepseek/deadlock-telemetry';
import { statSync } from 'node:fs';
import { readFile as readFileFromDisk } from 'node:fs/promises';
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
  type TurnErrorCode,
  type TurnOrigin,
  type TurnStopReason,
  type TurnUsage,
  type UserInputPart,
} from '../../../../contracts/protocol-engine';
import { assertModelName, findForbiddenArg, isHighCostSelection, isHighCostUpgrade, normalizeEffort, parseVersion } from '../../adapters/common';
import { attachmentReferenceText, isPathInputPart, pathAttachmentMeta } from '../core/attachment-reference';
import { ProtocolDriverError, classifyTurnError, type DriverLogEntry, type DriverLogger } from '../core/errors';
import { ChatEventBus, type ChatEventInput } from '../core/event-bus';
import { approvalGateRules } from '../core/gate-patterns';
import { headDelegationDenial } from './head-delegation-guard';
import { createNdjsonJsonReader, encodeNdjsonLine, type NdjsonFramer } from '../core/ndjson-framer';
import { ProcessRunner, createLaunchEnv, type ProcessExit, type ProcessTreeKiller, type SpawnLike } from '../core/process-runner';
import { limitApprovalDetail, limitDiff, limitToolInput, limitToolOutput, redactEmails, stringifyForDisplay, truncateChars } from '../core/truncate';
import { checkCliVersion, versionGateEvent, versionGateMessage } from '../core/version-guard';
import type { LiveQuotaUpdate, LiveQuotaWindowUpdate } from '../quota-probe';

const ENGINE = 'claude-stream-json' as const;
const CLI_NAME = 'Claude Code';

/** `adapters/claude.ts`의 `supportedVersions`와 같은 범위. */
export const CLAUDE_SUPPORTED_VERSIONS = '>=2.1.0 <3.0.0';

/** 거부 응답의 `message`. 그대로 도구 결과 본문이 되어 모델에 전달된다(실측). */
export const CLAUDE_DENY_MESSAGE = 'The user denied this tool call. Do not retry it; ask the user how to proceed.';
export const CLAUDE_CANCEL_MESSAGE = 'The user cancelled this request and stopped the turn. Do not retry it.';
const NO_TURN_DENY_MESSAGE = 'No user is available to review this tool call right now.';

export interface ClaudeDriverTimeouts {
  /** `initialize` 응답을 기다리는 시간(ms). */
  readonly handshakeMs: number;
  /** 그 밖의 제어 요청(`set_model`·`set_permission_mode`·`interrupt`) 응답을 기다리는 시간(ms). */
  readonly controlMs: number;
  /** stdin을 닫은 뒤 스스로 끝나기를 기다리는 시간(ms). */
  readonly closeGraceMs: number;
  /** 프로세스 트리를 끝낸 뒤 종료 이벤트를 기다리는 시간(ms). */
  readonly killWaitMs: number;
  /** `/compact` 문맥 요약 응답을 기다리는 시간(ms). 생략 시 `DEFAULT_COMPACT_TIMEOUT_MS`. */
  readonly compactMs?: number;
  /** 턴 무활동 중단 시간(ms). 양수를 명시한 경우에만 활성화한다. */
  readonly inactivityMs?: number;
  /** DeepSeek 도구 실행 중 무활동 중단 시간(ms). 생략 시 `inactivityMs`를 사용한다. */
  readonly toolInactivityMs?: number;
  /** DeepSeek 자동 중단 제어 응답 유예 시간(ms). 생략 시 `DEFAULT_BREAKER_KILL_GRACE_MS`(8초). */
  readonly breakerKillGraceMs?: number;
  /** DeepSeek 단일 턴 최대 실행 시간(ms). 양수를 명시한 경우에만 활성화한다. */
  readonly maxTurnMs?: number;
  /** DeepSeek 동일 도구 연속 호출 상한. 양수를 명시한 경우에만 활성화한다. */
  readonly maxConsecutiveDuplicateTools?: number;
  /** DeepSeek 비수정 도구 연속 호출 상한. 양수를 명시한 경우에만 활성화한다. */
  readonly maxConsecutiveReadOnlyTools?: number;
}

/** 75%+ 대형 문맥 요약은 API/CLI에서 20~90초가 걸린다. 제어 타임아웃(10초)과 분리한다. */
export const DEFAULT_COMPACT_TIMEOUT_MS = 120_000;
/** 명시적 설정에 사용할 수 있는 기존 DeepSeek 턴 무활동 기준(3분). */
export const DEFAULT_DEEPSEEK_INACTIVITY_MS = 3 * 60_000;
/** 명시적 설정에 사용할 수 있는 기존 DeepSeek 도구 무활동 기준(8분). */
export const DEFAULT_DEEPSEEK_TOOL_INACTIVITY_MS = 8 * 60_000;
/** 브레이커가 `interrupt` 제어 응답을 기다리는 기본 유예(부하 걸린 Windows 대비). */
export const DEFAULT_BREAKER_KILL_GRACE_MS = 8_000;
/** 명시적 설정에 사용할 수 있는 기존 DeepSeek 턴 시간 기준(15분). */
export const DEFAULT_DEEPSEEK_MAX_TURN_MS = 15 * 60_000;
/** 명시적 설정에 사용할 수 있는 기존 DeepSeek 동일 도구 상한. */
export const DEFAULT_DEEPSEEK_MAX_DUPLICATE_TOOLS = 4;
/** 명시적 설정에 사용할 수 있는 기존 DeepSeek 비수정 도구 상한. */
export const DEFAULT_DEEPSEEK_MAX_READ_ONLY_TOOLS = 24;
const DEEPSEEK_INACTIVITY_MESSAGE = 'DeepSeek이 3분 동안 활동하지 않아 턴을 취소했습니다.';
const DEEPSEEK_TOOL_INACTIVITY_MESSAGE = 'DeepSeek 도구 실행이 8분 동안 응답하지 않아 턴을 취소했습니다.';
const DEEPSEEK_STALL_BREAKER_MESSAGE = 'DeepSeek 반복 조사·데드락이 감지되어 턴을 안전하게 중단했습니다. 새 턴으로 재시도하거나 작업을 분할해 주세요.';

const DEFAULT_TIMEOUTS: ClaudeDriverTimeouts = { handshakeMs: 120_000, controlMs: 10_000, closeGraceMs: 3_000, killWaitMs: 2_000 };

export interface ClaudeStreamJsonDriverDeps {
  readonly onAvailableModels?: ProviderModelListener;
  readonly sessionRole?: 'Head' | 'Body';
  readonly hasBodyRoles?: boolean;
  readonly appendSystemPrompt?: string;
  /** `claude.exe` 절대 경로(C-01과 같은 PATH 탐색 결과). */
  readonly command: string;
  /** `claude --version` 출력 또는 버전 문자열. 알 수 없으면 null. 호출자가 캐시해도 된다. */
  readonly probeVersion: () => Promise<string | null>;
  /** 자식 환경의 바탕. 기본은 현재 프로세스 환경. `buildChildEnv` 규칙을 거친다. */
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly registryPathDirs?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly comSpec?: string;
  readonly spawn?: SpawnLike;
  readonly killTree?: ProcessTreeKiller;
  readonly now?: () => Date;
  /** UUID v4 생성기. 새 대화 ID와 턴 ID에 쓴다. */
  readonly newId?: () => string;
  readonly timeouts?: Partial<ClaudeDriverTimeouts>;
  readonly telemetry?: (event: DeepSeekTelemetryEvent) => void;
  readonly log?: DriverLogger;
  readonly onRateLimit?: (update: LiveQuotaUpdate) => void;
  /** 이미지 첨부를 읽는다. 기본은 디스크에서 읽기. */
  readonly readFile?: (filePath: string) => Promise<Uint8Array>;
  /**
   * TASK-138: 시작 직전에 비동기로 실행 환경을 준비한다(딥시크: 공급자 판별·격리 프로필·Deploy.com 브리지).
   * `env`는 자식 환경 위에 덮어쓰고 `unset`은 자식 환경에서 지운다. `dispose`는 프로세스 종료·시작 실패·`close()` 가운데 먼저 오는 때 한 번만 부른다(브리지 누수 방지).
   * 던지면 시작하지 않고(프로세스 0) 그 문장이 그대로 시작 오류가 된다.
   */
  readonly prepareLaunch?: (request: DriverStartRequest) => Promise<PreparedLaunch>;
  readonly isolateClientSettings?: boolean;
  readonly pluginDirs?: readonly string[];
  /**
   * TASK-185(DEC-264 · Q-147) · TASK-285(DEC-424 · DEC-457): Computer Use와 부서 MCP 설정.
   * - 생략: 기존 인자 그대로(`--chrome`/`--no-chrome` 모두 붙이지 않는다).
   * - `enabled: false`: `--no-chrome`을 붙여 브라우저·데스크톱 제어를 막는다(딥시크는 항상 이 값).
   * - `enabled: true`: `--chrome`을 붙인다.
   * - `prepareMcpConfig`는 `enabled`와 별개다. 비어 있지 않은 경로를 주면 `--mcp-config <경로>`를 붙이고,
   *   `null`/빈 문자열이면 붙이지 않는다. 경로가 안전하지 않거나 준비가 던지면 시작하지 않는다.
   */
  readonly computerUse?: {
    readonly enabled: boolean;
    readonly prepareMcpConfig?: (sessionId?: string) => Promise<string | null>;
  };
}

export interface PreparedLaunch {
  readonly env: Readonly<Record<string, string>>;
  /** 자식 환경에서 지울 이름(대소문자 무시: 윈도). */
  readonly unset?: readonly string[];
  /** 이 접두로 시작하는 이름도 모두 지운다(다른 공급자의 자격 증명·설정이 섞이지 않게). 대소문자 무시. */
  readonly unsetPrefixes?: readonly string[];
  /** 공급자에서 쓸 수 있는 모델로 바꾼 값. 있으면 `--model`·보고 모델에 선택한 값 대신 이것을 쓴다. */
  readonly model?: string;
  /**
   * TASK-139: 있으면 `--append-system-prompt <값>`으로 시스템 지시 뒤에 붙인다(딥시크가 프로젝트의 `CLAUDE.md` 자동 로드로 자신을 Claude로 오인하지 않게 하는 정체성 안내).
   * 앱이 만든 고정 문장만 받는다(사용자·웹 입력 금지). 공백으로 시작하지 않고 `-`로 시작하지 않아야 하며 줄바꿈을 넣지 않는다.
   */
  readonly appendSystemPrompt?: string;
  readonly dispose: () => Promise<void>;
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 스트림 `input_json_delta`에서 중복 연결된 JSON(`{"a":1}{"a": 1}`)을 안전하게 파싱한다(DEC-569).
 * 1) 일반 `JSON.parse` 먼저 시도, 2) 실패 시 문자열·이스케이프를 인식하는 중괄호 균형 스캔으로 첫 완전 JSON 객체만 추출해 재시도한다.
 */
export function parseToolInputJson(raw: string): Json | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  try {
    return rec(JSON.parse(trimmed));
  } catch {
    // 이중 연결 JSON 등 복구 스캔으로 진행
  }
  const start = trimmed.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  try {
    return rec(JSON.parse(trimmed.slice(start, end + 1)));
  } catch {
    return null;
  }
}

/** 동일 도구 반복 판정용 안정 직렬화(객체 키 정렬). */
function canonicalToolInput(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalToolInput(item)).join(',')}]`;
  const entries = Object.entries(value as Json).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalToolInput(v)}`).join(',')}}`;
}

const TITLE_MAX_CHARS = 200;
const ERROR_MESSAGE_MAX_CHARS = 500;
const STDERR_TAIL_CHARS = 2_000;
const STDERR_SUMMARY_CHARS = 300;
const PROVIDER_TEXT_SCAN_CHARS = 64_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_LOGGED_UNKNOWN = 20;

/** 첫 줄만 남겨 카드 제목으로 쓴다. */
function oneLine(text: string): string {
  const first = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  return truncateChars(first.trim(), TITLE_MAX_CHARS);
}

/** 공급자 원문을 이벤트에 넣기 전에 이메일을 가리고 줄인다. 아주 긴 본문은 앞부분만 본다. */
function providerText(text: string, maxChars = ERROR_MESSAGE_MAX_CHARS): string {
  const head = text.length > PROVIDER_TEXT_SCAN_CHARS ? text.slice(0, PROVIDER_TEXT_SCAN_CHARS) : text;
  return truncateChars(redactEmails(head).trim(), maxChars);
}

/** CLI의 에포크 초·밀리초 또는 시간대가 명시된 ISO 시각을 정규화한다. */
function quotaReset(value: unknown): string | null {
  const epoch = num(value);
  const iso = str(value);
  const date = epoch !== null && epoch > 0 ? new Date(epoch < 1e12 ? epoch * 1000 : epoch)
    : iso !== null && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(iso) ? new Date(iso)
    : null;
  if (date === null) return null;
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function quotaRemaining(value: unknown): number | undefined {
  const utilization = num(value);
  if (utilization === null || utilization < 0 || utilization > 100) return undefined;
  if (utilization <= 1) return 100 - utilization * 100;
  return Number.isInteger(utilization) ? 100 - utilization : undefined;
}

function parseRateLimitWindow(info: Json, name: 'five_hour' | 'seven_day'): LiveQuotaWindowUpdate | undefined {
  const windows = rec(info['unifiedWindows']);
  const entry = rec(windows?.[name]) ?? rec(info[name]);
  const direct = info['rateLimitType'] === name ? info : null;
  // `overageStatus` describes extra paid usage, independently of the base window.
  const rejected = direct?.['status'] === 'rejected' || entry?.['status'] === 'rejected';
  const remainingPct = rejected ? 0 : quotaRemaining(entry?.['utilization']) ?? quotaRemaining(direct?.['utilization']);
  const resetsAt = quotaReset(entry?.['resetsAt']) ?? quotaReset(direct?.['resetsAt']);
  if (remainingPct === undefined && resetsAt === null) return undefined;
  return {
    ...(remainingPct === undefined ? {} : { remainingPct }),
    ...(resetsAt === null ? {} : { resetsAt }),
  };
}

export type ClaudeOverageStatus = 'allowed' | 'allowed_warning' | 'rejected';

export type ClaudeRateLimitUpdate = LiveQuotaUpdate & {
  readonly isUsingOverage?: boolean;
  readonly overageStatus?: Exclude<ClaudeOverageStatus, 'rejected'>;
};

/** Claude MAX Extra Usage(OAuth overage)가 활성인가. 키가 아닌 구독 내장 추가 사용량. */
export function isClaudeOverageActive(info: Json | null | undefined): boolean {
  if (info == null) return false;
  if (info['isUsingOverage'] === true) return true;
  const status = info['overageStatus'];
  return status === 'allowed' || status === 'allowed_warning';
}

function parseClaudeOverageStatus(value: unknown): Exclude<ClaudeOverageStatus, 'rejected'> | undefined {
  return value === 'allowed' || value === 'allowed_warning' ? value : undefined;
}

/** 공식 CLI의 제한 창에서 수치·시각과 Extra Usage 활성 여부만 추출한다. */
export function parseClaudeRateLimitEvent(value: unknown): ClaudeRateLimitUpdate | null {
  const message = rec(value);
  if (message?.['type'] !== 'rate_limit_event') return null;
  const info = rec(message['rate_limit_info']);
  if (info === null) return null;
  const fiveHour = parseRateLimitWindow(info, 'five_hour');
  const weekly = parseRateLimitWindow(info, 'seven_day');
  if (fiveHour === undefined && weekly === undefined) return null;
  const usingOverage = info['isUsingOverage'] === true;
  const overageStatus = parseClaudeOverageStatus(info['overageStatus']);
  return {
    ...(fiveHour === undefined ? {} : { fiveHour }),
    ...(weekly === undefined ? {} : { weekly }),
    ...(usingOverage ? { isUsingOverage: true } : {}),
    ...(overageStatus === undefined ? {} : { overageStatus }),
  };
}

const IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** 앱 권한 모드 → `set_permission_mode` 값(설계서 §3-4). 'default'는 `system/init`이 보고한 값이며 요청으로는 미실측이다. */
const WIRE_PERMISSION_MODE: Readonly<Record<ChatPermissionMode, string>> = {
  ask: 'default',
  'accept-edits': 'acceptEdits',
  // DEC-64 H1: 능동적 처리는 공급자 편집 자동 허용을 켜지 않는다. 모든 편집·명령이 `can_use_tool`로 와서 앱 정책(`evaluateProactiveApproval`)·감사 기록을 거친다.
  proactive: 'default',
  plan: 'plan',
  // DEC-478 보정: Claude CLI는 `--allow-dangerously-skip-permissions` 없이 `bypassPermissions` 전환을 거절한다.
  // 'default'를 유지해 모든 도구 호출이 `can_use_tool`을 거치게 하고, 앱의 `full-access-guard`(E-STOP · 사용자 클릭 경계 · audit 기록)에서 즉시 자동 허용한다.
  'full-access': 'default',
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

// ── 사용량 ────────────────────────────────────────────────────────────

interface RawUsage {
  readonly input: number | null;
  readonly cacheCreate: number | null;
  readonly cacheRead: number | null;
  readonly output: number | null;
  readonly thinking: number | null;
}

const EMPTY_USAGE: RawUsage = { input: null, cacheCreate: null, cacheRead: null, output: null, thinking: null };

function readUsage(value: unknown): RawUsage | null {
  const usage = rec(value);
  if (!usage) return null;
  return {
    input: num(usage['input_tokens']),
    cacheCreate: num(usage['cache_creation_input_tokens']),
    cacheRead: num(usage['cache_read_input_tokens']),
    output: num(usage['output_tokens']),
    thinking: num(rec(usage['output_tokens_details'])?.['thinking_tokens']),
  };
}

function addNullable(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

/** 뒤에 온 값이 있는 필드만 덮어쓴다(`message_delta.usage`는 일부 필드만 올 수 있다). */
function mergeUsage(base: RawUsage | null, next: RawUsage): RawUsage {
  const from = base ?? EMPTY_USAGE;
  return {
    input: next.input ?? from.input,
    cacheCreate: next.cacheCreate ?? from.cacheCreate,
    cacheRead: next.cacheRead ?? from.cacheRead,
    output: next.output ?? from.output,
    thinking: next.thinking ?? from.thinking,
  };
}

function sumUsage(a: RawUsage, b: RawUsage | null): RawUsage {
  if (!b) return a;
  return {
    input: addNullable(a.input, b.input),
    cacheCreate: addNullable(a.cacheCreate, b.cacheCreate),
    cacheRead: addNullable(a.cacheRead, b.cacheRead),
    output: addNullable(a.output, b.output),
    thinking: addNullable(a.thinking, b.thinking),
  };
}

function hasNumbers(usage: RawUsage): boolean {
  return usage.input !== null || usage.cacheCreate !== null || usage.cacheRead !== null || usage.output !== null || usage.thinking !== null;
}

/** 한 API 호출이 문맥 창에서 쓴 입력 크기(새 입력 + 캐시 쓰기 + 캐시 읽기). */
function contextOf(usage: RawUsage): number | null {
  return addNullable(addNullable(usage.input, usage.cacheCreate), usage.cacheRead);
}

/** CLI가 문맥 창을 안 줄 때 Claude 기본값(DEC-431). */
export const CLAUDE_DEFAULT_CONTEXT_SIZE = 200_000;
/** CLI가 문맥 창을 안 줄 때 DeepSeek 기본값(DEC-431). */
export const DEEPSEEK_DEFAULT_CONTEXT_SIZE = 128_000;

function positiveNum(value: unknown): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

/** `contextWindow` / `context_window` 및 동등 별칭. */
function readContextWindow(value: unknown): number | null {
  const obj = rec(value);
  if (!obj) return null;
  return positiveNum(obj['contextWindow'])
    ?? positiveNum(obj['context_window'])
    ?? positiveNum(obj['modelContextWindow'])
    ?? positiveNum(obj['model_context_window'])
    ?? readContextWindow(obj['modelUsage'])
    ?? readContextWindow(obj['model_usage']);
}

function resolveContextUsed(usage: RawUsage, contextUsed: number | null): number | null {
  if (contextUsed !== null && contextUsed > 0) return contextUsed;
  const fromUsage = contextOf(usage);
  if (fromUsage !== null && fromUsage > 0) return fromUsage;
  return contextUsed;
}

/**
 * `TurnUsage`로 옮긴다. `inputTokens`는 캐시에서 읽지 않은 입력(새 입력 + 캐시 쓰기), `cachedInputTokens`는 캐시 읽기다.
 * 문맥 창은 CLI 보고값, 없으면 Claude 200_000 / DeepSeek 128_000.
 */
function toTurnUsage(usage: RawUsage, contextUsed: number | null, contextSize: number): TurnUsage {
  return {
    inputTokens: addNullable(usage.input, usage.cacheCreate),
    outputTokens: usage.output,
    cachedInputTokens: usage.cacheRead,
    thinkingTokens: usage.thinking,
    contextUsed: resolveContextUsed(usage, contextUsed),
    contextSize,
  };
}

// ── 도구 설명 ─────────────────────────────────────────────────────────

const TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  Bash: 'execute',
  PowerShell: 'execute',
  BashOutput: 'execute',
  KillShell: 'execute',
  Write: 'edit',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Read: 'read',
  NotebookRead: 'read',
  Grep: 'search',
  Glob: 'search',
  LS: 'search',
  WebFetch: 'fetch',
  WebSearch: 'fetch',
  Task: 'subagent',
  Agent: 'subagent',
  TodoWrite: 'plan',
  ExitPlanMode: 'plan',
  EnterPlanMode: 'plan',
};

interface ToolDescription {
  readonly kind: ToolKind;
  readonly title: string;
  readonly paths: readonly string[];
  readonly command: string | null;
  readonly subagentLabel: string | null;
}

function toolKind(name: string): ToolKind {
  if (name.startsWith('mcp__')) return 'mcp';
  return Object.hasOwn(TOOL_KINDS, name) ? (TOOL_KINDS[name] ?? 'other') : 'other';
}

function describeTool(name: string, rawInput: unknown): ToolDescription {
  const input = rec(rawInput) ?? {};
  const kind = toolKind(name);
  const fallback = name === '' ? '도구' : name;
  switch (kind) {
    case 'execute': {
      const command = str(input['command']);
      return { kind, title: oneLine(command ?? fallback), paths: [], command, subagentLabel: null };
    }
    case 'edit':
    case 'read': {
      const target = str(input['file_path']) ?? str(input['notebook_path']) ?? str(input['path']);
      return { kind, title: oneLine(target ?? fallback), paths: target ? [target] : [], command: null, subagentLabel: null };
    }
    case 'search': {
      const target = str(input['path']);
      return {
        kind,
        title: oneLine(str(input['pattern']) ?? str(input['query']) ?? fallback),
        paths: target ? [target] : [],
        command: null,
        subagentLabel: null,
      };
    }
    case 'fetch':
      return { kind, title: oneLine(str(input['url']) ?? str(input['query']) ?? fallback), paths: [], command: null, subagentLabel: null };
    case 'subagent': {
      const role = str(input['subagent_type']);
      const description = str(input['description']);
      return { kind, title: oneLine(description ?? role ?? fallback), paths: [], command: null, subagentLabel: role ?? description };
    }
    default:
      return { kind, title: oneLine(fallback), paths: [], command: null, subagentLabel: null };
  }
}

/** 승인 카드에 보일 입력 본문. 명령은 원문 그대로, 그 밖은 `키: 값` 줄로 편다. */
function approvalDetail(description: ToolDescription, input: Json): string {
  if (description.command !== null) return description.command;
  return Object.entries(input)
    .map(([key, value]) => `${key}: ${stringifyForDisplay(value)}`)
    .join('\n');
}

function approvalKind(kind: ToolKind): ApprovalKind {
  if (kind === 'execute') return 'command';
  if (kind === 'edit') return 'file-change';
  return 'tool';
}

/** 도구 결과 본문. 문자열이면 그대로, 블록 배열이면 글 블록만 잇는다. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item: unknown) => str(rec(item)?.['text']))
      .filter((text): text is string => text !== null)
      .join('\n');
  }
  return stringifyForDisplay(content);
}

/** `structuredPatch`(hunk 배열)를 통합 diff 본문으로 옮긴다. 비었거나 모양이 다르면 null. */
function patchToDiff(patch: unknown): string | null {
  if (!Array.isArray(patch) || patch.length === 0) return null;
  const out: string[] = [];
  for (const item of patch as unknown[]) {
    const hunk = rec(item);
    const lines: unknown = hunk?.['lines'];
    if (!hunk || !Array.isArray(lines)) return null;
    const oldStart = num(hunk['oldStart']);
    const oldLines = num(hunk['oldLines']);
    const newStart = num(hunk['newStart']);
    const newLines = num(hunk['newLines']);
    if (oldStart === null || oldLines === null || newStart === null || newLines === null) return null;
    out.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`);
    for (const line of lines as unknown[]) if (typeof line === 'string') out.push(line);
  }
  return limitDiff(out.join('\n'));
}

/** `tool_use_result`에서 파일 변경 1건을 읽는다(`Write` 실측. 수정 도구의 모양은 미실측이라 맞을 때만 쓴다). */
function fileChanges(toolUseResult: unknown): FileChangeSummary[] {
  const result = rec(toolUseResult);
  const filePath = str(result?.['filePath']);
  if (!result || filePath === null) return [];
  return [{ path: filePath, kind: result['type'] === 'create' ? 'add' : 'update', diff: patchToDiff(result['structuredPatch']) }];
}

function stopReasonOf(wire: string | null): TurnStopReason {
  if (wire === 'end_turn' || wire === 'max_tokens' || wire === 'refusal') return wire;
  return 'other';
}

// ── 내부 상태 ─────────────────────────────────────────────────────────

/** idle: 시작 전 · starting: 핸드셰이크 중 · ready: 입력 가능 · failed: 시작 실패(프로세스 없음 또는 정리 중) · exited: 프로세스 종료 */
type Phase = 'idle' | 'starting' | 'ready' | 'failed' | 'exited';

interface ToolBlock {
  readonly toolUseId: string;
  readonly name: string;
  readonly parent: string | null;
  /** `tool.started` 전에 온 입력 조각. */
  pieces: string[];
}

interface TurnState {
  readonly id: string;
  readonly origin: TurnOrigin;
  interruptRequested: boolean;
  readonly startedTools: Set<string>;
  /** 시작됐고 아직 `tool_result`가 오지 않은 도구 ID. */
  readonly activeToolIds: Set<string>;
  /** 열려 있는 tool_use 블록. 키는 `<체인>:<index>`. */
  readonly toolBlocks: Map<string, ToolBlock>;
  /** 체인별 현재 API 메시지 ID. */
  readonly messageIds: Map<string, string>;
  /** 글 조각이 스트림으로 온 API 메시지 ID. */
  readonly streamedText: Set<string>;
  streamedTextWithoutId: boolean;
  /** 끝난 API 호출들의 합(주 대화만). */
  usageDone: RawUsage;
  /** 진행 중인 API 호출. */
  usageCurrent: RawUsage | null;
  contextUsed: number | null;
  thinkingMessageId: string | null;
  lastThinkingEstimate: number | null;
  lastToolSignature: string | null;
  consecutiveDuplicateTools: number;
  consecutiveReadOnlyTools: number;
  activeTurnElapsedMs: number;
  activeTurnStartedAt: number | null;
}

interface OpenApproval {
  readonly turnId: string;
  readonly toolUseId: string | null;
  readonly input: Json;
}

type ControlFailure = 'closed' | 'timeout' | 'remote';

class ControlError extends Error {
  readonly kind: ControlFailure;

  constructor(kind: ControlFailure, message: string) {
    super(message);
    this.name = 'ControlError';
    this.kind = kind;
  }
}

interface PendingControl {
  resolve(value: Json): void;
  reject(error: ControlError): void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const MAIN_CHAIN = 'main';

function newTurn(id: string, origin: TurnOrigin): TurnState {
  return {
    id,
    origin,
    interruptRequested: false,
    startedTools: new Set(),
    activeToolIds: new Set(),
    toolBlocks: new Map(),
    messageIds: new Map(),
    streamedText: new Set(),
    streamedTextWithoutId: false,
    usageDone: EMPTY_USAGE,
    usageCurrent: null,
    contextUsed: null,
    thinkingMessageId: null,
    lastThinkingEstimate: null,
    lastToolSignature: null,
    consecutiveDuplicateTools: 0,
    consecutiveReadOnlyTools: 0,
    activeTurnElapsedMs: 0,
    activeTurnStartedAt: null,
  };
}

// ── 드라이버 ──────────────────────────────────────────────────────────

export class ClaudeStreamJsonDriver implements ProtocolSessionDriver {
  readonly cli = 'claude' as const;
  readonly engine = ENGINE;
  readonly capabilities = DRIVER_CAPABILITIES[ENGINE];
  readonly supportedVersions = CLAUDE_SUPPORTED_VERSIONS;

  private readonly deps: ClaudeStreamJsonDriverDeps;
  private readonly platform: NodeJS.Platform;
  private readonly timeouts: ClaudeDriverTimeouts;
  private readonly newId: () => string;

  private listeners: readonly ((event: NormalizedChatEvent) => void)[] = [];
  private bus: ChatEventBus | null = null;
  private runner: ProcessRunner | null = null;
  private reader: NdjsonFramer | null = null;
  private readonly stderrDecoder = new StringDecoder('utf8');
  private stderrTail = '';

  private phase: Phase = 'idle';
  /** 새 대화에 쓸 UUID. 한 드라이버는 한 대화만 맡으므로 한 번 만들어 계속 쓴다. */
  private newChatId: string | null = null;
  private providerSessionId: string | null = null;
  private cliVersion: string | null = null;
  private model: string | null = null;
  private effort: string | null = null;
  private permissionMode: ChatPermissionMode = 'ask';
  private resumed = false;

  private controlSeq = 0;
  private readonly pendingControls = new Map<string, PendingControl>();
  private turn: TurnState | null = null;
  private inactivityTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTurnTimer: ReturnType<typeof setTimeout> | null = null;
  private sending = false;
  private readonly approvals = new Map<string, OpenApproval>();
  /** 이미 받은 승인 요청 ID. 같은 요청이 다시 와도 카드를 또 만들지 않는다. */
  private readonly seenApprovals = new Set<string>();
  /** 드라이버가 거부·취소로 답한 도구 호출 ID. `declined` 판정의 유일한 근거다. */
  private readonly declinedTools = new Set<string>();

  private closeReason: SessionExitReason | null = null;
  private breakerInterrupt: 'pending' | 'acknowledged' | null = null;
  private lastContextUsed: number | null = null;
  private compacting: {
    resolve: (result: { readonly ok: boolean; readonly error?: string }) => void;
    emitted: boolean;
    preTokens: number | null;
    timer: ReturnType<typeof setTimeout>;
    turnId: string;
  } | null = null;
  /** TASK-138: 시작 직전에 준비한 실행 환경과 정리 여부. */
  private prepared: PreparedLaunch | null = null;
  private preparedReleased = false;
  /** TASK-185: 시작 직전에 만든 데스크톱 MCP 설정 파일 경로(Computer Use를 켠 경우에만). */
  private mcpConfigPath: string | null = null;
  private handshakeMessage: string | null = null;
  private handshakeErrorEmitted = false;
  private lastRateLimitStatus: string | null = null;
  private permissionDeniedNoticed = false;
  private unknownMessages = 0;
  /** CLI가 보고한 문맥 창. 없으면 Claude/DeepSeek 기본값. */
  private reportedContextSize: number | null = null;

  constructor(deps: ClaudeStreamJsonDriverDeps) {
    this.deps = deps;
    this.platform = deps.platform ?? process.platform;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts };
    this.newId = deps.newId ?? (() => randomUUID());
  }

  // ── 실행 규격 ───────────────────────────────────────────────────────

  /**
   * 프로세스를 띄우지 않고 실행 규격만 만든다.
   * 새 대화 ID는 처음 불릴 때 한 번 만들어 드라이버에 기억한다. 그래야 감사용으로 미리 본 규격과 `start()`가 실제로 쓰는 규격이 같다.
   */
  launchSpec(request: DriverStartRequest): ProtocolLaunchSpec {
    if (typeof request.sessionId !== 'string' || request.sessionId.trim() === '') {
      throw new ProtocolDriverError('INVALID_INPUT', '세션 ID가 비어 있습니다.');
    }
    if (typeof request.cwd !== 'string' || !this.isAbsolutePath(request.cwd)) {
      throw new ProtocolDriverError('INVALID_INPUT', '작업 폴더는 절대 경로여야 합니다.');
    }
    // 계약에 없는 값(권한 우회 모드 등)으로는 시작하지 않는다.
    if (!Object.hasOwn(WIRE_PERMISSION_MODE, request.permissionMode)) {
      throw new ProtocolDriverError('INVALID_INPUT', '지원하지 않는 권한 모드입니다.');
    }

    // 고정 인자 뒤에 붙는 값만 검사한다. 고정 인자의 `--permission-prompt-tool stdio`는 계약이 정한 값이다.
    const variable: string[] = [];
    if (request.resume !== null) {
      if (!isProviderSessionId(request.resume)) throw new ProtocolDriverError('INVALID_INPUT', '이어받을 대화 ID가 UUID 형식이 아닙니다.');
      variable.push('--resume', request.resume);
    } else {
      variable.push('--session-id', this.chatId());
    }
    const chosen = this.effectiveSelection(request);
    if (chosen !== null) {
      const selection = this.checkedSelection(chosen);
      variable.push('--model', selection.model);
      if (selection.effort !== null) variable.push('--effort', selection.effort);
    }
    const forbidden = findForbiddenArg(variable);
    if (forbidden !== null) throw new ProtocolDriverError('INVALID_INPUT', `금지된 인자라 실행하지 않습니다: ${forbidden}`);
    const prompts = [this.prepared?.appendSystemPrompt, this.deps.appendSystemPrompt];
    // TASK-139: 앱이 만든 고정 정체성 문장만(검사 뒤에 붙인다). 형식이 어긋나면 붙이지 않고 시작을 막는다(인자 주입 방지).
    for (const appended of prompts) {
      if (appended === undefined) continue;
      if (appended === '' || appended.startsWith('-') || /[\r\n\0]/.test(appended)) throw new ProtocolDriverError('INVALID_INPUT', '시스템 지시 덧붙임 형식이 올바르지 않습니다.');
    }
    const appended = prompts.filter((prompt) => prompt !== undefined).join(' ');
    if (appended !== '') variable.push('--append-system-prompt', appended);
    if (this.deps.isolateClientSettings !== false) {
      variable.push('--strict-mcp-config', '--setting-sources', 'project,local');
    }
    let pluginCount = 0;
    for (const value of new Set(this.deps.pluginDirs)) {
      const pluginDir = this.checkedPluginDirPath(value);
      if (!statSync(pluginDir, { throwIfNoEntry: false })?.isDirectory()) continue;
      variable.push('--plugin-dir', pluginDir);
      if (++pluginCount === 32) break;
    }
    // TASK-185: Computer Use 인자는 앱이 만든 값만 검사 뒤에 붙인다(`--mcp-config`의 경로는 `checkedMcpConfigPath`가 이미 확인).
    // 주의: `--mcp-config`는 CLI에서 값을 여러 개 받는 옵션이라 반드시 인자 목록의 마지막에 둔다(뒤에 다른 인자를 추가하면 그 값으로 먹힌다).
    // 시작 전에 미리 본 규격(감사용)에는 설정 파일 경로가 아직 없어 `--mcp-config`가 빠진다 — 실제 실행 규격은 `start()`가 만든 것이다.
    const computerUse = this.deps.computerUse;
    if (computerUse !== undefined) {
      variable.push(computerUse.enabled ? '--chrome' : '--no-chrome');
      if (this.mcpConfigPath !== null) variable.push('--mcp-config', this.mcpConfigPath);
    }

    return {
      engine: ENGINE,
      command: this.deps.command,
      args: [...PROTOCOL_BASE_ARGS[ENGINE], ...variable],
      cwd: request.cwd,
      env: this.launchEnv(),
      stdio: 'pipe',
    };
  }

  /** 자식 환경: 기본 환경에서 `unset`·`unsetPrefixes`를 지우고 준비한 `env`를 덮어쓴다(TASK-138). 준비가 없으면 기존 그대로다. */
  private launchEnv(): Record<string, string> {
    const env = createLaunchEnv(this.deps.baseEnv ?? process.env, this.deps.registryPathDirs ?? [], this.platform);
    const prepared = this.prepared;
    if (prepared === null) return env;
    const fold = (value: string): string => (this.platform === 'win32' ? value.toLowerCase() : value);
    const names = new Set([...(prepared.unset ?? []), ...Object.keys(prepared.env)].map(fold));
    const prefixes = (prepared.unsetPrefixes ?? []).map(fold);
    for (const key of Object.keys(env)) {
      const folded = fold(key);
      if (names.has(folded) || prefixes.some((prefix) => folded.startsWith(prefix))) delete env[key];
    }
    return { ...env, ...prepared.env };
  }

  /** 준비한 환경이 공급자에서 쓸 수 있는 모델로 바꿨다면 선택한 모델 대신 그것을 쓴다(추론 수준은 그대로). */
  private effectiveSelection(request: DriverStartRequest): ModelSelection | null {
    const model = this.prepared?.model;
    if (request.selection === null || model === undefined) return request.selection;
    return { model, effort: request.selection.effort };
  }

  /** 준비한 실행 환경을 한 번만 정리한다(실패해도 던지지 않는다). */
  private async releasePrepared(): Promise<void> {
    const prepared = this.prepared;
    if (prepared === null || this.preparedReleased) return;
    this.preparedReleased = true;
    try { await prepared.dispose(); } catch (error) { this.log('warn', '실행 환경 정리 실패', { error: providerText(errorText(error), 120) }); }
  }

  /** `--mcp-config`로 넘길 경로: 절대 경로이고, 제어문자·줄바꿈이 없으며, `-`로 시작하지 않아야 한다(인자 주입 방지). */
  private checkedMcpConfigPath(value: string): string {
    if (typeof value !== 'string' || value.trim() === '' || /[\u0000-\u001f\u007f]/.test(value) || value.startsWith('-') || !this.isAbsolutePath(value)) {
      throw new Error('설정 파일 경로 형식이 올바르지 않습니다.');
    }
    return value;
  }

  private checkedPluginDirPath(value: string): string {
    if (typeof value !== 'string' || value.startsWith('-') || /[\u0000-\u001f\u007f-\u009f]/.test(value) || !this.isAbsolutePath(value)) {
      throw new ProtocolDriverError('INVALID_INPUT', '플러그인 디렉터리 경로 형식이 올바르지 않습니다.');
    }
    return value;
  }

  private isAbsolutePath(value: string): boolean {
    return this.platform === 'win32' ? path.win32.isAbsolute(value) : path.posix.isAbsolute(value);
  }

  private chatId(): string {
    if (this.newChatId === null) {
      const id = this.newId();
      if (!isProviderSessionId(id)) throw new ProtocolDriverError('INVALID_INPUT', '새 대화 ID가 UUID 형식이 아닙니다.');
      this.newChatId = id;
    }
    return this.newChatId;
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
    if (!SUPPORTED_EFFORTS.claude.includes(effort)) {
      throw new ProtocolDriverError('INVALID_INPUT', `지원하지 않는 추론 수준입니다: ${JSON.stringify(selection.effort)}`);
    }
    return { model: selection.model, effort };
  }

  // ── 시작 ────────────────────────────────────────────────────────────

  async start(request: DriverStartRequest): Promise<DriverStartResult> {
    try {
      return await this.startProcess(request);
    } catch (error) {
      await this.releasePrepared(); // 어떤 시작 실패든 준비한 실행 환경(브리지)을 남기지 않는다(이미 정리했으면 아무 일 없음)
      throw error;
    }
  }

  private async startProcess(request: DriverStartRequest): Promise<DriverStartResult> {
    if (this.phase !== 'idle') throw new ProtocolDriverError('ALREADY_STARTED', '이미 시작한 드라이버입니다. 세션마다 새 드라이버를 만드세요.');
    const computerUse = this.deps.computerUse;
    if (computerUse?.prepareMcpConfig !== undefined) {
      this.phase = 'starting'; // 설정 파일을 만드는 사이에 같은 드라이버로 다시 시작하지 못하게 한다
      try {
        const prepared = await computerUse.prepareMcpConfig(request.sessionId);
        if (computerUse.enabled === true) {
          // Computer Use 켠 채 빈/불안전 경로로 뜨지 않게 기존 검사 유지. null 은 부서 MCP 0개와 같이 미부착.
          if (prepared !== null) this.mcpConfigPath = this.checkedMcpConfigPath(prepared);
        } else if (typeof prepared === 'string' && prepared.trim() !== '') {
          this.mcpConfigPath = this.checkedMcpConfigPath(prepared);
        }
      } catch (error) {
        this.phase = 'failed';
        const label = computerUse.enabled === true
          ? '데스크톱 제어(Computer Use) 설정을 준비하지 못했습니다'
          : '부서 MCP 설정을 준비하지 못했습니다';
        throw new ProtocolDriverError('HANDSHAKE_FAILED', `${label}: ${providerText(errorText(error), 160)}`, 'G-17');
      }
      if (this.closeReason !== null) {
        this.phase = 'failed';
        throw new ProtocolDriverError('HANDSHAKE_FAILED', '시작 도중 닫혔습니다.', 'G-17');
      }
      this.phase = 'idle';
    }
    if (this.deps.prepareLaunch !== undefined) {
      this.phase = 'starting'; // 준비하는 사이에 같은 드라이버로 다시 시작하지 못하게 한다
      try {
        this.prepared = await this.deps.prepareLaunch(request);
      } catch (error) {
        this.phase = 'failed';
        throw new ProtocolDriverError('HANDSHAKE_FAILED', errorText(error), 'G-17');
      }
      if (this.closeReason !== null) { // 준비하는 사이에 닫혔다: 정리하고 띄우지 않는다
        this.phase = 'failed';
        await this.releasePrepared();
        throw new ProtocolDriverError('HANDSHAKE_FAILED', '시작 도중 닫혔습니다.', 'G-17');
      }
      this.phase = 'idle';
    }
    let spec: ProtocolLaunchSpec;
    try {
      spec = this.launchSpec(request);
    } catch (error) {
      await this.releasePrepared();
      throw error;
    }
    this.phase = 'starting';
    this.bus = new ChatEventBus({
      sessionId: request.sessionId,
      ...(this.deps.now ? { now: this.deps.now } : {}),
    });
    this.bus.on((event) => this.dispatch(event));

    // G-17: 지원 범위 밖이거나 버전을 모르면 띄우지 않는다.
    let versionOutput: string | null = null;
    try {
      versionOutput = await this.deps.probeVersion();
    } catch (error) {
      this.log('warn', 'CLI 버전 조회 실패', { error: providerText(errorText(error), 120) });
    }
    const check = checkCliVersion(versionOutput, CLAUDE_SUPPORTED_VERSIONS);
    if (!check.ok) {
      this.phase = 'failed';
      this.emit(versionGateEvent(check, CLI_NAME, CLAUDE_SUPPORTED_VERSIONS));
      await this.releasePrepared();
      throw new ProtocolDriverError('VERSION_UNSUPPORTED', versionGateMessage(check, CLI_NAME, CLAUDE_SUPPORTED_VERSIONS), 'G-17');
    }
    if (this.closeReason !== null) {
      // 버전을 확인하는 사이에 닫혔다. 프로세스를 띄우지 않는다.
      this.phase = 'failed';
      await this.releasePrepared();
      throw new ProtocolDriverError('HANDSHAKE_FAILED', '시작 도중 닫혔습니다.', 'G-17');
    }

    this.cliVersion = check.version;
    this.resumed = request.resume !== null;
    this.providerSessionId = request.resume ?? this.chatId();
    const chosen = this.effectiveSelection(request);
    const selection = chosen === null ? null : this.checkedSelection(chosen);
    this.model = selection?.model ?? null;
    this.effort = selection?.effort ?? null;
    this.permissionMode = 'ask';
    this.reportedContextSize = null;

    const reader = createNdjsonJsonReader({
      onMessage: (value) => this.handleMessage(value),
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
      // `.cmd` 래핑에서 안전하지 않은 인자로 판정된 경우다. 프로세스는 뜨지 않았다.
      this.runner = null;
      this.phase = 'failed';
      await this.releasePrepared();
      throw this.handshakeFailure(`${CLI_NAME}를 실행하지 못했습니다: ${providerText(errorText(error), 200)}`);
    }
    if (!runner.running) throw this.handshakeFailure(`${CLI_NAME}를 실행하지 못했습니다.`);

    let reported: string | null = null;
    let initCommands: unknown;
    try {
      const init = await this.control({ subtype: 'initialize', hooks: null }, this.timeouts.handshakeMs);
      publishAvailableModels(this.deps.onAvailableModels, init);
      // 필요한 값만 읽는다. `account`·이메일은 읽지 않는다. DEC-481: slash/commands만 정규화한다.
      const version = str(init['claude_code_version']);
      reported = version === null ? null : parseVersion(version);
      initCommands = init['slash_commands'] ?? init['commands'];
    } catch (error) {
      throw this.handshakeFailure(`${CLI_NAME} 초기 요청(initialize)에 실패했습니다: ${providerText(errorText(error), 200)}`);
    }
    if (reported !== null) {
      // 미리 조회한 버전이 캐시였거나 다른 실행 파일의 것일 수 있다. 실제로 뜬 프로세스가 보고한 버전으로 다시 확인한다(G-17).
      const recheck = checkCliVersion(reported, CLAUDE_SUPPORTED_VERSIONS);
      if (!recheck.ok) {
        throw this.handshakeFailure(versionGateMessage(recheck, CLI_NAME, CLAUDE_SUPPORTED_VERSIONS), 'VERSION_UNSUPPORTED');
      }
      this.cliVersion = reported;
    }

    if (request.permissionMode !== 'ask') {
      try {
        await this.control({ subtype: 'set_permission_mode', mode: WIRE_PERMISSION_MODE[request.permissionMode] }, this.timeouts.controlMs);
        this.permissionMode = request.permissionMode;
      } catch (error) {
        if (error instanceof ControlError && error.kind === 'closed') {
          throw this.handshakeFailure(`${CLI_NAME}가 시작 도중 끝났습니다.`);
        }
        this.emit({
          type: 'session.notice',
          level: 'warning',
          code: 'other',
          text: `권한 모드를 '${request.permissionMode}'로 바꾸지 못해 매번 확인하는 모드로 시작했습니다.`,
          gateRule: null,
        });
      }
    }
    if (this.phase !== 'starting' || this.closeReason !== null) throw this.handshakeFailure(`${CLI_NAME}가 시작 도중 끝났습니다.`);

    this.phase = 'ready';
    this.emitBound();
    this.emitSlashCommands(initCommands);
    return { providerSessionId: this.providerSessionId, resumed: this.resumed, model: this.model, effort: this.effort };
  }

  /** 핸드셰이크 실패를 한 번만 알리고(G-17), 떠 있는 프로세스를 정리한 뒤 던질 오류를 만든다. */
  private handshakeFailure(message: string, code: 'HANDSHAKE_FAILED' | 'VERSION_UNSUPPORTED' = 'HANDSHAKE_FAILED'): ProtocolDriverError {
    const text = this.handshakeMessage ?? message;
    this.emitHandshakeError(text);
    if (this.phase === 'starting') this.phase = 'failed';
    // 프로세스가 남아 있으면 닫는다. `session.exited`는 종료 처리에서 나간다.
    void this.runner?.close();
    void this.releasePrepared();
    return new ProtocolDriverError(code, text, 'G-17');
  }

  /** 호출자가 요청한 종료인가. 드라이버가 stdin 끊김을 보고 스스로 건 정리('crash')는 요청한 종료가 아니다. */
  private get closedOnPurpose(): boolean {
    return this.closeReason !== null && this.closeReason !== 'crash';
  }

  /**
   * stdin이 닫혔는데 프로세스가 살아 있으면 입력도 승인 응답도 보낼 수 없다.
   * 그대로 두면 턴이 끝나지 않으므로 프로세스를 정리하고 'crash'로 알린다.
   */
  private handleStdinFailure(): void {
    const runner = this.runner;
    if (!runner || !runner.running || runner.stdinWritable || this.closeReason !== null) return;
    void this.close('crash');
  }

  /** 사용자가 닫는 중이면 알리지 않는다(실패가 아니라 요청한 종료다). */
  private emitHandshakeError(message: string): void {
    if (this.handshakeErrorEmitted || this.closedOnPurpose) return;
    this.handshakeErrorEmitted = true;
    this.handshakeMessage = message;
    this.emit({ type: 'turn.error', turnId: null, code: 'protocol', message, retryable: false, gateRule: 'G-17' });
  }

  private emitBound(): void {
    this.emit({
      type: 'session.bound',
      cli: 'claude',
      engine: ENGINE,
      providerSessionId: this.providerSessionId,
      cliVersion: this.cliVersion,
      model: this.model,
      effort: this.effort,
      permissionMode: this.permissionMode,
      resumed: this.resumed,
    });
  }

  /** 이 엔진은 과거 대화를 다시 주지 않는다(`historySource: 'none'`). 화면 복원은 앱 캐시가 맡는다. */
  async loadHistory(): Promise<readonly NormalizedChatEvent[]> {
    return [];
  }

  // ── 입력 ────────────────────────────────────────────────────────────

  async sendTurn(parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> {
    if (this.phase === 'exited' || this.closeReason !== null) return { accepted: false, reason: 'exited' };
    if (this.phase !== 'ready') return { accepted: false, reason: 'not-started' };
    const usable = parts.filter((part) => part.type !== 'text' || part.text.trim() !== '');
    if (usable.length === 0) return { accepted: false, reason: 'empty-input' };
    if (this.approvals.size > 0) return { accepted: false, reason: 'awaiting-approval' };
    if (this.turn !== null || this.sending || this.breakerInterrupt === 'pending') return { accepted: false, reason: 'busy' };

    this.sending = true;
    try {
      const content: Json[] = [];
      const texts: string[] = [];
      const attachments: { kind: 'image'; path: string }[] = [];
      const pathAttachments: ChatPathAttachment[] = [];
      for (const part of usable) {
        if (part.type === 'text') {
          content.push({ type: 'text', text: part.text });
          texts.push(part.text);
        } else if (isPathInputPart(part)) {
          // TASK-135: 파일·폴더는 내용을 읽지 않고 원본 경로 참조 문구만 모델 입력에 더한다(화면용 `text`에는 넣지 않는다).
          content.push({ type: 'text', text: attachmentReferenceText(part) });
          pathAttachments.push(pathAttachmentMeta(part));
        } else {
          content.push(await this.imageBlock(part.path));
          attachments.push({ kind: 'image', path: part.path });
        }
      }
      // 이미지를 읽는 동안 상태가 바뀌었을 수 있다.
      if (this.phase !== 'ready' || this.closeReason !== null) return { accepted: false, reason: 'exited' };
      if (this.turn !== null) return { accepted: false, reason: 'busy' };

      const turnId = this.newId();
      // 실측한 입력 모양 그대로다(설계서 §3-2).
      if (!this.writeLine({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null })) {
        return { accepted: false, reason: 'exited' };
      }
      this.breakerInterrupt = null;
      this.turn = newTurn(turnId, origin);
      this.touchTurnActivity();
      this.resumeMaxTurnTimer();
      this.emit({ type: 'user.message', turnId, text: texts.join('\n'), origin, attachments, ...(pathAttachments.length > 0 ? { pathAttachments } : {}) });
      this.emit({ type: 'turn.started', turnId, origin });
      return { accepted: true, turnId };
    } finally {
      this.sending = false;
    }
  }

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
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    return { type: 'image', source: { type: 'base64', media_type: mime, data } };
  }

  // ── 중단 · 승인 ─────────────────────────────────────────────────────

  async interrupt(): Promise<void> {
    await this.requestInterrupt(this.timeouts.controlMs);
  }

  private async requestInterrupt(timeoutMs: number): Promise<boolean> {
    const turn = this.turn;
    if (this.phase !== 'ready' || turn === null) return false;
    turn.interruptRequested = true;
    // 열린 승인은 거부로 답해 닫는다. 답하지 않으면 CLI가 그 도구에서 멈춰 있다.
    for (const [approvalId, approval] of [...this.approvals]) {
      this.answerApproval(approvalId, approval, 'cancel');
    }
    try {
      await this.control({ subtype: 'interrupt' }, timeoutMs);
      return true;
    } catch (error) {
      this.log('warn', 'interrupt 요청에 응답이 없음', { reason: error instanceof ControlError ? error.kind : 'unknown' });
      return false;
    }
  }

  async decideApproval(approvalId: string, decision: ApprovalDecision, origin: ApprovalOrigin): Promise<boolean> {
    // 형 검사를 우회한 호출(체이닝 엔진 등)도 여기서 막는다(G-03). 'proactive-policy'는 proactive·full-access의 allow-once만 허용.
    if (!approvalOriginAllowed(origin, this.permissionMode, decision)) {
      this.log('warn', '사용자 클릭이 아닌 승인 결정을 거부함', {});
      return false;
    }
    const approval = this.approvals.get(approvalId);
    if (!approval) return false;
    // v1.0.0은 'allow-session'을 선택지로 내지 않는다(C-07 `ApprovalRequestedEvent` 주석).
    if (decision !== 'allow-once' && decision !== 'deny' && decision !== 'cancel') return false;
    if (!this.answerApproval(approvalId, approval, decision)) return false;
    // 중단 요청은 보내기만 하고 응답은 기다리지 않는다(사용자의 클릭이 응답 시간만큼 묶이지 않게). `interrupt()`는 거절하지 않는다.
    if (decision === 'cancel') void this.interrupt();
    return true;
  }

  /** 승인 요청에 답하고 카드를 닫는다. stdin에 쓰지 못했으면 false(이때는 종료 처리에서 'expired'로 닫힌다). */
  private answerApproval(approvalId: string, approval: OpenApproval, decision: 'allow-once' | 'deny' | 'cancel'): boolean {
    const response: Json =
      decision === 'allow-once'
        ? { behavior: 'allow', updatedInput: approval.input }
        : { behavior: 'deny', message: decision === 'cancel' ? CLAUDE_CANCEL_MESSAGE : CLAUDE_DENY_MESSAGE };
    if (!this.writeLine({ type: 'control_response', response: { subtype: 'success', request_id: approvalId, response } })) return false;
    this.approvals.delete(approvalId);
    if (decision !== 'allow-once' && approval.toolUseId !== null) this.declinedTools.add(approval.toolUseId);
    this.emit({ type: 'approval.resolved', turnId: approval.turnId, approvalId, outcome: decision });
    if (this.approvals.size === 0) {
      this.touchTurnActivity();
      this.resumeMaxTurnTimer();
    }
    return true;
  }

  private expireApprovals(): void {
    for (const [approvalId, approval] of [...this.approvals]) {
      this.approvals.delete(approvalId);
      this.emit({ type: 'approval.resolved', turnId: approval.turnId, approvalId, outcome: 'expired' });
    }
  }

  // ── 모델 · 권한 모드 ────────────────────────────────────────────────

  async setModel(selection: ModelSelection, approval: ModelChangeApproval): Promise<boolean> {
    const checked = this.checkedSelection(selection);
    if (this.phase !== 'ready' || this.closeReason !== null) return false;
    // 추론 수준을 비우면 지금 값을 유지한다.
    const target: ModelSelection = { model: checked.model, effort: checked.effort ?? this.effort };

    // G-19: 초고비용 승격은 사용자 클릭 승인 없이는 보내지 않는다. 지금 선택을 모르면 대상이 초고비용인지로 본다.
    const rule = HIGH_COST_RULES.claude;
    const efforts = SUPPORTED_EFFORTS.claude;
    const upgrade =
      this.model === null
        ? isHighCostSelection(target, rule, efforts)
        : isHighCostUpgrade({ model: this.model, effort: this.effort }, target, rule, efforts);
    if (upgrade && approval !== 'user-click') {
      throw new ProtocolDriverError('HIGH_COST_APPROVAL_REQUIRED', '초고비용 모델·추론 수준으로 바꾸려면 사용자의 승인이 필요합니다.', 'G-19');
    }
    if (this.turn !== null || this.sending) throw new ProtocolDriverError('BUSY', '응답이 진행 중일 때는 모델을 바꿀 수 없습니다.');

    // 추론 수준은 실행 인자(`--effort`)로만 정해진다. 바뀌면 호출자가 종료 후 이어받기로 다시 시작한다.
    if (target.effort !== this.effort) return false;
    if (target.model === this.model) return true;
    try {
      await this.control({ subtype: 'set_model', model: target.model }, this.timeouts.controlMs);
    } catch (error) {
      this.log('warn', 'set_model 실패', { reason: error instanceof ControlError ? error.kind : 'unknown' });
      return false;
    }
    this.model = target.model;
    this.emitBound();
    return true;
  }

  async setPermissionMode(mode: ChatPermissionMode): Promise<boolean> {
    if (this.phase !== 'ready' || this.closeReason !== null) return false;
    // 계약에 없는 값(권한 우회 모드 등)은 보내지 않는다.
    if (!Object.hasOwn(WIRE_PERMISSION_MODE, mode)) return false;
    if (mode === this.permissionMode) return true;
    const wireMode = WIRE_PERMISSION_MODE[mode];
    const sameWireMode = wireMode === WIRE_PERMISSION_MODE[this.permissionMode];
    try {
      await this.control({ subtype: 'set_permission_mode', mode: wireMode }, this.timeouts.controlMs);
    } catch (error) {
      const kind = error instanceof ControlError ? error.kind : 'unknown';
      // 이미 CLI가 같은 wireMode('default')이고 프로세스가 살아 있으면(턴 진행 중 타임아웃 등) 앱 권한 전환을 완료한다.
      if (!sameWireMode || kind === 'closed' || this.closeReason !== null) {
        this.log('warn', 'set_permission_mode 실패', { reason: kind });
        return false;
      }
      this.log('info', 'set_permission_mode 동일 wireMode 유지로 앱 권한 전환 완료', { reason: kind });
    }
    this.permissionMode = mode;
    this.emitBound();
    return true;
  }

  async compactContext(instructions?: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    if (this.phase !== 'ready' || this.closeReason !== null) return { ok: false, error: 'not-started' };
    if (this.turn !== null || this.sending || this.approvals.size > 0 || this.compacting !== null || this.breakerInterrupt === 'pending') {
      return { ok: false, error: this.approvals.size > 0 ? 'awaiting-approval' : 'busy' };
    }
    const extra = typeof instructions === 'string' && instructions.trim() !== '' ? ` ${instructions.trim()}` : '';
    const text = `/compact${extra}`;
    const turnId = this.newId();
    if (!this.writeLine({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null })) {
      return { ok: false, error: 'exited' };
    }
    this.breakerInterrupt = null;
    this.turn = newTurn(turnId, 'user');
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.settleCompact(turnId, false, null, 'timeout') || this.turn?.id !== turnId) return;
        // CLI는 아직 압축 중이다. 중단을 보내고(턴이 있어야 보낼 수 있다) 확인 전의 새 입력·뒤늦은 출력은 막는다. 응답이 없으면 세션을 닫는다.
        this.interruptForBreaker();
        this.turn = null;
      }, this.timeouts.compactMs ?? DEFAULT_COMPACT_TIMEOUT_MS);
      this.compacting = { resolve, emitted: false, preTokens: this.lastContextUsed, timer, turnId };
    });
  }

  private emitSlashCommands(raw: unknown): void {
    const commands = normalizeSlashCommands(raw);
    if (commands.length === 0) return;
    this.emit({ type: 'commands.updated', commands });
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
    // 먼저 온 사유를 지킨다.
    if (this.closeReason === null && this.phase !== 'exited') this.closeReason = reason;
    this.clearInactivityTimer();
    this.clearMaxTurnTimer();
    await this.runner?.close();
    await this.releasePrepared();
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
    this.clearInactivityTimer();
    this.clearMaxTurnTimer();
    void this.releasePrepared();
    this.reader?.end();
    this.expireApprovals();

    const how = exit.spawnError !== null ? `실행 오류 ${exit.spawnError}` : exit.signal !== null ? `신호 ${exit.signal}` : `종료 코드 ${exit.code ?? '없음'}`;
    const stderr = this.stderrSummary();
    if (previous === 'starting') {
      this.emitHandshakeError(`${CLI_NAME}가 시작 도중 끝났습니다(${how}).${stderr === '' ? '' : ` ${stderr}`}`);
    }
    // 대기 중인 문맥 압축은 시간 초과를 기다리지 않고 바로 끝낸다(압축은 턴 이벤트를 내지 않는다).
    const compactTurnId = this.compacting?.turnId;
    if (compactTurnId !== undefined) {
      this.settleCompact(compactTurnId, false, null, 'exited');
      if (this.turn?.id === compactTurnId) this.turn = null;
    }
    const turn = this.turn;
    if (turn !== null) {
      this.turn = null;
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
    this.seenApprovals.clear();
    this.emit({ type: 'session.exited', reason: this.closeReason ?? 'crash', exitCode: exit.code, signal: exit.signal });

    for (const [id, pending] of [...this.pendingControls]) {
      this.pendingControls.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new ControlError('closed', '프로세스가 끝났습니다.'));
    }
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

  // ── 제어 채널 ───────────────────────────────────────────────────────

  private writeLine(value: Json): boolean {
    return this.runner?.write(encodeNdjsonLine(value)) ?? false;
  }

  /** 제어 요청을 보내고 `control_response`를 기다린다. 요청 ID는 `req_<n>`이라 CLI가 만드는 UUID와 겹치지 않는다. */
  private control(request: Json, timeoutMs: number): Promise<Json> {
    return new Promise<Json>((resolve, reject) => {
      this.controlSeq += 1;
      const requestId = `req_${this.controlSeq}`;
      const timer = setTimeout(() => {
        this.pendingControls.delete(requestId);
        reject(new ControlError('timeout', `응답 시간 초과(${timeoutMs}ms)`));
      }, timeoutMs);
      this.pendingControls.set(requestId, { resolve, reject, timer });
      if (!this.writeLine({ type: 'control_request', request_id: requestId, request })) {
        this.pendingControls.delete(requestId);
        clearTimeout(timer);
        reject(new ControlError('closed', 'stdin에 쓸 수 없습니다.'));
      }
    });
  }

  private handleControlResponse(message: Json): void {
    const response = rec(message['response']);
    const requestId = str(response?.['request_id']);
    const pending = requestId === null ? undefined : this.pendingControls.get(requestId);
    // 앱이 보낸 승인 응답은 CLI가 그대로 한 번 되돌려 보낸다(실측). 기다리는 요청이 아니면 버린다.
    if (!response || requestId === null || !pending) return;
    this.pendingControls.delete(requestId);
    clearTimeout(pending.timer);
    if (response['subtype'] === 'success') pending.resolve(rec(response['response']) ?? {});
    else pending.reject(new ControlError('remote', providerText(str(response['error']) ?? '오류 응답', 200)));
  }

  private handleControlRequest(message: Json): void {
    const requestId = str(message['request_id']);
    const request = rec(message['request']);
    if (requestId === null || !request) return;
    const subtype = str(request['subtype']) ?? '';
    if (subtype !== 'can_use_tool') {
      // 모르는 요청을 허용으로 답하지 않는다(설계서 §3-3).
      const label = /^[\w-]{1,60}$/.test(subtype) ? subtype : 'unknown';
      this.writeLine({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: `Unsupported control request: ${label}` } });
      this.log('warn', '모르는 제어 요청에 오류로 응답함', { subtype: label });
      return;
    }
    if (this.approvals.has(requestId) || this.seenApprovals.has(requestId)) return;
    this.seenApprovals.add(requestId);

    const turn = this.runner?.stdinWritable ? this.receiveTurn() : null;
    if (turn === null || turn.interruptRequested) {
      const cancelled = turn?.interruptRequested || this.breakerInterrupt !== null;
      this.writeLine({
        type: 'control_response',
        response: {
          subtype: 'success', request_id: requestId,
          response: { behavior: 'deny', message: cancelled ? CLAUDE_CANCEL_MESSAGE : NO_TURN_DENY_MESSAGE },
        },
      });
      return;
    }

    const toolName = str(request['tool_name']);
    const toolUseId = str(request['tool_use_id']);
    const input = rec(request['input']) ?? {};
    const description = describeTool(toolName ?? '', input);
    const denial = headDelegationDenial(this.deps, toolName, input, description.kind, description.command);
    let denialMessage: string | undefined;
    if (denial === 'shell') {
      denialMessage = 'AI-Stro Head 세션에서는 셸(Bash/PowerShell)로 타 AI CLI를 직접 실행해 작업을 위임할 수 없습니다. 반드시 _ai_hub/<body_ai>/tasks/TASK-XXX.md 공식 지시서를 발행해 AI-Stro가 Body 세션에 자동 배정하도록 하세요.';
    } else if (denial === 'subagent') {
      denialMessage = 'AI-Stro Head 세션에서는 읽기 전용 포그라운드 탐색만 허용됩니다. 실무는 _ai_hub/<body_ai>/tasks/TASK-XXX.md 공식 지시서를 발행해 AI-Stro Body 세션에 분배하세요.';
    } else if (this.deps.sessionRole === 'Body' && (toolName === 'Agent' || toolName === 'Task') && input['run_in_background'] === true) {
      denialMessage = 'AI-Stro Body 세션에서는 백그라운드 하위 에이전트(run_in_background: true)를 실행할 수 없습니다. 필요한 하위 리뷰어는 반드시 run_in_background: false(포그라운드)로 실행하세요.';
    }
    if (denialMessage !== undefined) {
      this.writeLine({
        type: 'control_response',
        response: { subtype: 'success', request_id: requestId, response: { behavior: 'deny', message: denialMessage } },
      });
      return;
    }
    // 계약: 같은 도구의 `tool.started`가 승인 요청보다 먼저 온다. 못 받았으면 요청 내용으로 먼저 낸다.
    if (toolUseId !== null) {
      const streamed = [...turn.toolBlocks.values()].find(block => block.toolUseId === toolUseId);
      const parent = str(message['parent_tool_use_id']) ?? str(request['parent_tool_use_id']) ?? streamed?.parent ?? null;
      this.startTool(turn, toolUseId, toolName ?? '', input, parent);
      if (this.turn?.id !== turn.id) {
        this.writeLine({
          type: 'control_response',
          response: { subtype: 'success', request_id: requestId, response: { behavior: 'deny', message: CLAUDE_CANCEL_MESSAGE } },
        });
        return;
      }
    }

    this.approvals.set(requestId, { turnId: turn.id, toolUseId, input });
    this.clearInactivityTimer();
    this.pauseMaxTurnTimer();
    this.emit({
      type: 'approval.requested',
      turnId: turn.id,
      approvalId: requestId,
      toolCallId: toolUseId,
      toolName,
      kind: approvalKind(description.kind),
      title: oneLine(str(request['description']) ?? str(request['display_name']) ?? toolName ?? '도구 사용 승인'),
      detail: limitApprovalDetail(approvalDetail(description, input)),
      changes: [],
      allowed: ['allow-once', 'deny', 'cancel'],
      gateRules: approvalGateRules({
        kind: description.kind,
        command: description.command,
        paths: description.paths,
        // 파일 읽기·수정은 대상 경로로만 판정한다(본문에 명령 예시가 든 문서 수정까지 걸리지 않게).
        text: description.kind === 'execute' || description.kind === 'edit' || description.kind === 'read' ? null : stringifyForDisplay(input),
      }),
    });
  }

  /** CLI가 승인 요청을 거둔 경우(이름만 확인된 메시지). 열린 카드를 닫기만 한다. */
  private handleControlCancel(message: Json): void {
    const requestId = str(message['request_id']);
    const approval = requestId === null ? undefined : this.approvals.get(requestId);
    if (requestId === null || !approval) return;
    this.approvals.delete(requestId);
    this.emit({ type: 'approval.resolved', turnId: approval.turnId, approvalId: requestId, outcome: 'expired' });
    if (this.approvals.size === 0) {
      this.touchTurnActivity();
      this.resumeMaxTurnTimer();
    }
  }

  // ── stdout 메시지 ───────────────────────────────────────────────────

  private handleMessage(value: unknown): void {
    try {
      const message = rec(value);
      if (!message) {
        this.noteUnknown('non-object');
        return;
      }
      switch (message['type']) {
        case 'control_response':
          this.handleControlResponse(message);
          return;
        case 'control_request':
          this.handleControlRequest(message);
          return;
        case 'control_cancel_request':
          this.handleControlCancel(message);
          return;
        case 'stream_event':
          if (this.compacting !== null) return;
          this.touchTurnActivity();
          this.handleStreamEvent(message);
          return;
        case 'assistant':
          if (this.compacting !== null) return;
          this.touchTurnActivity();
          this.handleAssistant(message);
          return;
        case 'user':
          if (this.compacting !== null) return;
          this.touchTurnActivity();
          this.handleUser(message);
          return;
        case 'result':
          this.handleResult(message);
          return;
        case 'system':
          this.touchTurnActivity();
          this.handleSystem(message);
          return;
        case 'rate_limit_event':
          this.handleRateLimit(message);
          return;
        default:
          this.noteUnknown(str(message['type']) ?? 'no-type');
      }
    } catch (error) {
      // 한 메시지의 처리 실패가 스트림 전체를 멈추지 않게 한다.
      this.log('error', '메시지 처리 실패', { error: providerText(errorText(error), 120) });
    }
  }

  private noteUnknown(type: string): void {
    this.unknownMessages += 1;
    if (this.unknownMessages <= MAX_LOGGED_UNKNOWN) this.log('debug', '모르는 메시지를 버림', { type: truncateChars(type, 60) });
  }

  private noteContextWindow(value: unknown): void {
    const size = readContextWindow(value);
    if (size !== null) this.reportedContextSize = size;
  }

  private isDeepSeekSession(): boolean {
    return this.deps.prepareLaunch !== undefined || (this.model !== null && /deepseek/i.test(this.model));
  }

  private defaultContextSize(): number {
    return this.isDeepSeekSession() ? DEEPSEEK_DEFAULT_CONTEXT_SIZE : CLAUDE_DEFAULT_CONTEXT_SIZE;
  }

  private toTurnUsage(usage: RawUsage, contextUsed: number | null): TurnUsage {
    return toTurnUsage(usage, contextUsed, this.reportedContextSize ?? this.defaultContextSize());
  }

  private hasActiveTools(): boolean {
    return (this.turn?.activeToolIds.size ?? 0) > 0;
  }

  private effectiveInactivityMs(): number | undefined {
    const toolMs = this.hasActiveTools() && this.isDeepSeekSession() ? this.timeouts.toolInactivityMs : undefined;
    return this.optInLimit(toolMs ?? this.timeouts.inactivityMs);
  }

  private effectiveMaxTurnMs(): number | undefined {
    if (!this.isDeepSeekSession()) return undefined;
    return this.optInLimit(this.timeouts.maxTurnMs);
  }

  private effectiveMaxDuplicateTools(): number | undefined {
    if (!this.isDeepSeekSession()) return undefined;
    return this.optInLimit(this.timeouts.maxConsecutiveDuplicateTools);
  }

  private effectiveMaxReadOnlyTools(): number | undefined {
    if (!this.isDeepSeekSession()) return undefined;
    return this.optInLimit(this.timeouts.maxConsecutiveReadOnlyTools);
  }

  private optInLimit(value: number | undefined): number | undefined {
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
  }

  private clearInactivityTimer(): void {
    if (this.inactivityTimer !== null) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
  }

  private clearMaxTurnTimer(): void {
    if (this.maxTurnTimer !== null) {
      clearTimeout(this.maxTurnTimer);
      this.maxTurnTimer = null;
    }
  }

  private pauseMaxTurnTimer(): void {
    this.clearMaxTurnTimer();
    const turn = this.turn;
    if (turn !== null && turn.activeTurnStartedAt !== null) {
      turn.activeTurnElapsedMs += Math.max(0, Date.now() - turn.activeTurnStartedAt);
      turn.activeTurnStartedAt = null;
    }
  }

  private resumeMaxTurnTimer(): void {
    this.clearMaxTurnTimer();
    const limitMs = this.effectiveMaxTurnMs();
    const turn = this.turn;
    if (limitMs === undefined || turn === null || this.compacting !== null || this.phase !== 'ready' || this.closeReason !== null) return;
    if (this.approvals.size > 0) return;
    const remaining = limitMs - turn.activeTurnElapsedMs;
    const turnId = turn.id;
    if (remaining <= 0) {
      this.triggerStallBreaker(turnId, 'max-turn-ms');
      return;
    }
    turn.activeTurnStartedAt = Date.now();
    this.maxTurnTimer = setTimeout(() => {
      this.maxTurnTimer = null;
      if (this.turn?.id === turnId && this.approvals.size === 0) {
        this.triggerStallBreaker(turnId, 'max-turn-ms');
      }
    }, remaining);
  }

  private touchTurnActivity(): void {
    this.clearInactivityTimer();
    const limitMs = this.effectiveInactivityMs();
    const turn = this.turn;
    if (limitMs === undefined || turn === null || this.compacting !== null || this.phase !== 'ready' || this.closeReason !== null) return;
    if (this.approvals.size > 0) return;
    const turnId = turn.id;
    const duringTool = turn.activeToolIds.size > 0 && this.isDeepSeekSession()
      && (this.timeouts.toolInactivityMs !== undefined || this.timeouts.inactivityMs === undefined);
    this.inactivityTimer = setTimeout(() => {
      this.inactivityTimer = null;
      this.handleInactivityTimeout(turnId, duringTool);
    }, limitMs);
  }

  private handleInactivityTimeout(turnId: string, duringTool = false): void {
    if (this.turn?.id !== turnId || this.approvals.size > 0 || this.phase !== 'ready' || this.closeReason !== null) return;
    this.clearMaxTurnTimer();
    if (this.isDeepSeekSession()) this.interruptForBreaker();
    else void this.interrupt();
    this.turn = null;
    this.declinedTools.clear();
    this.seenApprovals.clear();
    const inactivityMessage = duringTool ? DEEPSEEK_TOOL_INACTIVITY_MESSAGE : DEEPSEEK_INACTIVITY_MESSAGE;
    const found = classifyTurnError(inactivityMessage);
    this.emit({
      type: 'turn.error',
      turnId,
      code: found.code,
      message: inactivityMessage,
      retryable: true,
      gateRule: found.gateRule,
    });
  }

  private triggerStallBreaker(turnId: string, reason: 'duplicate-tool' | 'read-only-loop' | 'max-turn-ms'): void {
    if (this.turn?.id !== turnId || this.phase !== 'ready' || this.closeReason !== null) return;
    this.clearInactivityTimer();
    this.clearMaxTurnTimer();
    this.log('warn', 'DeepSeek 루프/데드락 브레이커 발동', { reason });
    this.interruptForBreaker();
    this.turn = null;
    this.declinedTools.clear();
    this.seenApprovals.clear();
    this.emit({
      type: 'turn.error',
      turnId,
      // 계약 파일(`app/contracts/protocol-engine.ts`)은 본 작업 범위 외라 유니온 확장 전까지 단언 유지(DEC-569).
      code: 'stall-breaker' as TurnErrorCode,
      message: DEEPSEEK_STALL_BREAKER_MESSAGE,
      retryable: true,
      gateRule: null,
    });
  }

  private interruptForBreaker(): void {
    this.breakerInterrupt = 'pending';
    void this.requestInterrupt(this.timeouts.breakerKillGraceMs ?? DEFAULT_BREAKER_KILL_GRACE_MS).then(acknowledged => {
      if (this.closeReason !== null || this.phase !== 'ready') return;
      if (acknowledged) this.breakerInterrupt = 'acknowledged';
      else void this.close('crash');
    });
  }

  private checkToolStallBreaker(turn: TurnState, toolId: string, name: string, input: unknown, kind: ToolKind): void {
    if (!this.isDeepSeekSession() || this.compacting !== null) return;
    const signature = `${name}:${canonicalToolInput(input)}`;
    if (signature === turn.lastToolSignature) {
      turn.consecutiveDuplicateTools += 1;
    } else {
      turn.lastToolSignature = signature;
      turn.consecutiveDuplicateTools = 1;
    }
    if (kind === 'edit') {
      turn.consecutiveReadOnlyTools = 0;
    } else {
      turn.consecutiveReadOnlyTools += 1;
    }
    if (this.deps.telemetry) {
      this.diagnosticTools.set(toolId, name);
      this.recordDiagnostic({
        type: 'tool.call', turnId: turn.id, toolName: name,
        inputHash: createHash('sha256').update(signature).digest('hex'),
        consecutiveDuplicateTools: turn.consecutiveDuplicateTools,
        consecutiveReadOnlyTools: turn.consecutiveReadOnlyTools,
        pendingTools: [...this.diagnosticTools.values()],
      });
    }
    const maxDup = this.effectiveMaxDuplicateTools();
    if (maxDup !== undefined && turn.consecutiveDuplicateTools >= maxDup) {
      this.triggerStallBreaker(turn.id, 'duplicate-tool');
      return;
    }
    const maxReadOnly = this.effectiveMaxReadOnlyTools();
    if (maxReadOnly !== undefined && turn.consecutiveReadOnlyTools >= maxReadOnly) {
      this.triggerStallBreaker(turn.id, 'read-only-loop');
    }
  }

  private receiveTurn(): TurnState | null {
    if (this.closeReason !== null || (this.phase !== 'ready' && this.phase !== 'starting') || !this.runner?.running) return null;
    if (this.breakerInterrupt !== null) return null;
    if (this.turn === null) {
      if (this.compacting !== null) {
        this.turn = newTurn(this.compacting.turnId, 'user');
        return this.turn;
      }
      // C-07에는 CLI 자율 턴 전용 origin이 없다. 사용자 메시지는 만들지 않는다.
      const origin = 'chain';
      this.turn = newTurn(this.newId(), origin);
      this.touchTurnActivity();
      this.resumeMaxTurnTimer();
      this.emit({ type: 'turn.started', turnId: this.turn.id, origin });
    }
    return this.turn;
  }

  private handleStreamEvent(message: Json): void {
    const event = rec(message['event']);
    if (!event) return;
    const turn = this.receiveTurn();
    if (turn === null) return;
    const parent = str(message['parent_tool_use_id']);
    const main = parent === null;
    const chain = parent ?? MAIN_CHAIN;
    const apiMessageId = str(message['api_message_id']);
    const index = num(event['index']) ?? 0;
    const blockKey = `${chain}:${index}`;

    switch (event['type']) {
      case 'message_start': {
        const started = rec(event['message']);
        for (const key of [...turn.toolBlocks.keys()]) if (key.startsWith(`${chain}:`)) turn.toolBlocks.delete(key);
        const id = str(started?.['id']) ?? apiMessageId;
        if (id !== null) turn.messageIds.set(chain, id);
        if (main) {
          turn.usageDone = sumUsage(turn.usageDone, turn.usageCurrent);
          turn.usageCurrent = readUsage(started?.['usage']);
          const nextContext = turn.usageCurrent ? contextOf(turn.usageCurrent) : null;
          if (nextContext !== null && nextContext > 0) turn.contextUsed = nextContext;
          this.noteContextWindow(started);
          this.noteContextWindow(started?.['usage']);
        }
        return;
      }
      case 'content_block_start': {
        const block = rec(event['content_block']);
        if (!block) return;
        const toolUseId = str(block['id']);
        if (block['type'] === 'tool_use' && toolUseId !== null) {
          turn.toolBlocks.set(blockKey, { toolUseId, name: str(block['name']) ?? '', parent, pieces: [] });
        } else if (block['type'] === 'thinking' && main) {
          turn.thinkingMessageId = `${this.streamMessageId(turn, chain, apiMessageId) ?? turn.id}:${index}`;
          turn.lastThinkingEstimate = null;
        }
        return;
      }
      case 'content_block_delta': {
        const delta = rec(event['delta']);
        if (!delta) return;
        if (delta['type'] === 'text_delta') {
          const text = str(delta['text']);
          if (!main || text === null) return;
          const id = this.streamMessageId(turn, chain, apiMessageId);
          if (id === null) turn.streamedTextWithoutId = true;
          else turn.streamedText.add(id);
          this.emit({ type: 'text.delta', turnId: turn.id, messageId: `${id ?? turn.id}:${index}`, delta: text });
        } else if (delta['type'] === 'thinking_delta') {
          if (!main) return;
          const id = this.streamMessageId(turn, chain, apiMessageId) ?? turn.id;
          const thinking: unknown = delta['thinking'];
          this.emitThinking(turn, `${id}:${index}`, typeof thinking === 'string' ? thinking : '', num(delta['estimated_tokens']));
        } else if (delta['type'] === 'input_json_delta') {
          const block = turn.toolBlocks.get(blockKey);
          const piece = str(delta['partial_json']);
          if (!block || piece === null) return;
          if (turn.startedTools.has(block.toolUseId)) {
            this.emit({ type: 'tool.delta', turnId: turn.id, toolCallId: block.toolUseId, stream: 'input', delta: piece });
          } else {
            block.pieces.push(piece);
          }
        }
        return;
      }
      case 'content_block_stop': {
        const block = turn.toolBlocks.get(blockKey);
        if (!block) return;
        // 완성 메시지가 먼저 오는 것이 실측 순서다. 오지 않았으면 모은 조각으로 시작을 알린다.
        if (!turn.startedTools.has(block.toolUseId)) {
          const joined = block.pieces.join('');
          const input: unknown = joined === '' ? {} : (parseToolInputJson(joined) ?? joined);
          this.startTool(turn, block.toolUseId, block.name, input, block.parent);
        }
        turn.toolBlocks.delete(blockKey);
        return;
      }
      case 'message_delta': {
        const usage = readUsage(event['usage']);
        if (!main || !usage) return;
        turn.usageCurrent = mergeUsage(turn.usageCurrent, usage);
        const nextContext = contextOf(turn.usageCurrent);
        if (nextContext !== null && nextContext > 0) turn.contextUsed = nextContext;
        this.noteContextWindow(event['usage']);
        this.emit({ type: 'usage.updated', turnId: turn.id, usage: this.toTurnUsage(sumUsage(turn.usageDone, turn.usageCurrent), turn.contextUsed) });
        return;
      }
      default:
        return;
    }
  }

  private streamMessageId(turn: TurnState, chain: string, apiMessageId: string | null): string | null {
    return apiMessageId ?? turn.messageIds.get(chain) ?? null;
  }

  /** 글자가 없고 추정 토큰 수도 그대로면 내지 않는다(같은 값이 두 경로로 온다: `thinking_delta`와 `system/thinking_tokens`). */
  private emitThinking(turn: TurnState, messageId: string, text: string, estimate: number | null): void {
    if (text === '' && (estimate === null || estimate === turn.lastThinkingEstimate)) return;
    if (estimate !== null) turn.lastThinkingEstimate = estimate;
    this.emit({ type: 'thinking.delta', turnId: turn.id, messageId, delta: text, summarized: false, estimatedTokens: turn.lastThinkingEstimate });
  }

  /** `tool.started`를 도구 호출당 한 번 내고, 먼저 와 있던 입력 조각을 이어서 낸다. */
  private startTool(turn: TurnState, toolUseId: string, name: string, input: unknown, parent: string | null): void {
    if (turn.startedTools.has(toolUseId)) return;
    turn.startedTools.add(toolUseId);
    turn.activeToolIds.add(toolUseId);
    this.touchTurnActivity();
    const description = describeTool(name, input);
    this.emit({
      type: 'tool.started',
      turnId: turn.id,
      toolCallId: toolUseId,
      kind: description.kind,
      name,
      title: description.title,
      input: limitToolInput(stringifyForDisplay(input)),
      paths: description.paths,
      parentToolCallId: parent,
      subagentLabel: description.subagentLabel,
    });
    for (const block of turn.toolBlocks.values()) {
      if (block.toolUseId !== toolUseId) continue;
      const pieces = block.pieces;
      block.pieces = [];
      for (const piece of pieces) this.emit({ type: 'tool.delta', turnId: turn.id, toolCallId: toolUseId, stream: 'input', delta: piece });
    }
    this.checkToolStallBreaker(turn, toolUseId, name, input, description.kind);
  }

  private handleAssistant(message: Json): void {
    const body = rec(message['message']);
    const content: unknown = body?.['content'];
    if (!Array.isArray(content)) return;
    const turn = this.receiveTurn();
    if (turn === null) return;
    const parent = str(message['parent_tool_use_id']);
    const messageId = str(body?.['id']);
    for (const item of content as unknown[]) {
      const block = rec(item);
      if (!block) continue;
      if (block['type'] === 'tool_use') {
        const toolUseId = str(block['id']);
        if (toolUseId !== null) this.startTool(turn, toolUseId, str(block['name']) ?? '', block['input'], parent);
      } else if (block['type'] === 'text' && parent === null) {
        // 글은 조각 이벤트로 이미 보냈다. 조각 없이 완성 메시지만 온 경우(CLI가 만든 안내 메시지 등)에만 여기서 낸다.
        const text = str(block['text']);
        const streamed = turn.streamedTextWithoutId || (messageId !== null && turn.streamedText.has(messageId));
        if (text !== null && !streamed) {
          this.emit({ type: 'text.delta', turnId: turn.id, messageId: `${messageId ?? turn.id}:full`, delta: text });
        }
      }
    }
  }

  private handleUser(message: Json): void {
    // `--replay-user-messages`로 되돌아온 입력 확인이다. 이미 `sendTurn`에서 알렸다.
    if (message['isReplay'] === true) return;
    const content: unknown = rec(message['message'])?.['content'];
    if (!Array.isArray(content)) return;
    const results = (content as unknown[])
      .map((item) => rec(item))
      .filter((block): block is Json => block !== null && block['type'] === 'tool_result' && str(block['tool_use_id']) !== null);
    if (results.length === 0) return;
    const turn = this.receiveTurn();
    if (turn === null) return;
    const parent = str(message['parent_tool_use_id']);
    for (const block of results) {
      const toolCallId = str(block['tool_use_id']) ?? '';
      // 앞선 턴에서 시작한 백그라운드 도구의 결과도 현재 턴의 타임라인에 남긴다.
      if (!turn.startedTools.has(toolCallId)) this.startTool(turn, toolCallId, '도구', {}, parent);
      // 'declined'는 드라이버가 거부·취소로 답한 기록으로만 정한다. 공급자 문구·표시는 해석하지 않는다(C-07 `ToolStatus`).
      turn.activeToolIds.delete(toolCallId);
      const status: ToolStatus = this.declinedTools.has(toolCallId) ? 'declined' : block['is_error'] === true ? 'failed' : 'completed';
      this.emit({
        type: 'tool.completed',
        turnId: turn.id,
        toolCallId,
        status,
        output: limitToolOutput(resultText(block['content'])),
        exitCode: null,
        // `tool_use_result`는 메시지에 하나뿐이라 결과가 1건일 때만 짝지을 수 있다.
        changes: status === 'completed' && results.length === 1 ? fileChanges(message['tool_use_result']) : [],
      });
    }
    this.touchTurnActivity();
  }

  private handleResult(message: Json): void {
    const turn = this.turn;
    if (turn === null) {
      this.log('debug', '턴 밖의 result를 버림', {});
      return;
    }
    this.expireApprovals();
    this.clearInactivityTimer();
    this.clearMaxTurnTimer();
    this.turn = null;
    this.declinedTools.clear();
    this.seenApprovals.clear();

    this.noteContextWindow(message);
    this.noteContextWindow(message['usage']);
    const fromResult = readUsage(message['usage']);
    const totals = fromResult && hasNumbers(fromResult) ? fromResult : sumUsage(turn.usageDone, turn.usageCurrent);
    const singleCallContext = turn.usageCurrent ? contextOf(turn.usageCurrent) : null;
    const contextUsed = turn.contextUsed !== null && turn.contextUsed > 0
      ? turn.contextUsed
      : (singleCallContext !== null && singleCallContext > 0 ? singleCallContext : null);
    const usage = hasNumbers(totals) ? this.toTurnUsage(totals, contextUsed) : null;
    if (usage?.contextUsed != null) this.lastContextUsed = usage.contextUsed;

    if (this.settleCompact(turn.id, message['is_error'] !== true, usage?.contextUsed ?? this.lastContextUsed,
      message['is_error'] === true ? (str(message['result']) ?? 'compact-failed') : undefined)) {
      return;
    }

    if (turn.interruptRequested) {
      this.emit({ type: 'turn.completed', turnId: turn.id, stopReason: 'interrupted', usage });
      return;
    }
    if (message['is_error'] === true) {
      const rawErrors: unknown = message['errors'];
      const errors = Array.isArray(rawErrors) ? (rawErrors as unknown[]).filter((item): item is string => typeof item === 'string').join(' / ') : '';
      const text = str(message['result']) ?? str(errors) ?? str(message['subtype']) ?? 'unknown error';
      const found = classifyTurnError(text);
      this.emit({ type: 'turn.error', turnId: turn.id, code: found.code, message: providerText(text), retryable: found.retryable, gateRule: found.gateRule });
      return;
    }
    this.emit({ type: 'turn.completed', turnId: turn.id, stopReason: stopReasonOf(str(message['stop_reason'])), usage });
  }

  private handleSystem(message: Json): void {
    const subtype = message['subtype'];
    if (subtype === 'thinking_tokens') {
      if (this.compacting !== null) return;
      const turn = this.turn;
      if (turn !== null) this.emitThinking(turn, turn.thinkingMessageId ?? `${turn.id}:thinking`, '', num(message['estimated_tokens']));
      return;
    }
    if (subtype === 'compact_boundary') {
      const meta = rec(message['compact_metadata']);
      const postTokens = num(meta?.['post_tokens']);
      if (postTokens !== null) this.lastContextUsed = postTokens;
      const compacting = this.compacting;
      if (compacting !== null) {
        if (!compacting.emitted) {
          compacting.emitted = true;
          const trigger = str(meta?.['trigger']) === 'auto' ? 'auto' : 'manual';
          this.emit({
            type: 'context.compacted',
            trigger,
            preTokens: num(meta?.['pre_tokens']) ?? compacting.preTokens,
            postTokens: postTokens ?? this.lastContextUsed,
          });
        }
        return;
      }
      this.emit({
        type: 'context.compacted',
        trigger: 'auto',
        preTokens: num(meta?.['pre_tokens']),
        postTokens: postTokens ?? this.lastContextUsed,
      });
      return;
    }
    if (subtype === 'init') {
      publishAvailableModels(this.deps.onAvailableModels, message);
      this.emitSlashCommands(message['slash_commands'] ?? message['commands'] ?? message['slashCommands']);
      return;
    }
    if (subtype === 'permission_denied' && !this.permissionDeniedNoticed) {
      // 승인 요청이 앱으로 오지 않고 CLI가 스스로 거부했다(실행 인자·사용자 설정 문제). 도구마다 반복하지 않는다.
      this.permissionDeniedNoticed = true;
      this.emit({
        type: 'session.notice',
        level: 'warning',
        code: 'other',
        text: '승인 요청이 앱으로 오지 않아 도구가 자동으로 거부됐습니다. Claude Code 설정을 확인해 주세요.',
        gateRule: null,
      });
    }
    // `init`·`status`·훅 메시지 등은 화면에 보이지 않는다.
  }

  private handleRateLimit(message: Json): void {
    const update = parseClaudeRateLimitEvent(message);
    if (update !== null) {
      try {
        this.deps.onRateLimit?.(update);
      } catch {
        this.log('warn', '실시간 한도를 반영하지 못함', {});
      }
    }
    const info = rec(message['rate_limit_info']);
    const status = info?.['status'];
    if (!info || (status !== 'allowed' && status !== 'allowed_warning' && status !== 'rejected') || status === this.lastRateLimitStatus) return;
    this.lastRateLimitStatus = status;
    if (status === 'allowed') return;
    const overageActive = isClaudeOverageActive(info);
    // Extra Usage가 활성일 때 기본 창 utilization=1/`rejected`여도 세션을 실패로 중단하지 않는다.
    if (overageActive && status === 'rejected') return;
    const rejected = status === 'rejected';
    const window = info['rateLimitType'];
    const showWindow = window === 'five_hour' || window === 'seven_day' || window === 'seven_day_opus'
      || window === 'seven_day_sonnet' || window === 'overage';
    const resetsAt = quotaReset(info['resetsAt']);
    const resetText = resetsAt === null ? '' : ` 재설정 시각: ${resetsAt}`;
    this.emit({
      type: 'session.notice',
      level: rejected ? 'error' : 'warning',
      code: 'rate-limit',
      text: `${rejected ? '사용량 한도에 도달했습니다' : '사용량 한도에 가까워졌습니다'}${showWindow ? `(${window})` : ''}.${resetText}`,
      // 한도에 닿았을 때만 G-16이다(C-07 `GATE_COUPLING`). Extra Usage 경고는 G-16이 아니다.
      gateRule: rejected && !overageActive ? 'G-16' : null,
    });
  }

  // ── 이벤트 · 로그 ───────────────────────────────────────────────────

  private emit(input: ChatEventInput): void {
    if (this.deps.telemetry && this.isDeepSeekSession()) {
      switch (input.type) {
        case 'turn.started':
          this.diagnosticTurn = { id: input.turnId, start: Date.now() };
          this.recordDiagnostic({ type: 'turn.start', turnId: input.turnId });
          break;
        case 'turn.completed':
        case 'turn.error':
          if (this.diagnosticTurn && this.diagnosticTurn.id === input.turnId) {
            this.recordDiagnostic({
              type: 'turn.end', turnId: input.turnId,
              reason: input.type === 'turn.error' ? input.code : input.stopReason ?? undefined,
              elapsedMs: Date.now() - this.diagnosticTurn.start, pendingTools: [...this.diagnosticTools.values()],
            });
            this.diagnosticTurn = undefined;
            this.diagnosticTools.clear();
          }
          break;
        case 'tool.completed': {
          const toolName = this.diagnosticTools.get(input.toolCallId);
          this.diagnosticTools.delete(input.toolCallId);
          this.recordDiagnostic({
            type: 'tool.done', turnId: input.turnId, toolName, reason: input.status,
            pendingTools: [...this.diagnosticTools.values()],
          });
          break;
        }
        case 'session.exited':
          this.recordDiagnostic({ type: 'session.exit', reason: input.reason, exitCode: input.exitCode });
          break;
      }
    }
    this.bus?.emit(input);
  }

  private diagnosticTurn?: { id: string; start: number };
  private readonly diagnosticTools = new Map<string, string>();

  private recordDiagnostic(event: DeepSeekTelemetryEvent): void {
    publishDeepSeekTelemetry(this.deps.telemetry, event);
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

export function createClaudeStreamJsonDriver(deps: ClaudeStreamJsonDriverDeps): ClaudeStreamJsonDriver {
  return new ClaudeStreamJsonDriver(deps);
}
