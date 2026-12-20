import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TotpEncryption } from '../remote-approval/totp-store';

export interface DriveOAuthInput {
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly expiresAt?: number;
}

interface StoredToken extends DriveOAuthInput {
  readonly updatedAt: string;
}

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export function replaceFile(temp: string, target: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(temp, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt === 4 || !['EPERM', 'EEXIST', 'EBUSY'].includes(code)) throw error;
    }
  }
}

function tokenFields(input: DriveOAuthInput): DriveOAuthInput {
  const { accessToken, refreshToken, clientId, clientSecret, expiresAt } = input;
  return { accessToken, refreshToken, clientId, clientSecret, ...(expiresAt === undefined ? {} : { expiresAt }) };
}

function usable(input: DriveOAuthInput): boolean {
  const strings = [input.accessToken, input.refreshToken, input.clientId, input.clientSecret];
  const validExpires = input.expiresAt === undefined
    || (typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) && input.expiresAt > 0);
  return validExpires
    && strings.every(value => value === undefined || (typeof value === 'string' && value.trim().length > 0))
    && Boolean(input.accessToken || (input.refreshToken && input.clientId && input.clientSecret));
}

export function createDriveTokenStore({ userData, encryption }: { userData: string; encryption: TotpEncryption }) {
  const file = join(userData, 'drive-oauth.bin');

  const encryptionAvailable = (): boolean => {
    try { return encryption.isAvailable(); } catch { return false; }
  };

  const read = (): StoredToken | null => {
    if (!encryptionAvailable()) return null;
    try {
      const record = JSON.parse(encryption.decrypt(readFileSync(file))) as StoredToken;
      return typeof record.updatedAt === 'string' && usable(record)
        ? { ...tokenFields(record), updatedAt: record.updatedAt }
        : null;
    } catch { return null; }
  };

  return {
    encryptionAvailable,
    read,
    hasToken: () => read() !== null,
    save(input: DriveOAuthInput): boolean {
      if (!encryptionAvailable()) return false;
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        if (!usable(input)) return false;
        const record = { ...tokenFields(input), updatedAt: new Date().toISOString() };
        const ciphertext = encryption.encrypt(JSON.stringify(record));
        mkdirSync(userData, { recursive: true });
        writeFileSync(temp, ciphertext, { flag: 'wx', mode: 0o600, flush: true });
        replaceFile(temp, file);
        return true;
      } catch { return false; }
      finally {
        try { rmSync(temp, { force: true }); } catch { /* 임시 파일에는 암호문만 저장한다. */ }
      }
    },
    clear(): boolean {
      try { rmSync(file, { force: true }); return true; } catch { return false; }
    },
  };
}

export type DriveTokenStore = ReturnType<typeof createDriveTokenStore>;

// 메인 프로세스의 Drive 요청에서만 사용한다.
export async function resolveAccessToken(
  store: DriveTokenStore,
  fetchImpl: typeof fetch = fetch,
  options?: { readonly forceRefresh?: boolean; readonly now?: () => number },
): Promise<string | null> {
  const token = store.read();
  if (!token) return null;
  const now = options?.now ?? Date.now;
  const forceRefresh = options?.forceRefresh === true;
  const expired = token.expiresAt !== undefined && now() >= token.expiresAt - 60_000;
  if (token.accessToken && !forceRefresh && !expired) return token.accessToken;
  const { refreshToken, clientId, clientSecret } = token;
  if (!refreshToken || !clientId || !clientSecret) return null;
  try {
    const response = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      redirect: 'error',
      body: new URLSearchParams({
        grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret,
      }),
    });
    if (!response.ok || response.redirected) return null;
    const updated = await response.json() as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
    if (typeof updated.access_token !== 'string' || !updated.access_token.trim()) return null;
    const expiresAt = typeof updated.expires_in === 'number' && Number.isFinite(updated.expires_in) && updated.expires_in > 0
      ? now() + Math.floor(updated.expires_in * 1000)
      : undefined;
    const current = store.read();
    if (!current || current.updatedAt !== token.updatedAt || current.accessToken !== token.accessToken
      || current.refreshToken !== refreshToken || current.clientId !== clientId || current.clientSecret !== clientSecret) return null;
    return store.save({
      accessToken: updated.access_token,
      refreshToken: typeof updated.refresh_token === 'string' ? updated.refresh_token : refreshToken,
      clientId,
      clientSecret,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    }) ? updated.access_token : null;
  } catch { return null; }
}
