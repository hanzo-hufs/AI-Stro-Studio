import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, protocol, session, shell, WebContentsView } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createWindowOptions,
  isBorderlessFullscreenToggleInput,
  TITLE_BAR_OVERLAY_COLORS,
  toggleBorderlessFullscreen,
  type MainThemeName,
} from './window-options';
import { probeNodePty } from './pty-probe';
import { createWindowsLidMonitor } from './away/windows-lid';
import { createAppServices, type AppServices, type PushFn } from './ipc/app-services';
import { shouldBlockQuit } from './projects/restructure';
import { decideQuit, type QuitDecision } from './shutdown';
import { isEventChannel } from './ipc/channels';
import { createAppUrlMatcher, isTrustedIpcSender, registerIpcHandlers, senderFactsFromEvent } from './ipc/guard';
import { ASSET_SCHEME, createAssetRegistry } from './preview/asset-registry';
import {
  configureIsolatedSession,
  createIsolatedViewManager,
  PREVIEW_PARTITION,
  type SessionLike,
  type ViewLike,
} from './preview/isolated-view';
import { readPreviewAsset, resolvePreviewPath } from './preview/safe-path';
import { isAllowedExternalBrowserUrl } from './security/external-url';

// `electron . --smoke`: 창을 띄우지 않고 렌더러 로드 · node-pty · IPC 브리지 왕복만 확인한 뒤 종료한다.
const isSmoke = process.argv.includes('--smoke');
const SMOKE_TIMEOUT_MS = 30_000;
const QUIT_CLEANUP_TIMEOUT_MS = 8_000;
const RENDERER_RECOVERY_WINDOW_MS = 30_000;
const RENDERER_RECOVERY_MAX_RELOADS = 2;

let mainWindow: BrowserWindow | null = null;
let services: AppServices | null = null;
let previewHost: ReturnType<typeof createIsolatedViewManager> | null = null;

/** 이 시간 안에 미처리 예외가 한도만큼 쌓이면 상태가 깨진 것으로 보고 정리 후 종료한다. */
const FATAL_BURST_WINDOW_MS = 10_000;
const FATAL_BURST_LIMIT = 5;
const fatalTimestamps: number[] = [];
let fatalExitStarted = false;

/** 메모리 고갈이거나 짧은 시간에 미처리 예외가 반복되면 복구할 수 없다고 본다. */
function isUnrecoverable(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | null | undefined)?.code;
  if (code === 'ERR_WORKER_OUT_OF_MEMORY' || code === 'ENOMEM') return true;
  const now = Date.now();
  fatalTimestamps.push(now);
  while (now - fatalTimestamps[0]! > FATAL_BURST_WINDOW_MS) fatalTimestamps.shift();
  return fatalTimestamps.length >= FATAL_BURST_LIMIT;
}

/** 자식 프로세스가 남지 않게 서비스를 정리한 뒤 실패 코드로 끝낸다. 정리가 늦어도 제한 시간 뒤에는 끝낸다. */
function exitAfterCleanup(): void {
  if (fatalExitStarted) return;
  fatalExitStarted = true;
  const exit = (): void => app.exit(1);
  const deadline = setTimeout(exit, QUIT_CLEANUP_TIMEOUT_MS);
  void Promise.resolve()
    .then(() => { previewHost?.disposeAll(); })
    .catch(() => undefined)
    .then(() => services?.dispose())
    .catch(() => undefined)
    .finally(() => { clearTimeout(deadline); exit(); });
}

// CRASH-C03: services 준비 전에도 미처리 예외/거부를 놓치지 않도록 모듈 최상단에서 선등록한다.
process.on('uncaughtException', (error) => {
  if (services === null) console.error('[AI-Stro main] uncaughtException:', error);
  else services.recordError('main.uncaughtException', error);
  if (isUnrecoverable(error)) exitAfterCleanup();
});
process.on('unhandledRejection', (reason) => {
  if (services === null) console.error('[AI-Stro main] unhandledRejection:', reason);
  else services.recordError('main.unhandledRejection', reason);
});

