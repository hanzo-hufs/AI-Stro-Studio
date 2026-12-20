/**
 * TASK-444 REQ-1 (DEC-536, DEC-537): electron-builder v2 `.blockmap` 차분 자동 패치 엔진.
 * - 외부 npm 패키지 없이 Node 표준(`node:zlib`, `node:crypto`, `node:fs`)만 사용한다.
 * - 압축 폭탄·비정상 입력 차단(압축 1 MiB / 해제 4 MiB / 블록 수 200,000 / 누적 크기 maxInstallerBytes).
 * - 로컬 재사용 블록은 실제 읽은 바이트의 SHA-512 를 재검증해 손상 블록을 원천 차단한다.
 * - 원격 구간은 `safeFetch` + `Range` 헤더(`206 Partial Content`)로만 받고, 실패·미지원 시 호출부가 전체 다운로드로 폴백한다.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { safeFetch } from './github-releases';
import { MAX_INSTALLER_BYTES, UpdateSecurityError, type FetchLike, type FetchResponseLike } from './types';

export const MAX_BLOCKMAP_GZIP_BYTES = 1 * 1024 * 1024;
export const MAX_BLOCKMAP_DECOMPRESSED_BYTES = 4 * 1024 * 1024;
export const MAX_BLOCKMAP_BLOCKS = 200_000;
export const MAX_RANGE_BYTES = 8 * 1024 * 1024;
export const MAX_RANGE_REQUESTS = 128;

export interface BlockmapFile {
  readonly name: string;
  readonly offset: number;
  readonly checksums: readonly string[];
  readonly sizes: readonly number[];
}

export interface Blockmap {
  readonly version: '2';
  readonly files: readonly BlockmapFile[];
}

export interface BlockEntry {
  readonly offset: number;
  readonly size: number;
  readonly checksum: string;
}

export interface ReuseOperation {
  readonly kind: 'reuse';
  readonly newOffset: number;
  readonly oldOffset: number;
  readonly size: number;
  readonly checksum: string;
}

export interface DownloadOperation {
  readonly kind: 'download';
  readonly newOffset: number;
  readonly size: number;
  readonly blocks: readonly BlockEntry[];
}

export type DifferentialOperation = ReuseOperation | DownloadOperation;

export interface DifferentialPlan {
  readonly operations: readonly DifferentialOperation[];
  readonly totalBytes: number;
  readonly reuseBytes: number;
  readonly downloadBytes: number;
  readonly shouldUseDifferential: boolean;
}

export interface DifferentialDownloadOptions {
  readonly fetch: FetchLike;
  readonly assetUrl: string;
  readonly oldInstallerPath: string;
  readonly oldBlockmap: Blockmap;
  readonly newBlockmap: Blockmap;
  readonly destPath: string;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
  readonly headers?: Record<string, string>;
  readonly onProgress?: (transferredBytes: number, totalBytes: number) => void;
  readonly plan?: DifferentialPlan;
}

export interface DifferentialDownloadResult {
  readonly sha256: string;
  readonly totalBytes: number;
  readonly reuseBytes: number;
  readonly downloadBytes: number;
}

export type FallbackReason =
  | 'no-benefit'
  | 'range-not-supported'
  | 'bad-range-response'
  | 'invalid-content-range'
  | 'corrupt-local-block'
  | 'corrupt-remote-block';

/** 차분 패치를 중단하고 기존 전체 다운로드로 안전 폴백해야 함을 알리는 오류. */
export class DifferentialFallbackError extends Error {
  readonly fallbackReason: FallbackReason;
  constructor(fallbackReason: FallbackReason, message: string) {
    super(message);
    this.name = 'DifferentialFallbackError';
    this.fallbackReason = fallbackReason;
  }
}

export interface ParseBlockmapOptions {
  readonly maxInstallerBytes?: number;
}

