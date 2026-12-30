import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RemoteApprovalSettings } from '../../../contracts/ipc-channels';
import { DEFAULT_GLOBAL_SETTINGS, mergeSettings } from '../../../src/renderer/logic/settings';
import {
  DEFAULT_REMOTE_APPROVAL_SETTINGS,
  formatTotpEnrollmentKey,
  remoteApprovalBadgeVisible,
} from '../../../src/renderer/logic/remote-approval';

const enabled: RemoteApprovalSettings = { ...DEFAULT_REMOTE_APPROVAL_SETTINGS, enabled: true };

describe('원격 승인 렌더러 로직', () => {
  it('OTP 설정에 수동 키 복사·입력·초기화 경로가 있다', () => {
    expect(formatTotpEnrollmentKey('ABCDEFGHJKLM')).toBe('ABCD EFGH JKLM');
    const source = readFileSync(resolve(__dirname, '../../../src/renderer/components/views/SettingsView.tsx'), 'utf8');
    for (const text of ['Google OTP 등록', '등록 완료', '초기화', 'pending.uri', 'copyTextToClipboard(pending.key)']) {
      expect(source).toContain(text);
    }
    expect(source).toContain('<RemoteTotpSettings />');
  });

  it('설정 기본값은 꺼짐이며 부분 저장은 원격 설정을 합친다', () => {
    expect(DEFAULT_REMOTE_APPROVAL_SETTINGS).toEqual({ enabled: false, allowedUserIds: [], autoRejectMinutes: 30 });
    expect(DEFAULT_GLOBAL_SETTINGS.remoteApproval).toEqual(DEFAULT_REMOTE_APPROVAL_SETTINGS);
    expect(mergeSettings(DEFAULT_GLOBAL_SETTINGS, { remoteApproval: { enabled: true, allowedUserIds: ['123'], autoRejectMinutes: 30 } }).remoteApproval).toMatchObject({ enabled: true, allowedUserIds: ['123'] });
  });


  it('배지는 원격 가능한 종류와 설정 켜짐에서만 보인다', () => {
    const enabled = { enabled: true, allowedUserIds: [], autoRejectMinutes: 30 };
    const disabled = { ...enabled, enabled: false };
    for (const kind of ['command', 'file-change', 'tool'] as const) {
      expect(remoteApprovalBadgeVisible(enabled, kind)).toBe(true);
      expect(remoteApprovalBadgeVisible(disabled, kind)).toBe(false);
    }
    for (const kind of ['permissions', 'question', null] as const) {
      expect(remoteApprovalBadgeVisible(enabled, kind)).toBe(false);
    }
  });
});
