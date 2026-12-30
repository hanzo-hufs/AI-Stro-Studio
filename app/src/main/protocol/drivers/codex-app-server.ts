/**
 * codex-app-server 드라이버 — Codex CLI(`codex.cmd app-server`)를 `jsonrpc-lite`(jsonrpc 필드 없음)로 연결해
 * C-07 `ProtocolSessionDriver`로 감싼다.
 *
 * 근거: `TASK-024` 실측(codex-cli 0.172.0, Windows 10 19045)과 C-07 v1.0.0.
 *
 * 지키는 규칙
 * - 승인(`item/commandExecution/requestApproval` 등)은 `origin === 'user-click'`에서만 답한다(G-03).
 *   숫자 `id: 0`의 자료형을 그대로 돌려주고, `availableDecisions` 교집합만 허용한다
 *   (`acceptWithExecpolicyAmendment`를 `allow-session`으로 매핑하지 않는다).
 * - 초고비용 모델·추론 수준 승격은 `approval === 'user-click'` 없이는 거부한다(G-19).
 * - 지원 범위 밖 CLI는 띄우지 않는다(G-17).
 * - `thread/tokenUsage/updated`의 `total`은 스레드 누적값이므로 턴 시작 스냅샷과의 차이(total-diff)만 계산한다.
 *   `outputTokens`에 `reasoningOutputTokens`를 재가산하지 않는다.
 * - OpenAI식 `total.inputTokens`가 캐시 읽기를 포함하면(`input >= cached`) 비캐시 입력만 `inputTokens`로 남기고
 *   `cachedInputTokens`는 따로 둔다(Claude `toTurnUsage`와 같은 축).
 * - `thread/resume`이 `-32600` + `"no rollout found for thread id ..."`로 실패하면 경고 알림 뒤 `thread/start`로 복구한다.
 * - 계정 정보(이메일·accountId·userId)는 읽거나 내보내지 않는다.
 */

import { publishAvailableModels, type ProviderModelListener } from '../../models/provider-probes';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { HIGH_COST_RULES, SUPPORTED_EFFORTS, type ModelSelection } from '../../../../contracts/cli-adapter';
import {
  DRIVER_CAPABILITIES,
  PROTOCOL_BASE_ARGS,
  isProviderSessionId,
  type ApprovalDecision,
  type ApprovalOrigin,
  type ApprovalKind,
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
  type TurnOrigin,
  type TurnStopReason,
  type TurnUsage,
  type UserInputPart,
} from '../../../../contracts/protocol-engine';
import { assertModelName, findForbiddenArg, isHighCostSelection, isHighCostUpgrade, normalizeEffort } from '../../adapters/common';
import { attachmentReferenceText, isPathInputPart, pathAttachmentMeta } from '../core/attachment-reference';
import { ProtocolDriverError, classifyTurnError, type DriverLogEntry, type DriverLogger } from '../core/errors';
import { ChatEventBus, type ChatEventInput } from '../core/event-bus';
import { approvalGateRules } from '../core/gate-patterns';
import {
  JSONRPC_ERROR,
  JsonRpcClient,
  JsonRpcError,
  type JsonRpcId,
  type JsonRpcInboundRequest,
  type JsonRpcNotification,
} from '../core/jsonrpc-client';
import { headDelegationDenial } from './head-delegation-guard';
import { createNdjsonJsonReader, type NdjsonFramer } from '../core/ndjson-framer';
import { ProcessRunner, createLaunchEnv, type ProcessExit, type ProcessTreeKiller, type SpawnLike } from '../core/process-runner';
import { limitApprovalDetail, limitDiff, limitToolInput, limitToolOutput, redactEmails, stringifyForDisplay, truncateChars } from '../core/truncate';
import { checkCliVersion, versionGateEvent, versionGateMessage } from '../core/version-guard';

const ENGINE = 'codex-app-server' as const;
const CLI_NAME = 'Codex';

/** `adapters/codex.ts`의 `supportedVersions`와 같은 범위. */
export const CODEX_SUPPORTED_VERSIONS = '>=0.172.0 <1.0.0';

export interface CodexDriverTimeouts {
  readonly handshakeMs: number;
  readonly controlMs: number;
  readonly closeGraceMs: number;
  readonly killWaitMs: number;
  /** `thread/compact/start` 이후 완료 이벤트를 기다리는 시간(ms). 생략 시 `DEFAULT_COMPACT_TIMEOUT_MS`. */
  readonly compactMs?: number;
  /** `turn/completed` 미수신 유휴 감시 기한(ms). 기본 10분, 0 이하는 비활성. 승인 대기 중 일시정지. */
  readonly turnIdleMs?: number;
  /** `turn/interrupt` 후 `turn/completed` 미수신 시 턴을 정리하기까지 기다리는 유예 시간(ms). 기본 5초. */
  readonly interruptGraceMs?: number;
}

const DEFAULT_COMPACT_TIMEOUT_MS = 120_000;
const DEFAULT_TURN_IDLE_MS = 10 * 60_000;
const DEFAULT_INTERRUPT_GRACE_MS = 5_000;

const DEFAULT_TIMEOUTS: CodexDriverTimeouts = {
  handshakeMs: 30_000,
  controlMs: 15_000,
  closeGraceMs: 3_000,
  killWaitMs: 2_000,
};

export interface CodexMcpServerSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface CodexAppServerDriverDeps {
  readonly sessionRole?: 'Head' | 'Body';
  readonly hasBodyRoles?: boolean;
  readonly onAvailableModels?: ProviderModelListener;
  /** `codex.cmd`(또는 테스트용 `node`) 실행 파일 절대 경로. */
  readonly command: string;
  /** `codex.cmd --version` 출력 또는 버전 문자열. 알 수 없으면 null. */
  readonly probeVersion: () => Promise<string | null>;
  /** `command` 뒤에 고정 `['app-server']` 앞에 붙일 추가 인자(테스트에서 `node mock-protocol/codex.cjs` 실행용). */
  readonly prefixArgs?: readonly string[];
  /**
   * TASK-397 (DEC-523): 네이티브 전체화면 `-c features.computer_use=true`는 제거하고,
   * 앱 창 한정 `ai_stro_desktop` MCP를 `mcpServers`로 주입한다. `false`일 때만 명시적으로 끈다.
   */
  readonly computerUse?: boolean;
  /** TASK-397 (DEC-519 · DEC-523): 부서 바인딩 MCP + 앱 창 한정 `ai_stro_desktop` MCP 주입 맵. */
  readonly mcpServers?: Readonly<Record<string, CodexMcpServerSpec>>;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly registryPathDirs?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly comSpec?: string;
  readonly spawn?: SpawnLike;
  readonly killTree?: ProcessTreeKiller;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly timeouts?: Partial<CodexDriverTimeouts>;
  readonly log?: DriverLogger;
}

type Json = Record<string, unknown>;

interface TokenTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly totalTokens: number;
}

const ZERO_TOTALS: TokenTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reasoningOutputTokens: 0,
  totalTokens: 0,
};

interface OpenApproval {
  readonly approvalId: string;
  readonly rpcId: JsonRpcId;
  readonly toolCallId: string | null;
  readonly turnId: string;
  readonly allowed: readonly ApprovalDecision[];
  readonly denyWireDecision: 'decline' | 'cancel';
}

