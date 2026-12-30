import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { startQrCameraScan, type QrCameraScanEnv } from '../src/renderer/components/remote/RemoteConnectModal';

const readSource = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('렌더러 지연 로딩', () => {
  it('네이티브 QR 감지기를 먼저 선택하고 오프라인 폴백에서만 jsqr를 로드한다', () => {
    const modal = readSource('../src/renderer/components/remote/RemoteConnectModal.tsx');
    expect(modal).not.toMatch(/from\s+['"]jsqr['"]/);
    expect(modal).toMatch(/function createJsQrCanvasDetector\([\s\S]*?await import\('jsqr'\)/);
    expect(modal).toMatch(/createFallbackDetector: \(\) => createJsQrCanvasDetector\(\)/);
    expect(modal).toMatch(/return new env\.Detector\([\s\S]*?await env\.createFallbackDetector\?\.\(\)/);
  });

  it('QR 폴백을 로드하는 중에 취소하면 카메라를 열지 않는다', async () => {
    type Detector = Awaited<ReturnType<NonNullable<QrCameraScanEnv['createFallbackDetector']>>>;
    const pending = Promise.resolve<Detector>({ detect: async () => [] });
    const getUserMedia = vi.fn<MediaDevices['getUserMedia']>();
    const onError = vi.fn();
    const stop = startQrCameraScan({
      getVideo: () => null,
      onDetected: () => true,
      onError,
    }, {
      mediaDevices: { getUserMedia },
      createFallbackDetector: () => pending,
    });

    stop();
    await pending;
    await Promise.resolve();

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('사용 가이드 탭을 선택할 때만 가이드 화면을 렌더링하고 로드한다', () => {
    const settings = readSource('../src/renderer/components/views/SettingsView.tsx');
    expect(settings).not.toMatch(/from\s+['"][^'"]*(?:GuideView|guide-docs)['"]/);
    expect(settings).toMatch(/lazy\(\(\) => import\('\.\/GuideView'\)/);
    expect(settings).toMatch(/<Suspense[^\r\n]*>\s*\{tab === 'guide' && <GuideView embedded \/>\}\s*<\/Suspense>/);
    expect(settings).toMatch(/startTransition\(\(\) => setTab\(nextTab\)\)/);
  });
});

describe('Windows 패키징', () => {
  const config = readSource('../electron-builder.yml');
  const files = /^files:\r?\n((?: +[^\r\n]+\r?\n)+)/m.exec(config)?.[1];

  it('Windows 패키징 입력에서 중복 출력과 미사용 PTY 사전 빌드를 제외한다', () => {
    expect(files).toContain('- dist/**');
    for (const exclude of [
      'dist/mobile/**',
      'dist/tablet/**',
      'dist/main/**',
      'node_modules/node-pty/prebuilds/darwin-*/**',
      'node_modules/node-pty/prebuilds/win32-arm64/**',
    ]) {
      expect(files).toContain(`- "!${exclude}"`);
    }
    expect(files).not.toMatch(/!(?:dist\/(?:src|renderer)|resources\/client-apks|node_modules\/(?:node-pty\/prebuilds\/(?:win32-x64|\*[^/\r\n]*)|node-addon-api))(?:\/|")/);
  });

  it('동봉 APK, MinGit, 오프라인 설명서와 기존 ASAR 압축 해제 경로를 보존한다', () => {
    expect(files).toContain('- src/renderer/content/guide-product-manual.md');
    expect(config).toMatch(/- from: resources\/mingit\s+to: mingit/);
    expect(config).toMatch(/- from: resources\/client-apks\s+to: client-apks\s+filter:\s+- "AI-Stro-Mobile-\*\.apk"\s+- "AI-Stro-Tablet-\*\.apk"/);
    const unpack = /^asarUnpack:\r?\n((?: +[^\r\n]+\r?\n)+)/m.exec(config)?.[1];
    for (const path of [
      'node_modules/node-pty/**',
      'dist/src/main/computer-use/**',
      'dist/src/main/local-ai/**',
      'dist/src/main/mcp-toolbox/**',
    ]) {
      expect(unpack).toContain(`- ${path}`);
    }
  });
});
