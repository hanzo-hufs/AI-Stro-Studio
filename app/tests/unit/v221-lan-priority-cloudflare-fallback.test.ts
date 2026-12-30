/**
 * 모바일·태블릿 LAN 최우선 연결 → LAN 불가·불안정 시 Cloudflare 자동 폴백 → LAN 복구 시 자동 승격 단위 테스트.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptGistEndpointPayload } from '../../src/main/remote-host/crypto-auth';
import { createMobileRemoteConnection } from '../../src/renderer/mobile/mobile-entry';
import {
  DEFAULT_GIST_FILENAME,
  resolveRemoteEndpoint,
  type ResolvedEndpoint,
} from '../../src/renderer/remote/endpoint-resolver';
import { createRemoteAistroBridge } from '../../src/renderer/remote/remote-bridge';
import { probePairedLanEndpoint, resolvePairedEndpoint } from '../../src/renderer/remote/remote-session';

const HOST_ID = '1baf0d8f-281a-4543-b566-e6274d5375e5';
const GIST_HOST_ID = 'de0d7ab43ef6ea3f';
const NOW = Date.parse('2026-12-26T15:00:00Z');
const LAN_URL = 'http://192.168.0.24:48712';
const NEW_LAN_URL = 'http://192.168.0.55:48712';
const NAMED_CF_URL = 'https://aistro.example.com';
const QUICK_CF_URL = 'https://live-tunnel.trycloudflare.com';
const GIST_KEY = Buffer.alloc(32, 7);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LAN 최우선 탐색 및 Cloudflare 자동 폴백', () => {
  it('LAN과 Cloudflare가 모두 응답하면 LAN 직결을 최우선으로 선택한다', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/health') return Response.json({ hostId: HOST_ID });
      return Response.json({ ok: true });
    });

    const resolved = await resolveRemoteEndpoint(
      {
        expectedHostId: HOST_ID,
        lanUrl: LAN_URL,
        namedTunnelUrl: NAMED_CF_URL,
        quickTunnelUrl: QUICK_CF_URL,
        deviceId: 'dev-1',
        deviceSecret: 'secret',
      },
      { fetchImpl, nowMs: () => NOW },
    );

    expect(resolved.mode).toBe('lan');
    expect(resolved.url).toBe(LAN_URL);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('LAN이 불가하면 즉시 Cloudflare(Named 또는 저장된 Quick Tunnel)로 폴백한다', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.origin === LAN_URL) throw new TypeError('Failed to fetch');
      if (url.origin === QUICK_CF_URL && url.pathname === '/api/v1/health') {
        return Response.json({ hostId: HOST_ID });
      }
      throw new Error(`unexpected ${url.href}`);
    });

    const resolved = await resolvePairedEndpoint(
      {
        hostId: HOST_ID,
        deviceId: 'dev-1',
        lanUrl: LAN_URL,
        quickTunnelUrl: QUICK_CF_URL,
        baseUrl: LAN_URL,
      },
      'secret',
      { fetchImpl, nowMs: () => NOW },
    );

    expect(resolved.mode).toBe('quick-tunnel');
    expect(resolved.url).toBe(QUICK_CF_URL);
  });

  it('기존 LAN이 실패해 Gist를 복호화했을 때 Gist에 새 LAN IP가 있으면 Quick Tunnel보다 최신 LAN을 우선 연결한다', async () => {
    const updatedAt = new Date(NOW).toISOString();
    const envelope = encryptGistEndpointPayload(GIST_KEY, {
      hostId: GIST_HOST_ID,
      updatedAt,
      payload: {
        quickTunnelUrl: QUICK_CF_URL,
        namedTunnelUrl: null,
        lanUrl: NEW_LAN_URL,
        lanCertSha256: null,
        hostPublicKeyEd25519: 'pub',
        issuedAt: updatedAt,
        expiresAt: new Date(NOW + 60_000).toISOString(),
      },
    });

    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.github.com') {
        return Response.json({
          files: { [DEFAULT_GIST_FILENAME]: { content: JSON.stringify(envelope) } },
        });
      }
      if (url.origin === LAN_URL) throw new TypeError('old LAN unreachable');
      if (url.origin === NEW_LAN_URL && url.pathname === '/api/v1/health') {
        return Response.json({ hostId: HOST_ID });
      }
      if (url.origin === QUICK_CF_URL && url.pathname === '/api/v1/health') {
        return Response.json({ hostId: HOST_ID });
      }
      throw new Error(`unexpected ${url.href}`);
    });

    const resolved = await resolvePairedEndpoint(
      {
        hostId: HOST_ID,
        deviceId: 'dev-1',
        lanUrl: LAN_URL,
        gistId: 'gist-123',
        gistEncKey: GIST_KEY,
        baseUrl: QUICK_CF_URL,
      },
      'secret',
      { fetchImpl, nowMs: () => NOW },
    );

    expect(resolved.mode).toBe('lan');
    expect(resolved.url).toBe(NEW_LAN_URL);
    expect(fetchImpl.mock.calls.some(([u]) => String(u).startsWith(QUICK_CF_URL))).toBe(false);
  });

  it('skipLan이 true이면 LAN이 응답하더라도 건너뛰고 Cloudflare로 직행한다', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/health') return Response.json({ hostId: HOST_ID });
      return Response.json({ ok: true });
    });

    const resolved = await resolvePairedEndpoint(
      {
        hostId: HOST_ID,
        deviceId: 'dev-1',
        lanUrl: LAN_URL,
        namedTunnelUrl: NAMED_CF_URL,
        baseUrl: LAN_URL,
      },
      'secret',
      { fetchImpl, nowMs: () => NOW, skipLan: true },
    );

    expect(resolved.mode).toBe('named-tunnel');
    expect(resolved.url).toBe(NAMED_CF_URL);
    expect(fetchImpl.mock.calls.some(([u]) => String(u).startsWith(LAN_URL))).toBe(false);
  });
});

describe('LAN 불안정 감지 → Cloudflare 전환 및 LAN 복구 자동 승격', () => {
  it('LAN 연결이 짧은 시간 내 2회 끊기면 불안정으로 판정해 preferFallback=true로 Cloudflare로 즉시 전환한다', async () => {
    vi.useFakeTimers();
    let clock = NOW;
    const sockets: Array<EventTarget & { readyState: number; close: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> }> = [];
    const createWebSocket = vi.fn(() => {
      const sock = Object.assign(new EventTarget(), {
        readyState: 1,
        close: vi.fn(),
        send: vi.fn(),
      });
      sockets.push(sock);
      return sock;
    });

    const lanEp: ResolvedEndpoint = { url: LAN_URL, mode: 'lan', latencyMs: 5 };
    const cfEp: ResolvedEndpoint = { url: QUICK_CF_URL, mode: 'quick-tunnel', latencyMs: 80 };
    const resolveEndpoint = vi.fn(async (ctx?: { readonly preferFallback?: boolean }) =>
      ctx?.preferFallback ? cfEp : lanEp,
    );
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ticket: 'ws-ticket' }));

    const bridge = createRemoteAistroBridge({
      getEndpoint: () => resolveEndpoint(),
      resolveEndpoint,
      deviceId: 'dev-1',
      signRequest: async () => 'sig',
      getAccessToken: async () => 'tok',
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      fetchImpl,
      createWebSocket,
      wsAuthMode: 'ticket',
      initialReconnectDelayMs: 50,
      maxReconnectDelayMs: 50,
      jitterMaxMs: 0,
      lanUnstableWindowMs: 60_000,
      lanUnstableThreshold: 2,
      lanUnstableCooldownMs: 120_000,
      nowMs: () => clock,
      randomUnit: () => 0,
    });

    try {
      await bridge.connect();
      sockets[0]!.dispatchEvent(new Event('open'));
      expect(bridge.getConnectionState().endpoint?.mode).toBe('lan');

      // 1회차 LAN 끊김 → 즉시 재탐색(아직 threshold 1/2이므로 LAN 1회 재시도)
      clock += 5_000;
      sockets[0]!.dispatchEvent(new Event('close'));
      await vi.advanceTimersByTimeAsync(60);
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      sockets[1]!.dispatchEvent(new Event('open'));

      // 2회차 LAN 끊김 (60초 이내 2회) → LAN 불안정 쿨다운 발동 → Cloudflare 즉시 전환!
      clock += 5_000;
      sockets[1]!.dispatchEvent(new Event('close'));
      await vi.advanceTimersByTimeAsync(60);
      await vi.waitFor(() => expect(sockets).toHaveLength(3));
      expect(resolveEndpoint).toHaveBeenLastCalledWith(expect.objectContaining({ preferFallback: true }));
      expect(bridge.getConnectionState().endpoint?.mode).toBe('quick-tunnel');
      expect(bridge.getConnectionState().endpoint?.url).toBe(QUICK_CF_URL);
    } finally {
      bridge.disconnect();
    }
  });

  it('Cloudflare 연결 중 LAN이 복구되면 주기 프로브에서 자동으로 LAN 직결로 승격 전환한다', async () => {
    vi.useFakeTimers();
    const sockets: Array<EventTarget & { readyState: number; close: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> }> = [];
    const createWebSocket = vi.fn(() => {
      const sock = Object.assign(new EventTarget(), {
        readyState: 1,
        close: vi.fn(),
        send: vi.fn(),
      });
      sockets.push(sock);
      return sock;
    });

    const lanEp: ResolvedEndpoint = { url: LAN_URL, mode: 'lan', latencyMs: 4 };
    const cfEp: ResolvedEndpoint = { url: QUICK_CF_URL, mode: 'quick-tunnel', latencyMs: 90 };
    let lanAvailable = false;
    const probePreferredLan = vi.fn(async () => (lanAvailable ? lanEp : null));
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ticket: 'ws-ticket' }));

    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => (lanAvailable ? lanEp : cfEp),
      resolveEndpoint: async (ctx) => (!ctx?.preferFallback && lanAvailable ? lanEp : cfEp),
      probePreferredLan,
      lanRecoveryIntervalMs: 1_000,
      deviceId: 'dev-1',
      signRequest: async () => 'sig',
      getAccessToken: async () => 'tok',
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      fetchImpl,
      createWebSocket,
      wsAuthMode: 'ticket',
    });

    try {
      await bridge.connect();
      sockets[0]!.dispatchEvent(new Event('open'));
      expect(bridge.getConnectionState().endpoint?.mode).toBe('quick-tunnel');

      // 집 Wi-Fi 복귀로 LAN이 살아남
      lanAvailable = true;
      await vi.advanceTimersByTimeAsync(1_050);

      expect(probePreferredLan).toHaveBeenCalled();
      expect(sockets[0]!.close).toHaveBeenCalledWith(1000, 'promote-to-lan');
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      sockets[1]!.dispatchEvent(new Event('open'));
      expect(bridge.getConnectionState().endpoint?.mode).toBe('lan');
      expect(bridge.getConnectionState().endpoint?.url).toBe(LAN_URL);
    } finally {
      bridge.disconnect();
    }
  });

  it('probePairedLanEndpoint 및 createMobileRemoteConnection이 LAN 우선·폴백·복구 경로를 정상 연결한다', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.origin === LAN_URL && url.pathname === '/api/v1/health') {
        return Response.json({ hostId: HOST_ID });
      }
      if (url.origin === LAN_URL && url.pathname.startsWith('/api/v1/ipc/invoke/')) {
        return Response.json({ ok: true, data: { projects: [] } });
      }
      throw new TypeError('unreachable');
    });

    const creds = {
      hostId: HOST_ID,
      deviceId: 'dev-1',
      deviceSecret: 'secret',
      accessToken: 'acc',
      refreshToken: 'ref',
      lanUrl: LAN_URL,
      quickTunnelUrl: QUICK_CF_URL,
      baseUrl: QUICK_CF_URL,
    };

    const probed = await probePairedLanEndpoint(creds, creds.deviceSecret, { fetchImpl, nowMs: () => NOW });
    expect(probed?.mode).toBe('lan');
    expect(probed?.url).toBe(LAN_URL);

    const { bridge } = createMobileRemoteConnection(creds, { fetchImpl, nowMs: () => NOW });
    await expect(bridge.ipc.invoke('project:list', {})).resolves.toEqual({ projects: [] });
    expect(bridge.getConnectionState().endpoint?.mode).toBe('lan');
  });
});
