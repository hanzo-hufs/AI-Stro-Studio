import type { RemotePairedCredentials } from './remote-session';

export interface SecureVaultPluginLike {
  save(options: { key: string; value: string }): Promise<unknown>;
  load(options: { key: string }): Promise<{ value: string | null }>;
  clear(options: { key: string }): Promise<unknown>;
  consumePendingPairUrl?(): Promise<{ url: string | null }>;
}

const key = 'remote_session_v1';

function parseCredentials(value: string): RemotePairedCredentials | null {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const {
    hostId, deviceId, deviceSecret, accessToken, refreshToken, baseUrl,
    trustTier, lanUrl, tailscaleUrl, quickTunnelUrl, namedTunnelUrl, gistId, gistEncKey,
  } = parsed as Record<string, unknown>;
  const nonEmpty = (field: unknown): field is string => typeof field === 'string' && field.trim().length > 0;
  if (!nonEmpty(hostId) || !nonEmpty(deviceId) || !nonEmpty(deviceSecret) ||
      !nonEmpty(accessToken) || !nonEmpty(refreshToken) || !nonEmpty(baseUrl)) return null;
  if (trustTier !== undefined && trustTier !== 'readonly' && trustTier !== 'standard' && trustTier !== 'trusted') return null;
  if (lanUrl !== undefined && !nonEmpty(lanUrl)) return null;
  if (tailscaleUrl !== undefined && tailscaleUrl !== null && !nonEmpty(tailscaleUrl)) return null;
  if (quickTunnelUrl !== undefined && !nonEmpty(quickTunnelUrl)) return null;
  if (namedTunnelUrl !== undefined && !nonEmpty(namedTunnelUrl)) return null;
  if (gistId !== undefined && !nonEmpty(gistId)) return null;
  if (gistEncKey !== undefined && (!Array.isArray(gistEncKey) || gistEncKey.length !== 32 ||
      !gistEncKey.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255))) return null;
  return {
    hostId, deviceId, deviceSecret, accessToken, refreshToken, baseUrl,
    trustTier, lanUrl, tailscaleUrl, quickTunnelUrl, namedTunnelUrl, gistId,
    ...(gistEncKey ? { gistEncKey: Uint8Array.from(gistEncKey) } : {}),
  };
}

export async function consumePendingPairUrl(options: { plugin?: SecureVaultPluginLike | null } = {}): Promise<{ url: string | null }> {
  try {
    const plugin = options.plugin === undefined
      ? (globalThis as { Capacitor?: { Plugins?: { SecureVault?: SecureVaultPluginLike } } }).Capacitor?.Plugins?.SecureVault
      : options.plugin;
    if (!plugin?.consumePendingPairUrl) return { url: null };
    return await plugin.consumePendingPairUrl();
  } catch {
    return { url: null };
  }
}

export function createNativeSecureCredentialStore(options: { plugin?: SecureVaultPluginLike | null } = {}) {
  const getPlugin = () => options.plugin === undefined
    ? (globalThis as { Capacitor?: { Plugins?: { SecureVault?: SecureVaultPluginLike } } }).Capacitor?.Plugins?.SecureVault
    : options.plugin;

  return {
    isAvailable: () => getPlugin() != null,
    async save(credentials: RemotePairedCredentials): Promise<boolean> {
      const plugin = getPlugin();
      if (!plugin) return false;
      const { gistEncKey, ...fields } = credentials;
      const value = JSON.stringify({ ...fields, gistEncKey: gistEncKey && Array.from(gistEncKey) });
      await plugin.save({ key, value });
      return true;
    },
    async load(): Promise<RemotePairedCredentials | null> {
      try {
        const result = await getPlugin()?.load({ key });
        return typeof result?.value === 'string' ? parseCredentials(result.value) : null;
      } catch {
        return null;
      }
    },
    async clear(): Promise<void> {
      await getPlugin()?.clear({ key });
    },
  };
}
