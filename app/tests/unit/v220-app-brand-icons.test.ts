import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url));

function expectPng(data: Buffer, width: number, height = width) {
  expect(data.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(data.toString('ascii', 12, 16)).toBe('IHDR');
  expect([data.readUInt32BE(16), data.readUInt32BE(20)]).toEqual([width, height]);
}

describe('AI-Stro 앱 아이콘', () => {
  it('브랜드 정본과 Windows PNG·ICO를 올바른 해상도로 제공한다', () => {
    const master = read('resources/brand/aistro-logo-1024.png');
    expectPng(master, 1024);
    expect(master.equals(read('../docs/design/v2.1/logo-drafts/logo_03_arch_a_baton.png'))).toBe(true);
    expectPng(read('resources/icon.png'), 512);
    const ico = read('resources/icon.ico');
    expect(ico.subarray(0, 4).toString('hex')).toBe('00000100');
    const sizes = [16, 24, 32, 48, 64, 128, 256];
    expect(ico.readUInt16LE(4)).toBe(sizes.length);
    for (const [index, size] of sizes.entries()) {
      const entry = 6 + index * 16;
      expect(ico[entry] || 256).toBe(size);
      expect(ico[entry + 1] || 256).toBe(size);
      const length = ico.readUInt32LE(entry + 8);
      const offset = ico.readUInt32LE(entry + 12);
      expect(offset).toBeGreaterThanOrEqual(6 + sizes.length * 16);
      expect(offset + length).toBeLessThanOrEqual(ico.length);
      expectPng(ico.subarray(offset, offset + length), size);
    }
  });

  it.each(['mobile', 'tablet'])('%s 런처 리소스와 적응형 아이콘 참조가 유효하다', (platform) => {
    const res = `${platform}/android/app/src/main/res`;
    for (const [density, size] of Object.entries({ mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 })) {
      const mipmap = `${res}/mipmap-${density}`;
      expectPng(read(`${mipmap}/ic_launcher.png`), size);
      expectPng(read(`${mipmap}/ic_launcher_round.png`), size);
      expectPng(read(`${mipmap}/ic_launcher_foreground.png`), size * 108 / 48);
    }
    expect(read(`${res}/values/ic_launcher_background.xml`).toString()).toContain(
      '<color name="ic_launcher_background">#0F1012</color>',
    );
    for (const name of ['ic_launcher', 'ic_launcher_round']) {
      const xml = read(`${res}/mipmap-anydpi-v26/${name}.xml`).toString();
      expect(xml).toContain('<background android:drawable="@color/ic_launcher_background"/>');
      expect(xml).toContain('<foreground android:drawable="@mipmap/ic_launcher_foreground"/>');
    }
  });

  it('Electron 패키지와 메인 창에 아이콘을 연결한다', () => {
    const config = read('electron-builder.yml').toString();
    expect(config).toMatch(/^win:\s*\r?\n {2}icon: resources\/icon\.ico$/m);
    expect(config).toMatch(/^files:\r?\n(?:  -[^\r\n]*\r?\n)*  - resources\/icon\.png$/m);
    const main = read('src/main/index.ts').toString();
    expect(main).toContain("path.join(app.getAppPath(), 'resources', 'icon.png')");
    expect(main).toMatch(/new BrowserWindow\(\{[\s\S]*?existsSync\(icon\) \? \{ icon \} : \{\}/);
  });
});
