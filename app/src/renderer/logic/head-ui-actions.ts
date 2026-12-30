/**
 * DEC-608 · DEC-612: Head 비민감 UI 설정의 엄격 화이트리스트 파서.
 * 코드펜스 밖 `<!-- UI-ACTION: {...} -->` 마커를 파싱하고 보안 위험 키를 100% 차단한다.
 */

import { z } from 'zod';
import type { GlobalAppSettings, OfficeSeasonMode, OfficeTimeMode, StartViewMode } from '../../../contracts/ipc-channels';
import { DEFAULT_BODY_PRIORITY, DEFAULT_HEAD_FAILOVER_SETTINGS } from './failover';

export const HEAD_UI_ACTION_STORAGE_KEY = 'ai-stro:head-ui-action-seen:v1';

/** 편의 설정 패치 대상 화이트리스트 필드. */
export interface HeadUiActionSettingsPatch extends Partial<Pick<GlobalAppSettings,
  'language' | 'terminalFontSize' | 'deepResearchMode' | 'autoDispatch' | 'claudeCodeMode'
  | 'quotaPollIntervalSec' | 'quotaTiredMaxPct' | 'quotaOverheatedMaxPct'
>> {
  readonly notifications?: Partial<GlobalAppSettings['notifications']>;
  readonly headFailover?: Partial<NonNullable<GlobalAppSettings['headFailover']>>;
  readonly awayMode?: Partial<Pick<NonNullable<GlobalAppSettings['awayMode']>,
    'active' | 'autoOnScreenLock' | 'autoOnLidClose' | 'expiresAt'>>;
  readonly fallbackPlans?: Partial<GlobalAppSettings['fallbackPlans']>;
  readonly planOverrides?: GlobalAppSettings['planOverrides'];
  readonly showAndroidDockButton?: boolean;
  readonly theme?: GlobalAppSettings['theme'];
  readonly officeAnimation?: GlobalAppSettings['officeAnimation'];
  readonly officeTimeMode?: OfficeTimeMode;
  readonly officeSeasonMode?: OfficeSeasonMode;
  readonly officeHideBotNames?: boolean;
  readonly officeHideRoomNames?: boolean;
  readonly defaultStartView?: StartViewMode;
  readonly autoListFormat?: boolean;
}

export interface HeadUiAction {
  readonly settingsPatch: HeadUiActionSettingsPatch;
  readonly openAndroidDock?: boolean;
}

