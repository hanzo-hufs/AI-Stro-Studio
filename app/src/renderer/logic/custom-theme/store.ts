/**
 * AI 커스텀 테마 저장소 · Undo 스택 · 활성 테마 해석기 · 런타임 CSS/속성 빌더 (순수 TS · DOM/IPC 비의존).
 * - DI 가능한 ThemeStorageLike로 저장(실험실 기본 OFF = enabled:false)
 * - 프로젝트 전용 테마 → 전역 테마 → null 순으로 해석
 * - Undo는 단순 LIFO 스택: 직전 상태로 되돌릴 수 있는 패치(이전 슬롯 테마)를 쌓는다.
 */
import { buildBackgroundAssetsCss, buildBackgroundLayersCss } from './backgrounds';
import { sanitizeCustomCss, sanitizeCustomThemePack, sanitizeTokenMap } from './sanitizer';
import {
  EMPTY_CUSTOM_THEME_STATE,
  type CustomThemeLayout,
  type CustomThemePack,
  type CustomThemeScope,
  type CustomThemeStudioState,
  type PermissionModeLike,
} from './types';

export const CUSTOM_THEME_STORAGE_KEY = 'aistro:experimental:custom-theme:v1';
export const THEME_HISTORY_LIMIT = 10;
/** 첫 커스텀 테마 적용 직전의 "기본 테마" 상태를 Undo 스택에 기록하기 위한 센티넬 ID. */
export const DEFAULT_THEME_SENTINEL_ID = '__default__';

export function isDefaultThemeSentinel(pack: CustomThemePack | null | undefined): boolean {
  return pack?.id === DEFAULT_THEME_SENTINEL_ID;
}

function createDefaultThemeSentinel(
  scope: CustomThemeScope,
  baseTheme: CustomThemePack['baseTheme'],
  projectId: string | undefined,
  updatedAt: string,
): CustomThemePack {
  return {
    version: 1,
    id: DEFAULT_THEME_SENTINEL_ID,
    name: '기본 테마',
    baseTheme,
    scope,
    ...(scope === 'project' && projectId ? { projectId } : {}),
    tokens: {},
    layout: {},
    customCss: '',
    enabledTiers: { tokens: false, customCss: false, layout: false },
    updatedAt,
  };
}

export interface ThemeStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ThemeDataAttributes {
  readonly 'data-theme-density'?: string;
  readonly 'data-theme-sidebar'?: string;
  readonly 'data-theme-chat-style'?: string;
  readonly 'data-theme-rail-style'?: string;
  readonly 'data-theme-office-backdrop'?: string;
}

/** 실험실 OFF 상태와 기본값을 보장한다. */
export function normalizeThemeState(state: Partial<CustomThemeStudioState> | null | undefined): CustomThemeStudioState {
  if (!state) return EMPTY_CUSTOM_THEME_STATE;
  return {
    enabled: state.enabled === true,
    globalTheme: state.globalTheme ?? null,
    projectThemes: state.projectThemes ?? {},
    history: Array.isArray(state.history) ? state.history.slice(-THEME_HISTORY_LIMIT) : [],
  };
}

/** 실험실 마스터 플래그를 토글한다(켜져 있어야 어떤 커스텀 테마든 적용된다). */
export function setThemeStudioEnabled(state: CustomThemeStudioState, enabled: boolean): CustomThemeStudioState {
  return { ...state, enabled };
}

/**
 * 현재 프로젝트에 적용할 테마를 해석한다:
 * - OFF → null
 * - 프로젝트 전용 테마가 있으면 우선 반환
 * - `permissionMode`가 주어졌고 `full-access` 미만이면 기존 `globalTheme`를 적용하지 않고 null 반환
 * - 그 외에는 전역 테마 → null 순으로 해석
 */
export function resolveEffectiveTheme(
  state: CustomThemeStudioState,
  projectId: string | undefined,
  permissionMode?: PermissionModeLike,
): CustomThemePack | null {
  if (!state.enabled) return null;
  if (projectId !== undefined && projectId !== '') {
    const projectTheme = state.projectThemes[projectId];
    if (projectTheme) return projectTheme;
  }
  if (permissionMode !== undefined && permissionMode !== 'full-access') {
    return null;
  }
  return state.globalTheme ?? null;
}

