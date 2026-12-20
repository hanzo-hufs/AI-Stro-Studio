import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { link, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PREVIEW_MAX_BYTES } from '../../../contracts/preview-viewer';
import { readPreviewAsset, readPreviewFile, resolvePreviewPath } from '../../../src/main/preview/safe-path';
import { createAssetRegistry } from '../../../src/main/preview/asset-registry';
import { createAssetProtocolHandler } from '../../../src/main/preview/isolated-view';
import { decideExternalOpen } from '../../../src/main/preview/open-external';
import { mimeForPath } from '../../../src/main/preview/mime';

// 합성 작업 폴더: <tmp>/root(허용 루트)와 <tmp>/outside(루트 밖)
let base = '';
let root = '';
let outside = '';
let junctionMade = false;

beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'aistro-preview-'));
  root = path.join(base, 'root');
  outside = path.join(base, 'outside');
  await mkdir(path.join(root, 'out'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(root, 'out', 'shot.png'), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  await writeFile(path.join(root, 'README.md'), '# 합성 문서\n');
  await writeFile(path.join(root, 'notes.txt'), 'plain');
  await writeFile(path.join(root, 'run.ps1'), 'Write-Host x');
  await writeFile(path.join(root, 'tool.exe'), 'MZ');
  await writeFile(path.join(root, 'go.bat'), '@echo off');
  await writeFile(path.join(root, 'go.cmd'), '@echo off');
  await writeFile(path.join(outside, 'secret.png'), new Uint8Array([1, 2, 3]));
  try {
    // 관리자 권한 없이 만들 수 있는 재분석 지점(junction)으로 루트 밖을 가리킨다.
    await symlink(outside, path.join(root, 'link'), 'junction');
    junctionMade = true;
  } catch {
    junctionMade = false;
  }
});

afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true });
});

describe('preview:read — 허용 루트·정규화·실제 크기 재검증', () => {
  it('허용 루트 안의 이미지를 읽고 종류·MIME·바이트를 돌려준다', async () => {
    const r = await readPreviewFile([root], path.join(root, 'out', 'shot.png'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.kind).toBe('image');
    expect(r.mime).toBe('image/png');
    expect(Array.from(r.data)).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  });

  it('작업 폴더 기준 상대 경로(허브 이벤트 형식)도 루트 안에서만 읽는다', async () => {
    const r = await readPreviewFile([root], 'out/shot.png');
    expect(r.ok).toBe(true);
    expect(await readPreviewFile([root], '../outside/secret.png')).toEqual({ ok: false, reason: 'not-allowed' });
  });

  it('상위 이동(..)·루트 밖 절대 경로·UNC·제어 문자·빈 값은 거부한다', async () => {
    for (const bad of [
      path.join(root, '..', 'outside', 'secret.png'),
      path.join(outside, 'secret.png'),
      '\\\\server\\share\\shot.png',
      `${path.join(root, 'out')}\u0000shot.png`,
      '',
      42,
      null,
    ]) {
      expect(await readPreviewFile([root], bad)).toEqual({ ok: false, reason: 'not-allowed' });
    }
  });

  it('junction(재분석 지점)으로 루트 밖을 가리키면 거부한다', async () => {
    if (!junctionMade) return; // 이 PC에서 junction을 만들 수 없으면 건너뛴다(보고서 §5 기재).
    expect(await readPreviewFile([root], path.join(root, 'link', 'secret.png'))).toEqual({ ok: false, reason: 'not-allowed' });
    expect(await readPreviewFile([root], 'link/secret.png')).toEqual({ ok: false, reason: 'not-allowed' });
  });

  it('없는 파일은 not-found, 프리뷰 종류가 아닌 확장자는 unsupported', async () => {
    expect(await readPreviewFile([root], path.join(root, 'out', 'missing.png'))).toEqual({ ok: false, reason: 'not-found' });
    expect(await readPreviewFile([root], path.join(root, 'tool.exe'))).toEqual({ ok: false, reason: 'unsupported' });
    expect(await readPreviewFile([root], path.join(root, 'run.ps1'))).toMatchObject({ ok: true, kind: 'code', mime: 'text/plain; charset=utf-8' });
    expect(await readPreviewFile([root], 'notes.txt')).toMatchObject({ ok: true, kind: 'text', mime: 'text/plain; charset=utf-8' });
  });

  it('렌더러가 알려 준 크기가 아니라 열린 파일의 실제 크기로 상한을 다시 검사한다', async () => {
    const tiny = { ...PREVIEW_MAX_BYTES, image: 4 };
    expect(await readPreviewFile([root], path.join(root, 'out', 'shot.png'), tiny)).toEqual({ ok: false, reason: 'too-large' });
  });

  it('경로 해석 결과에 종류를 붙여 준다', async () => {
    const r = await resolvePreviewPath([root], 'README.md');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.kind).toBe('markdown');
  });

  it('허용 루트가 없으면 아무것도 읽지 않는다', async () => {
    expect(await readPreviewFile([], path.join(root, 'out', 'shot.png'))).toEqual({ ok: false, reason: 'not-allowed' });
  });
});

