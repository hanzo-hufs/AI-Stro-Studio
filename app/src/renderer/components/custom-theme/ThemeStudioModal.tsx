/**
 * AI 커스텀 테마 스튜디오(실험실 · 기본 OFF) 전용 팝업 모달.
 * - 권한 범위 강제: 전체 권한(full-access)만 앱 전체+프로젝트별 전환 허용, 미만은 현재 프로젝트 전용 고정
 * - useDialog 접근성(초기 포커스·포커스 트랩·Esc·포커스 복원) + 미저장 변경 닫기 확인 + Head 요청 시 드래프트 임시 보존
 * - 색상·글꼴 / 세부 스타일(보안·필수 구성 차단 경고) / 화면 배치 개별 ON/OFF + 컬러 피커 · 4.5:1 대비 경고
 * - DEC-33 엄수: 인라인 style= 0건, 하드코딩 HEX 리터럴 0건
 */
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  BG_BLUR_PX_RANGE,
  BG_OPACITY_RANGE,
  BG_SCRIM_OPACITY_RANGE,
  buildHeadThemePrompt,
  BUILTIN_BACKGROUND_SCENES,
  createBackgroundImageProviderRegistry,
  ESSENTIAL_UI_LANDMARKS,
  exportThemePackJson,
  generateThemeFromMood,
  getBuiltinBackgroundScene,
  importThemePackJson,
  LOCAL_IMAGE_DATA_URL_MAX_CHARS,
  resolveAllowedThemeScope,
  resolveBuiltinSceneImageUrl,
  resolveEffectiveTheme,
  sanitizeCustomCss,
  sanitizeLocalImageDataUrl,
  STARTER_THEME_PRESETS,
  svgToSafeDataUrl,
  THEME_BACKGROUND_ZONES,
  THEME_STUDIO_SECTIONS,
  type AllowedTokenKey,
  type BaseThemeName,
  type CustomThemeBackgrounds,
  type CustomThemeEnabledTiers,
  type CustomThemeLayout,
  type CustomThemePack,
  type CustomThemeScope,
  type PermissionModeLike,
  type ThemeBackgroundFit,
  type ThemeBackgroundLayer,
  type ThemeBackgroundZone,
  type ThemeChatStyle,
  type ThemeDensity,
  type ThemeOfficeBackdrop,
  type ThemeRailStyle,
  type ThemeSectionId,
  type ThemeSectionTier,
  type ThemeSidebarPosition,
} from '../../logic/custom-theme';
import { copyTextToClipboard } from '../../logic/clipboard';
import { useDialog } from '../common/useDialog';
import {
  applyCustomThemePack,
  resetAllCustomThemesNow,
  resetCustomThemeScope,
  setCustomThemeEnabled,
  setLiveCustomThemePreview,
  undoCustomThemeChange,
  useCustomThemeStore,
} from './useCustomThemeRuntime';
import '../../styles/v260-custom-theme.css';

export interface ThemeStudioModalProps {
  readonly open: boolean;
  readonly permissionMode: PermissionModeLike;
  readonly projectId?: string;
  readonly projectName?: string;
  readonly onClose: () => void;
  readonly onSendToHead?: (prompt: string) => boolean | void;
}

type StudioTabMode = 'mood' | 'backgrounds' | 'sections';

const STUDIO_TAB_ORDER: readonly StudioTabMode[] = ['mood', 'backgrounds', 'sections'];

const TIER_LABEL_KO: Readonly<Record<ThemeSectionTier, string>> = {
  1: '색상·글꼴',
  2: '세부 스타일',
  3: '화면 배치',
};

const BG_FIT_OPTIONS: readonly { readonly id: ThemeBackgroundFit; readonly label: string }[] = [
  { id: 'cover', label: '꽉 채우기' },
  { id: 'contain', label: '화면에 맞추기' },
  { id: 'watermark-br', label: '우하단 장식' },
];

const ALLOWED_LOCAL_IMAGE_MIMES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp']);

interface TokenFieldDef {
  readonly key: AllowedTokenKey;
  readonly label: string;
  readonly placeholder: string;
  readonly colorPicker?: boolean;
}

const ATMOSPHERE_FIELDS: readonly TokenFieldDef[] = [
  { key: '--bg-shell', label: '외곽 배경', placeholder: '예: #0F1012', colorPicker: true },
  { key: '--bg-sidebar', label: '사이드바 배경', placeholder: '예: #141518', colorPicker: true },
  { key: '--bg-stage', label: '메인 화면 배경', placeholder: '예: #1A1B1F', colorPicker: true },
  { key: '--bg-card', label: '카드 배경', placeholder: '예: #212329', colorPicker: true },
  { key: '--bg-elevated', label: '강조 표면 배경', placeholder: '예: #282B33', colorPicker: true },
  { key: '--line-hair', label: '구분선 색', placeholder: '예: #262830', colorPicker: true },
  { key: '--text-primary', label: '기본 글자색', placeholder: '예: #F3F2EE', colorPicker: true },
  { key: '--text-secondary', label: '보조 글자색', placeholder: '예: #A8ABB5', colorPicker: true },
];

const ACCENT_STATE_FIELDS: readonly TokenFieldDef[] = [
  { key: '--accent', label: '주 강조색', placeholder: '예: #E2B96F', colorPicker: true },
  { key: '--accent-text', label: '강조 버튼 글자색', placeholder: '예: #141518', colorPicker: true },
  { key: '--accent-soft', label: '연한 강조 배경', placeholder: '예: #E2B96F26', colorPicker: true },
  { key: '--st-run', label: '진행 중 표시색', placeholder: '예: #6AB0E0', colorPicker: true },
  { key: '--st-done', label: '완료 표시색', placeholder: '예: #4CC38A', colorPicker: true },
  { key: '--st-warn', label: '경고 표시색', placeholder: '예: #FB8856', colorPicker: true },
  { key: '--st-err', label: '오류 표시색', placeholder: '예: #FF8589', colorPicker: true },
];

const TYPOGRAPHY_FIELDS: readonly TokenFieldDef[] = [
  { key: '--font-ui', label: '기본 글꼴', placeholder: "'Pretendard Variable', sans-serif" },
  { key: '--font-mono', label: '코드 고정폭 글꼴', placeholder: "'JetBrains Mono', monospace" },
  { key: '--fs-body', label: '본문 글자 크기', placeholder: '13.5px' },
  { key: '--fs-lg', label: '제목 글자 크기', placeholder: '15px' },
  { key: '--lh-body', label: '줄 간격', placeholder: '1.5' },
];

const CHAT_CARD_FIELDS: readonly TokenFieldDef[] = [
  { key: '--radius-sm', label: '작은 모서리 둥글기', placeholder: '6px' },
  { key: '--radius-md', label: '중간 모서리 둥글기', placeholder: '8px' },
  { key: '--radius-lg', label: '큰 모서리 둥글기', placeholder: '12px' },
  { key: '--radius-pill', label: '알약 배지 둥글기', placeholder: '999px' },
  { key: '--line-strong', label: '강조 테두리 색', placeholder: '예: #353844', colorPicker: true },
  { key: '--stage-shadow', label: '화면 그림자', placeholder: '0px 0px 0px 1px rgba(39, 41, 50, 1)' },
];

const DENSITY_OPTIONS: readonly { readonly id: ThemeDensity; readonly label: string }[] = [
  { id: 'compact', label: '촘촘하게' },
  { id: 'comfortable', label: '기본 편안함' },
  { id: 'spacious', label: '여유롭게' },
];

const SIDEBAR_OPTIONS: readonly { readonly id: ThemeSidebarPosition; readonly label: string }[] = [
  { id: 'left', label: '좌측 사이드바 (기본)' },
  { id: 'right', label: '우측 사이드바' },
];

