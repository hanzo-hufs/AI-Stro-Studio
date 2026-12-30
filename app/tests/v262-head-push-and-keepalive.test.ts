import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The standalone Node CLI has no TypeScript declaration.
import { applyAndroidNativePatches } from '../scripts/apply-android-native-patches.mjs';
import { MobileSettingsTab } from '../src/renderer/components/mobile/MobileSettingsTab';
import {
  KEEP_ALIVE_STORAGE_KEY,
  getKeepAliveStatus,
  isKeepAliveSupported,
  readKeepAliveEnabled,
  startKeepAlive,
  stopKeepAlive,
  writeKeepAliveEnabled,
} from '../src/renderer/remote/background-keepalive';
import type { RemoteConnectionState } from '../src/renderer/remote/remote-bridge';
import {
  PUSH_BODY_MAX,
  PUSH_CATEGORY_META,
  PUSH_CATEGORY_STORAGE_KEY,
  PUSH_TITLE_MAX,
  createMobilePushRouter,
  defaultPushCategoryPreferences,
  normalizePushCategoryPreferences,
  overlayLegacyPushPreferences,
  readPushCategoryPreferences,
  toLegacyPushPreferences,
  writePushCategoryPreferences,
} from '../src/renderer/mobile/push-notifications';

afterEach(() => vi.unstubAllGlobals());

type PushDependencies = NonNullable<Parameters<typeof createMobilePushRouter>[0]>;
type ScheduleNotification = NonNullable<PushDependencies['localNotifications']>['schedule'];

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

const connected: RemoteConnectionState = {
  status: 'connected',
  endpoint: { mode: 'lan', url: 'https://127.0.0.1:3456', latencyMs: 1 },
  lastSeq: 0,
  reconnectAttempt: 0,
  lastError: null,
};

describe('6카테고리 선택 수신', () => {
  it('기본값은 updates만 끄고 긴급·일반 채널을 나눈다', () => {
    expect(defaultPushCategoryPreferences()).toEqual({
      confirm: true,
      milestone: true,
      taskDone: true,
      error: true,
      headDirect: true,
      updates: false,
    });
    expect(PUSH_CATEGORY_META.confirm.channelId).toBe('aistro_urgent');
    expect(PUSH_CATEGORY_META.error.channelId).toBe('aistro_urgent');
    expect(PUSH_CATEGORY_META.milestone.channelId).toBe('aistro_updates');
    expect(PUSH_CATEGORY_META.updates.channelId).toBe('aistro_updates');
  });

  it('기존 3키를 무손실로 옮기고 새 키는 기본값을 유지한다', () => {
    expect(normalizePushCategoryPreferences({ approvals: false, taskDone: false, errors: true })).toEqual({
      confirm: false,
      milestone: true,
      taskDone: false,
      error: true,
      headDirect: true,
      updates: false,
    });
    const mixed = normalizePushCategoryPreferences({
      approvals: false,
      confirm: true,
      errors: true,
      error: false,
      milestone: false,
    });
    expect(mixed.confirm).toBe(true);
    expect(mixed.error).toBe(false);
    expect(mixed.milestone).toBe(false);
    expect(mixed.updates).toBe(false);
  });

  it('꺼진 카테고리는 알림을 만들지 않고 켜진 카테고리만 채널로 보낸다', async () => {
    const schedule = vi.fn<ScheduleNotification>(async () => {});
    const createChannel = vi.fn(async () => {});
    const prefs = { ...defaultPushCategoryPreferences(), confirm: false, updates: false };
    const router = createMobilePushRouter({
      localNotifications: { schedule, createChannel },
      getPreferences: () => prefs,
    });
    expect(await router.handleEvent({ channel: 'gate:opened', seq: 1 })).toBe(false);
    expect(await router.handleEvent({
      channel: 'chat:event',
      seq: 2,
      payload: { events: [{ type: 'approval.requested' }] },
    })).toBe(false);
    expect(await router.handleEvent({
      channel: 'push:head-notify',
      seq: 3,
      payload: { category: 'updates', title: '업데이트', body: '새 버전' },
    })).toBe(false);
    expect(await router.handleEvent({ channel: 'head:review-queued', seq: 4 })).toBe(true);
    expect(await router.handleEvent({ channel: 'chain:estop-state', seq: 5 })).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(2);
    const notes = schedule.mock.calls.map((call) => call[0].notifications[0]);
    expect(notes[0]?.channelId).toBe('aistro_updates');
    expect(notes[1]?.channelId).toBe('aistro_urgent');
    expect(createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'aistro_urgent', importance: 5 }));
  });

  it('push:head-notify 제목·본문을 마스킹하고 길이를 제한한다', async () => {
    const secret = 'sk-examplefixture123456789';
    const schedule = vi.fn<ScheduleNotification>(async () => {});
    const router = createMobilePushRouter({
      localNotifications: { schedule, createChannel: async () => {} },
      getPreferences: () => ({ ...defaultPushCategoryPreferences(), updates: true }),
    });
    expect(await router.handleEvent({
      channel: 'push:head-notify',
      seq: 8,
      payload: { category: 'milestone', title: `목표 ${secret}`, body: '본문' },
    })).toBe(true);
    expect(await router.handleEvent({
      channel: 'push:head-notify',
      seq: 9,
      payload: { category: 'headDirect', title: '안내', body: 'y'.repeat(PUSH_BODY_MAX + 1) },
    })).toBe(true);
    expect(await router.handleEvent({
      channel: 'push:head-notify',
      payload: { category: 'unknown', title: 'a', body: 'b' },
    })).toBe(false);
    expect(await router.handleEvent({
      channel: 'push:head-notify',
      payload: { category: 'confirm', title: '   ', body: '본문' },
    })).toBe(false);

    const first = schedule.mock.calls[0]?.[0].notifications[0];
    const second = schedule.mock.calls[1]?.[0].notifications[0];
    expect(first?.channelId).toBe('aistro_updates');
    expect(first?.title).toContain('[마스킹]');
    expect(first?.title).not.toContain('examplefixture');
    expect(first?.title.length).toBeLessThanOrEqual(PUSH_TITLE_MAX);
    expect(second?.body).toHaveLength(PUSH_BODY_MAX);
    expect(JSON.stringify(schedule.mock.calls)).not.toContain(secret);
  });

  it('저장본의 3키를 읽고 다시 6키로 쓴다', () => {
    const storage = memoryStorage();
    storage.setItem(PUSH_CATEGORY_STORAGE_KEY, JSON.stringify({
      approvals: false,
      taskDone: true,
      errors: false,
    }));
    const read = readPushCategoryPreferences(storage);
    expect(read.confirm).toBe(false);
    expect(read.error).toBe(false);
    expect(read.milestone).toBe(true);
    writePushCategoryPreferences({ ...read, updates: true }, storage);
    expect(JSON.parse(storage.getItem(PUSH_CATEGORY_STORAGE_KEY) ?? '{}')).toMatchObject({
      confirm: false,
      updates: true,
      error: false,
    });
    const broken = {
      getItem: () => { throw new Error('store'); },
      setItem: () => { throw new Error('store'); },
    };
    expect(readPushCategoryPreferences(broken)).toEqual(defaultPushCategoryPreferences());
    expect(() => writePushCategoryPreferences(defaultPushCategoryPreferences(), broken)).not.toThrow();
    expect(toLegacyPushPreferences(read)).toEqual({ approvals: false, taskDone: true, errors: false });
    expect(overlayLegacyPushPreferences(
      { ...defaultPushCategoryPreferences(), milestone: false, updates: true },
      { approvals: false, taskDone: false, errors: true },
    )).toMatchObject({ confirm: false, milestone: false, taskDone: false, error: true, updates: true });
  });
});

