import { randomUUID } from 'node:crypto';
import type { HubEvent, SessionState } from '../../../contracts/hub-events';
import type { GateChoice, GateOpenedPayload } from '../../../contracts/ipc-channels';
import { taskIdPattern } from '../hub-watcher/markdown';
import { evaluateGates, type GateFacts } from './gates';
import { defaultPolicy, loadPolicy, updatePolicy, type ChainPolicy, type KnownGateId } from './policy';
import { writeAudit, type AuditRecord, type AuditSink } from './audit';

export interface ChainSnapshot {
  readonly projectId: string;
  readonly taskId: string;
  readonly planRev: number;
  /** 메인 검증기가 확인한 현재 문서의 원시 바이트 해시. */
  readonly digest: string;
  readonly sessionId: string;
  readonly role: 'Head' | 'Body';
  readonly sessionState: SessionState;
  readonly facts: GateFacts;
  /** 본문·신고 경로와 실제 변경 경계가 검증된 값만 인정한다. */
  readonly reviewVerified?: boolean;
  readonly startEligible?: boolean;
}

export interface ReviewNotice {
  readonly kind: 'review';
  readonly projectId: string;
  readonly taskId: string;
  readonly sessionId: string;
  readonly planRev: number;
}

export interface ChainOptions {
  /** 메인 프로세스의 신뢰된 스냅샷 공급자. 검증할 수 없으면 null을 반환한다. */
  readonly readSnapshot: (taskId: string) => ChainSnapshot | null;
  readonly notify: (notice: ReviewNotice) => void;
  readonly onGate: (event: GateOpenedPayload) => void;
  readonly audit?: AuditSink;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly policy?: unknown;
}

type Rule = 'A-1' | 'A-2' | 'A-3';
interface Pending {
  readonly snapshot: ChainSnapshot;
  readonly rule: KnownGateId;
  readonly expires: number;
  readonly reviewOnly: boolean;
}
type Decision = 'UNKNOWN' | 'EXPIRED' | 'ESTOP' | 'REV_DRIFT' | 'TARGET_MISMATCH' | 'MANUAL_ONLY' | 'APPROVED' | 'INVALID_CHOICE';

const HOUR = 60 * 60_000;
const MAX_PENDING = 128;
const MAX_RECENT_EVENTS = 4096;

/** 메인 전용 허브 입력과 사용자 승인 표면을 분리한다. PTY 원문 입력이나 셸 실행 기능은 없다. */
export class ChainEngine {
  private policy: ChainPolicy;
  private stopped = false;
  private epoch = 0;
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly pending = new Map<string, Pending>();
  private readonly observations = new Map<string, number>();
  private history: { projectId: string; taskId: string; sessionId: string; at: number }[] = [];

  constructor(private readonly options: ChainOptions) {
    this.now = options.now ?? Date.now;
    this.ttl = options.ttlMs ?? 5 * 60_000;
    if (!Number.isSafeInteger(this.ttl) || this.ttl < 1 || this.ttl > HOUR) throw new Error('승인 유효 시간이 잘못됐습니다.');
    this.policy = options.policy === undefined ? defaultPolicy() : loadPolicy(options.policy);
  }

  policyJson(): string { return JSON.stringify(this.policy); }

  update(input: unknown): string {
    const next = updatePolicy(this.policy, input);
    if (next.dryRun !== this.policy.dryRun || next.autoRules['A-2'].enabled !== this.policy.autoRules['A-2'].enabled) {
      this.epoch++;
      this.pending.clear();
      this.observations.clear();
    }
    this.policy = next;
    return this.policyJson();
  }

  estop(active: boolean): void {
    this.stopped = active;
    if (active) {
      this.epoch++;
      this.pending.clear();
      this.observations.clear();
    }
  }

  clearProject(projectId: string): void {
    for (const [id, item] of this.pending) if (item.snapshot.projectId === projectId) this.pending.delete(id);
    const prefix = JSON.stringify([projectId]);
    const matchPrefix = prefix.slice(0, -1) + ',';
    for (const key of this.observations.keys()) if (key.startsWith(matchPrefix)) this.observations.delete(key);
    this.history = this.history.filter(entry => entry.projectId !== projectId);
  }

  dispose(): void {
    this.stopped = true;
    this.epoch++;
    this.pending.clear();
    this.observations.clear();
    this.history = [];
  }