// CRASH-C01: 스모크 외에는 단일 인스턴스 락을 선점하고, 이미 실행 중이면 즉시 종료한다.
const gotSingleInstanceLock = isSmoke ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else if (!isSmoke) {
  app.on('second-instance', () => {
    const win = mainWindow;
    if (win === null || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  });
}

// 격리 프리뷰용 앱 전용 스킴. ready 전에 등록해야 한다(standard·secure, 메인 창 세션에는 처리기를 달지 않음).
protocol.registerSchemesAsPrivileged([
  { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: true } },
]);

const devUrl = !app.isPackaged ? process.env['VITE_DEV_SERVER_URL'] : undefined;
const isLoopbackDev = typeof devUrl === 'string' && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(devUrl);
const rendererFile = path.join(__dirname, '../../renderer/index.html');

/** 메인 → 렌더러 푸시: C-02 이벤트 채널만, 메인 창에만. */
const push: PushFn = (channel, payload) => {
  if (!isEventChannel(channel)) return;
  const win = mainWindow;
  if (win === null || win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
  try {
    win.webContents.send(channel, payload);
  } catch (error) {
    if (channel === 'setup:helper-chunk') console.warn('[AI-Stro push] 설정 도우미 이벤트 전송 실패');
    else console.warn('[AI-Stro push] send 실패:', error);
  }
};

function createMainWindow(theme: MainThemeName): BrowserWindow {
  const icon = path.join(app.getAppPath(), 'resources', 'icon.png');
  const win = new BrowserWindow({
    ...createWindowOptions(path.join(__dirname, 'preload.js'), theme),
    ...(existsSync(icon) ? { icon } : {}),
  });

  // QR 스캔용 영상 전용 카메라와 메인 프레임의 안전한 클립보드 쓰기만 허용한다.
  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const fromMainFrame = webContents === win.webContents && details.isMainFrame;
    if (permission === 'clipboard-sanitized-write') {
      callback(fromMainFrame);
      return;
    }
    const mediaTypes = (details as { readonly mediaTypes?: readonly string[] } | undefined)?.mediaTypes;
    const isVideoOnlyCamera =
      permission === 'media'
      && Array.isArray(mediaTypes)
      && mediaTypes.length === 1
      && mediaTypes[0] === 'video';
    callback(isVideoOnlyCamera && fromMainFrame);
  });
  win.webContents.session.setPermissionCheckHandler((webContents, permission, _requestingOrigin, details) => {
    const fromMainFrame = webContents === win.webContents && details.isMainFrame;
    if (permission === 'clipboard-sanitized-write') return fromMainFrame;
    const mediaType = (details as { readonly mediaType?: string } | undefined)?.mediaType;
    return permission === 'media' && mediaType === 'video' && fromMainFrame;
  });

  // 허용된 공식 HTTPS 링크는 기본 브라우저로 열고 Electron 내부 탐색은 차단한다.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalBrowserUrl(url)) {
      void shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  win.webContents.on('context-menu', (_event, params) => {
    const { editFlags, isEditable, selectionText } = params;
    if (!isEditable && selectionText.trim().length === 0) return;

    Menu.buildFromTemplate([
      { label: '실행 취소', role: 'undo', enabled: editFlags.canUndo, visible: isEditable },
      { label: '다시 실행', role: 'redo', enabled: editFlags.canRedo, visible: isEditable },
      { label: '잘라내기', role: 'cut', enabled: editFlags.canCut, visible: isEditable },
      { label: '복사', role: 'copy', enabled: editFlags.canCopy },
      { label: '붙여넣기', role: 'paste', enabled: editFlags.canPaste, visible: isEditable },
      { label: '모두 선택', role: 'selectAll', enabled: editFlags.canSelectAll },
    ]).popup({ window: win });
  });

  // F11 단독 입력 시 테두리 없는 전체화면 창 모드(borderless fullscreen)를 토글한다.
  win.webContents.on('before-input-event', (event, input) => {
    if (!isBorderlessFullscreenToggleInput(input)) return;
    event.preventDefault();
    toggleBorderlessFullscreen(win);
  });

  // TASK-356 · REQ-1 (`DEC-502` ④): 렌더러 비정상 종료·응답 없음 시 검은 화면 방치 대신 로그 기록 및 제한된 안전 자동 재로드.
  const rendererRecoveryTimestamps: number[] = [];
  const loadMainRenderer = (): void => {
    if (win.isDestroyed()) return;
    if (devUrl && isLoopbackDev) {
      void win.loadURL(devUrl).catch((error) => {
        console.error('[AI-Stro renderer] loadURL 실패:', error);
        services?.recordError('renderer.loadURL', error);
      });
    } else {
      void win.loadFile(rendererFile).catch((error) => {
        console.error('[AI-Stro renderer] loadFile 실패:', error);
        services?.recordError('renderer.loadFile', error);
      });
    }
  };
  win.webContents.on('render-process-gone', (_event, details) => {
    const message = `렌더러 프로세스 종료: reason=${details.reason} exitCode=${details.exitCode}`;
    console.error(`[AI-Stro renderer] ${message}`);
    services?.recordError('renderer.render-process-gone', new Error(message));
    if (isSmoke) {
      app.exit(1);
      return;
    }
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    while (rendererRecoveryTimestamps.length > 0 && now - rendererRecoveryTimestamps[0]! > RENDERER_RECOVERY_WINDOW_MS) {
      rendererRecoveryTimestamps.shift();
    }
    if (rendererRecoveryTimestamps.length >= RENDERER_RECOVERY_MAX_RELOADS) {
      console.error('[AI-Stro renderer] 30초 내 자동 재로드 한도(2회)를 초과해 재로드를 중단합니다.');
      return;
    }
    rendererRecoveryTimestamps.push(now);
    loadMainRenderer();
  });
  win.on('unresponsive', () => {
    const message = '렌더러 창이 응답하지 않습니다 (unresponsive).';
    console.error(`[AI-Stro renderer] ${message}`);
    services?.recordError('renderer.unresponsive', new Error(message));
  });

  win.once('ready-to-show', () => {
    if (!isSmoke) win.show();
  });
  win.on('close', (event) => {
    // TASK-180(Q-27:2): 열린 세션이 있으면 창을 닫지 않고 안전 종료(모달)를 시작한다. 진행 중이면 그대로 둔다. 개편 동결·세션 0건·정리 완료는 예전처럼 닫는다.
    const decision = currentQuitDecision();
    if (decision === 'start-safe-shutdown' || decision === 'wait') {
      event.preventDefault();
      if (decision === 'start-safe-shutdown') services?.shutdown.start(false);
      return;
    }
    previewHost?.disposeAll();
  });
  win.on('closed', () => {
    if (mainWindow === win) {
      previewHost?.disposeAll();
      previewHost = null;
      mainWindow = null;
    }
  });

  loadMainRenderer();
  return win;
}

