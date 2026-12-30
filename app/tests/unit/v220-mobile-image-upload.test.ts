import { describe, expect, it, vi } from 'vitest';
import type { AiStroIpcBridge } from '../../contracts/ipc-channels';
import {
  MOBILE_IMAGE_MAX_BASE64_BYTES,
  MOBILE_IMAGE_MAX_COUNT,
  MOBILE_IMAGE_MAX_DIMENSION,
  buildMobileChatSendParts,
  bytesToBase64,
  computeResizeDimensions,
  normalizeMobileImageMime,
  prepareMobileImageFile,
  stageMobileImages,
  type MobileImageCompressFn,
  type PreparedMobileImage,
} from '../../src/renderer/mobile/mobile-image-upload';

function prepared(overrides: Partial<PreparedMobileImage> = {}): PreparedMobileImage {
  return { mime: 'image/png', dataBase64: 'AAAA', name: 'a.png', byteLength: 3, ...overrides };
}

function fakeIpc(handler: (channel: string, request: unknown) => { ok: boolean; path: string | null; error: string | null }) {
  const invoke = vi.fn(async (channel: string, request: unknown) => handler(channel, request));
  return { ipc: { invoke } as unknown as Pick<AiStroIpcBridge, 'invoke'>, invoke };
}

describe('normalizeMobileImageMime', () => {
  it('허용 4종 MIME과 image/jpg를 정규화한다', () => {
    expect(normalizeMobileImageMime('image/png')).toBe('image/png');
    expect(normalizeMobileImageMime('image/jpeg')).toBe('image/jpeg');
    expect(normalizeMobileImageMime('image/jpg')).toBe('image/jpeg');
    expect(normalizeMobileImageMime('IMAGE/JPEG')).toBe('image/jpeg');
    expect(normalizeMobileImageMime('image/webp; charset=x')).toBe('image/webp');
    expect(normalizeMobileImageMime('image/gif')).toBe('image/gif');
  });

  it('MIME이 비면 파일명 확장자로 판별한다', () => {
    expect(normalizeMobileImageMime('', 'photo.PNG')).toBe('image/png');
    expect(normalizeMobileImageMime(undefined, 'photo.jpg')).toBe('image/jpeg');
    expect(normalizeMobileImageMime('', 'photo.jpeg')).toBe('image/jpeg');
    expect(normalizeMobileImageMime('', 'photo.webp')).toBe('image/webp');
    expect(normalizeMobileImageMime(undefined, 'anim.gif')).toBe('image/gif');
    expect(normalizeMobileImageMime('', 'doc.pdf')).toBeNull();
    expect(normalizeMobileImageMime(undefined, undefined)).toBeNull();
  });

  it('비이미지 MIME과 허용 외 이미지 MIME을 거부한다', () => {
    expect(normalizeMobileImageMime('application/pdf', 'a.png')).toBeNull();
    expect(normalizeMobileImageMime('video/mp4', 'a.mp4')).toBeNull();
    expect(normalizeMobileImageMime('image/heic', 'a.heic')).toBeNull();
    expect(normalizeMobileImageMime('image/bmp', 'a.bmp')).toBeNull();
  });
});

describe('bytesToBase64', () => {
  it('빈 배열은 빈 문자열을 반환한다', () => {
    expect(bytesToBase64(new Uint8Array(0))).toBe('');
  });

  it('소형 배열을 표준 Base64로 인코딩한다', () => {
    expect(bytesToBase64(new TextEncoder().encode('hello'))).toBe('aGVsbG8=');
    expect(bytesToBase64(new Uint8Array([0, 255, 127]))).toBe('AP9/');
  });

  it('64KB를 넘는 대형 배열을 스택 오류 없이 인코딩한다', () => {
    const size = 100_003;
    const big = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) big[i] = (i * 31) % 256;
    const encoded = bytesToBase64(big);
    expect(encoded).toBe(Buffer.from(big).toString('base64'));
    expect(encoded.length).toBe(Math.ceil(size / 3) * 4);
  });
});

describe('computeResizeDimensions', () => {
  it('가로로 긴 이미지를 비율 유지로 축소한다', () => {
    expect(computeResizeDimensions(3200, 1600)).toEqual({ width: 1600, height: 800, resized: true });
  });

  it('세로로 긴 이미지를 비율 유지로 축소한다', () => {
    expect(computeResizeDimensions(1200, 4000)).toEqual({ width: 480, height: 1600, resized: true });
  });

  it('긴 변이 maxDimension 이하면 원본을 유지한다', () => {
    expect(computeResizeDimensions(1600, 1600)).toEqual({ width: 1600, height: 1600, resized: false });
    expect(computeResizeDimensions(800, 600)).toEqual({ width: 800, height: 600, resized: false });
    expect(MOBILE_IMAGE_MAX_DIMENSION).toBe(1600);
  });

  it('사용자 maxDimension을 적용하고 최소 1×1을 보장한다', () => {
    expect(computeResizeDimensions(400, 200, 100)).toEqual({ width: 100, height: 50, resized: true });
    expect(computeResizeDimensions(10000, 1, 100)).toEqual({ width: 100, height: 1, resized: true });
  });
});