it.each([
  ['mp4', 'video', 'video/mp4'], ['webm', 'video', 'video/webm'], ['mov', 'video', 'video/quicktime'], ['mkv', 'video', 'video/x-matroska'],
  ['mp3', 'audio', 'audio/mpeg'], ['wav', 'audio', 'audio/wav'], ['ogg', 'audio', 'audio/ogg'], ['m4a', 'audio', 'audio/mp4'], ['flac', 'audio', 'audio/flac'],
  ['txt', 'text', 'text/plain; charset=utf-8'], ['json', 'text', 'application/json; charset=utf-8'],
  ['csv', 'spreadsheet', 'text/csv; charset=utf-8'], ['log', 'text', 'text/plain; charset=utf-8'],
  ['xml', 'text', 'application/xml; charset=utf-8'], ['yaml', 'text', 'text/yaml; charset=utf-8'], ['yml', 'text', 'text/yaml; charset=utf-8'],
])('%s의 프리뷰 종류와 MIME을 판별한다', async (extension, kind, mime) => {
  const name = `sample.${extension.toUpperCase()}`;
  await writeFile(path.join(root, name), 'content');
  expect(await readPreviewFile([root], name)).toMatchObject({ ok: true, kind, mime });
});

it.each([['media.mp4', 'video'], ['media.mp3', 'audio']] as const)('%s의 미디어 탐색은 요청 범위만 읽는다', async (name, kind) => {
  const assets = createAssetRegistry();
  const { url } = assets.register(name, kind);
  await writeFile(path.join(root, name), '0123456789');
  const handler = createAssetProtocolHandler({ assets, readAsset: (entry, range) => readPreviewAsset([root], entry.path, range) });
  for (const [range, contentRange, body] of [
    ['bytes=2-4', 'bytes 2-4/10', '234'], ['bytes=7-', 'bytes 7-9/10', '789'], ['bytes=-2', 'bytes 8-9/10', '89'],
  ]) {
    const response = await handler(new Request(url, { headers: { range: range! } }));
    expect(response.status).toBe(206);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-range')).toBe(contentRange);
    expect(response.headers.get('content-security-policy')).toContain("script-src 'none'");
    expect(await response.text()).toBe(body);
  }
  for (const range of ['bytes=10-12', 'bytes=8-2', 'bytes=-0', 'bytes=0-1,4-5']) {
    const denied = await handler(new Request(url, { headers: { range } }));
    expect(denied.status).toBe(416);
    expect(denied.headers.get('content-range')).toBe('bytes */10');
  }
});

describe('preview:read — 하드링크 탈출 차단(보안 리뷰 L1)', () => {
  it('루트 밖 파일을 가리키는 하드링크(nlink>1)는 읽지 않는다', async () => {
    const target = path.join(root, 'out', 'hard.png');
    try {
      await link(path.join(outside, 'secret.png'), target);
    } catch {
      return; // 하드링크를 만들 수 없는 파일 시스템
    }
    expect(await readPreviewFile([root], target)).toEqual({ ok: false, reason: 'not-allowed' });
    expect((await decideExternalOpen([root], target)).type).toBe('deny');
  });
});

describe('preview:open-external — 실행 파일·원격 URL 차단', () => {
  it('허용 localhost(http) URL만 연다', async () => {
    expect(await decideExternalOpen([root], 'http://localhost:5173/')).toEqual({ type: 'url', url: 'http://localhost:5173/' });
    expect(await decideExternalOpen([root], 'http://127.0.0.1:8080/app')).toEqual({ type: 'url', url: 'http://127.0.0.1:8080/app' });
    for (const bad of [
      'https://example.com/',
      'http://localhost.evil.test/',
      'http://user:pw@localhost:3000/',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'http://localhost:0/',
    ]) {
      expect((await decideExternalOpen([root], bad)).type).toBe('deny');
    }
  });

  it('외부 열기에서 실행 파일과 격리 뷰에 배정한 텍스트를 거부한다', async () => {
    for (const name of ['tool.exe', 'go.bat', 'go.cmd', 'run.ps1', 'notes.txt']) {
      expect((await decideExternalOpen([root], name)).type).toBe('deny');
    }
  });

  it('허용 origin 목록을 주면 그 origin의 localhost URL만 연다(보안 리뷰 M1)', async () => {
    const allowed = new Set(['http://localhost:5173']);
    expect(await decideExternalOpen([root], 'http://localhost:5173/app', allowed)).toEqual({ type: 'url', url: 'http://localhost:5173/app' });
    expect((await decideExternalOpen([root], 'http://localhost:9222/json', allowed)).type).toBe('deny');
    expect((await decideExternalOpen([root], 'http://127.0.0.1:5173/', allowed)).type).toBe('deny');
  });

  it('루트 안의 검증된 프리뷰 파일만 OS 기본 앱으로 연다', async () => {
    const r = await decideExternalOpen([root], path.join(root, 'out', 'shot.png'));
    expect(r.type).toBe('file');
    expect((await decideExternalOpen([root], path.join(outside, 'secret.png'))).type).toBe('deny');
  });
});

describe('MIME 표', () => {
  it('확장자별 MIME을 고정 표로 정한다(내용 추측 없음)', () => {
    expect(mimeForPath('a.svg')).toBe('image/svg+xml');
    expect(mimeForPath('a.JPG')).toBe('image/jpeg');
    expect(mimeForPath('a.md')).toBe('text/markdown; charset=utf-8');
    expect(mimeForPath('a.pdf')).toBe('application/pdf');
    expect(mimeForPath('a.glb')).toBe('model/gltf-binary');
    expect(mimeForPath('a.stl')).toBe('model/stl');
    expect(mimeForPath('a.exe')).toBe('application/octet-stream');
  });
});
