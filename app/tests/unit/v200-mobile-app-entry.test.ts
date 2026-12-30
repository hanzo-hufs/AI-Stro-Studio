/**
 * TASK-507 (Beta 2.0.0 Phase 5 모바일 패키징) 회귀 TDD:
 * 1. app/mobile 구조 검증: package.json · capacitor.config.json · index.html(DEC-33 인라인 0건 · CSP · viewport-fit=cover)
 * 2. vite.mobile.config.ts: root(mobile) · base('./') · outDir(dist/mobile) · 기존 vite.config.ts 무변경 확인
 * 3. MobileAppRoot SSR 미연결 페어링 화면 + DEC-33 0위반
 * 4. 페어링 교환 서명 헤더 · 승인 이벤트 반영 헬퍼 검증
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  MANUAL_PAIRING_GUIDANCE,
  MobileAppRoot,
  PAIR_EXCHANGE_PATH,
  applyChatEventsToApprovals,
  applyChatEventsToDeptMessages,
  applyChatEventsToSessionStatus,
  mapProjectRolesToDesks,
  requestMobilePairing,
  type MobileRemoteConnection,
} from '../../src/renderer/mobile/mobile-entry';
import type { ParsedPairingQrPayload } from '../../src/renderer/components/remote/RemoteConnectModal';
import type { ProjectSummary } from '../../contracts/ipc-channels';
import type { RemoteAistroBridge, RemoteConnectionState } from '../../src/renderer/remote';

const APP_ROOT = resolve(__dirname, '../..');

function readApp(relPath: string): string {
  return readFileSync(resolve(APP_ROOT, relPath), 'utf8');
}

function readJson(relPath: string): Record<string, unknown> {
  return JSON.parse(readApp(relPath)) as Record<string, unknown>;
}

describe('TASK-507 REQ-1 — 독립 Capacitor Android 프로젝트 스캐폴드', () => {
  it('app/mobile/package.json이 Electron package.json과 분리된 모바일 선언을 갖춘다', () => {
    const pkg = readJson('mobile/package.json') as {
      name: string;
      private: boolean;
      version: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe('ai-stro-mobile');
    expect(pkg.private).toBe(true);
    expect(pkg.version).toMatch(/^2\.\d+\.\d+$/);
    for (const dep of ['@capacitor/core', '@capacitor/android', '@capacitor/local-notifications']) {
      expect(pkg.dependencies[dep]).toMatch(/^\^?[67]\./);
    }
    expect(pkg.devDependencies['@capacitor/cli']).toMatch(/^\^?[67]\./);
    expect(pkg.scripts['cap:sync']).toBeTruthy();
    expect(pkg.scripts['cap:add:android']).toBeTruthy();
    expect(pkg.scripts['apk:debug']).toBeTruthy();
    // Electron 데스크톱 의존성은 모바일로 복제하지 않는다.
    expect(pkg.dependencies).not.toHaveProperty('electron');
    expect(pkg.dependencies).not.toHaveProperty('react');
  });

  it('capacitor.config.json이 studio.aistro.mobile · ../dist/mobile · androidScheme https · smallIcon을 지정한다', () => {
    const config = readJson('mobile/capacitor.config.json') as {
      appId: string;
      appName: string;
      webDir: string;
      server: { androidScheme: string };
      plugins: { LocalNotifications: { smallIcon: string } };
    };
    expect(config.appId).toBe('studio.aistro.mobile');
    expect(config.appName).toBe('AI-Stro');
    expect(config.webDir).toBe('../dist/mobile');
    expect(config.server.androidScheme).toBe('https');
    expect(config.plugins.LocalNotifications.smallIcon).toBe('ic_stat_aistro');
  });

  it('app/mobile/index.html은 DEC-33 인라인 0건 · viewport-fit=cover · 엄격 CSP · mobile-entry 진입 스크립트를 갖춘다', () => {
    const html = readApp('mobile/index.html');
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toContain('<style');
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("script-src 'self'");
    expect(html).toContain("connect-src 'self' https: wss: http: ws:");
    expect(html).toContain("object-src 'none'");
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('<script type="module" src="../src/renderer/mobile/mobile-entry.tsx"></script>');
  });

  it('README_ANDROID.md가 인앱 선택 다운로드(설정 → 원격 호스트 · 모바일)와 수동 빌드 절차를 안내한다', () => {
    const readme = readApp('mobile/README_ANDROID.md');
    expect(readme).toContain('설정 → 원격 호스트 · 모바일');
    expect(readme).toContain('vite.mobile.config.ts');
    expect(readme).toContain('dist/mobile/index.html');
    expect(readme).toContain('npm run cap:sync');
  });
});

describe('TASK-507 REQ-2 — 전용 Vite 모바일 설정 및 진입점 구조', () => {
  it('vite.mobile.config.ts가 root mobile · base ./ · outDir dist/mobile로 독립 빌드한다', () => {
    const configSrc = readApp('vite.mobile.config.ts');
    expect(configSrc).toContain("root: path.resolve(__dirname, 'mobile')");
    expect(configSrc).toContain("base: './'");
    expect(configSrc).toContain("outDir: path.resolve(__dirname, 'dist/mobile')");
    expect(configSrc).toContain('emptyOutDir: true');
    expect(configSrc).toContain("from '@vitejs/plugin-react'");
    // 기존 Electron 설정은 건드리지 않는다.
    const electronConfig = readApp('vite.config.ts');
    expect(electronConfig).toContain("new URL('./dist/renderer', import.meta.url)");
    expect(electronConfig).not.toContain('mobile');
  });

  it('mobile-entry.tsx는 스타일 3종 import · Nocturne 테마 · 브리지/푸시 라우터/MobileShell을 조립한다', () => {
    const src = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(src).toContain("import '../styles/tokens.css';");
    expect(src).toContain("import '../styles/base.css';");
    expect(src).toContain("import '../styles/v20-remote-mobile.css';");
    expect(src).toContain("classList.add(THEME_CLASS_NOCTURNE)");
    expect(src).toContain('createRemoteAistroBridge');
    expect(src).toContain('createMobilePushRouter');
    expect(src).toContain('<MobileShell');
    expect(src).toContain('<RemoteConnectModal');
    expect(src).toContain("document.getElementById('root')");
  });
});

describe('TASK-507 REQ-3 — 단위 테스트 및 SSR · 페어링 검증', () => {
  it('MobileAppRoot 미연결 상태는 QR/6자리 페어링 모달과 OTP 입력을 SSR 렌더한다', () => {
    const html = renderToStaticMarkup(createElement(MobileAppRoot, { initialDeviceName: '내 Android 기기' }));
    expect(html).toContain('원격 접속 모드 — 메인 PC 연결');
    expect(html).toContain('QR 페이로드 붙여넣기');
    expect(html).toContain('복사한 QR 내용');
    expect(html).not.toContain('6자리 코드 수동 입력');
    expect(html).toContain('Google OTP 입력 (OTP 활성화 시 필요)');
    expect(html).toContain('내 Android 기기');
    expect(html).not.toContain('mobile-shell');
  });

  it('MobileAppRoot 미연결 초기 화면은 로컬 메인 PC 모드로 돌아가기 버튼을 숨긴다 (TASK-522 REQ-2)', () => {
    const html = renderToStaticMarkup(createElement(MobileAppRoot, { initialDeviceName: '내 Android 기기' }));
    expect(html).toContain('원격 접속 모드 — 메인 PC 연결');
    expect(html).toContain('페어링 및 원격 연결');
    expect(html).not.toContain('로컬 메인 PC 모드로 돌아가기');
    const entrySrc = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(entrySrc).toContain('hideLocalModeButton');
  });

  it('MobileAppRoot · RemoteConnectModal SSR 출력에 인라인 style= 및 문자열 이벤트가 0건이다 (DEC-33)', () => {
    const html = renderToStaticMarkup(createElement(MobileAppRoot));
    expect(html).not.toMatch(/\sstyle="/i);
    expect(html).not.toContain('dangerouslySetInnerHTML');
    const entrySrc = readApp('src/renderer/mobile/mobile-entry.tsx');
    expect(entrySrc).not.toMatch(/\sstyle=\{/);
    expect(entrySrc).not.toMatch(/\sstyle="/);
    expect(entrySrc).not.toMatch(/\son[a-z]+="/i);
    expect(entrySrc).not.toContain('dangerouslySetInnerHTML');
  });

  it('수동 입력 안내 문구가 페어링 세션·서명 키가 필요함을 알린다', () => {
    expect(MANUAL_PAIRING_GUIDANCE).toContain('pairSecret');
    expect(MANUAL_PAIRING_GUIDANCE).toContain('QR 데이터');
  });

  it('requestMobilePairing은 pairSecret HMAC으로 pair/exchange를 호출하고 응답 자격 증명을 반환한다', async () => {
    const qr: ParsedPairingQrPayload = {
      v: 1,
      hostId: 'host-507',
      pairSessionId: 'sess-507',
      pairCode: '123456',
      pairSecret: 'a'.repeat(64),
      lanUrl: 'https://192.168.0.24:48712',
      quickTunnelUrl: 'https://demo.trycloudflare.com',
    };
    const allowedUrls = [
      `https://192.168.0.24:48712${PAIR_EXCHANGE_PATH}`,
      `https://demo.trycloudflare.com${PAIR_EXCHANGE_PATH}`,
    ];
    let matchedBaseUrl = '';
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(allowedUrls).toContain(url);
      matchedBaseUrl = url.slice(0, url.length - PAIR_EXCHANGE_PATH.length);
      const headers = init?.headers as Record<string, string>;
      expect(headers['X-AIStro-Device-Id']).toBeUndefined();
      expect(headers['X-AIStro-Timestamp']).toMatch(/^\d+$/);
      expect(headers['X-AIStro-Nonce']).toMatch(/^[0-9a-f]{32}$/);
      expect(headers['X-AIStro-Signature']).toMatch(/^[0-9a-f]{64}$/);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        pairSessionId: 'sess-507',
        pairCode: '123456',
        totpCode: '654321',
        deviceName: '내 Android 기기',
        platform: 'android',
      });
      return new Response(
        JSON.stringify({
          deviceId: 'device-507',
          deviceSecret: 'b'.repeat(64),
          accessToken: 'c'.repeat(64),
          refreshToken: 'd'.repeat(64),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const credentials = await requestMobilePairing(
      { qr, deviceName: '내 Android 기기', totpCode: '654321' },
      { fetchImpl: fetchImpl as unknown as typeof fetch, platform: 'android', nowMs: () => 1_700_000_000_000 },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(credentials).toMatchObject({
      hostId: 'host-507',
      deviceId: 'device-507',
      deviceSecret: 'b'.repeat(64),
      accessToken: 'c'.repeat(64),
      refreshToken: 'd'.repeat(64),
      baseUrl: matchedBaseUrl,
      lanUrl: 'https://192.168.0.24:48712',
    });
  });

  it('applyChatEventsToApprovals가 approval.requested 추가와 approval.resolved 제거를 반영한다', () => {
    const requested = applyChatEventsToApprovals([], 'sess-1', [
      {
        type: 'approval.requested',
        approvalId: 'appr-1',
        title: '배포 실행',
        detail: '릴리스 업로드',
        kind: 'command',
        at: '2026-12-21T06:00:00.000Z',
      },
    ]);
    expect(requested).toHaveLength(1);
    expect(requested[0]).toMatchObject({ sessionId: 'sess-1', approvalId: 'appr-1', title: '배포 실행' });
    const resolved = applyChatEventsToApprovals(requested, 'sess-1', [
      { type: 'approval.resolved', approvalId: 'appr-1' },
    ]);
    expect(resolved).toHaveLength(0);
  });
});

function makeStubConnection(
  status: RemoteConnectionState['status'] = 'connected',
  mode: 'lan' | 'quick-tunnel' = 'lan',
  trustTier: 'readonly' | 'standard' | 'trusted' = 'standard',
): MobileRemoteConnection {
  const state: RemoteConnectionState = {
    status,
    endpoint: status === 'connected' ? { url: 'https://192.168.0.24:48712', mode, latencyMs: 12 } : null,
    lastSeq: 1,
    reconnectAttempt: 0,
    lastError: null,
  };
  const bridge = {
    ipc: {
      invoke: vi.fn(async () => ({ projects: [] })),
      send: vi.fn(),
      on: vi.fn(() => () => undefined),
    },
    getPathForFile: () => '',
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(),
    getConnectionState: () => state,
    onConnectionStateChange: vi.fn(() => () => undefined),
  } as unknown as RemoteAistroBridge;

  return {
    credentials: {
      hostId: 'host-513',
      deviceId: 'dev-513',
      deviceSecret: 's'.repeat(64),
      accessToken: 'a'.repeat(64),
      refreshToken: 'r'.repeat(64),
      baseUrl: 'https://192.168.0.24:48712',
      trustTier,
    },
    bridge,
    pushRouter: { handleEvent: vi.fn(async () => false) },
    setResyncHandler: vi.fn(),
    setHostStatusHandler: vi.fn(),
    ensureNotificationPermission: vi.fn<MobileRemoteConnection['ensureNotificationPermission']>(async () => 'denied'),
    hostLabel: 'host-513',
    hostId: 'host-513',
  };
}

const SAMPLE_PROJECT: ProjectSummary = {
  id: 'proj-513',
  dirPath: 'C:/workspace/ai-stro',
  name: 'AI-Stro Beta',
  initials: 'AB',
  kitVersion: 'v1',
  orgPreset: 'B',
  plans: { claude: 'max', codex: 'plus', gemini: 'pro' },
  hasHub: true,
  hasGit: true,
  lastOpenedAt: '2026-12-21T00:00:00.000Z',
  roles: [
    { rank: 'Head', dept: 'Head 지휘실', cli: 'agy', model: 'gemini-4-neon', effort: 'medium' },
    { rank: 'Body', dept: 'UI·프론트엔드팀', cli: 'claude', model: 'sonnet-4', effort: 'medium' },
  ],
};

describe('TASK-513 REQ-1/REQ-3 — 5탭 실배선 · 부서 직접 개입 · 신뢰 등급 연동', () => {
  it('mapProjectRolesToDesks가 활성 프로젝트 역할을 MobileOfficeDesk[]로 변환한다', () => {
    const desks = mapProjectRolesToDesks(
      SAMPLE_PROJECT,
      { 'proj-513:body-1': 'running' },
      { 'proj-513:body-1': 'TASK-513' },
    );
    expect(desks).toHaveLength(2);
    expect(desks[0]).toMatchObject({
      id: 'proj-513:head',
      name: 'Head 지휘실',
      role: 'Head',
      cli: 'agy',
      status: 'idle',
    });
    expect(desks[1]).toMatchObject({
      id: 'proj-513:body-1',
      name: 'UI·프론트엔드팀',
      role: 'Body',
      cli: 'claude',
      status: 'running',
      taskId: 'TASK-513',
    });
  });

  it('applyChatEventsToDeptMessages와 applyChatEventsToSessionStatus가 부서별 메시지·상태를 누적한다', () => {
    const step1 = applyChatEventsToDeptMessages({}, 'proj-513:body-1', [
      { type: 'message.delta', delta: '빌드 진행 ' },
      { type: 'message.delta', delta: '완료했습니다.' },
    ]);
    expect(step1['proj-513:body-1']).toHaveLength(1);
    expect(step1['proj-513:body-1']?.[0]?.text).toBe('빌드 진행 완료했습니다.');

    const status = applyChatEventsToSessionStatus({}, {}, 'proj-513:body-1', [
      { type: 'turn.started', taskId: 'TASK-513' },
    ]);
    expect(status.statusById['proj-513:body-1']).toBe('running');
    expect(status.taskById['proj-513:body-1']).toBe('TASK-513');
  });

  it('연결된 MobileAppRoot는 5탭 셸 · 프로젝트명 · 부서 카드 · Head 채팅 입력을 렌더한다', () => {
    const conn = makeStubConnection('connected', 'lan', 'standard');
    const html = renderToStaticMarkup(
      createElement(MobileAppRoot, {
        initialConnection: conn,
        initialProjects: [SAMPLE_PROJECT],
        initialTab: 'office',
      }),
    );
    expect(html).toContain('AI-Stro Beta');
    expect(html).toContain('지휘');
    expect(html).toContain('현황');
    expect(html).toContain('승인');
    expect(html).toContain('프리뷰');
    expect(html).toContain('설정');
    expect(html).toContain('UI·프론트엔드팀');
    expect(html).not.toMatch(/\sstyle="/i);
  });

  it('승인 탭과 지휘 탭이 기기 신뢰 등급(trusted OTP 면제 / standard OTP / readonly 잠금)을 반영한다', () => {
    const criticalApprovals = [
      {
        sessionId: 'proj-513:body-1',
        approvalId: 'appr-crit',
        title: '프로덕션 배포',
        detail: '원격 릴리스 실행',
        kind: 'critical',
        createdAt: '2026-12-21T06:30:00.000Z',
        requiresTotp: true,
      },
    ];

    const trustedHtml = renderToStaticMarkup(
      createElement(MobileAppRoot, {
        initialConnection: makeStubConnection('connected', 'lan', 'trusted'),
        initialProjects: [SAMPLE_PROJECT],
        initialApprovals: criticalApprovals,
        initialTab: 'approvals',
      }),
    );
    expect(trustedHtml).toContain('⚡ 신뢰 기기 · OTP 면제');

    const standardHtml = renderToStaticMarkup(
      createElement(MobileAppRoot, {
        initialConnection: makeStubConnection('connected', 'lan', 'standard'),
        initialProjects: [SAMPLE_PROJECT],
        initialApprovals: criticalApprovals,
        initialTab: 'approvals',
      }),
    );
    expect(standardHtml).toContain('Google OTP 필수');

    const readonlyChatHtml = renderToStaticMarkup(
      createElement(MobileAppRoot, {
        initialConnection: makeStubConnection('connected', 'lan', 'readonly'),
        initialProjects: [SAMPLE_PROJECT],
        initialTab: 'chat',
      }),
    );
    expect(readonlyChatHtml).toContain('관제 전용 기기입니다');
  });

  it('설정 탭이 연결 경로(LAN/Cloudflare) · 신뢰 등급 · 테마 · 푸시 토글 · 재연결/호스트 전환을 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(MobileAppRoot, {
        initialConnection: makeStubConnection('connected', 'quick-tunnel', 'trusted'),
        initialProjects: [SAMPLE_PROJECT],
        initialTab: 'settings',
      }),
    );
    expect(html).toContain('Cloudflare Quick');
    expect(html).toContain('⚡ 신뢰 기기 · OTP 면제');
    expect(html).toContain('Nocturne 다크');
    expect(html).toContain('Paper 라이트');
    expect(html).toContain('승인 요청 알림');
    expect(html).toContain('다시 연결');
    expect(html).toContain('연결 해제 / 호스트 전환');
  });
});
