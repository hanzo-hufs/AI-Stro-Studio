/**
 * copilot-acp 드라이버 — GitHub Copilot CLI(`copilot --acp --stdio`, ACP JSON-RPC 2.0)를
 * C-07 `ProtocolSessionDriver`로 감싼다(DEC-47, 2026-12-14 copilot 1.0.125 실측).
 *
 * 지키는 규칙
 * - 새 대화는 첫 입력 때 `session/new`로 만든다(`newSessionIdTiming: 'at-first-turn'`).
 * - 승인은 사용자의 클릭(`decideApproval`)으로만 답한다(G-03). 자동 승인 0건.
 * - 초고비용 모델 승격은 `approval === 'user-click'` 없이 보내지 않는다(G-19).
 * - 지원 범위 밖 CLI는 띄우지 않는다(G-17). 403/429/한도 오류는 G-16(`quota` / `auth`).
 * - `session/update`·`session/prompt`의 usage 스냅샷이 세션 누적이면 턴 시작 기준과의 차이만 `turn.completed`에 넣는다.
 *   새 값이 기준보다 작으면(세션 리셋·턴 델타) 음수 없이 현재 스냅샷을 그대로 쓴다.
 */

import { publishAvailableModels, type ProviderModelListener } from '../../models/provider-probes';
import { randomUUID } from 'node:crypto';
import { readFile as readFileFromDisk } from 'node:fs/promises';
import path from 'node:path';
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
import { assertModelName, isHighCostUpgrade } from '../../adapters/common';
import { attachmentReferenceText, isPathInputPart, pathAttachmentMeta } from '../core/attachment-reference';
import { ProtocolDriverError, classifyTurnError, type DriverLogger } from '../core/errors';
import { ChatEventBus } from '../core/event-bus';
import { approvalGateRules } from '../core/gate-patterns';
import { headDelegationDenial } from './head-delegation-guard';
import { LEASE_ENV, LEASE_SESSION_ENV } from '../../computer-use/types';
import { JsonRpcClient, JsonRpcError, type JsonRpcId, type JsonRpcInboundRequest, type JsonRpcNotification } from '../core/jsonrpc-client';
import { createNdjsonJsonReader } from '../core/ndjson-framer';
import { ProcessRunner, createLaunchEnv, resolveSpawnTarget, type ProcessExit, type ProcessTreeKiller, type SpawnLike } from '../core/process-runner';
import { limitApprovalDetail, limitDiff, limitToolInput, limitToolOutput, redactEmails, stringifyForDisplay, truncateChars } from '../core/truncate';
import { checkCliVersion, versionGateEvent, versionGateMessage } from '../core/version-guard';
import { redactSecrets } from '../../shutdown/mask';

const ENGINE = 'copilot-acp' as const;
const CLI_NAME = 'copilot' as const;
export const COPILOT_SUPPORTED_VERSIONS = '>=1.0.0 <2.0.0';
const ACP_PROTOCOL_VERSION = 1;
const PROMPT_IDLE_MS = 10 * 60_000;
const PROMPT_MAX_MS = 90 * 60_000;
const CANCEL_GRACE_MS = 5_000;
const CANCEL_EXPIRED = Symbol('copilot-cancel-expired');
const STDERR_TAIL_CHARS = 2_000;

const MODE_AGENT = 'https://agentclientprotocol.com/protocol/session-modes#agent';
const MODE_PLAN = 'https://agentclientprotocol.com/protocol/session-modes#plan';

function approvalOriginAllowed(origin: ApprovalOrigin, mode: ChatPermissionMode, decision: ApprovalDecision): boolean {
  if (origin === 'user-click') return true;
  if (origin === 'full-access' && mode === 'full-access' && decision === 'allow-once') return true;
  if (origin === 'custom-permission' && mode === 'custom' && decision === 'allow-once') return true;
  if (origin === 'proactive-policy' && (mode === 'proactive' || mode === 'full-access') && decision === 'allow-once') return true;
  if (origin === 'head-delegate' && (mode === 'proactive' || mode === 'full-access') && (decision === 'allow-once' || decision === 'deny')) return true;
  return false;
}

