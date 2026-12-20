/**
 * TASK-212(DEC-308 · Q-219:1): 접힌 사이드바 40px 스트립 E-STOP 아이콘 오발동 방지 — 두 번 누르기 판정 순수 함수.
 * - 긴급 정지가 꺼진 상태에서 첫 클릭은 정지를 실행하지 않고 대기(arm, 기본 2초) 상태로 바꾼다.
 * - 대기 중(windowMs 안) 다시 누르면 정지를 실행한다.
 * - 대기 시간이 지났거나 다른 곳을 누르거나 사이드바가 펼쳐지면 대기 상태를 푼다(호출부가 리셋).
 * - 이미 긴급 정지가 켜진 상태(estop === true)에서 해제하는 클릭은 확인 없이 한 번에 동작한다.
 * DOM·IPC에 의존하지 않는다.
 */

/** 두 번 누르기 대기 시간(ms). */
export const ESTOP_ARM_WINDOW_MS = 2_000;

/** 대기 상태 안내 문구(화면·스크린리더 공용). */
export const ESTOP_ARMED_MESSAGE = '한 번 더 누르면 긴급 정지';

export type EstopPressAction = 'release' | 'trigger' | 'arm';

export interface EstopPressInput {
  /** 현재 긴급 정지 상태. true이면 해제 클릭이므로 즉시 release. */
  readonly estop: boolean;
  /** 대기 상태의 만료 시각(ms, epoch). 대기 중이 아니면 null. */
  readonly armedUntil: number | null;
  /** 지금 시각(ms, epoch). */
  readonly now: number;
  /** 대기 시간(기본 ESTOP_ARM_WINDOW_MS). 0 이상 유한값만 인정, 아니면 기본값. */
  readonly windowMs?: number;
}

export interface EstopPressDecision {
  /** 'release': 즉시 해제 / 'trigger': 즉시 정지 / 'arm': 대기 상태로 전환 */
  readonly action: EstopPressAction;
  /** 새 대기 만료 시각(trigger·release면 null). */
  readonly armedUntil: number | null;
  /** 대기 상태 안내 문구(arm일 때만 값, 아니면 null). */
  readonly message: string | null;
}

function windowOf(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : ESTOP_ARM_WINDOW_MS;
}

/** 대기 상태인가: 만료 시각이 있고 now가 만료 전(같은 시각은 이미 만료)이고 유한값일 때만 true. */
export function isEstopArmed(armedUntil: number | null | undefined, now: number): boolean {
  if (typeof armedUntil !== 'number' || !Number.isFinite(armedUntil) || !Number.isFinite(now)) return false;
  return now < armedUntil;
}

/** E-STOP 아이콘 클릭 한 번의 판정. 입력은 바꾸지 않는다. */
export function decideEstopPress(input: EstopPressInput): EstopPressDecision {
  const now = Number.isFinite(input.now) ? input.now : 0;
  // 정지 상태에서의 클릭은 해제 — 위험 동작이 아니므로 확인 없이 즉시.
  if (input.estop) return { action: 'release', armedUntil: null, message: null };
  // 대기 중(2초 안) 재클릭 → 즉시 정지.
  if (isEstopArmed(input.armedUntil, now)) return { action: 'trigger', armedUntil: null, message: null };
  // 첫 클릭(또는 만료 후 클릭) → 대기 상태로 전환.
  return { action: 'arm', armedUntil: now + windowOf(input.windowMs), message: ESTOP_ARMED_MESSAGE };
}

/** 대기 상태를 풀어야 하는가: 사이드바가 펼쳐졌거나 긴급 정지가 켜졌을 때. */
export function shouldResetEstopGuard(collapsed: boolean, estop: boolean): boolean {
  return !collapsed || estop;
}
