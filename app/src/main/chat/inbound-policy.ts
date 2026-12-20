/**
 * TASK-288 REQ-1: 허브 중계 수신 메시지 3단 정책 (`delivered` / `held` / `refused`).
 * DEC-12 Body↔Body 직접 전달은 최우선 거절이다.
 */
import type { SessionState } from '../../../contracts/hub-events';

export type InboundSenderRole = 'user' | 'head' | 'body' | 'system';
export type InboundTargetRole = 'head' | 'body';
export type InboundTargetState = SessionState | 'offline';
export type InboundVerdict = 'delivered' | 'held' | 'refused';

export interface InboundMessageInput {
  readonly senderRole: InboundSenderRole;
  readonly targetRole: InboundTargetRole;
  readonly targetState: InboundTargetState;
  readonly estopActive: boolean;
  readonly frozen: boolean;
  readonly hasPendingApproval: boolean;
  readonly forgedMarker?: boolean;
}

export interface InboundMessageDecision {
  readonly verdict: InboundVerdict;
  readonly queued: boolean;
  readonly reason: string;
}

function delivered(queued: boolean, reason: string): InboundMessageDecision {
  return { verdict: 'delivered', queued, reason };
}

function held(reason: string): InboundMessageDecision {
  return { verdict: 'held', queued: false, reason };
}

function refused(reason: string): InboundMessageDecision {
  return { verdict: 'refused', queued: false, reason };
}

export function evaluateInboundMessage(input: InboundMessageInput): InboundMessageDecision {
  if (input.senderRole === 'body' && input.targetRole === 'body') {
    return refused('dec-12-body-to-body-forbidden');
  }
  if (input.forgedMarker === true) return refused('forged-marker');
  if (input.estopActive && input.senderRole !== 'user') return refused('estop-active');

  if (input.frozen) return held('restructure-frozen');
  if (input.hasPendingApproval && input.senderRole !== 'user') return held('approval-pending');
  if (input.estopActive && input.senderRole === 'user') return held('estop-active');

  if (input.targetState === 'IDLE_PROMPT' || input.targetState === 'offline' || input.targetState === 'EXITED') {
    return delivered(false, 'immediate');
  }
  return delivered(true, 'queued-busy');
}