describe('prepareMobileImageFile', () => {
  it('상수 기본값이 지시서 계약과 일치한다', () => {
    expect(MOBILE_IMAGE_MAX_COUNT).toBe(4);
    expect(MOBILE_IMAGE_MAX_BASE64_BYTES).toBe(1_400_000);
  });

  it('소형 PNG와 JPEG는 원본 무손실로 통과한다', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const png = await prepareMobileImageFile(new Blob([pngBytes], { type: 'image/png' }) as Blob & { name?: string });
    expect(png.mime).toBe('image/png');
    expect(png.dataBase64).toBe(bytesToBase64(pngBytes));
    expect(png.byteLength).toBe(pngBytes.byteLength);
    expect(png.name).toBe('mobile-image.png');

    const jpegBytes = new Uint8Array([255, 216, 255, 224, 7, 8, 9]);
    const jpegFile = Object.assign(new Blob([jpegBytes], { type: 'image/jpg' }), { name: 'camera.JPG' });
    const jpeg = await prepareMobileImageFile(jpegFile);
    expect(jpeg.mime).toBe('image/jpeg');
    expect(jpeg.dataBase64).toBe(bytesToBase64(jpegBytes));
    expect(jpeg.name).toBe('camera.JPG');
  });

  it('대용량 이미지는 단계 순서대로 압축해 상한 이하 첫 결과를 반환한다', async () => {
    const compressImage = vi.fn<MobileImageCompressFn>(async (_blob, options) => {
      if (options.quality > 0.72) return { mime: 'image/jpeg', bytes: new Uint8Array(200) };
      return { mime: 'image/jpeg', bytes: new Uint8Array(30) };
    });
    const file = Object.assign(new Blob([new Uint8Array(200)], { type: 'image/jpeg' }), { name: 'big.jpg' });
    const result = await prepareMobileImageFile(file, { maxBase64Bytes: 44, compressImage });
    expect(result.mime).toBe('image/jpeg');
    expect(result.name).toBe('big.jpg');
    expect(result.byteLength).toBe(30);
    expect(result.dataBase64).toBe(bytesToBase64(new Uint8Array(30)));
    expect(result.dataBase64.length).toBeLessThanOrEqual(44);
    expect(compressImage).toHaveBeenCalledTimes(2);
    expect(compressImage.mock.calls.map(([, options]) => [options.maxDimension, options.quality, options.targetMime])).toEqual([
      [1600, 0.85, 'image/jpeg'],
      [1600, 0.72, 'image/jpeg'],
    ]);
  });

  it('허용 외 이미지 포맷(image/heic)도 압축 경로로 변환한다', async () => {
    const compressImage = vi.fn<MobileImageCompressFn>(async () => ({ mime: 'image/jpeg', bytes: new Uint8Array(6) }));
    const file = Object.assign(new Blob([new Uint8Array(50)], { type: 'image/heic' }), { name: 'iphone.heic' });
    const result = await prepareMobileImageFile(file, { compressImage });
    expect(result.mime).toBe('image/jpeg');
    expect(result.byteLength).toBe(6);
    expect(compressImage).toHaveBeenCalledTimes(1);
  });

  it('모든 압축 단계에서도 상한을 넘으면 한국어 오류를 던진다', async () => {
    const compressImage = vi.fn<MobileImageCompressFn>(async () => ({ mime: 'image/jpeg', bytes: new Uint8Array(200) }));
    const file = Object.assign(new Blob([new Uint8Array(200)], { type: 'image/jpeg' }), { name: 'huge.jpg' });
    await expect(prepareMobileImageFile(file, { maxBase64Bytes: 44, compressImage })).rejects.toThrow(/압축하지 못했습니다/);
    expect(compressImage).toHaveBeenCalledTimes(5);
    expect(compressImage.mock.calls.map(([, options]) => [options.maxDimension, options.quality])).toEqual([
      [1600, 0.85],
      [1600, 0.72],
      [1280, 0.65],
      [960, 0.52],
      [720, 0.42],
    ]);
  });

  it('비이미지(application/pdf)와 0바이트 파일을 거부한다', async () => {
    const pdf = Object.assign(new Blob([new Uint8Array(10)], { type: 'application/pdf' }), { name: 'doc.pdf' });
    await expect(prepareMobileImageFile(pdf)).rejects.toThrow(/이미지 파일만 전송/);
    const empty = Object.assign(new Blob([], { type: 'image/png' }), { name: 'empty.png' });
    await expect(prepareMobileImageFile(empty)).rejects.toThrow(/비어/);
    const emptyPdf = Object.assign(new Blob([], { type: 'application/pdf' }), { name: 'empty.pdf' });
    await expect(prepareMobileImageFile(emptyPdf)).rejects.toThrow(/비어/);
  });

  it('파일명 제어 문자를 제거하고 200자 이내로 정리한다', async () => {
    const longName = `${'a'.repeat(260)}\n\r\u0000.png`;
    const file = Object.assign(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), { name: longName });
    const result = await prepareMobileImageFile(file);
    expect(result.name.length).toBe(200);
    expect(result.name).not.toMatch(/[\u0000-\u001F\u007F]/);

    const dirty = Object.assign(new Blob([new Uint8Array([1])], { type: 'image/png' }), { name: ' pho\u0007to\u001b.png ' });
    const cleaned = await prepareMobileImageFile(dirty);
    expect(cleaned.name).toBe('photo.png');
  });
});