  decide(id: string, choice: GateChoice, trustedSession: string): Decision {
    if (this.stopped) return 'ESTOP';
    if (!['send', 'hold', 'manual'].includes(choice)) return 'INVALID_CHOICE';
    const pending = this.pending.get(id);
    if (!pending) return 'UNKNOWN';
    if (trustedSession !== pending.snapshot.sessionId) return 'TARGET_MISMATCH';
    // 같은 호출 스택에서 한 번만 소비한다. 콜백이나 승인 UI에 제어를 넘기기 전에 제거한다.
    this.pending.delete(id);
    const epoch = this.epoch;
    if (this.now() >= pending.expires) return this.reject(pending, id, 'EXPIRED');
    const updated = this.snapshot(pending.snapshot.taskId);
    if (!updated || !this.sameIdentity(updated, pending.snapshot)) return this.reject(pending, id, 'REV_DRIFT');
    if (updated.sessionId !== trustedSession || updated.role !== pending.snapshot.role) {
      return this.reject(pending, id, 'TARGET_MISMATCH');
    }
    const safeReview = evaluateGates(this.policy, updated.facts).every((gate) => gate === 'G-01' || gate === 'G-04');
    if (choice !== 'send' || !pending.reviewOnly || !updated.reviewVerified || this.policy.dryRun || !this.policy.enabled || !safeReview
        || updated.sessionState !== 'IDLE_PROMPT' || this.rateLimited(updated)) {
      this.log(updated, pending.rule, choice, id);
      return 'MANUAL_ONLY';
    }
    // 전역 정지나 갱신이 승인 확인 중 발생했다면 효과를 내지 않는다.
    if (this.stopped || this.epoch !== epoch) return this.reject(pending, id, 'ESTOP');
    this.log(updated, pending.rule, choice, id);
    if (this.stopped || this.epoch !== epoch) return 'ESTOP';
    this.deliver(updated);
    return 'APPROVED';
  }

  static withHubInput(options: ChainOptions) {
    const engine = new ChainEngine(options);
    return {
      observeHub: (event: HubEvent) => engine.observe(event),
      decide: (id: string, choice: GateChoice, trustedSession: string) => engine.decide(id, choice, trustedSession),
      estop: (active: boolean) => engine.estop(active),
      update: (input: unknown) => engine.update(input),
      clearProject: (projectId: string) => engine.clearProject(projectId),
      dispose: () => engine.dispose(),
      policyJson: () => engine.policyJson(),
    };
  }

  private snapshot(taskId: string): ChainSnapshot | null {
    if (!taskIdPattern.test(taskId)) return null;
    const value = this.options.readSnapshot(taskId);
    if (!value || value.taskId !== taskId || !value.projectId || !value.sessionId
        || !Number.isSafeInteger(value.planRev) || value.planRev < 1 || !/^[a-f0-9]{64}$/.test(value.digest)) return null;
    return value;
  }

  private observe(event: HubEvent): void {
    if (this.stopped || !this.policy.enabled) return;
    const epoch = this.epoch;
    let rule: Rule;
    if (event.type === 'report.state') rule = 'A-1';
    else if (event.type === 'status.changed' && event.to === '발행됨' && event.from !== '발행됨') rule = 'A-2';
    else if (event.type === 'status.changed' && event.to === '검수완료' && event.from !== '검수완료') rule = 'A-3';
    else return;
    if (!this.policy.autoRules[rule].enabled) return;
    const snap = this.snapshot(event.taskId);
    if (!snap || this.stopped || this.epoch !== epoch
        || snap.sessionState !== 'IDLE_PROMPT' || snap.role !== (rule === 'A-2' ? 'Body' : 'Head')) return;
    if (event.type === 'status.changed' && snap.planRev !== event.rev) return;
    if (rule === 'A-2' && !snap.startEligible) return;

    const facts: GateFacts = { ...snap.facts, loops: snap.facts.loops || this.rateLimited(snap) };
    if (event.type === 'report.state') {
      if (snap.facts.overall && snap.facts.overall !== event.overall) return;
      Object.assign(facts, { overall: event.overall, reportState: event.state,
        questionCount: Math.max(event.section6Questions ?? 0, snap.facts.questionCount ?? 0) });
    }
    // DEC-52 (TASK-499): 새 지시서 발행(A-2)만으로 G-02(추천 모델 확인)를 자동 발동하지 않는다.
    // 명시적 modelConfirmation 사실(스냅샷)이 있을 때만 G-02가 평가된다.
    if (rule === 'A-3') Object.assign(facts, { gitMutation: true });
    const gates = evaluateGates(this.policy, facts);
    const finalReport = event.type === 'report.state' && event.state === 'COMPLETE'
      && (event.overall === '완료' || event.overall === '부분완료' || event.overall === '차단됨');
    if (finalReport && !snap.reviewVerified) return;
    if (rule === 'A-1' && !finalReport && !gates.length) return;
    const fingerprint = JSON.stringify([snap.projectId, snap.taskId, snap.sessionId, snap.planRev, snap.digest, rule,
      event.type === 'report.state' ? event.state : event.to]);

    const dryRunReviewPreview = this.policy.dryRun && finalReport && event.overall === '완료';
    if (gates.length || dryRunReviewPreview) {
      const allowedReviewDecision = finalReport && gates.length > 0 && gates.every((gate) => gate === 'G-01' || gate === 'G-04');
      if (this.open(snap, gates[0] ?? 'G-02', rule, allowedReviewDecision, epoch,
        finalReport ? snap.taskId + ' 보고 확인해' : null, gates, fingerprint)) {
        // opened and remembered
      }
    } else if (finalReport && event.overall === '완료') {
      if (this.stopped || this.epoch !== epoch) return;
      if (!this.remember(fingerprint)) return;
      this.log(snap, 'A-1', 'notify', null);
      if (!this.stopped && this.epoch === epoch) this.deliver(snap, fingerprint);
    }
  }

