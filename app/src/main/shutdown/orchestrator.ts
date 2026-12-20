/**
 * TASK-095 (DEC-95): 안전 종료 오케스트레이터.
 *   S1 인수인계서(앱 자동 생성 + Head 맥락 요약 선택) → S2 Body 임시 중단 → S3 모든 세션 정상 종료 → S4 정리 → S5 종료.
 * - 모든 단계에 제한 시간이 있고, 실패·시간 초과는 기록한 채 다음 단계로 간다(종료를 영구히 막지 않는다).
 * - 강제 종료는 어느 단계에서든 즉시 처리한다: 남은 단계를 건너뛰고 표식(동기·원자 쓰기)을 남긴 뒤 정리·종료만 한다.
 * - 취소는 S3 시작 전까지 가능하다. 이 모듈은 창·IPC·세션 구현을 모르고 주입된 인터페이스만 쓴다(연결은 TASK-096).
 */
import { buildHandoverMarkdown, inline } from './handover';
import { redactSecrets } from './mask';
import { serializeResumeSidecar, sidecarFromBodies } from './resume-sidecar';
import {
  DEFAULT_FORCED_MARKER_PATH, DEFAULT_HANDOVER_PATH, DEFAULT_RESUME_SIDECAR_PATH, DEFAULT_TIMEOUTS,
  type BodySuspendRecord, type Clock, type FileStore, type ForcedMarker, type HeadSummarySkipReason, type ShutdownKind,
  type ShutdownOptions, type ShutdownProgress, type ShutdownSessionInfo, type ShutdownStepId, type ShutdownStepState, type ShutdownStepStatus, type ShutdownTimeouts,
} from './types';

const STEP_ORDER: readonly ShutdownStepId[] = ['handover', 'suspend-bodies', 'stop-sessions', 'cleanup', 'quit'];

export const systemClock: Clock = {
  now: () => Date.now(),
  timer(ms) {
    let handle: ReturnType<typeof setTimeout> | undefined;
    const promise = new Promise<void>((resolve) => { handle = setTimeout(resolve, ms); });
    return { promise, cancel: () => { if (handle !== undefined) clearTimeout(handle); } };
  },
};

type Outcome<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'error'; readonly error: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'aborted' };

interface StepResult {
  readonly status: Extract<ShutdownStepStatus, 'done' | 'skipped' | 'failed'>;
  readonly detail?: string | null;
}

export type CancelResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'not-running' | 'too-late' };

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300);

const HEAD_PROMPT = [
  '앱이 곧 종료됩니다. 재시작 뒤 이어서 일할 수 있도록 맥락을 요약해 주세요.',
  '진행 중인 안건, 보류 중인 결정, 다음에 할 일을 짧게 적어 주세요.',
  '비밀값·토큰·명령 본문은 쓰지 마세요.',
].join(' ');

export class ShutdownOrchestrator {
  private readonly session: ShutdownOptions['session'];
  private readonly head: ShutdownOptions['head'];
  private readonly files: FileStore;
  private readonly hooks: ShutdownOptions['hooks'];
  private readonly clock: Clock;
  private readonly timeouts: ShutdownTimeouts;
  private readonly mask: (text: string) => string;
  private readonly handoverPath: string;
  private readonly markerPath: string;
  private readonly resumeSidecarPath: string;
  private readonly maxHandoverChars: number;
  private readonly maxSummaryChars: number;
  private readonly makeRunId: () => string;
  private readonly statusRevision: () => Promise<string | null>;

  private progress: ShutdownProgress;
  private readonly subscribers = new Set<(progress: ShutdownProgress) => void>();
  private runActive = false;
  private cancelRequested = false;
  private forced = false;
  private quitIssued = false;
  private snapshot: readonly ShutdownSessionInfo[] = [];
  private summaryText: string | null = null;
  private firstWrite = true;
  private sidecarWritten = false;
  private cleanupPromise: Promise<string | null> | null = null;
  private forcePromise: Promise<ShutdownProgress> | null = null;
  private donePromise: Promise<ShutdownProgress>;
  private doneSettled = false;
  private resolveDone: (progress: ShutdownProgress) => void = () => undefined;
  private resolveForce: (progress: ShutdownProgress) => void = () => undefined;
  private readonly abortPromise: Promise<void>;
  private resolveAbort: () => void = () => undefined;
  private cancelPromise: Promise<void>;
  private resolveCancel: () => void = () => undefined;

