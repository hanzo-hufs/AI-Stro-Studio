/**
 * AI 커스텀 테마 스튜디오(실험실 · 기본 OFF) 3단계 테마팩 스키마 (순수 TS · DOM/IPC 비의존).
 * - 1안: 구조화 디자인 토큰(tokens.css 화이트리스트)
 * - 2안: 안전 검증된 고급 CSS 오버라이드
 * - 3안: UI 배치·밀도·구조 변형(layout)
 */

export type CustomThemeScope = 'global' | 'project';

export type PermissionModeLike = 'plan' | 'ask' | 'proactive' | 'full-access';

export type ThemeSectionId =
  | 'atmosphere'
  | 'accent-state'
  | 'typography'
  | 'chat-cards'
  | 'layout-structure'
  | 'advanced-css';

export type ThemeSectionTier = 1 | 2 | 3;

export interface ThemeStudioSection {
  readonly id: ThemeSectionId;
  readonly labelKo: string;
  readonly descriptionKo: string;
  readonly tier: ThemeSectionTier;
}

/** 6구역 단계별 가이드 메타(1안→2안→3안 순). */
export const THEME_STUDIO_SECTIONS: readonly ThemeStudioSection[] = [
  { id: 'atmosphere', labelKo: '분위기·배경', descriptionKo: '배경·표면·카드 색으로 전체 분위기를 정합니다.', tier: 1 },
  { id: 'accent-state', labelKo: '강조색·상태색', descriptionKo: '강조색과 작업 상태색(진행·완료·경고·오류)을 조정합니다.', tier: 1 },
  { id: 'typography', labelKo: '글꼴·타이포', descriptionKo: 'UI/고정폭 글꼴과 본문 크기·줄 간격을 조정합니다.', tier: 1 },
  { id: 'chat-cards', labelKo: '채팅·카드', descriptionKo: '카드·테두리·모서리 반경을 CSS 오버라이드로 다듬습니다.', tier: 2 },
  { id: 'layout-structure', labelKo: '배치·밀도·구조', descriptionKo: '밀도·사이드바 위치·채팅 스타일·오피스 배경을 바꿉니다.', tier: 3 },
  { id: 'advanced-css', labelKo: '고급 CSS', descriptionKo: '허용된 선택자에 한해 안전 검증된 CSS를 추가합니다.', tier: 2 },
];

/** 커스텀 테마가 숨기거나 제거할 수 없는 현재 앱 필수 구성 요소 13종 식별자. */
export type EssentialUiLandmarkId =
  | 'project-rail'
  | 'dept-sidebar'
  | 'office-view'
  | 'chat-stage'
  | 'chat-composer'
  | 'work-tree'
  | 'confirm-inbox'
  | 'library-preview'
  | 'right-inspector'
  | 'settings-entry'
  | 'estop-control'
  | 'approval-modal'
  | 'theme-emergency-reset';

export interface EssentialUiLandmark {
  readonly id: EssentialUiLandmarkId;
  readonly labelKo: string;
  readonly critical: boolean;
}

/** 필수 UI 구성 요소 정본 목록(커스텀 테마는 배치·시각만 바꾸고 100% 유지해야 한다). */
export const ESSENTIAL_UI_LANDMARKS: readonly EssentialUiLandmark[] = [
  { id: 'project-rail', labelKo: '프로젝트 레일', critical: false },
  { id: 'dept-sidebar', labelKo: '부서 사이드바', critical: false },
  { id: 'office-view', labelKo: '2D 오피스', critical: false },
  { id: 'chat-stage', labelKo: '채팅 무대', critical: false },
  { id: 'chat-composer', labelKo: '메시지 입력창', critical: false },
  { id: 'work-tree', labelKo: '작업 트리', critical: false },
  { id: 'confirm-inbox', labelKo: '통합 컨펌함', critical: false },
  { id: 'library-preview', labelKo: '라이브러리 프리뷰', critical: false },
  { id: 'right-inspector', labelKo: '우측 인스펙터/도움말', critical: false },
  { id: 'settings-entry', labelKo: '환경설정 진입', critical: false },
  { id: 'estop-control', labelKo: 'E-STOP 긴급 정지', critical: true },
  { id: 'approval-modal', labelKo: '승인/OTP 창', critical: true },
  { id: 'theme-emergency-reset', labelKo: '원본 테마 즉시 복구 버튼', critical: true },
];

/** tokens.css에서 테마별로 정의된 색·그림자 변수(화이트리스트). */
export const ALLOWED_THEME_COLOR_KEYS = [
  '--bg-shell',
  '--bg-sidebar',
  '--bg-stage',
  '--bg-card',
  '--bg-elevated',
  '--bg-terminal',
  '--line-hair',
  '--line-strong',
  '--text-primary',
  '--text-secondary',
  '--text-muted',
  '--accent',
  '--accent-text',
  '--accent-soft',
  '--st-run',
  '--st-run-bg',
  '--st-done',
  '--st-done-bg',
  '--st-warn',
  '--st-warn-bg',
  '--st-err',
  '--st-err-bg',
  '--stage-shadow',
] as const;

/** tokens.css의 전역 타이포·반경 변수(화이트리스트). */
export const ALLOWED_GLOBAL_TOKEN_KEYS = [
  '--font-ui',
  '--font-mono',
  '--fs-body',
  '--fs-lg',
  '--lh-body',
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--radius-pill',
] as const;

