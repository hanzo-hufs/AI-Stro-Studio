/**
 * v1.6.0 프리뷰어 — `.glb` / `.gltf` 2.0 → WebGL1 삼각형 메시(법선 포함) 0-의존성 파서.
 * - 기존 `logic/model3d.ts`의 `MeshData`(positions/triangleCount/bounds/truncated)와 호환되는 상위 집합을 돌려준다.
 * - 모든 버퍼 접근은 경계 검사(bufferView·accessor·index). 손상 입력은 예외 대신 `{ ok:false }`.
 * - 외부 `.bin` 파일만 참조하는 `.gltf`는 기하를 읽지 않고 안내 메시지와 메타를 돌려준다.
 */
import { MODEL_PARSE_MAX_BYTES, type GlbMeta, type MeshData, type Vec3 } from '../logic/model3d';

export const GLB_MAX_TRIANGLES = 500_000;
const MAX_NODE_VISITS = 20_000;
const MAX_NODE_DEPTH = 64;

export interface GlbMeshData extends MeshData {
  /** 삼각형 정점별 법선(positions와 같은 길이, 단위 벡터) */
  readonly normals: Float32Array;
  readonly vertexCount: number;
}

export type GlbFailReason = 'invalid' | 'unsupported' | 'external-buffer' | 'empty' | 'too-large';

export type GlbParseResult =
  | { readonly ok: true; readonly mesh: GlbMeshData; readonly meta: GlbMeta; readonly message: string }
  | { readonly ok: false; readonly reason: GlbFailReason; readonly error: string; readonly meta: GlbMeta | null };

class GlbError extends Error {
  constructor(readonly reason: GlbFailReason, message: string) {
    super(message);
  }
}

type Json = Record<string, unknown>;
const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const int = (v: unknown): number | undefined => {
  const n = num(v);
  return n !== undefined && Number.isInteger(n) && n >= 0 ? n : undefined;
};
/** 선택 필드: 없으면 기본값, 있는데 음수·소수·비수치면 손상으로 보고 거부한다(조용히 0으로 보정 금지). */
function optInt(v: unknown, fallback: number, what: string): number {
  if (v === undefined) return fallback;
  const n = int(v);
  if (n === undefined) throw new GlbError('invalid', `${what} 값이 올바르지 않습니다`);
  return n;
}

function decodeBase64(b64: string): Uint8Array {
  if (b64.length > MODEL_PARSE_MAX_BYTES * 1.4) throw new GlbError('too-large', '내장 버퍼가 미리보기 크기 상한을 넘습니다');
  const clean = b64.replace(/\s+/g, '');
  let bin: string;
  try {
    bin = atob(clean);
  } catch {
    throw new GlbError('invalid', '내장 base64 버퍼를 해독할 수 없습니다');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function metaOf(json: Json, version: number): GlbMeta {
  const asset = isObj(json['asset']) ? json['asset'] : {};
  return {
    version,
    generator: typeof asset['generator'] === 'string' ? asset['generator'] : null,
    meshes: arr(json['meshes']).length,
    nodes: arr(json['nodes']).length,
    materials: arr(json['materials']).length,
  };
}

interface Container {
  readonly json: Json;
  readonly bin: Uint8Array | null;
  readonly isGlb: boolean;
}

function parseContainer(bytes: Uint8Array, ext: string): Container {
  const looksGlb = bytes.byteLength >= 4 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) === GLB_MAGIC;
  if (looksGlb || ext === 'glb') {
    if (bytes.byteLength < 20) throw new GlbError('invalid', 'GLB 헤더가 너무 짧습니다');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== GLB_MAGIC) throw new GlbError('invalid', 'GLB 매직(glTF)이 맞지 않습니다');
    const version = view.getUint32(4, true);
    if (version !== 2) throw new GlbError('unsupported', `GLB 버전 ${version}은 지원하지 않습니다(2만 지원)`);
    const total = view.getUint32(8, true);
    if (total > bytes.byteLength) throw new GlbError('invalid', 'GLB 선언 길이가 실제 파일보다 큽니다');
    let off = 12;
    let json: Json | null = null;
    let bin: Uint8Array | null = null;
    while (off + 8 <= total) {
      const len = view.getUint32(off, true);
      const type = view.getUint32(off + 4, true);
      const start = off + 8;
      if (len > total - start) throw new GlbError('invalid', 'GLB 청크 길이가 파일 범위를 벗어났습니다');
      if (type === CHUNK_JSON && json === null) {
        try {
          const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + len)));
          if (!isObj(parsed)) throw new Error('root');
          json = parsed;
        } catch {
          throw new GlbError('invalid', 'GLB JSON 청크를 해석할 수 없습니다');
        }
      } else if (type === CHUNK_BIN && bin === null) {
        bin = bytes.subarray(start, start + len);
      }
      off = start + len;
    }
    if (!json) throw new GlbError('invalid', 'GLB에 JSON 청크가 없습니다');
    return { json, bin, isGlb: true };
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isObj(parsed)) throw new Error('root');
    return { json: parsed, bin: null, isGlb: false };
  } catch {
    throw new GlbError('invalid', 'glTF JSON을 해석할 수 없습니다');
  }
}

