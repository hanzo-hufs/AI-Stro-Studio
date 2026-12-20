/**
 * DEC-41 지시서 + 모델 통합 컨펌 카드의 추천 판단(순수 함수).
 * - 1순위 AI 적성(지시서 담당 AI) → 2순위 잔여 한도(고열·방전이면 예비 AI로 우회).
 * - Codex `Astra`와 C-01 초고비용(Fable · xhigh 이상)은 자동 추천에서 빼고, Codex 기본 상한은 `GPT-6.2 Sol`.
 * - 실제 배정(`task:dispatch-confirm`)은 사용자가 [컨펌 및 자동 배정 실행 →]을 눌렀을 때만 보낸다.
 */

import { SUPPORTED_EFFORTS, type CliId, type ModelSelection } from '../../../contracts/cli-adapter';
import type { TaskSize } from '../../../contracts/hub-events';
import type { BotConditionTier, PersonalPlansConfig, QueueItem, QuotaWindowPayload } from '../../../contracts/ipc-channels';
import { CONDITION_LABEL } from './office';
import { quotaWindows, type QuotaSnapshots } from './quota';
import { PLAN_CATALOG, cliToAi, isHighCostSelection, planIdOf } from './wizard';

export function isAutoRecommendBlocked(cli: CliId, model: string, effort: string): boolean {
  return /astra/i.test(model) || isHighCostSelection(cli, model, effort);
}

/**
 * 실행 전에 사용자의 G-19 동의 체크가 필요한 조합(배정 컨펌 · 세션 시작 공통).
 * Astra는 추론 수준과 무관하게 항상 포함 — 전역 "초고비용 자동 추천 허용"으로 추천되어도 동의는 따로 받는다.
 */
export function needsHighCostConsent(cli: CliId, model: string, effort: string): boolean {
  return isAutoRecommendBlocked(cli, model, effort);
}

export function parseRecommended(text: string | null): { readonly model: string | null; readonly effort: string | null } {
  if (!text) return { model: null, effort: null };
  const [m, e] = text.split('+').map((s) => s.trim());
  return { model: m ? m : null, effort: e ? e : null };
}

export function recommendDispatchModel(cli: CliId, models: readonly string[], recommended: string | null, allowHighCost: boolean): string | null {
  const ok = (m: string) => allowHighCost || !isAutoRecommendBlocked(cli, m, 'low');
  const want = parseRecommended(recommended).model?.toLowerCase();
  if (want) {
    const hit = models.find((m) => m.toLowerCase().startsWith(want) && ok(m));
    if (hit) return hit;
  }
  if (cli === 'codex') {
    const sol = models.find((m) => m.toLowerCase().startsWith('gpt-6.2 sol') && ok(m));
    if (sol) return sol;
  }
  return models.find(ok) ?? null;
}

export function recommendDispatchEffort(cli: CliId, recommended: string | null, allowHighCost: boolean): string {
  const efforts = SUPPORTED_EFFORTS[cli];
  const e = parseRecommended(recommended).effort;
  if (e && efforts.includes(e)) {
    const blockedFrom = efforts.indexOf('xhigh');
    if (!allowHighCost && blockedFrom >= 0 && efforts.indexOf(e) >= blockedFrom) return 'high';
    return e;
  }
  return 'medium';
}

export interface DispatchRole {
  readonly key: string;
  readonly rank: 'Head' | 'Body';
  readonly cli: CliId;
  readonly dept: string;
  readonly actingCli?: CliId;
  readonly actingModel?: ModelSelection | null;
}

export function effectiveDispatchCli(role: DispatchRole): CliId {
  return role.actingCli ?? role.cli;
}

/** 대기열 AI에 맞는 담당 역할: 같은 AI의 첫 Body, 없으면 같은 AI의 아무 역할. */
export function roleForTask<R extends DispatchRole>(roles: readonly R[], ai: QueueItem['ai']): R | null {
  const same = roles.filter((r) => cliToAi(r.cli) === ai);
  return same.find((r) => r.rank === 'Body')
    ?? roles.find((r) => r.rank === 'Body' && cliToAi(effectiveDispatchCli(r)) === ai)
    ?? same[0] ?? null;
}

const AI_NAME = (cli: CliId) => PLAN_CATALOG[cliToAi(cli)].label;

/** DEC-48: 작업 크기별 보수적 한도 소모 추정치(%). */
export const TASK_ESTIMATED_QUOTA_PCT: Readonly<Record<TaskSize, number>> = { S: 5, M: 15, L: 30 };

export type FeasibilityStatus = 'safe' | 'tight' | 'risk' | 'unknown';

export interface CompletionFeasibility {
  readonly status: FeasibilityStatus;
  /** 판정을 결정한 창의 잔여 %(5시간 우선, 주간은 예상보다 적을 때만 — TASK-081). 정보가 없으면 null. */
  readonly remainingPct: number | null;
  readonly estimatedPct: number;
  readonly windowLabel: QuotaWindowPayload['windowLabel'] | null;
  readonly resetsAt: string | null;
}

