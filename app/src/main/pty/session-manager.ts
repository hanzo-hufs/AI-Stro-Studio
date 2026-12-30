import { AUTO_INPUT_ALLOWED, HUB_TIMING, type SessionState } from '../../../contracts/hub-events';
import type { CliId, CliLaunchSpec, ModelSelection, SessionRole } from '../../../contracts/cli-adapter';
import type { ModelSwitchStatePayload, ModelSwitchStatus } from '../../../contracts/ipc-channels';
import { AdapterError, assertSessionRef } from '../adapters/common';
import type { AiStroCliAdapter } from '../adapters/types';
import { stripAnsi } from '../transcript/ansi-fallback';
import { FlowControl, OutputRingBuffer, type OutputChunk } from './flow-control';
import { logPtyWriteError } from './node-pty-spawn';
import type { PtyDisposable, PtyProcessLike, PtySpawn, TreeKiller } from './types';

export type SessionSignalKind = 'userTuiRequired' | 'quotaOrAuth';

export interface SessionEvents {
  onOutput(event: { readonly sessionId: string; readonly seq: number; readonly chunk: Uint8Array }): void;
  onState(event: { readonly sessionId: string; readonly from: SessionState; readonly to: SessionState; readonly at: string }): void;
  onModelSwitch(payload: ModelSwitchStatePayload): void;
  onSignal(event: { readonly sessionId: string; readonly kind: SessionSignalKind; readonly at: string }): void;
  onExit(event: { readonly sessionId: string; readonly exitCode: number | null }): void;
  /** 정리 실패 등 사용자가 알아야 할 경고(예: taskkill 권한 거부 → 프로세스가 남았을 수 있음, 비동기 resize 실패). */
  onWarning(event: { readonly sessionId: string; readonly code: 'KILL_TREE_FAILED' | 'RESIZE_FAILED'; readonly detail: string }): void;
}

export interface PtySessionManagerOptions {
  readonly spawn: PtySpawn;
  readonly killTree: TreeKiller;
  readonly adapters: ReadonlyMap<CliId, AiStroCliAdapter>;
  readonly events?: Partial<SessionEvents>;
  readonly newId?: () => string;
  /** 렌더러 미확인 바이트 상한(넘으면 PTY pause). 기본 1 MiB. */
  readonly highWaterBytes?: number;
  /** 이 값 이하로 ACK되면 resume. 기본 256 KiB. */
  readonly lowWaterBytes?: number;
  /** 재생용 링버퍼 상한. 기본 2 MiB. */
  readonly ringBufferBytes?: number;
  readonly resizeDebounceMs?: number;
  readonly idleQuietMs?: number;
  /** kill() 뒤 종료를 기다리는 시간. 넘으면 taskkill /T /F. */
  readonly killGraceMs?: number;
  /** 종료된 세션의 상태와 재생 버퍼를 남겨 두는 시간. 지나면 목록에서 지운다. 기본 60초. */
  readonly exitedRetentionMs?: number;
}

export interface CreateSessionRequest {
  readonly cli: CliId;
  readonly role: SessionRole;
  readonly cwd: string;
  readonly selection: ModelSelection | null;
  /** 알고 있는 CLI 세션 ID(모델 전환 시 resume에 쓴다). */
  readonly sessionRef: string | null;
  /** true면 sessionRef로 이어서 시작한다. */
  readonly resume?: boolean;
  /** 처음부터 초고비용 모델·effort로 띄우는 것을 사용자가 승인했는지(G-19). 기본 false. */
  readonly allowHighCost?: boolean;
}

export interface SessionInfo {
  readonly id: string;
  readonly cli: CliId;
  readonly role: SessionRole;
  readonly cwd: string;
  readonly state: SessionState;
  readonly pid: number | null;
  readonly selection: ModelSelection | null;
  readonly sessionRef: string | null;
}