  private open(snapshot: ChainSnapshot, gate: KnownGateId, rule: Rule, reviewOnly: boolean, epoch: number,
    proposedInput: string | null, evidence: readonly KnownGateId[], fingerprint: string): boolean {
    for (const [id, item] of this.pending) if (item.expires <= this.now()) this.pending.delete(id);
    if (this.pending.size >= MAX_PENDING || this.stopped || this.epoch !== epoch) return false;
    if (!this.remember(fingerprint)) return false;
    const id = randomUUID();
    this.pending.set(id, { snapshot: { ...snapshot }, rule: gate, expires: this.now() + this.ttl, reviewOnly });
    this.log(snapshot, rule, this.policy.dryRun ? 'dry-run' : 'open', id);
    if (!this.stopped && this.epoch === epoch) {
      try {
        this.options.onGate({ gateId: id, ruleId: gate, taskId: snapshot.taskId, sessionId: snapshot.sessionId,
          evidence, proposedInput, dryRun: this.policy.dryRun });
      } catch {
        this.pending.delete(id);
        this.observations.delete(fingerprint);
      }
    }
    return true;
  }

  private remember(fingerprint: string): boolean {
    const now = this.now();
    for (const [id, at] of this.observations) if (at <= now - HOUR) this.observations.delete(id);
    if (this.observations.has(fingerprint) || this.observations.size >= MAX_RECENT_EVENTS) return false;
    this.observations.set(fingerprint, now);
    return true;
  }

  private rateLimited(snap: ChainSnapshot): boolean {
    const now = this.now();
    this.history = this.history.filter((entry) => entry.at > now - HOUR);
    const target = (item: (typeof this.history)[number]) => item.projectId === snap.projectId && item.sessionId === snap.sessionId;
    const works = this.history.filter((item) => item.projectId === snap.projectId && item.taskId === snap.taskId);
    return this.history.length >= this.policy.limits.maxAutoPerHour || works.length >= this.policy.limits.maxHopsPerChain
      || works.filter(target).length >= this.policy.limits.pingPongRepeat
      || this.history.some((item) => target(item) && now - item.at < this.policy.limits.cooldownSec * 1000);
  }

  private sameIdentity(a: ChainSnapshot, b: ChainSnapshot): boolean {
    return a.projectId === b.projectId && a.taskId === b.taskId && a.planRev === b.planRev && a.digest === b.digest;
  }

  private deliver(snapshot: ChainSnapshot, fingerprint?: string): void {
    const { projectId, taskId, planRev, sessionId } = snapshot;
    const entry = { projectId, taskId, sessionId, at: this.now() };
    this.history.push(entry);
    try {
      this.options.notify({ kind: 'review', projectId, taskId, sessionId, planRev });
    } catch {
      const idx = this.history.indexOf(entry);
      if (idx >= 0) this.history.splice(idx, 1);
      if (fingerprint !== undefined) this.observations.delete(fingerprint);
    }
  }

  private reject(pending: Pending, id: string, reason: Decision): Decision {
    this.log(pending.snapshot, pending.rule, 'reject', id);
    return reason;
  }

  private log(snapshot: ChainSnapshot, ruleId: AuditRecord['ruleId'], choice: AuditRecord['choice'], gateId: string | null) {
    writeAudit(this.options.audit, { at: new Date(this.now()).toISOString(), gateId, ruleId, choice,
      taskId: snapshot.taskId, planRev: snapshot.planRev });
  }
}

export const createChainEngine = ChainEngine.withHubInput;