function isGzipBuffer(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * electron-builder v2 `.blockmap`(gzip 압축 JSON 또는 raw JSON)을 안전하게 파싱·검증한다.
 * 위반 시 `UpdateSecurityError`를 던진다.
 */
export function parseBlockmap(gzippedOrRawBytes: Uint8Array, options: ParseBlockmapOptions = {}): Blockmap {
  const maxInstallerBytes = options.maxInstallerBytes ?? MAX_INSTALLER_BYTES;
  if (!(gzippedOrRawBytes instanceof Uint8Array) || gzippedOrRawBytes.byteLength === 0) {
    throw new UpdateSecurityError('bad-response', '블록맵 데이터가 비어 있어요.');
  }

  let jsonBytes: Buffer;
  if (isGzipBuffer(gzippedOrRawBytes)) {
    if (gzippedOrRawBytes.byteLength > MAX_BLOCKMAP_GZIP_BYTES) {
      throw new UpdateSecurityError('too-large', '블록맵 파일이 허용 크기(1MB)를 넘어서 사용하지 않았어요.');
    }
    try {
      jsonBytes = gunzipSync(gzippedOrRawBytes, { maxOutputLength: MAX_BLOCKMAP_DECOMPRESSED_BYTES });
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'ERR_BUFFER_TOO_LARGE') {
        throw new UpdateSecurityError('too-large', '블록맵 해제 크기가 허용 한도(4MB)를 넘어서 차단했어요.');
      }
      throw new UpdateSecurityError('bad-response', '블록맵 압축을 풀지 못했어요.');
    }
  } else {
    if (gzippedOrRawBytes.byteLength > MAX_BLOCKMAP_DECOMPRESSED_BYTES) {
      throw new UpdateSecurityError('too-large', '블록맵 데이터가 허용 크기(4MB)를 넘어서 사용하지 않았어요.');
    }
    jsonBytes = Buffer.from(gzippedOrRawBytes);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonBytes.toString('utf8'));
  } catch {
    throw new UpdateSecurityError('bad-response', '블록맵 형식이 올바르지 않아요.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new UpdateSecurityError('bad-response', '블록맵 형식이 올바르지 않아요.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== '2') {
    throw new UpdateSecurityError('bad-response', '지원하지 않는 블록맵 버전이에요.');
  }
  if (!Array.isArray(obj.files) || obj.files.length !== 1) {
    throw new UpdateSecurityError('bad-response', '지원하지 않는 블록맵 파일 목록 형식이에요.');
  }

  const files: BlockmapFile[] = [];
  let totalBlocks = 0;
  let totalSize = 0;

  for (const item of obj.files) {
    if (!item || typeof item !== 'object') {
      throw new UpdateSecurityError('bad-response', '블록맵 파일 항목이 올바르지 않아요.');
    }
    const rawFile = item as Record<string, unknown>;
    if (typeof rawFile.name !== 'string' || rawFile.name.length === 0) {
      throw new UpdateSecurityError('bad-response', '블록맵 파일 이름이 올바르지 않아요.');
    }
    const offset = rawFile.offset;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
      throw new UpdateSecurityError('bad-response', '블록맵 오프셋이 올바르지 않아요.');
    }
    if (!Array.isArray(rawFile.checksums) || !Array.isArray(rawFile.sizes)) {
      throw new UpdateSecurityError('bad-response', '블록맵 체크섬 또는 크기 배열이 없어요.');
    }
    if (rawFile.sizes.length !== rawFile.checksums.length || rawFile.sizes.length === 0) {
      throw new UpdateSecurityError('bad-response', '블록맵 체크섬과 크기 개수가 일치하지 않아요.');
    }

    totalBlocks += rawFile.sizes.length;
    if (totalBlocks > MAX_BLOCKMAP_BLOCKS) {
      throw new UpdateSecurityError('too-large', '블록맵 블록 수가 허용 한도를 넘어서 차단했어요.');
    }

    const sizes: number[] = [];
    const checksums: string[] = [];
    for (let i = 0; i < rawFile.sizes.length; i += 1) {
      const size = rawFile.sizes[i];
      const checksum = rawFile.checksums[i];
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
        throw new UpdateSecurityError('bad-response', '블록맵 블록 크기가 올바르지 않아요.');
      }
      if (typeof checksum !== 'string' || checksum.length === 0) {
        throw new UpdateSecurityError('bad-response', '블록맵 체크섬 값이 올바르지 않아요.');
      }
      totalSize += size;
      if (!Number.isSafeInteger(totalSize) || !Number.isSafeInteger(offset + totalSize) || totalSize > maxInstallerBytes) {
        throw new UpdateSecurityError('too-large', '블록맵 누적 파일 크기가 허용 한도를 넘어서 차단했어요.');
      }
      sizes.push(size);
      checksums.push(checksum);
    }

    files.push({ name: rawFile.name, offset, checksums, sizes });
  }

  return { version: '2', files };
}

