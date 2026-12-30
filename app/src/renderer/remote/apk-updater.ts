export type ClientApkTarget = 'mobile' | 'tablet';

export interface ClientApkUpdateInfo {
  readonly available: boolean;
  readonly target: ClientApkTarget;
  readonly version?: string;
  readonly buildTimeMs?: number;
  readonly sizeBytes?: number;
  readonly sha256?: string;
  readonly filename?: string;
}

export interface ClientApkDownloadTicket {
  readonly url: string;
  readonly target: ClientApkTarget;
  readonly version: string;
  readonly buildTimeMs: number;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly filename: string;
}

export interface ApkDownloadProgress {
  readonly loaded: number;
  readonly total: number;
  readonly percent: number;
}

export type ApkInstallOutcome =
  | { readonly status: 'installed'; readonly message?: string }
  | { readonly status: 'cancelled'; readonly message: string }
  | { readonly status: 'installer-launched' }
  | { readonly status: 'permission-required'; readonly message: string }
  | { readonly status: 'browser-download-started' };

interface ApkUpdaterPluginListenerHandle {
  remove(): Promise<void> | void;
}

interface ApkUpdaterPluginEvents {
  downloadProgress: ApkDownloadProgress;
  installStatus: { readonly stage?: string };
}

interface ApkUpdaterPluginLike {
  downloadAndInstall(options: {
    readonly url: string;
    readonly sha256: string;
    readonly filename: string;
  }): Promise<{ readonly status?: string; readonly message?: string }>;
  addListener?<EventName extends keyof ApkUpdaterPluginEvents>(
    eventName: EventName,
    listenerFunc: (event: ApkUpdaterPluginEvents[EventName]) => void,
  ): Promise<ApkUpdaterPluginListenerHandle> | ApkUpdaterPluginListenerHandle;
}

type CapacitorHostGlobal = {
  readonly Capacitor?: {
    readonly Plugins?: {
      readonly ApkUpdater?: ApkUpdaterPluginLike;
    };
  };
};

function getNativeApkUpdaterPlugin(): ApkUpdaterPluginLike | null {
  const host: CapacitorHostGlobal =
    typeof window !== 'undefined'
      ? (window as unknown as CapacitorHostGlobal)
      : (globalThis as unknown as CapacitorHostGlobal);
  const plugin = host.Capacitor?.Plugins?.ApkUpdater;
  return typeof plugin?.downloadAndInstall === 'function' ? plugin : null;
}

function assertSafeHttpUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('유효하지 않은 다운로드 URL입니다.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('유효하지 않은 다운로드 URL 프로토콜입니다.');
  }
}

export async function downloadAndInstallClientApk(
  ticket: ClientApkDownloadTicket,
  onProgress?: (progress: ApkDownloadProgress) => void,
  onStage?: (stage: 'confirming') => void,
): Promise<ApkInstallOutcome> {
  assertSafeHttpUrl(ticket.url);
  const plugin = getNativeApkUpdaterPlugin();

  if (plugin) {
    const listeners: ApkUpdaterPluginListenerHandle[] = [];
    try {
      if (onStage && typeof plugin.addListener === 'function') {
        listeners.push(await plugin.addListener('installStatus', (event) => {
          if (event?.stage === 'confirming') onStage(event.stage);
        }));
      }
      if (onProgress && typeof plugin.addListener === 'function') {
        listeners.push(await plugin.addListener('downloadProgress', (event) => {
          const loaded = Number.isFinite(event?.loaded) ? event.loaded : 0;
          const total = Number.isFinite(event?.total) ? event.total : 0;
          const rawPercent = Number.isFinite(event?.percent) ? event.percent : 0;
          const percent = Math.max(0, Math.min(100, Math.round(rawPercent)));
          onProgress({ loaded, total, percent });
        }));
      }

      const result = await plugin.downloadAndInstall({
        url: ticket.url,
        sha256: ticket.sha256,
        filename: ticket.filename,
      });

      if (result?.status === 'installed') {
        return result.message?.trim()
          ? { status: 'installed', message: result.message }
          : { status: 'installed' };
      }
      if (result?.status === 'cancelled') {
        return {
          status: 'cancelled',
          message: mapApkNativeInstallMessage(result.message?.trim() ? result.message : '업데이트 설치가 취소되었습니다.'),
        };
      }
      if (result?.status === 'permission-required') {
        return {
          status: 'permission-required',
          message: mapApkNativeInstallMessage(
            typeof result.message === 'string' && result.message.trim().length > 0
              ? result.message
              : '알 수 없는 앱 설치 권한을 허용한 뒤 다시 눌러주세요.',
          ),
        };
      }
      if (result?.status !== 'installer-launched') {
        throw new Error(mapApkNativeInstallMessage(
          result?.message?.trim() ? result.message : 'Android 설치 확인 창 실행을 확인하지 못했습니다.',
        ));
      }
      return { status: 'installer-launched' };
    } finally {
      await Promise.all(listeners.map(async (listener) => {
        try {
          await listener.remove();
        } catch {
          // ignore listener cleanup errors
        }
      }));
    }
  }

  if (typeof document === 'undefined') {
    throw new Error('브라우저 다운로드 환경을 사용할 수 없습니다.');
  }

  const anchor = document.createElement('a');
  anchor.href = ticket.url;
  anchor.download = ticket.filename;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  return { status: 'browser-download-started' };
}

