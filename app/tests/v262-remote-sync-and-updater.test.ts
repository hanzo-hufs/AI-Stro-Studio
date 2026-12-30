/**
 * TASK-713: 호스트 bootId·대화 공백 병합·페어링 폴백·Android 설치 취소 사유.
 */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventRingBuffer, createRemoteHostServer, signRemoteRequest } from '../src/main/remote-host/index';
import {
  fillMobileHistoryGap,
  mergeMobileMessages,
  mobileHistoryHasGap,
} from '../src/renderer/mobile/mobile-entry';
import { compareSemver } from '../src/renderer/remote/apk-updater';
import { createRemoteAistroBridge, type RemoteWebSocketLike } from '../src/renderer/remote/remote-bridge';
import { cancelActivePairing, requestRemotePairing } from '../src/renderer/remote/remote-session';

const CLOCK_SKEW = '집 PC와 이 기기의 시계가 맞지 않습니다.';
const NETWORK = '집 PC에 닿지 못했습니다.';
const CANCELLED = '페어링을 취소했습니다.';

type MobileDeptChatMessage = Parameters<typeof mergeMobileMessages>[0][number];

const message = (id: string, ts: string, text = id): MobileDeptChatMessage => ({
  id, role: 'user', text, ts,
});

class FakeSocket implements RemoteWebSocketLike {
  readyState = 0;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string, headers: Readonly<Record<string, string>>) {
    this.url = url;
    this.headers = headers;
  }

  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  send(): void { /* ping */ }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  frame(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function pairQr(extra: Record<string, unknown> = {}) {
  return {
    v: 1 as const,
    hostId: 'host-1',
    pairSessionId: 'sess-713',
    pairCode: 'ABC123',
    pairSecret: 'a'.repeat(64),
    lanUrl: 'http://192.168.0.10:48712',
    quickTunnelUrl: 'https://old.example',
    ...extra,
  };
}

function pairedBody() {
  return JSON.stringify({
    deviceId: 'device-1',
    deviceSecret: 'b'.repeat(32),
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    hostId: 'host-1',
  });
}

async function gistEnvelope(key: Uint8Array, hostId: string): Promise<string> {
  const iv = new Uint8Array(12);
  const cryptoKey = await crypto.subtle.importKey('raw', new Uint8Array(key), { name: 'AES-GCM' }, false, ['encrypt']);
  const additionalData = new TextEncoder().encode(`aistro-gist-v1\nAES-256-GCM\n${hostId}\n2026-12-30T00:00:00.000Z`);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128, additionalData },
    cryptoKey,
    new TextEncoder().encode(JSON.stringify({
      quickTunnelUrl: 'https://fresh.example',
      namedTunnelUrl: null,
      lanUrl: null,
      issuedAt: '2026-12-30T00:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z',
    })),
  ));
  const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
  return JSON.stringify({
    v: 1,
    alg: 'AES-256-GCM',
    hostId,
    updatedAt: '2026-12-30T00:00:00.000Z',
    iv: toB64(iv),
    tag: toB64(encrypted.slice(encrypted.length - 16)),
    ciphertext: toB64(encrypted.slice(0, encrypted.length - 16)),
  });
}

describe('TASK-713 bootId와 재시작 재동기화', () => {
  it('bootId는 버퍼 안에서 유지되고 인스턴스마다 다르다', () => {
    const first = new EventRingBuffer({ bootId: 'boot-a' });
    const second = new EventRingBuffer();
    expect(first.bootId).toBe('boot-a');
    expect(second.bootId).not.toBe(first.bootId);
    expect(second.bootId.length).toBeGreaterThan(0);
    expect(() => new EventRingBuffer({ bootId: '   ' })).toThrow(RangeError);
  });

  it('afterSeq가 최신보다 크면 재시작으로 resync하고, 같으면 따라잡은 상태다', () => {
    const buffer = new EventRingBuffer({ bootId: 'boot-a' });
    buffer.push('chat:event', { n: 1 }, 1_000);
    buffer.push('chat:event', { n: 2 }, 2_000);
    expect(buffer.getAfter(2, 2_500).resyncRequired).toBe(false);
    expect(buffer.getAfter(99, 2_500)).toEqual({ events: [], resyncRequired: true, latestSeq: 2 });
  });

  it('첫 bootId는 재동기화를 일으키지 않고, 변경과 resync-required는 lastSeq를 되돌린다', async () => {
    const sockets: FakeSocket[] = [];
    const resync: number[] = [];
    const statuses: Array<{ estop?: boolean }> = [];
    const bridge = createRemoteAistroBridge({
      getEndpoint: async () => ({ url: 'http://127.0.0.1:9', mode: 'lan', latencyMs: 1 }),
      deviceId: 'device-a',
      deviceSecret: 'secret',
      getAccessToken: async () => 'token',
      onAuthExpired: async () => false,
      onTotpPrompt: async () => null,
      onResyncRequired: (seq) => resync.push(seq),
      onHostStatus: (status) => statuses.push(status),
      createWebSocket: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket;
      },
    });
    const opened = new Promise<void>((resolveOpen) => {
      const timer = setInterval(() => {
        if (sockets[0]) {
          clearInterval(timer);
          resolveOpen();
        }
      }, 0);
    });
    void bridge.connect();
    await opened;
    sockets[0]?.open();
    sockets[0]?.frame({ type: 'host-status', bootId: 'boot-1', currentSeq: 8, estop: true });
    expect(resync).toEqual([]);
    expect(bridge.getConnectionState().lastSeq).toBe(0);
    expect(statuses).toEqual([{ bootId: 'boot-1', currentSeq: 8, estop: true }]);
    sockets[0]?.frame({ type: 'host-status', bootId: 'boot-2', currentSeq: 1, estop: false });
    sockets[0]?.frame({ type: 'resync-required', currentSeq: 4 });
    expect(resync).toEqual([1, 4]);
    expect(bridge.getConnectionState().lastSeq).toBe(4);
    bridge.disconnect();
  });
});

