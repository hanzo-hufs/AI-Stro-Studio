/**
 * 3D 경량 프리뷰(WebGL1, 새 의존성 없음): STL·OBJ는 평면 음영 메시 + 궤도 드래그 회전/휠 확대,
 * GLB·GLTF 2.0도 같은 캔버스로 그린다(TASK-279 파서). 와이어프레임·시점 초기화 지원, 파싱 실패 시 안내만 표시.
 * 색은 CSS 변수에서 읽는다.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { clampPitch, cssColorToRgb01, decodeModel, orbitViewProjection, type Model3dFormat, type OrbitState } from '../../logic/model3d';

const VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
uniform mat4 uMvp;
varying vec3 vNormal;
void main() {
  vNormal = aNormal;
  gl_Position = uMvp * vec4(aPos, 1.0);
}`;

const FS = `
precision mediump float;
uniform vec3 uColor;
varying vec3 vNormal;
void main() {
  vec3 light = normalize(vec3(0.45, 0.8, 0.6));
  float d = abs(dot(normalize(vNormal), light));
  gl_FragColor = vec4(uColor * (0.32 + 0.68 * d), 1.0);
}`;

const DEFAULT_ORBIT: OrbitState = { yaw: 0.7, pitch: 0.45, zoom: 1.15 };
/** 이 삼각형 수를 넘으면 와이어프레임 선 버퍼를 만들지 않는다(메모리 보호). */
const WIREFRAME_MAX_TRIANGLES = 400_000;

function faceNormals(positions: Float32Array, triangles: number): Float32Array {
  const out = new Float32Array(triangles * 9);
  for (let t = 0; t < triangles; t += 1) {
    const o = t * 9;
    const ax = positions[o + 3]! - positions[o]!, ay = positions[o + 4]! - positions[o + 1]!, az = positions[o + 5]! - positions[o + 2]!;
    const bx = positions[o + 6]! - positions[o]!, by = positions[o + 7]! - positions[o + 1]!, bz = positions[o + 8]! - positions[o + 2]!;
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    for (let k = 0; k < 3; k += 1) out.set([nx, ny, nz], o + k * 3);
  }
  return out;
}

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
}