interface ActiveTurn {
  readonly turnId: string;
  readonly origin: TurnOrigin;
  readonly startTotals: TokenTotals;
  lastUsage: TurnUsage | null;
  readonly declinedToolIds: Set<string>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  interruptTimer: ReturnType<typeof setTimeout> | null;
  interruptRequested: boolean;
  timedOut: boolean;
}

const TITLE_MAX_CHARS = 200;
const ERROR_MAX_CHARS = 500;
const STDERR_TAIL_CHARS = 2_000;
const STDERR_SUMMARY_CHARS = 300;
const VALID_MODES = new Set<ChatPermissionMode>(['ask', 'accept-edits', 'proactive', 'plan', 'full-access', 'custom']);
const MCP_SERVER_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MCP_ENV_KEY_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f\u2028\u2029]/;

function buildCodexMcpArgs(mcpServers: Readonly<Record<string, CodexMcpServerSpec>> | undefined): string[] {
  if (mcpServers === undefined) return [];
  const out: string[] = [];
  for (const [name, spec] of Object.entries(mcpServers)) {
    if (!MCP_SERVER_NAME_PATTERN.test(name)) {
      throw new ProtocolDriverError('INVALID_INPUT', `허용되지 않는 Codex MCP 서버 이름입니다: ${name}`);
    }
    if (typeof spec.command !== 'string' || spec.command.trim() === '' || CONTROL_CHAR_PATTERN.test(spec.command)) {
      throw new ProtocolDriverError('INVALID_INPUT', `Codex MCP command 형식이 올바르지 않습니다: ${name}`);
    }
    if (!Array.isArray(spec.args)) {
      throw new ProtocolDriverError('INVALID_INPUT', `Codex MCP args 형식이 올바르지 않습니다: ${name}`);
    }
    for (const arg of spec.args) {
      if (typeof arg !== 'string' || CONTROL_CHAR_PATTERN.test(arg)) {
        throw new ProtocolDriverError('INVALID_INPUT', `Codex MCP 인자에 제어문자가 포함되어 있습니다: ${name}`);
      }
    }
    const quotedName = JSON.stringify(name);
    out.push('-c', `mcp_servers.${quotedName}.command=${JSON.stringify(spec.command)}`);
    out.push('-c', `mcp_servers.${quotedName}.args=${JSON.stringify(spec.args)}`);
    if (spec.env !== undefined) {
      for (const [envKey, envValue] of Object.entries(spec.env)) {
        if (!MCP_ENV_KEY_PATTERN.test(envKey) || typeof envValue !== 'string' || CONTROL_CHAR_PATTERN.test(envValue)) {
          throw new ProtocolDriverError('INVALID_INPUT', `Codex MCP 환경변수 형식이 올바르지 않습니다: ${name}.${envKey}`);
        }
        out.push('-c', `mcp_servers.${quotedName}.env.${envKey}=${JSON.stringify(envValue)}`);
      }
    }
  }
  return out;
}
const CODEX_COMPACT_COMMANDS: readonly ProtocolSlashCommand[] = [
  { name: 'compact', description: '현재 대화 문맥을 압축합니다 (Codex thread/compact/start)' },
];

function approvalOriginAllowed(origin: ApprovalOrigin, mode: ChatPermissionMode, decision: ApprovalDecision): boolean {
  if (origin === 'user-click') return true;
  if (origin === 'full-access' && mode === 'full-access' && decision === 'allow-once') return true;
  if (origin === 'custom-permission' && mode === 'custom' && decision === 'allow-once') return true;
  if (origin === 'proactive-policy' && (mode === 'proactive' || mode === 'full-access') && decision === 'allow-once') return true;
  if (origin === 'head-delegate' && (mode === 'proactive' || mode === 'full-access') && (decision === 'allow-once' || decision === 'deny')) return true;
  return false;
}
const NO_ROLLOUT_PATTERN = /no rollout found for thread id/i;