function clonePack(pack: CustomThemePack): CustomThemePack {
  return JSON.parse(JSON.stringify(pack)) as CustomThemePack;
}

/**
 * 스택 항목 하나: "이 테마를 적용하기 직전 상태"를 나타내는 이전 슬롯 팩.
 * 첫 적용 시(previous === null)에도 적용 전 기본 테마 센티넬을 push해 1클릭 Undo로 기본 테마 복귀를 보장한다.
 */
function pushHistory(
  history: readonly CustomThemePack[],
  previous: CustomThemePack | null,
  fallbackSentinel: CustomThemePack,
): CustomThemePack[] {
  const entry = previous ? clonePack(previous) : fallbackSentinel;
  const next = [...history, entry];
  return next.slice(-THEME_HISTORY_LIMIT);
}

/**
 * 권한을 검증해 테마팩을 저장한다. full-access 미만이 global을 요청하면 project 강등한다.
 * 첫 적용 시에도 적용 전 기본 테마를 history에 쌓아 1클릭 Undo를 지원한다.
 */
export function applyThemePack(
  state: CustomThemeStudioState,
  pack: CustomThemePack,
  permissionMode: PermissionModeLike,
): CustomThemeStudioState {
  const base = normalizeThemeState(state);
  const rawScope: CustomThemeScope = pack.scope;
  const effectiveScope: CustomThemeScope =
    rawScope === 'global' && permissionMode !== 'full-access' ? 'project' : rawScope;
  const sanitized = sanitizeCustomThemePack(pack, {
    permissionMode,
    requestedScope: rawScope,
    projectId: pack.projectId,
    now: pack.updatedAt,
  });
  if (!sanitized.pack) return base;
  const stored: CustomThemePack = sanitized.pack;

  if (effectiveScope === 'global') {
    const sentinel = createDefaultThemeSentinel('global', stored.baseTheme, undefined, stored.updatedAt);
    return {
      ...base,
      globalTheme: stored,
      history: pushHistory(base.history, base.globalTheme, sentinel),
    };
  }
  const projectId = stored.projectId ?? pack.projectId;
  if (!projectId) return base;
  const normalizedPack: CustomThemePack = { ...stored, scope: 'project', projectId };
  const previous = base.projectThemes[projectId] ?? null;
  const sentinel = createDefaultThemeSentinel('project', stored.baseTheme, projectId, stored.updatedAt);
  return {
    ...base,
    projectThemes: { ...base.projectThemes, [projectId]: normalizedPack },
    history: pushHistory(base.history, previous, sentinel),
  };
}

/**
 * 마지막 변경을 되돌린다. `targetScope`/`projectId`를 주면 누적 기록 중 그 슬롯의 마지막 이전 테마로 복원한다.
 * 인자를 생략하면 스택 맨 위 항목의 슬롯으로 복원한다.
 * 센티넬(`__default__`)에 도달하면 해당 슬롯을 비워 적용 전 기본 테마로 복구한다.
 */
