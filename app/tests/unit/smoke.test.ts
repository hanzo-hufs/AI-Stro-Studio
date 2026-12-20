import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createWindowOptions, SECURE_WEB_PREFERENCES } from '../../src/main/window-options';

const appRoot = fileURLToPath(new URL('../../', import.meta.url));

describe('창 보안 기본값', () => {
  it('렌더러에서 Node 접근을 막는다', () => {
    expect(SECURE_WEB_PREFERENCES).toEqual({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    });
  });

  it('창 옵션에 보안 기본값과 preload 경로를 넣는다', () => {
    const options = createWindowOptions('C:/app/dist/preload/index.js');
    expect(options.webPreferences).toMatchObject({
      ...SECURE_WEB_PREFERENCES,
      preload: 'C:/app/dist/preload/index.js',
    });
    expect(options.show).toBe(false);
    expect(options.titleBarStyle).toBe('hidden');
    expect(options.titleBarOverlay).toMatchObject({
      color: '#0F1012',
      symbolColor: '#F3F2EE',
      height: 36,
    });
  });

  it('Paper 테마 창 버튼 오버레이 색을 토큰 표면과 글자색으로 맞춘다', () => {
    const options = createWindowOptions('C:/app/dist/preload/index.js', 'paper');
    expect(options.titleBarOverlay).toMatchObject({
      color: '#E9E8E4',
      symbolColor: '#191918',
      height: 36,
    });
  });
});

describe('앱 리소스', () => {
  it('Pretendard 가변 폰트와 라이선스를 동봉한다', () => {
    const font = path.join(appRoot, 'resources/fonts/PretendardVariable.woff2');
    const license = path.join(appRoot, 'resources/fonts/Pretendard-LICENSE.txt');
    expect(existsSync(font)).toBe(true);
    expect(statSync(font).size).toBeGreaterThan(100_000);
    expect(readFileSync(license, 'utf8')).toMatch(/SIL OPEN FONT LICENSE/i);
  });

  it('package.json의 main이 빌드된 메인 프로세스를 가리킨다', () => {
    const pkg = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { main: string };
    expect(pkg.main).toBe('dist/src/main/index.js');
  });
});
