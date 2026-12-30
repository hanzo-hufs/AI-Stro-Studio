/**
 * grok-acp 드라이버 — Grok Build(`grok agent … stdio`, ACP JSON-RPC 2.0)를 C-07 `ProtocolSessionDriver`와 같은 모양으로 감싼다(TASK-154, DEC-137·DEC-191·DEC-194·DEC-219·DEC-234).
 *
 * 핵심 보안 원칙(fail-closed)
 * - Grok ACP는 자체 `request_permission` 없이 쓰기를 실행할 수 있다(DEC-137). 그래서 프로세스를 띄우기 **전에** `main/grok`의 로컬 승인 브리지(`127.0.0.1:0` · 세션별 Bearer 토큰)를 먼저 열고,
 *   격리 `GROK_HOME` 프로필(`failClosed` `PreToolUse` 훅 설정 + 의존성 없는 훅 `.cjs`)을 만든 뒤에만 Grok을 띄운다. 어느 단계든 실패하면 열어 둔 브리지·프로세스를 모두 닫고 Grok은 띄우지 않는다.
 * - 훅 브리지로 올라온 도구 호출은 기존 `triageApproval`(= `proactive-policy`)을 100% 그대로 거친다(`main/grok/hook-bridge.ts`). 자동 허용이 아닌 건은 표준 `approval.requested`로 올리고,
 *   `decideApproval`의 결정으로만 훅에 허용/거부를 답한다. 중단·종료·시간 초과·프로세스 종료는 모두 거부(fail-closed)다.
 * - 이 드라이버는 사용자 `~/.grok`을 읽거나 쓰지 않는다(격리 프로필만). 인증 정보는 복사하지 않는다(격리 프로필 최초 1회 로그인은 `GROK_LOGIN_HINT`).
 *
 * 타입 메모: TASK-156(C-01 1.6.0 · C-07 1.8.0)에서 `CliId`·`ProtocolEngineId`가 `'grok'`·`'grok-acp'`를 담게 되어, TASK-154의 임시 단언과 로컬 능력표를 없애고
 * 이 클래스는 `ProtocolSessionDriver`를 그대로 구현한다(`GrokSessionDriver`·`GrokLaunchSpec`은 호환 별칭).
 */

