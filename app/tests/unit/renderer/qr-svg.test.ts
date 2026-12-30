/**
 * TASK-167(DEC-249): 100% 오프라인 순수 TypeScript QR SVG 생성기 —
 * 구조(모듈 수 17+4v · 3모서리 7×7 파인더 · 다크 모듈 · Quiet Zone viewBox · 결정론 · v1/v7/v10 경계 · 빈 문자열 null),
 * ISO/IEC 18004 자가 검증(마스크 해제 → 데이터 코드워드 추출 → RS 신드롬 0 → 바이트 모드 UTF-8 복원),
 * SettingsView Google OTP QR UI(QR svg·수동 키·복사·1시간 유효 안내), CSS HEX 0건 · JSX 인라인 style 0건,
 * Studio/PreviewPane 모달 오픈 시 suspended 연동.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  QR_QUIET_ZONE,
  buildQrSvgSafe,
  encodeQrSvg,
  formatBitsForMask,
  penaltyScore,
  versionBitsFor,
} from '../../../src/renderer/logic/qr-svg';
import { RemoteTotpSettings } from '../../../src/renderer/components/views/SettingsView';

const noop = () => undefined;
import { PreviewPane } from '../../../src/renderer/components/preview/PreviewPane';
import { fileSource } from '../../../src/renderer/preview/registry';

const src = (rel: string) => readFileSync(resolve(__dirname, '../../../src/renderer', rel), 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/;

const OTP_URI = 'otpauth://totp/AI-Stro:user?secret=JBSWY3DPEHPK3PXP&issuer=AI-Stro';

/** 테스트용 최소 검증기: 최종 matrix에서 마스크를 읽어 해제하고 기능 패턴 외 셀을 지그재그로 읽는다. */
function functionCells(version: number, size: number): boolean[][] {
  const fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < size && y < size) fn[y]![x] = true;
  };
  // 파인더 3곳 + 구분선 + 포맷 영역(9×9 모서리 밴드 — 타이밍·포맷·다크 모듈 포함)
  for (let y = 0; y < 9; y += 1) for (let x = 0; x < 9; x += 1) mark(x, y);
  for (let y = 0; y < 9; y += 1) for (let x = size - 8; x < size; x += 1) mark(x, y);
  for (let y = size - 8; y < size; y += 1) for (let x = 0; x < 9; x += 1) mark(x, y);
  // 타이밍(행 6·열 6)
  for (let i = 0; i < size; i += 1) { mark(i, 6); mark(6, i); }
  // 정렬 패턴
  const centers: Readonly<Record<number, readonly number[]>> = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
    11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62], 14: [6, 26, 46, 66], 15: [6, 26, 48, 70],
    16: [6, 26, 50, 74], 17: [6, 30, 54, 78], 18: [6, 30, 56, 82], 19: [6, 30, 58, 86], 20: [6, 34, 62, 90],
  };
  const cs = centers[version] ?? [];
  for (const cy of cs) {
    for (const cx of cs) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) mark(cx + dx, cy + dy);
    }
  }
  // 버전 정보(v7~20)
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      mark(a, b);
      mark(b, a);
    }
  }
  return fn;
}

function maskAt(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return false;
  }
}

function readFormatBits(matrix: readonly (readonly boolean[])[]): { readonly mask: number; readonly bits: number } {
  const size = matrix.length;
  const bit = (i: number) => {
    if (i <= 5) return matrix[i]![8]!;
    if (i === 6) return matrix[7]![8]!;
    if (i === 7) return matrix[8]![8]!;
    if (i === 8) return matrix[8]![7]!;
    return matrix[8]![14 - i]!;
  };
  let bits = 0;
  for (let i = 0; i < 15; i += 1) bits |= (bit(i) ? 1 : 0) << i;
  const unmasked = bits ^ 0x5412;
  // 포맷 데이터의 상위 5비트 = (ECC 2비트 << 3) | mask 3비트 → mask는 bits 2..0
  return { mask: (unmasked >> 10) & 0b111, bits };
}

