/** TASK-260 REQ-1: GitHub Releases 조회·보안 경계·체크섬 추출 (app/src/main/updater/github-releases.ts). */
import { describe, expect, it } from 'vitest';
import {
  assertAllowedUrl,
  fetchLatestRelease,
  sha256FromBody,
  sha256FromDigest,
  sha256FromLatestYml,
  sha256FromSums,
} from '../../../src/main/updater/github-releases';
import { API_URL, ASSET_URL, CDN_URL, fakeFetch, redirectTo, releaseJson, response } from './helpers';

const HEX = 'a'.repeat(64);
const HEX2 = 'b'.repeat(64);
const NAME = 'AI-Stro-Setup-1.5.0.exe';

describe('assertAllowedUrl (SSRF·비-HTTPS·임의 도메인 차단)', () => {
  it.each([
    'https://api.github.com/repos/a/b/releases/latest',
    'https://github.com/a/b/releases/download/v1/x.exe',
    'https://objects.githubusercontent.com/x',
    'https://release-assets.githubusercontent.com/x',
    'https://GitHub.com/a/b',
  ])('허용: %s', (url) => {
    expect(assertAllowedUrl(url).protocol).toBe('https:');
  });

  it.each([
    'http://github.com/a/b',
    'https://evil.com/github.com',
    'https://github.com.evil.com/x',
    'https://evilgithub.com/x',
    'https://sub.github.com/x',
    'https://raw.githubusercontent.com/x',
    'https://github.com@evil.com/x',
    'https://user:pw@github.com/x',
    'https://github.com:8443/x',
    'https://127.0.0.1/x',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/x',
    'file:///C:/Windows/system32/calc.exe',
    'ftp://github.com/x',
    'javascript:alert(1)',
    'not a url',
    '',
  ])('차단: %s', (url) => {
    expect(() => assertAllowedUrl(url)).toThrowError(/허용되지 않은 주소/);
  });

  it('문자열이 아닌 값도 차단한다', () => {
    expect(() => assertAllowedUrl(undefined)).toThrow();
    expect(() => assertAllowedUrl(null)).toThrow();
  });
});

describe('SHA-256 추출', () => {
  it('자산 digest', () => {
    expect(sha256FromDigest(`sha256:${HEX.toUpperCase()}`)).toBe(HEX);
    expect(sha256FromDigest('sha1:abc')).toBeNull();
    expect(sha256FromDigest(undefined)).toBeNull();
  });

  it('SHA256SUMS 형식(공백 2칸/별표/BSD)에서 해당 파일만 고른다', () => {
    expect(sha256FromSums(`${HEX2}  other.exe\n${HEX}  ${NAME}\n`, NAME)).toBe(HEX);
    expect(sha256FromSums(`${HEX} *${NAME}`, NAME)).toBe(HEX);
    expect(sha256FromSums(`SHA256 (${NAME}) = ${HEX}`, NAME)).toBe(HEX);
    expect(sha256FromSums(`${HEX}  other.exe`, NAME)).toBeNull();
  });

  it('latest.yml 은 sha256 키가 있고 파일명이 언급될 때만 인정(sha512 만 있으면 null)', () => {
    expect(sha256FromLatestYml(`path: ${NAME}\nsha256: ${HEX}\n`, NAME)).toBe(HEX);
    expect(sha256FromLatestYml(`path: ${NAME}\nsha512: ${'c'.repeat(88)}\n`, NAME)).toBeNull();
    expect(sha256FromLatestYml(`path: x.exe\nsha256: ${HEX}\n`, NAME)).toBeNull();
  });

  it('릴리스 본문: 파일명 줄 우선, 없으면 SHA-256 표기', () => {
    expect(sha256FromBody(`설치판\n${HEX}  ${NAME}`, NAME)).toBe(HEX);
    expect(sha256FromBody(`**SHA-256:** \`${HEX2}\``, NAME)).toBe(HEX2);
    expect(sha256FromBody('체크섬 없음', NAME)).toBeNull();
  });
});

