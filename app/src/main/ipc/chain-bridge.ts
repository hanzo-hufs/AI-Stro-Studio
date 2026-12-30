import type { HubEvent } from '../../../contracts/hub-events';
import type { GateChoice, IpcEventChannel, IpcEventMap, IpcInvokeMap } from '../../../contracts/ipc-channels';
import type { ChainOptions, ChainSnapshot, ReviewNotice } from '../chain-engine';
import { archiveClosedTaskIds, CLOSED_TASK_STATUSES } from '../hub-watcher/plan-parser';
import type { SessionInfo } from '../pty/session-manager';
import type { HubProjection } from './hub-projection';

/**
 * 체이닝 엔진 배선(TASK-019 REQ-1). 엔진(chain-engine/**)은 읽기 전용으로 import만 한다.
 * 스냅샷 공급자는 보수적이다:
 * - 작업·계획 리비전·문서 해시·대상 세션(역할·CLI가 정확히 하나로 정해질 때)이 모두 확인돼야 스냅샷을 준다.
 * - reviewVerified는 항상 false(보고서 §3 신고 경로와 실제 변경 경계 검증기가 아직 없음 → 자동 검토 알림 대신 게이트 카드).
 * - startEligible은 허브 선행 조건 평가(evaluatePreflight)로만 정한다.
 */

export interface ChainEngineHandle {
  observeHub(event: HubEvent): void;
  decide(id: string, choice: GateChoice, trustedSession: string): string;
  estop(active: boolean): void;
  update(input: unknown): string;
  policyJson(): string;
}

export interface ChainBridgeDeps {
  readonly createEngine: (options: ChainOptions) => ChainEngineHandle;
  readonly push: <C extends IpcEventChannel>(channel: C, payload: IpcEventMap[C]) => void;
  readonly hub: HubProjection;
  readonly sessions: () => readonly ChainSession[];
  readonly projectId: () => string | null;
  /** 작업 문서(지시서·보고서) 원시 바이트 SHA-256(64 hex). 확인 불가면 null. */
  readonly digestOf: (taskId: string) => Promise<string | null>;
  readonly preflightEligible: (taskId: string) => boolean;
  readonly notifyReview: (notice: ReviewNotice) => boolean;
  readonly persistPolicy?: (policyJson: string) => void;
  /** DEC-56: 지금 지휘권을 쥔 Head 채팅 세션 ID. Head 후보가 여럿이면 이 세션 하나만 리뷰 대상으로 쓴다. */
  readonly activeHeadSessionId?: () => string | null;
  readonly audit?: ChainOptions['audit'];
  readonly policy?: unknown;
}

type ChainSession = Pick<SessionInfo, 'id' | 'cli' | 'role' | 'state'>;

const AI_TO_CLI = { claude: 'claude', codex: 'codex', gemini: 'agy', copilot: 'copilot', deepseek: 'deepseek', grok: 'grok' } as const;
const MAX_GATES = 256;
const MAX_DIGESTS = 256;