/** RS 신드롬: 각 블록의 (데이터+ecc) 다항식이 α^0..α^(ec-1)에서 0인지 확인. */
function syndromeZero(codewords: readonly number[], ec: number): boolean {
  const exp: number[] = new Array(600).fill(0);
  const log: number[] = new Array(256).fill(0);
  let v = 1;
  for (let i = 0; i < 255; i += 1) { exp[i] = v; log[v] = i; v <<= 1; if (v & 0x100) v ^= 0x11d; }
  for (let i = 255; i < 600; i += 1) exp[i] = exp[i - 255]!;
  const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : exp[(log[a] ?? 0) + (log[b] ?? 0)]!);
  for (let root = 0; root < ec; root += 1) {
    let acc = 0;
    for (const cw of codewords) acc = mul(acc, exp[root]!) ^ cw;
    if (acc !== 0) return false;
  }
  return true;
}

const EC_M: Readonly<Record<number, { g1: number; g1d: number; g2: number; g2d: number; ec: number }>> = {
  1: { g1: 1, g1d: 16, g2: 0, g2d: 0, ec: 10 }, 2: { g1: 1, g1d: 28, g2: 0, g2d: 0, ec: 16 }, 3: { g1: 1, g1d: 44, g2: 0, g2d: 0, ec: 26 },
  4: { g1: 2, g1d: 32, g2: 0, g2d: 0, ec: 18 }, 5: { g1: 2, g1d: 43, g2: 0, g2d: 0, ec: 24 }, 6: { g1: 4, g1d: 27, g2: 0, g2d: 0, ec: 16 },
  7: { g1: 4, g1d: 31, g2: 0, g2d: 0, ec: 18 }, 8: { g1: 2, g1d: 38, g2: 2, g2d: 39, ec: 22 }, 9: { g1: 3, g1d: 36, g2: 2, g2d: 37, ec: 22 },
  10: { g1: 4, g1d: 43, g2: 1, g2d: 44, ec: 26 },
  11: { g1: 1, g1d: 50, g2: 4, g2d: 51, ec: 30 },
  12: { g1: 6, g1d: 36, g2: 2, g2d: 37, ec: 22 },
  13: { g1: 8, g1d: 37, g2: 1, g2d: 38, ec: 22 },
  14: { g1: 4, g1d: 40, g2: 5, g2d: 41, ec: 24 },
  15: { g1: 5, g1d: 41, g2: 5, g2d: 42, ec: 24 },
  16: { g1: 7, g1d: 45, g2: 3, g2d: 46, ec: 28 },
  17: { g1: 10, g1d: 46, g2: 1, g2d: 47, ec: 28 },
  18: { g1: 9, g1d: 43, g2: 4, g2d: 44, ec: 26 },
  19: { g1: 3, g1d: 44, g2: 11, g2d: 45, ec: 26 },
  20: { g1: 3, g1d: 41, g2: 13, g2d: 42, ec: 26 },
};

