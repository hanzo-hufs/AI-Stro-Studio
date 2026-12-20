import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { IpcEventMap, ProjectRoleSpec } from '../../../contracts/ipc-channels';
import { DRIVER_CAPABILITIES, type ProtocolSessionDriver } from '../../../contracts/protocol-engine';
import { ChatService } from '../../../src/main/chat';
import { ChatStore } from '../../../src/main/chat-store';
import { ChatEventBus } from '../../../src/main/protocol';
import type { SessionInfo } from '../../../src/main/pty/session-manager';

const AT = '2026-12-14T00:00:00.000Z';
const REF = '00000000-0000-4000-8000-000000000001';
const engine = 'codex-app-server';

function fakeDriver() {
  let bus: ChatEventBus;
  const close = vi.fn(async () => {
    bus.emit({ type: 'session.exited', exitCode: 0, signal: null, reason: 'user-closed' });
  });
  let listener: Parameters<ProtocolSessionDriver['onEvent']>[0];
  return {
    cli: 'codex', engine, capabilities: DRIVER_CAPABILITIES[engine], supportedVersions: '*',
    launchSpec: () => { throw new Error('실제 프로세스를 띄우지 않습니다.'); },
    async start(request) {
      bus = new ChatEventBus({ sessionId: request.sessionId });
      bus.on(listener);
      const result = { providerSessionId: REF, resumed: request.resume !== null, model: 'gpt-6.2-sol', effort: 'high' };
      bus.emit({ type: 'session.bound', ...result, cli: 'codex', engine, cliVersion: null, permissionMode: 'ask' });
      return result;
    },
    onEvent(onEvent) { listener = onEvent; return () => {}; },
    close,
    loadHistory: async () => [],
    sendTurn: async () => ({ accepted: true, turnId: 'turn' }),
    interrupt: async () => {},
    decideApproval: async () => false,
    setModel: async () => true,
    setPermissionMode: async () => true,
  } satisfies ProtocolSessionDriver;
}

it('가운데 역할 삭제 시 제거된 채팅과 PTY만 종료하고 생존 역할의 기록과 새 화면 슬롯을 유지한다', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'aistro-role-lifecycle-'));
  const store = new ChatStore(base);
  const driver = vi.fn(fakeDriver);
  const terminals = new Map<string, SessionInfo>();
  const kill = vi.fn(async (id: string) => { terminals.delete(id); });
  const surfaces: IpcEventMap['chat:surface-state'][] = [];
  const initial = ['기획', '채팅 삭제', 'PTY 삭제', '채팅 유지'].map((dept, index): ProjectRoleSpec => ({
    dept, rank: index === 0 ? 'Head' : 'Body', cli: 'codex', model: 'gpt-6.2-sol', effort: 'high',
  }));
  let roles = initial;
  let roleKeys = ['role-0', 'role-1', 'role-2', 'role-3'];
  const chat = new ChatService({
    store, createDriver: driver, homeDir: base,
    getProject: async () => ({ dirPath: base, isNew: false, roles, roleKeys }),
    terminal: {
      create(request) {
        const info: SessionInfo = { ...request, id: 'removed-pty', pid: 1, state: 'IDLE_PROMPT' };
        terminals.set(info.id, info);
        return info;
      },
      get: id => terminals.get(id),
      kill,
    },
    push: (channel, payload) => {
      if (channel === 'chat:surface-state') surfaces.push(payload as IpcEventMap['chat:surface-state']);
    },
  });
  const open = { projectId: 'project', cli: 'codex', role: 'Body', selection: null, start: true, resumeMode: 'auto' } as const;
  try {
    const removed = await chat.open({ ...open, roleKey: 'role-1' });
    await chat.createTerminal('project', { ...open, roleKey: 'role-2', cwd: base });
    const survives = await chat.open({ ...open, roleKey: 'role-3' });
    expect(removed.sessionId).not.toBeNull();
    expect(survives.sessionId).not.toBeNull();
    await Promise.all([1, 3].map(index => store.appendItem('project', `role-${index}`, {
      kind: 'assistant', id: `stored-${index}`, turnId: 'turn', at: AT, markdown: `${index}`,
    })));
    await chat.reconfigureRoles('project', async settle => {
      roles = [initial[0]!, initial[3]!];
      roleKeys = ['role-0', 'role-3'];
      await settle(roleKeys);
    });
    expect(driver.mock.results[0]?.value.close).toHaveBeenCalledOnce();
    expect(driver.mock.results[1]?.value.close).not.toHaveBeenCalled();
    expect(kill).toHaveBeenCalledExactlyOnceWith('removed-pty');
    expect(surfaces.at(-1)).toMatchObject({ roleKey: 'role-1', sessionId: survives.sessionId, surface: 'chat' });
    expect(await chat.open({ ...open, roleKey: 'role-1', start: false })).toMatchObject({
      sessionId: survives.sessionId, items: [{ id: 'stored-3' }],
    });
    expect((await store.readPage('project', 'role-1')).items).toMatchObject([{ id: 'stored-1' }]);
    expect((await chat.open({ ...open, roleKey: 'role-3', start: false })).items).toEqual([]);
  } finally {
    await chat.dispose();
    await rm(base, { recursive: true, force: true });
  }
});
