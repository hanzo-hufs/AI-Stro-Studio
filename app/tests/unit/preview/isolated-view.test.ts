import { describe, expect, it, vi } from 'vitest';
import { createAssetRegistry, parseAssetUrl, ASSET_SCHEME } from '../../../src/main/preview/asset-registry';
import {
  PREVIEW_PARTITION,
  PREVIEW_WEB_PREFERENCES,
  configureIsolatedSession,
  createAssetProtocolHandler,
  createIsolatedViewManager,
  isAllowedPreviewUrl,
  type SessionLike,
  type ViewLike,
} from '../../../src/main/preview/isolated-view';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('aistro-asset:// 불투명 자산 ID', () => {
  it('등록하면 경로가 드러나지 않는 UUID URL을 준다', () => {
    const reg = createAssetRegistry();
    const { id, url } = reg.register('C:\\work\\out\\shot.png', 'image');
    expect(id).toMatch(UUID);
    expect(url).toBe(`${ASSET_SCHEME}://asset/${id}`);
    expect(url).not.toContain('shot');
    expect(reg.resolve(url)).toEqual({ id, path: 'C:\\work\\out\\shot.png', kind: 'image' });
  });

  it('등록되지 않은 ID·다른 호스트·하위 경로·쿼리·포트·사용자 정보는 해석하지 않는다', () => {
    const reg = createAssetRegistry();
    const { id } = reg.register('C:\\w\\a.pdf', 'pdf');
    for (const bad of [
      `${ASSET_SCHEME}://asset/00000000-0000-4000-8000-000000000000`,
      `${ASSET_SCHEME}://other/${id}`,
      `${ASSET_SCHEME}://asset/${id}/../x`,
      `${ASSET_SCHEME}://asset/${id}/sub.css`,
      `${ASSET_SCHEME}://asset/${id}?p=C:\\Windows`,
      `${ASSET_SCHEME}://asset:99/${id}`,
      `${ASSET_SCHEME}://u:p@asset/${id}`,
      `file:///C:/w/a.pdf`,
      'not a url',
    ]) {
      expect(reg.resolve(bad)).toBeNull();
    }
    expect(parseAssetUrl(`${ASSET_SCHEME}://asset/${id}`)).toBe(id);
  });

  it('해제한 ID와 상한을 넘어 밀려난 ID는 더는 읽을 수 없다', () => {
    const reg = createAssetRegistry({ max: 2 });
    const a = reg.register('C:\\w\\1.png', 'image');
    const b = reg.register('C:\\w\\2.png', 'image');
    reg.revoke(b.id);
    expect(reg.resolve(b.url)).toBeNull();
    reg.register('C:\\w\\3.png', 'image');
    reg.register('C:\\w\\4.png', 'image');
    expect(reg.resolve(a.url)).toBeNull();
    expect(reg.size()).toBe(2);
    reg.clear();
    expect(reg.size()).toBe(0);
  });
});

describe('격리 WebContentsView 옵션', () => {
  it('별도 비영구 파티션 · preload 없음 · 샌드박스 · 격리 · Node 차단 · webSecurity', () => {
    expect(PREVIEW_PARTITION).toBe('aistro-preview-isolated');
    expect(PREVIEW_PARTITION.startsWith('persist:')).toBe(false);
    expect(PREVIEW_WEB_PREFERENCES).toMatchObject({
      partition: 'aistro-preview-isolated',
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
    });
    expect('preload' in PREVIEW_WEB_PREFERENCES).toBe(false);
  });

  it('탐색은 등록된 자산 URL과 신뢰 UI가 등록한 localhost origin만 허용한다', () => {
    const assets = createAssetRegistry();
    const { url } = assets.register('C:\\w\\a.html', 'web');
    const ctx = { assets, allowedOrigins: new Set(['http://localhost:5173']) };
    expect(isAllowedPreviewUrl(url, ctx)).toBe(true);
    expect(isAllowedPreviewUrl('http://localhost:5173/page?x=1', ctx)).toBe(true);
    for (const bad of [
      'http://localhost:5174/',
      'http://127.0.0.1:5173/',
      'https://example.com/',
      'file:///C:/w/a.html',
      `${ASSET_SCHEME}://asset/00000000-0000-4000-8000-000000000000`,
      'javascript:alert(1)',
    ]) {
      expect(isAllowedPreviewUrl(bad, ctx)).toBe(false);
    }
  });
});

