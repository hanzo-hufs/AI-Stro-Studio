import { describe, expect, it } from 'vitest';
import { PREVIEW_KINDS, type PreviewKind, type PreviewSource, type PreviewViewer } from '../../../contracts/preview-viewer';
import {
  createPreviewRegistry,
  NATIVE_WEB_VIEW_KINDS,
  exceedsMaxBytes,
  fileSource,
  isNativeWebViewKind,
  kindMatcher,
  localhostSource,
  previewKindLabel,
  sourceKind,
} from '../../../src/renderer/preview/registry';

function stubViewer(kind: PreviewKind, id = `stub-${kind}`, priority = 10): PreviewViewer<string> {
  return {
    id,
    kind,
    displayName: id,
    priority,
    matches: kindMatcher(kind),
    mount: () => ({ dispose: () => undefined }),
  };
}

function registryWithAllKinds() {
  const reg = createPreviewRegistry<string>();
  for (const kind of PREVIEW_KINDS) reg.register(stubViewer(kind));
  return reg;
}

function file(path: string, size = 1024): PreviewSource {
  const src = fileSource(path, size, null);
  if (!src) throw new Error(`no source for ${path}`);
  return src;
}

describe('C-06 PreviewViewer 레지스트리 매칭', () => {
  it.each([
    ['report.html', 'web'],
    ['spec.PDF', 'pdf'],
    ['shot.png', 'image'],
    ['logo.svg', 'image'],
    ['README.md', 'markdown'],
    ['notes.markdown', 'markdown'],
    ['release.apk', 'apk'],
  ] as const)('%s → %s 뷰어', (path, kind) => {
    expect(registryWithAllKinds().resolve(file(path))?.kind).toBe(kind);
  });

  it.each(['model.glb', 'scene.gltf', 'mesh.OBJ', 'part.stl'])('3D 확장자 %s → model3d 뷰어', (path) => {
    expect(registryWithAllKinds().resolve(file(path))?.kind).toBe('model3d');
  });

  // TASK-162(C-06 1.1.0) + v1.6.0(C-06 1.2.0): 신규 확장자 12종 매칭(.csv는 spreadsheet 승격).
  it.each([
    ['clip.mp4', 'video'], ['clip.WEBM', 'video'], ['clip.mov', 'video'], ['clip.mkv', 'video'],
    ['song.mp3', 'audio'], ['song.wav', 'audio'], ['song.ogg', 'audio'], ['song.m4a', 'audio'], ['song.flac', 'audio'],
    ['notes.txt', 'text'], ['data.json', 'text'], ['run.log', 'text'], ['feed.xml', 'text'], ['cfg.yaml', 'text'], ['cfg.yml', 'text'],
    ['rows.csv', 'spreadsheet'], ['sheet.tsv', 'spreadsheet'], ['book.xlsx', 'spreadsheet'],
    ['spec.docx', 'document'], ['flow.mmd', 'diagram'], ['arch.mermaid', 'diagram'],
    ['app.ts', 'code'], ['patch.diff', 'code'], ['script.py', 'code'],
  ] as const)('%s → %s 뷰어', (path, kind) => {
    expect(registryWithAllKinds().resolve(file(path))?.kind).toBe(kind);
  });

  it('모르는 확장자는 원천을 만들지 않는다(→ "외부에서 열기"만)', () => {
    expect(fileSource('setup.exe', 10, null)).toBeNull();
    expect(fileSource('noext', 10, null)).toBeNull();
  });

  it('localhost URL만 web 뷰어로 열고 원격 URL은 거부한다', () => {
    const reg = registryWithAllKinds();
    const local = localhostSource('http://127.0.0.1:5173/');
    expect(local).not.toBeNull();
    expect(local && reg.resolve(local)?.kind).toBe('web');
    expect(localhostSource('https://example.com/')).toBeNull();
    expect(localhostSource('http://localhost.evil.com/')).toBeNull();
  });

  it('종류 표기와 실제 확장자가 다르면 매칭하지 않는다(방어)', () => {
    const forged: PreviewSource = { type: 'file', path: 'evil.html', kind: 'image', sizeBytes: 1, mime: null };
    expect(registryWithAllKinds().resolve(forged)).toBeNull();
  });

  it('같은 종류 뷰어가 여럿이면 priority가 높은 것을 고른다', () => {
    const reg = createPreviewRegistry<string>();
    reg.register(stubViewer('image', 'basic', 1));
    reg.register(stubViewer('image', 'checker', 50));
    expect(reg.resolve(file('a.png'))?.id).toBe('checker');
    expect(reg.list().map((v) => v.id)).toEqual(['basic', 'checker']);
  });

  it('같은 id를 두 번 등록하면 오류', () => {
    const reg = createPreviewRegistry<string>();
    reg.register(stubViewer('pdf'));
    expect(() => reg.register(stubViewer('pdf'))).toThrow();
  });

  it('일치하는 뷰어가 없으면 null', () => {
    expect(createPreviewRegistry<string>().resolve(file('a.png'))).toBeNull();
  });

  it('sourceKind · 크기 상한(PREVIEW_MAX_BYTES) 판정', () => {
    expect(sourceKind(file('a.stl'))).toBe('model3d');
    expect(exceedsMaxBytes(file('a.md', 5 * 1024 * 1024))).toBe(false);
    expect(exceedsMaxBytes(file('a.md', 5 * 1024 * 1024 + 1))).toBe(true);
  });
});

