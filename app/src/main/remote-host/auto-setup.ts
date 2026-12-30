import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GIST_FILENAME } from './gist-directory';
import {
  defaultExecFile, MAX_CLOUDFLARED_BINARY_BYTES, probeCloudflaredBinary, probeGhCli, verifyCloudflaredFile,
  type GhCliOptions,
} from './prerequisites';

const ASSET = 'cloudflared-windows-amd64.exe';
const RELEASE_PATH = '/cloudflare/cloudflared/releases/';
const DOWNLOAD_URL = 'https://github.com' + RELEASE_PATH + 'latest/download/' + ASSET;
const ASSET_HOSTS = new Set(['objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const GIST_ID = /^[a-f0-9]{1,64}$/i;

export function managedCloudflaredPath(userDataDir: string): string {
  return path.join(userDataDir, 'tools', 'cloudflared', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
}

interface InstallCloudflaredOptions {
  readonly userDataDir: string;
  readonly fetchImpl?: typeof fetch;
  readonly fs?: Pick<typeof import('node:fs/promises'), 'mkdir' | 'mkdtemp' | 'rename' | 'rm' | 'writeFile'>;
  readonly verify?: typeof probeCloudflaredBinary;
  readonly expectedSha256?: string;
  readonly signal?: AbortSignal;
}

export async function installCloudflaredBinary(options: InstallCloudflaredOptions) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    return { ok: false, installed: false, version: null, binaryPath: null, reason: 'cloudflared-unsupported-platform' };
  }
  const binaryPath = managedCloudflaredPath(options.userDataDir);
  const directory = path.dirname(binaryPath);
  const fs = options.fs ?? { mkdir, mkdtemp, rename, rm, writeFile };
  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = AbortSignal.timeout(60_000);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  let temp: string | undefined;
  let detail = 'cloudflared-download-failed';
  try {
    let url = new URL(DOWNLOAD_URL);
    let response: Response;
    for (let redirects = 0; ; redirects++) {
      const officialRelease = url.hostname === 'github.com'
        && url.pathname.startsWith(RELEASE_PATH) && url.pathname.endsWith('/' + ASSET);
      if (url.protocol !== 'https:' || url.username || url.password || url.port
        || (!officialRelease && !ASSET_HOSTS.has(url.hostname))) {
        detail = 'cloudflared-download-url-blocked';
        throw new Error();
      }
      response = await fetchImpl(url.href, { redirect: 'manual', credentials: 'omit', signal });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects >= 5) {
        detail = 'cloudflared-download-redirect-limit';
        throw new Error();
      }
      url = new URL(location, url);
    }
    if (response.status !== 200 || !response.body) {
      detail = response.status === 200 ? 'cloudflared-download-empty' : `http-${response.status}`;
      throw new Error();
    }
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_CLOUDFLARED_BINARY_BYTES) {
          detail = 'cloudflared-download-too-large';
          throw new Error();
        }
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    if (size === 0) { detail = 'cloudflared-download-empty'; throw new Error(); }
    signal.throwIfAborted();
    detail = 'cloudflared-file-write-failed';
    await fs.mkdir(directory, { recursive: true });
    temp = await fs.mkdtemp(path.join(directory, '.install-'));
    const staged = path.join(temp, ASSET);
    await fs.writeFile(staged, Buffer.concat(chunks, size), { flag: 'wx' });
    detail = 'cloudflared-integrity-check-failed';
    if (!await verifyCloudflaredFile(staged, options.expectedSha256)) throw new Error();
    signal.throwIfAborted();
    detail = 'cloudflared-verification-failed';
    const verified = await (options.verify ?? probeCloudflaredBinary)({ binaryPath: staged });
    if (!verified.installed) throw new Error();
    signal.throwIfAborted();
    detail = 'cloudflared-file-publish-failed';
    await fs.rename(staged, binaryPath);
    return { ok: true, installed: true, version: verified.version, binaryPath };
  } catch {
    return { ok: false, installed: false, version: null, binaryPath: null, reason: 'cloudflared-install-failed',
      detail: options.signal?.aborted ? 'cancelled' : deadline.aborted ? 'timeout' : detail };
  } finally {
    if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}

type GhAuthResult =
  | { readonly status: 'ok'; readonly token: string }
  | { readonly status: 'gh-missing' | 'gh-not-logged-in' | 'gh-auth-probe-failed'; readonly detail: string };

