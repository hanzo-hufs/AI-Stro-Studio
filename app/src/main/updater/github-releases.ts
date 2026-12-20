/**
 * TASK-260 REQ-1: GitHub Releases 최신 릴리스 조회 + 보안 경계.
 * - 모든 URL(조회·체크섬·설치파일·리다이렉트 각 단계)은 https + 허용 호스트만 통과한다(SSRF·임의 도메인 차단).
 * - 리다이렉트는 자동으로 따라가지 않고(`redirect: 'manual'`) 한 단계씩 다시 검증한다.
 * - 선택 토큰(AISTRO_UPDATE_TOKEN)은 api.github.com 첫 요청의 읽기 헤더로만 쓰며 상태·로그·파일에 남기지 않는다.
 */
import {
  ALLOWED_HOSTS,
  CHECK_TIMEOUT_MS,
  DEFAULT_REPO,
  INSTALLER_NAME_PATTERN,
  MAX_INSTALLER_BYTES,
  UpdateSecurityError,
  type CheckOutcome,
  type FetchLike,
  type FetchResponseLike,
  type UpdateRelease,
} from './types';
import { normalizeVersion } from './semver';

const MAX_REDIRECTS = 5;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_CHECKSUM_BYTES = 1024 * 1024;
const NOTES_MAX = 4000;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** https + 허용 호스트(정확히 일치) + 계정정보·비표준 포트 없음일 때만 URL 을 돌려준다. 아니면 UpdateSecurityError. */
export function assertAllowedUrl(raw: unknown): URL {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    throw new UpdateSecurityError('unsafe-url', '허용되지 않은 주소라서 사용하지 않았어요.');
  }
  const hostOk = ALLOWED_HOSTS.includes(url.hostname.toLowerCase());
  const portOk = url.port === '' || url.port === '443';
  if (url.protocol !== 'https:' || !hostOk || !portOk || url.username !== '' || url.password !== '') {
    throw new UpdateSecurityError('unsafe-url', '허용되지 않은 주소라서 사용하지 않았어요.');
  }
  return url;
}

export interface SafeFetchOptions {
  readonly fetch: FetchLike;
  readonly headers?: Record<string, string>;
  /** `headers` 의 Authorization 은 첫 요청에만 실리고, 리다이렉트 때는 항상 떼어낸다. */
  readonly signal?: AbortSignal;
}

/** 리다이렉트를 수동으로 따라가며 매 단계 URL 을 검증한다. 최종 응답과 최종 URL 을 돌려준다. */
export async function safeFetch(startUrl: string, { fetch, headers, signal }: SafeFetchOptions): Promise<{ res: FetchResponseLike; url: URL }> {
  let url = assertAllowedUrl(startUrl);
  let currentHeaders = headers ?? {};
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const res = await fetch(url.toString(), { headers: currentHeaders, signal, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (res.body) {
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
      if (!location) throw new UpdateSecurityError('bad-response', '업데이트 서버 응답이 올바르지 않아요.');
      url = assertAllowedUrl(new URL(location, url).toString());
      currentHeaders = stripAuth(currentHeaders); // 다른 호스트로 넘어갈 때 인증 헤더는 절대 따라가지 않는다
      continue;
    }
    return { res, url };
  }
  throw new UpdateSecurityError('bad-response', '업데이트 서버가 주소를 너무 많이 바꿔서 중단했어요.');
}

function stripAuth(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== 'authorization'));
}

async function readLimited(res: FetchResponseLike, maxBytes: number): Promise<string> {
  if (!res.body) {
    throw new UpdateSecurityError('bad-response', '업데이트 서버 응답이 올바르지 않아요.');
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new UpdateSecurityError('too-large', '응답이 너무 커서 사용하지 않았어요.');
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** GitHub 자산 `digest: "sha256:<hex>"` 형식. */
export function sha256FromDigest(digest: unknown): string | null {
  const match = typeof digest === 'string' ? /^sha256:([0-9a-fA-F]{64})$/.exec(digest.trim()) : null;
  return match ? match[1]!.toLowerCase() : null;
}

const GNU_SUM = /^([0-9a-fA-F]{64})[ \t]+\*?(\S+)$/;
const BSD_SUM = /^SHA256[ \t]+\(([^)]+)\)[ \t]*=[ \t]*([0-9a-fA-F]{64})$/i;
const YML_FILE = /^[ \t]*(?:-[ \t]*)?(?:url|path):[ \t]*(?:["']([^"']+)["']|(\S+))[ \t]*$/;
const YML_SHA = /^[ \t]*(?:-[ \t]*)?sha256:[ \t]*["']?([0-9a-fA-F]{64})["']?[ \t]*$/;
const YML_SHA_WINDOW = 16;

function isExactInstallerName(fileName: string): boolean {
  return fileName.length > 0 && !fileName.includes('/') && !fileName.includes('\\') && !fileName.includes('..');
}

/** `<hex>  <name>`, `<hex> *<name>`, `SHA256 (<name>) = <hex>` 줄에서 해당 파일의 해시를 찾는다. 부분 문자열(`evil-…exe`)은 거부. */
export function sha256FromSums(text: string, fileName: string): string | null {
  if (!isExactInstallerName(fileName)) return null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const gnu = GNU_SUM.exec(line);
    if (gnu && gnu[2] === fileName) return gnu[1]!.toLowerCase();
    const bsd = BSD_SUM.exec(line);
    if (bsd && bsd[1] === fileName) return bsd[2]!.toLowerCase();
  }
  return null;
}

/** latest.yml 은 `url`/`path` 값이 파일명과 정확히 같은 항목의 다음 줄들(같은 블록)에 있는 sha256 만 인정한다. */
export function sha256FromLatestYml(text: string, fileName: string): string | null {
  if (!isExactInstallerName(fileName)) return null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const listed = ymlFileName(lines[i] ?? '');
    if (listed !== fileName) continue;
    for (let j = i + 1; j < lines.length && j <= i + YML_SHA_WINDOW; j += 1) {
      const next = lines[j] ?? '';
      if (ymlFileName(next) !== undefined) break;
      const sha = YML_SHA.exec(next);
      if (sha) return sha[1]!.toLowerCase();
    }
  }
  return null;
}