/**
 * 입력 출처.
 * - user: 사용자가 직접 친 입력 → 화면 판정을 새로 시작한다(BUSY).
 * - automation: 체이닝 엔진의 자동 입력 → IDLE_PROMPT에서만 허용.
 * - terminal: 단말(xterm)이 스스로 내는 보고(DA/CPR 응답, 초점 들어옴·나감) → PTY에 쓰기만 하고 세션 상태는 건드리지 않는다.
 */
export type InputSource = 'user' | 'automation' | 'terminal';

interface Session {
  readonly id: string;
  readonly cli: CliId;
  readonly role: SessionRole;
  readonly cwd: string;
  readonly adapter: AiStroCliAdapter;
  selection: ModelSelection | null;
  sessionRef: string | null;
  state: SessionState;
  pty: PtyProcessLike | null;
  ptyExited: boolean;
  killRequested: boolean;
  /** kill()이 요청됨 → 진행 중인 전환은 새 프로세스를 띄우지 않는다. */
  closing: boolean;
  /** 마지막으로 적용한 터미널 크기(재기동 시 유지). */
  size: { cols: number; rows: number } | null;
  switching: boolean;
  generation: number;
  stoppingGeneration: number | null;
  stopPromise: Promise<void> | null;
  termination: { readonly attempts: number; readonly failed: boolean } | null;
  listeners: PtyDisposable[];
  exitWaiters: (() => void)[];
  seq: number;
  ring: OutputRingBuffer;
  flow: FlowControl;
  /** ANSI 제거한 최근 출력 꼬리(화면 감지용). 사용자 입력 시 비운다. */
  tail: string;
  tuiSignaled: boolean;
  quotaSignaled: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  resizeTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingSwitch {
  readonly switchId: string;
  readonly sessionId: string;
  readonly from: ModelSelection;
  readonly to: ModelSelection;
}

const TAIL_MAX_CHARS = 4096;
const IDLE_CHECK_LINES = 8;
const MAX_INPUT_BYTES = 64 * 1024;
const MAX_COLS = 1000;
const MAX_ROWS = 1000;
const NO_SELECTION: ModelSelection = { model: '', effort: null };
/** 자동 입력에서 막는 제어 문자(탭·CR·LF 제외: Ctrl+C, ESC 시퀀스 등). */
const AUTOMATION_CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/**
 * CLI PTY 세션 관리(C-01·C-02·C-03).
 * - 자동 입력은 IDLE_PROMPT에서만(AUTO_INPUT_ALLOWED), 승인·선택 화면은 AWAITING_USER_TUI로 사용자에게 넘긴다.
 * - 모델 전환은 유휴 상태에서 기존 PTY를 안전 종료 후 --resume + 새 모델로 재기동, 초고비용 승격은 G-19 승인 대기.
 * - 종료는 kill() → 유예 → taskkill /T /F로 고아 프로세스를 남기지 않는다.
 */
export class PtySessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly pendingSwitches = new Map<string, PendingSwitch>();
  private readonly encoder = new TextEncoder();
  private readonly opts: Required<Omit<PtySessionManagerOptions, 'events' | 'newId'>>;
  private readonly events: Partial<SessionEvents>;
  private readonly newId: () => string;
  private switchCounter = 0;

  constructor(options: PtySessionManagerOptions) {
    this.opts = {
      spawn: options.spawn,
      killTree: options.killTree,
      adapters: options.adapters,
      highWaterBytes: options.highWaterBytes ?? 1024 * 1024,
      lowWaterBytes: options.lowWaterBytes ?? 256 * 1024,
      ringBufferBytes: options.ringBufferBytes ?? 2 * 1024 * 1024,
      resizeDebounceMs: options.resizeDebounceMs ?? 100,
      idleQuietMs: options.idleQuietMs ?? HUB_TIMING.idlePromptQuietMs,
      killGraceMs: options.killGraceMs ?? 3000,
      exitedRetentionMs: options.exitedRetentionMs ?? 60_000,
    };
    this.events = options.events ?? {};
    let n = 0;
    this.newId = options.newId ?? (() => `pty-${Date.now().toString(36)}-${++n}`);
  }

