/**
 * C-05 디자인 토큰(W3C DTCG 형식) → CSS 사용자 정의 속성 생성기.
 * - styles/tokens.css는 이 생성기의 출력과 같아야 한다(tests/unit/renderer/tokens.test.ts가 검사).
 * - 컴포넌트는 HEX를 직접 쓰지 않고 여기서 만든 변수만 쓴다(C-05 usageRule).
 * DOM에 의존하지 않는 순수 모듈이다.
 */

export type ThemeName = 'nocturne' | 'paper';

export const THEME_NAMES: readonly ThemeName[] = ['nocturne', 'paper'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function child(node: unknown, key: string, path: string): Record<string, unknown> {
  if (!isRecord(node)) throw new Error(`C-05 토큰 형식 오류: ${path}가 객체가 아님`);
  const next = node[key];
  if (!isRecord(next)) throw new Error(`C-05 토큰 형식 오류: ${path}.${key} 없음`);
  return next;
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** $value를 가진 잎 노드를 [경로, 값]으로 순서대로 꺼낸다($로 시작하는 메타 키는 건너뜀). */
function leaves(node: Record<string, unknown>, prefix: readonly string[] = []): [readonly string[], unknown][] {
  const out: [readonly string[], unknown][] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith('$') || !isRecord(value)) continue;
    if ('$value' in value) out.push([[...prefix, key], value['$value']]);
    else out.push(...leaves(value, [...prefix, key]));
  }
  return out;
}

const COLOR_GROUP_PREFIX: Readonly<Record<string, string>> = {
  bg: 'bg',
  line: 'line',
  text: 'text',
  accent: 'accent',
  state: 'st',
  /** 의미 별칭(C-05 1.1.0, DEC-78): `--sem-danger` · `--sem-danger-bg` … 값은 alias가 가리키는 원색과 같다. */
  sem: 'sem',
};

function colorVarName(path: readonly string[]): string {
  const [group, name] = path;
  if (group === undefined || name === undefined || path.length !== 2) throw new Error(`C-05 색 토큰 경로 오류: ${path.join('.')}`);
  const prefix = COLOR_GROUP_PREFIX[group];
  if (prefix === undefined) throw new Error(`C-05 알 수 없는 색 그룹: ${group}`);
  if (group === 'accent' && name === 'base') return '--accent';
  return `--${prefix}-${kebab(name)}`;
}

function shadowValue(value: unknown): string {
  if (!Array.isArray(value)) throw new Error('C-05 그림자 토큰은 배열이어야 함');
  return value
    .map((layer: unknown) => {
      if (!isRecord(layer)) throw new Error('C-05 그림자 층 형식 오류');
      const { offsetX, offsetY, blur, spread, color } = layer;
      return [offsetX, offsetY, blur, spread, color].map((v) => str(v, 'shadow')).join(' ');
    })
    .join(', ');
}

function str(value: unknown, path: string): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  throw new Error(`C-05 토큰 값 오류: ${path}`);
}

/** 테마별 변수(색 22개 + 의미 별칭 12개 + 무대 그림자 1개 = 35개). */
export function themeVariables(doc: unknown, theme: ThemeName): Readonly<Record<string, string>> {
  const themeNode = child(child(doc, 'theme', '$'), theme, 'theme');
  const vars: Record<string, string> = {};
  for (const [path, value] of leaves(child(themeNode, 'color', `theme.${theme}`))) {
    vars[colorVarName(path)] = str(value, path.join('.'));
  }
  for (const [path, value] of leaves(child(themeNode, 'shadow', `theme.${theme}`))) {
    vars[`--${path.join('-')}-shadow`] = shadowValue(value);
  }
  return vars;
}

function fontList(value: unknown): string {
  if (!Array.isArray(value)) throw new Error('C-05 글꼴 목록 형식 오류');
  return value
    .map((f: unknown) => {
      const name = str(f, 'font.family');
      return /^[a-z-]+$/.test(name) ? name : `'${name.replace(/'/g, '')}'`;
    })
    .join(', ');
}

/** 테마와 무관한 공통 변수(글꼴·굵기·크기·줄 높이·반경). */
export function rootVariables(doc: unknown): Readonly<Record<string, string>> {
  const font = child(doc, 'font', '$');
  const vars: Record<string, string> = {};
  for (const [path, value] of leaves(child(font, 'family', 'font'))) vars[`--font-${path.join('-')}`] = fontList(value);
  for (const [path, value] of leaves(child(font, 'weight', 'font'))) vars[`--fw-${path.join('-')}`] = str(value, path.join('.'));
  for (const [path, value] of leaves(child(font, 'size', 'font'))) vars[`--fs-${path.join('-')}`] = str(value, path.join('.'));
  for (const [path, value] of leaves(child(font, 'lineHeight', 'font'))) vars[`--lh-${path.join('-')}`] = str(value, path.join('.'));
  for (const [path, value] of leaves(child(doc, 'radius', '$'))) vars[`--radius-${path.join('-')}`] = str(value, path.join('.'));
  return vars;
}

function block(selector: string, vars: Readonly<Record<string, string>>): string {
  const lines = Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`);
  return `${selector} {\n${lines.join('\n')}\n}\n`;
}

/** styles/tokens.css 전체 내용. 같은 입력이면 항상 같은 문자열을 만든다. */
export function buildTokenCss(doc: unknown): string {
  const header = '/* 자동 생성 파일 — 직접 수정 금지. 원천: app/contracts/design-tokens.json (C-05), 생성기: src/renderer/logic/tokens.ts */\n';
  return [header, block(':root', rootVariables(doc)), ...THEME_NAMES.map((t) => block(`.theme-${t}`, themeVariables(doc, t)))].join('\n');
}
