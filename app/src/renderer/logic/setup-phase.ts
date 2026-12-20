/**
 * 프로젝트 초기 셋업 팝업이 보여 줄 단계 판정(순수 함수).
 * Head 세션의 상태와 "세션 시작 자체의 실패 사유"를 함께 보고, 사용자가 팝업에 갇히지 않도록
 * 끝난 상태(종료·시작 실패)를 진행 중과 구분한다.
 */

import type { SessionState } from '../../../contracts/hub-events';

export type SetupPhase = 'ready' | 'tui' | 'exited' | 'failed' | 'running';

/** START.md 킥오프 전송 상태: 대기 → 전송 완료. */
export type KickoffStatus = 'waiting' | 'sent';

/** 새 프로젝트의 Head 세션에 한 번만 보내는 첫 지시(DEC-35). 한 줄이어야 한다(줄바꿈은 CLI에서 전송으로 처리된다). */
export const START_KICKOFF_PROMPT =
  'START.md와 _ai_hub/00_plan/ROSTER.md를 읽고, 프로젝트 주제에 대해 80% 이상 이해할 수 있도록 핵심 질문 3~5개를 논안과 1안·2안(필요하면 추천안과 이유) 형식으로 한국어로 먼저 물어봐 주세요.';

/**
 * @param headState  Head 세션 상태. 세션이 아직(또는 끝내) 만들어지지 않았으면 undefined.
 * @param startError 가장 최근 시작 시도의 실패 사유. 다시 시도를 시작하면 null로 돌아간다.
 * @param kickoff    START.md 킥오프 전송 상태. 보낸 뒤에는 Head가 응답하느라 작업 중이어도 준비가 끝난 것으로 본다.
 */
export function setupPhase(headState: SessionState | undefined, startError: string | null, kickoff: KickoffStatus | null = null): SetupPhase {
  if (headState === 'IDLE_PROMPT') return 'ready';
  if (headState === 'AWAITING_USER_TUI') return 'tui';
  // 세션이 없거나 이미 끝난 상태에서 시작 오류가 있으면, 가장 최근 사건은 "시작 실패"다.
  if (startError !== null && (headState === undefined || headState === 'EXITED')) return 'failed';
  if (headState === 'EXITED') return 'exited';
  return kickoff === 'sent' && headState !== undefined ? 'ready' : 'running';
}

/**
 * 지휘실 입장 버튼을 열어도 되는지. 준비 완료이거나, 킥오프를 이미 보냈고 세션이 살아 있으면 연다
 * (킥오프 뒤 Head가 권한 확인 화면을 띄운 경우에도 사용자가 팝업에 갇히지 않는다).
 */
export function canEnterStudio(phase: SetupPhase, kickoff: KickoffStatus | null): boolean {
  return phase === 'ready' || (kickoff === 'sent' && phase === 'tui');
}

export interface KickoffLedger {
  /** 새 프로젝트 셋업을 등록한다. 같은 셋업(token)을 다시 등록해도 상태는 바뀌지 않는다. */
  arm(projectId: string, token: object): void;
  /** 등록되지 않은 프로젝트(기존 프로젝트 열기 등)는 null. */
  status(projectId: string): KickoffStatus | null;
  /** 지금 킥오프를 보내야 하면 true를 돌려주고 즉시 "전송 완료"로 바꾼다. 프로젝트(셋업)당 한 번만 true다. */
  claim(projectId: string, headState: SessionState | undefined): boolean;
}

/**
 * 킥오프 전송 장부. 새 프로젝트 셋업마다 정확히 한 번만 전송을 허락한다.
 * 화면이 다시 그려지거나 Head 세션을 다시 시작해도 한 번 보낸 프로젝트에는 다시 보내지 않으며,
 * 동의·신뢰 화면(AWAITING_USER_TUI) 등 입력 대기가 아닌 상태에서는 절대 허락하지 않는다.
 */
export function createKickoffLedger(): KickoffLedger {
  const statuses = new Map<string, KickoffStatus>();
  const seen = new WeakSet<object>();
  return {
    arm(projectId, token) {
      if (seen.has(token)) return;
      seen.add(token);
      statuses.set(projectId, 'waiting');
    },
    status: (projectId) => statuses.get(projectId) ?? null,
    claim(projectId, headState) {
      if (headState !== 'IDLE_PROMPT' || statuses.get(projectId) !== 'waiting') return false;
      statuses.set(projectId, 'sent');
      return true;
    },
  };
}