/** 비영구 세션을 쓰는 격리 프리뷰 뷰를 메인 창에 붙인다. */
function createPreviewHost(win: BrowserWindow, roots: () => string[]) {
  const previewSession = session.fromPartition(PREVIEW_PARTITION, { cache: false });
  const assets = createAssetRegistry();
  const manager = createIsolatedViewManager({
    createView: (preferences) => {
      const view = new WebContentsView({ webPreferences: { ...preferences } });
      view.webContents.on('before-input-event', (event, input) => {
        if (!isBorderlessFullscreenToggleInput(input)) return;
        event.preventDefault();
        toggleBorderlessFullscreen(win);
      });
      return view as unknown as ViewLike;
    },
    host: {
      addChildView: (view) => {
        if (!win.isDestroyed()) win.contentView.addChildView(view as unknown as WebContentsView);
      },
      removeChildView: (view) => {
        // 창이 이미 파괴된 뒤(closed)의 정리에서는 건너뛴다(리뷰 반영).
        if (!win.isDestroyed()) win.contentView.removeChildView(view as unknown as WebContentsView);
      },
    },
    assets,
    resolveFile: (filePath) => resolvePreviewPath(roots(), filePath),
    clearStorageData: () => previewSession.clearStorageData(),
  });
  configureIsolatedSession(previewSession as unknown as SessionLike, {
    assets,
    allowedOrigins: () => manager.allowedOrigins(),
    readAsset: (entry, range) => readPreviewAsset(roots(), entry.path, range),
  });
  return manager;
}

