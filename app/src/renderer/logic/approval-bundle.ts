/**
 * TASK-175(DEC-142 · Q-51:1 · Q-52:1 · Q-53:1): 승인 묶음 카드 순수 로직.
 * - 같은 세션·같은 턴(turnId) 안에서 연달아 뜬 일반 승인 2건 이상을 묶음 카드 1장으로 묶는다.
 * - 치명 4분류·잠금 게이트(G-05/06/08/09/10/18/19)·질문(question)·권한(permissions)·웹 오염 카드는 절대 묶지 않는다.
 * - 묶음 요약은 실제 명령/제목/종류에서 한국어 한 줄로 자동 생성한다.
 * - 묶음 일괄 결정은 누른 시점에 카드에 보이는 항목(스냅샷)의 approvalId만 정확히 전달한다.
 */

import type { ApprovalDecision, ApprovalRequestedEvent, ProtocolGateId } from '../../../contracts/protocol-engine';

/** 잠금·치명 게이트 — 1개라도 걸린 승인은 절대 묶지 않는다(DEC-142 `LOCKED_GATES`). */
export const LOCKED_BUNDLE_GATES: readonly ProtocolGateId[] = ['G-05', 'G-06', 'G-08', 'G-09', 'G-10', 'G-18', 'G-19'];

/** 웹 오염·치명 4분류 표시 — 제목/본문에 있으면 절대 묶지 않는다. */
export const CRITICAL_BUNDLE_MARKERS: readonly string[] = [
  'web-content-tainted',
  'network-upload',
  'destructive-or-deploy',
  'dangerous-delete-target',
  'critical-system-setting',
  'secret-file',
];

const BUNDLEABLE_KINDS: ReadonlySet<ApprovalRequestedEvent['kind']> = new Set(['command', 'file-change', 'tool']);

/** 이 승인을 묶음 카드에 넣어도 되는가(일반 승인 command·file-change·tool만 true). */
export function isBundleableApproval(approval: ApprovalRequestedEvent): boolean {
  if (approval.kind === 'question' || approval.kind === 'permissions') return false;
  if (!BUNDLEABLE_KINDS.has(approval.kind)) return false;
  if (!approval.allowed.includes('allow-once')) return false;
  if (approval.gateRules.some((gate) => LOCKED_BUNDLE_GATES.includes(gate))) return false;
  const text = `${approval.title}\n${approval.detail}`.toLowerCase();
  if (CRITICAL_BUNDLE_MARKERS.some((marker) => text.includes(marker))) return false;
  return true;
}

type CommandCategory = 'test' | 'read' | 'unknown';

const TEST_COMMAND_PATTERN = /(?:^|[^a-z0-9])(?:vitest|tsc|pytest|jest)(?![a-z0-9])|npm\s+test\b/i;
const READ_COMMAND_PATTERN = /\bgit\s+(?:--no-optional-locks\s+)?(?:status|diff|log)\b|\bls(?:\s|$)|\bget-childitem\b|\bget-content\b|\bselect-string\b/i;

/** 명령 원문 분류 — 테스트·검증 / 로컬 읽기 조회 / 알 수 없음. */
export function classifyApprovalCommand(text: string): CommandCategory {
  if (TEST_COMMAND_PATTERN.test(text)) return 'test';
  if (READ_COMMAND_PATTERN.test(text)) return 'read';
  return 'unknown';
}

function commandText(item: ApprovalRequestedEvent): string {
  return item.detail.trim() !== '' ? `${item.title}\n${item.detail}` : item.title;
}

/**
 * 승인 묶음의 한국어 1줄 요약(DEC-142 · Q-53:1).
 * - 전부 file-change → "파일 편집 N건"
 * - 전부 command: 테스트·검증 → "테스트·검증 명령 N건" / 로컬 조회 → "로컬 조회 명령 N건" / 전부 모르는 명령 → "알 수 없는 명령 N건"
 * - 그 외 혼합 → "일반 승인 N건 (명령 X · 파일 Y)"
 */