function ymlFileName(line: string): string | undefined {
  const match = YML_FILE.exec(line);
  return match ? (match[1] ?? match[2]) : undefined;
}

/** 릴리스 본문: 파일명과 같은 줄의 해시를 우선, 없으면 `SHA-256: <hex>` 표기. */
export function sha256FromBody(body: string, fileName: string): string | null {
  const bySums = sha256FromSums(body, fileName);
  if (bySums) return bySums;
  const labeled = /SHA-?256[^0-9a-fA-F\n]{0,24}([0-9a-fA-F]{64})/i.exec(body);
  return labeled ? labeled[1]!.toLowerCase() : null;
}

export interface CheckOptions {
  readonly fetch: FetchLike;
  readonly repo?: string;
  readonly token?: string | null;
  readonly timeoutMs?: number;
}

interface RawAsset {
  readonly name?: unknown;
  readonly browser_download_url?: unknown;
  readonly size?: unknown;
  readonly digest?: unknown;
}

/** GitHub Releases `latest` 를 조회해 설치 파일·기대 SHA-256 을 정리한다(다운로드는 하지 않는다). */
export async function fetchLatestRelease({ fetch, repo = DEFAULT_REPO, token, timeoutMs = CHECK_TIMEOUT_MS }: CheckOptions): Promise<CheckOutcome> {
  if (!REPO_PATTERN.test(repo) || repo.includes('..')) {
    return { kind: 'unavailable', status: 'error', reason: 'unsafe-url', message: '업데이트 저장소 설정이 올바르지 않아요.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'AI-Stro-Updater',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res: FetchResponseLike;
    try {
      ({ res } = await safeFetch(`https://api.github.com/repos/${repo}/releases/latest`, { fetch, headers, signal: controller.signal }));
    } catch (error) {
      if (error instanceof UpdateSecurityError) return { kind: 'unavailable', status: 'error', reason: error.reason, message: error.message };
      return { kind: 'unavailable', status: 'not-available', reason: 'offline', message: '인터넷에 연결되지 않았거나 업데이트 서버가 응답하지 않아 확인하지 못했어요.' };
    }
    if (res.status === 404) {
      return { kind: 'unavailable', status: 'not-available', reason: 'no-release', message: '공개된 새 버전을 찾지 못했어요(비공개 저장소이거나 아직 배포 전일 수 있어요).' };
    }
    if (res.status === 401 || res.status === 403) {
      const limited = res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0';
      return limited
        ? { kind: 'unavailable', status: 'not-available', reason: 'rate-limit', message: '업데이트 확인 횟수 한도에 걸렸어요. 잠시 뒤 다시 확인할게요.' }
        : { kind: 'unavailable', status: 'unsupported', reason: 'private-repo', message: '이 저장소는 비공개라 자동 업데이트를 쓸 수 없어요.' };
    }
    if (!res.ok) {
      return { kind: 'unavailable', status: 'not-available', reason: 'http-error', message: '업데이트 서버가 일시적으로 응답하지 못했어요. 나중에 다시 확인할게요.' };
    }

    let data: unknown;
    try {
      data = JSON.parse(await readLimited(res, MAX_JSON_BYTES));
    } catch (error) {
      if (error instanceof UpdateSecurityError) return { kind: 'unavailable', status: 'error', reason: error.reason, message: error.message };
      return { kind: 'unavailable', status: 'not-available', reason: 'bad-response', message: '업데이트 서버 응답을 읽지 못했어요.' };
    }
    return await buildRelease(data, { fetch, token, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function buildRelease(data: unknown, ctx: { fetch: FetchLike; token?: string | null; signal: AbortSignal }): Promise<CheckOutcome> {
  const bad = (message: string): CheckOutcome => ({ kind: 'unavailable', status: 'not-available', reason: 'bad-response', message });
  if (!data || typeof data !== 'object') return bad('업데이트 서버 응답을 읽지 못했어요.');
  const raw = data as Record<string, unknown>;
  if (raw.draft === true || raw.prerelease === true) {
    return { kind: 'unavailable', status: 'not-available', reason: 'no-release', message: '정식 배포된 새 버전이 아직 없어요.' };
  }
  const version = normalizeVersion(raw.tag_name);
  if (!version) return bad('릴리스 버전 표기를 이해하지 못해 건너뛰었어요.');

  const assets: RawAsset[] = Array.isArray(raw.assets) ? (raw.assets as RawAsset[]).filter((a): a is RawAsset => !!a && typeof a === 'object') : [];
  const installerName = `AI-Stro-Setup-${version}.exe`;
  const installer = assets.find((a) => a.name === installerName);
  if (!installer || !INSTALLER_NAME_PATTERN.test(installerName)) {
    return { kind: 'unavailable', status: 'not-available', reason: 'no-installer', message: '새 버전은 있지만 설치 파일이 아직 올라오지 않았어요.' };
  }
  let assetUrl: URL;
  try {
    assetUrl = assertAllowedUrl(installer.browser_download_url);
  } catch (error) {
    const e = error as UpdateSecurityError;
    return { kind: 'unavailable', status: 'error', reason: e.reason, message: e.message };
  }
  const size = typeof installer.size === 'number' && Number.isFinite(installer.size) && installer.size > 0 ? installer.size : 0;
  if (size > MAX_INSTALLER_BYTES) {
    return { kind: 'unavailable', status: 'error', reason: 'too-large', message: '설치 파일이 허용 크기(500MB)를 넘어서 받지 않았어요.' };
  }

  const body = typeof raw.body === 'string' ? raw.body : '';
  let expected = sha256FromDigest(installer.digest);
  if (!expected) expected = await checksumFromAssets(assets, installerName, ctx);
  if (!expected) expected = sha256FromBody(body, installerName);

  const blockmapName = `${installerName}.blockmap`;
  const rawBlockmap = assets.find((a) => a.name === blockmapName);
  let blockmapAsset: { name: string; url: string; size: number } | null = null;
  if (rawBlockmap) {
    try {
      const blockmapUrl = assertAllowedUrl(rawBlockmap.browser_download_url);
      const bmSize = typeof rawBlockmap.size === 'number' && Number.isFinite(rawBlockmap.size) && rawBlockmap.size > 0 ? rawBlockmap.size : 0;
      blockmapAsset = { name: blockmapName, url: blockmapUrl.toString(), size: bmSize };
    } catch {
      blockmapAsset = null;
    }
  }

  const release: UpdateRelease = {
    version,
    tagName: String(raw.tag_name),
    htmlUrl: safeHtmlUrl(raw.html_url),
    notes: body.length > NOTES_MAX ? body.slice(0, NOTES_MAX) + '…' : body,
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : null,
    asset: { name: installerName, url: assetUrl.toString(), size },
    blockmapAsset,
    expectedSha256: expected,
  };
  return { kind: 'ok', release };
}

function safeHtmlUrl(value: unknown): string | null {
  try {
    return assertAllowedUrl(value).toString();
  } catch {
    return null;
  }
}

/** SHA256SUMS.txt → latest.yml 순서로 체크섬 자산을 읽는다. 읽기 실패는 "체크섬 없음"으로 본다(다운로드 단계 정책이 막는다). */
async function checksumFromAssets(assets: readonly RawAsset[], fileName: string, ctx: { fetch: FetchLike; signal: AbortSignal }): Promise<string | null> {
  const candidates: Array<{ match: (n: string) => boolean; parse: (t: string, f: string) => string | null }> = [
    { match: (n) => n.toLowerCase() === 'sha256sums.txt', parse: sha256FromSums },
    { match: (n) => n.toLowerCase() === 'latest.yml', parse: sha256FromLatestYml },
  ];
  for (const { match, parse } of candidates) {
    const asset = assets.find((a) => typeof a.name === 'string' && match(a.name));
    if (!asset) continue;
    try {
      const { res } = await safeFetch(String(asset.browser_download_url), { fetch: ctx.fetch, headers: { 'User-Agent': 'AI-Stro-Updater' }, signal: ctx.signal });
      if (!res.ok) continue;
      const hash = parse(await readLimited(res, MAX_CHECKSUM_BYTES), fileName);
      if (hash) return hash;
    } catch {
      /* 체크섬을 못 읽으면 없는 것으로 취급 */
    }
  }
  return null;
}