  // ── 조회 ──────────────────────────────────────────────────────────
  get(id: string): SessionInfo | undefined {
    const s = this.sessions.get(id);
    return s === undefined ? undefined : this.info(s);
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => this.info(s));
  }

  getTerminationStatus(id: string): Session['termination'] {
    return this.sessions.get(id)?.termination ?? null;
  }

  replay(id: string, afterSeq: number): OutputChunk[] {
    return this.sessions.get(id)?.ring.since(afterSeq) ?? [];
  }

  // ── 생성 ──────────────────────────────────────────────────────────
  create(req: CreateSessionRequest): SessionInfo {
    const adapter = this.opts.adapters.get(req.cli);
    if (adapter === undefined) throw new Error(`등록되지 않은 CLI 어댑터입니다: ${req.cli}`);
    if (req.sessionRef !== null) assertSessionRef(req.sessionRef);
    if (req.selection !== null && req.allowHighCost !== true && adapter.modelSwitch.isHighCostUpgrade(NO_SELECTION, req.selection)) {
      throw new AdapterError('HIGH_COST_APPROVAL_REQUIRED', '초고비용 모델·effort로 시작하려면 사용자 승인이 필요합니다(G-19).');
    }
    // 실행 명세를 먼저 만든다: 금지 플래그·잘못된 값이면 프로세스를 띄우지 않는다.
    const spec =
      req.resume === true && req.sessionRef !== null
        ? adapter.launchResumed(req.role, req.cwd, req.sessionRef, req.selection)
        : adapter.launch(req.role, req.cwd, req.selection);

    const s: Session = {
      id: this.newId(),
      cli: req.cli,
      role: req.role,
      cwd: req.cwd,
      adapter,
      selection: req.selection,
      sessionRef: req.sessionRef,
      state: 'STARTING',
      pty: null,
      ptyExited: true,
      killRequested: false,
      closing: false,
      size: null,
      switching: false,
      generation: 0,
      stoppingGeneration: null,
      stopPromise: null,
      termination: null,
      listeners: [],
      exitWaiters: [],
      seq: 0,
      ring: new OutputRingBuffer(this.opts.ringBufferBytes),
      flow: new FlowControl(this.opts.highWaterBytes, this.opts.lowWaterBytes),
      tail: '',
      tuiSignaled: false,
      quotaSignaled: false,
      idleTimer: null,
      resizeTimer: null,
    };
    this.attach(s, spec);
    this.sessions.set(s.id, s);
    return this.info(s);
  }

  setSessionRef(id: string, sessionRef: string): void {
    const s = this.require(id);
    assertSessionRef(sessionRef);
    s.sessionRef = sessionRef;
  }

  // ── 입력 · 크기 · ACK · 일시정지 ─────────────────────────────────
  /** 입력을 쓴다. 자동 입력은 AUTO_INPUT_ALLOWED 상태(IDLE_PROMPT)에서만 허용. 단말 보고는 상태를 바꾸지 않는다. 썼으면 true. */
  input(id: string, data: string, source: InputSource): boolean {
    const s = this.sessions.get(id);
    if (s === undefined || s.pty === null || s.ptyExited || s.closing || s.state === 'EXITED' || s.state === 'SWITCHING_MODEL') return false;
    if (data === '' || Buffer.byteLength(data, 'utf8') > MAX_INPUT_BYTES) return false;
    if (source === 'automation' && (!AUTO_INPUT_ALLOWED[s.state] || AUTOMATION_CONTROL_CHARS.test(data))) return false;
    try {
      s.pty.write(data);
    } catch (error) {
      logPtyWriteError(error);
      void this.kill(id).catch((err: unknown) => console.error('PTY 종료 실패', err));
      return false;
    }
    // 단말 보고에는 CLI가 화면을 다시 그리지 않을 수 있다. 프롬프트 기록(tail)을 지우거나 BUSY로 바꾸면
    // 새 출력이 올 때까지 "작업 중"에 갇히므로(터미널을 누르기만 해도 재현) 상태 판정에서 뺀다.
    if (source === 'terminal') return true;
    s.tail = '';
    s.tuiSignaled = false;
    s.quotaSignaled = false;
    if (s.state !== 'PAUSED') {
      this.setState(s, 'BUSY');
      this.armIdleTimer(s);
    }
    return true;
  }

  resize(id: string, cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > MAX_COLS || rows > MAX_ROWS) {
      throw new RangeError(`터미널 크기가 올바르지 않습니다: ${cols}x${rows}`);
    }
    const s = this.sessions.get(id);
    if (s === undefined) return;
    if (s.resizeTimer !== null) clearTimeout(s.resizeTimer);
    const gen = s.generation;
    s.resizeTimer = setTimeout(() => {
      s.resizeTimer = null;
      s.size = { cols, rows };
      if (s.generation !== gen || s.pty === null || s.ptyExited || s.killRequested || s.closing || s.state === 'EXITED') return;
      try {
        s.pty.resize(cols, rows);
      } catch (error) {
        // CRASH-A03: ConPTY·네이티브 상태 오류가 이벤트 루프로 전파되지 않게 모든 예외를 삼키고 경고로 남긴다.
        const detail = error instanceof Error ? error.message : String(error);
        if (detail !== 'Cannot resize a pty that has already exited') {
          this.events.onWarning?.({ sessionId: s.id, code: 'RESIZE_FAILED', detail: `터미널 크기 변경 실패(${cols}x${rows}): ${detail}` });
        }
      }
    }, this.opts.resizeDebounceMs);
  }

  ack(id: string, seq: number): void {
    const s = this.sessions.get(id);
    if (s === undefined || !Number.isFinite(seq)) return;
    if (s.flow.ack(seq) && s.pty !== null && !s.ptyExited) s.pty.resume();
  }

  /** 자동화 일시정지(PAUSED). 해제하면 화면을 다시 판정한다. */
  setPaused(id: string, paused: boolean): void {
    const s = this.require(id);
    if (s.state === 'EXITED' || s.state === 'SWITCHING_MODEL') return;
    if (paused) {
      this.clearIdleTimer(s);
      this.setState(s, 'PAUSED');
      return;
    }
    if (s.state !== 'PAUSED') return;
    if (this.matches(s.adapter.detection.userTuiRequired, s.tail)) this.setState(s, 'AWAITING_USER_TUI');
    else if (this.promptVisible(s)) this.setState(s, 'IDLE_PROMPT');
    else {
      this.setState(s, 'BUSY');
      this.armIdleTimer(s);
    }
  }

  // ── 종료 ──────────────────────────────────────────────────────────
  async kill(id: string): Promise<void> {
    const s = this.sessions.get(id);
    if (s === undefined || s.state === 'EXITED') return;
    s.closing = true;
    await this.stopProcess(s);
    this.finalizeExit(s, null); // 정상 종료 이벤트로 이미 EXITED면 아무것도 하지 않는다.
  }

  async disposeAll(): Promise<void> {
    for (const pending of [...this.pendingSwitches.keys()]) this.pendingSwitches.delete(pending);
    await Promise.all([...this.sessions.keys()].map((id) => this.kill(id)));
  }

  // ── 모델 전환 ─────────────────────────────────────────────────────
  async switchModel(id: string, to: ModelSelection): Promise<ModelSwitchStatePayload> {
    const s = this.require(id);
    const from = s.selection ?? NO_SELECTION;
    const switchId = `${s.id}:switch-${++this.switchCounter}`;
    const reason = this.switchBlockReason(s, to);
    if (reason !== null) return this.emitSwitch({ switchId, sessionId: s.id, from, to }, 'failed', false, reason);

    if (s.adapter.modelSwitch.isHighCostUpgrade(from, to)) {
      const pending: PendingSwitch = { switchId, sessionId: s.id, from, to };
      this.dropPendingSwitches(s.id); // 세션당 승인 대기는 하나만
      this.pendingSwitches.set(switchId, pending);
      return this.emitSwitch(pending, 'awaiting-approval', true, '초고비용 모델·effort로 올라가는 전환이라 사용자 승인이 필요합니다(G-19).');
    }
    return this.performSwitch(s, { switchId, sessionId: s.id, from, to }, false);
  }

  /** G-19 승인 결과. 대기 중인 전환이 없으면 null. */
  async decideModelSwitch(switchId: string, approve: boolean): Promise<ModelSwitchStatePayload | null> {
    const pending = this.pendingSwitches.get(switchId);
    if (pending === undefined) return null;
    this.pendingSwitches.delete(switchId);
    if (!approve) return this.emitSwitch(pending, 'rejected', true, '사용자가 전환을 거절했습니다.');
    const s = this.sessions.get(pending.sessionId);
    if (s === undefined) return this.emitSwitch(pending, 'failed', true, '세션이 없습니다.');
    const reason = this.switchBlockReason(s, pending.to);
    if (reason !== null) return this.emitSwitch(pending, 'failed', true, reason);
    return this.performSwitch(s, pending, true);
  }

  // ── 내부 ──────────────────────────────────────────────────────────
  private switchBlockReason(s: Session, to: ModelSelection): string | null {
    if (s.closing) return '종료 중인 세션은 모델을 전환할 수 없습니다.';
    if (s.sessionRef === null) return 'resume할 CLI 세션 참조가 없어 전환할 수 없습니다.';
    if (s.state !== 'IDLE_PROMPT') return `입력 대기(IDLE_PROMPT) 상태에서만 전환합니다. 현재: ${s.state}`;
    try {
      s.adapter.modelSwitch.modelArgs(to);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  private async performSwitch(s: Session, sw: PendingSwitch, highCost: boolean): Promise<ModelSwitchStatePayload> {
    let spec: CliLaunchSpec;
    try {
      // 기존 프로세스를 멈추기 전에 새 실행 명세를 만든다(실패하면 기존 세션 유지).
      spec = s.adapter.launchResumed(s.role, s.cwd, s.sessionRef ?? '', sw.to);
    } catch (err) {
      return this.emitSwitch(sw, 'failed', highCost, err instanceof Error ? err.message : String(err));
    }

    this.clearIdleTimer(s);
    this.setState(s, 'SWITCHING_MODEL');
    this.emitSwitch(sw, 'restarting', highCost, null);
    s.switching = true;
    try {
      await this.stopProcess(s);
      if (s.closing || s.state === 'EXITED') {
        // 전환 중 세션 종료 요청 → 새 프로세스를 띄우지 않는다(고아 방지).
        s.switching = false;
        this.finalizeExit(s, null);
        return this.emitSwitch(sw, 'failed', highCost, '세션이 종료되어 모델 전환을 취소했습니다.');
      }
      s.killRequested = false;
      s.flow = new FlowControl(this.opts.highWaterBytes, this.opts.lowWaterBytes);
      s.tail = '';
      s.tuiSignaled = false;
      s.quotaSignaled = false;
      this.attach(s, spec);
      s.selection = sw.to;
    } catch (err) {
      s.switching = false;
      const reason = err instanceof Error ? err.message : String(err);
      if (!s.ptyExited && s.termination?.failed) {
        return this.emitSwitch(sw, 'failed', highCost, `기존 프로세스를 종료하지 못했습니다: ${reason}`);
      }
      this.finalizeExit(s, null);
      return this.emitSwitch(sw, 'failed', highCost, `새 프로세스를 시작하지 못해 세션이 종료되었습니다: ${reason}`);
    }
    s.switching = false;
    this.setState(s, 'STARTING');
    return this.emitSwitch(sw, 'resumed', highCost, null);
  }

  private attach(s: Session, spec: CliLaunchSpec): void {
    for (const d of s.listeners) d.dispose(); // 이전 프로세스 리스너 해제
    s.listeners = [];
    const pty = this.opts.spawn(spec.command, spec.args, {
      name: spec.pty.name,
      cols: s.size?.cols ?? spec.pty.cols,
      rows: s.size?.rows ?? spec.pty.rows,
      cwd: spec.cwd,
      env: spec.env,
      useConptyDll: true,
    });
    const gen = ++s.generation;
    s.pty = pty;
    s.ptyExited = false;
    s.termination = null;
    s.listeners = [
      pty.onData((data) => {
        if (s.generation === gen) this.handleData(s, data);
      }),
      pty.onExit((e) => this.handleExit(s, gen, e.exitCode)),
    ];
  }

  private handleData(s: Session, data: string): void {
    if (s.closing) return;
    const chunk = this.encoder.encode(data);
    const seq = ++s.seq;
    s.ring.push(seq, chunk);
    this.events.onOutput?.({ sessionId: s.id, seq, chunk });
    if (s.flow.sent(seq, chunk.byteLength)) s.pty?.pause();

    s.tail = (s.tail + stripAnsi(data)).slice(-TAIL_MAX_CHARS);
    const at = new Date().toISOString();
    if (!s.quotaSignaled && this.matches(s.adapter.detection.quotaOrAuth, s.tail)) {
      s.quotaSignaled = true;
      this.events.onSignal?.({ sessionId: s.id, kind: 'quotaOrAuth', at });
    }
    if (s.state === 'PAUSED' || s.state === 'SWITCHING_MODEL' || s.state === 'EXITED') return;

    if (this.matches(s.adapter.detection.userTuiRequired, s.tail)) {
      this.clearIdleTimer(s);
      this.setState(s, 'AWAITING_USER_TUI');
      if (!s.tuiSignaled) {
        s.tuiSignaled = true;
        this.events.onSignal?.({ sessionId: s.id, kind: 'userTuiRequired', at });
      }
      return;
    }
    if (s.state === 'AWAITING_USER_TUI') return;
    this.setState(s, 'BUSY');
    this.armIdleTimer(s);
  }

  private handleExit(s: Session, gen: number, exitCode: number): void {
    if (gen !== s.generation) return;
    s.ptyExited = true;
    if (s.termination?.failed) s.termination = { ...s.termination, failed: false };
    const pty = s.pty;
    // 자식이 스스로 끝나도 ConPTY 핸들을 명시적으로 해제한다(TASK-013 실측).
    if (!s.killRequested && pty !== null) {
      try {
        pty.kill();
      } catch {
        // 이미 해제됨
      }
    }
    const waiters = s.exitWaiters;
    s.exitWaiters = [];
    for (const w of waiters) w();
    if (s.switching) return;
    this.finalizeExit(s, exitCode);
  }

  private finalizeExit(s: Session, exitCode: number | null): void {
    if (s.state === 'EXITED') return;
    s.generation += 1; // 이후 늦게 오는 이벤트 무시
    s.ptyExited = true;
    for (const d of s.listeners) d.dispose();
    s.listeners = [];
    this.clearIdleTimer(s);
    if (s.resizeTimer !== null) clearTimeout(s.resizeTimer);
    s.resizeTimer = null;
    this.dropPendingSwitches(s.id);
    this.setState(s, 'EXITED');
    // 마지막 출력을 다시 받아 갈 시간을 준 뒤 버퍼(최대 2 MiB)까지 함께 놓는다. EXITED 세션은 다시 살아나지 않는다.
    setTimeout(() => this.sessions.delete(s.id), this.opts.exitedRetentionMs).unref();
    this.events.onExit?.({ sessionId: s.id, exitCode });
  }

  /** kill() 후 유예 시간 안에 끝나지 않으면 taskkill /T /F로 트리를 정리한다. 세대당 단일 종료 Promise를 공유한다(CRASH-A06). */
  private stopProcess(s: Session): Promise<void> {
    const pty = s.pty;
    if (pty === null || s.ptyExited) return Promise.resolve();
    const gen = s.generation;
    if (s.stopPromise !== null && s.stoppingGeneration === gen) return s.stopPromise;

    s.killRequested = true;
    const attempts = (s.termination?.attempts ?? 0) + 1;
    const run = (async () => {
      let waiter: (() => void) | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const exited = new Promise<boolean>((resolve) => {
          waiter = () => resolve(true);
          s.exitWaiters.push(waiter);
        });
        try {
          pty.kill();
        } catch {
          // 이미 종료 중
        }
        const timeout = new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), this.opts.killGraceMs);
        });
        const ok = await Promise.race([exited, timeout]);
        if (timer !== undefined) clearTimeout(timer);
        if (!ok && s.generation === gen && !s.ptyExited) {
          try { await this.opts.killTree(pty.pid); }
          catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause);
            const message = `프로세스 트리 정리 실패(PID ${pty.pid}): ${detail}`;
            try { this.events.onWarning?.({ sessionId: s.id, code: 'KILL_TREE_FAILED', detail: message }); }
            catch { /* 경고 콜백 오류는 종료 결과를 바꾸지 않는다. */ }
            if (s.generation !== gen || s.ptyExited) return;
            s.termination = { attempts, failed: true };
            s.closing = true;
            this.clearIdleTimer(s);
            this.dropPendingSwitches(s.id);
            throw new Error(message, { cause });
          }
          s.termination = { attempts, failed: false };
          if (s.generation === gen) {
            s.ptyExited = true;
            for (const d of s.listeners) d.dispose();
            s.listeners = [];
            const remaining = s.exitWaiters.splice(0);
            for (const w of remaining) w();
          }
        } else if (s.termination !== null) {
          s.termination = { attempts, failed: false };
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (waiter !== null) {
          const idx = s.exitWaiters.indexOf(waiter);
          if (idx >= 0) s.exitWaiters.splice(idx, 1);
        }
        if (s.stoppingGeneration === gen) {
          s.stopPromise = null;
          s.stoppingGeneration = null;
        }
      }
    })();

    s.stoppingGeneration = gen;
    s.stopPromise = run;
    return run;
  }

  private dropPendingSwitches(sessionId: string): void {
    for (const [key, pending] of this.pendingSwitches) if (pending.sessionId === sessionId) this.pendingSwitches.delete(key);
  }

  private armIdleTimer(s: Session): void {
    this.clearIdleTimer(s);
    s.idleTimer = setTimeout(() => {
      s.idleTimer = null;
      if (s.state === 'BUSY' || s.state === 'STARTING') {
        if (this.promptVisible(s)) this.setState(s, 'IDLE_PROMPT');
      }
    }, this.opts.idleQuietMs);
  }

  private clearIdleTimer(s: Session): void {
    if (s.idleTimer !== null) clearTimeout(s.idleTimer);
    s.idleTimer = null;
  }

  /** 최근 몇 줄에 입력 대기 프롬프트가 보이는지. */
  private promptVisible(s: Session): boolean {
    const recent = s.tail.split('\n').slice(-IDLE_CHECK_LINES).join('\n');
    return this.matches(s.adapter.detection.idlePrompt, recent);
  }

  private matches(patterns: readonly RegExp[], text: string): boolean {
    return text !== '' && patterns.some((p) => {
      p.lastIndex = 0;
      return p.test(text);
    });
  }

  private setState(s: Session, to: SessionState): void {
    if (s.state === to) return;
    const from = s.state;
    s.state = to;
    this.events.onState?.({ sessionId: s.id, from, to, at: new Date().toISOString() });
  }

  private emitSwitch(sw: PendingSwitch, status: ModelSwitchStatus, highCostUpgrade: boolean, detail: string | null): ModelSwitchStatePayload {
    const payload: ModelSwitchStatePayload = { switchId: sw.switchId, sessionId: sw.sessionId, from: sw.from, to: sw.to, status, highCostUpgrade, detail };
    this.events.onModelSwitch?.(payload);
    return payload;
  }

  private require(id: string): Session {
    const s = this.sessions.get(id);
    if (s === undefined) throw new Error(`세션이 없습니다: ${id}`);
    return s;
  }

  private info(s: Session): SessionInfo {
    return {
      id: s.id,
      cli: s.cli,
      role: s.role,
      cwd: s.cwd,
      state: s.state,
      pid: s.pty === null ? null : s.pty.pid,
      selection: s.selection,
      sessionRef: s.sessionRef,
    };
  }
}
