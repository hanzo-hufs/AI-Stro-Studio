/**
 * TASK-415 (DEC-526): 프리뷰 이미지 MIME이 `withExtHint`의 `;ext=` 때문에
 * `isSafeImageMime`에서 거부되던 회귀를 잠근다.
 */
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreviewPayload } from '../../../contracts/preview-viewer';
import { fileSource } from '../../../src/renderer/preview/registry';

const rendered: { current: ReactNode } = { current: null };

vi.mock('react-dom/client', () => ({
  createRoot: () => ({
    render: (node: ReactNode) => {
      rendered.current = node;
    },
    unmount: () => undefined,
  }),
}));

const PNG_BYTES = new Uint8Array([137, 80, 78, 71]);
const enc = new TextEncoder();

async function mountMarkup(path: string, payload: PreviewPayload): Promise<string> {
  const { createBuiltinRegistry } = await import('../../../src/renderer/components/preview/viewers');
  const source = fileSource(path, 1024, null);
  if (!source) throw new Error(`no source for ${path}`);
  const viewer = createBuiltinRegistry().resolve(source);
  if (!viewer) throw new Error(`no viewer for ${path}`);
  rendered.current = null;
  const host = { appendChild: () => undefined } as unknown as HTMLElement;
  viewer.mount(host, payload, { theme: 'nocturne' });
  return renderToStaticMarkup(rendered.current as ReactNode);
}

function bytes(data: Uint8Array, mime: string): PreviewPayload {
  return { type: 'bytes', data, mime };
}

function expectBytesMime(payload: PreviewPayload): string {
  expect(payload.type).toBe('bytes');
  if (payload.type !== 'bytes') throw new Error('expected bytes payload');
  return payload.mime;
}

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => ({ className: '', remove: () => undefined }) });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TASK-415 withExtHint — image/* 에는 ;ext= 를 붙이지 않는다', () => {
  it.each([
    ['image/png', 'shot.png'],
    ['image/jpeg', 'photo.jpg'],
    ['image/webp', 'anim.webp'],
    ['image/svg+xml', 'logo.svg'],
  ] as const)('%s + %s 는 MIME을 그대로 둔다', async (mime, path) => {
    const { withExtHint } = await import('../../../src/renderer/components/preview/viewers');
    const payload = bytes(PNG_BYTES, mime);
    const hinted = withExtHint(payload, path);
    const hintedMime = expectBytesMime(hinted);
    expect(hintedMime).toBe(mime);
    expect(hintedMime).not.toContain(';ext=');
    expect(hinted).toBe(payload);
  });
});

describe('TASK-415 ImageViewer(builtin-image) — PNG data URL', () => {
  it('withExtHint를 거친 PNG 바이트가 data:image/png;base64 <img> 로 렌더된다', async () => {
    const { withExtHint } = await import('../../../src/renderer/components/preview/viewers');
    const hinted = withExtHint(bytes(PNG_BYTES, 'image/png'), 'shot.png');
    expect(expectBytesMime(hinted)).toBe('image/png');
    const html = await mountMarkup('shot.png', hinted);
    expect(html).toContain('<img');
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('alt="산출물 이미지 미리보기"');
    expect(html).not.toContain('허용되지 않은 이미지 형식');
    expect(html).not.toContain(';ext=png');
  });

  it('파라미터가 붙은 image/png;ext=png 바이트도 mimeBase 정규화로 동일하게 렌더된다', async () => {
    const html = await mountMarkup('shot.png', bytes(PNG_BYTES, 'image/png;ext=png'));
    expect(html).toContain('<img');
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).not.toContain('data:image/png;ext=png');
    expect(html).not.toContain('허용되지 않은 이미지 형식');
  });
});

describe('TASK-415 SvgImageViewer — <img> data URL 전용 · 비허용 MIME 거부', () => {
  it('image/svg+xml 은 <img src="data:image/svg+xml;base64,..."> 로만 렌더되고 인라인 <svg> 가 없다', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>alert(1)</script></svg>';
    const html = await mountMarkup('logo.svg', bytes(enc.encode(svg), 'image/svg+xml'));
    expect(html).toContain('<img src="data:image/svg+xml;base64,');
    expect(html).not.toMatch(/<svg[\s>]/i);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('허용되지 않은 이미지 형식');
  });

  it.each(['text/html', 'application/javascript'] as const)('%s 는 거부되고 <img> 를 만들지 않는다', async (mime) => {
    const html = await mountMarkup('shot.png', bytes(enc.encode('<script>alert(1)</script>'), mime));
    expect(html).toContain(`허용되지 않은 이미지 형식입니다(${mime})`);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('data:');
  });
});

describe('TASK-415 withExtHint — 코드/표/다이어그램 회귀', () => {
  it('text/plain + .ts 는 text/plain;ext=ts 가 된다', async () => {
    const { withExtHint } = await import('../../../src/renderer/components/preview/viewers');
    const hinted = withExtHint(bytes(enc.encode('const x = 1;\n'), 'text/plain'), 'src/app.ts');
    expect(expectBytesMime(hinted)).toBe('text/plain;ext=ts');
  });

  it('표·다이어그램 경로에도 ;ext= 가 붙는다', async () => {
    const { withExtHint } = await import('../../../src/renderer/components/preview/viewers');
    expect(expectBytesMime(withExtHint(bytes(enc.encode('a,b\n'), 'text/csv'), 'rows.csv'))).toBe('text/csv;ext=csv');
    expect(expectBytesMime(withExtHint(bytes(enc.encode('graph TD\n'), 'text/plain'), 'flow.mmd'))).toBe('text/plain;ext=mmd');
  });
});
