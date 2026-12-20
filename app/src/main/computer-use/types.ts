export const DESKTOP_SERVER_NAME = 'ai_stro_desktop';
export const ESTOP_ENV = 'AISTRO_COMPUTER_USE_ESTOP_FILE';
export const LEASE_ENV = 'AISTRO_COMPUTER_USE_LEASE_FILE';
export const LEASE_SESSION_ENV = 'AISTRO_COMPUTER_USE_SESSION_ID';
export const LEASE_HELD_MESSAGE = '다른 AI 세션이 화면 제어를 점유 중입니다';
export const LEASE_NOT_GRANTED_MESSAGE = '사용자가 아직 [1회 화면 제어 허가]를 승인하지 않았습니다. 상단 배너 또는 세션 헤더에서 허가해 주세요.';
export const MAX_WINDOW_COUNT = 40;
export const MAX_PNG_BYTES = 16 * 1024 * 1024;
export const DESKTOP_KEYS = [
  'Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Up', 'Down', 'Left', 'Right',
  'Home', 'End', 'PageUp', 'PageDown', 'Ctrl+C', 'Ctrl+V', 'Ctrl+A', 'Ctrl+Z',
] as const;
export const BUTTONS = ['left', 'right', 'middle'] as const;
export const CONTROL_CHAR = /[\x00-\x1f\x7f]/;

export type DesktopKey = typeof DESKTOP_KEYS[number];
export type DesktopButton = typeof BUTTONS[number];

export class DesktopBackendError extends Error {
  constructor(readonly code: 'unsupported-platform' | 'estop') { super(code); }
}

export interface DesktopWindow {
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type DesktopAction =
  | { readonly name: 'desktop_screenshot'; readonly maxWidth: number }
  | { readonly name: 'desktop_list_windows' }
  | { readonly name: 'desktop_click'; readonly x: number; readonly y: number; readonly button: DesktopButton; readonly doubleClick: boolean }
  | { readonly name: 'desktop_type'; readonly text: string }
  | { readonly name: 'desktop_key'; readonly key: DesktopKey }
  | { readonly name: 'desktop_scroll'; readonly x: number; readonly y: number; readonly deltaY: number };

export type DesktopScreenshot = string | { readonly data: string; readonly text: string };

export interface DesktopBackend {
  screenshot(maxWidth: number): Promise<DesktopScreenshot>;
  listWindows(): Promise<readonly DesktopWindow[]>;
  click(action: Extract<DesktopAction, { name: 'desktop_click' }>): Promise<void>;
  type(text: string): Promise<void>;
  key(key: DesktopKey): Promise<void>;
  scroll(action: Extract<DesktopAction, { name: 'desktop_scroll' }>): Promise<void>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cleanWindows(value: unknown): DesktopWindow[] {
  if (!Array.isArray(value)) throw new Error('Invalid window list');
  const windows: DesktopWindow[] = [];
  for (const item of value.slice(0, MAX_WINDOW_COUNT)) {
    if (!isRecord(item)) continue;
    const { title, x, y, width, height } = item;
    if (typeof title !== 'string' || typeof x !== 'number' || typeof y !== 'number'
      || typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0
      || ![x, y, width, height].every(Number.isSafeInteger)) continue;
    const clean = title.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 300);
    if (clean !== '') windows.push({ title: clean, x, y, width, height });
  }
  return windows;
}
