/**
 * 오피스 시즌 배경 선택(DEC-45 · TASK-221 DEC-324). 자동 모드는 로컬 날짜의 월·일과 음력(설날)만 보고, 수동 모드는 그대로 고정한다.
 * 호출부: components/office/OfficeView.tsx(드롭다운·캔버스), components/views/SettingsView.tsx(설정 ③).
 */

import type { OfficeSeasonMode } from '../../../contracts/ipc-channels';
import { t, type AppLanguage, type UiStringKey } from './i18n';

export type ResolvedSeason = Exclude<OfficeSeasonMode, 'auto'>;

/** TASK-468(DEC-550): 영어 모드에서 드롭다운과 auto 판정에서 숨기는 한국 전용 기념일 3종. */
export const KOREA_ONLY_SEASONS: readonly OfficeSeasonMode[] = ['liberation', 'hangul', 'seollal'];

const KOREA_ONLY_SET = new Set<OfficeSeasonMode>(KOREA_ONLY_SEASONS);

export const SEASON_LABEL: Readonly<Record<ResolvedSeason, string>> = {
  default: '기본',
  spring: '🌸 봄',
  summer: '☀ 여름',
  autumn: '🍁 가을',
  winter: '❄ 겨울',
  halloween: '🎃 할로윈',
  christmas: '🎄 크리스마스',
  newyear: '🎆 새해',
  // TASK-221(DEC-324): 새 시즌 3종(그림은 TASK-220에서 채운다).
  liberation: '🇰🇷 광복절',
  hangul: '🔤 한글날',
  seollal: '🧧 설날',
};

const MANUAL_ORDER: readonly ResolvedSeason[] = ['default', 'spring', 'summer', 'autumn', 'winter', 'halloween', 'christmas', 'newyear', 'liberation', 'hangul', 'seollal'];

/** 언어별 노출 가능한 시즌 목록(영어 모드에서는 한국 전용 기념일 3종 제외). */
export function visibleOfficeSeasons(lang: AppLanguage = 'ko'): readonly OfficeSeasonMode[] {
  const all: readonly OfficeSeasonMode[] = ['auto', ...MANUAL_ORDER];
  return lang === 'en' ? all.filter((mode) => !KOREA_ONLY_SET.has(mode)) : all;
}

function seasonLabel(season: ResolvedSeason, lang: AppLanguage = 'ko'): string {
  return lang === 'en'
    ? t('en', `office.season.${season}` as UiStringKey)
    : SEASON_LABEL[season];
}

interface LunarDate {
  readonly month: number;
  readonly day: number;
}

let lunarFormatter: Intl.DateTimeFormat | null | undefined;

/** 음력 월·일을 구한다. Intl이 없거나 판별에 실패하면 null(설날 판별만 건너뛴다). */
function lunarOf(date: Date): LunarDate | null {
  try {
    if (lunarFormatter === undefined) {
      const format = (Intl as { DateTimeFormat?: typeof Intl.DateTimeFormat }).DateTimeFormat;
      lunarFormatter = typeof format === 'function'
        ? new format('en-u-ca-chinese', { month: 'numeric', day: 'numeric' })
        : null;
    }
    if (lunarFormatter === null) return null;
    const parts = lunarFormatter.formatToParts(date);
    const monthRaw = parts.find((part) => part.type === 'month')?.value ?? '';
    const dayRaw = parts.find((part) => part.type === 'day')?.value ?? '';
    // 윤달은 '6bis'처럼 숫자 뒤에 문자가 붙는다 — 정규 월·일만 음력 날짜로 쓴다.
    if (!/^\d+$/.test(monthRaw) || !/^\d+$/.test(dayRaw)) return null;
    const month = Number(monthRaw);
    const day = Number(dayRaw);
    if (!Number.isFinite(month) || !Number.isFinite(day)) return null;
    return { month, day };
  } catch {
    lunarFormatter = null;
    return null;
  }
}

/**
 * 음력 설날 기간(전날~음력 1월 3일)인가.
 * - 음력 1월 1일~3일이면 참.
 * - 전날은 "다음 날이 음력 1월 1일"인지로 판단해 음력 12월이 29일이든 30일이든 말일을 정확히 잡는다.
 * - 음력 월·일을 구하지 못하면 false(다른 시즌 판별은 그대로 진행).
 */
function isSeollal(date: Date, lunar: (d: Date) => LunarDate | null = lunarOf): boolean {
  const today = lunar(date);
  if (today === null) return false;
  if (today.month === 1 && today.day >= 1 && today.day <= 3) return true;
  // 전날 판정: 다음 날(로컬 자정 기준 +1일)이 음력 1월 1일인지 본다.
  const tomorrowDate = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 12, 0, 0);
  const tomorrow = lunar(tomorrowDate);
  return tomorrow !== null && tomorrow.month === 1 && tomorrow.day === 1;
}

/**
 * 우선순위(TASK-221 DEC-324): 설날 → 새해 → 크리스마스 → 할로윈 → 한글날 → 광복절 → 봄 → 여름 → 가을 → 겨울.
 * `lunar`는 테스트·폴백용 음력 판별 주입점(기본 lunarOf). null이거나 null을 돌려주면 설날만 건너뛴다.
 */
export function seasonOfDate(
  date: Date,
  lunar: ((d: Date) => LunarDate | null) | null = lunarOf,
  lang: AppLanguage = 'ko',
): ResolvedSeason {
  if (lang !== 'en' && lunar !== null && isSeollal(date, lunar)) return 'seollal';
  const md = (date.getMonth() + 1) * 100 + date.getDate();
  if (md >= 1230 || md <= 105) return 'newyear';
  if (md >= 1210 && md <= 1228) return 'christmas';
  if (md >= 1020 && md <= 1102) return 'halloween';
  if (lang !== 'en' && md >= 1008 && md <= 1010) return 'hangul';
  if (lang !== 'en' && md >= 814 && md <= 816) return 'liberation';
  if (md >= 301 && md <= 531) return 'spring';
  if (md >= 601 && md <= 831) return 'summer';
  if (md >= 901 && md <= 1130) return 'autumn';
  return 'winter';
}

/** TASK-468(DEC-550): 영어 모드에서는 한국 전용 시즌을 auto 날짜 판정으로 폴백한다. */
export function resolveOfficeSeason(
  mode: OfficeSeasonMode,
  now: Date = new Date(),
  lang: AppLanguage = 'ko',
): ResolvedSeason {
  if (mode === 'auto' || (lang === 'en' && KOREA_ONLY_SET.has(mode))) {
    return seasonOfDate(now, lunarOf, lang);
  }
  return mode;
}

export function resolveSeason(date: Date, mode: OfficeSeasonMode, lang: AppLanguage = 'ko'): ResolvedSeason {
  return resolveOfficeSeason(mode, date, lang);
}

export interface SeasonOption {
  readonly value: OfficeSeasonMode;
  readonly label: string;
}

/** 드롭다운 항목. 자동 항목에는 오늘 적용될 시즌을 함께 적는다. */
export function seasonOptions(today: Date, lang: AppLanguage = 'ko'): SeasonOption[] {
  const autoLabel = lang === 'en' ? t('en', 'office.season.auto') : '↻ 시즌 자동';
  return visibleOfficeSeasons(lang).map((value) => (
    value === 'auto'
      ? { value, label: `${autoLabel} (${seasonLabel(seasonOfDate(today, lunarOf, lang), lang)})` }
      : { value, label: seasonLabel(value, lang) }
  ));
}
