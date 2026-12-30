import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { DeviceStore, type StoredDevice } from '../../src/main/remote-host/device-store.js';
import { createRemoteHostService, signRemoteRequest } from '../../src/main/remote-host/index.js';
import {
  createDesktopRemoteSession,
  getOrCreateRemoteClientId,
  REMOTE_CLIENT_ID_STORAGE_KEY,
  requestRemotePairing,
} from '../../src/renderer/remote/remote-session';

const clientId = 'installation-one';
const deviceName = '내 Android 기기';

async function pair(store: DeviceStore, name = deviceName, id?: string, platform = 'android') {
  const offer = store.createPairingSession();
  const issued = await store.exchangePairing({ ...offer, deviceName: name, platform, clientId: id });
  if (!issued.ok) throw new Error('페어링 실패');
  return issued;
}

describe('원격 기기 중복 제거', () => {
  it('동일 설치의 자격 증명을 교체하고 낮춘 신뢰 등급을 유지한다', async () => {
    const store = new DeviceStore({ verifyTotp: () => true });
    const first = await pair(store, deviceName, clientId);
    store.setDeviceTrustTier(first.deviceId, 'readonly');
    const second = await pair(store, '변경된 이름', clientId);
    const third = await pair(store, '최종 이름', clientId);
    expect(store.listDevices()).toEqual([expect.objectContaining({
      deviceId: third.deviceId, deviceName: '최종 이름', trustTier: 'readonly', clientId,
    })]);
    expect(second).toMatchObject({ replacedExisting: true, replacedDeviceId: first.deviceId });
    expect(third).toMatchObject({ replacedExisting: true, replacedDeviceId: second.deviceId });
    for (const old of [first, second]) {
      expect(store.getDeviceSecret(old.deviceId)).toBeUndefined();
      expect(store.verifyAccessToken(old.deviceId, old.accessToken)).toBe(false);
      expect(store.refreshAccessToken(old.deviceId, old.refreshToken)).toEqual({ ok: false });
    }
    expect(store.verifyAccessToken(third.deviceId, third.accessToken)).toBe(true);
  });

  it('레거시 이름과 플랫폼을 정규화해 일치시키고 설치 ID를 보존한다', async () => {
    const store = new DeviceStore({ verifyTotp: () => true });
    await pair(store, '  내   ANDROID 기기 ', undefined, 'Android');
    expect((await pair(store, deviceName, clientId)).replacedExisting).toBe(true);
    expect(store.listDevices()).toEqual([expect.objectContaining({ clientId })]);
    await pair(store);
    expect(store.listDevices()).toEqual([expect.objectContaining({ clientId })]);
  });

  it('이름과 플랫폼이 같아도 설치 ID가 다르면 공존한다', async () => {
    const store = new DeviceStore({ verifyTotp: () => true });
    await pair(store, deviceName, clientId);
    expect((await pair(store, deviceName, 'installation-two')).replacedExisting).toBe(false);
    expect(store.listDevices()).toHaveLength(2);
  });

  it('복원한 중복 4건에서 최신 자격 증명만 유지하고 저장한다', () => {
    const snapshot: StoredDevice[] = [3, 1, 4, 2].map(pairedAt => ({
      pairedAt, deviceId: String(pairedAt), deviceName: pairedAt === 2 ? '이전 이름' : deviceName,
      platform: 'android', trustTier: 'standard', clientId: pairedAt % 2 === 0 ? clientId : undefined,
      deviceSecret: 'test-secret', refreshTokenHash: 'test-hash', refreshExpiresAt: 0, revokedRefreshHashes: [],
    }));
    const save = vi.fn();
    const store = new DeviceStore({ verifyTotp: () => true, persistence: { load: () => snapshot, save } });
    expect(store.listDevices()).toEqual([expect.objectContaining({ deviceId: '4' })]);
    expect(save).toHaveBeenCalledExactlyOnceWith([snapshot[2]]);
  });

  it('최신 레거시 항목과 이름이 같은 서로 다른 설치 두 대를 복원한다', () => {
    const snapshot: StoredDevice[] = [clientId, 'installation-two', undefined].map((id, index) => ({
      pairedAt: index + 1, deviceId: String(index + 1), deviceName, platform: 'android',
      trustTier: 'standard', clientId: id, deviceSecret: 'test-secret',
      refreshTokenHash: 'test-hash', refreshExpiresAt: 0, revokedRefreshHashes: [],
    }));
    const store = new DeviceStore({
      verifyTotp: () => true, persistence: { load: () => snapshot, save: vi.fn() },
    });
    expect(store.listDevices()).toEqual([
      expect.objectContaining({ deviceId: '3', clientId: 'installation-two' }),
      expect.objectContaining({ deviceId: '1', clientId }),
    ]);
  });

  it('저장에 실패하면 기존 자격 증명을 유지한다', async () => {
    const save = vi.fn();
    const store = new DeviceStore({ verifyTotp: () => true, persistence: { load: () => [], save } });
    const first = await pair(store, deviceName, clientId);
    save.mockImplementationOnce(() => { throw new Error('저장 실패'); });
    await expect(pair(store, deviceName, clientId)).rejects.toThrow('저장 실패');
    expect(store.listDevices()).toEqual([expect.objectContaining({ deviceId: first.deviceId })]);
    expect(store.verifyAccessToken(first.deviceId, first.accessToken)).toBe(true);
  });

  it('렌더러에서 설치 ID를 유지하고 명시한 ID를 우선 전송한다', async () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
    };
    vi.stubGlobal('localStorage', storage);
    try {
      const id = getOrCreateRemoteClientId();
      expect(id).toMatch(/^[\da-f-]{8,128}$/i);
      expect(storage.getItem(REMOTE_CLIENT_ID_STORAGE_KEY)).toBe(id);
      const credentials = { deviceId: 'device', deviceSecret: 'secret', accessToken: 'access', refreshToken: 'refresh' };
      const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ...credentials, replacedExisting: true }));
      const input = {
        qr: { v: 2 as const, pairSessionId: 'session', pairCode: '123456', pairSecret: 'ab'.repeat(32), lanUrl: 'http://127.0.0.1' },
        deviceName, totpCode: '',
      };
      const paired = await requestRemotePairing(input, { fetchImpl });
      expect(paired).toMatchObject(credentials);
      expect(paired).not.toHaveProperty('replacedExisting');
      expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ clientId: id });
      createDesktopRemoteSession(paired).clear();
      expect(getOrCreateRemoteClientId(storage)).toBe(id);
      await requestRemotePairing({ ...input, clientId }, { fetchImpl });
      expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toMatchObject({ clientId });
      expect(getOrCreateRemoteClientId({
        ...storage, getItem: () => { throw new Error('저장소 접근 차단'); },
      })).toMatch(/^[\da-f-]{8,128}$/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('실제 재페어링 응답 후 기기 수를 유지하고 기존 WebSocket을 닫는다', async () => {
    const service = createRemoteHostService({
      hostId: 'dedup-e2e', version: '2.1.2', bindHost: '127.0.0.1', port: 0,
      tunnelConfig: { mode: 'none' }, verifyTotp: () => true,
      invoke: async () => null, send: async () => undefined,
    });
    try {
      const { port } = await service.start();
      const exchange = (name: string) => {
        const offer = service.beginPairing();
        return requestRemotePairing({
          qr: {
            v: 2, pairSessionId: offer.pairSessionId, pairCode: offer.pairCode,
            pairSecret: JSON.parse(offer.qrPayload).k, lanUrl: `http://127.0.0.1:${port}`,
          },
          deviceName: name, totpCode: '', clientId,
        });
      };
      const first = await exchange(deviceName);
      const path = '/ws/v1/events?afterSeq=0';
      const nonce = randomBytes(16).toString('hex');
      const timestampSec = Math.floor(Date.now() / 1000);
      const upgrade = request({
        host: '127.0.0.1', port: port!, path,
        headers: {
          Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
          'X-AIStro-Device-Id': first.deviceId,
          'X-AIStro-Timestamp': String(timestampSec), 'X-AIStro-Nonce': nonce,
          'X-AIStro-Signature': signRemoteRequest(first.deviceSecret, { method: 'GET', pathWithQuery: path, timestampSec, nonce }),
          Authorization: `Bearer ${first.accessToken}`,
        },
      });
      const socket = await new Promise<import('node:stream').Duplex>((resolve, reject) => {
        upgrade.once('upgrade', (_response, connection) => resolve(connection));
        upgrade.once('error', reject);
        upgrade.once('response', response => {
          response.resume();
          reject(new Error(`WebSocket HTTP ${response.statusCode}`));
        });
        upgrade.end();
      });
      try {
        const closed = once(socket, 'close');
        socket.resume();
        const second = await exchange('이름을 바꾼 기기');
        expect(second.deviceId).not.toBe(first.deviceId);
        expect(service.getStatus().deviceCount).toBe(1);
        await closed;
        expect(service.listDevices()).toEqual([expect.objectContaining({ deviceId: second.deviceId, clientId })]);
      } finally {
        socket.destroy();
      }
    } finally {
      await service.stop();
    }
  });
});