async function waitForRenderedRoot(win: BrowserWindow): Promise<number> {
  for (let i = 0; i < 30; i += 1) {
    const count = (await win.webContents.executeJavaScript(
      "document.getElementById('root')?.childElementCount ?? 0",
    )) as number;
    if (count > 0) return count;
    await new Promise((r) => setTimeout(r, 100));
  }
  return 0;
}

function runSmoke(win: BrowserWindow): void {
  const timer = setTimeout(() => {
    console.error('[AI-Stro smoke] 시간 초과');
    app.exit(2);
  }, SMOKE_TIMEOUT_MS);

  win.webContents.once('did-fail-load', (_event, code, description) => {
    clearTimeout(timer);
    console.error(`[AI-Stro smoke] 렌더러 로드 실패: ${code} ${description}`);
    app.exit(1);
  });

  win.webContents.once('did-finish-load', () => {
    void (async () => {
      const rendered = await waitForRenderedRoot(win);
      const title = (await win.webContents.executeJavaScript('document.title')) as string;
      // 동봉한 Pretendard @font-face가 실제로 'loaded' 상태인지 확인한다(document.fonts.check는 미선언 폰트도 true를 돌려줄 수 있음).
      const fontReady = (await win.webContents.executeJavaScript(
        "document.fonts.load('16px \"Pretendard Variable\"', '가').then(() => [...document.fonts].some((f) => f.family.includes('Pretendard') && f.status === 'loaded'))",
      )) as boolean;
      // preload 브리지 노출 + 가드를 통과하는 실제 왕복(queue:list) + 허용 목록 밖 채널 즉시 거부.
      const ipcBridge = (await win.webContents.executeJavaScript(
        `(async () => {
          const ipc = window.aiStro && window.aiStro.ipc;
          if (!ipc || typeof ipc.invoke !== 'function' || typeof ipc.send !== 'function' || typeof ipc.on !== 'function') return { exposed: false, roundTrip: false, rejectsUnknown: false };
          let roundTrip = false;
          try { const r = await ipc.invoke('queue:list', {}); roundTrip = !!r && Array.isArray(r.items); } catch { roundTrip = false; }
          let rejectsUnknown = false;
          try { ipc.invoke('shell:exec', {}); } catch { rejectsUnknown = true; }
          return { exposed: true, roundTrip, rejectsUnknown };
        })()`,
      )) as { exposed: boolean; roundTrip: boolean; rejectsUnknown: boolean };
      const pty = await probeNodePty();
      clearTimeout(timer);
      const result = {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        modules: process.versions.modules,
        title,
        rendered,
        fontReady,
        pty,
        ipcBridge,
      };
      console.log(`[AI-Stro smoke] ${JSON.stringify(result)}`);
      const ipcOk = ipcBridge.exposed && ipcBridge.roundTrip && ipcBridge.rejectsUnknown;
      await services?.dispose().catch(() => undefined);
      app.exit(rendered > 0 && fontReady && pty.ok && ipcOk ? 0 : 1);
    })();
  });
}

// Electron 기본 메뉴를 만들지 않도록 ready 전에 끈다. 개발 모드 메뉴는 ready 뒤에 만든다.
if (app.isPackaged) Menu.setApplicationMenu(null);