/** 버전 정보(v7~20) 18비트가 위치별로 올바르게 들어갔는지 확인한다(v1~6은 확인 대상 없음 → true). */
function decodedVersion(matrix: readonly (readonly boolean[])[], version: number): boolean {
  if (version < 7) return true;
  const size = matrix.length;
  const bitsA = versionBitsFor(version);
  for (let i = 0; i < 18; i += 1) {
    const expectBit = ((bitsA >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    if (matrix[b]![a]! !== expectBit || matrix[a]![b]! !== expectBit) return false;
  }
  return true;
}

/** 최종 matrix에서 원문 바이트를 복원하고 RS 정합성·마스크 정보 위치를 함께 돌려준다. */
function decodeMatrix(matrix: readonly (readonly boolean[])[], version: number): { readonly text: string; readonly formatBitsOk: boolean } {
  const size = matrix.length;
  const { mask, bits } = readFormatBits(matrix);
  void bits;
  const fn = functionCells(version, size);
  const bitsOut: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (fn[y]![x]) continue;
        let bit = matrix[y]![x]!;
        if (maskAt(mask, x, y)) bit = !bit;
        bitsOut.push(bit ? 1 : 0);
      }
    }
  }
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bitsOut.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bitsOut[i + j]!;
    codewords.push(byte);
  }
  const spec = EC_M[version]!;
  const total = spec.g1 * spec.g1d + spec.g2 * spec.g2d + (spec.g1 + spec.g2) * spec.ec;
  const finalCw = codewords.slice(0, total);
  // 인터리빙 해제
  const blocks: number[][] = [];
  const sizes = [...new Array<number>(spec.g1).fill(spec.g1d), ...new Array<number>(spec.g2).fill(spec.g2d)];
  for (const s of sizes) blocks.push(new Array<number>(s + spec.ec).fill(0));
  let idx = 0;
  const maxData = Math.max(...sizes);
  for (let i = 0; i < maxData; i += 1) {
    for (let b = 0; b < sizes.length; b += 1) {
      if (i < sizes[b]!) blocks[b]![i] = finalCw[idx++] ?? 0;
    }
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (let b = 0; b < sizes.length; b += 1) blocks[b]![sizes[b]! + i] = finalCw[idx++] ?? 0;
  }
  const rsOk = blocks.every((block) => syndromeZero(block, spec.ec));
  const data = blocks.flatMap((block, b) => block.slice(0, sizes[b]!));
  // 비트 스트림 → 모드 0100, 길이, UTF-8 바이트
  const stream: number[] = [];
  for (const byte of data) for (let i = 7; i >= 0; i -= 1) stream.push((byte >>> i) & 1);
  const take = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i += 1) v = (v << 1) | (stream.shift() ?? 0);
    return v;
  };
  const mode = take(4);
  const len = take(version <= 9 ? 8 : 16);
  if (mode !== 0b0100) return { text: '', formatBitsOk: false };
  const bytes: number[] = [];
  for (let i = 0; i < len; i += 1) bytes.push(take(8));
  return { text: new TextDecoder().decode(new Uint8Array(bytes)), formatBitsOk: rsOk };
}

