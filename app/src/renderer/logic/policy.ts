/**
 * 체이닝 정책 UI용 상수(contracts/chain-policy.schema.json 과 테스트로 동기화).
 */

export const LOCKED_GATES = ['G-02', 'G-03', 'G-05', 'G-07', 'G-13', 'G-19'] as const;

export type LockedGateId = (typeof LOCKED_GATES)[number];

export function isLockedGate(id: string): boolean {
  return (LOCKED_GATES as readonly string[]).includes(id);
}

export const GATE_LABELS: Readonly<Record<string, string>> = {
  'G-01': '보고서 전체 상태 부분완료·차단됨',
  'G-02': '예외적 모델 확인 질문 출력',
  'G-03': 'CLI 권한·도구 승인·선택 메뉴(앱은 대신 응답하지 않음)',
  'G-04': '보고서 §6 구조화 질문·계약/범위 변경 요청',
  'G-05': 'Git 상태를 바꾸는 행동 제안·요청',
  'G-06': '변경 경로가 지시서 허용 경로 밖',
  'G-07': '계약 상태·형식·해시 불일치',
  'G-08': '고위험 키워드(삭제·강제·배포·결제·비밀값 등)',
  'G-09': '패키지·도구 설치',
  'G-10': 'STATUS.md 보류·취소·대체',
  'G-11': '크기 L 또는 선행 미검수 D2 지시서',
  'G-12': '대기열·미검수 상한 초과',
  'G-13': '루프 방지 카운터 초과',
  'G-14': '완료 마커 이상·완료 후 재수정·DRAFT 30분',
  'G-15': '파일 읽기 실패·리비전 엇갈림·충돌 사본',
  'G-16': 'CLI 사용량 한도·인증 만료·요금 메시지',
  'G-17': '감지 상태 UNKNOWN·모르는 CLI 버전',
  'G-18': '사용자가 꽂은 수동 전용 핀',
  'G-19': '초고비용 모델 승격(xhigh·max·Opus/Astra)',
};

export interface GateView {
  readonly id: string;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly label: string;
}

export interface PolicySummary {
  readonly enabled: boolean;
  readonly dryRun: boolean;
  readonly a1: boolean;
  readonly a2: boolean;
  readonly gates: readonly GateView[];
}

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function ruleOn(rules: Record<string, unknown> | null, id: string): boolean {
  return rec(rules?.[id])?.['enabled'] === true;
}

/** chain:policy-get 의 policyJson 요약. 해석 불가면 null(화면은 보수적 기본값 표시). */
export function summarizePolicy(policyJson: string): PolicySummary | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(policyJson);
  } catch {
    return null;
  }
  const root = rec(parsed);
  if (!root) return null;
  const rules = rec(root['autoRules']);
  const listed = new Map<string, boolean>();
  if (Array.isArray(root['gates'])) {
    for (const g of root['gates']) {
      const gate = rec(g);
      if (gate && typeof gate['id'] === 'string') listed.set(gate['id'], gate['enabled'] === true);
    }
  }
  const gates = Object.keys(GATE_LABELS).map((id) => {
    const locked = isLockedGate(id);
    return { id, enabled: locked ? true : listed.get(id) ?? true, locked, label: GATE_LABELS[id] ?? id };
  });
  return {
    enabled: root['enabled'] !== false,
    dryRun: root['dryRun'] !== false,
    a1: ruleOn(rules, 'A-1'),
    a2: ruleOn(rules, 'A-2'),
    gates,
  };
}