export function undoThemeChange(
  state: CustomThemeStudioState,
  targetScope?: CustomThemeScope,
  projectId?: string,
): CustomThemeStudioState {
  const base = normalizeThemeState(state);

  if (targetScope === undefined) {
    if (base.history.length === 0) return base;
    const previous = base.history[base.history.length - 1]!;
    const history = base.history.slice(0, -1);
    if (previous.scope === 'global') {
      return { ...base, globalTheme: isDefaultThemeSentinel(previous) ? null : clonePack(previous), history };
    }
    const projectKey = previous.projectId ?? projectId;
    if (projectKey === undefined) return { ...base, history };
    if (isDefaultThemeSentinel(previous)) {
      const nextProjectThemes: Record<string, CustomThemePack> = { ...base.projectThemes };
      delete nextProjectThemes[projectKey];
      return { ...base, projectThemes: nextProjectThemes, history };
    }
    return {
      ...base,
      projectThemes: { ...base.projectThemes, [projectKey]: clonePack({ ...previous, scope: 'project', projectId: projectKey }) },
      history,
    };
  }

  const matches = (entry: CustomThemePack): boolean => {
    if (targetScope === 'global') return entry.scope === 'global';
    return entry.scope === 'project' && entry.projectId === projectId;
  };
  let foundIndex = -1;
  for (let i = base.history.length - 1; i >= 0; i -= 1) {
    const entry = base.history[i];
    if (entry && matches(entry)) {
      foundIndex = i;
      break;
    }
  }
  if (foundIndex < 0) {
    // 기록이 없으면 해당 슬롯을 비운다.
    if (targetScope === 'global') return { ...base, globalTheme: null };
    const nextProjectThemes: Record<string, CustomThemePack> = { ...base.projectThemes };
    if (projectId !== undefined) delete nextProjectThemes[projectId];
    return { ...base, projectThemes: nextProjectThemes };
  }
  const restored = base.history[foundIndex]!;
  const history = base.history.filter((_, index) => index !== foundIndex);
  if (targetScope === 'global') {
    return { ...base, globalTheme: isDefaultThemeSentinel(restored) ? null : clonePack(restored), history };
  }
  if (projectId === undefined) return { ...base, history };
  if (isDefaultThemeSentinel(restored)) {
    const nextProjectThemes: Record<string, CustomThemePack> = { ...base.projectThemes };
    delete nextProjectThemes[projectId];
    return { ...base, projectThemes: nextProjectThemes, history };
  }
  return {
    ...base,
    projectThemes: { ...base.projectThemes, [projectId]: clonePack({ ...restored, scope: 'project', projectId }) },
    history,
  };
}

/** 지정 범위의 커스텀 테마를 제거해 기본 테마(nocturne/paper)로 되돌린다. */
export function resetTheme(
  state: CustomThemeStudioState,
  targetScope: CustomThemeScope,
  projectId?: string,
): CustomThemeStudioState {
  const base = normalizeThemeState(state);
  if (targetScope === 'global') return { ...base, globalTheme: null };
  if (projectId === undefined) return base;
  const nextProjectThemes: Record<string, CustomThemePack> = { ...base.projectThemes };
  delete nextProjectThemes[projectId];
  return { ...base, projectThemes: nextProjectThemes };
}

/** 모든 커스텀 테마와 Undo 기록을 제거해 원본 복구한다(실험실 플래그는 유지). */
export function resetAllCustomThemes(state: CustomThemeStudioState): CustomThemeStudioState {
  const base = normalizeThemeState(state);
  return { enabled: base.enabled, globalTheme: null, projectThemes: {}, history: [] };
}

/** 3안 레이아웃을 `data-theme-*` 속성 맵으로 변환한다(layout 단계가 OFF면 빈 맵). */
export function buildThemeDataAttributes(pack: CustomThemePack): ThemeDataAttributes {
  if (!pack.enabledTiers.layout) return {};
  const layout: CustomThemeLayout = pack.layout;
  const attrs: {
    'data-theme-density'?: string;
    'data-theme-sidebar'?: string;
    'data-theme-chat-style'?: string;
    'data-theme-rail-style'?: string;
    'data-theme-office-backdrop'?: string;
  } = {};
  if (layout.density) attrs['data-theme-density'] = layout.density;
  if (layout.sidebarPosition) attrs['data-theme-sidebar'] = layout.sidebarPosition;
  if (layout.chatStyle) attrs['data-theme-chat-style'] = layout.chatStyle;
  if (layout.railStyle) attrs['data-theme-rail-style'] = layout.railStyle;
  if (layout.officeBackdrop) attrs['data-theme-office-backdrop'] = layout.officeBackdrop;
  return attrs;
}

const ACTIVE_SCOPE = '[data-custom-theme="active"]';

function scopeSelectorList(selector: string): string {
  if (selector.includes(ACTIVE_SCOPE)) return selector.trim();
  return selector
    .split(',')
    .map((part) => `${ACTIVE_SCOPE} ${part.trim()}`)
    .join(', ');
}