const COMPONENT_BYTES: Readonly<Record<number, number>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPONENTS: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

class Doc {
  private readonly bufferCache = new Map<number, Uint8Array | 'external'>();
  constructor(readonly json: Json, private readonly bin: Uint8Array | null, private readonly isGlb: boolean) {}

  private buffer(index: number): Uint8Array {
    const cached = this.bufferCache.get(index);
    if (cached === 'external') throw new GlbError('external-buffer', '');
    if (cached) return cached;
    const b = arr(this.json['buffers'])[index];
    if (!isObj(b)) throw new GlbError('invalid', `buffers[${index}]가 없습니다`);
    const declared = int(b['byteLength']);
    if (declared === undefined) throw new GlbError('invalid', `buffers[${index}].byteLength가 올바르지 않습니다`);
    const uri = b['uri'];
    let data: Uint8Array;
    if (typeof uri === 'string') {
      const m = /^data:[^;,]*(?:;[^;,]*)*;base64,/i.exec(uri);
      if (!m) {
        this.bufferCache.set(index, 'external');
        throw new GlbError('external-buffer', '');
      }
      data = decodeBase64(uri.slice(m[0].length));
    } else if (this.isGlb && index === 0 && this.bin) {
      data = this.bin;
    } else {
      throw new GlbError('invalid', `buffers[${index}]에 데이터가 없습니다`);
    }
    if (data.byteLength < declared) throw new GlbError('invalid', `buffers[${index}] 실제 길이가 선언(${declared})보다 짧습니다`);
    this.bufferCache.set(index, data);
    return data;
  }