describe('Chromium 도킹 종류 판별 · 13종 라벨 (C-06 1.3.0)', () => {
  it('isNativeWebViewKind: web·pdf·video·audio·text만 true, 나머지 8종은 false(렌더러 내장 뷰어)', () => {
    for (const kind of ['web', 'pdf', 'video', 'audio', 'text'] as const) expect(isNativeWebViewKind(kind), kind).toBe(true);
    for (const kind of ['image', 'markdown', 'model3d', 'code', 'spreadsheet', 'document', 'diagram', 'apk'] as const) expect(isNativeWebViewKind(kind), kind).toBe(false);
    expect([...NATIVE_WEB_VIEW_KINDS].sort()).toEqual(['audio', 'pdf', 'text', 'video', 'web']);
    // 13종이 도킹 5종 + 렌더러 8종으로 빠짐없이 나뉜다.
    expect(PREVIEW_KINDS.filter(isNativeWebViewKind)).toHaveLength(5);
    expect(PREVIEW_KINDS.filter((kind) => !isNativeWebViewKind(kind))).toHaveLength(8);
  });

  it('localhost 원천은 web이라 도킹 종류다', () => {
    const local = localhostSource('http://localhost:5173/');
    expect(local && isNativeWebViewKind(sourceKind(local))).toBe(true);
  });

  it('배지 라벨 13종이 모두 비어 있지 않고 서로 다르다', () => {
    const labels = PREVIEW_KINDS.map(previewKindLabel);
    expect(labels).toEqual(['WEB', 'PDF', '이미지', 'Markdown', '3D', '동영상', '오디오', '텍스트', '코드', '표·시트', '문서', '다이어그램', 'APK']);
    expect(new Set(labels).size).toBe(13);
  });

  it('내장 레지스트리는 12종을 처리하고 APK는 전용 프리뷰로 분기한다', async () => {
    const { createBuiltinRegistry } = await import('../../../src/renderer/components/preview/viewers');
    const reg = createBuiltinRegistry();
    for (const path of ['a.html', 'a.pdf', 'a.png', 'a.md', 'a.glb', 'a.mp4', 'a.mp3', 'a.json', 'a.ts', 'a.xlsx', 'a.docx', 'a.mmd']) {
      const viewer = reg.resolve(file(path));
      expect(viewer, path).not.toBeNull();
      expect(viewer?.id.length).toBeGreaterThan(0);
    }
    expect(reg.list().map((v) => v.kind).sort()).toEqual(PREVIEW_KINDS.filter((kind) => kind !== 'apk').sort());
    expect(sourceKind(file('a.apk'))).toBe('apk');
    expect(reg.resolve(file('a.apk'))).toBeNull();
    const local = localhostSource('http://127.0.0.1:5173/');
    expect(local && reg.resolve(local)?.kind).toBe('web');
  });
});

describe('이미지 MIME 허용 목록(보안 리뷰 M4)', () => {
  it('래스터·SVG 이미지 MIME만 data URL로 허용한다', async () => {
    const { isSafeImageMime } = await import('../../../src/renderer/preview/registry');
    for (const m of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp', 'IMAGE/PNG ']) expect(isSafeImageMime(m)).toBe(true);
    for (const m of ['text/html', 'application/octet-stream', 'image/svg+xml;charset=utf-8,<script>', '', 'image/x-icon\n']) expect(isSafeImageMime(m)).toBe(false);
  });
});
