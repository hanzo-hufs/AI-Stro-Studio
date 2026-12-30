import { readFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { assetUrl, createAssetRegistry } from '../../src/main/preview/asset-registry';
import { configureIsolatedSession, createIsolatedViewManager, type SessionLike } from '../../src/main/preview/isolated-view';
import { readPreviewAsset, resolvePreviewPath } from '../../src/main/preview/safe-path';
import { SessionStage } from '../../src/renderer/components/session/SessionStage';
import { emptyChatView } from '../../src/renderer/logic/chat-stream';
import { DEFAULT_PLANS } from '../../src/renderer/logic/wizard';

it('격리된 HTML에만 같은 폴더의 정적 자산을 제공한다', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'aistro-preview-'));
  try {
    const root = await realpath(temp);
    const site = path.join(root, 'site');
    await mkdir(path.join(site, 'assets'), { recursive: true });
    const files = [
      ['styles.css', 'text/css; charset=utf-8'],
      ['app.js', 'text/javascript; charset=utf-8'],
      ['assets/logo.png', 'image/png'],
      ['assets/font.woff2', 'font/woff2'],
    ] as const;
    const entryPath = path.join(site, 'index.html');
    await writeFile(entryPath, '<link rel="stylesheet" href="styles.css"><script src="app.js"></script>');
    for (const [file] of files) await writeFile(path.join(site, file), file);
    await writeFile(path.join(root, 'secret.txt'), '비공개');
    await writeFile(path.join(root, 'outside.js'), '비공개');
    for (const file of ['.env', 'prod.env', 'credentials.json', 'app.js.map']) {
      await writeFile(path.join(site, file), '비공개');
    }
    await link(path.join(root, 'outside.js'), path.join(site, 'hard.js'));
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'secret.css'), '비공개');
    await symlink(outside, path.join(site, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');

    const assets = createAssetRegistry();
    const loadURL = vi.fn(async (_url: string) => {});
    let roots = [root];
    const manager = createIsolatedViewManager({
      assets,
      resolveFile: (file) => resolvePreviewPath(roots, file),
      host: { addChildView: vi.fn(), removeChildView: vi.fn() },
      createView: () => ({
        setBounds: vi.fn(),
        webContents: {
          loadURL, on: vi.fn(), setWindowOpenHandler: vi.fn(), close: vi.fn(), isDestroyed: () => false,
        },
      }),
    });
    const protocol = vi.fn<SessionLike['protocol']['handle']>();
    const onBeforeRequest = vi.fn<SessionLike['webRequest']['onBeforeRequest']>();
    configureIsolatedSession({
      protocol: { handle: protocol },
      webRequest: { onBeforeRequest },
      on: vi.fn(), setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
    }, {
      assets, allowedOrigins: manager.allowedOrigins,
      readAsset: (entry, range) => readPreviewAsset(roots, entry.path, range),
    });
    expect(await manager.show({ type: 'file', path: entryPath }, { x: 0, y: 0, width: 500, height: 300 })).toEqual({ ok: true });
    const url = loadURL.mock.calls[0]![0];
    expect(url).toMatch(/\/index\.html$/);
    const handler = protocol.mock.calls[0]![1];
    const before = onBeforeRequest.mock.calls[0]![0];
    const html = await handler(new Request(url));
    expect(html.status).toBe(200);
    expect((await handler(new Request(url.replace(/\/index\.html$/, '')))).status).toBe(200);
    for (const directive of [
      "style-src 'self' 'unsafe-inline' aistro-asset:", "script-src 'self' 'unsafe-inline' aistro-asset:",
      "font-src 'self' data: aistro-asset:", "img-src 'self' data: aistro-asset:",
      "connect-src 'none'", "object-src 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ]) expect(html.headers.get('content-security-policy')).toContain(directive);
    for (const [file, mime] of files) {
      const target = new URL(file, url).href;
      const requestAllowed = vi.fn();
      before({ url: target }, requestAllowed);
      expect(requestAllowed).toHaveBeenCalledWith({ cancel: false });
      const response = await handler(new Request(target));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(mime);
      expect(await response.text()).toBe(file);
    }

    const image = assets.register(path.join(site, 'assets/logo.png'), 'image');
    for (const file of ['../secret.txt', '.env', 'prod.env', 'credentials.json', 'app.js.map', 'linked/secret.css', 'hard.js']) {
      expect([403, 404]).toContain((await handler(new Request(new URL(file, url)))).status);
    }
    expect((await handler(new Request(`${assetUrl(image.id)}/styles.css`))).status).toBe(404);
    const cancelled = vi.fn();
    before({ url: 'https://evil.test/' }, cancelled);
    expect(cancelled).toHaveBeenCalledWith({ cancel: true });
    roots = [];
    expect((await handler(new Request(new URL('styles.css', url)))).status).toBe(403);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it('Electron Fuse 값과 node-pty 패키징 제외 범위를 고정한다', () => {
  const config = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8');
  expect(config).toMatch(/electronFuses:\r?\n  runAsNode: true\r?\n  enableCookieEncryption: true\r?\n  enableNodeOptionsEnvironmentVariable: false\r?\n  enableNodeCliInspectArguments: false\r?\n  enableEmbeddedAsarIntegrityValidation: true\r?\n  onlyLoadAppFromAsar: true\b/);
  expect(config.match(/^\s*- "!node_modules\/node-pty\/.*"$/gm)?.map((line) => line.trim())).toEqual([
    '- "!node_modules/node-pty/**/*.vcxproj*"',
    '- "!node_modules/node-pty/deps/**"',
    '- "!node_modules/node-pty/prebuilds/darwin-*/**"',
    '- "!node_modules/node-pty/prebuilds/win32-arm64/**"',
    '- "!node_modules/node-pty/{lib,src}/**/*.test.{js,ts}"',
  ]);
});

it.each(['Head', 'Body'] as const)('%s 채팅에 현재 모델과 추론 수준을 표시한다', (rank) => {
  const markup = renderToStaticMarkup(createElement(SessionStage, {
    projectName: '테스트',
    session: { key: 'codex', title: '세션', sessionId: 'session', role: {
      rank, dept: '개발', cli: 'codex', model: 'GPT-6.2 Sol', effort: 'medium',
    } },
    view: emptyChatView('IDLE_PROMPT'),
    surface: 'chat', terminalId: null, state: 'IDLE_PROMPT', loadingMore: false,
    plans: DEFAULT_PLANS, ipc: null, theme: 'dark', selectedPreviewPath: null, demo: true,
    onSend: vi.fn(), onStart: vi.fn(), onInterrupt: vi.fn(), onClose: vi.fn(), onNewChat: vi.fn(),
    onSwitchSurface: vi.fn(), onDecide: vi.fn(), onLoadMore: vi.fn(), onModelSwitch: vi.fn(), onOpenMedia: vi.fn(),
  }));
  expect(markup).toContain(`${rank} 모델`);
  expect(markup).toContain('aria-label="모델 전환"');
  expect(markup).toContain('value="GPT-6.2 Sol" selected=""');
  expect(markup).toContain('value="medium" selected=""');
});

it('요금제 표의 첫 열에 최소 폭과 줄바꿈 금지를 적용한다', () => {
  const css = readFileSync(new URL('../../src/renderer/styles/v15-panels.css', import.meta.url), 'utf8');
  const rule = css.match(/\.quota-table > tbody > tr > td:first-child\s*\{([^}]+)\}/)?.[1];
  expect(rule).toMatch(/min-width:\s*8rem/);
  expect(rule).toMatch(/white-space:\s*nowrap/);
  expect(rule).not.toMatch(/#[\da-f]{3,8}\b/i);
  const stage = readFileSync(new URL('../../src/renderer/components/session/SessionStage.tsx', import.meta.url), 'utf8');
  expect(stage.match(/footerLeft=\{([\s\S]+?)\n\s*\}/)?.[1]).not.toMatch(/\bstyle\s*=/);
});
