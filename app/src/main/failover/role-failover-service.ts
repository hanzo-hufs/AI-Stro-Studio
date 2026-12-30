/**
 * DEC-50 · DEC-53 · DEC-56: 전 부서(Head + Body) 동일 세션 인플레이스 권한대행 오케스트레이터.
 *
 * 상태머신(역할 슬롯마다): normal ↔ takeover-pending ↔ acting ↔ return-pending, 그리고 all-exhausted.
 * - 취임: 원래 AI 한도 방전 감지 → 설정(takeoverMode)에 따라 자동 취임(auto) · 1클릭 제안(confirm) · 대기(manual).
 *   ChatService.swapDriverInPlace로 같은 roleKey 타임라인을 유지한 채 대행 드라이버(동급 모델)로 갈아끼운다.
 * - 원대복귀: 원래 AI 잔여 한도 ≥ 5% 감지 → 대행 턴이 진행 중이면 return-pending으로 기다렸다가
 *   IDLE_PROMPT에서 restoreOriginalDriverInPlace(--resume) + 역방향 0토큰 브리핑.
 * - E-STOP 중에는 자동 취임·자동 복귀를 하지 않는다(사용자 클릭은 허용).
 * - 같은 역할에 대한 취임·복귀 요청은 진행 중인 하나에 합류한다(멱등).
 * - G-19: 자동 취임은 초고비용 모델로 시작하지 않는다(matchEquivalentModel이 flagship을 high로 낮춤, allowHighCost=false).
 * - 기록: head-failover.json(상태) · HANDOVER_LOG.md(메타데이터 1행, 원문 0바이트) · Windows 알림.
 */

import path from 'node:path';
import { CLI_IDS, HIGH_COST_RULES, SUPPORTED_EFFORTS, type CliId, type ModelSelection } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type {
  CliQuotaPayload,
  HeadFailoverSettings,
  HeadFailoverStatus,
  PersonalPlansConfig,
  ProjectRoleSpec,
  RoleFailoverScope,
  RoleFailoverStatePayload,
} from '../../../contracts/ipc-channels';
import type { ChatTranscriptItem } from '../../../contracts/protocol-engine';
import { checkProjectHeadRules, type ProjectHeadRulesStatus } from '../head-rules';
import { buildReturnBrief, buildTakeoverBrief, type HandoverBriefInput } from './brief-builder';
import { buildHeadRoleFramingPrompt } from '../protocol/drivers/head-delegation-guard';
import { isOriginalRoleRecovered, selectActingRoleCandidate, type FailoverQuotaSnapshots } from './candidate-ranker';
import type { HeadAppSnapshot } from './head-snapshot';
import { matchEquivalentModel } from './model-tier-matcher';
import type { FailoverStoreRecovery, HandoverLogEntry, PersistedRoleFailover } from './state-store';

export const ROLE_RECOVERY_MIN_PCT = 5;
const REHYDRATE_RETRY_MS = 30_000;
const PERSIST_RETRY_MS = [500, 2_000, 5_000];
const ROLE_KEY = /^role-(0|[1-9]\d*)$/;
const CLI_NAME: Readonly<Record<CliId, string>> = { claude: 'Claude', codex: 'Codex', agy: 'Gemini', copilot: 'Copilot', deepseek: 'DeepSeek', grok: 'Grok' };
const DEFAULT_SETTINGS: HeadFailoverSettings = {
  enabled: true,
  takeoverMode: 'confirm',
  autoReturnOnRecovery: true,
  candidatePriority: ['agy', 'claude', 'codex', 'copilot', 'deepseek', 'grok'],
  handoverRecentTurns: 10,
};

export interface RoleFailoverProject {
  readonly id: string;
  readonly name: string;
  readonly dirPath: string;
  readonly roles: readonly ProjectRoleSpec[];
  readonly plans: PersonalPlansConfig;
}

/** ChatService에서 필요한 부분만(테스트에서 가짜로 바꿀 수 있게). */
export interface RoleFailoverChat {
  roleRuntime(projectId: string, roleKey: string): {
    readonly cli: CliId;
    readonly selection: ModelSelection | null;
    readonly originalSelection?: ModelSelection | null;
    readonly sessionId: string | null;
    readonly state: SessionState | null;
    readonly actingSessionKey: string | null;
  } | null;
  recentItems(projectId: string, roleKey: string, limit: number): Promise<readonly ChatTranscriptItem[]>;
  swapDriverInPlace(projectId: string, roleKey: string, opts: {
    readonly cli: CliId;
    readonly selection: ModelSelection | null;
    readonly actingSessionKey: string;
    readonly handoverBrief: string;
    readonly allowHighCost?: boolean;
    readonly replaceActing?: boolean;
  }): Promise<{ readonly ok: boolean; readonly sessionId: string | null; readonly error: string | null; readonly pending?: true }>;
  restoreOriginalDriverInPlace(projectId: string, roleKey: string, opts: { readonly returnBrief: string; readonly force?: boolean }): Promise<{
    readonly status: 'returned' | 'pending' | 'not-acting' | 'error';
    readonly sessionId: string | null;
    readonly error: string | null;
  }>;
}

export interface RoleFailoverStore {
  setRoleFailover(projectId: string, roleKey: string, state: PersistedRoleFailover | null): Promise<unknown>;
  /** FO-02: 재시작 뒤 대행 상태를 다시 읽는 조회(없으면 재수화를 건너뛴다). */
  getRoleFailovers?(projectId: string): Promise<Readonly<Record<string, PersistedRoleFailover>>>;
  lastRecovery?(): FailoverStoreRecovery | null;
  lastBackupFailure?(): { readonly at: string } | null;
}

interface PendingPersistence {
  readonly projectId: string;
  readonly write: () => Promise<unknown>;
  attempts: number;
  reported: boolean;
  timer?: ReturnType<typeof setTimeout> | undefined;
  running?: Promise<void> | undefined;
}

export interface RoleFailoverDeps {
  readonly chat: RoleFailoverChat;
  readonly getProject: (projectId: string) => Promise<RoleFailoverProject | null>;
  readonly settings: () => Promise<{ readonly headFailover?: HeadFailoverSettings }>;
  readonly quota: () => FailoverQuotaSnapshots | null;
  readonly isStopped: () => boolean;
  /** 자동 취임 감시 대상(열려 있는 프로젝트). */
  readonly openProjects: () => readonly string[];
  readonly pushRole: (state: RoleFailoverStatePayload) => void;
  readonly notify?: (projectName: string, message: string) => void;
  readonly store?: RoleFailoverStore;
  readonly appendLog?: (input: { readonly projectRoot: string; readonly entry: HandoverLogEntry }) => Promise<void>;
  readonly buildTakeover?: (input: HandoverBriefInput) => Promise<string>;
  readonly buildReturn?: (input: HandoverBriefInput) => Promise<string>;
  /** TASK-174(DEC-144): Head 브리핑에 싣는 앱 자체 상태 스냅샷(최신 것을 만들거나 저장분을 읽는다). 없거나 실패하면 예전처럼 `HEAD_STATE.md`만 싣는다. */
  readonly appSnapshot?: (projectId: string) => Promise<HeadAppSnapshot | null>;
  readonly now?: () => Date;
  readonly onError?: (scope: string, error: unknown) => void;
  /**
   * TASK-340: 한도 소진 뒤에도 원래 CLI가 Extra Usage 등으로 계속 일할 수 있으면 true.
   * true이면 `canComplete`는 방전에도 true이고 자동 취임은 하지 않는다. 생략·false는 기존 동작.
   */
  readonly isQuotaFallbackAvailable?: (cli: CliId) => boolean;
}

export interface FailoverResult {
  readonly ok: boolean;
  readonly state: RoleFailoverStatePayload | null;
  readonly error: string | null;
}

type Origin = 'user' | 'auto';
type Operation = 'join' | 'trigger' | 'return';
interface TriggerRequest {
  readonly projectId: string;
  readonly roleKey: string;
  readonly candidateCli?: CliId;
  readonly selection?: ModelSelection;
  readonly allowHighCost?: boolean;
}
const MANUAL_TAKEOVER_REASON = '사용자 전환';

