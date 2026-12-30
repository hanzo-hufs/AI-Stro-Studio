/**
 * AI 커스텀 테마 스튜디오(실험실 · 기본 OFF) 런타임 적용 컨트롤러 및 구독 버스.
 * - loadThemeState / saveThemeState 기반 모듈 스토어로 SettingsView · Studio · ThemeStudioModal · NativeChatView 실시간 동기화
 * - <style id="aistro-custom-theme-style"> 주입/제거 + data-custom-theme="active" 및 data-theme-* 5종 속성 관리
 * - Ctrl+Shift+Alt+R 긴급 원본 복구 단축키
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  applyThemePack,
  buildScopedThemeAssetsCss,
  buildScopedThemeCss,
  buildThemeDataAttributes,
  EMPTY_CUSTOM_THEME_STATE,
  loadThemeState,
  resetAllCustomThemes,
  resetTheme,
  resolveEffectiveTheme,
  saveThemeState,
  setThemeStudioEnabled,
  THEME_BACKGROUND_ZONES,
  undoThemeChange,
  type CustomThemeBackgrounds,
  type CustomThemePack,
  type CustomThemeScope,
  type CustomThemeStudioState,
  type PermissionModeLike,
  type ThemeBackgroundLayer,
  type ThemeStorageLike,
} from '../../logic/custom-theme';
import '../../styles/v260-custom-theme.css';

export const CUSTOM_THEME_STYLE_ELEMENT_ID = 'aistro-custom-theme-style';
export const CUSTOM_THEME_ASSETS_STYLE_ELEMENT_ID = 'aistro-custom-theme-assets';

export const THEME_DATA_ATTR_NAMES = [
  'data-theme-density',
  'data-theme-sidebar',
  'data-theme-chat-style',
  'data-theme-rail-style',
  'data-theme-office-backdrop',
] as const;

export interface CustomThemeStoreSnapshot {
  readonly state: CustomThemeStudioState;
  readonly modalOpen: boolean;
  readonly livePreviewPack: CustomThemePack | null;
  readonly activePermissionMode: PermissionModeLike;
  readonly lastStorageError: string | null;
}

export type CustomThemeMutationResult =
  | { readonly ok: true; readonly state: CustomThemeStudioState }
  | { readonly ok: false; readonly error: string; readonly state: CustomThemeStudioState };

type Listener = () => void;

const listeners = new Set<Listener>();

function getBrowserStorage(): ThemeStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // 스토리지 접근 불가 환경 폴백
  }
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as { localStorage?: ThemeStorageLike }).localStorage;
      if (candidate && typeof candidate.getItem === 'function') return candidate;
    }
  } catch {
    // 무시
  }
  return null;
}

function readInitialState(): CustomThemeStudioState {
  const storage = getBrowserStorage();
  if (!storage) return EMPTY_CUSTOM_THEME_STATE;
  return loadThemeState(storage);
}

let initialized = false;
let currentSnapshot: CustomThemeStoreSnapshot = {
  state: EMPTY_CUSTOM_THEME_STATE,
  modalOpen: false,
  livePreviewPack: null,
  activePermissionMode: 'ask',
  lastStorageError: null,
};

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  currentSnapshot = {
    ...currentSnapshot,
    state: readInitialState(),
  };
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function setSnapshot(patch: Partial<CustomThemeStoreSnapshot>): void {
  ensureInitialized();
  currentSnapshot = { ...currentSnapshot, ...patch };
  emit();
}

export function getCustomThemeStoreSnapshot(): CustomThemeStoreSnapshot {
  ensureInitialized();
  return currentSnapshot;
}

export function subscribeCustomThemeStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 스토리지 변경이나 테스트 초기화 시 스토어를 스토리지 기준으로 재동기화한다. */
export function resetCustomThemeStoreForTest(initial?: Partial<CustomThemeStoreSnapshot>): void {
  initialized = true;
  currentSnapshot = {
    state: initial?.state ?? readInitialState(),
    modalOpen: initial?.modalOpen ?? false,
    livePreviewPack: initial?.livePreviewPack ?? null,
    activePermissionMode: initial?.activePermissionMode ?? 'ask',
    lastStorageError: initial?.lastStorageError ?? null,
  };
  emit();
}

