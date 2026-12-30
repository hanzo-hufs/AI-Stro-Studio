import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The standalone Node CLI has no TypeScript declaration.
import { applyAndroidNativePatches } from '../../scripts/apply-android-native-patches.mjs';

import {
  DeviceStore,
  buildUsbPairDeepLink,
  classifyRemoteInvokeChannel,
  createRemoteHostService,
  evaluateRemoteHostPrerequisites,
  runUsbPair,
  signRemoteRequest,
  type RemoteHostService,
  type RemoteHostServiceDeps,
} from '../../src/main/remote-host/index.js';
import { INVOKE_CHANNELS } from '../../src/main/ipc/channels';
import { INVOKE_SCHEMAS } from '../../src/main/ipc/schemas';
import { IPC, IPC_CONTRACT_VERSION } from '../../contracts/ipc-channels';

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: () => undefined },
  ipcRenderer: { invoke: vi.fn(), send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}));

// DEC-610(Q-403): OTP 기본 해제 · 초경량 v:2 QR · 물리 USB 바로 연결 · Android 딥링크 패치.

const VALID_TOTP = '654321';
const LAN_URL = 'http://192.168.0.24:48712';
const GIST_ID = 'abcdef123456';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

interface HttpResult { readonly status: number; readonly body: string }

function plainRequest(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function signedRequest(port: number, o: {
  path: string; body: string; deviceId: string; secret: string; token?: string;
}): Promise<HttpResult> {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const signature = signRemoteRequest(o.secret, { method: 'POST', pathWithQuery: o.path, timestampSec: ts, nonce, rawBody: o.body });
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-AIStro-Device-Id': o.deviceId,
    'X-AIStro-Timestamp': String(ts),
    'X-AIStro-Nonce': nonce,
    'X-AIStro-Signature': signature,
    ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}),
  };
  return plainRequest(port, 'POST', o.path, headers, o.body);
}

async function startService(overrides: Partial<RemoteHostServiceDeps> = {}): Promise<{ service: RemoteHostService; port: number; invoke: ReturnType<typeof vi.fn> }> {
  const invoke = vi.fn(async (channel: string, request: unknown) => ({ channel, request }));
  const service = createRemoteHostService({
    hostId: 'host-q403-001',
    version: '2.1.1',
    verifyTotp: (code) => code === VALID_TOTP,
    invoke,
    send: vi.fn(async () => undefined),
    tunnelConfig: { mode: 'none' },
    gistConfig: { token: 'gist-token', gistId: GIST_ID, encKey32: randomBytes(32) },
    lanUrl: LAN_URL,
    port: 0,
    bindHost: '127.0.0.1',
    ...overrides,
  });
  cleanups.push(() => service.stop());
  const status = await service.start();
  if (status.port === null) throw new Error('서비스 포트 없음');
  return { service, port: status.port, invoke };
}

async function pairWithoutOtp(service: RemoteHostService, port: number): Promise<{
  qr: Record<string, unknown>;
  exchange: HttpResult;
  issued: Record<string, unknown> & { deviceId: string; deviceSecret: string; accessToken: string };
}> {
  const offer = service.beginPairing();
  const qr = JSON.parse(offer.qrPayload) as Record<string, unknown>;
  // totpCode 자체를 생략한다(OTP 미설정 기기).
  const body = JSON.stringify({ pairSessionId: offer.pairSessionId, pairCode: offer.pairCode, deviceName: '탭 S9', platform: 'android' });
  const exchange = await signedRequest(port, { path: '/api/v1/pair/exchange', body, deviceId: offer.pairSessionId, secret: String(qr.k) });
  return { qr, exchange, issued: JSON.parse(exchange.body) };
}

const invokeBody = (request: unknown): string => JSON.stringify({ request });