/** FO-02: 저장소에서 읽은 대행 기록(Head·Body 공통 모양). roleKey는 저장 당시의 옛 배치 기준이다. */
interface PersistedRoleState {
  readonly roleKey: string;
  readonly rank: ProjectRoleSpec['rank'];
  readonly originalCli: CliId;
  readonly status: 'acting' | 'return-pending';
  readonly actingCli: CliId | null;
  readonly actingModel: ModelSelection | null;
  readonly reason: string | null;
  readonly originalResetsAt: string | null;
  readonly startedAt: string | null;
  readonly updatedAt: string;
}

/**
 * TASK-100(DEC-98): 재시작 뒤 슬롯을 대행 AI로 다시 열 때 ChatService가 읽는 복원 정보(읽기 전용 조회 결과).
 * 대행 공급자 세션 ID는 DEC-56에 따라 저장소에 없어 `actingProviderSessionId`는 항상 null이다(새 대행 세션 + 인계 브리프).
 */
export interface RoleRestoreInfo {
  readonly status: 'acting' | 'return-pending';
  readonly actingCli: CliId;
  readonly actingModel: ModelSelection;
  readonly actingSessionKey: string;
  readonly actingProviderSessionId: string | null;
  /** 취임 인계 브리프(기존 takeover 브리프와 같은 내용). 실패하면 빈 문자열. */
  buildBrief(): Promise<string>;
}

export function actingSessionKeyFor(scope: RoleFailoverScope, roleKey: string, cli: CliId): string {
  return scope === 'Head' ? `head-acting:${cli}` : `body-acting:${roleKey}:${cli}`;
}

export function resolveFailoverSettings(value: HeadFailoverSettings | undefined): HeadFailoverSettings {
  if (value === undefined) return DEFAULT_SETTINGS;
  const priority = [...value.candidatePriority, ...DEFAULT_SETTINGS.candidatePriority].filter((cli, i, all) => CLI_IDS.includes(cli) && all.indexOf(cli) === i);
  const turns = Number.isFinite(value.handoverRecentTurns) ? Math.min(30, Math.max(1, Math.round(value.handoverRecentTurns))) : DEFAULT_SETTINGS.handoverRecentTurns;
  return { ...value, candidatePriority: priority, handoverRecentTurns: turns };
}

function resetsAtOf(snapshot: CliQuotaPayload | null | undefined): string | null {
  if (snapshot === undefined || snapshot === null) return null;
  const exhausted = [snapshot.fiveHour, snapshot.weekly].filter((w) => w !== null && w.remainingPct <= 0);
  const pick = (exhausted.length > 0 ? exhausted : [snapshot.fiveHour, snapshot.weekly]).map((w) => w?.resetsAt ?? null).filter((v): v is string => v !== null);
  return pick.sort().at(-1) ?? null;
}

export class RoleFailoverService {
  private readonly states = new Map<string, RoleFailoverStatePayload>();
  private readonly dirty = new Map<string, PendingPersistence>();
  private readonly persistenceTails = new Map<string, Promise<void>>();
  private lastRecovery: FailoverStoreRecovery | null = null;
  private lastBackupFailure: { readonly at: string } | null = null;
  private readonly emptyRecoveryReported = new Set<string>();
  private readonly inflight = new Map<string, { readonly work: Promise<FailoverResult>; readonly operation: Operation }>();
  private readonly pendingSwitches = new Map<string, { readonly request: TriggerRequest; readonly origin: Origin; readonly reason: string }>();
  private readonly switchWakeups = new Set<string>();
  /** 같은 역할에서 같은 실패가 반복되면 HANDOVER_LOG에 한 번만 남긴다(한도 갱신마다 재시도해도 로그 폭증 방지). */
  private readonly lastFailure = new Map<string, string>();
  /** TASK-074: 프로젝트별로 마지막에 본 고정 규칙 파일 상태(같은 불일치 상태에서 반복 취임해도 알림은 한 번). */
  private readonly headRulesSeen = new Map<string, ProjectHeadRulesStatus>();
  /**
   * FO-01: 원래 AI가 복구됐지만 세션이 작업 중이라 복귀가 `pending`으로 접수된 역할.
   * 이 동안 한도 갱신이 반복돼도 같은 역할의 복귀를 다시 호출하지 않는다. 성공·실패(오류·예외)·상태 이탈·유휴 신호에서 풀린다.
   */
  private readonly returnWaiting = new Set<string>();
  /** FO-02: 프로젝트별 저장 상태 지연 로드(첫 사용 1회, 동시 호출은 같은 약속에 합류). */
  private readonly rehydration = new Map<string, Promise<void>>();
  private readonly rehydrated = new Set<string>();
  /** 저장소 읽기가 실패한 프로젝트는 이 시각(ms) 전까지 다시 읽지 않는다(한도 갱신·세션 신호마다 디스크 재시도·오류 폭주 방지). */
  private readonly rehydrateRetryAt = new Map<string, number>();
  /** 저장 상태를 읽기 전에 들어온 역할 재배치. 읽을 때 옛 키 기록에 순서대로 적용한다. */
  private readonly pendingRemaps = new Map<string, { readonly moves: readonly { readonly from: string; readonly to: string }[]; readonly removed: readonly string[] }[]>();
  /** 재배치 세대 번호. doTrigger/doReturn 도중 remap()이 실행되면 옛 roleKey로의 발행·저장을 차단한다(CRASH-B15). */
  private readonly remapEpoch = new Map<string, number>();

  constructor(private readonly deps: RoleFailoverDeps) {}

  private key(projectId: string, roleKey: string): string {
    return `${projectId}\0${roleKey}`;
  }

  private safePushRole(state: RoleFailoverStatePayload): void {
    try {
      this.deps.pushRole(state);
    } catch (error) {
      try { this.deps.onError?.('failover.pushRole', error); } catch { /* 무시 */ }
    }
  }

  private safeNotify(projectName: string, message: string): void {
    try {
      this.deps.notify?.(projectName, message);
    } catch (error) {
      try { this.deps.onError?.('failover.notify', error); } catch { /* 무시 */ }
    }
  }

  closeProject(projectId: string): void {
    const prefix = `${projectId}\0`;
    for (const key of this.states.keys()) if (key.startsWith(prefix)) this.states.delete(key);
    for (const [key, pending] of this.dirty) {
      if (!key.startsWith(prefix) && pending.projectId !== projectId) continue;
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      this.dirty.delete(key);
    }
    this.persistenceTails.delete(projectId);
    this.emptyRecoveryReported.delete(projectId);
    for (const key of this.pendingSwitches.keys()) if (key.startsWith(prefix)) this.pendingSwitches.delete(key);
    for (const key of this.switchWakeups) if (key.startsWith(prefix)) this.switchWakeups.delete(key);
    for (const key of this.lastFailure.keys()) if (key.startsWith(prefix)) this.lastFailure.delete(key);
    this.headRulesSeen.delete(projectId);
    for (const key of this.returnWaiting) if (key.startsWith(prefix)) this.returnWaiting.delete(key);
    this.rehydration.delete(projectId);
    this.rehydrated.delete(projectId);
    this.rehydrateRetryAt.delete(projectId);
    this.pendingRemaps.delete(projectId);
    this.remapEpoch.delete(projectId);
  }

