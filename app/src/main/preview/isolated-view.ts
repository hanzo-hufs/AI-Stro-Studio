import { isAllowedLocalhostUrl } from '../../../contracts/preview-viewer';
import { ASSET_SCHEME, isEntryUrl, isHtmlEntry, parseAssetRequest, type AssetEntry, type AssetRegistry } from './asset-registry';
import { readPreviewStaticAsset, type PreviewAssetReadResult, type PreviewReadResult, type ResolvedPreviewPath } from './safe-path';

/**
 * 격리 프리뷰 호스트(TASK-014 §4-1 9항목 · TASK-019 REQ-2).
 * - 프리뷰는 메인 창과 다른 비영구 세션에서 연다(preload·IPC·쿠키·스토리지 공유 없음).
 * - 팝업·다운로드·장치/권한 요청·허용 밖 탐색·리다이렉트·하위 요청을 모두 거부한다.
 * - 자산은 UUID를 통해 노출하고, 응답 직전에 메인에서 파일을 다시 검증한다.
 * Electron 객체는 아래 최소 인터페이스로 주입받아 단위 테스트에서 가짜로 바꿔 끼운다.
 */

export const PREVIEW_PARTITION = 'aistro-preview-isolated';

/** preload 키가 없다는 점이 핵심이다(메인 창 브리지가 프리뷰에 절대 붙지 않음). */
export const PREVIEW_WEB_PREFERENCES = Object.freeze({
  partition: PREVIEW_PARTITION,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  /** Chromium 내장 PDF 뷰어용. */
  plugins: true,
  spellcheck: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
} as const);

/** Chromium 내장 PDF 뷰어 확장(PDF 문서 표시에 필요한 내부 하위 요청만 허용). */
const PDF_VIEWER_ORIGIN = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

export interface PreviewUrlContext {
  readonly assets: AssetRegistry;
  readonly allowedOrigins: ReadonlySet<string>;
}

