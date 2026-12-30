import { execFile as nodeExecFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import type { RemoteHostPrerequisitesPayload } from '../../../contracts/ipc-channels';

export interface CloudflaredProbeResult {
  readonly installed: boolean;
  readonly version: string | null;
}

export interface CloudflaredExecOptions {
  readonly timeout?: number;
  readonly windowsHide?: boolean;
  readonly shell?: false;
}

export type CloudflaredExecFileFn = (
  file: string,
  args: readonly string[],
  options: CloudflaredExecOptions,
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => void;

export interface ProbeCloudflaredOptions {
  readonly execFile?: CloudflaredExecFileFn;
  readonly binaryPath?: string;
  readonly managedBinaryPath?: string;
  readonly timeoutMs?: number;
}

export interface GhCliOptions {
  readonly execFile?: CloudflaredExecFileFn;
  readonly binaryPath?: string;
}

export type GhCliProbe = { readonly status: 'ok' | 'gh-missing' | 'gh-probe-failed'; readonly detail: string | null };

/** 설치 여부만 확인한다. 로그인 토큰과 명령 출력은 반환하지 않는다. */
export function probeGhCli(options?: GhCliOptions): Promise<GhCliProbe> {
  return new Promise(resolve => {
    const onResult = (error: Error | null, stdout: string) => {
      const code = (error as (NodeJS.ErrnoException & { killed?: boolean }) | null)?.code;
      const killed = (error as (Error & { killed?: boolean }) | null)?.killed;
      if (code === 'ENOENT' || code === 'ENOTDIR') resolve({ status: 'gh-missing', detail: 'GitHub CLI(gh)를 설치하세요.' });
      else if (error || !stdout.trim()) resolve({ status: 'gh-probe-failed',
        detail: killed || code === 'ETIMEDOUT' ? 'GitHub CLI 버전 확인 시간이 초과됐습니다.' : 'GitHub CLI 버전을 확인하지 못했습니다.' });
      else resolve({ status: 'ok', detail: null });
    };
    try {
      (options?.execFile ?? defaultExecFile)(options?.binaryPath ?? 'gh', ['--version'],
        { timeout: DEFAULT_PROBE_TIMEOUT_MS, windowsHide: true, shell: false }, onResult);
    } catch (error) {
      onResult(error instanceof Error ? error : new Error(), '');
    }
  });
}

export interface EvaluateRemoteHostPrerequisitesInput {
  readonly tailscaleIpv4?: string | null;
  readonly tailscaleUrl?: string | null;
  readonly ghCliLoggedIn?: boolean;
  readonly totpEnrolled: boolean;
  readonly encryptionAvailable: boolean;
  readonly cloudflaredInstalled: boolean;
  readonly cloudflaredVersion?: string | null;
  readonly hasGithubToken: boolean;
  readonly namedTunnelDomainSet: boolean;
  readonly hasNamedTunnelToken: boolean;
}

const DEFAULT_PROBE_TIMEOUT_MS = 3_000;
export const MAX_CLOUDFLARED_BINARY_BYTES = 100 * 1024 * 1024;
const MIN_CLOUDFLARED_BINARY_BYTES = 64;
const MACH_O_MAGIC = new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']);

export async function verifyCloudflaredFile(file: string, expectedSha256?: string): Promise<boolean> {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size < MIN_CLOUDFLARED_BINARY_BYTES || stat.size > MAX_CLOUDFLARED_BINARY_BYTES) return false;
    const bytes = await readFile(file);
    if (bytes.length !== stat.size) return false;
    const magic = bytes.toString('hex', 0, 4);
    switch (process.platform) {
      case 'win32': {
        if (bytes.readUInt16LE(0) !== 0x5a4d) return false;
        const offset = bytes.readUInt32LE(0x3c);
        if (offset < 64 || offset > bytes.length - 4 || bytes.readUInt32LE(offset) !== 0x4550) return false;
        break;
      }
      case 'linux':
        if (magic !== '7f454c46') return false;
        break;
      case 'darwin':
        if (!MACH_O_MAGIC.has(magic)) return false;
        break;
      default:
        return false;
    }
    return expectedSha256 === undefined || (/^[a-f0-9]{64}$/i.test(expectedSha256)
      && createHash('sha256').update(bytes).digest('hex') === expectedSha256.toLowerCase());
  } catch {
    return false;
  }
}

