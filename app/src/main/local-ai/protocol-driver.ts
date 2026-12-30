import { randomUUID } from 'node:crypto';
import type { ModelSelection } from '../../../contracts/cli-adapter.js';
import {
  CHAT_LIMITS, type ApprovalDecision, type ApprovalOrigin, type ApprovalRequestedEvent,
  type ChatPermissionMode, type DriverStartRequest, type DriverStartResult, type NormalizedChatEvent,
  type SendTurnResult, type SessionBoundEvent, type SessionExitReason, type ToolKind,
  type TurnOrigin, type UserInputPart,
} from '../../../contracts/protocol-engine.js';
import { commandHasHighRiskGate, evaluateProactiveApproval } from '../failover/proactive-policy.js';
import { classifyToolRisk } from '../protocol/core/gate-patterns.js';
import { LocalAiAgentEngine, type LocalAiAgentOptions, type LocalAiApprovalRequest } from './agent-driver.js';

// 로컬 식별자는 공유 계약 확장 전까지 이 어댑터의 이벤트에만 사용한다.
export type LocalAiChatEvent = Exclude<NormalizedChatEvent, SessionBoundEvent> |
  (Omit<SessionBoundEvent, 'cli' | 'engine'> & { cli: 'local-ai'; engine: 'local-ai' });

type EventPayload<T = LocalAiChatEvent> = T extends LocalAiChatEvent ? Omit<T, 'sessionId' | 'seq' | 'at'> : never;
type ApprovalPayload = Omit<ApprovalRequestedEvent, 'sessionId' | 'seq' | 'at'>;
type Command = Extract<LocalAiApprovalRequest, { tool: 'run_command' }>;

export type LocalAiProtocolOptions = Pick<LocalAiAgentOptions, 'endpoint' | 'model' | 'timeoutMs' | 'maxToolRounds' | 'signal'> & {
  commandPolicy?: (request: Command, signal: AbortSignal) => ApprovalDecision | Promise<ApprovalDecision>;
};

const toolKinds: Readonly<Record<string, ToolKind>> = {
  read_file: 'read', list_dir: 'read', search_text: 'search', write_file: 'edit', run_command: 'execute',
};

// V2-BE-07: 셸·인터프리터·시스템 도구는 proactive 자동 승인 대상에서 제외한다.
const MANUAL_ONLY_EXECUTABLES = new Set([
  'cmd', 'powershell', 'pwsh', 'sh', 'bash', 'node', 'python', 'python3', 'perl', 'ruby',
  'wscript', 'cscript', 'mshta', 'rundll32', 'certutil', 'curl', 'wget',
]);

function requiresManualCommandApproval(executable: string): boolean {
  if (/[\\/]/.test(executable)) return true;
  const basename = executable.trim().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
  return MANUAL_ONLY_EXECUTABLES.has(basename);
}

// V2-BE-07: 실행·설정 파일 쓰기는 accept-edits/proactive에서도 수동 승인을 강제한다.
function requiresManualWriteApproval(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').toLowerCase();
  const parts = normalized.split('/').filter(Boolean);
  const basename = parts.at(-1) ?? '';
  if (basename === 'package.json') return true;
  if (parts.includes('.vscode')) return true;
  return /\.(?:ps1|bat|cmd|sh)$/.test(basename);
}

export class LocalAiProtocolDriver {
  private readonly listeners = new Set<(event: LocalAiChatEvent) => void>();
  private readonly eventQueue: LocalAiChatEvent[] = [];
  private session?: DriverStartRequest;
  private model: string;
  private mode: ChatPermissionMode = 'ask';
  private seq = 0;
  private active?: { controller: AbortController; done: Promise<void> };
  private closing?: Promise<void>;
  private pending?: { event: ApprovalPayload; resolve: (result: string) => void; manualOnly: boolean };

  constructor(private readonly options: LocalAiProtocolOptions) {
    this.model = options.model;
  }

  async start(request: DriverStartRequest): Promise<DriverStartResult> {
    if (this.session || this.closing) throw new Error('로컬 AI 세션을 다시 시작할 수 없습니다.');
    this.session = request;
    this.model = request.selection?.model ?? this.model;
    this.mode = request.permissionMode === 'full-access' ? 'ask' : request.permissionMode;
    const result = { providerSessionId: null, resumed: false, model: this.model, effort: null };
    this.emit({ type: 'session.bound', cli: 'local-ai', engine: 'local-ai', cliVersion: null, permissionMode: this.mode, ...result });
    return result;
  }

