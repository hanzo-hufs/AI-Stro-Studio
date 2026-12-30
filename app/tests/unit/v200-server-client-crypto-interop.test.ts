/**
 * TASK-498 REQ-3 — 서버(node:crypto) ↔ 클라이언트(WebCrypto) 실암호화 바이트 단위 교차 호환 TDD
 * 1. 서버 `encryptGistEndpointPayload` → 클라이언트 `decryptGistEndpointEnvelope` 복호화 호환 및 AAD(`hostId`/`updatedAt`) 변조 차단.
 * 2. 서버 `signRemoteRequest` ↔ 클라이언트 `signRemoteRequestWebCrypto` 동일 입력 64자리 hex 서명 완전 일치 + `verifyRemoteRequest` 통과.
 * 3. 클라이언트 `buildHmacSigningPayload` 서버 동일 사전조건 검증 (`V2-FE-07`).
 */
import { describe, expect, it } from 'vitest';
import {
  decryptGistEndpointPayload,
  encryptGistEndpointPayload,
  sha256Hex,
  signRemoteRequest,
  verifyRemoteRequest,
  type GistEndpointPlaintext,
} from '../../src/main/remote-host/crypto-auth';
import {
  buildHmacSigningPayload,
  buildRemoteHmacHeaders,
  decryptGistEndpointEnvelope,
  sha256HexWebCrypto,
  signRemoteRequestWebCrypto,
} from '../../src/renderer/remote';

describe('TASK-498 REQ-3 — 서버↔클라이언트 Gist AES-256-GCM AAD 실암호화 교차 호환', () => {
  const keyBytes = Uint8Array.from(Array.from({ length: 32 }, (_, idx) => (idx * 13 + 7) & 0xff));
  const payload: GistEndpointPlaintext = {
    quickTunnelUrl: 'https://interop-check-2026.trycloudflare.com',
    namedTunnelUrl: 'https://studio.example.com',
    lanUrl: 'https://192.168.0.24:48712',
    lanCertSha256: 'AA:BB:CC:DD:EE:FF',
    hostPublicKeyEd25519: 'MCowBQYDK2VwAyEAinteropPublicKeyValue0000000000=',
    issuedAt: '2026-12-21T04:00:00.000Z',
    expiresAt: '2026-12-22T04:00:00.000Z',
  };

  it('서버 encryptGistEndpointPayload가 생성한 실제 봉투를 클라이언트 WebCrypto가 완벽히 복호화한다', async () => {
    const serverEnvelope = encryptGistEndpointPayload(keyBytes, {
      hostId: 'host-interop-01',
      updatedAt: '2026-12-21T04:30:00.000Z',
      payload,
    });

    // 서버 자체 복호화와 클라이언트 WebCrypto 복호화 결과가 정확히 일치해야 한다.
    const serverDecrypted = decryptGistEndpointPayload(keyBytes, serverEnvelope);
    const clientDecrypted = await decryptGistEndpointEnvelope(serverEnvelope, keyBytes, {
      nowMs: Date.parse('2026-12-21T05:00:00.000Z'),
      expectedHostId: 'host-interop-01',
    });

    expect(clientDecrypted).toEqual(serverDecrypted);
  });

  it('봉투의 hostId 또는 updatedAt을 1글자만 변조해도 AAD 불일치로 WebCrypto 인증 태그 검증이 실패한다', async () => {
    const serverEnvelope = encryptGistEndpointPayload(keyBytes, {
      hostId: 'host-interop-01',
      updatedAt: '2026-12-21T04:30:00.000Z',
      payload,
    });

    const tamperedHostId = { ...serverEnvelope, hostId: 'host-interop-02' };
    await expect(
      decryptGistEndpointEnvelope(tamperedHostId, keyBytes, {
        nowMs: Date.parse('2026-12-21T05:00:00.000Z'),
      }),
    ).rejects.toThrow(/복호화/);

    const tamperedUpdatedAt = { ...serverEnvelope, updatedAt: '2026-12-21T04:30:01.000Z' };
    await expect(
      decryptGistEndpointEnvelope(tamperedUpdatedAt, keyBytes, {
        nowMs: Date.parse('2026-12-21T05:00:00.000Z'),
      }),
    ).rejects.toThrow(/복호화/);
  });

  it('expectedHostId 불일치·메타 길이(>128)·제어문자를 복호화 전에 차단한다', async () => {
    const serverEnvelope = encryptGistEndpointPayload(keyBytes, {
      hostId: 'host-interop-01',
      updatedAt: '2026-12-21T04:30:00.000Z',
      payload,
    });

    await expect(
      decryptGistEndpointEnvelope(serverEnvelope, keyBytes, {
        nowMs: Date.parse('2026-12-21T05:00:00.000Z'),
        expectedHostId: 'other-host-99',
      }),
    ).rejects.toThrow(/hostId/);

    await expect(
      decryptGistEndpointEnvelope({ ...serverEnvelope, hostId: 'a'.repeat(129) }, keyBytes),
    ).rejects.toThrow(/유효하지 않습니다/);

    await expect(
      decryptGistEndpointEnvelope({ ...serverEnvelope, updatedAt: '2026-12-21\n00:00:00Z' }, keyBytes),
    ).rejects.toThrow(/유효하지 않습니다/);
  });
});

