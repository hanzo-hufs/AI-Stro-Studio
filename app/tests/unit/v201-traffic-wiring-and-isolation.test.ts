import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelSwitchStatePayload } from '../../contracts/ipc-channels';
import { ChatService } from '../../src/main/chat';
import { createAppServices } from '../../src/main/ipc/app-services';
import { createRemoteHostServer, signRemoteRequest } from '../../src/main/remote-host';
import { createCommanderLease } from '../../src/main/remote-host/traffic-control';

const { switchPush } = vi.hoisted(() => ({
  switchPush: { current: undefined as ((payload: ModelSwitchStatePayload) => void) | undefined },
}));

vi.mock('../../src/main/pty/registry-path', () => ({ readRegistryPathDirs: async () => [] }));
vi.mock('../../src/main/ipc/chat-model-switch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/ipc/chat-model-switch')>();
  return {
    createChatModelSwitch(deps: Parameters<typeof actual.createChatModelSwitch>[0]) {
      switchPush.current = deps.push;
      return actual.createChatModelSwitch(deps);
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  switchPush.current = undefined;
});

describe('원격 IPC 교통정리', () => {
  it('HTTP와 WS가 승인·멱등성·단독 제어 상태를 공유하며 E-STOP은 통과한다', async () => {
    const secret = Buffer.alloc(32, 1);
    const send = vi.fn();
    const invoke = vi.fn();
    const commanderLease = createCommanderLease();
    const server = createRemoteHostServer({
      hostId: 'local-fixture', port: 0, commanderLease, send, invoke,
      resolveDeviceSecret: id => ['a', 'b'].includes(id) ? secret : null,
      resolveDeviceTrustTier: () => 'trusted',
      verifyAccessToken: token => token === 'test-session',
      exchangePairing: () => null, refreshAccessToken: () => null, verifyTotp: () => false,
    });
    const { port } = await server.start();
    const origin = 'http://127.0.0.1:' + port;
    function post(deviceId: string, route: string, data: object, extraHeaders: Record<string, string> = {}) {
      const rawBody = JSON.stringify(data);
      const nonce = randomUUID();
      const timestampSec = Math.floor(Date.now() / 1000);
      const signature = signRemoteRequest(secret, { method: 'POST', pathWithQuery: route, timestampSec, nonce, rawBody });
      return fetch(origin + route, {
        method: 'POST', body: rawBody,
        headers: {
          authorization: 'Bearer test-session', 'x-aistro-device-id': deviceId,
          'x-aistro-timestamp': String(timestampSec), 'x-aistro-nonce': nonce, 'x-aistro-signature': signature,
          ...extraHeaders,
        },
      });
    }

    let ws: WebSocket | undefined;
    try {
      const decision = { payload: { switchId: 'switch-1', approve: true } };
      const sendRoute = '/api/v1/ipc/send/model:switch-decide';
      expect((await post('a', sendRoute, decision)).status).toBe(204);
      const duplicateApproval = await post('b', sendRoute, decision);
      expect(duplicateApproval.status).toBe(409);
      expect(await duplicateApproval.json()).toEqual({
        ok: false, error: 'ALREADY_RESOLVED', alreadyResolvedBy: { deviceId: 'a' }, resolvedAt: expect.any(Number),
      });
      expect(send).toHaveBeenCalledTimes(1);

      const invokeRoute = '/api/v1/ipc/invoke/chat:send';
      const message = { request: { sessionId: 's', text: 'hello' }, clientRequestId: 'req-1' };
      expect((await post('b', invokeRoute, message)).status).toBe(200);
      const duplicate = await post('b', invokeRoute, { request: message.request }, { 'x-aistro-client-request-id': 'req-1' });
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toEqual({ ok: true });
      expect(invoke).toHaveBeenCalledTimes(1);

      commanderLease.acquireExclusive({ deviceId: 'a' });
      const locked = await post('b', invokeRoute, message);
      expect(locked.status).toBe(423);
      expect(await locked.json()).toEqual({ ok: false, error: 'EXCLUSIVE_COMMANDER_ACTIVE', holder: { deviceId: 'a' } });
      expect((await post('b', '/api/v1/ipc/invoke/project:list', {})).status).toBe(200);
      const stop = { payload: { active: true }, clientRequestId: 'req-1' };
      expect((await post('b', '/api/v1/ipc/send/chain:estop', stop)).status).toBe(204);

      const ticketResponse = await post('b', '/api/v1/ws-ticket', {});
      expect(ticketResponse.status).toBe(200);
      const { ticket } = await ticketResponse.json() as { ticket: string };
      const socket = ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws/v1/events?ticket=' + ticket);
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
      function wsSend(channel: string, data: object) {
        return new Promise<unknown>(resolve => {
          const id = randomUUID();
          const listen = (event: MessageEvent) => {
            const result = JSON.parse(String(event.data));
            if (result.id !== id) return;
            socket.removeEventListener('message', listen);
            resolve(result);
          };
          socket.addEventListener('message', listen);
          socket.send(JSON.stringify({ type: 'send', id, channel, ...data }));
        });
      }
      expect(await wsSend('model:switch-decide', decision)).toMatchObject({ status: 423 });
      expect(await wsSend('chain:estop', stop)).toMatchObject({ ok: true });
      commanderLease.release('a');
      expect(await wsSend('model:switch-decide', { ...decision, clientRequestId: 'req-1' }))
        .toMatchObject({ status: 409, error: 'DUPLICATE_REQUEST' });
      expect(await wsSend('model:switch-decide', decision)).toMatchObject({ status: 409, error: 'ALREADY_RESOLVED' });
      expect(send.mock.calls.map(([channel]) => channel)).toEqual(['model:switch-decide', 'chain:estop', 'chain:estop']);
    } finally {
      ws?.close();
      await server.close();
    }
  });
});

