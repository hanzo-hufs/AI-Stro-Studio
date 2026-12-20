/**
 * 3D 산출물 경량 디코더(새 의존성 없음, DOM 무관).
 * - STL(ASCII/바이너리) · OBJ: 삼각형 위치 배열 + 경계 상자 → WebGL 와이어/면 프리뷰
 * - GLB/GLTF 2.0: `renderer/preview/glb-parser.ts`(TASK-279)로 삼각형 메시·법선을 읽는다(순환 import이나 서로 호출 시점에만 값을 쓴다).
 */
import { parseGlbOrGltf } from '../preview/glb-parser';

export type Model3dFormat = 'stl' | 'obj' | 'glb' | 'gltf';

export type Vec3 = [number, number, number];

export interface MeshData {
  /** 삼각형 정점 좌표(x,y,z 반복). 길이 = triangleCount * 9 */
  readonly positions: Float32Array;
  readonly triangleCount: number;
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
  /** 미리보기 상한을 넘겨 잘랐으면 true */
  readonly truncated: boolean;
}

export interface GlbMeta {
  readonly version: number;
  readonly generator: string | null;
  readonly meshes: number;
  readonly nodes: number;
  readonly materials: number;
}

export interface DecodedModel {
  readonly format: Model3dFormat;
  /** GLB/GLTF 파서가 만든 메시는 정점 법선(`normals`)을 함께 가진다. */
  readonly mesh: (MeshData & { readonly normals?: Float32Array }) | null;
  /** 사람이 읽는 메타 요약(한국어) */
  readonly meta: string;
  /** 파싱 실패 시 사용자 안내(Draco·외부 URI 등). 없으면 정상 또는 크기 상한 안내. */
  readonly failure?: string;
}

/** 미리보기 삼각형 상한(대용량 모델에서 렌더러 멈춤 방지). */
export const MAX_PREVIEW_TRIANGLES = 2_000_000;
/** 렌더러에서 기하를 파싱할 최대 입력 크기. 넘으면 메타 안내만 표시한다(악성 산출물로 인한 OOM·장시간 멈춤 방지). */
export const MODEL_PARSE_MAX_BYTES = 48 * 1024 * 1024;
/** OBJ 정점 수 상한(삼각형 상한과 같은 규모). */
const MAX_OBJ_VERTICES = MAX_PREVIEW_TRIANGLES * 3;

export function model3dFormat(path: string): Model3dFormat | null {
  const m = /\.(glb|gltf|obj|stl)$/i.exec(path);
  return m ? ((m[1] ?? '').toLowerCase() as Model3dFormat) : null;
}

