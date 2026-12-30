/**
 * TASK-167(DEC-249): 100% 오프라인 순수 TypeScript QR 코드 SVG 생성기.
 * - ISO/IEC 18004 QR Code, Byte Mode, Error Correction Level M, Version 1~20 자동 선택.
 * - 외부 npm 패키지·네트워크 호출 0건. DOM 비의존(테스트·SSR 가능).
 * - UTF-8 바이트 인코딩 · 모드 지시자 0100 · 길이 필드(v1~9 8비트, v10~20 16비트) · 종단 0000 · 패딩 0xEC/0x11 ·
 *   멀티 블록 인터리빙 · GF(256)(primitive 0x11d) Reed-Solomon · 파인더/구분선/타이밍/정렬 패턴 · 다크 모듈 ·
 *   포맷 정보(BCH ^ 0x5412) · 버전 정보(v7~20) · 지그재그 배치 · 8종 마스크 페널티 최소 선택.
 */

export interface QrSvgModel {
  /** QR 버전(1~20). */
  readonly version: number;
  /** Quiet Zone을 제외한 모듈 수(17 + 4 * version). */
  readonly modules: number;
  /** Quiet Zone 4모듈을 포함한 SVG viewBox 문자열. */
  readonly viewBox: string;
  /** 어두운 모듈을 그리는 SVG path d 문자열(Quiet Zone 좌표계 포함). */
  readonly path: string;
  /** 모듈 행렬(matrix[y][x], true = 어두운 모듈, Quiet Zone 제외). */
  readonly matrix: readonly (readonly boolean[])[];
}

export const QR_QUIET_ZONE = 4;
export const QR_MIN_VERSION = 1;
export const QR_MAX_VERSION = 20;

interface EcBlockSpec {
  /** 블록당 데이터 코드워드 수 그룹1. */
  readonly group1Blocks: number;
  readonly group1Data: number;
  readonly group2Blocks: number;
  readonly group2Data: number;
  /** 블록당 에러 정정 코드워드 수. */
  readonly ecCodewords: number;
}

/** Error Correction Level M — Version 1~20 블록 표(ISO/IEC 18004 Table 9). */
const EC_M_TABLE: Readonly<Record<number, EcBlockSpec>> = {
  1: { group1Blocks: 1, group1Data: 16, group2Blocks: 0, group2Data: 0, ecCodewords: 10 },
  2: { group1Blocks: 1, group1Data: 28, group2Blocks: 0, group2Data: 0, ecCodewords: 16 },
  3: { group1Blocks: 1, group1Data: 44, group2Blocks: 0, group2Data: 0, ecCodewords: 26 },
  4: { group1Blocks: 2, group1Data: 32, group2Blocks: 0, group2Data: 0, ecCodewords: 18 },
  5: { group1Blocks: 2, group1Data: 43, group2Blocks: 0, group2Data: 0, ecCodewords: 24 },
  6: { group1Blocks: 4, group1Data: 27, group2Blocks: 0, group2Data: 0, ecCodewords: 16 },
  7: { group1Blocks: 4, group1Data: 31, group2Blocks: 0, group2Data: 0, ecCodewords: 18 },
  8: { group1Blocks: 2, group1Data: 38, group2Blocks: 2, group2Data: 39, ecCodewords: 22 },
  9: { group1Blocks: 3, group1Data: 36, group2Blocks: 2, group2Data: 37, ecCodewords: 22 },
  10: { group1Blocks: 4, group1Data: 43, group2Blocks: 1, group2Data: 44, ecCodewords: 26 },
  11: { group1Blocks: 1, group1Data: 50, group2Blocks: 4, group2Data: 51, ecCodewords: 30 },
  12: { group1Blocks: 6, group1Data: 36, group2Blocks: 2, group2Data: 37, ecCodewords: 22 },
  13: { group1Blocks: 8, group1Data: 37, group2Blocks: 1, group2Data: 38, ecCodewords: 22 },
  14: { group1Blocks: 4, group1Data: 40, group2Blocks: 5, group2Data: 41, ecCodewords: 24 },
  15: { group1Blocks: 5, group1Data: 41, group2Blocks: 5, group2Data: 42, ecCodewords: 24 },
  16: { group1Blocks: 7, group1Data: 45, group2Blocks: 3, group2Data: 46, ecCodewords: 28 },
  17: { group1Blocks: 10, group1Data: 46, group2Blocks: 1, group2Data: 47, ecCodewords: 28 },
  18: { group1Blocks: 9, group1Data: 43, group2Blocks: 4, group2Data: 44, ecCodewords: 26 },
  19: { group1Blocks: 3, group1Data: 44, group2Blocks: 11, group2Data: 45, ecCodewords: 26 },
  20: { group1Blocks: 3, group1Data: 41, group2Blocks: 13, group2Data: 42, ecCodewords: 26 },
};

