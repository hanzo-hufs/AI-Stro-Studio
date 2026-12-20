/**
 * 앱 전역 설정(DEC-44, C-02 `GlobalAppSettings`) 8개 카테고리(TASK-258 · TASK-298 · Q-285:1 · DEC-443) 구성과 기본값·검증(순수 함수).
 * 실제 저장은 메인 프로세스(`settings:global-update`)가 한다. 렌더러는 부분 변경(patch)만 보낸다.
 */

import type { ApiTokenCliId, ApiTokenMode, ApiTokenModesConfig, ComputerUseSettings, GlobalAppSettings } from '../../../contracts/ipc-channels';
import appPackage from '../../../package.json';
import type { ChatPermissionMode } from '../../../contracts/protocol-engine';
import { DEFAULT_HEAD_FAILOVER_SETTINGS } from './failover';
import { DEFAULT_REMOTE_APPROVAL_SETTINGS } from './remote-approval';
import { DEFAULT_PLANS } from './wizard';

/** DEC-51 · TASK-304: 편집 권한 모드 4종(세션 드롭다운·전역 기본 설정 공용). id 4종은 불변, 명칭·설명만 직관화. */
export const PERMISSION_MODE_OPTIONS: readonly { readonly id: ChatPermissionMode; readonly label: string; readonly hint: string }[] = [
  { id: 'proactive', label: 'AI 안전 심사', hint: '하드 치명 6종과 .git·.claude·.codex·.agents·.aws 보호 경로는 항상 차단하고, 모호한 로컬 작업은 사용자 의도와 4대 위험 범주로 2단계 AI 안전 심사가 자동 판별합니다.' },
  { id: 'ask', label: '직접 확인', hint: '모든 파일 편집과 명령 실행을 매번 직접 승인합니다.' },
  { id: 'accept-edits', label: '편집 자동 · 명령 확인', hint: '작업 폴더 일반 코드 편집만 자동 허용하고 보호 경로·비밀 파일과 셸 명령은 확인합니다.' },
  { id: 'plan', label: '읽기 · 계획 전용', hint: '파일 수정이나 명령 실행 없이 조사와 계획만 진행합니다.' },
];

/**
 * TASK-322(DEC-478): 세션·프로젝트 전용 5종(`'full-access'` 포함). 전역 기본 권한 드롭다운은 위 4종만 써서 `'full-access'`를 고를 수 없다.
 * 쉬운 한국어 설명: E-STOP·자리비움 보호 외 모든 명령·파일·Git을 묻지 않고 실행합니다. 전역 기본값으로는 설정할 수 없습니다.
 */
export const SESSION_PERMISSION_MODE_OPTIONS: readonly { readonly id: ChatPermissionMode; readonly label: string; readonly hint: string }[] = [
  ...PERMISSION_MODE_OPTIONS,
  {
    id: 'full-access',
    label: '전체 권한 (위험)',
    hint: 'E-STOP·사용자 클릭 경계만 유지. 자리비움 중에도 자동 허용',
  },
];

/** TASK-322(DEC-478): 권한 모드 표시 이름. `'full-access'`도 `'전체 권한 (위험)'`으로 돌려준다. */
export function permissionModeLabel(mode: ChatPermissionMode): string {
  return (
    SESSION_PERMISSION_MODE_OPTIONS.find((o) => o.id === mode)?.label ??
    PERMISSION_MODE_OPTIONS.find((o) => o.id === mode)?.label ??
    mode
  );
}

export const DEFAULT_PERMISSION_MODE: ChatPermissionMode = 'proactive';

/** TASK-276(C-02 3.2.0 · DEC-463 · Q-290:2): 2단계 AI 안전 분류기 기본값 — 생략 시 ON(true). */
export const DEFAULT_SAFETY_CLASSIFIER_ENABLED = true;

/** 생략·undefined는 기본 ON(true), 명시적 false만 OFF로 본다. */
export function resolveSafetyClassifierEnabled(value?: boolean): boolean {
  return value !== false;
}

/** TASK-287(C-02 3.3.0 · DEC-457 · Q-290:2): Claude Code 실험 Code Mode 기본값 — 생략 시 OFF(false). */
export const DEFAULT_CLAUDE_CODE_MODE = false;

