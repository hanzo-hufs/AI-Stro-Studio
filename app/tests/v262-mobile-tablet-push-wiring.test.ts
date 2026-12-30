/**
 * TASK-721: PUSH-NOTIFY 마커 숨김, 모바일·태블릿 push:head-notify 배선,
 * 6카테고리 필터, 백그라운드 유지 자동 복원, 태블릿 설정 스위치.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INVALID_USER_CHOICE_FALLBACK, stripInternalBackendMarkers } from '../src/renderer/logic/backend-markers';
import { createMobileRemoteConnection, restoreBackgroundKeepAliveIfEnabled } from '../src/renderer/mobile/mobile-entry';
import { defaultPushCategoryPreferences } from '../src/renderer/mobile/push-notifications';
import { KEEP_ALIVE_STORAGE_KEY } from '../src/renderer/remote/background-keepalive';
import type { RemotePairedCredentials } from '../src/renderer/remote/remote-session';
import { TabletShell, type TabletShellProps } from '../src/renderer/tablet/TabletShell';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const credentials: RemotePairedCredentials = {
  hostId: 'host-721',
  deviceId: 'device-721',
  deviceSecret: 'a'.repeat(64),
  accessToken: 'access-token',
  refreshToken: 'refresh-token',
  baseUrl: 'http://192.168.0.10:48712',
  lanUrl: 'http://192.168.0.10:48712',
};

const shellProps: TabletShellProps = {
  theme: 'nocturne',
  trust: 'standard',
  connected: true,
  connectionLabel: '집 PC 연결됨',
  desks: [],
  onTheme: () => undefined,
  onProject: () => undefined,
  onChat: async () => undefined,
  onInterrupt: async () => undefined,
  onApproval: () => undefined,
  onEstop: () => undefined,
  onPreview: () => undefined,
  onEmulator: () => undefined,
  onDisconnect: () => undefined,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PUSH-NOTIFY 마커 숨김', () => {
  it('한 줄과 여러 줄 마커를 지우고 코드펜스 안 예시는 남긴다', () => {
    const single = stripInternalBackendMarkers(
      '본문입니다.\n<!-- PUSH-NOTIFY: {"category":"headDirect","title":"안내","body":"확인"} -->\n끝입니다.',
    );
    expect(single).toBe('본문입니다.\n끝입니다.');
    expect(single).not.toContain('PUSH-NOTIFY');

    const multi = stripInternalBackendMarkers([
      '앞 문장입니다.',
      '<!-- PUSH-NOTIFY: {',
      '  "category": "milestone",',
      '  "title": "목표 도달",',
      '  "body": "단계가 끝났습니다"',
      '} -->',
      '뒤 문장입니다.',
    ].join('\n'));
    expect(multi).not.toContain('PUSH-NOTIFY');
    expect(multi).not.toContain('milestone');
    expect(multi).toContain('앞 문장입니다.');
    expect(multi).toContain('뒤 문장입니다.');

    const arrow = stripInternalBackendMarkers('안내 <!-- PUSH-NOTIFY: {"category":"error","title":"오류","body":"멈춤"} → 계속');
    expect(arrow).toBe('안내  계속');
    expect(arrow).not.toContain('PUSH-NOTIFY');

    const fenced = stripInternalBackendMarkers([
      '```md',
      '<!-- PUSH-NOTIFY: {"category":"error","title":"예시","body":"펜스"} -->',
      '```',
      '<!-- PUSH-NOTIFY: {"category":"error","title":"숨김","body":"실제"} -->',
    ].join('\n'));
    expect(fenced).toContain('<!-- PUSH-NOTIFY: {"category":"error","title":"예시","body":"펜스"} -->');
    expect(fenced).not.toContain('실제');
  });

  it('USER-CHOICE·UI-ACTION·PREVIEW 처리를 유지한다', () => {
    const validChoice = '<!-- USER-CHOICE: {"title":"배포","options":[{"id":"a","label":"1안","value":"1안"}]} -->';
    expect(stripInternalBackendMarkers(`질문입니다.\n${validChoice}\n남습니다.`)).toBe('질문입니다.\n남습니다.');

    const broken = stripInternalBackendMarkers('설명입니다.\n<!-- USER-CHOICE: {"title":"broken", -->\n후속입니다.');
    expect(broken).toContain(INVALID_USER_CHOICE_FALLBACK);
    expect(broken).not.toContain('USER-CHOICE');
    expect(broken).toContain('설명입니다.');
    expect(broken).toContain('후속입니다.');

    const others = stripInternalBackendMarkers('<!-- UI-ACTION: {"type":"open"} -->\n<!-- PREVIEW: C:\\\\a.png -->\n보이는 문장입니다.');
    expect(others).toBe('보이는 문장입니다.');
    expect(others).not.toContain('UI-ACTION');
    expect(others).not.toContain('PREVIEW');
  });
});

describe('모바일·태블릿 푸시 배선', () => {
  it('진입점이 head 알림 구독, 6카테고리 ref, 백그라운드 유지 복원을 연결한다', () => {
    const mobile = read('src/renderer/mobile/mobile-entry.tsx');
    const tablet = read('src/renderer/tablet/tablet-entry.tsx');
    expect(mobile).toContain("channel: 'push:head-notify'");
    expect(tablet).toContain("ipc.on('push:head-notify', (payload) => notify('push:head-notify', payload))");
    for (const src of [mobile, tablet]) {
      expect(src).toContain('getPushPreferences: () => categoryPrefsRef.current');
      expect(src).toContain('restoreBackgroundKeepAliveIfEnabled()');
      expect(src).toContain("startKeepAlive(KEEP_ALIVE_RESTORE_TITLE)");
      expect(src).toContain('writePushCategoryPreferences(next)');
      expect(src).toContain('writeKeepAliveEnabled(');
    }
    expect(mobile).toContain('categoryPreferences={categoryPreferences}');
    expect(mobile).toContain('onCategoryPreferencesChange={handleCategoryPreferencesChange}');
    expect(mobile).toContain('keepAliveEnabled={keepAliveEnabled}');
    expect(mobile).toContain('onKeepAliveChange={handleKeepAliveChange}');
    expect(mobile).toContain('getPreferences: deps.getPushPreferences');
    expect(tablet).toContain('requestPushPermission');
    expect(tablet).toContain('PUSH_PERMISSION_DENIED_GUIDANCE');
    expect(KEEP_ALIVE_RESTORE_TITLE(mobile)).toBe(true);
  });

  it('createMobileRemoteConnection이 꺼진 카테고리를 막고 켠 카테고리만 알린다', async () => {
    const titles: string[] = [];
    const prefs = { ...defaultPushCategoryPreferences(), confirm: false, headDirect: true, updates: false };
    const { pushRouter } = createMobileRemoteConnection(credentials, {
      fetchImpl: async () => { throw new Error('unused'); },
      getPushPreferences: () => prefs,
      localNotifications: {
        createChannel: async () => undefined,
        schedule: async (options) => {
          titles.push(options.notifications[0]?.title ?? '');
        },
      },
    });
    expect(await pushRouter.handleEvent({ channel: 'gate:opened', seq: 1 })).toBe(false);
    expect(await pushRouter.handleEvent({
      channel: 'push:head-notify',
      seq: 2,
      payload: { category: 'headDirect', title: '헤드 알림', body: '본문입니다' },
    })).toBe(true);
    expect(await pushRouter.handleEvent({
      channel: 'push:head-notify',
      seq: 3,
      payload: { category: 'updates', title: '업데이트', body: '새 버전' },
    })).toBe(false);
    expect(titles).toEqual(['헤드 알림']);
  });

  it('저장된 백그라운드 유지가 켜져 있을 때만 연결 유지 알림으로 다시 시작한다', async () => {
    const start = vi.fn(async () => ({ running: true, supported: true }));
    vi.stubGlobal('window', {
      Capacitor: { Plugins: { BackgroundKeepAlive: { start, stop: async () => undefined } } },
    });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === KEEP_ALIVE_STORAGE_KEY ? '0' : null),
      setItem: () => undefined,
    });
    restoreBackgroundKeepAliveIfEnabled();
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();

    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === KEEP_ALIVE_STORAGE_KEY ? '1' : null),
      setItem: () => undefined,
    });
    restoreBackgroundKeepAliveIfEnabled();
    await Promise.resolve();
    expect(start).toHaveBeenCalledWith({ title: 'AI-Stro 원격 연결 유지 중' });
  });
});

describe('태블릿 6카테고리 설정', () => {
  it('6개 스위치와 백그라운드 유지 스위치를 그리고 인라인 스타일을 쓰지 않는다', () => {
    const html = renderToStaticMarkup(createElement(TabletShell, { ...shellProps, initialView: 'settings' }));
    for (const label of [
      '컨펌 · 승인 요청',
      '목표 도달 · 단계 완료',
      '작업 완료 · 보고 도착',
      '오류 · 차단 · 긴급 정지',
      'Head 직접 알림',
      '앱 업데이트 · 시스템 안내',
      'Android 백그라운드 연결 유지',
      '백그라운드 연결 유지',
      '화면이 꺼져도 목표 도달·컨펌 푸시를 바로 받습니다 · 배터리가 소폭 더 쓰일 수 있습니다',
    ]) expect(html).toContain(label);
    expect(html).not.toMatch(/\bstyle\s*=/);
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    const updates = html.slice(html.indexOf('앱 업데이트 · 시스템 안내'), html.indexOf('앱 업데이트 · 시스템 안내') + 500);
    expect(updates).toContain('aria-checked="false"');
    const confirm = html.slice(html.indexOf('컨펌 · 승인 요청'), html.indexOf('컨펌 · 승인 요청') + 400);
    expect(confirm).toContain('aria-checked="true"');
  });

  it('전달된 6카테고리와 백그라운드 유지 값을 스위치에 반영한다', () => {
    const html = renderToStaticMarkup(createElement(TabletShell, {
      ...shellProps,
      initialView: 'settings',
      categoryPreferences: { ...defaultPushCategoryPreferences(), confirm: false, updates: true },
      keepAliveEnabled: true,
    }));
    const confirm = html.slice(html.indexOf('컨펌 · 승인 요청'), html.indexOf('목표 도달 · 단계 완료'));
    const updates = html.slice(html.indexOf('앱 업데이트 · 시스템 안내'), html.indexOf('Android 백그라운드 연결 유지'));
    const keepAlive = html.slice(html.indexOf('aria-label="Android 백그라운드 연결 유지"'));
    expect(confirm).toContain('aria-checked="false"');
    expect(updates).toContain('aria-checked="true"');
    expect(keepAlive.startsWith('aria-label="Android 백그라운드 연결 유지" aria-checked="true"') || keepAlive.includes('aria-checked="true"')).toBe(true);
  });
});

function KEEP_ALIVE_RESTORE_TITLE(src: string): boolean {
  return src.includes("const KEEP_ALIVE_RESTORE_TITLE = 'AI-Stro 원격 연결 유지 중'");
}