  /** accessor 값을 number[]로 읽는다(경계 검사 포함). 반환은 count × components 평탄 배열. */
  readAccessor(index: number, allowed: readonly number[], allowedTypes: readonly string[]): { values: number[]; count: number; comps: number } {
    const acc = arr(this.json['accessors'])[index];
    if (!isObj(acc)) throw new GlbError('invalid', `accessors[${index}]가 없습니다`);
    if (acc['sparse'] !== undefined) throw new GlbError('unsupported', 'sparse accessor는 지원하지 않습니다');
    const ct = int(acc['componentType']);
    const count = int(acc['count']);
    const type = typeof acc['type'] === 'string' ? acc['type'] : '';
    const comps = TYPE_COMPONENTS[type];
    const csize = ct === undefined ? undefined : COMPONENT_BYTES[ct];
    if (ct === undefined || count === undefined || comps === undefined || csize === undefined) throw new GlbError('invalid', `accessors[${index}] 정의가 올바르지 않습니다`);
    if (!allowed.includes(ct) || !allowedTypes.includes(type)) throw new GlbError('unsupported', `accessors[${index}] 형식(${type}/${ct})은 지원하지 않습니다`);
    if (acc['normalized'] === true && ct !== 5126) throw new GlbError('unsupported', '정규화(normalized) 정수 accessor는 지원하지 않습니다');
    const bvIndex = int(acc['bufferView']);
    if (bvIndex === undefined) throw new GlbError('unsupported', `accessors[${index}]에 bufferView가 없습니다`);
    const bv = arr(this.json['bufferViews'])[bvIndex];
    if (!isObj(bv)) throw new GlbError('invalid', `bufferViews[${bvIndex}]가 없습니다`);
    const bufIndex = int(bv['buffer']);
    const bvLen = int(bv['byteLength']);
    if (bufIndex === undefined || bvLen === undefined) throw new GlbError('invalid', `bufferViews[${bvIndex}] 정의가 올바르지 않습니다`);
    const bvOff = optInt(bv['byteOffset'], 0, `bufferViews[${bvIndex}].byteOffset`);
    const buf = this.buffer(bufIndex);
    if (bvOff + bvLen > buf.byteLength) throw new GlbError('invalid', `bufferViews[${bvIndex}]가 버퍼 범위를 벗어났습니다`);
    const elemSize = csize * comps;
    const stride = optInt(bv['byteStride'], elemSize, `bufferViews[${bvIndex}].byteStride`);
    if (stride < elemSize || stride > 252) throw new GlbError('invalid', `bufferViews[${bvIndex}].byteStride가 올바르지 않습니다`);
    const accOff = optInt(acc['byteOffset'], 0, `accessors[${index}].byteOffset`);
    const need = count === 0 ? 0 : accOff + (count - 1) * stride + elemSize;
    if (need > bvLen) throw new GlbError('invalid', `accessors[${index}]가 bufferView 범위를 벗어났습니다`);
    const view = new DataView(buf.buffer, buf.byteOffset + bvOff, bvLen);
    const values = new Array<number>(count * comps);
    for (let i = 0; i < count; i += 1) {
      const base = accOff + i * stride;
      for (let c = 0; c < comps; c += 1) {
        const o = base + c * csize;
        let v: number;
        switch (ct) {
          case 5120: v = view.getInt8(o); break;
          case 5121: v = view.getUint8(o); break;
          case 5122: v = view.getInt16(o, true); break;
          case 5123: v = view.getUint16(o, true); break;
          case 5125: v = view.getUint32(o, true); break;
          default: v = view.getFloat32(o, true);
        }
        if (!Number.isFinite(v)) throw new GlbError('invalid', `accessors[${index}]에 유한하지 않은 값이 있습니다`);
        values[i * comps + c] = v;
      }
    }
    return { values, count, comps };
  }
}

type Mat4 = readonly number[]; // 열 우선 16

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: Mat4, b: Mat4): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) {
    let s = 0;
    for (let k = 0; k < 4; k += 1) s += a[k * 4 + r]! * b[c * 4 + k]!;
    out[c * 4 + r] = s;
  }
  return out;
}

function nodeMatrix(node: Json): Mat4 {
  const m = arr(node['matrix']);
  if (m.length === 16 && m.every((v) => typeof v === 'number' && Number.isFinite(v))) return m as number[];
  const t = arr(node['translation']).map(Number);
  const r = arr(node['rotation']).map(Number);
  const s = arr(node['scale']).map(Number);
  const [tx, ty, tz] = t.length === 3 && t.every(Number.isFinite) ? t : [0, 0, 0];
  let [qx, qy, qz, qw] = r.length === 4 && r.every(Number.isFinite) ? r : [0, 0, 0, 1];
  const [sx, sy, sz] = s.length === 3 && s.every(Number.isFinite) ? s : [1, 1, 1];
  const ql = Math.hypot(qx!, qy!, qz!, qw!) || 1;
  qx = qx! / ql; qy = qy! / ql; qz = qz! / ql; qw = qw! / ql;
  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx!, 2 * (qx * qy + qz * qw) * sx!, 2 * (qx * qz - qy * qw) * sx!, 0,
    2 * (qx * qy - qz * qw) * sy!, (1 - 2 * (qx * qx + qz * qz)) * sy!, 2 * (qy * qz + qx * qw) * sy!, 0,
    2 * (qx * qz + qy * qw) * sz!, 2 * (qy * qz - qx * qw) * sz!, (1 - 2 * (qx * qx + qy * qy)) * sz!, 0,
    tx!, ty!, tz!, 1,
  ];
}

interface Instance {
  readonly mesh: number;
  readonly matrix: Mat4;
}