function rec(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

/** 승인 요청의 명령. 구형 `execCommandApproval`은 인자 배열로 온다. */
function commandText(value: unknown): string | null {
  if (!Array.isArray(value)) return str(value);
  const words = value.filter((word): word is string => typeof word === 'string');
  return words.length === 0 ? null : words.map((word) => /[\s"';|&()]/.test(word) ? `'${word.replaceAll("'", '"')}'` : word).join(' ');
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function oneLine(text: string): string {
  const first = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  return truncateChars(first.trim(), TITLE_MAX_CHARS);
}

function safeErrorText(text: string): string {
  return truncateChars(redactEmails(text).trim(), ERROR_MAX_CHARS);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readTotals(value: unknown): TokenTotals | null {
  const r = rec(value);
  if (!r) return null;
  return {
    inputTokens: Math.max(0, Math.floor(num(r['inputTokens']) ?? 0)),
    outputTokens: Math.max(0, Math.floor(num(r['outputTokens']) ?? 0)),
    cachedInputTokens: Math.max(0, Math.floor(num(r['cachedInputTokens']) ?? 0)),
    reasoningOutputTokens: Math.max(0, Math.floor(num(r['reasoningOutputTokens']) ?? 0)),
    totalTokens: Math.max(0, Math.floor(num(r['totalTokens']) ?? 0)),
  };
}

/** OpenAI식 입력(캐시 포함)에서 비캐시 입력만 남긴다. `cached > input`이면 0. */
export function nonCachedInputTokens(input: number, cached: number): number {
  return cached <= input ? input - cached : 0;
}

function diffTurnUsage(current: TokenTotals, baseline: TokenTotals, lastTotal: number | null, contextSize: number | null): TurnUsage {
  const input = Math.max(0, current.inputTokens - baseline.inputTokens);
  const output = Math.max(0, current.outputTokens - baseline.outputTokens);
  const cached = Math.max(0, current.cachedInputTokens - baseline.cachedInputTokens);
  const thinking = Math.max(0, current.reasoningOutputTokens - baseline.reasoningOutputTokens);
  return {
    inputTokens: nonCachedInputTokens(input, cached),
    outputTokens: output,
    cachedInputTokens: cached,
    thinkingTokens: thinking,
    contextUsed: lastTotal ?? (current.totalTokens > 0 ? current.totalTokens : null),
    contextSize,
  };
}

/**
 * DEC-72: 능동적 처리는 OS 샌드박스가 준비된 경우에만 Codex 승인 요청을 없앤다(`approvalPolicy: 'never'`).
 * Codex `workspace-write` 샌드박스가 쓰기를 작업 폴더로, 네트워크를 기본 차단으로 OS 수준에서 강제하므로 사람 확인 병목 없이 경계가 유지된다.
 * 샌드박스 준비를 확인하지 못하면 기존 `on-request` + 앱 정책(proactive-policy)으로 되돌린다.
 */
function sandboxForMode(
  mode: ChatPermissionMode,
  sandboxReady: boolean,
): { approvalPolicy: 'on-request' | 'never'; sandbox: 'workspace-write' | 'read-only' | 'danger-full-access' } {
  if (mode === 'full-access') return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  return {
    approvalPolicy: mode === 'proactive' && sandboxReady ? 'never' : 'on-request',
    sandbox: mode === 'plan' ? 'read-only' : 'workspace-write',
  };
}

function mapToolKind(itemType: string): ToolKind {
  switch (itemType) {
    case 'commandExecution':
      return 'execute';
    case 'fileChange':
      return 'edit';
    case 'webSearch':
      return 'search';
    case 'mcpToolCall':
      return 'mcp';
    case 'imageGeneration':
      return 'image';
    default:
      return 'other';
  }
}

function extractFileChanges(item: Json): FileChangeSummary[] {
  const rawChanges = Array.isArray(item['changes']) ? item['changes'] : [];
  const out: FileChangeSummary[] = [];
  for (const entry of rawChanges) {
    const r = rec(entry);
    if (!r) continue;
    const filePath = str(r['path']) ?? str(r['filePath']);
    if (!filePath) continue;
    const rawKind = str(r['kind'])?.toLowerCase();
    const kind: FileChangeSummary['kind'] = rawKind === 'add' || rawKind === 'create' ? 'add' : rawKind === 'delete' || rawKind === 'remove' ? 'delete' : 'update';
    const rawDiff = str(r['diff']) ?? str(r['unifiedDiff']);
    out.push({ path: filePath, kind, diff: rawDiff === null ? null : limitDiff(rawDiff) });
  }
  return out;
}

/** `availableDecisions` 실측 교집합 매핑. `acceptWithExecpolicyAmendment`는 절대 `allow-session`으로 매핑하지 않는다. */
function parseAvailableDecisions(raw: unknown): { allowed: ApprovalDecision[]; denyWireDecision: 'decline' | 'cancel' } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { allowed: ['allow-once', 'deny', 'cancel'], denyWireDecision: 'decline' };
  }
  const allowed: ApprovalDecision[] = [];
  let hasDecline = false;
  let hasCancel = false;
  for (const entry of raw) {
    if (entry === 'accept' && !allowed.includes('allow-once')) allowed.push('allow-once');
    else if (entry === 'acceptForSession' && !allowed.includes('allow-session')) allowed.push('allow-session');
    else if (entry === 'decline') hasDecline = true;
    else if (entry === 'cancel') hasCancel = true;
  }
  if (hasDecline && !allowed.includes('deny')) allowed.push('deny');
  if (hasCancel && !allowed.includes('cancel')) allowed.push('cancel');
  if (!hasDecline && hasCancel && !allowed.includes('deny')) allowed.push('deny');
  if (allowed.length === 0) allowed.push('deny', 'cancel');
  return { allowed, denyWireDecision: hasDecline ? 'decline' : 'cancel' };
}

function validateSelection(selection: ModelSelection | null): ModelSelection | null {
  if (selection === null) return null;
  try {
    assertModelName(selection.model);
  } catch (error) {
    throw new ProtocolDriverError('INVALID_INPUT', errorMessage(error));
  }
  if (selection.effort === null) return { model: selection.model.trim(), effort: null };
  const effort = normalizeEffort(selection.effort);
  if (effort === null || !SUPPORTED_EFFORTS.codex.includes(effort)) {
    throw new ProtocolDriverError('INVALID_INPUT', `Codex에서 지원하지 않는 추론 수준입니다: ${selection.effort}`);
  }
  return { model: selection.model.trim(), effort };
}

function validatePermissionMode(mode: ChatPermissionMode): ChatPermissionMode {
  if (!VALID_MODES.has(mode)) {
    throw new ProtocolDriverError('INVALID_INPUT', `지원하지 않는 권한 모드입니다: ${String(mode)}`);
  }
  return mode;
}

export class CodexAppServerDriver implements ProtocolSessionDriver {
  readonly cli = 'codex' as const;
  readonly engine = ENGINE;
  readonly capabilities = DRIVER_CAPABILITIES[ENGINE];
  readonly supportedVersions = CODEX_SUPPORTED_VERSIONS;

  private readonly deps: CodexAppServerDriverDeps;
  private readonly timeouts: CodexDriverTimeouts;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly newId: () => string;

  private bus: ChatEventBus | null = null;
  private readonly preListeners: ((event: NormalizedChatEvent) => void)[] = [];
  private runner: ProcessRunner | null = null;
  private framer: NdjsonFramer | null = null;
  private rpc: JsonRpcClient | null = null;

  private started = false;
  private exited = false;
  private closeReason: SessionExitReason | null = null;
  private cliVersion: string | null = null;
  private threadId: string | null = null;
  private currentModel: string | null = null;
  private currentEffort: string | null = null;
  private permissionMode: ChatPermissionMode = 'ask';
  /** DEC-72: OS 샌드박스가 준비됐다고 확인된 경우만 true(Windows는 `windowsSandbox/readiness`가 `ready`일 때). */
  private sandboxReady = false;
  private activeTurn: ActiveTurn | null = null;
  private startingTurn = false;
  private interruptPendingBeforeStart = false;
  private threadTotalUsage: TokenTotals = ZERO_TOTALS;
  private lastContextUsed: number | null = null;
  private compacting: {
    resolve: (result: { readonly ok: boolean; readonly error?: string }) => void;
    emitted: boolean;
    preTokens: number | null;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private readonly openApprovals = new Map<string, OpenApproval>();
  private loadedTurns: readonly Json[] = [];
  private readonly stderrDecoder = new StringDecoder('utf8');
  private stderrTail = '';

  constructor(deps: CodexAppServerDriverDeps) {
    this.deps = deps;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts };
    this.platform = deps.platform ?? process.platform;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? (() => randomUUID());
  }

  launchSpec(request: DriverStartRequest): ProtocolLaunchSpec {
    if (!request.sessionId || request.sessionId.trim() === '') {
      throw new ProtocolDriverError('INVALID_INPUT', '세션 ID가 비어 있습니다.');
    }
    if (!path.isAbsolute(request.cwd)) {
      throw new ProtocolDriverError('INVALID_INPUT', `작업 폴더는 절대 경로여야 합니다: ${request.cwd}`);
    }
    if (request.resume !== null && !isProviderSessionId(request.resume)) {
      throw new ProtocolDriverError('INVALID_INPUT', `올바른 Codex 스레드 UUID가 아닙니다: ${request.resume}`);
    }
    validateSelection(request.selection);
    validatePermissionMode(request.permissionMode);

    // TASK-397 (DEC-523) · TASK-408 (F-397-03): Codex CLI 기본값 변화와 무관하게 네이티브 전체화면 Computer Use를 항상 차단하고,
    // 앱 창 한정 `ai_stro_desktop` 및 부서 바인딩 MCP를 `-c mcp_servers."<name>".*` 안전 인자로 주입한다.
    // TASK-560: 설치 플러그인의 자동 로딩을 끈다. 직접 지정한 MCP는 별도 설정이다.
    const featureArgs = ['-c', 'features.computer_use=false', '-c', 'features.plugins=false'];
    const mcpArgs = buildCodexMcpArgs(this.deps.mcpServers);
    const args = [...(this.deps.prefixArgs ?? []), ...PROTOCOL_BASE_ARGS[ENGINE], ...featureArgs, ...mcpArgs];
    const forbidden = findForbiddenArg(args);
    if (forbidden !== null) {
      throw new ProtocolDriverError('INVALID_INPUT', `금지된 CLI 인자가 포함되어 있습니다: ${forbidden}`);
    }

    return {
      engine: ENGINE,
      command: this.deps.command,
      args,
      cwd: request.cwd,
      env: createLaunchEnv(this.deps.baseEnv ?? process.env, this.deps.registryPathDirs ?? [], this.platform),
      stdio: 'pipe',
    };
  }

  async start(request: DriverStartRequest): Promise<DriverStartResult> {
    if (this.started) {
      throw new ProtocolDriverError('ALREADY_STARTED', '이미 시작된 Codex 드라이버입니다.');
    }
    const spec = this.launchSpec(request);
    const selection = validateSelection(request.selection);
    this.permissionMode = validatePermissionMode(request.permissionMode);
    this.ensureBus(request.sessionId);

    const versionRaw = await this.deps.probeVersion();
    const versionCheck = checkCliVersion(versionRaw, this.supportedVersions);
    if (!versionCheck.ok) {
      this.emit(versionGateEvent(versionCheck, CLI_NAME, this.supportedVersions));
      throw new ProtocolDriverError('VERSION_UNSUPPORTED', versionGateMessage(versionCheck, CLI_NAME, this.supportedVersions), 'G-17');
    }
    this.cliVersion = versionCheck.version;
    this.started = true;

    const framer = createNdjsonJsonReader({
      onMessage: (value) => this.rpc?.handleMessage(value),
      onError: (err) => this.log('warn', 'Codex NDJSON 해석 오류', { kind: err.kind, chars: err.chars }),
    });
    this.framer = framer;

    const runner = new ProcessRunner({
      command: spec.command,
      args: spec.args,
      cwd: spec.cwd,
      env: spec.env,
      platform: this.platform,
      ...(this.deps.comSpec === undefined ? {} : { comSpec: this.deps.comSpec }),
      ...(this.deps.spawn === undefined ? {} : { spawn: this.deps.spawn }),
      ...(this.deps.killTree === undefined ? {} : { killTree: this.deps.killTree }),
      closeGraceMs: this.timeouts.closeGraceMs,
      killWaitMs: this.timeouts.killWaitMs,
      onStdout: (chunk) => framer.push(chunk),
      onStderr: (chunk) => this.appendStderr(chunk),
      onWriteError: (code) => this.log('warn', 'Codex stdin 쓰기 오류', { code }),
      onExit: (exit) => this.handleExit(exit),
    });
    this.runner = runner;

    const rpc = new JsonRpcClient({
      flavor: 'jsonrpc-lite',
      defaultTimeoutMs: this.timeouts.controlMs,
      send: (line) => runner.write(line),
      onRequest: (inbound) => this.handleInboundRequest(inbound),
      onNotification: (notification) => this.handleNotification(notification),
      onProtocolError: (err) => this.log('warn', 'Codex JSON-RPC 프로토콜 경고', { kind: err.kind }),
    });
    this.rpc = rpc;

    try {
      runner.start();
    } catch (error) {
      await this.abortHandshake(error);
    }

    try {
      await rpc.request('initialize', { clientInfo: { name: 'ai-stro', version: '1.0.0' } }, this.timeouts.handshakeMs);
      rpc.notify('initialized');
      if (this.deps.onAvailableModels) {
        void rpc.request('model/list', {}, Math.min(this.timeouts.controlMs, 4_000))
          .then((result) => publishAvailableModels(this.deps.onAvailableModels, result))
          .catch(() => undefined);
      }

      this.sandboxReady = this.platform !== 'win32';
      if (this.platform === 'win32') {
        try {
          const readiness = rec(await rpc.request('windowsSandbox/readiness', {}, this.timeouts.controlMs));
          const status = str(readiness?.['status']);
          this.sandboxReady = status === 'ready';
          if (status !== null && status !== 'ready') {
            this.emit({
              type: 'session.notice',
              level: 'warning',
              code: 'other',
              text: `Windows Codex 샌드박스 상태가 준비되지 않았습니다(${status}).`,
              gateRule: null,
            });
          }
        } catch {
          // 일부 모의 서버·구버전에서 미지원이어도 시작을 막지 않는다.
        }
      }

      const modeOpts = sandboxForMode(this.permissionMode, this.sandboxReady);
      const threadParams = {
        cwd: request.cwd,
        approvalPolicy: modeOpts.approvalPolicy,
        sandbox: modeOpts.sandbox,
        ...(selection?.model ? { model: selection.model } : {}),
      };

      let resumed = false;
      let threadReply: Json | null = null;
      if (request.resume !== null) {
        try {
          threadReply = rec(await rpc.request('thread/resume', { ...threadParams, threadId: request.resume }, this.timeouts.handshakeMs));
          resumed = true;
        } catch (error) {
          if (error instanceof JsonRpcError && error.code === JSONRPC_ERROR.invalidRequest && NO_ROLLOUT_PATTERN.test(error.message)) {
            this.emit({
              type: 'session.notice',
              level: 'warning',
              code: 'other',
              text: '저장된 Codex 스레드를 찾을 수 없어 새 대화로 시작합니다.',
              gateRule: null,
            });
            threadReply = rec(await rpc.request('thread/start', threadParams, this.timeouts.handshakeMs));
            resumed = false;
          } else {
            throw error;
          }
        }
      } else {
        threadReply = rec(await rpc.request('thread/start', threadParams, this.timeouts.handshakeMs));
      }

      const threadObj = rec(threadReply?.['thread']);
      const threadId = str(threadObj?.['id']);
      if (threadId === null || !isProviderSessionId(threadId)) {
        throw new Error('Codex 응답에 올바른 thread.id가 없습니다.');
      }
      this.threadId = threadId;
      this.currentModel = selection?.model ?? str(threadReply?.['model']);
      this.currentEffort = selection?.effort ?? normalizeEffort(str(threadReply?.['reasoningEffort']) ?? '');
      this.loadedTurns = resumed && Array.isArray(threadObj?.['turns'])
        ? (threadObj['turns'].map(rec).filter((t): t is Json => t !== null))
        : [];

      this.emit({
        type: 'session.bound',
        cli: 'codex',
        engine: ENGINE,
        providerSessionId: threadId,
        cliVersion: this.cliVersion,
        model: this.currentModel,
        effort: this.currentEffort,
        permissionMode: this.permissionMode,
        resumed,
      });
      this.emit({ type: 'commands.updated', commands: CODEX_COMPACT_COMMANDS });

      if (this.permissionMode === 'ask' || this.permissionMode === 'custom') {
        this.emit({
          type: 'session.notice',
          level: 'info',
          code: 'other',
          text: 'Codex ' + (this.permissionMode === 'custom' ? '사용자지정 권한' : 'ask') + ' 모드에서는 작업 폴더 안 파일 수정이 자동 허용되며, 셸 명령과 범위 밖 수정은 승인·G-06 워처로 보호됩니다.',
          gateRule: null,
        });
      }

      return {
        providerSessionId: threadId,
        resumed,
        model: this.currentModel,
        effort: this.currentEffort,
      };
    } catch (error) {
      return await this.abortHandshake(error);
    }
  }

  async loadHistory(): Promise<readonly NormalizedChatEvent[]> {
    if (this.loadedTurns.length === 0 || this.bus === null) return [];
    const sessionId = this.bus.sessionId;
    const events: NormalizedChatEvent[] = [];
    let seq = 1;
    const push = (input: ChatEventInput, atIso: string): void => {
      events.push(Object.freeze({ ...input, sessionId, seq: seq++, at: atIso }) as NormalizedChatEvent);
    };

    for (const turn of this.loadedTurns) {
      const turnId = str(turn['id']) ?? this.newId();
      const startedSec = num(turn['startedAt']);
      const atIso = startedSec !== null ? new Date(startedSec * 1000).toISOString() : this.now().toISOString();
      const items = Array.isArray(turn['items']) ? turn['items'].map(rec).filter((x): x is Json => x !== null) : [];

      for (const item of items) {
        const type = str(item['type']);
        const itemId = str(item['id']) ?? this.newId();
        if (type === 'userMessage') {
          const content = Array.isArray(item['content']) ? item['content'] : [];
          const text = content
            .map(rec)
            .filter((part): part is Json => part !== null && part['type'] === 'text')
            .map((part) => str(part['text']) ?? '')
            .join('\n');
          push({ type: 'user.message', turnId, text, origin: 'user', attachments: [] }, atIso);
        } else if (type === 'agentMessage') {
          const text = str(item['text']);
          if (text !== null) push({ type: 'text.delta', turnId, messageId: itemId, delta: text }, atIso);
        } else if (type === 'reasoning') {
          const summary = Array.isArray(item['summary']) ? item['summary'].filter((s): s is string => typeof s === 'string').join('\n') : '';
          if (summary !== '') push({ type: 'thinking.delta', turnId, messageId: itemId, delta: summary, summarized: true, estimatedTokens: null }, atIso);
        } else if (type === 'commandExecution' || type === 'fileChange' || type === 'mcpToolCall' || type === 'webSearch' || type === 'imageGeneration') {
          const kind = mapToolKind(type);
          const command = str(item['command']);
          const changes = extractFileChanges(item);
          const title = oneLine(command ?? changes[0]?.path ?? type);
          push({
            type: 'tool.started',
            turnId,
            toolCallId: itemId,
            kind,
            name: type,
            title,
            input: limitToolInput(command ?? stringifyForDisplay(item['arguments'] ?? item['input'] ?? '')),
            paths: changes.map((c) => c.path),
            parentToolCallId: null,
            subagentLabel: null,
          }, atIso);
          const rawStatus = str(item['status']);
          const status: ToolStatus = rawStatus === 'declined' ? 'declined' : rawStatus === 'failed' ? 'failed' : 'completed';
          push({
            type: 'tool.completed',
            turnId,
            toolCallId: itemId,
            status,
            output: limitToolOutput(str(item['output']) ?? str(item['aggregatedOutput']) ?? ''),
            exitCode: num(item['exitCode']),
            changes,
          }, atIso);
        }
      }
      const status = str(turn['status']);
      const stopReason: TurnStopReason = status === 'interrupted' ? 'interrupted' : 'end_turn';
      push({ type: 'turn.completed', turnId, stopReason, usage: null }, atIso);
    }
    return events;
  }

  async sendTurn(parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> {
    if (this.exited) return { accepted: false, reason: 'exited' };
    if (!this.started || this.threadId === null || this.rpc === null || !this.runner?.stdinWritable) {
      return { accepted: false, reason: 'not-started' };
    }
    if (this.openApprovals.size > 0) return { accepted: false, reason: 'awaiting-approval' };
    if (this.activeTurn !== null || this.startingTurn || this.compacting !== null) return { accepted: false, reason: 'busy' };

    const textParts: string[] = [];
    const attachments: { readonly kind: 'image'; readonly path: string }[] = [];
    const pathAttachments: ChatPathAttachment[] = [];
    const wireInput: Json[] = [];
    for (const part of parts) {
      if (part.type === 'text') {
        if (part.text.trim() !== '') {
          textParts.push(part.text);
          wireInput.push({ type: 'text', text: part.text });
        }
      } else if (isPathInputPart(part)) {
        // TASK-135: 파일·폴더는 내용을 읽지 않고 원본 경로 참조 문구만 모델 입력에 더한다(화면용 `text`에는 넣지 않는다).
        if (part.path.trim() !== '') {
          pathAttachments.push(pathAttachmentMeta(part));
          wireInput.push({ type: 'text', text: attachmentReferenceText(part) });
        }
      } else if (part.type === 'image') {
        if (part.path.trim() !== '') {
          attachments.push({ kind: 'image', path: part.path });
          wireInput.push({ type: 'localImage', path: part.path });
        }
      }
    }
    if (wireInput.length === 0) return { accepted: false, reason: 'empty-input' };

    const modeOpts = sandboxForMode(this.permissionMode, this.sandboxReady);
    const params: Json = {
      threadId: this.threadId,
      input: wireInput,
      approvalPolicy: modeOpts.approvalPolicy,
      sandbox: modeOpts.sandbox,
      ...(this.currentModel ? { model: this.currentModel } : {}),
      ...(this.currentEffort ? { effort: this.currentEffort } : {}),
    };

    const startTotals = this.threadTotalUsage;
    this.startingTurn = true;
    this.interruptPendingBeforeStart = false;
    let turn: ActiveTurn;
    try {
      const response = rec(await this.rpc.request('turn/start', params, this.timeouts.controlMs));
      if (this.exited || this.rpc === null) return { accepted: false, reason: 'exited' };
      const turnObj = rec(response?.['turn']);
      const turnId = str(turnObj?.['id']) ?? this.newId();

      turn = {
        turnId,
        origin,
        startTotals,
        lastUsage: null,
        declinedToolIds: new Set(),
        idleTimer: null,
        interruptTimer: null,
        interruptRequested: false,
        timedOut: false,
      };
      this.activeTurn = turn;
    } finally {
      this.startingTurn = false;
    }

    this.emit({
      type: 'user.message',
      turnId: turn.turnId,
      text: textParts.join('\n'),
      origin,
      attachments,
      ...(pathAttachments.length > 0 ? { pathAttachments } : {}),
    });
    this.emit({
      type: 'turn.started',
      turnId: turn.turnId,
      origin,
    });
    this.refreshTurnIdleTimer(turn);

    if (this.interruptPendingBeforeStart) {
      this.interruptPendingBeforeStart = false;
      void this.interrupt();
    }

    return { accepted: true, turnId: turn.turnId };
  }

  private clearTurnTimers(turn: ActiveTurn): void {
    if (turn.idleTimer !== null) {
      clearTimeout(turn.idleTimer);
      turn.idleTimer = null;
    }
    if (turn.interruptTimer !== null) {
      clearTimeout(turn.interruptTimer);
      turn.interruptTimer = null;
    }
  }

  private pauseTurnIdleTimer(turn: ActiveTurn | null): void {
    if (turn === null || turn.idleTimer === null) return;
    clearTimeout(turn.idleTimer);
    turn.idleTimer = null;
  }

  private refreshTurnIdleTimer(turn: ActiveTurn): void {
    if (this.activeTurn !== turn || turn.timedOut || turn.interruptRequested || this.openApprovals.size > 0) return;
    if (turn.idleTimer !== null) {
      clearTimeout(turn.idleTimer);
      turn.idleTimer = null;
    }
    const idleMs = this.timeouts.turnIdleMs ?? DEFAULT_TURN_IDLE_MS;
    if (idleMs <= 0) return;
    turn.idleTimer = setTimeout(() => {
      if (this.activeTurn !== turn || turn.timedOut) return;
      turn.timedOut = true;
      void this.interrupt();
    }, idleMs);
  }

  private armInterruptGraceTimer(turn: ActiveTurn): void {
    if (turn.interruptTimer !== null) return;
    const graceMs = Math.max(0, this.timeouts.interruptGraceMs ?? DEFAULT_INTERRUPT_GRACE_MS);
    turn.interruptTimer = setTimeout(() => {
      turn.interruptTimer = null;
      if (this.activeTurn !== turn) return;
      this.clearTurnTimers(turn);
      this.activeTurn = null;
      this.expireOpenApprovals();
      if (turn.timedOut) {
        this.emit({
          type: 'turn.error',
          turnId: turn.turnId,
          code: 'provider',
          message: `${CLI_NAME}가 장시간 완료 응답을 보내지 않아 턴을 정리했습니다.`,
          retryable: true,
          gateRule: null,
        });
      } else {
        this.emit({
          type: 'turn.completed',
          turnId: turn.turnId,
          stopReason: 'interrupted',
          usage: turn.lastUsage,
        });
      }
    }, graceMs);
  }

  async interrupt(): Promise<void> {
    if (this.exited || this.rpc === null || this.threadId === null) return;
    if (this.activeTurn === null) {
      if (this.startingTurn) this.interruptPendingBeforeStart = true;
      return;
    }
    const turn = this.activeTurn;
    turn.interruptRequested = true;
    this.pauseTurnIdleTimer(turn);
    this.armInterruptGraceTimer(turn);
    // 열린 승인은 모두 취소로 닫는다.
    for (const entry of [...this.openApprovals.values()]) {
      this.openApprovals.delete(entry.approvalId);
      if (entry.toolCallId !== null) turn.declinedToolIds.add(entry.toolCallId);
      this.rpc.respond(entry.rpcId, { decision: 'cancel' });
      this.emit({ type: 'approval.resolved', turnId: entry.turnId, approvalId: entry.approvalId, outcome: 'cancel' });
    }
    try {
      await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: turn.turnId }, this.timeouts.controlMs);
    } catch (error) {
      this.log('warn', 'Codex turn/interrupt 실패', { message: safeErrorText(errorMessage(error)) });
    }
  }

  async decideApproval(approvalId: string, decision: ApprovalDecision, origin: ApprovalOrigin): Promise<boolean> {
    if (!approvalOriginAllowed(origin, this.permissionMode, decision)) return false;
    if (this.exited || this.rpc === null) return false;
    const entry = this.openApprovals.get(approvalId);
    if (!entry) return false;
    if (!entry.allowed.includes(decision)) return false;

    const wireDecision =
      decision === 'allow-once'
        ? 'accept'
        : decision === 'allow-session'
          ? 'acceptForSession'
          : decision === 'cancel'
            ? 'cancel'
            : entry.denyWireDecision;

    const sent = this.rpc.respond(entry.rpcId, { decision: wireDecision });
    if (!sent) return false;
    this.openApprovals.delete(approvalId);
    if ((decision === 'deny' || decision === 'cancel') && entry.toolCallId !== null && this.activeTurn !== null) {
      this.activeTurn.declinedToolIds.add(entry.toolCallId);
    }
    this.emit({
      type: 'approval.resolved',
      turnId: entry.turnId,
      approvalId: entry.approvalId,
      outcome: decision,
    });
    if (this.openApprovals.size === 0 && this.activeTurn !== null) {
      this.refreshTurnIdleTimer(this.activeTurn);
    }
    return true;
  }

  async setModel(selection: ModelSelection, approval: ModelChangeApproval): Promise<boolean> {
    if (this.exited || !this.started) return false;
    const next = validateSelection(selection);
    if (next === null) return false;
    const current: ModelSelection | null = this.currentModel === null ? null : { model: this.currentModel, effort: this.currentEffort };
    const upgrade =
      current === null
        ? isHighCostSelection(next, HIGH_COST_RULES.codex, SUPPORTED_EFFORTS.codex)
        : isHighCostUpgrade(current, next, HIGH_COST_RULES.codex, SUPPORTED_EFFORTS.codex);
    if (upgrade && approval !== 'user-click') {
      throw new ProtocolDriverError('HIGH_COST_APPROVAL_REQUIRED', '초고비용 Codex 모델·추론 수준 승격은 사용자 클릭 승인이 필요합니다(G-19).', 'G-19');
    }
    this.currentModel = next.model;
    this.currentEffort = next.effort;
    return true;
  }

  async setPermissionMode(mode: ChatPermissionMode): Promise<boolean> {
    if (this.exited || !this.started) return false;
    this.permissionMode = validatePermissionMode(mode);
    return true;
  }

  async compactContext(): Promise<{ readonly ok: boolean; readonly error?: string }> {
    if (this.exited || !this.started || this.rpc === null || this.threadId === null) return { ok: false, error: 'not-started' };
    if (this.activeTurn !== null || this.startingTurn || this.compacting !== null || this.openApprovals.size > 0) {
      return { ok: false, error: this.openApprovals.size > 0 ? 'awaiting-approval' : 'busy' };
    }
    const waiter = new Promise<{ readonly ok: boolean; readonly error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        if (this.compacting !== null) {
          this.compacting = null;
          resolve({ ok: false, error: 'timeout' });
        }
      }, this.timeouts.compactMs ?? DEFAULT_COMPACT_TIMEOUT_MS);
      this.compacting = { resolve, emitted: false, preTokens: this.lastContextUsed, timer };
    });
    try {
      await this.rpc.request('thread/compact/start', { threadId: this.threadId }, this.timeouts.controlMs);
      return await waiter;
    } catch (error) {
      this.settleCompact(false, null, error instanceof Error ? error.message : 'compact-failed');
      return { ok: false, error: 'rpc-failed' };
    }
  }

  private settleCompact(ok: boolean, postTokens: number | null, error?: string): boolean {
    const compacting = this.compacting;
    if (compacting === null) return false;
    this.compacting = null;
    clearTimeout(compacting.timer);
    if (ok && !compacting.emitted) {
      compacting.emitted = true;
      this.emit({ type: 'context.compacted', trigger: 'manual', preTokens: compacting.preTokens, postTokens });
    }
    compacting.resolve(ok ? { ok: true } : { ok: false, ...(error === undefined ? {} : { error }) });
    return true;
  }

  async close(reason: SessionExitReason): Promise<void> {
    if (this.exited) return;
    this.closeReason = reason;
    this.rpc?.close(`세션 종료(${reason})`);
    if (this.runner) {
      await this.runner.close();
    } else {
      this.finalizeExit({ code: null, signal: null, forced: false, spawnError: null });
    }
  }

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    if (this.bus) return this.bus.on(listener);
    this.preListeners.push(listener);
    return () => {
      const idx = this.preListeners.indexOf(listener);
      if (idx >= 0) this.preListeners.splice(idx, 1);
    };
  }

  private ensureBus(sessionId: string): ChatEventBus {
    if (this.bus) return this.bus;
    const bus = new ChatEventBus({ sessionId, now: this.now });
    for (const listener of this.preListeners.splice(0)) bus.on(listener);
    this.bus = bus;
    return bus;
  }

  private emit(input: ChatEventInput): void {
    this.bus?.emit(input);
  }

  private log(level: DriverLogEntry['level'], message: string, detail?: DriverLogEntry['detail']): void {
    this.deps.log?.({ level, message, ...(detail === undefined ? {} : { detail }) });
  }

  private appendStderr(chunk: Uint8Array): void {
    const text = this.stderrDecoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (text === '') return;
    this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_CHARS);
  }

  private stderrLastLine(): string {
    const tail = (this.stderrTail + this.stderrDecoder.end()).trim();
    if (tail === '') return '';
    const last = tail.split(/\r?\n/).reverse().find((line) => line.trim() !== '') ?? '';
    return truncateChars(redactEmails(last.trim()), STDERR_SUMMARY_CHARS);
  }

  private async abortHandshake(error: unknown): Promise<never> {
    const msg = safeErrorText(errorMessage(error));
    this.emit({
      type: 'turn.error',
      turnId: null,
      code: 'protocol',
      message: `Codex 핸드셰이크 실패: ${msg}`,
      retryable: false,
      gateRule: 'G-17',
    });
    this.closeReason = 'crash';
    this.rpc?.close('핸드셰이크 실패');
    if (this.runner) await this.runner.close();
    else this.finalizeExit({ code: null, signal: null, forced: false, spawnError: null });
    throw new ProtocolDriverError('HANDSHAKE_FAILED', `Codex 핸드셰이크 실패: ${msg}`, 'G-17');
  }

  private handleInboundRequest(inbound: JsonRpcInboundRequest): void {
    const params = rec(inbound.params) ?? {};
    const isApprovalMethod =
      inbound.method === 'item/commandExecution/requestApproval' ||
      inbound.method === 'item/fileChange/requestApproval' ||
      inbound.method === 'item/permissions/requestApproval' ||
      inbound.method === 'execCommandApproval' ||
      inbound.method === 'applyPatchApproval';

    if (!isApprovalMethod) {
      this.rpc?.respondError(inbound.id, JSONRPC_ERROR.methodNotFound, `Unsupported server request: ${inbound.method}`);
      return;
    }

    if (this.activeTurn === null) {
      this.rpc?.respond(inbound.id, { decision: 'decline' });
      return;
    }

    const approvalId = String(inbound.id);
    const toolCallId = str(params['itemId']) ?? str(params['callId']);
    const command = commandText(params['command']);
    const reason = str(params['reason']);
    const cwd = str(params['cwd']);
    const changes = extractFileChanges(params);
    const kind: ApprovalKind =
      inbound.method.includes('fileChange') || inbound.method === 'applyPatchApproval'
        ? 'file-change'
        : inbound.method.includes('permissions')
          ? 'permissions'
          : 'command';
    const toolName = kind === 'file-change' ? 'fileChange' : kind === 'permissions' ? 'permissions' : 'commandExecution';
    const title = oneLine(command ?? changes[0]?.path ?? reason ?? toolName);
    const detailLines = [command ? `명령: ${command}` : null, cwd ? `경로: ${cwd}` : null, reason ? `사유: ${reason}` : null].filter(
      (line): line is string => line !== null,
    );
    const { allowed, denyWireDecision } = parseAvailableDecisions(params['availableDecisions']);
    if (headDelegationDenial(this.deps, toolName, params, kind === 'command' ? 'execute' : 'edit', command) !== null) {
      // 사용자 카드를 열지 않고 거절한다. 모델은 거절 결과를 받고 같은 턴에서 지시서 발행으로 이어간다.
      this.rpc?.respond(inbound.id, { decision: denyWireDecision });
      if (toolCallId !== null) this.activeTurn.declinedToolIds.add(toolCallId);
      this.emitDelegationNotice();
      return;
    }
    const gateRules = approvalGateRules({
      kind: kind === 'file-change' ? 'edit' : 'execute',
      command,
      paths: changes.map((c) => c.path),
      // TASK-141(DEC-211): 파일 편집은 대상 경로로만 판정한다(모델이 붙인 사유 문장에 든 명령 문구가 `G-05`·`G-09`로 오탐돼 카드가 강제로 열리지 않게). 명령·권한 요청의 사유 판정은 그대로다.
      text: kind === 'file-change' ? null : reason,
    });

    this.openApprovals.set(approvalId, {
      approvalId,
      rpcId: inbound.id,
      toolCallId,
      turnId: this.activeTurn.turnId,
      allowed,
      denyWireDecision,
    });
    this.pauseTurnIdleTimer(this.activeTurn);

    this.emit({
      type: 'approval.requested',
      turnId: this.activeTurn.turnId,
      approvalId,
      toolCallId,
      toolName,
      kind,
      title,
      detail: limitApprovalDetail(redactEmails(detailLines.join('\n'))),
      changes,
      allowed,
      gateRules,
    });
  }

  private emitDelegationNotice(): void {
    this.emit({
      type: 'session.notice',
      level: 'warning',
      code: 'other',
      text: 'Head가 다른 AI를 셸로 직접 실행하려고 해 막았습니다. 실무 작업은 지시서로 Body 세션에 배정합니다.',
      gateRule: null,
    });
  }

  private handleNotification(notification: JsonRpcNotification): void {
    const params = rec(notification.params) ?? {};
    const turnId = this.activeTurn?.turnId ?? str(params['turnId']);
    if (this.activeTurn !== null && notification.method !== 'turn/completed') {
      this.refreshTurnIdleTimer(this.activeTurn);
    }

    switch (notification.method) {
      case 'item/started': {
        const item = rec(params['item']);
        if (!item || turnId === null) return;
        const type = str(item['type']);
        const itemId = str(item['id']) ?? this.newId();
        if (type === 'commandExecution' || type === 'fileChange' || type === 'mcpToolCall' || type === 'webSearch' || type === 'imageGeneration') {
          const kind = mapToolKind(type);
          const command = str(item['command']);
          const changes = extractFileChanges(item);
          const title = oneLine(command ?? changes[0]?.path ?? str(item['query']) ?? type);
          const input = command ?? stringifyForDisplay(item['arguments'] ?? item['input'] ?? item['query'] ?? '');
          // 승인 요청이 오지 않는 전체 접근 모드에서는 실행 시작을 보고 막는다(샌드박스 모드는 네트워크가 막혀 있다).
          if (type === 'commandExecution' && this.activeTurn !== null && !this.activeTurn.interruptRequested
            && sandboxForMode(this.permissionMode, this.sandboxReady).sandbox === 'danger-full-access'
            && headDelegationDenial(this.deps, type, item, 'execute', commandText(item['command'])) !== null) {
            this.emitDelegationNotice();
            void this.interrupt();
          }
          this.emit({
            type: 'tool.started',
            turnId,
            toolCallId: itemId,
            kind,
            name: type,
            title,
            input: limitToolInput(input),
            paths: changes.map((c) => c.path),
            parentToolCallId: null,
            subagentLabel: null,
          });
        }
        return;
      }

      case 'item/agentMessage/delta': {
        if (turnId === null) return;
        const delta = typeof params['delta'] === 'string' ? params['delta'] : null;
        if (delta === null || delta === '') return;
        const messageId = str(params['itemId']) ?? 'agent-message';
        this.emit({ type: 'text.delta', turnId, messageId, delta });
        return;
      }

      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        if (turnId === null) return;
        const delta = typeof params['delta'] === 'string' ? params['delta'] : null;
        if (delta === null || delta === '') return;
        const messageId = str(params['itemId']) ?? 'reasoning';
        this.emit({
          type: 'thinking.delta',
          turnId,
          messageId,
          delta,
          summarized: notification.method === 'item/reasoning/summaryTextDelta',
          estimatedTokens: null,
        });
        return;
      }

      case 'item/commandExecution/outputDelta': {
        if (turnId === null) return;
        const delta = typeof params['delta'] === 'string' ? params['delta'] : null;
        const toolCallId = str(params['itemId']);
        if (delta === null || delta === '' || toolCallId === null) return;
        this.emit({ type: 'tool.delta', turnId, toolCallId, stream: 'output', delta });
        return;
      }

      case 'item/completed': {
        const item = rec(params['item']);
        if (!item) return;
        if (str(item['type']) === 'contextCompaction') {
          this.settleCompact(true, num(item['tokenCount']) ?? this.lastContextUsed);
          return;
        }
        if (turnId === null) return;
        const type = str(item['type']);
        const itemId = str(item['id']) ?? this.newId();
        if (type === 'commandExecution' || type === 'fileChange' || type === 'mcpToolCall' || type === 'webSearch' || type === 'imageGeneration') {
          const changes = extractFileChanges(item);
          const rawStatus = str(item['status']);
          const declinedByDriver = this.activeTurn?.declinedToolIds.has(itemId) === true;
          const status: ToolStatus =
            declinedByDriver || rawStatus === 'declined' ? 'declined' : rawStatus === 'failed' ? 'failed' : 'completed';
          const output = str(item['output']) ?? str(item['aggregatedOutput']) ?? '';
          this.emit({
            type: 'tool.completed',
            turnId,
            toolCallId: itemId,
            status,
            output: limitToolOutput(output),
            exitCode: num(item['exitCode']),
            changes,
          });
          if (type === 'imageGeneration') {
            const imgPath = str(item['path']) ?? str(item['outputPath']);
            if (imgPath !== null) {
              this.emit({
                type: 'media.generated',
                turnId,
                mediaId: itemId,
                kind: 'image',
                path: imgPath,
                mime: str(item['mimeType']),
                toolCallId: itemId,
                origin: 'provider-event',
              });
            }
          }
        }
        return;
      }

      case 'thread/tokenUsage/updated': {
        const usageObj = rec(params['tokenUsage']);
        if (!usageObj) return;
        const newTotals = readTotals(usageObj['total']);
        if (!newTotals) return;
        const lastObj = readTotals(usageObj['last']);
        const contextSize = num(usageObj['modelContextWindow']);
        this.threadTotalUsage = newTotals;
        const baseline = this.activeTurn?.startTotals ?? ZERO_TOTALS;
        const usage = diffTurnUsage(newTotals, baseline, lastObj?.totalTokens ?? null, contextSize);
        if (this.activeTurn) this.activeTurn.lastUsage = usage;
        if (usage.contextUsed !== null) this.lastContextUsed = usage.contextUsed;
        this.emit({
          type: 'usage.updated',
          turnId: this.activeTurn?.turnId ?? null,
          usage,
        });
        return;
      }

      case 'serverRequest/resolved': {
        const reqId = params['requestId'];
        if (reqId === undefined || reqId === null) return;
        const key = String(reqId);
        const entry = this.openApprovals.get(key);
        if (entry) {
          this.openApprovals.delete(key);
          this.emit({ type: 'approval.resolved', turnId: entry.turnId, approvalId: entry.approvalId, outcome: 'expired' });
          if (this.openApprovals.size === 0 && this.activeTurn !== null) {
            this.refreshTurnIdleTimer(this.activeTurn);
          }
        }
        return;
      }

      case 'turn/completed': {
        const turnObj = rec(params['turn']) ?? {};
        const notifTurnId = str(turnObj['id']) ?? str(params['turnId']);
        if (this.activeTurn !== null && notifTurnId !== null && notifTurnId !== this.activeTurn.turnId) {
          return;
        }
        const active = this.activeTurn;
        if (active !== null) this.clearTurnTimers(active);
        const completedTurnId = active?.turnId ?? notifTurnId ?? this.newId();
        const usage = active?.lastUsage ?? null;
        this.activeTurn = null;
        this.expireOpenApprovals();

        const status = str(turnObj['status']);
        if (status === 'failed') {
          const errObj = rec(turnObj['error']);
          const rawMsg = str(errObj?.['message']) ?? 'Codex 턴이 실패했습니다.';
          const codexErrorInfo = str(errObj?.['codexErrorInfo']) ?? '';
          const classified =
            codexErrorInfo === 'usageLimitExceeded'
              ? { code: 'quota' as const, retryable: false, gateRule: 'G-16' as const }
              : classifyTurnError(`${codexErrorInfo} ${rawMsg}`);
          this.emit({
            type: 'turn.error',
            turnId: completedTurnId,
            code: classified.code,
            message: safeErrorText(rawMsg),
            retryable: classified.retryable,
            gateRule: classified.gateRule,
          });
          return;
        }

        const stopReason: TurnStopReason = status === 'interrupted' ? 'interrupted' : 'end_turn';
        this.emit({
          type: 'turn.completed',
          turnId: completedTurnId,
          stopReason,
          usage,
        });
        return;
      }
    }
  }

  private expireOpenApprovals(): void {
    for (const entry of [...this.openApprovals.values()]) {
      this.openApprovals.delete(entry.approvalId);
      this.emit({ type: 'approval.resolved', turnId: entry.turnId, approvalId: entry.approvalId, outcome: 'expired' });
    }
  }

  private handleExit(exit: ProcessExit): void {
    this.framer?.end();
    this.rpc?.close('프로세스 종료');
    this.finalizeExit(exit);
  }

  private finalizeExit(exit: ProcessExit): void {
    if (this.exited) return;
    this.exited = true;
    this.settleCompact(false, null, 'exited');
    this.expireOpenApprovals();
    const pendingTurn = this.activeTurn;
    if (pendingTurn !== null) this.clearTurnTimers(pendingTurn);
    this.activeTurn = null;
    this.startingTurn = false;
    this.interruptPendingBeforeStart = false;
    const reason: SessionExitReason = this.closeReason ?? 'crash';

    if (pendingTurn !== null) {
      if (reason === 'crash') {
        const tail = this.stderrLastLine();
        const msg = tail ? `Codex 프로세스가 예기치 않게 종료되었습니다: ${tail}` : 'Codex 프로세스가 예기치 않게 종료되었습니다.';
        this.emit({
          type: 'turn.error',
          turnId: pendingTurn.turnId,
          code: 'provider',
          message: msg,
          retryable: true,
          gateRule: null,
        });
      } else {
        this.emit({
          type: 'turn.completed',
          turnId: pendingTurn.turnId,
          stopReason: 'interrupted',
          usage: pendingTurn.lastUsage,
        });
      }
    }

    this.emit({
      type: 'session.exited',
      reason,
      exitCode: exit.code,
      signal: exit.signal,
    });
  }
}
