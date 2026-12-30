/**
 * TASK-744: 모바일·태블릿·Android 보안 묶음 B-2 · D-2 · E-2 회귀.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MobilePreviewPayload } from '../src/renderer/components/mobile/MobilePreviewViewer';
import { MobilePreviewViewer } from '../src/renderer/components/mobile/MobilePreviewViewer';
import {
  deepLinkBannerAddress,
  deepLinkRequiresConfirmation,
  type ParsedPairingQrPayload,
} from '../src/renderer/components/remote/RemoteConnectModal';
import { ClientRootErrorBoundary } from '../src/renderer/mobile/mobile-entry';
import { TabletShell, type TabletShellProps } from '../src/renderer/tablet/TabletShell';
import {
  INLINE_HTML_LIMIT_MESSAGE,
  InlineHtmlLimitError,
  MAX_INLINE_BASE64_BYTES,
  MAX_INLINE_HTML_BYTES,
  inlineLocalHtmlAssets,
  isAllowedPreviewImageMime,
} from '../src/renderer/tablet/tablet-preview';
// @ts-expect-error 독립 Node 스크립트에는 선언 파일이 없다.
import { planAndroidNativePatches } from '../scripts/apply-android-native-patches.mjs';

const APP_ROOT = path.resolve(__dirname, '..');

function readText(relPath: string): Promise<string> {
  return readFile(path.join(APP_ROOT, relPath), 'utf8');
}

function sha256(relPath: string): Promise<string> {
  return readFile(path.join(APP_ROOT, relPath)).then((bytes) => createHash('sha256').update(bytes).digest('hex'));
}

const PATCH_FILES = [
  'mobile/android/app/src/main/java/studio/aistro/mobile/ApkUpdaterPlugin.java',
  'tablet/android/app/src/main/java/com/aistro/tablet/ApkUpdaterPlugin.java',
  'mobile/android/app/src/main/res/xml/file_paths.xml',
  'tablet/android/app/src/main/res/xml/file_paths.xml',
] as const;

const usbPayload: ParsedPairingQrPayload = {
  v: 2,
  pairSessionId: 'session',
  pairCode: '123456',
  pairSecret: 'secret',
  usbUrl: 'http://127.0.0.1:48712',
  lanUrl: 'http://192.168.0.8:48712',
};

function deeplinkEffect(source: string): string {
  const start = source.indexOf('aistro://pair');
  const end = source.indexOf('}, [keeper]);', start);
  return source.slice(start, end);
}

const tabletProps: TabletShellProps = {
  theme: 'nocturne',
  trust: 'standard',
  connected: true,
  connectionLabel: '집 PC 연결됨',
  desks: [{ id: 'p:head', name: 'Head', role: 'Head', department: '지휘실', cli: 'codex', cliLabel: 'Codex', status: 'idle', taskId: null }],
  projectId: 'proj-744',
  onTheme: vi.fn(),
  onProject: vi.fn(),
  onChat: async () => undefined,
  onInterrupt: async () => undefined,
  onApproval: vi.fn(),
  onEstop: vi.fn(),
  onPreview: vi.fn(),
  onEmulator: vi.fn(),
  onDisconnect: vi.fn(),
};

describe('REQ-1 Android 딥링크 · APK 상한 · 스테이징', () => {
  it('usbUrl 딥링크도 확인이 필요하고 자동 페어링 코드를 두지 않는다', async () => {
    expect(deepLinkRequiresConfirmation(usbPayload)).toBe(true);
    expect(deepLinkRequiresConfirmation({ ...usbPayload, usbUrl: 'http://localhost:9' })).toBe(true);
    expect(deepLinkRequiresConfirmation({ ...usbPayload, usbUrl: 'http://[::1]:9' })).toBe(true);
    expect(deepLinkBannerAddress(usbPayload)).toBe('http://127.0.0.1:48712');
    for (const rel of ['src/renderer/mobile/mobile-entry.tsx', 'src/renderer/tablet/tablet-entry.tsx']) {
      const effect = deeplinkEffect(await readText(rel));
      expect(effect).toContain('deepLinkRequiresConfirmation');
      expect(effect).toContain('setDeepLinkBanner');
      expect(effect).not.toContain('requestMobilePairing');
      expect(effect).not.toContain('keeper.save');
    }
  });

  it('APK 256MiB 상한·혼합 콘텐츠 잠금·FileProvider 경로가 생성기와 같다', async () => {
    const plan = planAndroidNativePatches({ appRoot: APP_ROOT }) as Array<{
      skipped: boolean;
      files: Array<{ path: string; changed: boolean; content: string }>;
    }>;
    const changed = plan.flatMap((result) => result.skipped ? [] : result.files.filter((file) => file.changed).map((file) => file.path));
    expect(changed).toEqual([]);
    for (const rel of PATCH_FILES) {
      const text = await readText(rel);
      if (rel.endsWith('.java')) {
        expect(text).toContain('MAX_APK_BYTES = 256L * 1024L * 1024L');
        expect(text).toContain('APK 크기가 256MiB 상한을 초과했습니다.');
        expect(text).toContain('if (total > MAX_APK_BYTES)');
        expect(text).toContain('if (loaded + read > MAX_APK_BYTES)');
      } else {
        expect(text).toContain('external-files-path');
        expect(text).not.toContain('path="."');
        expect(text).not.toContain('external-path');
      }
    }
    for (const rel of ['mobile/capacitor.config.json', 'tablet/capacitor.config.json']) {
      const config = JSON.parse(await readText(rel)) as { android: { allowMixedContent: boolean } };
      expect(config.android.allowMixedContent).toBe(false);
    }
    const before = await Promise.all(PATCH_FILES.map((rel) => sha256(rel)));
    const run = (nth: number) => spawnSync(process.execPath, ['scripts/apply-android-native-patches.mjs'], {
      cwd: APP_ROOT,
      encoding: 'utf8',
    });
    const first = run(1);
    const second = run(2);
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    const after = await Promise.all(PATCH_FILES.map((rel) => sha256(rel)));
    expect(after).toEqual(before);
  });

  it('stage-client-apks는 릴리스 산출물만 고르고 디버그는 플래그가 있을 때만 허용한다', async () => {
    const scriptUrl = pathToFileURL(path.join(APP_ROOT, 'scripts/stage-client-apks.mjs')).href;
    const mod = await import(scriptUrl) as {
      stageClientApks: (opts?: { appRoot?: string; targets?: string[]; allowDebug?: boolean }) => Promise<{
        results: Array<{ target: string; staged: boolean; filename?: string }>;
      }>;
      apkDeclaresPackage: (bytes: Buffer, expectedPackage: string) => boolean;
    };
    expect(mod.apkDeclaresPackage(Buffer.from('AndroidManifest.xmlstudio.aistro.mobile'), 'studio.aistro.mobile')).toBe(true);
    expect(mod.apkDeclaresPackage(Buffer.from('AndroidManifest.xmlcom.other.app'), 'studio.aistro.mobile')).toBe(false);

    const appRoot = await mkdtemp(path.join(tmpdir(), 'aistro-stage-744-'));
    try {
      const release = path.join(appRoot, 'release', 'mobile');
      const debugDir = path.join(appRoot, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug');
      await mkdir(release, { recursive: true });
      await mkdir(debugDir, { recursive: true });
      await writeFile(path.join(debugDir, 'app-debug.apk'), Buffer.from('PK\x03\x04debug-only'));
      await writeFile(
        path.join(release, 'AI-Stro-Mobile-1.0.0.apk'),
        Buffer.from('PK\x03\x04AndroidManifest.xmlcom.other.app'),
      );
      const rejected = await mod.stageClientApks({ appRoot, targets: ['mobile'] });
      expect(rejected.results).toEqual([{ target: 'mobile', staged: false, pruned: [] }]);

      await writeFile(
        path.join(release, 'AI-Stro-Mobile-2.6.1.apk'),
        Buffer.from('PK\x03\x04AndroidManifest.xmlstudio.aistro.mobile'),
      );
      const staged = await mod.stageClientApks({ appRoot, targets: ['mobile'] });
      expect(staged.results[0]).toMatchObject({
        target: 'mobile',
        staged: true,
        filename: 'AI-Stro-Mobile-2.6.1.apk',
      });
      const names = await readdir(path.join(appRoot, 'resources', 'client-apks'));
      expect(names).toContain('AI-Stro-Mobile-2.6.1.apk');
      expect(names.some((name) => /debug/i.test(name))).toBe(false);
    } finally {
      await rm(appRoot, { recursive: true, force: true });
    }

    const debugRoot = await mkdtemp(path.join(tmpdir(), 'aistro-stage-debug-'));
    try {
      const debugDir = path.join(debugRoot, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug');
      await mkdir(debugDir, { recursive: true });
      await writeFile(path.join(debugDir, 'app-debug.apk'), Buffer.from('PK\x03\x04debug-apk'));
      const blocked = await mod.stageClientApks({ appRoot: debugRoot, targets: ['mobile'] });
      expect(blocked.results[0]?.staged).toBe(false);
      const allowed = await mod.stageClientApks({ appRoot: debugRoot, targets: ['mobile'], allowDebug: true });
      expect(allowed.results[0]?.staged).toBe(true);
    } finally {
      await rm(debugRoot, { recursive: true, force: true });
    }
  });
});

describe('REQ-2 프리뷰 격리 · 용량 상한 · Error Boundary', () => {
  it('srcDoc와 PDF blob iframe은 sandbox=""이고 모달이 열려 있으면 배경 미디어를 생략한다', () => {
    const srcDoc = renderToStaticMarkup(createElement(MobilePreviewViewer, {
      payload: { kind: 'html', title: 'page.html', srcDoc: '<p>hello</p>' },
    }));
    expect(srcDoc).toContain('sandbox=""');
    expect(srcDoc).not.toContain('allow-scripts');
    const ticket = renderToStaticMarkup(createElement(MobilePreviewViewer, {
      payload: { kind: 'html', title: 'page.html', url: 'https://host/preview' },
    }));
    expect(ticket).toContain('sandbox="allow-scripts"');
    const pdf = renderToStaticMarkup(createElement(MobilePreviewViewer, {
      payload: { kind: 'pdf', title: 'a.pdf', blobUrl: 'blob:pdf' },
      initialModalOpen: true,
    }));
    expect(pdf).toContain('sandbox=""');
    expect(pdf.split('<iframe').length - 1).toBe(1);
    const audio = renderToStaticMarkup(createElement(MobilePreviewViewer, {
      payload: { kind: 'audio', title: 'a.mp3', blobUrl: 'blob:audio' },
      initialModalOpen: true,
    }));
    expect(audio.split('<audio').length - 1).toBe(1);
  });

  it('이미지 MIME 화이트리스트와 비정상 오피스 행에서 크래시하지 않는다', () => {
    expect(isAllowedPreviewImageMime('image/png')).toBe(true);
    expect(isAllowedPreviewImageMime('image/bmp')).toBe(true);
    expect(isAllowedPreviewImageMime('image/avif')).toBe(true);
    expect(isAllowedPreviewImageMime('image/x-icon')).toBe(true);
    expect(isAllowedPreviewImageMime('image/svg+xml')).toBe(false);
    const image = renderToStaticMarkup(createElement(MobilePreviewViewer, {
      payload: { kind: 'image', mimeType: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,PHN2Zy8+', title: 'x.svg' },
    }));
    expect(image).not.toContain('<img');
    expect(image).toContain('이 이미지 형식은 미리보기를 지원하지 않습니다.');
    const office = renderToStaticMarkup(createElement(MobilePreviewViewer, {
      payload: {
        kind: 'docx',
        blocks: [
          { kind: 'paragraph', text: '본문' },
          { kind: 'table', rows: [null, ['셀']] },
        ],
      } as MobilePreviewPayload,
    }));
    expect(office).toContain('본문');
    expect(office).toContain('셀');
    const sheet = renderToStaticMarkup(createElement(TabletShell, {
      ...tabletProps,
      initialPreviewFocus: true,
      previewPayload: {
        kind: 'xlsx',
        sheets: [{ name: 'Sheet', rows: [null, ['값']], truncated: false }],
      } as TabletShellProps['previewPayload'],
    }));
    expect(sheet).toContain('값');
    const tabletHtml = renderToStaticMarkup(createElement(TabletShell, {
      ...tabletProps,
      initialPreviewFocus: true,
      previewPayload: { kind: 'html', title: 't.html', srcDoc: '<p>t</p>' },
    }));
    expect(tabletHtml).toContain('sandbox=""');
    const tabletPdf = renderToStaticMarkup(createElement(TabletShell, {
      ...tabletProps,
      initialPreviewFocus: true,
      previewPayload: { kind: 'pdf', title: 't.pdf', blobUrl: 'blob:pdf' },
    }));
    expect(tabletPdf).toContain('sandbox=""');
  });

  it('인라인 Base64 누적 8MiB와 치환 후 12MiB를 넘으면 안전 오류가 된다', async () => {
    const chunk = new Uint8Array(3 * 1024 * 1024);
    await expect(inlineLocalHtmlAssets(
      '<img src="a.png"><img src="b.png"><img src="c.png">',
      'page.html',
      async () => chunk,
      { useCache: false },
    )).rejects.toBeInstanceOf(InlineHtmlLimitError);
    await expect(inlineLocalHtmlAssets('x'.repeat(MAX_INLINE_HTML_BYTES + 1), 'big.html', async () => null))
      .rejects.toMatchObject({ message: INLINE_HTML_LIMIT_MESSAGE });
    const small = await inlineLocalHtmlAssets('<p>ok</p>', 'ok.html', async () => null);
    expect(small).toBe('<p>ok</p>');
    expect(MAX_INLINE_BASE64_BYTES).toBe(8 * 1024 * 1024);
  });

  it('모바일·태블릿 루트 Error Boundary가 복구 UI를 표시한다', async () => {
    expect(ClientRootErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const boundary = new ClientRootErrorBoundary({ children: createElement('span', null, 'child') });
    boundary.state = { failed: true };
    const html = renderToStaticMarkup(boundary.render());
    expect(html).toContain('화면을 다시 불러오기');
    const tablet = await readText('src/renderer/tablet/tablet-entry.tsx');
    const mobile = await readText('src/renderer/mobile/mobile-entry.tsx');
    expect(mobile).toContain('<ClientRootErrorBoundary>');
    expect(tablet).toContain('<ClientRootErrorBoundary>');
    expect(tablet).toContain('URL.revokeObjectURL(previewBlobUrl.current)');
    expect(mobile).toContain('revokePreviewBlobUrl');
    expect(await readText('src/renderer/tablet/TabletShell.tsx')).toContain('composer.revokeAll()');
    for (const rel of ['mobile/index.html', 'tablet/index.html']) {
      const csp = (await readText(rel)).match(/Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
      const frameSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('frame-src'));
      expect(frameSrc).toBeTruthy();
      expect(frameSrc).not.toContain('data:');
    }
  });
});
