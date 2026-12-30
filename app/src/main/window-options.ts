import type { BrowserWindowConstructorOptions } from 'electron';

export type MainThemeName = 'nocturne' | 'paper';

// 렌더러 보안 기본값. 렌더러는 Node에 접근하지 못하고, preload가 노출한 API만 쓴다.
export const SECURE_WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
} as const;

export const TITLE_BAR_HEIGHT = 36;

export const TITLE_BAR_OVERLAY_COLORS: Record<MainThemeName, { readonly color: string; readonly symbolColor: string; readonly height: number }> = {
  nocturne: { color: '#0F1012', symbolColor: '#F3F2EE', height: TITLE_BAR_HEIGHT },
  paper: { color: '#E9E8E4', symbolColor: '#191918', height: TITLE_BAR_HEIGHT },
};

export interface WindowKeyInputLike {
  readonly type: string;
  readonly key: string;
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
  readonly isAutoRepeat?: boolean;
}

export interface FullscreenWindowLike {
  isDestroyed(): boolean;
  isFullScreen(): boolean;
  setFullScreen(flag: boolean): void;
}

/** F11 단독 keyDown 입력만 테두리 없는 전체화면 창 모드 토글로 인식한다. */
export function isBorderlessFullscreenToggleInput(input: WindowKeyInputLike): boolean {
  return input.type === 'keyDown'
    && input.key === 'F11'
    && !input.control
    && !input.alt
    && !input.meta
    && !input.shift
    && !input.isAutoRepeat;
}

/** 테두리 없는 전체화면 창 모드(Windows Electron borderless fullscreen)를 토글한다. */
export function toggleBorderlessFullscreen(win: FullscreenWindowLike): boolean {
  if (win.isDestroyed()) return false;
  const next = !win.isFullScreen();
  win.setFullScreen(next);
  return next;
}

export function createWindowOptions(preloadPath: string, theme: MainThemeName = 'nocturne'): BrowserWindowConstructorOptions {
  return {
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'AI-Stro',
    backgroundColor: '#0F1012',
    fullscreenable: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: TITLE_BAR_OVERLAY_COLORS[theme],
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      webviewTag: false,
      preload: preloadPath,
    },
  };
}
