/**
 * TASK-559 (DEC-610): v:2 초경량 QR, OTP 기본 숨김, USB 바로 연결 버튼, aistro://pair 딥링크 수신 — 렌더러 UI 계층 회귀.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  decodePairingDeepLinkUrl,
  parsePairingQrPayload,
  RemoteConnectModal,
} from '../../src/renderer/components/remote/RemoteConnectModal';
import { RemoteHostPanel } from '../../src/renderer/components/settings/RemoteHostPanel';
import {
  consumePendingPairUrl,
  type SecureVaultPluginLike,
} from '../../src/renderer/remote/secure-credential-store';
import { requestRemotePairing } from '../../src/renderer/remote/remote-session';

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: () => undefined },
  ipcRenderer: { invoke: vi.fn(), send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}));

// ─── 1. parsePairingQrPayload + decodePairingDeepLinkUrl ───────────────────────

describe('REQ-1 v:2 QR 파싱 및 deeplink 디코딩', () => {
  const BASE_V1 = JSON.stringify({
    v: 1, hostId: 'host-01', pairSessionId: 'sess-01', pairCode: 'AB1234',
    pairSecret: 'S'.repeat(43), gistId: null, gistEncKey: null,
    lanUrl: 'http://192.168.1.1:48712', quickTunnelUrl: null, namedTunnelUrl: null,
  });

  const makeV2 = (extra: Record<string, unknown> = {}) => JSON.stringify({
    v: 2, s: 'sess-02', c: 'CD5678', k: 'K'.repeat(43),
    u: 'http://127.0.0.1:12345', l: 'http://192.168.0.1:48712',
    ...extra,
  });

  it('v:1 JSON은 기존 필드를 그대로 반환한다', () => {
    const result = parsePairingQrPayload(BASE_V1);
    expect(result?.v).toBe(1);
    expect(result?.hostId).toBe('host-01');
    expect(result?.pairCode).toBe('AB1234');
    expect(result?.lanUrl).toBe('http://192.168.1.1:48712');
  });

  it('v:2 최소 키(s/c/k)만 있어도 파싱 성공한다', () => {
    const payload = JSON.stringify({ v: 2, s: 'sess-02', c: 'CD5678', k: 'K'.repeat(43) });
    const result = parsePairingQrPayload(payload);
    expect(result?.v).toBe(2);
    expect(result?.pairSessionId).toBe('sess-02');
    expect(result?.pairCode).toBe('CD5678');
    expect(result?.pairSecret).toBe('K'.repeat(43));
  });

  it('v:2 u/l/t/n/q 옵셔널 필드 모두 매핑된다', () => {
    const payload = makeV2({ t: 'http://100.64.10.11:48712', n: 'https://named.tunnel', q: 'https://quick.cf' });
    const result = parsePairingQrPayload(payload);
    expect(result?.usbUrl).toBe('http://127.0.0.1:12345');
    expect(result?.lanUrl).toBe('http://192.168.0.1:48712');
    expect(result?.tailscaleUrl).toBe('http://100.64.10.11:48712');
    expect(result?.quickTunnelUrl).toBe('https://quick.cf');
    expect(result?.namedTunnelUrl).toBe('https://named.tunnel');
  });

  it('decodePairingDeepLinkUrl — aistro://pair?d= base64url 정상 파싱', () => {
    const inner = JSON.stringify({ v: 2, s: 'sess-dl', c: 'EF9012', k: 'D'.repeat(43), u: 'http://127.0.0.1:9999' });
    const encoded = Buffer.from(inner).toString('base64url');
    const result = decodePairingDeepLinkUrl(`aistro://pair?d=${encoded}`);
    expect(result?.pairSessionId).toBe('sess-dl');
    expect(result?.usbUrl).toBe('http://127.0.0.1:9999');
  });

  it('decodePairingDeepLinkUrl — 깨진 base64url은 null 반환', () => {
    expect(decodePairingDeepLinkUrl('aistro://pair?d=!!!invalid!!!')).toBeNull();
  });

  it('decodePairingDeepLinkUrl — 악성 긴 문자열(>8KB)은 null 반환', () => {
    const longStr = 'A'.repeat(9000);
    expect(decodePairingDeepLinkUrl(`aistro://pair?d=${longStr}`)).toBeNull();
  });
});

// ─── 2. requestRemotePairing URL 순서 및 교환 응답 필드 ───────────────────────

describe('REQ-2 requestRemotePairing URL 우선순위 및 응답 필드 반영', () => {
  const makeQr = (overrides: Record<string, unknown> = {}) => ({
    v: 2 as const,
    pairSessionId: 'sess-03', pairCode: 'GH3456', pairSecret: 'P'.repeat(43),
    usbUrl: 'http://127.0.0.1:11111',
    lanUrl: 'http://192.168.0.3:48712',
    namedTunnelUrl: 'https://named.example',
    quickTunnelUrl: 'https://quick.example',
    ...overrides,
  });

  const makeServerResp = (overrides: Record<string, unknown> = {}) => ({
    deviceId: 'dev-01', deviceSecret: 'secret-01',
    accessToken: 'at-01', refreshToken: 'rt-01',
    hostId: 'host-from-server',
    gistId: 'gist-from-server',
    endpoints: { lanUrl: 'http://192.168.0.3:48712', tailscaleUrl: null, namedTunnelUrl: null, quickTunnelUrl: null },
    ...overrides,
  });

  it('usbUrl(u)이 첫 번째 후보가 된다', async () => {
    const attempted: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      attempted.push(url);
      if (!url.includes('127.0.0.1')) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify(makeServerResp()), { status: 200 });
    }) as typeof fetch;

    await requestRemotePairing(
      { qr: makeQr(), deviceName: 'Test', totpCode: '' },
      { fetchImpl },
    );
    expect(attempted[0]).toContain('127.0.0.1');
  });

  it('빈 totpCode로 성공하면 credentials 반환한다', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(makeServerResp()), { status: 200 }),
    ) as typeof fetch;

    const result = await requestRemotePairing(
      { qr: makeQr(), deviceName: 'Test', totpCode: '' },
      { fetchImpl },
    );
    expect(result.deviceId).toBe('dev-01');
    expect(result.accessToken).toBe('at-01');
  });

  it('교환 응답의 hostId/gistId가 RemotePairedCredentials에 저장된다', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(makeServerResp()), { status: 200 }),
    ) as typeof fetch;

    const result = await requestRemotePairing(
      { qr: makeQr(), deviceName: 'Test', totpCode: '' },
      { fetchImpl },
    );
    expect(result.hostId).toBe('host-from-server');
    expect(result.gistId).toBe('gist-from-server');
  });

  it('lanUrl → namedTunnelUrl → quickTunnelUrl 순으로 폴백한다', async () => {
    const attempted: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      attempted.push(url);
      if (url.includes('127.0.0.1') || url.includes('192.168')) {
        throw new TypeError('connect ECONNREFUSED');
      }
      return new Response(JSON.stringify(makeServerResp()), { status: 200 });
    }) as typeof fetch;

    await requestRemotePairing(
      { qr: makeQr({ usbUrl: 'http://127.0.0.1:11111', lanUrl: 'http://192.168.0.3:48712' }), deviceName: 'Test', totpCode: '' },
      { fetchImpl },
    );
    // u → l 네트워크 오류 시 n으로 폴백
    expect(attempted).toHaveLength(3);
    expect(attempted[0]).toContain('127.0.0.1');
    expect(attempted[1]).toContain('192.168.0.3');
    expect(attempted[2]).toContain('named.example');
  });
});

// ─── 3. RemoteConnectModal — OTP 기본 숨김 ────────────────────────────────────

describe('REQ-3 RemoteConnectModal OTP 기본 숨김 및 자막 문구', () => {
  it('OTP 입력란이 기본적으로 닫혀 있다(details 태그 미펼침)', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteConnectModal, {
        initialDeviceName: 'Test', submitting: false,
        recentHost: null, errorMessage: null,
        onSubmit: vi.fn(), onSwitchToLocal: vi.fn(),
      }),
    );
    // <details> 태그가 open 없이 존재해야 한다
    expect(html).toContain('remote-pairing-otp-details');
    expect(html).not.toMatch(/remote-pairing-otp-details[^>]*\sopen/);
  });

  it('자막에 OTP 선택 사항 안내 문구가 포함된다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteConnectModal, {
        initialDeviceName: 'Test', submitting: false,
        recentHost: null, errorMessage: null,
        onSubmit: vi.fn(), onSwitchToLocal: vi.fn(),
      }),
    );
    expect(html).toContain('Google OTP 활성화 시에는');
  });
});

// ─── 4. RemoteHostPanel — OTP 차단 없음, USB 버튼, QR 확대 ───────────────────

describe('REQ-4 RemoteHostPanel OTP 선택 사항 배지 및 USB 버튼 존재', () => {
  const baseConfig = { enabled: true, tunnelMode: 'lan-only' as const };
  const baseStatus = {
    running: true,
    prerequisites: {
      totpEnrolled: false,
      encryptionAvailable: true,
      cloudflaredInstalled: false,
      cloudflaredVersion: null,
      hasGithubToken: false,
      namedTunnelDomainSet: false,
      hasNamedTunnelToken: false,
      readyForMode: { lan: true, quick: false, named: false },
      missingByMode: { lan: [], quick: [], named: [] },
    },
  };
  const basePairing = {
    pairSessionId: 'sess-01', pairCode: 'AB1234',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    qrPayload: JSON.stringify({ v: 1, hostId: 'h1', pairSessionId: 'sess-01', pairCode: 'AB1234', pairSecret: 'S'.repeat(43), gistId: null, gistEncKey: null, lanUrl: 'http://192.168.0.1:48712', quickTunnelUrl: null, namedTunnelUrl: null }),
  };

  it('OTP 미등록 상태에 필수 차단 뱃지(tone-warn/tone-error)가 없다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: baseConfig,
        status: baseStatus,
        pairingSession: basePairing,
      }),
    );
    expect(html).not.toMatch(/tone-warn.*OTP|OTP.*tone-warn/s);
    expect(html).not.toMatch(/tone-error.*OTP|OTP.*tone-error/s);
  });

  it('"선택 사항" 배지가 OTP 항목 근처에 렌더된다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: baseConfig,
        status: baseStatus,
        pairingSession: basePairing,
      }),
    );
    expect(html).toContain('선택 사항');
  });

  it('USB 바로 연결 버튼이 렌더된다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: baseConfig,
        status: { ...baseStatus, prerequisites: { ...baseStatus.prerequisites, totpEnrolled: true } },
        pairingSession: basePairing,
      }),
    );
    expect(html).toContain('USB 기기 바로 연결');
  });

  it('QR 박스 버튼(zoom-in)이 렌더된다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: baseConfig,
        status: { ...baseStatus, prerequisites: { ...baseStatus.prerequisites, totpEnrolled: true } },
        pairingSession: basePairing,
      }),
    );
    expect(html).toContain('remote-pairing-qr-enlarge-btn');
  });
});

// ─── 5. consumePendingPairUrl — USB vs 외부 딥링크 분기 ───────────────────────

describe('REQ-5 consumePendingPairUrl USB/외부 분기', () => {
  function makePlugin(url: string | null): SecureVaultPluginLike {
    return {
      save: vi.fn(async () => undefined),
      load: vi.fn(async () => ({ value: null })),
      clear: vi.fn(async () => undefined),
      consumePendingPairUrl: vi.fn(async () => ({ url })),
    };
  }

  it('플러그인이 없으면 null을 반환한다', async () => {
    const result = await consumePendingPairUrl({ plugin: null });
    expect(result.url).toBeNull();
  });

  it('플러그인이 있으면 URL을 반환한다', async () => {
    const inner = JSON.stringify({ v: 2, s: 'sess-dl', c: 'EF9012', k: 'D'.repeat(43), u: 'http://127.0.0.1:9999' });
    const encoded = Buffer.from(inner).toString('base64url');
    const url = `aistro://pair?d=${encoded}`;
    const plugin = makePlugin(url);
    const result = await consumePendingPairUrl({ plugin });
    expect(result.url).toBe(url);
  });

  it('URL을 decodePairingDeepLinkUrl로 파싱 시 USB 딥링크는 usbUrl 반환', () => {
    const inner = JSON.stringify({ v: 2, s: 'sess-dl', c: 'EF9012', k: 'D'.repeat(43), u: 'http://127.0.0.1:9999' });
    const encoded = Buffer.from(inner).toString('base64url');
    const parsed = decodePairingDeepLinkUrl(`aistro://pair?d=${encoded}`);
    // USB deeplink: usbUrl 있음 → 자동 페어링 경로
    expect(parsed?.usbUrl).toBe('http://127.0.0.1:9999');
  });

  it('URL을 decodePairingDeepLinkUrl로 파싱 시 외부 딥링크는 usbUrl 없음', () => {
    const inner = JSON.stringify({ v: 2, s: 'sess-ext', c: 'GH3456', k: 'E'.repeat(43), l: 'http://192.168.0.9:48712' });
    const encoded = Buffer.from(inner).toString('base64url');
    const parsed = decodePairingDeepLinkUrl(`aistro://pair?d=${encoded}`);
    // 외부 딥링크: usbUrl 없음 → 확인 배너 경로
    expect(parsed?.usbUrl).toBeUndefined();
    expect(parsed?.lanUrl).toBe('http://192.168.0.9:48712');
  });
});
