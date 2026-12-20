/** TASK-260 시험 보조: 가짜 fetch / 응답 만들기 (네트워크·실제 설치기 호출 없음). */
import type { FetchLike, FetchResponseLike } from '../../../src/main/updater/types';

export interface FakeCall {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly redirect: string | undefined;
}

/** getReader() 를 가진 body 객체. */
export function bodyOf(chunks: readonly Uint8Array[]): NonNullable<FetchResponseLike['body']> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return stream as unknown as NonNullable<FetchResponseLike['body']>;
}

export function response(status: number, content: string | object | readonly Uint8Array[] = '', headers: Record<string, string> = {}): FetchResponseLike {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const isChunks = Array.isArray(content);
  const text = isChunks ? '' : typeof content === 'string' ? content : JSON.stringify(content);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(text),
    text: async () => text,
    body: isChunks ? bodyOf(content as readonly Uint8Array[]) : bodyOf([new TextEncoder().encode(text)]),
  };
}

export type Route = (call: FakeCall, init: { signal?: AbortSignal }) => FetchResponseLike | Promise<FetchResponseLike>;

/** URL 문자열(정확히 일치) → 응답 라우터. 등록 안 된 URL 은 시험 실패로 이어지도록 throw. */
export function fakeFetch(routes: Record<string, Route>): { fetch: FetchLike; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call: FakeCall = { url, headers: { ...(init?.headers ?? {}) }, redirect: init?.redirect };
    calls.push(call);
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch: ${url}`);
    return route(call, { signal: init?.signal });
  };
  return { fetch, calls };
}

export function redirectTo(location: string): Route {
  return () => response(302, '', { location });
}

export const API_URL = 'https://api.github.com/repos/hanzo-hufs/AI-Stro-Studio/releases/latest';
export const ASSET_URL = 'https://github.com/hanzo-hufs/AI-Stro-Studio/releases/download/v1.5.0/AI-Stro-Setup-1.5.0.exe';
export const CDN_URL = 'https://release-assets.githubusercontent.com/github-production-release-asset/abc/AI-Stro-Setup-1.5.0.exe';

export function releaseJson(overrides: Record<string, unknown> = {}, assetOverrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: 'v1.5.0',
    html_url: 'https://github.com/hanzo-hufs/AI-Stro-Studio/releases/tag/v1.5.0',
    draft: false,
    prerelease: false,
    published_at: '2026-12-20T00:00:00Z',
    body: '새 기능 안내',
    assets: [{ name: 'AI-Stro-Setup-1.5.0.exe', browser_download_url: ASSET_URL, size: 1000, ...assetOverrides }],
    ...overrides,
  };
}