describe('stageMobileImages', () => {
  it('2장을 순차 호출해 경로를 수집한다', async () => {
    const order: string[] = [];
    const { ipc, invoke } = fakeIpc((channel, request) => {
      const name = (request as { name?: string }).name ?? '';
      order.push(`${channel}:${name}`);
      return { ok: true, path: `/attachments/${name}`, error: null };
    });
    const first = prepared({ name: 'one.png', dataBase64: 'QUJD' });
    const second = prepared({ mime: 'image/jpeg', name: 'two.jpg', dataBase64: 'REVG' });
    const paths = await stageMobileImages(ipc, [first, second]);
    expect(paths).toEqual(['/attachments/one.png', '/attachments/two.jpg']);
    expect(order).toEqual(['chat:stage-image:one.png', 'chat:stage-image:two.jpg']);
    expect(invoke.mock.calls.map(([channel, request]) => [channel, request])).toEqual([
      ['chat:stage-image', { mime: 'image/png', dataBase64: 'QUJD', name: 'one.png' }],
      ['chat:stage-image', { mime: 'image/jpeg', dataBase64: 'REVG', name: 'two.jpg' }],
    ]);
  });

  it('최대 장수(4장)는 통과하고 5장은 호출 전에 거부한다', async () => {
    const { ipc, invoke } = fakeIpc(() => ({ ok: true, path: '/attachments/x', error: null }));
    const four = Array.from({ length: MOBILE_IMAGE_MAX_COUNT }, (_, index) => prepared({ name: `i${index}.png` }));
    await expect(stageMobileImages(ipc, four)).resolves.toHaveLength(4);
    expect(invoke).toHaveBeenCalledTimes(4);

    const five = Array.from({ length: 5 }, (_, index) => prepared({ name: `j${index}.png` }));
    await expect(stageMobileImages(ipc, five)).rejects.toThrow(/최대 4장/);
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it('호스트 { ok: false, error } 실패를 한국어 오류로 전파한다', async () => {
    const { ipc } = fakeIpc(() => ({ ok: false, path: null, error: '디스크 가득 참' }));
    await expect(stageMobileImages(ipc, [prepared({ name: 'fail.png' })])).rejects.toThrow(
      /이미지\(fail\.png\)를 호스트에 저장하지 못했습니다: 디스크 가득 참/,
    );
  });
});

describe('buildMobileChatSendParts', () => {
  it('이미지를 먼저 넣고 텍스트를 뒤에 붙인다', () => {
    expect(buildMobileChatSendParts('  안녕  ', ['/a.png', '/b.jpg'])).toEqual([
      { type: 'image', path: '/a.png' },
      { type: 'image', path: '/b.jpg' },
      { type: 'text', text: '안녕' },
    ]);
  });

  it('이미지 단독 전송을 허용한다', () => {
    expect(buildMobileChatSendParts('   ', ['/a.png'])).toEqual([{ type: 'image', path: '/a.png' }]);
  });

  it('텍스트 단독 전송을 허용한다', () => {
    expect(buildMobileChatSendParts('  hello ', [])).toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('둘 다 비면 빈 배열을 반환한다', () => {
    expect(buildMobileChatSendParts('  ', [])).toEqual([]);
    expect(buildMobileChatSendParts('', [])).toEqual([]);
  });
});