export interface CopilotAcpDriverDeps {
  readonly onAvailableModels?: ProviderModelListener;
  readonly sessionRole?: 'Head' | 'Body';
  readonly hasBodyRoles?: boolean;
  readonly command: string;
  readonly probeVersion: () => Promise<string | null>;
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
  /** DEC-312 2단계: Computer Use가 켜진 경우 `session/new`·`session/load`에 붙이는 ACP MCP 서버. */
  readonly mcpServers?: readonly { readonly name: string; readonly command: string; readonly args: readonly string[]; readonly env?: Readonly<Record<string, string>> }[];
}

type Json = Record<string, unknown>;

function rec(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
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

function subNullable(current: number | null, baseline: number | null): number | null {
  if (current === null) return null;
  return Math.max(0, current - (baseline ?? 0));
}

/**
 * Copilot ACP usage 스냅샷을 턴 시작 기준과 비교한다.
 * 입력 토큰이 단조 증가하면 증가분만, 기준보다 작으면 현재 값을 그대로 돌려 음수를 막는다.
 */
export function diffUsageFromBaseline(current: TurnUsage, baseline: TurnUsage | null): TurnUsage {
  if (baseline === null) return current;
  const currentInput = current.inputTokens;
  const baselineInput = baseline.inputTokens;
  if (currentInput !== null && baselineInput !== null && currentInput < baselineInput) return current;
  return {
    inputTokens: subNullable(current.inputTokens, baseline.inputTokens),
    outputTokens: subNullable(current.outputTokens, baseline.outputTokens),
    cachedInputTokens: subNullable(current.cachedInputTokens, baseline.cachedInputTokens),
    thinkingTokens: subNullable(current.thinkingTokens, baseline.thinkingTokens),
    contextUsed: current.contextUsed,
    contextSize: current.contextSize,
  };
}

function mimeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

interface PendingApproval {
  readonly rpcId: JsonRpcId;
  readonly options: ReadonlyArray<{ readonly optionId: string; readonly kind: string }>;
  readonly allowed: readonly ApprovalDecision[];
  readonly turnId: string;
}

interface ActivePrompt {
  readonly turnId: string;
  readonly expireCancel: () => void;
  readonly turnStartUsage: TurnUsage | null;
  /** 문맥 압축(`/compact`) 프롬프트: 턴 이벤트(`turn.completed`·`turn.error`)를 내지 않는다. */
  readonly compact?: true;
  idleTimer?: ReturnType<typeof setTimeout>;
  maxTimer?: ReturnType<typeof setTimeout>;
  cancelTimer?: ReturnType<typeof setTimeout>;
  stop?: 'interrupt' | 'idle' | 'limit';
}

export class CopilotAcpDriver implements ProtocolSessionDriver {
  readonly cli = CLI_NAME;
  readonly engine = ENGINE;
  readonly capabilities = DRIVER_CAPABILITIES[ENGINE];
  readonly supportedVersions = COPILOT_SUPPORTED_VERSIONS;

  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly readFile: (filePath: string) => Promise<Uint8Array>;
  private readonly timeouts: { handshakeMs: number; requestMs: number; loadMs: number; closeGraceMs: number; killWaitMs: number; compactMs: number };

  private bus: ChatEventBus | null = null;
  private readonly earlyListeners = new Set<(event: NormalizedChatEvent) => void>();
  private runner: ProcessRunner | null = null;
  private rpc: JsonRpcClient | null = null;
  private cwd = '';
  private appSessionId = '';
  private providerSessionId: string | null = null;
  private currentModel: string | null = 'auto';
  private currentEffort: string | null = null;
  private currentMode: ChatPermissionMode = 'ask';
  private pendingModel: string | null = null;
  private activeTurnId: string | null = null;
  private prompt: ActivePrompt | null = null;
  private cancelledBeforePrompt = false;
  private lastWriteAccepted = false;
  private orphanApprovalAudit?: (sessionId: string, reason: 'no-turn' | 'cancelling' | 'wrong-session') => void;
  private activeMsgId = '';
  private activeThinkId = '';
  private closed = false;
  private closing = false;
  private closeReason: SessionExitReason = 'user-closed';
  private shutdownError: { readonly turnId: string; readonly error: unknown } | null = null;
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly activeTools = new Set<string>();
  private readonly replayEvents: NormalizedChatEvent[] = [];
  private replaying = false;
  private lastRawUsage: TurnUsage | null = null;
  private stderrTail = '';
  private advertisedCommands: ProtocolSlashCommand[] = [];
  private compacting: {
    resolve: (result: { readonly ok: boolean; readonly error?: string }) => void;
    emitted: boolean;
    preTokens: number | null;
    timer: ReturnType<typeof setTimeout>;
    turnId: string;
  } | null = null;

  constructor(private readonly deps: CopilotAcpDriverDeps) {
    this.platform = deps.platform ?? process.platform;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? randomUUID;
    this.readFile = deps.readFile ?? ((filePath) => readFileFromDisk(filePath));
    this.timeouts = {
      handshakeMs: deps.timeouts?.handshakeMs ?? 30_000,
      requestMs: deps.timeouts?.requestMs ?? 30_000,
      loadMs: deps.timeouts?.loadMs ?? 120_000,
      closeGraceMs: deps.timeouts?.closeGraceMs ?? 3_000,
      killWaitMs: deps.timeouts?.killWaitMs ?? 2_000,
      compactMs: deps.timeouts?.compactMs ?? 120_000,
    };
  }

  launchSpec(request: DriverStartRequest): ProtocolLaunchSpec {
    const env = createLaunchEnv(this.deps.baseEnv ?? process.env, this.deps.registryPathDirs ?? [], this.platform);
    const comSpec = this.deps.comSpec ?? env['ComSpec'] ?? env['COMSPEC'] ?? 'cmd.exe';
    const args = [...PROTOCOL_BASE_ARGS[ENGINE], '--disable-builtin-mcps'];
    const target = resolveSpawnTarget(this.deps.command, args, this.platform, comSpec);
    return {
      engine: ENGINE,
      command: target.command,
      args: target.args,
      cwd: request.cwd,
      env,
      stdio: 'pipe',
    };
  }

  onEvent(listener: (event: NormalizedChatEvent) => void): () => void {
    if (this.bus) return this.bus.on(listener);
    this.earlyListeners.add(listener);
    return () => { this.earlyListeners.delete(listener); };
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

  async start(request: DriverStartRequest): Promise<DriverStartResult> {
    if (this.runner !== null) throw new ProtocolDriverError('ALREADY_STARTED', 'copilot-acp 세션이 이미 시작되었습니다.');
    this.lastRawUsage = null;
    this.cwd = request.cwd;
    this.appSessionId = request.sessionId;
    this.currentMode = request.permissionMode ?? 'ask';
    this.pendingModel = request.selection?.model ?? null;
    this.currentEffort = request.selection?.effort ?? null;

    if (request.selection) {
      assertModelName(request.selection.model);
    }

    const detectedVersion = await this.deps.probeVersion().catch(() => null);
    const versionCheck = checkCliVersion(detectedVersion, this.supportedVersions);
    this.bus = new ChatEventBus({ sessionId: request.sessionId, now: this.now });
    for (const listener of this.earlyListeners) this.bus.on(listener);
    this.earlyListeners.clear();

    if (!versionCheck.ok) {
      this.bus.emit(versionGateEvent(versionCheck, 'Copilot', this.supportedVersions));
      throw new ProtocolDriverError('VERSION_UNSUPPORTED', versionGateMessage(versionCheck, 'Copilot', this.supportedVersions), 'G-17');
    }

    const spec = this.launchSpec(request);
    const framer = createNdjsonJsonReader({
      onMessage: (value) => this.rpc?.handleMessage(value),
      onError: (error) => this.deps.log?.({ level: 'warn', message: 'copilot.malformed_json', detail: { kind: error.kind, chars: error.chars } }),
    });

    this.runner = new ProcessRunner({
      command: spec.command,
      args: spec.args,
      cwd: spec.cwd,
      env: spec.env,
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
        if (text !== '') this.deps.log?.({ level: 'warn', message: 'copilot.stderr', detail: { text } });
      },
      onExit: (exit) => this.handleProcessExit(exit),
    });

    this.rpc = new JsonRpcClient({
      flavor: 'jsonrpc-2.0',
      defaultTimeoutMs: this.timeouts.requestMs,
      send: line => (this.lastWriteAccepted = this.runner?.write(line) ?? false),
      onNotification: (n) => this.handleNotification(n),
      onRequest: (req) => this.handleInboundRequest(req),
    });

    try {
      this.runner.start();
      await this.rpc.request('initialize', { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} }, this.timeouts.handshakeMs);
    } catch (error) {
      // 핸드셰이크 실패 시 프로세스를 남기지 않는다(고아 프로세스 0).
      this.closed = true;
      this.rpc?.close('시작 실패');
      const runner = this.runner;
      this.rpc = null;
      this.runner = null;
      await runner?.close().catch(() => undefined);
      const reason = truncateChars(redactSecrets(redactEmails(error instanceof Error ? error.message : String(error))), 200);
      const detail = this.stderrSummary();
      throw new ProtocolDriverError('HANDSHAKE_FAILED', `Copilot 세션을 시작하지 못했습니다: ${reason}${detail === '' ? '' : ` (${detail})`}`, 'G-17');
    }

    let resumed = false;
    if (request.resume !== null && isProviderSessionId(request.resume)) {
      this.replaying = true;
      try {
        await this.rpc.request('session/load', { sessionId: request.resume, cwd: request.cwd, mcpServers: this.mcpServersForSession() }, this.timeouts.loadMs);
        this.providerSessionId = request.resume;
        resumed = true;
      } catch {
        this.providerSessionId = null;
        resumed = false;
      } finally {
        this.replaying = false;
      }
    }

    if (this.providerSessionId !== null) {
      await this.applySessionConfig();
    }

    this.bus.emit({
      type: 'session.bound',
      cli: CLI_NAME,
      engine: ENGINE,
      cliVersion: versionCheck.version,
      providerSessionId: this.providerSessionId,
      resumed,
      model: this.pendingModel ?? this.currentModel,
      effort: this.currentEffort,
      permissionMode: this.currentMode,
    });

    return {
      providerSessionId: this.providerSessionId,
      resumed,
      model: this.pendingModel ?? this.currentModel,
      effort: this.currentEffort,
    };
  }

  async loadHistory(): Promise<readonly NormalizedChatEvent[]> {
    return [...this.replayEvents];
  }

  async sendTurn(parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> {
    const rpc = this.rpc;
    if (!rpc || !this.bus || this.closed || this.closing) {
      return { accepted: false, reason: this.closed || this.closing ? 'exited' : 'not-started' };
    }
    if (this.activeTurnId !== null) {
      return { accepted: false, reason: 'busy' };
    }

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
        // TASK-135: 파일·폴더는 내용을 읽지 않고 원본 경로 참조 문구만 모델 입력에 더한다(화면용 `text`에는 넣지 않는다).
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
        if (!sid) throw new ProtocolDriverError('HANDSHAKE_FAILED', 'Copilot session/new 응답에 sessionId가 없습니다.', 'G-17');
        this.providerSessionId = sid;
        const modelsObj = rec(created?.['models']);
        const reportedModel = str(modelsObj?.['currentModelId']);
        if (reportedModel) this.currentModel = reportedModel;
        await this.applySessionConfig();
        this.bus.emit({
          type: 'session.bound',
          cli: CLI_NAME,
          engine: ENGINE,
          cliVersion: null,
          providerSessionId: sid,
          resumed: false,
          model: this.currentModel,
          effort: this.currentEffort,
          permissionMode: this.currentMode,
        });
      }
      if (this.closed || this.closing || this.cancelledBeforePrompt) {
        return { accepted: false, reason: this.closed || this.closing ? 'exited' : 'busy' };
      }
      let expireCancel!: () => void;
      const cancelDeadline = new Promise<typeof CANCEL_EXPIRED>(resolve => { expireCancel = () => resolve(CANCEL_EXPIRED); });
      const prompt: ActivePrompt = { turnId, expireCancel, turnStartUsage: this.lastRawUsage };
      this.prompt = prompt;
      this.bus.emit({ type: 'user.message', turnId, text: textChunks.join('\n'), origin, attachments, ...(pathAttachments.length > 0 ? { pathAttachments } : {}) });
      this.bus.emit({ type: 'turn.started', turnId, origin });
      const reply = rpc.request('session/prompt', {
        sessionId: this.providerSessionId,
        prompt: promptBlocks,
      }, 0);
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
    const result = await outcome.then(value => ({ value, error: null }), error => ({ value: null, error }));
    clearTimeout(prompt.idleTimer);
    clearTimeout(prompt.maxTimer);
    clearTimeout(prompt.cancelTimer);
    this.prompt = null;
    this.activeTurnId = null;
    this.activeTools.clear();
    this.expireApprovals();
    if (this.closed || this.closing) {
      this.settleCompact(prompt.turnId, false, null, 'exited');
      return;
    }
    if (prompt.compact) {
      const failed = result.value === CANCEL_EXPIRED || result.error !== null || prompt.stop !== undefined;
      const raw = parseUsage(rec(result.value)?.['usage']);
      if (raw !== null) this.lastRawUsage = raw;
      this.settleCompact(prompt.turnId, !failed, raw?.contextUsed ?? this.lastRawUsage?.contextUsed ?? null, result.error instanceof Error ? result.error.message : 'compact-failed');
      // 종료 확인이 없는 연결은 재사용하지 않는다(시간 초과로 이미 결과를 돌려준 압축도 같다).
      if (result.value === CANCEL_EXPIRED) void this.close('crash').catch(() => undefined);
      return;
    }
    // ACP 취소 알림의 확인 신호는 원래 prompt의 최종 응답이다.
    if (result.value === CANCEL_EXPIRED || prompt.stop === 'idle' || prompt.stop === 'limit' || (result.error !== null && prompt.stop !== 'interrupt')) {
      const error = prompt.stop === 'idle' ? new Error('Copilot이 10분 동안 활동하지 않아 턴을 취소했습니다.')
        : prompt.stop === 'limit' ? new Error('Copilot의 90분 턴 제한에 도달해 취소했습니다.')
        : result.error ?? new Error('Copilot이 취소 후 종료 응답을 보내지 않았습니다.');
      // 종료 확인이 없는 연결을 재사용하면 뒤늦은 승인 요청을 다음 턴에 잘못 연결할 수 있다.
      if (result.value === CANCEL_EXPIRED) {
        this.shutdownError = { turnId: prompt.turnId, error };
        void this.close('crash').catch(() => undefined);
      } else this.emitTurnError(prompt.turnId, error);
    } else {
      const response = rec(result.value);
      const stopReason = prompt.stop === 'interrupt' ? 'interrupted' : mapStopReason(str(response?.['stopReason']));
      const raw = parseUsage(response?.['usage']);
      if (raw !== null) this.lastRawUsage = raw;
      this.bus?.emit({
        type: 'turn.completed',
        turnId: prompt.turnId,
        stopReason,
        usage: raw === null ? null : diffUsageFromBaseline(raw, prompt.turnStartUsage),
      });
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

  private stderrSummary(): string {
    const lastLine = this.stderrTail.trim().split(/\r?\n/).pop() ?? '';
    return truncateChars(redactSecrets(redactEmails(lastLine.trim())), 300);
  }

  /** 프롬프트 도중 프로세스가 끝났다: stderr 꼬리로 원인을 분류해 `turn.error`를 낸다. */
  private emitCrashError(turnId: string, exit: ProcessExit): void {
    const detail = this.stderrSummary();
    const found = classifyTurnError(this.stderrTail);
    const classified = found.code === 'unknown' ? { code: 'provider' as const, retryable: true, gateRule: null } : found;
    const cause = exit.spawnError ?? `종료 코드 ${exit.code ?? exit.signal ?? '알 수 없음'}`;
    const message = truncateChars(`Copilot이 응답 도중 끝났습니다(${cause}).${detail === '' ? '' : ` ${detail}`}`, 400);
    this.bus?.emit({ type: 'turn.error', turnId, code: classified.code, message, retryable: classified.retryable, gateRule: classified.gateRule });
  }

  private expireApprovals(): void {
    for (const [approvalId, entry] of this.pendingApprovals) {
      this.pendingApprovals.delete(approvalId);
      this.rpc?.respond(entry.rpcId, { outcome: { outcome: 'cancelled' } });
      this.bus?.emit({ type: 'approval.resolved', turnId: entry.turnId, approvalId, outcome: 'expired' });
    }
  }

  setOrphanApprovalAudit(audit: NonNullable<CopilotAcpDriver['orphanApprovalAudit']>): void {
    this.orphanApprovalAudit = audit;
  }

  async decideApproval(approvalId: string, decision: ApprovalDecision, origin: ApprovalOrigin): Promise<boolean> {
    if (!approvalOriginAllowed(origin, this.currentMode, decision)) return false;
    const pending = this.pendingApprovals.get(approvalId);
    if (!pending || !this.rpc || this.prompt === null || this.prompt.stop !== undefined) return false;
    if (!pending.allowed.includes(decision)) return false;
    this.pendingApprovals.delete(approvalId);

    const pickOption = (preferredKinds: readonly string[]) =>
      pending.options.find((opt) => preferredKinds.some((k) => opt.kind.toLowerCase().includes(k)));

    if (decision === 'allow-once' || decision === 'allow-session') {
      const chosen = pickOption(decision === 'allow-session' ? ['allow_always', 'allow_once', 'allow'] : ['allow_once', 'allow']);
      if (chosen) {
        this.rpc.respond(pending.rpcId, { outcome: { outcome: 'selected', optionId: chosen.optionId } });
      } else {
        this.rpc.respond(pending.rpcId, { outcome: { outcome: 'cancelled' } });
      }
    } else if (decision === 'deny') {
      const chosen = pickOption(['reject_once', 'reject', 'deny']);
      this.rpc.respond(pending.rpcId, chosen
        ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
        : { outcome: { outcome: 'cancelled' } });
    } else {
      this.rpc.respond(pending.rpcId, { outcome: { outcome: 'cancelled' } });
    }

    this.bus?.emit({ type: 'approval.resolved', turnId: pending.turnId, approvalId, outcome: decision });
    return true;
  }

  private configQueue: Promise<void> = Promise.resolve();

  private enqueueConfig<T>(run: () => Promise<T>): Promise<T> {
    const next = this.configQueue.then(run, run);
    this.configQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  async setModel(selection: ModelSelection, approval: ModelChangeApproval): Promise<boolean> {
    assertModelName(selection.model);
    const targetModel = selection.model;
    const targetEffort = selection.effort;
    const from: ModelSelection = { model: this.currentModel ?? 'auto', effort: this.currentEffort };
    if (isHighCostUpgrade(from, selection, HIGH_COST_RULES.copilot, SUPPORTED_EFFORTS.copilot) && approval !== 'user-click') {
      throw new ProtocolDriverError('HIGH_COST_APPROVAL_REQUIRED', 'G-19: 초고비용 모델 승격은 사용자 승인이 필요합니다.', 'G-19');
    }
    this.pendingModel = targetModel;
    if (!this.rpc || this.providerSessionId === null) {
      this.currentModel = targetModel;
      this.currentEffort = targetEffort;
      this.bus?.emit({
        type: 'session.bound',
        cli: CLI_NAME,
        engine: ENGINE,
        cliVersion: null,
        providerSessionId: this.providerSessionId,
        resumed: false,
        model: targetModel,
        effort: targetEffort,
        permissionMode: this.currentMode,
      });
      return true;
    }
    // CRASH-A11: 요청값을 고정·직렬화하고 성공 응답 뒤에만 적용 상태를 갱신한다.
    return this.enqueueConfig(async () => {
      const rpc = this.rpc;
      const sessionId = this.providerSessionId;
      if (!rpc || sessionId === null || this.closed || this.closing) return false;
      try {
        await rpc.request('session/set_config_option', {
          sessionId,
          configId: 'model',
          value: targetModel,
        }, this.timeouts.requestMs);
      } catch {
        return false;
      }
      this.currentModel = targetModel;
      this.currentEffort = targetEffort;
      this.bus?.emit({
        type: 'session.bound',
        cli: CLI_NAME,
        engine: ENGINE,
        cliVersion: null,
        providerSessionId: sessionId,
        resumed: false,
        model: targetModel,
        effort: targetEffort,
        permissionMode: this.currentMode,
      });
      return true;
    });
  }

  async setPermissionMode(mode: ChatPermissionMode): Promise<boolean> {
    if (!this.rpc || this.providerSessionId === null) {
      this.currentMode = mode;
      return true;
    }
    // CRASH-A11: 권한 설정 RPC도 직렬화하고 성공 응답 뒤에만 적용 상태를 갱신한다.
    return this.enqueueConfig(async () => {
      if (!this.rpc || this.providerSessionId === null || this.closed || this.closing) return false;
      try {
        await this.applyPermissionMode(mode);
        this.currentMode = mode;
        return true;
      } catch {
        return false;
      }
    });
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
    const cancelDeadline = new Promise<typeof CANCEL_EXPIRED>(resolve => { expireCancel = () => resolve(CANCEL_EXPIRED); });
    const prompt: ActivePrompt = { turnId, expireCancel, turnStartUsage: this.lastRawUsage, compact: true };
    this.prompt = prompt;
    const waiter = new Promise<{ readonly ok: boolean; readonly error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        // 먼저 취소를 보낸다. `prompt`는 `finishPrompt`가 비운다 — 그 전의 새 입력은 busy가 되어 뒤늦은 정리가 새 턴을 덮지 않는다.
        this.cancelPrompt(prompt, 'limit');
        this.settleCompact(turnId, false, null, 'timeout');
      }, this.timeouts.compactMs);
      this.compacting = { resolve, emitted: false, preTokens: this.lastRawUsage?.contextUsed ?? null, timer, turnId };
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
    if (this.closed || this.closing) return;
    this.closing = true;
    this.closeReason = reason;
    try {
      await this.interrupt().catch(() => undefined);
      this.rpc?.close('세션 종료');
      await this.runner?.close();
    } finally {
      this.closed = true;
      this.closing = false;
      this.rpc = null;
      this.runner = null;
      this.lastRawUsage = null;
    }
  }

  private async applySessionConfig(): Promise<void> {
    await this.enqueueConfig(async () => {
      const targetMode = this.currentMode;
      await this.applyPermissionMode(targetMode).catch(() => undefined);
      const targetModel = this.pendingModel;
      if (targetModel && targetModel !== this.currentModel && this.rpc && this.providerSessionId) {
        await this.rpc.request('session/set_config_option', {
          sessionId: this.providerSessionId,
          configId: 'model',
          value: targetModel,
        }, this.timeouts.requestMs).then(() => {
          this.currentModel = targetModel;
        }).catch(() => undefined);
      }
    });
  }

  private async applyPermissionMode(mode: ChatPermissionMode): Promise<void> {
    if (!this.rpc || !this.providerSessionId) return;
    const modeUri = mode === 'plan' ? MODE_PLAN : MODE_AGENT;
    // DEC-604: 공급자가 위임 도구를 실행하기 전에 앱의 권한 요청 가드를 통과해야 한다.
    const guardDelegation = this.deps.sessionRole === 'Head' && this.deps.hasBodyRoles === true;
    // SEC-CL06: allow_all은 full-access 전용으로 좁힌다. accept-edits에서는 셸 명령이 무승인 자동 실행되지 않게 'off'를 유지한다.
    const allowAll = !guardDelegation && mode === 'full-access' ? 'on' : 'off';
    await this.rpc.request('session/set_config_option', {
      sessionId: this.providerSessionId,
      configId: 'mode',
      value: modeUri,
    }, this.timeouts.requestMs);
    await this.rpc.request('session/set_config_option', {
      sessionId: this.providerSessionId,
      configId: 'allow_all',
      value: allowAll,
    }, this.timeouts.requestMs);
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
    if (!this.replaying && (this.prompt === null || (sessionId !== null && sessionId !== this.providerSessionId))) return;
    if (this.prompt) this.refreshIdleDeadline(this.prompt);
    const turnId = this.activeTurnId ?? 'replay';

    if (kind === 'user_message_chunk') {
      const content = rec(update['content']);
      const text = chunkText(content?.['text']);
      if (text !== null && this.replaying) {
        this.replayEvents.push({
          type: 'user.message',
          sessionId: this.bus.sessionId,
          seq: this.replayEvents.length + 1,
          at: this.now().toISOString(),
          turnId,
          text,
          origin: 'user',
          attachments: [],
        });
      }
      return;
    }

    if (kind === 'agent_message_chunk') {
      const content = rec(update['content']);
      const text = chunkText(content?.['text']);
      if (text !== null) {
        const messageId = this.activeMsgId || 'replay-msg';
        if (this.replaying) {
          this.replayEvents.push({
            type: 'text.delta',
            sessionId: this.bus.sessionId,
            seq: this.replayEvents.length + 1,
            at: this.now().toISOString(),
            turnId,
            messageId,
            delta: text,
          });
        } else {
          this.bus.emit({ type: 'text.delta', turnId, messageId, delta: text });
        }
      }
      return;
    }

    if (kind === 'agent_thought_chunk') {
      const content = rec(update['content']);
      const text = chunkText(content?.['text']);
      if (text !== null && !this.replaying) {
        this.bus.emit({
          type: 'thinking.delta',
          turnId,
          messageId: this.activeThinkId || 'think',
          delta: text,
          summarized: false,
          estimatedTokens: null,
        });
      }
      return;
    }

    if (kind === 'tool_call') {
      const toolCallId = str(update['toolCallId']) ?? this.newId();
      const title = truncateChars(str(update['title']) ?? '도구 실행', 200);
      const toolKind = mapToolKind(str(update['kind']) ?? title);
      const rawInput = update['rawInput'] !== undefined ? limitToolInput(stringifyForDisplay(update['rawInput'])) : '';
      this.activeTools.add(toolCallId);
      if (!this.replaying) {
        this.bus.emit({
          type: 'tool.started',
          turnId,
          toolCallId,
          name: title,
          title,
          kind: toolKind,
          input: rawInput,
          paths: [],
          parentToolCallId: null,
          subagentLabel: toolKind === 'subagent' ? title : null,
        });
      }
      return;
    }

    if (kind === 'tool_call_update') {
      const toolCallId = str(update['toolCallId']);
      if (!toolCallId) return;
      const status = mapToolStatus(str(update['status']));
      if (status === null) return;
      const rawOut = update['rawOutput'] !== undefined ? limitToolOutput(stringifyForDisplay(update['rawOutput'])) : '';
      const changes: FileChangeSummary[] = [];
      const content = Array.isArray(update['content']) ? update['content'] : [];
      for (const entry of content) {
        const item = rec(entry);
        if (str(item?.['type']) === 'diff') {
          const p = str(item?.['path']);
          const diff = str(item?.['diff']) ?? str(item?.['newText']);
          if (p) changes.push({ path: p, kind: 'update', diff: diff ? limitDiff(diff) : null });
        }
      }
      if (!this.replaying) {
        this.activeTools.delete(toolCallId);
        this.bus.emit({
          type: 'tool.completed',
          turnId,
          toolCallId,
          status,
          output: rawOut,
          exitCode: null,
          changes,
        });
      }
      return;
    }

    if (kind === 'usage_update') {
      const usage = parseUsage(update['usage'] ?? update);
      if (usage && !this.replaying) {
        this.lastRawUsage = usage;
        this.bus.emit({
          type: 'usage.updated',
          turnId,
          usage: diffUsageFromBaseline(usage, this.prompt?.turnStartUsage ?? null),
        });
      }
    }
  }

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
      this.orphanApprovalAudit?.(this.bus.sessionId, !prompt ? 'no-turn' : prompt.stop !== undefined ? 'cancelling' : 'wrong-session');
      return;
    }
    this.refreshIdleDeadline(prompt);
    const toolCall = rec(params?.['toolCall']);
    const toolCallId = str(toolCall?.['toolCallId']);
    const title = truncateChars(str(toolCall?.['title']) ?? '권한 승인 요청', 200);
    const toolKind = mapToolKind(str(toolCall?.['kind']) ?? title);
    const detail = limitApprovalDetail(stringifyForDisplay(toolCall?.['rawInput'] ?? params ?? {}));
    const rawOptions = Array.isArray(params?.['options']) ? params['options'] : [];
    const options = rawOptions
      .map((item) => {
        const o = rec(item);
        const optionId = str(o?.['optionId']);
        const kind = str(o?.['kind']) ?? '';
        return optionId ? { optionId, kind } : null;
      })
      .filter((o): o is { optionId: string; kind: string } => o !== null);

    const toolName = str(toolCall?.['name']) ?? title;
    const input = rec(toolCall?.['rawInput']) ?? rec(toolCall?.['args']) ?? {};
    const command = str(toolCall?.['rawInput']) ?? str(toolCall?.['command']);
    if (headDelegationDenial(this.deps, toolName, input, toolKind, command) !== null) {
      const reject = options.find(option => option.kind === 'reject_once');
      this.rpc.respond(req.id, { outcome: reject === undefined
        ? { outcome: 'cancelled' }
        : { outcome: 'selected', optionId: reject.optionId } });
      return;
    }
    const approvalId = this.newId();
    const turnId = prompt.turnId;
    const allowed: ApprovalDecision[] = ['allow-once', 'deny'];
    if (options.some((o) => o.kind.toLowerCase().includes('always'))) allowed.splice(1, 0, 'allow-session');

    this.pendingApprovals.set(approvalId, { rpcId: req.id, options, allowed, turnId });
    this.bus.emit({
      type: 'approval.requested',
      turnId,
      approvalId,
      toolCallId,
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
    this.rpc?.close('Copilot 세션이 종료되었습니다.');
    const reason: SessionExitReason = this.closing ? this.closeReason : 'crash';
    if (this.shutdownError !== null) {
      this.emitTurnError(this.shutdownError.turnId, this.shutdownError.error);
      this.shutdownError = null;
    }
    if (crashed !== null) this.emitCrashError(crashed.turnId, exit);
    this.bus?.emit({ type: 'session.exited', exitCode: exit.code, signal: exit.signal, reason });
  }
}
