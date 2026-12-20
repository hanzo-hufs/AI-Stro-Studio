import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAppServices } from '../../../src/main/ipc/app-services';
import { createTotpStore } from '../../../src/main/remote-approval';

vi.mock('../../../src/main/remote-approval', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/remote-approval')>(),
  createTotpStore: vi.fn(),
}));

it('OTP 초기화 IPC는 성공했을 때 공유 세션을 즉시 폐기한다', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aistro-totp-reset-'));
  const userId = '111122223333444455';
  const reset = vi.fn(() => ({ ok: false }));
  const verify = vi.fn(() => 'accepted' as const);
  vi.mocked(createTotpStore).mockReturnValue({
    reset, verify,
    status: () => ({ enrolled: true, encryptionAvailable: true }),
    begin: () => ({ ok: false, secretBase32: null, otpAuthUri: null, error: '시험에서 호출하지 않습니다.' }),
    confirm: () => ({ ok: false, error: '시험에서 호출하지 않습니다.' }),
    dispose: () => undefined,
  });
  vi.stubEnv('AISTRO_DISCORD_BOT_TOKEN', '');
  try {
    const services = await createAppServices({
      userDataDir: dir, resourcesPath: dir, push: () => undefined,
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => undefined, openPath: async () => '', trashItem: async () => undefined,
    });
    try {
      const invoke = services.handlers.invoke;
      expect((await invoke['settings:global-update']({ patch: { remoteApproval: {
        enabled: true, allowedUserIds: [userId], autoRejectMinutes: 5, secondFactor: 'totp',
      } } })).ok).toBe(true);
      const decide = async (approvalId: string, code?: string) => {
        expect(await services.remoteApproval.open({
          sessionId: 'absent-session', approvalId, turnId: 'turn', approvalKind: 'command',
          gateRules: ['G-03'], reasons: ['network-upload'],
        })).toMatchObject({ status: 'open' });
        return services.remoteApproval.decide({ approvalId, userId, decision: 'allow-once', ...(code === undefined ? {} : { code }) });
      };
      // 채팅 수신자를 만들지 않아 전달만 실패한다. OTP 인증은 이미 완료된 상태다.
      expect(await decide('first', '123456')).toBe('failed');
      expect(await invoke['remote-approval:totp-reset']({})).toEqual({ ok: false });
      expect(await decide('before-reset')).toBe('failed');
      reset.mockReturnValue({ ok: true });
      expect(await invoke['remote-approval:totp-reset']({})).toEqual({ ok: true });
      expect(await decide('after-reset')).toBe('code-required');
      expect(verify).toHaveBeenCalledTimes(1);
    } finally {
      await services.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