if (gotSingleInstanceLock) {
  void app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('dev.aistro.conductor');
  if (!app.isPackaged) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: '편집', submenu: [
        { role: 'undo', label: '실행 취소' },
        { role: 'redo', label: '다시 실행' },
        { type: 'separator' },
        { role: 'cut', label: '잘라내기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '모두 선택' },
      ] },
      { label: '보기', submenu: [
        { role: 'reload', label: '새로고침' },
        { role: 'toggleDevTools', label: 'DevTools 전환' },
      ] },
    ]));
  }
  const lidMonitor = process.platform === 'win32' && !isSmoke ? createWindowsLidMonitor(error => {
    if (services === null) console.warn(error.message);
    else services.recordError('away.lid', error);
  }) : null;
  services = await createAppServices({
    userDataDir: app.getPath('userData'),
    ...(process.platform === 'win32' ? { awayPower: {
      onLockScreen: listener => {
        powerMonitor.on('lock-screen', listener);
        return () => { powerMonitor.removeListener('lock-screen', listener); };
      },
      onUnlockScreen: listener => {
        powerMonitor.on('unlock-screen', listener);
        return () => { powerMonitor.removeListener('unlock-screen', listener); };
      },
      getSystemIdleState: seconds => powerMonitor.getSystemIdleState(seconds),
      ...lidMonitor,
    } } : {}),
    resourcesPath: process.resourcesPath,
    push,
    pickExportDest: async projectName => {
      const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      const name = projectName.replace(/[<>:"/\\|?*\x00-\x1f]/gu, '_');
      const options: Electron.SaveDialogOptions = {
        defaultPath: name + '-' + date + '.aistro.zip',
        filters: [{ name: 'AI-Stro 프로젝트 번들', extensions: ['aistro.zip'] }],
        properties: ['dontAddToRecent'],
      };
      const owner = mainWindow;
      const result = owner === null || owner.isDestroyed()
        ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(owner, options);
      return { canceled: result.canceled, filePath: result.filePath ?? null };
    },
    pickImportFile: async () => {
      const options: Electron.OpenDialogOptions = {
        filters: [{ name: 'AI-Stro 프로젝트 번들', extensions: ['aistro.zip', 'zip'] }],
        properties: ['openFile', 'dontAddToRecent'],
      };
      const owner = mainWindow;
      const result = owner === null || owner.isDestroyed()
        ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(owner, options);
      return { canceled: result.canceled, filePath: result.filePaths[0] ?? null };
    },
    pickDirectory: async (defaultPath) => {
      const owner = mainWindow;
      const options: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
        ...(defaultPath === undefined ? {} : { defaultPath }),
      };
      const result = owner === null || owner.isDestroyed()
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(owner, options);
      return { canceled: result.canceled, dirPath: result.canceled ? null : (result.filePaths[0] ?? null) };
    },
    openExternalUrl: (url) => shell.openExternal(url, { activate: true }),
    openPath: (filePath) => shell.openPath(filePath),
    trashItem: (dir) => shell.trashItem(dir),
    getPreviewHost: () => quitCleanupDone ? null : previewHost,
    // TASK-180: 안전 종료의 마지막 두 단계. 정리를 이미 마쳤다고 표시한 뒤 종료해 `before-quit`가 정리를 되풀이하지 않게 한다.
    shutdownHooks: {
      cleanupPreview: () => { previewHost?.disposeAll(); },
      quit: () => { quitCleanupDone = true; app.quit(); },
    },
    // TASK-266: 패키징된 앱만 백그라운드 확인. `app.quit()`은 설치기 spawn 성공 뒤에만.
    updater: {
      enableBackground: app.isPackaged && !isSmoke,
      currentVersion: app.getVersion(),
      onInstallerLaunched: () => { quitCleanupDone = true; app.quit(); },
    },
    onGlobalThemeChanged: (theme) => {
      if (process.platform !== 'win32') return;
      if (mainWindow === null || mainWindow.isDestroyed()) return;
      mainWindow.setTitleBarOverlay(TITLE_BAR_OVERLAY_COLORS[theme]);
    },
  });

  const isAppUrl = createAppUrlMatcher(pathToFileURL(rendererFile).href, devUrl && isLoopbackDev ? new URL(devUrl).origin : null);
  registerIpcHandlers(ipcMain, {
    isTrusted: (event) => {
      const facts = senderFactsFromEvent(event);
      return facts !== null && isTrustedIpcSender(facts, {
        expectedSenderId: () => (mainWindow !== null && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()
          ? mainWindow.webContents.id
          : null),
        isAppUrl,
      });
    },
    handlers: services.handlers,
  });

  const initialTheme = await services.readGlobalTheme();
  const win = createMainWindow(initialTheme);
  mainWindow = win;
  const appServices = services;
  previewHost = createPreviewHost(win, () => appServices.previewRoots());
  win.webContents.once('did-finish-load', () => {
    if (isSmoke) return;
    void appServices.probeQuota().catch(error => appServices.recordError('quota.startup', error));
    appServices.scheduleModelCatalogRefresh();
  });
  if (isSmoke) runSmoke(win);
  }).catch((error) => {
    console.error('[AI-Stro main] 초기화 실패:', error);
    services?.recordError('main.whenReady', error);
    exitAfterCleanup();
  });
}