function emptyBounds(): { min: Vec3; max: Vec3 } {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

function finalize(values: number[] | Float32Array, triangleCount: number, truncated: boolean): MeshData {
  const positions = values instanceof Float32Array ? values : new Float32Array(values);
  const b = emptyBounds();
  for (let i = 0; i < triangleCount * 9; i += 3) {
    for (let a = 0; a < 3; a += 1) {
      const v = positions[i + a] ?? 0;
      if (v < b.min[a]!) b.min[a] = v;
      if (v > b.max[a]!) b.max[a] = v;
    }
  }
  if (triangleCount === 0) return { positions, triangleCount, bounds: { min: [0, 0, 0], max: [0, 0, 0] }, truncated };
  return { positions, triangleCount, bounds: b, truncated };
}

export function parseStl(bytes: Uint8Array): MeshData {
  if (bytes.byteLength >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(80, true);
    if (84 + count * 50 === bytes.byteLength) {
      const n = Math.min(count, MAX_PREVIEW_TRIANGLES);
      const out = new Float32Array(n * 9);
      for (let t = 0; t < n; t += 1) {
        const base = 84 + t * 50 + 12;
        for (let k = 0; k < 9; k += 1) out[t * 9 + k] = view.getFloat32(base + k * 4, true);
      }
      return finalize(out, n, count > n);
    }
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const values: number[] = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (values.length / 9 >= MAX_PREVIEW_TRIANGLES) break;
    values.push(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  const triangleCount = Math.floor(values.length / 9);
  if (values.some((v) => !Number.isFinite(v))) return finalize([], 0, false);
  return finalize(values.slice(0, triangleCount * 9), triangleCount, re.lastIndex !== 0 && values.length / 9 >= MAX_PREVIEW_TRIANGLES);
}

export function parseObj(text: string): MeshData {
  const verts: Vec3[] = [];
  const values: number[] = [];
  let truncated = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      if (verts.length >= MAX_OBJ_VERTICES) {
        truncated = true;
        continue;
      }
      const [, x, y, z] = line.split(/\s+/);
      verts.push([Number(x), Number(y), Number(z)]);
    } else if (line.startsWith('f ')) {
      const idx = line
        .split(/\s+/)
        .slice(1)
        .map((tok) => Number.parseInt(tok.split('/')[0] ?? '', 10))
        .map((n) => (n < 0 ? verts.length + n : n - 1));
      const resolved = idx.map((n) => verts[n]);
      if (resolved.length < 3 || resolved.some((v) => v === undefined || v.some((c) => !Number.isFinite(c)))) continue;
      for (let k = 1; k + 1 < resolved.length; k += 1) {
        if (values.length / 9 >= MAX_PREVIEW_TRIANGLES) {
          truncated = true;
          break;
        }
        values.push(...resolved[0]!, ...resolved[k]!, ...resolved[k + 1]!);
      }
      if (truncated) break;
    }
  }
  return finalize(values, values.length / 9, truncated);
}

const GLB_MAGIC = 0x46546c67; // 'glTF'
const JSON_CHUNK = 0x4e4f534a; // 'JSON'

function countArray(json: Record<string, unknown>, key: string): number {
  const v = json[key];
  return Array.isArray(v) ? v.length : 0;
}

function metaFromJson(json: unknown, version: number): GlbMeta | null {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const obj = json as Record<string, unknown>;
  const asset = obj['asset'];
  const generator = typeof asset === 'object' && asset !== null && typeof (asset as Record<string, unknown>)['generator'] === 'string'
    ? ((asset as Record<string, unknown>)['generator'] as string)
    : null;
  return { version, generator, meshes: countArray(obj, 'meshes'), nodes: countArray(obj, 'nodes'), materials: countArray(obj, 'materials') };
}

export function parseGlbMeta(bytes: Uint8Array): GlbMeta | null {
  if (bytes.byteLength < 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) return null;
  const version = view.getUint32(4, true);
  const chunkLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== JSON_CHUNK || 20 + chunkLength > bytes.byteLength) return null;
  try {
    return metaFromJson(JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + chunkLength))), version);
  } catch {
    return null;
  }
}

function describeMeta(meta: GlbMeta | null): string {
  if (!meta) return '메타 정보를 읽지 못했습니다';
  const gen = meta.generator ? ` · 생성기 ${meta.generator}` : '';
  return `glTF ${meta.version} · 메시 ${meta.meshes} · 노드 ${meta.nodes} · 재질 ${meta.materials}${gen}`;
}

export function decodeModel(format: Model3dFormat, bytes: Uint8Array): DecodedModel {
  if (bytes.byteLength > MODEL_PARSE_MAX_BYTES) {
    const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
    return { format, mesh: null, meta: `${format.toUpperCase()} · ${mb(bytes.byteLength)}MB — 미리보기 크기 상한(${mb(MODEL_PARSE_MAX_BYTES)}MB) 초과로 기하를 읽지 않았습니다. "외부에서 열기"를 사용하세요.` };
  }
  switch (format) {
    case 'stl':
    case 'obj': {
      const mesh = format === 'stl' ? parseStl(bytes) : parseObj(new TextDecoder().decode(bytes));
      const size = mesh.bounds.max.map((v, i) => (v - mesh.bounds.min[i]!).toFixed(2)).join(' × ');
      return { format, mesh, meta: `${format.toUpperCase()} · 삼각형 ${mesh.triangleCount.toLocaleString('ko-KR')}개 · 크기 ${size}${mesh.truncated ? ' · 상한 초과로 일부만 표시' : ''}` };
    }
    case 'glb':
    case 'gltf': {
      // v1.6.0(TASK-286 · C-06 1.2.0): TASK-279 `parseGlbOrGltf`로 실제 삼각형 메시(법선 포함)를 읽는다. 실패해도 예외 없이 안내만 돌려준다.
      const result = parseGlbOrGltf(bytes, format);
      if (result.ok) {
        const { mesh } = result;
        return {
          format,
          mesh,
          meta: `${describeMeta(result.meta)} · 삼각형 ${mesh.triangleCount.toLocaleString('ko-KR')}개${mesh.truncated ? ' · 상한 초과로 일부만 표시' : ''}`,
        };
      }
      return { format, mesh: null, meta: describeMeta(result.meta), failure: `${result.error} — "외부에서 열기"로 기본 앱에서 확인하세요.` };
    }
  }
}

