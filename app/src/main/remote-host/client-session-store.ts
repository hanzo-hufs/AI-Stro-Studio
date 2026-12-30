import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RemoteClientSavedSessionDto } from '../../../contracts/ipc-channels';
import { remoteClientSavedSessionSchema } from '../ipc/schemas';

export type RemoteClientSavedSession = RemoteClientSavedSessionDto;

interface RemoteClientSessionStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(ciphertext: Buffer): string;
}

export function createRemoteClientSessionStore({ filePath, safeStorage }: {
  readonly filePath: string;
  readonly safeStorage: RemoteClientSessionStorage;
}) {
  function isAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  return {
    isAvailable,
    load(): RemoteClientSavedSession | null {
      if (!isAvailable()) return null;
      try {
        const session = remoteClientSavedSessionSchema.safeParse(
          JSON.parse(safeStorage.decryptString(readFileSync(filePath))),
        );
        return session.success ? session.data : null;
      } catch {
        return null;
      }
    },
    save(session: RemoteClientSavedSession): { ok: boolean; reason?: string } {
      if (!isAvailable()) return { ok: false, reason: 'OS 암호화 저장소를 사용할 수 없습니다.' };
      const temporary = filePath + '.' + randomUUID() + '.tmp';
      try {
        const validated = remoteClientSavedSessionSchema.parse(session);
        const encrypted = safeStorage.encryptString(JSON.stringify(validated));
        mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
        writeFileSync(temporary, encrypted, { mode: 0o600, flag: 'wx' });
        renameSync(temporary, filePath);
        return { ok: true };
      } catch {
        try { rmSync(temporary, { force: true }); } catch { /* 암호화된 임시 파일만 남을 수 있다. */ }
        return { ok: false, reason: '세션을 저장할 수 없습니다.' };
      }
    },
    clear(): { ok: boolean } {
      try {
        rmSync(filePath, { force: true });
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  };
}
