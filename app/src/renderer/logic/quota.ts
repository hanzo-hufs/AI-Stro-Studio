/**
 * AI 요금제·실시간 한도 자동 감지 결과(DEC-44 · DEC-47, C-02 `quota:probe` · `quota:state`)를 화면 상태로 바꾸는 순수 함수.
 * 계정 정보(이메일·계정 ID)는 계약상 렌더러로 오지 않는다. 여기서는 요금제 id와 남은 %만 다룬다.
 */

import type { SubscriptionCliId } from '../../../contracts/cli-adapter';
import type { CliQuotaPayload, DeepSeekQuotaPayload, GlobalAppSettings, GrokQuotaPayload, PersonalPlansConfig, QuotaWindowPayload } from '../../../contracts/ipc-channels';
import { AI_KEYS, PLAN_CATALOG, aiToCli, cliToAi, planIdOf, type AiKey } from './wizard';

export type QuotaTone = 'muted' | 'warn' | 'err' | 'run' | 'done' | 'accent';

export type PlanOverrides = NonNullable<GlobalAppSettings['planOverrides']>;

/**
 * 구독형 4종 스냅샷 + 딥시크(TASK-139, 종량제). 와이어에서는 `snapshots`(4종)와 별도 필드 `deepseek?`로 오지만(C-02 2.10.0·2.11.0),
 * 화면 안에서는 한 객체로 합쳐 `snapshots[cli]`로 읽는다(`mergeQuotaSnapshots`). 딥시크는 아직 조회 전이면 없다.
 */
export type QuotaSnapshots = Readonly<Record<SubscriptionCliId, CliQuotaPayload>> & {
  readonly deepseek?: CliQuotaPayload | DeepSeekQuotaPayload;
  /** TASK-156(C-02 2.15.0): 6번째 AI Grok. 와이어에서는 별도 선택 필드 `grok?`로 온다. Grok은 5시간·주간 창을 가진다(`grok usage --json`). 조회 전이면 없다. */
  readonly grok?: CliQuotaPayload | GrokQuotaPayload;
};

/** `quota:probe` 응답·`quota:state` 이벤트 → 화면용 한 객체. */
export function mergeQuotaSnapshots(snapshots: Readonly<Record<SubscriptionCliId, CliQuotaPayload>>, deepseek?: DeepSeekQuotaPayload, grok?: GrokQuotaPayload): QuotaSnapshots {
  if (deepseek === undefined && grok === undefined) return snapshots;
  return { ...snapshots, ...(deepseek === undefined ? {} : { deepseek }), ...(grok === undefined ? {} : { grok }) };
}

/** TASK-145(DEC-219): 딥시크 `$30` 단위 충전 기준 금액(메인 `quota/deepseek-quota.ts`의 `DEEPSEEK_TOPUP_USD`와 같은 값). */
export const DEEPSEEK_TOPUP_USD = 30;

/** 딥시크 스냅샷의 `rawPlanLabel`에서 `$금액`(예: `잔액 약 $15.00 (50%)`)을 읽는다. 딥시크가 아니거나 금액이 없으면(Deploy.com·키 없음·확인 불가·감지 전) null. */
export function deepseekBalanceUsd(p: CliQuotaPayload | undefined | null): number | null {
  if (!p || p.cli !== 'deepseek' || p.loggedIn === false || p.source === 'unavailable') return null;
  const match = /\$\s*(\d+(?:\.\d+)?)/.exec(p.rawPlanLabel ?? '');
  if (match === null) return null;
  const usd = Number(match[1]);
  return Number.isFinite(usd) ? usd : null;
}

/** `$30` 충전 대비 잔여 비율(0~100 정수 %). 금액을 모르면 null. */
export function deepseekBudgetPct(p: CliQuotaPayload | undefined | null, topupUsd: number = DEEPSEEK_TOPUP_USD): number | null {
  const usd = deepseekBalanceUsd(p);
  if (usd === null || !(topupUsd > 0)) return null;
  return Math.min(100, Math.max(0, Math.round((usd / topupUsd) * 100)));
}