import { publishAvailableModels, type ProviderModelListener } from '../../models/provider-probes';
import { randomUUID } from 'node:crypto';
import { readFile as readFileFromDisk } from 'node:fs/promises';
import path from 'node:path';
import {
  GROK_CLI_ID, GROK_EFFORTS, GROK_HIGH_COST_RULE, GROK_MODELS,
  type ModelSelection,
} from '../../../../contracts/cli-adapter';
import {
  DRIVER_CAPABILITIES,
  PROTOCOL_BASE_ARGS,
  type ApprovalDecision,
  type ApprovalKind,
  type ApprovalOrigin,
  type ApprovalRequestedEvent,
  type ChatPathAttachment,
  type ChatPermissionMode,
  type DriverCapabilities,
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
import { assertModelName, isHighCostUpgrade } from '../../adapters/common';
import { triageApproval, type ApprovalTriage } from '../../failover/approval-triage';
import {
  buildGrokLaunchEnv, ensureGrokProfile, startGrokHookBridge,
  type GrokApprovalDecision, type GrokHookBridge, type GrokHookBridgeOptions, type GrokProfile, type GrokProfileOptions,
} from '../../grok';
import { attachmentReferenceText, isPathInputPart, pathAttachmentMeta } from '../core/attachment-reference';
import { ProtocolDriverError, classifyTurnError, type DriverLogger } from '../core/errors';
import { ChatEventBus } from '../core/event-bus';
import { approvalGateRules } from '../core/gate-patterns';
import { JsonRpcClient, JsonRpcError, type JsonRpcId, type JsonRpcInboundRequest, type JsonRpcNotification } from '../core/jsonrpc-client';
import { headDelegationDenial } from './head-delegation-guard';
import { createNdjsonJsonReader } from '../core/ndjson-framer';
import { ProcessRunner, createLaunchEnv, resolveSpawnTarget, type ProcessExit, type ProcessTreeKiller, type SpawnLike } from '../core/process-runner';
import { limitApprovalDetail, limitDiff, limitToolInput, limitToolOutput, redactEmails, stringifyForDisplay, truncateChars } from '../core/truncate';
import { checkCliVersion, versionGateEvent, versionGateMessage } from '../core/version-guard';
import { LEASE_ENV, LEASE_SESSION_ENV } from '../../computer-use/types';
import { redactSecrets } from '../../shutdown/mask';

export const GROK_ENGINE = 'grok-acp' as const;
export const GROK_BACKGROUND_TASK_NOTICE = '백그라운드 작업이 계속 진행 중입니다. 완료되면 자동으로 이어서 보고합니다.';
/** `grok` 실행 인자 기본값(계약 `PROTOCOL_BASE_ARGS['grok-acp']`, TASK-115 설계 메모: ACP 표준 입출력). 실행 파일 경로·인자는 `deps.args`로 바꿀 수 있다. */
export const GROK_ACP_BASE_ARGS: readonly string[] = PROTOCOL_BASE_ARGS[GROK_ENGINE];
export const GROK_SUPPORTED_VERSIONS = '>=0.0.1 <4.0.0';
const ACP_PROTOCOL_VERSION = 1;
const PROMPT_IDLE_MS = 10 * 60_000;
const PROMPT_MAX_MS = 90 * 60_000;
const CANCEL_GRACE_MS = 5_000;
const CANCEL_EXPIRED = Symbol('grok-cancel-expired');
const STDERR_TAIL_CHARS = 2_000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const HEAD_DELEGATION_BLOCKED = 'Head가 다른 AI나 쓰기 하위 에이전트에 직접 맡기려고 해 막았습니다. 실무 작업은 지시서로 Body 세션에 배정합니다.';

/** 훅 승인 본문(`이름: 값` 줄)에서 하위 에이전트 판정에 쓰는 값만 되찾는다. 값이 서로 다르면 읽기 전용으로 보지 않는다. */
function hookDelegationInput(detail: string): Record<string, unknown> {
  const types = new Set([...detail.matchAll(/^(?:subagent_type|TypeName|type): *(.*)$/gm)].map((match) => match[1]!.trim()));
  const type = types.size === 1 ? [...types][0] : undefined;
  return {
    ...(type === undefined ? {} : { subagent_type: type, TypeName: type }),
    ...(/^run_in_background: *true\s*$/m.test(detail) ? { run_in_background: true } : {}),
  };
}

function approvalOriginAllowed(origin: ApprovalOrigin, mode: ChatPermissionMode, decision: ApprovalDecision): boolean {
  if (origin === 'user-click') return true;
  if (origin === 'full-access' && mode === 'full-access' && decision === 'allow-once') return true;
  if (origin === 'custom-permission' && mode === 'custom' && decision === 'allow-once') return true;
  if (origin === 'proactive-policy' && (mode === 'proactive' || mode === 'full-access') && decision === 'allow-once') return true;
  if (origin === 'head-delegate' && (mode === 'proactive' || mode === 'full-access') && (decision === 'allow-once' || decision === 'deny')) return true;
  return false;
}

/**
 * 능력표: 계약 `DRIVER_CAPABILITIES['grok-acp']`(C-07 1.8.0, TASK-156)를 그대로 쓴다.
 * - 훅이 모든 도구를 가로채므로 `editApprovalInAskMode: 'asks'`다.
 * - 과거 대화는 앱 캐시로 복원하고 `session/load` 재생 이벤트는 쓰지 않는다(`historySource: 'none'`).
 */
export const GROK_DRIVER_CAPABILITIES: DriverCapabilities = DRIVER_CAPABILITIES[GROK_ENGINE];

/** TASK-154 호환 별칭 — 이제 `CliId`·`ProtocolEngineId`가 Grok을 담으므로 표준 타입과 같다. */
export type GrokLaunchSpec = ProtocolLaunchSpec;
export type GrokSessionDriver = ProtocolSessionDriver;

export interface GrokAcpDriverDeps {
  readonly sessionRole?: 'Head' | 'Body';
  readonly hasBodyRoles?: boolean;
  readonly onAvailableModels?: ProviderModelListener;
  /** `grok` 실행 파일. */
  readonly command: string;
  readonly args?: readonly string[];
  readonly probeVersion: () => Promise<string | null>;
  /** 격리 프로필(`GROK_HOME`) 폴더(보통 `userData/grok-profile`). 사용자 `~/.grok`·홈은 `ensureGrokProfile`이 거부한다. */
  readonly profileDir: string;
  readonly supportedVersions?: string;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly registryPathDirs?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly comSpec?: string;
  readonly spawn?: SpawnLike;
  readonly killTree?: ProcessTreeKiller;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly log?: DriverLogger;
  readonly readFile?: (filePath: string) => Promise<Uint8Array>;
  readonly timeouts?: {
    readonly handshakeMs?: number;
    readonly requestMs?: number;
    readonly loadMs?: number;
    readonly closeGraceMs?: number;
    readonly killWaitMs?: number;
    readonly compactMs?: number;
  };
  /** 훅 프로필 생성 옵션(훅을 실행할 Node 경로·대기 시간·시험용 홈). */
  readonly profile?: GrokProfileOptions;
  /** 승인 브리지 옵션 덮어쓰기(시험·운영 조정: 시간 제한·정책·파일 시스템). `workspaceRoot`·`requestUserDecision`·`permissionMode`는 드라이버가 정한다. */
  readonly bridge?: Partial<Omit<GrokHookBridgeOptions, 'workspaceRoot' | 'requestUserDecision' | 'permissionMode'>>;
  /** 긴급 정지(E-STOP) 상태 조회. true면 훅 요청은 모두 거부된다. */
  readonly isStopped?: () => boolean;
  /** 웹 조회로 오염된 세션인가(훅 요청 판정에 반영). */
  readonly isWebTainted?: () => boolean;
  /** 시험용 주입: 브리지·프로필 생성기. */
  readonly startBridge?: typeof startGrokHookBridge;
  /** DEC-312 2단계: Computer Use가 켜진 경우 `session/new`·`session/load`에 붙이는 ACP MCP 서버. */
  readonly mcpServers?: readonly { readonly name: string; readonly command: string; readonly args: readonly string[]; readonly env?: Readonly<Record<string, string>> }[];
  readonly ensureProfile?: typeof ensureGrokProfile;
}

type Json = Record<string, unknown>;

function rec(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

export function grokUpdateLooksLikeBackgroundTask(update: Readonly<Record<string, unknown>>): boolean {
  const status = str(update['status']);
  if (status !== null && status.toLowerCase() === 'running') return true;
  try {
    return JSON.stringify(update).includes('BackgroundTaskStarted');
  } catch {
    return false;
  }
}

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

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** 스트리밍 조각 전용: 공백·줄바꿈만 있는 조각도 본문이므로 버리지 않는다(`str`은 식별자용). */
function chunkText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function mapToolKind(raw: string | null): ToolKind {
  const lower = (raw ?? '').toLowerCase();
  if (lower.includes('read') || lower.includes('view')) return 'read';
  if (lower.includes('edit') || lower.includes('write') || lower.includes('patch') || lower.includes('create')) return 'edit';
  if (lower.includes('exec') || lower.includes('shell') || lower.includes('bash') || lower.includes('powershell') || lower.includes('command')) return 'execute';
  if (lower.includes('search') || lower.includes('grep') || lower.includes('glob') || lower.includes('find')) return 'search';
  if (lower.includes('fetch') || lower.includes('web') || lower.includes('url')) return 'fetch';
  if (lower.includes('mcp')) return 'mcp';
  if (lower.includes('agent') || lower.includes('subagent') || lower.includes('task')) return 'subagent';
  if (lower.includes('plan')) return 'plan';
  return 'other';
}

function mapApprovalKind(kind: ToolKind): ApprovalKind {
  if (kind === 'execute') return 'command';
  if (kind === 'edit') return 'file-change';
  return 'tool';
}

function mapToolStatus(raw: string | null): ToolStatus | null {
  const lower = (raw ?? '').toLowerCase();
  if (lower === 'completed' || lower === 'done' || lower === 'succeeded') return 'completed';
  if (lower === 'failed' || lower === 'error') return 'failed';
  if (lower === 'declined' || lower === 'rejected' || lower === 'denied' || lower === 'cancelled' || lower === 'canceled') return 'declined';
  return null;
}

function mapStopReason(raw: string | null): TurnStopReason {
  const lower = (raw ?? '').toLowerCase();
  if (lower === 'end_turn' || lower === 'endturn' || lower === 'completed') return 'end_turn';
  if (lower === 'cancelled' || lower === 'canceled' || lower === 'interrupted') return 'interrupted';
  if (lower === 'max_tokens' || lower === 'maxtokens') return 'max_tokens';
  if (lower === 'refusal') return 'refusal';
  return 'other';
}

function parseUsage(raw: unknown): TurnUsage | null {
  const obj = rec(raw);
  if (!obj) return null;
  const inputTokens = num(obj['inputTokens'] ?? obj['input_tokens']);
  const outputTokens = num(obj['outputTokens'] ?? obj['output_tokens']);
  const cachedInputTokens = num(obj['cachedInputTokens'] ?? obj['cached_input_tokens'] ?? obj['cacheReadInputTokens']);
  const thinkingTokens = num(obj['thinkingTokens'] ?? obj['reasoning_tokens']);
  const contextUsed = num(obj['contextUsed'] ?? obj['used']);
  const contextSize = num(obj['contextSize'] ?? obj['size']);
  if (inputTokens === null && outputTokens === null && contextUsed === null) return null;
  return { inputTokens, outputTokens, cachedInputTokens, thinkingTokens, contextUsed, contextSize };
}

function mimeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

/** 훅 브리지(`PreToolUse`)가 기다리는 승인과, Grok이 직접 보낸 `session/request_permission`(있다면)을 같은 표로 관리한다. */
type PendingApproval =
  | {
    readonly via: 'hook';
    readonly turnId: string;
    readonly allowed: readonly ApprovalDecision[];
    readonly settle: (decision: GrokApprovalDecision) => void;
    readonly detach: () => void;
  }
  | {
    readonly via: 'acp';
    readonly turnId: string;
    readonly allowed: readonly ApprovalDecision[];
    readonly rpcId: JsonRpcId;
    readonly options: ReadonlyArray<{ readonly optionId: string; readonly kind: string }>;
  };

interface ActivePrompt {
  readonly turnId: string;
  readonly expireCancel: () => void;
  /** 문맥 압축(`/compact`) 프롬프트: 턴 이벤트(`turn.completed`·`turn.error`)를 내지 않는다. */
  readonly compact?: true;
  idleTimer?: ReturnType<typeof setTimeout>;
  maxTimer?: ReturnType<typeof setTimeout>;
  cancelTimer?: ReturnType<typeof setTimeout>;
  stop?: 'interrupt' | 'idle' | 'limit';
}

export class GrokAcpDriver implements GrokSessionDriver {
  readonly cli = GROK_CLI_ID;
  readonly engine = GROK_ENGINE;
  readonly capabilities = GROK_DRIVER_CAPABILITIES;
  readonly supportedVersions: string;

  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly readFile: (filePath: string) => Promise<Uint8Array>;
  private readonly timeouts: { handshakeMs: number; requestMs: number; loadMs: number; closeGraceMs: number; killWaitMs: number; compactMs: number };

  private bus: ChatEventBus | null = null;
  private readonly earlyListeners = new Set<(event: NormalizedChatEvent) => void>();
  private runner: ProcessRunner | null = null;
  private rpc: JsonRpcClient | null = null;
  private bridge: GrokHookBridge | null = null;
  private cwd = '';
  private providerSessionId: string | null = null;
  private currentModel: string | null = GROK_MODELS[0];
  private currentEffort: string | null = null;
  private currentMode: ChatPermissionMode = 'ask';
  private pendingModel: string | null = null;
  private activeTurnId: string | null = null;
  private prompt: ActivePrompt | null = null;
  private cancelledBeforePrompt = false;
  private lastWriteAccepted = false;
  private activeMsgId = '';
  private activeThinkId = '';
  private started = false;
  private closed = false;
  private closing = false;
  private closeReason: SessionExitReason | null = null;
  private closePromise: Promise<void> | null = null;
  private configQueue: Promise<void> = Promise.resolve();
  private shutdownError: { readonly turnId: string; readonly error: unknown } | null = null;
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly activeTools = new Set<string>();
  private backgroundTaskActive = false;
  private appSessionId = '';
  private advertisedCommands: ProtocolSlashCommand[] = [];
  private lastContextUsed: number | null = null;
  private stderrTail = '';
  private compacting: {
    resolve: (result: { readonly ok: boolean; readonly error?: string }) => void;
    emitted: boolean;
    preTokens: number | null;
    timer: ReturnType<typeof setTimeout>;
    turnId: string;
  } | null = null;

  constructor(private readonly deps: GrokAcpDriverDeps) {
    this.platform = deps.platform ?? process.platform;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? randomUUID;
    this.readFile = deps.readFile ?? ((filePath) => readFileFromDisk(filePath));
    this.supportedVersions = deps.supportedVersions ?? GROK_SUPPORTED_VERSIONS;
    this.timeouts = {
      handshakeMs: deps.timeouts?.handshakeMs ?? 30_000,
      requestMs: deps.timeouts?.requestMs ?? 30_000,
      loadMs: deps.timeouts?.loadMs ?? 120_000,
      closeGraceMs: deps.timeouts?.closeGraceMs ?? 3_000,
      killWaitMs: deps.timeouts?.killWaitMs ?? 2_000,
      compactMs: deps.timeouts?.compactMs ?? 120_000,
    };
  }

  /** 실행 규격만 만든다(부작용 없음). 브리지 주소·토큰은 시작 때 만들어지므로 여기에는 없고, 격리 프로필 위치(`GROK_HOME`)만 들어 있다. */
  launchSpec(request: DriverStartRequest): GrokLaunchSpec {
    const env = createLaunchEnv(this.deps.baseEnv ?? process.env, this.deps.registryPathDirs ?? [], this.platform);
    const comSpec = this.deps.comSpec ?? env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe';
    const target = resolveSpawnTarget(this.deps.command, this.deps.args ?? GROK_ACP_BASE_ARGS, this.platform, comSpec);
    return {
      engine: GROK_ENGINE,
      command: target.command,
      args: target.args,
      cwd: request.cwd,
      env: { ...env, ...this.isolationEnv(this.deps.profileDir) },
      stdio: 'pipe',
    };
  }

  /** 사용자 홈의 Grok·Claude 설정이 이 세션에 새어 들어오지 않게 하는 환경 변수(격리 프로필 안쪽을 가리킨다). */
  private isolationEnv(profileDir: string): Record<string, string> {
    return { GROK_HOME: profileDir, CLAUDE_CONFIG_DIR: path.join(profileDir, 'claude-config') };
  }

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    if (this.bus) return this.bus.on(listener);
    this.earlyListeners.add(listener);
    return () => { this.earlyListeners.delete(listener); };
  }

  private mcpServersForSession(): readonly { readonly name: string; readonly command: string; readonly args: readonly string[]; readonly env: readonly { readonly name: string; readonly value: string }[] }[] {
    // V2-FE-15: 세션 ID는 env로 넘기기 전에 형식을 검증한다(형식이 어긋나면 리스 식별자를 넣지 않는다).
    const sessionId = SESSION_ID_PATTERN.test(this.appSessionId) ? this.appSessionId : '';
    return (this.deps.mcpServers ?? []).map((server) => {
      const env = { ...(server.env ?? {}) };
      if (typeof env[LEASE_ENV] === 'string' && env[LEASE_ENV] !== '' && sessionId !== '') {
        env[LEASE_SESSION_ENV] = sessionId;
      }
      // ACP McpServerStdio 규격(grok 2.0.21 실측): `env`는 Record 객체가 아니라 `EnvVariable[]` (`[{ name, value }]`) 배열이어야 `-32602 Invalid params`가 발생하지 않는다.
      const envList = Object.entries(env).map(([name, value]) => ({ name, value }));
      return { name: server.name, command: server.command, args: [...server.args], env: envList };
    });
  }

  private emitBound(payload: { readonly cliVersion: string | null; readonly resumed: boolean; readonly model: string | null; readonly effort: string | null }): void {
    this.bus?.emit({
      type: 'session.bound',
      cli: GROK_CLI_ID,
      engine: GROK_ENGINE,
      cliVersion: payload.cliVersion,
      providerSessionId: this.providerSessionId,
      resumed: payload.resumed,
      model: payload.model,
      effort: payload.effort,
      permissionMode: this.currentMode,
    });
  }

  async start(request: DriverStartRequest): Promise<DriverStartResult> {
    if (this.started) throw new ProtocolDriverError('ALREADY_STARTED', 'grok-acp 세션이 이미 시작되었습니다.');
    // V2-FE-15: 앱 세션 ID 형식을 시작 전에 검증한다(프로세스·브리지를 열기 전에 거부).
    if (!SESSION_ID_PATTERN.test(request.sessionId)) {
      throw new ProtocolDriverError('INVALID_INPUT', 'Grok 세션 ID 형식이 올바르지 않습니다.');
    }
    this.started = true;
    this.cwd = request.cwd;
    this.currentMode = request.permissionMode ?? 'ask';
    this.pendingModel = request.selection?.model ?? null;
    this.currentEffort = request.selection?.effort ?? null;
    if (request.selection) assertModelName(request.selection.model);

    this.appSessionId = request.sessionId;
    this.bus = new ChatEventBus({ sessionId: request.sessionId, now: this.now });
    for (const listener of this.earlyListeners) this.bus.on(listener);
    this.earlyListeners.clear();

    // 버전 가드는 자원을 열기 전에 한다(막히면 브리지·프로세스를 만들지 않는다).
    const detectedVersion = await this.deps.probeVersion().catch(() => null);
    if (this.closeReason !== null || this.closed || this.closing) {
      await this.abortStart();
      throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Grok 시작 도중 세션이 종료되었습니다.', 'G-17');
    }
    const versionCheck = checkCliVersion(detectedVersion, this.supportedVersions);
    if (!versionCheck.ok) {
      this.bus.emit(versionGateEvent(versionCheck, 'Grok', this.supportedVersions));
      this.started = false;
      throw new ProtocolDriverError('VERSION_UNSUPPORTED', versionGateMessage(versionCheck, 'Grok', this.supportedVersions), 'G-17');
    }

    try {
      // ① 로컬 승인 브리지 → ② 격리 프로필 → ③ Grok 프로세스(환경 변수로 브리지 주소·토큰 전달). 하나라도 실패하거나 도중 종료되면 전부 닫는다(CRASH-A07).
      const bridge = await (this.deps.startBridge ?? startGrokHookBridge)(this.bridgeOptions(request));
      if (this.closeReason !== null || this.closed || this.closing) {
        await bridge.close().catch(() => undefined);
        throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Grok 시작 도중 세션이 종료되었습니다.', 'G-17');
      }
      this.bridge = bridge;

      const profile: GrokProfile = await (this.deps.ensureProfile ?? ensureGrokProfile)(this.deps.profileDir, this.deps.profile ?? {});
      if (this.closeReason !== null || this.closed || this.closing) {
        throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Grok 시작 도중 세션이 종료되었습니다.', 'G-17');
      }
      const spec = this.launchSpec(request);
      const env: Record<string, string> = {
        ...spec.env,
        ...this.isolationEnv(profile.profileDir),
        ...buildGrokLaunchEnv(profile, bridge, this.deps.profile?.hookTimeoutMs === undefined ? {} : { hookTimeoutMs: this.deps.profile.hookTimeoutMs }),
      };
      const framer = createNdjsonJsonReader({
        onMessage: (value) => this.rpc?.handleMessage(value),
        onError: (error) => this.deps.log?.({ level: 'warn', message: 'grok.malformed_json', detail: { kind: error.kind, chars: error.chars } }),
      });
      const runner = new ProcessRunner({
        command: spec.command,
        args: spec.args,
        cwd: spec.cwd,
        env,
        platform: this.platform,
        spawn: this.deps.spawn,
        killTree: this.deps.killTree,
        closeGraceMs: this.timeouts.closeGraceMs,
        killWaitMs: this.timeouts.killWaitMs,
        onStdout: (chunk) => framer.push(chunk),
        onStderr: (chunk) => {
          const raw = Buffer.from(chunk).toString('utf8');
          this.stderrTail = (this.stderrTail + raw).slice(-STDERR_TAIL_CHARS);
          const text = truncateChars(redactSecrets(redactEmails(raw.trim())), 300);
          if (text !== '') this.deps.log?.({ level: 'warn', message: 'grok.stderr', detail: { text } });
        },
        onExit: (exit) => this.handleProcessExit(exit),
      });
      const rpc = new JsonRpcClient({
        flavor: 'jsonrpc-2.0',
        defaultTimeoutMs: this.timeouts.requestMs,
        send: (line) => (this.lastWriteAccepted = this.runner?.write(line) ?? false),
        onNotification: (n) => this.handleNotification(n),
        onRequest: (req) => this.handleInboundRequest(req),
      });
      if (this.closeReason !== null || this.closed || this.closing) {
        throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Grok 시작 도중 세션이 종료되었습니다.', 'G-17');
      }
      this.runner = runner;
      this.rpc = rpc;
      runner.start();
      await rpc.request('initialize', { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} }, this.timeouts.handshakeMs);
      if (this.closeReason !== null || this.closed || this.closing) {
        throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Grok 시작 도중 세션이 종료되었습니다.', 'G-17');
      }

      let resumed = false;
      if (request.resume !== null && SESSION_ID_PATTERN.test(request.resume)) {
        try {
          await rpc.request('session/load', { sessionId: request.resume, cwd: request.cwd, mcpServers: this.mcpServersForSession() }, this.timeouts.loadMs);
          if (this.closeReason !== null || this.closed || this.closing) {
            throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Grok 시작 도중 세션이 종료되었습니다.', 'G-17');
          }
          this.providerSessionId = request.resume;
          resumed = true;
        } catch (err) {
          if (this.closeReason !== null || this.closed || this.closing) throw err;
          this.providerSessionId = null;
        }
      }

      this.emitBound({ cliVersion: versionCheck.version, resumed, model: this.pendingModel ?? this.currentModel, effort: this.currentEffort });
      return { providerSessionId: this.providerSessionId, resumed, model: this.pendingModel ?? this.currentModel, effort: this.currentEffort };
    } catch (error) {
      await this.abortStart();
      if (error instanceof ProtocolDriverError) throw error;
      throw new ProtocolDriverError('HANDSHAKE_FAILED', `Grok 세션을 시작하지 못했습니다: ${truncateChars(redactEmails(error instanceof Error ? error.message : String(error)), 200)}`, 'G-17');
    }
  }

  /** 시작 도중 실패: 이미 연 프로세스·브리지를 모두 닫는다(리소스 누수 0). */
  private async abortStart(): Promise<void> {
    this.closed = true;
    this.expireApprovals();
    this.rpc?.close('시작 실패');
    const runner = this.runner;
    const bridge = this.bridge;
    this.rpc = null;
    this.runner = null;
    this.bridge = null;
    await runner?.close().catch(() => undefined);
    await bridge?.close().catch(() => undefined);
  }

  private bridgeOptions(request: DriverStartRequest): GrokHookBridgeOptions {
    // 권한 모드는 세션 중에 바뀔 수 있어(`setPermissionMode`) 훅 요청마다 현재 값을 읽는다.
    const driver = this;
    // Head 대행이면 자동 승인될 도구까지 모두 드라이버로 올려 위임 여부를 먼저 본 뒤, 원래 권한 모드로 다시 판정한다.
    const guardDelegation = this.deps.sessionRole === 'Head' && this.deps.hasBodyRoles === true;
    return {
      workspaceRoot: request.cwd,
      get permissionMode() { return guardDelegation || driver.currentMode === 'custom' ? 'ask' : driver.currentMode; },
      isStopped: () => driver.closing || driver.closed || driver.deps.isStopped?.() === true,
      ...(this.deps.isWebTainted === undefined ? {} : { isWebTainted: this.deps.isWebTainted }),
      ...(this.deps.bridge ?? {}),
      newApprovalId: () => this.newId(),
      requestUserDecision: (event, triage, signal) => guardDelegation
        ? this.decideHeadHook(event, signal, request.cwd)
        : this.requestHookDecision(event, triage, signal),
      onDecision: (audit) => {
        this.deps.bridge?.onDecision?.(audit);
        this.deps.log?.({ level: 'info', message: 'grok.hook_decision', detail: { outcome: audit.outcome, route: audit.route, code: audit.code, kind: audit.kind } });
      },
    };
  }

  private async decideHeadHook(event: ApprovalRequestedEvent, signal: AbortSignal, workspaceRoot: string): Promise<GrokApprovalDecision> {
    if (headDelegationDenial(this.deps, event.toolName, hookDelegationInput(event.detail), event.kind === 'command' ? 'execute' : undefined, event.detail) !== null) {
      this.emitDelegationNotice();
      return { allow: false, reason: HEAD_DELEGATION_BLOCKED };
    }
    const triage = triageApproval({
      permissionMode: this.currentMode, event, workspaceRoot, cli: 'grok',
      stopped: this.closing || this.closed || this.deps.isStopped?.() === true,
      webTainted: this.deps.isWebTainted?.() ?? false,
      ...(this.deps.bridge?.policy === undefined ? {} : { policy: this.deps.bridge.policy }),
      ...(this.deps.bridge?.fileSystem === undefined ? {} : { fileSystem: this.deps.bridge.fileSystem }),
    });
    return triage.route === 'auto' ? { allow: true } : this.requestHookDecision(event, triage, signal);
  }

  private emitDelegationNotice(): void {
    this.bus?.emit({ type: 'session.notice', level: 'warning', code: 'other', text: HEAD_DELEGATION_BLOCKED, gateRule: null });
  }

  /**
   * 브리지가 `auto`가 아닌 도구 호출을 올렸다: 표준 `approval.requested`로 사용자에게 보이고 `decideApproval`을 기다린다.
   * 진행 중인 턴이 없거나 취소 중이면 즉시 거부한다. `signal`(훅 연결 끊김·브리지 닫힘·시간 초과)이 중단되면 거부하고 카드를 닫는다.
   */
  private requestHookDecision(event: ApprovalRequestedEvent, _triage: ApprovalTriage, signal: AbortSignal): Promise<GrokApprovalDecision> {
    const bus = this.bus;
    const prompt = this.prompt;
    if (!bus || !prompt || prompt.stop !== undefined || this.closed || this.closing) {
      return Promise.resolve({ allow: false, reason: '진행 중인 턴이 없어 거부했습니다.' });
    }
    this.refreshIdleDeadline(prompt);
    const approvalId = event.approvalId;
    const turnId = prompt.turnId;
    return new Promise<GrokApprovalDecision>((resolve) => {
      const onAbort = () => {
        if (this.pendingApprovals.get(approvalId)?.via !== 'hook') return;
        this.pendingApprovals.delete(approvalId);
        this.bus?.emit({ type: 'approval.resolved', turnId, approvalId, outcome: 'expired' });
        resolve({ allow: false, reason: '승인 대기가 끝나 거부했습니다.' });
      };
      this.pendingApprovals.set(approvalId, {
        via: 'hook',
        turnId,
        allowed: event.allowed,
        settle: resolve,
        detach: () => signal.removeEventListener('abort', onAbort),
      });
      signal.addEventListener('abort', onAbort, { once: true });
      bus.emit({
        type: 'approval.requested',
        turnId,
        approvalId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        kind: event.kind,
        title: event.title,
        detail: event.detail,
        changes: event.changes,
        allowed: event.allowed,
        gateRules: event.gateRules,
      });
      if (signal.aborted) onAbort();
    });
  }

  async loadHistory(): Promise<readonly NormalizedChatEvent[]> {
    return [];
  }

  async sendTurn(parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> {
    const rpc = this.rpc;
    if (!rpc || !this.bus || this.closed || this.closing) {
      return { accepted: false, reason: this.closed || this.closing ? 'exited' : 'not-started' };
    }
    if (this.activeTurnId !== null) return { accepted: false, reason: 'busy' };

    const promptBlocks: Record<string, unknown>[] = [];
    const attachments: { readonly kind: 'image'; readonly path: string }[] = [];
    const pathAttachments: ChatPathAttachment[] = [];
    const textChunks: string[] = [];
    for (const part of parts) {
      if (part.type === 'text') {
        if (part.text.trim() !== '') {
          promptBlocks.push({ type: 'text', text: part.text });
          textChunks.push(part.text);
        }
      } else if (isPathInputPart(part)) {
        // 파일·폴더는 내용을 읽지 않고 원본 경로 참조 문구만 모델 입력에 더한다(화면용 `text`에는 넣지 않는다).
        promptBlocks.push({ type: 'text', text: attachmentReferenceText(part) });
        pathAttachments.push(pathAttachmentMeta(part));
      } else {
        const bytes = await this.readFile(part.path);
        promptBlocks.push({ type: 'image', data: Buffer.from(bytes).toString('base64'), mimeType: mimeForPath(part.path) });
        attachments.push({ kind: 'image', path: part.path });
      }
    }
    if (promptBlocks.length === 0) return { accepted: false, reason: 'empty-input' };
    if (this.closed || this.closing) return { accepted: false, reason: 'exited' };
    if (this.activeTurnId !== null) return { accepted: false, reason: 'busy' };

    const turnId = this.newId();
    this.activeTurnId = turnId;
    this.cancelledBeforePrompt = false;
    this.stderrTail = '';
    this.activeMsgId = this.newId();
    this.activeThinkId = this.newId();

    try {
      if (this.providerSessionId === null) {
        const created = rec(await rpc.request('session/new', { cwd: this.cwd, mcpServers: this.mcpServersForSession() }, this.timeouts.requestMs));
        publishAvailableModels(this.deps.onAvailableModels, rec(created?.['models']));
        const sid = str(created?.['sessionId']) ?? str(created?.['id']);
        if (!sid || !SESSION_ID_PATTERN.test(sid)) throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Grok session/new 응답에 올바른 sessionId가 없습니다.', 'G-17');
        this.providerSessionId = sid;
        const reportedModel = str(rec(created?.['models'])?.['currentModelId']);
        if (reportedModel) this.currentModel = reportedModel;
        await this.applyPendingModel();
        this.emitBound({ cliVersion: null, resumed: false, model: this.currentModel, effort: this.currentEffort });
      }
      if (this.closed || this.closing || this.cancelledBeforePrompt) {
        return { accepted: false, reason: this.closed || this.closing ? 'exited' : 'busy' };
      }
      let expireCancel!: () => void;
      const cancelDeadline = new Promise<typeof CANCEL_EXPIRED>((resolve) => { expireCancel = () => resolve(CANCEL_EXPIRED); });
      const prompt: ActivePrompt = { turnId, expireCancel };
      this.prompt = prompt;
      this.bus.emit({ type: 'user.message', turnId, text: textChunks.join('\n'), origin, attachments, ...(pathAttachments.length > 0 ? { pathAttachments } : {}) });
      this.bus.emit({ type: 'turn.started', turnId, origin });
      const reply = rpc.request('session/prompt', { sessionId: this.providerSessionId, prompt: promptBlocks }, 0);
      const sent = this.lastWriteAccepted && !rpc.isClosed;
      if (sent) {
        this.refreshIdleDeadline(prompt);
        prompt.maxTimer = setTimeout(() => this.cancelPrompt(prompt, 'limit'), PROMPT_MAX_MS);
      }
      void this.finishPrompt(prompt, Promise.race([reply, cancelDeadline]));
      return sent ? { accepted: true, turnId } : { accepted: false, reason: 'exited' };
    } catch (error) {
      if (!this.closed && !this.closing) this.emitTurnError(turnId, error);
      return { accepted: false, reason: this.closed || this.closing ? 'exited' : 'not-started' };
    } finally {
      if (this.prompt === null && this.activeTurnId === turnId) this.activeTurnId = null;
    }
  }

  async interrupt(): Promise<void> {
    if (this.prompt) this.cancelPrompt(this.prompt, 'interrupt');
    else if (this.activeTurnId !== null) this.cancelledBeforePrompt = true;
    // 진행 중인 프롬프트가 없어도 남아 있는 승인(훅 대기)은 fail-closed로 거부한다.
    this.expireApprovals();
  }

  private refreshIdleDeadline(prompt: ActivePrompt): void {
    if (prompt.stop !== undefined) return;
    clearTimeout(prompt.idleTimer);
    prompt.idleTimer = setTimeout(() => this.cancelPrompt(prompt, 'idle'), PROMPT_IDLE_MS);
  }

  private cancelPrompt(prompt: ActivePrompt, reason: NonNullable<ActivePrompt['stop']>): void {
    if (this.prompt !== prompt || prompt.stop !== undefined) return;
    prompt.stop = reason;
    clearTimeout(prompt.idleTimer);
    clearTimeout(prompt.maxTimer);
    prompt.cancelTimer = setTimeout(prompt.expireCancel, CANCEL_GRACE_MS);
    this.rpc?.notify('session/cancel', { sessionId: this.providerSessionId });
    this.expireApprovals();
  }

  private async finishPrompt(prompt: ActivePrompt, outcome: Promise<unknown>): Promise<void> {
    const result = await outcome.then((value) => ({ value, error: null }), (error) => ({ value: null, error }));
    clearTimeout(prompt.idleTimer);
    clearTimeout(prompt.maxTimer);
    clearTimeout(prompt.cancelTimer);
    const backgroundPending = this.backgroundTaskActive || this.activeTools.size > 0;
    this.prompt = null;
    this.activeTurnId = null;
    this.activeTools.clear();
    this.backgroundTaskActive = false;
    this.expireApprovals();
    if (this.closed || this.closing) {
      this.settleCompact(prompt.turnId, false, null, 'exited');
      return;
    }
    if (prompt.compact) {
      const failed = result.value === CANCEL_EXPIRED || result.error !== null || prompt.stop !== undefined;
      const usage = parseUsage(rec(result.value)?.['usage']);
      if (usage?.contextUsed != null) this.lastContextUsed = usage.contextUsed;
      this.settleCompact(prompt.turnId, !failed, usage?.contextUsed ?? this.lastContextUsed, result.error instanceof Error ? result.error.message : 'compact-failed');
      // 종료 확인이 없는 연결은 재사용하지 않는다(시간 초과로 이미 결과를 돌려준 압축도 같다).
      if (result.value === CANCEL_EXPIRED) void this.close('crash').catch(() => undefined);
      return;
    }
    if (result.value === CANCEL_EXPIRED || prompt.stop === 'idle' || prompt.stop === 'limit' || (result.error !== null && prompt.stop !== 'interrupt')) {
      const error = prompt.stop === 'idle' ? new Error('Grok이 10분 동안 활동하지 않아 턴을 취소했습니다.')
        : prompt.stop === 'limit' ? new Error('Grok의 90분 턴 제한에 도달해 취소했습니다.')
        : result.error ?? new Error('Grok이 취소 후 종료 응답을 보내지 않았습니다.');
      // 종료 확인이 없는 연결은 재사용하지 않는다(뒤늦은 승인 요청이 다음 턴에 붙는 것을 막는다).
      if (result.value === CANCEL_EXPIRED) {
        this.shutdownError = { turnId: prompt.turnId, error };
        void this.close('crash').catch(() => undefined);
      } else this.emitTurnError(prompt.turnId, error);
    } else {
      const response = rec(result.value);
      const stopReason = prompt.stop === 'interrupt' ? 'interrupted' : mapStopReason(str(response?.['stopReason']));
      const usage = parseUsage(response?.['usage']);
      if (usage?.contextUsed != null) this.lastContextUsed = usage.contextUsed;
      if (backgroundPending) {
        this.bus?.emit({
          type: 'session.notice',
          level: 'info',
          code: 'other',
          text: GROK_BACKGROUND_TASK_NOTICE,
          gateRule: null,
        });
      }
      this.bus?.emit({ type: 'turn.completed', turnId: prompt.turnId, stopReason, usage });
    }
  }

  private emitTurnError(turnId: string, error: unknown): void {
    const message = truncateChars(redactEmails(error instanceof Error ? error.message : String(error)), 400);
    let classified = classifyTurnError(message);
    // ACP `AUTH_REQUIRED`(-32000)는 문구와 무관하게 로그인 문제다(한도 문구는 quota 유지 — agy-acp와 같은 규칙).
    if (error instanceof JsonRpcError && error.code === -32000 && classified.code !== 'quota') {
      classified = { code: 'auth', retryable: false, gateRule: 'G-16' };
    }
    this.bus?.emit({ type: 'turn.error', turnId, code: classified.code, message, retryable: classified.retryable, gateRule: classified.gateRule });
  }

  /** 프롬프트 도중 프로세스가 끝났다: stderr 꼬리로 원인을 분류해 `turn.error`를 낸다. */
  private emitCrashError(turnId: string, exit: ProcessExit): void {
    const lastLine = this.stderrTail.trim().split(/\r?\n/).pop() ?? '';
    const detail = truncateChars(redactSecrets(redactEmails(lastLine.trim())), 300);
    const found = classifyTurnError(this.stderrTail);
    const classified = found.code === 'unknown' ? { code: 'provider' as const, retryable: true, gateRule: null } : found;
    const cause = exit.spawnError ?? `종료 코드 ${exit.code ?? exit.signal ?? '알 수 없음'}`;
    const message = truncateChars(`Grok이 응답 도중 끝났습니다(${cause}).${detail === '' ? '' : ` ${detail}`}`, 400);
    this.bus?.emit({ type: 'turn.error', turnId, code: classified.code, message, retryable: classified.retryable, gateRule: classified.gateRule });
  }

  /** 열린 승인 전원을 거부한다(훅은 `allow:false`, ACP 요청은 `cancelled`) + `approval.resolved(expired)`로 카드를 닫는다. */
  private expireApprovals(): void {
    for (const [approvalId, entry] of [...this.pendingApprovals]) {
      this.pendingApprovals.delete(approvalId);
      if (entry.via === 'hook') {
        entry.detach();
        entry.settle({ allow: false, reason: '턴이 끝났거나 중단되어 거부했습니다.' });
      } else {
        this.rpc?.respond(entry.rpcId, { outcome: { outcome: 'cancelled' } });
      }
      this.bus?.emit({ type: 'approval.resolved', turnId: entry.turnId, approvalId, outcome: 'expired' });
    }
  }

  async decideApproval(approvalId: string, decision: ApprovalDecision, origin: ApprovalOrigin): Promise<boolean> {
    if (!approvalOriginAllowed(origin, this.currentMode, decision)) return false;
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending || this.prompt === null || this.prompt.stop !== undefined) return false;
    if (!pending.allowed.includes(decision)) return false;

    if (pending.via === 'hook') {
      this.pendingApprovals.delete(approvalId);
      pending.detach();
      const allow = decision === 'allow-once' || decision === 'allow-session';
      pending.settle(allow ? { allow: true } : { allow: false, reason: '사용자가 거부했습니다.' });
    } else {
      if (!this.rpc) return false;
      const pick = (kinds: readonly string[]) => pending.options.find((option) => kinds.some((kind) => option.kind.toLowerCase().includes(kind)));
      const chosen = decision === 'deny' ? pick(['reject_once', 'reject', 'deny']) : pick(decision === 'allow-session' ? ['allow_always', 'allow_once', 'allow'] : ['allow_once', 'allow']);
      this.pendingApprovals.delete(approvalId);
      this.rpc.respond(pending.rpcId, chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } });
    }
    this.bus?.emit({ type: 'approval.resolved', turnId: pending.turnId, approvalId, outcome: decision, decidedBy: origin });
    return true;
  }

  async setModel(selection: ModelSelection, approval: ModelChangeApproval): Promise<boolean> {
    assertModelName(selection.model);
    const from: ModelSelection = { model: this.currentModel ?? GROK_MODELS[0], effort: this.currentEffort };
    if (isHighCostUpgrade(from, selection, GROK_HIGH_COST_RULE, GROK_EFFORTS) && approval !== 'user-click') {
      throw new ProtocolDriverError('HIGH_COST_APPROVAL_REQUIRED', 'G-19: 초고비용 모델 승격은 사용자 승인이 필요합니다.', 'G-19');
    }
    this.pendingModel = selection.model;
    this.currentEffort = selection.effort;
    // 대화가 이미 만들어진 뒤의 모델 전환은 프로세스를 다시 띄워 resume하는 쪽(호출자)에 맡긴다. 대화 전이면 첫 입력 때 적용한다.
    return this.providerSessionId === null;
  }

  async setPermissionMode(mode: ChatPermissionMode): Promise<boolean> {
    // 훅 브리지가 요청마다 현재 모드를 읽으므로 ACP 호출 없이 바로 반영된다.
    this.currentMode = mode;
    return true;
  }

  async compactContext(instructions?: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    if (this.closed || this.closing) return { ok: false, error: 'exited' };
    const rpc = this.rpc;
    const sessionId = this.providerSessionId;
    if (!rpc || sessionId === null) return { ok: false, error: 'not-started' };
    if (this.prompt !== null || this.activeTurnId !== null || this.pendingApprovals.size > 0 || this.compacting !== null) {
      return { ok: false, error: this.pendingApprovals.size > 0 ? 'awaiting-approval' : 'busy' };
    }
    const advertised = this.advertisedCommands.find((command) => command.name === 'compact')
      ?? this.advertisedCommands.find((command) => command.name === 'compress');
    const extra = typeof instructions === 'string' && instructions.trim() !== '' ? ` ${instructions.trim()}` : '';
    const text = `/${advertised?.name ?? 'compact'}${extra}`;
    const turnId = this.newId();
    this.activeTurnId = turnId;
    this.activeMsgId = this.newId();
    this.activeThinkId = this.newId();
    let expireCancel!: () => void;
    const cancelDeadline = new Promise<typeof CANCEL_EXPIRED>((resolve) => { expireCancel = () => resolve(CANCEL_EXPIRED); });
    const prompt: ActivePrompt = { turnId, expireCancel, compact: true };
    this.prompt = prompt;
    const waiter = new Promise<{ readonly ok: boolean; readonly error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        // 먼저 취소를 보낸다. `prompt`는 `finishPrompt`가 비운다 — 그 전의 새 입력은 busy가 되어 뒤늦은 정리가 새 턴을 덮지 않는다.
        this.cancelPrompt(prompt, 'limit');
        this.settleCompact(turnId, false, null, 'timeout');
      }, this.timeouts.compactMs);
      this.compacting = { resolve, emitted: false, preTokens: this.lastContextUsed, timer, turnId };
    });
    const reply = rpc.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, 0);
    this.refreshIdleDeadline(prompt);
    prompt.maxTimer = setTimeout(() => this.cancelPrompt(prompt, 'limit'), PROMPT_MAX_MS);
    void this.finishPrompt(prompt, Promise.race([reply, cancelDeadline]));
    return await waiter;
  }

  private settleCompact(turnId: string, ok: boolean, postTokens: number | null, error?: string): boolean {
    const compacting = this.compacting;
    if (compacting === null || compacting.turnId !== turnId) return false;
    this.compacting = null;
    clearTimeout(compacting.timer);
    if (ok && !compacting.emitted) {
      compacting.emitted = true;
      this.bus?.emit({ type: 'context.compacted', trigger: 'manual', preTokens: compacting.preTokens, postTokens });
    }
    compacting.resolve(ok ? { ok: true } : { ok: false, ...(error === undefined ? {} : { error }) });
    return true;
  }

  async close(reason: SessionExitReason = 'user-closed'): Promise<void> {
    if (this.closeReason === null) this.closeReason = reason;
    if (this.closed) return;
    if (this.closePromise !== null) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      try {
        await this.interrupt().catch(() => undefined);
        this.expireApprovals();
        this.rpc?.close('세션 종료');
        await this.runner?.close();
      } finally {
        const bridge = this.bridge;
        this.bridge = null;
        await bridge?.close().catch(() => undefined);
        this.closed = true;
        this.closing = false;
        this.rpc = null;
        this.runner = null;
      }
    })();
    return this.closePromise;
  }

  private async applyPendingModel(): Promise<void> {
    const targetModel = this.pendingModel;
    if (!targetModel || targetModel === this.currentModel || !this.rpc || !this.providerSessionId) return;
    const rpc = this.rpc;
    const sessionId = this.providerSessionId;
    // CRASH-A11: 요청값을 고정하고 설정 RPC를 직렬화해 성공 응답 뒤에만 적용 상태를 갱신한다.
    const next = this.configQueue.then(async () => {
      if (this.closed || this.closing || this.rpc !== rpc || this.providerSessionId !== sessionId) return;
      if (targetModel === this.currentModel) return;
      await rpc.request('session/set_config_option', { sessionId, configId: 'model', value: targetModel }, this.timeouts.requestMs)
        .then(() => { this.currentModel = targetModel; })
        .catch(() => undefined);
    });
    this.configQueue = next.catch(() => undefined);
    await next;
  }

  private handleNotification(notification: JsonRpcNotification): void {
    if (notification.method !== 'session/update' || !this.bus) return;
    const params = rec(notification.params);
    const update = rec(params?.['update']);
    if (!update) return;
    const sessionId = str(params?.['sessionId']);
    const kind = str(update['sessionUpdate']);
    if (kind === 'available_commands_update') {
      if (sessionId !== null && this.providerSessionId !== null && sessionId !== this.providerSessionId) return;
      const commands = normalizeSlashCommands(update['availableCommands'] ?? update['commands']);
      this.advertisedCommands = commands;
      if (commands.length > 0) this.bus.emit({ type: 'commands.updated', commands });
      return;
    }
    // 진행 중인 턴이 없을 때(재개 재생 포함) 오는 갱신은 버린다.
    if (this.prompt === null || (sessionId !== null && sessionId !== this.providerSessionId)) return;
    this.refreshIdleDeadline(this.prompt);
    const turnId = this.activeTurnId ?? 'turn';

    if (kind === 'agent_message_chunk') {
      const text = chunkText(rec(update['content'])?.['text']);
      if (text !== null) this.bus.emit({ type: 'text.delta', turnId, messageId: this.activeMsgId || 'msg', delta: text });
      return;
    }
    if (kind === 'agent_thought_chunk') {
      const text = chunkText(rec(update['content'])?.['text']);
      if (text !== null) {
        this.bus.emit({ type: 'thinking.delta', turnId, messageId: this.activeThinkId || 'think', delta: text, summarized: false, estimatedTokens: null });
      }
      return;
    }
    if (kind === 'tool_call') {
      const toolCallId = str(update['toolCallId']) ?? this.newId();
      const title = truncateChars(str(update['title']) ?? '도구 실행', 200);
      const toolKind = mapToolKind(str(update['kind']) ?? title);
      const rawInput = update['rawInput'] !== undefined ? limitToolInput(stringifyForDisplay(update['rawInput'])) : '';
      this.activeTools.add(toolCallId);
      if (grokUpdateLooksLikeBackgroundTask(update)) this.backgroundTaskActive = true;
      this.bus.emit({
        type: 'tool.started', turnId, toolCallId, name: title, title, kind: toolKind, input: rawInput, paths: [],
        parentToolCallId: null, subagentLabel: toolKind === 'subagent' ? title : null,
      });
      return;
    }
    if (kind === 'tool_call_update') {
      const toolCallId = str(update['toolCallId']);
      if (!toolCallId) return;
      if (grokUpdateLooksLikeBackgroundTask(update)) this.backgroundTaskActive = true;
      const status = mapToolStatus(str(update['status']));
      if (status === null) return;
      const rawOut = update['rawOutput'] !== undefined ? limitToolOutput(stringifyForDisplay(update['rawOutput'])) : '';
      const changes: FileChangeSummary[] = [];
      for (const entry of Array.isArray(update['content']) ? update['content'] : []) {
        const item = rec(entry);
        if (str(item?.['type']) !== 'diff') continue;
        const changedPath = str(item?.['path']);
        const diff = str(item?.['diff']) ?? str(item?.['newText']);
        if (changedPath) changes.push({ path: changedPath, kind: 'update', diff: diff ? limitDiff(diff) : null });
      }
      this.activeTools.delete(toolCallId);
      this.bus.emit({ type: 'tool.completed', turnId, toolCallId, status, output: rawOut, exitCode: null, changes });
      return;
    }
    if (kind === 'usage_update') {
      const usage = parseUsage(update['usage'] ?? update);
      if (usage) {
        if (usage.contextUsed !== null) this.lastContextUsed = usage.contextUsed;
        this.bus.emit({ type: 'usage.updated', turnId, usage });
      }
    }
  }

  /**
   * Grok이 `session/request_permission`을 직접 보내는 경우(DEC-137: 보통은 없다). 훅과 같은 사용자 카드로 올려 한 번 더 확인한다 — 모르는 요청 방식은 허용하지 않는다.
   * 진행 중인 턴이 없거나 취소 중이면 즉시 `cancelled`로 답한다.
   */
  private handleInboundRequest(req: JsonRpcInboundRequest): void {
    if (!this.rpc || !this.bus) return;
    if (req.method !== 'session/request_permission') {
      this.rpc.respondError(req.id, -32601, '지원하지 않는 요청입니다.');
      return;
    }
    const params = rec(req.params);
    const prompt = this.prompt;
    const sessionId = str(params?.['sessionId']);
    if (!prompt || prompt.stop !== undefined || (sessionId !== null && sessionId !== this.providerSessionId)) {
      this.rpc.respond(req.id, { outcome: { outcome: 'cancelled' } });
      return;
    }
    this.refreshIdleDeadline(prompt);
    const toolCall = rec(params?.['toolCall']);
    const title = truncateChars(str(toolCall?.['title']) ?? '권한 승인 요청', 200);
    const toolKind = mapToolKind(str(toolCall?.['kind']) ?? title);
    const detail = limitApprovalDetail(stringifyForDisplay(toolCall?.['rawInput'] ?? params ?? {}));
    const options = (Array.isArray(params?.['options']) ? params['options'] : [])
      .map((item) => {
        const option = rec(item);
        const optionId = str(option?.['optionId']);
        return optionId ? { optionId, kind: str(option?.['kind']) ?? '' } : null;
      })
      .filter((option): option is { optionId: string; kind: string } => option !== null);
    const rawInput = toolCall?.['rawInput'];
    if (headDelegationDenial(this.deps, str(toolCall?.['name']) ?? title, rec(rawInput) ?? {}, toolKind, str(rawInput) ?? str(toolCall?.['command'])) !== null) {
      const reject = options.find((option) => option.kind === 'reject_once');
      this.rpc.respond(req.id, { outcome: reject === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: reject.optionId } });
      this.emitDelegationNotice();
      return;
    }
    const approvalId = this.newId();
    const allowed: ApprovalDecision[] = ['allow-once', 'deny'];
    if (options.some((option) => option.kind.toLowerCase().includes('always'))) allowed.splice(1, 0, 'allow-session');
    this.pendingApprovals.set(approvalId, { via: 'acp', turnId: prompt.turnId, allowed, rpcId: req.id, options });
    this.bus.emit({
      type: 'approval.requested',
      turnId: prompt.turnId,
      approvalId,
      toolCallId: str(toolCall?.['toolCallId']),
      kind: mapApprovalKind(toolKind),
      title,
      toolName: title,
      detail,
      changes: [],
      gateRules: approvalGateRules({ kind: toolKind, command: toolKind === 'execute' ? detail : undefined }),
      allowed,
    });
  }

  private handleProcessExit(exit: ProcessExit): void {
    if (this.closed) return;
    this.closed = true;
    // 의도한 종료가 아닌데 프롬프트가 진행 중이면 조용히 끝내지 않는다. 압축 대기는 `finishPrompt`가 'exited'로 정리한다.
    const crashed = !this.closing && this.shutdownError === null && this.prompt?.compact !== true ? this.prompt : null;
    this.expireApprovals();
    this.rpc?.close('Grok 세션이 종료되었습니다.');
    const bridge = this.bridge;
    this.bridge = null;
    void bridge?.close().catch(() => undefined);
    const reason: SessionExitReason = this.closeReason ?? 'crash';
    if (this.shutdownError !== null) {
      this.emitTurnError(this.shutdownError.turnId, this.shutdownError.error);
      this.shutdownError = null;
    }
    if (crashed !== null) this.emitCrashError(crashed.turnId, exit);
    this.bus?.emit({ type: 'session.exited', exitCode: exit.code, signal: exit.signal, reason });
  }
}