const FENCE_START = /^\s*(`{3,}|~{3,})/;

/** `<!-- UI-ACTION: {...} -->` 마커를 코드펜스 밖에서만 감지한다. */
const UI_ACTION_MARKER_RE = /<!--\s*UI-ACTION:\s*(\{[\s\S]*?\})\s*-->/;

const OFFICE_TIME_MODE_VALUES: ReadonlySet<OfficeTimeMode> = new Set(['auto', 'day', 'sunset', 'night']);
const OFFICE_SEASON_MODE_VALUES: ReadonlySet<OfficeSeasonMode> = new Set([
  'auto', 'default', 'spring', 'summer', 'autumn', 'winter',
  'halloween', 'christmas', 'newyear', 'liberation', 'hangul', 'seollal',
]);
const THEME_VALUES: ReadonlySet<GlobalAppSettings['theme']> = new Set(['nocturne', 'paper']);
const OFFICE_ANIMATION_VALUES: ReadonlySet<GlobalAppSettings['officeAnimation']> = new Set(['2fps', 'static']);
const START_VIEW_VALUES: ReadonlySet<StartViewMode> = new Set(['office', 'chat']);

const BOOLEAN = z.boolean();
const CLI_PRIORITY = z.array(z.enum(DEFAULT_BODY_PRIORITY)).max(6)
  .refine((ids) => new Set(ids).size === ids.length);
const NOTIFICATION_FIELDS = { onApproval: BOOLEAN, onReportComplete: BOOLEAN, onQuotaAlert: BOOLEAN };
const FAILOVER_FIELDS = {
  enabled: BOOLEAN,
  takeoverMode: z.enum(['confirm', 'auto', 'manual']),
  autoReturnOnRecovery: BOOLEAN,
  candidatePriority: CLI_PRIORITY.min(1),
  bodyPriority: CLI_PRIORITY,
  handoverRecentTurns: z.int().min(1).max(30),
};
const AWAY_FIELDS = {
  active: BOOLEAN,
  autoOnScreenLock: BOOLEAN,
  autoOnLidClose: BOOLEAN,
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
};
// 메인 PERSONAL_PLANS_SCHEMA와 동일한 값만 허용한다.
const PLAN_FIELDS = {
  claude: z.enum(['ultra', 'max', 'pro', 'disabled']),
  codex: z.enum(['pro_500', 'pro_200', 'pro_100', 'plus', 'go', 'free', 'disabled']),
  gemini: z.enum(['ultra_20x', 'ultra_5x', 'pro', 'plus', 'free', 'disabled']),
  copilot: z.enum(['pro_plus', 'pro_student', 'pro', 'free', 'disabled']),
  deepseek: z.enum(['pay-as-you-go', 'disabled']),
  grok: z.enum(['pay-as-you-go', 'pro', 'disabled']),
};
const QUOTA_PERCENT = z.int().min(1).max(99);
const SCALAR_FIELDS = {
  language: z.enum(['ko', 'en']),
  terminalFontSize: z.int().min(10).max(24),
  deepResearchMode: BOOLEAN,
  autoDispatch: BOOLEAN,
  claudeCodeMode: BOOLEAN,
  quotaPollIntervalSec: z.int().min(60).max(900),
  quotaTiredMaxPct: QUOTA_PERCENT,
  quotaOverheatedMaxPct: QUOTA_PERCENT,
};

/** 명시된 자체 키의 유효 값만 복사한다. 알 수 없는 키는 중첩 객체에서도 버린다. */
function pickValidFields<S extends Record<string, z.ZodType>>(input: unknown, fields: S) {
  const result: Partial<{ [K in keyof S]: z.output<S[K]> }> = {};
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return result;
  for (const key in fields) {
    if (!Object.hasOwn(input, key)) continue;
    const schema = fields[key]!;
    const parsed = schema.safeParse((input as Record<string, unknown>)[key]);
    if (parsed.success) result[key] = parsed.data as z.output<S[typeof key]>;
  }
  return result;
}

function isValidBoolean(value: unknown): value is boolean {
  return value === true || value === false;
}

/** 코드펜스를 추적하며 비펜스 구간 텍스트만 반환한다. */
function extractNonFencedText(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const nonFenced: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_START.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().length === marker.length) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    if (!inFence) nonFenced.push(line);
  }

  return nonFenced.join('\n');
}

/**
 * 마크다운에서 코드펜스 밖 `<!-- UI-ACTION: {...} -->` 마커를 파싱한다.
 * 메시지당 최대 1개만 처리하며, 유효한 편의 변경이 0건이면 `null`을 반환한다.
 */
export function parseHeadUiAction(markdown: string): HeadUiAction | null {
  if (typeof markdown !== 'string' || !markdown.includes('UI-ACTION')) return null;

  const nonFenced = extractNonFencedText(markdown);
  const match = UI_ACTION_MARKER_RE.exec(nonFenced);
  if (!match) return null;

  let parsed: Record<string, unknown>;
  try {
    const raw: unknown = JSON.parse(match[1]!);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    parsed = raw as Record<string, unknown>;
  } catch {
    return null;
  }

  type MutablePatch = {
    -readonly [K in keyof HeadUiActionSettingsPatch]?: HeadUiActionSettingsPatch[K];
  };
  const patch: MutablePatch = pickValidFields(parsed, SCALAR_FIELDS);
  if (patch.quotaTiredMaxPct !== undefined && patch.quotaOverheatedMaxPct !== undefined
      && patch.quotaOverheatedMaxPct >= patch.quotaTiredMaxPct) {
    delete patch.quotaTiredMaxPct;
    delete patch.quotaOverheatedMaxPct;
  }
  const notifications = pickValidFields(parsed['notifications'], NOTIFICATION_FIELDS);
  const headFailover = pickValidFields(parsed['headFailover'], FAILOVER_FIELDS);
  const awayMode = pickValidFields(parsed['awayMode'], AWAY_FIELDS);
  const fallbackPlans = pickValidFields(parsed['fallbackPlans'], PLAN_FIELDS);
  const planOverrides = pickValidFields(parsed['planOverrides'], PLAN_FIELDS);
  if (Object.keys(notifications).length) patch.notifications = notifications;
  if (Object.keys(headFailover).length) patch.headFailover = headFailover;
  if (Object.keys(awayMode).length) patch.awayMode = awayMode;
  if (Object.keys(fallbackPlans).length) patch.fallbackPlans = fallbackPlans;
  if (Object.keys(planOverrides).length) patch.planOverrides = planOverrides;
  let openAndroidDock: boolean | undefined;

  if ('showAndroidDockButton' in parsed && isValidBoolean(parsed['showAndroidDockButton'])) {
    patch.showAndroidDockButton = parsed['showAndroidDockButton'] as boolean;
  }
  if ('theme' in parsed && typeof parsed['theme'] === 'string' && THEME_VALUES.has(parsed['theme'] as GlobalAppSettings['theme'])) {
    patch.theme = parsed['theme'] as GlobalAppSettings['theme'];
  }
  if ('officeAnimation' in parsed && typeof parsed['officeAnimation'] === 'string' && OFFICE_ANIMATION_VALUES.has(parsed['officeAnimation'] as GlobalAppSettings['officeAnimation'])) {
    patch.officeAnimation = parsed['officeAnimation'] as GlobalAppSettings['officeAnimation'];
  }
  if ('officeTimeMode' in parsed && typeof parsed['officeTimeMode'] === 'string' && OFFICE_TIME_MODE_VALUES.has(parsed['officeTimeMode'] as OfficeTimeMode)) {
    patch.officeTimeMode = parsed['officeTimeMode'] as OfficeTimeMode;
  }
  if ('officeSeasonMode' in parsed && typeof parsed['officeSeasonMode'] === 'string' && OFFICE_SEASON_MODE_VALUES.has(parsed['officeSeasonMode'] as OfficeSeasonMode)) {
    patch.officeSeasonMode = parsed['officeSeasonMode'] as OfficeSeasonMode;
  }
  if ('officeHideBotNames' in parsed && isValidBoolean(parsed['officeHideBotNames'])) {
    patch.officeHideBotNames = parsed['officeHideBotNames'] as boolean;
  }
  if ('officeHideRoomNames' in parsed && isValidBoolean(parsed['officeHideRoomNames'])) {
    patch.officeHideRoomNames = parsed['officeHideRoomNames'] as boolean;
  }
  if ('defaultStartView' in parsed && typeof parsed['defaultStartView'] === 'string' && START_VIEW_VALUES.has(parsed['defaultStartView'] as StartViewMode)) {
    patch.defaultStartView = parsed['defaultStartView'] as StartViewMode;
  }
  if ('autoListFormat' in parsed && isValidBoolean(parsed['autoListFormat'])) {
    patch.autoListFormat = parsed['autoListFormat'] as boolean;
  }
  if ('openAndroidDock' in parsed && isValidBoolean(parsed['openAndroidDock'])) {
    openAndroidDock = parsed['openAndroidDock'] as boolean;
    // openAndroidDock: true이고 showAndroidDockButton이 명시되지 않은 경우 버튼 자동 노출 적용
    if (openAndroidDock === true && patch.showAndroidDockButton === undefined) {
      patch.showAndroidDockButton = true;
    }
  }

  const hasPatch = Object.keys(patch).length > 0;
  const hasAction = openAndroidDock !== undefined;

  if (!hasPatch && !hasAction) return null;

  return { settingsPatch: patch, ...(hasAction ? { openAndroidDock } : {}) };
}

/** 메인 저장소의 얕은 병합에 앞서 부분 설정을 완전한 객체로 채운다. */
export function buildHeadUiSettingsPatch(
  action: HeadUiAction,
  currentSettings: GlobalAppSettings,
  nowIso?: string,
): Partial<GlobalAppSettings> {
  const {
    notifications, headFailover, awayMode, fallbackPlans, planOverrides,
    quotaTiredMaxPct, quotaOverheatedMaxPct, ...scalars
  } = action.settingsPatch;
  const tired = quotaTiredMaxPct ?? currentSettings.quotaTiredMaxPct;
  const overheated = quotaOverheatedMaxPct ?? currentSettings.quotaOverheatedMaxPct;
  const validThresholds = overheated < tired;
  const currentAway = currentSettings.awayMode;
  const nextActive = awayMode?.active ?? currentAway?.active ?? false;
  const retainedExpiry = awayMode?.active === false ? null : (currentAway?.expiresAt ?? null);
  const expiresAt = awayMode?.expiresAt === undefined ? retainedExpiry : awayMode.expiresAt;

  return {
    ...scalars,
    ...(validThresholds && quotaTiredMaxPct !== undefined ? { quotaTiredMaxPct } : {}),
    ...(validThresholds && quotaOverheatedMaxPct !== undefined ? { quotaOverheatedMaxPct } : {}),
    ...(notifications && { notifications: { ...currentSettings.notifications, ...notifications } }),
    ...(headFailover && { headFailover: { ...(currentSettings.headFailover ?? DEFAULT_HEAD_FAILOVER_SETTINGS), ...headFailover } }),
    ...(fallbackPlans && { fallbackPlans: { ...currentSettings.fallbackPlans, ...fallbackPlans } }),
    ...(planOverrides && { planOverrides: { ...currentSettings.planOverrides, ...planOverrides } }),
    ...(awayMode && {
      awayMode: {
        ...currentAway,
        ...awayMode,
        active: nextActive,
        source: awayMode.active !== undefined ? 'manual' : (currentAway?.source ?? 'manual'),
        expiresAt,
        updatedAt: nowIso ?? new Date().toISOString(),
      },
    }),
  };
}

/** 적용된 편의 설정을 한국어 한 줄 요약으로 생성한다. */
export function describeHeadUiAction(action: HeadUiAction): string {
  const parts: string[] = [];
  const p = action.settingsPatch;

  if (p.showAndroidDockButton !== undefined) parts.push(`Android 화면 버튼 ${p.showAndroidDockButton ? '표시' : '숨김'}`);
  if (action.openAndroidDock !== undefined) parts.push(`Android 사이드바 ${action.openAndroidDock ? '열기' : '닫기'}`);
  if (p.theme !== undefined) parts.push(`테마 → ${p.theme === 'nocturne' ? '다크(Nocturne)' : '라이트(Paper)'}`);
  if (p.officeAnimation !== undefined) parts.push(`오피스 애니 → ${p.officeAnimation}`);
  if (p.officeTimeMode !== undefined) parts.push(`오피스 시간 → ${p.officeTimeMode}`);
  if (p.officeSeasonMode !== undefined) parts.push(`오피스 계절 → ${p.officeSeasonMode}`);
  if (p.officeHideBotNames !== undefined) parts.push(`이름표 ${p.officeHideBotNames ? '숨김' : '표시'}`);
  if (p.officeHideRoomNames !== undefined) parts.push(`호실명 ${p.officeHideRoomNames ? '숨김' : '표시'}`);
  if (p.defaultStartView !== undefined) parts.push(`시작 화면 → ${p.defaultStartView}`);
  if (p.autoListFormat !== undefined) parts.push(`목록 자동 서식 ${p.autoListFormat ? '켜짐' : '꺼짐'}`);
  if (p.language !== undefined) parts.push(`앱 언어 ${p.language === 'ko' ? '한국어' : '영어'}`);
  if (p.terminalFontSize !== undefined) parts.push(`터미널 글자 크기 ${p.terminalFontSize}px`);
  if (p.notifications !== undefined) parts.push('알림 설정 변경');
  if (p.deepResearchMode !== undefined) parts.push(`심층 조사 ${p.deepResearchMode ? '켜짐' : '꺼짐'}`);
  if (p.autoDispatch !== undefined) parts.push(`자동 배정 ${p.autoDispatch ? '켜짐' : '꺼짐'}`);
  if (p.headFailover !== undefined) parts.push('Head 권한대행 설정 변경');
  if (p.awayMode !== undefined) parts.push('자리비움 설정 변경');
  if (p.quotaPollIntervalSec !== undefined) parts.push(`할당량 확인 간격 ${p.quotaPollIntervalSec}초`);
  if (p.quotaTiredMaxPct !== undefined) parts.push(`피곤 기준 ${p.quotaTiredMaxPct}%`);
  if (p.quotaOverheatedMaxPct !== undefined) parts.push(`과열 기준 ${p.quotaOverheatedMaxPct}%`);
  if (p.fallbackPlans !== undefined) parts.push('기본 공식 요금제 변경');
  if (p.planOverrides !== undefined) parts.push('공식 요금제 재지정');
  if (p.claudeCodeMode !== undefined) parts.push(`Claude Code 모드 ${p.claudeCodeMode ? '켜짐' : '꺼짐'}`);

  return parts.length > 0 ? `편의 설정 적용: ${parts.join(', ')}` : '편의 설정 변경 없음';
}

/** 턴별 중복 실행 방지 키. */
export function headUiActionKey(turnId: string): string {
  return `${HEAD_UI_ACTION_STORAGE_KEY}:${turnId}`;
}
