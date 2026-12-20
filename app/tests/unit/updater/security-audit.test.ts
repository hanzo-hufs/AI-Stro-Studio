/** TASK-264: 업데이터 7대 적대적 보안 회귀 (네트워크·실제 .exe 실행 없음). */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertAllowedUrl,
  fetchLatestRelease,
  safeFetch,
  sha256FromBody,
  sha256FromLatestYml,
  sha256FromSums,
} from '../../../src/main/updater/github-releases';
import { createUpdaterService, type UpdaterDeps } from '../../../src/main/updater/service';
import type { FetchResponseLike, SpawnLike, UpdateState } from '../../../src/main/updater/types';
import { API_URL, ASSET_URL, fakeFetch, redirectTo, releaseJson, response, type FakeCall, type Route } from './helpers';

const NAME = 'AI-Stro-Setup-1.5.0.exe';
const EVIL_NAME = `evil-${NAME}`;
const HEX = 'a'.repeat(64);
const HEX2 = 'b'.repeat(64);
const CONTENT = [new Uint8Array(400).fill(7), new Uint8Array(400).fill(8), new Uint8Array(200).fill(9)];
const FILE = Buffer.concat(CONTENT);
const SHA = createHash('sha256').update(FILE).digest('hex');

const BLOCKED_URLS = [
  'https://github.com.',
  'https://github.com./x',
  'https://[::1]/',
  'https://[2606:50c0:8000::153]/x',
  'https://gіthub.com/x',
  'https://github.com%2eevil.com/x',
  'https://xn--gthub-n2e.com/x',
  'https://user:pass@github.com/x',
  'https://github.com:8443/x',
  'https://github.com:80/x',
  'http://github.com/x',
  'https://127.0.0.1/x',
  'https://0.0.0.0/x',
  'https://[::ffff:127.0.0.1]/x',
  'https://169.254.169.254/latest/meta-data',
  'https://api.github.com.evil.com/x',
  'https://objects.githubusercontent.com.evil.com/x',
  'https://release-assets.githubusercontent.com.evil.com/x',
  'https://evilgithub.com/x',
  'https://github.com.evil.com/x',
  'file:///C:/Windows/system32/calc.exe',
];

describe('1. SSRF · URL · 리다이렉트 경계', () => {
  it.each(BLOCKED_URLS)('차단: %s', (url) => {
    expect(() => assertAllowedUrl(url)).toThrowError(/허용되지 않은 주소/);
  });

  it('상대 Location 은 기준 호스트에 묶고, 프로토콜-상대·교차 호스트는 거부한다', async () => {
    const moved = 'https://api.github.com/repos/hanzo-hufs/AI-Stro-Studio/releases/latest-moved';
    const ok = fakeFetch({
      [API_URL]: redirectTo('/repos/hanzo-hufs/AI-Stro-Studio/releases/latest-moved'),
      [moved]: () => response(200, releaseJson({}, { digest: `sha256:${HEX}` })),
    });
    expect((await fetchLatestRelease({ fetch: ok.fetch })).kind).toBe('ok');

    const proto = fakeFetch({ [API_URL]: redirectTo('//evil.example.com/steal') });
    expect(await fetchLatestRelease({ fetch: proto.fetch })).toMatchObject({ status: 'error', reason: 'unsafe-url' });
    expect(proto.calls).toHaveLength(1);

    const cross = fakeFetch({ [API_URL]: redirectTo('https://evil.example.com/steal') });
    expect(await fetchLatestRelease({ fetch: cross.fetch })).toMatchObject({ status: 'error', reason: 'unsafe-url' });
    expect(cross.calls).toHaveLength(1);
  });

  it('리다이렉트마다 Authorization 을 떼고, userinfo Location 은 거부한다', async () => {
    const next = 'https://api.github.com/second';
    const { fetch, calls } = fakeFetch({
      [API_URL]: redirectTo(next),
      [next]: () => response(200, releaseJson({}, { digest: `sha256:${HEX}` })),
    });
    const token = 'ghp_REDIRECTSECRET';
    await fetchLatestRelease({ fetch, token });
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${token}`);
    expect(calls[1]!.headers.Authorization).toBeUndefined();

    const creds = fakeFetch({ [API_URL]: redirectTo('https://user:pass@github.com/x') });
    expect(await fetchLatestRelease({ fetch: creds.fetch })).toMatchObject({ status: 'error', reason: 'unsafe-url' });
    expect(creds.calls).toHaveLength(1);
  });

  it('리다이렉트 한도를 넘기면 루프를 따라가지 않는다', async () => {
    const hops: string[] = [];
    const fetch = async (url: string, init?: { headers?: Record<string, string> }): Promise<FetchResponseLike> => {
      hops.push(url);
      return response(302, '', { location: `https://github.com/loop/${hops.length}` });
    };
    await expect(safeFetch(API_URL, { fetch, headers: { Authorization: 'Bearer x' } })).rejects.toThrow(/너무 많이/);
    expect(hops.length).toBeLessThanOrEqual(7);
    expect(hops[0]).toBe(API_URL);
  });
});

