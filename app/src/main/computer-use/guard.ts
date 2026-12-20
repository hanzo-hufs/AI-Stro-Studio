import {
  DesktopPolicyError, POLICY_REASON, allowedWindows, clickOrScrollDenied, focusDenied, screenshotCaption,
  type AllowedProcessContext, type WindowRecord,
} from './allowed-window';
import { DesktopBackendError, type DesktopAction, type DesktopBackend, type DesktopKey, type DesktopWindow } from './types';

export interface DesktopInspectResult {
  readonly windows: readonly WindowRecord[];
  readonly foregroundHwnd: string;
  readonly dpi: number;
}

export interface DesktopInspectHost {
  inspect(): Promise<DesktopInspectResult>;
  captureWindow(hwnd: string, maxWidth: number): Promise<string>;
  click(action: Extract<DesktopAction, { name: 'desktop_click' }>): Promise<void>;
  type(text: string): Promise<void>;
  key(key: DesktopKey): Promise<void>;
  scroll(action: Extract<DesktopAction, { name: 'desktop_scroll' }>): Promise<void>;
}

function publicWindows(windows: readonly WindowRecord[]): DesktopWindow[] {
  return windows.map(({ title, x, y, width, height }) => ({ title, x, y, width, height }));
}

async function requireAllowed(host: DesktopInspectHost, context: AllowedProcessContext): Promise<{
  readonly inspect: DesktopInspectResult;
  readonly allowed: readonly WindowRecord[];
}> {
  const inspect = await host.inspect();
  const allowed = allowedWindows(inspect.windows, context);
  if (allowed.length === 0) throw new DesktopPolicyError('no-allowed-window');
  return { inspect, allowed };
}

/** 허용 창만 조회·캡처·조작한다. 실패하면 화면 전체로 되돌아가지 않는다. */
export function createGuardedDesktopBackend(host: DesktopInspectHost, context: AllowedProcessContext): DesktopBackend {
  return {
    async listWindows() {
      const { allowed } = await requireAllowed(host, context);
      return publicWindows(allowed);
    },
    async screenshot(maxWidth) {
      const { allowed, inspect } = await requireAllowed(host, context);
      const target = allowed[0];
      if (target === undefined) throw new DesktopPolicyError('no-allowed-window');
      try {
        const data = await host.captureWindow(target.hwnd, maxWidth);
        if (typeof data !== 'string' || data.length === 0) throw new DesktopPolicyError('capture-failed');
        return { data, text: screenshotCaption(target, maxWidth, inspect.dpi) };
      } catch (error) {
        if (error instanceof DesktopPolicyError || error instanceof DesktopBackendError) throw error;
        throw new DesktopPolicyError('capture-failed');
      }
    },
    async click(action) {
      const { inspect, allowed } = await requireAllowed(host, context);
      const denied = clickOrScrollDenied(inspect.windows, allowed, action.x, action.y);
      if (denied !== null) throw new DesktopPolicyError(denied);
      await host.click(action);
    },
    async type(text) {
      const { inspect, allowed } = await requireAllowed(host, context);
      const denied = focusDenied(inspect.foregroundHwnd, allowed);
      if (denied !== null) throw new DesktopPolicyError(denied);
      await host.type(text);
    },
    async key(key) {
      const { inspect, allowed } = await requireAllowed(host, context);
      const denied = focusDenied(inspect.foregroundHwnd, allowed);
      if (denied !== null) throw new DesktopPolicyError(denied);
      await host.key(key);
    },
    async scroll(action) {
      const { inspect, allowed } = await requireAllowed(host, context);
      const denied = clickOrScrollDenied(inspect.windows, allowed, action.x, action.y);
      if (denied !== null) throw new DesktopPolicyError(denied);
      await host.scroll(action);
    },
  };
}

export { POLICY_REASON };