/** 지금 남은 한도로 이 크기의 작업을 끝낼 수 있는지(0토큰, 감지값만 사용). */
export function assessCompletionFeasibility(cli: CliId, size: TaskSize, quota: QuotaSnapshots | null): CompletionFeasibility {
  const estimatedPct = TASK_ESTIMATED_QUOTA_PCT[size];
  const p = quota?.[cli];
  // 로그아웃한 CLI는 캐시된 잔여가 있어도 실행할 수 없으므로 판단에서 뺀다.
  const usable = p && p.installed && p.loggedIn !== false && p.source !== 'unavailable' ? quotaWindows(p).filter((w) => Number.isFinite(w.remainingPct)) : [];
  if (usable.length === 0) return { status: 'unknown', remainingPct: null, estimatedPct, windowLabel: null, resetsAt: null };
  const judge = (w: QuotaWindowPayload): CompletionFeasibility => ({
    status: w.remainingPct < estimatedPct ? 'risk' : w.remainingPct < estimatedPct * 1.5 ? 'tight' : 'safe',
    remainingPct: w.remainingPct, estimatedPct, windowLabel: w.windowLabel, resetsAt: w.resetsAt,
  });
  // 주간·월간 같은 긴 창 중 잔여가 가장 적은 것.
  const longest = usable.filter((w) => w.windowLabel !== '5h').reduce<QuotaWindowPayload | null>((min, w) => (min === null || w.remainingPct < min.remainingPct ? w : min), null);
  const fiveHour = usable.find((w) => w.windowLabel === '5h');
  // 5시간 정보가 없을 때만 남은 창으로 전체 판정한다.
  if (fiveHour === undefined) return judge(longest as QuotaWindowPayload);
  // 5시간 창이 기준이다. 긴 창은 예상 소모량보다 적게 남았을 때만(= 도중에 막힐 때만) risk로 반영한다. 빠듯(tight) 판정에는 쓰지 않는다.
  if (longest !== null && longest.remainingPct < estimatedPct && judge(fiveHour).status !== 'risk') return judge(longest);
  return judge(fiveHour);
}

/** 복구 시각 표시: 5시간 창은 시:분, 긴 창은 월/일 시:분(로컬 시간). */
export function formatResetTime(resetsAt: string | null, windowLabel: QuotaWindowPayload['windowLabel'] | null): string {
  if (resetsAt === null) return '';
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return '';
  const clock = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  return windowLabel === '5h' ? clock : `${d.getMonth() + 1}/${d.getDate()} ${clock}`;
}

export interface FeasibleAlternative {
  readonly roleKey: string;
  readonly cli: CliId;
  readonly remainingPct: number;
  readonly reason: string;
}

/** 대상 AI가 `risk`이면, 같은 크기를 `safe`로 끝낼 수 있는 다른 활성 AI의 Body를 잔여 한도가 많은 순으로 고른다. */
export function recommendFeasibleAlternative(
  role: DispatchRole,
  size: TaskSize,
  roles: readonly DispatchRole[],
  quota: QuotaSnapshots | null,
  plans: PersonalPlansConfig,
): FeasibleAlternative | null {
  const current = assessCompletionFeasibility(effectiveDispatchCli(role), size, quota);
  if (current.status !== 'risk' || current.remainingPct === null) return null;
  const spares = roles
    .filter((r) => r.rank === 'Body' && effectiveDispatchCli(r) !== effectiveDispatchCli(role) && planIdOf(cliToAi(effectiveDispatchCli(r)), plans) !== 'disabled')
    .map((r) => ({ role: r, fit: assessCompletionFeasibility(effectiveDispatchCli(r), size, quota) }))
    .filter((c) => c.fit.status === 'safe')
    .sort((a, b) => (b.fit.remainingPct ?? 0) - (a.fit.remainingPct ?? 0));
  const best = spares[0];
  if (!best || best.fit.remainingPct === null) return null;
  const reset = formatResetTime(current.resetsAt, current.windowLabel);
  const windowName = current.windowLabel === '5h' ? '5시간' : current.windowLabel === 'weekly' ? '주간' : current.windowLabel === 'monthly' ? '월간' : '';
  return {
    roleKey: best.role.key,
    cli: effectiveDispatchCli(best.role),
    remainingPct: best.fit.remainingPct,
    reason: `완주 위험 (잔여 ${Math.floor(current.remainingPct)}% < 예상 ${size} ${current.estimatedPct}%${windowName ? ` · ${windowName} 창${reset ? ` ${reset} 복구` : ''}` : ''}) → ${AI_NAME(effectiveDispatchCli(best.role))}(${Math.floor(best.fit.remainingPct)}%) 우회 추천`,
  };
}

/** 담당 AI가 고열·방전이면 다른 CLI의 쌩쌩(우선)·피곤 Body로 우회한다. */
export function routeAroundCondition(target: DispatchRole, roles: readonly DispatchRole[], conditions: Readonly<Record<CliId, BotConditionTier>>): { readonly roleKey: string; readonly reason: string | null } {
  const tier = conditions[effectiveDispatchCli(target)];
  if (tier !== 'overheated' && tier !== 'exhausted') return { roleKey: target.key, reason: null };
  const spares = roles.filter((r) => r.rank === 'Body' && effectiveDispatchCli(r) !== effectiveDispatchCli(target) && (conditions[effectiveDispatchCli(r)] === 'fresh' || conditions[effectiveDispatchCli(r)] === 'tired'));
  const spare = spares.find((r) => conditions[effectiveDispatchCli(r)] === 'fresh') ?? spares[0];
  if (!spare) return { roleKey: target.key, reason: `${AI_NAME(effectiveDispatchCli(target))} ${CONDITION_LABEL[tier]} — 대체할 예비 AI가 없어 그대로 배정` };
  return { roleKey: spare.key, reason: `${AI_NAME(effectiveDispatchCli(target))} ${CONDITION_LABEL[tier]} → 예비 AI ${AI_NAME(effectiveDispatchCli(spare))}(${spare.dept})로 우회 배정` };
}