function fakeSession() {
  const handlers: Record<string, unknown> = {};
  const ses: SessionLike & { handlers: typeof handlers } = {
    handlers,
    setPermissionRequestHandler: (h) => { handlers['permReq'] = h; },
    setPermissionCheckHandler: (h) => { handlers['permCheck'] = h; },
    setDevicePermissionHandler: (h) => { handlers['device'] = h; },
    on: (event, h) => { handlers[`on:${event}`] = h; },
    protocol: { handle: (scheme, h) => { handlers[`protocol:${scheme}`] = h; } },
    webRequest: { onBeforeRequest: (h) => { handlers['beforeRequest'] = h; } },
  };
  return ses;
}

describe('격리 세션 구성', () => {
  it('권한·장치·다운로드를 모두 거부하고 aistro-asset 프로토콜은 이 세션에만 등록한다', () => {
    const ses = fakeSession();
    const assets = createAssetRegistry();
    configureIsolatedSession(ses, { assets, allowedOrigins: () => new Set(), readAsset: async () => ({ ok: false, reason: 'not-found' }) });
    const permReq = ses.handlers['permReq'] as (wc: unknown, p: string, cb: (ok: boolean) => void) => void;
    const cb = vi.fn();
    for (const perm of ['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal', 'fullscreen']) permReq(null, perm, cb);
    expect(cb.mock.calls.every(([v]) => v === false)).toBe(true);
    expect((ses.handlers['permCheck'] as () => boolean)()).toBe(false);
    expect((ses.handlers['device'] as () => boolean)()).toBe(false);
    const preventDefault = vi.fn();
    const cancel = vi.fn();
    (ses.handlers['on:will-download'] as (e: unknown, item: unknown) => void)({ preventDefault }, { cancel });
    expect(preventDefault).toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
    expect(typeof ses.handlers[`protocol:${ASSET_SCHEME}`]).toBe('function');
  });

  it('하위 요청도 허용 범위 밖이면 취소한다', () => {
    const ses = fakeSession();
    const assets = createAssetRegistry();
    const { url } = assets.register('C:\\w\\a.html', 'web');
    configureIsolatedSession(ses, { assets, allowedOrigins: () => new Set(['http://127.0.0.1:3000']), readAsset: async () => ({ ok: false, reason: 'not-found' }) });
    const before = ses.handlers['beforeRequest'] as (d: { url: string }, cb: (r: { cancel: boolean }) => void) => void;
    const results: boolean[] = [];
    for (const u of [url, 'http://127.0.0.1:3000/app.js', 'https://cdn.example.com/x.js', 'http://127.0.0.1:3001/']) {
      before({ url: u }, (r) => results.push(r.cancel));
    }
    expect(results).toEqual([false, false, true, true]);
  });
});