  constructor(options: ShutdownOptions) {
    this.session = options.session;
    this.head = options.head;
    this.files = options.files;
    this.hooks = options.hooks;
    this.clock = options.clock ?? systemClock;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
    this.mask = options.mask ?? redactSecrets;
    this.handoverPath = options.paths?.handover ?? DEFAULT_HANDOVER_PATH;
    this.markerPath = options.paths?.forcedMarker ?? DEFAULT_FORCED_MARKER_PATH;
    this.resumeSidecarPath = options.paths?.resumeSidecar ?? DEFAULT_RESUME_SIDECAR_PATH;
    this.maxHandoverChars = options.maxHandoverChars ?? 60_000;
    this.maxSummaryChars = options.maxSummaryChars ?? 4_000;
    this.makeRunId = options.makeRunId ?? (() => `shutdown-${Date.now().toString(36)}`);
    this.statusRevision = options.statusRevision ?? (async () => null);
    this.abortPromise = new Promise<void>((resolve) => { this.resolveAbort = resolve; });
    this.cancelPromise = new Promise<void>((resolve) => { this.resolveCancel = resolve; });
    this.donePromise = new Promise<ShutdownProgress>((resolve) => { this.resolveDone = resolve; });
    this.progress = this.freshProgress('', 'normal', 'idle');
  }

  // ───────── 공개 API ─────────

  getProgress(): ShutdownProgress {
    return JSON.parse(JSON.stringify(this.progress)) as ShutdownProgress;
  }

  /** 진행 상태 구독. 구독 해제 함수를 돌려준다. 구독자 예외는 흐름에 영향을 주지 않는다. */
  subscribe(callback: (progress: ShutdownProgress) => void): () => void {
    this.subscribers.add(callback);
    return () => { this.subscribers.delete(callback); };
  }

  /** 현재(또는 마지막) 흐름이 끝났을 때 최종 상태로 풀리는 약속. */
  whenDone(): Promise<ShutdownProgress> {
    return this.donePromise;
  }

  /** 종료 흐름 시작. 이미 진행 중이거나 끝났으면 새 흐름을 만들지 않고 현재 상태를 돌려준다(`started: false`). */
  start(): { readonly started: boolean; readonly progress: ShutdownProgress } {
    if (this.runActive || this.forced || this.quitIssued) return { started: false, progress: this.getProgress() };
    this.beginRun('normal');
    void this.run();
    return { started: true, progress: this.getProgress() };
  }

  /** S3 시작 전까지 취소할 수 있다. */
  cancel(): CancelResult {
    if (!this.runActive || this.forced) return { ok: false, reason: 'not-running' };
    const stop = this.stepOf('stop-sessions');
    if (stop.status !== 'pending') return { ok: false, reason: 'too-late' };
    this.cancelRequested = true;
    this.resolveCancel();
    return { ok: true };
  }

  /** 강제 종료: 어느 단계에서든 즉시. 남은 단계를 건너뛰고 표식을 남긴 뒤 정리·종료만 한다. 여러 번 불러도 종료는 한 번이다. */
  forceQuit(): Promise<ShutdownProgress> {
    if (this.forcePromise) return this.forcePromise;
    if (this.quitIssued) return Promise.resolve(this.getProgress());
    this.forced = true;
    // 약속을 먼저 걸어 두어, 진행 구독자가 동기 구간에서 다시 불러도 두 번째 강제 종료가 시작되지 않게 한다.
    this.forcePromise = new Promise<ShutdownProgress>((resolve) => { this.resolveForce = resolve; });
    this.resolveAbort();
    void this.doForce().then((progress) => this.resolveForce(progress), () => this.resolveForce(this.getProgress()));
    return this.forcePromise;
  }

  // ───────── 상태 관리 ─────────

  private freshProgress(runId: string, kind: ShutdownKind, flow: ShutdownProgress['flow']): ShutdownProgress {
    const timeoutOf = (id: ShutdownStepId): number => ({
      handover: this.timeouts.stepHandover, 'suspend-bodies': this.timeouts.stepSuspend, 'stop-sessions': this.timeouts.stepStop,
      cleanup: this.timeouts.stepCleanup, quit: this.timeouts.stepCleanup,
    }[id]);
    return {
      runId, kind, flow, startedAt: null, finishedAt: null,
      steps: STEP_ORDER.map((id): ShutdownStepState => ({ id, status: 'pending', startedAt: null, finishedAt: null, timeoutMs: timeoutOf(id), detail: null })),
      bodies: [],
      headSummary: { status: 'pending', reason: null },
      handover: { path: this.handoverPath, written: false, truncated: false, error: null },
      forcedMarkerWritten: false,
    };
  }