  async sendTurn(parts: readonly UserInputPart[], origin: TurnOrigin): Promise<SendTurnResult> {
    if (this.closing) return { accepted: false, reason: 'exited' };
    if (!this.session) return { accepted: false, reason: 'not-started' };
    if (this.active) return { accepted: false, reason: this.pending ? 'awaiting-approval' : 'busy' };
    if (parts.some(part => part.type !== 'text')) {
      return { accepted: false, reason: 'empty-input', message: '로컬 AI에는 텍스트 입력만 보낼 수 있습니다.' };
    }
    const prompt = parts.map(part => part.type === 'text' ? part.text : '').join('\n');
    if (!prompt.trim()) return { accepted: false, reason: 'empty-input' };
    const turnId = randomUUID();
    const controller = new AbortController();
    const model = this.model;
    const workspaceRoot = this.session.cwd;
    const done = Promise.resolve().then(async () => {
      this.emit({ type: 'user.message', turnId, text: prompt, origin, attachments: [] });
      this.emit({ type: 'turn.started', turnId, origin });
      let toolCallId: string | null = null;
      let declined = false;
      const engine = new LocalAiAgentEngine({
        ...this.options, workspaceRoot, model,
        onDelta: delta => this.emit({ type: 'text.delta', turnId, messageId: turnId, delta }),
        onToolStart: ({ id, name }) => {
          toolCallId = id;
          declined = false;
          this.emit({
            type: 'tool.started', turnId, toolCallId: id, name,
            kind: Object.hasOwn(toolKinds, name) ? toolKinds[name]! : 'other', title: name,
            input: '', paths: [], parentToolCallId: null, subagentLabel: null,
          });
        },
        onToolComplete: ({ id, ok, output }) => this.emit({
          type: 'tool.completed', turnId, toolCallId: id, status: ok ? 'completed' : declined ? 'declined' : 'failed',
          output: output.slice(0, CHAT_LIMITS.toolOutputChars), exitCode: null, changes: [],
        }),
        requestApproval: async (request, signal) => {
          const result = await this.requestApproval(turnId, toolCallId, request, signal, workspaceRoot);
          declined = result !== 'allow';
          return result;
        },
      });
      try {
        await engine.run(prompt, controller.signal);
        this.active = undefined;
        this.emit({ type: 'turn.completed', turnId, stopReason: 'end_turn', usage: null });
      } catch (error) {
        this.settleApproval('deny');
        this.active = undefined;
        if (error instanceof Error && error.name === 'AbortError') {
          this.emit({ type: 'turn.completed', turnId, stopReason: 'interrupted', usage: null });
        } else {
          this.emit({
            type: 'turn.error', turnId, code: 'provider', retryable: true, gateRule: null,
            message: error instanceof Error ? error.message : '로컬 AI 작업에 실패했습니다.',
          });
        }
      }
    });
    this.active = { controller, done };
    return { accepted: true, turnId };
  }

  async interrupt(): Promise<void> {
    const active = this.active;
    active?.controller.abort();
    this.settleApproval('deny');
    await active?.done;
  }

  async decideApproval(approvalId: string, decision: ApprovalDecision, origin: ApprovalOrigin): Promise<boolean> {
    if (this.pending?.event.approvalId !== approvalId) return false;
    const trusted = origin === 'user-click' || (origin === 'proactive-policy' && !this.pending.manualOnly);
    const valid = trusted && (decision === 'allow-once' || decision === 'deny');
    this.settleApproval(valid ? decision : 'deny', trusted ? origin : undefined);
    return valid;
  }

  async setModel(selection: string | ModelSelection): Promise<boolean> {
    const model = typeof selection === 'string' ? selection : selection.model;
    if (this.closing || this.active || !model.trim()) return false;
    this.model = model;
    return true;
  }

  async setPermissionMode(mode: ChatPermissionMode): Promise<boolean> {
    if (this.closing || mode === 'full-access') return false;
    this.mode = mode;
    this.settleApproval('deny');
    return true;
  }

