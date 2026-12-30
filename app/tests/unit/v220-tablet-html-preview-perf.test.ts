/**
 * TASK-595 · REQ-3: 태블릿·모바일 HTML 프리뷰 로딩 최적화 TDD
 * - 병렬 인라인 로딩(고정 동시성 워커 풀)
 * - 세션 인메모리 캐시(LRU 48, 디렉터리별 키 분리)
 * - 진행 콜백(onProgress)
 * - 자산 타임아웃/reject 내성
 * - 보안 경계 유지
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearInlineAssetCache,
  inlineLocalHtmlAssets,
} from '../../src/renderer/tablet/tablet-preview';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function buildHtml(count: number): string {
  return Array.from({ length: count }, (_, i) => `<img src="./img_${i + 1}.png" />`).join('\n');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('inlineLocalHtmlAssets — 병렬 로딩·캐시·타임아웃·진행률 (TASK-595)', () => {
  beforeEach(() => {
    clearInlineAssetCache();
  });

  // ── REQ-1 / REQ-3-1: 병렬 로딩 ─────────────────────────────────────────────
  it('10개 상대 이미지를 지정 concurrency(4) 동시성으로 병렬 로딩한다', async () => {
    let active = 0;
    let maxActive = 0;
    const readFile = vi.fn(async (_relPath: string): Promise<Uint8Array | null> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(10);
      active -= 1;
      return PNG_BYTES;
    });

    const result = await inlineLocalHtmlAssets(buildHtml(10), '/docs/a/index.html', readFile, { concurrency: 4 });

    expect(readFile).toHaveBeenCalledTimes(10);
    expect(maxActive).toBe(4);
    expect(result.match(/data:image\/png;base64,/g)?.length).toBe(10);
    expect(result).not.toContain('./img_1.png');
    expect(result).not.toContain('./img_10.png');
  });

  it('concurrency 미지정 시 기본 6동시 요청을 활용한다', async () => {
    let active = 0;
    let maxActive = 0;
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(10);
      active -= 1;
      return PNG_BYTES;
    });

    await inlineLocalHtmlAssets(buildHtml(10), '/docs/a/index.html', readFile);

    expect(maxActive).toBe(6);
  });

  it('concurrency 는 1~12 범위로 클램프된다', async () => {
    let active = 0;
    let maxActive = 0;
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(5);
      active -= 1;
      return PNG_BYTES;
    });

    await inlineLocalHtmlAssets(buildHtml(5), '/docs/clamp-low.html', readFile, { concurrency: 0 });
    expect(maxActive).toBe(1);

    clearInlineAssetCache();
    active = 0;
    maxActive = 0;
    await inlineLocalHtmlAssets(buildHtml(20), '/docs/clamp-high.html', readFile, { concurrency: 999 });
    expect(maxActive).toBe(12);
  });

  it('기존 3인자 시그니처는 100% 하위 호환된다', async () => {
    const readFile = async (relPath: string): Promise<Uint8Array | null> =>
      relPath === 'legacy.png' ? PNG_BYTES : null;
    const result = await inlineLocalHtmlAssets('<img src="./legacy.png" />', '/docs/legacy.html', readFile);
    expect(result).toContain('data:image/png;base64,');
    expect(result).not.toContain('./legacy.png');
  });

  // ── REQ-2 / REQ-3-2: 세션 캐시 ─────────────────────────────────────────────
  it('동일 HTML 재호출 시 캐시 적중으로 readFile 추가 호출이 0건이다', async () => {
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => PNG_BYTES);
    const html = '<img src="./a.png" /><img src="./b.png" />';

    const first = await inlineLocalHtmlAssets(html, '/docs/cache/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(first).toContain('data:image/png;base64,');

    readFile.mockClear();
    const second = await inlineLocalHtmlAssets(html, '/docs/cache/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(0);
    expect(second).toBe(first);
  });

  it('다른 디렉터리의 동명 이미지는 별도 키로 분리된다', async () => {
    const readFile = vi.fn(async (relPath: string): Promise<Uint8Array | null> =>
      relPath === 'index.png' ? PNG_BYTES : null);

    await inlineLocalHtmlAssets('<img src="./index.png" />', '/docs/dirA/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(1);

    await inlineLocalHtmlAssets('<img src="./index.png" />', '/docs/dirA/other.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(1);

    await inlineLocalHtmlAssets('<img src="./index.png" />', '/docs/dirB/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(2);
  });

  it('clearInlineAssetCache() 후 재호출 시 다시 조회한다', async () => {
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => PNG_BYTES);
    const html = '<img src="./x.png" />';

    await inlineLocalHtmlAssets(html, '/docs/clear/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(1);

    clearInlineAssetCache();
    await inlineLocalHtmlAssets(html, '/docs/clear/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(2);
  });

  it('useCache:false 는 캐시를 읽지도 쓰지도 않는다', async () => {
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => PNG_BYTES);
    const html = '<img src="./nocache.png" />';

    await inlineLocalHtmlAssets(html, '/docs/nocache/index.html', readFile, { useCache: false });
    await inlineLocalHtmlAssets(html, '/docs/nocache/index.html', readFile, { useCache: false });
    expect(readFile).toHaveBeenCalledTimes(2);

    // 캐시에 저장되지 않았으므로 이후 캐시 사용 호출도 조회한다
    await inlineLocalHtmlAssets(html, '/docs/nocache/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(3);
  });

  it('실패(null/예외/타임아웃/용량 초과) 건은 캐시하지 않는다', async () => {
    let call = 0;
    const readFile = vi.fn(async (relPath: string): Promise<Uint8Array | null> => {
      call += 1;
      if (relPath === 'null.png') return null;
      if (relPath === 'reject.png') throw new Error('boom');
      if (relPath === 'big.png') return new Uint8Array(3 * 1024 * 1024 + 1);
      if (relPath === 'hang.png') return call > 10 ? PNG_BYTES : new Promise<null>(() => undefined);
      return PNG_BYTES;
    });
    const html = '<img src="./null.png" /><img src="./reject.png" /><img src="./big.png" /><img src="./hang.png" />';

    await inlineLocalHtmlAssets(html, '/docs/fail/index.html', readFile, { assetTimeoutMs: 20 });
    expect(readFile).toHaveBeenCalledTimes(4);

    await inlineLocalHtmlAssets(html, '/docs/fail/index.html', readFile, { assetTimeoutMs: 20 });
    expect(readFile).toHaveBeenCalledTimes(8);
  });

  it('캐시 상한 48개를 초과하면 오래된 항목부터 제거된다(LRU)', async () => {
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => PNG_BYTES);
    // 서로 다른 디렉터리 49개로 49개 키 생성
    for (let i = 0; i < 49; i += 1) {
      await inlineLocalHtmlAssets('<img src="./k.png" />', `/docs/lru-${i}/index.html`, readFile);
    }
    expect(readFile).toHaveBeenCalledTimes(49);

    // 첫 항목은 제거되었으므로 다시 조회
    await inlineLocalHtmlAssets('<img src="./k.png" />', '/docs/lru-0/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(50);

    // 최근 항목은 캐시 적중
    await inlineLocalHtmlAssets('<img src="./k.png" />', '/docs/lru-48/index.html', readFile);
    expect(readFile).toHaveBeenCalledTimes(50);
  });

  // ── REQ-1 / REQ-3-3: onProgress ────────────────────────────────────────────
  it('onProgress(loaded, total)가 1..total 순으로 총 total회 호출된다', async () => {
    const events: Array<[number, number]> = [];
    const readFile = async (): Promise<Uint8Array | null> => {
      await delay(2);
      return PNG_BYTES;
    };

    await inlineLocalHtmlAssets(buildHtml(10), '/docs/progress/index.html', readFile, {
      concurrency: 4,
      onProgress: (loaded, total) => events.push([loaded, total]),
    });

    expect(events).toHaveLength(10);
    expect(events.map(([loaded]) => loaded)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(events.every(([, total]) => total === 10)).toBe(true);
  });

  // ── REQ-1 / REQ-2 / REQ-3-4: 타임아웃·reject 내성 ─────────────────────────
  it('1개 이미지가 reject되어도 나머지는 정상 치환되고 멈추지 않는다', async () => {
    const readFile = async (relPath: string): Promise<Uint8Array | null> => {
      await delay(5);
      if (relPath === 'broken.png') throw new Error('read error');
      return PNG_BYTES;
    };
    const html = '<img src="./ok1.png" /><img src="./broken.png" /><img src="./ok2.png" />';

    const result = await inlineLocalHtmlAssets(html, '/docs/reject/index.html', readFile);

    expect(result).toContain('data:image/png;base64,');
    expect(result).toContain('./broken.png');
    expect(result).not.toContain('./ok1.png');
    expect(result).not.toContain('./ok2.png');
    // 성공 2건만 data URL
    expect(result.match(/data:image\/png;base64,/g)?.length).toBe(2);
  });

  it('1개 이미지가 타임아웃되어도 나머지는 정상 치환되고 전체 로딩이 멈추지 않는다', async () => {
    const readFile = async (relPath: string): Promise<Uint8Array | null> => {
      if (relPath === 'hang.png') return new Promise<Uint8Array | null>(() => undefined);
      await delay(5);
      return PNG_BYTES;
    };
    const html = '<img src="./ok1.png" /><img src="./hang.png" /><img src="./ok2.png" />';

    const startedAt = Date.now();
    const result = await inlineLocalHtmlAssets(html, '/docs/timeout/index.html', readFile, {
      assetTimeoutMs: 30,
    });
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(2000);
    expect(result).toContain('./hang.png');
    expect(result).not.toContain('./ok1.png');
    expect(result).not.toContain('./ok2.png');
    expect(result.match(/data:image\/png;base64,/g)?.length).toBe(2);
  });

  it('타임아웃 성공 건에서도 타이머가 정리되어 프로세스가 지연 종료되지 않는다', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const readFile = async (): Promise<Uint8Array | null> => PNG_BYTES;
    await inlineLocalHtmlAssets('<img src="./fast.png" />', '/docs/fast/index.html', readFile, {
      assetTimeoutMs: 5000,
    });
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  // ── REQ-1 / REQ-3-5: 보안 경계 유지 ───────────────────────────────────────
  it('보안 차단 대상(.. 탈출·절대 경로·http(s)·data:)은 치환하지 않고 readFile도 호출하지 않는다', async () => {
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => PNG_BYTES);
    const html = [
      '<img src="../secret.png" />',
      '<img src="/etc/a.png" />',
      '<img src="https://evil.example.com/x.png" />',
      '<img src="http://evil.example.com/y.png" />',
      '<img src="data:image/png;base64,AAAA.png" />',
    ].join('\n');

    const result = await inlineLocalHtmlAssets(html, '/docs/security/index.html', readFile);

    expect(readFile).not.toHaveBeenCalled();
    expect(result).toBe(html);
  });

  it('MAX_INLINE_ASSETS(24) 초과분은 인라인하지 않는다', async () => {
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => PNG_BYTES);
    const result = await inlineLocalHtmlAssets(buildHtml(30), '/docs/max/index.html', readFile);

    expect(readFile).toHaveBeenCalledTimes(24);
    expect(result.match(/data:image\/png;base64,/g)?.length).toBe(24);
    expect(result).toContain('./img_25.png');
    expect(result).toContain('./img_30.png');
  });

  it('MAX_ASSET_BYTES(3MiB) 초과 자산은 건너뛴다', async () => {
    const big = new Uint8Array(3 * 1024 * 1024 + 1);
    const ok = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const readFile = async (relPath: string): Promise<Uint8Array | null> =>
      relPath === 'big.png' ? big : ok;
    const html = '<img src="./big.png" /><img src="./small.png" />';

    const result = await inlineLocalHtmlAssets(html, '/docs/size/index.html', readFile);

    expect(result).toContain('./big.png');
    expect(result).not.toContain('./small.png');
    expect(result.match(/data:image\/png;base64,/g)?.length).toBe(1);
  });

  it('8KB 이상 자산도 청크 base64 인코딩으로 원본 바이트와 일치한다', async () => {
    const size = 20000; // 8192 청크 경계 초과
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) bytes[i] = i % 251;
    const expected = Buffer.from(bytes).toString('base64');
    const readFile = async (): Promise<Uint8Array | null> => bytes;

    const result = await inlineLocalHtmlAssets('<img src="./chunk.png" />', '/docs/chunk/index.html', readFile);

    expect(result).toContain(`data:image/png;base64,${expected}`);
  });

  it('인라인할 이미지가 없으면 원본 HTML을 그대로 반환한다', async () => {
    const readFile = vi.fn(async (): Promise<Uint8Array | null> => PNG_BYTES);
    const onProgress = vi.fn();
    const html = '<p>no images</p>';

    const result = await inlineLocalHtmlAssets(html, '/docs/empty/index.html', readFile, { onProgress });

    expect(result).toBe(html);
    expect(readFile).not.toHaveBeenCalled();
    expect(onProgress).not.toHaveBeenCalled();
  });
});