describe('REQ-1 qr-svg 구조·경계값', () => {
  it('otpauth URI: 모듈 수 17+4*version · Quiet Zone viewBox · 결정론 · path는 Quiet Zone 좌표계', () => {
    const qr = encodeQrSvg(OTP_URI);
    expect(qr.modules).toBe(17 + 4 * qr.version);
    expect(qr.matrix).toHaveLength(qr.modules);
    expect(qr.matrix.every((row) => row.length === qr.modules)).toBe(true);
    const total = qr.modules + QR_QUIET_ZONE * 2;
    expect(QR_QUIET_ZONE).toBe(4);
    expect(qr.viewBox).toBe(`0 0 ${total} ${total}`);
    // 결정론: 같은 입력 → 같은 결과
    expect(encodeQrSvg(OTP_URI)).toEqual(qr);
    // path가 Quiet Zone만큼 오프셋된 좌표만 사용(첫 좌표는 4 이상, total-4 미만)
    const coords = [...qr.path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
    expect(coords.length).toBeGreaterThan(0);
    for (const [x, y] of coords) {
      expect(x).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(y).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(x).toBeLessThan(QR_QUIET_ZONE + qr.modules);
      expect(y).toBeLessThan(QR_QUIET_ZONE + qr.modules);
    }
    expect(coords.every(([x, y]) => qr.matrix[y - QR_QUIET_ZONE]![x - QR_QUIET_ZONE] === true)).toBe(true);
  });

  it('3모서리 7×7 파인더 패턴과 구분선이 있다', () => {
    const qr = encodeQrSvg(OTP_URI);
    const size = qr.modules;
    const checkFinder = (ox: number, oy: number) => {
      for (let dy = 0; dy < 7; dy += 1) {
        for (let dx = 0; dx < 7; dx += 1) {
          const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
          expect(qr.matrix[oy + dy]![ox + dx], `finder(${ox},${oy}) ${dx},${dy}`).toBe(ring !== 2);
        }
      }
    };
    checkFinder(0, 0);
    checkFinder(size - 7, 0);
    checkFinder(0, size - 7);
    // 구분선(파인더 바깥 한 줄)은 밝음
    for (let i = 0; i < 8; i += 1) {
      expect(qr.matrix[7]![i]).toBe(false);
      expect(qr.matrix[i]![7]).toBe(false);
    }
  });

  it('다크 모듈 (row 8, col size-8)은 항상 어둡다', () => {
    for (const text of ['a', OTP_URI, 'x'.repeat(120)]) {
      const qr = encodeQrSvg(text);
      expect(qr.matrix[qr.modules - 8]![8]).toBe(true);
    }
  });

  it('짧은 문자열은 Version 1, 긴 otpauth URI(~120자)는 더 높은 버전, 빈 문자열은 null', () => {
    expect(encodeQrSvg('hello').version).toBe(1);
    const long = `otpauth://totp/AI-Stro:user?secret=${'JBSWY3DPEHPK3PXP'.repeat(6)}&issuer=AI-Stro`;
    expect(long.length).toBeGreaterThanOrEqual(118);
    const longQr = encodeQrSvg(long);
    expect(longQr.version).toBeGreaterThanOrEqual(7);
    expect(longQr.version).toBeLessThanOrEqual(10);
    expect(buildQrSvgSafe('')).toBeNull();
    expect(buildQrSvgSafe('   ')).not.toBeNull();
    expect(() => encodeQrSvg('')).toThrow();
    expect(buildQrSvgSafe('a'.repeat(1000))).toBeNull(); // 용량 초과 → null
  });

  it('포맷 정보·버전 정보 상수가 표준과 일치한다(M 마스크0 = 0x5412, v7 = 0x7c94, v10 = 0xa4d3)', () => {
    expect(formatBitsForMask(0)).toBe(0x5412);
    expect(versionBitsFor(7)).toBe(0x7c94);
    expect(versionBitsFor(10)).toBe(0xa4d3);
  });

  it('최종 matrix의 포맷 비트·마스크가 일관되고, RS 신드롬 0 + 원문 복원이 모든 버전대에서 성립한다', () => {
    const cases = [
      'hello', // v1
      OTP_URI, // v5 전후
      `otpauth://totp/AI-Stro:user?secret=${'JBSWY3DPEHPK3PXP'.repeat(6)}&issuer=AI-Stro`, // v7+ (버전 정보)
      `otpauth://totp/AI-Stro:user?secret=${'JBSWY3DPEHPK3PXP'.repeat(9)}&issuer=AI-Stro`, // v10 (16비트 길이 필드)
      '가나다 한글 UTF-8 테스트', // 멀티바이트
    ];
    let sawV10 = false;
    for (const text of cases) {
      const qr = encodeQrSvg(text);
      if (qr.version === 10) sawV10 = true;
      expect(decodedVersion(qr.matrix, qr.version)).toBe(true);
      const decoded = decodeMatrix(qr.matrix, qr.version);
      expect(decoded.formatBitsOk, text.slice(0, 20)).toBe(true);
      expect(decoded.text, text.slice(0, 20)).toBe(text);
    }
    expect(sawV10).toBe(true);
  });

  it('Version 11~20: 각 버전 최대 용량에서 버전 정보·RS 신드롬 0·원문 복원이 성립한다', () => {
    for (let version = 11; version <= 20; version += 1) {
      const spec = EC_M[version]!;
      const maxBytes = spec.g1 * spec.g1d + spec.g2 * spec.g2d - 3; // 모드 4 + 길이 16 + 종단 4비트 = 3바이트
      const text = 'AI-Stro/'.repeat(100).slice(0, maxBytes);
      const qr = encodeQrSvg(text);
      expect(qr.version).toBe(version);
      expect(decodedVersion(qr.matrix, version), `v${version}`).toBe(true);
      const decoded = decodeMatrix(qr.matrix, version);
      expect(decoded.formatBitsOk, `v${version}`).toBe(true);
      expect(decoded.text, `v${version}`).toBe(text);
    }
    expect(buildQrSvgSafe('a'.repeat(666))?.version).toBe(20);
    expect(buildQrSvgSafe('a'.repeat(667))).toBeNull();
  });

  it('penaltyScore는 4개 규칙을 점수화한다', () => {
    const size = 4;
    const empty = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    // 전부 밝음: 행/열 연속 4는 5 미만 → 규칙1 0, 규칙2(2×2) 9개*3=27, 규칙4: 어두움 0% → |0-50|/5=10 → 100
    expect(penaltyScore(empty)).toBe(27 + 100);
    // 체커보드: 규칙1 없음(연속 1), 2×2 없음, 규칙3 없음, 어두움 50% → 0
    const checker = Array.from({ length: 6 }, (_, y) => Array.from({ length: 6 }, (_, x) => (x + y) % 2 === 0));
    expect(penaltyScore(checker)).toBe(0);
  });
});

describe('REQ-1 SettingsView — Google OTP QR UI', () => {
  const pending = { key: 'JBSWY3DPEHPK3PXP', uri: OTP_URI };
  const render = () => renderToStaticMarkup(createElement(RemoteTotpSettings, { initialPending: pending }));

  it('QR <svg>·수동 설정 키·복사 버튼·안내 문구가 함께 렌더된다', () => {
    const html = render();
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Google OTP 등록 QR 코드"');
    expect(html).toContain('class="otp-qr-box"');
    expect(html).toContain('class="otp-qr-bg"');
    expect(html).toContain('class="otp-qr-fg"');
    expect(html).toContain('viewBox="0 0 ');
    // 수동 키 폴백·복사 버튼 유지
    expect(html).toContain('JBSW Y3DP EHPK 3PXP');
    expect(html).toContain('>복사</button>');
    expect(html).toContain('secret=JBSWY3DPEHPK3PXP&amp;issuer=AI-Stro');
    // 안내 문구(QR 스캔 + 1시간 유효)
    expect(html).toContain('QR 코드 스캔');
    expect(html).toContain('키 유효 5분');
    expect(html).toContain('인증 후 1시간 동안 재입력 없이 유효');
  });

  it('OTP 등록 완료 상태가 표시된다', () => {
    expect(src('components/views/SettingsView.tsx')).toContain('Google OTP 등록됨');
  });

  it('SettingsView 소스는 qr-svg를 사용하며 외부 패키지·네트워크 호출이 없다', () => {
    const settings = src('components/views/SettingsView.tsx');
    expect(settings).toContain("import { buildQrSvgSafe } from '../../logic/qr-svg';");
    expect(settings).toContain('buildQrSvgSafe(pending.uri)');
    const qr = src('logic/qr-svg.ts');
    expect(qr).not.toMatch(/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|require\s*\(|import\s*\()/);
    expect(qr).not.toMatch(/from\s+['"][^.'"]/); // 외부 패키지 import 0건
  });

  it('base.css에 .otp-qr-* 클래스가 있고 HEX 0건이며 184px·crispEdges·흰 배경/검정 모듈이다', () => {
    const css = stripComments(src('styles/base.css'));
    for (const cls of ['.otp-qr-box', '.otp-qr-svg', '.otp-qr-bg', '.otp-qr-fg']) expect(css, cls).toContain(cls);
    expect(css).toMatch(/\.otp-qr-svg\s*\{[^}]*width:\s*184px;[^}]*height:\s*184px;[^}]*shape-rendering:\s*crispEdges;/);
    expect(css).toMatch(/\.otp-qr-bg\s*\{[^}]*fill:\s*rgb\(255,\s*255,\s*255\);/);
    expect(css).toMatch(/\.otp-qr-fg\s*\{[^}]*fill:\s*rgb\(17,\s*24,\s*39\);/);
    expect(css).not.toMatch(HEX);
  });

  it('SettingsView·qr-svg·PreviewPane·Studio에 JSX 인라인 style={{}}가 없다', () => {
    for (const file of ['components/views/SettingsView.tsx', 'logic/qr-svg.ts', 'components/preview/PreviewPane.tsx', 'components/shell/Studio.tsx']) {
      expect(src(file), file).not.toMatch(/style=\{\{/);
    }
  });
});

describe('REQ-2 Studio 모달 오픈 시 PreviewPane suspended 연동', () => {
  it('PreviewPane은 suspended=true일 때 도킹 effect를 건너뛰고(이전 뷰는 dispose로 닫힘) 상태 문구를 보여 준다', () => {
    const pane = src('components/preview/PreviewPane.tsx');
    expect(pane).toContain('readonly suspended?: boolean;');
    expect(pane).toContain('const effectiveSuspended = suspended || docHidden;');
    expect(pane).toContain('if (!dockActive || ipc === null || host === null || effectiveSuspended) return;');
    expect(pane).toContain('}, [dockActive, ipc, selected, effectiveSuspended]);');
    expect(pane).toContain('if (effectiveSuspended) setDock(null);');
    const html = renderToStaticMarkup(createElement(PreviewPane, {
      entries: [], newPreviewPaths: new Set<string>(), selected: fileSource('media/demo.mp4', 100, null)!,
      ipc: { invoke: async () => ({ ok: true }) } as never, theme: 'nocturne', suspended: true, onSelect: noop, onClose: noop,
    }));
    expect(html).toContain('모달이 열려 있는 동안 미리보기를 잠시 멈췄습니다.');
    expect(html).toContain('class="preview-native-host"');
  });

  it('Studio는 열린 모달과 화면 전환 상태를 합쳐 PreviewPane에 전달한다', () => {
    const studio = src('components/shell/Studio.tsx');
    expect(studio).toContain('const previewSuspended = anyModalOpen || screensaverActive || Boolean(inert) || setupStageActive;');
    expect(studio).toContain('suspended={previewSuspended}');
    // TASK-179(DEC-107 · Q-32) · TASK-309(DEC-477) · TASK-321(DEC-478) · TASK-325: 조직 개편 동결(restructureFrozen)·제안 팝업(proposalModalOpen)·전체 권한 동의 모달(fullAccessModalOpen)·네트워크 끊김 팝업(networkModalOpen)도 모달로 취급해 함께 포함한다.
    expect(studio).toContain('const anyModalOpen = showSetupModal || networkModalOpen || fullAccessModalOpen || cuGrantModalOpen || addingRole || (manageProject !== null && manage !== null) || manualFailoverOpen || retireDialogOpen || fallbackRetirement !== null || shortcutHelpOpen || restructureFrozen || shutdownOpen || proposalModalOpen;');
    expect(studio).toContain("const retireDialogOpen = retireDialogKey !== null && Boolean(project.roles[Number(retireDialogKey.replace(/^role-/, ''))]);");
    expect(studio).toContain('const manualFailoverOpen = manualTarget !== undefined && retirementPhases[manualTarget.key] === undefined;');
    for (const modal of ['showSetupModal', 'addingRole', 'manageProject', 'manualFailoverOpen', 'retireDialogOpen', 'fallbackRetirement', 'shortcutHelpOpen']) {
      expect(studio).toContain(modal);
    }
  });

  it('suspended 기본값(false)일 때는 기존과 같이 네이티브 도킹 분기가 유지된다', () => {
    const html = renderToStaticMarkup(createElement(PreviewPane, {
      entries: [], newPreviewPaths: new Set<string>(), selected: fileSource('media/demo.mp4', 100, null)!,
      ipc: { invoke: async () => ({ ok: true }) } as never, theme: 'nocturne', onSelect: noop, onClose: noop,
    }));
    expect(html).toContain('data-native-host="video"');
    expect(html).not.toContain('모달이 열려 있는 동안 미리보기를 잠시 멈췄습니다.');
  });
});