describe('TASK-498 REQ-3 — 서버↔클라이언트 1겹 HMAC-SHA256 서명 바이트 교차 호환', () => {
  it('동일 입력(GET/POST/UTF-8 한글/쿼리/Uint8Array 시크릿)에 대해 서버와 클라이언트가 완전히 동일한 64자리 hex 서명을 생성한다', async () => {
    const cases: Array<{
      secret: string | Uint8Array;
      method: string;
      pathWithQuery: string;
      timestampSec: number;
      nonce: string;
      rawBody: string;
    }> = [
      {
        secret: 'device-secret-ascii-32-bytes-001',
        method: 'GET',
        pathWithQuery: '/api/v1/health',
        timestampSec: 1_766_290_000,
        nonce: '0123456789abcdef0123456789abcdef',
        rawBody: '',
      },
      {
        secret: '한글-시크릿-키-utf8-교차검증',
        method: 'post',
        pathWithQuery: '/api/v1/ipc/invoke/chat%3Asend?afterSeq=42',
        timestampSec: 1_766_290_123,
        nonce: 'fedcba9876543210fedcba9876543210',
        rawBody: JSON.stringify({ request: { text: '안녕하세요 AI-Stro 🚀', count: 3 } }),
      },
      {
        secret: Uint8Array.from([1, 2, 3, 4, 250, 251, 252, 253, 9, 10, 11, 12]),
        method: 'POST',
        pathWithQuery: '/api/v1/ws-ticket',
        timestampSec: 1_766_290_456,
        nonce: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        rawBody: '{}',
      },
    ];

    for (const tc of cases) {
      const serverHash = sha256Hex(tc.rawBody);
      const clientHash = await sha256HexWebCrypto(tc.rawBody);
      expect(clientHash).toBe(serverHash);

      const serverSig = signRemoteRequest(tc.secret, {
        method: tc.method,
        pathWithQuery: tc.pathWithQuery,
        timestampSec: tc.timestampSec,
        nonce: tc.nonce,
        rawBody: tc.rawBody,
      });
      const clientSig = await signRemoteRequestWebCrypto(
        tc.secret,
        tc.method,
        tc.pathWithQuery,
        tc.timestampSec,
        tc.nonce,
        clientHash,
      );

      expect(clientSig).toMatch(/^[0-9a-f]{64}$/);
      expect(clientSig).toBe(serverSig);
    }
  });

  it('클라이언트 buildRemoteHmacHeaders 산출물이 서버 verifyRemoteRequest를 그대로 통과한다', async () => {
    const secret = 'interop-shared-secret-key-2026!!';
    const rawBody = JSON.stringify({ payload: { active: true } });
    const nowSec = 1_766_290_500;
    const headers = await buildRemoteHmacHeaders({
      deviceId: 'dev-interop-01',
      method: 'POST',
      pathWithQuery: '/api/v1/ipc/send/chain%3Aestop',
      rawBody,
      nowMs: () => nowSec * 1000,
      randomNonce: () => '11223344556677889900aabbccddeeff',
      signRequest: (method, pathWithQuery, timestampSec, nonce, bodySha256Hex) =>
        signRemoteRequestWebCrypto(secret, method, pathWithQuery, timestampSec, nonce, bodySha256Hex),
    });

    const verified = verifyRemoteRequest({
      headers: { ...headers },
      method: 'POST',
      pathWithQuery: '/api/v1/ipc/send/chain%3Aestop',
      rawBody,
      nowSec,
      resolveDeviceSecret: (id) => (id === 'dev-interop-01' ? secret : null),
    });

    expect(verified).toEqual({
      ok: true,
      deviceId: 'dev-interop-01',
      timestampSec: nowSec,
      nonce: '11223344556677889900aabbccddeeff',
    });
  });

  it('V2-FE-07: buildHmacSigningPayload가 서버와 동일한 사전조건 위반을 즉시 거부한다', () => {
    const validHash = '0'.repeat(64);
    expect(() => buildHmacSigningPayload('', '/api/v1/health', 100, 'n1', validHash)).toThrow(TypeError);
    expect(() => buildHmacSigningPayload('GET POST', '/api/v1/health', 100, 'n1', validHash)).toThrow(TypeError);
    expect(() => buildHmacSigningPayload('GET', 'api/v1/health', 100, 'n1', validHash)).toThrow(TypeError);
    expect(() => buildHmacSigningPayload('GET', '/api/v1/health', -1, 'n1', validHash)).toThrow(TypeError);
    expect(() => buildHmacSigningPayload('GET', '/api/v1/health', 1.5, 'n1', validHash)).toThrow(TypeError);
    expect(() => buildHmacSigningPayload('GET', '/api/v1/health', 100, '', validHash)).toThrow(TypeError);
    expect(() => buildHmacSigningPayload('GET', '/api/v1/health', 100, 'n1', 'not-a-hex')).toThrow(TypeError);
  });
});
