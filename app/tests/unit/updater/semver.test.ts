/** TASK-260 REQ-1: 엄격 SemVer 비교 (app/src/main/updater/semver.ts). */
import { describe, expect, it } from 'vitest';
import { compareSemver, isNewerVersion, normalizeVersion, parseSemver } from '../../../src/main/updater/semver';

describe('semver', () => {
  it('v 접두를 떼어 정규화한다', () => {
    expect(normalizeVersion('v1.5.0')).toBe('1.5.0');
    expect(normalizeVersion(' 1.4.0 ')).toBe('1.4.0');
    expect(parseSemver('v10.20.30')).toEqual({ major: 10, minor: 20, patch: 30 });
  });

  it.each(['1.5', '1.5.0.1', 'v1.5.0-beta.1', '1.5.0+build', '01.5.0', '1.5.x', '', 'latest', '../1.5.0', '1.5.0\n2.0.0'])('잘못된/프리릴리스 형식 %j 는 거부한다', (text) => {
    expect(parseSemver(text)).toBeNull();
    expect(normalizeVersion(text)).toBeNull();
  });

  it('문자열이 아닌 값도 거부한다', () => {
    expect(parseSemver(undefined)).toBeNull();
    expect(parseSemver(150)).toBeNull();
    expect(parseSemver({})).toBeNull();
  });

  it('compareSemver 는 -1/0/1 을 낸다(숫자 비교: 1.10.0 > 1.9.0)', () => {
    expect(compareSemver('1.4.0', '1.5.0')).toBe(-1);
    expect(compareSemver('v1.5.0', '1.5.0')).toBe(0);
    expect(compareSemver('2.0.0', '1.99.99')).toBe(1);
    expect(compareSemver('1.10.0', '1.9.0')).toBe(1);
    expect(compareSemver('1.5.1', '1.5.0')).toBe(1);
  });

  it('compareSemver 는 잘못된 형식이면 던진다', () => {
    expect(() => compareSemver('1.5.0-rc1', '1.5.0')).toThrow(RangeError);
    expect(() => compareSemver('1.5.0', 'abc')).toThrow(RangeError);
  });

  it('isNewerVersion 은 엄격히 새로운 정상 버전만 true (같은 버전·다운그레이드·잘못된 형식은 false)', () => {
    expect(isNewerVersion('v1.5.0', '1.4.0')).toBe(true);
    expect(isNewerVersion('1.4.0', '1.4.0')).toBe(false);
    expect(isNewerVersion('1.3.5', '1.4.0')).toBe(false);
    expect(isNewerVersion('2.0.0-beta', '1.4.0')).toBe(false);
    expect(isNewerVersion('1.5.0', 'dev')).toBe(false);
    expect(isNewerVersion(null, '1.4.0')).toBe(false);
  });
});