describe('REQ-1: Google OTP 기본 해제', () => {
  const base = {
    encryptionAvailable: true, cloudflaredInstalled: true, hasGithubToken: true,
    namedTunnelDomainSet: true, hasNamedTunnelToken: true,
  };

  it('OTP 미등록이어도 준비 완료이고 누락 목록에 OTP가 없다(totpEnrolled는 참고용 유지)', () => {
    const res = evaluateRemoteHostPrerequisites({ ...base, totpEnrolled: false });
    expect(res.totpEnrolled).toBe(false);
    expect(res.readyForMode).toEqual({ lan: true, quick: true, named: true });
    expect(JSON.stringify(res.missingByMode)).not.toContain('OTP');
    const lacking = evaluateRemoteHostPrerequisites({ ...base, totpEnrolled: false, encryptionAvailable: false });
    expect(lacking.readyForMode.lan).toBe(false);
    expect(lacking.missingByMode.lan).toEqual(['로컬 암호화 저장소(safeStorage)']);
  });

  it('신규 페어링 세션 기본 등급은 trusted이고 명시 하향·requirePairingTotp는 유지된다', async () => {
    const store = new DeviceStore({ verifyTotp: (code) => code === VALID_TOTP });
    expect(store.createPairingSession().defaultTrustTier).toBe('trusted');
    expect(store.createPairingSession({ defaultTrustTier: 'standard' }).defaultTrustTier).toBe('standard');
    expect(store.createPairingSession({ defaultTrustTier: 'readonly' }).defaultTrustTier).toBe('readonly');

    const strict = new DeviceStore({ verifyTotp: (code) => code === VALID_TOTP, requirePairingTotp: true });
    const session = strict.createPairingSession();
    const input = { pairSessionId: session.pairSessionId, pairCode: session.pairCode, deviceName: 'd', platform: 'p' };
    expect(await strict.exchangePairing({ ...input, totpCode: '' })).toEqual({ ok: false });
    expect(await strict.exchangePairing({ ...input, totpCode: '111111' })).toEqual({ ok: false });
    expect((await strict.exchangePairing({ ...input, totpCode: VALID_TOTP })).ok).toBe(true);
  });

  it('OTP 없이 페어링되고 trusted 기기는 TOTP_REQUIRED 채널을 헤더 없이 통과하며 강등·LOCAL_ONLY는 차단 유지된다', async () => {
    const { service, port, invoke } = await startService();
    const { exchange, issued } = await pairWithoutOtp(service, port);
    expect(exchange.status).toBe(200);
    expect(issued.trustTier).toBe('trusted');
    expect(service.listDevices()[0]?.trustTier).toBe('trusted');

    const call = (channel: string, request: unknown) => signedRequest(port, {
      path: `/api/v1/ipc/invoke/${channel}`, body: invokeBody(request),
      deviceId: issued.deviceId, secret: issued.deviceSecret, token: issued.accessToken,
    });

    // trusted: OTP 없이 고위험 채널 통과
    expect(classifyRemoteInvokeChannel('project:delete')).toBe('TOTP_REQUIRED');
    expect((await call('project:delete', { projectId: 'p-1' })).status).toBe(200);
    expect(invoke).toHaveBeenCalledWith('project:delete', { projectId: 'p-1' });

    // LOCAL_ONLY는 trusted여도 차단
    for (const channel of ['remote-host:usb-pair', 'setup:api-key-set', 'setup:api-key-clear', 'setup:helper-send', 'setup:helper-abort']) {
      const local = await call(channel, {});
      expect(local.status).toBe(403);
      expect(JSON.parse(local.body)).toEqual({ ok: false, code: 'LOCAL_ONLY_CHANNEL' });
      expect(invoke).not.toHaveBeenCalledWith(channel, expect.anything());
    }

    // standard로 하향하면 기존 TOTP 요구 복귀
    service.setDeviceTrustTier(issued.deviceId, 'standard');
    const needTotp = await call('project:delete', { projectId: 'p-2' });
    expect(needTotp.status).toBe(403);
    expect(JSON.parse(needTotp.body)).toEqual({ ok: false, code: 'TOTP_REQUIRED' });

    // readonly로 하향하면 쓰기 차단
    service.setDeviceTrustTier(issued.deviceId, 'readonly');
    const ro = await call('project:delete', { projectId: 'p-3' });
    expect(ro.status).toBe(403);
    expect(JSON.parse(ro.body)).toEqual({ ok: false, code: 'TRUST_TIER_READONLY' });
  });

  it('requirePairingTotp: true인 호스트는 OTP 없는 교환을 거부한다', async () => {
    const { service, port } = await startService({ requirePairingTotp: true });
    const { exchange } = await pairWithoutOtp(service, port);
    expect(exchange.status).toBe(401);
  });
});