export function formatApkSize(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatApkBuildTime(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '-';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function parseSemverTuple(version: string): readonly [number, number, number] | null {
  const cleaned = version.trim().replace(/^[vV]/, '').split(/[-+]/)[0] ?? '';
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * 집 PC의 APK가 지금 앱보다 새 버전인지 판정한다(모바일·태블릿 공용).
 * 버전 문자열이 같을 때는 양쪽 `versionCode`가 모두 있고 더 큰 경우만 새 버전이다.
 */
/** 설치 확인 창이 화면에 보이지 않을 때 다시 시도 안내를 띄우기까지 기다리는 시간. */
export const APK_INSTALL_CONFIRM_HINT_MS = 60_000;

/**
 * 네이티브 설치 결과 문장을 저장 공간·권한·서명·사용자 취소 중 하나로 줄인다.
 * 해당하는 코드가 없으면 원문을 그대로 둔다.
 */
export function mapApkNativeInstallMessage(message: string): string {
  const text = message.trim();
  const upper = text.toUpperCase();
  // 이미 한국어로 다듬은 문장은 유지한다. 영문 상태 코드만 초보 문구로 바꾼다.
  if (upper.includes('STORAGE') || upper.includes('ENOSPC') || upper.includes('NO_SPACE')) {
    return '기기 저장 공간이 부족합니다. 공간을 확보한 뒤 다시 시도해 주세요.';
  }
  if (upper.includes('USER_RESTRICTED') || upper.includes('REQUEST_INSTALL') || upper.includes('PERMISSION')) {
    return '알 수 없는 앱 설치 권한이 필요합니다. 설정에서 허용한 뒤 다시 시도해 주세요.';
  }
  if (upper.includes('SIGNATURE') || upper.includes('UPDATE_INCOMPATIBLE')) {
    return '앱 서명이 기존 설치본과 달라 설치할 수 없습니다. 기존 앱을 삭제한 뒤 다시 설치해 주세요.';
  }
  if (upper.includes('CANCEL') || upper.includes('ABORTED')) {
    return '업데이트 설치를 취소했습니다.';
  }
  return text.length > 0 ? text : 'APK 다운로드 또는 설치에 실패했습니다.';
}

export function isApkUpdateAvailable(
  currentVersion: string,
  latestVersion: string,
  currentVersionCode?: number,
  latestVersionCode?: number,
): boolean {
  const order = compareSemver(latestVersion, currentVersion);
  if (order === null) return true;
  if (order !== 0) return order > 0;
  const bare = (version: string) => version.trim().replace(/^[vV]/, '');
  return bare(currentVersion) === bare(latestVersion)
    && currentVersionCode !== undefined
    && latestVersionCode !== undefined
    && latestVersionCode > currentVersionCode;
}

/** 비교할 수 없으면 `null`. `0`은 두 버전이 같다는 뜻만 가진다. */
export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return null;
  const [aMajor, aMinor, aPatch] = pa;
  const [bMajor, bMinor, bPatch] = pb;
  if (aMajor !== bMajor) return aMajor > bMajor ? 1 : -1;
  if (aMinor !== bMinor) return aMinor > bMinor ? 1 : -1;
  if (aPatch !== bPatch) return aPatch > bPatch ? 1 : -1;
  return 0;
}