function formatStorageSaveError(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  if (/QuotaExceededError|quota|exceeded|full/i.test(detail)) {
    return '브라우저 저장 공간이 부족해 커스텀 테마를 저장하지 못했습니다. 배경 이미지 크기를 줄여 다시 시도해 주세요.';
  }
  return detail.trim() !== ''
    ? `커스텀 테마 저장에 실패했습니다: ${detail}`
    : '커스텀 테마를 저장하지 못했습니다.';
}

export function updateCustomThemeState(
  updater: (prev: CustomThemeStudioState) => CustomThemeStudioState,
): CustomThemeMutationResult {
  ensureInitialized();
  const next = updater(currentSnapshot.state);
  const storage = getBrowserStorage();
  if (storage) {
    try {
      saveThemeState(storage, next);
    } catch (err) {
      const error = formatStorageSaveError(err);
      setSnapshot({ lastStorageError: error });
      return { ok: false, error, state: currentSnapshot.state };
    }
  }
  setSnapshot({ state: next, lastStorageError: null });
  return { ok: true, state: next };
}

export function setCustomThemeEnabled(enabled: boolean): CustomThemeMutationResult {
  const result = updateCustomThemeState((prev) => setThemeStudioEnabled(prev, enabled));
  if (result.ok && !enabled && currentSnapshot.livePreviewPack !== null) {
    setSnapshot({ livePreviewPack: null });
  }
  return result;
}

export function applyCustomThemePack(
  pack: CustomThemePack,
  permissionMode: PermissionModeLike,
): CustomThemeMutationResult {
  const result = updateCustomThemeState((prev) => applyThemePack(prev, pack, permissionMode));
  if (result.ok && currentSnapshot.livePreviewPack !== null) {
    setSnapshot({ livePreviewPack: null });
  }
  return result;
}

export function undoCustomThemeChange(
  targetScope?: CustomThemeScope,
  projectId?: string,
): CustomThemeMutationResult {
  return updateCustomThemeState((prev) => undoThemeChange(prev, targetScope, projectId));
}

export function resetCustomThemeScope(
  targetScope: CustomThemeScope,
  projectId?: string,
): CustomThemeMutationResult {
  const result = updateCustomThemeState((prev) => resetTheme(prev, targetScope, projectId));
  if (result.ok && currentSnapshot.livePreviewPack !== null) {
    setSnapshot({ livePreviewPack: null });
  }
  return result;
}

export function resetAllCustomThemesNow(): CustomThemeMutationResult {
  const result = updateCustomThemeState((prev) => resetAllCustomThemes(prev));
  if (result.ok && currentSnapshot.livePreviewPack !== null) {
    setSnapshot({ livePreviewPack: null });
  }
  return result;
}

export function openThemeStudioModal(): void {
  setSnapshot({ modalOpen: true });
}

export function closeThemeStudioModal(): void {
  setSnapshot({ modalOpen: false, livePreviewPack: null });
}

export function setLiveCustomThemePreview(pack: CustomThemePack | null): void {
  setSnapshot({ livePreviewPack: pack });
}

export function setActiveThemePermissionMode(mode: PermissionModeLike): void {
  ensureInitialized();
  if (currentSnapshot.activePermissionMode === mode) return;
  setSnapshot({ activePermissionMode: mode });
}

export function useCustomThemeStore(): CustomThemeStoreSnapshot {
  return useSyncExternalStore(
    subscribeCustomThemeStore,
    getCustomThemeStoreSnapshot,
    getCustomThemeStoreSnapshot,
  );
}

interface CachedZoneAssetRef {
  readonly source: ThemeBackgroundLayer['source'];
  readonly presetId: string | undefined;
  readonly svgMarkup: string | undefined;
  readonly imageDataUrl: string | undefined;
}

