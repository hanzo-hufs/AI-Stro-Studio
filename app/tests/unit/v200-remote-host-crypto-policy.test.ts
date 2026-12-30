import { describe, expect, it, vi } from 'vitest';

// preload 모듈은 최상단에서 electron을 불러오므로 채널 목록 상수만 검증하도록 가짜 electron을 주입한다.
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: () => undefined },
  ipcRenderer: { invoke: async () => undefined, send: () => undefined, on: () => undefined, removeListener: () => undefined },
  webUtils: { getPathForFile: () => '' },
}));

import {
  BruteForceLockout,
  DEFAULT_LOCKOUT_DURATION_MS,
  DEFAULT_LOCKOUT_MAX_FAILURES,
  NONCE_REPLAY_MAX_ENTRIES,
  NONCE_REPLAY_TTL_MS,
  NonceReplayGuard,
  REMOTE_EVENT_ALLOW_CHANNELS,
  REMOTE_INVOKE_ALLOW_CHANNELS,
  REMOTE_INVOKE_LOCAL_ONLY_CHANNELS,
  REMOTE_INVOKE_TOTP_CHANNELS,
  buildRemoteRequestSignatureBase,
  classifyRemoteInvokeChannel,
  classifyRemoteSendChannel,
  decryptGistEndpointPayload,
  deriveGistHostId,
  encryptGistEndpointPayload,
  isRemoteEventAllowed,
  sha256Hex,
  signRemoteRequest,
  verifyRemoteRequest,
  type GistEndpointEnvelope,
  type GistEndpointPlaintext,
} from '../../src/main/remote-host/index.js';
import { PRELOAD_EVENT_CHANNELS, PRELOAD_INVOKE_CHANNELS, PRELOAD_SEND_CHANNELS } from '../../src/main/preload.js';

// ---------------------------------------------------------------------------
// REQ-1 1겹 HMAC-SHA256 요청 서명·검증
// ---------------------------------------------------------------------------

const DEVICE_SECRET = '0123456789abcdef0123456789abcdef';
const DEVICES: Record<string, string> = { 'device-a': DEVICE_SECRET };

function signedHeaders(overrides: { method?: string; path?: string; ts?: number; nonce?: string; body?: string; secret?: string } = {}) {
  const method = overrides.method ?? 'POST';
  const path = overrides.path ?? '/api/v1/ipc/invoke/chat:send?x=1';
  const ts = overrides.ts ?? 1_700_000_000;
  const nonce = overrides.nonce ?? 'a'.repeat(32);
  const body = overrides.body ?? '{"request":{"sessionId":"s1"}}';
  const signature = signRemoteRequest(overrides.secret ?? DEVICE_SECRET, {
    method, pathWithQuery: path, timestampSec: ts, nonce, rawBody: body,
  });
  return {
    method, path, ts, nonce, body,
    headers: {
      'X-AIStro-Device-Id': 'device-a',
      'X-AIStro-Timestamp': String(ts),
      'X-AIStro-Nonce': nonce,
      'X-AIStro-Signature': signature,
    },
  };
}