// --- 렌더링 보조(순수 수학) ---

export type Rgb01 = [number, number, number];

/** getComputedStyle로 읽은 CSS 변수 값(#RGB/#RRGGBB/#RRGGBBAA/rgb(a))을 0~1 RGB로. */
export function cssColorToRgb01(value: string): Rgb01 | null {
  const v = value.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v);
  if (hex) {
    let h = hex[1] ?? '';
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255) as Rgb01;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(v);
  if (rgb) return [rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, Number(n)) / 255) as Rgb01;
  return null;
}

export interface OrbitState {
  readonly yaw: number;
  readonly pitch: number;
  /** 1 = 경계 구가 화면에 꽉 차는 거리. 클수록 멀어짐. */
  readonly zoom: number;
}

const PITCH_LIMIT = (89 * Math.PI) / 180;

export function clampPitch(pitch: number): number {
  return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch));
}

type Mat4 = Float32Array;

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      let s = 0;
      for (let k = 0; k < 4; k += 1) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function perspective(fovy: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

function lookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const norm = (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = norm(sub(eye, target));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}

/** 경계 상자 중심을 원점으로 옮긴 모델을 궤도 카메라로 본 MVP 행렬(열 우선). */
export function orbitViewProjection(bounds: MeshData['bounds'], orbit: OrbitState, aspect: number): Float32Array {
  const center: Vec3 = [0, 1, 2].map((i) => (bounds.min[i]! + bounds.max[i]!) / 2) as Vec3;
  const radius = Math.max(1e-6, Math.hypot(...([0, 1, 2].map((i) => bounds.max[i]! - bounds.min[i]!) as Vec3)) / 2);
  const fovy = Math.PI / 4;
  const safeAspect = aspect > 0 ? aspect : 1;
  // 세로로 긴 칸에서는 가로 시야각이 더 좁으므로 두 반각 중 작은 쪽으로 경계 구가 들어오게 거리를 잡는다.
  const halfFov = Math.min(fovy / 2, Math.atan(Math.tan(fovy / 2) * safeAspect));
  const dist = (radius / Math.sin(halfFov)) * Math.max(0.2, orbit.zoom);
  const pitch = clampPitch(orbit.pitch);
  const eye: Vec3 = [dist * Math.cos(pitch) * Math.sin(orbit.yaw), dist * Math.sin(pitch), dist * Math.cos(pitch) * Math.cos(orbit.yaw)];
  const model = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -center[0], -center[1], -center[2], 1]);
  const view = lookAt(eye, [0, 0, 0], [0, 1, 0]);
  const proj = perspective(fovy, safeAspect,Math.max(dist / 1000, 1e-4), dist + radius * 4);
  return multiply(proj, multiply(view, model));
}

const MIME_FORMAT: Readonly<Record<string, Model3dFormat>> = {
  'model/stl': 'stl',
  'application/sla': 'stl',
  'model/obj': 'obj',
  'model/gltf-binary': 'glb',
  'model/gltf+json': 'gltf',
};

/** C-06 mount는 경로 없이 바이트·MIME만 받으므로 MIME → 바이트 서명 순으로 형식을 판별한다. */
export function sniffModelFormat(bytes: Uint8Array, mime: string): Model3dFormat | null {
  const byMime = MIME_FORMAT[mime.trim().toLowerCase()];
  if (byMime) return byMime;
  if (bytes.byteLength >= 4) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) === GLB_MAGIC) return 'glb';
    if (bytes.byteLength >= 84 && 84 + view.getUint32(80, true) * 50 === bytes.byteLength) return 'stl';
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).trimStart();
  if (head.startsWith('{')) return 'gltf';
  if (/^solid\b/i.test(head) && /facet|endsolid/i.test(head)) return 'stl';
  if (/^(v|vn|vt|f|o|g)\s/m.test(head)) return 'obj';
  return null;
}
