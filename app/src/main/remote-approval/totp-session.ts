export const DEFAULT_TOTP_SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_TOTP_SESSIONS = 256;

function validUserId(userId: string): boolean {
  return userId !== '' && userId.trim() === userId;
}

export interface TotpSessionStore {
  isActive(userId: string): boolean;
  remainingMs(userId: string): number;
  grant(userId: string): number;
  revoke(userId: string): void;
  clear(): void;
}

export function createTotpSession({ now }: { readonly now: () => number }): TotpSessionStore {
  const entries = new Map<string, number>();
  function remainingMs(userId: string): number {
    if (!validUserId(userId)) return 0;
    const expiresAt = entries.get(userId);
    if (expiresAt === undefined) return 0;
    const time = now();
    if (!Number.isFinite(time)) return 0;
    const remaining = expiresAt - time;
    if (remaining > 0) return Math.min(DEFAULT_TOTP_SESSION_TTL_MS, remaining);
    entries.delete(userId);
    return 0;
  }
  return {
    isActive: userId => remainingMs(userId) > 0,
    remainingMs,
    grant(userId) {
      if (!validUserId(userId)) return 0;
      const time = now();
      if (!Number.isFinite(time)) return 0;
      for (const [id, expiresAt] of entries) if (expiresAt <= time) entries.delete(id);
      // 갱신한 항목을 마지막에 넣어 Map의 순서를 마지막 발급 순서로 유지한다.
      entries.delete(userId);
      if (entries.size >= MAX_TOTP_SESSIONS) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      const expiresAt = time + DEFAULT_TOTP_SESSION_TTL_MS;
      entries.set(userId, expiresAt);
      return expiresAt;
    },
    revoke: userId => { if (validUserId(userId)) entries.delete(userId); },
    clear: () => entries.clear(),
  };
}