  private beginRun(kind: ShutdownKind): void {
    this.progress = { ...this.freshProgress(this.makeRunId(), kind, kind === 'forced' ? 'forced' : 'running'), startedAt: this.clock.now() };
    this.runActive = true;
    this.cancelRequested = false;
    this.cancelPromise = new Promise<void>((resolve) => { this.resolveCancel = resolve; });
    this.summaryText = null;
    this.firstWrite = true;
    this.sidecarWritten = false;
    this.snapshot = [];
    // 이미 풀린 약속만 새로 만든다(시작 전에 `whenDone()`을 받아 둔 쪽이 영원히 기다리지 않게).
    if (this.doneSettled) {
      this.donePromise = new Promise<ShutdownProgress>((resolve) => { this.resolveDone = resolve; });
      this.doneSettled = false;
    }
    this.emit();
  }

  private settleDone(): void {
    this.doneSettled = true;
    this.resolveDone(this.getProgress());
  }

  private emit(): void {
    if (this.subscribers.size === 0) return;
    const snapshot = this.getProgress();
    for (const callback of [...this.subscribers]) {
      try { callback(snapshot); } catch { /* 화면 오류가 종료 흐름을 막지 않는다 */ }
    }
  }

  private patch(change: Partial<ShutdownProgress>): void {
    this.progress = { ...this.progress, ...change };
    this.emit();
  }

  private stepOf(id: ShutdownStepId): ShutdownStepState {
    return this.progress.steps.find((step) => step.id === id)!;
  }

  private setStep(id: ShutdownStepId, status: ShutdownStepStatus, detail: string | null = null): void {
    const now = this.clock.now();
    const steps = this.progress.steps.map((step) => {
      if (step.id !== id) return step;
      return {
        ...step, status, detail: detail ?? step.detail,
        startedAt: status === 'running' ? now : step.startedAt,
        finishedAt: status === 'running' || status === 'pending' ? null : now,
      };
    });
    this.patch({ steps });
  }

  private skipRemaining(detail: string, from = 0): void {
    for (const id of STEP_ORDER.slice(from)) {
      const status = this.stepOf(id).status;
      if (status === 'pending' || status === 'running') this.setStep(id, 'skipped', detail);
    }
  }

  // ───────── 시간 제한 ─────────

  private async guarded<T>(operation: () => Promise<T>, ms: number, abortable = true, cancellable = false): Promise<Outcome<T>> {
    if (abortable && this.forced) return { kind: 'aborted' }; // 강제 종료 뒤에는 새 작업을 시작하지 않는다.
    if (cancellable && this.cancelRequested) return { kind: 'aborted' };
    const timer = this.clock.timer(ms);
    const racers: Promise<Outcome<T>>[] = [
      Promise.resolve().then(operation).then((value): Outcome<T> => ({ kind: 'ok', value }), (error: unknown): Outcome<T> => ({ kind: 'error', error: errorText(error) })),
      timer.promise.then((): Outcome<T> => ({ kind: 'timeout' })),
    ];
    if (abortable) racers.push(this.abortPromise.then((): Outcome<T> => ({ kind: 'aborted' })));
    if (cancellable) racers.push(this.cancelPromise.then((): Outcome<T> => ({ kind: 'aborted' })));
    try {
      return await Promise.race(racers);
    } finally {
      timer.cancel();
    }
  }

  /** 단계 실행. 강제 종료가 가로챘으면 `'aborted'`. */
  private async runStep(id: ShutdownStepId, work: () => Promise<StepResult>, cancellable = false): Promise<'ok' | 'aborted' | 'cancelled'> {
    if (this.forced) return 'aborted';
    if (cancellable && this.cancelRequested) return 'cancelled';
    this.setStep(id, 'running');
    const outcome = await this.guarded(work, this.stepOf(id).timeoutMs, true, cancellable);
    if (this.forced) return 'aborted';
    if (cancellable && this.cancelRequested) return 'cancelled';
    if (outcome.kind === 'aborted') return 'aborted';
    if (outcome.kind === 'ok') this.setStep(id, outcome.value.status, outcome.value.detail ?? null);
    else this.setStep(id, 'failed', outcome.kind === 'timeout' ? '제한 시간 초과' : outcome.error);
    return 'ok';
  }