function collectInstances(json: Json): Instance[] {
  const nodes = arr(json['nodes']);
  const meshes = arr(json['meshes']);
  const out: Instance[] = [];
  const scenes = arr(json['scenes']);
  const sceneIdx = int(json['scene']) ?? 0;
  const scene = scenes[sceneIdx];
  const roots = isObj(scene) ? arr(scene['nodes']).map(int).filter((n): n is number => n !== undefined) : [];
  if (roots.length === 0) {
    // 씬이 없으면 노드 변환 없이 모든 메시를 그대로 사용
    meshes.forEach((_m, i) => out.push({ mesh: i, matrix: IDENTITY }));
    return out;
  }
  let visits = 0;
  const walk = (idx: number, parent: Mat4, depth: number): void => {
    if (depth > MAX_NODE_DEPTH || visits >= MAX_NODE_VISITS) return;
    visits += 1;
    const node = nodes[idx];
    if (!isObj(node)) return;
    const world = mul(parent, nodeMatrix(node));
    const mi = int(node['mesh']);
    if (mi !== undefined && mi < meshes.length) out.push({ mesh: mi, matrix: world });
    for (const c of arr(node['children'])) {
      const ci = int(c);
      if (ci !== undefined) walk(ci, world, depth + 1);
    }
  };
  for (const r of roots) walk(r, IDENTITY, 0);
  return out;
}

interface PrimitiveData {
  readonly pos: number[];
  readonly nor: number[] | null;
  readonly idx: number[] | null;
  readonly vertexCount: number;
}

function readPrimitive(doc: Doc, prim: Json): PrimitiveData | null {
  const mode = int(prim['mode']) ?? 4;
  if (mode !== 4) return null; // TRIANGLES만
  const attrs = prim['attributes'];
  if (!isObj(attrs)) return null;
  const posIdx = int(attrs['POSITION']);
  if (posIdx === undefined) return null;
  const p = doc.readAccessor(posIdx, [5126], ['VEC3']);
  let nor: number[] | null = null;
  const norIdx = int(attrs['NORMAL']);
  if (norIdx !== undefined) {
    const n = doc.readAccessor(norIdx, [5126], ['VEC3']);
    if (n.count === p.count) nor = n.values;
  }
  let idx: number[] | null = null;
  const iIdx = int(prim['indices']);
  if (iIdx !== undefined) {
    const ia = doc.readAccessor(iIdx, [5121, 5123, 5125], ['SCALAR']);
    for (const v of ia.values) if (v >= p.count) throw new GlbError('invalid', `인덱스(${v})가 정점 수(${p.count})를 넘습니다`);
    idx = ia.values;
  }
  return { pos: p.values, nor, idx, vertexCount: p.count };
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return l > 1e-12 ? [x / l, y / l, z / l] : [0, 0, 0];
}

