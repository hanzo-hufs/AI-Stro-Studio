export const KEEP_ALIVE_STORAGE_KEY = 'aistro.backgroundKeepAlive.enabled';
export const KEEP_ALIVE_NOTIFICATION_TITLE = 'AI-Stro 원격 연결 유지 중';

export interface KeepAliveStatus {
  readonly supported: boolean;
  readonly running: boolean;
}

interface KeepAliveStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface BackgroundKeepAlivePlugin {
  start(options?: { title?: string; body?: string }): Promise<{ running?: boolean; supported?: boolean } | void>;
  stop(): Promise<{ running?: boolean } | void>;
  getStatus?: () => Promise<{ running?: boolean; supported?: boolean } | void>;
}

type CapacitorHost = {
  readonly Capacitor?: {
    readonly Plugins?: {
      readonly BackgroundKeepAlive?: BackgroundKeepAlivePlugin;
    };
  };
};

function readHost(): CapacitorHost {
  if (typeof window !== 'undefined') return window as unknown as CapacitorHost;
  return globalThis as unknown as CapacitorHost;
}

function getPlugin(): BackgroundKeepAlivePlugin | null {
  try {
    const plugin = readHost().Capacitor?.Plugins?.BackgroundKeepAlive;
    if (!plugin || typeof plugin.start !== 'function' || typeof plugin.stop !== 'function') return null;
    return plugin;
  } catch {
    return null;
  }
}

export function isKeepAliveSupported(): boolean {
  return getPlugin() !== null;
}

const idle = (supported: boolean, running = false): KeepAliveStatus => ({ supported, running });

export async function startKeepAlive(title?: string, body?: string): Promise<KeepAliveStatus> {
  const plugin = getPlugin();
  if (!plugin) return idle(false);
  try {
    const options: { title?: string; body?: string } = {};
    if (title !== undefined) options.title = title;
    if (body !== undefined) options.body = body;
    const result = await plugin.start(options);
    const running = !result || result.running !== false;
    return idle(true, running);
  } catch {
    return idle(true, false);
  }
}

export async function stopKeepAlive(): Promise<KeepAliveStatus> {
  const plugin = getPlugin();
  if (!plugin) return idle(false);
  try {
    await plugin.stop();
    return idle(true, false);
  } catch {
    return idle(true, false);
  }
}

export async function getKeepAliveStatus(): Promise<KeepAliveStatus> {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.getStatus !== 'function') return idle(false);
  try {
    const result = await plugin.getStatus();
    if (!result) return idle(true, false);
    return {
      supported: result.supported !== false,
      running: result.running === true,
    };
  } catch {
    return idle(true, false);
  }
}

function preferenceStorage(storage?: KeepAliveStorage | null): KeepAliveStorage | null {
  if (storage) return storage;
  try {
    const candidate = globalThis.localStorage;
    if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') return null;
    return candidate;
  } catch {
    return null;
  }
}

export function readKeepAliveEnabled(storage?: KeepAliveStorage | null): boolean {
  const target = preferenceStorage(storage);
  if (!target) return false;
  try {
    return target.getItem(KEEP_ALIVE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeKeepAliveEnabled(enabled: boolean, storage?: KeepAliveStorage | null): void {
  const target = preferenceStorage(storage);
  if (!target) return;
  try {
    target.setItem(KEEP_ALIVE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // 저장 실패는 스위치를 막지 않는다.
  }
}