it('활성 프로젝트에만 전환 상태를 보내고 재개방 시 미결 승인만 복원한다', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'aistro-project-switch-')));
  vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'home'));
  const userDataDir = path.join(root, 'profile');
  const push = vi.fn();
  let services: Awaited<ReturnType<typeof createAppServices>> | undefined;
  try {
    await mkdir(userDataDir);
    const projects = ['a', 'b'].map(id => ({
      id, name: id, initials: id, dirPath: path.join(root, id), kitVersion: 'v1', orgPreset: 'A',
      plans: { claude: 'pro', codex: 'plus', gemini: 'pro' }, roles: [{ rank: 'Head', cli: 'codex', dept: 'Lead', model: 'demo', effort: 'high' }], hasHub: true, hasGit: false, lastOpenedAt: '2026-12-22T00:00:00.000Z',
    }));
    await Promise.all(projects.map(project => mkdir(path.join(project.dirPath, '_ai_hub'), { recursive: true })));
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify(projects));
    const identities = new Map(['a', 'b'].map(projectId => [
      projectId, { projectId, roleKey: 'head', rank: 'Head' as const, cli: 'codex' as const },
    ]));
    vi.spyOn(ChatService.prototype, 'sessionIdentity').mockImplementation(id => identities.get(id) ?? null);
    services = await createAppServices({
      userDataDir, resourcesPath: root, push, trashItem: async () => {},
      pickDirectory: async () => ({ canceled: true, dirPath: null }),
      openExternalUrl: async () => {}, openPath: async () => '',
    });
    const invoke = services.handlers.invoke;
    const open = async (index: number) => {
      const result = await invoke['project:open']({ dirPath: projects[index]!.dirPath });
      expect(result.ok, result.error ?? undefined).toBe(true);
    };
    const events = () => push.mock.calls.filter(([event]) => event === 'model:switch-state').map(([, payload]) => payload);
    const pending = {
      switchId: 'pending-b', sessionId: 'b', status: 'awaiting-approval', highCostUpgrade: true,
      from: { model: 'old', effort: null }, to: { model: 'new', effort: null }, detail: null,
    } as const;

    await open(0);
    expect(switchPush.current).toBeTypeOf('function');
    switchPush.current!(pending);
    switchPush.current!({ ...pending, switchId: 'unknown', sessionId: 'unknown' });
    expect(events()).toEqual([]);
    await open(1);
    expect(events()).toEqual([pending]);

    await open(0);
    switchPush.current!({ ...pending, status: 'rejected' });
    await open(1);
    expect(events()).toEqual([pending]);

    await open(0);
    switchPush.current!(pending);
    expect(await invoke['project:delete']({ projectId: 'b', mode: 'unlist', confirmName: 'b' })).toMatchObject({ ok: true });
    await writeFile(path.join(userDataDir, 'projects.json'), JSON.stringify(projects));
    await open(1);
    expect(events()).toEqual([pending]);
  } finally {
    await services?.dispose();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
