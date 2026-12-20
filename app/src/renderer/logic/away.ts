/**
 * TASK-160(DEC-238 · DEC-240 · Q-134:1): 자리비움 모드 순수 로직.
 * - 타이머 프리셋 4종(1h · 3h · 4h · 직접 끌 때까지, 기본값 until-off)
 * - 사이드바 부제·상단 배너용 상태 문자열
 */

import type { AwayModeSettings } from '../../../contracts/ipc-channels';

export type AwayTimerPresetId = '1h' | '3h' | '4h' | 'until-off';

export interface AwayTimerPreset {
  readonly id: AwayTimerPresetId;
  readonly label: string;
  /** null이면 '직접 끌 때까지'(자동 해제 없음). */
  readonly minutes: number | null;
}

export const AWAY_TIMER_PRESETS: readonly AwayTimerPreset[] = [
  { id: '1h', label: '1h', minutes: 60 },
  { id: '3h', label: '3h', minutes: 180 },
  { id: '4h', label: '4h', minutes: 240 },
  { id: 'until-off', label: '직접 끌 때까지', minutes: null },
];

export const DEFAULT_AWAY_PRESET_ID: AwayTimerPresetId = 'until-off';

/** 생략된 필드를 기본값으로 채운 자리비움 설정(없으면 꺼짐 + 화면보호기 자동 감지 켜짐). */
export function resolveAwayMode(away: AwayModeSettings | undefined): Required<AwayModeSettings> {
  return {
    active: away?.active === true,
    source: away?.source ?? 'manual',
    expiresAt: away?.expiresAt ?? null,
    autoOnScreenLock: away?.autoOnScreenLock !== false,
    autoOnLidClose: away?.autoOnLidClose !== false,
    updatedAt: away?.updatedAt ?? '',
  };
}

function hhmm(iso: string | null): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function presetById(id: AwayTimerPresetId): AwayTimerPreset {
  return AWAY_TIMER_PRESETS.find((preset) => preset.id === id) ?? AWAY_TIMER_PRESETS[AWAY_TIMER_PRESETS.length - 1]!;
}

/**
 * 사이드바 부제·상단 배너 상태 문자열.
 * - 꺼짐: '자동 감지' (화면보호기 자동 감지 상태는 컴포넌트가 따로 붙인다)
 * - 켜짐 + 만료 시각 있음: '종료 예정 HH:MM' (시각이 손상되면 '직접 끌 때까지 유지')
 * - 켜짐 + 만료 시각 없음: '직접 끌 때까지 유지'
 */
export function formatAwayStatusText(away: AwayModeSettings | undefined): string {
  const resolved = resolveAwayMode(away);
  if (!resolved.active) return '자동 감지';
  const end = resolved.source === 'manual' ? hhmm(resolved.expiresAt) : null;
  return end === null ? '직접 끌 때까지 유지' : `종료 예정 ${end}`;
}

/** 현재 설정이 어느 타이머 칩에 해당하는지(만료 시각이 없으면 until-off, 있으면 남은 시간에 가장 가까운 프리셋). */
export function awayPresetOf(away: AwayModeSettings | undefined, now: number = Date.now()): AwayTimerPresetId {
  const resolved = resolveAwayMode(away);
  if (resolved.active && resolved.source !== 'manual') return DEFAULT_AWAY_PRESET_ID;
  if (resolved.expiresAt === null) return DEFAULT_AWAY_PRESET_ID;
  const deadline = Date.parse(resolved.expiresAt);
  if (!Number.isFinite(deadline)) return DEFAULT_AWAY_PRESET_ID;
  const remainingMin = Math.max(0, (deadline - now) / 60_000);
  let best: AwayTimerPreset = AWAY_TIMER_PRESETS[AWAY_TIMER_PRESETS.length - 1]!;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const preset of AWAY_TIMER_PRESETS) {
    if (preset.minutes === null) continue;
    const diff = Math.abs(preset.minutes - remainingMin);
    if (diff < bestDiff) {
      best = preset;
      bestDiff = diff;
    }
  }
  return best.id;
}

/** 타이머 칩 클릭으로 만든 다음 자리비움 설정(즉시 expiresAt 갱신). */
export function applyAwayPreset(away: AwayModeSettings | undefined, presetId: AwayTimerPresetId, now: number = Date.now()): AwayModeSettings {
  const resolved = resolveAwayMode(away);
  if (resolved.active && resolved.source !== 'manual') return resolved;
  const preset = presetById(presetId);
  return {
    active: resolved.active,
    source: resolved.active ? resolved.source : 'manual',
    expiresAt: preset.minutes === null ? null : new Date(now + preset.minutes * 60_000).toISOString(),
    autoOnScreenLock: resolved.autoOnScreenLock,
    autoOnLidClose: resolved.autoOnLidClose,
    updatedAt: new Date(now).toISOString(),
  };
}

/** ON/OFF 스위치 클릭으로 만든 다음 자리비움 설정. */
export function toggleAwayMode(away: AwayModeSettings | undefined, now: number = Date.now()): AwayModeSettings {
  const resolved = resolveAwayMode(away);
  return {
    active: !resolved.active,
    source: 'manual',
    expiresAt: null,
    autoOnScreenLock: resolved.autoOnScreenLock,
    autoOnLidClose: resolved.autoOnLidClose,
    updatedAt: new Date(now).toISOString(),
  };
}

/** 복귀는 새 IPC 필드 대신 메인이 연이어 보낸 동일한 자동 자리비움 상태로 알린다. */
export function createAwayReturnSignal() {
  let previous: string | undefined;
  let armed = false;
  return {
    observe(away: AwayModeSettings): void {
      if (!away.active || away.source === 'manual') {
        previous = undefined;
        armed = false;
        return;
      }
      const key = JSON.stringify(away);
      if (key === previous) {
        armed = true;
        previous = undefined;
      } else previous = key;
    },
    take(): boolean {
      const show = armed;
      armed = false;
      return show;
    },
  };
}