describe('REQ-1: 초경량 v:2 QR + 교환 응답 메타', () => {
  it('QR은 200자 이하이고 hostId·gist*·endpoints·null 키가 없으며 존재하는 URL만 담는다', async () => {
    const { service } = await startService();
    const offer = service.beginPairing();
    expect(offer.qrPayload.length).toBeLessThanOrEqual(200);
    const qr = JSON.parse(offer.qrPayload) as Record<string, unknown>;
    expect(qr).toMatchObject({ v: 2, s: offer.pairSessionId, c: offer.pairCode, l: LAN_URL });
    expect(qr.k).toMatch(/^[a-f0-9]{64}$/);
    for (const forbidden of ['hostId', 'gistHostId', 'gistId', 'gistEncKey', 'endpoints', 'pairSecret', 'lanUrl']) {
      expect(qr).not.toHaveProperty(forbidden);
    }
    expect(Object.values(qr)).not.toContain(null);
    expect(qr).not.toHaveProperty('n');
    expect(qr).not.toHaveProperty('q');
    expect(qr).not.toHaveProperty('u');
  });

  it('usbUrl 옵션은 u 키로만 추가된다', async () => {
    const { service } = await startService();
    const qr = JSON.parse(service.beginPairing({ usbUrl: 'http://127.0.0.1:9' }).qrPayload) as Record<string, unknown>;
    expect(qr.u).toBe('http://127.0.0.1:9');
  });

  it('교환 응답에 기존 필드와 hostId·gist*·endpoints가 함께 내려온다', async () => {
    const encKey = randomBytes(32);
    const { service, port } = await startService({ gistConfig: { token: 't', gistId: GIST_ID, encKey32: encKey } });
    const { exchange, issued } = await pairWithoutOtp(service, port);
    expect(exchange.status).toBe(200);
    expect(issued.deviceSecret).toMatch(/^[a-f0-9]{64}$/);
    expect(issued.accessToken).toMatch(/^[a-f0-9]{64}$/);
    expect(issued).toMatchObject({
      hostId: 'host-q403-001',
      gistId: GIST_ID,
      gistEncKey: Buffer.from(encKey).toString('base64'),
      endpoints: { lanUrl: LAN_URL, namedTunnelUrl: null, quickTunnelUrl: null },
    });
    expect(typeof issued.gistHostId).toBe('string');
    expect(issued.endpoints).toHaveProperty('tailscaleUrl');
  });
});

