/**
 * 모바일 이미지 전송 1단계 순수 로직 (TASK-584).
 *
 * - 외부 npm 0개. 표준 Web API(`Blob`/`ArrayBuffer`/`<canvas>`)와 DI 주입만 사용한다.
 * - 큰 스마트폰 사진(3~10MB)은 원격 HTTP 서버 본문 상한(2 MiB)에 걸리므로 Base64 길이가
 *   `MOBILE_IMAGE_MAX_BASE64_BYTES` 이하가 될 때까지 단계적으로 리사이즈·압축한다.
 * - 호스트 IPC 계약 `chat:stage-image`(`app/contracts/protocol-engine.ts:1026-1035`)를 그대로 호출한다.
 */
import type { AiStroIpcBridge } from '../../../contracts/ipc-channels';
import type { UserInputPart } from '../../../contracts/protocol-engine';

export const MOBILE_IMAGE_MAX_COUNT = 4;
export const MOBILE_IMAGE_MAX_BASE64_BYTES = 1_400_000;
export const MOBILE_IMAGE_MAX_DIMENSION = 1600;

export type MobileStagedImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/** `chat:send`의 `parts` 항목 타입과 같은 계약 타입(`UserInputPart`)의 별칭. */
export type ChatInputPart = UserInputPart;

export interface PreparedMobileImage {
  readonly mime: MobileStagedImageMime;
  readonly dataBase64: string;
  readonly name: string;
  readonly byteLength: number;
}

export type MobileImageCompressFn = (
  blob: Blob,
  options: { readonly maxDimension: number; readonly quality: number; readonly targetMime: 'image/jpeg' | 'image/webp' },
) => Promise<{ readonly mime: 'image/jpeg' | 'image/webp'; readonly bytes: Uint8Array }>;

type MobileImageCompressTargetMime = 'image/jpeg' | 'image/webp';

const MIME_BY_EXTENSION: Readonly<Record<string, MobileStagedImageMime>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'avif', 'svg']);

const COMPRESSION_STEPS: readonly { readonly maxDimension: number; readonly quality: number }[] = [
  { maxDimension: 1600, quality: 0.85 },
  { maxDimension: 1600, quality: 0.72 },
  { maxDimension: 1280, quality: 0.65 },
  { maxDimension: 960, quality: 0.52 },
  { maxDimension: 720, quality: 0.42 },
];

const BASE64_CHUNK_BYTES = 0x8000; // 32KB

function extensionOf(name: string | undefined): string {
  if (!name) return '';
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).trim().toLowerCase();
}

export function normalizeMobileImageMime(mime: string | undefined, name?: string): MobileStagedImageMime | null {
  const normalized = (mime ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalized.length > 0) {
    if (normalized === 'image/png') return 'image/png';
    if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'image/jpeg';
    if (normalized === 'image/webp') return 'image/webp';
    if (normalized === 'image/gif') return 'image/gif';
    return null;
  }
  return MIME_BY_EXTENSION[extensionOf(name)] ?? null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + BASE64_CHUNK_BYTES);
    binary += String.fromCharCode(...chunk);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  const bufferCtor = (globalThis as unknown as {
    readonly Buffer?: { from(input: Uint8Array): { toString(encoding: string): string } };
  }).Buffer;
  if (bufferCtor) {
    return bufferCtor.from(bytes).toString('base64');
  }
  throw new Error('이 환경에서는 Base64 인코딩을 사용할 수 없습니다.');
}

export function computeResizeDimensions(
  width: number,
  height: number,
  maxDimension: number = MOBILE_IMAGE_MAX_DIMENSION,
): { readonly width: number; readonly height: number; readonly resized: boolean } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('이미지 크기가 올바르지 않습니다.');
  }
  if (!Number.isFinite(maxDimension) || maxDimension <= 0) {
    throw new Error('최대 이미지 크기가 올바르지 않습니다.');
  }
  const longest = Math.max(width, height);
  if (longest <= maxDimension) {
    return { width, height, resized: false };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.min(maxDimension, Math.round(width * scale))),
    height: Math.max(1, Math.min(maxDimension, Math.round(height * scale))),
    resized: true,
  };
}

