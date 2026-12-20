import { createHash } from 'node:crypto';
import type { ContractRef, HubEvent } from '../../../contracts/hub-events';
import type { RegisteredContract } from './plan-parser';
import { MAX_WORKSPACE_READ_BYTES, readWorkspaceFile, workspaceFile, workspaceRelativePath } from './workspace-path';

export interface ContractCheck {
  readonly ok: boolean;
  readonly reason: 'format' | 'registration' | 'hash' | null;
  readonly event: Extract<HubEvent, { type: 'contract.checked' }>;
}

export function verifyContract(ref: ContractRef, entry: RegisteredContract | undefined, bytes: Uint8Array): ContractCheck {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const hasBom = (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)
    || (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff);
  let crCount = 0;
  for (const byte of bytes) if (byte === 0x0d) crCount += 1;
  let validUtf8 = true;
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { validUtf8 = false; }
  const expectedPath = workspaceRelativePath(ref.path);
  const registeredSha256 = entry?.sha256.toLowerCase() ?? null;
  const matchesRegistration = !!entry && !!expectedPath && workspaceRelativePath(entry.path) === expectedPath
    && (!ref.id || ref.id === entry.id) && ref.version === entry.version && entry.status === '고정';
  let reason: ContractCheck['reason'] = null;
  if (hasBom || crCount || !validUtf8) reason = 'format';
  else if (!matchesRegistration) reason = 'registration';
  else if (ref.sha256.toLowerCase() !== sha256 || registeredSha256 !== sha256) reason = 'hash';
  return { ok: reason === null, reason,
    event: { type: 'contract.checked', id: ref.id || entry?.id || '', path: ref.path, version: ref.version, hasBom,
      crCount, sha256, registeredSha256, status: entry?.status ?? null } };
}

export async function verifyWorkspaceContract(
  root: string, ref: ContractRef, entry: RegisteredContract | undefined,
  read: (filename: string, file: Awaited<ReturnType<typeof workspaceFile>>) => Promise<Uint8Array> =
    (_filename, file) => readWorkspaceFile(file),
): Promise<ContractCheck> {
  const file = await workspaceFile(root, ref.path);
  if (file.sizeBytes > MAX_WORKSPACE_READ_BYTES) throw new Error("Contract exceeds the read size limit");
  return verifyContract(ref, entry, await read(file.resolved, file));
}