describe('fetchLatestRelease', () => {
  it('정상 릴리스: 설치 파일·digest 체크섬을 정리하고 다운로드는 하지 않는다', async () => {
    const { fetch, calls } = fakeFetch({ [API_URL]: () => response(200, releaseJson({}, { digest: `sha256:${HEX}` })) });
    const out = await fetchLatestRelease({ fetch });
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(out.release).toMatchObject({ version: '1.5.0', tagName: 'v1.5.0', expectedSha256: HEX, asset: { name: NAME, url: ASSET_URL, size: 1000 } });
    expect(calls.map((c) => c.url)).toEqual([API_URL]);
    expect(calls[0]!.redirect).toBe('manual');
  });

  it('SHA256SUMS.txt 자산(리다이렉트 포함)에서 체크섬을 읽는다', async () => {
    const sumsUrl = 'https://github.com/hanzo-hufs/AI-Stro-Studio/releases/download/v1.5.0/SHA256SUMS.txt';
    const json = releaseJson();
    (json.assets as unknown[]).push({ name: 'SHA256SUMS.txt', browser_download_url: sumsUrl, size: 100 });
    const { fetch, calls } = fakeFetch({
      [API_URL]: () => response(200, json),
      [sumsUrl]: redirectTo('https://objects.githubusercontent.com/sums'),
      'https://objects.githubusercontent.com/sums': () => response(200, `${HEX}  ${NAME}\n`),
    });
    const out = await fetchLatestRelease({ fetch });
    expect(out.kind === 'ok' && out.release.expectedSha256).toBe(HEX);
    expect(calls.some((c) => c.url === ASSET_URL)).toBe(false); // 설치 파일 자체는 받지 않는다
  });

  it('체크섬 자산이 없으면 릴리스 본문에서, 거기도 없으면 null', async () => {
    const a = fakeFetch({ [API_URL]: () => response(200, releaseJson({ body: `SHA-256: ${HEX}` })) });
    const outA = await fetchLatestRelease({ fetch: a.fetch });
    expect(outA.kind === 'ok' && outA.release.expectedSha256).toBe(HEX);
    const b = fakeFetch({ [API_URL]: () => response(200, releaseJson()) });
    const outB = await fetchLatestRelease({ fetch: b.fetch });
    expect(outB.kind === 'ok' && outB.release.expectedSha256).toBeNull();
  });

  it('404 는 크래시 없이 not-available(no-release)', async () => {
    const { fetch } = fakeFetch({ [API_URL]: () => response(404, { message: 'Not Found' }) });
    expect(await fetchLatestRelease({ fetch })).toMatchObject({ kind: 'unavailable', status: 'not-available', reason: 'no-release' });
  });

  it('401/403(비공개) 는 unsupported, 403+rate limit 은 not-available(rate-limit)', async () => {
    const r401 = fakeFetch({ [API_URL]: () => response(401, {}) });
    expect(await fetchLatestRelease({ fetch: r401.fetch })).toMatchObject({ status: 'unsupported', reason: 'private-repo' });
    const r403 = fakeFetch({ [API_URL]: () => response(403, {}) });
    expect(await fetchLatestRelease({ fetch: r403.fetch })).toMatchObject({ status: 'unsupported', reason: 'private-repo' });
    const limited = fakeFetch({ [API_URL]: () => response(403, {}, { 'x-ratelimit-remaining': '0' }) });
    expect(await fetchLatestRelease({ fetch: limited.fetch })).toMatchObject({ status: 'not-available', reason: 'rate-limit' });
  });

  it('5xx 와 오프라인(네트워크 오류)은 not-available 로 조용히 처리', async () => {
    const s500 = fakeFetch({ [API_URL]: () => response(503, '') });
    expect(await fetchLatestRelease({ fetch: s500.fetch })).toMatchObject({ status: 'not-available', reason: 'http-error' });
    const offline = fakeFetch({
      [API_URL]: () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(await fetchLatestRelease({ fetch: offline.fetch })).toMatchObject({ status: 'not-available', reason: 'offline' });
  });

  it('응답이 멈추면 타임아웃(AbortSignal)으로 끊고 offline 처리', async () => {
    const { fetch } = fakeFetch({
      [API_URL]: (_c, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    });
    expect(await fetchLatestRelease({ fetch, timeoutMs: 20 })).toMatchObject({ status: 'not-available', reason: 'offline' });
  });

  it('깨진 JSON·프리릴리스·초안·잘못된 태그·설치 파일 없음은 모두 not-available', async () => {
    const cases: Array<[string, () => ReturnType<typeof response>, string]> = [
      ['깨진 JSON', () => response(200, '{not json'), 'bad-response'],
      ['프리릴리스', () => response(200, releaseJson({ prerelease: true })), 'no-release'],
      ['초안', () => response(200, releaseJson({ draft: true })), 'no-release'],
      ['프리릴리스 태그', () => response(200, releaseJson({ tag_name: 'v1.6.0-beta.1' })), 'bad-response'],
      ['경로 탐색 태그', () => response(200, releaseJson({ tag_name: '../../1.5.0' })), 'bad-response'],
      ['설치 파일 없음', () => response(200, releaseJson({ assets: [{ name: 'notes.txt', browser_download_url: ASSET_URL, size: 1 }] })), 'no-installer'],
      ['배열 응답', () => response(200, []), 'bad-response'],
    ];
    for (const [label, route, reason] of cases) {
      const { fetch } = fakeFetch({ [API_URL]: route });
      const out = await fetchLatestRelease({ fetch });
      expect(out, label).toMatchObject({ kind: 'unavailable', status: 'not-available', reason });
    }
  });

  it('설치 파일 URL 이 허용 호스트 밖이면 error(unsafe-url)', async () => {
    for (const url of ['https://evil.example.com/AI-Stro-Setup-1.5.0.exe', 'http://github.com/x.exe', 'https://127.0.0.1/x.exe']) {
      const { fetch } = fakeFetch({ [API_URL]: () => response(200, releaseJson({}, { browser_download_url: url })) });
      expect(await fetchLatestRelease({ fetch }), url).toMatchObject({ kind: 'unavailable', status: 'error', reason: 'unsafe-url' });
    }
  });

  it('API 가 허용 호스트 밖으로 리다이렉트하면 따라가지 않고 error', async () => {
    const { fetch, calls } = fakeFetch({ [API_URL]: redirectTo('https://evil.example.com/steal') });
    expect(await fetchLatestRelease({ fetch })).toMatchObject({ status: 'error', reason: 'unsafe-url' });
    expect(calls).toHaveLength(1);
  });

  it('500MB 를 넘는 자산은 error(too-large)', async () => {
    const { fetch } = fakeFetch({ [API_URL]: () => response(200, releaseJson({}, { size: 600 * 1024 * 1024 })) });
    expect(await fetchLatestRelease({ fetch })).toMatchObject({ status: 'error', reason: 'too-large' });
  });

  it('토큰은 api.github.com 첫 요청 헤더로만 가고, 리다이렉트·결과 어디에도 남지 않는다', async () => {
    const token = 'ghp_SUPERSECRET123';
    const sumsUrl = 'https://github.com/hanzo-hufs/AI-Stro-Studio/releases/download/v1.5.0/SHA256SUMS.txt';
    const json = releaseJson();
    (json.assets as unknown[]).push({ name: 'SHA256SUMS.txt', browser_download_url: sumsUrl, size: 100 });
    const { fetch, calls } = fakeFetch({
      [API_URL]: () => response(200, json),
      [sumsUrl]: redirectTo('https://objects.githubusercontent.com/sums'),
      'https://objects.githubusercontent.com/sums': () => response(200, `${HEX}  ${NAME}`),
    });
    const out = await fetchLatestRelease({ fetch, token });
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${token}`);
    for (const call of calls.slice(1)) expect(call.headers.Authorization).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain(token);
  });

  it('저장소 이름이 이상하면 요청 없이 error', async () => {
    const { fetch, calls } = fakeFetch({});
    for (const repo of ['evil', 'a/b/c', '../x', 'a/..', 'a b/c']) {
      expect(await fetchLatestRelease({ fetch, repo }), repo).toMatchObject({ status: 'error', reason: 'unsafe-url' });
    }
    expect(calls).toHaveLength(0);
  });

  it('CDN 도메인(release-assets)으로의 리다이렉트는 허용', async () => {
    const { fetch } = fakeFetch({ [API_URL]: () => response(200, releaseJson({}, { digest: `sha256:${HEX}` })), [ASSET_URL]: redirectTo(CDN_URL) });
    expect((await fetchLatestRelease({ fetch })).kind).toBe('ok');
  });
});
