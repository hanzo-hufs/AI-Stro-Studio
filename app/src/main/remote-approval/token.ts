/**
 * TASK-118 REQ-4: 원격 결정 경로의 일회용 검증 토큰.
 *
 * 토큰은 원격 승인 서비스(`service.ts`)만 만들 수 있고(이 함수는 `index.ts`로 내보내지 않는다), 채팅 서비스가 결정을 드라이버에 넘기기 직전에
 * `consumeRemoteApprovalToken`으로 한 번만 검증한다. 토큰 자체에는 아무 정보도 없다(빈 동결 객체) — 어떤 카드·결정에 쓸 수 있는지는
 * 이 모듈 안의 WeakMap만 안다. 그래서 복사·직렬화·구조 복제·모델 출력으로는 만들 수 없다.
 */

export interface RemoteApprovalGrant {
  readonly sessionId: string;
  readonly approvalId: string;
  readonly decision: string;
}

declare const remoteApprovalTokenBrand: unique symbol;

/** 서비스가 발급한 일회용 토큰(겉으로는 빈 객체). 다른 곳에서 값을 만들 수 없다. */
export interface RemoteApprovalToken {
  readonly [remoteApprovalTokenBrand]: true;
}

const registry = new WeakMap<object, RemoteApprovalGrant>();

/** 서비스 전용: 카드 하나·결정 하나에만 통하는 토큰을 만든다. */
export function mintRemoteApprovalToken(grant: RemoteApprovalGrant): RemoteApprovalToken {
  const token = Object.freeze({}) as RemoteApprovalToken;
  registry.set(token, Object.freeze({ sessionId: grant.sessionId, approvalId: grant.approvalId, decision: grant.decision }));
  return token;
}

/**
 * 토큰을 한 번만 소비한다. 발급하지 않은 값·이미 쓴 토큰·다른 세션/카드/결정의 토큰은 모두 false이며,
 * 어긋난 시도로도 그 토큰은 소진된다(재시도·추측 방지).
 */
export function consumeRemoteApprovalToken(token: unknown, expected: RemoteApprovalGrant): boolean {
  if (typeof token !== 'object' || token === null) return false;
  const grant = registry.get(token);
  if (grant === undefined) return false;
  registry.delete(token);
  return grant.sessionId === expected.sessionId && grant.approvalId === expected.approvalId && grant.decision === expected.decision;
}
