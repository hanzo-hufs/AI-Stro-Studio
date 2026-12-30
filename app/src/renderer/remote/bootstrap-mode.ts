/**
 * TASK-494 (DEC-558 Beta 2.0.0 Phase 2/3): 랩탑/모바일 부트스트랩 모드 관리.
 * localStorage에는 허용 목록에 있는 비비밀 메타데이터만 직렬화한다.
 */
import { isAllowedRemoteUrl, isTailscaleCgnatIpv4 } from './endpoint-resolver';

export type AppConnectionMode = 'local' | 'remote';

export interface RemoteConnectionProfileMeta {
  readonly hostId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly lanUrl?: string;
  readonly tailscaleUrl?: string | null;
  readonly namedTunnelUrl?: string;
  readonly gistId?: string;
}

export interface BootstrapModeState {
  readonly mode: AppConnectionMode;
  readonly meta: RemoteConnectionProfileMeta | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const BOOTSTRAP_MODE_STORAGE_KEY = 'aistro.bootstrap.mode.v1';
export const MOBILE_VIEWPORT_MAX_WIDTH = 768;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const GIST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DEVICE_NAME_LENGTH = 48;

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readSafeId(value: unknown): string | undefined {
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || !SAFE_ID_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function readSafeDeviceName(value: unknown): string | undefined {
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DEVICE_NAME_LENGTH) return undefined;
  return trimmed;
}

/**
 * 허용 목록에 있는 비비밀 필드만 새 객체로 추출한다.
 * deviceSecret, accessToken, refreshToken, gistEncKey 등 모든 비밀 필드는 원천 배제된다.
 */
export function sanitizeRemoteProfileMeta(
  input: unknown,
): RemoteConnectionProfileMeta | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const hostId = readSafeId(record.hostId);
  const deviceId = readSafeId(record.deviceId);
  const deviceName = readSafeDeviceName(record.deviceName);
  if (!hostId || !deviceId || !deviceName) {
    return null;
  }

  const rawLanUrl = readNonEmptyString(record.lanUrl);
  const lanUrl = rawLanUrl && isAllowedRemoteUrl(rawLanUrl, { allowPrivateHttp: true }) ? rawLanUrl : undefined;
  const tailscaleUrl = readTailscaleUrl(record);

  const rawNamedTunnelUrl = readNonEmptyString(record.namedTunnelUrl);
  const namedTunnelUrl =
    rawNamedTunnelUrl && isAllowedRemoteUrl(rawNamedTunnelUrl, { allowPrivateHttp: false })
      ? rawNamedTunnelUrl
      : undefined;

  const rawGistId = readNonEmptyString(record.gistId);
  const gistId = rawGistId && GIST_ID_PATTERN.test(rawGistId) ? rawGistId : undefined;

  return {
    hostId,
    deviceId,
    deviceName,
    ...(lanUrl !== undefined ? { lanUrl } : {}),
    ...(tailscaleUrl !== null ? { tailscaleUrl } : {}),
    ...(namedTunnelUrl !== undefined ? { namedTunnelUrl } : {}),
    ...(gistId !== undefined ? { gistId } : {}),
  };
}

export function readTailscaleUrl(input: { readonly tailscaleUrl?: unknown; readonly endpoints?: unknown }): string | null {
  const endpoints = input.endpoints;
  const nested = endpoints && typeof endpoints === 'object' && 'tailscaleUrl' in endpoints
    ? endpoints.tailscaleUrl
    : undefined;
  const candidate = readNonEmptyString(input.tailscaleUrl ?? nested);
  if (!candidate || !isAllowedRemoteUrl(candidate, { allowPrivateHttp: true, privateOnly: true })) return null;
  const url = new URL(candidate);
  return isTailscaleCgnatIpv4(url.hostname) && url.pathname === '/' && !url.search && !url.hash
    ? url.origin
    : null;
}

export function loadBootstrapMode(storage?: StorageLike | null): BootstrapModeState {
  const store = resolveStorage(storage);
  if (!store) {
    return { mode: 'local', meta: null };
  }
  try {
    const raw = store.getItem(BOOTSTRAP_MODE_STORAGE_KEY);
    if (!raw) {
      return { mode: 'local', meta: null };
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || parsed.mode !== 'remote') {
      return { mode: 'local', meta: null };
    }
    const meta = sanitizeRemoteProfileMeta(parsed.meta);
    if (meta === null) {
      return { mode: 'local', meta: null };
    }
    return { mode: 'remote', meta };
  } catch {
    return { mode: 'local', meta: null };
  }
}

export function saveBootstrapMode(
  mode: AppConnectionMode,
  meta?: RemoteConnectionProfileMeta | null,
  storage?: StorageLike | null,
): BootstrapModeState {
  const store = resolveStorage(storage);
  const sanitized = mode === 'remote' ? sanitizeRemoteProfileMeta(meta) : null;
  const normalizedState: BootstrapModeState =
    mode === 'remote' && sanitized !== null
      ? { mode: 'remote', meta: sanitized }
      : { mode: 'local', meta: null };

  if (store) {
    const payload =
      normalizedState.mode === 'remote'
        ? { mode: 'remote' as const, meta: normalizedState.meta }
        : { mode: 'local' as const, meta: null };
    store.setItem(BOOTSTRAP_MODE_STORAGE_KEY, JSON.stringify(payload));
  }
  return normalizedState;
}

export function clearRemoteMode(storage?: StorageLike | null): BootstrapModeState {
  const store = resolveStorage(storage);
  if (store) {
    store.removeItem(BOOTSTRAP_MODE_STORAGE_KEY);
  }
  return { mode: 'local', meta: null };
}

export function isMobileViewport(width: number): boolean {
  return Number.isFinite(width) && width <= MOBILE_VIEWPORT_MAX_WIDTH;
}