  // ───────── 흐름 ─────────

  private async run(): Promise<void> {
    try {
      const s1 = await this.runStep('handover', () => this.stepHandover(), true);
      if (s1 === 'aborted') return;
      if (s1 === 'cancelled' || this.cancelRequested) return await this.finishCancel();
      const s2 = await this.runStep('suspend-bodies', () => this.stepSuspendBodies(), true);
      if (s2 === 'aborted') return;
      if (s2 === 'cancelled' || this.cancelRequested) return await this.finishCancel();
      if (await this.runStep('stop-sessions', () => this.stepStopSessions()) === 'aborted') return;
      if (await this.runStep('cleanup', () => this.stepCleanup()) === 'aborted') return;
      await this.runStep('quit', async () => {
        this.quitOnce();
        return this.quitIssued ? { status: 'done' } : { status: 'failed', detail: '종료 호출 실패' };
      });
      if (this.forced) return;
      this.patch({ flow: 'finished', finishedAt: this.clock.now() });
      this.runActive = false;
      this.settleDone();
    } catch (error) {
      // 예상 밖 오류도 종료를 막지 않는다: 남은 단계를 건너뛰고 정리·종료한다.
      if (!this.forced) {
        this.skipRemaining(`예상 밖 오류: ${errorText(error)}`, 0);
        void this.forceQuit();
      }
    }
  }

  /** 종료 호출은 성공적으로 불린 뒤에만 "한 번 불림"으로 센다(던지면 다시 시도할 수 있게 둔다). */
  private quitOnce(): void {
    if (this.quitIssued) return;
    try {
      this.hooks.quit();
      this.quitIssued = true;
    } catch { /* 종료 호출 실패: 호출부가 강제 종료로 다시 시도할 수 있다 */ }
  }

  private cleanup(): Promise<string | null> {
    this.cleanupPromise ??= (async () => {
      const errors: string[] = [];
      for (const [name, fn] of [['preview', () => this.hooks.cleanupPreview()], ['services', () => this.hooks.cleanupServices()]] as const) {
        const outcome = await this.guarded(fn, this.timeouts.cleanupEach, false);
        if (outcome.kind === 'timeout') errors.push(`${name}: 제한 시간 초과`);
        else if (outcome.kind === 'error') errors.push(`${name}: ${outcome.error}`);
      }
      return errors.length > 0 ? errors.join('; ') : null;
    })();
    return this.cleanupPromise;
  }

  private async stepCleanup(): Promise<StepResult> {
    const error = await this.cleanup();
    return error === null ? { status: 'done' } : { status: 'failed', detail: error };
  }

  // S1
  private async stepHandover(): Promise<StepResult> {
    this.snapshot = [...this.session.list()];
    const first = await this.writeHandover();
    await this.requestHeadSummary();
    if (this.summaryText !== null) await this.writeHandover();
    const state = this.progress.handover;
    if (!first && !state.written) return { status: 'failed', detail: state.error };
    return { status: 'done', detail: state.error };
  }

  private async requestHeadSummary(): Promise<void> {
    const skip = (reason: HeadSummarySkipReason) => this.patch({ headSummary: { status: 'skipped', reason } });
    const head = this.snapshot.find((s) => s.role === 'Head');
    if (!head) return skip('no-head');
    if (head.state !== 'IDLE_PROMPT') return skip('busy');
    this.patch({ headSummary: { status: 'running', reason: null } });
    const outcome = await this.guarded(() => this.head.requestSummary({ headKey: head.key, prompt: HEAD_PROMPT, origin: 'handover' }), this.timeouts.headSummary, true, true);
    if (outcome.kind === 'aborted') return skip('error');
    if (outcome.kind === 'timeout') return skip('timeout');
    if (outcome.kind === 'error') return skip('error');
    if (outcome.value === null || outcome.value.trim() === '') return skip('empty');
    if (this.forced || this.cancelRequested) return skip('error');
    this.summaryText = outcome.value;
    this.patch({ headSummary: { status: 'included', reason: null } });
  }