/** 정렬 패턴 중심 좌표(Version 2~20). */
const ALIGNMENT_CENTERS: Readonly<Record<number, readonly number[]>> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70],
  16: [6, 26, 50, 74],
  17: [6, 30, 54, 78],
  18: [6, 30, 56, 82],
  19: [6, 30, 58, 86],
  20: [6, 34, 62, 90],
};

function totalDataCodewords(version: number): number {
  const spec = EC_M_TABLE[version];
  if (!spec) return 0;
  return spec.group1Blocks * spec.group1Data + spec.group2Blocks * spec.group2Data;
}

function totalCodewords(version: number): number {
  const spec = EC_M_TABLE[version];
  if (!spec) return 0;
  return totalDataCodewords(version) + (spec.group1Blocks + spec.group2Blocks) * spec.ecCodewords;
}

// --- GF(256)(primitive 0x11d) ---

const GF_EXP: number[] = new Array<number>(512).fill(0);
const GF_LOG: number[] = new Array<number>(256).fill(0);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255] ?? 0;
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

/** Reed-Solomon 생성 다항식(차수 degree) — 계수는 최고차항부터 1 제외. 반환 배열 길이 = degree. */
function rsGenerator(degree: number): number[] {
  let poly: number[] = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      const coef = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coef;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coef, GF_EXP[i] ?? 0);
    }
    poly = next;
  }
  // 상수항은 1, 나머지 degree개 계수를 돌려준다(최고차항 1 제외).
  return poly.slice(1);
}

/** 데이터 코드워드에 대한 Reed-Solomon 에러 정정 코드워드(degree개). */
function rsRemainder(data: readonly number[], degree: number): number[] {
  const gen = rsGenerator(degree);
  const remainder = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ (remainder[0] ?? 0);
    for (let i = 0; i < degree - 1; i += 1) {
      remainder[i] = (remainder[i + 1] ?? 0) ^ gfMul(gen[i] ?? 0, factor);
    }
    remainder[degree - 1] = gfMul(gen[degree - 1] ?? 0, factor);
  }
  return remainder;
}

// --- 비트 버퍼 ---

class BitBuffer {
  private readonly bits: number[] = [];
  append(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i -= 1) this.bits.push((value >>> i) & 1);
  }
  get length(): number {
    return this.bits.length;
  }
  toCodewords(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | (this.bits[i + j] ?? 0);
      out.push(byte);
    }
    return out;
  }
}

function utf8Bytes(text: string): number[] {
  const encoded = new TextEncoder().encode(text);
  return Array.from(encoded);
}

function chooseVersion(byteLength: number): number {
  for (let v = QR_MIN_VERSION; v <= QR_MAX_VERSION; v += 1) {
    const countBits = v <= 9 ? 8 : 16;
    const requiredBits = 4 + countBits + byteLength * 8;
    if (requiredBits <= totalDataCodewords(v) * 8) return v;
  }
  return -1;
}

/** 데이터 코드워드 구성: 모드 0100 · 길이 · 바이트 · 종단 0000 · 패딩 0xEC/0x11. */
function buildDataCodewords(bytes: readonly number[], version: number): number[] {
  const capacity = totalDataCodewords(version);
  const buffer = new BitBuffer();
  buffer.append(0b0100, 4);
  buffer.append(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) buffer.append(byte, 8);

  const capacityBits = capacity * 8;
  const terminator = Math.min(4, capacityBits - buffer.length);
  if (terminator > 0) buffer.append(0, terminator);
  while (buffer.length % 8 !== 0) buffer.append(0, 1);

  const codewords = buffer.toCodewords();
  let pad = 0;
  while (codewords.length < capacity) {
    codewords.push(pad % 2 === 0 ? 0xec : 0x11);
    pad += 1;
  }
  return codewords;
}

/** 블록 분할 · Reed-Solomon ECC · 인터리빙. */
function interleaveWithEcc(dataCodewords: readonly number[], version: number): number[] {
  const spec = EC_M_TABLE[version];
  if (!spec) throw new Error(`지원하지 않는 QR 버전입니다: ${version}`);
  const dataBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < spec.group1Blocks; i += 1) {
    dataBlocks.push(dataCodewords.slice(offset, offset + spec.group1Data));
    offset += spec.group1Data;
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    dataBlocks.push(dataCodewords.slice(offset, offset + spec.group2Data));
    offset += spec.group2Data;
  }
  const eccBlocks = dataBlocks.map((block) => rsRemainder(block, spec.ecCodewords));
  const result: number[] = [];
  const maxData = Math.max(...dataBlocks.map((block) => block.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i] ?? 0);
    }
  }
  for (let i = 0; i < spec.ecCodewords; i += 1) {
    for (const block of eccBlocks) result.push(block[i] ?? 0);
  }
  return result;
}

