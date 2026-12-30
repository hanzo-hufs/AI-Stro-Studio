/**
 * TASK-614: 모바일·태블릿 집 PC 오프라인/온라인 상태 명확 표시 및 빠른 감지 회귀 TDD.
 * 1. resolveRemotePcStatus 5종(online / connecting / reconnecting / pc-offline / device-offline).
 * 2. MobileShell SSR: connected · reconnecting · disconnected 배너·알약·다시 연결 버튼 검증.
 * 3. TabletShell SSR: connected: true · false 폴백 · connectionState reconnecting/disconnected 검증.
 * 4. remote-bridge.ts 하트비트 단축 + tablet-entry.tsx 실배선 + DEC-33 정적 가드.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MobileShell } from '../../src/renderer/components/mobile/MobileShell';
import { resolveRemotePcStatus } from '../../src/renderer/components/remote/RemoteStatusBanner';
import type { RemoteConnectionState } from '../../src/renderer/remote/remote-bridge';
import { TabletShell, type TabletShellProps } from '../../src/renderer/tablet/TabletShell';

const CONNECTED_STATE: RemoteConnectionState = {
  status: 'connected',
  endpoint: { url: 'https://192.168.0.24:48712', mode: 'lan', latencyMs: 5 },
  lastSeq: 20,
  reconnectAttempt: 0,
  lastError: null,
};

const CONNECTING_STATE: RemoteConnectionState = {
  status: 'connecting',
  endpoint: null,
  lastSeq: 0,
  reconnectAttempt: 0,
  lastError: null,
};

const RECONNECTING_STATE: RemoteConnectionState = {
  status: 'reconnecting',
  endpoint: null,
  lastSeq: 20,
  reconnectAttempt: 2,
  lastError: 'WebSocket 연결이 종료되었습니다.',
};

const DISCONNECTED_STATE: RemoteConnectionState = {
  status: 'disconnected',
  endpoint: null,
  lastSeq: 20,
  reconnectAttempt: 0,
  lastError: null,
};

describe('TASK-614 REQ-1 — resolveRemotePcStatus 5종 판별 및 하트비트 단축', () => {
  it('online · connecting · reconnecting(0회/N회) · pc-offline · device-offline 5종을 정확히 판별한다', () => {
    expect(resolveRemotePcStatus(CONNECTED_STATE, true)).toEqual({
      kind: 'online',
      tone: 'online',
      badgeLabel: 'PC 온라인',
      bannerText: null,
      showBanner: false,
    });
    // connected 상태는 deviceOnline 값보다 우선한다.
    expect(resolveRemotePcStatus(CONNECTED_STATE, false).kind).toBe('online');

    expect(resolveRemotePcStatus(CONNECTING_STATE, true)).toEqual({
      kind: 'connecting',
      tone: 'warn',
      badgeLabel: 'PC 연결 중…',
      bannerText: null,
      showBanner: false,
    });

    expect(resolveRemotePcStatus(RECONNECTING_STATE, true)).toEqual({
      kind: 'reconnecting',
      tone: 'warn',
      badgeLabel: 'PC 오프라인 · 재연결 중 (2회)',
      bannerText: '집 PC가 오프라인이거나 응답이 없습니다. 자동 재연결 중입니다… (2회)',
      showBanner: true,
    });

    expect(resolveRemotePcStatus({ ...RECONNECTING_STATE, reconnectAttempt: 0 }, true)).toEqual({
      kind: 'reconnecting',
      tone: 'warn',
      badgeLabel: 'PC 오프라인 · 재연결 중…',
      bannerText: '집 PC가 오프라인이거나 응답이 없습니다. 자동 재연결 중입니다…',
      showBanner: true,
    });

    expect(resolveRemotePcStatus(DISCONNECTED_STATE, true)).toEqual({
      kind: 'pc-offline',
      tone: 'offline',
      badgeLabel: 'PC 오프라인',
      bannerText: '집 PC가 오프라인입니다. PC에서 AI-Stro가 실행 중인지 확인한 뒤 다시 연결해 주세요.',
      showBanner: true,
    });

    expect(resolveRemotePcStatus(DISCONNECTED_STATE, false)).toEqual({
      kind: 'device-offline',
      tone: 'offline',
      badgeLabel: '기기 오프라인',
      bannerText: '이 기기의 인터넷 연결이 끊겼습니다. 네트워크를 확인해 주세요.',
      showBanner: true,
    });
    expect(resolveRemotePcStatus(RECONNECTING_STATE, false).kind).toBe('device-offline');
  });

  it('remote-bridge.ts의 기본 하트비트 주기가 20초, pong 타임아웃이 10초로 Android WebView 안정화 기준에 맞춰졌다', () => {
    const bridgeSrc = readFileSync(
      resolve(__dirname, '../../src/renderer/remote/remote-bridge.ts'),
      'utf8',
    );
    expect(bridgeSrc).toContain('const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;');
    expect(bridgeSrc).toContain('const DEFAULT_PONG_TIMEOUT_MS = 10_000;');
  });
});

describe('TASK-614 REQ-2 — MobileShell SSR PC 오프라인 배너 및 상태 알약', () => {
  const renderMobile = (connectionState: RemoteConnectionState, onReconnect?: () => void) =>
    renderToStaticMarkup(
      createElement(MobileShell, {
        connectionState,
        hostLabel: 'Main-PC',
        onEstop: () => undefined,
        onSwitchToLocal: () => undefined,
        onReconnect,
        chatSlot: createElement('div', null, 'CHAT'),
        officeTreeSlot: createElement('div', null, 'OFFICE'),
        approvalsSlot: createElement('div', null, 'APPROVALS'),
        previewSlot: createElement('div', null, 'PREVIEW'),
      }),
    );

  it('connected 시 오프라인 배너를 렌더하지 않고 기존 LAN 직결 라벨을 유지한다', () => {
    const html = renderMobile(CONNECTED_STATE, vi.fn());
    expect(html).toContain('LAN 직결 (5ms)');
    expect(html).not.toContain('mobile-pc-offline-banner');
  });

  it('reconnecting 시 PC 오프라인 알약과 warn 톤 배너·다시 연결 버튼을 렌더한다', () => {
    const html = renderMobile(RECONNECTING_STATE, vi.fn());
    expect(html).toContain('PC 오프라인 · 재연결 중 (2회)');
    expect(html).toContain('mobile-pc-offline-banner');
    expect(html).toContain('data-tone="warn"');
    expect(html).toContain('자동 재연결 중입니다… (2회)');
    expect(html).toContain('mobile-pc-offline-btn');
    expect(html).toContain('다시 연결');
  });

  it('disconnected 시 PC 오프라인 알약과 offline 톤 배너를 렌더하고 onReconnect 유무에 따라 버튼을 분기한다', () => {
    const withBtn = renderMobile(DISCONNECTED_STATE, vi.fn());
    expect(withBtn).toContain('PC 오프라인');
    expect(withBtn).toContain('mobile-pc-offline-banner');
    expect(withBtn).toContain('data-tone="offline"');
    expect(withBtn).toContain('다시 연결');

    const withoutBtn = renderMobile(DISCONNECTED_STATE);
    expect(withoutBtn).toContain('mobile-pc-offline-banner');
    expect(withoutBtn).not.toContain('mobile-pc-offline-btn');
  });
});

describe('TASK-614 REQ-2 — TabletShell SSR PC 오프라인 배너 및 상태 속성', () => {
  const baseProps: TabletShellProps = {
    theme: 'nocturne',
    trust: 'standard',
    connected: true,
    connectionLabel: '집 PC 온라인',
    onTheme: vi.fn(),
    onProject: vi.fn(),
    onChat: async () => undefined,
    onInterrupt: async () => undefined,
    onApproval: vi.fn(),
    onEstop: vi.fn(),
    onPreview: vi.fn(),
    onEmulator: vi.fn(),
    onDisconnect: vi.fn(),
    onReconnect: vi.fn(),
  };
  const renderTablet = (patch: Partial<TabletShellProps> = {}) =>
    renderToStaticMarkup(createElement(TabletShell, { ...baseProps, ...patch }));

  it('connected: true 시 배너가 없고 data-state="online"을 부여한다', () => {
    const html = renderTablet({ connected: true, connectionState: CONNECTED_STATE });
    expect(html).toContain('data-state="online"');
    expect(html).not.toContain('tablet-pc-offline-banner');
  });

  it('connected: false 폴백(connectionState 미전달) 시 offline 배너와 다시 연결 버튼을 렌더한다', () => {
    const html = renderTablet({ connected: false, connectionLabel: '집 PC 오프라인' });
    expect(html).toContain('data-state="pc-offline"');
    expect(html).toContain('tablet-pc-offline-banner');
    expect(html).toContain('data-tone="offline"');
    expect(html).toContain('집 PC가 오프라인입니다');
    expect(html).toContain('tablet-pc-offline-btn');
    expect(html).toContain('다시 연결');
  });

  it('connectionState가 reconnecting 또는 disconnected일 때 상태별 배너와 다시 연결 버튼을 렌더한다', () => {
    const reconnectingHtml = renderTablet({
      connected: false,
      connectionState: RECONNECTING_STATE,
      connectionLabel: '집 PC 오프라인 · 재연결 중 (2회)',
    });
    expect(reconnectingHtml).toContain('data-state="reconnecting"');
    expect(reconnectingHtml).toContain('tablet-pc-offline-banner');
    expect(reconnectingHtml).toContain('data-tone="warn"');
    expect(reconnectingHtml).toContain('자동 재연결 중입니다… (2회)');
    expect(reconnectingHtml).toContain('다시 연결');

    const disconnectedHtml = renderTablet({
      connected: false,
      connectionState: DISCONNECTED_STATE,
      connectionLabel: '집 PC 오프라인',
    });
    expect(disconnectedHtml).toContain('data-state="pc-offline"');
    expect(disconnectedHtml).toContain('tablet-pc-offline-banner');
    expect(disconnectedHtml).toContain('data-tone="offline"');
    expect(disconnectedHtml).toContain('다시 연결');
  });

  it('tablet-entry.tsx가 connectionState와 온라인/오프라인 라벨을 전달한다', () => {
    const entrySrc = readFileSync(
      resolve(__dirname, '../../src/renderer/tablet/tablet-entry.tsx'),
      'utf8',
    );
    expect(entrySrc).toContain('connectionState={state}');
    expect(entrySrc).toContain("'집 PC 온라인'");
    expect(entrySrc).toContain("'집 PC 오프라인'");
    expect(entrySrc).toContain('집 PC 오프라인 · 재연결 중');
  });

  it('태블릿 이전 대화 더 보기 버튼은 채팅 스크롤 영역(.tablet-chat-log) 내부 최상단에 렌더되고, 설정 하단에도 다시 연결 버튼이 있다', () => {
    const chatHtml = renderTablet({
      initialView: 'chat',
      desks: [{
        id: 'p:head',
        name: '지휘실',
        department: '지휘실',
        role: 'Head',
        status: 'idle',
      }],
      hasMoreMessages: { 'p:head': true },
      messages: { 'p:head': [{ id: 'm1', role: 'assistant', text: '최신 응답' }] },
    });
    const logStart = chatHtml.indexOf('class="tablet-chat-log"');
    const loadMoreIdx = chatHtml.indexOf('class="tablet-load-more"');
    expect(logStart).toBeGreaterThan(-1);
    expect(loadMoreIdx).toBeGreaterThan(logStart);

    const settingsHtml = renderTablet({ initialView: 'settings', onReconnect: vi.fn() });
    const logoutCard = settingsHtml.slice(settingsHtml.indexOf('aria-label="계정 및 연결 해제"'));
    expect(logoutCard).toContain('>다시 연결<');
    expect(logoutCard).toContain('로그아웃 · 다른 PC 연결');
  });
});

describe('TASK-614 REQ-3 — DEC-33 정적 가드', () => {
  it('수정 TSX 4종에 인라인 style= 이 0건이고 CSS 2종에 하드코딩 HEX가 0건이다', () => {
    const tsxFiles = [
      '../../src/renderer/components/remote/RemoteStatusBanner.tsx',
      '../../src/renderer/components/mobile/MobileShell.tsx',
      '../../src/renderer/tablet/TabletShell.tsx',
      '../../src/renderer/tablet/tablet-entry.tsx',
    ];
    for (const rel of tsxFiles) {
      const src = readFileSync(resolve(__dirname, rel), 'utf8');
      expect(src).not.toMatch(/\bstyle=\{/);
      expect(src).not.toMatch(/\bstyle="/);
    }

    const mobileCss = readFileSync(
      resolve(__dirname, '../../src/renderer/styles/v20-remote-mobile.css'),
      'utf8',
    );
    const tabletCss = readFileSync(
      resolve(__dirname, '../../src/renderer/styles/v21-tablet.css'),
      'utf8',
    );
    expect(mobileCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(tabletCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(mobileCss).toContain('.mobile-pc-offline-banner');
    expect(tabletCss).toContain('.tablet-pc-offline-banner');
    expect(mobileCss).toContain('prefers-reduced-motion');
    expect(tabletCss).toContain('prefers-reduced-motion');
  });
});