describe('2. 파일명 · 경로 탈출 · 임시 파일 정리', () => {
  it('체크섬 파서는 경로 구분자·.. 가 들어간 이름을 거부한다', () => {
    expect(sha256FromSums(`${HEX}  ..\\${NAME}`, NAME)).toBeNull();
    expect(sha256FromSums(`${HEX}  dir/${NAME}`, `dir/${NAME}`)).toBeNull();
    expect(sha256FromLatestYml(`path: ..\\${NAME}\nsha256: ${HEX}\n`, `..\\${NAME}`)).toBeNull();
  });
});

describe('3. SHA-256 체크섬 검증 우회', () => {
  it('evil- 접두 부분 일치 위장 파일명의 해시를 설치 파일 해시로 쓰지 않는다', () => {
    expect(sha256FromSums(`${HEX2}  ${EVIL_NAME}\n${HEX}  ${NAME}\n`, NAME)).toBe(HEX);
    expect(sha256FromSums(`${HEX2}  ${EVIL_NAME}\n`, NAME)).toBeNull();
    expect(sha256FromSums(`SHA256 (${EVIL_NAME}) = ${HEX2}`, NAME)).toBeNull();
    expect(sha256FromSums(`${HEX2}  ${EVIL_NAME}\nSHA256 (${NAME}) = ${HEX}`, NAME)).toBe(HEX);

    const yml = [`files:`, `  - url: ${EVIL_NAME}`, `    sha256: ${HEX2}`, `  - url: ${NAME}`, `    sha512: ${'c'.repeat(88)}`, ``].join('\n');
    expect(sha256FromLatestYml(yml, NAME)).toBeNull();
    expect(sha256FromLatestYml(`path: ${EVIL_NAME}\nsha256: ${HEX2}\n`, NAME)).toBeNull();
    expect(sha256FromLatestYml(`  - url: "${NAME}"\n    sha256: "${HEX}"\n`, NAME)).toBe(HEX);
  });

  it('64자 미만/초과·대소문자·공백을 엄격히 다루고, 누락은 null(이후 requireChecksum 이 막음)', () => {
    expect(sha256FromSums(`${HEX.slice(0, 63)}  ${NAME}`, NAME)).toBeNull();
    expect(sha256FromSums(`${HEX}a  ${NAME}`, NAME)).toBeNull();
    expect(sha256FromSums(`${HEX.toUpperCase()}  ${NAME}`, NAME)).toBe(HEX);
    expect(sha256FromBody('체크섬 없음', NAME)).toBeNull();
  });

  it('체크섬 자산 URL 이 허용 호스트 밖이면 그 해시를 쓰지 않는다', async () => {
    const json = releaseJson();
    (json.assets as unknown[]).push({
      name: 'SHA256SUMS.txt',
      browser_download_url: 'https://evil.example.com/SHA256SUMS.txt',
      size: 100,
    });
    const { fetch, calls } = fakeFetch({ [API_URL]: () => response(200, json) });
    const out = await fetchLatestRelease({ fetch });
    expect(out.kind === 'ok' && out.release.expectedSha256).toBeNull();
    expect(calls.some((c) => c.url.includes('evil.example.com'))).toBe(false);
  });
});

