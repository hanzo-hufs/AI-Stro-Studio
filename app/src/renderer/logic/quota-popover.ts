import type { CliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, GlobalAppSettings, QuotaWindowPayload } from '../../../contracts/ipc-channels';
import type { ChatView } from './chat-stream';
import { conditionOf, CONDITION_LABEL } from './office';
import { effectivePlan, planLabel, quotaWindows, type QuotaSnapshots } from './quota';
import { cliToAi } from './wizard';

export interface UsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly contextPct: number | null;
}

export interface ProjectSessionUsage {
  readonly key: string;
  readonly title: string;
  readonly usage: UsageTotals;
}

export function resetCountdown(iso: string | null, now = Date.now()): string {
  if (!iso) return '초기화 시각 미정';
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '초기화 시각 미정';
  const minutes = Math.max(0, Math.ceil((at - now) / 60_000));
  if (minutes === 0) return '곧 초기화';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}시간 ${rest}분 후` : `${rest}분 후`;
}

function blankUsage(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, thinkingTokens: 0, contextPct: null };
}

function usageFor(view: ChatView | undefined): UsageTotals {
  if (!view) return blankUsage();
  const turnUsages = view.items.flatMap((item) => item?.kind === 'turn-end' && item.usage ? [item.usage] : []);
  if (view.usage && view.activeTurnId !== null && !turnUsages.some((u) => u === view.usage)) turnUsages.push(view.usage);
  const latest = turnUsages[turnUsages.length - 1];
  const contextUsage = view.usage?.contextUsed !== null && view.usage?.contextUsed !== undefined && view.usage.contextSize
    ? view.usage
    : latest;
  return {
    inputTokens: turnUsages.reduce((sum, u) => sum + (u.inputTokens ?? 0), 0),
    outputTokens: turnUsages.reduce((sum, u) => sum + (u.outputTokens ?? 0), 0),
    thinkingTokens: turnUsages.reduce((sum, u) => sum + (u.thinkingTokens ?? 0), 0),
    contextPct: contextUsage?.contextUsed !== null && contextUsage?.contextUsed !== undefined && contextUsage.contextSize
      ? Math.round((contextUsage.contextUsed / contextUsage.contextSize) * 100)
      : null,
  };
}

export function projectUsageForCli(
  cli: CliId,
  sessions: readonly { readonly key: string; readonly title: string; readonly role: { readonly cli: CliId } }[],
  chats: Readonly<Record<string, ChatView>>,
): { readonly sessions: readonly ProjectSessionUsage[]; readonly totals: UsageTotals } {
  const selected = sessions.filter((session) => session.role.cli === cli);
  const usage = selected.map((session) => ({ key: session.key, title: session.title, usage: usageFor(chats[session.key]) }));
  const contexts = usage.flatMap((session) => session.usage.contextPct === null ? [] : [session.usage.contextPct]);
  return {
    sessions: usage,
    totals: {
      inputTokens: usage.reduce((sum, session) => sum + session.usage.inputTokens, 0),
      outputTokens: usage.reduce((sum, session) => sum + session.usage.outputTokens, 0),
      thinkingTokens: usage.reduce((sum, session) => sum + session.usage.thinkingTokens, 0),
      contextPct: contexts.length === 0 ? null : Math.max(...contexts),
    },
  };
}

export function quotaPopoverSummary(
  cli: CliId,
  snapshot: CliQuotaPayload | undefined,
  snapshots: QuotaSnapshots | null,
  settings: Pick<GlobalAppSettings, 'planOverrides' | 'fallbackPlans' | 'quotaTiredMaxPct' | 'quotaOverheatedMaxPct'>,
  sessions: readonly { readonly key: string; readonly title: string; readonly role: { readonly cli: CliId } }[],
  chats: Readonly<Record<string, ChatView>>,
) {
  const ai = cliToAi(cli);
  const plan = effectivePlan(ai, snapshots, settings);
  const condition = conditionOf(snapshot, { tiredMaxPct: settings.quotaTiredMaxPct, overheatedMaxPct: settings.quotaOverheatedMaxPct });
  const usage = projectUsageForCli(cli, sessions, chats);
  const hasLiveWindow = snapshot?.source === 'cli-live' && balanceWindowBars(snapshot).length > 0;
  return {
    ai,
    plan: planLabel(ai, plan.planId),
    planSource: plan.source,
    condition: CONDITION_LABEL[condition],
    windows: quotaWindows(snapshot),
    usage,
    detectedAt: snapshot?.detectedAt ?? null,
    source: hasLiveWindow ? '실측' : '한도 정보 없음',
  };
}

function finitePct(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? clampQuotaPct(value) : null;
}

/**
 * 한 창의 남은 한도(%). 남은 값이 비어 있으면 사용 값에서 100을 빼 구하고, 둘 다 모르면 null.
 * 하단 밸런스와 팝오버가 같은 값을 보도록 둘 다 이 함수를 쓴다(TASK-067: 비어 있는 값을 0%로 읽으면 "남음 0%"로 잘못 보였다).
 */
export function windowRemainingPct(window: QuotaWindowPayload): number | null {
  const remaining = finitePct(window.remainingPct);
  if (remaining !== null) return remaining;
  const used = finitePct(window.usedPct);
  return used === null ? null : 100 - used;
}

/** 한 창의 사용량(%). 사용 값이 비어 있으면 남은 값에서 구하고, 둘 다 모르면 null. */
export function windowUsedPct(window: QuotaWindowPayload): number | null {
  const used = finitePct(window.usedPct);
  if (used !== null) return used;
  const remaining = finitePct(window.remainingPct);
  return remaining === null ? null : 100 - remaining;
}

/** 하단 `AI 잔여 한도` 값: 5시간·주간 창 중 더 적게 남은 값. 알 수 있는 창이 없거나 감지 불가/미로그인이면 null. */
export function balanceRemainingPct(snapshot: CliQuotaPayload | undefined): number | null {
  if (!snapshot || snapshot.source === 'unavailable' || snapshot.loggedIn === false) return null;
  const values = quotaWindows(snapshot).flatMap((window) => {
    const pct = windowRemainingPct(window);
    return pct === null ? [] : [pct];
  });
  return values.length === 0 ? null : Math.min(...values);
}

export interface BalanceWindowBar {
  readonly key: '5h' | 'weekly' | 'monthly';
  readonly label: string;
  readonly pct: number;
}

/** 하단 `AI 잔여 한도` 개별 창 막대 목록(5시간 · 주간/월간 동시 표시). 감지 불가/미로그인 상태에서는 빈 배열을 반환한다. */
export function balanceWindowBars(snapshot: CliQuotaPayload | undefined): readonly BalanceWindowBar[] {
  if (!snapshot || snapshot.source === 'unavailable' || snapshot.loggedIn === false) return [];
  return quotaWindows(snapshot).flatMap((window): BalanceWindowBar[] => {
    const pct = windowRemainingPct(window);
    if (pct === null) return [];
    const label = window.windowLabel === '5h' ? '5시간' : window.windowLabel === 'weekly' ? '주간' : '월간';
    return [{ key: window.windowLabel, label, pct: Math.round(pct) }];
  });
}

export function quotaWindowSummary(window: QuotaWindowPayload, now = Date.now()) {
  const remaining = windowRemainingPct(window);
  const used = windowUsedPct(window);
  return {
    label: window.windowLabel === '5h' ? '5시간' : window.windowLabel === 'weekly' ? '주간' : '월간',
    /** 남은 값·사용 값을 둘 다 모르면 false(0%로 그리지 않고 `미확인`으로 보인다). */
    known: remaining !== null,
    remainingPct: remaining ?? 0,
    usedPct: used ?? 0,
    stage: quotaUsageStage(used ?? 0),
    resetsIn: resetCountdown(window.resetsAt, now),
  };
}

export function clampQuotaPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function quotaUsageStage(pct: number): 'normal' | 'warn' | 'danger' {
  const value = clampQuotaPct(pct);
  if (value >= 95) return 'danger';
  if (value >= 80) return 'warn';
  return 'normal';
}

export function tokenUsageRatios(inputTokens: number, outputTokens: number, thinkingTokens: number): readonly number[] {
  const values = [inputTokens, outputTokens, thinkingTokens].map((value) => Number.isFinite(value) ? Math.max(0, value) : 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total === 0) return [0, 0, 0];
  const exact = values.map((value) => (value / total) * 100);
  const rounded = exact.map((value) => Math.floor(value));
  let remainder = 100 - rounded.reduce((sum, value) => sum + value, 0);
  const indexes = exact
    .map((value, index) => ({ index, fraction: value - (rounded[index] ?? 0) }))
    .sort((a, b) => b.fraction - a.fraction);
  for (let i = 0; remainder > 0; i = (i + 1) % indexes.length) {
    const entry = indexes[i];
    if (!entry) break;
    rounded[entry.index] = (rounded[entry.index] ?? 0) + 1;
    remainder -= 1;
  }
  return rounded;
}

export function elapsedSince(iso: string | null, now = Date.now()): string {
  if (!iso) return '감지 전';
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '감지 전';
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return '방금';
  return minutes < 60 ? `${minutes}분 전` : `${Math.floor(minutes / 60)}시간 전`;
}
