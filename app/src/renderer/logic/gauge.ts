/**
 * CSP(DEC-33 `style-src-attr 'none'`) 안전 게이지: 인라인 style 대신 5% 단위 클래스(pct-0 ~ pct-100)로 너비를 정한다.
 * 클래스 정의는 styles/office.css.
 */

export function pctBucket(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  const clamped = Math.min(100, Math.max(0, pct));
  return Math.round(clamped / 5) * 5;
}

export function pctClass(pct: number): string {
  return `pct-${pctBucket(pct)}`;
}