/** 딥시크 한 줄: "종량제 · $15.00 (50% / $30)" · "종량제 · API 키 없음" · "종량제 · 잔액 확인 불가" · "종량제 · Deploy.com 연결됨". 키 값은 어디에도 없다. */
export function deepseekLine(p: CliQuotaPayload | undefined): string {
  if (!p) return '종량제 · 감지 전';
  if (p.loggedIn === false) return '종량제 · API 키 없음';
  if (p.source === 'unavailable') return '종량제 · 잔액 확인 불가';
  const usd = deepseekBalanceUsd(p);
  const pct = deepseekBudgetPct(p);
  if (usd !== null && pct !== null) return `종량제 · $${usd.toFixed(2)} (${pct}% / $${DEEPSEEK_TOPUP_USD})`;
  return '종량제 · ' + (p.rawPlanLabel ?? '잔액 확인 불가');
}

export function quotaStatus(p: CliQuotaPayload | undefined): { readonly label: string; readonly tone: QuotaTone } {
  if (!p) return { label: '감지 전', tone: 'muted' };
  if (!p.installed) return { label: '미설치', tone: 'muted' };
  if (p.loggedIn === false) return { label: p.cli === 'deepseek' ? '키 없음' : '로그인 필요', tone: 'warn' };
  // 딥시크: 키가 있으면(로그인 상태가 false가 아니면) "키 감지됨". 네트워크 오류로 잔액만 못 읽으면 경고 톤.
  if (p.cli === 'deepseek') return p.source === 'unavailable' ? { label: '키 감지됨 · 잔액 확인 불가', tone: 'warn' } : { label: '키 감지됨', tone: 'done' };
  if (p.source === 'unavailable') return { label: '감지 불가', tone: 'err' };
  if (p.source === 'cli-plan-only') return { label: '요금제만 감지', tone: 'run' };
  return { label: '실시간 감지', tone: 'done' };
}

/** 감지한 요금제 id가 카탈로그에 있을 때만 그 id. */
export function planIdFor(ai: AiKey, detected: string | null | undefined): string | null {
  if (!detected) return null;
  const entry: { readonly plans: readonly { readonly id: string }[] } = PLAN_CATALOG[ai];
  return entry.plans.some((p) => p.id === detected) ? detected : null;
}

/** 미설치 · 감지 불가 · 요금제 미확인이면 폴백 드롭다운(수동 선택)을 보인다. */
export function needsFallback(p: CliQuotaPayload | undefined): boolean {
  if (!p || !p.installed || p.source === 'unavailable') return true;
  return planIdFor(cliToAi(p.cli), p.detectedPlan) === null;
}

export interface PrefillResult {
  readonly plans: PersonalPlansConfig;
  /** 설치돼 있고 요금제 id를 알아내 채운 AI. */
  readonly detected: AiKey[];
  /** `installed === false`라 'disabled'로 채운 AI(화면에 `미설치` 배지). */
  readonly uninstalled: AiKey[];
}

/** DEC-48(A-2) 수동 보정값. 카탈로그에 있는 id일 때만 인정한다. */
export function overrideOf(ai: AiKey, overrides: PlanOverrides | undefined): string | null {
  return planIdFor(ai, overrides?.[ai]);
}

/** 보정값 저장용 새 객체. `id === null`(자동 감지 따름)이면 그 AI의 키를 지운다. */
export function withOverride(current: PlanOverrides | undefined, ai: AiKey, id: string | null): PlanOverrides {
  const rest = Object.fromEntries(Object.entries(current ?? {}).filter(([key]) => key !== ai));
  return (id === null ? rest : { ...rest, [ai]: id }) as PlanOverrides;
}