describe('백그라운드 연결 유지', () => {
  it('웹에서는 예외 없이 지원하지 않는 상태로 끝난다', async () => {
    expect(isKeepAliveSupported()).toBe(false);
    await expect(startKeepAlive('제목')).resolves.toEqual({ supported: false, running: false });
    await expect(stopKeepAlive()).resolves.toEqual({ supported: false, running: false });
    await expect(getKeepAliveStatus()).resolves.toEqual({ supported: false, running: false });
    const storage = memoryStorage();
    expect(readKeepAliveEnabled(storage)).toBe(false);
    writeKeepAliveEnabled(true, storage);
    expect(storage.getItem(KEEP_ALIVE_STORAGE_KEY)).toBe('1');
    expect(readKeepAliveEnabled(storage)).toBe(true);
    writeKeepAliveEnabled(false, storage);
    expect(readKeepAliveEnabled(storage)).toBe(false);
    const broken = {
      getItem: () => { throw new Error('store'); },
      setItem: () => { throw new Error('store'); },
    };
    expect(readKeepAliveEnabled(broken)).toBe(false);
    expect(() => writeKeepAliveEnabled(true, broken)).not.toThrow();
  });

  it('네이티브 플러그인을 호출하고 실패는 실행 중 아님으로 돌려준다', async () => {
    const start = vi.fn(async () => ({ running: true, supported: true }));
    const stop = vi.fn(async () => ({ running: false }));
    const getStatus = vi.fn(async () => ({ running: true, supported: true }));
    vi.stubGlobal('window', { Capacitor: { Plugins: { BackgroundKeepAlive: { start, stop, getStatus } } } });
    expect(isKeepAliveSupported()).toBe(true);
    await expect(startKeepAlive('제목', '본문')).resolves.toEqual({ supported: true, running: true });
    expect(start).toHaveBeenCalledWith({ title: '제목', body: '본문' });
    await expect(getKeepAliveStatus()).resolves.toEqual({ supported: true, running: true });
    await expect(stopKeepAlive()).resolves.toEqual({ supported: true, running: false });
    expect(stop).toHaveBeenCalledOnce();
    start.mockRejectedValueOnce(new Error('denied'));
    await expect(startKeepAlive()).resolves.toEqual({ supported: true, running: false });
  });
});

