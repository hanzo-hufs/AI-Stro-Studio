/**
 * TASK-494 (DEC-558 Beta 2.0.0 Phase 2/3) 회귀 TDD:
 * 1. RemoteHostPanel SSR 렌더: 중지/실행+페어링 활성(6자리 코드·2분 만료·QR 페이로드)/Named Tunnel/등록 기기 2대+폐기/빈 기기 목록/DEC-33 정적 가드.
 * 2. bootstrap-mode: 기본 'local' 폴백, 'remote' 저장·복원, 비밀 필드 화이트리스트 차단, clearRemoteMode, isMobileViewport(768/769), remote/index.ts re-export.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  RemoteHostPanel,
  isValidNamedTunnelDomain,
  isValidTunnelMode,
  type ActivePairingSession,
  type PairedRemoteDevice,
} from '../../src/renderer/components/settings/RemoteHostPanel';
import {
  BOOTSTRAP_MODE_STORAGE_KEY,
  clearRemoteMode,
  isMobileViewport,
  loadBootstrapMode,
  sanitizeRemoteProfileMeta,
  saveBootstrapMode,
  type RemoteConnectionProfileMeta,
  type StorageLike,
} from '../../src/renderer/remote';

function createMemoryStorage(): StorageLike & { readonly store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

describe('TASK-494 REQ-1 — RemoteHostPanel SSR 렌더 및 DEC-33 정적 가드', () => {
  it('중지 상태에서 중지됨 배지, 3종 터널 모드, Secret Gist 오류 배너 및 빈 기기 목록 안내를 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: {
          enabled: false,
          tunnelMode: 'quick-gist',
          port: 48712,
        },
        status: {
          running: false,
          port: 48712,
          gistSyncedAt: null,
          gistError: 'GitHub Gist 토큰이 만료되었습니다.',
        },
        devices: [],
      }),
    );

    expect(html).toContain('원격 호스트 활성화');
    expect(html).toContain('중지됨');
    expect(html).toContain('Secret Gist 동기화 오류: GitHub Gist 토큰이 만료되었습니다.');
    expect(html).toContain('집 Wi-Fi(LAN) 직결만');
    expect(html).toContain('Cloudflare Quick Tunnel + 비공개 GitHub Gist 자동 주소록 (0원)');
    expect(html).toContain('Cloudflare Named Tunnel (고정 도메인)');
    expect(html).toContain('새 기기 등록 (QR · 6자리 코드)');
    expect(html).toContain('등록된 원격 기기가 없습니다.');
  });

  it('실행 중 + 페어링 활성 상태에서 포트 배지, 6자리 코드, 2분 만료 안내, QR 코드 SVG 및 복사 버튼을 렌더한다', () => {
    const pairing: ActivePairingSession = {
      pairSessionId: 'pair-sess-01',
      pairCode: '482917',
      expiresAt: '2026-12-21T05:12:00Z',
      qrPayload: '{"v":1,"hostId":"host-abc","pairSessionId":"pair-sess-01","pairCode":"482917"}',
    };

    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: {
          enabled: true,
          tunnelMode: 'quick-gist',
          port: 48712,
        },
        status: {
          running: true,
          port: 48712,
          gistSyncedAt: '2026-12-21T05:10:00Z',
          gistError: null,
        },
        pairingSession: pairing,
        devices: [],
      }),
    );

    expect(html).toContain('실행 중 · 포트 48712');
    expect(html).toContain('최신 Secret Gist 동기화: 2026-12-21T05:10:00Z');
    expect(html).toContain('482917');
    expect(html).toContain('2분 후 자동 만료됩니다. 만료 시각: 2026-12-21T05:12:00Z');
    expect(html).toContain('pair-sess-01');
    expect(html).toContain('QR 데이터 복사');
    expect(html).toContain('aria-label="새 기기 페어링 QR 코드"');
  });

  it('Named Tunnel 선택 시 고정 도메인 입력칸을 노출하고 기존 토큰 평문은 DOM에 재노출하지 않는다', () => {
    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: {
          enabled: true,
          tunnelMode: 'named-tunnel',
          namedTunnelDomain: 'studio.example.com',
          namedTunnelTokenConfigured: true,
        },
        status: {
          running: true,
          port: 48712,
        },
      }),
    );

    expect(html).toContain('고정 도메인');
    expect(html).toContain('value="studio.example.com"');
    expect(html).toContain('type="password"');
    expect(html).toContain('토큰 등록됨 (변경 시에만 새 토큰 입력)');
  });

  it('등록된 기기 2대의 메타정보와 기기별 1클릭 폐기(Revoke) 버튼을 렌더한다', () => {
    const devices: PairedRemoteDevice[] = [
      {
        deviceId: 'dev-laptop-01',
        deviceName: 'MacBook Pro 14',
        platform: 'remote-desktop',
        createdAt: '2026-12-20T10:00:00Z',
        lastSeenAt: '2026-12-21T04:55:00Z',
      },
      {
        deviceId: 'dev-android-02',
        deviceName: 'Galaxy S26',
        platform: 'android',
        createdAt: '2026-12-21T01:20:00Z',
        lastSeenAt: null,
      },
    ];

    const html = renderToStaticMarkup(
      createElement(RemoteHostPanel, {
        config: {
          enabled: true,
          tunnelMode: 'lan-only',
        },
        status: {
          running: true,
          port: 48712,
        },
        devices,
      }),
    );

    expect(html).toContain('연결된 기기 목록 (2대)');
    expect(html).toContain('MacBook Pro 14');
    expect(html).toContain('dev-laptop-01');
    expect(html).toContain('remote-desktop');
    expect(html).toContain('Galaxy S26');
    expect(html).toContain('dev-android-02');
    expect(html).toContain('android');
    expect(html).toContain('접속 기록 없음');
    const revokeMatches = html.match(/>연결 해제<\/button>/g) ?? [];
    expect(revokeMatches).toHaveLength(2);
  });

  it('DEC-33 정적 가드 및 V2-FE-16: 인라인 style= 0건, 도메인/모드 검증, 저장 실패 시 토큰 즉시 초기화를 확인한다', () => {
    const src = readFileSync(
      resolve(__dirname, '../../src/renderer/components/settings/RemoteHostPanel.tsx'),
      'utf8',
    );
    expect(src).not.toMatch(/\sstyle=\{/);
    expect(src).not.toMatch(/\sstyle="/);
    expect(src).not.toMatch(/\son[a-z]+="/i);
    expect(src).toMatch(/finally\s*\{\s*setNewTunnelToken\(''\);/);

    expect(isValidNamedTunnelDomain('studio.example.com')).toBe(true);
    expect(isValidNamedTunnelDomain('aistro-1.sub.example.co.kr')).toBe(true);
    expect(isValidNamedTunnelDomain('https://studio.example.com')).toBe(false);
    expect(isValidNamedTunnelDomain('bad host.com')).toBe(false);
    expect(isValidNamedTunnelDomain('studio.example.com\n')).toBe(false);

    expect(isValidTunnelMode('lan-only')).toBe(true);
    expect(isValidTunnelMode('quick-gist')).toBe(true);
    expect(isValidTunnelMode('named-tunnel')).toBe(true);
    expect(isValidTunnelMode('invalid-mode')).toBe(false);
  });
});

describe('TASK-494 REQ-2 — bootstrap-mode 저장·복원, 비밀값 차단, 뷰포트 판정', () => {
  it('초기 상태 또는 손상된 JSON에서는 기본 local 모드로 안전 폴백한다', () => {
    const storage = createMemoryStorage();
    expect(loadBootstrapMode(storage)).toEqual({ mode: 'local', meta: null });

    storage.setItem(BOOTSTRAP_MODE_STORAGE_KEY, '{broken-json');
    expect(loadBootstrapMode(storage)).toEqual({ mode: 'local', meta: null });

    storage.setItem(BOOTSTRAP_MODE_STORAGE_KEY, JSON.stringify({ mode: 'unknown', meta: null }));
    expect(loadBootstrapMode(storage)).toEqual({ mode: 'local', meta: null });
  });

  it('remote 모드와 허용 메타데이터를 저장·복원하고 clearRemoteMode로 local로 초기화한다', () => {
    const storage = createMemoryStorage();
    const meta: RemoteConnectionProfileMeta = {
      hostId: 'host-main-01',
      deviceId: 'dev-laptop-01',
      deviceName: 'Work Laptop',
      lanUrl: 'https://192.168.0.24:48712',
      namedTunnelUrl: 'https://studio.example.com',
      gistId: 'gist-abc123',
    };

    const saved = saveBootstrapMode('remote', meta, storage);
    expect(saved).toEqual({ mode: 'remote', meta });
    expect(loadBootstrapMode(storage)).toEqual({ mode: 'remote', meta });

    const cleared = clearRemoteMode(storage);
    expect(cleared).toEqual({ mode: 'local', meta: null });
    expect(storage.getItem(BOOTSTRAP_MODE_STORAGE_KEY)).toBeNull();
    expect(loadBootstrapMode(storage)).toEqual({ mode: 'local', meta: null });
  });

  it('deviceSecret · accessToken · refreshToken · gistEncKey 등 비밀 필드를 섞어 넘겨도 localStorage에 절대 저장하지 않는다', () => {
    const storage = createMemoryStorage();
    const taintedMeta = {
      hostId: 'host-main-01',
      deviceId: 'dev-android-02',
      deviceName: 'Pixel 10',
      lanUrl: 'https://192.168.0.24:48712',
      deviceSecret: 'SUPER_SECRET_HMAC_KEY',
      accessToken: 'ACCESS_TOKEN_VALUE',
      refreshToken: 'REFRESH_TOKEN_VALUE',
      gistEncKey: 'AES_256_GCM_KEY_BYTES',
      pairSecret: 'PAIR_SECRET_BYTES',
    } as unknown as RemoteConnectionProfileMeta;

    saveBootstrapMode('remote', taintedMeta, storage);
    const rawJson = storage.getItem(BOOTSTRAP_MODE_STORAGE_KEY) ?? '';

    expect(rawJson).toContain('host-main-01');
    expect(rawJson).toContain('dev-android-02');
    expect(rawJson).toContain('Pixel 10');
    expect(rawJson).not.toContain('deviceSecret');
    expect(rawJson).not.toContain('SUPER_SECRET_HMAC_KEY');
    expect(rawJson).not.toContain('accessToken');
    expect(rawJson).not.toContain('ACCESS_TOKEN_VALUE');
    expect(rawJson).not.toContain('refreshToken');
    expect(rawJson).not.toContain('REFRESH_TOKEN_VALUE');
    expect(rawJson).not.toContain('gistEncKey');
    expect(rawJson).not.toContain('AES_256_GCM_KEY_BYTES');
    expect(rawJson).not.toContain('pairSecret');
    expect(rawJson).not.toContain('PAIR_SECRET_BYTES');

    const loaded = loadBootstrapMode(storage);
    expect(loaded).toEqual({
      mode: 'remote',
      meta: {
        hostId: 'host-main-01',
        deviceId: 'dev-android-02',
        deviceName: 'Pixel 10',
        lanUrl: 'https://192.168.0.24:48712',
      },
    });
  });

  it('isMobileViewport는 768px 이하에서 true, 769px 이상에서 false를 반환한다', () => {
    expect(isMobileViewport(768)).toBe(true);
    expect(isMobileViewport(390)).toBe(true);
    expect(isMobileViewport(769)).toBe(false);
    expect(isMobileViewport(1280)).toBe(false);
    expect(isMobileViewport(Number.NaN)).toBe(false);
  });

  it('V2-FE-08: meta가 null이거나 URL/필드 형식이 손상된 경우 local 안전 폴백 및 위험 URL 제거가 동작한다', () => {
    const storage = createMemoryStorage();
    storage.setItem(BOOTSTRAP_MODE_STORAGE_KEY, JSON.stringify({ mode: 'remote', meta: null }));
    expect(loadBootstrapMode(storage)).toEqual({ mode: 'local', meta: null });

    expect(
      sanitizeRemoteProfileMeta({
        hostId: 'host-1\n',
        deviceId: 'dev-1',
        deviceName: 'My Laptop',
      }),
    ).toBeNull();

    expect(
      sanitizeRemoteProfileMeta({
        hostId: 'host-1',
        deviceId: 'dev-1',
        deviceName: 'A'.repeat(49),
      }),
    ).toBeNull();

    const sanitized = sanitizeRemoteProfileMeta({
      hostId: 'host-1',
      deviceId: 'dev-1',
      deviceName: 'My Laptop',
      lanUrl: 'javascript:alert(1)',
      namedTunnelUrl: 'http://public.example.com',
      gistId: '../bad',
    });
    expect(sanitized).toEqual({
      hostId: 'host-1',
      deviceId: 'dev-1',
      deviceName: 'My Laptop',
    });
  });
});