/** 생략·undefined·비불리언 값은 기본 OFF(false), 명시적 true만 ON으로 본다(Claude 전용 실험 기능). */
export function resolveClaudeCodeMode(settings?: Pick<GlobalAppSettings, 'claudeCodeMode'> | null): boolean {
  return settings?.claudeCodeMode === true;
}

export function isPermissionMode(v: unknown): v is ChatPermissionMode {
  return PERMISSION_MODE_OPTIONS.some((o) => o.id === v);
}

export interface ResolvedPermissionMode {
  readonly mode: ChatPermissionMode;
  /** 표시값이 어디서 왔는지: 현재 세션 · 이 프로젝트에 유지된 값 · 전역 기본값 · 내장 기본값. */
  readonly source: 'session' | 'project' | 'global' | 'builtin';
}

/**
 * 세션 권한 드롭다운 표시값(DEC-60): 세션이 알린 값 ?? 프로젝트에 저장된 값 ?? 전역 기본값 ?? 'proactive'.
 * 프로젝트에서 한 번 바꾼 권한이 재접속·새 세션에서도 같은 값으로 보이게 한다.
 */
export function resolvePermissionMode(
  sessionMode: ChatPermissionMode | null | undefined,
  projectMode: ChatPermissionMode | null | undefined,
  globalMode: ChatPermissionMode | null | undefined,
): ResolvedPermissionMode {
  if (sessionMode != null && isPermissionMode(sessionMode)) return { mode: sessionMode, source: 'session' };
  if (projectMode != null && isPermissionMode(projectMode)) return { mode: projectMode, source: 'project' };
  if (globalMode != null && isPermissionMode(globalMode)) return { mode: globalMode, source: 'global' };
  return { mode: DEFAULT_PERMISSION_MODE, source: 'builtin' };
}

/** TASK-461(DEC-545 · Q-359): 설정 진입 스코프 — 좌하단 톱니바퀴('global') vs 프로젝트 사이드바('project'). */
export type SettingsScope = 'global' | 'project';

/** 전역 / 클라이언트 설정 7탭(좌하단 ⚙ 전용 및 project 스코프 하단 그룹 공용). */
export type GlobalSettingsTabId = 'quota' | 'dispatch' | 'security' | 'away' | 'display' | 'system' | 'guide';

/** 프로젝트 전용 설정 6탭(scope === 'project' 상단 그룹 전용). */
export type ProjectSettingsTabId =
  | 'project-general'
  | 'project-discord'
  | 'project-mcp'
  | 'project-backup'
  | 'project-dev'
  | 'project-activity';

/** 설정창 좌측 세로 목차 탭 ID(전역 7탭 + 프로젝트 6탭). */
export type SettingsTabId = GlobalSettingsTabId | ProjectSettingsTabId;

export interface SettingsTabDef {
  readonly id: SettingsTabId;
  readonly label: string;
  /** 좌측 목차 제목 아래 1줄 핵심 키워드 부제 — 클릭 전에도 내부 내용을 한눈에 파악한다. */
  readonly hint: string;
}

export const GLOBAL_SETTINGS_TABS: readonly SettingsTabDef[] = [
  { id: 'quota', label: 'AI 요금제 · API', hint: '6-AI 구독 · 한도 감지 · API 토큰' },
  { id: 'dispatch', label: '배정 · 권한대행', hint: '자동 배정 · 모델 추천 · 딥리서치 · 권한대행' },
  { id: 'security', label: '보안 · 기본 권한', hint: '기본 편집 권한 · AI 안전 심사 · 조작 · 개발자 모드' },
  { id: 'away', label: '자리비움', hint: '화면보호기·잠금 자동 감지 · 유휴 대기' },
  { id: 'display', label: '화면 · 오피스 · 알림', hint: '테마 · 글꼴 · 2D 오피스 · 알림' },
  { id: 'system', label: '시스템 · CLI · 업데이트', hint: 'Claude Code Mode · CLI 진단 · 폴더 · 업데이트' },
  { id: 'guide', label: '사용 가이드', hint: '시작 가이드 · 제품 사용설명서' },
];