function getBit(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0;
}

/** 15비트 포맷 정보(ECC M = 00, BCH(15,5) ^ 0x5412). */
export function formatBitsForMask(mask: number): number {
  const data = (0 << 3) | (mask & 0b111); // Level M의 2비트 지시자는 00
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** 18비트 버전 정보(v7~20, BCH(18,6), 생성 다항식 0x1f25). */
export function versionBitsFor(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

interface MatrixState {
  readonly size: number;
  readonly dark: boolean[][];
  readonly isFunction: boolean[][];
}

function createMatrix(size: number): MatrixState {
  const dark: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  return { size, dark, isFunction };
}

function setFunction(state: MatrixState, x: number, y: number, value: boolean): void {
  if (x < 0 || y < 0 || x >= state.size || y >= state.size) return;
  const row = state.dark[y];
  const fn = state.isFunction[y];
  if (!row || !fn) return;
  row[x] = value;
  fn[x] = true;
}

function drawFinder(state: MatrixState, cx: number, cy: number): void {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= state.size || y >= state.size) continue;
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunction(state, x, y, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignment(state: MatrixState, cx: number, cy: number): void {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      setFunction(state, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
}

function drawFunctionPatterns(state: MatrixState, version: number): void {
  const { size } = state;
  // 타이밍 패턴
  for (let i = 0; i < size; i += 1) {
    setFunction(state, 6, i, i % 2 === 0);
    setFunction(state, i, 6, i % 2 === 0);
  }
  // 파인더 + 구분선(3곳)
  drawFinder(state, 3, 3);
  drawFinder(state, size - 4, 3);
  drawFinder(state, 3, size - 4);

  // 정렬 패턴(Version 2~20) — 파인더와 겹치는 위치 제외
  const centers = ALIGNMENT_CENTERS[version] ?? [];
  for (const cy of centers) {
    for (const cx of centers) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      drawAlignment(state, cx, cy);
    }
  }

  // 버전 정보(v7~20)
  if (version >= 7) {
    const bits = versionBitsFor(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = getBit(bits, i);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(state, a, b, bit);
      setFunction(state, b, a, bit);
    }
  }

  // 포맷 정보(임시 mask=0 — 마스크 확정 뒤 다시 그린다)
  drawFormatBits(state, 0);
  // 다크 모듈(4*version+9, 8) = (row 8, col size-8)
  setFunction(state, 8, size - 8, true);
}

function drawFormatBits(state: MatrixState, mask: number): void {
  const { size } = state;
  const bits = formatBitsForMask(mask);
  // 첫 번째 사본(좌상단 주변)
  for (let i = 0; i <= 5; i += 1) setFunction(state, 8, i, getBit(bits, i));
  setFunction(state, 8, 7, getBit(bits, 6));
  setFunction(state, 8, 8, getBit(bits, 7));
  setFunction(state, 7, 8, getBit(bits, 8));
  for (let i = 9; i < 15; i += 1) setFunction(state, 14 - i, 8, getBit(bits, i));
  // 두 번째 사본(우하단 분산)
  for (let i = 0; i < 8; i += 1) setFunction(state, size - 1 - i, 8, getBit(bits, i));
  for (let i = 8; i < 15; i += 1) setFunction(state, 8, size - 15 + i, getBit(bits, i));
  setFunction(state, 8, size - 8, true);
}

function placeData(state: MatrixState, codewords: readonly number[]): void {
  const { size } = state;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        const fnRow = state.isFunction[y];
        const row = state.dark[y];
        if (!fnRow || !row) continue;
        if (!fnRow[x] && bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3] ?? 0;
          row[x] = getBit(byte, 7 - (bitIndex & 7));
          bitIndex += 1;
        }
      }
    }
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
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

function applyMask(state: MatrixState, mask: number): void {
  const { size, dark, isFunction } = state;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (isFunction[y]?.[x]) continue;
      if (maskBit(mask, x, y)) {
        const row = dark[y];
        if (row) row[x] = !row[x];
      }
    }
  }
}