/** 요금제 묶음에 유효한 수동 보정만 덮어쓴다(보정이 없으면 원본 그대로). */
export function applyOverrides(base: PersonalPlansConfig, overrides: PlanOverrides | undefined): PersonalPlansConfig {
  const patch = AI_KEYS.flatMap((ai) => {
    const id = overrideOf(ai, overrides);
    return id === null ? [] : [[ai, id] as const];
  });
  return patch.length === 0 ? base : ({ ...base, ...Object.fromEntries(patch) } as PersonalPlansConfig);
}

export type PlanSource = 'override' | 'auto' | 'fallback';

/** 지금 적용되는 요금제: ① 수동 보정 ② 자동 감지(미설치는 'disabled') ③ 전역 폴백. */
export function effectivePlan(
  ai: AiKey,
  quota: QuotaSnapshots | null,
  settings: Pick<GlobalAppSettings, 'planOverrides' | 'fallbackPlans'>,
): { readonly planId: string; readonly source: PlanSource } {
  const manual = overrideOf(ai, settings.planOverrides);
  if (manual !== null) return { planId: manual, source: 'override' };
  const p = quota?.[aiToCli(ai)];
  if (p && !p.installed) return { planId: 'disabled', source: 'auto' };
  // 딥시크는 키만 있다고 켜지지 않는다(외부 전송·종량 과금 동의가 먼저) — 사용자가 고른 값(폴백)만 쓴다.
  // TASK-156: Grok도 로그인만 되어 있다고 켜지지 않는다 — 사용자가 고른 값(폴백)만 쓴다.
  if (ai === 'deepseek' || ai === 'grok') return { planId: planIdOf(ai, settings.fallbackPlans), source: 'fallback' };
  const detected = p && p.source !== 'unavailable' ? planIdFor(ai, p.detectedPlan) : null;
  if (detected !== null) return { planId: detected, source: 'auto' };
  return { planId: planIdOf(ai, settings.fallbackPlans), source: 'fallback' };
}

/**
 * TASK-147(DEC-217): 전역 요금제 단일 진실 원천 — 모든 AI를 `effectivePlan`(수동 보정 > 실시간 자동 감지 > 폴백)으로 채운다.
 * 메인 `projects/registry.ts`의 `resolveGlobalPlansFromQuota`와 같은 우선순위여야 한다(프로젝트·설정·Studio가 같은 값을 본다).
 */
export function resolveGlobalPlans(
  quota: QuotaSnapshots | null,
  settings: Pick<GlobalAppSettings, 'planOverrides' | 'fallbackPlans'>,
): PersonalPlansConfig {
  const plans: Record<AiKey, string> = { claude: '', codex: '', gemini: '', copilot: '', deepseek: '', grok: '' };
  for (const ai of AI_KEYS) plans[ai] = effectivePlan(ai, quota, settings).planId;
  return plans as unknown as PersonalPlansConfig;
}

/**
 * 마법사 2단계 요금제 미리 채우기(4사).
 * ⓪ 수동 보정(DEC-48)이 있으면 그 id(낡은 CLI 캐시보다 우선, `detected`에는 넣지 않음)
 * ① 설치 + 유효한 요금제 id → 그 id로 채움 ② 미설치(`installed === false`) → 'disabled'
 * ③ 설치됐지만 요금제를 모르면(예: agy는 사용량만 줌) base를 유지 — 3-AI 저장분의 `copilot` 미지정은 'disabled'로 정규화한다.
 */
export function prefillPlans(base: PersonalPlansConfig, snapshots: QuotaSnapshots | null, overrides?: PlanOverrides): PrefillResult {
  const plans: Record<AiKey, string> = { claude: '', codex: '', gemini: '', copilot: '', deepseek: '', grok: '' };
  const detected: AiKey[] = [];
  const uninstalled: AiKey[] = [];
  for (const ai of AI_KEYS) {
    plans[ai] = planIdOf(ai, base);
    const p = snapshots?.[aiToCli(ai)] as CliQuotaPayload | undefined;
    const manual = overrideOf(ai, overrides);
    if (p && !p.installed) uninstalled.push(ai);
    if (manual !== null) {
      plans[ai] = manual;
      continue;
    }
    if (!p) continue;
    if (!p.installed) {
      plans[ai] = 'disabled';
      continue;
    }
    if (ai === 'deepseek' || ai === 'grok') continue; // 딥시크·Grok은 자동으로 켜지 않는다(키·로그인이 있어도 사용자가 직접 고른다)
    if (p.source === 'unavailable') continue;
    const id = planIdFor(ai, p.detectedPlan);
    if (id === null) continue;
    plans[ai] = id;
    detected.push(ai);
  }
  return { plans: plans as unknown as PersonalPlansConfig, detected, uninstalled };
}

