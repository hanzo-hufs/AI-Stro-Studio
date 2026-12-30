/**
 * TASK-567: PC 앱 우측 사이드바(인스펙터 · 프리뷰 · Android 화면) ↔ 채팅창 경계면 드래그 리사이즈 순수 계산·저장 모듈.
 * - DOM·IPC에 의존하지 않는다.
 * - CSP(`style-src-attr 'none'`) 준수를 위해 CSS 변수 주입용 `<style>` 텍스트 빌더도 제공한다.
 */

export type RightPaneMode = 'inspector' | 'preview' | 'helper';

export interface RightPaneBounds {
  readonly defaultWidth: number;
  readonly min: number;
  readonly max: number;
}

/** 모드별 안전 폭 범위(px). */
export const RIGHT_PANE_BOUNDS: Readonly<Record<RightPaneMode, RightPaneBounds>> = {
  inspector: { defaultWidth: 292, min: 220, max: 560 },
  preview: { defaultWidth: 460, min: 280, max: 900 },
  helper: { defaultWidth: 520, min: 280, max: 960 },
};

/** 가운데 채팅창(`.stage-main`) 최소 보장 폭(px). */
export const STAGE_MIN_WIDTH_PX = 320;

/** 스플리터 핸들(`.pane-resizer`) 폭(px). */
export const RESIZER_WIDTH_PX = 6;

/** 키보드 좌/우 화살표 1회 이동 폭(px). */
export const RESIZE_KEYBOARD_STEP_PX = 16;

export const INSPECTOR_WIDTH_STORAGE_KEY = 'aistro:studio:inspector-width';
export const PREVIEW_WIDTH_STORAGE_KEY = 'aistro:studio:preview-width';
export const HELPER_WIDTH_STORAGE_KEY = 'aistro:studio:helper-width';

export interface PaneWidthStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function storageKeyForRightPaneMode(mode: RightPaneMode): string {
  if (mode === 'preview') return PREVIEW_WIDTH_STORAGE_KEY;
  if (mode === 'helper') return HELPER_WIDTH_STORAGE_KEY;
  return INSPECTOR_WIDTH_STORAGE_KEY;
}

function resolveStorage(storage?: PaneWidthStorageLike | null): PaneWidthStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 우측 패널 너비를 모드별 최소/최대 범위와 가운데 채팅창 최소 폭(320px) 이내로 클램프한다.
 * 비유한수 입력은 해당 모드의 기본 폭으로 폴백한다.
 */
export function clampRightPaneWidth(
  rawWidth: number,
  mode: RightPaneMode,
  containerWidth?: number,
): number {
  const bounds = RIGHT_PANE_BOUNDS[mode];
  const candidate = Number.isFinite(rawWidth) ? rawWidth : bounds.defaultWidth;
  const maxByContainer =
    containerWidth !== undefined && Number.isFinite(containerWidth) && containerWidth > 0
      ? Math.max(0, Math.floor(containerWidth - STAGE_MIN_WIDTH_PX - RESIZER_WIDTH_PX))
      : bounds.max;
  const effectiveMax = Math.min(bounds.max, maxByContainer);
  const effectiveMin = Math.min(bounds.min, effectiveMax);
  return Math.round(Math.min(effectiveMax, Math.max(effectiveMin, candidate)));
}

/**
 * 저장된 우측 패널 너비를 복원한다. 미저장·손상값(NaN·음수·비숫자)·예외 시 `null`(기본값) 폴백.
 */
export function loadRightPaneWidth(
  mode: RightPaneMode,
  storage?: PaneWidthStorageLike | null,
): number | null {
  const resolved = resolveStorage(storage);
  if (resolved === null) return null;
  try {
    const raw = resolved.getItem(storageKeyForRightPaneMode(mode));
    if (raw === null) return null;
    const trimmed = raw.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return clampRightPaneWidth(parsed, mode);
  } catch {
    return null;
  }
}

/**
 * 우측 패널 너비를 클램프해 저장한다. 비유한수·0 이하 값은 저장하지 않고 `null`을 반환한다.
 */
export function saveRightPaneWidth(
  mode: RightPaneMode,
  width: number,
  storage?: PaneWidthStorageLike | null,
): number | null {
  if (!Number.isFinite(width) || width <= 0) return null;
  const clamped = clampRightPaneWidth(width, mode);
  const resolved = resolveStorage(storage);
  if (resolved !== null) {
    try {
      resolved.setItem(storageKeyForRightPaneMode(mode), String(clamped));
    } catch {
      // 저장소 예외는 무시하고 메모리 상태만 유지한다.
    }
  }
  return clamped;
}

/** 저장된 우측 패널 너비를 삭제해 기본값으로 초기화한다. */
export function clearRightPaneWidth(
  mode: RightPaneMode,
  storage?: PaneWidthStorageLike | null,
): void {
  const resolved = resolveStorage(storage);
  if (resolved === null) return;
  try {
    resolved.removeItem(storageKeyForRightPaneMode(mode));
  } catch {
    // 저장소 예외 무시.
  }
}

/**
 * 키보드 스플리터 조작 계산:
 * - `ArrowLeft`: 우측 패널 넓힘(+16px)
 * - `ArrowRight`: 우측 패널 좁힘(-16px)
 * - `Home` / `Enter`: `null` 반환(기본값 초기화)
 * - 그 외 키: `undefined` 반환(무시)
 */
export function stepRightPaneWidth(
  currentWidth: number,
  key: string,
  mode: RightPaneMode,
  containerWidth?: number,
): number | null | undefined {
  if (key === 'ArrowLeft') {
    return clampRightPaneWidth(currentWidth + RESIZE_KEYBOARD_STEP_PX, mode, containerWidth);
  }
  if (key === 'ArrowRight') {
    return clampRightPaneWidth(currentWidth - RESIZE_KEYBOARD_STEP_PX, mode, containerWidth);
  }
  if (key === 'Home' || key === 'Enter') {
    return null;
  }
  return undefined;
}

/**
 * CSP(`style-src-elem 'self' 'unsafe-inline'; style-src-attr 'none'`) 준수용 `<style>` 텍스트 생성.
 * 유한 양수만 정수 검증(`Math.round`) 후 CSS 변수 선언으로 직렬화한다.
 */
export function buildRightPaneWidthCss(widths: {
  readonly inspector: number | null;
  readonly preview: number | null;
  readonly helper?: number | null;
}): string {
  const decls: string[] = [];
  if (widths.inspector !== null && Number.isFinite(widths.inspector) && widths.inspector > 0) {
    decls.push(`--right-pane-width: ${Math.round(clampRightPaneWidth(widths.inspector, 'inspector'))}px;`);
  }
  if (widths.preview !== null && Number.isFinite(widths.preview) && widths.preview > 0) {
    decls.push(`--right-pane-preview-width: ${Math.round(clampRightPaneWidth(widths.preview, 'preview'))}px;`);
  }
  if (widths.helper !== undefined && widths.helper !== null && Number.isFinite(widths.helper) && widths.helper > 0) {
    decls.push(`--right-pane-helper-width: ${Math.round(clampRightPaneWidth(widths.helper, 'helper'))}px;`);
  }
  return decls.length > 0 ? `:root { ${decls.join(' ')} }` : '';
}