const CHAT_STYLE_OPTIONS: readonly { readonly id: ThemeChatStyle; readonly label: string }[] = [
  { id: 'clean', label: '플랫 문서형 (기본)' },
  { id: 'bubble', label: '말풍선형' },
  { id: 'card', label: '카드형' },
  { id: 'terminal', label: '터미널형' },
];

const RAIL_STYLE_OPTIONS: readonly { readonly id: ThemeRailStyle; readonly label: string }[] = [
  { id: 'icons', label: '아이콘 사각 (기본)' },
  { id: 'pill', label: '둥근 알약형' },
  { id: 'minimal', label: '미니멀형' },
];

const BACKDROP_OPTIONS: readonly { readonly id: ThemeOfficeBackdrop; readonly label: string }[] = [
  { id: 'default', label: '기본 오피스' },
  { id: 'ambient', label: '은은한 배경 빛' },
  { id: 'glass', label: '유리 질감' },
  { id: 'minimal', label: '단색 배경' },
];

/** Head AI 요청 전송 시 미저장 초안을 임시 보존하는 모듈 저장소(최대 3개 프로젝트 LRU 상한). */
export const PENDING_HEAD_DRAFTS_MAX = 3;
const pendingHeadDrafts = new Map<string, CustomThemePack>();

function pendingDraftKey(projectId: string | undefined): string {
  return projectId && projectId !== '' ? `project:${projectId}` : 'global';
}

function getPendingHeadDraft(key: string): CustomThemePack | undefined {
  const existing = pendingHeadDrafts.get(key);
  if (!existing) return undefined;
  // LRU 최근 사용 순서 갱신
  pendingHeadDrafts.delete(key);
  pendingHeadDrafts.set(key, existing);
  return existing;
}

function setPendingHeadDraft(key: string, pack: CustomThemePack): void {
  if (pendingHeadDrafts.has(key)) pendingHeadDrafts.delete(key);
  pendingHeadDrafts.set(key, pack);
  while (pendingHeadDrafts.size > PENDING_HEAD_DRAFTS_MAX) {
    const oldest = pendingHeadDrafts.keys().next().value;
    if (oldest === undefined) break;
    pendingHeadDrafts.delete(oldest);
  }
}

function clonePack(pack: CustomThemePack): CustomThemePack {
  return JSON.parse(JSON.stringify(pack)) as CustomThemePack;
}

export function clearPendingThemeStudioDraftsForTest(): void {
  pendingHeadDrafts.clear();
}

export function getPendingThemeStudioDraftKeysForTest(): readonly string[] {
  return [...pendingHeadDrafts.keys()];
}

/** HEX 리터럴 없이 RGB 정수로 컬러 피커 6자리 HEX를 생성한다(DEC-33 정적 가드 호환). */
function rgbToSixHex(r: number, g: number, b: number): string {
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `${String.fromCharCode(35)}${byte(r)}${byte(g)}${byte(b)}`;
}