export function defaultExecFile(
  file: string,
  args: readonly string[],
  options: CloudflaredExecOptions,
  callback: (error: Error | null, stdout: string, stderr: string) => void,
): void {
  nodeExecFile(
    file,
    [...args],
    {
      timeout: options.timeout,
      windowsHide: options.windowsHide ?? true,
      shell: false,
      encoding: 'utf8',
    },
    (error, stdout, stderr) => {
      callback(error, typeof stdout === 'string' ? stdout : '', typeof stderr === 'string' ? stderr : '');
    },
  );
}

/**
 * DEC-560: cloudflared 실행 파일 설치 여부와 버전을 shell: false로 안전 탐지한다.
 * 미설치·오류 시 예외를 던지지 않고 `{ installed: false, version: null }`을 반환한다.
 */
export async function probeCloudflaredBinary(options?: ProbeCloudflaredOptions): Promise<CloudflaredProbeResult> {
  const execFn = options?.execFile ?? defaultExecFile;
  const managed = options?.managedBinaryPath;
  const useManaged = managed !== undefined && existsSync(managed);
  if (useManaged && !await verifyCloudflaredFile(managed)) return { installed: false, version: null };
  const binary = useManaged ? managed : options?.binaryPath?.trim() || 'cloudflared';
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  return new Promise((resolve) => {
    try {
      execFn(binary, ['--version'], { timeout: timeoutMs, windowsHide: true, shell: false }, (error, stdout, stderr) => {
        if (error) {
          resolve({ installed: false, version: null });
          return;
        }
        const raw = `${stdout ?? ''}\n${stderr ?? ''}`
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) => line.length > 0);
        resolve({ installed: true, version: raw ?? null });
      });
    } catch {
      resolve({ installed: false, version: null });
    }
  });
}

/**
 * DEC-560: 원격 호스트 모드별(lan / quick / named) 사전 준비 완료 여부와 미완료 항목 목록을 계산한다.
 */
export function evaluateRemoteHostPrerequisites(
  input: EvaluateRemoteHostPrerequisitesInput,
): RemoteHostPrerequisitesPayload {
  const totpEnrolled = Boolean(input.totpEnrolled);
  const encryptionAvailable = Boolean(input.encryptionAvailable);
  const cloudflaredInstalled = Boolean(input.cloudflaredInstalled);
  const cloudflaredVersion = input.cloudflaredVersion ?? null;
  const hasGithubToken = Boolean(input.hasGithubToken);
  const namedTunnelDomainSet = Boolean(input.namedTunnelDomainSet);
  const hasNamedTunnelToken = Boolean(input.hasNamedTunnelToken);

  // DEC-610(Q-403): Google OTP는 선택 옵션이다. `totpEnrolled`는 참고용 정보 필드로만 유지하고 차단 사유에서 제외한다.
  const baseMissing: string[] = [];
  if (!encryptionAvailable) baseMissing.push('로컬 암호화 저장소(safeStorage)');

  const lanMissing = [...baseMissing];

  const quickMissing = [...baseMissing];
  if (!cloudflaredInstalled) quickMissing.push('Cloudflare 터널(cloudflared) 설치');
  if (!hasGithubToken) quickMissing.push('GitHub 비공개 Gist 토큰');

  const namedMissing = [...baseMissing];
  if (!cloudflaredInstalled) namedMissing.push('Cloudflare 터널(cloudflared) 설치');
  if (!namedTunnelDomainSet) namedMissing.push('고정 도메인');
  if (!hasNamedTunnelToken) namedMissing.push('Named 터널 토큰');

  return {
    ...(input.tailscaleIpv4 !== undefined ? { tailscaleDetected: Boolean(input.tailscaleIpv4) } : {}),
    ...(input.tailscaleUrl !== undefined ? { tailscaleUrl: input.tailscaleUrl } : {}),
    ...(input.ghCliLoggedIn !== undefined ? { ghCliLoggedIn: input.ghCliLoggedIn } : {}),
    totpEnrolled,
    encryptionAvailable,
    cloudflaredInstalled,
    cloudflaredVersion,
    hasGithubToken,
    namedTunnelDomainSet,
    hasNamedTunnelToken,
    readyForMode: {
      lan: encryptionAvailable,
      quick: encryptionAvailable && cloudflaredInstalled && hasGithubToken,
      named: encryptionAvailable && cloudflaredInstalled && namedTunnelDomainSet && hasNamedTunnelToken,
    },
    missingByMode: {
      lan: lanMissing,
      quick: quickMissing,
      named: namedMissing,
    },
  };
}