type CachedAssetsByZone = Readonly<Partial<Record<string, CachedZoneAssetRef>>>;

const lastSyncedAssetsByDoc = new WeakMap<Document, CachedAssetsByZone>();

function extractAssetsRefMap(backgrounds: CustomThemeBackgrounds | undefined): CachedAssetsByZone {
  if (!backgrounds) return {};
  const map: Record<string, CachedZoneAssetRef> = {};
  for (const zoneMeta of THEME_BACKGROUND_ZONES) {
    const layer = backgrounds[zoneMeta.id];
    if (!layer) continue;
    map[zoneMeta.id] = {
      source: layer.source,
      presetId: layer.presetId,
      svgMarkup: layer.svgMarkup,
      imageDataUrl: layer.imageDataUrl,
    };
  }
  return map;
}

function areAssetsRefsEqual(prev: CachedAssetsByZone | undefined, next: CachedAssetsByZone): boolean {
  if (!prev) return false;
  for (const zoneMeta of THEME_BACKGROUND_ZONES) {
    const a = prev[zoneMeta.id];
    const b = next[zoneMeta.id];
    if (a === b) continue;
    if (!a || !b) return false;
    if (
      a.source !== b.source ||
      a.presetId !== b.presetId ||
      a.svgMarkup !== b.svgMarkup ||
      a.imageDataUrl !== b.imageDataUrl
    ) {
      return false;
    }
  }
  return true;
}

function removeStyleNode(el: HTMLElement | null): void {
  if (!el) return;
  if (typeof el.remove === 'function') el.remove();
  else el.parentNode?.removeChild(el);
}

/** DOM(<style id="aistro-custom-theme-style">, <style id="aistro-custom-theme-assets"> 및 루트 data-*)을 동기화한다. */
export function syncCustomThemeDom(
  activePack: CustomThemePack | null,
  doc?: Document | null,
): void {
  const targetDoc = doc !== undefined ? doc : (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) return;
  const root = targetDoc.documentElement ?? null;
  const appShell = typeof targetDoc.querySelector === 'function' ? targetDoc.querySelector('.app-shell') : null;
  const targets: Element[] = [];
  if (root) targets.push(root);
  if (appShell && appShell !== root) targets.push(appShell);

  const existingStyle = typeof targetDoc.getElementById === 'function'
    ? targetDoc.getElementById(CUSTOM_THEME_STYLE_ELEMENT_ID)
    : null;
  const existingAssetsStyle = typeof targetDoc.getElementById === 'function'
    ? targetDoc.getElementById(CUSTOM_THEME_ASSETS_STYLE_ELEMENT_ID)
    : null;

  if (!activePack) {
    removeStyleNode(existingStyle);
    removeStyleNode(existingAssetsStyle);
    lastSyncedAssetsByDoc.delete(targetDoc);
    for (const el of targets) {
      el.removeAttribute?.('data-custom-theme');
      for (const attrName of THEME_DATA_ATTR_NAMES) {
        el.removeAttribute?.(attrName);
      }
    }
    return;
  }

  // 1) 대용량 이미지 규칙은 별도 <style id="aistro-custom-theme-assets">에 격리해 이미지 변경 시에만 갱신한다.
  const nextAssetRefs = extractAssetsRefMap(activePack.backgrounds);
  const hasAnyAsset = Object.keys(nextAssetRefs).length > 0;
  if (!hasAnyAsset) {
    removeStyleNode(existingAssetsStyle);
    lastSyncedAssetsByDoc.set(targetDoc, nextAssetRefs);
  } else {
    const prevAssetRefs = lastSyncedAssetsByDoc.get(targetDoc);
    const needsAssetSync = !existingAssetsStyle || !areAssetsRefsEqual(prevAssetRefs, nextAssetRefs);
    if (needsAssetSync) {
      const assetsCss = buildScopedThemeAssetsCss(activePack);
      if (assetsCss === '') {
        removeStyleNode(existingAssetsStyle);
      } else {
        let assetsStyleEl = existingAssetsStyle;
        if (!assetsStyleEl && typeof targetDoc.createElement === 'function') {
          assetsStyleEl = targetDoc.createElement('style');
          assetsStyleEl.id = CUSTOM_THEME_ASSETS_STYLE_ELEMENT_ID;
          targetDoc.head?.appendChild?.(assetsStyleEl);
        }
        if (assetsStyleEl && assetsStyleEl.textContent !== assetsCss) {
          assetsStyleEl.textContent = assetsCss;
        }
      }
      lastSyncedAssetsByDoc.set(targetDoc, nextAssetRefs);
    }
  }

  // 2) 경량 토큰·레이아웃·파라미터 CSS만 <style id="aistro-custom-theme-style">에 갱신한다.
  const cssText = buildScopedThemeCss(activePack, { includeBackgroundAssets: false });
  let styleEl = existingStyle;
  if (!styleEl && typeof targetDoc.createElement === 'function') {
    styleEl = targetDoc.createElement('style');
    styleEl.id = CUSTOM_THEME_STYLE_ELEMENT_ID;
    targetDoc.head?.appendChild?.(styleEl);
  }
  if (styleEl && styleEl.textContent !== cssText) {
    styleEl.textContent = cssText;
  }

  const dataAttrs = buildThemeDataAttributes(activePack);
  for (const el of targets) {
    el.setAttribute?.('data-custom-theme', 'active');
    for (const attrName of THEME_DATA_ATTR_NAMES) {
      const value = dataAttrs[attrName];
      if (value !== undefined) el.setAttribute?.(attrName, value);
      else el.removeAttribute?.(attrName);
    }
  }
}

