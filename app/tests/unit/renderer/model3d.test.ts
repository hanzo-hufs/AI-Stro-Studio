import { describe, expect, it } from 'vitest';
import { decodeModel, model3dFormat, parseGlbMeta, parseObj, parseStl } from '../../../src/renderer/logic/model3d';

const enc = new TextEncoder();

function binaryStl(triangles: readonly (readonly number[])[]): Uint8Array {
  const buf = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buf);
  const header = enc.encode('solid fake-binary-header');
  new Uint8Array(buf).set(header, 0);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((tri, i) => {
    const base = 84 + i * 50 + 12;
    tri.forEach((v, j) => view.setFloat32(base + j * 4, v, true));
  });
  return new Uint8Array(buf);
}

function glb(json: object): Uint8Array {
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += ' ';
  const jsonBytes = enc.encode(text);
  const buf = new ArrayBuffer(12 + 8 + jsonBytes.length);
  const view = new DataView(buf);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, buf.byteLength, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(buf).set(jsonBytes, 20);
  return new Uint8Array(buf);
}

describe('3D 경량 프리뷰 디코더(새 의존성 없음)', () => {
  it('확장자로 형식을 판별한다', () => {
    expect(model3dFormat('a/B.GLB')).toBe('glb');
    expect(model3dFormat('x.gltf')).toBe('gltf');
    expect(model3dFormat('x.obj')).toBe('obj');
    expect(model3dFormat('x.stl')).toBe('stl');
    expect(model3dFormat('x.fbx')).toBeNull();
  });

  it('ASCII STL 삼각형과 경계 상자를 읽는다', () => {
    const src = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 2 0 0\nvertex 0 3 1\nendloop\nendfacet\nendsolid t\n';
    const mesh = parseStl(enc.encode(src));
    expect(mesh.triangleCount).toBe(1);
    expect(mesh.bounds).toEqual({ min: [0, 0, 0], max: [2, 3, 1] });
    expect(Array.from(mesh.positions)).toEqual([0, 0, 0, 2, 0, 0, 0, 3, 1]);
  });

  it('"solid"로 시작해도 크기가 맞으면 바이너리 STL로 읽는다', () => {
    const mesh = parseStl(binaryStl([[0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 0, 0, 0, 5, 1, 1, 1]]));
    expect(mesh.triangleCount).toBe(2);
    expect(mesh.bounds.max).toEqual([1, 1, 5]);
  });

  it('OBJ 사각 면은 삼각형 2개, v/vt/vn·음수 인덱스를 지원한다', () => {
    const src = '# c\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nf 1/1/1 2/1/1 3/1/1 4/1/1\nf -4 -3 -2\n';
    const mesh = parseObj(src);
    expect(mesh.triangleCount).toBe(3);
    expect(mesh.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
  });

  it('잘못된 OBJ 인덱스는 건너뛰고 예외를 던지지 않는다', () => {
    expect(parseObj('v 0 0 0\nf 1 2 3\n').triangleCount).toBe(0);
  });

  it('GLB 헤더에서 메시·노드·재질 수와 생성기를 읽는다(본격 로더는 4C 확장점)', () => {
    const meta = parseGlbMeta(glb({ asset: { version: '2.0', generator: 'synthetic-test' }, meshes: [{}, {}], nodes: [{}], materials: [] }));
    expect(meta).toEqual({ version: 2, generator: 'synthetic-test', meshes: 2, nodes: 1, materials: 0 });
    expect(parseGlbMeta(enc.encode('not a glb file'))).toBeNull();
  });

  it('decodeModel: stl/obj는 메시, glb/gltf는 메타만 돌려준다', () => {
    expect(decodeModel('obj', enc.encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')).mesh?.triangleCount).toBe(1);
    const g = decodeModel('glb', glb({ asset: { version: '2.0' }, meshes: [{}] }));
    expect(g.mesh).toBeNull();
    expect(g.meta).toContain('메시 1');
    const gltf = decodeModel('gltf', enc.encode(JSON.stringify({ asset: { version: '2.0' }, nodes: [{}, {}] })));
    expect(gltf.meta).toContain('노드 2');
  });
});

describe('3D 뷰 보조 수학 · CSS 색 해석', () => {
  it('CSS 변수 값(#RRGGBB / #RRGGBBAA / rgb())을 0~1 RGB로 바꾼다', async () => {
    const { cssColorToRgb01 } = await import('../../../src/renderer/logic/model3d');
    expect(cssColorToRgb01('#FF8000')).toEqual([1, 128 / 255, 0]);
    expect(cssColorToRgb01(' #ffffff80 ')).toEqual([1, 1, 1]);
    expect(cssColorToRgb01('rgb(0, 51, 255)')).toEqual([0, 0.2, 1]);
    expect(cssColorToRgb01('nonsense')).toBeNull();
  });

  it('궤도 카메라: 경계 상자 중심을 바라보고 행렬은 유한한 값 16개', async () => {
    const { orbitViewProjection } = await import('../../../src/renderer/logic/model3d');
    const m = orbitViewProjection({ min: [-1, -1, -1], max: [1, 1, 1] }, { yaw: 0.5, pitch: 0.3, zoom: 1 }, 1.5);
    expect(m).toHaveLength(16);
    expect(Array.from(m).every(Number.isFinite)).toBe(true);
    // 중심점(0,0,0)은 화면 중앙(클립 x,y ≈ 0)에 투영된다
    const x = m[12]!, y = m[13]!, w = m[15]!;
    expect(Math.abs(x / w)).toBeLessThan(1e-6);
    expect(Math.abs(y / w)).toBeLessThan(1e-6);
  });

  it('세로로 긴 칸(aspect < 1)에서도 zoom 1이면 경계 상자 8꼭짓점이 모두 화면 안에 들어온다', async () => {
    const { orbitViewProjection } = await import('../../../src/renderer/logic/model3d');
    for (const aspect of [0.4, 0.6, 1, 2.5]) {
      for (const yaw of [0, 0.7, 2.2]) {
        const m = orbitViewProjection({ min: [-1, -1, -1], max: [1, 1, 1] }, { yaw, pitch: 0.45, zoom: 1 }, aspect);
        for (const cx of [-1, 1]) for (const cy of [-1, 1]) for (const cz of [-1, 1]) {
          const x = m[0]! * cx + m[4]! * cy + m[8]! * cz + m[12]!;
          const y = m[1]! * cx + m[5]! * cy + m[9]! * cz + m[13]!;
          const w = m[3]! * cx + m[7]! * cy + m[11]! * cz + m[15]!;
          expect(w).toBeGreaterThan(0);
          expect(Math.abs(x / w)).toBeLessThanOrEqual(1);
          expect(Math.abs(y / w)).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('피치는 ±89° 안으로 제한된다', async () => {
    const { clampPitch } = await import('../../../src/renderer/logic/model3d');
    expect(clampPitch(10)).toBeLessThan(Math.PI / 2);
    expect(clampPitch(-10)).toBeGreaterThan(-Math.PI / 2);
  });
});

describe('3D 형식 스니핑(mount는 경로 없이 바이트만 받음)', () => {
  it('MIME 우선, 없으면 바이트 서명으로 판별한다', async () => {
    const { sniffModelFormat } = await import('../../../src/renderer/logic/model3d');
    expect(sniffModelFormat(new Uint8Array(0), 'model/stl')).toBe('stl');
    expect(sniffModelFormat(new Uint8Array(0), 'model/gltf-binary')).toBe('glb');
    expect(sniffModelFormat(glb({ asset: { version: '2.0' } }), 'application/octet-stream')).toBe('glb');
    expect(sniffModelFormat(enc.encode('  {"asset":{"version":"2.0"}}'), '')).toBe('gltf');
    expect(sniffModelFormat(enc.encode('solid x\nfacet normal 0 0 1\n'), '')).toBe('stl');
    expect(sniffModelFormat(binaryStl([[0, 0, 0, 1, 0, 0, 0, 1, 0]]), '')).toBe('stl');
    expect(sniffModelFormat(enc.encode('# obj\nv 0 0 0\n'), '')).toBe('obj');
    expect(sniffModelFormat(enc.encode('random'), '')).toBeNull();
  });
});

describe('3D 파서 입력 상한(보안 리뷰 M1)', () => {
  it('MODEL_PARSE_MAX_BYTES를 넘으면 기하 파싱 없이 메타 안내만 돌려준다', async () => {
    const { decodeModel, MODEL_PARSE_MAX_BYTES } = await import('../../../src/renderer/logic/model3d');
    const big = new Uint8Array(MODEL_PARSE_MAX_BYTES + 1);
    for (const fmt of ['obj', 'stl', 'gltf'] as const) {
      const d = decodeModel(fmt, big);
      expect(d.mesh).toBeNull();
      expect(d.meta).toContain('크기 상한');
    }
  });
});