describe('crypto-auth 1겹 HMAC-SHA256 서명·검증', () => {
  it('서명 원문은 계약된 5줄 형식과 일치한다', () => {
    const body = '{"hello":"세계"}';
    expect(buildRemoteRequestSignatureBase({
      method: 'post', pathWithQuery: '/api/v1/health?afterSeq=5', timestampSec: 1_700_000_000, nonce: 'n1', rawBody: body,
    })).toBe(`POST\n/api/v1/health?afterSeq=5\n1700000000\nn1\n${sha256Hex(body)}`);
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex(undefined)).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('정상 서명 요청을 통과시키고 같은 Nonce는 2회 재전송을 차단한다', () => {
    const guard = new NonceReplayGuard();
    const signed = signedHeaders();
    const resolve = (id: string) => DEVICES[id];
    const first = verifyRemoteRequest({
      headers: signed.headers, method: signed.method, pathWithQuery: signed.path, rawBody: signed.body,
      nowSec: signed.ts + 5, resolveDeviceSecret: resolve, replayGuard: guard,
    });
    expect(first).toEqual({ ok: true, deviceId: 'device-a', timestampSec: signed.ts, nonce: signed.nonce });
    const replay = verifyRemoteRequest({
      headers: signed.headers, method: signed.method, pathWithQuery: signed.path, rawBody: signed.body,
      nowSec: signed.ts + 6, resolveDeviceSecret: resolve, replayGuard: guard,
    });
    expect(replay).toEqual({ ok: false, reason: 'nonce-replayed' });
  });

  it('헤더 이름은 대소문자를 구분하지 않고 헤더 누락·미등록 기기를 거부한다', () => {
    const signed = signedHeaders();
    const lower = Object.fromEntries(Object.entries(signed.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const ok = verifyRemoteRequest({
      headers: lower, method: signed.method, pathWithQuery: signed.path, rawBody: signed.body,
      nowSec: signed.ts, resolveDeviceSecret: (id) => DEVICES[id],
    });
    expect(ok.ok).toBe(true);
    const missing = { ...signed.headers } as Record<string, string>;
    delete missing['X-AIStro-Nonce'];
    expect(verifyRemoteRequest({
      headers: missing, method: signed.method, pathWithQuery: signed.path, rawBody: signed.body,
      nowSec: signed.ts, resolveDeviceSecret: (id) => DEVICES[id],
    })).toEqual({ ok: false, reason: 'missing-header' });
    expect(verifyRemoteRequest({
      headers: { ...signed.headers, 'X-AIStro-Device-Id': 'unknown-device' }, method: signed.method,
      pathWithQuery: signed.path, rawBody: signed.body, nowSec: signed.ts, resolveDeviceSecret: (id) => DEVICES[id],
    })).toEqual({ ok: false, reason: 'unknown-device' });
  });

  it('본문 1바이트·경로·메서드 변조는 서명 불일치로 차단한다', () => {
    const signed = signedHeaders();
    const resolve = (id: string) => DEVICES[id];
    const at = signed.ts + 1;
    expect(verifyRemoteRequest({
      headers: signed.headers, method: signed.method, pathWithQuery: signed.path, rawBody: '{"request":{"sessionId":"s2"}}',
      nowSec: at, resolveDeviceSecret: resolve, replayGuard: new NonceReplayGuard(),
    })).toEqual({ ok: false, reason: 'signature-mismatch' });
    expect(verifyRemoteRequest({
      headers: signed.headers, method: signed.method, pathWithQuery: '/api/v1/ipc/invoke/chat:send?x=2', rawBody: signed.body,
      nowSec: at, resolveDeviceSecret: resolve, replayGuard: new NonceReplayGuard(),
    })).toEqual({ ok: false, reason: 'signature-mismatch' });
    expect(verifyRemoteRequest({
      headers: signed.headers, method: 'GET', pathWithQuery: signed.path, rawBody: signed.body,
      nowSec: at, resolveDeviceSecret: resolve, replayGuard: new NonceReplayGuard(),
    })).toEqual({ ok: false, reason: 'signature-mismatch' });
  });

  it('타임스탬프 오차 30초까지 허용하고 31초는 만료로 차단한다', () => {
    const signed = signedHeaders();
    const args = (nowSec: number) => ({
      headers: signed.headers, method: signed.method, pathWithQuery: signed.path, rawBody: signed.body,
      nowSec, resolveDeviceSecret: (id: string) => DEVICES[id], replayGuard: new NonceReplayGuard(),
    });
    expect(verifyRemoteRequest(args(signed.ts + 30)).ok).toBe(true);
    expect(verifyRemoteRequest(args(signed.ts - 30)).ok).toBe(true);
    expect(verifyRemoteRequest(args(signed.ts + 31))).toEqual({ ok: false, reason: 'timestamp-out-of-window' });
    expect(verifyRemoteRequest(args(signed.ts - 31))).toEqual({ ok: false, reason: 'timestamp-out-of-window' });
  });

  it('서명 불일치 요청은 Nonce 캐시를 오염시키지 않는다', () => {
    const guard = new NonceReplayGuard();
    const signed = signedHeaders();
    const resolve = (id: string) => DEVICES[id];
    const bad = verifyRemoteRequest({
      headers: signed.headers, method: signed.method, pathWithQuery: '/other', rawBody: signed.body,
      nowSec: signed.ts, resolveDeviceSecret: resolve, replayGuard: guard,
    });
    expect(bad.ok).toBe(false);
    expect(guard.size).toBe(0);
    const good = verifyRemoteRequest({
      headers: signed.headers, method: signed.method, pathWithQuery: signed.path, rawBody: signed.body,
      nowSec: signed.ts, resolveDeviceSecret: resolve, replayGuard: guard,
    });
    expect(good.ok).toBe(true);
  });

  it('NonceReplayGuard는 60초 TTL이 지나면 같은 Nonce를 다시 허용하고 10,000건 상한에서 가장 오래된 항목을 축출한다', () => {
    expect(NONCE_REPLAY_TTL_MS).toBe(60_000);
    expect(NONCE_REPLAY_MAX_ENTRIES).toBe(10_000);
    const guard = new NonceReplayGuard();
    expect(guard.checkAndRecord('n1', 1_000)).toBe(true);
    expect(guard.checkAndRecord('n1', 1_000 + 59_999)).toBe(false);
    expect(guard.checkAndRecord('n1', 1_000 + 60_000)).toBe(true);

    const capped = new NonceReplayGuard({ maxEntries: 3 });
    expect(capped.record('a', 0)).toBe(true);
    expect(capped.record('b', 0)).toBe(true);
    expect(capped.record('c', 0)).toBe(true);
    expect(capped.record('d', 0)).toBe(true);
    expect(capped.size).toBe(3);
    expect(capped.isReplay('a', 1)).toBe(false);
    expect(capped.isReplay('b', 1)).toBe(true);
    expect(capped.isReplay('c', 1)).toBe(true);
    expect(capped.isReplay('d', 1)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// REQ-1 AES-256-GCM Secret Gist 주소록
// ---------------------------------------------------------------------------

const KEY = Buffer.alloc(32, 7);
const PAYLOAD: GistEndpointPlaintext = {
  quickTunnelUrl: 'https://bright-river-4821.trycloudflare.com',
  namedTunnelUrl: null,
  lanUrl: 'https://192.168.0.24:48712',
  lanCertSha256: 'AB:CD:EF',
  hostPublicKeyEd25519: 'cHVibGljLWtleQ==',
  issuedAt: '2026-12-21T04:30:00Z',
  expiresAt: '2026-12-22T04:30:00Z',
};

function flipBase64Byte(value: string): string {
  const buf = Buffer.from(value, 'base64');
  buf[0] = (buf[0] ?? 0) ^ 0x01;
  return buf.toString('base64');
}

describe('crypto-auth AES-256-GCM Secret Gist 주소록', () => {
  it('암복호화 왕복 결과가 평문과 일치하고 랜덤 IV·12/16바이트 길이를 지킨다', () => {
    const envelope = encryptGistEndpointPayload(KEY, { hostId: deriveGistHostId('host-key'), updatedAt: '2026-12-21T04:30:00Z', payload: PAYLOAD });
    expect(envelope.v).toBe(1);
    expect(envelope.alg).toBe('AES-256-GCM');
    expect(envelope.hostId).toHaveLength(16);
    expect(Buffer.from(envelope.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(envelope.tag, 'base64')).toHaveLength(16);
    expect(decryptGistEndpointPayload(KEY, envelope, envelope.hostId)).toEqual(PAYLOAD);
    expect(() => decryptGistEndpointPayload(KEY, envelope, 'different-host')).toThrow();

    const second = encryptGistEndpointPayload(KEY, { hostId: envelope.hostId, updatedAt: envelope.updatedAt, payload: PAYLOAD });
    expect(second.iv).not.toBe(envelope.iv);
    expect(second.ciphertext).not.toBe(envelope.ciphertext);
  });

  it('출력 JSON 어디에도 평문 URL·IP가 노출되지 않는다', () => {
    const envelope = encryptGistEndpointPayload(KEY, { hostId: deriveGistHostId('host-key'), updatedAt: '2026-12-21T04:30:00Z', payload: PAYLOAD });
    const serialized = JSON.stringify(envelope);
    expect(serialized).not.toContain('trycloudflare');
    expect(serialized).not.toContain('192.168.0.24');
    expect(Buffer.from(envelope.ciphertext, 'base64').toString('latin1')).not.toContain('192.168.0.24');
  });

  it('tag·iv·ciphertext·hostId·updatedAt·alg·v 변조 시 복호화가 즉시 실패한다', () => {
    const envelope = encryptGistEndpointPayload(KEY, { hostId: deriveGistHostId('host-key'), updatedAt: '2026-12-21T04:30:00Z', payload: PAYLOAD });
    const tampered: GistEndpointEnvelope[] = [
      { ...envelope, tag: flipBase64Byte(envelope.tag) },
      { ...envelope, iv: flipBase64Byte(envelope.iv) },
      { ...envelope, ciphertext: flipBase64Byte(envelope.ciphertext) },
      { ...envelope, ciphertext: flipBase64Byte(envelope.ciphertext.slice(0, -4) + 'AAA=') },
      { ...envelope, hostId: 'ffffffffffffffff' },
      { ...envelope, updatedAt: '2026-12-21T04:30:01Z' },
      { ...envelope, alg: 'AES-256-CBC' as GistEndpointEnvelope['alg'] },
      { ...envelope, v: 2 as GistEndpointEnvelope['v'] },
    ];
    for (const bad of tampered) {
      expect(() => decryptGistEndpointPayload(KEY, bad)).toThrow();
    }
  });

  it('잘못된 키 길이와 다른 키는 거부한다', () => {
    expect(() => encryptGistEndpointPayload(Buffer.alloc(16, 1), { hostId: 'host', updatedAt: 't', payload: PAYLOAD })).toThrow(TypeError);
    const envelope = encryptGistEndpointPayload(KEY, { hostId: 'host', updatedAt: 't', payload: PAYLOAD });
    expect(() => decryptGistEndpointPayload(Buffer.alloc(32, 8), envelope)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// REQ-1 BruteForceLockout
// ---------------------------------------------------------------------------

describe('crypto-auth BruteForceLockout', () => {
  it('기본값은 5회 실패·15분 잠금이다', () => {
    expect(DEFAULT_LOCKOUT_MAX_FAILURES).toBe(5);
    expect(DEFAULT_LOCKOUT_DURATION_MS).toBe(900_000);
    const lock = new BruteForceLockout();
    const t0 = 1_000_000;
    for (let i = 1; i <= 4; i += 1) {
      const state = lock.recordFailure('1.2.3.4', t0 + i);
      expect(state).toEqual({ failures: i, locked: false, lockedUntilMs: null, remainingAttempts: 5 - i });
      expect(lock.isLocked('1.2.3.4', t0 + i)).toBe(false);
    }
    const fifth = lock.recordFailure('1.2.3.4', t0 + 5);
    expect(fifth).toEqual({ failures: 5, locked: true, lockedUntilMs: t0 + 5 + 900_000, remainingAttempts: 0 });
    expect(lock.isLocked('1.2.3.4', t0 + 5 + 899_999)).toBe(true);
    expect(lock.isLocked('1.2.3.4', t0 + 5 + 900_000)).toBe(false);
    expect(lock.recordFailure('1.2.3.4', t0 + 5 + 900_000)).toMatchObject({ failures: 1, locked: false });
    expect(lock.isLocked('other-device', t0 + 5)).toBe(false);
  });

  it('reset은 실패 카운트와 잠금을 즉시 해제한다', () => {
    const lock = new BruteForceLockout({ maxFailures: 2, lockoutMs: 1_000 });
    lock.recordFailure('k', 0);
    lock.recordFailure('k', 10);
    expect(lock.isLocked('k', 20)).toBe(true);
    lock.reset('k');
    expect(lock.isLocked('k', 20)).toBe(false);
    expect(lock.recordFailure('k', 30)).toMatchObject({ failures: 1, locked: false });
  });

  it('키 수 상한으로 메모리 폭주를 막는다', () => {
    const lock = new BruteForceLockout({ maxKeys: 3 });
    for (const key of ['a', 'b', 'c', 'd']) lock.recordFailure(key, 0);
    expect(lock.size).toBe(3);
    expect(lock.recordFailure('a', 1)).toMatchObject({ failures: 1 });
  });
});

// ---------------------------------------------------------------------------
// REQ-2 rpc-policy
// ---------------------------------------------------------------------------

describe('rpc-policy Invoke 3등급 분류', () => {
  it('화이트리스트 3집합은 서로 겹치지 않으며 preload Invoke 채널 전수를 정확히 덮는다', () => {
    const allow = new Set(REMOTE_INVOKE_ALLOW_CHANNELS);
    const totp = new Set(REMOTE_INVOKE_TOTP_CHANNELS);
    const localOnly = new Set(REMOTE_INVOKE_LOCAL_ONLY_CHANNELS);
    for (const channel of allow) {
      expect(totp.has(channel)).toBe(false);
      expect(localOnly.has(channel)).toBe(false);
    }
    for (const channel of totp) expect(localOnly.has(channel)).toBe(false);
    const union = new Set([...allow, ...totp, ...localOnly]);
    for (const channel of PRELOAD_INVOKE_CHANNELS) expect(union.has(channel)).toBe(true);
    for (const channel of union) expect((PRELOAD_INVOKE_CHANNELS as readonly string[]).includes(channel)).toBe(true);
    expect(localOnly.size).toBe(63);
    expect(allow.has('local-ai:probe')).toBe(true);
    expect(classifyRemoteInvokeChannel('local-ai:probe', { customBaseUrl: 'https://example.invalid' })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteInvokeChannel('settings:global-update', { patch: {}, extra: true })).toBe('TOTP_REQUIRED');
    expect(allow.has('shell:abort-code-block')).toBe(true);
    expect(totp.has('shell:run-code-block')).toBe(true);
  });

  it('LOCAL_ONLY 63채널은 요청과 무관하게 전원 차단한다', () => {
    expect(REMOTE_INVOKE_LOCAL_ONLY_CHANNELS.size).toBe(63);
    expect(classifyRemoteInvokeChannel('computer-use:skydive-confirm', {})).toBe('LOCAL_ONLY');
    for (const channel of [
      'remote-host:device-trust-set', 'android-builder:status', 'android-builder:install-toolchain',
      'android-builder:remove-toolchain', 'android-builder:build-apk',
      'android-emulator:status',
      'android-emulator:install',
      'android-emulator:start',
      'android-emulator:stop',
      'android-emulator:install-apk',
      'project:export-pick-dest', 'project:export', 'project:import-pick-file', 'project:import-inspect', 'project:import',
      'android-emulator:scrcpy-status',
      'android-emulator:scrcpy-install',
      'android-emulator:scrcpy-start',
      'android-emulator:scrcpy-stop',
      'android-emulator:scrcpy-input',
      'android-emulator:apk-inspect',
    ]) {
      expect(REMOTE_INVOKE_LOCAL_ONLY_CHANNELS.has(channel)).toBe(true);
    }
    for (const channel of REMOTE_INVOKE_LOCAL_ONLY_CHANNELS) {
      expect(classifyRemoteInvokeChannel(channel, null)).toBe('LOCAL_ONLY');
      expect(classifyRemoteInvokeChannel(channel, { mode: 'ask' })).toBe('LOCAL_ONLY');
    }
  });

  it('TOTP_REQUIRED 고위험 채널과 ALLOW 채널을 구분한다', () => {
    for (const channel of [
      'project:delete', 'project:set-permission-mode', 'mcp-toolbox:set-enabled', 'mcp-toolbox:add-custom',
      'mcp-toolbox:remove-custom', 'mcp-toolbox:set-role-bindings', 'shell:run-code-block', 'computer-use:grant',
      'dev-mode:reset-defaults', 'dev-mode:apply-exception', 'drive-backup:run', 'drive-backup:restore',
    ]) {
      expect(classifyRemoteInvokeChannel(channel, {})).toBe('TOTP_REQUIRED');
    }
    for (const channel of ['chat:send', 'chat:commands', 'local-ai:probe', 'drive-backup:scan', 'remote-approval:totp-status', 'shell:abort-code-block']) {
      expect(classifyRemoteInvokeChannel(channel, {})).toBe('ALLOW');
    }
  });

  it('chat:set-permission-mode는 ask·plan 하향만 ALLOW, 승격·미지정은 TOTP_REQUIRED', () => {
    expect(classifyRemoteInvokeChannel('chat:set-permission-mode', { sessionId: 's', mode: 'ask' })).toBe('ALLOW');
    expect(classifyRemoteInvokeChannel('chat:set-permission-mode', { sessionId: 's', mode: 'plan' })).toBe('ALLOW');
    for (const mode of ['full-access', 'proactive', 'accept-edits', undefined, 'unknown']) {
      expect(classifyRemoteInvokeChannel('chat:set-permission-mode', mode === undefined ? { sessionId: 's' } : { sessionId: 's', mode })).toBe('TOTP_REQUIRED');
    }
    expect(classifyRemoteInvokeChannel('chat:set-permission-mode')).toBe('TOTP_REQUIRED');
  });

  it('settings:global-update는 UI/자리비움 안전 필드만 ALLOW, 보안·권한·원격·로컬AI 포함 시 TOTP_REQUIRED', () => {
    expect(classifyRemoteInvokeChannel('settings:global-update', { patch: { awayMode: { enabled: true } } })).toBe('ALLOW');
    expect(classifyRemoteInvokeChannel('settings:global-update', { patch: { theme: 'paper', officeSeasonMode: 'winter', officeAnimation: 'static', language: 'en' } })).toBe('ALLOW');
    for (const patch of [
      { defaultPermissionMode: 'proactive' },
      { remoteApproval: { enabled: true } },
      { localAi: { enabled: true } },
      { theme: 'paper', computerUse: { claude: true } },
      { driveBackup: {} },
      { developerMode: {} },
      { safetyClassifierEnabled: false },
    ]) {
      expect(classifyRemoteInvokeChannel('settings:global-update', { patch })).toBe('TOTP_REQUIRED');
    }
    expect(classifyRemoteInvokeChannel('settings:global-update', {})).toBe('TOTP_REQUIRED');
    expect(classifyRemoteInvokeChannel('settings:global-update', { patch: null })).toBe('TOTP_REQUIRED');
  });

  it('목록에 없는 채널은 fail-closed로 FORBIDDEN이다', () => {
    expect(classifyRemoteInvokeChannel('remote-host:unknown', {})).toBe('FORBIDDEN');
    expect(classifyRemoteInvokeChannel('evil:channel', {})).toBe('FORBIDDEN');
    expect(classifyRemoteInvokeChannel('', {})).toBe('FORBIDDEN');
  });
});

describe('rpc-policy Send·Event 분류', () => {
  it('Send 화이트리스트는 preload Send 7채널 전수를 덮는다', () => {
    for (const channel of PRELOAD_SEND_CHANNELS) {
      expect(classifyRemoteSendChannel(channel, {})).not.toBe('FORBIDDEN');
    }
    expect(PRELOAD_SEND_CHANNELS).toHaveLength(7);
  });

  it('chain:estop은 발동 시 상시 ALLOW, 해제 시 TOTP_REQUIRED이며 session:input은 TOTP_REQUIRED다', () => {
    for (const payload of [undefined, null, {}, { active: true }, { decision: 'send' }, 'weird']) {
      expect(classifyRemoteSendChannel('chain:estop', payload)).toBe('ALLOW');
    }
    expect(classifyRemoteSendChannel('chain:estop', { active: false })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteSendChannel('session:input', { sessionId: 's', data: 'x', source: 'user' })).toBe('TOTP_REQUIRED');
  });

  it('gate:decide는 send만 TOTP_REQUIRED, hold·manual은 ALLOW다', () => {
    expect(classifyRemoteSendChannel('gate:decide', { gateId: 'g', decision: 'send' })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteSendChannel('gate:decide', { gateId: 'g', choice: 'send' })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteSendChannel('gate:decide', { gateId: 'g', decision: 'hold' })).toBe('ALLOW');
    expect(classifyRemoteSendChannel('gate:decide', { gateId: 'g', decision: 'manual' })).toBe('ALLOW');
    expect(classifyRemoteSendChannel('gate:decide', { gateId: 'g', choice: 'hold' })).toBe('ALLOW');
    expect(classifyRemoteSendChannel('gate:decide')).toBe('TOTP_REQUIRED');
  });

  it('uses the server approval policy and requires TOTP by default', () => {
    expect(classifyRemoteSendChannel('chat:approval-decide', { decision: 'deny', requiresTotp: true })).toBe('ALLOW');
    expect(classifyRemoteSendChannel('chat:approval-decide', { decision: 'allow-once', requiresTotp: true })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteSendChannel('chat:approval-decide', { decision: 'allow-once', requiresTotp: false })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteSendChannel('chat:approval-decide', { decision: 'allow-once' }, { approvalRequiresTotp: false })).toBe('ALLOW');
    expect(classifyRemoteSendChannel('chat:approval-decide', { decision: 'allow-once' })).toBe('TOTP_REQUIRED');
    expect(classifyRemoteSendChannel('chat:approval-decide', { decision: 'allow-session', requiresTotp: true })).toBe('TOTP_REQUIRED');
  });

  it('Send 목록에 없는 채널은 FORBIDDEN이다', () => {
    expect(classifyRemoteSendChannel('chat:send', {})).toBe('FORBIDDEN');
    expect(classifyRemoteSendChannel('unknown:send', {})).toBe('FORBIDDEN');
  });

  it('원격 이벤트 29채널을 허용하고 로컬 전용·미등록 채널을 차단한다', () => {
    expect(REMOTE_EVENT_ALLOW_CHANNELS.size).toBe(29);
    expect(PRELOAD_EVENT_CHANNELS).toHaveLength(37);
    let allowed = 0;
    for (const channel of PRELOAD_EVENT_CHANNELS) {
      const expected =
        channel !== 'remote-approval:challenge'
        && channel !== 'android-builder:progress'
        && channel !== 'android-emulator:scrcpy-frame'
        && channel !== 'computer-use:overlay'
        && channel !== 'chat:queued-command'
        && channel !== 'project:transfer-progress'
        && channel !== 'setup:helper-chunk'
        && channel !== 'peer-agent:changed';
      expect(isRemoteEventAllowed(channel)).toBe(expected);
      if (expected) allowed += 1;
    }
    expect(allowed).toBe(29);
    expect(isRemoteEventAllowed('remote-approval:challenge')).toBe(false);
    // TASK-505: 메인 PC 로컬 빌드 진행률은 원격 WS로 내보내지 않는다.
    expect(isRemoteEventAllowed('android-builder:progress')).toBe(false);
    expect(isRemoteEventAllowed('android-emulator:scrcpy-frame')).toBe(false);
    expect(isRemoteEventAllowed('computer-use:overlay')).toBe(false);
    expect(isRemoteEventAllowed('setup:helper-chunk')).toBe(false);
    expect(isRemoteEventAllowed('unknown:event')).toBe(false);
    expect(isRemoteEventAllowed('') ).toBe(false);
  });
});
