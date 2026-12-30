/**
 * TASK-453 (REQ-3 · DEC-540):
 * 1) 화면 제어 허가 팝업 조기 닫힘 방지 (`waitForComputerUseLeaseGrant` · `remote-totp` origin)
 * 3) `totp-store` 신규 등록 직후 30초 창 첫 검증 허용 + 동일 코드 2회차 재사용 차단
 * 4) `Studio.tsx` `ComputerUseGrantModal` `onDismiss` → `revokeComputerUseGrant()` 호출 & `DEC-33` 준수
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createComputerUseControlGuard,
  waitForComputerUseLeaseGrant,
} from '../../src/main/computer-use/control-guard';
import { LEASE_HELD_MESSAGE, LEASE_NOT_GRANTED_MESSAGE } from '../../src/main/computer-use/types';
import { createTotpStore } from '../../src/main/remote-approval/totp-store';
import { decodeBase32, generateTotp } from '../../src/main/remote-approval/totp';

const T0 = 1_800_000_000_000;

const leaseJson = (sessionId: string, granted: boolean) => JSON.stringify({
  sessionId,
  projectId: 'proj-1',
  cli: 'claude',
  updatedAt: '2026-12-20T10:00:00.000Z',
  granted,
});

const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

describe('waitForComputerUseLeaseGrant (REQ-1)', () => {
  it('초기 granted: false에서 대기하다가 granted: true로 바뀌면 null을 반환한다', async () => {
    let calls = 0;
    let sleeps = 0;
    const result = await waitForComputerUseLeaseGrant('/fake/lease.json', 'sess-1', {
      pollMs: 10,
      timeoutMs: 1_000,
      readLease: async () => {
        calls += 1;
        return leaseJson('sess-1', calls >= 3);
      },
      sleep: async () => { sleeps += 1; },
    });
    expect(result).toBeNull();
    expect(calls).toBe(3);
    expect(sleeps).toBe(2);
  });

  it('E-STOP이 켜지면 대기하지 않고 즉시 LEASE_NOT_GRANTED_MESSAGE를 반환한다', async () => {
    const readLease = vi.fn(async () => leaseJson('sess-1', false));
    const sleep = vi.fn(async () => undefined);
    const result = await waitForComputerUseLeaseGrant('/fake/lease.json', 'sess-1', {
      pollMs: 50,
      timeoutMs: 5_000,
      isEstopActive: () => true,
      readLease,
      sleep,
    });
    expect(result).toBe(LEASE_NOT_GRANTED_MESSAGE);
    expect(readLease).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('granted: false인 본인 리스를 본 뒤 ENOENT([지금은 거절])가 되면 즉시 중단한다', async () => {
    let calls = 0;
    let sleeps = 0;
    const result = await waitForComputerUseLeaseGrant('/fake/lease.json', 'sess-1', {
      pollMs: 10,
      timeoutMs: 120_000,
      readLease: async () => {
        calls += 1;
        if (calls === 1) return leaseJson('sess-1', false);
        throw enoent();
      },
      sleep: async () => { sleeps += 1; },
    });
    expect(result).toBe(LEASE_NOT_GRANTED_MESSAGE);
    expect(calls).toBe(2);
    expect(sleeps).toBe(1);
  });

  it('타 세션 점유 시 대기 없이 즉시 LEASE_HELD_MESSAGE를 반환한다', async () => {
    const sleep = vi.fn(async () => undefined);
    const result = await waitForComputerUseLeaseGrant('/fake/lease.json', 'sess-1', {
      pollMs: 50,
      timeoutMs: 120_000,
      readLease: async () => leaseJson('sess-other', false),
      sleep,
    });
    expect(result).toBe(LEASE_HELD_MESSAGE);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('grantOnce는 remote-totp를 허용하고 그 외 비허용 origin은 여전히 거부한다', () => {
    const guard = createComputerUseControlGuard({ isEstopActive: () => false });
    guard.tryAcquireLock({
      sessionId: 's1', projectId: 'p1', roleKey: 'Head', dept: '기획', cli: 'claude' as const, acquiredAt: 't0',
    });
    const grant = {
      sessionId: 's1', projectId: 'p1', roleKey: 'Head', dept: '기획', cli: 'claude' as const, taskId: null, grantedAt: 't1',
    };
    expect(guard.grantOnce(grant, 'remote-totp')).toEqual({ granted: true });
    expect(guard.canSkipPerToolConfirm('s1')).toBe(true);
    expect(guard.grantOnce(grant, 'ai-auto' as unknown as 'user-click')).toEqual({
      granted: false,
      reason: 'origin-not-user-click',
    });
  });
});

describe('totp-store 신규 등록 직후 30초 창 첫 검증 (REQ-2)', () => {
  it('confirm 직후 같은 30초 창에서 verify 1회는 accepted, 동일 코드 2회차 재사용은 wrong으로 차단한다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aistro-totp-fix-'));
    const filePath = join(dir, 'remote-totp.bin');
    const key = randomBytes(32);
    const store = createTotpStore({
      filePath,
      now: () => T0,
      encryption: {
        isAvailable: () => true,
        encrypt: (text: string) => {
          const nonce = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', key, nonce);
          const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
          return Buffer.concat([nonce, cipher.getAuthTag(), bytes]);
        },
        decrypt: (bytes: Buffer) => {
          const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
          cipher.setAuthTag(bytes.subarray(12, 28));
          return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
        },
      },
    });
    try {
      const begun = store.begin();
      expect(begun.ok).toBe(true);
      const secret = decodeBase32(begun.secretBase32!);
      const code = generateTotp(secret, T0);
      expect(store.confirm(code).ok).toBe(true);
      expect(store.verify(code)).toBe('accepted');
      expect(store.verify(code)).toBe('wrong');
    } finally {
      store.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Studio.tsx ComputerUseGrantModal onDismiss (REQ-1 · DEC-33)', () => {
  it('onDismiss에서 setDismissedCuReqKey와 revokeComputerUseGrant를 모두 호출하고 인라인 style/HEX가 없다', () => {
    const studioPath = resolve(__dirname, '../../src/renderer/components/shell/Studio.tsx');
    const source = readFileSync(studioPath, 'utf8');
    const modalIdx = source.indexOf('<ComputerUseGrantModal');
    expect(modalIdx).toBeGreaterThan(-1);
    const snippet = source.slice(modalIdx, modalIdx + 500);
    expect(snippet).toContain('setDismissedCuReqKey(cuReqKey)');
    expect(snippet).toContain('revokeComputerUseGrant()');
    expect(snippet).not.toMatch(/style\s*=/);
    expect(snippet).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