/** 새니타이즈된 CSS의 각 규칙을 `[data-custom-theme="active"]` 범위로 제한한다. */
function scopeCssUnderActive(sanitizedCss: string): string {
  const out: string[] = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(sanitizedCss)) !== null) {
    const selector = (match[1] ?? '').trim();
    const body = (match[2] ?? '').trim();
    if (selector === '' || body === '' || selector.startsWith('@')) continue;
    out.push(`${scopeSelectorList(selector)} { ${body} }`);
  }
  return out.join('\n');
}

function buildLayoutAuxCss(layout: CustomThemeLayout): string {
  const rules: string[] = [];
  const attr = (name: string, value: string | undefined, decls: string): void => {
    if (value !== undefined) rules.push(`${ACTIVE_SCOPE}[${name}="${value}"] { ${decls} }`);
  };
  attr('data-theme-density', layout.density === 'compact' ? 'compact' : undefined, '--theme-density-scale: 0.9; --theme-chat-gap: 6px;');
  attr('data-theme-density', layout.density === 'comfortable' ? 'comfortable' : undefined, '--theme-density-scale: 1; --theme-chat-gap: 10px;');
  attr('data-theme-density', layout.density === 'spacious' ? 'spacious' : undefined, '--theme-density-scale: 1.15; --theme-chat-gap: 16px;');
  attr('data-theme-sidebar', layout.sidebarPosition === 'right' ? 'right' : undefined, '--theme-sidebar-order: 2;');
  attr('data-theme-sidebar', layout.sidebarPosition === 'left' ? 'left' : undefined, '--theme-sidebar-order: 1;');
  attr('data-theme-chat-style', layout.chatStyle, '--theme-chat-style: ' + (layout.chatStyle ?? 'clean') + ';');
  attr('data-theme-rail-style', layout.railStyle, '--theme-rail-style: ' + (layout.railStyle ?? 'icons') + ';');
  attr('data-theme-office-backdrop', layout.officeBackdrop, '--theme-office-backdrop: ' + (layout.officeBackdrop ?? 'default') + ';');
  return rules.join('\n');
}

const SAFETY_GUARD_SELECTOR = '[data-theme-safety-guard="true"], #aistro-theme-emergency-reset';

/**
 * 런타임 안전 보호 CSS 레이어: 커스텀 테마 CSS가 항상 출력 말미에 붙여 덮어쓸 수 없다.
 * 안전 가드 표식과 원본 테마 즉시 복구 버튼의 가시성·클릭 가능성을 !important로 강제한다.
 */
export function buildSafetyGuardCss(): string {
  return [
    `${SAFETY_GUARD_SELECTOR} {`,
    '  display: revert !important;',
    '  visibility: visible !important;',
    '  opacity: 1 !important;',
    '  pointer-events: auto !important;',
    '  filter: none !important;',
    '  clip-path: none !important;',
    '}',
  ].join('\n');
}

export interface BuildScopedThemeCssOptions {
  /** false이면 대용량 배경 이미지 `url(...)`을 제외해 슬라이더 드래그 시 재파싱을 방지한다. */
  readonly includeBackgroundAssets?: boolean;
}

/** 대용량 배경 이미지 규칙만 분리 생성한다(`<style id="aistro-custom-theme-assets">`용). */
export function buildScopedThemeAssetsCss(pack: CustomThemePack): string {
  if (!pack.backgrounds) return '';
  return buildBackgroundAssetsCss(pack);
}

/**
 * 테마팩을 런타임 CSS 문자열로 만든다.
 * enabledTiers.tokens/customCss/layout 각각을 개별로 켜고 끌 수 있어 단계별 실험을 지원한다.
 * 최종 출력 말미에는 항상 런타임 안전 보호 레이어를 붙인다.
 */
