/**
 * TASK-546: QR Tailscale 주소 보존 · 원샷 자동 페어링 · 1줄 한국어 오류 진단 · 비비밀 최근 호스트 안내.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileSettingsTab, resolveConnectionRouteKind } from '../../src/renderer/components/mobile/MobileSettingsTab';
import {
  RECENT_REMOTE_HOST_STORAGE_KEY,
  RemoteConnectModal,
  createPairingSubmitter,
  formatRemoteConnectError,
  parsePairingQrPayload,
  readRecentRemoteHost,
  rememberRecentRemoteHost,
  type ParsedPairingQrPayload,
} from '../../src/renderer/components/remote/RemoteConnectModal';
import type { RemoteConnectionState, RemoteEndpointMode } from '../../src/renderer/remote';

const lanUrl = 'http://192.168.0.10:48712';
const tailscaleUrl = 'http://100.64.10.11:48712';
const quickTunnelUrl = 'https://demo.trycloudflare.com';
const qr: ParsedPairingQrPayload = {
  v: 1, hostId: 'home-pc', pairSessionId: 'session', pairCode: '123456', pairSecret: 'ab'.repeat(32), lanUrl,
};
const parse = (extra: object = {}) => parsePairingQrPayload(JSON.stringify({ ...qr, ...extra }));

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

function connected(mode: RemoteEndpointMode): RemoteConnectionState {
  return { status: 'connected', endpoint: { url: tailscaleUrl, mode, latencyMs: 12 }, lastSeq: 1, reconnectAttempt: 0, lastError: null };
}
const disconnected: RemoteConnectionState = {
  status: 'disconnected', endpoint: null, lastSeq: 0, reconnectAttempt: 0, lastError: 'Failed to fetch',
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('REQ-1 QR Tailscale 주소', () => {
  it.each([{ tailscaleUrl }, { endpoints: { tailscaleUrl } }, { tailscaleUrl: `${tailscaleUrl}/` }])('검증한 주소를 보존한다 (%j)', (extra) => {
    expect(parse(extra)?.tailscaleUrl).toBe(tailscaleUrl);
  });

  it.each([
    'http://192.168.0.10:48712', 'http://100.128.0.1:48712', 'https://example.com', 'javascript:alert(1)',
    'http://user:pass@100.64.10.11:48712', `${tailscaleUrl}/?token=x`, '', 42,
  ])('CGNAT가 아니거나 잘못된 주소는 QR을 거부한다 (%s)', (value) => {
    expect(parse({ tailscaleUrl: value })).toBeNull();
    expect(parse({ endpoints: { tailscaleUrl: value } })).toBeNull();
  });

  it.each([{}, { tailscaleUrl: null }, { endpoints: null }, { endpoints: { tailscaleUrl: null } }])('주소가 없는 구형 QR을 그대로 받는다 (%j)', (extra) => {
    expect(parse(extra)).toMatchObject(qr);
    expect(parse(extra)?.tailscaleUrl).toBeUndefined();
  });
});

describe('REQ-1 원샷 자동 페어링', () => {
  const ready = { totpCode: '654321', deviceName: ' 내 폰 ' };

  it('스캔한 QR과 OTP가 모이면 정확히 1회 제출한다', async () => {
    const onSubmit = vi.fn(async () => undefined);
    const submitter = createPairingSubmitter(onSubmit);
    submitter.arm(qr);
    expect(submitter.trigger(ready)).toBe(true);
    expect(submitter.trigger(ready)).toBe(false);
    await vi.waitFor(() => expect(submitter.isBusy()).toBe(false));
    expect(submitter.trigger(ready)).toBe(false); // 실패 뒤에도 같은 스캔으로 다시 보내지 않는다(OTP 5회 잠금 방지)
    expect(onSubmit.mock.calls).toEqual([[{ mode: 'qr', deviceName: '내 폰', totpCode: '654321', qrPayload: qr }]]);
  });

  it('OTP가 모자라면 기다렸다가 6자리가 되면 제출한다', () => {
    const onSubmit = vi.fn();
    const submitter = createPairingSubmitter(onSubmit);
    submitter.arm(qr);
    expect(submitter.trigger({ ...ready, totpCode: '65432' })).toBe(false);
    expect(submitter.trigger(ready)).toBe(true);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('스캔하지 않았거나 해제했거나 기기 이름이 잘못되면 자동 제출하지 않는다', () => {
    const onSubmit = vi.fn();
    const submitter = createPairingSubmitter(onSubmit);
    expect(submitter.trigger(ready)).toBe(false);
    submitter.arm(qr);
    expect(submitter.trigger({ ...ready, deviceName: ' ' })).toBe(false);
    submitter.disarm();
    expect(submitter.trigger(ready)).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('이미 보낸 OTP는 다시 스캔해도 자동으로 재전송하지 않고 새 OTP만 보낸다', async () => {
    const onSubmit = vi.fn(async () => undefined);
    const submitter = createPairingSubmitter(onSubmit);
    submitter.submit({ mode: 'qr', deviceName: '폰', totpCode: '654321', qrPayload: qr });
    await vi.waitFor(() => expect(submitter.isBusy()).toBe(false));
    submitter.arm(qr);
    expect(submitter.trigger(ready)).toBe(false);
    expect(submitter.trigger({ ...ready, totpCode: '111222' })).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('제출 중에는 수동 제출도 겹치지 않고, 끝나면(실패 포함) 다시 제출할 수 있다', async () => {
    let fail: (error: Error) => void = () => undefined;
    const onSubmit = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const submitter = createPairingSubmitter(onSubmit);
    const payload = { mode: 'qr', deviceName: '폰', totpCode: '654321', qrPayload: qr } as const;
    expect(submitter.submit(payload)).toBe(true);
    expect(submitter.submit(payload)).toBe(false);
    fail(new Error('실패'));
    await vi.waitFor(() => expect(submitter.isBusy()).toBe(false));
    expect(submitter.submit(payload)).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});

describe('REQ-1 formatRemoteConnectError', () => {
  const named = (name: string, message: string) => Object.assign(new Error(message), { name });

  it.each([
    [new TypeError('Failed to fetch'), [lanUrl], ['같은 Wi-Fi', '원격 호스트']],
    [named('NetworkError', 'A network error occurred.'), [tailscaleUrl], ['Tailscale', '원격 호스트']],
    ['호스트에 연결하지 못했습니다. (Failed to fetch)', [lanUrl, tailscaleUrl], ['같은 Wi-Fi', 'Tailscale']],
    [new TypeError('Failed to fetch'), [quickTunnelUrl], ['인터넷', '새 QR']],
    [named('AbortError', 'signal is aborted'), [tailscaleUrl], ['응답이 늦', 'Tailscale']],
    ['LAN(요청 타임아웃 (1200ms))', [lanUrl], ['응답이 늦', '같은 Wi-Fi']],
    ['HTTP 401', [], ['인증', 'OTP']],
    ['HTTP 423 LOCKED', [], ['잠', '15분']],
    ['HTTP 404', [], ['QR', '새 QR']],
    ['페어링 교환에 실패했습니다 (HTTP 503).', [], ['집 PC', '다시']],
  ])('%s → 한국어 1줄 진단', (error, urls, words) => {
    const text = formatRemoteConnectError(error, urls);
    for (const word of words) expect(text).toContain(word);
    expect(text).not.toMatch(/\n|Failed to fetch|Error|HTTP/);
  });

  it('시도하지 않은 경로는 안내하지 않는다', () => {
    expect(formatRemoteConnectError('Failed to fetch', [lanUrl])).not.toContain('Tailscale');
    expect(formatRemoteConnectError('Failed to fetch', [tailscaleUrl])).not.toContain('Wi-Fi');
  });

  it('이미 쉬운 한국어 안내는 유지하고, 알 수 없는 영문과 비밀 원문은 내보내지 않는다', () => {
    expect(formatRemoteConnectError(new Error('페어링 세션이 만료되었습니다.'))).toBe('페어링 세션이 만료되었습니다.');
    expect(formatRemoteConnectError('Error: 페어링 세션이 만료되었습니다.')).toBe('페어링 세션이 만료되었습니다.');
    const secret = 'ab'.repeat(32);
    expect(formatRemoteConnectError(new Error(`오류 ${secret}`))).not.toContain(secret);
    expect(formatRemoteConnectError(new Error(`bad token ${secret}`))).toMatch(/^연결 중 문제가 생겼습니다\. [^a-z]*집 PC/);
    expect(formatRemoteConnectError(undefined)).toContain('집 PC');
  });

  it('모달이 영문 오류 대신 진단을 표시한다', () => {
    const html = renderToStaticMarkup(createElement(RemoteConnectModal, {
      errorMessage: 'TypeError: Failed to fetch', onSubmit: () => undefined, onSwitchToLocal: () => undefined,
    }));
    expect(html).toContain('원격 호스트');
    expect(html).not.toContain('Failed to fetch');
  });
});

describe('REQ-2 Tailscale 경로 표시', () => {
  it.each([
    ['lan', 'lan'], ['tailscale', 'tailscale'], ['named-tunnel', 'cloudflare-named'], ['quick-tunnel', 'cloudflare-quick'],
  ] as const)('%s 연결을 %s 경로로 분류한다', (mode, kind) => {
    expect(resolveConnectionRouteKind(connected(mode))).toBe(kind);
  });

  it.each(['tailscale', undefined] as const)('설정 탭의 배지와 상태를 Tailscale VPN으로 표시한다 (route=%s)', (connectionRoute) => {
    const html = renderToStaticMarkup(createElement(MobileSettingsTab, {
      connectionState: connected('tailscale'), connectionRoute, onDisconnectHost: () => undefined,
    }));
    expect(html).toContain('<span class="mobile-settings-route-pill">Tailscale VPN</span>');
    expect(html).toContain('Tailscale VPN (12ms)');
    expect(html).not.toContain('Cloudflare');
  });
});

describe('REQ-2 비비밀 최근 호스트', () => {
  const secrets = {
    deviceSecret: 'SECRET-device', accessToken: 'SECRET-access', refreshToken: 'SECRET-refresh',
    gistEncKey: 'SECRET-gist', pairSecret: 'SECRET-pair',
  };

  it('허용한 4개 필드의 origin만 저장하고 비밀 필드는 저장하지 않는다', () => {
    const storage = memoryStorage();
    const input = { hostName: 'home-pc', lanUrl: `${lanUrl}/?token=SECRET-url`, tailscaleUrl, namedTunnelUrl: 'https://pc.example.com/', ...secrets };
    rememberRecentRemoteHost(input, storage);
    expect([...storage.data.keys()]).toEqual([RECENT_REMOTE_HOST_STORAGE_KEY]);
    const raw = storage.data.get(RECENT_REMOTE_HOST_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('SECRET');
    expect(JSON.parse(raw)).toEqual({ hostName: 'home-pc', lanUrl, tailscaleUrl, namedTunnelUrl: 'https://pc.example.com' });
    expect(readRecentRemoteHost(storage)).toEqual(JSON.parse(raw));
  });

  it('변조된 저장값은 걸러내고 저장소 오류는 연결을 막지 않는다', () => {
    const storage = memoryStorage();
    storage.setItem(RECENT_REMOTE_HOST_STORAGE_KEY, JSON.stringify({ hostName: 'pc', lanUrl: 'https://evil.example', tailscaleUrl: lanUrl, accessToken: 'x' }));
    expect(readRecentRemoteHost(storage)).toEqual({ hostName: 'pc' });
    storage.setItem(RECENT_REMOTE_HOST_STORAGE_KEY, '{');
    expect(readRecentRemoteHost(storage)).toBeNull();
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => undefined };
    expect(readRecentRemoteHost(broken)).toBeNull();
    expect(() => rememberRecentRemoteHost({ hostName: 'pc' }, broken)).not.toThrow();
  });

  it('미연결 모달과 끊긴 설정 탭에 최근 호스트를 안내한다', () => {
    const storage = memoryStorage();
    rememberRecentRemoteHost({ hostName: 'home-pc', lanUrl, tailscaleUrl }, storage);
    vi.stubGlobal('localStorage', storage);
    const modal = renderToStaticMarkup(createElement(RemoteConnectModal, {
      recentHost: readRecentRemoteHost(), onSubmit: () => undefined, onSwitchToLocal: () => undefined,
    }));
    const tab = renderToStaticMarkup(createElement(MobileSettingsTab, {
      connectionState: disconnected, connectionRoute: 'disconnected', onDisconnectHost: () => undefined,
    }));
    for (const html of [modal, tab]) {
      for (const text of ['최근 연결한 집 PC', 'home-pc', lanUrl, tailscaleUrl]) expect(html).toContain(text);
      expect(html).not.toMatch(/\sstyle=/);
    }
    expect(tab).toContain('같은 Wi-Fi');
    expect(tab).not.toContain('Failed to fetch');
  });
});

describe('DEC-33 정적 가드', () => {
  const read = (path: string) => readFileSync(new URL(`../../src/renderer/${path}`, import.meta.url), 'utf8');

  it('수정한 TSX에 인라인 style이 없고 CSS에 HEX 색이 없다', () => {
    for (const path of ['components/remote/RemoteConnectModal.tsx', 'components/mobile/MobileSettingsTab.tsx', 'mobile/mobile-entry.tsx', 'tablet/tablet-entry.tsx']) {
      expect(read(path), path).not.toMatch(/\bstyle\s*=/);
    }
    expect(read('styles/v20-remote-mobile.css')).not.toMatch(/#[\da-f]{3,8}\b/i);
  });

  it('모바일·태블릿 진입점이 최근 호스트를 저장하고 모달에 전달한다', () => {
    for (const path of ['mobile/mobile-entry.tsx', 'tablet/tablet-entry.tsx']) {
      expect(read(path), path).toMatch(/rememberRecentRemoteHost\(\{/);
      expect(read(path), path).toContain('recentHost={readRecentRemoteHost()}');
    }
  });
});