function localhostOrigin(value: string): string | null {
  if (!isAllowedLocalhostUrl(value)) return null;
  try {
    const url = new URL(value);
    if (url.username !== '' || url.password !== '' || url.port === '0') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** 탐색 허용: 등록된 자산 URL 또는 신뢰 UI가 등록한 localhost origin(포트까지 정확히 일치). */
export function isAllowedPreviewUrl(value: string, ctx: PreviewUrlContext): boolean {
  if (value.toLowerCase().startsWith(`${ASSET_SCHEME}:`)) {
    return ctx.assets.resolve(value) !== null;
  }
  const origin = localhostOrigin(value);
  return origin !== null && ctx.allowedOrigins.has(origin);
}

function isAllowedPreviewRequest(value: string, ctx: PreviewUrlContext): boolean {
  return isAllowedPreviewUrl(value, ctx) || value.startsWith(PDF_VIEWER_ORIGIN);
}

// ── 세션 구성 ─────────────────────────────────────────────────────────

export interface SessionLike {
  setPermissionRequestHandler(handler: (webContents: unknown, permission: string, callback: (granted: boolean) => void) => void): void;
  setPermissionCheckHandler(handler: () => boolean): void;
  setDevicePermissionHandler?(handler: () => boolean): void;
  clearStorageData?(): Promise<void> | void;
  on(event: 'will-download', listener: (event: { preventDefault(): void }, item: { cancel(): void }) => void): void;
  readonly protocol: { handle(scheme: string, handler: (request: Request) => Promise<Response>): void };
  readonly webRequest: {
    onBeforeRequest(listener: (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void): void;
  };
}

export interface AssetProtocolDeps {
  readonly assets: AssetRegistry;
  /** 메인 검증 읽기(허용 루트·realpath·실제 크기). */
  readonly readAsset: (entry: AssetEntry, range?: string) => Promise<PreviewAssetReadResult>;
}

const FAIL_STATUS: Readonly<Record<Extract<PreviewReadResult, { ok: false }>['reason'], number>> = {
  'not-allowed': 403,
  'not-found': 404,
  'too-large': 413,
  unsupported: 415,
  'read-failed': 500,
};

/** 문서형 자산(PDF 제외)에 거는 응답 CSP: 스크립트·외부 요청·폼·프레임 삽입 금지. */
const ASSET_CSP = [
  "default-src 'none'",
  "connect-src 'none'",
  `img-src ${ASSET_SCHEME}: data:`,
  `media-src ${ASSET_SCHEME}:`,
  "style-src 'unsafe-inline'",
  'font-src data:',
  "script-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const HTML_CSP = ASSET_CSP
  .replace("style-src 'unsafe-inline'", `style-src 'self' 'unsafe-inline' ${ASSET_SCHEME}:`)
  .replace("script-src 'none'", `script-src 'self' 'unsafe-inline' ${ASSET_SCHEME}:`)
  .replace('font-src data:', `font-src 'self' data: ${ASSET_SCHEME}:`)
  .replace(`img-src ${ASSET_SCHEME}: data:`, `img-src 'self' data: ${ASSET_SCHEME}:`);

export function createAssetProtocolHandler(deps: AssetProtocolDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
      const entry = deps.assets.resolve(request.url);
      const assetRequest = parseAssetRequest(request.url);
      if (entry === null || assetRequest === null) return new Response(null, { status: 404 });
      const relativePath = isEntryUrl(entry, assetRequest.relativePath) ? undefined : assetRequest.relativePath;
      const media = relativePath === undefined && (entry.kind === 'video' || entry.kind === 'audio');
      const range = media && request.method === 'GET' ? request.headers.get('range') : null;
      let result: PreviewAssetReadResult;
      if (relativePath === undefined) {
        result = await (range === null ? deps.readAsset(entry) : deps.readAsset(entry, range));
      } else {
        if (!entry.validateWorkspaceEntry) return new Response(null, { status: 403 });
        result = await readPreviewStaticAsset(entry.path, relativePath, entry.validateWorkspaceEntry);
      }
      if (deps.assets.resolve(request.url) !== entry) return new Response(null, { status: 404 });
      if (!result.ok) {
        if (result.reason === 'range-not-satisfiable') {
          return new Response(null, { status: 416, headers: {
            'accept-ranges': 'bytes', 'content-range': `bytes */${result.size}`, 'cache-control': 'no-store',
          } });
        }
        return new Response(null, { status: FAIL_STATUS[result.reason] });
      }
      if (relativePath === undefined && result.kind !== entry.kind) return new Response(null, { status: 404 });
      const headers: Record<string, string> = {
        // Chromium에서 CSV·YAML 등도 다운로드 대신 동일한 텍스트 문서로 표시한다.
        'content-type': result.kind === 'text' ? 'text/plain; charset=utf-8' : result.mime,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'cross-origin-resource-policy': 'same-origin',
      };
      // 내장 PDF 뷰어는 플러그인 문서라 object-src 제한을 걸지 않는다(PDF는 스크립트를 실행하지 않는 뷰어로 열림).
      if (result.kind !== 'pdf') {
        headers['content-security-policy'] = relativePath === undefined && isHtmlEntry(entry)
          && result.mime === 'text/html; charset=utf-8' ? HTML_CSP : ASSET_CSP;
      }
      if (media) headers['accept-ranges'] = 'bytes';
      const contentRange = media && 'contentRange' in result ? result.contentRange : undefined;
      if (contentRange !== undefined) headers['content-range'] = contentRange;
      headers['content-length'] = String(result.data.byteLength);
      return new Response(request.method === 'HEAD' ? null : result.data as Uint8Array<ArrayBuffer>, { status: contentRange === undefined ? 200 : 206, headers });
    } catch {
      return new Response(null, { status: 500 });
    }
  };
}

export interface IsolatedSessionContext extends AssetProtocolDeps {
  readonly allowedOrigins: () => ReadonlySet<string>;
}

/** 프리뷰 전용 세션에만 적용한다(메인 창 기본 세션에는 aistro-asset을 등록하지 않음). */
export function configureIsolatedSession(ses: SessionLike, ctx: IsolatedSessionContext): void {
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler?.(() => false);
  ses.on('will-download', (event, item) => {
    event.preventDefault();
    item.cancel();
  });
  ses.protocol.handle(ASSET_SCHEME, createAssetProtocolHandler(ctx));
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedPreviewRequest(details.url, { assets: ctx.assets, allowedOrigins: ctx.allowedOrigins() }) });
  });
}

// ── 뷰 수명 관리 ──────────────────────────────────────────────────────

export interface PreviewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type NavigationEvent = { readonly url?: string; preventDefault(): void };

export interface ViewLike {
  readonly webContents: {
    setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
    on(event: 'will-navigate' | 'will-redirect' | 'will-frame-navigate', listener: (event: NavigationEvent, url?: string) => void): void;
    once?(event: 'destroyed', listener: () => void): void;
    loadURL(url: string): Promise<void>;
    close(): void;
    isDestroyed(): boolean;
  };
  setBounds(bounds: PreviewBounds): void;
}

export interface IsolatedViewDeps {
  readonly createView: (preferences: typeof PREVIEW_WEB_PREFERENCES) => ViewLike;
  readonly host: { addChildView(view: ViewLike): void; removeChildView(view: ViewLike): void };
  readonly assets: AssetRegistry;
  /** 허용 루트 검증(safe-path resolvePreviewPath). */
  readonly resolveFile: (filePath: string) => Promise<ResolvedPreviewPath>;
  /** SEC-08: 프리뷰 종료·전환 시 격리 세션 스토리지(localStorage/IndexedDB 등)를 비운다. */
  readonly clearStorageData?: () => Promise<void> | void;
}