export function Model3DView({ data, format }: { readonly data: Uint8Array; readonly format: Model3dFormat }) {
  const decoded = useMemo(() => decodeModel(format, data), [format, data]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const orbit = useRef<OrbitState>({ ...DEFAULT_ORBIT });
  const wireRef = useRef(false);
  const redrawRef = useRef<(() => void) | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [glError, setGlError] = useState<string | null>(null);

  const toggleWireframe = () => {
    wireRef.current = !wireRef.current;
    setWireframe(wireRef.current);
    redrawRef.current?.();
  };
  const resetView = () => {
    orbit.current = { ...DEFAULT_ORBIT };
    redrawRef.current?.();
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const mesh = decoded.mesh;
    if (!canvas || !mesh || mesh.triangleCount === 0) return;
    const gl = canvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: false });
    if (!gl) {
      setGlError('이 환경에서는 WebGL을 쓸 수 없어 메타 정보만 표시합니다.');
      return;
    }
    const vs = compile(gl, gl.VERTEX_SHADER, VS);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS);
    const prog = gl.createProgram();
    const releaseProgram = () => {
      if (prog) gl.deleteProgram(prog);
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
    };
    if (!vs || !fs || !prog) {
      releaseProgram();
      setGlError('셰이더를 만들지 못했습니다.');
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      releaseProgram();
      setGlError('셰이더 프로그램을 연결하지 못했습니다.');
      return;
    }
    gl.useProgram(prog);

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);

    const nBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nBuf);
    // GLB/GLTF 파서는 정점 법선을 주고, STL/OBJ는 면 법선을 계산한다.
    gl.bufferData(gl.ARRAY_BUFFER, mesh.normals ?? faceNormals(mesh.positions, mesh.triangleCount), gl.STATIC_DRAW);
    const aNormal = gl.getAttribLocation(prog, 'aNormal');
    gl.enableVertexAttribArray(aNormal);
    gl.vertexAttribPointer(aNormal, 3, gl.FLOAT, false, 0, 0);

    // 와이어프레임용 선 버퍼(삼각형 1개 = 선분 3개 = 정점 6개). 과도한 메모리를 막으려고 상한 이내 모델만 만든다.
    let lineBuf: WebGLBuffer | null = null;
    if (mesh.triangleCount <= WIREFRAME_MAX_TRIANGLES) {
      const lines = new Float32Array(mesh.triangleCount * 18);
      for (let t = 0; t < mesh.triangleCount; t += 1) {
        const o = t * 9;
        const w = t * 18;
        for (let e = 0; e < 3; e += 1) {
          const a = o + e * 3;
          const b = o + ((e + 1) % 3) * 3;
          lines.set([mesh.positions[a]!, mesh.positions[a + 1]!, mesh.positions[a + 2]!, mesh.positions[b]!, mesh.positions[b + 1]!, mesh.positions[b + 2]!], w + e * 6);
        }
      }
      lineBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
      gl.bufferData(gl.ARRAY_BUFFER, lines, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    }

    const uMvp = gl.getUniformLocation(prog, 'uMvp');
    const uColor = gl.getUniformLocation(prog, 'uColor');
    gl.enable(gl.DEPTH_TEST);

    const css = getComputedStyle(canvas);
    const bg = cssColorToRgb01(css.getPropertyValue('--bg-card')) ?? [0.13, 0.14, 0.16];
    const fg = cssColorToRgb01(css.getPropertyValue('--accent')) ?? [0.88, 0.72, 0.43];

    let frame = 0;
    const draw = () => {
      frame = 0;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.clearColor(bg[0], bg[1], bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(uMvp, false, orbitViewProjection(mesh.bounds, orbit.current, w / h));
      gl.uniform3f(uColor, fg[0], fg[1], fg[2]);
      if (wireRef.current && lineBuf !== null) {
        // 와이어프레임: 삼각형마다 모서리 3개를 선으로 그린다(법선 배열은 끄고 고정 법선 사용).
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
        gl.disableVertexAttribArray(aNormal);
        gl.vertexAttrib3f(aNormal, 0.45, 0.8, 0.6);
        gl.drawArrays(gl.LINES, 0, mesh.triangleCount * 6);
        gl.enableVertexAttribArray(aNormal);
        gl.bindBuffer(gl.ARRAY_BUFFER, nBuf);
        gl.vertexAttribPointer(aNormal, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
      } else {
        gl.drawArrays(gl.TRIANGLES, 0, mesh.triangleCount * 3);
      }
    };
    const request = () => {
      if (frame === 0) frame = requestAnimationFrame(draw);
    };
    redrawRef.current = request;

    let drag: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      drag = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const o = orbit.current;
      orbit.current = { ...o, yaw: o.yaw + (e.clientX - drag.x) * 0.01, pitch: clampPitch(o.pitch + (e.clientY - drag.y) * 0.01) };
      drag = { x: e.clientX, y: e.clientY };
      request();
    };
    const onUp = () => {
      drag = null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const o = orbit.current;
      orbit.current = { ...o, zoom: Math.min(6, Math.max(0.3, o.zoom * (e.deltaY > 0 ? 1.1 : 0.9))) };
      request();
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    const ro = new ResizeObserver(request);
    ro.observe(canvas);
    request();

    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      gl.deleteBuffer(posBuf);
      gl.deleteBuffer(nBuf);
      if (lineBuf !== null) gl.deleteBuffer(lineBuf);
      redrawRef.current = null;
      releaseProgram();
      // loseContext()는 쓰지 않는다: 같은 canvas에서 효과가 다시 돌면(StrictMode 등) 잃은 컨텍스트가 재사용돼 빈 화면이 된다.
    };
  }, [decoded]);

  const canRender = decoded.mesh !== null && decoded.mesh.triangleCount > 0 && glError === null;

  return (
    <div className="viewer">
      <div className="viewer-tools">
        <span className="pill tone-accent">{format.toUpperCase()}</span>
        <span className="secondary grow">{decoded.meta}</span>
        {canRender && <span className="muted">드래그 회전 · 휠 확대</span>}
        {canRender && (
          <>
            <button type="button" className="btn btn-sm" aria-pressed={wireframe} onClick={toggleWireframe}>
              와이어프레임
            </button>
            <button type="button" className="btn btn-sm" onClick={resetView}>
              시점 초기화
            </button>
          </>
        )}
      </div>
      <div className="viewer-body">
        {canRender ? (
          <canvas ref={canvasRef} className="canvas-3d" aria-label="3D 모델 미리보기(드래그로 회전)" />
        ) : (
          <div className="slot">
            <strong>{decoded.failure ?? (decoded.mesh === null ? '크기 상한 등으로 기하를 읽지 않았습니다.' : '표시할 삼각형이 없습니다.')}</strong>
            {glError && <span>{glError}</span>}
            <span className="muted">메타: {decoded.meta}</span>
          </div>
        )}
      </div>
    </div>
  );
}