describe('REQ-2: usb-pair', () => {
  const ADB = 'adb-test';
  const SERIAL = 'R58M123ABC';
  const SECRET = 's'.repeat(64);
  const QR = JSON.stringify({ v: 2, s: 'sess', c: '123456', k: SECRET, u: 'http://127.0.0.1:8631', l: LAN_URL });

  function makeRunner(opts: { devices?: string; installed?: readonly string[]; failOn?: string } = {}) {
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const runner = vi.fn(async (file: string, args: readonly string[]) => {
      calls.push({ file, args });
      const joined = args.join(' ');
      if (opts.failOn && joined.includes(opts.failOn)) {
        throw new Error(`Command failed: ${file} ${joined}`);
      }
      let stdout = '';
      if (joined === 'devices -l') {
        stdout = opts.devices ?? `List of devices attached\n${SERIAL}\tdevice usb:1-1 product:gts9 model:SM_X916 device:gts9\n`;
      } else if (args.includes('pm')) {
        const pkg = args[args.length - 1] as string;
        stdout = opts.installed?.includes(pkg) ? `package:${pkg}\n` : '';
      }
      return { stdout, stderr: '', stdoutBuffer: Buffer.from(stdout) };
    });
    return { runner, calls };
  }

  const beginPairing = vi.fn((options: { defaultTrustTier?: string; usbUrl?: string }) => {
    void options;
    return { qrPayload: QR, pairSessionId: 'sess', pairCode: '123456', expiresAt: Date.now() + 60_000 };
  });

  it('reverse + 딥링크 am start를 shell:false 인자 배열로 실행한다', async () => {
    beginPairing.mockClear();
    const { runner, calls } = makeRunner({ installed: ['com.aistro.tablet'] });
    const result = await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner });
    expect(result).toEqual({ ok: true, serial: SERIAL, packageId: 'com.aistro.tablet', port: 8631 });
    expect(beginPairing).toHaveBeenCalledWith({ defaultTrustTier: 'trusted', usbUrl: 'http://127.0.0.1:8631' });
    expect(calls.every(({ file, args }) => file === ADB && Array.isArray(args) && args.every((a) => typeof a === 'string'))).toBe(true);
    expect(calls.some(({ args }) => args.join(' ') === `-s ${SERIAL} reverse tcp:8631 tcp:8631`)).toBe(true);
    const start = calls.at(-1)!.args;
    expect(start.slice(0, 7)).toEqual(['-s', SERIAL, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW']);
    expect(start.at(-1)).toBe('com.aistro.tablet');
    const uri = start[start.indexOf('-d') + 1] as string;
    expect(uri).toMatch(/^'aistro:\/\/pair\?d=[A-Za-z0-9_-]+'$/);
    const encoded = uri.slice("'aistro://pair?d=".length, -1);
    expect(Buffer.from(encoded, 'base64url').toString('utf8')).toBe(QR);
    expect(buildUsbPairDeepLink(QR)).toBe(`aistro://pair?d=${encoded}`);
  });

  it('packageId 지정이 우선하고 모바일 앱만 설치된 기기는 모바일 패키지를 고른다', async () => {
    const mobile = makeRunner({ installed: ['studio.aistro.mobile'] });
    expect((await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: mobile.runner })).packageId).toBe('studio.aistro.mobile');
    const both = makeRunner({ installed: ['com.aistro.tablet', 'studio.aistro.mobile'] });
    expect((await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: both.runner, packageId: 'studio.aistro.mobile' })).packageId)
      .toBe('studio.aistro.mobile');
    const none = makeRunner({ installed: [] });
    const result = await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: none.runner });
    expect(result.ok).toBe(false);
    expect(none.calls.some(({ args }) => args.includes('reverse'))).toBe(false);
  });

  it.each(['', '-s', '-evil', 'a b', 'a;rm', 'a$(x)', 'x'.repeat(65), '../x'])('잘못된 serial(%j)은 adb 실행 전에 거부한다', async (serial) => {
    const { runner } = makeRunner({ installed: ['com.aistro.tablet'] });
    const result = await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner, serial });
    expect(result.ok).toBe(false);
    expect(runner).not.toHaveBeenCalled();
  });

  it('device 상태의 물리 기기만 대상으로 하며 에뮬레이터·unauthorized는 제외하고 2대 이상이면 serial을 요구한다', async () => {
    const mixed = makeRunner({
      devices: `List of devices attached\nemulator-5554\tdevice\nAAAA1111\tunauthorized\n${SERIAL}\tdevice\n`,
      installed: ['com.aistro.tablet'],
    });
    expect((await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: mixed.runner })).serial).toBe(SERIAL);

    const two = makeRunner({ devices: 'List of devices attached\nAAAA1111\tdevice\nBBBB2222\tdevice\n', installed: ['com.aistro.tablet'] });
    expect((await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: two.runner })).ok).toBe(false);
    expect((await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: two.runner, serial: 'BBBB2222' })).serial).toBe('BBBB2222');
    expect((await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: two.runner, serial: 'CCCC3333' })).ok).toBe(false);

    const emulatorOnly = makeRunner({ devices: 'List of devices attached\nemulator-5554\tdevice\n' });
    expect((await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner: emulatorOnly.runner })).ok).toBe(false);
  });

  it('adb 실패 시 오류에 pairSecret·base64url 원문이 남지 않는다', async () => {
    const { runner } = makeRunner({ installed: ['com.aistro.tablet'], failOn: 'am start' });
    const result = await runUsbPair({ adbPath: ADB, port: 8631, beginPairing, runner });
    expect(result.ok).toBe(false);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain(Buffer.from(QR).toString('base64url'));
    expect(serialized).not.toContain('aistro://pair');
  });

  it('usb-pair.ts는 셸을 쓰지 않는다', () => {
    const source = readFileSync(join(__dirname, '../../src/main/remote-host/usb-pair.ts'), 'utf8');
    expect(source).not.toMatch(/shell:\s*true|child_process|exec\(|spawn\(/);
  });
});