/**
 * 구/신 `.blockmap`을 비교해 로컬 재사용(`reuse`)과 원격 HTTP `Range` 수신(`download`) 계획을 계산한다.
 * 인접한 `download` 블록은 연속 바이트 구간으로 병합한다(단일 구간 상한: `MAX_RANGE_BYTES`).
 */
export function planDifferentialBlocks(oldBlockmap: Blockmap, newBlockmap: Blockmap): DifferentialPlan {
  const oldFile = oldBlockmap.files[0];
  const newFile = newBlockmap.files[0];
  if (!oldFile || !newFile) {
    return { operations: [], totalBytes: 0, reuseBytes: 0, downloadBytes: 0, shouldUseDifferential: false };
  }

  const oldIndex = new Map<string, { offset: number; size: number }>();
  let oldCursor = oldFile.offset;
  for (let i = 0; i < oldFile.sizes.length; i += 1) {
    const size = oldFile.sizes[i]!;
    const checksum = oldFile.checksums[i]!;
    const key = `${checksum}:${size}`;
    if (!oldIndex.has(key)) {
      oldIndex.set(key, { offset: oldCursor, size });
    }
    oldCursor += size;
  }

  const operations: DifferentialOperation[] = [];
  let pendingBlocks: BlockEntry[] = [];
  let pendingStart = 0;
  let pendingSize = 0;

  const flushDownload = (): void => {
    if (pendingBlocks.length === 0) return;
    operations.push({
      kind: 'download',
      newOffset: pendingStart,
      size: pendingSize,
      blocks: pendingBlocks,
    });
    pendingBlocks = [];
    pendingSize = 0;
  };

  let newCursor = newFile.offset;
  let totalBytes = 0;
  let reuseBytes = 0;
  let downloadBytes = 0;
  let hasOversizedBlock = false;

  for (let i = 0; i < newFile.sizes.length; i += 1) {
    const size = newFile.sizes[i]!;
    const checksum = newFile.checksums[i]!;
    if (size > MAX_RANGE_BYTES) {
      hasOversizedBlock = true;
    }
    totalBytes += size;

    const match = oldIndex.get(`${checksum}:${size}`);
    if (match) {
      flushDownload();
      reuseBytes += size;
      operations.push({
        kind: 'reuse',
        newOffset: newCursor,
        oldOffset: match.offset,
        size,
        checksum,
      });
    } else {
      downloadBytes += size;
      if (pendingBlocks.length > 0 && pendingSize + size > MAX_RANGE_BYTES) {
        flushDownload();
      }
      if (pendingBlocks.length === 0) {
        pendingStart = newCursor;
      }
      pendingBlocks.push({ offset: newCursor, size, checksum });
      pendingSize += size;
    }
    newCursor += size;
  }
  flushDownload();

  const rangeRequestCount = operations.filter((op) => op.kind === 'download').length;
  const shouldUseDifferential =
    !hasOversizedBlock &&
    rangeRequestCount <= MAX_RANGE_REQUESTS &&
    totalBytes > 0 &&
    reuseBytes > 0 &&
    downloadBytes < totalBytes * 0.9;
  return { operations, totalBytes, reuseBytes, downloadBytes, shouldUseDifferential };
}