export function createChainBridge(deps: ChainBridgeDeps) {
  const digests = new Map<string, string>();
  const gates = new Map<string, string | null>();
  let archivedTaskIds: ReadonlySet<string> | undefined;

  function isDigestClosed(taskId: string): boolean {
    const status = deps.hub.task(taskId)?.status;
    return archivedTaskIds?.has(taskId) === true || (status !== undefined && CLOSED_TASK_STATUSES.has(status));
  }

  function target(taskId: string): ChainSession | null {
    const task = deps.hub.task(taskId);
    if (task === null) return null;
    const review = task.report === 'COMPLETE';
    const live = deps.sessions().filter((s) => s.state !== 'EXITED');
    if (review) {
      const heads = live.filter((s) => s.role === 'Head');
      // 활성 지휘 세션 1개만 체이닝 리뷰 대상으로 노출한다(대행 핫스왑 · 터미널 병존 시 모호성 제거).
      const preferred = deps.activeHeadSessionId?.() ?? null;
      const active = preferred === null ? undefined : heads.find((s) => s.id === preferred);
      if (active !== undefined) return active;
      return heads.length === 1 ? heads[0]! : null;
    }
    const matches = live.filter((s) => s.role === 'Body' && s.cli === AI_TO_CLI[task.ai]);
    return matches.length === 1 ? matches[0]! : null;
  }

  function readSnapshot(taskId: string): ChainSnapshot | null {
    const task = deps.hub.task(taskId);
    const projectId = deps.projectId();
    const planRev = deps.hub.planRev();
    const digest = digests.get(taskId);
    const session = target(taskId);
    if (task === null || projectId === null || planRev === null || digest === undefined || session === null) return null;
    return {
      projectId, taskId, planRev, digest,
      sessionId: session.id, role: session.role, sessionState: session.state,
      facts: { size: task.size, ...(task.report === null ? {} : { reportState: task.report }), ...(task.overall === null ? {} : { overall: task.overall }) },
      reviewVerified: false,
      startEligible: deps.preflightEligible(taskId),
    };
  }

  const engine = deps.createEngine({
    readSnapshot,
    notify: (notice) => { deps.notifyReview(notice); },
    onGate: (payload) => {
      if (gates.size >= MAX_GATES) gates.delete(gates.keys().next().value!);
      gates.set(payload.gateId, payload.sessionId);
      deps.push('gate:opened', payload);
    },
    ...(deps.audit === undefined ? {} : { audit: deps.audit }),
    ...(deps.policy === undefined ? {} : { policy: deps.policy }),
  });

  function eventTaskId(event: HubEvent): string | null {
    return event.type === 'task.issued' || event.type === 'status.changed' || event.type === 'report.state' ? event.taskId : null;
  }

  return {
    /** 허브 이벤트 → 투영 갱신 → 문서 해시 갱신 → 엔진 관찰(순서 보장). */
    async observe(event: HubEvent): Promise<void> {
      deps.hub.handle(event);
      const archived = archiveClosedTaskIds(event);
      const taskId = eventTaskId(event);
      if (archived !== undefined) {
        archivedTaskIds = archived;
        for (const id of digests.keys()) {
          if (archived.has(id)) digests.delete(id);
        }
      } else if (taskId !== null) {
        if ((event.type === 'status.changed' && CLOSED_TASK_STATUSES.has(event.to)) || isDigestClosed(taskId)) {
          digests.delete(taskId);
        } else {
          const digest = await deps.digestOf(taskId).catch(() => null);
          if (!isDigestClosed(taskId)) {
            if (digest !== null && /^[a-f0-9]{64}$/.test(digest)) {
              digests.set(taskId, digest);
              if (digests.size > MAX_DIGESTS) digests.delete(digests.keys().next().value!);
            } else {
              digests.delete(taskId);
            }
          }
        }
      }
      engine.observeHub(event);
    },
    /** 게이트 카드가 가리킨 세션으로만 결정한다. 같은 카드는 한 번만 소비. */
    decide(payload: { readonly gateId: string; readonly choice: GateChoice }): string {
      if (!gates.has(payload.gateId)) return 'UNKNOWN';
      const sessionId = gates.get(payload.gateId) ?? '';
      gates.delete(payload.gateId);
      return engine.decide(payload.gateId, payload.choice, sessionId);
    },
    estop(active: boolean): void {
      engine.estop(active);
      if (active) gates.clear();
      deps.push('chain:estop-state', { active });
    },
    policyGet(): IpcInvokeMap['chain:policy-get']['response'] {
      return { policyJson: engine.policyJson() };
    },
    policyUpdate(input: IpcInvokeMap['chain:policy-update']['request']): IpcInvokeMap['chain:policy-update']['response'] {
      try {
        const policyJson = engine.update(input);
        deps.persistPolicy?.(policyJson);
        return { ok: true, policyJson, error: null };
      } catch {
        return { ok: false, policyJson: engine.policyJson(), error: '정책 값을 확인하세요(dryRun · A-2 참여 여부만 바꿀 수 있습니다).' };
      }
    },
    reset(): void {
      archivedTaskIds = undefined;
      digests.clear();
      gates.clear();
    },
  };
}

export type ChainBridge = ReturnType<typeof createChainBridge>;