describe('4. 크기 제한 · DoS · 스트림 중단', () => {
  it('JSON 본문이 2MB 를 넘으면 too-large 로 끊고 설치 파일을 받지 않는다', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024 + 64);
    const { fetch, calls } = fakeFetch({ [API_URL]: () => response(200, big) });
    expect(await fetchLatestRelease({ fetch })).toMatchObject({ status: 'error', reason: 'too-large' });
    expect(calls.some((c) => c.url === ASSET_URL)).toBe(false);
  });

  it('체크섬 파일이 1MB 를 넘으면 그 해시를 버리고 본문으로 넘어간다', async () => {
    const sumsUrl = 'https://github.com/hanzo-hufs/AI-Stro-Studio/releases/download/v1.5.0/SHA256SUMS.txt';
    const json = releaseJson({ body: '' });
    (json.assets as unknown[]).push({ name: 'SHA256SUMS.txt', browser_download_url: sumsUrl, size: 2_000_000 });
    const { fetch } = fakeFetch({
      [API_URL]: () => response(200, json),
      [sumsUrl]: () => response(200, `${'x'.repeat(1024 * 1024 + 8)}\n`),
    });
    const out = await fetchLatestRelease({ fetch });
    expect(out.kind === 'ok' && out.release.expectedSha256).toBeNull();
  });

  it('본문 없는 JSON 응답은 통째로 읽지 않고 bad-response 로 닫는다', async () => {
    const empty: FetchResponseLike = {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({}),
      text: async () => 'x'.repeat(8 * 1024 * 1024),
      body: null,
    };
    const { fetch } = fakeFetch({ [API_URL]: () => empty });
    expect(await fetchLatestRelease({ fetch })).toMatchObject({ status: 'error', reason: 'bad-response' });
  });
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'aistro-sec-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function setup(options: { routes?: Record<string, Route>; assetOverrides?: Record<string, unknown>; deps?: Partial<UpdaterDeps> } = {}) {
  const { fetch, calls } = fakeFetch({
    [API_URL]: () => response(200, releaseJson({}, { digest: `sha256:${SHA}`, size: FILE.length, ...options.assetOverrides })),
    [ASSET_URL]: () => response(200, CONTENT, { 'content-length': String(FILE.length) }),
    ...options.routes,
  });
  const spawn = vi.fn<SpawnLike>(() => ({ unref: vi.fn() }));
  const runSafeShutdown = vi.fn(async () => undefined);
  const onInstallerLaunched = vi.fn();
  const service = createUpdaterService({
    currentVersion: '1.4.0',
    userDataDir: dir,
    fetch,
    spawn,
    runSafeShutdown,
    onInstallerLaunched,
    platform: 'win32',
    token: null,
    ...options.deps,
  });
  return { service, calls, spawn, runSafeShutdown, onInstallerLaunched };
}

const updatesDir = (): string => path.join(dir, 'updates');

describe('4b. Content-Length 위조 · 임시 파일', () => {
  it('작게 신고하고 더 많이 보내면 불완전/초과로 실패하고 .part 를 남기지 않는다', async () => {
    const { service } = setup({
      routes: { [ASSET_URL]: () => response(200, CONTENT, { 'content-length': '50' }) },
    });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'download-failed' });
    expect(readdirSync(updatesDir())).toEqual([]);
  });

  it('상한을 넘는 스트림은 too-large 이고 임시 파일이 없다', async () => {
    const { service } = setup({
      deps: { maxInstallerBytes: 500 },
      routes: { [ASSET_URL]: () => response(200, CONTENT, { 'content-length': '100' }) },
      assetOverrides: { size: 100 },
    });
    await service.checkForUpdates();
    expect(await service.downloadUpdate()).toMatchObject({ status: 'error', reason: 'too-large' });
    expect(existsSync(updatesDir()) ? readdirSync(updatesDir()) : []).toEqual([]);
  });
});

describe('5. 동시성 · 상태 머신 경쟁', () => {
  it('check/download 교차 호출이 latestRelease 를 덮어 잘못된 파일을 설치하지 않는다', async () => {
    const { service, calls } = setup();
    await service.checkForUpdates();
    const downloading = service.downloadUpdate();
    const during = await service.checkForUpdates();
    expect(during.status).toBe('downloading');
    expect((await downloading).status).toBe('downloaded');
    expect(await service.checkForUpdates()).toMatchObject({ status: 'downloaded' });
    expect(calls.filter((c) => c.url === API_URL)).toHaveLength(1);
  });

  it('install 이중 호출은 spawn·안전종료를 한 번만 한다', async () => {
    const { service, spawn, runSafeShutdown } = setup();
    await service.checkForUpdates();
    await service.downloadUpdate();
    const [a, b] = await Promise.all([service.installUpdate(), service.installUpdate()]);
    const oks = [a, b].filter((r) => r.ok);
    expect(oks).toHaveLength(1);
    expect([a, b].filter((r) => !r.ok && r.reason === 'not-ready')).toHaveLength(1);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(runSafeShutdown).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![2]).toMatchObject({ shell: false, detached: true, stdio: 'ignore' });
    expect(spawn.mock.calls[0]![1]).toEqual([]);
  });
});

