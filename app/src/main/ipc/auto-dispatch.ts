/**
 * DEC-52 무마찰 AutoDispatch 판정(순수 함수).
 * 비크리티컬 지시서만 자동 배정한다. 하나라도 걸리면 수동 컨펌 카드로 남긴다.
 * - 끔(autoDispatch === false) · E-STOP · 크기 L · D2 · 사전 점검(발행됨 상태·계약 유효) 미통과
 * - 담당 Body 역할 없음 · 권장 모델이 G-19 초고비용 · 담당 AI 완주 불가(방전이고 동급 대행도 없음)
 * 실행(슬롯 열기 → 모델 적용 → `TASK-XXX 진행해`)은 기존 dispatch-confirm이 맡는다.
 */

import type { CliId, ModelSelection } from '../../../contracts/cli-adapter';
import type { AiId, HubEvent } from '../../../contracts/hub-events';
import type { ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { normalizeSelection } from './model-ids';
import { matchEquivalentModel } from '../failover/model-tier-matcher';
import { shouldAutoAllowHighCostDispatch, type HighCostDispatchPolicy } from '../failover/custom-permission';

export type TaskIssuedEvent = Extract<HubEvent, { readonly type: 'task.issued' }>;

/**
 * TASK-097: 지시서의 `담당 부서`를 못 찾아 같은 AI의 첫 Body로 폴백했을 때 남기는 감사 줄의 `action`.
 * 재시작 점검(restart/collect.ts)은 `auto-dispatch`·`auto-dispatch-skip` 줄의 `reasons`를 정확히 비교하므로
 * 폴백 사실은 `reasons`에 섞지 않고 이 이름의 별도 줄로 남긴다(점검은 이 action을 읽지 않는다).
 */
export const AUTO_DISPATCH_DEPT_FALLBACK_ACTION = 'auto-dispatch-dept-fallback';

/** 허브 워처를 연 직후 초기 스캔으로 재생되는 이벤트를 자동 배정·Head 대기열에서 거르는 시간(보안 리뷰 M-1). */
export const INITIAL_SCAN_MS = 10_000;

export function isInitialScanReplay(openedAt: number, now: number, windowMs: number = INITIAL_SCAN_MS): boolean {
  return now - openedAt <= windowMs;
}

export const AI_TO_CLI: Readonly<Record<AiId, CliId>> = { claude: 'claude', codex: 'codex', gemini: 'agy', copilot: 'copilot', deepseek: 'deepseek', grok: 'grok' };

export interface AutoDispatchInput extends HighCostDispatchPolicy {
  readonly event: TaskIssuedEvent;
  readonly autoDispatch: boolean | undefined;
  readonly stopped: boolean;
  readonly preflightEligible: boolean;
  readonly roles: readonly ProjectRoleSpec[];
  readonly isHighCost: (cli: CliId, selection: ModelSelection) => boolean;
  /** 담당 AI가 이 작업을 끝까지 수행할 수 있는지(방전이 아니거나 동급 대행 후보가 있음). */
  readonly canComplete: (cli: CliId) => boolean;
  /** 대상 Body 슬롯이 지금 인플레이스 대행 중인지(원래 AI 모델을 대행 드라이버에 적용하지 않도록 자동 배정 제외). */
  readonly isActing?: (roleKey: string) => boolean;
  readonly actingCli?: (roleKey: string) => CliId | null;
  readonly actingSelection?: (roleKey: string) => ModelSelection | null;
  readonly assignmentMode?: 'user-pinned';
}

export interface AutoDispatchPlan {
  readonly roleKey: string;
  readonly cli: CliId;
  readonly selection: ModelSelection;
}

export interface AutoDispatchDecision {
  readonly plan: AutoDispatchPlan | null;
  /** 배정을 거절하는 사유. 비어 있어야 배정된다. */
  readonly reasons: readonly string[];
  /**
   * TASK-097: 거절 사유가 아닌 참고 표기. 지시서의 `담당 부서`를 못 찾아 같은 AI의 첫 Body로 폴백했을 때만 `['dept-not-found']`가 있다.
   * 해당 없으면 이 키 자체가 없다(기존 판정 결과와 모양이 같다).
   */
  readonly notes?: readonly string[];
}

/** 부서 이름 비교용: 유니코드 NFC · 앞뒤 공백 제거 · 연속 공백 1칸 · 대소문자 무시. 부분 일치·유사어·번역 매칭은 하지 않는다. */
export function normalizeDepartment(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * TASK-097: 담당 AI(cli)의 Body 중 배정할 역할의 순번. `dept`가 있고 같은 CLI의 Body 중 이름이 일치하면 그 첫 역할,
 * 아니면 같은 CLI의 첫 Body(= 기존 규칙). 지정했는데 못 찾아 폴백했으면 `fallback: true`. Body가 없으면 `index: -1`.
 */
export function selectBodyIndex(roles: readonly ProjectRoleSpec[], cli: CliId, dept: string | undefined): { readonly index: number; readonly fallback: boolean } {
  const wanted = dept === undefined ? '' : normalizeDepartment(dept);
  if (wanted !== '') {
    const matched = roles.findIndex((role) => role.rank === 'Body' && role.cli === cli && normalizeDepartment(role.dept) === wanted);
    if (matched >= 0) return { index: matched, fallback: false };
  }
  const first = roles.findIndex((role) => role.rank === 'Body' && role.cli === cli);
  return { index: first, fallback: wanted !== '' && first >= 0 }; // 폴백할 Body가 없으면 폴백이 아니다(no-body-role)
}

/** 활동 기록·알림에 쓸 이 지시서의 부서 이름(배정 규칙과 같은 선택). 담당 Body가 없으면 null. */
export function taskDepartmentFor(roles: readonly ProjectRoleSpec[], cli: CliId, dept: string | undefined): string | null {
  const { index } = selectBodyIndex(roles, cli, dept);
  return index < 0 ? null : roles[index]?.dept ?? null;
}

/** "Claude Sonnet 5.6 + high" · "GPT-6.2 Sol + medium" · "gemini-4-neon" 같은 권장 문자열을 CLI 선택값으로. 해석 불가면 null. */
export function parseRecommendedModel(cli: CliId, recommended: string | null): ModelSelection | null {
  if (recommended === null) return null;
  const text = recommended.replace(/[`*]/g, '').trim();
  if (text === '' || text.length > 120) return null;
  const plus = text.lastIndexOf('+');
  const modelPart = (plus < 0 ? text : text.slice(0, plus)).trim().replace(/^claude\s+(?=(?:opus|sonnet|haiku|fable)\b)/i, '');
  const effortPart = plus < 0 ? null : text.slice(plus + 1).trim().split(/\s+/)[0] ?? null;
  try {
    return normalizeSelection(cli, { model: modelPart, effort: effortPart === '' ? null : effortPart });
  } catch {
    return null;
  }
}

export function planAutoDispatch(input: AutoDispatchInput): AutoDispatchDecision {
  const reasons: string[] = [];
  const { event } = input;
  if (input.autoDispatch === false) reasons.push('auto-dispatch-off');
  if (input.stopped) reasons.push('estop');
  if (event.size === 'L') reasons.push('size-L');
  if (event.dep !== 'D0' && event.dep !== 'D1') reasons.push(`dep-${event.dep}`);
  if (!input.preflightEligible) reasons.push('preflight');

  const cli = AI_TO_CLI[event.ai];
  // TASK-097: 지시서 `담당 부서`가 일치하는 Body를 우선 고르고, 못 찾으면 거절이 아니라 같은 CLI의 첫 Body로 폴백한다(notes로만 알린다).
  const { index, fallback: deptNotFound } = selectBodyIndex(input.roles, cli, event.dept);
  const notes: Pick<AutoDispatchDecision, 'notes'> = deptNotFound ? { notes: ['dept-not-found'] } : {};
  const role = index < 0 ? undefined : input.roles[index];
  if (role === undefined) {
    reasons.push('no-body-role');
    return { plan: null, reasons, ...notes };
  }

  const roleKey = `role-${index}`;
  const actingCli = input.actingCli?.(roleKey) ?? null;
  const effectiveCli = actingCli ?? cli;
  const pinned = input.assignmentMode === 'user-pinned';
  if (pinned && deptNotFound) reasons.push('pinned-dept-not-found');
  let selection: ModelSelection | null = null;
  try {
    selection = actingCli !== null
      ? normalizeSelection(effectiveCli, input.actingSelection?.(roleKey) ?? matchEquivalentModel({
        originalCli: cli, originalSelection: null, targetCli: effectiveCli,
      }).selection)
      : parseRecommendedModel(cli, event.recommendedModel) ?? normalizeSelection(cli, { model: role.model, effort: role.effort });
  } catch {
    selection = null;
  }
  if (selection === null) reasons.push('model-unresolved');
  else if (input.isHighCost(effectiveCli, selection)) {
    if (!shouldAutoAllowHighCostDispatch(input)) reasons.push('high-cost');
  } else if ((input.permissionMode === 'custom' || input.customProfile !== undefined)
    && input.customProfile?.grants['ai-auto-dispatch'] !== true) {
    reasons.push('auto-dispatch-off');
  }
  if (!pinned && !input.canComplete(effectiveCli)) reasons.push('cannot-complete');
  if (actingCli === null && input.isActing?.(roleKey) === true) reasons.push('role-acting');

  if (reasons.length > 0 || selection === null) return { plan: null, reasons, ...notes };
  return { plan: { roleKey, cli: effectiveCli, selection }, reasons: [], ...notes };
}