  dispose(): void {
    for (const pending of this.dirty.values()) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
    }
    this.states.clear();
    this.dirty.clear();
    this.persistenceTails.clear();
    this.emptyRecoveryReported.clear();
    this.pendingSwitches.clear();
    this.switchWakeups.clear();
    this.lastFailure.clear();
    this.headRulesSeen.clear();
    this.returnWaiting.clear();
    this.rehydration.clear();
    this.rehydrated.clear();
    this.rehydrateRetryAt.clear();
    this.pendingRemaps.clear();
    this.remapEpoch.clear();
  }

  private nowIso(): string {
    return (this.deps.now ?? (() => new Date()))().toISOString();
  }

  /** 프로젝트의 모든 역할(Head+Body) 대행 상태. 상태가 없는 역할은 normal로 채운다. */
  async list(projectId: string): Promise<readonly RoleFailoverStatePayload[]> {
    const project = await this.deps.getProject(projectId);
    if (project === null) return [];
    await this.ensureLoaded(projectId);
    return project.roles.map((role, index) => this.visibleState(this.stateOf(project, `role-${index}`, role)));
  }

  /**
   * TASK-100: 이 역할이 `acting`·`return-pending`으로 저장돼 있고 역할 구성이 같으면 복원 정보를, 아니면 null을 돌려준다.
   * 저장소를 읽지 못한 상태(재시도 대기 중)는 "대행 아님"으로 확정하지 않고 던진다 — 호출부가 원래 AI로 열어 대행을 풀지 않게.
   */
  async restoreInfo(projectId: string, roleKey: string, role: { readonly rank: ProjectRoleSpec['rank']; readonly cli: CliId }): Promise<RoleRestoreInfo | null> {
    await this.ensureLoaded(projectId);
    // 저장소를 못 읽었거나 프로젝트 정보를 못 얻어 상태를 알 수 없으면 "대행 아님"으로 확정하지 않고 던진다(원래 AI로 열면 대행이 풀린다).
    if (!this.rehydrated.has(projectId)) throw new Error('권한대행 저장 상태를 읽지 못했습니다. 잠시 뒤 다시 시도하세요.');
    const state = this.states.get(this.key(projectId, roleKey));
    if (state === undefined || (state.status !== 'acting' && state.status !== 'return-pending')) {
      if (state === undefined && this.lastRecovery?.mode === 'empty' && !this.emptyRecoveryReported.has(projectId)) {
        this.emptyRecoveryReported.add(projectId);
        this.reportPersistence('failover.store-recovery-empty', { mode: 'empty' });
      }
      return null;
    }
    if (state.scope !== role.rank || state.originalCli !== role.cli || state.actingCli === null || state.actingModel === null) return null;
    const project = await this.projectOf(projectId);
    const slot = ROLE_KEY.exec(roleKey);
    const spec = project === null || slot === null ? undefined : project.roles[Number(slot[1])];
    if (project === null) throw new Error('권한대행 상태를 확인할 프로젝트 정보를 읽지 못했습니다. 잠시 뒤 다시 시도하세요.');
    if (spec === undefined) return null;
    const { actingCli, actingModel } = state;
    const actingSessionKey = state.actingProviderSessionKey ?? actingSessionKeyFor(spec.rank, roleKey, actingCli);
    return {
      status: state.status, actingCli, actingModel, actingSessionKey, actingProviderSessionId: null,
      buildBrief: async () => {
        const settings = resolveFailoverSettings((await this.deps.settings().catch((): { readonly headFailover?: HeadFailoverSettings } => ({}))).headFailover);
        return this.brief('takeover', project, roleKey, spec, actingCli, actingSessionKey, settings, {
          fromCli: spec.cli, fromModel: spec.model, fromEffort: spec.effort,
          toCli: actingCli, toModel: actingModel.model, ...(actingModel.effort ? { toEffort: actingModel.effort } : {}),
          at: state.startedAt ?? this.nowIso(), reason: state.reason, originalResetsAt: state.originalResetsAt,
        });
      },
    };
  }

  /** Head 역할 슬롯의 `role:failover-*` 상태. 없으면 null. */
  async headState(projectId: string): Promise<RoleFailoverStatePayload | null> {
    const project = await this.deps.getProject(projectId);
    if (project === null) return null;
    await this.ensureLoaded(projectId);
    const index = project.roles.findIndex((role) => role.rank === 'Head');
    if (index < 0) return null;
    return this.visibleState(this.stateOf(project, `role-${index}`, project.roles[index]!));
  }

  async headRoleKey(projectId: string): Promise<string | null> {
    const project = await this.deps.getProject(projectId);
    const index = project?.roles.findIndex((role) => role.rank === 'Head') ?? -1;
    return index < 0 ? null : `role-${index}`;
  }

  /** 사용자 클릭(또는 자동 정책)으로 인플레이스 취임. */
  trigger(req: TriggerRequest, origin: Origin = 'user'): Promise<FailoverResult> {
    return this.exclusive(req.projectId, req.roleKey, () => this.doTrigger(req, origin), req.candidateCli === undefined ? 'join' : 'trigger');
  }

  /** 사용자 클릭(또는 복구 감지)으로 원대복귀. 대행 턴이 진행 중이면 return-pending으로 예약한다. */
  returnRole(req: { readonly projectId: string; readonly roleKey: string; readonly force?: boolean }, origin: Origin = 'user'): Promise<FailoverResult> {
    return this.exclusive(req.projectId, req.roleKey, () => this.doReturn(req, origin), origin === 'auto' ? 'join' : 'return');
  }

  /** DEC-55 → DEC-56: 한도 스냅샷이 갱신될 때마다 자동 취임 제안·자동 원대복귀를 판단한다. */
  async onQuotaUpdated(snapshots: FailoverQuotaSnapshots): Promise<void> {
    if (this.deps.isStopped()) return;
    const settings = resolveFailoverSettings((await this.deps.settings()).headFailover);
    // 재시작 직후에도 저장된 대행 상태가 메모리에 올라와 있어야 아래 판단이 맞는다(FO-02).
    await Promise.all(this.deps.openProjects().map((projectId) => this.ensureLoaded(projectId)));
    // 1) 원대복귀: 원래 AI가 5% 이상 회복하면(설정이 켜져 있을 때) 복귀 시도.
    for (const state of [...this.states.values()]) {
      if (this.pendingSwitches.has(this.key(state.projectId, state.roleKey))) {
        if (this.deps.chat.roleRuntime(state.projectId, state.roleKey)?.state === 'IDLE_PROMPT') this.resumePendingSwitch(state);
        continue;
      }
      if (state.status === 'acting' && state.reason === MANUAL_TAKEOVER_REASON) continue;
      if ((state.status === 'acting' || state.status === 'return-pending') && settings.autoReturnOnRecovery) {
        const original = snapshots[state.originalCli];
        if (original !== undefined && original !== null && isOriginalRoleRecovered(original, ROLE_RECOVERY_MIN_PCT)) {
          // FO-01: 이미 접수된 복귀(작업 중이라 대기)는 세션이 유휴가 될 때까지 다시 호출하지 않는다.
          // 세션이 이미 유휴이거나 사라졌다면 유휴 신호를 놓친 것(E-STOP 중 버려짐 등)이므로 접수를 풀고 다시 시도한다.
          const waitingKey = this.key(state.projectId, state.roleKey);
          if (this.returnWaiting.has(waitingKey)) {
            const live = this.deps.chat.roleRuntime(state.projectId, state.roleKey);
            if (live !== null && live.state !== null && live.state !== 'IDLE_PROMPT' && live.state !== 'EXITED') continue;
            this.returnWaiting.delete(waitingKey);
          }
          await this.returnRole({ projectId: state.projectId, roleKey: state.roleKey }, 'auto').catch((error: unknown) => this.deps.onError?.('failover.autoReturn', error));
        }
      } else if ((state.status === 'takeover-pending' || state.status === 'all-exhausted') && snapshots[state.originalCli]?.condition !== 'exhausted') {
        // 원래 AI가 방전에서 벗어나면 취임 제안을 거둔다(await 후 상태·inflight 재검사, CRASH-B07).
        const retractKey = this.key(state.projectId, state.roleKey);
        if (this.inflight.has(retractKey)) continue;
        const project = await this.projectOf(state.projectId);
        const latest = this.states.get(retractKey);
        if (latest === undefined || this.inflight.has(retractKey)) continue;
        if (latest.status !== 'takeover-pending' && latest.status !== 'all-exhausted') continue;
        if (snapshots[latest.originalCli]?.condition === 'exhausted') continue;
        this.publish(project, { ...latest, status: 'normal', actingCli: null, actingModel: null, actingProviderSessionKey: null, reason: null, updatedAt: this.nowIso() });
      }
    }
    if (!settings.enabled) return;
    // 2) 취임 감지: 열린 프로젝트에서 실행 중인 역할의 원래 AI가 방전이면 설정에 따라 제안·자동 취임.
    for (const projectId of this.deps.openProjects()) {
      const project = await this.projectOf(projectId);
      if (project === null) continue;
      for (const [index, role] of project.roles.entries()) {
        const roleKey = `role-${index}`;
        const current = this.states.get(this.key(projectId, roleKey));
        // 대행 중·복귀 대기는 위 1)에서 다룬다. 제안·전원방전은 스냅샷마다 후보를 다시 고른다(다른 AI가 회복했을 수 있음).
        if (current !== undefined && (current.status === 'acting' || current.status === 'return-pending')) continue;
        const runtime = this.deps.chat.roleRuntime(projectId, roleKey);
        if (runtime === null || runtime.sessionId === null || runtime.actingSessionKey !== null) continue;
        if (snapshots[role.cli]?.condition !== 'exhausted') continue;
        if (this.deps.isQuotaFallbackAvailable?.(role.cli) === true) continue;
        if (settings.takeoverMode === 'manual') continue;
        const candidate = this.pickCandidate(project, roleKey, role, runtime.selection, snapshots, settings, undefined, false);
        if (settings.takeoverMode === 'auto' && candidate !== null) {
          await this.trigger({ projectId, roleKey }, 'auto').catch((error: unknown) => this.deps.onError?.('failover.autoTakeover', error));
          continue;
        }
        const base = this.stateOf(project, roleKey, role);
        const next: RoleFailoverStatePayload = candidate === null
          ? { ...base, status: 'all-exhausted', actingCli: null, actingModel: null, reason: '4-AI 모두 한도 소진', originalResetsAt: resetsAtOf(snapshots[role.cli]), updatedAt: this.nowIso() }
          : { ...base, status: 'takeover-pending', actingCli: candidate.cli, actingModel: candidate.selection, reason: `${CLI_NAME[role.cli]} 한도 소진`, originalResetsAt: resetsAtOf(snapshots[role.cli]), updatedAt: this.nowIso() };
        // 같은 제안(상태·후보)이면 다시 알리지 않는다.
        if (current !== undefined && current.status === next.status && current.actingCli === next.actingCli) continue;
        this.publish(project, next);
        this.safeNotify(project.name, candidate === null
          ? `${role.dept}: 4-AI 모두 한도 소진 — 복구 예정 시각까지 대기`
          : `${role.dept}: ${CLI_NAME[role.cli]} 한도 소진 → ${CLI_NAME[candidate.cli]} 권한대행 제안`);
      }
    }
  }

  /**
   * 역할 재배치(삭제·순서 변경) 뒤 role-N 위치 키를 따라 상태를 옮긴다(ChatService.reconfigureRoles와 같은 매핑).
   * 지워진 역할의 상태는 버리고, 옮겨진 역할은 새 키로 다시 알린다.
   */
  remap(projectId: string, moves: readonly { readonly from: string; readonly to: string }[], removed: readonly string[]): void {
    this.remapEpoch.set(projectId, (this.remapEpoch.get(projectId) ?? 0) + 1);
    // 저장 상태를 아직 읽기 전이면, 읽을 때 같은 재배치를 옛 키 기록에 적용한다(FO-02).
    if (!this.rehydrated.has(projectId)) this.pendingRemaps.set(projectId, [...(this.pendingRemaps.get(projectId) ?? []), { moves, removed }]);
    const prefix = `${projectId}\0`;
    const before = new Map([...this.states].filter(([key]) => key.startsWith(prefix)));
    for (const key of before.keys()) this.states.delete(key);
    for (const waiting of [...this.returnWaiting]) if (waiting.startsWith(prefix)) this.returnWaiting.delete(waiting);
    const target = new Map(moves.map(({ from, to }) => [from, to]));
    for (const roleKey of [...removed, ...target.keys(), ...target.values()]) this.pendingSwitches.delete(this.key(projectId, roleKey));
    const staleOnDisk: RoleFailoverStatePayload[] = [];
    const movedStates: RoleFailoverStatePayload[] = [];
    for (const state of before.values()) {
      if (removed.includes(state.roleKey) && !target.has(state.roleKey)) {
        staleOnDisk.push(state);
        continue;
      }
      const roleKey = target.get(state.roleKey) ?? state.roleKey;
      const next = roleKey === state.roleKey ? state : { ...state, roleKey, updatedAt: this.nowIso() };
      this.states.set(this.key(projectId, roleKey), next);
      if (next !== state) {
        staleOnDisk.push(state);
        movedStates.push(next);
      }
    }
    try {
      for (const next of movedStates) this.safePushRole(next);
    } finally {
      this.syncRemappedStore(projectId, staleOnDisk, movedStates);
    }
  }

  /** 재배치 뒤 저장소를 맞춘다: 옛 키 기록을 먼저 지우고 새 키 기록을 쓴다(저장소 큐가 호출 순서를 지킨다). 그렇지 않으면 재시작 때 엉뚱한 슬롯에 옛 상태가 붙는다. */
  private syncRemappedStore(projectId: string, stale: readonly Pick<RoleFailoverStatePayload, 'scope' | 'roleKey'>[], moved: readonly RoleFailoverStatePayload[]): void {
    const store = this.deps.store;
    if (store === undefined) return;
    for (const old of stale) {
      this.queuePersistence(projectId, old, () => store.setRoleFailover(projectId, old.roleKey, null));
    }
    for (const next of moved) this.queuePersistence(projectId, next, () => this.persist(next, null));
  }

  /** 아직 읽지 못한 저장 기록의 옛 roleKey를 접수된 재배치에 따라 새 키로 옮긴다(지워졌으면 null). */
  private mapThroughRemaps(projectId: string, roleKey: string): string | null {
    let key: string | null = roleKey;
    for (const { moves, removed } of this.pendingRemaps.get(projectId) ?? []) {
      if (key === null) break;
      const to = moves.find((move) => move.from === key)?.to;
      if (to !== undefined) key = to;
      else if (removed.includes(key)) key = null;
    }
    return key;
  }

  /** 유휴가 되면 예약 전환을 먼저 처리하고, 예약 전환이 없으면 기존 복귀를 이어간다. */
  onChatState(identity: { readonly projectId: string; readonly roleKey: string }, state: SessionState): void {
    if (state !== 'IDLE_PROMPT' || this.deps.isStopped()) return;
    const key = this.key(identity.projectId, identity.roleKey);
    if (this.pendingSwitches.has(key)) {
      this.resumePendingSwitch(identity);
      return;
    }
    const resume = (): Promise<FailoverResult> | null => {
      if (this.states.get(key)?.status !== 'return-pending') return null;
      // 세션이 유휴가 됐으므로 대기 중이던 복귀 접수를 풀고 지금 다시 시도한다(FO-01).
      this.returnWaiting.delete(key);
      return this.returnRole({ projectId: identity.projectId, roleKey: identity.roleKey }, 'auto');
    };
    // 이미 불러온 프로젝트는 지금 바로, 재시작 직후라면 저장 상태를 읽은 뒤 이어간다(FO-02).
    const run = this.rehydrated.has(identity.projectId) ? resume() : this.ensureLoaded(identity.projectId).then(resume);
    void run?.catch((error: unknown) => this.deps.onError?.('failover.pendingReturn', error));
  }

  /** 담당 AI가 방전이어도 동급 대행 후보가 있으면 완주 가능(AutoDispatch 판단용). */
  canComplete(projectId: string, plans: PersonalPlansConfig, cli: CliId, priority?: readonly CliId[], bodyPriority?: readonly CliId[]): boolean {
    const snapshots = this.deps.quota();
    if (snapshots?.[cli]?.loggedIn === false) return false;
    if (snapshots === null || snapshots[cli]?.condition !== 'exhausted') return true;
    if (this.deps.isQuotaFallbackAvailable?.(cli) === true) return true;
    return selectActingRoleCandidate({
      scope: 'Body', originalRoleKey: `role-check:${projectId}`, originalCli: cli, plans, snapshots,
      priority: priority ?? DEFAULT_SETTINGS.candidatePriority,
      ...(bodyPriority === undefined ? {} : { bodyPriority }),
    }) !== null;
  }

  private resumePendingSwitch(identity: Pick<TriggerRequest, 'projectId' | 'roleKey'>): void {
    const key = this.key(identity.projectId, identity.roleKey);
    const pending = this.pendingSwitches.get(key);
    if (pending === undefined || this.inflight.has(key) || this.deps.isStopped()) return;
    this.pendingSwitches.delete(key);
    void this.trigger(pending.request, pending.origin).then(async result => {
      if (!result.ok) {
        const project = await this.projectOf(identity.projectId);
        if (project !== null) this.deps.notify?.(project.name, result.error ?? '예약한 권한대행 전환에 실패했습니다.');
      }
    }).catch((error: unknown) => this.deps.onError?.('failover.pendingSwitch', error));
  }

  private visibleState(state: RoleFailoverStatePayload): RoleFailoverStatePayload {
    const pending = this.pendingSwitches.get(this.key(state.projectId, state.roleKey));
    return pending === undefined ? state : { ...state, reason: pending.reason };
  }

  private async exclusive(projectId: string, roleKey: string, run: () => Promise<FailoverResult>, operation: Operation): Promise<FailoverResult> {
    const key = this.key(projectId, roleKey);
    const running = this.inflight.get(key);
    if (running !== undefined && (operation === 'join' || (operation === 'return' && running.operation === 'return'))) return running.work;
    // 첫 요청은 저장된 대행 상태를 먼저 읽어 와서 재시작 직후에도 normal로 오판하지 않는다(FO-02).
    const work = (running?.work.catch(() => undefined) ?? this.ensureLoaded(projectId)).then(run).finally(() => {
      if (this.inflight.get(key)?.work !== work) return;
      this.inflight.delete(key);
      // 유휴 신호가 전송·모델 변경 잠금 해제보다 빨리 오는 경우에도 예약을 다시 확인한다.
      if (!this.pendingSwitches.has(key) || this.switchWakeups.has(key) || this.deps.isStopped()
          || this.deps.chat.roleRuntime(projectId, roleKey)?.state !== 'IDLE_PROMPT') return;
      this.switchWakeups.add(key);
      setTimeout(() => {
        this.switchWakeups.delete(key);
        if (this.deps.chat.roleRuntime(projectId, roleKey)?.state === 'IDLE_PROMPT') this.resumePendingSwitch({ projectId, roleKey });
      }, 250).unref();
    });
    this.inflight.set(key, { work, operation });
    return work;
  }

  /** FO-02: 프로젝트의 저장된 대행 상태를 첫 사용 때 1회 읽어 메모리 상태 맵에 합친다. 실패는 빈 상태로 두고 잠시 뒤 다음 사용 때 다시 시도한다. */
  private ensureLoaded(projectId: string): Promise<void> {
    if (this.rehydrated.has(projectId)) return Promise.resolve();
    const running = this.rehydration.get(projectId);
    if (running !== undefined) return running;
    if (this.nowMs() < (this.rehydrateRetryAt.get(projectId) ?? 0)) return Promise.resolve();
    const load = this.rehydrate(projectId)
      .then(() => { this.rehydrateRetryAt.delete(projectId); })
      .catch((error: unknown) => {
        this.rehydrateRetryAt.set(projectId, this.nowMs() + REHYDRATE_RETRY_MS);
        this.deps.onError?.('failover.rehydrate', error);
      })
      .finally(() => this.rehydration.delete(projectId));
    this.rehydration.set(projectId, load);
    return load;
  }

  private nowMs(): number {
    return (this.deps.now ?? (() => new Date()))().getTime();
  }

  private async rehydrate(projectId: string): Promise<void> {
    const store = this.deps.store;
    if (store === undefined || store.getRoleFailovers === undefined) {
      this.rehydrated.add(projectId);
      return;
    }
    // 저장소를 먼저 읽고 프로젝트는 그 뒤에 가져와, 읽는 사이 바뀐 역할 구성을 반영한다.
    const roles = await store.getRoleFailovers(projectId);
    this.observeStoreRecovery();
    // 프로젝트를 아직 알 수 없으면(null) 적용하지 않고 다음 사용 때 다시 읽는다.
    const project = await this.projectOf(projectId);
    if (project === null) return;
    const saved: PersistedRoleState[] = [];
    for (const [roleKey, persisted] of Object.entries(roles)) {
      if (persisted.status !== 'acting' && persisted.status !== 'return-pending') continue;
      saved.push({
        roleKey, rank: persisted.scope, originalCli: persisted.originalCli, status: persisted.status, actingCli: persisted.actingCli,
        actingModel: persisted.actingModel, reason: persisted.reason, originalResetsAt: persisted.originalResetsAt,
        startedAt: persisted.startedAt, updatedAt: persisted.updatedAt,
      });
    }
    const staleOnDisk: PersistedRoleState[] = [];
    const movedStates: RoleFailoverStatePayload[] = [];
    for (const entry of saved) {
      // 저장 기록은 옛 역할 배치 기준이다. 읽기 전에 들어온 재배치를 먼저 적용한다.
      const roleKey = this.mapThroughRemaps(projectId, entry.roleKey);
      if (roleKey !== entry.roleKey) staleOnDisk.push(entry);
      if (roleKey === null) continue;
      const slot = ROLE_KEY.exec(roleKey);
      const role = slot === null ? undefined : project.roles[Number(slot[1])];
      // 그 사이 역할 구성이 바뀌어 같은 슬롯이 다른 역할이면 오래된 상태를 적용하지 않는다.
      if (role === undefined || role.rank !== entry.rank || role.cli !== entry.originalCli || entry.actingCli === null || entry.actingModel === null) {
        // TASK-100: 구성이 달라진(슬롯이 사라졌거나 다른 역할이 된) 기록은 적용하지 않고 저장소에서도 정리한 뒤 오류 기록에 남긴다.
        if (roleKey === entry.roleKey) staleOnDisk.push(entry);
        this.deps.onError?.('failover.stale', new Error('역할 구성이 달라져 저장된 권한대행 기록을 적용하지 않고 정리했습니다.'));
        continue;
      }
      // 로드 도중 이미 취임·복귀로 갱신된 역할은 최신 메모리 상태를 우선한다.
      if (this.states.has(this.key(projectId, roleKey))) continue;
      const next: RoleFailoverStatePayload = {
        ...this.stateOf(project, roleKey, role),
        scope: role.rank,
        status: entry.status,
        actingCli: entry.actingCli,
        actingModel: entry.actingModel,
        actingProviderSessionKey: actingSessionKeyFor(role.rank, roleKey, entry.actingCli),
        hotSwapped: true,
        reason: entry.reason,
        originalResetsAt: entry.originalResetsAt,
        startedAt: entry.startedAt,
        updatedAt: entry.updatedAt,
      };
      this.states.set(this.key(projectId, roleKey), next);
      if (roleKey !== entry.roleKey) movedStates.push(next);
    }
    this.pendingRemaps.delete(projectId);
    this.rehydrated.add(projectId);
    this.syncRemappedStore(projectId, staleOnDisk.map((entry) => ({ scope: entry.rank, roleKey: entry.roleKey })), movedStates);
  }

  private async projectOf(projectId: string): Promise<RoleFailoverProject | null> {
    return this.deps.getProject(projectId).catch(() => null);
  }

  private stateOf(project: RoleFailoverProject, roleKey: string, role: ProjectRoleSpec): RoleFailoverStatePayload {
    const known = this.states.get(this.key(project.id, roleKey));
    if (known !== undefined) return known;
    return {
      projectId: project.id,
      scope: role.rank,
      roleKey,
      status: 'normal',
      originalCli: role.cli,
      originalModel: { model: role.model, effort: role.effort === '' ? null : role.effort },
      actingCli: null,
      actingModel: null,
      actingProviderSessionKey: null,
      hotSwapped: false,
      reason: null,
      originalResetsAt: null,
      startedAt: null,
      updatedAt: this.nowIso(),
    };
  }

  private pickCandidate(
    project: RoleFailoverProject,
    roleKey: string,
    role: ProjectRoleSpec,
    currentSelection: ModelSelection | null,
    snapshots: FailoverQuotaSnapshots | null,
    settings: HeadFailoverSettings,
    preferred: CliId | undefined,
    allowHighCost: boolean,
  ): { readonly cli: CliId; readonly selection: ModelSelection } | null {
    const originalSelection = currentSelection ?? { model: role.model, effort: role.effort === '' ? null : role.effort };
    // 사용자 결정(DEC-259): DeepSeek·Grok도 Head 권한대행 후보로 허용한다(설치·로그인·요금제·비방전 조건은 selectActingRoleCandidate에서 검증).
    if (snapshots === null) {
      // 한도 정보가 없으면 사용자가 지정한 후보만 허용한다(자동 선출 불가).
      if (preferred === undefined || preferred === role.cli) return null;
      return { cli: preferred, selection: matchEquivalentModel({ originalCli: role.cli, originalSelection, targetCli: preferred, allowHighCost }).selection };
    }
    const candidate = selectActingRoleCandidate({
      scope: role.rank, originalRoleKey: roleKey, originalCli: role.cli, originalSelection, plans: project.plans,
      snapshots, priority: settings.candidatePriority,
      ...(settings.bodyPriority === undefined ? {} : { bodyPriority: settings.bodyPriority }),
      ...(preferred === undefined ? {} : { preferredCli: preferred }), allowHighCost,
    });
    if (candidate === null) return null;
    // 사용자가 고른 후보가 자격(설치·로그인·비방전·요금제)을 못 갖추면 다른 AI로 바꾸지 않고 거절한다.
    if (preferred !== undefined && candidate.cli !== preferred) return null;
    return { cli: candidate.cli, selection: candidate.selection };
  }

  private async doTrigger(req: TriggerRequest, origin: Origin): Promise<FailoverResult> {
    const startEpoch = this.remapEpoch.get(req.projectId) ?? 0;
    const slot = ROLE_KEY.exec(req.roleKey);
    if (slot === null) return { ok: false, state: null, error: '역할 슬롯이 올바르지 않습니다.' };
    const project = await this.projectOf(req.projectId);
    const role = project?.roles[Number(slot[1])];
    if (project === null || role === undefined) return { ok: false, state: null, error: '역할을 찾을 수 없습니다.' };
    const settings = resolveFailoverSettings((await this.deps.settings()).headFailover);
    const current = this.stateOf(project, req.roleKey, role);
    if (origin === 'auto' && (this.deps.isStopped() || !settings.enabled)) return { ok: false, state: current, error: 'E-STOP 또는 권한대행 꺼짐 상태에서는 자동 취임하지 않습니다.' };
    const acting = current.status === 'acting' || current.status === 'return-pending';
    if (acting) {
      if (req.candidateCli === undefined) return { ok: true, state: current, error: null };
      if (req.candidateCli === current.actingCli) return { ok: false, state: current, error: '선택한 AI가 이미 권한대행 중입니다.' };
      this.pendingSwitches.delete(this.key(req.projectId, req.roleKey));
      if (req.candidateCli === role.cli) return this.doReturn(req, origin);
    }
    if (req.candidateCli === role.cli) return { ok: false, state: current, error: '원래 AI와 같은 AI로는 대행할 수 없습니다.' };

    // 자동 취임은 절대 초고비용으로 시작하지 않는다(G-19). 사용자 요청의 allowHighCost만 그대로 전달한다.
    const allowHighCost = origin === 'user' && req.allowHighCost === true;
    const runtime = this.deps.chat.roleRuntime(req.projectId, req.roleKey);
    const snapshots = this.deps.quota();
    if (req.candidateCli !== undefined) {
      const plan = req.candidateCli === 'agy' ? project.plans.gemini : project.plans[req.candidateCli];
      if (!plan || plan === 'disabled') return { ok: false, state: current, error: '선택한 AI는 요금제 설정에서 꺼져 있습니다.' };
      if (snapshots?.[req.candidateCli]?.installed === false) return { ok: false, state: current, error: '선택한 AI가 설치되어 있지 않습니다.' };
    }
    const preferred = req.candidateCli ?? (current.status === 'takeover-pending' ? current.actingCli ?? undefined : undefined);
    const picked = this.pickCandidate(project, req.roleKey, role, (acting ? runtime?.originalSelection : runtime?.selection) ?? null, snapshots, settings, preferred, allowHighCost);
    if (picked === null) {
      const next: RoleFailoverStatePayload = req.candidateCli === undefined
        ? { ...current, status: 'all-exhausted', reason: '대행 가능한 AI가 없습니다', updatedAt: this.nowIso() }
        : current;
      if (next !== current) {
        this.publish(project, next);
        this.deps.notify?.(project.name, `${role.dept}: 대행 가능한 AI가 없어 복구 예정 시각까지 대기합니다`);
      }
      return { ok: false, state: next, error: req.candidateCli === undefined ? '대행 가능한 AI가 없습니다(4-AI 모두 한도 소진 또는 미설치).' : '선택한 AI는 지금 대행할 수 없습니다(미설치·로그인 필요·한도 소진·요금제 꺼짐).' };
    }
    const selection = req.selection ?? picked.selection;
    if (!allowHighCost) {
      const rule = HIGH_COST_RULES[picked.cli];
      const efforts = SUPPORTED_EFFORTS[picked.cli];
      const effort = selection.effort?.trim().toLowerCase().replace(/^extra[ -]high$|^x-high$/, 'xhigh') ?? '';
      const threshold = rule.effortAtOrAbove === null ? -1 : efforts.indexOf(rule.effortAtOrAbove);
      const model = selection.model.toLowerCase();
      if ((picked.cli === 'codex' && model.includes('astra'))
        || rule.modelNameIncludes.some(name => model.includes(name.toLowerCase()))
        || (threshold >= 0 && efforts.indexOf(effort) >= threshold)) {
        return { ok: false, state: current, error: 'G-19: 초고비용 모델 또는 추론 수준은 사용자 동의가 필요합니다.' };
      }
    }
    const actingKey = actingSessionKeyFor(role.rank, req.roleKey, picked.cli);
    const manualTakeoverPreview = origin === 'user' && (current.status !== 'takeover-pending' || req.selection !== undefined);
    const brief = await this.brief('takeover', project, req.roleKey, role, picked.cli, actingKey, settings, {
      fromCli: role.cli, fromModel: role.model, fromEffort: role.effort,
      toCli: picked.cli, toModel: selection.model, ...(selection.effort ? { toEffort: selection.effort } : {}),
      reason: manualTakeoverPreview ? MANUAL_TAKEOVER_REASON : current.reason ?? `${CLI_NAME[role.cli]} 한도 소진(자동 취임)`,
      originalResetsAt: current.originalResetsAt ?? resetsAtOf(snapshots?.[role.cli]),
    });
    // Head 취임이면 프로젝트의 고정 규칙 파일이 고정본과 다른지 사용자에게 알린다(TASK-074, DEC-86). 알림 실패는 취임을 막지 않는다.
    if (role.rank === 'Head') await this.noticeHeadRules(project);
    // 브리핑을 만드는 사이 E-STOP이 켜졌으면 자동 취임을 멈춘다.
    if (origin === 'auto' && this.deps.isStopped()) return { ok: false, state: current, error: 'E-STOP 중에는 자동 취임하지 않습니다.' };
    if ((this.remapEpoch.get(req.projectId) ?? 0) !== startEpoch) {
      return { ok: false, state: current, error: '역할 구성이 변경되어 권한대행 전환이 취소되었습니다.' };
    }
    const swapped = await this.deps.chat.swapDriverInPlace(req.projectId, req.roleKey, {
      cli: picked.cli, selection, actingSessionKey: actingKey, handoverBrief: brief, allowHighCost,
      ...(acting ? { replaceActing: true } : {}),
    });
    if ((this.remapEpoch.get(req.projectId) ?? 0) !== startEpoch) {
      return { ok: false, state: current, error: '역할 구성이 변경되어 권한대행 전환이 취소되었습니다.' };
    }
    if (acting && swapped.pending === true) {
      this.pendingSwitches.set(this.key(req.projectId, req.roleKey), { request: req, origin, reason: `대행 간 전환 예약: ${CLI_NAME[picked.cli]}` });
      return { ok: true, state: this.visibleState(current), error: null };
    }
    if (!swapped.ok) {
      await this.log(project, role, 'takeover-failed', picked.cli, swapped.error ?? 'swap failed');
      return { ok: false, state: current, error: swapped.error ?? '권한대행 전환에 실패했습니다.' };
    }
    const at = this.nowIso();
    // 한도 소진 제안의 승인과 사용자가 직접 시작한 대행을 구분한다.
    const manualTakeover = origin === 'user' && (current.status !== 'takeover-pending' || req.selection !== undefined);
    const next: RoleFailoverStatePayload = {
      ...current,
      scope: role.rank,
      status: 'acting',
      actingCli: picked.cli,
      actingModel: selection,
      actingProviderSessionKey: actingKey,
      hotSwapped: true,
      reason: manualTakeover ? MANUAL_TAKEOVER_REASON : current.reason ?? `${CLI_NAME[role.cli]} 한도 소진(자동 취임)`,
      originalResetsAt: current.originalResetsAt ?? resetsAtOf(snapshots?.[role.cli]),
      startedAt: at,
      updatedAt: at,
    };
    this.publish(project, next, swapped.sessionId);
    const from = CLI_NAME[current.actingCli ?? role.cli];
    const transition = `${from} → ${CLI_NAME[picked.cli]}`;
    await this.log(project, role, 'takeover', picked.cli, acting ? `대행 간 전환: ${transition}` : next.reason ?? '');
    this.safeNotify(project.name, `${role.dept}: ${transition} ${acting ? '대행 간 전환' : '권한대행 취임'}`);
    return { ok: true, state: next, error: null };
  }

  private async doReturn(req: { readonly projectId: string; readonly roleKey: string; readonly force?: boolean }, origin: Origin): Promise<FailoverResult> {
    const startEpoch = this.remapEpoch.get(req.projectId) ?? 0;
    const slot = ROLE_KEY.exec(req.roleKey);
    if (slot === null) return { ok: false, state: null, error: '역할 슬롯이 올바르지 않습니다.' };
    const project = await this.projectOf(req.projectId);
    const role = project?.roles[Number(slot[1])];
    if (project === null || role === undefined) return { ok: false, state: null, error: '역할을 찾을 수 없습니다.' };
    const current = this.stateOf(project, req.roleKey, role);
    const pendingKey = this.key(req.projectId, req.roleKey);
    if (origin === 'auto' && this.pendingSwitches.has(pendingKey)) {
      return { ok: false, state: current, error: '대행 간 전환이 예약되어 있습니다.' };
    }
    if (origin === 'user') this.pendingSwitches.delete(pendingKey);
    if (origin === 'auto' && this.deps.isStopped()) return { ok: false, state: current, error: 'E-STOP 중에는 자동 원대복귀하지 않습니다.' };
    if (origin === 'auto' && current.status === 'acting' && current.reason === MANUAL_TAKEOVER_REASON) {
      return { ok: false, state: current, error: '수동 권한대행은 사용자가 직접 복귀해야 합니다.' };
    }
    if (current.status !== 'acting' && current.status !== 'return-pending') {
      return { ok: false, state: current, error: '권한대행 중이 아닙니다.' };
    }
    const settings = resolveFailoverSettings((await this.deps.settings()).headFailover);
    const actingCli = current.actingCli ?? role.cli;
    const brief = await this.brief('return', project, req.roleKey, role, actingCli, current.actingProviderSessionKey ?? actingSessionKeyFor(role.rank, req.roleKey, actingCli), settings, {
      fromCli: actingCli, fromModel: current.actingModel?.model, ...(current.actingModel?.effort ? { fromEffort: current.actingModel.effort } : {}),
      toCli: role.cli, toModel: role.model, toEffort: role.effort,
      reason: current.reason, originalResetsAt: current.originalResetsAt,
    });
    const waitingKey = this.key(req.projectId, req.roleKey);
    // 브리핑 생성 중 E-STOP 또는 역할 재배치가 발생했으면 복귀를 중단한다(CRASH-B07, CRASH-B15).
    if (origin === 'auto' && this.deps.isStopped()) return { ok: false, state: current, error: 'E-STOP 중에는 자동 원대복귀하지 않습니다.' };
    if ((this.remapEpoch.get(req.projectId) ?? 0) !== startEpoch) {
      return { ok: false, state: current, error: '역할 구성이 변경되어 원대복귀가 취소되었습니다.' };
    }
    // 시도를 시작할 때 이전 접수 표시를 풀고, 이번 결과가 `pending`일 때만 다시 건다. 오류·예외로 끝나면 표시가 남지 않아 다음 갱신에서 재시도된다(FO-01).
    this.returnWaiting.delete(waitingKey);
    const restored = await this.deps.chat.restoreOriginalDriverInPlace(req.projectId, req.roleKey, {
      returnBrief: brief, ...(req.force === true ? { force: true } : {}),
    });
    if ((this.remapEpoch.get(req.projectId) ?? 0) !== startEpoch) {
      return { ok: false, state: current, error: '역할 구성이 변경되어 원대복귀가 취소되었습니다.' };
    }
    if (restored.status === 'pending') {
      const next: RoleFailoverStatePayload = { ...current, status: 'return-pending', updatedAt: this.nowIso() };
      if (current.status !== 'return-pending') this.publish(project, next, restored.sessionId);
      this.returnWaiting.add(waitingKey);
      return { ok: true, state: next, error: null };
    }
    if (restored.status === 'error') {
      await this.log(project, role, 'return-failed', actingCli, restored.error ?? 'restore failed');
      return { ok: false, state: current, error: restored.error ?? '원대복귀에 실패했습니다.' };
    }
    const next: RoleFailoverStatePayload = {
      ...current, status: 'normal', actingCli: null, actingModel: null, actingProviderSessionKey: null, hotSwapped: false,
      reason: null, originalResetsAt: null, startedAt: null, updatedAt: this.nowIso(),
    };
    this.publish(project, next, restored.sessionId);
    if (restored.status === 'returned') {
      await this.log(project, role, 'return', actingCli, origin === 'auto' ? '원래 AI 한도 복구' : '사용자 복귀');
      this.safeNotify(project.name, `${role.dept}: 원래 AI(${CLI_NAME[role.cli]})로 복귀 완료`);
    }
    return { ok: true, state: next, error: null };
  }

  private async brief(
    kind: 'takeover' | 'return',
    project: RoleFailoverProject,
    roleKey: string,
    role: ProjectRoleSpec,
    actingCli: CliId,
    actingKey: string,
    settings: HeadFailoverSettings,
    extraMeta?: {
      readonly fromCli?: CliId;
      readonly fromModel?: string;
      readonly fromEffort?: string;
      readonly toCli?: CliId;
      readonly toModel?: string;
      readonly toEffort?: string;
      readonly at?: string;
      readonly reason?: string | null;
      readonly originalResetsAt?: string | null;
    },
  ): Promise<string> {
    const recentItems = await this.deps.chat.recentItems(project.id, roleKey, settings.handoverRecentTurns * 8).catch(() => []);
    // TASK-174: 스냅샷은 Head 브리핑에만 쓴다. 만들기·읽기에 실패해도 취임·복귀는 막지 않는다.
    const appSnapshot = role.rank === 'Head' && this.deps.appSnapshot !== undefined
      ? await this.deps.appSnapshot(project.id).catch((error: unknown) => { this.deps.onError?.('failover.snapshot', error); return null; })
      : null;
    const extra = extraMeta ?? {};
    const switchMeta = role.rank === 'Head' ? {
      fromCli: extra.fromCli ?? (kind === 'takeover' ? role.cli : actingCli),
      toCli: extra.toCli ?? (kind === 'takeover' ? actingCli : role.cli),
      ...(extra.fromModel !== undefined && extra.fromModel !== '' ? { fromModel: extra.fromModel } : {}),
      ...(extra.fromEffort !== undefined && extra.fromEffort !== '' ? { fromEffort: extra.fromEffort } : {}),
      ...(extra.toModel !== undefined && extra.toModel !== '' ? { toModel: extra.toModel } : {}),
      ...(extra.toEffort !== undefined && extra.toEffort !== '' ? { toEffort: extra.toEffort } : {}),
      ...(extra.at !== undefined && extra.at !== '' ? { at: extra.at } : { at: this.nowIso() }),
      ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
      ...(extra.originalResetsAt !== undefined ? { originalResetsAt: extra.originalResetsAt } : {}),
    } : undefined;
    const input: HandoverBriefInput = {
      scope: role.rank, projectRoot: project.dirPath, originalCli: role.cli, actingCli,
      originalRoleKey: roleKey, actingRoleKey: actingKey, recentItems, recentTurns: settings.handoverRecentTurns,
      ...(appSnapshot === null ? {} : { appSnapshot }),
      ...(switchMeta === undefined ? {} : { switchMeta }),
    };
    const build = kind === 'takeover' ? (this.deps.buildTakeover ?? buildTakeoverBrief) : (this.deps.buildReturn ?? buildReturnBrief);
    try {
      return await build(input);
    } catch (error) {
      this.deps.onError?.('failover.brief', error);
      return role.rank === 'Head'
        ? buildHeadRoleFramingPrompt({ hasBodyRoles: true, acting: true })
        : '';
    }
  }

  private publish(project: RoleFailoverProject | null, state: RoleFailoverStatePayload, sessionId: string | null = null): void {
    this.states.set(this.key(state.projectId, state.roleKey), state);
    // 복귀 대기 상태에서 벗어나면(복귀 완료·제안 철회 등) 접수 표시도 함께 푼다.
    if (state.status !== 'return-pending') this.returnWaiting.delete(this.key(state.projectId, state.roleKey));
    try {
      this.safePushRole(state);
    } finally {
      if (project !== null && this.deps.store !== undefined) {
        this.queuePersistence(state.projectId, state, () => this.persist(state, sessionId));
      }
    }
  }

  private reportPersistence(scope: string, metadata: object): void {
    try {
      const diagnostic = new Error(JSON.stringify(metadata));
      delete diagnostic.stack;
      this.deps.onError?.(scope, Object.assign(diagnostic, metadata));
    }
    catch { /* 진단 콜백 실패가 저장을 중단시키지 않는다. */ }
  }

  private observeStoreRecovery(): void {
    try {
      const recovery = this.deps.store?.lastRecovery?.();
      if (recovery && recovery !== this.lastRecovery) {
        this.lastRecovery = recovery;
        this.emptyRecoveryReported.clear();
        const { mode, backupFile, projects, at } = recovery;
        this.reportPersistence('failover.store-recovered', {
          mode, backupFile: backupFile === null ? null : path.win32.basename(backupFile), projects, at,
        });
      }
      const backupFailure = this.deps.store?.lastBackupFailure?.();
      if (backupFailure && backupFailure !== this.lastBackupFailure) {
        this.lastBackupFailure = backupFailure;
        this.reportPersistence('failover.store-backup-failed', { at: backupFailure.at });
      }
    } catch {
      this.reportPersistence('failover.store-diagnostics-failed', {});
    }
  }

  private queuePersistence(projectId: string, role: Pick<RoleFailoverStatePayload, 'scope' | 'roleKey'>, write: PendingPersistence['write']): void {
    const key = this.key(projectId, role.roleKey);
    const prior = this.dirty.get(key);
    if (prior?.timer !== undefined) clearTimeout(prior.timer);
    const pending: PendingPersistence = { projectId, write, attempts: 0, reported: false };
    this.dirty.set(key, pending);
    void this.runPersistence(key, pending);
  }

  private runPersistence(key: string, pending: PendingPersistence, flushing = false): Promise<void> {
    if (pending.running) return pending.running;
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    pending.timer = undefined;
    const run = async () => {
      if (this.dirty.get(key) !== pending) return;
      pending.attempts += 1;
      try {
        await pending.write();
        if (this.dirty.get(key) === pending) this.dirty.delete(key);
      } catch {
        if (this.dirty.get(key) !== pending) return;
        const delay = PERSIST_RETRY_MS[pending.attempts - 1];
        if (!flushing && delay !== undefined) {
          pending.timer = setTimeout(() => { void this.runPersistence(key, pending); }, delay);
          pending.timer.unref();
        } else if (!pending.reported) {
          pending.reported = true;
          this.reportPersistence('failover.persist-failed', { key, attempts: pending.attempts });
        }
      } finally {
        this.observeStoreRecovery();
      }
    };
    const tail = this.persistenceTails.get(pending.projectId);
    const work = (tail ? tail.then(run) : run()).finally(() => {
      pending.running = undefined;
      if (this.persistenceTails.get(pending.projectId) === work) this.persistenceTails.delete(pending.projectId);
    });
    pending.running = work;
    this.persistenceTails.set(pending.projectId, work);
    return work;
  }

  /** 예약된 재시도와 소진된 항목을 다음 지연 없이 한 번 저장한다. */
  async flush(): Promise<void> {
    const attempted = new Set<PendingPersistence>();
    for (;;) {
      const batch = [...this.dirty].filter(([, pending]) => !attempted.has(pending));
      if (batch.length === 0) return;
      await Promise.all(batch.map(async ([key, pending]) => {
        attempted.add(pending);
        if (pending.running) await pending.running;
        if (this.dirty.get(key) === pending) await this.runPersistence(key, pending, true);
      }));
    }
  }

  private async persist(state: RoleFailoverStatePayload, sessionId: string | null): Promise<void> {
    const store = this.deps.store;
    if (store === undefined) return;
    const persistable = state.scope === 'Head'
      ? state.status !== 'normal'
      : (state.status === 'acting' || state.status === 'return-pending') && state.actingCli !== null && state.actingModel !== null;
    if (!persistable) {
      await store.setRoleFailover(state.projectId, state.roleKey, null);
      return;
    }
    const actingKey = state.actingCli === null ? null : actingSessionKeyFor(state.scope, state.roleKey, state.actingCli);
    await store.setRoleFailover(state.projectId, state.roleKey, {
      scope: state.scope,
      roleKey: state.roleKey,
      originalCli: state.originalCli,
      status: state.status,
      actingCli: state.actingCli,
      actingModel: state.actingModel,
      actingSessionId: state.actingCli === null ? null : sessionId ?? this.deps.chat.roleRuntime(state.projectId, state.roleKey)?.sessionId ?? actingKey,
      actingProviderSessionKey: state.actingProviderSessionKey ?? actingKey,
      originalModel: state.originalModel,
      hotSwapped: state.hotSwapped,
      reason: state.reason,
      originalResetsAt: state.originalResetsAt,
      startedAt: state.startedAt,
      updatedAt: state.updatedAt,
    });
  }

  /**
   * Head 취임 직후: 프로젝트의 HEAD_RULES.md를 고정본과 대조해 `drift`·`unreadable`이면 사용자에게 한 번 알린다(알림 + onError 기록).
   * 같은 프로젝트에서 같은 상태가 이어지면 다시 알리지 않고, 상태가 바뀌면(정상→변조 등) 다시 알린다. 파일이 없으면(이전 프로젝트) 조용하다.
   * 대조는 `head-rules`의 재사용 함수가 한다 — 추후 "프로젝트 열 때 점검"(1안)도 같은 함수를 부르면 된다.
   */
  private async noticeHeadRules(project: RoleFailoverProject): Promise<void> {
    // 알림·오류 기록 중 어느 쪽이 던져도 취임을 막지 않는다.
    const report = (error: unknown): void => {
      try { this.deps.onError?.('failover.headRules', error); } catch { /* 보고 실패는 무시 */ }
    };
    try {
      const { status } = await checkProjectHeadRules({ projectRoot: project.dirPath });
      const last = this.headRulesSeen.get(project.id);
      this.headRulesSeen.set(project.id, status);
      if ((status !== 'drift' && status !== 'unreadable') || last === status) return;
      const message = status === 'drift'
        ? '프로젝트의 Head 고정 규칙 파일(HEAD_RULES.md)이 고정본과 다릅니다. 대행 Head는 고정본을 따릅니다.'
        : '프로젝트의 Head 고정 규칙 파일(HEAD_RULES.md)을 읽을 수 없습니다. 대행 Head는 고정본을 따릅니다.';
      try { this.deps.notify?.(project.name, message); } catch (error) { report(error); }
      report(new Error(message));
    } catch (error) {
      report(error);
    }
  }

  private async log(project: RoleFailoverProject, role: ProjectRoleSpec, event: HandoverLogEntry['event'], actingCli: CliId, reason: string): Promise<void> {
    if (this.deps.appendLog === undefined) return;
    const index = project.roles.indexOf(role);
    const failureKey = this.key(project.id, `role-${index}`);
    if (event === 'takeover-failed' || event === 'return-failed') {
      const signature = `${event}|${actingCli}|${reason}`;
      if (this.lastFailure.get(failureKey) === signature) return;
      this.lastFailure.set(failureKey, signature);
    } else {
      this.lastFailure.delete(failureKey);
    }
    try {
      await this.deps.appendLog({
        projectRoot: project.dirPath,
        entry: { timestamp: this.nowIso(), scope: role.rank, event, originalCli: role.cli, actingCli, reason: reason.slice(0, 200) },
      });
    } catch (error) {
      this.deps.onError?.('failover.log', error);
    }
  }
}
