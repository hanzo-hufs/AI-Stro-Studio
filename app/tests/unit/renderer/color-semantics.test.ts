/**
 * TASK-066 (DEC-78, docs/design/v1.1/COLOR_RULES.md): `--sem-*` 의미 별칭·`tone-<역할>` 클래스·대비/색상각 가드.
 * 값은 C-05(`design-tokens.json` 1.1.0)에서 생성기로 만든 변수에서 읽는다.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import tokens from '../../../contracts/design-tokens.json';
import { THEME_NAMES, buildTokenCss, themeVariables, type ThemeName } from '../../../src/renderer/logic/tokens';

type Rgb = readonly [number, number, number];

const ROLES = ['danger', 'caution', 'routine', 'progress', 'success', 'neutral'] as const;
/** 별칭이 가리키는 원색(COLOR_RULES.md §1, 지시서 REQ-2). */
const ALIAS_SOURCE: Readonly<Record<(typeof ROLES)[number], { readonly solid: string; readonly bg: string }>> = {
  danger: { solid: '--st-err', bg: '--st-err-bg' },
  caution: { solid: '--st-warn', bg: '--st-warn-bg' },
  routine: { solid: '--accent', bg: '--accent-soft' },
  progress: { solid: '--st-run', bg: '--st-run-bg' },
  success: { solid: '--st-done', bg: '--st-done-bg' },
  neutral: { solid: '--text-muted', bg: '--bg-card' },
};
/** 알약 글자 대비 4.5:1을 맞추려고 원색의 `-bg`보다 옅게 정의한 별칭(같은 색, 알파만 낮춤). 값 근거는 TASK-066 보고서 §4. */
const LIGHTER_BG_ALIAS: Readonly<Record<ThemeName, readonly (typeof ROLES)[number][]>> = { nocturne: ['danger'], paper: [] };
const SURFACES = ['--bg-stage', '--bg-card', '--bg-sidebar', '--bg-elevated'] as const;
/** 알약이 놓이는 기본 표면. 4.5:1은 이 표면에서 요구하고, 다른 표면은 3:1 바닥선을 지킨다. */
const PRIMARY_SURFACE = '--bg-stage';
const BASE_CSS = readFileSync(resolve(__dirname, '../../../src/renderer/styles/base.css'), 'utf8');

function parse(hex: string): { readonly rgb: Rgb; readonly alpha: number } {
  const h = hex.replace('#', '');
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return { rgb: [n(0), n(2), n(4)], alpha: h.length === 8 ? n(6) / 255 : 1 };
}