describe('TASK-713 대화 공백 병합', () => {
  it('중간 시각의 메시지를 이웃 사이에 넣고 더 짧은 새 페이지를 버리지 않는다', () => {
    const history = [message('a', '2026-12-30T00:00:00.000Z'), message('c', '2026-12-30T00:00:02.000Z')];
    const merged = mergeMobileMessages(history, [message('b', '2026-12-30T00:00:01.000Z', '사이')]);
    expect(merged.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    const shorter = mergeMobileMessages(history, [message('n', '2026-12-30T00:00:03.000Z', '최신')]);
    expect(shorter.map((item) => item.id)).toEqual(['a', 'c', 'n']);
  });

  it('화면 앵커가 최신 페이지에 없으면 이전 쪽을 읽어 공백을 메운다', async () => {
    const screen = [message('anchor', '2026-12-30T00:00:00.000Z', '이전')];
    const latest = [message('new', '2026-12-30T00:00:05.000Z', '최신')];
    expect(mobileHistoryHasGap(screen, latest)).toBe(true);
    const invoke = vi.fn(async (_channel: string, request: { beforeItemId: string | null }) => {
      if (request.beforeItemId === 'new') {
        return {
          items: [{ kind: 'user', id: 'mid', at: '2026-12-30T00:00:03.000Z', text: '중간' }],
          hasMore: true,
        };
      }
      return {
        items: [{ kind: 'user', id: 'anchor', at: '2026-12-30T00:00:00.000Z', text: '이전' }],
        hasMore: false,
      };
    });
    const filled = await fillMobileHistoryGap(
      { invoke } as never,
      'p',
      'role-0',
      screen,
      latest,
      true,
      'new',
    );
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(filled.map((item) => item.id)).toEqual(['anchor', 'mid', 'new']);
  });
});

describe('TASK-713 페어링 타임아웃·Gist·취소', () => {
  afterEach(() => {
    cancelActivePairing();
    vi.useRealTimers();
  });

  it('첫 주소가 시간 초과되면 다음 주소를 시도한다', async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('192.168.0.10')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }
      return Promise.resolve(new Response(pairedBody(), { status: 200 }));
    });
    const pending = requestRemotePairing(
      { qr: pairQr(), deviceName: '폰', totpCode: '123456' },
      { fetchImpl: fetchImpl as unknown as typeof fetch, nowMs: () => 1_700_000_000_000 },
    );
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(pending).resolves.toMatchObject({ baseUrl: 'https://old.example' });
    expect(urls[0]).toContain('192.168.0.10');
    expect(urls.some((url) => url.includes('old.example'))).toBe(true);
  });

  it('QR 주소가 모두 실패하면 Gist의 최신 주소로 이어 간다', async () => {
    const key = new Uint8Array(32).fill(7);
    const envelope = await gistEnvelope(key, 'host-1');
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('api.github.com/gists/')) {
        return new Response(JSON.stringify({
          files: { 'aistro-endpoint.enc.json': { content: envelope } },
        }), { status: 200 });
      }
      if (url.includes('fresh.example')) return new Response(pairedBody(), { status: 200 });
      throw new TypeError('Failed to fetch');
    });
    const credentials = await requestRemotePairing({
      qr: pairQr({
        gistId: 'gist713',
        gistEncKey: Buffer.from(key).toString('base64'),
      }),
      deviceName: '폰',
      totpCode: '',
    }, { fetchImpl: fetchImpl as unknown as typeof fetch, nowMs: () => Date.parse('2026-12-30T00:00:00.000Z') });
    expect(credentials.baseUrl).toBe('https://fresh.example');
    expect(urls.some((url) => url.includes('api.github.com/gists/gist713'))).toBe(true);
  });

  it('취소는 시계 오차·네트워크 미도달과 다른 문구로 끊긴다', async () => {
    const hanging = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));
    const pending = requestRemotePairing(
      { qr: pairQr(), deviceName: '폰', totpCode: '' },
      { fetchImpl: hanging as unknown as typeof fetch, nowMs: () => 1_700_000_000_000 },
    );
    await Promise.resolve();
    cancelActivePairing();
    await expect(pending).rejects.toThrow(CANCELLED);

    const skew = vi.fn(async () => new Response(JSON.stringify({ code: 'TIMESTAMP_SKEW' }), { status: 401 }));
    await expect(requestRemotePairing(
      { qr: pairQr(), deviceName: '폰', totpCode: '' },
      { fetchImpl: skew as unknown as typeof fetch, nowMs: () => 1_700_000_000_000 },
    )).rejects.toThrow(CLOCK_SKEW);

    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(requestRemotePairing(
      { qr: pairQr(), deviceName: '폰', totpCode: '' },
      { fetchImpl: offline as unknown as typeof fetch, nowMs: () => 1_700_000_000_000 },
    )).rejects.toThrow(NETWORK);
  });
});