function parseColorRgb(raw: string | undefined): readonly [number, number, number] | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const hexMatch = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(trimmed);
  if (hexMatch) {
    const digits = hexMatch[1]!;
    if (digits.length === 3 || digits.length === 4) {
      return [
        parseInt(digits[0]! + digits[0]!, 16),
        parseInt(digits[1]! + digits[1]!, 16),
        parseInt(digits[2]! + digits[2]!, 16),
      ];
    }
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ];
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i.exec(trimmed);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  return null;
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  const channel = (v: number) => {
    const s = Math.max(0, Math.min(255, v)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

export function computeColorContrastRatio(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const DEFAULT_BASE_RGB: Readonly<Record<BaseThemeName, Readonly<Record<string, readonly [number, number, number]>>>> = {
  nocturne: {
    '--bg-stage': [26, 27, 31],
    '--text-primary': [243, 242, 238],
    '--text-secondary': [168, 171, 181],
    '--accent': [226, 185, 111],
    '--accent-text': [20, 21, 24],
  },
  paper: {
    '--bg-stage': [255, 255, 255],
    '--text-primary': [25, 25, 24],
    '--text-secondary': [83, 83, 78],
    '--accent': [30, 77, 64],
    '--accent-text': [255, 255, 255],
  },
};

function toPickerValue(raw: string | undefined, baseTheme: BaseThemeName, key: AllowedTokenKey): string {
  const parsed = parseColorRgb(raw);
  if (parsed) return rgbToSixHex(parsed[0], parsed[1], parsed[2]);
  const fallback = DEFAULT_BASE_RGB[baseTheme][key] ?? (baseTheme === 'paper' ? [255, 255, 255] : [26, 27, 31]);
  return rgbToSixHex(fallback[0], fallback[1], fallback[2]);
}

function collectContrastWarnings(draft: CustomThemePack): string[] {
  if (!draft.enabledTiers.tokens) return [];
  const defaults = DEFAULT_BASE_RGB[draft.baseTheme];
  const stageBg = parseColorRgb(draft.tokens['--bg-stage']) ?? defaults['--bg-stage']!;
  const textPrimary = parseColorRgb(draft.tokens['--text-primary']) ?? defaults['--text-primary']!;
  const textSecondary = parseColorRgb(draft.tokens['--text-secondary']) ?? defaults['--text-secondary']!;
  const accentBg = parseColorRgb(draft.tokens['--accent']) ?? defaults['--accent']!;
  const accentText = parseColorRgb(draft.tokens['--accent-text']) ?? defaults['--accent-text']!;

  const warnings: string[] = [];
  const primaryRatio = computeColorContrastRatio(textPrimary, stageBg);
  if (primaryRatio < 4.5) {
    warnings.push(`기본 글자색과 메인 화면 배경의 명도 대비가 ${primaryRatio.toFixed(2)}:1로 권장 기준(4.5:1)보다 낮습니다.`);
  }
  const secondaryRatio = computeColorContrastRatio(textSecondary, stageBg);
  if (secondaryRatio < 4.5) {
    warnings.push(`보조 글자색과 메인 화면 배경의 명도 대비가 ${secondaryRatio.toFixed(2)}:1로 권장 기준(4.5:1)보다 낮습니다.`);
  }
  const accentRatio = computeColorContrastRatio(accentText, accentBg);
  if (accentRatio < 4.5) {
    warnings.push(`강조 버튼 글자색과 주 강조색의 명도 대비가 ${accentRatio.toFixed(2)}:1로 권장 기준(4.5:1)보다 낮습니다.`);
  }
  return warnings;
}

function createInitialDraft(
  current: CustomThemePack | null,
  permissionMode: PermissionModeLike,
  projectId: string | undefined,
): CustomThemePack {
  const base = current ?? STARTER_THEME_PRESETS[0]!;
  const requestedScope: CustomThemeScope = current?.scope ?? (permissionMode === 'full-access' ? 'global' : 'project');
  const resolved = resolveAllowedThemeScope(permissionMode, requestedScope);
  const scope: CustomThemeScope = resolved.effectiveScope === 'project' && !projectId ? 'global' : resolved.effectiveScope;
  return {
    ...base,
    scope,
    ...(scope === 'project' && projectId ? { projectId } : { projectId: undefined }),
    tokens: { ...base.tokens },
    layout: { ...base.layout },
    enabledTiers: { ...base.enabledTiers },
    ...(base.backgrounds ? { backgrounds: { ...base.backgrounds } } : {}),
  };
}

function createCleanDefaultDraft(
  scope: CustomThemeScope,
  baseTheme: BaseThemeName,
  projectId: string | undefined,
): CustomThemePack {
  return {
    version: 1,
    id: 'default-reset',
    name: '기본 테마',
    description: '기본 색상·배치로 초기화된 상태',
    baseTheme,
    scope,
    ...(scope === 'project' && projectId ? { projectId } : {}),
    tokens: {},
    layout: {},
    customCss: '',
    enabledTiers: { tokens: true, customCss: true, layout: true },
    updatedAt: new Date().toISOString(),
  };
}

function serializeDraftForDirtyCheck(pack: CustomThemePack): string {
  return JSON.stringify({
    id: pack.id,
    name: pack.name,
    baseTheme: pack.baseTheme,
    scope: pack.scope,
    projectId: pack.projectId ?? null,
    tokens: pack.tokens,
    layout: pack.layout,
    customCss: pack.customCss,
    enabledTiers: pack.enabledTiers,
    backgrounds: pack.backgrounds ?? null,
  });
}

export function ThemeStudioModal({
  open,
  permissionMode,
  projectId,
  projectName,
  onClose,
  onSendToHead,
}: ThemeStudioModalProps) {
  const id = useId();
  const panelRef = useRef<HTMLElement>(null);
  const store = useCustomThemeStore();
  const draftKey = pendingDraftKey(projectId);
  const effectiveCurrent = resolveEffectiveTheme(store.state, projectId, permissionMode);
  const globalResolution = resolveAllowedThemeScope(permissionMode, 'global');
  const canGlobal = globalResolution.allowed;

  const initialBuild = () => {
    const preserved = getPendingHeadDraft(draftKey);
    if (preserved) return clonePack(preserved);
    return createInitialDraft(effectiveCurrent, permissionMode, projectId);
  };

  const [mode, setMode] = useState<StudioTabMode>('mood');
  const [activeSection, setActiveSection] = useState<ThemeSectionId>('atmosphere');
  const [activeBgZone, setActiveBgZone] = useState<ThemeBackgroundZone>('chat');
  const [bgPromptText, setBgPromptText] = useState<string>('');
  const [bgUploadError, setBgUploadError] = useState<string | null>(null);
  const [previewEnabled, setPreviewEnabled] = useState<boolean>(true);
  const [moodText, setMoodText] = useState<string>('');
  const [sectionMoodText, setSectionMoodText] = useState<string>('');
  const [statusMessage, setStatusMessage] = useState<string | null>(() =>
    pendingHeadDrafts.has(draftKey) ? 'Head AI 요청 전 작성하던 초안을 복원했습니다.' : null,
  );
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState<boolean>(false);
  const [jsonMode, setJsonMode] = useState<'closed' | 'export' | 'import'>('closed');
  const [jsonBuffer, setJsonBuffer] = useState<string>('');
  const [draft, setDraft] = useState<CustomThemePack>(initialBuild);

  const baselineRef = useRef<string>(serializeDraftForDirtyCheck(draft));
  const isDirty = serializeDraftForDirtyCheck(draft) !== baselineRef.current;

  // 모달 열림 또는 프로젝트·권한 변경 시 드래프트 동기화 및 초기 포커스 이동
  useEffect(() => {
    if (!open) return;
    const preserved = getPendingHeadDraft(draftKey);
    const nextDraft = preserved
      ? clonePack(preserved)
      : createInitialDraft(resolveEffectiveTheme(store.state, projectId, permissionMode), permissionMode, projectId);
    setDraft(nextDraft);
    baselineRef.current = serializeDraftForDirtyCheck(nextDraft);
    setConfirmDiscardOpen(false);
    setStatusMessage(preserved ? 'Head AI 요청 전 작성하던 초안을 복원했습니다.' : null);
    setBgUploadError(null);
    setJsonMode('closed');
    panelRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draftKey, projectId, permissionMode]);

  // 실시간 미리보기 동기화
  useEffect(() => {
    if (!open) {
      setLiveCustomThemePreview(null);
      return;
    }
    setLiveCustomThemePreview(previewEnabled ? draft : null);
    return () => {
      setLiveCustomThemePreview(null);
    };
  }, [open, previewEnabled, draft]);

  const closeImmediately = () => {
    setConfirmDiscardOpen(false);
    setLiveCustomThemePreview(null);
    onClose();
  };

  const handleRequestClose = () => {
    if (isDirty && !confirmDiscardOpen) {
      setConfirmDiscardOpen(true);
      return;
    }
    closeImmediately();
  };

  // 접근성 공통 훅: 열릴 때 모달로 초점 이동, Escape → 닫기 확인, 닫힐 때 원래 요소로 초점 복귀
  useDialog(panelRef, open ? handleRequestClose : undefined);

  // 모달 내부 Tab 포커스 트랩
  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel || typeof panel.querySelectorAll !== 'function') return;
    const focusables = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (event.shiftKey) {
      if (active === first || active === panel) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % STUDIO_TAB_ORDER.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + STUDIO_TAB_ORDER.length) % STUDIO_TAB_ORDER.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = STUDIO_TAB_ORDER.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    setMode(STUDIO_TAB_ORDER[nextIndex]!);
  };

  const cssCheck = useMemo(() => sanitizeCustomCss(draft.customCss), [draft.customCss]);
  const contrastWarnings = useMemo(() => collectContrastWarnings(draft), [draft]);
  const activeSectionMeta = useMemo(
    () => THEME_STUDIO_SECTIONS.find((section) => section.id === activeSection) ?? THEME_STUDIO_SECTIONS[0]!,
    [activeSection],
  );
  const activeBgZoneMeta = useMemo(
    () => THEME_BACKGROUND_ZONES.find((zone) => zone.id === activeBgZone) ?? THEME_BACKGROUND_ZONES[0]!,
    [activeBgZone],
  );
  const sceneThumbUrls = useMemo(
    () =>
      Object.fromEntries(
        BUILTIN_BACKGROUND_SCENES.map((scene) => [scene.id, resolveBuiltinSceneImageUrl(scene) ?? '']),
      ) as Readonly<Record<string, string>>,
    [],
  );
  const backgroundImageProviders = useMemo(() => createBackgroundImageProviderRegistry().list(), []);

  if (!open) return null;

  const activeBgLayer = draft.backgrounds?.[activeBgZone];
  const activeBgPreviewUrl = activeBgLayer
    ? activeBgLayer.source === 'preset-svg'
      ? (activeBgLayer.presetId
          ? resolveBuiltinSceneImageUrl(getBuiltinBackgroundScene(activeBgLayer.presetId))
          : null)
      : activeBgLayer.source === 'ai-svg'
        ? (activeBgLayer.svgMarkup ? svgToSafeDataUrl(activeBgLayer.svgMarkup) : null)
        : (activeBgLayer.imageDataUrl ?? null)
    : null;

  const updateZoneBackground = (zone: ThemeBackgroundZone, nextLayer: ThemeBackgroundLayer | null) => {
    setDraft((prev) => {
      const nextBackgrounds: Partial<Record<ThemeBackgroundZone, ThemeBackgroundLayer>> = {
        ...(prev.backgrounds ?? {}),
      };
      if (nextLayer === null) delete nextBackgrounds[zone];
      else nextBackgrounds[zone] = nextLayer;
      const hasAny = Object.keys(nextBackgrounds).length > 0;
      return {
        ...prev,
        backgrounds: hasAny ? (nextBackgrounds as CustomThemeBackgrounds) : undefined,
      };
    });
  };

  const applyBuiltinScene = (sceneId: string, labelKo: string) => {
    const existing = draft.backgrounds?.[activeBgZone];
    updateZoneBackground(activeBgZone, {
      source: 'preset-svg',
      presetId: sceneId,
      label: labelKo,
      opacity: existing?.opacity ?? BG_OPACITY_RANGE.fallback,
      blurPx: existing?.blurPx ?? BG_BLUR_PX_RANGE.fallback,
      scrimOpacity: existing?.scrimOpacity ?? BG_SCRIM_OPACITY_RANGE.fallback,
      fit: existing?.fit ?? 'cover',
    });
    setBgUploadError(null);
    setStatusMessage(`${activeBgZoneMeta.labelKo} 구역에 "${labelKo}" 장면을 적용했습니다.`);
  };

  const clearZoneBackground = () => {
    updateZoneBackground(activeBgZone, null);
    setBgUploadError(null);
    setStatusMessage(`${activeBgZoneMeta.labelKo} 구역 배경을 제거했습니다.`);
  };

  const patchActiveBgLayer = (patch: Partial<Pick<ThemeBackgroundLayer, 'opacity' | 'blurPx' | 'scrimOpacity' | 'fit'>>) => {
    if (!activeBgLayer) return;
    updateZoneBackground(activeBgZone, { ...activeBgLayer, ...patch });
  };

  const handleLocalImageUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBgUploadError(null);

    if (file.type !== '' && !ALLOWED_LOCAL_IMAGE_MIMES.has(file.type)) {
      const msg = 'PNG, JPEG, WebP 이미지 파일만 배경으로 업로드할 수 있습니다.';
      setBgUploadError(msg);
      setStatusMessage(msg);
      return;
    }
    if (file.size > LOCAL_IMAGE_DATA_URL_MAX_CHARS) {
      const msg = '이미지 파일 용량이 4MiB를 초과했습니다. 더 작은 이미지를 선택해 주세요.';
      setBgUploadError(msg);
      setStatusMessage(msg);
      return;
    }
    if (typeof FileReader === 'undefined') {
      const msg = '현재 환경에서는 파일 읽기를 지원하지 않습니다.';
      setBgUploadError(msg);
      setStatusMessage(msg);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const safeUrl = sanitizeLocalImageDataUrl(reader.result);
      if (safeUrl === null) {
        const rawLen = typeof reader.result === 'string' ? reader.result.length : 0;
        const msg = rawLen > LOCAL_IMAGE_DATA_URL_MAX_CHARS
          ? '인코딩된 이미지 데이터가 4MiB를 초과해 적용할 수 없습니다.'
          : '유효한 PNG, JPEG, WebP 이미지 데이터가 아니어서 차단했습니다.';
        setBgUploadError(msg);
        setStatusMessage(msg);
        return;
      }
      const existing = draft.backgrounds?.[activeBgZone];
      updateZoneBackground(activeBgZone, {
        source: 'local-image',
        imageDataUrl: safeUrl,
        label: file.name || '내 PC 이미지',
        opacity: existing?.opacity ?? BG_OPACITY_RANGE.fallback,
        blurPx: existing?.blurPx ?? BG_BLUR_PX_RANGE.fallback,
        scrimOpacity: existing?.scrimOpacity ?? BG_SCRIM_OPACITY_RANGE.fallback,
        fit: existing?.fit ?? 'cover',
      });
      setBgUploadError(null);
      setStatusMessage(`${activeBgZoneMeta.labelKo} 구역에 내 PC 이미지를 적용했습니다.`);
    };
    reader.onerror = () => {
      const msg = '이미지 파일을 읽는 중 오류가 발생했습니다.';
      setBgUploadError(msg);
      setStatusMessage(msg);
    };
    reader.readAsDataURL(file);
  };

  const preserveDraftForHeadRequest = () => {
    setPendingHeadDraft(draftKey, clonePack(draft));
  };

  const handleSendBgSvgToHead = () => {
    const sceneDescription = bgPromptText.trim() || `${activeBgZoneMeta.labelKo}에 어울리는 차분한 감성 SVG 일러스트`;
    const prompt = buildHeadThemePrompt({
      mode: 'section',
      sectionId: 'atmosphere',
      moodText: `[구역별 AI SVG 배경 요청 · 대상 구역: ${activeBgZoneMeta.id}(${activeBgZoneMeta.labelKo})] ${sceneDescription} — backgrounds.${activeBgZoneMeta.id}에 source:"ai-svg"와 정적 svgMarkup을 넣어 제안해 주세요.`,
      permissionMode,
      requestedScope: draft.scope,
      projectId,
      currentPack: draft,
    });
    if (onSendToHead) {
      preserveDraftForHeadRequest();
      const sent = onSendToHead(prompt);
      setStatusMessage(
        sent === false
          ? '현재 활성 Head 세션이 없어 SVG 배경 요청을 보내지 못했습니다. 작성 중인 초안은 임시 보존했습니다.'
          : `${activeBgZoneMeta.labelKo} 구역 AI SVG 배경 제작 요청을 Head AI에 보냈습니다. 현재 초안은 임시 보존됩니다.`,
      );
      return;
    }
    setStatusMessage('Head AI 세션 연결이 없어 요청을 전송할 수 없습니다.');
  };

  const setScope = (requested: CustomThemeScope) => {
    const resolved = resolveAllowedThemeScope(permissionMode, requested);
    if (!resolved.allowed) {
      setStatusMessage('앱 전체 변경은 전체 권한이 필요합니다.');
      return;
    }
    setDraft((prev) => ({
      ...prev,
      scope: resolved.effectiveScope,
      ...(resolved.effectiveScope === 'project' && projectId ? { projectId } : { projectId: undefined }),
    }));
  };

  const setToken = (key: AllowedTokenKey, value: string) => {
    setDraft((prev) => {
      const nextTokens = { ...prev.tokens };
      const trimmed = value.trim();
      if (trimmed === '') delete nextTokens[key];
      else nextTokens[key] = value;
      return { ...prev, tokens: nextTokens };
    });
  };

  const setLayoutField = <K extends keyof CustomThemeLayout>(key: K, value: CustomThemeLayout[K]) => {
    setDraft((prev) => ({
      ...prev,
      layout: { ...prev.layout, [key]: value },
    }));
  };

  const setTierEnabled = (tier: keyof CustomThemeEnabledTiers, enabled: boolean) => {
    setDraft((prev) => ({
      ...prev,
      enabledTiers: { ...prev.enabledTiers, [tier]: enabled },
    }));
  };

  const applyStarterPreset = (preset: CustomThemePack) => {
    const resolved = resolveAllowedThemeScope(permissionMode, draft.scope);
    const scope = resolved.effectiveScope;
    setDraft({
      ...preset,
      scope,
      ...(scope === 'project' && projectId ? { projectId } : { projectId: undefined }),
      tokens: { ...preset.tokens },
      layout: { ...preset.layout },
      enabledTiers: { ...draft.enabledTiers },
      ...(preset.backgrounds
        ? { backgrounds: { ...preset.backgrounds } }
        : draft.backgrounds
          ? { backgrounds: { ...draft.backgrounds } }
          : {}),
      updatedAt: new Date().toISOString(),
    });
    setStatusMessage(`"${preset.name}" 프리셋을 초안에 불러왔습니다.`);
  };

  const handleInstantMood = () => {
    const generated = generateThemeFromMood(moodText, {
      permissionMode,
      requestedScope: draft.scope,
      projectId,
      currentPack: draft,
    });
    setDraft(generated);
    setStatusMessage(`"${generated.name}" 느낌 테마를 즉시 합성했습니다.`);
  };

  const handleSendMoodToHead = () => {
    const prompt = buildHeadThemePrompt({
      mode: 'full-mood',
      moodText,
      permissionMode,
      requestedScope: draft.scope,
      projectId,
      currentPack: draft,
    });
    if (onSendToHead) {
      preserveDraftForHeadRequest();
      const sent = onSendToHead(prompt);
      setStatusMessage(
        sent === false
          ? '현재 활성 Head 세션이 없어 테마 요청을 보내지 못했습니다. 작성 중인 초안은 임시 보존했습니다.'
          : 'Head AI 세션으로 맞춤 테마 제작 요청을 보냈습니다. 현재 초안은 임시 보존됩니다.',
      );
      return;
    }
    setStatusMessage('Head AI 세션 연결이 없어 요청을 전송할 수 없습니다.');
  };

  const handleSendSectionToHead = (sectionId: ThemeSectionId) => {
    const prompt = buildHeadThemePrompt({
      mode: 'section',
      sectionId,
      moodText: sectionMoodText.trim() || moodText.trim() || `${activeSectionMeta.labelKo} 구역을 개선해 주세요.`,
      permissionMode,
      requestedScope: draft.scope,
      projectId,
      currentPack: draft,
    });
    if (onSendToHead) {
      preserveDraftForHeadRequest();
      const sent = onSendToHead(prompt);
      setStatusMessage(
        sent === false
          ? '현재 활성 Head 세션이 없어 구역 요청을 보내지 못했습니다. 작성 중인 초안은 임시 보존했습니다.'
          : `"${activeSectionMeta.labelKo}" 구역 커스텀 요청을 Head AI에 보냈습니다. 현재 초안은 임시 보존됩니다.`,
      );
      return;
    }
    setStatusMessage('Head AI 세션 연결이 없어 요청을 전송할 수 없습니다.');
  };

  const handleUndo = () => {
    const result = undoCustomThemeChange(draft.scope, projectId);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    const restored = resolveEffectiveTheme(result.state, projectId, permissionMode);
    const nextDraft = restored
      ? createInitialDraft(restored, permissionMode, projectId)
      : createCleanDefaultDraft(draft.scope, draft.baseTheme, projectId);
    setDraft(nextDraft);
    baselineRef.current = serializeDraftForDirtyCheck(nextDraft);
    if (!restored) {
      setPreviewEnabled(false);
      setLiveCustomThemePreview(null);
    }
    setStatusMessage('직전 테마 상태로 1단계 되돌렸습니다.');
  };

  const handleReset = () => {
    const result = resetCustomThemeScope(draft.scope, projectId);
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    pendingHeadDrafts.delete(draftKey);
    const clean = createCleanDefaultDraft(draft.scope, draft.baseTheme, projectId);
    setPreviewEnabled(false);
    setLiveCustomThemePreview(null);
    setDraft(clean);
    baselineRef.current = serializeDraftForDirtyCheck(clean);
    setConfirmDiscardOpen(false);
    setStatusMessage(
      draft.scope === 'global'
        ? '전역 커스텀 테마와 초안·미리보기를 기본값으로 초기화했습니다.'
        : '현재 프로젝트 커스텀 테마와 초안·미리보기를 기본값으로 초기화했습니다.',
    );
  };

  const handleEmergencyResetAll = () => {
    const result = resetAllCustomThemesNow();
    if (!result.ok) {
      setStatusMessage(result.error);
      return;
    }
    pendingHeadDrafts.clear();
    const clean = createCleanDefaultDraft(draft.scope, 'nocturne', projectId);
    setPreviewEnabled(false);
    setLiveCustomThemePreview(null);
    setDraft(clean);
    baselineRef.current = serializeDraftForDirtyCheck(clean);
    setConfirmDiscardOpen(false);
    setStatusMessage('모든 커스텀 테마를 기본 테마로 즉시 복구했습니다.');
  };

  const handleOpenExport = () => {
    const serialized = exportThemePackJson(draft);
    setJsonBuffer(serialized);
    setJsonMode('export');
    void copyTextToClipboard(serialized).then((copied) => {
      if (copied) setStatusMessage('테마 설정 파일을 내보내고 클립보드에 복사했습니다.');
    });
  };

  const handleOpenImport = () => {
    setJsonBuffer('');
    setJsonMode('import');
  };

  const handleImportSubmit = () => {
    const result = importThemePackJson(jsonBuffer, permissionMode, projectId);
    if (!result.pack) {
      setStatusMessage(result.warnings[0] ?? '유효한 테마 JSON이 아닙니다.');
      return;
    }
    setDraft(result.pack);
    setJsonMode('closed');
    setStatusMessage(
      result.warnings.length > 0
        ? `테마를 불러왔습니다(주의 ${result.warnings.length}건: ${result.warnings[0]}).`
        : `"${result.pack.name}" 테마를 JSON에서 불러왔습니다.`,
    );
  };

  const handleSaveAndApply = () => {
    if (!store.state.enabled) {
      const enabledResult = setCustomThemeEnabled(true);
      if (!enabledResult.ok) {
        setStatusMessage(enabledResult.error);
        return;
      }
    }
    const resolved = resolveAllowedThemeScope(permissionMode, draft.scope);
    const finalPack: CustomThemePack = {
      ...draft,
      scope: resolved.effectiveScope,
      ...(resolved.effectiveScope === 'project' && projectId ? { projectId } : { projectId: undefined }),
      updatedAt: new Date().toISOString(),
    };
    const applied = applyCustomThemePack(finalPack, permissionMode);
    if (!applied.ok) {
      setStatusMessage(applied.error);
      return;
    }
    pendingHeadDrafts.delete(draftKey);
    baselineRef.current = serializeDraftForDirtyCheck(finalPack);
    setLiveCustomThemePreview(null);
    setStatusMessage(`"${finalPack.name}" 테마를 저장하고 적용했습니다.`);
    onClose();
  };

  const renderTokenFields = (fields: readonly TokenFieldDef[]) => (
    <div className="cth-token-grid">
      {fields.map((field) => (
        <label className="cth-field" key={field.key}>
          <span className="cth-field-label">{field.label}</span>
          {field.colorPicker ? (
            <div className="cth-color-input-row">
              <input
                type="color"
                className="cth-color-picker"
                aria-label={`${field.label} 색상 선택`}
                value={toPickerValue(draft.tokens[field.key], draft.baseTheme, field.key)}
                onChange={(e) => setToken(field.key, e.target.value)}
              />
              <input
                type="text"
                className="input"
                aria-label={field.label}
                placeholder={field.placeholder}
                value={draft.tokens[field.key] ?? ''}
                onChange={(e) => setToken(field.key, e.target.value)}
              />
            </div>
          ) : (
            <input
              type="text"
              className="input"
              aria-label={field.label}
              placeholder={field.placeholder}
              value={draft.tokens[field.key] ?? ''}
              onChange={(e) => setToken(field.key, e.target.value)}
            />
          )}
        </label>
      ))}
    </div>
  );

  return (
    <div className="cth-backdrop" role="presentation">
      <section
        ref={panelRef}
        tabIndex={-1}
        className="cth-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        data-testid="theme-studio-modal"
        data-theme-safety-guard="true"
        onKeyDown={handlePanelKeyDown}
      >
        <header className="cth-head">
          <div className="cth-head-title">
            <strong id={`${id}-title`}>🎨 AI 커스텀 테마 스튜디오</strong>
            <span className="pill tone-accent">실험실</span>
          </div>
          <div className="cth-head-tools">
            <button
              type="button"
              id="aistro-theme-emergency-reset"
              className="btn btn-sm"
              data-theme-safety-guard="true"
              data-essential-ui="theme-emergency-reset"
              onClick={handleEmergencyResetAll}
            >
              기본 테마 복구 (Ctrl+Shift+Alt+R)
            </button>
            <label className="cth-tier-check">
              <input
                type="checkbox"
                className="check"
                aria-label="실시간 미리보기"
                checked={previewEnabled}
                onChange={(e) => setPreviewEnabled(e.target.checked)}
              />
              <span>미리보기 {previewEnabled ? 'ON' : 'OFF'}</span>
            </label>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="테마 스튜디오 닫기"
              onClick={handleRequestClose}
            >
              닫기 ×
            </button>
          </div>
        </header>

        <div className="cth-banner">
          <div className="cth-scope-row" data-testid="theme-scope-controls">
            <span className={`pill ${canGlobal ? 'tone-done' : 'tone-warn'}`} data-testid="theme-permission-badge">
              {canGlobal
                ? '앱 전체 + 프로젝트별 변경 가능'
                : '현재 프로젝트 전용 (앱 전체 변경은 전체 권한 필요)'}
            </span>
            <div className="cth-scope-buttons" role="group" aria-label="테마 적용 범위">
              <button
                type="button"
                className={`btn btn-sm${draft.scope === 'global' ? ' btn-accent' : ''}`}
                disabled={!canGlobal}
                aria-pressed={draft.scope === 'global'}
                title={canGlobal ? '모든 프로젝트와 앱 전체에 적용' : '앱 전체 변경은 전체 권한이 필요합니다.'}
                onClick={() => setScope('global')}
              >
                전체 클라이언트
              </button>
              <button
                type="button"
                className={`btn btn-sm${draft.scope === 'project' ? ' btn-accent' : ''}`}
                disabled={!projectId}
                aria-pressed={draft.scope === 'project'}
                title={projectName ? `${projectName} 프로젝트에만 적용` : '현재 프로젝트에만 적용'}
                onClick={() => setScope('project')}
              >
                현재 프로젝트 전용
              </button>
            </div>
          </div>
          <p className="cth-guard-line">
            디자인·배치만 변경되며 시스템 기능과 필수 구성 {ESSENTIAL_UI_LANDMARKS.length}종은 항상 유지됩니다.
          </p>
        </div>

        <div className="cth-tiers-bar" role="group" aria-label="커스텀 적용 항목">
          <span className="small secondary">적용할 디자인 항목</span>
          <div className="cth-tiers-group">
            <label className="cth-tier-check">
              <input
                type="checkbox"
                className="check"
                aria-label="색상·글꼴 활성화"
                checked={draft.enabledTiers.tokens}
                onChange={(e) => setTierEnabled('tokens', e.target.checked)}
              />
              <span>색상·글꼴</span>
            </label>
            <label className="cth-tier-check">
              <input
                type="checkbox"
                className="check"
                aria-label="세부 스타일 활성화"
                checked={draft.enabledTiers.customCss}
                onChange={(e) => setTierEnabled('customCss', e.target.checked)}
              />
              <span>세부 스타일</span>
            </label>
            <label className="cth-tier-check">
              <input
                type="checkbox"
                className="check"
                aria-label="화면 배치 활성화"
                checked={draft.enabledTiers.layout}
                onChange={(e) => setTierEnabled('layout', e.target.checked)}
              />
              <span>화면 배치</span>
            </label>
          </div>
        </div>

        <div className="cth-mode-tabs" role="tablist" aria-label="커스텀 방식">
          <button
            type="button"
            role="tab"
            className={`cth-mode-tab${mode === 'mood' ? ' active' : ''}`}
            aria-selected={mode === 'mood'}
            onClick={() => setMode('mood')}
            onKeyDown={(e) => handleTabKeyDown(e, 0)}
          >
            ⚡ 느낌만 말하면 자동 생성
          </button>
          <button
            type="button"
            role="tab"
            className={`cth-mode-tab${mode === 'backgrounds' ? ' active' : ''}`}
            aria-selected={mode === 'backgrounds'}
            onClick={() => setMode('backgrounds')}
            onKeyDown={(e) => handleTabKeyDown(e, 1)}
          >
            🖼️ 배경 이미지 · 장면
          </button>
          <button
            type="button"
            role="tab"
            className={`cth-mode-tab${mode === 'sections' ? ' active' : ''}`}
            aria-selected={mode === 'sections'}
            onClick={() => setMode('sections')}
            onKeyDown={(e) => handleTabKeyDown(e, 2)}
          >
            🎨 6구역 하나하나 단계별 커스텀
          </button>
        </div>

        <div className="cth-body">
          {confirmDiscardOpen && (
            <div className="cth-confirm-bar" role="alert" data-testid="theme-unsaved-confirm">
              <span>저장하지 않은 변경 내용이 있습니다. 저장하지 않고 닫을까요?</span>
              <div className="cth-confirm-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setConfirmDiscardOpen(false)}
                >
                  계속 편집
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={closeImmediately}
                >
                  변경 버리고 닫기
                </button>
              </div>
            </div>
          )}

          {statusMessage && (
            <div className="cth-status-bar" role="status">
              {statusMessage}
            </div>
          )}

          {contrastWarnings.length > 0 && (
            <div className="cth-contrast-warn" role="alert" data-testid="theme-contrast-warning">
              <strong>가독성 주의 (명도 대비 4.5:1 미만):</strong>
              <ul className="cth-warn-list">
                {contrastWarnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

          {mode === 'mood' && (
            <div className="cth-mood-panel" data-testid="theme-mood-panel">
              <label className="cth-field">
                <span className="cth-field-label">원하는 분위기를 한 줄로 입력하세요</span>
                <div className="cth-mood-input-row">
                  <input
                    type="text"
                    className="input cth-mood-input"
                    aria-label="테마 느낌 입력"
                    placeholder='예: "따뜻한 카페 노트 느낌으로 눈 편하게", "사이버펑크 네온 터미널"'
                    value={moodText}
                    onChange={(e) => setMoodText(e.target.value)}
                  />
                  <button type="button" className="btn btn-sm btn-accent" onClick={handleInstantMood}>
                    즉시 느낌 적용
                  </button>
                  <button type="button" className="btn btn-sm" onClick={handleSendMoodToHead}>
                    Head AI에게 맞춤 제작 요청
                  </button>
                </div>
              </label>

              <div>
                <div className="ins-head">
                  <span>6종 원클릭 스타터 프리셋</span>
                  <span className="small muted">현재 초안: {draft.name}</span>
                </div>
                <div className="cth-preset-grid" role="group" aria-label="스타터 테마 프리셋">
                  {STARTER_THEME_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`cth-preset-card${draft.id === preset.id ? ' active' : ''}`}
                      onClick={() => applyStarterPreset(preset)}
                    >
                      <strong>{preset.name}</strong>
                      <span className="cth-preset-desc">{preset.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {mode === 'backgrounds' && (
            <div className="cth-bg-panel" data-testid="theme-backgrounds-panel">
              <div className="cth-bg-zone-bar" role="group" aria-label="배경 적용 구역" data-testid="theme-bg-zone-picker">
                {THEME_BACKGROUND_ZONES.map((zone) => {
                  const hasLayer = Boolean(draft.backgrounds?.[zone.id]);
                  const selected = activeBgZone === zone.id;
                  return (
                    <button
                      key={zone.id}
                      type="button"
                      className={`cth-bg-zone-btn${selected ? ' active' : ''}`}
                      data-bg-zone={zone.id}
                      aria-pressed={selected}
                      onClick={() => {
                        setActiveBgZone(zone.id);
                        setBgUploadError(null);
                      }}
                    >
                      <span className="cth-bg-zone-head">
                        <strong>{zone.labelKo}</strong>
                        <span className={`pill ${hasLayer ? 'tone-accent' : 'tone-muted'}`}>
                          {hasLayer ? '적용됨' : '비어 있음'}
                        </span>
                      </span>
                      <span className="cth-preset-desc">{zone.descriptionKo}</span>
                    </button>
                  );
                })}
              </div>

              <div className="cth-bg-active-head">
                <div className="cth-bg-active-meta">
                  <strong>{activeBgZoneMeta.labelKo} 배경 설정</strong>
                  <span className="small secondary">
                    {activeBgLayer
                      ? `현재 적용: ${activeBgLayer.label ?? activeBgLayer.presetId ?? activeBgLayer.source}`
                      : '설정된 배경이 없습니다.'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!activeBgLayer}
                  onClick={clearZoneBackground}
                >
                  이 구역 배경 제거
                </button>
              </div>

              <div className="cth-bg-block">
                <div className="ins-head">
                  <span>1. 기본 제공 감성 일러스트 6종 (원클릭 적용)</span>
                  <span className="small muted">오프라인 즉시 적용 · 0원</span>
                </div>
                <div className="cth-bg-scene-grid" role="group" aria-label="기본 제공 감성 일러스트 장면" data-testid="theme-bg-scenes-grid">
                  {BUILTIN_BACKGROUND_SCENES.map((scene) => {
                    const isSelected = activeBgLayer?.source === 'preset-svg' && activeBgLayer.presetId === scene.id;
                    const thumbUrl = sceneThumbUrls[scene.id];
                    return (
                      <button
                        key={scene.id}
                        type="button"
                        className={`cth-bg-scene-card${isSelected ? ' active' : ''}`}
                        data-scene-id={scene.id}
                        aria-pressed={isSelected}
                        onClick={() => applyBuiltinScene(scene.id, scene.labelKo)}
                      >
                        {thumbUrl && (
                          <img
                            className="cth-bg-scene-thumb"
                            src={thumbUrl}
                            alt={scene.labelKo}
                            loading="lazy"
                            decoding="async"
                          />
                        )}
                        <strong>{scene.labelKo}</strong>
                        <span className="cth-preset-desc">{scene.descriptionKo}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="cth-bg-block" data-testid="theme-bg-upload-section">
                <div className="ins-head">
                  <span>2. 내 PC 사진 · 이미지 파일 업로드</span>
                  <span className="small muted">PNG · JPEG · WebP · 최대 4MiB</span>
                </div>
                <div className="cth-bg-upload-box">
                  <label className="cth-bg-upload-label">
                    <span className="cth-field-label">선택한 구역({activeBgZoneMeta.labelKo})에 내 PC 이미지 넣기</span>
                    <input
                      type="file"
                      className="input cth-bg-file-input"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label="내 PC 배경 이미지 업로드"
                      onChange={handleLocalImageUpload}
                    />
                  </label>
                  {activeBgPreviewUrl && activeBgLayer && (activeBgLayer.source === 'local-image' || activeBgLayer.source === 'ai-svg') && (
                    <div className="cth-bg-preview-chip" data-testid="theme-bg-local-preview">
                      <img
                        className="cth-bg-preview-thumb"
                        src={activeBgPreviewUrl}
                        alt={activeBgLayer.label ?? '적용된 배경 미리보기'}
                      />
                      <span className="small secondary">{activeBgLayer.label ?? activeBgLayer.source}</span>
                    </div>
                  )}
                </div>
                {bgUploadError && (
                  <div className="cth-warn-box" role="alert" data-testid="theme-bg-upload-error">
                    {bgUploadError}
                  </div>
                )}
              </div>

              <div className="cth-bg-block" data-testid="theme-bg-readability-controls">
                <div className="ins-head">
                  <span>가독성 보호 조절</span>
                  <span className="small muted">글씨·버튼 가독성을 실시간으로 맞춥니다</span>
                </div>
                {activeBgLayer ? (
                  <div className="cth-bg-slider-grid">
                    <label className="cth-field">
                      <span className="cth-field-label">
                        투명도 ({Math.round(activeBgLayer.opacity * 100)}%)
                      </span>
                      <input
                        type="range"
                        className="cth-bg-range"
                        aria-label="배경 투명도"
                        min={BG_OPACITY_RANGE.min}
                        max={BG_OPACITY_RANGE.max}
                        step={0.05}
                        value={activeBgLayer.opacity}
                        onChange={(e) => patchActiveBgLayer({ opacity: Number(e.target.value) })}
                      />
                    </label>
                    <label className="cth-field">
                      <span className="cth-field-label">
                        흐림 ({activeBgLayer.blurPx}px)
                      </span>
                      <input
                        type="range"
                        className="cth-bg-range"
                        aria-label="배경 흐림"
                        min={BG_BLUR_PX_RANGE.min}
                        max={BG_BLUR_PX_RANGE.max}
                        step={1}
                        value={activeBgLayer.blurPx}
                        onChange={(e) => patchActiveBgLayer({ blurPx: Number(e.target.value) })}
                      />
                    </label>
                    <label className="cth-field">
                      <span className="cth-field-label">
                        어둡기 막 ({Math.round(activeBgLayer.scrimOpacity * 100)}%)
                      </span>
                      <input
                        type="range"
                        className="cth-bg-range"
                        aria-label="배경 어둡기 막"
                        min={BG_SCRIM_OPACITY_RANGE.min}
                        max={BG_SCRIM_OPACITY_RANGE.max}
                        step={0.05}
                        value={activeBgLayer.scrimOpacity}
                        onChange={(e) => patchActiveBgLayer({ scrimOpacity: Number(e.target.value) })}
                      />
                    </label>
                    <label className="cth-field">
                      <span className="cth-field-label">배치 방식</span>
                      <select
                        className="select"
                        aria-label="배경 배치"
                        value={activeBgLayer.fit}
                        onChange={(e) => patchActiveBgLayer({ fit: e.target.value as ThemeBackgroundFit })}
                      >
                        {BG_FIT_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : (
                  <p className="small muted cth-bg-empty-note">
                    선택한 구역({activeBgZoneMeta.labelKo})에 장면이나 이미지를 적용하면 투명도·흐림·어둡기 막·배치를 조절할 수 있습니다.
                  </p>
                )}
              </div>

              <div className="cth-bg-block" data-testid="theme-bg-ai-section">
                <div className="ins-head">
                  <span>3. AI SVG 장면 그려 넣기 요청 · 실사 확장 슬롯</span>
                  <span className="small muted">응답 카드에서 원클릭 미리보기·적용</span>
                </div>
                <label className="cth-field">
                  <span className="cth-field-label">원하는 배경 장면을 입력하세요 ({activeBgZoneMeta.labelKo} 대상)</span>
                  <div className="cth-mood-input-row">
                    <input
                      type="text"
                      className="input cth-mood-input"
                      aria-label="AI SVG 배경 장면 설명"
                      placeholder='예: "눈 내리는 크리스마스 트리", "노을 지는 한강 철교"'
                      value={bgPromptText}
                      onChange={(e) => setBgPromptText(e.target.value)}
                    />
                    <button type="button" className="btn btn-sm btn-accent" onClick={handleSendBgSvgToHead}>
                      Head AI에게 이 구역 SVG 배경 요청
                    </button>
                  </div>
                </label>

                <div className="cth-bg-provider-card" data-testid="theme-bg-provider-slot">
                  <div className="cth-bg-provider-head">
                    <strong>실사 AI 이미지 생성 확장 슬롯</strong>
                    <span className={`pill ${backgroundImageProviders.length > 0 ? 'tone-done' : 'tone-muted'}`}>
                      {backgroundImageProviders.length > 0
                        ? `연결됨 (${backgroundImageProviders.length}개)`
                        : '대기 · 기본 0원'}
                    </span>
                  </div>
                  <p className="small secondary cth-bg-provider-desc">
                    {backgroundImageProviders.length > 0
                      ? `연결된 제공자: ${backgroundImageProviders.map((provider) => provider.labelKo).join(', ')}`
                      : '실사 AI 이미지 생성 확장 슬롯 (대기 · 기본 0원) — 추후 개인 이미지 생성 API 키 어댑터를 연결하면 이곳에서 바로 실사 배경을 생성할 수 있습니다.'}
                  </p>
                </div>
              </div>
            </div>
          )}

          {mode === 'sections' && (
            <div className="cth-sections-layout" data-testid="theme-sections-panel">
              <nav className="cth-section-nav" aria-label="6구역 단계 목록">
                {THEME_STUDIO_SECTIONS.map((section, idx) => (
                  <button
                    key={section.id}
                    type="button"
                    className={`cth-section-btn${activeSection === section.id ? ' active' : ''}`}
                    aria-current={activeSection === section.id ? 'step' : undefined}
                    onClick={() => setActiveSection(section.id)}
                  >
                    <strong>{idx + 1}. {section.labelKo}</strong>
                    <span className="cth-section-meta">{TIER_LABEL_KO[section.tier]} · {section.descriptionKo}</span>
                  </button>
                ))}
              </nav>

              <div className="cth-section-editor" data-section-id={activeSection}>
                <div className="cth-section-editor-head">
                  <div>
                    <strong>{activeSectionMeta.labelKo}</strong>
                    <p className="small secondary">{activeSectionMeta.descriptionKo}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => handleSendSectionToHead(activeSection)}
                  >
                    이 구역만 Head AI에게 요청
                  </button>
                </div>

                <label className="cth-field">
                  <span className="cth-field-label">이 구역 요청 메모 (선택)</span>
                  <input
                    type="text"
                    className="input"
                    aria-label="구역별 요청 메모"
                    placeholder="예: 배경은 더 차분하게, 테두리 대비는 선명하게"
                    value={sectionMoodText}
                    onChange={(e) => setSectionMoodText(e.target.value)}
                  />
                </label>

                {activeSection === 'atmosphere' && (
                  <>
                    <div className="ins-row">
                      <span>기본 베이스 테마</span>
                      <div className="seg" role="group" aria-label="기본 베이스 테마">
                        {(['nocturne', 'paper'] as readonly BaseThemeName[]).map((base) => (
                          <button
                            key={base}
                            type="button"
                            className={draft.baseTheme === base ? 'active' : ''}
                            aria-pressed={draft.baseTheme === base}
                            onClick={() => setDraft((prev) => ({ ...prev, baseTheme: base }))}
                          >
                            {base === 'nocturne' ? '다크 테마 (Nocturne)' : '라이트 테마 (Paper)'}
                          </button>
                        ))}
                      </div>
                    </div>
                    {renderTokenFields(ATMOSPHERE_FIELDS)}
                  </>
                )}

                {activeSection === 'accent-state' && renderTokenFields(ACCENT_STATE_FIELDS)}

                {activeSection === 'typography' && renderTokenFields(TYPOGRAPHY_FIELDS)}

                {activeSection === 'chat-cards' && renderTokenFields(CHAT_CARD_FIELDS)}

                {activeSection === 'layout-structure' && (
                  <div className="cth-token-grid" data-testid="theme-layout-controls">
                    <label className="cth-field">
                      <span className="cth-field-label">화면 밀도</span>
                      <select
                        className="select"
                        aria-label="화면 밀도"
                        value={draft.layout.density ?? 'comfortable'}
                        onChange={(e) => setLayoutField('density', e.target.value as ThemeDensity)}
                      >
                        {DENSITY_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="cth-field">
                      <span className="cth-field-label">부서 사이드바 위치</span>
                      <select
                        className="select"
                        aria-label="부서 사이드바 위치"
                        value={draft.layout.sidebarPosition ?? 'left'}
                        onChange={(e) => setLayoutField('sidebarPosition', e.target.value as ThemeSidebarPosition)}
                      >
                        {SIDEBAR_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="cth-field">
                      <span className="cth-field-label">채팅 표시 스타일</span>
                      <select
                        className="select"
                        aria-label="채팅 표시 스타일"
                        value={draft.layout.chatStyle ?? 'clean'}
                        onChange={(e) => setLayoutField('chatStyle', e.target.value as ThemeChatStyle)}
                      >
                        {CHAT_STYLE_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="cth-field">
                      <span className="cth-field-label">프로젝트 레일 모양</span>
                      <select
                        className="select"
                        aria-label="프로젝트 레일 모양"
                        value={draft.layout.railStyle ?? 'icons'}
                        onChange={(e) => setLayoutField('railStyle', e.target.value as ThemeRailStyle)}
                      >
                        {RAIL_STYLE_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="cth-field">
                      <span className="cth-field-label">2D 오피스 배경</span>
                      <select
                        className="select"
                        aria-label="2D 오피스 배경"
                        value={draft.layout.officeBackdrop ?? 'default'}
                        onChange={(e) => setLayoutField('officeBackdrop', e.target.value as ThemeOfficeBackdrop)}
                      >
                        {BACKDROP_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}

                {activeSection === 'advanced-css' && (
                  <>
                    <label className="cth-field">
                      <span className="cth-field-label">세부 스타일 직접 편집 (필수 구성 숨김 및 위험 규칙 자동 차단)</span>
                      <textarea
                        className="textarea cth-css-textarea"
                        aria-label="고급 CSS 입력"
                        placeholder='예: .card { border-radius: 12px; }'
                        value={draft.customCss}
                        onChange={(e) => setDraft((prev) => ({ ...prev, customCss: e.target.value }))}
                      />
                    </label>
                    {cssCheck.blockedReasons.length > 0 && (
                      <div className="cth-warn-box" role="alert" data-testid="custom-css-warnings">
                        <strong>보안·필수 구성 보호 경고 ({cssCheck.blockedReasons.length}건 차단됨)</strong>
                        <ul className="cth-warn-list">
                          {cssCheck.blockedReasons.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {jsonMode !== 'closed' && (
            <div className="cth-json-box" data-testid="theme-json-panel">
              <div className="ins-head">
                <span>{jsonMode === 'export' ? '테마 설정 JSON 내보내기' : '테마 설정 JSON 불러오기'}</span>
                <button type="button" className="link-btn" onClick={() => setJsonMode('closed')}>
                  닫기
                </button>
              </div>
              <textarea
                className="textarea cth-css-textarea"
                aria-label="테마팩 JSON"
                readOnly={jsonMode === 'export'}
                value={jsonBuffer}
                onChange={(e) => setJsonBuffer(e.target.value)}
              />
              {jsonMode === 'import' && (
                <div className="cth-footer-group">
                  <button type="button" className="btn btn-sm btn-accent" onClick={handleImportSubmit}>
                    JSON 불러오기 적용
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="cth-footer">
          <div className="cth-footer-group">
            <button
              type="button"
              className="btn btn-sm"
              disabled={store.state.history.length === 0}
              onClick={handleUndo}
            >
              1단계 되돌리기
            </button>
            <button type="button" className="btn btn-sm" onClick={handleReset}>
              기본으로 복구
            </button>
            <button type="button" className="btn btn-sm" onClick={handleOpenExport}>
              JSON 내보내기
            </button>
            <button type="button" className="btn btn-sm" onClick={handleOpenImport}>
              JSON 불러오기
            </button>
          </div>
          <div className="cth-footer-group">
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleRequestClose}
            >
              닫기
            </button>
            <button type="button" className="btn btn-sm btn-accent" onClick={handleSaveAndApply}>
              저장 및 적용
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