async function defaultCompressImage(
  blob: Blob,
  options: { readonly maxDimension: number; readonly quality: number; readonly targetMime: MobileImageCompressTargetMime },
): Promise<{ readonly mime: MobileImageCompressTargetMime; readonly bytes: Uint8Array }> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    throw new Error('이 환경에서는 브라우저 캔버스로 이미지를 압축할 수 없습니다.');
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const dimensions = computeResizeDimensions(bitmap.width, bitmap.height, options.maxDimension);
    const canvas = document.createElement('canvas');
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('이미지 캔버스를 만들 수 없습니다.');
    }
    if (options.targetMime === 'image/jpeg') {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, dimensions.width, dimensions.height);
    }
    context.drawImage(bitmap, 0, 0, dimensions.width, dimensions.height);
    const output = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('이미지 압축에 실패했습니다.'))),
        options.targetMime,
        options.quality,
      );
    });
    const bytes = new Uint8Array(await output.arrayBuffer());
    return { mime: options.targetMime, bytes };
  } finally {
    bitmap.close();
  }
}

function sanitizeImageName(rawName: string | undefined, mime: MobileStagedImageMime | null): string {
  const cleaned = (rawName ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 200).trim();
  if (cleaned.length > 0) return cleaned;
  const extension = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
  return `mobile-image.${extension}`;
}

function isImageLike(file: Blob & { readonly name?: string }): boolean {
  const mime = (file.type ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime.startsWith('image/')) return true;
  return IMAGE_EXTENSIONS.has(extensionOf(file.name));
}

export async function prepareMobileImageFile(
  file: Blob & { readonly name?: string },
  options?: {
    readonly maxBase64Bytes?: number;
    readonly maxDimension?: number;
    readonly compressImage?: MobileImageCompressFn;
  },
): Promise<PreparedMobileImage> {
  const maxBase64Bytes = options?.maxBase64Bytes ?? MOBILE_IMAGE_MAX_BASE64_BYTES;
  const maxDimension = options?.maxDimension ?? MOBILE_IMAGE_MAX_DIMENSION;
  const compressImage = options?.compressImage ?? defaultCompressImage;
  const normalizedMime = normalizeMobileImageMime(file.type, file.name);
  const name = sanitizeImageName(file.name, normalizedMime);

  if (file.size === 0) {
    throw new Error('이미지 파일이 비어 있어 전송할 수 없습니다.');
  }
  if (normalizedMime === null && !isImageLike(file)) {
    throw new Error('이미지 파일만 전송할 수 있습니다. PNG, JPEG, WebP, GIF 이미지를 선택해 주세요.');
  }

  if (normalizedMime !== null) {
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const rawBase64 = bytesToBase64(rawBytes);
    if (rawBase64.length <= maxBase64Bytes) {
      return { mime: normalizedMime, dataBase64: rawBase64, name, byteLength: rawBytes.byteLength };
    }
  }

  for (const step of COMPRESSION_STEPS) {
    const stepDimension = Math.min(step.maxDimension, maxDimension);
    let compressed: { readonly mime: MobileImageCompressTargetMime; readonly bytes: Uint8Array };
    try {
      compressed = await compressImage(file, {
        maxDimension: stepDimension,
        quality: step.quality,
        targetMime: 'image/jpeg',
      });
    } catch {
      continue;
    }
    const dataBase64 = bytesToBase64(compressed.bytes);
    if (dataBase64.length <= maxBase64Bytes) {
      return { mime: compressed.mime, dataBase64, name, byteLength: compressed.bytes.byteLength };
    }
  }

  throw new Error(
    `이미지를 ${maxBase64Bytes}바이트 이하로 압축하지 못했습니다. 더 작은 이미지를 선택해 주세요.`,
  );
}

export async function stageMobileImages(
  ipc: Pick<AiStroIpcBridge, 'invoke'>,
  images: readonly PreparedMobileImage[],
): Promise<readonly string[]> {
  if (images.length > MOBILE_IMAGE_MAX_COUNT) {
    throw new Error(`한 번에 최대 ${MOBILE_IMAGE_MAX_COUNT}장까지 이미지를 전송할 수 있습니다.`);
  }
  const paths: string[] = [];
  for (const image of images) {
    const result = await ipc.invoke('chat:stage-image', {
      mime: image.mime,
      dataBase64: image.dataBase64,
      name: image.name,
    });
    if (!result.ok || !result.path) {
      const reason = result.error ?? '호스트가 저장 경로를 반환하지 않았습니다.';
      throw new Error(`이미지(${image.name})를 호스트에 저장하지 못했습니다: ${reason}`);
    }
    paths.push(result.path);
  }
  return paths;
}

export function buildMobileChatSendParts(
  text: string,
  stagedImagePaths: readonly string[],
): readonly ChatInputPart[] {
  const parts: ChatInputPart[] = [];
  for (const path of stagedImagePaths) {
    if (path.trim().length > 0) {
      parts.push({ type: 'image', path });
    }
  }
  const trimmed = text.trim();
  if (trimmed.length > 0) {
    parts.push({ type: 'text', text: trimmed });
  }
  return parts;
}
