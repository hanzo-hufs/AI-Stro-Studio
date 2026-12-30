/**
 * TASK-505 (Beta 2.0.0 Phase 5 백엔드) 회귀 TDD:
 * 1. 원격 기기 신뢰 등급(readonly / standard / trusted) DeviceStore 영속·마이그레이션·서버 정책 경계
 * 2. 인앱 선택적 Android 빌드 도구 엔진(android-builder/**) 공식 호스트 검증·Zip-Slip 차단·DI 설치/빌드/제거
 * 3. C-02 3.13.0 신규 IPC(app-services) 실배선
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AndroidBuilderSecurityError,
  ANDROID_DOWNLOAD_ALLOWED_HOSTS,
  assertSafeZipEntryName,
  buildAndroidApk,
  extractZipSafely,
  installAndroidToolchain,
  probeAndroidToolchain,
  removeAndroidToolchain,
  validateAndroidDownloadUrl,
  type AndroidCommandRunner,
  type AndroidFileDownloader,
} from '../../src/main/android-builder/index.js';
import { createAppServices, type PushFn } from '../../src/main/ipc/app-services.js';
import {
  DeviceStore,
  createRemoteHostSecretPersistence,
  createRemoteHostServer,
  normalizeDeviceTrustTier,
  signRemoteRequest,
  summarizeRemoteHostDevices,
  type DeviceTrustTier,
  type RemoteHostServerDeps,
  type StoredDevice,
} from '../../src/main/remote-host/index.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ── REQ-1: DeviceStore 신뢰 등급 ──────────────────────────────────────────────

describe('REQ-1: DeviceStore 신뢰 등급 영속·마이그레이션', () => {
  const baseDevice = (overrides: Partial<StoredDevice> = {}): StoredDevice => ({
    deviceId: 'dev-1', deviceName: 'Phone', platform: 'android', pairedAt: 100,
    trustTier: 'standard', deviceSecret: 's'.repeat(64), refreshTokenHash: 'h'.repeat(64),
    refreshExpiresAt: 1_000_000, revokedRefreshHashes: [], ...overrides,
  });

  it('기존 저장 파일에 trustTier가 없으면 standard로 안전 마이그레이션한다', () => {
    const legacy = baseDevice();
    delete (legacy as Partial<StoredDevice>).trustTier;
    const store = new DeviceStore({
      verifyTotp: () => true,
      persistence: { load: () => [legacy], save: () => undefined },
    });
    expect(store.listDevices()).toEqual([
      { deviceId: 'dev-1', deviceName: 'Phone', platform: 'android', pairedAt: 100, trustTier: 'standard' },
    ]);
    expect(store.getDeviceTrustTier('dev-1')).toBe('standard');
    expect(normalizeDeviceTrustTier(undefined)).toBe('standard');
    expect(normalizeDeviceTrustTier('bogus')).toBe('standard');
    expect(normalizeDeviceTrustTier('trusted')).toBe('trusted');
    expect(normalizeDeviceTrustTier('readonly')).toBe('readonly');
  });

  it('setDeviceTrustTier는 원자적으로 저장하고 갱신된 기기 요약을 반환하며 미등록 기기는 undefined다', () => {
    let saved: StoredDevice[] = [baseDevice()];
    const store = new DeviceStore({
      verifyTotp: () => true,
      persistence: {
        load: () => structuredClone(saved),
        save: devices => { saved = structuredClone(devices); },
      },
    });
    expect(store.setDeviceTrustTier('dev-1', 'trusted')).toEqual({
      deviceId: 'dev-1', deviceName: 'Phone', platform: 'android', pairedAt: 100, trustTier: 'trusted',
    });
    expect(saved[0]?.trustTier).toBe('trusted');
    expect(store.getDeviceTrustTier('dev-1')).toBe('trusted');
    expect(store.setDeviceTrustTier('missing', 'readonly')).toBeUndefined();
    expect(store.setDeviceTrustTier('dev-1', 'readonly')?.trustTier).toBe('readonly');
    expect(saved[0]?.trustTier).toBe('readonly');
  });

  it('beginPairing(defaultTrustTier)는 교환된 기기의 초기 신뢰 등급으로 저장된다', async () => {
    const store = new DeviceStore({ verifyTotp: code => code === '123456' });
    const session = store.createPairingSession({ defaultTrustTier: 'readonly' });
    const issued = await store.exchangePairing({
      pairSessionId: session.pairSessionId, pairCode: session.pairCode,
      totpCode: '123456', deviceName: 'Tablet', platform: 'android',
    });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(store.getDeviceTrustTier(issued.deviceId)).toBe('readonly');
    expect(store.listDevices()[0]?.trustTier).toBe('readonly');

    const defaultSession = store.createPairingSession();
    const second = await store.exchangePairing({
      pairSessionId: defaultSession.pairSessionId, pairCode: defaultSession.pairCode,
      totpCode: '123456', deviceName: 'Phone', platform: 'android',
    });
    expect(second.ok).toBe(true);
    // DEC-610(Q-403): 신규 기기 기본 등급은 'trusted'(명시 하향은 유지).
    if (second.ok) expect(store.getDeviceTrustTier(second.deviceId)).toBe('trusted');
  });

  it('secret-persistence 요약 DTO·암호화 스냅샷에 trustTier를 포함하고 구버전 스냅샷은 standard로 로드한다', () => {
    const dir = tempDir('aistro-trust-persist-');
    const key = randomBytes(32);
    // 단순 XOR 기반 가짜 암호화(테스트 전용) — 암호화 플러그인 의존성 없이 왕복만 검증한다.
    const xor = (buf: Buffer) => Buffer.from(buf.map((b, i) => b ^ key[i % key.length]!));
    const stableAdapter = {
      isAvailable: () => true,
      encrypt: (text: string) => xor(Buffer.from(text, 'utf8')),
      decrypt: (data: Buffer) => xor(data).toString('utf8'),
    };
    const persistence = createRemoteHostSecretPersistence(dir, stableAdapter);
    const snapshot = persistence.load();
    const legacyDevice = { ...baseDevice({ deviceId: 'legacy', trustTier: 'trusted' }) };
    delete (legacyDevice as Partial<StoredDevice>).trustTier;
    const next = {
      ...snapshot,
      devices: [baseDevice({ deviceId: 'trusted-1', trustTier: 'trusted' }), legacyDevice],
    };
    persistence.save(next);
    const reloaded = persistence.load();
    expect(reloaded.devices.map(d => d.trustTier)).toEqual(['trusted', 'standard']);
    const metadata = readFileSync(path.join(dir, 'remote-host', 'state.json'), 'utf8');
    expect(JSON.parse(metadata).devices).toEqual([
      { deviceId: 'trusted-1', deviceName: 'Phone', platform: 'android', pairedAt: 100, trustTier: 'trusted' },
      { deviceId: 'legacy', deviceName: 'Phone', platform: 'android', pairedAt: 100, trustTier: 'standard' },
    ]);
    expect(summarizeRemoteHostDevices(reloaded.devices)).toEqual([
      expect.objectContaining({ deviceId: 'trusted-1', trustTier: 'trusted' }),
      expect.objectContaining({ deviceId: 'legacy', trustTier: 'standard' }),
    ]);
  });
});

// ── REQ-1: 서버 3등급 정책 경계 ───────────────────────────────────────────────

const DEVICE_SECRETS: Record<string, string> = {
  'dev-ro': 'a'.repeat(32),
  'dev-std': 'b'.repeat(32),
  'dev-trusted': 'c'.repeat(32),
};
const DEVICE_TIERS: Record<string, DeviceTrustTier> = {
  'dev-ro': 'readonly',
  'dev-std': 'standard',
  'dev-trusted': 'trusted',
};
const ACCESS_TOKEN = 'access-token-phase5';

interface HttpResult { status: number; body: string }

function request(port: number, method: string, reqPath: string, headers: Record<string, string>, body?: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function signed(port: number, deviceId: string, method: string, reqPath: string, body = '', totp?: string): Promise<HttpResult> {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const headers: Record<string, string> = {
    'X-AIStro-Device-Id': deviceId,
    'X-AIStro-Timestamp': String(ts),
    'X-AIStro-Nonce': nonce,
    'X-AIStro-Signature': signRemoteRequest(DEVICE_SECRETS[deviceId]!, {
      method, pathWithQuery: reqPath, timestampSec: ts, nonce, rawBody: body,
    }),
    Authorization: `Bearer ${ACCESS_TOKEN}`,
  };
  if (totp) headers['X-AIStro-Totp'] = totp;
  return request(port, method, reqPath, headers, body === '' ? undefined : body);
}

async function startTrustServer(): Promise<{ port: number; invoke: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> }> {
  const invoke = vi.fn(async (channel: string, requestBody: unknown) => ({ channel, request: requestBody }));
  const send = vi.fn(async () => undefined);
  const deps: RemoteHostServerDeps = {
    hostId: 'host-trust',
    version: '2.0.0',
    resolveDeviceSecret: id => DEVICE_SECRETS[id],
    resolveDeviceTrustTier: id => DEVICE_TIERS[id],
    exchangePairing: async () => null,
    refreshAccessToken: async () => null,
    verifyAccessToken: async token => token === ACCESS_TOKEN,
    verifyTotp: async code => code === '654321',
    invoke,
    send,
  };
  const server = createRemoteHostServer(deps);
  const address = await server.start();
  cleanups.push(() => server.close());
  return { port: address.port, invoke, send };
}

describe('REQ-1: server.ts 3등급 정책 경계', () => {
  it('readonly 기기는 읽기 전용 ALLOW 조회 채널만 허용하고 쓰기·승인·전송은 403 TRUST_TIER_READONLY로 차단한다', async () => {
    const server = await startTrustServer();
    const read = await signed(server.port, 'dev-ro', 'POST', '/api/v1/ipc/invoke/project:list', JSON.stringify({ request: {} }));
    expect(read.status).toBe(200);
    expect(server.invoke).toHaveBeenCalledWith('project:list', {});
    for (const channel of ['chat:history', 'hub:work-tree', 'settings:global-read', 'quota:probe', 'plugins:list']) {
      const result = await signed(server.port, 'dev-ro', 'POST', `/api/v1/ipc/invoke/${channel}`, JSON.stringify({ request: {} }));
      expect(result.status, channel).toBe(200);
    }
    const write = await signed(server.port, 'dev-ro', 'POST', '/api/v1/ipc/invoke/chat:send', JSON.stringify({ request: {} }));
    expect(write.status).toBe(403);
    expect(JSON.parse(write.body)).toEqual({ ok: false, code: 'TRUST_TIER_READONLY' });
    const totpChannel = await signed(server.port, 'dev-ro', 'POST', '/api/v1/ipc/invoke/plugins:install', JSON.stringify({ request: {} }));
    expect(totpChannel.status).toBe(403);
    expect(JSON.parse(totpChannel.body)).toEqual({ ok: false, code: 'TRUST_TIER_READONLY' });
    const approve = await signed(server.port, 'dev-ro', 'POST', '/api/v1/ipc/send/chat:approval-decide', JSON.stringify({ payload: { decision: 'allow-once' } }));
    expect(approve.status).toBe(403);
    expect(JSON.parse(approve.body)).toEqual({ ok: false, code: 'TRUST_TIER_READONLY' });
    const gate = await signed(server.port, 'dev-ro', 'POST', '/api/v1/ipc/send/gate:decide', JSON.stringify({ payload: { decision: 'hold' } }));
    expect(gate.status).toBe(403);
    // E-STOP은 readonly에서도 항상 허용된다.
    const estop = await signed(server.port, 'dev-ro', 'POST', '/api/v1/ipc/send/chain:estop', JSON.stringify({ payload: { active: true } }));
    expect(estop.status).toBe(204);
    expect(server.send).toHaveBeenCalledWith('chain:estop', { active: true });
  });

  it('standard는 TOTP_REQUIRED 채널에 TOTP를 요구하고 trusted는 TOTP 없이 즉시 허용한다', async () => {
    const server = await startTrustServer();
    const body = JSON.stringify({ request: { projectId: 'p1' } });
    const standardDenied = await signed(server.port, 'dev-std', 'POST', '/api/v1/ipc/invoke/project:delete', body);
    expect(standardDenied.status).toBe(403);
    expect(JSON.parse(standardDenied.body)).toEqual({ ok: false, code: 'TOTP_REQUIRED' });

    const trustedAllowed = await signed(server.port, 'dev-trusted', 'POST', '/api/v1/ipc/invoke/project:delete', body);
    expect(trustedAllowed.status).toBe(200);
    expect(server.invoke).toHaveBeenCalledWith('project:delete', { projectId: 'p1' });

    const trustedSend = await signed(server.port, 'dev-trusted', 'POST', '/api/v1/ipc/send/gate:decide', JSON.stringify({ payload: { decision: 'send' } }));
    expect(trustedSend.status).toBe(204);
    expect(server.send).toHaveBeenCalledWith('gate:decide', { decision: 'send' });
  });

  it('LOCAL_ONLY 채널과 1겹 HMAC·2겹 Bearer는 어떤 등급에서도 유지된다', async () => {
    const server = await startTrustServer();
    for (const deviceId of ['dev-ro', 'dev-std', 'dev-trusted']) {
      const localOnly = await signed(server.port, deviceId, 'POST', '/api/v1/ipc/invoke/chat:pick-attachments', JSON.stringify({ request: {} }));
      expect(localOnly.status, deviceId).toBe(403);
      expect(JSON.parse(localOnly.body)).toEqual({ ok: false, code: 'LOCAL_ONLY_CHANNEL' });
      const trustSet = await signed(server.port, deviceId, 'POST', '/api/v1/ipc/invoke/remote-host:device-trust-set', JSON.stringify({ request: {} }));
      expect(JSON.parse(trustSet.body)).toEqual({ ok: false, code: 'LOCAL_ONLY_CHANNEL' });
      const builder = await signed(server.port, deviceId, 'POST', '/api/v1/ipc/invoke/android-builder:install-toolchain', JSON.stringify({ request: {} }));
      expect(JSON.parse(builder.body)).toEqual({ ok: false, code: 'LOCAL_ONLY_CHANNEL' });
    }
    // 2겹 Bearer 누락은 trusted도 거부(401)
    const noBearer = await request(server.port, 'POST', '/api/v1/ipc/invoke/project:delete', (() => {
      const ts = Math.floor(Date.now() / 1000);
      const nonce = randomBytes(16).toString('hex');
      const body = JSON.stringify({ request: { projectId: 'p1' } });
      return {
        'X-AIStro-Device-Id': 'dev-trusted',
        'X-AIStro-Timestamp': String(ts),
        'X-AIStro-Nonce': nonce,
        'X-AIStro-Signature': signRemoteRequest(DEVICE_SECRETS['dev-trusted']!, {
          method: 'POST', pathWithQuery: '/api/v1/ipc/invoke/project:delete', timestampSec: ts, nonce, rawBody: body,
        }),
        'Content-Type': 'application/json',
      };
    })(), JSON.stringify({ request: { projectId: 'p1' } }));
    expect(noBearer.status).toBe(401);
  });

  it('GET /api/v1/health는 인증된 기기의 현재 trustTier를 반환한다', async () => {
    const server = await startTrustServer();
    const ro = await signed(server.port, 'dev-ro', 'GET', '/api/v1/health');
    expect(ro.status).toBe(200);
    expect(JSON.parse(ro.body)).toMatchObject({ hostId: 'host-trust', trustTier: 'readonly' });
    const trusted = await signed(server.port, 'dev-trusted', 'GET', '/api/v1/health');
    expect(JSON.parse(trusted.body)).toMatchObject({ trustTier: 'trusted' });
    // 미인증 요청은 여전히 빈 404 위장이다.
    const unsigned = await request(server.port, 'GET', '/api/v1/health', {});
    expect(unsigned).toEqual({ status: 404, body: '' });
  });
});

// ── REQ-2: android-builder ────────────────────────────────────────────────────

/** 테스트용 최소 ZIP(stored, method 0) 생성기. */
function makeStoredZip(entries: ReadonlyArray<{ name: string; data: string; externalAttributes?: number }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.data, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, dataBuf);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(0, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(entry.externalAttributes ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + dataBuf.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

describe('REQ-2: android-builder 공식 호스트 검증·Zip-Slip 차단', () => {
  it('공식 HTTPS 화이트리스트 호스트만 허용하고 비-HTTPS·사설망·비허용 호스트를 차단한다', () => {
    for (const host of ANDROID_DOWNLOAD_ALLOWED_HOSTS) {
      expect(validateAndroidDownloadUrl(`https://${host}/path/file.zip`).hostname).toBe(host);
    }
    for (const bad of [
      'http://github.com/file.zip',
      'https://192.168.0.10/file.zip',
      'https://127.0.0.1/file.zip',
      'https://localhost/file.zip',
      'https://evil.example.com/file.zip',
      'https://github.com.evil.test/file.zip',
      'https://user:pass@github.com/file.zip',
      'https://github.com:8443/file.zip',
      'not a url',
    ]) {
      expect(() => validateAndroidDownloadUrl(bad), bad).toThrow(AndroidBuilderSecurityError);
    }
  });

  it('Zip-Slip(.. · 절대경로 · 드라이브 경로 · 심볼릭 링크) 항목을 차단한다', () => {
    for (const name of ['../evil.txt', 'a/../../evil.txt', '/etc/passwd', 'C:/Windows/win.ini', 'a\\..\\..\\evil.txt', 'bad\0name']) {
      expect(() => assertSafeZipEntryName(name), name).toThrow(AndroidBuilderSecurityError);
    }
    // UNIX 심볼릭 링크 비트(0o120000)는 차단
    expect(() => assertSafeZipEntryName('link', (0o120777 << 16) >>> 0)).toThrow(AndroidBuilderSecurityError);
    expect(assertSafeZipEntryName('./jdk-17/bin/java.exe')).toBe('jdk-17/bin/java.exe');
  });

  it('extractZipSafely는 안전한 ZIP을 최상위 폴더 제거해 추출하고 악성 ZIP은 디스크에 쓰기 전에 차단한다', () => {
    const dest = tempDir('aistro-zip-ok-');
    const zip = makeStoredZip([
      { name: 'jdk-17/bin/java.exe', data: 'JAVA' },
      { name: 'jdk-17/lib/modules', data: 'MOD' },
    ]);
    extractZipSafely(zip, dest, { stripTopLevel: true });
    expect(readFileSync(path.join(dest, 'bin', 'java.exe'), 'utf8')).toBe('JAVA');
    expect(readFileSync(path.join(dest, 'lib', 'modules'), 'utf8')).toBe('MOD');

    const badDest = tempDir('aistro-zip-bad-');
    const badZip = makeStoredZip([
      { name: 'ok.txt', data: 'OK' },
      { name: '../escape.txt', data: 'EVIL' },
    ]);
    expect(() => extractZipSafely(badZip, badDest)).toThrow(AndroidBuilderSecurityError);
    expect(existsSync(path.join(path.dirname(badDest), 'escape.txt'))).toBe(false);
  });
});

describe('REQ-2: android-builder 탐지·DI 설치·빌드·제거', () => {
  const fakeRunner = (overrides?: Partial<Record<string, (args: readonly string[]) => { stdout: string; stderr: string }>>) =>
    vi.fn<AndroidCommandRunner>(async (file, args) => {
      const key = path.basename(file).replace(/\.(exe|bat|cmd)$/i, '');
      const handler = overrides?.[key];
      if (handler) return handler(args);
      return { stdout: '', stderr: '' };
    });

  it('probeAndroidToolchain은 DI exists·runner로 JDK/SDK/Capacitor 상태를 안전 계산한다', async () => {
    const root = tempDir('aistro-probe-');
    const appRoot = path.join(root, 'app');
    const userDataDir = path.join(root, 'profile');
    const statusEmpty = await probeAndroidToolchain({
      appRoot, userDataDir, platform: 'win32', env: {},
      exists: () => false,
      runner: fakeRunner(),
    });
    expect(statusEmpty).toMatchObject({
      jdkInstalled: false, sdkInstalled: false, capacitorReady: false, readyToBuild: false, estimatedDownloadMb: 450,
    });

    const jdkDir = path.join(userDataDir, 'android-toolchain', 'jdk');
    const javaExe = path.join(jdkDir, 'bin', 'java.exe');
    const sdkDir = path.join(userDataDir, 'android-toolchain', 'sdk');
    const capacitorDir = path.join(appRoot, 'mobile', 'node_modules', '@capacitor', 'android');
    const present = new Set([
      javaExe.toLowerCase(),
      sdkDir.toLowerCase(),
      path.join(sdkDir, 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat').toLowerCase(),
      path.join(sdkDir, 'platform-tools').toLowerCase(),
      path.join(sdkDir, 'platforms', 'android-35').toLowerCase(),
      path.join(sdkDir, 'build-tools', '35.0.0').toLowerCase(),
      capacitorDir.toLowerCase(),
    ]);
    const statusReady = await probeAndroidToolchain({
      appRoot, userDataDir, platform: 'win32', env: {},
      exists: target => present.has(path.resolve(target).toLowerCase()),
      runner: fakeRunner({ java: () => ({ stdout: '', stderr: 'openjdk version "17.0.9" 2024-10-15' }) }),
    });
    expect(statusReady).toMatchObject({
      jdkInstalled: true, jdkVersion: '17.0.9', jdkPath: jdkDir,
      sdkInstalled: true, sdkPath: sdkDir,
      capacitorReady: true, readyToBuild: true, estimatedDownloadMb: 450,
    });
  });

  it('installAndroidToolchain은 공식 URL로 DI 다운로드 → 안전 해제 → sdkmanager/npm 실행 → 진행률 보고한다', async () => {
    const root = tempDir('aistro-install-');
    const appRoot = path.join(root, 'app');
    const userDataDir = path.join(root, 'profile');
    mkdirSync(path.join(appRoot, 'mobile'), { recursive: true });
    const jdkZip = makeStoredZip([{ name: 'jdk-17.0.9/bin/java.exe', data: 'JAVA' }]);
    const sdkZip = makeStoredZip([{ name: 'cmdline-tools/bin/sdkmanager.bat', data: 'SDK' }]);
    const requestedUrls: string[] = [];
    const downloader: AndroidFileDownloader = async (url, destFile, onProgress) => {
      requestedUrls.push(url);
      const data = url.includes('adoptium') ? jdkZip : sdkZip;
      writeFileSync(destFile, data);
      onProgress?.(data.length, data.length);
    };
    const phases: string[] = [];
    const runner = vi.fn<AndroidCommandRunner>(async (file, _args, options) => {
      const base = path.basename(file);
      if (base === 'java.exe') return { stdout: '', stderr: 'openjdk version "17.0.9"' };
      if (base === 'sdkmanager.bat') {
        const sdkDir = path.join(userDataDir, 'android-toolchain', 'sdk');
        mkdirSync(path.join(sdkDir, 'platform-tools'), { recursive: true });
        mkdirSync(path.join(sdkDir, 'platforms', 'android-35'), { recursive: true });
        mkdirSync(path.join(sdkDir, 'build-tools', '35.0.0'), { recursive: true });
        expect(options?.env?.JAVA_HOME).toBe(path.join(userDataDir, 'android-toolchain', 'jdk'));
        expect(options?.env?.ANDROID_HOME).toBe(sdkDir);
        expect(options?.input).toContain('y');
        return { stdout: 'done', stderr: '' };
      }
      if (base === 'npm.cmd' || base === 'npm') {
        expect(options?.cwd).toBe(path.join(appRoot, 'mobile'));
        mkdirSync(path.join(appRoot, 'mobile', 'node_modules', '@capacitor', 'android'), { recursive: true });
        return { stdout: '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    });
    const status = await installAndroidToolchain({
      appRoot, userDataDir, platform: 'win32', env: {}, downloader, runner,
      onProgress: progress => { phases.push(progress.phase); },
    });
    expect(requestedUrls).toEqual([
      'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse',
      'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip',
    ]);
    expect(phases).toEqual(expect.arrayContaining([
      'downloading-jdk', 'extracting-jdk', 'downloading-sdk', 'installing-sdk-packages', 'installing-capacitor', 'done',
    ]));
    expect(status).toMatchObject({ jdkInstalled: true, sdkInstalled: true, capacitorReady: true, readyToBuild: true });
    expect(existsSync(path.join(userDataDir, 'android-toolchain', 'jdk', 'bin', 'java.exe'))).toBe(true);
    const sdkmanagerCalls = runner.mock.calls.filter(([file]) => path.basename(file) === 'sdkmanager.bat');
    expect(sdkmanagerCalls).toHaveLength(2);
    expect(sdkmanagerCalls[1]?.[1]).toEqual(expect.arrayContaining(['platform-tools', 'platforms;android-35', 'build-tools;35.0.0']));
  });

  it('buildAndroidApk는 도구 미준비 시 즉시 실패하고 준비 시 웹 빌드→Capacitor→Gradle→APK 복사·SHA-256을 수행한다', async () => {
    const root = tempDir('aistro-build-');
    const appRoot = path.join(root, 'app');
    const userDataDir = path.join(root, 'profile');
    const notReady = await buildAndroidApk({
      appRoot, userDataDir, version: '2.0.0', platform: 'win32', env: {},
      exists: () => false, runner: fakeRunner(),
    });
    expect(notReady.ok).toBe(false);
    expect(notReady.error).toContain('준비되지 않았습니다');

    const jdkDir = path.join(userDataDir, 'android-toolchain', 'jdk');
    const sdkDir = path.join(userDataDir, 'android-toolchain', 'sdk');
    const androidDir = path.join(appRoot, 'mobile', 'android');
    const gradlew = path.join(androidDir, 'gradlew.bat');
    const builtApk = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
    const present = new Set([
      path.join(jdkDir, 'bin', 'java.exe'),
      sdkDir,
      path.join(sdkDir, 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat'),
      path.join(sdkDir, 'platform-tools'), path.join(sdkDir, 'platforms', 'android-35'),
      path.join(sdkDir, 'build-tools', '35.0.0'),
      path.join(appRoot, 'mobile', 'node_modules', '@capacitor', 'android'),
      gradlew,
    ].map(target => path.resolve(target).toLowerCase()));
    const phases: string[] = [];
    const runner = vi.fn<AndroidCommandRunner>(async (file, args, options) => {
      const base = path.basename(file);
      if (base === 'java.exe') return { stdout: '', stderr: 'openjdk version "17.0.9"' };
      if (base === 'gradlew.bat') {
        expect(options?.env?.JAVA_HOME).toBe(jdkDir);
        expect(options?.env?.ANDROID_HOME).toBe(sdkDir);
        expect(args).toEqual(['assembleDebug']);
        mkdirSync(path.dirname(builtApk), { recursive: true });
        writeFileSync(builtApk, 'APK-BYTES');
        return { stdout: 'BUILD SUCCESSFUL', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    });
    const result = await buildAndroidApk({
      appRoot, userDataDir, version: '2.0.0', platform: 'win32', env: {},
      exists: target => present.has(path.resolve(target).toLowerCase()),
      runner,
      onProgress: progress => { phases.push(progress.phase); },
    });
    expect(result.ok).toBe(true);
    expect(result.apkPath).toBe(path.join(appRoot, 'release', 'mobile', 'AI-Stro-Mobile-2.0.0.apk'));
    expect(readFileSync(result.apkPath!, 'utf8')).toBe('APK-BYTES');
    expect(result.sizeBytes).toBe(9);
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(phases).toEqual(expect.arrayContaining(['building-web', 'syncing-capacitor', 'building-apk', 'done']));
    // cap add android는 android 폴더가 없고 cap cli가 없으므로 npx cap add android 호출 후 sync android 호출
    const capCalls = runner.mock.calls.filter(([file]) => path.basename(file).startsWith('npx'));
    expect(capCalls.map(call => call[1])).toEqual([
      ['cap', 'add', 'android'],
      ['cap', 'sync', 'android'],
    ]);
  });

  it('removeAndroidToolchain은 userDataDir/android-toolchain만 삭제하고 외부 경로는 건드리지 않는다', () => {
    const root = tempDir('aistro-remove-');
    const userDataDir = path.join(root, 'profile');
    const toolchain = path.join(userDataDir, 'android-toolchain');
    mkdirSync(path.join(toolchain, 'jdk'), { recursive: true });
    writeFileSync(path.join(toolchain, 'jdk', 'file.txt'), 'x');
    const outside = path.join(root, 'outside.txt');
    writeFileSync(outside, 'keep');
    const status = removeAndroidToolchain({ userDataDir, platform: 'win32' });
    expect(existsSync(toolchain)).toBe(false);
    expect(readFileSync(outside, 'utf8')).toBe('keep');
    expect(status).toMatchObject({ jdkInstalled: false, sdkInstalled: false, readyToBuild: false });
  });
});

// ── REQ-3: app-services 실배선 ────────────────────────────────────────────────

describe('REQ-3: app-services 3.13.0 핸들러 실배선', () => {
  it('android-builder:status/remove-toolchain과 remote-host:device-trust-set가 실제 서비스에 연결된다', async () => {
    const root = tempDir('aistro-phase5-services-');
    const push = vi.fn<PushFn>();
    const services = await createAppServices({
      userDataDir: root, resourcesPath: root, push, updater: { disabled: true },
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });
    try {
      const { invoke } = services.handlers;
      const status = await invoke['android-builder:status']({});
      expect(status).toMatchObject({ estimatedDownloadMb: 450 });
      expect(typeof status.readyToBuild).toBe('boolean');
      const trustedMissing = await invoke['remote-host:device-trust-set']({ deviceId: 'missing', trustTier: 'trusted' });
      expect(trustedMissing).toEqual({ ok: false, error: 'device-not-found' });
      const removed = await invoke['android-builder:remove-toolchain']({});
      expect(removed).toMatchObject({ ok: true, status: { readyToBuild: false } });
      expect(push.mock.calls.some(([channel]) => channel === 'android-builder:progress')).toBe(true);
    } finally {
      await services.dispose();
    }
  });
});