/** 응답 body 를 바이트 상한(`maxBytes`)까지만 읽어 Buffer 로 돌려준다. */
export async function readLimitedBytes(res: FetchResponseLike, maxBytes: number): Promise<Buffer> {
  if (!res.body) {
    throw new UpdateSecurityError('bad-response', '업데이트 서버 응답이 올바르지 않아요.');
  }
  const reader = res.body.getReader() as {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel(reason?: unknown): Promise<void>;
    releaseLock?: () => void;
  };
  const chunks: Buffer[] = [];
  let total = 0;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new UpdateSecurityError('too-large', '응답이 너무 커서 사용하지 않았어요.');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    if (!completed) {
      await reader.cancel().catch(() => undefined);
    }
    try {
      reader.releaseLock?.();
    } catch {
      /* ignore */
    }
  }
}

async function cancelBodySafely(res: FetchResponseLike): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader() as {
    cancel(reason?: unknown): Promise<void>;
    releaseLock?: () => void;
  };
  try {
    await reader.cancel().catch(() => undefined);
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
      /* ignore */
    }
  }
}

async function writeAll(handle: fs.FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0;
  while (offset < buffer.byteLength) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.byteLength - offset, null);
    if (bytesWritten <= 0) {
      throw new Error('파일 쓰기 진행이 멈췄어요.');
    }
    offset += bytesWritten;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('차분 내려받기가 취소되었어요.');
  }
}

function sha512Base64(data: Uint8Array): string {
  return createHash('sha512').update(data).digest('base64');
}

function matchesContentRange(header: string | null, start: number, end: number, expectedTotal: number): boolean {
  if (!header) return false;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
  if (!match) return false;
  const parsedStart = Number(match[1]);
  const parsedEnd = Number(match[2]);
  const parsedTotal = Number(match[3]);
  if (!Number.isSafeInteger(parsedStart) || !Number.isSafeInteger(parsedEnd) || !Number.isSafeInteger(parsedTotal)) {
    return false;
  }
  return parsedStart === start && parsedEnd === end && parsedTotal === expectedTotal;
}

/**
 * `.blockmap` 차분 계획을 실행해 `destPath`에 새 설치 파일을 조립하고 전체 SHA-256을 반환한다.
 * 로컬 블록 손상·Range 미지원(`200`)·구간 불일치 시 `DifferentialFallbackError`를 던지고 임시 파일을 정리한다.
 */