export function parseGlbOrGltf(bytes: Uint8Array, ext: string): GlbParseResult {
  const e = ext.trim().toLowerCase().replace(/^\./, '');
  let meta: GlbMeta | null = null;
  try {
    if (bytes.byteLength > MODEL_PARSE_MAX_BYTES) throw new GlbError('too-large', `파일이 미리보기 크기 상한(${Math.round(MODEL_PARSE_MAX_BYTES / 1024 / 1024)}MB)을 넘습니다`);
    const container = parseContainer(bytes, e);
    const assetVersion = isObj(container.json['asset']) ? String(container.json['asset']['version'] ?? '') : '';
    if (!assetVersion.startsWith('2')) throw new GlbError('unsupported', `glTF 버전 ${assetVersion || '미상'}은 지원하지 않습니다(2.x만 지원)`);
    meta = metaOf(container.json, 2);
    const doc = new Doc(container.json, container.bin, container.isGlb);
    const meshes = arr(container.json['meshes']);
    const instances = collectInstances(container.json);

    const posOut: number[] = [];
    const norOut: number[] = [];
    let triangles = 0;
    let truncated = false;
    let skipped = 0;
    let external = false;

    outer:
    for (const inst of instances) {
      const mesh = meshes[inst.mesh];
      if (!isObj(mesh)) continue;
      const m = inst.matrix;
      // 법선 행렬 = 상단 3×3의 여인수 행렬(역전치에 비례) — 비균등 스케일에도 올바른 방향
      const c00 = m[5]! * m[10]! - m[6]! * m[9]!;
      const c01 = m[6]! * m[8]! - m[4]! * m[10]!;
      const c02 = m[4]! * m[9]! - m[5]! * m[8]!;
      const c10 = m[9]! * m[2]! - m[10]! * m[1]!;
      const c11 = m[10]! * m[0]! - m[8]! * m[2]!;
      const c12 = m[8]! * m[1]! - m[9]! * m[0]!;
      const c20 = m[1]! * m[6]! - m[2]! * m[5]!;
      const c21 = m[2]! * m[4]! - m[0]! * m[6]!;
      const c22 = m[0]! * m[5]! - m[1]! * m[4]!;
      for (const prim of arr(mesh['primitives'])) {
        if (!isObj(prim)) continue;
        let data: PrimitiveData | null;
        try {
          data = readPrimitive(doc, prim);
        } catch (err) {
          if (err instanceof GlbError && err.reason === 'external-buffer') {
            external = true;
            continue;
          }
          if (err instanceof GlbError && err.reason === 'unsupported') {
            skipped += 1;
            continue;
          }
          throw err;
        }
        if (!data) {
          skipped += 1;
          continue;
        }
        const triCount = Math.floor((data.idx ? data.idx.length : data.vertexCount) / 3);
        for (let t = 0; t < triCount; t += 1) {
          if (triangles >= GLB_MAX_TRIANGLES) {
            truncated = true;
            break outer;
          }
          const vi = [0, 1, 2].map((k) => (data.idx ? data.idx[t * 3 + k]! : t * 3 + k));
          const pts = vi.map((v) => {
            const x = data.pos[v * 3]!;
            const y = data.pos[v * 3 + 1]!;
            const z = data.pos[v * 3 + 2]!;
            return [
              m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
              m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
              m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
            ] as const;
          });
          const [a, b, c] = pts as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
          const flat = normalize3(
            (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
            (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
            (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
          );
          for (let k = 0; k < 3; k += 1) {
            const pt = pts[k]!;
            posOut.push(pt[0], pt[1], pt[2]);
            let n: [number, number, number] = flat;
            if (data.nor) {
              const v = vi[k]!;
              const nx = data.nor[v * 3]!;
              const ny = data.nor[v * 3 + 1]!;
              const nz = data.nor[v * 3 + 2]!;
              const tn = normalize3(c00 * nx + c10 * ny + c20 * nz, c01 * nx + c11 * ny + c21 * nz, c02 * nx + c12 * ny + c22 * nz);
              if (tn[0] !== 0 || tn[1] !== 0 || tn[2] !== 0) n = tn;
            }
            norOut.push(n[0], n[1], n[2]);
          }
          triangles += 1;
        }
      }
    }

    if (triangles === 0) {
      if (external) throw new GlbError('external-buffer', '');
      throw new GlbError('empty', skipped > 0 ? '지원하는 삼각형 기하(TRIANGLES·FLOAT POSITION)가 없습니다' : '렌더링할 삼각형이 없습니다');
    }

    const positions = new Float32Array(posOut);
    const normals = new Float32Array(norOut);
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3) {
      for (let a = 0; a < 3; a += 1) {
        const v = positions[i + a]!;
        if (v < min[a]!) min[a] = v;
        if (v > max[a]!) max[a] = v;
      }
    }
    const mesh: GlbMeshData = { positions, normals, triangleCount: triangles, vertexCount: triangles * 3, bounds: { min, max }, truncated };
    const note = [skipped > 0 ? `미지원 프리미티브 ${skipped}개 생략` : '', truncated ? `삼각형 상한(${GLB_MAX_TRIANGLES.toLocaleString('ko-KR')}) 초과로 일부만 표시` : '', external ? '외부 .bin 참조 일부 생략' : ''].filter(Boolean);
    const message = `glTF 2.0 · 메시 ${meta.meshes} · 노드 ${meta.nodes} · 삼각형 ${triangles.toLocaleString('ko-KR')}개${note.length ? ` · ${note.join(' · ')}` : ''}`;
    return { ok: true, mesh, meta, message };
  } catch (err) {
    if (err instanceof GlbError) {
      if (err.reason === 'external-buffer') {
        return {
          ok: false,
          reason: 'external-buffer',
          error: '이 .gltf는 외부 .bin 파일을 참조하므로 단일 파일 미리보기로는 기하를 읽을 수 없습니다. .glb로 내보내거나 버퍼를 내장(base64)해 주세요.',
          meta,
        };
      }
      return { ok: false, reason: err.reason, error: err.message, meta };
    }
    return { ok: false, reason: 'invalid', error: '모델 파일을 해석하는 중 알 수 없는 오류가 발생했습니다', meta };
  }
}