/** 메인 프로세스 내부에서만 사용하는 자격 증명이다. */
function readGhAuth(options?: GhCliOptions): Promise<GhAuthResult> {
  return new Promise(resolve => {
    const onResult = (error: Error | null, stdout: string) => {
      const { code, killed } = (error ?? {}) as NodeJS.ErrnoException & { killed?: boolean };
      const token = error ? '' : stdout.trim();
      if (/^[A-Za-z0-9_]+$/.test(token)) resolve({ status: 'ok', token });
      else if (code === 'ENOENT' || code === 'ENOTDIR') resolve({ status: 'gh-missing', detail: 'GitHub CLI(gh)를 설치하세요.' });
      else if (code === 'ETIMEDOUT' || killed) resolve({ status: 'gh-auth-probe-failed', detail: 'GitHub CLI 로그인 확인 시간이 초과됐습니다.' });
      else if (code === 'EACCES' || code === 'EPERM') resolve({ status: 'gh-auth-probe-failed', detail: 'GitHub CLI 로그인 확인이 권한 제한으로 차단됐습니다.' });
      else resolve({ status: 'gh-not-logged-in', detail: 'GitHub CLI에서 gh auth login으로 로그인하세요.' });
    };
    try {
      const run = options?.execFile ?? defaultExecFile;
      run(options?.binaryPath ?? 'gh', ['auth', 'token', '--hostname', 'github.com'],
        { shell: false, timeout: 3_000, windowsHide: true }, onResult);
    } catch (error) {
      onResult(error instanceof Error ? error : new Error(), '');
    }
  });
}

export async function readGhAuthToken(options?: GhCliOptions): Promise<string | null> {
  const result = await readGhAuth(options);
  return result.status === 'ok' ? result.token : null;
}

export async function probeGhCliAuth(options?: GhCliOptions): Promise<boolean> {
  return Boolean(await readGhAuthToken(options));
}

export type QuickGistPreparation =
  | { readonly ok: true; readonly stage: 'ready'; readonly binaryPath: string | null; readonly version: string | null }
  | { readonly ok: false; readonly stage: 'gh-missing' | 'gh-probe-failed' | 'gh-not-logged-in' | 'gh-auth-probe-failed'
      | 'cloudflared-missing' | 'cloudflared-download-failed' | 'cancelled'; readonly detail: string };

/** 자동 설정의 선행 단계. 인증 검사가 끝나야 Cloudflare 설치를 시작한다. */
export async function prepareQuickGistSetup(options: InstallCloudflaredOptions & {
  readonly gh?: GhCliOptions;
  readonly installCloudflared: boolean;
  readonly detectedCloudflared?: { readonly installed: boolean; readonly version: string | null; readonly binaryPath?: string };
}): Promise<QuickGistPreparation> {
  const cancelled = { ok: false, stage: 'cancelled', detail: '원격 자동 설정을 취소했습니다.' } as const;
  if (options.signal?.aborted) return cancelled;
  const gh = await probeGhCli(options.gh);
  if (options.signal?.aborted) return cancelled;
  if (gh.status !== 'ok') return { ok: false, stage: gh.status, detail: gh.detail ?? '' };
  const auth = await readGhAuth(options.gh);
  if (options.signal?.aborted) return cancelled;
  if (auth.status !== 'ok') return { ok: false, stage: auth.status, detail: auth.detail };

  const detected = options.detectedCloudflared
    ?? await (options.verify ?? probeCloudflaredBinary)({ managedBinaryPath: managedCloudflaredPath(options.userDataDir) });
  if (options.signal?.aborted) return cancelled;
  if (detected.installed) {
    return { ok: true, stage: 'ready', version: detected.version, binaryPath: options.detectedCloudflared?.binaryPath ?? null };
  }
  if (!options.installCloudflared) {
    return { ok: false, stage: 'cloudflared-missing', detail: 'Cloudflare 터널 도구 설치를 승인한 뒤 다시 시도하세요.' };
  }
  const result = await installCloudflaredBinary(options);
  if (options.signal?.aborted) return cancelled;
  return result.ok
    ? { ok: true, stage: 'ready', binaryPath: result.binaryPath, version: result.version }
    : { ok: false, stage: 'cloudflared-download-failed', detail: result.detail ?? result.reason ?? 'cloudflared-install-failed' };
}

export async function ensureSecretEndpointGist(options: {
  readonly token: string;
  readonly gistId?: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<string> {
  const gistId = options.gistId?.trim();
  try {
    const deadline = AbortSignal.timeout(10_000);
    const fetchImpl = options.fetchImpl ?? fetch;
    const endpoint = 'https://api.github.com/gists';
    const init: RequestInit = {
      redirect: 'error',
      credentials: 'omit',
      signal: options.signal ? AbortSignal.any([deadline, options.signal]) : deadline,
      headers: {
        Authorization: 'Bearer ' + options.token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
    };
    if (gistId && GIST_ID.test(gistId)) {
      const existing = await fetchImpl(endpoint + '/' + gistId, { ...init, method: 'GET' });
      if (!existing.ok) throw new Error();
      const gist = await existing.json() as { id?: unknown; public?: unknown } | null;
      if (gist?.id !== gistId || gist.public !== false || gistId === options.token) throw new Error();
      return gistId;
    }
    const response = await fetchImpl(endpoint, {
      ...init,
      method: 'POST',
      body: JSON.stringify({
        public: false,
        files: { [GIST_FILENAME]: { content: JSON.stringify({ pending: true }) } },
      }),
    });
    if (!response.ok) throw new Error();
    const result = await response.json() as { public?: unknown; id?: unknown } | null;
    if (result?.public !== false || typeof result.id !== 'string' || !GIST_ID.test(result.id)
      || result.id === options.token) throw new Error();
    return result.id;
  } catch {
    throw new Error('github-gist-setup-failed');
  }
}
