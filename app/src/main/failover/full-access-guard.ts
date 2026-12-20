/**
 * TASK-319 REQ-1 (DEC-478) · TASK-340 (DEC-497): `full-access`(전체 권한) 5번째 권한 모드의 안전 가드.
 *
 * 불변 규칙
 * - 자리비움 중에도 프로젝트의 `full-access`는 그대로 유지한다(`DEC-497`). 강등하지 않는다.
 * - `full-access`는 전역 기본값이 될 수 없다(프로젝트·세션 단위로만 켠다).
 * - E-STOP과 사용자 클릭 경계(권한 변경·사용자 질문 등)는 어떤 경우에도 자동 허용하지 않는다.
 */
import type { ApprovalOrigin, ChatPermissionMode } from '../../../contracts/protocol-engine';

/** 전역 기본값으로 허용되는 4종. 손상된 저장값을 걸러내는 허용 목록이다. */
const GLOBAL_DEFAULT_MODES: ReadonlySet<string> = new Set(['ask', 'accept-edits', 'proactive', 'plan']);
const SAFE_GLOBAL_FALLBACK = 'proactive' as const;

export interface EffectivePermissionMode {
  readonly effective: ChatPermissionMode;
  /** DEC-497 이후 항상 false. 호출부 호환을 위해 필드는 유지한다. */
  readonly awayGuarded: boolean;
}

/** 요청한 모드를 실제 적용 모드로 정한다. 자리비움은 `full-access`를 바꾸지 않는다(`DEC-497`). */
export function resolveEffectivePermissionMode(requested: ChatPermissionMode, _awayActive: boolean): EffectivePermissionMode {
  return { effective: requested, awayGuarded: false };
}

/** 전역 기본 권한 모드를 안전하게 만든다. `full-access`·누락·알 수 없는 값은 `proactive`(앱 기본값)로 되돌린다. */
export function sanitizeDefaultGlobalPermissionMode(mode: ChatPermissionMode | undefined): Exclude<ChatPermissionMode, 'full-access'> {
  return typeof mode === 'string' && GLOBAL_DEFAULT_MODES.has(mode) ? (mode as Exclude<ChatPermissionMode, 'full-access'>) : SAFE_GLOBAL_FALLBACK;
}

export interface FullAccessApprovalInput {
  readonly estopActive: boolean;
  readonly awayActive: boolean;
  /** 사용자가 직접 눌러야 하는 경계(권한 변경·사용자 질문·허용 1회 불가 등). */
  readonly isUserClickBoundary: boolean;
}

export interface FullAccessApprovalDecision {
  readonly allow: boolean;
  /** 허용일 때만 `'full-access'`, 아니면 null. */
  readonly origin: ApprovalOrigin | null;
  readonly reason: string;
}

/** `full-access` 모드에서 승인 요청 한 건을 자동 허용해도 되는지 정한다. */
export function decideFullAccessApproval(input: FullAccessApprovalInput): FullAccessApprovalDecision {
  if (input.estopActive === true) return { allow: false, origin: null, reason: 'full-access-estop' };
  if (input.isUserClickBoundary === true) return { allow: false, origin: null, reason: 'full-access-user-click-boundary' };
  // DEC-497: 자리비움(`awayActive`)은 자동 허용을 막지 않는다.
  return { allow: true, origin: 'full-access', reason: 'full-access-auto-allow' };
}