describe('aistro-asset 프로토콜 응답', () => {
  it.each([
    ['sample.htm', 'web', 'text/html; charset=utf-8', "'self' 'unsafe-inline' aistro-asset:"],
    ['sample.txt', 'text', 'text/plain; charset=utf-8', "'none'"],
    ['sample.svg', 'image', 'image/svg+xml', "'none'"],
  ] as const)('%s에 로컬 HTML 전용 스크립트 정책을 적용한다', async (file, kind, mime, script) => {
    const assets = createAssetRegistry();
    const { url } = assets.register(file, kind);
    const handler = createAssetProtocolHandler({
      assets, readAsset: async () => ({ ok: true, kind, mime, data: new Uint8Array() }),
    });
    const csp = (await handler(new Request(url))).headers.get('content-security-policy');
    for (const directive of [`script-src ${script}`, "default-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-ancestors 'none'"]) {
      expect(csp?.split('; ')).toContain(directive);
    }
  });

  it('등록된 ID만 메인 검증 읽기를 거쳐 nosniff·no-store로 돌려준다', async () => {
    const assets = createAssetRegistry();
    const { url } = assets.register('C:\\w\\doc.md', 'markdown');
    const readAsset = vi.fn(async () => ({ ok: true as const, kind: 'markdown' as const, mime: 'text/markdown; charset=utf-8', data: new TextEncoder().encode('# hi') }));
    const handler = createAssetProtocolHandler({ assets, readAsset });
    const ok = await handler(new Request(url));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('content-security-policy')).toContain("script-src 'none'");
    expect(await ok.text()).toBe('# hi');
    expect(readAsset).toHaveBeenCalledWith({ id: expect.any(String), path: 'C:\\w\\doc.md', kind: 'markdown' });

    const unknown = await handler(new Request(`${ASSET_SCHEME}://asset/00000000-0000-4000-8000-000000000000`));
    expect(unknown.status).toBe(404);
    const denied = createAssetProtocolHandler({ assets, readAsset: async () => ({ ok: false, reason: 'not-allowed' }) });
    expect((await denied(new Request(url))).status).toBe(403);
  });
});

type NavListener = (event: { url?: string; preventDefault(): void }, url?: string) => void;

function fakeView(): ViewLike & { listeners: Record<string, NavListener>; loaded: string[]; closed: boolean; openHandler?: (d: { url: string }) => { action: string } } {
  const view = {
    listeners: {} as Record<string, NavListener>,
    loaded: [] as string[],
    closed: false,
    openHandler: undefined as undefined | ((d: { url: string }) => { action: string }),
    setBounds: vi.fn(),
    webContents: {
      setWindowOpenHandler: (h: (d: { url: string }) => { action: 'deny' }) => { view.openHandler = h; },
      on: (event: string, l: NavListener) => { view.listeners[event] = l; },
      loadURL: async (u: string) => { view.loaded.push(u); },
      close: () => { view.closed = true; },
      isDestroyed: () => view.closed,
    },
  };
  return view;
}

