/**
 * TASK-417 REQ-1: C-02 3.8.0 109梨꾨꼸 怨꾩빟 ?뺥빀(?댁떆쨌踰꾩쟾쨌IPC ??.
 * `app/contracts/ipc-channels.ts`???쎄린 ?꾩슜 ?뺣낯?대떎.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC, IPC_CONTRACT_VERSION } from '../../../contracts/ipc-channels';
import { ALL_CHANNELS, EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../../src/main/ipc/channels';

const CONTRACT = path.resolve(__dirname, '../../../contracts/ipc-channels.ts');
const EXPECTED_SHA256 = '384fa18152c39e8ecb7b79d8d623d55db82c7c5f42bb1544533f22ddc38d8b67';

describe('C-02 3.10.0', () => {
  it('踰꾩쟾쨌SHA-256쨌梨꾨꼸 ??invoke 86 쨌 send 7 쨌 event 25 = 118)媛 吏?쒖꽌? 媛숇떎', () => {
    expect(IPC_CONTRACT_VERSION).toBe('3.10.0');
    const digest = createHash('sha256').update(readFileSync(CONTRACT)).digest('hex');
    expect(digest).toBe(EXPECTED_SHA256);
    expect(INVOKE_CHANNELS).toHaveLength(86);
    expect(SEND_CHANNELS).toHaveLength(7);
    expect(EVENT_CHANNELS).toHaveLength(25);
    expect(ALL_CHANNELS).toHaveLength(118);
    expect([...ALL_CHANNELS].sort()).toEqual([...Object.values(IPC)].sort());
  });

  it('Wave 2 ?좉퇋 9梨꾨꼸 ?ㅺ? 怨꾩빟 IPC ?곸닔? 媛숇떎', () => {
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