export function buildScopedThemeCss(
  pack: CustomThemePack,
  options: BuildScopedThemeCssOptions = {},
): string {
  const blocks: string[] = [];
  if (pack.enabledTiers.tokens) {
    const { tokens } = sanitizeTokenMap(pack.tokens);
    const declarations = Object.entries(tokens).map(([key, value]) => `  ${key}: ${value};`);
    if (declarations.length > 0) blocks.push(`${ACTIVE_SCOPE} {\n${declarations.join('\n')}\n}`);
  }
  if (pack.enabledTiers.layout) {
    const layoutCss = buildLayoutAuxCss(pack.layout);
    if (layoutCss !== '') blocks.push(layoutCss);
  }
  if (pack.enabledTiers.customCss) {
    const { css } = sanitizeCustomCss(pack.customCss);
    const scoped = scopeCssUnderActive(css);
    if (scoped !== '') blocks.push(scoped);
  }
  if (pack.backgrounds) {
    const backgroundsCss = buildBackgroundLayersCss(pack, {
      includeAssets: options.includeBackgroundAssets !== false,
    });
    if (backgroundsCss !== '') blocks.push(backgroundsCss);
  }
  blocks.push(buildSafetyGuardCss());
  return blocks.join('\n');
}

export interface ThemePackImportResult {
  readonly pack: CustomThemePack | null;
  readonly warnings: string[];
}

/** 테마팩을 들여쓰기된 JSON 문자열로 내보낸다. */
export function exportThemePackJson(pack: CustomThemePack): string {
  return JSON.stringify(pack, null, 2);
}

/** JSON을 테마팩으로 가져온다. 깨진 JSON·위험 CSS·권한 초과는 새니타이저로 차단·강등한다. */
export function importThemePackJson(
  json: string,
  permissionMode: PermissionModeLike,
  projectId?: string,
): ThemePackImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { pack: null, warnings: ['테마팩 JSON을 해석할 수 없습니다.'] };
  }
  const rawScope = typeof (parsed as { scope?: unknown })?.scope === 'string'
    ? ((parsed as { scope: string }).scope as CustomThemeScope)
    : undefined;
  return sanitizeCustomThemePack(parsed, { permissionMode, requestedScope: rawScope, projectId });
}

/** 저장소에서 상태를 읽는다. 손상된 항목은 새니타이저로 다시 검증하고 기본값(enabled:false)으로 안전 폴백한다. */
export function loadThemeState(storage: ThemeStorageLike): CustomThemeStudioState {
  let raw: string | null;
  try {
    raw = storage.getItem(CUSTOM_THEME_STORAGE_KEY);
  } catch {
    return EMPTY_CUSTOM_THEME_STATE;
  }
  if (!raw) return EMPTY_CUSTOM_THEME_STATE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_CUSTOM_THEME_STATE;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return EMPTY_CUSTOM_THEME_STATE;
  const record = parsed as Record<string, unknown>;
  const reSanitize = (value: unknown, projectId?: string): CustomThemePack | null => {
    const scope = (value as { scope?: unknown } | null)?.scope;
    const result = sanitizeCustomThemePack(value, {
      permissionMode: 'full-access',
      requestedScope: scope === 'project' ? 'project' : 'global',
      projectId,
    });
    return result.pack;
  };
  const globalTheme = reSanitize(record.globalTheme);
  const projectThemes: Record<string, CustomThemePack> = {};
  if (typeof record.projectThemes === 'object' && record.projectThemes !== null && !Array.isArray(record.projectThemes)) {
    for (const [projectId, value] of Object.entries(record.projectThemes as Record<string, unknown>)) {
      const pack = reSanitize(value, projectId);
      if (pack) projectThemes[projectId] = { ...pack, scope: 'project', projectId };
    }
  }
  const history: CustomThemePack[] = [];
  if (Array.isArray(record.history)) {
    for (const entry of record.history.slice(-THEME_HISTORY_LIMIT)) {
      const pack = reSanitize(entry);
      if (pack) history.push(pack);
    }
  }
  return {
    enabled: record.enabled === true,
    globalTheme,
    projectThemes,
    history,
  };
}

/** 상태를 저장소에 저장한다. */
export function saveThemeState(storage: ThemeStorageLike, state: CustomThemeStudioState): void {
  storage.setItem(CUSTOM_THEME_STORAGE_KEY, JSON.stringify(normalizeThemeState(state)));
}