export const PROJECT_SETTINGS_TABS: readonly SettingsTabDef[] = [
  { id: 'project-general', label: '프로젝트 일반 · 권한', hint: '프로젝트 경로 · 편집 권한 모드 · 자동 체이닝' },
  { id: 'project-discord', label: '원격 승인 · 디스코드', hint: '디스코드 컨펌함 · OTP · 실시간 Head 대화 · 채널 오버라이드' },
  { id: 'project-mcp', label: 'MCP 도구함', hint: '이 프로젝트 부서별 MCP 서버 연결 · 테스트' },
  { id: 'project-backup', label: '대용량 드라이브 백업', hint: 'Google Drive 프로젝트 자동·수동 백업' },
  { id: 'project-dev', label: '개발자 예외 규칙', hint: '이 프로젝트 예외 규칙 · 실시간 진단 스냅샷' },
  { id: 'project-activity', label: '활동 기록', hint: '프로젝트별 AI 토큰 · 턴 기여도' },
];

/** 기존 import 호환용 별칭(전역 7탭 정본). */
export const SETTINGS_TABS: readonly SettingsTabDef[] = GLOBAL_SETTINGS_TABS;

export function defaultSettingsTab(scope: SettingsScope): SettingsTabId {
  return scope === 'project' ? 'project-general' : 'quota';
}

export function isTabAllowedInScope(tab: SettingsTabId, scope: SettingsScope): boolean {
  if (scope === 'project') {
    return PROJECT_SETTINGS_TABS.some((t) => t.id === tab) || GLOBAL_SETTINGS_TABS.some((t) => t.id === tab);
  }
  return GLOBAL_SETTINGS_TABS.some((t) => t.id === tab);
}

/** TASK-258: 설정 `시스템 · CLI · 업데이트`의 현재 앱 버전 안내 카드용(앱 package.json 단일 원천). */
export const APP_VERSION: string = typeof appPackage.version === 'string' ? appPackage.version : '';
export { formatDisplayVersion } from '../../shared/version';

/** TASK-182(DEC-261 · Q-145:1): API 토큰 사용 3단계 안전 모드 대상 — Claude · Codex · Grok(구독 3종). */
export const API_TOKEN_CLIS: readonly ApiTokenCliId[] = ['claude', 'codex', 'grok'];
export const API_TOKEN_MODE_LABEL: Readonly<Record<ApiTokenMode, string>> = {
  off: '구독만 사용',
  'on-exhausted': '구독 소진 시에만 자동 전환 (권장)',
  always: '항상 API 사용',
};
/** 생략된 항목은 구독 전용('off')으로 본다. */
export function resolveApiTokenModes(modes: ApiTokenModesConfig | undefined): Readonly<Record<ApiTokenCliId, ApiTokenMode>> {
  const pick = (id: ApiTokenCliId): ApiTokenMode => {
    const raw = modes?.[id];
    return raw === 'on-exhausted' || raw === 'always' ? raw : 'off';
  };
  return { claude: pick('claude'), codex: pick('codex'), grok: pick('grok') };
}

/** TASK-186(DEC-264 · Q-147:2) · TASK-322(DEC-312 2단계): Computer Use(화면·마우스·키보드 제어) 대상 AI 5종. 기본값은 전부 꺼짐(false), DeepSeek은 제외. */
export const COMPUTER_USE_CLIS = ['claude', 'codex', 'grok', 'agy', 'copilot'] as const;
export type ComputerUseCliId = (typeof COMPUTER_USE_CLIS)[number];
export interface ResolvedComputerUse {
  readonly claude: boolean;
  readonly codex: boolean;
  readonly grok: boolean;
  readonly agy: boolean;
  readonly copilot: boolean;
}
/** 생략·비불리언 값은 꺼짐(false)으로 본다. */
export function resolveComputerUse(settings: ComputerUseSettings | undefined): ResolvedComputerUse {
  return {
    claude: settings?.claude === true,
    codex: settings?.codex === true,
    grok: settings?.grok === true,
    agy: settings?.agy === true,
    copilot: settings?.copilot === true,
  };
}

/**
 * TASK-221(DEC-324 · Q-229): 오피스 이름표 숨김 2종 해석. 생략·비불리언 값은 false(표시)로 본다.
 */
