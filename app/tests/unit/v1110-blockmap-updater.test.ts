/**
 * TASK-444 REQ-3 (DEC-536, DEC-537): `.blockmap` 차분 자동 패치 엔진 E2E & 보안 회귀 테스트.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DifferentialFallbackError,
  MAX_BLOCKMAP_BLOCKS,
  MAX_BLOCKMAP_DECOMPRESSED_BYTES,
  MAX_BLOCKMAP_GZIP_BYTES,
  UpdateSecurityError,
  createUpdaterService,
  downloadWithBlockmap,
  fetchLatestRelease,
  parseBlockmap,
  planDifferentialBlocks,
} from '../../src/main/updater';
import { MAX_RANGE_REQUESTS } from '../../src/main/updater/blockmap';
import { API_URL, CDN_URL, fakeFetch, response } from './updater/helpers';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-stro-blockmap-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

function sha512Base64(buf: Uint8Array): string {
  return createHash('sha512').update(buf).digest('base64');
}

function buildBlockmap(name: string, data: Buffer, blockSize = 8192): Buffer {
  const checksums: string[] = [];
  const sizes: number[] = [];
  for (let offset = 0; offset < data.length; offset += blockSize) {
    const slice = data.subarray(offset, Math.min(offset + blockSize, data.length));
    checksums.push(sha512Base64(slice));
    sizes.push(slice.length);
  }
  const payload = JSON.stringify({
    version: '2',
    files: [{ name, offset: 0, checksums, sizes }],
  });
  return gzipSync(Buffer.from(payload, 'utf8'));
}

function buildPair(blockSize = 8192, blockCount = 16): {
  oldBuf: Buffer;
  newBuf: Buffer;
  changedIndices: number[];
  oldBm: Buffer;
  newBm: Buffer;
  newSha256: string;
} {
  const oldBuf = Buffer.alloc(blockSize * blockCount);
  for (let i = 0; i < blockCount; i += 1) {
    oldBuf.fill((i + 1) & 0xff, i * blockSize, (i + 1) * blockSize);
  }
  const newBuf = Buffer.from(oldBuf);
  const changedIndices = [5, 6];
  for (const idx of changedIndices) {
    newBuf.fill((0xa0 + idx) & 0xff, idx * blockSize, (idx + 1) * blockSize);
  }
  const oldBm = buildBlockmap('AI-Stro-Setup-1.10.0.exe', oldBuf, blockSize);
  const newBm = buildBlockmap('AI-Stro-Setup-1.11.0.exe', newBuf, blockSize);
  return {
    oldBuf,
    newBuf,
    changedIndices,
    oldBm,
    newBm,
    newSha256: sha256Hex(newBuf),
  };
}

const V111_ASSET_URL = 'https://github.com/hanzo-hufs/AI-Stro/releases/download/v1.11.0/AI-Stro-Setup-1.11.0.exe';
const V111_BLOCKMAP_URL = 'https://github.com/hanzo-hufs/AI-Stro/releases/download/v1.11.0/AI-Stro-Setup-1.11.0.exe.blockmap';

function makeReleasePayload(newBufLen: number, newBmLen: number, newSha256: string, blockmapUrl = V111_BLOCKMAP_URL) {
  return {
    tag_name: 'v1.11.0',
    html_url: 'https://github.com/hanzo-hufs/AI-Stro/releases/tag/v1.11.0',
    draft: false,
    prerelease: false,
    published_at: '2026-12-20T00:00:00Z',
    body: 'v1.11.0 차분 패치',
    assets: [
      { name: 'AI-Stro-Setup-1.11.0.exe', browser_download_url: V111_ASSET_URL, size: newBufLen, digest: `sha256:${newSha256}` },
      { name: 'AI-Stro-Setup-1.11.0.exe.blockmap', browser_download_url: blockmapUrl, size: newBmLen },
    ],
  };
}

async function seedOldRelease(userDataDir: string, oldBuf: Buffer, oldBm: Buffer, version = '1.10.0'): Promise<void> {
  const updatesDir = path.join(userDataDir, 'updates');
  await fs.mkdir(updatesDir, { recursive: true });
  await fs.writeFile(path.join(updatesDir, `AI-Stro-Setup-${version}.exe`), oldBuf);
  await fs.writeFile(path.join(updatesDir, `AI-Stro-Setup-${version}.exe.blockmap`), oldBm);
}

describe('parseBlockmap & 보안 가드', () => {
  it('정상 gzipped v2 blockmap을 파싱한다', () => {
    const { newBm } = buildPair();
    const parsed = parseBlockmap(newBm);
    expect(parsed.version).toBe('2');
    expect(parsed.files).toHaveLength(1);
    expect(parsed.files[0]!.sizes).toHaveLength(16);
  });

  it('압축 폭탄(해제 크기 > 4 MiB)을 too-large로 차단한다', () => {
    // 5 MiB의 반복 'a'는 gzip 압축 시 ~5 KiB로 매우 작지만 해제하면 4 MiB 초과
    const bomb = gzipSync(Buffer.alloc(MAX_BLOCKMAP_DECOMPRESSED_BYTES + 1024 * 1024, 'a'));
    expect(bomb.byteLength).toBeLessThan(MAX_BLOCKMAP_GZIP_BYTES);
    expect(() => parseBlockmap(bomb)).toThrow(UpdateSecurityError);
    try {
      parseBlockmap(bomb);
    } catch (error) {
      expect((error as UpdateSecurityError).reason).toBe('too-large');
    }
  });

  it('압축 입력이 1 MiB를 초과하면 차단한다', () => {
    const huge = Buffer.alloc(MAX_BLOCKMAP_GZIP_BYTES + 10);
    huge[0] = 0x1f;
    huge[1] = 0x8b;
    expect(() => parseBlockmap(huge)).toThrow(UpdateSecurityError);
  });

  it('version·배열 길이·블록 크기·누적 크기 위반을 차단한다', () => {
    const badVersion = Buffer.from(JSON.stringify({ version: '1', files: [{ name: 'a', offset: 0, checksums: ['x'], sizes: [1] }] }));
    expect(() => parseBlockmap(badVersion)).toThrow(UpdateSecurityError);

    const mismatchLen = Buffer.from(JSON.stringify({ version: '2', files: [{ name: 'a', offset: 0, checksums: ['x', 'y'], sizes: [1] }] }));
    expect(() => parseBlockmap(mismatchLen)).toThrow(UpdateSecurityError);

    const nonPositive = Buffer.from(JSON.stringify({ version: '2', files: [{ name: 'a', offset: 0, checksums: ['x'], sizes: [0] }] }));
    expect(() => parseBlockmap(nonPositive)).toThrow(UpdateSecurityError);

    const overMax = Buffer.from(JSON.stringify({ version: '2', files: [{ name: 'a', offset: 0, checksums: ['x'], sizes: [2048] }] }));
    expect(() => parseBlockmap(overMax, { maxInstallerBytes: 1024 })).toThrow(UpdateSecurityError);
  });

  it('블록 수 상한(200,000)을 초과하면 차단한다', () => {
    const overBlocks = {
      version: '2',
      files: [{ name: 'a', offset: 0, checksums: Array(MAX_BLOCKMAP_BLOCKS + 1).fill('a'), sizes: Array(MAX_BLOCKMAP_BLOCKS + 1).fill(1) }],
    };
    const gz = gzipSync(Buffer.from(JSON.stringify(overBlocks)));
    expect(() => parseBlockmap(gz)).toThrow(UpdateSecurityError);
  });
});

describe('planDifferentialBlocks', () => {
  it('16블록 중 14블록 동일 + 인접 2블록 변경 시 download 1구간으로 병합한다', () => {
    const { oldBm, newBm } = buildPair(8192, 16);
    const plan = planDifferentialBlocks(parseBlockmap(oldBm), parseBlockmap(newBm));
    expect(plan.shouldUseDifferential).toBe(true);
    expect(plan.totalBytes).toBe(16 * 8192);
    expect(plan.reuseBytes).toBe(14 * 8192);
    expect(plan.downloadBytes).toBe(2 * 8192);
    const downloads = plan.operations.filter((op) => op.kind === 'download');
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.newOffset).toBe(5 * 8192);
    expect(downloads[0]!.size).toBe(2 * 8192);
  });

  it('절감 이득이 10% 이하(download >= 90%)면 shouldUseDifferential=false', () => {
    const oldBuf = Buffer.alloc(10 * 1024, 1);
    const newBuf = Buffer.alloc(10 * 1024, 2);
    // 1블록만 동일(10% 재사용, 90% 다운로드)
    newBuf.fill(1, 0, 1024);
    const oldBm = parseBlockmap(buildBlockmap('a.exe', oldBuf, 1024));
    const newBm = parseBlockmap(buildBlockmap('b.exe', newBuf, 1024));
    const plan = planDifferentialBlocks(oldBm, newBm);
    expect(plan.shouldUseDifferential).toBe(false);
  });
});

describe('v1.11.0 .blockmap 차분 자동 패치 E2E', () => {
  it('구 설치판 캐시가 있으면 HTTP Range로 변경된 2블록만 받아 차분 완료한다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, oldBm, newBm, newSha256 } = buildPair(8192, 16);
    await seedOldRelease(userDataDir, oldBuf, oldBm, '1.10.0');

    const rangeRequests: string[] = [];
    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, makeReleasePayload(newBuf.length, newBm.length, newSha256)),
      [V111_BLOCKMAP_URL]: () => response(200, [newBm], { 'content-length': String(newBm.length) }),
      [V111_ASSET_URL]: (call) => {
        const range = call.headers['Range'] ?? call.headers['range'];
        if (range) {
          rangeRequests.push(range);
          const m = /^bytes=(\d+)-(\d+)$/.exec(range);
          const start = Number(m![1]);
          const end = Number(m![2]);
          const slice = newBuf.subarray(start, end + 1);
          return response(206, [slice], {
            'content-range': `bytes ${start}-${end}/${newBuf.length}`,
            'content-length': String(slice.length),
          });
        }
        return response(200, [newBuf], { 'content-length': String(newBuf.length) });
      },
    });

    const service = createUpdaterService({
      currentVersion: '1.10.0',
      userDataDir,
      fetch,
      platform: 'win32',
      runSafeShutdown: async () => true,
    });

    const avail = await service.checkForUpdates();
    expect(avail.status).toBe('available');

    const done = await service.downloadUpdate();
    expect(done.status).toBe('downloaded');
    expect(done.differentialUsed).toBe(true);
    expect(done.savedBytes).toBe(14 * 8192);
    expect(done.checksumVerified).toBe(true);
    expect(done.message).toContain('절약');
    expect(rangeRequests).toEqual([`bytes=${5 * 8192}-${7 * 8192 - 1}`]);

    const assembled = await fs.readFile(path.join(userDataDir, 'updates', 'AI-Stro-Setup-1.11.0.exe'));
    expect(assembled.equals(newBuf)).toBe(true);
    const savedBm = await fs.readFile(path.join(userDataDir, 'updates', 'AI-Stro-Setup-1.11.0.exe.blockmap'));
    expect(savedBm.equals(newBm)).toBe(true);
  });

  it('서버가 Range를 무시하고 200 OK를 주면 자동으로 전체 다운로드로 폴백한다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, oldBm, newBm, newSha256 } = buildPair(8192, 16);
    await seedOldRelease(userDataDir, oldBuf, oldBm, '1.10.0');

    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, makeReleasePayload(newBuf.length, newBm.length, newSha256)),
      [V111_BLOCKMAP_URL]: () => response(200, [newBm], { 'content-length': String(newBm.length) }),
      [V111_ASSET_URL]: () => response(200, [newBuf], { 'content-length': String(newBuf.length) }),
    });

    const service = createUpdaterService({
      currentVersion: '1.10.0',
      userDataDir,
      fetch,
      platform: 'win32',
      runSafeShutdown: async () => true,
    });

    await service.checkForUpdates();
    const done = await service.downloadUpdate();
    expect(done.status).toBe('downloaded');
    expect(done.differentialUsed).toBe(false);
    expect(done.savedBytes).toBe(0);
    expect(done.checksumVerified).toBe(true);

    const assembled = await fs.readFile(path.join(userDataDir, 'updates', 'AI-Stro-Setup-1.11.0.exe'));
    expect(assembled.equals(newBuf)).toBe(true);
  });

  it('blockmap 다운로드 실패 또는 압축 폭탄이면 전체 다운로드로 안전 폴백한다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, oldBm, newBm, newSha256 } = buildPair(8192, 16);
    await seedOldRelease(userDataDir, oldBuf, oldBm, '1.10.0');
    const bomb = gzipSync(Buffer.alloc(MAX_BLOCKMAP_DECOMPRESSED_BYTES + 1024 * 1024, 'z'));

    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, makeReleasePayload(newBuf.length, newBm.length, newSha256)),
      [V111_BLOCKMAP_URL]: () => response(200, [bomb], { 'content-length': String(bomb.length) }),
      [V111_ASSET_URL]: () => response(200, [newBuf], { 'content-length': String(newBuf.length) }),
    });

    const service = createUpdaterService({
      currentVersion: '1.10.0',
      userDataDir,
      fetch,
      platform: 'win32',
      runSafeShutdown: async () => true,
    });

    await service.checkForUpdates();
    const done = await service.downloadUpdate();
    expect(done.status).toBe('downloaded');
    expect(done.differentialUsed).toBe(false);
    expect(done.savedBytes).toBe(0);
    const assembled = await fs.readFile(path.join(userDataDir, 'updates', 'AI-Stro-Setup-1.11.0.exe'));
    expect(assembled.equals(newBuf)).toBe(true);
  });

  it('기대 SHA-256이 불일치하면 차분·전체 모두 차단하고 checksum-mismatch를 반환한다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, oldBm, newBm } = buildPair(8192, 16);
    await seedOldRelease(userDataDir, oldBuf, oldBm, '1.10.0');
    const wrongSha = '0'.repeat(64);

    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, makeReleasePayload(newBuf.length, newBm.length, wrongSha)),
      [V111_BLOCKMAP_URL]: () => response(200, [newBm], { 'content-length': String(newBm.length) }),
      [V111_ASSET_URL]: (call) => {
        const range = call.headers['Range'] ?? call.headers['range'];
        if (range) {
          const m = /^bytes=(\d+)-(\d+)$/.exec(range);
          const start = Number(m![1]);
          const end = Number(m![2]);
          const slice = newBuf.subarray(start, end + 1);
          return response(206, [slice], { 'content-range': `bytes ${start}-${end}/${newBuf.length}` });
        }
        return response(200, [newBuf], { 'content-length': String(newBuf.length) });
      },
    });

    const service = createUpdaterService({
      currentVersion: '1.10.0',
      userDataDir,
      fetch,
      platform: 'win32',
      runSafeShutdown: async () => true,
    });

    await service.checkForUpdates();
    const done = await service.downloadUpdate();
    expect(done.status).toBe('error');
    expect(done.reason).toBe('checksum-mismatch');
    expect(done.checksumVerified).toBe(false);
  });

  it('로컬 기준 파일 블록이 변조된 경우 손상 블록을 재사용하지 않고 전체 다운로드로 폴백한다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, oldBm, newBm, newSha256 } = buildPair(8192, 16);
    const corruptedOld = Buffer.from(oldBuf);
    corruptedOld[0] = corruptedOld[0]! ^ 0xff; // 첫 블록 1바이트 변조
    await seedOldRelease(userDataDir, corruptedOld, oldBm, '1.10.0');

    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, makeReleasePayload(newBuf.length, newBm.length, newSha256)),
      [V111_BLOCKMAP_URL]: () => response(200, [newBm], { 'content-length': String(newBm.length) }),
      [V111_ASSET_URL]: () => response(200, [newBuf], { 'content-length': String(newBuf.length) }),
    });

    const service = createUpdaterService({
      currentVersion: '1.10.0',
      userDataDir,
      fetch,
      platform: 'win32',
      runSafeShutdown: async () => true,
    });

    await service.checkForUpdates();
    const done = await service.downloadUpdate();
    expect(done.status).toBe('downloaded');
    expect(done.differentialUsed).toBe(false);
    expect(done.savedBytes).toBe(0);
    const assembled = await fs.readFile(path.join(userDataDir, 'updates', 'AI-Stro-Setup-1.11.0.exe'));
    expect(assembled.equals(newBuf)).toBe(true);
  });

  it('허용되지 않은 호스트(evil.example.com)의 blockmap URL은 차단되어 요청 0회다', async () => {
    const { oldBuf, newBuf, oldBm, newBm, newSha256 } = buildPair(8192, 16);
    const evilUrl = 'https://evil.example.com/AI-Stro-Setup-1.11.0.exe.blockmap';

    const { fetch, calls } = fakeFetch({
      [API_URL]: () => response(200, makeReleasePayload(newBuf.length, newBm.length, newSha256, evilUrl)),
    });

    const outcome = await fetchLatestRelease({ fetch });
    expect(outcome.kind).toBe('ok');
    if (outcome.kind === 'ok') {
      expect(outcome.release.blockmapAsset).toBeNull();
    }
    expect(calls.some((c) => c.url.includes('evil.example.com'))).toBe(false);

    // downloadWithBlockmap 직접 호출 시에도 UpdateSecurityError 로 요청 0회 차단
    const userDataDir = await makeTempDir();
    const oldPath = path.join(userDataDir, 'old.exe');
    const destPath = path.join(userDataDir, 'dest.exe');
    await fs.writeFile(oldPath, oldBuf);

    const directCalls: string[] = [];
    await expect(
      downloadWithBlockmap({
        fetch: async (url) => {
          directCalls.push(url);
          return response(206, [Buffer.alloc(1)]);
        },
        assetUrl: 'https://evil.example.com/installer.exe',
        oldInstallerPath: oldPath,
        oldBlockmap: parseBlockmap(oldBm),
        newBlockmap: parseBlockmap(newBm),
        destPath,
      }),
    ).rejects.toThrow(UpdateSecurityError);
    expect(directCalls).toHaveLength(0);
    // 위에서 사용한 CDN_URL import 방지 경고 제거 겸 확인
    expect(CDN_URL.startsWith('https://')).toBe(true);
  });

  it('UPD-02: 단일 파일 형식 위반과 128회 초과 Range 요청 계획을 차단/폴백한다', () => {
    const multiFile = Buffer.from(
      JSON.stringify({
        version: '2',
        files: [
          { name: 'a.exe', offset: 0, checksums: ['c1'], sizes: [10] },
          { name: 'b.exe', offset: 10, checksums: ['c2'], sizes: [10] },
        ],
      }),
    );
    expect(() => parseBlockmap(multiFile)).toThrow(UpdateSecurityError);

    // 129개의 비인접 변경 블록 → download operation 129개 > MAX_RANGE_REQUESTS(128) → shouldUseDifferential=false
    const count = (MAX_RANGE_REQUESTS + 1) * 2 + 10;
    const oldChecksums = Array.from({ length: count }, (_, i) => `old-${i}`);
    const newChecksums = Array.from({ length: count }, (_, i) => (i % 2 === 1 && i < (MAX_RANGE_REQUESTS + 1) * 2 ? `new-${i}` : `old-${i}`));
    const sizes = Array(count).fill(10);
    const oldBm = { version: '2' as const, files: [{ name: 'old.exe', offset: 0, checksums: oldChecksums, sizes }] };
    const newBm = { version: '2' as const, files: [{ name: 'new.exe', offset: 0, checksums: newChecksums, sizes }] };
    const plan = planDifferentialBlocks(oldBm, newBm);
    expect(plan.operations.filter((op) => op.kind === 'download').length).toBeGreaterThan(MAX_RANGE_REQUESTS);
    expect(plan.shouldUseDifferential).toBe(false);
  });

  it('UPD-04: 206 응답에 Content-Range가 없거나 total이 불일치하면 invalid-content-range로 폴백한다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, oldBm, newBm } = buildPair(8192, 16);
    const oldPath = path.join(userDataDir, 'old.exe');
    const destMissing = path.join(userDataDir, 'missing-cr.exe');
    const destBadTotal = path.join(userDataDir, 'bad-total.exe');
    await fs.writeFile(oldPath, oldBuf);

    await expect(
      downloadWithBlockmap({
        fetch: async () => response(206, [newBuf.subarray(5 * 8192, 7 * 8192)]),
        assetUrl: V111_ASSET_URL,
        oldInstallerPath: oldPath,
        oldBlockmap: parseBlockmap(oldBm),
        newBlockmap: parseBlockmap(newBm),
        destPath: destMissing,
      }),
    ).rejects.toMatchObject({ fallbackReason: 'invalid-content-range' });

    await expect(
      downloadWithBlockmap({
        fetch: async () =>
          response(206, [newBuf.subarray(5 * 8192, 7 * 8192)], {
            'content-range': `bytes ${5 * 8192}-${7 * 8192 - 1}/${newBuf.length + 1}`,
          }),
        assetUrl: V111_ASSET_URL,
        oldInstallerPath: oldPath,
        oldBlockmap: parseBlockmap(oldBm),
        newBlockmap: parseBlockmap(newBm),
        destPath: destBadTotal,
      }),
    ).rejects.toMatchObject({ fallbackReason: 'invalid-content-range' });
  });

  it('UPD-02: 로컬 기준 .blockmap sidecar가 1 MiB 초과면 안전하게 전체 다운로드로 폴백한다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, newBm, newSha256 } = buildPair(8192, 16);
    const oversizedOldBm = Buffer.alloc(MAX_BLOCKMAP_GZIP_BYTES + 100, 0x41);
    await seedOldRelease(userDataDir, oldBuf, oversizedOldBm, '1.10.0');

    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, makeReleasePayload(newBuf.length, newBm.length, newSha256)),
      [V111_BLOCKMAP_URL]: () => response(200, [newBm], { 'content-length': String(newBm.length) }),
      [V111_ASSET_URL]: () => response(200, [newBuf], { 'content-length': String(newBuf.length) }),
    });

    const service = createUpdaterService({
      currentVersion: '1.10.0',
      userDataDir,
      fetch,
      platform: 'win32',
      runSafeShutdown: async () => true,
    });
    await service.checkForUpdates();
    const done = await service.downloadUpdate();
    expect(done.status).toBe('downloaded');
    expect(done.differentialUsed).toBe(false);
    expect(done.checksumVerified).toBe(true);
  });

  it('UPD-06: 취소 signal이 이미 aborted면 즉시 중단하고 임시 파일을 남기지 않는다', async () => {
    const userDataDir = await makeTempDir();
    const { oldBuf, newBuf, oldBm, newBm } = buildPair(8192, 16);
    const oldPath = path.join(userDataDir, 'old.exe');
    const destPath = path.join(userDataDir, 'aborted.exe');
    await fs.writeFile(oldPath, oldBuf);
    const controller = new AbortController();
    controller.abort();

    await expect(
      downloadWithBlockmap({
        fetch: async () => response(206, [newBuf]),
        assetUrl: V111_ASSET_URL,
        oldInstallerPath: oldPath,
        oldBlockmap: parseBlockmap(oldBm),
        newBlockmap: parseBlockmap(newBm),
        destPath,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    await expect(fs.access(destPath)).rejects.toThrow();
  });

  it('UPD-08: requireChecksum 기본값 true로 체크섬 누락 릴리스는 차단된다', async () => {
    const userDataDir = await makeTempDir();
    const { newBuf, newBm } = buildPair(8192, 16);
    const releaseNoDigest = {
      tag_name: 'v1.11.0',
      html_url: 'https://github.com/hanzo-hufs/AI-Stro/releases/tag/v1.11.0',
      draft: false,
      prerelease: false,
      published_at: '2026-12-20T00:00:00Z',
      body: '체크섬 없음',
      assets: [
        { name: 'AI-Stro-Setup-1.11.0.exe', browser_download_url: V111_ASSET_URL, size: newBuf.length },
      ],
    };

    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, releaseNoDigest),
      [V111_ASSET_URL]: () => response(200, [newBuf], { 'content-length': String(newBuf.length) }),
    });

    const service = createUpdaterService({
      currentVersion: '1.10.0',
      userDataDir,
      fetch,
      platform: 'win32',
      runSafeShutdown: async () => true,
    });
    await service.checkForUpdates();
    const res = await service.downloadUpdate();
    expect(res.status).toBe('error');
    expect(res.reason).toBe('checksum-missing');
  });

  it('UPD-04: DifferentialFallbackError 인스턴스 노출 확인', () => {
    const err = new DifferentialFallbackError('invalid-content-range', 'bad cr');
    expect(err.fallbackReason).toBe('invalid-content-range');
  });
});
