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

export function createWindowOptions(preloadPath: string, theme: MainThemeName = 'nocturne'): BrowserWindowConstructorOptions {
  return {
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'AI-Stro',
    backgroundColor: '#0F1012',
    titleBarStyle: 'hidden',
    titleBarOverlay: TITLE_BAR_OVERLAY_COLORS[theme],
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: preloadPath,
    },
  };
}
