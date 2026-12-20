/**
 * TASK-118 REQ-2: 원격 승인 카드 분류.
 *
 * 세 갈래: `unavailable`(원격으로 못 함 — 사용자의 말이 필요한 카드·긴급 중지) / `button`(일반 카드, 버튼만) / `button+code`(치명·의심 카드, 버튼 + 앱 화면의 일회용 코드).
 * 기본값은 가장 엄한 쪽이다: 이름을 아는 "일반 사유"가 아닌 모든 사유(처음 보는 사유·정책 오류·사유 없음)는 `button+code`이고,
 * 사유 목록이 배열이 아니거나 게이트 목록이 이상해도 `button+code`다. 종류(kind)를 모르면 `unavailable`이다.
 *
 * 사유는 `deriveRemoteReasons`가 만든다. 매번 묻기 모드에서는 실제 사유가 `mode-not-proactive` 하나뿐이라 내용을 알 수 없으므로,
 * 능동적 처리 모드의 분류기(`triageApproval`)를 명령 내용에 다시 돌려 위험 사유를 도출한다(읽기 전용 계산, 부작용 없음).
 */
import type { ApprovalRequestedEvent } from '../../../contracts/protocol-engine';
import { triageApproval } from '../failover/approval-triage';

export type RemoteMethod = 'unavailable' | 'button' | 'button+code';

export interface RemoteClassification {
  readonly method: RemoteMethod;
  /** 사람이 읽는 짧은 고정 문구(입력의 자유 문장을 싣지 않는다). */
  readonly why: string;
}

export interface RemoteClassificationInput {
  readonly approvalKind: string;
  readonly reasons: readonly string[] | null;
  readonly gateRules: readonly string[];
}

const REMOTE_KINDS: ReadonlySet<string> = new Set(['command', 'file-change', 'tool']);

/** 원격으로 결정할 수 없는 사유: 사용자의 말·권한 변경·알 수 없는 종류·허용 1회 없음·긴급 중지. */
const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set(['user-question', 'permission-change', 'unknown-kind', 'allow-once-unavailable', 'stopped']);

/**
 * 버튼만으로 충분한 일반 사유(정확히 일치해야 한다). 로컬에서 끝나거나 매번 묻기 모드이기 때문에 생긴 카드다.
 * `workspace-unavailable`은 일부러 뺐다: 작업 폴더를 모르면 분류기가 명령 내용을 보지 못하므로 가장 엄한 쪽(버튼+코드)이다.
 */
const NORMAL_REASONS: ReadonlySet<string> = new Set([
  'mode-not-proactive', 'head-session', 'local-only',
  'external-write', 'external-delete', 'non-lock-review',
]);

/** 공급자가 붙이는 잠금 게이트. command 종류의 G-05·G-09는 일상 명령에도 붙어 정책이 다시 계산하므로 무시한다. */
const LOCKED_GATES: ReadonlySet<string> = new Set(['G-05', 'G-06', 'G-09', 'G-10', 'G-18', 'G-19']);

const verdict = (method: RemoteMethod, why: string): RemoteClassification => ({ method, why });

export function classifyRemoteApproval(input: RemoteClassificationInput): RemoteClassification {
  try {
    if (typeof input !== 'object' || input === null) return verdict('unavailable', '입력을 알 수 없어 원격으로 결정할 수 없음');
    const { approvalKind, reasons, gateRules } = input;
    if (typeof approvalKind !== 'string' || !REMOTE_KINDS.has(approvalKind)) return verdict('unavailable', '원격으로 결정할 수 없는 카드 종류');
    const list: readonly unknown[] = Array.isArray(reasons) ? reasons : [];
    if (list.some((reason) => typeof reason === 'string' && UNAVAILABLE_REASONS.has(reason))) return verdict('unavailable', '사용자의 직접 확인이 필요한 카드');
    if (!Array.isArray(reasons) || reasons.length === 0) return verdict('button+code', '사유를 알 수 없어 가장 엄하게 처리');
    if (!Array.isArray(gateRules)) return verdict('button+code', '게이트 정보를 알 수 없어 가장 엄하게 처리');
    const gates: readonly unknown[] = gateRules;
    const lockedGate = gates.some((gate) => {
      if (typeof gate !== 'string') return true;
      if (approvalKind === 'command' && (gate === 'G-05' || gate === 'G-09')) return false;
      return LOCKED_GATES.has(gate);
    });
    if (lockedGate) return verdict('button+code', '잠금 게이트가 걸린 카드');
    if (list.every((reason) => typeof reason === 'string' && NORMAL_REASONS.has(reason))) return verdict('button', '일반 카드');
    return verdict('button+code', '치명 또는 확인되지 않은 사유가 있는 카드');
  } catch {
    return verdict('button+code', '분류 중 오류로 가장 엄하게 처리');
  }
}

export interface DeriveRemoteReasonsContext {
  readonly workspaceRoot: string | null;
  /** 이 카드가 사용자 카드가 된 실제 사유(분류 기록). 비어 있으면 알 수 없는 것이므로 도출하지 않고 빈 목록을 돌려준다. */
  readonly actualReasons: readonly string[];
  readonly cli?: string | null;
  /** 이 승인이 속한 턴에 웹 도구 결과가 들어왔는가. */
  readonly webTainted?: boolean;
}

/**
 * 실제 사유 + 명령 내용에서 도출한 사유. 내용 도출은 능동적 처리 분류기를 그대로 쓰므로 매번 묻기 모드의 `git push --force`도 걸러진다.
 * 분류기가 자동 허용으로 본 로컬 작업은 `local-only`(버튼만), 사용자 카드로 본 것은 그 사유 그대로다. 던지지 않는다.
 */
export function deriveRemoteReasons(event: ApprovalRequestedEvent, context: DeriveRemoteReasonsContext): readonly string[] {
  try {
    const actual = Array.isArray(context.actualReasons) ? context.actualReasons.filter((reason): reason is string => typeof reason === 'string') : [];
    if (actual.length === 0) return [];
    const triage = triageApproval({
      permissionMode: 'proactive',
      event,
      workspaceRoot: context.workspaceRoot,
      stopped: false,
      ...(context.cli === undefined ? {} : { cli: context.cli }),
      ...(context.webTainted === undefined ? {} : { webTainted: context.webTainted }),
    });
    const derived = triage.route === 'user'
      ? triage.reasons
      : triage.reasons.includes('critical-gate:G-08') ? ['critical-gate:G-08'] : ['local-only'];
    return [...new Set([...actual, ...derived])];
  } catch {
    return ['policy-error'];
  }
}