export interface UseCustomThemeRuntimeOptions {
  readonly projectId?: string;
  readonly permissionMode?: PermissionModeLike;
  readonly previewPack?: CustomThemePack | null;
}

export interface UseCustomThemeRuntimeResult {
  readonly state: CustomThemeStudioState;
  readonly activeTheme: CustomThemePack | null;
  readonly resolvedTheme: CustomThemePack | null;
  readonly modalOpen: boolean;
  readonly livePreviewPack: CustomThemePack | null;
  readonly lastStorageError: string | null;
  readonly openModal: () => void;
  readonly closeModal: () => void;
  readonly setPreview: (pack: CustomThemePack | null) => void;
  readonly resetAll: () => void;
}

export function isEmergencyThemeResetShortcut(event: Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'key'>): boolean {
  return event.ctrlKey && event.shiftKey && event.altKey && (event.key === 'r' || event.key === 'R');
}

export function useCustomThemeRuntime(options: UseCustomThemeRuntimeOptions = {}): UseCustomThemeRuntimeResult {
  const { projectId, permissionMode, previewPack } = options;
  const snapshot = useCustomThemeStore();

  useEffect(() => {
    if (permissionMode) setActiveThemePermissionMode(permissionMode);
  }, [permissionMode]);

  const resolvedTheme = resolveEffectiveTheme(snapshot.state, projectId, permissionMode);
  const candidatePreview = previewPack !== undefined ? previewPack : snapshot.livePreviewPack;
  const activeTheme = snapshot.state.enabled ? (candidatePreview ?? resolvedTheme) : null;

  useEffect(() => {
    syncCustomThemeDom(activeTheme);
  }, [activeTheme]);

  useEffect(() => () => {
    syncCustomThemeDom(null);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isEmergencyThemeResetShortcut(event)) return;
      event.preventDefault();
      resetAllCustomThemesNow();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const resetAll = useCallback(() => {
    resetAllCustomThemesNow();
  }, []);

  return {
    state: snapshot.state,
    activeTheme,
    resolvedTheme,
    modalOpen: snapshot.modalOpen,
    livePreviewPack: snapshot.livePreviewPack,
    lastStorageError: snapshot.lastStorageError,
    openModal: openThemeStudioModal,
    closeModal: closeThemeStudioModal,
    setPreview: setLiveCustomThemePreview,
    resetAll,
  };
}