describe('격리 뷰 관리자 수명', () => {
  it.each([
    ['image', true], ['video', true], ['audio', true], ['text', true], ['markdown', false], ['model3d', false],
  ] as const)('%s를 지정된 뷰어에 배정한다', async (kind, embedded) => {
    const createView = vi.fn(fakeView);
    const manager = createIsolatedViewManager({
      createView, assets: createAssetRegistry(),
      host: { addChildView: vi.fn(), removeChildView: vi.fn() },
      resolveFile: async () => ({ ok: true, resolved: 'sample', kind }),
    });
    const result = await manager.show({ type: 'file', path: 'sample' }, { x: 0, y: 0, width: 10, height: 10 });
    expect(result).toEqual(embedded ? { ok: true } : { ok: false, reason: 'renderer-viewer' });
    expect(createView).toHaveBeenCalledTimes(Number(embedded));
    manager.close();
  });

  it('파일 검증 중 닫으면 지연된 뷰가 다시 열리지 않는다', async () => {
    const createView = vi.fn(fakeView);
    const manager = createIsolatedViewManager({
      createView, assets: createAssetRegistry(),
      host: { addChildView: vi.fn(), removeChildView: vi.fn() },
      resolveFile: async () => ({ ok: true, resolved: 'sample.pdf', kind: 'pdf' }),
    });
    const showing = manager.show({ type: 'file', path: 'sample.pdf' }, { x: 0, y: 0, width: 10, height: 10 });
    manager.close();
    expect(await showing).toEqual({ ok: false, reason: 'superseded' });
    expect(createView).not.toHaveBeenCalled();
  });

  it('파일은 검증 후 불투명 자산 URL로만 열고, 팝업·외부 탐색을 막고, 닫으면 자산을 해제한다', async () => {
    const assets = createAssetRegistry();
    const views: ReturnType<typeof fakeView>[] = [];
    const host = { addChildView: vi.fn(), removeChildView: vi.fn() };
    const manager = createIsolatedViewManager({
      createView: () => { const v = fakeView(); views.push(v); return v; },
      host,
      assets,
      resolveFile: async (p) => (p === 'out/a.pdf' ? { ok: true, resolved: 'C:\\w\\out\\a.pdf', kind: 'pdf' } : { ok: false, reason: 'not-allowed' }),
    });
    expect(await manager.show({ type: 'file', path: '../x.pdf' }, { x: 0, y: 0, width: 10, height: 10 })).toEqual({ ok: false, reason: 'not-allowed' });
    const r = await manager.show({ type: 'file', path: 'out/a.pdf' }, { x: 1, y: 2, width: 300, height: 200 });
    expect(r.ok).toBe(true);
    const v = views[0]!;
    expect(v.loaded[0]).toMatch(new RegExp(`^${ASSET_SCHEME}://asset/`));
    expect(v.loaded[0]).not.toContain('a.pdf');
    expect(v.openHandler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    const nav = { preventDefault: vi.fn(), url: 'https://example.com/' };
    v.listeners['will-navigate']?.(nav);
    expect(nav.preventDefault).toHaveBeenCalled();
    const redirect = { preventDefault: vi.fn(), url: 'file:///C:/x' };
    v.listeners['will-redirect']?.(redirect);
    expect(redirect.preventDefault).toHaveBeenCalled();
    expect(assets.size()).toBe(1);
    manager.close();
    expect(v.closed).toBe(true);
    expect(host.removeChildView).toHaveBeenCalledWith(v);
    expect(assets.size()).toBe(0);
  });

  it('겹쳐 호출된 show는 마지막 것만 남기고 앞선 뷰·자산을 남기지 않는다(리뷰 반영)', async () => {
    const assets = createAssetRegistry();
    const views: ReturnType<typeof fakeView>[] = [];
    const host = { addChildView: vi.fn(), removeChildView: vi.fn() };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const manager = createIsolatedViewManager({
      createView: () => { const v = fakeView(); views.push(v); return v; },
      host,
      assets,
      resolveFile: async (p) => {
        if (p === 'out/slow.pdf') await gate;
        return { ok: true, resolved: `C:\\w\\${p}`, kind: 'pdf' };
      },
    });
    const first = manager.show({ type: 'file', path: 'out/slow.pdf' }, { x: 0, y: 0, width: 10, height: 10 });
    const second = await manager.show({ type: 'file', path: 'out/fast.pdf' }, { x: 0, y: 0, width: 10, height: 10 });
    release();
    expect(second.ok).toBe(true);
    expect(await first).toEqual({ ok: false, reason: 'superseded' });
    expect(views).toHaveLength(1);
    expect(assets.size()).toBe(1);
    expect(host.addChildView).toHaveBeenCalledTimes(1);
  });

  it('localhost는 허용 URL만 열고, 모두 정리(disposeAll)하면 뷰가 남지 않는다', async () => {
    const assets = createAssetRegistry();
    const views: ReturnType<typeof fakeView>[] = [];
    const manager = createIsolatedViewManager({
      createView: () => { const v = fakeView(); views.push(v); return v; },
      host: { addChildView: vi.fn(), removeChildView: vi.fn() },
      assets,
      resolveFile: async () => ({ ok: false, reason: 'not-allowed' }),
    });
    expect((await manager.show({ type: 'localhost', url: 'https://example.com/' }, { x: 0, y: 0, width: 1, height: 1 })).ok).toBe(false);
    expect((await manager.show({ type: 'localhost', url: 'http://localhost:5173/' }, { x: 0, y: 0, width: 1, height: 1 })).ok).toBe(true);
    expect(manager.allowedOrigins().has('http://localhost:5173')).toBe(true);
    manager.disposeAll();
    expect(views.every((v) => v.closed)).toBe(true);
    expect(manager.allowedOrigins().size).toBe(0);
  });
});
