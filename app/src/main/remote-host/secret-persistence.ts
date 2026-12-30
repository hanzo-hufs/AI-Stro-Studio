import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RemoteHostDeviceSummary, RemoteHostStatusPayload } from '../../../contracts/ipc-channels';
import type { StoredDevice } from './device-store.js';
import { normalizeDeviceTrustTier } from './rpc-policy.js';

export interface RemoteHostEncryption {
  isAvailable(): boolean;
  encrypt(plaintext: string): Buffer;
  decrypt(ciphertext: Buffer): string;
}

interface HostMetadata {
  hostId: string;
  enabled: boolean;
  tunnelMode: RemoteHostStatusPayload['tunnelMode'];
  namedTunnelDomain: string;
  gistId: string;
}

export interface RemoteHostSnapshot extends HostMetadata {
  gistEncKeyBase64: string;
  namedTunnelToken: string;
  githubToken: string;
  devices: StoredDevice[];
}

export function summarizeRemoteHostDevices(devices: readonly RemoteHostDeviceSummary[]): RemoteHostDeviceSummary[] {
  return devices.map(({ deviceId, deviceName, platform, pairedAt, trustTier }) => ({
    deviceId, deviceName, platform, pairedAt, trustTier: normalizeDeviceTrustTier(trustTier),
  }));
}

export function createRemoteHostSecretPersistence(userDataDir: string, encryption: RemoteHostEncryption) {
  const dir = path.join(userDataDir, 'remote-host');
  const stateFile = path.join(dir, 'state.json');
  const secretsFile = path.join(dir, 'secrets.bin');

  function writeAtomic(file: string, data: string | Buffer): void {
    const temporary = path.join(dir, randomUUID() + '.tmp');
    try {
      writeFileSync(temporary, data, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  function load(): RemoteHostSnapshot {
    let encrypted: Buffer;
    try {
      encrypted = readFileSync(secretsFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return {
        hostId: randomUUID(), gistEncKeyBase64: randomBytes(32).toString('base64'),
        enabled: false, tunnelMode: 'lan', namedTunnelDomain: '', gistId: '',
        namedTunnelToken: '', githubToken: '', devices: [],
      };
    }
    if (!encryption.isAvailable()) throw new Error('Remote host encryption unavailable');
    const snapshot = JSON.parse(encryption.decrypt(encrypted)) as RemoteHostSnapshot;
    if (!snapshot.hostId || typeof snapshot.gistEncKeyBase64 !== 'string'
      || Buffer.from(snapshot.gistEncKeyBase64, 'base64').length !== 32 || !Array.isArray(snapshot.devices)) {
      throw new Error('Invalid remote host snapshot');
    }
    // TASK-505: 이전 스냅샷에 trustTier가 없는 기기는 안전 기본값 'standard'로 마이그레이션한다.
    snapshot.devices = snapshot.devices.map(device => ({
      ...device,
      trustTier: normalizeDeviceTrustTier(device.trustTier),
    }));
    return snapshot;
  }

  function save(snapshot: RemoteHostSnapshot): void {
    if (!encryption.isAvailable()) throw new Error('Remote host encryption unavailable');
    const { hostId, enabled, tunnelMode, namedTunnelDomain, gistId, devices } = snapshot;
    const metadata = { hostId, enabled, tunnelMode, namedTunnelDomain, gistId, devices: summarizeRemoteHostDevices(devices) };
    const encrypted = encryption.encrypt(JSON.stringify(snapshot));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // The encrypted snapshot is authoritative if a write is interrupted between the two renames.
    writeAtomic(stateFile, JSON.stringify(metadata));
    writeAtomic(secretsFile, encrypted);
  }

  return { load, save };
}