describe('TASK-713 호스트 상태와 Android 설치 사유', () => {
  const servers: Array<{ close: () => Promise<void> }> = [];
  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.close();
  });

  it('health는 bootId를 포함하고, 페어링 시계 오차는 401 TIMESTAMP_SKEW다', async () => {
    const buffer = new EventRingBuffer({ bootId: 'boot-health' });
    const handle = createRemoteHostServer({
      hostId: 'host-test',
      version: '2.0.0',
      ringBuffer: buffer,
      resolveDeviceSecret: () => '0123456789abcdef0123456789abcdef',
      exchangePairing: async () => null,
      refreshAccessToken: async () => null,
      verifyAccessToken: async () => true,
      verifyTotp: async () => false,
      invoke: async () => null,
      send: async () => undefined,
    });
    const address = await handle.start();
    servers.push(handle);
    const body = '';
    const ts = Math.floor(Date.now() / 1000);
    const nonce = 'ab'.repeat(16);
    const signature = signRemoteRequest('0123456789abcdef0123456789abcdef', {
      method: 'GET', pathWithQuery: '/api/v1/health', timestampSec: ts, nonce, rawBody: body,
    });
    const health = await new Promise<{ status: number; json: { bootId?: string; estop?: boolean } }>((done, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: address.port, method: 'GET', path: '/api/v1/health',
        headers: {
          'X-AIStro-Device-Id': 'device-a',
          'X-AIStro-Timestamp': String(ts),
          'X-AIStro-Nonce': nonce,
          'X-AIStro-Signature': signature,
          Authorization: 'Bearer token',
        },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      req.end();
    });
    expect(health.status).toBe(200);
    expect(health.json.bootId).toBe('boot-health');

    const stale = await new Promise<{ status: number; code?: string }>((done, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: address.port, method: 'POST', path: '/api/v1/pair/exchange',
        headers: {
          'Content-Type': 'application/json',
          'X-AIStro-Timestamp': String(ts - 300),
          'X-AIStro-Nonce': 'cd'.repeat(16),
          'X-AIStro-Signature': 'ef'.repeat(32),
        },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { code?: string };
          done({ status: res.statusCode ?? 0, code: parsed.code });
        });
      });
      req.on('error', reject);
      req.end(JSON.stringify({ pairSessionId: 'sess-713' }));
    });
    expect(stale).toEqual({ status: 401, code: 'TIMESTAMP_SKEW' });
  });

  it('STATUS_FAILURE_ABORTED는 상태 메시지를 유지한 채 실제 취소를 구분한다', () => {
    const template = readFileSync(resolve(__dirname, '../scripts/apply-android-native-patches.mjs'), 'utf8');
    const aborted = template.split('STATUS_FAILURE_ABORTED) {')[1]?.split('} else {')[0] ?? '';
    expect(aborted).toContain('EXTRA_STATUS_MESSAGE');
    expect(aborted).toContain('finishSuccess("cancelled"');
    expect(aborted).toContain('SIGNATURE');
    for (const javaPath of [
      '../mobile/android/app/src/main/java/studio/aistro/mobile/ApkUpdaterPlugin.java',
      '../tablet/android/app/src/main/java/com/aistro/tablet/ApkUpdaterPlugin.java',
    ]) {
      const java = readFileSync(resolve(__dirname, javaPath), 'utf8');
      const branch = java.split('STATUS_FAILURE_ABORTED) {')[1]?.split('} else {')[0] ?? '';
      expect(branch).toContain('EXTRA_STATUS_MESSAGE');
      expect(branch).toContain('finishSuccess("cancelled"');
    }
  });

  it('버전 문자열을 해석하지 못하면 같음(0)으로 보지 않는다', () => {
    expect(compareSemver('nope', '1.0.0')).toBeNull();
    expect(compareSemver('1.2.3', '1.2.3')).toBe(0);
  });
});