export type PreviewTarget = { readonly type: 'file'; readonly path: string } | { readonly type: 'localhost'; readonly url: string };
export type ShowResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const MAX_BOUND = 16_384;

function validBounds(b: PreviewBounds): boolean {
  return [b.x, b.y, b.width, b.height].every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_BOUND);
}

export function createIsolatedViewManager(deps: IsolatedViewDeps) {
  const origins = new Set<string>();
  let active: { view: ViewLike; assetId: string | null; origin: string | null } | null = null;
  /** show 호출 세대. 기다리는 동안 더 새 show가 시작되면 앞선 호출은 뷰를 만들지 않는다(리뷰 반영). */
  let generation = 0;
  const ctx = (): PreviewUrlContext => ({ assets: deps.assets, allowedOrigins: origins });

  function releaseAccess(assetId: string | null, origin: string | null): void {
    if (assetId !== null) deps.assets.revoke(assetId);
    if (origin !== null && active?.origin !== origin) origins.delete(origin);
  }

  function guard(view: ViewLike): void {
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const block = (event: NavigationEvent, url?: string) => {
      const target = event.url ?? url ?? '';
      const entry = deps.assets.resolve(target);
      if (!isAllowedPreviewUrl(target, ctx()) || (entry && !isEntryUrl(entry, parseAssetRequest(target)?.relativePath))) {
        event.preventDefault();
      }
    };
    view.webContents.on('will-navigate', block);
    view.webContents.on('will-redirect', block);
    view.webContents.on('will-frame-navigate', block);
  }

  function detach(view: ViewLike): boolean {
    try {
      deps.host.removeChildView(view);
      return true;
    } catch {
      return false;
    }
  }

  function clearPreviewStorage(): void {
    void Promise.resolve(deps.clearStorageData?.()).catch(() => {});
  }

  function closeCurrent(destroyed = false): void {
    const current = active;
    active = null;
    if (current === null) return;
    const detached = detach(current.view);
    let closeAttempted = false;
    try {
      if (!destroyed && !current.view.webContents.isDestroyed()) {
        closeAttempted = true;
        current.view.webContents.close();
      }
    } catch {
      /* 닫기 호출이 실패해도 접근 등록을 해제한다. */
    } finally {
      if (!detached && closeAttempted) detach(current.view);
      releaseAccess(current.assetId, current.origin);
      clearPreviewStorage();
    }
  }

  async function show(target: PreviewTarget, bounds: PreviewBounds): Promise<ShowResult> {
    if (!validBounds(bounds)) return { ok: false, reason: 'invalid-bounds' };
    const mine = ++generation;
    closeCurrent();
    clearPreviewStorage();
    let url: string;
    let assetId: string | null = null;
    let origin: string | null = null;
    if (target.type === 'file') {
      const resolved = await deps.resolveFile(target.path);
      if (mine !== generation) return { ok: false, reason: 'superseded' };
      if (!resolved.ok) return { ok: false, reason: resolved.reason };
      if (resolved.kind === 'markdown' || resolved.kind === 'model3d') {
        // 이 종류들은 렌더러 내장 뷰어(preview:read 바이트)로 표시한다.
        return { ok: false, reason: 'renderer-viewer' };
      }
      const asset = deps.assets.register(resolved.resolved, resolved.kind, async () => {
        const current = await deps.resolveFile(resolved.resolved);
        return current.ok && current.kind === resolved.kind && current.resolved === resolved.resolved;
      });
      assetId = asset.id;
      url = asset.url;
    } else {
      origin = localhostOrigin(target.url);
      if (origin === null) return { ok: false, reason: 'url-not-allowed' };
      origins.add(origin);
      url = target.url;
    }
    try {
      const view = deps.createView(PREVIEW_WEB_PREFERENCES);
      const current = { view, assetId, origin };
      active = current;
      view.webContents.once?.('destroyed', () => {
        if (active !== current) return;
        generation += 1;
        closeCurrent(true);
      });
      guard(view);
      deps.host.addChildView(view);
      view.setBounds(bounds);
      await view.webContents.loadURL(url);
      if (active !== current) return { ok: false, reason: 'superseded' };
      return { ok: true };
    } catch {
      if (mine !== generation) return { ok: false, reason: 'superseded' };
      closeCurrent();
      releaseAccess(assetId, origin);
      return { ok: false, reason: 'load-failed' };
    }
  }

  return {
    show,
    close(): void {
      generation += 1;
      closeCurrent();
    },
    setBounds(bounds: PreviewBounds): boolean {
      if (active === null || !validBounds(bounds) || active.view.webContents.isDestroyed()) return false;
      try {
        active.view.setBounds(bounds);
        return true;
      } catch {
        return false;
      }
    },
    disposeAll(): void {
      generation += 1;
      closeCurrent();
      deps.assets.clear();
      origins.clear();
    },
    allowedOrigins: (): ReadonlySet<string> => origins,
    activeViewCount: (): number => active === null ? 0 : 1,
  };
}