/** 감지 결과를 현재 선택에 합친다: 사용자가 직접 고른(touched) AI는 그대로 두고 나머지만 감지값으로 바꾼다. */
export function applyDetection(current: PersonalPlansConfig, prefilled: PersonalPlansConfig, touched: ReadonlySet<AiKey>): PersonalPlansConfig {
  const next: Record<AiKey, string> = { claude: '', codex: '', gemini: '', copilot: '', deepseek: '', grok: '' };
  for (const ai of AI_KEYS) next[ai] = touched.has(ai) ? planIdOf(ai, current) : planIdOf(ai, prefilled);
  return next as unknown as PersonalPlansConfig;
}

/** 마법사 2단계 AI 카드 상태 배지. 우선순위: 미설치 > 로그인 필요 > 자동 감지됨 > 수동 선택. */
export type PlanBadgeKind = 'uninstalled' | 'login' | 'override' | 'auto' | 'manual';

/** `kind`는 화면 분기용(표시 문구 `label`을 비교하지 않는다). `overridden`은 설정의 수동 보정값이 채워진 상태. */
export function planBadge(p: CliQuotaPayload | undefined, autoFilled: boolean, overridden = false): { readonly kind: PlanBadgeKind; readonly label: string; readonly tone: QuotaTone } {
  if (p && !p.installed) return { kind: 'uninstalled', label: '미설치', tone: 'muted' };
  if (p && p.loggedIn === false) return { kind: 'login', label: p.cli === 'deepseek' ? '키 없음' : '로그인 필요', tone: 'warn' };
  if (overridden) return { kind: 'override', label: '수동 보정', tone: 'warn' };
  if (autoFilled) return { kind: 'auto', label: '자동 감지됨', tone: 'accent' };
  return { kind: 'manual', label: '수동 선택', tone: 'muted' };
}

export function planLabel(ai: AiKey, id: string | null): string {
  if (id === null) return '미확인';
  const entry: { readonly plans: readonly { readonly id: string; readonly label: string }[] } = PLAN_CATALOG[ai];
  return entry.plans.find((p) => p.id === id)?.label ?? id;
}

const WINDOW_NAME: Readonly<Record<QuotaWindowPayload['windowLabel'], string>> = { '5h': '5시간', weekly: '주간', monthly: '월간' };

/** C-02 `QuotaWindowPayload.windowLabel`의 한국어 이름. 필드(fiveHour/weekly)가 아니라 라벨을 기준으로 한다. */
export function windowName(label: QuotaWindowPayload['windowLabel']): string {
  return WINDOW_NAME[label];
}

/** 한도 창 목록(존재하는 것만, 5h → weekly → monthly 순). 어느 필드에 담겨 오든 라벨로 구분한다. */
export function quotaWindows(p: CliQuotaPayload | undefined): QuotaWindowPayload[] {
  const order: QuotaWindowPayload['windowLabel'][] = ['5h', 'weekly', 'monthly'];
  const list = [p?.fiveHour, p?.weekly].filter((w): w is QuotaWindowPayload => w !== null && w !== undefined);
  return list.sort((a, b) => order.indexOf(a.windowLabel) - order.indexOf(b.windowLabel));
}

/** 초기화 날짜(UTC, `YYYY-MM-DD`). 값이 없거나 날짜가 아니면 빈 문자열. */
export function resetDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10);
}
