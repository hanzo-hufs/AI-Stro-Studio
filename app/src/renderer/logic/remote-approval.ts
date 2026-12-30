import type { RemoteApprovalSettings } from '../../../contracts/ipc-channels';
import type { ApprovalKind } from '../../../contracts/protocol-engine';

export const DEFAULT_REMOTE_APPROVAL_SETTINGS: RemoteApprovalSettings = {
  enabled: false,
  allowedUserIds: [],
  autoRejectMinutes: 30,
};

/** Authenticator 앱에 옮겨 적기 쉽게 Base32 키를 네 글자씩 표시한다. */
export function formatTotpEnrollmentKey(key: string): string {
  return key.match(/.{1,4}/g)?.join(' ') ?? '';
}

export function remoteApprovalBadgeVisible(settings: RemoteApprovalSettings | undefined, approvalKind: ApprovalKind | null): boolean {
  return settings?.enabled === true && (approvalKind === 'command' || approvalKind === 'file-change' || approvalKind === 'tool');
}
