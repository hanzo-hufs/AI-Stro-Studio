/**
 * TASK-260 REQ-1 (DEC-442, Q-284:1): GitHub Releases 자동 업데이터 엔진 — 공용 타입.
 * 외부 npm 패키지 없이 Node 표준(fetch / node:crypto / node:fs / node:child_process)만 쓴다.
 */

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'unsupported'
  | 'error';

/** 화면이 "왜 이 상태인지"를 구분할 때 쓰는 보조 사유(쉬운 한국어 안내는 `message`). */
export type UpdateReason =
  | 'up-to-date'
  | 'offline'
  | 'no-release'
  | 'private-repo'
  | 'rate-limit'
  | 'http-error'
  | 'bad-response'
  | 'no-installer'
  | 'unsafe-url'
  | 'platform'
  | 'too-large'
  | 'checksum-mismatch'
  | 'checksum-missing'
  | 'download-failed'
  | 'not-ready'
  | 'shutdown-aborted'
  | 'spawn-failed'
  | 'file-missing';

export interface UpdateState {
  readonly status: UpdateStatus;
  readonly reason: UpdateReason | null;
  /** 사용자에게 그대로 보여줄 쉬운 한국어 한 줄 안내. 토큰·내부 경로는 절대 넣지 않는다. */
  readonly message: string;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly releaseUrl: string | null;
  readonly releaseNotes: string | null;
  readonly progressPct: number;
  readonly transferredBytes: number;
  readonly totalBytes: number;
  /** 기대 SHA-256 을 확인할 수 있었는지(릴리스가 체크섬을 제공했는지). */
  readonly checksumProvided: boolean;
  /** 다운로드한 파일이 기대 SHA-256 과 일치했는지(`downloaded` 이후에만 true 가능). */
  readonly checksumVerified: boolean;
  /** 3.9.0 (DEC-536): 차분(.blockmap) 패치가 실제로 사용되었는지 여부. */
  readonly differentialUsed?: boolean;
  /** 3.9.0 (DEC-536): 차분 패치로 절약한 바이트 수(로컬에서 재사용한 블록 크기 합). */
  readonly savedBytes?: number;
  readonly checkedAt: string | null;
}

export interface UpdateAsset {
  readonly name: string;
  readonly url: string;
  readonly size: number;
}

export interface UpdateRelease {
  readonly version: string;
  readonly tagName: string;
  readonly htmlUrl: string | null;
  readonly notes: string;
  readonly publishedAt: string | null;
  readonly asset: UpdateAsset;
  /** 대응하는 `.blockmap` 자산(없으면 null). */
  readonly blockmapAsset?: UpdateAsset | null;
  /** 소문자 64자리 hex. 릴리스가 제공하지 않으면 null. */
  readonly expectedSha256: string | null;
}

/** 우리가 쓰는 fetch 의 최소 모양. 전역 `fetch` 가 그대로 들어맞고, 시험에서는 가짜를 주입한다. */
export interface FetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  readonly body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(reason?: unknown): Promise<void> } } | null;
}

export type FetchLike = (
  url: string,
  init?: { readonly headers?: Record<string, string>; readonly signal?: AbortSignal; readonly redirect?: 'manual' | 'follow' | 'error' },
) => Promise<FetchResponseLike>;

export interface SpawnedChild {
  unref(): void;
  once?(event: 'error', listener: (error: Error) => void): unknown;
}

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: { readonly detached: boolean; readonly stdio: 'ignore'; readonly shell: false; readonly windowsHide?: boolean },
) => SpawnedChild;

export type CheckOutcome =
  | { readonly kind: 'ok'; readonly release: UpdateRelease }
  | { readonly kind: 'unavailable'; readonly status: 'not-available' | 'unsupported' | 'error'; readonly reason: UpdateReason; readonly message: string };

/** 허용 호스트 밖 URL 등 보안 경계 위반. 메시지는 사용자에게 보여도 안전한 고정 문구만 쓴다. */
export class UpdateSecurityError extends Error {
  readonly reason: UpdateReason;
  constructor(reason: UpdateReason, message: string) {
    super(message);
    this.name = 'UpdateSecurityError';
    this.reason = reason;
  }
}

export const DEFAULT_REPO = 'hanzo-hufs/AI-Stro-Studio';
export const ALLOWED_HOSTS: readonly string[] = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'api.github.com'];
export const MAX_INSTALLER_BYTES = 500 * 1024 * 1024;
export const CHECK_TIMEOUT_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const INSTALLER_NAME_PATTERN = /^AI-Stro-Setup-(\d+\.\d+\.\d+)\.exe$/;