describe('REQ-2: C-02 3.26.0 계약 배선', () => {
  it('remote-host:usb-pair가 계약·채널·preload·스키마·정책에 일관되게 배선된다', async () => {
    const { PRELOAD_INVOKE_CHANNELS } = await import('../../src/main/preload');
    expect(IPC_CONTRACT_VERSION).toBe('3.26.0');
    expect(IPC.remoteHostUsbPair).toBe('remote-host:usb-pair');
    expect(INVOKE_CHANNELS).toContain('remote-host:usb-pair');
    expect(PRELOAD_INVOKE_CHANNELS).toContain('remote-host:usb-pair');
    expect(classifyRemoteInvokeChannel('remote-host:usb-pair')).toBe('LOCAL_ONLY');
    const schema = INVOKE_SCHEMAS['remote-host:usb-pair'];
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ serial: 'R58M123ABC', packageId: 'com.aistro.tablet' }).success).toBe(true);
    expect(schema.safeParse({ serial: 'a;b' }).success).toBe(false);
    expect(schema.safeParse({ packageId: 'evil.pkg' }).success).toBe(false);
    expect(schema.safeParse({ extra: 1 }).success).toBe(false);
  });
});

describe('REQ-2: Android aistro://pair 네이티브 패치', () => {
  it('2회 반복 적용해도 동일하고 딥링크 필터·1회성 브리지가 정확히 한 번만 주입된다', () => {
    const appRoot = mkdtempSync(join(tmpdir(), 'aistro-pair-'));
    try {
      const fixtures = [
        ['mobile', 'studio.aistro.mobile', 'public class MainActivity extends BridgeActivity {}'],
        ['tablet', 'com.aistro.tablet', `public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle state) {
        registerPlugin(OtherPlugin.class);
        super.onCreate(state);
    }
}`],
      ] as const;
      const paths = fixtures.map(([target, packageName, activity]) => {
        const main = join(appRoot, target, 'android', 'app', 'src', 'main');
        const java = join(main, 'java', ...packageName.split('.'));
        mkdirSync(java, { recursive: true });
        writeFileSync(join(java, 'MainActivity.java'), `package ${packageName};\nimport com.getcapacitor.BridgeActivity;\n${activity}\n`);
        writeFileSync(join(main, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:allowBackup="true">
        <activity android:name=".MainActivity" android:launchMode="singleTask" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>\n`);
        return { vault: join(java, 'SecureVaultPlugin.java'), activity: join(java, 'MainActivity.java'), manifest: join(main, 'AndroidManifest.xml') };
      });
      applyAndroidNativePatches({ appRoot });
      const read = () => paths.map((p) => ({
        vault: readFileSync(p.vault, 'utf8'), activity: readFileSync(p.activity, 'utf8'), manifest: readFileSync(p.manifest, 'utf8'),
      }));
      const first = read();
      applyAndroidNativePatches({ appRoot });
      applyAndroidNativePatches({ appRoot });
      expect(read()).toEqual(first);

      for (const { vault, activity, manifest } of first) {
        expect(manifest.match(/android:scheme="aistro"/g)).toHaveLength(1);
        expect(manifest.match(/android:host="pair"/g)).toHaveLength(1);
        expect(manifest).toContain('android.intent.category.BROWSABLE');
        expect(manifest).toContain('android.intent.action.MAIN');
        expect(vault.match(/public void consumePendingPairUrl\(PluginCall call\)/g)).toHaveLength(1);
        expect(vault).toContain('public static synchronized void capturePairIntent');
        expect(vault).toContain('pendingPairUrl = null;');
        expect(vault).not.toMatch(/\bLog\.|android\.util\.Log/);
        expect(activity.match(/capturePairIntent\(getIntent\(\)\)/g)).toHaveLength(1);
        expect(activity.match(/protected void onNewIntent/g)).toHaveLength(1);
        expect(activity.match(/AISTRO-PAIR-BEGIN/g)).toHaveLength(1);
        expect(activity.match(/registerPlugin\(SecureVaultPlugin\.class\);/g)).toHaveLength(1);
        expect(activity.trimEnd().endsWith('}')).toBe(true);
      }
      expect(first[1]?.activity).toContain('registerPlugin(OtherPlugin.class);');
    } finally {
      rmSync(appRoot, { recursive: true, force: true });
    }
  });
});
