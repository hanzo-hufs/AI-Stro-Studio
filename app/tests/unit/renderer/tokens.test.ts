import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import tokens from '../../../contracts/design-tokens.json';
import { THEME_NAMES, buildTokenCss, rootVariables, themeVariables } from '../../../src/renderer/logic/tokens';

const RENDERER_DIR = resolve(__dirname, '../../../src/renderer');

function listFiles(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

describe('C-05 토큰 → CSS 변수 (Nocturne / Paper)', () => {
  it('두 테마의 대표 색을 C-05 값 그대로 변수로 만든다', () => {
    const noc = themeVariables(tokens, 'nocturne');
    const pap = themeVariables(tokens, 'paper');
    expect(noc['--bg-stage']).toBe('#1A1B1F');
    expect(pap['--bg-stage']).toBe('#FFFFFF');
    expect(noc['--accent']).toBe('#E2B96F');
    expect(pap['--accent']).toBe('#1E4D40');
    expect(noc['--accent-text']).toBe('#141518');
    expect(noc['--text-muted']).toBe('#8D919E');
    expect(pap['--st-err']).toBe('#A6262C');
  });

  it('알파 색은 8자리 HEX를 유지하고 camelCase는 kebab-case로 바꾼다', () => {
    const noc = themeVariables(tokens, 'nocturne');
    expect(noc['--accent-soft']).toBe('#E2B96F21');
    expect(noc['--st-run-bg']).toBe('#6AB0E021');
    expect(noc['--st-err-bg']).toBe('#FF858924');
  });

  it('그림자 토큰을 CSS box-shadow 문자열로 합성한다', () => {
    expect(themeVariables(tokens, 'nocturne')['--stage-shadow']).toBe('0px 0px 0px 1px #272932, 0px 10px 28px 0px #00000073');
    expect(themeVariables(tokens, 'paper')['--stage-shadow']).toBe('0px 0px 0px 1px #DDDAD2, 0px 6px 20px 0px #1919180F');
  });

  it('두 테마는 같은 변수 이름 집합을 가진다(테마 전환 시 빠진 변수 없음)', () => {
    const a = Object.keys(themeVariables(tokens, 'nocturne')).sort();
    const b = Object.keys(themeVariables(tokens, 'paper')).sort();
    expect(a).toEqual(b);
    expect(a.length).toBe(36); // 기존 23 + C-05 1.1.0 의미 별칭 12 + --line-control 1
    expect(THEME_NAMES).toEqual(['nocturne', 'paper']);
  });

  it('공통 변수(폰트·굵기·크기·반경)를 :root용으로 만든다', () => {
    const root = rootVariables(tokens);
    expect(root['--font-ui']?.startsWith("'Pretendard Variable', 'Pretendard'")).toBe(true);
    expect(root['--font-mono']).toContain('monospace');
    expect(root['--fw-semibold']).toBe('600');
    expect(root['--fs-body']).toBe('13.5px');
    expect(root['--lh-body']).toBe('1.5');
    expect(root['--radius-pill']).toBe('999px');
  });

  it('생성 CSS는 :root · .theme-nocturne · .theme-paper 블록을 결정적으로 만든다', () => {
    const css = buildTokenCss(tokens);
    expect(css).toBe(buildTokenCss(tokens));
    expect(css).toContain(':root {');
    expect(css).toContain('.theme-nocturne {');
    expect(css).toContain('.theme-paper {');
    expect(css).toContain('  --bg-shell: #0F1012;');
  });

  it('잘못된 토큰 문서는 조용히 넘기지 않고 오류를 던진다', () => {
    expect(() => themeVariables({}, 'nocturne')).toThrow();
  });

  it('styles/tokens.css 파일이 생성기 출력과 일치한다(손 편집·드리프트 방지)', () => {
    const onDisk = readFileSync(join(RENDERER_DIR, 'styles', 'tokens.css'), 'utf8').replace(/\r\n/g, '\n');
    expect(onDisk).toBe(buildTokenCss(tokens));
  });

  it('컴포넌트 CSS·TSX에는 HEX 색을 직접 쓰지 않는다(C-05 usageRule)', () => {
    const hexInDecl = /#[0-9a-fA-F]{3,8}\b/;
    const offenders: string[] = [];
    for (const file of listFiles(RENDERER_DIR, ['.css'])) {
      if (file.endsWith(`${join('styles', 'tokens.css')}`)) continue;
      const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const block of src.match(/\{[^{}]*\}/g) ?? []) {
        if (hexInDecl.test(block)) offenders.push(file);
      }
    }
    for (const file of listFiles(RENDERER_DIR, ['.tsx'])) {
      const src = readFileSync(file, 'utf8');
      if (/['"`]#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?['"`]/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