  /** 인수인계서를 원자적으로 쓴다. 성공 여부를 돌려주고 진행 상태에 기록한다(실패해도 흐름은 계속). */
  private async writeHandover(): Promise<boolean> {
    if (this.forced) return false;
    let document: ReturnType<typeof buildHandoverMarkdown>;
    try {
      document = buildHandoverMarkdown({
        runId: this.progress.runId,
        generatedAt: new Date(this.clock.now()).toISOString(),
        kind: this.progress.kind,
        statusRevision: await this.safeRevision(),
        sessions: this.snapshot,
        bodies: this.progress.bodies,
        headSummary: this.summaryText,
        maxChars: this.maxHandoverChars,
        maxSummaryChars: this.maxSummaryChars,
      }, this.mask);
    } catch (error) {
      // 문서 생성 오류(주입된 마스킹 함수 등)는 이 단계의 실패로만 기록한다.
      this.patch({ handover: { ...this.progress.handover, error: `인수인계서 생성 실패: ${errorText(error)}` } });
      return false;
    }
    const keepPrevious = this.firstWrite;
    this.firstWrite = false;
    const outcome = await this.guarded(() => this.files.writeAtomic(this.handoverPath, document.text, { keepPrevious }), this.timeouts.handoverWrite);
    if (outcome.kind === 'ok') {
      this.patch({ handover: { path: this.handoverPath, written: true, truncated: document.truncated, error: null } });
      return true;
    }
    const error = outcome.kind === 'error' ? outcome.error : outcome.kind === 'timeout' ? '쓰기 제한 시간 초과' : '중단됨';
    this.patch({ handover: { ...this.progress.handover, truncated: document.truncated, error } });
    return false;
  }

  private async safeRevision(): Promise<string | null> {
    const outcome = await this.guarded(() => this.statusRevision(), Math.min(this.timeouts.handoverWrite, 3_000));
    return outcome.kind === 'ok' ? outcome.value : null;
  }

  /** TASK-234: 중단 작업 사이드카. 실패해도 종료 흐름은 계속한다. */
  private resumeBodies(): BodySuspendRecord[] {
    const unfinished = new Set(['BUSY', 'AWAITING_USER_TUI', 'STARTING', 'SWITCHING_MODEL']);
    const recorded = this.progress.bodies.filter(body => body.result !== 'idle');
    const seen = new Set(recorded.map(body => body.sessionKey));
    const extra = this.snapshot.filter(session => session.role === 'Body' && unfinished.has(session.state) && !seen.has(session.key)).map(session => ({
      sessionKey: session.key, dept: session.dept, ai: session.ai, taskId: session.taskId,
      position: session.lastStep ?? '알 수 없음', result: 'suspended' as const, error: null,
      source: session.taskIdSource ?? (session.taskId ? 'session' as const : 'unknown' as const),
      reason: session.taskIdReason ?? (session.taskIdSource ?? (session.taskId ? 'session' : 'unknown')),
    }));
    if (recorded.length + extra.length > 0) return [...recorded, ...extra];
    return this.snapshot.filter(session => session.role === 'Body' && unfinished.has(session.state)).map(session => ({
      sessionKey: session.key, dept: session.dept, ai: session.ai, taskId: session.taskId,
      position: session.lastStep ?? '알 수 없음', result: 'suspended' as const, error: null,
      source: session.taskIdSource ?? (session.taskId ? 'session' as const : 'unknown' as const),
      reason: session.taskIdReason ?? (session.taskIdSource ?? (session.taskId ? 'session' : 'unknown')),
    }));
  }

  private writeResumeSidecarSync(): void {
    try {
      const sidecar = sidecarFromBodies({
        runId: this.progress.runId,
        writtenAt: new Date(this.clock.now()).toISOString(),
        shutdownKind: this.progress.kind,
        bodies: this.resumeBodies(),
      });
      this.files.writeAtomicSync(this.resumeSidecarPath, serializeResumeSidecar(sidecar));
      this.sidecarWritten = true;
    } catch { /* 사이드카 쓰기 실패가 종료를 막지 않는다 */ }
  }