describe('6. 안전 종료 · spawn 오호출', () => {
  it('runSafeShutdown 실패/거부 시 spawn 을 호출하지 않는다', async () => {
    const cancelled = setup({ deps: { runSafeShutdown: async () => false } });
    await cancelled.service.checkForUpdates();
    await cancelled.service.downloadUpdate();
    expect(await cancelled.service.installUpdate()).toMatchObject({ ok: false, reason: 'shutdown-aborted' });
    expect(cancelled.spawn).not.toHaveBeenCalled();

    const boom = setup({
      deps: {
        runSafeShutdown: async () => {
          throw new Error('shutdown exploded');
        },
      },
    });
    await boom.service.checkForUpdates();
    await boom.service.downloadUpdate();
    expect(await boom.service.installUpdate()).toMatchObject({ ok: false, reason: 'shutdown-aborted' });
    expect(boom.spawn).not.toHaveBeenCalled();
  });

  it('안전 종료 동안 파일이 바뀌면 spawn 직전 재검증이 막고 설치기를 띄우지 않는다', async () => {
    let shutdownRan = false;
    const { service, spawn, onInstallerLaunched } = setup({
      deps: {
        runSafeShutdown: async () => {
          shutdownRan = true;
          writeFileSync(path.join(updatesDir(), NAME), 'swapped-during-shutdown');
        },
      },
    });
    await service.checkForUpdates();
    await service.downloadUpdate();
    expect(await service.installUpdate()).toMatchObject({ ok: false, reason: 'checksum-mismatch' });
    expect(shutdownRan).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
    expect(onInstallerLaunched).not.toHaveBeenCalled();
    expect(existsSync(path.join(updatesDir(), NAME))).toBe(false);
  });

  it("비동기 spawn 'error' 에서는 onInstallerLaunched 를 부르지 않는다", async () => {
    const spawn: SpawnLike = () => {
      const child = new EventEmitter() as EventEmitter & { unref: () => void };
      child.unref = vi.fn();
      queueMicrotask(() => child.emit('error', new Error('ENOENT')));
      return child;
    };
    const { service, onInstallerLaunched } = setup({ deps: { spawn } });
    await service.checkForUpdates();
    await service.downloadUpdate();
    expect(await service.installUpdate()).toMatchObject({ ok: false, reason: 'spawn-failed' });
    expect(onInstallerLaunched).not.toHaveBeenCalled();
    expect(service.getState()).toMatchObject({ status: 'error', reason: 'spawn-failed' });
  });
});

describe('7. 민감 정보 · 내부 경로 비노출', () => {
  it('오류 메시지·상태에 토큰·절대 경로·스택이 없다', async () => {
    const token = 'ghp_LEAKME_DO_NOT_PRINT';
    const secretPath = 'C:\\Users\\admin\\AppData\\Roaming\\AI-Stro\\updates\\secret.exe';
    const { service, calls } = setup({
      deps: { token },
      routes: {
        [ASSET_URL]: () => {
          throw new Error(`fetch failed token=${token} path=${secretPath}\n    at download (${secretPath}:1:1)`);
        },
      },
    });
    const states: UpdateState[] = [];
    service.onChange((s) => states.push({ ...s }));
    await service.checkForUpdates();
    const down = await service.downloadUpdate();
    expect(down.status).toBe('error');
    const blob = JSON.stringify({ state: service.getState(), states, down });
    expect(blob).not.toContain(token);
    expect(blob).not.toContain('C:\\Users\\');
    expect(blob).not.toContain(secretPath);
    expect(blob).not.toContain('at download');
    expect(down.message).not.toMatch(/[A-Za-z]:\\/);
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${token}`);
    for (const call of calls.slice(1) as FakeCall[]) expect(call.headers.Authorization).toBeUndefined();
  });
});
