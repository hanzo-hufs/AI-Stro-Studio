/**
 * C-02 3.26.0 187채널 계약 정합(해시·버전·IPC 수).
 * `app/contracts/ipc-channels.ts`는 계약 정본이다.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC, IPC_CONTRACT_VERSION } from '../../../contracts/ipc-channels';
import { ALL_CHANNELS, EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../../src/main/ipc/channels';

const CONTRACT = path.resolve(__dirname, '../../../contracts/ipc-channels.ts');
const EXPECTED_SHA256 = 'e0ddca30269505467ceb7f7a1ea68d1c993013f7169ac4c1350a83a8663a76b2';

describe('C-02 3.26.0', () => {
  it('버전·SHA-256·채널 수(invoke 143 · send 7 · event 37 = 187)가 계약과 일치한다', () => {
    expect(IPC_CONTRACT_VERSION).toBe('3.26.0');
    const digest = createHash('sha256').update(readFileSync(CONTRACT)).digest('hex');
    expect(digest).toBe(EXPECTED_SHA256);
    expect(INVOKE_CHANNELS).toHaveLength(143);
    expect(SEND_CHANNELS).toHaveLength(7);
    expect(EVENT_CHANNELS).toHaveLength(37);
    expect(ALL_CHANNELS).toHaveLength(187);
    expect(IPC.setupCancelInstall).toBe('setup:cancel-install');
    expect(IPC.pushHeadNotify).toBe('push:head-notify');
    expect(IPC.chatApprovalExpired).toBe('chat:approval-expired');
    expect(INVOKE_CHANNELS).toContain('setup:cancel-install');
    expect(EVENT_CHANNELS).toEqual(expect.arrayContaining(['push:head-notify', 'chat:approval-expired']));
    expect(IPC.remoteHostUsbPair).toBe('remote-host:usb-pair');
    expect(INVOKE_CHANNELS).toContain('remote-host:usb-pair');
    expect([...ALL_CHANNELS].sort()).toEqual([...Object.values(IPC)].sort());
    expect(IPC.localAiProbe).toBe('local-ai:probe');
    expect(INVOKE_CHANNELS).toContain('local-ai:probe');
    expect(IPC.remoteHostDeviceTrustSet).toBe('remote-host:device-trust-set');
    expect(IPC.androidBuilderStatus).toBe('android-builder:status');
    expect(IPC.androidBuilderInstallToolchain).toBe('android-builder:install-toolchain');
    expect(IPC.androidBuilderRemoveToolchain).toBe('android-builder:remove-toolchain');
    expect(IPC.androidBuilderBuildApk).toBe('android-builder:build-apk');
    expect(IPC.androidBuilderProgress).toBe('android-builder:progress');
    expect(INVOKE_CHANNELS).toEqual(expect.arrayContaining([
      'remote-host:device-trust-set', 'android-builder:status', 'android-builder:install-toolchain',
      'android-builder:remove-toolchain', 'android-builder:build-apk',
    ]));
    expect(EVENT_CHANNELS).toContain('android-builder:progress');
  });

  it('Wave 2 신규 9채널 키가 계약 IPC 상수와 같다', () => {
    expect(IPC.appUpdateState).toBe('app:update-state');
    expect(IPC.appUpdateCheck).toBe('app:update-check');
    expect(IPC.appUpdateDownload).toBe('app:update-download');
    expect(IPC.appUpdateInstall).toBe('app:update-install');
    expect(IPC.appUpdateChanged).toBe('app:update-changed');
    expect(IPC.setupSessionRecommend).toBe('setup-session:recommend');
    expect(IPC.setupSessionState).toBe('setup-session:state');
    expect(IPC.setupSessionAction).toBe('setup-session:action');
    expect(IPC.setupSessionChanged).toBe('setup-session:changed');
    expect(INVOKE_CHANNELS).toEqual(expect.arrayContaining([
      'app:update-state', 'app:update-check', 'app:update-download', 'app:update-install',
      'setup-session:recommend', 'setup-session:state', 'setup-session:action',
    ]));
    expect(EVENT_CHANNELS).toEqual(expect.arrayContaining(['app:update-changed', 'setup-session:changed']));
  });
});