  private async writeResumeSidecar(): Promise<void> {
    if (this.forced || this.cancelRequested) return;
    try {
      const sidecar = sidecarFromBodies({
        runId: this.progress.runId,
        writtenAt: new Date(this.clock.now()).toISOString(),
        shutdownKind: this.progress.kind,
        bodies: this.resumeBodies(),
      });
      const outcome = await this.guarded(
        () => this.files.writeAtomic(this.resumeSidecarPath, serializeResumeSidecar(sidecar)),
        this.timeouts.handoverWrite,
        true,
        true,
      );
      if (outcome.kind === 'aborted' || this.forced || this.cancelRequested) return;
      if (outcome.kind !== 'ok') this.writeResumeSidecarSync();
      else this.sidecarWritten = true;
    } catch { /* 사이드카 쓰기 실패가 종료를 막지 않는다 */ }
  }

  // S2
  private async stepSuspendBodies(): Promise<StepResult> {
    // S1에서 최대 90초가 지났을 수 있으므로 세션 목록을 다시 읽는다(그 사이 BUSY가 된 Body를 놓치지 않게).
    this.snapshot = [...this.session.list()];
    const bodies = this.snapshot.filter((s) => s.role === 'Body');
    if (bodies.length === 0) return { status: 'skipped', detail: 'Body 세션 없음' };
    const records = await Promise.all(bodies.map((body) => this.suspendOne(body)));
    if (this.forced) return { status: 'skipped', detail: '중단됨' };
    this.patch({ bodies: records });
    if (this.cancelRequested) return { status: 'skipped', detail: '종료 취소' };
    if (!this.forced && !this.cancelRequested) {
      await this.writeResumeSidecar();
      await this.writeHandover(); // 재개 대상 목록을 인수인계서에 반영
    }
    const bad = records.filter((r) => r.result === 'failed' || r.result === 'timeout').length;
    return bad > 0 ? { status: 'failed', detail: `중단 실패·시간 초과 ${bad}건` } : { status: 'done' };
  }

  private async suspendOne(body: ShutdownSessionInfo): Promise<BodySuspendRecord> {
    const source = body.taskIdSource ?? (body.taskId ? 'session' as const : 'unknown' as const);
    const base = {
      sessionKey: body.key, dept: body.dept, ai: body.ai, taskId: body.taskId, position: body.lastStep ?? '알 수 없음',
      source, reason: body.taskIdReason ?? source,
    };
    if (body.state !== 'BUSY') return { ...base, result: 'idle', error: null };
    const outcome = await this.guarded(async () => {
      await this.session.interrupt(body.key);
      if (this.forced || this.cancelRequested) return;
      await this.session.saveResumable(body.key);
    }, this.timeouts.bodyEach, true, true);
    if (outcome.kind === 'ok') return { ...base, result: 'suspended', error: null };
    if (outcome.kind === 'timeout') return { ...base, result: 'timeout', error: '제한 시간 초과' };
    return { ...base, result: 'failed', error: outcome.kind === 'error' ? outcome.error : '중단됨' };
  }

  // S3: Body(병렬) → Head 순
  private async stepStopSessions(): Promise<StepResult> {
    const live = this.session.list().filter((s) => s.state !== 'EXITED');
    const stopOne = async (info: ShutdownSessionInfo): Promise<string | null> => {
      const outcome = await this.guarded(() => this.session.stop(info.key), this.timeouts.stopEach);
      if (outcome.kind === 'ok') return null;
      return `${info.key}: ${outcome.kind === 'timeout' ? '제한 시간 초과' : outcome.kind === 'error' ? outcome.error : '중단됨'}`;
    };
    const failures = (await Promise.all(live.filter((s) => s.role !== 'Head').map(stopOne))).filter((r): r is string => r !== null);
    for (const headInfo of live.filter((s) => s.role === 'Head')) {
      const failure = await stopOne(headInfo);
      if (failure !== null) failures.push(failure);
    }
    return failures.length > 0 ? { status: 'failed', detail: failures.join('; ') } : { status: 'done' };
  }

  // ───────── 취소 ─────────