export function summarizeApprovalBundle(items: readonly ApprovalRequestedEvent[]): string {
  const n = items.length;
  if (n === 0) return '일반 승인 0건';
  const files = items.filter((item) => item.kind === 'file-change').length;
  if (files === n) return `파일 편집 ${n}건`;
  const commands = items.filter((item) => item.kind === 'command');
  if (commands.length === n) {
    const categories = commands.map((item) => classifyApprovalCommand(commandText(item)));
    if (categories.every((category) => category === 'test')) return `테스트·검증 명령 ${n}건`;
    if (categories.every((category) => category === 'read')) return `로컬 조회 명령 ${n}건`;
    if (categories.every((category) => category === 'unknown')) return `알 수 없는 명령 ${n}건`;
  }
  const otherCommands = items.length - files;
  return `일반 승인 ${n}건 (명령 ${otherCommands} · 파일 ${files})`;
}

export interface ApprovalBundleUnit {
  readonly kind: 'bundle';
  readonly key: string;
  readonly turnId: string;
  readonly items: readonly ApprovalRequestedEvent[];
  readonly summary: string;
}

export interface ApprovalSingleUnit {
  readonly kind: 'single';
  readonly approval: ApprovalRequestedEvent;
}

export type ApprovalDisplayUnit = ApprovalSingleUnit | ApprovalBundleUnit;

/**
 * 열린 승인 목록을 화면 단위(single/bundle)로 묶는다.
 * 같은 turnId의 묶기 가능 승인이 2건 이상일 때만 첫 항목 위치에 bundle 1개를 내고,
 * 그 외(1건·묶기 불가)는 single로 원래 순서를 유지한다.
 */
export function groupOpenApprovals(approvals: readonly ApprovalRequestedEvent[]): readonly ApprovalDisplayUnit[] {
  const bundleableByTurn = new Map<string, ApprovalRequestedEvent[]>();
  for (const approval of approvals) {
    if (!isBundleableApproval(approval)) continue;
    const list = bundleableByTurn.get(approval.turnId) ?? [];
    if (!list.some((existing) => existing.approvalId === approval.approvalId)) list.push(approval);
    bundleableByTurn.set(approval.turnId, list);
  }

  const emittedTurns = new Set<string>();
  const units: ApprovalDisplayUnit[] = [];
  for (const approval of approvals) {
    if (isBundleableApproval(approval)) {
      const list = bundleableByTurn.get(approval.turnId) ?? [];
      if (list.length >= 2) {
        if (emittedTurns.has(approval.turnId)) continue;
        emittedTurns.add(approval.turnId);
        units.push({
          kind: 'bundle',
          key: `bundle:${approval.turnId}`,
          turnId: approval.turnId,
          items: list,
          summary: summarizeApprovalBundle(list),
        });
        continue;
      }
    }
    units.push({ kind: 'single', approval });
  }
  return units;
}

/** 클릭 시점의 묶음 스냅샷 — 카드에 보이는 항목들의 approvalId만(중복 제거, 순서 유지). */
export function bundleApprovalIds(items: readonly Pick<ApprovalRequestedEvent, 'approvalId'>[]): readonly string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of items) {
    if (seen.has(item.approvalId)) continue;
    seen.add(item.approvalId);
    ids.push(item.approvalId);
  }
  return ids;
}

/**
 * `[이 N건 모두 허용]` / `[모두 거절]` 처리: 넘겨받은 카드(스냅샷)의 항목 ID에만 결정을 보낸다.
 * 이후 새로 들어온 승인은 이 호출에 포함되지 않는다. 호출한 ID 목록을 돌려준다.
 */
export function applyBundleDecision(
  bundle: Pick<ApprovalBundleUnit, 'items'>,
  decision: Extract<ApprovalDecision, 'allow-once' | 'deny'>,
  decide: (approvalId: string, decision: ApprovalDecision) => void,
): readonly string[] {
  const ids = bundleApprovalIds(bundle.items);
  for (const id of ids) decide(id, decision);
  return ids;
}
