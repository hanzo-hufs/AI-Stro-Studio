/**
 * TASK-260 REQ-1: 엄격 SemVer 비교. `v1.5.0`/`1.4.0` 만 인정하고 프리릴리스·빌드 메타·점 4개 등은 거부한다.
 */

export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const STRICT = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/** 잘못된 형식(프리릴리스 `-beta`, 빌드 `+x`, 앞 0, 점 개수 불일치 등)이면 null. */
export function parseSemver(text: unknown): Semver | null {
  if (typeof text !== 'string') return null;
  const match = STRICT.exec(text.trim());
  return match ? { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) } : null;
}

/** `1.5.0` 처럼 접두 `v` 를 뗀 정규 문자열. 잘못된 형식이면 null. */
export function normalizeVersion(text: unknown): string | null {
  const v = parseSemver(text);
  return v ? `${v.major}.${v.minor}.${v.patch}` : null;
}

/** a<b → -1, a=b → 0, a>b → 1. 둘 중 하나라도 잘못된 형식이면 RangeError. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const va = parseSemver(a);
  const vb = parseSemver(b);
  if (!va || !vb) throw new RangeError('지원하지 않는 버전 형식입니다.');
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (va[key] !== vb[key]) return va[key] < vb[key] ? -1 : 1;
  }
  return 0;
}

/** 후보가 현재보다 "엄격히 새로운" 정상 버전일 때만 true. 같은 버전·다운그레이드·잘못된 형식은 모두 false. */
export function isNewerVersion(candidate: unknown, current: unknown): boolean {
  const c = normalizeVersion(candidate);
  const k = normalizeVersion(current);
  return c !== null && k !== null && compareSemver(c, k) === 1;
}