export async function downloadWithBlockmap(options: DifferentialDownloadOptions): Promise<DifferentialDownloadResult> {
  const maxBytes = options.maxBytes ?? MAX_INSTALLER_BYTES;
  const plan = options.plan ?? planDifferentialBlocks(options.oldBlockmap, options.newBlockmap);
  if (!plan.shouldUseDifferential) {
    throw new DifferentialFallbackError('no-benefit', '차분 패치로 줄어드는 용량이 거의 없어 전체 내려받기로 전환해요.');
  }
  if (plan.totalBytes > maxBytes) {
    throw new UpdateSecurityError('too-large', '설치 파일이 허용 크기(500MB)를 넘어서 받지 않았어요.');
  }

  let oldHandle: fs.FileHandle | null = null;
  let destHandle: fs.FileHandle | null = null;
  let succeeded = false;

  try {
    throwIfAborted(options.signal);
    const oldStat = await fs.lstat(options.oldInstallerPath);
    if (!oldStat.isFile() || oldStat.isSymbolicLink()) {
      throw new DifferentialFallbackError('corrupt-local-block', '기존 설치 파일이 일반 파일이 아니어서 전체 내려받기로 전환해요.');
    }

    oldHandle = await fs.open(options.oldInstallerPath, 'r');
    destHandle = await fs.open(options.destPath, 'wx');
    const hash = createHash('sha256');
    let transferred = 0;

    for (const op of plan.operations) {
      throwIfAborted(options.signal);
      if (op.kind === 'reuse') {
        const buffer = Buffer.allocUnsafe(op.size);
        let filled = 0;
        while (filled < op.size) {
          throwIfAborted(options.signal);
          const { bytesRead } = await oldHandle.read(buffer, filled, op.size - filled, op.oldOffset + filled);
          if (bytesRead === 0) break;
          filled += bytesRead;
        }
        if (filled !== op.size) {
          throw new DifferentialFallbackError('corrupt-local-block', '기존 설치 파일에서 필요한 블록을 읽지 못했어요.');
        }
        if (sha512Base64(buffer) !== op.checksum) {
          throw new DifferentialFallbackError('corrupt-local-block', '기존 설치 파일의 블록이 손상되어 전체 내려받기로 전환해요.');
        }
        await writeAll(destHandle, buffer);
        hash.update(buffer);
        transferred += op.size;
        options.onProgress?.(transferred, plan.totalBytes);
        continue;
      }

      const start = op.newOffset;
      const end = op.newOffset + op.size - 1;
      const rangeHeaders: Record<string, string> = {
        ...(options.headers ?? {}),
        Range: `bytes=${start}-${end}`,
      };
      const { res } = await safeFetch(options.assetUrl, {
        fetch: options.fetch,
        headers: rangeHeaders,
        signal: options.signal,
      });
      if (res.status !== 206 || !res.body) {
        await cancelBodySafely(res);
        throw new DifferentialFallbackError('range-not-supported', '서버가 부분 내려받기(Range)를 지원하지 않아 전체 내려받기로 전환해요.');
      }
      if (!matchesContentRange(res.headers.get('content-range'), start, end, plan.totalBytes)) {
        await cancelBodySafely(res);
        throw new DifferentialFallbackError('invalid-content-range', '서버 Content-Range 헤더가 누락되었거나 일치하지 않아 전체 내려받기로 전환해요.');
      }

      let rangeBuf: Buffer;
      try {
        rangeBuf = await readLimitedBytes(res, op.size);
      } catch (error) {
        if (error instanceof UpdateSecurityError && error.reason === 'too-large') {
          throw new DifferentialFallbackError('bad-range-response', '구간 응답 크기가 요청보다 커서 전체 내려받기로 전환해요.');
        }
        throw error;
      }
      if (rangeBuf.byteLength !== op.size) {
        throw new DifferentialFallbackError('bad-range-response', '구간 응답 길이가 일치하지 않아 전체 내려받기로 전환해요.');
      }

      // 수신한 구간의 개별 블록 SHA-512 검증
      let cursor = 0;
      for (const block of op.blocks) {
        const slice = rangeBuf.subarray(cursor, cursor + block.size);
        if (sha512Base64(slice) !== block.checksum) {
          throw new DifferentialFallbackError('corrupt-remote-block', '내려받은 블록 검증에 실패해 전체 내려받기로 전환해요.');
        }
        cursor += block.size;
      }

      throwIfAborted(options.signal);
      await writeAll(destHandle, rangeBuf);
      hash.update(rangeBuf);
      transferred += op.size;
      options.onProgress?.(transferred, plan.totalBytes);
    }

    throwIfAborted(options.signal);
    await destHandle.close();
    destHandle = null;
    await oldHandle.close();
    oldHandle = null;
    succeeded = true;

    return {
      sha256: hash.digest('hex'),
      totalBytes: plan.totalBytes,
      reuseBytes: plan.reuseBytes,
      downloadBytes: plan.downloadBytes,
    };
  } finally {
    await destHandle?.close().catch(() => undefined);
    await oldHandle?.close().catch(() => undefined);
    if (!succeeded) {
      await fs.rm(options.destPath, { force: true }).catch(() => undefined);
    }
  }
}