export const ALLOWED_TOKEN_KEYS = [
  ...ALLOWED_THEME_COLOR_KEYS,
  ...ALLOWED_GLOBAL_TOKEN_KEYS,
] as const;

export type AllowedTokenKey = (typeof ALLOWED_TOKEN_KEYS)[number];

export type CustomThemeTokens = Partial<Record<AllowedTokenKey, string>>;

export type ThemeDensity = 'compact' | 'comfortable' | 'spacious';
export type ThemeSidebarPosition = 'left' | 'right';
export type ThemeChatStyle = 'clean' | 'bubble' | 'card' | 'terminal';
export type ThemeRailStyle = 'icons' | 'pill' | 'minimal';
export type ThemeOfficeBackdrop = 'default' | 'ambient' | 'glass' | 'minimal';

export interface CustomThemeLayout {
  readonly density?: ThemeDensity;
  readonly sidebarPosition?: ThemeSidebarPosition;
  readonly chatStyle?: ThemeChatStyle;
  readonly railStyle?: ThemeRailStyle;
  readonly officeBackdrop?: ThemeOfficeBackdrop;
}

/** 3안 확장: 구역별 배경 이미지·일러스트 슬롯(채팅창·전체 무대·사이드바·2D 오피스). */
export type ThemeBackgroundZone = 'chat' | 'stage' | 'sidebar' | 'office';

export interface ThemeBackgroundZoneMeta {
  readonly id: ThemeBackgroundZone;
  readonly labelKo: string;
  readonly descriptionKo: string;
}

/** 4구역 배경 슬롯 정본 메타(순서 고정). */
export const THEME_BACKGROUND_ZONES: readonly ThemeBackgroundZoneMeta[] = [
  { id: 'chat', labelKo: '채팅창', descriptionKo: '채팅 메시지 영역 뒤에 배경을 깝니다.' },
  { id: 'stage', labelKo: '전체 무대', descriptionKo: '메인 무대 전체 뒤에 배경을 깝니다.' },
  { id: 'sidebar', labelKo: '사이드바', descriptionKo: '부서·프로젝트 사이드바 뒤에 배경을 깝니다.' },
  { id: 'office', labelKo: '2D 오피스', descriptionKo: '2D 오피스 화면 뒤에 배경을 깝니다.' },
];

export type ThemeBackgroundSource = 'preset-svg' | 'ai-svg' | 'local-image' | 'ai-generated-image';
export type ThemeBackgroundFit = 'cover' | 'contain' | 'watermark-br';

export interface ThemeBackgroundLayer {
  readonly source: ThemeBackgroundSource;
  readonly presetId?: string;
  readonly svgMarkup?: string;
  readonly imageDataUrl?: string;
  readonly label?: string;
  readonly opacity: number;
  readonly blurPx: number;
  readonly scrimOpacity: number;
  readonly fit: ThemeBackgroundFit;
}

export type CustomThemeBackgrounds = Partial<Record<ThemeBackgroundZone, ThemeBackgroundLayer>>;

/** 실사 AI 이미지 생성 확장 슬롯: 제공자 식별자(추후 사용자 개인 API 키 어댑터 등록용). */
export type BackgroundImageProviderId = string;

export interface BackgroundImageGenerateRequest {
  readonly zone: ThemeBackgroundZone;
  readonly prompt: string;
  readonly width: number;
  readonly height: number;
  readonly styleHint?: string;
}

export interface BackgroundImageGenerateResult {
  readonly imageDataUrl: string;
  readonly providerId: BackgroundImageProviderId;
  readonly model?: string;
}

/** 실사 AI 이미지 생성 어댑터 계약: 사용자 개인 API 키 필수(과금 0원 기본 상태 유지). */
export interface BackgroundImageProviderAdapter {
  readonly id: BackgroundImageProviderId;
  readonly labelKo: string;
  readonly requiresUserApiKey: true;
  isConfigured(): boolean;
  generate(req: BackgroundImageGenerateRequest): Promise<BackgroundImageGenerateResult>;
}

export type BaseThemeName = 'nocturne' | 'paper';

export interface CustomThemeEnabledTiers {
  readonly tokens: boolean;
  readonly customCss: boolean;
  readonly layout: boolean;
}

export interface CustomThemePack {
  readonly version: 1;
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly baseTheme: BaseThemeName;
  readonly scope: CustomThemeScope;
  readonly projectId?: string;
  readonly tokens: CustomThemeTokens;
  readonly layout: CustomThemeLayout;
  readonly customCss: string;
  readonly enabledTiers: CustomThemeEnabledTiers;
  /** 선택 필드: 4구역 배경 레이어(미지정 시 기존 팩과 100% 동일 동작). */
  readonly backgrounds?: CustomThemeBackgrounds;
  readonly updatedAt: string;
}

export interface CustomThemeStudioState {
  readonly enabled: boolean;
  readonly globalTheme: CustomThemePack | null;
  readonly projectThemes: Readonly<Record<string, CustomThemePack>>;
  readonly history: readonly CustomThemePack[];
}

export const EMPTY_CUSTOM_THEME_STATE: CustomThemeStudioState = {
  enabled: false,
  globalTheme: null,
  projectThemes: {},
  history: [],
};
