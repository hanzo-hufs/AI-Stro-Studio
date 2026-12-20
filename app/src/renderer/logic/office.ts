/**
 * 2D 픽셀 오피스 판정(순수 함수, DEC-39 · DEC-43).
 * - 한도 4단계 컨디션: 쌩쌩(fresh) · 피곤(tired) · 고열(overheated) · 방전(exhausted)
 * - C3 3층 사옥 자동 확장: 1~4 소규모 / 5~8 표준 / 9+ 본관·별관 탭
 * - 시간대: 낮 06~16 · 노을 17~19 · 야간 20~05(자동) 또는 고정
 */

import type { CliId } from '../../../contracts/cli-adapter';
import type { SessionState } from '../../../contracts/hub-events';
import type { ApiTokenCliId, ApiTokenModesConfig, BotConditionTier, CliQuotaPayload, OfficeTimeMode } from '../../../contracts/ipc-channels';
import { hasDoneEvidence, type LedgerTask } from './report-ledger';
import type { AiKey } from './wizard';

/** TASK-315(DEC-479 · DEC-480): 구독 + API 백업 전환이 가능한 구독형 3-AI. DeepSeek(API 전용)·Gemini(agy)·Copilot은 제외한다. */
export const API_ZOMBIE_CLIS: readonly ApiTokenCliId[] = ['claude', 'codex', 'grok'];

export function isApiTokenCli(cli: CliId): cli is ApiTokenCliId {
  return cli === 'claude' || cli === 'codex' || cli === 'grok';
}

/**
 * TASK-315 · TASK-341: 구독형 3-AI가 현재 API 토큰(또는 Claude MAX 추가 사용량 Extra Usage) 경로로 작동 중(좀비 봇 대상)인지 판정한다.
 * - 구독형 3-AI 외(`deepseek`·`agy`·`copilot`)는 항상 `false`.
 * - `claude`: `apiKeyDetected`가 `false`여도 Claude MAX 내장 추가 사용량(Extra Usage)을 지원하므로 `always` 또는 소진 시 `on-exhausted`이면 `true`.
 * - `codex`·`grok`: `apiKeyDetected === false`이면 `false`(별도 API 키 필수). `true` 또는 미전달(`undefined`)이면 모드·소진 조건으로 판정한다.
 * - `'off'` 또는 미설정 → `false`.
 */
export function isApiZombieActive(
  cli: CliId,
  quota: CliQuotaPayload | undefined,
  apiTokenModes: ApiTokenModesConfig | undefined,
  apiKeyDetected?: boolean,
): boolean {
  if (!isApiTokenCli(cli)) return false;
  if (cli !== 'claude' && apiKeyDetected === false) return false;
  const mode = apiTokenModes?.[cli] ?? 'off';
  if (mode === 'always') return true;
  if (mode === 'on-exhausted') return restKindOf(quota) !== 'none' || quota?.condition === 'exhausted';
  return false;
}

export interface ConditionThresholds {
  /** 남은 한도가 이 값 이하이면 피곤. */
  readonly tiredMaxPct: number;
  /** 남은 한도가 이 값 이하이면 고열(0 초과). */
  readonly overheatedMaxPct: number;
}

export const DEFAULT_THRESHOLDS: ConditionThresholds = { tiredMaxPct: 30, overheatedMaxPct: 15 };

/** 남은 한도(%) → 컨디션. 값을 모르면(null) 경고하지 않고 쌩쌩으로 본다. */
export function conditionTier(remainingPct: number | null, t: ConditionThresholds = DEFAULT_THRESHOLDS): BotConditionTier {
  if (remainingPct === null || Number.isNaN(remainingPct)) return 'fresh';
  if (remainingPct <= 0) return 'exhausted';
  if (remainingPct <= t.overheatedMaxPct) return 'overheated';
  if (remainingPct <= t.tiredMaxPct) return 'tired';
  return 'fresh';
}