describe('설정 탭', () => {
  it('6개 카테고리와 백그라운드 유지 안내를 그린다', () => {
    const html = renderToStaticMarkup(createElement(MobileSettingsTab, {
      connectionState: connected,
      onDisconnectHost: () => undefined,
      pushPreferences: { approvals: true, taskDone: true, errors: false },
    }));
    for (const label of [
      '컨펌 · 승인 요청',
      '목표 도달 · 단계 완료',
      '작업 완료 · 보고 도착',
      '오류 · 차단 · 긴급 정지',
      'Head 직접 알림',
      '앱 업데이트 · 시스템 안내',
      'Android 백그라운드 연결 유지',
      '화면이 꺼져도 목표 도달·컨펌 푸시를 바로 받습니다 · 배터리가 소폭 더 쓰일 수 있습니다',
      '승인 요청 알림',
    ]) expect(html).toContain(label);
    expect(html).not.toMatch(/\bstyle\s*=/);
  });
});

describe('Android 포그라운드 서비스 패치', () => {
  it.each([
    ['mobile', 'studio.aistro.mobile'],
    ['tablet', 'com.aistro.tablet'],
  ])('%s 매니페스트와 서비스를 만들고 두 번째 실행은 같다', (target, packageName) => {
    const appRoot = mkdtempSync(join(tmpdir(), 'aistro-keepalive-'));
    try {
      const main = join(appRoot, target, 'android', 'app', 'src', 'main');
      const java = join(main, 'java', ...packageName.split('.'));
      mkdirSync(java, { recursive: true });
      const activity = join(java, 'MainActivity.java');
      const manifest = join(main, 'AndroidManifest.xml');
      writeFileSync(activity, `package ${packageName};
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {}
`);
      writeFileSync(manifest, `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>
</manifest>
`);
      const patch = () => applyAndroidNativePatches({ appRoot, targets: [target] });
      expect(patch()).toEqual([{ target, skipped: false }]);
      const servicePath = join(java, 'BackgroundKeepAliveService.java');
      const pluginPath = join(java, 'BackgroundKeepAlivePlugin.java');
      const readAll = () => ({
        manifest: readFileSync(manifest, 'utf8'),
        activity: readFileSync(activity, 'utf8'),
        service: readFileSync(servicePath, 'utf8'),
        plugin: readFileSync(pluginPath, 'utf8'),
        apk: readFileSync(join(java, 'ApkUpdaterPlugin.java'), 'utf8'),
      });
      const first = readAll();
      patch();
      expect(readAll()).toEqual(first);

      expect(first.manifest.match(/BackgroundKeepAliveService/g)).toHaveLength(1);
      expect(first.manifest).toContain('android:foregroundServiceType="dataSync"');
      expect(first.manifest).toContain('android:exported="false"');
      expect(first.manifest.match(/android\.permission\.FOREGROUND_SERVICE"/g)).toHaveLength(1);
      expect(first.manifest.match(/android\.permission\.FOREGROUND_SERVICE_DATA_SYNC"/g)).toHaveLength(1);
      expect(first.manifest.match(/android\.permission\.POST_NOTIFICATIONS"/g)).toHaveLength(1);
      expect(first.manifest.match(/android\.permission\.WAKE_LOCK"/g)).toHaveLength(1);
      expect(first.activity.match(/BackgroundKeepAlivePlugin\.class/g)).toHaveLength(1);
      expect(first.activity).toMatch(/registerPlugin\(BackgroundKeepAlivePlugin\.class\);\s+registerPlugin\(ApkUpdaterPlugin\.class\);/);
      expect(first.activity).toMatch(/registerPlugin\(VoiceBrainstormPlugin\.class\);\s+registerPlugin\(SecureVaultPlugin\.class\);\s+super\.onCreate\(/);
      expect(first.service).toContain(`package ${packageName};`);
      expect(first.service).toContain('aistro_keepalive');
      expect(first.service).toContain('IMPORTANCE_LOW');
      expect(first.service).toContain('AI-Stro 원격 연결 유지 중');
      expect(first.service).toContain('stopForeground(STOP_FOREGROUND_REMOVE)');
      expect(first.service).toContain('stopSelf()');
      expect(first.service).toContain('FOREGROUND_SERVICE_TYPE_DATA_SYNC');
      expect(first.plugin).toContain('@CapacitorPlugin(name = "BackgroundKeepAlive")');
      expect(first.plugin).toContain('startForegroundService');
      expect(first.apk).toContain('class ApkUpdaterPlugin');
      expect(first.apk).toContain('STATUS_FAILURE_ABORTED');
    } finally {
      rmSync(appRoot, { recursive: true, force: true });
    }
  });
});