  private async finishCancel(): Promise<void> {
    try {
      this.skipRemaining('종료 취소', 1);
      this.patch({ kind: 'cancelled' });
      if (this.sidecarWritten) {
        try {
          const emptySidecar = sidecarFromBodies({
            runId: this.progress.runId,
            writtenAt: new Date(this.clock.now()).toISOString(),
            shutdownKind: 'cancelled',
            bodies: [],
          });
          this.files.writeAtomicSync(this.resumeSidecarPath, serializeResumeSidecar(emptySidecar));
        } catch { /* 취소 시 사이드카 정리 실패는 무시 */ }
      }
      await this.writeHandover();
      if (this.forced) return; // 취소 처리 중 강제 종료가 들어오면 강제 종료가 마무리한다.
      const suspended = this.progress.bodies.filter((b) => b.result !== 'idle');
      const head = this.snapshot.find((s) => s.role === 'Head' && s.state !== 'EXITED');
      if (suspended.length > 0 && head) {
        // Body가 쓴 글(작업 ID·중단 위치)은 믿을 수 없는 입력이다: 한 줄로 정리·마커 무력화 뒤 마스킹해 Head 턴으로 보낸다.
        const text = [
          '종료가 취소되었습니다. 아래 Body 작업은 이미 임시 중단되어 있습니다. 필요하면 재개를 요청해 주세요(앱이 자동으로 재개하지 않습니다).',
          ...suspended.map((b) => `- ${inline(b.dept)} · 작업 ${inline(b.taskId)} · 중단 위치 ${inline(b.position)}`),
        ].join('\n');
        await this.guarded(() => this.head.notifyResume({ headKey: head.key, text: this.mask(text), origin: 'handover' }), this.timeouts.handoverWrite);
        if (this.forced) return;
      }
    } catch (error) {
      this.patch({ handover: { ...this.progress.handover, error: `취소 처리 오류: ${errorText(error)}` } });
    }
    if (this.forced) return;
    this.cancelRequested = false;
    this.runActive = false;
    this.patch({ flow: 'cancelled', finishedAt: this.clock.now() });
    this.settleDone();
  }

  // ───────── 강제 종료 ─────────

  private async doForce(): Promise<ShutdownProgress> {
    try {
      if (!this.runActive) this.beginRun('forced');
      const running = this.progress.steps.find((s) => s.status === 'running')?.id ?? null;
      this.patch({ kind: 'forced', flow: 'forced' });
      // 앞 세 단계만 건너뛴다: 정리·종료는 아래에서 수행한다.
      for (const id of STEP_ORDER.slice(0, 3)) {
        const status = this.stepOf(id).status;
        if (status === 'pending' || status === 'running') this.setStep(id, 'skipped', '강제 종료');
      }
      const marker: ForcedMarker = { kind: 'forced', runId: this.progress.runId, forcedAt: new Date(this.clock.now()).toISOString(), lastStep: running };
      try {
        this.files.writeAtomicSync(this.markerPath, JSON.stringify(marker));
        this.patch({ forcedMarkerWritten: true });
      } catch { /* 표식 쓰기 실패가 정리·종료를 막지 않는다 */ }
      try {
        if (this.snapshot.length === 0) this.snapshot = [...this.session.list()];
        this.writeResumeSidecarSync();
      } catch { /* 사이드카 쓰기 실패가 정리·종료를 막지 않는다 */ }
      if (this.progress.headSummary.status === 'running') this.patch({ headSummary: { status: 'skipped', reason: 'error' } });
      this.setStep('cleanup', 'running');
      const error = await this.cleanup();
      this.setStep('cleanup', error === null ? 'done' : 'failed', error);
    } catch { /* 어떤 오류도 종료를 막지 않는다 */ } finally {
      try { this.setStep('quit', 'running'); } catch { /* 상태 기록 실패는 무시 */ }
      this.quitOnce();
      try { this.setStep('quit', this.quitIssued ? 'done' : 'failed', this.quitIssued ? null : '종료 호출 실패'); } catch { /* 무시 */ }
    }
    this.runActive = false;
    this.patch({ finishedAt: this.clock.now() });
    this.settleDone();
    return this.getProgress();
  }
}

/** 강제 종료 표식 읽기(인수인계서가 없어도 읽힌다). 없거나 깨졌으면 null. */
export async function readShutdownMarker(files: Pick<FileStore, 'read'>, path: string): Promise<ForcedMarker | null> {
  try {
    const raw = await files.read(path);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<ForcedMarker>;
    if (parsed.kind !== 'forced' || typeof parsed.runId !== 'string' || typeof parsed.forcedAt !== 'string') return null;
    return { kind: 'forced', runId: parsed.runId, forcedAt: parsed.forcedAt, lastStep: parsed.lastStep ?? null };
  } catch {
    return null;
  }
}