function finitePct(v: number | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export type RestKind = 'none' | 'five-hour' | 'weekly';

/**
 * 한도 창별 휴식 구역 판정(DEC-100):
 * - weekly(월간 포함) <= 0% → 'weekly'(묘지, 최우선)
 * - fiveHour <= 0% → 'five-hour'(보건실)
 * - 실시간 창 값이 모두 없고 source !== 'cli-live' && condition === 'exhausted' → 'five-hour'(보건실)
 * - 그 외 → 'none'
 */
export function restKindOf(q: CliQuotaPayload | undefined): RestKind {
  if (!q) return 'none';
  const weeklyPct = finitePct(q.weekly?.remainingPct);
  if (weeklyPct !== null && weeklyPct <= 0) return 'weekly';
  const fiveHourPct = finitePct(q.fiveHour?.remainingPct);
  if (fiveHourPct !== null && fiveHourPct <= 0) return 'five-hour';
  if (q.source !== 'cli-live' && q.condition === 'exhausted' && weeklyPct === null && fiveHourPct === null) {
    return 'five-hour';
  }
  // TASK-139 DEC-194: 딥시크는 종량제라 창이 없다 — 잔액 $0.20 미만(또는 키 없음)이면 보건실(five-hour)로 보낸다(묘지(weekly)는 쓰지 않는다).
  if (q.cli === 'deepseek' && q.condition === 'exhausted') return 'five-hour';
  return 'none';
}

/** 5시간·주간 창 중 더 적게 남은 값. 둘 다 없으면 null. */
export function remainingPctOf(q: CliQuotaPayload | undefined): number | null {
  if (!q) return null;
  const values = [q.fiveHour?.remainingPct, q.weekly?.remainingPct].filter((v): v is number => typeof v === 'number' && !Number.isNaN(v));
  return values.length === 0 ? null : Math.min(...values);
}

/** 컨디션(피곤·고열) 판정에 쓰는 기준 창의 남은 한도(%): 5시간 창 우선, 5시간 창이 없는 AI는 유일한 weekly 창. */
export function conditionRemainingPctOf(q: CliQuotaPayload | undefined): number | null {
  if (!q) return null;
  const fiveHourPct = finitePct(q.fiveHour?.remainingPct);
  if (fiveHourPct !== null) return fiveHourPct;
  if (q.fiveHour === null) return finitePct(q.weekly?.remainingPct);
  return null;
}

/** 소진 시 복구 예정 시각(주간 소진 최우선 → 5시간 소진 → 그 외 첫 초기화 시각). */
export function resetsAtOf(q: CliQuotaPayload | undefined): string | null {
  if (!q) return null;
  const weeklyPct = finitePct(q.weekly?.remainingPct);
  if (weeklyPct !== null && weeklyPct <= 0) return q.weekly?.resetsAt ?? null;
  const fiveHourPct = finitePct(q.fiveHour?.remainingPct);
  if (fiveHourPct !== null && fiveHourPct <= 0) return q.fiveHour?.resetsAt ?? null;
  const windows = [q.fiveHour, q.weekly].filter((w): w is NonNullable<typeof w> => w !== null);
  return windows.find((w) => w.resetsAt)?.resetsAt ?? null;
}

/**
 * 실시간 한도가 있으면 사용자 임계값으로 다시 판정하고, 없으면 메인이 준 condition을 쓴다(DEC-100 Q-12 2안).
 * - restKindOf(q) !== 'none'(주간 또는 5시간 소진)이면 항상 'exhausted'.
 * - cli-live에서 fiveHour가 있으면 5시간 창 값만으로 피곤·고열을 판정하고, fiveHour === null이면 유일한 weekly 창으로 판정한다.
 */
export function conditionOf(q: CliQuotaPayload | undefined, t: ConditionThresholds): BotConditionTier {
  if (!q) return 'fresh';
  if (restKindOf(q) !== 'none') return 'exhausted';
  if (q.source === 'cli-live') {
    const pct = conditionRemainingPctOf(q);
    if (pct !== null) return conditionTier(pct, t);
  }
  return q.condition;
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 소진 시 툴팁·인스펙터용 복구 예정 시각 표시(주간 소진은 MM/DD HH:MM, 5시간 소진은 HH:MM). */
export function formatResetLabel(resetsAt: string | null, restKind: RestKind): string | null {
  if (!resetsAt) return null;
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return null;
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (restKind === 'weekly') {
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${time}`;
  }
  return time;
}

export function conditionBadge(tier: BotConditionTier, pct: number | null, resetsAt: string | null, fmt: (iso: string) => string = hhmm): string {
  const p = pct === null ? '?' : `${Math.round(pct)}%`;
  switch (tier) {
    case 'fresh':
      return '';
    case 'tired':
      return `💧 ${p}`;
    case 'overheated':
      return `🤒 ${p}`;
    case 'exhausted':
      return `🪫 ${resetsAt ? fmt(resetsAt) : '--:--'}`;
  }
}

/** TASK-139: 딥시크(종량제)는 남은 %·초기화 시각이 없다 — 잔액 기준 문구만(피곤 = $1.00 미만, 방전 = $0.20 미만·키 없음). */
export function deepseekBadge(tier: BotConditionTier): string {
  switch (tier) {
    case 'fresh':
      return '';
    case 'tired':
    case 'overheated':
      return '💧 잔액 적음';
    case 'exhausted':
      return '🪫 잔액 부족';
  }
}

export const CONDITION_LABEL: Readonly<Record<BotConditionTier, string>> = {
  fresh: '쌩쌩',
  tired: '피곤',
  overheated: '고열',
  exhausted: '방전',
};

export type OfficeLayoutTier = 'startup' | 'open-tech' | 'multi-floor';

export interface OfficeLayout {
  readonly tier: OfficeLayoutTier;
  readonly label: string;
  readonly floors: 1 | 2;
}

export function officeLayout(sessionCount: number): OfficeLayout {
  if (sessionCount >= 9) return { tier: 'multi-floor', label: '3층 사옥 · 본관/별관', floors: 2 };
  if (sessionCount >= 5) return { tier: 'open-tech', label: '3층 사옥 · 표준', floors: 1 };
  return { tier: 'startup', label: '3층 사옥 · 소규모', floors: 1 };
}

export const FLOOR_LABELS = ['본관', '별관'] as const;

/** 9개 이상이면 2개 동: Head 전원 + Body 앞쪽 절반(올림)은 본관, 나머지 Body는 별관. */
export function assignFloors<T extends { readonly rank: 'Head' | 'Body' }>(roles: readonly T[]): T[][] {
  if (officeLayout(roles.length).floors === 1) return [[...roles]];
  const heads = roles.filter((r) => r.rank === 'Head');
  const bodies = roles.filter((r) => r.rank === 'Body');
  const firstCount = Math.ceil(bodies.length / 2);
  return [
    [...heads, ...bodies.slice(0, firstCount)],
    bodies.slice(firstCount),
  ];
}

export type TimeOfDay = 'day' | 'sunset' | 'night';

export function timeOfDay(hour: number, mode: OfficeTimeMode): TimeOfDay {
  if (mode !== 'auto') return mode;
  if (hour >= 6 && hour <= 16) return 'day';
  if (hour >= 17 && hour <= 19) return 'sunset';
  return 'night';
}

export const TIME_MODE_OPTIONS: readonly { readonly id: OfficeTimeMode; readonly label: string }[] = [
  { id: 'auto', label: '자동(현실 시간)' },
  { id: 'day', label: '낮' },
  { id: 'sunset', label: '노을' },
  { id: 'night', label: '야간' },
];

export const MAX_MINI_BOTS = 2;

export function subSessionSplit(count: number): { readonly shown: number; readonly extra: number } {
  const n = Math.max(0, Math.floor(count));
  return { shown: Math.min(n, MAX_MINI_BOTS), extra: Math.max(0, n - MAX_MINI_BOTS) };
}

export type OfficeZone = 'war-room' | 'island' | 'clinic' | 'grave';

export const ZONE_LABEL: Readonly<Record<OfficeZone, string>> = {
  'war-room': '지휘실',
  island: '사무실',
  clinic: '보건실',
  grave: '묘지',
};

export function zoneOf(
  rank: 'Head' | 'Body',
  tier: BotConditionTier,
  _awaitingApproval: boolean,
  restKind: RestKind = 'none',
  apiZombie = false,
): OfficeZone {
  if (apiZombie) return rank === 'Head' ? 'war-room' : 'island';
  if (restKind === 'weekly') return 'grave';
  if (restKind === 'five-hour' || (tier === 'exhausted' && restKind === 'none')) return 'clinic';
  if (rank === 'Head') return 'war-room';
  return 'island';
}


export function isWorking(state: SessionState | null | undefined): boolean {
  return state === 'BUSY' || state === 'AWAITING_USER_TUI';
}

export function workingCount(states: readonly (SessionState | null | undefined)[]): number {
  return states.filter(isWorking).length;
}

/** TASK-158(DEC-233) · TASK-315(DEC-480): 오피스 뷰 불꽃 부스트 입력. 작업 중이고 방전(보건실/묘지)이 아니거나 API 좀비로 책상 근무 중이며 누적 Task가 2건 이상일 때만 점화한다. */
export interface BoostLevelInput {
  readonly working: boolean;
  readonly exhausted: boolean;
  readonly taskCount: number;
  readonly apiZombie?: boolean;
}

export interface BoostLevel {
  readonly active: boolean;
  /** 작업 모션 배속(2× 또는 3× 상한). 비활성은 1. */
  readonly multiplier: 1 | 2 | 3;
  /** 배지에 표시할 건수(비활성 0, 3건 이상은 실제 건수 유지). */
  readonly count: number;
  /** 부스트 등급(0 = 일반, 2 = 2×, 3 = 3× 상한). */
  readonly tier: 0 | 2 | 3;
}

/**
 * TASK-158 DEC-233 · TASK-315 DEC-480: 누적 작업 수·작업 여부·방전 여부·API 좀비 여부로 부스트 등급을 계산한다(순수 함수).
 * - 비작업·(비좀비)방전·2건 미만 → 비활성(1×, 0건, tier 0)
 * - API 좀비는 방전(exhausted=true)이어도 책상에서 일하므로 부스트를 막지 않는다
 * - 정확히 2건 → 2× 부스트(tier 2)
 * - 3건 이상 → 3× 상한(tier 3, 배지 표시용 count는 실제 건수 유지)
 */
export function boostLevelOf({ working, exhausted, taskCount, apiZombie = false }: BoostLevelInput): BoostLevel {
  const count = Number.isFinite(taskCount) ? Math.floor(taskCount) : 0;
  if (!working || (exhausted && !apiZombie) || count < 2) return { active: false, multiplier: 1, count: 0, tier: 0 };
  if (count === 2) return { active: true, multiplier: 2, count: 2, tier: 2 };
  return { active: true, multiplier: 3, count, tier: 3 };
}

export interface OpenTaskSources {
  readonly queue: readonly { readonly ai: AiKey; readonly taskId: string; readonly status?: string }[];
  readonly ledger: Readonly<Record<string, LedgerTask>>;
}

/**
 * TASK-158(DEC-233): AI별 누적 오픈 Task 수(진행 중 + 대기열)를 계산한다.
 * 대기열 항목을 먼저 세고, 대기열에 없으면서 보고 완료 증거가 없는 장부 작업을 AI별로 합산한다(taskId 중복 제거).
 */
const CLOSED_QUEUE_STATUSES: ReadonlySet<string> = new Set(['검수완료', '취소됨', '대체됨']);
const ACTIVE_LEDGER_STATUSES: ReadonlySet<string> = new Set(['발행됨', '진행중', '진행 중', '대기']);

export function countOpenTasksByAi({ queue, ledger }: OpenTaskSources): Readonly<Record<AiKey, number>> {
  const counts: Record<AiKey, number> = { claude: 0, codex: 0, gemini: 0, copilot: 0, deepseek: 0, grok: 0 };
  const seen = new Set<string>();
  for (const item of queue) {
    if (seen.has(item.taskId)) continue;
    if (item.status !== undefined && CLOSED_QUEUE_STATUSES.has(item.status)) continue;
    seen.add(item.taskId);
    counts[item.ai] += 1;
  }
  // 대기열(queue)에 미처 반영되지 않은 현재 활성(발행됨·진행중·대기) 작업만 합산하고,
  // status가 null이거나 과거 완료·보고수신·보완필요·취소·대체된 역대 작업은 절대 포함하지 않는다.
  for (const [taskId, task] of Object.entries(ledger)) {
    if (seen.has(taskId) || task.ai === null) continue;
    if (hasDoneEvidence(task)) continue;
    if (task.status === null || !ACTIVE_LEDGER_STATUSES.has(task.status)) continue;
    seen.add(taskId);
    counts[task.ai] += 1;
  }
  return counts;
}