/** 마스크 페널티 점수(ISO/IEC 18004 §7.8.3 — 4개 규칙). */
export function penaltyScore(matrix: readonly (readonly boolean[])[]): number {
  const size = matrix.length;
  let penalty = 0;
  const finderPatterns = ['10111010000', '00001011101'];
  const rowStrings: string[] = [];
  const colStrings: string[] = [];
  for (let y = 0; y < size; y += 1) {
    let row = '';
    for (let x = 0; x < size; x += 1) row += matrix[y]?.[x] ? '1' : '0';
    rowStrings.push(row);
  }
  for (let x = 0; x < size; x += 1) {
    let col = '';
    for (let y = 0; y < size; y += 1) col += matrix[y]?.[x] ? '1' : '0';
    colStrings.push(col);
  }

  // 규칙 1: 같은 색 5개 이상 연속 → 3 + (길이 - 5)
  const runPenalty = (line: string) => {
    let score = 0;
    let run = 1;
    for (let i = 1; i <= line.length; i += 1) {
      if (i < line.length && line[i] === line[i - 1]) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    return score;
  };
  for (const line of rowStrings) penalty += runPenalty(line);
  for (const line of colStrings) penalty += runPenalty(line);

  // 규칙 2: 2×2 같은 색 블록 → +3
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const a = matrix[y]?.[x];
      if (a === undefined) continue;
      if (matrix[y]?.[x + 1] === a && matrix[y + 1]?.[x] === a && matrix[y + 1]?.[x + 1] === a) penalty += 3;
    }
  }

  // 규칙 3: 파인더 유사 패턴 → +40
  for (const line of [...rowStrings, ...colStrings]) {
    for (const pattern of finderPatterns) {
      let from = 0;
      for (;;) {
        const at = line.indexOf(pattern, from);
        if (at < 0) break;
        penalty += 40;
        from = at + 1;
      }
    }
  }

  // 규칙 4: 어두운 모듈 비율 50% 편차 → 10 * floor(|편차%| / 5)
  let darkCount = 0;
  for (const row of matrix) for (const cell of row) if (cell) darkCount += 1;
  const total = size * size;
  if (total > 0) {
    const percent = (darkCount * 100) / total;
    penalty += Math.floor(Math.abs(percent - 50) / 5) * 10;
  }
  return penalty;
}

function cloneMatrix(matrix: readonly (readonly boolean[])[]): boolean[][] {
  return matrix.map((row) => [...row]);
}

/**
 * 문자열을 QR SVG 모델로 인코딩한다(Byte Mode · ECC M · Version 1~20 자동).
 * 빈 문자열·Version 20 용량 초과는 예외를 던진다 — 안전하게 쓰려면 `buildQrSvgSafe`를 사용한다.
 */
export function encodeQrSvg(text: string): QrSvgModel {
  if (typeof text !== 'string' || text.length === 0) throw new Error('QR 코드로 인코딩할 문자열이 비어 있습니다.');
  const bytes = utf8Bytes(text);
  const version = chooseVersion(bytes.length);
  if (version < 0) throw new Error('QR 코드 Version 1~20 용량을 넘는 문자열입니다.');
  const size = 17 + 4 * version;

  // 1) 데이터 코드워드 + ECC 인터리빙
  const dataCodewords = buildDataCodewords(bytes, version);
  const finalCodewords = interleaveWithEcc(dataCodewords, version);
  if (finalCodewords.length !== totalCodewords(version)) {
    throw new Error(`QR 코드워드 수가 버전 표와 다릅니다(v${version}).`);
  }

  // 2) 기능 패턴 + 데이터 배치
  const base = createMatrix(size);
  drawFunctionPatterns(base, version);
  placeData(base, finalCodewords);

  // 3) 8종 마스크 중 페널티 최소 선택
  let bestScore = Number.POSITIVE_INFINITY;
  let bestMatrix: boolean[][] | null = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = createMatrix(size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        candidate.dark[y]![x] = base.dark[y]?.[x] ?? false;
        candidate.isFunction[y]![x] = base.isFunction[y]?.[x] ?? false;
      }
    }
    applyMask(candidate, mask);
    drawFormatBits(candidate, mask);
    const score = penaltyScore(candidate.dark);
    if (score < bestScore) {
      bestScore = score;
      bestMatrix = cloneMatrix(candidate.dark);
    }
  }
  const matrix = bestMatrix ?? cloneMatrix(base.dark);

  // 4) SVG path(Quiet Zone 4모듈 포함 좌표계)
  const qz = QR_QUIET_ZONE;
  const total = size + qz * 2;
  const pieces: string[] = [];
  for (let y = 0; y < size; y += 1) {
    const row = matrix[y];
    if (!row) continue;
    for (let x = 0; x < size; x += 1) {
      if (row[x]) pieces.push(`M${x + qz} ${y + qz}h1v1h-1z`);
    }
  }
  return {
    version,
    modules: size,
    viewBox: `0 0 ${total} ${total}`,
    path: pieces.join(''),
    matrix,
  };
}

/** 안전 래퍼: 빈 문자열·용량 초과·예외 시 null. */
export function buildQrSvgSafe(text: string): QrSvgModel | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  try {
    return encodeQrSvg(text);
  } catch {
    return null;
  }
}
