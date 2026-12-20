import { realpathSync } from 'node:fs';

/** TASK-217: 허용 창(앱 창만) 판정·좌표 정책. 백엔드·MCP와 분리된 순수 함수. */

export const ALLOWED_TITLE_PREFIX = 'AI-Stro';
export const INSTALLED_EXE_NAME = 'ai-stro.exe';
/** 설치본 절대 경로(정규화 후). basename `ai-stro.exe` 단독 허용은 쓰지 않는다. */
const INSTALLED_EXE_PATH = /(?:^|\\)(?:program files(?: \(x86\))?|users\\[^\\]+\\appdata\\local\\programs)\\ai-stro\\ai-stro\.exe$/;

export type PolicyReasonCode = 'no-allowed-window' | 'outside-allowed' | 'focus-not-allowed' | 'capture-failed';

export class DesktopPolicyError extends Error {
  constructor(readonly code: PolicyReasonCode) {
    super(code);
    this.name = 'DesktopPolicyError';
  }
}

export const POLICY_REASON: Readonly<Record<PolicyReasonCode, string>> = {
  'no-allowed-window': '허용 창 없음',
  'outside-allowed': '허용 창 밖 좌표',
  'focus-not-allowed': '포커스 창이 허용 창 아님',
  'capture-failed': '캡처 불가',
};

export interface AllowedProcessContext {
  readonly selfPid: number;
  readonly selfExe: string;
}

export interface WindowRecord {
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hwnd: string;
  readonly pid: number;
  readonly exePath: string;
  readonly parentPid: number;
  /** 0이 최전면. EnumWindows 순서. */
  readonly zOrder: number;
}

export function normalizeExePath(value: string): string {
  return value.trim().replace(/\//g, '\\').replace(/\\+$/g, '').toLowerCase();
}

export function titleLooksLikeApp(title: string): boolean {
  return title.startsWith(ALLOWED_TITLE_PREFIX);
}

function realpathNormalized(exePath: string): string | null {
  try {
    return normalizeExePath(realpathSync(exePath));
  } catch {
    return null;
  }
}

export function isInstalledAppExecutable(exePath: string): boolean {
  return INSTALLED_EXE_PATH.test(normalizeExePath(exePath));
}

/** 이 프로젝트의 `node_modules\electron\...` 개발 실행 파일. 시스템 전역 electron은 거부. */
export function isElectronDevExecutable(exePath: string): boolean {
  const normalized = normalizeExePath(exePath);
  if (!normalized.includes('\\node_modules\\electron\\')) return false;
  return normalized.endsWith('\\electron.exe') || normalized.endsWith('\\electron');
}

export function isSelfOrChildPid(pid: number, context: AllowedProcessContext, parentByPid: ReadonlyMap<number, number>): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (pid === context.selfPid) return true;
  const seen = new Set<number>();
  let current = pid;
  while (!seen.has(current)) {
    seen.add(current);
    const parent = parentByPid.get(current);
    if (parent === undefined || parent <= 0 || parent === current) return false;
    if (parent === context.selfPid) return true;
    current = parent;
  }
  return false;
}

export function parentMapFromWindows(windows: readonly WindowRecord[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const window of windows) {
    if (window.pid > 0 && window.parentPid > 0) map.set(window.pid, window.parentPid);
  }
  return map;
}

export function isAllowedOwnerProcess(exePath: string, pid: number, context: AllowedProcessContext, parentByPid: ReadonlyMap<number, number>): boolean {
  if (isSelfOrChildPid(pid, context, parentByPid)) return true;
  if (normalizeExePath(exePath) === normalizeExePath(context.selfExe)) return true;
  const left = realpathNormalized(exePath);
  const right = realpathNormalized(context.selfExe);
  if (left !== null && right !== null && left === right) return true;
  if (isElectronDevExecutable(exePath)) return true;
  if (isInstalledAppExecutable(exePath)) return true;
  return false;
}

export function isAllowedWindow(window: WindowRecord, context: AllowedProcessContext, parentByPid: ReadonlyMap<number, number>): boolean {
  return titleLooksLikeApp(window.title) && isAllowedOwnerProcess(window.exePath, window.pid, context, parentByPid);
}

export function allowedWindows(windows: readonly WindowRecord[], context: AllowedProcessContext): WindowRecord[] {
  const parents = parentMapFromWindows(windows);
  return windows.filter((window) => isAllowedWindow(window, context, parents)).sort((a, b) => a.zOrder - b.zOrder);
}

export function containsPoint(window: WindowRecord, x: number, y: number): boolean {
  return x >= window.x && x < window.x + window.width && y >= window.y && y < window.y + window.height;
}

/** z-order 앞쪽이 최전면. */
export function topmostWindowAt(windows: readonly WindowRecord[], x: number, y: number): WindowRecord | null {
  const ordered = [...windows].sort((a, b) => a.zOrder - b.zOrder);
  return ordered.find((window) => containsPoint(window, x, y)) ?? null;
}

export function clickOrScrollDenied(windows: readonly WindowRecord[], allowed: readonly WindowRecord[], x: number, y: number): PolicyReasonCode | null {
  if (allowed.length === 0) return 'no-allowed-window';
  const top = topmostWindowAt(windows, x, y);
  if (top === null) return 'outside-allowed';
  if (!allowed.some((window) => window.hwnd === top.hwnd)) return 'outside-allowed';
  return null;
}

export function focusDenied(foregroundHwnd: string, allowed: readonly WindowRecord[]): PolicyReasonCode | null {
  if (allowed.length === 0) return 'no-allowed-window';
  if (!allowed.some((window) => window.hwnd === foregroundHwnd)) return 'focus-not-allowed';
  return null;
}

export function screenshotCaption(window: WindowRecord, maxWidth: number, dpi: number): string {
  const scale = window.width > maxWidth ? maxWidth / window.width : 1;
  const imageWidth = Math.max(1, Math.round(window.width * scale));
  const imageHeight = Math.max(1, Math.round(window.height * scale));
  const dpiPercent = Number.isFinite(dpi) && dpi > 0 ? Math.round((dpi / 96) * 100) : 100;
  return [
    `허용 창 "${window.title}"만 캡처했습니다.`,
    `화면 좌표 원점: (${window.x}, ${window.y})`,
    `창 크기: ${window.width}x${window.height} (축소하지 않은 화면 픽셀)`,
    `DPI 배율: ${dpiPercent}%`,
    `이미지 크기: ${imageWidth}x${imageHeight} (축소 배율 ${scale.toFixed(4)})`,
    '클릭·스크롤은 이미지 좌표가 아니라 축소하지 않은 화면 픽셀 좌표를 쓰세요.',
    `이미지 (ix, iy) → 화면 (${window.x} + ix/${scale.toFixed(4)}, ${window.y} + iy/${scale.toFixed(4)})`,
  ].join('\n');
}