function over(fg: string, bg: Rgb): Rgb {
  const { rgb, alpha } = parse(fg);
  return [0, 1, 2].map((i) => Math.round(rgb[i]! * alpha + bg[i]! * (1 - alpha))) as unknown as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** HSL 색상각(0~360). 규칙서가 "금색과 st-warn이 둘 다 약 39°"라고 잰 것과 같은 방식. */
function hue(hex: string): number {
  const [r, g, b] = parse(hex).rgb.map((c) => c / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

function hueGap(a: string, b: string): number {
  const gap = Math.abs(hue(a) - hue(b));
  return Math.min(gap, 360 - gap);
}

function vars(theme: ThemeName): Readonly<Record<string, string>> {
  return themeVariables(tokens, theme);
}

describe('REQ-1/5①: 두 테마 × 6역할 대비(WCAG AA)', () => {
  for (const theme of THEME_NAMES) {
    for (const role of ROLES) {
      it(`${theme} · ${role}: 알약 글자 4.5:1(기본 표면)·3:1(그 밖 표면), 막대색 3:1`, () => {
        const v = vars(theme);
        const text = parse(v[`--sem-${role}`]!).rgb;
        const pillBg = v[`--sem-${role}-bg`]!;
        const stage = parse(v[PRIMARY_SURFACE]!).rgb;
        expect(contrast(text, over(pillBg, stage))).toBeGreaterThanOrEqual(4.5);
        for (const surface of SURFACES) {
          const base = parse(v[surface]!).rgb;
          expect(contrast(text, over(pillBg, base)), `${surface} 위 알약`).toBeGreaterThanOrEqual(3);
          expect(contrast(text, base), `${surface} 위 막대`).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }
});

describe('REQ-1/5②: 위험·확인 필요·일상 세 색의 색상각 간격', () => {
  for (const theme of THEME_NAMES) {
    it(`${theme}: danger·caution·routine이 서로 20° 이상 떨어져 있다`, () => {
      const v = vars(theme);
      const pairs: [string, string][] = [['danger', 'caution'], ['caution', 'routine'], ['danger', 'routine']];
      for (const [a, b] of pairs) {
        expect(hueGap(v[`--sem-${a}`]!, v[`--sem-${b}`]!), `${a}↔${b}`).toBeGreaterThanOrEqual(20);
      }
    });

    it(`${theme}: caution은 금색(--accent)과 20° 이상 분리된 주황 계열이다`, () => {
      const v = vars(theme);
      expect(hueGap(v['--sem-caution']!, v['--accent']!)).toBeGreaterThanOrEqual(20);
      const caution = hue(v['--sem-caution']!);
      expect(caution).toBeGreaterThan(10);
      expect(caution).toBeLessThan(35);
    });
  }

  it('수정 전 문제의 재현: 옛 nocturne st-warn(#E5A93C)은 금색과 구분되지 않았다(색상각 차 1° 미만)', () => {
    expect(hueGap('#E5A93C', vars('nocturne')['--accent']!)).toBeLessThan(1);
  });
});

describe('REQ-2/5③: 별칭은 원색과 일치한다(가산만)', () => {
  for (const theme of THEME_NAMES) {
    for (const role of ROLES) {
      it(`${theme} · ${role}: --sem-${role}는 원색과 같은 값`, () => {
        const v = vars(theme);
        expect(v[`--sem-${role}`]).toBe(v[ALIAS_SOURCE[role].solid]);
      });

      it(`${theme} · ${role}: --sem-${role}-bg는 원색 배경과 같은 값(문서화된 옅은 별칭은 알파만 낮음)`, () => {
        const v = vars(theme);
        const alias = v[`--sem-${role}-bg`]!;
        const source = v[ALIAS_SOURCE[role].bg]!;
        if (!LIGHTER_BG_ALIAS[theme].includes(role)) {
          expect(alias).toBe(source);
          return;
        }
        expect(alias.slice(0, 7)).toBe(source.slice(0, 7));
        expect(parse(alias).alpha).toBeLessThan(parse(source).alpha);
      });
    }
  }

  it('JSON의 alias 표식이 실제로 같은 값을 가리킨다', () => {
    for (const theme of THEME_NAMES) {
      const color = (tokens.theme[theme] as unknown as { color: Record<string, Record<string, { $value: string; $extensions?: Record<string, unknown> }>> }).color;
      const entries = Object.entries(color['sem']!).filter(([name]) => !name.startsWith('$'));
      expect(entries).toHaveLength(12);
      const expected: Readonly<Record<string, string>> = {
        danger: 'state.err', dangerBg: 'state.errBg', caution: 'state.warn', cautionBg: 'state.warnBg',
        routine: 'accent.base', routineBg: 'accent.soft', progress: 'state.run', progressBg: 'state.runBg',
        success: 'state.done', successBg: 'state.doneBg', neutral: 'text.muted', neutralBg: 'bg.card',
      };
      for (const [name, node] of entries) {
        const alias = node.$extensions?.['dev.aistro.alias'];
        expect(alias, `${theme}.sem.${name} 표식`).toBe(expected[name]);
        const [group, key] = String(alias).split('.');
        const target = color[group!]![key!];
        expect(target, `${theme}.sem.${name} → ${String(alias)}`).toBeDefined();
        const lighter = LIGHTER_BG_ALIAS[theme].some((role) => `${role}Bg` === name);
        if (lighter) expect(node.$value.slice(0, 7)).toBe(target!.$value.slice(0, 7));
        else expect(node.$value, `${theme}.sem.${name}`).toBe(target!.$value);
      }
    }
  });

  it('새 토큰 12종과 조작부 선 색이 2테마에 있고(모두 36개) 기존 23개 변수는 이름 그대로 남아 있다', () => {
    const legacy = [
      '--bg-shell', '--bg-sidebar', '--bg-stage', '--bg-card', '--bg-elevated', '--bg-terminal', '--line-hair', '--line-strong',
      '--text-primary', '--text-secondary', '--text-muted', '--accent', '--accent-text', '--accent-soft',
      '--st-run', '--st-run-bg', '--st-done', '--st-done-bg', '--st-warn', '--st-warn-bg', '--st-err', '--st-err-bg', '--stage-shadow',
    ];
    const added = [...ROLES.flatMap((role) => [`--sem-${role}`, `--sem-${role}-bg`]), '--line-control'];
    expect(added).toHaveLength(13);
    for (const theme of THEME_NAMES) {
      const v = vars(theme);
      for (const name of [...legacy, ...added]) expect(v[name], `${theme} ${name}`).toBeDefined();
      expect(Object.keys(v).sort()).toEqual([...legacy, ...added].sort());
      expect(Object.keys(v)).toHaveLength(36);
    }
  });

  it('C-05 버전은 1.1.0이다', () => {
    const contract = tokens.$extensions['dev.aistro.contract'];
    expect(contract.version).toBe('1.1.0');
    expect(contract.id).toBe('C-05');
  });

  it('REQ-1: 주의색 확정값(근거는 보고서 §4)', () => {
    expect(vars('nocturne')['--sem-caution']).toBe('#FB8856');
    expect(vars('paper')['--sem-caution']).toBe('#964608');
  });

  it('REQ-3: 생성기는 --sem-* 변수를 두 테마 블록에 같은 순서로 내보낸다', () => {
    const css = buildTokenCss(tokens);
    expect(css).toBe(buildTokenCss(tokens));
    for (const theme of THEME_NAMES) {
      const block = css.split(`.theme-${theme} {`)[1]!.split('}')[0]!;
      for (const role of ROLES) {
        expect(block).toContain(`  --sem-${role}: ${vars(theme)[`--sem-${role}`]};`);
        expect(block).toContain(`  --sem-${role}-bg: ${vars(theme)[`--sem-${role}-bg`]};`);
      }
    }
  });
});

function toneRule(name: string): string | undefined {
  return BASE_CSS.split('\n').find((line) => line.startsWith(`.tone-${name} {`));
}

describe('REQ-4/5④: tone-<역할> 클래스 12종', () => {
  it('새 6종과 기존 6종 이름이 모두 base.css에 있다', () => {
    for (const name of [...ROLES, 'err', 'warn', 'accent', 'run', 'done', 'muted']) {
      expect(toneRule(name), `.tone-${name}`).toBeDefined();
    }
  });

  it('새 6종은 --sem-* 별칭만 쓴다', () => {
    for (const role of ROLES) {
      expect(toneRule(role)).toBe(`.tone-${role} { background: var(--sem-${role}-bg); color: var(--sem-${role}); }`);
    }
  });

  it('기존 6종은 이름을 유지하고 새 역할 별칭을 가리킨다', () => {
    const map = { err: 'danger', warn: 'caution', accent: 'routine', run: 'progress', done: 'success', muted: 'neutral' } as const;
    for (const [old, role] of Object.entries(map)) {
      expect(toneRule(old)).toBe(`.tone-${old} { background: var(--sem-${role}-bg); color: var(--sem-${role}); }`);
    }
  });

  it('tone 규칙에는 HEX·rgb() 리터럴이 없다', () => {
    for (const line of BASE_CSS.split('\n').filter((l) => l.startsWith('.tone-'))) {
      expect(line).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
  });
});