  close(reason: SessionExitReason): Promise<void> {
    if (!this.closing) {
      const active = this.active;
      this.closing = Promise.resolve().then(async () => {
        await active?.done;
        if (this.session) this.emit({ type: 'session.exited', reason, exitCode: null, signal: null });
        this.listeners.clear();
      });
      active?.controller.abort();
      this.settleApproval('deny');
    }
    return this.closing;
  }

  onEvent(listener: (event: LocalAiChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(payload: EventPayload): void {
    const event = { ...payload, sessionId: this.session!.sessionId, seq: ++this.seq, at: new Date().toISOString() };
    this.eventQueue.push(event);
    if (this.eventQueue.length > 1) return;
    for (const queued of this.eventQueue) {
      for (const listener of [...this.listeners]) {
        try { listener(queued); } catch { /* 구독자 오류가 턴이나 승인을 중단하지 않게 한다. */ }
      }
    }
    this.eventQueue.length = 0;
  }

  private async requestApproval(
    turnId: string, toolCallId: string | null, request: LocalAiApprovalRequest, signal: AbortSignal, workspaceRoot: string,
  ): Promise<string> {
    if (this.mode === 'plan' || this.closing || signal.aborted) return 'deny';
    const command = request.tool === 'run_command';
    const sensitiveWrite = !command && requiresManualWriteApproval(request.path);
    if (!command && !sensitiveWrite && (this.mode === 'accept-edits' || this.mode === 'proactive')) return 'allow';
    const detail = command
      ? [request.executable, ...request.args].map(arg => /[\s"]/.test(arg) ? JSON.stringify(arg) : arg).join(' ')
      : request.path;
    const gateRules = command ? classifyToolRisk({ kind: 'execute', command: detail, literalCommand: true }) : [];
    if (command && commandHasHighRiskGate(detail, workspaceRoot) && !gateRules.includes('G-08')) gateRules.push('G-08');
    const event: ApprovalPayload = {
      type: 'approval.requested', turnId, toolCallId, approvalId: randomUUID(), toolName: request.tool,
      kind: command ? 'command' : 'file-change', title: request.tool, detail: detail.slice(0, CHAT_LIMITS.approvalDetailChars),
      changes: [], allowed: ['allow-once', 'deny'], gateRules: ['G-03', ...gateRules],
    };
    // 인자 경계를 셸 문자열로 안전하게 표현할 수 없는 명령은 수동 승인으로 보낸다.
    const ambiguousCommand = command && [request.executable, ...request.args].some(arg => /["\x00-\x1f]/.test(arg));
    const manualOnly = (command && (ambiguousCommand || requiresManualCommandApproval(request.executable)
      || gateRules.some(rule => rule !== 'G-03')
      || !evaluateProactiveApproval({
        permissionMode: 'proactive', workspaceRoot,
        event: { ...event, detail, sessionId: this.session!.sessionId, seq: this.seq, at: new Date().toISOString() },
      }).autoApprove))
      || sensitiveWrite;
    return new Promise(resolve => {
      const finish = (result: string) => {
        signal.removeEventListener('abort', abort);
        resolve(result);
      };
      const abort = () => {
        if (this.pending?.event === event) this.settleApproval('deny');
      };
      this.pending = { event, resolve: finish, manualOnly };
      signal.addEventListener('abort', abort, { once: true });
      this.emit(event);
      const policy = this.options.commandPolicy;
      if (command && this.mode === 'proactive' && !manualOnly && policy && this.pending?.event === event) {
        void Promise.resolve().then(() => signal.aborted || this.pending?.event !== event ? undefined : policy(request, signal))
          .then(decision => {
            if (decision === 'allow-once' || decision === 'deny') return this.decideApproval(event.approvalId, decision, 'proactive-policy');
          }).catch(() => { /* 정책 오류 시 사용자 승인을 유지한다. */ });
      }
    });
  }

  private settleApproval(outcome: 'allow-once' | 'deny', decidedBy?: ApprovalOrigin): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    pending.resolve(outcome === 'allow-once' ? 'allow' : 'deny');
    this.emit({
      type: 'approval.resolved', turnId: pending.event.turnId, approvalId: pending.event.approvalId,
      outcome, ...(decidedBy ? { decidedBy } : {}),
    });
  }
}