export interface ResolvedOfficeLabelVisibility {
  readonly botNames: boolean;
  readonly roomNames: boolean;
}
export function resolveOfficeLabelVisibility(settings: Pick<GlobalAppSettings, 'officeHideBotNames' | 'officeHideRoomNames'> | null | undefined): ResolvedOfficeLabelVisibility {
  return { botNames: settings?.officeHideBotNames === true, roomNames: settings?.officeHideRoomNames === true };
}

export const DEFAULT_GLOBAL_SETTINGS: GlobalAppSettings = {
  theme: 'nocturne',
  defaultStartView: 'office',
  officeTimeMode: 'auto',
  officeSeasonMode: 'auto',
  officeHideBotNames: false,
  officeHideRoomNames: false,
  officeAnimation: '2fps',
  autoListFormat: true,
  defaultPermissionMode: DEFAULT_PERMISSION_MODE,
  safetyClassifierEnabled: DEFAULT_SAFETY_CLASSIFIER_ENABLED,
  headFailover: DEFAULT_HEAD_FAILOVER_SETTINGS,
  quotaTiredMaxPct: 30,
  quotaOverheatedMaxPct: 15,
  allowAutoRecommendHighCost: false,
  fallbackPlans: DEFAULT_PLANS,
  notifications: { onApproval: true, onReportComplete: true, onQuotaAlert: true },
  defaultProjectsDir: 'C:\\Dev',
  terminalFontSize: 13,
  remoteApproval: DEFAULT_REMOTE_APPROVAL_SETTINGS,
  apiTokenModes: { claude: 'off', codex: 'off', grok: 'off' },
  computerUse: { claude: false, codex: false, grok: false, agy: false, copilot: false },
};

export function mergeSettings(current: GlobalAppSettings, patch: Partial<GlobalAppSettings>): GlobalAppSettings {
  return {
    ...current,
    ...patch,
    notifications: { ...current.notifications, ...(patch.notifications ?? {}) },
    remoteApproval: patch.remoteApproval
      ? { ...(current.remoteApproval ?? DEFAULT_REMOTE_APPROVAL_SETTINGS), ...patch.remoteApproval }
      : (current.remoteApproval ?? DEFAULT_REMOTE_APPROVAL_SETTINGS),
    apiTokenModes: patch.apiTokenModes
      ? { ...(current.apiTokenModes ?? {}), ...patch.apiTokenModes }
      : current.apiTokenModes,
    computerUse: patch.computerUse
      ? { ...(current.computerUse ?? {}), ...patch.computerUse }
      : current.computerUse,
  };
}

export type ThresholdResult =
  | { readonly ok: true; readonly quotaTiredMaxPct: number; readonly quotaOverheatedMaxPct: number }
  | { readonly ok: false; readonly error: string };

/** 1 ≤ 고열 < 피곤 ≤ 99 (정수). */
export function normalizeThresholds(tired: number, overheated: number): ThresholdResult {
  if (!Number.isFinite(tired) || !Number.isFinite(overheated)) return { ok: false, error: '숫자를 입력해 주세요.' };
  const t = Math.round(tired);
  const o = Math.round(overheated);
  if (o < 1) return { ok: false, error: '고열 경계는 1% 이상이어야 합니다.' };
  if (t > 99) return { ok: false, error: '피곤 경계는 99% 이하여야 합니다.' };
  if (o >= t) return { ok: false, error: '고열 경계는 피곤 경계보다 작아야 합니다.' };
  return { ok: true, quotaTiredMaxPct: t, quotaOverheatedMaxPct: o };
}

export const TERMINAL_FONT_RANGE = { min: 10, max: 24 } as const;

export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_GLOBAL_SETTINGS.terminalFontSize;
  return Math.min(TERMINAL_FONT_RANGE.max, Math.max(TERMINAL_FONT_RANGE.min, Math.round(size)));
}

/** TASK-322: 릴리스 노트 링크 열기 허용 판정 — `https://github.com/` 접두사 URL만 허용한다. */
export function isAllowedReleaseUrl(url: string): boolean {
  return typeof url === 'string' && url.startsWith('https://github.com/') && !/\s/.test(url);
}
