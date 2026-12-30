import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../contracts/ipc-channels';
import { ALL_CHANNELS, EVENT_CHANNELS, INVOKE_CHANNELS, SEND_CHANNELS } from '../../../src/main/ipc/channels';

// sandbox preload는 'electron'만 require할 수 있다 → 가짜 electron으로 노출 객체를 붙잡는다.
const exposed: Record<string, unknown> = {};
const ipcRenderer = {
  invoke: vi.fn(async (..._args: unknown[]) => 'ok'),
  send: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
};
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, value: unknown) => { exposed[key] = value; } },
  ipcRenderer,
}));

describe('C-02 v2.5.0+ 채널 허용 목록', () => {
  it('invoke 143 · send 7 · 이벤트 37 = 187이고 계약 IPC 값과 정확히 같다', () => {
    expect(INVOKE_CHANNELS).toHaveLength(143);
    expect(SEND_CHANNELS).toHaveLength(7);
    expect(EVENT_CHANNELS).toHaveLength(37);
    expect(new Set(ALL_CHANNELS).size).toBe(187);
    expect([...ALL_CHANNELS].sort()).toEqual([...Object.values(IPC)].sort());
  });
});

type Bridge = {
  versions: Record<string, string>;
  platform: string;
  ipc: {
    invoke(channel: string, request: unknown): Promise<unknown>;
    send(channel: string, payload: unknown): void;
    on(channel: string, listener: (payload: unknown) => void): () => void;
  };
};

describe('preload window.aiStro.ipc 중계', () => {
  let bridge: Bridge;
  beforeEach(async () => {
    vi.resetModules();
    for (const fn of Object.values(ipcRenderer)) fn.mockClear();
    await import('../../../src/main/preload');
    bridge = exposed['aiStro'] as Bridge;
  });

  it('versions · platform · ipc를 노출하고 preload 내장 목록은 메인 허용 목록과 같다', async () => {
    expect(bridge.platform).toBe(process.platform);
    expect(typeof bridge.versions['node']).toBe('string');
    const preload = await import('../../../src/main/preload');
    expect([...preload.PRELOAD_INVOKE_CHANNELS].sort()).toEqual([...INVOKE_CHANNELS].sort());
    expect([...preload.PRELOAD_SEND_CHANNELS].sort()).toEqual([...SEND_CHANNELS].sort());
    expect([...preload.PRELOAD_EVENT_CHANNELS].sort()).toEqual([...EVENT_CHANNELS].sort());
  });

  it('허용 목록 밖 채널은 즉시 throw하고 ipcRenderer를 부르지 않는다', () => {
    expect(() => bridge.ipc.invoke('shell:exec', {})).toThrow();
    expect(() => bridge.ipc.invoke('session:input', {})).toThrow(); // send 채널을 invoke로 부를 수 없다
    expect(() => bridge.ipc.invoke(IPC.projectRoleProposals, {})).toThrow();
    expect(() => bridge.ipc.send('session:create', {})).toThrow();
    expect(() => bridge.ipc.send(IPC.projectRoleProposalDecide, {})).toThrow();
    expect(() => bridge.ipc.on('setup:install-cli', () => undefined)).toThrow();
    expect(() => bridge.ipc.on(IPC.projectRolesUpdate, () => undefined)).toThrow();
    expect(() => bridge.ipc.on('readable:event', () => undefined)).toThrow();
    expect(() => bridge.ipc.on('session:output', 'not a function' as never)).toThrow();
    expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    expect(ipcRenderer.send).not.toHaveBeenCalled();
    expect(ipcRenderer.on).not.toHaveBeenCalled();
  });

  it('역할 갱신과 제안 결정은 invoke로, 제안 목록은 이벤트로 중계한다', async () => {
    const projectId = 'project-1';
    const update = { projectId, roles: [{ dept: '개발', rank: 'Head', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high' }] };
    const decision = { projectId, proposalId: 'proposal-1', decision: 'reject' };
    await bridge.ipc.invoke(IPC.projectRolesUpdate, update);
    await bridge.ipc.invoke(IPC.projectRoleProposalDecide, decision);
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(1, IPC.projectRolesUpdate, update);
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(2, IPC.projectRoleProposalDecide, decision);

    bridge.ipc.on(IPC.projectRoleProposals, () => undefined);
    expect(ipcRenderer.on).toHaveBeenCalledWith(IPC.projectRoleProposals, expect.any(Function));
  });

  it('활동과 백그라운드 상태의 조회 및 푸시를 중계한다', async () => {
    const summary = { projectId: null, days: 182 };
    await bridge.ipc.invoke(IPC.activitySummary, summary);
    await bridge.ipc.invoke(IPC.projectBgStatus, {});
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(1, IPC.activitySummary, summary);
    expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(2, IPC.projectBgStatus, {});

    bridge.ipc.on(IPC.activityRecorded, () => undefined);
    bridge.ipc.on(IPC.projectBgStatusChanged, () => undefined);
    expect(ipcRenderer.on).toHaveBeenNthCalledWith(1, IPC.activityRecorded, expect.any(Function));
    expect(ipcRenderer.on).toHaveBeenNthCalledWith(2, IPC.projectBgStatusChanged, expect.any(Function));
  });

  it('허용 채널은 그대로 중계하고, on은 이벤트 객체 없이 payload만 넘기며 해제 함수를 돌려준다', async () => {
    await expect(bridge.ipc.invoke('quota:probe', { forceRefresh: true })).resolves.toBe('ok');
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('quota:probe', { forceRefresh: true });
    const approval = { sessionId: 's', approvalId: 'a', decision: 'allow-once' };
    bridge.ipc.send('chat:approval-decide', approval);
    expect(ipcRenderer.send).toHaveBeenCalledWith('chat:approval-decide', approval);

    const listener = vi.fn();
    const off = bridge.ipc.on('chat:event', listener);
    const [channel, wrapped] = ipcRenderer.on.mock.calls[0] as unknown as [string, (event: unknown, payload: unknown) => void];
    expect(channel).toBe('chat:event');
    const batch = { sessionId: 's', events: [] };
    wrapped({ sender: 'secret-ipc-renderer' }, batch);
    expect(listener).toHaveBeenCalledWith(batch);
    expect(listener.mock.calls[0]).toHaveLength(1);
    off();
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith('chat:event', wrapped);
  });
});