// 종료 전 정리: 모든 PTY 트리 종료 → 허브 워처 닫기 → 격리 프리뷰 뷰·자산 정리(고아 프로세스 0).
let quitCleanupDone = false;
let quitCleanupInFlight = false;
/** TASK-178: 조직 개편 중 막힌 종료를 개편이 끝난 뒤 이어서 처리하는 감시(없으면 null). */
let restructureQuitWatch: ReturnType<typeof setInterval> | null = null;
/** TASK-180: 창 닫기와 `before-quit`가 같이 쓰는 판정(우선순위: 정리 완료 → 조직 개편 동결 → 안전 종료 진행 중 → 세션 0건 → 안전 종료 시작). */
function currentQuitDecision(frozen: boolean = shouldBlockQuit({ isAnyFrozen: () => services?.isRestructureFrozen() === true })): QuitDecision {
  return decideQuit({
    cleanupDone: quitCleanupDone,
    restructureFrozen: frozen,
    shutdownActive: services?.shutdown.isActive() === true,
    // 창이 없으면 진행 모달·취소·강제 종료 버튼을 보여 줄 수 없으므로 안전 종료를 시작하지 않고 예전처럼 정리 후 종료한다(보이지 않는 곳에서 몇 분을 쓰지 않게).
    hasActiveSessions: mainWindow !== null && !mainWindow.isDestroyed() && services?.shutdown.hasActiveSessions() === true,
  });
}
app.on('before-quit', (event) => {
  // TASK-178(Q-32) 동결 가드 판정이 가장 먼저다(안전 종료·빠른 종료보다 우선) — 같은 값을 공용 판정에 넘긴다.
  const decision = currentQuitDecision(shouldBlockQuit({ isAnyFrozen: () => services?.isRestructureFrozen() === true }));
  if (decision === 'proceed') return;
  if (decision === 'wait' || decision === 'start-safe-shutdown') {
    // TASK-180(Q-27:2): 열린 세션이 있으면 바로 끄지 않고 안전 종료(5단계)를 시작한다. 끝나면 `quit` 훅이 실제로 앱을 종료한다.
    event.preventDefault();
    if (decision === 'start-safe-shutdown') services?.shutdown.start(false);
    return;
  }
  // TASK-178(Q-32): 조직 개편을 실행하는 동안(역할 구성을 바꾸는 중)에는 종료를 보류한다(로컬 가드). 끝나면 다시 종료할 수 있다.
  if (decision === 'block-frozen') {
    event.preventDefault();
    // 창을 닫아 종료가 시작된 경우(window-all-closed → app.quit)에도 창 없는 프로세스가 남지 않도록, 개편이 끝나면 자동으로 다시 종료한다.
    if (restructureQuitWatch === null) {
      const watch = setInterval(() => {
        if (services?.isRestructureFrozen() === true) return;
        clearInterval(watch);
        restructureQuitWatch = null;
        app.quit();
      }, 500);
      restructureQuitWatch = watch;
      void dialog.showMessageBox({ type: 'info', buttons: ['확인'], title: 'AI-Stro', message: '조직 개편을 실행하는 중입니다.', detail: '역할 구성이 바뀌는 동안에는 종료할 수 없습니다. 개편이 끝나면 자동으로 종료합니다.' }).catch(() => undefined);
    }
    return;
  }
  event.preventDefault();
  if (quitCleanupInFlight) return;
  quitCleanupInFlight = true;
  previewHost?.disposeAll();
  const cleanup = services?.dispose() ?? Promise.resolve();
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, QUIT_CLEANUP_TIMEOUT_MS));
  void Promise.race([cleanup.catch(() => undefined), deadline]).finally(() => {
    quitCleanupDone = true;
    quitCleanupInFlight = false;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
