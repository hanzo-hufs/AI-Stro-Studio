/**
 * DEC-52: Body 보고서 완료 → 활성 Head 대기열 자동 적재.
 * - (projectId, taskId, reportSha256) 단위로 한 번만 처리한다(같은 보고서 재감지·재생 무시).
 * - 활성 Head가 IDLE_PROMPT이면 즉시 `TASK-XXX 보고 확인해`를 'chain'으로 보낸다.
 * - BUSY · 승인 대기 · 미시작이면 `head:review-queued`를 푸시해 렌더러 Head 작성창 대기열에 적재한다.
 *   이 경우 메인은 나중에 다시 보내지 않는다(렌더러 대기열이 IDLE_PROMPT에서 보낸다 → 중복 발송 방지).
 * - 성공·실패 모두 해당 보고서를 쓴 Body 타임라인에 남긴다. 보고서 원문은 다루지 않는다(해시만).
 */

import type { SessionState } from '../../../contracts/hub-events';
import type { HeadReviewQueuedPayload } from '../../../contracts/ipc-channels';

const TASK_ID = /^TASK-\d{3,}(?:-(?:R|H)\d+)?$/;
const MAX_SEEN = 2_000;

export interface ActiveHeadTarget {
  readonly sessionId: string | null;
  readonly state: SessionState | null;
}

export interface ReviewQueueDeps {
  readonly isStopped: () => boolean;
  readonly activeHead: (projectId: string) => ActiveHeadTarget | null;
  readonly send: (sessionId: string, text: string) => Promise<{ readonly accepted: boolean; readonly reason?: string }>;
  readonly push: (payload: HeadReviewQueuedPayload) => void | boolean;
  readonly reportDigest: (projectId: string, ai: HeadReviewQueuedPayload['ai'], taskId: string) => Promise<string | null>;
  readonly notice?: (input: Pick<HeadReviewQueuedPayload, 'projectId' | 'ai' | 'taskId'>, level: 'info' | 'warning', text: string) => void;
  readonly now?: () => Date;
}

export type ReviewOutcome = 'sent' | 'queued' | 'failed' | 'duplicate' | 'ignored';

export function reviewPrompt(taskId: string): string {
  return `${taskId} 보고 확인해`;
}

export function createReviewQueue(deps: ReviewQueueDeps) {
  const seen = new Set<string>();
  const handled = new Set<string>();
  const inflight = new Set<string>();

  function remember(set: Set<string>, key: string): void {
    set.add(key);
    if (set.size > MAX_SEEN) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
  }

  async function onReport(input: {
    readonly projectId: string;
    readonly ai: HeadReviewQueuedPayload['ai'];
    readonly taskId: string;
    readonly reportStatus: HeadReviewQueuedPayload['reportStatus'];
  }): Promise<ReviewOutcome> {
    if (!TASK_ID.test(input.taskId)) return 'ignored';
    const digest = await deps.reportDigest(input.projectId, input.ai, input.taskId).catch(() => null);
    if (digest === null) return 'ignored';
    const key = `${input.projectId}\0${input.taskId}\0${digest}`;
    if (seen.has(key) || inflight.has(key)) return 'duplicate';
    inflight.add(key);
    try {
      const outcome = await deliver(input).catch(() => 'failed' as const);
      if (outcome !== 'failed') remember(seen, key);
      if (outcome !== 'failed') remember(handled, `${input.projectId}\0${input.taskId}`);
      if (outcome === 'failed') {
        deps.notice?.(input, 'warning', `⚠ Head에게 보고 요청을 보내지 못했어요 (${input.taskId}) — Head 세션에 "${reviewPrompt(input.taskId)}"를 직접 보내 주세요`);
      } else {
        deps.notice?.(input, 'info', `✅ Head에게 보고 요청을 성공적으로 보냈어요 (${input.taskId})`);
      }
      return outcome;
    } finally {
      inflight.delete(key);
    }
  }

  async function deliver(input: Pick<HeadReviewQueuedPayload, 'projectId' | 'ai' | 'taskId' | 'reportStatus'>): Promise<'sent' | 'queued' | 'failed'> {
    if (deps.isStopped()) return 'failed';
    const head = deps.activeHead(input.projectId);
    if (head === null) return 'failed';
    const prompt = reviewPrompt(input.taskId);
    if (head.sessionId !== null && head.state === 'IDLE_PROMPT') {
      const result = await deps.send(head.sessionId, prompt);
      if (result.accepted) return 'sent';
      if (result.reason === 'busy' || result.reason === 'awaiting-approval' || result.reason === 'not-started') {
        return deps.push({ ...input, prompt, queuedAt: (deps.now ?? (() => new Date()))().toISOString() }) === false ? 'failed' : 'queued';
      }
      // 조회 직후 사용자 입력 등으로 BUSY가 된 경우에는 정상 대기열로 넘긴다.
      const current = deps.activeHead(input.projectId);
      if (deps.isStopped() || current === null || current.state === 'IDLE_PROMPT') return 'failed';
    }
    return deps.push({ ...input, prompt, queuedAt: (deps.now ?? (() => new Date()))().toISOString() }) === false ? 'failed' : 'queued';
  }

  /** 체이닝 A-1 자동 검토 알림과 중복 발송을 막기 위해, 이미 Head에 보냈거나 적재한 작업인지. */
  function handledTask(projectId: string, taskId: string): boolean {
    return handled.has(`${projectId}\0${taskId}`);
  }

  return { onReport, handledTask };
}

export type ReviewQueue = ReturnType<typeof createReviewQueue>;
